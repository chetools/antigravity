import { describe, expect, it } from 'vitest';
import {
  codeFromPeerId,
  formatPeerCode,
  generatePeerCode,
  isValidPeerCode,
  peerIdForCode,
  sanitizePeerCode,
} from './peerCode';

describe('peerCode (6-digit numeric)', () => {
  it('generates exactly 6 digits', () => {
    for (let i = 0; i < 200; i += 1) {
      expect(generatePeerCode()).toMatch(/^\d{6}$/);
    }
  });

  it('is deterministic with an injected rng', () => {
    expect(generatePeerCode(() => 0)).toBe('000000');
    expect(generatePeerCode(() => 0.99999)).toBe('999999');
    expect(generatePeerCode(() => 0.42)).toBe('444444');
  });

  it('formats for display as two groups of three', () => {
    expect(formatPeerCode('483916')).toBe('483 916');
    expect(formatPeerCode('483 916')).toBe('483 916');
    expect(formatPeerCode('12')).toBe('12');
  });

  it('sanitizes typed codes to digits only, max 6', () => {
    expect(sanitizePeerCode('483 916')).toBe('483916');
    expect(sanitizePeerCode('48-39-16')).toBe('483916');
    expect(sanitizePeerCode('abc483916xyz')).toBe('483916');
    expect(sanitizePeerCode('1234567890')).toBe('123456');
    expect(sanitizePeerCode('')).toBe('');
  });

  it('validates exactly 6 digits', () => {
    expect(isValidPeerCode('483916')).toBe(true);
    expect(isValidPeerCode('000000')).toBe(true);
    expect(isValidPeerCode('48391')).toBe(false);
    expect(isValidPeerCode('4839160')).toBe(false);
    expect(isValidPeerCode('48391a')).toBe(false);
    expect(isValidPeerCode('483 916')).toBe(false);
  });

  it('round-trips code <-> peer id with the clickrec- prefix', () => {
    expect(peerIdForCode('483916')).toBe('clickrec-483916');
    expect(codeFromPeerId('clickrec-483916')).toBe('483916');
    expect(codeFromPeerId('some-other-id')).toBeNull();
    expect(codeFromPeerId('clickrec-')).toBeNull();
  });
});
