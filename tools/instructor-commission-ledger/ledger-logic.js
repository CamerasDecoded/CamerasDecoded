/* Instructor commission ledger — pure logic (no Firestore, no network).
 *
 * The amount problem, settled (verified Dec 10, 2026, origin/main @ a6bbfdc6):
 *   - proRequests/{uid} docs carry NO amount — only uid, email,
 *     displayName, plan, status, createdAt (scripts/pro-checkout.js
 *     requestUpgrade). config/payments holds ONLY the three Stripe
 *     Payment Link URLs — no prices. No price constants live in the
 *     checkout code. The payment amount lives ONLY in Stripe.
 *   - BUT the Pro plan prices ARE fixed constants in the repo, in
 *     four agreeing places: why-pro.html ($4.99/wk, $14.99/mo,
 *     $119/yr), pro-checkout.html ($4.99 / $14.99), signup.html
 *     ($4.99 / $14.99), admin-dashboard.html planLabel
 *     ('Weekly · $4.99/wk', 'Monthly · $14.99/mo', 'Annual · $119/yr')
 *     plus its MRR line assuming $14.99/month per pro user.
 *     Those are the prices the Stripe Payment Links charge, and the
 *     admin verifies the payment in the Stripe dashboard (email +
 *     amount match) BEFORE approving — approval IS the verification
 *     that a real payment of the plan amount happened.
 *   - So the amount source is the plan -> price mapping below, and
 *     the Stripe Payment Link price (fetched live with
 *     STRIPE_SECRET_KEY, see stripe.js) is the cross-check: when the
 *     live link price matches the mapping the commission is stamped
 *     stripeVerified:true; when it DIFFERS the conversion is flagged
 *     and NOT recorded (price drift — a human resolves it); when
 *     Stripe is unreachable the mapping still records, stamped
 *     stripeVerified:false, and the report says so.
 *   - STRIPE_SECRET_KEY existence PROVEN Dec 10, 2026: the
 *     pro-reconciliation run 48452439436 (2026-12-10T01:56Z) logged
 *     "Stripe: 0 active subscriptions, 0 unique customer emails" —
 *     the Stripe API call succeeded. (0 active subscriptions: the
 *     Pro Payment Links are one-time payments, not subscriptions,
 *     which is why the reconciliation job sees none.)
 *
 * Commission (owner-decided Dec 10, 2026; annual rate revised
 * Dec 22, 2026): 40% of the FIRST weekly/monthly Pro payment,
 * 25% of the FIRST annual Pro payment. One commission per
 * buyerUid ever. Amounts in integer
 * cents everywhere; the dollars field the dashboard card reads
 * (scripts/commission-card.js: amount.toFixed(2)) is derived by
 * rounding cents / 100.
 *
 * Attribution: the buyer's CURRENT instructor at run time, from the
 * live instructorLinks doc (the record of truth,
 * scripts/instructor-links.js) with users/{sid}.instructorId as
 * fallback/cross-check. The student must have been enrolled at or
 * before the conversion (proRequest createdAt — the closest
 * timestamp to the payment; fulfilledAt is the fallback) — a
 * student who enrolled AFTER paying is never credited. Released /
 * no-link students are never credited. A link naming a different
 * instructor than the user doc is ambiguous: flagged, never guessed.
 */
"use strict";

/* First-payment commission rate by plan. Annual is lower
 * (owner, Dec 22, 2026): 25% of $119 = $29.75, vs 40% weekly/
 * monthly ($2.00 / $6.00). */
const COMMISSION_RATES = {
  weekly: 0.40,
  monthly: 0.40,
  annual: 0.25,
};

/* Pro plan -> first-payment price, integer cents. The buyer-facing
 * prices, agreed in why-pro.html, pro-checkout.html, signup.html
 * and admin-dashboard.html (planLabel). USD (plan §11.8). */
const PRO_PLAN_PRICES_CENTS = {
  weekly: 499,   // $4.99/week
  monthly: 1499, // $14.99/month
  annual: 11900, // $119/year
};

const PRO_PLAN_LABELS = {
  weekly: "Pro — Weekly",
  monthly: "Pro — Monthly",
  annual: "Pro — Annual",
};

/** The deterministic commission doc id. One commission per buyerUid
 * ever: the id itself is the dedupe. */
function commissionDocId(buyerUid) {
  return "pro_" + buyerUid;
}

/** The commission rate for a plan, or null when unknown. */
function commissionRateForPlan(plan) {
  const rate = COMMISSION_RATES[plan];
  return typeof rate === "number" ? rate : null;
}

/** The plan's first-payment commission, in integer cents (rounded
 * to the cent), or null when the plan is unknown. Never guess an
 * amount: an unknown plan has no price, so it has no commission. */
function commissionForPlan(plan) {
  const priceCents = PRO_PLAN_PRICES_CENTS[plan];
  const rate = commissionRateForPlan(plan);
  if (typeof priceCents !== "number" || rate == null) return null;
  return {
    plan,
    priceCents,
    rate,
    commissionCents: Math.round(priceCents * rate),
  };
}

/** Dollars for the dashboard card (amount.toFixed(2)), from cents. */
function centsToDollars(cents) {
  return Math.round(cents) / 100;
}

/** Timestamp-like / Date / number -> epoch ms, or null. */
function toMs(value) {
  if (value == null) return null;
  if (typeof value.toMillis === "function") {
    try { return value.toMillis(); } catch (e) { return null; }
  }
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return null;
}

/**
 * Resolve the buyer's current instructor.
 * @param {object|null} link the live instructorLinks doc for the
 *   buyer (status 'active'), or null when none exists
 * @param {object|null} student the buyer's users doc, or null
 * @returns {{instructorUid, source}|{skip, reason}}
 *   source 'link' (link doc is the record of truth) or
 *   'user-doc' (fallback: no link doc, user doc still points).
 *   skip reasons: 'no-link', 'link-user-mismatch'.
 */
function resolveInstructor(link, student) {
  const linkInstructor = (link && link.status === "active" && link.instructorUid) || null;
  const userInstructor = (student && student.instructorId) || null;
  if (linkInstructor && userInstructor && linkInstructor !== userInstructor) {
    return { skip: true, reason: "link-user-mismatch" };
  }
  if (linkInstructor) return { instructorUid: linkInstructor, source: "link" };
  if (userInstructor) return { instructorUid: userInstructor, source: "user-doc" };
  return { skip: true, reason: "no-link" };
}

/** The conversion instant: the request filing (closest to the
 * payment) with the approval stamp as fallback. Null when neither
 * timestamp exists — then attribution order cannot be established. */
function conversionMs(proRequest) {
  return toMs(proRequest.createdAt) != null
    ? toMs(proRequest.createdAt)
    : toMs(proRequest.fulfilledAt);
}

/**
 * Was the student enrolled at or before the conversion?
 * enrolledAtMs null (link doc without a stamp) -> false: do not
 * credit on an undated link.
 */
function enrolledBeforeConversion(enrolledAtMs, convMs) {
  if (enrolledAtMs == null || convMs == null) return false;
  return enrolledAtMs <= convMs;
}

/** The commission doc written under users/{iid}/commissions/{id}. */
function buildCommissionDoc(opts) {
  const doc = {
    amount: centsToDollars(opts.commissionCents),
    amountCents: opts.commissionCents,
    currency: "usd",
    rate: typeof opts.rate === "number" ? opts.rate : commissionRateForPlan(opts.plan),
    status: "pending",
    payoutMethod: "stripe-connect",
    payoutStatus: "pending",
    buyerUid: opts.buyerUid,
    proRequestId: opts.buyerUid,
    plan: opts.plan,
    productName: PRO_PLAN_LABELS[opts.plan] || "Pro",
    priceCents: opts.priceCents,
    stripeVerified: !!opts.stripeVerified,
    amountSource: "plan-price-map",
    source: "instructor-commission-ledger",
    createdAt: new Date(opts.nowMs),
  };
  if (opts.buyerName) doc.buyerName = opts.buyerName;
  return doc;
}

/** Sum ledger-source commission docs (source field set by this job).
 * Demo rows (partner-dashboard simulatePurchase isDemo:true,
 * products.html awardCommission — no source field) are excluded:
 * demo earnings are never real earnings (plan §3). */
function sumLedgerCommissions(commissionDocs) {
  let cents = 0, count = 0;
  for (const c of commissionDocs) {
    if (!c || c.source !== "instructor-commission-ledger") continue;
    if (typeof c.amountCents === "number") cents += c.amountCents;
    else if (typeof c.amount === "number") cents += Math.round(c.amount * 100);
    count++;
  }
  return { cents, count };
}

module.exports = {
  COMMISSION_RATES,
  commissionRateForPlan,
  PRO_PLAN_PRICES_CENTS,
  PRO_PLAN_LABELS,
  commissionDocId,
  commissionForPlan,
  centsToDollars,
  toMs,
  resolveInstructor,
  conversionMs,
  enrolledBeforeConversion,
  buildCommissionDoc,
  sumLedgerCommissions,
};
