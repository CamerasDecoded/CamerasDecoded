/* Referral rewards — nightly payout job.
 *
 * Owner rule (2026-12-19): +100 XP to BOTH inviter and invitee when
 * the referred friend's account is at least 7 days old AND they have
 * entered the Arena at least once. Paid once per invitee, ever.
 *
 * Ledger: referralRecords/{inviteeUid}
 *   { inviterUid, inviteeUid, code, status: 'joined'|'earned',
 *     rewardXp: 100, joinedAt, earnedAt, rewardReceiptId?, arenaRoundId? }
 * Client creates the record at signup (rules-locked); this job is the
 * only writer after creation (Admin SDK). It also backfills records
 * for pre-ledger referred users and heals unregistered referral codes
 * (never steals a code claimed by someone else).
 *
 * Env: SERVICE_ACCOUNT_JSON (repo secret FIREBASE_SERVICE_ACCOUNT),
 *      DRY_RUN=1 to report without writing.
 */
'use strict';

const REWARD_XP = 100;
const MIN_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_PAYOUTS_PER_RUN = 500;

function toMillis(v) {
  if (!v) return null;
  if (typeof v.toMillis === 'function') return v.toMillis();
  if (v instanceof Date) return v.getTime();
  if (typeof v === 'number') return v;
  if (typeof v === 'string') { const t = Date.parse(v); return Number.isNaN(t) ? null : t; }
  if (typeof v.seconds === 'number') return v.seconds * 1000;
  return null;
}

/* Pure eligibility: joined + 7 days + arena entry + sane parties. */
function isEligible(record, invitee, nowMs, hasArenaEntry) {
  if (!record || record.status !== 'joined') return false;
  if (!record.inviterUid || !record.inviteeUid) return false;
  if (record.inviterUid === record.inviteeUid) return false;
  if (!invitee) return false;
  const joinedMs = toMillis(record.joinedAt) ?? toMillis(invitee.createdAt);
  if (joinedMs == null) return false;
  if (nowMs - joinedMs < MIN_AGE_MS) return false;
  return hasArenaEntry === true;
}

async function hasArenaEntry(db, uid) {
  // Closed rounds leave users/{uid}/arenaHistory/{roundId}.
  const hist = await db.collection('users').doc(uid)
    .collection('arenaHistory').limit(1).get();
  if (!hist.empty) return { entered: true, roundId: hist.docs[0].id };
  // Open/voting rounds: private entrants marker arenaRounds/*/entrants/{uid}.
  const markers = await db.collectionGroup('entrants').get();
  for (const doc of markers.docs) {
    if (doc.id === uid) {
      const roundRef = doc.ref.parent && doc.ref.parent.parent;
      return { entered: true, roundId: roundRef ? roundRef.id : null };
    }
  }
  return { entered: false, roundId: null };
}

async function healCodesAndBackfill(db, FieldValue, dryRun, log) {
  const users = await db.collection('users').get();
  let healed = 0, collisions = 0, backfilled = 0;
  for (const doc of users.docs) {
    const u = doc.data() || {};
    const code = typeof u.referralCode === 'string' ? u.referralCode : null;
    if (code && /^[A-Za-z0-9_-]{1,64}$/.test(code)) {
      const ref = db.collection('referralCodes').doc(code);
      const snap = await ref.get();
      if (!snap.exists) {
        if (!dryRun) await ref.set({ uid: doc.id, createdAt: FieldValue.serverTimestamp() });
        healed++; log(`healed referral code for ${doc.id}`);
      } else if ((snap.data() || {}).uid !== doc.id) {
        collisions++; log(`code collision (left alone) for ${doc.id}`);
      }
    }
    const inviterUid = typeof u.referredBy === 'string' ? u.referredBy : null;
    const refCode = typeof u.referredByCode === 'string' ? u.referredByCode : null;
    if (inviterUid && inviterUid !== doc.id && refCode) {
      const recRef = db.collection('referralRecords').doc(doc.id);
      const recSnap = await recRef.get();
      if (!recSnap.exists) {
        // Only backfill when the code verifiably belongs to the inviter.
        const codeSnap = await db.collection('referralCodes').doc(refCode).get();
        if (codeSnap.exists && (codeSnap.data() || {}).uid === inviterUid) {
          if (!dryRun) {
            await recRef.set({
              inviterUid, inviteeUid: doc.id, code: refCode,
              status: 'joined', rewardXp: REWARD_XP,
              joinedAt: u.createdAt || FieldValue.serverTimestamp(),
              earnedAt: null, backfilled: true,
            });
          }
          backfilled++; log(`backfilled referral record for ${doc.id}`);
        }
      }
    }
  }
  return { healed, collisions, backfilled };
}

async function payEligible(db, FieldValue, dryRun, log, nowMs) {
  const snap = await db.collection('referralRecords')
    .where('status', '==', 'joined').get();
  let paid = 0, waiting = 0;
  for (const doc of snap.docs) {
    if (paid >= MAX_PAYOUTS_PER_RUN) { log('payout cap reached'); break; }
    const record = doc.data() || {};
    const inviteeSnap = await db.collection('users').doc(doc.id).get();
    const invitee = inviteeSnap.exists ? inviteeSnap.data() : null;
    const joinedMs = toMillis(record.joinedAt) ?? (invitee && toMillis(invitee.createdAt));
    if (!invitee || joinedMs == null || nowMs - joinedMs < MIN_AGE_MS) { waiting++; continue; }
    const arena = await hasArenaEntry(db, doc.id);
    if (!isEligible(record, invitee, nowMs, arena.entered)) { waiting++; continue; }
    if (dryRun) { paid++; log(`dry-run would pay ${doc.id} + inviter ${record.inviterUid}`); continue; }
    const receiptId = `referral-${doc.id}`;
    const didPay = await db.runTransaction(async (tx) => {
      const recRef = db.collection('referralRecords').doc(doc.id);
      const fresh = await tx.get(recRef);
      if (!fresh.exists || (fresh.data() || {}).status !== 'joined') return false;
      const inviterRef = db.collection('users').doc(record.inviterUid);
      const inviteeRef = db.collection('users').doc(doc.id);
      const [inviterSnap, inviteeSnap2] = await Promise.all([tx.get(inviterRef), tx.get(inviteeRef)]);
      if (!inviterSnap.exists || !inviteeSnap2.exists) return false;
      tx.update(inviterRef, {
        totalPoints: FieldValue.increment(REWARD_XP),
        updatedAt: FieldValue.serverTimestamp(),
      });
      tx.update(inviteeRef, {
        totalPoints: FieldValue.increment(REWARD_XP),
        updatedAt: FieldValue.serverTimestamp(),
      });
      tx.update(recRef, {
        status: 'earned',
        earnedAt: FieldValue.serverTimestamp(),
        rewardReceiptId: receiptId,
        arenaRoundId: arena.roundId || null,
      });
      return true;
    });
    if (didPay) { paid++; log(`paid +${REWARD_XP} XP each: ${record.inviterUid} + ${doc.id}`); }
  }
  return { paid, waiting, scanned: snap.size };
}

async function main() {
  const dryRun = process.env.DRY_RUN === '1';
  const log = (m) => console.log(`[referral-rewards] ${m}`);
  const saJson = process.env.SERVICE_ACCOUNT_JSON;
  if (!saJson) throw new Error('SERVICE_ACCOUNT_JSON env var is required');
  const admin = require('firebase-admin');
  admin.initializeApp({ credential: admin.credential.cert(JSON.parse(saJson)) });
  const db = admin.firestore();
  const FieldValue = admin.firestore.FieldValue;
  const heal = await healCodesAndBackfill(db, FieldValue, dryRun, log);
  const pay = await payEligible(db, FieldValue, dryRun, log, Date.now());
  log(`done dryRun=${dryRun} healed=${heal.healed} collisions=${heal.collisions} ` +
      `backfilled=${heal.backfilled} scanned=${pay.scanned} paid=${pay.paid} waiting=${pay.waiting}`);
}

if (require.main === module) {
  main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
}

module.exports = { isEligible, toMillis, REWARD_XP, MIN_AGE_MS };
