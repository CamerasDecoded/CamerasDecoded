#!/usr/bin/env python3
"""Generate per-instructor share pages (i/<slug>/index.html).

Chat apps build link previews from the static HTML they fetch: they never
run JS, so instructor.html?u=<uid> previews as a bare generic card for
every instructor. These share pages carry that instructor's own Open
Graph tags (name, bio, avatar, certified) and redirect humans to the
live page with JS only — no meta refresh, so crawlers read the tags
instead of following the redirect. Same shape as
tools/profile-share/generate.py (p/<uid>/), except the slug here is the
instructor's USERNAME (shareable, human-readable) and the uid is resolved
server-side, so no client-side slug lookup is ever needed.

Source of truth: Firestore via the Admin SDK (service account — the
instructor's certified / Pro state lives on the PRIVATE users doc, which
a public REST read cannot see). Per instructor, prefer the public mirror
(instructorPublic/{uid}) for avatar + class words when it exists, and
fall back to the users doc / publicProfiles doc. Nothing is invented:
no bio, no class words, no avatar, no certified mark unless the source
has it.

Run by the hourly Actions workflow, and by hand:

    python3 tools/instructor-share/generate.py

Local test (no credentials, fake instructors, writes under --out):

    python3 tools/instructor-share/generate.py --fake --out /tmp/i-test
    python3 tools/instructor-share/test_generate.py

Writes only files whose content changed, and removes share pages for
instructors who no longer exist. The service account JSON comes from the
SERVICE_ACCOUNT_JSON env var (repo secret FIREBASE_SERVICE_ACCOUNT in
Actions) — never a secret in the repo, never in chat.
"""
import html
import json
import os
import re
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT_DIR = ROOT / "i"
SITE = "https://camerasdecoded.com"
DEFAULT_IMAGE = f"{SITE}/og-image.jpg"
USERNAME_RE = re.compile(r"^[a-z0-9][a-z0-9_.-]{1,22}[a-z0-9]$")

# Fake instructors for --fake local runs (no credentials). Shapes mirror
# the real Firestore docs the generator reads.
FAKE_INSTRUCTORS = [
    {
        "uid": "inst-certified-pro",
        "user": {
            "displayName": "Maya Chen",
            "username": "mayachen",
            "tier": "pro",
            "examStatus": "passed",
            "instructorAvatarUrl": "https://example.com/maya-instructor.jpg",
            "inviteCode": "INS-ABC123",
            "inviteEnabled": True,
            "className": "Light That Sells",
            "classDescription": "Six weeks on light, color, and the portraits clients pay for.",
        },
        "profile": {
            "bio": "Portrait photographer. I teach light the way I learned it — by doing.",
            "avatarUrl": "https://example.com/maya-account.jpg",
        },
        "mirror": {
            "instructorAvatarUrl": "https://example.com/maya-instructor.jpg",
            "className": "Light That Sells",
            "classDescription": "Six weeks on light, color, and the portraits clients pay for.",
        },
    },
    {
        "uid": "inst-free-new",
        "user": {
            "displayName": "Jordan Lee",
            "username": "jordanlee",
            "tier": "free",
            "examStatus": "pending",
            "inviteCode": "INS-XYZ789",
            "inviteEnabled": True,
        },
        "profile": {"bio": "", "avatarUrl": ""},
        "mirror": {},
    },
]


def slug_for(username):
    u = (username or "").lower()
    return u if USERNAME_RE.match(u) else None


def card_for(uid, user, profile, mirror):
    """Open Graph values for one instructor. Every field is optional
    except the name; nothing is invented when a source is missing."""
    name = (user.get("displayName") or user.get("username") or "Instructor").strip()
    username = (user.get("username") or profile.get("username") or "").strip()
    bio = (profile.get("bio") or "").strip()
    class_desc = (mirror.get("classDescription") or user.get("classDescription") or "").strip()
    class_name = (mirror.get("className") or user.get("className") or "").strip()
    avatar = (
        mirror.get("instructorAvatarUrl")
        or user.get("instructorAvatarUrl")
        or profile.get("avatarUrl")
        or ""
    ).strip()
    certified = (user.get("examStatus") == "passed") or mirror.get("certified") is True
    is_pro = (user.get("tier") == "pro") or mirror.get("isPro") is True

    title_name = name
    title = f"{title_name} — Cameras Decoded instructor"
    if username and name:
        title = f"{name} (@{username}) — Cameras Decoded instructor"

    if bio:
        desc = bio
    elif class_desc:
        desc = class_desc
    elif class_name:
        desc = f"{class_name} with {name} on Cameras Decoded."
    else:
        desc = f"{name}'s class on Cameras Decoded. Learn your camera, prove it nightly."
    marks = []
    if certified:
        marks.append("Certified instructor")
    if is_pro:
        marks.append("Pro")
    if marks:
        desc = desc.rstrip(".") + ". " + " · ".join(marks) + "."
    if len(desc) > 200:
        desc = desc[:197].rstrip() + "…"

    return {
        "uid": uid,
        "slug": slug_for(username),
        "title": title,
        "description": desc,
        "image": avatar or DEFAULT_IMAGE,
        "image_alt": f"{title_name}'s photo" if avatar else "Cameras Decoded",
        "name": title_name,
    }


PAGE = """<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="robots" content="noindex" />
  <title>{title}</title>
  <meta name="description" content="{description}" />
  <meta property="og:type" content="profile" />
  <meta property="og:title" content="{title}" />
  <meta property="og:description" content="{description}" />
  <meta property="og:image" content="{image}" />
  <meta property="og:image:alt" content="{image_alt}" />
  <meta property="og:url" content="{url}" />
  <meta name="twitter:card" content="summary" />
  <meta name="twitter:title" content="{title}" />
  <meta name="twitter:description" content="{description}" />
  <meta name="twitter:image" content="{image}" />
  <script>
    // Humans go straight to the live instructor page (the uid was
    // resolved server-side when this stub was written, so no
    // client-side slug lookup is needed). Crawlers never run this, so
    // they read the Open Graph tags above instead. No meta refresh on
    // purpose: some crawlers follow one and would land on the tag-less
    // live page.
    (function () {{
      var q = location.search ? location.search.replace(/^\\?/, "&") : "";
      location.replace("/instructor.html?u={uid}" + q + location.hash);
    }})();
  </script>
  <style>
    body {{ background: #040406; color: #e8e8e8; font-family: system-ui, sans-serif;
           display: flex; min-height: 100vh; margin: 0; align-items: center;
           justify-content: center; text-align: center; }}
    a {{ color: #8deb00; }}
  </style>
</head>
<body>
  <p>Opening {name}&rsquo;s instructor page&hellip; <a href="/instructor.html?u={uid}">Tap here if nothing happens.</a></p>
</body>
</html>
"""

INDEX_PAGE = """<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="robots" content="noindex" />
  <title>Cameras Decoded</title>
  <script>location.replace("/");</script>
</head>
<body>
  <p><a href="/">Cameras Decoded</a></p>
</body>
</html>
"""


def render(card):
    esc = lambda s: html.escape(s, quote=True)
    return PAGE.format(
        title=esc(card["title"]),
        description=esc(card["description"]),
        image=esc(card["image"]),
        image_alt=esc(card["image_alt"]),
        url=f"{SITE}/i/{card['slug']}/",
        uid=card["uid"],
        name=esc(card["name"]),
    )


def write_if_changed(path, content):
    if path.exists() and path.read_text() == content:
        return False
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content)
    return True


def load_live_instructors():
    """All instructors via the Admin SDK. Returns a list of
    (uid, user_dict, profile_dict, mirror_dict)."""
    import firebase_admin
    from firebase_admin import credentials, firestore

    raw = os.environ.get("SERVICE_ACCOUNT_JSON", "")
    if not raw:
        raise SystemExit(
            "SERVICE_ACCOUNT_JSON is not set — run with --fake for a local test, "
            "or set it to the service-account JSON (repo secret FIREBASE_SERVICE_ACCOUNT)."
        )
    try:
        info = json.loads(raw)
    except json.JSONDecodeError:
        raise SystemExit("SERVICE_ACCOUNT_JSON is not valid JSON.")
    if not firebase_admin._apps:
        firebase_admin.initialize_app(credentials.Certificate(info))
    db = firestore.client()
    out = []
    for snap in db.collection("users").where("role", "==", "Instructor").stream():
        uid = snap.id
        user = snap.to_dict() or {}
        profile = {}
        mirror = {}
        try:
            p = db.collection("publicProfiles").document(uid).get()
            if p.exists:
                profile = p.to_dict() or {}
        except Exception:
            pass
        try:
            m = db.collection("instructorPublic").document(uid).get()
            if m.exists:
                mirror = m.to_dict() or {}
        except Exception:
            pass
        out.append((uid, user, profile, mirror))
    return out


def load_fake_instructors():
    return [
        (f["uid"], f["user"], f["profile"], f["mirror"]) for f in FAKE_INSTRUCTORS
    ]


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    dry_run = "--dry-run" in argv
    fake = "--fake" in argv
    out_dir = OUT_DIR
    if "--out" in argv:
        out_dir = Path(argv[argv.index("--out") + 1]).expanduser()
    if fake:
        instructors = load_fake_instructors()
    else:
        instructors = load_live_instructors()

    live_slugs = set()
    seen_slugs = {}
    planned_writes = 0
    for uid, user, profile, mirror in instructors:
        card = card_for(uid, user, profile, mirror)
        if not card["slug"]:
            print(f"skip {uid}: no valid username for a share slug", file=sys.stderr)
            continue
        if card["slug"] in seen_slugs:
            print(
                f"skip {uid}: slug {card['slug']!r} already used by {seen_slugs[card['slug']]}",
                file=sys.stderr,
            )
            continue
        seen_slugs[card["slug"]] = uid
        live_slugs.add(card["slug"])
        path = out_dir / card["slug"] / "index.html"
        content = render(card)
        if dry_run:
            changed = not (path.exists() and path.read_text() == content)
            if changed:
                planned_writes += 1
                print(f"would write i/{card['slug']}/index.html ({card['title']})")
            continue
        if write_if_changed(path, content):
            planned_writes += 1
            print(f"wrote i/{card['slug']}/index.html ({card['title']})")

    index_changed = False
    if not dry_run:
        if write_if_changed(out_dir / "index.html", INDEX_PAGE):
            planned_writes += 1
            print("wrote i/index.html")
    else:
        index_changed = not (
            (out_dir / "index.html").exists()
            and (out_dir / "index.html").read_text() == INDEX_PAGE
        )
        if index_changed:
            planned_writes += 1
            print("would write i/index.html")

    removed = 0
    if out_dir.exists():
        for child in out_dir.iterdir():
            if child.is_dir() and child.name not in live_slugs:
                if dry_run:
                    removed += 1
                    print(f"would remove i/{child.name}/ (instructor gone)")
                else:
                    shutil.rmtree(child)
                    removed += 1
                    print(f"removed i/{child.name}/ (instructor gone)")

    print(
        f"{len(live_slugs)} instructors, {planned_writes} "
        f"{'would write' if dry_run else 'written'}, {removed} "
        f"{'would remove' if dry_run else 'removed'}"
    )


if __name__ == "__main__":
    main()
