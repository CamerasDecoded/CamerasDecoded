// operator-dashboard.js — Cameras Decoded
(function () {
  'use strict';
  console.log('[Dashboard] dashboard JS loaded');
  // Keep the branded boot veil up until first render lands.
  if (window.CDLoading) window.CDLoading.hold();
  const releaseVeil = () => { if (window.CDLoading) window.CDLoading.done(); };
  const stage = (msg) => {
    const el = document.getElementById('loadingStage');
    if (el) el.textContent = msg;
    console.log('[Dashboard]', msg);
  };

  const $ = (id) => document.getElementById(id);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  // Animated count-up for gauge numbers (mirrors the animated circular progress bar feel).
  function animateCount(el, from, to, dur = 900) {
    if (!el) return;
    const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce || from === to) { el.textContent = to; return; }
    const start = performance.now();
    const frame = (now) => {
      const t = Math.min(1, (now - start) / dur);
      const eased = 1 - Math.pow(1 - t, 3);
      el.textContent = Math.round(from + (to - from) * eased);
      if (t < 1) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }

  const vm = {
    user: { uid:'', name:'Operator', email:'', role:'Operator', tier:'free', avatar:'O' },
    stats: { streak:0, xpToday:0, xpGoal:100, lifetimeXP:0, rank:'—' },
    journey: { title:'', nodes:[], completed:[], next:null, completedCount:0, total:0, pct:0 },
    activity: [],
    counts: { protocols:0, snapshots:0, posts:0 },
    notifications: [],
    raw: {}
  };

  function waitForFirebase(maxWaitMs = 8000) {
    return new Promise((resolve) => {
      const start = Date.now();
      const check = () => {
        if (window.auth && window.db) return resolve(true);
        if (Date.now() - start > maxWaitMs) return resolve(false);
        setTimeout(check, 150);
      };
      check();
    });
  }

  const pick = (obj, keys, fallback) => {
    for (const k of keys) if (obj && obj[k] !== undefined && obj[k] !== null) return obj[k];
    return fallback;
  };
  const toNum = (v, fb=0) => typeof v === 'number' && isFinite(v) ? v : (parseInt(v,10) || fb);

  // ---- Recent-signals activity helpers ----
  // Entries carry a real epoch-ms timestamp (never a display string) so the
  // feed can show relative times. Legacy entries written with a hardcoded
  // `time: 'Just now'` string have no `at` and render with no time label.
  const activityAt = (a) => {
    const t = a && a.at;
    if (typeof t === 'number' && isFinite(t)) return t;
    if (t && typeof t.toMillis === 'function') return t.toMillis();
    return 0;
  };
  // Relative time for the activity feed: just now → 12m ago → 3h ago →
  // Yesterday → 5d ago → Mar 4. Returns '' for entries with no timestamp.
  function formatActivityTime(at) {
    if (!at) return '';
    let diff = Date.now() - at;
    if (diff < 0) diff = 0;
    const m = Math.floor(diff / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return m + 'm ago';
    const h = Math.floor(m / 60);
    if (h < 24) return h + 'h ago';
    const d = Math.floor(h / 24);
    if (d < 2) return 'Yesterday';
    if (d < 7) return d + 'd ago';
    return new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  }
  // Append a new entry and keep only the newest 12. Real timestamps make every
  // entry unique, which also fixes arrayUnion silently deduping repeats.
  function pushRecentActivity(existing, label, xp) {
    const list = Array.isArray(existing) ? existing.slice() : [];
    list.push({ label: label, at: Date.now(), xp: xp });
    list.sort((a, b) => activityAt(b) - activityAt(a));
    return list.slice(0, 12);
  }

  // ---- Local-day helpers: "today" is the user's calendar day, not UTC.
  // xpToday is day-bound. The single authority is xpTodayDate (a local
  // YYYY-MM-DD stamped by every xpToday writer). Legacy UTC-stamped day keys
  // can't be trusted: after 7pm CT a UTC date equals the *next* local day.
  const cdTodayKey = (d) => {
    d = d || new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  };
  const cdDayFresh = (u) => !!u && u.xpTodayDate === cdTodayKey();
  // Streak advance shared by the drill + lesson preview writes. Same day
  // authority as reward-engine: activity today keeps the count, yesterday
  // continues the chain, anything older restarts at 1. Reads the pre-write
  // doc — callers spread the result into their update only when it exists.
  const advanceStreak = (u) => {
    const tk = cdTodayKey();
    const yd = new Date(); yd.setDate(yd.getDate() - 1);
    const yk = cdTodayKey(yd);
    const lastSeen = pick(u, ['lastActivityDate', 'lastActiveDate', 'lastStreakDate', 'lastXpDate'], null);
    const cur = toNum(pick(u, ['dailyChallengeStreak', 'streakDays', 'streak'], 0), 0);
    const trioNext = lastSeen === tk ? (cur || 1) : lastSeen === yk ? cur + 1 : 1;
    const ds = (u && u.dailyStreak && typeof u.dailyStreak === 'object') ? u.dailyStreak : {};
    const dailyNext = ds.last === tk ? (toNum(ds.count, 0) || 1) : ds.last === yk ? toNum(ds.count, 0) + 1 : 1;
    return Math.max(trioNext, dailyNext);
  };
  let dayRolloverFired = false;

  // ---- Shared header bell: announcements are owned by header.js now.
  // The dashboard only feeds its personal notifications into the shared bell.
  function pushNotificationsToHeader() {
    const u = vm.raw || {};
    const unread = toNum(pick(u, ['unreadNotifications','unreadNotices'], 0));
    const payload = { items: vm.notifications, unread };
    if (window.Header && typeof window.Header.setNotifications === 'function') {
      window.Header.setNotifications(payload.items, payload.unread);
    } else {
      // Header loads after this script; it picks the payload up on init.
      window.__CDPendingNotifs = payload;
    }
  }

  async function hydrateUser(uid) {
    const snap = await window.db.collection('users').doc(uid).get();
    if (!snap.exists) throw new Error('User doc not found');
    const u = snap.data();

    // Day rollover on READ: the reset must not wait for the next XP award,
    // or yesterday's total lingers in the goal ring past midnight.
    // NOTE: this write resets ONLY the daily XP counters. It must NEVER
    // touch lastActivityDate/lastActiveDate/lastStreakDate/lastXpDate —
    // stamping "today" on a mere page open fabricates activity, which
    // freezes the streak (real activity later that day reads as "already
    // counted today" and never advances the count).
    const rolledDay = !cdDayFresh(u);
    if (rolledDay && !dayRolloverFired) {
      dayRolloverFired = true;
      const tk = cdTodayKey();
      window.db.collection('users').doc(uid).set({
        xpToday: 0, dailyXp: 0, xpTodayDate: tk
      }, { merge: true }).catch(e => console.warn('[Dashboard] day rollover failed', e));
    }

    const display = pick(u, ['displayName','name','username'], 'Operator');
    const role = pick(u, ['role','roleName','accountRole','userRole'], 'Operator');
    const rawTier = pick(u, ['tier','plan','planName','planTier','subscriptionTier','membershipTier','membershipLevel'], 'free');
    const sub = u.subscription || {};
    const tier = String(pick(sub, ['tier','plan','name'], rawTier) || 'free').toLowerCase();
    const isPro = tier.includes('pro') || tier.includes('premium') || tier.includes('paid');

    vm.user = {
      uid, name: display,
      email: pick(u, ['email'], ''),
      role,
      tier: isPro ? 'pro' : 'free',
      avatar: String(display).trim().charAt(0).toUpperCase() || 'O'
    };

    // Today's XP for the goal ring: prefer the xpByDay ledger. It is
    // increment-only (every XP writer stamps it), so each banked XP counts
    // exactly once — immune to the absolute-set day-boundary races that can
    // wipe or strand the xpToday counter. Falls back to xpToday/dailyXp for
    // docs whose ledger predates the writers' stamps.
    const ringDayKey = cdTodayKey();
    const ledgerToday = (u && u.xpByDay && typeof u.xpByDay[ringDayKey] === 'number')
      ? u.xpByDay[ringDayKey] : null;

    // Gap-aware streak: if last activity was more than 1 day ago, the streak
    // is already dead — display 0, not the stale stored value. This prevents
    // the misleading "Streak at risk. One drill saves it." when there's a
    // multi-day gap (the drill would just reset to 1, not "save" anything).
    const tk = cdTodayKey();
    const ydGap = new Date(); ydGap.setDate(ydGap.getDate() - 1);
    const ykGap = cdTodayKey(ydGap);
    const lastSeenGap = pick(u, ['lastActivityDate', 'lastActiveDate', 'lastStreakDate', 'lastXpDate'], null);
    const storedStreak = toNum(pick(u, ['dailyChallengeStreak','streakDays','streak'], 0), 0);
    const effectiveStreak = (lastSeenGap === tk || lastSeenGap === ykGap) ? storedStreak : 0;

    vm.stats = {
      streak: effectiveStreak,
      xpToday: ledgerToday !== null ? ledgerToday : (rolledDay ? 0 : toNum(pick(u, ['xpToday','dailyXp'], 0))),
      xpGoal: toNum(pick(u, ['xpGoal','dailyXpGoal'], 100), 100),
      lifetimeXP: toNum(u.totalPoints, 0),
      rank: pick(u, ['rank','operatorRank','level'], '—')
    };

    // Milestone backfill once per load: restores XP/progress-threshold
    // badges erased by the old reward-engine badge wipe (once-only).
    if (!window.__cdMilestoneBackfillDone && window.CDGear && typeof window.CDGear.checkMilestones === 'function') {
      window.__cdMilestoneBackfillDone = true;
      try { window.CDGear.checkMilestones(window.db, uid, u); } catch (e) {}
    }

    vm.counts = {
      protocols: (u.savedProtocols || []).length,
      snapshots: (u.savedCards || u.savedSnapshots || []).length,
      posts: (u.savedCommunityPosts || []).length
    };

    vm.activity = Array.isArray(u.recentActivity)
      ? u.recentActivity.slice()
          .sort((a, b) => activityAt(b) - activityAt(a))
          .slice(0, 4)
          .map(a => ({
            text: pick(a, ['label','text','title'], 'Activity'),
            time: formatActivityTime(activityAt(a)),
            xp: a.xp || null
          }))
      : [];

    vm.notifications = Array.isArray(u.notifications) ? u.notifications.slice(0,6) : [];
    vm.raw = u;
    return vm;
  }

  async function loadJourney(uid) {
    // Wired to the Field Manual: chapters from guideContent/curriculum,
    // completion from guideProgress/{uid}/chapters.
    let chapters = [];
    try {
      const snap = await window.db.collection('guideContent').doc('curriculum').get();
      if (snap && snap.exists) {
        const data = snap.data() || {};
        let parsed = null;
        if (typeof data.json === 'string') {
          try { parsed = JSON.parse(data.json); } catch (e) { parsed = null; }
        } else if (data.chapters && data.chapters.length) {
          parsed = { chapters: data.chapters };
        }
        if (parsed && parsed.chapters) chapters = parsed.chapters;
      }
    } catch (e) { chapters = []; }

    // Completion truth lives in the guideProgress/{uid} doc: completedLessons[].
    // (The legacy chapters subcollection belongs to the retired guide pages
    // and is never written by the current Field Manual player.)
    let completedLessons = [];
    try {
      const pDoc = await window.db.collection('guideProgress').doc(uid).get();
      if (pDoc && pDoc.exists) {
        const pd = pDoc.data() || {};
        if (Array.isArray(pd.completedLessons)) completedLessons = pd.completedLessons;
      }
    } catch (e) { completedLessons = []; }
    const completedIds = chapters
      .filter((c) => Array.isArray(c.lessons) && c.lessons.length &&
        c.lessons.every((l) => completedLessons.includes(l.id)))
      .map((c) => c.id);
    vm.fmRaw = { chapters, completedLessons };

    const nodes = chapters.map((c, i) => ({
      id: c.id || ('ch' + String(i + 1).padStart(2, '0')),
      title: c.title || c.name || ('Chapter ' + (i + 1)),
      name: c.title || c.name || ('Chapter ' + (i + 1)),
      description: c.description || c.subtitle || '',
      lessonsTotal: Array.isArray(c.lessons) ? c.lessons.length : 0,
    }));

    const completed = nodes.filter((n) => completedIds.includes(n.id)).map((n) => n.id);

    vm.journey = {
      title: 'Field Manual',
      level: 'field-manual',
      nodes,
      next: nodes.find((n) => !completed.includes(n.id)) || null,
      completed,
      completedCount: completed.length,
      total: nodes.length,
      pct: nodes.length ? (completed.length / nodes.length) * 100 : 0
    };
    return vm.journey;
  }

  function renderIdentity() {
    // Greeting + tier badge are owned by the shared header (header.js) now.
    const { name, avatar, role, tier } = vm.user;
    const set = (id, v) => { const el = $(id); if (el) el.textContent = v; };
    set('sidebarName', name);
    set('sidebarAvatar', avatar);
    set('sidebarPlan', tier === 'pro' ? 'Pro tier' : 'Free tier');
    const roleEl = $('sidebarRole'); if (roleEl) roleEl.textContent = role;
  }

  let ringArmed = false;
  let ringObserver = null;
  let userScrolled = false;

  function paintRing(ring, pct, target) {
    if (ring) ring.style.setProperty('--p', pct);
    const bar = $('goalBarFill');
    if (bar) bar.style.width = (parseFloat(pct) * 100) + '%';
    const rv = $('ringValue');
    if (rv) {
      const from = parseFloat(rv.dataset.v || '0');
      rv.dataset.v = target;
      animateCount(rv, from, target);
    }
  }

  function playRingReveal(ring) {
    if (!ring || ring.dataset.revealed === '1') return;
    ring.dataset.revealed = '1';
    if (ringObserver) { ringObserver.disconnect(); ringObserver = null; }
    window.removeEventListener('scroll', markScrolled);
    paintRing(ring, ring.dataset.target || '0', parseFloat(ring.dataset.vtarget || '0'));
    setGoalCrushed(ring.dataset.crushed === '1');
  }

  // Goal crushed celebration: fullscreen sting once per crushed day, then the
  // panel rests on the full ring with the crushed copy + streak CTA. The ring
  // itself is never hidden anymore (the old in-ring video swap is gone).
  let crushStingSeq = 0;
  /* "Once per crushed day" must survive full page reloads, so it lives in
     localStorage (a JS flag resets on every dashboard open and the sting
     replayed each visit). Keyed by local date; a new day gets a fresh key. */
  function crushStingKey() {
    const d = new Date();
    return 'cd_crush_sting_' + d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
  }
  function crushStingDone() {
    try { return localStorage.getItem(crushStingKey()) === '1'; } catch (e) { return false; }
  }
  function markCrushStingDone() {
    try { localStorage.setItem(crushStingKey(), '1'); } catch (e) { /* private mode */ }
  }
  function whenVeilGone(fn) {
    /* Cold open shows a tap-to-enter boot veil; never cover its tap target. */
    if (!document.getElementById('cdBootVeil')) { fn(); return; }
    const mo = new MutationObserver(() => {
      if (!document.getElementById('cdBootVeil')) { mo.disconnect(); fn(); }
    });
    mo.observe(document.body, { childList: true });
    setTimeout(() => { mo.disconnect(); if (!document.getElementById('cdBootVeil')) fn(); }, 30000);
  }
  function playCrushSting() {
    const mySeq = ++crushStingSeq;
    const sting = $('crushSting'), vid = $('crushStingVideo');
    if (!sting || !vid) return;
    let done = false;
    const finish = () => {
      if (done) return; done = true;
      sting.classList.add('leaving');
      setTimeout(() => {
        if (mySeq !== crushStingSeq) return;
        sting.classList.remove('on', 'leaving');
        sting.hidden = true;
      }, 450);
    };
    vid.innerHTML = '';
    const srcEl = document.createElement('source');
    srcEl.src = '/media/mission-complete-success.mp4';
    srcEl.type = 'video/mp4';
    srcEl.addEventListener('error', finish);
    vid.appendChild(srcEl);
    vid.onended = finish;
    sting.onclick = finish;
    sting.hidden = false;
    requestAnimationFrame(() => sting.classList.add('on'));
    setTimeout(() => { if (mySeq === crushStingSeq) finish(); }, 5000);
    try { vid.load(); const p = vid.play(); if (p && p.catch) p.catch(finish); }
    catch (e) { finish(); }
  }
  function setGoalCrushed(on) {
    const panel = $('goalPanel');
    const note = $('goalNote');
    if (!note) return;
    if (panel) panel.classList.toggle('goal-crushed', !!on);
    const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (on) {
      if (!reduce && !crushStingDone()) {
        markCrushStingDone();
        whenVeilGone(playCrushSting);
      }
      if (note.dataset.crushed !== '1') {
        note.dataset.crushed = '1';
        note.innerHTML = '<b>Goal crushed.</b> Take the streak into tomorrow. ' +
          '<button class="btn btn-secondary cd-nudge-btn" id="crushCta" type="button">Keep the streak alive</button>';
        const cta = $('crushCta');
        if (cta) cta.addEventListener('click', () => openModal('drill'));
      }
    } else {
      note.dataset.crushed = '';
      note.innerHTML = '<b id="xpRemaining"></b> to finish today';
    }
  }

  function checkRingVisibility(ring) {
    const r = ring.getBoundingClientRect();
    const vh = window.innerHeight || document.documentElement.clientHeight;
    const visible = Math.min(r.bottom, vh) - Math.max(r.top, 0);
    if (visible >= r.height * 0.35) playRingReveal(ring);
  }

  function markScrolled() {
    userScrolled = true;
    const ring = $('xpRing');
    if (ring && ring.dataset.revealed !== '1') checkRingVisibility(ring);
  }

  // First scroll reveal: hold the gauge at 0 until the user scrolls the ring
  // into view, then play the arc + count-up exactly once. The observer's
  // initial page-load report doesn't count — only a real scroll does.
  // Later stat updates paint live.
  function armRingReveal(ring) {
    if (!ring || ring.dataset.revealed === '1' || ringArmed) return;
    ringArmed = true;
    window.addEventListener('scroll', markScrolled, { passive: true });
    if ('IntersectionObserver' in window) {
      ringObserver = new IntersectionObserver((entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        if (!userScrolled) return;
        playRingReveal(ring);
      }, { threshold: 0.35 });
      ringObserver.observe(ring);
    }
    // Fallback: never leave the ring stuck at 0. If it's sitting in view and
    // the user never scrolls, reveal it once the page settles.
    setTimeout(() => {
      const el = $('xpRing');
      if (el && el.dataset.revealed !== '1') checkRingVisibility(el);
    }, 3000);
  }

  // Streak nudge: warn when the streak is at risk (streak alive, no XP today),
  // or invite a first drill when there's no streak yet. Idempotent.
  function setStreakNudge(streak, xpToday) {
    const card = $('streakCard');
    const nudge = $('streakNudge');
    if (!nudge) return;
    const state = streak > 0 && xpToday <= 0 ? 'risk' : (streak === 0 && xpToday <= 0 ? 'fresh' : 'ok');
    if (card) card.classList.toggle('streak-risk', state === 'risk');
    if (nudge.dataset.nudge === state) return;
    nudge.dataset.nudge = state;
    if (state === 'ok') { nudge.hidden = true; return; }
    const text = $('streakNudgeText');
    const label = $('streakNudgeCtaLabel');
    if (state === 'risk') {
      if (text) text.innerHTML = '<b>Streak at risk.</b> One drill saves it.';
      if (label) label.textContent = 'Save my streak';
    } else {
      if (text) text.innerHTML = '<b>No streak yet.</b> One drill starts it.';
      if (label) label.textContent = 'Start my streak';
    }
    nudge.hidden = false;
  }

  // 7-day XP sparkline on the Today's-XP stat.
  // Sources: users/{uid}.xpByDay ledger (drill/lesson/challenge/arcade XP,
  // written alongside xpToday) plus game_sessions for sessions whose XP was
  // NOT banked to the ledger (bankedDaily flag, set at create time).
  // Banked sessions are skipped here to avoid double-counting; the merge
  // stays a sum because the two sources are disjoint per session.
  let sparkReq = 0;
  function drawSpark(el, values) {
    const w = 70, h = 24, p = 3;
    const max = Math.max(...values, 1);
    const pts = values.map((v, i) => {
      const x = p + (i * (w - 2 * p)) / (values.length - 1);
      const y = h - p - (v / max) * (h - 2 * p - 3);
      return [x.toFixed(1), y.toFixed(1)];
    });
    const line = pts.map(pt => pt.join(',')).join(' ');
    const area = `${p},${h - p} ${line} ${w - p},${h - p}`;
    const dots = pts.map((pt, i) => {
      const last = i === pts.length - 1;
      return `<circle cx="${pt[0]}" cy="${pt[1]}" r="${last ? 2 : 1.1}" fill="${last ? '#8deb00' : 'rgba(141,235,0,.4)'}"/>`;
    }).join('');
    el.innerHTML = `<polygon points="${area}" fill="rgba(141,235,0,.10)"/>`
      + `<polyline points="${line}" fill="none" stroke="#8deb00" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>`
      + dots;
    el.setAttribute('aria-label', 'XP over the last 7 days: ' + values.join(', '));
    // Scroll-reveal draw-in: arm the dash animation unless already revealed
    // or motion is reduced.
    const pl = el.querySelector('polyline');
    if (pl && !statsRevealed && !reduceMotion()) {
      try {
        const len = pl.getTotalLength();
        pl.style.strokeDasharray = String(len);
        pl.style.strokeDashoffset = String(len);
        pl.dataset.armed = '1';
      } catch (e) { /* older SVG: show the line as-is */ }
    }
  }
  async function loadXpSparkline() {
    const uid = vm.user && vm.user.uid;
    const el = $('xpSpark');
    if (!uid || !el || !window.db) return;
    const my = ++sparkReq;
    const days = [];
    for (let i = 6; i >= 0; i--) { const d = new Date(); d.setDate(d.getDate() - i); days.push(cdTodayKey(d)); }
    const perDay = {};
    days.forEach(k => { perDay[k] = 0; });
    const ledger = (vm.raw && vm.raw.xpByDay) || {};
    days.forEach(k => { if (typeof ledger[k] === 'number') perDay[k] += ledger[k]; });
    // Cache the raw sessions for the stat modals (streak calendar + XP breakdown).
    const sessions = [];
    try {
      const qs = await window.db.collection('game_sessions').where('uid', '==', uid).limit(200).get();
      qs.forEach(doc => {
        const s = doc.data() || {};
        const t = s.createdAt && s.createdAt.toDate ? s.createdAt.toDate() : null;
        if (!t || typeof s.xp !== 'number') return;
        const k = cdTodayKey(t);
        if (!s.bankedDaily && k in perDay) perDay[k] += s.xp;
        sessions.push({ key: k, xp: s.xp, game: s.game || s.slotId || 'game', score: s.score, ts: t, bankedDaily: !!s.bankedDaily });
      });
    } catch (err) { /* offline/denied: sparkline falls back to the ledger */ }
    vm.gameSessions = sessions;
    if (my !== sparkReq) return;
    const values = days.map(k => perDay[k]);
    const sig = values.join(',');
    if (el.dataset.sig === sig) return;
    el.dataset.sig = sig;
    drawSpark(el, values);
  }

  // --- Stat-card mini graphics: streak dots, rank bars, scroll reveal ---
  // All three animate on scroll reveal (not on load), following the xpRing
  // pattern: a `revealed` class on .stats-strip drives the CSS transitions.
  let statsRevealed = false, statsScrolled = false, statsArmed = false, statsObserver = null;
  const reduceMotion = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function playStatsReveal() {
    if (statsRevealed) return;
    statsRevealed = true;
    const strip = document.querySelector('.stats-strip');
    if (strip) strip.classList.add('revealed');
    if (statsObserver) { statsObserver.disconnect(); statsObserver = null; }
    window.removeEventListener('scroll', markStatsScrolled);
    // Finish the sparkline draw if it was armed pre-reveal.
    const spark = $('xpSpark');
    const pl = spark && spark.querySelector('polyline');
    if (pl && pl.dataset.armed) { pl.style.strokeDashoffset = '0'; delete pl.dataset.armed; }
  }
  function markStatsScrolled() { statsScrolled = true; }
  function armStatsReveal() {
    if (statsArmed) return;
    statsArmed = true;
    if (reduceMotion()) { playStatsReveal(); return; }
    window.addEventListener('scroll', markStatsScrolled, { passive: true });
    const strip = document.querySelector('.stats-strip');
    if (strip && 'IntersectionObserver' in window) {
      statsObserver = new IntersectionObserver((entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        if (!statsScrolled) return;
        playStatsReveal();
      }, { threshold: 0.3 });
      statsObserver.observe(strip);
    }
    // Fallback: never leave the graphics stuck pre-reveal if the strip sits
    // in view and the user never scrolls.
    setTimeout(() => { if (!statsRevealed) playStatsReveal(); }, 3000);
  }

  // Streak week-dots: last 7 days from the xpByDay ledger (UTC date keys,
  // matching the existing ledger writes). A day with XP > 0 counts as active.
  function renderStreakDots() {
    const el = $('streakDots');
    if (!el) return;
    const ledger = (vm.raw && vm.raw.xpByDay) || {};
    let html = '';
    for (let i = 6; i >= 0; i--) {
      const d = new Date(); d.setDate(d.getDate() - i);
      const k = cdTodayKey(d);
      const active = typeof ledger[k] === 'number' && ledger[k] > 0;
      const idx = 6 - i;
      html += `<span class="dot${active ? ' on' : ''}${idx === 6 ? ' today' : ''}" style="--i:${idx}"></span>`;
    }
    el.innerHTML = html;
  }

  // ISO week key, mirroring play.html / leaderboard.html.
  function lbWeekKey(d) {
    d = d || new Date();
    const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
    const day = (t.getUTCDay() + 6) % 7;
    t.setUTCDate(t.getUTCDate() - day + 3);
    const first = new Date(Date.UTC(t.getUTCFullYear(), 0, 4));
    const week = 1 + Math.round(((t - first) / 864e5 - 3 + ((first.getUTCDay() + 6) % 7)) / 7);
    return t.getUTCFullYear() + '-W' + ('0' + week).slice(-2);
  }

  // Rank window: 5 bars centered on the user from this week's leaderboard.
  // One small ordered query (<=50 reads). If the board ever needs to scale
  // past this, a daily rank job writing back to the user doc replaces the
  // query — the card won't know the difference.
  let rankReq = 0;
  async function loadRankWindow() {
    const uid = vm.user && vm.user.uid;
    const el = $('rankBars');
    if (!uid || !el || !window.db) return;
    const my = ++rankReq;
    const wk = lbWeekKey();
    const setRank = (v) => { const n = $('statRank'); if (n) n.textContent = v; };
    const paint = (bars) => {
      if (my !== rankReq) return;
      el.innerHTML = bars.map((b, i) =>
        `<span class="bar${b.you ? ' you' : ''}${b.ghost ? ' ghost' : ''}" style="--i:${i};${b.h ? `height:${b.h}%;` : ''}"></span>`
      ).join('');
    };
    try {
      const snap = await window.db.collection('leaderboard').orderBy('weeks.' + wk, 'desc').limit(50).get();
      const rows = [];
      snap.forEach((doc) => {
        const dd = doc.data() || {};
        const wxp = dd.weeks && typeof dd.weeks[wk] === 'number' ? dd.weeks[wk] : 0;
        if (wxp > 0) rows.push({ id: doc.id, xp: wxp, name: dd.displayName || 'Decoder' });
      });
      // Cache for the rank preview modal.
      vm.lbRows = rows;
      vm.lbWeek = wk;
      const at = rows.findIndex((r) => r.id === uid);
      vm.lbUserIdx = at;
      if (at < 0) {
        // Unranked this week: quiet ghost bars, keep the existing rank label.
        paint([{ ghost: 1 }, { ghost: 1 }, { ghost: 1 }, { ghost: 1 }, { ghost: 1 }]);
        return;
      }
      setRank('#' + (at + 1));
      const start = Math.max(0, Math.min(at - 2, rows.length - 5));
      const win = rows.slice(start, start + 5);
      const max = Math.max(...win.map((r) => r.xp), 1);
      paint(win.map((r) => ({
        you: r.id === uid,
        h: Math.max(14, Math.round((r.xp / max) * 100))
      })));
    } catch (err) {
      // Best-effort: leave the card as-is when the board is unreachable.
    }
  }

  /* Duels stat (stage 2): W-L from duelRecords + a "Your move" flag when a
     live duel needs this operator — a pending challenge they received, or a
     submitting duel where their shot isn't in yet. Best-effort: a failed
     read leaves the em-dash placeholder; the tile still links. */
  async function loadDuelsStat() {
    const uid = vm.user && vm.user.uid;
    const node = $('statDuels');
    if (!uid || !node || !window.db) return;
    try {
      const db = window.db;
      const recSnap = await db.collection('duelRecords').doc(uid).get();
      const rec = recSnap.exists ? (recSnap.data() || {}) : {};
      const wins = Number(rec.wins) || 0;
      const losses = Number(rec.losses) || 0;
      let action = false;
      const now = Date.now();
      const ms = (ts) => (ts && ts.toMillis ? ts.toMillis() : (ts && ts.seconds ? ts.seconds * 1000 : 0));
      const [asOpp, asChal] = await Promise.all([
        db.collection('duels').where('opponentUid', '==', uid).limit(10).get(),
        db.collection('duels').where('challengerUid', '==', uid).limit(10).get(),
      ]);
      const entryChecks = [];
      const consider = (doc) => {
        const d = doc.data() || {};
        if (!d || d.state) return; // settled — nothing needed
        if (!d.acceptedAt) {
          if (!d.declinedAt && d.opponentUid === uid && now < ms(d.acceptBy)) action = true;
          return;
        }
        if (d.voteBy) return; // voting — nothing the duelists can do
        if (now >= ms(d.submitBy)) return; // window passed — the closer settles it
        entryChecks.push(doc.id);
      };
      asOpp.forEach(consider);
      asChal.forEach(consider);
      // A submitting duel needs me only when my shot isn't in yet.
      for (const duelId of entryChecks) {
        if (action) break;
        const snap = await db.collection('duels').doc(duelId).collection('entries').doc(uid).get().catch(() => null);
        if (!snap || !snap.exists) action = true;
      }
      node.textContent = wins + '\u2013' + losses + (action ? ' \u00B7 Your move' : '');
    } catch (e) { /* best-effort: leave the placeholder */ }
  }

  function renderStats() {
    const { streak, xpToday, xpGoal, lifetimeXP, rank } = vm.stats;
    const set = (id, v) => { const el = $(id); if (el) el.textContent = v; };
    set('statStreak', streak + (streak === 1 ? ' day' : ' days'));
    set('statLifetimeXp', (lifetimeXP || 0).toLocaleString());
    set('statXpToday', `${xpToday} / ${xpGoal}`);
    set('statRank', rank || '—');

    const pct = xpGoal > 0 ? Math.min(100, (xpToday / xpGoal) * 100) : 0;
    const ring = $('xpRing');
    const target = Math.min(xpToday, xpGoal);
    const crushed = xpGoal > 0 && xpToday >= xpGoal;
    // Compact goal bar: paint immediately (no scroll-reveal gate)
    paintRing(null, pct / 100, target);
    setGoalCrushed(crushed);
    if (ring) {
      ring.setAttribute('aria-label', crushed
        ? `Daily goal crushed: ${xpToday} of ${xpGoal} experience points`
        : `${xpToday} of ${xpGoal} daily experience points earned`);
      if (ring.dataset.revealed === '1') {
        paintRing(ring, pct, target);
      } else {
        ring.dataset.target = pct;
        ring.dataset.vtarget = target;
        ring.dataset.crushed = crushed ? '1' : '';
        armRingReveal(ring);
      }
    }
    set('ringGoal', `of ${xpGoal} XP`);
    const big = $('todayXpBig');
    if (big) {
      if (!big.dataset.counted) { big.dataset.counted = '1'; animateCount(big, 0, xpToday, 900); }
      else big.textContent = xpToday;
    }
    set('todayXpGoal', xpGoal);
    const barFill = $('todayBarFill');
    if (barFill) barFill.style.width = pct + '%';
    set('xpRemaining', `${Math.max(xpGoal - xpToday, 0)} XP`);
    setStreakNudge(streak, xpToday);
  }

  // Split #heroLessonDesc into per-line spans so the shimmer sweeps
  // left-to-right across one line at a time (staggered via animation-delay).
  function splitHeroDescLines(){
    const el = $('heroLessonDesc');
    if(!el) return false;
    const text = el.textContent;
    if(el.dataset.splitFor === text && el.querySelector('.hero-shimmer-line')) return true;
    el.innerHTML = '';
    text.split(/(\s+)/).forEach(part => {
      if(!part) return;
      if(/^\s+$/.test(part)){ el.appendChild(document.createTextNode(' ')); }
      else {
        const s = document.createElement('span');
        s.textContent = part;
        el.appendChild(s);
      }
    });
    const words = Array.from(el.children).filter(n => n.tagName === 'SPAN');
    if(!words.length || !words[0].offsetParent){
      el.textContent = text; // not laid out yet; leave plain, retry later
      return false;
    }
    el.dataset.splitFor = text;
    const lines = [];
    let cur = [], top = null;
    words.forEach(w => {
      const t = w.offsetTop;
      if(top === null || Math.abs(t - top) < 4){ cur.push(w); if(top === null) top = t; }
      else { lines.push(cur); cur = [w]; top = t; }
    });
    if(cur.length) lines.push(cur);
    lines.forEach((line, i) => {
      const wrap = document.createElement('span');
      wrap.className = 'hero-shimmer-line';
      wrap.style.animationDelay = (i * 1.125) + 's';
      const first = line[0];
      const last = line[line.length - 1];
      first.parentNode.insertBefore(wrap, first);
      let node = first;
      while(node){
        const next = node.nextSibling;
        wrap.appendChild(node);
        if(node === last) break;
        node = next;
      }
    });
    return true;
  }
  let heroSplitRsz = null;
  window.addEventListener('resize', () => {
    clearTimeout(heroSplitRsz);
    heroSplitRsz = setTimeout(() => {
      const el = $('heroLessonDesc');
      if(el) delete el.dataset.splitFor;
      splitHeroDescLines();
    }, 250);
  });

  // Hero auto-slide: crossfade through photographer slides every 6s.
  // Pauses under reduced motion and when the tab is hidden.
  function initHeroSlides(){
    const wrap = $('heroSlides');
    if(!wrap) return;
    const slides = Array.from(wrap.querySelectorAll('.hero-slide'));
    if(!slides.length) return;
    const dotsWrap = $('heroDots');
    if(dotsWrap){
      slides.forEach((_, i) => {
        const d = document.createElement('i');
        if(i === 0) d.classList.add('on');
        dotsWrap.appendChild(d);
      });
    }
    const dots = dotsWrap ? Array.from(dotsWrap.children) : [];
    const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if(reduce || slides.length < 2) return;
    let idx = 0, timer = null;
    function go(n){
      slides[idx].classList.remove('is-active');
      if(dots[idx]) dots[idx].classList.remove('on');
      idx = (n + slides.length) % slides.length;
      slides[idx].classList.add('is-active');
      if(dots[idx]) dots[idx].classList.add('on');
    }
    function start(){
      stop();
      timer = setInterval(() => { if(!document.hidden) go(idx + 1); }, 6000);
    }
    function stop(){ if(timer){ clearInterval(timer); timer = null; } }
    document.addEventListener('visibilitychange', () => { if(document.hidden) stop(); else start(); });
    start();
  }
  if(document.readyState === 'loading'){
    document.addEventListener('DOMContentLoaded', initHeroSlides);
  } else {
    initHeroSlides();
  }

  // Keep the line split fresh independently of renderLearning: the shimmer
  // must work even when the journey data is missing or the card is static.
  let heroSplitTries = 0;
  function ensureHeroSplit(){
    if(!$('heroLessonDesc')) return;
    if(splitHeroDescLines()){ heroSplitTries = 0; return; }
    if(heroSplitTries++ < 40) setTimeout(ensureHeroSplit, 500); // card hidden until auth; retry ~20s
  }
  if(document.readyState === 'loading'){
    document.addEventListener('DOMContentLoaded', ensureHeroSplit);
  } else {
    ensureHeroSplit();
  }
  const heroDescWatch = $('heroLessonDesc');
  if(heroDescWatch && window.MutationObserver){
    let heroLastSeen = heroDescWatch.textContent;
    new MutationObserver(() => {
      const t = heroDescWatch.textContent;
      if(t !== heroLastSeen){
        heroLastSeen = t;
        delete heroDescWatch.dataset.splitFor;
        ensureHeroSplit();
      }
    }).observe(heroDescWatch, {characterData:true, childList:true, subtree:true});
  }

  function renderLearning() {
    /* Revamp: the hero is tonight's Arena state (loadRevampHero);
       learning progress lives in the Learn resume row. */
    updateLearnResume();
  }

  /* ---- Today stack (Learn audit, 2026-10-14): one path across systems ---- */
  async function loadToday(uid) {
    const rows = [];
    try {
      const fm = vm.fmRaw;
      if (fm && fm.chapters && fm.chapters.length) {
        let nextLesson = null, nextChapter = null, nextIdx = -1, nextPos = -1;
        fm.chapters.forEach((c, ci) => {
          if (nextLesson) return;
          (c.lessons || []).forEach((l, li) => {
            if (!nextLesson && !fm.completedLessons.includes(l.id)) { nextLesson = l; nextChapter = c; nextIdx = ci; nextPos = li; }
          });
        });
        if (nextLesson) {
          const pro = nextIdx >= 3 && vm.user.tier !== 'pro';
          const total = (nextChapter.lessons || []).length;
          rows.push({ kind: 'lesson', kicker: 'Field Manual · Chapter ' + (nextIdx + 1), title: nextLesson.title,
            sub: (pro ? 'Pro chapter · ' : '') + (nextChapter.title || '') + ' · Lesson ' + (nextPos + 1) + ' of ' + total,
            href: '/field-manual.html?lesson=' + nextLesson.id, xp: 20, cta: 'Continue',
            art: '/images/fm-chapters/fm-ch' + (nextIdx + 1) + '.jpg?v=20261002b',
            chip: 'Field Manual · Chapter ' + (nextIdx + 1) });
        } else {
          rows.push({ kind: 'lesson', kicker: 'Field Manual', title: 'Course complete', sub: 'Review a chapter, or take the final exam', href: '/field-manual.html', cta: 'Review',
            art: '/images/fm-chapters/fm-ch5.jpg?v=20261002b', chip: 'Field Manual · Complete' });
        }
      }
    } catch (e) {}
    try {
      if (typeof SKILL_TREES !== 'undefined' && typeof deriveState === 'function') {
        const snap = await window.db.collection('userSkills').doc(uid).get();
        const data = (snap && snap.exists && snap.data()) || {};
        const progress = {};
        Object.entries(data.skills || {}).forEach(([id, v]) => { if (v && typeof v.xp === 'number') progress[id] = { xp: v.xp }; });
        const tree = SKILL_TREES['photo-foundations'];
        const flat = [];
        tree.branches.forEach((b) => b.skills.forEach((s) => flat.push({ s, branch: b })));
        const states = flat.map((x) => ({ ...x, st: deriveState(x.s, progress) }));
        const pick = states.find((x) => x.st.state === 'available') ||
          states.filter((x) => x.st.state === 'in-progress').sort((a, b) => a.st.lvl - b.st.lvl)[0] ||
          states.find((x) => x.st.state === 'locked');
        if (pick) {
          const nt = nextThreshold(pick.st.xp);
          const sub = pick.branch.name + (pick.st.state === 'in-progress' && nt ? ' · Level ' + pick.st.lvl + ' — ' + (nt.xp - pick.st.xp) + ' XP to level ' + nt.level : ' · Up next');
          rows.push({ kind: 'skill', kicker: 'Darkroom drill', title: pick.s.name, sub, href: '/darkroom.html#skill=' + pick.s.id, xp: 10, cta: 'Open skill' });
        } else if (states.length && states.every((x) => x.st.state === 'mastered')) {
          rows.push({ kind: 'skill', kicker: 'The Darkroom', title: 'Skill tree mastered', sub: 'Every skill at level 5 — keep the drills warm', href: '/darkroom.html', cta: 'Open the Darkroom' });
        }
      }
    } catch (e) {}
    try {
      const entries = Object.keys(PROTOCOL_TITLES).map((id) => ({ id, title: PROTOCOL_TITLES[id] }));
      if (!PROTOCOL_TITLES['protocol-022']) entries.push({ id: 'protocol-022', title: 'The Blue Hour Contract' });
      if (entries.length) {
        const now = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Chicago' }));
        const start = new Date(now.getFullYear(), 0, 0);
        const doy = Math.floor((now - start) / 864e5);
        const pick = entries[doy % entries.length];
        rows.push({ kind: 'protocol', kicker: "Today's Protocol", title: pick.title, sub: 'One read from the training archive', href: '/' + pick.id + '.html', cta: 'Read it' });
      }
    } catch (e) {}
    renderToday(rows);
  }
  const TH_ICONS = {
    skill: '<svg viewBox="0 0 24 24"><path d="M4 14a8 8 0 1 1 16 0"/><path d="M12 14l4.2-4.2"/><circle cx="12" cy="14" r="1.4"/></svg>',
    protocol: '<svg viewBox="0 0 24 24"><path d="M12 6c-1.8-1.5-4-2-8-2v14c4 0 6.2.5 8 2 1.8-1.5 4-2 8-2V4c-4 0-6.2.5-8 2z"/><path d="M12 6v14"/></svg>',
    lesson: '<svg viewBox="0 0 24 24"><path d="M12 6c-1.8-1.5-4-2-8-2v14c4 0 6.2.5 8 2 1.8-1.5 4-2 8-2V4c-4 0-6.2.5-8 2z"/><path d="M12 6v14"/></svg>'
  };
  function renderToday(rows) {
    /* Revamp: Today is the XP block; the stack's protocol pick
       feeds the Learn Protocols row, the lesson pick is the
       resume row (updateLearnResume). */
    const proto = rows.find((r) => r.kind === 'protocol');
    const line = $('protocolTodayLine');
    if (line && proto) line.textContent = "Today: " + proto.title;
    updateLearnResume();
  }

  function renderJourneyList() {
    updateLearnResume();
  }

  // Challenge mark-complete flow: the button opens a modal instead of routing
  // to the waitlist page. Marking complete writes the date log, the streak
  // (with day-rollover), and XP together so the dots and streak can't disagree.
  function openChallengeModal() {
    const u = vm.raw || {};
    const log = u.challengeLog || u.dailyChallengeLog || [];
    const todayKey = cdTodayKey();
    if (Array.isArray(log) && log.includes(todayKey)) return;
    const name = $('challengeModalName');
    const desc = $('challengeModalDesc');
    if (name) name.textContent = $('challengeTitle')?.textContent || 'Daily challenge';
    if (desc) desc.textContent = $('challengeDesc')?.textContent || '';
    openModal('challenge');
  }

  function renderActivity() {
    const box = $('activityList');
    if (!box) return;
    if (!vm.activity.length) {
      box.innerHTML = '<p class="empty-state">Nothing on the wire yet. <a href="/arcade.html" style="color:var(--green);font-weight:700">Run a drill</a> to get on the board.</p>';
      return;
    }
    const expanded = box.dataset.expanded === '1';
    const items = expanded ? vm.activity : vm.activity.slice(0, 3);
    box.innerHTML = items.map(a => `
      <div class="activity-row">
        <div class="activity-dot"><i class="fas fa-check"></i></div>
        <div><strong>${a.text}</strong><span>${a.time || ''}</span></div>
        ${a.xp ? `<div class="xp">+${a.xp} XP</div>` : '<div></div>'}
      </div>
    `).join('') + (vm.activity.length > 3
      ? `<button class="text-btn" id="activityToggle" type="button" aria-expanded="${expanded}">${expanded ? 'Show less' : `Show all activity (${vm.activity.length})`}</button>`
      : '');
    $('activityToggle')?.addEventListener('click', () => {
      box.dataset.expanded = expanded ? '0' : '1';
      renderActivity();
    });
  }

  function renderCollections() {
    const c = vm.counts;
    const ids = ['protocolCount','snapshotCount'];
    const vals = [c.protocols, c.snapshots];
    ids.forEach((id, i) => { const el = $(id); if (el) el.textContent = vals[i]; });
  }
  // Shared pool: /scripts/challenges-data.js (window.CD_CHALLENGES). Fallback below only if it fails to load.
  const CHALLENGES = window.CD_CHALLENGES || [
    { title:'Golden Hour Portrait', desc:'Capture a portrait during golden hour. Focus on warm tones and backlighting.' },
    { title:'Street Scene', desc:'Capture a candid street moment with strong composition.' },
    { title:'Minimalist Still Life', desc:'Arrange 3 objects and create a simple, clean composition.' },
    { title:'Macro Details', desc:'Find a small subject and capture it in extreme detail.' },
    { title:'Reflection Hunt', desc:'Find a reflection (water, glass, mirror) and use it as the main subject.' }
  ];

  function renderChallenge() {
    const u = vm.raw || {};
    const log = u.challengeLog || u.dailyChallengeLog || [];
    // Active-day lookup: challenge log merged with xpByDay ledger so the
    // circles reflect real activity even when the challenge log is sparse.
    const _ledger = (u.xpByDay) || {};
    const _activeDays = new Set();
    if (Array.isArray(log)) log.forEach((k) => _activeDays.add(k));
    Object.keys(_ledger).forEach((k) => { if (typeof _ledger[k] === 'number' && _ledger[k] > 0) _activeDays.add(k); });
    const todayKey = cdTodayKey();
    const done = Array.isArray(log) && log.includes(todayKey);
    // Local calendar day — must match challenge.html so the dashboard card
    // and the Drill page always name the same prompt (flips at local midnight).
    const _now = new Date();
    const dayIdx = Math.floor(Date.UTC(_now.getFullYear(), _now.getMonth(), _now.getDate()) / 86400000) % CHALLENGES.length;
    const c = u.dailyChallenge || CHALLENGES[dayIdx];
    const title = c.title || 'Daily challenge';
    const desc = c.description || c.prompt || CHALLENGES[dayIdx].desc;

    const t = $('challengeTitle'); if (t) t.textContent = title;
    const d = $('challengeDesc'); if (d) d.textContent = desc;
    const btn = $('challengeBtn');
    if (btn) {
      if (done) { btn.textContent = 'Completed today'; btn.setAttribute('aria-disabled','true'); btn.style.opacity='0.5'; btn.style.pointerEvents='none'; }
      else { btn.textContent = 'Start challenge'; btn.removeAttribute('aria-disabled'); btn.style.opacity=''; btn.style.pointerEvents=''; }
    }

    const logDays = $('logDays');
    if (logDays) {
      // Proper week structure: current week Monday-first (M T W T F S S).
      const dayNames = ['M','T','W','T','F','S','S'];
      const now = new Date();
      const dowMon = (now.getDay() + 6) % 7; // 0 = Monday
      const monday = new Date(now); monday.setDate(now.getDate() - dowMon);
      const todayStr = cdTodayKey(now);
      let html = '';
      for (let i = 0; i < 7; i++) {
        const dt = new Date(monday); dt.setDate(monday.getDate() + i);
        const key = cdTodayKey(dt);
        const ok = _activeDays.has(key);
        const isFuture = key > todayStr;
        html += `<span class="log-day${ok ? ' complete' : ''}${isFuture ? ' future' : ''}">${dayNames[i]}</span>`;
      }
      logDays.innerHTML = html;
    }
    const ls = $('logStreak');
    if (ls) {
      ls.textContent = vm.stats.streak;
      const unit = $('logStreakUnit');
      if (unit) unit.textContent = vm.stats.streak === 1 ? 'day' : 'days';
    }
  }

  /* ---- Protocol library: real titles, cards link to readers, mid-screen modal ---- */
  const PROTOCOL_TITLES = {
    "protocol-001": "The 3-Second Reset",
    "protocol-002": "Protect the Shot",
    "protocol-003": "The Invisible Director",
    "protocol-004": "I Belong Here",
    "protocol-005": "The One Setting That Saves Indoor Birthday Parties",
    "protocol-006": "Why Your Camera Keeps Focusing on the Wrong Thing",
    "protocol-007": "The Metering Mistake",
    "protocol-008": "The 3-Quote Rule",
    "protocol-009": "Manual Mode Isn't a Test \u2014 It's a Tool",
    "protocol-010": "The One Lens That Makes You a Better Photographer",
    "protocol-011": "The White Balance Lie",
    "protocol-012": "The Confidence Pause",
    "protocol-013": "How to Price Your First 10 Clients",
    "protocol-014": "What to Buy First (When You Have $500)",
    "protocol-015": "Using AI for Culling: What Actually Works",
    "protocol-016": "The Post-Shoot Email That Books the Next Gig",
    "protocol-017": "When the Upgrade Is Actually Worth It",
    "protocol-018": "The Editing Automation Stack",
    "protocol-019": "Real Estate Protocols: The First 5 Shots",
    "protocol-020": "Wedding Day: The 30-Second Venue Read",
    "protocol-021": "Sports: The Autofocus That Actually Follows"
  };

  function plEsc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  /* Normalize a saved entry to {id,title,url}; null for anything unexpected. */
  function protocolEntry(p) {
    const id = typeof p === 'string' ? p : (p && (p.id || p.slug));
    if (typeof id !== 'string' || !/^protocol-\d{3}$/.test(id)) return null;
    return { id, title: PROTOCOL_TITLES[id] || id, url: '/' + id + '.html' };
  }

  function savedProtocolEntries() {
    return (vm.raw.savedProtocols || []).map(protocolEntry).filter(Boolean);
  }

  function ensureProtocolChip(count) {
    const title = $('protocolTitle');
    const header = title && title.closest('.panel-top');
    if (!header) return;
    let chip = $('protocolLibraryBtn');
    if (!count) { if (chip) chip.remove(); return; }
    if (!chip) {
      chip = document.createElement('button');
      chip.type = 'button';
      chip.id = 'protocolLibraryBtn';
      chip.className = 'pl-count';
      chip.addEventListener('click', openProtocolLibrary);
      const viewAll = header.querySelector('a.text-btn');
      header.insertBefore(chip, viewAll);
    }
    chip.innerHTML = '<i class="fas fa-bookmark" aria-hidden="true"></i>&nbsp;' + count + ' saved';
  }

  function renderProtocols() {
    const grid = $('protocolGrid');
    const rowCount = $('protocolRowCount');
    const saved = savedProtocolEntries();
    if (rowCount) rowCount.textContent = saved.length ? saved.length + ' saved' : '';
    ensureProtocolChip(saved.length);
    if (!grid) return;
    if (!saved.length) { grid.innerHTML = '<p class="empty-state">No saved protocols yet.</p>'; return; }
    grid.innerHTML = saved.slice(0, 4).map(e =>
      `<a class="protocol-card" href="${e.url}"><h3>${plEsc(e.title)}</h3>` +
      `<span class="protocol-num">${e.id.replace('protocol-', 'No.&nbsp;')}</span></a>`
    ).join('');
  }

  /* ---- Mid-screen "My protocol library" modal ---- */
  let plModal = null;

  function ensureProtocolCss() {
    if (document.getElementById('pl-css')) return;
    const st = document.createElement('style');
    st.id = 'pl-css';
    st.textContent =
      '.cpl-backdrop{position:fixed;inset:0;z-index:21500;background:rgba(0,0,0,.72);' +
      'backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);display:flex;align-items:center;' +
      'justify-content:center;padding:24px;opacity:0;pointer-events:none;transition:opacity .2s ease}' +
      '.cpl-backdrop.cpl-open{opacity:1;pointer-events:auto}' +
      '.cpl-modal{position:relative;width:100%;max-width:440px;max-height:82dvh;max-height:82vh;overflow-y:auto;' +
      'background:#0b0b0b;border:1px solid rgba(141,235,0,.3);border-radius:16px;' +
      'padding:22px 20px calc(20px + env(safe-area-inset-bottom));' +
      'box-shadow:0 18px 70px rgba(0,0,0,.7),0 0 44px rgba(141,235,0,.08);' +
      'transform:translateY(14px) scale(.98);transition:transform .24s cubic-bezier(.2,.9,.25,1)}' +
      '.cpl-backdrop.cpl-open .cpl-modal{transform:none}' +
      '@media (prefers-reduced-motion:reduce){.cpl-backdrop,.cpl-modal{transition:none;transform:none}}' +
      '.cpl-close{position:absolute;top:8px;right:12px;background:none;border:0;color:#777;' +
      'font-size:24px;cursor:pointer;line-height:1;padding:8px}' +
      '.cpl-eyebrow{font-family:"Space Mono",monospace;font-size:10px;letter-spacing:3px;' +
      'color:#8deb00;text-transform:uppercase;margin:0 0 6px}' +
      '.cpl-title{font-size:19px;color:#fff;margin:0 0 14px;font-weight:800}' +
      '.cpl-list{display:flex;flex-direction:column;gap:8px}' +
      '.cpl-row{display:flex;align-items:center;gap:12px;padding:13px 14px;' +
      'border:1px solid rgba(141,235,0,.18);border-radius:12px;background:rgba(255,255,255,.02);' +
      'text-decoration:none;color:#fff}' +
      '.cpl-row:active{background:rgba(141,235,0,.07)}' +
      '.cpl-num{font-family:"Space Mono",monospace;font-size:11px;color:#8deb00;letter-spacing:1px;min-width:30px}' +
      '.cpl-name{flex:1;font-size:14px;font-weight:600;line-height:1.35}' +
      '.cpl-go{color:#8deb00;font-size:16px}' +
      '.cpl-empty{font-family:"Space Mono",monospace;font-size:12px;color:#888;line-height:1.7;margin:4px 2px 0}' +
      '.cpl-empty b{color:#8deb00}' +
      '#protocolGrid a.protocol-card{display:block;text-decoration:none;color:inherit;cursor:pointer}' +
      '.pl-count{display:inline-flex;align-items:center;background:rgba(141,235,0,.08);' +
      'border:1px solid rgba(141,235,0,.35);color:#8deb00;border-radius:999px;padding:7px 13px;' +
      'font-family:"Space Mono",monospace;font-size:11px;letter-spacing:1.5px;text-transform:uppercase;cursor:pointer}' +
      '.pl-count:active{background:rgba(141,235,0,.16)}';
    document.head.appendChild(st);
  }

  function cplEscKey(ev) { if (ev.key === 'Escape') closeProtocolLibrary(); }

  function closeProtocolLibrary() {
    if (!plModal) return;
    const m = plModal; plModal = null;
    m.classList.remove('cpl-open');
    document.removeEventListener('keydown', cplEscKey);
    document.body.style.overflow = '';
    setTimeout(function () { if (m.parentNode) m.parentNode.removeChild(m); }, 220);
  }

  function openProtocolLibrary() {
    ensureProtocolCss();
    const saved = savedProtocolEntries();
    closeProtocolLibrary();
    const bd = document.createElement('div');
    bd.className = 'cpl-backdrop';
    bd.innerHTML =
      '<div class="cpl-modal" role="dialog" aria-modal="true" aria-label="My protocol library">' +
        '<button type="button" class="cpl-close" aria-label="Close">&times;</button>' +
        '<p class="cpl-eyebrow">My protocol library</p>' +
        '<h3 class="cpl-title">' + saved.length + (saved.length === 1 ? ' saved protocol' : ' saved protocols') + '</h3>' +
        (saved.length
          ? '<div class="cpl-list">' + saved.map(e =>
              '<a class="cpl-row" href="' + e.url + '">' +
              '<span class="cpl-num">' + e.id.replace('protocol-', '') + '</span>' +
              '<span class="cpl-name">' + plEsc(e.title) + '</span>' +
              '<span class="cpl-go" aria-hidden="true">&rarr;</span></a>'
            ).join('') + '</div>'
          : '<p class="cpl-empty">Nothing saved yet. Tap <b>Save protocol</b> on any protocol page and it will land here.</p>') +
      '</div>';
    document.body.appendChild(bd);
    plModal = bd;
    document.body.style.overflow = 'hidden';
    bd.addEventListener('click', function (ev) { if (ev.target === bd) closeProtocolLibrary(); });
    const closeBtn = bd.querySelector('.cpl-close');
    if (closeBtn) closeBtn.addEventListener('click', closeProtocolLibrary);
    document.addEventListener('keydown', cplEscKey);
    requestAnimationFrame(function () {
      requestAnimationFrame(function () { bd.classList.add('cpl-open'); });
    });
  }

  function renderReferral() {
    const u = vm.raw;
    const code = u.referralCode || '—';
    const el = $('referralLink'); if (el) el.textContent = `camerasdecoded.com/?ref=${code}`;
    const set = (id, v) => { const n = $(id); if (n) n.textContent = v; };
    set('totalReferrals', toNum(pick(u, ['totalReferrals','referralCount'], 0)));
    const comm = toNum(pick(u, ['totalCommission','commissionTotal','totalCommissionEarned'], 0));
    set('totalCommission', '$' + comm.toFixed(2));
    const tierMap = { signal:'Signal Creator', operator:'Operator Creator', transmission_elite:'Transmission Elite' };
    set('ambassadorTier', tierMap[u.ambassadorTier] || u.ambassadorTier || 'Signal Creator');
  }

  function renderQuiz() {
    const u = vm.raw;
    const set = (id, v) => { const n = $(id); if (n) n.textContent = v; };
    set('quizStreak', u.quizStreak || 0);
    const last = u.lastQuizScore || u.quizLastScore;
    if (last && last.score != null && last.total != null) set('lastScoreDisplay', `${last.score}/${last.total}`);
    else set('lastScoreDisplay', '—');
  }

  function renderAll() {
    renderIdentity();
    renderStats();
    armStatsReveal();
    renderStreakDots();
    loadXpSparkline();
    loadRankWindow();
    loadDuelsStat();
    initStatModals();
    renderLearning();
    renderJourneyList();
    renderActivity();
    renderCollections();
    renderChallenge();
    renderProtocols();
    renderReferral();
    renderQuiz();
    pushNotificationsToHeader();
    if (vm.user && vm.user.uid) {
      loadRevampHero(vm.user.uid);
      loadEarn(vm.user.uid);
    }
    armLightWatch();
  }

  const toast = $('toast');
  let toastTimer;
  function showToast(msg, kind) {
    if (!toast) return;
    toast.textContent = msg;
    toast.classList.toggle('error', kind === 'error');
    toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('show'), 2600);
  }
  function announce(msg) { const el = $('dashboardAnnouncements'); if (el) el.textContent = msg; }

  // Entrance choreography: panels rise in a staggered visual sequence once
  // the dashboard content is revealed. Uses the house ease; skipped entirely
  // under prefers-reduced-motion.
  const ENTRANCE_ORDER = ['.cd-hero','.cd-sec','.cd-footer'];
  function prepEntrance() {
    ENTRANCE_ORDER.forEach(sel => { const el = document.querySelector(sel); if (el) el.classList.add('rise'); });
  }
  function playEntrance() {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    ENTRANCE_ORDER
      .map(sel => document.querySelector(sel))
      .filter(el => el && el.offsetParent !== null)
      .forEach((el, i) => {
        if (reduce || i === 0) { el.classList.add('in'); return; }
        setTimeout(() => el.classList.add('in'), i * 55);
      });
  }

  let lastFocus = null;
  function openModal(id) {
    const modal = document.getElementById(id + 'Modal');
    if (!modal) return;
    lastFocus = document.activeElement;
    modal.classList.add('open');
    modal.setAttribute('aria-hidden','false');
    document.body.style.overflow = 'hidden';
    setTimeout(() => modal.querySelector('.close-btn')?.focus(), 20);
    // Quick drill: if today's +10 is already banked, say so up front — the
    // finish button must never promise XP it won't pay. The write guard in
    // the drillFinish handler stays authoritative.
    if (id === 'drill') { resetDrillState(); primeDrillMode(); }
  }
  // Practice mode for the quick drill. +10 XP banks once per local day;
  // quickDrillDays on users/{uid} is the anti-farm ledger (same shape as
  // the Darkroom's drillDays). Repeats are still playable, worth +0.
  let drillPrimeToken = 0;
  async function drillBankedToday(uid) {
    try {
      const snap = await window.db.collection('users').doc(uid).get();
      const u = snap.exists ? snap.data() : null;
      return { banked: ((u && u.quickDrillDays) || []).includes(cdTodayKey()), data: u };
    } catch (e) { return { banked: false, data: null }; }
  }
  async function primeDrillMode() {
    const my = ++drillPrimeToken;
    const note = $('drillPracticeNote'), btn = $('drillFinish');
    if (note) note.hidden = true;
    if (btn) btn.textContent = 'Finish drill · +10 XP';
    try {
      const uid = vm.user && vm.user.uid;
      if (!uid || !window.db) return;
      const { banked } = await drillBankedToday(uid);
      if (my !== drillPrimeToken) return;
      if (banked) {
        if (note) note.hidden = false;
        if (btn) btn.textContent = 'Finish drill · practice';
      }
    } catch (e) { /* keep the bankable default on read failure */ }
  }
  function closeModal(modal) {
    modal.classList.remove('open');
    modal.setAttribute('aria-hidden','true');
    document.body.style.overflow = '';
    lastFocus?.focus();
  }
  // Daily drill rotation: one drill per local day from the CDDrills pool
  // (scripts/drills.js). Rendered once per page load — today's drill is
  // fixed for the day, and the hardcoded HTML stays as the fallback if
  // drills.js fails to load.
  let currentDrill = null;
  function cdDayIndex(d) {
    d = d || new Date();
    return Math.floor(new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() / 864e5);
  }
  function renderTodaysDrill() {
    const pool = window.CDDrills;
    if (!Array.isArray(pool) || !pool.length) return;
    const idx = cdDayIndex() % pool.length;
    const d = pool[idx];
    currentDrill = d;
    const st = (id, v) => { const el = $(id); if (el) el.textContent = v; };
    st('drill-title', d.t);
    st('drill-heading', d.t);
    st('drillEyebrow', 'Quick drill');
    st('drillQuestion', d.q);
    const group = document.querySelector('#drillModal [data-quiz="drill"]');
    if (group) {
      group.innerHTML = d.c.map((c, i) =>
        '<button class="choice"' + (i === d.a ? ' data-correct="true"' : '') + '>' + c + '</button>').join('');
    }
  }
  // Fresh attempt on every open: practice reps re-answer instead of staring
  // at an already-answered state. XP stays guarded by the finish handler.
  function resetDrillState() {
    const group = document.querySelector('#drillModal [data-quiz="drill"]');
    if (group) {
      group.querySelectorAll('.choice').forEach(c => { c.disabled = false; c.classList.remove('correct', 'wrong'); });
      const fb = group.parentElement.querySelector('.feedback');
      if (fb) { fb.textContent = ''; fb.classList.remove('show'); }
    }
    const fin = $('drillFinish');
    if (fin) fin.disabled = true;
  }
  function logout() {
    window.auth.signOut().then(() => { window.location.href = '/login.html'; })
      .catch(() => { window.location.href = '/login.html'; });
  }

  function bindUI() {
    prepEntrance();
    $$('[data-open]').forEach(btn => btn.addEventListener('click', () => openModal(btn.dataset.open)));
    $('streakNudgeCta')?.addEventListener('click', () => openModal('drill'));
    $('todayXpHow')?.addEventListener('click', () => openXpDetail());
    $('moreToggle')?.addEventListener('click', () => {
      const grid = document.querySelector('.dashboard-grid');
      if (!grid) return;
      const open = grid.classList.toggle('more-open');
      $('moreToggle')?.setAttribute('aria-expanded', String(open));
      const label = $('moreToggleLabel');
      if (label) label.textContent = open ? 'Show less' : 'Show more';
      if (open) {
        const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        ['.protocol-section', '.quiz-card', '.business-hub'].forEach((sel, i) => {
          const el = document.querySelector(sel);
          if (!el) return;
          if (reduce) { el.classList.add('in'); return; }
          setTimeout(() => el.classList.add('in'), 60 + i * 70);
        });
      }
    });
    // Today's Challenge is its own page now — the button routes there; XP is earned on the page.
    $('challengeBtn')?.addEventListener('click', () => { window.location.href = '/challenge.html'; });
    $('challengeCompleteBtn')?.addEventListener('click', async () => {
      const uid = vm.user.uid;
      if (!uid) return;
      const u = vm.raw || {};
      const log = u.challengeLog || u.dailyChallengeLog || [];
      const todayKey = cdTodayKey();
      if (Array.isArray(log) && log.includes(todayKey)) { closeModal($('challengeModal')); return; }
      const yd = new Date(); yd.setDate(yd.getDate() - 1);
      const yKey = cdTodayKey(yd);
      const newStreak = advanceStreak(u);
      const btn = $('challengeCompleteBtn');
      if (btn) btn.disabled = true;
      // Day-aware: freshDay means the stored total already belongs to today
      // (xpTodayDate === today) — increment it. Otherwise the stored total
      // is yesterday's stale value — set the day's first XP absolutely.
      // Re-read the doc: vm.raw can predate XP banked on another page.
      const freshSnap = await window.db.collection('users').doc(uid).get();
      const freshData = freshSnap.exists ? freshSnap.data() : null;
      const freshDay = cdDayFresh(freshData);
      try {
        await window.db.collection('users').doc(uid).update({
          challengeLog: firebase.firestore.FieldValue.arrayUnion(todayKey),
          dailyChallengeStreak: newStreak, streakDays: newStreak, streak: newStreak,
          dailyStreak: { last: todayKey, count: newStreak },
          ...(freshDay
            ? { xpToday: firebase.firestore.FieldValue.increment(10) }
            : { xpToday: 10, dailyXp: 10, xpTodayDate: todayKey }),
          totalPoints: firebase.firestore.FieldValue.increment(10),
          ['xpByDay.' + todayKey]: firebase.firestore.FieldValue.increment(10),
          lastActivityDate: todayKey, lastActiveDate: todayKey,
          lastStreakDate: todayKey, lastXpDate: todayKey,
          recentActivity: pushRecentActivity(freshData && freshData.recentActivity, 'Daily challenge complete', 10)
        });
        showToast('Challenge complete · +10 XP');
        announce('Daily challenge complete. Plus 10 XP.');
        closeModal($('challengeModal'));
      } catch (err) {
        console.warn('[Dashboard] Challenge write failed:', err);
        showToast('Could not save. Check your connection.', 'error');
      } finally {
        if (btn) btn.disabled = false;
      }
    });
    $$('[data-close]').forEach(btn => btn.addEventListener('click', () => {
      const scrim = btn.closest('.scrim'); if (scrim) closeModal(scrim);
    }));
    $$('.scrim').forEach(s => s.addEventListener('click', e => { if (e.target === s) closeModal(s); }));


    $('moreLogout')?.addEventListener('click', logout);

    renderTodaysDrill();
    $$('[data-quiz]').forEach(group => {
      const feedback = group.parentElement.querySelector('.feedback');
      const finish = group.dataset.quiz === 'lesson' ? $('lessonFinish') : $('drillFinish');
      $$('.choice', group).forEach(ch => ch.addEventListener('click', () => {
        $$('.choice', group).forEach(c => { c.disabled = true; c.classList.remove('correct','wrong'); });
        const correct = ch.hasAttribute('data-correct');
        ch.classList.add(correct ? 'correct' : 'wrong');
        group.querySelector('[data-correct]')?.classList.add('correct');
        if (feedback) {
          if (group.dataset.quiz === 'drill' && currentDrill) {
            feedback.textContent = correct ? currentDrill.ok : currentDrill.no;
          } else {
            feedback.textContent = group.dataset.quiz === 'drill'
              ? (correct ? 'Correct. Well decided.' : 'Not quite. Think about which control actually changes that.')
              : (correct ? 'Correct. Positive compensation lifts the room while keeping your camera settings deliberate.' : 'Not quite. A faster shutter or negative compensation would make the room darker.');
          }
          feedback.classList.add('show');
        }
        if (finish) finish.disabled = false;
      }));
    });

    // Quick drill: +10 XP once per local day. The quickDrillDays ledger is
    // checked before every write — repeats are playable but bank +0.
    let drillBusy = false;
    $('drillFinish')?.addEventListener('click', async () => {
      const uid = vm.user.uid;
      if (!uid || drillBusy) return;
      drillBusy = true;
      try {
        const tk = cdTodayKey();
        const { banked, data } = await drillBankedToday(uid);
        if (banked) {
          showToast('Drill XP already banked today · practice reps are +0');
          announce('Drill XP already banked today.');
          closeModal($('drillModal'));
          return;
        }
        const freshDay = cdDayFresh(data);
        // The drill keeps the streak alive: same day authority as
        // reward-engine. Skip when the pre-write doc is missing — a failed
        // read must never clobber the stored count.
        const drillStreak = data ? advanceStreak(data) : 0;
        await window.db.collection('users').doc(uid).update({
          ...(freshDay
            ? { xpToday: firebase.firestore.FieldValue.increment(10) }
            : { xpToday: 10, dailyXp: 10, xpTodayDate: tk }),
          totalPoints: firebase.firestore.FieldValue.increment(10),
          ['xpByDay.' + tk]: firebase.firestore.FieldValue.increment(10),
          quickDrillDays: firebase.firestore.FieldValue.arrayUnion(tk),
          ...(drillStreak ? { dailyChallengeStreak: drillStreak, streakDays: drillStreak, streak: drillStreak, dailyStreak: { last: tk, count: drillStreak } } : {}),
          lastActivityDate: tk,
          lastActiveDate: tk,
          lastStreakDate: tk,
          lastXpDate: tk,
          recentActivity: pushRecentActivity(data && data.recentActivity, 'Quick drill complete', 10)
        });
        showToast('+10 XP · Quick drill complete');
        announce('Quick drill complete. Plus 10 XP.');
        closeModal($('drillModal'));
      } catch (err) {
        console.warn('[Dashboard] Drill write failed:', err);
        showToast('Could not save drill. Check your connection.');
      } finally {
        drillBusy = false;
      }
    });

    // Lesson preview: +20 XP once ever — this is a single fixed lesson, so
    // repeats must not re-bank. lessonPreviewBanked on users/{uid} is the
    // once-only flag (the journey's completedSteps stays the progress record).
    let lessonBusy = false;
    $('lessonFinish')?.addEventListener('click', async () => {
      const uid = vm.user.uid;
      const nextId = vm.journey.next && vm.journey.next.id;
      if (!uid || !nextId || lessonBusy) { closeModal($('lessonModal')); return; }
      lessonBusy = true;
      try {
        const lsnap = await window.db.collection('users').doc(uid).get().catch(() => null);
        const ludata = (lsnap && lsnap.exists) ? lsnap.data() : null;
        if (ludata && ludata.lessonPreviewBanked) {
          showToast('Lesson XP already banked');
          closeModal($('lessonModal'));
          return;
        }
        // Canonical journey progress: userJourney/{uid}/levels/{level} →
        // completedSteps, the same doc the Missions page and this
        // dashboard's hero read. (A previous write targeted a
        // `completedNodes` field on the parent doc that nothing reads.)
        const level = (vm.journey && vm.journey.level) || 'beginner';
        await window.db.collection('userJourney').doc(uid).collection('levels').doc(level).set({
          completedSteps: firebase.firestore.FieldValue.arrayUnion(nextId)
        }, { merge: true });
        const tk = cdTodayKey();
        const freshDay = cdDayFresh(ludata);
        // The lesson preview keeps the streak alive too — same guard as the
        // drill: never write a streak off a failed read.
        const lessonStreak = ludata ? advanceStreak(ludata) : 0;
        await window.db.collection('users').doc(uid).update({
          ...(freshDay
            ? { xpToday: firebase.firestore.FieldValue.increment(20) }
            : { xpToday: 20, dailyXp: 20, xpTodayDate: tk }),
          totalPoints: firebase.firestore.FieldValue.increment(20),
          ['xpByDay.' + tk]: firebase.firestore.FieldValue.increment(20),
          lessonPreviewBanked: true,
          ...(lessonStreak ? { dailyChallengeStreak: lessonStreak, streakDays: lessonStreak, streak: lessonStreak, dailyStreak: { last: tk, count: lessonStreak } } : {}),
          lastActivityDate: tk,
          lastActiveDate: tk,
          lastStreakDate: tk,
          lastXpDate: tk
        });
        showToast('Lesson marked complete · +20 XP');
      } catch (err) {
        console.warn('[Dashboard] Lesson write failed:', err);
        showToast('Could not save lesson progress.');
      } finally {
        lessonBusy = false;
      }
      closeModal($('lessonModal'));
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        const open = document.querySelector('.scrim.open');
        if (open) closeModal(open);
      }
      const open = document.querySelector('.scrim.open');
      if (e.key === 'Tab' && open) {
        const focusable = open.querySelectorAll('button:not([disabled]), a[href]');
        if (!focusable.length) return;
        const first = focusable[0], last = focusable[focusable.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    });

    $('copyReferralBtn')?.addEventListener('click', () => {
      const text = ($('referralLink')?.textContent || '').trim();
      const url = 'https://' + text;
      const done = () => { showToast('Referral link copied'); announce('Referral link copied'); };
      if (navigator.clipboard) navigator.clipboard.writeText(url).then(done).catch(() => {
        const inp = document.createElement('input'); inp.value = url;
        document.body.appendChild(inp); inp.select(); document.execCommand('copy'); document.body.removeChild(inp); done();
      });
    });

    /* Invite door: icon only, over the dash hero top-right beside
       the PRO / GO PRO label (owner 2026-12-19 — no text, no XP on
       the door; Settings row keeps the words). */
    $('inviteFriendsBtn')?.addEventListener('click', () => { if (window.CDSocial) window.CDSocial.invite(); });

    const diff = $('diffSelect'), launch = $('quizLaunchBtn');
    if (diff && launch) {
      const update = () => { launch.href = `/quiz-full.html?difficulty=${diff.value}`; };
      diff.addEventListener('change', update);
      update();
    }

    $('sidebarLogout')?.addEventListener('click', logout);
  }

  let unsub = null;
  let midnightTimer = null;
  // Re-roll the day if the page stays open across local midnight.
  function armMidnightRollover(uid) {
    if (midnightTimer) clearTimeout(midnightTimer);
    const mid = new Date(); mid.setHours(24, 0, 0, 0);
    midnightTimer = setTimeout(async () => {
      midnightTimer = null;
      dayRolloverFired = false; // allow the new day's rollover write
      try { await hydrateUser(uid); renderAll(); }
      catch (e) { console.warn('[Dashboard] midnight refresh failed', e); }
      armMidnightRollover(uid);
    }, Math.max(1000, Math.min(mid - Date.now(), 2147483647)));
  }
  function subscribeToUser(uid) {
    if (unsub) unsub();
    armMidnightRollover(uid);
    unsub = window.db.collection('users').doc(uid).onSnapshot(async (snap) => {
      if (!snap.exists) return;
      try {
        await hydrateUser(uid);
        await loadJourney(uid);
        loadToday(uid);
        renderAll();
        if (window.BottomNav?.updateBadges) window.BottomNav.updateBadges(window.USER || vm.user);
      } catch (e) { console.warn('[Dashboard] snapshot render error', e); }
    }, (err) => console.warn('[Dashboard] listener error', err));
  }

  // ---- Profile completion nudge (operators): bell prompt until profile completed ----
  // Fires once per user: skipped when users/{uid}.profile.completed is true,
  // and skipped when a 'profile' inbox item already exists.
  async function maybePromptProfileCompletion(uid) {
    try {
      const prof = (vm.raw && vm.raw.profile) || {};
      if (prof.completed) return;
      const db = window.db;
      if (!db || !db.collection) return;
      const existing = await db.collection('notifications').doc(uid).collection('items')
        .where('kind', '==', 'profile').limit(1).get();
      if (!existing.empty) return;
      for (let i = 0; i < 10 && !window.CDNotifs; i++) {
        await new Promise(r => setTimeout(r, 500));
      }
      if (!window.CDNotifs || typeof window.CDNotifs.notify !== 'function') return;
      await window.CDNotifs.notify({
        title: 'Complete your profile',
        body: 'Pick your camera brand, lenses, and interests — 30 seconds, and it tunes your experience.',
        href: '/profile.html',
        kind: 'profile'
      });
    } catch (e) { /* nudge must never break the dashboard */ }
  }

  async function boot() {
    stage('boot started');
    const ok = await waitForFirebase();
    if (!ok) { showLoadError('Firebase did not load.'); releaseVeil(); return; }
    stage('Firebase globals found');

    window.addEventListener('userStateReady', () => {}, { once: true });

    window.auth.onAuthStateChanged(async (user) => {
      stage('auth callback fired');
      if (!user) {
        const l = $('loadingState');
        if (l) l.innerHTML = '<p>Please <a href="/login.html" style="color:var(--green)">log in</a>.</p>';
        releaseVeil();
        return;
      }
      try {
        await hydrateUser(user.uid);
        maybePromptProfileCompletion(user.uid); // fire-and-forget bell nudge
        await loadJourney(user.uid);
        loadToday(user.uid);
        renderAll();
        subscribeToUser(user.uid);
        const l = $('loadingState'); if (l) l.hidden = true;
        const c = $('dashboardContent'); if (c) c.hidden = false;
        playEntrance();
        releaseVeil();
        console.log('[Dashboard] ✅ Ready.');
      } catch (err) {
        console.error('[Dashboard] boot error', err);
        showLoadError(err.message || 'Unknown error');
        releaseVeil();
      }
    });
  }

  function showLoadError(msg) {
    const el = $('loadingState');
    if (!el) return;
    el.innerHTML = `<p style="color:var(--danger)">${msg}</p><button class="btn btn-secondary" onclick="location.reload()" style="margin-top:12px">Retry</button>`;
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bindUI);
  else bindUI();
  boot();

  /* Pull-to-refresh: /scripts/ptr.js (tag at the bottom of the
     page) owns it — the old inline copy is gone so the two
     never stack. */


  /* ============================================================
     DASHBOARD REVAMP — concept 3 data wiring (2026-12-16)
     Hero states from tonight.json + arenaRounds/entrants;
     Earn rows from galleries/picks, booking setup, contracts;
     Light line from the light-feed strip + tonight's close.
     Every read is operator-authenticated and best-effort: a
     failed read leaves an honest fallback row, never fake data.
     ============================================================ */
  let revampTonight = null;
  let revampSeq = 0;
  const tsMs = (t) => {
    if (!t) return 0;
    if (typeof t === 'number') return t;
    if (typeof t.toMillis === 'function') return t.toMillis();
    if (t.seconds) return t.seconds * 1000;
    const p = Date.parse(t); return isNaN(p) ? 0 : p;
  };
  function chicagoParts(d) {
    try {
      const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: false }).formatToParts(d || new Date());
      const m = {}; parts.forEach((p) => { m[p.type] = p.value; });
      return m;
    } catch (e) { return {}; }
  }
  function fmtClock12(hm) {
    const m = String(hm || '').match(/(\d{1,2}):(\d{2})/);
    if (!m) return '';
    let h = parseInt(m[1], 10); const ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12;
    return h + ':' + m[2] + ' ' + ap;
  }
  function renderProPill() {
    const pill = $('cdProPillText');
    if (pill) pill.textContent = vm.user.tier === 'pro' ? 'PRO' : 'GO PRO';
    const pillLink = $('cdProPill');
    if (pillLink) pillLink.setAttribute('aria-label', vm.user.tier === 'pro' ? 'Pro plan' : 'Go Pro — unlock everything');
  }
  async function loadRevampHero(uid) {
    const my = ++revampSeq;
    renderProPill();
    let tonight = null;
    try {
      const res = await fetch('/tonight.json', { cache: 'no-store' });
      if (res.ok) tonight = await res.json();
    } catch (e) { tonight = null; }
    if (my !== revampSeq) return;
    revampTonight = tonight;
    const challenge = (tonight && tonight.challenge) || 'The Arena';
    const brief = (tonight && tonight.brief) || 'One photo, judged blind.';
    const closeT = fmtClock12(tonight && tonight.entriesClose) || '7:00 PM';
    const voteT = fmtClock12(tonight && tonight.votingOpens) || closeT;
    const winnerT = fmtClock12(tonight && tonight.votingCloses) || '11:00 PM';
    const enterUrl = (tonight && tonight.enterUrl) || '/missions.html';
    let round = null, entry = null;
    if (tonight && tonight.roundId && window.db) {
      try {
        const rs = await window.db.collection('arenaRounds').doc(tonight.roundId).get();
        if (rs && rs.exists) round = rs.data() || {};
      } catch (e) { round = null; }
      try {
        const ms = await window.db.collection('arenaRounds').doc(tonight.roundId)
          .collection('entrants').doc(uid).get();
        if (ms && ms.exists) {
          const entryId = (ms.data() || {}).entryId;
          if (entryId) {
            const es = await window.db.collection('arenaRounds').doc(tonight.roundId)
              .collection('entries').doc(entryId).get();
            if (es && es.exists) entry = es.data() || {};
            else entry = {};
          } else entry = {};
        }
      } catch (e) { entry = null; }
    }
    if (my !== revampSeq) return;
    /* Phase: round state wins; otherwise Chicago clock vs tonight. */
    let phase = round && round.state;
    if (!phase) {
      const p = chicagoParts();
      const nowMin = (parseInt(p.hour, 10) % 24) * 60 + parseInt(p.minute, 10);
      const toMin = (s, fb) => { const m = String(s || '').match(/(\d{1,2}):(\d{2})/); return m ? parseInt(m[1], 10) * 60 + parseInt(m[2], 10) : fb; };
      const closeMin = toMin(tonight && tonight.entriesClose, 19 * 60);
      const voteCloseMin = toMin(tonight && tonight.votingCloses, 23 * 60);
      phase = nowMin < closeMin ? 'open' : (nowMin < voteCloseMin ? 'voting' : 'closed');
    }
    const live = $('heroLive'), prompt = $('heroPrompt'), sub = $('heroBrief');
    const cta = $('heroCta'), ctaLabel = $('heroCtaLabel'), clock = $('heroClock'), photo = $('heroPhoto');
    const h1 = $('dashboard-heading');
    if (prompt) prompt.textContent = String(challenge).replace(/\.+$/, '');
    if (h1) h1.classList.toggle('long', String(challenge).length > 14);
    if (sub) sub.textContent = brief;
    const setCta = (label, href, loud) => {
      if (ctaLabel) ctaLabel.textContent = label;
      if (cta) {
        cta.href = href;
        cta.classList.toggle('chasing-border', !!loud);
        cta.classList.toggle('cd-quiet', !loud);
      }
    };
    const entered = !!entry;
    if (entered && entry.imgUrl && photo) photo.src = entry.imgUrl;
    if (phase === 'closed') {
      if (live) { live.textContent = 'Tonight · Closed'; live.classList.add('quiet'); }
      let winnerLine = "Tonight's round is closed.";
      if (round && round.winnerUid && round.winnerUid === uid) winnerLine = 'You won tonight.';
      else if (round && round.authorName) winnerLine = 'Winner: ' + round.authorName + '.';
      else if (entered) winnerLine = 'Your entry is in. The crown lands tonight.';
      if (sub) sub.textContent = winnerLine;
      const winnerKnown = !!(round && (round.winnerUid || round.authorName || round.winnerEntryId));
      if (winnerKnown && tonight && tonight.roundId) setCta("See tonight's winner", '/arena-winner.html?round=' + encodeURIComponent(tonight.roundId), false);
      else setCta('See the Arena', '/missions.html', false);
      if (clock) clock.innerHTML = 'Winner named <b>' + escHtml(winnerT) + '</b>';
      if (round && round.winnerEntryId && window.db && !(entered && entry.imgUrl)) {
        try {
          const ws = await window.db.collection('arenaRounds').doc(tonight.roundId)
            .collection('entries').doc(round.winnerEntryId).get();
          const wd = ws && ws.exists ? (ws.data() || {}) : null;
          if (wd && wd.imgUrl && photo) photo.src = wd.imgUrl;
          if (wd && wd.authorName && sub && !(round.winnerUid === uid)) sub.textContent = 'Winner: ' + wd.authorName + '.';
        } catch (e) { /* keep the plain closed state */ }
      }
    } else if (phase === 'voting') {
      if (live) { live.textContent = entered ? "You're in · Voting open" : 'Tonight · Voting open'; live.classList.toggle('quiet', entered); }
      if (sub) sub.textContent = entered ? 'Your photo is in the blind vote.' : brief;
      setCta('Vote now', '/missions.html', true);
      if (clock) clock.innerHTML = 'Voting closes <b>' + escHtml(winnerT) + '</b> · winner <b>' + escHtml(winnerT) + '</b>';
    } else if (entered) {
      if (live) { live.textContent = "You're in · Tonight"; live.classList.add('quiet'); }
      setCta("You're in — voting opens " + voteT.replace(':00 ', ' '), '/missions.html', true);
      if (clock) clock.innerHTML = 'Voting opens <b>' + escHtml(voteT) + '</b> · winner <b>' + escHtml(winnerT) + '</b>';
    } else {
      if (live) { live.textContent = 'Tonight · Entries open'; live.classList.remove('quiet'); }
      setCta('Enter tonight', enterUrl, true);
      if (clock) clock.innerHTML = 'Closes <b>' + escHtml(closeT) + '</b> · winner <b>' + escHtml(winnerT) + '</b>';
    }
    updateLightLine();
  }

  function videoPosterUrl(url) {
    return String(url || '').replace(/\.[a-z0-9]+($|\?)/i, '.jpg$1');
  }
  async function loadEarn(uid) {
    if (!window.db) return;
    const gTitle = $('earnGalleriesTitle'), gSub = $('earnGalleriesSub'),
      gMeta = $('earnGalleriesMeta'), gRow = $('earnGalleriesRow'), thumbs = $('earnThumbs');
    try {
      const gsnap = await window.db.collection('users').doc(uid).collection('galleries').limit(30).get();
      const galleries = [];
      gsnap.forEach((doc) => galleries.push({ id: doc.id, data: doc.data() || {} }));
      galleries.sort((a, b) => tsMs(b.data.createdAt) - tsMs(a.data.createdAt));
      if (!galleries.length) {
        if (gTitle) gTitle.textContent = 'Deliver your first gallery';
        if (gSub) gSub.textContent = 'Send a client their photos — up to 12 galleries, 50 files each.';
        if (gMeta) gMeta.innerHTML = '<b>Start</b>Free to deliver';
        if (thumbs) thumbs.innerHTML = '';
      } else {
        if (thumbs) {
          thumbs.innerHTML = galleries.slice(0, 4).map((g) => {
            const first = (g.data.images || [])[0] || '';
            if (!first) return '';
            const src = /\/video\/upload\//.test(first) ? videoPosterUrl(first) : first;
            return '<img src="' + escHtml(src) + '" alt="" loading="lazy" onerror="this.style.display=\'none\'">';
          }).join('');
        }
        /* Picks: unresolved kind:'favorite' annotations in each
           gallery's private queue, deduped by photo — same read
           pattern as deliver-builder / notifications. */
        let pickTotal = 0, oldestPick = 0, pickGallery = null;
        await Promise.all(galleries.map(async (g) => {
          try {
            const asnap = await window.db.collection('users').doc(uid).collection('galleries').doc(g.id)
              .collection('annotations').where('resolved', '==', false).limit(200).get();
            const byPhoto = {};
            asnap.forEach((adoc) => {
              const a = adoc.data() || {};
              if (a.kind === 'favorite' && typeof a.photoIndex === 'number') {
                const prev = byPhoto[a.photoIndex];
                if (!prev || tsMs(a.createdAt) >= tsMs(prev.createdAt)) byPhoto[a.photoIndex] = a;
              }
            });
            const picks = Object.keys(byPhoto).map((k) => byPhoto[k]);
            if (picks.length) {
              pickTotal += picks.length;
              if (!pickGallery) pickGallery = g;
              picks.forEach((a) => {
                const t = tsMs(a.createdAt);
                if (t && (!oldestPick || t < oldestPick)) oldestPick = t;
              });
            }
          } catch (e) { /* one gallery failing never blanks the row */ }
        }));
        if (gTitle) gTitle.textContent = 'Client galleries';
        if (pickTotal > 0) {
          const since = oldestPick
            ? ' since ' + new Date(oldestPick).toLocaleDateString('en-US', { weekday: 'long' })
            : '';
          if (gSub) gSub.innerHTML = '<span class="go">' + pickTotal + (pickTotal === 1 ? ' pick' : ' picks') +
            ' waiting' + escHtml(since) + '</span> — your client chose favorites' +
            (pickGallery && pickGallery.data.title ? ' in ' + escHtml(pickGallery.data.title) : '');
          if (gMeta) gMeta.innerHTML = '<b class="go">' + pickTotal + (pickTotal === 1 ? ' pick' : ' picks') + '</b>' +
            galleries.length + (galleries.length === 1 ? ' gallery' : ' galleries');
          if (gRow && pickGallery) gRow.href = '/deliver-builder.html?picks=' + pickGallery.id;
        } else {
          if (gSub) gSub.textContent = 'Delivered and waiting on your clients.';
          if (gMeta) gMeta.innerHTML = '<b>' + galleries.length + '</b>' +
            (galleries.length === 1 ? 'gallery' : 'galleries');
          if (gRow) gRow.href = '/deliver-builder.html';
        }
      }
    } catch (e) {
      if (gSub) gSub.textContent = 'Your client galleries live here.';
      if (gMeta) gMeta.innerHTML = '<b>Open</b>Deliver';
    }
    /* Contracts: active = draft/sent minus signed shares (the
       same count the old business hub showed). */
    try {
      const userRef = window.db.collection('users').doc(uid);
      const snap = await userRef.collection('contracts').where('status', 'in', ['draft', 'sent']).get();
      const signedIds = {};
      try {
        const shareSnap = await userRef.collection('contractShares').where('status', '==', 'signed').get();
        shareSnap.forEach((d) => { const sd = d.data() || {}; if (sd.contractId) signedIds[sd.contractId] = true; });
      } catch (e) { /* pre-rules transition */ }
      let active = 0;
      snap.forEach((doc) => { if (!signedIds[doc.id]) active++; });
      const cSub = $('earnContractsSub'), cMeta = $('earnContractsMeta');
      if (active > 0) {
        if (cSub) cSub.textContent = active === 1 ? 'One awaiting signature' : active + ' awaiting signature';
        if (cMeta) cMeta.innerHTML = '<b>' + active + ' open</b>';
      } else {
        if (cSub) cSub.textContent = 'Send your next contract before the shoot.';
        if (cMeta) cMeta.innerHTML = '<b>New</b>Contract';
      }
    } catch (e) {
      const cSub = $('earnContractsSub');
      if (cSub) cSub.textContent = 'Contracts for your shoots live here.';
    }
    loadBookingRow(uid);
  }

  /* Booking: CD stores a booking link + session packages on
     publicProfiles/{uid}; it does not store the next booked
     session (Calendly owns bookings). If a future stored
     next-booking field exists on the user doc, show it; else
     show the real setup state. Never invent a session. */
  async function loadBookingRow(uid) {
    const title = $('earnBookingTitle'), sub = $('earnBookingSub'),
      meta = $('earnBookingMeta'), row = $('earnBookingRow');
    const u = vm.raw || {};
    const nb = u.nextBooking || u.nextSession || null;
    if (nb && (nb.startsAt || nb.at || nb.date)) {
      const when = new Date(tsMs(nb.startsAt || nb.at || nb.date));
      if (!isNaN(when)) {
        const day = when.toLocaleDateString('en-US', { weekday: 'long' });
        const time = when.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
        const who = nb.clientName || nb.client || nb.title || nb.session || '';
        if (sub) sub.textContent = 'Next session ' + day + ' ' + time + (who ? ', ' + who : '');
        if (meta) meta.innerHTML = '<b>' + escHtml(day.slice(0, 3) + ' ' + time.replace(':00', '')) + '</b>Booked';
        return;
      }
    }
    try {
      const snap = await window.db.collection('publicProfiles').doc(uid).get();
      const p = snap && snap.exists ? (snap.data() || {}) : {};
      const link = p.bookingLink || '';
      const pkgs = Array.isArray(p.sessions) ? p.sessions.filter((s) => s && s.name) : [];
      if (link || pkgs.length) {
        if (sub) sub.textContent = pkgs.length
          ? pkgs.length + (pkgs.length === 1 ? ' session package' : ' session packages') + ' live on your profile'
          : 'Your booking link is live on your profile';
        if (meta) meta.innerHTML = '<b>Live</b>Book tab';
        if (row) row.href = '/profile.html';
      } else {
        if (title) title.textContent = 'Set up booking';
        if (sub) sub.textContent = 'Add your booking link so clients can book you from your profile.';
        if (meta) meta.innerHTML = '<b>Set up</b>2 minutes';
        if (row) row.href = '/profile.html';
      }
    } catch (e) {
      if (sub) sub.textContent = 'Your booking link and session packages live on your profile.';
      if (meta) meta.innerHTML = '<b>Open</b>Profile';
    }
  }

  /* Learn resume: real chapter/lesson position + progress from
     guideContent/curriculum + guideProgress (vm.fmRaw). */
  function updateLearnResume() {
    const row = $('learnResumeRow'), title = $('learnResumeTitle'),
      sub = $('learnResumeSub'), bar = $('learnResumeBar');
    if (!row || !title || !sub) return;
    const fm = vm.fmRaw;
    if (!fm || !fm.chapters || !fm.chapters.length) {
      title.textContent = 'Field Manual';
      sub.textContent = 'Start Chapter 01 — the mirrorless basics, in order.';
      row.href = '/field-manual.html';
      if (bar) bar.style.width = '0%';
      return;
    }
    let totalLessons = 0, nextLesson = null, nextChapter = null, nextIdx = -1, nextPos = -1;
    fm.chapters.forEach((c, ci) => {
      totalLessons += (c.lessons || []).length;
      if (nextLesson) return;
      (c.lessons || []).forEach((l, li) => {
        if (!nextLesson && !fm.completedLessons.includes(l.id)) {
          nextLesson = l; nextChapter = c; nextIdx = ci; nextPos = li;
        }
      });
    });
    const done = fm.completedLessons.length;
    const pct = totalLessons ? Math.min(100, Math.round((done / totalLessons) * 100)) : 0;
    if (bar) bar.style.width = pct + '%';
    if (!nextLesson) {
      title.textContent = 'Field Manual complete';
      sub.textContent = 'Every lesson done — review a chapter or take the final exam.';
      row.href = '/field-manual.html';
      return;
    }
    const chNum = String(nextIdx + 1).padStart(2, '0');
    title.textContent = (done === 0 ? 'Start' : 'Resume') + ' — Chapter ' + chNum +
      (nextChapter.title ? ', ' + nextChapter.title : '');
    sub.textContent = 'Lesson ' + (nextPos + 1) + ' of ' + (nextChapter.lessons || []).length +
      (nextLesson.title ? ' · ' + nextLesson.title : '') + ' · ' + pct + '% of the Manual';
    row.href = '/field-manual.html?lesson=' + nextLesson.id;
  }

  /* Light row: tonight-specific line from the light-feed strip
     (phase + next window) tied to tonight's entry close. */
  function updateLightLine() {
    const line = $('lightTonightLine'); if (!line) return;
    const strip = document.querySelector('[data-lf-strip]');
    const phase = strip && strip.querySelector('[data-lf-phase]');
    const winName = strip && strip.querySelector('[data-lf-winname]');
    const winTime = strip && strip.querySelector('[data-lf-wintime]');
    const count = strip && strip.querySelector('[data-lf-count]');
    const closeT = fmtClock12(revampTonight && revampTonight.entriesClose) || '7:00 PM';
    const phaseTxt = phase ? phase.textContent.trim() : '';
    const winTxt = winTime ? winTime.textContent.trim() : '';
    const nameTxt = winName ? winName.textContent.trim() : '';
    const countTxt = count ? count.textContent.trim() : '';
    if (!phaseTxt || phaseTxt === '—' || !winTxt || winTxt === '—') {
      line.textContent = "Golden hour is the shot tonight — entries close " + closeT + '.';
      return;
    }
    const pretty = phaseTxt.charAt(0) + phaseTxt.slice(1).toLowerCase();
    if (/ACTIVE/.test(nameTxt)) {
      line.innerHTML = '<span class="go">' + escHtml(pretty) + ' now</span> · good light ' +
        escHtml(countTxt) + ' — shoot tonight\'s entry before ' + escHtml(closeT) + '.';
    } else {
      line.innerHTML = '<span class="go">' + escHtml(pretty) + '</span> · next good light ' +
        escHtml(winTxt) + ' — entries close ' + escHtml(closeT) + ' tonight.';
    }
  }
  let lightWatchArmed = false;
  function armLightWatch() {
    if (lightWatchArmed) return;
    lightWatchArmed = true;
    const strip = document.querySelector('[data-lf-strip]');
    if (strip && window.MutationObserver) {
      let last = '';
      new MutationObserver(() => {
        const sig = strip.textContent;
        if (sig === last) return;
        last = sig;
        updateLightLine();
      }).observe(strip, { childList: true, characterData: true, subtree: true });
    }
    setTimeout(updateLightLine, 1200);
  }


  // ================================================================
  // STAT-CARD MODALS — tap a stat for the full picture
  // Streak -> full activity calendar. XP -> itemized day breakdown.
  // Rank -> live leaderboard preview. All reuse the cached queries
  // from the stat graphics (no extra reads on open beyond a refresh).
  // ================================================================
  let statModalsWired = false;

  function escHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }
  // Local-day key shared by the calendar, XP breakdown, and rank preview.
  // The xpByDay ledger and challenge log are stamped with the user's local
  // calendar day (never UTC) — after 7pm CT a UTC date is tomorrow.
  function todayKey() { return cdTodayKey(); }

  function prettyGameName(g) {
    const s = String(g || '').trim();
    if (!s || s === 'game') return 'Practice game';
    return s.split(/[-_]/).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
  }

  // Active-day lookup: xpByDay ledger (full history, zero reads) merged
  // with cached game sessions (covers days whose XP never hit the ledger).
  function buildActiveDays() {
    const active = new Set();
    const ledger = (vm.raw && vm.raw.xpByDay) || {};
    Object.keys(ledger).forEach((k) => { if (typeof ledger[k] === 'number' && ledger[k] > 0) active.add(k); });
    (vm.gameSessions || []).forEach((s) => { if (s.xp > 0) active.add(s.key); });
    return active;
  }

  function initStatModals() {
    if (statModalsWired) return;
    statModalsWired = true;
    // Header XP pill opens the XP detail modal on the dashboard (instead of navigating)
    const hdrPill = $('headerXpPill');
    if (hdrPill) {
      hdrPill.addEventListener('click', (e) => {
        e.preventDefault();
        openXpDetail();
      });
    }
    $$('.stat[data-stat-modal]').forEach((card) => {
      const kind = card.dataset.statModal;
      const open = () => {
        if (kind === 'streak') openStreakCal();
        else if (kind === 'xp') openXpDetail();
        else if (kind === 'rank') openRankPreview();
      };
      card.addEventListener('click', open);
      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); }
      });
    });
    $('calPrev')?.addEventListener('click', () => shiftCalMonth(-1));
    $('calNext')?.addEventListener('click', () => shiftCalMonth(1));
    $('streakCalCta')?.addEventListener('click', () => { closeModal($('streakCalModal')); openModal('drill'); });
    $('xpDetailCta')?.addEventListener('click', () => { closeModal($('xpDetailModal')); openModal('drill'); });
    $('xpDetailHowLink')?.addEventListener('click', () => { closeModal($('xpDetailModal')); if (window.CDXpExplainer) window.CDXpExplainer.open(); });
  }

  async function refreshStatData() {
    try { await Promise.all([loadXpSparkline(), loadRankWindow(), loadDuelsStat()]); } catch (e) {}
  }

  // ---------- Streak calendar ----------
  let calCursor = null; // {y, m} — month being viewed
  function calBounds() {
    const now = new Date();
    return {
      minY: now.getFullYear(), minM: now.getMonth() - 11,
      maxY: now.getFullYear(), maxM: now.getMonth()
    };
  }
  function normalizeCalCursor() {
    const now = new Date();
    let y = calCursor ? calCursor.y : now.getFullYear();
    let m = calCursor ? calCursor.m : now.getMonth();
    while (m < 0) { m += 12; y--; }
    while (m > 11) { m -= 12; y++; }
    const b = calBounds();
    const cur = y * 12 + m, lo = b.minY * 12 + b.minM, hi = b.maxY * 12 + b.maxM;
    const clamped = Math.max(lo, Math.min(hi, cur));
    calCursor = { y: Math.floor(clamped / 12), m: ((clamped % 12) + 12) % 12 };
  }
  function shiftCalMonth(dir) {
    normalizeCalCursor();
    calCursor.m += dir;
    normalizeCalCursor();
    renderCal();
  }

  async function openStreakCal() {
    calCursor = null;
    await refreshStatData();
    renderCal();
    openModal('streakCal');
  }

  function renderCal() {
    normalizeCalCursor();
    const grid = $('calGrid');
    if (!grid) return;
    const { y, m } = calCursor;
    const active = buildActiveDays();
    const tKey = todayKey();
    const monthName = new Date(y, m, 1).toLocaleString('en-US', { month: 'long', year: 'numeric' });
    $('calMonthLabel').textContent = monthName;

    const firstDow = new Date(y, m, 1).getDay();
    const daysInMonth = new Date(y, m + 1, 0).getDate();
    let html = ['S', 'M', 'T', 'W', 'T', 'F', 'S']
      .map((d) => `<div class="cal-dow" aria-hidden="true">${d}</div>`).join('');
    for (let i = 0; i < firstDow; i++) html += '<div class="cal-day dim" aria-hidden="true"></div>';
    let monthActive = 0;
    for (let d = 1; d <= daysInMonth; d++) {
      const key = y + '-' + String(m + 1).padStart(2, '0') + '-' + String(d).padStart(2, '0');
      const isActive = active.has(key);
      const isToday = key === tKey;
      if (isActive) monthActive++;
      html += `<div class="cal-day${isActive ? ' on' : ''}${isToday ? ' today' : ''}" role="gridcell" aria-label="${monthName} ${d}${isActive ? ', active' : ', rest day'}${isToday ? ', today' : ''}">`
        + `<span class="dnum">${d}</span><span class="cdot"></span></div>`;
    }
    grid.innerHTML = html;

    // Nav bounds: up to 11 months back, never into the future.
    const b = calBounds();
    const cur = y * 12 + m;
    $('calPrev').disabled = cur <= b.minY * 12 + b.minM;
    $('calNext').disabled = cur >= b.maxY * 12 + b.maxM;

    const streak = (vm.stats && vm.stats.streak) || 0;
    renderStreakHero(active, streak, tKey);
    $('streakCalSummary').innerHTML = `<b style="color:var(--green-2)">${monthActive}</b> active day${monthActive === 1 ? '' : 's'} in ${escHtml(monthName)} · <b style="color:var(--green-2)">${streak}</b>-day streak`;
    // One loud CTA, only when today is still unmarked.
    $('streakCalCta').hidden = active.has(tKey);
  }

  // Streak hero: big count, progress to the next milestone (7 / 30 / 100),
  // longest recorded run, and chain messaging. Display-only — the counting
  // itself lives in CDStreak.touch() and the legacy advanceStreak() paths.
  var STREAK_MILESTONES = [7, 30, 100];
  function longestActiveRun(active) {
    var days = Array.from(active || []).filter(function (k) { return /^\d{4}-\d{2}-\d{2}$/.test(k); }).sort();
    var best = 0, run = 0, prev = null;
    days.forEach(function (k) {
      var d = new Date(k + 'T12:00:00').getTime();
      if (prev !== null && d - prev === 864e5) run += 1;
      else run = 1;
      if (run > best) best = run;
      prev = d;
    });
    return best;
  }
  function renderStreakHero(active, streak, tKey) {
    var hero = $('streakHero');
    if (!hero) return;
    streak = streak || 0;
    var secured = active && active.has(tKey);
    var next = STREAK_MILESTONES.filter(function (m) { return streak < m; })[0] || null;
    var prevMark = 0;
    STREAK_MILESTONES.forEach(function (m) { if (streak >= m) prevMark = m; });
    var span = next ? (next - prevMark) : 1;
    var pct = next ? Math.min(100, Math.max(0, ((streak - prevMark) / span) * 100)) : 100;
    var best = longestActiveRun(active);

    var ticks = (function () {
      var marks = [];
      if (prevMark > 0) marks.push({ m: prevMark, left: 0, hit: true });
      if (next) {
        marks.push({ m: next, left: 100, hit: false });
      } else {
        // Past 100: all milestones hit, spread across the full bar.
        marks = [{ m: 7, left: 0, hit: true }, { m: 30, left: 50, hit: true }, { m: 100, left: 100, hit: true }];
      }
      return marks.map(function (t) {
        var left = Math.max(7, Math.min(93, t.left));
        return '<span class="streak-tick' + (t.hit ? ' hit' : '') + '" style="left:' + left.toFixed(1) + '%">' + t.m + '</span>';
      }).join('');
    })();

    var msg;
    if (streak === 0) {
      msg = secured
        ? '<b>Day one is on the board.</b> Come back tomorrow to start the chain.'
        : 'No chain yet — <b>today is still open.</b> One drill, one lesson, one mission keeps it alive.';
    } else if (secured) {
      msg = next
        ? '<b>Today\'s secured.</b> <span class="chain">' + (next - streak) + ' day' + (next - streak === 1 ? '' : 's') + ' to the ' + next + '-day milestone.</span>'
        : '<b>Today\'s secured.</b> <span class="chain">100 days. Legendary. Don\'t break the chain.</span>';
    } else {
      msg = '<b>Don\'t break the chain.</b> <span class="chain">Today\'s still open — one session keeps it alive.</span>';
    }

    hero.innerHTML =
      '<div class="streak-hero-top">' +
        '<div class="streak-flame' + (streak > 0 ? '' : ' cold') + '" aria-hidden="true">' +
          '<img src="/media/icons/streak-bolt.png?v=20261004b" alt="">' +
        '</div>' +
        '<div class="streak-hero-nums">' +
          '<div class="streak-hero-count">' + streak + '<small>' + (streak === 1 ? 'day' : 'days') + '</small></div>' +
          '<div class="streak-hero-label">Current streak</div>' +
        '</div>' +
        '<div class="streak-hero-best"><strong>' + best + '</strong><span>Longest run</span></div>' +
      '</div>' +
      '<div class="streak-progress" aria-hidden="true">' +
        '<div class="streak-progress-track"><div class="streak-progress-fill" style="width:' + pct.toFixed(1) + '%"></div></div>' +
        '<div class="streak-progress-ticks">' + ticks + '</div>' +
      '</div>' +
      '<p class="streak-msg' + (secured ? '' : ' today-open') + '">' + msg + '</p>';
  }

  // ---------- XP breakdown ----------
  async function openXpDetail() {
    await refreshStatData();
    await renderXpDetail();
    openModal('xpDetail');
  }

  async function renderXpDetail() {
    const rowsBox = $('xpDetailRows');
    if (!rowsBox) return;
    const tKey = todayKey();
    const xpToday = (vm.stats && vm.stats.xpToday) || 0;
    const xpGoal = (vm.stats && vm.stats.xpGoal) || 100;
    $('xpDetailTotal').textContent = xpToday;
    $('xpDetailGoal').textContent = `${xpToday} of ${xpGoal}`;

    // Lifetime total: read fresh from the signed-in user's own doc at open
    // time, so the sheet always shows this uid's number — never a cached,
    // shared, or another user's value.
    try {
      const uid = vm.user && vm.user.uid;
      let lifetime = 0;
      if (uid && window.db) {
        const snap = await window.db.collection('users').doc(uid).get();
        if (snap.exists) lifetime = toNum(snap.data().totalPoints, 0);
      }
      $('xpDetailLifetime').textContent = lifetime.toLocaleString('en-US');
    } catch (e) { /* keep the 0 fallback */ }

    // Only banked sessions itemize here: their XP is inside xpToday, so the
    // rows (game XP) + the grouped rest (xpToday - gameXp) sum to the total.
    // Replays don't re-bank — they still count on the leaderboard.
    const sessions = (vm.gameSessions || [])
      .filter((s) => s.key === tKey && s.xp > 0 && s.bankedDaily)
      .sort((a, b) => b.ts - a.ts);
    const gameXp = sessions.reduce((sum, s) => sum + s.xp, 0);
    const rest = Math.max(0, xpToday - gameXp);

    if (xpToday <= 0) {
      // On-brand empty state: the signal is quiet, not broken.
      rowsBox.innerHTML = `
        <div class="xp-empty">
          <div class="xp-empty-ic"><i class="fas fa-satellite-dish" aria-hidden="true"></i></div>
          <p><strong>No signal decoded yet today.</strong></p>
          <p>Your first points of the day are one drill away.</p>
        </div>`;
      $('xpDetailCta').hidden = false;
      return;
    }
    $('xpDetailCta').hidden = true;

    let html = '';
    sessions.forEach((s) => {
      const when = s.ts ? s.ts.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : '';
      const scoreBit = (typeof s.score === 'number') ? ` · score ${s.score}` : '';
      html += `
        <div class="xp-row">
          <div class="xp-ic"><i class="fas fa-gamepad" aria-hidden="true"></i></div>
          <div class="xp-main">
            <div class="xp-name">${escHtml(prettyGameName(s.game))}</div>
            <div class="xp-sub">${escHtml(when)}${escHtml(scoreBit)}</div>
          </div>
          <div class="xp-pts">+${s.xp} XP</div>
        </div>`;
    });
    if (rest > 0) {
      // Drills/lessons/challenges write totals, not itemized events —
      // grouped honestly rather than faked per-item.
      html += `
        <div class="xp-row">
          <div class="xp-ic"><i class="fas fa-list-check" aria-hidden="true"></i></div>
          <div class="xp-main">
            <div class="xp-name">Drills · lessons · challenges</div>
            <div class="xp-sub">Practice XP banked today</div>
          </div>
          <div class="xp-pts">+${rest} XP</div>
        </div>`;
    }
    rowsBox.innerHTML = html;
  }

  // ---------- Rank preview ----------
  async function openRankPreview() {
    await refreshStatData();
    renderRankPreview();
    openModal('rankPreview');
  }

  function lbRowHtml(r, rankNum, you) {
    return `
      <div class="lb-row${you ? ' you' : ''}${rankNum === 1 ? ' top1' : ''}">
        <div class="lb-rank">${rankNum}</div>
        <div class="lb-name">${escHtml(r.name)}${you ? ' · you' : ''}</div>
        <div class="lb-xp">${r.xp} XP</div>
      </div>`;
  }

  function renderRankPreview() {
    const box = $('rankPreviewRows');
    if (!box) return;
    const rows = vm.lbRows || [];
    const at = (typeof vm.lbUserIdx === 'number') ? vm.lbUserIdx : -1;
    const uid = vm.user && vm.user.uid;
    $('rankPreviewSub').textContent = rows.length
      ? `${rows.length} decoder${rows.length === 1 ? '' : 's'} on the board this week`
      : 'Top decoders, live.';

    if (!rows.length) {
      box.innerHTML = `<div class="lb-note">The board is quiet this week.<br>Be the first signal on it — <a href="/arcade.html" style="color:var(--green);font-weight:700">run a drill</a>.</div>`;
      return;
    }

    let html = '';
    const top = rows.slice(0, 5);
    top.forEach((r, i) => { html += lbRowHtml(r, i + 1, r.id === uid); });

    if (at >= 5) {
      // You're ranked but outside the top 5: show your neighborhood.
      html += '<div class="lb-ellipsis" aria-hidden="true">···</div>';
      const lo = Math.max(0, at - 1), hi = Math.min(rows.length - 1, at + 1);
      for (let i = lo; i <= hi; i++) html += lbRowHtml(rows[i], i + 1, rows[i].id === uid);
    } else if (at < 0) {
      html += `<div class="lb-note">You're unranked this week — every game you play puts XP on this board.</div>`;
    }
    box.innerHTML = html;
  }

  console.log('[Dashboard] Script loaded.');
})();
