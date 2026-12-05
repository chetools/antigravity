/**
 * Pure TypeScript image operations for iPhone Safari:
 * - Luma conversion
 * - Laplacian variance (motion-blur rejection)
 * - Normalized Sobel gradients
 * - Exposure/AWB-invariant ZNCC
 */

export function rgbaToLuma(rgba: Uint8ClampedArray, width: number, height: number): Float32Array {
  const n = width * height;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    out[i] = (0.299 * rgba[o] + 0.587 * rgba[o + 1] + 0.114 * rgba[o + 2]) / 255;
  }
  return out;
}

/**
 * Compute Laplacian variance over an ROI to reject motion-blurred frames.
 */
export function computeLaplacianVariance(
  luma: Float32Array,
  width: number,
  height: number,
  roi?: [number, number, number, number]
): number {
  const x0 = roi ? Math.max(1, Math.floor(roi[0])) : 1;
  const y0 = roi ? Math.max(1, Math.floor(roi[1])) : 1;
  const x1 = roi ? Math.min(width - 2, Math.floor(roi[0] + roi[2])) : width - 2;
  const y1 = roi ? Math.min(height - 2, Math.floor(roi[1] + roi[3])) : height - 2;

  let sum = 0;
  let sumSq = 0;
  let count = 0;

  for (let y = y0; y <= y1; y += 2) {
    const row = y * width;
    for (let x = x0; x <= x1; x += 2) {
      const c = luma[row + x];
      const lap =
        luma[row - width + x] +
        luma[row + width + x] +
        luma[row + x - 1] +
        luma[row + x + 1] -
        4 * c;
      sum += lap;
      sumSq += lap * lap;
      count++;
    }
  }
  if (count === 0) return 0;
  const mean = sum / count;
  return (sumSq / count - mean * mean) * 10000;
}

export interface GradientField {
  gx: Float32Array;
  gy: Float32Array;
  mag: Float32Array;
}

/**
 * Compute local contrast-normalized Sobel gradients so auto-exposure / AWB jumps
 * do not bias edge energy.
 */
export function computeSobelGradients(
  luma: Float32Array,
  width: number,
  height: number
): GradientField {
  const n = width * height;
  const gx = new Float32Array(n);
  const gy = new Float32Array(n);
  const mag = new Float32Array(n);

  for (let y = 1; y < height - 1; y++) {
    const rm1 = (y - 1) * width;
    const r0 = y * width;
    const rp1 = (y + 1) * width;
    for (let x = 1; x < width - 1; x++) {
      const a00 = luma[rm1 + x - 1];
      const a01 = luma[rm1 + x];
      const a02 = luma[rm1 + x + 1];
      const a10 = luma[r0 + x - 1];
      const a11 = luma[r0 + x];
      const a12 = luma[r0 + x + 1];
      const a20 = luma[rp1 + x - 1];
      const a21 = luma[rp1 + x];
      const a22 = luma[rp1 + x + 1];

      const dx = -a00 + a02 - 2 * a10 + 2 * a12 - a20 + a22;
      const dy = -a00 - 2 * a01 - a02 + a20 + 2 * a21 + a22;
      const localNorm = Math.max(0.08, a11 + 0.15);
      const idx = r0 + x;
      gx[idx] = dx / (4 * localNorm);
      gy[idx] = dy / (4 * localNorm);
      mag[idx] = Math.hypot(gx[idx], gy[idx]);
    }
  }

  return { gx, gy, mag };
}

/**
 * Bilinear sample a single-channel Float32Array with clamp-to-edge.
 */
export function sampleBilinear(
  data: Float32Array,
  width: number,
  height: number,
  x: number,
  y: number
): number {
  const cx = Math.max(0, Math.min(width - 1.001, x));
  const cy = Math.max(0, Math.min(height - 1.001, y));
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const tx = cx - x0;
  const ty = cy - y0;
  const r0 = y0 * width + x0;
  const r1 = (y0 + 1) * width + x0;
  const top = data[r0] * (1 - tx) + data[r0 + 1] * tx;
  const bot = data[r1] * (1 - tx) + data[r1 + 1] * tx;
  return top * (1 - ty) + bot * ty;
}

/**
 * Zero-mean normalized cross-correlation (ZNCC) between two equal-length vectors.
 * Invariant to linear brightness/gain shifts (Safari auto-exposure & AWB).
 */
export function computeZncc(a: Float32Array | number[], b: Float32Array | number[]): number {
  const n = Math.min(a.length, b.length);
  if (n < 2) return 0;
  let meanA = 0;
  let meanB = 0;
  for (let i = 0; i < n; i++) {
    meanA += a[i];
    meanB += b[i];
  }
  meanA /= n;
  meanB /= n;

  let num = 0;
  let denA = 0;
  let denB = 0;
  for (let i = 0; i < n; i++) {
    const da = a[i] - meanA;
    const db = b[i] - meanB;
    num += da * db;
    denA += da * da;
    denB += db * db;
  }
  const denom = Math.sqrt(denA * denB);
  if (denom < 1e-6) return 0;
  return num / denom;
}

/**
 * Compute horizontal texture variance σ²_bg on flanking background strips.
 */
export function computeFlankingTextureVariance(
  luma: Float32Array,
  width: number,
  height: number,
  flankBoundsPx: [number, number, number, number],
  yStart: number,
  yEnd: number
): number {
  const [l0, l1, r0, r1] = flankBoundsPx;
  const ys = Math.max(2, Math.floor(yStart));
  const ye = Math.min(height - 3, Math.floor(yEnd));
  let sum = 0;
  let sumSq = 0;
  let count = 0;

  for (let y = ys; y <= ye; y += 2) {
    const row = y * width;
    for (let x = l0; x < l1; x++) {
      const v = luma[row + x];
      sum += v;
      sumSq += v * v;
      count++;
    }
    for (let x = r0; x < r1; x++) {
      const v = luma[row + x];
      sum += v;
      sumSq += v * v;
      count++;
    }
  }
  if (count < 4) return 0;
  const mean = sum / count;
  return Math.max(0, sumSq / count - mean * mean);
}
