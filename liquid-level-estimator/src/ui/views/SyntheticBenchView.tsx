import { useEffect, useState } from 'react';
import { runLiquidLevelInference } from '../../gpu/inferenceEngine';
import {
  SYNTHETIC_SCENES,
  generateSyntheticCupSweep,
  type SyntheticSceneId,
} from '../../synthetic/syntheticBench';
import type {
  CapturedKeyframe,
  CupProfile,
  GpuBackend,
  InferenceResult,
} from '../../types/models';
import { DiagnosticCanvas, ScoreCurveChart } from '../components/DiagnosticCanvas';

interface SyntheticBenchViewProps {
  profiles: CupProfile[];
}

export function SyntheticBenchView({ profiles }: SyntheticBenchViewProps) {
  const [selectedProfileId, setSelectedProfileId] = useState<string>(profiles[0]?.id ?? '');
  const [trueFillPercent, setTrueFillPercent] = useState<number>(60);
  const [scene, setScene] = useState<SyntheticSceneId>('wood-table-striped');
  const [numViews, setNumViews] = useState<number>(5);
  const [pitchNoiseDeg, setPitchNoiseDeg] = useState<number>(1.0);
  const [backendChoice, setBackendChoice] = useState<'auto' | GpuBackend>('auto');
  const [showOverlay, setShowOverlay] = useState<boolean>(true);

  const [running, setRunning] = useState<boolean>(false);
  const [primaryFrame, setPrimaryFrame] = useState<CapturedKeyframe | null>(null);
  const [result, setResult] = useState<InferenceResult | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const activeProfile =
    profiles.find((p) => p.id === selectedProfileId) ?? profiles[0] ?? null;

  useEffect(() => {
    if (!selectedProfileId && profiles[0]) {
      setSelectedProfileId(profiles[0].id);
    }
  }, [profiles, selectedProfileId]);

  const runSimulation = async () => {
    if (!activeProfile) return;
    setRunning(true);
    setErrorMsg(null);
    // Yield to paint "Running..." state
    await new Promise((r) => setTimeout(r, 20));
    try {
      const sweep = generateSyntheticCupSweep({
        profile: activeProfile,
        trueFillPercent,
        scene,
        numViews,
        width: 256,
        height: 192,
        pitchDeg: 18.5,
        pitchNoiseDeg,
      });

      const inf = await runLiquidLevelInference(sweep.keyframes, activeProfile, {
        forceBackend: backendChoice === 'auto' ? undefined : backendChoice,
        posesOverride: sweep.truePoses,
      });

      setPrimaryFrame(sweep.keyframes[0]);
      setResult(inf);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Synthetic benchmark failed.');
    } finally {
      setRunning(false);
    }
  };

  useEffect(() => {
    if (activeProfile && !result && !running) {
      void runSimulation();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeProfile?.id]);

  if (!activeProfile) {
    return (
      <div className="panel">
        <h2>Synthetic Test Bench</h2>
        <p className="subtitle">No cup profile available. Create or import a cup profile first.</p>
      </div>
    );
  }

  const absErr = result ? Math.abs(result.fillPercent - trueFillPercent) : null;

  return (
    <div className="stack">
      <div>
        <h1>Synthetic Optical Test Bench</h1>
        <p className="subtitle">
          Forward ray-traces a clear glass cup using Snell&apos;s law, TIR, Fresnel
          glare, and solid-base caustics, then runs the full two-pass reverse
          ray-tracing solver to validate accuracy without a physical scale.
        </p>
      </div>

      <section className="panel stack">
        <div className="grid-2">
          <div className="field">
            <label htmlFor="bench-profile">Cup Profile</label>
            <select
              id="bench-profile"
              value={activeProfile.id}
              onChange={(e) => setSelectedProfileId(e.target.value)}
            >
              {profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>

          <div className="field">
            <label htmlFor="bench-scene">Environment &amp; Lighting</label>
            <select
              id="bench-scene"
              value={scene}
              onChange={(e) => setScene(e.target.value as SyntheticSceneId)}
            >
              {SYNTHETIC_SCENES.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
            <span className="hint">
              {SYNTHETIC_SCENES.find((s) => s.id === scene)?.description}
            </span>
          </div>
        </div>

        <div className="grid-3">
          <div className="field">
            <label htmlFor="bench-fill">
              True Fill Level: <span className="mono">{trueFillPercent}%</span>
            </label>
            <input
              id="bench-fill"
              type="range"
              min={0}
              max={95}
              step={5}
              value={trueFillPercent}
              onChange={(e) => setTrueFillPercent(Number(e.target.value))}
            />
          </div>

          <div className="field">
            <label htmlFor="bench-views">
              Sweep Keyframes: <span className="mono">{numViews}</span>
            </label>
            <input
              id="bench-views"
              type="range"
              min={1}
              max={7}
              step={1}
              value={numViews}
              onChange={(e) => setNumViews(Number(e.target.value))}
            />
          </div>

          <div className="field">
            <label htmlFor="bench-pitch-noise">
              IMU Pitch Perturbation: <span className="mono">{pitchNoiseDeg > 0 ? `+${pitchNoiseDeg}°` : `${pitchNoiseDeg}°`}</span>
            </label>
            <input
              id="bench-pitch-noise"
              type="range"
              min={-2}
              max={2}
              step={0.5}
              value={pitchNoiseDeg}
              onChange={(e) => setPitchNoiseDeg(Number(e.target.value))}
            />
          </div>
        </div>

        <div className="row-between">
          <div className="row">
            <label htmlFor="bench-backend" style={{ fontSize: '0.85rem', fontWeight: 600 }}>
              Backend:
            </label>
            <select
              id="bench-backend"
              value={backendChoice}
              onChange={(e) => setBackendChoice(e.target.value as 'auto' | GpuBackend)}
              style={{ minHeight: '36px', padding: '0.25rem 0.6rem', borderRadius: '7px', border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)' }}
            >
              <option value="auto">Auto (Prefer WebGPU)</option>
              <option value="WebGPU">WebGPU Compute</option>
              <option value="WebGL2 Fallback">WebGL2 Fallback</option>
              <option value="CPU Reference">CPU Reference</option>
            </select>
          </div>

          <button
            type="button"
            className="btn btn-primary"
            onClick={runSimulation}
            disabled={running}
          >
            {running ? 'Ray Tracing…' : 'Render & Run Solver'}
          </button>
        </div>
      </section>

      {errorMsg && <div className="banner error">{errorMsg}</div>}

      {result && primaryFrame && (
        <section className="panel stack">
          <div className="row-between">
            <div className="hero-readout">
              <span className="hero-percent mono">
                {result.isEmptyDetected ? 'Empty (0%)' : `${result.fillPercent.toFixed(1)}%`}
              </span>
              <span className="mono" style={{ color: 'var(--muted)' }}>
                ~{result.massGrams.toFixed(0)} g / {result.volumeMl.toFixed(0)} mL
              </span>
              <span className={`badge ${result.confidence.toLowerCase()}`}>
                {result.confidence} Confidence
              </span>
            </div>

            <label className="row" style={{ fontSize: '0.86rem', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={showOverlay}
                onChange={(e) => setShowOverlay(e.target.checked)}
              />
              Diagnostic Overlay
            </label>
          </div>

          <div className="grid-3">
            <div className="metric-tile">
              <div className="metric-label">Ground Truth vs Error</div>
              <div className="metric-value mono">
                {trueFillPercent}%{' '}
                <span
                  style={{
                    fontSize: '0.95rem',
                    color: absErr !== null && absErr <= 5 ? 'var(--ok)' : 'var(--warn)',
                  }}
                >
                  (Δ {absErr?.toFixed(1)}%)
                </span>
              </div>
            </div>
            <div className="metric-tile">
              <div className="metric-label">Inference Latency</div>
              <div className="metric-value mono">{result.latencyMs.toFixed(0)} ms</div>
              <div className="hint mono">{result.backend}</div>
            </div>
            <div className="metric-tile">
              <div className="metric-label">Refined Pitch Δα</div>
              <div className="metric-value mono">
                {result.pitchOffsetDeg > 0 ? `+${result.pitchOffsetDeg}°` : `${result.pitchOffsetDeg}°`}
              </div>
              <div className="hint mono">
                w=({result.adaptiveWeights.wMv.toFixed(2)}, {result.adaptiveWeights.wFlip.toFixed(2)}, {result.adaptiveWeights.wTir.toFixed(2)})
              </div>
            </div>
          </div>

          <div className="panel-subtle" style={{ fontSize: '0.84rem', color: 'var(--muted)' }}>
            {result.adaptiveWeights.sceneHint}
          </div>

          <div className="grid-2">
            <DiagnosticCanvas
              keyframe={primaryFrame}
              pose={result.bestPose}
              profile={activeProfile}
              heightMm={result.heightMm}
              showOverlay={showOverlay}
            />
            <div className="stack">
              <ScoreCurveChart
                curve={result.coarseCurve}
                bestFillPercent={result.fillPercent}
                trueFillPercent={trueFillPercent}
              />
              <div className="panel-subtle stack" style={{ gap: '0.35rem', fontSize: '0.82rem' }}>
                <strong>Legend</strong>
                <span style={{ color: 'var(--muted)' }}>
                  Green solid line = Ground truth ({trueFillPercent}%). Dashed amber line = Solved peak ({result.fillPercent.toFixed(1)}%).
                </span>
              </div>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
