import { describe, expect, it } from 'vitest';
import {
  DecryptError,
  decodeOffer,
  encodeOffer,
  fromB64u,
  generateKeyPair,
  pairingProof,
  SecureChannel,
  toB64u,
  utf8Decode,
  verifyPairingProof,
  type PairingOffer,
} from './index';

describe('base64url', () => {
  it('round-trips every length', () => {
    for (let len = 0; len < 40; len++) {
      const bytes = Uint8Array.from({ length: len }, (_, i) => (i * 37 + len) & 0xff);
      expect(fromB64u(toB64u(bytes))).toEqual(bytes);
      expect(toB64u(bytes)).toBe(Buffer.from(bytes).toString('base64url'));
    }
  });
});

describe('utf8Decode', () => {
  it('matches TextDecoder, including the manual fallback path', () => {
    const text = 'agent 中文 ✓ 🚀';
    const bytes = new TextEncoder().encode(text);
    expect(utf8Decode(bytes)).toBe(text);
    const saved = globalThis.TextDecoder;
    // @ts-expect-error simulate an engine without TextDecoder
    delete globalThis.TextDecoder;
    try {
      expect(utf8Decode(bytes)).toBe(text);
    } finally {
      globalThis.TextDecoder = saved;
    }
  });
});

describe('pairing', () => {
  const offer: PairingOffer = {
    v: 1,
    url: 'wss://agent-relay.site/api/ws',
    machineId: 'mac-1',
    machineName: 'Office Mac',
    macPub: generateKeyPair().publicKey,
    deviceId: 'dev-1',
    token: 'tok',
    secret: toB64u(new Uint8Array(32).fill(7)),
    exp: 123,
  };

  it('encodes and decodes the QR payload', () => {
    expect(decodeOffer(encodeOffer(offer))).toEqual(offer);
    expect(() => decodeOffer('https://example.com')).toThrow();
  });

  it('verifies the proof only for the same secret, ids and key', () => {
    const device = generateKeyPair();
    const proof = pairingProof(offer.secret, 'mac-1', 'dev-1', device.publicKey);
    expect(verifyPairingProof(offer.secret, 'mac-1', 'dev-1', device.publicKey, proof)).toBe(true);
    expect(verifyPairingProof(offer.secret, 'mac-1', 'dev-1', generateKeyPair().publicKey, proof)).toBe(false);
    expect(verifyPairingProof(offer.secret, 'mac-1', 'dev-2', device.publicKey, proof)).toBe(false);
    expect(verifyPairingProof(toB64u(new Uint8Array(32)), 'mac-1', 'dev-1', device.publicKey, proof)).toBe(false);
    expect(verifyPairingProof(offer.secret, 'mac-1', 'dev-1', device.publicKey, 'garbage!')).toBe(false);
  });
});

describe('SecureChannel', () => {
  const mac = generateKeyPair();
  const phone = generateKeyPair();
  const ids = { machineId: 'mac-1', deviceId: 'dev-1' };
  const make = (now = () => Date.now()) => ({
    p: new SecureChannel({ role: 'phone', secretKey: phone.secretKey, peerPublicKey: mac.publicKey, ...ids, now }),
    m: new SecureChannel({ role: 'mac', secretKey: mac.secretKey, peerPublicKey: phone.publicKey, ...ids, now }),
  });

  it('round-trips in both directions', () => {
    const { p, m } = make();
    expect(m.open(p.seal('hello mac'))).toBe('hello mac');
    expect(p.open(m.seal('hello phone 你好'))).toBe('hello phone 你好');
  });

  it('rejects reflection back to the sender (direction-bound keys)', () => {
    const { p } = make();
    const sealed = p.seal('x');
    expect(() => p.open(sealed)).toThrow(DecryptError);
  });

  it('rejects tampering, wrong peers and replays', () => {
    const { p, m } = make();
    const sealed = JSON.parse(p.seal('x')) as { v: 1; n: string; c: string };
    const flipped = { ...sealed, c: sealed.c.slice(0, -2) + (sealed.c.endsWith('A') ? 'BA' : 'AA') };
    expect(() => m.open(flipped)).toThrow(/authentication/);

    const stranger = new SecureChannel({ role: 'mac', secretKey: generateKeyPair().secretKey, peerPublicKey: phone.publicKey, ...ids });
    expect(() => stranger.open(sealed)).toThrow(/authentication/);

    const otherDevice = new SecureChannel({ role: 'mac', secretKey: mac.secretKey, peerPublicKey: phone.publicKey, machineId: 'mac-1', deviceId: 'dev-2' });
    expect(() => otherDevice.open(sealed)).toThrow(/authentication/);

    expect(m.open(sealed)).toBe('x');
    expect(() => m.open(sealed)).toThrow(/replay/);
  });

  it('rejects messages outside the clock window', () => {
    let t = 1_000_000_000_000;
    const { p, m } = make(() => t);
    const sealed = p.seal('late');
    t += 11 * 60_000;
    expect(() => m.open(sealed)).toThrow(/old/);
  });
});
