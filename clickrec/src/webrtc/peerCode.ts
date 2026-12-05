/**
 * Short numeric PeerJS codes for ClickRec phone pairing.
 *
 * Pairing flow: the desktop displays a 6-digit code; the phone opens the
 * plain phone page (`?mode=phone` — the code is never part of any URL),
 * types the code, and connects. The full PeerJS id registered with the
 * signaling server is `clickrec-<6 digits>`.
 */

export const PEER_ID_PREFIX = 'clickrec-';

export const PEER_CODE_LENGTH = 6;

const DIGITS = '0123456789';

/** Generates a fresh random 6-digit code for this session. */
export function generatePeerCode(random: () => number = Math.random): string {
  let code = '';
  for (let i = 0; i < PEER_CODE_LENGTH; i += 1) {
    const idx = Math.min(DIGITS.length - 1, Math.floor(random() * DIGITS.length));
    code += DIGITS[idx];
  }
  return code;
}

/** Formats a code for display in two groups of three: "483 916". */
export function formatPeerCode(code: string): string {
  const clean = sanitizePeerCode(code);
  if (clean.length !== PEER_CODE_LENGTH) return clean;
  return `${clean.slice(0, 3)} ${clean.slice(3)}`;
}

/** Sanitizes typed code text: digits only (spaces and separators dropped), capped at 6. */
export function sanitizePeerCode(raw: string): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\D+/g, '').slice(0, PEER_CODE_LENGTH);
}

/** A code is usable only when it is exactly 6 digits. */
export function isValidPeerCode(code: string): boolean {
  return typeof code === 'string' && /^\d{6}$/.test(code);
}

/** Full PeerJS id for a 6-digit code. */
export function peerIdForCode(code: string): string {
  return `${PEER_ID_PREFIX}${code}`;
}

/** Code portion of a full PeerJS id, or null when the id has no prefix. */
export function codeFromPeerId(peerId: string): string | null {
  if (typeof peerId !== 'string' || !peerId.startsWith(PEER_ID_PREFIX)) {
    return null;
  }
  const code = peerId.slice(PEER_ID_PREFIX.length);
  return code.length > 0 ? code : null;
}
