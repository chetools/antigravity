import { describe, expect, it } from 'vitest';
import { snellRefract, traceCupRayCpu } from '../gpu/cpuReference';
import { createDefaultSampleProfile } from '../storage/cupRepository';
import {
  ZONE_AIR,
  ZONE_LIQUID,
  ZONE_NONE,
  ZONE_SOLID_BASE,
  profileToFrustumParams,
} from '../types/models';
import { buildOrbitCameraPose, pixelToRayDir, vecNorm } from '../vision/math3d';

describe('Reverse Ray-Tracing Physics (Spec 6.4)', () => {
  it('triggers Total Internal Reflection beyond water critical angle (~48.6°)', () => {
    const nWater = 1.333;
    const eta = nWater / 1.0;
    const normal: [number, number, number] = [0, 0, -1];

    // 30° incidence (< 48.6°) -> transmits
    const a30 = (30 * Math.PI) / 180;
    const d30 = vecNorm([Math.sin(a30), 0, Math.cos(a30)]);
    const r30 = snellRefract(d30, normal, eta);
    expect(r30.isTir).toBe(false);

    // 60° incidence (> 48.6°) -> TIR
    const a60 = (60 * Math.PI) / 180;
    const d60 = vecNorm([Math.sin(a60), 0, Math.cos(a60)]);
    const r60 = snellRefract(d60, normal, eta);
    expect(r60.isTir).toBe(true);
    expect(r60.dir[2]).toBeLessThan(0); // Reflected downward
  });

  it('classifies solid base, liquid, air, and miss zones cleanly', () => {
    const profile = createDefaultSampleProfile();
    const frustum = profileToFrustumParams(profile);
    const pose = buildOrbitCameraPose({
      width: 256,
      height: 192,
      fx: 240,
      distanceMm: frustum.heightMm * 2.5,
      targetZMm: frustum.heightMm * 0.5,
      pitchRad: (18 * Math.PI) / 180,
      rollRad: 0,
      yawRad: 0,
    });

    // Miss outside cup
    const missDir = pixelToRayDir(pose, 5, 5);
    expect(traceCupRayCpu(pose.origin, missDir, frustum, 85).zone).toBe(ZONE_NONE);

    // Scan center column from top to bottom at 50% fill (~81mm)
    const zonesSeen = new Set<number>();
    for (let y = 10; y < 185; y++) {
      const dir = pixelToRayDir(pose, 128, y);
      const hit = traceCupRayCpu(pose.origin, dir, frustum, 81);
      if (hit.zone !== ZONE_NONE) {
        zonesSeen.add(hit.zone);
        expect(hit.fresnelWeight).toBeGreaterThan(0);
        expect(hit.fresnelWeight).toBeLessThanOrEqual(1);
      }
    }

    expect(zonesSeen.has(ZONE_AIR)).toBe(true);
    expect(zonesSeen.has(ZONE_LIQUID)).toBe(true);
    expect(zonesSeen.has(ZONE_SOLID_BASE)).toBe(true);
  });
});
