/* ==========================================================================
   voice-glow.js — Cynetis-7 voice glow -> window.CDVoiceGlow
   --------------------------------------------------------------------------
   When she speaks, a blue / purple / pink / orange glow rises from the
   bottom of the screen with her voice (owner reference clip, 2027-01-01):
   louder syllable, taller brighter glow; pause, it settles; silence, gone.

   How: a Web Audio analyser reads the playing voice element's volume each
   frame and drives the glow height/opacity. If the browser blocks analysis
   (cross-origin audio without CORS, no AudioContext), a gentle pulse stands
   in so the glow still breathes while she talks — never a dead effect.

   Auto-hook: any non-looping <audio> that plays gets the glow, except the
   ambient theme (background-sound.mp3, loop) and anything marked
   data-voice-glow="off". Manual: CDVoiceGlow.attach(audioEl),
   CDVoiceGlow.speaking(true/false) for speechSynthesis-style voices.
   ========================================================================== */
(function () {
  'use strict';
  if (window.CDVoiceGlow) return;

  var reduceMotion = false;
  try { reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) {}

  var glowEl = null;
  var level = 0;          // smoothed 0..1 voice level
  var target = 0;
  var raf = 0;
  var active = null;      // audio element currently driving the glow
  var analyser = null;
  var analyserData = null;
  var audioCtx = null;
  var sources = (typeof WeakMap !== 'undefined') ? new WeakMap() : null;
  var pulseMode = false;
  var pulseStart = 0;
  var manualSpeaking = false;

  function ensureGlow() {
    if (glowEl && glowEl.parentNode) return glowEl;
    if (!document.getElementById('cd-voice-glow-style')) {
      var st = document.createElement('style');
      st.id = 'cd-voice-glow-style';
      st.textContent =
        '#cdVoiceGlow{position:fixed;left:0;right:0;bottom:0;height:46dvh;pointer-events:none;z-index:40;' +
        'opacity:0;transform:translateY(38%);will-change:opacity,transform;' +
        'background:' +
        'radial-gradient(52% 88% at 12% 118%,rgba(46,123,255,.85),transparent 70%),' +
        'radial-gradient(56% 96% at 38% 120%,rgba(139,61,255,.85),transparent 72%),' +
        'radial-gradient(56% 96% at 64% 120%,rgba(255,61,154,.80),transparent 72%),' +
        'radial-gradient(52% 88% at 90% 118%,rgba(255,138,30,.80),transparent 70%);' +
        'filter:blur(30px) saturate(1.3)}' +
        '#cdVoiceGlow::after{content:"";position:absolute;left:4%;right:4%;bottom:-8px;height:14px;border-radius:50%;' +
        'background:linear-gradient(90deg,rgba(120,180,255,.95),rgba(190,140,255,.95),rgba(255,150,205,.95),rgba(255,190,120,.95));' +
        'filter:blur(14px)}';
      (document.head || document.documentElement).appendChild(st);
    }
    glowEl = document.createElement('div');
    glowEl.id = 'cdVoiceGlow';
    glowEl.setAttribute('aria-hidden', 'true');
    document.body.appendChild(glowEl);
    return glowEl;
  }

  function render() {
    raf = 0;
    // Ease toward target: fast attack, slower release, like a voice meter.
    var k = target > level ? 0.45 : 0.12;
    level += (target - level) * k;
    if (Math.abs(target - level) < 0.002) level = target;
    var el = ensureGlow();
    var rise = reduceMotion ? Math.min(level, 0.35) : level;
    el.style.opacity = String(Math.min(1, rise * 1.15));
    el.style.transform = 'translateY(' + String(38 - rise * 38) + '%) scaleY(' + String(0.55 + rise * 0.65) + ')';
    el.style.transformOrigin = '50% 100%';
    if (active || manualSpeaking || level > 0.003) {
      tick();
      raf = requestAnimationFrame(render);
    } else {
      el.style.opacity = '0';
    }
  }

  function kick() { if (!raf) raf = requestAnimationFrame(render); }

  function tick() {
    if (analyser && active && !active.paused && !active.ended) {
      analyser.getByteTimeDomainData(analyserData);
      var sum = 0;
      for (var i = 0; i < analyserData.length; i++) {
        var v = (analyserData[i] - 128) / 128;
        sum += v * v;
      }
      var rms = Math.sqrt(sum / analyserData.length);
      // Speech RMS sits low; scale so normal voice fills the glow.
      target = Math.min(1, rms * 4.2);
      if (target < 0.04) target = 0.04; // keep a floor while she is mid-line
    } else if ((active && !active.paused && !active.ended) || manualSpeaking) {
      // Pulse fallback: layered sines read as speech rhythm, not a metronome.
      var t = (Date.now() - pulseStart) / 1000;
      target = 0.45 + 0.28 * Math.sin(t * 7.3) + 0.18 * Math.sin(t * 13.7 + 1.3);
      target = Math.max(0.12, Math.min(0.95, target));
    } else {
      target = 0;
    }
  }

  function tryAnalyser(el) {
    analyser = null;
    // Routing a cross-origin element through Web Audio without CORS mutes it.
    // Never risk her voice for the effect: analyse same-origin (or explicitly
    // CORS-enabled) audio only, pulse for everything else.
    try {
      var src = el.currentSrc || el.src || '';
      var sameOrigin = !src || src.indexOf(location.origin) === 0 ||
        (src.charAt(0) === '/' && src.charAt(1) !== '/') ||
        src.indexOf('blob:') === 0 || src.indexOf('data:') === 0;
      if (!sameOrigin && !el.crossOrigin) return false;
    } catch (e) { return false; }
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC || !sources) return false;
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      // Routing an element through a suspended context silences it until the
      // context runs. If it is not running now, do not route at all — pulse
      // fallback this time, analyser on a later play inside a real gesture.
      if (audioCtx.state !== 'running' && !sources.get(el)) return false;
      var src = sources.get(el);
      if (!src) {
        src = audioCtx.createMediaElementSource(el);
        src.connect(audioCtx.destination);
        sources.set(el, src);
      }
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.55;
      src.connect(analyser);
      analyserData = new Uint8Array(analyser.fftSize);
      return true;
    } catch (e) {
      analyser = null;
      return false;
    }
  }

  function isVoice(el) {
    if (!el || el.tagName !== 'AUDIO') return false;
    if (el.getAttribute && el.getAttribute('data-voice-glow') === 'off') return false;
    if (el.loop) return false; // ambient theme loops; voice lines do not
    var src = el.currentSrc || el.src || '';
    if (/background-sound/.test(src)) return false;
    return true;
  }

  function activate(el) {
    if (!isVoice(el)) return;
    attach(el);
    if (active === el) return;
    active = el;
    pulseStart = Date.now();
    pulseMode = !tryAnalyser(el);
    ensureGlow();
    kick();
  }

  function deactivate(el) {
    if (active === el) { active = null; target = 0; kick(); }
  }

  function attach(el) {
    if (!el || el.__cdVoiceGlow) return;
    el.__cdVoiceGlow = true;
    el.addEventListener('play', function () { activate(el); });
    var stop = function () { deactivate(el); };
    el.addEventListener('pause', stop);
    el.addEventListener('ended', stop);
    el.addEventListener('error', stop);
  }

  // Auto-hook every voice element. In-DOM elements: play events do not
  // bubble, but they do capture. Detached `new Audio()` objects (Hear Her,
  // mentor clips) never reach the document, so wrap play() itself — that
  // catches every voice on the site, present and future, with no per-page
  // wiring. Ambient loop/background-sound is excluded inside isVoice().
  document.addEventListener('play', function (e) {
    if (e.target && e.target.tagName === 'AUDIO') activate(e.target);
  }, true);

  try {
    var proto = window.HTMLMediaElement && window.HTMLMediaElement.prototype;
    if (proto && proto.play && !proto.play.__cdVoiceGlow) {
      var origPlay = proto.play;
      var wrappedPlay = function () {
        if (this && this.tagName === 'AUDIO') {
          var el = this;
          activate(el);
          var result;
          try { result = origPlay.apply(el, arguments); }
          catch (err) { deactivate(el); throw err; }
          if (result && result.catch) {
            result.catch(function () { deactivate(el); });
          }
          return result;
        }
        return origPlay.apply(this, arguments);
      };
      wrappedPlay.__cdVoiceGlow = true;
      proto.play = wrappedPlay;
    }
  } catch (e) {}

  window.CDVoiceGlow = {
    attach: attach,
    speaking: function (on) {
      manualSpeaking = !!on;
      if (on) { pulseStart = Date.now(); ensureGlow(); }
      kick();
    },
    level: function () { return level; },
    _pulseMode: function () { return pulseMode; }
  };
})();
