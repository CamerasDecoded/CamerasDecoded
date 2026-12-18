// group-branding.js — Stage 3 (2026-12-17): private/shared semantics
// + branding carry, one shared shape from sample editor to tenant.
//
// Semantics (matched to the sample-group / partners promise):
//   private = members-only room, wall, posts, and chat. Not listed.
//   shared  = discoverable and readable room, wall, and posts for
//             anyone; chat and posting stay members-only.
// Storage: groups/{id}.visibility 'public' means shared; anything
// else (including a missing field on an older group) means private.
// partners/{id}.mode mirrors it as 'shared' | 'private'.
//
// Branding shape (partners.branding, mirrored to partnerJoinCodes and
// the group doc so a shared room paints signed-out):
//   { name, tagline, town, audience, font, preset, logoUrl,
//     bannerUrl, colors: { primary, accent, background, nameText } }
// Logo/banner images from the sample editor are local-only previews;
// only hasLogo/hasBanner flags ride the application, and the real
// files are uploaded in the partner dashboard after approval.
(function (global) {
  'use strict';

  var FONTS = {
    signal: "'Space Mono',monospace",
    editorial: "Georgia,'Times New Roman',serif",
    grotesque: "-apple-system,'Helvetica Neue',Arial,sans-serif"
  };
  var DEFAULT_COLORS = {
    primary: '#8deb00', accent: '#8deb00',
    background: '#08080a', nameText: '#ffffff'
  };

  function str(v, max) {
    return typeof v === 'string' ? v.trim().slice(0, max) : '';
  }
  function validColor(c) { return /^#[0-9a-f]{6}$/i.test(c || ''); }
  function httpsUrl(v) {
    return (typeof v === 'string' && /^https:\/\//i.test(v)) ? v.slice(0, 600) : '';
  }

  // Group link slug: camerasdecoded.com/g/<slug>. Lowercase
  // letters, numbers, single hyphens; 3-32 chars. Reserved words
  // can never be claimed (routes, brand, system surfaces).
  var RESERVED_SLUGS = ['admin','api','app','arena','blog','camerasdecoded',
    'cd','dashboard','feed','g','group','groups','help','join','login',
    'partners','partner','practice','profile','settings','signal',
    'signup','support','www'];
  function normalizeSlug(v) {
    return String(v || '').toLowerCase().normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .replace(/-{2,}/g, '-')
      .slice(0, 32).replace(/-+$/, '');
  }
  function slugFromName(name) { return normalizeSlug(name); }
  function validSlug(v) {
    return typeof v === 'string' && v === normalizeSlug(v) &&
      /^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$/.test(v) &&
      RESERVED_SLUGS.indexOf(v) === -1;
  }
  function groupLink(slug) {
    return validSlug(slug) ? 'camerasdecoded.com/g/' + slug : '';
  }

  // Sanitize anything shaped like the sample editor state (or a
  // stored sampleBranding) into the application record. Unknown
  // fields and local image data never pass through.
  function normalizeSample(src) {
    if (!src || typeof src !== 'object') return null;
    var colors = {};
    Object.keys(DEFAULT_COLORS).forEach(function (k) {
      var c = src.colors && src.colors[k];
      colors[k] = validColor(c) ? c.toLowerCase() : DEFAULT_COLORS[k];
    });
    return {
      name: str(src.name, 32),
      hostTitle: str(src.hostTitle, 40),
      slug: validSlug(normalizeSlug(src.slug)) ? normalizeSlug(src.slug) : '',
      tagline: str(src.tagline, 48),
      town: str(src.town, 32),
      room: src.room === 'private' ? 'private' : 'shared',
      audience: ['students', 'customers', 'both'].indexOf(src.audience) > -1
        ? src.audience : 'both',
      font: FONTS[src.font] ? src.font : 'signal',
      preset: (function (p) {
        if (p === 'printroom') p = 'photolab'; /* legacy key */
        return ['institute', 'club', 'rental', 'photolab', 'retail',
          'studio', 'brand', 'collective'].indexOf(p) > -1 ? p : '';
      })(src.preset),
      colors: colors,
      hasLogo: src.hasLogo === true,
      hasBanner: src.hasBanner === true
    };
  }

  // Tenant branding from a normalized sample. logoUrl/bannerUrl start
  // empty on purpose: the sample images never left the browser.
  function brandingFromSample(sample, companyName) {
    var s = normalizeSample(sample) || normalizeSample({});
    return {
      name: str(companyName, 60) || s.name,
      hostTitle: s.hostTitle,
      slug: s.slug,
      tagline: s.tagline,
      town: s.town,
      audience: s.audience,
      font: s.font,
      preset: s.preset,
      logoUrl: '',
      bannerUrl: '',
      colors: s.colors
    };
  }

  // Sanitize a stored branding record before painting or re-saving.
  function normalizeBranding(src, fallbackName) {
    var b = (src && typeof src === 'object') ? src : {};
    var colors = {};
    Object.keys(DEFAULT_COLORS).forEach(function (k) {
      var c = b.colors && b.colors[k];
      colors[k] = validColor(c) ? c.toLowerCase() : DEFAULT_COLORS[k];
    });
    return {
      name: str(b.name, 60) || str(fallbackName, 60),
      hostTitle: str(b.hostTitle, 40),
      slug: validSlug(normalizeSlug(b.slug)) ? normalizeSlug(b.slug) : '',
      tagline: str(b.tagline, 80),
      town: str(b.town, 40),
      audience: ['students', 'customers', 'both'].indexOf(b.audience) > -1
        ? b.audience : 'both',
      font: FONTS[b.font] ? b.font : 'signal',
      preset: str(b.preset, 24),
      logoUrl: httpsUrl(b.logoUrl),
      bannerUrl: httpsUrl(b.bannerUrl),
      colors: colors
    };
  }

  // Contrast guardrails, same thresholds as the sample editor:
  // name text under 3:1 on the background is auto-adjusted to a
  // readable ink; a primary under 1.6:1 warns faint, and under
  // 1.25:1 it is nearly invisible so the save is blocked. Accent
  // under 1.6:1 warns (it paints chips/rules, not body text).
  function luminance(hex) {
    if (!validColor(hex)) return 0;
    var c = [1, 3, 5].map(function (i) {
      var v = parseInt(hex.substr(i, 2), 16) / 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  }
  function contrastRatio(a, b) {
    var x = luminance(a), y = luminance(b);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  }
  function guardColors(src) {
    var colors = {};
    Object.keys(DEFAULT_COLORS).forEach(function (k) {
      var c = src && src[k];
      colors[k] = validColor(c) ? c.toLowerCase() : DEFAULT_COLORS[k];
    });
    var messages = [], blocked = false, adjusted = false;
    if (contrastRatio(colors.nameText, colors.background) < 3) {
      colors.nameText = luminance(colors.background) > 0.35 ? '#16161a' : '#ffffff';
      adjusted = true;
      messages.push('Name text was adjusted so it stays readable on your background.');
    }
    var primaryRatio = contrastRatio(colors.primary, colors.background);
    if (primaryRatio < 1.25) {
      blocked = true;
      messages.push('Not saved: your primary color is almost the same as your background, so buttons would be unreadable. Pick a primary color that stands out from the background, then save again.');
    } else if (primaryRatio < 1.6) {
      messages.push('Primary color sits close to the background \u2014 buttons may read faint. A stronger contrast will serve your people better.');
    }
    if (contrastRatio(colors.accent, colors.background) < 1.6) {
      messages.push('Accent color sits close to the background \u2014 chips and highlights may read faint.');
    }
    return { colors: colors, messages: messages, blocked: blocked, adjusted: adjusted };
  }

  function visibilityForMode(mode) {
    return mode === 'shared' ? 'public' : 'private';
  }
  // Group doc is the authority; a missing visibility is private.
  function modeForGroup(group) {
    return group && group.visibility === 'public' ? 'shared' : 'private';
  }
  function isSharedGroup(group) { return modeForGroup(group) === 'shared'; }

  // Read gates. viewer: { uid, isMember, isOwner, isAdmin }.
  function canReadRoom(group, viewer) {
    if (isSharedGroup(group)) return true;
    if (!viewer || !viewer.uid) return false;
    return !!(viewer.isMember || viewer.isOwner || viewer.isAdmin);
  }
  // Wall (member list) and posts follow the room.
  function canReadWall(group, viewer) { return canReadRoom(group, viewer); }
  function canReadPosts(group, viewer) { return canReadRoom(group, viewer); }
  // Chat and posting are members-only in both modes.
  function canChat(group, viewer) {
    return !!(viewer && viewer.uid && (viewer.isMember || viewer.isOwner));
  }
  function canPost(group, viewer) { return canChat(group, viewer); }

  // Partner background gradient. The room/join/editor stage paint
  // this instead of flat site black: the partner background is the
  // base, primary washes in from the top-left, accent from the
  // top-right, both fading out before body text sits on them.
  // A light background choice is deepened toward site black until
  // white room text stays readable on it (the hue survives; a
  // paper-white pick becomes a warm grey wash, never a white page
  // with white text).
  function rgb(hex) {
    return [1, 3, 5].map(function (i) { return parseInt(hex.substr(i, 2), 16); });
  }
  function hexOf(c) {
    return '#' + c.map(function (v) {
      return Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
    }).join('');
  }
  function mix(a, b, t) {
    var x = rgb(a), y = rgb(b);
    return hexOf(x.map(function (v, i) { return v + (y[i] - v) * t; }));
  }
  function gradientFor(colors) {
    var c = {};
    Object.keys(DEFAULT_COLORS).forEach(function (k) {
      c[k] = validColor(colors && colors[k]) ? colors[k].toLowerCase() : DEFAULT_COLORS[k];
    });
    var base = c.background, guard = 0;
    while (luminance(base) > 0.09 && guard++ < 24) base = mix(base, '#08080a', 0.18);
    var deep = mix(base, '#08080a', 0.55);
    var primaryWash = mix(base, c.primary, 0.42);
    var accentWash = mix(base, c.accent, 0.30);
    return {
      base: base, deep: deep,
      css: 'radial-gradient(120% 62% at 12% 0%, ' + primaryWash + ' 0%, ' + base + ' 52%)' +
        ', radial-gradient(90% 55% at 96% 0%, ' + accentWash + ' 0%, transparent 58%)' +
        ', linear-gradient(168deg, ' + base + ' 0%, ' + deep + ' 78%)',
      heroCss: 'radial-gradient(130% 90% at 8% 0%, ' + mix(base, c.primary, 0.55) + ' 0%, transparent 62%)' +
        ', radial-gradient(100% 80% at 100% 6%, ' + mix(base, c.accent, 0.40) + ' 0%, transparent 60%)' +
        ', linear-gradient(165deg, ' + base + ' 0%, ' + deep + ' 82%)'
    };
  }

  // Paint branding as CSS variables. Hex-validated, so a stored
  // record can never inject arbitrary CSS.
  function applyBrandingVars(doc, branding) {
    if (!doc || !doc.documentElement) return null;
    var b = normalizeBranding(branding);
    var root = doc.documentElement;
    root.style.setProperty('--partner-primary', b.colors.primary);
    root.style.setProperty('--partner-accent', b.colors.accent);
    root.style.setProperty('--partner-bg', b.colors.background);
    root.style.setProperty('--partner-name-ink', b.colors.nameText);
    root.style.setProperty('--group-primary', b.colors.primary);
    root.style.setProperty('--group-accent', b.colors.accent);
    root.style.setProperty('--group-bg', b.colors.background);
    root.style.setProperty('--group-name-ink', b.colors.nameText);
    root.style.setProperty('--group-font', FONTS[b.font]);
    var grad = gradientFor(b.colors);
    root.style.setProperty('--group-gradient', grad.css);
    root.style.setProperty('--partner-gradient', grad.css);
    root.style.setProperty('--group-hero-gradient', grad.heroCss);
    root.style.setProperty('--group-gradient-base', grad.base);
    return b;
  }

  var api = {
    FONTS: FONTS,
    DEFAULT_COLORS: DEFAULT_COLORS,
    normalizeSample: normalizeSample,
    brandingFromSample: brandingFromSample,
    normalizeBranding: normalizeBranding,
    normalizeSlug: normalizeSlug,
    slugFromName: slugFromName,
    validSlug: validSlug,
    groupLink: groupLink,
    RESERVED_SLUGS: RESERVED_SLUGS,
    visibilityForMode: visibilityForMode,
    modeForGroup: modeForGroup,
    isSharedGroup: isSharedGroup,
    canReadRoom: canReadRoom,
    canReadWall: canReadWall,
    canReadPosts: canReadPosts,
    canChat: canChat,
    canPost: canPost,
    luminance: luminance,
    contrastRatio: contrastRatio,
    guardColors: guardColors,
    gradientFor: gradientFor,
    applyBrandingVars: applyBrandingVars
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.CDGroupBranding = api;
})(typeof window !== 'undefined' ? window : globalThis);
