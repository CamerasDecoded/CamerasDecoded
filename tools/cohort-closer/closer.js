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
 *   groups/cohort_{iid} (type 'cohort') + members/posts/messages
 *
 * Archive (COHORT ROOMS 2026-12-10): at end + 24h the room is marked
 * archived/read-only (archived: true, archivedAt: now, classEndedAt:
 * the class end) BEFORE the links are deleted — members keep their
 * member docs, so they can still read the room, but no new posts or
 * messages (rules). 30 days after the end the room is deleted with
 * its members/posts/messages subcollections. The timer runs from the
 * classEndedAt stamped ON THE GROUP DOC at archive time, because the
 * instructor's classEndsAt is cleared in the same sweep. The
 * instructor may delete the archived room sooner from group.html.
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

/** The deterministic class-room id (mirrors scripts/instructor-links.js). */
function cohortGroupId(instructorUid) {
  return "cohort_" + instructorUid;
}

/** Delete every doc in a group's subcollection (paged, 100 at a time). */
async function deleteSubcollection(db, writer, groupRef, sub) {
  let deleted = 0;
  for (let page = 0; page < 10; page++) {
    const snap = await groupRef.collection(sub).limit(100).get();
    if (snap.empty) return deleted;
    for (const d of snap.docs) { writer.get().delete(d.ref); deleted++; }
    if (snap.docs.length < 100) return deleted;
  }
  return deleted;
}

/**
 * The sweep. Exported (and db-injected) so tests can run it against a
 * fake db with no credentials and no network.
 * @param {object} db Firestore (real or fake)
 * @param {number} nowMs run time, epoch ms
 * @returns {Promise<{instructors:number, linksDeleted:number, studentsCleared:number, roomsArchived:number, roomsPurged:number}>}
 */
async function closeCohorts(db, nowMs) {
  const cutoffMs = nowMs - logic.GRACE_MS;
  // Firestore accepts a JS Date for a Timestamp field; nulls never match
  // a <= comparison, so instructors with no end scheduled are excluded
  // with no composite index needed.
  const snap = await db.collection("users")
    .where("classEndsAt", "<=", new Date(cutoffMs))
    .get();

  const writer = chunkedBatch(db);
  let instructors = 0, linksDeleted = 0, studentsCleared = 0, roomsArchived = 0;

  if (!snap.empty) {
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

      // Archive the room FIRST (read-only, members keep read access):
      // stamp archived + the class end ON THE GROUP DOC, so the 30-day
      // purge timer survives classEndsAt being cleared below. A room
      // that is already archived keeps its original stamp — never
      // overwrite it, or the purge would be postponed on every run.
      const groupRef = db.collection("groups").doc(cohortGroupId(iid));
      const gSnap = await groupRef.get();
      if (gSnap.exists) {
        const g = gSnap.data() || {};
        if (!g.archived) {
          writer.get().update(groupRef, {
            archived: true,
            archivedAt: new Date(nowMs),
            classEndedAt: new Date(endMs),
          });
          roomsArchived++;
          log(`instructor ${iid}: room ${cohortGroupId(iid)} archived (class ended ${new Date(endMs).toISOString()})`);
        } else {
          log(`instructor ${iid}: room ${cohortGroupId(iid)} already archived — stamp kept`);
        }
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
  } else {
    log("cohort closer: no expired cohorts — nothing to do");
  }

  // Purge pass: archived rooms whose 30-day timer is up are deleted
  // with their members/posts/messages subcollections. Single-field
  // query (archived == true, no composite index); type + timer are
  // filtered in code. The timer runs from the classEndedAt stamped on
  // the group doc at archive time, falling back to archivedAt.
  let roomsPurged = 0;
  const archivedSnap = await db.collection("groups")
    .where("archived", "==", true)
    .get();
  for (const g of archivedSnap.docs) {
    const gd = g.data() || {};
    if (gd.type !== "cohort") continue;
    const endMs = classEndsAtMs(gd.classEndedAt != null ? gd.classEndedAt : gd.archivedAt);
    if (!logic.isPurgeDue(endMs, nowMs)) continue;
    const groupRef = g.ref;
    let subs = 0;
    for (const sub of ["members", "posts", "messages"]) {
      subs += await deleteSubcollection(db, writer, groupRef, sub);
    }
    writer.get().delete(groupRef);
    roomsPurged++;
    log(`room ${g.id}: purged (class ended ${new Date(endMs).toISOString()}, ${subs} subcollection doc(s) deleted)`);
  }

  await writer.commitAll();
  log(`cohort closer run complete: ${instructors} instructor(s), ${linksDeleted} link(s) deleted, ${studentsCleared} student(s) released, ${roomsArchived} room(s) archived, ${roomsPurged} room(s) purged`);
  return { instructors, linksDeleted, studentsCleared, roomsArchived, roomsPurged };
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

module.exports = { closeCohorts, chunkedBatch, classEndsAtMs, cohortGroupId };
