# Firestore rules paste log

Firestore rules are pasted by hand in the Firebase console — merging a
PR does not deploy them. This log is the record of what was actually
pasted, so live rules and the canonical file can be proven to match
instead of assumed to match. (SEC-023.)

The canonical rules file itself stays outside this public repo. Only
its SHA-256 hash is recorded here.

## Process (every rules change)

1. Edit the canonical file. Compute its hash:
   `sha256sum firestore-rules-CANONICAL.txt`
2. Diff against the previous canonical version and review the diff —
   requested changes only.
3. Owner pastes the full file into Firebase console → Firestore →
   Rules → Publish.
4. Run a targeted live probe: one read that must fail signed-out, one
   write that must succeed signed-in, plus whatever the change touched.
5. Add a row below the same day: date (CST), hash, change summary,
   pasted by, probe result. A row is only "confirmed" after step 4.

If the live rules are ever in doubt, the console's Rules history shows
what was published and when; compare against this log, re-paste the
canonical file if they differ, and record the re-paste.

## Log

| Date (CST) | SHA-256 of canonical file | Change | Pasted by | Live probe |
|---|---|---|---|---|
| 2026-12-31 | `59de4a020c993282cd21f923e6b8670de96919a40cf961f9dbe482f4f5138776` | Baseline record: hash of the canonical file as of this date. Owner had confirmed deployed rules were latest on 2026-12-08/10, and later rules changes were probe-verified per change, but this exact hash has no single paste confirmation on record. | — | Not confirmed for this exact hash — owner to confirm or re-paste, then update this row |
