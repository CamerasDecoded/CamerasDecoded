/* Self-test for scripts/room-engagement.js (ROOM FLASH + REPLIES).
 * Run: node scripts/room-engagement.test.js (no network)
 * Covers: flash toggle + tally batch on posts/chat/replies,
 * private visibility stamp, nested reply chain + depth flatten,
 * replyCount moves, bell notice, delete keeps children context. */
"use strict";
const assert = require("node:assert/strict");
const { createRoomEngagement, visualDepth, childDepth, snippet, profileHref } =
  require("./room-engagement");

class FakeRef {
  constructor(db, path, id) { this._db = db; this._path = path; this.id = id; }
  async get() {
    const d = this._db._store.get(this._path);
    return { exists: d !== undefined, id: this.id,
      data: () => (d === undefined ? undefined : { ...d }) };
  }
  async set(data, opts) {
    const cur = opts && opts.merge ? { ...(this._db._store.get(this._path) || {}) } : {};
    for (const [k, v] of Object.entries(data)) {
      if (v && v.__inc) cur[k] = (cur[k] || 0) + v.__inc;
      else cur[k] = v;
    }
    this._db._store.set(this._path, cur);
  }
  async update(patch) { return this.set(patch, { merge: true }); }
  async delete() { this._db._store.delete(this._path); }
  collection(sub) { return new FakeCollection(this._db, this._path + "/" + sub); }
}
class FakeCollection {
  constructor(db, path) { this._db = db; this._path = path; }
  doc(id) {
    if (!id) id = "auto" + (++this._db._auto);
    return new FakeRef(this._db, this._path + "/" + id, id);
  }
  orderBy() { return this; }
  limit() { return this; }
  async get() {
    const prefix = this._path + "/";
    const docs = [];
    for (const [k, v] of this._db._store.entries()) {
      if (!k.startsWith(prefix) || k.slice(prefix.length).includes("/")) continue;
      docs.push({ id: k.slice(prefix.length), data: () => ({ ...v }) });
    }
    return { size: docs.length, forEach: (fn) => docs.forEach(fn) };
  }
}
class FakeDb {
  constructor(seed) {
    this._store = new Map(Object.entries(seed || {}).map(([k, v]) => [k, { ...v }]));
    this._auto = 0;
  }
  collection(name) { return new FakeCollection(this, name); }
  batch() {
    const ops = [];
    return {
      set: (ref, data, opts) => ops.push(() => ref.set(data, opts)),
      update: (ref, patch) => ops.push(() => ref.update(patch)),
      delete: (ref) => ops.push(() => ref.delete()),
      commit: async () => { for (const op of ops) await op(); },
    };
  }
}
const fakeFirebase = { firestore: { FieldValue: {
  serverTimestamp: () => ({ __srvTs: true }),
  increment: (n) => ({ __inc: n }),
} } };

async function main() {
  assert.equal(visualDepth(0), 0);
  assert.equal(visualDepth(2), 2);
  assert.equal(visualDepth(9), 2, "mobile flatten caps indent at 2");
  assert.equal(childDepth(0), 1);
  assert.equal(childDepth(30), 12);
  assert.equal(snippet("", "https://x/y.jpg"), "Photo");
  assert.equal(profileHref("u 1"), "/profile.html?u=u%201");

  const db = new FakeDb({
    "groups/g1/posts/p1": { authorUid: "ana", text: "Golden hour", replyCount: 0 },
    "groups/g1/messages/m1": { authorUid: "ben", text: "meet at 6" },
  });
  const eng = createRoomEngagement({ db, firebase: fakeFirebase });

  // Flash a photo post in a private room: reaction + tally move.
  let r = await eng.toggleFlash({ groupId: "g1", kind: "post", itemId: "p1",
    authorUid: "ana", flasherUid: "ben", groupVisibility: "private" });
  assert.equal(r.flashed, true);
  const rx = db._store.get("groups/g1/posts/p1/reactions/ben");
  assert.equal(rx.type, "flash");
  assert.equal(rx.authorUid, "ana");
  assert.equal(rx.groupVisibility, "private");
  assert.equal(rx.authorVis, "ana_private");
  assert.equal(db._store.get("roomFlashCounts/ana").count, 1);
  assert.equal(db._store.get("roomFlashCounts/ana").lastKind, "posts");
  assert.equal([...db._store.keys()].some((k) => k.startsWith("publicFlashReceipts/")), false,
    "private flash writes no public receipt");

  // Un-flash moves the tally back.
  r = await eng.toggleFlash({ groupId: "g1", kind: "post", itemId: "p1",
    authorUid: "ana", flasherUid: "ben", groupVisibility: "private" });
  assert.equal(r.flashed, false);
  assert.equal(db._store.get("roomFlashCounts/ana").count, 0);
  assert.equal(db._store.has("groups/g1/posts/p1/reactions/ben"), false);

  // Reply to a post, then reply to the reply (chain preserved).
  const rep1 = await eng.createReply({ groupId: "g1", kind: "post", itemId: "p1",
    authorUid: "ben", authorName: "Ben", text: "That rim light",
    parentAuthorUid: "ana", parentAuthorName: "Ana",
    quoteText: "Golden hour", parentDepth: 0 });
  assert.equal(db._store.get("groups/g1/posts/p1").replyCount, 1);
  assert.equal(db._store.get("groups/g1/posts/p1").lastReplyBy, "ben");
  const notice = db._store.get("notifications/ana/items/" + rep1.id + "_reply");
  assert.equal(notice.kind, "room-reply");
  assert.equal(notice.href, "/group.html?id=g1");

  const rep2 = await eng.createReply({ groupId: "g1", kind: "post", itemId: "p1",
    authorUid: "ana", authorName: "Ana", text: "Sun did the work",
    parentReplyId: rep1.id, parentAuthorUid: "ben", parentAuthorName: "Ben",
    quoteText: "That rim light", parentDepth: rep1.d.depth });
  assert.equal(rep2.d.depth, 2);
  assert.equal(rep2.d.parentReplyId, rep1.id);
  assert.equal(rep2.d.quoteText, "That rim light");
  assert.equal(db._store.get("groups/g1/posts/p1").replyCount, 2);

  // Flash a reply: tally names the reply path for rules verification.
  await eng.toggleFlash({ groupId: "g1", kind: "post", itemId: "p1",
    replyId: rep2.id, authorUid: "ana", flasherUid: "ben",
    groupVisibility: "public" });
  assert.equal(db._store.get("roomFlashCounts/ana").count, 1);
  assert.equal(db._store.get("roomFlashCounts/ana").lastReplyId, rep2.id);
  const receipt = db._store.get(
    "publicFlashReceipts/room_g1_posts_p1_" + rep2.id + "_ben");
  assert.equal(receipt.authorUid, "ana");
  assert.equal(receipt.visibility, "public");
  const faces = await eng.loadFlashes("g1", "post", "p1", rep2.id);
  assert.deepEqual(faces, ["ben"]);

  // Chat replies use the messages collection.
  const rep3 = await eng.createReply({ groupId: "g1", kind: "chat", itemId: "m1",
    authorUid: "ana", authorName: "Ana", text: "Bring the 35",
    parentAuthorUid: "ben", parentAuthorName: "Ben", quoteText: "meet at 6" });
  assert.equal(db._store.get("groups/g1/messages/m1").replyCount, 1);
  assert.ok(db._store.has("groups/g1/messages/m1/replies/" + rep3.id));

  // Delete a parent reply: count moves back, child quote survives.
  await eng.deleteReply("g1", "post", "p1", rep1.id);
  assert.equal(db._store.get("groups/g1/posts/p1").replyCount, 1);
  const left = await eng.loadReplies("g1", "post", "p1");
  assert.equal(left.length, 1);
  assert.equal(left[0].d.quoteText, "That rim light");

  console.log("room-engagement: flash/tally/replies/chain/delete — OK");
}
main().catch((e) => { console.error(e); process.exit(1); });
