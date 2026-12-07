import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AudioEngine } from './audioEngine';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T = void>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(turns = 8): Promise<void> {
  for (let i = 0; i < turns; i++) {
    await Promise.resolve();
  }
}

class FakeMediaStreamTrack {
  readonly kind: 'audio' | 'video';
  readonly id: string;
  private readonly deviceId: string;
  stopped = false;
  stopCalls = 0;

  constructor(kind: 'audio' | 'video', id: string, deviceId = '') {
    this.kind = kind;
    this.id = id;
    this.deviceId = deviceId;
  }

  stop(): void {
    this.stopped = true;
    this.stopCalls++;
  }

  getSettings(): MediaTrackSettings {
    return this.deviceId ? { deviceId: this.deviceId } : {};
  }
}

class FakeMediaStream {
  readonly id: string;
  private readonly tracks: FakeMediaStreamTrack[];

  constructor(tracks: FakeMediaStreamTrack[], id = 'stream') {
    this.tracks = tracks;
    this.id = id;
  }

  getTracks(): FakeMediaStreamTrack[] {
    return [...this.tracks];
  }

  getAudioTracks(): FakeMediaStreamTrack[] {
    return this.tracks.filter((t) => t.kind === 'audio');
  }

  getVideoTracks(): FakeMediaStreamTrack[] {
    return this.tracks.filter((t) => t.kind === 'video');
  }
}

class FakeAudioParam {
  value: number;
  readonly events: Array<{
    method: 'setValueAtTime' | 'linearRampToValueAtTime' | 'exponentialRampToValueAtTime';
    value: number;
    time: number;
  }> = [];

  constructor(initialValue = 0) {
    this.value = initialValue;
  }

  setValueAtTime(value: number, time: number): this {
    this.value = value;
    this.events.push({ method: 'setValueAtTime', value, time });
    return this;
  }

  linearRampToValueAtTime(value: number, time: number): this {
    this.value = value;
    this.events.push({ method: 'linearRampToValueAtTime', value, time });
    return this;
  }

  exponentialRampToValueAtTime(value: number, time: number): this {
    this.value = value;
    this.events.push({ method: 'exponentialRampToValueAtTime', value, time });
    return this;
  }
}

class FakeAudioNode {
  readonly label: string;
  readonly connections = new Set<FakeAudioNode>();
  readonly connectionHistory: FakeAudioNode[] = [];
  disconnectCalls = 0;

  constructor(label: string) {
    this.label = label;
  }

  connect(destination: FakeAudioNode): FakeAudioNode {
    this.connections.add(destination);
    this.connectionHistory.push(destination);
    return destination;
  }

  disconnect(destination?: FakeAudioNode): void {
    this.disconnectCalls++;
    if (destination) {
      this.connections.delete(destination);
    } else {
      this.connections.clear();
    }
  }
}

class FakeGainNode extends FakeAudioNode {
  readonly gain = new FakeAudioParam(1);

  constructor(label = 'gain') {
    super(label);
  }
}

class FakeAnalyserNode extends FakeAudioNode {
  fftSize = 2048;

  constructor(label = 'analyser') {
    super(label);
  }

  getByteTimeDomainData(array: Uint8Array): void {
    array.fill(128);
  }
}

class FakeOscillatorNode extends FakeAudioNode {
  type: OscillatorType = 'sine';
  readonly frequency = new FakeAudioParam(440);
  onended: (() => void) | null = null;
  startedAt: number | null = null;
  stoppedAt: number | null = null;

  constructor() {
    super('oscillator');
  }

  start(when = 0): void {
    this.startedAt = when;
  }

  stop(when = 0): void {
    this.stoppedAt = when;
  }

  triggerEnded(): void {
    this.onended?.();
  }
}

class FakeMediaStreamSourceNode extends FakeAudioNode {
  readonly mediaStream: FakeMediaStream;

  constructor(stream: FakeMediaStream) {
    super(`mediaStreamSource(${stream.id})`);
    this.mediaStream = stream;
  }
}

class FakeMediaStreamDestinationNode extends FakeAudioNode {
  readonly stream: FakeMediaStream;

  constructor(id: string) {
    super(`recDest(${id})`);
    this.stream = new FakeMediaStream(
      [new FakeMediaStreamTrack('audio', `rec-track-${id}`)],
      `rec-stream-${id}`,
    );
  }
}

interface AudioTestHarness {
  contexts: FakeAudioContext[];
  getUserMediaCalls: MediaStreamConstraints[];
  onAddModule: (ctx: FakeAudioContext, url: string) => Promise<void>;
  onGetUserMedia: (constraints: MediaStreamConstraints) => Promise<FakeMediaStream>;
  nextContextInitialState: AudioContextState;
  resumeRejection: Error | null;
  closeRejection: Error | null;
  onResume?: (ctx: FakeAudioContext) => Promise<void>;
  onCreateMediaStreamSource?: (
    ctx: FakeAudioContext,
    stream: FakeMediaStream,
  ) => FakeMediaStreamSourceNode;
}

let activeHarness: AudioTestHarness;

class FakeAudioContext {
  readonly id: number;
  state: AudioContextState;
  currentTime = 1.25;
  sampleRate = 48000;
  readonly destination = new FakeAudioNode('destination');
  readonly gainNodes: FakeGainNode[] = [];
  readonly oscillators: FakeOscillatorNode[] = [];
  readonly sources: FakeMediaStreamSourceNode[] = [];
  readonly destinations: FakeMediaStreamDestinationNode[] = [];
  readonly analysers: FakeAnalyserNode[] = [];
  resumeCalls = 0;
  closeCalls = 0;
  readonly audioWorklet: {
    addModule: (url: string) => Promise<void>;
  };

  constructor() {
    this.id = activeHarness.contexts.length + 1;
    this.state = activeHarness.nextContextInitialState;
    activeHarness.contexts.push(this);
    this.audioWorklet = {
      addModule: (url: string) => activeHarness.onAddModule(this, url),
    };
  }

  async resume(): Promise<void> {
    this.resumeCalls++;
    if (activeHarness.onResume) {
      return activeHarness.onResume(this);
    }
    if (activeHarness.resumeRejection) {
      throw activeHarness.resumeRejection;
    }
    if (this.state === 'suspended') {
      this.state = 'running';
    }
  }

  async close(): Promise<void> {
    this.closeCalls++;
    if (activeHarness.closeRejection) {
      this.state = 'closed';
      throw activeHarness.closeRejection;
    }
    this.state = 'closed';
  }

  createGain(): FakeGainNode {
    const node = new FakeGainNode(`gain#${this.gainNodes.length + 1}`);
    this.gainNodes.push(node);
    return node;
  }

  createAnalyser(): FakeAnalyserNode {
    const node = new FakeAnalyserNode();
    this.analysers.push(node);
    return node;
  }

  createOscillator(): FakeOscillatorNode {
    const osc = new FakeOscillatorNode();
    this.oscillators.push(osc);
    return osc;
  }

  createMediaStreamDestination(): FakeMediaStreamDestinationNode {
    const dest = new FakeMediaStreamDestinationNode(
      `ctx${this.id}-dest${this.destinations.length + 1}`,
    );
    this.destinations.push(dest);
    return dest;
  }

  createMediaStreamSource(stream: FakeMediaStream): FakeMediaStreamSourceNode {
    if (activeHarness.onCreateMediaStreamSource) {
      return activeHarness.onCreateMediaStreamSource(this, stream);
    }
    if (stream.getAudioTracks().length === 0) {
      throw new Error('InvalidStateError: MediaStream has no audio track');
    }
    const source = new FakeMediaStreamSourceNode(stream);
    this.sources.push(source);
    return source;
  }
}

function makeMicStream(deviceId: string, label = deviceId || 'default-mic'): FakeMediaStream {
  return new FakeMediaStream(
    [new FakeMediaStreamTrack('audio', `mic-track-${label}`, deviceId)],
    `mic-stream-${label}`,
  );
}

function extractRequestedDeviceId(constraints: MediaStreamConstraints): string | undefined {
  const audio = constraints.audio;
  if (!audio || typeof audio === 'boolean') return undefined;
  const dev = audio.deviceId;
  if (typeof dev === 'string') return dev;
  if (dev && typeof dev === 'object' && !Array.isArray(dev)) {
    if (typeof dev.exact === 'string') return dev.exact;
    if (typeof dev.ideal === 'string') return dev.ideal;
  }
  return undefined;
}

describe('AudioEngine', () => {
  beforeEach(() => {
    let micCounter = 0;
    activeHarness = {
      contexts: [],
      getUserMediaCalls: [],
      onAddModule: async () => {},
      onGetUserMedia: async (constraints) => {
        const reqId = extractRequestedDeviceId(constraints);
        micCounter++;
        return makeMicStream(reqId ?? `default-mic-${micCounter}`, `mic-${micCounter}`);
      },
      nextContextInitialState: 'running',
      resumeRejection: null,
      closeRejection: null,
    };

    vi.stubGlobal('AudioContext', FakeAudioContext);
    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: (constraints: MediaStreamConstraints) => {
          activeHarness.getUserMediaCalls.push(constraints);
          return activeHarness.onGetUserMedia(constraints);
        },
      },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  describe('React 19 <StrictMode> init() -> dispose() -> init() lifecycle', () => {
    it('completes fresh initialization when dispose() runs while first init() awaits getUserMedia()', async () => {
      const firstMic = createDeferred<FakeMediaStream>();
      let gumCount = 0;
      activeHarness.onGetUserMedia = () => {
        gumCount++;
        return gumCount === 1 ? firstMic.promise : Promise.resolve(makeMicStream('mic-2', 'mic-2'));
      };
      const engine = new AudioEngine();
      const init1 = engine.init('mic-1');
      await flushMicrotasks();
      expect(activeHarness.contexts).toHaveLength(1);
      await engine.dispose();
      const init2 = engine.init('mic-2');
      await flushMicrotasks();
      firstMic.resolve(makeMicStream('mic-1', 'mic-1'));
      await Promise.all([init1, init2]);
      expect(activeHarness.contexts).toHaveLength(2);
      const [ctx1, ctx2] = activeHarness.contexts;
      expect(ctx1.state).toBe('closed');
      expect(ctx2.state).toBe('running');
      const recTrack = engine.getRecordingAudioTrack();
      expect(recTrack).not.toBeNull();
      expect(recTrack).toBe(ctx2.destinations[0].stream.getAudioTracks()[0]);
      await engine.dispose();
    });

    it('recovers cleanly when dispose() runs while first init() awaits getUserMedia() and stale init() never tears down live graph', async () => {
      const firstMicDeferred = createDeferred<FakeMediaStream>();
      const secondMicStream = makeMicStream('mic-2', 'mic-2');
      let gumCount = 0;

      activeHarness.onGetUserMedia = () => {
        gumCount++;
        if (gumCount === 1) return firstMicDeferred.promise;
        return Promise.resolve(secondMicStream);
      };

      const engine = new AudioEngine();

      // Mount #1 assigns this.ctx and pauses in getUserMedia()
      const init1 = engine.init('mic-1');
      await flushMicrotasks();
      expect(activeHarness.contexts).toHaveLength(1);
      expect(activeHarness.getUserMediaCalls).toHaveLength(1);

      // StrictMode cleanup #1 calls dispose()
      await engine.dispose();
      expect(activeHarness.contexts[0].state).toBe('closed');

      // StrictMode mount #2 starts init() while init1's getUserMedia is still pending
      const init2 = engine.init('mic-2');
      await flushMicrotasks();

      // Mount #1's stale getUserMedia resolves late
      const staleMicStream = makeMicStream('mic-1', 'stale-mic-1');
      firstMicDeferred.resolve(staleMicStream);

      await Promise.all([init1, init2]);

      // Stale stream tracks MUST be stopped immediately
      expect(staleMicStream.getAudioTracks()[0].stopped).toBe(true);

      // Live mount #2 graph MUST remain intact (stale init1 did NOT call teardownGraph() on ctx2)
      expect(activeHarness.contexts).toHaveLength(2);
      const [ctx1, ctx2] = activeHarness.contexts;
      expect(ctx1.state).toBe('closed');
      expect(ctx2.state).toBe('running');
      expect(secondMicStream.getAudioTracks()[0].stopped).toBe(false);
      expect(engine.getRecordingAudioTrack()).toBe(
        ctx2.destinations[0].stream.getAudioTracks()[0],
      );

      await engine.dispose();
      expect(secondMicStream.getAudioTracks()[0].stopped).toBe(true);
    });
  });

  describe('Concurrent init() deduplication and error propagation', () => {
    it('deduplicates concurrent same-epoch init() calls and propagates same-epoch errors to all callers', async () => {
      const gumDeferred = createDeferred<FakeMediaStream>();
      activeHarness.onGetUserMedia = () => gumDeferred.promise;

      const engine = new AudioEngine();
      const p1 = engine.init('mic-a');
      const p2 = engine.init('mic-a');
      await flushMicrotasks();

      // Only one AudioContext and one getUserMedia should be created
      expect(activeHarness.contexts).toHaveLength(1);
      expect(activeHarness.getUserMediaCalls).toHaveLength(1);

      const permError = new Error('Permission denied');
      permError.name = 'NotAllowedError';
      gumDeferred.reject(permError);

      await expect(p1).rejects.toThrow('Permission denied');
      await expect(p2).rejects.toThrow('Permission denied');
      expect(activeHarness.contexts[0].state).toBe('closed');
      expect(engine.getRecordingAudioTrack()).toBeNull();
    });

    it('swallows stale-epoch init() rejection after dispose() so fresh init() succeeds', async () => {
      const staleGum = createDeferred<FakeMediaStream>();
      const freshMic = makeMicStream('fresh-mic', 'fresh-mic');
      let gumCount = 0;

      activeHarness.onGetUserMedia = () => {
        gumCount++;
        return gumCount === 1 ? staleGum.promise : Promise.resolve(freshMic);
      };

      const engine = new AudioEngine();
      const staleInit = engine.init('old-mic');
      await flushMicrotasks();

      await engine.dispose();

      // New epoch init starts while staleInit is still unwinding
      const freshInit = engine.init('fresh-mic');
      await flushMicrotasks();

      // Stale epoch rejects with NotAllowedError
      staleGum.reject(new Error('Old permission prompt dismissed'));

      await expect(staleInit).rejects.toThrow('Old permission prompt dismissed');
      // Fresh init in epoch 1 MUST swallow stale epoch 0's error and succeed!
      await expect(freshInit).resolves.toBeUndefined();

      expect(activeHarness.contexts).toHaveLength(2);
      expect(activeHarness.contexts[0].state).toBe('closed');
      expect(activeHarness.contexts[1].state).toBe('running');
      expect(engine.getRecordingAudioTrack()).not.toBeNull();
      expect(freshMic.getAudioTracks()[0].stopped).toBe(false);

      await engine.dispose();
    });
  });

  describe('Phone audio stream isolation and duplicate phoneSource leak prevention', () => {
    it('never leaks a duplicate phoneSource when setPhoneAudioStream() arrives while init() awaits mic permission', async () => {
      const micDeferred = createDeferred<FakeMediaStream>();
      activeHarness.onGetUserMedia = () => micDeferred.promise;

      const engine = new AudioEngine();
      engine.setPhoneAudioMixEnabled(true);

      const initPromise = engine.init('mic-1');
      await flushMicrotasks();

      // WebRTC phone audio arrives while mic permission dialog is open
      const phoneTrack = new FakeMediaStreamTrack('audio', 'phone-audio-1');
      const phoneStream = new FakeMediaStream([phoneTrack], 'phone-stream-1');
      engine.setPhoneAudioStream(phoneStream as unknown as MediaStream);

      // Now mic permission is granted
      micDeferred.resolve(makeMicStream('mic-1'));
      await initPromise;

      const ctx = activeHarness.contexts[0];
      const phoneRecGain = ctx.gainNodes[1]; // [micRecGain, phoneRecGain]
      const recDest = ctx.destinations[0];

      // Phone stream MUST have created ONLY ONE MediaStreamAudioSourceNode (no +6 dB duplicate)
      const phoneSources = ctx.sources.filter((s) => s.mediaStream === phoneStream);
      expect(phoneSources).toHaveLength(1);
      const phoneSource = phoneSources[0];

      // Phone source connects ONLY to phoneRecGain -> recDest (NEVER destination)
      expect(Array.from(phoneSource.connections)).toEqual([phoneRecGain]);
      expect(phoneSource.connections.has(ctx.destination)).toBe(false);
      expect(phoneRecGain.gain.value).toBe(1);
      expect(Array.from(phoneRecGain.connections)).toEqual([ctx.analysers[0]]);
      expect(Array.from(ctx.analysers[0].connections)).toEqual([recDest]);

      // Clearing phone stream disconnects that single source with zero leaked connections
      engine.setPhoneAudioStream(null);
      expect(phoneSource.connections.size).toBe(0);
      expect(phoneSource.disconnectCalls).toBeGreaterThanOrEqual(1);
      expect(phoneTrack.stopped).toBe(false);

      await engine.dispose();
      // External phone tracks MUST NEVER be stopped by AudioEngine.dispose()
      expect(phoneTrack.stopped).toBe(false);
    });

    it('ignores 0-audio-track phone streams safely and never stops external phone tracks on dispose()', async () => {
      const engine = new AudioEngine();
      await engine.init('mic-1');

      const ctx = activeHarness.contexts[0];
      const videoOnlyPhoneStream = new FakeMediaStream(
        [new FakeMediaStreamTrack('video', 'phone-video-only')],
        'phone-video-only',
      );

      // Must NOT throw InvalidStateError or create a MediaStreamAudioSourceNode
      expect(() =>
        engine.setPhoneAudioStream(videoOnlyPhoneStream as unknown as MediaStream),
      ).not.toThrow();
      expect(
        ctx.sources.filter((s) => s.mediaStream === videoOnlyPhoneStream),
      ).toHaveLength(0);

      // Connect real audio phone stream, toggle mix gain 0 -> 1 -> 0, then dispose
      const phoneTrack = new FakeMediaStreamTrack('audio', 'phone-audio-2');
      const audioPhoneStream = new FakeMediaStream([phoneTrack], 'phone-audio-2');
      engine.setPhoneAudioStream(audioPhoneStream as unknown as MediaStream);

      const phoneRecGain = ctx.gainNodes[1];
      expect(phoneRecGain.gain.value).toBe(0);
      engine.setPhoneAudioMixEnabled(true);
      expect(phoneRecGain.gain.value).toBe(1);
      engine.setPhoneAudioMixEnabled(false);
      expect(phoneRecGain.gain.value).toBe(0);

      // Mic stream owned by engine MUST be stopped on dispose; external phone track MUST NOT
      const micSource = ctx.sources.find((s) => s.mediaStream !== audioPhoneStream);
      expect(micSource).toBeDefined();
      const micTrack = micSource!.mediaStream.getAudioTracks()[0];

      await engine.dispose();
      expect(micTrack.stopped).toBe(true);
      expect(phoneTrack.stopped).toBe(false);
    });
  });

  describe('setMicDevice() concurrency and device fallback', () => {
    it('rejects setMicDevice() when AudioEngine has not been initialized', async () => {
      const engine = new AudioEngine();
      await expect(engine.setMicDevice('mic-x')).rejects.toThrow(
        /must be initialized/i,
      );
    });

    it('serializes setMicDevice() called during an in-flight init() without racing openMicStream()', async () => {
      const initMicDeferred = createDeferred<FakeMediaStream>();
      const micA = makeMicStream('mic-A', 'mic-A');
      const micB = makeMicStream('mic-B', 'mic-B');
      let gumCount = 0;

      activeHarness.onGetUserMedia = () => {
        gumCount++;
        if (gumCount === 1) return initMicDeferred.promise;
        return Promise.resolve(micB);
      };

      const engine = new AudioEngine();
      const initPromise = engine.init('mic-A');
      await flushMicrotasks();

      // setMicDevice('mic-B') arrives while init('mic-A') is still awaiting mic-A
      const switchPromise = engine.setMicDevice('mic-B');
      await flushMicrotasks();

      // Must NOT have started a concurrent second getUserMedia yet
      expect(activeHarness.getUserMediaCalls).toHaveLength(1);

      // Resolve init's mic-A
      initMicDeferred.resolve(micA);
      await Promise.all([initPromise, switchPromise]);

      expect(activeHarness.getUserMediaCalls).toHaveLength(2);
      expect(micA.getAudioTracks()[0].stopped).toBe(true);
      expect(micB.getAudioTracks()[0].stopped).toBe(false);

      const ctx = activeHarness.contexts[0];
      const micRecGain = ctx.gainNodes[0];

      // micB is actively connected to micRecGain, micA disconnected
      const sourceA = ctx.sources.find((s) => s.mediaStream === micA)!;
      const sourceB = ctx.sources.find((s) => s.mediaStream === micB)!;
      expect(sourceA.connections.size).toBe(0);
      expect(Array.from(sourceB.connections)).toEqual([micRecGain]);

      await engine.dispose();
    });

    it('drops stale out-of-order setMicDevice() results and stops stale tracks immediately', async () => {
      const initialMic = makeMicStream('mic-init', 'mic-init');
      const micADeferred = createDeferred<FakeMediaStream>();
      const micBDeferred = createDeferred<FakeMediaStream>();

      activeHarness.onGetUserMedia = (constraints) => {
        const req = extractRequestedDeviceId(constraints);
        if (req === 'mic-A') return micADeferred.promise;
        if (req === 'mic-B') return micBDeferred.promise;
        return Promise.resolve(initialMic);
      };

      const engine = new AudioEngine();
      await engine.init('mic-init');
      const recordingTrackBefore = engine.getRecordingAudioTrack();

      // Fire rapid consecutive switches: mic-A then mic-B
      const switchA = engine.setMicDevice('mic-A');
      const switchB = engine.setMicDevice('mic-B');
      await flushMicrotasks();

      // Newer request (mic-B) resolves FIRST
      const micBStream = makeMicStream('mic-B', 'mic-B');
      micBDeferred.resolve(micBStream);
      await switchB;

      // Older request (mic-A) resolves SECOND — must be discarded and stopped
      const micAStream = makeMicStream('mic-A', 'mic-A');
      micADeferred.resolve(micAStream);
      await switchA;

      expect(initialMic.getAudioTracks()[0].stopped).toBe(true);
      expect(micAStream.getAudioTracks()[0].stopped).toBe(true);
      expect(micBStream.getAudioTracks()[0].stopped).toBe(false);

      // Recording track stays the exact same recDest track across mic swaps
      expect(engine.getRecordingAudioTrack()).toBe(recordingTrackBefore);

      // Active source is mic-B only (mic-A never created a source node)
      const ctx = activeHarness.contexts[0];
      expect(ctx.sources.filter((s) => s.mediaStream === micAStream)).toHaveLength(0);
      const sourceB = ctx.sources.find((s) => s.mediaStream === micBStream)!;
      expect(sourceB.connections.size).toBe(1);

      await engine.dispose();
    });

    it('falls back from exact to ideal on OverconstrainedError and tracks actual getSettings().deviceId', async () => {
      const fallbackStream = makeMicStream('usb-mic-actual', 'usb-mic-actual');
      activeHarness.onGetUserMedia = async (constraints) => {
        const audio = constraints.audio as MediaTrackConstraints;
        const dev = audio.deviceId as ConstrainDOMStringParameters | undefined;
        if (dev && typeof dev === 'object' && 'exact' in dev && dev.exact === 'missing-mic') {
          const err = new Error('Requested device unavailable');
          err.name = 'OverconstrainedError';
          throw err;
        }
        return fallbackStream;
      };

      const engine = new AudioEngine();
      await engine.init('missing-mic');

      expect(activeHarness.getUserMediaCalls).toHaveLength(2);
      const [firstCall, secondCall] = activeHarness.getUserMediaCalls;
      expect(firstCall).toEqual({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          deviceId: { exact: 'missing-mic' },
        },
        video: false,
      });
      expect(secondCall).toEqual({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          deviceId: { ideal: 'missing-mic' },
        },
        video: false,
      });

      // Calling init() with the actual resolved deviceId ('usb-mic-actual') should be a no-op
      // (proving currentMicDeviceId recorded getSettings().deviceId rather than 'missing-mic')
      await engine.init('usb-mic-actual');
      expect(activeHarness.getUserMediaCalls).toHaveLength(2);

      await engine.dispose();
    });
  });

  describe('Strict audio routing invariants, chime isolation, and error resilience', () => {
    it('enforces AEC/NS/AGC disabled, zero speaker mic leak, and chime routed strictly to destination', async () => {
      const engine = new AudioEngine();
      await engine.init();

      // 1) Mic constraints disable browser DSP
      expect(activeHarness.getUserMediaCalls).toHaveLength(1);
      expect(activeHarness.getUserMediaCalls[0]).toEqual({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
        video: false,
      });

      const ctx = activeHarness.contexts[0];
      const [micRecGain, phoneRecGain] = ctx.gainNodes;
      const recDest = ctx.destinations[0];
      const micSource = ctx.sources[0];

      // 2) Strict mic routing: mic -> micRecGain(1) -> recAnalyser -> recDest (never destination)
      expect(Array.from(micSource.connections)).toEqual([micRecGain]);
      expect(micSource.connections.has(ctx.destination)).toBe(false);
      expect(micRecGain.gain.value).toBe(1);
      expect(Array.from(micRecGain.connections)).toEqual([ctx.analysers[0]]);
      expect(phoneRecGain.gain.value).toBe(0);
      expect(Array.from(phoneRecGain.connections)).toEqual([ctx.analysers[0]]);
      expect(Array.from(ctx.analysers[0].connections)).toEqual([recDest]);
      expect(engine.getRecordingAnalyser()).toBe(ctx.analysers[0]);
      expect(engine.getRecordingStream()).not.toBeNull();

      // 3) Chime synth for start/stop/marker routes STRICTLY to ctx.destination (NEVER recDest)
      for (const kind of ['start', 'stop', 'marker'] as const) {
        const prevOscCount = ctx.oscillators.length;
        const prevGainCount = ctx.gainNodes.length;

        engine.playChime(kind);

        expect(ctx.oscillators).toHaveLength(prevOscCount + 1);
        expect(ctx.gainNodes).toHaveLength(prevGainCount + 1);

        const osc = ctx.oscillators[ctx.oscillators.length - 1];
        const chimeGain = ctx.gainNodes[ctx.gainNodes.length - 1];

        expect(osc.type).toBe('sine');
        expect(osc.frequency.events.length).toBeGreaterThanOrEqual(1);
        for (const ev of osc.frequency.events) {
          expect(ev.value).toBeGreaterThanOrEqual(440);
          expect(ev.value).toBeLessThanOrEqual(780);
        }

        // Strict destination-only routing (never recDest)
        expect(Array.from(osc.connections)).toEqual([chimeGain]);
        expect(Array.from(chimeGain.connections)).toEqual([ctx.destination]);
        expect(chimeGain.connections.has(recDest)).toBe(false);
        expect(osc.startedAt).toBe(ctx.currentTime);
        expect(osc.stoppedAt).toBeGreaterThan(ctx.currentTime);

        // Nodes disconnect cleanly on onended
        osc.triggerEnded();
        expect(osc.connections.size).toBe(0);
        expect(chimeGain.connections.size).toBe(0);
      }

      await engine.dispose();
    });

    it('safely swallows rejected ctx.resume() in playChime and rejected ctx.close() in dispose()', async () => {
      activeHarness.nextContextInitialState = 'suspended';
      activeHarness.resumeRejection = new Error('NotAllowedError: Autoplay blocked');
      activeHarness.closeRejection = new Error('InvalidStateError: Already closed');
      const engine = new AudioEngine();
      await engine.init();
      const ctx = activeHarness.contexts[0];
      expect(ctx.state).toBe('suspended');
      expect(() => engine.playChime('start')).not.toThrow();
      await flushMicrotasks();
      await expect(engine.dispose()).resolves.toBeUndefined();
      expect(ctx.closeCalls).toBe(1);
    });
  });

  describe('Iteration 3 adversarial regression fixes (suspended micSwitchSeq, external close, track leaks)', () => {
    it('preserves micSwitchSeq ordering on suspended AudioContext for back-to-back setMicDevice() calls (sync and async resume)', async () => {
      // 1) Sync state-flip in ctx.resume()
      activeHarness.nextContextInitialState = 'suspended';
      activeHarness.resumeRejection = new Error('Autoplay blocked during init');

      const streamInit = makeMicStream('mic-init', 'mic-init');
      const streamB = makeMicStream('mic-B', 'mic-B');
      const streamC = makeMicStream('mic-C', 'mic-C');
      activeHarness.onGetUserMedia = async (constraints) => {
        const req = extractRequestedDeviceId(constraints);
        if (req === 'mic-B') return streamB;
        if (req === 'mic-C') return streamC;
        return streamInit;
      };

      const engine = new AudioEngine();
      await engine.init('mic-init');
      expect(activeHarness.contexts[0].state).toBe('suspended');

      // User gesture unblocks resume()
      activeHarness.resumeRejection = null;
      const pB = engine.setMicDevice('mic-B');
      const pC = engine.setMicDevice('mic-C');
      await Promise.all([pB, pC]);

      const ctx1 = activeHarness.contexts[0];
      expect(streamInit.getAudioTracks()[0].stopped).toBe(true);
      expect(streamC.getAudioTracks()[0].stopped).toBe(false);
      // mic-B must NOT overwrite mic-C
      const activeSources1 = ctx1.sources.filter((s) => s.connections.size > 0);
      expect(activeSources1.map((s) => s.mediaStream.id)).toEqual(['mic-stream-mic-C']);
      await engine.dispose();

      // 2) Genuinely async deferred ctx.resume() where setMicDevice('mic-C') arrives on resume completion
      const engine2 = new AudioEngine();
      activeHarness.nextContextInitialState = 'suspended';
      activeHarness.resumeRejection = new Error('Autoplay blocked during init');
      const streamInit2 = makeMicStream('mic-init-2', 'mic-init-2');
      const streamB2 = makeMicStream('mic-B-2', 'mic-B-2');
      const streamC2 = makeMicStream('mic-C-2', 'mic-C-2');
      activeHarness.onGetUserMedia = async (constraints) => {
        const req = extractRequestedDeviceId(constraints);
        if (req === 'mic-B-2') return streamB2;
        if (req === 'mic-C-2') return streamC2;
        return streamInit2;
      };

      await engine2.init('mic-init-2');
      activeHarness.resumeRejection = null;

      const deferredResume = createDeferred<void>();
      activeHarness.onResume = (ctx) =>
        deferredResume.promise.then(() => {
          ctx.state = 'running';
        });

      const pB2 = engine2.setMicDevice('mic-B-2');
      await flushMicrotasks();

      let pC2!: Promise<void>;
      const triggerC = deferredResume.promise.then(() => {
        pC2 = engine2.setMicDevice('mic-C-2');
      });
      deferredResume.resolve();
      await triggerC;
      await Promise.all([pB2, pC2]);

      const ctx2 = activeHarness.contexts[1];
      const activeSources2 = ctx2.sources.filter((s) => s.connections.size > 0);
      expect(activeSources2.map((s) => s.mediaStream.id)).toEqual(['mic-stream-mic-C-2']);
      expect(streamC2.getAudioTracks()[0].stopped).toBe(false);
      await engine2.dispose();
    });

    it('preserves ordering when init(mic-B) is followed by setMicDevice(mic-C) on suspended AudioContext', async () => {
      activeHarness.nextContextInitialState = 'suspended';
      activeHarness.resumeRejection = new Error('Autoplay blocked');

      const streamInit = makeMicStream('mic-init', 'mic-init');
      const streamB = makeMicStream('mic-B', 'mic-B');
      const streamC = makeMicStream('mic-C', 'mic-C');
      activeHarness.onGetUserMedia = async (constraints) => {
        const req = extractRequestedDeviceId(constraints);
        if (req === 'mic-B') return streamB;
        if (req === 'mic-C') return streamC;
        return streamInit;
      };

      const engine = new AudioEngine();
      await engine.init('mic-init');
      expect(activeHarness.contexts[0].state).toBe('suspended');

      activeHarness.resumeRejection = null;
      const pInitB = engine.init('mic-B');
      const pSwitchC = engine.setMicDevice('mic-C');
      await Promise.all([pInitB, pSwitchC]);

      const ctx = activeHarness.contexts[0];
      const activeSources = ctx.sources.filter((s) => s.connections.size > 0);
      expect(activeSources.map((s) => s.mediaStream.id)).toEqual(['mic-stream-mic-C']);
      expect(streamC.getAudioTracks()[0].stopped).toBe(false);
      await engine.dispose();
    });

    it('cancels an in-flight setMicDevice(mic-2) when init(mic-1) re-asserts current mic, but not on init() with undefined deviceId', async () => {
      const mic1 = makeMicStream('mic-1', 'mic-1');
      const mic2Deferred = createDeferred<FakeMediaStream>();
      const mic3Deferred = createDeferred<FakeMediaStream>();

      activeHarness.onGetUserMedia = (constraints) => {
        const req = extractRequestedDeviceId(constraints);
        if (req === 'mic-2') return mic2Deferred.promise;
        if (req === 'mic-3') return mic3Deferred.promise;
        return Promise.resolve(mic1);
      };

      const engine = new AudioEngine();
      await engine.init('mic-1');

      // Start switching to mic-2, then call init('mic-1') -> must cancel mic-2
      const pSwitch2 = engine.setMicDevice('mic-2');
      await flushMicrotasks();
      await engine.init('mic-1');

      const mic2Stream = makeMicStream('mic-2', 'mic-2');
      mic2Deferred.resolve(mic2Stream);
      await pSwitch2;

      expect(mic2Stream.getAudioTracks()[0].stopped).toBe(true);
      expect(mic1.getAudioTracks()[0].stopped).toBe(false);
      const ctx = activeHarness.contexts[0];
      const activeAfterCancel = ctx.sources.filter((s) => s.connections.size > 0);
      expect(activeAfterCancel.map((s) => s.mediaStream.id)).toEqual(['mic-stream-mic-1']);

      // Now start switching to mic-3, then call init() with undefined deviceId -> must NOT cancel mic-3
      const pSwitch3 = engine.setMicDevice('mic-3');
      await flushMicrotasks();
      await engine.init();

      const mic3Stream = makeMicStream('mic-3', 'mic-3');
      mic3Deferred.resolve(mic3Stream);
      await pSwitch3;

      expect(mic3Stream.getAudioTracks()[0].stopped).toBe(false);
      expect(mic1.getAudioTracks()[0].stopped).toBe(true);
      const activeAfterNoArgInit = ctx.sources.filter((s) => s.connections.size > 0);
      expect(activeAfterNoArgInit.map((s) => s.mediaStream.id)).toEqual(['mic-stream-mic-3']);

      await engine.dispose();
    });

    it('skips superfluous { ideal } getUserMedia fallback when OverconstrainedError settles after dispose()', async () => {
      const exactDeferred = createDeferred<FakeMediaStream>();
      activeHarness.onGetUserMedia = () => exactDeferred.promise;

      const engine = new AudioEngine();
      const initPromise = engine.init('missing-mic');
      await flushMicrotasks();
      expect(activeHarness.getUserMediaCalls).toHaveLength(1);

      await engine.dispose();

      const overErr = new Error('Exact device unavailable');
      overErr.name = 'OverconstrainedError';
      exactDeferred.reject(overErr);

      await expect(initPromise).resolves.toBeUndefined();
      // Must NOT fire a second { ideal } fallback getUserMedia call after dispose()
      expect(activeHarness.getUserMediaCalls).toHaveLength(1);
    });

    it('recovers cleanly from external ctx.state === "closed" by tearing down stale graph and reconnecting phoneStream on ctx2', async () => {
      const mic1 = makeMicStream('mic-1', 'mic-1');
      const mic2 = makeMicStream('mic-2', 'mic-2');
      activeHarness.onGetUserMedia = async (constraints) => {
        const req = extractRequestedDeviceId(constraints);
        return req === 'mic-2' ? mic2 : mic1;
      };

      const engine = new AudioEngine();
      engine.setPhoneAudioMixEnabled(true);
      await engine.init('mic-1');

      const phoneTrack = new FakeMediaStreamTrack('audio', 'phone-audio-ext');
      const phoneStream = new FakeMediaStream([phoneTrack], 'phone-stream-ext');
      engine.setPhoneAudioStream(phoneStream as unknown as MediaStream);

      const ctx1 = activeHarness.contexts[0];
      expect(ctx1.sources.filter((s) => s.mediaStream === phoneStream)).toHaveLength(1);

      // Simulate external OS closure without calling dispose()
      ctx1.state = 'closed';
      await engine.init('mic-2');

      // Stale ctx1 resources cleaned up
      expect(mic1.getAudioTracks()[0].stopped).toBe(true);
      expect(phoneTrack.stopped).toBe(false);

      // Fresh ctx2 MUST have phoneStream reconnected ONCE to phoneRecGain -> recDest
      const ctx2 = activeHarness.contexts[1];
      const phoneRecGain2 = ctx2.gainNodes[1];
      const recDest2 = ctx2.destinations[0];
      const phoneSources2 = ctx2.sources.filter((s) => s.mediaStream === phoneStream);
      expect(phoneSources2).toHaveLength(1);
      expect(Array.from(phoneSources2[0].connections)).toEqual([phoneRecGain2]);
      expect(phoneRecGain2.gain.value).toBe(1);
      expect(Array.from(phoneRecGain2.connections)).toEqual([ctx2.analysers[0]]);
      expect(Array.from(ctx2.analysers[0].connections)).toEqual([recDest2]);
      expect(mic2.getAudioTracks()[0].stopped).toBe(false);

      await engine.dispose();
      expect(phoneTrack.stopped).toBe(false);
    });

    it('stops newStream tracks and preserves existing working mic when createMediaStreamSource() or connect() throws', async () => {
      const micGood = makeMicStream('mic-good', 'mic-good');
      const micBadSource = makeMicStream('mic-bad-source', 'mic-bad-source');
      const micBadConnect = makeMicStream('mic-bad-connect', 'mic-bad-connect');

      activeHarness.onGetUserMedia = async (constraints) => {
        const req = extractRequestedDeviceId(constraints);
        if (req === 'mic-bad-source') return micBadSource;
        if (req === 'mic-bad-connect') return micBadConnect;
        return micGood;
      };

      const engine = new AudioEngine();
      await engine.init('mic-good');

      const ctx = activeHarness.contexts[0];
      const micRecGain = ctx.gainNodes[0];
      const goodSource = ctx.sources.find((s) => s.mediaStream === micGood)!;

      // 1) createMediaStreamSource() throws -> micBadSource tracks stopped, micGood still live
      activeHarness.onCreateMediaStreamSource = (_c, stream) => {
        if (stream === micBadSource) {
          throw new Error('InvalidStateError: failed to create source');
        }
        const src = new FakeMediaStreamSourceNode(stream);
        ctx.sources.push(src);
        return src;
      };

      await expect(engine.setMicDevice('mic-bad-source')).rejects.toThrow(
        /failed to create source/i,
      );
      expect(micBadSource.getAudioTracks()[0].stopped).toBe(true);
      expect(micGood.getAudioTracks()[0].stopped).toBe(false);
      expect(Array.from(goodSource.connections)).toEqual([micRecGain]);

      // 2) connect() throws ->
      //    partial newSource disconnected, micBadConnect tracks stopped, micGood still live
      let badConnectSource: FakeMediaStreamSourceNode | null = null;
      activeHarness.onCreateMediaStreamSource = (_c, stream) => {
        const src = new FakeMediaStreamSourceNode(stream);
        if (stream === micBadConnect) {
          badConnectSource = src;
          const origConnect = src.connect.bind(src);
          let calls = 0;
          src.connect = (dest: FakeAudioNode) => {
            calls++;
            if (calls === 1) {
              throw new Error('InvalidAccessError: connect failed');
            }
            return origConnect(dest);
          };
        }
        ctx.sources.push(src);
        return src;
      };

      await expect(engine.setMicDevice('mic-bad-connect')).rejects.toThrow(
        /connect failed/i,
      );
      expect(micBadConnect.getAudioTracks()[0].stopped).toBe(true);
      expect(badConnectSource!.connections.size).toBe(0);
      expect(badConnectSource!.disconnectCalls).toBeGreaterThanOrEqual(1);
      expect(micGood.getAudioTracks()[0].stopped).toBe(false);
      expect(Array.from(goodSource.connections)).toEqual([micRecGain]);

      await engine.dispose();
    });
  });
});
