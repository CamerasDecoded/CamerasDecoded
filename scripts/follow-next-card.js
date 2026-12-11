/* =====================================================================
   follow-next-card.js — follow Next card for existing new signups.

   Reuses the shared window.CDNext sheet (scripts/cd-next.js) — never
   forked. One CTA: opens the follow page (/follow.html).

   Trigger (all required):
     1. Signed in (userStateReady verdict — fail closed, never show on
        unknown auth, same as the landing card).
     2. Signed up within the last 7 days (window.USER.createdAt).
     3. Does NOT follow the Signal Keeper yet.

   ONCE EVER (owner correction, 2026-12-08 — NOT once per session):
   a persistent localStorage marker (cd_next_done_follow-keeper) is set
   the moment the card shows. Dismissing ends it forever; following the
   Keeper ends it forever. The shared sheet's own per-session guard
   still applies on top.

   BLOCKED — Signal Keeper account does not exist yet (2026-12-08):
   the Keeper UID lives in ONE place, scripts/follow-list.js
   (window.CDFollowList.KEEPER_UID). While it is empty this script does
   nothing at all — no card, no error, no write. When the account
   exists, fill in that ONE constant and the card starts firing.
   (__followNextKeeperUid is a harness-only override for tests.)
   ===================================================================== */
(function () {
  'use strict';

  var CARD_ID = 'follow-keeper';
  var DONE_KEY = 'cd_next_done_follow-keeper';
  var NEW_WINDOW_DAYS = 7;

  function keeperUid() {
    if (typeof window !== 'undefined' && window.__followNextKeeperUid) return window.__followNextKeeperUid;
    if (window.CDFollowList && window.CDFollowList.KEEPER_UID) return window.CDFollowList.KEEPER_UID;
    return '';
  }

  function done() {
    try { return !!window.localStorage.getItem(DONE_KEY); } catch (e) { return false; }
  }
  function markDone() {
    try { window.localStorage.setItem(DONE_KEY, '1'); } catch (e) {}
  }

  function createdMs(v) {
    if (!v) return null;
    if (typeof v === 'number') return v;
    if (typeof v.toMillis === 'function') return v.toMillis();
    if (typeof v.seconds === 'number') return v.seconds * 1000;
    if (typeof v === 'string') {
      var n = Date.parse(v);
      return isNaN(n) ? null : n;
    }
    return null;
  }

  function maybeShow(u) {
    if (!u || u.isLoggedIn !== true || !u.uid) return;
    if (done()) return;
    var kid = keeperUid();
    if (!kid) return; /* No Keeper account yet — card stays inert. */
    var ms = createdMs(u.createdAt);
    if (ms === null) return; /* Unknown age — fail closed. */
    if (Date.now() - ms > NEW_WINDOW_DAYS * 24 * 3600 * 1000) return;
    if (!window.CDNext || !window.CDSocial) return;
    window.CDSocial.isFollowing(kid).then(function (following) {
      if (following) { markDone(); return; }
      if (done()) return;
      var shown = window.CDNext.show({
        id: CARD_ID,
        image: '/images/arena-hero.jpg?v=20261001c',
        title: 'Fill your feed.',
        body: 'Follow the Signal Keeper and the operators setting the pace \u2014 tonight\u2019s challenge shows up with their work.',
        ctaLabel: 'Find operators to follow',
        ctaHref: '/follow.html'
      });
      if (shown) markDone();
    }).catch(function () { /* isFollowing failed — fail closed, try again next visit. */ });
  }

  /* Only the userStateReady verdict counts — window.USER before the
     event is an uninitialized default, never evidence (landing-card rule).
     Two catches for the event itself arriving before this script runs
     (user-state.js can resolve + dispatch while this defer script is
     still queued): an immediate settled-check, and a short backstop.
     Both are safe — maybeShow only proceeds for a genuinely signed-in
     USER (isLoggedIn true + uid), which the uninitialized default
     never is — so a not-yet-resolved auth simply no-ops and the event
     path still fires later. */
  window.addEventListener('userStateReady', function (e) {
    maybeShow((e && e.detail) || window.USER || {});
  });
  /* Event already fired before this script ran: USER is settled. */
  maybeShow(window.USER || {});
  setTimeout(function () { maybeShow(window.USER || {}); }, 3000);
})();
