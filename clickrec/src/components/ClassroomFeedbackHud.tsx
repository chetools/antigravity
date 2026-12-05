import type { RecordingMode } from '../types/clickrec';

export function formatElapsedMmSs(elapsedMs: number): string {
  const totalSec = Math.max(0, Math.floor(elapsedMs / 1000));
  const minutes = Math.floor(totalSec / 60);
  const seconds = totalSec % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export interface ClassroomFeedbackHudProps {
  recording: boolean;
  elapsedMs: number;
  clipNumber: number;
  markerCount: number;
  mode: RecordingMode;
}

/**
 * Full-viewport classroom feedback overlay: a thick red screen border plus a
 * large REC badge and timer readable from across the room. The overlay never
 * intercepts pointer input.
 */
export function ClassroomFeedbackHud({
  recording,
  elapsedMs,
  clipNumber,
  markerCount,
  mode,
}: ClassroomFeedbackHudProps) {
  if (!recording) return null;

  return (
    <div className="rec-screen-border" data-testid="classroom-hud">
      <div className="rec-hud-pill fixed left-1/2 top-5 flex -translate-x-1/2 items-center gap-4 rounded-2xl px-6 py-3">
        <span className="flex items-center gap-2 text-2xl font-extrabold tracking-wide text-[var(--rec-red)]">
          <span className="rec-dot-pulse inline-block h-4 w-4 rounded-full bg-[var(--rec-red)]" />
          REC
        </span>
        <span
          data-testid="rec-timer"
          className="rec-hud-timer mono-num text-[var(--text-primary)]"
        >
          {formatElapsedMmSs(elapsedMs)}
        </span>
        <span className="text-sm font-medium text-[var(--text-secondary)]">
          {mode === 'continuous'
            ? `Clip ${Math.max(1, clipNumber)} · ${markerCount} markers`
            : `Clip ${Math.max(1, clipNumber)}`}
        </span>
      </div>
    </div>
  );
}
