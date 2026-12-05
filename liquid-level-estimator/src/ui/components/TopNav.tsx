import type { GpuBackend } from '../../types/models';

export type AppView = 'home' | 'calibrate' | 'measure' | 'synthetic';

interface TopNavProps {
  currentView: AppView;
  backend: GpuBackend;
  onNavigate: (view: AppView) => void;
}

export function TopNav({ currentView, backend, onNavigate }: TopNavProps) {
  return (
    <header className="top-nav">
      <button
        type="button"
        className="brand-btn"
        onClick={() => onNavigate('home')}
        aria-label="Go to Liquid-Level Estimator Home"
      >
        <svg width="28" height="28" viewBox="0 0 128 128" fill="none" aria-hidden="true">
          <rect width="128" height="128" rx="28" fill="#0f1720" />
          <path
            d="M36 26L44 102C44.5 106 53 109 64 109C75 109 83.5 106 84 102L92 26"
            stroke="#94a3b8"
            strokeWidth="5"
            strokeLinecap="round"
          />
          <ellipse cx="64" cy="26" rx="28" ry="7" stroke="#cbd5e1" strokeWidth="4" />
          <ellipse cx="64" cy="64" rx="23.5" ry="6" fill="#38bdf8" fillOpacity="0.65" stroke="#38bdf8" strokeWidth="3" />
          <path d="M45 69C51 72 77 72 83 69" stroke="#f59e0b" strokeWidth="3.5" strokeLinecap="round" />
        </svg>
        <span>
          <span className="brand-title">Liquid-Level Estimator</span>
          <span className="brand-sub">Inverse Optics · On-Device</span>
        </span>
      </button>

      <div className="nav-actions">
        <span
          className={`backend-chip ${backend === 'WebGPU' ? 'webgpu' : ''}`}
          title="Active reverse ray-tracing compute backend"
        >
          {backend}
        </span>
        {currentView !== 'home' && (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => onNavigate('home')}
          >
            Home
          </button>
        )}
      </div>
    </header>
  );
}
