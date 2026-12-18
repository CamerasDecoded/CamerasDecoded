/* Self-test for scripts/group-room.js (GROUP LOOP FIX 2026-12-17).
 * Run: node scripts/group-room.test.js (no credentials, no network)
 * Fake Firestore models the cohort read fence: a cohort group doc
 * read is denied unless the reader holds a member doc (or owns it),
 * and a member-doc write can be made to fail (rules not pasted yet).
 */
"use strict";
const assert = require("node:assert/strict");
const { createGroupRoom, roomHref, cohortGroupId, badgeText } = require("./group-room");

class FakeRef {
  constructor(db, path, id) { this._db = db; this._path = path; this.id = id; }
  async get() {
    const parts = this._path.split("/");
    if (parts[0] === "groups" && parts.length === 2) {
      const g = this._db._store.get(this._path);
      if (g && g.type === "cohort" && g.ownerUid !== this._db._uid &&
          !this._db._store.has(this._path + "/members/" + this._db._uid)) {
        throw Object.assign(new Error("denied"), { code: "permission-denied" });
      }
    }
    const d = this._db._store.get(this._path);
    return { exists: d !== undefined, id: this.id, data: () => (d === undefined ? undefined : { ...d }) };
  }
  async set(data) {
    if (this._db._failMemberWrite && this._path.includes("/members/") &&
        this._path.startsWith("groups/")) {
      throw Object.assign(new Error("denied"), { code: "permission-denied" });
    }
    this._db._store.set(this._path, { ...data });
  }
  async update(patch) {
    const cur = { ...(this._db._store.get(this._path) || {}) };
    for (const [k, v] of Object.entries(patch)) {
      if (k.includes(".")) {
        const [head, tail] = k.split(".", 2);
        cur[head] = { ...(cur[head] || {}) };
        if (v && v.__del) delete cur[head][tail]; else cur[head][tail] = v;
      } else if (v && v.__union) {
        cur[k] = [...new Set([...(cur[k] || []), v.__union])];
      } else if (v && v.__remove) {
        cur[k] = (cur[k] || []).filter((x) => x !== v.__remove);
      } else if (v && v.__inc) cur[k] = (cur[k] || 0) + v.__inc;
      else cur[k] = v;
    }
    this._db._store.set(this._path, cur);
  }
  async delete() { this._db._store.delete(this._path); }
  collection(sub) { return new FakeCollection(this._db, this._path + "/" + sub); }
}
class FakeCollection {
  constructor(db, path) { this._db = db; this._path = path; this._where = null; this._limit = null; }
  doc(id) { return new FakeRef(this._db, this._path + "/" + id, id); }
  where(field, op, val) { this._where = { field, op, val }; return this; }
  orderBy() { return this; }
  limit(n) { this._limit = n; return this; }
  async add(data) {
    const id = "auto" + (++this._db._auto);
    this._db._store.set(this._path + "/" + id, { ...data });
    return { id };
  }
  async get() {
    const prefix = this._path + "/";
    let docs = [];
    for (const [k, v] of this._db._store.entries()) {
      if (!k.startsWith(prefix) || k.slice(prefix.length).includes("/")) continue;
      docs.push({ id: k.slice(prefix.length), data: () => ({ ...v }) });
    }
    if (this._where) {
      const ms = this._where.val && this._where.val.__ms !== undefined
        ? this._where.val.__ms : this._where.val;
      docs = docs.filter((d) => {
        const t = d.data()[this._where.field];
        if (this._where.op === "==") return t === this._where.val;
        const tms = t && typeof t.toMillis === "function" ? t.toMillis() : t;
        return tms > ms;
      });
    }
    if (this._limit) docs = docs.slice(0, this._limit);
    return { empty: docs.length === 0, size: docs.length,
      forEach: (fn) => docs.forEach(fn) };
  }
}
class FakeDb {
  constructor(seed, uid) {
    this._store = new Map(Object.entries(seed || {}).map(([k, v]) => [k, { ...v }]));
    this._uid = uid; this._failMemberWrite = false; this._auto = 0;
  }
  collection(name) { return new FakeCollection(this, name); }
  async runTransaction(fn) {
    const tx = {
      get: (ref) => ref.get(),
      set: (ref, data) => { ref.set(data); },
      update: (ref, patch) => { ref.update(patch); },
      delete: (ref) => { ref.delete(); },
    };
    return fn(tx);
  }
  batch() {
    const ops = [];
    return {
      delete: (ref) => ops.push(() => ref.delete()),
      set: (ref, data) => ops.push(() => ref.set(data)),
      update: (ref, patch) => ops.push(() => ref.update(patch)),
      commit: async () => { for (const op of ops) await op(); },
    };
  }
}
const fakeFirebase = { firestore: {
  FieldValue: {
    serverTimestamp: () => ({ __srvTs: true }),
    arrayUnion: (v) => ({ __union: v }),
    arrayRemove: (v) => ({ __remove: v }),
    delete: () => ({ __del: true }),
    increment: (n) => ({ __inc: n }),
  },
  Timestamp: { fromMillis: (ms) => ({ __ms: ms, toMillis: () => ms }) },
} };
const tsAt = (ms) => ({ toMillis: () => ms });
const seed = () => ({
  "partners/PART-1": { ownerUid: "owner1", groupId: "grp1", companyName: "Acme Studio",
    branding: { name: "Acme" } },
  "partners/PART-1/members/member1": { uid: "member1", status: "active" },
  "groups/grp1": { type: "cohort", ownerUid: "owner1", partnerId: "PART-1", name: "Acme" },
  "groups/grp1/members/owner1": { role: "owner" },
  "users/member1": { partnerId: "PART-1", instructorId: "inst1" },
  "publicProfiles/inst1": { displayName: "Instructor One" },
});

async function main() {
  assert.equal(roomHref("grp 1"), "/group.html?id=grp%201");
  assert.equal(cohortGroupId("inst1"), "cohort_inst1");

  // resolveRooms: partner + instructor entries; none when unattached.
  let db = new FakeDb(seed(), "member1");
  let room = createGroupRoom({ db, firebase: fakeFirebase });
  let rooms = await room.resolveRooms("member1", { partnerId: "PART-1", instructorId: "inst1" });
  assert.equal(rooms.length, 2);
  assert.deepEqual(rooms[0], { kind: "partner", id: "PART-1", groupId: "grp1",
    label: "Group", name: "Acme", href: "/group.html?id=grp1" });
  assert.equal(rooms[1].href, "/group.html?id=cohort_inst1");
  assert.equal(rooms[1].name, "Instructor One");
  assert.deepEqual(await room.resolveRooms("member1", {}), []);
  console.log("resolveRooms: partner + class entries, none unattached — OK");

  // Heal: seat holder locked out (no room member doc) gets healed.
  let r = await room.ensurePartnerMembership("member1", "PART-1");
  assert.equal(r.ok, true); assert.equal(r.reason, "healed");
  assert.equal(db._store.get("groups/grp1/members/member1").role, "member");
  // Second run: already a member, no rewrite attempted.
  r = await room.ensurePartnerMembership("member1", "PART-1");
  assert.equal(r.ok, true); assert.equal(r.reason, "already-member"); assert.equal(r.healed, false);
  console.log("ensurePartnerMembership: locked-out seat holder healed, then already-member — OK");

  // No seat: never healed into the room.
  db = new FakeDb(seed(), "stranger1");
  room = createGroupRoom({ db, firebase: fakeFirebase });
  r = await room.ensurePartnerMembership("stranger1", "PART-1");
  assert.equal(r.ok, false); assert.equal(r.reason, "no-seat");
  assert.equal(db._store.has("groups/grp1/members/stranger1"), false);
  console.log("ensurePartnerMembership: no seat, no membership — OK");

  // Owner holds no seat but owns the room: already-member.
  db = new FakeDb(seed(), "owner1");
  room = createGroupRoom({ db, firebase: fakeFirebase });
  r = await room.ensurePartnerMembership("owner1", "PART-1");
  assert.equal(r.ok, true); assert.equal(r.reason, "already-member");
  console.log("ensurePartnerMembership: partner owner recognized without a seat — OK");

  // Write denied (rules not pasted yet): honest failure, not swallowed.
  db = new FakeDb(seed(), "member1"); db._failMemberWrite = true;
  room = createGroupRoom({ db, firebase: fakeFirebase });
  r = await room.ensurePartnerMembership("member1", "PART-1");
  assert.equal(r.ok, false); assert.equal(r.reason, "write-failed");
  assert.equal(r.href, "/group.html?id=grp1");
  console.log("ensurePartnerMembership: denied write surfaces as write-failed — OK");

  // ensureForGroup: only the user's own partner room heals.
  db = new FakeDb(seed(), "member1");
  room = createGroupRoom({ db, firebase: fakeFirebase });
  r = await room.ensureForGroup("member1", "someone-elses-room");
  assert.equal(r.ok, false); assert.equal(r.reason, "other-room");
  r = await room.ensureForGroup("member1", "grp1");
  assert.equal(r.ok, true); assert.equal(r.reason, "healed");
  r = await room.ensureForGroup("nobody", "grp1");
  assert.equal(r.ok, false);
  console.log("ensureForGroup: own room heals, other rooms refused — OK");


  /* ---- Stage 4 fixtures ---- */
  assert.equal(badgeText(3), "3"); assert.equal(badgeText(14), "9+");

  // Unread: chat + posts + announcement since lastSeen, own excluded.
  db = new FakeDb({
    "groups/club1": { type: "club", ownerUid: "owner1", memberCount: 3,
      pinnedAnnouncement: { text: "Shoot Saturday", updatedAt: tsAt(5000) } },
    "groups/club1/members/member1": { role: "member" },
    "groups/club1/messages/m1": { authorUid: "other", createdAt: tsAt(2000) },
    "groups/club1/messages/m2": { authorUid: "member1", createdAt: tsAt(3000) },
    "groups/club1/messages/m3": { authorUid: "other", createdAt: tsAt(500) },
    "groups/club1/posts/p1": { authorUid: "other", createdAt: tsAt(4000) },
    "groups/club1/posts/p0": { authorUid: "member1", createdAt: tsAt(100),
      lastReplyAt: tsAt(4500), lastReplyBy: "other", replyCount: 1 },
    "users/member1": { groupLastSeen: { club1: tsAt(1000) } },
  }, "member1");
  room = createGroupRoom({ db, firebase: fakeFirebase });
  let un = await room.unreadForRoom("member1", "club1", 1000);
  assert.deepEqual(un, { chat: 1, posts: 1, replies: 1, announcement: 1, total: 4 });
  // No baseline: zero, and unreadForRooms stamps the baseline.
  un = await room.unreadForRoom("member1", "club1", 0);
  assert.equal(un.total, 0);
  let badges = await room.unreadForRooms("member1",
    [{ groupId: "club1" }, { groupId: "crew9" }],
    { groupLastSeen: { club1: tsAt(1000) } });
  assert.equal(badges.club1.total, 4);
  assert.equal(badges.crew9.total, 0);
  assert.ok(db._store.get("users/member1").groupLastSeen.crew9.__srvTs);
  // Room visit clears: markSeen stamps lastSeen.
  assert.equal(await room.markSeen("member1", "club1"), true);
  assert.ok(db._store.get("users/member1").groupLastSeen.club1.__srvTs);
  console.log("unread: chat+posts+replies+announcement counted, own excluded, baseline + clear — OK");

  // Own list memory: remember/forget (crew list source).
  await room.rememberGroup("member1", "crew9");
  await room.rememberGroup("member1", "crew9");
  assert.deepEqual(db._store.get("users/member1").joinedGroupIds, ["crew9"]);
  await room.forgetGroup("member1", "crew9");
  assert.deepEqual(db._store.get("users/member1").joinedGroupIds, []);
  assert.equal(db._store.get("users/member1").groupLastSeen.crew9, undefined);
  console.log("own list: remember once, forget clears id + lastSeen — OK");

  // Waitlist: still full -> waiting, no notice, no claim attempted.
  db = new FakeDb({
    "partners/PART-1": { ownerUid: "owner1", groupId: "grp1", companyName: "Acme",
      seatPool: 2, seatsUsed: 2, joinEnabled: true },
    "partners/PART-1/waitlist/member1": { uid: "member1" },
    "users/member1": { waitlistPartnerId: "PART-1", waitlistCode: "JOIN-ABC123" },
  }, "member1");
  room = createGroupRoom({ db, firebase: fakeFirebase });
  let claimCalls = 0;
  const fakeClaim = async () => { claimCalls++; return { ok: true, reason: "claimed" }; };
  let w = await room.checkWaitlist("member1",
    { waitlistPartnerId: "PART-1", waitlistCode: "JOIN-ABC123" }, fakeClaim);
  assert.equal(w.state, "waiting"); assert.equal(claimCalls, 0);
  assert.equal([...db._store.keys()].some((k) => k.startsWith("notifications/")), false);
  // Seat opens -> promoted: claim runs, waitlist + stamps clear, inbox notice written.
  db._store.get("partners/PART-1").seatsUsed = 1;
  w = await room.checkWaitlist("member1",
    { waitlistPartnerId: "PART-1", waitlistCode: "JOIN-ABC123" }, fakeClaim);
  assert.equal(w.state, "promoted"); assert.equal(claimCalls, 1);
  assert.equal(w.href, "/group.html?id=grp1");
  assert.equal(db._store.has("partners/PART-1/waitlist/member1"), false);
  assert.equal(db._store.get("users/member1").waitlistPartnerId, null);
  const notice = [...db._store.entries()].find(([k]) => k.startsWith("notifications/member1/items/"));
  assert.ok(notice); assert.equal(notice[1].kind, "waitlist-promotion");
  assert.equal(notice[1].read, false); assert.equal(notice[1].href, "/group.html?id=grp1");
  assert.deepEqual(db._store.get("users/member1").joinedGroupIds, ["grp1"]);
  // Already seated / not waitlisted: none.
  w = await room.checkWaitlist("member1", { partnerId: "PART-1" }, fakeClaim);
  assert.equal(w.state, "none");
  console.log("waitlist: full waits silently, open seat promotes + inbox notice — OK");

  // Mod assign: owner makes/removes mod; owner row + self refused.
  db = new FakeDb({
    "groups/club1": { type: "club", ownerUid: "owner1", memberCount: 3 },
    "groups/club1/members/owner1": { role: "owner" },
    "groups/club1/members/member1": { role: "member" },
  }, "owner1");
  room = createGroupRoom({ db, firebase: fakeFirebase });
  r = await room.setMemberRole("owner1", "club1", "member1", "mod");
  assert.equal(r.ok, true);
  assert.equal(db._store.get("groups/club1/members/member1").role, "mod");
  r = await room.setMemberRole("owner1", "club1", "member1", "member");
  assert.equal(r.ok, true);
  assert.equal(db._store.get("groups/club1/members/member1").role, "member");
  r = await room.setMemberRole("owner1", "club1", "owner1", "member");
  assert.equal(r.ok, false);
  r = await room.setMemberRole("owner1", "club1", "member1", "owner");
  assert.equal(r.ok, false); assert.equal(r.reason, "bad-args");
  console.log("mod assign: make/remove mod, owner row and owner-role refused — OK");

  // Club leave: member doc gone, count -1, own list forgotten.
  db = new FakeDb({
    "groups/crew1": { type: "crew", ownerUid: "owner1", memberCount: 4 },
    "groups/crew1/members/member1": { role: "member" },
    "groups/grp1": { type: "cohort", ownerUid: "owner1", memberCount: 4 },
    "groups/grp1/members/member1": { role: "member" },
    "users/member1": { joinedGroupIds: ["crew1"], groupLastSeen: { crew1: tsAt(1) } },
  }, "member1");
  room = createGroupRoom({ db, firebase: fakeFirebase });
  r = await room.leaveClub("member1", "crew1");
  assert.equal(r.ok, true);
  assert.equal(db._store.has("groups/crew1/members/member1"), false);
  assert.equal(db._store.get("groups/crew1").memberCount, 3);
  assert.deepEqual(db._store.get("users/member1").joinedGroupIds, []);
  // Cohort leave refused here (seat release owns it); owner refused.
  r = await room.leaveClub("member1", "grp1");
  assert.equal(r.ok, false); assert.equal(r.reason, "cohort");
  db._store.set("groups/crew1/members/owner1", { role: "owner" });
  r = await room.leaveClub("owner1", "crew1");
  assert.equal(r.ok, false); assert.equal(r.reason, "owner");
  console.log("leave: crew member leaves clean, cohort + owner refused — OK");


  // HOST MODEL: labels, quiet state, transfer, remove, pin/quiet bells.
  const { roleLabel } = require("./group-room");
  assert.equal(roleLabel("owner"), "HOST");
  assert.equal(roleLabel("mod"), "CO-HOST");
  assert.equal(roleLabel("cohost"), "CO-HOST");
  assert.equal(roleLabel("member"), "");
  db = new FakeDb({
    "groups/club1": { type: "club", ownerUid: "owner1", ownerName: "Old Host",
      memberCount: 3, hostLastActiveAt: tsAt(1000) },
    "groups/club1/members/owner1": { role: "owner" },
    "groups/club1/members/mod1": { role: "mod" },
    "groups/club1/members/member1": { role: "member" },
  }, "owner1");
  room = createGroupRoom({ db, firebase: fakeFirebase });
  const DAY = 86400000;
  assert.equal(room.quietState({ hostLastActiveAt: tsAt(DAY) }, 3 * DAY).quiet, false);
  assert.equal(room.quietState({ hostLastActiveAt: tsAt(DAY) }, 5 * DAY).quiet, true);
  assert.equal(room.quietState({}, 4 * DAY).unknown, true);
  assert.equal(room.quietState({ hostSinceAt: tsAt(3 * DAY) }, 4 * DAY).quiet, false);
  // Cohost removes a member; removed list + count move; host/cohost protected.
  r = await room.removeMember("mod1", "club1", "member1");
  assert.equal(r.ok, true);
  assert.equal(db._store.has("groups/club1/members/member1"), false);
  assert.deepEqual(db._store.get("groups/club1").removedMemberUids, ["member1"]);
  assert.equal(db._store.get("groups/club1").memberCount, 2);
  r = await room.removeMember("mod1", "club1", "owner1");
  assert.equal(r.ok, false); assert.equal(r.reason, "host");
  db._store.set("groups/club1/members/mod2", { role: "mod" });
  r = await room.removeMember("mod1", "club1", "mod2");
  assert.equal(r.ok, false); assert.equal(r.reason, "cohost");
  r = await room.allowBack("mod1", "club1", "member1");
  assert.equal(r.ok, true);
  assert.deepEqual(db._store.get("groups/club1").removedMemberUids, []);
  // Transfer club host to cohost; old host becomes cohost and can leave.
  r = await room.transferHost("owner1", "club1", "mod1", { targetName: "New Host" });
  assert.equal(r.ok, true);
  assert.equal(db._store.get("groups/club1").ownerUid, "mod1");
  assert.equal(db._store.get("groups/club1").ownerName, "New Host");
  assert.equal(db._store.get("groups/club1/members/mod1").role, "owner");
  assert.equal(db._store.get("groups/club1/members/owner1").role, "mod");
  r = await room.leaveClub("owner1", "club1");
  assert.equal(r.ok, true);
  // Non-host transfer refused; instructor room transfer refused.
  r = await room.transferHost("mod2", "club1", "mod2", {});
  assert.equal(r.ok, false);
  db._store.set("groups/cohort_i1", { type: "cohort", ownerUid: "inst1" });
  db._store.set("groups/cohort_i1/members/stu1", { role: "member" });
  db._store.set("groups/cohort_i1/members/inst1", { role: "owner" });
  db._uid = "inst1";
  r = await room.transferHost("inst1", "cohort_i1", "stu1", {});
  assert.equal(r.ok, false); assert.equal(r.reason, "instructor-room");
  // Partner transfer moves tenant + admin stamps in the same batch.
  db = new FakeDb({
    "groups/grp1": { type: "cohort", ownerUid: "owner1", partnerId: "PART-1" },
    "groups/grp1/members/owner1": { role: "owner" },
    "groups/grp1/members/member1": { role: "member" },
    "partners/PART-1": { ownerUid: "owner1", groupId: "grp1" },
    "users/owner1": { partnerRole: "partner_admin", partnerId: "PART-1" },
    "users/member1": { partnerRole: "member", partnerId: "PART-1" },
  }, "owner1");
  room = createGroupRoom({ db, firebase: fakeFirebase });
  r = await room.transferHost("owner1", "grp1", "member1", { targetName: "New Partner Host" });
  assert.equal(r.ok, true);
  assert.equal(db._store.get("partners/PART-1").ownerUid, "member1");
  assert.equal(db._store.get("users/member1").partnerRole, "partner_admin");
  assert.equal(db._store.get("users/owner1").partnerRole, null);
  assert.equal(db._store.get("users/owner1").partnerId, null);
  assert.equal(db._store.get("groups/grp1/members/owner1").role, "mod");
  // Pin bell fan-out + quiet nudge shape.
  r = await room.notifyPinned("member1", "grp1", "Acme", ["member1", "owner1", "x1"], "12345");
  assert.equal(r.sent, 2);
  const pin = db._store.get("notifications/owner1/items/pin_grp1_12345");
  assert.equal(pin.kind, "room-pin"); assert.equal(pin.href, "/group.html?id=grp1");
  const quietGroup = { ownerUid: "member1", hostLastActiveAt: tsAt(DAY) };
  r = await room.maybeQuietNudge("owner1", "grp1", quietGroup, "Acme", "Wrapped", 6 * DAY);
  assert.equal(r.sent, true);
  const qn = [...db._store.entries()].find(([k]) => k.includes("/quiet_grp1_"));
  assert.ok(qn); assert.equal(qn[1].kind, "room-quiet");
  assert.ok(qn[1].body.includes("Tonight: Wrapped"));
  r = await room.maybeQuietNudge("member1", "grp1", quietGroup, "Acme", "Wrapped", 6 * DAY);
  assert.equal(r.sent, false);
  console.log("host model: labels, quiet, remove/allow-back, club+partner transfer, pin/quiet bells — OK");


  // REQUEST TO JOIN: request + bell routing, one pending, withdraw,
  // decline cooldown, partner approve claims seat, full waitlists,
  // promotion, club approve, instructor approve.
  db = new FakeDb({
    "groups/grp1": { type: "cohort", ownerUid: "owner1", partnerId: "PART-1",
      name: "Acme Room", visibility: "private" },
    "groups/grp1/members/owner1": { role: "owner" },
    "groups/grp1/members/mod1": { role: "mod" },
    "partners/PART-1": { ownerUid: "owner1", groupId: "grp1",
      seatPool: 2, seatsUsed: 1, joinCode: "JOIN-ABC123", joinEnabled: true },
    "partnerJoinCodes/JOIN-ABC123": { partnerId: "PART-1", seatsUsed: 1 },
    "users/req1": {}, "users/req2": {}, "users/req3": {},
    "joinRequestRouting/grp1": { groupId: "grp1", ownerUid: "owner1",
      cohostUids: ["mod1"] },
  }, "req1");
  room = createGroupRoom({ db, firebase: fakeFirebase });
  r = await room.requestToJoin("req1", "grp1", { name: "Rae One", handle: "rae" });
  assert.equal(r.ok, true); assert.equal(r.bellSent, 2);
  assert.equal(db._store.get("groups/grp1/joinRequests/req1").status, "pending");
  assert.deepEqual(db._store.get("users/req1").joinRequestGroupIds, ["grp1"]);
  assert.ok(db._store.has("notifications/owner1/items/joinreq_grp1_req1_1"));
  assert.ok(db._store.has("notifications/mod1/items/joinreq_grp1_req1_1"));
  // Second tap: still one pending, no new bell cycle.
  r = await room.requestToJoin("req1", "grp1", { name: "Rae One" });
  assert.equal(r.reason, "pending");
  assert.equal(db._store.get("groups/grp1/joinRequests/req1").cycle, 1);
  // Pending wall lists it; a plain member cannot decide.
  let pending = await room.listPendingJoinRequests("grp1");
  assert.equal(pending.length, 1); assert.equal(pending[0].uid, "req1");
  db._uid = "owner1";
  r = await room.decideJoinRequest("req2", "grp1", "req1", "approve");
  assert.equal(r.ok, false); assert.equal(r.reason, "not-host");
  // Cohost approves: seat + counters + user link + member + bell.
  r = await room.decideJoinRequest("mod1", "grp1", "req1", "approve");
  assert.equal(r.ok, true); assert.equal(r.status, "approved");
  assert.equal(db._store.get("partners/PART-1").seatsUsed, 2);
  assert.equal(db._store.get("partnerJoinCodes/JOIN-ABC123").seatsUsed, 2);
  assert.equal(db._store.get("users/req1").partnerId, "PART-1");
  assert.equal(db._store.get("groups/grp1/members/req1").role, "member");
  assert.equal(db._store.get("groups/grp1/joinRequests/req1").groupName, "Acme Room");
  assert.ok(db._store.has("notifications/req1/items/joinreq_grp1_1_approved"));
  // Pool now full: next approval waitlists with code stamped.
  await room.requestToJoin("req2", "grp1", { name: "Rae Two" });
  r = await room.decideJoinRequest("owner1", "grp1", "req2", "approve");
  assert.equal(r.status, "waitlisted");
  assert.equal(db._store.get("groups/grp1/joinRequests/req2").joinCode, "JOIN-ABC123");
  assert.ok(db._store.has("partners/PART-1/waitlist/req2"));
  assert.equal(db._store.has("groups/grp1/members/req2"), false);
  // Promotion on return claims through the injected claim.
  let promoted = await room.promoteWaitlistedRequest("req2", "grp1",
    async (code, u) => ({ ok: true, reason: "claimed", code, uid: u.uid }));
  assert.equal(promoted.state, "promoted");
  assert.equal(db._store.get("groups/grp1/joinRequests/req2").status, "approved");
  assert.equal(db._store.has("partners/PART-1/waitlist/req2"), false);
  // Decline: silent, cooldown blocks re-request, no group name.
  await room.requestToJoin("req3", "grp1", { name: "Rae Three" });
  r = await room.decideJoinRequest("owner1", "grp1", "req3", "decline");
  assert.equal(r.status, "declined");
  const declined = db._store.get("groups/grp1/joinRequests/req3");
  assert.equal(declined.groupName, undefined);
  assert.equal([...db._store.keys()].some((k) =>
    k.startsWith("notifications/req3/")), false);
  r = await room.requestToJoin("req3", "grp1", { name: "Rae Three" });
  assert.equal(r.ok, false); assert.equal(r.reason, "declined");
  assert.equal(room.joinRequestState(declined, Date.now()).canRequest, false);
  assert.equal(room.joinRequestState(declined,
    Date.now() + 8 * 86400000).canRequest, true);
  // Withdraw pending clears the dashboard mirror.
  db._store.set("groups/club9", { type: "club", ownerUid: "owner9",
    name: "Night Club", visibility: "private", memberCount: 3 });
  db._store.set("groups/club9/members/owner9", { role: "owner" });
  db._store.set("users/req3", { joinRequestGroupIds: ["grp1"] });
  await room.requestToJoin("req3", "club9", { name: "Rae Three" });
  r = await room.withdrawJoinRequest("req3", "club9");
  assert.equal(r.ok, true);
  assert.equal(db._store.get("groups/club9/joinRequests/req3").status, "withdrawn");
  assert.deepEqual(db._store.get("users/req3").joinRequestGroupIds, ["grp1"]);
  // Club approve adds member + count.
  await room.requestToJoin("req3", "club9", { name: "Rae Three" });
  r = await room.decideJoinRequest("owner9", "club9", "req3", "approve");
  assert.equal(r.status, "approved");
  assert.equal(db._store.get("groups/club9").memberCount, 4);
  // Instructor approve enrolls with the real link shape.
  db._store.set("groups/cohort_inst9", { type: "cohort",
    ownerUid: "inst9", name: "Inst Class", visibility: "private" });
  db._store.set("groups/cohort_inst9/members/inst9", { role: "owner" });
  db._store.set("users/req1", { joinRequestGroupIds: ["grp1"] });
  await room.requestToJoin("req1", "cohort_inst9", { name: "Rae One" });
  db._uid = "inst9";
  r = await room.decideJoinRequest("inst9", "cohort_inst9", "req1", "approve");
  assert.equal(r.status, "approved");
  const link = db._store.get("instructorLinks/inst9_req1");
  assert.equal(link.status, "active"); assert.equal(link.classId, "main");
  assert.equal(db._store.get("users/req1").instructorId, "inst9");
  // Dashboard list reads the mirror ids only.
  const mine = await room.listMyJoinRequests("req3", ["grp1", "club9", "nope"]);
  assert.equal(mine.length, 2);
  console.log("request to join: bell, seat claim, waitlist+promote, decline cooldown, withdraw, club+instructor approve — OK");

  console.log("group-room.test.js: all checks passed");
}
main().catch((e) => { console.error(e); process.exit(1); });
