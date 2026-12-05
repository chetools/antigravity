# ClickRec E2E Testing Infrastructure (`TEST_INFRA.md`)

## 1. Test Philosophy

This test suite is **strictly opaque-box and requirement-driven**. Every test is derived directly from `ORIGINAL_REQUEST.md`, `PROJECT.md`, `AGENTS.md`, and the ClickCut v1 interchange contract (`clickcut/src/types/project.ts`) — never from private `clickrec/src/` internals.

Core principles:
- **Real Browser, Real Media APIs:** Tests run in headless Chromium via preinstalled Python Playwright (`playwright` 1.65.2, `/opt/ms-playwright`, Python 3.12 `unittest` — zero extra installs and zero edits to `clickrec/package.json`). Chromium is launched with `--use-fake-ui-for-media-stream --use-fake-device-for-media-stream` so `getUserMedia`, `<canvas>` compositing, `AudioWorkletNode`, `MediaRecorder`, `RTCPeerConnection` loopback, and Service Workers execute genuinely against `http://127.0.0.1`.
- **Accessible-First Selectors:** Locators use ARIA roles, `<label>` associations, and visible text regexes (`get_by_role`, `get_by_label`, `get_by_text`), with optional `data-testid` fallbacks only as last-resort candidates. No Tailwind utility classes, CSS hashes, or React internal hooks.
- **Deterministic & Isolated:** Each test runs in a fresh `BrowserContext` with isolated `localStorage`, isolated temporary download directory (`tempfile.TemporaryDirectory()`), and zero leftover repo artifacts. Network-dependent external services (e.g., public PeerJS signaling) are never required for passing: WebRTC phone-to-studio flows are verified deterministically via local two-tab serverless Manual QR SDP loopback (`127.0.0.1` ICE).
- **Honest Assertions:** No vacuous assertions, no exception swallowing, no mocked-out browser execution. Codec/container assertions accept `.mp4` or `.webm` honestly matching what Chromium's `MediaRecorder` negotiates.

---

## 2. Complete Feature Inventory (21 Features)

Every feature from `PROJECT.md` is tracked and mapped across Tiers 1–4:

| ID | Feature | Requirement Summary | Tiers |
|---|---|---|---|
| **A1** | Main Laptop Camera | `getUserMedia` video device selector, live preview, permission/error UX, 1080p30/720p30 | T1, T2, T3, T4 |
| **A2** | Secondary Source: WebRTC Phone (`?mode=phone`) | One-scan QR modal (`?mode=phone&peer=<id>`), PeerJS signaling, rear/front flip | T1, T2, T3, T4 |
| **A3** | Secondary Source: Serverless Manual QR SDP | Non-trickle ICE `CR1:`/`CR0:` offer/answer generation, copy/paste, invalid payload rejection | T1, T2, T3, T4 |
| **A4** | Secondary Source: VDO.Ninja Tab Capture | `getDisplayMedia` capture + clean `track.onended` detach handling | T1, T2 |
| **A5** | Secondary Source: 2nd Local / Continuity Camera | Second `videoinput` device picker + duplicate-device warning | T1, T2 |
| **A6** | PiP Canvas Compositor & Quick Presets | Live 2D `<canvas>` compositor + 4 presets (`1/3 Bottom-Right`, `Swap`, `Main Only`, `Side-by-Side`) | T1, T2, T3, T4 |
| **A7** | Freeform Drag & Resize PiP Box | Toggleable freeform box with pointer drag/resize, `[0..1]` clamping, `localStorage` (`clickrec:pip-layout:v1`) | T1, T2, T3, T4 |
| **B1** | Live Audio Clicker DSP (`AudioWorkletNode`) | 4th-order Butterworth 5 kHz HPF + 5 ms envelope + 225 ms refractory inside `AudioWorkletNode` | T1, T3, T4 |
| **B2** | Selectable Mic (No AEC/NS/AGC) + Phone Audio Mix | Mic picker with `echoCancellation/noiseSuppression/autoGainControl: false`; phone audio mix toggle | T1, T2, T4 |
| **B3** | 3-Second Calibration Step | Guided 3 s capture modal with recommendation + Apply/Retry + clean mid-capture cancel | T1, T2, T4 |
| **B4** | Live HPF Level Meter | Live HPF level meter + threshold indicator + click/cooldown state | T1, T3, T4 |
| **B5** | Single-Click (1.5–2 s Cooldown) vs Double-Click FSM | Single-Click / Double-Click trigger mode toggle + Arm/Disarm switch | T1, T2, T3, T4 |
| **C1** | Clip-per-Click Recording Mode | Auto-saving sequential clips (`clip-001.{mp4,webm}`, `clip-002.{mp4,webm}`) in saved clips tray | T1, T3, T4 |
| **C2** | Continuous Mode + ClickCut Marker JSON Export | Continuous recording + clicker markers + `.clickcut.json` (`SerializedProjectSession` v1, `segmentRule: 'alternating'`, non-empty `takes[0].segments`, exact `filename` & `fileSize`) | T1, T2, T3, T4 |
| **C3** | H.264 1080p30 / 720p30 Toggle & MIME Negotiation | Resolution toggle updates canvas dimensions and is locked during active recording | T1, T2, T3, T4 |
| **C4** | Web Worker Compositor Timer + Screen Wake Lock | 30 Hz background-safe compositor ticks + `navigator.wakeLock.request('screen')` when armed/recording | T1, T4 |
| **C5** | 3-Tier Storage Sink | File System Access API (`showDirectoryPicker`) → OPFS → Blob download fallback + `AbortError` handling | T1, T2, T3, T4 |
| **D1** | Classroom Red Border + Large REC Timer | Full-viewport `pointer-events: none` red frame + large tabular-nums `REC` timer + clip/marker counter | T1, T3, T4 |
| **D2** | Optional Chime Played Outside Recording | Toggleable chime control triggering no errors during record start/stop | T1, T3, T4 |
| **D3** | Live RECORDING Status Synced to Phone | WebRTC DataChannel (`clickrec-ctrl`) status sync rendering full-screen red REC tally on `?mode=phone` | T1, T3, T4 |
| **E1** | Standalone PWA & Repo Integration | `manifest.webmanifest`, `public/sw.js` (`clickrec-` prefix, `activate` & `fetch` scope isolation), subpath `/antigravity/clickrec/`, `site/index.html` link, `README.md` entry | T1, T2, T3, T4 |

---

## 3. Test Architecture (`clickrec/e2e/`)

```text
clickrec/e2e/
├── __init__.py                  # Package marker
├── run_e2e.py                   # CLI entrypoint (--tier 1|2|3|4|all, --selfcheck, --base-url, --dist-dir, --server-mode, --filter, --headed, --json-report)
├── harness.py                   # SubpathStaticServer (root + /antigravity/clickrec/ + /antigravity/ site hub) & optional vite preview launcher, Chromium launcher, ClickRecTestCase base, init_script helpers
├── selectors.py                 # Accessible-first opaque-box locator registry & first_visible() resolver
├── clickcut_schema.py           # Strict ClickCut SerializedProjectSession v1 validator (matches clickcut/src/types/project.ts & timeline.ts)
├── test_harness_selfcheck.py    # Offline self-check suite (server, Chromium fake media, permission deny & display media single-fire onended mocks, ClickCut schema validator)
├── test_tier1_features.py       # Tier 1: Feature Coverage (all 21 features A1–A7, B1–B5, C1–C5, D1–D3, E1)
├── test_tier2_boundaries.py     # Tier 2: Boundary & Corner Cases
├── test_tier3_combinations.py   # Tier 3: Cross-Feature Combinations
└── test_tier4_scenarios.py      # Tier 4: Real-World Classroom Scenarios
```

### Runner CLI (`clickrec/e2e/run_e2e.py`)
- `python3 clickrec/e2e/run_e2e.py --tier 1|2|3|4|all` — runs the selected tier(s), auto-starting a local server for `clickrec/dist/` (default: in-process `SubpathStaticServer` serving both `/` and `/antigravity/clickrec/`; optional `--server-mode vite` starts `npx vite preview`).
- `python3 clickrec/e2e/run_e2e.py --tier all --base-url http://127.0.0.1:4173` — runs against an already-running server.
- `python3 clickrec/e2e/run_e2e.py --selfcheck` — runs `test_harness_selfcheck.py` independently of `clickrec/dist/`.
- Exit code `0` iff all executed tests pass with `0` failures and `0` errors.

### Browser Launch Flags
```python
[
    "--use-fake-ui-for-media-stream",
    "--use-fake-device-for-media-stream",
    "--autoplay-policy=no-user-gesture-required",
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    "--no-sandbox",
]
```

---

## 4. Tier 4: Real-World Classroom Scenarios

1. **Scenario 1 — Full Lecture Clip-per-Click Session (`test_t4_lecture_clip_per_click_session`):**
   - Teacher boots Desktop Studio, verifies main camera + live compositor canvas, runs 3-second audio calibration and applies settings, arms Single-Click mode with chime enabled, records two consecutive clips (`clip-001`, `clip-002`) observing the classroom red border + advancing `REC` timer + Wake Lock acquisition, and verifies both clips appear in the saved clips tray with downloadable media.
2. **Scenario 2 — Continuous Lecture with Clicker Markers + ClickCut Export (`test_t4_continuous_lecture_clickcut_workflow`):**
   - Teacher switches to Continuous mode (720p30), starts recording, marks 3 key moments during the lecture, stops recording, downloads `.clickcut.json`, and verifies the exported JSON passes ClickCut v1 schema validation (`version: 1`, `segmentRule: 'alternating'`, exact `filename` & positive `fileSize`, 3 ascending markers in seconds, non-empty `takes[0].segments`).
3. **Scenario 3 — Dual-Camera Classroom Setup: Phone Tab + Desktop Studio (`test_t4_dual_camera_classroom_phone_plus_studio`):**
   - Teacher opens Desktop Studio (Tab 1) and Phone Camera Mode `?mode=phone` (Tab 2), pairs them via Serverless Manual QR SDP Offer/Answer over local loopback ICE, switches PiP presets (`1/3 Bottom-Right` → `Side-by-Side` → `Swap`), toggles Phone Audio Mix, starts recording in Studio, verifies Tab 2 displays the synced full-screen red RECORDING tally via DataChannel `clickrec-ctrl`, and stops recording verifying Tab 2 returns to standby.
4. **Scenario 4 — PWA Subpath Hosting & Offline/Reload Persistence (`test_t4_pwa_subpath_offline_reload_persistence`):**
   - Seeds sibling `clickcut-v1` cache + sentinel on `/antigravity/` prior to SW registration, loads Studio under `/antigravity/clickrec/` with zero 404s, verifies `manifest.webmanifest` and scoped `sw.js` (`clickrec-` cache prefix leaving sibling `clickcut-v1` cache and sentinel entry untouched after activation + reload), customizes Freeform PiP layout, reloads the page, and confirms Freeform PiP rect persists via `clickrec:pip-layout:v1`.

---

## 5. Coverage Thresholds & Gate Criteria

- **Feature Coverage:** 100% of all 21 features (A1–A7, B1–B5, C1–C5, D1–D3, E1) covered in Tier 1, plus boundary cases in Tier 2, pairwise combinations in Tier 3, and 4 end-to-end classroom workflows in Tier 4.
- **Pass Threshold (M6 Final Milestone):** 100% pass rate (0 failures, 0 errors, 0 unexpected skips) across Tiers 1 → 2 → 3 → 4 sequentially, with zero uncaught `pageerror` exceptions.
- **Harness Readiness Gate (E2E Track):**
  1. All Python files in `clickrec/e2e/` compile cleanly (`python3 -m py_compile`).
  2. `python3 -m unittest discover -s clickrec/e2e -p "test_*.py"` discovers all 5 test modules cleanly.
  3. `python3 clickrec/e2e/run_e2e.py --selfcheck` passes 100% (proving Chromium fake-media launch, subpath static server, init-script mocks, and ClickCut v1 schema validator all work live).
  4. Zero modifications outside `clickrec/e2e/`, `TEST_INFRA.md`, and `TEST_READY.md`.
