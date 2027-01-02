/* social.js — Cameras Decoded social layer (Phase 1).
 *
 * window.CDSocial:
 *   shareProfile({uid, displayName, username, badgeCount, streak}) — native share sheet + clipboard fallback
 *   invite() — share sheet with the user's referral link (?ref=CODE)
 *   ensureReferralCode() — returns the user's referral code, generating one if missing
 *   follow(targetUid) / unfollow(targetUid) / isFollowing(targetUid) / getFollowing()
 *   getFollowingOf(uid) / getFollowers(uid) / getLikers(uid) — public list queries
 *   openUserList({title, emptyTitle, emptySub, uids}) — bottom-sheet user list
 *   getFollowerCount(uid) / getFollowingCount(uid)
 *   toggleLike(targetUid) / hasLiked(targetUid) / getLikeCount(uid)
 *   getPublicProfile(uid) — public read, works signed-out
 *   syncPublicProfile() — writes the owner's public card (call after profile renders)
 *
 * Firestore (see firestore-rules-CANONICAL.txt):
 *   publicProfiles/{uid} — public read, owner write (display fields only)
 *   follows/{followerUid}_{targetUid} — follower-managed
 *   profileLikes/{targetUid}_{likerUid} — liker-managed toggle
 *
 * Brand: #08080a / #8deb00, Space Mono labels, no emojis.
 */
(function () {
  'use strict';

  if (window.CDSocial) return;

  var NEON = '#8deb00';

  /* ---------- helpers ---------- */

  function db() {
    try {
      if (typeof firebase !== 'undefined' && firebase.firestore) return firebase.firestore();
    } catch (e) {}
    return null;
  }

  function auth() {
    try {
      if (typeof firebase !== 'undefined' && firebase.auth) return firebase.auth();
    } catch (e) {}
    return null;
  }

  function currentUid() {
    var a = auth();
    return (a && a.currentUser) ? a.currentUser.uid : null;
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  /* ---------- toast ---------- */

  var _toast = null;
  function toast(msg) {
    /* The toast styles live in the sheet CSS below — inject them here
       too, or a toast fired before any sheet opens (visitor-preview
       Flash/Follow guard, signed-out prompt) renders as unstyled text
       at the page bottom and the tap looks dead (owner, 2026-12-23). */
    ensureCSS();
    if (!_toast) {
      _toast = document.createElement('div');
      _toast.className = 'cds-toast';
      document.body.appendChild(_toast);
    }
    _toast.textContent = msg;
    _toast.classList.add('cds-show');
    clearTimeout(_toast._t);
    _toast._t = setTimeout(function () { _toast.classList.remove('cds-show'); }, 2200);
  }

  /* ---------- share sheet ---------- */

  var _sheet = null, _backdrop = null, _sheetKey = null, _lastFocus = null;

  var CSS =
    '.cds-backdrop{position:fixed;inset:0;z-index:22000;background:rgba(0,0,0,.72);' +
    'backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);display:flex;' +
    'align-items:flex-end;justify-content:center;opacity:0;pointer-events:none;transition:opacity .22s ease}' +
    '.cds-backdrop.cds-open{opacity:1;pointer-events:auto}' +
    '.cds-sheet{width:100%;max-width:520px;max-height:92dvh;overflow-y:auto;position:relative;' +
    'background:#0b0b0b;border:1px solid rgba(141,235,0,.28);border-bottom:0;' +
    'border-radius:18px 18px 0 0;padding:14px 20px calc(20px + env(safe-area-inset-bottom));' +
    'transform:translateY(26px);transition:transform .26s cubic-bezier(.2,.9,.25,1);' +
    'box-shadow:0 -12px 60px rgba(141,235,0,.10)}' +
    '.cds-backdrop.cds-open .cds-sheet{transform:translateY(0)}' +
    '.cds-grip{width:44px;height:5px;border-radius:3px;background:#2a2a2a;margin:2px auto 14px}' +
    '.cds-eyebrow{font-family:"Space Mono",monospace;font-size:10px;letter-spacing:3px;' +
    'color:' + NEON + ';text-transform:uppercase;margin-bottom:6px;text-align:center}' +
    '.cds-sub{font-family:"Space Mono",monospace;font-size:11px;color:#888;letter-spacing:.04em;' +
    'text-align:center;margin:0 8px 16px;line-height:1.7}' +
    '.cds-sub b{color:#fff}' +
    '.cds-primary{display:block;width:100%;border-radius:12px;padding:15px 18px;' +
    'border:1px solid rgba(141,235,0,.5);cursor:pointer;margin:0 0 10px;' +
    'background:linear-gradient(135deg,' + NEON + ',' + '#b6ff4d' + ');' +
    'color:#06110a;font-family:Montserrat,sans-serif;font-size:15px;font-weight:800}' +
    '.cds-primary:active{transform:scale(.98)}' +
    '.cds-row{display:flex;gap:10px}' +
    '.cds-ghost{flex:1;border-radius:12px;padding:13px 10px;cursor:pointer;' +
    'background:transparent;border:1px solid rgba(141,235,0,.25);color:' + NEON + ';' +
    'font-family:"Space Mono",monospace;font-size:11px;letter-spacing:1.5px;text-transform:uppercase}' +
    '.cds-ghost:active{background:rgba(141,235,0,.08)}' +
    '.cds-close{position:absolute;top:10px;right:14px;background:none;border:0;color:#777;' +
    'font-size:22px;cursor:pointer;line-height:1;padding:6px}' +
    /* Below the floating header, clear of the safe zone (standing toast
       rule) — bottom placement sat on the bottom nav. Wraps instead of
       nowrap so long messages never run off a phone screen. */
    '.cds-toast{position:fixed;left:50%;top:calc(max(12px, env(safe-area-inset-top)) + 66px);' +
    'transform:translateX(-50%) translateY(-8px);background:#101010;color:#fff;' +
    'border:1px solid rgba(141,235,0,.4);border-radius:10px;padding:11px 18px;' +
    'font-family:"Space Mono",monospace;font-size:12px;letter-spacing:.05em;z-index:22001;' +
    'opacity:0;pointer-events:none;transition:opacity .2s ease,transform .2s ease;' +
    'width:max-content;max-width:calc(100vw - 32px);text-align:center;line-height:1.5}' +
    '.cds-toast.cds-show{opacity:1;transform:translateX(-50%) translateY(0)}' +
    '@media (prefers-reduced-motion:reduce){.cds-backdrop,.cds-sheet,.cds-toast{transition:none}' +
    '.cds-sheet{transform:none}}' +
    '@media (min-width:560px){.cds-backdrop{align-items:center}.cds-sheet{border-bottom:1px solid rgba(141,235,0,.28);border-radius:18px}}';

  function ensureCSS() {
    if (document.getElementById('cds-css')) return;
    var s = document.createElement('style');
    s.id = 'cds-css';
    s.textContent = CSS;
    document.head.appendChild(s);
  }

  /* PTR shield: pull-to-refresh (scripts/ptr.js) listens on window and
     keys off the PAGE scroll position, which is 0 while a sheet is open
     over a page at the top — so pulling down inside the sheet (invite
     full screen especially) triggered a page reload mid-scroll. Stop
     sheet touches from reaching window; native sheet scrolling and the
     sheet's own handlers are unaffected. PTR works again on close. */
  function shieldPtr(node) {
    ['touchstart', 'touchmove', 'touchend', 'touchcancel'].forEach(function (t) {
      node.addEventListener(t, function (e) { e.stopPropagation(); }, { passive: true });
    });
  }

  function closeSheet() {
    if (_sheetKey) { document.removeEventListener('keydown', _sheetKey); _sheetKey = null; }
    if (_backdrop) {
      var node = _backdrop;
      node.classList.remove('cds-open');
      setTimeout(function () { if (node.parentNode) node.parentNode.removeChild(node); }, 280);
    }
    _backdrop = null; _sheet = null;
    if (_lastFocus && _lastFocus.focus) { try { _lastFocus.focus(); } catch (e) {} }
    _lastFocus = null;
  }

  function openSheet(opts) {
    ensureCSS();
    closeSheet();
    _backdrop = document.createElement('div');
    _backdrop.className = 'cds-backdrop';
    _backdrop.innerHTML =
      '<div class="cds-sheet" role="dialog" aria-modal="true">' +
      '<div class="cds-grip"></div>' +
      '<button class="cds-close" aria-label="Close">&times;</button>' +
      '<div class="cds-eyebrow">' + esc(opts.eyebrow || 'Share') + '</div>' +
      '<p class="cds-sub">' + opts.subHtml + '</p>' +
      '<button class="cds-primary" data-act="share">' + esc(opts.cta || 'Share') + '</button>' +
      '<div class="cds-row">' +
      '<button class="cds-ghost" data-act="copy">Copy link</button>' +
      '</div>' +
      '</div>';
    document.body.appendChild(_backdrop);
    shieldPtr(_backdrop);
    requestAnimationFrame(function () { _backdrop.classList.add('cds-open'); });
    _backdrop.querySelector('.cds-close').addEventListener('click', closeSheet);
    _backdrop.addEventListener('click', function (e) {
      if (e.target === _backdrop) closeSheet();
    });
    _backdrop.querySelector('[data-act="share"]').addEventListener('click', function () {
      doNativeShare(opts);
    });
    _backdrop.querySelector('[data-act="copy"]').addEventListener('click', function () {
      copyLink(opts.url, opts.copyMsg || 'Link copied');
    });
  }

  function doNativeShare(opts) {
    var payload = { title: opts.title || 'Cameras Decoded', text: opts.text || '', url: opts.url };
    if (navigator.share) {
      navigator.share(payload).then(function () { closeSheet(); }).catch(function () {});
    } else {
      copyLink(opts.url, 'Share not supported — link copied');
    }
  }

  function copyLink(url, msg) {
    function done() { toast(msg); }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(done).catch(function () { fallbackCopy(url, done); });
    } else {
      fallbackCopy(url, done);
    }
  }

  function fallbackCopy(text, cb) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch (e) {}
    document.body.removeChild(ta);
    if (cb) cb();
  }

  /* ---------- referral ---------- */

  var _refCode = null, _refTried = false, _refPromise = null;

  function claimCode(code, uid) {
    var d = db();
    return d.collection('referralCodes').doc(code).get().then(function (snap) {
      if (snap.exists) return !!(snap.data() && snap.data().uid === uid);
      return d.collection('referralCodes').doc(code).set({
        uid: uid,
        createdAt: firebase.firestore.FieldValue.serverTimestamp()
      }).then(function () { return true; }).catch(function () {
        // Lost a claim race: re-read and accept only our own claim.
        return d.collection('referralCodes').doc(code).get().then(function (s2) {
          return !!(s2.exists && s2.data() && s2.data().uid === uid);
        }).catch(function () { return false; });
      });
    }).catch(function () { return false; });
  }

  /* Returns a REGISTERED referral code. Heals legacy accounts whose
     user doc carries a code that was never claimed in referralCodes
     (their invite link attributed to nobody). On a true collision the
     account moves to a uid-suffixed code and the user doc follows. */
  function ensureReferralCode() {
    var uid = currentUid();
    if (!uid) return Promise.resolve(null);
    if (_refTried && _refCode) return Promise.resolve(_refCode);
    if (_refPromise) return _refPromise;
    var d = db();
    if (!d) return Promise.resolve(null);
    _refPromise = d.collection('users').doc(uid).get().then(function (snap) {
      var data = snap.exists ? snap.data() : {};
      var existing = data.referralCode || null;
      var base = String(data.username || data.displayName || 'user')
        .toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12) || 'user';
      var candidates = [];
      if (existing) candidates.push(existing);
      candidates.push(base + '-' + uid.slice(0, 4).toLowerCase());
      candidates.push(base + '-' + uid.slice(0, 8).toLowerCase());
      candidates = candidates.filter(function (c, i) { return candidates.indexOf(c) === i; });
      function tryNext(i) {
        if (i >= candidates.length) return null;
        return claimCode(candidates[i], uid).then(function (ok) {
          if (!ok) return tryNext(i + 1);
          var code = candidates[i];
          var finish = function () { _refTried = true; _refCode = code; return code; };
          if (existing === code) return finish();
          return d.collection('users').doc(uid).set(
            { referralCode: code, updatedAt: firebase.firestore.FieldValue.serverTimestamp() },
            { merge: true }
          ).then(finish).catch(function () { return null; });
        });
      }
      return tryNext(0);
    }).catch(function () { return null; }).then(function (code) {
      _refPromise = null;
      return code;
    });
    return _refPromise;
  }

  /* ---------- public profiles ---------- */

  function getPublicProfile(uid) {
    var d = db();
    if (!d || !uid) return Promise.resolve(null);
    return d.collection('publicProfiles').doc(uid).get().then(function (snap) {
      return snap.exists ? Object.assign({ uid: uid }, snap.data()) : null;
    }).catch(function () { return null; });
  }

  // Writes the signed-in user's public card. Call after the profile renders.
  // Only public-safe fields. Follower/following/like counts are NOT stored
  // here — they are counted live from the follows/profileLikes records
  // (see getFollowerCount below). Any counter fields left on old docs are
  // vestigial and never read.
  function syncPublicProfile(data) {
    var uid = currentUid();
    var d = db();
    if (!uid || !d || !data) return Promise.resolve();
    /* Blank-identity guard: a sparse record (second sign-in method,
       role-only admin doc) has no username and no name. Never publish
       an all-blank public card for it; the card syncs normally once
       setup gives the account an identity. */
    var hasIdentity = !!((data.username && String(data.username).trim()) ||
                         ((data.displayName || data.name) && String(data.displayName || data.name).trim()));
    if (!hasIdentity) return Promise.resolve();
    var badges = (data.badges && typeof data.badges === 'object' && !Array.isArray(data.badges)) ? data.badges : {};
    var _defs = (window.CDBadges && typeof window.CDBadges.defs === 'function') ? window.CDBadges.defs() : null;
    var _earnedIds = Object.keys(badges).filter(function (id) { return !_defs || !!_defs[id]; });
    var _tk = new Date(); var _yk = new Date(Date.now() - 864e5);
    function _dk(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
    var _lastSeen = data.lastActivityDate || data.lastActiveDate || data.lastStreakDate || data.lastXpDate;
    var _effStreak = (_lastSeen === _dk(_tk) || _lastSeen === _dk(_yk))
      ? (Number(data.dailyChallengeStreak || data.streakDays || data.streak || 0) || 0) : 0;
    var payload = {
      displayName: data.displayName || data.name || '',
      username: data.username || '',
      avatarUrl: data.photoURL || '',
      coverPhoto: data.coverPhoto || '',
      // Cover framing (owner, 2026-12-25): reposition + auto-contrast
      // shade chosen in the background studio, mirrored so the public
      // hero matches what the operator previewed.
      coverPos: (data.coverPos && typeof data.coverPos === 'object') ? {
        x: Math.min(100, Math.max(0, Number(data.coverPos.x) || 50)),
        y: Math.min(100, Math.max(0, Number(data.coverPos.y) || 50)),
        shade: (data.coverPos.shade === null || data.coverPos.shade === undefined)
          ? null : Math.min(0.5, Math.max(0, Number(data.coverPos.shade) || 0)),
        auto: data.coverPos.auto !== false
      } : { x: 50, y: 50, shade: null, auto: true },
      bio: data.bio || '',
      // Identity standard (2026-12-26): role is mirrored from the
      // account record (rules check it against users/{uid}, so the
      // public role line can never be self-claimed) and the introduction
      // mirror the operator's own words. About Focus is the existing
      // categories field — no separate identity Focus to sync.
      role: String(data.role || 'Operator'),
      identityIntro: String(data.identityIntro || '').slice(0, 140),
      badgeCount: _earnedIds.length,
      // Earned badge ids, so the public Awards tab can name them
      // (badgeCount alone cannot). Ids only — no dates, no progress.
      earnedBadges: _earnedIds.slice(0, 200),
      streakDays: _effStreak,
      // Trophy stats the public view renders. xp/arenaWins were read by
      // the public trophy but never written here, so visitors always saw
      // them missing/zero (owner audit 2026-12-17).
      xp: data.totalPoints || 0,
      arenaWins: data.arenaWins || 0,
      // Public badges: the PRO glow and the Founding 200 mark render on
      // the public view from these fields (the private users doc is not
      // readable by visitors). Missing = free / not founding.
      tier: String(data.tier || 'free').toLowerCase(),
      // Profile priority: one intent field, Balanced when missing.
      profilePriority: (data.profilePriority === 'hire' || data.profilePriority === 'compete')
        ? data.profilePriority : 'balanced',
      foundingDecoder: data.foundingDecoder === true,
      updatedAt: firebase.firestore.FieldValue.serverTimestamp()
    };
    var ref = d.collection('publicProfiles').doc(uid);
    return ref.set(payload, { merge: true }).catch(function (e) {
      /* Until the owner pastes the xp/arenaWins rules allowance, the
         allow-list denies the whole write. Retry with the legacy field
         set so the rest of the card keeps syncing; the stats land on
         the first sync after the paste (lazy backfill on profile load). */
      if (e && e.code === 'permission-denied') {
        var legacy = {};
        Object.keys(payload).forEach(function (k) {
          if (k !== 'xp' && k !== 'arenaWins' && k !== 'earnedBadges' && k !== 'coverPos' && k !== 'profilePriority' && k !== 'role' && k !== 'identityIntro') legacy[k] = payload[k];
        });
        return ref.set(legacy, { merge: true }).catch(function () {});
      }
    });
  }

  /* ---------- follows ---------- */

  function followId(a, b) { return a + '_' + b; }

  /* Follow writes ONLY the follows doc. The old batch also incremented
     counters on the OTHER operator's publicProfiles card, which the rules
     reserve for the owner — the whole batch was denied and Follow failed
     silently for every visitor. Counts are counted from the records. */
  function follow(targetUid) {
    var uid = currentUid();
    var d = db();
    if (!uid) return Promise.reject(new Error('Sign in required'));
    if (!d || !targetUid || targetUid === uid) return Promise.reject(new Error('Invalid target'));
    var ref = d.collection('follows').doc(followId(uid, targetUid));
    return ref.set({
      followerUid: uid,
      targetUid: targetUid,
      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    });
  }

  function unfollow(targetUid) {
    var uid = currentUid();
    var d = db();
    if (!uid) return Promise.reject(new Error('Sign in required'));
    if (!d || !targetUid) return Promise.reject(new Error('Invalid target'));
    var ref = d.collection('follows').doc(followId(uid, targetUid));
    return ref.delete();
  }

  function isFollowing(targetUid) {
    var uid = currentUid();
    var d = db();
    if (!uid || !d || !targetUid) return Promise.resolve(false);
    return d.collection('follows').doc(followId(uid, targetUid)).get()
      .then(function (s) { return s.exists; }).catch(function () { return false; });
  }

  // Returns array of target UIDs the current user follows.
  function getFollowing() {
    return getFollowingOf(currentUid());
  }

  // Returns array of target UIDs that the given uid follows. Public read.
  function getFollowingOf(uid) {
    var d = db();
    if (!uid || !d) return Promise.resolve([]);
    return d.collection('follows').where('followerUid', '==', uid).get()
      .then(function (qs) {
        var out = [];
        qs.forEach(function (doc) {
          var t = doc.data().targetUid;
          if (t) out.push(t);
        });
        return out;
      }).catch(function () { return []; });
  }

  // Returns array of follower UIDs for the given uid. Public read.
  function getFollowers(uid) {
    var d = db();
    if (!uid || !d) return Promise.resolve([]);
    return d.collection('follows').where('targetUid', '==', uid).get()
      .then(function (qs) {
        var out = [];
        qs.forEach(function (doc) {
          var f = doc.data().followerUid;
          if (f) out.push(f);
        });
        return out;
      }).catch(function () { return []; });
  }

  // Returns array of liker UIDs for the given profile uid. Public read.
  function getLikers(uid) {
    var d = db();
    if (!uid || !d) return Promise.resolve([]);
    return d.collection('profileLikes').where('targetUid', '==', uid).get()
      .then(function (qs) {
        var out = [];
        qs.forEach(function (doc) {
          var l = doc.data().likerUid;
          if (l) out.push(l);
        });
        return out;
      }).catch(function () { return []; });
  }

  /* ---------- live counts (counted from the records) ----------
     Follower / following / flash numbers are never stored — they are
     counted from the follows / profileLikes docs themselves, so they
     cannot drift and cannot be faked by writing a counter field.
     Resolves null on any failure so callers can keep the last-known
     value on screen instead of blanking it. */

  function countQuery(q) {
    if (q && typeof q.count === 'function') {
      return q.count().get().then(function (snap) {
        var n = snap && typeof snap.data === 'function' ? snap.data().count : null;
        return (typeof n === 'number') ? n : null;
      }).catch(function () { return null; });
    }
    // Older SDK without count() aggregation: bounded read of the matches.
    return q.get().then(function (qs) { return qs.size; })
      .catch(function () { return null; });
  }

  function getFollowerCount(uid) {
    var d = db();
    if (!uid || !d) return Promise.resolve(null);
    return countQuery(d.collection('follows').where('targetUid', '==', uid));
  }

  function getFollowingCount(uid) {
    var d = db();
    if (!uid || !d) return Promise.resolve(null);
    return countQuery(d.collection('follows').where('followerUid', '==', uid));
  }

  function getLikeCount(uid) {
    var d = db();
    if (!uid || !d) return Promise.resolve(null);
    return countQuery(d.collection('profileLikes').where('targetUid', '==', uid));
  }

  /* ---------- user list bottom sheet ---------- */

  var LIST_CSS =
    '.cds-ulist{margin:0 -20px;max-height:56dvh;overflow-y:auto;-webkit-overflow-scrolling:touch}' +
    '.cds-urow{display:flex;align-items:center;gap:12px;width:100%;text-align:left;' +
    'padding:12px 20px;background:none;border:0;border-bottom:1px solid rgba(255,255,255,.06);' +
    'cursor:pointer;font-family:Montserrat,sans-serif}' +
    '.cds-urow:last-child{border-bottom:0}' +
    '.cds-urow:active{background:rgba(141,235,0,.06)}' +
    '.cds-uavatar{width:48px;height:48px;border-radius:50%;flex:none;overflow:hidden;' +
    'border:1px solid rgba(141,235,0,.35);background:rgba(141,235,0,.05);' +
    'display:flex;align-items:center;justify-content:center;color:#555;font-size:18px}' +
    '.cds-uavatar img{width:100%;height:100%;object-fit:cover}' +
    '.cds-umeta{flex:1;min-width:0}' +
    '.cds-uname{display:block;font-size:15px;font-weight:800;color:#fff;white-space:nowrap;' +
    'overflow:hidden;text-overflow:ellipsis}' +
    '.cds-uuser{display:block;font-family:"Space Mono",monospace;font-size:11px;color:rgba(255,255,255,.45);' +
    'margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
    '.cds-uact{flex:none;font-family:"Space Mono",monospace;font-size:10px;letter-spacing:1.5px;' +
    'text-transform:uppercase;color:' + NEON + ';border:1px solid rgba(141,235,0,.3);' +
    'border-radius:8px;padding:8px 12px;background:transparent;cursor:pointer}' +
    '.cds-uact:active{background:rgba(141,235,0,.1)}' +
    '.cds-uempty{padding:28px 20px;text-align:center}' +
    '.cds-uempty .cds-uempty-t{font-size:15px;font-weight:700;color:#fff;margin-bottom:6px}' +
    '.cds-uempty .cds-uempty-s{font-family:"Space Mono",monospace;font-size:11px;' +
    'color:rgba(255,255,255,.45);line-height:1.7}' +
    '.cds-uload{display:flex;align-items:center;justify-content:center;padding:32px}' +
    '.cds-spin{width:28px;height:28px;border-radius:50%;' +
    'border:2px solid rgba(141,235,0,.2);border-top-color:' + NEON + ';' +
    'animation:cdsSpin .7s linear infinite}' +
    '@keyframes cdsSpin{to{transform:rotate(360deg)}}' +
    '@media (prefers-reduced-motion:reduce){.cds-spin{animation:none}}';

  function ensureListCSS() {
    ensureCSS();
    if (document.getElementById('cds-list-css')) return;
    var s = document.createElement('style');
    s.id = 'cds-list-css';
    s.textContent = LIST_CSS;
    document.head.appendChild(s);
  }

  // Opens a bottom sheet listing user profiles. opts: {title, emptyTitle, emptySub, uids}
  // Rows navigate to profile.html?u={uid} on tap.
  function openUserList(opts) {
    ensureListCSS();
    closeSheet();
    var title = opts.title || 'People';
    _backdrop = document.createElement('div');
    _backdrop.className = 'cds-backdrop';
    _backdrop.innerHTML =
      '<div class="cds-sheet" role="dialog" aria-modal="true" aria-label="' + esc(title) + '">' +
      '<div class="cds-grip"></div>' +
      '<button class="cds-close" aria-label="Close">&times;</button>' +
      '<div class="cds-eyebrow">' + esc(title) + '</div>' +
      '<div class="cds-ulist" data-list><div class="cds-uload"><div class="cds-spin"></div></div></div>' +
      '</div>';
    document.body.appendChild(_backdrop);
    shieldPtr(_backdrop);
    requestAnimationFrame(function () { _backdrop.classList.add('cds-open'); });
    _backdrop.querySelector('.cds-close').addEventListener('click', closeSheet);
    _backdrop.addEventListener('click', function (e) {
      if (e.target === _backdrop) closeSheet();
    });

    var listEl = _backdrop.querySelector('[data-list]');
    var uids = opts.uids || [];
    if (!uids.length) {
      listEl.innerHTML =
        '<div class="cds-uempty"><div class="cds-uempty-t">' + esc(opts.emptyTitle || 'Nothing here yet') + '</div>' +
        '<div class="cds-uempty-s">' + esc(opts.emptySub || '') + '</div></div>';
      return;
    }
    // Resolve public cards in parallel; keep input order, drop missing.
    var selfUid = currentUid();
    Promise.all(uids.map(function (u) { return getPublicProfile(u); })).then(function (cards) {
      var rows = '';
      cards.forEach(function (c, i) {
        if (!c) return;
        var name = c.displayName || c.username || 'Operator';
        var user = c.username ? '@' + c.username : 'operator';
        var av = c.avatarUrl
          ? '<img src="' + esc(c.avatarUrl) + '" alt="" loading="lazy" />'
          : '<i class="fas fa-user"></i>';
        var isSelf = selfUid && c.uid === selfUid;
        rows +=
          '<button type="button" class="cds-urow" data-uid="' + esc(c.uid) + '">' +
          '<span class="cds-uavatar">' + av + '</span>' +
          '<span class="cds-umeta"><span class="cds-uname">' + esc(name) + '</span>' +
          '<span class="cds-uuser">' + esc(user) + '</span></span>' +
          (isSelf ? '' : '<span class="cds-uact">View</span>') +
          '</button>';
      });
      if (!rows) {
        listEl.innerHTML =
          '<div class="cds-uempty"><div class="cds-uempty-t">' + esc(opts.emptyTitle || 'Nothing here yet') + '</div>' +
          '<div class="cds-uempty-s">' + esc(opts.emptySub || '') + '</div></div>';
        return;
      }
      listEl.innerHTML = rows;
      Array.prototype.forEach.call(listEl.querySelectorAll('.cds-urow'), function (row) {
        row.addEventListener('click', function () {
          var u = row.getAttribute('data-uid');
          closeSheet();
          window.location.href = profileUrl(u);
        });
      });
    }).catch(function () {
      listEl.innerHTML =
        '<div class="cds-uempty"><div class="cds-uempty-t">Couldn\'t load</div>' +
        '<div class="cds-uempty-s">Check your connection and try again.</div></div>';
    });
  }

  /* ---------- profile likes ("signals") ---------- */

  function likeId(targetUid, likerUid) { return targetUid + '_' + likerUid; }

  function hasLiked(targetUid) {
    var uid = currentUid();
    var d = db();
    if (!uid || !d || !targetUid) return Promise.resolve(false);
    return d.collection('profileLikes').doc(likeId(targetUid, uid)).get()
      .then(function (s) { return s.exists; }).catch(function () { return false; });
  }

  function toggleLike(targetUid) {
    var uid = currentUid();
    var d = db();
    if (!uid) return Promise.reject(new Error('Sign in required'));
    if (!d || !targetUid || targetUid === uid) return Promise.reject(new Error('Invalid target'));
    var ref = d.collection('profileLikes').doc(likeId(targetUid, uid));
    return ref.get().then(function (snap) {
      if (snap.exists) {
        return ref.delete().then(function () { return false; });
      }
      return ref.set({
        likerUid: uid,
        targetUid: targetUid,
        createdAt: firebase.firestore.FieldValue.serverTimestamp()
      }).then(function () { return true; });
    });
  }

  /* ---------- share entry points ---------- */

  function profileUrl(uid) {
    return 'https://camerasdecoded.com/profile.html?u=' + encodeURIComponent(uid);
  }

  /* Share links go through the per-profile share page (p/<uid>), which
     carries that person's own Open Graph tags so chat previews show the
     person, not a bare generic card. Humans landing on it are redirected
     to the live profile by JS; crawlers never run JS, so they read the
     tags. Navigation keeps profileUrl() — no redirect hop in-app. */
  function shareProfileUrl(uid) {
    return 'https://camerasdecoded.com/p/' + encodeURIComponent(uid);
  }

  function shareProfile(info) {
    var url = shareProfileUrl(info.uid);
    var name = info.displayName || info.username || 'a photographer';
    var stats = [];
    if (info.badgeCount) stats.push(info.badgeCount + ' badges');
    if (info.streakDays) stats.push(info.streakDays + '-day streak');
    var text = 'Check out ' + name + ' on Cameras Decoded' +
      (stats.length ? ' — ' + stats.join(', ') : '') + '.';
    openSheet({
      eyebrow: 'Share profile',
      subHtml: 'Share <b>' + esc(name) + '</b>&rsquo;s profile with the world.',
      cta: 'Share profile',
      title: 'Cameras Decoded',
      text: text,
      url: url
    });
  }

  /* qr-snippet.js — tiny self-contained QR encoder for embedding in social.js.
   *
   * Byte mode only, error-correction levels M and Q, versions 1-10
   * (auto-selected, smallest that fits). That covers invite URLs like
   * https://camerasdecoded.com/?ref=username-1234 (45 bytes -> version 4-M)
   * with room to spare: capacity is 213 bytes at M, 151 bytes at Q.
   *
   * Written from the QR specification (ISO/IEC 18004 structure: GF(256)
   * Reed-Solomon, block interleaving, mask penalty scoring). No external
   * code, no CDN, no cost. ES5 style to match social.js.
   *
   * API (window.CDQR in the browser; also module.exports under Node):
   *   CDQR.encode(text, ecc)        -> {version, size, mask, ecc, modules}
   *                                    modules[y][x] is 1 (dark) or 0 (light),
   *                                    no quiet zone included.
   *   CDQR.svg(text, opts)          -> SVG string, ready for innerHTML.
   *                                    opts: {ecc:'M'|'Q', quiet:4,
   *                                           dark:'#000', light:'#fff', px:null}
   *   CDQR.draw(canvas, text, opts) -> draws on canvas, returns encode result.
   *                                    opts as svg plus {scale:8}.
   * Throws RangeError if the text exceeds version-10 capacity.
   */
  var CDQR = (function () {
    'use strict';

    /* Per-version tables, index 0 = version 1. M and Q only. */
    var TOTAL_CW = [26, 44, 70, 100, 134, 172, 196, 242, 292, 346];
    var ECC_PER_BLOCK = { M: [10, 16, 26, 18, 24, 16, 18, 22, 22, 26],
                          Q: [13, 22, 18, 26, 18, 24, 18, 22, 20, 24] };
    var NUM_BLOCKS    = { M: [1, 1, 1, 2, 2, 4, 4, 4, 5, 5],
                          Q: [1, 1, 2, 2, 4, 4, 6, 6, 8, 8] };
    var ALIGN = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34],
                 [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
    var REMAINDER_BITS = [0, 7, 7, 7, 7, 7, 0, 0, 0, 0];
    var LEVEL_BITS = { M: 0, Q: 3 }; /* format-information level bits */

    /* ---- GF(256) arithmetic, primitive polynomial x^8+x^4+x^3+x^2+1 ---- */
    var EXP = [], LOG = [], i, x;
    for (i = 0, x = 1; i < 255; i++) {
      EXP[i] = x; LOG[x] = i;
      x <<= 1; if (x & 0x100) x ^= 0x11D;
    }
    function gfMul(a, b) { return (a && b) ? EXP[(LOG[a] + LOG[b]) % 255] : 0; }

    /* Reed-Solomon divisor polynomial of the given degree, coefficients
       highest-degree first, leading 1 omitted. */
    function rsDivisor(deg) {
      var poly = [1], root = 1, j; /* product of (x - alpha^i), i = 0..deg-1 */
      for (i = 0; i < deg; i++) {
        var next = [];
        for (j = 0; j <= poly.length; j++) next.push(0);
        for (j = 0; j < poly.length; j++) {
          next[j] ^= poly[j];
          next[j + 1] ^= gfMul(poly[j], root);
        }
        poly = next;
        root = gfMul(root, 0x02);
      }
      return poly.slice(1); /* drop leading 1 */
    }
    function rsRemainder(data, divisor) {
      var res = divisor.map(function () { return 0; });
      data.forEach(function (b) {
        var factor = b ^ res.shift();
        res.push(0);
        divisor.forEach(function (coef, k) { res[k] ^= gfMul(coef, factor); });
      });
      return res;
    }

    /* ---- payload ---- */
    function utf8Bytes(str) {
      var out = [];
      for (var k = 0; k < str.length; k++) {
        var c = str.charCodeAt(k);
        if (c >= 0xD800 && c <= 0xDBFF && k + 1 < str.length) {
          var lo = str.charCodeAt(k + 1);
          if (lo >= 0xDC00 && lo <= 0xDFFF) {
            c = 0x10000 + ((c - 0xD800) << 10) + (lo - 0xDC00); k++;
          }
        }
        if (c < 0x80) out.push(c);
        else if (c < 0x800) out.push(0xC0 | (c >> 6), 0x80 | (c & 63));
        else if (c < 0x10000)
          out.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
        else
          out.push(0xF0 | (c >> 18), 0x80 | ((c >> 12) & 63),
                   0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      }
      return out;
    }

    function dataCodewords(bytes, version, ecc) {
      var vi = version - 1;
      var dataCw = TOTAL_CW[vi] - ECC_PER_BLOCK[ecc][vi] * NUM_BLOCKS[ecc][vi];
      var bits = [];
      function push(val, len) {
        for (var k = len - 1; k >= 0; k--) bits.push((val >>> k) & 1);
      }
      push(0x4, 4);                              /* byte mode */
      push(bytes.length, version <= 9 ? 8 : 16); /* character count */
      bytes.forEach(function (b) { push(b, 8); });
      var capBits = dataCw * 8;
      push(0, Math.min(4, capBits - bits.length));       /* terminator */
      while (bits.length % 8) bits.push(0);              /* byte align */
      for (var pad = 0xEC; bits.length < capBits; pad ^= 0xEC ^ 0x11)
        push(pad, 8);                                    /* pad bytes */
      var out = [];
      for (var k = 0; k < bits.length; k += 8) {
        var byte = 0;
        for (var j = 0; j < 8; j++) byte = (byte << 1) | bits[k + j];
        out.push(byte);
      }
      return out;
    }

    /* Split into blocks, compute ECC per block, interleave data then ECC. */
    function addEccAndInterleave(data, version, ecc) {
      var vi = version - 1;
      var numBlocks = NUM_BLOCKS[ecc][vi];
      var eccLen = ECC_PER_BLOCK[ecc][vi];
      var shortLen = Math.floor(data.length / numBlocks);
      var numLong = data.length % numBlocks;
      var divisor = rsDivisor(eccLen);
      var blocks = [], pos = 0, b;
      for (b = 0; b < numBlocks; b++) {
        var isLong = b >= numBlocks - numLong;
        var len = shortLen + (isLong && numLong ? 1 : 0);
        var block = data.slice(pos, pos + len); pos += len;
        var eccBytes = rsRemainder(block, divisor);
        /* short blocks get a dummy slot so ECC bytes line up when interleaving */
        if (!isLong && numLong) block.push(0);
        blocks.push(block.concat(eccBytes));
      }
      var out = [];
      var maxLen = shortLen + (numLong ? 1 : 0) + eccLen;
      for (i = 0; i < maxLen; i++)
        blocks.forEach(function (blk, idx) {
          var dummy = numLong && i === shortLen && idx < numBlocks - numLong;
          if (!dummy && i < blk.length) out.push(blk[i]);
        });
      return out;
    }

    /* ---- matrix construction ---- */
    function buildMatrix(version, ecc, codewords) {
      var size = version * 4 + 17;
      var mod = [], isFunc = [], y;
      for (y = 0; y < size; y++) {
        var row = [], frow = [];
        for (i = 0; i < size; i++) { row.push(0); frow.push(false); }
        mod.push(row); isFunc.push(frow);
      }
      function set(x, y, dark) {
        if (0 <= x && x < size && 0 <= y && y < size) {
          mod[y][x] = dark ? 1 : 0; isFunc[y][x] = true;
        }
      }
      /* timing */
      for (i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
      /* finder patterns with separators */
      [[3, 3], [size - 4, 3], [3, size - 4]].forEach(function (c) {
        for (var dy = -4; dy <= 4; dy++)
          for (var dx = -4; dx <= 4; dx++) {
            var d = Math.max(Math.abs(dx), Math.abs(dy));
            set(c[0] + dx, c[1] + dy, d !== 2 && d !== 4);
          }
      });
      /* alignment patterns */
      var centers = ALIGN[version - 1];
      centers.forEach(function (cy, yi) {
        centers.forEach(function (cx, xi) {
          var corner = (xi === 0 && yi === 0) ||
                       (xi === 0 && yi === centers.length - 1) ||
                       (xi === centers.length - 1 && yi === 0);
          if (corner) return;
          for (var dy = -2; dy <= 2; dy++)
            for (var dx = -2; dx <= 2; dx++)
              set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
        });
      });
      /* reserve format-information cells (values drawn per mask below) */
      for (i = 0; i <= 5; i++) set(8, i, 0);
      set(8, 7, 0); set(8, 8, 0); set(7, 8, 0);
      for (i = 9; i < 15; i++) set(14 - i, 8, 0);
      for (i = 0; i < 8; i++) set(size - 1 - i, 8, 0);
      for (i = 8; i < 15; i++) set(8, size - 15 + i, 0);
      set(8, size - 8, 1); /* dark module */
      /* version information (version >= 7) */
      if (version >= 7) {
        var rem = version;
        for (i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1F25);
        var vbits = (version << 12) | rem;
        for (i = 0; i < 18; i++) {
          var bit = (vbits >>> i) & 1;
          set(size - 11 + (i % 3), Math.floor(i / 3), bit);
          set(Math.floor(i / 3), size - 11 + (i % 3), bit);
        }
      }
      /* place data bits in the upward zigzag, skipping column 6 */
      var bitIdx = 0, totalBits = codewords.length * 8 + REMAINDER_BITS[version - 1];
      for (var right = size - 1; right >= 1; right -= 2) {
        if (right === 6) right = 5;
        for (var vert = 0; vert < size; vert++) {
          for (var j = 0; j < 2; j++) {
            var xx = right - j;
            var upward = ((right + 1) & 2) === 0;
            var yy = upward ? size - 1 - vert : vert;
            if (!isFunc[yy][xx] && bitIdx < totalBits) {
              var bit = 0;
              if (bitIdx < codewords.length * 8)
                bit = (codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
              mod[yy][xx] = bit;
              bitIdx++;
            }
          }
        }
      }
      return { mod: mod, isFunc: isFunc, size: size };
    }

    function maskBit(mask, x, y) {
      switch (mask) {
        case 0: return (x + y) % 2 === 0;
        case 1: return y % 2 === 0;
        case 2: return x % 3 === 0;
        case 3: return (x + y) % 3 === 0;
        case 4: return (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0;
        case 5: return (x * y) % 2 + (x * y) % 3 === 0;
        case 6: return ((x * y) % 2 + (x * y) % 3) % 2 === 0;
        case 7: return ((x + y) % 2 + (x * y) % 3) % 2 === 0;
      }
    }

    function drawFormat(mod, size, ecc, mask) {
      var data = (LEVEL_BITS[ecc] << 3) | mask;
      var rem = data;
      for (var k = 0; k < 10; k++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
      var bits = ((data << 10) | rem) ^ 0x5412;
      function bit(n) { return (bits >>> n) & 1; }
      for (k = 0; k <= 5; k++) mod[k][8] = bit(k);
      mod[7][8] = bit(6); mod[8][8] = bit(7); mod[8][7] = bit(8);
      for (k = 9; k < 15; k++) mod[8][14 - k] = bit(k);
      for (k = 0; k < 8; k++) mod[8][size - 1 - k] = bit(k);
      for (k = 8; k < 15; k++) mod[size - 15 + k][8] = bit(k);
      mod[size - 8][8] = 1; /* dark module */
    }

    /* Mask penalty score, ISO rules 1-4 (lower is better). */
    function penalty(mod, size) {
      var score = 0, x, y;
      function linePenalty(get) {
        var s = 0, runLen = 1, prev = get(0);
        var padded = [];
        for (var k = 0; k < size; k++) padded.push(get(k));
        /* rule 3: finder-like 1011101 with a 4-module light run either side */
        var ext = [0, 0, 0, 0].concat(padded, [0, 0, 0, 0]);
        for (k = 0; k + 11 <= ext.length; k++) {
          var w = ext.slice(k, k + 11).join('');
          if (w === '00001011101' || w === '10111010000') s += 40;
        }
        for (k = 1; k < size; k++) {           /* rule 1: long runs */
          if (get(k) === prev) runLen++;
          else {
            if (runLen >= 5) s += 3 + (runLen - 5);
            prev = get(k); runLen = 1;
          }
        }
        if (runLen >= 5) s += 3 + (runLen - 5);
        return s;
      }
      for (y = 0; y < size; y++) {
        (function (yy) { score += linePenalty(function (k) { return mod[yy][k]; }); })(y);
        (function (yy) { score += linePenalty(function (k) { return mod[k][yy]; }); })(y);
      }
      for (y = 0; y < size - 1; y++)            /* rule 2: 2x2 blocks */
        for (x = 0; x < size - 1; x++)
          if (mod[y][x] === mod[y][x + 1] && mod[y][x] === mod[y + 1][x] &&
              mod[y][x] === mod[y + 1][x + 1]) score += 3;
      var dark = 0;                             /* rule 4: dark proportion */
      mod.forEach(function (row) { row.forEach(function (v) { dark += v; }); });
      var total = size * size;
      var k4 = Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1;
      score += Math.max(0, k4) * 10;
      return score;
    }

    /* ---- public API ---- */
    function encode(text, ecc) {
      ecc = (ecc || 'M').toUpperCase();
      if (ecc !== 'M' && ecc !== 'Q') throw new Error('CDQR: ecc must be M or Q');
      var bytes = utf8Bytes(String(text));
      if (!bytes.length) throw new Error('CDQR: empty text');
      var version = 0;
      for (var v = 1; v <= 10; v++) {
        var dataCw = TOTAL_CW[v - 1] - ECC_PER_BLOCK[ecc][v - 1] * NUM_BLOCKS[ecc][v - 1];
        var capBits = dataCw * 8;
        if (4 + (v <= 9 ? 8 : 16) + bytes.length * 8 <= capBits) { version = v; break; }
      }
      if (!version)
        throw new RangeError('CDQR: text too long for version 10-' + ecc +
          ' (max ' + (ecc === 'M' ? 213 : 151) + ' bytes)');
      var codewords = addEccAndInterleave(dataCodewords(bytes, version, ecc), version, ecc);
      var base = buildMatrix(version, ecc, codewords);
      var best = null, bestScore = Infinity, bestMask = 0;
      for (var mask = 0; mask < 8; mask++) {
        var mod = base.mod.map(function (row) { return row.slice(); });
        for (var y = 0; y < base.size; y++)
          for (var xx = 0; xx < base.size; xx++)
            if (!base.isFunc[y][xx] && maskBit(mask, xx, y)) mod[y][xx] ^= 1;
        drawFormat(mod, base.size, ecc, mask);
        var s = penalty(mod, base.size);
        if (s < bestScore) { bestScore = s; best = mod; bestMask = mask; }
      }
      return { version: version, size: base.size, mask: bestMask, ecc: ecc, modules: best };
    }

    function svg(text, opts) {
      opts = opts || {};
      var qr = encode(text, opts.ecc);
      var quiet = opts.quiet == null ? 4 : opts.quiet;
      var dim = qr.size + quiet * 2;
      var d = '';
      for (var y = 0; y < qr.size; y++) {
        var x = 0;
        while (x < qr.size) {
          if (!qr.modules[y][x]) { x++; continue; }
          var start = x;
          while (x < qr.size && qr.modules[y][x]) x++;
          d += 'M' + (start + quiet) + ' ' + (y + quiet) +
               'h' + (x - start) + 'v1h' + (start - x) + 'z';
        }
      }
      var px = opts.px ? ' width="' + opts.px + '" height="' + opts.px + '"' : '';
      return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + dim + ' ' + dim +
        '"' + px + ' shape-rendering="crispEdges" role="img" aria-label="QR code">' +
        '<rect width="' + dim + '" height="' + dim + '" fill="' + (opts.light || '#ffffff') + '"/>' +
        '<path d="' + d + '" fill="' + (opts.dark || '#000000') + '"/></svg>';
    }

    function draw(canvas, text, opts) {
      opts = opts || {};
      var qr = encode(text, opts.ecc);
      var quiet = opts.quiet == null ? 4 : opts.quiet;
      var scale = opts.scale || 8;
      var dim = (qr.size + quiet * 2) * scale;
      canvas.width = dim; canvas.height = dim;
      var ctx = canvas.getContext('2d');
      ctx.fillStyle = opts.light || '#ffffff';
      ctx.fillRect(0, 0, dim, dim);
      ctx.fillStyle = opts.dark || '#000000';
      for (var y = 0; y < qr.size; y++)
        for (var x = 0; x < qr.size; x++)
          if (qr.modules[y][x])
            ctx.fillRect((x + quiet) * scale, (y + quiet) * scale, scale, scale);
      return qr;
    }

    return { encode: encode, svg: svg, draw: draw };
  })();

  function qrSvg(text) {
    try { return CDQR.svg(text, { ecc: 'M', quiet: 2, dark: '#071100', light: '#ffffff' }); }
    catch (e) { return ''; }
  }

  /* ---------- invite: honest hybrid (Concept 3 hero + Concept 4 pass) ---------- */

  /* Hero mesh: the duels signature (honeycomb + drifting spotlight) over
     the sheet top. Both layers mask-fade to transparent well before their
     bottom edge, so the hero dissolves into the sheet — no hard seam.
     Drift runs 4.5s (duels page: 6s) per owner: slightly faster. */
  var INVITE_CSS =
    '.cds-invite-sheet{max-width:1080px;padding:18px 20px calc(24px + env(safe-area-inset-bottom));background:radial-gradient(650px 420px at 10% 0%,rgba(141,235,0,.14),transparent 62%),radial-gradient(760px 540px at 95% 100%,rgba(0,190,255,.10),transparent 62%),#08080a}' +
    '.cds-invite-sheet>*{position:relative;z-index:1}' +
    '.cds-invite-sheet::before,.cds-invite-sheet::after{content:"";position:absolute;top:0;left:0;right:0;height:min(660px,100%);pointer-events:none;-webkit-mask-image:linear-gradient(to bottom,#000 42%,transparent 96%);mask-image:linear-gradient(to bottom,#000 42%,transparent 96%)}' +
    '.cds-invite-sheet::before{opacity:.1;background-image:url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' width=\'28\' height=\'49\' viewBox=\'0 0 28 49\'%3E%3Cg fill=\'%238DEB00\' fill-opacity=\'0.5\'%3E%3Cpath d=\'M13.99 9.25l13 7.5v15l-13 7.5L1 31.75v-15l12.99-7.5zM3 17.9v12.7l10.99 6.34 11-6.35V17.9l-11-6.34L3 17.9zM0 15l12.98-7.5V0h-2v6.35L0 12.69v2.3zm0 18.5L12.98 41v8h-2v-6.85L0 35.81v-2.3zM15 0v7.5L27.99 15H28v-2.31h-.01L17 6.35V0h-2zm0 49v-8l12.99-7.5H28v2.31h-.01L17 42.15V49h-2z\'/%3E%3C/g%3E%3C/svg%3E");background-size:12px 21px}' +
    '.cds-invite-sheet::after{background:radial-gradient(ellipse 70% 46% at 22% 18%,rgba(141,235,0,.17),rgba(141,235,0,0) 62%),radial-gradient(ellipse 64% 42% at 82% 30%,rgba(0,190,255,.13),rgba(0,190,255,0) 62%);background-size:165% 165%;background-position:0% 0%;animation:cdsInvDrift 4.5s cubic-bezier(.37,0,.63,1) infinite alternate}' +
    '@keyframes cdsInvDrift{from{background-position:0% 0%}to{background-position:88% 62%}}' +
    '@media (prefers-reduced-motion:reduce){.cds-invite-sheet::after{animation:none}}' +
    '.cds-inv-top{display:flex;justify-content:space-between;align-items:center;font-family:"Space Mono",monospace;font-size:11px;font-weight:700;letter-spacing:.22em;color:' + NEON + '}' +
    '.cds-inv-grid{display:grid;grid-template-columns:1.03fr .97fr;gap:34px;align-items:start;margin-top:20px}.cds-inv-grid>*{min-width:0}' +
    '.cds-inv-id{display:flex;align-items:center;gap:13px;margin:2px 0 18px}' +
    '.cds-inv-ava{width:54px;height:54px;border-radius:50%;display:grid;place-items:center;overflow:hidden;background:linear-gradient(145deg,#24351f,#0d1512);border:1px solid rgba(141,235,0,.47);color:#c9ff72;font-weight:900;font-size:18px;box-shadow:0 0 30px rgba(141,235,0,.22)}' +
    '.cds-inv-ava img{width:100%;height:100%;object-fit:cover}' +
    '.cds-inv-id b{display:block;font-size:17px;color:#fff}.cds-inv-id span{color:rgba(255,255,255,.53);font-size:13px}' +
    '.cds-inv-acct{margin-left:auto;text-align:right;font-family:"Space Mono",monospace;font-size:10px;font-weight:800;letter-spacing:.1em;color:rgba(255,255,255,.53);line-height:1.7}.cds-inv-acct b{color:' + NEON + ';font-size:12px;display:block}' +
    '.cds-inv-glow{text-align:center}' +
    '.cds-inv-orbs{display:flex;justify-content:center;align-items:center;margin:20px 0 16px}' +
    '.cds-inv-orb{width:118px;height:118px;border-radius:36px;display:grid;place-items:center;overflow:hidden;font-size:36px;font-weight:900;background:linear-gradient(150deg,#1b2a20,#0d1512);border:1px solid rgba(141,235,0,.47);box-shadow:0 0 55px rgba(141,235,0,.35);transform:rotate(-5deg);color:#c9ff72}' +
    '.cds-inv-orb img{width:100%;height:100%;object-fit:cover}' +
    '.cds-inv-orb.friend{background:linear-gradient(150deg,#17303a,#0c141c);border-color:rgba(53,207,255,.53);box-shadow:0 0 55px rgba(53,207,255,.3);transform:rotate(5deg);color:#aeeaff}' +
    '.cds-inv-plus{position:relative;z-index:2;width:48px;height:48px;flex:none;border-radius:50%;background:' + NEON + ';color:#071100;display:grid;place-items:center;font-size:28px;font-weight:900;line-height:1;margin:0 -24px;box-shadow:0 0 30px ' + NEON + '}' +
    '.cds-inv-glow h2{font-size:clamp(36px,5vw,56px);line-height:.98;letter-spacing:-.03em;margin:0 0 12px;color:#fff}.cds-inv-glow h2 em{color:' + NEON + ';font-style:normal}' +
    '.cds-inv-sub{color:rgba(255,255,255,.66);line-height:1.55;font-size:15px;max-width:560px;margin:auto}.cds-inv-sub b{color:#fff}' +
    '.cds-inv-pass{display:grid;grid-template-columns:minmax(0,1fr) 186px;box-sizing:border-box;width:100%;max-width:100%;background:linear-gradient(135deg,#c2ff35,#71d600);color:#071100;border-radius:28px;overflow:hidden;box-shadow:0 28px 80px rgba(141,235,0,.28);transform:rotate(-.6deg);margin-top:24px;text-align:left}' +
    '.cds-inv-passmain{padding:24px;min-width:0}.cds-inv-passmain small{font-family:"Space Mono",monospace;font-size:11px;font-weight:800;letter-spacing:.16em;line-height:1.5}' +
    '.cds-inv-passmain h3{font-size:38px;line-height:.95;margin:12px 0;text-transform:uppercase;overflow-wrap:anywhere}' +
    '.cds-inv-passmain p{font-weight:700;line-height:1.45;margin:0}' +
    '.cds-inv-from{margin-top:18px;font-family:"Space Mono",monospace;font-size:10px;font-weight:800;letter-spacing:.12em;opacity:.68;text-transform:uppercase}' +
    '.cds-inv-stub{border-left:2px dashed rgba(7,17,0,.33);padding:20px 16px;text-align:center;background:rgba(255,255,255,.09);min-width:0;box-sizing:border-box}' +
    '.cds-inv-qr{width:132px;height:132px;max-width:100%;box-sizing:border-box;margin:auto;background:#fff;border-radius:14px;padding:8px;display:grid;place-items:center}.cds-inv-qr svg{width:100%;height:100%;display:block}' +
    '.cds-inv-stub b{display:block;margin-top:12px;font-size:22px}.cds-inv-stub span{display:block;font-family:"Space Mono",monospace;font-size:10px;font-weight:800;letter-spacing:.1em;overflow-wrap:anywhere;line-height:1.5}' +
    '.cds-inv-link{display:flex;align-items:center;gap:10px;background:#000;border:1px solid rgba(255,255,255,.13);border-radius:16px;padding:8px 8px 8px 16px;margin-top:20px;font-family:"Space Mono",monospace;font-size:13px;font-weight:700;white-space:nowrap;overflow:hidden;color:#fff}' +
    '.cds-inv-link span{overflow:hidden;text-overflow:ellipsis;flex:1}.cds-inv-copy{background:' + NEON + ';color:#071100;border:0;border-radius:11px;padding:12px 16px;font-weight:900;cursor:pointer;font-family:Montserrat,sans-serif}' +
    '.cds-inv-share{display:flex;gap:10px;margin-top:14px}' +
    '.cds-inv-share button{flex:1;text-align:center;padding:13px 4px;border:1px solid rgba(255,255,255,.11);border-radius:15px;background:rgba(255,255,255,.03);font-size:12px;font-weight:800;color:#fff;cursor:pointer;font-family:Montserrat,sans-serif}' +
    '.cds-inv-share button:active{background:rgba(141,235,0,.10)}' +
    '.cds-inv-share svg{display:block;margin:0 auto 5px;width:20px;height:20px;stroke:' + NEON + ';fill:none;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}' +
    '.cds-inv-label{font-family:"Space Mono",monospace;font-size:11px;font-weight:800;letter-spacing:.2em;color:' + NEON + ';margin:4px 0 12px}' +
    '.cds-inv-preview{border:1px solid rgba(255,255,255,.11);background:linear-gradient(160deg,#14181a,#0b0d0e);border-radius:22px;padding:18px;box-shadow:0 24px 60px rgba(0,0,0,.45)}' +
    '.cds-inv-phead{display:flex;align-items:center;gap:11px;margin-bottom:13px}.cds-inv-mini{width:38px;height:38px;border-radius:50%;display:grid;place-items:center;overflow:hidden;background:#1d2a20;border:1px solid rgba(141,235,0,.33);color:#c9ff72;font-size:12px;font-weight:900}.cds-inv-mini img{width:100%;height:100%;object-fit:cover}' +
    '.cds-inv-phead b{display:block;font-size:14px;color:#fff}.cds-inv-phead span{color:rgba(255,255,255,.47);font-size:12px}' +
    '.cds-inv-msg{width:100%;box-sizing:border-box;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.10);border-radius:14px;color:rgba(255,255,255,.85);font-family:Montserrat,sans-serif;font-size:14px;line-height:1.58;padding:13px;resize:vertical;min-height:104px}' +
    '.cds-inv-msg:focus{outline:2px solid ' + NEON + ';outline-offset:2px}' +
    '.cds-inv-panel{margin-top:26px;border-top:1px solid rgba(255,255,255,.09);padding-top:20px}' +
    '.cds-inv-panhead{display:flex;justify-content:space-between;align-items:center}.cds-inv-panhead h3{font-size:20px;color:#fff;margin:0}' +
    '.cds-inv-count{font-family:"Space Mono",monospace;font-size:10px;font-weight:800;letter-spacing:.12em;color:rgba(255,255,255,.53)}' +
    '.cds-inv-empty{margin-top:16px;border:1px dashed rgba(255,255,255,.17);border-radius:20px;padding:24px;text-align:center;background:rgba(255,255,255,.02)}' +
    '.cds-inv-empty .ring{width:58px;height:58px;margin:0 auto 14px;border-radius:50%;border:1px solid rgba(141,235,0,.4);display:grid;place-items:center;color:' + NEON + ';font-size:26px;box-shadow:0 0 30px rgba(141,235,0,.16)}' +
    '.cds-inv-empty b{display:block;font-size:17px;margin-bottom:7px;color:#fff}.cds-inv-empty p{color:rgba(255,255,255,.6);line-height:1.5;font-size:14px;max-width:390px;margin:auto}' +
    '.cds-inv-how{margin-top:18px;color:rgba(255,255,255,.6);line-height:1.55;font-size:14px}.cds-inv-how b{color:#fff}' +
    '.cds-inv-row{display:flex;align-items:center;gap:13px;padding:16px 2px;border-bottom:1px solid rgba(255,255,255,.08)}' +
    '.cds-inv-face{width:44px;height:44px;flex:0 0 44px;border-radius:50%;display:grid;place-items:center;overflow:hidden;font-weight:900;background:linear-gradient(135deg,#24303a,#10151a);color:#c9ff72;border:1px solid rgba(141,235,0,.33)}.cds-inv-face img{width:100%;height:100%;object-fit:cover}' +
    '.cds-inv-row div{flex:1;min-width:0}.cds-inv-row b{color:#fff}.cds-inv-row small{display:block;color:rgba(255,255,255,.53);margin-top:3px;line-height:1.4}' +
    '.cds-inv-pill{font-family:"Space Mono",monospace;font-size:10px;font-weight:800;letter-spacing:.1em;padding:7px 10px;border-radius:99px;color:#071100;background:' + NEON + ';white-space:nowrap}' +
    '.cds-inv-pill.joined{color:#aeeaff;background:transparent;border:1px solid rgba(53,207,255,.45)}' +
    '@media (max-width:760px){.cds-invite-sheet{box-sizing:border-box;width:100%;height:75dvh;max-height:75dvh;overscroll-behavior:contain;touch-action:pan-y;transition:height .34s cubic-bezier(.2,.9,.25,1),max-height .34s cubic-bezier(.2,.9,.25,1),border-radius .34s ease,transform .26s cubic-bezier(.2,.9,.25,1)}' +
    '.cds-invite-sheet.cds-inv-full{height:100dvh;max-height:100dvh;border-radius:0;border-left:0;border-right:0}' +
    '.cds-invite-sheet .cds-grip{touch-action:none;cursor:grab;padding:10px 0;margin-top:-8px;background-clip:content-box}}' +
    /* Subtle scroll cue: thin double chevrons over a soft bottom fade,
       phones only, while the sheet sits at three-quarter height. No
       container, no pill; fades out the moment the sheet expands. */
    '.cds-inv-cue{display:none}' +
    '@media (max-width:760px){.cds-inv-cue{position:absolute;left:0;right:0;bottom:0;z-index:2;height:76px;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;padding-bottom:calc(8px + env(safe-area-inset-bottom));pointer-events:none;background:linear-gradient(to top,rgba(8,8,10,.9) 18%,rgba(8,8,10,0));transition:opacity .25s ease}' +
    '.cds-inv-cue svg{width:22px;height:22px;display:block;color:' + NEON + ';animation:cdsInvCue 2.6s cubic-bezier(.37,0,.63,1) infinite}' +
    '.cds-inv-cue svg+svg{margin-top:-13px;animation-delay:.3s}' +
    '.cds-backdrop.cds-inv-expanded .cds-inv-cue{opacity:0}}' +
    '@keyframes cdsInvCue{0%,100%{opacity:.35;transform:translateY(0)}50%{opacity:.85;transform:translateY(2px)}}' +
    '@media (prefers-reduced-motion:reduce){.cds-invite-sheet{transition:none}.cds-inv-cue svg{animation:none;opacity:.7}}' +
    '@media (max-width:760px){.cds-invite-sheet{padding:16px 16px calc(22px + env(safe-area-inset-bottom))}.cds-inv-grid{grid-template-columns:1fr;gap:28px}.cds-inv-acct{display:none}.cds-inv-orb{width:104px;height:104px;font-size:32px}.cds-inv-pass{grid-template-columns:minmax(0,1fr) 118px;transform:none}.cds-inv-passmain{padding:18px 16px}.cds-inv-passmain h3{font-size:27px}.cds-inv-stub{padding:16px 8px}.cds-inv-qr{width:92px;height:92px;padding:6px}.cds-inv-stub b{font-size:19px}.cds-inv-stub span{font-size:9px}.cds-inv-share button{font-size:11px;padding:12px 2px}}';

  function ensureInviteCSS() {
    ensureCSS();
    if (document.getElementById('cds-invite-css')) return;
    var s = document.createElement('style');
    s.id = 'cds-invite-css';
    s.textContent = INVITE_CSS;
    document.head.appendChild(s);
  }

  function initials(name, username) {
    var src = String(name || username || 'Operator').trim();
    var parts = src.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return src.slice(0, 2).toUpperCase();
  }

  function avatarHtml(cls, url, name, username) {
    if (url) return '<span class="' + cls + '"><img src="' + esc(url) + '" alt=""></span>';
    return '<span class="' + cls + '">' + esc(initials(name, username)) + '</span>';
  }

  var INVITE_ICONS = {
    share: 'M12 3v12M7 8l5-5 5 5M5 15v5h14v-5',
    messages: 'M4 5h16v11H9l-5 4z',
    instagram: 'M7 3h10a4 4 0 0 1 4 4v10a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V7a4 4 0 0 1 4-4zM12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM17.5 6.5h.01',
    whatsapp: 'M12 3a9 9 0 0 0-7.8 13.5L3 21l4.6-1.2A9 9 0 1 0 12 3z',
    more: 'M5 12h.01M12 12h.01M19 12h.01'
  };

  function invite() {
    var uid = currentUid();
    if (!uid) { toast('Sign in to invite friends'); return; }
    var d = db();
    if (!d) { toast('Invite unavailable — check your connection'); return; }
    ensureInviteCSS();
    closeSheet();
    _backdrop = document.createElement('div');
    _backdrop.className = 'cds-backdrop';
    _backdrop.innerHTML =
      '<div class="cds-sheet cds-invite-sheet" role="dialog" aria-modal="true" aria-label="Invite friends">' +
      '<div class="cds-grip"></div>' +
      '<div class="cds-inv-top"><span>INVITE FRIENDS</span>' +
      '<button class="cds-close" style="position:static" aria-label="Close">&times;</button></div>' +
      '<div data-invite-body><p class="cds-sub" style="margin-top:26px">Loading your guest pass…</p></div>' +
      '</div>' +
      '<div class="cds-inv-cue" aria-hidden="true">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7l8 8 8-8"/></svg>' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7l8 8 8-8"/></svg>' +
      '</div>';
    document.body.appendChild(_backdrop);
    shieldPtr(_backdrop);
    requestAnimationFrame(function () { _backdrop.classList.add('cds-open'); });
    // Opens at three-quarter height on phones; only the user's own
    // scroll / swipe-up / grip drag takes it full screen (full width,
    // square corners). Swipe down at the top returns it to 3/4.
    var invSheet = _backdrop.querySelector('.cds-invite-sheet');
    function invExpand() {
      invSheet.classList.add('cds-inv-full');
      _backdrop.classList.add('cds-inv-expanded'); // scroll cue fades out
    }
    function invCollapse() {
      invSheet.classList.remove('cds-inv-full');
      _backdrop.classList.remove('cds-inv-expanded');
    }
    invSheet.addEventListener('scroll', function () {
      if (invSheet.scrollTop > 24) invExpand();
    }, { passive: true });
    invSheet.addEventListener('wheel', function (e) {
      if (e.deltaY > 0) invExpand();
    }, { passive: true });
    var invTouchY = null;
    invSheet.addEventListener('touchstart', function (e) {
      invTouchY = e.touches[0].clientY;
    }, { passive: true });
    invSheet.addEventListener('touchmove', function (e) {
      if (invTouchY === null) return;
      var dy = e.touches[0].clientY - invTouchY;
      if (dy < -36) invExpand();
      else if (dy > 72 && invSheet.scrollTop <= 0 && invSheet.classList.contains('cds-inv-full')) {
        invCollapse(); invTouchY = null;
      }
    }, { passive: true });
    var grip = invSheet.querySelector('.cds-grip');
    if (grip) {
      var gripY = null;
      grip.addEventListener('pointerdown', function (e) { gripY = e.clientY; });
      grip.addEventListener('pointermove', function (e) {
        if (gripY === null) return;
        if (e.clientY - gripY < -24) { invExpand(); gripY = null; }
        else if (e.clientY - gripY > 56) {
          if (invSheet.classList.contains('cds-inv-full')) invCollapse();
          else closeSheet();
          gripY = null;
        }
      });
      grip.addEventListener('pointerup', function () { gripY = null; });
      grip.addEventListener('pointercancel', function () { gripY = null; });
    }
    var closeBtn = _backdrop.querySelector('.cds-close');
    closeBtn.addEventListener('click', closeSheet);
    _backdrop.addEventListener('click', function (e) { if (e.target === _backdrop) closeSheet(); });
    _lastFocus = document.activeElement;
    _sheetKey = function (e) {
      if (e.key === 'Escape') closeSheet();
      if (e.key === 'Tab' && _backdrop) {
        var focusables = _backdrop.querySelectorAll('button, textarea, [href], input, select, [tabindex]:not([tabindex="-1"])');
        if (!focusables.length) return;
        var first = focusables[0], last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener('keydown', _sheetKey);
    try { closeBtn.focus(); } catch (e) {}

    var body = _backdrop.querySelector('[data-invite-body]');
    Promise.all([
      ensureReferralCode(),
      d.collection('users').doc(uid).get().then(function (s) { return s.exists ? s.data() : {}; }).catch(function () { return {}; }),
      fetch('/tonight.json', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; }),
      d.collection('referralRecords').where('inviterUid', '==', uid).get()
        .then(function (qs) { var out = []; qs.forEach(function (doc) { out.push(doc.data()); }); return out; })
        .catch(function () { return null; })
    ]).then(function (res) {
      if (!_backdrop || !body.isConnected) return;
      var code = res[0], me = res[1] || {}, tonight = res[2], records = res[3];
      if (!code) {
        body.innerHTML = '<p class="cds-sub" style="margin-top:26px">Couldn’t load your invite link. Check your connection and try again.</p>';
        return;
      }
      var url = 'https://camerasdecoded.com/?ref=' + encodeURIComponent(code);
      var name = me.displayName || me.name || me.username || 'Operator';
      var username = me.username || '';
      var challenge = (tonight && tonight.challenge) || 'Tonight’s Challenge';
      var xp = typeof me.totalPoints === 'number' ? me.totalPoints : 0;
      var _ls = me.lastActivityDate || me.lastActiveDate || me.lastStreakDate || me.lastXpDate;
      var _dk2 = function (d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
      var streak = (_ls === _dk2(new Date()) || _ls === _dk2(new Date(Date.now() - 864e5)))
        ? (Number(me.dailyChallengeStreak || me.streakDays || me.streak || 0) || 0) : 0;
      var defaultMsg = 'Shoot ' + challenge + ' with me tonight on Cameras Decoded. One photo, judged blind, no names attached. Join with my link and we both earn +100 XP after your first week and first Arena entry.';

      function shareBtn(act, label) {
        return '<button type="button" data-share="' + act + '">' +
          '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + INVITE_ICONS[act] + '"/></svg>' + label + '</button>';
      }

      body.innerHTML =
        '<div class="cds-inv-grid"><div>' +
          '<div class="cds-inv-id">' + avatarHtml('cds-inv-ava', me.photoURL, name, username) +
            '<div><b>' + esc(name) + '</b><span>' + esc(username ? '@' + username : 'operator') + '</span></div>' +
            '<div class="cds-inv-acct"><b>' + xp.toLocaleString() + ' XP</b>' + (streak ? streak + '-NIGHT STREAK' : 'OPERATOR') + '</div></div>' +
          '<div class="cds-inv-glow"><div class="cds-inv-orbs">' +
            avatarHtml('cds-inv-orb', me.photoURL, name, username) +
            '<div class="cds-inv-plus" aria-hidden="true">+</div>' +
            '<div class="cds-inv-orb friend" aria-hidden="true">?</div></div>' +
            '<h2>Bring your<br><em>shooting partner.</em></h2>' +
            '<p class="cds-inv-sub">Same challenge. Same blind wall. Send your guest pass for <b>' + esc(challenge) + '</b> — when they stay 7 days and enter the Arena once, <b>you both earn +100 XP</b>.</p></div>' +
          '<div class="cds-inv-pass"><div class="cds-inv-passmain">' +
            '<small>CAMERAS DECODED · GUEST PASS</small><h3>' + esc(challenge) + '</h3>' +
            '<p>One photo. Judged blind.<br>No names attached.</p>' +
            '<div class="cds-inv-from">From ' + esc(name) + (username ? ' · @' + esc(username) : '') + '</div></div>' +
            '<div class="cds-inv-stub"><div class="cds-inv-qr" data-qr role="img" aria-label="QR code for your invite link"></div>' +
            '<b>+100 XP</b><span>EACH · ' + esc(code.toUpperCase()) + '</span></div></div>' +
          '<div class="cds-inv-link"><span>camerasdecoded.com/?ref=' + esc(code) + '</span>' +
            '<button type="button" class="cds-inv-copy" data-act="copy">COPY</button></div>' +
          '<div class="cds-inv-share">' +
            shareBtn('share', 'Share') + shareBtn('messages', 'Messages') +
            shareBtn('instagram', 'Instagram') + shareBtn('whatsapp', 'WhatsApp') +
            shareBtn('more', 'More') +
          '</div>' +
        '</div><div>' +
          '<div class="cds-inv-label">SEND IT YOUR WAY</div>' +
          '<div class="cds-inv-preview"><div class="cds-inv-phead">' +
            avatarHtml('cds-inv-mini', me.photoURL, name, username) +
            '<div><b>' + esc(name) + ' invited you</b><span>What your friend sees · tap to edit</span></div></div>' +
            '<label class="cds-inv-label" for="cdsInviteMsg" style="letter-spacing:.12em">MESSAGE</label>' +
            '<textarea class="cds-inv-msg" id="cdsInviteMsg" maxlength="320">' + esc(defaultMsg) + '</textarea></div>' +
          '<div data-invite-list></div>' +
        '</div></div>';

      var qrEl = body.querySelector('[data-qr]');
      if (qrEl) qrEl.innerHTML = qrSvg(url);
      var msgEl = body.querySelector('#cdsInviteMsg');
      function message() { return (msgEl && msgEl.value.trim()) || defaultMsg; }
      function fullText() { return message() + '\n' + url; }

      body.querySelector('[data-act="copy"]').addEventListener('click', function () {
        copyLink(url, 'Invite link copied');
      });
      Array.prototype.forEach.call(body.querySelectorAll('[data-share]'), function (btn) {
        btn.addEventListener('click', function () {
          var act = btn.getAttribute('data-share');
          if (act === 'messages') {
            window.location.href = 'sms:?&body=' + encodeURIComponent(fullText());
          } else if (act === 'whatsapp') {
            window.open('https://wa.me/?text=' + encodeURIComponent(fullText()), '_blank', 'noopener');
          } else if (act === 'instagram') {
            // Instagram has no web prefill: copy the invite, then open it.
            copyLink(fullText(), 'Invite copied — paste it in Instagram');
            window.open('https://www.instagram.com/', '_blank', 'noopener');
          } else {
            doNativeShare({ title: 'Cameras Decoded', text: message(), url: url });
          }
        });
      });

      var listEl = body.querySelector('[data-invite-list]');
      function renderList(rows) {
        var joined = rows.filter(function (r) { return r.status !== 'earned'; }).length;
        var earned = rows.length - joined;
        var html = '<div class="cds-inv-panel"><div class="cds-inv-panhead"><h3>Your invites</h3>' +
          '<span class="cds-inv-count">' + rows.length + ' JOINED' + (earned ? ' · ' + earned + ' EARNED' : '') + '</span></div>';
        if (!rows.length) {
          html += '<div class="cds-inv-empty"><div class="ring">+</div><b>No invites yet</b>' +
            '<p>Send your link or show the QR. Nobody is named here until they create an account through your invite.</p></div>';
        } else {
          rows.forEach(function (r) {
            var isEarned = r.status === 'earned';
            html += '<div class="cds-inv-row">' + avatarHtml('cds-inv-face', r._avatar, r._name, r._username) +
              '<div><b>' + esc(r._name || 'New operator') + '</b><small>' +
              esc(r._username ? '@' + r._username + ' · ' : '') +
              (isEarned ? '+100 XP landed for both of you' : 'Joined · +100 XP pending their first week + Arena entry') +
              '</small></div><span class="cds-inv-pill' + (isEarned ? '' : ' joined') + '">' +
              (isEarned ? 'EARNED' : 'JOINED') + '</span></div>';
          });
        }
        html += '<p class="cds-inv-how"><b>How it pays:</b> your friend joins with your link, stays 7 days, and enters the Arena once — then +100 XP lands for both of you.</p></div>';
        listEl.innerHTML = html;
      }
      if (records === null) {
        listEl.innerHTML = '<div class="cds-inv-panel"><p class="cds-inv-how">Your invite list couldn’t load right now. Your link and QR still work.</p></div>';
      } else {
        records.sort(function (a, b) {
          var ta = a.joinedAt && a.joinedAt.toMillis ? a.joinedAt.toMillis() : 0;
          var tb = b.joinedAt && b.joinedAt.toMillis ? b.joinedAt.toMillis() : 0;
          return tb - ta;
        });
        Promise.all(records.map(function (r) {
          return getPublicProfile(r.inviteeUid).then(function (card) {
            r._name = card && (card.displayName || card.username);
            r._username = card && card.username;
            r._avatar = card && card.avatarUrl;
            return r;
          });
        })).then(renderList).catch(function () { renderList(records); });
      }
    }).catch(function () {
      if (body.isConnected) body.innerHTML = '<p class="cds-sub" style="margin-top:26px">Couldn’t load your invite. Check your connection and try again.</p>';
    });
  }


  /* ---------- public API ---------- */

  window.CDSocial = {
    shareProfile: shareProfile,
    invite: invite,
    ensureReferralCode: ensureReferralCode,
    follow: follow,
    unfollow: unfollow,
    isFollowing: isFollowing,
    getFollowing: getFollowing,
    getFollowingOf: getFollowingOf,
    getFollowers: getFollowers,
    getLikers: getLikers,
    getFollowerCount: getFollowerCount,
    getFollowingCount: getFollowingCount,
    getLikeCount: getLikeCount,
    openUserList: openUserList,
    hasLiked: hasLiked,
    toggleLike: toggleLike,
    getPublicProfile: getPublicProfile,
    syncPublicProfile: syncPublicProfile,
    profileUrl: profileUrl,
    copyLink: copyLink,
    toast: toast
  };
})();
