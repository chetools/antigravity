import type {
  RecordingMode,
  ResolutionPreset,
  SavedClipRecord,
  StorageTier,
} from '../types/clickrec';
import { formatElapsedMmSs } from './ClassroomFeedbackHud';

export interface ClickCutExportInfo {
  url: string;
  filename: string;
}

export interface RecordingPanelProps {
  mode: RecordingMode;
  onModeChange: (mode: RecordingMode) => void;
  resolution: ResolutionPreset;
  onResolutionChange: (preset: ResolutionPreset) => void;
  recording: boolean;
  paused: boolean;
  pauseSupported: boolean;
  onPauseToggle: () => void;
  onStart: () => void;
  onStop: () => void;
  onAddMarker: () => void;
  markerCount: number;
  clips: SavedClipRecord[];
  clickCutExport: ClickCutExportInfo | null;
  storageTier: StorageTier;
  directoryName: string | null;
  folderPermissionPending: boolean;
  folderError: string | null;
  folderBlocked?: boolean;
  onPickFolder: () => void;
  recordError: string | null;
}

const TIER_LABELS: Record<StorageTier, string> = {
  'fs-access': 'File System (direct to disk)',
  opfs: 'OPFS storage',
  blob: 'Blob Download storage',
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function RecordingPanel({
  mode,
  onModeChange,
  resolution,
  onResolutionChange,
  recording,
  paused,
  pauseSupported,
  onPauseToggle,
  onStart,
  onStop,
  onAddMarker,
  markerCount,
  clips,
  clickCutExport,
  storageTier,
  directoryName,
  folderPermissionPending,
  folderError,
  folderBlocked,
  onPickFolder,
  recordError,
}: RecordingPanelProps) {
  return (
    <section aria-label="Recording" className="flex flex-col gap-3">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-[var(--text-secondary)]">
        Recording
      </h2>

      {recordError && <p className="text-sm text-[var(--rec-red)]">{recordError}</p>}

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          data-testid="mode-clip-per-click"
          aria-pressed={mode === 'clip-per-click'}
          onClick={() => onModeChange('clip-per-click')}
          className={`rounded-lg px-3 py-2 text-sm font-medium ${
            mode === 'clip-per-click'
              ? 'bg-[var(--accent-amber)] text-black'
              : 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
          }`}
        >
          Clip-per-Click
        </button>
        <button
          type="button"
          data-testid="mode-continuous"
          aria-pressed={mode === 'continuous'}
          onClick={() => onModeChange('continuous')}
          className={`rounded-lg px-3 py-2 text-sm font-medium ${
            mode === 'continuous'
              ? 'bg-[var(--accent-amber)] text-black'
              : 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
          }`}
        >
          Continuous
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium">Resolution:</span>
        <button
          type="button"
          data-testid="res-1080p"
          aria-pressed={resolution === '1080p30'}
          disabled={recording}
          onClick={() => onResolutionChange('1080p30')}
          className={`rounded-lg px-3 py-2 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50 ${
            resolution === '1080p30'
              ? 'bg-[var(--accent-amber)] text-black'
              : 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
          }`}
        >
          1080p30
        </button>
        <button
          type="button"
          data-testid="res-720p"
          aria-pressed={resolution === '720p30'}
          disabled={recording}
          onClick={() => onResolutionChange('720p30')}
          className={`rounded-lg px-3 py-2 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50 ${
            resolution === '720p30'
              ? 'bg-[var(--accent-amber)] text-black'
              : 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
          }`}
        >
          720p30
        </button>
      </div>

      <div className="flex flex-col gap-1">
        <span className="text-sm font-medium">Save recordings to folder</span>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="pick-folder-btn"
            onClick={onPickFolder}
            className="rounded-lg bg-[var(--bg-elevated)] px-3 py-2 text-sm font-medium"
          >
            {folderPermissionPending ? 'Reconnect Folder' : 'Choose Folder'}
          </button>
          <span data-testid="storage-tier" className="text-sm text-[var(--text-secondary)]">
            Storage: {TIER_LABELS[storageTier]}
          </span>
        </div>
        {folderError && (
          <p role="alert" className="text-sm text-[var(--rec-red)]">
            {folderError}
          </p>
        )}
        {folderBlocked && (
          <button
            type="button"
            data-testid="pick-folder-retry-btn"
            onClick={onPickFolder}
            className="self-start rounded-lg bg-[var(--bg-elevated)] px-3 py-2 text-sm font-medium"
          >
            Choose a different folder
          </button>
        )}
        <span
          data-testid="recordings-folder-name"
          className="text-sm text-[var(--text-secondary)]"
        >
          {directoryName
            ? `Folder: ${directoryName}${folderPermissionPending ? ' (click Reconnect Folder to grant access again)' : ''}`
            : 'No folder chosen — recordings fall back to browser storage.'}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {recording ? (
          <button
            type="button"
            data-testid="stop-recording-btn"
            onClick={onStop}
            className="rounded-lg bg-[var(--rec-red-strong)] px-4 py-2 text-sm font-bold text-white"
          >
            Stop Recording
          </button>
        ) : (
          <button
            type="button"
            data-testid="start-recording-btn"
            onClick={onStart}
            className="rounded-lg bg-[var(--rec-red)] px-4 py-2 text-sm font-bold text-white"
          >
            Start Recording
          </button>
        )}
        {recording && (
          <button
            type="button"
            data-testid="pause-recording-btn"
            onClick={onPauseToggle}
            disabled={!pauseSupported}
            title={
              pauseSupported
                ? 'Pause or resume recording (Space bar while recording)'
                : 'Pause is not supported by this browser\u2019s MediaRecorder'
            }
            className="rounded-lg bg-[var(--accent-amber)] px-4 py-2 text-sm font-bold text-black disabled:cursor-not-allowed disabled:opacity-50"
          >
            {paused ? 'Resume' : 'Pause'}
          </button>
        )}
        {recording && paused && (
          <span data-testid="paused-label" className="text-sm font-semibold text-[var(--accent-amber)]">
            Paused
          </span>
        )}
        {mode === 'continuous' && (
          <button
            type="button"
            data-testid="add-marker-btn"
            onClick={onAddMarker}
            className="rounded-lg bg-[var(--bg-elevated)] px-3 py-2 text-sm font-medium"
          >
            Add Marker
          </button>
        )}
        {mode === 'continuous' && recording && (
          <span className="text-sm text-[var(--text-secondary)]">{markerCount} marked</span>
        )}
      </div>

      <div>
        <h3 className="mb-1 text-sm font-semibold">Saved Clips</h3>
        {clips.length === 0 && (
          <p className="text-sm text-[var(--text-muted)]">No clips recorded yet.</p>
        )}
        <ul className="flex flex-col gap-1">
          {clips.map((clip) => (
            <li
              key={clip.id}
              className="flex flex-wrap items-center gap-2 rounded-lg bg-[var(--bg-surface)] px-3 py-2 text-sm"
            >
              <span className="font-medium">{clip.filename}</span>
              <span className="text-[var(--text-muted)]">
                {formatElapsedMmSs(clip.durationMs)} · {formatBytes(clip.sizeBytes)} ·{' '}
                {TIER_LABELS[clip.tier]}
              </span>
              {clip.downloadUrl && (
                <a
                  href={clip.downloadUrl}
                  download={clip.filename}
                  className="text-[var(--accent-teal)] underline"
                >
                  Download
                </a>
              )}
            </li>
          ))}
        </ul>
        {clickCutExport && (
          <a
            href={clickCutExport.url}
            download={clickCutExport.filename}
            data-testid="export-clickcut-btn"
            className="mt-2 inline-block rounded-lg bg-[var(--accent-teal)] px-3 py-2 text-sm font-semibold text-black"
          >
            Export .clickcut.json
          </a>
        )}
      </div>
    </section>
  );
}
