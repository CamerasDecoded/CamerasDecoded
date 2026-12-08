/* =====================================================================
   follow-list.js — shared follow-suggestion list (onboarding + follow page)
   window.CDFollowList: { KEEPER_UID, loadSuggestions, renderInto }

   The list is ranked by REAL records, never hand-picked and never bare
   "recent signups" (a fresh account with no posts is a bad suggestion):
     1. Recent Arena winners — arenaHallOfFame, newest first, deduped.
     2. Most-followed real operators — tallied from follows records.

   The Signal Keeper's seat is pinned FIRST, always, via renderInto.
   The Keeper account does NOT exist yet (2026-12-08): KEEPER_UID below
   is the SINGLE constant to fill in when it does. Until then the slot
   renders as a clearly-marked placeholder and the follow Next card
   (scripts/follow-next-card.js) stays inert.

   Follow writes use the existing mechanism — CDSocial.follow(), which
   writes follows/{followerUid}_{targetUid}. Nothing new is invented.

   Drop-in pattern (cd-next.js / social.js): injects its own CSS, flat
   rows with hairline dividers — no cards anywhere, so the flat-mobile
   rule holds at every width by construction.
   ===================================================================== */
(function () {
  'use strict';
  if (window.CDFollowList) return;

  /* KEEPER UID — SINGLE SOURCE OF TRUTH for the Signal Keeper account.
     The Signal Keeper account does NOT exist yet (2026-12-08): there is
     no Keeper profile and no UID. Leave this '' until the account is
     created; the slot renders as a placeholder and the follow Next card
     stays inert. When the account exists, fill in this ONE constant
     and nothing else — the slot becomes a live follow row and the card
     starts firing. Never guess a UID here. */
  var KEEPER_UID = '';

  var HOF_LIMIT = 30;      // hall-of-fame docs scanned for recent winners
  var WINNER_CAP = 4;      // winners shown
  var FOLLOWED_CAP = 5;    // most-followed shown
  var LIST_CAP = 8;        // total operators shown (keeper slot excluded)
  var FOLLOWS_SAMPLE = 200; // follows docs tallied for the most-followed rank

  function db() {
    try {
      if (window.db) return window.db;
      if (typeof firebase !== 'undefined' && firebase.firestore) return firebase.firestore();
    } catch (e) {}
    return null;
  }

  function auth() {
    try {
      if (window.auth) return window.auth;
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

  function getPublicProfile(uid) {
    if (window.CDSocial && window.CDSocial.getPublicProfile) return window.CDSocial.getPublicProfile(uid);
    var d = db();
    if (!d || !uid) return Promise.resolve(null);
    return d.collection('publicProfiles').doc(uid).get().then(function (snap) {
      return snap.exists ? Object.assign({ uid: uid }, snap.data()) : null;
    }).catch(function () { return null; });
  }

  function getFollowerCount(uid) {
    if (window.CDSocial && window.CDSocial.getFollowerCount) return window.CDSocial.getFollowerCount(uid);
    return Promise.resolve(null);
  }

  /* ------------------------- suggestion loading ------------------------- */

  /* Returns { operators: [{uid, displayName, username, avatarUrl,
     reason: 'winner'|'followed', roundId, followerCount}], error: null|'load-failed' } */
  function loadSuggestions() {
    var selfUid = currentUid();
    var d = db();
    if (!d) return Promise.resolve({ operators: [], error: 'load-failed' });
    var winners = [];
    return d.collection('arenaHallOfFame').orderBy('closedAt', 'desc').limit(HOF_LIMIT).get()
      .then(function (snap) {
        var seen = {};
        snap.forEach(function (doc) {
          var v = doc.data() || {};
          var uid = v.authorUid;
          if (!uid || seen[uid] || uid === selfUid) return;
          seen[uid] = true;
          winners.push({ uid: uid, reason: 'winner', roundId: v.roundId || '' });
        });
        return winners.slice(0, WINNER_CAP);
      })
      .catch(function () { return []; })
      .then(function (wins) {
        winners = wins;
        return d.collection('follows').orderBy('createdAt', 'desc').limit(FOLLOWS_SAMPLE).get()
          .then(function (snap) {
            var tally = {}, order = [];
            snap.forEach(function (doc) {
              var t = (doc.data() || {}).targetUid;
              if (!t || t === selfUid) return;
              if (!tally[t]) { tally[t] = 0; order.push(t); }
              tally[t] += 1;
            });
            var ranked = order.filter(function (uid) {
              return !winners.some(function (w) { return w.uid === uid; });
            }).sort(function (a, b) { return tally[b] - tally[a]; });
            return { tally: tally, ranked: ranked.slice(0, FOLLOWED_CAP) };
          })
          .catch(function () { return { tally: {}, ranked: [] }; });
      })
      .then(function (res) {
        var cands = winners.concat(res.ranked.map(function (uid) {
          return { uid: uid, reason: 'followed', count: res.tally[uid] || 0 };
        })).slice(0, LIST_CAP);
        return Promise.all(cands.map(function (c) {
          var cardP = getPublicProfile(c.uid);
          var countP = c.reason === 'followed' ? getFollowerCount(c.uid) : Promise.resolve(null);
          return Promise.all([cardP, countP]).then(function (parts) {
            var card = parts[0], trueCount = parts[1];
            if (!card) return null;
            return {
              uid: c.uid,
              displayName: card.displayName || card.username || 'Operator',
              username: card.username || '',
              avatarUrl: card.avatarUrl || card.photoURL || '',
              reason: c.reason,
              roundId: c.roundId || '',
              /* True follower count (counted from the records). The tally
                 is only a ranking signal — never displayed as a count. */
              followerCount: (typeof trueCount === 'number') ? trueCount : c.count
            };
          });
        })).then(function (cards) {
          return { operators: cards.filter(function (c) { return !!c; }), error: null };
        });
      })
      .catch(function () { return { operators: [], error: 'load-failed' }; });
  }

  /* ------------------------------- CSS -------------------------------- */

  var CSS = [
    '.fl-list{display:flex;flex-direction:column}',
    '.fl-row{display:flex;align-items:center;gap:12px;width:100%;text-align:left;',
    'background:none;border:0;border-bottom:1px solid rgba(255,255,255,.08);',
    'padding:12px 2px;cursor:default;font-family:Montserrat,sans-serif}',
    '.fl-row:last-child{border-bottom:0}',
    '.fl-avatar{width:44px;height:44px;border-radius:50%;flex:none;overflow:hidden;',
    'border:1px solid rgba(141,235,0,.35);background:rgba(141,235,0,.05);',
    'display:flex;align-items:center;justify-content:center;color:#777;font-size:18px}',
    '.fl-avatar img{width:100%;height:100%;object-fit:cover;display:block}',
    /* Keeper slot: dashed ring, never a face — the seat is reserved, not taken. */
    '.fl-avatar.fl-keeper{border-style:dashed;border-color:rgba(141,235,0,.45);color:rgba(141,235,0,.7)}',
    '.fl-meta{flex:1;min-width:0}',
    '.fl-name{display:block;font-size:15px;font-weight:700;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.fl-user{display:block;font-family:"Space Mono",monospace;font-size:11px;color:rgba(255,255,255,.45);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.fl-why{display:block;font-family:"Space Mono",monospace;font-size:11px;color:rgba(141,235,0,.85);margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.fl-why.fl-soon{color:rgba(255,255,255,.45)}',
    '.fl-follow{flex:none;font-family:"Space Mono",monospace;font-size:11px;letter-spacing:1px;text-transform:uppercase;',
    'color:#8deb00;border:1px solid rgba(141,235,0,.4);border-radius:999px;background:transparent;',
    'padding:8px 14px;cursor:pointer}',
    '.fl-follow:active{background:rgba(141,235,0,.1)}',
    '.fl-follow:disabled{opacity:.45;cursor:default}',
    '.fl-follow.fl-on{color:#0a0c05;background:#8deb00;border-color:#8deb00}',
    '.fl-note{font-size:12px;color:rgba(255,255,255,.45);line-height:1.6;padding:10px 2px}',
    '.fl-loading{font-family:"Space Mono",monospace;font-size:12px;color:rgba(255,255,255,.45);padding:10px 2px}'
  ].join('\n');

  function injectCss() {
    if (document.getElementById('fl-css')) return;
    var s = document.createElement('style');
    s.id = 'fl-css';
    s.textContent = CSS;
    document.head.appendChild(s);
  }

  /* ------------------------------ render ------------------------------ */

  /* The Keeper's reserved seat — always first, always visible, never a
     fake account. When KEEPER_UID is set, this slot becomes a live
     follow row for the Keeper instead (see renderKeeperRow). */
  function keeperSlotHtml() {
    return '' +
      '<!-- KEEPER SLOT: the Signal Keeper account does not exist yet ' +
      '(2026-12-08). When it does, set KEEPER_UID in scripts/follow-list.js ' +
      'and this slot becomes a live follow row. Do not invent a UID. -->' +
      '<div class="fl-row" data-keeper-slot>' +
      '<span class="fl-avatar fl-keeper" aria-hidden="true"></span>' +
      '<span class="fl-meta"><span class="fl-name">The Signal Keeper</span>' +
      '<span class="fl-user">camerasdecoded.com</span>' +
      '<span class="fl-why fl-soon">The Keeper\u2019s seat \u2014 coming soon</span></span>' +
      '<button type="button" class="fl-follow" disabled>Soon</button>' +
      '</div>';
  }

  function keeperRowHtml(card) {
    return '' +
      '<div class="fl-row" data-uid="' + esc(card.uid) + '" data-keeper-row>' +
      '<span class="fl-avatar">' + (card.avatarUrl
        ? '<img src="' + esc(card.avatarUrl) + '" alt="" loading="lazy" />'
        : '<i class="fas fa-user"></i>') + '</span>' +
      '<span class="fl-meta"><span class="fl-name">' + esc(card.displayName) + '</span>' +
      '<span class="fl-user">' + esc(card.username ? '@' + card.username : 'operator') + '</span>' +
      '<span class="fl-why">Follow the Keeper to get tonight\u2019s challenge in your feed</span></span>' +
      '<button type="button" class="fl-follow" data-follow="' + esc(card.uid) + '">Follow</button>' +
      '</div>';
  }

  function operatorRowHtml(op) {
    var why = op.reason === 'winner'
      ? 'Arena winner' + (op.roundId ? ' \u00b7 ' + op.roundId : '')
      : 'Most followed' + ((typeof op.followerCount === 'number' && op.followerCount > 0) ? ' \u00b7 ' + op.followerCount + ' followers' : '');
    return '' +
      '<div class="fl-row" data-uid="' + esc(op.uid) + '">' +
      '<span class="fl-avatar">' + (op.avatarUrl
        ? '<img src="' + esc(op.avatarUrl) + '" alt="" loading="lazy" />'
        : '<i class="fas fa-user"></i>') + '</span>' +
      '<span class="fl-meta"><span class="fl-name">' + esc(op.displayName) + '</span>' +
      '<span class="fl-user">' + esc(op.username ? '@' + op.username : 'operator') + '</span>' +
      '<span class="fl-why">' + esc(why) + '</span></span>' +
      '<button type="button" class="fl-follow" data-follow="' + esc(op.uid) + '">Follow</button>' +
      '</div>';
  }

  function wireFollowButtons(container, opts) {
    var btns = container.querySelectorAll('[data-follow]');
    Array.prototype.forEach.call(btns, function (btn) {
      btn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        if (btn.disabled) return;
        var uid = btn.getAttribute('data-follow');
        if (!window.CDSocial || !window.CDSocial.follow) return;
        btn.disabled = true;
        btn.textContent = 'Following…';
        window.CDSocial.follow(uid).then(function () {
          btn.textContent = 'Following';
          btn.classList.add('fl-on');
          if (opts && typeof opts.onFollowed === 'function') opts.onFollowed(uid);
        }).catch(function () {
          btn.disabled = false;
          btn.textContent = 'Follow';
          if (window.CDSocial.toast) window.CDSocial.toast('Couldn\u2019t follow \u2014 check your connection');
        });
      });
    });
    /* Rows navigate to the profile — except inside onboarding, where the
       flow owns the tap (linkRows: false) and only Follow buttons act. */
    if (!opts || opts.linkRows !== false) {
      Array.prototype.forEach.call(container.querySelectorAll('.fl-row[data-uid]'), function (row) {
        row.style.cursor = 'pointer';
        row.addEventListener('click', function () {
          window.location.href = 'profile.html?u=' + encodeURIComponent(row.getAttribute('data-uid'));
        });
      });
    }
    /* Pre-mark rows the user already follows (resume case). */
    if (window.CDSocial && window.CDSocial.getFollowing) {
      window.CDSocial.getFollowing().then(function (uids) {
        if (!uids || !uids.length) return;
        Array.prototype.forEach.call(btns, function (btn) {
          if (uids.indexOf(btn.getAttribute('data-follow')) !== -1) {
            btn.textContent = 'Following';
            btn.classList.add('fl-on');
            btn.disabled = true;
          }
        });
      }).catch(function () {});
    }
  }

  /* Renders the Keeper slot first, then the suggestion list, into the
     given container element. opts: { linkRows, onFollowed }.
     Never throws: on any failure the list shows an honest note and the
     caller (onboarding Skip / follow-page Done) still works. */
  function renderInto(container, opts) {
    injectCss();
    if (!container) return Promise.resolve({ operators: [], error: 'no-container' });
    var html = '';
    if (KEEPER_UID) {
      html += '<div class="fl-loading">Finding operators\u2026</div>';
    } else {
      html += keeperSlotHtml();
      html += '<div class="fl-loading">Finding operators\u2026</div>';
    }
    container.innerHTML = html;
    function finishKeeper(card) {
      if (!card) return;
      var slot = container.querySelector('[data-keeper-slot]');
      var tmp = document.createElement('div');
      tmp.innerHTML = keeperRowHtml(card);
      if (slot && slot.parentNode) slot.parentNode.replaceChild(tmp.firstChild, slot);
      else container.insertAdjacentHTML('afterbegin', keeperRowHtml(card));
    }
    var keeperP = KEEPER_UID
      ? getPublicProfile(KEEPER_UID).then(function (card) { return card; }).catch(function () { return null; })
      : Promise.resolve(null);
    return keeperP.then(function (keeperCard) {
      if (keeperCard) finishKeeper(keeperCard);
      return loadSuggestions();
    }).then(function (res) {
      var loading = container.querySelector('.fl-loading');
      if (loading && loading.parentNode) loading.parentNode.removeChild(loading);
      if (res.error || !res.operators.length) {
        var note = document.createElement('p');
        note.className = 'fl-note';
        note.textContent = res.error
          ? 'Couldn\u2019t load suggestions \u2014 check your connection. You can skip this step.'
          : 'No operators to suggest yet \u2014 check back after tonight\u2019s Arena.';
        container.appendChild(note);
      } else {
        var tmp = document.createElement('div');
        tmp.innerHTML = res.operators.map(operatorRowHtml).join('');
        while (tmp.firstChild) container.appendChild(tmp.firstChild);
      }
      wireFollowButtons(container, opts);
      return res;
    }).catch(function () {
      var loading = container.querySelector('.fl-loading');
      if (loading && loading.parentNode) loading.parentNode.removeChild(loading);
      var note = document.createElement('p');
      note.className = 'fl-note';
      note.textContent = 'Couldn\u2019t load suggestions \u2014 check your connection. You can skip this step.';
      container.appendChild(note);
      wireFollowButtons(container, opts);
      return { operators: [], error: 'load-failed' };
    });
  }

  window.CDFollowList = {
    KEEPER_UID: KEEPER_UID,
    loadSuggestions: loadSuggestions,
    renderInto: renderInto
  };
})();
