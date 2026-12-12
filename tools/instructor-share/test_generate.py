#!/usr/bin/env python3
"""Local test for tools/instructor-share/generate.py (fake mode, stdlib only).

Run: python3 tools/instructor-share/test_generate.py
"""
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
GEN = ROOT / "tools" / "instructor-share" / "generate.py"

FAILURES = []


def check(label, cond, detail=""):
    print(("  PASS " if cond else "  FAIL ") + label + ((" — " + str(detail)) if detail else ""))
    if not cond:
        FAILURES.append(label)


def main():
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "i"
        # A stale stub must be removed by the run.
        stale = out / "gone-instructor" / "index.html"
        stale.parent.mkdir(parents=True)
        stale.write_text("stale")

        r = subprocess.run(
            [sys.executable, str(GEN), "--fake", "--out", str(out)],
            capture_output=True, text=True,
        )
        check("fake run exits 0", r.returncode == 0, r.stderr.strip()[-300:])
        check("fake run reports 2 instructors", "2 instructors" in r.stdout, r.stdout.strip())

        maya = out / "mayachen" / "index.html"
        jordan = out / "jordanlee" / "index.html"
        check("certified Pro stub exists", maya.exists())
        check("free stub exists", jordan.exists())
        check("stale stub removed", not stale.exists())
        check("i/index.html written", (out / "index.html").exists())

        if maya.exists():
            m = maya.read_text()
            check("OG title carries name + username",
                  "Maya Chen (@mayachen) — Cameras Decoded instructor" in m)
            check("OG image is the instructor avatar",
                  "https://example.com/maya-instructor.jpg" in m)
            check("OG description carries bio",
                  "Portrait photographer. I teach light" in m)
            check("OG description carries Certified mark",
                  "Certified instructor" in m)
            check("OG description carries Pro mark", "Pro." in m)
            check("og:url is the share URL",
                  'content="https://camerasdecoded.com/i/mayachen/"' in m)
            check("redirect goes to live page with uid",
                  'location.replace("/instructor.html?u=inst-certified-pro"' in m)
            check("no meta refresh", "http-equiv=\"refresh\"" not in m)
            check("no generic placeholder copy",
                  "Lorem" not in m and "placeholder" not in m.lower())

        if jordan.exists():
            j = jordan.read_text()
            check("free instructor has no Certified mark", "Certified" not in j)
            check("free instructor falls back to default image",
                  "https://camerasdecoded.com/og-image.jpg" in j)
            check("free instructor description uses the name, not filler",
                  "Jordan Lee" in j and "class on Cameras Decoded" in j)

        # Dry run writes nothing.
        before = sorted(p.name for p in out.rglob("index.html"))
        r2 = subprocess.run(
            [sys.executable, str(GEN), "--fake", "--dry-run", "--out", str(out)],
            capture_output=True, text=True,
        )
        after = sorted(p.name for p in out.rglob("index.html"))
        check("dry run exits 0", r2.returncode == 0, r2.stderr.strip()[-300:])
        check("dry run writes nothing", before == after)
        check("dry run reports nothing to write", "0 would write" in r2.stdout, r2.stdout.strip())

        # Second real run is a no-op (only-changed writes).
        r3 = subprocess.run(
            [sys.executable, str(GEN), "--fake", "--out", str(out)],
            capture_output=True, text=True,
        )
        check("second run writes nothing new", "0 written" in r3.stdout, r3.stdout.strip())

    if FAILURES:
        print(f"\n{len(FAILURES)} FAILURES")
        sys.exit(1)
    print("\nAll instructor-share generator tests passed")


if __name__ == "__main__":
    main()
