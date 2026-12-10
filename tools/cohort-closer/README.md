# Cohort closer

Nightly sweep for instructor cohorts. Runs via `.github/workflows/cohort-close.yml`
(once daily, 00:05 CST / 01:05 CDT). An instructor sets `classEndsAt`
(Firestore Timestamp, or null) on their `users/{uid}` doc from the dashboard;
24h after that instant the cohort ends and this job enforces it. No Cloud
Functions (Spark tier).

## Files

| File | Role |
|---|---|
| `closer.js` | The job: query expired cohorts → delete links → release students → clear `classEndsAt` |
| `cohort-logic.js` | Pure logic (`isExpired`, `graceEndsAtMs`) — unit-testable, no Firebase imports |
| `test.js` | Self-test: `node test.js` (no credentials, no network, no install) |
| `package.json` | `firebase-admin` only |

## Runbook

One secret, same as the arena closer and the curriculum uploader: repo secret
`FIREBASE_SERVICE_ACCOUNT` (service-account JSON). Never committed, never printed.

Manual run: Actions → "Cohort closer" → Run workflow.

## What each run does

1. **Find expired cohorts.** Query `users where classEndsAt <= (now - 24h)`.
   Nulls never match a `<=` comparison, so instructors with no end scheduled
   are excluded — no composite index needed.
2. **Per expired instructor:**
   - List `instructorLinks where instructorUid == <iid>`; delete each link doc.
   - For each student, read `users/{sid}` and clear `instructorId` /
     `instructorEnrolledAt` (to null) **only if that doc still points at this
     instructor** — a student who re-enrolled elsewhere is never clobbered.
   - Set the instructor's `classEndsAt` to null, so a later class can reuse
     the same invite link.
   - Writes are batched, chunked at 500 (same `chunkedBatch` as the arena closer).
3. **Log** per-instructor counts (links deleted, students released) and run totals.

No broadcasts, no notifications, no other writes. The sweep is the
enforcement: it does not gate any content — no cohort surface is gated by
enrollment (see build spec §5 / investigator finding).

## Operational notes

- Idempotent: a re-run finds no links and a null end → no-op with a log line
  ("no expired cohorts — nothing to do").
- The 24h grace window means students keep access until `classEndsAt + 24h`;
  expiry is exact (`now >= end + 24h`), tested to the millisecond in `test.js`.
- A student enrolling during the grace window gets swept with everyone else —
  coherent, edge case, accepted per spec.
- `closeCohorts(db, nowMs)` is exported and takes an injected db so the sweep
  is testable against a fake db; `main()` runs only when the file is executed
  directly. `firebase-admin` is required lazily inside `main()` for the same
  reason — the sweep itself needs no admin import (Firestore accepts a JS
  Date for the Timestamp comparison).
- Exit 1 on missing `SERVICE_ACCOUNT_JSON` / uncaught error, mirroring the
  arena closer.
