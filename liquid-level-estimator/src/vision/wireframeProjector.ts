import type { CameraPose, CupProfile } from '../types/models';
import { profileToFrustumParams } from '../types/models';
import { buildOrbitCameraPose, projectPoint } from './math3d';

export interface WireframeOptions {
  /** Optional scale multiplier for user pinch/slider match in Step B1 */
  scaleFactor?: number;
  /** Optional predicted liquid height (mm from z=0) to draw meniscus ellipse */
  waterlineHeightMm?: number;
  /** Show inner cavity and solid base floor */
  showInnerCavity?: boolean;
  /** Stroke color for outer silhouette */
  outerColor?: string;
}

/**
 * Project and draw the calibrated CupProfile wireframe onto a 2D canvas overlay
 * in real time using the current IMU pitch & roll (Step B1 & Step A3).
 */
export function drawCupWireframeOverlay(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  profile: CupProfile,
  pitchRad: number,
  rollRad: number,
  options?: WireframeOptions
): CameraPose {
  const frustum = profileToFrustumParams(profile);
  const scale = options?.scaleFactor ?? 1.0;
  const fx = Math.max(width, height) * 0.95;
  // Target cup occupying ~58% of frame height at scale = 1.0
  const targetPxH = height * 0.56 * scale;
  const cosP = Math.max(0.5, Math.cos(pitchRad));
  const distanceMm = (fx * frustum.heightMm * cosP) / Math.max(40, targetPxH);

  const pose = buildOrbitCameraPose({
    width,
    height,
    fx,
    distanceMm,
    targetZMm: frustum.heightMm * 0.5,
    pitchRad,
    rollRad,
    yawRad: 0,
  });

  const drawRing = (z: number, r: number, color: string, lineWidth: number, dashed = false) => {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    if (dashed) ctx.setLineDash([5, 4]);
    ctx.beginPath();
    const segs = 48;
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const [u, v] = projectPoint(pose, [r * Math.cos(a), r * Math.sin(a), z]);
      if (i === 0) ctx.moveTo(u, v);
      else ctx.lineTo(u, v);
    }
    ctx.stroke();
    ctx.restore();
  };

  const drawWalls = (
    z0: number,
    r0: number,
    z1: number,
    r1: number,
    color: string,
    lineWidth: number,
    dashed = false
  ) => {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    if (dashed) ctx.setLineDash([5, 4]);
    for (const sign of [-1, 1]) {
      const [u0, v0] = projectPoint(pose, [sign * r0, 0, z0]);
      const [u1, v1] = projectPoint(pose, [sign * r1, 0, z1]);
      ctx.beginPath();
      ctx.moveTo(u0, v0);
      ctx.lineTo(u1, v1);
      ctx.stroke();
    }
    ctx.restore();
  };

  const outerColor = options?.outerColor ?? 'rgba(56, 189, 248, 0.9)';
  const rOutTop = frustum.rOut0 + frustum.sOut * frustum.heightMm;
  const rInTop = frustum.rIn0 + frustum.sIn * (frustum.heightMm - frustum.zFloor);

  // Outer silhouette
  drawRing(frustum.heightMm, rOutTop, outerColor, 2.2);
  drawRing(0, frustum.rOut0, outerColor, 1.8, true);
  drawWalls(0, frustum.rOut0, frustum.heightMm, rOutTop, outerColor, 2.2);

  // Inner cavity + solid base floor z_floor
  if (options?.showInnerCavity) {
    drawRing(frustum.zFloor, frustum.rIn0, 'rgba(248, 113, 113, 0.85)', 1.6, true);
    drawWalls(
      frustum.zFloor,
      frustum.rIn0,
      frustum.heightMm,
      rInTop,
      'rgba(148, 163, 184, 0.65)',
      1.3,
      true
    );
  }

  // Optional waterline meniscus ellipse
  if (options?.waterlineHeightMm !== undefined) {
    const h = Math.max(frustum.zFloor, Math.min(frustum.heightMm, options.waterlineHeightMm));
    const rWater = frustum.rIn0 + frustum.sIn * (h - frustum.zFloor);
    drawRing(h, rWater, 'rgba(245, 158, 11, 0.95)', 2.4);
  }

  return pose;
}
