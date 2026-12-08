/**
 * App simulator built on @agent-relay/client (the same code the Expo app uses).
 * Requires the daemon to be running (`agent-relay run`).
 *
 * 1. Pairs (once): runs `agent-relay pair --json`, completes pairing with the
 *    printed code, saves the result to ~/.agent-relay/probe/machine.json.
 * 2. Connects encrypted, waits for the snapshot, reads two sessions, watches one.
 * 3. Checks that a plaintext request from an unpaired device is refused.
 *
 * Usage: npm run app -w @agent-relay/probes
 * Env:   AR_REPAIR=1 force a new pairing; AR_WATCH_MS (default 30000)
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { pair, RelayClient, SessionStore, type ConnectionInfo, type PairedMachine } from '@agent-relay/client';
import type { MacMessage, PlainMacMessage, RelayToPhone } from '@agent-relay/protocol';
import { jsonlLogger, loadDevice, saveJson, stateDir } from './state';

const repoRoot = resolve(fileURLToPath(import.meta.url), '../../../..');
const machinePath = join(stateDir, 'machine.json');
const watchMs = Number(process.env.AR_WATCH_MS ?? 30_000);
const log = jsonlLogger(`app-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '')}`);

async function pairingLink(): Promise<string> {
  const child = spawn(process.execPath, ['--import', 'tsx', 'apps/daemon/src/cli.ts', 'pair', '--json', '--name', 'probe simulator'], {
    cwd: repoRoot,
    stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, NODE_NO_WARNINGS: '1' },
  });
  const rl = createInterface({ input: child.stdout! });
  for await (const line of rl) {
    if (line.startsWith('{')) return (JSON.parse(line) as { link: string }).link;
  }
  throw new Error('agent-relay pair printed no link');
}

async function getMachine(): Promise<PairedMachine> {
  if (!process.env.AR_REPAIR && existsSync(machinePath)) return JSON.parse(readFileSync(machinePath, 'utf8')) as PairedMachine;
  const t0 = Date.now();
  const link = await pairingLink();
  const machine = await pair(link, { deviceName: 'probe simulator' });
  saveJson(machinePath, machine);
  log({ event: 'paired', ms: Date.now() - t0, deviceId: machine.deviceId, machine: machine.machineName });
  return machine;
}

/** A device the relay accepts but the Mac never paired must get `not_paired`. */
async function checkUnpairedRefused(): Promise<void> {
  let device;
  try {
    device = loadDevice();
  } catch {
    log({ event: 'unpaired_check_skipped' });
    return;
  }
  const ws = new WebSocket('wss://agent-relay.site/api/ws');
  const verdict = await new Promise<string>((resolveVerdict) => {
    const timer = setTimeout(() => resolveVerdict('timeout'), 15_000);
    ws.onopen = () => ws.send(JSON.stringify({ t: 'auth', deviceId: device.deviceId, token: device.token }));
    // A revoked device is already refused by the relay, before the Mac sees anything.
    ws.onclose = (ev) => {
      if (ev.code === 4401) {
        clearTimeout(timer);
        resolveVerdict('relay_unauthorized');
      }
    };
    ws.onmessage = (ev) => {
      const frame = JSON.parse(String(ev.data)) as RelayToPhone;
      if (frame.t === 'ready') ws.send(JSON.stringify({ t: 'msg', d: JSON.stringify({ type: 'hello', app: 'plain', version: '0' }) }));
      if (frame.t === 'msg') {
        clearTimeout(timer);
        resolveVerdict((JSON.parse(frame.d) as PlainMacMessage).type);
      }
    };
  });
  ws.close();
  log({ event: 'unpaired_plaintext_hello', verdict });
}

const machine = await getMachine();
const store = new SessionStore();
const counts: Record<string, number> = {};
const statuses: string[] = [];
let lastInfo: ConnectionInfo | undefined;
let snapshotAt = 0;
const startedAt = Date.now();

const client = new RelayClient({
  machine,
  app: 'probe',
  version: '0',
  heartbeatMs: 5_000,
  onStatus: (info) => {
    lastInfo = info;
    if (statuses.at(-1) !== info.status) statuses.push(info.status);
  },
  onMessage: (message: MacMessage) => {
    counts[message.type] = (counts[message.type] ?? 0) + 1;
    if (store.apply(message).resync) client.request({ type: 'list_sessions', reqId: `resync-${Date.now()}` });
    if (message.type === 'sessions' && !snapshotAt) {
      snapshotAt = Date.now();
      log({ event: 'snapshot', ms: snapshotAt - startedAt, sessions: message.sessions.length });
    }
    if (message.type === 'history') log({ event: 'history', session: message.sessionId.slice(0, 28), events: message.events.length });
    if (message.type === 'error') log({ event: 'mac_error', message: message.message });
  },
});
client.start();

while (!snapshotAt && Date.now() - startedAt < 20_000) await new Promise((r) => setTimeout(r, 100));
if (!snapshotAt) throw new Error(`no snapshot; status ${JSON.stringify(lastInfo)}`);

const sessions = store.list();
const orca = sessions.find((s) => s.source === 'orca' && !s.noHistory);
const antigravity = sessions.find((s) => s.source === 'antigravity');
for (const target of [orca, antigravity]) {
  if (target) client.request({ type: 'read_session', reqId: `read-${target.id}`, sessionId: target.id, limit: 20 });
}
const watched = sessions.find((s) => s.status === 'running' && !s.noHistory) ?? orca;
if (watched) client.watch(watched.id);
log({ event: 'watching', session: watched?.id.slice(0, 28) });

await checkUnpairedRefused();
await new Promise((r) => setTimeout(r, watchMs));
log({
  event: 'summary',
  seconds: Math.round((Date.now() - startedAt) / 1000),
  statuses,
  rttMs: lastInfo?.rttMs,
  region: lastInfo?.relayRegion,
  counts,
  sessions: store.list().length,
  rev: store.rev,
  histories: [orca, antigravity, watched].filter(Boolean).map((s) => `${s!.id.slice(0, 20)}:${store.history(s!.id)?.events.length ?? 0}`),
});
client.stop();
setTimeout(() => process.exit(0), 300);
