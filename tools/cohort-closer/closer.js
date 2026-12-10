/* Cohort closer — GitHub Actions scheduled job (.github/workflows/cohort-close.yml).
 *
 * The nightly sweep for instructor cohorts. An instructor sets classEndsAt
 * (Firestore Timestamp, or null) on their users/{uid} doc from the dashboard;
 * 24h after that instant the cohort ends: every instructorLinks doc for the
 * instructor is deleted, every enrolled student is released (their
 * instructorId / instructorEnrolledAt cleared — but ONLY if they still point
 * at this instructor; a student who re-enrolled elsewhere is never
 * clobbered), and the instructor's classEndsAt is cleared to null so a
 * later class can reuse the same invite link.
 *
 * No Cloud Functions (Spark tier), no client-side close path. Runs once
 * daily at 00:05 CST / 01:05 CDT (cron '5 6 * * *' — GitHub cron is UTC).
 *
 * Env:
 *   SERVICE_ACCOUNT_JSON — Firebase service-account JSON (repo secret
 *                          FIREBASE_SERVICE_ACCOUNT), same pattern as
 *                          tools/arena-closer / tools/curriculum-uploader.
 *
 * Firestore names per build spec §3:
 *   users/{iid}.classEndsAt (Timestamp | null)
 *   instructorLinks/{iid}_{sid} (instructorUid, studentUid, enrolledAt, via, status)
 *   users/{sid}.instructorId / .instructorEnrolledAt
 *
 * No broadcasts, no notifications, no other writes.
 */
"use strict";

const logic = require("./cohort-logic");

const log = (...a) => console.log(new Date().toISOString(), ...a);
const loud = (...a) => console.log(new Date().toISOString(), "!!!", ...a);

/* Batched writes, chunked at 500 — mirrors tools/arena-closer/closer.js. */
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

/** classEndsAt as epoch ms, or null when unset / unreadable. */
function classEndsAtMs(value) {
  if (value == null) return null;
  if (typeof value.toMillis === "function") return value.toMillis();
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * The sweep. Exported (and db-injected) so tests can run it against a
 * fake db with no credentials and no network.
 * @param {object} db Firestore (real or fake)
 * @param {number} nowMs run time, epoch ms
 * @returns {Promise<{instructors:number, linksDeleted:number, studentsCleared:number}>}
 */
async function closeCohorts(db, nowMs) {
  const cutoffMs = nowMs - logic.GRACE_MS;
  // Firestore accepts a JS Date for a Timestamp field; nulls never match
  // a <= comparison, so instructors with no end scheduled are excluded
  // with no composite index needed.
  const snap = await db.collection("users")
    .where("classEndsAt", "<=", new Date(cutoffMs))
    .get();
  if (snap.empty) {
    log("cohort closer: no expired cohorts — nothing to do");
    return { instructors: 0, linksDeleted: 0, studentsCleared: 0 };
  }

  const writer = chunkedBatch(db);
  let instructors = 0, linksDeleted = 0, studentsCleared = 0;

  for (const d of snap.docs) {
    const iid = d.id;
    const data = d.data() || {};
    const endMs = classEndsAtMs(data.classEndsAt);
    if (!logic.isExpired(endMs, nowMs)) {
      // The query already filters, but never trust the filter alone:
      // a doc that is not past end + 24h is left untouched.
      loud(`instructor ${iid}: classEndsAt not past grace window — skipped`);
      continue;
    }

    const linksSnap = await db.collection("instructorLinks")
      .where("instructorUid", "==", iid)
      .get();
    let links = 0, cleared = 0;
    for (const l of linksSnap.docs) {
      const ld = l.data() || {};
      const sid = ld.studentUid;
      writer.get().delete(l.ref);
      links++;
      if (!sid) {
        loud(`link ${l.id}: no studentUid — doc deleted, no student to release`);
        continue;
      }
      const sSnap = await db.collection("users").doc(sid).get();
      if (!sSnap.exists) {
        loud(`student ${sid}: user doc missing — link deleted, nothing to clear`);
        continue;
      }
      const s = sSnap.data() || {};
      if (s.instructorId !== iid) {
        // Re-enrolled elsewhere since the link was written — never clobber.
        log(`student ${sid}: now enrolled with ${s.instructorId || "(none)"} — left alone`);
        continue;
      }
      writer.get().update(sSnap.ref, { instructorId: null, instructorEnrolledAt: null });
      cleared++;
    }
    writer.get().update(d.ref, { classEndsAt: null });
    instructors++;
    linksDeleted += links;
    studentsCleared += cleared;
    log(`instructor ${iid}: ${links} link(s) deleted, ${cleared} student(s) released, classEndsAt cleared`);
  }

  await writer.commitAll();
  log(`cohort closer run complete: ${instructors} instructor(s), ${linksDeleted} link(s) deleted, ${studentsCleared} student(s) released`);
  return { instructors, linksDeleted, studentsCleared };
}

/* ---------- main ---------- */

async function main() {
  const sa = process.env.SERVICE_ACCOUNT_JSON;
  if (!sa) {
    console.error("Missing SERVICE_ACCOUNT_JSON env var.");
    process.exit(1);
  }
  // Lazy require: the sweep itself (closeCohorts) needs no firebase-admin —
  // Firestore accepts a JS Date for the Timestamp comparison — so
  // node test.js runs with no install, no credentials, no network.
  // This is a deliberate deviation from the arena closer (which requires
  // firebase-admin at the top level), needed so the sweep is testable.
  const { initializeApp, cert } = require("firebase-admin/app");
  const { getFirestore } = require("firebase-admin/firestore");
  initializeApp({ credential: cert(JSON.parse(sa)) });
  const db = getFirestore();

  const nowMs = Date.now();
  log("cohort closer run start");
  await closeCohorts(db, nowMs);
}

if (require.main === module) {
  main().catch((e) => {
    console.error("CLOSER ERROR:", (e && e.stack) || e);
    process.exit(1);
  });
}

module.exports = { closeCohorts, chunkedBatch, classEndsAtMs };
