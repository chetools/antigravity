# Antigravity Projects

A multi-project repository where each project lives in its own top-level directory and is published together under a shared GitHub Pages hub (`https://chetools.github.io/antigravity/`).

## Projects

- **[ClickCut](./clickcut/)** — Zero-install client-side OBS video trimmer PWA with automatic dog-training clicker detection, WebCodecs Smart Cut export, and MKV playback fallback.
- **[ClickRec](./clickrec/)** — Dual-camera classroom Picture-in-Picture recorder PWA with WebRTC phone camera mode, VDO.Ninja tab capture, live audio-clicker start/stop, and ClickCut marker JSON export.
- **[Liquid-Level Estimator](./liquid-level-estimator/)** — Client-side iPhone Safari WebGPU reverse ray-tracing PWA for scale-free liquid level estimation in clear glass cups.

## Repository Structure

- `site/` — Hand-edited root landing page deployed to the root of `gh-pages`.
- `<project-dir>/` — Independent self-contained project directories (each with its own `package.json`, `vite.config.ts`, PWA `public/manifest.webmanifest`, and scoped `public/sw.js`).
- `scripts/deploy-gh-pages.sh` — Builds static assets locally and commits directly to the orphan `gh-pages` branch (GitHub Pages serves `gh-pages:/` without GitHub Actions workflows).
- `AGENTS.md` — Repository conventions for all future work on this repo.

## Deploying to GitHub Pages

No GitHub Actions workflows are used. Deploy directly from local builds onto the `gh-pages` branch:

- **Full rebuild & deploy (hub + all auto-discovered Vite apps):**
  ```bash
  npm run deploy
  ```
- **Local dry-run (updates local `gh-pages` branch without pushing):**
  ```bash
  npm run deploy:dry-run
  ```
- **Selective deploy (rebuilds only specified targets while preserving untouched apps on `gh-pages`):**
  ```bash
  npm run deploy -- --only hub --only clickcut
  ```
- **ClickRec only (hub + `clickrec/`):**
  ```bash
  npm run deploy:clickrec
  ```

## Adding a New Project

1. Create a new self-contained directory `<project-slug>/` on `main` (do not add `.github/workflows/`).
2. Configure `vite.config.ts` with `base: process.env.VITE_BASE_PATH || './'`, plus `public/icon.svg`, `public/manifest.webmanifest`, and a scope-isolated `public/sw.js`.
3. Add a link card to `site/index.html` and list the project in this `README.md`.
4. Commit source changes on `main`, push `main`, and publish to `gh-pages` via `npm run deploy` (or `npm run deploy -- --only hub --only <project-slug>`).
