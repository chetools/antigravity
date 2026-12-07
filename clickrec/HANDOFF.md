# ClickRec (`clickrec/`) — Handoff Document

**Repository:** `chetools/antigravity`
**App:** A standalone dual-camera classroom Picture-in-Picture (PiP) recorder PWA. Recording is started and stopped manually; markers are added manually during a recording. There is no audio-based triggering of any kind.

---

## 1. What the app does

1. **Dual Camera + PiP Compositor**
   - Main laptop camera (`getUserMedia`) + a secondary source:
     - **(a) Built-in WebRTC phone camera mode** (`?mode=phone` via one-scan QR code using PeerJS/public WebSocket signaling + serverless manual QR SDP fallback)
     - **(b) VDO.Ninja tab capture** (`getDisplayMedia`)
     - **(c) Second local camera / Continuity Camera**
     - **(d) Iriun phone camera** (presented by its driver as a local camera)
   - Default layout: bottom-right 1/3 PiP with quick presets (**1/3 Bottom-Right**, **Swap**, **Main Only**, **Side-by-Side**) plus a toggleable freeform drag-and-resize PiP box saved in `localStorage` (`clickrec:pip-layout:v1`).
   - Secondary-source connections are preserved across switching: toggling a source off only hides it.
2. **Audio**
   - Selectable laptop/USB microphone with browser AEC/NS/AGC disabled (`echoCancellation/noiseSuppression/autoGainControl: false`), routed to the recording mix only (never to speakers).
   - Optional toggle to mix phone WebRTC audio into the recording only.
   - Optional chime, routed strictly to `AudioContext.destination` (never into the recording), used as a manual start/stop/marker cue.
   - A live waveform displays the recording audio mix.
   - Choosing a microphone starts the audio engine; pressing Start Recording also initialises audio first and refuses to record if the microphone cannot be opened.
3. **Recording & Storage**
   - Continuous recording with manual start/stop, pause/resume (button or Space bar), and an **Add Marker** button for manual markers.
   - After a recording, a ClickCut-compatible marker JSON export (`.clickcut.json`) is offered; it carries the manual markers. Takes use the ClickCut default `hpfCutoffHz`/`sensitivity` values — no recording-side settings are written into them. Session files from older builds that carry extra fields still parse.
   - H.264 1080p30 / 720p30 toggle, Web Worker compositor timer, Screen Wake Lock while recording, direct-to-disk streaming via File System Access API (`showDirectoryPicker`, with a persistent "Save recordings to folder" setting), and OPFS / Blob fallback.
4. **Classroom Feedback**
   - High-visibility red screen border + large `REC` timer readable from the blackboard, and live `RECORDING` status synced to the phone screen via WebRTC DataChannel (`clickrec-ctrl`). The phone status packet carries only `type`, `recording`, `elapsedMs`, `clipNumber`, and `timestamp`.
5. **Repo Integration (`AGENTS.md`)**
   - Matches `clickcut/`'s React 19 + Vite 6 + TypeScript + Tailwind v4 + Vitest setup.
   - Scoped PWA (`public/sw.js` with `CACHE_PREFIX = 'clickrec-'` and scope guard).
   - **NEVER create `.github/workflows/` files.**

---

## 2. Engine APIs (`clickrec/src/`)

### Types — `src/types/clickrec.ts`
All shared types, including `PipPreset`, `PipLayoutState`, `RecordingMode` (`'continuous'`), `ResolutionPreset`, `SecondarySourceKind`, `StorageTier`, `PhoneStatusPacket`, `ContinuousMarker` (`{ id, timeSec, source: 'manual' }`), `SavedClipRecord`, the ClickCut interop types, and `RESOLUTION_PRESETS`.

### Audio — `src/audio/`
- `audioEngine.ts` — `AudioEngine`: `init(micDeviceId?)`, `setMicDevice(deviceId)`, `setPhoneAudioStream(stream | null)`, `setPhoneAudioMixEnabled(enabled)`, `playChime('start' | 'stop' | 'marker')`, `getRecordingAudioTrack()`, `getRecordingStream()`, `getRecordingAnalyser()`, `dispose()`. Owns the AudioContext lifecycle and the recording mix graph (mic gain → analyser → recording destination; phone gain → analyser → recording destination).
- `audioReadiness.ts` — helpers so a microphone choice, or recording start, initialises the engine first.

### PiP, Sources & WebRTC — `src/layout/`, `src/video/`, `src/sources/`, `src/webrtc/`, `src/workers/`
- `pipLayout.ts` — layout presets, freeform rect clamping, `localStorage` persistence.
- `compositor.ts` — `PipCompositor` driven by the compositor timer worker.
- `cameraSources.ts` / `sourceStreams.ts` / `vdoNinja.ts` — camera, tab-capture, and per-source stream caching.
- `qrCodec.ts` — `CR1:`/`CR0:` SDP payload encoding and phone connect URL build/parse.
- `signaling.ts` — `PhoneHostSession` and `PhoneClientSession` (PeerJS + manual QR SDP), `parsePhoneStatusPacket()` (tolerant of extra fields from older builds), `sendStatus(packet)`.

### Recorder, Storage, Export & Wake Lock — `src/recording/`, `src/storage/`, `src/export/`, `src/utils/`
- `mimeNegotiator.ts`, `recorderEngine.ts`, `containerDuration.ts` — MIME negotiation, recording, and recorded-file duration repair.
- `storageSink.ts`, `directoryStore.ts` — 3-tier storage sink and persisted folder handle.
- `clickcutExport.ts` — `buildClickCutProjectJson({ filename, fileSize, durationSec, markers })` → `ClickCutSerializedSession`, plus segment building and filename formatting.
- `wakeLock.ts` — `WakeLockManager` (`acquire`, `release`, `isActive`).

---

## 3. UI Components (`src/components/`)

- `App.tsx` — Desktop Studio (or `PhoneCameraView` in `?mode=phone` mode): coordinates compositor, audio, sources, phone host, recorder, storage, and wake lock; broadcasts phone status on change and at 1 Hz while recording.
- `PreviewStage.tsx` — canvas stage, PiP presets, freeform controls.
- `SourcePanel.tsx` — main camera picker and secondary-source toggles (WebRTC, VDO.Ninja, Iriun, Webcam 2).
- `AudioPanel.tsx` — microphone selector, **Mix Phone Audio** toggle, **Chime** toggle, microphone error display.
- `AudioWaveform.tsx` — live waveform of the recording audio mix.
- `RecordingPanel.tsx` — resolution, folder picker, Start/Stop/Pause, **Add Marker**, saved clips tray, and the **Export .clickcut.json** link.
- `ClassroomFeedbackHud.tsx` — full-viewport REC/PAUSED border and timer.
- `PhoneConnectModal.tsx`, `PhoneCameraView.tsx`, `NativeDialog.tsx` — phone pairing, phone mode, and the shared dialog wrapper.

---

## 4. Verification

```bash
cd clickrec
npm run test    # Vitest unit tests
npm run build   # tsc -b && vite build

cd ..
python3 clickrec/e2e/run_e2e.py --tier all   # opaque-box Playwright E2E (see TEST_INFRA.md / TEST_READY.md)
python3 -m py_compile clickrec/e2e/*.py
```

Deployment is by the coordinator only, via the repo's `gh-pages` script (see `AGENTS.md`); do not push or deploy from a feature task.

---

## 5. Key Reference Files

- `AGENTS.md` — Mandatory repository conventions
- `PROJECT.md` — Architecture, feature inventory, and interface contracts
- `TEST_INFRA.md` — Playwright E2E harness architecture & fake-media details
- `TEST_READY.md` — E2E catalog mapped to features
- `clickrec/e2e/selectors.py` — Accessible-first selector registry for UI controls
- `clickcut/src/types/project.ts` — Upstream ClickCut `.clickcut.json` schema reference
