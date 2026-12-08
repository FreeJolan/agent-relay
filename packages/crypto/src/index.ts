/**
 * End-to-end encryption between the phone and the Mac. Pure JS (noble), so the
 * same code runs in Node (daemon) and React Native (app); the RN app must
 * provide `crypto.getRandomValues` (expo-crypto) before importing this.
 *
 * Trust model
 * - The pairing QR is the only out-of-band channel. It carries the Mac's static
 *   X25519 public key and a one-time `secret` the relay and Upstash never see.
 * - The phone proves it scanned the QR with HMAC(pairKey(secret), deviceId|devicePub);
 *   the Mac pins that device public key. A relay that swapped keys could not forge it.
 * - Messages: XChaCha20-Poly1305 with keys from X25519(static, static) + HKDF,
 *   one key per direction, random 24-byte nonces, AAD binding direction and ids.
 *   Each plaintext carries a timestamp and a random id; receivers drop stale or
 *   repeated ones (replay protection). No forward secrecy in v1.
 */
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { x25519 } from '@noble/curves/ed25519.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { randomBytes } from '@noble/hashes/utils.js';

const encoder = new TextEncoder();
const utf8 = (s: string) => encoder.encode(s);

/** UTF-8 decode; falls back to a manual decoder where TextDecoder is missing (older Hermes). */
export function utf8Decode(bytes: Uint8Array): string {
  if (typeof TextDecoder !== 'undefined') return new TextDecoder().decode(bytes);
  let out = '';
  for (let i = 0; i < bytes.length; ) {
    const b = bytes[i++]!;
    let cp: number;
    if (b < 0x80) cp = b;
    else if (b < 0xe0) cp = ((b & 0x1f) << 6) | (bytes[i++]! & 0x3f);
    else if (b < 0xf0) cp = ((b & 0x0f) << 12) | ((bytes[i++]! & 0x3f) << 6) | (bytes[i++]! & 0x3f);
    else cp = ((b & 0x07) << 18) | ((bytes[i++]! & 0x3f) << 12) | ((bytes[i++]! & 0x3f) << 6) | (bytes[i++]! & 0x3f);
    out += String.fromCodePoint(cp);
  }
  return out;
}

// ---------------------------------------------------------------------------
// base64url without Buffer (React Native has none)
// ---------------------------------------------------------------------------

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const LOOKUP = new Map([...ALPHABET].map((c, i) => [c, i]));

export function toB64u(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += ALPHABET[(n >> 18) & 63]! + ALPHABET[(n >> 12) & 63]!;
    if (i + 1 < bytes.length) out += ALPHABET[(n >> 6) & 63]!;
    if (i + 2 < bytes.length) out += ALPHABET[n & 63]!;
  }
  return out;
}

export function fromB64u(text: string): Uint8Array {
  const clean = text.replace(/=+$/, '');
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let buffer = 0;
  let bits = 0;
  let j = 0;
  for (const c of clean) {
    const v = LOOKUP.get(c);
    if (v === undefined) throw new Error('invalid base64url');
    buffer = (buffer << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[j++] = (buffer >> bits) & 0xff;
    }
  }
  return out.subarray(0, j);
}

export function randomId(bytes = 16): string {
  return toB64u(randomBytes(bytes));
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

// ---------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------

export interface KeyPair {
  /** base64url X25519 public key */
  publicKey: string;
  /** base64url X25519 secret key */
  secretKey: string;
}

export function generateKeyPair(): KeyPair {
  const secret = x25519.utils.randomSecretKey();
  return { publicKey: toB64u(x25519.getPublicKey(secret)), secretKey: toB64u(secret) };
}

// ---------------------------------------------------------------------------
// Pairing
// ---------------------------------------------------------------------------

export const OFFER_PREFIX = 'agentrelay://pair?d=';

/** Everything the phone needs, carried in the QR code. Valid for one pairing until `exp`. */
export interface PairingOffer {
  v: 1;
  /** Relay WebSocket URL, e.g. wss://agent-relay.site/api/ws */
  url: string;
  machineId: string;
  machineName: string;
  /** Mac static public key (base64url). */
  macPub: string;
  /** Device id and relay token pre-registered for this pairing. */
  deviceId: string;
  token: string;
  /** One-time pairing secret (base64url); never sent to the relay. */
  secret: string;
  /** Expiry, epoch ms. */
  exp: number;
}

export function encodeOffer(offer: PairingOffer): string {
  return OFFER_PREFIX + toB64u(utf8(JSON.stringify(offer)));
}

export function decodeOffer(text: string): PairingOffer {
  const trimmed = text.trim();
  if (!trimmed.startsWith(OFFER_PREFIX)) throw new Error('not an Agent Relay pairing code');
  const offer = JSON.parse(utf8Decode(fromB64u(trimmed.slice(OFFER_PREFIX.length)))) as PairingOffer;
  const fields: (keyof PairingOffer)[] = ['url', 'machineId', 'machineName', 'macPub', 'deviceId', 'token', 'secret'];
  if (offer.v !== 1 || fields.some((f) => typeof offer[f] !== 'string') || typeof offer.exp !== 'number') {
    throw new Error('unsupported pairing code');
  }
  return offer;
}

function pairKey(secret: string): Uint8Array {
  return hkdf(sha256, fromB64u(secret), undefined, utf8('agent-relay/v1/pair-key'), 32);
}

function proofInput(machineId: string, deviceId: string, devicePub: string): Uint8Array {
  return utf8(`agent-relay/v1/pair|${machineId}|${deviceId}|${devicePub}`);
}

/** Phone side: proves knowledge of the QR secret and binds the device public key. */
export function pairingProof(secret: string, machineId: string, deviceId: string, devicePub: string): string {
  return toB64u(hmac(sha256, pairKey(secret), proofInput(machineId, deviceId, devicePub)));
}

/** Mac side, constant time. */
export function verifyPairingProof(
  secret: string,
  machineId: string,
  deviceId: string,
  devicePub: string,
  proof: string,
): boolean {
  try {
    return equalBytes(fromB64u(pairingProof(secret, machineId, deviceId, devicePub)), fromB64u(proof));
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Sealed channel
// ---------------------------------------------------------------------------

export type Role = 'mac' | 'phone';

/** Wire form of a sealed message (JSON). */
export interface Sealed {
  v: 1;
  /** base64url 24-byte nonce */
  n: string;
  /** base64url ciphertext + tag */
  c: string;
}

export function isSealed(value: unknown): value is Sealed {
  const s = value as Partial<Sealed> | null;
  return !!s && s.v === 1 && typeof s.n === 'string' && typeof s.c === 'string';
}

/** Accept messages whose timestamp is within this window of our clock. */
export const MAX_CLOCK_SKEW_MS = 10 * 60_000;

export class DecryptError extends Error {
  constructor(
    message: string,
    readonly reason: 'bad_format' | 'auth_failed' | 'stale' | 'replay',
  ) {
    super(message);
    this.name = 'DecryptError';
  }
}

export interface ChannelOptions {
  role: Role;
  /** Own static secret key (base64url). */
  secretKey: string;
  /** Peer static public key (base64url). */
  peerPublicKey: string;
  machineId: string;
  deviceId: string;
  now?: () => number;
}

/** One phone <-> Mac pair. Not thread-safe; one instance per peer. */
export class SecureChannel {
  private readonly sendKey: Uint8Array;
  private readonly recvKey: Uint8Array;
  private readonly sendAad: Uint8Array;
  private readonly recvAad: Uint8Array;
  private readonly seen = new Map<string, number>();
  private readonly now: () => number;

  constructor(options: ChannelOptions) {
    const { role, machineId, deviceId } = options;
    this.now = options.now ?? Date.now;
    const shared = x25519.getSharedSecret(fromB64u(options.secretKey), fromB64u(options.peerPublicKey));
    const salt = utf8(`${machineId}|${deviceId}`);
    const key = (dir: string) => hkdf(sha256, shared, salt, utf8(`agent-relay/v1/${dir}`), 32);
    const toMac = key('phone->mac');
    const toPhone = key('mac->phone');
    this.sendKey = role === 'phone' ? toMac : toPhone;
    this.recvKey = role === 'phone' ? toPhone : toMac;
    const aad = (dir: string) => utf8(`agent-relay/v1|${dir}|${machineId}|${deviceId}`);
    this.sendAad = aad(role === 'phone' ? 'phone->mac' : 'mac->phone');
    this.recvAad = aad(role === 'phone' ? 'mac->phone' : 'phone->mac');
  }

  seal(message: string): string {
    const nonce = randomBytes(24);
    const inner = JSON.stringify({ ts: this.now(), id: randomId(12), m: message });
    const cipher = xchacha20poly1305(this.sendKey, nonce, this.sendAad).encrypt(utf8(inner));
    const sealed: Sealed = { v: 1, n: toB64u(nonce), c: toB64u(cipher) };
    return JSON.stringify(sealed);
  }

  /** Accepts the wire JSON string or an already-parsed `Sealed`. */
  open(input: string | Sealed): string {
    let sealed: Sealed;
    try {
      sealed = typeof input === 'string' ? (JSON.parse(input) as Sealed) : input;
    } catch {
      throw new DecryptError('not JSON', 'bad_format');
    }
    if (!isSealed(sealed)) throw new DecryptError('not a sealed message', 'bad_format');
    let plain: Uint8Array;
    try {
      plain = xchacha20poly1305(this.recvKey, fromB64u(sealed.n), this.recvAad).decrypt(fromB64u(sealed.c));
    } catch {
      throw new DecryptError('authentication failed', 'auth_failed');
    }
    const inner = JSON.parse(utf8Decode(plain)) as { ts: number; id: string; m: string };
    const now = this.now();
    if (Math.abs(now - inner.ts) > MAX_CLOCK_SKEW_MS) throw new DecryptError('message too old or clock skew', 'stale');
    this.prune(now);
    if (this.seen.has(inner.id)) throw new DecryptError('replayed message', 'replay');
    this.seen.set(inner.id, inner.ts);
    return inner.m;
  }

  private prune(now: number): void {
    if (this.seen.size < 256) return;
    for (const [id, ts] of this.seen) {
      if (now - ts > 2 * MAX_CLOCK_SKEW_MS) this.seen.delete(id);
    }
  }
}
