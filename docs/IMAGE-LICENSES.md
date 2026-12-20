# Image Licenses — Cameras Decoded

Started December 19, 2026. This ledger records where site imagery came
from and under what license, so any image can be answered for in a
takedown dispute. One row per third-party file; one blanket row per
in-house directory. **Every PR that adds a third-party image adds its
row in the same PR.** An image with no row is a gap, not a clearance.

Columns: File | Source | Source URL | Creator | License |
Attribution required | Date added | Added in | Notes

## In-house / owner-supplied (blanket rows)

| Area | Origin | License |
|---|---|---|
| `custom-site-titles/` (189 PNGs) | Owner letter-sprite titles, composed in-house | Proprietary, no third-party license |
| `cynetis-7-character.png`, `images/cynetis-7-the-entity.png`, `cynetis-avatar.png`, Cynetis-7 loops | Owner-supplied character artwork | Proprietary, no third-party license |
| `media/sample-avatars/` (12 JPGs) | Generated in-house Dec 17, 2026; see `media/sample-avatars/SOURCE.md` | No real people; no third-party license |
| `media/badges/`, `cards/`, `images/` crew/tool art | Generated/composed in-house | No third-party license known |
| `media/guide/` (4 WEBPs) | Generated in-house Dec 20, 2026 for the Camera Confidence Guide product page | No real people; no third-party license |
| Fonts (Montserrat, Space Mono via Google Fonts) | Open-license typefaces | SIL Open Font License |

## Third-party (per-file rows)

| File | Source | Source URL | Creator | License | Attribution | Date added | Added in | Notes |
|---|---|---|---|---|---|---|---|---|
| _(template — copy this row)_ | Pexels / Openverse / Wikimedia Commons | landing page proving license at fetch time | name if known | CC0 / PD / Pexels License / CC BY 4.0 | Y/N + exact credit | YYYY-MM-DD | PR # | crop/resize, where used |

## Known gaps — backfill in this order

1. **`media/arena-bento/` (25 JPGs)** — landing Arena bento + Duels
   frames, public-facing. No source record in repo. Origin must be
   confirmed and rows added; until then treat as unverified.
2. **`media/arena-launch/` (8 JPGs)** — house/example Arena entries,
   permanently hosted and referenced from Firestore. No source record.
3. **House operator avatars/covers** (Maya Chen, Jo Parker, Ann Reyes,
   Mike Doyle) — hosted on Cloudinary, not in repo. Recorded
   Dec 18, 2026 as Pexels royalty-free portraits (photo IDs: Maya
   17514254, Jo 7014705, Ann 18336093, Mike 2449092), covers also
   Pexels. Pexels License: free use, no attribution required.
4. **Arena example entries Dec 18–19, 2026** — Last Light A/C and
   Set the Table A/B, Pexels, labeled Cameras Decoded examples,
   hosted on the `arena-example-images` branch.
5. **`blog-images/` (226 JPGs)** — fetched by the auto-blog pipeline
   (`fetch_stock.py`): Openverse CC0 filter, Wikimedia Commons
   fallback. In practice Commons fallback has only ever passed
   CC0/public-domain items (license-string mismatch silently rejects
   CC-BY-family — see below), so these should all be CC0/PD, but that
   is inference from code, not a per-file record. Per-image source
   lines exist only in past run logs/PR bodies. Going forward, the
   pipeline must emit a ledger row in the same PR as the image.
6. **Landing photos** (`media/hero-cameras-poster.jpg`,
   `media/arena-group-photographers.jpg`) — no in-repo provenance.

## Open decision: CC-BY in the blog pipeline

`fetch_stock.py` documents accepting CC-BY-family Commons images, but
its license keys never match Commons' spaced names ("CC BY-SA 4.0"),
so CC-BY has never actually shipped. Do not fix the string alone:
the moment CC-BY flows, attribution (and share-alike for CC-BY-SA)
obligations attach and the pipeline has no credit rendering.
Recommended: declare the pipeline CC0/public-domain only, delete the
dead CC-BY ranks, and keep this ledger as the record. Owner decision.
