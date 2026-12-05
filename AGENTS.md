# Antigravity Repository Instructions

Follow these conventions for **all future work** on `chetools/antigravity`:

1. **No GitHub Actions or Workflows**
   - Do **not** create `.github/workflows/` files.
   - GitHub Pages is configured in legacy branch mode serving `gh-pages:/` directly.

2. **Direct `gh-pages` Deployment**
   - Publish builds via [`scripts/deploy-gh-pages.sh`](scripts/deploy-gh-pages.sh) (also exposed via root [`package.json`](package.json)):
     - Full rebuild of `site/` + all auto-discovered Vite apps: `npm run deploy`
     - Selective update (preserves untouched app directories on `gh-pages`): `npm run deploy -- --only hub --only <project-slug>`
     - Local dry-run without pushing: `npm run deploy:dry-run`
   - Never force-replace `gh-pages` with only a single app; always preserve existing sibling app directories when updating selectively.

3. **Adding or Modifying Projects**
   - Keep each app self-contained in its own top-level `<project-slug>/` directory with independent dependencies and lockfile (`package-lock.json`).
   - Support subpath hosting via `base: process.env.VITE_BASE_PATH || './'` in `vite.config.ts` so `scripts/deploy-gh-pages.sh` builds every app under `/antigravity/<project-slug>/`.
   - Include PWA parity (`public/icon.svg`, `public/manifest.webmanifest`, production `./sw.js` registration in `src/main.tsx`, and PWA meta/links in `index.html`).
   - **Service Worker isolation:** All apps share the `chetools.github.io` origin. Always namespace cache names per app (e.g., `CACHE_PREFIX = '<project-slug>-'`) and filter both `activate` cache deletion (`key.startsWith(CACHE_PREFIX)`) and `fetch` interception (`url.pathname.startsWith(new URL(self.registration.scope).pathname)`) so sibling apps never interfere with one another.
   - Link every new app from [`site/index.html`](site/index.html) and document it in [`README.md`](README.md).

4. **Git Hygiene**
   - Commit clean source code on `main` (keep `node_modules/`, `dist/`, coverage artifacts, and scratch screenshots out of `main`).
   - Push `main` and publish the built static bundle to the orphan `gh-pages` branch.
