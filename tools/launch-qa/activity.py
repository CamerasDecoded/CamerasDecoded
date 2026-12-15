#!/usr/bin/env python3
"""
Launch QA activity script for Cameras Decoded.

Simulates realistic daily activity for the 4 launch accounts to catch
site issues before real users encounter them.

Credentials: read from LAUNCH_ACCOUNTS_JSON env var (JSON array of
{"username": ..., "email": ..., "password": ...}). The cron worker
fetches these from Secure Vault (custom.launch-accounts) at runtime.
NEVER log passwords.

Usage:
    LAUNCH_ACCOUNTS_JSON='[...]' python3 activity.py

Output:
    Appends timestamped findings to ~/workspace/launch-qa/ISSUES.md
"""

import json
import os
import socket
import sys
import time
import traceback
from datetime import datetime, timezone

SITE = "https://camerasdecoded.com"
REPORT = os.environ.get("QA_REPORT_PATH", os.path.expanduser("~/workspace/launch-qa/ISSUES.md"))
STATE_DIR = "/tmp/launch-qa-state"

# Per-account action plans (slightly different to vary coverage)
PLANS = {
    "maya.shoots": ["dashboard", "field_manual", "arcade_flashcards", "arena_submit"],
    "lightchaser_jo": ["dashboard", "arena_daily", "leaderboard", "arena_submit"],
    "aperture.ann": ["arcade", "dashboard", "arena_daily_vote", "arena_submit"],
    "shutterbug_mike": ["leaderboard", "arena_daily", "dashboard", "arena_submit"],
}


def _chicago_ymd():
    """Today's date in America/Chicago as YYYY-MM-DD (matches missions.html)."""
    from datetime import timedelta
    # Chicago is UTC-5 (CDT) in October; use a fixed offset approach via
    # time module to avoid pytz dependency
    import time as _time
    # Get current UTC, apply Chicago offset (CDT = UTC-5)
    utc_now = datetime.now(timezone.utc)
    # Determine if DST is in effect for Chicago (rough: Mar-Nov)
    # For simplicity in the QA window, use -5 (CDT)
    chicago = utc_now - timedelta(hours=5)
    return chicago.strftime("%Y-%m-%d")


"""
Theme-aware Arena seed photo system
=====================================
The QA script submits one seed entry per QA account per Arena round so
visitors always see example photos. Seeds must be REAL photographs that
match the day's challenge theme (user rule: no AI/generated illustrations,
no randoms — entries must be relevant to the challenge).

How it works:
  1. action_arena_submit reads the round's prompt text (brief/text/title)
     from Firestore via the page's own Firebase.
  2. _match_theme() scans the prompt for keywords and returns a theme key.
  3. _make_seed_image(username, theme) picks a deterministic photo from
     SEED_PHOTO_LIBRARY[theme] (per-account via md5, so the 4 accounts
     get 4 different photos), downloads it, and returns base64 JPEG.

How to add a new theme in the future:
  1. Add a key to SEED_PHOTO_LIBRARY with 4 direct image URLs.
     - URLs must be DIRECT image links (not page URLs).
     - Verify each with: curl -sI -A 'Mozilla/5.0' <url>
       (expect HTTP 200 + content-type image/*).
     - Prefer Pexels (images.pexels.com), Unsplash (images.unsplash.com),
       Wikimedia Commons. Avoid hotlink-protected hosts.
  2. Add a matching key to THEME_KEYWORDS with a list of lowercase
     substrings to look for in the challenge prompt.
  3. Place more specific themes EARLIER in THEME_KEYWORDS — matching
     stops at the first hit, so "golden hour" must come before "portrait"
     or "nature" to win on prompts like "Golden Hour Portrait".
"""

# ---------------------------------------------------------------------------
# Seed photo library: theme -> 4 direct image URLs (all verified 200/image/*)
# ---------------------------------------------------------------------------
SEED_PHOTO_LIBRARY = {
    "hands": [
        # carpenter hands with chisel
        "https://www.woodennickelmt.com/wp-content/uploads/sites/479/2024/03/Carpenter-hands-working-with-a-chisel-and-carving-tools-488603598.jpg",
        # woodcarver hands (pexels)
        "https://images.pexels.com/photos/18709054/pexels-photo-18709054/free-photo-of-ferfi-kezek-dolgozo-kezmuves.jpeg?w=600",
        # potter hands on wheel
        "https://bunnyears.com/wp-content/uploads/2018/03/pottery-2784562_1920.jpg",
        # chef hands preparing vegetables
        "https://static.vecteezy.com/system/resources/thumbnails/078/773/747/small/a-chef-prepares-food-from-fresh-vegetables-in-the-kitchen-lettuce-salad-prepared-by-the-cook-hands-vegetarian-cuisine-photo.jpg",
    ],
    "texture": [
        # weathered wood grain close-up
        "https://static.vecteezy.com/system/resources/thumbnails/081/332/010/small/stunning-wood-grain-textures-detailed-closeup-of-ancient-weathered-and-intricately-swirled-wooden-surface-reveals-natural-beauty-and-complex-patterns-perfect-for-backgrounds-and-design-inspiration-photo.jpg",
        # old wood plank with knot
        "https://static.vecteezy.com/system/resources/thumbnails/071/482/034/small/detailed-texture-of-an-old-weathered-wood-plank-with-a-natural-knot-photo.jpeg",
        # weathered wooden planks
        "https://static.vecteezy.com/system/resources/thumbnails/053/200/726/small/detailed-texture-of-weathered-wooden-planks-in-natural-tones-photo.jpeg",
        # concrete/graffiti texture (pexels)
        "https://images.pexels.com/photos/14070662/pexels-photo-14070662.jpeg?cs=srgb&dl=pexels-krakograff-textures-124842124-14070662.jpg&fm=jpg",
    ],
    "street": [
        # city street (pexels)
        "https://images.pexels.com/photos/378570/pexels-photo-378570.jpeg?auto=compress&cs=tinysrgb&w=1260&h=750&dpr=1",
        "https://images.pexels.com/photos/1786768/pexels-photo-1786768.jpeg?auto=compress&cs=tinysrgb&w=600&loading=lazy",
        "https://images.pexels.com/photos/2056735/pexels-photo-2056735.jpeg?auto=compress&cs=tinysrgb&h=650&w=940",
        "https://images.pexels.com/photos/12206301/pexels-photo-12206301.jpeg?auto=compress&cs=tinysrgb&w=1920",
    ],
    "portrait": [
        # natural-light portraits (pexels)
        "https://images.pexels.com/photos/10029667/pexels-photo-10029667.jpeg?w=600",
        "https://images.pexels.com/photos/1902643/pexels-photo-1902643.jpeg?cs=srgb&dl=fashion-portrait-portrait-photography-1902643.jpg&fm=jpg",
        "https://images.pexels.com/photos/9031636/pexels-photo-9031636.jpeg?w=600",
        "https://images.pexels.com/photos/18367877/pexels-photo-18367877.jpeg?auto=compress&cs=tinysrgb&w=1260&h=750&dpr=1",
    ],
    "nature": [
        # landscapes (pexels)
        "https://images.pexels.com/photos/16918439/pexels-photo-16918439.jpeg?auto=compress&cs=tinysrgb&h=650&w=940",
        "https://images.pexels.com/photos/2932022/pexels-photo-2932022.jpeg?auto=compress&cs=tinysrgb&dpr=2&w=500",
        "https://images.pexels.com/photos/618833/pexels-photo-618833.jpeg?auto=compress&cs=tinysrgb&dpr=2&h=650&w=940",
        "https://images.pexels.com/photos/18615707/pexels-photo-18615707.jpeg?auto=compress&cs=tinysrgb&w=1260&h=750&dpr=1",
    ],
    "architecture": [
        # buildings (pexels)
        "https://images.pexels.com/photos/14491729/pexels-photo-14491729.jpeg?auto=compress&cs=tinysrgb&w=600",
        "https://images.pexels.com/photos/6734236/pexels-photo-6734236.jpeg?auto=compress&cs=tinysrgb&dpr=1&w=500",
        "https://images.pexels.com/photos/934350/pexels-photo-934350.jpeg?auto=compress&cs=tinysrgb&dpr=1&w=500",
        "https://images.pexels.com/photos/7017222/pexels-photo-7017222.jpeg?cs=tinysrgb&dpr=1&w=500",
    ],
    "food": [
        # food photography (pexels)
        "https://images.pexels.com/photos/9031942/pexels-photo-9031942.jpeg?auto=compress&cs=tinysrgb&w=600&loading=lazy",
        "https://images.pexels.com/photos/6262224/pexels-photo-6262224.jpeg?auto=compress&cs=tinysrgb&w=600",
        "https://images.pexels.com/photos/7218637/pexels-photo-7218637.jpeg?auto=compress&cs=tinysrgb&dpr=1&w=500",
        "https://images.pexels.com/photos/3551658/pexels-photo-3551658.jpeg?auto=compress&cs=tinysrgb&w=300",
    ],
    "animals": [
        # wildlife (pexels)
        "https://images.pexels.com/photos/792381/pexels-photo-792381.jpeg?auto=compress&cs=tinysrgb&w=1400",
        "https://images.pexels.com/photos/35369625/pexels-photo-35369625.jpeg?auto=compress&cs=tinysrgb&w=600&loading=lazy",
        "https://images.pexels.com/photos/12376936/pexels-photo-12376936.jpeg?auto=compress&cs=tinysrgb&w=750",
        "https://images.pexels.com/photos/25960853/pexels-photo-25960853.jpeg?auto=compress&cs=tinysrgb&w=1200",
    ],
    "golden_hour": [
        # backlit / sunset portraits (pexels)
        "https://images.pexels.com/photos/4780696/pexels-photo-4780696.jpeg?w=1260&h=750&dpr=1",
        "https://images.pexels.com/photos/13023091/pexels-photo-13023091.jpeg?auto=compress&cs=tinysrgb&w=600",
        "https://images.pexels.com/photos/7431448/pexels-photo-7431448.jpeg?auto=compress&cs=tinysrgb&w=600&loading=lazy",
        "https://images.pexels.com/photos/17731973/pexels-photo-17731973/free-photo-of-a-woman-with-her-hair-blowing-in-the-wind-at-sunset.jpeg?auto=compress&cs=tinysrgb&w=600",
    ],
    "night": [
        # neon / night city (pexels)
        "https://images.pexels.com/photos/28283544/pexels-photo-28283544/free-photo-of-neon-vej.jpeg?auto=compress&w=800",
        "https://images.pexels.com/photos/10952174/pexels-photo-10952174.jpeg?w=1260&h=750&dpr=1",
        "https://images.pexels.com/photos/2337920/pexels-photo-2337920.jpeg?auto=compress&cs=tinysrgb&h=627&fit=crop&w=1200",
        "https://images.pexels.com/photos/17089483/pexels-photo-17089483.jpeg?w=600",
    ],
    "macro": [
        # close-up details (pexels)
        "https://images.pexels.com/photos/2471457/pexels-photo-2471457.jpeg?auto=compress&cs=tinysrgb&w=750",
        "https://images.pexels.com/photos/31078012/pexels-photo-31078012.jpeg?w=600",
        "https://images.pexels.com/photos/24988684/pexels-photo-24988684.jpeg?auto=compress&cs=tinysrgb&dpr=1&w=500",
        "https://images.pexels.com/photos/11047652/pexels-photo-11047652.jpeg?auto=compress&cs=tinysrgb&w=1600&lazy=load",
    ],
    "motion": [
        # action / movement (pexels)
        "https://images.pexels.com/photos/4632094/pexels-photo-4632094.jpeg?auto=compress&cs=tinysrgb&dpr=2&w=500",
        "https://images.pexels.com/photos/6460486/pexels-photo-6460486.jpeg?auto=compress&cs=tinysrgb&w=1260&h=750&dpr=1",
        "https://images.pexels.com/photos/6460520/pexels-photo-6460520.jpeg?auto=compress&cs=tinysrgb&w=600",
        "https://images.pexels.com/photos/6460525/pexels-photo-6460525.jpeg?auto=compress&cs=tinysrgb&w=600",
    ],
    # Fallback when no theme matches: one strong photo from 4 different
    # themes so the 4 accounts still get visual variety.
    "default": [
        "https://images.pexels.com/photos/378570/pexels-photo-378570.jpeg?auto=compress&cs=tinysrgb&w=1260&h=750&dpr=1",
        "https://images.pexels.com/photos/16918439/pexels-photo-16918439.jpeg?auto=compress&cs=tinysrgb&h=650&w=940",
        "https://images.pexels.com/photos/10029667/pexels-photo-10029667.jpeg?w=600",
        "https://images.pexels.com/photos/792381/pexels-photo-792381.jpeg?auto=compress&cs=tinysrgb&w=1400",
    ],
}

# ---------------------------------------------------------------------------
# Theme keywords: matched against the round's prompt text (lowercased).
# ORDER MATTERS — first match wins, so specific themes go before general
# ones (e.g. "golden hour" beats "portrait" on "Golden Hour Portrait").
# ---------------------------------------------------------------------------
THEME_KEYWORDS = {
    "hands": ["hand", "hands", "finger", "fingers", "palm", "grip",
              "craft", "artisan", "maker"],
    "golden_hour": ["golden hour", "sunset", "sunrise", "dusk", "dawn",
                    "backlit", "rim light", "rim-light", "warm light",
                    "evening light", "low sun"],
    "night": ["night", "after dark", "neon", "long exposure", "stars",
              "astrophotography", "milky way", "city lights", "nocturne"],
    "macro": ["macro", "close-up", "closeup", "close up", "tiny",
              "insect", "dew", "petal", "small details"],
    "motion": ["motion", "movement", "action", "blur", "speed", "dance",
               "dancer", "sports", "running", "freeze", "panning"],
    "texture": ["texture", "surface", "pattern", "grain", "rough",
                "smooth", "bark", "stone", "wall texture", "abstract detail"],
    "street": ["street", "urban", "city", "downtown", "sidewalk",
               "candid", "stranger", "metropolis", "alley"],
    "portrait": ["portrait", "face", "person", "people", "human",
                 "model", "eyes", "expression", "self-portrait"],
    "nature": ["nature", "landscape", "mountain", "forest", "tree",
               "lake", "river", "meadow", "wilderness", "outdoors",
               "seascape", "desert"],
    "architecture": ["architecture", "building", "buildings", "structure",
                     "facade", "skyscraper", "bridge", "geometric",
                     "interior"],
    "food": ["food", "meal", "dish", "cooking", "kitchen", "restaurant",
             "recipe", "culinary", "eat", "chef"],
    "animals": ["animal", "animals", "wildlife", "pet", "dog", "cat",
                "bird", "creature", "horse", "safari"],
}


def _match_theme(prompt_text):
    """Return the theme key best matching the challenge prompt.

    Scans THEME_KEYWORDS in order; first theme with any keyword found
    (case-insensitive substring) wins. Returns "default" for empty
    prompts or no match — never raises.
    """
    if not prompt_text:
        return "default"
    text = prompt_text.lower()
    for theme, keywords in THEME_KEYWORDS.items():
        if any(kw in text for kw in keywords):
            return theme
    return "default"


def _make_seed_image(username, theme="default"):
    """Download a real photo matching the challenge theme for Arena seeding.

    Returns (base64_jpeg, width, height). The photo is picked
    deterministically per account (md5 of username) so the 4 QA accounts
    get 4 different photos from the theme's list. Falls back to the
    "default" set for unknown themes.
    """
    import base64
    import hashlib
    import urllib.request

    photos = SEED_PHOTO_LIBRARY.get(theme) or SEED_PHOTO_LIBRARY["default"]

    # Deterministic pick per account+theme for variety: the same account
    # gets a different photo when the theme changes, and accounts spread
    # across the theme's photos.
    h = int(hashlib.md5((username + "|" + theme).encode()).hexdigest(), 16)
    url = photos[h % len(photos)]

    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=30) as resp:
        data = resp.read()

    b64 = base64.b64encode(data).decode()
    return b64, 800, 1000


def action_arena_submit(page, collector, account):
    """Submit one seed entry to the current daily Arena round.

    Skips if: no live round, round not open, or account already entered.
    Uses the page's own Firebase (window.db) and CDUpload (Cloudinary)
    so no secrets are hardcoded. Blind model (2026-12-15): one batch —
    entrants marker + random-id entry + _private. The EXAMPLE chip
    cannot be stamped from a client (rules allow only the five entry
    keys); seed entries render as ordinary blind entries.
    """
    username = account["username"]
    page_name = "arena_submit"

    if not visit(page, collector, account, "/missions.html",
                 page_name, wait_ms=6000):
        return

    try:
        round_id = "c-" + _chicago_ymd()

        # Check round state + existing entry via page's Firebase
        state = page.evaluate("""(roundId) => {
            return (async () => {
                try {
                    if (typeof window.db === 'undefined' || !window.db) {
                        return { ok: false, reason: 'no db' };
                    }
                    var user = (window.firebase && firebase.auth &&
                                firebase.auth().currentUser) || null;
                    if (!user) return { ok: false, reason: 'not logged in' };
                    var roundSnap = await window.db.collection('arenaRounds')
                        .doc(roundId).get();
                    if (!roundSnap.exists) {
                        return { ok: false, reason: 'no round doc' };
                    }
                    var rd = roundSnap.data() || {};
                    if (rd.state !== 'open') {
                        return { ok: false, reason: 'round not open: ' + rd.state };
                    }
                    // Already entered? Marker first, legacy uid doc as
                    // fallback. Entries are create-only by rules — there
                    // is no replace path, so skip instead of deleting.
                    var roundRef = window.db.collection('arenaRounds').doc(roundId);
                    var markerSnap = await roundRef.collection('entrants').doc(user.uid).get();
                    if (markerSnap.exists) {
                        return { ok: false, reason: 'already entered' };
                    }
                    var legacySnap = await roundRef.collection('entries').doc(user.uid).get();
                    if (legacySnap.exists) {
                        return { ok: false, reason: 'already entered (legacy)' };
                    }
                    // Entry lane vocabulary is daily|mission; the round
                    // doc says challenge|mission.
                    var lane = rd.lane === 'mission' ? 'mission' : 'daily';
                    var prompt = rd.brief || rd.text || rd.title || '';
                    return { ok: true, uid: user.uid,
                             name: (window.USER && window.USER.name) || 'Operator',
                             lane: lane, prompt: prompt };
                } catch (e) {
                    return { ok: false, reason: 'check failed: ' + (e.message || e) };
                }
            })();
        }""", round_id)

        if not state.get("ok"):
            log(f"{username}: arena_submit skipped ({state.get('reason')})")
            return

        uid = state["uid"]
        author_name = state["name"]
        lane = state["lane"]

        # Match the challenge theme and pick a relevant seed photo
        theme = _match_theme(state.get("prompt", ""))
        log(f"{username}: arena_submit theme={theme}")
        img_b64, _, _ = _make_seed_image(username, theme)

        # Upload via the page's CDUpload (Cloudinary — the rules only
        # accept res.cloudinary.com entry images), then write the blind
        # batch via window.db — mirroring missions.html submitEntry().
        result = page.evaluate("""async (args) => {
            var roundId = args.roundId, uid = args.uid,
                lane = args.lane, authorName = args.authorName,
                imgB64 = args.imgB64;
            try {
                if (!window.CDUpload || !window.CDUpload.upload) {
                    return { ok: false, reason: 'CDUpload not available' };
                }
                // base64 -> Blob
                var bin = atob(imgB64);
                var arr = new Uint8Array(bin.length);
                for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
                var blob = new Blob([arr], { type: 'image/jpeg' });
                var up = await window.CDUpload.upload(blob, 'arena-entry.jpg');
                if (!up || !up.url) {
                    return { ok: false, reason: 'cloudinary upload failed' };
                }
                var roundRef = window.db.collection('arenaRounds').doc(roundId);
                var entryRef = roundRef.collection('entries').doc();
                var batch = window.db.batch();
                batch.set(roundRef.collection('entrants').doc(uid), {
                    entryId: entryRef.id,
                    createdAt: firebase.firestore.FieldValue.serverTimestamp()
                });
                batch.set(entryRef, {
                    imgUrl: up.url,
                    submittedAt: firebase.firestore.FieldValue.serverTimestamp(),
                    roundId: roundId,
                    lane: lane,
                    swept: false
                });
                batch.set(entryRef.collection('_private').doc('data'), {
                    authorUid: uid,
                    authorName: authorName,
                    publicId: up.publicId || ''
                });
                await batch.commit();
                return { ok: true, imgUrl: up.url, entryId: entryRef.id };
            } catch (e) {
                return { ok: false,
                         reason: 'submit failed: ' + (e.message || e) };
            }
        }""", {"roundId": round_id, "uid": uid, "lane": lane,
               "authorName": author_name, "imgB64": img_b64})

        if result.get("ok"):
            log(f"{username}: arena_submit OK — seed entry in {round_id}")
        else:
            # Don't file high-severity for expected skips; medium for real failures
            sev = "low" if "CDUpload not available" in str(result.get("reason")) else "medium"
            collector.add(sev, username, page_name,
                          f"Seed entry failed: {result.get('reason')}")
    except Exception as e:
        collector.add("medium", username, page_name,
                      f"arena_submit exception: {str(e)[:200]}")


def log(msg):
    ts = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")
    print(f"[{ts}] {msg}", flush=True)


def append_report(lines):
    os.makedirs(os.path.dirname(REPORT), exist_ok=True)
    if not os.path.exists(REPORT):
        with open(REPORT, "w") as f:
            f.write("# Launch QA Issue Report\n\n")
            f.write("Accumulating findings from automated daily activity runs ")
            f.write("by the 4 launch accounts. Issues are reported, not fixed.\n\n")
    with open(REPORT, "a") as f:
        f.write("\n".join(lines) + "\n")


class IssueCollector:
    def __init__(self):
        self.issues = []  # (severity, account, page, description)

    def add(self, severity, account, page, description):
        # Never allow passwords into the report
        for secret_word in ("password", "passwd", "pwd"):
            if secret_word in description.lower():
                description = "[REDACTED - contained credential-like text]"
                break
        self.issues.append((severity, account, page, description))
        log(f"ISSUE [{severity}] {account} @ {page}: {description[:120]}")


def _proxy_ipv4_host(hostname, port):
    """Return a working IPv4 literal for the proxy, or None.

    Prefer the hostname's own A record; otherwise probe the known egress
    endpoint (override via PROXY_IPV4_FALLBACK, comma-separated).
    NOTE (2026-10-07): the tunnel failures seen from background workers are
    caused by the egress proxy's identity-based policy denial
    (HTTP 403 "background_preparation_unavailable"), not by IPv4-vs-IPv6.
    This helper is kept as defense-in-depth for environments where the
    proxy hostname has no usable A record.
    """
    try:
        infos = socket.getaddrinfo(hostname, port, socket.AF_INET, socket.SOCK_STREAM)
        if infos:
            return infos[0][4][0]
    except OSError:
        pass
    for cand in os.environ.get("PROXY_IPV4_FALLBACK", "198.19.0.1").split(","):
        cand = cand.strip()
        if not cand:
            continue
        try:
            s = socket.create_connection((cand, port), timeout=5)
            s.close()
            return cand
        except OSError:
            continue
    return None


def get_proxy():
    """Build Playwright proxy config from env (Chromium doesn't read them).

    Playwright wants credentials as separate fields, not embedded in the URL.
    Prefers a literal IPv4 proxy address (verified working endpoint) over the
    hostname, which here resolves IPv6-only. See _proxy_ipv4_host note about
    the egress proxy's background-worker policy denial (2026-10-07).
    """
    from urllib.parse import urlparse
    for key in ("HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"):
        val = os.environ.get(key)
        if not val:
            continue
        p = urlparse(val)
        port = p.port or 3128
        host = _proxy_ipv4_host(p.hostname, port) or p.hostname
        server = f"{p.scheme}://{host}:{port}"
        cfg = {"server": server}
        if p.username:
            cfg["username"] = p.username
        if p.password:
            cfg["password"] = p.password
        return cfg
    return None


def launch_browser(pw):
    kwargs = dict(headless=True,
        args=["--no-sandbox", "--disable-dev-shm-usage",
              "--disable-blink-features=AutomationControlled",
              # This sandbox's Chromium build does not load the system CA store,
              # so even valid public certs fail with ERR_CERT_AUTHORITY_INVALID
              # (site cert verified fine via curl, 2026-10-07). Acceptable for a
              # QA harness hitting our own known site; not for general browsing.
              "--ignore-certificate-errors"],
    )
    # Use sandbox Chromium if available, else Playwright's default
    import os as _os
    _chrome = "/opt/meta-chromium/chrome"
    if _os.path.exists(_chrome):
        kwargs["executable_path"] = _chrome
    proxy = get_proxy()
    if proxy:
        kwargs["proxy"] = proxy
    return pw.chromium.launch(**kwargs)


def make_listeners(page, collector, account, page_name):
    def on_console(msg):
        if msg.type == "error":
            text = msg.text[:300]
            # Ignore known-benign sandbox noise
            if "firebase is not defined" in text:
                return
            collector.add("medium", account, page_name,
                          f"Console error: {text}")

    def on_pageerror(exc):
        collector.add("high", account, page_name,
                      f"Uncaught page error: {str(exc)[:300]}")

    def on_response(resp):
        try:
            if resp.status >= 400 and "camerasdecoded.com" in resp.url:
                # Skip favicon 404 noise
                if resp.status == 404 and "favicon" in resp.url:
                    return
                collector.add("medium", account, page_name,
                              f"HTTP {resp.status}: {resp.url[:150]}")
        except Exception:
            pass

    def on_requestfailed(req):
        url = req.url
        if ("camerasdecoded.com" in url or "firestore" in url
                or "firebase" in url):
            collector.add("medium", account, page_name,
                          f"Request failed: {url[:150]}")

    page.on("console", on_console)
    page.on("pageerror", on_pageerror)
    page.on("response", on_response)
    page.on("requestfailed", on_requestfailed)


def check_broken_images(page, collector, account, page_name):
    try:
        broken = page.evaluate("""() => {
            const out = [];
            document.querySelectorAll('img').forEach(img => {
                // naturalWidth 0 + complete = broken (or empty src)
                if (img.complete && img.naturalWidth === 0 && img.src) {
                    out.push(img.src.slice(0, 150));
                }
            });
            return out;
        }""")
        for src in broken[:10]:
            # Skip data: URIs and known placeholders
            if src.startswith("data:"):
                continue
            collector.add("low", account, page_name,
                          f"Broken image: {src}")
        if broken:
            log(f"{account} @ {page_name}: {len(broken)} broken images")
    except Exception as e:
        collector.add("low", account, page_name,
                      f"Image check failed: {str(e)[:100]}")


def do_login(page, collector, account):
    email = account["email"]
    page_name = "login"
    try:
        page.goto(f"{SITE}/login.html", wait_until="domcontentloaded",
                  timeout=30000)
        page.wait_for_selector("#email", timeout=15000)
        page.fill("#email", email)
        page.fill("#password", account["password"])
        # Click the login button (not Google)
        btn = page.locator("button").filter(has_text="Log in").first
        if btn.count() == 0:
            btn = page.locator('button[type="submit"]').first
        btn.click()
        # Wait for auth to settle: either redirect or dashboard link
        page.wait_for_timeout(4000)
        # Verify login by checking for authenticated state
        auth_ok = page.evaluate("""() => {
            return !!(window.firebase && firebase.auth &&
                      firebase.auth().currentUser);
        }""")
        if not auth_ok:
            # Try once more after a longer wait (slow cold start)
            page.wait_for_timeout(5000)
            auth_ok = page.evaluate("""() => {
                return !!(window.firebase && firebase.auth &&
                          firebase.auth().currentUser);
            }""")
        if auth_ok:
            log(f"{account['username']}: login OK")
            return True
        collector.add("high", account["username"], page_name,
                      "Login failed: no authenticated Firebase user after submit")
        return False
    except Exception as e:
        collector.add("high", account["username"], page_name,
                      f"Login exception: {str(e)[:200]}")
        return False


def visit(page, collector, account, path, page_name, wait_ms=4000):
    """Navigate to a page, wait, run broken-image check."""
    try:
        page.goto(f"{SITE}{path}", wait_until="domcontentloaded", timeout=30000)
        page.wait_for_timeout(wait_ms)
        check_broken_images(page, collector, account["username"], page_name)
        # Basic render sanity: body should have visible content
        has_content = page.evaluate(
            "() => document.body && document.body.innerText.trim().length > 50")
        if not has_content:
            collector.add("medium", account["username"], page_name,
                          "Page rendered with almost no text content")
        return True
    except Exception as e:
        collector.add("high", account["username"], page_name,
                      f"Navigation failed: {str(e)[:200]}")
        return False


def action_dashboard(page, collector, account):
    if not visit(page, collector, account, "/operator-dashboard.html",
                 "dashboard"):
        return
    # Check the Field Manual card shows real lesson counts (not "?")
    try:
        q_marks = page.evaluate("""() => {
            const els = document.querySelectorAll('*');
            let hits = [];
            els.forEach(el => {
                if (el.children.length === 0 && el.textContent &&
                    /Lesson 1 of \\?/.test(el.textContent)) {
                    hits.push(el.textContent.trim().slice(0, 60));
                }
            });
            return hits.slice(0, 3);
        }""")
        for h in q_marks:
            collector.add("medium", account["username"], "dashboard",
                          f"Stale 'Lesson 1 of ?' text visible: {h}")
    except Exception:
        pass


def action_field_manual(page, collector, account):
    visit(page, collector, account, "/field-manual.html", "field-manual")


def action_arcade(page, collector, account):
    if not visit(page, collector, account, "/arcade.html", "arcade",
                 wait_ms=6000):
        return
    # Verify game cards rendered
    try:
        count = page.evaluate(
            "() => document.querySelectorAll('.game-card').length")
        log(f"{account['username']}: arcade shows {count} game cards")
        if count == 0:
            collector.add("high", account["username"], "arcade",
                          "No game cards rendered (empty arcade)")
    except Exception as e:
        collector.add("low", account["username"], "arcade",
                      f"Card count check failed: {str(e)[:100]}")


def action_arcade_flashcards(page, collector, account):
    # Load the flashcards game directly and flip a card
    if not visit(page, collector, account,
                 "/play.html?slot=flashcards", "flashcards", wait_ms=6000):
        return
    try:
        # Wait for the game to mount
        page.wait_for_timeout(3000)
        # Try clicking the first card / flip control
        card = page.locator(".fc-card, .flashcard, [data-card]").first
        if card.count() > 0:
            card.click()
            page.wait_for_timeout(1500)
            log(f"{account['username']}: flipped a flashcard")
        else:
            # Game may use different selectors; check something rendered
            has_game = page.evaluate(
                "() => (document.body.innerText || '').length > 200")
            if not has_game:
                collector.add("medium", account["username"], "flashcards",
                              "Game page loaded but little content rendered")
    except Exception as e:
        collector.add("medium", account["username"], "flashcards",
                      f"Game interaction failed: {str(e)[:200]}")


def action_arena_daily(page, collector, account, try_vote=False):
    if not visit(page, collector, account, "/missions.html", "arena",
                 wait_ms=6000):
        return
    try:
        # Check for practice-mode fallback (means no live round)
        practice = page.evaluate("""() => {
            const t = document.body.innerText || '';
            return /practice mode/i.test(t);
        }""")
        if practice:
            collector.add("high", account["username"], "arena",
                          "Daily lane in PRACTICE MODE — no live round doc "
                          "(arenaRounds/c-<today> missing or closer failed)")
        # Look for vote buttons if requested
        if try_vote:
            vote_btn = page.locator(
                "button").filter(has_text="Vote").first
            if vote_btn.count() > 0 and vote_btn.is_visible():
                vote_btn.click()
                page.wait_for_timeout(2000)
                log(f"{account['username']}: cast a vote in Arena")
            else:
                log(f"{account['username']}: no vote button available")
    except Exception as e:
        collector.add("low", account["username"], "arena",
                      f"Arena check failed: {str(e)[:150]}")


def action_leaderboard(page, collector, account):
    if not visit(page, collector, account, "/leaderboard.html",
                 "leaderboard", wait_ms=6000):
        return
    try:
        # Check podium avatars render (initials or images, not empty)
        empty_podium = page.evaluate("""() => {
            const avs = document.querySelectorAll('.lb-pavatar');
            let empty = 0;
            avs.forEach(a => {
                const isImg = a.tagName === 'IMG' && a.src;
                const hasInitial = a.textContent.trim().length > 0;
                if (!isImg && !hasInitial) empty++;
            });
            return { total: avs.length, empty };
        }""")
        log(f"{account['username']}: leaderboard podium avatars "
            f"{empty_podium['total'] - empty_podium['empty']}/"
            f"{empty_podium['total']} populated")
        if empty_podium["empty"] > 0:
            collector.add("low", account["username"], "leaderboard",
                          f"{empty_podium['empty']} podium avatars empty "
                          "(no photo, no initial fallback)")
    except Exception as e:
        collector.add("low", account["username"], "leaderboard",
                      f"Avatar check failed: {str(e)[:150]}")


ACTIONS = {
    "dashboard": action_dashboard,
    "field_manual": action_field_manual,
    "arcade": action_arcade,
    "arcade_flashcards": action_arcade_flashcards,
    "arena_daily": lambda p, c, a: action_arena_daily(p, c, a, False),
    "arena_daily_vote": lambda p, c, a: action_arena_daily(p, c, a, True),
    "arena_submit": action_arena_submit,
    "leaderboard": action_leaderboard,
}


def run_account(pw, account, collector):
    username = account["username"]
    log(f"--- Starting {username} ---")
    browser = None
    try:
        browser = launch_browser(pw)
        ctx = browser.new_context(
            viewport={"width": 393, "height": 852},
            user_agent=("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) "
                        "AppleWebKit/605.1.15 (KHTML, like Gecko) "
                        "Version/17.0 Mobile/15E148 Safari/604.1"),
            device_scale_factor=2,
            is_mobile=True,
            has_touch=True,
        )
        page = ctx.new_page()
        make_listeners(page, collector, username, "session")

        if not do_login(page, collector, account):
            return

        for action_name in PLANS.get(username, ["dashboard"]):
            fn = ACTIONS.get(action_name)
            if not fn:
                continue
            log(f"{username}: action {action_name}")
            try:
                fn(page, collector, account)
            except Exception:
                collector.add("medium", username, action_name,
                              f"Action crashed: {traceback.format_exc()[:300]}")
            page.wait_for_timeout(1500)

        log(f"--- Finished {username} ---")
    except Exception:
        collector.add("high", username, "session",
                      f"Account run crashed: {traceback.format_exc()[:300]}")
    finally:
        if browser:
            browser.close()


def run_public_smoke(pw, collector):
    """Credential-free smoke test: exercises listeners + checks on public pages."""
    log("--- Public smoke test (no login) ---")
    browser = launch_browser(pw)
    try:
        ctx = browser.new_context(viewport={"width": 393, "height": 852})
        page = ctx.new_page()
        make_listeners(page, collector, "smoke", "session")
        for path, name in [("/arcade.html", "arcade"),
                           ("/leaderboard.html", "leaderboard")]:
            try:
                page.goto(f"{SITE}{path}", wait_until="domcontentloaded",
                          timeout=30000)
                page.wait_for_timeout(5000)
                check_broken_images(page, collector, "smoke", name)
                log(f"smoke: {name} loaded OK")
            except Exception as e:
                collector.add("medium", "smoke", name,
                              f"Smoke nav failed: {str(e)[:150]}")
    finally:
        browser.close()


def main():
    from playwright.sync_api import sync_playwright

    smoke_only = "--public-only" in sys.argv

    collector = IssueCollector()
    run_ts = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")

    with sync_playwright() as pw:
        if smoke_only:
            run_public_smoke(pw, collector)
        else:
            raw = os.environ.get("LAUNCH_ACCOUNTS_JSON", "")
            if not raw:
                print("FATAL: LAUNCH_ACCOUNTS_JSON env var is empty. "
                      "Fetch credentials from Secure Vault (custom.launch-accounts).",
                      file=sys.stderr)
                sys.exit(2)
            try:
                accounts = json.loads(raw)
            except json.JSONDecodeError as e:
                print(f"FATAL: bad LAUNCH_ACCOUNTS_JSON: {e}", file=sys.stderr)
                sys.exit(2)

            # Validate shape without printing secrets
            for a in accounts:
                if not all(k in a for k in ("username", "email", "password")):
                    print("FATAL: account entry missing username/email/password",
                          file=sys.stderr)
                    sys.exit(2)
            log(f"Loaded {len(accounts)} accounts (usernames: "
                f"{', '.join(a['username'] for a in accounts)})")

            for account in accounts:
                try:
                    run_account(pw, account, collector)
                except Exception:
                    collector.add("high", account.get("username", "?"), "session",
                                  f"Top-level failure: {traceback.format_exc()[:200]}")
                time.sleep(2)

    # Write report
    n_accounts = len(accounts) if not smoke_only else 0
    lines = [f"## Run {run_ts}",
             f"Accounts exercised: {n_accounts}"
             + (" (public smoke test, no login)" if smoke_only else ""),
             ""]
    if not collector.issues:
        lines.append("No issues found this run. All pages loaded clean.")
    else:
        # Sort: high first
        order = {"high": 0, "medium": 1, "low": 2}
        for sev, acct, page_name, desc in sorted(
                collector.issues, key=lambda i: order.get(i[0], 3)):
            lines.append(f"- **[{sev.upper()}]** `{acct}` @ `{page_name}`: {desc}")
    lines.append("")
    append_report(lines)

    n_high = sum(1 for i in collector.issues if i[0] == "high")
    log(f"Run complete: {len(collector.issues)} issues "
        f"({n_high} high). Report: {REPORT}")


if __name__ == "__main__":
    main()
