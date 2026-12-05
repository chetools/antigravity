import { useCallback, useEffect, useRef, useState } from 'react';
import type { PhoneStatusPacket } from '../types/clickrec';
import { openPhoneRearCamera, stopStream } from '../sources/cameraSources';
import { PhoneClientSession } from '../webrtc/signaling';
import { parsePhoneConnectUrl } from '../webrtc/qrCodec';
import { isValidPeerCode, peerIdForCode, sanitizePeerCode } from '../webrtc/peerCode';
import { WakeLockManager } from '../utils/wakeLock';
import { formatElapsedMmSs } from './ClassroomFeedbackHud';

type FacingMode = 'environment' | 'user';

export function PhoneCameraView() {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const sessionRef = useRef<PhoneClientSession | null>(null);
  const wakeLockRef = useRef<WakeLockManager | null>(null);
  const facingRef = useRef<FacingMode>('environment');

  const [facing, setFacing] = useState<FacingMode>('environment');
  const [statusPacket, setStatusPacket] = useState<PhoneStatusPacket | null>(null);
  const [connected, setConnected] = useState(false);
  const [baseStatus, setBaseStatus] = useState('Standby');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [showManual, setShowManual] = useState(false);
  const [codeInput, setCodeInput] = useState('');
  const [codeError, setCodeError] = useState<string | null>(null);
  const [offerInput, setOfferInput] = useState('');
  const [answerText, setAnswerText] = useState('');

  const [sdpError, setSdpError] = useState<string | null>(null);

  const getSession = useCallback((): PhoneClientSession => {
    if (!sessionRef.current) {
      const session = new PhoneClientSession();
      session.onStatus((packet) => {
        setStatusPacket(packet);
        setConnected(true);
      });
      session.onConnectionState((state) => {
        if (state === 'connected') {
          setConnected(true);
          setBaseStatus('Connected');
        } else if (state === 'connecting' || state === 'waiting') {
          setBaseStatus('Connecting');
        } else if (state === 'error') {
          setBaseStatus('Standby');
        }
      });
      sessionRef.current = session;
    }
    return sessionRef.current;
  }, []);

  const attachStream = useCallback((stream: MediaStream) => {
    streamRef.current = stream;
    const video = videoRef.current;
    if (video) {
      video.srcObject = stream;
      video.play().catch(() => {
        // Autoplay is permitted for muted playsInline video; ignore transient errors.
      });
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const parsed = parsePhoneConnectUrl(window.location.href);
    const wakeLock = new WakeLockManager();
    wakeLockRef.current = wakeLock;
    void wakeLock.acquire();

    const start = async () => {
      try {
        const stream = await openPhoneRearCamera('environment', false);
        if (cancelled) {
          stopStream(stream);
          return;
        }
        attachStream(stream);
        if (parsed.peerId) {
          setBaseStatus('Connecting');
          try {
            await getSession().connectPeerJs(
              parsed.peerId,
              stream,
              parsed.customServer,
            );
            if (!cancelled) {
              setConnected(true);
              setBaseStatus('Connected');
            }
          } catch {
            if (!cancelled) setBaseStatus('Standby');
          }
        }
      } catch (err) {
        if (!cancelled) {
          setCameraError(
            err instanceof Error
              ? `Camera error: ${err.message}`
              : 'Camera error: unable to open the phone camera.',
          );
        }
      }
    };
    void start();

    return () => {
      cancelled = true;
      stopStream(streamRef.current);
      streamRef.current = null;
      sessionRef.current?.dispose();
      sessionRef.current = null;
      void wakeLock.release();
    };
  }, [attachStream, getSession]);

  const flipCamera = async () => {
    const next: FacingMode = facingRef.current === 'environment' ? 'user' : 'environment';
    facingRef.current = next;
    setFacing(next);
    try {
      const stream = await openPhoneRearCamera(next, false);
      const old = streamRef.current;
      attachStream(stream);
      stopStream(old);
      await getSession().replaceStream(stream);
    } catch (err) {
      setCameraError(
        err instanceof Error
          ? `Camera error: ${err.message}`
          : 'Camera error: unable to flip the camera.',
      );
    }
  };

  const connectWithCode = async () => {
    setCodeError(null);
    const code = sanitizePeerCode(codeInput);
    if (!isValidPeerCode(code)) {
      setCodeError(
        'That phone code is not valid. Enter the 6-digit code shown on the desktop.',
      );
      return;
    }
    try {
      let stream = streamRef.current;
      if (!stream) {
        stream = await openPhoneRearCamera(facingRef.current, false);
        attachStream(stream);
      }
      setBaseStatus('Connecting');
      await getSession().connectPeerJs(peerIdForCode(code), stream);
      setConnected(true);
      setBaseStatus('Connected');
    } catch (err) {
      setBaseStatus('Standby');
      setCodeError(
        `Could not connect with that code: ${err instanceof Error ? err.message : 'connection failed.'} Check the code and that the desktop is still showing it.`,
      );
    }
  };

  const applyOffer = async () => {
    setSdpError(null);
    try {
      let stream = streamRef.current;
      if (!stream) {
        stream = await openPhoneRearCamera(facingRef.current, false);
        attachStream(stream);
      }
      const answer = await getSession().acceptManualOfferAndCreateAnswer(
        offerInput.trim(),
        stream,
      );
      setAnswerText(answer);
      setConnected(true);
      setBaseStatus('Connected');
    } catch (err) {
      setSdpError(
        `Invalid SDP payload: ${err instanceof Error ? err.message : 'could not decode the offer.'}`,
      );
    }
  };

  const recording = statusPacket?.recording === true;
  const statusText = recording
    ? 'RECORDING'
    : statusPacket || connected
      ? 'Connected — Standby'
      : baseStatus;

  return (
    <main className="flex min-h-dvh flex-col bg-black text-[var(--text-primary)]">
      <div className="relative flex-1">
        <video
          ref={videoRef}
          data-testid="phone-video"
          autoPlay
          playsInline
          muted
          className="absolute inset-0 h-full w-full object-cover"
        />
        {recording && (
          <div className="phone-tally-border">
            <div className="rec-hud-pill fixed left-1/2 top-5 flex -translate-x-1/2 items-center gap-3 rounded-2xl px-5 py-2">
              <span className="text-xl font-extrabold text-[var(--rec-red)]">REC</span>
              <span className="mono-num text-2xl font-bold">
                {formatElapsedMmSs(statusPacket?.elapsedMs ?? 0)}
              </span>
            </div>
          </div>
        )}
      </div>

      <div className="flex flex-col gap-3 p-4">
        <p data-testid="phone-status" className="text-center text-lg font-semibold">
          {statusText}
        </p>
        {cameraError && (
          <div role="alert" className="rounded-lg bg-[var(--rec-red-dim)] px-3 py-2 text-sm">
            {cameraError}
          </div>
        )}
        <div className="flex flex-wrap justify-center gap-2">
          <button
            type="button"
            data-testid="phone-flip-btn"
            onClick={() => void flipCamera()}
            className="rounded-lg bg-[var(--bg-elevated)] px-4 py-2 text-sm font-semibold"
          >
            Flip Camera ({facing === 'environment' ? 'Rear' : 'Front'})
          </button>
          <button
            type="button"
            data-testid="manual-sdp-tab"
            onClick={() => setShowManual((prev) => !prev)}
            className="rounded-lg bg-[var(--bg-elevated)] px-4 py-2 text-sm font-semibold"
          >
            Manual SDP
          </button>
        </div>

        <form
          className="flex flex-col gap-2 rounded-xl bg-[var(--bg-panel)] p-3"
          onSubmit={(event) => {
            event.preventDefault();
            void connectWithCode();
          }}
        >
          <label htmlFor="phone-peer-code" className="text-sm font-medium">
            Phone code
          </label>
          <p className="text-xs text-[var(--text-muted)]">
            Type the 6-digit code shown on the desktop, then tap Connect.
          </p>
          <input
            id="phone-peer-code"
            data-testid="peer-code-input"
            type="text"
            inputMode="numeric"
            autoCapitalize="none"
            autoCorrect="off"
            autoComplete="one-time-code"
            maxLength={6}
            placeholder="6-digit code"
            value={codeInput}
            onChange={(event) => setCodeInput(event.target.value)}
            className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-2 font-mono text-base"
          />
          {codeError && (
            <div
              role="alert"
              className="rounded-lg border border-[var(--rec-red)] bg-[var(--rec-red-dim)] px-3 py-2 text-sm"
            >
              {codeError}
            </div>
          )}
          <button
            type="submit"
            data-testid="peer-code-connect-btn"
            className="self-start rounded-lg bg-[var(--accent-amber)] px-3 py-2 text-sm font-semibold text-black"
          >
            Connect
          </button>
        </form>

        {showManual && (
          <div className="flex flex-col gap-2 rounded-xl bg-[var(--bg-panel)] p-3">
            <label htmlFor="phone-sdp-input" className="text-sm font-medium">
              Paste Offer (SDP)
            </label>
            <textarea
              id="phone-sdp-input"
              data-testid="sdp-input"
              placeholder="CR1:… paste the offer payload from the studio"
              value={offerInput}
              onChange={(event) => setOfferInput(event.target.value)}
              rows={4}
              className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-2 text-xs"
            />
            {sdpError && (
              <div
                role="alert"
                className="rounded-lg border border-[var(--rec-red)] bg-[var(--rec-red-dim)] px-3 py-2 text-sm"
              >
                {sdpError}
              </div>
            )}
            <button
              type="button"
              data-testid="apply-sdp-btn"
              onClick={() => void applyOffer()}
              className="self-start rounded-lg bg-[var(--accent-amber)] px-3 py-2 text-sm font-semibold text-black"
            >
              Create Answer
            </button>
            {answerText && (
              <div className="flex flex-col gap-2">
                <p className="text-sm font-medium">Answer payload (copy to the studio)</p>
                <pre className="max-h-36 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-[var(--bg-surface)] p-2 text-[11px]">
                  {answerText}
                </pre>
              </div>
            )}
          </div>
        )}
      </div>
    </main>
  );
}
