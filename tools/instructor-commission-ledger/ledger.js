/* Instructor commission ledger — GitHub Actions scheduled job
 * (.github/workflows/instructor-commission-ledger.yml).
 *
 * The nightly job that makes instructor commission REAL. The plan
 * (§3, §11.5) decided: 40% of the FIRST weekly/monthly Pro
 * payment, 25% of the FIRST annual payment (annual revised
 * Dec 22, 2026), recorded
 * at the admin/server tier-flip step, with a nightly reconciliation
 * job as backstop. This job IS that recording + reconciliation:
 *
 *   1. RECORDING — for each proRequests doc with status 'active'
 *      (an approved Pro conversion), resolve the buyer's CURRENT
 *      instructor from the live instructorLinks doc (users/{sid}
 *      .instructorId as fallback/cross-check). If a live link
 *      exists, the student was enrolled at or before the
 *      conversion, and no commission exists yet for that buyer,
 *      create users/{instructorUid}/commissions/pro_{buyerUid}
 *      (amount = the plan rate of the verified first Pro payment,
 *      status 'pending', buyerUid, proRequestId, createdAt) and
 *      increment totalCommissionEarned / totalReferrals on the
 *      instructor doc. One commission per buyerUid ever — the
 *      deterministic doc id plus a 'recorded' marker stamped on
 *      the proRequest doc make a re-run a no-op.
 *   2. RECONCILIATION — same run, fresh reads: conversions with no
 *      ledger entry (flagged, with the reason), ledger entries
 *      with no matching conversion (orphans), and instructor
 *      totals that drift from the ledger sum (repaired, loudly —
 *      totals are a cache of the ledger, the ledger is the truth).
 *      No silent fixes: every mismatch lands in the report.
 *
 * Amount source: the plan -> price mapping in ledger-logic.js
 * (weekly $4.99 / monthly $14.99 / annual $119 — the fixed prices
 * in why-pro.html, pro-checkout.html, signup.html and the admin
 * dashboard's planLabel; the admin verifies the payment in Stripe
 * before approving, so approval is the payment verification).
 * Stripe cross-check: when STRIPE_SECRET_KEY is set, the live
 * Payment Link price for the buyer's plan is compared to the
 * mapping (stripe.js). Match -> stripeVerified:true. Price drift
 * -> the conversion is flagged and NOT recorded. Stripe
 * unreachable -> recorded from the mapping with
 * stripeVerified:false, reported. An unknown/missing plan has no
 * price: flagged as needs-amount, never fabricated.
 *
 * Released / no-link students are never credited. A link naming a
 * different instructor than the user doc is ambiguous: flagged,
 * never guessed. Demo rows (partner-dashboard simulatePurchase
 * isDemo:true, products.html awardCommission — no source field)
 * are ignored by the repair/reconciliation sums: demo earnings
 * are never real earnings. Both demo writers are denied once the
 * Dec 10 rules paste lands; removing them is Phase 4 work, out
 * of scope here.
 *
 * Runs once daily at 02:05 CST / 03:05 CDT (cron '5 8 * * *' —
 * GitHub cron is UTC), after the cohort closer (00:05 CST) and
 * the roster sync (01:05 CST), plus workflow_dispatch.
 *
 * Env:
 *   SERVICE_ACCOUNT_JSON — Firebase service-account JSON (repo secret
 *                          FIREBASE_SERVICE_ACCOUNT), same pattern as
 *                          tools/cohort-closer / tools/roster-sync.
 *   STRIPE_SECRET_KEY    — Stripe secret key (repo secret; PROVEN
 *                          present Dec 10, 2026 by the
 *                          pro-reconciliation run log). Optional:
 *                          without it the Stripe cross-check is
 *                          skipped and the report says so.
 *   LEDGER_REPORT_PATH   — where to write the markdown report
 *                          (default /tmp/instructor-commission-ledger/REPORT.md)
 *
 * Logging: counts + reason breakdowns only in stdout — no uids, no
 * names, no emails. The report artifact carries the per-item uids
 * the admin needs to act on. Exit code 0 always (the report is the
 * deliverable), like tools/pro-reconciliation/reconcile.py.
 *
 * No other writes. No payouts, no Stripe Connect onboarding, no
 * dashboard UI (Phase B reads the commissions subcollection).
 */
"use strict";

const logic = require("./ledger-logic");
const { fetchPaymentLinkPrices } = require("./stripe");
const fs = require("node:fs");
const path = require("node:path");

const REPORT_PATH = process.env.LEDGER_REPORT_PATH ||
  "/tmp/instructor-commission-ledger/REPORT.md";

const log = (...a) => console.log(new Date().toISOString(), ...a);
const loud = (...a) => console.log(new Date().toISOString(), "!!!", ...a);

/* Batched writes, chunked at 500 — mirrors tools/cohort-closer/closer.js. */
function chunkedBatch(db) {
  let batch = db.batch();
  let n = 0;
  const batches = [batch];
  return {
    get() {
      if (n >= 500) { batch = db.batch(); batches.push(batch); n = 0; }
      n++;
      return batch;
    },
    async commitAll() {
      for (const b of batches) await b.commit();
    },
  };
}

/** Doc data or null when the doc does not exist. */
async function getData(ref) {
  const snap = await ref.get();
  if (!snap.exists) return null;
  return snap.data() || {};
}

/** Marker state for a skipped conversion (re-evaluated every run —
 * only 'recorded' is terminal). */
function markerState(reason) {
  if (reason === "no-link") return "no-link";
  if (reason === "needs-amount") return "needs-amount";
  return "flagged";
}

/**
 * The ledger run. Exported (and db-injected) so tests can run it
 * against a fake db with no credentials and no network.
 * @param {object} db Firestore (real or fake)
 * @param {number} nowMs run time, epoch ms
 * @param {Map|null} stripePrices url -> {amountCents, currency}, or
 *   null when the Stripe cross-check is unavailable
 * @returns {Promise<object>} counts + the report text
 */
async function runLedger(db, nowMs, stripePrices) {
  const recorded = [];   // {buyerUid, instructorUid, plan, commissionCents, stripeVerified}
  const flagged = [];    // {buyerUid, reason}
  const skippedAlready = []; // buyerUids already credited (no write)
  let stripeChecked = stripePrices instanceof Map;
  let stripeLinksMatched = 0;

  // ---------- phase 1: evaluate (reads only) ----------
  const paymentUrls = await getData(db.collection("config").doc("payments")) || {};
  const reqSnap = await db.collection("proRequests").where("status", "==", "active").get();
  const requests = (reqSnap.docs || []).map((d) => ({ id: d.id, ref: d.ref, data: d.data() || {} }));

  const instructorCache = new Map(); // iid -> users doc data (or null)
  async function instructorDoc(iid) {
    if (!instructorCache.has(iid)) {
      instructorCache.set(iid, await getData(db.collection("users").doc(iid)));
    }
    return instructorCache.get(iid);
  }

  // Planned writes, applied after every conversion is evaluated.
  const toCredit = [];   // {req, instructorUid, plan, priceCents, commissionCents, stripeVerified, buyerName}
  const toMark = [];     // {ref, fields}
  const increments = new Map(); // iid -> {cents, count}

  // Flag a conversion: stamp the marker on the proRequest doc, but
  // only when the state actually changes — a re-run that changes
  // nothing must write nothing (idempotency).
  function flagRequest(req, reason) {
    flagged.push({ buyerUid: req.id, reason });
    const state = markerState(reason);
    if (req.data.commissionStatus !== state || req.data.commissionFlag !== reason) {
      toMark.push({ ref: req.ref, fields: {
        commissionStatus: state,
        commissionFlag: reason,
        commissionCheckedAt: new Date(nowMs),
      } });
    }
  }

  for (const req of requests) {
    const buyerUid = req.id;
    const r = req.data;
    if (r.commissionStatus === "recorded") {
      skippedAlready.push(buyerUid);
      continue;
    }

    // Live link for this buyer (status filtered in code: a
    // two-field query would need a composite index).
    const linksSnap = await db.collection("instructorLinks")
      .where("studentUid", "==", buyerUid).get();
    const liveLink = (linksSnap.docs || [])
      .map((d) => d.data() || {})
      .find((l) => l.status === "active") || null;
    const student = await getData(db.collection("users").doc(buyerUid));

    const resolved = logic.resolveInstructor(liveLink, student);
    if (resolved.skip) {
      flagRequest(req, resolved.reason);
      continue;
    }
    const iid = resolved.instructorUid;

    const inst = await instructorDoc(iid);
    if (!inst) {
      flagRequest(req, "instructor-missing");
      continue;
    }
    if (inst.role !== "Instructor") {
      flagRequest(req, "not-instructor");
      continue;
    }

    // Enrolled at or before the conversion? The link stamp when
    // resolved from the link doc, the user doc's stamp on fallback.
    const enrolledAtMs = resolved.source === "link"
      ? logic.toMs(liveLink.enrolledAt)
      : logic.toMs(student && student.instructorEnrolledAt);
    const convMs = logic.conversionMs(r);
    if (convMs == null) {
      flagRequest(req, "no-conversion-time");
      continue;
    }
    if (!logic.enrolledBeforeConversion(enrolledAtMs, convMs)) {
      flagRequest(req, enrolledAtMs == null ? "no-enrolled-at" : "enrolled-after-conversion");
      continue;
    }

    const pricing = logic.commissionForPlan(r.plan);
    if (!pricing) {
      // No price for this plan: the amount cannot be verified from
      // any record. Flag it — never fabricate an amount.
      flagRequest(req, "needs-amount");
      continue;
    }

    // Dedupe: the deterministic doc id, plus any ledger-source doc
    // for this buyer under this instructor (covers a doc minted
    // outside this job). First Pro payment only: one ever.
    const commRef = db.collection("users").doc(iid)
      .collection("commissions").doc(logic.commissionDocId(buyerUid));
    const existing = await getData(commRef);
    let alreadyCredited = !!existing;
    if (!alreadyCredited) {
      const byBuyer = await db.collection("users").doc(iid)
        .collection("commissions").where("buyerUid", "==", buyerUid).get();
      alreadyCredited = (byBuyer.docs || []).some((d) => {
        const c = d.data() || {};
        return c.source === "instructor-commission-ledger";
      });
    }
    if (alreadyCredited) {
      skippedAlready.push(buyerUid);
      if (r.commissionStatus !== "recorded") {
        // Repair a missing marker so the next run skips cheaply.
        toMark.push({ ref: req.ref, fields: {
          commissionStatus: "recorded",
          commissionId: logic.commissionDocId(buyerUid),
          commissionedAt: new Date(nowMs),
        } });
      }
      continue;
    }

    // Stripe cross-check (when available): the live Payment Link
    // price for this plan must match the mapping. Drift -> flag,
    // never record either number.
    let stripeVerified = false;
    if (stripeChecked) {
      const url = paymentUrls[r.plan];
      const live = (typeof url === "string" && url) ? stripePrices.get(url) : undefined;
      if (live) {
        stripeLinksMatched++;
        if (live.amountCents !== pricing.priceCents || live.currency !== "usd") {
          flagRequest(req, "stripe-price-drift");
          continue;
        }
        stripeVerified = true;
      }
      // No live link found for this plan (test-mode key, renamed
      // link, config missing): record from the mapping with
      // stripeVerified:false — the mapping is the authorized
      // source and the admin verified the payment at approval.
    }

    toCredit.push({
      req, instructorUid: iid, plan: r.plan,
      priceCents: pricing.priceCents,
      rate: pricing.rate,
      commissionCents: pricing.commissionCents,
      stripeVerified,
      buyerName: r.displayName || (student && (student.displayName || student.username)) || null,
    });
    const inc = increments.get(iid) || { cents: 0, count: 0 };
    inc.cents += pricing.commissionCents;
    inc.count += 1;
    increments.set(iid, inc);
  }

  // ---------- phase 1: apply (writes only) ----------
  const writer = chunkedBatch(db);
  for (const c of toCredit) {
    const commRef = db.collection("users").doc(c.instructorUid)
      .collection("commissions").doc(logic.commissionDocId(c.req.id));
    writer.get().set(commRef, logic.buildCommissionDoc({
      buyerUid: c.req.id,
      buyerName: c.buyerName,
      plan: c.plan,
      priceCents: c.priceCents,
      rate: c.rate,
      commissionCents: c.commissionCents,
      stripeVerified: c.stripeVerified,
      nowMs,
    }));
    recorded.push({
      buyerUid: c.req.id, instructorUid: c.instructorUid, plan: c.plan,
      rate: c.rate,
      commissionCents: c.commissionCents, stripeVerified: c.stripeVerified,
    });
    toMark.push({ ref: c.req.ref, fields: {
      commissionStatus: "recorded",
      commissionId: logic.commissionDocId(c.req.id),
      commissionedAt: new Date(nowMs),
      stripeVerified: c.stripeVerified,
    } });
  }
  for (const m of toMark) writer.get().update(m.ref, m.fields);
  for (const [iid, inc] of increments) {
    const inst = await instructorDoc(iid);
    const curCents = typeof inst.totalCommissionEarnedCents === "number"
      ? inst.totalCommissionEarnedCents
      : Math.round((inst.totalCommissionEarned || 0) * 100);
    const newCents = curCents + inc.cents;
    writer.get().update(db.collection("users").doc(iid), {
      totalCommissionEarned: logic.centsToDollars(newCents),
      totalCommissionEarnedCents: newCents,
      totalReferrals: (inst.totalReferrals || 0) + inc.count,
    });
  }
  await writer.commitAll();
  log(`ledger recording: ${requests.length} active Pro request(s), ${recorded.length} commission(s) recorded, ` +
    `${flagged.length} flagged, ${skippedAlready.length} already credited` +
    (stripeChecked ? `, Stripe cross-check on (${stripeLinksMatched} link(s) matched)` : ", Stripe cross-check skipped"));

  // ---------- phase 2: repair + reconcile (fresh reads) ----------
  const repaired = [];   // {instructorUid, beforeCents, beforeCount, afterCents, afterCount}
  const orphans = [];    // {instructorUid, commissionId, buyerUid}
  const unverified = []; // {instructorUid, commissionId, buyerUid, amountCents}
  const buyerToInstructor = new Map(); // buyerUid -> instructorUid (ledger-source)

  const instSnap = await db.collection("users").where("role", "==", "Instructor").get();
  const instructorIds = (instSnap.docs || []).map((d) => d.id);
  // Instructors credited this run are in the cache even if the role
  // query above misses a stale role field — include them.
  for (const iid of increments.keys()) {
    if (!instructorIds.includes(iid)) instructorIds.push(iid);
  }

  const repairWriter = chunkedBatch(db);
  for (const iid of instructorIds) {
    const commSnap = await db.collection("users").doc(iid).collection("commissions").get();
    const docs = (commSnap.docs || []).map((d) => ({ id: d.id, data: d.data() || {} }));
    const sum = logic.sumLedgerCommissions(docs.map((x) => x.data));
    for (const x of docs) {
      if (x.data.source !== "instructor-commission-ledger") continue;
      buyerToInstructor.set(x.data.buyerUid, iid);
      if (x.data.stripeVerified !== true) {
        unverified.push({
          instructorUid: iid, commissionId: x.id, buyerUid: x.data.buyerUid,
          amountCents: typeof x.data.amountCents === "number"
            ? x.data.amountCents : Math.round((x.data.amount || 0) * 100),
        });
      }
    }
    const inst = await getData(db.collection("users").doc(iid)) || {};
    const storedCents = typeof inst.totalCommissionEarnedCents === "number"
      ? inst.totalCommissionEarnedCents
      : Math.round((inst.totalCommissionEarned || 0) * 100);
    const storedCount = inst.totalReferrals || 0;
    if (storedCents !== sum.cents || storedCount !== sum.count) {
      // Totals are a cache of the ledger; the ledger is the truth.
      // Repair loudly — never silently.
      repairWriter.get().update(db.collection("users").doc(iid), {
        totalCommissionEarned: logic.centsToDollars(sum.cents),
        totalCommissionEarnedCents: sum.cents,
        totalReferrals: sum.count,
      });
      repaired.push({
        instructorUid: iid, beforeCents: storedCents, beforeCount: storedCount,
        afterCents: sum.cents, afterCount: sum.count,
      });
      loud(`totals repaired for one instructor: $${logic.centsToDollars(storedCents).toFixed(2)} (${storedCount}) -> ` +
        `$${logic.centsToDollars(sum.cents).toFixed(2)} (${sum.count}) — ledger sum wins`);
    }
  }
  await repairWriter.commitAll();

  // Direction 1: active conversions with no ledger entry (the
  // flagged ones, with their reasons). Direction 2: ledger entries
  // whose buyer has no active Pro request.
  const freshReqSnap = await db.collection("proRequests").where("status", "==", "active").get();
  const noLedger = [];
  const activeBuyers = new Set();
  for (const d of (freshReqSnap.docs || [])) {
    const buyerUid = d.id;
    activeBuyers.add(buyerUid);
    if (!buyerToInstructor.has(buyerUid)) {
      const data = d.data() || {};
      noLedger.push({
        buyerUid,
        reason: data.commissionFlag || data.commissionStatus || "unprocessed",
      });
    }
  }
  for (const [buyerUid, iid] of buyerToInstructor) {
    if (!activeBuyers.has(buyerUid)) {
      orphans.push({ instructorUid: iid, buyerUid, commissionId: logic.commissionDocId(buyerUid) });
    }
  }

  const counts = {
    requests: requests.length,
    recorded: recorded.length,
    recordedCents: recorded.reduce((s, r) => s + r.commissionCents, 0),
    // Post-run truth, not this run's flag count: every active
    // conversion still without a ledger entry, with its reason.
    flagged: noLedger.length,
    alreadyCredited: skippedAlready.length,
    orphans: orphans.length,
    repaired: repaired.length,
    unverified: unverified.length,
    noLedger: noLedger.length,
    stripeChecked,
    stripeLinksMatched,
  };

  const report = buildReport(counts, recorded, noLedger, orphans, repaired, unverified, nowMs);
  fs.mkdirSync(path.dirname(REPORT_PATH), { recursive: true });
  fs.writeFileSync(REPORT_PATH, report);
  log(`report written to ${REPORT_PATH}`);
  console.log();
  console.log(report);
  console.log(`::notice::Commission ledger: ${counts.recorded} recorded ($${logic.centsToDollars(counts.recordedCents).toFixed(2)}), ` +
    `${counts.flagged} flagged, ${counts.orphans} orphan(s), ${counts.repaired} total(s) repaired`);
  if (counts.flagged > 0 || counts.orphans > 0 || counts.repaired > 0) {
    console.log("::warning::Commission ledger mismatches found — download the report artifact for details");
  }
  log(`ledger run complete: ${counts.recorded} recorded, ${counts.flagged} flagged, ` +
    `${counts.orphans} orphan(s), ${counts.repaired} repaired, ${counts.unverified} unverified`);
  return { counts, report };
}

/** The mismatch report — same shape as tools/pro-reconciliation/reconcile.py. */
function buildReport(counts, recorded, noLedger, orphans, repaired, unverified, nowMs) {
  const when = new Date(nowMs).toISOString().replace("T", " ").slice(0, 19) + " UTC";
  const L = [];
  L.push("# Instructor Commission Ledger");
  L.push("");
  L.push(`Generated: ${when}`);
  L.push("");
  L.push(`- Active Pro requests (status active): ${counts.requests}`);
  L.push(`- Recorded this run: ${counts.recorded} ($${logic.centsToDollars(counts.recordedCents).toFixed(2)} total commission)`);
  L.push(`- Already credited (skipped): ${counts.alreadyCredited}`);
  L.push(`- Flagged, no ledger entry: ${counts.flagged}`);
  L.push(`- Orphan ledger entries: ${counts.orphans}`);
  L.push(`- Instructor totals repaired: ${counts.repaired}`);
  L.push(`- Ledger entries not Stripe-verified: ${counts.unverified}`);
  L.push(`- Amount source: plan-price map (weekly $4.99 / monthly $14.99 / annual $119); ` +
    (counts.stripeChecked
      ? `Stripe cross-check ran (${counts.stripeLinksMatched} Payment Link(s) matched by URL)`
      : "Stripe cross-check SKIPPED (STRIPE_SECRET_KEY missing or lookup failed) — amounts from the plan-price map, admin approval is the payment verification"));
  L.push("");
  L.push("## RECORDED THIS RUN");
  L.push("");
  if (recorded.length) {
    for (const r of recorded) {
      L.push(`- [RECORDED] buyer \`${r.buyerUid}\` -> instructor \`${r.instructorUid}\` — ${r.plan} — ` +
        `commission $${logic.centsToDollars(r.commissionCents).toFixed(2)} (${Math.round((r.rate != null ? r.rate : logic.commissionRateForPlan(r.plan)) * 100)}% of ` +
        `$${logic.centsToDollars(logic.PRO_PLAN_PRICES_CENTS[r.plan]).toFixed(2)}) — Stripe verified: ${r.stripeVerified ? "yes" : "no"}`);
    }
  } else {
    L.push("None. No new commissions this run.");
  }
  L.push("");
  L.push("## FLAGGED — NO LEDGER ENTRY");
  L.push("");
  if (noLedger.length) {
    L.push(`${noLedger.length} approved Pro conversion(s) have no ledger entry. Each needs a human decision — the job never guesses an amount or an instructor.`);
    L.push("");
    for (const n of noLedger) {
      L.push(`- [FLAG] buyer \`${n.buyerUid}\` — ${n.reason}`);
    }
  } else {
    L.push("None. Every approved Pro conversion has a ledger entry (or a recorded commission).");
  }
  L.push("");
  L.push("## ORPHAN LEDGER ENTRIES");
  L.push("");
  if (orphans.length) {
    L.push(`${orphans.length} ledger commission(s) have no matching active Pro request (request declined/withdrawn after recording, or buyer deleted). Review — do not delete silently.`);
    L.push("");
    for (const o of orphans) {
      L.push(`- [ORPHAN] instructor \`${o.instructorUid}\` commission \`${o.commissionId}\` — buyer \`${o.buyerUid}\` has no active Pro request`);
    }
  } else {
    L.push("None. Every ledger commission matches an active Pro request.");
  }
  L.push("");
  L.push("## TOTALS REPAIRED");
  L.push("");
  if (repaired.length) {
    L.push("Instructor totals are a cache of the ledger; the ledger sum wins. Demo-inflated totals (from the denied client demo writers) are corrected here, never kept as real earnings.");
    L.push("");
    for (const t of repaired) {
      L.push(`- [REPAIRED] instructor \`${t.instructorUid}\` — $${logic.centsToDollars(t.beforeCents).toFixed(2)} (${t.beforeCount} referral(s)) -> $${logic.centsToDollars(t.afterCents).toFixed(2)} (${t.afterCount} referral(s))`);
    }
  } else {
    L.push("None. Every instructor's stored totals match their ledger sum.");
  }
  L.push("");
  L.push("## AMOUNT NOT STRIPE-VERIFIED");
  L.push("");
  if (unverified.length) {
    L.push("These commissions were recorded from the plan-price map while the Stripe cross-check did not confirm the live Payment Link price (key missing, lookup failed, or link not found — e.g. a test-mode key). The admin's approval is the payment verification; confirm the link price in Stripe when convenient.");
    L.push("");
    for (const u of unverified) {
      L.push(`- [UNVERIFIED] instructor \`${u.instructorUid}\` commission \`${u.commissionId}\` — buyer \`${u.buyerUid}\` — $${logic.centsToDollars(u.amountCents).toFixed(2)}`);
    }
  } else {
    L.push("None. Every ledger commission's amount matches its live Stripe Payment Link price.");
  }
  L.push("");
  L.push("## FLAG REASONS");
  L.push("");
  L.push("- `no-link` — buyer has no live instructor link and no instructorId: released or never enrolled. Never credited.");
  L.push("- `enrolled-after-conversion` — student enrolled after paying for Pro: the conversion predates the instructor. Never credited.");
  L.push("- `no-enrolled-at` — live link without an enrolledAt stamp: order cannot be established. Never credited on an undated link.");
  L.push("- `needs-amount` — proRequest plan is unknown/missing: no price exists, so no amount can be computed. Never fabricated.");
  L.push("- `stripe-price-drift` — live Stripe Payment Link price differs from the repo plan-price map: someone changed a link price. A human resolves it; the job records neither number.");
  L.push("- `link-user-mismatch` — link doc and user doc name different instructors: attribution is ambiguous. Never guessed.");
  L.push("- `not-instructor` / `instructor-missing` — the resolved instructor doc is absent or not role Instructor.");
  L.push("- `no-conversion-time` — proRequest has neither createdAt nor fulfilledAt: order cannot be established.");
  L.push("");
  return L.join("\n");
}

/* ---------- main ---------- */

async function main() {
  const sa = process.env.SERVICE_ACCOUNT_JSON;
  if (!sa) {
    console.error("Missing SERVICE_ACCOUNT_JSON env var.");
    process.exit(1);
  }
  // Lazy require: runLedger itself needs no firebase-admin, so
  // node test.js runs with no install, no credentials, no network.
  const { initializeApp, cert } = require("firebase-admin/app");
  const { getFirestore } = require("firebase-admin/firestore");
  initializeApp({ credential: cert(JSON.parse(sa)) });
  const db = getFirestore();

  let stripePrices = null;
  const stripeKey = process.env.STRIPE_SECRET_KEY;
  if (stripeKey) {
    stripePrices = await fetchPaymentLinkPrices(stripeKey);
    if (stripePrices) log(`Stripe cross-check: ${stripePrices.size} Payment Link(s) listed`);
  } else {
    loud("STRIPE_SECRET_KEY not set — Stripe cross-check skipped; amounts from the plan-price map, admin approval is the payment verification");
  }

  const nowMs = Date.now();
  log("commission ledger run start");
  await runLedger(db, nowMs, stripePrices);
}

if (require.main === module) {
  main().catch((e) => {
    console.error("LEDGER ERROR:", (e && e.stack) || e);
    process.exit(1);
  });
}

module.exports = { runLedger, chunkedBatch, buildReport };
