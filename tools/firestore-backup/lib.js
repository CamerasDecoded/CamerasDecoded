'use strict';
/* Shared codec + encryption for the Firestore backup/restore tools.
 *
 * Backup file format (CDBK1):
 *   line 1: "CDBK1"
 *   line 2: base64 JSON header { salt, iv, tag, kdf:{N,r,p} }
 *   rest:   AES-256-GCM ciphertext of gzip(JSON payload)
 * Key = scrypt(passphrase, salt). The passphrase lives ONLY in the
 * FIRESTORE_BACKUP_PASSPHRASE repo secret and the owner's password
 * manager. This repo is public and Actions artifacts on a public repo
 * are downloadable by anyone with read access, so plaintext user data
 * must never be uploaded — ciphertext only.
 */
const crypto = require('crypto');
const zlib = require('zlib');
const admin = require('firebase-admin');

const MAGIC = 'CDBK1';
const KDF = { N: 32768, r: 8, p: 1 };

function encodeValue(v) {
  if (v === null || v === undefined) return null;
  if (v instanceof admin.firestore.Timestamp) {
    return { __cd: 'timestamp', seconds: v.seconds, nanoseconds: v.nanoseconds };
  }
  if (v instanceof admin.firestore.GeoPoint) {
    return { __cd: 'geopoint', latitude: v.latitude, longitude: v.longitude };
  }
  if (v instanceof admin.firestore.DocumentReference) {
    return { __cd: 'ref', path: v.path };
  }
  if (Buffer.isBuffer(v)) return { __cd: 'bytes', base64: v.toString('base64') };
  if (Array.isArray(v)) return v.map(encodeValue);
  if (typeof v === 'object') {
    const out = {};
    for (const [k, val] of Object.entries(v)) out[k] = encodeValue(val);
    return out;
  }
  return v; // string / number / boolean
}

function decodeValue(v, db) {
  if (Array.isArray(v)) return v.map((x) => decodeValue(x, db));
  if (v && typeof v === 'object') {
    if (v.__cd === 'timestamp') return new admin.firestore.Timestamp(v.seconds, v.nanoseconds);
    if (v.__cd === 'geopoint') return new admin.firestore.GeoPoint(v.latitude, v.longitude);
    if (v.__cd === 'ref') return db.doc(v.path);
    if (v.__cd === 'bytes') return Buffer.from(v.base64, 'base64');
    const out = {};
    for (const [k, val] of Object.entries(v)) out[k] = decodeValue(val, db);
    return out;
  }
  return v;
}

function deriveKey(passphrase, salt, kdf) {
  return crypto.scryptSync(passphrase, salt, 32, {
    N: kdf.N, r: kdf.r, p: kdf.p, maxmem: 128 * 1024 * 1024,
  });
}

function encryptPayload(payloadObj, passphrase) {
  const plain = zlib.gzipSync(Buffer.from(JSON.stringify(payloadObj), 'utf8'));
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveKey(passphrase, salt, KDF), iv);
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
  const header = {
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    kdf: KDF,
  };
  return Buffer.concat([
    Buffer.from(MAGIC + '\n' + Buffer.from(JSON.stringify(header)).toString('base64') + '\n', 'utf8'),
    ciphertext,
  ]);
}

function decryptPayload(buf, passphrase) {
  const firstNl = buf.indexOf(0x0a);
  const secondNl = buf.indexOf(0x0a, firstNl + 1);
  if (firstNl < 0 || secondNl < 0 || buf.slice(0, firstNl).toString('utf8') !== MAGIC) {
    throw new Error('Not a CDBK1 backup file');
  }
  const header = JSON.parse(Buffer.from(buf.slice(firstNl + 1, secondNl).toString('utf8'), 'base64').toString('utf8'));
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    deriveKey(passphrase, Buffer.from(header.salt, 'base64'), header.kdf),
    Buffer.from(header.iv, 'base64')
  );
  decipher.setAuthTag(Buffer.from(header.tag, 'base64'));
  // Throws on wrong passphrase / tampering (GCM auth) — that is the point.
  const plain = Buffer.concat([decipher.update(buf.slice(secondNl + 1)), decipher.final()]);
  return JSON.parse(zlib.gunzipSync(plain).toString('utf8'));
}

function initAdmin() {
  const raw = process.env.SERVICE_ACCOUNT_JSON;
  if (!raw) throw new Error('SERVICE_ACCOUNT_JSON env is not set');
  const cred = JSON.parse(raw);
  if (!admin.apps.length) admin.initializeApp({ credential: admin.credential.cert(cred) });
  return { db: admin.firestore(), projectId: cred.project_id || 'unknown' };
}

function requirePassphrase() {
  const pass = process.env.BACKUP_PASSPHRASE;
  if (!pass || pass.length < 20) {
    console.error('::error::FIRESTORE_BACKUP_PASSPHRASE secret is missing or shorter than 20 characters. ' +
      'No backup was taken. Set the secret (see tools/firestore-backup/README.md) and re-run.');
    process.exit(2);
  }
  return pass;
}

module.exports = { encodeValue, decodeValue, encryptPayload, decryptPayload, initAdmin, requirePassphrase };
