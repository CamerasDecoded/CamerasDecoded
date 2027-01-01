// a11y-captions.js — shared accessibility helpers, loader-owned.
// 1) Skip link to main content (visible on keyboard focus).
// 2) Captions toggle (CC) for any <video> carrying a captions track
//    (<track kind="captions"> or data-captions="/path.vtt"). The toggle
//    switches the text track on/off; preference persists on-device.
//    Videos without caption data get no dead button.
(function () {
  'use strict';
  if (window.__cdA11yCaptions) return;
  window.__cdA11yCaptions = true;

  var css = [
    '.cd-skip-link{position:fixed;left:12px;top:-64px;z-index:10001;background:#0c0f08;color:#d8ffb0;',
    'border:1px solid rgba(141,235,0,.55);border-radius:10px;padding:10px 16px;font:700 13px/1.2 system-ui,sans-serif;',
    'text-decoration:none;transition:top .18s ease}',
    '.cd-skip-link:focus{top:calc(max(12px,env(safe-area-inset-top,0px)) + 8px);outline:2px solid #8deb00;outline-offset:2px}',
    '.cd-cc-wrap{position:relative;display:inline-block;max-width:100%}',
    '.cd-cc-btn{position:absolute;right:10px;bottom:10px;z-index:5;min-width:44px;min-height:36px;padding:6px 10px;',
    'border-radius:8px;border:1px solid rgba(255,255,255,.35);background:rgba(0,0,0,.72);color:#fff;',
    'font:700 12px/1 "Space Mono",ui-monospace,monospace;letter-spacing:1px;cursor:pointer}',
    '.cd-cc-btn[aria-pressed="true"]{background:#8deb00;color:#0a0d05;border-color:#8deb00}',
    '.cd-cc-btn:focus-visible{outline:2px solid #8deb00;outline-offset:2px}',
    'video::cue{background:rgba(0,0,0,.82);color:#fff;font-size:1rem}'
  ].join('');
  var style = document.createElement('style');
  style.id = 'cdA11yCaptionsCSS';
  style.textContent = css;
  (document.head || document.documentElement).appendChild(style);

  function addSkipLink() {
    if (document.querySelector('.cd-skip-link')) return;
    var main = document.querySelector('main, [role="main"], #mainContent, #main');
    if (!main) return;
    if (!main.id) main.id = 'cdMain';
    if (!main.hasAttribute('tabindex')) main.setAttribute('tabindex', '-1');
    var a = document.createElement('a');
    a.className = 'cd-skip-link';
    a.href = '#' + main.id;
    a.textContent = 'Skip to main content';
    document.body.insertBefore(a, document.body.firstChild);
  }

  function captionsOn() {
    try { return localStorage.getItem('cd_captions') === '1'; } catch (e) { return false; }
  }
  function setCaptionsPref(on) {
    try { localStorage.setItem('cd_captions', on ? '1' : '0'); } catch (e) {}
  }

  function enhanceVideo(video) {
    if (!video || video.__cdCc) return;
    var src = video.getAttribute('data-captions');
    var track = video.querySelector('track[kind="captions"], track[kind="subtitles"]');
    if (!track && src) {
      track = document.createElement('track');
      track.kind = 'captions';
      track.label = 'English';
      track.srclang = 'en';
      track.src = src;
      video.appendChild(track);
    }
    if (!track) return; // no caption data: no dead CC button
    video.__cdCc = true;

    var wrap = video.parentNode;
    if (!wrap || !wrap.classList || !wrap.classList.contains('cd-cc-wrap')) {
      wrap = document.createElement('div');
      wrap.className = 'cd-cc-wrap';
      video.parentNode.insertBefore(wrap, video);
      wrap.appendChild(video);
    }
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cd-cc-btn';
    btn.textContent = 'CC';
    btn.setAttribute('aria-label', 'Toggle captions');
    wrap.appendChild(btn);

    function apply(on) {
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      try {
        for (var i = 0; i < video.textTracks.length; i++) {
          var t = video.textTracks[i];
          if (t.kind === 'captions' || t.kind === 'subtitles') t.mode = on ? 'showing' : 'hidden';
        }
      } catch (e) {}
    }
    apply(captionsOn());
    btn.addEventListener('click', function () {
      var on = btn.getAttribute('aria-pressed') !== 'true';
      setCaptionsPref(on);
      apply(on);
    });
    // Native controls can toggle tracks too; keep the button honest.
    try {
      video.textTracks.addEventListener('change', function () {
        for (var i = 0; i < video.textTracks.length; i++) {
          var t = video.textTracks[i];
          if (t.kind === 'captions' || t.kind === 'subtitles') {
            btn.setAttribute('aria-pressed', t.mode === 'showing' ? 'true' : 'false');
          }
        }
      });
    } catch (e) {}
  }

  function scan(root) {
    (root || document).querySelectorAll('video').forEach(enhanceVideo);
  }

  function init() {
    addSkipLink();
    scan(document);
    if (window.MutationObserver) {
      new MutationObserver(function (muts) {
        muts.forEach(function (m) {
          m.addedNodes.forEach(function (n) {
            if (n.nodeType !== 1) return;
            if (n.tagName === 'VIDEO') enhanceVideo(n);
            else if (n.querySelectorAll) scan(n);
          });
        });
      }).observe(document.body, { childList: true, subtree: true });
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  window.CDCaptions = { enhance: enhanceVideo, scan: scan };
})();
