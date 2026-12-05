import { useEffect, useRef } from 'react';

export interface AudioWaveformProps {
  /** Returns the AnalyserNode tapped off the recording mix, or null when the audio engine is not live yet. */
  getAnalyser: () => AnalyserNode | null;
}

/**
 * Live oscilloscope of the audio that is actually being recorded (the
 * AudioEngine recording mix). Polls the analyser provider every animation
 * frame so it starts drawing as soon as the audio engine comes up, and
 * draws a flat line while the engine is idle.
 */
export function AudioWaveform({ getAnalyser }: AudioWaveformProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const getAnalyserRef = useRef(getAnalyser);
  getAnalyserRef.current = getAnalyser;

  useEffect(() => {
    let raf = 0;
    const data = new Uint8Array(new ArrayBuffer(2048));

    const draw = () => {
      raf = requestAnimationFrame(draw);
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const { width, height } = canvas;
      ctx.clearRect(0, 0, width, height);
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#f59e0b';
      ctx.beginPath();

      const analyser = getAnalyserRef.current();
      if (analyser) {
        const bins = Math.min(data.length, analyser.fftSize);
        analyser.getByteTimeDomainData(data.subarray(0, bins));
        const step = Math.max(1, Math.floor(bins / width));
        for (let x = 0; x < width; x += 1) {
          const v = (data[Math.min(bins - 1, x * step)] - 128) / 128;
          const y = height / 2 + v * (height / 2 - 2);
          if (x === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
      } else {
        ctx.moveTo(0, height / 2);
        ctx.lineTo(width, height / 2);
      }
      ctx.stroke();
    };

    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, []);

  return (
    <div className="flex flex-col gap-1">
      <span className="text-sm font-medium">Recording audio</span>
      <canvas
        ref={canvasRef}
        data-testid="audio-waveform"
        role="img"
        aria-label="Recording audio waveform"
        width={640}
        height={80}
        className="h-20 w-full rounded-lg bg-[var(--bg-surface)]"
      />
    </div>
  );
}
