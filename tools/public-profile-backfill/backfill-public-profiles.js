/* Public-profile backfill — GitHub Actions job
 * (.github/workflows/public-profile-backfill.yml).
 *
 * Signup used to write the name and username only to the private
 * users/{uid} doc. The public card, publicProfiles/{uid}, was only
 * written when the owner opened their own profile page — so a signup
 * who never visited their profile had no public record and was
 * invisible to the feed search (which reads publicProfiles by
 * displayName / username prefix) and to follows. Signup now writes
 * the public card directly; this job repairs the accounts created
 * before that fix.
 *
 * What it does, exactly:
 *   - lists every users doc (paginated, 200 at a time),
 *   - skips any uid that already has a publicProfiles doc,
 *   - for each missing one, reads displayName / username / photoURL
 *     from the users doc and — only when at least one of displayName
 *     or username is a non-empty string — creates
 *     publicProfiles/{uid} with exactly
 *     { displayName, username, avatarUrl, updatedAt }, then reads
 *     the doc back to verify the name stuck.
 *   - a user with neither a display name nor a username is left
 *     alone and logged as skipped. No name is ever invented, no
 *     existing public doc is ever touched, no user doc is touched.
 *
 * Nothing else is touched: no other collection, no rules change.
 * Re-running it is a no-op for uids that already have a public doc.
 *
 * Env:
 *   SERVICE_ACCOUNT_JSON — Firebase service-account JSON (repo secret
 *                          FIREBASE_SERVICE_ACCOUNT).
 *   DRY_RUN — "1" or "true": log what would be written, write nothing.
 */
"use strict";

const { initializeApp, cert } = require("firebase-admin/app");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");

const log = (...a) => console.log(new Date().toISOString(), ...a);
const DRY_RUN = process.env.DRY_RUN === "1" || process.env.DRY_RUN === "true";

async function main() {
  const sa = process.env.SERVICE_ACCOUNT_JSON;
  if (!sa) { console.error("missing SERVICE_ACCOUNT_JSON"); process.exit(1); }

  let db;
  try {
    initializeApp({ credential: cert(JSON.parse(sa)) });
    db = getFirestore();
  } catch (e) {
    console.error("firebase init failed:", e && e.message);
    process.exit(1);
  }

  log(DRY_RUN ? "DRY RUN — writing nothing" : "live run");
  let written = 0, wouldWrite = 0, alreadyHad = 0, skippedNoName = 0, seen = 0;
  let lastDoc = null;

  for (;;) {
    let q = db.collection("users").orderBy("__name__").limit(200);
    if (lastDoc) q = q.startAfter(lastDoc);
    let snap;
    try {
      snap = await q.get();
    } catch (e) {
      console.error("users list failed:", e && e.message);
      process.exit(1);
    }
    if (snap.empty) break;
    for (const userDoc of snap.docs) {
      seen++;
      const uid = userDoc.id;
      const u = userDoc.data() || {};
      let pubSnap;
      try {
        pubSnap = await db.collection("publicProfiles").doc(uid).get();
      } catch (e) {
        console.error("publicProfiles read failed for", uid, ":", e && e.message);
        process.exit(1);
      }
      if (pubSnap.exists) { alreadyHad++; continue; }
      const displayName = typeof u.displayName === "string" ? u.displayName : "";
      const username = typeof u.username === "string" ? u.username.toLowerCase() : "";
      if (!displayName && !username) {
        log("skip", uid, ": user doc has no display name or username");
        skippedNoName++;
        continue;
      }
      const payload = {
        displayName,
        username,
        avatarUrl: typeof u.photoURL === "string" ? u.photoURL : "",
        updatedAt: FieldValue.serverTimestamp(),
      };
      if (DRY_RUN) {
        log("would write", uid, "->", JSON.stringify({ displayName, username }));
        wouldWrite++;
        continue;
      }
      try {
        await db.collection("publicProfiles").doc(uid).create(payload);
        const check = await db.collection("publicProfiles").doc(uid).get();
        const got = check.data() || {};
        if (got.username !== username || got.displayName !== displayName) {
          throw new Error("read-back mismatch: " + JSON.stringify(got));
        }
      } catch (e) {
        if (e && e.code === 6) { // ALREADY_EXISTS — raced with a profile sync
          alreadyHad++;
          continue;
        }
        console.error("write failed for", uid, ":", e && e.message);
        process.exit(1);
      }
      log("wrote", uid, "-> @" + (username || displayName));
      written++;
    }
    lastDoc = snap.docs[snap.docs.length - 1];
    if (snap.size < 200) break;
  }

  log("done: users seen", seen, "| wrote", written,
      "| dry-run would write", wouldWrite,
      "| already had public doc", alreadyHad,
      "| no name on user doc", skippedNoName);
}

if (require.main === module) {
  main().catch((e) => {
    console.error("fatal:", e && e.message);
    process.exit(1);
  });
}
