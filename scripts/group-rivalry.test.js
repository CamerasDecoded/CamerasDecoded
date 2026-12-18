/* Self-test for scripts/group-rivalry.js (PART 2 group rivalry,
 * 2026-12-17). Run: node scripts/group-rivalry.test.js
 * Fixtures walk one group duel through its whole lifecycle —
 * challenge from the room, accept, shoot, voting opens (bell
 * fan-out), result, standings, one-tap rematch — plus the honesty
 * fences: unsettled duels never reach standings, declined/expired
 * never reach the room feed, duelists never get their own vote
 * prompt, and a duplicate live pair in the same group blocks.
 */
"use strict";
const assert = require("node:assert/strict");
const R = require("./group-rivalry");

const NOW = Date.parse("2026-12-17T18:00:00Z");
const H = 3600 * 1000;
const ts = (ms) => ({ toMillis: () => ms, seconds: Math.floor(ms / 1000) });

let passed = 0;
function check(name, fn) {
  return Promise.resolve().then(fn).then(() => { passed++; console.log("ok - " + name); });
}

async function main() {
  await check("challenge deep link carries opponent + group stamp", () => {
    assert.equal(
      R.challengeUrl("uidB", "grp1", "Night Crew"),
      "/profile.html?u=uidB&challenge=1&group=grp1&groupName=Night%20Crew");
    assert.equal(R.challengeUrl("uidB", "", ""),
      "/profile.html?u=uidB&challenge=1");
  });

  // The lifecycle fixture: Maya challenges Jordan from the room.
  const base = {
    challengerUid: "maya", challengerName: "Maya", challengerAvatar: "",
    opponentUid: "jordan", opponentName: "Jordan", opponentAvatar: "",
    theme: "Neon rain", brief: "One frame, wet street, neon reflection.",
    groupId: "grp1", groupName: "Night Crew",
    createdAt: ts(NOW - 50 * H), acceptBy: ts(NOW - 26 * H),
    acceptedAt: null, submitBy: null, declinedAt: null,
    voteBy: null, winnerUid: null
  };

  await check("lifecycle phases: pending -> shooting -> voting -> decided", () => {
    const pending = { ...base, acceptBy: ts(NOW + 20 * H) };
    assert.equal(R.duelPhase(pending, NOW), "pending");
    assert.equal(R.isLive(pending, NOW), true);

    const shooting = { ...base, acceptedAt: ts(NOW - 25 * H), submitBy: ts(NOW - H) };
    assert.equal(R.duelPhase(shooting, NOW - 2 * H), "shooting");

    const voting = { ...shooting, voteBy: ts(NOW + 10 * H) };
    assert.equal(R.duelPhase(voting, NOW), "voting");

    // Vote deadline passed but the closer has not settled yet:
    // a result row, NOT a standing.
    const unsettled = { ...shooting, voteBy: ts(NOW - H), winnerUid: "maya" };
    assert.equal(R.duelPhase(unsettled, NOW), "decided");
    assert.equal(R.isSettled(unsettled), false);
    assert.deepEqual(R.standings([unsettled]), []);

    const settled = { ...unsettled, state: "closed", closeReason: "votes" };
    assert.equal(R.isSettled(settled), true);
    assert.equal(R.winnerName(settled), "Maya");
  });

  await check("declined / expired / void never reach the room feed", () => {
    const declined = { ...base, declinedAt: ts(NOW - H) };
    const expired = { ...base, acceptBy: ts(NOW - H) };
    const voided = { ...base, state: "closed", closeReason: "void", winnerUid: null };
    assert.equal(R.duelPhase(declined, NOW), "declined");
    assert.equal(R.duelPhase(expired, NOW), "expired");
    assert.equal(R.duelPhase(voided, NOW), "void");
    assert.deepEqual(R.roomDuels([declined, expired, voided], NOW), []);
  });

  await check("room feed order: voting, shooting, pending, results", () => {
    const voting = { ...base, id: "v", acceptedAt: ts(NOW - 30 * H), submitBy: ts(NOW - 6 * H), voteBy: ts(NOW + 5 * H) };
    const shooting = { ...base, id: "s", acceptedAt: ts(NOW - 2 * H), submitBy: ts(NOW + 22 * H) };
    const pending = { ...base, id: "p", acceptBy: ts(NOW + 20 * H), createdAt: ts(NOW - H) };
    const olderResult = { ...base, id: "r1", state: "closed", closeReason: "votes", winnerUid: "maya", createdAt: ts(NOW - 90 * H) };
    const newerResult = { ...base, id: "r2", state: "closed", closeReason: "default", winnerUid: "jordan", createdAt: ts(NOW - 60 * H) };
    const feed = R.roomDuels([olderResult, pending, newerResult, shooting, voting], NOW);
    assert.deepEqual(feed.map((x) => x.duel.id), ["v", "s", "p", "r2", "r1"]);
    assert.deepEqual(feed.map((x) => x.phase),
      ["voting", "shooting", "pending", "decided", "decided"]);
  });

  await check("standings: settled group duels only, honest W-L", () => {
    const d1 = { ...base, state: "closed", closeReason: "votes", winnerUid: "maya" };
    const d2 = { ...base, challengerUid: "jordan", challengerName: "Jordan",
      opponentUid: "sam", opponentName: "Sam",
      state: "closed", closeReason: "default", winnerUid: "jordan" };
    const d3 = { ...base, challengerUid: "sam", challengerName: "Sam",
      opponentUid: "maya", opponentName: "Maya",
      state: "closed", closeReason: "votes", winnerUid: "maya" };
    const live = { ...base, voteBy: ts(NOW + 3 * H), acceptedAt: ts(NOW - 30 * H), submitBy: ts(NOW - 6 * H) };
    const rows = R.standings([d1, d2, d3, live], { sam: "Sam Rivera" });
    assert.deepEqual(rows.map((r) => [r.uid, r.wins, r.losses, r.played]), [
      ["maya", 2, 0, 2],
      ["jordan", 1, 1, 2],
      ["sam", 0, 2, 2]
    ]);
    assert.equal(rows[2].name, "Sam Rivera"); // roster name wins
  });

  await check("vote prompt recipients: members minus duelists, deduped", () => {
    assert.deepEqual(
      R.voteRecipients(["maya", "jordan", "sam", "sam", "lee", ""], base),
      ["sam", "lee"]);
  });

  await check("bell fan-out: one deterministic doc per member, failures isolated", async () => {
    const writes = [];
    const fakeDb = {
      collection: (name) => ({
        doc: (uid) => ({
          collection: (sub) => ({
            doc: (id) => ({
              set: (payload) => {
                writes.push({ name, uid, sub, id, payload });
                // Lee already has the doc (retry) — rules deny the
                // second create; the rest must still land.
                return uid === "lee"
                  ? Promise.reject(Object.assign(new Error("denied"), { code: "permission-denied" }))
                  : Promise.resolve();
              }
            })
          })
        })
      })
    };
    const fakeFirebase = { firestore: { FieldValue: { serverTimestamp: () => "SERVER_TS" } } };
    const voting = { ...base, voteBy: ts(NOW + 10 * H) };
    const res = await R.notifyGroupVote(fakeDb, fakeFirebase, voting, "duel42",
      ["maya", "jordan", "sam", "lee"]);
    assert.deepEqual(res, { sent: 1, failed: 1 });
    assert.equal(writes.length, 2);
    assert.equal(writes[0].uid, "sam");
    assert.equal(writes[0].id, "duel42_vote");
    assert.equal(writes[0].payload.kind, "group-duel-vote");
    assert.equal(writes[0].payload.href, "/duel.html?d=duel42");
    assert.equal(writes[0].payload.groupId, "grp1");
    assert.equal(writes[0].payload.read, false);
    assert.match(writes[0].payload.body, /Night Crew/);
    // No group stamp = no fan-out at all.
    const none = await R.notifyGroupVote(fakeDb, fakeFirebase,
      { ...base, groupId: "" }, "duel43", ["sam"]);
    assert.deepEqual(none, { sent: 0, failed: 0 });
  });

  await check("one-tap rematch: same pair/theme/group, tapper challenges", () => {
    const settled = { ...base, state: "closed", closeReason: "votes", winnerUid: "maya" };
    const makeTs = (ms) => ({ __ms: ms });
    // Jordan (the loser, was opponent) taps rematch.
    const p = R.rematchPayload(settled, "duel42",
      { uid: "jordan", name: "Jordan", avatar: "j.png" }, NOW, makeTs, "SERVER_TS");
    assert.equal(p.challengerUid, "jordan");
    assert.equal(p.opponentUid, "maya");
    assert.equal(p.opponentName, "Maya");
    assert.equal(p.theme, "Neon rain");
    assert.equal(p.brief, base.brief);
    assert.equal(p.groupId, "grp1");
    assert.equal(p.groupName, "Night Crew");
    assert.equal(p.groupVisibility, "private"); // unstamped legacy group duel rematches private
    assert.equal(p.rematchOf, "duel42");
    assert.equal(p.acceptBy.__ms, NOW + R.DAY_MS);
    assert.equal(p.acceptedAt, null);
    assert.equal(p.winnerUid, null);
    // A non-duelist cannot rematch someone else's duel.
    assert.equal(R.rematchPayload(settled, "duel42",
      { uid: "sam", name: "Sam" }, NOW, makeTs, "SERVER_TS"), null);
    // A plain (non-group) duel rematches without a group stamp.
    const plain = { ...settled, groupId: "", groupName: "" };
    const p2 = R.rematchPayload(plain, "duel9",
      { uid: "maya", name: "Maya" }, NOW, makeTs, "SERVER_TS");
    assert.equal("groupId" in p2, false);
    assert.equal("groupVisibility" in p2, false);
  });

  await check("duplicate guard is group-scoped for group challenges", () => {
    const liveGroup = { ...base, id: "g1", acceptBy: ts(NOW + 5 * H) };
    const livePlain = { ...base, id: "p1", groupId: "", groupName: "", acceptBy: ts(NOW + 5 * H) };
    const settled = { ...base, id: "old", state: "closed", closeReason: "votes", winnerUid: "maya" };
    // Group challenge blocked only by the live duel in this group.
    assert.equal(R.livePairDuel([livePlain], "maya", "jordan", "grp1", NOW), null);
    assert.equal(R.livePairDuel([liveGroup], "jordan", "maya", "grp1", NOW).id, "g1");
    // Plain challenge keeps the any-scope guard.
    assert.equal(R.livePairDuel([liveGroup], "maya", "jordan", "", NOW).id, "g1");
    // Settled duels never block — that is what rematch is for.
    assert.equal(R.livePairDuel([settled], "maya", "jordan", "grp1", NOW), null);
  });

  console.log("\n" + passed + " checks passed");
}

main().catch((err) => { console.error(err); process.exit(1); });
