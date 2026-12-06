/* =====================================================================
   CAMERAS DECODED — landing-page Next card (tonight's challenge)
   Shows the first-night Next card ("Your first night starts here.")
   on the landing page, reusing the shared CDNext sheet — same
   component, same copy, same design as the in-app card.

   Trigger: the tonight's-challenge title in the Arena strip
   (todays-challenge.png, or its text fallback) comes into view.

   Owner's three rules (all hard requirements):
   1. SIGNED-OUT STRANGERS ONLY. The card shows only after
      userStateReady has fired AND window.USER.isLoggedIn is false.
      Auth unknown / not yet resolved = fail closed, never show.
   2. ONCE PER SESSION. CDNext marks the card seen when it shows
      (sessionStorage cd_next_seen_landing-tonight); dismiss (X,
      "Not now", swipe, veil tap, Escape) never re-shows it.
   3. ONLY AFTER THE HERO. The card fires only once the hero has
      fully scrolled out of view (hero bottom above the viewport top)
      AND the challenge title is in view.

   Also: tapping any Arena signup door (hero CTA, arena strip CTA —
   both signup.html?next=%2Fmissions.html) marks the session as
   acted, so the card never chases someone who already took the step.
   The strip only exists when tonight's round is live (it stays
   hidden otherwise), so a dead night never triggers the card.
   ===================================================================== */
(function () {
  'use strict';

  var CARD_ID = 'landing-tonight';
  var ACTED_KEY = 'cd_landing_arena_cta';
  var ARENA_SIGNUP_HREF = 'signup.html?next=%2Fmissions.html';

  var authResolved = false;
  var signedOut = false;
  var titleInView = false;
  var heroGone = false;

  function acted() {
    try { return window.sessionStorage.getItem(ACTED_KEY) === '1'; } catch (e) { return false; }
  }
  function markActed() {
    try { window.sessionStorage.setItem(ACTED_KEY, '1'); } catch (e) { /* private mode */ }
  }

  /* Any tap on the Arena signup door counts as acting — hero CTA and
     arena strip CTA share this href. The sticky bar and header point
     at Chapter 1 instead, so they deliberately do not mark acted. */
  document.addEventListener('click', function (e) {
    var t = e.target;
    if (!t || !t.closest) return;
    if (t.closest('a[href="' + ARENA_SIGNUP_HREF + '"]')) markActed();
  });

  function maybeShow() {
    /* Fail closed: no auth verdict, no card. Ever. */
    if (!authResolved || !signedOut) return;
    if (acted()) return;
    if (!titleInView || !heroGone) return;
    if (!window.CDNext) return;
    window.CDNext.show({
      id: CARD_ID,
      image: '/images/arena-hero.jpg?v=20261001c',
      title: 'Your first night starts here.',
      body: 'Tonight\u2019s challenge is open \u2014 enter a photo and get judged blind.',
      ctaLabel: 'Enter tonight\u2019s challenge free',
      ctaHref: ARENA_SIGNUP_HREF
    });
  }

  /* userStateReady fires for both states (signed-in and signed-out);
     only the event's verdict counts — window.USER before the event
     is an uninitialized default, never evidence. */
  window.addEventListener('userStateReady', function (e) {
    authResolved = true;
    var u = (e && e.detail) || window.USER || {};
    signedOut = u.isLoggedIn === false;
    maybeShow();
  });

  function init() {
    var hero = document.getElementById('heroSection');
    var strip = document.getElementById('arenaStrip');
    /* The .ld-head wrapper holds BOTH the PNG title and its text
       fallback, so observing it covers the image and the fallback. */
    var title = strip ? strip.querySelector('.ld-head') : null;
    if (!hero || !title) return;
    if (!('IntersectionObserver' in window)) return;
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.target === title) titleInView = entry.isIntersecting;
        if (entry.target === hero) {
          heroGone = !entry.isIntersecting && entry.boundingClientRect.top < 0;
        }
        maybeShow();
      });
    }, { threshold: 0 });
    io.observe(title);
    io.observe(hero);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
