/* ============================================================
   CD NAME POLICY — one shared validator for usernames and
   display names (2026-12-26). Loaded by signup, login,
   settings, operator-setup, profile, instructor/partner
   signup, and missions. Do not copy this logic into pages;
   change it here and bump the ?v= tag on every loader.

   Blocks impersonation of the Signal Keeper / Cameras Decoded
   / Cynetis-7 / the AI mentors and official-role names, plus
   inappropriate names, after normalization that defeats
   spacing, punctuation, leetspeak, accents, homoglyphs,
   zero-width/control/RTL characters, emoji/symbol-only
   names, URLs/emails/phone-like names, and repeat spam.
   ============================================================ */
(function (root) {
  'use strict';

  var ERROR = "That name isn't available. Choose another.";

  /* Protected identities: blocked anywhere inside the
     normalized name. "signal", "keeper", or "camera" alone
     stay allowed — only the full identity roots block. */
  var PROTECTED_ROOTS = [
    'signalkeeper', 'keeperofthesignal', 'camerasdecoded',
    'cynetis', 'marisolluna', 'kenjitanaka', 'vivianhart',
    'zorasol'
  ];

  /* Official-role words: blocked as a whole token, or glued
     to the front/back of a longer name (cdadmin, adminjohn,
     supportteam). Substring-only matches stay allowed so
     real names survive (Badminton, Staffan, Officially). */
  var OFFICIAL_ROOTS = [
    'admin', 'administrator', 'moderator', 'founder',
    'official', 'support', 'staff', 'security', 'billing',
    'helpdesk', 'sysadmin'
  ];

  /* Exact reserved usernames (system routes / house names). */
  var RESERVED_EXACT = [
    'admin', 'administrator', 'root', 'api', 'support',
    'help', 'billing', 'login', 'signin', 'signout',
    'signup', 'auth', 'settings', 'dashboard', 'app',
    'system', 'null', 'undefined', 'test', 'dev',
    'official', 'moderator', 'mod', 'staff', 'security',
    'privacy', 'terms', 'about', 'contact', 'blog', 'shop',
    'store', 'pro', 'premium', 'founding', 'founder',
    'camerasdecoded', 'cameras-decoded', 'cynetis',
    'cynetis-7', 'signalkeeper', 'signal-keeper'
  ];

  /* Inappropriate roots. CONTAINS: strong terms with no
     common innocent word around them. EDGE: token, prefix,
     or suffix only, so Scunthorpe / grape / torpedo /
     Essex / Cumberland survive. Short ambiguous words that
     are also real names (Dick) are deliberately absent. */
  var BAD_CONTAINS = [
    'fuck', 'bitch', 'bastard', 'asshole', 'nigger',
    'nigga', 'faggot', 'blowjob', 'handjob', 'motherfuck',
    'childporn', 'pedophile', 'paedophile'
  ];
  var BAD_EDGE = [
    'shit', 'cunt', 'whore', 'slut', 'pussy', 'porn',
    'cock', 'penis', 'vagina', 'rape', 'rapist', 'pedo',
    'retard', 'kike', 'spic', 'chink', 'wetback', 'tranny',
    'cumshot', 'dickhead', 'dumbass', 'jackass', 'bullshit',
    'horseshit', 'dipshit', 'shithead', 'fuckhead'
  ];

  /* Homoglyph / lookalike fold: Cyrillic, Greek, and common
     Latin extensions that render like ASCII letters. */
  var LOOKALIKES = {
    'а': 'a', 'е': 'e', 'о': 'o', 'р': 'p', 'с': 'c',
    'у': 'y', 'х': 'x', 'і': 'i', 'ї': 'i', 'ј': 'j',
    'ѕ': 's', 'һ': 'h', 'ԁ': 'd', 'ԝ': 'w', 'ԛ': 'q',
    'α': 'a', 'β': 'b', 'ε': 'e', 'ι': 'i', 'κ': 'k',
    'ν': 'v', 'ο': 'o', 'ρ': 'p', 'τ': 't', 'υ': 'u',
    'χ': 'x', 'ω': 'w', 'ß': 'ss', 'æ': 'ae', 'œ': 'oe',
    'ø': 'o', 'å': 'a', 'ð': 'd', 'þ': 'th', 'ł': 'l',
    'đ': 'd', 'ı': 'i', 'ŋ': 'n', 'ƒ': 'f', 'ℓ': 'l',
    'ο': 'o', 'с': 'c'
  };

  var LEET = {
    '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's',
    '7': 't', '8': 'b', '9': 'g', '@': 'a', '$': 's',
    '!': 'i', '|': 'i', '+': 't'
  };

  /* Invisible / direction-flipping characters: zero-width,
     bidi controls, soft hyphen, BOM, C0/C1 controls. */
  var INVISIBLE_RE = /[\u0000-\u001F\u007F-\u009F\u00AD\u061C\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/;

  function foldLookalikes(s) {
    return s.replace(/[\u00C0-\u024F\u0370-\u03FF\u0400-\u04FF\u1E00-\u1EFF]/g, function (ch) {
      var lower = ch.toLowerCase();
      if (LOOKALIKES[lower]) return LOOKALIKES[lower];
      /* Accent fold: NFKD then drop combining marks. */
      var decomposed = lower.normalize ? lower.normalize('NFKD') : lower;
      return decomposed.replace(/[\u0300-\u036F]/g, '');
    });
  }

  /* Canonical comparison form: fullwidth folded, accents and
     homoglyphs folded, leetspeak translated, everything but
     a-z0-9 stripped, repeated letters collapsed so
     "signaalkeeper" and "fuuuck" match their roots. */
  function normalize(name) {
    var s = String(name == null ? '' : name);
    if (s.normalize) s = s.normalize('NFKC');
    s = foldLookalikes(s.toLowerCase());
    s = s.replace(/[01345789@$!|+]/g, function (ch) { return LEET[ch] || ch; });
    s = s.replace(/[^a-z0-9]/g, '');
    s = s.replace(/(.)\1+/g, '$1');
    return s;
  }

  function tokens(name) {
    var s = String(name == null ? '' : name);
    if (s.normalize) s = s.normalize('NFKC');
    s = foldLookalikes(s.toLowerCase());
    s = s.replace(/[01345789@$!|+]/g, function (ch) { return LEET[ch] || ch; });
    return s.split(/[^a-z0-9]+/).filter(Boolean).map(function (t) {
      return t.replace(/(.)\1+/g, '$1');
    });
  }

  function edgeMatch(normalized, tokenList, rootWord, suffixMin) {
    if (tokenList.indexOf(rootWord) !== -1) return true;
    if (normalized === rootWord) return true;
    /* Glued to front/back of one token with a real remainder,
       so short innocent completions (Staffan, Officially,
       torpedo) survive. Per-token, so "Staffan Lind" is not
       read as staff + an. */
    var units = tokenList.length ? tokenList : [normalized];
    for (var i = 0; i < units.length; i++) {
      var u = units[i];
      if (u.indexOf(rootWord) === 0 && u.length - rootWord.length >= 3) return true;
      if (u.length > rootWord.length &&
          u.slice(-rootWord.length) === rootWord &&
          u.length - rootWord.length >= (suffixMin || 2)) return true;
    }
    return false;
  }

  /* Returns 'protected' | 'inappropriate' | null. */
  function collapse(s) { return s.replace(/(.)\1+/g, '$1'); }
  PROTECTED_ROOTS = PROTECTED_ROOTS.map(collapse);
  OFFICIAL_ROOTS = OFFICIAL_ROOTS.map(collapse);
  BAD_CONTAINS = BAD_CONTAINS.map(collapse);
  BAD_EDGE = BAD_EDGE.map(collapse);

  function nameProblem(name) {
    var normalized = normalize(name);
    if (!normalized) return null;
    var tokenList = tokens(name);
    var i;
    for (i = 0; i < PROTECTED_ROOTS.length; i++) {
      if (normalized.indexOf(PROTECTED_ROOTS[i]) !== -1) return 'protected';
    }
    for (i = 0; i < OFFICIAL_ROOTS.length; i++) {
      if (edgeMatch(normalized, tokenList, OFFICIAL_ROOTS[i])) return 'protected';
    }
    for (i = 0; i < BAD_CONTAINS.length; i++) {
      if (normalized.indexOf(BAD_CONTAINS[i]) !== -1) return 'inappropriate';
    }
    for (i = 0; i < BAD_EDGE.length; i++) {
      if (edgeMatch(normalized, tokenList, BAD_EDGE[i], 4)) return 'inappropriate';
    }
    return null;
  }

  function exceptionAllows(value, ctx, problem) {
    if (!ctx) return false;
    /* Unchanged existing name always saves (profile syncs,
       settings saves that do not touch the name). */
    if (ctx.current != null && String(value) === String(ctx.current)) return true;
    /* The owner/admin account itself may carry the protected
       identity; nobody else may claim it. Inappropriate
       names stay blocked even for admin. */
    if ((ctx.isAdmin || ctx.role === 'admin') && problem === 'protected') return true;
    return false;
  }

  var USERNAME_RE = /^[a-z0-9][a-z0-9_.-]{1,22}[a-z0-9]$/;

  /* Username: existing format rules + name policy.
     Returns 'format' | 'reserved' | 'protected' |
     'inappropriate' | null. */
  function usernameProblem(u, ctx) {
    u = String(u == null ? '' : u).toLowerCase();
    if (INVISIBLE_RE.test(u)) return 'format';
    if (!USERNAME_RE.test(u)) return 'format';
    if (/[._-]{2}/.test(u)) return 'format';
    if (/(.)\1{4,}/.test(u)) return 'format';
    if (RESERVED_EXACT.indexOf(u) !== -1) {
      return exceptionAllows(u, ctx, 'protected') ? null : 'reserved';
    }
    var problem = nameProblem(u);
    if (problem && !exceptionAllows(u, ctx, problem)) return problem;
    return null;
  }

  /* Display name: a real name a person shoots under.
     Returns 'format' | 'protected' | 'inappropriate' | null. */
  function displayNameProblem(name, ctx) {
    var raw = String(name == null ? '' : name);
    var trimmed = raw.trim();
    if (exceptionAllows(trimmed, ctx, 'protected') &&
        ctx && ctx.current != null && trimmed === String(ctx.current)) {
      return null;
    }
    if (trimmed.length < 2 || trimmed.length > 50) return 'format';
    if (INVISIBLE_RE.test(raw)) return 'format';
    /* URLs, emails, handles-as-contact-info. */
    if (/(https?:\/\/|www\.|\.com\b|\.net\b|\.org\b|\.io\b|\.co\b|@[a-z0-9-]+\.[a-z]{2,})/i.test(trimmed)) {
      return 'format';
    }
    var letters = (trimmed.match(/\p{L}/gu) || []).length;
    var digits = (trimmed.match(/[0-9]/g) || []).length;
    var symbols = (trimmed.match(/[\p{S}\p{P}]/gu) || []).length;
    /* Emoji/symbol-only or symbol-heavy names, and names
       with no real letters, are not names. One camera emoji
       after a real name still passes. */
    if (letters < 2) return 'format';
    if (symbols > 2 && symbols >= letters) return 'format';
    /* Phone-like: a long digit run or mostly digits. */
    if (/[0-9][0-9\s().-]{5,}[0-9]/.test(trimmed) && digits >= 7) return 'format';
    if (digits > letters) return 'format';
    /* Repeat spam: aaaaa, or the same token over and over. */
    if (/(.)\1{4,}/u.test(trimmed)) return 'format';
    var tokenList = tokens(trimmed);
    if (tokenList.length >= 3 &&
        tokenList.every(function (t) { return t === tokenList[0]; })) return 'format';
    var problem = nameProblem(trimmed);
    if (problem && !exceptionAllows(trimmed, ctx, problem)) return problem;
    return null;
  }


  /* Introduction / bio role claims. Mentioning the Signal
     Keeper, Cynetis-7, or a mentor is fine ("judged by the
     Signal Keeper", "learning from Marisol Luna"); claiming
     to BE them, or to hold an official CD role, is not.
     Admin (the owner) is exempt; unchanged text saves. */
  var CLAIM_IDENTITIES = '(signal keeper|cameras decoded|cynetis(?:-? ?7)?|marisol luna|kenji tanaka|vivian hart|zora sol)';
  var CLAIM_PATTERNS = [
    new RegExp("\\b(i am|i'm|im|this is|official|real|the real|actual)\\b[^.!?]{0,40}\\b" + CLAIM_IDENTITIES + "\\b", 'i'),
    new RegExp('\\b' + CLAIM_IDENTITIES + '\\b[^.!?]{0,20}\\b(here|official|account)\\b', 'i'),
    /\bfounder\b[^.!?]{0,40}\bcameras decoded\b/i,
    /\bcameras decoded\b[^.!?]{0,40}\bfounder\b/i,
    /\b(cd|cameras decoded)\s+(admin|administrator|support|staff|official|moderator)\b/i,
    /\b(admin|administrator|moderator|support team|staff)\b[^.!?]{0,30}\b(cameras decoded|cd)\b/i
  ];
  function claimProblem(text, ctx) {
    var raw = String(text == null ? '' : text);
    if (!raw.trim()) return null;
    if (ctx && ctx.current != null && raw.trim() === String(ctx.current).trim()) return null;
    if (ctx && (ctx.isAdmin || ctx.role === 'admin')) return null;
    /* Fold accents/homoglyphs so disguised claims still read. */
    var folded = foldLookalikes(raw.toLowerCase());
    for (var i = 0; i < CLAIM_PATTERNS.length; i++) {
      if (CLAIM_PATTERNS[i].test(folded)) return 'protected';
    }
    return null;
  }

  /* Club/group names use display-name rules; slugs use
     username rules with hyphens. */
  function clubNameProblem(name, ctx) { return displayNameProblem(name, ctx); }
  function slugProblem(slug, ctx) {
    var s = String(slug == null ? '' : slug).toLowerCase();
    if (INVISIBLE_RE.test(s)) return 'format';
    if (!/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/.test(s)) return 'format';
    if (/--/.test(s)) return 'format';
    var problem = nameProblem(s);
    if (problem && !exceptionAllows(s, ctx, problem)) return problem;
    return null;
  }

  /* Social sign-in display names arrive from the provider;
     an unusable one becomes blank so setup asks for a name
     instead of publishing an impersonation. */
  function safeDisplayName(name, ctx) {
    var v = String(name == null ? '' : name).trim();
    return displayNameProblem(v, ctx) ? '' : v;
  }

  /* House artwork: exact known asset hashes/URLs may not be
     uploaded as a personal avatar. Exact-byte only — a
     cropped or recompressed copy evades this and is handled
     by report + admin avatar removal. */
  var HOUSE_AVATAR_HASHES = [
    'ed6ee1208248017fcfb686df3a3574bf69f6c7fbcc7adc337b5f5e07f997b374', /* cynetis-7-character.png */
    'e68c6cacfda553881ea891a5b0473b0b1485a5755a660b0be51fcce2e6d0ae4a', /* cynetis-avatar.png */
    '525c0e2f52c47f9b22417a2b4784d27d34e1730753ee610094fd47e4e46c5079', /* images/cynetis-7-the-entity.png */
    'c4a95bf1e143e732cafef7fe654ae34a47647f4205e8b7e42d69c72dc80901c7', /* cameras-decoded-logo.png */
    '0b77da15f25a111feb7e1e322fe7c8c860509eb8d19959531af4292800599e81', /* cameras-decoded-transparent-logo.png */
    'a2a3f91088d0628db58fb24d843f2ce4e177457becc74f685108f079d46a5bf3', /* cameras-decoded-globe.png / cynetis-7-camdec-logo.png */
    '35024a162b63abd1ea29de6b3d2d955a4e1c0742d41c739670411ecc18f03c53', /* crew/cynetis-7-crew.png */
    'f2d6e4fef2272bd9e4be08180dc3731b014d0ea7505201658e2ae2fee76e3a2f', /* crew/kenji-tanaka.png */
    '700baa12bec4a85f53d6b3d03b1aa3757f8cc359f90b1e29e419ded979778202', /* crew/marisol-luna.png */
    '04f4281db781a23b8c3743c84b43ffe5378556d15676e52a39ea98e67a277e4e', /* crew/signal-keeper.png */
    'bda2081bbdaf771850569e05b7b39feec062c8cabb4535efb01a009cb0fab878', /* crew/vivian-hart.png */
    '9d0208d689b7c69810d2e45dd64f9ed627abe29757de02b0486016610be78a87', /* crew/zora-sol.png */
    '3980089c711787975f93ad020359b8a614603e9a16eb9fb73abd3028ada20c3f'  /* crew/house-avatar.jpg */
  ];
  var HOUSE_AVATAR_URL_RE = /(cynetis-7-character|cynetis-avatar|cynetis-7-the-entity|cameras-decoded-logo|cameras-decoded-transparent-logo|cameras-decoded-globe|cynetis-7-camdec-logo|images\/crew\/(cynetis-7-crew|kenji-tanaka|marisol-luna|signal-keeper|vivian-hart|zora-sol|house-avatar))\.(png|jpe?g|webp)/i;
  function isHouseAvatarUrl(url, ctx) {
    if (ctx && (ctx.isAdmin || ctx.role === 'admin')) return false;
    return HOUSE_AVATAR_URL_RE.test(String(url || ''));
  }
  function isHouseAvatarFile(file, ctx) {
    if (ctx && (ctx.isAdmin || ctx.role === 'admin')) return Promise.resolve(false);
    if (!file || !root.crypto || !root.crypto.subtle || !file.arrayBuffer) {
      return Promise.resolve(false);
    }
    return file.arrayBuffer().then(function (buf) {
      return root.crypto.subtle.digest('SHA-256', buf);
    }).then(function (digest) {
      var hex = Array.prototype.map.call(new Uint8Array(digest), function (b) {
        return ('0' + b.toString(16)).slice(-2);
      }).join('');
      return HOUSE_AVATAR_HASHES.indexOf(hex) !== -1;
    }).catch(function () { return false; });
  }

  var api = {
    ERROR: ERROR,
    normalize: normalize,
    nameProblem: nameProblem,
    usernameProblem: usernameProblem,
    displayNameProblem: displayNameProblem,
    claimProblem: claimProblem,
    clubNameProblem: clubNameProblem,
    slugProblem: slugProblem,
    safeDisplayName: safeDisplayName,
    isHouseAvatarUrl: isHouseAvatarUrl,
    isHouseAvatarFile: isHouseAvatarFile
  };

  root.CDNamePolicy = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
