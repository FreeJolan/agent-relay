/**
 * Daemon config in ~/.agent-relay/config.json (mode 0600): machine identity
 * and the Upstash credentials. Created once by `agent-relay init`.
 */
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { join } from 'node:path';
import type { UpstashConfig } from '@agent-relay/transport';

export interface DaemonConfig {
  machineId: string;
  machineName: string;
  upstash: UpstashConfig;
  /** Hold `caffeinate -i` while the daemon runs (default true). */
  keepAwake: boolean;
  /**
   * Relay WebSocket URL put into pairing QR codes, e.g. wss://relay.example.com/api/ws. It must be
   * the relay deployed with the same Upstash database as `upstash`. Configs written before this
   * setting existed fall back to DEFAULT_RELAY_URL.
   */
  relayUrl?: string;
  /**
   * When an Antigravity question is held for the phone (the desktop cannot show it meanwhile):
   * 'away' (default) only while nobody has used the Mac for 2 minutes, released when someone
   * comes back; 'always' every time.
   */
  antigravityHold?: 'away' | 'always';
}

export const homeDir = process.env.AGENT_RELAY_HOME ?? join(homedir(), '.agent-relay');
export const configPath = join(homeDir, 'config.json');

export function loadConfig(): DaemonConfig {
  if (!existsSync(configPath)) {
    throw new Error(`No config at ${configPath}. Run \`agent-relay init --env-file <path to .env with KV_REST_API_URL/TOKEN>\` first.`);
  }
  const config = JSON.parse(readFileSync(configPath, 'utf8')) as Partial<DaemonConfig>;
  if (!config.machineId || !config.upstash?.url || !config.upstash.token) {
    throw new Error(`${configPath} is incomplete; run \`agent-relay init\` again.`);
  }
  return { machineName: hostname(), keepAwake: true, ...config } as DaemonConfig;
}

/** Minimal dotenv parser for `vercel env pull` output: KEY="value" lines. */
export function parseEnvFile(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (!match) continue;
    let value = match[2]!;
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    env[match[1]!] = value;
  }
  return env;
}

/** `https://relay.example.com` or `relay.example.com` → `wss://relay.example.com/api/ws`. */
export function normalizeRelayUrl(input: string): string {
  let url = input.trim();
  if (!/^[a-z]+:\/\//i.test(url)) url = `wss://${url}`;
  const parsed = new URL(url.replace(/^http/i, 'ws'));
  if (parsed.protocol !== 'wss:' && parsed.protocol !== 'ws:') throw new Error(`not a relay URL: ${input}`);
  if (parsed.pathname === '/' || parsed.pathname === '') parsed.pathname = '/api/ws';
  return parsed.toString().replace(/\/$/, '');
}

/**
 * Writes the config, keeping an existing machineId (so paired phones stay valid) and the other
 * settings. Credentials come from an env file (never from argv, which `ps` can see). The relay URL
 * comes from `relayUrl`, the env file's AGENT_RELAY_URL, or the existing config.
 */
export function initConfig(envFile: string, relayUrl?: string): { path: string; config: DaemonConfig; created: boolean } {
  const env = parseEnvFile(readFileSync(envFile, 'utf8'));
  const url = env.KV_REST_API_URL ?? env.UPSTASH_REDIS_REST_URL;
  const token = env.KV_REST_API_TOKEN ?? env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) throw new Error(`${envFile} has no KV_REST_API_URL / KV_REST_API_TOKEN`);

  let previous: Partial<DaemonConfig> = {};
  if (existsSync(configPath)) previous = JSON.parse(readFileSync(configPath, 'utf8')) as Partial<DaemonConfig>;
  const relay = relayUrl ?? env.AGENT_RELAY_URL ?? previous.relayUrl;
  if (!relay) {
    throw new Error('Which relay do phones connect to? Pass --relay-url wss://<your relay domain>/api/ws (or set AGENT_RELAY_URL in the env file).');
  }
  const config: DaemonConfig = {
    ...previous,
    machineId: previous.machineId ?? `mac-${randomBytes(6).toString('hex')}`,
    machineName: previous.machineName ?? hostname().replace(/\.local$/, ''),
    upstash: { url: url.replace(/\/+$/, ''), token },
    keepAwake: previous.keepAwake ?? true,
    relayUrl: normalizeRelayUrl(relay),
  };
  mkdirSync(homeDir, { recursive: true, mode: 0o700 });
  writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
  chmodSync(configPath, 0o600);
  return { path: configPath, config, created: !previous.machineId };
}
