# Antigravity Projects

A multi-project repository where each project lives in its own top-level directory and is published together under a shared GitHub Pages hub (`https://chetools.github.io/antigravity/`).

## Projects

- **[Liquid-Level Estimator](./liquid-level-estimator/)** — Client-side iPhone Safari WebGPU reverse ray-tracing PWA for scale-free liquid level estimation in clear glass cups.

## Repository Structure

- `site/` — Hand-edited root landing page deployed to the root of `gh-pages`.
- `<project-dir>/` — Independent self-contained project directories.
- `.github/workflows/deploy-pages.yml` — Builds all web projects and publishes `site/` + each project's built output to the `gh-pages` branch on push to `main`.

## Adding a New Project

1. Create a new directory `<project-slug>/` on `main`.
2. Add a build step in `.github/workflows/deploy-pages.yml` that copies its built output into `_site/<project-slug>/`.
3. Add a link card to `site/index.html`.
