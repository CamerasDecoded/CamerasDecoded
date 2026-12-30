/* flash-sting.js — mid-screen signature Flash celebration.
 *
 * Fires only when a Flash turns ON. The transparent overlay never
 * intercepts taps or scrolling, rapid taps restart one sting instead
 * of stacking overlays, and reduced-motion users get a quiet fade.
 * The originating button gets a matching micro-pop unless the page
 * already owns a richer button animation (profile Shutter Burst).
 */
(function () {
  'use strict';
  if (window.CDFlashSting) return;

  var BOLT_SRC = '/media/icons/streak-bolt.png?v=20261004b';
  var overlay = null;
  var hideTimer = null;
  var microTimers = new WeakMap();

  /* Warm the signature PNG so the first Flash does not wait on it. */
  var preload = new Image();
  preload.src = BOLT_SRC;

  function injectCSS() {
    if (document.getElementById('cdFlashStingCSS')) return;
    var style = document.createElement('style');
    style.id = 'cdFlashStingCSS';
    style.textContent = [
      '.cd-flash-sting{position:fixed;inset:0;z-index:10020;display:grid;place-items:center;',
      'pointer-events:none;visibility:hidden;overflow:hidden;background:transparent}',
      '.cd-flash-sting.is-firing{visibility:visible}',
      '.cd-flash-sting-white{position:absolute;inset:0;background:#fff;opacity:0;pointer-events:none}',
      '.cd-flash-sting-bolt{position:relative;width:min(46vw,220px);height:auto;opacity:0;',
      'transform-origin:50% 50%;pointer-events:none;user-select:none;-webkit-user-drag:none;',
      'filter:drop-shadow(0 0 18px rgba(141,235,0,.72)) drop-shadow(0 10px 28px rgba(0,0,0,.42))}',
      '.cd-flash-sting.is-firing .cd-flash-sting-bolt{animation:cdFlashStingBolt .68s cubic-bezier(.22,1,.36,1) both}',
      '.cd-flash-sting.is-firing .cd-flash-sting-white{animation:cdFlashStingWhite .3s ease-out .3s both}',
      '@keyframes cdFlashStingBolt{',
      '0%{opacity:0;transform:scale(.16,.22) rotate(-7deg)}',
      '18%{opacity:1;transform:scale(.72,.82) rotate(-3deg)}',
      '38%{opacity:1;transform:scale(1.34,1.16) rotate(2deg)}',
      '54%{opacity:1;transform:scale(.88,.94) rotate(-1deg)}',
      '68%{opacity:1;transform:scale(1.07,1.04) rotate(0deg)}',
      '80%{opacity:1;transform:scale(.985,1) rotate(0deg)}',
      '90%{opacity:1;transform:scale(1,1) rotate(0deg)}',
      '100%{opacity:0;transform:scale(1.04,1.04) rotate(0deg)}}',
      '@keyframes cdFlashStingWhite{0%{opacity:0}32%{opacity:.2}100%{opacity:0}}',
      '.cd-flash-btn-pop{animation:cdFlashButtonPop .5s cubic-bezier(.34,1.56,.64,1)}',
      '.cd-flash-btn-pop>svg,.cd-flash-btn-pop>img{animation:cdFlashIconPop .55s cubic-bezier(.34,1.56,.64,1)}',
      '@keyframes cdFlashButtonPop{0%{transform:scale(1)}24%{transform:scale(.9)}',
      '52%{transform:scale(1.08)}76%{transform:scale(.985)}100%{transform:scale(1)}}',
      '@keyframes cdFlashIconPop{0%{transform:scale(1) rotate(0deg);filter:brightness(1)}',
      '30%{transform:scale(1.42) rotate(-9deg);filter:brightness(2.1) drop-shadow(0 0 10px rgba(141,235,0,.9))}',
      '58%{transform:scale(.9) rotate(4deg);filter:brightness(1.2)}',
      '78%{transform:scale(1.1) rotate(-2deg);filter:brightness(1.45)}',
      '100%{transform:scale(1) rotate(0deg);filter:brightness(1)}}',
      '@media (prefers-reduced-motion:reduce){',
      '.cd-flash-sting.is-firing .cd-flash-sting-bolt{animation:cdFlashStingFade .28s ease-out both}',
      '.cd-flash-sting.is-firing .cd-flash-sting-white{animation:cdFlashStingWhiteSoft .28s ease-out both}',
      '.cd-flash-btn-pop,.cd-flash-btn-pop>svg,.cd-flash-btn-pop>img{animation:none}',
      '@keyframes cdFlashStingFade{0%{opacity:0;transform:scale(1)}35%{opacity:1;transform:scale(1)}',
      '100%{opacity:0;transform:scale(1)}}',
      '@keyframes cdFlashStingWhiteSoft{0%{opacity:0}35%{opacity:.07}100%{opacity:0}}}'
    ].join('');
    (document.head || document.documentElement).appendChild(style);
  }

  function ensureOverlay() {
    injectCSS();
    if (overlay && overlay.parentNode) return overlay;
    overlay = document.createElement('div');
    overlay.className = 'cd-flash-sting';
    overlay.setAttribute('aria-hidden', 'true');
    overlay.innerHTML =
      '<div class="cd-flash-sting-white"></div>' +
      '<img class="cd-flash-sting-bolt" src="' + BOLT_SRC + '" alt="" aria-hidden="true" draggable="false">';
    /* Direct body child: overlays never live inside a page stacking
       context, so the sting clears headers, nav, and sheets. */
    (document.body || document.documentElement).appendChild(overlay);
    return overlay;
  }

  function popButton(btn) {
    if (!btn || !btn.classList) return;
    var oldTimer = microTimers.get(btn);
    if (oldTimer) clearTimeout(oldTimer);
    btn.classList.remove('cd-flash-btn-pop');
    void btn.offsetWidth;
    btn.classList.add('cd-flash-btn-pop');
    microTimers.set(btn, setTimeout(function () {
      btn.classList.remove('cd-flash-btn-pop');
      microTimers.delete(btn);
    }, 600));
  }

  function fire(btn, opts) {
    var el = ensureOverlay();
    if (!opts || opts.micro !== false) popButton(btn);
    if (hideTimer) clearTimeout(hideTimer);
    el.classList.remove('is-firing');
    void el.offsetWidth;
    el.classList.add('is-firing');
    hideTimer = setTimeout(function () {
      el.classList.remove('is-firing');
      hideTimer = null;
    }, 760);
  }

  window.CDFlashSting = { fire: fire };
})();
