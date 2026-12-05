import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  CalibrationResult,
  ClickerTelemetry,
  ContinuousMarker,
  CustomPeerServerConfig,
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
import { TriggerFsm } from './core/triggerFsm';
import { calibrateFromPcm } from './dsp/realtimeClicker';
import { PipCompositor } from './video/compositor';
import { loadPipLayout, savePipLayout } from './layout/pipLayout';
import {
  listMediaDevices,
  openMainCamera,
  openSecondCamera,
  stopStream,
} from './sources/cameraSources';
import { PhoneHostSession } from './webrtc/signaling';
import { buildPhoneConnectUrl, decodeSdpPayload, parsePhoneConnectUrl } from './webrtc/qrCodec';
import {
  codeFromPeerId,
  generatePeerCode,
  isValidPeerCode,
  peerIdForCode,
  sanitizePeerCode,
} from './webrtc/peerCode';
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
  const [recordError, setRecordError] = useState<string | null>(null);

  const [phoneModalOpen, setPhoneModalOpen] = useState(false);
  const [calibModalOpen, setCalibModalOpen] = useState(false);
  const [phoneStatus, setPhoneStatus] = useState('Not connected');
  const [peerUrl, setPeerUrl] = useState<string | null>(null);
  const peerStartedRef = useRef(false);
  const [peerCode, setPeerCode] = useState<string>(() => generatePeerCode());
  const peerCodeRef = useRef(peerCode);
  const [peerCodeError, setPeerCodeError] = useState<string | null>(null);
  const [offerText, setOfferText] = useState('');
  const [generatingOffer, setGeneratingOffer] = useState(false);
  const [answerInput, setAnswerInput] = useState('');
  const [sdpError, setSdpError] = useState<string | null>(null);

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
        }
      });
      host.onConnectionState((state) => {
        setPhoneStatus(state.charAt(0).toUpperCase() + state.slice(1));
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
    [cameras, openLocalSecondCamera, secondDeviceId, showSubStream],
  );

  // ----- Phone host handlers -----
  const handleStartPeerJs = useCallback(
    (customServer?: CustomPeerServerConfig, codeOverride?: string) => {
      if (peerStartedRef.current && !customServer && !codeOverride) return;
      peerStartedRef.current = true;
      const code = codeOverride ?? peerCodeRef.current;
      const host = getHost();
      setPhoneStatus('Connecting');
      setPeerCodeError(null);
      // The copyable address is always the short phone-page URL; the code
      // itself is never part of any URL.
      setPeerUrl(buildPhoneConnectUrl(window.location.href));
      host
        .startPeerJs(customServer, peerIdForCode(code))
        .then((peerId) => {
          const actualCode = codeFromPeerId(peerId);
          if (actualCode) {
            peerCodeRef.current = actualCode;
            setPeerCode(actualCode);
          }
          setPhoneStatus('Waiting for phone');
        })
        .catch((err: unknown) => {
          peerStartedRef.current = false;
          const message = errorMessage(err, '');
          if (/unavailable-id/i.test(message)) {
            setPeerCodeError(
              `The phone code "${code}" is already in use by another ClickRec session. Choose a different code and use it instead.`,
            );
            setPhoneStatus('Phone code already in use');
          } else {
            setPhoneStatus('PeerJS unavailable — use Manual SDP');
          }
        });
    },
    [getHost],
  );

  const handleUseCustomCode = useCallback(
    (rawCode: string) => {
      const code = sanitizePeerCode(rawCode);
      if (!isValidPeerCode(code)) {
        setPeerCodeError(
          'That phone code is not valid. A phone code is exactly 6 digits.',
        );
        return;
      }
      peerCodeRef.current = code;
      setPeerCode(code);
      setPeerCodeError(null);
      peerStartedRef.current = false;
      handleStartPeerJs(undefined, code);
    },
    [handleStartPeerJs],
  );

  const handleRegenerateCode = useCallback(() => {
    const code = generatePeerCode();
    peerCodeRef.current = code;
    setPeerCode(code);
    setPeerCodeError(null);
    peerStartedRef.current = false;
    handleStartPeerJs(undefined, code);
  }, [handleStartPeerJs]);

  const handleGenerateOffer = useCallback(async () => {
    setGeneratingOffer(true);
    setSdpError(null);
    try {
      const offer = await getHost().createManualOffer();
      setOfferText(offer);
    } catch (err) {
      setSdpError(`Could not generate an offer: ${errorMessage(err, 'unknown error')}`);
    } finally {
      setGeneratingOffer(false);
    }
  }, [getHost]);

  const handleApplyAnswer = useCallback(async () => {
    setSdpError(null);
    const input = answerInput.trim();
    try {
      const payload = await decodeSdpPayload(input);
      if (payload.type !== 'answer') {
        setSdpError('Invalid SDP payload: expected an answer (CR1:/CR0:) from the phone.');
        return;
      }
      await getHost().acceptManualAnswer(input);
      setPhoneStatus('Connected');
    } catch (err) {
      setSdpError(
        `Invalid SDP payload: ${errorMessage(err, 'could not decode or apply the answer.')}`,
      );
    }
  }, [answerInput, getHost]);

  // ----- Clicker handlers -----
  const handleMicChange = useCallback(
    async (deviceId: string) => {
      setMicDeviceId(deviceId);
      if (audioReadyRef.current && deviceId) {
        try {
          await getAudio().setMicDevice(deviceId);
          setAudioError(null);
        } catch (err) {
          setAudioError(
            `Microphone error: ${errorMessage(err, 'unable to switch microphone.')}`,
          );
        }
      }
    },
    [getAudio],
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

  const addMarker = useCallback((source: 'auto' | 'manual', peak?: number, crest?: number) => {
    if (!recordingRef.current || modeRef.current !== 'continuous') return;
    const timeSec = Math.max(0, (Date.now() - recStartedAtRef.current) / 1000);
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
  }, []);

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
      const stream = buildRecordingStream();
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
  }, [buildRecordingStream]);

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
      setRecording(false);
      const durationMs =
        result.durationMs > 0 ? result.durationMs : Date.now() - recStartedAtRef.current;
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
      setRecording(false);
      setRecordError(`Recording failed to stop cleanly: ${errorMessage(err, 'unknown error')}`);
    }
  }, [cutoffHz, sensitivity]);

  const startRecordingRef = useRef(startRecording);
  startRecordingRef.current = startRecording;
  const stopRecordingRef = useRef(stopRecording);
  stopRecordingRef.current = stopRecording;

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
      setElapsedMs(Date.now() - recStartedAtRef.current);
    }, 200);
    return () => window.clearInterval(interval);
  }, [recording]);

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
        elapsedMs: recordingRef.current ? Date.now() - recStartedAtRef.current : 0,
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
  }, [recording, armed, mode, markerCount, clips]);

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
        return;
      }
      // Permission denied: fall through to picking a (different) folder.
    }
    try {
      await sink.pickDirectory();
      setFolderError(null);
    } catch (err) {
      // AbortError (user cancelled) is handled inside the sink and never
      // reaches here. Anything else — notably Chrome's SecurityError for
      // blocklisted folders such as Downloads itself — gets a specific hint.
      const name = (err as { name?: unknown } | null)?.name;
      if (name !== 'AbortError') {
        setFolderError(
          'Chrome blocks some folders (such as Downloads itself). Choose or create a subfolder instead, e.g. Downloads/ClickRec.',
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
            peerCode={peerCode}
            phoneStatus={phoneStatus}
            cameraError={cameraError}
            sourceNote={sourceNote}
            duplicateWarning={duplicateWarning}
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
            onPickFolder={() => void handlePickFolder()}
            recordError={recordError}
          />
        </div>
      </div>

      <ClassroomFeedbackHud
        recording={recording}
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
        peerCode={peerCode}
        peerCodeError={peerCodeError}
        onUseCustomCode={handleUseCustomCode}
        onRegenerateCode={handleRegenerateCode}
        onStartPeerJs={handleStartPeerJs}
        offerText={offerText}
        onGenerateOffer={() => void handleGenerateOffer()}
        answerInput={answerInput}
        onAnswerInputChange={setAnswerInput}
        onApplyAnswer={() => void handleApplyAnswer()}
        sdpError={sdpError}
        generatingOffer={generatingOffer}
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
