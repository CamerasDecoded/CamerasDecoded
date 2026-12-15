/* Arena history backfill — one-time, idempotent.
 *
 * Creates users/{authorUid}/arenaHistory/{roundId} docs for past
 * CLOSED rounds from entries + _private, so the profile teaser has
 * history to show for rounds that closed before the closer started
 * writing history docs (blind-judging fix, 2026-12-15).
 *
 * Closed rounds only: the author reveal is already public there.
 * Author resolution: _private.authorUid first; for pre-_private legacy
 * rounds the entry id IS the uid, so it is the fallback — but only for
 * legacy-shaped ids. A random 20-char id with no _private names nobody
 * and is skipped (counted), never guessed.
 *
 * Safety (mirrors the gallery/contract migration):
 * - dispatch-only workflow, dry_run defaults true; DRY_RUN=1 writes nothing.
 * - logs counts only: no uids, entry ids, names, or payloads.
 * - idempotent: deterministic doc id + merge-set; re-running rewrites
 *   the same docs and counts nothing twice.
 */
"use strict";

function planHistory(round, entries) {
  const writes = [];
  let skippedNoAuthor = 0;
  if (!round || !round.data || round.data.state !== "closed") {
    return { writes, skippedNoAuthor, skippedRound: true };
  }
  const r = round.data;
  for (const entry of entries) {
    const priv = entry.priv || null;
    let authorUid = priv && priv.authorUid ? priv.authorUid : null;
    if (!authorUid && entry.id && entry.id.length !== 20) authorUid = entry.id;
    if (!authorUid) { skippedNoAuthor++; continue; }
    const d = entry.data || {};
    const lane = d.lane || (r.lane === "challenge" ? "daily" : r.lane) || "daily";
    writes.push({
      uid: authorUid,
      roundId: round.id,
      doc: {
        imgUrl: d.imgUrl || null,
        roundId: round.id,
        lane,
        submittedAt: d.submittedAt || r.closesAt || null,
        winner: r.winnerEntryId === entry.id,
        closedAt: r.closesAt || d.submittedAt || null,
      },
    });
  }
  return { writes, skippedNoAuthor, skippedRound: false };
}

async function backfill(db, options) {
  const dryRun = !!(options && options.dryRun);
  const counts = { rounds: 0, entries: 0, writes: 0, skippedNoAuthor: 0, skippedRounds: 0 };
  const roundsSnap = await db.collection("arenaRounds").where("state", "==", "closed").get();
  let batch = db.batch();
  let inBatch = 0;
  async function flush() {
    if (!dryRun && inBatch) await batch.commit();
    batch = db.batch();
    inBatch = 0;
  }
  for (const roundDoc of roundsSnap.docs) {
    const entriesSnap = await roundDoc.ref.collection("entries").get();
    const entries = [];
    for (const e of entriesSnap.docs) {
      const privSnap = await e.ref.collection("_private").doc("data").get();
      entries.push({
        id: e.id,
        data: e.data() || {},
        priv: privSnap.exists ? privSnap.data() || {} : null,
      });
    }
    const plan = planHistory({ id: roundDoc.id, data: roundDoc.data() || {} }, entries);
    if (plan.skippedRound) { counts.skippedRounds++; continue; }
    counts.rounds++;
    counts.entries += entries.length;
    counts.skippedNoAuthor += plan.skippedNoAuthor;
    for (const w of plan.writes) {
      counts.writes++;
      if (!dryRun) {
        batch.set(
          db.collection("users").doc(w.uid).collection("arenaHistory").doc(w.roundId),
          w.doc, { merge: true });
        if (++inBatch >= 400) await flush();
      }
    }
  }
  await flush();
  return counts;
}

async function main() {
  const sa = process.env.SERVICE_ACCOUNT_JSON;
  if (!sa) {
    console.error("Missing SERVICE_ACCOUNT_JSON env var.");
    process.exit(1);
  }
  const dryRun = String(process.env.DRY_RUN || "true").toLowerCase() !== "false";
  const { initializeApp, cert } = require("firebase-admin/app");
  const { getFirestore } = require("firebase-admin/firestore");
  initializeApp({ credential: cert(JSON.parse(sa)) });
  const db = getFirestore();
  const counts = await backfill(db, { dryRun });
  console.log(
    `arena history backfill (${dryRun ? "DRY RUN — nothing written" : "LIVE"}): ` +
    `${counts.rounds} closed rounds, ${counts.entries} entries, ` +
    `${counts.writes} history docs ${dryRun ? "would be written" : "written"}, ` +
    `${counts.skippedNoAuthor} entries skipped (no author on record), ` +
    `${counts.skippedRounds} rounds skipped (not closed)`);
}

if (require.main === module) {
  main().catch((e) => {
    console.error("BACKFILL ERROR:", (e && e.stack) || e);
    process.exit(1);
  });
}

module.exports = { planHistory, backfill };
