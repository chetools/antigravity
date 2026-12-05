import type {
  AdaptiveWeights,
  CameraPose,
  CapturedKeyframe,
  ConfidenceLevel,
  CupProfile,
  GpuBackend,
  InferenceResult,
  ScoreSample,
} from '../types/models';
import { interpolateVolumeCurve, profileToFrustumParams } from '../types/models';
import { computeFlankingTextureVariance } from '../vision/imageOps';
import { applyPitchOffset, clamp } from '../vision/math3d';
import { estimateKeyframePoses } from '../vision/poseEstimator';
import { detectGpuCapabilities } from './capabilities';
import { evaluateHypothesisCpu, precomputeViewData } from './cpuReference';
import { WebGl2FallbackEngine } from './webgl2Fallback';
import type { GpuHypothesisInput } from './webgpuEngine';
import { WebGpuRayTraceEngine } from './webgpuEngine';

const webgpuEngine = new WebGpuRayTraceEngine();
const webgl2Engine = new WebGl2FallbackEngine();

/**
 * Automatic Adaptive Weighting (Spec 6.5 & Section 8 Edge Cases):
 * - High background texture + static scene -> balanced multi-view + flank flip + TIR
 * - Blank uniform wall (low σ²_bg) -> downweight flank flip, emphasize TIR & meniscus
 * - Moving background mid-sweep (high δ_bg) -> downweight multi-view, rely on single-frame flip + TIR
 */
export function computeAdaptiveWeights(
  bgTextureVariance: number,
  bgMotionDrift: number,
  numViews: number
): AdaptiveWeights {
  const hasMultiView = numViews > 1;
  const lowTexture = bgTextureVariance < 0.0045;
  const highMotion = bgMotionDrift > 1.2;

  let wMv = hasMultiView ? 0.32 : 0.0;
  let wFlip = 0.34;
  let wTir = 0.34;
  let sceneHint = 'Balanced multi-view, cylindrical lens flip & TIR scoring.';

  if (lowTexture) {
    wFlip = 0.08;
    wMv = hasMultiView ? 0.22 : 0.0;
    wTir = 1.0 - wFlip - wMv;
    sceneHint = 'Low-contrast background detected — shifted weight to TIR & meniscus edges.';
  } else if (highMotion) {
    wMv = 0.05;
    wFlip = 0.45;
    wTir = 0.5;
    sceneHint = 'Background motion detected mid-sweep — downweighted multi-view matching.';
  } else if (!hasMultiView) {
    wMv = 0.0;
    wFlip = 0.46;
    wTir = 0.54;
    sceneHint = 'Single-angle mode — using flanking lens inversion & TIR meniscus alignment.';
  }

  return {
    wMv,
    wFlip,
    wTir,
    bgTextureVariance,
    bgMotionDrift,
    sceneHint,
  };
}

export interface RunInferenceOptions {
  /** Force a specific backend (useful for testing & Synthetic Test Bench comparison) */
  forceBackend?: GpuBackend;
  /** Optional pre-estimated poses (e.g., from synthetic test bench) */
  posesOverride?: CameraPose[];
  /** Trust keyframe yaw values directly */
  useProvidedYaw?: boolean;
  /** Optional focal length override */
  focalPxOverride?: number;
}

/**
 * End-to-end Phase 2 Two-Pass Reverse Ray-Tracing Inference (Spec Section 7.2):
 *   Pass 1: Exhaustive Coarse Sweep (50 heights, 2% increments)
 *   Pass 2: Joint Local Refinement (13 fine heights × 5 pitch offsets Δα ∈ {-2°..+2°} = 65 hypotheses)
 *   Post:   Parabolic sub-step interpolation + CupProfile.volumeCurve mapping + confidence badge.
 */
export async function runLiquidLevelInference(
  keyframes: CapturedKeyframe[],
  profile: CupProfile,
  options?: RunInferenceOptions
): Promise<InferenceResult> {
  const tStart = performance.now();
  if (keyframes.length === 0) {
    throw new Error('At least one keyframe is required for inference.');
  }

  const frustum = profileToFrustumParams(profile);
  const warnings: string[] = [];

  // 1. Estimate per-keyframe poses
  let poses: CameraPose[];
  let bgMotionDrift = 0;
  if (options?.posesOverride && options.posesOverride.length === keyframes.length) {
    poses = options.posesOverride;
  } else {
    const poseOut = estimateKeyframePoses(keyframes, profile, {
      useProvidedYaw: options?.useProvidedYaw,
      focalPxOverride: options?.focalPxOverride,
    });
    poses = poseOut.poses;
    bgMotionDrift = poseOut.meanBackgroundMotionDrift;
    if (keyframes.length > 1 && poseOut.totalYawSpanDeg < 12) {
      warnings.push('Narrow sweep arc detected; a 40°–60° pan improves multi-view confidence.');
    }
  }

  const views = precomputeViewData(keyframes, poses);
  const primary = views[0];

  // 2. Compute flanking background texture variance σ²_bg & adaptive weights
  const [ , by, , bh ] = primary.pose.cupBboxPx;
  const bgTextureVariance = computeFlankingTextureVariance(
    primary.luma,
    primary.width,
    primary.height,
    primary.pose.flankBoundsPx,
    by,
    by + bh
  );
  const adaptiveWeights = computeAdaptiveWeights(
    bgTextureVariance,
    bgMotionDrift,
    views.length
  );

  if (bgMotionDrift > 1.2) {
    warnings.push('Moving background detected during sweep; switched to single-frame weighting.');
  }
  if (bgTextureVariance < 0.0045) {
    warnings.push('Uniform background wall detected; relying primarily on TIR & meniscus contrast.');
  }

  // 3. Select GPU backend
  const caps = await detectGpuCapabilities();
  let activeBackend: GpuBackend = options?.forceBackend ?? caps.preferredBackend;

  const usableH = Math.max(1, frustum.heightMm - frustum.zFloor);

  // Build Pass 1: 50 coarse heights (0% to 98% in 2% increments, including explicit EMPTY at 0%)
  const numCoarse = 50;
  const coarseInputs: GpuHypothesisInput[] = [];
  for (let i = 0; i < numCoarse; i++) {
    const fillPct = (i / (numCoarse - 1)) * 100;
    coarseInputs.push({
      heightMm: frustum.zFloor + (fillPct / 100) * usableH,
      deltaPitchRad: 0,
    });
  }

  const evaluateHypotheses = async (
    hyps: GpuHypothesisInput[],
    cpuStride: number
  ): Promise<ScoreSample[]> => {
    // Try WebGPU if selected
    if (activeBackend === 'WebGPU') {
      const gpuOut = await webgpuEngine.evaluateBatch(views, frustum, adaptiveWeights, hyps);
      if (gpuOut && gpuOut.length === hyps.length) {
        return hyps.map((h, i) => ({
          fillPercent: ((h.heightMm - frustum.zFloor) / usableH) * 100,
          heightMm: h.heightMm,
          totalScore: gpuOut[i].totalScore,
          mvScore: 0,
          flipScore: gpuOut[i].flipScore,
          tirScore: gpuOut[i].tirScore,
        }));
      }
      activeBackend = caps.hasWebGL2 ? 'WebGL2 Fallback' : 'CPU Reference';
    }

    // Try WebGL2 fallback if selected
    if (activeBackend === 'WebGL2 Fallback') {
      const glOut = webgl2Engine.evaluateBatch(views, frustum, adaptiveWeights, hyps);
      if (glOut && glOut.length === hyps.length) {
        return hyps.map((h, i) => ({
          fillPercent: ((h.heightMm - frustum.zFloor) / usableH) * 100,
          heightMm: h.heightMm,
          totalScore: glOut[i].totalScore,
          mvScore: 0,
          flipScore: glOut[i].flipScore,
          tirScore: glOut[i].tirScore,
        }));
      }
      activeBackend = 'CPU Reference';
    }

    // Exact CPU reference
    return hyps.map((h) => {
      const s = evaluateHypothesisCpu(
        views,
        frustum,
        adaptiveWeights,
        h.heightMm,
        h.deltaPitchRad,
        cpuStride
      );
      return {
        fillPercent: ((h.heightMm - frustum.zFloor) / usableH) * 100,
        heightMm: h.heightMm,
        totalScore: s.totalScore,
        mvScore: s.mvScore,
        flipScore: s.flipScore,
        tirScore: s.tirScore,
      };
    });
  };

  // Execute Pass 1
  const coarseCurve = await evaluateHypotheses(coarseInputs, 3);
  let bestCoarseIdx = 0;
  for (let i = 1; i < coarseCurve.length; i++) {
    if (coarseCurve[i].totalScore > coarseCurve[bestCoarseIdx].totalScore) {
      bestCoarseIdx = i;
    }
  }
  const coarseWinnerFill = coarseCurve[bestCoarseIdx].fillPercent;

  // Execute Pass 2: 13 fine height steps (h_coarse ± 3% in 0.5% steps) × 5 pitch offsets (-2°..+2°) = 65 hypotheses
  const pitchOffsetsDeg = [-2, -1, 0, 1, 2];
  const fineInputs: GpuHypothesisInput[] = [];
  const fineMeta: Array<{ fillPercent: number; pitchOffsetDeg: number }> = [];

  for (const dPitchDeg of pitchOffsetsDeg) {
    const dPitchRad = (dPitchDeg * Math.PI) / 180;
    for (let step = -6; step <= 6; step++) {
      const fillPct = clamp(coarseWinnerFill + step * 0.5, 0, 100);
      fineInputs.push({
        heightMm: frustum.zFloor + (fillPct / 100) * usableH,
        deltaPitchRad: dPitchRad,
      });
      fineMeta.push({ fillPercent: fillPct, pitchOffsetDeg: dPitchDeg });
    }
  }

  const fineResults = await evaluateHypotheses(fineInputs, 2);

  let bestFineIdx = 0;
  for (let i = 1; i < fineResults.length; i++) {
    if (fineResults[i].totalScore > fineResults[bestFineIdx].totalScore) {
      bestFineIdx = i;
    }
  }

  const winnerPitchOffsetDeg = fineMeta[bestFineIdx].pitchOffsetDeg;
  let refinedFillPercent = fineMeta[bestFineIdx].fillPercent;

  // Sub-step parabolic interpolation along height axis at the winning pitch slice
  const sliceIdx = bestFineIdx % 13;
  if (sliceIdx > 0 && sliceIdx < 12) {
    const sL = fineResults[bestFineIdx - 1].totalScore;
    const sC = fineResults[bestFineIdx].totalScore;
    const sR = fineResults[bestFineIdx + 1].totalScore;
    const denom = 2 * (sL - 2 * sC + sR);
    if (Math.abs(denom) > 1e-6 && sC >= sL && sC >= sR) {
      const deltaSteps = clamp((sL - sR) / denom, -0.5, 0.5);
      refinedFillPercent = clamp(refinedFillPercent + deltaSteps * 0.5, 0, 100);
    }
  }

  const isEmptyDetected = refinedFillPercent < 3.5;
  const finalFillPercent = isEmptyDetected ? 0 : refinedFillPercent;
  const finalHeightMm = frustum.zFloor + (finalFillPercent / 100) * usableH;

  // Peak prominence & confidence estimation
  const scores = coarseCurve.map((c) => c.totalScore);
  const maxS = Math.max(...scores);
  const sorted = [...scores].sort((a, b) => a - b);
  const medianS = sorted[Math.floor(sorted.length / 2)];
  const p75 = sorted[Math.floor(sorted.length * 0.75)];
  const spread = Math.max(0.05, p75 - sorted[Math.floor(sorted.length * 0.25)]);
  const prominence = (maxS - medianS) / spread;
  const viewBonus = views.length >= 4 ? 0.15 : views.length > 1 ? 0.07 : -0.1;
  const confidenceScore = clamp(prominence / 4.2 + viewBonus, 0.15, 0.99);

  let confidence: ConfidenceLevel = 'Medium';
  let uncertaintyPercent = 4.5;
  if (confidenceScore >= 0.72) {
    confidence = 'High';
    uncertaintyPercent = views.length > 1 ? 2.5 : 4.0;
  } else if (confidenceScore < 0.45) {
    confidence = 'Low';
    uncertaintyPercent = 7.5;
  }

  const mapped = interpolateVolumeCurve(profile, finalHeightMm);
  const bestPose = applyPitchOffset(
    primary.pose,
    (winnerPitchOffsetDeg * Math.PI) / 180
  );

  return {
    backend: activeBackend,
    fillPercent: Number(finalFillPercent.toFixed(1)),
    heightMm: Number(finalHeightMm.toFixed(2)),
    massGrams: Number(mapped.massGrams.toFixed(1)),
    volumeMl: Number(mapped.volumeMl.toFixed(1)),
    pitchOffsetDeg: winnerPitchOffsetDeg,
    confidence,
    confidenceScore: Number(confidenceScore.toFixed(2)),
    uncertaintyPercent,
    isEmptyDetected,
    latencyMs: Number((performance.now() - tStart).toFixed(1)),
    adaptiveWeights,
    coarseCurve,
    bestPose,
    warnings,
  };
}
