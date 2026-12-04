import type { CameraPose, CapturedKeyframe, CupProfile } from '../types/models';
import { profileToFrustumParams } from '../types/models';
import { buildOrbitCameraPose, clamp } from './math3d';
import { estimateBackgroundRelativeYaw } from './opticalFlow';
import { fitCupSilhouette } from './silhouette';

export interface PoseEstimationOutput {
  poses: CameraPose[];
  meanBackgroundMotionDrift: number;
  totalYawSpanDeg: number;
}

/**
 * Phase 2 Pose Estimation (Spec 6.3):
 * For each captured keyframe j:
 * 1. Initialize rotation from filtered IMU pitch α_j and roll γ_j.
 * 2. Fit outer silhouette edges against saved R_out(z) to recover distance & center alignment.
 * 3. Track background features outside cup mask (+15% margin) to recover relative yaw Δψ_j
 *    without compass drift.
 */
export function estimateKeyframePoses(
  keyframes: CapturedKeyframe[],
  profile: CupProfile,
  options?: {
    /** If keyframes already have trusted synthetic or externally refined yaw */
    useProvidedYaw?: boolean;
    /** Optional focal length override in pixels */
    focalPxOverride?: number;
  }
): PoseEstimationOutput {
  if (keyframes.length === 0) {
    return { poses: [], meanBackgroundMotionDrift: 0, totalYawSpanDeg: 0 };
  }

  const frustum = profileToFrustumParams(profile);
  const poses: CameraPose[] = [];
  let cumulativeYaw = keyframes[0].estimatedRelativeYawRad || 0;
  let driftSum = 0;
  let driftCount = 0;

  // Approximate iPhone wide camera vertical FOV ~56 deg -> fx ~ 0.92 * max(w, h)
  for (let i = 0; i < keyframes.length; i++) {
    const kf = keyframes[i];
    const fx = options?.focalPxOverride ?? Math.max(kf.width, kf.height) * 0.95;

    if (i > 0) {
      if (options?.useProvidedYaw) {
        cumulativeYaw = kf.estimatedRelativeYawRad;
      } else {
        const flow = estimateBackgroundRelativeYaw(
          keyframes[i - 1].rgba,
          kf.rgba,
          kf.width,
          kf.height,
          kf.cupBboxPx,
          fx
        );
        if (flow.numTrackedPoints >= 4 && Math.abs(flow.deltaYawRad) > 1e-4) {
          cumulativeYaw += flow.deltaYawRad;
        } else {
          cumulativeYaw = kf.estimatedRelativeYawRad;
        }
        driftSum += flow.backgroundMotionDrift;
        driftCount++;
      }
    }

    const sil = fitCupSilhouette(
      kf.rgba,
      kf.width,
      kf.height,
      kf.imuPitchRad,
      kf.cupBboxPx,
      false
    );

    // Recover camera-to-cup distance from apparent pixel height vs known cup heightMm
    const apparentCupH = Math.max(24, sil.bottomY - sil.topY);
    const cosPitch = Math.max(0.5, Math.cos(kf.imuPitchRad));
    const projectedHeightMm = frustum.heightMm * cosPitch;
    const distanceMm = clamp((fx * projectedHeightMm) / apparentCupH, frustum.heightMm * 1.4, frustum.heightMm * 6.5);

    const pose = buildOrbitCameraPose({
      width: kf.width,
      height: kf.height,
      fx,
      cx: sil.centerX,
      cy: 0.5 * (sil.topY + sil.bottomY),
      distanceMm,
      targetZMm: frustum.heightMm * 0.5,
      pitchRad: kf.imuPitchRad,
      rollRad: kf.imuRollRad,
      yawRad: cumulativeYaw,
      cupBboxPx: sil.bboxPx,
    });
    poses.push(pose);
  }

  const yaws = poses.map((p) => p.yawRad);
  const totalYawSpanDeg =
    yaws.length > 1 ? ((Math.max(...yaws) - Math.min(...yaws)) * 180) / Math.PI : 0;

  return {
    poses,
    meanBackgroundMotionDrift: driftCount > 0 ? driftSum / driftCount : 0,
    totalYawSpanDeg,
  };
}
