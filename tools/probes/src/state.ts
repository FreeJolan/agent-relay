import { chmodSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Local credentials for the probe device. Lives outside the repo, mode 0600. */
export interface ProbeDevice {
  machineId: string;
  deviceId: string;
  token: string;
}

export const stateDir = join(homedir(), '.agent-relay', 'probe');
const devicePath = join(stateDir, 'device.json');

export function saveDevice(device: ProbeDevice): string {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  writeFileSync(devicePath, JSON.stringify(device, null, 2), { mode: 0o600 });
  chmodSync(devicePath, 0o600);
  return devicePath;
}

export function loadDevice(): ProbeDevice {
  try {
    return JSON.parse(readFileSync(devicePath, 'utf8')) as ProbeDevice;
  } catch {
    throw new Error(`No probe device at ${devicePath}. Run \`npm run register-device -w @agent-relay/probes\` first.`);
  }
}

/** Writes a JSON file readable only by the user (credentials, keys). */
export function saveJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, JSON.stringify(value, null, 2), { mode: 0o600 });
  chmodSync(path, 0o600);
}

/** Appends JSON lines to tools/probes/out/<name>.jsonl (git-ignored). */
export function jsonlLogger(name: string): (record: Record<string, unknown>) => void {
  const outDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'out');
  mkdirSync(outDir, { recursive: true });
  const file = join(outDir, `${name}.jsonl`);
  return (record) => {
    const line = JSON.stringify({ at: new Date().toISOString(), ...record });
    appendFileSync(file, line + '\n');
    console.log(line);
  };
}

export function percentile(values: number[], p: number): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]!;
}
