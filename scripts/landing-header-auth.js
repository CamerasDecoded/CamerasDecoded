/* =====================================================================
   CAMERAS DECODED — landing header auth state
   The landing's slim header is custom (not the master-loader shared
   header), so it never learned signed-in state: it showed
   "Log in / Start free" to everyone. This wires it to the same
   userStateReady verdict the shared header uses (header.js
   updateAuthUI): signed-in -> tier badge + Dashboard door, auth
   buttons hidden; signed-out -> Log in / Start free, exactly as
   today. Auth unresolved = fail closed, the header stays signed-out.
   Only the userStateReady event counts — window.USER before the
   event is never evidence.
   Tier label mirrors header.js: Admin for admins, Pro for pro tier,
   Free otherwise. The badge is display-only here (the shared
   header's Free-badge paywall entry needs CDPaywall, which the
   landing does not load); Dashboard is the signed-in door.
   ===================================================================== */
(function () {
  'use strict';

  function applyAuth(u) {
    var login = document.getElementById('landingLoginBtn');
    var start = document.getElementById('landingStartBtn');
    var badge = document.getElementById('landingTierBadge');
    var badgeText = document.getElementById('landingTierText');
    var dash = document.getElementById('landingDashBtn');
    if (!login || !start || !badge || !dash) return;
    var signedIn = !!(u && (u.isLoggedIn === true || u.uid));
    var role = String((u && u.role) || '').toLowerCase();
    var tier = String((u && u.tier) || 'free').toLowerCase();
    var label = role === 'admin' ? 'Admin' : (tier === 'pro' ? 'Pro' : 'Free');
    if (signedIn) {
      login.hidden = true;
      start.hidden = true;
      if (badgeText) badgeText.textContent = label;
      badge.hidden = false;
      dash.hidden = false;
    } else {
      login.hidden = false;
      start.hidden = false;
      badge.hidden = true;
      dash.hidden = true;
    }
  }

  window.addEventListener('userStateReady', function (e) {
    applyAuth((e && e.detail) || window.USER || {});
  });
})();
