// /scripts/bottom-nav.js
// Shared mobile bottom navigation — site-wide (dashboard + all master-loader pages).
// Self-injects its own <style> + DOM. Namespaced .cd-* — do not override externally.
//
// Opt-outs:
//   <body data-no-bottomnav>       — disable per page
//   window.__BOTTOMNAV_DISABLED    — disable at runtime
//   /login.html, /signup.html      — auto-skipped
//
// Exposes window.BottomNav = { updateBadges(user), close, setRole(role) } for callers.

(function () {
  'use strict';

  // ---------- guards ----------
  if (window.__CDBottomNav) {
    console.log('[BottomNav] already loaded — skipping');
    return;
  }
  if (window.__BOTTOMNAV_DISABLED) {
    console.log('[BottomNav] disabled by window flag');
    return;
  }
  if (document.body && document.body.hasAttribute('data-no-bottomnav')) {
    console.log('[BottomNav] disabled by data-no-bottomnav');
    return;
  }

  var path = (location.pathname || '').toLowerCase();
  if (path.endsWith('/login.html') || path.endsWith('/signup.html') ||
      path.endsWith('login.html') || path.endsWith('signup.html')) {
    console.log('[BottomNav] skipped on auth page');
    return;
  }

  // ---------- icons (inline SVG, no FontAwesome dependency) ----------
  function svg(inner) {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
           'stroke-width="2" stroke-linecap="round" stroke-linejoin="round" ' +
           'aria-hidden="true">' + inner + '</svg>';
  }
  var ICONS = {
    home:     svg('<path d="M3 11l9-8 9 8"/><path d="M5 10v10h14V10"/>'),
    journey:  svg('<path d="M4 19c4-1 5-8 9-9s7 1 7-4"/><circle cx="4" cy="19" r="1.6" fill="currentColor"/><circle cx="20" cy="6" r="1.6" fill="currentColor"/>'),     arena:    svg('<path d="M9 3l1.6 7.2M15 3l-1.6 7.2"/><circle cx="12" cy="14.2" r="4.2"/>'),
    practice: svg('<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3.5"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>'),
    library:  svg('<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="12" cy="12" r="3.5"/>'),
    more:     svg('<circle cx="5" cy="12" r="1.5" fill="currentColor"/><circle cx="12" cy="12" r="1.5" fill="currentColor"/><circle cx="19" cy="12" r="1.5" fill="currentColor"/>'),
    bolt:     svg('<path d="M13 2 5 14h7l-1 8 8-12h-7l1-8z"/>'),
    zap:      svg('<path d="M13 2 5 14h7l-1 8 8-12h-7l1-8z"/>'),
    quiz:     svg('<circle cx="12" cy="12" r="9"/><path d="M9.5 9.3a2.6 2.6 0 1 1 3.7 2.4c-.8.4-1.2.9-1.2 1.9"/><circle cx="12" cy="17.2" r="1.1" fill="currentColor" stroke="none"/>'),
    darkroom: svg('<circle cx="12" cy="12" r="9"/><path d="M12 3v9l7.8-4.5M21 12h-9l7.8 4.5M12 21v-9l-7.8 4.5M3 12h9l-7.8-4.5"/>'),
    camera:   svg('<rect x="3" y="7" width="18" height="13" rx="2"/><circle cx="12" cy="13" r="3.5"/><path d="M8 7l1.5-2.5h5L16 7"/>'),
    mic:      svg('<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 19v3"/>'),
    comm:     svg('<path d="M21 11.5a8.4 8.4 0 0 1-9 8.4 9 9 0 0 1-3.9-.9L3 20.5l1.5-4.7A8.4 8.4 0 0 1 3 11.5 8.4 8.4 0 0 1 12 3a8.4 8.4 0 0 1 9 8.5z"/>'),
    brain:    svg('<path d="M9 3a3 3 0 0 0-3 3v1a3 3 0 0 0 0 6v1a3 3 0 0 0 3 3h1a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2z"/><path d="M15 3a3 3 0 0 1 3 3v1a3 3 0 0 1 0 6v1a3 3 0 0 1-3 3h-1a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/>'),
    user:     svg('<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-6.5 8-6.5s8 2.5 8 6.5"/>'),
    users:    svg('<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.5 3-5.5 6.5-5.5s6.5 2 6.5 5.5"/><circle cx="17" cy="9" r="2.8"/><path d="M16.5 14.7c2.8.4 5 2.1 5 5.3"/>'),
    building: svg('<path d="M4 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16"/><path d="M2 21h20"/><path d="M9 7h2M9 11h2M9 15h2"/>'),
    exit:     svg('<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="M16 17l5-5-5-5M21 12H9"/>'),
    trophy:   svg('<path d="M7 4h10v5a5 5 0 0 1-10 0z"/><path d="M7 5H4a3 3 0 0 0 3 5M17 5h3a3 3 0 0 1-3 5M12 14v4M8 21h8M9 18h6"/>'),
    gamepad:  svg('<rect x="2" y="7" width="20" height="11" rx="5"/><path d="M7 11v4M5 13h4"/><circle cx="15.5" cy="11.5" r="1" fill="currentColor"/><circle cx="18" cy="14" r="1" fill="currentColor"/>'),
    manual:   svg('<path d="M12 6c-2-1.5-4.5-2-8-2v14c3.5 0 6 .5 8 2 2-1.5 4.5-2 8-2V4c-3.5 0-6 .5-8 2z"/><path d="M12 6v14"/>'),
    guide:    svg('<path d="M6 3h12v18l-6-4.2L6 21z"/>'),
    gift:     svg('<path d="M3 8h18v4H3z"/><path d="M5 12v9h14v-9"/><path d="M12 8v13"/><path d="M12 8c-4 0-4.6-4-2.8-4.7C11 2.7 12 4.5 12 8z"/><path d="M12 8c4 0 4.6-4 2.8-4.7C13 2.7 12 4.5 12 8z"/>'),
    download: svg('<path d="M12 3v12"/><path d="M6 11l6 6 6-6"/><path d="M4 21h16"/>'),
    bulb:     svg('<path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-4 10.5c.8.7 1 1.5 1 2.5h6c0-1 .2-1.8 1-2.5A6 6 0 0 0 12 3z"/>'),
    close:    svg('<path d="M6 6l12 12M18 6 6 18"/>')
  };

  // ---------- routes ----------
  var TABS = [
    { id: 'home',     label: 'Dash',     href: '/operator-dashboard.html', icon: 'home' },
    { id: 'learn',    label: 'Learn',    href: '/learn.html',              icon: 'manual' },
    { id: 'journey',  label: 'Arena',     href: '/missions.html',            icon: 'arena', king: true },
    { id: 'signal',   label: 'Signal',   href: '/feed.html',               icon: 'comm' },
    { id: 'more',     label: 'More',     sheet: 'more',                    icon: 'more' }
  ];

  var SHEETS = {
    more: {
      title: 'More',
      titleArt: '/custom-site-titles/more.png?v=20261110a',
      sub: 'Secondary destinations.',
      rows: [
        { href: '/profile.html',          icon: 'user',   title: 'Profile',      sub: 'Account and settings' },
        { href: '/snapshot-library.html', icon: 'camera', title: 'Snapshots',    sub: 'Your saved cards' },
        { header: 'Create' },
        { href: '/shoot-lab.html',          icon: 'practice', title: 'Shoot Lab', sub: 'Nail the exposure triangle' },
        { href: '/darkroom-lab.html',          icon: 'sliders', title: 'Develop Lab', sub: 'Pro photo editor' },
        { href: '/clip-lab.html',             icon: 'camera',  title: 'Clip Lab',   sub: 'Trim, caption, finish clips' },
        { href: '/ai-workbench.html',         icon: 'brain',  title: 'AI Workbench', sub: 'Smart tools' },
        { header: 'Learn' },
        { href: '/ask.html',                icon: 'quiz',   title: 'Ask CD',     sub: 'Ask a camera question · Answered from the checked library' },
        { href: '/protocols.html',       icon: 'library', title: 'Protocols',   sub: 'Training archive' },
        { href: '/podcast.html',            icon: 'mic',    title: 'Podcast',    sub: 'The Cameras Decoded Podcast' },
        { header: 'Community' },
        { action: 'install',              icon: 'download', title: 'Install the app', sub: 'Add Cameras Decoded to your Home Screen' },
        { href: '/groups.html',          icon: 'users',  title: 'Clubs & Crews', sub: 'Your groups, clubs, and Arena crews' },
        { href: '/leaderboard.html',     icon: 'trophy', title: 'Leaderboard',  sub: 'Top operators this week' },
        { href: '/decoders-crew.html',        icon: 'users',  title: 'Decoders Crew', sub: 'Meet your mentors' },
        { href: '/suggestions.html',          icon: 'bulb',   title: 'Ideas',        sub: 'Suggest what we build next' },
        { href: '/partners.html',             icon: 'building', title: 'Partners',   sub: 'Your brand on Cameras Decoded' },
        { href: '/free.html',               icon: 'gift',   title: 'Free',         sub: 'Free drops, cards and downloads' },
        { action: 'logout',               icon: 'exit',   title: 'Log out',      sub: 'End this session' }
      ]
    }
  };

  // ---------- role-aware routes (preserves legacy root-nav behavior) ----------
  var ROLE_MAP = {
    'Operator':   { dashboard: '/operator-dashboard.html',   profile: '/profile.html' },
    'Partner':    { dashboard: '/partner-dashboard.html',    profile: '/partner-profile.html' },
    'Instructor': { dashboard: '/instructor-dashboard.html', profile: '/instructor-profile.html' },
    'Admin':      { dashboard: '/admin-dashboard.html',      profile: '/admin-profile.html' }
  };
  var currentRole = 'Operator';

  function roleConfig() { return ROLE_MAP[currentRole] || ROLE_MAP['Operator']; }

  function normalizeRole(role) {
    var r = String(role || 'Operator').toLowerCase();
    r = r.charAt(0).toUpperCase() + r.slice(1);
    return ROLE_MAP[r] ? r : 'Operator';
  }

  // Updates role-dependent links in an already-built nav.
  function applyRole() {
    var cfg = roleConfig();
    var home = document.querySelector('.cd-bn-nav [data-cd-tab="home"]');
    if (home) home.setAttribute('href', cfg.dashboard);
    var prof = document.querySelector('[data-cd-role-link="profile"]');
    if (prof) prof.setAttribute('href', cfg.profile);
  }

  function setRole(role) {
    currentRole = normalizeRole(role);
    applyRole();
    console.log('[BottomNav] role set to:', currentRole);
  }

  function detectInitialRole() {
    var c = document.getElementById('bottomNavContainer');
    if (c && c.dataset && c.dataset.role) return c.dataset.role;
    if (window.USER && window.USER.role) return window.USER.role;
    return 'Operator';
  }

  // ---------- styles ----------
  var CSS = ''
    + ':root{--cd-bn-green:#8deb00;--cd-bn-green-dim:rgba(141,235,0,.08);'
    +   '--cd-bn-border:rgba(255,255,255,.09);--cd-bn-text:#f7f8f5;'
    +   '--cd-bn-mut:rgba(255,255,255,.55);--cd-bn-mono:"Space Mono",ui-monospace,monospace;}'
    + '.cd-bn-nav{display:none}'
    + '@media (max-width:820px){'
    +   '.cd-bn-nav{display:grid;grid-template-columns:repeat(5,1fr);position:fixed;'
    +     'z-index:50;left:0;right:0;bottom:calc(-1 * var(--cd-standalone-gap,0px));'
    +     'padding:8px 8px calc(8px + env(safe-area-inset-bottom));'
    +     'background:#09090b;backdrop-filter:none;'
    +     '-webkit-backdrop-filter:none;'
    +     'border-top:1px solid var(--cd-bn-border);'
    +     'font-family:"Montserrat",system-ui,sans-serif;}'
    +   '.cd-bn-nav::before{content:"";position:absolute;top:-1px;left:0;right:0;height:2px;'
    +     'background:linear-gradient(90deg,transparent 8%,var(--cd-bn-green) 50%,transparent 92%);'
    +     'box-shadow:0 0 12px rgba(141,235,0,.55);pointer-events:none}'
    +   'body{padding-bottom:calc(74px + env(safe-area-inset-bottom))}'
    + '}'
    + '.cd-bn-link{min-width:0;min-height:50px;border:0;background:transparent;'
    +   'border-radius:9px;color:var(--cd-bn-mut);position:relative;z-index:1;'
    +   'display:flex;flex-direction:column;align-items:center;justify-content:center;'
    +   'gap:3px;cursor:pointer;font-size:8px;font-weight:700;padding:0;'
    +   'text-decoration:none;transition:color .15s}'
    + '.cd-bn-link svg{width:18px;height:18px}'
    + '.cd-bn-link:hover{color:#fff}'
    + '.cd-bn-link.cd-active{color:var(--cd-bn-green)}'
    + '.cd-bn-link.cd-king svg{width:22px;height:22px;filter:drop-shadow(0 0 6px rgba(141,235,0,.6))}'
    + '.cd-bn-link.cd-king{color:var(--cd-bn-green)}'
    + '.cd-bn-link.cd-king::before{content:"";position:absolute;top:2px;width:36px;height:36px;'
    +   'border-radius:50%;background:radial-gradient(circle,rgba(141,235,0,.18),transparent 70%);'
    +   'pointer-events:none}'
    + '@media(prefers-reduced-motion:reduce){.cd-bn-link.cd-king svg{filter:none}}'
    + '.cd-bn-link:active{transform:scale(.97)}'
    /* Sliding active-tab pill: glides between tabs (Arena-style), branded glass, 0.5px border. */
    + '.cd-bn-pill{position:absolute;top:8px;bottom:calc(8px + env(safe-area-inset-bottom));'
    +   'left:8px;width:calc((100% - 16px)/5);border-radius:12px;pointer-events:none;z-index:0;'
    +   'background:linear-gradient(180deg,rgba(141,235,0,.16),rgba(141,235,0,.05));'
    +   'border:0.5px solid rgba(141,235,0,.38);'
    +   'box-shadow:0 0 14px rgba(141,235,0,.12),inset 0 1px 0 rgba(255,255,255,.09);'
    +   'backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);'
    +   'transform:translateX(0);opacity:0;'
    +   'transition:transform .32s cubic-bezier(.32,.72,.28,1),opacity .2s;will-change:transform}'
    + '.cd-bn-pill.cd-no-anim{transition:none}'
    + '.cd-bn-scrim{position:fixed;top:0;left:0;right:0;bottom:calc(-1 * var(--cd-standalone-gap,0px));z-index:120;background:rgba(3,6,4,.58);'
    +   'backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);'
    +   'display:none;align-items:flex-end;justify-content:center;transition:opacity .19s ease}'
    + '.cd-bn-scrim.cd-open{display:flex}'
    /* Exit state: sheet slides out (~20% shorter than the .24s entrance)
       while the scrim fades; JS removes .cd-closing after the run. */
    + '.cd-bn-scrim.cd-closing{display:flex;opacity:0}'
    + '.cd-bn-scrim.cd-closing .cd-bn-sheet{animation:cdBnDown .19s ease-in both}'
    + '.cd-bn-sheet{position:relative;width:min(560px,100%);max-height:88vh;'
    +   'overflow-y:auto;background:linear-gradient(180deg,rgba(26,38,30,.80),rgba(9,13,11,.86));'
    +   'backdrop-filter:blur(26px) saturate(165%);-webkit-backdrop-filter:blur(26px) saturate(165%);'
    +   'border:1px solid rgba(141,235,0,.15);border-bottom:none;'
    +   'box-shadow:0 -18px 54px rgba(0,0,0,.48),inset 0 1px 0 rgba(255,255,255,.08);'
    +   'border-radius:24px 24px 0 0;padding:20px 22px calc(24px + env(safe-area-inset-bottom));'
    +   'font-family:"Montserrat",system-ui,sans-serif;color:var(--cd-bn-text);'
    +   'animation:cdBnUp .24s cubic-bezier(.22,1,.36,1)}'
    + '@keyframes cdBnUp{from{transform:translateY(40px);opacity:0}to{transform:none;opacity:1}}'
    + '@keyframes cdBnDown{from{transform:none;opacity:1}to{transform:translateY(40px);opacity:0}}'
    + '.cd-bn-handle{width:38px;height:4px;border-radius:4px;background:rgba(255,255,255,.20);'
    +   'margin:0 auto 18px}'
    /* Corner X matches the duels challenge sheet (.pp-close) exactly. */
    + '.cd-bn-close{position:absolute;top:12px;right:12px;width:40px;height:40px;'
    +   'border-radius:50%;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.12);'
    +   'color:var(--cd-bn-mut);cursor:pointer;display:grid;place-items:center;padding:0}'
    + '.cd-bn-close:hover{color:#fff;border-color:rgba(255,255,255,.28)}'
    + '.cd-bn-close svg{width:18px;height:18px}'
    + '.cd-bn-title{margin:0 0 4px;font-size:18px;font-weight:700;letter-spacing:-.01em}'
    + '.cd-bn-title-art{display:block;height:27px;width:auto;max-width:calc(100% - 56px)}'
    + '.cd-bn-sub{margin:5px 0 8px;color:var(--cd-bn-mut);font-size:12px}'
    + '.cd-bn-group{font-family:"Space Mono",ui-monospace,monospace;font-size:9px;'
    +   'letter-spacing:2.5px;text-transform:uppercase;color:rgba(141,235,0,.58);'
    +   'padding:19px 2px 5px}'
    /* Flat divider rows — no cards, no icon backgrounds. */
    + '.cd-bn-row{display:flex;align-items:center;gap:15px;min-height:58px;padding:13px 2px;'
    +   'border:0;border-bottom:1px solid rgba(255,255,255,.075);background:transparent;'
    +   'border-radius:0;color:var(--cd-bn-text);text-decoration:none;cursor:pointer;width:100%;'
    +   'font-family:inherit;text-align:left;margin:0;transition:opacity .15s}'
    + '.cd-bn-row:last-child{border-bottom:0}'
    + '.cd-bn-row:hover .cd-bn-rc b{color:var(--cd-bn-green)}'
    + '.cd-bn-row:focus-visible{outline:1px solid rgba(141,235,0,.65);outline-offset:-1px}'
    + '.cd-bn-row:active{opacity:.68}'
    + '.cd-bn-ic{flex:0 0 27px;width:27px;height:27px;background:transparent;'
    +   'color:var(--cd-bn-green);display:grid;place-items:center}'
    + '.cd-bn-ic svg{width:21px;height:21px}'
    + '.cd-bn-rc{min-width:0}'
    + '.cd-bn-rc b{display:block;font-size:14px;font-weight:700}'
    + '.cd-bn-rc span{display:block;color:var(--cd-bn-mut);font-size:11px;margin-top:2px}'
    + '.cd-bn-av-wrap{flex:0 0 40px;width:40px;height:40px;position:relative;margin-left:-6px}'
    + '.cd-bn-av{position:absolute;inset:0;width:40px;height:40px;border-radius:50%;object-fit:cover;display:block}'
    + '.cd-bn-av-fb{position:absolute;inset:0;display:grid;place-items:center;background:transparent;color:var(--cd-bn-green)}'
    + '.cd-bn-av-fb svg{width:21px;height:21px}'
    + '.cd-bn-dot{position:absolute;top:0;right:0;width:11px;height:11px;border-radius:50%;background:#8deb00;border:2px solid rgba(12,18,14,.9)}'
    + '.cd-bn-rc .cd-bn-nudge{display:block;color:#8deb00;font-size:11px;margin-top:2px}'
    + '.cd-bn-rc .cd-bn-bar{display:block;height:4px;background:rgba(255,255,255,.12);border-radius:2px;margin-top:6px;overflow:hidden}'
    + '.cd-bn-rc .cd-bn-bar > span{display:block;height:100%;background:#8deb00;border-radius:2px;margin-top:0}'
    + '#cdScroll{display:contents}'
    + '@media (max-width:820px){'
    +   'html.cd-shell-on,body.cd-shell-on{height:100vh;height:100lvh;overflow:hidden!important;overscroll-behavior:none}'
    +   'body.cd-shell-on{min-height:0!important}'
    +   '#cdScroll{display:block;position:fixed;top:0;left:0;right:0;bottom:calc(-1 * var(--cd-standalone-gap,0px));overflow-y:auto;overflow-x:clip;'
    +     '-webkit-overflow-scrolling:touch;overscroll-behavior:contain;scrollbar-width:none}'
    +   '#cdScroll::-webkit-scrollbar{display:none}'
    +   '.cd-shell-spacer{height:calc(82px + env(safe-area-inset-bottom))}'
    + '}'
    + '@media (prefers-reduced-motion:reduce){'
    +   '.cd-bn-sheet{animation:none}.cd-bn-link:active{transform:none}'
    +   '.cd-bn-scrim{transition:none}.cd-bn-scrim.cd-closing .cd-bn-sheet{animation:none}'
    +   '.cd-bn-pill{transition:none}}';

  // ---------- render ----------
  function injectStyles() {
    if (document.getElementById('cd-bn-styles')) return;
    var s = document.createElement('style');
    s.id = 'cd-bn-styles';
    s.textContent = CSS;
    document.head.appendChild(s);
  }

  function iconSVG(name) { return ICONS[name] || ICONS.home; }

  // ---------- profile row (the More sheet's first row, made personal) ----------
  // The row shows the operator: their photo, name, live stats, a dot when
  // something is new, and the completion bar once the row data loads —
  // the nudge text while the profile is incomplete, "Your profile is
  // 100% done" with a full bar once it is complete. Identity
  // (name/avatar) comes from window.USER, already loaded. Stats, dot, and
  // nudge need the users doc, so they load lazily the first time the More
  // sheet opens, then cache in sessionStorage for 5 minutes. Signed-out
  // visitors and failed reads keep the plain row. Nothing here throws.
  var PROFILE_CACHE_KEY = 'cd_profile_row';
  var PROFILE_CACHE_MS = 5 * 60 * 1000;
  var PROFILE_ABOUT_KEYS = ['challenge', 'shootFrequency', 'learningStyle',
    'experience', 'primaryGoal', 'ambition', 'contentFormat',
    'deliveryChannel', 'sixMonthGoal', 'dreamProject'];
  var profileRowData = { stats: null, unread: false, nudge: null, pct: 0 };
  var profileRowLoading = false;
  var profileRowLoadedAt = 0;
  var profileRowUid = null;
  var profileRowReadyUid = null;
  var userStateSettled = false;
  var profileRowProvisional = false;

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function pick(obj, keys, fallback) {
    if (!obj) return fallback;
    for (var i = 0; i < keys.length; i++) {
      if (obj[keys[i]] !== undefined && obj[keys[i]] !== null) return obj[keys[i]];
    }
    return fallback;
  }
  function toNum(v, fallback) {
    var n = Number(v);
    return isFinite(n) ? n : fallback;
  }
  function cdDayKey(d) {
    d = d || new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0')
      + '-' + String(d.getDate()).padStart(2, '0');
  }
  function fmtNum(n) { return Number(n).toLocaleString('en-US'); }

  // Earned badge count: known defs only, same rule as profile.html's
  // cdEarnedBadgeCount and the badge case. Raw Object.keys counted
  // unknown ids and array indices, so More could drift from profile.
  function earnedBadgeCount(data) {
    var badges = (data && data.badges && typeof data.badges === 'object'
      && !Array.isArray(data.badges)) ? data.badges : {};
    var defs = (window.CDBadges && typeof window.CDBadges.defs === 'function')
      ? window.CDBadges.defs() : null;
    return Object.keys(badges).filter(function (id) {
      return !!badges[id] && (!defs || !!defs[id]);
    }).length;
  }
  // badges.js (the defs) is only tagged on some pages; load it lazily
  // the first time the More row needs a count, then compute. On load
  // failure compute anyway (earnedBadgeCount falls back like profile).
  var badgeDefsLoading = false;
  var badgeDefsWaiters = [];
  function ensureBadgeDefs(done) {
    if (window.CDBadges && typeof window.CDBadges.defs === 'function') { done(); return; }
    badgeDefsWaiters.push(done);
    if (badgeDefsLoading) return;
    badgeDefsLoading = true;
    var sc = document.createElement('script');
    sc.src = '/scripts/badges.js?v=20261229d';
    sc.onload = sc.onerror = function () {
      badgeDefsLoading = false;
      var w = badgeDefsWaiters; badgeDefsWaiters = [];
      w.forEach(function (fn) { try { fn(); } catch (e) {} });
    };
    document.head.appendChild(sc);
  }

  function computeProfileRow(data, user) {
    var xp = toNum(data.totalPoints, 0);
    var badges = earnedBadgeCount(data);
    var tk = cdDayKey();
    var yd = new Date(); yd.setDate(yd.getDate() - 1);
    var lastSeen = pick(data, ['lastActivityDate', 'lastActiveDate', 'lastStreakDate', 'lastXpDate'], null);
    var stored = toNum(pick(data, ['dailyChallengeStreak', 'streakDays', 'streak'], 0), 0);
    var streak = (lastSeen === tk || lastSeen === cdDayKey(yd)) ? stored : 0;
    var parts = [];
    if (xp > 0) parts.push(fmtNum(xp) + ' XP');
    if (badges > 0) parts.push(badges + (badges === 1 ? ' badge' : ' badges'));
    if (streak > 0) parts.push(streak + '-day streak');
    var unread = toNum(pick(data, ['unreadNotifications', 'unreadNotices'], 0), 0) > 0;
    // Completeness: photo, name, gear section, about section - the same four
    // the profile page itself treats as the profile (see profile.html).
    // Gear/about may also live at the top level of the doc: Settings used
    // to write only there, so read profile.* first and fall back to the
    // top-level fields for docs saved before the dual-write landed.
    var p = data.profile || {};
    var hasPhoto = !!(user && user.avatar);
    var hasName = !!(user && user.name);
    var gearBrand = p.cameraBrand || data.cameraBrand;
    var gearLenses = (p.lenses && p.lenses.length ? p.lenses : data.lenses) || [];
    var gearInterests = (p.interests && p.interests.length ? p.interests : data.interests) || [];
    var hasGear = !!(gearBrand && gearLenses.length && gearInterests.length);
    var aboutDone = PROFILE_ABOUT_KEYS.every(function (k) { return !!(p[k] || data[k]); })
      && !!((p.painPoints && p.painPoints.length) || (data.painPoints && data.painPoints.length));
    var done = (hasPhoto ? 1 : 0) + (hasName ? 1 : 0) + (hasGear ? 1 : 0) + (aboutDone ? 1 : 0);
    var nudge = null;
    if (done < 4) {
      var next = !hasPhoto ? 'add a photo' : !hasName ? 'add your name'
        : !hasGear ? 'pick your gear' : 'tell us about you';
      nudge = 'Your profile is ' + Math.round(done / 4 * 100) + '% done — ' + next;
    }
    return { stats: parts.length ? parts.join(' \u00b7 ') : null, unread: unread, nudge: nudge,
      pct: Math.round(done / 4 * 100) };
  }

  function profileRowInner() {
    var user = (typeof window !== 'undefined' && window.USER) || {};
    if (!user.isLoggedIn) {
      return '<span class="cd-bn-ic">' + iconSVG('user') + '</span>'
        + '<span class="cd-bn-rc"><b>Profile</b><span>Account and settings</span></span>';
    }
    var avatar = user.avatar
      ? '<span class="cd-bn-av-wrap"><span class="cd-bn-av-fb">' + iconSVG('user') + '</span>'
        + '<img class="cd-bn-av" src="' + esc(user.avatar) + '" alt="" onerror="this.remove()">'
        + (profileRowData.unread ? '<span class="cd-bn-dot" aria-hidden="true"></span>' : '')
        + '</span>'
      : '<span class="cd-bn-ic">' + iconSVG('user')
        + (profileRowData.unread ? '<span class="cd-bn-dot" aria-hidden="true"></span>' : '') + '</span>';
    // The completion bar shows whenever row data is loaded for this
    // account — including at 100%, where the line reads "Your profile is
    // 100% done" instead of the whole line disappearing. Row data only
    // lands after the settled-identity gate in loadProfileRowData, so
    // nothing renders before auth settles.
    var rowReady = profileRowReadyUid === user.uid;
    var barLabel = rowReady
      ? (profileRowData.nudge || ((profileRowData.pct || 0) >= 100 ? 'Your profile is 100% done' : null))
      : null;
    return avatar
      + '<span class="cd-bn-rc"><b>' + esc(user.name ? 'Profile \u00b7 ' + user.name : 'Profile') + '</b>'
      + '<span>' + esc(profileRowData.stats || 'Account and settings') + '</span>'
      + (barLabel ? '<span class="cd-bn-nudge">' + esc(barLabel) + '</span>'
        + '<span class="cd-bn-bar" aria-hidden="true"><span style="width:' + (profileRowData.pct || 0) + '%"></span></span>' : '')
      + '</span>';
  }

  function renderProfileRow() {
    var row = document.querySelector('[data-cd-profile-row]');
    if (!row) return;
    var user = (typeof window !== 'undefined' && window.USER) || {};
    row.classList.toggle('cd-bn-profile', !!user.isLoggedIn);
    row.innerHTML = profileRowInner();
  }

  function applyProfileCache(cached, uid) {
    if (!cached) return false;
    try {
      var c = JSON.parse(cached);
      if (c && c.uid === uid && c.at && (Date.now() - c.at) < PROFILE_CACHE_MS) {
        profileRowData = { stats: c.stats || null, unread: !!c.unread, nudge: c.nudge || null,
          pct: toNum(c.pct, 0) };
        profileRowLoadedAt = c.at;
        profileRowReadyUid = uid;
        renderProfileRow();
        return true;
      }
    } catch (e) {}
    return false;
  }

  function loadProfileRowData() {
    var user = (typeof window !== 'undefined' && window.USER) || {};
    if (!user.isLoggedIn || !user.uid) return;
    // Never compute from a provisional identity: window.USER may still hold
    // a restored previous-account snapshot until userStateReady settles.
    if (!userStateSettled) {
      // userStateReady may have fired before this script registered its
      // listener (user-state.js is ~4KB, this file ~40KB — on a real
      // network the event can win the race, and then this gate would
      // never open for the whole page view). Recover by verifying the
      // identity against Firebase Auth: if the auth user matches
      // window.USER, loadUserData has run (that is what dispatched the
      // missed event). A restored previous-account snapshot won't match
      // currentUser, so the stale-identity guard still holds.
      try {
        var cu = (typeof firebase !== 'undefined' && firebase.auth) ? firebase.auth().currentUser : null;
        if (cu && cu.uid === user.uid) { userStateSettled = true; profileRowProvisional = true; }
      } catch (e) {}
      if (!userStateSettled) return;
    }
    if (user.uid !== profileRowUid) {
      // Account switched: never show the previous account's numbers.
      profileRowUid = user.uid;
      profileRowData = { stats: null, unread: false, nudge: null, pct: 0 };
      profileRowLoadedAt = 0;
      profileRowReadyUid = null;
    }
    if (profileRowLoading) return;
    if (profileRowLoadedAt && (Date.now() - profileRowLoadedAt) < PROFILE_CACHE_MS) return;
    try {
      if (applyProfileCache(sessionStorage.getItem(PROFILE_CACHE_KEY), user.uid)) return;
    } catch (e) {}
    if (typeof firebase === 'undefined' || !firebase.firestore) return;
    profileRowLoading = true;
    firebase.firestore().collection('users').doc(user.uid).get().then(function (doc) {
      if (!doc || !doc.exists) { profileRowLoading = false; return; }
      var data = doc.data() || {};
      ensureBadgeDefs(function () {
        profileRowLoading = false;
        profileRowData = computeProfileRow(data, user);
        profileRowLoadedAt = Date.now();
        profileRowReadyUid = user.uid;
        try {
          sessionStorage.setItem(PROFILE_CACHE_KEY, JSON.stringify({
            uid: user.uid, at: profileRowLoadedAt, stats: profileRowData.stats,
            unread: profileRowData.unread, nudge: profileRowData.nudge,
            pct: profileRowData.pct }));
        } catch (e) {}
        renderProfileRow();
      });
    }).catch(function () { profileRowLoading = false; });
  }

  function buildNav() {
    var nav = document.createElement('nav');
    nav.className = 'cd-bn-nav';
    nav.setAttribute('aria-label', 'Mobile navigation');
    nav.innerHTML = '<span class="cd-bn-pill" aria-hidden="true"></span>'
      + TABS.map(function (t) {
      var isSheet = !!t.sheet;
      var tag = isSheet ? 'button' : 'a';
      var attrs = isSheet
        ? ' type="button" data-cd-sheet="' + t.sheet + '"'
        : ' href="' + ((t.id === 'home') ? roleConfig().dashboard : t.href) + '"';
      var kingCls = t.king ? ' cd-king' : '';
      return '<' + tag + ' class="cd-bn-link' + kingCls + '" data-cd-tab="' + t.id + '"' + attrs + '>'
           +   iconSVG(t.icon)
           +   '<span>' + t.label + '</span>'
           + '</' + tag + '>';
    }).join('');
    return nav;
  }

  function buildSheets() {
    var wrap = document.createElement('div');
    wrap.innerHTML = Object.keys(SHEETS).map(function (key) {
      var s = SHEETS[key];
      var rows = s.rows.map(function (r) {
        if (r.header) {
          return '<div class="cd-bn-group" role="presentation">' + r.header + '</div>';
        }
        if (r.action === 'logout' || r.action === 'install') {
          return '<button type="button" class="cd-bn-row" data-cd-action="' + r.action + '">'
               +   '<span class="cd-bn-ic">' + iconSVG(r.icon) + '</span>'
               +   '<span class="cd-bn-rc"><b>' + r.title + '</b><span>' + r.sub + '</span></span>'
               + '</button>';
        }
        var isProfile = (r.title === 'Profile');
        var href = isProfile ? roleConfig().profile : r.href;
        if (isProfile) {
          return '<a class="cd-bn-row" href="' + href + '" data-cd-role-link="profile" data-cd-profile-row>'
               + profileRowInner() + '</a>';
        }
        return '<a class="cd-bn-row" href="' + href + '">'
             +   '<span class="cd-bn-ic">' + iconSVG(r.icon) + '</span>'
             +   '<span class="cd-bn-rc"><b>' + r.title + '</b><span>' + r.sub + '</span></span>'
             + '</a>';
      }).join('');
      return '<div class="cd-bn-scrim" data-cd-sheet-scrim="' + key + '" aria-hidden="true">'
           +   '<section class="cd-bn-sheet" role="dialog" aria-modal="true" '
           +     'aria-labelledby="cd-bn-title-' + key + '">'
           +     '<div class="cd-bn-handle"></div>'
           +     '<button type="button" class="cd-bn-close" data-cd-close aria-label="Close">'
           +       ICONS.close
           +     '</button>'
           +     '<h2 class="cd-bn-title" id="cd-bn-title-' + key + '">' + (s.titleArt
           ? '<img class="cd-bn-title-art" src="' + s.titleArt + '" alt="' + s.title + '" onerror="this.style.display=\'none\';document.getElementById(\'cd-bn-title-fb-' + key + '\').hidden=false">'
             + '<span id="cd-bn-title-fb-' + key + '" hidden>' + s.title + '</span>'
           : s.title) + '</h2>'
           +     '<p class="cd-bn-sub">' + s.sub + '</p>'
           +     '<div>' + rows + '</div>'
           +   '</section>'
           + '</div>';
    }).join('');
    return wrap;
  }

  // ---------- active tab from URL ----------
  // Every page that renders the bottom nav maps to its source tab, so the
  // right button is always highlighted. Transactional (cart/checkout),
  // auth, and parked pages intentionally map to nothing.
  function detectActiveTab() {
    var p = (location.pathname || '').toLowerCase();
    var hash = (location.hash || '').toLowerCase();

    function matches(list, target) {
      for (var i = 0; i < list.length; i++) if (target.indexOf(list[i]) !== -1) return true;
      return false;
    }

    // Practice sheet: drills, games, manual, challenge, daily protocol.
    if (matches(['/darkroom.html', '/quiz-full.html', '/dailyprotocol.html', '/field-manual.html', '/camera-select',
                 '/arcade.html', '/challenge.html', '/play.html', '/learn.html', '/ask.html', '/protocols.html', '/protocol-', '/snapshot-library', '/blog-updates.html', '/blog/', '/camera-confidence-guide.html', '/lighting-lab.html', '/quiz-full.html'], p) ||
        matches(['#skill=', '#branch='], hash)) {
      return 'learn';
    }
    // Missions tab: the arena.
    if (matches(['/missions.html', '/learning-guide.html', '/guide-chapter.html',
                 '/guide-progress.html', '/learning-journey.html', '/learning-module.html'], p)) {
      return 'journey';
    }
    // Signal tab: the feed.
    if (matches(['/feed.html'], p)) {
      return 'signal';
    }
    // More sheet: secondary destinations.
    if (matches(['/ask.html', '/community.html', '/ai-workbench.html', '/profile.html', '/admin-profile.html',
                 '/instructor-profile.html', '/partner-profile.html', '/leaderboard.html',
                 '/snapshot-library.html', '/decoders-crew.html', '/blog-updates.html', '/blog-post',
                 '/cynetis-7.html', '/ugc-creator.html', '/founding-200.html', '/inner-signal.html',
                 '/protocols.html', '/protocol-',
                 '/partners.html', '/operators.html', '/podcast.html',
                 '/about.html', '/contact.html', '/faq.html', '/terms.html', '/roadmap.html'], p)) {
      return 'more';
    }
    // Home tab: dashboards.
    if (matches(['/operator-dashboard.html', '/partner-dashboard.html', '/instructor-dashboard.html',
                 '/admin-dashboard.html', '/launch-operator.html', '/launch-admin.html',
                 '/index.html'], p) || p === '/' || p === '') {
      return 'home';
    }
    return null;
  }

  function applyActive(nav) {
    var id = detectActiveTab();
    var pill = nav.querySelector('.cd-bn-pill');
    var idx = -1;
    if (id) {
      var link = nav.querySelector('[data-cd-tab="' + id + '"]');
      if (link) {
        link.classList.add('cd-active');
        if (link.tagName === 'A') link.setAttribute('aria-current', 'page');
        for (var i = 0; i < TABS.length; i++) {
          if (TABS[i].id === id) { idx = i; break; }
        }
      }
    }
    if (!pill) return;
    if (idx < 0) { pill.style.opacity = '0'; return; }
    pill.style.opacity = '1';
    /* Glide from the previous tab's position (session-persisted), Arena-style. */
    var prevIdx = idx;
    try {
      var raw = sessionStorage.getItem('cd-bn-last');
      if (raw !== null) { var pv = parseInt(raw, 10); if (!isNaN(pv)) prevIdx = pv; }
    } catch (e) {}
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion:reduce)').matches;
    if (prevIdx !== idx && !reduce) {
      pill.classList.add('cd-no-anim');
      pill.style.transform = 'translateX(' + (prevIdx * 100) + '%)';
      void pill.offsetWidth; /* reflow: commit the start position */
      pill.classList.remove('cd-no-anim');
      requestAnimationFrame(function () {
        pill.style.transform = 'translateX(' + (idx * 100) + '%)';
      });
    } else {
      pill.style.transform = 'translateX(' + (idx * 100) + '%)';
    }
    try { sessionStorage.setItem('cd-bn-last', String(idx)); } catch (e) {}
  }

  // ---------- sheet controller ----------
  var lastFocus = null;
  var closeTimers = new WeakMap();
  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function openSheet(key) {
    var scrim = document.querySelector('[data-cd-sheet-scrim="' + key + '"]');
    if (!scrim) return;
    lastFocus = document.activeElement;
    /* Reopening mid-exit: cancel the pending hide so the sheet
       never vanishes under the new open. */
    var t = closeTimers.get(scrim);
    if (t) { clearTimeout(t); closeTimers.delete(scrim); }
    scrim.classList.remove('cd-closing');
    scrim.classList.add('cd-open');
    scrim.setAttribute('aria-hidden', 'false');
    if (key === 'more') loadProfileRowData();
    document.body.style.overflow = 'hidden';
    setTimeout(function () {
      var close = scrim.querySelector('[data-cd-close]');
      if (close) close.focus();
    }, 40);
  }

  function closeSheet(scrim) {
    if (!scrim) scrim = document.querySelector('.cd-bn-scrim.cd-open');
    if (!scrim) return;
    scrim.classList.remove('cd-open');
    scrim.setAttribute('aria-hidden', 'true');
    /* Exit motion (skipped under reduced motion): keep the scrim
       displayed while the sheet slides out, then drop the class. */
    if (!reduceMotion && !scrim.classList.contains('cd-closing')) {
      scrim.classList.add('cd-closing');
      var t = setTimeout(function () {
        scrim.classList.remove('cd-closing');
        closeTimers.delete(scrim);
      }, 200);
      closeTimers.set(scrim, t);
    }
    if (!document.querySelector('.cd-bn-scrim.cd-open')) {
      document.body.style.overflow = '';
    }
    if (lastFocus && lastFocus.focus) {
      try { lastFocus.focus(); } catch (e) {}
    }
  }

  function closeAllSheets() {
    document.querySelectorAll('.cd-bn-scrim.cd-open').forEach(function (s) {
      closeSheet(s);
    });
    document.body.style.overflow = '';
  }

  function doLogout() {
    closeAllSheets();
    try { sessionStorage.removeItem(PROFILE_CACHE_KEY); } catch (e) {}
    function go() { location.href = '/login.html'; }
    if (window.auth && typeof window.auth.signOut === 'function') {
      window.auth.signOut().then(go, go);
    } else {
      go();
    }
  }

  // ---------- events ----------
  function wire(nav) {
    nav.addEventListener('click', function (e) {
      var sheetBtn = e.target.closest('[data-cd-sheet]');
      if (sheetBtn) {
        e.preventDefault();
        openSheet(sheetBtn.getAttribute('data-cd-sheet'));
      }
    });

    document.addEventListener('click', function (e) {
      if (e.target.closest('[data-cd-close]')) {
        e.preventDefault();
        closeSheet(e.target.closest('.cd-bn-scrim'));
        return;
      }
      var scrim = e.target.closest('.cd-bn-scrim');
      if (scrim && e.target === scrim) {
        closeSheet(scrim);
        return;
      }
      var actionBtn = e.target.closest('[data-cd-action]');
      if (actionBtn) {
        var action = actionBtn.getAttribute('data-cd-action');
        if (action === 'logout') {
          e.preventDefault();
          doLogout();
          return;
        }
        if (action === 'install') {
          e.preventDefault();
          closeAllSheets();
          if (window.CDInstall) window.CDInstall.open();
          return;
        }
      }
    });

    document.addEventListener('keydown', function (e) {
      var open = document.querySelector('.cd-bn-scrim.cd-open');
      if (!open) return;

      if (e.key === 'Escape') {
        e.preventDefault();
        closeSheet(open);
        return;
      }
      if (e.key === 'Tab') {
        var focusable = open.querySelectorAll(
          'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])'
        );
        if (!focusable.length) return;
        var first = focusable[0];
        var last = focusable[focusable.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault(); last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault(); first.focus();
        }
      }
    });

    window.addEventListener('hashchange', function () { applyActive(nav); });
  }

  /* ---------- tap-to-slide ----------
     Tapping a tab eases the pill over to it before navigating, so the
     switch is visible instead of an instant page cut. Sheet tabs
     (Practice/More) open in place — the pill stays on the current tab. */
  function wireTapSlide(nav) {
    var pill = nav.querySelector('.cd-bn-pill');
    if (!pill) return;
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion:reduce)').matches;
    nav.addEventListener('click', function (e) {
      var link = e.target.closest('a.cd-bn-link');
      if (!link) return; /* sheet buttons handled by wire() */
      if (link.classList.contains('cd-active')) {
        e.preventDefault(); /* already here — don't reload */
        return;
      }
      var id = link.getAttribute('data-cd-tab');
      var idx = -1;
      for (var i = 0; i < TABS.length; i++) if (TABS[i].id === id) { idx = i; break; }
      if (idx < 0) return;
      e.preventDefault();
      var href = link.getAttribute('href');
      if (reduce) { location.href = href; return; }
      pill.style.transform = 'translateX(' + (idx * 100) + '%)';
      try { sessionStorage.setItem('cd-bn-last', String(idx)); } catch (err) {}
      /* page switches only after the slide lands (transition is .32s) */
      setTimeout(function () { location.href = href; }, 340);
    });
  }

  // ---------- public API ----------
  function updateBadges() { /* reserved for future badge display */ }

  // ---------- app shell (bottom nav detach, site-wide) ----------
  // Owner videos 2026-12-31 / 2027-01-01: on iPhone the fixed bottom
  // nav lags, detaches, and parks mid-screen while a long page
  // document-scrolls (Snapshot Library, then Profile). WebKit repaints
  // fixed bars on the main thread during document scroll; blur and
  // transform hardening (PR #1393) did not hold. The deterministic
  // fix proven on Snapshot Library (PR #1396): the document stops
  // scrolling and page content moves into an inner scroller; the
  // fixed header/nav live outside it, so scroll can never move them.
  // This shared version runs on every bottom-nav page (master-loader
  // pages + direct-tag pages), mobile only (<=820px, where the nav
  // shows). Desktop: #cdScroll is display:contents, layout unchanged.
  // Fixed-position body children (sheets, veils, lightboxes, toasts,
  // header, boot veil) stay at body level - stacking rules unchanged.
  // Opt-outs: body[data-no-shell], window.__CD_NO_SHELL, an existing
  // [data-cd-scroll] page shell (Snapshot Library), Cynetis chat and
  // game pages (own fixed layouts / keyboard handling).
  // Installed-app dead space (owner screenshots 2027-01-01, Dash /
  // Learn / Arena / Signal / Profile / Ask CD / Protocol Archive /
  // Clubs / Meet Decoders): iOS standalone under-reports the layout
  // viewport, so fixed bottom:0 parked the nav above the physical
  // screen bottom with black dead space under it, and the 100dvh
  // shell clipped content at the same line. Anchor to the physical
  // screen via a negative bottom offset on nav/scrim/scroller.
  // Overshoot corrections (owner screenshots 12:33 + 13:07 CST,
  // PRs #1406/#1408): screen.height - innerHeight double-counts the
  // status-bar offset - the layout viewport starts ~62px below the
  // physical top, so that formula applied ~125px where the true
  // dead space measured from the owner's screenshots is 63px (old
  // nav top 711, bottom 811, on the 874 phone), pushing icons to
  // the bottom edge with labels completely offscreen. 100lvh did
  // NOT fix it: on the owner's phone 100lvh reports the full 874
  // screen height, so 100lvh - innerHeight reproduced the same
  // ~125px overshoot. The true extra below the layout viewport is
  // screen.height - innerHeight - safe-area-inset-top (the layout
  // viewport's top offset). One shared var: nav, More scrim,
  // scroller, Snapshot Library and the labs all inherit it.
  // Browser tabs report gap 0 and are unchanged.
  function measureStandaloneGap() {
    try {
      var standalone = (window.navigator && window.navigator.standalone) ||
        (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
      var gap = 0;
      if (standalone && window.screen && window.innerWidth <= 820 &&
          Math.abs(window.screen.width - window.innerWidth) <= 2) {
        var probe = document.createElement('div');
        probe.style.cssText = 'position:fixed;top:0;left:0;width:0;height:0;' +
          'padding-top:env(safe-area-inset-top,0px);visibility:hidden;pointer-events:none';
        document.documentElement.appendChild(probe);
        var safeTop = parseFloat(window.getComputedStyle(probe).paddingTop) || 0;
        probe.remove();
        gap = Math.round(window.screen.height - window.innerHeight - safeTop);
        if (!(gap > 0 && gap < 160)) gap = 0;
      }
      document.documentElement.style.setProperty('--cd-standalone-gap', gap + 'px');
    } catch (e) {}
  }

  function installAppShell() {
    try {
      measureStandaloneGap();
      window.addEventListener('resize', measureStandaloneGap);
      window.addEventListener('orientationchange', measureStandaloneGap);
      if (window.__CD_NO_SHELL) return;
      if (!window.matchMedia || !window.matchMedia('(max-width: 820px)').matches) return;
      if (document.body.hasAttribute('data-no-shell')) return;
      if (document.querySelector('[data-cd-scroll]')) return;
      if (/(^|\/)cynetis-chat(\.html)?([?#]|$)/.test(path) ||
          /(^|\/)play(\.html)?([?#]|$)/.test(path) ||
          /(^|\/)games(\/|$)/.test(path)) return;
      var keep = [];
      var move = [];
      Array.prototype.forEach.call(document.body.children, function (el) {
        var tag = el.tagName;
        if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'LINK' ||
            el.id === 'cdBootVeil' || el.id === 'bottomNavContainer' ||
            el.id === 'toast-container' ||
            el.classList.contains('floating-header') ||
            el.classList.contains('cd-bn-nav') ||
            el.classList.contains('cd-bn-scrim')) { keep.push(el); return; }
        var pos = '';
        try { pos = window.getComputedStyle(el).position; } catch (e) {}
        if (pos === 'fixed') { keep.push(el); return; }
        move.push(el);
      });
      if (!move.length) return;
      var scroller = document.createElement('div');
      scroller.id = 'cdScroll';
      // Header clearance: pages that clear the floating header with
      // body padding-top (Ask CD safe+88, Clubs safe+80, Signal
      // safe+62) lost it when content moved into the scroller -
      // body padding no longer pushes scroller content (owner:
      // Ask CD + Clubs header overlap 2027-01-01, Signal PR #1405).
      // Copy a deliberate clearance (>=48px) into the scroller so
      // every such page is fixed sitewide; small design-system
      // padding is not clearance and is not copied.
      try {
        var bodyPadTop = parseFloat(window.getComputedStyle(document.body).paddingTop) || 0;
        if (bodyPadTop >= 48) scroller.style.paddingTop = bodyPadTop + 'px';
      } catch (e) {}
      scroller.setAttribute('data-cd-scroll', '');
      document.body.insertBefore(scroller, move[0]);
      move.forEach(function (el) { scroller.appendChild(el); });
      var spacer = document.createElement('div');
      spacer.className = 'cd-shell-spacer';
      spacer.setAttribute('aria-hidden', 'true');
      scroller.appendChild(spacer);
      document.documentElement.classList.add('cd-shell-on');
      document.body.classList.add('cd-shell-on');
    } catch (e) { /* shell is an enhancement; never break the page */ }
  }

  // One bottom nav, direct body child, never inside the scroller: a
  // duplicate or scroller-nested nav is the detach the owner filmed.
  function ensureSingleNav() {
    document.querySelectorAll('.cd-bn-nav').forEach(function (nav, i) {
      if (i > 0) { nav.remove(); return; }
      if (nav.parentElement !== document.body) document.body.appendChild(nav);
    });
    document.querySelectorAll('.cd-bn-scrim').forEach(function (scrim, i) {
      if (i > 0) { scrim.remove(); return; }
      if (scrim.parentElement !== document.body) document.body.appendChild(scrim);
    });
  }

  // ---------- boot ----------
  function boot() {
    injectStyles();
    installAppShell();

    // Remove any prior instance (defensive against double-load)
    document.querySelectorAll('.cd-bn-nav, .cd-bn-scrim').forEach(function (n) { n.remove(); });

    // Role-aware links (preserves legacy nav behavior for Partner/Instructor/Admin)
    currentRole = normalizeRole(detectInitialRole());
    window.addEventListener('userStateReady', function (e) {
      var r = e && e.detail && e.detail.role;
      if (r) setRole(r);
      userStateSettled = true;
      var uid = (e && e.detail && e.detail.uid) || null;
      if (uid !== profileRowUid) {
        profileRowUid = uid;
        profileRowData = { stats: null, unread: false, nudge: null, pct: 0 };
        profileRowLoadedAt = 0;
        profileRowReadyUid = null;
      }
      if (profileRowProvisional) {
        // The row was computed via the currentUser recovery before this
        // event arrived, so it may have used the restored (pre-loadUserData)
        // name/avatar. Invalidate so the next open recomputes settled.
        profileRowProvisional = false;
        profileRowLoadedAt = 0;
        try { sessionStorage.removeItem(PROFILE_CACHE_KEY); } catch (e) {}
      }
      renderProfileRow();
      // If the More sheet is already open, land the correct numbers now —
      // no close/reopen needed after a login or account switch.
      var moreOpen = document.querySelector('.cd-bn-scrim[data-cd-sheet-scrim="more"].cd-open');
      if (moreOpen && uid) loadProfileRowData();
    });

    // Writers (reward-engine, badges, streak) clear the row cache and
    // fire cdStatsChanged on XP/badge/streak writes, so the More row
    // never sits on stale numbers for the 5-minute cache window.
    window.addEventListener('cdStatsChanged', function () {
      profileRowLoadedAt = 0;
      try { sessionStorage.removeItem(PROFILE_CACHE_KEY); } catch (e) {}
      var moreOpen = document.querySelector('.cd-bn-scrim[data-cd-sheet-scrim="more"].cd-open');
      if (moreOpen) loadProfileRowData();
    });

    var nav = buildNav();
    var sheets = buildSheets();
    document.body.appendChild(sheets);
    document.body.appendChild(nav);
    ensureSingleNav();
    [500, 2000].forEach(function (ms) { setTimeout(ensureSingleNav, ms); });

    applyActive(nav);
    wire(nav);
    wireTapSlide(nav);
    renderProfileRow();

    window.__CDBottomNav = true;
    window.BottomNav = { updateBadges: updateBadges, close: closeAllSheets, setRole: setRole };
    console.log('[BottomNav] ready');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();