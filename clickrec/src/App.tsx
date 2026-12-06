import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  CalibrationResult,
  ClickerTelemetry,
  ContinuousMarker,
  NormalizedRect,
  PhoneStatusPacket,
  PipLayoutState,
  PipPreset,
  RecordingMode,
  ResolutionPreset,
  SavedClipRecord,
  StorageTier,
  TriggerMode,
} from './types/clickrec';
import { AudioEngine } from './audio/audioEngine';
import {
  applyMicSelection,
  buildStreamAfterAudioInit,
} from './audio/audioReadiness';
import { TriggerFsm } from './core/triggerFsm';
import { calibrateFromPcm } from './dsp/realtimeClicker';
import { PipCompositor } from './video/compositor';
import { loadPipLayout, savePipLayout } from './layout/pipLayout';
import {
  listMediaDevices,
  openDisplayTabCapture,
  openMainCamera,
  openSecondCamera,
  stopStream,
} from './sources/cameraSources';
import { findIriunCamera } from './sources/vdoNinja';
import { PhoneHostSession } from './webrtc/signaling';
import { buildPhoneConnectUrl, parsePhoneConnectUrl } from './webrtc/qrCodec';
import { SourceStreamCache, type CachedSourceKind } from './sources/sourceStreams';
import { RecorderEngine } from './recording/recorderEngine';
import { formatClipFilename, negotiateRecorderMime } from './recording/mimeNegotiator';
import { StorageSinkManager } from './storage/storageSink';
import { loadDirectoryHandle, saveDirectoryHandle } from './storage/directoryStore';
import { buildClickCutProjectJson, formatClickCutFilename } from './export/clickcutExport';
import { WakeLockManager } from './utils/wakeLock';
import { PreviewStage } from './components/PreviewStage';
import { SourcePanel, type SourceKindUi } from './components/SourcePanel';
import { PhoneConnectModal } from './components/PhoneConnectModal';
import { ClickerPanel } from './components/ClickerPanel';
import { CalibrationModal } from './components/CalibrationModal';
import { RecordingPanel, type ClickCutExportInfo } from './components/RecordingPanel';
import { AudioWaveform } from './components/AudioWaveform';
import { ClassroomFeedbackHud } from './components/ClassroomFeedbackHud';
import { PhoneCameraView } from './components/PhoneCameraView';

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}

export function App() {
  const parsedUrl = parsePhoneConnectUrl(
    typeof window !== 'undefined' ? window.location.href : '',
  );
  if (parsedUrl.isPhoneMode) {
    return <PhoneCameraView />;
  }
  return <DesktopStudio />;
}

function DesktopStudio() {
  // ----- Engine instances (created once) -----
  const compositorRef = useRef<PipCompositor | null>(null);
  const audioRef = useRef<AudioEngine | null>(null);
  const fsmRef = useRef<TriggerFsm | null>(null);
  const recorderRef = useRef<RecorderEngine | null>(null);
  const sinkRef = useRef<StorageSinkManager | null>(null);
  const hostRef = useRef<PhoneHostSession | null>(null);
  const wakeLockRef = useRef<WakeLockManager | null>(null);

  if (!fsmRef.current) {
    fsmRef.current = new TriggerFsm({
      mode: 'single',
      cooldownMs: 1750,
      doubleClickWindowMs: 900,
      armed: false,
    });
  }
  if (!recorderRef.current) recorderRef.current = new RecorderEngine();
  if (!sinkRef.current) sinkRef.current = new StorageSinkManager();
  if (!wakeLockRef.current) wakeLockRef.current = new WakeLockManager();

  // ----- Media element / stream refs -----
  const canvasElRef = useRef<HTMLCanvasElement | null>(null);
  const mainVideoRef = useRef<HTMLVideoElement | null>(null);
  const subVideoRef = useRef<HTMLVideoElement | null>(null);
  const mainStreamRef = useRef<MediaStream | null>(null);
  // Per-source stream cache: switching the selected secondary source never
  // tears down the other sources; each kind keeps its live stream here and
  // re-attaches it to the sub-video element when selected again.
  const subStreamsRef = useRef<SourceStreamCache | null>(null);
  if (!subStreamsRef.current) subStreamsRef.current = new SourceStreamCache();
  const subOwnedRef = useRef(new Map<CachedSourceKind, MediaStream>());
  const sourceKindRef = useRef<SourceKindUi | 'none'>('none');

  // ----- UI state -----
  const [layout, setLayout] = useState<PipLayoutState>(() => loadPipLayout());
  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  const [resolution, setResolution] = useState<ResolutionPreset>('1080p30');
  const resolutionRef = useRef(resolution);
  resolutionRef.current = resolution;

  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [microphones, setMicrophones] = useState<MediaDeviceInfo[]>([]);
  const [mainDeviceId, setMainDeviceId] = useState('');
  const mainDeviceIdRef = useRef('');
  const [secondDeviceId, setSecondDeviceId] = useState('');
  const [micDeviceId, setMicDeviceId] = useState('');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [sourceKind, setSourceKind] = useState<SourceKindUi | 'none'>('none');
  const [sourceNote, setSourceNote] = useState<string | null>(null);
  const [vdoCaptured, setVdoCaptured] = useState(false);

  const [telemetry, setTelemetry] = useState<ClickerTelemetry | null>(null);
  const [triggerMode, setTriggerMode] = useState<TriggerMode>('single');
  const [cooldownMs, setCooldownMs] = useState(1750);
  const [armed, setArmed] = useState(false);
  const armedRef = useRef(false);
  const [chimeEnabled, setChimeEnabled] = useState(false);
  const chimeRef = useRef(false);
  const [phoneMixEnabled, setPhoneMixEnabled] = useState(false);
  const [audioError, setAudioError] = useState<string | null>(null);
  const [fsmNote, setFsmNote] = useState<string | null>(null);
  const [cutoffHz, setCutoffHz] = useState(5000);
  const [sensitivity, setSensitivity] = useState(0.5);
  const audioReadyRef = useRef(false);

  const [mode, setMode] = useState<RecordingMode>('clip-per-click');
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const [recording, setRecording] = useState(false);
  const recordingRef = useRef(false);
  const [recPaused, setRecPaused] = useState(false);
  const recPausedRef = useRef(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const recStartedAtRef = useRef(0);
  const [clips, setClips] = useState<SavedClipRecord[]>([]);
  const clipCounterRef = useRef(0);
  const markersRef = useRef<ContinuousMarker[]>([]);
  const [markerCount, setMarkerCount] = useState(0);
  const [clickCutExport, setClickCutExport] = useState<ClickCutExportInfo | null>(null);
  const clickCutUrlRef = useRef<string | null>(null);
  const [storageTier, setStorageTier] = useState<StorageTier>('blob');
  const [directoryName, setDirectoryName] = useState<string | null>(null);
  const [folderPermissionPending, setFolderPermissionPending] = useState(false);
  const [folderError, setFolderError] = useState<string | null>(null);
  const [folderBlocked, setFolderBlocked] = useState(false);
  const [recordError, setRecordError] = useState<string | null>(null);

  const [phoneModalOpen, setPhoneModalOpen] = useState(false);
  const [calibModalOpen, setCalibModalOpen] = useState(false);
  const [phoneStatus, setPhoneStatus] = useState('Not connected');
  const [peerUrl, setPeerUrl] = useState<string | null>(null);
  const peerStartedRef = useRef(false);

  // ----- Helpers -----
  const getAudio = useCallback((): AudioEngine => {
    if (!audioRef.current) audioRef.current = new AudioEngine();
    return audioRef.current;
  }, []);

  const showSubStream = useCallback((stream: MediaStream | null) => {
    if (subVideoRef.current) {
      subVideoRef.current.srcObject = stream;
      if (stream) subVideoRef.current.play().catch(() => {});
    }
  }, []);

  const getHost = useCallback((): PhoneHostSession => {
    if (!hostRef.current) {
      const host = new PhoneHostSession();
      host.onRemoteStream((stream) => {
        // Cache the phone stream under its own kind; show it only when Phone
        // is the selected source, and never disturb the other sources.
        subStreamsRef.current?.set('phone', stream);
        if (sourceKindRef.current === 'phone') {
          showSubStream(stream);
        }
        if (stream) {
          audioRef.current?.setPhoneAudioStream(stream);
          setPhoneStatus('Connected');
          // Pairing succeeded: close the pairing modal immediately and
          // return to the main studio view (Phone source stays toggled on).
          setPhoneModalOpen(false);
        }
      });
      host.onConnectionState((state) => {
        setPhoneStatus(state.charAt(0).toUpperCase() + state.slice(1));
        if (state === 'connected') {
          setPhoneModalOpen(false);
        }
      });
      hostRef.current = host;
    }
    return hostRef.current;
  }, [showSubStream]);

  /**
   * Caches a stream under its source kind and shows it when that kind is the
   * selected source. Replacing a kind's own locally-owned stream (local
   * camera / tab capture) stops the replaced stream; the phone stream is
   * owned by the host session and is never stopped here.
   */
  const attachSubStream = useCallback(
    (stream: MediaStream | null, kind: CachedSourceKind, owned: boolean) => {
      const cache = subStreamsRef.current;
      if (owned) {
        const previous = subOwnedRef.current.get(kind);
        if (previous && previous !== stream) {
          stopStream(previous);
        }
        if (stream) subOwnedRef.current.set(kind, stream);
        else subOwnedRef.current.delete(kind);
      }
      cache?.set(kind, stream);
      if (sourceKindRef.current === kind) {
        showSubStream(stream);
      }
    },
    [showSubStream],
  );

  const refreshDevices = useCallback(async (preferredMainId?: string) => {
    const lists = await listMediaDevices();
    setCameras(lists.cameras);
    setMicrophones(lists.microphones);
    if (lists.cameras.length > 0) {
      const match =
        (preferredMainId &&
          lists.cameras.find((c) => c.deviceId === preferredMainId)?.deviceId) ||
        mainDeviceIdRef.current ||
        lists.cameras[0].deviceId;
      mainDeviceIdRef.current = match;
      setMainDeviceId(match);
      setSecondDeviceId((prev) =>
        prev && lists.cameras.some((c) => c.deviceId === prev)
          ? prev
          : lists.cameras[1]?.deviceId || lists.cameras[0].deviceId,
      );
    }
    if (lists.microphones.length > 0) {
      setMicDeviceId((prev) =>
        prev && lists.microphones.some((m) => m.deviceId === prev)
          ? prev
          : lists.microphones[0].deviceId,
      );
    }
    return lists;
  }, []);

  const ensureAudio = useCallback(
    async (micId?: string): Promise<boolean> => {
      const audio = getAudio();
      try {
        await audio.init(micId || undefined);
        audioReadyRef.current = true;
        setAudioError(null);
        return true;
      } catch (err) {
        setAudioError(
          `Microphone error: ${errorMessage(err, 'unable to open the microphone.')}`,
        );
        return false;
      }
    },
    [getAudio],
  );

  // ----- Studio bootstrap -----
  useEffect(() => {
    const compositor = new PipCompositor();
    compositorRef.current = compositor;
    if (canvasElRef.current) compositor.attachCanvas(canvasElRef.current);
    compositor.setSources(mainVideoRef.current, subVideoRef.current);
    compositor.setLayout(layoutRef.current);
    compositor.setResolution(resolutionRef.current);
    compositor.start();

    setStorageTier(sinkRef.current?.getActiveTier() ?? 'blob');

    let cancelled = false;
    const initCameras = async () => {
      try {
        const stream = await openMainCamera(undefined, resolutionRef.current);
        if (cancelled) {
          stopStream(stream);
          return;
        }
        mainStreamRef.current = stream;
        if (mainVideoRef.current) {
          mainVideoRef.current.srcObject = stream;
          mainVideoRef.current.play().catch(() => {});
        }
        setCameraError(null);
        const trackDeviceId = stream.getVideoTracks()[0]?.getSettings().deviceId;
        await refreshDevices(trackDeviceId).catch(() => {});
      } catch (err) {
        if (cancelled) return;
        setCameraError(errorMessage(err, 'Unable to open the main camera.'));
        await refreshDevices().catch(() => {});
      }
    };
    void initCameras();

    const onDeviceChange = () => {
      void refreshDevices().catch(() => {});
    };
    navigator.mediaDevices?.addEventListener?.('devicechange', onDeviceChange);

    return () => {
      cancelled = true;
      navigator.mediaDevices?.removeEventListener?.('devicechange', onDeviceChange);
      compositor.dispose();
      stopStream(mainStreamRef.current);
      for (const owned of subOwnedRef.current.values()) {
        stopStream(owned);
      }
      subOwnedRef.current.clear();
      mainStreamRef.current = null;
      hostRef.current?.dispose();
      void audioRef.current?.dispose();
      void wakeLockRef.current?.release();
      if (clickCutUrlRef.current) URL.revokeObjectURL(clickCutUrlRef.current);
    };
    // Bootstrap runs once on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ----- Layout / resolution -----
  const applyLayout = useCallback((next: PipLayoutState, persist: boolean) => {
    setLayout(next);
    layoutRef.current = next;
    compositorRef.current?.setLayout(next);
    if (persist) savePipLayout(next);
  }, []);

  const handlePresetChange = useCallback(
    (preset: PipPreset) => {
      applyLayout({ ...layoutRef.current, preset }, true);
    },
    [applyLayout],
  );

  const handleFreeformToggle = useCallback(
    (enabled: boolean) => {
      applyLayout({ ...layoutRef.current, freeformEnabled: enabled }, true);
    },
    [applyLayout],
  );

  const handleRectChange = useCallback(
    (rect: NormalizedRect) => {
      applyLayout({ ...layoutRef.current, freeformRect: rect }, false);
    },
    [applyLayout],
  );

  const handleRectCommit = useCallback(
    (rect: NormalizedRect) => {
      applyLayout({ ...layoutRef.current, freeformRect: rect }, true);
    },
    [applyLayout],
  );

  const handleResolutionChange = useCallback((preset: ResolutionPreset) => {
    if (recordingRef.current) return;
    setResolution(preset);
    resolutionRef.current = preset;
    compositorRef.current?.setResolution(preset);
  }, []);

  // ----- Camera source handlers -----
  const handleMainDeviceChange = useCallback(async (deviceId: string) => {
    mainDeviceIdRef.current = deviceId;
    setMainDeviceId(deviceId);
    if (!deviceId) return;
    try {
      const stream = await openMainCamera(deviceId, resolutionRef.current);
      stopStream(mainStreamRef.current);
      mainStreamRef.current = stream;
      if (mainVideoRef.current) {
        mainVideoRef.current.srcObject = stream;
        mainVideoRef.current.play().catch(() => {});
      }
      setCameraError(null);
    } catch (err) {
      setCameraError(errorMessage(err, 'Unable to open the main camera.'));
    }
  }, []);

  const openLocalSecondCamera = useCallback(
    async (deviceId: string) => {
      if (!deviceId || deviceId === mainDeviceIdRef.current) {
        attachSubStream(null, 'local', true);
        return;
      }
      try {
        const stream = await openSecondCamera(deviceId);
        attachSubStream(stream, 'local', true);
        setSourceNote(null);
      } catch (err) {
        setSourceNote(`Second camera error: ${errorMessage(err, 'unable to open.')}`);
      }
    },
    [attachSubStream],
  );

  /**
   * Opens the Iriun phone camera (an ordinary system camera whose label
   * contains "Iriun") as the secondary source. Iriun has no separate
   * transport: the phone app + desktop driver present it as a local
   * camera, so this is the same open path as the 2nd Local Camera,
   * cached under its own kind so switching away preserves it.
   */
  const openIriunCamera = useCallback(
    async (deviceId: string) => {
      if (!deviceId || deviceId === mainDeviceIdRef.current) return;
      try {
        const stream = await openSecondCamera(deviceId);
        attachSubStream(stream, 'iriun', true);
        setSourceNote(null);
      } catch (err) {
        setSourceNote(`Iriun camera error: ${errorMessage(err, 'unable to open.')}`);
      }
    },
    [attachSubStream],
  );

  /**
   * Captures the VDO.Ninja browser tab into the secondary preview. The
   * captured stream is cached under its own kind; when the student stops
   * sharing the tab, the source clears itself and says so in plain words.
   */
  const handleCaptureVdoTab = useCallback(async () => {
    try {
      const stream = await openDisplayTabCapture(() => {
        attachSubStream(null, 'vdo', true);
        setVdoCaptured(false);
        setSourceNote(
          'Tab sharing stopped, so the VDO.Ninja picture is off. Capture the tab again to bring it back.',
        );
      });
      attachSubStream(stream, 'vdo', true);
      setVdoCaptured(true);
      setSourceNote(null);
    } catch (err) {
      setVdoCaptured(false);
      setSourceNote(
        `Tab capture did not start: ${errorMessage(err, 'unable to capture the tab.')}`,
      );
    }
  }, [attachSubStream]);

  /**
   * Re-enumerates devices (the Iriun "Check again" button); no reload.
   * When the Iriun source is on and still nothing is found, say so —
   * a re-check that changes nothing on screen reads as a dead end.
   */
  const handleRecheckDevices = useCallback(() => {
    void refreshDevices()
      .then((lists) => {
        if (
          sourceKindRef.current === 'iriun' &&
          findIriunCamera(lists.cameras) < 0
        ) {
          setSourceNote(
            'Checked again just now — still no Iriun phone camera found. Check that Iriun is open on both the phone and this computer, and that the phone is plugged in by USB cable or on the same Wi-Fi network. If it still does not appear, turn on the WebRTC toggle at the top of this panel instead.',
          );
        }
      })
      .catch(() => {});
  }, [refreshDevices]);

  const handleSecondDeviceChange = useCallback(
    (deviceId: string) => {
      setSecondDeviceId(deviceId);
      if (sourceKindRef.current === 'local') {
        void openLocalSecondCamera(deviceId);
      }
    },
    [openLocalSecondCamera],
  );

  /**
   * Secondary-source toggles: at most one source is shown at a time.
   * Toggling a source OFF only hides it — its connection/stream stays alive
   * in the per-source cache (the phone host session is not disposed, the
   * local camera stream is not stopped) — and toggling it back ON
   * re-attaches its cached stream to the preview immediately.
   */
  const handleToggleSource = useCallback(
    (kind: SourceKindUi, on: boolean) => {
      setSourceNote(null);
      if (!on) {
        if (sourceKindRef.current === kind) {
          sourceKindRef.current = 'none';
          setSourceKind('none');
          showSubStream(null);
        }
        return;
      }
      sourceKindRef.current = kind;
      setSourceKind(kind);
      const cached = subStreamsRef.current?.get(kind) ?? null;
      if (cached) {
        showSubStream(cached);
      } else {
        showSubStream(null);
      }
      if (kind === 'phone') {
        setPhoneModalOpen(true);
      } else if (kind === 'iriun' && !cached) {
        const idx = findIriunCamera(cameras);
        if (idx >= 0) {
          void openIriunCamera(cameras[idx].deviceId);
        }
        // When no Iriun camera is present yet, the panel shows the
        // 3-step instruction; the device-appear effect below opens it
        // automatically as soon as it shows up.
      } else if (kind === 'local' && !cached) {
        const target =
          secondDeviceId && secondDeviceId !== mainDeviceIdRef.current
            ? secondDeviceId
            : cameras.find((c) => c.deviceId !== mainDeviceIdRef.current)?.deviceId || '';
        if (target) {
          setSecondDeviceId(target);
          void openLocalSecondCamera(target);
        }
      }
    },
    [cameras, openIriunCamera, openLocalSecondCamera, secondDeviceId, showSubStream],
  );

  // The Iriun phone camera appearing while the Iriun source is on (the
  // student plugged in the USB cable, or pressed "Check again") opens it
  // automatically — no page reload, no extra click.
  const iriunCameraIndex = findIriunCamera(cameras);
  const iriunCamera = iriunCameraIndex >= 0 ? cameras[iriunCameraIndex] : null;
  useEffect(() => {
    if (sourceKind !== 'iriun' || !iriunCamera) return;
    if (subStreamsRef.current?.has('iriun')) return;
    void openIriunCamera(iriunCamera.deviceId);
  }, [sourceKind, iriunCamera, openIriunCamera]);

  // ----- Phone host handlers -----
  const handleStartPeerJs = useCallback(() => {
    if (peerStartedRef.current) return;
    peerStartedRef.current = true;
    const host = getHost();
    setPhoneStatus('Connecting');
    host
      .startPeerJs()
      .then((peerId) => {
        // The QR code encodes the full connect URL, peer id included, so
        // scanning it opens the phone page and auto-connects.
        setPeerUrl(buildPhoneConnectUrl(window.location.href, peerId));
        setPhoneStatus('Waiting for phone');
      })
      .catch(() => {
        peerStartedRef.current = false;
        setPhoneStatus('PeerJS unavailable');
      });
  }, [getHost]);

  // ----- Clicker handlers -----
  const handleMicChange = useCallback(
    async (deviceId: string) => {
      setMicDeviceId(deviceId);
      // From a cold state, choosing a microphone is what starts the
      // audio engine, so the Recording audio waveform goes live at
      // once; on a running engine the choice is a live device switch.
      await applyMicSelection(deviceId, {
        isAudioReady: () => audioReadyRef.current,
        setMicDevice: (id) => getAudio().setMicDevice(id),
        ensureAudio,
        onSwitchSuccess: () => setAudioError(null),
        onSwitchError: (err) => {
          setAudioError(
            `Microphone error: ${errorMessage(err, 'unable to switch microphone.')}`,
          );
        },
      });
    },
    [getAudio, ensureAudio],
  );

  const handleTriggerModeChange = useCallback((nextMode: TriggerMode) => {
    setTriggerMode(nextMode);
    fsmRef.current?.setConfig({ mode: nextMode });
  }, []);

  const handleCooldownChange = useCallback((ms: number) => {
    setCooldownMs(ms);
    fsmRef.current?.setConfig({ cooldownMs: ms });
  }, []);

  const handleChimeChange = useCallback((enabled: boolean) => {
    setChimeEnabled(enabled);
    chimeRef.current = enabled;
  }, []);

  const handlePhoneMixChange = useCallback(
    (enabled: boolean) => {
      setPhoneMixEnabled(enabled);
      getAudio().setPhoneAudioMixEnabled(enabled);
    },
    [getAudio],
  );

  // The one active-time clock for the whole studio: the RecorderEngine
  // excludes paused intervals, so the REC timer, HUD, markers and phone
  // status can never drift apart.
  const activeElapsedNow = useCallback((): number => {
    const fromEngine = recorderRef.current?.getActiveElapsedMs();
    if (typeof fromEngine === 'number' && fromEngine > 0) return fromEngine;
    if (recordingRef.current && recStartedAtRef.current > 0) {
      return Math.max(0, Date.now() - recStartedAtRef.current);
    }
    return fromEngine ?? 0;
  }, []);

  const addMarker = useCallback((source: 'auto' | 'manual', peak?: number, crest?: number) => {
    if (!recordingRef.current || modeRef.current !== 'continuous') return;
    // Markers taken while paused would land at wrong timestamps (the file
    // contains no media for the paused interval), so they are ignored.
    if (recPausedRef.current) return;
    const timeSec = Math.max(0, activeElapsedNow() / 1000);
    markersRef.current = [
      ...markersRef.current,
      {
        id: `marker-${markersRef.current.length + 1}-${Date.now()}`,
        timeSec,
        source,
        ...(peak !== undefined ? { peak } : {}),
        ...(crest !== undefined ? { crestFactor: crest } : {}),
      },
    ];
    setMarkerCount(markersRef.current.length);
  }, [activeElapsedNow]);

  // ----- Recording -----
  const buildRecordingStream = useCallback((): MediaStream => {
    const compositor = compositorRef.current;
    if (!compositor) throw new Error('Compositor is not ready yet.');
    const canvasStream = compositor.getStream();
    const tracks: MediaStreamTrack[] = [...canvasStream.getVideoTracks()];
    const audioTrack = audioReadyRef.current
      ? audioRef.current?.getRecordingAudioTrack()
      : null;
    if (audioTrack) tracks.push(audioTrack);
    return new MediaStream(tracks);
  }, []);

  const startRecording = useCallback(async () => {
    if (recordingRef.current) return;
    setRecordError(null);
    try {
      const mime = negotiateRecorderMime();
      clipCounterRef.current += 1;
      const filename = formatClipFilename(clipCounterRef.current, mime.extension);
      // Audio before stream: if the engine was never started (the mic
      // was never armed or chosen), initialise it now with the
      // selected microphone. When the microphone cannot be opened,
      // refuse to record rather than silently producing a video-only
      // clip; ensureAudio has already put the reason in audioError.
      const stream = await buildStreamAfterAudioInit({
        ensureAudio,
        micDeviceId,
        buildStream: buildRecordingStream,
      });
      if (!stream) {
        clipCounterRef.current = Math.max(0, clipCounterRef.current - 1);
        setRecordError(
          'Recording not started: the microphone could not be opened. See the microphone error in the Audio Clicker panel.',
        );
        return;
      }
      if (modeRef.current === 'continuous') {
        markersRef.current = [];
        setMarkerCount(0);
      }
      await recorderRef.current?.startRecording(stream, filename, sinkRef.current!, {
        resolution: resolutionRef.current,
        mime,
      });
      recStartedAtRef.current = Date.now();
      recordingRef.current = true;
      recPausedRef.current = false;
      setRecPaused(false);
      setRecording(true);
      setElapsedMs(0);
      await wakeLockRef.current?.acquire();
      if (chimeRef.current && audioReadyRef.current) {
        audioRef.current?.playChime('start');
      }
    } catch (err) {
      clipCounterRef.current = Math.max(0, clipCounterRef.current - 1);
      setRecordError(`Recording failed to start: ${errorMessage(err, 'unknown error')}`);
    }
  }, [buildRecordingStream, ensureAudio, micDeviceId]);

  const stopRecording = useCallback(async () => {
    if (!recordingRef.current) return;
    const recorder = recorderRef.current;
    if (!recorder) return;
    const clipNumber = clipCounterRef.current;
    const wasContinuous = modeRef.current === 'continuous';
    const sessionMarkers = [...markersRef.current];
    try {
      const result = await recorder.stopRecording();
      recordingRef.current = false;
      recPausedRef.current = false;
      setRecPaused(false);
      setRecording(false);
      const durationMs =
        result.durationMs > 0 ? result.durationMs : activeElapsedNow();
      const filename = formatClipFilename(
        clipNumber,
        result.mimeType.includes('mp4') ? 'mp4' : 'webm',
      );
      const tier = sinkRef.current?.getActiveTier() ?? 'blob';
      const record: SavedClipRecord = {
        id: `clip-${clipNumber}-${Date.now()}`,
        filename,
        mimeType: result.mimeType,
        sizeBytes: result.sizeBytes,
        durationMs,
        tier,
        createdAt: Date.now(),
        ...(result.downloadUrl ? { downloadUrl: result.downloadUrl } : {}),
        ...(result.opfsPath ? { opfsPath: result.opfsPath } : {}),
        ...(wasContinuous ? { markerCount: sessionMarkers.length } : {}),
      };
      setClips((prev) => [...prev, record]);

      if (wasContinuous) {
        const session = buildClickCutProjectJson({
          filename,
          fileSize: result.sizeBytes,
          durationSec: durationMs / 1000,
          markers: sessionMarkers,
          hpfCutoffHz: cutoffHz,
          sensitivity,
        });
        const jsonText = JSON.stringify(session, null, 2);
        const jsonFilename = formatClickCutFilename(filename);
        if (clickCutUrlRef.current) URL.revokeObjectURL(clickCutUrlRef.current);
        const url = URL.createObjectURL(new Blob([jsonText], { type: 'application/json' }));
        clickCutUrlRef.current = url;
        setClickCutExport({ url, filename: jsonFilename });
        void sinkRef.current
          ?.writeSmallTextFile(jsonFilename, jsonText, 'application/json')
          .catch(() => {});
      }

      if (chimeRef.current && audioReadyRef.current) {
        audioRef.current?.playChime('stop');
      }
      if (!armedRef.current) {
        await wakeLockRef.current?.release();
      }
    } catch (err) {
      recordingRef.current = false;
      recPausedRef.current = false;
      setRecPaused(false);
      setRecording(false);
      setRecordError(`Recording failed to stop cleanly: ${errorMessage(err, 'unknown error')}`);
    }
  }, [activeElapsedNow, cutoffHz, sensitivity]);

  const startRecordingRef = useRef(startRecording);
  startRecordingRef.current = startRecording;
  const stopRecordingRef = useRef(stopRecording);
  stopRecordingRef.current = stopRecording;

  // ----- Pause / resume -----
  const handlePauseToggle = useCallback(() => {
    const recorder = recorderRef.current;
    if (!recorder || !recordingRef.current) return;
    if (recPausedRef.current) {
      if (recorder.resumeRecording()) {
        recPausedRef.current = false;
        setRecPaused(false);
      }
    } else if (recorder.pauseRecording()) {
      recPausedRef.current = true;
      setRecPaused(true);
      setElapsedMs(recorder.getActiveElapsedMs());
    }
  }, []);
  const handlePauseToggleRef = useRef(handlePauseToggle);
  handlePauseToggleRef.current = handlePauseToggle;

  // Space bar toggles pause/resume while recording. Guards: never hijack
  // Space from form fields (typing a space) or from a focused button
  // (Space would click it, causing a double action); never start/stop.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat) return;
      if (event.code !== 'Space' && event.key !== ' ') return;
      const target = event.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          target.isContentEditable
        ) {
          return;
        }
        if (tag === 'BUTTON' || target.closest?.('button')) return;
      }
      if (!recordingRef.current) return;
      event.preventDefault();
      handlePauseToggleRef.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleArmedChange = useCallback(
    async (next: boolean) => {
      setArmed(next);
      armedRef.current = next;
      fsmRef.current?.setConfig({ armed: next });
      if (next) {
        await ensureAudio(micDeviceId || undefined);
        await wakeLockRef.current?.acquire();
      } else if (!recordingRef.current) {
        await wakeLockRef.current?.release();
      }
    },
    [ensureAudio, micDeviceId],
  );

  // ----- Clicker wiring: telemetry + trigger FSM -----
  useEffect(() => {
    const audio = getAudio();
    const offTelemetry = audio.onTelemetry((t) => setTelemetry(t));
    const offClick = audio.onClick((detection) => {
      const fsm = fsmRef.current;
      if (!fsm) return;
      const result = fsm.onClick(Date.now());
      if (!result.triggered) {
        if (result.reason === 'awaiting-second') {
          setFsmNote('First click heard — waiting for the second click.');
        } else if (result.reason === 'cooldown') {
          setFsmNote('Click ignored (cooldown).');
        }
        return;
      }
      // While paused the recorder is mid-clip: a clicker trigger must not
      // stop/start a clip or drop a marker, so it is ignored entirely.
      if (recPausedRef.current) {
        setFsmNote('Click ignored while recording is paused.');
        return;
      }
      setFsmNote('Clicker trigger fired.');
      if (modeRef.current === 'continuous') {
        if (recordingRef.current) {
          addMarker('auto', detection.peak, detection.crestFactor);
          if (chimeRef.current) audio.playChime('marker');
        }
      } else if (recordingRef.current) {
        void stopRecordingRef.current();
      } else {
        void startRecordingRef.current();
      }
    });
    return () => {
      offTelemetry();
      offClick();
    };
  }, [addMarker, getAudio]);

  // ----- Recording elapsed timer -----
  useEffect(() => {
    if (!recording) return;
    const interval = window.setInterval(() => {
      setElapsedMs(activeElapsedNow());
    }, 200);
    return () => window.clearInterval(interval);
  }, [recording, activeElapsedNow]);

  // ----- Phone status sync (on change + 1 Hz heartbeat while recording) -----
  useEffect(() => {
    const send = () => {
      const host = hostRef.current;
      if (!host) return;
      const packet: PhoneStatusPacket = {
        type: 'status',
        recording: recordingRef.current,
        armed: armedRef.current,
        mode: modeRef.current,
        elapsedMs: recordingRef.current ? activeElapsedNow() : 0,
        clipNumber: Math.max(1, clipCounterRef.current),
        markerCount: markersRef.current.length,
        timestamp: Date.now(),
      };
      host.sendStatus(packet);
    };
    send();
    if (!recording) return;
    const interval = window.setInterval(send, 1000);
    return () => window.clearInterval(interval);
  }, [recording, armed, mode, markerCount, clips, activeElapsedNow]);

  // ----- Storage -----
  // Restore the recordings folder chosen in a previous session (persisted in
  // IndexedDB). Permission is re-checked: 'granted' reactivates the folder at
  // once; 'prompt' shows the folder name and waits for a Reconnect click.
  useEffect(() => {
    let cancelled = false;
    const restore = async () => {
      const sink = sinkRef.current;
      if (!sink) return;
      try {
        const handle = await loadDirectoryHandle();
        if (!handle || cancelled) return;
        const state = await sink.adoptStoredDirectory(handle);
        if (cancelled) return;
        if (state === 'granted') {
          setStorageTier(sink.getActiveTier());
          setDirectoryName(sink.getDirectoryName());
          setFolderPermissionPending(false);
        } else {
          setDirectoryName(handle.name);
          setFolderPermissionPending(true);
        }
      } catch {
        // IndexedDB unavailable or handle stale: stay on fallback tiers.
      }
    };
    void restore();
    return () => {
      cancelled = true;
    };
  }, []);

  const handlePickFolder = useCallback(async () => {
    const sink = sinkRef.current;
    if (!sink) return;
    // A restored folder awaiting permission is re-granted from this click
    // (requestPermission requires a user gesture) instead of re-picking.
    if (sink.getPendingDirectoryName()) {
      const granted = await sink.requestPendingDirectoryPermission();
      if (granted) {
        setStorageTier(sink.getActiveTier());
        setDirectoryName(sink.getDirectoryName());
        setFolderPermissionPending(false);
        setFolderError(null);
        setFolderBlocked(false);
        return;
      }
      // Permission denied: fall through to picking a (different) folder.
    }
    try {
      await sink.pickDirectory();
      setFolderError(null);
      setFolderBlocked(false);
    } catch (err) {
      // AbortError (user cancelled) is handled inside the sink and never
      // reaches here. Anything else — notably Chrome's SecurityError for
      // blocklisted folders such as Downloads itself — gets a specific hint.
      // Chrome rejects the pick before returning any handle, so the page
      // cannot create a subfolder inside a blocked folder itself; the user
      // creates it with the picker's own New folder button instead.
      const name = (err as { name?: unknown } | null)?.name;
      if (name !== 'AbortError') {
        setFolderBlocked(true);
        setFolderError(
          "Chrome blocks some folders (such as Downloads itself), so no folder was selected. In the folder picker, open that folder, use the picker's New folder button to create a subfolder (e.g. ClickRec), then select the subfolder.",
        );
      }
    }
    setStorageTier(sink.getActiveTier());
    setDirectoryName(sink.getDirectoryName());
    setFolderPermissionPending(false);
    const handle = sink.getDirectoryHandle();
    if (handle) {
      void saveDirectoryHandle(handle).catch(() => {});
    }
  }, []);

  // ----- Calibration -----
  const handleCalibrationCapture = useCallback(async (): Promise<CalibrationResult> => {
    const ok = await ensureAudio(micDeviceId || undefined);
    if (!ok) throw new Error('Microphone is not available for calibration.');
    const capture = await getAudio().captureCalibrationPcm(3000);
    return calibrateFromPcm(capture.pcm, capture.sampleRate);
  }, [ensureAudio, getAudio, micDeviceId]);

  const handleCalibrationApply = useCallback(
    (result: CalibrationResult) => {
      setCutoffHz(result.recommendedCutoffHz);
      setSensitivity(result.recommendedSensitivity);
      getAudio().updateDetectorConfig({
        cutoffHz: result.recommendedCutoffHz,
        sensitivity: result.recommendedSensitivity,
        baselineRms: result.baselineRms,
      });
    },
    [getAudio],
  );

  const duplicateWarning =
    sourceKind === 'local' &&
    secondDeviceId !== '' &&
    mainDeviceId !== '' &&
    secondDeviceId === mainDeviceId;

  const canvasRefCallback = useCallback((el: HTMLCanvasElement | null) => {
    canvasElRef.current = el;
    if (el && compositorRef.current) {
      compositorRef.current.attachCanvas(el);
      compositorRef.current.setLayout(layoutRef.current);
      compositorRef.current.setResolution(resolutionRef.current);
    }
  }, []);

  const hiddenVideoStyle = {
    width: 2,
    height: 2,
    opacity: 0,
    position: 'absolute',
    pointerEvents: 'none',
  } as const;

  return (
    <main
      data-testid="studio-root"
      className="mx-auto flex min-h-dvh w-full max-w-6xl flex-col gap-5 p-4 sm:p-6"
    >
      <PreviewStage
        canvasRef={canvasRefCallback}
        layout={layout}
        onPresetChange={handlePresetChange}
        onFreeformToggle={handleFreeformToggle}
        onRectChange={handleRectChange}
        onRectCommit={handleRectCommit}
      />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="flex flex-col gap-6 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-4">
          <SourcePanel
            cameras={cameras}
            mainDeviceId={mainDeviceId}
            onMainDeviceChange={(id) => void handleMainDeviceChange(id)}
            secondDeviceId={secondDeviceId}
            onSecondDeviceChange={handleSecondDeviceChange}
            activeSource={sourceKind === 'none' ? null : sourceKind}
            onToggleSource={handleToggleSource}
            onOpenPhonePanel={() => setPhoneModalOpen(true)}
            phoneStatus={phoneStatus}
            cameraError={cameraError}
            sourceNote={sourceNote}
            duplicateWarning={duplicateWarning}
            vdoCaptured={vdoCaptured}
            onCaptureVdoTab={() => void handleCaptureVdoTab()}
            iriunCamera={iriunCamera}
            onRecheckDevices={handleRecheckDevices}
          />
          <ClickerPanel
            microphones={microphones}
            micDeviceId={micDeviceId}
            onMicDeviceChange={(id) => void handleMicChange(id)}
            telemetry={telemetry}
            triggerMode={triggerMode}
            onTriggerModeChange={handleTriggerModeChange}
            cooldownMs={cooldownMs}
            onCooldownChange={handleCooldownChange}
            armed={armed}
            onArmedChange={(next) => void handleArmedChange(next)}
            chimeEnabled={chimeEnabled}
            onChimeChange={handleChimeChange}
            phoneMixEnabled={phoneMixEnabled}
            onPhoneMixChange={handlePhoneMixChange}
            onCalibrate={() => setCalibModalOpen(true)}
            audioError={audioError}
            fsmNote={fsmNote}
          />
        </div>

        <div className="flex flex-col gap-6 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-4">
          <AudioWaveform getAnalyser={() => audioRef.current?.getRecordingAnalyser() ?? null} />
          <RecordingPanel
            mode={mode}
            onModeChange={setMode}
            resolution={resolution}
            onResolutionChange={handleResolutionChange}
            recording={recording}
            paused={recPaused}
            pauseSupported={
              typeof MediaRecorder !== 'undefined' &&
              typeof MediaRecorder.prototype.pause === 'function' &&
              typeof MediaRecorder.prototype.resume === 'function'
            }
            onPauseToggle={handlePauseToggle}
            onStart={() => void startRecording()}
            onStop={() => void stopRecording()}
            onAddMarker={() => addMarker('manual')}
            markerCount={markerCount}
            clips={clips}
            clickCutExport={clickCutExport}
            storageTier={storageTier}
            directoryName={directoryName}
            folderPermissionPending={folderPermissionPending}
            folderError={folderError}
            folderBlocked={folderBlocked}
            onPickFolder={() => void handlePickFolder()}
            recordError={recordError}
          />
        </div>
      </div>

      <ClassroomFeedbackHud
        recording={recording}
        paused={recPaused}
        elapsedMs={elapsedMs}
        clipNumber={clipCounterRef.current}
        markerCount={markerCount}
        mode={mode}
      />

      <PhoneConnectModal
        open={phoneModalOpen}
        onClose={() => setPhoneModalOpen(false)}
        peerUrl={peerUrl}
        peerStatus={phoneStatus}
        onStartPeerJs={handleStartPeerJs}
      />

      <CalibrationModal
        open={calibModalOpen}
        onClose={() => setCalibModalOpen(false)}
        onCapture={handleCalibrationCapture}
        onApply={handleCalibrationApply}
      />

      <video ref={mainVideoRef} autoPlay playsInline muted style={hiddenVideoStyle} aria-hidden="true" />
      <video ref={subVideoRef} autoPlay playsInline muted style={hiddenVideoStyle} aria-hidden="true" />
    </main>
  );
}
