// group-rivalry.js — PART 2 group rivalry (2026-12-17).
//
// One group, one rivalry: duels challenged from inside a group room
// carry groupId + groupName, ride the room feed while live, land as
// results when decided, and build honest standings from decided
// group duels only. This module is the shared pure logic for
// group.html (room feed + standings + rematch), profile.html (the
// challenge creator stamps the group), and duel.html (group chip,
// one-tap rematch, member vote prompt fan-out). Loaded directly by
// those three pages — deliberately NOT via master-loader, so no
// site-wide loader cache-bust. Also loadable in Node for
// scripts/group-rivalry.test.js.
//
// Honesty rules baked in:
//   - standings count ONLY duels the closer settled (state closed,
//     winner named, reason votes/default). A duel past its vote
//     deadline but not yet settled is a result row, never a standing.
//   - the vote prompt goes to group members who are not duelists.
//     The bell fan-out is written by a duelist's client when voting
//     opens; rules pin it to one deterministic doc per member per
//     duel, so a retry can never double-notify. If the rules paste
//     has not landed the writes fail quietly and the room's unread
//     vote row still carries the prompt — nobody claims a bell rang
//     that did not.
(function (global) {
  'use strict';

  var DAY_MS = 24 * 3600 * 1000;

  function tsMs(ts) {
    if (!ts) return 0;
    if (typeof ts.toMillis === 'function') return ts.toMillis();
    if (ts instanceof Date) return ts.getTime();
    if (typeof ts === 'number') return ts;
    if (typeof ts.seconds === 'number') return ts.seconds * 1000;
    return 0;
  }

  // Deep link from the room into the profile challenge sheet:
  // /profile.html?u=<uid>&challenge=1&group=<gid>&groupName=<name>
  // The name rides along for the sheet copy; profile re-reads the
  // group doc and prefers its real name before stamping.
  function challengeUrl(uid, groupId, groupName) {
    var url = '/profile.html?u=' + encodeURIComponent(uid || '') + '&challenge=1';
    if (groupId) url += '&group=' + encodeURIComponent(groupId);
    if (groupName) url += '&groupName=' + encodeURIComponent(String(groupName).slice(0, 80));
    return url;
  }

  // Effective phase, mirroring duel.html's derive() / profile's
  // ppDuelRowState: the closer's settled state is authoritative;
  // otherwise the phase is derived from the client timestamps.
  // Returns: pending | shooting | voting | decided | declined |
  // expired | void. 'decided' here means a winner stands (settled
  // by the closer, or the vote/default deadline passed) — standings
  // use the stricter isSettled() below.
  function duelPhase(d, now) {
    if (!d) return 'void';
    now = now || Date.now();
    if (d.state === 'closed') {
      if (d.closeReason === 'declined') return 'declined';
      if (d.closeReason === 'expired') return 'expired';
      if (d.winnerUid) return 'decided';
      return 'void';
    }
    if (d.declinedAt) return 'declined';
    if (!d.acceptedAt) return now > tsMs(d.acceptBy) ? 'expired' : 'pending';
    if (d.voteBy) return now > tsMs(d.voteBy) ? 'decided' : 'voting';
    return now > tsMs(d.submitBy) ? 'decided' : 'shooting';
  }

  function isLive(d, now) {
    var p = duelPhase(d, now);
    return p === 'pending' || p === 'shooting' || p === 'voting';
  }

  // Settled = the duel closer named the winner. Only these count
  // toward standings; nothing is re-derived client-side.
  function isSettled(d) {
    return !!(d && d.state === 'closed' && d.winnerUid &&
      (d.closeReason === 'votes' || d.closeReason === 'default'));
  }

  function winnerName(d) {
    if (!d || !d.winnerUid) return '';
    if (d.winnerUid === d.challengerUid) return d.challengerName || 'Operator';
    if (d.winnerUid === d.opponentUid) return d.opponentName || 'Operator';
    return '';
  }

  // Room feed order: voting first (the room can act), then the rest
  // of the live duels, then results newest-first. Declined/expired/
  // void duels are not rivalry — they never reach the feed.
  var PHASE_RANK = { voting: 0, shooting: 1, pending: 2, decided: 3 };
  function roomDuels(duels, now) {
    now = now || Date.now();
    return (duels || [])
      .map(function (d) { return { duel: d, phase: duelPhase(d, now) }; })
      .filter(function (x) { return PHASE_RANK[x.phase] !== undefined; })
      .sort(function (a, b) {
        var r = PHASE_RANK[a.phase] - PHASE_RANK[b.phase];
        if (r) return r;
        return tsMs(b.duel.createdAt) - tsMs(a.duel.createdAt);
      });
  }

  // Honest standings from settled group duels only. Names prefer the
  // live member roster (memberNames: uid -> name) over the name
  // stamped on the duel. Sorted wins desc, losses asc, name asc.
  function standings(duels, memberNames) {
    var byUid = {};
    (duels || []).forEach(function (d) {
      if (!isSettled(d)) return;
      [d.challengerUid, d.opponentUid].forEach(function (uid) {
        if (!uid) return;
        if (!byUid[uid]) {
          byUid[uid] = {
            uid: uid,
            name: (memberNames && memberNames[uid]) ||
              (uid === d.challengerUid ? d.challengerName : d.opponentName) ||
              'Operator',
            wins: 0, losses: 0, played: 0
          };
        }
      });
      var loserUid = d.winnerUid === d.challengerUid ? d.opponentUid : d.challengerUid;
      if (byUid[d.winnerUid]) { byUid[d.winnerUid].wins++; byUid[d.winnerUid].played++; }
      if (loserUid && byUid[loserUid]) { byUid[loserUid].losses++; byUid[loserUid].played++; }
    });
    return Object.keys(byUid).map(function (uid) { return byUid[uid]; })
      .sort(function (a, b) {
        return (b.wins - a.wins) || (a.losses - b.losses) ||
          String(a.name).localeCompare(String(b.name));
      });
  }

  // Who gets the vote prompt: group members, minus the two duelists
  // (they cannot vote), deduped, order preserved.
  function voteRecipients(memberUids, duel) {
    var seen = {};
    return (memberUids || []).filter(function (uid) {
      if (!uid || seen[uid]) return false;
      seen[uid] = true;
      return uid !== (duel && duel.challengerUid) &&
             uid !== (duel && duel.opponentUid);
    });
  }

  // The bell item a duelist's client writes into each member's
  // inbox when voting opens. The doc id is deterministic
  // (<duelId>_vote) and the rules allow the create only in that
  // exact shape, so fan-out retries are no-ops, never duplicates.
  function voteNotification(duel, duelId, serverTs) {
    var groupName = (duel && duel.groupName) || 'your group';
    var theme = (duel && duel.theme) || 'a group duel';
    return {
      title: 'Group duel voting is open',
      body: (((duel && duel.challengerName) || 'Operator') + ' vs ' +
        ((duel && duel.opponentName) || 'Operator') + ' — "' + theme +
        '" in ' + groupName + '. Your vote picks the winner.').slice(0, 200),
      href: '/duel.html?d=' + duelId,
      kind: 'group-duel-vote',
      duelId: duelId,
      groupId: (duel && duel.groupId) || '',
      read: false,
      createdAt: serverTs
    };
  }

  // Fan the vote prompt out to the room. Best-effort per member:
  // one denied write (rules not pasted yet, member left, already
  // notified) never blocks the rest. Resolves {sent, failed} —
  // callers report honestly, never claim a bell that did not land.
  function notifyGroupVote(db, firebase, duel, duelId, memberUids) {
    var recipients = voteRecipients(memberUids, duel);
    if (!db || !duel || !duel.groupId || !recipients.length) {
      return Promise.resolve({ sent: 0, failed: 0 });
    }
    var serverTs = null;
    try { serverTs = firebase.firestore.FieldValue.serverTimestamp(); }
    catch (e) { serverTs = new Date(); }
    var payload = voteNotification(duel, duelId, serverTs);
    var sent = 0, failed = 0;
    return Promise.all(recipients.map(function (uid) {
      return db.collection('notifications').doc(uid).collection('items')
        .doc(duelId + '_vote').set(payload)
        .then(function () { sent++; })
        .catch(function () { failed++; });
    })).then(function () { return { sent: sent, failed: failed }; });
  }

  // One-tap rematch payload: same pair (the tapper challenges), same
  // theme + brief, same group stamp, rematchOf pointing at the duel
  // it answers. makeTs(ms) / serverTs are injected so the same
  // builder runs in the browser (Firestore Timestamps) and in tests.
  function rematchPayload(old, oldId, me, now, makeTs, serverTs) {
    if (!old || !me || !me.uid) return null;
    var iAmChallenger = old.challengerUid === me.uid;
    var iAmOpponent = old.opponentUid === me.uid;
    if (!iAmChallenger && !iAmOpponent) return null;
    var oppUid = iAmChallenger ? old.opponentUid : old.challengerUid;
    if (!oppUid) return null;
    var payload = {
      challengerUid: me.uid,
      challengerName: me.name || 'Operator',
      challengerAvatar: me.avatar || '',
      opponentUid: oppUid,
      opponentName: (iAmChallenger ? old.opponentName : old.challengerName) || 'Operator',
      opponentAvatar: (iAmChallenger ? old.opponentAvatar : old.challengerAvatar) || '',
      theme: String(old.theme || '').slice(0, 60),
      brief: String(old.brief || '').slice(0, 240),
      createdAt: serverTs,
      acceptBy: makeTs(now + DAY_MS),
      acceptedAt: null,
      submitBy: null,
      declinedAt: null,
      voteBy: null,
      winnerUid: null,
      rematchOf: oldId || ''
    };
    if (old.groupId) {
      payload.groupId = old.groupId;
      payload.groupName = String(old.groupName || '').slice(0, 80);
      /* Carry the room mode; duel.html re-reads the group doc and
         overrides with the CURRENT mode before creating. */
      payload.groupVisibility = old.groupVisibility === 'public' ? 'public' : 'private';
    }
    if (!payload.theme) return null;
    return payload;
  }

  // A live duel between the same pair in the same group scope blocks
  // a duplicate challenge/rematch — the tap lands on the live duel
  // instead. A group challenge is only blocked by a live duel in
  // that same group; a plain challenge keeps the old any-scope guard.
  function livePairDuel(duels, meUid, oppUid, groupId, now) {
    var hit = null;
    (duels || []).forEach(function (d) {
      if (hit || !d) return;
      var pair = (d.challengerUid === meUid && d.opponentUid === oppUid) ||
                 (d.challengerUid === oppUid && d.opponentUid === meUid);
      if (!pair || !isLive(d, now)) return;
      if (groupId && d.groupId !== groupId) return;
      hit = d;
    });
    return hit;
  }

  var api = {
    DAY_MS: DAY_MS,
    tsMs: tsMs,
    challengeUrl: challengeUrl,
    duelPhase: duelPhase,
    isLive: isLive,
    isSettled: isSettled,
    winnerName: winnerName,
    roomDuels: roomDuels,
    standings: standings,
    voteRecipients: voteRecipients,
    voteNotification: voteNotification,
    notifyGroupVote: notifyGroupVote,
    rematchPayload: rematchPayload,
    livePairDuel: livePairDuel
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.CDGroupRivalry = api;
})(typeof window !== 'undefined' ? window : globalThis);
