# Missions Arena — Rules Deploy Note

## Where rules live

Firestore security rules are managed in the Firebase console. The
**source of truth is `~/workspace/your_files/firestore-rules-CANONICAL.txt`**
(the whole ruleset, owner-pasted). `firestore-arena.rules` in this repo
is a reference mirror of the Arena blocks from canonical — never paste
from it alone, and if it disagrees with canonical, canonical wins.

## Blind-judging deploy sequence (2026-12-15)

The rules dual-accept the legacy entry shape (entry id == author uid)
and the blind shape (random entry id + `entrants/{uid}` marker +
`_private/data`, one batch), so nothing breaks on either side:

1. **Paste the updated canonical rules first** (Firebase console →
   Firestore Database → Rules → paste the whole canonical file →
   Publish). Old clients keep entering via the legacy path; the new
   `entrants` / `arenaHistory` matches are inert until the client ships.
2. **Merge the blind-entries PR** (new client + closer + tools).
   Entries from then on are blind: random ids, author only in
   `_private`.
3. **Dispatch the history backfill** (`arena-history-backfill.yml`,
   dry_run=true first, then dry_run=false) so the profile teaser shows
   revealed history for rounds that closed before the closer wrote
   `users/{uid}/arenaHistory` docs.
4. **Later, optional tightening paste:** once the new client is live
   and no legacy round is open, delete the legacy branches in the
   entries/_private create rules (and the marker's legacy guard) from
   canonical and paste again. The rules comments mark the exact spots.

## Verify after the paste

- A signed-in entry submit lands marker + entry + `_private` in one
  batch; a second submit in the same round is denied.
- `entrants` list as any client → denied; own marker get → allowed.
- Voting on your own entry → denied (rule-time `_private` check).
- `users/{uid}/arenaHistory` read signed-out → allowed; write → denied.
