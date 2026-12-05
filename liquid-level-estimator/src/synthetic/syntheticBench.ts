import type { CameraPose, CapturedKeyframe, CupProfile } from '../types/models';
import {
  ZONE_AIR,
  ZONE_MENISCUS_EDGE,
  ZONE_NONE,
  ZONE_SOLID_BASE,
  ZONE_TIR_BAND,
  profileToFrustumParams,
} from '../types/models';
import { traceCupRayCpu } from '../gpu/cpuReference';
import { buildOrbitCameraPose, clamp, pixelToRayDir, projectCupBbox, vecAdd, vecScale } from '../vision/math3d';

export type SyntheticSceneId =
  | 'wood-table-striped'
  | 'dark-counter-glare'
  | 'cluttered-desk'
  | 'blank-wall'
  | 'metal-scale';

export interface SyntheticScenePreset {
  id: SyntheticSceneId;
  name: string;
  description: string;
}

export const SYNTHETIC_SCENES: SyntheticScenePreset[] = [
  {
    id: 'wood-table-striped',
    name: 'Matte Wood Table + Striped Wall',
    description: 'High-contrast vertical room features behind glass; strong cylindrical lens inversion.',
  },
  {
    id: 'dark-counter-glare',
    name: 'Dark Reflective Counter + Window Glare',
    description: 'Strong grazing specular reflection on outer glass wall testing Fresnel glare suppression.',
  },
  {
    id: 'cluttered-desk',
    name: 'Cluttered Desk Near Window',
    description: 'Multi-frequency patterned background with exposure shift across sweep frames.',
  },
  {
    id: 'blank-wall',
    name: 'Blank Uniform Wall',
    description: 'Zero background texture variance; tests adaptive weighting shift onto TIR & meniscus.',
  },
  {
    id: 'metal-scale',
    name: 'Reflective Metal Kitchen Scale',
    description: 'Simulates Phase 1 chrome scale with inverted mirror reflection below z = 0.',
  },
];

function sampleEnvironmentColor(
  scene: SyntheticSceneId,
  x: number,
  y: number,
  z: number,
  exposureGain: number
): [number, number, number] {
  let r = 0.55;
  let g = 0.58;
  let b = 0.62;

  if (scene === 'wood-table-striped') {
    if (z < 0) {
      // Matte warm wood table
      const grain = 0.04 * Math.sin(x * 0.09 + y * 0.04);
      r = 0.54 + grain;
      g = 0.39 + grain * 0.8;
      b = 0.25 + grain * 0.5;
    } else {
      // Distinct vertical striped wall (left warm-dark, right bright-cool) for clear lens flip
      const side = x < 0 ? -1 : 1;
      const stripe = Math.sin(x * 0.055) > 0 ? 0.14 : -0.14;
      const base = side < 0 ? 0.28 : 0.78;
      r = base + stripe;
      g = base + stripe * 0.8 + (side > 0 ? 0.04 : -0.02);
      b = base + stripe * 0.6 + (side > 0 ? 0.08 : -0.04);
    }
  } else if (scene === 'dark-counter-glare') {
    if (z < 0) {
      r = 0.14;
      g = 0.16;
      b = 0.19;
    } else {
      const panel = x < 0 ? 0.2 : 0.72;
      const band = 0.12 * Math.cos(x * 0.045) * Math.sin(z * 0.04);
      r = panel + band;
      g = panel + band;
      b = panel + band + 0.05;
    }
  } else if (scene === 'cluttered-desk') {
    if (z < 0) {
      r = 0.42;
      g = 0.44;
      b = 0.41;
    } else {
      const leftDark = x < -25 ? 0.24 : x > 25 ? 0.8 : 0.52;
      const pattern = 0.15 * Math.sin(x * 0.07) + 0.08 * Math.cos(z * 0.05);
      r = leftDark + pattern;
      g = leftDark + pattern * 0.7;
      b = leftDark - pattern * 0.4;
    }
  } else if (scene === 'blank-wall') {
    if (z < 0) {
      r = 0.76;
      g = 0.76;
      b = 0.75;
    } else {
      r = 0.82;
      g = 0.83;
      b = 0.84;
    }
  } else if (scene === 'metal-scale') {
    if (z < 0) {
      // Brushed stainless steel pan
      const sheen = 0.05 * Math.sin(x * 0.2);
      r = 0.68 + sheen;
      g = 0.7 + sheen;
      b = 0.73 + sheen;
    } else {
      const side = x < 0 ? 0.3 : 0.75;
      r = side;
      g = side + 0.02;
      b = side + 0.05;
    }
  }

  return [
    clamp(r * exposureGain, 0, 1),
    clamp(g * exposureGain, 0, 1),
    clamp(b * exposureGain, 0, 1),
  ];
}

export interface SyntheticSweepOptions {
  profile: CupProfile;
  trueFillPercent: number; // 0..100
  scene: SyntheticSceneId;
  numViews?: number;
  width?: number;
  height?: number;
  pitchDeg?: number;
  pitchNoiseDeg?: number; // Simulated IMU pitch error (±1.5°)
  arcSpanDeg?: number;
}

export interface SyntheticSweepResult {
  keyframes: CapturedKeyframe[];
  truePoses: CameraPose[];
  trueHeightMm: number;
}

/**
 * Physically-based forward ray tracer generating synthetic multi-view keyframe sweeps
 * of a calibrated clear glass cup (Milestone 2 Synthetic Test Bench).
 */
export function generateSyntheticCupSweep(
  opts: SyntheticSweepOptions
): SyntheticSweepResult {
  const {
    profile,
    trueFillPercent,
    scene,
    numViews = 5,
    width = 256,
    height = 192,
    pitchDeg = 18.5,
    pitchNoiseDeg = 0,
    arcSpanDeg = 48,
  } = opts;

  const frustum = profileToFrustumParams(profile);
  const usableH = Math.max(1, frustum.heightMm - frustum.zFloor);
  const trueHeightMm = frustum.zFloor + (clamp(trueFillPercent, 0, 100) / 100) * usableH;
  const isEmpty = trueFillPercent <= 0.5;
  const bgShellDist = (frustum.rOut0 + frustum.sOut * frustum.heightMm) * 4.0;
  const fx = Math.max(width, height) * 0.95;
  const distanceMm = frustum.heightMm * 2.55;

  const keyframes: CapturedKeyframe[] = [];
  const truePoses: CameraPose[] = [];

  for (let v = 0; v < numViews; v++) {
    const t = numViews > 1 ? v / (numViews - 1) - 0.5 : 0;
    const yawRad = (t * arcSpanDeg * Math.PI) / 180;
    const truePitchRad = (pitchDeg * Math.PI) / 180;
    const reportedPitchRad = ((pitchDeg + pitchNoiseDeg) * Math.PI) / 180;

    // Simulate Safari auto-exposure shift across views
    const exposureGain = scene === 'cluttered-desk' ? 0.92 + 0.16 * (v / Math.max(1, numViews - 1)) : 1.0;

    const basePose = buildOrbitCameraPose({
      width,
      height,
      fx,
      distanceMm,
      targetZMm: frustum.heightMm * 0.5,
      pitchRad: truePitchRad,
      rollRad: 0,
      yawRad,
    });
    const tightBbox = projectCupBbox(basePose, frustum, width, height);
    const pose: CameraPose = {
      ...basePose,
      cupBboxPx: tightBbox,
    };
    truePoses.push(pose);

    const rgba = new Uint8ClampedArray(width * height * 4);

    for (let py = 0; py < height; py++) {
      for (let px = 0; px < width; px++) {
        const dir = pixelToRayDir(pose, px + 0.5, py + 0.5);
        const tr = traceCupRayCpu(pose.origin, dir, frustum, trueHeightMm);
        const outIdx = (py * width + px) * 4;

        let r: number;
        let g: number;
        let b: number;

        if (tr.zone === ZONE_NONE) {
          // Direct background ray intersecting the same virtual shell at distance bgShellDist behind cup center
          const pBg = vecAdd(pose.origin, vecScale(dir, distanceMm + bgShellDist));
          [r, g, b] = sampleEnvironmentColor(scene, pBg[0], pBg[1], pBg[2], exposureGain);

          // On metal-scale scene, simulate faint inverted mirror reflection below z=0
          if (scene === 'metal-scale' && pBg[2] < 0 && px >= tightBbox[0] && px <= tightBbox[0] + tightBbox[2] && py > tightBbox[1] + tightBbox[3]) {
            const distBelow = py - (tightBbox[1] + tightBbox[3]);
            if (distBelow < tightBbox[3] * 0.35) {
              const fade = 1 - distBelow / (tightBbox[3] * 0.35);
              r = clamp(r * (1 - 0.18 * fade) + 0.12 * fade, 0, 1);
              g = clamp(g * (1 - 0.18 * fade) + 0.13 * fade, 0, 1);
              b = clamp(b * (1 - 0.18 * fade) + 0.15 * fade, 0, 1);
            }
          }
        } else {
          // Refracted ray hits virtual background shell (Snell's law naturally inverts rays beyond f ≈ 2R)
          const pBg = vecAdd(tr.exitOrigin, vecScale(tr.exitDir, bgShellDist));
          [r, g, b] = sampleEnvironmentColor(scene, pBg[0], pBg[1], pBg[2], exposureGain);

          // Glass attenuation & subtle greenish tint
          r *= 0.94;
          g *= 0.97;
          b *= 0.96;

          if (tr.zone === ZONE_SOLID_BASE) {
            // Solid glass base caustic glow
            r = clamp(r * 0.78 + 0.24, 0, 1);
            g = clamp(g * 0.8 + 0.25, 0, 1);
            b = clamp(b * 0.82 + 0.27, 0, 1);
          } else if (tr.zone === ZONE_TIR_BAND && !isEmpty) {
            // Bright silvery Total Internal Reflection meniscus band
            const tirBoost = 0.42;
            r = clamp(r * 0.45 + tirBoost, 0, 1);
            g = clamp(g * 0.48 + tirBoost, 0, 1);
            b = clamp(b * 0.52 + tirBoost + 0.05, 0, 1);
          } else if (tr.zone === ZONE_MENISCUS_EDGE && !isEmpty) {
            // Capillary meniscus rim: reflects bright overhead highlight on dark backgrounds,
            // or forms a dark refractive band on bright backgrounds
            const lumaBg = 0.299 * r + 0.587 * g + 0.114 * b;
            if (lumaBg < 0.4) {
              r = clamp(r * 0.5 + 0.52, 0, 1);
              g = clamp(g * 0.5 + 0.55, 0, 1);
              b = clamp(b * 0.5 + 0.58, 0, 1);
            } else {
              r = clamp(r * 0.28 + 0.05, 0, 1);
              g = clamp(g * 0.3 + 0.06, 0, 1);
              b = clamp(b * 0.34 + 0.09, 0, 1);
            }
          } else if (tr.zone === ZONE_AIR) {
            // Subtle empty-wall clarity
            r = clamp(r * 0.97 + 0.02, 0, 1);
            g = clamp(g * 0.98 + 0.02, 0, 1);
            b = clamp(b * 0.99 + 0.02, 0, 1);
          }

          // Outer-wall Fresnel specular glare (stronger on dark-counter-glare scene)
          const glareStrength = scene === 'dark-counter-glare' ? 0.95 : 0.48;
          const fresnelRefl = 1 - tr.fresnelWeight;
          const spec = clamp(fresnelRefl * glareStrength, 0, 0.85);
          r = clamp(r * (1 - spec) + 1.0 * spec, 0, 1);
          g = clamp(g * (1 - spec) + 0.99 * spec, 0, 1);
          b = clamp(b * (1 - spec) + 0.96 * spec, 0, 1);
        }

        rgba[outIdx] = Math.round(r * 255);
        rgba[outIdx + 1] = Math.round(g * 255);
        rgba[outIdx + 2] = Math.round(b * 255);
        rgba[outIdx + 3] = 255;
      }
    }

    keyframes.push({
      frameIndex: v,
      timestampMs: v * 350,
      width,
      height,
      cupBboxPx: tightBbox,
      imuPitchRad: reportedPitchRad,
      imuRollRad: 0,
      estimatedRelativeYawRad: yawRad,
      sharpnessScore: 42,
      rgba,
      imageBitmap: null,
    });
  }

  return { keyframes, truePoses, trueHeightMm };
}
