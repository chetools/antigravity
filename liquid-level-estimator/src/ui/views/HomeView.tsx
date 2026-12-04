import type { CupProfile, GpuBackend } from '../../types/models';
import { ProfileManager } from '../components/ProfileManager';
import type { AppView } from '../components/TopNav';

interface HomeViewProps {
  profiles: CupProfile[];
  backend: GpuBackend;
  adapterInfo: string;
  onNavigate: (view: AppView) => void;
  onProfilesChanged: () => Promise<void>;
  onSelectForMeasure: (profile: CupProfile) => void;
}

export function HomeView({
  profiles,
  backend,
  adapterInfo,
  onNavigate,
  onProfilesChanged,
  onSelectForMeasure,
}: HomeViewProps) {
  return (
    <div className="stack">
      <section>
        <h1>Known-Cup Inverse Optics</h1>
        <p className="subtitle">
          Calibrate a transparent glass cup once on a kitchen scale, then measure
          its liquid fill level on any surface under uncontrolled lighting—100%
          on-device in Safari with zero network uploads.
        </p>

        <div className="grid-3">
          <button
            type="button"
            className="action-card"
            onClick={() => onNavigate('measure')}
          >
            <div>
              <h3>Phase 2 · Measure Cup</h3>
              <p>
                Scale-free 2-second arc sweep with live wireframe alignment and
                reverse ray-tracing inference.
              </p>
            </div>
            <span className="mono" style={{ fontSize: '0.8rem', color: 'var(--accent)' }}>
              Open Measurement Wizard →
            </span>
          </button>

          <button
            type="button"
            className="action-card"
            onClick={() => onNavigate('calibrate')}
          >
            <div>
              <h3>Phase 1 · Calibrate Cup</h3>
              <p>
                Guided on-scale empty + multi-pour calibration solving outer wall,
                inner cavity, solid base &amp; volume curve.
              </p>
            </div>
            <span className="mono" style={{ fontSize: '0.8rem', color: 'var(--accent)' }}>
              Start Calibration Wizard →
            </span>
          </button>

          <button
            type="button"
            className="action-card"
            onClick={() => onNavigate('synthetic')}
          >
            <div>
              <h3>Synthetic Test Bench</h3>
              <p>
                Validate the ray-tracing solver against procedural clear-glass
                renders across 5 surfaces &amp; lighting setups.
              </p>
            </div>
            <span className="mono" style={{ fontSize: '0.8rem', color: 'var(--accent)' }}>
              Launch Test Bench →
            </span>
          </button>
        </div>
      </section>

      <ProfileManager
        profiles={profiles}
        onProfilesChanged={onProfilesChanged}
        onSelectForMeasure={onSelectForMeasure}
      />

      <section className="panel-subtle row-between" style={{ fontSize: '0.82rem', color: 'var(--muted)' }}>
        <span>
          Compute Backend: <strong className="mono">{backend}</strong> ({adapterInfo})
        </span>
        <span>Offline PWA · IndexedDB Local Storage</span>
      </section>
    </div>
  );
}
