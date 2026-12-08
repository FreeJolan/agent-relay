/**
 * Local trust store, all under ~/.agent-relay (0700 dir, 0600 files):
 * - identity.json   the Mac's static X25519 key pair
 * - devices.json    paired phones and their pinned public keys (source of truth for E2EE)
 * - pending/<id>    one-time pairing secrets created by `agent-relay pair`
 *
 * The CLI and the daemon are separate processes, so the daemon re-reads
 * devices.json when its mtime changes.
 */
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { generateKeyPair, toB64u, type KeyPair, type PairingOffer } from '@agent-relay/crypto';
import { DEFAULT_RELAY_URL, deviceKey, type DeviceRecord } from '@agent-relay/protocol';
import type { Upstash } from '@agent-relay/transport';
import { homeDir, type DaemonConfig } from './config';
import { LocalizedError, m } from './i18n';

const identityPath = join(homeDir, 'identity.json');
const devicesPath = join(homeDir, 'devices.json');
const pendingDir = join(homeDir, 'pending');
export const PAIRING_TTL_MS = 10 * 60_000;

function writePrivate(path: string, value: unknown): void {
  mkdirSync(homeDir, { recursive: true, mode: 0o700 });
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  chmodSync(path, 0o600);
}

export function loadOrCreateIdentity(): KeyPair {
  if (existsSync(identityPath)) return JSON.parse(readFileSync(identityPath, 'utf8')) as KeyPair;
  const identity = generateKeyPair();
  writePrivate(identityPath, identity);
  return identity;
}

export interface PairedDevice {
  deviceId: string;
  publicKey: string;
  name: string;
  pairedAt: number;
}

export class DeviceStore {
  private cache: { mtimeMs: number; devices: Map<string, PairedDevice> } | undefined;

  all(): PairedDevice[] {
    return [...this.load().values()];
  }

  get(deviceId: string): PairedDevice | undefined {
    return this.load().get(deviceId);
  }

  add(device: PairedDevice): void {
    const devices = this.load();
    devices.set(device.deviceId, device);
    this.save(devices);
  }

  remove(deviceId: string): boolean {
    const devices = this.load();
    const removed = devices.delete(deviceId);
    if (removed) this.save(devices);
    return removed;
  }

  private load(): Map<string, PairedDevice> {
    if (!existsSync(devicesPath)) return new Map();
    const mtimeMs = statSync(devicesPath).mtimeMs;
    if (this.cache?.mtimeMs !== mtimeMs) {
      const list = JSON.parse(readFileSync(devicesPath, 'utf8')) as PairedDevice[];
      this.cache = { mtimeMs, devices: new Map(list.map((d) => [d.deviceId, d])) };
    }
    return new Map(this.cache.devices);
  }

  private save(devices: Map<string, PairedDevice>): void {
    writePrivate(devicesPath, [...devices.values()]);
    this.cache = undefined;
  }
}

interface PendingPairing {
  deviceId: string;
  secret: string;
  name: string;
  expiresAt: number;
}

const pendingPath = (deviceId: string) => join(pendingDir, `${deviceId.replace(/[^A-Za-z0-9_-]/g, '')}.json`);

/**
 * Creates a one-time pairing: pre-registers a device id + relay token in Redis
 * (expires with the offer) and stores the secret locally for the daemon.
 */
export async function createPairing(
  config: DaemonConfig,
  identity: KeyPair,
  redis: Upstash,
  name = 'phone',
): Promise<PairingOffer> {
  const deviceId = `dev-${randomBytes(8).toString('hex')}`;
  const token = randomBytes(32).toString('base64url');
  const secret = toB64u(randomBytes(32));
  const now = Date.now();
  const expiresAt = now + PAIRING_TTL_MS;
  const record: DeviceRecord = {
    machineId: config.machineId,
    tokenHash: createHash('sha256').update(token).digest('hex'),
    name,
    createdAt: now,
  };
  await redis.command('SET', deviceKey(deviceId), JSON.stringify(record), 'PX', PAIRING_TTL_MS);
  mkdirSync(pendingDir, { recursive: true, mode: 0o700 });
  writePrivate(pendingPath(deviceId), { deviceId, secret, name, expiresAt } satisfies PendingPairing);
  return {
    v: 1,
    url: config.relayUrl ?? DEFAULT_RELAY_URL,
    machineId: config.machineId,
    machineName: config.machineName,
    macPub: identity.publicKey,
    deviceId,
    token,
    secret,
    exp: expiresAt,
  };
}

export function takePendingPairing(deviceId: string): PendingPairing | undefined {
  const path = pendingPath(deviceId);
  if (!existsSync(path)) return undefined;
  const pending = JSON.parse(readFileSync(path, 'utf8')) as PendingPairing;
  if (pending.expiresAt < Date.now()) {
    rmSync(path, { force: true });
    return undefined;
  }
  return pending;
}

export function dropPendingPairing(deviceId: string): void {
  rmSync(pendingPath(deviceId), { force: true });
}

/** Removes expired pending pairings left behind by abandoned `pair` runs. */
export function sweepPendingPairings(): void {
  if (!existsSync(pendingDir)) return;
  for (const file of readdirSync(pendingDir)) {
    try {
      const pending = JSON.parse(readFileSync(join(pendingDir, file), 'utf8')) as PendingPairing;
      if (pending.expiresAt < Date.now()) rmSync(join(pendingDir, file), { force: true });
    } catch {
      rmSync(join(pendingDir, file), { force: true });
    }
  }
}

/** Makes the relay record permanent once the Mac accepted the pairing. */
export async function confirmDeviceRecord(redis: Upstash, deviceId: string, name: string): Promise<void> {
  const raw = await redis.command<string | null>('GET', deviceKey(deviceId));
  if (!raw) throw new LocalizedError(m('pair.expired'));
  const record = JSON.parse(raw) as DeviceRecord;
  await redis.command('SET', deviceKey(deviceId), JSON.stringify({ ...record, name, pairedAt: Date.now() }));
}

export async function revokeDevice(redis: Upstash, store: DeviceStore, deviceId: string): Promise<boolean> {
  const removedLocal = store.remove(deviceId);
  const removedRemote = await redis.command<number>('DEL', deviceKey(deviceId));
  return removedLocal || removedRemote > 0;
}
