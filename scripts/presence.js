// presence.js – "Online now" indicator (owner, 2026-12-23).
//
// Always visible, no hide/opt-out: a signed-in operator who is on the
// site shows as online, period. There is deliberately no setting.
//
// Low cost by design:
//   - One tiny heartbeat write every 2 minutes, only while the tab is
//     visible: presence/{uid} = { lastSeenAt } and nothing else.
//   - "Online" means a heartbeat inside the last 5 minutes, so closing
//     the app simply goes stale — no disconnect write, no socket.
//   - Readers batch: one get per distinct uid on screen, cached for
//     60 seconds, re-checked every 2 minutes. No listeners except the
//     single profile being viewed (CDPresence.watch).
//
// Loader-owned (master-loader injects it site-wide, like user-state),
// so the heartbeat runs on every page, not just profile/feed.
(function () {
  'use strict';
  if (window.CDPresence) return;

  var HEARTBEAT_MS = 120000;      // write at most every 2 min
  var ONLINE_WINDOW_MS = 300000;  // online = seen within 5 min
  var CACHE_MS = 60000;           // reader cache
  var MAX_BATCH = 60;             // distinct uids per decorate pass

  function db() {
    if (typeof firebase === 'undefined' || !firebase.apps || !firebase.apps.length) return null;
    try { return firebase.firestore(); } catch (e) { return null; }
  }
  function tsMs(v) {
    if (!v) return 0;
    if (typeof v.toMillis === 'function') return v.toMillis();
    if (typeof v.seconds === 'number') return v.seconds * 1000;
    if (typeof v === 'number') return v;
    return 0;
  }
  function isOnline(lastSeenAt) {
    var ms = tsMs(lastSeenAt);
    return ms > 0 && (Date.now() - ms) < ONLINE_WINDOW_MS;
  }

  // Shared dot + label styles, injected once. Pages place the elements;
  // this owns how they look so every surface matches.
  function injectCSS() {
    if (document.getElementById('cd-presence-css')) return;
    var s = document.createElement('style');
    s.id = 'cd-presence-css';
    s.textContent =
      '.cd-online-dot{position:absolute;right:-1px;bottom:-1px;width:11px;height:11px;' +
      'border-radius:50%;background:#8deb00;border:2px solid #0a0d0a;' +
      'box-shadow:0 0 8px rgba(141,235,0,.8);display:none;pointer-events:none;z-index:2}' +
      '.cd-online-dot.on{display:block}' +
      '.cd-online-label{display:none;align-items:center;justify-content:center;gap:6px;' +
      'font-family:var(--mono,monospace);font-size:11px;letter-spacing:1.5px;' +
      'text-transform:uppercase;color:#8deb00;margin:2px 0 6px}' +
      '.cd-online-label.on{display:flex}' +
      '.cd-online-label .cd-online-dot{position:static;display:block;width:8px;height:8px;border:none}';
    (document.head || document.documentElement).appendChild(s);
  }

  /* ---------- heartbeat (writer) ---------- */
  var currentUid = null;
  var lastWriteMs = 0;
  var heartbeatTimer = null;

  function writeHeartbeat(force) {
    if (!currentUid) return;
    if (document.visibilityState !== 'visible') return;
    var now = Date.now();
    if (!force && now - lastWriteMs < HEARTBEAT_MS - 5000) return;
    var d = db();
    if (!d) return;
    lastWriteMs = now;
    try {
      d.collection('presence').doc(currentUid).set({
        lastSeenAt: firebase.firestore.FieldValue.serverTimestamp()
      }, { merge: true }).catch(function () { lastWriteMs = 0; });
    } catch (e) { lastWriteMs = 0; }
  }

  function startHeartbeat(uid) {
    currentUid = uid;
    writeHeartbeat(true);
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    heartbeatTimer = setInterval(function () { writeHeartbeat(false); }, HEARTBEAT_MS);
  }
  function stopHeartbeat() {
    currentUid = null;
    if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
  }

  document.addEventListener('visibilitychange', function () {
    // Back in view after a while: refresh right away if the last
    // heartbeat is old enough that we may have gone stale.
    if (document.visibilityState === 'visible' && Date.now() - lastWriteMs > 60000) {
      writeHeartbeat(true);
    }
  });

  function waitForAuth(tries) {
    if (typeof firebase !== 'undefined' && firebase.apps && firebase.apps.length && firebase.auth) {
      try {
        firebase.auth().onAuthStateChanged(function (user) {
          if (user) startHeartbeat(user.uid);
          else stopHeartbeat();
        });
        return;
      } catch (e) { /* fall through to retry */ }
    }
    if (tries > 0) setTimeout(function () { waitForAuth(tries - 1); }, 500);
  }

  /* ---------- readers ---------- */
  var cache = {}; // uid -> { online: bool, at: ms }

  function fetchMany(uids) {
    var d = db();
    var out = {};
    if (!d) return Promise.resolve(out);
    var now = Date.now();
    var need = [];
    (uids || []).forEach(function (uid) {
      if (!uid || out.hasOwnProperty(uid)) return;
      var c = cache[uid];
      if (c && now - c.at < CACHE_MS) out[uid] = c.online;
      else if (need.indexOf(uid) === -1 && need.length < MAX_BATCH) need.push(uid);
    });
    if (!need.length) return Promise.resolve(out);
    return Promise.all(need.map(function (uid) {
      return d.collection('presence').doc(uid).get().then(function (snap) {
        var online = snap.exists && isOnline(snap.data() && snap.data().lastSeenAt);
        cache[uid] = { online: !!online, at: Date.now() };
        out[uid] = !!online;
      }).catch(function () { out[uid] = false; });
    })).then(function () { return out; });
  }

  // Live-watch one uid (the profile being viewed). Returns unsubscribe.
  // Also re-evaluates on a timer so a stale heartbeat flips the
  // indicator off even when no new write arrives.
  function watch(uid, cb) {
    var d = db();
    if (!d || !uid || typeof cb !== 'function') { if (cb) cb(false); return function () {}; }
    var lastSeen = null;
    var emit = function () { cb(isOnline(lastSeen)); };
    var unsub = d.collection('presence').doc(uid).onSnapshot(function (snap) {
      lastSeen = snap.exists && snap.data() ? snap.data().lastSeenAt : null;
      emit();
    }, function () { lastSeen = null; emit(); });
    var timer = setInterval(emit, 30000);
    return function () { try { unsub(); } catch (e) {} clearInterval(timer); };
  }

  // Dot decoration: any element carrying data-cd-online-uid gets its
  // .cd-online-dot child toggled. A MutationObserver picks up cards
  // rendered later (feed pages, comments) without page code calling in.
  var decorateQueued = false;
  var decorateRetries = 0;
  function decorate(root) {
    injectCSS();
    if (!db()) {
      // Firebase compat scripts may still be loading; retry briefly
      // instead of painting every dot off.
      if (decorateRetries++ < 10) setTimeout(function () { decorate(document); }, 2000);
      return;
    }
    decorateRetries = 0;
    var scope = root && root.querySelectorAll ? root : document;
    var dots = scope.querySelectorAll('[data-cd-online-uid]');
    if (!dots.length) return;
    var uids = [];
    dots.forEach(function (el) {
      var uid = el.getAttribute('data-cd-online-uid');
      if (uid && uids.indexOf(uid) === -1) uids.push(uid);
    });
    fetchMany(uids).then(function (map) {
      dots.forEach(function (el) {
        var uid = el.getAttribute('data-cd-online-uid');
        var on = !!map[uid];
        el.classList.toggle('on', on);
        if (on) el.setAttribute('title', 'Online now');
        else el.removeAttribute('title');
      });
    });
  }
  function queueDecorate() {
    if (decorateQueued) return;
    decorateQueued = true;
    setTimeout(function () { decorateQueued = false; decorate(document); }, 250);
  }

  function init() {
    injectCSS();
    waitForAuth(20);
    if (window.MutationObserver && document.body) {
      new MutationObserver(queueDecorate).observe(document.body, { childList: true, subtree: true });
    }
    queueDecorate();
    // Dots age out with the heartbeat window; refresh on the same
    // cadence writers heartbeat at.
    setInterval(function () { decorate(document); }, HEARTBEAT_MS);
  }

  window.CDPresence = {
    isOnline: isOnline,
    fetchMany: fetchMany,
    watch: watch,
    decorate: decorate,
    ONLINE_WINDOW_MS: ONLINE_WINDOW_MS
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
