/* Cameras Decoded — snapshot card renderer.
 *
 * Two entry points:
 *  1. Card pages (snapshot-library/*.html): auto-injects a "RENDER MY CARD"
 *     button that scrapes the page's values and renders the personalized card.
 *  2. Builder (snapshot-library/create.html): calls window.SnapshotCard.render(data)
 *     with user-supplied values for a from-scratch card.
 *
 * Draws the approved Canva-template card on canvas, plays the 3-second render
 * animation (tap to skip, reduced-motion safe), offers Replay + Save PNG.
 * Self-contained: injects its own CSS + the repo's Open Sans (same file the
 * build-time compositor uses, so canvas metrics match exactly).
 *
 * Card copy is condensed for the small template slots (the full prose stays
 * on the page): shutter keeps the speed token, ISO keeps the Auto ceiling,
 * white balance keeps the Kelvin number. Long values shrink/wrap to fit. */
(function () {
  'use strict';

  var FONT_FAM = '"Open Sans"';
  var FONT_URL = '/media/fonts/opensans.ttf';
  var TEMPLATE_URL = '/media/snapshot-card-template.jpg';
  var FW = 1206, FH = 2144;          // template size (approved formula coords)
  var WHITE = '#f5f5f5', GREEN = '#9fe870';

  /* ---------------- value scraping (card pages) ---------------- */
  var LABEL_MAP = {
    'Recommended Mode': 'mode', 'Shutter Speed': 'shutter', 'Aperture': 'aperture',
    'ISO': 'iso', 'Focus Mode': 'focus', 'Drive Mode': 'drive', 'White Balance': 'wb'
  };
  var LIGHTINGS = ['Bright Natural', 'Golden Hour', 'Indoor Artificial', 'Low Light', 'Overcast'];
  var SCENARIOS = ['Event', 'Portrait', 'Real Estate', 'Sports', 'Street'];
  var DANGLERS = { a: 1, an: 1, the: 1, at: 1, to: 1, of: 1, in: 1, on: 1, and: 1, or: 1, for: 1, with: 1, as: 1, by: 1, from: 1 };

  function parseH1(h1) {
    var t = (h1 || '').replace(/\s+Settings\s*$/i, '').trim();
    var lighting = '', scenario = '', i;
    for (i = 0; i < LIGHTINGS.length; i++) {
      if (t.slice(-LIGHTINGS[i].length) === LIGHTINGS[i]) { lighting = LIGHTINGS[i]; t = t.slice(0, -lighting.length).trim(); break; }
    }
    for (i = 0; i < SCENARIOS.length; i++) {
      if (t.slice(-SCENARIOS[i].length) === SCENARIOS[i]) { scenario = SCENARIOS[i]; t = t.slice(0, -scenario.length).trim(); break; }
    }
    return { camera: t, scenario: scenario, lighting: lighting };
  }

  // Condense verbose library values to their essential setting for the card.
  function compactShutter(t) {
    return t.split(' \u2014 ')[0].split(' (')[0].replace(/\s+minimum$/, '').trim();
  }
  function compactIso(t) {
    var m = t.match(/(?:cap(?: at)?|ceiling)\s+(\d+)/i);
    if (/auto/i.test(t) && m) return 'Auto \u00b7 ' + m[1] + ' max';
    if (/auto/i.test(t)) return 'Auto';
    return t.replace(/^ISO\s+/i, '').trim();
  }
  function compactWb(t) {
    var m = t.match(/(\d+K)/);
    return m ? m[1] : t.trim();
  }
  function compactAperture(t) {
    // strip "(group)" qualifiers; split alternatives only on spaced slashes
    // ("f/2.8–f/4 (group) / f/1.4–f/2 (singles)" -> "f/2.8–f/4 / f/1.4–f/2")
    // so the f-stop slashes in "f/1.8" are never treated as separators.
    t = t.replace(/\s*\([^)]*\)/g, '');
    return t.split(/\s+\/\s+/).map(function (s) { return s.trim(); }).filter(Boolean).join(' / ');
  }
  function compactKeyNote(t) {
    var words = t.split('. ')[0].split(/\s+/).slice(0, 32);
    while (words.length > 1 && DANGLERS[words[words.length - 1].toLowerCase().replace(/[^a-z]/g, '')]) words.pop();
    return words.join(' ') + '\u2026';
  }

  function scrape() {
    var h1 = document.querySelector('h1');
    var meta = parseH1(h1 ? h1.textContent : '');
    var labels = document.querySelectorAll('.settings-grid .label');
    var values = document.querySelectorAll('.settings-grid .value');
    var v = {
      camera: meta.camera, scenario: meta.scenario, lighting: meta.lighting,
      mode: '', shutter: '', aperture: '', iso: '', focus: '', drive: '', wb: '',
      key_note: '', inner_note: '', slug: ''
    };
    Array.prototype.forEach.call(labels, function (l, i) {
      var key = LABEL_MAP[l.textContent.trim()];
      if (key && values[i]) v[key] = values[i].textContent.trim();
    });
    v.shutter = compactShutter(v.shutter);
    v.aperture = compactAperture(v.aperture);
    v.iso = compactIso(v.iso);
    v.wb = compactWb(v.wb);
    var keyP = null;
    Array.prototype.forEach.call(document.querySelectorAll('h2'), function (h) {
      if (/key setting/i.test(h.textContent)) {
        var p = h.nextElementSibling;
        if (p && p.tagName === 'P') keyP = p;
      }
    });
    if (keyP) v.key_note = compactKeyNote(keyP.textContent.trim());
    var inner = document.querySelector('.inner-signal p');
    if (inner) v.inner_note = inner.textContent.trim().replace(/^["\u201c\u201d]+|["\u201c\u201d]+$/g, '');
    try {
      var cam = localStorage.getItem('cd_camera');
      if (cam) v.camera = cam;   // stamp the user's own body
    } catch (e) {}
    v.slug = (location.pathname.split('/').pop() || 'card').replace(/\.html$/, '');
    v.preset = true;   // a library card: rendering it saves it to the collection
    return v;
  }

  // Normalize builder-supplied data into the card value shape.
  function normalizeData(d) {
    d = d || {};
    function s(k) { return (d[k] == null ? '' : String(d[k])).trim(); }
    function setting(k) { var x = s(k); return x || '\u2014'; }
    return {
      camera: s('camera'), scenario: s('scenario'), lighting: s('lighting'),
      mode: setting('mode'), shutter: setting('shutter'), aperture: setting('aperture'),
      iso: setting('iso'), focus: setting('focus'), drive: setting('drive'), wb: setting('wb'),
      key_note: s('key_note'), inner_note: s('inner_note'),
      slug: s('slug') || 'custom',
      preset: false    // builder card: no library entry to save to
    };
  }

  /* ---------------- card drawing (mirrors render.py) ---------------- */
  function ascentFor(px) { return px * 43 / 40; }
  function descentFor(px) { return px * 12 / 40; }

  function wrapText(ctx, text, px, maxW) {
    ctx.font = px + 'px ' + FONT_FAM;
    // Split first: break unbreakable runs (long words/URLs) so they can wrap
    // instead of overflowing their slot.
    var words = [];
    text.split(/\s+/).forEach(function (w) {
      if (!w || ctx.measureText(w).width <= maxW) { if (w) words.push(w); return; }
      var part = '';
      for (var i = 0; i < w.length; i++) {
        var t = part + w[i];
        if (ctx.measureText(t).width > maxW) { words.push(part); part = w[i]; }
        else part = t;
      }
      if (part) words.push(part);
    });
    var lines = [], cur = '';
    words.forEach(function (w) {
      var t = (cur + ' ' + w).trim();
      if (ctx.measureText(t).width <= maxW) cur = t;
      else { if (cur) lines.push(cur); cur = w; }
    });
    if (cur) lines.push(cur);
    return lines;
  }
  // Draws the full card at scale S into ctx. Returns value rects (full-res coords).
  function drawCard(ctx, S, v) {
    var rects = [];
    ctx.save();
    ctx.scale(S, S);
    ctx.fillStyle = WHITE;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';

    function box(x, yTop, w, px) {
      rects.push({ x: x, y: yTop, w: w, h: ascentFor(px) + descentFor(px) });
    }
    function text(t, x, yTop, px) {
      ctx.font = px + 'px ' + FONT_FAM;
      var w = ctx.measureText(t).width;
      ctx.fillText(t, x, yTop + ascentFor(px));
      box(x, yTop, w, px);
      return w;
    }
    // Lay out a left-column field: split alternatives on " / ", wrap each
    // piece at 30px; shrink a piece to a single line (min 18px) when it
    // can't wrap cleanly. Returns [{line, px}], capped at 3 lines.
    function widest(lines, px) {
      ctx.font = px + 'px ' + FONT_FAM;
      var w = 0;
      lines.forEach(function (ln) { w = Math.max(w, ctx.measureText(ln).width); });
      return w;
    }
    function layoutField(t, maxW) {
      var out = [];
      t.split(' / ').forEach(function (seg) {
        seg = seg.trim();
        if (!seg) return;
        var lines = wrapText(ctx, seg, 30, maxW);
        if (lines.length <= 2 && widest(lines, 30) <= maxW) {
          lines.forEach(function (ln) { out.push({ line: ln, px: 30 }); });
          return;
        }
        var px = 30;
        ctx.font = px + 'px ' + FONT_FAM;
        while (ctx.measureText(seg).width > maxW && px > 18) {
          px -= 2;
          ctx.font = px + 'px ' + FONT_FAM;
        }
        if (ctx.measureText(seg).width <= maxW) { out.push({ line: seg, px: px }); return; }
        wrapText(ctx, seg, 18, maxW).slice(0, 3).forEach(function (ln) { out.push({ line: ln, px: 18 }); });
      });
      return out.slice(0, 3);
    }
    function drawField(t, x, yTop, maxW, lineStep) {
      var y = yTop;
      layoutField(t, maxW).forEach(function (it) {
        text(it.line, x, y, it.px);
        y += lineStep;
      });
    }
    // Fit a single line, shrinking to minPx, then ellipsis-truncating so the
    // value can never overflow its slot.
    function fitSingle(t, x, yTop, maxW, basePx, minPx, rightEdge) {
      var px = basePx;
      ctx.font = px + 'px ' + FONT_FAM;
      while (ctx.measureText(t).width > maxW && px > minPx) {
        px -= 2;
        ctx.font = px + 'px ' + FONT_FAM;
      }
      if (ctx.measureText(t).width > maxW) {
        while (t.length > 0 && ctx.measureText(t + '\u2026').width > maxW) t = t.slice(0, -1);
        t = t + '\u2026';
      }
      var w = ctx.measureText(t).width;
      text(t, rightEdge ? rightEdge - w : x, yTop, px);
    }

    // Top fields: baseline-locked to labels, left-aligned x=640. Shrink to
    // 36/32px, then ellipsis-truncate — values never invade the Cynetis-7 art.
    var tops = [['camera', 145], ['scenario', 295], ['lighting', 433]];
    tops.forEach(function (pair) {
      var t = v[pair[0]] || '', y = pair[1], px = 40;
      ctx.font = px + 'px ' + FONT_FAM;
      var w = ctx.measureText(t).width;
      if (640 + w > 990) { px = 36; ctx.font = px + 'px ' + FONT_FAM; w = ctx.measureText(t).width; }
      if (640 + w > 990) { px = 32; ctx.font = px + 'px ' + FONT_FAM; w = ctx.measureText(t).width; }
      if (640 + w > 990) {
        while (t.length > 0 && 640 + ctx.measureText(t + '\u2026').width > 990) t = t.slice(0, -1);
        t = t + '\u2026';
      }
      text(t, 640, y, px);
    });

    // settings: left column wraps in its lane; right column fits its slot
    fitSingle(v.shutter, 0, 768, 480, 30, 18, 1195);          // right-aligned
    text(v.iso, 945, 898, 30);
    fitSingle(v.drive, 1035, 1058, 155, 30, 18);              // 1035 -> 1190
    drawField(v.mode, 445, 768, 140, 38);
    drawField(v.aperture, 445, 898, 140, 38);
    drawField(v.focus, 445, 1028, 140, 38);
    text(v.wb, 445, 1178, 30);

    // key setting note
    var y = 1400, px = 28;
    wrapText(ctx, v.key_note, px, 950).forEach(function (ln) { text(ln, 120, y, px); y += 42; });

    // inner signal note: centered, quoted
    y = 1850; px = 30;
    ctx.font = px + 'px ' + FONT_FAM;
    ctx.textAlign = 'center';
    wrapText(ctx, '\u201c' + v.inner_note + '\u201d', px, 900).forEach(function (ln) {
      var w = ctx.measureText(ln).width;
      ctx.fillText(ln, FW / 2, y + ascentFor(px));
      box(FW / 2 - w / 2, y, w, px);
      y += 46;
    });
    ctx.textAlign = 'left';

    ctx.restore();
    return rects;
  }

  /* ---------------- styles ---------------- */
  var css = [
    '@font-face{font-family:"Open Sans";src:url("' + FONT_URL + '") format("truetype");font-display:swap}',
    '.snr-render-btn{display:block;width:100%;margin:20px 0 6px;padding:16px;border:1px solid rgba(141,235,0,.55);',
    ' border-radius:12px;background:rgba(141,235,0,.07);color:#eaffd0;font-family:"Space Mono",monospace;',
    ' font-size:13px;letter-spacing:.12em;cursor:pointer;text-align:center}',
    '.snr-render-btn:active{transform:scale(.98)}',
    '.snr-overlay{position:fixed;inset:0;background:rgba(2,3,2,.97);z-index:10002;display:flex;flex-direction:column;',
    ' align-items:center;justify-content:flex-start;padding:26px 16px 40px;overflow-y:auto}',
    '.snr-stage{position:relative;width:min(74vw,330px);aspect-ratio:1206/2144;border:1px solid #1c2b12;border-radius:10px;',
    ' overflow:hidden;background:#000;box-shadow:0 0 60px rgba(141,235,0,.07)}',
    '.snr-stage canvas{width:100%;height:100%;display:block}',
    '.snr-hud{width:min(74vw,330px);margin-top:14px;background:#050705;border:1px solid #1c2b12;border-radius:10px;',
    ' padding:12px 14px;min-height:118px;font-family:ui-monospace,Menlo,monospace;font-size:12.5px;line-height:1.7}',
    '.snr-hud .ln{white-space:pre-wrap;color:#9fe870}',
    '.snr-hud .ln.ok{color:#e8f5e0}',
    '.snr-row{width:min(74vw,330px);display:flex;gap:8px;margin-top:14px}',
    '.snr-row button{flex:1;background:transparent;border:1px solid #2c3f1c;color:#9fe870;border-radius:999px;',
    ' padding:13px 6px;font-family:ui-monospace,Menlo,monospace;font-size:12px;letter-spacing:.06em;cursor:pointer}',
    '.snr-row button.primary{background:#9fe870;color:#061206;border:none;font-weight:700}',
    '.snr-row button:active{transform:scale(.97)}',
    '.snr-row button[disabled]{opacity:.25;pointer-events:none}',
    '.snr-signin-veil{position:fixed;inset:0;background:rgba(2,3,2,.72);z-index:10003;display:flex;align-items:flex-end;justify-content:center}',
    '.snr-signin-sheet{width:min(100vw,460px);max-height:94dvh;overflow-y:auto;background:#070907;border-top:1px solid #2c3f1c;border-radius:18px 18px 0 0;padding:22px 22px calc(20px + env(safe-area-inset-bottom));color:#e8f0e2;font-family:Montserrat,system-ui,sans-serif;box-sizing:border-box}',
    '.snr-save-img{display:block;width:min(52vw,220px);aspect-ratio:1206/2144;object-fit:cover;border-radius:10px;border:1px solid #2c3f1c;margin:0 auto 14px;-webkit-touch-callout:default}',
    '.snr-signin-sheet button[disabled]{opacity:.35;pointer-events:none}',
    '.snr-save-img[hidden]{display:none}',
    '.snr-signin-eyebrow{font:700 11px "Space Mono",monospace;letter-spacing:.22em;color:#9fe870}',
    '.snr-signin-sheet h3{margin:8px 0 6px;font-size:22px;line-height:1.15;color:#fff}',
    '.snr-signin-sheet p{margin:0 0 18px;font-size:15px;line-height:1.5;color:#b9c4ae}',
    '.snr-signin-primary{display:block;width:100%;min-height:52px;border:none;border-radius:12px;background:#9fe870;color:#061206;font:700 14px "Space Mono",monospace;letter-spacing:.12em;cursor:pointer}',
    '.snr-signin-ghost{display:block;width:100%;min-height:48px;margin-top:8px;border:1px solid #2c3f1c;border-radius:12px;background:transparent;color:#9fe870;font:700 13px "Space Mono",monospace;letter-spacing:.12em;cursor:pointer}',
    '.snr-pulse{animation:snredgepulse 1.1s ease-in-out 2}',
    '@keyframes snredgepulse{0%,100%{box-shadow:0 0 60px rgba(141,235,0,.07)}50%{box-shadow:0 0 90px rgba(141,235,0,.35)}}'
  ].join('\n');
  var styleTag = document.createElement('style');
  styleTag.textContent = css;
  document.head.appendChild(styleTag);

  /* ---------------- save to collection ----------------
   * Rendering a library card puts it in the operator's saved collection
   * (users/{uid}.savedCards — the shelf the Snapshot Library page reads).
   * Before this, SAVE CARD only downloaded a PNG and toasted "Card saved.",
   * so a just-rendered card never appeared under saved snapshots.
   * Auth: on camerasdecoded.com Firebase Auth is authoritative (a stale
   * localStorage bridge UID must never save for someone else); the bridge
   * UID is only for the settings subdomain where Auth cannot sync — same
   * rule the card pages' own Save to Collection button follows. */
  /* A stored bridge UID (localStorage cameras_decoded_uid) is NOT a
   * session. Treating it as signed-in on www/settings hosts, or when
   * Firebase Auth failed to load, produced false "saved to your
   * collection" success while actually signed out. Only a real
   * Firebase Auth user counts, on every host. */
  function resolveUid() {
    return new Promise(function (resolve) {
      if (!window.firebase || !firebase.auth) { resolve(null); return; }
      var done = false, unsub = null;
      function finish(u) {
        if (done) return;
        done = true;
        try { if (unsub) unsub(); } catch (e) {}
        resolve(u ? u.uid : null);
      }
      try { unsub = firebase.auth().onAuthStateChanged(finish); }
      catch (e) { finish(firebase.auth().currentUser); return; }
      setTimeout(function () {
        try { finish(firebase.auth().currentUser); } catch (e) { finish(null); }
      }, 4000);
    });
  }


  /* ---------------- signed-out sign-in prompt ----------------
   * A signed-out save attempt must say so, visibly, with the next step.
   * Before this, the overlay's signed-out toast rendered UNDER the
   * overlay (toast z 10000, overlay z 10002) and the card page's Save
   * to Collection silently redirected to a login page that ignored the
   * redirect back — the tap looked stuck. This sheet sits above the
   * overlay, remembers the pending card, and stores the return path
   * where login.html actually reads it (cd_post_login_redirect). */
  /* opts (render overlay SAVE CARD): { state, imageUrl, onSaveImage }.
   * The sheet opens IMMEDIATELY on the SAVE tap — in the Facebook /
   * Instagram in-app browser the old flow waited on Firebase Auth and
   * then fired a data-URL download, both of which silently do nothing
   * in that webview, so the tap looked dead. Here the card image is in
   * the sheet (press-and-hold saves it in any webview), SAVE IMAGE
   * uses the share sheet where available, and the sign-in state
   * updates in place when auth resolves. Returns a controller. */
  function showSignInPrompt(slug, opts) {
    opts = opts || {};
    var old = document.querySelector('.snr-signin-veil');
    if (old) old.remove();
    var veil = document.createElement('div');
    veil.className = 'snr-signin-veil';
    veil.innerHTML =
      '<div class="snr-signin-sheet" role="dialog" aria-modal="true" aria-label="Save this card">' +
      '<div class="snr-signin-eyebrow">SAVE THIS CARD</div>' +
      '<h3 data-snr-prompt-title>Save this card</h3>' +
      '<p data-snr-prompt-body></p>' +
      (opts.onSaveImage
        ? '<img class="snr-save-img" data-snr-prompt-img alt="Your rendered snapshot card" hidden>' +
          '<button type="button" class="snr-signin-primary" data-snr-prompt-save>SAVE IMAGE</button>'
        : '') +
      '<button type="button" class="' + (opts.onSaveImage ? 'snr-signin-ghost' : 'snr-signin-primary') +
      '" data-snr-signin="go">SIGN IN TO SAVE</button>' +
      '<button type="button" class="snr-signin-ghost" data-snr-signin="later">NOT NOW</button></div>';
    document.body.appendChild(veil);
    var title = veil.querySelector('[data-snr-prompt-title]');
    var body = veil.querySelector('[data-snr-prompt-body]');
    var goBtn = veil.querySelector('[data-snr-signin="go"]');
    var img = veil.querySelector('[data-snr-prompt-img]');
    var saveImgBtn = veil.querySelector('[data-snr-prompt-save]');
    var inApp = /FBAN|FBAV|FB_IAB|Instagram|Messenger|iPhone|iPad|iPod|CriOS|FxiOS/i.test(navigator.userAgent || '');
    function setImage(url) {
      if (img && url) { img.src = url; img.hidden = false; }
      if (saveImgBtn) saveImgBtn.disabled = !url;
    }
    if (opts.onSaveImage) setImage(opts.imageUrl || null);
    function setState(state) {
      if (!veil.isConnected) return;
      if (state === 'checking') {
        title.textContent = 'Save this card';
        body.textContent = 'Checking your sign-in\u2026 ' +
          (opts.onSaveImage
            ? (inApp
              ? 'Press and hold the card, then tap Save to Photos \u2014 or tap SAVE IMAGE.'
              : 'Tap SAVE IMAGE to download the card.')
            : '');
        goBtn.hidden = true;
      } else if (state === 'skip') {
        title.textContent = 'Save this card';
        body.textContent = inApp
          ? 'Press and hold the card, then tap Save to Photos \u2014 or tap SAVE IMAGE.'
          : 'Tap SAVE IMAGE to download the card.';
        goBtn.hidden = true;
      } else if (state === 'saved') {
        title.textContent = 'Saved to your collection';
        body.textContent = opts.onSaveImage
          ? (inApp
            ? 'Press and hold the card, then tap Save to Photos \u2014 or tap SAVE IMAGE.'
            : 'Tap SAVE IMAGE to download the card too.')
          : 'This card is in your saved snapshots.';
        goBtn.hidden = true;
      } else if (state === 'error') {
        title.textContent = 'Could not reach your collection';
        body.textContent = 'The card image is yours either way' +
          (opts.onSaveImage
            ? (inApp ? ' \u2014 press and hold it, then tap Save to Photos.' : ' \u2014 tap SAVE IMAGE.')
            : '.') +
          ' Sign in and it saves to your collection when you return.';
        goBtn.hidden = false;
      } else {   // signed-out
        title.textContent = 'You are signed out';
        body.textContent = 'Sign in and this card saves to your collection automatically when you return.' +
          (opts.onSaveImage
            ? (inApp
              ? ' The image is yours either way \u2014 press and hold the card, then tap Save to Photos.'
              : ' The download is yours either way.')
            : '');
        goBtn.hidden = false;
      }
    }
    setState(opts.state || 'signed-out');
    function closePrompt() { veil.remove(); }
    veil.addEventListener('click', function (e) { if (e.target === veil) closePrompt(); });
    veil.querySelector('[data-snr-signin="later"]').addEventListener('click', closePrompt);
    if (saveImgBtn) saveImgBtn.addEventListener('click', function () {
      var r;
      try { r = opts.onSaveImage(); } catch (e) { r = null; }
      Promise.resolve(r).then(function (how) {
        if (!veil.isConnected) return;
        if (how === 'shared') body.textContent = 'Choose Save Image in the share sheet. ' + body.textContent;
        else if (how === 'download') body.textContent = 'Download started. ' + body.textContent;
        else if (how === 'longpress') body.textContent = 'Press and hold the card above, then tap Save to Photos. ' + body.textContent;
      });
    });
    goBtn.addEventListener('click', function () {
      try { if (slug) localStorage.setItem('pending_save_card', slug); } catch (e) {}
      try { sessionStorage.setItem('cd_post_login_redirect', window.location.pathname + window.location.search); } catch (e) {}
      window.location.href = 'https://camerasdecoded.com/login.html?redirect=' +
        encodeURIComponent(window.location.href);
    });
    return { setState: setState, setImage: setImage, close: closePrompt };
  }

  // Resolves 'saved' | 'signed-out' | 'error' | 'skip' (builder card).
  function saveToCollection(v) {
    if (!v.preset || !v.slug) return Promise.resolve('skip');
    if (!window.firebase || !firebase.auth) return Promise.resolve('signed-out');
    if (!firebase.firestore) return Promise.resolve('error');
    return resolveUid().then(function (uid) {
      if (!uid) return 'signed-out';
      return firebase.firestore().collection('users').doc(uid).set({
        savedCards: firebase.firestore.FieldValue.arrayUnion(v.slug)
      }, { merge: true }).then(function () { return 'saved'; });
    }).catch(function () { return 'error'; });
  }

  /* ---------------- overlay + animation ---------------- */
  var GLYPHS = '\u2588\u2593\u2592\u2591<>\\/\\|01';
  var DUR = 3.0;
  var LOG = [
    [0.05, '> establishing uplink\u2026'],
    [0.45, '> stamping identity\u2026'],
    [1.05, '> stamping exposure values\u2026'],
    [1.65, '> locking white balance\u2026'],
    [2.10, '> writing field notes\u2026'],
    [2.50, '> sealing the inner signal\u2026'],
    [2.90, '> RENDER COMPLETE \u2713', 'ok']
  ];

  var tplImg = new Image();
  tplImg.src = TEMPLATE_URL;
  var tplReady = new Promise(function (res, rej) { tplImg.onload = res; tplImg.onerror = rej; });

  function openOverlay(v) {
    var ov = document.createElement('div');
    ov.className = 'snr-overlay';
    ov.innerHTML =
      '<div class="snr-stage"><canvas width="603" height="1072"></canvas></div>' +
      '<div class="snr-hud"></div>' +
      '<div class="snr-row"><button type="button" data-snr="close">CLOSE</button>' +
      '<button type="button" data-snr="replay">REPLAY</button>' +
      '<button type="button" class="primary" data-snr="save" disabled>SAVE CARD</button></div>';
    document.body.appendChild(ov);
    document.body.style.overflow = 'hidden';

    var cv = ov.querySelector('canvas'), ctx = cv.getContext('2d');
    var hud = ov.querySelector('.snr-hud'), stage = ov.querySelector('.snr-stage');
    var saveBtn = ov.querySelector('[data-snr="save"]');
    var replayBtn = ov.querySelector('[data-snr="replay"]');
    var S = 603 / FW, W = 603, H = 1072;
    var finalCv = null, rects = null;
    var shown = [], done = false, raf = null, t0 = 0;
    var collectionState = null;   // null = not attempted yet this overlay
    var exportUrl = null, exportFile = null, exportReady = null;
    var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    function addLog(txt, cls) {
      var d = document.createElement('div');
      d.className = 'ln' + (cls ? ' ' + cls : '');
      d.textContent = txt;
      hud.appendChild(d);
      while (hud.children.length > 5) hud.removeChild(hud.firstChild);
    }

    function setSave(on) { saveBtn.disabled = !on; }

    function finish() {
      cancelAnimationFrame(raf);
      rects.forEach(function (r) { r.born = 0; r.dead = false; });
      ctx.drawImage(finalCv, 0, 0, W, H);
      LOG.forEach(function (l, i) { if (!shown[i]) { shown[i] = true; addLog(l[1], l[2]); } });
      done = true;
      // A finished render of a library card lands in the saved collection,
      // so it is there when the operator checks saved snapshots.
      if (collectionState === null) {
        collectionState = 'pending';
        saveToCollection(v).then(function (state) { collectionState = state; });
      }
      stage.classList.remove('snr-pulse');
      void stage.offsetWidth;                 // restart the pulse each run
      stage.classList.add('snr-pulse');
      buildExport();
      setSave(true);
    }

    // Build the finished card once; restartable so REPLAY re-runs the 3s sequence.
    function startRun() {
      cancelAnimationFrame(raf);
      hud.innerHTML = '';
      shown = LOG.map(function () { return false; });
      done = false;
      setSave(false);
      stage.classList.remove('snr-pulse');
      rects.forEach(function (r) { r.born = 0; r.dead = false; });
      if (reduced) { finish(); return; }
      t0 = performance.now();
      tick(t0);
    }

    function build() {
      finalCv = document.createElement('canvas');
      finalCv.width = W; finalCv.height = H;
      var fctx = finalCv.getContext('2d');
      fctx.drawImage(tplImg, 0, 0, W, H);
      rects = drawCard(fctx, S, v);
      startRun();
    }

    Promise.all([
      tplReady,
      document.fonts.load('40px "Open Sans"'),
      document.fonts.load('30px "Open Sans"'),
      document.fonts.load('28px "Open Sans"')
    ]).then(build).catch(function () {
      if (window.cdToast) window.cdToast('Could not load the card template.', 'error');
      close();
    });

    /* Pre-render the full-resolution PNG at finish() so the SAVE tap
     * can act synchronously inside the tap's user activation. The old
     * flow loaded the template again on tap, then clicked a data-URL
     * download anchor after the async load \u2014 iOS webviews (Facebook /
     * Instagram in-app browsers) silently ignore that, and the
     * sign-in prompt behind it never appeared either. */
    function buildExport() {
      if (exportReady) return exportReady;
      exportReady = new Promise(function (resolve) {
        try {
          var big = document.createElement('canvas');
          big.width = FW; big.height = FH;
          var bctx = big.getContext('2d');
          bctx.drawImage(tplImg, 0, 0, FW, FH);
          drawCard(bctx, 1, v);
          if (big.toBlob) {
            big.toBlob(function (blob) {
              if (blob) {
                exportUrl = URL.createObjectURL(blob);
                try {
                  exportFile = new File([blob], 'snapshot-card-' + v.slug + '.png',
                    { type: 'image/png' });
                } catch (e) { exportFile = null; }
              }
              resolve(exportUrl);
            }, 'image/png');
          } else {
            exportUrl = big.toDataURL('image/png');
            resolve(exportUrl);
          }
        } catch (e) { resolve(null); }
      });
      return exportReady;
    }
    function canShareFile() {
      return !!(exportFile && navigator.share && navigator.canShare &&
        navigator.canShare({ files: [exportFile] }));
    }
    // Initiated synchronously from a tap. Resolves how it went:
    // 'shared' | 'download' | 'longpress' | 'cancelled'.
    function saveImage() {
      var ua = navigator.userAgent || '';
      var inApp = /FBAN|FBAV|FB_IAB|Instagram|Messenger|iPhone|iPad|iPod|CriOS|FxiOS/i.test(ua);
      if (canShareFile()) {
        return navigator.share({ files: [exportFile], title: 'Snapshot Card' })
          .then(function () { return 'shared'; })
          .catch(function (e) {
            return e && e.name === 'AbortError' ? 'cancelled' : saveImageFallback(inApp);
          });
      }
      return Promise.resolve(saveImageFallback(inApp));
    }
    function saveImageFallback(inApp) {
      // Blob/data-URL anchor downloads are silently ignored in iOS
      // in-app webviews; the sheet's press-and-hold image is the path.
      if (inApp || !exportUrl) return 'longpress';
      var a = document.createElement('a');
      a.download = 'snapshot-card-' + v.slug + '.png';
      a.href = exportUrl;
      document.body.appendChild(a); a.click(); a.remove();
      return 'download';
    }

    function tick(now) {
      var t = (now - t0) / 1000;
      var p = Math.min(t / DUR, 1);
      var e = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
      var scanY = e * H;
      ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
      ctx.drawImage(tplImg, 0, 0, W, H);
      if (scanY > 0) {
        ctx.save(); ctx.beginPath(); ctx.rect(0, 0, W, scanY); ctx.clip();
        ctx.drawImage(finalCv, 0, 0, W, H);
        for (var i = 0; i < rects.length; i++) {
          (function (r) {
            var ry = (r.y + r.h) * S;
            if (scanY >= ry && !r.dead) {
              if (!r.born) r.born = now;
              if (now - r.born < 220) {
                var n = Math.max(2, Math.floor(r.w * S / 9));
                ctx.fillStyle = 'rgba(2,3,2,0.85)';
                ctx.fillRect(r.x * S - 4, r.y * S - 4, r.w * S + 8, r.h * S + 8);
                ctx.fillStyle = GREEN;
                ctx.font = Math.max(8, (r.h * S) * 0.55) + 'px ui-monospace,monospace';
                var s = '';
                for (var k = 0; k < n; k++) s += GLYPHS[(Math.random() * GLYPHS.length) | 0];
                ctx.fillText(s, r.x * S, (r.y + r.h * 0.72) * S);
              } else r.dead = true;
            }
          })(rects[i]);
        }
        ctx.restore();
      }
      if (p < 1) {
        var g = ctx.createLinearGradient(0, scanY - 52, 0, scanY);
        g.addColorStop(0, 'rgba(159,232,112,0)');
        g.addColorStop(1, 'rgba(159,232,112,0.5)');
        ctx.fillStyle = g;
        ctx.fillRect(0, Math.max(0, scanY - 52), W, 52);
        ctx.fillStyle = '#c6ff9e';
        ctx.fillRect(0, scanY - 1.5, W, 3);
      }
      LOG.forEach(function (l, i) {
        if (t >= l[0] && !shown[i]) { shown[i] = true; addLog(l[1], l[2]); }
      });
      if (p >= 1 && !done) { finish(); return; }
      if (!done) raf = requestAnimationFrame(tick);
    }

    cv.addEventListener('click', function () { if (!done && rects) finish(); });
    ov.querySelector('[data-snr="close"]').addEventListener('click', close);
    replayBtn.addEventListener('click', function () { if (rects) startRun(); });
    saveBtn.addEventListener('click', function () {
      if (!done) return;
      addLog('> saving card\u2026');
      var ensure = !v.preset ? Promise.resolve('skip')
        : collectionState === 'saved' ? Promise.resolve('saved')
        : saveToCollection(v);
      ensure.then(function (state) { collectionState = state; });

      function showSheet(state) {
        var ctl = showSignInPrompt(v.slug, {
          state: state, imageUrl: exportUrl, onSaveImage: saveImage
        });
        if (!exportUrl) buildExport().then(function (url) { ctl.setImage(url); });
        ensure.then(function (s) {
          ctl.setState(s);
        });
        return ctl;
      }
      function afterImage(how) {
        if (how === 'shared' || how === 'download') addLog('> card image saved \u2713', 'ok');
        // Visible completion in EVERY state — signed-in 'saved'
        // previously only toasted under the overlay, which read as
        // a dead SAVE CARD in Chrome as well as in-app browsers.
        showSheet(!v.preset ? 'skip'
          : collectionState === 'pending' || collectionState === null
            ? 'checking' : collectionState);
      }

      if (canShareFile()) {
        // Share sheet synchronously inside the tap, sheet after.
        saveImage().then(afterImage);
      } else {
        // Visible sheet NOW on every other browser (iOS Chrome /
        // Firefox and in-app webviews silently ignore anchor
        // downloads): card image inside for press-and-hold,
        // SAVE IMAGE for share/download, sign-in state updates
        // in place when auth resolves. Never a silent tap.
        showSheet(!v.preset ? 'skip'
          : collectionState === 'pending' || collectionState === null
            ? 'checking' : collectionState);
      }
    });

    function close() {
      cancelAnimationFrame(raf);
      document.body.style.overflow = '';
      ov.remove();
    }
  }

  /* ---------------- public API + card-page button ---------------- */
  window.SnapshotCard = {
    render: function (data) { openOverlay(normalizeData(data)); },
    signInPrompt: function (slug) { showSignInPrompt(slug); }
  };

  function init() {
    var grid = document.querySelector('.settings-grid');
    if (!grid || document.querySelector('.snr-render-btn')) return;
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'snr-render-btn';
    btn.textContent = '\u25b6 RENDER MY CARD';
    btn.addEventListener('click', function () { openOverlay(scrape()); });
    grid.parentNode.insertBefore(btn, grid);
  }
  if (document.querySelector('.settings-grid')) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
  }

  /* Card-page "Save to Collection" anchors: intercept so a signed-out
   * tap gets the prompt instead of a silent redirect (and the href="#"
   * jump to the top of the page). Signed-in taps run the page's own
   * saveCardToCollection unchanged. */
  document.addEventListener('click', function (e) {
    var a = e.target && e.target.closest
      ? e.target.closest('a[onclick*="saveCardToCollection"]') : null;
    if (!a) return;
    var m = /saveCardToCollection\(\s*'([^']+)'/.exec(a.getAttribute('onclick') || '');
    if (!m) return;
    e.preventDefault();
    e.stopPropagation();
    var slug = m[1];
    resolveUid().then(function (uid) {
      if (!uid) { showSignInPrompt(slug); return; }
      if (typeof window.saveCardToCollection === 'function') window.saveCardToCollection(slug);
    });
  }, true);
})();
