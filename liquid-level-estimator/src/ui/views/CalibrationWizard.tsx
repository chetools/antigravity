import { useEffect, useRef, useState } from 'react';
import { releaseKeyframeResources } from '../../capture/frameProcessor';
import { ImuTracker, type ImuReading } from '../../capture/imuTracker';
import {
  requestCameraAndImuPermissions,
  stopMediaStream,
} from '../../capture/permissions';
import { SweepController, type SweepProgress } from '../../capture/sweepController';
import {
  createDefaultSampleProfile,
  exportDebugBundleJson,
  saveCupProfile,
} from '../../storage/cupRepository';
import { generateSyntheticCupSweep } from '../../synthetic/syntheticBench';
import {
  LIQUID_PRESETS,
  type CalibrationLevelCapture,
  type CapturedKeyframe,
  type CupProfile,
  type DebugBundle,
  type GpuBackend,
} from '../../types/models';
import {
  extractDifferentialWaterlineNorm,
  solveCupCalibration,
} from '../../vision/calibrationSolver';
import { drawCupWireframeOverlay } from '../../vision/wireframeProjector';
import { PitchGauge } from '../components/PitchGauge';

type CalibStep = 'A0' | 'A1' | 'A2' | 'A3';

const RECOMMENDED_TARGETS = [15, 35, 60, 80, 95];

interface CalibrationWizardProps {
  backend: GpuBackend;
  onProfileSaved: (profile: CupProfile) => Promise<void>;
  onCancel: () => void;
}

export function CalibrationWizard({
  backend,
  onProfileSaved,
  onCancel,
}: CalibrationWizardProps) {
  const [step, setStep] = useState<CalibStep>('A0');

  // Step A0 state
  const [cupName, setCupName] = useState('Clear Pint Glass');
  const [presetIdx, setPresetIdx] = useState(0);
  const [rimDiameterStr, setRimDiameterStr] = useState('86');
  const [showGlareTip, setShowGlareTip] = useState(true);
  const [cameraReady, setCameraReady] = useState(false);
  const [imuReady, setImuReady] = useState(false);
  const [permError, setPermError] = useState<string | null>(null);

  // Step A1 / A2 state
  const [emptyWeightStr, setEmptyWeightStr] = useState('340');
  const [isTaredWithCup, setIsTaredWithCup] = useState(false);
  const [pourWeightStr, setPourWeightStr] = useState('');
  const [weightError, setWeightError] = useState<string | null>(null);
  const [levels, setLevels] = useState<CalibrationLevelCapture[]>([]);
  const [pendingFrames, setPendingFrames] = useState<CapturedKeyframe[] | null>(null);
  const [pendingWaterlineNorm, setPendingWaterlineNorm] = useState<number | null>(null);
  const [sweeping, setSweeping] = useState(false);
  const [sweepProgress, setSweepProgress] = useState<SweepProgress | null>(null);

  // Step A3 solved profile
  const [solvedProfile, setSolvedProfile] = useState<CupProfile | null>(null);
  const [saving, setSaving] = useState(false);

  // Camera & IMU refs
  const streamRef = useRef<MediaStream | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const verifyCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const imuRef = useRef<ImuTracker | null>(null);
  const sweepCtrlRef = useRef<SweepController | null>(null);

  const [imuReading, setImuReading] = useState<ImuReading>({
    pitchRad: (18 * Math.PI) / 180,
    rollRad: 0,
    pitchDeg: 18,
    rollDeg: 0,
    yawRateRadPerSec: 0,
    hasLiveSignal: false,
    inSweetSpot: true,
  });

  useEffect(() => {
    const tracker = new ImuTracker();
    imuRef.current = tracker;
    sweepCtrlRef.current = new SweepController();
    const unsub = tracker.subscribe(setImuReading);
    return () => {
      unsub();
      tracker.stop();
      sweepCtrlRef.current?.stop();
      stopMediaStream(streamRef.current);
    };
  }, []);

  // Attach MediaStream whenever video element mounts in A1 or A2
  useEffect(() => {
    const vid = videoRef.current;
    if (vid && streamRef.current) {
      vid.srcObject = streamRef.current;
      void vid.play().catch(() => {});
    }
  }, [step, cameraReady]);

  // Draw framing reticle + sweep progress ring on camera overlay canvas
  useEffect(() => {
    if (step !== 'A1' && step !== 'A2') return;
    const canvas = overlayCanvasRef.current;
    if (!canvas) return;
    canvas.width = 512;
    canvas.height = 384;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, 512, 384);
    // Framing reticle (50-65% frame height with flanking strips)
    const rx = 144;
    const ry = 54;
    const rw = 224;
    const rh = 276;
    ctx.strokeStyle = imuReading.inSweetSpot ? 'rgba(52, 211, 153, 0.9)' : 'rgba(251, 191, 36, 0.9)';
    ctx.lineWidth = 2;
    ctx.setLineDash([8, 6]);
    ctx.strokeRect(rx, ry, rw, rh);
    ctx.setLineDash([]);

    // Flanking strip indicators
    ctx.fillStyle = 'rgba(56, 189, 248, 0.14)';
    ctx.fillRect(rx - 52, ry, 44, rh);
    ctx.fillRect(rx + rw + 8, ry, 44, rh);

    // Instant Sanity Check waterline preview line in A2
    if (pendingWaterlineNorm !== null && step === 'A2') {
      const yLine = ry + rh * (1 - pendingWaterlineNorm);
      ctx.strokeStyle = '#f59e0b';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(rx + 8, yLine);
      ctx.lineTo(rx + rw - 8, yLine);
      ctx.stroke();
    }

    // Arc progress bar at bottom
    if (sweepProgress) {
      ctx.fillStyle = 'rgba(15, 23, 32, 0.72)';
      ctx.fillRect(80, 348, 352, 16);
      ctx.fillStyle = '#38bdf8';
      ctx.fillRect(82, 350, 348 * sweepProgress.progressRatio, 12);
    }
  }, [step, imuReading, sweepProgress, pendingWaterlineNorm]);

  // Draw verification wireframe in Step A3
  useEffect(() => {
    if (step !== 'A3' || !solvedProfile) return;
    const canvas = verifyCanvasRef.current;
    if (!canvas) return;
    const sampleLevel = levels[levels.length - 1];
    const sampleKf = sampleLevel?.keyframes[0];
    canvas.width = sampleKf ? sampleKf.width : 384;
    canvas.height = sampleKf ? sampleKf.height : 288;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    if (sampleKf) {
      ctx.putImageData(new ImageData(new Uint8ClampedArray(sampleKf.rgba), sampleKf.width, sampleKf.height), 0, 0);
    } else {
      ctx.fillStyle = '#0e141b';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }

    const lastWaterMm =
      solvedProfile.volumeCurve[solvedProfile.volumeCurve.length - 1]?.heightMm ??
      solvedProfile.heightMm * 0.85;
    drawCupWireframeOverlay(
      ctx,
      canvas.width,
      canvas.height,
      solvedProfile,
      (18.5 * Math.PI) / 180,
      0,
      {
        showInnerCavity: true,
        waterlineHeightMm: lastWaterMm,
      }
    );
  }, [step, solvedProfile, levels]);

  const handleEnableSensors = async () => {
    setPermError(null);
    const res = await requestCameraAndImuPermissions();
    setCameraReady(res.cameraGranted);
    setImuReady(res.imuGranted);
    if (res.stream) {
      stopMediaStream(streamRef.current);
      streamRef.current = res.stream;
    }
    if (res.imuGranted) {
      imuRef.current?.start();
    }
    if (res.errorMessage) {
      setPermError(res.errorMessage);
    }
  };

  const startLiveSweep = (isEmpty: boolean) => {
    if (!videoRef.current || !imuRef.current || !sweepCtrlRef.current) return;
    setSweeping(true);
    setPendingFrames(null);
    setPendingWaterlineNorm(null);
    sweepCtrlRef.current.start(
      videoRef.current,
      imuRef.current,
      {
        targetCount: isEmpty ? 7 : 6,
        targetArcDeg: 75,
        durationMs: 3200,
        minSharpness: 3.0,
      },
      (p) => setSweepProgress(p),
      (frames) => {
        setSweeping(false);
        setPendingFrames(frames);
        if (!isEmpty && levels[0]?.keyframes[0] && frames[0]) {
          const norm = extractDifferentialWaterlineNorm(levels[0].keyframes[0], frames[0]);
          setPendingWaterlineNorm(norm);
        }
      }
    );
  };

  const simulateSyntheticSweep = (fillPct: number) => {
    const sample = createDefaultSampleProfile();
    const synth = generateSyntheticCupSweep({
      profile: sample,
      trueFillPercent: fillPct,
      scene: 'metal-scale',
      numViews: 6,
      width: 256,
      height: 192,
      pitchDeg: imuReading.pitchDeg,
    });
    setPendingFrames(synth.keyframes);
    if (fillPct > 0 && levels[0]?.keyframes[0] && synth.keyframes[0]) {
      const norm = extractDifferentialWaterlineNorm(levels[0].keyframes[0], synth.keyframes[0]);
      setPendingWaterlineNorm(norm);
    }
  };

  const commitEmptyLevel = () => {
    if (!pendingFrames || pendingFrames.length === 0) return;
    const m0 = isTaredWithCup ? 0 : Math.max(0, Number(emptyWeightStr) || 0);
    setLevels([
      {
        levelIndex: 0,
        targetFillHintPercent: 0,
        scaleReadingGrams: m0,
        netLiquidGrams: 0,
        keyframes: pendingFrames,
      },
    ]);
    setPendingFrames(null);
    setPendingWaterlineNorm(null);
    setSweepProgress(null);
    setPourWeightStr(isTaredWithCup ? '65' : String(m0 + 65));
    setStep('A2');
  };

  const commitPourLevel = () => {
    setWeightError(null);
    if (!pendingFrames || pendingFrames.length === 0) return;
    const emptyW = levels[0]?.scaleReadingGrams ?? 0;
    const reading = Number(pourWeightStr);
    const prevMax = levels[levels.length - 1]?.scaleReadingGrams ?? emptyW;
    if (!Number.isFinite(reading) || reading <= prevMax) {
      setWeightError(`Scale reading must be greater than previous reading (${prevMax.toFixed(1)} g).`);
      return;
    }

    const pourIdx = levels.length;
    const targetHint = RECOMMENDED_TARGETS[Math.min(pourIdx - 1, RECOMMENDED_TARGETS.length - 1)] ?? 90;
    const nextLevel: CalibrationLevelCapture = {
      levelIndex: pourIdx,
      targetFillHintPercent: targetHint,
      scaleReadingGrams: reading,
      netLiquidGrams: Number((reading - emptyW).toFixed(1)),
      keyframes: pendingFrames,
      previewWaterlineNorm: pendingWaterlineNorm ?? undefined,
    };

    const updated = [...levels, nextLevel];
    setLevels(updated);
    setPendingFrames(null);
    setPendingWaterlineNorm(null);
    setSweepProgress(null);
    setPourWeightStr(String(Math.round(reading + 80)));
  };

  const runCalibrationSolve = () => {
    const rimNum = Number(rimDiameterStr);
    const profile = solveCupCalibration({
      cupName,
      liquidPreset: LIQUID_PRESETS[presetIdx],
      emptyWeightGrams: levels[0]?.scaleReadingGrams ?? 0,
      isTaredWithCup,
      rimDiameterMm: Number.isFinite(rimNum) && rimNum > 20 ? rimNum : null,
      levels,
    });
    setSolvedProfile(profile);
    setStep('A3');
  };

  const handleSaveProfile = async () => {
    if (!solvedProfile) return;
    setSaving(true);
    try {
      await saveCupProfile(solvedProfile);
      // Discard all calibration frames from memory immediately (Spec Step A3)
      for (const lvl of levels) releaseKeyframeResources(lvl.keyframes);
      setLevels([]);
      await onProfileSaved(solvedProfile);
    } finally {
      setSaving(false);
    }
  };

  const handleExportDebugBundle = () => {
    if (!solvedProfile) return;
    const bundle: DebugBundle = {
      exportedAtIso: new Date().toISOString(),
      appVersion: '1.0.0',
      profile: solvedProfile,
      levelsSummary: levels.map((l) => ({
        levelIndex: l.levelIndex,
        scaleReadingGrams: l.scaleReadingGrams,
        netLiquidGrams: l.netLiquidGrams,
        numKeyframes: l.keyframes.length,
        previewWaterlineNorm: l.previewWaterlineNorm,
        meanPitchDeg:
          l.keyframes.length > 0
            ? Number(
                (
                  (l.keyframes.reduce((s, k) => s + k.imuPitchRad, 0) / l.keyframes.length) *
                  (180 / Math.PI)
                ).toFixed(1)
              )
            : 18,
        meanSharpness:
          l.keyframes.length > 0
            ? Number(
                (
                  l.keyframes.reduce((s, k) => s + k.sharpnessScore, 0) / l.keyframes.length
                ).toFixed(1)
              )
            : 0,
      })),
    };
    exportDebugBundleJson(bundle);
  };

  const poursCompleted = Math.max(0, levels.length - 1);
  const nextTargetHint =
    RECOMMENDED_TARGETS[Math.min(poursCompleted, RECOMMENDED_TARGETS.length - 1)] ?? 95;

  return (
    <div className="stack">
      <div className="row-between">
        <div>
          <h1>Phase 1 · On-Scale Cup Calibration</h1>
          <p className="subtitle" style={{ marginBottom: 0 }}>
            Solves a purely geometric &amp; optical 3D digital twin—zero scale appearance saved.
          </p>
        </div>
        <button type="button" className="btn btn-sm" onClick={onCancel}>
          Cancel
        </button>
      </div>

      <nav className="stepper" aria-label="Calibration steps">
        <span className={`step-item ${step === 'A0' ? 'active' : 'done'}`}>A0 · Setup</span>
        <span className={`step-item ${step === 'A1' ? 'active' : step === 'A2' || step === 'A3' ? 'done' : ''}`}>
          A1 · Empty (0%)
        </span>
        <span className={`step-item ${step === 'A2' ? 'active' : step === 'A3' ? 'done' : ''}`}>
          A2 · Pours ({poursCompleted}/4–8)
        </span>
        <span className={`step-item ${step === 'A3' ? 'active' : ''}`}>A3 · Verify &amp; Save</span>
      </nav>

      {/* STEP A0 */}
      {step === 'A0' && (
        <section className="panel stack">
          <div className="row-between">
            <span className="hint">
              Active GPU Backend: <strong className="mono">{backend}</strong>
            </span>
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleEnableSensors}
            >
              {cameraReady ? 'Camera & Motion Ready ✓' : 'Enable Camera & Motion Sensors'}
            </button>
          </div>

          {permError && (
            <div className="banner warn">
              <span>{permError} (You can still test the full wizard using Simulated Scale Capture.)</span>
            </div>
          )}

          {showGlareTip && (
            <div className="banner">
              <div>
                <strong>Metal Scale Glare Tip:</strong> If your kitchen scale pan is mirror-like chrome,
                place a plain sheet of paper or napkin on the scale and press <strong>Tare</strong> before
                starting. This improves bottom-edge detection without affecting weights.
              </div>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setShowGlareTip(false)}
              >
                Dismiss
              </button>
            </div>
          )}

          <div className="grid-2">
            <div className="field">
              <label htmlFor="calib-cup-name">Cup Name</label>
              <span className="hint">Required identifier stored in IndexedDB</span>
              <input
                id="calib-cup-name"
                type="text"
                required
                value={cupName}
                onChange={(e) => setCupName(e.target.value)}
                placeholder="e.g., Clear Pint Glass"
              />
              <div className="error-msg">Please enter a name for this cup.</div>
            </div>

            <div className="field">
              <label htmlFor="calib-preset">Liquid Preset</label>
              <span className="hint">Refractive index n and density ρ</span>
              <select
                id="calib-preset"
                value={presetIdx}
                onChange={(e) => setPresetIdx(Number(e.target.value))}
              >
                {LIQUID_PRESETS.map((lp, idx) => (
                  <option key={lp.name} value={idx}>
                    {lp.name} (n={lp.refractiveIndex}, ρ={lp.densityGPerMl} g/mL)
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="field">
            <label htmlFor="calib-rim-mm">Outer Top Rim Diameter in mm (optional, recommended)</label>
            <span className="hint">
              Locks absolute metric scale cleanly so water weights directly solve inner wall &amp; solid base thickness.
            </span>
            <input
              id="calib-rim-mm"
              type="number"
              min={25}
              max={160}
              step={0.5}
              value={rimDiameterStr}
              onChange={(e) => setRimDiameterStr(e.target.value)}
              placeholder="e.g., 86"
            />
          </div>

          <div className="row-between">
            <span className="hint">
              Sensors: Camera {cameraReady ? '✓' : '—'} · IMU {imuReady ? '✓' : '—'}
            </span>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!cupName.trim()}
              onClick={() => setStep('A1')}
            >
              Continue to Empty Cup (0%) →
            </button>
          </div>
        </section>
      )}

      {/* STEP A1: EMPTY CUP */}
      {step === 'A1' && (
        <section className="panel stack">
          <div>
            <h2>Step A1 · Empty Cup Capture (0%)</h2>
            <p className="hint" style={{ margin: 0 }}>
              Place the empty cup on the scale, enter its weight, and keep the cup stationary for all pours.
            </p>
          </div>

          <div className="grid-2">
            <div className="field">
              <label htmlFor="empty-weight">Empty Cup Weight m₀ (grams)</label>
              <input
                id="empty-weight"
                type="number"
                min={0}
                step={0.1}
                disabled={isTaredWithCup}
                value={isTaredWithCup ? '0' : emptyWeightStr}
                onChange={(e) => setEmptyWeightStr(e.target.value)}
              />
            </div>

            <label className="row" style={{ alignSelf: 'end', minHeight: '44px', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={isTaredWithCup}
                onChange={(e) => setIsTaredWithCup(e.target.checked)}
              />
              <span>I pressed Tare with the empty cup on the scale (m₀ = 0 g)</span>
            </label>
          </div>

          <PitchGauge
            reading={imuReading}
            onSimulatePitch={(d) => imuRef.current?.setSimulatedPitchDeg(d)}
          />

          <div className="camera-stage">
            <video ref={videoRef} playsInline muted />
            <canvas ref={overlayCanvasRef} />
            <div className="hud-top">
              <span className={`hud-pill ${imuReading.inSweetSpot ? 'ok' : 'warn'}`}>
                Pitch {imuReading.pitchDeg.toFixed(1)}°
              </span>
              <span className="hud-pill">
                {sweeping
                  ? `Sweeping ${sweepProgress?.capturedCount ?? 0}/7…`
                  : pendingFrames
                    ? `Captured ${pendingFrames.length} sharp keyframes`
                    : 'Pan 60°–90° arc smoothly'}
              </span>
            </div>
          </div>

          <div className="row-between">
            <div className="row">
              {cameraReady && (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={sweeping}
                  onClick={() => startLiveSweep(true)}
                >
                  {sweeping ? 'Capturing Arc…' : 'Start Empty-Cup Sweep'}
                </button>
              )}
              <button
                type="button"
                className="btn"
                disabled={sweeping}
                onClick={() => simulateSyntheticSweep(0)}
              >
                Simulate Empty Sweep (Metal Scale)
              </button>
            </div>

            <button
              type="button"
              className="btn btn-primary"
              disabled={!pendingFrames}
              onClick={commitEmptyLevel}
            >
              Confirm Empty Cup →
            </button>
          </div>
        </section>
      )}

      {/* STEP A2: INCREMENTAL POURS */}
      {step === 'A2' && (
        <section className="panel stack">
          <div className="row-between">
            <div>
              <h2>Step A2 · Pour Checkpoint #{poursCompleted + 1} (Target ≈ {nextTargetHint}%)</h2>
              <p className="hint" style={{ margin: 0 }}>
                Pour liquid to roughly {nextTargetHint}% without moving the cup on the scale, enter the scale reading, and sweep.
              </p>
            </div>
            <span className="badge mono">
              {poursCompleted} of 4–8 pours logged
            </span>
          </div>

          <div className="grid-2">
            <div className="field">
              <label htmlFor="pour-weight">Total Scale Reading mₖ (grams)</label>
              <input
                id="pour-weight"
                type="number"
                min={0}
                step={0.1}
                value={pourWeightStr}
                onChange={(e) => setPourWeightStr(e.target.value)}
              />
            </div>

            <div className="metric-tile">
              <div className="metric-label">Computed Net Liquid Δmₖ</div>
              <div className="metric-value mono">
                {Math.max(0, (Number(pourWeightStr) || 0) - (levels[0]?.scaleReadingGrams ?? 0)).toFixed(1)} g
              </div>
            </div>
          </div>

          {weightError && <div className="banner error">{weightError}</div>}

          <PitchGauge
            reading={imuReading}
            onSimulatePitch={(d) => imuRef.current?.setSimulatedPitchDeg(d)}
          />

          <div className="camera-stage">
            <video ref={videoRef} playsInline muted />
            <canvas ref={overlayCanvasRef} />
            <div className="hud-top">
              <span className={`hud-pill ${imuReading.inSweetSpot ? 'ok' : 'warn'}`}>
                Pitch {imuReading.pitchDeg.toFixed(1)}°
              </span>
              <span className="hud-pill">
                {pendingWaterlineNorm !== null
                  ? `Sanity Check: waterline at ${(pendingWaterlineNorm * 100).toFixed(0)}% height`
                  : sweeping
                    ? `Capturing ${sweepProgress?.capturedCount ?? 0}/6…`
                    : 'Pan 60°–90° arc'}
              </span>
            </div>
          </div>

          <div className="row-between">
            <div className="row">
              {cameraReady && (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={sweeping}
                  onClick={() => startLiveSweep(false)}
                >
                  {sweeping ? 'Capturing…' : 'Capture Pour Sweep'}
                </button>
              )}
              <button
                type="button"
                className="btn"
                disabled={sweeping}
                onClick={() => simulateSyntheticSweep(nextTargetHint)}
              >
                Simulate {nextTargetHint}% Pour
              </button>
              {pendingFrames && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setPendingFrames(null);
                    setPendingWaterlineNorm(null);
                  }}
                >
                  Retake Sweep
                </button>
              )}
            </div>

            <div className="row">
              {pendingFrames && poursCompleted < 8 && (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={commitPourLevel}
                >
                  Looks Good — Log Pour
                </button>
              )}
              {poursCompleted >= 4 && (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={runCalibrationSolve}
                >
                  Solve &amp; Verify Profile →
                </button>
              )}
            </div>
          </div>

          {poursCompleted > 0 && (
            <div className="panel-subtle stack" style={{ gap: '0.35rem', fontSize: '0.82rem' }}>
              <strong>Logged Checkpoints</strong>
              <div className="row mono">
                {levels.slice(1).map((l) => (
                  <span key={l.levelIndex} className="badge">
                    #{l.levelIndex}: +{l.netLiquidGrams} g
                  </span>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      {/* STEP A3: SOLVE, VERIFY & SAVE */}
      {step === 'A3' && solvedProfile && (
        <section className="panel stack">
          <div className="row-between">
            <div>
              <h2>Step A3 · Calibration Verification Card</h2>
              <p className="hint" style={{ margin: 0 }}>
                Review the solved outer wall, inner cavity, and solid base floor before saving.
              </p>
            </div>
            <span
              className={`badge ${
                solvedProfile.calibrationDiagnostics.quality === 'Good'
                  ? 'good'
                  : solvedProfile.calibrationDiagnostics.quality === 'Fair'
                    ? 'fair'
                    : 'retake'
              }`}
            >
              Fit Quality: {solvedProfile.calibrationDiagnostics.quality}
            </span>
          </div>

          <div className="grid-3">
            <div className="metric-tile">
              <div className="metric-label">Cup Height / Base Floor</div>
              <div className="metric-value mono">
                {solvedProfile.heightMm} / {solvedProfile.innerFloorHeightMm} mm
              </div>
            </div>
            <div className="metric-tile">
              <div className="metric-label">Solved Glass Index n</div>
              <div className="metric-value mono">{solvedProfile.glassRefractiveIndex}</div>
            </div>
            <div className="metric-tile">
              <div className="metric-label">RMS Volume / Height Residual</div>
              <div className="metric-value mono">
                {solvedProfile.calibrationDiagnostics.rmsVolumeResidualMl} mL ·{' '}
                {solvedProfile.calibrationDiagnostics.rmsHeightResidualMm} mm
              </div>
            </div>
          </div>

          <canvas
            ref={verifyCanvasRef}
            className="diag-canvas"
            aria-label="Calibration wireframe verification overlay"
          />
          <div className="legend-row">
            <span>
              <span className="legend-swatch" style={{ background: '#38bdf8' }} />
              Outer wall R_out(z)
            </span>
            <span>
              <span className="legend-swatch" style={{ background: '#f87171' }} />
              Solid base floor z_floor
            </span>
            <span>
              <span className="legend-swatch" style={{ background: '#f59e0b' }} />
              Predicted top waterline
            </span>
          </div>

          <div className="row-between">
            <button
              type="button"
              className="btn"
              onClick={handleExportDebugBundle}
            >
              Export Debug Bundle (JSON)
            </button>
            <div className="row">
              <button
                type="button"
                className="btn"
                onClick={() => setStep('A2')}
              >
                ← Back to Pours
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={saving}
                onClick={handleSaveProfile}
              >
                {saving ? 'Saving…' : 'Save Cup Profile to IndexedDB'}
              </button>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
