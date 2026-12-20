/* ============================================================================
   darkroom.js — Cameras Decoded "Darkroom" page controller.
   Renders the skill tree from skill-trees-data.js against the signed-in
   user's Firestore progress (userSkills/{uid}).

   DEEP LINKS (the routing contract — drills/quizzes/lessons link back here):
     darkroom.html#skill=<skillId>    → opens that skill's detail sheet
     darkroom.html#branch=<branchId>  → scrolls to that branch
     darkroom.html?track=<treeId>     → opens a specific track (future tracks)

   TODO (integrator): confirm ROUTES below match the real lesson/drill URLs.
   ============================================================================ */

const ROUTES = {
  login:  '/login.html',
};

let ACTIVE_TREE = 'photo-foundations';
let PROGRESS = {};          // { [skillId]: { xp, lessonsDone[] } } — from Firestore
let skillMap = {};
let firstRenderDone = false;
let myTier = null;          // 'pro' | 'free' — read once per session
let lastSkillData = null;   // latest userSkills snapshot (for the wall nudge)
let lastUid = null;

/* ---------- small helpers ---------- */
function pipsHTML(lvl){
  return '<span class="dr-pips" aria-hidden="true">' +
    [1,2,3,4,5].map(i=>'<i class="'+(i<=lvl?'f':'')+'"></i>').join('') + '</span>';
}
const CHECK_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12.5l5 5L20 6.5"/></svg>';
const TRACK_LABEL = { 'photo-foundations': 'Photography' };
const toastEl = () => document.getElementById('toast');
let toastT = null;
function showToast(msg){
  const toast = toastEl();
  toast.textContent = msg; toast.classList.add('show');
  clearTimeout(toastT); toastT = setTimeout(()=>toast.classList.remove('show'), 2300);
}

/* ---------- boot: track param → auth → progress subscription ---------- */
function applyTrackParam(){
  const t = new URLSearchParams(location.search).get('track');
  if (t && TREE_ORDER.includes(t)) ACTIVE_TREE = t;
}

function boot(){
  applyTrackParam();
  renderSwitcherShell(); // render track pills immediately (no progress needed)

  if (!window.firebase || !firebase.auth || !firebase.firestore){
    showFatal('Could not reach our servers. Check your connection and reload.');
    return;
  }
  firebase.auth().onAuthStateChanged(user => {
    if (!user){
      // Signed-out users don't see the Darkroom — straight to login,
      // back here after (deep link preserved).
      try { sessionStorage.setItem('cd_post_login_redirect', location.pathname + location.search + location.hash); } catch(e){}
      location.replace('/login.html');
      return;
    }
    if (window.CDLearn) CDLearn.prefetchTier();
    // Tier for the wall nudge (one read; the learn engine keeps its own copy).
    firebase.firestore().collection('users').doc(user.uid).get()
      .then(s => { myTier = (s.exists && s.data().tier) || 'free'; maybeWallNudge(); })
      .catch(() => { myTier = 'free'; maybeWallNudge(); });
    subscribeProgress(user.uid);
  });
}

function subscribeProgress(uid){
  const db = firebase.firestore();
  db.collection('userSkills').doc(uid).onSnapshot(snap => {
    const data = snap.data() || {};
    const next = {};
    Object.entries(data.skills || {}).forEach(([id, v]) => {
      if (v && typeof v.xp === 'number')
        next[id] = { xp: v.xp, lessonsDone: Array.isArray(v.lessonsDone) ? v.lessonsDone : [] };
    });
    PROGRESS = next;
    lastSkillData = data; lastUid = uid;
    renderAll();
    if (!firstRenderDone){ firstRenderDone = true; applyHash(); }
    maybeWallNudge();
  }, () => {
    // Firestore read failed (offline/rules) — render the tree unlocked-only
    // rather than a dead page; progress syncs when the read succeeds.
    showToast('Progress is offline right now — showing the path.');
    renderAll();
    if (!firstRenderDone){ firstRenderDone = true; applyHash(); }
  });
}

/* ---------- wall nudge: free user finishes every free Darkroom lesson ----------
   Fires once (localStorage fast-flag + userSkills.wallNudgeSent for
   cross-device). Runs after each progress snapshot and after the tier
   read, so ordering between the two async sources can't strand it. */
const WALL_NUDGE_LS = 'cd_wall_nudge_sent';
function maybeWallNudge(){
  if (!myTier || myTier === 'pro' || !lastSkillData || !lastUid) return;
  if (!window.CDLearn || typeof CDLearn.isFreeSkill !== 'function') return;
  let sent = false;
  try { sent = localStorage.getItem(WALL_NUDGE_LS) === '1'; } catch(e){}
  if (sent || lastSkillData.wallNudgeSent) return;
  const freeIds = Object.keys(skillMap).filter(id => CDLearn.isFreeSkill(id));
  if (!freeIds.length) return;
  // 'core' is the lesson-completion key banked by darkroom-learn.js
  const done = freeIds.every(id => {
    const ld = (PROGRESS[id] && PROGRESS[id].lessonsDone) || [];
    return ld.indexOf('core') !== -1;
  });
  if (!done) return;
  try { localStorage.setItem(WALL_NUDGE_LS, '1'); } catch(e){}
  firebase.firestore().collection('userSkills').doc(lastUid)
    .set({ wallNudgeSent: true, updatedAt: firebase.firestore.FieldValue.serverTimestamp() }, { merge: true })
    .catch(() => {});
  if (window.CDNotifs && typeof CDNotifs.notify === 'function') {
    CDNotifs.notify({
      title: 'You\u2019ve mastered the mechanics',
      body: 'Every free Darkroom lesson is decoded — Composition and beyond is Pro.',
      href: '/pro-checkout.html',
      kind: 'wall-nudge'
    });
  }
  // Proactive wall, once ever: the sheet itself opens at the free ceiling.
  // Delayed so the lesson celebration breathes first. Same once-ever guards
  // as the nudge above (localStorage + Firestore wallNudgeSent).
  if (window.CDPaywall && CDPaywall.ctx) {
    setTimeout(function(){ CDPaywall.show(CDPaywall.ctx.ceiling); }, 2000);
  }
}

/* ---------- fatal ---------- */
function showFatal(msg){
  const el = document.getElementById('fatal');
  el.textContent = msg; el.hidden = false;
  document.getElementById('darkroomMain').hidden = true;
}

/* ---------- deep links ---------- */
function applyHash(){
  const h = location.hash || '';
  let m = h.match(/skill=([a-z0-9-]+)/i);
  if (m && skillMap[m[1]]){ openSheet(m[1]); return; }
  m = h.match(/branch=([a-z0-9-]+)/i);
  if (m){
    const el = document.getElementById('branch-' + m[1]);
    if (el) setTimeout(() => el.scrollIntoView({ behavior:'smooth', block:'start' }), 60);
  }
}
window.addEventListener('hashchange', applyHash);

/* ---------- track switcher ---------- */
function renderSwitcherShell(){
  renderSwitcher();
}
function renderSwitcher(){
  const el = document.getElementById('switcher');
  if (!el) return;
  let pill = el.querySelector('.dr-pill');
  if (!pill){
    pill = document.createElement('span');
    pill.className = 'dr-pill'; pill.setAttribute('aria-hidden','true');
    el.appendChild(pill);
  }
  TREE_ORDER.forEach(id => {
    let btn = el.querySelector('[data-tree="'+id+'"]');
    if (!btn){
      btn = document.createElement('button');
      btn.dataset.tree = id;
      btn.textContent = TRACK_LABEL[id] || SKILL_TREES[id].name;
      btn.addEventListener('click', () => {
        if (id === ACTIVE_TREE) return;
        ACTIVE_TREE = id;
        const url = new URL(location.href);
        url.searchParams.set('track', ACTIVE_TREE);
        history.replaceState(null, '', url);
        renderAll();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
      el.appendChild(btn);
    }
    btn.setAttribute('aria-pressed', id === ACTIVE_TREE ? 'true' : 'false');
  });
  const soon = document.getElementById('soonLine');
  if (soon) soon.innerHTML = 'More tracks soon \u2014 <span>' +
    COMING_SOON.map(c => c.name).join(' \u00b7 ') + '</span>';
  positionTrackPill();
}
function positionTrackPill(){
  const el = document.getElementById('switcher');
  if (!el) return;
  const pill = el.querySelector('.dr-pill');
  const btn = el.querySelector('[data-tree="'+ACTIVE_TREE+'"]');
  if (!pill || !btn) return;
  requestAnimationFrame(() => {
    pill.style.width = btn.offsetWidth + 'px';
    pill.style.transform = 'translate(' + btn.offsetLeft + 'px,-50%)';
  });
}
window.addEventListener('resize', positionTrackPill);

/* ---------- main render ---------- */
function renderAll(){
  const tree = SKILL_TREES[ACTIVE_TREE];
  skillMap = indexTree(tree);
  renderSwitcher();

  let totalXp = 0, mastered = 0, unlocked = 0, totalSkillXp = 0;
  const branchData = tree.branches.map(branch => {
    const states = branch.skills.map(s => ({ skill: { ...s, branch }, ...deriveState(s, PROGRESS) }));
    states.forEach(({skill, xp, state}) => {
      totalXp += xp; totalSkillXp += skill.xp;
      if (state==='mastered') mastered++;
      if (state!=='locked') unlocked++;
    });
    return { branch, states };
  });
  const pctComplete = totalSkillXp ? Math.round(totalXp / totalSkillXp * 100) : 0;
  const statline =
    '<p class="dr-statline"><span><b>'+totalXp.toLocaleString()+'</b> Skill XP</span>' +
    '<span class="sep">\u00b7</span><span><b>'+mastered+'</b> mastered</span>' +
    '<span class="sep">\u00b7</span><span><b>'+unlocked+'</b> unlocked</span>' +
    '<span class="sep">\u00b7</span><span><b>'+pctComplete+'%</b> complete</span></p>';

  /* up-next: first available skill, else lowest-level in-progress */
  let upNext = null;
  outer: for (const {states} of branchData) for (const st of states){
    if (st.state === 'available'){ upNext = st; break outer; }
  }
  if (!upNext){
    let best = null;
    for (const {states} of branchData) for (const st of states){
      if (st.state === 'in-progress' && (!best || st.lvl < best.lvl)) best = st;
    }
    upNext = best;
  }
  const upEl = document.getElementById('upnext');
  if (upNext){
    const { skill } = upNext;
    upEl.innerHTML =
      '<p class="dr-kick"><i></i>UP NEXT</p>' +
      '<h2>'+skill.name+'</h2>' +
      '<p class="dr-desc">'+skill.desc+'</p>' +
      '<div class="dr-meta"><span><b>'+skill.lessons+'</b> LESSONS</span>' +
      '<span><b>+'+skill.xp+'</b> SKILL XP</span>' +
      '<span>'+skill.branch.name.toUpperCase()+'</span></div>' +
      '<div class="dr-bar"><i style="width:'+pctComplete+'%"></i></div>' +
      statline +
      '<button class="dr-sigbtn" id="upNextBtn">Continue</button>';
    document.getElementById('upNextBtn').addEventListener('click', () => openSheet(skill.id));
  } else {
    upEl.innerHTML =
      '<p class="dr-kick"><i></i>UP NEXT</p>' +
      '<h2>Tree complete \u2014 legendary.</h2>' +
      '<div class="dr-bar"><i style="width:'+pctComplete+'%"></i></div>' + statline;
  }

  /* branch jump row */
  const jump = document.getElementById('jumpNav');
  if (jump){
    jump.innerHTML = branchData.map(({branch}, i) =>
      '<a href="#branch-'+branch.id+'" data-branch="'+branch.id+'"'+(i===0?' class="on"':'')+'>'+branch.name+'</a>').join('');
    jump.querySelectorAll('a').forEach(a => a.addEventListener('click', e => {
      e.preventDefault();
      const el = document.getElementById('branch-' + a.dataset.branch);
      if (el) el.scrollIntoView({ behavior:'smooth', block:'start' });
    }));
  }

  /* branches */
  const treeEl = document.getElementById('tree');
  treeEl.innerHTML = '';
  branchData.forEach(({ branch, states }) => {
    const done = states.filter(x => x.lvl >= UNLOCK_AT).length;
    const hasLocked = states.some(x => x.state === 'locked');
    const sec = document.createElement('section');
    sec.className = 'dr-branch';
    sec.id = 'branch-' + branch.id;   // deep-link target: #branch=<id>
    sec.innerHTML =
      '<div class="dr-banner">' +
        '<img src="/'+branch.banner+'" alt="" loading="lazy" onerror="this.remove()">' +
        '<div class="dr-bt"><h3>'+branch.name+'</h3><p>'+branch.tagline+'</p></div>' +
      '</div>' +
      '<div class="dr-bcount"><span class="n"><b>'+done+' of '+branch.skills.length+'</b> complete</span>' +
      '<span class="dr-bar"><i style="width:'+Math.round(done/branch.skills.length*100)+'%"></i></span>' +
      (hasLocked ? '<svg class="dr-lock" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>' : '') +
      '</div>' +
      '<div class="dr-nodes"></div>';
    const nodesEl = sec.querySelector('.dr-nodes');
    states.forEach(({ skill, state, xp, lvl }, ix) => {
      const row = document.createElement('div');
      const cls = state === 'locked' ? 'locked'
        : state === 'available' ? 'avail'
        : lvl >= UNLOCK_AT ? 'done' : 'prog';
      row.className = 'dr-node ' + (ix % 2 ? 'r' : 'l') + ' ' + cls;
      const isUpNext = upNext && skill.id === upNext.skill.id;
      const icon = lvl >= UNLOCK_AT
        ? CHECK_SVG : (ICONS[skill.icon] || ICONS.camera);
      const crown = state === 'mastered' ? '<span class="dr-crown">'+ICONS.crown+'</span>' : '';
      let tx = '';
      if (state === 'available')
        tx = '<span class="dr-state">'+(isUpNext ? 'UP NEXT' : 'AVAILABLE')+'</span>' +
             '<h4>'+skill.name+'</h4>' +
             '<span class="dr-m"><span>'+skill.lessons+' LESSONS \u00b7 +'+skill.xp+' XP</span></span>';
      else if (state === 'locked')
        tx = '<h4>'+skill.name+'</h4>';
      else
        tx = '<h4>'+skill.name+'</h4>' +
             '<span class="dr-m"><span>'+(state === 'mastered' ? 'MASTERED' : 'LV '+lvl)+'</span>' +
             pipsHTML(lvl) + '</span>';
      row.innerHTML =
        '<button class="dr-disc" data-state="'+state+'" data-skill="'+skill.id+'" ' +
          'aria-label="'+skill.name+' \u2014 '+state+', level '+lvl+'">' + icon + crown + '</button>' +
        '<span class="dr-tx">'+tx+'</span>';
      nodesEl.appendChild(row);
    });
    treeEl.appendChild(sec);
  });
  observeBranches();
}

/* jump-row active state follows the branch in view */
let branchObserver = null;
function observeBranches(){
  if (branchObserver) branchObserver.disconnect();
  const jump = document.getElementById('jumpNav');
  if (!jump || !('IntersectionObserver' in window)) return;
  branchObserver = new IntersectionObserver(entries => {
    entries.forEach(en => {
      if (!en.isIntersecting) return;
      const id = en.target.id.replace('branch-','');
      jump.querySelectorAll('a').forEach(a =>
        a.classList.toggle('on', a.dataset.branch === id));
    });
  }, { rootMargin: '-30% 0px -60% 0px' });
  document.querySelectorAll('.dr-branch').forEach(s => branchObserver.observe(s));
}

/* ---------- detail sheet ---------- */
const scrim = () => document.getElementById('scrim');
let lastFocus = null;
/* Bridges: each skill's theory lesson in the Field Manual (Learn audit, 2026-10-14).
   Free skills point at free chapters; Pro skills at their Pro chapters. */
const THEORY = {
  'camera-basics':   { lesson: 'ch02-camera-settings',    title: 'Camera Settings' },
  'exposure-triangle': { lesson: 'ch03-exposure',         title: 'Exposure Triangle' },
  'metering':        { lesson: 'ch03-exposure',           title: 'Exposure Triangle' },
  'focus':           { lesson: 'ch03-focus',              title: 'Focus Demystified' },
  'aperture':        { lesson: 'ch03-exposure',           title: 'Exposure Triangle' },
  'shutter':         { lesson: 'ch03-exposure',           title: 'Exposure Triangle' },
  'iso':             { lesson: 'ch03-exposure',           title: 'Exposure Triangle' },
  'exp-comp':        { lesson: 'ch03-exposure',           title: 'Exposure Triangle' },
  'manual-mode':     { lesson: 'ch03-mode-dial',         title: 'Mode Dial Explained' },
  'thirds':          { lesson: 'ch04-photography-basics', title: 'Photography Basics' },
  'leading-lines':   { lesson: 'ch04-photography-basics', title: 'Photography Basics' },
  'framing':         { lesson: 'ch04-photography-basics', title: 'Photography Basics' },
  'seeing-light':    { lesson: 'ch04-photography-basics', title: 'Photography Basics' },
  'neg-space':       { lesson: 'ch04-photography-basics', title: 'Photography Basics' },
  'white-balance':   { lesson: 'ch04-picture-profiles',   title: 'Picture Profiles' },
  'color-temp':      { lesson: 'ch04-picture-profiles',   title: 'Picture Profiles' },
  'color-harmony':   { lesson: 'ch04-creative-looks',     title: 'Creative Looks' },
  'golden-hour':     { lesson: 'ch04-lowlight',           title: 'Lowlight Shooting' },
  'portraits':       { lesson: 'ch04-photography-basics', title: 'Photography Basics' },
  'long-exposure':   { lesson: 'ch04-lowlight',           title: 'Lowlight Shooting' },
  'night':           { lesson: 'ch04-lowlight',           title: 'Lowlight Shooting' },
  'street':          { lesson: 'ch04-photography-basics', title: 'Photography Basics' },
  'editing':         { lesson: 'ch04-creative-looks',     title: 'Creative Looks' }
};

function openSheet(skillId){
  const s = skillMap[skillId];
  if (!s) return;
  // The paywall IS the locked state: a free user tapping a Pro-branch node
  // meets the wall on the first tap — no intermediate sheet. Tier must be
  // known ('free'); Pro users and the tier-loading window keep the old path
  // (gated() in darkroom-learn.js resolves their tier before deciding).
  if (window.CDLearn && !CDLearn.isFreeSkill(skillId) && myTier === 'free' &&
      window.CDPaywall && CDPaywall.ctx) {
    CDPaywall.show(CDPaywall.ctx.darkroom);
    return;
  }
  // Always reopen on the sheet home — never a stale lesson/drill screen from
  // a previous visit (X-out mid-lesson then tapping another node).
  const sl = document.getElementById('sheetLearn'), sh = document.getElementById('sheetHome');
  if (sl) { sl.hidden = true; sl.innerHTML = ''; }
  if (sh) sh.hidden = false;
  const { state, xp, lvl } = deriveState(s, PROGRESS);
  lastFocus = document.activeElement;
  document.getElementById('sheetKick').textContent = s.branch.name.toUpperCase();
  document.getElementById('sheetTitle').textContent = s.name;
  document.getElementById('sheetDesc').textContent = s.desc;
  document.getElementById('sheetLessons').textContent = s.lessons;
  document.getElementById('sheetSkillXp').textContent = '+' + s.xp;
  const dependents = Object.values(skillMap)
    .filter(x => x.requires.includes(s.id)).map(x => x.name.toUpperCase());
  document.getElementById('sheetUnlocks').textContent =
    dependents.length ? dependents.join(' \u00b7 ') : '\u2014';
  /* bridge back to the theory (Learn audit, 2026-10-14) */
  const thEl = document.getElementById('sheetTheory');
  if (thEl) {
    const th = THEORY[skillId];
    if (th) {
      thEl.hidden = false;
      thEl.href = '/field-manual.html?lesson=' + th.lesson;
      thEl.textContent = 'The theory — Field Manual: ' + th.title + ' →';
    } else thEl.hidden = true;
  }
  const nt = nextThreshold(xp);
  document.getElementById('sheetLvl').textContent =
    'LV ' + lvl + ' \u00b7 ' + state.replace('-',' ').toUpperCase() +
    (nt && state !== 'locked' ? ' \u00b7 ' + (nt.xp-xp) + ' XP TO LV ' + nt.level : '');
  const prevXp = lvl === 0 ? 0 : LEVELS[lvl-1].xp;
  const frac = nt ? Math.min(1,(xp-prevXp)/(nt.xp-prevXp)) : 1;
  document.getElementById('sheetXpFill').style.width = (frac*100).toFixed(0)+'%';
  const locked = state === 'locked';
  const btnLesson = document.getElementById('btnLesson');
  const btnDrill = document.getElementById('btnDrill');
  // Reset labels (a previous locked sheet may have repurposed them).
  btnLesson.textContent = 'Start lesson';
  btnDrill.textContent = 'Practice drill';
  btnDrill.style.display = '';
  if (locked) {
    // Explicit unlock path: per-prerequisite XP progress + how to earn it.
    const needXp = LEVELS[UNLOCK_AT - 1].xp;
    const unmet = s.requires.filter(id => levelFor(xpOf(PROGRESS, id)) < UNLOCK_AT);
    const rows = unmet.map(id => {
      const ps = skillMap[id], pxp = xpOf(PROGRESS, id), plvl = levelFor(pxp);
      const pct = Math.min(100, Math.round(pxp / needXp * 100));
      return '<div class="unlock-row"><div class="unlock-top"><b>' + ps.name + '</b>' +
        '<span>Level ' + plvl + ' · ' + pxp + '/' + needXp + ' XP</span></div>' +
        '<div class="dr-xpbar"><i style="width:' + pct + '%"></i></div></div>';
    }).join('');
    // Plain-words unlock path: exactly what stands between the user and this
    // node, so nobody has to do XP math. (Drills pay a flat +10/day now —
    // no hidden score gate — so the count is exact.)
    function unlockPathLine(){
      const pid = unmet[0], p = skillMap[pid], pxp = xpOf(PROGRESS, pid);
      const pLessons = (PROGRESS[pid] && PROGRESS[pid].lessonsDone) || [];
      const left = needXp - pxp;
      if (!pLessons.length){
        const d = Math.max(0, Math.ceil((left - 20) / 10));
        return 'Complete the <b>' + p.name + '</b> lesson (+20 XP)' +
          (d > 0 ? ', then <b>' + d + ' daily drill' + (d === 1 ? '' : 's') + '</b>' : '') +
          ' to unlock.';
      }
      const d = Math.max(1, Math.ceil(left / 10));
      return '<b>' + d + ' more daily drill' + (d === 1 ? '' : 's') + '</b> to unlock.';
    }
    document.getElementById('sheetReq').innerHTML =
      '<span class="unlock-head">Locked — earn XP in:</span>' + rows +
      '<span class="unlock-path">' + unlockPathLine() + '</span>' +
      '<span class="unlock-how">How to earn XP: lesson <b>+20 XP</b> · daily drill <b>+10 XP</b></span>' +
      '<button type="button" class="xpx-inline-link" id="unlockXpLink">How XP works &rarr;</button>';
    const xpLink = document.getElementById('unlockXpLink');
    if (xpLink) xpLink.onclick = () => { if (window.CDXpExplainer) window.CDXpExplainer.open(); };
    const first = skillMap[unmet[0]];
    btnLesson.textContent = 'Train ' + first.name;
    btnLesson.disabled = false;
    btnLesson.onclick = () => { openSheet(unmet[0]); };
    btnDrill.style.display = 'none';
    // PRO pill reflects the prerequisite being trained, not this skill.
    if (window.CDLearn) CDLearn.decorateButtons(unmet[0]);
  } else {
    const reqNames = s.requires.map(id => skillMap[id].name);
    document.getElementById('sheetReq').innerHTML = s.requires.length
      ? 'Requires: <b>'+reqNames.join('</b>, <b>')+'</b> (each at level '+UNLOCK_AT+'+)'
      : 'Starting skill — no prerequisites. Worth <b>'+s.xp+' XP</b> across '+s.lessons+' lessons.';
    btnLesson.disabled = false;
    btnDrill.disabled = false;
    // Start lesson / Practice drill: inline cinematic lesson & drill inside
    // the sheet — no redirects, Darkroom look throughout.
    btnLesson.onclick = () => { if (window.CDLearn) CDLearn.openLesson(s.id); };
    btnDrill.onclick  = () => { if (window.CDLearn) CDLearn.openDrill(s.id); };
    // PRO pill on the buttons for non-Pro users (lessons & drills are Pro).
    if (window.CDLearn) CDLearn.decorateButtons(s.id);
  }
  const sc = scrim();
  sc.classList.add('open');
  sc.setAttribute('aria-hidden','false');
  document.body.style.overflow = 'hidden';
  setTimeout(()=>document.getElementById('sheetClose').focus(), 40);
}
function closeSheet(){
  const sc = scrim();
  sc.classList.remove('open');
  sc.setAttribute('aria-hidden','true');
  document.body.style.overflow = '';
  if (lastFocus && lastFocus.focus) try{ lastFocus.focus(); }catch(e){}
  // Clear a #skill= deep link when the sheet closes so back-button feels right.
  if (/skill=/.test(location.hash)) history.replaceState(null, '', location.pathname + location.search);
}

document.addEventListener('DOMContentLoaded', () => {
  document.getElementById('tree').addEventListener('click', e => {
    const btn = e.target.closest('.dr-disc');
    if (!btn) return;
    const s = skillMap[btn.dataset.skill];
    // Locked skills open the sheet too — it explains the XP needed and how to earn it.
    openSheet(s.id);
  });
  document.getElementById('sheetClose').addEventListener('click', closeSheet);
  scrim().addEventListener('click', e => { if (e.target === scrim()) closeSheet(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && scrim().classList.contains('open')) closeSheet(); });
  boot();
});
