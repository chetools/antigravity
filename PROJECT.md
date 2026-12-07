# Project: ClickRec (`clickrec/`)

Standalone dual-camera classroom Picture-in-Picture (PiP) recorder PWA with manual start/stop recording and manual markers, built in `/home/antigravity/chetools/antigravity/clickrec/` following all `AGENTS.md` and `clickcut/` conventions.

---

## Architecture

- **Stack (matches `clickcut/`):** React 19 (`^19.1.0`), Vite 6 (`^6.3.5`), TypeScript 5.8 (`^5.8.3`, project references `tsconfig.app.json` + `tsconfig.node.json` with `tsc -b`), Tailwind CSS v4 (`@tailwindcss/vite` `^4.3.5`), Vitest 3 (`^3.1.4`, `environment: 'node'`), `lucide-react` (`^1.87.0`).
- **Additional runtime packages (installed in M1):** `peerjs` (`^1.5.4`), `qrcode` (`^1.5.4`), `@types/qrcode` (`^1.5.5`), `jsqr` (`^1.4.0`).
- **Two routes in one SPA (`src/App.tsx`):**
  - Default (Desktop Studio): Dual-camera PiP canvas compositor, selectable microphone with phone-audio mix and chime cue, continuous recording controls with manual markers and `.clickcut.json` export, 3-tier storage sink, Classroom Feedback HUD.
  - `?mode=phone` (Phone Camera Mode): Minimal rear-camera capture (`facingMode: { ideal: 'environment' }`), front/back flip, auto-connect via `?mode=phone&peer=<id>` or serverless manual QR SDP fallback, full-screen live RECORDING tally synced via WebRTC DataChannel.
- **Data Flow:**
  - Video: `Main Camera (getUserMedia)` + `Secondary Camera (WebRTC Phone | VDO.Ninja getDisplayMedia | 2nd Local/Continuity Camera)` → `PipCompositor` (2D `<canvas>` driven by 30 Hz `compositorTimer.worker.ts`) → `canvas.captureStream(30)`.
  - Audio: `Laptop/USB Mic (AEC/NS/AGC disabled)` → `GainNode` → `MediaStreamAudioDestinationNode` (`recDest`). Optional `Phone WebRTC Audio` → `GainNode(0|1)` → `recDest` only (never speakers). Optional `Chime Synth (440–780 Hz sine)` → `AudioContext.destination` ONLY (never `recDest`), as a manual recording cue.
  - Recording & Storage: `new MediaStream([canvasVideoTrack, recDestAudioTrack])` → `MediaRecorder` (H.264 MP4 preferred, WebM fallback, 1 s timeslice) → serialized async write queue → `StorageSink` (Tier 1: File System Access API `showDirectoryPicker` → Tier 2: OPFS with `createWritable` check → Tier 3: Blob download).
  - ClickCut Interop: Continuous mode exports `.clickcut.json` conforming to `clickcut/src/types/project.ts` `SerializedProjectSession` (`version: 1`, marker times in seconds, exact `filename` + `fileSize`, `segmentRule: 'alternating'`, and **non-empty** pre-computed `takes[0].segments`).

---

## Feature Inventory

Every feature from `ORIGINAL_REQUEST.md` and Survey Explorers 1–3 is assigned a milestone below (zero unassigned):

| # | Feature | Description | Milestone | Source |
|---|---------|-------------|-----------|--------|
| A1 | Main Laptop Camera | `getUserMedia` video device selector, hot-plug `devicechange`, secure-context & permission error UX, resolution matching 1080p30/720p30 | M3, M5 | ORIGINAL_REQUEST, survey_3 |
| A2 | Secondary Source: WebRTC Phone (`?mode=phone`) | One-scan QR code (`?mode=phone&peer=<id>`) using PeerJS / public WebSocket signaling (plus optional custom server), explicit STUN servers, rear camera default + flip button | M3, M5 | ORIGINAL_REQUEST, survey_3 |
| A3 | Secondary Source: Serverless Manual QR SDP Fallback | Non-trickle ICE `RTCPeerConnection` with `deflate-raw` + base64url compressed offer/answer QR codes + copy/paste fallback + `BarcodeDetector`/`jsqr` scanner | M3, M5 | ORIGINAL_REQUEST, survey_3 |
| A4 | Secondary Source: VDO.Ninja Tab Capture | `getDisplayMedia` video capture with clean `track.onended` detach handling | M3, M5 | ORIGINAL_REQUEST, survey_3 |
| A5 | Secondary Source: 2nd Local / Continuity Camera | Second `videoinput` device picker with `devicechange` hot-plug support and duplicate-device warning | M3, M5 | ORIGINAL_REQUEST, survey_3 |
| A6 | PiP Canvas Compositor & Quick Presets | Real-time 2D `<canvas>` compositor with aspect-preserving center-crop (`cover`) and 4 presets: `1/3 Bottom-Right` (default), `Swap`, `Main Only`, `Side-by-Side` | M3, M5 | ORIGINAL_REQUEST, survey_3 |
| A7 | Freeform Drag & Resize PiP Box | Toggleable freeform PiP box with pointer drag + 4-corner resize handles, clamped normalized `[0..1]` rect saved to `localStorage` (`clickrec:pip-layout:v1`) | M3, M5 | ORIGINAL_REQUEST, survey_3 |
| B2 | Selectable Mic (No AEC/NS/AGC) + Phone Audio Mix | Selectable laptop/USB mic with `echoCancellation: false, noiseSuppression: false, autoGainControl: false`; optional toggle to mix phone WebRTC audio into recording only | M2, M5 | ORIGINAL_REQUEST, survey_3 |
| C1 | Manual Recording | Manual start/stop recording of sequential clips (`clip-001.mp4`, `clip-002.mp4`, ...) with saved clips tray | M4, M5 | ORIGINAL_REQUEST, survey_3 |
| C2 | Continuous Mode + ClickCut Marker JSON Export | Continuous recording with manual markers added from the recording panel; exports `.clickcut.json` (`SerializedProjectSession` v1 with populated `takes[0].segments`, `segmentRule: 'alternating'`, exact `filename` & `fileSize`) | M4, M5 | ORIGINAL_REQUEST, survey_1, survey_3 |
| C3 | H.264 1080p30 / 720p30 Toggle & MIME Negotiation | Resolution toggle locked while recording; negotiates H.264 MP4 → H.264 WebM → VP9/VP8 WebM with honest `.mp4`/`.webm` file extension | M4, M5 | ORIGINAL_REQUEST, survey_3 |
| C4 | Web Worker Compositor Timer + Screen Wake Lock | Dedicated ES module Web Worker driving 30 Hz compositor ticks (background-tab safe); Screen Wake Lock acquired while recording/phone-mode and re-acquired on `visibilitychange` | M3, M4, M5 | ORIGINAL_REQUEST, survey_3 |
| C5 | 3-Tier Storage Sink | File System Access API (`showDirectoryPicker`) direct-to-disk streaming with serialized write queue → OPFS (`createWritable` check) → Blob download fallback | M4, M5 | ORIGINAL_REQUEST, survey_3 |
| D1 | Classroom Red Border + Large REC Timer | Full-viewport `pointer-events: none` high-visibility red frame (`10px`) + large tabular-nums `REC` timer + clip/marker counter readable from blackboard | M5 | ORIGINAL_REQUEST, survey_3 |
| D2 | Optional Chime Played Outside Recording | Web Audio sine chime (440–780 Hz) routed strictly to `AudioContext.destination` (never `recDest`), used as a manual start/stop cue | M2, M5 | ORIGINAL_REQUEST, survey_3 |
| D3 | Live RECORDING Status Synced to Phone | WebRTC DataChannel (`clickrec-ctrl`) JSON status sync on state change + 1 Hz heartbeat; phone renders full-screen red tally border + REC timer | M3, M5 | ORIGINAL_REQUEST, survey_3 |
| E1 | Standalone PWA & Repo Integration | `clickrec/` React 19/Vite 6/TS/Tailwind v4/Vitest setup, `base: process.env.VITE_BASE_PATH || './'`, `public/sw.js` (`CACHE_PREFIX = 'clickrec-'` + scope guard), `site/index.html`, `README.md`, root `package.json` `deploy:clickrec`, unit tests, `npm run test` + `npm run build` + `npm run deploy:dry-run` | M1, M5, M6 | ORIGINAL_REQUEST, AGENTS.md, survey_1, survey_2 |

---

## Milestones

| # | Name | Scope | Dependencies | Status |
|---|------|-------|--------------|--------|
| M1 | Scaffold, PWA & Core Types | `clickrec/` project config, `npm install` + `package-lock.json`, PWA files (`public/icon.svg`, `public/manifest.webmanifest`, `public/sw.js` with `clickrec-` prefix), `index.html`, `src/main.tsx`, `src/index.css`, `src/types/clickrec.ts` | none | DONE (16 files, 3/3 tests, 5/5 Gate PASS) |
| M2 | Audio Engine | `src/audio/audioEngine.ts` (mic capture, recording mix, phone-audio mix, chime), plus Vitest unit tests | M1 | DONE |
| M3 | PiP Compositor, Sources & WebRTC Phone | `src/layout/pipLayout.ts`, `src/workers/compositorTimer.worker.ts`, `src/video/compositor.ts`, `src/sources/cameraSources.ts`, `src/webrtc/qrCodec.ts`, `src/webrtc/signaling.ts`, plus Vitest unit tests | M1 | IN_PROGRESS (`sub_orch_m3_r3`, `9be0404a1c031415ccb5a1b62a3c77d6`) |
| M4 | Recorder, 3-Tier Storage, Wake Lock & ClickCut Export | `src/recording/mimeNegotiator.ts`, `src/recording/recorderEngine.ts`, `src/storage/storageSink.ts`, `src/export/clickcutExport.ts`, `src/utils/wakeLock.ts`, plus Vitest unit tests | M1 | DONE (`sub_orch_m4_r3` 8 files, 38/38 tests, 5/5 Gate PASS) |
| M5 | Studio UI, Phone UI & Repo Integration | `src/App.tsx`, all `src/components/*.tsx`, plus repo root `site/index.html`, `README.md`, root `package.json` (`deploy:clickrec`), full unit test + build + `npm run deploy:dry-run` verification | M2, M3, M4 | PLANNED |
| M6 | Final Milestone (E2E Pass + Tier 5 Hardening) | Phase 1: Pass 100% of E2E tests (Tiers 1–4 from `TEST_READY.md`); Phase 2: Adversarial coverage hardening (Tier 5) + final `npm run test`, `npm run build`, `npm run deploy:dry-run` | M5, TEST_READY.md | PLANNED |
| E2E | E2E Testing Track (Parallel) | Requirement-driven opaque-box E2E test suite in `clickrec/e2e/` (Tiers 1–4), `TEST_INFRA.md`, and `TEST_READY.md` | none | DONE (`sub_orch_e2e_r2` 5/5 Strict AND Gate PASS; `TEST_READY.md` published — 49 discovered tests: 6 self-check + 43 E2E Tiers 1–4) |

---

## Code Layout & Exclusive File Ownership

All `clickrec/` code lives under `/home/antigravity/chetools/antigravity/clickrec/`. Concurrent milestones MUST ONLY write to their owned files:

- **M1 owns:**
  - `clickrec/package.json`, `clickrec/package-lock.json`
  - `clickrec/vite.config.ts`, `clickrec/vitest.config.ts`
  - `clickrec/tsconfig.json`, `clickrec/tsconfig.app.json`, `clickrec/tsconfig.node.json`
  - `clickrec/index.html`
  - `clickrec/public/icon.svg`, `clickrec/public/manifest.webmanifest`, `clickrec/public/sw.js`
  - `clickrec/src/main.tsx`, `clickrec/src/index.css`, `clickrec/src/types/clickrec.ts`
  - `clickrec/src/App.tsx` (minimal placeholder in M1 so `tsc -b && vite build` passes; M5 replaces `src/App.tsx`)
- **M2 owns:**
  - `clickrec/src/audio/audioEngine.ts`, `clickrec/src/audio/audioEngine.test.ts` (optional unit test)
  - `clickrec/src/audio/audioReadiness.ts`, `clickrec/src/audio/audioReadiness.test.ts`
- **M3 owns:**
  - `clickrec/src/layout/pipLayout.ts`, `clickrec/src/layout/pipLayout.test.ts`
  - `clickrec/src/workers/compositorTimer.worker.ts`
  - `clickrec/src/video/compositor.ts`
  - `clickrec/src/sources/cameraSources.ts`
  - `clickrec/src/webrtc/qrCodec.ts`, `clickrec/src/webrtc/qrCodec.test.ts`, `clickrec/src/webrtc/signaling.ts`, `clickrec/src/webrtc/signaling.test.ts` (optional unit test)
- **M4 owns:**
  - `clickrec/src/recording/mimeNegotiator.ts`, `clickrec/src/recording/mimeNegotiator.test.ts`, `clickrec/src/recording/recorderEngine.ts`
  - `clickrec/src/storage/storageSink.ts`, `clickrec/src/storage/storageSink.test.ts`
  - `clickrec/src/export/clickcutExport.ts`, `clickrec/src/export/clickcutExport.test.ts`
  - `clickrec/src/utils/wakeLock.ts`
- **M5 owns:**
  - `clickrec/src/App.tsx`
  - `clickrec/src/components/NativeDialog.tsx`
  - `clickrec/src/components/PreviewStage.tsx`
  - `clickrec/src/components/SourcePanel.tsx`
  - `clickrec/src/components/AudioPanel.tsx`
  - `clickrec/src/components/RecordingPanel.tsx`
  - `clickrec/src/components/ClassroomFeedbackHud.tsx`
  - `clickrec/src/components/PhoneConnectModal.tsx`
  - `clickrec/src/components/PhoneCameraView.tsx`
  - Repo root integration: `site/index.html`, `README.md`, `package.json`
- **E2E Testing Track owns:**
  - `TEST_INFRA.md`, `TEST_READY.md` (at repo root)
  - `clickrec/e2e/` (opaque-box Playwright E2E test harness & Tiers 1–4 tests)

---

## Interface Contracts

All shared types live in `clickrec/src/types/clickrec.ts` (created in M1, imported by M2/M3/M4/M5):

### 1. Core Shared Types (`src/types/clickrec.ts`)
- `PipPreset = 'bottom-right' | 'swap' | 'main-only' | 'side-by-side'`
- `NormalizedRect = { x: number; y: number; w: number; h: number }` (values in `[0, 1]`)
- `PipLayoutState = { preset: PipPreset; freeformEnabled: boolean; freeformRect: NormalizedRect }`
- `RecordingMode = 'continuous'`
- `ResolutionPreset = '1080p30' | '720p30'`
- `SecondarySourceKind = 'none' | 'phone-peerjs' | 'phone-qr-sdp' | 'vdo-tab' | 'local-camera'`
- `StorageTier = 'fs-access' | 'opfs' | 'blob'`
- `PhoneStatusPacket = { type: 'status'; recording: boolean; elapsedMs: number; clipNumber: number; timestamp: number }` (packets from older builds carrying extra fields are tolerated on parse and normalized)
- `ContinuousMarker = { id: string; timeSec: number; source: 'manual' }`
- `SavedClipRecord = { id: string; filename: string; mimeType: string; sizeBytes: number; durationMs: number; tier: StorageTier; createdAt: number; downloadUrl?: string; opfsPath?: string; markerCount?: number; clickCutJsonFilename?: string; clickCutJsonUrl?: string }`
- `ClickCutSerializedSession` — exact match to `clickcut/src/types/project.ts` `SerializedProjectSession` (`version: 1`, `savedAt`, `sortMode`, `trimApplied`, `settings`, `takes`).

### 2. M2 ↔ M5 (`src/audio/`)
- `AudioEngine` — `init(micDeviceId?: string): Promise<void>`, `setMicDevice(deviceId: string): Promise<void>`, `setPhoneAudioStream(stream: MediaStream | null): void`, `setPhoneAudioMixEnabled(enabled: boolean): void`, `playChime(kind: 'start' | 'stop' | 'marker'): void`, `getRecordingAudioTrack(): MediaStreamTrack | null`, `getRecordingStream(): MediaStream | null`, `getRecordingAnalyser(): AnalyserNode | null`, `dispose(): Promise<void>`.

### 3. M3 ↔ M5 (`src/layout/`, `src/video/`, `src/sources/`, `src/webrtc/`)
- `pipLayout.ts`: `DEFAULT_PIP_LAYOUT`, `PIP_LAYOUT_STORAGE_KEY = 'clickrec:pip-layout:v1'`, `clampNormalizedRect(rect)`, `loadPipLayout(storage?)`, `savePipLayout(state, storage?)`, `computeLayoutDraws(state, canvasW, canvasH, mainDims, subDims) → LayoutDrawOp[]`, `hitTestPipBox(nx, ny, rect) → PipHitTarget`.
- `PipCompositor`: `attachCanvas(canvas)`, `setSources(mainVideo, subVideo)`, `setLayout(state)`, `setResolution(preset)`, `start(): void`, `stop(): void`, `getStream(): MediaStream`.
- `cameraSources.ts`: `listMediaDevices()`, `openMainCamera(deviceId?, preset?)`, `openSecondCamera(deviceId?)`, `openDisplayTabCapture(onEnded?)`, `stopStream(stream)`.
- `qrCodec.ts`: `encodeSdpPayload(type: 'offer' | 'answer', sdp: string): Promise<string>`, `decodeSdpPayload(encoded: string): Promise<{ type: 'offer' | 'answer'; sdp: string }>` (`CR1:` prefix + `deflate-raw` + base64url, with uncompressed `CR0:` fallback if `CompressionStream` unavailable).
- `signaling.ts`: `PhoneHostSession` (`startPeerJs(customServer?)`, `createManualOffer()`, `acceptManualAnswer(encoded)`, `sendStatus(packet)`, `onRemoteStream`, `onConnectionState`, `dispose()`), `PhoneClientSession` (`connectPeerJs(hostPeerId, stream, customServer?)`, `acceptManualOfferAndCreateAnswer(encoded, stream)`, `onStatus`, `onConnectionState`, `dispose()`).

### 4. M4 ↔ M5 (`src/recording/`, `src/storage/`, `src/export/`, `src/utils/`)
- `mimeNegotiator.ts`: `negotiateRecorderMime(isTypeSupported?: (m: string) => boolean) → { mimeType: string; extension: 'mp4' | 'webm'; codecLabel: string }`, `formatClipFilename(clipIndex: number, extension: 'mp4' | 'webm') → string` (`clip-001.mp4`).
- `storageSink.ts`: `StorageSinkManager` — `pickDirectory()`, `getActiveTier(): StorageTier`, `getDirectoryName(): string | null`, `openRecordingFile(filename: string, mimeType: string): Promise<WritableRecordingHandle>`, `writeSmallTextFile(filename: string, content: string, mimeType: string): Promise<{ downloadUrl?: string; savedToDisk: boolean }>`.
- `recorderEngine.ts`: `RecorderEngine` — `startRecording(stream, filename, sink)`, `stopRecording(): Promise<{ sizeBytes: number; durationMs: number; downloadUrl?: string; opfsPath?: string; mimeType: string }>`, `isRecording(): boolean`.
- `clickcutExport.ts`: `buildClickCutProjectJson(opts: { filename: string; fileSize: number; durationSec: number; markers: ContinuousMarker[]; hpfCutoffHz: number; sensitivity: number }) → ClickCutSerializedSession` (populates `takes[0].segments` with `segmentRule: 'alternating'` so `segments` is non-empty when markers exist or full-duration single segment if 0 markers).
- `wakeLock.ts`: `WakeLockManager` — `acquire()`, `release()`, `isActive()`, auto re-acquire on `visibilitychange`.
