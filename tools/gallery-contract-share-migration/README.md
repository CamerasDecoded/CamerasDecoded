# Gallery / contract capability-share migration

Creates the client-facing capability docs for every existing gallery and
sent/signed contract:

- `users/{uid}/galleryShares/{token}` — client gallery payload. The token
  already in the sent link becomes the doc ID, so existing links keep
  working unchanged.
- `users/{uid}/showcaseGalleries/{galleryId}` — minimal public mirror for
  Selected Work (no client name, no token, no view count).
- `users/{uid}/contractShares/{signToken}` — client signing payload.

The private records (`galleries`, `contracts`) stay where they are and
become owner-only when the capability Firestore rules are pasted.

## Rollout sequence

1. Merge the dual-read code PR. Existing links keep working through the
   legacy fallback; new galleries/contracts dual-write when rules allow.
2. Dispatch `.github/workflows/gallery-contract-share-migration.yml`
   with `dry_run=true`. Read the counts. Any blocker count above zero
   means stop: a doc has a missing/short token or a share conflict.
3. Dispatch again with `dry_run=false`.
4. Immediately paste the capability rules
   (`firestore-rules-CANONICAL.txt`) in the Firebase console. Do not
   create/delete galleries or send contracts between steps 3 and 4; if
   any were created in between, re-run step 3 first (idempotent).
5. Verify signed-out: private gallery/contract GET and LIST are refused;
   a real client link still opens; showcase still renders.

## Safety

- Logs counts only — no uids, doc IDs, tokens, names, or payloads.
- Idempotent: preserves the higher gallery viewCount, never un-signs a
  contract, copies annotations that exist on only one side, syncs a
  client signature from the share back to the private record.
- Orphan shares/mirrors (private record deleted or token mismatch) are
  deleted in live mode so a deleted gallery/contract keeps no working
  client link.
- Draft contracts get no share doc; the share is created when sent.

Env: `SERVICE_ACCOUNT_JSON` (repo secret `FIREBASE_SERVICE_ACCOUNT`),
`DRY_RUN=1` for dry run. Tests: `node test.js` (fake Firestore, no
network, no firebase-admin needed).
