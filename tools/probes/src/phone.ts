/**
 * Phone simulator: connects to the relay like the app will, authenticates,
 * pings the Mac (mac.ts must be running) every 2 s, and swaps connections
 * make-before-break when the relay says so. Prints a latency summary.
 *
 * Usage: AR_RELAY_URL=wss://<host>/api/ws npm run phone -w @agent-relay/probes
 * Env:   AR_DURATION_MS (default 300000), AR_RECONNECT_MS (override the relay's hint)
 */
import type { PhoneToRelay, RelayToPhone } from '@agent-relay/protocol';
import { jsonlLogger, loadDevice, percentile } from './state';

const relayUrl = process.env.AR_RELAY_URL;
if (!relayUrl) throw new Error('Set AR_RELAY_URL, e.g. wss://<project>.vercel.app/api/ws');
const durationMs = Number(process.env.AR_DURATION_MS ?? 300_000);
const reconnectOverride = process.env.AR_RECONNECT_MS ? Number(process.env.AR_RECONNECT_MS) : undefined;
const device = loadDevice();
const log = jsonlLogger(`phone-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '')}`);

interface Conn {
  ws: WebSocket;
  id: number;
  relayConnId?: string;
}

const rtts: number[] = [];
const relayToMac: number[] = [];
const sent = new Map<number, number>();
let active: Conn | undefined;
let nextConnId = 1;
let swaps = 0;
let pingSeq = 0;
let macOffline = 0;
const startedAt = Date.now();

function send(conn: Conn, frame: PhoneToRelay) {
  conn.ws.send(JSON.stringify(frame));
}

function connect(): Promise<Conn> {
  return new Promise((resolve, reject) => {
    const openedAt = Date.now();
    const conn: Conn = { ws: new WebSocket(relayUrl!), id: nextConnId++ };
    const timeout = setTimeout(() => reject(new Error(`conn ${conn.id}: not ready in 15s`)), 15_000);
    conn.ws.addEventListener('open', () => {
      log({ event: 'ws_open', conn: conn.id, ms: Date.now() - openedAt });
      send(conn, { t: 'auth', deviceId: device.deviceId, token: device.token });
    });
    conn.ws.addEventListener('message', (ev) => {
      const frame = JSON.parse(String(ev.data)) as RelayToPhone;
      switch (frame.t) {
        case 'ready': {
          clearTimeout(timeout);
          conn.relayConnId = frame.connId;
          log({ event: 'ready', conn: conn.id, ms: Date.now() - openedAt, region: frame.region, reconnectInMs: frame.reconnectInMs });
          const swapIn = reconnectOverride ?? frame.reconnectInMs;
          setTimeout(() => void swap(conn), swapIn).unref();
          resolve(conn);
          break;
        }
        case 'msg': {
          const pong = JSON.parse(frame.d) as { pong: number; c: number; relayToMacMs: number };
          if (sent.delete(pong.pong)) {
            rtts.push(Date.now() - pong.c);
            relayToMac.push(pong.relayToMacMs);
          }
          break;
        }
        case 'mac':
          if (!frame.online) macOffline += 1;
          log({ event: 'mac_status', conn: conn.id, online: frame.online });
          break;
        default:
          log({ event: `frame_${frame.t}`, conn: conn.id, frame });
      }
    });
    conn.ws.addEventListener('close', (ev) => {
      clearTimeout(timeout);
      log({ event: 'ws_close', conn: conn.id, code: ev.code, reason: ev.reason, wasActive: active === conn });
      if (active === conn) {
        active = undefined;
        // Unplanned drop: reconnect right away.
        void connect().then((c) => (active = c)).catch((err: unknown) => log({ event: 'reconnect_failed', error: String(err) }));
      }
    });
    conn.ws.addEventListener('error', () => {
      // 'close' follows.
    });
  });
}

/** Make-before-break: open the replacement, switch traffic, then close the old one. */
async function swap(old: Conn) {
  if (active !== old) return;
  const t0 = Date.now();
  try {
    const fresh = await connect();
    active = fresh;
    swaps += 1;
    old.ws.close(1000, 'replaced');
    log({ event: 'swapped', from: old.id, to: fresh.id, ms: Date.now() - t0 });
  } catch (err) {
    log({ event: 'swap_failed', error: String(err) });
  }
}

active = await connect();
const pinger = setInterval(() => {
  if (!active) return;
  pingSeq += 1;
  const c = Date.now();
  sent.set(pingSeq, c);
  send(active, { t: 'msg', d: JSON.stringify({ ping: pingSeq, c }) });
}, 2_000);

await new Promise((resolve) => setTimeout(resolve, durationMs));
clearInterval(pinger);
await new Promise((resolve) => setTimeout(resolve, 3_000)); // let late pongs land
const lost = [...sent.values()].filter((c) => Date.now() - c > 3_000).length;
log({
  event: 'summary',
  minutes: Math.round((Date.now() - startedAt) / 6000) / 10,
  pings: pingSeq,
  answered: rtts.length,
  lost,
  rttP50: Math.round(percentile(rtts, 0.5)),
  rttP90: Math.round(percentile(rtts, 0.9)),
  rttMax: Math.round(Math.max(...rtts, 0)),
  relayToMacP50: Math.round(percentile(relayToMac, 0.5)),
  swaps,
  macOfflineFrames: macOffline,
});
const last = active as Conn | undefined;
active = undefined;
last?.ws.close(1000, 'done');
setTimeout(() => process.exit(0), 500);
