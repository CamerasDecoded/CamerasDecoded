// instructor-links.js — Instructor invite-link system.
//
// Mirrors scripts/partner-seats.js (partner join links) for instructors:
// one invite link per instructor (join.html?ref=INS-XXXXXX), students
// enroll themselves through the link, and the enrollment is one
// transaction — link doc + student user link, atomic. No seat pool:
// instructors are open to all, any lane, any town.
//
// Records:
//   instructorInviteCodes/{INS-XXXXXX} — public lookup (code ->
//     instructorUid, inviteEnabled, display name). Read signed-out
//     by join.html, like partnerJoinCodes.
//   instructorLinks/{iid}_{sid} — enrollment record of truth
//     (instructorUid, studentUid, enrolledAt, via, status).
//   users/{iid} (instructor) — inviteCode + inviteEnabled.
//   users/{sid} (student) — instructorId (= instructor's uid, the key
//     instructor-dashboard.html already queries) + instructorEnrolledAt.
//   groups/cohort_{iid} — the class room (COHORT ROOMS 2026-12-10):
//     one deterministic group doc of type 'cohort' per instructor,
//     created by the instructor themself from the dashboard
//     (ensureCohortGroup — a student-run enroll transaction can never
//     create an instructor-owned group, the group create rule requires
//     ownerUid == auth.uid). No users-doc write is needed for the room:
//     the id is deterministic, so every side derives it from the
//     instructor uid. Enrollment auto-joins the student
//     (groups/{gid}/members/{sid}) in the same transaction;
//     release removes the member doc; verify heals a missing one.
//
// Loaded site-wide by master-loader.js (stash pickup after signup +
// stale-link heal) and directly by join.html / instructor-dashboard /
// settings.html. Exposes window.CDInstructor. Also loadable in Node
// for the claim-flow harness (createInstructorLinks with injected
// db/firebase).
(function (global) {
  'use strict';

  var STASH_KEY = 'signup_instructor';
  var INVITE_URL_BASE = 'https://camerasdecoded.com/join.html?ref=';

  function genCode() {
    return 'INS-' + Math.random().toString(36).substring(2, 8).toUpperCase();
  }
  function inviteUrl(code) {
    return INVITE_URL_BASE + code;
  }
  function normalizeCode(code) {
    return (code || '').trim().toUpperCase();
  }
  function isInviteCode(code) {
    return /^INS-[A-Z0-9]{6}$/.test(normalizeCode(code));
  }

  function createInstructorLinks(deps) {
    var db = deps.db;
    var firebase = deps.firebase;
    var storage = deps.storage || null; // localStorage-like, optional
    var session = deps.session || null; // sessionStorage-like, optional

    function ts() { return firebase.firestore.FieldValue.serverTimestamp(); }
    function stashGet() { try { return storage ? storage.getItem(STASH_KEY) : null; } catch (e) { return null; } }
    function stashSet(code) { try { if (storage) storage.setItem(STASH_KEY, code); } catch (e) {} }
    function stashClear() { try { if (storage) storage.removeItem(STASH_KEY); } catch (e) {} }

    function linkId(instructorUid, studentUid) {
      return instructorUid + '_' + studentUid;
    }

    // COHORT ROOMS 2026-12-10 — the class room id. Deterministic:
    // one room per instructor, derived from the instructor uid, so no
    // users-doc write (and no rules allowlist change) is ever needed
    // to find it. The group create rule only allows a cohort group
    // under exactly this id, created by the instructor themself.
    function cohortGroupId(instructorUid) {
      return 'cohort_' + instructorUid;
    }

    function classEndMs(value) {
      if (!value) return null;
      if (typeof value.toMillis === 'function') { try { return value.toMillis(); } catch (e) { return null; } }
      if (typeof value.seconds === 'number') return value.seconds * 1000;
      if (typeof value === 'number') return value;
      var ms = Date.parse(value);
      return isNaN(ms) ? null : ms;
    }

    // Resolve an invite code to its public subset (no auth required —
    // the instructorInviteCodes doc carries only the instructor's
    // public identity + whether invites are open).
    function resolveInviteCode(code) {
      code = normalizeCode(code);
      if (!code) return Promise.resolve(null);
      return db.collection('instructorInviteCodes').doc(code).get().then(function (snap) {
        if (!snap.exists) return null;
        var d = snap.data() || {};
        d.code = code;
        return d;
      });
    }

    // The enrollment. Runs as one Firestore transaction: link doc +
    // the student user link. Idempotent: an existing link doc is a
    // no-op success. Returns { ok, reason, instructorUid, instructor }
    // — reasons: 'enrolled', 'already-enrolled', 'closed',
    // 'bad-code', 'no-instructor', 'other-instructor', 'error'.
    function enrollStudent(code, user) {
      code = normalizeCode(code);
      if (!code || !user || !user.uid) return Promise.resolve({ ok: false, reason: 'bad-code' });
      var uid = user.uid;
      return resolveInviteCode(code).then(function (pub) {
        if (!pub || !pub.instructorUid) { stashClear(); return { ok: false, reason: 'bad-code' }; }
        var iid = pub.instructorUid;
        var lRef = db.collection('instructorLinks').doc(linkId(iid, uid));
        var uRef = db.collection('users').doc(uid);
        var iRef = db.collection('users').doc(iid);
        var cRef = db.collection('instructorInviteCodes').doc(code);
        // COHORT ROOMS 2026-12-10: the room is read first so the
        // enrollment can auto-join the student in the same write.
        // The room may not exist yet (instructor never opened the
        // dashboard) — enrollment must still succeed, and the member
        // write is skipped and healed later (verifyEnrollmentForUser).
        var gRef = db.collection('groups').doc(cohortGroupId(iid));
        var mRef = gRef.collection('members').doc(uid);
        return db.runTransaction(function (tx) {
          return Promise.all([tx.get(lRef), tx.get(uRef), tx.get(iRef), tx.get(cRef), tx.get(gRef), tx.get(mRef)]).then(function (snaps) {
            var lSnap = snaps[0], uSnap = snaps[1], iSnap = snaps[2], cSnap = snaps[3];
            var gSnap = snaps[4], mSnap = snaps[5];
            if (!iSnap.exists) return { ok: false, reason: 'no-instructor', instructorUid: iid };
            var instructor = iSnap.data() || {};
            var c = cSnap.exists ? (cSnap.data() || {}) : {};
            if (lSnap.exists) {
              // Idempotent re-enroll: heal the student link if it drifted.
              var u0 = uSnap.exists ? (uSnap.data() || {}) : {};
              if (u0.instructorId !== iid) {
                tx.update(uRef, { instructorId: iid, instructorEnrolledAt: ts(), updatedAt: ts() });
              }
              // Heal a missing room membership on re-enroll too.
              if (gSnap.exists && !mSnap.exists) {
                tx.set(mRef, { role: 'member', joinedAt: ts() });
              }
              return { ok: true, reason: 'already-enrolled', instructorUid: iid, instructor: instructor };
            }
            // Paused invites take no new enrollments. Existing students
            // already returned above, so their link keeps resolving
            // while invites are paused.
            if (c.inviteEnabled === false || instructor.inviteEnabled === false) {
              return { ok: false, reason: 'closed', instructorUid: iid, instructor: instructor };
            }
            var u = uSnap.exists ? (uSnap.data() || {}) : {};
            // One class at a time for now (mirrors the partner
            // one-seat-per-user rule): a live link with another
            // instructor blocks a second enrollment; a stale user
            // link (no link doc there) does not.
            if (u.instructorId && u.instructorId !== iid) {
              return tx.get(db.collection('instructorLinks').doc(linkId(u.instructorId, uid)))
                .then(function (otherSnap) {
                  if (otherSnap.exists) return { ok: false, reason: 'other-instructor', instructorUid: iid, instructor: instructor };
                  return doEnroll(tx, instructor);
                });
            }
            return doEnroll(tx, instructor);

            function doEnroll(tx, instructor) {
              tx.set(lRef, { instructorUid: iid, studentUid: uid,
                enrolledAt: ts(), via: 'invite_link', status: 'active' });
              tx.update(uRef, { instructorId: iid, instructorEnrolledAt: ts(), updatedAt: ts() });
              // Auto-join the class room — only when the room exists.
              // The member create rule allows this write because the
              // link doc lands in the same transaction (the rule checks
              // the live instructorLinks doc). No room yet: skip, and
              // verifyEnrollmentForUser heals the membership once the
              // instructor's dashboard has created the room.
              if (gSnap.exists) {
                tx.set(mRef, { role: 'member', joinedAt: ts() });
              }
              return { ok: true, reason: 'enrolled', instructorUid: iid, instructor: instructor };
            }
          });
        }).then(function (result) {
          if (result.reason === 'enrolled' || result.reason === 'already-enrolled' ||
              result.reason === 'closed' || result.reason === 'other-instructor' ||
              result.reason === 'no-instructor') {
            stashClear();
          }
          return result;
        });
      }).catch(function (err) {
        // Rules not pasted yet, offline, contention — never block the
        // account. Keep the stash for a later retry (session-guarded
        // by the bootstrap so it cannot loop).
        return { ok: false, reason: 'error', error: err };
      });
    }

    // Release an enrollment: delete the link doc. When the actor IS
    // the student (self-leave from Settings), their user link clears
    // in the same transaction. When the instructor removes someone,
    // the removed student's link self-heals on their next load
    // (verifyEnrollmentForUser in the bootstrap).
    // COHORT ROOMS 2026-12-10: leaving also removes the room
    // membership — same transaction, both directions (student
    // self-leave and instructor remove; the members delete rule
    // allows self or owner/mod). The closer's bulk release does the
    // same member delete server-side.
    function releaseEnrollment(instructorUid, studentUid, actorUid) {
      if (!instructorUid || !studentUid) return Promise.resolve({ ok: false, reason: 'bad-args' });
      var lRef = db.collection('instructorLinks').doc(linkId(instructorUid, studentUid));
      var uRef = db.collection('users').doc(studentUid);
      var mRef = db.collection('groups').doc(cohortGroupId(instructorUid)).collection('members').doc(studentUid);
      return db.runTransaction(function (tx) {
        return Promise.all([tx.get(lRef), tx.get(uRef), tx.get(mRef)]).then(function (snaps) {
          var lSnap = snaps[0], uSnap = snaps[1], mSnap = snaps[2];
          if (!lSnap.exists) {
            // No link doc: heal a stale user link if one is set.
            var u = uSnap.exists ? (uSnap.data() || {}) : {};
            if (u.instructorId === instructorUid) {
              tx.update(uRef, { instructorId: null, instructorEnrolledAt: null, updatedAt: ts() });
            }
            if (mSnap.exists) tx.delete(mRef);
            return { ok: true, reason: 'already-released' };
          }
          tx.delete(lRef);
          if (mSnap.exists) tx.delete(mRef);
          if (actorUid && actorUid === studentUid) {
            tx.update(uRef, { instructorId: null, instructorEnrolledAt: null, updatedAt: ts() });
          }
          return { ok: true, reason: 'released' };
        });
      }).catch(function (err) { return { ok: false, reason: 'error', error: err }; });
    }

    // Mint the instructor's invite code (first dashboard visit, or
    // whenever the instructor has none). Idempotent: an existing code
    // on the instructor doc is returned untouched.
    function mintInviteCode(instructorUid) {
      if (!instructorUid) return Promise.resolve(null);
      var iRef = db.collection('users').doc(instructorUid);
      return iRef.get().then(function (snap) {
        if (!snap.exists) return null;
        var d = snap.data() || {};
        if (d.inviteCode && isInviteCode(d.inviteCode)) return d.inviteCode;
        if (d.role !== 'Instructor') return null;
        var code = genCode();
        var batch = db.batch();
        batch.set(db.collection('instructorInviteCodes').doc(code), {
          instructorUid: instructorUid,
          instructorId: d.instructorId || null,
          displayName: d.displayName || d.username || '',
          inviteEnabled: true,
          createdAt: ts()
        });
        batch.update(iRef, { inviteCode: code, inviteEnabled: true, updatedAt: ts() });
        return batch.commit().then(function () { return code; });
      }).catch(function () { return null; });
    }

    // Ensure the instructor's class room exists (COHORT ROOMS
    // 2026-12-10). Called on instructor dashboard load, mirroring
    // mintInviteCode: one groups/{cohort_<iid>} doc of type 'cohort',
    // owned by the instructor, plus the instructor's own member doc
    // (role 'owner' — the instructor must be a member to post in the
    // room). Idempotent: an existing room is returned untouched, and a
    // second caller racing the first writes the same fields.
    // A later class reopens an archived room: when the instructor's
    // users doc carries a FUTURE classEndsAt, an archived room is
    // un-archived (archive flags cleared) so the new class can use
    // it. A past or missing end date never reopens a room.
    function ensureCohortGroup(instructorUid) {
      if (!instructorUid) return Promise.resolve(null);
      var gid = cohortGroupId(instructorUid);
      var gRef = db.collection('groups').doc(gid);
      var iRef = db.collection('users').doc(instructorUid);
      return Promise.all([iRef.get(), gRef.get()]).then(function (snaps) {
        var iSnap = snaps[0], gSnap = snaps[1];
        if (!iSnap.exists) return null;
        var d = iSnap.data() || {};
        if (d.role !== 'Instructor') return null;
        var name = d.displayName || d.username || 'Instructor';
        if (!gSnap.exists) {
          var batch = db.batch();
          batch.set(gRef, {
            name: name + "'s Class",
            description: 'Private class room for ' + name + "'s students.",
            type: 'cohort', ownerUid: instructorUid, ownerName: name,
            memberCount: 1, visibility: 'private',
            createdAt: ts()
          });
          batch.set(gRef.collection('members').doc(instructorUid), {
            role: 'owner', joinedAt: ts()
          });
          return batch.commit().then(function () { return gid; }).catch(function () { return null; });
        }
        var g = gSnap.data() || {};
        if (g.archived) {
          var endMs = classEndMs(d.classEndsAt);
          if (endMs != null && endMs > Date.now()) {
            return gRef.update({ archived: false, archivedAt: null, classEndedAt: null })
              .then(function () { return gid; }).catch(function () { return gid; });
          }
        }
        return gid;
      }).catch(function () { return null; });
    }

    // Rotate: mint a fresh code, delete the old public doc, point the
    // instructor doc at the new one. The old link stops working
    // immediately — same as the partner rotate.
    function rotateInviteCode(instructorUid, oldCode) {
      if (!instructorUid) return Promise.resolve(null);
      var iRef = db.collection('users').doc(instructorUid);
      return iRef.get().then(function (snap) {
        if (!snap.exists) return null;
        var d = snap.data() || {};
        if (d.role !== 'Instructor') return null;
        var code = genCode();
        var batch = db.batch();
        batch.set(db.collection('instructorInviteCodes').doc(code), {
          instructorUid: instructorUid,
          instructorId: d.instructorId || null,
          displayName: d.displayName || d.username || '',
          inviteEnabled: d.inviteEnabled !== false,
          createdAt: ts()
        });
        if (oldCode) batch.delete(db.collection('instructorInviteCodes').doc(normalizeCode(oldCode)));
        batch.update(iRef, { inviteCode: code, updatedAt: ts() });
        return batch.commit().then(function () { return code; });
      }).catch(function () { return null; });
    }

    // Pause / resume invites: flips inviteEnabled on the instructor
    // doc and the public code doc together.
    function setInviteEnabled(instructorUid, code, next) {
      if (!instructorUid || !code) return Promise.resolve(false);
      var batch = db.batch();
      batch.update(db.collection('users').doc(instructorUid),
        { inviteEnabled: !!next, updatedAt: ts() });
      batch.update(db.collection('instructorInviteCodes').doc(normalizeCode(code)),
        { inviteEnabled: !!next });
      return batch.commit().then(function () { return true; })
        .catch(function () { return false; });
    }

    // Verify the student's enrollment once per session; a stale
    // instructorId (instructor removed them, or the link doc is gone)
    // self-heals: link cleared. Mirrors loadBrandingForUser's
    // membership verify in partner-seats.js.
    function verifyEnrollmentForUser(user) {
      if (!user || !user.uid) return Promise.resolve(null);
      var uid = user.uid;
      return db.collection('users').doc(uid).get().then(function (uSnap) {
        if (!uSnap.exists) return null;
        var u = uSnap.data() || {};
        if (!u.instructorId) return null;
        var iid = u.instructorId;
        var verifiedKey = 'cd_instructor_verified_' + uid;
        var alreadyVerified = false;
        try { alreadyVerified = session && session.getItem(verifiedKey) === iid; } catch (e) {}
        if (alreadyVerified) return iid;
        return db.collection('instructorLinks').doc(linkId(iid, uid)).get()
          .then(function (lSnap) {
            if (lSnap.exists) {
              try { if (session) session.setItem(verifiedKey, iid); } catch (e) {}
              // COHORT ROOMS 2026-12-10: heal a missing room
              // membership (enrolled before the room existed, or the
              // member doc was lost). Best-effort, never blocks: a
              // missing room or a failed write keeps the enrollment.
              var gRef = db.collection('groups').doc(cohortGroupId(iid));
              return gRef.get().then(function (gSnap) {
                if (!gSnap.exists) return iid;
                var mRef = gRef.collection('members').doc(uid);
                return mRef.get().then(function (mSnap) {
                  if (mSnap.exists) return iid;
                  return mRef.set({ role: 'member', joinedAt: ts() })
                    .catch(function () {}).then(function () { return iid; });
                });
              }).catch(function () { return iid; });
            }
            return db.collection('users').doc(uid).update({
              instructorId: null, instructorEnrolledAt: null, updatedAt: ts()
            }).catch(function () {}).then(function () { return null; });
          })
          .catch(function () { return iid; }); // offline/rules: keep the link, retry later
      }).catch(function () { return null; });
    }

    return {
      STASH_KEY: STASH_KEY,
      genCode: genCode, inviteUrl: inviteUrl,
      normalizeCode: normalizeCode, isInviteCode: isInviteCode,
      cohortGroupId: cohortGroupId, ensureCohortGroup: ensureCohortGroup,
      stashGet: stashGet, stashSet: stashSet, stashClear: stashClear,
      resolveInviteCode: resolveInviteCode,
      enrollStudent: enrollStudent, releaseEnrollment: releaseEnrollment,
      mintInviteCode: mintInviteCode, rotateInviteCode: rotateInviteCode,
      setInviteEnabled: setInviteEnabled,
      verifyEnrollmentForUser: verifyEnrollmentForUser
    };
  }

  var api = { createInstructorLinks: createInstructorLinks,
    STASH_KEY: STASH_KEY, genCode: genCode, inviteUrl: inviteUrl,
    normalizeCode: normalizeCode, isInviteCode: isInviteCode };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;

  // ---- Browser bootstrap (skipped in Node) ----
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  function boot() {
    if (typeof firebase === 'undefined' || !firebase.apps || !firebase.apps.length) return;
    var db = window.db || firebase.firestore();
    var auth = window.auth || firebase.auth();
    if (!db || !auth) return;
    var links = createInstructorLinks({
      db: db, firebase: firebase,
      storage: window.localStorage, session: window.sessionStorage
    });
    window.CDInstructor = links;

    var enrollAttempted = false;
    auth.onAuthStateChanged(function (user) {
      if (!user) return;
      // Post-signup pickup: a stashed invite code enrolls its student
      // on whatever page the new account lands on. One attempt per
      // page load; failures keep the stash for the next load.
      var code = links.stashGet();
      if (code && !enrollAttempted) {
        enrollAttempted = true;
        links.enrollStudent(code, user).then(function () {
          links.verifyEnrollmentForUser(user);
        }).catch(function () {});
      } else {
        links.verifyEnrollmentForUser(user);
      }
    });
  }

  // Firebase may load after this script (loader order): poll briefly,
  // same shape as user-state.js's waitForFirebase.
  var tries = 0;
  var iv = setInterval(function () {
    tries++;
    if (typeof firebase !== 'undefined' && firebase.apps && firebase.apps.length) {
      clearInterval(iv); boot();
    } else if (tries > 50) {
      clearInterval(iv);
    }
  }, 100);
})(typeof window !== 'undefined' ? window : globalThis);
