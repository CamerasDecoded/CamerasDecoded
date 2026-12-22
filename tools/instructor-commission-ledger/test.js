/* Self-test for the instructor commission ledger (ledger-logic.js +
 * ledger.js + stripe.js). Run: node test.js (no credentials, no
 * network, no install).
 * Proves:
 *   - pure logic: rate math per plan (weekly 40% $4.99 -> $2.00,
 *     monthly 40% $14.99 -> $6.00, annual 25% $119 -> $29.75),
 *     unknown plan -> null;
 *     instructor resolution (link wins, user-doc fallback, mismatch
 *     skips, neither skips); enrollment-before-conversion boundary
 *     (enrolled exactly at conversion credits, 1ms after does not);
 *     Stripe Payment Link response parsing.
 *   - fake-db run 1: linked student credited with the right amount
 *     + totals incremented; already-credited conversion skipped;
 *     enrolled-after-conversion not credited; no-link student not
 *     credited; non-instructor link target not credited; unknown
 *     plan flagged as needs-amount (never fabricated); Stripe price
 *     drift flagged, never recorded; demo rows ignored by the
 *     totals repair (demo-inflated totals corrected to the ledger
 *     sum, loudly); orphan ledger entry reported; Stripe
 *     unavailable -> recorded from the map with stripeVerified:false.
 *   - fake-db run 2: idempotent no-op (no double credit, totals
 *     unchanged, state unchanged).
 */
"use strict";
const assert = require("node:assert/strict");
const L = require("./ledger-logic");
const { runLedger } = require("./ledger");
const { parsePaymentLinksResponse } = require("./stripe");

const HOUR = 3600000;

// ---- pure logic ----
assert.deepEqual(L.commissionForPlan("weekly"), { plan: "weekly", priceCents: 499, rate: 0.4, commissionCents: 200 });
assert.deepEqual(L.commissionForPlan("monthly"), { plan: "monthly", priceCents: 1499, rate: 0.4, commissionCents: 600 });
assert.deepEqual(L.commissionForPlan("annual"), { plan: "annual", priceCents: 11900, rate: 0.25, commissionCents: 2975 });
assert.equal(L.commissionForPlan("lifetime"), null);
assert.equal(L.commissionForPlan(undefined), null);
assert.equal(L.commissionDocId("buyer1"), "pro_buyer1");
assert.equal(L.centsToDollars(2975), 29.75);
assert.equal(L.commissionRateForPlan("annual"), 0.25);
assert.equal(L.commissionRateForPlan("monthly"), 0.4);
assert.equal(L.buildCommissionDoc({ buyerUid: "ax", plan: "annual", priceCents: 11900, commissionCents: 2975, nowMs: 0 }).rate, 0.25);
console.log("pure logic: weekly/monthly 40%, annual 25%, unknown plan -> null, doc id, cents->dollars — OK");

const linkA = { instructorUid: "inst1", studentUid: "s1", status: "active" };
assert.deepEqual(L.resolveInstructor(linkA, { instructorId: "inst1" }), { instructorUid: "inst1", source: "link" });
assert.deepEqual(L.resolveInstructor(linkA, {}), { instructorUid: "inst1", source: "link" });
assert.deepEqual(L.resolveInstructor(null, { instructorId: "inst1" }), { instructorUid: "inst1", source: "user-doc" });
assert.deepEqual(L.resolveInstructor({ instructorUid: "inst1", status: "released" }, { instructorId: "inst1" }),
  { instructorUid: "inst1", source: "user-doc" });
assert.deepEqual(L.resolveInstructor(linkA, { instructorId: "inst2" }), { skip: true, reason: "link-user-mismatch" });
assert.deepEqual(L.resolveInstructor(null, {}), { skip: true, reason: "no-link" });
assert.deepEqual(L.resolveInstructor(null, null), { skip: true, reason: "no-link" });
console.log("pure logic: link wins, user-doc fallback, mismatch + no-link skip — OK");

const CONV = 1000000000000;
assert.equal(L.enrolledBeforeConversion(CONV, CONV), true);
assert.equal(L.enrolledBeforeConversion(CONV - 1, CONV), true);
assert.equal(L.enrolledBeforeConversion(CONV + 1, CONV), false);
assert.equal(L.enrolledBeforeConversion(null, CONV), false);
assert.equal(L.enrolledBeforeConversion(CONV, null), false);
assert.equal(L.conversionMs({ createdAt: { toMillis: () => CONV }, fulfilledAt: { toMillis: () => CONV + 1 } }), CONV);
assert.equal(L.conversionMs({ fulfilledAt: { toMillis: () => CONV + 1 } }), CONV + 1);
assert.equal(L.conversionMs({}), null);
console.log("pure logic: enrolled-at-or-before-conversion boundary, conversion-time fallback — OK");

const stripeJson = {
  data: [
    { url: "https://buy.stripe.com/weekly123", line_items: { data: [{ price: { unit_amount: 499, currency: "usd" } }] } },
    { url: "https://buy.stripe.com/annual123", line_items: { data: [{ price: { unit_amount: 11900, currency: "usd" } }] } },
    { url: "https://buy.stripe.com/noprice", line_items: { data: [] } },
    { url: "https://buy.stripe.com/monthly123", line_items: { data: [{ price: { unit_amount: 1499, currency: "usd" } }] } },
  ],
};
const parsed = parsePaymentLinksResponse(stripeJson);
assert.equal(parsed.size, 3);
assert.deepEqual(parsed.get("https://buy.stripe.com/weekly123"), { amountCents: 499, currency: "usd" });
assert.deepEqual(parsed.get("https://buy.stripe.com/annual123"), { amountCents: 11900, currency: "usd" });
assert.equal(parsed.get("https://buy.stripe.com/noprice"), undefined);
assert.deepEqual(parsePaymentLinksResponse({ data: [] }), new Map());
console.log("pure logic: Stripe Payment Links response parsing (priceless link skipped) — OK");

// ---- fake Firestore (mirrors tools/cohort-closer/test.js, plus
// set() on refs and batches — the ledger writes commission docs). ----
function norm(v) {
  if (v == null) return null;
  if (typeof v.toMillis === "function") return v.toMillis();
  if (v instanceof Date) return v.getTime();
  return v;
}

class FakeRef {
  constructor(db, path, id) {
    this._db = db; this._path = path; this.id = id; this.path = path;
  }
  async get() {
    const d = this._db._store.get(this._path);
    return { exists: d !== undefined, id: this.id, ref: this, data: () => (d === undefined ? undefined : { ...d }) };
  }
  async set(data) { this._db._store.set(this._path, { ...data }); }
  async update(data) {
    const cur = this._db._store.get(this._path);
    if (cur === undefined) throw new Error("update on missing doc " + this._path);
    this._db._store.set(this._path, { ...cur, ...data });
  }
  async delete() { this._db._store.delete(this._path); }
  collection(sub) { return new FakeCollection(this._db, this._path + "/" + sub); }
}

class FakeQuery {
  constructor(db, path, wheres, lim) {
    this._db = db; this._path = path; this._wheres = wheres || []; this._lim = lim || null;
  }
  where(field, op, value) {
    return new FakeQuery(this._db, this._path, this._wheres.concat([[field, op, value]]), this._lim);
  }
  limit(n) { return new FakeQuery(this._db, this._path, this._wheres, n); }
  async get() {
    const prefix = this._path + "/";
    const docs = [];
    for (const [path, data] of this._db._store) {
      if (!path.startsWith(prefix)) continue;
      if (path.slice(prefix.length).includes("/")) continue; // direct children only
      let match = true;
      for (const [field, op, value] of this._wheres) {
        const sv = norm(data[field]);
        const qv = norm(value);
        if (op === "==") { if (sv !== qv) { match = false; break; } }
        else if (op === "<=") { if (sv == null || qv == null || sv > qv) { match = false; break; } }
        else throw new Error("fake query: unsupported op " + op);
      }
      if (!match) continue;
      const id = path.slice(prefix.length);
      const ref = new FakeRef(this._db, path, id);
      docs.push({ id, ref, data: () => ({ ...data }) });
    }
    const sliced = this._lim != null ? docs.slice(0, this._lim) : docs;
    return { docs: sliced, empty: sliced.length === 0, size: sliced.length };
  }
}

class FakeBatch {
  constructor(db) { this._db = db; this._ops = []; }
  set(ref, data) { this._ops.push({ op: "set", ref, fields: data }); return this; }
  delete(ref) { this._ops.push({ op: "delete", ref }); return this; }
  update(ref, fields) { this._ops.push({ op: "update", ref, fields }); return this; }
  async commit() {
    for (const o of this._ops) {
      if (o.op === "delete") { this._db._store.delete(o.ref._path); continue; }
      if (o.op === "set") { this._db._store.set(o.ref._path, { ...o.fields }); continue; }
      const cur = this._db._store.get(o.ref._path);
      if (cur === undefined) throw new Error("update on missing doc " + o.ref.path);
      this._db._store.set(o.ref._path, { ...cur, ...o.fields });
    }
  }
}

class FakeCollection {
  constructor(db, path) { this._db = db; this._path = path; }
  doc(id) { return new FakeRef(this._db, this._path + "/" + id, id); }
  where(field, op, value) { return new FakeQuery(this._db, this._path, [[field, op, value]]); }
  limit(n) { return new FakeQuery(this._db, this._path, [], n); }
  async get() { return new FakeQuery(this._db, this._path, []).get(); }
}

class FakeDb {
  constructor(seed) {
    this._store = new Map();
    for (const [path, data] of Object.entries(seed || {})) this._store.set(path, { ...data });
  }
  collection(name) { return new FakeCollection(this, name); }
  batch() { return new FakeBatch(this); }
}

function dump(db) {
  const out = {};
  for (const [path, data] of db._store) {
    out[path] = {};
    for (const [k, v] of Object.entries(data)) out[path][k] = norm(v);
  }
  return out;
}

// ---- fake-db integration test ----
const NOW = Date.UTC(2026, 11, 10, 8, 5, 0); // 02:05 CST Dec 10 2026
const ts = (ms) => ({ toMillis: () => ms });
const T0 = NOW - 30 * 24 * HOUR; // conversions ~30 days ago

const seed = {
  "config/payments": {
    weekly: "https://buy.stripe.com/weekly123",
    monthly: "https://buy.stripe.com/monthly123",
    annual: "https://buy.stripe.com/annual123",
  },
  "users/inst1": { role: "Instructor", totalCommissionEarned: 10, totalReferrals: 0 }, // $10 is demo-inflated (see demo row below)
  "users/inst2": { role: "Instructor", totalCommissionEarned: 6, totalCommissionEarnedCents: 600, totalReferrals: 1 },
  "users/inst3": { role: "Operator" }, // not an instructor
  "users/s1": { instructorId: "inst1", instructorEnrolledAt: ts(T0 - 5 * 24 * HOUR), displayName: "Student One" },
  "users/s2": { instructorId: "inst1", instructorEnrolledAt: ts(T0 + 2 * 24 * HOUR), displayName: "Student Two" },
  "users/s3": { displayName: "Student Three" }, // no link at all
  "users/s4": { instructorId: "inst3", instructorEnrolledAt: ts(T0 - 5 * 24 * HOUR) },
  "users/s5": { instructorId: "inst1", instructorEnrolledAt: ts(T0 - 5 * 24 * HOUR) },
  "users/s6": { instructorId: "inst1", instructorEnrolledAt: ts(T0 - 5 * 24 * HOUR) },
  "users/s7": { instructorId: "inst2", instructorEnrolledAt: ts(T0 - 5 * 24 * HOUR), displayName: "Student Seven" },
  "users/s8": { instructorId: "inst1", instructorEnrolledAt: ts(T0 - 5 * 24 * HOUR) },
  "users/s9": { displayName: "Student Nine" }, // orphan ledger entry below, no proRequest
  "instructorLinks/inst1_s1": { instructorUid: "inst1", studentUid: "s1", status: "active", enrolledAt: ts(T0 - 5 * 24 * HOUR) },
  "instructorLinks/inst1_s2": { instructorUid: "inst1", studentUid: "s2", status: "active", enrolledAt: ts(T0 + 2 * 24 * HOUR) }, // enrolled AFTER paying
  "instructorLinks/inst3_s4": { instructorUid: "inst3", studentUid: "s4", status: "active", enrolledAt: ts(T0 - 5 * 24 * HOUR) },
  "instructorLinks/inst1_s5": { instructorUid: "inst1", studentUid: "s5", status: "active", enrolledAt: ts(T0 - 5 * 24 * HOUR) },
  "instructorLinks/inst1_s6": { instructorUid: "inst1", studentUid: "s6", status: "active", enrolledAt: ts(T0 - 5 * 24 * HOUR) },
  "instructorLinks/inst2_s7": { instructorUid: "inst2", studentUid: "s7", status: "active", enrolledAt: ts(T0 - 5 * 24 * HOUR) },
  "instructorLinks/inst1_s8": { instructorUid: "inst1", studentUid: "s8", status: "active", enrolledAt: ts(T0 - 5 * 24 * HOUR) },
  "proRequests/s1": { uid: "s1", email: "s1@example.com", displayName: "Student One", plan: "weekly", status: "active", createdAt: ts(T0), fulfilledAt: ts(T0 + HOUR) },
  "proRequests/s2": { uid: "s2", email: "s2@example.com", displayName: "Student Two", plan: "monthly", status: "active", createdAt: ts(T0), fulfilledAt: ts(T0 + HOUR) },
  "proRequests/s3": { uid: "s3", email: "s3@example.com", displayName: "Student Three", plan: "annual", status: "active", createdAt: ts(T0), fulfilledAt: ts(T0 + HOUR) },
  "proRequests/s4": { uid: "s4", email: "s4@example.com", displayName: "Student Four", plan: "weekly", status: "active", createdAt: ts(T0), fulfilledAt: ts(T0 + HOUR) },
  "proRequests/s5": { uid: "s5", email: "s5@example.com", displayName: "Student Five", plan: "annual", status: "active", createdAt: ts(T0), fulfilledAt: ts(T0 + HOUR), commissionStatus: "recorded", commissionId: "pro_s5" },
  "proRequests/s6": { uid: "s6", email: "s6@example.com", displayName: "Student Six", plan: "lifetime", status: "active", createdAt: ts(T0), fulfilledAt: ts(T0 + HOUR) },
  "proRequests/s7": { uid: "s7", email: "s7@example.com", displayName: "Student Seven", plan: "monthly", status: "active", createdAt: ts(T0), fulfilledAt: ts(T0 + HOUR) },
  "proRequests/s8": { uid: "s8", email: "s8@example.com", displayName: "Student Eight", plan: "annual", status: "active", createdAt: ts(T0), fulfilledAt: ts(T0 + HOUR) },
  "proRequests/s9": { uid: "s9", email: "s9@example.com", displayName: "Student Nine", plan: "weekly", status: "declined", createdAt: ts(T0) },
  // Already-credited conversion (s5, recorded at the old 40%
  // annual rate — history is never rewritten) + a pre-existing ledger entry
  // for inst2 that the repair pass must leave alone, + a demo row
  // under inst1 (partner-dashboard style) that must be ignored.
  // The inst2/s9 doc is the ORPHAN: buyer s9's request was declined,
  // so its ledger entry has no matching active conversion.
  // inst2's seeded totals ($6.00 / 1) match exactly the pre-existing
  // s9 ledger doc, so the repair pass leaves inst2 alone.
  "users/inst1/commissions/pro_s5": {
    amount: 47.6, amountCents: 4760, currency: "usd", rate: 0.4, status: "pending",
    buyerUid: "s5", proRequestId: "s5", plan: "annual", productName: "Pro — Annual",
    priceCents: 11900, stripeVerified: true, amountSource: "plan-price-map",
    source: "instructor-commission-ledger", createdAt: ts(T0 + HOUR),
  },
  "users/inst2/commissions/pro_s9": {
    amount: 6, amountCents: 600, currency: "usd", rate: 0.4, status: "pending",
    buyerUid: "s9", proRequestId: "s9", plan: "monthly", productName: "Pro — Monthly",
    priceCents: 1499, stripeVerified: true, amountSource: "plan-price-map",
    source: "instructor-commission-ledger", createdAt: ts(T0 + HOUR),
  },
  "users/inst1/commissions/demo1": {
    productName: "Camera Confidence Guide (demo)", amount: 10, status: "pending",
    createdAt: ts(T0), purchaseId: "demo-1", purchaseAmount: 50, rate: 0.2,
    tier: "partner", isDemo: true,
  },
};

// Stripe cross-check: weekly + monthly match the map; annual is
// DRIFTED (live link charges $129, map says $119) -> s8 flagged.
const stripePrices = new Map([
  ["https://buy.stripe.com/weekly123", { amountCents: 499, currency: "usd" }],
  ["https://buy.stripe.com/monthly123", { amountCents: 1499, currency: "usd" }],
  ["https://buy.stripe.com/annual123", { amountCents: 12900, currency: "usd" }],
]);

async function main() {
  // Silence the report printout during tests (it still writes the
  // file to /tmp — harmless — but the console dump is noise here).
  const origLog = console.log;
  console.log = () => {};
  const db = new FakeDb(seed);
  const r1 = await runLedger(db, NOW, stripePrices);
  console.log = origLog;

  // Counts: 8 active requests (s9 is declined, excluded); 2
  // recorded (s1 weekly, s7 monthly); 5 flagged (s2 enrolled-after,
  // s3 no-link, s4 not-instructor, s6 needs-amount, s8 drift);
  // 1 already credited (s5); 1 orphan (inst2's s9 doc); 1 totals
  // repair (inst1: $12.00 post-recording -> ledger sum $49.60).
  assert.deepEqual(
    { requests: r1.counts.requests, recorded: r1.counts.recorded, recordedCents: r1.counts.recordedCents,
      flagged: r1.counts.flagged, alreadyCredited: r1.counts.alreadyCredited,
      orphans: r1.counts.orphans, repaired: r1.counts.repaired, noLedger: r1.counts.noLedger },
    { requests: 8, recorded: 2, recordedCents: 800, flagged: 5, alreadyCredited: 1,
      orphans: 1, repaired: 1, noLedger: 5 });
  console.log("run 1 counts: 8 requests, 2 recorded ($8.00), 5 flagged, 1 already-credited, 1 orphan, 1 repaired — OK");

  const state = dump(db);

  // s1 credited: weekly $4.99 -> $2.00, Stripe verified, marker recorded.
  const c1 = state["users/inst1/commissions/pro_s1"];
  assert.equal(c1.amountCents, 200);
  assert.equal(c1.amount, 2);
  assert.equal(c1.rate, 0.4);
  assert.equal(c1.status, "pending");
  assert.equal(c1.payoutMethod, "stripe-connect");
  assert.equal(c1.payoutStatus, "pending");
  assert.equal(c1.buyerUid, "s1");
  assert.equal(c1.proRequestId, "s1");
  assert.equal(c1.plan, "weekly");
  assert.equal(c1.productName, "Pro — Weekly");
  assert.equal(c1.stripeVerified, true);
  assert.equal(c1.source, "instructor-commission-ledger");
  assert.equal(c1.buyerName, "Student One");
  assert.equal(state["proRequests/s1"].commissionStatus, "recorded");
  assert.equal(state["proRequests/s1"].commissionId, "pro_s1");
  console.log("s1 credited: weekly $4.99 -> $2.00 commission, Stripe verified, marker recorded — OK");

  // s7 credited: monthly $14.99 -> $6.00; inst2 totals $6.00 + $6.00 = $12.00, 2 referrals.
  const c7 = state["users/inst2/commissions/pro_s7"];
  assert.equal(c7.amountCents, 600);
  assert.equal(c7.amount, 6);
  assert.equal(c7.rate, 0.4);
  assert.equal(c7.stripeVerified, true);
  assert.equal(state["users/inst2"].totalCommissionEarnedCents, 1200);
  assert.equal(state["users/inst2"].totalCommissionEarned, 12);
  assert.equal(state["users/inst2"].totalReferrals, 2);
  console.log("s7 credited: monthly $14.99 -> $6.00; inst2 totals $12.00 / 2 referrals — OK");

  // inst1 totals repaired: phase 1 wrote $10.00 demo-inflated + $2.00
  // new = $12.00 / 1; the repair pass corrects to the ledger sum
  // ($47.60 s5 + $2.00 s1 = $49.60, 2 referrals). The demo row is
  // NOT counted and NOT deleted (removal is Phase 4).
  assert.equal(state["users/inst1"].totalCommissionEarnedCents, 4960);
  assert.equal(state["users/inst1"].totalCommissionEarned, 49.6);
  assert.equal(state["users/inst1"].totalReferrals, 2);
  assert.notEqual(state["users/inst1/commissions/demo1"], undefined);
  console.log("inst1 totals repaired: demo-inflated $10 -> ledger sum $49.60 / 2 referrals; demo row left alone — OK");

  // Flagged conversions: no commission doc, marker stamped with reason.
  assert.equal(state["users/inst1/commissions/pro_s2"], undefined);
  assert.equal(state["proRequests/s2"].commissionFlag, "enrolled-after-conversion");
  assert.equal(state["proRequests/s2"].commissionStatus, "flagged");
  assert.equal(state["users/inst1/commissions/pro_s3"], undefined);
  assert.equal(state["proRequests/s3"].commissionFlag, "no-link");
  assert.equal(state["proRequests/s3"].commissionStatus, "no-link");
  assert.equal(state["users/inst3/commissions/pro_s4"], undefined);
  assert.equal(state["proRequests/s4"].commissionFlag, "not-instructor");
  assert.equal(state["users/inst1/commissions/pro_s6"], undefined);
  assert.equal(state["proRequests/s6"].commissionFlag, "needs-amount");
  assert.equal(state["proRequests/s6"].commissionStatus, "needs-amount");
  assert.equal(state["users/inst1/commissions/pro_s8"], undefined);
  assert.equal(state["proRequests/s8"].commissionFlag, "stripe-price-drift");
  console.log("flagged: enrolled-after / no-link / not-instructor / needs-amount / stripe-drift — no commission, marker stamped — OK");

  // Already-credited s5: untouched (same doc, same totals contribution).
  assert.equal(state["users/inst1/commissions/pro_s5"].amountCents, 4760);
  assert.equal(state["proRequests/s5"].commissionStatus, "recorded");
  console.log("already-credited conversion skipped, doc untouched — OK");

  // Report: both mismatch directions + repair + drift reason present.
  assert.match(r1.report, /## FLAGGED — NO LEDGER ENTRY/);
  assert.match(r1.report, /\[FLAG\] buyer `s2` — enrolled-after-conversion/);
  assert.match(r1.report, /\[FLAG\] buyer `s6` — needs-amount/);
  assert.match(r1.report, /\[FLAG\] buyer `s8` — stripe-price-drift/);
  assert.match(r1.report, /## ORPHAN LEDGER ENTRIES/);
  assert.match(r1.report, /\[ORPHAN\] instructor `inst2` commission `pro_s9`/);
  assert.match(r1.report, /## TOTALS REPAIRED/);
  assert.match(r1.report, /\[REPAIRED\] instructor `inst1` — \$12\.00 \(1 referral\(s\)\) -> \$49\.60 \(2 referral\(s\)\)/);
  assert.match(r1.report, /\[RECORDED\] buyer `s1` -> instructor `inst1` — weekly — commission \$2\.00/);
  console.log("report: recorded + both mismatch directions + repair, with reasons — OK");

  // ---- run 2: idempotent no-op ----
  console.log = () => {};
  const before = dump(db);
  const r2 = await runLedger(db, NOW + HOUR, stripePrices);
  console.log = origLog;
  assert.deepEqual(
    { recorded: r2.counts.recorded, flagged: r2.counts.flagged,
      alreadyCredited: r2.counts.alreadyCredited, orphans: r2.counts.orphans,
      repaired: r2.counts.repaired },
    // alreadyCredited is now 3 (s5 + s1 + s7, all credited on run 1).
    { recorded: 0, flagged: 5, alreadyCredited: 3, orphans: 1, repaired: 0 });
  assert.deepEqual(dump(db), before);
  console.log("second run: no-op (0 recorded, totals unchanged, state unchanged) — OK");

  // ---- Stripe unavailable: mapping-only, stripeVerified:false ----
  const db2 = new FakeDb({
    "config/payments": { weekly: "https://buy.stripe.com/weekly123" },
    "users/inst1": { role: "Instructor" },
    "users/s1": { instructorId: "inst1", instructorEnrolledAt: ts(T0 - 5 * 24 * HOUR), displayName: "Student One" },
    "instructorLinks/inst1_s1": { instructorUid: "inst1", studentUid: "s1", status: "active", enrolledAt: ts(T0 - 5 * 24 * HOUR) },
    "proRequests/s1": { uid: "s1", displayName: "Student One", plan: "weekly", status: "active", createdAt: ts(T0), fulfilledAt: ts(T0 + HOUR) },
  });
  console.log = () => {};
  const r3 = await runLedger(db2, NOW, null);
  console.log = origLog;
  assert.equal(r3.counts.recorded, 1);
  const s3state = dump(db2);
  assert.equal(s3state["users/inst1/commissions/pro_s1"].amountCents, 200);
  assert.equal(s3state["users/inst1/commissions/pro_s1"].stripeVerified, false);
  assert.match(r3.report, /Stripe cross-check SKIPPED/);
  assert.match(r3.report, /\[UNVERIFIED\] instructor `inst1` commission `pro_s1` — buyer `s1` — \$2\.00/);
  console.log("Stripe unavailable: recorded from the map with stripeVerified:false, reported as unverified — OK");

  console.log("\nALL SELF-TESTS PASSED");
}

main().catch((e) => {
  console.error("TEST FAILED:", (e && e.stack) || e);
  process.exit(1);
});
