// partner-proof.js — Partner dashboard proof panel (PART 1, 2026-12-17).
//
// Real counts only, from records the partner is already allowed to
// read under the canonical rules — no rules change, and nothing here
// touches the blind-judging fence:
//   members        partners/{id}/members        (owner read; the roster
//                                                loadSeatMembers already
//                                                does — reused, not re-read)
//   names/wins/    publicProfiles/{uid}         (public read; arenaWins +
//   streaks                                     streakDays are public
//                                                trophy fields)
//   duel wins      duelRecords/{uid}            (public read)
//   entered        feedItems type=arena_entry   (public read; the entry
//   tonight        targetId=c-<Chicago date>     announcement names the
//                                                author by owner decision.
//                                                arenaRounds entrants/{uid}
//                                                is own-marker-only BY
//                                                DESIGN — it ties a uid to
//                                                an entry id, so a partner
//                                                read would unblind the
//                                                wall. Never loosen it.)
//   active this    feedItems actorUid in the    (public read) +
//   week           last 7 days                  groups/{groupId}/posts +
//                                                messages authorUid in the
//                                                last 7 days (owner/member
//                                                read of their own room)
//
// Honest limits, surfaced in the panel copy, never papered over:
//   - "Active" means entered or posted. Quiet learning (lessons, XP)
//     lives on the private users doc (users.lastActive) and has no
//     partner-readable source; counting it needs a server-written
//     summary like instructorRosters. That stays labelled pilot.
//   - The arena_entry feed item is a best-effort announcement written
//     after the entry batch, so "entered tonight" can only undercount
//     if that write failed — it can never invent an entrant.
//   - arenaWins/streakDays sync to publicProfiles when a member opens
//     their profile (the Arena closer also increments arenaWins), so
//     a member who has never synced has no number: coverage is
//     reported ("from X of Y profiles"), missing is never read as 0
//     wins earned or a broken streak.
//   - A failed source reads as unavailable (null), never as zero. A
//     capped query reads as a lower bound (capped flag), never exact.
//
// computeProof() is pure and unit-tested (partner-proof.test.js).
// loadProof() runs the queries with an injected db so the test can
// drive it with a fake. Loaded directly by partner-dashboard.html —
// deliberately NOT via master-loader, so no site-wide cache-bust.
(function (global) {
  'use strict';

  var WEEK_MS = 7 * 24 * 60 * 60 * 1000;
  var FEED_LIMIT = 1000;   // 7 days of public feed; capped = lower bound
  var ROOM_LIMIT = 500;    // per room lane (posts, messages)
  var ENTERED_LIMIT = 500; // one round's entry announcements

  function num(v) {
    return (typeof v === 'number' && isFinite(v) && v >= 0) ? v : null;
  }
  function uniq(list) {
    var seen = {}, out = [];
    (list || []).forEach(function (x) {
      if (x && !seen[x]) { seen[x] = 1; out.push(x); }
    });
    return out;
  }
  function nameOf(profiles, uid) {
    var p = (profiles && profiles[uid]) || {};
    return p.displayName || p.username || 'Member';
  }

  // Tonight's daily round id: c-YYYY-MM-DD on the Chicago clock, the
  // same derivation feed.html/missions.html use for the daily lane.
  function tonightRoundId(nowMs) {
    var d = new Date(typeof nowMs === 'number' ? nowMs : Date.now());
    var dateStr = d.toLocaleDateString('en-CA', { timeZone: 'America/Chicago' });
    return 'c-' + dateStr;
  }

  /* Pure counts. Input:
       memberUids   [uid]
       profiles     {uid: publicProfile} (missing uid = never synced)
       duelRecords  {uid: {wins}} (missing uid = no record read/held)
       enteredUids  [actorUid] from tonight's arena_entry feed items,
                    or null when that source failed
       activityUids [uid] seen entering/posting in the last 7 days,
                    or null when every activity source failed
       activityCapped / enteredCapped  a query hit its limit
       activityPartial  one activity lane failed (count is a floor)
       duelFailed   [uid] whose duelRecords read failed
     Output metrics carry null for unavailable — the UI must show an
     unavailable state for null, never a zero. */
  function computeProof(input) {
    var inp = input || {};
    var members = uniq(inp.memberUids);
    var memberSet = {};
    members.forEach(function (u) { memberSet[u] = 1; });
    var profiles = inp.profiles || {};

    function intersect(uids) {
      if (!Array.isArray(uids)) return null;
      return uniq(uids).filter(function (u) { return memberSet[u]; });
    }
    var active = intersect(inp.activityUids);
    var entered = intersect(inp.enteredUids);

    var arenaWins = 0, arenaCounted = 0, topArena = null;
    var streakHolders = [], streakCounted = 0;
    members.forEach(function (uid) {
      var p = profiles[uid];
      if (!p) return;
      var w = num(p.arenaWins);
      if (w !== null) {
        arenaWins += w; arenaCounted++;
        if (w > 0 && (!topArena || w > topArena.wins)) {
          topArena = { uid: uid, name: nameOf(profiles, uid), wins: w };
        }
      }
      var s = num(p.streakDays);
      if (s !== null) {
        streakCounted++;
        if (s >= 2) streakHolders.push({ uid: uid, name: nameOf(profiles, uid), days: s });
      }
    });
    streakHolders.sort(function (a, b) { return b.days - a.days; });

    var duelWins = 0, duelCounted = 0;
    var duelFailed = {};
    (inp.duelFailed || []).forEach(function (u) { duelFailed[u] = 1; });
    members.forEach(function (uid) {
      if (duelFailed[uid]) return;
      duelCounted++;
      var rec = (inp.duelRecords || {})[uid];
      var w = rec ? num(rec.wins) : null;
      if (w !== null) duelWins += w;
    });

    return {
      memberCount: members.length,
      activeThisWeek: active === null ? null : active.length,
      activeNames: active === null ? [] : active.map(function (u) { return nameOf(profiles, u); }),
      activityCapped: !!inp.activityCapped,
      activityPartial: !!inp.activityPartial,
      enteredTonight: entered === null ? null : entered.length,
      enteredNames: entered === null ? [] : entered.map(function (u) { return nameOf(profiles, u); }),
      enteredCapped: !!inp.enteredCapped,
      arenaWins: arenaWins,
      arenaWinsCounted: arenaCounted,
      topArenaWinner: topArena,
      duelWins: duelWins,
      duelCounted: duelCounted,
      onStreak: streakHolders.length,
      streakCounted: streakCounted,
      longestStreak: streakHolders.length ? streakHolders[0] : null,
      streakHolders: streakHolders.slice(0, 5)
    };
  }

  /* Query half. deps: {db, firebase}. opts: {groupId, memberUids,
     profiles, nowMs}. Resolves the computeProof() result plus
     {roundId}. Every lane fails soft to its unavailable/partial
     state; this never rejects. */
  function loadProof(deps, opts) {
    var db = deps.db;
    var o = opts || {};
    var members = uniq(o.memberUids);
    var nowMs = typeof o.nowMs === 'number' ? o.nowMs : Date.now();
    var roundId = tonightRoundId(nowMs);
    if (!members.length) {
      var empty = computeProof({ memberUids: [], profiles: o.profiles || {},
        enteredUids: [], activityUids: [] });
      empty.roundId = roundId;
      return Promise.resolve(empty);
    }
    var cutoff = nowMs - WEEK_MS;
    var cutoffTs = (deps.firebase && deps.firebase.firestore &&
        deps.firebase.firestore.Timestamp)
      ? deps.firebase.firestore.Timestamp.fromMillis(cutoff) : new Date(cutoff);

    function lane(promise) {
      return promise.then(function (v) { return { ok: true, value: v }; },
        function () { return { ok: false, value: null }; });
    }
    function uidsOf(snap, field) {
      var out = [];
      snap.forEach(function (d) {
        var v = (d.data() || {})[field];
        if (v) out.push(v);
      });
      return out;
    }

    var enteredQ = lane(db.collection('feedItems')
      .where('targetId', '==', roundId)
      .where('type', '==', 'arena_entry')
      .limit(ENTERED_LIMIT).get());
    var feedQ = lane(db.collection('feedItems')
      .where('createdAt', '>=', cutoffTs)
      .orderBy('createdAt', 'desc').limit(FEED_LIMIT).get());
    var roomQs = [];
    if (o.groupId) {
      ['posts', 'messages'].forEach(function (sub) {
        roomQs.push(lane(db.collection('groups').doc(o.groupId).collection(sub)
          .where('createdAt', '>=', cutoffTs)
          .orderBy('createdAt', 'desc').limit(ROOM_LIMIT).get()));
      });
    }
    var duelQs = members.map(function (uid) {
      return lane(db.collection('duelRecords').doc(uid).get())
        .then(function (r) { return { uid: uid, ok: r.ok, snap: r.value }; });
    });

    return Promise.all([enteredQ, feedQ, Promise.all(roomQs), Promise.all(duelQs)])
      .then(function (res) {
        var entered = res[0], feed = res[1], room = res[2], duels = res[3];

        var activityUids = [], activityCapped = false, lanesOk = 0, lanesTotal = 1 + room.length;
        if (feed.ok) {
          lanesOk++;
          activityUids = activityUids.concat(uidsOf(feed.value, 'actorUid'));
          if (feed.value.size >= FEED_LIMIT) activityCapped = true;
        }
        room.forEach(function (r) {
          if (r.ok) {
            lanesOk++;
            activityUids = activityUids.concat(uidsOf(r.value, 'authorUid'));
            if (r.value.size >= ROOM_LIMIT) activityCapped = true;
          }
        });

        var duelRecords = {}, duelFailed = [];
        duels.forEach(function (d) {
          if (!d.ok) { duelFailed.push(d.uid); return; }
          if (d.snap && d.snap.exists) duelRecords[d.uid] = d.snap.data() || {};
        });

        var proof = computeProof({
          memberUids: members,
          profiles: o.profiles || {},
          duelRecords: duelRecords,
          duelFailed: duelFailed,
          enteredUids: entered.ok ? uidsOf(entered.value, 'actorUid') : null,
          enteredCapped: entered.ok && entered.value.size >= ENTERED_LIMIT,
          activityUids: lanesOk ? activityUids : null,
          activityCapped: activityCapped,
          activityPartial: lanesOk > 0 && lanesOk < lanesTotal
        });
        proof.roundId = roundId;
        return proof;
      });
  }

  var api = { computeProof: computeProof, loadProof: loadProof,
    tonightRoundId: tonightRoundId, WEEK_MS: WEEK_MS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.CDPartnerProof = api;
})(typeof window !== 'undefined' ? window : globalThis);
