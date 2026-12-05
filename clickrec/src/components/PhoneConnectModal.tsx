import { useEffect, useState } from 'react';
import { NativeDialog } from './NativeDialog';
import { formatPeerCode } from '../webrtc/peerCode';
import type { CustomPeerServerConfig } from '../types/clickrec';

export interface PhoneConnectModalProps {
  open: boolean;
  onClose: () => void;
  peerUrl: string | null;
  peerStatus: string;
  peerCode: string | null;
  peerCodeError: string | null;
  onUseCustomCode: (code: string) => void;
  onRegenerateCode: () => void;
  onStartPeerJs: (customServer?: CustomPeerServerConfig) => void;
  offerText: string;
  onGenerateOffer: () => void;
  answerInput: string;
  onAnswerInputChange: (value: string) => void;
  onApplyAnswer: () => void;
  sdpError: string | null;
  generatingOffer: boolean;
}

type ConnectTab = 'peerjs' | 'manual';

export function PhoneConnectModal({
  open,
  onClose,
  peerUrl,
  peerStatus,
  peerCode,
  peerCodeError,
  onUseCustomCode,
  onRegenerateCode,
  onStartPeerJs,
  offerText,
  onGenerateOffer,
  answerInput,
  onAnswerInputChange,
  onApplyAnswer,
  sdpError,
  generatingOffer,
}: PhoneConnectModalProps) {
  const [tab, setTab] = useState<ConnectTab>('peerjs');
  const [customHost, setCustomHost] = useState('');
  const [customPort, setCustomPort] = useState('');
  const [customPath, setCustomPath] = useState('');
  const [customCode, setCustomCode] = useState('');

  useEffect(() => {
    if (!open) return;
    onStartPeerJs(undefined);
    // Start PeerJS once per modal opening; custom server can be applied explicitly.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open ]);

  if (!open) return null;

  const applyCustomServer = () => {
    const host = customHost.trim();
    if (!host) {
      onStartPeerJs(undefined);
      return;
    }
    const port = Number.parseInt(customPort, 10);
    onStartPeerJs({
      host,
      ...(Number.isFinite(port) && port > 0 ? { port } : {}),
      ...(customPath.trim() ? { path: customPath.trim() } : {}),
    });
  };

  return (
    <NativeDialog open={open} onClose={onClose} title="Connect Phone Camera">
      <div role="tablist" aria-label="Phone connection method" className="mb-4 flex gap-2">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'peerjs'}
          data-testid="peerjs-tab"
          onClick={() => setTab('peerjs')}
          className={`rounded-lg px-3 py-2 text-sm font-medium ${
            tab === 'peerjs'
              ? 'bg-[var(--accent-amber)] text-black'
              : 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
          }`}
        >
          Phone Code (PeerJS)
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'manual'}
          data-testid="manual-sdp-tab"
          onClick={() => setTab('manual')}
          className={`rounded-lg px-3 py-2 text-sm font-medium ${
            tab === 'manual'
              ? 'bg-[var(--accent-amber)] text-black'
              : 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
          }`}
        >
          Manual SDP (Serverless)
        </button>
      </div>

      {tab === 'peerjs' && (
        <div className="flex flex-col gap-3">
          <p className="text-sm text-[var(--text-secondary)]">
            On the phone, open the phone page address shown below, type the
            6-digit phone code, and tap Connect. Status: {peerStatus}
          </p>
          {peerCode && (
            <div className="rounded-lg bg-[var(--bg-surface)] px-3 py-2 text-center">
              <span className="text-sm text-[var(--text-secondary)]">Phone code: </span>
              <span
                data-testid="peer-code"
                className="font-mono text-3xl font-extrabold tracking-widest"
              >
                {formatPeerCode(peerCode)}
              </span>
              <p className="text-xs text-[var(--text-muted)]">
                The code is typed on the phone — it is never part of a URL.
              </p>
            </div>
          )}
          {peerCodeError && (
            <div
              role="alert"
              className="rounded-lg border border-[var(--rec-red)] bg-[var(--rec-red-dim)] px-3 py-2 text-sm"
            >
              {peerCodeError}
            </div>
          )}
          <div className="flex flex-wrap items-end gap-2">
            <div className="flex flex-col gap-1">
              <label htmlFor="custom-peer-code" className="text-sm font-medium">
                Custom phone code (6 digits)
              </label>
              <input
                id="custom-peer-code"
                data-testid="custom-peer-code-input"
                type="text"
                inputMode="numeric"
                autoComplete="off"
                maxLength={6}
                value={customCode}
                onChange={(event) => setCustomCode(event.target.value)}
                placeholder="6 digits"
                className="w-44 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-2 font-mono text-sm"
              />
            </div>
            <button
              type="button"
              data-testid="apply-peer-code-btn"
              onClick={() => onUseCustomCode(customCode)}
              className="rounded-lg bg-[var(--bg-elevated)] px-3 py-2 text-sm font-medium"
            >
              Use This Code
            </button>
            <button
              type="button"
              data-testid="regenerate-peer-code-btn"
              onClick={onRegenerateCode}
              className="rounded-lg bg-[var(--bg-elevated)] px-3 py-2 text-sm font-medium"
            >
              Generate New Code
            </button>
          </div>
          {peerUrl && (
            <div className="flex flex-col gap-1">
              <label htmlFor="phone-connect-url" className="text-sm font-medium">
                Phone page address (open this on the phone)
              </label>
              <input
                id="phone-connect-url"
                type="text"
                readOnly
                value={peerUrl}
                className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-2 text-xs"
              />
            </div>
          )}
          <details>
            <summary className="cursor-pointer text-sm font-medium">
              Optional custom PeerServer
            </summary>
            <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
              <div className="flex flex-col gap-1">
                <label htmlFor="peer-host" className="text-xs">
                  PeerServer Host
                </label>
                <input
                  id="peer-host"
                  type="text"
                  value={customHost}
                  onChange={(event) => setCustomHost(event.target.value)}
                  className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1 text-sm"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="peer-port" className="text-xs">
                  PeerServer Port
                </label>
                <input
                  id="peer-port"
                  type="text"
                  value={customPort}
                  onChange={(event) => setCustomPort(event.target.value)}
                  className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1 text-sm"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="peer-path" className="text-xs">
                  PeerServer Path
                </label>
                <input
                  id="peer-path"
                  type="text"
                  value={customPath}
                  onChange={(event) => setCustomPath(event.target.value)}
                  className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1 text-sm"
                />
              </div>
            </div>
            <button
              type="button"
              onClick={applyCustomServer}
              className="mt-2 rounded-lg bg-[var(--bg-elevated)] px-3 py-2 text-sm font-medium"
            >
              Use Custom PeerServer
            </button>
          </details>
        </div>
      )}

      {tab === 'manual' && (
        <div className="flex flex-col gap-3">
          <p className="text-sm text-[var(--text-secondary)]">
            Serverless pairing: generate an offer here, copy it to the phone,
            then paste the phone&apos;s answer back here. No signaling server is used.
          </p>
          <button
            type="button"
            data-testid="generate-offer-btn"
            onClick={onGenerateOffer}
            disabled={generatingOffer}
            className="self-start rounded-lg bg-[var(--accent-teal)] px-3 py-2 text-sm font-semibold text-black disabled:opacity-50"
          >
            {generatingOffer ? 'Generating Offer…' : 'Generate Offer'}
          </button>

          {offerText && (
            <div className="flex flex-col gap-2">
              <p className="text-sm font-medium">Offer payload (copy to the phone)</p>
              <pre className="max-h-36 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-[var(--bg-surface)] p-2 text-[11px]">
                {offerText}
              </pre>
            </div>
          )}

          <div className="flex flex-col gap-1">
            <label htmlFor="sdp-answer-input" className="text-sm font-medium">
              Paste Answer (SDP)
            </label>
            <textarea
              id="sdp-answer-input"
              data-testid="sdp-input"
              placeholder="CR1:… paste the answer payload from the phone"
              value={answerInput}
              onChange={(event) => onAnswerInputChange(event.target.value)}
              rows={4}
              className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-2 text-xs"
            />
          </div>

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
            onClick={onApplyAnswer}
            className="self-start rounded-lg bg-[var(--accent-amber)] px-3 py-2 text-sm font-semibold text-black"
          >
            Apply Answer
          </button>
        </div>
      )}
    </NativeDialog>
  );
}
