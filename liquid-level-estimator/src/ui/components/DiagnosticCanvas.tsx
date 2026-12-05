import { useEffect, useRef } from 'react';
import { computeDiagnosticMap } from '../../gpu/cpuReference';
import type {
  CameraPose,
  CapturedKeyframe,
  CupProfile,
  ScoreSample,
} from '../../types/models';
import {
  ZONE_MENISCUS_EDGE,
  ZONE_NONE,
  ZONE_SOLID_BASE,
  ZONE_TIR_BAND,
  profileToFrustumParams,
} from '../../types/models';
import { projectPoint } from '../../vision/math3d';

interface DiagnosticCanvasProps {
  keyframe: CapturedKeyframe;
  pose: CameraPose;
  profile: CupProfile;
  heightMm: number;
  showOverlay: boolean;
}

/**
 * Diagnostic Visualization Render Pass (Spec Section 7.3):
 * - Cyan outline: calibrated outer silhouette & rim verification
 * - Gold highlight: ray-traced TIR_BAND and predicted meniscus curve
 * - Translucent red mask: low-W(u,v) Fresnel glare-suppressed zones & SOLID_BASE
 */
export function DiagnosticCanvas({
  keyframe,
  pose,
  profile,
  heightMm,
  showOverlay,
}: DiagnosticCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.width = keyframe.width;
    canvas.height = keyframe.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const out = new Uint8ClampedArray(keyframe.rgba);

    if (showOverlay) {
      const frustum = profileToFrustumParams(profile);
      const diag = computeDiagnosticMap(
        keyframe.width,
        keyframe.height,
        pose,
        frustum,
        heightMm
      );

      for (let i = 0; i < diag.zones.length; i++) {
        const z = diag.zones[i];
        if (z === ZONE_NONE) continue;
        const w = diag.fresnelWeights[i];
        const o = i * 4;

        if (z === ZONE_TIR_BAND || z === ZONE_MENISCUS_EDGE) {
          // Gold highlight (#f59e0b)
          out[o] = Math.min(255, Math.round(out[o] * 0.4 + 245 * 0.6));
          out[o + 1] = Math.min(255, Math.round(out[o + 1] * 0.4 + 158 * 0.6));
          out[o + 2] = Math.min(255, Math.round(out[o + 2] * 0.4 + 11 * 0.6));
        } else if (z === ZONE_SOLID_BASE || w < 0.72) {
          // Translucent red mask (#ef4444) for solid base & grazing Fresnel glare suppression
          out[o] = Math.min(255, Math.round(out[o] * 0.55 + 239 * 0.45));
          out[o + 1] = Math.min(255, Math.round(out[o + 1] * 0.55 + 68 * 0.45));
          out[o + 2] = Math.min(255, Math.round(out[o + 2] * 0.55 + 68 * 0.45));
        }
      }

      const img = new ImageData(out, keyframe.width, keyframe.height);
      ctx.putImageData(img, 0, 0);

      // Draw Cyan outer silhouette & rim verification
      const rOutTop = frustum.rOut0 + frustum.sOut * frustum.heightMm;
      const drawRing = (zVal: number, rad: number, color: string, lw: number) => {
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = lw;
        ctx.beginPath();
        for (let s = 0; s <= 40; s++) {
          const a = (s / 40) * Math.PI * 2;
          const [u, v] = projectPoint(pose, [rad * Math.cos(a), rad * Math.sin(a), zVal]);
          if (s === 0) ctx.moveTo(u, v);
          else ctx.lineTo(u, v);
        }
        ctx.stroke();
        ctx.restore();
      };

      drawRing(frustum.heightMm, rOutTop, '#22d3ee', 1.8);
      drawRing(0, frustum.rOut0, 'rgba(34, 211, 238, 0.7)', 1.4);

      ctx.save();
      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = 1.6;
      for (const sign of [-1, 1]) {
        const [u0, v0] = projectPoint(pose, [sign * frustum.rOut0, 0, 0]);
        const [u1, v1] = projectPoint(pose, [sign * rOutTop, 0, frustum.heightMm]);
        ctx.beginPath();
        ctx.moveTo(u0, v0);
        ctx.lineTo(u1, v1);
        ctx.stroke();
      }
      ctx.restore();

      // Predicted meniscus ellipse in crisp gold
      if (heightMm > frustum.zFloor + 0.5) {
        const rWater = frustum.rIn0 + frustum.sIn * (heightMm - frustum.zFloor);
        drawRing(heightMm, rWater, '#fbbf24', 1.8);
      }
    } else {
      const img = new ImageData(out, keyframe.width, keyframe.height);
      ctx.putImageData(img, 0, 0);
    }
  }, [keyframe, pose, profile, heightMm, showOverlay]);

  return (
    <div className="stack" style={{ gap: '0.5rem' }}>
      <canvas
        ref={canvasRef}
        className="diag-canvas"
        aria-label="Diagnostic ray-tracing overlay on primary keyframe"
      />
      {showOverlay && (
        <div className="legend-row">
          <span>
            <span className="legend-swatch" style={{ background: '#22d3ee' }} />
            Calibrated outer silhouette
          </span>
          <span>
            <span className="legend-swatch" style={{ background: '#f59e0b' }} />
            TIR band & meniscus curve
          </span>
          <span>
            <span className="legend-swatch" style={{ background: '#ef4444' }} />
            Fresnel glare & solid base mask
          </span>
        </div>
      )}
    </div>
  );
}

interface ScoreCurveChartProps {
  curve: ScoreSample[];
  bestFillPercent: number;
  trueFillPercent?: number;
}

export function ScoreCurveChart({
  curve,
  bestFillPercent,
  trueFillPercent,
}: ScoreCurveChartProps) {
  if (curve.length < 2) return null;
  const minS = Math.min(...curve.map((c) => c.totalScore));
  const maxS = Math.max(...curve.map((c) => c.totalScore));
  const span = Math.max(1e-4, maxS - minS);

  const W = 400;
  const H = 110;
  const padX = 12;
  const padY = 12;

  const toX = (fill: number) => padX + (fill / 100) * (W - 2 * padX);
  const toY = (s: number) => H - padY - ((s - minS) / span) * (H - 2 * padY);

  const pathD = curve
    .map((c, i) => `${i === 0 ? 'M' : 'L'}${toX(c.fillPercent).toFixed(1)},${toY(c.totalScore).toFixed(1)}`)
    .join(' ');

  return (
    <div className="panel-subtle stack" style={{ gap: '0.35rem' }}>
      <div className="row-between" style={{ fontSize: '0.78rem', color: 'var(--muted)' }}>
        <span>Pass 1 Reverse Ray-Trace Score S(h)</span>
        <span className="mono">Peak: {bestFillPercent.toFixed(1)}%</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="score-chart" role="img" aria-label="Composite score curve across 0 to 100 percent fill">
        <line x1={padX} y1={H - padY} x2={W - padX} y2={H - padY} stroke="var(--border)" strokeWidth="1" />
        <path d={pathD} fill="none" stroke="var(--accent)" strokeWidth="2.2" />
        <line
          x1={toX(bestFillPercent)}
          y1={padY}
          x2={toX(bestFillPercent)}
          y2={H - padY}
          stroke="var(--warn)"
          strokeWidth="1.8"
          strokeDasharray="4 3"
        />
        {trueFillPercent !== undefined && (
          <line
            x1={toX(trueFillPercent)}
            y1={padY}
            x2={toX(trueFillPercent)}
            y2={H - padY}
            stroke="var(--ok)"
            strokeWidth="1.6"
          />
        )}
      </svg>
      <div className="row-between mono" style={{ fontSize: '0.72rem', color: 'var(--muted)' }}>
        <span>0% (Empty)</span>
        <span>50%</span>
        <span>100% (Rim)</span>
      </div>
    </div>
  );
}
