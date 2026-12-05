# Project: ClickRec (`clickrec/`)

Standalone dual-camera classroom Picture-in-Picture (PiP) recorder PWA with live dog-training audio-clicker start/stop, built in `/home/antigravity/chetools/antigravity/clickrec/` following all `AGENTS.md` and `clickcut/` conventions.

---

## Architecture

- **Stack (matches `clickcut/`):** React 19 (`^19.1.0`), Vite 6 (`^6.3.5`), TypeScript 5.8 (`^5.8.3`, project references `tsconfig.app.json` + `tsconfig.node.json` with `tsc -b`), Tailwind CSS v4 (`@tailwindcss/vite` `^4.3.5`), Vitest 3 (`^3.1.4`, `environment: 'node'`), `lucide-react` (`^1.87.0`).
- **Additional runtime packages (installed in M1):** `peerjs` (`^1.5.4`), `qrcode` (`^1.5.4`), `@types/qrcode` (`^1.5.5`), `jsqr` (`^1.4.0`).
- **Two routes in one SPA (`src/App.tsx`):**
  - Default (Desktop Studio): Dual-camera PiP canvas compositor, audio clicker DSP + calibration + live HPF meter, recording controls (Clip-per-Click / Continuous + `.clickcut.json` export), 3-tier storage sink, Classroom Feedback HUD.
  - `?mode=phone` (Phone Camera Mode): Minimal rear-camera capture (`facingMode: { ideal: 'environment' }`), front/back flip, auto-connect via `?mode=phone&peer=<id>` or serverless manual QR SDP fallback, full-screen live RECORDING tally synced via WebRTC DataChannel.
- **Data Flow:**
  - Video: `Main Camera (getUserMedia)` + `Secondary Camera (WebRTC Phone | VDO.Ninja getDisplayMedia | 2nd Local/Continuity Camera)` → `PipCompositor` (2D `<canvas>` driven by 30 Hz `compositorTimer.worker.ts`) → `canvas.captureStream(30)`.
  - Audio: `Laptop/USB Mic (AEC/NS/AGC disabled)` → splits to (1) `AudioWorkletNode('clicker-processor')` → silent `GainNode(0)` → `destination` (detection + 25 Hz HPF telemetry), and (2) `GainNode` → `MediaStreamAudioDestinationNode` (`recDest`). Optional `Phone WebRTC Audio` → `GainNode(0|1)` → `recDest` only (never speakers or detector). Optional `Chime Synth (440–780 Hz sine)` → `AudioContext.destination` ONLY (never `recDest`), with 350 ms worklet mute gate.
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
| B1 | Live Audio Clicker DSP in `AudioWorkletNode` | 4th-order Butterworth 5 kHz HPF (`ButterworthHighPass4th`) + 5 ms peak/energy bins + causal trailing local RMS + 225 ms double-snap refractory merge inside `AudioWorkletNode` | M2 | ORIGINAL_REQUEST, survey_1, survey_3 |
| B2 | Selectable Mic (No AEC/NS/AGC) + Phone Audio Mix | Selectable laptop/USB mic with `echoCancellation: false, noiseSuppression: false, autoGainControl: false` for detection; optional toggle to mix phone WebRTC audio into recording only | M2, M5 | ORIGINAL_REQUEST, survey_3 |
| B3 | 3-Second Calibration Step | Guided 3 s PCM capture running `calibrateFromPcm` across `[3000, 4000, 5000, 6000, 7500]` Hz, recommending cutoff, sensitivity, and baseline floor with Apply/Retry | M2, M5 | ORIGINAL_REQUEST, survey_1, survey_3 |
| B4 | Live HPF Level Meter | ~25 Hz worklet telemetry (HPF peak, crest ratio, threshold) driving low-overhead live meter with threshold tick and click/cooldown badge | M2, M5 | ORIGINAL_REQUEST, survey_3 |
| B5 | Single-Click (1.5–2 s Cooldown) vs Double-Click FSM | Pure trigger FSM supporting Single-Click (`1500–2000 ms` cooldown, default `1750 ms`) vs Double-Click (2nd click window after 225 ms refractory) + Arm/Disarm switch | M2, M5 | ORIGINAL_REQUEST, survey_3 |
| C1 | Clip-per-Click Recording Mode | Auto-starts/stops sequential clips (`clip-001.mp4`, `clip-002.mp4`, ...) on clicker trigger with saved clips tray | M4, M5 | ORIGINAL_REQUEST, survey_3 |
| C2 | Continuous Mode + ClickCut Marker JSON Export | Continuous recording appending clicker markers; exports `.clickcut.json` (`SerializedProjectSession` v1 with populated `takes[0].segments`, `segmentRule: 'alternating'`, exact `filename` & `fileSize`) | M4, M5 | ORIGINAL_REQUEST, survey_1, survey_3 |
| C3 | H.264 1080p30 / 720p30 Toggle & MIME Negotiation | Resolution toggle locked while recording; negotiates H.264 MP4 → H.264 WebM → VP9/VP8 WebM with honest `.mp4`/`.webm` file extension | M4, M5 | ORIGINAL_REQUEST, survey_3 |
| C4 | Web Worker Compositor Timer + Screen Wake Lock | Dedicated ES module Web Worker driving 30 Hz compositor ticks (background-tab safe); Screen Wake Lock acquired when armed/recording/phone-mode and re-acquired on `visibilitychange` | M3, M4, M5 | ORIGINAL_REQUEST, survey_3 |
| C5 | 3-Tier Storage Sink | File System Access API (`showDirectoryPicker`) direct-to-disk streaming with serialized write queue → OPFS (`createWritable` check) → Blob download fallback | M4, M5 | ORIGINAL_REQUEST, survey_3 |
| D1 | Classroom Red Border + Large REC Timer | Full-viewport `pointer-events: none` high-visibility red frame (`10px`) + large tabular-nums `REC` timer + clip/marker counter readable from blackboard | M5 | ORIGINAL_REQUEST, survey_3 |
| D2 | Optional Chime Played Outside Recording | Web Audio sine chime (440–780 Hz) routed strictly to `AudioContext.destination` (never `recDest`) + 350 ms worklet mute gate | M2, M5 | ORIGINAL_REQUEST, survey_3 |
| D3 | Live RECORDING Status Synced to Phone | WebRTC DataChannel (`clickrec-ctrl`) JSON status sync on state change + 1 Hz heartbeat; phone renders full-screen red tally border + REC timer | M3, M5 | ORIGINAL_REQUEST, survey_3 |
| E1 | Standalone PWA & Repo Integration | `clickrec/` React 19/Vite 6/TS/Tailwind v4/Vitest setup, `base: process.env.VITE_BASE_PATH || './'`, `public/sw.js` (`CACHE_PREFIX = 'clickrec-'` + scope guard), `site/index.html`, `README.md`, root `package.json` `deploy:clickrec`, unit tests, `npm run test` + `npm run build` + `npm run deploy:dry-run` | M1, M5, M6 | ORIGINAL_REQUEST, AGENTS.md, survey_1, survey_2 |

---

## Milestones

| # | Name | Scope | Dependencies | Status |
|---|------|-------|--------------|--------|
| M1 | Scaffold, PWA & Core Types | `clickrec/` project config, `npm install` + `package-lock.json`, PWA files (`public/icon.svg`, `public/manifest.webmanifest`, `public/sw.js` with `clickrec-` prefix), `index.html`, `src/main.tsx`, `src/index.css`, `src/types/clickrec.ts` | none | DONE (16 files, 3/3 tests, 5/5 Gate PASS) |
| M2 | DSP, AudioWorklet & Trigger FSM | `src/dsp/butterworth.ts`, `src/dsp/realtimeClicker.ts`, `src/dsp/clickerWorklet.ts`, `src/audio/audioEngine.ts`, `src/core/triggerFsm.ts`, plus Vitest unit tests | M1 | IN_PROGRESS (`sub_orch_m2_r3`, `e1ae644908dfd9648688d2646f512e87`) |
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
  - `clickrec/src/dsp/butterworth.ts`, `clickrec/src/dsp/realtimeClicker.ts`, `clickrec/src/dsp/clickerWorklet.ts`, `clickrec/src/dsp/realtimeClicker.test.ts`
  - `clickrec/src/audio/audioEngine.ts`, `clickrec/src/audio/audioEngine.test.ts` (optional unit test)
  - `clickrec/src/core/triggerFsm.ts`, `clickrec/src/core/triggerFsm.test.ts`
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
  - `clickrec/src/components/ClickerPanel.tsx`
  - `clickrec/src/components/CalibrationModal.tsx`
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
- `TriggerMode = 'single' | 'double'`
- `RecordingMode = 'clip-per-click' | 'continuous'`
- `ResolutionPreset = '1080p30' | '720p30'`
- `SecondarySourceKind = 'none' | 'phone-peerjs' | 'phone-qr-sdp' | 'vdo-tab' | 'local-camera'`
- `StorageTier = 'fs-access' | 'opfs' | 'blob'`
- `ClickerDetection = { timeSec: number; peak: number; crestFactor: number; localRms: number }`
- `ClickerTelemetry = { peak: number; crestFactor: number; threshold: number; noiseFloor: number; muted: boolean }`
- `CalibrationResult = { recommendedCutoffHz: number; recommendedSensitivity: number; baselineRms: number; peakDbfs: number; bestCrest: number; sampleCount: number }`
- `PhoneStatusPacket = { type: 'status'; recording: boolean; armed: boolean; mode: RecordingMode; elapsedMs: number; clipNumber: number; markerCount: number; timestamp: number }`
- `ContinuousMarker = { id: string; timeSec: number; source: 'auto' | 'manual'; crestFactor?: number; peak?: number }`
- `SavedClipRecord = { id: string; filename: string; mimeType: string; sizeBytes: number; durationMs: number; tier: StorageTier; createdAt: number; downloadUrl?: string; opfsPath?: string; markerCount?: number; clickCutJsonFilename?: string; clickCutJsonUrl?: string }`
- `ClickCutSerializedSession` — exact match to `clickcut/src/types/project.ts` `SerializedProjectSession` (`version: 1`, `savedAt`, `sortMode`, `trimApplied`, `settings`, `takes`).

### 2. M2 ↔ M5 (`src/dsp/`, `src/audio/`, `src/core/`)
- `ButterworthHighPass4th(sampleRate: number, cutoffHz?: number)` — `reset()`, `processSample(x: number): number`, `processInPlace(samples: Float32Array): void`, `processBuffer(input: Float32Array, output?: Float32Array): Float32Array`.
- `RealtimeClickerDetector(config: { sampleRate: number; cutoffHz?: number; sensitivity?: number; baselineRms?: number })` — `processSamples(mono: Float32Array, startTimeSec?: number): ClickerDetection[]`, `updateConfig(partial)`, `muteForSec(durationSec: number)`, `getTelemetry(): ClickerTelemetry`, `reset()`.
- `calibrateFromPcm(pcm: Float32Array, sampleRate: number): CalibrationResult`.
- `TriggerFsm(config: { mode: TriggerMode; cooldownMs: number; doubleClickWindowMs?: number; armed: boolean })` — `onClick(nowMs: number): { triggered: boolean; reason: 'triggered' | 'disarmed' | 'cooldown' | 'awaiting-second' }`, `setConfig(partial)`, `getState(): { armed: boolean; awaitingSecond: boolean; cooldownRemainingMs: number }`, `reset()`.
- `AudioEngine` — `init(micDeviceId?: string): Promise<void>`, `setMicDevice(deviceId: string): Promise<void>`, `setPhoneAudioStream(stream: MediaStream | null): void`, `setPhoneAudioMixEnabled(enabled: boolean): void`, `updateDetectorConfig(partial)`, `playChime(kind: 'start' | 'stop' | 'marker'): void`, `captureCalibrationPcm(durationMs?: number): Promise<{ pcm: Float32Array; sampleRate: number }>`, `getRecordingAudioTrack(): MediaStreamTrack | null`, `onClick(cb)`, `onTelemetry(cb)`, `dispose(): Promise<void>`.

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
