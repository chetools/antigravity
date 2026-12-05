import type { CapturedKeyframe } from '../types/models';
import { computeLaplacianVariance, rgbaToLuma } from '../vision/imageOps';

export const TARGET_ROI_WIDTH = 512;
export const TARGET_ROI_HEIGHT = 384;

/**
 * Safari-safe live keyframe sampler:
 * Crops the centered cup ROI + flanking background strips, downscales immediately
 * to 512x384, computes Laplacian sharpness variance to reject motion blur, and never
 * retains full-resolution video frames in memory.
 */
export class LiveFrameProcessor {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;

  constructor(
    public readonly targetWidth = TARGET_ROI_WIDTH,
    public readonly targetHeight = TARGET_ROI_HEIGHT
  ) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = targetWidth;
    this.canvas.height = targetHeight;
    const ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('2D canvas context unavailable for frame sampling.');
    this.ctx = ctx;
  }

  sampleFromVideo(
    video: HTMLVideoElement,
    frameIndex: number,
    imuPitchRad: number,
    imuRollRad: number,
    estimatedRelativeYawRad: number
  ): CapturedKeyframe | null {
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (vw < 64 || vh < 64) return null;

    // Crop centered region matching target aspect ratio (4:3) with generous flanking strips
    const targetAspect = this.targetWidth / this.targetHeight;
    let srcW = vw;
    let srcH = vh;
    if (vw / vh > targetAspect) {
      srcW = Math.round(vh * targetAspect);
    } else {
      srcH = Math.round(vw / targetAspect);
    }
    const srcX = Math.floor((vw - srcW) * 0.5);
    const srcY = Math.floor((vh - srcH) * 0.5);

    this.ctx.drawImage(
      video,
      srcX,
      srcY,
      srcW,
      srcH,
      0,
      0,
      this.targetWidth,
      this.targetHeight
    );
    const imgData = this.ctx.getImageData(0, 0, this.targetWidth, this.targetHeight);
    const rgba = new Uint8ClampedArray(imgData.data);
    const luma = rgbaToLuma(rgba, this.targetWidth, this.targetHeight);

    const cupBboxPx: [number, number, number, number] = [
      Math.round(this.targetWidth * 0.28),
      Math.round(this.targetHeight * 0.14),
      Math.round(this.targetWidth * 0.44),
      Math.round(this.targetHeight * 0.72),
    ];
    const sharpnessScore = computeLaplacianVariance(
      luma,
      this.targetWidth,
      this.targetHeight,
      cupBboxPx
    );

    return {
      frameIndex,
      timestampMs: performance.now(),
      width: this.targetWidth,
      height: this.targetHeight,
      cupBboxPx,
      imuPitchRad,
      imuRollRad,
      estimatedRelativeYawRad,
      sharpnessScore,
      rgba,
      imageBitmap: null,
    };
  }
}

/**
 * Release any GPU/ImageBitmap handles held by captured keyframes immediately after upload
 * to stay strictly within iPhone Safari's tab memory ceiling.
 */
export function releaseKeyframeResources(keyframes: CapturedKeyframe[]): void {
  for (const kf of keyframes) {
    if (kf.imageBitmap) {
      try {
        kf.imageBitmap.close();
      } catch {
        // Ignore already-closed bitmap
      }
      kf.imageBitmap = null;
    }
  }
}
