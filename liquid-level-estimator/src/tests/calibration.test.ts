import { describe, expect, it } from 'vitest';
import { createDefaultSampleProfile } from '../storage/cupRepository';
import { generateSyntheticCupSweep } from '../synthetic/syntheticBench';
import type { CalibrationLevelCapture } from '../types/models';
import { interpolateVolumeCurve } from '../types/models';
import { solveCupCalibration } from '../vision/calibrationSolver';

describe('Phase 1 On-Scale Calibration Solver (Spec 6.2)', () => {
  it('fits inner geometry, solid floor, and monotonic volume curve on a reflective metal scale', () => {
    const groundTruth = createDefaultSampleProfile();
    const fillLevels = [0, 15, 35, 60, 80, 95];

    const captures: CalibrationLevelCapture[] = fillLevels.map((fillPct, idx) => {
      const sweep = generateSyntheticCupSweep({
        profile: groundTruth,
        trueFillPercent: fillPct,
        scene: 'metal-scale',
        numViews: 3,
        width: 192,
        height: 144,
        pitchDeg: 18,
      });

      const mapped = interpolateVolumeCurve(
        groundTruth,
        groundTruth.innerFloorHeightMm + (fillPct / 100) * groundTruth.maxFillHeightMm
      );
      const netMass = fillPct === 0 ? 0 : mapped.massGrams;

      return {
        levelIndex: idx,
        targetFillHintPercent: fillPct,
        scaleReadingGrams: groundTruth.emptyWeightGrams + netMass,
        netLiquidGrams: netMass,
        keyframes: sweep.keyframes,
        previewWaterlineNorm:
          fillPct === 0
            ? undefined
            : (groundTruth.innerFloorHeightMm + (fillPct / 100) * groundTruth.maxFillHeightMm) /
              groundTruth.heightMm,
      };
    });

    const solved = solveCupCalibration({
      cupName: 'Test Pint Glass',
      liquidPreset: groundTruth.liquidPreset,
      emptyWeightGrams: groundTruth.emptyWeightGrams,
      isTaredWithCup: false,
      rimDiameterMm: groundTruth.rimDiameterMm,
      levels: captures,
    });

    expect(solved.axialKnotsNorm.length).toBe(16);
    expect(solved.volumeCurve.length).toBe(21);
    expect(solved.glassRefractiveIndex).toBeGreaterThanOrEqual(1.45);
    expect(solved.glassRefractiveIndex).toBeLessThanOrEqual(1.56);
    expect(solved.innerFloorHeightMm).toBeGreaterThan(2);
    expect(solved.calibrationDiagnostics.numLevelsCaptured).toBe(5);
    expect(solved.calibrationDiagnostics.rmsHeightResidualMm).toBeLessThan(8);

    // Volume curve must be strictly non-decreasing
    for (let i = 1; i < solved.volumeCurve.length; i++) {
      expect(solved.volumeCurve[i].volumeMl).toBeGreaterThanOrEqual(
        solved.volumeCurve[i - 1].volumeMl
      );
      expect(solved.volumeCurve[i].heightMm).toBeGreaterThan(
        solved.volumeCurve[i - 1].heightMm
      );
    }
  });
});
