import { RESOLUTION_PRESETS } from './types/clickrec';

export function App() {
  const defaultSpec = RESOLUTION_PRESETS['1080p30'];

  return (
    <main className="min-h-dvh flex flex-col items-center justify-center p-6 text-center">
      <h1 className="text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
        ClickRec
      </h1>
      <p className="mt-2 text-sm text-[var(--text-secondary)]">
        Dual-Camera Classroom PiP Recorder ({defaultSpec.label})
      </p>
    </main>
  );
}
