// /scripts/reward-engine.js
// Central reward loop: XP, streak, badges, activity feed.
// Reusable across guide-chapter.html, operator-dashboard.js, and any future
// completion surface. Tolerates the live schema's field aliases.
(function () {
  if (typeof window.db === 'undefined') {
    console.warn('reward-engine: window.db missing. Load firebase-init.js first.');
    return;
  }

  function pick(obj, keys, fallback = undefined) {
    if (!obj) return fallback;
    for (const k of keys) {
      if (obj[k] !== undefined && obj[k] !== null) return obj[k];
    }
    return fallback;
  }

  function toNum(v, fallback = 0) {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  }

  function dateKey(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function todayKey()   { return dateKey(new Date()); }
  function yesterdayKey(){ const d = new Date(); d.setDate(d.getDate() - 1); return dateKey(d); }

  // --- Field-alias groups (from the handoff §7) ---
  const XP_KEYS          = ['xpToday', 'dailyXp'];
  const XP_GOAL_KEYS     = ['xpGoal', 'dailyXpGoal'];
  const STREAK_KEYS      = ['dailyChallengeStreak', 'streakDays', 'streak'];
  const LAST_ACTIVE_KEYS = ['lastActivityDate', 'lastActiveDate', 'lastStreakDate', 'lastXpDate'];
  const ACTIVITY_KEYS    = ['recentActivity'];

  async function award({ uid, xp = 0, activity = null, candidateBadges = [] }) {
    if (!uid) throw new Error('reward-engine: uid required');

    const ref  = window.db.collection('users').doc(uid);
    const snap = await ref.get();
    const data = snap.exists ? snap.data() : {};

    const today    = todayKey();
    const yday     = yesterdayKey();
    const lastSeen = pick(data, LAST_ACTIVE_KEYS, null);
    // Day authority is xpTodayDate (local, written by every xpToday writer).
    // Legacy UTC-stamped keys can't be trusted across the migration: a UTC
    // date equals the *next* local day after 7pm CT, so they fake "today".
    const isNewDay = lastSeen !== today || data.xpTodayDate !== today;

    // --- XP (resets when the day rolls over) ---
    const baseXp   = isNewDay ? 0 : toNum(pick(data, XP_KEYS, 0), 0);
    const newXp    = baseXp + toNum(xp, 0);
    const xpGoal   = toNum(pick(data, XP_GOAL_KEYS, 100), 100);
    const xpPatch  = { xpTodayDate: today };
    XP_KEYS.forEach(k => { xpPatch[k] = newXp; });
    // Per-day ledger: increment-only, so the dashboard ring can count each
    // banked XP exactly once without the absolute-set races of xpToday.
    try {
      const FV = window.firebase && window.firebase.firestore && window.firebase.firestore.FieldValue;
      if (FV && toNum(xp, 0) !== 0) xpPatch['xpByDay.' + today] = FV.increment(toNum(xp, 0));
    } catch (e) { /* ledger is best-effort; xpToday still authoritative for legacy readers */ }
    if (!XP_GOAL_KEYS.some(k => data[k] !== undefined)) xpPatch.xpGoal = xpGoal;

    // --- Streak (ONE authority: trio + dailyStreak mirror, max of both) ---
    const trioStreak = toNum(pick(data, STREAK_KEYS, 0), 0);
    const dailyStreak = (data.dailyStreak && typeof data.dailyStreak === 'object') ? data.dailyStreak : {};
    const dailyCount = toNum(dailyStreak.count, 0);
    const trioNext = lastSeen === today ? (trioStreak || 1) : lastSeen === yday ? trioStreak + 1 : 1;
    const dailyNext = dailyStreak.last === today ? (dailyCount || 1) : dailyStreak.last === yday ? dailyCount + 1 : 1;
    const newStreak = Math.max(trioNext, dailyNext);
    const streakPatch = { dailyStreak: { last: today, count: newStreak } };
    STREAK_KEYS.forEach(k => { streakPatch[k] = newStreak; });
    LAST_ACTIVE_KEYS.forEach(k => { streakPatch[k] = today; });

    // --- Badges: users/{uid}.badges is a MAP {id: timestamp} owned by
    // CDBadges.award. NEVER write it here — treating it as an array and
    // patching [] erased every earned badge on each XP award. Candidates
    // go through CDBadges (map-merge, once-only) after the XP write. ---
    const existingBadges = (data.badges && typeof data.badges === 'object' && !Array.isArray(data.badges)) ? data.badges : {};
    const newlyUnlocked = (candidateBadges || []).filter(id => id && !existingBadges[id]);
    const badgePatch = {};

    // --- Activity feed (capped) ---
    let activityPatch = {};
    if (activity) {
      const list  = Array.isArray(pick(data, ACTIVITY_KEYS, [])) ? pick(data, ACTIVITY_KEYS) : [];
      const entry = {
        type:  activity.type  || 'xp',
        label: activity.label || 'Activity',
        icon:  activity.icon  || '✨',
        xp:    toNum(xp, 0),
        ts:    Date.now(),
        ...(activity.meta || {})
      };
      activityPatch.recentActivity = [entry, ...list].slice(0, 20);
    }

    await ref.set(
      { ...xpPatch, ...streakPatch, ...badgePatch, ...activityPatch },
      { merge: true }
    );
    // Bust the More-sheet profile-row cache (bottom-nav.js).
    try { sessionStorage.removeItem('cd_profile_row'); window.dispatchEvent(new CustomEvent('cdStatsChanged')); } catch (e) {}
    if (newlyUnlocked.length && window.CDBadges && typeof window.CDBadges.award === 'function') {
      newlyUnlocked.forEach(id => { try { window.CDBadges.award(uid, id); } catch (e) {} });
    }

    /* feed: milestone announcements (best-effort, never blocks) */
    try {
      const actorName = pick(data, ['displayName', 'name', 'username'], 'Operator');
      const actorAvatar = pick(data, ['photoURL'], null);
      function badgeNamesFor(ids) {
        try {
          const defs = window.BADGE_DEFS || {};
          return ids.map(function (id) { return (defs[id] && defs[id].name) || id; });
        } catch (e) { return ids.slice(); }
      }
      function badgeColorFor(ids) {
        try {
          const defs = window.BADGE_DEFS || {};
          return (ids.length === 1 && defs[ids[0]] && defs[ids[0]].color) || null;
        } catch (e) { return null; }
      }
      const feed = window.db.collection('feedItems');
      const FV2 = window.firebase && window.firebase.firestore && window.firebase.firestore.FieldValue;
      const ts = FV2 ? FV2.serverTimestamp() : new Date();
      /* streak milestones */
      const MILESTONES = [7, 14, 30, 60, 100, 365];
      if (MILESTONES.includes(newStreak)) {
        feed.add({
          type: 'xp_milestone',
          actorUid: uid,
          actorName: actorName,
          actorAvatar: actorAvatar,
          text: actorName + ' hit a ' + newStreak + '-day streak',
          milestoneKind: 'streak',
          streakDays: newStreak,
          targetType: 'profile',
          targetId: uid,
          createdAt: ts,
          visibility: 'public'
        });
      }
      /* daily XP goal crossed by this award (once, on the crossing) */
      if (baseXp < xpGoal && newXp >= xpGoal) {
        feed.add({
          type: 'xp_milestone',
          actorUid: uid,
          actorName: actorName,
          actorAvatar: actorAvatar,
          text: actorName + ' hit the daily XP goal',
          milestoneKind: 'xp',
          xpGoal: xpGoal,
          targetType: 'profile',
          targetId: uid,
          createdAt: ts,
          visibility: 'public'
        });
      }
      /* badge unlocks */
      if (newlyUnlocked.length > 0) {
        feed.add({
          type: 'xp_milestone',
          actorUid: uid,
          actorName: actorName,
          actorAvatar: actorAvatar,
          text: actorName + ' unlocked ' + newlyUnlocked.length + ' new badge' + (newlyUnlocked.length > 1 ? 's' : ''),
          milestoneKind: 'badge',
          badgeIds: newlyUnlocked.slice(),
          badgeNames: badgeNamesFor(newlyUnlocked),
          badgeColor: badgeColorFor(newlyUnlocked),
          targetType: 'profile',
          targetId: uid,
          createdAt: ts,
          visibility: 'public'
        });
      }
    } catch (e) {}

    return {
      xpEarned: toNum(xp, 0),
      xpToday:  newXp,
      xpGoal,
      streak:   newStreak,
      newlyUnlockedBadges: newlyUnlocked
    };
  }

  window.RewardEngine = { award };
})();