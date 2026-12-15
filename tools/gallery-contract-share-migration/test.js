"use strict";

const assert = require("assert");
const { migrate, isValidToken } = require("./migrate");

class FakeDoc {
  constructor(db, path) {
    this.db = db;
    this.path = path;
    this.id = path.split("/").pop();
    this.ref = this;
  }
  collection(name) {
    return new FakeCollection(this.db, this.path + "/" + name);
  }
  async get() {
    const data = this.db.store.get(this.path);
    return {
      exists: data !== undefined,
      id: this.id,
      ref: this,
      data: () => (data === undefined ? undefined : structuredClone(data)),
    };
  }
  async set(data) {
    this.db.store.set(this.path, structuredClone(data));
  }
  async update(data) {
    const current = this.db.store.get(this.path);
    if (current === undefined) throw new Error("missing doc " + this.path);
    this.db.store.set(this.path, Object.assign({}, current, structuredClone(data)));
  }
  async delete() {
    this.db.store.delete(this.path);
  }
}

class FakeCollection {
  constructor(db, path) {
    this.db = db;
    this.path = path;
  }
  doc(id) {
    return new FakeDoc(this.db, this.path + "/" + id);
  }
  async get() {
    const prefix = this.path + "/";
    const docs = [];
    for (const path of this.db.store.keys()) {
      if (!path.startsWith(prefix)) continue;
      const rest = path.slice(prefix.length);
      if (rest.includes("/")) continue;
      const ref = new FakeDoc(this.db, path);
      docs.push({
        id: ref.id,
        ref,
        data: () => structuredClone(this.db.store.get(path)),
      });
    }
    return {
      empty: docs.length === 0,
      size: docs.length,
      docs,
      forEach(fn) { docs.forEach(fn); },
    };
  }
}

class FakeDb {
  constructor(seed) {
    this.store = new Map(Object.entries(structuredClone(seed)));
  }
  collection(name) {
    return new FakeCollection(this, name);
  }
  get(path) {
    return this.store.get(path);
  }
}

const GTOKEN = "G".repeat(32);
const CTOKEN = "C".repeat(32);

function seed() {
  return {
    "users/u1": { name: "Operator" },
    "users/u1/galleries/g1": {
      title: "Wedding",
      clientName: "Client",
      images: ["https://example.test/1.jpg"],
      photographerName: "Operator",
      businessLogo: null,
      token: GTOKEN,
      expiresAt: null,
      viewCount: 3,
      createdAt: "created",
      showcase: true,
      showcaseAt: "showcased",
    },
    "users/u1/galleries/g1/annotations/a1": {
      photoIndex: 0, x: 10, y: 20, text: "note", authorName: "Client",
      resolved: false, createdAt: "t",
    },
    "users/u1/galleryShares/orphan-token-orphan-token-orphan12": {
      galleryId: "gone", title: "Orphan", images: [], viewCount: 0,
    },
    "users/u1/contracts/c1": {
      template: "portrait", templateName: "Portrait", fileName: "c.pdf",
      business: {}, businessLogo: null, client: {}, job: {}, clauses: [],
      status: "sent", operatorSigned: true, operatorSignature: "sig",
      operatorSignedAt: "t", signToken: CTOKEN, clientSigned: false,
      clientSignature: null, clientSignedAt: null, sentAt: "t", createdAt: "t",
    },
    "users/u1/contracts/c2": {
      template: "portrait", status: "draft", signToken: "D".repeat(32),
    },
  };
}

async function run() {
  assert.strictEqual(isValidToken(GTOKEN), true);
  assert.strictEqual(isValidToken("short"), false);
  assert.strictEqual(isValidToken("has spaces has spaces has spaces!!"), false);

  // Dry run writes nothing.
  const dryDb = new FakeDb(seed());
  const dry = await migrate(dryDb, { dryRun: true });
  assert.strictEqual(dry.blockers, 0);
  assert.strictEqual(dryDb.get("users/u1/galleryShares/" + GTOKEN), undefined);
  assert.strictEqual(dry.counts.gallerySharesWritten, 1);
  assert.strictEqual(dry.counts.contractSharesSkippedDraft, 1);

  // Live run creates share + mirror, copies annotation, deletes orphan.
  const db = new FakeDb(seed());
  const live = await migrate(db, { dryRun: false });
  assert.strictEqual(live.blockers, 0);
  const share = db.get("users/u1/galleryShares/" + GTOKEN);
  assert.strictEqual(share.galleryId, "g1");
  assert.strictEqual(share.viewCount, 3);
  assert.strictEqual("token" in share, false);
  assert.ok(db.get("users/u1/galleryShares/" + GTOKEN + "/annotations/a1"));
  const mirror = db.get("users/u1/showcaseGalleries/g1");
  assert.strictEqual(mirror.showcase, true);
  assert.strictEqual("clientName" in mirror, false);
  assert.strictEqual("token" in mirror, false);
  assert.strictEqual(
    db.get("users/u1/galleryShares/orphan-token-orphan-token-orphan12"),
    undefined
  );
  const contractShare = db.get("users/u1/contractShares/" + CTOKEN);
  assert.strictEqual(contractShare.contractId, "c1");
  assert.strictEqual(contractShare.status, "sent");
  assert.strictEqual("signToken" in contractShare, false);

  // Client signs the share; re-run must not un-sign it and must sync
  // the private record. View count on the share must survive.
  const signedShare = db.get("users/u1/contractShares/" + CTOKEN);
  signedShare.status = "signed";
  signedShare.clientSigned = true;
  signedShare.clientSignature = "client-sig";
  signedShare.clientSignedAt = "signed-at";
  db.store.set("users/u1/contractShares/" + CTOKEN, signedShare);
  const galleryShare = db.get("users/u1/galleryShares/" + GTOKEN);
  galleryShare.viewCount = 9;
  db.store.set("users/u1/galleryShares/" + GTOKEN, galleryShare);

  const rerun = await migrate(db, { dryRun: false });
  assert.strictEqual(rerun.blockers, 0);
  assert.strictEqual(db.get("users/u1/contractShares/" + CTOKEN).status, "signed");
  assert.strictEqual(db.get("users/u1/contracts/c1").status, "signed");
  assert.strictEqual(db.get("users/u1/contracts/c1").clientSignature, "client-sig");
  assert.strictEqual(db.get("users/u1/galleryShares/" + GTOKEN).viewCount, 9);

  // Invalid token blocks the rules paste.
  const badDb = new FakeDb({
    "users/u2": {},
    "users/u2/galleries/g9": { title: "Bad", images: [], token: "short" },
  });
  const bad = await migrate(badDb, { dryRun: false });
  assert.strictEqual(bad.blockers, 1);
  assert.strictEqual(bad.counts.gallerySharesSkippedInvalidToken, 1);

  console.log("gallery-contract-share-migration tests passed");
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
