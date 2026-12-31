'use strict';
/* Offline round-trip test: codec + encryption. No Firestore access. */
const assert = require('assert');
const admin = require('firebase-admin');
const { encodeValue, decodeValue, encryptPayload, decryptPayload } = require('./lib');

if (!admin.apps.length) admin.initializeApp({ projectId: 'cd-backup-test' });
const db = admin.firestore();

const original = {
  name: 'test',
  n: 42,
  ok: true,
  nothing: null,
  at: new admin.firestore.Timestamp(1767225600, 123000000),
  where: new admin.firestore.GeoPoint(44.9778, -93.265),
  ref: db.doc('users/abc123'),
  blob: Buffer.from([1, 2, 3, 250]),
  list: [1, 'two', { deep: new admin.firestore.Timestamp(1, 2) }],
};
const decoded = decodeValue(encodeValue(original), db);
assert.strictEqual(decoded.name, 'test');
assert.strictEqual(decoded.n, 42);
assert.ok(decoded.at instanceof admin.firestore.Timestamp);
assert.strictEqual(decoded.at.seconds, 1767225600);
assert.strictEqual(decoded.at.nanoseconds, 123000000);
assert.ok(decoded.where instanceof admin.firestore.GeoPoint);
assert.strictEqual(decoded.ref.path, 'users/abc123');
assert.ok(Buffer.isBuffer(decoded.blob) && decoded.blob.equals(original.blob));
assert.ok(decoded.list[2].deep instanceof admin.firestore.Timestamp);

const payload = { format: 1, documents: [{ path: 'users/abc123', data: encodeValue(original) }] };
const blob = encryptPayload(payload, 'a-long-enough-test-passphrase');
assert.ok(!blob.includes(Buffer.from('abc123')), 'ciphertext must not leak plaintext');
assert.deepStrictEqual(decryptPayload(blob, 'a-long-enough-test-passphrase'), payload);
assert.throws(() => decryptPayload(blob, 'the-wrong-passphrase-entirely'));
const tampered = Buffer.from(blob);
tampered[tampered.length - 1] ^= 0xff;
assert.throws(() => decryptPayload(tampered, 'a-long-enough-test-passphrase'));

console.log('firestore-backup test: PASS');
