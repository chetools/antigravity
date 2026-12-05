import { formatPeerCode } from '../webrtc/peerCode';

export type SourceKindUi = 'phone' | 'local';

export interface SourcePanelProps {
  cameras: MediaDeviceInfo[];
  mainDeviceId: string;
  onMainDeviceChange: (deviceId: string) => void;
  secondDeviceId: string;
  onSecondDeviceChange: (deviceId: string) => void;
  /** The secondary source currently shown in the PiP preview, or null when both toggles are off. */
  activeSource: SourceKindUi | null;
  onToggleSource: (kind: SourceKindUi, on: boolean) => void;
  onOpenPhonePanel: () => void;
  peerCode: string | null;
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

const TOGGLES: Array<{ kind: SourceKindUi; label: string; testId: string }> = [
  { kind: 'phone', label: 'Phone', testId: 'source-phone' },
  { kind: 'local', label: '2nd Local Camera', testId: 'source-local-camera' },
];

export function SourcePanel({
  cameras,
  mainDeviceId,
  onMainDeviceChange,
  secondDeviceId,
  onSecondDeviceChange,
  activeSource,
  onToggleSource,
  onOpenPhonePanel,
  peerCode,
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
        <div className="flex flex-wrap gap-2">
          {TOGGLES.map(({ kind, label, testId }) => {
            const on = activeSource === kind;
            return (
              <button
                key={kind}
                type="button"
                role="switch"
                aria-checked={on}
                data-testid={testId}
                onClick={() => onToggleSource(kind, !on)}
                className={`rounded-lg px-3 py-2 text-sm font-medium ${
                  on
                    ? 'bg-[var(--accent-amber)] text-black'
                    : 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                }`}
              >
                {label} {on ? 'On' : 'Off'}
              </button>
            );
          })}
        </div>
        <p className="mt-1 text-xs text-[var(--text-muted)]">
          Turn a source on to show it in the preview. Turning it off hides it but
          keeps its connection alive — turn it back on to restore it.
        </p>
      </div>

      {activeSource === 'local' && (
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

      {activeSource === 'phone' && (
        <div className="flex flex-col gap-2">
          <p className="text-sm text-[var(--text-secondary)]">
            Phone status: <span data-testid="phone-connection-status">{phoneStatus}</span>
          </p>
          {peerCode && (
            <p className="text-sm text-[var(--text-secondary)]">
              Phone code:{' '}
              <span data-testid="peer-code" className="font-mono text-base font-bold text-[var(--text-primary)]">
                {formatPeerCode(peerCode)}
              </span>
            </p>
          )}
          <button
            type="button"
            data-testid="phone-panel-open-btn"
            onClick={onOpenPhonePanel}
            className="self-start rounded-lg bg-[var(--accent-teal)] px-3 py-2 text-sm font-semibold text-black"
          >
            Show Phone Pairing
          </button>
          <p className="text-xs text-[var(--text-muted)]">
            Open the phone pairing panel to share the phone code
            or pair manually with SDP text.
          </p>
        </div>
      )}

      {sourceNote && <p className="text-sm text-[var(--text-secondary)]">{sourceNote}</p>}
    </section>
  );
}
