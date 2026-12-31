'use strict';
/* Restore a CDBK1 encrypted backup (SEC-023 slice A).
 *
 * Safety rails:
 * - DRY_RUN defaults to true: decrypts, validates, prints counts,
 *   writes nothing.
 * - A live restore requires CONFIRM=RESTORE exactly.
 * - TARGET_PREFIX prefixes top-level collection names (e.g.
 *   "restore_test_") so a restore can be rehearsed without touching
 *   live data. DocumentReference values inside documents still point
 *   at their original paths.
 * - Restore overwrites documents present in the backup. It never
 *   deletes: documents created after the backup survive a restore.
 *   Deleting those is a separate, deliberate decision.
 */
const fs = require('fs');
const { decodeValue, decryptPayload, initAdmin, requirePassphrase } = require('./lib');

async function main() {
  const passphrase = requirePassphrase();
  const file = process.env.BACKUP_FILE;
  if (!file) throw new Error('BACKUP_FILE env is not set');
  const dryRun = (process.env.DRY_RUN || 'true') !== 'false';
  const prefix = process.env.TARGET_PREFIX || '';
  if (prefix && !/^[A-Za-z0-9_-]+$/.test(prefix)) throw new Error('TARGET_PREFIX has invalid characters');
  if (!dryRun && process.env.CONFIRM !== 'RESTORE') {
    console.error('::error::Live restore requires CONFIRM=RESTORE. Nothing written.');
    process.exit(2);
  }

  const payload = decryptPayload(fs.readFileSync(file), passphrase);
  if (payload.format !== 1 || !Array.isArray(payload.documents)) {
    throw new Error('Backup payload format not recognized');
  }
  console.log(`Backup from ${payload.createdAt}: ${payload.totalDocuments} documents, ` +
    `${payload.collections.length} collections. Mode: ${dryRun ? 'DRY RUN' : 'LIVE'}` +
    (prefix ? `, target prefix "${prefix}"` : ', original paths'));

  const { db } = initAdmin();
  if (dryRun) {
    // Decode every document so a corrupt payload fails here, not mid-restore.
    for (const doc of payload.documents) decodeValue(doc.data, db);
    console.log('Dry run OK: payload decrypts and every document decodes. Nothing written.');
    return;
  }

  let written = 0;
  for (let i = 0; i < payload.documents.length; i += 400) {
    const batch = db.batch();
    for (const doc of payload.documents.slice(i, i + 400)) {
      const targetPath = prefix ? prefix + doc.path : doc.path;
      batch.set(db.doc(targetPath), decodeValue(doc.data, db));
    }
    await batch.commit();
    written += Math.min(400, payload.documents.length - i);
    console.log(`  written ${written}/${payload.documents.length}`);
  }
  console.log(`Restore complete: ${written} documents written. No documents were deleted.`);
}

main().catch((err) => {
  console.error('::error::Firestore restore failed: ' + err.message);
  process.exit(1);
});
