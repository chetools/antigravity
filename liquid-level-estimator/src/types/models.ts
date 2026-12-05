export interface LiquidPreset {
  name: string; // e.g., "Water"
  refractiveIndex: number; // Default 1.333
  densityGPerMl: number; // Default 1.000
}

export const LIQUID_PRESETS: LiquidPreset[] = [
  { name: 'Water', refractiveIndex: 1.333, densityGPerMl: 1.0 },
  { name: 'Sparkling / Soda', refractiveIndex: 1.335, densityGPerMl: 1.01 },
  { name: 'White Wine / Clear Spirits', refractiveIndex: 1.344, densityGPerMl: 0.99 },
  { name: 'Sugar Syrup (20%)', refractiveIndex: 1.364, densityGPerMl: 1.08 },
  { name: 'Vegetable Oil', refractiveIndex: 1.47, densityGPerMl: 0.92 },
];

export interface VolumeCurvePoint {
  fillPercent: number; // 0 to 100
  heightMm: number; // h from outer base z = 0
  volumeMl: number; // Cumulative liquid volume
  massGrams: number; // Cumulative liquid mass
}

export interface CupProfile {
  id: string; // UUID
  name: string;
  createdAtIso: string;

  // Physical & optical constants
  liquidPreset: LiquidPreset;
  glassRefractiveIndex: number; // Solved/default ~1.50 (bounds: 1.45 to 1.56)
  emptyWeightGrams: number; // m_0
  isTaredWithCup: boolean; // True if user tared the empty cup on the scale
  rimDiameterMm: number | null; // User-provided metric anchor (optional)

  // Normalized & metric axial geometry (z = 0 at outer base contact plane, z = heightMm at rim)
  heightMm: number; // Metric height (exact if rimDiameterMm given, else derived from volume)
  innerFloorHeightMm: number; // z_floor: thickness of solid glass base
  maxFillHeightMm: number; // Usable interior height (heightMm - innerFloorHeightMm)

  // Piecewise linear or polynomial profile sampled at N axial knots (N = 16 from z=0 to z=heightMm)
  axialKnotsNorm: number[]; // [0.0, ..., 1.0]
  outerRadiusMm: number[]; // R_out(z)
  innerRadiusMm: number[]; // R_in(z)

  // Monotonic calibration lookup table for direct mass/volume reporting
  volumeCurve: VolumeCurvePoint[];

  calibrationDiagnostics: {
    numLevelsCaptured: number;
    rmsVolumeResidualMl: number;
    rmsHeightResidualMm: number;
    quality: 'Good' | 'Fair' | 'Retake Suggested';
  };
}

export interface CapturedKeyframe {
  frameIndex: number;
  timestampMs: number;
  width: number; // Cropped ROI width (e.g., 512)
  height: number; // Cropped ROI height (e.g., 384)
  cupBboxPx: [number, number, number, number]; // [x, y, w, h] inside cropped frame
  imuPitchRad: number; // Gravity-referenced downward camera pitch (positive downward)
  imuRollRad: number; // Gravity-referenced horizon roll
  estimatedRelativeYawRad: number; // Refined via background visual tracking
  sharpnessScore: number; // Laplacian variance
  /** RGBA pixel buffer (width * height * 4). Released after GPU upload / inference. */
  rgba: Uint8ClampedArray;
  /** Optional ImageBitmap for zero-copy upload; closed immediately after upload. */
  imageBitmap?: ImageBitmap | null;
}

export interface FrustumParams {
  rOut0: number; // Outer radius at z = 0 (mm)
  sOut: number; // dR_out / dz
  rIn0: number; // Inner radius at z = z_floor (mm)
  sIn: number; // dR_in / dz
  zFloor: number; // Solid glass floor height (mm)
  heightMm: number; // Total outer height H (mm)
  nGlass: number; // Glass refractive index
  nLiquid: number; // Liquid refractive index
}

export interface CameraPose {
  /** Intrinsic focal length in cropped ROI pixels */
  fx: number;
  fy: number;
  cx: number;
  cy: number;
  /** Downward pitch (rad), horizon roll (rad), yaw around cup +z axis (rad) */
  pitchRad: number;
  rollRad: number;
  yawRad: number;
  /** Camera center in cup coordinates (mm) */
  origin: [number, number, number];
  /** Columns of R^T (camera-to-world basis vectors: right, down, forward) */
  basisRight: [number, number, number];
  basisDown: [number, number, number];
  basisForward: [number, number, number];
  /** Cup ROI bounds [x, y, w, h] in cropped frame */
  cupBboxPx: [number, number, number, number];
  /** Flanking strip x-bounds [leftStart, leftEnd, rightStart, rightEnd] */
  flankBoundsPx: [number, number, number, number];
}

export type GpuBackend = 'WebGPU' | 'WebGL2 Fallback' | 'CPU Reference';

export interface AdaptiveWeights {
  wMv: number;
  wFlip: number;
  wTir: number;
  bgTextureVariance: number;
  bgMotionDrift: number;
  sceneHint: string;
}

export type ConfidenceLevel = 'High' | 'Medium' | 'Low';

export interface ScoreSample {
  fillPercent: number;
  heightMm: number;
  totalScore: number;
  mvScore: number;
  flipScore: number;
  tirScore: number;
}

export interface InferenceResult {
  backend: GpuBackend;
  fillPercent: number; // 0 to 100
  heightMm: number; // z from outer base
  massGrams: number;
  volumeMl: number;
  pitchOffsetDeg: number; // Refined Δα from Pass 2
  confidence: ConfidenceLevel;
  confidenceScore: number; // 0..1
  uncertaintyPercent: number; // ±% band
  isEmptyDetected: boolean;
  latencyMs: number;
  adaptiveWeights: AdaptiveWeights;
  coarseCurve: ScoreSample[];
  bestPose: CameraPose;
  warnings: string[];
}

export interface CalibrationLevelCapture {
  levelIndex: number; // 0 = empty, 1..N = pours
  targetFillHintPercent: number;
  scaleReadingGrams: number;
  netLiquidGrams: number;
  keyframes: CapturedKeyframe[];
  previewWaterlineNorm?: number; // 0..1 normalized cup height from instant sanity check
}

export interface DebugBundle {
  exportedAtIso: string;
  appVersion: string;
  profile: CupProfile;
  levelsSummary: Array<{
    levelIndex: number;
    scaleReadingGrams: number;
    netLiquidGrams: number;
    numKeyframes: number;
    previewWaterlineNorm?: number;
    meanPitchDeg: number;
    meanSharpness: number;
  }>;
}

export const ZONE_NONE = 0;
export const ZONE_AIR = 1;
export const ZONE_LIQUID = 2;
export const ZONE_TIR_BAND = 3;
export const ZONE_MENISCUS_EDGE = 4;
export const ZONE_SOLID_BASE = 5;

export function profileToFrustumParams(profile: CupProfile): FrustumParams {
  const n = profile.outerRadiusMm.length;
  const rOut0 = profile.outerRadiusMm[0] ?? 32;
  const rOutTop = profile.outerRadiusMm[n - 1] ?? rOut0;
  const sOut = profile.heightMm > 0 ? (rOutTop - rOut0) / profile.heightMm : 0;

  // Inner radius at z = zFloor and z = H
  const floorNorm = Math.min(0.95, Math.max(0, profile.innerFloorHeightMm / Math.max(1, profile.heightMm)));
  const floorIdx = Math.min(n - 1, Math.round(floorNorm * (n - 1)));
  const rIn0 = profile.innerRadiusMm[floorIdx] ?? Math.max(5, rOut0 - 3);
  const rInTop = profile.innerRadiusMm[n - 1] ?? Math.max(5, rOutTop - 2.5);
  const usableH = Math.max(1, profile.heightMm - profile.innerFloorHeightMm);
  const sIn = (rInTop - rIn0) / usableH;

  return {
    rOut0,
    sOut,
    rIn0,
    sIn,
    zFloor: profile.innerFloorHeightMm,
    heightMm: profile.heightMm,
    nGlass: profile.glassRefractiveIndex,
    nLiquid: profile.liquidPreset.refractiveIndex,
  };
}

export function interpolateVolumeCurve(
  profile: CupProfile,
  heightMm: number
): { fillPercent: number; volumeMl: number; massGrams: number } {
  const curve = profile.volumeCurve;
  if (curve.length === 0) {
    const usable = Math.max(1, profile.maxFillHeightMm);
    const fill = Math.max(0, Math.min(100, ((heightMm - profile.innerFloorHeightMm) / usable) * 100));
    return { fillPercent: fill, volumeMl: 0, massGrams: 0 };
  }
  if (heightMm <= curve[0].heightMm) {
    return {
      fillPercent: curve[0].fillPercent,
      volumeMl: curve[0].volumeMl,
      massGrams: curve[0].massGrams,
    };
  }
  const last = curve[curve.length - 1];
  if (heightMm >= last.heightMm) {
    return {
      fillPercent: last.fillPercent,
      volumeMl: last.volumeMl,
      massGrams: last.massGrams,
    };
  }
  for (let i = 0; i < curve.length - 1; i++) {
    const a = curve[i];
    const b = curve[i + 1];
    if (heightMm >= a.heightMm && heightMm <= b.heightMm) {
      const span = Math.max(1e-6, b.heightMm - a.heightMm);
      const t = (heightMm - a.heightMm) / span;
      return {
        fillPercent: a.fillPercent + t * (b.fillPercent - a.fillPercent),
        volumeMl: a.volumeMl + t * (b.volumeMl - a.volumeMl),
        massGrams: a.massGrams + t * (b.massGrams - a.massGrams),
      };
    }
  }
  return { fillPercent: last.fillPercent, volumeMl: last.volumeMl, massGrams: last.massGrams };
}
