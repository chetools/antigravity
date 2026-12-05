/**
 * WGSL Reverse Ray-Tracing Compute Shader (Spec Section 6.4, 6.5 & 7.1-7.2).
 *
 * Resource layout matches Spec 7.1:
 *   @group(0) @binding(0) uniform CupUniforms
 *   @group(0) @binding(1) storage<read> poses: array<CameraPoseGpu>
 *   @group(0) @binding(2) texture_2d_array<f32> keyframeTex  (R: luma, G: |gx|, B: |gy|, A: gradMag)
 *   @group(0) @binding(3) sampler linearSampler
 *   @group(0) @binding(4) storage<read_write> scoreAccum: array<ScoreAccumAtomic>
 */
export const REVERSE_RAYTRACE_COMPUTE_WGSL = /* wgsl */ `
struct CupUniforms {
  rOut0: f32,
  sOut: f32,
  rIn0: f32,
  sIn: f32,
  zFloor: f32,
  heightMm: f32,
  nGlass: f32,
  nLiquid: f32,
  numViews: u32,
  numHypotheses: u32,
  texWidth: u32,
  texHeight: u32,
  wMv: f32,
  wFlip: f32,
  wTir: f32,
  bgShellRadiusMm: f32,
};

struct CameraPoseGpu {
  intrinsics: vec4<f32>,   // fx, fy, cx, cy
  origin: vec4<f32>,       // ox, oy, oz, pitchRad
  basisRight: vec4<f32>,   // rx, ry, rz, yawRad
  basisDown: vec4<f32>,    // dx, dy, dz, 0
  basisForward: vec4<f32>, // fx, fy, fz, 0
  cupBbox: vec4<f32>,      // x, y, w, h
  flankBounds: vec4<f32>,  // leftStart, leftEnd, rightStart, rightEnd
};

struct HypothesisGpu {
  heightMm: f32,
  deltaPitchRad: f32,
  _pad0: f32,
  _pad1: f32,
};

struct ScoreAccumAtomic {
  scoreFixed: atomic<i32>,
  weightFixed: atomic<i32>,
  tirFixed: atomic<i32>,
  flipFixed: atomic<i32>,
};

@group(0) @binding(0) var<uniform> cup: CupUniforms;
@group(0) @binding(1) var<storage, read> poses: array<CameraPoseGpu>;
@group(0) @binding(2) var keyframeTex: texture_2d_array<f32>;
@group(0) @binding(3) var linearSampler: sampler;
@group(0) @binding(4) var<storage, read_write> scoreAccum: array<ScoreAccumAtomic>;
@group(0) @binding(5) var<storage, read> hypotheses: array<HypothesisGpu>;

const ZONE_NONE: u32 = 0u;
const ZONE_AIR: u32 = 1u;
const ZONE_LIQUID: u32 = 2u;
const ZONE_TIR_BAND: u32 = 3u;
const ZONE_MENISCUS_EDGE: u32 = 4u;
const ZONE_SOLID_BASE: u32 = 5u;

struct RayHit {
  hit: bool,
  t: f32,
};

struct RefractResult {
  dir: vec3<f32>,
  isTir: bool,
};

struct TraceResult {
  zone: u32,
  fresnelWeight: f32,
  exitOrigin: vec3<f32>,
  exitDir: vec3<f32>,
};

fn intersectFrustum(
  origin: vec3<f32>,
  dir: vec3<f32>,
  rBase: f32,
  slope: f32,
  zRef: f32,
  zMin: f32,
  zMax: f32
) -> RayHit {
  let oz = origin.z - zRef;
  let r0 = rBase + slope * oz;
  let k = slope * dir.z;
  let A = dir.x * dir.x + dir.y * dir.y - k * k;
  let B = 2.0 * (origin.x * dir.x + origin.y * dir.y - r0 * k);
  let C = origin.x * origin.x + origin.y * origin.y - r0 * r0;

  var tBest = 1e20;
  var found = false;

  if (abs(A) < 1e-7) {
    if (abs(B) > 1e-7) {
      let t = -C / B;
      if (t > 1e-3) {
        let z = origin.z + t * dir.z;
        if (z >= zMin && z <= zMax) {
          tBest = t;
          found = true;
        }
      }
    }
  } else {
    let disc = B * B - 4.0 * A * C;
    if (disc >= 0.0) {
      let s = sqrt(disc);
      let t1 = (-B - s) / (2.0 * A);
      let t2 = (-B + s) / (2.0 * A);
      if (t1 > 1e-3) {
        let z1 = origin.z + t1 * dir.z;
        if (z1 >= zMin && z1 <= zMax && t1 < tBest) {
          tBest = t1;
          found = true;
        }
      }
      if (t2 > 1e-3) {
        let z2 = origin.z + t2 * dir.z;
        if (z2 >= zMin && z2 <= zMax && t2 < tBest) {
          tBest = t2;
          found = true;
        }
      }
    }
  }
  return RayHit(found, tBest);
}

fn frustumOutwardNormal(p: vec3<f32>, slope: f32) -> vec3<f32> {
  let r = max(1e-6, length(p.xy));
  return normalize(vec3<f32>(p.x / r, p.y / r, -slope));
}

fn snellRefract(d: vec3<f32>, nIn: vec3<f32>, eta: f32) -> RefractResult {
  var n = nIn;
  var c1 = -dot(d, n);
  if (c1 < 0.0) {
    n = -n;
    c1 = -c1;
  }
  let k = 1.0 - eta * eta * (1.0 - c1 * c1);
  if (k < 0.0) {
    let refl = normalize(d + 2.0 * c1 * n);
    return RefractResult(refl, true);
  }
  let refr = normalize(eta * d + (eta * c1 - sqrt(k)) * n);
  return RefractResult(refr, false);
}

fn traceCupRay(origin: vec3<f32>, dir: vec3<f32>, candH: f32) -> TraceResult {
  let hOuter = intersectFrustum(origin, dir, cup.rOut0, cup.sOut, 0.0, 0.0, cup.heightMm);
  if (!hOuter.hit) {
    return TraceResult(ZONE_NONE, 0.0, origin, dir);
  }

  let p1 = origin + dir * hOuter.t;
  let n1 = frustumOutwardNormal(p1, cup.sOut);
  let c1 = max(0.0, -dot(dir, n1));
  let r0Num = cup.nGlass - 1.0;
  let r0Den = cup.nGlass + 1.0;
  let R0 = (r0Num * r0Num) / (r0Den * r0Den);
  let rf = R0 + (1.0 - R0) * pow(1.0 - c1, 5.0);
  let fresnelW = clamp(1.0 - rf, 0.05, 1.0);

  // Air -> Glass
  let r1 = snellRefract(dir, n1, 1.0 / cup.nGlass);
  let dGlass = r1.dir;

  // Intersect inner wall
  let hInner = intersectFrustum(p1 + dGlass * 0.02, dGlass, cup.rIn0, cup.sIn, cup.zFloor, 0.0, cup.heightMm);
  if (!hInner.hit) {
    return TraceResult(ZONE_SOLID_BASE, fresnelW, p1, dGlass);
  }

  let p2 = p1 + dGlass * (hInner.t + 0.02);
  if (p2.z < cup.zFloor) {
    return TraceResult(ZONE_SOLID_BASE, fresnelW, p2, dGlass);
  }

  let isEmpty = (candH <= cup.zFloor + 0.25);
  let inLiquid = (!isEmpty) && (p2.z <= candH);
  let nInt = select(1.0, cup.nLiquid, inLiquid);
  let n2 = frustumOutwardNormal(p2, cup.sIn);

  // Glass -> Interior
  let r2 = snellRefract(dGlass, n2, cup.nGlass / nInt);
  var dInt = r2.dir;
  var pCurr = p2 + dInt * 0.02;
  var zone: u32 = select(ZONE_AIR, ZONE_LIQUID, inLiquid);

  // Check meniscus plane z = candH vs far inner wall
  let hFarInner = intersectFrustum(pCurr, dInt, cup.rIn0, cup.sIn, cup.zFloor, cup.zFloor, cup.heightMm);
  var tPlane = 1e20;
  var hitPlane = false;
  if (!isEmpty && abs(dInt.z) > 1e-5) {
    let tp = (candH - pCurr.z) / dInt.z;
    if (tp > 0.01 && (!hFarInner.hit || tp < hFarInner.t)) {
      let pHit = pCurr + dInt * tp;
      let rAtH = cup.rIn0 + cup.sIn * (candH - cup.zFloor);
      if (length(pHit.xy) <= rAtH + 0.5) {
        tPlane = tp;
        hitPlane = true;
      }
    }
  }

  var currN = nInt;
  if (hitPlane) {
    let pPlane = pCurr + dInt * tPlane;
    let rAtH = cup.rIn0 + cup.sIn * (candH - cup.zFloor);
    let rHit = length(pPlane.xy);
    let planeNormal = select(vec3<f32>(0.0, 0.0, 1.0), vec3<f32>(0.0, 0.0, -1.0), inLiquid);
    let nextN = select(cup.nLiquid, 1.0, inLiquid);
    let rPlane = snellRefract(dInt, planeNormal, currN / nextN);
    if (inLiquid && rPlane.isTir) {
      zone = ZONE_TIR_BAND;
      dInt = rPlane.dir;
      pCurr = pPlane + dInt * 0.02;
    } else {
      zone = select(ZONE_LIQUID, ZONE_MENISCUS_EDGE, rHit >= rAtH * 0.75);
      dInt = rPlane.dir;
      pCurr = pPlane + dInt * 0.02;
      currN = nextN;
    }
  } else if (!isEmpty && abs(p2.z - candH) < 2.2) {
    zone = ZONE_MENISCUS_EDGE;
  }

  // Exit far inner wall -> glass -> far outer wall -> air
  let hExitIn = intersectFrustum(pCurr, dInt, cup.rIn0, cup.sIn, cup.zFloor, 0.0, cup.heightMm);
  if (hExitIn.hit) {
    let p3 = pCurr + dInt * hExitIn.t;
    let n3 = frustumOutwardNormal(p3, cup.sIn);
    let r3 = snellRefract(dInt, n3, currN / cup.nGlass);
    let p4Start = p3 + r3.dir * 0.02;
    let hExitOut = intersectFrustum(p4Start, r3.dir, cup.rOut0, cup.sOut, 0.0, 0.0, cup.heightMm);
    if (hExitOut.hit) {
      let p4 = p4Start + r3.dir * hExitOut.t;
      let n4 = frustumOutwardNormal(p4, cup.sOut);
      let r4 = snellRefract(r3.dir, n4, cup.nGlass);
      return TraceResult(zone, fresnelW, p4, r4.dir);
    }
  }

  return TraceResult(zone, fresnelW, pCurr, dInt);
}

var<workgroup> sharedScore: array<f32, 64>;
var<workgroup> sharedWeight: array<f32, 64>;
var<workgroup> sharedTir: array<f32, 64>;
var<workgroup> sharedFlip: array<f32, 64>;

@compute @workgroup_size(8, 8, 1)
fn main(
  @builtin(global_invocation_id) gid: vec3<u32>,
  @builtin(local_invocation_index) lidx: u32
) {
  let hypIdx = gid.z;
  if (hypIdx >= cup.numHypotheses) {
    return;
  }

  let hyp = hypotheses[hypIdx];
  let primaryPose = poses[0];
  let roiX = u32(primaryPose.cupBbox.x);
  let roiY = u32(primaryPose.cupBbox.y);
  let roiW = u32(primaryPose.cupBbox.z);
  let roiH = u32(primaryPose.cupBbox.w);

  var localScore = 0.0;
  var localWeight = 0.0;
  var localTir = 0.0;
  var localFlip = 0.0;

  if (gid.x < roiW && gid.y < roiH) {
    let px = f32(roiX + gid.x) + 0.5;
    let py = f32(roiY + gid.y) + 0.5;
    let uv = vec2<f32>(px / f32(cup.texWidth), py / f32(cup.texHeight));

    // Apply pitch offset Δα around basisRight
    let cp = cos(hyp.deltaPitchRad);
    let sp = sin(hyp.deltaPitchRad);
    let bRight = primaryPose.basisRight.xyz;
    let bForward = normalize(primaryPose.basisForward.xyz * cp + primaryPose.basisDown.xyz * sp);
    let bDown = normalize(primaryPose.basisDown.xyz * cp - primaryPose.basisForward.xyz * sp);

    let xn = (px - primaryPose.intrinsics.z) / primaryPose.intrinsics.x;
    let yn = (py - primaryPose.intrinsics.w) / primaryPose.intrinsics.y;
    let rayDir = normalize(bRight * xn + bDown * yn + bForward);

    let tr = traceCupRay(primaryPose.origin.xyz, rayDir, hyp.heightMm);

    if (tr.zone != ZONE_NONE && tr.zone != ZONE_SOLID_BASE) {
      let feat = textureSampleLevel(keyframeTex, linearSampler, uv, 0, 0.0);
      let luma = feat.r;
      let gyAbs = feat.b;
      let w = tr.fresnelWeight;

      // 2. Flanking background lookup (also cancels background horizon lines at same row uv.y)
      let xNorm = clamp((px - primaryPose.cupBbox.x) / max(1.0, primaryPose.cupBbox.z), 0.0, 1.0);
      let sampleLeft = xNorm < 0.5;
      let flankLeftU = 0.5 * (primaryPose.flankBounds.x + primaryPose.flankBounds.y) / f32(cup.texWidth);
      let flankRightU = 0.5 * (primaryPose.flankBounds.z + primaryPose.flankBounds.w) / f32(cup.texWidth);
      let uprightU = select(flankRightU, flankLeftU, sampleLeft);
      let flippedU = select(flankLeftU, flankRightU, sampleLeft);

      let featFlankL = textureSampleLevel(keyframeTex, linearSampler, vec2<f32>(flankLeftU, uv.y), 0, 0.0);
      let featFlankR = textureSampleLevel(keyframeTex, linearSampler, vec2<f32>(flankRightU, uv.y), 0, 0.0);
      let flankGy = 0.5 * (featFlankL.b + featFlankR.b);
      let cupOnlyGy = max(0.0, gyAbs - 0.8 * flankGy);

      // 1. TIR & Meniscus edge alignment
      var tirTerm = 0.0;
      if (tr.zone == ZONE_TIR_BAND || tr.zone == ZONE_MENISCUS_EDGE) {
        tirTerm = cupOnlyGy * 2.4;
      } else {
        tirTerm = -cupOnlyGy * 0.25;
      }

      let lumaUpright = select(featFlankR.r, featFlankL.r, sampleLeft);
      let lumaFlipped = select(featFlankL.r, featFlankR.r, sampleLeft);

      let errUpright = abs(luma - lumaUpright);
      let errFlipped = abs(luma - lumaFlipped);
      var flipTerm = 0.0;
      if (tr.zone == ZONE_LIQUID) {
        flipTerm = (errUpright - errFlipped);
      } else if (tr.zone == ZONE_AIR) {
        flipTerm = (errFlipped - errUpright) * 0.65;
      }

      // 3. Multi-view virtual background shell reprojection consistency
      var mvTerm = 0.0;
      if (cup.numViews > 1u) {
        let pBg = tr.exitOrigin + tr.exitDir * cup.bgShellRadiusMm;
        var mvSum = 0.0;
        var mvCount = 0.0;
        for (var v: u32 = 1u; v < cup.numViews; v = v + 1u) {
          let pView = poses[v];
          let rel = pBg - pView.origin.xyz;
          let zCam = dot(rel, pView.basisForward.xyz);
          if (zCam > 5.0) {
            let uProj = (pView.intrinsics.z + pView.intrinsics.x * dot(rel, pView.basisRight.xyz) / zCam) / f32(cup.texWidth);
            let vProj = (pView.intrinsics.w + pView.intrinsics.y * dot(rel, pView.basisDown.xyz) / zCam) / f32(cup.texHeight);
            if (uProj > 0.02 && uProj < 0.98 && vProj > 0.02 && vProj < 0.98) {
              let featV = textureSampleLevel(keyframeTex, linearSampler, vec2<f32>(uProj, vProj), i32(v), 0.0);
              // Normalized gradient & relative contrast agreement
              let diff = abs(luma - featV.r) + 0.5 * abs(feat.a - featV.a);
              mvSum = mvSum + (1.0 - clamp(diff * 2.0, 0.0, 1.0));
              mvCount = mvCount + 1.0;
            }
          }
        }
        if (mvCount > 0.0) {
          mvTerm = mvSum / mvCount;
        }
      }

      localScore = w * (cup.wMv * mvTerm + cup.wFlip * flipTerm + cup.wTir * tirTerm);
      localWeight = w;
      localTir = w * tirTerm;
      localFlip = w * flipTerm;
    }
  }

  sharedScore[lidx] = localScore;
  sharedWeight[lidx] = localWeight;
  sharedTir[lidx] = localTir;
  sharedFlip[lidx] = localFlip;
  workgroupBarrier();

  // Parallel reduction inside workgroup
  for (var stride: u32 = 32u; stride > 0u; stride = stride >> 1u) {
    if (lidx < stride) {
      sharedScore[lidx] = sharedScore[lidx] + sharedScore[lidx + stride];
      sharedWeight[lidx] = sharedWeight[lidx] + sharedWeight[lidx + stride];
      sharedTir[lidx] = sharedTir[lidx] + sharedTir[lidx + stride];
      sharedFlip[lidx] = sharedFlip[lidx] + sharedFlip[lidx + stride];
    }
    workgroupBarrier();
  }

  if (lidx == 0u) {
    let scale = 1024.0;
    atomicAdd(&scoreAccum[hypIdx].scoreFixed, i32(round(sharedScore[0] * scale)));
    atomicAdd(&scoreAccum[hypIdx].weightFixed, i32(round(sharedWeight[0] * scale)));
    atomicAdd(&scoreAccum[hypIdx].tirFixed, i32(round(sharedTir[0] * scale)));
    atomicAdd(&scoreAccum[hypIdx].flipFixed, i32(round(sharedFlip[0] * scale)));
  }
}
`;
