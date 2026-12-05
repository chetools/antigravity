import {
  PITCH_SWEET_SPOT_MAX_DEG,
  PITCH_SWEET_SPOT_MIN_DEG,
  type ImuReading,
} from '../../capture/imuTracker';

interface PitchGaugeProps {
  reading: ImuReading;
  onSimulatePitch?: (deg: number) => void;
}

export function PitchGauge({ reading, onSimulatePitch }: PitchGaugeProps) {
  const clampedDeg = Math.max(0, Math.min(40, reading.pitchDeg));
  const pct = (clampedDeg / 40) * 100;
  const bandLeft = (PITCH_SWEET_SPOT_MIN_DEG / 40) * 100;
  const bandWidth = ((PITCH_SWEET_SPOT_MAX_DEG - PITCH_SWEET_SPOT_MIN_DEG) / 40) * 100;

  return (
    <div className="panel-subtle stack" style={{ gap: '0.5rem' }}>
      <div className="row-between">
        <span style={{ fontSize: '0.84rem', fontWeight: 600 }}>
          Downward Pitch Inclinometer
        </span>
        <span
          className={`mono badge ${reading.inSweetSpot ? 'good' : 'medium'}`}
        >
          {reading.pitchDeg.toFixed(1)}° {reading.inSweetSpot ? '· Sweet Spot' : '· Aim 15°–22°'}
        </span>
      </div>

      <div
        style={{
          position: 'relative',
          height: '12px',
          borderRadius: '999px',
          background: 'var(--border)',
          overflow: 'hidden',
        }}
        role="meter"
        aria-label="Camera downward pitch in degrees"
        aria-valuemin={0}
        aria-valuemax={40}
        aria-valuenow={Number(reading.pitchDeg.toFixed(1))}
      >
        <div
          style={{
            position: 'absolute',
            left: `${bandLeft}%`,
            width: `${bandWidth}%`,
            top: 0,
            bottom: 0,
            background: 'var(--ok)',
            opacity: 0.35,
          }}
        />
        <div
          style={{
            position: 'absolute',
            left: `calc(${pct}% - 5px)`,
            top: 0,
            bottom: 0,
            width: '10px',
            borderRadius: '999px',
            background: reading.inSweetSpot ? 'var(--ok)' : 'var(--warn)',
            transition: 'left 80ms linear',
          }}
        />
      </div>

      <div className="row-between" style={{ fontSize: '0.75rem', color: 'var(--muted)' }}>
        <span>0° (Level)</span>
        <span>Target: 15°–22°</span>
        <span>Roll: <span className="mono">{reading.rollDeg.toFixed(1)}°</span></span>
      </div>

      {!reading.hasLiveSignal && onSimulatePitch && (
        <label className="row-between" style={{ fontSize: '0.78rem', color: 'var(--muted)' }}>
          <span>Desktop IMU Simulator:</span>
          <input
            type="range"
            min={5}
            max={35}
            step={0.5}
            value={Number(reading.pitchDeg.toFixed(1))}
            onChange={(e) => onSimulatePitch(Number(e.target.value))}
            style={{ width: '55%' }}
          />
        </label>
      )}
    </div>
  );
}
