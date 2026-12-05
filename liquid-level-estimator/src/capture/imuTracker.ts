export interface ImuReading {
  /** Gravity-referenced downward camera pitch in radians (positive = tilted down toward cup) */
  pitchRad: number;
  /** Gravity-referenced horizon roll in radians */
  rollRad: number;
  /** Downward pitch in degrees */
  pitchDeg: number;
  /** Roll in degrees */
  rollDeg: number;
  /** Rough relative yaw delta estimate (rad/s) for turn-rate gating only (never precision pose) */
  yawRateRadPerSec: number;
  /** Whether live device orientation events have been received */
  hasLiveSignal: boolean;
  /** True when pitch is inside the 15°–22° sweet spot */
  inSweetSpot: boolean;
}

export const PITCH_SWEET_SPOT_MIN_DEG = 15;
export const PITCH_SWEET_SPOT_MAX_DEG = 22;

export class ImuTracker {
  private pitchRad = (18 * Math.PI) / 180;
  private rollRad = 0;
  private lastAlphaDeg: number | null = null;
  private lastTimestampMs = 0;
  private yawRateRadPerSec = 0;
  private hasLiveSignal = false;
  private listener: ((e: DeviceOrientationEvent) => void) | null = null;
  private subscribers = new Set<(reading: ImuReading) => void>();

  start(): void {
    if (this.listener || typeof window === 'undefined') return;
    this.listener = (event: DeviceOrientationEvent) => {
      if (event.beta === null || event.gamma === null) return;
      // Portrait iPhone held upright looking horizontally has beta ≈ 90°.
      // Tilting the top of the phone forward/downward decreases beta below 90°:
      // downwardPitchDeg = 90 - beta.
      const rawDownPitchDeg = Math.max(-10, Math.min(75, 90 - event.beta));
      const rawRollDeg = Math.max(-45, Math.min(45, event.gamma));

      const rawPitchRad = (rawDownPitchDeg * Math.PI) / 180;
      const rawRollRad = (rawRollDeg * Math.PI) / 180;

      // Exponential low-pass filter (alpha = 0.22) for smooth pitch/roll
      const alpha = this.hasLiveSignal ? 0.22 : 1.0;
      this.pitchRad = this.pitchRad * (1 - alpha) + rawPitchRad * alpha;
      this.rollRad = this.rollRad * (1 - alpha) + rawRollRad * alpha;
      this.hasLiveSignal = true;

      const now = performance.now();
      if (event.alpha !== null && this.lastAlphaDeg !== null && now > this.lastTimestampMs) {
        let dAlpha = event.alpha - this.lastAlphaDeg;
        if (dAlpha > 180) dAlpha -= 360;
        if (dAlpha < -180) dAlpha += 360;
        const dt = (now - this.lastTimestampMs) / 1000;
        if (dt > 0.005) {
          const instRate = ((dAlpha * Math.PI) / 180) / dt;
          this.yawRateRadPerSec = this.yawRateRadPerSec * 0.7 + instRate * 0.3;
        }
      }
      this.lastAlphaDeg = event.alpha;
      this.lastTimestampMs = now;

      const reading = this.getReading();
      for (const cb of this.subscribers) cb(reading);
    };
    window.addEventListener('deviceorientation', this.listener, { passive: true });
  }

  stop(): void {
    if (this.listener && typeof window !== 'undefined') {
      window.removeEventListener('deviceorientation', this.listener);
      this.listener = null;
    }
  }

  /** Allow manual pitch simulation on desktop browsers without IMU hardware */
  setSimulatedPitchDeg(deg: number): void {
    this.pitchRad = (deg * Math.PI) / 180;
    const reading = this.getReading();
    for (const cb of this.subscribers) cb(reading);
  }

  subscribe(cb: (reading: ImuReading) => void): () => void {
    this.subscribers.add(cb);
    cb(this.getReading());
    return () => {
      this.subscribers.delete(cb);
    };
  }

  getReading(): ImuReading {
    const pitchDeg = (this.pitchRad * 180) / Math.PI;
    const rollDeg = (this.rollRad * 180) / Math.PI;
    return {
      pitchRad: this.pitchRad,
      rollRad: this.rollRad,
      pitchDeg,
      rollDeg,
      yawRateRadPerSec: this.yawRateRadPerSec,
      hasLiveSignal: this.hasLiveSignal,
      inSweetSpot:
        pitchDeg >= PITCH_SWEET_SPOT_MIN_DEG && pitchDeg <= PITCH_SWEET_SPOT_MAX_DEG,
    };
  }
}
