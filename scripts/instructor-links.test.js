/* Self-test for scripts/instructor-links.js — the 2-class model.
 * Run: node scripts/instructor-links.test.js  (no credentials, no network, no install)
 * Proves, against an in-memory fake Firestore with transactions:
 *   - classId defaulting: every doc without classId behaves as 'main';
 *     cohort rooms are cohort_<iid> (main) and cohort_<iid>_2 (second).
 *   - mint: main keeps the users-doc code; second mints its own code,
 *     its own code doc (classId 'second'), and its own class doc.
 *   - enroll: link docs carry classId; the student joins the INVITED
 *     class's room; a second-class code never enrolls into the main room.
 *   - one class per student per instructor: enrolling in the other
 *     class while enrolled returns 'other-class' and changes nothing.
 *   - release: the member doc leaves the RIGHT room (main vs second);
 *     self-leave also clears the student's user link; instructor
 *     removal leaves the user link to self-heal.
 *   - rotate / pause: per-class — pausing main never blocks second,
 *     rotating second never touches the main code.
 *   - setClassEndsAt: main writes the class doc AND the legacy
 *     users.classEndsAt; second writes its class doc only.
 *   - saveClassWords: the group doc carries name/description/
 *     welcomeMessage; main ALSO writes the users-doc words A1's mirror
 *     syncs from; second never touches the users-doc words.
 *   - verify: a missing membership heals into the LINK's room.
 */
"use strict";
const assert = require("node:assert/strict");
const { createInstructorLinks, classIdOf, cohortGroupId } = require("./instructor-links");

const NOW = Date.UTC(2026, 11, 10, 6, 5, 0);
const HOUR = 3600000;
const ts = (ms) => ({ toMillis: () => ms });

// ---- fake Firestore: doc refs, subcollections, batches, transactions ----
class FakeRef {
  constructor(db, path, id) { this._db = db; this._path = path; this.id = id; this.path = path; }
  async get() {
    const d = this._db._store.get(this._path);
    return { exists: d !== undefined, id: this.id, ref: this, data: () => (d === undefined ? undefined : { ...d }) };
  }
  async set(data, options) {
    const cur = this._db._store.get(this._path);
    this._db._store.set(this._path, (options && options.merge && cur !== undefined) ? { ...cur, ...data } : { ...data });
  }
  async update(data) {
    const cur = this._db._store.get(this._path);
    if (cur === undefined) throw new Error("update on missing doc " + this._path);
    this._db._store.set(this._path, { ...cur, ...data });
  }
  async delete() { this._db._store.delete(this._path); }
  collection(sub) { return new FakeCollection(this._db, this._path + "/" + sub); }
}
class FakeCollection {
  constructor(db, path) { this._db = db; this._path = path; }
  doc(id) { return new FakeRef(this._db, this._path + "/" + id, id); }
}
class FakeTx {
  constructor(db) { this._db = db; }
  get(ref) { return ref.get(); }
  set(ref, data) { return ref.set(data); }
  update(ref, data) { return ref.update(data); }
  delete(ref) { return ref.delete(); }
}
class FakeBatch {
  constructor(db) { this._db = db; this._ops = []; }
  set(ref, data, options) { this._ops.push({ op: "set", ref, data, options }); return this; }
  update(ref, data) { this._ops.push({ op: "update", ref, data }); return this; }
  delete(ref) { this._ops.push({ op: "delete", ref }); return this; }
  async commit() {
    for (const o of this._ops) {
      if (o.op === "set") await o.ref.set(o.data, o.options);
      else if (o.op === "update") await o.ref.update(o.data);
      else await o.ref.delete();
    }
  }
}
class FakeDb {
  constructor(seed) {
    this._store = new Map();
    for (const [path, data] of Object.entries(seed || {})) this._store.set(path, { ...data });
  }
  collection(name) { return new FakeCollection(this, name); }
  batch() { return new FakeBatch(this); }
  runTransaction(fn) { return Promise.resolve().then(() => fn(new FakeTx(this))); }
}
const fakeFirebase = { firestore: { FieldValue: { serverTimestamp: () => ({ __srvTs: true }) } } };
function fakeStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
  };
}
async function docData(db, path) {
  const parts = path.split("/");
  const id = parts.pop();
  const snap = await db.collection(parts.join("/")).doc(id).get();
  return snap.exists ? snap.data() : null;
}

async function main() {
  // ---- classId defaulting ----
  assert.equal(classIdOf(undefined), "main");
  assert.equal(classIdOf(null), "main");
  assert.equal(classIdOf("main"), "main");
  assert.equal(classIdOf("second"), "second");
  assert.equal(classIdOf("bogus"), "main");
  assert.equal(cohortGroupId("inst1", "main"), "cohort_inst1");
  assert.equal(cohortGroupId("inst1"), "cohort_inst1");
  assert.equal(cohortGroupId("inst1", "second"), "cohort_inst1_2");
  console.log("classId defaulting: absent/unknown -> 'main'; rooms cohort_<iid> / cohort_<iid>_2 — OK");

  const db = new FakeDb({
    "users/inst1": { role: "Instructor", displayName: "Test Instructor", username: "testinst",
      instructorId: "INSTR-ABCDEF", inviteEnabled: true, classEndsAt: ts(NOW + 30 * 24 * HOUR) },
    "users/s1": { displayName: "Student One" },
    "users/s2": { displayName: "Student Two" },
    "users/s3": { displayName: "Student Three" },
  });
  const links = createInstructorLinks({ db, firebase: fakeFirebase, storage: fakeStorage(), session: fakeStorage() });

  // ---- main class: mint + class doc derived from the users doc ----
  const mainCode = await links.mintInviteCode("inst1", "main");
  assert.match(mainCode, /^INS-[A-Z0-9]{6}$/);
  assert.equal(await links.mintInviteCode("inst1", "main"), mainCode, "mint is idempotent");
  assert.equal((await docData(db, "users/inst1")).inviteCode, mainCode);
  const mainCodeDoc = await docData(db, "instructorInviteCodes/" + mainCode);
  assert.equal(mainCodeDoc.instructorUid, "inst1");
  assert.equal(mainCodeDoc.classId, undefined, "main code doc carries no classId (absent = main)");

  const mainClass = await links.ensureInstructorClass("inst1", "main");
  assert.equal(mainClass.exists, true);
  assert.equal(mainClass.inviteCode, mainCode, "main class reuses the existing INS- code — no migration");
  assert.equal(mainClass.roomId, "cohort_inst1");
  assert.equal(mainClass.endsAt.toMillis(), NOW + 30 * 24 * HOUR, "main class keeps the existing end date");
  console.log("main class: same code, same room, same end date — OK");

  // ---- second class: its own code, class doc, room ----
  const secondCode = await links.mintInviteCode("inst1", "second");
  assert.match(secondCode, /^INS-[A-Z0-9]{6}$/);
  assert.notEqual(secondCode, mainCode);
  const secondCodeDoc = await docData(db, "instructorInviteCodes/" + secondCode);
  assert.equal(secondCodeDoc.classId, "second");
  const secondClass = await links.ensureInstructorClass("inst1", "second");
  assert.equal(secondClass.exists, true);
  assert.equal(secondClass.inviteCode, secondCode);
  assert.equal(secondClass.roomId, "cohort_inst1_2");
  assert.equal(secondClass.endsAt, null);
  const resolvedSecond = await links.resolveInviteCode(secondCode);
  assert.equal(resolvedSecond.classId, "second");
  // A legacy code doc without classId resolves as main.
  await db.collection("instructorInviteCodes").doc("INS-LEGACY").set({ instructorUid: "inst1", inviteEnabled: true });
  assert.equal((await links.resolveInviteCode("INS-LEGACY")).classId, "main");
  console.log("second class: own code + class doc + room; legacy code resolves as main — OK");

  // ---- rooms ----
  assert.equal(await links.ensureCohortGroup("inst1", "main"), "cohort_inst1");
  assert.equal(await links.ensureCohortGroup("inst1", "second"), "cohort_inst1_2");
  assert.equal((await docData(db, "groups/cohort_inst1")).name, "Test Instructor's Class");
  assert.equal((await docData(db, "groups/cohort_inst1_2")).name, "Test Instructor's Second Class");
  console.log("rooms: cohort_inst1 + cohort_inst1_2 created — OK");

  // ---- enroll s1 in main ----
  const e1 = await links.enrollStudent(mainCode, { uid: "s1" });
  assert.deepEqual({ ok: e1.ok, reason: e1.reason, classId: e1.classId }, { ok: true, reason: "enrolled", classId: "main" });
  const link1 = await docData(db, "instructorLinks/inst1_s1");
  assert.equal(link1.classId, "main");
  assert.equal((await docData(db, "users/s1")).instructorId, "inst1");
  assert.notEqual(await docData(db, "groups/cohort_inst1/members/s1"), null, "main room member");
  assert.equal(await docData(db, "groups/cohort_inst1_2/members/s1"), null, "not in the second room");
  const e1b = await links.enrollStudent(mainCode, { uid: "s1" });
  assert.equal(e1b.reason, "already-enrolled", "re-enroll is idempotent");
  console.log("enroll main: link + user link + main-room membership — OK");

  // ---- one class per student: s1 cannot join second while in main ----
  const eX = await links.enrollStudent(secondCode, { uid: "s1" });
  assert.equal(eX.ok, false);
  assert.equal(eX.reason, "other-class");
  assert.equal((await docData(db, "instructorLinks/inst1_s1")).classId, "main", "link unchanged");
  assert.equal(await docData(db, "groups/cohort_inst1_2/members/s1"), null, "no second-room member");
  console.log("other-class: enrolled student blocked from the second class, nothing changed — OK");

  // ---- enroll s2 in second ----
  const e2 = await links.enrollStudent(secondCode, { uid: "s2" });
  assert.deepEqual({ ok: e2.ok, reason: e2.reason, classId: e2.classId }, { ok: true, reason: "enrolled", classId: "second" });
  assert.equal((await docData(db, "instructorLinks/inst1_s2")).classId, "second");
  assert.notEqual(await docData(db, "groups/cohort_inst1_2/members/s2"), null, "second-room member");
  assert.equal(await docData(db, "groups/cohort_inst1/members/s2"), null, "not in the main room");
  console.log("enroll second: link + second-room membership only — OK");

  // ---- pause isolation: pausing main never blocks second ----
  assert.equal(await links.setInviteEnabled("inst1", mainCode, false, "main"), true);
  assert.equal((await docData(db, "instructorInviteCodes/" + mainCode)).inviteEnabled, false);
  const eClosed = await links.enrollStudent(mainCode, { uid: "s3" });
  assert.equal(eClosed.reason, "closed");
  const e3 = await links.enrollStudent(secondCode, { uid: "s3" });
  assert.equal(e3.reason, "enrolled", "second class still enrolls while main is paused");
  assert.equal(await links.setInviteEnabled("inst1", mainCode, true, "main"), true);
  // Pausing second blocks second only.
  assert.equal(await links.setInviteEnabled("inst1", secondCode, false, "second"), true);
  assert.equal((await docData(db, "users/inst1")).inviteEnabled, true, "users-doc flag untouched by a second-class pause");
  const eClosed2 = await links.enrollStudent(secondCode, { uid: "s1" });
  assert.equal(eClosed2.reason, "other-class", "other-class still wins over closed for an enrolled student");
  assert.equal(await links.setInviteEnabled("inst1", secondCode, true, "second"), true);
  console.log("pause isolation: per-class pause, no cross-talk — OK");

  // ---- rotate second: new code, old doc deleted, class doc mirrored ----
  const rotated = await links.rotateInviteCode("inst1", secondCode, "second");
  assert.match(rotated, /^INS-[A-Z0-9]{6}$/);
  assert.notEqual(rotated, secondCode);
  assert.equal(await docData(db, "instructorInviteCodes/" + secondCode), null, "old code doc deleted");
  assert.equal((await docData(db, "instructorInviteCodes/" + rotated)).classId, "second");
  assert.equal((await docData(db, "instructorClasses/inst1_second")).inviteCode, rotated);
  assert.equal((await docData(db, "users/inst1")).inviteCode, mainCode, "main code untouched by a second-class rotate");
  // Rotate main: users doc + class doc both move.
  const rotatedMain = await links.rotateInviteCode("inst1", mainCode, "main");
  assert.equal((await docData(db, "users/inst1")).inviteCode, rotatedMain);
  assert.equal((await docData(db, "instructorClasses/inst1_main")).inviteCode, rotatedMain);
  console.log("rotate: per-class, old code dead, class doc mirrored — OK");

  // ---- release: the RIGHT room ----
  const r2 = await links.releaseEnrollment("inst1", "s2", "inst1");
  assert.equal(r2.ok, true);
  assert.equal(r2.classId, "second");
  assert.equal(await docData(db, "instructorLinks/inst1_s2"), null);
  assert.equal(await docData(db, "groups/cohort_inst1_2/members/s2"), null, "second-room member removed");
  assert.notEqual(await docData(db, "groups/cohort_inst1_2/members/s3"), null, "other second-room member kept");
  assert.equal((await docData(db, "users/s2")).instructorId, "inst1", "instructor removal leaves the user link to self-heal");
  // Self-leave from main clears the user link + the main-room member.
  const r1 = await links.releaseEnrollment("inst1", "s1", "s1");
  assert.equal(r1.ok, true);
  assert.equal(r1.classId, "main");
  assert.equal(await docData(db, "instructorLinks/inst1_s1"), null);
  assert.equal(await docData(db, "groups/cohort_inst1/members/s1"), null);
  assert.equal((await docData(db, "users/s1")).instructorId, null, "self-leave clears the user link");
  // After release, s1 CAN join the second class.
  const e1c = await links.enrollStudent(rotated, { uid: "s1" });
  assert.equal(e1c.reason, "enrolled");
  assert.equal(e1c.classId, "second");
  // Double release is a no-op success.
  const r2b = await links.releaseEnrollment("inst1", "s2", "inst1");
  assert.deepEqual({ ok: r2b.ok, reason: r2b.reason }, { ok: true, reason: "already-released" });
  console.log("release: right room, self-leave clears, switch-after-leave works, double release no-op — OK");

  // ---- setClassEndsAt ----
  const endMain = ts(NOW + 10 * 24 * HOUR);
  assert.equal(await links.setClassEndsAt("inst1", "main", endMain), true);
  assert.equal((await docData(db, "instructorClasses/inst1_main")).endsAt.toMillis(), NOW + 10 * 24 * HOUR);
  assert.equal((await docData(db, "users/inst1")).classEndsAt.toMillis(), NOW + 10 * 24 * HOUR, "legacy field kept in sync");
  const endSecond = ts(NOW + 20 * 24 * HOUR);
  assert.equal(await links.setClassEndsAt("inst1", "second", endSecond), true);
  assert.equal((await docData(db, "instructorClasses/inst1_second")).endsAt.toMillis(), NOW + 20 * 24 * HOUR);
  assert.equal((await docData(db, "users/inst1")).classEndsAt.toMillis(), NOW + 10 * 24 * HOUR, "second-class end never touches the legacy field");
  assert.equal(await links.setClassEndsAt("inst1", "second", null), true);
  assert.equal((await docData(db, "instructorClasses/inst1_second")).endsAt, null);
  console.log("setClassEndsAt: main syncs the legacy field, second is class-doc-only — OK");

  // ---- saveClassWords ----
  const wMain = await links.saveClassWords("inst1", "main", { name: "Lighting Cohort", description: "Learn light.", welcomeMessage: "Welcome in!" });
  assert.deepEqual(wMain, { ok: true, reason: "saved" });
  const gMain = await docData(db, "groups/cohort_inst1");
  assert.equal(gMain.name, "Lighting Cohort");
  assert.equal(gMain.description, "Learn light.");
  assert.equal(gMain.welcomeMessage, "Welcome in!");
  const uMain = await docData(db, "users/inst1");
  assert.equal(uMain.className, "Lighting Cohort", "main words also land on the users doc (A1 mirror source)");
  assert.equal(uMain.classDescription, "Learn light.");
  assert.equal(uMain.welcomeMessage, "Welcome in!");
  assert.equal((await docData(db, "instructorClasses/inst1_main")).name, "Lighting Cohort", "class doc name mirrors");
  const wSecond = await links.saveClassWords("inst1", "second", { name: "Night Cohort", description: "After dark.", welcomeMessage: "Hi night owls." });
  assert.deepEqual(wSecond, { ok: true, reason: "saved" });
  assert.equal((await docData(db, "groups/cohort_inst1_2")).name, "Night Cohort");
  assert.equal((await docData(db, "users/inst1")).className, "Lighting Cohort", "second-class words never touch the users doc (mirror holds main)");
  assert.deepEqual(await links.saveClassWords("inst1", "main", { name: "  ", description: "", welcomeMessage: "" }), { ok: false, reason: "empty-name" });
  assert.deepEqual(await links.saveClassWords("inst1", "main", { name: "x".repeat(81), description: "", welcomeMessage: "" }), { ok: false, reason: "too-long" });
  console.log("saveClassWords: group doc + main users-doc mirror; second is group-only — OK");

  // ---- verify heals into the LINK's room ----
  await db.collection("groups").doc("cohort_inst1_2").collection("members").doc("s1").delete();
  assert.equal(await docData(db, "groups/cohort_inst1_2/members/s1"), null);
  assert.equal(await links.verifyEnrollmentForUser({ uid: "s1" }), "inst1");
  assert.notEqual(await docData(db, "groups/cohort_inst1_2/members/s1"), null, "healed into the second room");
  assert.equal(await docData(db, "groups/cohort_inst1/members/s1"), null, "not healed into the main room");
  // Stale user link (link doc gone, user link set) self-heals to null.
  await db.collection("instructorLinks").doc("inst1_s3").delete();
  assert.equal(await links.verifyEnrollmentForUser({ uid: "s3" }), null);
  assert.equal((await docData(db, "users/s3")).instructorId, null);
  console.log("verify: heals into the link's room; stale user link clears — OK");

  // ---- getInstructorClasses: both classes, distinct links/rooms/ends ----
  const classes = await links.getInstructorClasses("inst1");
  assert.equal(classes.main.exists, true);
  assert.equal(classes.second.exists, true);
  assert.equal(classes.main.inviteCode, rotatedMain);
  assert.equal(classes.second.inviteCode, rotated);
  assert.notEqual(classes.main.inviteCode, classes.second.inviteCode);
  assert.equal(classes.main.roomId, "cohort_inst1");
  assert.equal(classes.second.roomId, "cohort_inst1_2");
  assert.equal(classes.main.endsAt.toMillis(), NOW + 10 * 24 * HOUR);
  assert.equal(classes.second.endsAt, null);
  console.log("getInstructorClasses: both classes, distinct links/rooms/end dates — OK");

  console.log("\nALL INSTRUCTOR-LINKS SELF-TESTS PASSED");
}

main().catch((e) => {
  console.error("TEST FAILED:", (e && e.stack) || e);
  process.exit(1);
});
