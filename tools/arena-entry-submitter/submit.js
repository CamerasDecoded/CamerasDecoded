/* Arena entry submitter — GitHub Actions version.
 *
 * Triggered by workflow_dispatch. Reads:
 *   ENTRIES_B64           — base64 of JSON.stringify({ roundId, entries: [{ username, displayName, imgUrl, example? }] })
 *   SERVICE_ACCOUNT_JSON  — repo secret (Firebase service account JSON)
 *
 * For each entry:
 *   1. Looks up the UID by querying users collection for username/displayName
 *   2. Checks the entrants/{uid} marker (and the legacy entries/{uid}
 *      doc) — skips if the author already entered this round
 *   3. One batch, blind model (2026-12-15): entrants/{uid} marker +
 *      entries/{randomId} = { imgUrl, submittedAt, roundId, lane, swept,
 *      sweepFailed, sweepError, example? } + _private/data =
 *      { authorUid, authorName, publicId: null, deleteUrl: null }.
 *      The entry id is random so the wall never maps shot -> author.
 *      `example: true` (or `isExample: true`) in the input stamps the
 *      Cameras Decoded example guide-entry fields — Admin-only; clients
 *      cannot write those keys under the rules. Examples are labeled on
 *      the wall, cannot be voted on, and are excluded from the crown.
 *
 * Note: deleteUrl is null because images are hosted on GitHub (not imgbb),
 * and there is no Cloudinary publicId either — these entries have NO delete
 * handle. The 24h sweep can only burn an image it holds a handle for; an
 * unmarked handle-less entry is retried on every sweep run forever (that
 * is exactly what happened to round c-2026-10-06's entries — see
 * repair-oct6-handles.js). Seed entries are therefore created already
 * marked sweepFailed (terminal, reason in sweepError): the sweep skips
 * marked entries, the repo-hosted image simply stays live, and nothing
 * retries.
 */
const { initializeApp, cert } = require("firebase-admin/app");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");

async function main() {
  const b64 = process.env.ENTRIES_B64;
  const sa = process.env.SERVICE_ACCOUNT_JSON;
  if (!b64 || !sa) {
    console.error("Missing ENTRIES_B64 or SERVICE_ACCOUNT_JSON.");
    process.exit(1);
  }

  let input;
  try {
    const raw = Buffer.from(b64, "base64");
    input = JSON.parse(raw.toString("utf8"));
    if (!input || !input.roundId || !Array.isArray(input.entries)) {
      throw new Error("Invalid input format");
    }
  } catch (e) {
    console.error("ENTRIES_B64 is not valid JSON: " + (e.message || e));
    process.exit(1);
  }

  const serviceAccount = JSON.parse(sa);
  initializeApp({ credential: cert(serviceAccount) });
  const db = getFirestore();

  const roundId = input.roundId;
  const results = [];

  for (const entry of input.entries) {
    const { username, displayName, imgUrl } = entry;
    if (!username || !imgUrl) {
      console.error(`Skipping invalid entry: ${JSON.stringify(entry)}`);
      results.push({ username, status: "skipped", reason: "invalid" });
      continue;
    }

    try {
      // Find UID by username in users collection
      let uid = null;
      let authorName = displayName || username;

      // Try users collection by username field
      const userQuery = await db.collection("users")
        .where("username", "==", username)
        .limit(1)
        .get();

      if (!userQuery.empty) {
        const doc = userQuery.docs[0];
        uid = doc.id;
        const data = doc.data() || {};
        authorName = data.displayName || data.name || authorName;
      } else {
        // Try by displayName
        const nameQuery = await db.collection("users")
          .where("displayName", "==", displayName)
          .limit(1)
          .get();
        if (!nameQuery.empty) {
          const doc = nameQuery.docs[0];
          uid = doc.id;
          authorName = displayName;
        }
      }

      // Fallback: check leaderboard collection
      if (!uid) {
        const lbQuery = await db.collection("leaderboard")
          .where("displayName", "==", displayName)
          .limit(1)
          .get();
        if (!lbQuery.empty) {
          uid = lbQuery.docs[0].id;
        }
      }

      if (!uid) {
        console.error(`Could not find UID for ${username} (${displayName})`);
        results.push({ username, status: "failed", reason: "uid_not_found" });
        continue;
      }

      // Already entered? Marker first, legacy uid doc as fallback.
      const roundRef = db.collection("arenaRounds").doc(roundId);
      const markerRef = roundRef.collection("entrants").doc(uid);
      const markerSnap = await markerRef.get();
      const legacySnap = markerSnap.exists
        ? null
        : await roundRef.collection("entries").doc(uid).get();
      if (markerSnap.exists || (legacySnap && legacySnap.exists)) {
        console.log(`Entry already exists for ${username}, skipping`);
        results.push({ username, uid, status: "skipped", reason: "already_exists" });
        continue;
      }

      // One batch: marker + random-id entry + _private.
      const entryRef = roundRef.collection("entries").doc();
      const lane = entry.lane === "mission" || entry.lane === "daily"
        ? entry.lane
        : (roundId.startsWith("m-") ? "mission" : "daily");
      const entryDoc = {
        imgUrl: imgUrl,
        submittedAt: FieldValue.serverTimestamp(),
        roundId: roundId,
        lane: lane,
        swept: false,
        sweepFailed: true, // no delete handle exists for repo-hosted seed images — see header
        sweepError: "seed entry (arena entry submitter): image is repo-hosted on GitHub — no Cloudinary publicId or imgbb deleteUrl exists; nothing for the sweep to burn",
      };
      const isExample = entry.example === true || entry.isExample === true;
      if (isExample) { entryDoc.example = true; entryDoc.isExample = true; }
      const batch = db.batch();
      batch.set(markerRef, {
        entryId: entryRef.id,
        createdAt: FieldValue.serverTimestamp(),
      });
      batch.set(entryRef, entryDoc);
      batch.set(entryRef.collection("_private").doc("data"), {
        authorUid: uid,
        authorName: isExample ? "Cameras Decoded example" : authorName,
        publicId: null, // GitHub-hosted: no Cloudinary publicId
        deleteUrl: null, // ...and no imgbb delete URL either
      });
      await batch.commit();

      console.log(`Created ${isExample ? "example " : ""}entry for ${username} (${uid}) as ${entryRef.id}`);
      results.push({ username, uid, entryId: entryRef.id, status: "success" });
    } catch (e) {
      console.error(`Failed for ${username}: ${e.message}`);
      results.push({ username, status: "failed", reason: e.message });
    }
  }

  console.log("\n=== Results ===");
  console.log(JSON.stringify(results, null, 2));

  const successCount = results.filter(r => r.status === "success").length;
  console.log(`\n${successCount}/${input.entries.length} entries created`);
}

main().catch((e) => {
  console.error("Fatal: " + (e.message || e));
  process.exit(1);
});
