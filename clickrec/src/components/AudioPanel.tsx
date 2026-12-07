export interface AudioPanelProps {
  microphones: MediaDeviceInfo[];
  micDeviceId: string;
  onMicDeviceChange: (deviceId: string) => void;
  chimeEnabled: boolean;
  onChimeChange: (enabled: boolean) => void;
  phoneMixEnabled: boolean;
  onPhoneMixChange: (enabled: boolean) => void;
  audioError: string | null;
}

function micLabel(device: MediaDeviceInfo, index: number): string {
  return device.label && device.label.trim().length > 0
    ? device.label
    : `Microphone ${index + 1}`;
}

interface SwitchProps {
  label: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  testId: string;
}

function ToggleSwitch({ label, checked, onChange, testId }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      data-testid={testId}
      onClick={() => onChange(!checked)}
      className={`rounded-lg px-3 py-2 text-sm font-medium ${
        checked
          ? 'bg-[var(--accent-teal)] text-black'
          : 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
      }`}
    >
      {label}: {checked ? 'On' : 'Off'}
    </button>
  );
}

export function AudioPanel({
  microphones,
  micDeviceId,
  onMicDeviceChange,
  chimeEnabled,
  onChimeChange,
  phoneMixEnabled,
  onPhoneMixChange,
  audioError,
}: AudioPanelProps) {
  return (
    <section aria-label="Audio" className="flex flex-col gap-3">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
        Audio
      </h2>

      {audioError && (
        <div
          role="alert"
          className="rounded-lg border border-[var(--rec-red)] bg-[var(--rec-red-dim)] px-3 py-2 text-sm"
        >
          {audioError}
        </div>
      )}

      <div className="flex flex-col gap-1">
        <label htmlFor="mic-select" className="text-sm font-medium">
          Microphone
        </label>
        <select
          id="mic-select"
          data-testid="mic-select"
          value={micDeviceId}
          onChange={(event) => onMicDeviceChange(event.target.value)}
          className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-2 text-sm"
        >
          {microphones.length === 0 && <option value="">Default Microphone</option>}
          {microphones.map((mic, index) => (
            <option key={`${mic.deviceId}-${index}`} value={mic.deviceId}>
              {micLabel(mic, index)}
            </option>
          ))}
        </select>
      </div>

      <div className="flex flex-wrap gap-2">
        <ToggleSwitch
          label="Chime"
          checked={chimeEnabled}
          onChange={onChimeChange}
          testId="chime-toggle"
        />
        <ToggleSwitch
          label="Mix Phone Audio"
          checked={phoneMixEnabled}
          onChange={onPhoneMixChange}
          testId="phone-audio-mix-toggle"
        />
      </div>
    </section>
  );
}
