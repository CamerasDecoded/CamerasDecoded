# Firestore backup + restore

Weekly encrypted backup of every Firestore collection and subcollection,
plus a guarded restore. Built for SEC-023 (backups were the top audit gap).
Cost: $0. Runs on the existing `FIREBASE_SERVICE_ACCOUNT` secret.

## Why encrypted artifacts

This repo is **public**, and GitHub Actions artifacts on a public repo are
downloadable by anyone with read access — that is everyone. Plaintext user
data must never be uploaded. The backup is AES-256-GCM encrypted with a
passphrase only the owner holds; the artifact is ciphertext only. Retention
is 30 days, so roughly the last 4 weekly backups exist at any time.

## Owner setup (one time, required)

1. Invent a passphrase of 20+ characters. Store it in your password manager
   first — **if the passphrase is lost, every backup is unrecoverable.**
2. GitHub repo → Settings → Secrets and variables → Actions → New repository
   secret: name `FIRESTORE_BACKUP_PASSPHRASE`, value = the passphrase.
3. Actions → "Firestore backup (encrypted)" → Run workflow. Confirm the run
   is green and an artifact is attached. Until the secret exists, the weekly
   run fails on purpose with a clear message — a backup job that silently
   does nothing is worse than a red run.

## Restore

Actions → "Firestore restore (guarded)" → Run workflow:

- `run_id`: the backup run's id (in its URL).
- `dry_run: true` first — decrypts and validates, writes nothing.
- Rehearse quarterly with `target_prefix: restore_test_` and
  `dry_run: false` + `confirm: RESTORE`, spot-check the prefixed
  collections in the Firebase console, then delete them there.
- Real restore: `dry_run: false`, `confirm: RESTORE`, no prefix.

Restore overwrites documents in the backup and **never deletes** —
documents created after the backup survive. Removing those is a separate
decision, made deliberately.

## Limits (read before relying on this)

- **Weekly, not continuous.** Worst case loses up to 7 days of writes.
- **Spark read quota.** A backup costs one document read per document
  against the 50,000/day free quota the live site shares. The job aborts
  past 45,000 documents rather than exhaust the quota. If it starts
  aborting, that is the signal to move to Blaze (below).
- **Not covered:** Firebase Auth user accounts, Cloudinary images,
  Firestore rules and indexes. Rules live in the canonical file (see
  `docs/rules-paste-log.md`); images live in Cloudinary.
- **30-day artifact retention.** Older backups expire automatically.
  Download one somewhere private if a longer archive is ever needed —
  never commit it to this public repo, even encrypted, as a habit.

## The paid upgrade path (owner decision, not required now)

Firestore's built-in scheduled backups, point-in-time recovery (7-day
window), and managed export to Cloud Storage **all require the Blaze plan**
(billing enabled, card on file) — there is no free tier for any of them.
At this database's size the metered cost would be cents per month
(backup storage ~$0.03/GiB-month, PITR data ~$0.15/GiB-month, restore
~$0.20/GiB), but it breaks the no-revenue-no-spend rule, so it stays an
owner call. When revenue exists: Firebase console → Firestore → Backups →
create a daily schedule (retention up to 14 weeks), and enable PITR under
Firestore settings. Keep this encrypted backup running either way — it is
an independent copy outside Google.
