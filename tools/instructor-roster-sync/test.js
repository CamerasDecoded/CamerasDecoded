/* Self-test for the instructor roster sync (roster-logic.js + sync.js).
 * Run: node test.js  (no credentials, no network, no install)
 * Proves, against a fake Firestore:
 *   - allow-list: only name + progress + badges + last active land in
 *     the summary — email / tier / payment / contact fields NEVER do,
 *     even when the source docs carry them (deep-scanned, including
 *     the exam-certificates docs that carry an email field);
 *   - no per-student AI detail: aiUsage appears only as the class
 *     total in totals.aiUsage, never inside a student entry;
 *   - released students drop out (status != 'active' link ignored);
 *   - a link whose student has no users doc is skipped, link untouched;
 *   - an instructor with no active links still gets a doc — an EMPTY
 *     summary, not an error;
 *   - aggregates are right (totals, avgEngagement, top performer,
 *     activeToday / active-30d, badge cap + newest-first + issued-only);
 *   - fields with NO writer anywhere (modulesCompleted, courses,
 *     assignmentsGraded, bare `points`) never appear in the summary;
 *   - second run is idempotent (same docs, same content).
 */
"use strict";
const assert = require("node:assert/strict");
const L = require("./roster-logic");
const { syncRosters } = require("./sync");

const HOUR = 3600000;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 11, 10, 7, 5, 0); // 01:05 CST Dec 10 2026
const ts = (ms) => ({ toMillis: () => ms });

// ---- pure logic: the allow-list ----
const entry = L.buildStudentEntry({
  link: { studentUid: "s1", enrolledAt: ts(NOW - 10 * DAY), via: "invite_link" },
  user: {
    displayName: "Alex Rivera", username: "alexr",
    email: "alex@example.com", tier: "pro", totalPoints: 120,
    points: 999, modulesCompleted: 99, courses: ["x"], assignmentsGraded: 99,
    badgesEarned: ["secret-badge"], lastActive: ts(NOW - 2 * HOUR),
    aiUsage: { total: 7, prompt: 3, snapshot: 2, ideas: 2, critique: 99 },
    phone: "+1-555-0100",
  },
  publicProfile: { displayName: "Alex R." },
  guideDoc: { completedLessons: ["l1", "l2", "l3"], quizBest: { l1: 5 } },
  guideChapters: [{ completed: true }, { completed: true }, { completed: false }],
  csLessons: { "a7-iv-first-setup": { score: 3, xp: 20 }, "a7-iv-autofocus": { score: 2, xp: 20 } },
  journeyLevels: [{ completedSteps: ["s1", "s2"] }, { completedSteps: ["s1"] }],
  certificates: [
    { chapterTitle: "Chapter 1", completionDate: ts(NOW - 5 * DAY) },
    { chapterTitle: "Chapter 2", completionDate: ts(NOW - 1 * DAY) },
  ],
  examCertificates: [
    { examTitle: "Camera Confidence", createdAt: ts(NOW - 3 * DAY), status: "issued", email: "alex@example.com" },
    { examTitle: "Revoked Exam", createdAt: ts(NOW - 1 * DAY), status: "revoked", email: "alex@example.com" },
  ],
});
assert.equal(entry.name, "Alex Rivera");
assert.equal(entry.points, 120);
assert.equal(entry.lessonsCompleted, 3);
assert.equal(entry.chaptersCompleted, 2);
assert.equal(entry.cameraSelectLessons, 2);
assert.equal(entry.journeySteps, 3);
assert.equal(entry.badgeCount, 3); // 2 chapter certs + 1 issued exam cert; revoked excluded
assert.deepEqual(entry.badges.map((b) => b.title),
  ["Chapter 2", "Camera Confidence", "Chapter 1"]); // newest first
assert.equal(entry.lastActiveMs, NOW - 2 * HOUR);
assert.equal(JSON.stringify(entry).includes("alex@example.com"), false, "email leaked into entry");
assert.equal(JSON.stringify(entry).includes("555-0100"), false, "phone leaked into entry");
assert.equal("aiUsage" in entry, false, "per-student aiUsage in entry");
assert.equal("tier" in entry, false, "tier in entry");
assert.equal("modulesCompleted" in entry, false, "modulesCompleted in entry");
assert.equal("courses" in entry, false, "courses in entry");
assert.equal("assignmentsGraded" in entry, false, "assignmentsGraded in entry");
assert.equal("badgesEarned" in entry, false, "badgesEarned in entry");
console.log("allow-list: entry carries name/progress/badges/lastActive only; email/phone/tier/aiUsage/unsourced fields dropped — OK");

// 2-CLASS (2026-12-10): the entry carries its link's class — 'main'
// when the link predates classes, 'second' when the link names it.
assert.equal(entry.classId, "main", "link without classId defaults to main");
const secondEntry = L.buildStudentEntry({
  link: { studentUid: "s2", classId: "second" },
  user: { displayName: "Bo", totalPoints: 0 },
});
assert.equal(secondEntry.classId, "second");
const bogusEntry = L.buildStudentEntry({
  link: { studentUid: "s3", classId: "third" },
  user: { displayName: "Cy", totalPoints: 0 },
});
assert.equal(bogusEntry.classId, "main", "unknown classId defaults to main");
console.log("classId: entry carries the link's class, absent/unknown -> 'main' — OK");

// Missing users doc -> null entry (job skips, never invents a name).
assert.equal(L.buildStudentEntry({ link: { studentUid: "ghost" }, user: null }), null);
console.log("missing users doc: null entry (skip) — OK");

// Badge cap: 60 certs -> 50 kept, newest first.
const manyCerts = [];
for (let i = 0; i < 60; i++) manyCerts.push({ chapterTitle: "C" + i, completionDate: ts(NOW - i * HOUR) });
const capped = L.buildStudentEntry({
  link: { studentUid: "s9" }, user: { displayName: "Cap", totalPoints: 0 },
  certificates: manyCerts,
});
assert.equal(capped.badges.length, 50);
assert.equal(capped.badgeCount, 60);
assert.equal(capped.badges[0].title, "C0");
console.log("badge cap: 60 certs -> 50 stored, count kept at 60, newest first — OK");

// Aggregates: class totals only for AI; engagement from UTC-day activity.
const roster = L.buildRosterDoc("instA", [
  { ...entry, activeToday: false },
  {
    studentUid: "s2", name: "Bo", enrolledAtMs: NOW - 20 * DAY, via: "invite_link",
    points: 40, lessonsCompleted: 1, chaptersCompleted: 0, cameraSelectLessons: 0,
    journeySteps: 0, badges: [], badgeCount: 0, lastActiveMs: NOW - 40 * DAY, activeToday: false,
  },
], L.sumAiUsage([{ aiUsage: { total: 7, prompt: 3, snapshot: 2, ideas: 2 } }, { aiUsage: { total: 5, prompt: 5 } }]), NOW);
assert.equal(roster.totalStudents, 2);
assert.equal(roster.activeToday, 1);
assert.equal(roster.activeStudents, 1); // s2 last seen 40d ago
assert.equal(roster.avgEngagement, 50);
assert.equal(roster.totals.points, 160);
assert.equal(roster.totals.lessonsCompleted, 4);
assert.equal(roster.totals.badges, 3);
assert.deepEqual(roster.topPerformer, { name: "Alex Rivera", points: 120 });
assert.deepEqual(roster.totals.aiUsage, { total: 12, prompt: 8, snapshot: 2, ideas: 2, image: 0, planner: 0, challenge: 0, path: 0, proposal: 0 });
assert.equal(roster.students[0].studentUid, "s1"); // newest enrollment first
console.log("aggregates: totals/engagement/top performer/class-only AI — OK");

// ---- fake Firestore: one flat map keyed by full path ----
class FakeRef {
  constructor(db, path) { this._db = db; this.path = path; this.id = path.split("/").pop(); }
  async get() {
    const d = this._db._data.get(this.path);
    // Shallow copy: the job only reads. (A JSON round-trip would strip
    // the Timestamp-like {toMillis} values the seed carries.)
    return { exists: d !== undefined, id: this.id, ref: this, data: () => (d === undefined ? undefined : { ...d }) };
  }
  collection(name) { return new FakeCollection(this._db, this.path + "/" + name); }
}

class FakeBatch {
  constructor(db) { this._db = db; this._ops = []; }
  set(ref, fields) { this._ops.push({ op: "set", ref, fields }); return this; }
  update(ref, fields) { this._ops.push({ op: "update", ref, fields }); return this; }
  delete(ref) { this._ops.push({ op: "delete", ref }); return this; }
  async commit() {
    for (const o of this._ops) {
      if (o.op === "delete") { this._db._data.delete(o.ref.path); continue; }
      if (o.op === "set") { this._db._data.set(o.ref.path, o.fields); continue; }
      const cur = this._db._data.get(o.ref.path);
      if (cur === undefined) throw new Error("update on missing doc " + o.ref.path);
      this._db._data.set(o.ref.path, { ...cur, ...o.fields });
    }
  }
}

class FakeQuery {
  constructor(db, collPath, filters) { this._db = db; this._collPath = collPath; this._filters = filters || []; }
  where(field, op, value) { return new FakeQuery(this._db, this._collPath, [...this._filters, { field, op, value }]); }
  async get() {
    const docs = [];
    for (const [path, data] of this._db._data) {
      if (!path.startsWith(this._collPath + "/")) continue;
      if (path.slice(this._collPath.length + 1).includes("/")) continue; // direct children only
      let match = true;
      for (const f of this._filters) {
        const sv = norm(data[f.field]);
        if (f.op === "==" && sv !== norm(f.value)) match = false;
      }
      if (match) docs.push({ id: path.split("/").pop(), ref: new FakeRef(this._db, path), data: () => ({ ...data }) });
    }
    return { docs, empty: docs.length === 0 };
  }
}

class FakeCollection extends FakeQuery {
  constructor(db, collPath) { super(db, collPath, []); }
  doc(id) { return new FakeRef(this._db, this._collPath + "/" + id); }
}

function norm(v) {
  if (v == null) return null;
  if (typeof v.toMillis === "function") return v.toMillis();
  if (v instanceof Date) return v.getTime();
  return v;
}

class FakeDb {
  constructor(seed) {
    // Stored as-is (no JSON round-trip): seed values include
    // Timestamp-like {toMillis} objects that serialisation strips.
    this._data = new Map();
    for (const [path, data] of Object.entries(seed || {})) this._data.set(path, { ...data });
  }
  collection(name) { return new FakeCollection(this, name); }
  batch() { return new FakeBatch(this); }
}

/** Deep-scan for leaked PII: any 'email' key, or any '@' string, anywhere in the doc. */
function assertNoPii(doc, label) {
  const s = JSON.stringify(doc);
  assert.equal(s.includes("email"), false, label + ": 'email' key/value leaked");
  assert.equal(s.includes("@"), false, label + ": '@' string leaked");
  assert.equal(s.includes("555-0100"), false, label + ": phone leaked");
}

/** Roster docs only, serialised for comparison (Date -> ISO string). */
function dumpRosters(db) {
  const out = {};
  for (const [path, data] of db._data) {
    if (!path.startsWith("instructorRosters/")) continue;
    out[path] = JSON.parse(JSON.stringify(data));
  }
  return out;
}

const seed = {
  "users/instA": { role: "Instructor", displayName: "Prof A" },
  "users/instB": { role: "Instructor", displayName: "Prof B" },
  "users/instC": { role: "Instructor", displayName: "Prof C" },
  "users/s1": {
    displayName: "Alex Rivera", username: "alexr", email: "alex@example.com", tier: "pro",
    totalPoints: 120, lastActive: ts(NOW - 2 * HOUR),
    aiUsage: { total: 7, prompt: 3, snapshot: 2, ideas: 2 },
  },
  "users/s2": {
    displayName: "Bo Chen", email: "bo@example.com", totalPoints: 40,
    lastActive: ts(NOW - 40 * DAY), aiUsage: { total: 5, prompt: 5 },
  },
  // s3: released (link status) — must drop out. s4: no users doc — skipped.
  "publicProfiles/s1": { displayName: "Alex R." },
  "guideProgress/s1": { completedLessons: ["l1", "l2", "l3"], quizBest: { l1: 5 } },
  "guideProgress/s1/chapters/ch1": { completed: true },
  "guideProgress/s1/chapters/ch2": { completed: true },
  "guideProgress/s1/chapters/ch3": { completed: false },
  "users/s1/learningProgress/camera-select": { lessons: { "a7-iv-first-setup": { score: 3, xp: 20 } } },
  "userJourney/s1/levels/beginner": { completedSteps: ["a", "b"] },
  "certificates/cert1": { userId: "s1", chapterTitle: "Chapter 1", completionDate: ts(NOW - 5 * DAY) },
  "examCertificates/s1_camera-confidence": { uid: "s1", examTitle: "Camera Confidence", status: "issued", createdAt: ts(NOW - 3 * DAY), email: "alex@example.com" },
  "instructorLinks/instA_s1": { instructorUid: "instA", studentUid: "s1", enrolledAt: ts(NOW - 10 * DAY), via: "invite_link", status: "active" },
  "instructorLinks/instA_s2": { instructorUid: "instA", studentUid: "s2", enrolledAt: ts(NOW - 20 * DAY), via: "invite_link", status: "active" },
  "instructorLinks/instA_s3": { instructorUid: "instA", studentUid: "s3", enrolledAt: ts(NOW - 9 * DAY), via: "invite_link", status: "released" },
  "instructorLinks/instA_s4": { instructorUid: "instA", studentUid: "s4", enrolledAt: ts(NOW - 8 * DAY), via: "invite_link", status: "active" },
  // instB: no links at all. instC: one stale link whose student doc is gone.
  "instructorLinks/instC_s5": { instructorUid: "instC", studentUid: "s5", enrolledAt: ts(NOW - 8 * DAY), via: "invite_link", status: "active" },
};

async function main() {
  const db = new FakeDb(seed);

  const r1 = await syncRosters(db, NOW);
  assert.deepEqual(r1, { instructors: 3, students: 2, skipped: 2, badges: 2 });
  console.log("run 1 totals: 3 instructors, 2 students, 2 skipped (no user doc), 2 badges — OK");

  const rosters = dumpRosters(db);
  const a = rosters["instructorRosters/instA"];
  const b = rosters["instructorRosters/instB"];
  const c = rosters["instructorRosters/instC"];
  assert.ok(a && b && c, "all three roster docs written");

  // No PII anywhere in any written roster doc.
  for (const [path, doc] of Object.entries(rosters)) assertNoPii(doc, path);
  console.log("no-PII scan: no email/@/phone in any written roster doc — OK");

  // Instructor A: s1 + s2 only. s3 released, s4 no user doc.
  assert.deepEqual(a.students.map((s) => s.studentUid), ["s1", "s2"]);
  assert.equal(a.totalStudents, 2);
  assert.equal(a.activeStudents, 1); // s2 last seen 40d ago
  assert.equal(a.activeToday, 1);
  assert.equal(a.avgEngagement, 50);
  assert.equal(a.totals.points, 160);
  assert.equal(a.totals.lessonsCompleted, 3);
  assert.equal(a.totals.chaptersCompleted, 2);
  assert.equal(a.totals.cameraSelectLessons, 1);
  assert.equal(a.totals.journeySteps, 2);
  assert.equal(a.totals.badges, 2);
  assert.deepEqual(a.topPerformer, { name: "Alex Rivera", points: 120 });
  assert.deepEqual(a.totals.aiUsage, { total: 12, prompt: 8, snapshot: 2, ideas: 2, image: 0, planner: 0, challenge: 0, path: 0, proposal: 0 });
  const s1 = a.students[0];
  assert.equal(s1.name, "Alex Rivera");
  assert.equal(s1.lastActiveMs, NOW - 2 * HOUR);
  assert.equal(s1.badgeCount, 2);
  assert.equal("aiUsage" in s1, false, "per-student aiUsage leaked into entry");
  console.log("instructor A roster: released student out, missing-doc student skipped, aggregates right — OK");

  // Instructor B: empty roster written (not an error, not missing).
  assert.deepEqual(b.students, []);
  assert.equal(b.totalStudents, 0);
  assert.equal(b.avgEngagement, 0);
  assert.equal(b.topPerformer, null);
  console.log("instructor B roster: empty summary written for zero-link instructor — OK");

  // Instructor C: only link points at a missing user doc -> empty roster, 1 skipped.
  assert.deepEqual(c.students, []);
  assert.equal(c.totalStudents, 0);
  console.log("instructor C roster: all links unresolvable -> empty summary, skip counted — OK");

  // Second run: idempotent — same docs, same content.
  const before = JSON.stringify(dumpRosters(db));
  const r2 = await syncRosters(db, NOW);
  assert.deepEqual(r2, { instructors: 3, students: 2, skipped: 2, badges: 2 });
  assert.equal(JSON.stringify(dumpRosters(db)), before);
  console.log("second run: idempotent (same totals, docs unchanged) — OK");

  // Dry-run proof: show one written roster doc (fake data only).
  console.log("\n--- sample written doc: instructorRosters/instA ---");
  console.log(JSON.stringify(a, null, 2));

  console.log("\nALL SELF-TESTS PASSED");
}

main().catch((e) => {
  console.error("TEST FAILED:", (e && e.stack) || e);
  process.exit(1);
});
