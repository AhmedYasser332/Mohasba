# Project Memory Index — Mohasba Tracker v2

## Deployment & Environments
- [Dual-Environment Deploy Rule](dual-environment-deploy.md) — Every code or migration change MUST be deployed to BOTH the production instance and the staging/test instance; protect friend-shared staging data from unapproved test resets.
- [Docker / Node.js Single Server Target](docker-node-single-target.md) — Official server runtime is Docker (`node:22-alpine`) only; Cloudflare Workers (`workerd`) retired on 2026-12-04 so standard Node libraries (e.g. `web-push`) are allowed in `src/server/*` while `src/domain/*` stays pure TS.
- [Automatic Unified Release Tagging](auto-desktop-release-tagging.md) — Treat creating and pushing `vX.Y.Z` Git tags (to trigger `.github/workflows/desktop-release.yml` for Desktop + Android) as part of the standard release workflow right after `commit` and `push` to `main`, without asking permission first.
