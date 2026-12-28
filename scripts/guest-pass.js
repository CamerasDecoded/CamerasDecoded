/* guest-pass.js — Guest Pass: enter the Arena during an owner-flipped
   claim window, Pro opens for 72 hours from the first qualifying entry.
   No grants, no jobs: Pro is DERIVED from config/guestPass +
   users/{uid}.guestPassClaimedAt on every load. Switch OFF by default
   (missing/disabled config = invisible, zero gate change). Owner flips
   it in Admin (Guest Pass panel) which writes config/guestPass
   {enabled, startsAt, claimDays:7, passHours:72}. Minor limits are
   age-based (age-gate.js) and unchanged by a pass. */
(function () {
  'use strict';
  if (window.CDGuestPass) return;
  var state = { config: null, windowOpen: false, claimEndsAt: 0, claimedAt: 0, activeUntil: 0, active: false, paidPro: false, ready: false };
  var resolveReady;
  var readyPromise = new Promise(function (r) { resolveReady = r; });

  function tsMs(v) { return v && v.toMillis ? v.toMillis() : (typeof v === 'number' ? v : (v ? Date.parse(v) || 0 : 0)); }
  function evaluate(cfg, claimedAt, now) {
    var out = { windowOpen: false, claimEndsAt: 0, activeUntil: 0, active: false };
    if (!cfg || !cfg.enabled) return out;
    var start = tsMs(cfg.startsAt);
    if (!start) return out;
    var claimMs = (cfg.claimDays || 7) * 864e5;
    var passMs = (cfg.passHours || 72) * 36e5;
    out.claimEndsAt = start + claimMs;
    out.windowOpen = now >= start && now < out.claimEndsAt;
    /* a claim counts only inside its own window; a later campaign's
       startsAt invalidates older claims automatically */
    if (claimedAt >= start && claimedAt < out.claimEndsAt) {
      out.activeUntil = claimedAt + passMs;
      out.active = now < out.activeUntil;
    }
    return out;
  }
  function fmtLeft(ms) {
    ms = Math.max(0, ms);
    var d = Math.floor(ms / 864e5), h = Math.floor(ms % 864e5 / 36e5),
        m = Math.floor(ms % 36e5 / 6e4), s = Math.floor(ms % 6e4 / 1e3);
    var p = function (n) { return String(n).padStart(2, '0'); };
    return (d ? d + 'd ' : '') + p(h) + ':' + p(m) + ':' + p(s);
  }
  function fmtDay(ms) {
    try { return new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', weekday: 'long' }).format(new Date(ms)); }
    catch (e) { return ''; }
  }

  var css = ''
    + '.gp-teaser{border:1px solid rgba(182,255,60,.45);background:rgba(12,16,12,.55);backdrop-filter:blur(18px) saturate(1.2);-webkit-backdrop-filter:blur(18px) saturate(1.2);border-radius:16px;padding:14px 16px;margin:0 0 14px;color:#e6eee2}'
    + '.gp-teaser .gp-t{font-weight:900;letter-spacing:.06em;color:#d8ffa8;font-size:13px;margin-bottom:4px;display:flex;justify-content:space-between;gap:10px}'
    + '.gp-teaser .gp-clock{font-variant-numeric:tabular-nums;color:#b6ff3c;letter-spacing:0}'
    + '.gp-teaser .gp-s{font-size:14px;line-height:1.45}'
    + '.gp-head{font-size:30px;font-weight:900;letter-spacing:-.02em;line-height:1.05;margin:2px 0 6px;color:#fff}'
    + '.gp-band{max-width:560px;margin:18px auto;background:rgba(12,16,12,.55);backdrop-filter:blur(18px) saturate(1.2);-webkit-backdrop-filter:blur(18px) saturate(1.2);border:1px solid rgba(182,255,60,.35);border-radius:26px;padding:24px 22px;color:#f2f7f0;backdrop-filter:blur(18px);box-shadow:0 24px 60px rgba(0,0,0,.45)}'
    + '.gp-row{display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:14px}'
    + '.gp-pass{font-size:11px;letter-spacing:.24em;font-weight:900;color:#b6ff3c}'
    + '.gp-chip{font-variant-numeric:tabular-nums;font-weight:800;font-size:13px;background:rgba(182,255,60,.14);border:1px solid rgba(182,255,60,.4);padding:6px 10px;border-radius:10px;color:#eaffd0}'
    + '.gp-band h2{font-size:34px;line-height:1.05;margin:0 0 12px}'
    + '.gp-band p{font-size:16px;line-height:1.55;color:#e6eee2;margin:0 0 12px}'
    + '.gp-sign{display:flex;justify-content:space-between;align-items:flex-end;margin:16px 0 18px}'
    + '.gp-sig{font-family:Georgia,serif;font-style:italic;font-size:24px}'
    + '.gp-role{font-size:10px;letter-spacing:.24em;color:#aebba9;font-weight:800;margin-top:2px}'
    + '.gp-cyn{width:54px;height:54px;border-radius:50%;object-fit:cover;border:1px solid rgba(182,255,60,.5)}'
    + '.gp-cta{display:block;text-align:center;background:linear-gradient(180deg,#c9ff5e,#8fe81f);color:#0a1405;font-weight:900;letter-spacing:.14em;font-size:15px;padding:17px;border-radius:16px;text-decoration:none;border:0;width:100%;cursor:pointer}'
    + '.gp-sub{text-align:center;font-size:13px;color:#c4d0bf;margin-top:12px}'
    + '.gp-veil{position:fixed;inset:0;z-index:10001;background:rgba(2,4,2,.82);display:flex;align-items:center;justify-content:center;padding:18px}'
    + '.gp-veil .gp-band{margin:0;width:100%}'
    /* motion out-of-focus city bokeh gradients (open-duels language):
       drifting blurred light orbs, no photo strip, no entered frame */
    + '.gp-band,.gp-teaser{position:relative;overflow:hidden;isolation:isolate}'
    + '.gp-band::before,.gp-teaser::before{content:"";position:absolute;inset:-40%;z-index:-1;background:url(/images/guest-pass-operators.webp?v=20261227a) center 40%/cover;filter:brightness(.72) saturate(.95);opacity:.62;'
    + 'radial-gradient(circle at 18% 30%,rgba(182,255,60,.34),transparent 26%),'
    + 'radial-gradient(circle at 82% 18%,rgba(64,224,208,.26),transparent 24%),'
    + 'radial-gradient(circle at 68% 78%,rgba(255,196,64,.20),transparent 22%),'
    + 'radial-gradient(circle at 30% 88%,rgba(120,90,255,.22),transparent 26%),'
    + 'radial-gradient(ellipse at 50% 30%,rgba(141,235,0,.16),transparent 55%);'
    + 'animation:gpDrift 18s ease-in-out infinite alternate}'
    + '@keyframes gpBokeh{from{transform:translate(-3%,-2%) scale(1)}to{transform:translate(3%,3%) scale(1.12)}}'
    + '@keyframes gpDrift{from{transform:scale(1.02)}to{transform:scale(1.09) translateY(-6px)}}'
    + '.gp-band::after,.gp-teaser::after{content:"";position:absolute;inset:-40%;z-index:-1;pointer-events:none;'
    + 'background:linear-gradient(180deg,rgba(4,4,6,.88) 0%,rgba(4,4,6,.45) 26%,rgba(4,4,6,0) 52%),linear-gradient(0deg,rgba(4,4,6,.94) 0%,rgba(4,4,6,.55) 30%,rgba(4,4,6,0) 58%),radial-gradient(circle at 20% 30%,rgba(182,255,60,.16),transparent 32%),radial-gradient(circle at 85% 75%,rgba(64,224,208,.12),transparent 30%);'
    + 'animation:gpBokeh 16s ease-in-out infinite alternate}'
    + '@media(prefers-reduced-motion:reduce){.gp-band::before,.gp-teaser::before,.gp-band::after,.gp-teaser::after{animation:none}}';
  function injectCss() {
    if (document.getElementById('gp-css')) return;
    var s = document.createElement('style'); s.id = 'gp-css'; s.textContent = css;
    document.head.appendChild(s);
  }
  var tickers = [];
  function tickAll() {
    tickers.forEach(function (t) { t.el.textContent = fmtLeft(t.until - Date.now()); });
  }
  setInterval(tickAll, 1000);

  function renderSlots() {
    injectCss();
    var show = state.windowOpen && !state.active && !state.paidPro;
    document.querySelectorAll('[data-gp-teaser]').forEach(function (slot) {
      if (!show) { slot.innerHTML = ''; return; }
      slot.innerHTML = '<div class="gp-teaser"><div class="gp-t"><span>GUEST PASS</span>'
        + '<span class="gp-clock" data-gp-clock></span></div>'
        + '<div class="gp-head">Enter tonight.<br><span style="color:#b6ff3c">72 hours of Pro.</span> On us.</div>'
        + '<div class="gp-s">Seal one entry and the full house opens \u2014 complete Field Manual, Pro lessons, everything. <b>No card. No obligation.</b> Claim by ' + fmtDay(state.claimEndsAt) + '.</div></div>';
      tickers.push({ el: slot.querySelector('[data-gp-clock]'), until: state.claimEndsAt });
    });
    document.querySelectorAll('[data-gp-band]').forEach(function (slot) {
      var remain = state.activeUntil - Date.now();
      var expired = !state.active && state.activeUntil > 0 && !state.paidPro;
      var dismissed = false;
      try { dismissed = !!localStorage.getItem('gp_expired_' + state.claimedAt); } catch (e) {}
      if (state.active && !state.paidPro && remain <= 48 * 36e5) {
        var last6 = remain <= 6 * 36e5;
        slot.innerHTML = '<div class="gp-band"><div class="gp-row"><span class="gp-pass">GUEST PASS \u00b7 '
          + (last6 ? 'FINAL HOURS' : '48 HOURS LEFT') + '</span><span class="gp-chip" data-gp-clock></span></div>'
          + (last6
            ? '<h2>Keep the house open.</h2><p>Your Guest Pass ends soon. <b>Annual Pro is $119</b> \u2014 the Camera Confidence Guide included, Founding 200 door open while spots last. We\u2019d love for you to stay with us. Either way, your proof, your entries, and tonight\u2019s Arena are yours to keep.</p>'
              + '<a class="gp-cta" href="/pro-checkout.html">GO PRO \u00b7 $119/YEAR</a>'
              + '<div class="gp-sub">Or weekly at $4.99 \u00b7 <a href="/pro-checkout.html" style="color:#b6ff3c">see plans</a></div>'
            : '<h2>Your proof is building.</h2><p>Two days of Pro left. Enter tonight, vote blind, open the full Manual \u2014 <b>make the pass leave proof behind</b> on your profile.</p>'
              + '<a class="gp-cta" href="/missions.html">ENTER TONIGHT\u2019S ARENA</a>'
              + '<div class="gp-sub">Entries close 7 PM CST \u00b7 Winner named 11 PM CST</div>')
          + '</div>';
        tickers.push({ el: slot.querySelector('[data-gp-clock]'), until: state.activeUntil });
        return;
      }
      if (expired && !dismissed) {
        slot.innerHTML = '<div class="gp-band"><div class="gp-row"><span class="gp-pass">GUEST PASS ENDED</span></div>'
          + '<h2>The doors are Pro again.</h2>'
          + '<p>Nothing you earned is locked away \u2014 your entries, proof, and free loop stay yours. Pro doors simply ask again: <b>annual $119 first</b>, guide included, Founding 200 while spots last.</p>'
          + '<a class="gp-cta" href="/pro-checkout.html">GO PRO \u00b7 $119/YEAR</a>'
          + '<div class="gp-sub">Or weekly at $4.99 \u00b7 <button type="button" data-gp-dismiss style="background:none;border:0;color:#c4d0bf;text-decoration:underline;cursor:pointer;font:inherit">Dismiss</button></div></div>';
        var btn = slot.querySelector('[data-gp-dismiss]');
        if (btn) btn.addEventListener('click', function () {
          try { localStorage.setItem('gp_expired_' + state.claimedAt, '1'); } catch (e) {}
          slot.innerHTML = '';
        });
        return;
      }
      if (!show) { slot.innerHTML = ''; return; }
      slot.innerHTML = '<div class="gp-band"><div class="gp-row"><span class="gp-pass">GUEST PASS \u00b7 7-DAY CLAIM WINDOW</span>'
        + '<span class="gp-chip" data-gp-clock></span></div>'
        + '<h2>Be our guest.</h2>'
        + '<p>I built Cameras Decoded for mirrorless owners who are done guessing. It stays independent because operators support it.</p>'
        + '<p><b>Enter the Arena any night this week</b> and Pro opens for 72 hours from your entry. No card. No obligation. See what proof feels like.</p>'
        + '<div class="gp-sign"><div><div class="gp-sig">MD Washington</div><div class="gp-role">FOUNDER \u00b7 SIGNAL KEEPER</div></div>'
        + '<img class="gp-cyn" src="/cynetis-avatar.png" alt="Cynetis-7"></div>'
        + '<a class="gp-cta" href="/missions.html">ENTER TONIGHT\u2019S ARENA</a>'
        + '<div class="gp-sub">Entries close 7 PM CST \u00b7 Winner named 11 PM CST \u00b7 Transmitted by Cynetis-7</div></div>';
      tickers.push({ el: slot.querySelector('[data-gp-clock]'), until: state.claimEndsAt });
    });
    tickAll();
  }

  function showReveal() {
    injectCss();
    var veil = document.createElement('div');
    veil.className = 'gp-veil'; veil.setAttribute('role', 'dialog'); veil.setAttribute('aria-label', 'Guest Pass active');
    veil.innerHTML = '<div class="gp-band"><div class="gp-row"><span class="gp-pass">ENTRY SEALED \u00b7 GUEST PASS ACTIVE</span>'
      + '<span class="gp-chip" data-gp-clock></span></div>'
      + '<h2>You\u2019re our guest.</h2>'
      + '<p>Your frame is on the wall, name sealed. <b>Pro is open to you for the next 72 hours</b> \u2014 the full Field Manual, every lab, the business tools.</p>'
      + '<p>Vote blind at 7 PM CST. Winner named 11 PM CST. Make the three days count.</p>'
      + '<div class="gp-sign"><div><div class="gp-sig">MD Washington</div><div class="gp-role">FOUNDER \u00b7 SIGNAL KEEPER</div></div>'
      + '<img class="gp-cyn" src="/cynetis-avatar.png" alt="Cynetis-7"></div>'
      + '<button class="gp-cta" type="button">SEE TONIGHT\u2019S WALL</button>'
      + '<div class="gp-sub">Transmitted by Cynetis-7</div></div>';
    document.body.appendChild(veil);
    tickers.push({ el: veil.querySelector('[data-gp-clock]'), until: state.activeUntil });
    tickAll();
    veil.querySelector('button').addEventListener('click', function () { veil.remove(); });
    veil.addEventListener('click', function (e) { if (e.target === veil) veil.remove(); });
  }

  function applyTier() {
    if (state.active && window.USER && window.USER.isLoggedIn && !state.paidPro) {
      window.USER.tier = 'pro';
      window.USER.guestPassUntil = state.activeUntil;
      try { sessionStorage.setItem('user_state', JSON.stringify(window.USER)); } catch (e) {}
    }
  }

  function refresh() {
    return new Promise(function (resolve) {
      var tries = 0;
      (function wait() {
        if (typeof firebase !== 'undefined' && firebase.auth && firebase.firestore) return go();
        if (++tries > 50) { state.ready = true; resolveReady(state); return resolve(state); }
        setTimeout(wait, 100);
      })();
      function go() {
        var db = firebase.firestore();
        db.collection('config').doc('guestPass').get().then(function (snap) {
          state.config = snap.exists ? snap.data() : null;
          var user = firebase.auth().currentUser;
          if (!user) return finish(0, false);
          return db.collection('users').doc(user.uid).get().then(function (us) {
            var d = us.exists ? us.data() : {};
            finish(tsMs(d.guestPassClaimedAt), String(d.tier || '').toLowerCase() === 'pro');
          });
        }).catch(function () { finish(0, false); });
      }
      function finish(claimedAt, paidPro) {
        state.claimedAt = claimedAt; state.paidPro = paidPro;
        var ev = evaluate(state.config, claimedAt, Date.now());
        state.windowOpen = ev.windowOpen; state.claimEndsAt = ev.claimEndsAt;
        state.activeUntil = ev.activeUntil; state.active = ev.active;
        state.ready = true;
        applyTier(); renderSlots();
        window.dispatchEvent(new CustomEvent('guestPassReady', { detail: state }));
        resolveReady(state); resolve(state);
      }
    });
  }

  /* Called by missions.html after an entry seals. First qualifying
     entry stamps the claim; later entries never extend it. */
  function onEntrySealed() {
    return readyPromise.then(function () {
      if (state.paidPro || state.active) return state;
      if (!state.windowOpen) return state;
      var user = firebase.auth().currentUser;
      if (!user) return state;
      var now = Date.now();
      return firebase.firestore().collection('users').doc(user.uid)
        .update({ guestPassClaimedAt: firebase.firestore.FieldValue.serverTimestamp() })
        .then(function () {
          state.claimedAt = now;
          var ev = evaluate(state.config, now, now);
          state.activeUntil = ev.activeUntil; state.active = ev.active;
          applyTier(); renderSlots(); showReveal();
          return state;
        }).catch(function () { return state; });
    });
  }

  window.CDGuestPass = {
    state: state, ready: readyPromise, refresh: refresh,
    onEntrySealed: onEntrySealed, evaluate: evaluate,
    isActive: function () { return !!state.active; }
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', refresh);
  else refresh();
})();
