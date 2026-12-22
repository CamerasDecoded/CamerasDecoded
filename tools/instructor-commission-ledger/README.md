# Instructor commission ledger

Nightly job that makes instructor commission real. Owner decisions
(Dec 10, 2026; annual rate revised Dec 22, 2026): **40% of the
FIRST weekly/monthly Pro payment, 25% of the FIRST annual Pro
payment** when a linked student converts to Pro; payout via
Stripe Connect (spec only — NOT this job); the ledger records at the admin/server tier-flip step
with this nightly reconciliation job as backstop (D15, plan §11.5).

## What it does

1. **Recording** — for each `proRequests` doc with status `active`
   (an approved Pro conversion), resolve the buyer's CURRENT
   instructor from the live `instructorLinks` doc
   (`users/{sid}.instructorId` as fallback/cross-check). If a live
   link exists, the student was enrolled at or before the
   conversion, and no commission exists yet for that buyer, create
   `users/{instructorUid}/commissions/pro_{buyerUid}` and increment
   `totalCommissionEarned` / `totalReferrals` on the instructor doc.
   One commission per buyerUid ever.
2. **Reconciliation** — same run, fresh reads: conversions with no
   ledger entry (flagged, with the reason), ledger entries with no
   matching conversion (orphans), instructor totals that drift from
   the ledger sum (repaired, loudly — totals are a cache of the
   ledger, the ledger is the truth). No silent fixes: every
   mismatch lands in the report.

## The amount (the crux — verified Dec 10, 2026)

`proRequests` docs carry NO amount, and `config/payments` holds
only the three Stripe Payment Link URLs. But the Pro plan prices
ARE fixed constants in the repo, in four agreeing places:
`why-pro.html` ($4.99/wk, $14.99/mo, $119/yr),
`pro-checkout.html` ($4.99 / $14.99), `signup.html` ($4.99 /
$14.99), `admin-dashboard.html` planLabel (`Weekly · $4.99/wk`,
`Monthly · $14.99/mo`, `Annual · $119/yr`). Those are the prices
the Payment Links charge, and the admin verifies the payment in
the Stripe dashboard (email + amount match) BEFORE approving —
approval IS the payment verification. So:

- **Amount source: the plan → price mapping** in
  `ledger-logic.js` (`weekly 499 / monthly 1499 / annual 11900`
  cents). Commission, rounded to the cent: weekly 40% = $2.00,
  monthly 40% = $6.00, annual 25% = $29.75.
- **Stripe cross-check:** when `STRIPE_SECRET_KEY` is set, the job
  lists Stripe Payment Links, matches each plan's URL from
  `config/payments`, and compares the live `unit_amount` to the
  mapping. Match → `stripeVerified: true`. Price drift → the
  conversion is flagged and NOT recorded (a human resolves it;
  the job records neither number). Stripe unreachable → recorded
  from the mapping with `stripeVerified: false`, reported.
- `STRIPE_SECRET_KEY` existence is PROVEN, not assumed: the
  pro-reconciliation run 48452439436 (2026-12-10T01:56Z) logged
  "Stripe: 0 active subscriptions, 0 unique customer emails" —
  the Stripe API call succeeded. (0 active subscriptions because
  the Pro Payment Links are one-time payments, not subscriptions.)
- An unknown/missing plan has no price: flagged as `needs-amount`,
  **never fabricated**.

## Attribution rules (never guessed)

- Released / no-link students are never credited.
- The student must have been enrolled at or before the conversion
  (`proRequest.createdAt`, closest to the payment; `fulfilledAt`
  fallback). Enrolled after paying → never credited.
- Link doc and user doc naming different instructors →
  `link-user-mismatch`, flagged, never guessed.
- Resolved instructor must exist and have `role == 'Instructor'`.
- Dedupe is twofold: the deterministic commission doc id
  (`pro_{buyerUid}`) plus a `recorded` marker stamped on the
  `proRequests` doc (`commissionStatus`, `commissionId`,
  `commissionedAt`). Other markers (`no-link`, `needs-amount`,
  `flagged` + `commissionFlag` reason) are re-evaluated every run;
  only `recorded` is terminal.
- Demo rows are ignored: partner-dashboard `simulatePurchase`
  (`isDemo: true`) and products.html `awardCommission` (no `source`
  field) never count toward ledger sums or totals. Client writers are removed (products.html awardCommission deleted
  Dec 22, 2026) and denied by the Dec 10 rules; the ledger job is
  the only writer. The totals repair
  corrects demo-inflated totals to the real ledger sum and logs it.

## Commission doc schema

`users/{instructorUid}/commissions/pro_{buyerUid}`:

```
amount, amountCents, currency: 'usd', rate: 0.40 | 0.25 (annual),
status: 'pending',
payoutMethod: 'stripe-connect', payoutStatus: 'pending',
buyerUid, buyerName (when known — never email), proRequestId,
plan, productName ('Pro — Weekly' / 'Pro — Monthly' / 'Pro — Annual'),
priceCents, stripeVerified, amountSource: 'plan-price-map',
source: 'instructor-commission-ledger', createdAt
```

`amount` is dollars (the dashboard card in
`scripts/commission-card.js` reads `amount.toFixed(2)`);
`amountCents` is the exact value. `purchaseId` is deliberately
absent: no verified Stripe payment id exists anywhere in
Firestore, and inventing one would be fabrication. No email is
stored on the commission doc (D6 limits: no student email for
instructors).

## Report

Markdown, same shape as `tools/pro-reconciliation/reconcile.py`:
recorded this run, flagged with reasons, orphan ledger entries,
totals repaired, amounts not Stripe-verified, plus a flag-reason
glossary. Written to `LEDGER_REPORT_PATH` (default
`/tmp/instructor-commission-ledger/REPORT.md`), printed to stdout,
uploaded as a 90-day artifact. `::warning::` when any flag /
orphan / repair exists. Exit code 0 always — the report is the
deliverable.

## Cadence

Once daily at 02:05 CST / 03:05 CDT (cron `5 8 * * *` — GitHub
cron is UTC), after the cohort closer (00:05 CST) and the roster
sync (01:05 CST), plus `workflow_dispatch`. Concurrency group
`instructor-commission-ledger`.

## Secrets

- `FIREBASE_SERVICE_ACCOUNT` — required (same secret the closer
  and roster sync use).
- `STRIPE_SECRET_KEY` — optional; without it the Stripe
  cross-check is skipped and the report says so. Never in the
  repo, never in a Firestore doc, never in a screenshot.

## Run the self-tests

```
cd tools/instructor-commission-ledger
node test.js   # fake-db only: no credentials, no network, no install
```

## Out of scope (deliberately not here)

No payout code, no Stripe Connect onboarding, no dashboard UI
(Phase B reads the `commissions` subcollection with an honest
empty state), no admin-client write that types an amount, no
removal of the two demo client writers (Phase 4), no refund /
chargeback handling (undecided, plan §11.8).
