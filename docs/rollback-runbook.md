# Rollback runbook

What to do when a change breaks Cameras Decoded, in the order to do it.
Written for SEC-023. Times are CST. The owner merges and pastes rules;
nothing here needs a paid plan.

## First: name what broke

| Symptom | Likely layer | Section |
|---|---|---|
| Page broken / wrong content for everyone | Site code (GitHub Pages) | 1 |
| Sign-in, data reads/writes failing site-wide | Firestore rules | 2 |
| Arena/duel/cohort state wrong, job writing bad data | Actions tool | 3 |
| Data deleted or corrupted | Firestore data | 4 |
| A secret may have leaked | Credentials | 5 |

Stop the bleeding before diagnosing: disable the writing job, revert the
page, or re-paste the last known-good rules first. Diagnose second.

## 1. Site code rollback (GitHub Pages serves `main`)

Merging a PR **is** the deploy. There is no separate release step.

1. Find the bad merge: GitHub → Pull requests → Closed, or `git log` on
   `main`. Note the PR number and merge commit.
2. Revert it with a new PR — never force-push `main`, never rebase an old
   branch onto current `main` (that has silently reverted other merged
   PRs before).
   - GitHub UI: open the merged PR → **Revert** → creates a revert PR →
     merge it.
   - Or locally: branch fresh from `origin/main`, `git revert -m 1
     <merge-commit>`, push branch, open PR, merge.
3. **Merged is not live.** Check the Pages build: repo → Actions → the
   `pages-build-deployment` run for the revert commit must say success.
   Builds error transiently; if one errors, push an empty commit to
   `main` (same tree, message noting the rebuild) to retrigger, or use
   Settings → Pages. The API token cannot retrigger builds directly.
4. Verify live bytes, not just the build: fetch the changed file from
   `https://camerasdecoded.com/<path>` and confirm the reverted content
   is what the site serves. Remember phones cache: script/style tags
   carry `?v=` versions — a revert restores the old tag, which phones
   may have cached from before. That is fine (old code, old tag agree),
   but if a fix-forward changes a file's contents, its `?v=` must bump.
5. Smoke-test on a phone: `/journey.html`, `/play.html?game=exposure-lab`,
   `/arcade.html`, and the page that broke.

Fix-forward instead of revert when the fix is smaller than the revert
and clearly understood. Revert first when it is not.

## 2. Firestore rules rollback

Rules are pasted by hand in the Firebase console; the repo does not
deploy them. The only source of truth is the canonical rules file the
owner keeps outside this public repo, and every paste is recorded with
its SHA-256 hash in `docs/rules-paste-log.md`.

1. Firebase console → Firestore → Rules. The console keeps a version
   history (Rules tab → history/clock icon): pick the last known-good
   version and publish it. That is the fastest rollback.
2. If console history is unclear, paste the canonical file content
   whose hash matches the last confirmed-good row in the paste log.
3. Verify with a targeted live probe (signed-out read that must fail,
   signed-in write that must succeed) — not a full re-audit.
4. Record the rollback paste in `docs/rules-paste-log.md` the same day:
   date, hash, who pasted, probe result.

Never edit rules only in the console without updating the canonical
file and the log — that is how live rules and the record drift apart.

## 3. Actions tool rollback (Arena closer, duel closer, reports, …)

Tools in `tools/` run on schedules with the service account and write
real data. A bad tool deploy keeps writing until stopped.

1. Stop it first: GitHub → Actions → the workflow → **⋯ → Disable
   workflow**. Scheduled runs stop; nothing else is affected.
2. Revert the tool change with a PR (section 1 steps 2–3; Pages build
   does not matter for tools, the merge to `main` is what the next run
   checks out).
3. Before re-enabling, run the tool's tests (`node test.js` in its
   directory) and, where the workflow supports it, a manual dispatch
   with `dry_run: true`.
4. Re-enable the workflow and watch the first scheduled run's log.
5. Repair data the bad runs wrote with a one-off, idempotent repair
   script in `tools/` (the existing pattern: dry-run default, counts
   only in logs), or restore from backup (section 4) if the damage is
   broad. Prefer repair over restore — restore also rolls back good
   writes made since the backup.

Dependency changes: tools install with `npm ci` from committed
lockfiles, so a revert restores the exact previous dependency tree.
Dependabot PRs are the only intended path for dependency updates;
never merge one without the tool tests passing.

## 4. Firestore data rollback (backup restore)

Weekly encrypted backups: `tools/firestore-backup/README.md` is the
full procedure. Short version:

1. Pick the newest good backup run (Actions → "Firestore backup
   (encrypted)"); note its run id. Backups are weekly and artifacts
   expire after 30 days.
2. Actions → "Firestore restore (guarded)" → dispatch with that
   `run_id`, `dry_run: true`. Confirm it decrypts and counts look sane.
3. Rehearse if time permits: `target_prefix: restore_test_`,
   `dry_run: false`, `confirm: RESTORE`; spot-check in the console;
   delete the prefixed collections after.
4. Live restore: `dry_run: false`, `confirm: RESTORE`, no prefix.
   Restore overwrites backed-up documents and **never deletes**
   documents created after the backup — decide separately whether
   those stay.
5. Verify the site against restored data (sign in, open Arena, check
   the collections that were damaged), then record what happened.

Not covered by the backup: Firebase Auth accounts, Cloudinary images,
rules, indexes. Auth users cannot be restored from this backup; if
accounts themselves are lost, that is a Firebase console/support path,
not this runbook.

If Blaze scheduled backups / PITR are ever enabled (owner decision,
see the backup README), prefer PITR for damage inside its 7-day
window — it loses minutes, not up to a week.

## 5. Secret leak

1. Rotate first, investigate second.
   - `FIREBASE_SERVICE_ACCOUNT`: Firebase console → Project settings →
     Service accounts → generate a new key, update the GitHub secret,
     then delete the old key in Google Cloud console → IAM → Service
     accounts → Keys. Every workflow picks the new secret up on its
     next run; no code change.
   - `FIRESTORE_BACKUP_PASSPHRASE`: set a new passphrase secret. Old
     backups stay encrypted under the old passphrase — keep it in the
     password manager until they expire (30 days), then discard.
   - GitHub token / PAT: revoke in GitHub settings, issue a new one,
     reconnect.
2. Check Actions logs and recent commits for how it leaked. This repo
   is public: anything ever committed or logged is public forever,
   including in forks. Deleting the file does not un-leak it —
   rotation is the only fix.
3. Record the incident and rotation dates in the security registry.

## Standing rules this runbook assumes

- Fresh branch from current `origin/main` for every fix; verify the
  exact diff (`git diff origin/main..HEAD --stat` plus content) before
  opening the PR.
- `verify_page.py` passes on every changed HTML file before the PR.
- Merged ≠ live: Pages build status + live bytes, every time.
- No user data, secrets, or plaintext backups in this public repo or
  its artifacts. Ever.
