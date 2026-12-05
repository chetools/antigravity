import type {
  CalibrationLevelCapture,
  CapturedKeyframe,
  CupProfile,
  LiquidPreset,
  VolumeCurvePoint,
} from '../types/models';
import { computeSobelGradients, rgbaToLuma } from './imageOps';
import { clamp, frustumVolumeMl } from './math3d';
import { fitCupSilhouette } from './silhouette';

export interface CalibrationInput {
  cupName: string;
  liquidPreset: LiquidPreset;
  emptyWeightGrams: number;
  isTaredWithCup: boolean;
  rimDiameterMm: number | null;
  levels: CalibrationLevelCapture[]; // levels[0] is empty (0%), levels[1..K] are pours
}

/**
 * Step A2 Instant Sanity Check & Differential Waterline Extraction (Spec 6.2):
 * Compares a filled-cup keyframe against the empty-cup keyframe at matched pitch/yaw
 * on the stationary scale using gradient-difference maps to isolate the apparent
 * waterline height norm (0 = bottom contact plane, 1 = top rim).
 */
export function extractDifferentialWaterlineNorm(
  emptyFrame: CapturedKeyframe,
  filledFrame: CapturedKeyframe
): number {
  const w = Math.min(emptyFrame.width, filledFrame.width);
  const h = Math.min(emptyFrame.height, filledFrame.height);
  const luma0 = rgbaToLuma(emptyFrame.rgba, w, h);
  const lumaK = rgbaToLuma(filledFrame.rgba, w, h);
  const grad0 = computeSobelGradients(luma0, w, h);
  const gradK = computeSobelGradients(lumaK, w, h);

  const [bx, by, bw, bh] = emptyFrame.cupBboxPx;
  const x0 = clamp(Math.floor(bx + bw * 0.2), 2, w - 3);
  const x1 = clamp(Math.ceil(bx + bw * 0.8), x0 + 2, w - 3);
  const yTop = clamp(Math.floor(by + bh * 0.04), 2, h - 4);
  const yBot = clamp(Math.ceil(by + bh * 0.94), yTop + 4, h - 3);

  // Measure horizontal-edge change energy per row (meniscus introduces a strong new horizontal band)
  let bestY = Math.round(0.5 * (yTop + yBot));
  let bestScore = -1;
  const rowScores = new Float32Array(h);

  for (let y = yTop; y <= yBot; y++) {
    let diffGy = 0;
    let diffLuma = 0;
    const rowOff = y * w;
    for (let x = x0; x <= x1; x++) {
      const idx = rowOff + x;
      diffGy += Math.abs(Math.abs(gradK.gy[idx]) - Math.abs(grad0.gy[idx]));
      diffLuma += Math.abs(lumaK[idx] - luma0[idx]);
    }
    const span = Math.max(1, x1 - x0 + 1);
    rowScores[y] = (diffGy / span) * 1.8 + (diffLuma / span) * 0.6;
  }

  // Smooth vertically with a 5-row box kernel and pick strongest peak
  for (let y = yTop + 2; y <= yBot - 2; y++) {
    const s =
      (rowScores[y - 2] +
        rowScores[y - 1] +
        rowScores[y] +
        rowScores[y + 1] +
        rowScores[y + 2]) /
      5;
    if (s > bestScore) {
      bestScore = s;
      bestY = y;
    }
  }

  // Normalized height from bottom (0) to top (1)
  return clamp((yBot - bestY) / Math.max(1, yBot - yTop), 0.04, 0.98);
}

/**
 * Nelder-Mead simplex optimizer for 4D parameter vector [rIn0, sIn, zFloor, nGlass].
 */
function nelderMead(
  costFn: (x: number[]) => number,
  initial: number[],
  steps: number[],
  maxIter = 220
): { x: number[]; cost: number } {
  const n = initial.length;
  const simplex: Array<{ x: number[]; cost: number }> = [
    { x: [...initial], cost: costFn(initial) },
  ];
  for (let i = 0; i < n; i++) {
    const p = [...initial];
    p[i] += steps[i];
    simplex.push({ x: p, cost: costFn(p) });
  }

  for (let iter = 0; iter < maxIter; iter++) {
    simplex.sort((a, b) => a.cost - b.cost);
    if (simplex[n].cost - simplex[0].cost < 1e-7) break;

    const centroid = new Array<number>(n).fill(0);
    for (let i = 0; i < n; i++) {
      for (let d = 0; d < n; d++) centroid[d] += simplex[i].x[d];
    }
    for (let d = 0; d < n; d++) centroid[d] /= n;

    const worst = simplex[n];
    const reflectX = centroid.map((c, d) => c + (c - worst.x[d]));
    const reflectCost = costFn(reflectX);

    if (reflectCost < simplex[0].cost) {
      const expandX = centroid.map((c, d) => c + 2 * (reflectX[d] - c));
      const expandCost = costFn(expandX);
      simplex[n] = expandCost < reflectCost ? { x: expandX, cost: expandCost } : { x: reflectX, cost: reflectCost };
    } else if (reflectCost < simplex[n - 1].cost) {
      simplex[n] = { x: reflectX, cost: reflectCost };
    } else {
      const contractX = centroid.map((c, d) => c + 0.5 * (worst.x[d] - c));
      const contractCost = costFn(contractX);
      if (contractCost < worst.cost) {
        simplex[n] = { x: contractX, cost: contractCost };
      } else {
        for (let i = 1; i <= n; i++) {
          const shrunk = simplex[0].x.map((b, d) => b + 0.5 * (simplex[i].x[d] - b));
          simplex[i] = { x: shrunk, cost: costFn(shrunk) };
        }
      }
    }
  }

  simplex.sort((a, b) => a.cost - b.cost);
  return simplex[0];
}

/**
 * Invert frustum volume V(h) = ∫_{zFloor}^{h} π R_in(z)^2 dz to find height h (mm)
 * corresponding to cumulative volume V (mL). Uses bisection for monotonic stability.
 */
export function heightForVolumeMl(
  volumeMl: number,
  rIn0: number,
  sIn: number,
  zFloor: number,
  heightMm: number
): number {
  if (volumeMl <= 0) return zFloor;
  const maxVol = frustumVolumeMl(rIn0, sIn, zFloor, zFloor, heightMm);
  if (volumeMl >= maxVol) return heightMm;

  let lo = zFloor;
  let hi = heightMm;
  for (let i = 0; i < 32; i++) {
    const mid = 0.5 * (lo + hi);
    const v = frustumVolumeMl(rIn0, sIn, zFloor, zFloor, mid);
    if (v < volumeMl) lo = mid;
    else hi = mid;
  }
  return 0.5 * (lo + hi);
}

/**
 * Phase 1 Calibration Solver (Spec 6.2):
 * Fits R_out(z), R_in(z), z_floor, n_glass, and monotonic volume lookup curve h(m).
 */
export function solveCupCalibration(input: CalibrationInput): CupProfile {
  const emptyLevel = input.levels[0];
  const pourLevels = input.levels.slice(1).filter((l) => l.netLiquidGrams > 0);

  // 1. Fit outer profile from empty-cup keyframes (with metal-scale base clipping enabled)
  let sumAspect = 0;
  let sumTaper = 0;
  let fitCount = 0;
  if (emptyLevel && emptyLevel.keyframes.length > 0) {
    for (const kf of emptyLevel.keyframes) {
      const sil = fitCupSilhouette(
        kf.rgba,
        kf.width,
        kf.height,
        kf.imuPitchRad,
        kf.cupBboxPx,
        true
      );
      const cosP = Math.max(0.5, Math.cos(kf.imuPitchRad));
      const truePxH = Math.max(20, (sil.bottomY - sil.topY) / cosP);
      const topDiamPx = Math.max(12, sil.topRadiusPx * 2);
      const botDiamPx = Math.max(10, sil.bottomRadiusPx * 2);
      sumAspect += truePxH / topDiamPx;
      sumTaper += botDiamPx / topDiamPx;
      fitCount++;
    }
  }

  const aspectHOverTopD = fitCount > 0 ? clamp(sumAspect / fitCount, 0.9, 2.8) : 1.72;
  const taperBotOverTop = fitCount > 0 ? clamp(sumTaper / fitCount, 0.55, 1.05) : 0.74;

  // Determine absolute metric scale: exact if rimDiameterMm is provided, else derived from max pour volume
  const density = Math.max(0.5, input.liquidPreset.densityGPerMl);
  const maxPour = pourLevels[pourLevels.length - 1];
  const maxVolMl = maxPour ? maxPour.netLiquidGrams / density : 400;

  let rOutTopMm: number;
  if (input.rimDiameterMm && input.rimDiameterMm > 20) {
    rOutTopMm = input.rimDiameterMm * 0.5;
  } else {
    // Estimate outer top radius from max volume and aspect ratio assuming ~90% fill at max pour
    const approxInnerRatio = 0.92;
    const avgRadiusRatio = 0.5 * (1 + taperBotOverTop) * approxInnerRatio;
    const denom = Math.PI * avgRadiusRatio * avgRadiusRatio * (2 * aspectHOverTopD * 0.85);
    const estR = Math.cbrt((maxVolMl * 1000) / Math.max(0.1, denom));
    rOutTopMm = clamp(estR, 24, 65);
  }

  const heightMm = clamp(rOutTopMm * 2 * aspectHOverTopD, 60, 260);
  const rOut0Mm = clamp(rOutTopMm * taperBotOverTop, 16, rOutTopMm * 1.05);
  const sOut = (rOutTopMm - rOut0Mm) / heightMm;

  // 2. Collect observed apparent waterline heights for each pour level
  const observations: Array<{ volMl: number; observedHeightMm: number }> = [];
  const emptyRefFrame = emptyLevel?.keyframes[Math.floor((emptyLevel.keyframes.length || 1) / 2)];

  for (const lvl of pourLevels) {
    let normH = lvl.previewWaterlineNorm;
    if (normH === undefined) {
      if (emptyRefFrame && lvl.keyframes.length > 0) {
        const midKf = lvl.keyframes[Math.floor(lvl.keyframes.length / 2)];
        normH = extractDifferentialWaterlineNorm(emptyRefFrame, midKf);
      } else {
        normH = clamp(lvl.targetFillHintPercent / 100, 0.08, 0.96);
      }
    }
    observations.push({
      volMl: lvl.netLiquidGrams / density,
      observedHeightMm: clamp(normH * heightMm, 5, heightMm - 1),
    });
  }

  // 3. Simultaneously optimize (rIn0, sIn, zFloor, nGlass) via Nelder-Mead
  const initWall = clamp(rOut0Mm * 0.08, 1.8, 5.0);
  const initRIn0 = Math.max(10, rOut0Mm - initWall);
  const initSIn = sOut;
  const initZFloor = clamp(heightMm * 0.09, 4, 24);
  const initNGlass = 1.51;

  const costFn = (params: number[]): number => {
    const [rIn0, sIn, zFloor, nGlass] = params;
    // Physical feasibility penalties
    let penalty = 0;
    if (zFloor < 2 || zFloor > heightMm * 0.3) penalty += 1e4 * (Math.abs(zFloor - initZFloor) + 1);
    if (nGlass < 1.45 || nGlass > 1.56) penalty += 1e4 * (Math.abs(nGlass - 1.5) + 1);
    const rOutAtFloor = rOut0Mm + sOut * clamp(zFloor, 0, heightMm);
    const rInTop = rIn0 + sIn * Math.max(1, heightMm - zFloor);
    if (rIn0 < 8 || rIn0 > rOutAtFloor - 1.0) penalty += 1e4 * (Math.abs(rIn0 - initRIn0) + 1);
    if (rInTop < 8 || rInTop > rOutTopMm - 1.0) penalty += 1e4 * (Math.abs(rInTop - (rOutTopMm - 2.5)) + 1);
    if (penalty > 0) return penalty;

    let errSum = 0;
    for (const obs of observations) {
      // Apparent height shifts slightly due to wall refraction (~(nGlass - 1) * wall thickness)
      const wallThickness = Math.max(1.2, rOutAtFloor - rIn0);
      const refractiveBiasMm = (nGlass - 1.5) * wallThickness * 0.6;
      const predVol = frustumVolumeMl(
        rIn0,
        sIn,
        zFloor,
        zFloor,
        obs.observedHeightMm - refractiveBiasMm
      );
      const volErr = (predVol - obs.volMl) / Math.max(15, obs.volMl);
      const predH = heightForVolumeMl(obs.volMl, rIn0, sIn, zFloor, heightMm) + refractiveBiasMm;
      const hErr = (predH - obs.observedHeightMm) / heightMm;
      errSum += volErr * volErr * 2.0 + hErr * hErr * 8.0;
    }

    // Mild regularization toward typical soda-lime glass n ~ 1.51 and uniform wall thickness
    const regN = (nGlass - 1.51) * (nGlass - 1.51) * 0.25;
    const regSlope = (sIn - sOut) * (sIn - sOut) * 1.5;
    return errSum + regN + regSlope;
  };

  const solved =
    observations.length >= 2
      ? nelderMead(costFn, [initRIn0, initSIn, initZFloor, initNGlass], [2.5, 0.02, 3.0, 0.02])
      : { x: [initRIn0, initSIn, initZFloor, initNGlass], cost: 0 };

  const rIn0 = clamp(solved.x[0], 10, rOut0Mm - 1.2);
  const zFloor = clamp(solved.x[2], 3, heightMm * 0.28);
  const maxFillHeightMm = Math.max(20, heightMm - zFloor);
  const maxRInTop = rOutTopMm - 1.2;
  const rawRInTop = rIn0 + solved.x[1] * maxFillHeightMm;
  const rInTop = clamp(rawRInTop, 10, maxRInTop);
  const sIn = (rInTop - rIn0) / maxFillHeightMm;
  const nGlass = clamp(solved.x[3], 1.45, 1.56);

  // 4. Compute RMS residuals for verification card
  let sumSqVol = 0;
  let sumSqH = 0;
  for (const obs of observations) {
    const predVol = frustumVolumeMl(rIn0, sIn, zFloor, zFloor, obs.observedHeightMm);
    const predH = heightForVolumeMl(obs.volMl, rIn0, sIn, zFloor, heightMm);
    sumSqVol += (predVol - obs.volMl) ** 2;
    sumSqH += (predH - obs.observedHeightMm) ** 2;
  }
  const rmsVolumeResidualMl =
    observations.length > 0 ? Math.sqrt(sumSqVol / observations.length) : 0;
  const rmsHeightResidualMm =
    observations.length > 0 ? Math.sqrt(sumSqH / observations.length) : 0;

  const relHeightErr = rmsHeightResidualMm / heightMm;
  const quality: 'Good' | 'Fair' | 'Retake Suggested' =
    relHeightErr <= 0.045 ? 'Good' : relHeightErr <= 0.09 ? 'Fair' : 'Retake Suggested';

  // 5. Sample 16 axial knots and monotonic volumeCurve (0%..100%)
  const knots = 16;
  const axialKnotsNorm: number[] = [];
  const outerRadiusMm: number[] = [];
  const innerRadiusMm: number[] = [];
  for (let i = 0; i < knots; i++) {
    const t = i / (knots - 1);
    const z = t * heightMm;
    axialKnotsNorm.push(Number(t.toFixed(4)));
    outerRadiusMm.push(Number((rOut0Mm + sOut * z).toFixed(2)));
    const zIn = Math.max(0, z - zFloor);
    innerRadiusMm.push(Number((rIn0 + sIn * zIn).toFixed(2)));
  }

  const volumeCurve: VolumeCurvePoint[] = [];
  const steps = 21;
  for (let i = 0; i < steps; i++) {
    const fillPercent = (i / (steps - 1)) * 100;
    const hMm = zFloor + (fillPercent / 100) * maxFillHeightMm;
    const volMl = frustumVolumeMl(rIn0, sIn, zFloor, zFloor, hMm);
    volumeCurve.push({
      fillPercent: Number(fillPercent.toFixed(1)),
      heightMm: Number(hMm.toFixed(2)),
      volumeMl: Number(volMl.toFixed(2)),
      massGrams: Number((volMl * density).toFixed(2)),
    });
  }

  return {
    id: typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `cup-${Date.now()}`,
    name: input.cupName.trim() || 'Calibrated Glass',
    createdAtIso: new Date().toISOString(),
    liquidPreset: input.liquidPreset,
    glassRefractiveIndex: Number(nGlass.toFixed(3)),
    emptyWeightGrams: input.emptyWeightGrams,
    isTaredWithCup: input.isTaredWithCup,
    rimDiameterMm: input.rimDiameterMm,
    heightMm: Number(heightMm.toFixed(1)),
    innerFloorHeightMm: Number(zFloor.toFixed(1)),
    maxFillHeightMm: Number(maxFillHeightMm.toFixed(1)),
    axialKnotsNorm,
    outerRadiusMm,
    innerRadiusMm,
    volumeCurve,
    calibrationDiagnostics: {
      numLevelsCaptured: observations.length,
      rmsVolumeResidualMl: Number(rmsVolumeResidualMl.toFixed(2)),
      rmsHeightResidualMm: Number(rmsHeightResidualMm.toFixed(2)),
      quality,
    },
  };
}
