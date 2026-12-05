import type {
  AdaptiveWeights,
  CameraPose,
  CapturedKeyframe,
  FrustumParams,
} from '../types/models';
import {
  ZONE_AIR,
  ZONE_LIQUID,
  ZONE_MENISCUS_EDGE,
  ZONE_NONE,
  ZONE_SOLID_BASE,
  ZONE_TIR_BAND,
} from '../types/models';
import {
  computeSobelGradients,
  computeZncc,
  rgbaToLuma,
  sampleBilinear,
} from '../vision/imageOps';
import type { Vec3 } from '../vision/math3d';
import {
  applyPitchOffset,
  clamp,
  frustumOutwardNormal,
  intersectFrustum,
  pixelToRayDir,
  projectPoint,
  vecAdd,
  vecDot,
  vecNorm,
  vecScale,
} from '../vision/math3d';

export interface RayTraceHitResult {
  zone: number;
  fresnelWeight: number;
  exitOrigin: Vec3;
  exitDir: Vec3;
}

export interface RefractStep {
  dir: Vec3;
  isTir: boolean;
}

/**
 * Vector Snell's Law refraction (Spec 6.4):
 * η = n1 / n2, k = 1 - η² (1 - c1²).
 * If k < 0 -> Total Internal Reflection (TIR).
 */
export function snellRefract(d: Vec3, nIn: Vec3, eta: number): RefractStep {
  let n = nIn;
  let c1 = -vecDot(d, n);
  if (c1 < 0) {
    n = [-n[0], -n[1], -n[2]];
    c1 = -c1;
  }
  const k = 1 - eta * eta * (1 - c1 * c1);
  if (k < 0) {
    // Total Internal Reflection
    return {
      dir: vecNorm(vecAdd(d, vecScale(n, 2 * c1))),
      isTir: true,
    };
  }
  const factor = eta * c1 - Math.sqrt(k);
  return {
    dir: vecNorm(vecAdd(vecScale(d, eta), vecScale(n, factor))),
    isTir: false,
  };
}

/**
 * Sequential interface traversal for a single primary ray through the calibrated cup frustum
 * at candidate liquid height `candH` (Spec 6.4).
 */
export function traceCupRayCpu(
  origin: Vec3,
  dir: Vec3,
  frustum: FrustumParams,
  candH: number
): RayTraceHitResult {
  const tOuter = intersectFrustum(
    origin,
    dir,
    frustum.rOut0,
    frustum.sOut,
    0,
    0,
    frustum.heightMm
  );
  if (tOuter < 0) {
    return { zone: ZONE_NONE, fresnelWeight: 0, exitOrigin: origin, exitDir: dir };
  }

  const p1 = vecAdd(origin, vecScale(dir, tOuter));
  const n1 = frustumOutwardNormal(p1, frustum.sOut);
  const c1 = Math.max(0, -vecDot(dir, n1));
  const r0 = ((frustum.nGlass - 1) / (frustum.nGlass + 1)) ** 2;
  const rf = r0 + (1 - r0) * (1 - c1) ** 5;
  const fresnelWeight = clamp(1 - rf, 0.05, 1.0);

  // Air -> Glass
  const r1 = snellRefract(dir, n1, 1 / frustum.nGlass);
  const dGlass = r1.dir;

  // Intersect inner wall
  const p1Off = vecAdd(p1, vecScale(dGlass, 0.02));
  const tInner = intersectFrustum(
    p1Off,
    dGlass,
    frustum.rIn0,
    frustum.sIn,
    frustum.zFloor,
    0,
    frustum.heightMm
  );
  if (tInner < 0) {
    return { zone: ZONE_SOLID_BASE, fresnelWeight, exitOrigin: p1, exitDir: dGlass };
  }

  const p2 = vecAdd(p1Off, vecScale(dGlass, tInner));
  if (p2[2] < frustum.zFloor) {
    return { zone: ZONE_SOLID_BASE, fresnelWeight, exitOrigin: p2, exitDir: dGlass };
  }

  const isEmpty = candH <= frustum.zFloor + 0.25;
  const inLiquid = !isEmpty && p2[2] <= candH;
  const nInt = inLiquid ? frustum.nLiquid : 1.0;
  const n2 = frustumOutwardNormal(p2, frustum.sIn);

  // Glass -> Interior
  const r2 = snellRefract(dGlass, n2, frustum.nGlass / nInt);
  let dInt = r2.dir;
  let pCurr = vecAdd(p2, vecScale(dInt, 0.02));
  let zone = inLiquid ? ZONE_LIQUID : ZONE_AIR;
  let currN = nInt;

  // Check horizontal meniscus plane z = candH vs far inner wall
  const tFarInner = intersectFrustum(
    pCurr,
    dInt,
    frustum.rIn0,
    frustum.sIn,
    frustum.zFloor,
    frustum.zFloor,
    frustum.heightMm
  );

  let hitPlane = false;
  let tPlane = Infinity;
  if (!isEmpty && Math.abs(dInt[2]) > 1e-5) {
    const tp = (candH - pCurr[2]) / dInt[2];
    if (tp > 0.01 && (tFarInner < 0 || tp < tFarInner)) {
      const pHit = vecAdd(pCurr, vecScale(dInt, tp));
      const rAtH = frustum.rIn0 + frustum.sIn * (candH - frustum.zFloor);
      if (Math.hypot(pHit[0], pHit[1]) <= rAtH + 0.5) {
        tPlane = tp;
        hitPlane = true;
      }
    }
  }

  if (hitPlane) {
    const pPlane = vecAdd(pCurr, vecScale(dInt, tPlane));
    const rAtH = frustum.rIn0 + frustum.sIn * (candH - frustum.zFloor);
    const rHit = Math.hypot(pPlane[0], pPlane[1]);
    const planeN: Vec3 = inLiquid ? [0, 0, -1] : [0, 0, 1];
    const nextN = inLiquid ? 1.0 : frustum.nLiquid;
    const rPlane = snellRefract(dInt, planeN, currN / nextN);
    if (inLiquid && rPlane.isTir) {
      zone = ZONE_TIR_BAND;
      dInt = rPlane.dir;
      pCurr = vecAdd(pPlane, vecScale(dInt, 0.02));
    } else {
      zone = rHit >= rAtH * 0.75 ? ZONE_MENISCUS_EDGE : ZONE_LIQUID;
      dInt = rPlane.dir;
      pCurr = vecAdd(pPlane, vecScale(dInt, 0.02));
      currN = nextN;
    }
  } else if (!isEmpty && Math.abs(p2[2] - candH) < 2.2) {
    zone = ZONE_MENISCUS_EDGE;
  }

  // Exit far inner wall -> glass -> far outer wall -> air
  const tExitIn = intersectFrustum(
    pCurr,
    dInt,
    frustum.rIn0,
    frustum.sIn,
    frustum.zFloor,
    0,
    frustum.heightMm
  );
  if (tExitIn > 0) {
    const p3 = vecAdd(pCurr, vecScale(dInt, tExitIn));
    const n3 = frustumOutwardNormal(p3, frustum.sIn);
    const r3 = snellRefract(dInt, n3, currN / frustum.nGlass);
    const p4Start = vecAdd(p3, vecScale(r3.dir, 0.02));
    const tExitOut = intersectFrustum(
      p4Start,
      r3.dir,
      frustum.rOut0,
      frustum.sOut,
      0,
      0,
      frustum.heightMm
    );
    if (tExitOut > 0) {
      const p4 = vecAdd(p4Start, vecScale(r3.dir, tExitOut));
      const n4 = frustumOutwardNormal(p4, frustum.sOut);
      const r4 = snellRefract(r3.dir, n4, frustum.nGlass);
      return { zone, fresnelWeight, exitOrigin: p4, exitDir: r4.dir };
    }
  }

  return { zone, fresnelWeight, exitOrigin: pCurr, exitDir: dInt };
}

export interface PrecomputedViewData {
  width: number;
  height: number;
  luma: Float32Array;
  gx: Float32Array;
  gy: Float32Array;
  mag: Float32Array;
  pose: CameraPose;
}

export function precomputeViewData(
  keyframes: CapturedKeyframe[],
  poses: CameraPose[]
): PrecomputedViewData[] {
  return keyframes.map((kf, i) => {
    const luma = rgbaToLuma(kf.rgba, kf.width, kf.height);
    const grad = computeSobelGradients(luma, kf.width, kf.height);
    return {
      width: kf.width,
      height: kf.height,
      luma,
      gx: grad.gx,
      gy: grad.gy,
      mag: grad.mag,
      pose: poses[i],
    };
  });
}

export interface HypothesisScore {
  totalScore: number;
  mvScore: number;
  flipScore: number;
  tirScore: number;
}

/**
 * Evaluate a single (heightMm, deltaPitchRad) hypothesis across active views on CPU.
 * Uses exposure-invariant ZNCC for flanking-background flip and multi-view refractive
 * consistency, plus normalized vertical gradient energy along TIR_BAND / MENISCUS_EDGE.
 */
export function evaluateHypothesisCpu(
  views: PrecomputedViewData[],
  frustum: FrustumParams,
  weights: AdaptiveWeights,
  candH: number,
  deltaPitchRad: number,
  stride = 3
): HypothesisScore {
  const primary = views[0];
  const pose0 = applyPitchOffset(primary.pose, deltaPitchRad);
  const [bx, by, bw, bh] = pose0.cupBboxPx;
  const [fl0, fl1, fr0, fr1] = pose0.flankBoundsPx;
  const bgShellDist = (frustum.rOut0 + frustum.sOut * frustum.heightMm) * 4.0;

  let tirNum = 0;
  let tirDen = 0;
  let nonTirNum = 0;
  let nonTirDen = 0;

  // Collect paired vectors for ZNCC (exposure/AWB invariant)
  const liqObs: number[] = [];
  const liqFlipBg: number[] = [];
  const liqUprightBg: number[] = [];
  const airObs: number[] = [];
  const airUprightBg: number[] = [];
  const airFlipBg: number[] = [];

  const mvObs: number[] = [];
  const mvReproj: number[] = [];

  const leftStripCenter = 0.5 * (fl0 + fl1);
  const rightStripCenter = 0.5 * (fr0 + fr1);

  const yStep = 1;
  const xStep = Math.max(1, stride);
  for (let y = by; y < by + bh; y += yStep) {
    for (let x = bx; x < bx + bw; x += xStep) {
      const dir = pixelToRayDir(pose0, x + 0.5, y + 0.5);
      const tr = traceCupRayCpu(pose0.origin, dir, frustum, candH);
      if (tr.zone === ZONE_NONE || tr.zone === ZONE_SOLID_BASE) continue;

      const idx = y * primary.width + x;
      const w = tr.fresnelWeight;
      const luma = primary.luma[idx];
      const gyAbs = Math.abs(primary.gy[idx]);

      // Flanking background lookup
      const xNorm = (x - bx) / Math.max(1, bw);
      const uprightX = xNorm < 0.5 ? leftStripCenter : rightStripCenter;
      const flippedX = xNorm < 0.5 ? rightStripCenter : leftStripCenter;
      const upBg = sampleBilinear(primary.luma, primary.width, primary.height, uprightX, y);
      const flBg = sampleBilinear(primary.luma, primary.width, primary.height, flippedX, y);
      // Cancel straight horizontal background lines (table/countertop horizon) appearing in flanking strips near row y
      let flankGy = 0;
      for (let dy = -3; dy <= 3; dy += 3) {
        const fy = clamp(y + dy, 1, primary.height - 2);
        const fg =
          0.5 *
          (Math.abs(sampleBilinear(primary.gy, primary.width, primary.height, leftStripCenter, fy)) +
            Math.abs(sampleBilinear(primary.gy, primary.width, primary.height, rightStripCenter, fy)));
        if (fg > flankGy) flankGy = fg;
      }
      const cupOnlyGy = Math.max(0, gyAbs - 0.9 * flankGy);

      if (tr.zone === ZONE_TIR_BAND || tr.zone === ZONE_MENISCUS_EDGE) {
        tirNum += w * cupOnlyGy;
        tirDen += w;
      } else {
        nonTirNum += w * cupOnlyGy;
        nonTirDen += w;
      }

      if (tr.zone === ZONE_LIQUID) {
        liqObs.push(luma);
        liqFlipBg.push(flBg);
        liqUprightBg.push(upBg);
      } else if (tr.zone === ZONE_AIR) {
        airObs.push(luma);
        airUprightBg.push(upBg);
        airFlipBg.push(flBg);
      }

      // Multi-view virtual background shell reprojection
      if (views.length > 1) {
        const pBg = vecAdd(tr.exitOrigin, vecScale(tr.exitDir, bgShellDist));
        for (let v = 1; v < views.length; v++) {
          const sibling = views[v];
          const [uProj, vProj, zCam] = projectPoint(sibling.pose, pBg);
          if (
            zCam > 5 &&
            uProj >= 2 &&
            uProj < sibling.width - 2 &&
            vProj >= 2 &&
            vProj < sibling.height - 2
          ) {
            const sibLuma = sampleBilinear(sibling.luma, sibling.width, sibling.height, uProj, vProj);
            mvObs.push(luma);
            mvReproj.push(sibLuma);
          }
        }
      }
    }
  }

  // 1. TIR & Meniscus alignment contrast (perimeter-scaled so wide ellipses are not diluted)
  const isEmpty = candH <= frustum.zFloor + 0.25;
  const ambientGy = nonTirDen > 0 ? nonTirNum / nonTirDen : 0;
  let tirScore = 0;
  if (isEmpty) {
    // Explicit EMPTY hypothesis: rewarded only when cavity has minimal internal horizontal edges
    tirScore = clamp(0.14 - ambientGy * 0.8, -0.3, 0.14);
  } else if (tirDen > 0) {
    const excessGy = Math.max(0, tirNum - tirDen * ambientGy * 0.45);
    tirScore = (excessGy / Math.sqrt(tirDen * 18)) * 1.15;
  }

  // 2. Flanking-background flip ZNCC score (area-weighted across liquid & air regions)
  let flipScore = 0;
  const totalFlipPx = liqObs.length + airObs.length;
  if (totalFlipPx >= 8) {
    let weightedSum = 0;
    if (liqObs.length >= 6) {
      const corrFlip = computeZncc(liqObs, liqFlipBg);
      const corrUp = computeZncc(liqObs, liqUprightBg);
      weightedSum += liqObs.length * (corrFlip - corrUp * 0.5);
    }
    if (airObs.length >= 6) {
      const corrUp = computeZncc(airObs, airUprightBg);
      const corrFlip = computeZncc(airObs, airFlipBg);
      weightedSum += airObs.length * (corrUp - corrFlip * 0.5);
    }
    flipScore = weightedSum / totalFlipPx;
  }

  // 3. Multi-view ZNCC score
  const mvScore = mvObs.length >= 12 ? computeZncc(mvObs, mvReproj) : 0;

  const totalScore =
    weights.wMv * mvScore + weights.wFlip * flipScore + weights.wTir * tirScore;

  return { totalScore, mvScore, flipScore, tirScore };
}

export interface DiagnosticOverlayData {
  width: number;
  height: number;
  /** Zone code per pixel (ZONE_NONE..ZONE_SOLID_BASE) */
  zones: Uint8Array;
  /** Fresnel weight per pixel (0..1) */
  fresnelWeights: Float32Array;
}

/**
 * Generate per-pixel diagnostic map at the winning (h*, Δα*) for Section 7.3 overlay:
 * - Cyan outline: calibrated outer silhouette
 * - Gold highlight: TIR_BAND and MENISCUS_EDGE
 * - Translucent red mask: low-W(u,v) Fresnel glare-suppressed zones & SOLID_BASE
 */
export function computeDiagnosticMap(
  width: number,
  height: number,
  pose: CameraPose,
  frustum: FrustumParams,
  heightMm: number
): DiagnosticOverlayData {
  const zones = new Uint8Array(width * height);
  const fresnelWeights = new Float32Array(width * height);
  const [bx, by, bw, bh] = pose.cupBboxPx;
  const x0 = Math.max(0, bx - 4);
  const y0 = Math.max(0, by - 4);
  const x1 = Math.min(width - 1, bx + bw + 4);
  const y1 = Math.min(height - 1, by + bh + 4);

  for (let y = y0; y <= y1; y++) {
    const row = y * width;
    for (let x = x0; x <= x1; x++) {
      const dir = pixelToRayDir(pose, x + 0.5, y + 0.5);
      const tr = traceCupRayCpu(pose.origin, dir, frustum, heightMm);
      zones[row + x] = tr.zone;
      fresnelWeights[row + x] = tr.fresnelWeight;
    }
  }

  return { width, height, zones, fresnelWeights };
}
