# Instructor roster sync

Nightly job that writes one instructor-visible progress summary per
instructor. Runs via `.github/workflows/instructor-roster-sync.yml`
(once daily, 01:05 CST / 02:05 CDT — after the cohort closer). No Cloud
Functions (Spark tier).

## Why a job, not a rules grant

No rule lets an instructor read a linked student's `users` doc, so the
dashboard stats queries fail/zero for a non-admin instructor — and
rules cannot field-filter reads, so a grant would expose the full doc
(including email). The fix is server-written summary docs: this job
(Admin SDK, bypasses rules) reads the students' private records and
writes the allow-listed summary. The dashboard reads the summary,
never the students' private accounts.

## Files

| File | Role |
|---|---|
| `sync.js` | The job: instructors → active links → per-student progress reads → one `instructorRosters/{iid}` doc each |
| `roster-logic.js` | Pure logic (allow-list, entry + roster builders, aggregates) — unit-testable, no Firebase imports |
| `test.js` | Self-test: `node test.js` (no credentials, no network, no install) |
| `package.json` | `firebase-admin` only |

## Runbook

One secret, same as the cohort closer and the curriculum uploader: repo
secret `FIREBASE_SERVICE_ACCOUNT` (service-account JSON). Never
committed, never printed.

Manual run: Actions → "Instructor roster sync" → Run workflow.

## What each run does

1. **Find instructors.** Query `users where role == 'Instructor'`.
2. **Per instructor:** list `instructorLinks where instructorUid == <iid>`,
   keep `status == 'active'` (filtered client-side — a two-field
   equality query would need a composite index).
3. **Per student:** read, in parallel —
   - `users/{sid}` (display name, `totalPoints`, `lastActive`,
     `aiUsage` map — for the class total only);
   - `publicProfiles/{sid}` (name fallback);
   - `guideProgress/{sid}` (Field Manual `completedLessons`) and
     `guideProgress/{sid}/chapters/*` (legacy guide `completed`);
   - `users/{sid}/learningProgress/camera-select` (`lessons` map);
   - `userJourney/{sid}/levels/*` (`completedSteps`);
   - `certificates where userId == sid` (chapter title + date);
   - `examCertificates where uid == sid` (`status == 'issued'` only —
     these docs carry an `email` field; it is never copied).
   A link whose student has no `users` doc is skipped (counted, link
   untouched); the next run re-includes them if the doc appears.
4. **Write `instructorRosters/{iid}`** (overwrite — full recompute, so
   released students drop out naturally). An instructor with no active
   links still gets a doc: an **empty summary, not an error**.
5. **Log counts only** — instructors, students, skipped, badges. No
   uids, no names, no emails in any log line.

Writes are batched, chunked at 500 (same `chunkedBatch` as the cohort
closer). One doc per instructor, so a run is a handful of writes.

## Summary schema — `instructorRosters/{instructorUid}`

```js
{
  instructorUid, updatedAt, generatedAtMs,
  totalStudents,          // live active links
  activeStudents,         // lastActive within 30 days
  activeToday,            // lastActive on the same UTC day as the run
  avgEngagement,          // 0-100, activeToday / totalStudents
  totals: {
    points,               // sum of totalPoints
    lessonsCompleted,     // Field Manual completedLessons
    chaptersCompleted,    // legacy guide chapters completed
    cameraSelectLessons,  // Camera Select lessons completed
    journeySteps,         // userJourney completedSteps
    badges,               // total certificates (chapter + issued exam)
    aiUsage: { total, prompt, snapshot, ideas, image,
               planner, challenge, path, proposal }  // CLASS TOTAL ONLY
  },
  topPerformer: { name, points } | null,
  studentsWithBadges,
  students: [{
    studentUid, name, enrolledAtMs, via,
    points, lessonsCompleted, chaptersCompleted,
    cameraSelectLessons, journeySteps,
    badges: [{ title, earnedAtMs }],  // newest first, max 50
    badgeCount, lastActiveMs, activeToday
  }]  // newest enrollment first
}
```

No email, no tier/payment info, no per-student AI detail, no contact
details — anywhere in the doc. The dashboard renders exactly this.

## What is NOT in the summary (and why)

Verified against the code on `origin/main` @ `1932824b` — these fields
have **no writer anywhere** in the codebase, so the job cannot source
them and does not invent them:

- `modulesCompleted` / `completedModules`, `courses`, `assignmentsGraded`,
  bare `points` (the real points field is `totalPoints`), `badgesEarned`
  (created `[]` at signup, never appended to). Badges come from the
  `certificates` + issued `examCertificates` collections instead.
- "Most popular course" — no `courses` data exists, so the dashboard
  shows Badges Earned in that slot instead.
- Per-student AI usage — class total only, per the decided analytics
  limits (D16). `critique` is not a real AI-workbench counter and is
  not summed.

## Operational notes

- Idempotent: a re-run overwrites the same docs with the same content.
- The cohort closer runs at 00:05 CST, this job at 01:05 CST — a class
  ended overnight is already gone from the roster by the time this job
  reads the links. If the closer ever slips, the next night's run
  corrects the roster (full recompute).
- `syncRosters(db, nowMs)` is exported and takes an injected db so the
  sync is testable against a fake db; `main()` runs only when the file
  is executed directly. `firebase-admin` is required lazily inside
  `main()` for the same reason — the sync itself needs no admin import.
- Exit 1 on missing `SERVICE_ACCOUNT_JSON` / uncaught error, mirroring
  the cohort closer.
- Rules: `instructorRosters/{uid}` — read by the owning instructor or
  admin only; client writes denied (server-written only). Diff:
  `~/workspace/your_files/instructor-rosters-rules-diff.txt`. The rules
  paste is owed by the owner after the PR merges — until it lands, the
  dashboard degrades gracefully (zeros + "summary pending" note, no
  error toast, no client fallback read of student users docs).
