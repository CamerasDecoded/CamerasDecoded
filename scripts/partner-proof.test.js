/* Self-test for scripts/partner-proof.js (PART 1 proof panel, 2026-12-17).
 * Run: node scripts/partner-proof.test.js (no credentials, no network)
 * Fixtures pin the counts logic: member intersection, dedupe, missing
 * profile = not counted (never zero), failed source = null (never
 * zero), capped = lower-bound flag, streak threshold.
 */
"use strict";
const assert = require("node:assert/strict");
const { computeProof, loadProof, tonightRoundId } = require("./partner-proof");

// --- tonight round id: Chicago date, not UTC ---
// 2026-12-18T02:00Z is still Dec 17 evening in Chicago (CST, UTC-6).
assert.equal(tonightRoundId(Date.UTC(2026, 11, 18, 2, 0)), "c-2026-12-17");
assert.equal(tonightRoundId(Date.UTC(2026, 11, 17, 18, 0)), "c-2026-12-17");

// --- fixture roster ---
const members = ["a", "b", "c", "d"];
const profiles = {
  a: { displayName: "Ana", arenaWins: 3, streakDays: 9 },
  b: { displayName: "Bo", arenaWins: 0, streakDays: 1 },
  c: { username: "cy.shoots", streakDays: 4 }, // no arenaWins synced yet
  // d: no public profile at all
};
const proof = computeProof({
  memberUids: members,
  profiles,
  duelRecords: { a: { wins: 2 }, b: { wins: 5 } }, // c/d: no record = 0 held
  enteredUids: ["a", "c", "c", "outsider"],          // dedupe + intersect
  activityUids: ["a", "b", "outsider", "a"],
});
assert.equal(proof.memberCount, 4);
assert.equal(proof.enteredTonight, 2);
assert.deepEqual(proof.enteredNames, ["Ana", "cy.shoots"]);
assert.equal(proof.activeThisWeek, 2);
assert.equal(proof.arenaWins, 3);
assert.equal(proof.arenaWinsCounted, 2, "only a+b carry arenaWins; c/d unknown, not zero");
assert.deepEqual(proof.topArenaWinner, { uid: "a", name: "Ana", wins: 3 });
assert.equal(proof.duelWins, 7);
assert.equal(proof.duelCounted, 4);
assert.equal(proof.onStreak, 2, "streakDays >= 2 (Ana 9, Cy 4); Bo at 1 is not on a streak");
assert.equal(proof.streakCounted, 3);
assert.deepEqual(proof.longestStreak, { uid: "a", name: "Ana", days: 9 });

// --- honest empty: members, nothing happened ---
const quiet = computeProof({ memberUids: members, profiles, enteredUids: [], activityUids: [] });
assert.equal(quiet.enteredTonight, 0);
assert.equal(quiet.activeThisWeek, 0);
assert.deepEqual(quiet.enteredNames, []);

// --- no members ---
const none = computeProof({ memberUids: [], profiles: {}, enteredUids: ["a"], activityUids: ["a"] });
assert.equal(none.memberCount, 0);
assert.equal(none.enteredTonight, 0);
assert.equal(none.arenaWins, 0);
assert.equal(none.longestStreak, null);

// --- failed sources are unavailable (null), never zero ---
const down = computeProof({ memberUids: members, profiles, enteredUids: null, activityUids: null });
assert.equal(down.enteredTonight, null);
assert.equal(down.activeThisWeek, null);
const capped = computeProof({ memberUids: members, profiles, enteredUids: ["a"],
  activityUids: ["a"], enteredCapped: true, activityCapped: true, activityPartial: true });
assert.equal(capped.enteredCapped, true);
assert.equal(capped.activityCapped, true);
assert.equal(capped.activityPartial, true);

// --- failed duel read drops that member from coverage, not to zero wins ---
const duelDown = computeProof({ memberUids: members, profiles,
  duelRecords: { a: { wins: 2 } }, duelFailed: ["b"], enteredUids: [], activityUids: [] });
assert.equal(duelDown.duelWins, 2);
assert.equal(duelDown.duelCounted, 3);

// --- garbage numbers never count ---
const garbage = computeProof({ memberUids: ["a"],
  profiles: { a: { displayName: "Ana", arenaWins: "3", streakDays: -2 } },
  enteredUids: [], activityUids: [] });
assert.equal(garbage.arenaWins, 0);
assert.equal(garbage.arenaWinsCounted, 0);
assert.equal(garbage.streakCounted, 0);

// --- loadProof against a fake Firestore ---
function snapOf(docs) {
  return { size: docs.length, forEach: (fn) => docs.forEach((d, i) =>
    fn({ id: "doc" + i, data: () => d })) };
}
class FakeQuery {
  constructor(db, path) { this._db = db; this._path = path; this._wheres = []; }
  where(f, op, v) { this._wheres.push([f, op, v]); return this; }
  orderBy() { return this; }
  limit() { return this; }
  doc(id) {
    const ref = new FakeQuery(this._db, this._path + "/" + id);
    ref.get = async () => {
      const d = this._db._docs[this._path + "/" + id];
      if (d === "FAIL") throw new Error("denied");
      return { exists: d !== undefined, data: () => d };
    };
    return ref;
  }
  collection(sub) { return new FakeQuery(this._db, this._path + "/" + sub); }
  async get() {
    const rows = this._db._rows[this._path];
    if (rows === "FAIL") throw new Error("denied");
    return snapOf((rows || []).filter((r) =>
      this._wheres.every(([f, op, v]) =>
        op === "==" ? r[f] === v : true))); // range lanes pre-filtered in fixtures
  }
}
const fakeDb = {
  _rows: {
    feedItems: [
      { type: "arena_entry", targetId: "c-2026-12-17", actorUid: "a" },
      { type: "arena_entry", targetId: "c-2026-12-17", actorUid: "outsider" },
      { type: "arena_entry", targetId: "c-2026-12-16", actorUid: "b" },
      { type: "post", actorUid: "b" },
    ],
    "groups/g1/posts": [{ authorUid: "c" }],
    "groups/g1/messages": "FAIL", // one room lane down -> partial, not null
  },
  _docs: { "duelRecords/a": { wins: 2 }, "duelRecords/b": "FAIL" },
  collection(path) { return new FakeQuery(this, path); },
};
const fakeFirebase = { firestore: { Timestamp: { fromMillis: (ms) => ms } } };

(async () => {
  const loaded = await loadProof({ db: fakeDb, firebase: fakeFirebase }, {
    groupId: "g1", memberUids: members, profiles,
    nowMs: Date.UTC(2026, 11, 17, 18, 0),
  });
  assert.equal(loaded.roundId, "c-2026-12-17");
  assert.equal(loaded.enteredTonight, 1, "only Ana of the members entered tonight");
  // Activity: feed a+b (+outsider dropped) and room post c; messages lane failed.
  assert.equal(loaded.activeThisWeek, 3);
  assert.equal(loaded.activityPartial, true);
  assert.equal(loaded.duelWins, 2);
  assert.equal(loaded.duelCounted, 3, "Bo's failed duel read is uncovered, not zero");

  // Every activity lane down + entered down -> nulls, still resolves.
  const deadDb = { _rows: { feedItems: "FAIL" }, _docs: {},
    collection(path) { return new FakeQuery(this, path); } };
  const dead = await loadProof({ db: deadDb, firebase: fakeFirebase }, {
    groupId: null, memberUids: members, profiles,
    nowMs: Date.UTC(2026, 11, 17, 18, 0),
  });
  assert.equal(dead.enteredTonight, null);
  assert.equal(dead.activeThisWeek, null);
  assert.equal(dead.arenaWins, 3, "profile-sourced counts survive feed failure");

  console.log("partner-proof: all assertions passed");
})().catch((e) => { console.error(e); process.exit(1); });
