/**
 * WebSocket gateway on Vercel Functions.
 *
 * One phone connection = one Upstash SSE subscription to `to:phone:<deviceId>`
 * for as long as the socket is open. Frames from the phone are published to
 * `to:mac:<machineId>`. The Mac never connects here: it talks to Upstash
 * directly, so nothing on Vercel runs while the phone app is closed.
 */
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { WebSocketServer, type RawData, type WebSocket } from 'ws';
import {
  deviceKey,
  macChannel,
  phoneChannel,
  type DeviceRecord,
  type PhoneToRelay,
  type RelayErrorCode,
  type RelayToMac,
  type RelayToPhone,
} from '@agent-relay/protocol';
import { commandCount, keepSubscribed, Upstash, upstashConfigFromEnv, upstashUsage, usageSince, type KeptSubscription } from '@agent-relay/transport';

const REGION = process.env.VERCEL_REGION ?? 'local';
/** Must match `maxDuration` for this function in vercel.json. */
const MAX_DURATION_MS = Number(process.env.RELAY_MAX_DURATION_MS ?? 800_000);
/** Clients open a replacement connection this long before the cut-off (make-before-break). */
const RECONNECT_LEAD_MS = 90_000;
/** The relay says goodbye and closes this long before the platform would. */
const BYE_LEAD_MS = 20_000;
const AUTH_TIMEOUT_MS = 10_000;
/** Unauthenticated echo connections (V5 probe) live at most this long. */
const ECHO_MAX_MS = 120_000;
const MAX_FRAME_BYTES = 1024 * 1024;
const MAX_ID_LENGTH = 128;
/**
 * WebSocket ping interval. A phone that drops off the network without a close
 * frame is cut after two missed pongs, so the function instance can stop and
 * the Mac hears `close` instead of streaming into the void until max duration.
 */
const PING_INTERVAL_MS = 20_000;

let upstash: Upstash | undefined;
function redis(): Upstash {
  upstash ??= new Upstash(upstashConfigFromEnv());
  return upstash;
}

const server = createServer((_req, res) => {
  res.writeHead(426, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
  res.end('Upgrade to WebSocket required\n');
});

const wss = new WebSocketServer({ server, maxPayload: MAX_FRAME_BYTES });
wss.on('connection', (ws) => new PhoneConnection(ws));

export default server;

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function tokenMatches(token: string, expectedHash: string): boolean {
  const actual = Buffer.from(sha256Hex(token), 'hex');
  const expected = Buffer.from(expectedHash, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function parseFrame(raw: RawData, isBinary: boolean): PhoneToRelay | undefined {
  if (isBinary) return undefined;
  try {
    const frame = JSON.parse(raw.toString()) as Partial<PhoneToRelay>;
    switch (frame.t) {
      case 'auth':
        return typeof frame.deviceId === 'string' &&
          typeof frame.token === 'string' &&
          frame.deviceId.length > 0 &&
          frame.deviceId.length <= MAX_ID_LENGTH &&
          frame.token.length <= 512
          ? (frame as PhoneToRelay)
          : undefined;
      case 'msg':
        return typeof frame.d === 'string' ? (frame as PhoneToRelay) : undefined;
      case 'echo':
        return typeof frame.n === 'number' && typeof frame.c === 'number' ? (frame as PhoneToRelay) : undefined;
      default:
        return undefined;
    }
  } catch {
    return undefined;
  }
}

class PhoneConnection {
  private readonly connId = randomUUID();
  private state: 'new' | 'authenticating' | 'echo' | 'ready' | 'closed' = 'new';
  private deviceId = '';
  private machineId = '';
  private subscription: KeptSubscription | undefined;
  private publishQueue: Promise<unknown> = Promise.resolve();
  private readonly timers: NodeJS.Timeout[] = [];
  private missedPongs = 0;
  /** Usage accounting, logged when the connection closes (`vercel logs`). */
  private readonly openedAt = Date.now();
  private readonly usageAtOpen = upstashUsage();
  private readonly stats = { fromPhone: 0, toPhone: 0, bytesFromPhone: 0, bytesToPhone: 0 };

  constructor(private readonly ws: WebSocket) {
    ws.on('pong', () => (this.missedPongs = 0));
    const pinger = setInterval(() => {
      if (this.missedPongs >= 2) {
        this.ws.terminate();
        return;
      }
      this.missedPongs += 1;
      this.ws.ping();
    }, PING_INTERVAL_MS);
    this.timers.push(
      pinger,
      setTimeout(() => {
        if (this.state === 'new' || this.state === 'authenticating') {
          this.fail('auth_timeout', 'no auth frame within 10s');
        }
      }, AUTH_TIMEOUT_MS),
      setTimeout(() => {
        this.send({ t: 'bye', reason: 'max_duration' });
        this.ws.close(4000, 'max_duration');
      }, MAX_DURATION_MS - BYE_LEAD_MS),
    );
    ws.on('message', (raw, isBinary) => this.onFrame(raw, isBinary));
    ws.on('close', () => this.onClose());
    ws.on('error', () => {
      // 'close' always follows; nothing else to do here.
    });
  }

  private send(frame: RelayToPhone): void {
    if (this.ws.readyState === this.ws.OPEN) this.ws.send(JSON.stringify(frame));
  }

  private fail(code: RelayErrorCode, message: string): void {
    this.send({ t: 'error', code, message });
    const closeCode = code === 'unauthorized' ? 4401 : code === 'upstream' ? 1011 : 4400;
    this.ws.close(closeCode, code);
  }

  private onFrame(raw: RawData, isBinary: boolean): void {
    const frame = parseFrame(raw, isBinary);
    if (!frame) return this.fail('bad_frame', 'expected a JSON text frame');

    if (frame.t === 'echo') {
      if (this.state === 'new') {
        this.state = 'echo';
        this.timers.push(setTimeout(() => this.ws.close(1000, 'echo_done'), ECHO_MAX_MS));
      }
      if (this.state !== 'echo') return this.fail('bad_frame', 'echo is only allowed before auth');
      this.send({ t: 'echo', n: frame.n, c: frame.c, s: Date.now(), region: REGION });
      return;
    }

    if (frame.t === 'auth') {
      if (this.state !== 'new') return this.fail('bad_frame', 'auth sent twice');
      this.state = 'authenticating';
      void this.authenticate(frame.deviceId, frame.token);
      return;
    }

    // frame.t === 'msg'
    if (this.state !== 'ready') return this.fail('bad_frame', 'msg before ready');
    this.stats.fromPhone += 1;
    this.stats.bytesFromPhone += frame.d.length;
    void this.forwardToMac(frame.d);
  }

  private async authenticate(deviceId: string, token: string): Promise<void> {
    let record: DeviceRecord | undefined;
    try {
      const raw = await redis().command<string | null>('GET', deviceKey(deviceId));
      record = raw ? (JSON.parse(raw) as DeviceRecord) : undefined;
    } catch (err) {
      console.error('device lookup failed', err);
      return this.fail('upstream', 'device lookup failed');
    }
    if (this.state !== 'authenticating') return; // closed meanwhile
    if (!record || !tokenMatches(token, record.tokenHash)) {
      return this.fail('unauthorized', 'unknown device or bad token');
    }
    this.deviceId = deviceId;
    this.machineId = record.machineId;

    this.subscription = keepSubscribed(redis(), phoneChannel(deviceId), {
      onMessage: (message) => {
        // Published by the Mac as a complete RelayToPhone frame; forward verbatim.
        if (this.ws.readyState !== this.ws.OPEN) return;
        this.stats.toPhone += 1;
        this.stats.bytesToPhone += Buffer.byteLength(message);
        this.ws.send(message);
      },
      onEvent: (event) => {
        if (event.type === 'ready' && this.state === 'authenticating') {
          void this.becomeReady();
        } else if (event.type === 'ended' && event.error) {
          console.warn('phone channel stream ended', { connId: this.connId, error: event.error });
        }
      },
    });
  }

  private async becomeReady(): Promise<void> {
    this.state = 'ready';
    this.send({
      t: 'ready',
      connId: this.connId,
      region: REGION,
      reconnectInMs: MAX_DURATION_MS - RECONNECT_LEAD_MS,
    });
    const receivers = await this.publishToMac({ k: 'open', from: this.deviceId, connId: this.connId, ts: Date.now() });
    this.send({ t: 'mac', online: receivers > 0 });
  }

  private async forwardToMac(d: string): Promise<void> {
    const receivers = await this.publishToMac({ k: 'msg', from: this.deviceId, connId: this.connId, ts: Date.now(), d });
    if (receivers === 0) this.send({ t: 'mac', online: false });
  }

  /**
   * Publishes in arrival order: each PUBLISH is its own HTTPS request, so
   * concurrent calls could reach Upstash out of order.
   * Resolves to the receiver count, or -1 if Upstash failed (the phone is told).
   */
  private publishToMac(message: RelayToMac): Promise<number> {
    const result = this.publishQueue.then(async () => {
      try {
        return await redis().publish(macChannel(this.machineId), JSON.stringify(message));
      } catch (err) {
        console.error('publish to mac failed', err);
        if (message.k !== 'close') this.send({ t: 'error', code: 'upstream', message: 'publish failed' });
        return -1;
      }
    });
    this.publishQueue = result;
    return result;
  }

  private onClose(): void {
    const wasReady = this.state === 'ready';
    this.state = 'closed';
    for (const timer of this.timers) clearTimeout(timer);
    this.subscription?.stop();
    if (wasReady) {
      void this.publishToMac({ k: 'close', from: this.deviceId, connId: this.connId, ts: Date.now() }).finally(() => this.logUsage());
    }
  }

  /**
   * One line per phone connection. Upstash commands are the whole instance's while this
   * connection was open (one connection per instance in practice: one phone). Vercel only
   * flushes logs written after the socket closed with the instance's next request, so some
   * of these lines are lost; the daemon's `upstash_usage` lines are the reliable count.
   */
  private logUsage(): void {
    const upstash = usageSince(this.usageAtOpen);
    console.log(
      JSON.stringify({
        event: 'conn_closed',
        connId: this.connId,
        seconds: Math.round((Date.now() - this.openedAt) / 1000),
        ...this.stats,
        upstashCommands: commandCount(upstash),
        upstashByCommand: upstash.commands,
        upstashSseMessages: upstash.sseMessages,
      }),
    );
  }
}
