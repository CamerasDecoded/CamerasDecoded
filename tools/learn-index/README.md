# Learn index

`scripts/learn-index.json` is the shared Ask CD + Learn index. It is generated, not hand-edited.

Run `python3 tools/learn-index/generate.py` after changing blog posts, Camera Select, Snapshots, Protocols, drills, sitemap, or the curated Ask seed. The blog index workflow runs it automatically on relevant pushes to main and commits the regenerated index. Generation fails on missing sitemap records, duplicate IDs, empty required leadsTo, or off-vocabulary topics.
