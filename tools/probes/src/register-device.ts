/**
 * Registers a probe device in Redis so the phone simulator can authenticate
 * with the relay. Stand-in for QR pairing, which comes later in M1.
 *
 * Usage: npm run register-device -w @agent-relay/probes
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { deviceKey, type DeviceRecord } from '@agent-relay/protocol';
import { Upstash, upstashConfigFromEnv } from '@agent-relay/transport';
import { saveDevice } from './state';

const machineId = process.env.AR_MACHINE_ID ?? `probe-mac-${randomUUID().slice(0, 8)}`;
const deviceId = `probe-phone-${randomUUID().slice(0, 8)}`;
const token = randomBytes(32).toString('base64url');

const record: DeviceRecord = {
  machineId,
  tokenHash: createHash('sha256').update(token).digest('hex'),
  name: 'probe device',
  createdAt: Date.now(),
};

const redis = new Upstash(upstashConfigFromEnv());
// Probe devices expire after 30 days so they never linger as valid credentials.
await redis.command('SET', deviceKey(deviceId), JSON.stringify(record), 'EX', 30 * 24 * 3600);
const path = saveDevice({ machineId, deviceId, token });
console.log(`Registered ${deviceId} for ${machineId}; credentials saved to ${path}`);
