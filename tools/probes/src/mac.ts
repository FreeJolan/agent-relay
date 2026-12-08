/**
 * V6 probe: plays the Mac daemon's transport. Keeps an SSE subscription to
 * `to:mac:<machineId>` open, logs every connect / end / heartbeat, and answers
 * phone pings so phone.ts can measure the full round trip.
 *
 * Usage: npm run mac -w @agent-relay/probes   (Ctrl-C to stop)
 * Env:   AR_HEARTBEAT_MS (default 120000)  self-publish liveness probe interval
 */
import { macChannel, phoneChannel, type RelayToMac, type RelayToPhone } from '@agent-relay/protocol';
import { keepSubscribed, Upstash, upstashConfigFromEnv } from '@agent-relay/transport';
import { jsonlLogger, loadDevice, percentile } from './state';

const { machineId } = loadDevice();
const redis = new Upstash(upstashConfigFromEnv());
const log = jsonlLogger(`mac-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '')}`);
const heartbeatMs = Number(process.env.AR_HEARTBEAT_MS ?? 120_000);

const stats = { connects: 0, ends: 0, missed: 0, pings: 0, hbRtt: [] as number[], connectMs: [] as number[] };
const startedAt = Date.now();

const subscription = keepSubscribed(redis, macChannel(machineId), {
  heartbeat: { intervalMs: heartbeatMs, timeoutMs: 15_000, message: JSON.stringify({ k: 'hb', machineId }) },
  onEvent: (event) => {
    if (event.type === 'ready') {
      stats.connects += 1;
      stats.connectMs.push(event.connectMs);
    } else if (event.type === 'ended') {
      stats.ends += 1;
    } else if (event.type === 'heartbeat_missed') {
      stats.missed += 1;
    } else if (event.type === 'heartbeat_ok') {
      stats.hbRtt.push(event.rttMs);
    }
    log({ event: event.type, ...event });
  },
  onMessage: (raw) => {
    let message: RelayToMac;
    try {
      message = JSON.parse(raw) as RelayToMac;
    } catch {
      log({ event: 'bad_message', raw: raw.slice(0, 200) });
      return;
    }
    if (message.k !== 'msg') {
      log({ event: `phone_${message.k}`, from: message.from, connId: message.connId, relayLagMs: Date.now() - message.ts });
      return;
    }
    stats.pings += 1;
    const ping = JSON.parse(message.d) as { ping: number; c: number };
    const frame: RelayToPhone = {
      t: 'msg',
      d: JSON.stringify({ pong: ping.ping, c: ping.c, relayToMacMs: Date.now() - message.ts }),
    };
    redis.publish(phoneChannel(message.from), JSON.stringify(frame)).catch((err: unknown) => {
      log({ event: 'pong_publish_failed', error: String(err) });
    });
  },
});

function summary() {
  return {
    event: 'summary',
    minutes: Math.round((Date.now() - startedAt) / 6000) / 10,
    connects: stats.connects,
    streamEnds: stats.ends,
    heartbeatMissed: stats.missed,
    heartbeats: stats.hbRtt.length,
    hbRttP50: Math.round(percentile(stats.hbRtt, 0.5)),
    hbRttP90: Math.round(percentile(stats.hbRtt, 0.9)),
    hbRttMax: Math.round(Math.max(...stats.hbRtt, 0)),
    connectMsP50: Math.round(percentile(stats.connectMs, 0.5)),
    pingsAnswered: stats.pings,
  };
}

setInterval(() => log(summary()), 10 * 60_000).unref();
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    subscription.stop();
    log(summary());
    process.exit(0);
  });
}
