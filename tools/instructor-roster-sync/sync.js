/* Instructor roster sync — GitHub Actions scheduled job
 * (.github/workflows/instructor-roster-sync.yml).
 *
 * The nightly job behind the instructor dashboard's stats strip and
 * roster view. Firestore rules cannot field-filter reads, so no rule
 * lets an instructor read a linked student's users doc — the
 * dashboard stats queries fail/zero for a non-admin instructor.
 * Instead this job (Admin SDK, bypasses rules) reads each linked
 * student's private progress records server-side and writes ONE
 * summary doc per instructor:
 *
 *   instructorRosters/{instructorUid}
 *
 * with name + progress + badges + last active ONLY — no email, no
 * tier/payment info, no per-student AI detail (class total only).
 * The dashboard reads that summary doc, never the students' private
 * accounts. Full recompute every run (the doc is overwritten), so
 * released/ended students drop out naturally.
 *
 * Runs once daily at 01:05 CST / 02:05 CDT (cron '5 7 * * *' — GitHub
 * cron is UTC). 01:05, not 00:05, so it never collides with the
 * cohort closer (00:05 CST), which deletes the very links this job
 * reads — the closer runs first, this job reads the post-close links.
 *
 * Env:
 *   SERVICE_ACCOUNT_JSON — Firebase service-account JSON (repo secret
 *                          FIREBASE_SERVICE_ACCOUNT), same pattern as
 *                          tools/cohort-closer / tools/arena-closer.
 *
 * Firestore names:
 *   users/{iid} role == 'Instructor' — the instructor list
 *   instructorLinks/{iid}_{sid} (instructorUid, studentUid, status)
 *   instructorRosters/{iid} — the written summary (see roster-logic.js
 *     for the exact schema and the verified progress sources)
 *
 * Logging: counts only, never student PII — no uids, no names, no
 * emails in any log line. Idempotent: a re-run overwrites the same
 * docs with the same content.
 *
 * No other writes. No broadcasts, no notifications.
 */
"use strict";

const logic = require("./roster-logic");

const log = (...a) => console.log(new Date().toISOString(), ...a);
const loud = (...a) => console.log(new Date().toISOString(), "!!!", ...a);

/* Batched writes, chunked at 500 — mirrors tools/cohort-closer/closer.js. */
function chunkedBatch(db) {
  let batch = db.batch();
  let n = 0;
  const batches = [batch];
  return {
    get() {
      if (n >= 500) { batch = db.batch(); batches.push(batch); n = 0; }
      n++;
      return batch;
    },
    async commitAll() {
      for (const b of batches) await b.commit();
    },
  };
}

/** Doc data or null when the doc does not exist. */
async function getData(ref) {
  const snap = await ref.get();
  if (!snap.exists) return null;
  return snap.data() || {};
}

/** All docs of a collection / subcollection as plain data arrays. */
async function getAllDocs(collRef) {
  const snap = await collRef.get();
  return (snap.docs || []).map((d) => d.data() || {});
}

/**
 * The sync. Exported (and db-injected) so tests can run it against a
 * fake db with no credentials and no network.
 * @param {object} db Firestore (real or fake)
 * @param {number} nowMs run time, epoch ms
 * @returns {Promise<{instructors:number, students:number, skipped:number, badges:number}>}
 *   counts only — never student PII.
 */
async function syncRosters(db, nowMs) {
  const instructorsSnap = await db.collection("users")
    .where("role", "==", "Instructor")
    .get();
  if (instructorsSnap.empty) {
    log("roster sync: no instructors — nothing to do");
    return { instructors: 0, students: 0, skipped: 0, badges: 0 };
  }

  const writer = chunkedBatch(db);
  let instructors = 0, students = 0, skipped = 0, badges = 0;

  for (const instDoc of instructorsSnap.docs) {
    const iid = instDoc.id;

    const linksSnap = await db.collection("instructorLinks")
      .where("instructorUid", "==", iid)
      .get();
    // Filter status client-side: a two-field equality query would
    // need a composite index; the link count per instructor is small.
    const activeLinks = (linksSnap.docs || [])
      .map((d) => d.data() || {})
      .filter(logic.isActiveLink)
      .filter((l) => !!l.studentUid);

    const entries = [];
    const userDocs = [];
    let skippedHere = 0;
    for (const link of activeLinks) {
      const sid = link.studentUid;
      const [user, profile, guideDoc, guideChapters, csDoc, journeyLevels, certs, examCerts] =
        await Promise.all([
          getData(db.collection("users").doc(sid)),
          getData(db.collection("publicProfiles").doc(sid)),
          getData(db.collection("guideProgress").doc(sid)),
          getAllDocs(db.collection("guideProgress").doc(sid).collection("chapters")),
          getData(db.collection("users").doc(sid).collection("learningProgress").doc("camera-select")),
          getAllDocs(db.collection("userJourney").doc(sid).collection("levels")),
          getAllDocs(db.collection("certificates").where("userId", "==", sid)),
          getAllDocs(db.collection("examCertificates").where("uid", "==", sid)),
        ]);
      if (!user) {
        // Link without a users doc: nothing to name the student by.
        // Leave the link alone; the next run re-includes them if the
        // doc appears. Counted, never logged with an id.
        skippedHere++;
        continue;
      }
      userDocs.push(user);
      const entry = logic.buildStudentEntry({
        link,
        user,
        publicProfile: profile,
        guideDoc,
        guideChapters,
        csLessons: (csDoc && csDoc.lessons) || {},
        journeyLevels,
        certificates: certs,
        examCertificates: examCerts,
      });
      if (entry) entries.push(entry);
    }

    const roster = logic.buildRosterDoc(iid, entries, logic.sumAiUsage(userDocs), nowMs);
    roster.updatedAt = new Date(nowMs); // Firestore stores a JS Date as a Timestamp
    writer.get().set(db.collection("instructorRosters").doc(iid), roster);
    instructors++;
    students += entries.length;
    skipped += skippedHere;
    badges += roster.totals.badges;
    log(`roster sync: instructor ${instructors} done — ${entries.length} student(s), ${roster.totals.badges} badge(s)` +
      (skippedHere > 0 ? `, ${skippedHere} skipped (no user doc)` : ""));
  }

  await writer.commitAll();
  log(`roster sync run complete: ${instructors} instructor(s), ${students} student(s), ${skipped} skipped, ${badges} badge(s)`);
  return { instructors, students, skipped, badges };
}

/* ---------- main ---------- */

async function main() {
  const sa = process.env.SERVICE_ACCOUNT_JSON;
  if (!sa) {
    console.error("Missing SERVICE_ACCOUNT_JSON env var.");
    process.exit(1);
  }
  // Lazy require: the sync itself (syncRosters) needs no firebase-admin,
  // so node test.js runs with no install, no credentials, no network.
  const { initializeApp, cert } = require("firebase-admin/app");
  const { getFirestore } = require("firebase-admin/firestore");
  initializeApp({ credential: cert(JSON.parse(sa)) });
  const db = getFirestore();

  const nowMs = Date.now();
  log("roster sync run start");
  await syncRosters(db, nowMs);
}

if (require.main === module) {
  main().catch((e) => {
    console.error("ROSTER SYNC ERROR:", (e && e.stack) || e);
    process.exit(1);
  });
}

module.exports = { syncRosters, chunkedBatch };
