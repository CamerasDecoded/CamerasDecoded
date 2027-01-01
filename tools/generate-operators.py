#!/usr/bin/env python3
"""Generate crawlable static operator pages from live publicProfiles.

Priority 14 (discovery depth): profile.html?u=<uid> is a JS app shell —
search engines get no name, specialty, city, or work from it. This script
snapshots the public record (publicProfiles + users/{uid}/portfolio, both
public-read) into static pages Google can index:

  operators.html               directory, ItemList structured data
  operators/<username>.html    one page per eligible operator,
                               Person + CreativeWork structured data
  sitemap.xml                  directory + operator URLs appended

Eligible = username + displayName, not a test account, and at least one
of categories / identityIntro / openToHire — thin junk accounts
never become indexed pages. Only real stored fields are rendered;
nothing is invented. Re-run after profiles change materially:
  python3 tools/generate-operators.py   (from repo root)
"""
import html
import json
import os
import re
import subprocess
import sys
import urllib.parse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__))) \
    if os.path.basename(os.path.dirname(os.path.abspath(__file__))) == "tools" \
    else os.getcwd()
BASE = "https://camerasdecoded.com"
FS = "https://firestore.googleapis.com/v1/projects/cameras-decoded/databases/(default)/documents"


def fetch(url):
    out = subprocess.run(["curl", "-s", url], capture_output=True, text=True)
    return json.loads(out.stdout) if out.stdout.strip() else {}


def val(f):
    if not f:
        return None
    k = next(iter(f))
    v = f[k]
    if k == "arrayValue":
        return [val(x) for x in v.get("values", [])]
    if k == "mapValue":
        return {a: val(b) for a, b in v.get("fields", {}).items()}
    if k in ("integerValue",):
        return int(v)
    if k == "doubleValue":
        return float(v)
    return v


def docs(url):
    out, token = [], ""
    while True:
        d = fetch(url + ("&pageToken=" + token if token else ""))
        out += d.get("documents", [])
        token = d.get("nextPageToken", "")
        if not token:
            return out


def esc(s):
    return html.escape(str(s or ""), quote=True)


def loc_display(loc):
    if isinstance(loc, dict):
        return loc.get("display") or loc.get("city") or ""
    return str(loc or "")


def loc_city(loc):
    if isinstance(loc, dict):
        return loc.get("city") or ""
    return str(loc or "").split(",")[0].strip()


def thumb(url, w=900):
    return url.replace("/image/upload/", f"/image/upload/w_{w},f_auto,q_auto/") \
        if url and "/image/upload/" in url else (url or "")


CSS = """
*{box-sizing:border-box}html,body{overflow-x:clip}
body{display:block!important;justify-content:normal!important;align-items:normal!important;
margin:0;padding:0!important;background:#060806;color:#f2f5ee;
font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif}
a{color:#8deb00;text-decoration:none}
.wrap{max-width:880px;margin:0 auto;padding:0 20px 64px}
.top{display:flex;justify-content:space-between;align-items:center;padding:20px 0 8px}
.wordmark{font-weight:800;letter-spacing:.14em;font-size:13px;color:#f2f5ee}
.wordmark span{color:#8deb00}
.promise{color:#a9b3a2;font-size:13px}
.cover{width:100%;aspect-ratio:16/7;object-fit:cover;border-radius:16px;margin-top:16px;background:#101410}
.hero{display:flex;gap:18px;align-items:flex-end;margin-top:22px}
.avatar{width:96px;height:96px;border-radius:50%;object-fit:cover;border:3px solid #8deb00;background:#101410;flex:none}
h1{font-size:clamp(30px,7vw,46px);line-height:1.05;margin:0}
.handle{color:#a9b3a2;margin-top:4px}
.spec{margin-top:14px;font-size:16px;line-height:1.6}
.spec a{color:#f2f5ee;border-bottom:1px solid rgba(141,235,0,.45)}
.avail{display:inline-block;margin-top:12px;padding:6px 12px;border:1px solid rgba(141,235,0,.5);
border-radius:999px;color:#8deb00;font-size:13px;font-weight:700}
.bio{margin-top:20px;font-size:17px;line-height:1.65;color:#dde4d6;max-width:65ch}
.cta{display:flex;flex-wrap:wrap;gap:12px;margin-top:26px}
.btn{display:inline-flex;align-items:center;justify-content:center;min-height:52px;padding:0 22px;
border-radius:12px;font-weight:800;font-size:15px}
.btn.primary{background:#8deb00;color:#0a1200}
.btn.glass{border:1px solid rgba(255,255,255,.25);color:#f2f5ee;background:rgba(255,255,255,.05)}
h2{font-size:22px;margin:40px 0 14px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:14px}
figure{margin:0}figure img{width:100%;aspect-ratio:4/5;object-fit:cover;border-radius:12px;background:#101410}
figcaption{color:#a9b3a2;font-size:13px;margin-top:6px;line-height:1.45}
.svc{border-top:1px solid rgba(255,255,255,.12);padding:14px 0}
.svc b{font-size:16px}.svc p{color:#c6cfbe;line-height:1.55;margin:6px 0 0}
.price{color:#8deb00;font-weight:800}
.row{display:flex;gap:16px;align-items:center;padding:18px 0;border-top:1px solid rgba(255,255,255,.12)}
.row img{width:64px;height:64px;border-radius:50%;object-fit:cover;border:2px solid rgba(141,235,0,.6);background:#101410;flex:none}
.row h2{margin:0;font-size:20px}.row p{margin:4px 0 0;color:#a9b3a2;line-height:1.5}
.foot{margin-top:48px;color:#8b9584;font-size:13px;line-height:1.6}
@media(max-width:640px){.hero{align-items:center}.avatar{width:76px;height:76px}.cover{aspect-ratio:4/3}}
"""


def page(title, desc, canonical, og_image, jsonld, body):
    ld = "\n".join(
        '<script type="application/ld+json">%s</script>' % json.dumps(x)
        for x in jsonld)
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
<title>{esc(title)}</title>
<meta name="description" content="{esc(desc)}" />
<link rel="canonical" href="{esc(canonical)}" />
<meta property="og:type" content="profile" />
<meta property="og:title" content="{esc(title)}" />
<meta property="og:description" content="{esc(desc)}" />
<meta property="og:url" content="{esc(canonical)}" />
<meta property="og:image" content="{esc(og_image)}" />
<meta name="twitter:card" content="summary_large_image" />
<style>{CSS}</style>
{ld}
</head>
<body>
<div class="wrap">
<header class="top"><a class="wordmark" href="/">CAMERAS <span>DECODED</span></a>
<span class="promise">Judged blind. Proven nightly.</span></header>
{body}
<footer class="foot">Your photos, judged blind every night — building the proof that books you clients.
<a href="/hire.html">Hire an operator</a> · <a href="/operators.html">All operators</a> ·
<a href="/missions.html">Tonight's Arena</a></footer>
</div>
<script src="/scripts/ptr.js?v=20261231a"></script>
</body>
</html>
"""


def operator_page(op):
    p, uid, work = op["p"], op["uid"], op["work"]
    name, user = p["displayName"], p["username"]
    cats = [c for c in (p.get("categories") or []) if c][:4]
    place = loc_display(p.get("location"))
    city = loc_city(p.get("location"))
    bio = (p.get("identityIntro") or p.get("bio") or "").strip()
    canonical = f"{BASE}/operators/{urllib.parse.quote(user)}.html"
    spec_bits = cats + ([place] if place else [])
    desc = (f"{name} — {' · '.join(spec_bits)} photographer on Cameras Decoded. "
            if spec_bits else f"{name} — operator on Cameras Decoded. ")
    desc = (desc + bio)[:300].strip()
    person = {
        "@context": "https://schema.org", "@type": "Person",
        "name": name, "alternateName": "@" + user, "url": canonical,
        "jobTitle": "Photographer",
        "memberOf": {"@type": "Organization", "name": "Cameras Decoded",
                     "url": BASE + "/"},
    }
    if bio:
        person["description"] = bio
    if p.get("avatarUrl"):
        person["image"] = p["avatarUrl"]
    if cats:
        person["knowsAbout"] = cats
    if city:
        person["address"] = {"@type": "PostalAddress",
                             "addressLocality": city,
                             "addressCountry": p.get("country") or
                             (p["location"].get("countryCode")
                              if isinstance(p.get("location"), dict) else "") or "US"}
    socials = p.get("socials") or {}
    same = []
    for k, v in socials.items():
        if not v:
            continue
        v = str(v).strip()
        if k == "instagram":
            same.append("https://instagram.com/" + v.lstrip("@"))
        elif v.startswith("http"):
            same.append(v)
    if same:
        person["sameAs"] = same
    jsonld = [person]
    featured = next((w for w in work if w.get("featured")), None)
    if featured:
        jsonld.append({
            "@context": "https://schema.org", "@type": "CreativeWork",
            "name": featured.get("projectTitle") or f"Featured work by {name}",
            "description": featured.get("projectStory") or featured.get("caption") or "",
            "image": featured.get("url"), "creator": {"@type": "Person", "name": name},
            "url": canonical})
    if work:
        jsonld.append({
            "@context": "https://schema.org", "@type": "ImageGallery",
            "name": f"Selected work by {name}", "url": canonical,
            "image": [w["url"] for w in work if w.get("url")][:10]})

    spec_html = " · ".join(
        [f'<a href="/hire.html?specialty={urllib.parse.quote(c)}">{esc(c)}</a>'
         for c in cats] +
        ([f'<a href="/hire.html?location={urllib.parse.quote(place)}">{esc(place)}</a>']
         if place else []))
    avail = ""
    if p.get("availability") == "open" or p.get("openToHire"):
        avail = '<span class="avail">Available for bookings</span>'
    elif p.get("availability") == "booked":
        avail = '<span class="avail">Currently booked</span>'
    wins = int(p.get("arenaWins") or 0)
    record = (f'<p class="bio">Arena record: {wins} nightly win'
              f'{"s" if wins != 1 else ""}, judged blind.</p>') if wins > 0 else ""
    book = p.get("bookingLink") or ""
    if book and not book.startswith("http"):
        book = "https://" + book
    ctas = [f'<a class="btn primary" href="/profile.html?u={uid}">View full profile</a>']
    if book:
        ctas.append(f'<a class="btn glass" href="{esc(book)}" rel="noopener">Book a shoot</a>')
    ctas.append('<a class="btn glass" href="/hire.html">Hire an operator</a>')

    work_html = ""
    if work:
        figs = []
        for w in work[:10]:
            cap = " — ".join(x for x in [w.get("projectTitle"), w.get("caption"),
                                         w.get("role")] if x)
            figs.append(f'<figure><img src="{esc(thumb(w["url"]))}" alt="'
                        f'{esc(cap or ("Photograph by " + name))}" loading="lazy" />'
                        + (f"<figcaption>{esc(cap)}</figcaption>" if cap else "")
                        + "</figure>")
        work_html = "<h2>Selected work</h2><div class=\"grid\">" + "".join(figs) + "</div>"

    svc_html = ""
    sessions = p.get("sessions") or []
    if isinstance(sessions, list) and sessions:
        rows = []
        for s in sessions:
            if not isinstance(s, dict) or not s.get("name"):
                continue
            price = ""
            if s.get("pricingModel") != "quote" and s.get("price"):
                price = f' <span class="price">${esc(s["price"])}</span>'
            rows.append(f'<div class="svc"><b>{esc(s["name"])}</b>{price}'
                        + (f'<p>{esc(s["description"])}</p>' if s.get("description") else "")
                        + "</div>")
        if rows:
            svc_html = "<h2>Services</h2>" + "".join(rows)

    cover = (f'<img class="cover" src="{esc(thumb(p["coverPhoto"], 1400))}" '
             f'alt="Cover photograph by {esc(name)}" />') if p.get("coverPhoto") else ""
    avatar = (f'<img class="avatar" src="{esc(thumb(p["avatarUrl"], 256))}" '
              f'alt="{esc(name)}" />') if p.get("avatarUrl") else ""
    body = f"""{cover}
<div class="hero">{avatar}<div><h1>{esc(name)}</h1>
<div class="handle">@{esc(user)} · Cameras Decoded operator</div></div></div>
{f'<p class="spec">{spec_html}</p>' if spec_html else ''}{avail}
{f'<p class="bio">{esc(bio)}</p>' if bio else ''}{record}
<div class="cta">{''.join(ctas)}</div>{work_html}{svc_html}"""
    title = f"{name} — {' · '.join(spec_bits)} | Cameras Decoded" if spec_bits \
        else f"{name} | Cameras Decoded"
    og = p.get("coverPhoto") or p.get("avatarUrl") or f"{BASE}/cameras-decoded-logo.png"
    return page(title, desc, canonical, og, jsonld, body)


def directory_page(ops):
    rows, items = [], []
    for i, op in enumerate(ops, 1):
        p, user = op["p"], op["p"]["username"]
        cats = [c for c in (p.get("categories") or []) if c][:4]
        place = loc_display(p.get("location"))
        line = " · ".join(cats + ([place] if place else []))
        url = f"{BASE}/operators/{urllib.parse.quote(user)}.html"
        items.append({"@type": "ListItem", "position": i, "url": url,
                      "name": p["displayName"]})
        av = (f'<img src="{esc(thumb(p["avatarUrl"], 160))}" alt="{esc(p["displayName"])}" '
              f'loading="lazy" />') if p.get("avatarUrl") else ""
        rows.append(f'<div class="row">{av}<div><h2><a href="/operators/'
                    f'{urllib.parse.quote(user)}.html" style="color:#f2f5ee">'
                    f'{esc(p["displayName"])}</a></h2>'
                    f'<p>@{esc(user)}{" · " + esc(line) if line else ""}</p></div></div>')
    jsonld = [{"@context": "https://schema.org", "@type": "ItemList",
               "name": "Cameras Decoded operators",
               "itemListElement": items}]
    body = f"""<img src="/custom-site-titles/operators.png?v=20270101a" alt="Operators"
style="max-width:100%;min-width:0;margin-top:18px"
onerror="this.style.display='none';document.getElementById('opsFallback').hidden=false" />
<h1 id="opsFallback" hidden style="margin-top:22px">Operators</h1>
<p class="bio">Photographers building proof in the Arena, judged blind every night.
Pick a specialty or a city on the <a href="/hire.html">hire wall</a>, or open an
operator below to see the work behind the name.</p>
{''.join(rows)}"""
    return page("Operators — Photographers by Specialty and City | Cameras Decoded",
                "Cameras Decoded operators by specialty and city, with Arena proof "
                "beside every name. Judged blind, proven nightly.",
                f"{BASE}/operators.html", f"{BASE}/cameras-decoded-logo.png",
                jsonld, body)


def main():
    profiles = []
    for doc in docs(f"{FS}/publicProfiles?pageSize=300"):
        p = {a: val(b) for a, b in doc.get("fields", {}).items()}
        uid = doc["name"].split("/")[-1]
        user = (p.get("username") or "").strip()
        name = (p.get("displayName") or "").strip()
        if not user or not name:
            continue
        if "test" in user.lower() or name.upper().startswith("TEST"):
            continue
        if not (p.get("categories") or p.get("identityIntro")
                or p.get("openToHire")):
            continue
        if not re.fullmatch(r"[A-Za-z0-9._-]{2,40}", user):
            continue
        work = []
        for wd in docs(f"{FS}/users/{uid}/portfolio?pageSize=50"):
            w = {a: val(b) for a, b in wd.get("fields", {}).items()}
            if w.get("url"):
                work.append(w)
        work.sort(key=lambda w: (not w.get("featured"), w.get("order") or 99))
        profiles.append({"uid": uid, "p": p, "work": work})
    profiles.sort(key=lambda o: (not o["p"].get("openToHire"),
                                 o["p"]["displayName"].lower()))
    os.makedirs(os.path.join(ROOT, "operators"), exist_ok=True)
    written = []
    for op in profiles:
        path = os.path.join(ROOT, "operators", op["p"]["username"] + ".html")
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(operator_page(op))
        written.append("operators/" + op["p"]["username"] + ".html")
    with open(os.path.join(ROOT, "operators.html"), "w", encoding="utf-8") as fh:
        fh.write(directory_page(profiles))
    written.append("operators.html")

    sm_path = os.path.join(ROOT, "sitemap.xml")
    if os.path.exists(sm_path):
        sm = open(sm_path, encoding="utf-8").read()
        urls = [f"{BASE}/operators.html"] + [
            f"{BASE}/operators/{urllib.parse.quote(o['p']['username'])}.html"
            for o in profiles]
        add = "".join(f"  <url><loc>{u}</loc></url>\n" for u in urls if u not in sm)
        if add:
            sm = sm.replace("</urlset>", add + "</urlset>")
            open(sm_path, "w", encoding="utf-8").write(sm)
            written.append("sitemap.xml")
    print(json.dumps({"operators": [o["p"]["username"] for o in profiles],
                      "written": written}))


if __name__ == "__main__":
    main()
