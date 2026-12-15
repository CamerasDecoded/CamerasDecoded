/* Offline tests for the history backfill planner. Run: node test.js */
"use strict";
const assert = require("node:assert/strict");
const { planHistory } = require("./backfill");

const closed = { id: "c-2026-12-01", data: { state: "closed", lane: "challenge", winnerEntryId: "AbCdEfGhIjKlMnOpQrSt", closesAt: "CLOSED_AT" } };
const plan = planHistory(closed, [
  { id: "AbCdEfGhIjKlMnOpQrSt", data: { imgUrl: "u1", lane: "daily", submittedAt: "S1" }, priv: { authorUid: "uid-winner" } },
  { id: "legacyUid28CharsLongXXXXXX", data: { imgUrl: "u2", submittedAt: "S2" }, priv: null },
  { id: "ZyXwVuTsRqPoNmLkJiHg", data: { imgUrl: "u3", submittedAt: "S3" }, priv: null },
]);
assert.equal(plan.writes.length, 2);
assert.equal(plan.skippedNoAuthor, 1);
assert.equal(plan.writes[0].uid, "uid-winner");
assert.equal(plan.writes[0].doc.winner, true);
assert.equal(plan.writes[1].uid, "legacyUid28CharsLongXXXXXX");
assert.equal(plan.writes[1].doc.lane, "daily");
assert.equal(plan.writes[1].doc.winner, false);

const open = planHistory({ id: "c-x", data: { state: "open" } }, [
  { id: "AbCdEfGhIjKlMnOpQrSt", data: {}, priv: { authorUid: "u" } },
]);
assert.equal(open.skippedRound, true);
assert.equal(open.writes.length, 0);
console.log("arena history backfill planner — OK");
