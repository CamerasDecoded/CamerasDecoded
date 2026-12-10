/* Self-test for the cohort closer (cohort-logic.js + the closeCohorts sweep).
 * Run: node test.js  (no credentials, no network, no install)
 * Proves per build spec §3:
 *   - pure logic: expired exactly at end + 24h, not a millisecond before;
 *     null end never expires; future end never expires.
 *   - fake-db sweep: expired instructor's links deleted + student docs
 *     cleared only when pointing at them + classEndsAt cleared; future-dated
 *     end untouched; grace-window end (ended <24h ago) untouched; a student
 *     who re-enrolled elsewhere NOT cleared; second run is a no-op.
 */
"use strict";
const assert = require("node:assert/strict");
const L = require("./cohort-logic");
const { closeCohorts } = require("./closer");

const HOUR = 3600000;

// ---- pure logic: boundaries ----
const END = 1000000000000; // fixed class end (2001-09-09T01:46:40Z)
assert.equal(L.GRACE_MS, 24 * HOUR);
assert.equal(L.graceEndsAtMs(END), END + 24 * HOUR);
assert.equal(L.graceEndsAtMs(null), null);
assert.equal(L.isExpired(END, END + 24 * HOUR - 1), false);
assert.equal(L.isExpired(END, END + 24 * HOUR), true);
assert.equal(L.isExpired(END, END + 25 * HOUR), true);
assert.equal(L.isExpired(null, END + 24 * HOUR), false);
assert.equal(L.isExpired(END + 24 * HOUR, END), false); // future end never expires
console.log("pure logic: expired exactly at end+24h, not 1ms before; null/future end never expires — OK");

// ---- fake Firestore (in-memory; Timestamp-like values carry toMillis) ----
function norm(v) {
  if (v == null) return null;
  if (typeof v.toMillis === "function") return v.toMillis();
  if (v instanceof Date) return v.getTime();
  return v;
}

class FakeRef {
  constructor(db, coll, id) {
    this._db = db; this._coll = coll; this.id = id; this.path = coll + "/" + id;
  }
  async get() {
    const d = this._db._data[this._coll].get(this.id);
    return { exists: d !== undefined, id: this.id, ref: this, data: () => (d === undefined ? undefined : { ...d }) };
  }
}

class FakeBatch {
  constructor(db) { this._db = db; this._ops = []; }
  delete(ref) { this._ops.push({ op: "delete", ref }); return this; }
  update(ref, fields) { this._ops.push({ op: "update", ref, fields }); return this; }
  async commit() {
    for (const o of this._ops) {
      const map = this._db._data[o.ref._coll];
      if (o.op === "delete") { map.delete(o.ref.id); continue; }
      const cur = map.get(o.ref.id);
      if (cur === undefined) throw new Error("update on missing doc " + o.ref.path);
      map.set(o.ref.id, { ...cur, ...o.fields });
    }
  }
}

class FakeCollection {
  constructor(db, name) { this._db = db; this._name = name; }
  doc(id) { return new FakeRef(this._db, this._name, id); }
  where(field, op, value) {
    const qv = norm(value);
    const docs = [];
    for (const [id, data] of this._db._data[this._name]) {
      const sv = norm(data[field]);
      let match = false;
      if (op === "==") match = sv === qv;
      else if (op === "<=") match = sv != null && qv != null && sv <= qv; // nulls never match <=
      if (match) {
        const ref = new FakeRef(this._db, this._name, id);
        docs.push({ id, ref, data: () => ({ ...data }) });
      }
    }
    return { async get() { return { docs, empty: docs.length === 0 }; } };
  }
}

class FakeDb {
  constructor(seed) {
    this._data = { users: new Map(), instructorLinks: new Map() };
    for (const [coll, docs] of Object.entries(seed || {}))
      for (const [id, data] of Object.entries(docs)) this._data[coll].set(id, { ...data });
  }
  collection(name) { return new FakeCollection(this, name); }
  batch() { return new FakeBatch(this); }
}

/** Serialize db state with Timestamp-like values flattened to ms, for comparison. */
function dump(db) {
  const out = {};
  for (const [coll, map] of Object.entries(db._data)) {
    out[coll] = {};
    for (const [id, data] of map) {
      out[coll][id] = {};
      for (const [k, v] of Object.entries(data)) out[coll][id][k] = norm(v);
    }
  }
  return out;
}

// ---- sweep: fake-db integration test ----
const NOW = Date.UTC(2026, 11, 10, 6, 5, 0); // 00:05 CST Dec 10 2026
const ts = (ms) => ({ toMillis: () => ms });

const seed = {
  users: {
    instA: { role: "Instructor", classEndsAt: ts(NOW - 25 * HOUR) },    // expired
    instB: { role: "Instructor", classEndsAt: ts(NOW + 5 * 24 * HOUR) }, // future end
    instC: { role: "Instructor", classEndsAt: ts(NOW - 23 * HOUR) },    // grace window (<24h ago)
    instD: { role: "Instructor", classEndsAt: null },                    // no end scheduled
    instE: { role: "Instructor", classEndsAt: ts(NOW - 48 * HOUR) },    // expired, no links
    instF: { role: "Instructor", classEndsAt: ts(NOW - 24 * HOUR) },    // exactly at the boundary
    s1: { instructorId: "instA", instructorEnrolledAt: ts(NOW - 30 * 24 * HOUR) },
    s2: { instructorId: "instA", instructorEnrolledAt: ts(NOW - 30 * 24 * HOUR) },
    s3: { instructorId: "instB", instructorEnrolledAt: ts(NOW - 2 * HOUR) }, // re-enrolled elsewhere
    s4: { instructorId: "instB", instructorEnrolledAt: ts(NOW - 10 * 24 * HOUR) },
    s5: { instructorId: "instC", instructorEnrolledAt: ts(NOW - 10 * 24 * HOUR) },
    sF: { instructorId: "instF", instructorEnrolledAt: ts(NOW - 10 * 24 * HOUR) },
  },
  instructorLinks: {
    instA_s1: { instructorUid: "instA", studentUid: "s1", status: "active" },
    instA_s2: { instructorUid: "instA", studentUid: "s2", status: "active" },
    instA_s3: { instructorUid: "instA", studentUid: "s3", status: "active" }, // stale link; student moved on
    instB_s4: { instructorUid: "instB", studentUid: "s4", status: "active" },
    instC_s5: { instructorUid: "instC", studentUid: "s5", status: "active" },
    instF_sF: { instructorUid: "instF", studentUid: "sF", status: "active" },
  },
};

async function main() {
  const db = new FakeDb(seed);

  const r1 = await closeCohorts(db, NOW);
  // 3 expired instructors (A, E, F); 4 links deleted (A:3, F:1); 3 students released (s1, s2, sF)
  assert.deepEqual(r1, { instructors: 3, linksDeleted: 4, studentsCleared: 3 });
  console.log("run 1 totals: 3 instructors, 4 links deleted, 3 students released — OK");

  const state = dump(db);

  // expired instructor A: links gone, students cleared, end cleared
  assert.equal(state.instructorLinks.instA_s1, undefined);
  assert.equal(state.instructorLinks.instA_s2, undefined);
  assert.equal(state.instructorLinks.instA_s3, undefined);
  assert.deepEqual(
    { instructorId: state.users.s1.instructorId, instructorEnrolledAt: state.users.s1.instructorEnrolledAt },
    { instructorId: null, instructorEnrolledAt: null });
  assert.deepEqual(
    { instructorId: state.users.s2.instructorId, instructorEnrolledAt: state.users.s2.instructorEnrolledAt },
    { instructorId: null, instructorEnrolledAt: null });
  assert.equal(state.users.instA.classEndsAt, null);
  console.log("expired instructor: links deleted, students cleared, classEndsAt null — OK");

  // boundary instructor F (ended exactly 24h ago): expired, swept the same way
  assert.equal(state.instructorLinks.instF_sF, undefined);
  assert.equal(state.users.sF.instructorId, null);
  assert.equal(state.users.instF.classEndsAt, null);
  console.log("boundary instructor (end exactly 24h ago): swept — OK");

  // expired instructor E with no links: end cleared, nothing else touched
  assert.equal(state.users.instE.classEndsAt, null);
  console.log("expired instructor with no links: classEndsAt cleared — OK");

  // student who re-enrolled elsewhere (s3 -> instB): stale A link deleted, student NOT cleared
  assert.deepEqual(
    { instructorId: state.users.s3.instructorId, instructorEnrolledAt: state.users.s3.instructorEnrolledAt },
    { instructorId: "instB", instructorEnrolledAt: NOW - 2 * HOUR });
  console.log("re-enrolled student: link deleted, enrollment with new instructor untouched — OK");

  // future end (B), grace window (C), no end (D): fully untouched
  assert.equal(state.users.instB.classEndsAt, NOW + 5 * 24 * HOUR);
  assert.equal(state.users.instC.classEndsAt, NOW - 23 * HOUR);
  assert.equal(state.users.instD.classEndsAt, null);
  assert.notEqual(state.instructorLinks.instB_s4, undefined);
  assert.notEqual(state.instructorLinks.instC_s5, undefined);
  assert.equal(state.users.s4.instructorId, "instB");
  assert.equal(state.users.s5.instructorId, "instC");
  console.log("future end / grace window / no end: untouched — OK");

  // second run: idempotent no-op
  const before = dump(db);
  const r2 = await closeCohorts(db, NOW);
  assert.deepEqual(r2, { instructors: 0, linksDeleted: 0, studentsCleared: 0 });
  assert.deepEqual(dump(db), before);
  console.log("second run: no-op (0/0/0, state unchanged) — OK");

  console.log("\nALL SELF-TESTS PASSED");
}

main().catch((e) => {
  console.error("TEST FAILED:", (e && e.stack) || e);
  process.exit(1);
});
