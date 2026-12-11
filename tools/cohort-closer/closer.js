/* Cohort closer — GitHub Actions scheduled job (.github/workflows/cohort-close.yml).
 *
 * The nightly sweep for instructor cohorts. An instructor sets an end
 * date per class (instructorClasses/{iid}_{classId}.endsAt, Firestore
 * Timestamp or null; the MAIN class's end is mirrored on
 * users/{uid}.classEndsAt for the legacy pass below); 24h after that
 * instant the class ends: every instructorLinks doc for THAT CLASS is
 * deleted, every enrolled student in that class is released (their
 * instructorId / instructorEnrolledAt cleared — but ONLY if they still
 * point at this instructor; a student who re-enrolled elsewhere is never
 * clobbered), and the class's endsAt is cleared to null so a later class
 * can reuse the same invite link.
 *
 * Two passes, one run (2-CLASS MODEL 2026-12-10):
 *   1. Per-class pass: instructorClasses docs with endsAt past end +
 *      24h. Archives THAT class's room, deletes THAT class's links
 *      (links without classId count as 'main'), clears the class doc's
 *      endsAt (and the legacy users.classEndsAt for 'main').
 *   2. Legacy pass: users docs with classEndsAt past end + 24h — the
 *      pre-2-class sweep, kept for instructors whose main class doc
 *      was never created (rules unpasted / dashboard never ran the
 *      ensure). An instructor whose main class already closed in pass
 *      1 is skipped here, so no link is ever counted twice.
 *
 * No Cloud Functions (Spark tier), no client-side close path. Runs once
 * daily at 00:05 CST / 01:05 CDT (cron '5 6 * * *' — GitHub cron is UTC).
 *
 * Env:
 *   SERVICE_ACCOUNT_JSON — Firebase service-account JSON (repo secret
 *                          FIREBASE_SERVICE_ACCOUNT), same pattern as
 *                          tools/arena-closer / tools/curriculum-uploader.
 *
 * Firestore names per build spec §3 (2-CLASS MODEL 2026-12-10):
 *   instructorClasses/{iid}_{classId}.endsAt (Timestamp | null) — the
 *     per-class end; 'main' mirrors it on users/{iid}.classEndsAt
 *   users/{iid}.classEndsAt (Timestamp | null) — legacy main-class end
 *   instructorLinks/{iid}_{sid} (instructorUid, studentUid, enrolledAt, via, status, classId)
 *   users/{sid}.instructorId / .instructorEnrolledAt
 *   groups/cohort_{iid} (type 'cohort') + members/posts/messages — main room
 *   groups/cohort_{iid}_2 (type 'cohort') + members/posts/messages — second room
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
function cohortGroupId(instructorUid, classId) {
  return classId === "second"
    ? "cohort_" + instructorUid + "_2"
    : "cohort_" + instructorUid;
}

/** classId from a class/link doc: 'second' or 'main' (absent = 'main'). */
function classIdOf(value) {
  return value === "second" ? "second" : "main";
}

/**
 * Archive one class room: stamp archived + the class end ON THE GROUP
 * DOC, so the 30-day purge timer survives the class end being cleared.
 * A room that is already archived keeps its original stamp — never
 * overwrite it, or the purge would be postponed on every run.
 * @returns {Promise<number>} 1 when this run archived the room, 0 otherwise
 */
async function archiveRoom(db, writer, groupRef, endMs, nowMs) {
  const gSnap = await groupRef.get();
  if (!gSnap.exists) return 0;
  const g = gSnap.data() || {};
  if (g.archived) {
    log(`room ${groupRef.id}: already archived — stamp kept`);
    return 0;
  }
  writer.get().update(groupRef, {
    archived: true,
    archivedAt: new Date(nowMs),
    classEndedAt: new Date(endMs),
  });
  log(`room ${groupRef.id}: archived (class ended ${new Date(endMs).toISOString()})`);
  return 1;
}

/**
 * Delete one class's links and release its students. Shared by the
 * per-class pass (links filtered to that class) and the legacy pass
 * (every link for the instructor).
 * @returns {Promise<{links:number, cleared:number}>}
 */
async function releaseClassLinks(db, writer, iid, classIdOrNull) {
  const linksSnap = await db.collection("instructorLinks")
    .where("instructorUid", "==", iid)
    .get();
  let links = 0, cleared = 0;
  for (const l of linksSnap.docs) {
    const ld = l.data() || {};
    if (classIdOrNull !== null && classIdOf(ld.classId) !== classIdOrNull) continue;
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
  return { links, cleared };
}

/**
 * Pass 1 — per-class sweep. One instructorClasses doc per class,
 * endsAt past end + 24h: archive that class's room, delete that
 * class's links, clear the class doc's endsAt (and the legacy
 * users.classEndsAt for 'main'). Links without classId count as
 * 'main'. Ids of instructors whose MAIN class closed here are added
 * to mainClosedIds so the legacy pass never re-sweeps them (the
 * batch is uncommitted until the end of the run, so the legacy query
 * would otherwise still match them and double-count).
 * @returns {Promise<{linksDeleted:number, studentsCleared:number, roomsArchived:number, closedIds:Set<string>}>}
 */
async function closeExpiredClasses(db, nowMs, cutoffMs, writer, mainClosedIds) {
  let linksDeleted = 0, studentsCleared = 0, roomsArchived = 0;
  const closedIds = new Set();
  // Firestore accepts a JS Date for a Timestamp field; nulls never match
  // a <= comparison, so classes with no end scheduled are excluded
  // with no composite index needed.
  const snap = await db.collection("instructorClasses")
    .where("endsAt", "<=", new Date(cutoffMs))
    .get();
  if (snap.empty) {
    log("cohort closer: no expired classes — per-class pass skipped");
    return { linksDeleted, studentsCleared, roomsArchived, closedIds };
  }
  for (const d of snap.docs) {
    const data = d.data() || {};
    const iid = data.instructorUid || null;
    const classId = classIdOf(data.classId) === "second" || String(d.id || "").endsWith("_second")
      ? "second" : "main";
    const endMs = classEndsAtMs(data.endsAt);
    if (!iid) {
      loud(`class doc ${d.id}: no instructorUid — skipped`);
      continue;
    }
    if (!logic.isExpired(endMs, nowMs)) {
      // The query already filters, but never trust the filter alone.
      loud(`class ${d.id}: endsAt not past grace window — skipped`);
      continue;
    }
    const roomId = data.roomId || cohortGroupId(iid, classId);
    roomsArchived += await archiveRoom(db, writer, db.collection("groups").doc(roomId), endMs, nowMs);
    const rel = await releaseClassLinks(db, writer, iid, classId);
    linksDeleted += rel.links;
    studentsCleared += rel.cleared;
    writer.get().update(d.ref, { endsAt: null });
    if (classId === "main") {
      mainClosedIds.add(iid);
      // Keep the legacy field in sync — the legacy pass reads it, and
      // any other reader of classEndsAt must see the same truth.
      const uSnap = await db.collection("users").doc(iid).get();
      if (uSnap.exists) writer.get().update(uSnap.ref, { classEndsAt: null });
    }
    closedIds.add(iid);
    log(`class ${d.id}: ${rel.links} link(s) deleted, ${rel.cleared} student(s) released, endsAt cleared`);
  }
  return { linksDeleted, studentsCleared, roomsArchived, closedIds };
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
  const writer = chunkedBatch(db);
  // Distinct instructors closed across BOTH passes — one instructor
  // with two expired classes counts once.
  const closedInstructorIds = new Set();
  let linksDeleted = 0, studentsCleared = 0, roomsArchived = 0;

  // Pass 1 — per-class sweep (instructorClasses docs).
  const mainClosedIds = new Set();
  const perClass = await closeExpiredClasses(db, nowMs, cutoffMs, writer, mainClosedIds);
  linksDeleted += perClass.linksDeleted;
  studentsCleared += perClass.studentsCleared;
  roomsArchived += perClass.roomsArchived;
  for (const iid of perClass.closedIds) closedInstructorIds.add(iid);

  // Pass 2 — legacy sweep (users.classEndsAt). Kept for instructors
  // whose main class doc was never created. An instructor whose main
  // class already closed in pass 1 is skipped: the batch is still
  // uncommitted, so the query would otherwise match them again and
  // every link would be counted twice.
  // Firestore accepts a JS Date for a Timestamp field; nulls never match
  // a <= comparison, so instructors with no end scheduled are excluded
  // with no composite index needed.
  const snap = await db.collection("users")
    .where("classEndsAt", "<=", new Date(cutoffMs))
    .get();

  if (!snap.empty) {
    for (const d of snap.docs) {
      const iid = d.id;
      const data = d.data() || {};
      if (mainClosedIds.has(iid)) {
        log(`instructor ${iid}: main class already closed in the per-class pass — legacy pass skipped`);
        continue;
      }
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
      roomsArchived += await archiveRoom(db, writer, db.collection("groups").doc(cohortGroupId(iid)), endMs, nowMs);

      const rel = await releaseClassLinks(db, writer, iid, null);
      writer.get().update(d.ref, { classEndsAt: null });
      closedInstructorIds.add(iid);
      linksDeleted += rel.links;
      studentsCleared += rel.cleared;
      log(`instructor ${iid}: ${rel.links} link(s) deleted, ${rel.cleared} student(s) released, classEndsAt cleared`);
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
  const instructors = closedInstructorIds.size;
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

module.exports = { closeCohorts, closeExpiredClasses, chunkedBatch, classEndsAtMs, cohortGroupId, classIdOf };
