/* Score validator — GitHub Actions scheduled job
 * (.github/workflows/score-validator.yml).
 *
 * Why this exists (SEC-023 slice C, 2026-12-31): XP, badges,
 * streaks, leaderboard XP and the instructor exam are scored on
 * the phone. Firestore rules now bound every client write to the
 * size of a legit earn (+250 XP/write, streak +1, badge growth
 * caps, public mirror may not claim more than users/{uid} holds),
 * but rules cannot prove an earn happened, and repeated capped
 * writes can still inflate slowly. True server-side scoring would
 * need Cloud Functions (Blaze billing), which the no-revenue-no-
 * spend rule forbids. This job is the free substitute: it runs on
 * GitHub Actions with the existing FIREBASE_SERVICE_ACCOUNT
 * secret (same pattern as tools/leaderboard-counter and
 * tools/arena-closer) and REPORTS anomalies. It never rewrites a
 * score: a flag is a prompt for the owner to look, not a verdict,
 * because several checks are heuristics over legacy-shaped data.
 *
 * Output: one line per flag in the Actions log, plus a summary
 * doc at stats/scoreAudit { ranAt, usersScanned, flagCounts,
 * flaggedUids (capped) } so the state is visible without opening
 * the workflow run. Exit code stays 0 when flags exist (a red
 * run every day would train everyone to ignore it); it fails
 * only on operational errors.
 *
 * Env:
 *   SERVICE_ACCOUNT_JSON — Firebase service-account JSON (repo
 *                          secret FIREBASE_SERVICE_ACCOUNT).
 *   DRY_RUN=1            — scan and log, skip the summary write.
 */
const admin = require('firebase-admin');

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const sizeOf = (v) =>
  Array.isArray(v) ? v.length : v && typeof v === 'object' ? Object.keys(v).length : 0;

function streakCap(u) {
  const ds = u.dailyStreak && typeof u.dailyStreak === 'object' ? num(u.dailyStreak.count) : 0;
  return Math.max(num(u.dailyChallengeStreak), num(u.streakDays), num(u.streak), ds);
}

async function main() {
  const saJson = process.env.SERVICE_ACCOUNT_JSON;
  if (!saJson) throw new Error('SERVICE_ACCOUNT_JSON env var is required');
  admin.initializeApp({ credential: admin.credential.cert(JSON.parse(saJson)) });
  const db = admin.firestore();

  const flags = []; // {uid, kind, detail}
  const flag = (uid, kind, detail) => flags.push({ uid, kind, detail });

  const [usersSnap, publicSnap, boardSnap] = await Promise.all([
    db.collection('users').get(),
    db.collection('publicProfiles').get(),
    db.collection('leaderboard').get(),
  ]);
  const users = new Map(usersSnap.docs.map((d) => [d.id, d.data() || {}]));

  for (const [uid, u] of users) {
    // Lifetime XP far beyond the per-day ledger. xpByDay does not
    // cover pre-ledger XP or every writer (reward-engine banks
    // daily XP without totalPoints), so only gross gaps flag.
    const byDay = u.xpByDay && typeof u.xpByDay === 'object' ? u.xpByDay : {};
    const ledgerSum = Object.values(byDay).reduce((a, v) => a + num(v), 0);
    const total = num(u.totalPoints);
    if (total > ledgerSum + 2000 && total > ledgerSum * 3) {
      flag(uid, 'xp-vs-ledger', `totalPoints=${total} xpByDaySum=${ledgerSum}`);
    }
    if (sizeOf(u.badges) > 200) flag(uid, 'badge-count', `badges size=${sizeOf(u.badges)}`);
    if (streakCap(u) > 400) flag(uid, 'streak', `streak=${streakCap(u)}`);
    // Exam consistency the rules now enforce going forward; this
    // catches anything written before the hardening paste.
    if (u.examStatus === 'passed' && num(u.examScore) < 28) {
      flag(uid, 'exam-pass-score', `passed with examScore=${u.examScore}`);
    }
    if (u.examStatus === 'passed' && num(u.examAttempts) < 1) {
      flag(uid, 'exam-pass-attempts', 'passed with zero attempts');
    }
  }

  for (const doc of publicSnap.docs) {
    const p = doc.data() || {};
    const u = users.get(doc.id);
    if (!u) {
      if (num(p.xp) > 0 || num(p.badgeCount) > 0 || num(p.arenaWins) > 0) {
        flag(doc.id, 'mirror-no-user', 'public score fields with no users doc');
      }
      continue;
    }
    if (num(p.xp) > num(u.totalPoints)) {
      flag(doc.id, 'mirror-xp', `public xp=${p.xp} totalPoints=${num(u.totalPoints)}`);
    }
    if (num(p.arenaWins) > num(u.arenaWins)) {
      flag(doc.id, 'mirror-arena-wins', `public arenaWins=${p.arenaWins} users=${num(u.arenaWins)}`);
    }
    if (num(p.badgeCount) > sizeOf(u.badges)) {
      flag(doc.id, 'mirror-badge-count', `badgeCount=${p.badgeCount} badges=${sizeOf(u.badges)}`);
    }
    if (Array.isArray(p.earnedBadges)) {
      const owned = new Set(
        Array.isArray(u.badges) ? u.badges : Object.keys(u.badges || {})
      );
      const unknown = p.earnedBadges.filter((id) => !owned.has(id));
      if (unknown.length) {
        flag(doc.id, 'mirror-earned-badges', `not on users doc: ${unknown.slice(0, 5).join(',')}`);
      }
    }
    if (num(p.streakDays) > streakCap(u)) {
      flag(doc.id, 'mirror-streak', `streakDays=${p.streakDays} cap=${streakCap(u)}`);
    }
    if (p.tier && p.tier !== (u.tier || 'free')) {
      flag(doc.id, 'mirror-tier', `public tier=${p.tier} users tier=${u.tier || 'free'}`);
    }
    if (p.foundingDecoder === true && u.foundingDecoder !== true) {
      flag(doc.id, 'mirror-founding', 'public foundingDecoder without users flag');
    }
  }

  for (const doc of boardSnap.docs) {
    const b = doc.data() || {};
    const weeks = b.weeks && typeof b.weeks === 'object' ? b.weeks : {};
    const weekSum = Object.values(weeks).reduce((a, v) => a + num(v), 0);
    // Weekly buckets are incremented alongside xp by every legit
    // writer, so their sum tracks xp closely. Rules cannot
    // iterate map values; a forged bucket shows up here.
    if (weekSum > num(b.xp) + 250) {
      flag(doc.id, 'leaderboard-weeks', `weeksSum=${weekSum} xp=${num(b.xp)}`);
    }
    if (num(b.plays) > 0 && num(b.xp) > num(b.plays) * 250) {
      flag(doc.id, 'leaderboard-xp-per-play', `xp=${b.xp} plays=${b.plays}`);
    }
  }

  const flagCounts = {};
  for (const f of flags) {
    flagCounts[f.kind] = (flagCounts[f.kind] || 0) + 1;
    console.log(`FLAG ${f.kind} uid=${f.uid} ${f.detail}`);
  }
  console.log(
    `score-validator: users=${users.size} publicProfiles=${publicSnap.size} ` +
      `leaderboard=${boardSnap.size} flags=${flags.length}`
  );

  if (process.env.DRY_RUN !== '1') {
    await db.collection('stats').doc('scoreAudit').set(
      {
        ranAt: admin.firestore.FieldValue.serverTimestamp(),
        usersScanned: users.size,
        flagCounts,
        flaggedUids: [...new Set(flags.map((f) => f.uid))].slice(0, 100),
        totalFlags: flags.length,
      },
      { merge: true }
    );
    console.log('summary written to stats/scoreAudit');
  }
}

main().then(() => process.exit(0)).catch((e) => {
  console.error(e);
  process.exit(1);
});
