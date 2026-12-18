/* Self-test for scripts/winner-spotlight.js (PART 3, 2026-12-17).
 * Run: node scripts/winner-spotlight.test.js (no network)
 * Fixtures only — invented names here never reach a surface; the
 * module itself renders nothing without a real record. */
"use strict";
const assert = require("node:assert/strict");
const WS = require("./winner-spotlight");

const NOW = Date.parse("2026-12-17T23:30:00-06:00"); // 11:30 PM CST
const members = { "uid-maya": true, "uid-jo": true };
let passed = 0;
function check(name, fn) { fn(); passed++; console.log("ok - " + name); }
async function acheck(name, fn) { await fn(); passed++; console.log("ok - " + name); }

check("arena win by a member tonight qualifies", () => {
  const c = WS.arenaCandidate("c-2026-12-17", {
    state: "closed", winnerUid: "uid-maya", winnerEntryId: "e1",
    title: "Wrapped", lane: "challenge",
    closesAt: { seconds: Date.parse("2026-12-17T23:00:00-06:00") / 1000 }
  }, members);
  assert.equal(c.kind, "arena");
  assert.equal(WS.isTonight(c.closedMs, NOW), true);
});
check("arena win by a non-member never spotlights", () => {
  assert.equal(WS.arenaCandidate("c-1", {
    state: "closed", winnerUid: "uid-stranger", winnerEntryId: "e1",
    closesAt: NOW
  }, members), null);
});
check("open/voting round never spotlights", () => {
  assert.equal(WS.arenaCandidate("c-1", {
    state: "voting", winnerUid: "uid-maya", winnerEntryId: "e1", closesAt: NOW
  }, members), null);
});
check("group duel win qualifies; other-group duel does not", () => {
  const duel = {
    groupId: "g1", state: "closed", closeReason: "votes",
    winnerUid: "uid-jo", challengerUid: "uid-jo", opponentUid: "uid-maya",
    challengerName: "Jo", opponentName: "Maya", theme: "Neon Rain",
    closedAt: { toMillis: () => NOW - 3600000 }
  };
  const c = WS.duelCandidate("d1", duel, "g1", members);
  assert.equal(c.winnerName, "Jo");
  assert.equal(c.loserName, "Maya");
  assert.equal(WS.duelCandidate("d1", duel, "g-other", members), null);
  assert.equal(WS.duelCandidate("d1", { ...duel, groupId: undefined }, "g1", members), null);
});
check("expired/declined/void duels have no winner to spotlight", () => {
  for (const r of ["expired", "declined", "void"]) {
    assert.equal(WS.duelCandidate("d1", {
      groupId: "g1", state: "closed", closeReason: r,
      winnerUid: "uid-jo", closedAt: NOW
    }, "g1", members), null);
  }
});
check("pickLatest respects recency window and future guard", () => {
  const old = { closedMs: NOW - 10 * 86400000 };
  const fresh = { closedMs: NOW - 3600000 };
  const future = { closedMs: NOW + 86400000 };
  assert.equal(WS.pickLatest([old], NOW, 7), null);
  assert.equal(WS.pickLatest([old, fresh, future], NOW, 7), fresh);
  assert.equal(WS.pickLatest([], NOW, 7), null);
});
check("share payload: tonight only when really tonight, result link outward", () => {
  const win = { kind: "arena", id: "c-2026-12-17", winnerName: "Maya",
    title: "Wrapped", closedMs: NOW - 1800000 };
  const p = WS.sharePayload(win, "Riverside Camera Club", "g1",
    "https://camerasdecoded.com", NOW);
  assert.match(p.text, /Maya from Riverside Camera Club won the Arena "Wrapped" tonight/);
  assert.equal(p.url, "https://camerasdecoded.com/arena-winner.html?round=c-2026-12-17");
  assert.equal(p.roomUrl, "https://camerasdecoded.com/group.html?id=g1");
  const older = WS.sharePayload({ ...win, closedMs: NOW - 3 * 86400000 },
    "Riverside Camera Club", "g1", "https://camerasdecoded.com", NOW);
  assert.doesNotMatch(older.text, /tonight/);
  assert.match(older.text, /on Mon, Dec 14/);
});

/* Fake Firestore: where('winnerUid','in',[...]) + where('groupId','==') */
function fakeDb(store) {
  function coll(path) {
    return {
      doc(id) {
        return {
          collection(sub) { return coll(path + "/" + id + "/" + sub); },
          async get() {
            const d = store[path + "/" + id];
            return { exists: d !== undefined, id, data: () => d };
          }
        };
      },
      where(field, op, val) { this._w = { field, op, val }; return this; },
      limit() { return this; },
      async get() {
        const docs = [];
        for (const [p, d] of Object.entries(store)) {
          const parts = p.split("/");
          if (parts.slice(0, -1).join("/") !== path) continue;
          if (this._w) {
            const v = d[this._w.field];
            if (this._w.op === "in" && !this._w.val.includes(v)) continue;
            if (this._w.op === "==" && v !== this._w.val) continue;
          }
          docs.push({ id: parts[parts.length - 1], data: () => d });
        }
        return { forEach: (fn) => docs.forEach(fn) };
      }
    };
  }
  return { collection: (name) => coll(name) };
}

(async () => {
  await acheck("load: latest member win across arena + group duel, enriched", async () => {
    const db = fakeDb({
      "groups/g1/members/uid-maya": { role: "member" },
      "groups/g1/members/uid-jo": { role: "member" },
      "arenaRounds/c-2026-12-16": { state: "closed", winnerUid: "uid-maya",
        winnerEntryId: "e9", title: "The Queue", lane: "challenge",
        closesAt: NOW - 86400000 },
      "arenaRounds/c-2026-12-16/entries/e9": { imgUrl: "https://img.example/queue.jpg" },
      "duels/d7": { groupId: "g1", state: "closed", closeReason: "votes",
        winnerUid: "uid-jo", challengerUid: "uid-maya", opponentUid: "uid-jo",
        challengerName: "Maya", opponentName: "Jo", theme: "Neon Rain",
        closedAt: NOW - 3600000 },
      "duels/d7/entries/uid-jo": { imgUrl: "https://img.example/neon.jpg" },
      "publicProfiles/uid-jo": { displayName: "Jo Park", avatarUrl: "https://img.example/jo.jpg" }
    });
    const win = await WS.createWinnerSpotlight({ db })
      .load({ groupId: "g1", maxAgeDays: 7, nowMs: NOW });
    assert.equal(win.kind, "duel"); // newer than the Arena win
    assert.equal(win.winnerName, "Jo Park");
    assert.equal(win.imageUrl, "https://img.example/neon.jpg");
  });
  await acheck("load: honest empty when no member win on record", async () => {
    const db = fakeDb({
      "groups/g1/members/uid-maya": { role: "member" },
      "arenaRounds/c-2026-12-17": { state: "closed", winnerUid: "uid-stranger",
        winnerEntryId: "e1", title: "Wrapped", closesAt: NOW - 1800000 },
      "duels/d9": { state: "closed", closeReason: "votes",
        winnerUid: "uid-maya", closedAt: NOW - 1800000 } // no groupId: not a group duel
    });
    const win = await WS.createWinnerSpotlight({ db })
      .load({ groupId: "g1", maxAgeDays: 7, nowMs: NOW });
    assert.equal(win, null);
  });
  await acheck("shareWin: Web Share first, cancel is not an error", async () => {
    const win = { kind: "duel", id: "d7", winnerName: "Jo", title: "Neon Rain",
      closedMs: NOW - 3600000 };
    let shared = null;
    const r1 = await WS.shareWin(win, "Riverside", "g1", {
      nowMs: NOW, origin: "https://camerasdecoded.com",
      navigator: { share: async (p) => { shared = p; } }
    });
    assert.equal(r1.method, "share");
    assert.equal(shared.url, "https://camerasdecoded.com/duel.html?d=d7");
    const abort = new Error("cancelled"); abort.name = "AbortError";
    const r2 = await WS.shareWin(win, "Riverside", "g1", {
      nowMs: NOW, origin: "https://camerasdecoded.com",
      navigator: { share: async () => { throw abort; } }
    });
    assert.equal(r2.method, "cancelled");
  });
  await acheck("shareWin: clipboard fallback when no Web Share", async () => {
    const win = { kind: "arena", id: "c-2026-12-17", winnerName: "Maya",
      title: "Wrapped", closedMs: NOW - 1800000 };
    let copied = "";
    const r = await WS.shareWin(win, "Riverside", "g1", {
      nowMs: NOW, origin: "https://camerasdecoded.com",
      navigator: { clipboard: { writeText: async (t) => { copied = t; } } }
    });
    assert.equal(r.method, "copy");
    assert.match(copied, /arena-winner\.html\?round=c-2026-12-17/);
    const room = await WS.copyRoomLink("g1", {
      origin: "https://camerasdecoded.com",
      navigator: { clipboard: { writeText: async (t) => { copied = t; } } }
    });
    assert.equal(room.method, "copy");
    assert.equal(copied, "https://camerasdecoded.com/group.html?id=g1");
  });
  console.log("\n" + passed + " checks passed");
})().catch((e) => { console.error(e); process.exit(1); });
