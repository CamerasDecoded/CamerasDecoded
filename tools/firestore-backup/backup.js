'use strict';
/* Weekly encrypted Firestore backup (SEC-023 slice A).
 *
 * Reads every collection + subcollection with the service account,
 * encrypts with BACKUP_PASSPHRASE, writes one .enc file for upload as
 * an Actions artifact. Logs collection names + counts only — never
 * document ids or contents (public repo, public logs).
 *
 * Spark-plan guard: a full read costs one document read per document
 * against the 50,000/day free quota the live site shares. If the
 * document count passes MAX_DOCS (default 45000) the job aborts
 * BEFORE writing anything rather than exhausting the day's quota and
 * taking Firestore down for the site. Raise MAX_DOCS only on Blaze.
 *
 * Not covered: Firebase Auth users, Cloudinary images, Firestore
 * rules/indexes. See README.md.
 */
const fs = require('fs');
const path = require('path');
const { encodeValue, encryptPayload, initAdmin, requirePassphrase } = require('./lib');

async function main() {
  const passphrase = requirePassphrase();
  const maxDocs = parseInt(process.env.MAX_DOCS || '45000', 10);
  const outFile = process.env.OUTPUT_FILE || 'firestore-backup.enc';
  const { db, projectId } = initAdmin();

  const documents = [];
  const collections = [];
  const counts = {};
  let total = 0;

  async function walkCollection(colRef) {
    collections.push(colRef.path);
    const snap = await colRef.get();
    counts[colRef.path] = snap.size;
    total += snap.size;
    if (total > maxDocs) {
      throw new Error(
        `Document count passed MAX_DOCS=${maxDocs} at collection ${colRef.path}. ` +
        'Aborting to protect the Spark daily read quota. No backup written. ' +
        'Move to Blaze scheduled backups or raise MAX_DOCS deliberately.'
      );
    }
    for (const doc of snap.docs) {
      documents.push({ path: doc.ref.path, data: encodeValue(doc.data()) });
    }
    for (const doc of snap.docs) {
      const subs = await doc.ref.listCollections();
      for (const sub of subs) await walkCollection(sub);
    }
  }

  for (const col of await db.listCollections()) await walkCollection(col);

  const payload = {
    format: 1,
    createdAt: new Date().toISOString(),
    projectId,
    totalDocuments: total,
    collections,
    counts,
    documents,
  };
  const blob = encryptPayload(payload, passphrase);
  fs.mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
  fs.writeFileSync(outFile, blob);

  console.log(`Backup complete: ${total} documents across ${collections.length} collections, ` +
    `${blob.length} bytes encrypted -> ${outFile}`);
  for (const [name, n] of Object.entries(counts).sort()) console.log(`  ${name}: ${n}`);
}

main().catch((err) => {
  console.error('::error::Firestore backup failed: ' + err.message);
  process.exit(1);
});
