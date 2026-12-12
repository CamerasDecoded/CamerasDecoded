// instructor-public.js — Public instructor mirror (Phase A1, 2026-12-10).
//
// THE PUBLIC-READ PROBLEM: users docs are owner-or-admin read only, so a
// signed-out visitor CANNOT read an instructor's examStatus / tier /
// avatar from the users doc. The public mirror is a dedicated top-level
// doc — instructorPublic/{uid} — owner-write, public-read. One shared
// read path: instructor.html and join.html both read ONLY this doc.
//
// Why a new collection (not the two alternatives):
//   (a) instructorInviteCodes/{INS-XXXXXX} is keyed by CODE, not uid —
//       there is no uid -> code lookup, and its update rule allows only
//       inviteEnabled. It stays the minimal enroll lookup.
//   (b) publicProfiles/{uid} has a keys().hasOnly([...]) allow-list and
//       is the ACCOUNT card (account photo, bio, booking). Mixing
//       derived instructor state (certified / isPro) into it would
//       conflate the two surfaces and need a paste that touches every
//       profile sync. The mirror keeps instructor state isolated.
//   (c) instructorPublic/{uid}: uid-keyed, explicit key allow-list,
//       certified/isPro cross-checked against the users doc IN THE
//       RULES (a client cannot fake a pass or Pro — see the diff).
//
// Rules: NOT live until the owner pastes the isolated diff
// (~/workspace/your_files/instructor-public-mirror-rules-diff.txt).
// Until then sync writes fail soft (reason 'error', no toast, no
// retry loop) and the public page shows its not-live-yet state.
//
// Avatar: the DEDICATED field users.instructorAvatarUrl (a logo is not
// a selfie — the account photo is untouched). The mirror carries both:
//   instructorAvatarUrl — the instructor photo/logo, or null.
//   avatarUrl           — the account photo, as the fallback.
// Pages show instructorAvatarUrl, else avatarUrl, else initials.
//
// Certified source of truth: users.examStatus === 'passed' (only the
// exam page writes that, on a real pass, score >= 28/40). Never show
// the mark without this source. PRO source: users.tier === 'pro'.
//
// Sync call points (this phase): settings.html avatar set/remove,
// instructor-exam.html on a pass, instructor.html self-view heal
// (signed-in owner viewing their own page). Phase B wires the
// class-words edit UI + dashboard load to the same call.
//
// Loaded directly (not via master-loader) by instructor.html,
// join.html, settings.html, instructor-exam.html — so no master-loader
// two-level ?v= cascade. Exposes window.CDInstructorPublic. Also
// loadable in Node for the harness (createInstructorPublic with
// injected db/firebase), same shape as scripts/instructor-links.js.
(function (global) {
  'use strict';

  var SYNC_KEY_PREFIX = 'cd_instructor_public_synced_';
  var USERNAME_RE = /^[a-z0-9][a-z0-9_.-]{1,22}[a-z0-9]$/;

  // Mirror keys — the exact allow-list in the rules diff. The sync
  // write must never carry a key outside this list.
  var MIRROR_KEYS = ['uid', 'displayName', 'username', 'bio', 'avatarUrl',
    'instructorAvatarUrl', 'certified', 'isPro', 'className',
    'classDescription', 'welcomeMessage', 'inviteCode', 'inviteEnabled',
    'updatedAt'];

  function inviteUrlFor(code) {
    return 'https://camerasdecoded.com/join.html?ref=' + code;
  }

  function slugFor(username) {
    var u = (username || '').toLowerCase();
    return USERNAME_RE.test(u) ? u : null;
  }

  function initialsFor(name) {
    var parts = (name || '').trim().split(/\s+/).filter(function (p) { return p; });
    if (!parts.length) return '?';
    var first = parts[0].charAt(0);
    var second = parts.length > 1 ? parts[parts.length - 1].charAt(0) : '';
    return (first + second).toUpperCase();
  }

  // Public avatar resolution, shared by instructor.html + join.html:
  // dedicated instructor photo first, account photo second, initials
  // (caller renders the initials circle) last. Never invent a photo.
  function publicAvatarUrl(mirror) {
    if (!mirror) return null;
    return mirror.instructorAvatarUrl || mirror.avatarUrl || null;
  }

  function createInstructorPublic(deps) {
    var db = deps.db;
    var firebase = deps.firebase;
    var session = deps.session || null;

    function ts() { return firebase.firestore.FieldValue.serverTimestamp(); }

    // Signed-out safe: the mirror is public-read by design.
    function getInstructorPublic(uid) {
      if (!uid) return Promise.resolve(null);
      return db.collection('instructorPublic').doc(uid).get().then(function (snap) {
        if (!snap.exists) return null;
        var d = snap.data() || {};
        d.uid = uid;
        return d;
      }).catch(function () { return null; });
    }

    // Owner-only write. Reads the instructor's own users doc (the
    // authority for name / tier / examStatus / class words / avatar)
    // plus the public profile (the authority for bio + account photo)
    // and mirrors the public subset. Only role === 'Instructor' gets
    // a mirror — an unapproved applicant must not get a public page.
    // Returns { ok, reason }: 'synced' | 'not-instructor' |
    // 'no-user' | 'error'. Never throws, never toasts: callers treat
    // 'error' as "rules unpasted or offline — degrade silently".
    function syncInstructorPublic(uid) {
      if (!uid) return Promise.resolve({ ok: false, reason: 'no-user' });
      var uRef = db.collection('users').doc(uid);
      var pRef = db.collection('publicProfiles').doc(uid);
      return Promise.all([uRef.get(), pRef.get()]).then(function (snaps) {
        var uSnap = snaps[0], pSnap = snaps[1];
        if (!uSnap.exists) return { ok: false, reason: 'no-user' };
        var u = uSnap.data() || {};
        if (u.role !== 'Instructor') return { ok: false, reason: 'not-instructor' };
        var p = (pSnap.exists && (pSnap.data() || {})) || {};
        var mirror = {
          uid: uid,
          displayName: u.displayName || u.username || '',
          username: u.username || p.username || '',
          bio: p.bio || '',
          avatarUrl: p.avatarUrl || null,
          instructorAvatarUrl: u.instructorAvatarUrl || null,
          certified: u.examStatus === 'passed',
          isPro: u.tier === 'pro',
          className: u.className || '',
          classDescription: u.classDescription || '',
          welcomeMessage: u.welcomeMessage || '',
          inviteCode: u.inviteCode || null,
          inviteEnabled: u.inviteEnabled !== false,
          updatedAt: ts()
        };
        return db.collection('instructorPublic').doc(uid).set(mirror, { merge: true })
          .then(function () { return { ok: true, reason: 'synced' }; });
      }).catch(function () { return { ok: false, reason: 'error' }; });
    }

    // Once-per-session heal for the signed-in instructor themself
    // (e.g. the owner opening their own public page after the admin
    // flipped them to Pro — the tier flip is admin-side, so no client
    // call point exists for it; the owner's own visit refreshes the
    // mirror). Session-guarded so it cannot loop or write per load.
    function syncInstructorPublicThrottled(uid) {
      if (!uid) return Promise.resolve({ ok: false, reason: 'no-user' });
      var key = SYNC_KEY_PREFIX + uid;
      try { if (session && session.getItem(key)) return Promise.resolve({ ok: false, reason: 'already-synced' }); } catch (e) {}
      return syncInstructorPublic(uid).then(function (r) {
        if (r.ok) { try { if (session) session.setItem(key, '1'); } catch (e) {} }
        return r;
      });
    }

    return {
      MIRROR_KEYS: MIRROR_KEYS,
      inviteUrlFor: inviteUrlFor,
      slugFor: slugFor,
      initialsFor: initialsFor,
      publicAvatarUrl: publicAvatarUrl,
      getInstructorPublic: getInstructorPublic,
      syncInstructorPublic: syncInstructorPublic,
      syncInstructorPublicThrottled: syncInstructorPublicThrottled
    };
  }

  var api = { createInstructorPublic: createInstructorPublic,
    inviteUrlFor: inviteUrlFor, slugFor: slugFor,
    initialsFor: initialsFor, publicAvatarUrl: publicAvatarUrl };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;

  // ---- Browser bootstrap (skipped in Node) ----
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  function boot() {
    if (typeof firebase === 'undefined' || !firebase.apps || !firebase.apps.length) return;
    var db = window.db || firebase.firestore();
    var auth = window.auth || firebase.auth();
    if (!db) return;
    var pub = createInstructorPublic({
      db: db, firebase: firebase, session: window.sessionStorage
    });
    pub.auth = auth || null;
    window.CDInstructorPublic = pub;
  }

  // Firebase may load after this script (loader order): poll briefly,
  // same shape as instructor-links.js.
  var tries = 0;
  var iv = setInterval(function () {
    tries++;
    if (typeof firebase !== 'undefined' && firebase.apps && firebase.apps.length) {
      clearInterval(iv); boot();
    } else if (tries > 60) {
      clearInterval(iv);
    }
  }, 100);
})(typeof window !== 'undefined' ? window : globalThis);
