// group-room.js — group room entry points + partner membership heal
// (GROUP LOOP FIX 2026-12-17).
//
// The loop this closes: a partner home group is created type 'cohort'
// (admin tenant creation), but the cohort member-create rule only
// accepted a live instructor link as proof — so the seat claim's
// best-effort room-membership write was rejected and swallowed, and
// the member landed locked out of their own room with no way back in.
// The rules fix accepts the live seat doc
// (partners/{partnerId}/members/{uid}) as proof, mirroring the
// instructor link. This module is the client half:
//
//   resolveRooms(uid, userData) — the rooms a signed-in user belongs
//     to, for entry points (Settings, operator dashboard, Signal):
//     partner room via partners/{partnerId}.groupId, class room via
//     the deterministic cohort_<instructorId> id. Never invents a
//     room: no partnerId/instructorId, no entry.
//   ensurePartnerMembership(uid, partnerId) — heal a seat holder who
//     is missing their room member doc (claimed before the rules
//     fix, or the claim follow-up failed). Verifies the seat (or
//     partner ownership) first, then writes the member doc. Returns
//     an honest result — callers surface a failure, never swallow it.
//   ensureForGroup(uid, groupId) — the group-page heal: only when
//     the user's own partnerId names this exact group.
//
// Stage 4 (2026-12-17) adds, on the same module:
//   unread basics — per-user lastSeen on users/{uid}.groupLastSeen
//     (a map gid -> timestamp; the users self-update rule already
//     allows it, so no rules change). Counts cover group chat,
//     wall posts, and a newer pinned announcement, excluding the
//     reader's own posts/messages. No lastSeen yet = baseline is
//     stamped on first entry-point render and nothing badges —
//     history from before the baseline never invents a count.
//     Visiting the room stamps lastSeen and clears the badge.
//   waitlist promotion — a full claim stamps waitlistPartnerId +
//     waitlistCode on the user doc (settings/join). On a later
//     visit checkWaitlist re-runs the real claim transaction; if
//     a seat has opened the claim lands, the waitlist doc and
//     stamps clear, and an inbox notice is written to the user's
//     own notifications (the bell). No email, no push, no fake
//     "we told them": the notice exists only after a real claim.
//     Honest limit: promotion happens on the member's next visit,
//     and the claim race is first-to-return — client rules cannot
//     enforce strict queue order or write another user's seat.
//   club leave + co-host assign — leaveClub deletes the member doc
//     and moves memberCount -1 in one batch (rules tie the count
//     move to the member doc disappearing); setMemberRole lets
//     the owner make/remove a mod (owner-only member update rule,
//     tightened to role-only mod/member).
//   own-group memory — joinedGroupIds on the user doc, stamped
//     on join/create/room visit, so groups.html can list the
//     member's own clubs AND crews (private ones included) —
//     there is no collection-group query for member docs whose
//     uid is only the doc id.
//
// Loaded directly by the pages that need it (settings, group,
// operator-dashboard, feed, partner-dashboard, join, groups) — deliberately
// NOT via master-loader, so shipping it needs no site-wide loader
// cache-bust. Also loadable in Node for scripts/group-room.test.js.
(function (global) {
  'use strict';

  function roomHref(groupId) {
    return '/group.html?id=' + encodeURIComponent(groupId);
  }
  function cohortGroupId(instructorUid) {
    return 'cohort_' + instructorUid;
  }
  function badgeText(n) { return n > 9 ? '9+' : String(n); }

  function createGroupRoom(deps) {
    var db = deps.db;
    var firebase = deps.firebase;
    function ts() { return firebase.firestore.FieldValue.serverTimestamp(); }

    // Entry-point rooms for a user doc. Partner name comes from the
    // tenant branding (falling back to the company name, then the
    // partner id); class name from the instructor's public profile.
    // A failed lookup still returns the room with a plain label —
    // the link is the point, the name is decoration.
    function resolveRooms(uid, userData) {
      var d = userData || {};
      var jobs = [];
      if (d.partnerId) {
        jobs.push(db.collection('partners').doc(d.partnerId).get().then(function (s) {
          if (!s.exists) return null;
          var p = s.data() || {};
          if (!p.groupId) return null;
          var b = p.branding || {};
          return { kind: 'partner', id: d.partnerId, groupId: p.groupId,
            label: 'Group', name: b.name || p.companyName || d.partnerId,
            href: roomHref(p.groupId) };
        }).catch(function () { return null; }));
      }
      if (d.instructorId) {
        var gid = cohortGroupId(d.instructorId);
        jobs.push(db.collection('publicProfiles').doc(d.instructorId).get().then(function (s) {
          var p = s.exists ? (s.data() || {}) : {};
          return { kind: 'instructor', id: d.instructorId, groupId: gid,
            label: 'Class', name: p.displayName || p.username || 'Your class',
            href: roomHref(gid) };
        }).catch(function () {
          return { kind: 'instructor', id: d.instructorId, groupId: gid,
            label: 'Class', name: 'Your class', href: roomHref(gid) };
        }));
      }
      return Promise.all(jobs).then(function (rooms) {
        return rooms.filter(function (r) { return !!r; });
      });
    }

    // Heal: make sure a seat holder (or the partner owner) actually
    // holds the room member doc. Result: { ok, groupId, href, healed,
    // reason } — reasons: 'already-member', 'healed', 'no-seat',
    // 'no-room', 'write-failed', 'bad-args'.
    //
    // Membership check without a member-doc read: a cohort group doc
    // is readable only by its owner/members/admin, so a successful
    // read of a cohort room means the membership already stands —
    // and writing again would be an update, which the rules reserve
    // to the room owner. A denied read is the locked-out state: the
    // member create is the heal, and the seat doc is its proof.
    function ensurePartnerMembership(uid, partnerId) {
      if (!uid || !partnerId) return Promise.resolve({ ok: false, reason: 'bad-args' });
      var pRef = db.collection('partners').doc(partnerId);
      return pRef.get().then(function (pSnap) {
        if (!pSnap.exists) return { ok: false, reason: 'no-room' };
        var p = pSnap.data() || {};
        if (!p.groupId) return { ok: false, reason: 'no-room' };
        var groupId = p.groupId;
        var seatCheck = (p.ownerUid === uid)
          ? Promise.resolve(true)
          : pRef.collection('members').doc(uid).get()
              .then(function (m) { return m.exists; })
              .catch(function () { return false; });
        return seatCheck.then(function (hasSeat) {
          if (!hasSeat) return { ok: false, reason: 'no-seat', groupId: groupId };
          var gRef = db.collection('groups').doc(groupId);
          var mRef = gRef.collection('members').doc(uid);
          function writeMember() {
            return mRef.set({ role: p.ownerUid === uid ? 'owner' : 'member', joinedAt: ts() })
              .then(function () {
                return { ok: true, reason: 'healed', healed: true,
                  groupId: groupId, href: roomHref(groupId) };
              })
              .catch(function (err) {
                return { ok: false, reason: 'write-failed', error: err,
                  groupId: groupId, href: roomHref(groupId) };
              });
          }
          return gRef.get().then(function (gSnap) {
            if (!gSnap.exists) return { ok: false, reason: 'no-room', groupId: groupId };
            var g = gSnap.data() || {};
            if (g.type === 'cohort') {
              return { ok: true, reason: 'already-member', healed: false,
                groupId: groupId, href: roomHref(groupId) };
            }
            // Non-cohort room: the group doc is public-read, so check
            // the member doc itself before writing.
            if ((g.removedMemberUids || []).indexOf(uid) > -1) {
              return { ok: false, reason: 'removed', groupId: groupId };
            }
            return mRef.get().then(function (mSnap) {
              if (mSnap.exists) {
                return { ok: true, reason: 'already-member', healed: false,
                  groupId: groupId, href: roomHref(groupId) };
              }
              return writeMember();
            }).catch(function () { return writeMember(); });
          }).catch(function () {
            // Denied read = locked out of a cohort room. Heal it.
            return writeMember();
          });
        });
      }).catch(function (err) {
        return { ok: false, reason: 'write-failed', error: err };
      });
    }

    // Group-page heal: the signed-in user's own partner seat must
    // name this exact group — never heal into someone else's room.
    function ensureForGroup(uid, groupId) {
      if (!uid || !groupId) return Promise.resolve({ ok: false, reason: 'bad-args' });
      return db.collection('users').doc(uid).get().then(function (uSnap) {
        var u = uSnap.exists ? (uSnap.data() || {}) : {};
        if (!u.partnerId) return { ok: false, reason: 'no-partner' };
        return db.collection('partners').doc(u.partnerId).get().then(function (pSnap) {
          var p = pSnap.exists ? (pSnap.data() || {}) : {};
          if (p.groupId !== groupId) return { ok: false, reason: 'other-room' };
          return ensurePartnerMembership(uid, u.partnerId);
        });
      }).catch(function (err) {
        return { ok: false, reason: 'write-failed', error: err };
      });
    }


    /* ---- Stage 4: unread, waitlist, leave, mod, own list ---- */
    function fv() { return firebase.firestore.FieldValue; }
    function tsMillis(v) {
      if (!v) return 0;
      if (typeof v.toMillis === 'function') return v.toMillis();
      if (typeof v.seconds === 'number') return v.seconds * 1000;
      if (typeof v === 'number') return v;
      return 0;
    }
    function markSeen(uid, groupId) {
      if (!uid || !groupId) return Promise.resolve(false);
      var patch = {};
      patch['groupLastSeen.' + groupId] = ts();
      return db.collection('users').doc(uid).update(patch)
        .then(function () { return true; }).catch(function () { return false; });
    }
    function rememberGroup(uid, groupId) {
      if (!uid || !groupId || !fv().arrayUnion) return Promise.resolve(false);
      return db.collection('users').doc(uid)
        .update({ joinedGroupIds: fv().arrayUnion(groupId) })
        .then(function () { return true; }).catch(function () { return false; });
    }
    function forgetGroup(uid, groupId) {
      if (!uid || !groupId || !fv().arrayRemove) return Promise.resolve(false);
      var patch = { joinedGroupIds: fv().arrayRemove(groupId) };
      if (fv().delete) patch['groupLastSeen.' + groupId] = fv().delete();
      return db.collection('users').doc(uid).update(patch)
        .then(function () { return true; }).catch(function () { return false; });
    }

    // Unread in one room since lastSeenMs: chat + posts + replies
    // (root lastReplyAt stamp, own excluded, each capped at 20
    // reads) + a pinned announcement
    // newer than lastSeen. A denied/failed read counts 0 for that
    // lane — a badge never guesses.
    function unreadForRoom(uid, groupId, lastSeenMs) {
      var zero = { chat: 0, posts: 0, replies: 0, announcement: 0, total: 0 };
      if (!uid || !groupId || !lastSeenMs) return Promise.resolve(zero);
      var gRef = db.collection('groups').doc(groupId);
      var since = firebase.firestore.Timestamp
        ? firebase.firestore.Timestamp.fromMillis(lastSeenMs) : lastSeenMs;
      function countLane(sub) {
        return gRef.collection(sub).where('createdAt', '>', since)
          .orderBy('createdAt', 'desc').limit(20).get()
          .then(function (snap) {
            var n = 0;
            snap.forEach(function (doc) {
              if ((doc.data() || {}).authorUid !== uid) n++;
            });
            return n;
          }).catch(function () { return 0; });
      }
      var pinLane = gRef.get().then(function (snap) {
        var g = snap.exists ? (snap.data() || {}) : {};
        var pin = g.pinnedAnnouncement;
        var at = pin && typeof pin === 'object' ? tsMillis(pin.updatedAt) : 0;
        return at > lastSeenMs ? 1 : 0;
      }).catch(function () { return 0; });
      function countReplyLane(sub) {
        return gRef.collection(sub).where('lastReplyAt', '>', since)
          .orderBy('lastReplyAt', 'desc').limit(20).get()
          .then(function (snap) {
            var n = 0;
            snap.forEach(function (doc) {
              if ((doc.data() || {}).lastReplyBy !== uid) n++;
            });
            return n;
          }).catch(function () { return 0; });
      }
      return Promise.all([countLane('messages'), countLane('posts'),
        countReplyLane('posts'), countReplyLane('messages'), pinLane])
        .then(function (parts) {
          var replies = parts[2] + parts[3];
          return { chat: parts[0], posts: parts[1], replies: replies,
            announcement: parts[4],
            total: parts[0] + parts[1] + replies + parts[4] };
        });
    }

    // Badges for a set of rooms. Rooms with no lastSeen stamp get
    // their baseline stamped now and report 0 (see header note).
    function unreadForRooms(uid, rooms, userData) {
      var seen = (userData && userData.groupLastSeen) || {};
      var out = {};
      return Promise.all((rooms || []).map(function (room) {
        var ms = tsMillis(seen[room.groupId]);
        if (!ms) { markSeen(uid, room.groupId); out[room.groupId] = { total: 0 }; return null; }
        return unreadForRoom(uid, room.groupId, ms).then(function (u) {
          out[room.groupId] = u;
        });
      })).then(function () { return out; });
    }

    function stampWaitlist(uid, partnerId, code) {
      if (!uid || !partnerId) return Promise.resolve(false);
      return db.collection('users').doc(uid).update({
        waitlistPartnerId: partnerId, waitlistCode: code || null,
        waitlistedAt: ts()
      }).then(function () { return true; }).catch(function () { return false; });
    }

    // Waitlist promotion check. claimSeat is injected (CDPartner's
    // real claim transaction) so this module never duplicates seat
    // logic. States: 'none' (not waitlisted / already seated),
    // 'waiting' (still full or closed), 'promoted' (seat claimed
    // now, notice written), 'error'.
    function checkWaitlist(uid, userData, claimSeat) {
      var d = userData || {};
      if (!uid || !d.waitlistPartnerId || d.partnerId) {
        return Promise.resolve({ state: 'none' });
      }
      var partnerId = d.waitlistPartnerId;
      return db.collection('partners').doc(partnerId).get().then(function (snap) {
        if (!snap.exists) return { state: 'none' };
        var p = snap.data() || {};
        var pool = (p.seatPool === null || p.seatPool === undefined)
          ? null : p.seatPool + (p.seatsAddon || 0);
        var open = pool === null || (p.seatsUsed || 0) < pool;
        var name = (p.branding && p.branding.name) || p.companyName || 'your group';
        if (!open || p.joinEnabled === false || p.status === 'frozen' ||
            p.status === 'suspended' || p.status === 'closed') {
          return { state: 'waiting', partnerId: partnerId, name: name };
        }
        if (!claimSeat || !d.waitlistCode) {
          return { state: 'waiting', partnerId: partnerId, name: name, seatOpen: true };
        }
        return claimSeat(d.waitlistCode, { uid: uid }).then(function (r) {
          if (!r || !r.ok) return { state: 'waiting', partnerId: partnerId, name: name };
          var href = p.groupId ? roomHref(p.groupId) : '/operator-dashboard.html';
          var cleanup = [
            db.collection('partners').doc(partnerId).collection('waitlist')
              .doc(uid).delete().catch(function () {}),
            db.collection('users').doc(uid).update({
              waitlistPartnerId: null, waitlistCode: null, waitlistedAt: null
            }).catch(function () {}),
            db.collection('notifications').doc(uid).collection('items').add({
              title: 'Your seat opened up',
              body: 'A spot in ' + name + ' opened and your seat is claimed. Your group room is ready.',
              href: href, kind: 'waitlist-promotion', read: false, createdAt: ts()
            }).catch(function () {})
          ];
          if (p.groupId) cleanup.push(rememberGroup(uid, p.groupId));
          return Promise.all(cleanup).then(function () {
            return { state: 'promoted', partnerId: partnerId, name: name, href: href };
          });
        }).catch(function () { return { state: 'error', partnerId: partnerId, name: name }; });
      }).catch(function () { return { state: 'error', partnerId: partnerId }; });
    }

    // Leave a club/crew: member doc + memberCount -1 in one batch
    // (rules tie the count to the doc disappearing), then forget
    // the own-list entry. Owners cannot leave their own group —
    // there is no ownership transfer; they delete it instead.
    // Cohort rooms are left by releasing the seat/enrollment in
    // Settings, never here, so the seat record stays truthful.
    function leaveClub(uid, groupId) {
      if (!uid || !groupId) return Promise.resolve({ ok: false, reason: 'bad-args' });
      var gRef = db.collection('groups').doc(groupId);
      return Promise.all([
        gRef.get(), gRef.collection('members').doc(uid).get()
      ]).then(function (snaps) {
        var g = snaps[0].exists ? (snaps[0].data() || {}) : null;
        if (!g) return { ok: false, reason: 'no-group' };
        if (g.type === 'cohort') return { ok: false, reason: 'cohort' };
        if (!snaps[1].exists) return { ok: false, reason: 'not-member' };
        if (g.ownerUid === uid || (snaps[1].data() || {}).role === 'owner') {
          return { ok: false, reason: 'owner' };
        }
        var batch = db.batch();
        batch.delete(gRef.collection('members').doc(uid));
        batch.update(gRef, { memberCount: fv().increment(-1) });
        return batch.commit().then(function () {
          return forgetGroup(uid, groupId).then(function () {
            return { ok: true, reason: 'left' };
          });
        }).catch(function () {
          // Rules not pasted yet (or a drifted count): the member
          // delete itself is already allowed, so leave still lands
          // and only the stored count drifts until reconciled.
          return gRef.collection('members').doc(uid).delete().then(function () {
            return forgetGroup(uid, groupId).then(function () {
              return { ok: true, reason: 'left-count-drift' };
            });
          }).catch(function (err) {
            return { ok: false, reason: 'write-failed', error: err };
          });
        });
      }).catch(function (err) {
        return { ok: false, reason: 'write-failed', error: err };
      });
    }

    // Host assigns/removes a co-host (stored role stays 'mod' — see
    // HOST MODEL note below). The member update rule is
    // owner-only and role-only; this also refuses touching the
    // owner row or oneself client-side.
    function setMemberRole(actorUid, groupId, targetUid, role) {
      if (!actorUid || !groupId || !targetUid ||
          (role !== 'mod' && role !== 'member') || actorUid === targetUid) {
        return Promise.resolve({ ok: false, reason: 'bad-args' });
      }
      var gRef = db.collection('groups').doc(groupId);
      return gRef.collection('members').doc(targetUid).get().then(function (snap) {
        if (!snap.exists) return { ok: false, reason: 'not-member' };
        if ((snap.data() || {}).role === 'owner') return { ok: false, reason: 'owner' };
        return gRef.collection('members').doc(targetUid).update({ role: role })
          .then(function () { return { ok: true, role: role }; })
          .catch(function (err) { return { ok: false, reason: 'write-failed', error: err }; });
      }).catch(function (err) {
        return { ok: false, reason: 'write-failed', error: err };
      });
    }


    /* ---- HOST MODEL (2026-12-17) ----
       One model every room: the owner is the HOST, mods are
       CO-HOSTS. Stored roles deliberately stay 'owner'/'mod' —
       every existing member doc, rule, and cached page already
       speaks those values, so the rename is display + powers, not
       a data migration that could strand a room mid-rollout.
       'cohost' is accepted as an alias wherever a role is read.
       Co-host powers: pin, banner, delete posts/chat, remove
       members. Host-only: branding, seats, billing, visibility,
       co-host assign, transfer, delete room. */
    function isHostRole(role) { return role === 'owner'; }
    function isCohostRole(role) { return role === 'mod' || role === 'cohost'; }
    function roleLabel(role) {
      if (role === 'owner') return 'HOST';
      if (isCohostRole(role)) return 'CO-HOST';
      return '';
    }
    var QUIET_DAYS = 3;
    // Host silence from real stamps only: last host visit, else
    // when this host took over, else room creation. No stamp at
    // all = unknown, never invented silence.
    function quietState(group, nowMs) {
      var g = group || {};
      var last = Math.max(tsMillis(g.hostLastActiveAt),
        tsMillis(g.hostSinceAt), tsMillis(g.createdAt));
      if (!last) return { quiet: false, unknown: true, daysSilent: 0, lastActiveMs: 0 };
      var days = Math.floor(((nowMs || Date.now()) - last) / 86400000);
      return { quiet: days >= QUIET_DAYS, unknown: false,
        daysSilent: Math.max(0, days), lastActiveMs: last };
    }
    // Host visit stamp (caller throttles to once a day). Only the
    // host stamps their own activity — a co-host visit never
    // covers a silent host.
    function stampHostActive(uid, groupId, group) {
      if (!uid || !groupId || !group || group.ownerUid !== uid) {
        return Promise.resolve(false);
      }
      return db.collection('groups').doc(groupId)
        .update({ hostLastActiveAt: ts() })
        .then(function () { return true; }).catch(function () { return false; });
    }
    function readActorTarget(actorUid, groupId, targetUid) {
      var gRef = db.collection('groups').doc(groupId);
      return Promise.all([gRef.get(),
        gRef.collection('members').doc(actorUid).get(),
        gRef.collection('members').doc(targetUid).get()
      ]).then(function (snaps) {
        return { gRef: gRef,
          group: snaps[0].exists ? (snaps[0].data() || {}) : null,
          actor: snaps[1].exists ? (snaps[1].data() || {}) : null,
          target: snaps[2].exists ? (snaps[2].data() || {}) : null };
      });
    }
    // Transfer host to a co-host/member, then the old host is a
    // co-host who can leave like anyone. Partner rooms move the
    // whole tenant in the same batch (partners.ownerUid + the
    // partner_admin stamps) so billing/seats/branding follow the
    // host — rules verify the batch cross-doc. Instructor class
    // rooms refuse: the room id and every enrollment name the
    // instructor of record, so that handover is an admin action,
    // never a client write that would strand students.
    function transferHost(actorUid, groupId, targetUid, opts) {
      var o = opts || {};
      if (!actorUid || !groupId || !targetUid || actorUid === targetUid) {
        return Promise.resolve({ ok: false, reason: 'bad-args' });
      }
      return readActorTarget(actorUid, groupId, targetUid).then(function (r) {
        if (!r.group) return { ok: false, reason: 'no-group' };
        if (r.group.ownerUid !== actorUid) return { ok: false, reason: 'not-host' };
        if (!r.target) return { ok: false, reason: 'not-member' };
        if (r.group.archived === true) return { ok: false, reason: 'archived' };
        var partnerId = r.group.partnerId || o.partnerId || null;
        if (r.group.type === 'cohort' && !partnerId) {
          return { ok: false, reason: 'instructor-room' };
        }
        var batch = db.batch();
        batch.update(r.gRef, {
          ownerUid: targetUid,
          ownerName: o.targetName || r.group.ownerName || 'Operator',
          hostSinceAt: ts(), hostTransferredAt: ts(),
          hostLastActiveAt: fv().delete ? fv().delete() : null
        });
        batch.update(r.gRef.collection('members').doc(targetUid), { role: 'owner' });
        batch.update(r.gRef.collection('members').doc(actorUid), { role: 'mod' });
        if (partnerId) {
          batch.update(db.collection('partners').doc(partnerId),
            { ownerUid: targetUid, updatedAt: ts() });
          batch.update(db.collection('users').doc(actorUid),
            { partnerRole: null, partnerId: null });
          batch.update(db.collection('users').doc(targetUid),
            { partnerRole: 'partner_admin', partnerId: partnerId });
        }
        return batch.commit().then(function () {
          return { ok: true, reason: 'transferred', partnerId: partnerId };
        }).catch(function (err) {
          return { ok: false, reason: 'write-failed', error: err };
        });
      }).catch(function (err) {
        return { ok: false, reason: 'write-failed', error: err };
      });
    }
    // Remove a member from the room (host or co-host; a co-host
    // cannot remove a co-host, nobody removes the host here —
    // transfer first). The uid lands on removedMemberUids so the
    // heal/join paths cannot quietly walk them back in; the seat
    // or enrollment record itself is untouched (seats stay
    // host-only), and allowBack reverses it.
    function removeMember(actorUid, groupId, targetUid) {
      if (!actorUid || !groupId || !targetUid || actorUid === targetUid) {
        return Promise.resolve({ ok: false, reason: 'bad-args' });
      }
      return readActorTarget(actorUid, groupId, targetUid).then(function (r) {
        if (!r.group) return { ok: false, reason: 'no-group' };
        var actorRole = r.group.ownerUid === actorUid ? 'owner'
          : (r.actor && r.actor.role);
        if (!isHostRole(actorRole) && !isCohostRole(actorRole)) {
          return { ok: false, reason: 'not-host' };
        }
        if (!r.target) return { ok: false, reason: 'not-member' };
        if (r.target.role === 'owner' || r.group.ownerUid === targetUid) {
          return { ok: false, reason: 'host' };
        }
        if (isCohostRole(actorRole) && isCohostRole(r.target.role)) {
          return { ok: false, reason: 'cohost' };
        }
        var batch = db.batch();
        batch.delete(r.gRef.collection('members').doc(targetUid));
        var patch = { removedMemberUids: fv().arrayUnion(targetUid) };
        if (r.group.type !== 'cohort') patch.memberCount = fv().increment(-1);
        batch.update(r.gRef, patch);
        return batch.commit().then(function () {
          return { ok: true, reason: 'removed' };
        }).catch(function (err) {
          return { ok: false, reason: 'write-failed', error: err };
        });
      }).catch(function (err) {
        return { ok: false, reason: 'write-failed', error: err };
      });
    }
    function allowBack(actorUid, groupId, targetUid) {
      if (!actorUid || !groupId || !targetUid) {
        return Promise.resolve({ ok: false, reason: 'bad-args' });
      }
      var gRef = db.collection('groups').doc(groupId);
      return Promise.all([gRef.get(),
        gRef.collection('members').doc(actorUid).get()
      ]).then(function (snaps) {
        var g = snaps[0].exists ? (snaps[0].data() || {}) : null;
        if (!g) return { ok: false, reason: 'no-group' };
        var role = g.ownerUid === actorUid ? 'owner'
          : (snaps[1].exists ? (snaps[1].data() || {}).role : null);
        if (!isHostRole(role) && !isCohostRole(role)) {
          return { ok: false, reason: 'not-host' };
        }
        return gRef.update({ removedMemberUids: fv().arrayRemove(targetUid) })
          .then(function () { return { ok: true, reason: 'allowed-back' }; })
          .catch(function (err) {
            return { ok: false, reason: 'write-failed', error: err };
          });
      }).catch(function (err) {
        return { ok: false, reason: 'write-failed', error: err };
      });
    }
    // Pinned announcement bell fan-out. Deterministic id per pin
    // stamp; rules pin the shape and verify the real pin landed
    // in the same batch (notifyStamp match), so this cannot be
    // used as a general spam channel. Cap 120 recipients.
    function notifyPinned(actorUid, groupId, groupName, memberUids, pinStamp) {
      var targets = (memberUids || []).filter(function (u) {
        return u && u !== actorUid;
      }).slice(0, 120);
      if (!actorUid || !groupId || !pinStamp || !targets.length) {
        return Promise.resolve({ sent: 0 });
      }
      var batch = db.batch();
      targets.forEach(function (uid) {
        batch.set(db.collection('notifications').doc(uid).collection('items')
          .doc('pin_' + groupId + '_' + pinStamp), {
          title: 'New pinned announcement',
          body: ('A new announcement is pinned in ' +
            (groupName || 'your group') + '.').slice(0, 200),
          href: roomHref(groupId), kind: 'room-pin',
          groupId: groupId, pinStamp: String(pinStamp),
          read: false, createdAt: ts()
        });
      });
      return batch.commit().then(function () {
        return { sent: targets.length };
      }).catch(function () { return { sent: 0 }; });
    }
    // Quiet-room nudge: a member visit bells the host at most
    // once a day (deterministic UTC-date id, rules verify the
    // host really has been silent 3+ days and the sender is a
    // member). Presence is invited, never policed — one bell,
    // tied to tonight, then silence until tomorrow.
    function maybeQuietNudge(actorUid, groupId, group, groupName, challengeName, nowMs) {
      var g = group || {};
      if (!actorUid || !groupId || !g.ownerUid || g.ownerUid === actorUid) {
        return Promise.resolve({ sent: false, reason: 'bad-args' });
      }
      var q = quietState(g, nowMs);
      if (!q.quiet) return Promise.resolve({ sent: false, reason: 'not-quiet' });
      var d = new Date(nowMs || Date.now());
      var dayId = 'quiet_' + groupId + '_' + d.getUTCFullYear() + '-' +
        (d.getUTCMonth() + 1) + '-' + d.getUTCDate();
      var body = 'Your people are in ' + (groupName || 'your room') + '.' +
        (challengeName ? ' Tonight: ' + challengeName + '.' : '') +
        ' Say something.';
      return db.collection('notifications').doc(g.ownerUid).collection('items')
        .doc(dayId).set({
          title: 'Your room misses its host', body: body.slice(0, 200),
          href: roomHref(groupId), kind: 'room-quiet',
          groupId: groupId, read: false, createdAt: ts()
        }).then(function () { return { sent: true, daysSilent: q.daysSilent }; })
        .catch(function () { return { sent: false, reason: 'already-or-denied' }; });
    }


    /* ---- REQUEST TO JOIN (2026-12-18) ----
       Private rooms reveal nothing to non-members, so the request
       is the door: groups/{gid}/joinRequests/{uid} — one doc per
       person per room, deterministic id, so one pending request is
       structural. The host/co-host bell needs recipient uids the
       requester cannot read from a private room, so host/co-host
       visits sync joinRequestRouting/{gid} (uids only — no room
       name, no host name). Approval is one transaction: partner
       rooms claim a real seat (or waitlist when full), instructor
       rooms enroll, clubs add the member. Decline is silent with
       a 7-day cooldown; the requester tracks status from the
       operator dashboard Your Group rows (joinRequestGroupIds
       mirror on their own user doc — no collection-group index). */
    var JOIN_COOLDOWN_DAYS = 7;
    function joinRequestRef(groupId, uid) {
      return db.collection('groups').doc(groupId)
        .collection('joinRequests').doc(uid);
    }
    function joinRequestState(req, nowMs) {
      if (!req) return { status: 'none', canRequest: true };
      var now = nowMs || Date.now();
      if (req.status === 'declined') {
        var until = tsMillis(req.cooldownUntil);
        return { status: 'declined', cooldownUntilMs: until,
          canRequest: !until || now >= until };
      }
      if (req.status === 'pending' || req.status === 'waitlisted' ||
          req.status === 'approved') {
        return { status: req.status, canRequest: false };
      }
      return { status: req.status || 'none', canRequest: true };
    }
    function getJoinRequest(uid, groupId) {
      if (!uid || !groupId) return Promise.resolve(null);
      return joinRequestRef(groupId, uid).get().then(function (snap) {
        if (!snap.exists) return null;
        var d = snap.data() || {}; d.groupId = groupId; return d;
      }).catch(function () { return null; });
    }
    function listMyJoinRequests(uid, groupIds) {
      var ids = (groupIds || []).filter(Boolean).slice(0, 20);
      return Promise.all(ids.map(function (gid) {
        return getJoinRequest(uid, gid);
      })).then(function (rows) {
        return rows.filter(function (r) { return !!r; });
      });
    }
    function requestToJoin(uid, groupId, profile) {
      var prof = profile || {};
      if (!uid || !groupId) return Promise.resolve({ ok: false, reason: 'bad-args' });
      var ref = joinRequestRef(groupId, uid);
      return Promise.all([ref.get(),
        db.collection('joinRequestRouting').doc(groupId).get()
          .catch(function () { return null; })
      ]).then(function (snaps) {
        var existing = snaps[0].exists ? (snaps[0].data() || {}) : null;
        var state = joinRequestState(existing, Date.now());
        if (existing && !state.canRequest) {
          return { ok: state.status === 'pending' || state.status === 'waitlisted' ||
              state.status === 'approved',
            reason: state.status, status: state.status,
            cooldownUntilMs: state.cooldownUntilMs || 0 };
        }
        var cycle = existing ? (existing.cycle || 1) + 1 : 1;
        var batch = db.batch();
        batch.set(ref, {
          uid: uid,
          name: String(prof.name || 'Operator').slice(0, 80),
          handle: String(prof.handle || '').slice(0, 30),
          avatarUrl: prof.avatarUrl || null,
          status: 'pending', cycle: cycle,
          requestedAt: ts(), updatedAt: ts()
        });
        batch.update(db.collection('users').doc(uid),
          { joinRequestGroupIds: fv().arrayUnion(groupId) });
        var routing = snaps[1] && snaps[1].exists ? (snaps[1].data() || {}) : {};
        var recipients = [routing.ownerUid]
          .concat(routing.cohostUids || [])
          .filter(function (u, i, a) {
            return u && u !== uid && a.indexOf(u) === i;
          }).slice(0, 21);
        recipients.forEach(function (targetUid) {
          batch.set(db.collection('notifications').doc(targetUid)
            .collection('items')
            .doc('joinreq_' + groupId + '_' + uid + '_' + cycle), {
            title: 'Join request waiting',
            body: (String(prof.name || 'An operator').slice(0, 60) +
              ' asked to join your room. Open the room to approve or decline.').slice(0, 200),
            href: roomHref(groupId), kind: 'join-request',
            groupId: groupId, requesterUid: uid, cycle: cycle,
            read: false, createdAt: ts()
          });
        });
        return batch.commit().then(function () {
          return { ok: true, reason: 'requested', status: 'pending',
            cycle: cycle, bellSent: recipients.length };
        }).catch(function (err) {
          return { ok: false, reason: 'write-failed', error: err };
        });
      }).catch(function (err) {
        return { ok: false, reason: 'write-failed', error: err };
      });
    }
    function withdrawJoinRequest(uid, groupId) {
      if (!uid || !groupId) return Promise.resolve({ ok: false, reason: 'bad-args' });
      var batch = db.batch();
      batch.update(joinRequestRef(groupId, uid), {
        status: 'withdrawn', withdrawnAt: ts(), updatedAt: ts()
      });
      batch.update(db.collection('users').doc(uid),
        { joinRequestGroupIds: fv().arrayRemove(groupId) });
      return batch.commit().then(function () {
        return { ok: true, reason: 'withdrawn' };
      }).catch(function (err) {
        return { ok: false, reason: 'write-failed', error: err };
      });
    }
    function listPendingJoinRequests(groupId) {
      if (!groupId) return Promise.resolve([]);
      return db.collection('groups').doc(groupId)
        .collection('joinRequests').where('status', '==', 'pending')
        .limit(50).get().then(function (snap) {
          var rows = [];
          snap.forEach(function (doc) {
            var d = doc.data() || {}; d.uid = doc.id; rows.push(d);
          });
          rows.sort(function (a, b) {
            return tsMillis(a.requestedAt) - tsMillis(b.requestedAt);
          });
          return rows;
        }).catch(function () { return []; });
    }
    // Host/co-host visit keeps the bell routing current (uids
    // only). Best-effort: the pending wall is the record, the bell
    // is the tap on the shoulder.
    function syncJoinRouting(actorUid, groupId, group, memberRows) {
      if (!actorUid || !groupId || !group || !group.ownerUid) {
        return Promise.resolve(false);
      }
      var actorRow = (memberRows || []).filter(function (m) {
        return m.uid === actorUid;
      })[0];
      var isHost = group.ownerUid === actorUid;
      if (!isHost && !(actorRow && isCohostRole(actorRow.role))) {
        return Promise.resolve(false);
      }
      var cohosts = (memberRows || []).filter(function (m) {
        return isCohostRole(m.role);
      }).map(function (m) { return m.uid; }).slice(0, 20);
      return db.collection('joinRequestRouting').doc(groupId).set({
        groupId: groupId, ownerUid: group.ownerUid,
        cohostUids: cohosts, updatedAt: ts()
      }).then(function () { return true; })
        .catch(function () { return false; });
    }
    // Host/co-host decision. Approve claims the real thing in one
    // transaction — partner seat + counters + user link + room
    // member, instructor enrollment + link + member, club member
    // + count — or waitlists when the partner pool is full.
    // Decline writes status + cooldown only: no bell, no room
    // name stamped, silence is the answer.
    function decideJoinRequest(actorUid, groupId, requesterUid, decision) {
      if (!actorUid || !groupId || !requesterUid ||
          (decision !== 'approve' && decision !== 'decline')) {
        return Promise.resolve({ ok: false, reason: 'bad-args' });
      }
      var gRef = db.collection('groups').doc(groupId);
      var reqRef = joinRequestRef(groupId, requesterUid);
      return db.runTransaction(async function (tx) {
        var gSnap = await tx.get(gRef);
        if (!gSnap.exists) return { ok: false, reason: 'no-group' };
        var g = gSnap.data() || {};
        var actorSnap = await tx.get(gRef.collection('members').doc(actorUid));
        var actorRole = g.ownerUid === actorUid ? 'owner'
          : (actorSnap.exists ? (actorSnap.data() || {}).role : null);
        if (!isHostRole(actorRole) && !isCohostRole(actorRole)) {
          return { ok: false, reason: 'not-host' };
        }
        var reqSnap = await tx.get(reqRef);
        if (!reqSnap.exists) return { ok: false, reason: 'no-request' };
        var req = reqSnap.data() || {};
        if (req.status !== 'pending') {
          return { ok: false, reason: 'already-decided', status: req.status };
        }
        if ((g.removedMemberUids || []).indexOf(requesterUid) > -1) {
          return { ok: false, reason: 'removed' };
        }
        if (decision === 'decline') {
          var until = Date.now() + JOIN_COOLDOWN_DAYS * 86400000;
          var untilTs = firebase.firestore.Timestamp &&
            firebase.firestore.Timestamp.fromMillis
            ? firebase.firestore.Timestamp.fromMillis(until) : until;
          tx.update(reqRef, {
            status: 'declined', decidedBy: actorUid,
            decidedAt: ts(), updatedAt: ts(), cooldownUntil: untilTs
          });
          return { ok: true, reason: 'declined', status: 'declined',
            cooldownUntilMs: until };
        }
        var groupName = g.name || 'your group';
        function bell(status, body) {
          tx.set(db.collection('notifications').doc(requesterUid)
            .collection('items')
            .doc('joinreq_' + groupId + '_' + (req.cycle || 1) + '_' + status), {
            title: status === 'approved'
              ? 'You are in' : 'You are on the waitlist',
            body: body.slice(0, 200), href: roomHref(groupId),
            kind: 'join-request-decision', groupId: groupId,
            cycle: req.cycle || 1, read: false, createdAt: ts()
          });
        }
        function addRoomMember() {
          tx.set(gRef.collection('members').doc(requesterUid),
            { role: 'member', uid: requesterUid, joinedAt: ts() });
        }
        if (g.partnerId) {
          var pRef = db.collection('partners').doc(g.partnerId);
          var pSnap = await tx.get(pRef);
          if (!pSnap.exists) return { ok: false, reason: 'no-partner' };
          var p = pSnap.data() || {};
          if (p.joinEnabled === false || p.status === 'frozen' ||
              p.status === 'suspended' || p.status === 'closed') {
            return { ok: false, reason: 'closed' };
          }
          var seatSnap = await tx.get(pRef.collection('members').doc(requesterUid));
          var pool = (p.seatPool === null || p.seatPool === undefined)
            ? null : p.seatPool + (p.seatsAddon || 0);
          if (!seatSnap.exists && pool !== null &&
              (p.seatsUsed || 0) >= pool) {
            tx.set(pRef.collection('waitlist').doc(requesterUid),
              { uid: requesterUid, joinedAt: ts() }, { merge: true });
            tx.update(reqRef, {
              status: 'waitlisted', decidedBy: actorUid,
              decidedAt: ts(), updatedAt: ts(), groupName: groupName,
              partnerId: g.partnerId, joinCode: p.joinCode || null
            });
            bell('waitlisted', 'The host approved you for ' + groupName +
              '. Every seat is taken right now — yours claims itself ' +
              'from your dashboard when one opens.');
            return { ok: true, reason: 'waitlisted', status: 'waitlisted' };
          }
          if (!seatSnap.exists) {
            tx.set(pRef.collection('members').doc(requesterUid), {
              uid: requesterUid, claimedAt: ts(), via: 'join_request',
              status: 'active', lastActiveAt: ts()
            });
            tx.update(pRef, {
              seatsUsed: (p.seatsUsed || 0) + 1, updatedAt: ts()
            });
            if (p.joinCode) {
              var cRef = db.collection('partnerJoinCodes').doc(p.joinCode);
              var cSnap = await tx.get(cRef);
              if (cSnap.exists) {
                tx.update(cRef, {
                  seatsUsed: ((cSnap.data() || {}).seatsUsed || 0) + 1
                });
              }
            }
          }
          tx.update(db.collection('users').doc(requesterUid), {
            partnerId: g.partnerId, partnerRole: 'member',
            partnerJoinedAt: ts(), updatedAt: ts()
          });
          addRoomMember();
          tx.update(reqRef, {
            status: 'approved', decidedBy: actorUid,
            decidedAt: ts(), updatedAt: ts(), groupName: groupName,
            partnerId: g.partnerId
          });
          bell('approved', 'The host let you into ' + groupName +
            '. Your seat is claimed and the room is open.');
          return { ok: true, reason: 'approved', status: 'approved' };
        }
        if (g.type === 'cohort') {
          var instructorUid = g.ownerUid;
          tx.set(db.collection('instructorLinks')
            .doc(instructorUid + '_' + requesterUid), {
            instructorUid: instructorUid, studentUid: requesterUid,
            enrolledAt: ts(), via: 'join_request', status: 'active',
            classId: /_2$/.test(groupId) ? 'second' : 'main'
          }, { merge: true });
          tx.update(db.collection('users').doc(requesterUid), {
            instructorId: instructorUid, instructorEnrolledAt: ts(),
            updatedAt: ts()
          });
          addRoomMember();
          tx.update(reqRef, {
            status: 'approved', decidedBy: actorUid,
            decidedAt: ts(), updatedAt: ts(), groupName: groupName
          });
          bell('approved', 'The host let you into ' + groupName +
            '. The room is open.');
          return { ok: true, reason: 'approved', status: 'approved' };
        }
        addRoomMember();
        tx.update(gRef, { memberCount: fv().increment(1) });
        tx.update(reqRef, {
          status: 'approved', decidedBy: actorUid,
          decidedAt: ts(), updatedAt: ts(), groupName: groupName
        });
        bell('approved', 'The host let you into ' + groupName +
          '. The room is open.');
        return { ok: true, reason: 'approved', status: 'approved' };
      }).catch(function (err) {
        return { ok: false, reason: 'write-failed', error: err };
      });
    }
    // Waitlisted approval promotes on the requester's next visit:
    // the real claim transaction runs with the code the host
    // stamped on the waitlisted request. Claimed -> the request
    // flips approved and the room opens; still full -> waiting.
    function promoteWaitlistedRequest(uid, groupId, claimSeat) {
      return getJoinRequest(uid, groupId).then(function (req) {
        if (!req || req.status !== 'waitlisted') {
          return { state: 'none' };
        }
        if (!claimSeat || !req.joinCode) return { state: 'waiting' };
        return claimSeat(req.joinCode, { uid: uid }).then(function (r) {
          if (!r || (!r.ok && r.reason !== 'already-member')) {
            return { state: 'waiting' };
          }
          var jobs = [
            joinRequestRef(groupId, uid).update({
              status: 'approved', decidedAt: ts(), updatedAt: ts()
            }).catch(function () {}),
            rememberGroup(uid, groupId)
          ];
          if (req.partnerId) {
            jobs.push(db.collection('partners').doc(req.partnerId)
              .collection('waitlist').doc(uid).delete()
              .catch(function () {}));
          }
          return Promise.all(jobs).then(function () {
            return { state: 'promoted', href: roomHref(groupId),
              groupName: req.groupName || '' };
          });
        }).catch(function () { return { state: 'waiting' }; });
      });
    }

    return { resolveRooms: resolveRooms,
      ensurePartnerMembership: ensurePartnerMembership,
      ensureForGroup: ensureForGroup,
      markSeen: markSeen, rememberGroup: rememberGroup,
      forgetGroup: forgetGroup, unreadForRoom: unreadForRoom,
      unreadForRooms: unreadForRooms, stampWaitlist: stampWaitlist,
      checkWaitlist: checkWaitlist, leaveClub: leaveClub,
      setMemberRole: setMemberRole, isHostRole: isHostRole,
      isCohostRole: isCohostRole, roleLabel: roleLabel,
      quietState: quietState, stampHostActive: stampHostActive,
      transferHost: transferHost, removeMember: removeMember,
      allowBack: allowBack, notifyPinned: notifyPinned,
      maybeQuietNudge: maybeQuietNudge,
      JOIN_COOLDOWN_DAYS: JOIN_COOLDOWN_DAYS,
      joinRequestState: joinRequestState,
      getJoinRequest: getJoinRequest,
      listMyJoinRequests: listMyJoinRequests,
      requestToJoin: requestToJoin,
      withdrawJoinRequest: withdrawJoinRequest,
      listPendingJoinRequests: listPendingJoinRequests,
      syncJoinRouting: syncJoinRouting,
      decideJoinRequest: decideJoinRequest,
      promoteWaitlistedRequest: promoteWaitlistedRequest };
  }

  var api = { createGroupRoom: createGroupRoom, roomHref: roomHref,
    cohortGroupId: cohortGroupId, badgeText: badgeText,
    roleLabel: function (role) {
      if (role === 'owner') return 'HOST';
      if (role === 'mod' || role === 'cohost') return 'CO-HOST';
      return '';
    } };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.CDGroupRoom = api;
})(typeof window !== 'undefined' ? window : globalThis);
