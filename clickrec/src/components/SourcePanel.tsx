export type SourceKindUi = 'none' | 'phone' | 'vdo' | 'local';

export interface SourcePanelProps {
  cameras: MediaDeviceInfo[];
  mainDeviceId: string;
  onMainDeviceChange: (deviceId: string) => void;
  secondDeviceId: string;
  onSecondDeviceChange: (deviceId: string) => void;
  sourceKind: SourceKindUi;
  onSourceKindChange: (kind: SourceKindUi) => void;
  onCaptureTab: () => void;
  onConnectPhone: () => void;
  phoneStatus: string;
  cameraError: string | null;
  sourceNote: string | null;
  duplicateWarning: boolean;
}

function deviceLabel(device: MediaDeviceInfo, index: number, fallback: string): string {
  return device.label && device.label.trim().length > 0
    ? device.label
    : `${fallback} ${index + 1}`;
}

const TABS: Array<{ kind: SourceKindUi; label: string; testId: string }> = [
  { kind: 'none', label: 'None', testId: 'source-none' },
  { kind: 'phone', label: 'Phone (WebRTC)', testId: 'source-phone' },
  { kind: 'vdo', label: 'VDO.Ninja Tab', testId: 'source-vdo' },
  { kind: 'local', label: '2nd Local Camera', testId: 'source-local-camera' },
];

export function SourcePanel({
  cameras,
  mainDeviceId,
  onMainDeviceChange,
  secondDeviceId,
  onSecondDeviceChange,
  sourceKind,
  onSourceKindChange,
  onCaptureTab,
  onConnectPhone,
  phoneStatus,
  cameraError,
  sourceNote,
  duplicateWarning,
}: SourcePanelProps) {
  return (
    <section aria-label="Camera sources" className="flex flex-col gap-3">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
        Sources
      </h2>

      {cameraError && (
        <div
          role="alert"
          className="rounded-lg border border-[var(--rec-red)] bg-[var(--rec-red-dim)] px-3 py-2 text-sm text-[var(--text-primary)]"
        >
          {cameraError}
        </div>
      )}

      <div className="flex flex-col gap-1">
        <label htmlFor="main-camera-select" className="text-sm font-medium">
          Main Camera
        </label>
        <select
          id="main-camera-select"
          data-testid="main-camera-select"
          value={mainDeviceId}
          onChange={(event) => onMainDeviceChange(event.target.value)}
          className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-2 text-sm"
        >
          {cameras.length === 0 && <option value="">No camera available</option>}
          {cameras.map((camera, index) => (
            <option key={`${camera.deviceId}-${index}`} value={camera.deviceId}>
              {deviceLabel(camera, index, 'Camera')}
            </option>
          ))}
        </select>
      </div>

      <div>
        <p className="mb-1 text-sm font-medium">Secondary Source</p>
        <div role="tablist" aria-label="Secondary source" className="flex flex-wrap gap-2">
          {TABS.map(({ kind, label, testId }) => (
            <button
              key={kind}
              type="button"
              role="tab"
              aria-selected={sourceKind === kind}
              data-testid={testId}
              onClick={() => onSourceKindChange(kind)}
              className={`rounded-lg px-3 py-2 text-sm font-medium ${
                sourceKind === kind
                  ? 'bg-[var(--accent-amber)] text-black'
                  : 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div>
        <button
          type="button"
          data-testid="connect-phone-btn"
          onClick={onConnectPhone}
          className="rounded-lg bg-[var(--accent-teal)] px-3 py-2 text-sm font-semibold text-black"
        >
          Phone QR Code
        </button>
      </div>

      {sourceKind === 'local' && (
        <div className="flex flex-col gap-1">
          <label htmlFor="second-camera-select" className="text-sm font-medium">
            2nd Camera
          </label>
          <select
            id="second-camera-select"
            data-testid="second-camera-select"
            value={secondDeviceId}
            onChange={(event) => onSecondDeviceChange(event.target.value)}
            className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-2 text-sm"
          >
            {cameras.length === 0 && <option value="">No camera available</option>}
            {cameras.map((camera, index) => (
              <option key={`${camera.deviceId}-${index}`} value={camera.deviceId}>
                {deviceLabel(camera, index, 'Camera')}
              </option>
            ))}
          </select>
          {duplicateWarning && (
            <div
              role="alert"
              className="rounded-lg border border-[var(--accent-amber)] bg-[var(--accent-amber-dim)] px-3 py-2 text-sm text-[var(--text-primary)]"
            >
              Warning: the 2nd Camera is the same camera as the Main Camera (duplicate
              device). Choose a different camera for the secondary view.
            </div>
          )}
        </div>
      )}

      {sourceKind === 'vdo' && (
        <div className="flex flex-col gap-2">
          <button
            type="button"
            data-testid="vdo-capture-btn"
            onClick={onCaptureTab}
            className="self-start rounded-lg bg-[var(--accent-teal)] px-3 py-2 text-sm font-semibold text-black"
          >
            Capture Tab
          </button>
          <p className="text-xs text-[var(--text-muted)]">
            Share the browser tab that shows your VDO.Ninja feed. Sharing stops cleanly
            when the shared tab ends.
          </p>
        </div>
      )}

      {sourceKind === 'phone' && (
        <p className="text-sm text-[var(--text-secondary)]">
          Phone status: <span data-testid="phone-connection-status">{phoneStatus}</span>
        </p>
      )}

      {sourceNote && <p className="text-sm text-[var(--text-secondary)]">{sourceNote}</p>}
    </section>
  );
}
