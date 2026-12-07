import type { ChimeKind } from '../types/clickrec';

/**
 * Manages the Web Audio graph for ClickRec:
 * - Selectable mic (with AEC/NS/AGC disabled) -> micRecGain(1) ->
 *   recAnalyser -> recDest (MediaStreamAudioDestinationNode)
 * - Optional phone WebRTC audio -> phoneRecGain(0|1) -> recAnalyser -> recDest ONLY
 *   (never routed to speakers)
 * - Optional chime synth (440-780 Hz sine) -> ctx.destination ONLY
 *   (never routed to recDest)
 */
export class AudioEngine {
  private ctx: AudioContext | null = null;
  private micRecGain: GainNode | null = null;
  private phoneRecGain: GainNode | null = null;
  private recDest: MediaStreamAudioDestinationNode | null = null;
  private recAnalyser: AnalyserNode | null = null;
  private micStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private currentMicDeviceId: string | undefined = undefined;
  private phoneStream: MediaStream | null = null;
  private phoneSource: MediaStreamAudioSourceNode | null = null;
  private phoneMixEnabled = false;
  private initPromise: Promise<void> | null = null;
  private initPromiseEpoch = -1;
  private disposedEpoch = 0;
  private micSwitchSeq = 0;

  async init(micDeviceId?: string): Promise<void> {
    const callEpoch = this.disposedEpoch;
    const entryMicSeq = micDeviceId !== undefined ? ++this.micSwitchSeq : null;
    while (this.initPromise) {
      const pending = this.initPromise;
      const pendingEpoch = this.initPromiseEpoch;
      try { await pending; } catch (err) {
        if (pendingEpoch === callEpoch && this.disposedEpoch === callEpoch) throw err;
      }
    }
    if (this.disposedEpoch !== callEpoch) return;
    const existingCtx = this.getLiveContext();
    if (existingCtx) {
      const targetSeq = entryMicSeq ?? (!this.micStream ? ++this.micSwitchSeq : null);
      if (existingCtx.state === 'suspended') await existingCtx.resume().catch(() => {});
      if (this.disposedEpoch !== callEpoch || !this.getLiveContext() || (targetSeq !== null && targetSeq !== this.micSwitchSeq)) return;
      if (micDeviceId !== undefined && micDeviceId !== this.currentMicDeviceId) {
        await this.acquireAndConnectMic(micDeviceId, callEpoch, targetSeq);
      } else if (!this.micStream) {
        await this.acquireAndConnectMic(micDeviceId, callEpoch, targetSeq);
      }
      return;
    }
    const epoch = callEpoch;
    const runInit = async (): Promise<void> => {
      if (this.ctx || this.micStream || this.phoneSource || this.recDest || this.micRecGain || this.phoneRecGain) {
        await this.teardownGraph();
        if (this.disposedEpoch !== epoch) return;
      }
      const ctx = new AudioContext();
      try {
        if (ctx.state === 'suspended') await ctx.resume().catch(() => {});
        if (this.disposedEpoch !== epoch) { if (ctx.state !== 'closed') await ctx.close().catch(() => {}); return; }
        const recDest = ctx.createMediaStreamDestination();
        const recAnalyser = ctx.createAnalyser();
        recAnalyser.fftSize = 2048;
        recAnalyser.connect(recDest);
        const micRecGain = ctx.createGain(); micRecGain.gain.value = 1; micRecGain.connect(recAnalyser);
        const phoneRecGain = ctx.createGain(); phoneRecGain.gain.value = this.phoneMixEnabled ? 1 : 0; phoneRecGain.connect(recAnalyser);
        this.ctx = ctx; this.recDest = recDest; this.recAnalyser = recAnalyser; this.micRecGain = micRecGain; this.phoneRecGain = phoneRecGain;
        await this.acquireAndConnectMic(micDeviceId, epoch, null);
        if (this.disposedEpoch !== epoch) {
          if (this.ctx === ctx) await this.teardownGraph(); else if (ctx.state !== 'closed') await ctx.close().catch(() => {});
          return;
        }
        if (this.phoneStream && !this.phoneSource) this.connectPhoneStream(this.phoneStream);
      } catch (err) {
        if (this.ctx === ctx) await this.teardownGraph(); else if (ctx.state !== 'closed') await ctx.close().catch(() => {});
        throw err;
      }
    };
    const promise = runInit().finally(() => { if (this.initPromise === promise) { this.initPromise = null; this.initPromiseEpoch = -1; } });
    this.initPromise = promise; this.initPromiseEpoch = epoch; await promise;
  }

  async setMicDevice(deviceId: string): Promise<void> {
    const callEpoch = this.disposedEpoch;
    const targetSeq = ++this.micSwitchSeq;
    while (this.initPromise) { try { await this.initPromise; } catch {} }
    if (this.disposedEpoch !== callEpoch) return;
    const liveCtx = this.getLiveContext();
    if (!liveCtx) throw new Error('AudioEngine must be initialized before setting microphone device');
    if (targetSeq !== this.micSwitchSeq) return;
    if (liveCtx.state === 'suspended') await liveCtx.resume().catch(() => {});
    if (this.disposedEpoch !== callEpoch || targetSeq !== this.micSwitchSeq || !this.getLiveContext()) return;
    await this.acquireAndConnectMic(deviceId, callEpoch, targetSeq);
  }

  setPhoneAudioStream(stream: MediaStream | null): void {
    this.phoneStream = stream; this.disconnectPhoneSource();
    if (stream && this.ctx && this.ctx.state !== 'closed' && this.phoneRecGain) this.connectPhoneStream(stream);
  }
  setPhoneAudioMixEnabled(enabled: boolean): void {
    this.phoneMixEnabled = enabled;
    if (this.phoneRecGain && this.ctx && this.ctx.state !== 'closed') this.phoneRecGain.gain.setValueAtTime(enabled ? 1 : 0, this.ctx.currentTime);
  }

  playChime(kind: ChimeKind): void {
    if (!this.ctx || this.ctx.state === 'closed') return;
    if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => {});
    const ctx = this.ctx; const now = ctx.currentTime;
    const osc = ctx.createOscillator(); const gain = ctx.createGain(); osc.type = 'sine';
    let durationSec: number;
    if (kind === 'start') { osc.frequency.setValueAtTime(520, now); osc.frequency.setValueAtTime(780, now + 0.065); durationSec = 0.14; }
    else if (kind === 'stop') { osc.frequency.setValueAtTime(660, now); osc.frequency.setValueAtTime(440, now + 0.065); durationSec = 0.14; }
    else { osc.frequency.setValueAtTime(620, now); durationSec = 0.095; }
    gain.gain.setValueAtTime(0.0001, now); gain.gain.linearRampToValueAtTime(0.18, now + 0.012); gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);
    osc.connect(gain); gain.connect(ctx.destination);
    osc.onended = () => { try { osc.disconnect(); } catch {} try { gain.disconnect(); } catch {} };
    osc.start(now); osc.stop(now + durationSec + 0.01);
  }

  getRecordingAudioTrack(): MediaStreamTrack | null { return this.recDest?.stream.getAudioTracks()[0] ?? null; }
  getRecordingStream(): MediaStream | null { return this.recDest?.stream ?? null; }
  getRecordingAnalyser(): AnalyserNode | null { return this.recAnalyser; }

  async dispose(): Promise<void> {
    this.disposedEpoch++; this.micSwitchSeq++;
    this.disconnectPhoneSource(); this.phoneStream = null;
    await this.teardownGraph();
  }

  private async teardownGraph(): Promise<void> {
    this.micSwitchSeq++;
    if (this.micSource) { try { this.micSource.disconnect(); } catch {} this.micSource = null; }
    if (this.micStream) { for (const t of this.micStream.getTracks()) t.stop(); this.micStream = null; }
    this.disconnectPhoneSource();
    for (const node of [this.micRecGain, this.phoneRecGain, this.recDest, this.recAnalyser]) { if (node) { try { node.disconnect(); } catch {} } }
    this.recAnalyser = null; this.micRecGain = null; this.phoneRecGain = null; this.recDest = null; this.currentMicDeviceId = undefined;
    const ctx = this.ctx; this.ctx = null;
    if (ctx && ctx.state !== 'closed') await ctx.close().catch(() => {});
  }
  private getLiveContext(): AudioContext | null { return this.ctx && this.ctx.state !== 'closed' ? this.ctx : null; }

  private async acquireAndConnectMic(deviceId: string | undefined, expectedEpoch: number, targetSeq: number | null): Promise<void> {
    const isStale = (): boolean => this.disposedEpoch !== expectedEpoch || (targetSeq !== null && targetSeq !== this.micSwitchSeq) || !this.getLiveContext() || !this.micRecGain;
    if (!this.getLiveContext() || !this.micRecGain) throw new Error('AudioEngine graph is not initialized');
    const newStream = await this.openMicStream(deviceId, isStale);
    if (!newStream) return;
    const liveCtx = this.getLiveContext();
    if (this.disposedEpoch !== expectedEpoch || (targetSeq !== null && targetSeq !== this.micSwitchSeq) || !liveCtx || !this.micRecGain) { for (const t of newStream.getTracks()) t.stop(); return; }
    let newSource: MediaStreamAudioSourceNode | null = null;
    try { newSource = liveCtx.createMediaStreamSource(newStream); newSource.connect(this.micRecGain); }
    catch (err) { if (newSource) { try { newSource.disconnect(); } catch {} } for (const t of newStream.getTracks()) t.stop(); throw err; }
    if (this.micSource) { try { this.micSource.disconnect(); } catch {} }
    if (this.micStream && this.micStream !== newStream) { for (const t of this.micStream.getTracks()) t.stop(); }
    this.micStream = newStream; this.micSource = newSource;
    this.currentMicDeviceId = newStream.getAudioTracks()[0]?.getSettings().deviceId || deviceId;
  }

  private async openMicStream(deviceId: string | undefined, isStale: () => boolean): Promise<MediaStream | null> {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') throw new Error('Microphone access requires a secure context (HTTPS or localhost) with navigator.mediaDevices.getUserMedia');
    const base: MediaTrackConstraints = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
    if (!deviceId) return navigator.mediaDevices.getUserMedia({ audio: base, video: false });
    try { return await navigator.mediaDevices.getUserMedia({ audio: { ...base, deviceId: { exact: deviceId } }, video: false }); }
    catch (err) {
      const name = err instanceof Error ? err.name : '';
      if (name === 'OverconstrainedError' || name === 'NotFoundError') { if (isStale()) return null; return navigator.mediaDevices.getUserMedia({ audio: { ...base, deviceId: { ideal: deviceId } }, video: false }); }
      throw err;
    }
  }
  private connectPhoneStream(stream: MediaStream): void {
    this.disconnectPhoneSource();
    if (!this.ctx || this.ctx.state === 'closed' || !this.phoneRecGain) return;
    if (stream.getAudioTracks().length === 0) return;
    const source = this.ctx.createMediaStreamSource(stream); source.connect(this.phoneRecGain); this.phoneSource = source;
  }
  private disconnectPhoneSource(): void { if (this.phoneSource) { try { this.phoneSource.disconnect(); } catch {} this.phoneSource = null; } }
}
