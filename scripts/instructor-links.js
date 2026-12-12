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
//     instructorUid, inviteEnabled, display name, classId — absent
//     means 'main'). Read signed-out by join.html, like
//     partnerJoinCodes.
//   instructorLinks/{iid}_{sid} — enrollment record of truth
//     (instructorUid, studentUid, enrolledAt, via, status, classId —
//     absent means 'main'). ONE class per student per instructor:
//     enrolling in the other class while enrolled returns
//     'other-class' (leave first to switch).
//   instructorClasses/{iid}_{classId} — one doc per class, classIds
//     'main' and 'second' (2-CLASS MODEL 2026-12-10):
//     (instructorUid, classId, name, inviteCode, inviteEnabled,
//     endsAt Timestamp|null, roomId, createdAt, updatedAt). 'main' is
//     the existing class (same INS- code, same room, same end date —
//     no migration); 'second' is a new INS- code, room
//     cohort_<iid>_2, own endsAt. Every doc without a classId
//     behaves as 'main'.
//   users/{iid} (instructor) — inviteCode + inviteEnabled (main
//     class) + classEndsAt (main-class end, kept in sync with the
//     main class doc so the legacy closer pass still closes it) +
//     className / classDescription / welcomeMessage (main-class
//     words, the authority A1's public mirror syncs from).
//   users/{sid} (student) — instructorId (= instructor's uid, the key
//     instructor-dashboard.html already queries) + instructorEnrolledAt.
//   groups/cohort_{iid} — the main class room; groups/cohort_{iid}_2
//     — the second class room (COHORT ROOMS 2026-12-10):
//     one deterministic group doc of type 'cohort' per class,
//     created by the instructor themself from the dashboard
//     (ensureCohortGroup — a student-run enroll transaction can never
//     create an instructor-owned group, the group create rule requires
//     ownerUid == auth.uid). No users-doc write is needed for the room:
//     the id is deterministic, so every side derives it from the
//     instructor uid + class. Enrollment auto-joins the student
//     (groups/{gid}/members/{sid}) in the same transaction;
//     release removes the member doc from the RIGHT room;
//     verify heals a missing one.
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

    // 2-CLASS MODEL 2026-12-10. Class ids are exactly 'main' and
    // 'second'; anything absent or unknown is 'main' — every doc
    // written before classes existed behaves as the main class, so
    // the single-class path keeps working untouched.
    var CLASS_IDS = ['main', 'second'];
    function classIdOf(value) {
      return value === 'second' ? 'second' : 'main';
    }
    function classDocId(instructorUid, classId) {
      return instructorUid + '_' + classIdOf(classId);
    }

    // COHORT ROOMS 2026-12-10 — the class room id. Deterministic:
    // one room per class, derived from the instructor uid + class, so
    // no users-doc write (and no rules allowlist change) is ever
    // needed to find it. The group create rule only allows a cohort
    // group under exactly these ids, created by the instructor
    // themself. 'main' keeps the original id (no migration).
    function cohortGroupId(instructorUid, classId) {
      return classIdOf(classId) === 'second'
        ? 'cohort_' + instructorUid + '_2'
        : 'cohort_' + instructorUid;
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
    // public identity + whether invites are open). The returned doc
    // always carries classId ('main' when the code doc predates
    // classes) — the enroll transaction joins that class's room.
    function resolveInviteCode(code) {
      code = normalizeCode(code);
      if (!code) return Promise.resolve(null);
      return db.collection('instructorInviteCodes').doc(code).get().then(function (snap) {
        if (!snap.exists) return null;
        var d = snap.data() || {};
        d.code = code;
        d.classId = classIdOf(d.classId);
        return d;
      });
    }

    // The enrollment. Runs as one Firestore transaction: link doc +
    // the student user link. Idempotent: an existing link doc is a
    // no-op success. Returns { ok, reason, instructorUid, instructor,
    // classId } — reasons: 'enrolled', 'already-enrolled', 'closed',
    // 'bad-code', 'no-instructor', 'other-instructor', 'other-class',
    // 'error'. 'other-class': the student is already enrolled in this
    // instructor's OTHER class — they leave that class first to
    // switch (mirrors the other-instructor rule; one class per
    // student per instructor).
    function enrollStudent(code, user) {
      code = normalizeCode(code);
      if (!code || !user || !user.uid) return Promise.resolve({ ok: false, reason: 'bad-code' });
      var uid = user.uid;
      return resolveInviteCode(code).then(function (pub) {
        if (!pub || !pub.instructorUid) { stashClear(); return { ok: false, reason: 'bad-code' }; }
        var iid = pub.instructorUid;
        var classId = classIdOf(pub.classId);
        var lRef = db.collection('instructorLinks').doc(linkId(iid, uid));
        var uRef = db.collection('users').doc(uid);
        var iRef = db.collection('users').doc(iid);
        var cRef = db.collection('instructorInviteCodes').doc(code);
        // COHORT ROOMS 2026-12-10: the room is read first so the
        // enrollment can auto-join the student in the same write.
        // The room may not exist yet (instructor never opened the
        // dashboard) — enrollment must still succeed, and the member
        // write is skipped and healed later (verifyEnrollmentForUser).
        // 2-CLASS: the room is the INVITED class's room.
        var gRef = db.collection('groups').doc(cohortGroupId(iid, classId));
        var mRef = gRef.collection('members').doc(uid);
        return db.runTransaction(function (tx) {
          return Promise.all([tx.get(lRef), tx.get(uRef), tx.get(iRef), tx.get(cRef), tx.get(gRef), tx.get(mRef)]).then(function (snaps) {
            var lSnap = snaps[0], uSnap = snaps[1], iSnap = snaps[2], cSnap = snaps[3];
            var gSnap = snaps[4], mSnap = snaps[5];
            if (!iSnap.exists) return { ok: false, reason: 'no-instructor', instructorUid: iid, classId: classId };
            var instructor = iSnap.data() || {};
            var c = cSnap.exists ? (cSnap.data() || {}) : {};
            if (lSnap.exists) {
              var existing = lSnap.data() || {};
              // One class per student per instructor: a live link in
              // the OTHER class blocks this enrollment — the student
              // leaves that class first, then joins this one.
              if (classIdOf(existing.classId) !== classId) {
                return { ok: false, reason: 'other-class', instructorUid: iid, instructor: instructor, classId: classId };
              }
              // Idempotent re-enroll: heal the student link if it drifted.
              var u0 = uSnap.exists ? (uSnap.data() || {}) : {};
              if (u0.instructorId !== iid) {
                tx.update(uRef, { instructorId: iid, instructorEnrolledAt: ts(), updatedAt: ts() });
              }
              // Heal a missing room membership on re-enroll too.
              if (gSnap.exists && !mSnap.exists) {
                tx.set(mRef, { role: 'member', joinedAt: ts() });
              }
              return { ok: true, reason: 'already-enrolled', instructorUid: iid, instructor: instructor, classId: classId };
            }
            // Paused invites take no new enrollments. Existing students
            // already returned above, so their link keeps resolving
            // while invites are paused. The users-doc flag is the MAIN
            // class's pause — a second-class code checks only its own
            // code doc, so pausing one class never blocks the other.
            if (c.inviteEnabled === false || (classId === 'main' && instructor.inviteEnabled === false)) {
              return { ok: false, reason: 'closed', instructorUid: iid, instructor: instructor, classId: classId };
            }
            var u = uSnap.exists ? (uSnap.data() || {}) : {};
            // One class at a time for now (mirrors the partner
            // one-seat-per-user rule): a live link with another
            // instructor blocks a second enrollment; a stale user
            // link (no link doc there) does not.
            if (u.instructorId && u.instructorId !== iid) {
              return tx.get(db.collection('instructorLinks').doc(linkId(u.instructorId, uid)))
                .then(function (otherSnap) {
                  if (otherSnap.exists) return { ok: false, reason: 'other-instructor', instructorUid: iid, instructor: instructor, classId: classId };
                  return doEnroll(tx, instructor);
                });
            }
            return doEnroll(tx, instructor);

            function doEnroll(tx, instructor) {
              tx.set(lRef, { instructorUid: iid, studentUid: uid,
                enrolledAt: ts(), via: 'invite_link', status: 'active', classId: classId });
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
              return { ok: true, reason: 'enrolled', instructorUid: iid, instructor: instructor, classId: classId };
            }
          });
        }).then(function (result) {
          if (result.reason === 'enrolled' || result.reason === 'already-enrolled' ||
              result.reason === 'closed' || result.reason === 'other-instructor' ||
              result.reason === 'other-class' ||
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
    // 2-CLASS: the member doc is removed from the RIGHT room — the
    // class the link doc names (absent = 'main'). With no link doc
    // left to name the class, both rooms are swept so a stale
    // membership can never survive a release.
    function releaseEnrollment(instructorUid, studentUid, actorUid) {
      if (!instructorUid || !studentUid) return Promise.resolve({ ok: false, reason: 'bad-args' });
      var lRef = db.collection('instructorLinks').doc(linkId(instructorUid, studentUid));
      var uRef = db.collection('users').doc(studentUid);
      var mMain = db.collection('groups').doc(cohortGroupId(instructorUid, 'main')).collection('members').doc(studentUid);
      var mSecond = db.collection('groups').doc(cohortGroupId(instructorUid, 'second')).collection('members').doc(studentUid);
      return db.runTransaction(function (tx) {
        return Promise.all([tx.get(lRef), tx.get(uRef), tx.get(mMain), tx.get(mSecond)]).then(function (snaps) {
          var lSnap = snaps[0], uSnap = snaps[1], mMainSnap = snaps[2], mSecondSnap = snaps[3];
          if (!lSnap.exists) {
            // No link doc: heal a stale user link if one is set.
            var u = uSnap.exists ? (uSnap.data() || {}) : {};
            if (u.instructorId === instructorUid) {
              tx.update(uRef, { instructorId: null, instructorEnrolledAt: null, updatedAt: ts() });
            }
            if (mMainSnap.exists) tx.delete(mMain);
            if (mSecondSnap.exists) tx.delete(mSecond);
            return { ok: true, reason: 'already-released' };
          }
          var classId = classIdOf((lSnap.data() || {}).classId);
          tx.delete(lRef);
          var mRef = classId === 'second' ? mSecond : mMain;
          var mSnap = classId === 'second' ? mSecondSnap : mMainSnap;
          if (mSnap.exists) tx.delete(mRef);
          if (actorUid && actorUid === studentUid) {
            tx.update(uRef, { instructorId: null, instructorEnrolledAt: null, updatedAt: ts() });
          }
          return { ok: true, reason: 'released', classId: classId };
        });
      }).catch(function (err) { return { ok: false, reason: 'error', error: err }; });
    }

    // Mint the instructor's invite code (first dashboard visit, or
    // whenever the instructor has none). Idempotent: an existing code
    // on the instructor doc is returned untouched.
    // 2-CLASS: mintInviteCode(iid, classId). 'main' keeps the original
    // behavior (the code lives on the instructor's users doc); the
    // class doc mirrors it via ensureInstructorClass. 'second' mints
    // a NEW code, writes the code doc with classId 'second', and
    // creates the instructorClasses/{iid}_second doc carrying it.
    function mintInviteCode(instructorUid, classId) {
      if (!instructorUid) return Promise.resolve(null);
      classId = classIdOf(classId);
      if (classId === 'second') return mintSecondInviteCode(instructorUid);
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

    function mintSecondInviteCode(instructorUid) {
      var cRef = db.collection('instructorClasses').doc(classDocId(instructorUid, 'second'));
      var iRef = db.collection('users').doc(instructorUid);
      return Promise.all([cRef.get(), iRef.get()]).then(function (snaps) {
        var cSnap = snaps[0], iSnap = snaps[1];
        if (!iSnap.exists) return null;
        var d = iSnap.data() || {};
        if (d.role !== 'Instructor') return null;
        var existing = cSnap.exists ? (cSnap.data() || {}) : {};
        if (existing.inviteCode && isInviteCode(existing.inviteCode)) return existing.inviteCode;
        var code = genCode();
        var batch = db.batch();
        batch.set(db.collection('instructorInviteCodes').doc(code), {
          instructorUid: instructorUid,
          instructorId: d.instructorId || null,
          displayName: d.displayName || d.username || '',
          inviteEnabled: true,
          classId: 'second',
          createdAt: ts()
        });
        batch.set(cRef, {
          instructorUid: instructorUid, classId: 'second',
          name: 'Second class', inviteCode: code, inviteEnabled: true,
          endsAt: null, roomId: cohortGroupId(instructorUid, 'second'),
          createdAt: ts(), updatedAt: ts()
        }, { merge: true });
        return batch.commit().then(function () { return code; });
      }).catch(function () { return null; });
    }

    // Get-or-create one class doc. 'main' derives from the
    // instructor's users doc (same INS- code, same end date — no
    // migration); 'second' mints its own code via mintInviteCode.
    // Returns the class data (with classId + exists) or null. Never
    // throws: a missing rules paste degrades to null and the caller
    // falls back to the single-class path.
    function ensureInstructorClass(instructorUid, classId) {
      if (!instructorUid) return Promise.resolve(null);
      classId = classIdOf(classId);
      var cRef = db.collection('instructorClasses').doc(classDocId(instructorUid, classId));
      return cRef.get().then(function (snap) {
        if (snap.exists) {
          var d = snap.data() || {};
          d.classId = classId;
          d.exists = true;
          return d;
        }
        if (classId === 'second') {
          return mintSecondInviteCode(instructorUid).then(function (code) {
            if (!code) return null;
            return cRef.get().then(function (s2) {
              var d2 = s2.exists ? (s2.data() || {}) : {};
              d2.classId = 'second';
              d2.exists = s2.exists;
              return d2;
            });
          });
        }
        var iRef = db.collection('users').doc(instructorUid);
        return iRef.get().then(function (iSnap) {
          if (!iSnap.exists) return null;
          var u = iSnap.data() || {};
          if (u.role !== 'Instructor') return null;
          var code = (u.inviteCode && isInviteCode(u.inviteCode)) ? u.inviteCode : null;
          if (!code) {
            return mintInviteCode(instructorUid, 'main').then(function (minted) {
              if (!minted) return null;
              return ensureInstructorClass(instructorUid, 'main');
            });
          }
          var doc = {
            instructorUid: instructorUid, classId: 'main',
            name: 'Main class', inviteCode: code,
            inviteEnabled: u.inviteEnabled !== false,
            endsAt: u.classEndsAt != null ? u.classEndsAt : null,
            roomId: cohortGroupId(instructorUid, 'main'),
            createdAt: ts(), updatedAt: ts()
          };
          return cRef.set(doc).then(function () {
            doc.exists = true;
            return doc;
          });
        });
      }).catch(function () { return null; });
    }

    // Both classes for the dashboard. The main class always has a
    // shape (derived from the users doc when the class doc does not
    // exist yet); the second class is null until it is set up.
    // Never throws.
    function getInstructorClasses(instructorUid) {
      if (!instructorUid) return Promise.resolve({ main: null, second: null });
      var mRef = db.collection('instructorClasses').doc(classDocId(instructorUid, 'main'));
      var sRef = db.collection('instructorClasses').doc(classDocId(instructorUid, 'second'));
      var iRef = db.collection('users').doc(instructorUid);
      return Promise.all([mRef.get(), sRef.get(), iRef.get()]).then(function (snaps) {
        var mSnap = snaps[0], sSnap = snaps[1], iSnap = snaps[2];
        var u = iSnap.exists ? (iSnap.data() || {}) : {};
        var main = null;
        if (mSnap.exists) {
          main = mSnap.data() || {};
          main.classId = 'main';
          main.exists = true;
        } else {
          main = {
            classId: 'main', exists: false,
            name: 'Main class',
            inviteCode: (u.inviteCode && isInviteCode(u.inviteCode)) ? u.inviteCode : null,
            inviteEnabled: u.inviteEnabled !== false,
            endsAt: u.classEndsAt != null ? u.classEndsAt : null,
            roomId: cohortGroupId(instructorUid, 'main')
          };
        }
        var second = null;
        if (sSnap.exists) {
          second = sSnap.data() || {};
          second.classId = 'second';
          second.exists = true;
        }
        return { main: main, second: second };
      }).catch(function () { return { main: null, second: null }; });
    }

    // Set a class's end date. Writes the class doc; for 'main' the
    // legacy users.classEndsAt is kept in sync so the pre-2-class
    // closer pass still closes the class. When the class doc cannot
    // be written (rules unpasted), 'main' still lands the legacy
    // write — the class keeps ending on schedule. Returns true when
    // at least the authoritative write landed.
    function setClassEndsAt(instructorUid, classId, value) {
      if (!instructorUid) return Promise.resolve(false);
      classId = classIdOf(classId);
      var cRef = db.collection('instructorClasses').doc(classDocId(instructorUid, classId));
      return cRef.update({ endsAt: value, updatedAt: ts() }).then(function () {
        if (classId === 'main') {
          return db.collection('users').doc(instructorUid)
            .update({ classEndsAt: value, updatedAt: ts() })
            .then(function () { return true; })
            .catch(function () { return true; });
        }
        return true;
      }).catch(function () {
        if (classId === 'main') {
          return db.collection('users').doc(instructorUid)
            .update({ classEndsAt: value, updatedAt: ts() })
            .then(function () { return true; })
            .catch(function () { return false; });
        }
        return false;
      });
    }

    // Save a class's words (class name, description, welcome
    // message). Primary write: the class ROOM's group doc
    // (groups/{roomId} — name/description already exist there;
    // welcomeMessage is new; the group update rule lets the owner
    // write any field). The class doc's name mirrors the group name
    // (best-effort). For 'main' the words are ALSO written to the
    // instructor's users doc — A1's public mirror syncs its
    // className/classDescription/welcomeMessage from there, so the
    // dashboard's next syncInstructorPublic call picks them up. The
    // mirror holds one class's words (the main class); a second
    // class's words live on its group doc only.
    // Returns { ok, reason }: 'saved' | 'empty-name' | 'too-long' |
    // 'no-room' | 'error'.
    function saveClassWords(instructorUid, classId, words) {
      if (!instructorUid) return Promise.resolve({ ok: false, reason: 'bad-args' });
      classId = classIdOf(classId);
      var name = String((words && words.name) || '').trim();
      var description = String((words && words.description) || '').trim();
      var welcomeMessage = String((words && words.welcomeMessage) || '').trim();
      if (!name) return Promise.resolve({ ok: false, reason: 'empty-name' });
      if (name.length > 80 || description.length > 500 || welcomeMessage.length > 500) {
        return Promise.resolve({ ok: false, reason: 'too-long' });
      }
      var roomId = cohortGroupId(instructorUid, classId);
      var gRef = db.collection('groups').doc(roomId);
      return ensureCohortGroup(instructorUid, classId).then(function (gid) {
        if (!gid) return { ok: false, reason: 'no-room' };
        return gRef.update({
          name: name, description: description,
          welcomeMessage: welcomeMessage, updatedAt: ts()
        }).then(function () {
          var cRef = db.collection('instructorClasses').doc(classDocId(instructorUid, classId));
          var jobs = [cRef.update({ name: name, updatedAt: ts() }).catch(function () {})];
          if (classId === 'main') {
            jobs.push(db.collection('users').doc(instructorUid).update({
              className: name, classDescription: description,
              welcomeMessage: welcomeMessage, updatedAt: ts()
            }).catch(function () {}));
          }
          return Promise.all(jobs).then(function () { return { ok: true, reason: 'saved' }; });
        });
      }).catch(function () { return { ok: false, reason: 'error' }; });
    }

    // Ensure the instructor's class room exists (COHORT ROOMS
    // 2026-12-10). Called on instructor dashboard load, mirroring
    // mintInviteCode: one groups/{cohort_<iid>} doc of type 'cohort'
    // per class, owned by the instructor, plus the instructor's own
    // member doc (role 'owner' — the instructor must be a member to
    // post in the room). Idempotent: an existing room is returned
    // untouched, and a second caller racing the first writes the same
    // fields.
    // 2-CLASS: ensureCohortGroup(iid, classId). 'second' creates
    // groups/cohort_<iid>_2. The room name defaults to "<name>'s
    // Class" / "<name>'s Second Class" — the class-words editor
    // overwrites it later, and an existing custom name is never
    // overwritten here.
    // A later class reopens an archived room: when the class's
    // endsAt is in the FUTURE, an archived room is un-archived
    // (archive flags cleared) so the new class can use it. A past
    // or missing end date never reopens a room.
    function ensureCohortGroup(instructorUid, classId) {
      if (!instructorUid) return Promise.resolve(null);
      classId = classIdOf(classId);
      var gid = cohortGroupId(instructorUid, classId);
      var gRef = db.collection('groups').doc(gid);
      var iRef = db.collection('users').doc(instructorUid);
      var cRef = db.collection('instructorClasses').doc(classDocId(instructorUid, classId));
      return Promise.all([iRef.get(), gRef.get(), cRef.get()]).then(function (snaps) {
        var iSnap = snaps[0], gSnap = snaps[1], cSnap = snaps[2];
        if (!iSnap.exists) return null;
        var d = iSnap.data() || {};
        if (d.role !== 'Instructor') return null;
        var name = d.displayName || d.username || 'Instructor';
        var classData = cSnap.exists ? (cSnap.data() || {}) : {};
        if (!gSnap.exists) {
          var roomName = classId === 'second' ? name + "'s Second Class" : name + "'s Class";
          var batch = db.batch();
          batch.set(gRef, {
            name: roomName,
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
          // The class's own end date reopens the room — the class
          // doc's endsAt when it exists, else the legacy users-doc
          // classEndsAt for the main class.
          var endValue = classData.endsAt != null ? classData.endsAt : d.classEndsAt;
          var endMs = classEndMs(endValue);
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
    // 2-CLASS: rotateInviteCode(iid, oldCode, classId). 'second'
    // rotates the second class's code (new code doc carries
    // classId 'second'); the class doc's inviteCode mirrors the new
    // code. 'main' keeps the original behavior + the class-doc
    // mirror.
    function rotateInviteCode(instructorUid, oldCode, classId) {
      if (!instructorUid) return Promise.resolve(null);
      classId = classIdOf(classId);
      var iRef = db.collection('users').doc(instructorUid);
      return iRef.get().then(function (snap) {
        if (!snap.exists) return null;
        var d = snap.data() || {};
        if (d.role !== 'Instructor') return null;
        var code = genCode();
        var batch = db.batch();
        var codeDoc = {
          instructorUid: instructorUid,
          instructorId: d.instructorId || null,
          displayName: d.displayName || d.username || '',
          inviteEnabled: d.inviteEnabled !== false,
          createdAt: ts()
        };
        if (classId === 'second') codeDoc.classId = 'second';
        batch.set(db.collection('instructorInviteCodes').doc(code), codeDoc);
        if (oldCode) batch.delete(db.collection('instructorInviteCodes').doc(normalizeCode(oldCode)));
        if (classId === 'main') {
          batch.update(iRef, { inviteCode: code, updatedAt: ts() });
        }
        var done = batch.commit().then(function () { return code; });
        return done.then(function (c) {
          db.collection('instructorClasses').doc(classDocId(instructorUid, classId))
            .update({ inviteCode: c, updatedAt: ts() }).catch(function () {});
          return c;
        });
      }).catch(function () { return null; });
    }

    // Pause / resume invites: flips inviteEnabled on the instructor
    // doc and the public code doc together.
    // 2-CLASS: setInviteEnabled(iid, code, next, classId). 'second'
    // flips only the second class's code doc + class doc — the
    // users-doc flag is the main class's pause and is left alone.
    function setInviteEnabled(instructorUid, code, next, classId) {
      if (!instructorUid || !code) return Promise.resolve(false);
      classId = classIdOf(classId);
      var batch = db.batch();
      if (classId === 'main') {
        batch.update(db.collection('users').doc(instructorUid),
          { inviteEnabled: !!next, updatedAt: ts() });
      }
      batch.update(db.collection('instructorInviteCodes').doc(normalizeCode(code)),
        { inviteEnabled: !!next });
      return batch.commit().then(function () {
        db.collection('instructorClasses').doc(classDocId(instructorUid, classId))
          .update({ inviteEnabled: !!next, updatedAt: ts() }).catch(function () {});
        return true;
      }).catch(function () { return false; });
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
              // 2-CLASS: the room is the one the LINK names — a
              // second-class student heals into cohort_<iid>_2, never
              // the main room.
              var linkClassId = classIdOf((lSnap.data() || {}).classId);
              var gRef = db.collection('groups').doc(cohortGroupId(iid, linkClassId));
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
      CLASS_IDS: CLASS_IDS,
      genCode: genCode, inviteUrl: inviteUrl,
      normalizeCode: normalizeCode, isInviteCode: isInviteCode,
      classIdOf: classIdOf, classDocId: classDocId,
      cohortGroupId: cohortGroupId, ensureCohortGroup: ensureCohortGroup,
      ensureInstructorClass: ensureInstructorClass,
      getInstructorClasses: getInstructorClasses,
      setClassEndsAt: setClassEndsAt, saveClassWords: saveClassWords,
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
    normalizeCode: normalizeCode, isInviteCode: isInviteCode,
    classIdOf: null, cohortGroupId: null };
  // classIdOf / cohortGroupId live inside createInstructorLinks'
  // closure (they need no deps); expose pure equivalents here so
  // Node tests can import them without a db.
  api.classIdOf = function (value) { return value === 'second' ? 'second' : 'main'; };
  api.cohortGroupId = function (instructorUid, classId) {
    return api.classIdOf(classId) === 'second'
      ? 'cohort_' + instructorUid + '_2'
      : 'cohort_' + instructorUid;
  };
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
