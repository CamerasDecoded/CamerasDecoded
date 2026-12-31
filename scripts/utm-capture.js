/* UTM tracking (2026-12-28): first-touch capture, account stamp, funnel counters.
   Landing with utm_* saves the tag (first touch wins, so the post that brought
   them keeps credit), counts one click per visitor per day per campaign, and
   stamps users/{uid}.utm at signup. Entries/Pro/guide/founding increment the
   same campaign counter doc. Every write fails soft: until the utmCampaigns
   rules are pasted, counters silently no-op and nothing blocks the page.
   2026-12-30: loaded on landing, blog articles, snapshot cards, signup/login
   too — surfaces without Firebase (blog) queue counter bumps in localStorage
   and flush them on the next page that has Firebase; a short poll covers
   script order (this file before firebase-init) on the pages that do. */
(function () {
  'use strict';
  var KEY = 'cd_utm', CLICK_KEY = 'cd_utm_clicks', PENDING_KEY = 'cd_utm_pending';
  function clean(v) { return String(v || '').toLowerCase().replace(/[^a-z0-9._-]/g, '-').slice(0, 64); }
  function read() { try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { return null; } }
  function db() {
    try {
      if (window.db) return window.db;
      if (window.firebase && firebase.apps && firebase.apps.length && firebase.firestore) return firebase.firestore();
    } catch (e) {}
    return null;
  }
  function docId(u) { return [u.source, u.medium, u.campaign, u.content || '-'].join('|'); }
  function writeBump(d, u, field, by) {
    try {
      var inc = firebase.firestore.FieldValue.increment(by || 1);
      var patch = { source: u.source, medium: u.medium, campaign: u.campaign, content: u.content || '', term: u.term || '',
        updatedAt: firebase.firestore.FieldValue.serverTimestamp() };
      patch[field] = inc;
      d.collection('utmCampaigns').doc(docId(u)).set(patch, { merge: true }).catch(function () {});
    } catch (e) {}
  }
  function bump(u, field, by) {
    if (!u || !u.campaign) return;
    var d = db();
    if (d) { writeBump(d, u, field, by); return; }
    // No Firebase on this surface (blog articles): queue for the next page that has it.
    try {
      var pending = JSON.parse(localStorage.getItem(PENDING_KEY) || '[]');
      if (pending.length < 50) { pending.push({ u: u, field: field, by: by || 1 }); localStorage.setItem(PENDING_KEY, JSON.stringify(pending)); }
    } catch (e) {}
  }
  function flushPending() {
    var d = db(); if (!d) return false;
    try {
      var pending = JSON.parse(localStorage.getItem(PENDING_KEY) || '[]');
      if (pending.length) {
        localStorage.removeItem(PENDING_KEY);
        pending.forEach(function (p) { if (p && p.u && p.field) writeBump(d, p.u, p.field, p.by); });
      }
    } catch (e) {}
    return true;
  }
  // Capture on landing.
  try {
    var q = new URLSearchParams(location.search);
    if (q.get('utm_campaign') || q.get('utm_source')) {
      var tag = { source: clean(q.get('utm_source')) || 'direct', medium: clean(q.get('utm_medium')) || 'none',
        campaign: clean(q.get('utm_campaign')) || 'untagged', content: clean(q.get('utm_content')),
        term: clean(q.get('utm_term')), landing: location.pathname, at: Date.now() };
      if (!read()) { try { localStorage.setItem(KEY, JSON.stringify(tag)); } catch (e) {} }
      // One click per visitor per day per campaign (refreshes do not inflate).
      var today = new Date().toISOString().slice(0, 10), seen = {};
      try { seen = JSON.parse(localStorage.getItem(CLICK_KEY) || '{}'); } catch (e) {}
      var ck = docId(tag) + '|' + today;
      if (!seen[ck]) { seen[ck] = 1; try { localStorage.setItem(CLICK_KEY, JSON.stringify(seen)); } catch (e) {}
        bump(tag, 'clicks'); bump(tag, 'visitors'); }
    }
  } catch (e) {}
  // Stamp the account once, count the signup once.
  function stamp(user) {
    var u = read(); if (!u || !user) return;
    var d = db(); if (!d) return;
    d.collection('users').doc(user.uid).get().then(function (snap) {
      var data = snap.exists ? (snap.data() || {}) : {};
      if (data.utm) return;
      return d.collection('users').doc(user.uid).set({ utm: u }, { merge: true }).then(function () { bump(u, 'signups'); });
    }).catch(function () {});
  }
  var authBound = false;
  function bindAuth() {
    if (authBound) return true;
    try {
      if (window.firebase && firebase.apps && firebase.apps.length && firebase.auth) {
        firebase.auth().onAuthStateChanged(function (user) { if (user) stamp(user); });
        authBound = true;
      }
    } catch (e) {}
    return authBound;
  }
  // Firebase may init after this script (or never, on blog): poll briefly.
  var tries = 0;
  (function poll() {
    var flushed = flushPending(), bound = bindAuth();
    if ((flushed && bound) || ++tries > 20) return;
    setTimeout(poll, 500);
  })();
  window.CDUTM = {
    tag: read,
    event: function (name, by) { bump(read(), name, by); },
    pro: function (plan) {
      var prices = { weekly: 499, monthly: 1499, annual: 11900 };
      bump(read(), 'pro'); bump(read(), 'pro_' + clean(plan || 'unknown'));
      if (prices[plan]) bump(read(), 'revenueCents', prices[plan]);
    }
  };
})();
