// birthday-sting.js — private birthday transmission (owner, 2026-12-27).
// Dashboard first-open only. Uses month/day from the private
// dateOfBirth; the year and age are never shown, nothing is posted
// publicly or to Signal. Feb 29 birthdays celebrate Feb 28 in
// non-leap years. XP gift is once per calendar year, transaction-
// guarded. Settings opt-out: users/{uid}.birthdayStingOptOut.
(function () {
  'use strict';
  var XP_GIFT = 25;

  function parseDob(s) {
    if (typeof s !== 'string') return null;
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s.trim());
    if (!m) return null;
    return { y: +m[1], mo: +m[2], d: +m[3] };
  }
  function isLeap(y) { return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0; }
  // Is `now` (local) this person's birthday celebration day?
  function isBirthdayToday(dob, now) {
    var p = parseDob(dob); if (!p) return false;
    now = now || new Date();
    var mo = now.getMonth() + 1, d = now.getDate();
    if (p.mo === 2 && p.d === 29 && !isLeap(now.getFullYear())) return mo === 2 && d === 28;
    return mo === p.mo && d === p.d;
  }
  function turningAge(dob, now) {
    var p = parseDob(dob); if (!p) return null;
    now = now || new Date();
    return isBirthdayToday(dob, now) ? now.getFullYear() - p.y : null;
  }
  function todayKey(now) {
    now = now || new Date();
    return now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
  }

  function whenClear(fn) {
    // Queue behind the boot veil and any other sting already up.
    var tries = 0;
    (function check() {
      var veil = document.getElementById('cdBootVeil');
      var crush = document.querySelector('#crushSting.on');
      var badge = document.querySelector('.badge-sting.on, #badgeSting.on');
      var ageModal = document.getElementById('cdAgeGate');
      if (!veil && !crush && !badge && !ageModal) { fn(); return; }
      if (++tries > 120) return; // give up quietly after ~60s
      setTimeout(check, 500);
    })();
  }

  function showSting(name, turning18, xpAwarded) {
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var wrap = document.createElement('div');
    wrap.id = 'cdBirthdaySting';
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-modal', 'true');
    wrap.setAttribute('aria-label', 'Birthday transmission');
    wrap.style.cssText = 'position:fixed;inset:0;z-index:100001;background:radial-gradient(ellipse at 50% 30%,rgba(141,235,0,.16),transparent 60%),#040406;' +
      'display:flex;align-items:center;justify-content:center;padding:24px;box-sizing:border-box;color:#e8f0e4;font-family:system-ui,sans-serif;text-align:center;' +
      (reduce ? '' : 'opacity:0;transition:opacity .45s ease;');
    var first = (name || '').trim().split(/\s+/)[0];
    var headline = turning18 ? 'The adult doors are open' : 'Happy birthday' + (first ? ', ' + first : '');
    var body = turning18
      ? 'Transmission from Cynetis-7: today the limits lift. Booking, Hire, private rooms, and instructor and partner doors are open to you now. Your proof already counts — go use it.'
      : 'Transmission from Cynetis-7: another year behind the lens. ' +
        (xpAwarded ? 'A birthday gift of +' + XP_GIFT + ' XP is banked. ' : '') +
        'Tonight the Arena judges blind, same as always — make this year\'s first frame count.';
    wrap.innerHTML =
      '<div style="max-width:420px;width:100%;">' +
      '<img src="/cynetis-7-character.png" alt="" style="width:96px;height:96px;border-radius:50%;object-fit:cover;object-position:center 18%;border:2px solid rgba(141,235,0,.5);">' +
      '<p style="margin:18px 0 6px;font-size:12px;letter-spacing:.22em;color:#8deb00;font-weight:800;">BIRTHDAY TRANSMISSION</p>' +
      '<h2 style="margin:0 0 12px;font-size:28px;line-height:1.15;"></h2>' +
      '<p style="margin:0 auto;line-height:1.65;color:#b9c4b2;font-size:15px;max-width:360px;"></p>' +
      '<a href="/missions.html" style="display:block;margin-top:24px;padding:15px;border-radius:12px;background:#8deb00;color:#0a0f05;font-weight:800;font-size:15px;text-decoration:none;">Enter tonight\'s Arena</a>' +
      '<button type="button" id="cdBirthdayClose" style="display:block;width:100%;margin-top:10px;padding:12px;border:1px solid rgba(255,255,255,.25);border-radius:12px;background:transparent;color:#e8f0e4;font-size:14px;cursor:pointer;">Back to dashboard</button>' +
      '</div>';
    wrap.querySelector('h2').textContent = headline;
    wrap.querySelectorAll('p')[1].textContent = body;
    document.body.appendChild(wrap);
    if (!reduce) requestAnimationFrame(function () { wrap.style.opacity = '1'; });
    try { if (window.CDSfx) window.CDSfx.play('chapter'); } catch (e) {}
    try { if (window.CDHaptics) window.CDHaptics.success(); } catch (e) {}
    function close() { wrap.remove(); }
    wrap.querySelector('#cdBirthdayClose').addEventListener('click', close);
    document.addEventListener('keydown', function esc(e) {
      if (e.key === 'Escape') { close(); document.removeEventListener('keydown', esc); }
    });
  }

  function awardOnce(db, uid, year) {
    var ref = db.collection('users').doc(uid);
    var F = firebase.firestore.FieldValue;
    var tk = todayKey();
    return db.runTransaction(function (tx) {
      return tx.get(ref).then(function (doc) {
        var d = doc.exists ? doc.data() : {};
        if (d.birthdayXpYear === year) return false;
        var fresh = d.xpTodayDate === tk;
        var write = {
          birthdayXpYear: year,
          totalPoints: F.increment(XP_GIFT),
          recentActivity: F.arrayUnion({ type: 'birthday_gift', xp: XP_GIFT, at: new Date().toISOString() }),
          lastActivityDate: tk, lastActiveDate: tk, lastStreakDate: tk, lastXpDate: tk
        };
        if (fresh) write.xpToday = F.increment(XP_GIFT);
        else { write.xpToday = XP_GIFT; write.dailyXp = XP_GIFT; write.xpTodayDate = tk; }
        write['xpByDay.' + tk] = F.increment(XP_GIFT);
        tx.set(ref, write, { merge: true });
        return true;
      });
    });
  }

  function boot() {
    if (typeof firebase === 'undefined' || !firebase.auth || !firebase.firestore) return;
    firebase.auth().onAuthStateChanged(function (user) {
      if (!user) return;
      var db = firebase.firestore();
      db.collection('users').doc(user.uid).get().then(function (doc) {
        if (!doc.exists) return;
        var d = doc.data();
        var now = new Date();
        var year = now.getFullYear();
        if (d.birthdayStingOptOut === true) return;
        if (!isBirthdayToday(d.dateOfBirth, now)) return;
        if (d.birthdayStingSeenYear === year) return;
        var turning18 = turningAge(d.dateOfBirth, now) === 18;
        // Mark seen + award XP once; sting shows regardless of award race.
        awardOnce(db, user.uid, year).then(function (awarded) {
          return db.collection('users').doc(user.uid).set(
            { birthdayStingSeenYear: year }, { merge: true }).then(function () { return awarded; });
        }).catch(function () { return false; }).then(function (awarded) {
          whenClear(function () { showSting(d.displayName || d.name || '', turning18, awarded); });
        });
      }).catch(function () {});
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

  window.CDBirthday = {
    isBirthdayToday: isBirthdayToday,
    turningAge: turningAge,
    showSting: showSting,
    XP_GIFT: XP_GIFT
  };
})();
