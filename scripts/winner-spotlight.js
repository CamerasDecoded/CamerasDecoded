// winner-spotlight.js — PART 3 winner spotlight (2026-12-17).
//
// One honest derivation shared by two distinct surfaces:
//   the group room (gathering: a celebration band under the group's
//   own name/branding) and the partner dashboard (command: a latest-
//   win row with room/share doors).
//
// Data sources — real records only, never invented wins:
//   Arena: arenaRounds where winnerUid is a group member and the
//     round state is 'closed' (the closer stamps winnerUid +
//     winnerEntryId + state in one batch; mission rounds also land
//     in arenaHallOfFame, but arenaRounds covers both lanes).
//     The winning photo comes from the round's winner entry doc.
//   Group duel: duels where groupId == this group (group duels may
//     not exist yet in every base — the query simply returns none),
//     state 'closed', closeReason 'votes' or 'default', winnerUid a
//     group member. Non-group duels are NEVER spotlighted here.
//   Names/avatars: the caller's member rows first, then the public
//     card publicProfiles/{uid}.
//
// No qualifying record inside the caller's recency window = null.
// Callers render no spotlight (room) or an honest empty row
// (dashboard) — never a placeholder winner.
//
// Loaded directly by group.html + partner-dashboard.html (not via
// master-loader, so no site-wide cache-bust). Node-loadable for
// scripts/winner-spotlight.test.js.
(function (global) {
  'use strict';

  var DAY_MS = 86400000;

  function tsMs(v) {
    if (!v) return 0;
    if (typeof v === 'number') return v;
    if (typeof v.toMillis === 'function') return v.toMillis();
    if (typeof v.seconds === 'number') return v.seconds * 1000;
    var t = Date.parse(v);
    return isNaN(t) ? 0 : t;
  }

  function cstDate(ms) {
    try {
      return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Chicago',
        year: 'numeric', month: '2-digit', day: '2-digit'
      }).format(new Date(ms));
    } catch (e) { return ''; }
  }
  function isTonight(closedMs, nowMs) {
    if (!closedMs || !nowMs) return false;
    var a = cstDate(closedMs), b = cstDate(nowMs);
    return !!a && a === b;
  }
  function fmtDate(ms) {
    if (!ms) return '';
    try {
      return new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/Chicago',
        weekday: 'short', month: 'short', day: 'numeric'
      }).format(new Date(ms));
    } catch (e) { return ''; }
  }

  /* Pure candidate builders — return null for anything that is not
     a settled win by a member of this group. memberSet is a plain
     object uid -> true (or a Set). */
  function inSet(set, uid) {
    if (!set || !uid) return false;
    if (typeof set.has === 'function') return set.has(uid);
    return !!set[uid];
  }
  function arenaCandidate(roundId, round, memberSet) {
    if (!roundId || !round) return null;
    if (round.state !== 'closed') return null;
    if (!round.winnerUid || !round.winnerEntryId) return null;
    if (!inSet(memberSet, round.winnerUid)) return null;
    var closedMs = tsMs(round.closesAt) || tsMs(round.closedAt);
    if (!closedMs) return null;
    return {
      kind: 'arena', id: roundId,
      winnerUid: round.winnerUid, winnerEntryId: round.winnerEntryId,
      winnerName: '', winnerAvatar: '', imageUrl: '',
      title: round.title || 'the Arena',
      lane: round.lane === 'mission' ? 'mission' : 'challenge',
      closedMs: closedMs
    };
  }
  function duelCandidate(duelId, duel, groupId, memberSet) {
    if (!duelId || !duel || !groupId) return null;
    if (duel.groupId !== groupId) return null; // group duels only
    if (duel.state !== 'closed') return null;
    if (duel.closeReason !== 'votes' && duel.closeReason !== 'default') return null;
    if (!duel.winnerUid || !inSet(memberSet, duel.winnerUid)) return null;
    var closedMs = tsMs(duel.closedAt) || tsMs(duel.voteBy);
    if (!closedMs) return null;
    var winnerName = duel.winnerUid === duel.challengerUid
      ? (duel.challengerName || '')
      : (duel.winnerUid === duel.opponentUid ? (duel.opponentName || '') : '');
    var loserName = duel.winnerUid === duel.challengerUid
      ? (duel.opponentName || '') : (duel.challengerName || '');
    return {
      kind: 'duel', id: duelId,
      winnerUid: duel.winnerUid, winnerEntryId: duel.winnerUid,
      winnerName: winnerName, winnerAvatar: '', imageUrl: '',
      title: duel.theme || 'the duel',
      loserName: loserName,
      byDefault: duel.closeReason === 'default',
      closedMs: closedMs
    };
  }

  /* Latest qualifying win inside the recency window. Future-dated
     records (clock skew / scheduled closes) never spotlight. */
  function pickLatest(candidates, nowMs, maxAgeDays) {
    var maxAge = (maxAgeDays > 0 ? maxAgeDays : 7) * DAY_MS;
    var best = null;
    (candidates || []).forEach(function (c) {
      if (!c || !c.closedMs) return;
      if (c.closedMs > nowMs + 3600000) return;
      if (nowMs - c.closedMs > maxAge) return;
      if (!best || c.closedMs > best.closedMs) best = c;
    });
    return best;
  }

  function resultPath(win) {
    if (!win) return '/missions.html';
    return win.kind === 'duel'
      ? '/duel.html?d=' + encodeURIComponent(win.id)
      : '/arena-winner.html?round=' + encodeURIComponent(win.id);
  }
  function roomPath(groupId) {
    return '/group.html?id=' + encodeURIComponent(groupId || '');
  }

  /* Share payload: result link outward, group name carrying the
     credit. "Tonight" is claimed only when the close date (CST) is
     today; older wins carry their real date. */
  function sharePayload(win, groupName, groupId, origin, nowMs) {
    var base = String(origin || 'https://camerasdecoded.com').replace(/\/$/, '');
    var who = (win && win.winnerName) || 'One of our operators';
    var group = groupName || 'our group';
    var when = isTonight(win && win.closedMs, nowMs || Date.now())
      ? 'tonight' : ('on ' + fmtDate(win && win.closedMs));
    var text;
    if (win && win.kind === 'duel') {
      text = who + ' from ' + group + ' won the group duel "' + win.title + '" ' +
        when + ' on Cameras Decoded. Judged blind. Proven nightly.';
    } else {
      text = who + ' from ' + group + ' won the Arena "' + ((win && win.title) || '') +
        '" ' + when + ' on Cameras Decoded. Judged blind. Proven nightly.';
    }
    return {
      title: who + ' — Winner Spotlight',
      text: text,
      url: base + resultPath(win),
      roomUrl: base + roomPath(groupId)
    };
  }

  function copyText(text, nav, doc) {
    nav = nav || (typeof navigator !== 'undefined' ? navigator : null);
    doc = doc || (typeof document !== 'undefined' ? document : null);
    if (nav && nav.clipboard && nav.clipboard.writeText) {
      return nav.clipboard.writeText(text).then(function () { return true; })
        .catch(function () { return copyFallback(text, doc); });
    }
    return Promise.resolve(copyFallback(text, doc));
  }
  function copyFallback(text, doc) {
    if (!doc || !doc.createElement) return false;
    try {
      var ta = doc.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed'; ta.style.opacity = '0';
      doc.body.appendChild(ta);
      ta.select();
      var ok = doc.execCommand && doc.execCommand('copy');
      ta.remove();
      return !!ok;
    } catch (e) { return false; }
  }

  /* Web Share API first; clipboard copy of text + link second;
     honest 'manual' last (caller shows the link to copy by hand).
     A user-cancelled share sheet is 'cancelled', never an error. */
  function shareWin(win, groupName, groupId, env) {
    env = env || {};
    var nav = env.navigator || (typeof navigator !== 'undefined' ? navigator : null);
    var origin = env.origin ||
      (typeof location !== 'undefined' ? location.origin : 'https://camerasdecoded.com');
    var payload = sharePayload(win, groupName, groupId, origin, env.nowMs);
    if (nav && typeof nav.share === 'function') {
      return nav.share({ title: payload.title, text: payload.text, url: payload.url })
        .then(function () { return { method: 'share', payload: payload }; })
        .catch(function (err) {
          if (err && err.name === 'AbortError') return { method: 'cancelled', payload: payload };
          return copyText(payload.text + ' ' + payload.url, nav, env.document)
            .then(function (ok) { return { method: ok ? 'copy' : 'manual', payload: payload }; });
        });
    }
    return copyText(payload.text + ' ' + payload.url, nav, env.document)
      .then(function (ok) { return { method: ok ? 'copy' : 'manual', payload: payload }; });
  }
  function copyRoomLink(groupId, env) {
    env = env || {};
    var nav = env.navigator || (typeof navigator !== 'undefined' ? navigator : null);
    var origin = env.origin ||
      (typeof location !== 'undefined' ? location.origin : 'https://camerasdecoded.com');
    var url = String(origin).replace(/\/$/, '') + roomPath(groupId);
    return copyText(url, nav, env.document)
      .then(function (ok) { return { method: ok ? 'copy' : 'manual', url: url }; });
  }

  function createWinnerSpotlight(opts) {
    var db = opts && opts.db;
    function memberUids(groupId, supplied) {
      if (supplied && supplied.length) return Promise.resolve(supplied.slice());
      return db.collection('groups').doc(groupId).collection('members')
        .limit(300).get()
        .then(function (snap) {
          var uids = [];
          snap.forEach(function (d) { uids.push(d.id); });
          return uids;
        })
        .catch(function () { return []; });
    }
    function arenaCandidates(uids, memberSet) {
      var chunks = [];
      for (var i = 0; i < uids.length; i += 30) chunks.push(uids.slice(i, i + 30));
      return Promise.all(chunks.map(function (chunk) {
        return db.collection('arenaRounds').where('winnerUid', 'in', chunk)
          .limit(60).get()
          .then(function (snap) {
            var out = [];
            snap.forEach(function (d) {
              var c = arenaCandidate(d.id, d.data() || {}, memberSet);
              if (c) out.push(c);
            });
            return out;
          })
          .catch(function () { return []; });
      })).then(function (parts) {
        return parts.reduce(function (a, b) { return a.concat(b); }, []);
      });
    }
    function duelCandidates(groupId, memberSet) {
      return db.collection('duels').where('groupId', '==', groupId)
        .limit(60).get()
        .then(function (snap) {
          var out = [];
          snap.forEach(function (d) {
            var c = duelCandidate(d.id, d.data() || {}, groupId, memberSet);
            if (c) out.push(c);
          });
          return out;
        })
        .catch(function () { return []; }); // no group duels yet = none
    }
    function enrich(win, memberInfo) {
      var info = (memberInfo && memberInfo[win.winnerUid]) || {};
      /* Name priority: caller's member row, then public card, then
         the name stamped on the duel record itself. */
      var stampedName = win.winnerName || '';
      win.winnerName = info.name || '';
      if (info.avatar) win.winnerAvatar = info.avatar;
      var jobs = [];
      if (!win.winnerName || !win.winnerAvatar) {
        jobs.push(db.collection('publicProfiles').doc(win.winnerUid).get()
          .then(function (s) {
            if (s.exists) {
              var p = s.data() || {};
              if (!win.winnerName) win.winnerName = p.displayName || p.username || '';
              if (!win.winnerAvatar) win.winnerAvatar = p.avatarUrl || '';
            }
          }).catch(function () {}));
      }

      var entryRef = win.kind === 'duel'
        ? db.collection('duels').doc(win.id).collection('entries').doc(win.winnerUid)
        : db.collection('arenaRounds').doc(win.id).collection('entries').doc(win.winnerEntryId);
      jobs.push(entryRef.get().then(function (s) {
        if (s.exists) {
          var e = s.data() || {};
          if (typeof e.imgUrl === 'string' && /^https:\/\//i.test(e.imgUrl)) win.imageUrl = e.imgUrl;
          if (!win.winnerName && e.authorName) win.winnerName = e.authorName;
        }
      }).catch(function () {}));
      return Promise.all(jobs).then(function () {
        if (!win.winnerName) win.winnerName = stampedName || 'Operator';
        return win;
      });
    }
    /* load({groupId, memberUids?, memberInfo?, maxAgeDays?, nowMs?})
       -> win | null. Never throws. */
    function load(args) {
      args = args || {};
      if (!db || !args.groupId) return Promise.resolve(null);
      var nowMs = args.nowMs || Date.now();
      return memberUids(args.groupId, args.memberUids).then(function (uids) {
        if (!uids.length) return null;
        var memberSet = {};
        uids.forEach(function (u) { memberSet[u] = true; });
        return Promise.all([
          arenaCandidates(uids, memberSet),
          duelCandidates(args.groupId, memberSet)
        ]).then(function (parts) {
          var win = pickLatest(parts[0].concat(parts[1]), nowMs, args.maxAgeDays);
          if (!win) return null;
          return enrich(win, args.memberInfo);
        });
      }).catch(function () { return null; });
    }
    return { load: load };
  }

  var api = {
    tsMs: tsMs, isTonight: isTonight, fmtDate: fmtDate,
    arenaCandidate: arenaCandidate, duelCandidate: duelCandidate,
    pickLatest: pickLatest, resultPath: resultPath, roomPath: roomPath,
    sharePayload: sharePayload, shareWin: shareWin, copyRoomLink: copyRoomLink,
    createWinnerSpotlight: createWinnerSpotlight
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.CDWinnerSpotlight = api;
})(typeof window !== 'undefined' ? window : globalThis);
