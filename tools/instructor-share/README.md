# Instructor share pages — `tools/instructor-share/`

Per-instructor link previews: chat apps read the static HTML they fetch,
so `instructor.html?u=<uid>` previews as one bare generic card for every
instructor. `generate.py` writes `i/<username>/index.html` for each
instructor, carrying that instructor's own Open Graph tags (name, bio,
avatar, certified) and a JS-only redirect to the live page. Same shape
as `tools/profile-share/generate.py` (`p/<uid>/`), except the slug is the
instructor's **username** (shareable, human-readable) and the uid is
resolved server-side, so no client-side slug lookup is ever needed.

## Source of truth

Firestore via the Admin SDK. Per instructor:

- `users/{uid}` — name, username, tier, examStatus, instructorAvatarUrl,
  class words, invite code. Certified comes from `examStatus == 'passed'`
  here (the exam page is the only writer); Pro from `tier == 'pro'`.
- `publicProfiles/{uid}` — bio + account photo (fallback avatar).
- `instructorPublic/{uid}` — preferred for avatar + class words when it
  exists (it is the live mirror the pages read).

Nothing is invented: no bio, no class words, no avatar, no certified
mark unless the source has it.

## Secrets

The service account JSON comes from the `SERVICE_ACCOUNT_JSON` env var
(repo secret `FIREBASE_SERVICE_ACCOUNT` in Actions — same secret the
roster-sync workflow uses). No secrets in the repo, never in chat.

## Cadence

Hourly (workflow `instructor-share-pages.yml`, cron `37 * * * *`) +
`workflow_dispatch`. The generator writes only files whose content
changed, so quiet hours commit nothing; it removes stubs for instructors
who no longer exist.

## Local test (no credentials)

```sh
python3 tools/instructor-share/generate.py --fake --out /tmp/i-test
python3 tools/instructor-share/test_generate.py
python3 tools/instructor-share/generate.py --fake --dry-run --out /tmp/i-test
```
