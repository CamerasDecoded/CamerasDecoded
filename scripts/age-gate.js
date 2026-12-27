// age-gate.js — simple age system (owner, 2026-12-27).
// 13+ with minor limits. Date of birth is private: users/{uid} only,
// never publicProfiles, never displayed. Age is always derived from
// the birthdate, never typed or stored as a number.
// Under 13: no account. 13-17: Learn/Practice/Arena/Signal/profile
// proof; adult doors (private rooms, booking/Hire, instructor/partner
// signup, exact location/contact links) stay closed. Pro/guide
// checkout for a minor needs a parent/guardian confirmation tick.
// Enforcement here is client-side; Firestore rules mirror the
// birthdate shape/immutability (canonical rules file, owner paste).
(function () {
  'use strict';

  function parseDob(s) {
    if (typeof s !== 'string') return null;
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s.trim());
    if (!m) return null;
    var y = +m[1], mo = +m[2], d = +m[3];
    var dt = new Date(Date.UTC(y, mo - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
    return { y: y, mo: mo, d: d };
  }
  function ageFromDob(s, now) {
    var p = parseDob(s); if (!p) return null;
    now = now || new Date();
    var age = now.getFullYear() - p.y;
    var before = (now.getMonth() + 1 < p.mo) || (now.getMonth() + 1 === p.mo && now.getDate() < p.d);
    if (before) age--;
    return age;
  }
  // Returns {ok, age, band, error}. band: 'under13' | '13-17' | '18+'
  function checkDob(s) {
    var p = parseDob(s);
    if (!p) return { ok: false, error: 'Enter your date of birth.' };
    var age = ageFromDob(s);
    if (age === null || age < 0 || age > 120) return { ok: false, error: 'Enter a real date of birth.' };
    if (age < 13) return { ok: false, age: age, band: 'under13', error: 'Cameras Decoded is for ages 13 and up, so we cannot create this account.' };
    return { ok: true, age: age, band: age < 18 ? '13-17' : '18+' };
  }
  function bandFromDob(s) { var c = checkDob(s); return c.band || null; }

  var state = { known: false, uid: null, band: null, age: null, hasDob: false };
  var listeners = [];
  function emit() {
    window.CDAge.state = state;
    try { window.dispatchEvent(new CustomEvent('cdAgeReady', { detail: state })); } catch (e) {}
    listeners.splice(0).forEach(function (fn) { try { fn(state); } catch (e) {} });
  }
  function ready() {
    if (state.known) return Promise.resolve(state);
    return new Promise(function (res) { listeners.push(res); });
  }

  // ---- shared modal (body-level, above everything) ----
  var modalEl = null;
  function closeModal() { if (modalEl) { modalEl.remove(); modalEl = null; } }
  function showModal(html) {
    closeModal();
    var wrap = document.createElement('div');
    wrap.id = 'cdAgeGate';
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-modal', 'true');
    wrap.style.cssText = 'position:fixed;inset:0;z-index:100000;background:rgba(4,4,6,.92);display:flex;align-items:center;justify-content:center;padding:20px;box-sizing:border-box;';
    wrap.innerHTML = '<div style="max-width:420px;width:100%;background:#0b0d0a;border:1px solid rgba(141,235,0,.35);border-radius:16px;padding:26px 22px;color:#e8f0e4;font-family:system-ui,sans-serif;box-sizing:border-box;">' + html + '</div>';
    document.body.appendChild(wrap);
    modalEl = wrap;
    return wrap;
  }
  var btnCss = 'display:block;width:100%;padding:14px;border:0;border-radius:12px;background:#8deb00;color:#0a0f05;font-weight:800;font-size:15px;cursor:pointer;margin-top:16px;';
  var ghostCss = 'display:block;width:100%;padding:12px;border:1px solid rgba(255,255,255,.25);border-radius:12px;background:transparent;color:#e8f0e4;font-size:14px;cursor:pointer;margin-top:10px;text-align:center;text-decoration:none;box-sizing:border-box;';
  var inputCss = 'display:block;width:100%;max-width:100%;min-width:0;padding:13px;border-radius:12px;border:1px solid rgba(255,255,255,.25);background:#12150f;color:#fff;font-size:16px;box-sizing:border-box;margin-top:8px;color-scheme:dark;-webkit-appearance:none;appearance:none;outline:none;';

  function closureScreen() {
    showModal(
      '<h2 style="margin:0 0 10px;font-size:20px;">This account has to close</h2>' +
      '<p style="margin:0;line-height:1.6;color:#b9c4b2;font-size:14px;">Cameras Decoded is for ages 13 and up. ' +
      'Delete this account below, or contact us and we will remove it for you. Nothing about this account is public.</p>' +
      '<a href="/delete-account.html" style="' + btnCss + 'text-align:center;text-decoration:none;box-sizing:border-box;">Delete my account</a>' +
      '<a href="/contact.html" style="' + ghostCss + '">Contact Cameras Decoded</a>'
    );
  }

  // Existing users: one-time birthdate prompt. Not dismissible into
  // the app — the answer decides which doors are open.
  function promptDob(uid, onDone) {
    var wrap = showModal(
      '<h2 style="margin:0 0 10px;font-size:20px;">One quick thing: your date of birth</h2>' +
      '<p style="margin:0;line-height:1.6;color:#b9c4b2;font-size:14px;">Cameras Decoded is 13+. Your birthdate stays private on your account — ' +
      'never on your public profile — and it decides which doors are open: booking, Hire, and private rooms are 18+.</p>' +
      '<label style="display:block;margin-top:16px;font-size:13px;color:#b9c4b2;">Date of birth' +
      '<input type="date" id="cdAgeDob" style="' + inputCss + '"></label>' +
      '<p id="cdAgeErr" style="display:none;color:#ff9c9c;font-size:13px;margin:10px 0 0;"></p>' +
      '<button type="button" id="cdAgeSave" style="' + btnCss + '">Save and continue</button>'
    );
    var input = wrap.querySelector('#cdAgeDob');
    var err = wrap.querySelector('#cdAgeErr');
    var btn = wrap.querySelector('#cdAgeSave');
    btn.addEventListener('click', function () {
      var c = checkDob(input.value);
      if (!c.ok && c.band !== 'under13') { err.textContent = c.error; err.style.display = 'block'; return; }
      btn.disabled = true; btn.textContent = 'Saving…';
      saveDob(uid, input.value, c).then(function () {
        state = { known: true, uid: uid, band: c.band, age: c.age, hasDob: true };
        emit();
        if (c.band === 'under13') { closureScreen(); return; }
        closeModal();
        applyMinorGuards();
        if (onDone) onDone(state);
      }).catch(function () {
        btn.disabled = false; btn.textContent = 'Save and continue';
        err.textContent = 'That did not save. Check your connection and try again.';
        err.style.display = 'block';
      });
    });
    input.addEventListener('focus', function () { input.style.borderColor = '#8deb00'; input.style.boxShadow = 'inset 0 0 0 1px #8deb00'; });
    input.addEventListener('blur', function () { input.style.borderColor = 'rgba(255,255,255,.25)'; input.style.boxShadow = 'none'; });
    setTimeout(function () { try { input.focus(); } catch (e) {} }, 50);
  }

  function saveDob(uid, dob, check) {
    var db = firebase.firestore();
    var write = {
      dateOfBirth: dob,
      ageBand: check.band,
      dobCapturedAt: firebase.firestore.FieldValue.serverTimestamp(),
      updatedAt: firebase.firestore.FieldValue.serverTimestamp()
    };
    return db.collection('users').doc(uid).set(write, { merge: true }).then(function () {
      try { sessionStorage.setItem('cd_age_band_' + uid, check.band); } catch (e) {}
      if (check.band === '13-17') return scrubMinorPublic(uid);
    });
  }

  // A minor's public profile never carries exact location, contact
  // links, or booking. Scrub anything set before the birthdate landed.
  function scrubMinorPublic(uid) {
    var db = firebase.firestore();
    var del = firebase.firestore.FieldValue.delete();
    var jobs = [
      db.collection('publicProfiles').doc(uid).set(
        { location: del, city: del, bookingLink: del, sessions: del, social: del, website: del, instagram: del },
        { merge: true }).catch(function () {}),
      db.collection('users').doc(uid).set(
        { bookingLink: del, sessions: del }, { merge: true }).catch(function () {})
    ];
    return Promise.all(jobs);
  }

  // ---- minor door guards ----
  var ADULT_PATHS = [
    '/hire.html', '/instructor-signup.html', '/instructor-onboarding.html',
    '/instructor-exam.html', '/instructor-dashboard.html',
    '/partner-signup.html', '/partner-dashboard.html', '/partner-agreement.html',
    '/contract-builder.html', '/contract-sign.html'
  ];
  function isMinor() { return state.known && state.band === '13-17'; }
  function blockedScreen(what) {
    showModal(
      '<h2 style="margin:0 0 10px;font-size:20px;">That door opens at 18</h2>' +
      '<p style="margin:0;line-height:1.6;color:#b9c4b2;font-size:14px;">' + what +
      ' is for adult operators. Learn, Practice, the Arena, and Signal are fully yours — build the proof now, book the work at 18.</p>' +
      '<a href="/learn.html" style="' + btnCss + 'text-align:center;text-decoration:none;box-sizing:border-box;">Back to Learn</a>' +
      '<button type="button" id="cdAgeClose" style="' + ghostCss + '">Stay on this page</button>'
    );
    var b = modalEl.querySelector('#cdAgeClose');
    if (b) b.addEventListener('click', closeModal);
  }
  function applyMinorGuards() {
    if (state.band === 'under13') {
      var p = location.pathname;
      if (p !== '/delete-account.html' && p !== '/contact.html' && p !== '/terms.html') closureScreen();
      return;
    }
    if (!isMinor()) return;
    if (ADULT_PATHS.indexOf(location.pathname) !== -1) {
      blockedScreen('This page');
      return;
    }
    // Private rooms are an adult door: if this group renders its
    // private gate, a minor does not enter or request to join.
    if (location.pathname === '/group.html') {
      var checkPrivate = function () {
        if (document.querySelector('.private-gate')) blockedScreen('Private rooms');
      };
      checkPrivate();
      try {
        new MutationObserver(checkPrivate).observe(document.body, { childList: true, subtree: true });
      } catch (e) {}
    }
    // Hide booking/contact doors wherever they render for a minor viewer.
    var style = document.createElement('style');
    style.textContent = '.pp-booktab-btn,.pp-calendly{display:none !important;}';
    document.head.appendChild(style);
  }

  // Link-level guard: booking/Hire/instructor/partner/private-room
  // links and checkout links, intercepted before navigation.
  var ADULT_LINK = /(^|\/)(hire|instructor-signup|instructor-onboarding|instructor-exam|partner-signup|partner-dashboard|contract-builder|contract-sign)\.html/;
  var CHECKOUT_LINK = /(buy\.stripe\.com|pro-checkout\.html)/;
  document.addEventListener('click', function (e) {
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a) return;
    var href = a.getAttribute('href') || '';
    if (CHECKOUT_LINK.test(href) && isMinor()) {
      e.preventDefault(); e.stopPropagation();
      guardianConfirm(href, a.target === '_blank');
      return;
    }
    if (!isMinor()) return;
    if (ADULT_LINK.test(href)) {
      e.preventDefault(); e.stopPropagation();
      blockedScreen('That page');
      return;
    }
    if (/calendly\.com/.test(href) || /book a shoot/i.test(a.textContent || '')) {
      e.preventDefault(); e.stopPropagation();
      blockedScreen('Booking');
    }
  }, true);

  // Minor checkout: one guardian confirmation, no guardian account.
  function guardianConfirm(href, newTab) {
    var wrap = showModal(
      '<h2 style="margin:0 0 10px;font-size:20px;">A parent or guardian completes this</h2>' +
      '<p style="margin:0;line-height:1.6;color:#b9c4b2;font-size:14px;">Pro and the Guide are open to you — the payment just has to be ' +
      'authorized by a parent or guardian, on their card, with receipts and cancellation in their hands. ' +
      'Your account limits stay the same either way.</p>' +
      '<label style="display:flex;gap:10px;align-items:flex-start;margin-top:16px;font-size:14px;line-height:1.5;cursor:pointer;">' +
      '<input type="checkbox" id="cdGuardianCheck" style="margin-top:3px;width:16px;height:16px;accent-color:#8deb00;flex:0 0 auto;">' +
      '<span>I am the parent or guardian of this account holder and I authorize this purchase.</span></label>' +
      '<p id="cdGuardianErr" style="display:none;color:#ff9c9c;font-size:13px;margin:10px 0 0;">Please tick the confirmation to continue.</p>' +
      '<button type="button" id="cdGuardianGo" style="' + btnCss + '">Continue to checkout</button>' +
      '<button type="button" id="cdGuardianCancel" style="' + ghostCss + '">Not now</button>'
    );
    wrap.querySelector('#cdGuardianCancel').addEventListener('click', closeModal);
    wrap.querySelector('#cdGuardianGo').addEventListener('click', function () {
      if (!wrap.querySelector('#cdGuardianCheck').checked) {
        wrap.querySelector('#cdGuardianErr').style.display = 'block';
        return;
      }
      // Record the confirmation on the private account record.
      try {
        if (state.uid && typeof firebase !== 'undefined' && firebase.firestore) {
          firebase.firestore().collection('users').doc(state.uid).set({
            guardianCheckoutConfirmedAt: firebase.firestore.FieldValue.serverTimestamp()
          }, { merge: true }).catch(function () {});
        }
      } catch (err) {}
      closeModal();
      if (newTab) window.open(href, '_blank', 'noopener');
      else window.location.href = href;
    });
  }

  // ---- boot: resolve age for the signed-in user ----
  var PROMPT_SKIP = ['/signup.html', '/login.html', '/delete-account.html', '/contact.html', '/terms.html'];
  function boot() {
    if (typeof firebase === 'undefined' || !firebase.auth || !firebase.firestore) return;
    firebase.auth().onAuthStateChanged(function (user) {
      if (!user) {
        state = { known: true, uid: null, band: null, age: null, hasDob: false };
        emit();
        return;
      }
      firebase.firestore().collection('users').doc(user.uid).get().then(function (doc) {
        var data = doc.exists ? doc.data() : {};
        if (data.dateOfBirth) {
          var age = ageFromDob(data.dateOfBirth);
          state = {
            known: true, uid: user.uid, hasDob: true, age: age,
            band: age === null ? (data.ageBand || null) : (age < 13 ? 'under13' : age < 18 ? '13-17' : '18+')
          };
          emit();
          applyMinorGuards();
          return;
        }
        // No birthdate yet: existing account (or a signup path that
        // could not ask first). Prompt once, everywhere except the
        // auth/legal pages themselves.
        state = { known: false, uid: user.uid, band: null, age: null, hasDob: false };
        if (PROMPT_SKIP.indexOf(location.pathname) === -1 && doc.exists) {
          promptDob(user.uid);
        } else if (!doc.exists && PROMPT_SKIP.indexOf(location.pathname) === -1) {
          // Auth account with no profile doc yet: still needs a birthdate.
          promptDob(user.uid);
        }
      }).catch(function () {
        state = { known: true, uid: user.uid, band: null, age: null, hasDob: false };
        emit();
      });
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

  window.CDAge = {
    checkDob: checkDob,
    ageFromDob: ageFromDob,
    bandFromDob: bandFromDob,
    isMinor: isMinor,
    ready: ready,
    state: state,
    promptDob: promptDob,
    guardianConfirm: guardianConfirm,
    _setState: function (s) { state = s; emit(); }
  };
})();
