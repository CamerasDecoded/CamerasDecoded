#!/usr/bin/env python3
"""
Pro subscription reconciliation for Cameras Decoded.

Compares Stripe subscriptions against Firestore `users` tier flags and
AUTO-DOWGRADES cancelled subscribers once their paid period has ended:

  DOWNGRADED — tier == 'pro' in Firestore, the email has Stripe
      subscription history, but no entitled subscription remains and the
      last paid period has ended. tier is set back to 'free'.
  HELD (report only) — tier == 'pro' but no Stripe subscription history
      at all for the email (manual/comp/house grants). Never touched.
  PAYING BUT NOT PRO — entitled Stripe subscription but tier != 'pro'
      (paid but never activated). Report only; activation stays manual.

Entitlement: status active/trialing, or past_due within a 7-day grace
after current_period_end (card retries). A subscription cancelled with
cancel_at_period_end stays 'active' until the period ends, so access
runs to the end of the paid period — never cut early.

Safety rails:
  - Zero Stripe subscriptions total => abort downgrades (wrong key/mode).
  - More than MAX_DOWNGrades candidates => abort downgrades (mass error).
  - RECONCILIATION_DRY_RUN=1 reports without writing.

Matching is on email (lowercased): Stripe customer email <-> users.email.

Env vars (required):
  STRIPE_SECRET_KEY   — Stripe secret key (repo secret)
  SERVICE_ACCOUNT_JSON — Firebase service-account JSON (repo secret)
Optional:
  RECONCILIATION_REPORT_PATH (default /tmp/pro-reconciliation/REPORT.md)
  RECONCILIATION_DRY_RUN=1
"""

import json
import os
import sys
import time
from datetime import datetime, timezone

REPORT_PATH = os.environ.get(
    "RECONCILIATION_REPORT_PATH", "/tmp/pro-reconciliation/REPORT.md"
)
DRY_RUN = os.environ.get("RECONCILIATION_DRY_RUN") == "1"
PAST_DUE_GRACE_SECONDS = 7 * 24 * 3600
MAX_DOWNGRADES = 50


def fail(msg):
    print(f"ERROR: {msg}", file=sys.stderr)
    sys.exit(2)


def sub_entitled(sub, now):
    """True if this subscription still buys Pro access at `now` (epoch)."""
    status = sub.get("status")
    if status in ("active", "trialing"):
        return True
    if status == "past_due":
        period_end = sub.get("current_period_end") or 0
        return now <= period_end + PAST_DUE_GRACE_SECONDS
    return False


def sub_period_ended(sub, now):
    """True if the paid period for this subscription is over at `now`."""
    if sub_entitled(sub, now):
        return False
    ended = sub.get("ended_at") or sub.get("canceled_at")
    if ended and ended <= now:
        return True
    period_end = sub.get("current_period_end") or 0
    if sub.get("status") == "past_due":
        return now > period_end + PAST_DUE_GRACE_SECONDS
    return bool(period_end) and period_end <= now


def classify(pro_users, stripe_by_email, now):
    """Return (downgrade, held, paying_not_pro) email lists."""
    downgrade, held = [], []
    for email in pro_users:
        subs = stripe_by_email.get(email, {}).get("subs", [])
        if any(sub_entitled(s, now) for s in subs):
            continue
        if subs and all(sub_period_ended(s, now) for s in subs):
            downgrade.append(email)
        elif not subs:
            held.append(email)
        # Subs exist but period not yet ended: keep Pro, no action.
    entitled_emails = {
        email
        for email, entry in stripe_by_email.items()
        if any(sub_entitled(s, now) for s in entry["subs"])
    }
    paying_not_pro = sorted(entitled_emails - set(pro_users))
    return sorted(downgrade), sorted(held), paying_not_pro


def get_stripe_subscriptions():
    """Return ({email_lower: {customer_id, subs:[{...}]}}, total_sub_count)."""
    import stripe

    key = os.environ.get("STRIPE_SECRET_KEY")
    if not key:
        fail("STRIPE_SECRET_KEY env var is not set")
    stripe.api_key = key

    by_email = {}
    total = 0
    subs = stripe.Subscription.list(status="all", limit=100, expand=["data.customer"])
    for sub in subs.auto_paging_iter():
        total += 1
        customer = sub.customer
        email = customer.get("email") if isinstance(customer, dict) else None
        customer_id = customer.get("id") if isinstance(customer, dict) else (
            str(customer) if customer else None
        )
        if not email:
            continue
        entry = by_email.setdefault(
            email.strip().lower(), {"customer_id": customer_id, "subs": []}
        )
        entry["subs"].append(
            {
                "id": sub.id,
                "status": sub.status,
                "current_period_end": getattr(sub, "current_period_end", None),
                "ended_at": getattr(sub, "ended_at", None),
                "canceled_at": getattr(sub, "canceled_at", None),
                "cancel_at_period_end": getattr(sub, "cancel_at_period_end", None),
            }
        )
    print(f"Stripe: {total} subscriptions total, {len(by_email)} unique customer emails")
    return by_email, total


def get_firestore():
    import firebase_admin
    from firebase_admin import credentials, firestore

    sa_json = os.environ.get("SERVICE_ACCOUNT_JSON")
    if not sa_json:
        fail("SERVICE_ACCOUNT_JSON env var is not set")
    try:
        sa_dict = json.loads(sa_json)
    except json.JSONDecodeError:
        fail("SERVICE_ACCOUNT_JSON is not valid JSON")
    cred = credentials.Certificate(sa_dict)
    try:
        firebase_admin.initialize_app(cred)
    except ValueError:
        pass
    return firestore


def get_pro_users(firestore):
    db = firestore.client()
    pro_users = {}
    total = 0
    for doc in db.collection("users").where("tier", "==", "pro").stream():
        total += 1
        data = doc.to_dict() or {}
        email = (data.get("email") or "").strip().lower()
        if email:
            pro_users[email] = {
                "uid": doc.id,
                "email": data.get("email"),
                "displayName": data.get("displayName"),
            }
    print(f"Firestore: {total} users with tier == 'pro' ({len(pro_users)} with email)")
    return pro_users


def apply_downgrades(firestore, pro_users, emails):
    db = firestore.client()
    done = []
    for email in emails:
        uid = pro_users[email]["uid"]
        db.collection("users").doc(uid).update(
            {
                "tier": "free",
                "billingStatus": "cancelled",
                "proDowngradedAt": firestore.SERVER_TIMESTAMP,
                "proDowngradeReason": "stripe-subscription-ended",
            }
        )
        done.append(email)
        print(f"Downgraded {email} (uid {uid}) to free")
    return done


def build_report(stripe_by_email, pro_users, downgraded, held, paying_not_pro, aborted):
    now = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    lines = [
        "# Pro Subscription Reconciliation",
        "",
        f"Generated: {now}" + (" (DRY RUN — no writes)" if DRY_RUN else ""),
        "",
        f"- Stripe customer emails with subscription history: {len(stripe_by_email)}",
        f"- Firestore users with tier == 'pro' (with email): {len(pro_users)}",
        "",
        "## DOWNGRADED TO FREE",
        "",
    ]
    if aborted:
        lines.append(f"Downgrades ABORTED: {aborted}")
        lines.append("")
    if downgraded:
        lines.append(
            f"{len(downgraded)} user(s) cancelled and their paid period ended; "
            "Pro access removed automatically."
        )
        lines.append("")
        for email in downgraded:
            u = pro_users[email]
            name = f" ({u['displayName']})" if u.get("displayName") else ""
            lines.append(f"- [DOWNGRADED] {u.get('email') or email}{name} — uid `{u['uid']}`")
    else:
        lines.append("None.")
    lines += ["", "## HELD — PRO WITH NO STRIPE HISTORY (manual grants, untouched)", ""]
    if held:
        for email in held:
            u = pro_users[email]
            lines.append(f"- [HELD] {u.get('email') or email} — uid `{u['uid']}`")
    else:
        lines.append("None.")
    lines += ["", "## PAYING BUT NOT PRO", ""]
    if paying_not_pro:
        lines.append(
            f"{len(paying_not_pro)} email(s) have an entitled Stripe subscription "
            "but no Pro tier in Firestore. Approve them in the admin dashboard."
        )
        lines.append("")
        for email in paying_not_pro:
            s = stripe_by_email[email]
            ids = ", ".join(x["id"] for x in s["subs"] if sub_entitled(x, int(time.time())))
            lines.append(f"- [UNACTIVATED] {email} — customer `{s['customer_id']}`, sub(s) `{ids}`")
    else:
        lines.append("None. Every entitled Stripe subscriber has Pro in Firestore.")
    lines.append("")
    return "\n".join(lines)


def main():
    now = int(time.time())
    stripe_by_email, total_subs = get_stripe_subscriptions()
    firestore = get_firestore()
    pro_users = get_pro_users(firestore)
    downgrade, held, paying_not_pro = classify(pro_users, stripe_by_email, now)

    aborted = None
    downgraded = []
    if downgrade and total_subs == 0:
        aborted = "Stripe returned zero subscriptions — refusing to downgrade anyone."
    elif len(downgrade) > MAX_DOWNGRADES:
        aborted = (
            f"{len(downgrade)} downgrade candidates exceeds the {MAX_DOWNGRADES} "
            "safety cap — refusing; investigate before applying."
        )
    elif downgrade and not DRY_RUN:
        downgraded = apply_downgrades(firestore, pro_users, downgrade)
    elif downgrade:
        downgraded = downgrade  # dry run: report what would happen

    report = build_report(
        stripe_by_email, pro_users, downgraded, held, paying_not_pro, aborted
    )
    os.makedirs(os.path.dirname(REPORT_PATH), exist_ok=True)
    with open(REPORT_PATH, "w") as f:
        f.write(report)
    print(f"Report written to {REPORT_PATH}")
    print(
        f"::notice::Reconciliation: {len(downgraded)} downgraded, "
        f"{len(held)} held, {len(paying_not_pro)} paying-but-not-pro"
    )
    print()
    print(report)


if __name__ == "__main__":
    main()
