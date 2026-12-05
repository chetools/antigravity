import { useEffect, useRef, useState } from 'react';
import { releaseKeyframeResources } from '../../capture/frameProcessor';
import { ImuTracker, type ImuReading } from '../../capture/imuTracker';
import {
  requestCameraAndImuPermissions,
  stopMediaStream,
} from '../../capture/permissions';
import { SweepController, type SweepProgress } from '../../capture/sweepController';
import { runLiquidLevelInference } from '../../gpu/inferenceEngine';
import type {
  CapturedKeyframe,
  CupProfile,
  InferenceResult,
} from '../../types/models';
import { drawCupWireframeOverlay } from '../../vision/wireframeProjector';
import { DiagnosticCanvas, ScoreCurveChart } from '../components/DiagnosticCanvas';
import { PitchGauge } from '../components/PitchGauge';

type MeasureStep = 'B1' | 'B2' | 'B3';

interface MeasurementWizardProps {
  profiles: CupProfile[];
  initialProfileId?: string;
  onGoToCalibrate: () => void;
}

export function MeasurementWizard({
  profiles,
  initialProfileId,
  onGoToCalibrate,
}: MeasurementWizardProps) {
  const [step, setStep] = useState<MeasureStep>('B1');
  const [selectedProfileId, setSelectedProfileId] = useState<string>(
    initialProfileId ?? profiles[0]?.id ?? ''
  );
  const [wireframeScale, setWireframeScale] = useState<number>(1.0);
  const [singleAngleFallback, setSingleAngleFallback] = useState<boolean>(false);

  const [cameraReady, setCameraReady] = useState(false);
  const [permError, setPermError] = useState<string | null>(null);
  const [sweepProgress, setSweepProgress] = useState<SweepProgress | null>(null);
  const [inferring, setInferring] = useState(false);
  const [result, setResult] = useState<InferenceResult | null>(null);
  const [primaryFrame, setPrimaryFrame] = useState<CapturedKeyframe | null>(null);
  const [showDiagOverlay, setShowDiagOverlay] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const streamRef = useRef<MediaStream | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const imuRef = useRef<ImuTracker | null>(null);
  const sweepCtrlRef = useRef<SweepController | null>(null);

  const [imuReading, setImuReading] = useState<ImuReading>({
    pitchRad: (18.5 * Math.PI) / 180,
    rollRad: 0,
    pitchDeg: 18.5,
    rollDeg: 0,
    yawRateRadPerSec: 0,
    hasLiveSignal: false,
    inSweetSpot: true,
  });

  const activeProfile =
    profiles.find((p) => p.id === selectedProfileId) ?? profiles[0] ?? null;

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

  useEffect(() => {
    const vid = videoRef.current;
    if (vid && streamRef.current) {
      vid.srcObject = streamRef.current;
      void vid.play().catch(() => {});
    }
  }, [step, cameraReady]);

  // Real-time parametric wireframe projection using live IMU pitch & roll (Step B1 & B2)
  useEffect(() => {
    if ((step !== 'B1' && step !== 'B2') || !activeProfile) return;
    const canvas = overlayCanvasRef.current;
    if (!canvas) return;
    canvas.width = 512;
    canvas.height = 384;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, 512, 384);
    drawCupWireframeOverlay(
      ctx,
      512,
      384,
      activeProfile,
      imuReading.pitchRad,
      imuReading.rollRad,
      {
        scaleFactor: wireframeScale,
        showInnerCavity: false,
        outerColor: imuReading.inSweetSpot
          ? 'rgba(52, 211, 153, 0.95)'
          : 'rgba(56, 189, 248, 0.9)',
      }
    );

    if (step === 'B2' && sweepProgress) {
      ctx.fillStyle = 'rgba(10, 14, 19, 0.78)';
      ctx.fillRect(86, 344, 340, 18);
      ctx.fillStyle = '#38bdf8';
      ctx.fillRect(88, 346, 336 * sweepProgress.progressRatio, 14);
    }
  }, [step, activeProfile, imuReading, wireframeScale, sweepProgress]);

  const handleEnableCamera = async () => {
    setPermError(null);
    const res = await requestCameraAndImuPermissions();
    setCameraReady(res.cameraGranted);
    if (res.stream) {
      stopMediaStream(streamRef.current);
      streamRef.current = res.stream;
    }
    if (res.imuGranted) {
      imuRef.current?.start();
    }
    if (res.errorMessage) setPermError(res.errorMessage);
  };

  const startMeasurementSweep = () => {
    if (!activeProfile || !videoRef.current || !imuRef.current || !sweepCtrlRef.current) return;
    setErrorMsg(null);
    setResult(null);
    setStep('B2');

    sweepCtrlRef.current.start(
      videoRef.current,
      imuRef.current,
      {
        targetCount: singleAngleFallback ? 1 : 6,
        targetArcDeg: singleAngleFallback ? 0 : 50,
        durationMs: singleAngleFallback ? 250 : 2100,
        minSharpness: 3.0,
      },
      (p) => setSweepProgress(p),
      async (frames) => {
        setInferring(true);
        try {
          const inf = await runLiquidLevelInference(frames, activeProfile);
          setPrimaryFrame(frames[0]);
          setResult(inf);
          releaseKeyframeResources(frames);
          setStep('B3');
        } catch (err) {
          setErrorMsg(err instanceof Error ? err.message : 'Inference failed.');
          setStep('B1');
        } finally {
          setInferring(false);
        }
      }
    );
  };

  if (!activeProfile) {
    return (
      <section className="panel stack">
        <h2>No Calibrated Cups Found</h2>
        <p className="subtitle">
          Run Phase 1 Calibration on a kitchen scale once to create a reusable CupProfile.
        </p>
        <div>
          <button type="button" className="btn btn-primary" onClick={onGoToCalibrate}>
            Start Phase 1 Calibration →
          </button>
        </div>
      </section>
    );
  }

  return (
    <div className="stack">
      <div>
        <h1>Phase 2 · Scale-Free Measurement</h1>
        <p className="subtitle">
          Align the live wireframe with your calibrated cup on any surface, then sweep a smooth 2-second arc.
        </p>
      </div>

      <nav className="stepper" aria-label="Measurement steps">
        <span className={`step-item ${step === 'B1' ? 'active' : 'done'}`}>B1 · Align Cup</span>
        <span className={`step-item ${step === 'B2' ? 'active' : step === 'B3' ? 'done' : ''}`}>
          B2 · 2s Mini-Arc
        </span>
        <span className={`step-item ${step === 'B3' ? 'active' : ''}`}>B3 · Result &amp; Diagnostics</span>
      </nav>

      {errorMsg && <div className="banner error">{errorMsg}</div>}

      {(step === 'B1' || step === 'B2') && (
        <section className="panel stack">
          <div className="grid-2">
            <div className="field">
              <label htmlFor="measure-cup">Calibrated Cup Profile</label>
              <select
                id="measure-cup"
                value={activeProfile.id}
                disabled={step === 'B2'}
                onChange={(e) => setSelectedProfileId(e.target.value)}
              >
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.liquidPreset.name})
                  </option>
                ))}
              </select>
            </div>

            <div className="field">
              <label htmlFor="wireframe-scale">
                Wireframe Scale Match: <span className="mono">{Math.round(wireframeScale * 100)}%</span>
              </label>
              <input
                id="wireframe-scale"
                type="range"
                min={0.65}
                max={1.35}
                step={0.02}
                value={wireframeScale}
                disabled={step === 'B2'}
                onChange={(e) => setWireframeScale(Number(e.target.value))}
              />
            </div>
          </div>

          <div className="banner">
            <span>
              Tip: Keep at least one cup width of open space behind the glass for clean cylindrical-lens inversion.
            </span>
          </div>

          {permError && <div className="banner warn">{permError}</div>}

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
                {inferring
                  ? 'Running Reverse Ray Tracing…'
                  : step === 'B2'
                    ? `Pan 40°–60° · ${sweepProgress?.capturedCount ?? 0}/${singleAngleFallback ? 1 : 6}`
                    : 'Match cup to wireframe'}
              </span>
            </div>
          </div>

          <div className="row-between">
            <label className="row" style={{ fontSize: '0.86rem', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={singleAngleFallback}
                disabled={step === 'B2'}
                onChange={(e) => setSingleAngleFallback(e.target.checked)}
              />
              <span>Single-Angle Fallback (cramped space)</span>
            </label>

            <div className="row">
              {!cameraReady ? (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={handleEnableCamera}
                >
                  Enable Rear Camera &amp; IMU
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={step === 'B2' || inferring}
                  onClick={startMeasurementSweep}
                >
                  {step === 'B2'
                    ? inferring
                      ? 'Solving…'
                      : 'Capturing Sweep…'
                    : singleAngleFallback
                      ? 'Capture Single Shot'
                      : 'Measure (2s Arc Sweep)'}
                </button>
              )}
            </div>
          </div>
        </section>
      )}

      {step === 'B3' && result && primaryFrame && (
        <section className="panel stack">
          <div className="row-between">
            <div className="hero-readout">
              <span className="hero-percent mono">
                {result.isEmptyDetected ? 'Empty (0%)' : `${result.fillPercent.toFixed(1)}% Full`}
              </span>
              <span className="mono" style={{ color: 'var(--muted)', fontSize: '1.1rem' }}>
                ~{result.massGrams.toFixed(0)} g / {result.volumeMl.toFixed(0)} mL
              </span>
              <span className={`badge ${result.confidence.toLowerCase()}`}>
                {result.confidence} Confidence (±{result.uncertaintyPercent}%)
              </span>
            </div>

            <label className="row" style={{ fontSize: '0.86rem', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={showDiagOverlay}
                onChange={(e) => setShowDiagOverlay(e.target.checked)}
              />
              Diagnostic Overlay
            </label>
          </div>

          {result.warnings.length > 0 && (
            <div className="banner warn">
              <div>
                {result.warnings.map((w) => (
                  <div key={w}>{w}</div>
                ))}
              </div>
            </div>
          )}

          <div className="grid-3">
            <div className="metric-tile">
              <div className="metric-label">Compute Backend &amp; Latency</div>
              <div className="metric-value mono">{result.latencyMs.toFixed(0)} ms</div>
              <div className="hint mono">{result.backend}</div>
            </div>
            <div className="metric-tile">
              <div className="metric-label">Refined Pitch Offset Δα</div>
              <div className="metric-value mono">
                {result.pitchOffsetDeg > 0 ? `+${result.pitchOffsetDeg}°` : `${result.pitchOffsetDeg}°`}
              </div>
              <div className="hint mono">Pass 2 Joint (h, Δα)</div>
            </div>
            <div className="metric-tile">
              <div className="metric-label">Adaptive Weights</div>
              <div className="metric-value mono" style={{ fontSize: '1.05rem' }}>
                MV {result.adaptiveWeights.wMv.toFixed(2)} · Flip {result.adaptiveWeights.wFlip.toFixed(2)} · TIR {result.adaptiveWeights.wTir.toFixed(2)}
              </div>
              <div className="hint">{result.adaptiveWeights.sceneHint}</div>
            </div>
          </div>

          <div className="grid-2">
            <DiagnosticCanvas
              keyframe={primaryFrame}
              pose={result.bestPose}
              profile={activeProfile}
              heightMm={result.heightMm}
              showOverlay={showDiagOverlay}
            />
            <ScoreCurveChart
              curve={result.coarseCurve}
              bestFillPercent={result.fillPercent}
            />
          </div>

          <div className="row-between">
            <button
              type="button"
              className="btn"
              onClick={() => {
                setSingleAngleFallback(true);
                setStep('B1');
              }}
            >
              Adjust Pitch / Single-Shot Retry
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setStep('B1')}
            >
              Measure Again
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
