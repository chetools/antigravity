import { useEffect, useRef, useState } from 'react';
import { NativeDialog } from './NativeDialog';
import type { CalibrationResult } from '../types/clickrec';

export interface CalibrationModalProps {
  open: boolean;
  onClose: () => void;
  onCapture: () => Promise<CalibrationResult>;
  onApply: (result: CalibrationResult) => void;
}

type Phase = 'idle' | 'capturing' | 'done' | 'error';

export function CalibrationModal({ open, onClose, onCapture, onApply }: CalibrationModalProps) {
  const [phase, setPhase] = useState<Phase>('idle');
  const [result, setResult] = useState<CalibrationResult | null>(null);
  const [errorText, setErrorText] = useState<string>('');
  const [secondsLeft, setSecondsLeft] = useState(3);
  const generationRef = useRef(0);

  useEffect(() => {
    if (open) {
      generationRef.current += 1;
      setPhase('idle');
      setResult(null);
      setErrorText('');
      setSecondsLeft(3);
    }
  }, [open ]);

  useEffect(() => {
    if (phase !== 'capturing') return;
    setSecondsLeft(3);
    const interval = window.setInterval(() => {
      setSecondsLeft((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(interval);
  }, [phase]);

  if (!open) return null;

  const startCapture = async () => {
    const generation = ++generationRef.current;
    setPhase('capturing');
    setErrorText('');
    try {
      const captured = await onCapture();
      if (generationRef.current !== generation) return; // cancelled mid-capture
      setResult(captured);
      setPhase('done');
    } catch (err) {
      if (generationRef.current !== generation) return; // cancelled mid-capture
      setErrorText(err instanceof Error ? err.message : 'Calibration capture failed.');
      setPhase('error');
    }
  };

  const handleCancel = () => {
    generationRef.current += 1; // abort any in-flight capture without throwing
    onClose();
  };

  const handleApply = () => {
    if (result) onApply(result);
    onClose();
  };

  return (
    <NativeDialog open={open} onClose={handleCancel} title="Clicker Calibration (3 seconds)">
      <div className="flex flex-col gap-3">
        <p className="text-sm text-[var(--text-secondary)]">
          Click Start Calibration, then use the clicker a few times at normal distance
          during the 3-second capture. ClickRec measures the room noise floor and
          recommends a high-pass cutoff and sensitivity.
        </p>

        {phase === 'idle' && (
          <button
            type="button"
            data-testid="calibration-start-btn"
            onClick={() => void startCapture()}
            className="self-start rounded-lg bg-[var(--accent-teal)] px-3 py-2 text-sm font-semibold text-black"
          >
            Start Calibration
          </button>
        )}

        {phase === 'capturing' && (
          <p className="text-sm font-medium" aria-live="polite">
            Capturing… {secondsLeft} s remaining. Click the clicker now.
          </p>
        )}

        {phase === 'error' && (
          <div className="flex flex-col gap-2">
            <p className="text-sm text-[var(--rec-red)]">Calibration failed: {errorText}</p>
            <button
              type="button"
              data-testid="calibration-start-btn"
              onClick={() => void startCapture()}
              className="self-start rounded-lg bg-[var(--accent-teal)] px-3 py-2 text-sm font-semibold text-black"
            >
              Start Calibration
            </button>
          </div>
        )}

        {phase === 'done' && result && (
          <div className="flex flex-col gap-2">
            <p className="text-sm" aria-live="polite">
              Recommended cutoff: <strong>{result.recommendedCutoffHz} Hz</strong> ·
              sensitivity: <strong>{result.recommendedSensitivity.toFixed(2)}</strong> ·
              baseline floor: <strong>{result.baselineRms.toFixed(4)}</strong> · best
              crest: <strong>{result.bestCrest.toFixed(1)}</strong>
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                data-testid="calibration-apply-btn"
                onClick={handleApply}
                className="rounded-lg bg-[var(--accent-amber)] px-3 py-2 text-sm font-semibold text-black"
              >
                Apply
              </button>
              <button
                type="button"
                data-testid="calibration-retry-btn"
                onClick={() => {
                  setResult(null);
                  setPhase('idle');
                }}
                className="rounded-lg bg-[var(--bg-elevated)] px-3 py-2 text-sm font-medium"
              >
                Retry
              </button>
            </div>
          </div>
        )}

        <div>
          <button
            type="button"
            data-testid="calibration-cancel-btn"
            onClick={handleCancel}
            className="rounded-lg bg-[var(--bg-elevated)] px-3 py-2 text-sm font-medium"
          >
            Cancel
          </button>
        </div>
      </div>
    </NativeDialog>
  );
}
