import { rgbaToLuma, sampleBilinear } from './imageOps';

export interface OpticalFlowEstimate {
  /** Estimated horizontal pixel shift of static background (positive = camera panned right) */
  medianDxPx: number;
  /** Estimated vertical pixel shift */
  medianDyPx: number;
  /** Relative yaw around cup axis (radians) derived from background displacement */
  deltaYawRad: number;
  /** Residual flow inconsistency (high indicates moving background objects mid-sweep) */
  backgroundMotionDrift: number;
  /** Number of tracked background features */
  numTrackedPoints: number;
}

interface CornerPoint {
  x: number;
  y: number;
  score: number;
}

/**
 * Detect Shi-Tomasi corners strictly OUTSIDE the cup bounding box (+15% margin),
 * per Spec 6.3 ("Relative Yaw Without Compass Drift").
 */
function detectBackgroundCorners(
  luma: Float32Array,
  width: number,
  height: number,
  cupBboxPx: [number, number, number, number],
  maxPoints = 60
): CornerPoint[] {
  const marginX = cupBboxPx[2] * 0.15;
  const marginY = cupBboxPx[3] * 0.15;
  const maskX0 = cupBboxPx[0] - marginX;
  const maskY0 = cupBboxPx[1] - marginY;
  const maskX1 = cupBboxPx[0] + cupBboxPx[2] + marginX;
  const maskY1 = cupBboxPx[1] + cupBboxPx[3] + marginY;

  const candidates: CornerPoint[] = [];
  const step = 6;
  const win = 3;

  for (let y = win + 2; y < height - win - 2; y += step) {
    for (let x = win + 2; x < width - win - 2; x += step) {
      if (x >= maskX0 && x <= maskX1 && y >= maskY0 && y <= maskY1) continue;

      let sxx = 0;
      let syy = 0;
      let sxy = 0;
      for (let wy = -win; wy <= win; wy++) {
        const row = (y + wy) * width;
        for (let wx = -win; wx <= win; wx++) {
          const idx = row + x + wx;
          const ix = 0.5 * (luma[idx + 1] - luma[idx - 1]);
          const iy = 0.5 * (luma[idx + width] - luma[idx - width]);
          sxx += ix * ix;
          syy += iy * iy;
          sxy += ix * iy;
        }
      }
      // Minimum eigenvalue of 2x2 structure tensor (Shi-Tomasi)
      const trace = sxx + syy;
      const det = sxx * syy - sxy * sxy;
      const disc = Math.max(0, trace * trace - 4 * det);
      const lambdaMin = 0.5 * (trace - Math.sqrt(disc));
      if (lambdaMin > 0.0025) {
        candidates.push({ x, y, score: lambdaMin });
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);

  // Simple non-maximum suppression
  const selected: CornerPoint[] = [];
  const minDistSq = 10 * 10;
  for (const c of candidates) {
    if (selected.length >= maxPoints) break;
    let tooClose = false;
    for (const s of selected) {
      const dx = c.x - s.x;
      const dy = c.y - s.y;
      if (dx * dx + dy * dy < minDistSq) {
        tooClose = true;
        break;
      }
    }
    if (!tooClose) selected.push(c);
  }
  return selected;
}

/**
 * Track background features between two consecutive keyframes using iterative Lucas-Kanade
 * to recover relative horizontal yaw Δψ without relying on drifting compass yaw.
 */
export function estimateBackgroundRelativeYaw(
  prevRgba: Uint8ClampedArray,
  nextRgba: Uint8ClampedArray,
  width: number,
  height: number,
  cupBboxPx: [number, number, number, number],
  focalPx: number
): OpticalFlowEstimate {
  const lumaA = rgbaToLuma(prevRgba, width, height);
  const lumaB = rgbaToLuma(nextRgba, width, height);
  const corners = detectBackgroundCorners(lumaA, width, height, cupBboxPx, 55);

  if (corners.length < 4) {
    return {
      medianDxPx: 0,
      medianDyPx: 0,
      deltaYawRad: 0,
      backgroundMotionDrift: 0,
      numTrackedPoints: 0,
    };
  }

  const dxs: number[] = [];
  const dys: number[] = [];
  const win = 4;
  const maxIter = 6;

  for (const pt of corners) {
    // Precompute spatial gradient matrix in window around pt in lumaA
    let sxx = 0;
    let syy = 0;
    let sxy = 0;
    for (let wy = -win; wy <= win; wy++) {
      const row = (pt.y + wy) * width;
      for (let wx = -win; wx <= win; wx++) {
        const idx = row + pt.x + wx;
        const ix = 0.5 * (lumaA[idx + 1] - lumaA[idx - 1]);
        const iy = 0.5 * (lumaA[idx + width] - lumaA[idx - width]);
        sxx += ix * ix;
        syy += iy * iy;
        sxy += ix * iy;
      }
    }
    const det = sxx * syy - sxy * sxy;
    if (det < 1e-7) continue;

    let ux = 0;
    let uy = 0;
    let valid = true;

    for (let it = 0; it < maxIter; it++) {
      let bx = 0;
      let by = 0;
      for (let wy = -win; wy <= win; wy++) {
        const py = pt.y + wy;
        const row = py * width;
        for (let wx = -win; wx <= win; wx++) {
          const px = pt.x + wx;
          const idx = row + px;
          const ix = 0.5 * (lumaA[idx + 1] - lumaA[idx - 1]);
          const iy = 0.5 * (lumaA[idx + width] - lumaA[idx - width]);
          const ib = sampleBilinear(lumaB, width, height, px + ux, py + uy);
          const dt = lumaA[idx] - ib;
          bx += ix * dt;
          by += iy * dt;
        }
      }
      const stepX = (syy * bx - sxy * by) / det;
      const stepY = (-sxy * bx + sxx * by) / det;
      ux += stepX;
      uy += stepY;
      if (Math.abs(ux) > width * 0.25 || Math.abs(uy) > height * 0.2) {
        valid = false;
        break;
      }
      if (stepX * stepX + stepY * stepY < 0.01) break;
    }

    if (valid && Number.isFinite(ux) && Number.isFinite(uy)) {
      dxs.push(ux);
      dys.push(uy);
    }
  }

  if (dxs.length < 3) {
    return {
      medianDxPx: 0,
      medianDyPx: 0,
      deltaYawRad: 0,
      backgroundMotionDrift: 0,
      numTrackedPoints: dxs.length,
    };
  }

  const sortedX = [...dxs].sort((a, b) => a - b);
  const sortedY = [...dys].sort((a, b) => a - b);
  const medianDxPx = sortedX[Math.floor(sortedX.length / 2)];
  const medianDyPx = sortedY[Math.floor(sortedY.length / 2)];

  // MAD (median absolute deviation) measures non-rigid background motion (e.g., walking person / TV)
  const residuals = dxs.map((dx, i) => Math.hypot(dx - medianDxPx, dys[i] - medianDyPx)).sort((a, b) => a - b);
  const madPx = residuals[Math.floor(residuals.length / 2)];
  const backgroundMotionDrift = madPx / Math.max(1, width * 0.02);

  // Convert horizontal background pixel shift to camera yaw around cup
  // When camera orbits right (+Δψ), static distant background shifts left (-dx)
  const deltaYawRad = Math.atan2(-medianDxPx, Math.max(100, focalPx));

  return {
    medianDxPx,
    medianDyPx,
    deltaYawRad,
    backgroundMotionDrift,
    numTrackedPoints: dxs.length,
  };
}
