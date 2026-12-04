import { describe, expect, it } from 'vitest';
import { runLiquidLevelInference } from '../gpu/inferenceEngine';
import { createDefaultSampleProfile } from '../storage/cupRepository';
import type { SyntheticSceneId } from '../synthetic/syntheticBench';
import { generateSyntheticCupSweep } from '../synthetic/syntheticBench';

describe('Phase 2 Scale-Free Generalization (Acceptance Criteria)', () => {
  const profile = createDefaultSampleProfile();

  it('achieves <= 5% MAE across 3 distinct surfaces (wood, dark glare, blank wall) and separates empty vs 15%', async () => {
    const scenes: SyntheticSceneId[] = [
      'wood-table-striped',
      'dark-counter-glare',
      'blank-wall',
    ];
    const testFills = [15, 35, 60, 85];
    const errors: number[] = [];

    for (const scene of scenes) {
      for (const trueFill of testFills) {
        const sweep = generateSyntheticCupSweep({
          profile,
          trueFillPercent: trueFill,
          scene,
          numViews: 3,
          width: 192,
          height: 144,
          pitchDeg: 18.5,
          pitchNoiseDeg: 1.0, // Test Pass 2 Δα pitch-error absorption
        });

        const res = await runLiquidLevelInference(sweep.keyframes, profile, {
          forceBackend: 'CPU Reference',
          posesOverride: sweep.truePoses,
        });

        const absErr = Math.abs(res.fillPercent - trueFill);
        errors.push(absErr);
        expect(
          absErr,
          `scene=${scene} true=${trueFill}% pred=${res.fillPercent}% w=(${res.adaptiveWeights.wMv.toFixed(2)},${res.adaptiveWeights.wFlip.toFixed(2)},${res.adaptiveWeights.wTir.toFixed(2)})`
        ).toBeLessThanOrEqual(7.0);
      }
    }

    const mae = errors.reduce((a, b) => a + b, 0) / errors.length;
    expect(mae).toBeLessThanOrEqual(5.0);

    // Clean separation of Empty (0%) vs Low-Fill (15%)
    const emptySweep = generateSyntheticCupSweep({
      profile,
      trueFillPercent: 0,
      scene: 'wood-table-striped',
      numViews: 3,
      width: 192,
      height: 144,
      pitchDeg: 18.5,
    });
    const emptyRes = await runLiquidLevelInference(emptySweep.keyframes, profile, {
      forceBackend: 'CPU Reference',
      posesOverride: emptySweep.truePoses,
    });
    expect(emptyRes.fillPercent).toBeLessThanOrEqual(6.0);
  }, 30000);
});
