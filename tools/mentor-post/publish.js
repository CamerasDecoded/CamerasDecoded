/* Mentor transmission publisher — GitHub Actions version.
 *
 * Publishes APPROVED mentor drafts (mentorDrafts, admin-only) whose slot
 * has arrived, as feedItems type mentor_post. Drafts and held drafts are
 * never touched. Approval happens only in the admin dashboard queue;
 * this job cannot approve anything.
 *
 * Idempotent: the feed item id is mentor-<draftId> and each publish runs
 * in a transaction that re-checks status === 'approved' and the slot
 * time, creates the feed item only if absent, then marks the draft
 * published. Reruns and double-fires skip instead of duplicating.
 *
 * Service-account pattern mirrors tools/cynetis-post exactly.
 * Env: SERVICE_ACCOUNT_JSON — repo secret (Firebase service account JSON)
 * Flags: --dry-run — list what would publish; no Firebase writes
 *        (still reads drafts when credentials are present).
 */
"use strict";

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const sa = process.env.SERVICE_ACCOUNT_JSON;
  if (!sa) {
    if (dryRun) {
      console.log("Dry run without credentials: nothing to read, nothing published.");
      return;
    }
    console.error("Missing SERVICE_ACCOUNT_JSON.");
    process.exit(1);
  }
  const { initializeApp, cert } = require("firebase-admin/app");
  const { getFirestore, FieldValue } = require("firebase-admin/firestore");
  initializeApp({ credential: cert(JSON.parse(sa)) });
  const db = getFirestore();
  const now = Date.now();

  const snap = await db.collection("mentorDrafts")
    .where("status", "==", "approved").get();
  if (snap.empty) {
    console.log("No approved mentor drafts. Nothing to publish.");
    return;
  }

  let published = 0, waiting = 0, skipped = 0;
  for (const doc of snap.docs) {
    const d = doc.data() || {};
    const slotMs = d.scheduledFor && d.scheduledFor.toMillis ? d.scheduledFor.toMillis() : 0;
    if (!slotMs || slotMs > now) { waiting++; continue; }
    if (!d.mentorSlug || !d.mentorName || !d.text) {
      console.error("Draft " + doc.id + " is missing mentorSlug/mentorName/text — skipped, left approved.");
      skipped++;
      continue;
    }
    const itemId = "mentor-" + doc.id;
    if (dryRun) {
      console.log("Would publish " + doc.id + " -> feedItems/" + itemId + " (" + d.mentorName + ")");
      published++;
      continue;
    }
    const draftRef = db.collection("mentorDrafts").doc(doc.id);
    const itemRef = db.collection("feedItems").doc(itemId);
    const result = await db.runTransaction(async (tx) => {
      const [draftSnap, itemSnap] = await Promise.all([tx.get(draftRef), tx.get(itemRef)]);
      if (!draftSnap.exists) return "gone";
      const cur = draftSnap.data() || {};
      if (cur.status !== "approved") return "not-approved";
      const curSlot = cur.scheduledFor && cur.scheduledFor.toMillis ? cur.scheduledFor.toMillis() : 0;
      if (!curSlot || curSlot > Date.now()) return "not-due";
      if (!itemSnap.exists) {
        tx.set(itemRef, {
          type: "mentor_post",
          actorUid: "mentor-" + cur.mentorSlug,
          actorName: cur.mentorName,
          actorAvatar: cur.actorAvatar || "",
          mentorSlug: cur.mentorSlug,
          mentorLane: cur.mentorLane || "",
          mentorAccent: cur.mentorAccent || "",
          text: cur.text,
          ...(typeof cur.audioUrl === "string" && /^(https:\/\/|\/)/.test(cur.audioUrl)
            ? { audioUrl: cur.audioUrl } : {}),
          actionUrl: cur.actionUrl || "/missions.html",
          actionLabel: cur.actionLabel || "Enter tonight",
          targetType: "instructor",
          targetId: cur.mentorSlug,
          visibility: "public",
          createdAt: FieldValue.serverTimestamp(),
        });
      }
      tx.update(draftRef, {
        status: "published",
        publishedItemId: itemId,
        publishedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      return itemSnap.exists ? "already-live" : "published";
    });
    console.log(doc.id + ": " + result);
    if (result === "published" || result === "already-live") published++;
    else skipped++;
  }
  console.log("Done. published=" + published + " waiting-for-slot=" + waiting + " skipped=" + skipped);
}

main().catch(function (e) {
  console.error(e);
  process.exit(1);
});
