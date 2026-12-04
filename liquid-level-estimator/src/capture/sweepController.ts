import type { CapturedKeyframe } from '../types/models';
import { LiveFrameProcessor } from './frameProcessor';
import type { ImuTracker } from './imuTracker';

export interface SweepConfig {
  targetCount: number; // e.g., 7 for Phase 1, 6 for Phase 2, 1 for single-angle fallback
  targetArcDeg: number; // e.g., 70 deg for Phase 1, 50 deg for Phase 2
  durationMs: number; // e.g., 3500 ms for Phase 1, 2200 ms for Phase 2
  minSharpness: number; // Laplacian variance threshold (relaxed if scene is smooth)
}

export interface SweepProgress {
  capturedCount: number;
  targetCount: number;
  progressRatio: number; // 0..1
  lastSharpness: number;
  blurRejectedCount: number;
  done: boolean;
}

/**
 * Guided angularly-spaced live keyframe capture controller.
 * Silently grabs crisp keyframes across the horizontal arc, rejecting motion-blurred frames
 * and respecting Safari memory limits.
 */
export class SweepController {
  private processor = new LiveFrameProcessor();
  private timerId: number | null = null;
  private keyframes: CapturedKeyframe[] = [];
  private blurRejectedCount = 0;
  private startMs = 0;
  private active = false;

  start(
    video: HTMLVideoElement,
    imu: ImuTracker,
    config: SweepConfig,
    onProgress: (p: SweepProgress) => void,
    onComplete: (frames: CapturedKeyframe[]) => void
  ): void {
    this.stop();
    this.keyframes = [];
    this.blurRejectedCount = 0;
    this.startMs = performance.now();
    this.active = true;

    const minIntervalMs = Math.max(120, Math.floor(config.durationMs / (config.targetCount + 1)));
    let lastCaptureMs = 0;
    let estimatedYawRad = -((config.targetArcDeg * Math.PI) / 180) * 0.5;

    const tick = () => {
      if (!this.active) return;
      const now = performance.now();
      const elapsed = now - this.startMs;
      const reading = imu.getReading();

      // Integrate rough yaw from IMU turn rate or smooth time-based arc prior
      const targetArcRad = (config.targetArcDeg * Math.PI) / 180;
      const timeYaw = -targetArcRad * 0.5 + (Math.min(1, elapsed / config.durationMs) * targetArcRad);
      if (Math.abs(reading.yawRateRadPerSec) > 0.05) {
        estimatedYawRad += reading.yawRateRadPerSec * 0.08;
      } else {
        estimatedYawRad = timeYaw;
      }

      if (now - lastCaptureMs >= minIntervalMs) {
        const kf = this.processor.sampleFromVideo(
          video,
          this.keyframes.length,
          reading.pitchRad,
          reading.rollRad,
          estimatedYawRad
        );
        if (kf) {
          // Reject severely blurred frames unless we've already waited too long
          const relaxThreshold = elapsed > config.durationMs * 1.15;
          if (kf.sharpnessScore >= config.minSharpness || relaxThreshold) {
            this.keyframes.push(kf);
            lastCaptureMs = now;
          } else {
            this.blurRejectedCount++;
          }

          const done = this.keyframes.length >= config.targetCount;
          onProgress({
            capturedCount: this.keyframes.length,
            targetCount: config.targetCount,
            progressRatio: Math.min(1, this.keyframes.length / config.targetCount),
            lastSharpness: kf.sharpnessScore,
            blurRejectedCount: this.blurRejectedCount,
            done,
          });

          if (done) {
            this.active = false;
            onComplete(this.keyframes);
            return;
          }
        }
      }

      this.timerId = window.setTimeout(tick, 80);
    };

    tick();
  }

  stop(): void {
    this.active = false;
    if (this.timerId !== null) {
      window.clearTimeout(this.timerId);
      this.timerId = null;
    }
  }
}
