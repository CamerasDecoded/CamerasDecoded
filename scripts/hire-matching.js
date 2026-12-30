/* hire-matching.js — Hire Matching reminder (owner idea, Dec 29 2026).
   Clients find operators by location, what they shoot, and services.
   If an operator leaves those blank on their first login, the second
   login gets one branded bottom sheet naming exactly what is missing
   and why it matters. Loader-owned like age-gate / guest-pass.

   Rules:
   - Adults only: minors are blocked from Hire, so no reminder. The
     age band must be known 18+ — an unknown band means the age
     prompt owns the screen, never stack sheets on it.
   - Login counting is per browser session (sessionStorage flag +
     localStorage count, per uid). First counted session: silent.
     Second session onward: eligible.
   - Dismissing (Later, backdrop, Escape) or tapping through snoozes
     the sheet for 7 days. Completing the three pieces ends it for
     good — the check reads the live publicProfiles doc every time.
   - Services counts as set when a session package OR a booking link
     exists: either one turns on the public Book tab today.
   - Never on profile (the Hire Matching message lives in the
     Booking Info card there), auth, admin, or checkout pages.
   - Waits for the boot veil to leave before showing. */
(function () {
  'use strict';
  if (window.CDHireMatching) return;

  var SNOOZE_MS = 7 * 864e5;
  var SKIP_PAGE = /(profile|login|join|admin|pro-checkout|contract)/i;

  var PIECES = {
    location: {
      label: 'Location',
      why: 'Clients hire near them. No location, no local matches.'
    },
    categories: {
      label: 'What you shoot',
      why: 'Your categories match you to the job a client is hiring for.'
    },
    services: {
      label: 'Services',
      why: 'A session package or booking link gives clients a way to hire you.'
    }
  };

  /* fields = Firestore REST fields of publicProfiles/{uid} (or {}). */
  function missingFrom(fields) {
    fields = fields || {};
    var missing = [];
    var loc = fields.location || {};
    var locMap = ((loc.mapValue || {}).fields) || {};
    var hasLocation = !!(
      (loc.stringValue && String(loc.stringValue).trim()) ||
      (locMap.display && locMap.display.stringValue) ||
      (locMap.city && locMap.city.stringValue)
    );
    if (!hasLocation) missing.push('location');

    var cats = (((fields.categories || {}).arrayValue || {}).values) || [];
    var hasCategories = cats.some(function (v) {
      return v && v.stringValue && String(v.stringValue).trim();
    });
    if (!hasCategories) missing.push('categories');

    var sess = (((fields.sessions || {}).arrayValue || {}).values) || [];
    var hasSession = sess.some(function (v) {
      var f = (((v || {}).mapValue || {}).fields) || {};
      return f.name && f.name.stringValue && String(f.name.stringValue).trim();
    });
    var hasBookingLink = !!(
      fields.bookingLink && fields.bookingLink.stringValue &&
      String(fields.bookingLink.stringValue).trim()
    );
    if (!hasSession && !hasBookingLink) missing.push('services');

    return missing;
  }

  var css = ''
    + '.hm-veil{position:fixed;inset:0;z-index:9990;background:rgba(2,4,2,.72);display:flex;align-items:flex-end;justify-content:center;opacity:0;transition:opacity .3s ease}'
    + '.hm-veil.hm-in{opacity:1}'
    + '.hm-sheet{width:100%;max-width:560px;box-sizing:border-box;background:linear-gradient(180deg,rgba(20,28,16,.97),rgba(8,12,8,.98));border:1px solid rgba(182,255,60,.35);border-bottom:0;border-radius:24px 24px 0 0;padding:12px 24px calc(24px + env(safe-area-inset-bottom,0px));color:#f2f7f0;font-family:system-ui,sans-serif;box-shadow:0 -18px 60px rgba(0,0,0,.55);transform:translateY(24px);transition:transform .35s cubic-bezier(.2,.9,.25,1)}'
    + '.hm-veil.hm-in .hm-sheet{transform:none}'
    + '.hm-grab{width:44px;height:4px;border-radius:2px;background:rgba(255,255,255,.28);margin:0 auto 16px}'
    + '.hm-eyebrow{font-size:11px;letter-spacing:.24em;font-weight:900;color:#b6ff3c;margin-bottom:8px}'
    + '.hm-head{font-size:26px;font-weight:900;letter-spacing:-.02em;line-height:1.12;margin:0 0 8px;color:#fff}'
    + '.hm-body{font-size:15px;line-height:1.5;color:#dfe9d8;margin:0 0 16px}'
    + '.hm-row{display:flex;gap:12px;padding:12px 0;border-top:1px solid rgba(255,255,255,.09)}'
    + '.hm-dot{flex:0 0 auto;width:8px;height:8px;border-radius:50%;background:#b6ff3c;box-shadow:0 0 10px rgba(182,255,60,.8);margin-top:7px}'
    + '.hm-row b{display:block;font-size:15px;color:#fff;margin-bottom:2px}'
    + '.hm-row span{font-size:14px;line-height:1.45;color:#c4d0bf}'
    + '.hm-cta{display:flex;align-items:center;justify-content:center;min-height:52px;border-radius:12px;margin-top:20px;text-decoration:none;background-color:rgba(8,12,4,.55);background-image:linear-gradient(120deg,rgba(255,255,255,.10),rgba(255,255,255,0) 42%),linear-gradient(165deg,rgba(141,235,0,.20) 0%,rgba(141,235,0,.07) 60%,rgba(141,235,0,.13) 100%);border:1px solid rgba(141,235,0,.45);box-shadow:inset 0 1px 0 rgba(255,255,255,.09),0 6px 22px rgba(141,235,0,.10);font-weight:800;font-size:13px;letter-spacing:.12em;text-transform:uppercase;color:#8deb00;text-shadow:0 0 18px rgba(141,235,0,.45)}'
    + '.hm-cta:active{transform:scale(.98)}'
    + '.hm-later{display:block;width:100%;background:none;border:0;color:#c4d0bf;font:inherit;font-size:14px;padding:14px 0 0;cursor:pointer}'
    + '.hm-note{text-align:center;font-size:13px;color:#9fb098;margin-top:4px}'
    + '@media(prefers-reduced-motion:reduce){.hm-veil,.hm-sheet{transition:none}}';

  function injectCss() {
    if (document.getElementById('hm-css')) return;
    var s = document.createElement('style');
    s.id = 'hm-css';
    s.textContent = css;
    document.head.appendChild(s);
  }

  function snooze(uid) {
    try { localStorage.setItem('cd_hm_snooze_' + uid, String(Date.now() + SNOOZE_MS)); } catch (e) {}
  }
  function snoozed(uid) {
    try { return Number(localStorage.getItem('cd_hm_snooze_' + uid) || 0) > Date.now(); }
    catch (e) { return false; }
  }

  function showSheet(missing, uid) {
    if (!missing || !missing.length) return null;
    if (document.getElementById('cdHireMatching')) return null;
    injectCss();
    var veil = document.createElement('div');
    veil.className = 'hm-veil';
    veil.id = 'cdHireMatching';
    veil.setAttribute('role', 'dialog');
    veil.setAttribute('aria-modal', 'true');
    veil.setAttribute('aria-label', 'Hire Matching reminder');
    var rows = missing.map(function (key) {
      var p = PIECES[key];
      return '<div class="hm-row"><div class="hm-dot"></div><div><b>' + p.label +
        '</b><span>' + p.why + '</span></div></div>';
    }).join('');
    veil.innerHTML =
      '<div class="hm-sheet">'
      + '<div class="hm-grab"></div>'
      + '<div class="hm-eyebrow">HIRE MATCHING</div>'
      + '<h2 class="hm-head">Clients near you can\u2019t find you yet.</h2>'
      + '<p class="hm-body">Hire Matching puts your profile in front of clients looking for a photographer. '
      + (missing.length === 1 ? 'One piece decides' : missing.length + ' pieces decide')
      + ' whether you show up:</p>'
      + rows
      + '<a class="hm-cta" href="/profile.html?tab=book">Finish my profile</a>'
      + '<button type="button" class="hm-later">Later</button>'
      + '<div class="hm-note">Two minutes. Your proof does the rest.</div>'
      + '</div>';
    document.body.appendChild(veil);
    requestAnimationFrame(function () { veil.classList.add('hm-in'); });

    function close() {
      document.removeEventListener('keydown', onKey);
      veil.classList.remove('hm-in');
      setTimeout(function () { veil.remove(); }, 320);
    }
    function onKey(e) {
      if (e.key === 'Escape') { snooze(uid); close(); }
    }
    document.addEventListener('keydown', onKey);
    veil.addEventListener('click', function (e) {
      if (e.target === veil) { snooze(uid); close(); }
    });
    veil.querySelector('.hm-later').addEventListener('click', function () {
      snooze(uid); close();
    });
    veil.querySelector('.hm-cta').addEventListener('click', function () {
      snooze(uid);
    });
    try { veil.querySelector('.hm-cta').focus({ preventScroll: true }); } catch (e) {}
    return veil;
  }

  function countSession(uid) {
    try {
      if (sessionStorage.getItem('cd_hm_counted_' + uid)) {
        return Number(localStorage.getItem('cd_hm_sessions_' + uid) || 0);
      }
      sessionStorage.setItem('cd_hm_counted_' + uid, '1');
      var n = Number(localStorage.getItem('cd_hm_sessions_' + uid) || 0) + 1;
      localStorage.setItem('cd_hm_sessions_' + uid, String(n));
      return n;
    } catch (e) { return 0; }
  }

  function waitVeilGone(cb) {
    var tries = 0;
    (function poll() {
      if (!document.getElementById('cdBootVeil')) return cb();
      if (++tries > 240) return; /* veil never dismissed: no sheet */
      setTimeout(poll, 250);
    })();
  }

  function ageBand18Plus() {
    return new Promise(function (resolve) {
      var tries = 0;
      (function poll() {
        if (window.CDAge && window.CDAge.ready) {
          var done = false;
          var timer = setTimeout(function () {
            if (!done) { done = true; resolve(false); }
          }, 4000);
          window.CDAge.ready().then(function (state) {
            if (done) return;
            done = true;
            clearTimeout(timer);
            resolve(!!state && state.band === '18+');
          });
          return;
        }
        if (++tries > 50) return resolve(false);
        setTimeout(poll, 100);
      })();
    });
  }

  function check(uid) {
    var sessions = countSession(uid);
    if (sessions < 2) return;
    if (SKIP_PAGE.test(location.pathname)) return;
    if (snoozed(uid)) return;
    ageBand18Plus().then(function (adult) {
      if (!adult) return;
      /* Public-read doc, plain HTTPS like the profile booking card. */
      return fetch('https://firestore.googleapis.com/v1/projects/cameras-decoded/databases/(default)/documents/publicProfiles/' + encodeURIComponent(uid))
        .then(function (res) {
          if (res.status === 404) return null;
          if (!res.ok) throw new Error('read failed');
          return res.json();
        })
        .then(function (doc) {
          var missing = missingFrom((doc && doc.fields) || {});
          if (!missing.length) return;
          waitVeilGone(function () {
            setTimeout(function () { showSheet(missing, uid); }, 900);
          });
        });
    }).catch(function () { /* reminder fails silent, never blocks the page */ });
  }

  function boot() {
    var tries = 0;
    (function poll() {
      if (typeof firebase !== 'undefined' && firebase.auth) {
        var unsub = firebase.auth().onAuthStateChanged(function (user) {
          if (user) { unsub(); check(user.uid); }
        });
        return;
      }
      if (++tries > 50) return;
      setTimeout(poll, 100);
    })();
  }

  window.CDHireMatching = { missingFrom: missingFrom, showSheet: showSheet };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
