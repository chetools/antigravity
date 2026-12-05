import type { CameraPose, FrustumParams } from '../types/models';

export type Vec3 = [number, number, number];

export function vecAdd(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

export function vecSub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

export function vecScale(a: Vec3, s: number): Vec3 {
  return [a[0] * s, a[1] * s, a[2] * s];
}

export function vecDot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function vecCross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

export function vecLen(a: Vec3): number {
  return Math.hypot(a[0], a[1], a[2]);
}

export function vecNorm(a: Vec3): Vec3 {
  const l = Math.hypot(a[0], a[1], a[2]);
  if (l < 1e-12) return [0, 0, 1];
  return [a[0] / l, a[1] / l, a[2] / l];
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Analytic volume of a frustum from z = z0 to z = z1 (both >= zFloor) in mL (cm^3).
 * R_in(z) = rIn0 + sIn * (z - zFloor) in mm.
 */
export function frustumVolumeMl(
  rIn0: number,
  sIn: number,
  zFloor: number,
  z0: number,
  z1: number
): number {
  const a = Math.max(zFloor, z0);
  const b = Math.max(a, z1);
  const dz = b - a;
  if (dz <= 0) return 0;
  const rA = Math.max(0.1, rIn0 + sIn * (a - zFloor));
  const rB = Math.max(0.1, rIn0 + sIn * (b - zFloor));
  return ((Math.PI * dz) / 3) * (rA * rA + rA * rB + rB * rB) / 1000;
}

/**
 * Solve ray-frustum intersection for R(z) = rBase + slope * (z - zRef) for z in [zMin, zMax].
 * Returns nearest positive t > eps, or -1 if no hit.
 */
export function intersectFrustum(
  origin: Vec3,
  dir: Vec3,
  rBase: number,
  slope: number,
  zRef: number,
  zMin: number,
  zMax: number,
  eps = 1e-3
): number {
  const ox = origin[0];
  const oy = origin[1];
  const oz = origin[2] - zRef;
  const dx = dir[0];
  const dy = dir[1];
  const dz = dir[2];

  const r0 = rBase + slope * oz;
  const k = slope * dz;

  const A = dx * dx + dy * dy - k * k;
  const B = 2 * (ox * dx + oy * dy - r0 * k);
  const C = ox * ox + oy * oy - r0 * r0;

  let tBest = Infinity;

  if (Math.abs(A) < 1e-9) {
    if (Math.abs(B) > 1e-9) {
      const t = -C / B;
      if (t > eps) {
        const z = origin[2] + t * dz;
        if (z >= zMin && z <= zMax) tBest = t;
      }
    }
  } else {
    const disc = B * B - 4 * A * C;
    if (disc >= 0) {
      const sqrtDisc = Math.sqrt(disc);
      const t1 = (-B - sqrtDisc) / (2 * A);
      const t2 = (-B + sqrtDisc) / (2 * A);
      if (t1 > eps) {
        const z1 = origin[2] + t1 * dz;
        if (z1 >= zMin && z1 <= zMax && t1 < tBest) tBest = t1;
      }
      if (t2 > eps) {
        const z2 = origin[2] + t2 * dz;
        if (z2 >= zMin && z2 <= zMax && t2 < tBest) tBest = t2;
      }
    }
  }

  return Number.isFinite(tBest) ? tBest : -1;
}

/**
 * Outward unit normal of frustum R(z) = rBase + slope * (z - zRef) at point p.
 */
export function frustumOutwardNormal(p: Vec3, slope: number): Vec3 {
  const r = Math.hypot(p[0], p[1]);
  if (r < 1e-9) return [0, 0, -1];
  return vecNorm([p[0] / r, p[1] / r, -slope]);
}

/**
 * Build a CameraPose orbiting the cup axis (+z) at distance `distanceMm`,
 * looking at (0, 0, targetZMm), with downward pitch `pitchRad`, roll `rollRad`, and yaw `yawRad`.
 */
export function buildOrbitCameraPose(params: {
  width: number;
  height: number;
  fx: number;
  fy?: number;
  cx?: number;
  cy?: number;
  distanceMm: number;
  targetZMm: number;
  pitchRad: number;
  rollRad: number;
  yawRad: number;
  cupBboxPx?: [number, number, number, number];
}): CameraPose {
  const {
    width,
    height,
    fx,
    distanceMm,
    targetZMm,
    pitchRad,
    rollRad,
    yawRad,
  } = params;
  const fy = params.fy ?? fx;
  const cx = params.cx ?? width * 0.5;
  const cy = params.cy ?? height * 0.5;

  // Camera sits at azimuth yawRad, elevated by pitchRad above targetZMm
  const horiz = distanceMm * Math.cos(pitchRad);
  const vert = distanceMm * Math.sin(pitchRad);
  const origin: Vec3 = [
    horiz * Math.sin(yawRad),
    -horiz * Math.cos(yawRad),
    targetZMm + vert,
  ];

  const target: Vec3 = [0, 0, targetZMm];
  const forward = vecNorm(vecSub(target, origin));
  const worldUp: Vec3 = [0, 0, 1];
  const rawRight = vecNorm(vecCross(forward, worldUp));
  const rawDown = vecNorm(vecCross(forward, rawRight));

  // Apply horizon roll around forward axis
  const cr = Math.cos(rollRad);
  const sr = Math.sin(rollRad);
  const basisRight: Vec3 = vecAdd(vecScale(rawRight, cr), vecScale(rawDown, sr));
  const basisDown: Vec3 = vecAdd(vecScale(rawRight, -sr), vecScale(rawDown, cr));

  const bbox: [number, number, number, number] = params.cupBboxPx ?? [
    Math.round(width * 0.28),
    Math.round(height * 0.14),
    Math.round(width * 0.44),
    Math.round(height * 0.72),
  ];

  const stripW = Math.max(12, Math.round(bbox[2] * 0.25));
  const leftEnd = Math.max(4, bbox[0] - 4);
  const leftStart = Math.max(0, leftEnd - stripW);
  const rightStart = Math.min(width - 4, bbox[0] + bbox[2] + 4);
  const rightEnd = Math.min(width, rightStart + stripW);

  return {
    fx,
    fy,
    cx,
    cy,
    pitchRad,
    rollRad,
    yawRad,
    origin,
    basisRight,
    basisDown,
    basisForward: forward,
    cupBboxPx: bbox,
    flankBoundsPx: [leftStart, leftEnd, rightStart, rightEnd],
  };
}

/**
 * Project a 3D world point (mm) into 2D pixel coordinates (u, v) for a given CameraPose.
 */
export function projectPoint(pose: CameraPose, p: Vec3): [number, number, number] {
  const rel = vecSub(p, pose.origin);
  const xCam = vecDot(rel, pose.basisRight);
  const yCam = vecDot(rel, pose.basisDown);
  const zCam = vecDot(rel, pose.basisForward);
  if (zCam <= 1e-4) return [-9999, -9999, zCam];
  return [pose.cx + (pose.fx * xCam) / zCam, pose.cy + (pose.fy * yCam) / zCam, zCam];
}

/**
 * Generate primary world-space unit ray direction for pixel (u, v).
 */
export function pixelToRayDir(pose: CameraPose, u: number, v: number): Vec3 {
  const xn = (u - pose.cx) / pose.fx;
  const yn = (v - pose.cy) / pose.fy;
  return vecNorm([
    pose.basisRight[0] * xn + pose.basisDown[0] * yn + pose.basisForward[0],
    pose.basisRight[1] * xn + pose.basisDown[1] * yn + pose.basisForward[1],
    pose.basisRight[2] * xn + pose.basisDown[2] * yn + pose.basisForward[2],
  ]);
}

/**
 * Apply a pitch offset Δα (radians) around the camera's local right axis
 * for Pass 2 joint (h, Δα) refinement.
 */
export function applyPitchOffset(pose: CameraPose, deltaPitchRad: number): CameraPose {
  if (Math.abs(deltaPitchRad) < 1e-7) return pose;
  const c = Math.cos(deltaPitchRad);
  const s = Math.sin(deltaPitchRad);
  // Rotate basisForward and basisDown around basisRight
  const newForward = vecNorm(
    vecAdd(vecScale(pose.basisForward, c), vecScale(pose.basisDown, s))
  );
  const newDown = vecNorm(
    vecAdd(vecScale(pose.basisDown, c), vecScale(pose.basisForward, -s))
  );
  return {
    ...pose,
    pitchRad: pose.pitchRad + deltaPitchRad,
    basisForward: newForward,
    basisDown: newDown,
  };
}

/**
 * Compute tight 2D bounding box of the cup silhouette under a given CameraPose.
 */
export function projectCupBbox(
  pose: CameraPose,
  frustum: FrustumParams,
  width: number,
  height: number
): [number, number, number, number] {
  let minX = width;
  let minY = height;
  let maxX = 0;
  let maxY = 0;
  const zSamples = [0, frustum.heightMm * 0.5, frustum.heightMm];
  for (const z of zSamples) {
    const r = frustum.rOut0 + frustum.sOut * z;
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      const [u, v, zc] = projectPoint(pose, [r * Math.cos(a), r * Math.sin(a), z]);
      if (zc > 1) {
        minX = Math.min(minX, u);
        maxX = Math.max(maxX, u);
        minY = Math.min(minY, v);
        maxY = Math.max(maxY, v);
      }
    }
  }
  const x0 = clamp(Math.floor(minX), 0, width - 2);
  const y0 = clamp(Math.floor(minY), 0, height - 2);
  const x1 = clamp(Math.ceil(maxX), x0 + 2, width);
  const y1 = clamp(Math.ceil(maxY), y0 + 2, height);
  return [x0, y0, x1 - x0, y1 - y0];
}
