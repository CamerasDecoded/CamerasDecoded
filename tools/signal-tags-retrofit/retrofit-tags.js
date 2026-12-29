/**
 * One-off retrofit: apply inferred Signal tags to back-catalog feedItems.
 * Plan: plan.json beside this script ({id, tags[]}, max 3, controlled vocab).
 * Only touches docs that exist and have no tags yet. Safe to re-run.
 * Requires FIREBASE_SERVICE_ACCOUNT env (JSON).
 */
const admin = require("firebase-admin");
const fs = require("fs");
const path = require("path");

async function main() {
  if (!process.env.FIREBASE_SERVICE_ACCOUNT) {
    console.error("No service account: set FIREBASE_SERVICE_ACCOUNT");
    process.exit(1);
  }
  const sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
  admin.initializeApp({ credential: admin.credential.cert(sa) });
  const db = admin.firestore();

  const plan = JSON.parse(fs.readFileSync(path.join(__dirname, "plan.json"), "utf8"));
  console.log(`Plan: ${plan.length} docs`);

  let updated = 0, skippedTagged = 0, missing = 0;
  const counts = {};
  // Firestore batch limit is 500; plan is 126, one batch after reads.
  const refs = plan.map((p) => db.collection("feedItems").doc(p.id));
  const snaps = await db.getAll(...refs);
  const batch = db.batch();
  snaps.forEach((snap, i) => {
    const p = plan[i];
    if (!snap.exists) { missing++; console.log(`missing ${p.id}`); return; }
    const existing = snap.data().tags;
    if (Array.isArray(existing) && existing.length > 0) { skippedTagged++; return; }
    batch.update(refs[i], { tags: p.tags });
    updated++;
    p.tags.forEach((t) => { counts[t] = (counts[t] || 0) + 1; });
  });
  if (updated > 0) await batch.commit();
  console.log(`Updated: ${updated}, already tagged (skipped): ${skippedTagged}, missing: ${missing}`);
  console.log("Tag counts applied:", JSON.stringify(counts));

  // Verify: count tagged docs among plan ids
  const after = await db.getAll(...refs);
  const tagged = after.filter((s) => s.exists && Array.isArray(s.data().tags) && s.data().tags.length > 0).length;
  console.log(`Verified tagged in plan set: ${tagged}/${plan.length}`);
  if (tagged !== plan.length - missing) { console.error("Verification mismatch"); process.exit(1); }
}
main().catch((e) => { console.error(e); process.exit(1); });
