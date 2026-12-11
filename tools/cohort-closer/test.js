/* Self-test for the cohort closer (cohort-logic.js + the closeCohorts sweep).
 * Run: node test.js  (no credentials, no network, no install)
 * Proves per build spec §3 + the cohort-rooms archive (Phase 2a):
 *   - pure logic: expired exactly at end + 24h, not a millisecond before;
 *     null end never expires; future end never expires; purge due
 *     exactly at end + 30d, not 1ms before.
 *   - fake-db sweep: expired instructor's links deleted + student docs
 *     cleared only when pointing at them + classEndsAt cleared; future-dated
 *     end untouched; grace-window end (ended <24h ago) untouched; a student
 *     who re-enrolled elsewhere NOT cleared; second run is a no-op.
 *   - archive: an expired instructor's room is stamped archived with
 *     the class end ON THE GROUP DOC, and its members/posts/messages
 *     SURVIVE (read-only room); an already-archived room keeps its
 *     original stamp; a room archived 31 days ago is purged with its
 *     subcollections, a room archived 10 days ago survives.
 *   - 2-class sweep: a per-class pass over instructorClasses docs —
 *     each class archives ITS room and deletes only ITS links (a link
 *     without classId counts as 'main'); a main-class close also
 *     clears the legacy users.classEndsAt and the legacy pass then
 *     skips that instructor (no double-count); a second class closes
 *     while the main class has no end; a grace-window class is
 *     untouched by both passes; one instructor with two expired
 *     classes counts once.
 */
"use strict";
const assert = require("node:assert/strict");
const L = require("./cohort-logic");
const { closeCohorts } = require("./closer");

const HOUR = 3600000;

// ---- pure logic: boundaries ----
const END = 1000000000000; // fixed class end (2001-09-09T01:46:40Z)
assert.equal(L.GRACE_MS, 24 * HOUR);
assert.equal(L.ARCHIVE_MS, 30 * 24 * HOUR);
assert.equal(L.graceEndsAtMs(END), END + 24 * HOUR);
assert.equal(L.graceEndsAtMs(null), null);
assert.equal(L.isExpired(END, END + 24 * HOUR - 1), false);
assert.equal(L.isExpired(END, END + 24 * HOUR), true);
assert.equal(L.isExpired(END, END + 25 * HOUR), true);
assert.equal(L.isExpired(null, END + 24 * HOUR), false);
assert.equal(L.isExpired(END + 24 * HOUR, END), false); // future end never expires
assert.equal(L.isPurgeDue(END, END + 30 * 24 * HOUR - 1), false);
assert.equal(L.isPurgeDue(END, END + 30 * 24 * HOUR), true);
assert.equal(L.isPurgeDue(END, END + 31 * 24 * HOUR), true);
assert.equal(L.isPurgeDue(null, END + 30 * 24 * HOUR), false);
console.log("pure logic: expired exactly at end+24h, purge exactly at end+30d, not 1ms before; null/future end never expires — OK");

// ---- fake Firestore (in-memory; path-keyed docs; Timestamp-like
// values carry toMillis). Supports subcollections, chained where(),
// and limit() — the closer's archive + purge passes need all three.
function norm(v) {
  if (v == null) return null;
  if (typeof v.toMillis === "function") return v.toMillis();
  if (v instanceof Date) return v.getTime();
  return v;
}

class FakeRef {
  constructor(db, path, id) {
    this._db = db; this._path = path; this.id = id; this.path = path;
  }
  async get() {
    const d = this._db._store.get(this._path);
    return { exists: d !== undefined, id: this.id, ref: this, data: () => (d === undefined ? undefined : { ...d }) };
  }
  async set(data) { this._db._store.set(this._path, { ...data }); }
  async update(data) {
    const cur = this._db._store.get(this._path);
    if (cur === undefined) throw new Error("update on missing doc " + this._path);
    this._db._store.set(this._path, { ...cur, ...data });
  }
  async delete() { this._db._store.delete(this._path); }
  collection(sub) { return new FakeCollection(this._db, this._path + "/" + sub); }
}

class FakeQuery {
  constructor(db, path, wheres, lim) {
    this._db = db; this._path = path; this._wheres = wheres || []; this._lim = lim || null;
  }
  where(field, op, value) {
    return new FakeQuery(this._db, this._path, this._wheres.concat([[field, op, value]]), this._lim);
  }
  limit(n) { return new FakeQuery(this._db, this._path, this._wheres, n); }
  async get() {
    const prefix = this._path + "/";
    const docs = [];
    for (const [path, data] of this._db._store) {
      if (!path.startsWith(prefix)) continue;
      if (path.slice(prefix.length).includes("/")) continue; // direct children only
      let match = true;
      for (const [field, op, value] of this._wheres) {
        const sv = norm(data[field]);
        const qv = norm(value);
        if (op === "==") { if (sv !== qv) { match = false; break; } }
        else if (op === "<=") { if (sv == null || qv == null || sv > qv) { match = false; break; } }
        else throw new Error("fake query: unsupported op " + op);
      }
      if (!match) continue;
      const id = path.slice(prefix.length);
      const ref = new FakeRef(this._db, path, id);
      docs.push({ id, ref, data: () => ({ ...data }) });
    }
    const sliced = this._lim != null ? docs.slice(0, this._lim) : docs;
    return { docs: sliced, empty: sliced.length === 0, size: sliced.length };
  }
}

class FakeBatch {
  constructor(db) { this._db = db; this._ops = []; }
  delete(ref) { this._ops.push({ op: "delete", ref }); return this; }
  update(ref, fields) { this._ops.push({ op: "update", ref, fields }); return this; }
  async commit() {
    for (const o of this._ops) {
      if (o.op === "delete") { this._db._store.delete(o.ref._path); continue; }
      const cur = this._db._store.get(o.ref._path);
      if (cur === undefined) throw new Error("update on missing doc " + o.ref.path);
      this._db._store.set(o.ref._path, { ...cur, ...o.fields });
    }
  }
}

class FakeCollection {
  constructor(db, path) { this._db = db; this._path = path; }
  doc(id) { return new FakeRef(this._db, this._path + "/" + id, id); }
  where(field, op, value) { return new FakeQuery(this._db, this._path, [[field, op, value]]); }
  limit(n) { return new FakeQuery(this._db, this._path, [], n); }
  async get() { return new FakeQuery(this._db, this._path, []).get(); }
}

class FakeDb {
  constructor(seed) {
    this._store = new Map();
    for (const [path, data] of Object.entries(seed || {})) this._store.set(path, { ...data });
  }
  collection(name) { return new FakeCollection(this, name); }
  batch() { return new FakeBatch(this); }
}

/** Serialize db state with Timestamp-like values flattened to ms, for comparison. */
function dump(db) {
  const out = {};
  for (const [path, data] of db._store) {
    out[path] = {};
    for (const [k, v] of Object.entries(data)) out[path][k] = norm(v);
  }
  return out;
}

// ---- sweep: fake-db integration test ----
const NOW = Date.UTC(2026, 11, 10, 6, 5, 0); // 00:05 CST Dec 10 2026
const ts = (ms) => ({ toMillis: () => ms });

const seed = {
  "users/instA": { role: "Instructor", classEndsAt: ts(NOW - 25 * HOUR) },    // expired
  "users/instB": { role: "Instructor", classEndsAt: ts(NOW + 5 * 24 * HOUR) }, // future end
  "users/instC": { role: "Instructor", classEndsAt: ts(NOW - 23 * HOUR) },    // grace window (<24h ago)
  "users/instD": { role: "Instructor", classEndsAt: null },                    // no end scheduled
  "users/instE": { role: "Instructor", classEndsAt: ts(NOW - 48 * HOUR) },    // expired, no links
  "users/instF": { role: "Instructor", classEndsAt: ts(NOW - 24 * HOUR) },    // exactly at the boundary
  "users/s1": { instructorId: "instA", instructorEnrolledAt: ts(NOW - 30 * 24 * HOUR) },
  "users/s2": { instructorId: "instA", instructorEnrolledAt: ts(NOW - 30 * 24 * HOUR) },
  "users/s3": { instructorId: "instB", instructorEnrolledAt: ts(NOW - 2 * HOUR) }, // re-enrolled elsewhere
  "users/s4": { instructorId: "instB", instructorEnrolledAt: ts(NOW - 10 * 24 * HOUR) },
  "users/s5": { instructorId: "instC", instructorEnrolledAt: ts(NOW - 10 * 24 * HOUR) },
  "users/sF": { instructorId: "instF", instructorEnrolledAt: ts(NOW - 10 * 24 * HOUR) },
  "instructorLinks/instA_s1": { instructorUid: "instA", studentUid: "s1", status: "active" },
  "instructorLinks/instA_s2": { instructorUid: "instA", studentUid: "s2", status: "active" },
  "instructorLinks/instA_s3": { instructorUid: "instA", studentUid: "s3", status: "active" }, // stale link; student moved on
  "instructorLinks/instB_s4": { instructorUid: "instB", studentUid: "s4", status: "active" },
  "instructorLinks/instC_s5": { instructorUid: "instC", studentUid: "s5", status: "active" },
  "instructorLinks/instF_sF": { instructorUid: "instF", studentUid: "sF", status: "active" },
  // Rooms: A + F are live rooms of expired instructors (archive them,
  // keep their subcollections); X is long-archived (purge it with its
  // subcollections); Y is recently archived (keep it).
  "groups/cohort_instA": { type: "cohort", ownerUid: "instA", archived: false },
  "groups/cohort_instA/members/instA": { role: "owner" },
  "groups/cohort_instA/members/s1": { role: "member" },
  "groups/cohort_instA/members/s2": { role: "member" },
  "groups/cohort_instA/posts/p1": { authorUid: "s1", text: "hello room" },
  "groups/cohort_instA/messages/m1": { authorUid: "instA", text: "welcome" },
  "groups/cohort_instF": { type: "cohort", ownerUid: "instF", archived: false },
  "groups/cohort_instX": { type: "cohort", ownerUid: "instX", archived: true,
    archivedAt: ts(NOW - 31 * 24 * HOUR), classEndedAt: ts(NOW - 31 * 24 * HOUR) },
  "groups/cohort_instX/members/sX": { role: "member" },
  "groups/cohort_instX/posts/pX": { authorUid: "sX", text: "old post" },
  "groups/cohort_instX/messages/mX": { authorUid: "sX", text: "old message" },
  "groups/cohort_instY": { type: "cohort", ownerUid: "instY", archived: true,
    archivedAt: ts(NOW - 10 * 24 * HOUR), classEndedAt: ts(NOW - 10 * 24 * HOUR) },
  "groups/cohort_instY/members/sY": { role: "member" },
};

async function main() {
  const db = new FakeDb(seed);

  const r1 = await closeCohorts(db, NOW);
  // 3 expired instructors (A, E, F); 4 links deleted (A:3, F:1); 3 students released (s1, s2, sF);
  // 2 rooms archived (A, F); 1 room purged (X).
  assert.deepEqual(r1, { instructors: 3, linksDeleted: 4, studentsCleared: 3, roomsArchived: 2, roomsPurged: 1 });
  console.log("run 1 totals: 3 instructors, 4 links deleted, 3 students released, 2 rooms archived, 1 room purged — OK");

  const state = dump(db);

  // expired instructor A: links gone, students cleared, end cleared
  assert.equal(state["instructorLinks/instA_s1"], undefined);
  assert.equal(state["instructorLinks/instA_s2"], undefined);
  assert.equal(state["instructorLinks/instA_s3"], undefined);
  assert.deepEqual(
    { instructorId: state["users/s1"].instructorId, instructorEnrolledAt: state["users/s1"].instructorEnrolledAt },
    { instructorId: null, instructorEnrolledAt: null });
  assert.deepEqual(
    { instructorId: state["users/s2"].instructorId, instructorEnrolledAt: state["users/s2"].instructorEnrolledAt },
    { instructorId: null, instructorEnrolledAt: null });
  assert.equal(state["users/instA"].classEndsAt, null);
  console.log("expired instructor: links deleted, students cleared, classEndsAt null — OK");

  // boundary instructor F (ended exactly 24h ago): expired, swept the same way
  assert.equal(state["instructorLinks/instF_sF"], undefined);
  assert.equal(state["users/sF"].instructorId, null);
  assert.equal(state["users/instF"].classEndsAt, null);
  console.log("boundary instructor (end exactly 24h ago): swept — OK");

  // expired instructor E with no links: end cleared, nothing else touched
  assert.equal(state["users/instE"].classEndsAt, null);
  console.log("expired instructor with no links: classEndsAt cleared — OK");

  // student who re-enrolled elsewhere (s3 -> instB): stale A link deleted, student NOT cleared
  assert.deepEqual(
    { instructorId: state["users/s3"].instructorId, instructorEnrolledAt: state["users/s3"].instructorEnrolledAt },
    { instructorId: "instB", instructorEnrolledAt: NOW - 2 * HOUR });
  console.log("re-enrolled student: link deleted, enrollment with new instructor untouched — OK");

  // future end (B), grace window (C), no end (D): fully untouched
  assert.equal(state["users/instB"].classEndsAt, NOW + 5 * 24 * HOUR);
  assert.equal(state["users/instC"].classEndsAt, NOW - 23 * HOUR);
  assert.equal(state["users/instD"].classEndsAt, null);
  assert.notEqual(state["instructorLinks/instB_s4"], undefined);
  assert.notEqual(state["instructorLinks/instC_s5"], undefined);
  assert.equal(state["users/s4"].instructorId, "instB");
  assert.equal(state["users/s5"].instructorId, "instC");
  console.log("future end / grace window / no end: untouched — OK");

  // archive: A's room is stamped archived with the class end ON THE
  // GROUP DOC; F's room too. Members/posts/messages survive the archive.
  assert.equal(state["groups/cohort_instA"].archived, true);
  assert.equal(state["groups/cohort_instA"].classEndedAt, NOW - 25 * HOUR);
  assert.equal(state["groups/cohort_instA"].archivedAt, NOW);
  assert.equal(state["groups/cohort_instF"].archived, true);
  assert.equal(state["groups/cohort_instF"].classEndedAt, NOW - 24 * HOUR);
  assert.notEqual(state["groups/cohort_instA/members/s1"], undefined);
  assert.notEqual(state["groups/cohort_instA/members/s2"], undefined);
  assert.notEqual(state["groups/cohort_instA/posts/p1"], undefined);
  assert.notEqual(state["groups/cohort_instA/messages/m1"], undefined);
  console.log("archive: room stamped archived with class end on the group doc, members/posts/messages kept — OK");

  // purge: X's room (ended 31d ago) is gone with its subcollections;
  // Y's room (ended 10d ago) survives untouched.
  assert.equal(state["groups/cohort_instX"], undefined);
  assert.equal(state["groups/cohort_instX/members/sX"], undefined);
  assert.equal(state["groups/cohort_instX/posts/pX"], undefined);
  assert.equal(state["groups/cohort_instX/messages/mX"], undefined);
  assert.notEqual(state["groups/cohort_instY"], undefined);
  assert.notEqual(state["groups/cohort_instY/members/sY"], undefined);
  assert.equal(state["groups/cohort_instY"].archived, true);
  console.log("purge: 31-day-old archived room deleted with subcollections; 10-day-old room kept — OK");

  // second run: idempotent no-op
  const before = dump(db);
  const r2 = await closeCohorts(db, NOW);
  assert.deepEqual(r2, { instructors: 0, linksDeleted: 0, studentsCleared: 0, roomsArchived: 0, roomsPurged: 0 });
  assert.deepEqual(dump(db), before);
  console.log("second run: no-op (0/0/0/0/0, state unchanged) — OK");

  // ---- 2-class sweep: fresh db, per-class pass + legacy skip ----
  const db2 = new FakeDb({
    // instG: BOTH classes expired; the legacy field is expired too —
    // the per-class pass must close main (and clear the legacy field),
    // and the legacy pass must then SKIP instG (no double-count).
    "users/instG": { role: "Instructor", classEndsAt: ts(NOW - 25 * HOUR) },
    "instructorClasses/instG_main": { instructorUid: "instG", classId: "main", endsAt: ts(NOW - 25 * HOUR), roomId: "cohort_instG" },
    "instructorClasses/instG_second": { instructorUid: "instG", classId: "second", endsAt: ts(NOW - 48 * HOUR), roomId: "cohort_instG_2" },
    // instH: ONLY the second class expires; the main class has no end.
    "users/instH": { role: "Instructor", classEndsAt: null },
    "instructorClasses/instH_second": { instructorUid: "instH", classId: "second", endsAt: ts(NOW - 25 * HOUR), roomId: "cohort_instH_2" },
    // instJ: main class ended 23h ago — inside the grace window, both passes skip.
    "users/instJ": { role: "Instructor", classEndsAt: ts(NOW + 5 * 24 * HOUR) },
    "instructorClasses/instJ_main": { instructorUid: "instJ", classId: "main", endsAt: ts(NOW - 23 * HOUR), roomId: "cohort_instJ" },
    "users/g1": { instructorId: "instG", instructorEnrolledAt: ts(NOW - 30 * 24 * HOUR) },
    "users/g2": { instructorId: "instG", instructorEnrolledAt: ts(NOW - 30 * 24 * HOUR) },
    "users/g3": { instructorId: "instH", instructorEnrolledAt: ts(NOW - 2 * HOUR) }, // re-enrolled elsewhere
    "users/h1": { instructorId: "instH", instructorEnrolledAt: ts(NOW - 10 * 24 * HOUR) },
    "users/j1": { instructorId: "instJ", instructorEnrolledAt: ts(NOW - 10 * 24 * HOUR) },
    "instructorLinks/instG_g1": { instructorUid: "instG", studentUid: "g1", status: "active" }, // NO classId — counts as main
    "instructorLinks/instG_g2": { instructorUid: "instG", studentUid: "g2", status: "active", classId: "second" },
    "instructorLinks/instG_g3": { instructorUid: "instG", studentUid: "g3", status: "active", classId: "second" },
    "instructorLinks/instH_h1": { instructorUid: "instH", studentUid: "h1", status: "active", classId: "second" },
    "instructorLinks/instJ_j1": { instructorUid: "instJ", studentUid: "j1", status: "active", classId: "main" },
    "groups/cohort_instG": { type: "cohort", ownerUid: "instG", archived: false },
    "groups/cohort_instG_2": { type: "cohort", ownerUid: "instG", archived: false },
    "groups/cohort_instH_2": { type: "cohort", ownerUid: "instH", archived: false },
    "groups/cohort_instJ": { type: "cohort", ownerUid: "instJ", archived: false },
  });
  const r3 = await closeCohorts(db2, NOW);
  // 2 instructors (instG counts ONCE despite two expired classes);
  // 4 links deleted (g1, g2, g3, h1); 3 students released (g3 moved on);
  // 3 rooms archived (G main, G second, H second); 0 purged.
  assert.deepEqual(r3, { instructors: 2, linksDeleted: 4, studentsCleared: 3, roomsArchived: 3, roomsPurged: 0 });
  console.log("per-class run totals: 2 instructors, 4 links deleted, 3 students released, 3 rooms archived — OK");

  const s2 = dump(db2);
  // instG: both class docs cleared, legacy field cleared, both rooms
  // archived with their own class ends stamped on the group docs.
  assert.equal(s2["instructorClasses/instG_main"].endsAt, null);
  assert.equal(s2["instructorClasses/instG_second"].endsAt, null);
  assert.equal(s2["users/instG"].classEndsAt, null);
  assert.equal(s2["groups/cohort_instG"].archived, true);
  assert.equal(s2["groups/cohort_instG"].classEndedAt, NOW - 25 * HOUR);
  assert.equal(s2["groups/cohort_instG_2"].archived, true);
  assert.equal(s2["groups/cohort_instG_2"].classEndedAt, NOW - 48 * HOUR);
  // The legacy link without classId was swept as a MAIN link.
  assert.equal(s2["instructorLinks/instG_g1"], undefined);
  assert.equal(s2["users/g1"].instructorId, null);
  assert.equal(s2["instructorLinks/instG_g2"], undefined);
  assert.equal(s2["users/g2"].instructorId, null);
  // g3's stale second-class link is deleted, but g3 (now with instH) is not cleared.
  assert.equal(s2["instructorLinks/instG_g3"], undefined);
  assert.equal(s2["users/g3"].instructorId, "instH");
  // instH: only the second class closed; main untouched, no legacy field set.
  assert.equal(s2["instructorClasses/instH_second"].endsAt, null);
  assert.equal(s2["users/instH"].classEndsAt, null);
  assert.equal(s2["groups/cohort_instH_2"].archived, true);
  assert.equal(s2["instructorLinks/instH_h1"], undefined);
  assert.equal(s2["users/h1"].instructorId, null);
  // instJ: grace window — class doc, legacy field, link, room all untouched.
  assert.equal(s2["instructorClasses/instJ_main"].endsAt, NOW - 23 * HOUR);
  assert.equal(s2["users/instJ"].classEndsAt, NOW + 5 * 24 * HOUR);
  assert.notEqual(s2["instructorLinks/instJ_j1"], undefined);
  assert.equal(s2["groups/cohort_instJ"].archived, false);
  assert.equal(s2["users/j1"].instructorId, "instJ");
  console.log("per-class state: each room archived with its own end, legacy link swept as main, grace-window class untouched — OK");

  // second run on the 2-class db: idempotent no-op
  const before2 = dump(db2);
  const r4 = await closeCohorts(db2, NOW);
  assert.deepEqual(r4, { instructors: 0, linksDeleted: 0, studentsCleared: 0, roomsArchived: 0, roomsPurged: 0 });
  assert.deepEqual(dump(db2), before2);
  console.log("per-class second run: no-op (0/0/0/0/0, state unchanged) — OK");

  console.log("\nALL SELF-TESTS PASSED");
}

main().catch((e) => {
  console.error("TEST FAILED:", (e && e.stack) || e);
  process.exit(1);
});
