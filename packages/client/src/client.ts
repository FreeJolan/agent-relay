/**
 * Phone-side connection to one Mac through the relay.
 *
 * - Authenticates with the device token, then speaks the encrypted app protocol.
 * - `hello` on every fresh connection (the Mac answers with a full snapshot),
 *   `heartbeat` every 30 s (the Mac acks; a missed ack means the path to the Mac
 *   is broken, so the client falls back to sending `hello` until it answers).
 * - Make-before-break: when the relay's `reconnectInMs` comes due, open the
 *   replacement, switch to it once ready, then close the old one.
 * - Unexpected drops reconnect with exponential backoff (1 s .. 30 s).
 * - `stop()` when the app goes to the background; `start()` when it returns.
 */
import { isSealed, SecureChannel } from '@agent-relay/crypto';
import {
  PHONE_HEARTBEAT_MS,
  type MacMessage,
  type PhoneFeature,
  type PhoneRequest,
  type PhoneToRelay,
  type PlainMacMessage,
  type RelayToPhone,
  type UiLocale,
} from '@agent-relay/protocol';
import type { PairedMachine } from './pair';

export type ConnectionStatus =
  /** Not running (app in background, or never started). */
  | 'stopped'
  /** Opening the relay connection. */
  | 'connecting'
  /** Relay connected, but the Mac does not answer (daemon stopped, Mac asleep or offline). */
  | 'waiting_mac'
  /** The Mac answered recently. */
  | 'online'
  /** The Mac or relay no longer knows this phone: pair again. */
  | 'not_paired';

export interface ConnectionInfo {
  status: ConnectionStatus;
  /** Epoch ms of the last message from the Mac. */
  lastMacMessageAt?: number;
  relayRegion?: string;
  /** Round trip of the last heartbeat, phone -> Mac -> phone. */
  rttMs?: number;
  detail?: string;
}

export interface RelayClientOptions {
  machine: PairedMachine;
  app: string;
  version: string;
  onMessage: (message: MacMessage) => void;
  onStatus?: (info: ConnectionInfo) => void;
  heartbeatMs?: number;
  /** While the Mac has not answered, `hello` is retried this often. */
  helloRetryMs?: number;
  /** Language for text the Mac sends (health checks, errors). Change it with setLocale(). */
  locale?: UiLocale;
  /** What the app holds of a session's history (`describeHistory`), sent when it watches it again. */
  describeHeld?: (sessionId: string) => string | undefined;
  /** Optional protocol parts this app understands (sent in `hello`). */
  features?: PhoneFeature[];
}

interface Conn {
  ws: WebSocket;
  id: number;
  ready: boolean;
  swapTimer?: ReturnType<typeof setTimeout>;
}

const MIN_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 30_000;

export class RelayClient {
  private readonly channel: SecureChannel;
  private active: Conn | undefined;
  private running = false;
  private nextId = 1;
  private backoff = MIN_BACKOFF_MS;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private heartbeatTimer: ReturnType<typeof setTimeout> | undefined;
  private welcomed = false;
  private heartbeatSentAt: number | undefined;
  private watching: string | null = null;
  private info: ConnectionInfo = { status: 'stopped' };

  constructor(private readonly options: RelayClientOptions) {
    const { machine } = options;
    this.channel = new SecureChannel({
      role: 'phone',
      secretKey: machine.deviceSecretKey,
      peerPublicKey: machine.macPub,
      machineId: machine.machineId,
      deviceId: machine.deviceId,
    });
  }

  get connection(): ConnectionInfo {
    return this.info;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.backoff = MIN_BACKOFF_MS;
    this.connect();
  }

  stop(): void {
    this.running = false;
    clearTimeout(this.reconnectTimer);
    clearTimeout(this.heartbeatTimer);
    const conn = this.active;
    this.active = undefined;
    if (conn) this.closeConn(conn, 'stopped');
    this.welcomed = false;
    this.setStatus({ status: 'stopped' });
  }

  /** Sends an encrypted request. Returns false when there is no usable connection. */
  request(request: PhoneRequest): boolean {
    const conn = this.active;
    if (!conn?.ready || conn.ws.readyState !== WebSocket.OPEN) return false;
    this.sendFrame(conn, { t: 'msg', d: this.channel.seal(JSON.stringify(request)) });
    return true;
  }

  /**
   * Which session's history the Mac should push (null = none). Idempotent, and
   * re-sent automatically after every reconnect (on `welcome`).
   */
  /** `have`: what the phone already holds of the session (`describeHistory`), so less is sent. */
  watch(sessionId: string | null, have?: string): void {
    if (sessionId === this.watching) return;
    this.watching = sessionId;
    this.request({ type: 'watch_session', sessionId, ...(sessionId && have ? { have } : {}) });
  }

  // -------------------------------------------------------------------------

  private setStatus(patch: Partial<ConnectionInfo> & { status: ConnectionStatus }): void {
    const { detail: _drop, ...rest } = this.info;
    this.info = { ...rest, ...patch };
    this.options.onStatus?.(this.info);
  }

  private sendFrame(conn: Conn, frame: PhoneToRelay): void {
    if (conn.ws.readyState === WebSocket.OPEN) conn.ws.send(JSON.stringify(frame));
  }

  private closeConn(conn: Conn, reason: string): void {
    clearTimeout(conn.swapTimer);
    conn.ws.onclose = null;
    conn.ws.onmessage = null;
    conn.ws.onerror = null;
    try {
      conn.ws.close(1000, reason);
    } catch {
      // already closed
    }
  }

  private connect(): void {
    if (!this.running) return;
    this.setStatus({ status: 'connecting' });
    this.open(
      (conn) => {
        this.active = conn;
        this.backoff = MIN_BACKOFF_MS;
        this.welcomed = false;
        this.sendHello();
      },
      (error) => this.scheduleReconnect(error),
    );
  }

  private scheduleReconnect(detail?: string): void {
    if (!this.running) return;
    clearTimeout(this.reconnectTimer);
    clearTimeout(this.heartbeatTimer);
    this.setStatus({ status: 'connecting', ...(detail ? { detail } : {}) });
    this.reconnectTimer = setTimeout(() => this.connect(), this.backoff);
    this.backoff = Math.min(this.backoff * 2, MAX_BACKOFF_MS);
  }

  /** Opens one relay connection and authenticates; calls `onReady` once usable. */
  private open(onReady: (conn: Conn) => void, onFail: (error: string) => void): void {
    const { machine } = this.options;
    const conn: Conn = { ws: new WebSocket(machine.url), id: this.nextId++, ready: false };
    let failed = false;
    const fail = (error: string) => {
      if (failed) return;
      failed = true;
      clearTimeout(readyTimeout);
      if (conn === this.active) this.active = undefined;
      this.closeConn(conn, 'failed');
      onFail(error);
    };
    const readyTimeout = setTimeout(() => fail('relay did not get ready in 15 s'), 15_000);

    conn.ws.onopen = () => this.sendFrame(conn, { t: 'auth', deviceId: machine.deviceId, token: machine.token });
    conn.ws.onerror = () => fail('network error');
    conn.ws.onclose = (ev) => {
      if (!conn.ready) {
        fail(ev.code === 4401 ? 'unauthorized' : `closed (${ev.code})`);
        return;
      }
      clearTimeout(conn.swapTimer);
      if (conn === this.active) {
        this.active = undefined;
        this.welcomed = false;
        this.scheduleReconnect(`connection lost (${ev.code})`);
      }
    };
    conn.ws.onmessage = (ev) => {
      let frame: RelayToPhone;
      try {
        frame = JSON.parse(String(ev.data)) as RelayToPhone;
      } catch {
        return;
      }
      if (frame.t === 'ready') {
        conn.ready = true;
        clearTimeout(readyTimeout);
        this.info = { ...this.info, relayRegion: frame.region };
        conn.swapTimer = setTimeout(() => this.swap(conn), frame.reconnectInMs);
        onReady(conn);
        return;
      }
      if (frame.t === 'error' && frame.code === 'unauthorized') {
        this.running = false;
        fail('unauthorized');
        this.setStatus({ status: 'not_paired', detail: 'The relay no longer accepts this phone. Pair again.' });
        return;
      }
      if (conn !== this.active) return; // old connection during a swap: ignore duplicates
      if (frame.t === 'mac' && !frame.online) {
        this.welcomed = false;
        this.setStatus({ status: 'waiting_mac', detail: 'The Mac is not answering.' });
        this.scheduleHeartbeat(this.options.helloRetryMs ?? 10_000);
      } else if (frame.t === 'msg') {
        this.onMacFrame(frame.d);
      }
    };
  }

  /** Make-before-break replacement of `old`. */
  private swap(old: Conn): void {
    if (!this.running || this.active !== old) return;
    this.open(
      (fresh) => {
        if (this.active !== old) {
          this.closeConn(fresh, 'superseded');
          return;
        }
        this.active = fresh;
        this.closeConn(old, 'replaced');
        // The Mac keys state by device, not connection: no new hello needed.
      },
      () => {
        // Keep the old connection; the relay closes it at max duration and we reconnect then.
      },
    );
  }

  private onMacFrame(d: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(d);
    } catch {
      return;
    }
    if (!isSealed(parsed)) {
      const plain = parsed as PlainMacMessage;
      if (plain.type === 'not_paired') {
        this.stop();
        this.setStatus({ status: 'not_paired', detail: plain.message });
      }
      return;
    }
    let message: MacMessage;
    try {
      message = JSON.parse(this.channel.open(parsed)) as MacMessage;
    } catch {
      return; // tampered, stale or replayed: drop
    }
    const now = Date.now();
    if (message.type === 'welcome') {
      this.welcomed = true;
      this.heartbeatSentAt = undefined;
      if (this.watching) {
        const have = this.options.describeHeld?.(this.watching);
        this.request({ type: 'watch_session', sessionId: this.watching, ...(have ? { have } : {}) });
      }
      this.scheduleHeartbeat(this.options.heartbeatMs ?? PHONE_HEARTBEAT_MS);
    }
    const rtt = message.type === 'heartbeat_ack' && this.heartbeatSentAt ? now - this.heartbeatSentAt : undefined;
    if (message.type === 'heartbeat_ack') this.heartbeatSentAt = undefined;
    this.setStatus({ status: 'online', lastMacMessageAt: now, ...(rtt !== undefined ? { rttMs: rtt } : {}) });
    this.options.onMessage(message);
  }

  /** Switches the language of the Mac's messages; an online client says hello again with it. */
  setLocale(locale: UiLocale): void {
    if (this.options.locale === locale) return;
    this.options.locale = locale;
    if (this.info.status === 'online') this.sendHello();
  }

  private sendHello(): void {
    this.request({
      type: 'hello',
      app: this.options.app,
      version: this.options.version,
      ...(this.options.locale ? { locale: this.options.locale } : {}),
      ...(this.options.features?.length ? { features: this.options.features } : {}),
    });
    // If the Mac does not answer, retry hello at the shorter interval.
    this.scheduleHeartbeat(this.options.helloRetryMs ?? 10_000);
  }

  private scheduleHeartbeat(ms: number): void {
    clearTimeout(this.heartbeatTimer);
    this.heartbeatTimer = setTimeout(() => this.heartbeat(), ms);
  }

  private heartbeat(): void {
    if (!this.running || !this.active?.ready) return;
    const interval = this.options.heartbeatMs ?? PHONE_HEARTBEAT_MS;
    if (!this.welcomed) {
      this.setStatus({ status: 'waiting_mac', detail: 'The Mac is not answering.' });
      this.sendHello();
      return;
    }
    if (this.heartbeatSentAt !== undefined) {
      // The previous heartbeat got no ack within a whole interval.
      this.welcomed = false;
      this.heartbeatSentAt = undefined;
      this.setStatus({ status: 'waiting_mac', detail: 'The Mac stopped answering.' });
      this.sendHello();
      return;
    }
    this.heartbeatSentAt = Date.now();
    this.request({ type: 'heartbeat' });
    this.scheduleHeartbeat(interval);
  }
}
