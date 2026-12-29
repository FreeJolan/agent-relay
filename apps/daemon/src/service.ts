/**
 * The long-running daemon.
 *
 * - Always: one SSE subscription to `to:mac:<machineId>` (with a self-publish
 *   heartbeat so a silently dead stream is noticed), plus `caffeinate -i`.
 * - Only while a phone is online: poll the session list every few seconds,
 *   push diffs, and push the history of the session the phone has open.
 *   With no phone online the daemon reads nothing and publishes nothing.
 * - Everything except the pairing handshake is end-to-end encrypted with the
 *   key pinned for that device at pairing time (see @agent-relay/crypto).
 * - M2: phones send messages to agents and answer the questions / approvals
 *   that hook bridges hold open (hooks-server.ts, pending.ts).
 */
import { readFileSync } from 'node:fs';
import { DecryptError, isSealed, SecureChannel, verifyPairingProof, fromB64u } from '@agent-relay/crypto';
import {
  macChannel,
  MAX_IMAGES_PER_MESSAGE,
  parseHave,
  seqDigests,
  syncPlan,
  MAX_MESSAGE_CHARS,
  PHONE_TIMEOUT_MS,
  phoneChannel,
  type MacMessage,
  type PairRequest,
  type PhoneFeature,
  type PhoneRequest,
  type PlainMacMessage,
  type RelayToMac,
  type RelayToPhone,
  type Session,
  type SessionChanges,
  type SessionEvent,
  type SessionOptions,
  type SourceError,
} from '@agent-relay/protocol';
import { commandCount, keepSubscribed, Upstash, upstashUsage, usageSince, type KeptSubscription, type UpstashUsage } from '@agent-relay/transport';
import { antigravityHub, antigravityModelId, antigravityModels, splitAntigravityModel, stopAntigravity } from './antigravity-hub';
import { audit, sendToAntigravity, sendToOrca, type SendResult } from './actions';
import type { AntigravityAdapter } from './adapters/antigravity';
import type { CodexAdapter } from './adapters/codex';
import type { OrcaAdapter } from './adapters/orca';
import { antigravityArtifacts, gitChanges, gitFileDiff, readArtifact, type ChangesResult } from './changes';
import { createAntigravitySession, createOrcaSession, listTargets, type CreateResult } from './launch';
import type { DaemonConfig } from './config';
import {
  confirmDeviceRecord,
  DeviceStore,
  dropPendingPairing,
  loadOrCreateIdentity,
  sweepPendingPairings,
  takePendingPairing,
} from './devices';
import { problems, renderReport, runDoctor, type HealthReportSpec } from './doctor';
import { isLocale } from '@agent-relay/i18n';
import { errorText, LocalizedError, m, render, type Locale, type Text } from './i18n';
import { HooksServer } from './hooks-server';
import { IMAGE_FILE, ImageCache, resolveLinkedImage, toPhoneImage } from './images';
import { imagePathRef, readVisual, withVisualsAsMarkdown } from './orca-visuals';
import { OrcaRuntime, OrcaRuntimeError, type OrcaSessionOptions } from './orca-runtime';
import { ReadState, ReadStateError } from './read-state';
import { UploadStore, type Upload } from './uploads';
import { PendingStore } from './pending';
import { holdAwake } from './power';
import { SessionRegistry } from './sessions';
import { diffSessions, eventsFor, firstChangedSeq, historyHash, seqHashes } from './snapshot';
import { DAEMON_VERSION } from './version';

export { DAEMON_VERSION };
/** A held Claude question whose Orca session moved on for this long was answered on the desktop. */
const ANSWERED_ELSEWHERE_MS = 30_000;
const POLL_INTERVAL_MS = 3_000;
const WATCH_HISTORY_LIMIT = 50;
/** On hello, a list read this recently is sent immediately and refreshed afterwards. */
const SNAPSHOT_REUSE_MS = 5 * 60_000;
/** With no phone online, check the sources' change tokens this often. */
const IDLE_REFRESH_MS = 4 * 60_000;
/** At most one history read per watching phone in this window. */
const WATCH_MIN_INTERVAL_MS = 4_000;
/** Re-read a running session at least this often even without a change signal. */
const WATCH_FALLBACK_MS = 30_000;
/**
 * After the phone sends a message or stops a turn, the session changes within seconds: for this long
 * its history is checked every HURRY_TICK_MS (a stat of the transcript) and pushed as soon as it
 * changes, at most HURRY_PUSHES times, and the session list is re-read at HURRY_LIST_AFTER_MS.
 */
const HURRY_MS = 20_000;
const HURRY_TICK_MS = 600;
const HURRY_PUSHES = 3;
const HURRY_LIST_AFTER_MS = [400, 1_500, 4_000];
/** How long a send that timed out is remembered (a retry meanwhile gets the same answer). */
const UNCERTAIN_SEND_MS = 60_000;
const MAX_READ_LIMIT = 100;
/** Idle self-heartbeat on the Mac channel: ~720 Upstash commands a day. */
const CHANNEL_HEARTBEAT_MS = 120_000;
/**
 * While a phone is online it heartbeats through this channel every 30 s, so 45 s of silence means
 * the subscription went deaf: probe sooner than when idle, so the phone is not left waiting.
 */
const CHANNEL_HEARTBEAT_ONLINE_MS = 45_000;
/** Re-run the self-check this often while a phone is online (it costs a few Orca CLI calls). */
const HEALTH_MAX_AGE_MS = 10 * 60_000;
/** A forced self-check (from the phone) reuses a result this fresh. */
const HEALTH_MIN_INTERVAL_MS = 10_000;
/** How often the Upstash usage of the last period is logged. */
const USAGE_LOG_MS = 60 * 60_000;

/** Compact Upstash usage for the log (Upstash bills per command). */
function usageFields(u: UpstashUsage): Record<string, unknown> {
  return {
    commands: commandCount(u),
    byCommand: u.commands,
    sseMessages: u.sseMessages,
    kbSent: Math.round(u.requestBytes / 1024),
    kbReceived: Math.round((u.responseBytes + u.sseBytes) / 1024),
  };
}

export type Logger = (event: string, fields?: Record<string, unknown>) => void;

export const jsonLogger: Logger = (event, fields = {}) => {
  console.log(JSON.stringify({ at: new Date().toISOString(), event, ...fields }));
};

interface PhoneState {
  /** Relay connections currently open for this device. */
  conns: Set<string>;
  /** Sent `hello` since its connections last dropped to zero. */
  helloed: boolean;
  lastSeen: number;
  watching: string | null;
  /**
   * What it was watching when its connection dropped or restarted: the app watches it again when
   * it is back, which is not opening it anew.
   */
  resumes?: string;
  watchedHash?: string;
  /** Per-seq hashes of the last history pushed to this phone, when it can take deltas (`history.from`). */
  watchedGroups?: Map<number, string>;
  /** Change signals seen at the last history read: list activity time + file token. */
  watchedSignal?: string;
  watchedReadAt?: number;
  /** What the phone said it holds of the watched session (`watch_session.have`), until the first push. */
  watchHave?: string;
  /** Publishes to one phone go out in order. */
  queue: Promise<unknown>;
  /** Language the phone asked for in `hello` (text the Mac sends is rendered in it). */
  locale: Locale;
  /** Optional protocol parts the phone said it understands in `hello`. */
  features: Set<PhoneFeature>;
  /** The history read and push in progress (one at a time per phone), and its session. */
  pushing?: Promise<void>;
  pushingFor?: string;
}

export class RelayService {
  private readonly redis: Upstash;
  private readonly phones = new Map<string, PhoneState>();
  private subscription: KeptSubscription | undefined;
  private releaseAwake: (() => void) | undefined;
  private pollTimer: NodeJS.Timeout | undefined;
  private idleTimer: NodeJS.Timeout | undefined;
  /** Sessions the phone just acted on: until when to keep checking them quickly, and pushes left. */
  private readonly hurried = new Map<string, { until: number; pushes: number }>();
  private hurryTimer: NodeJS.Timeout | undefined;
  /** Work done in the current polling period (logged when polling stops). */
  private pollStats = { startedAt: 0, listCallsAtStart: 0, historyReads: 0, upstash: upstashUsage() };
  private usageMark = upstashUsage();
  private usageTimer: NodeJS.Timeout | undefined;
  private polling = false;
  private rev = 0;
  private sessions = new Map<string, Session>();
  private errors: SourceError[] = [];
  /** When the session list was last read from the sources. */
  private lastRefreshAt = 0;
  /** Serializes session list refreshes (requests and the poll loop share them). */
  private refreshing: Promise<{ changed: boolean }> | undefined;
  private readonly identity = loadOrCreateIdentity();
  readonly pending = new PendingStore();
  private readonly hooks: HooksServer;
  /** Session list as the sources report it, before pending interactions are overlaid. */
  private baseSessions: Session[] = [];
  /** send_message results by `${deviceId}:${clientMsgId}`, so retries never send twice. */
  private readonly sent = new Map<string, Promise<SendResult>>();
  private readonly creates = new Map<string, Promise<CreateResult>>();
  /** Per device, keyed by the pinned public key so a re-pair gets a fresh channel. */
  private readonly channels = new Map<string, { publicKey: string; channel: SecureChannel }>();
  private readonly startedAt = Date.now();
  /** Images recently sent to a phone, ready for the next request. */
  private readonly images = new ImageCache();
  /** Orca's own RPC: model / effort / plan options, images, a real stop. */
  private readonly orcaRuntime = new OrcaRuntime();
  private readonly readState = new ReadState(this.orcaRuntime);
  private readStateRun: Promise<void> | undefined;
  private readonly codex?: CodexAdapter['desktop'];
  /** Images phones uploaded for their next message. */
  private readonly uploads = new UploadStore();
  /** The model the phone picked per Antigravity conversation (used for its next messages). */
  private readonly antigravityChoice = new Map<string, { model: string; effort?: string }>();
  /** Last self-check (doctor.ts); sent on hello and whenever its problems change. */
  private health: HealthReportSpec | undefined;
  private healthRun: Promise<HealthReportSpec> | undefined;
  /** Whether the local endpoint for the hook bridges came up (undefined: still starting). */
  private hooksListening: boolean | undefined;

  constructor(
    private readonly config: DaemonConfig,
    private readonly registry = new SessionRegistry(),
    private readonly log: Logger = jsonLogger,
    private readonly devices = new DeviceStore(),
  ) {
    this.redis = new Upstash(config.upstash);
    this.codex = registry.adapter<CodexAdapter>('codex')?.desktop;
    this.codex?.attach(this.pending);
    this.readState.codex = this.codex;
    this.hooks = new HooksServer(this.pending, this.log, config.antigravityHold ?? 'away');
    // A question appearing or being answered changes what the phone shows.
    this.pending.onChange(() => this.publishSessions(this.baseSessions, this.errors));
  }

  /** The device's secure channel, or undefined if it is not (or no longer) paired. */
  private channel(deviceId: string): SecureChannel | undefined {
    const device = this.devices.get(deviceId);
    if (!device) {
      this.channels.delete(deviceId);
      return undefined;
    }
    const cached = this.channels.get(deviceId);
    if (cached?.publicKey === device.publicKey) return cached.channel;
    const channel = new SecureChannel({
      role: 'mac',
      secretKey: this.identity.secretKey,
      peerPublicKey: device.publicKey,
      machineId: this.config.machineId,
      deviceId,
    });
    this.channels.set(deviceId, { publicKey: device.publicKey, channel });
    return channel;
  }

  start(): void {
    this.uploads.sweep();
    sweepPendingPairings();
    this.log('daemon_start', {
      version: DAEMON_VERSION,
      machineId: this.config.machineId,
      keepAwake: this.config.keepAwake,
      pairedDevices: this.devices.all().length,
    });
    if (this.config.keepAwake) this.releaseAwake = holdAwake(this.log);
    void this.hooks
      .start()
      .then(() => {
        this.hooksListening = true;
      })
      .catch((err: unknown) => {
        this.hooksListening = false;
        this.log('hooks_failed', { error: String(err) });
      });
    this.subscription = keepSubscribed(this.redis, macChannel(this.config.machineId), {
      heartbeat: {
        intervalMs: () => (this.pollTimer ? CHANNEL_HEARTBEAT_ONLINE_MS : CHANNEL_HEARTBEAT_MS),
        timeoutMs: 15_000,
        message: JSON.stringify({ k: 'hb', machineId: this.config.machineId, pid: process.pid }),
      },
      onEvent: (event) => {
        if (event.type !== 'heartbeat_ok') this.log(`channel_${event.type}`, { ...event, type: undefined });
      },
      onMessage: (raw) => this.onChannelMessage(raw),
    });
    // Keep a recent snapshot for the hello fast path while no phone is online:
    // stat-only unless a source's files changed (then one list call for that source).
    this.idleTimer = setInterval(() => {
      if (!this.pollTimer) void this.refreshSessions(false, Number.POSITIVE_INFINITY).catch(() => {});
    }, IDLE_REFRESH_MS);
    this.idleTimer.unref();
    this.usageTimer = setInterval(() => {
      this.log('upstash_usage', { minutes: USAGE_LOG_MS / 60_000, ...usageFields(usageSince(this.usageMark)) });
      this.usageMark = upstashUsage();
    }, USAGE_LOG_MS);
    this.usageTimer.unref();
    setTimeout(() => void this.refreshSessions().catch(() => {}), 5_000).unref();
    // After the first list, so the Orca CLI is not hit twice at once while the Mac is starting up.
    setTimeout(() => void this.checkHealth(true).catch(() => {}), 20_000).unref();
  }

  stop(): void {
    this.codex?.rpc.close();
    this.readState.flush();
    this.subscription?.stop();
    this.releaseAwake?.();
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.idleTimer) clearInterval(this.idleTimer);
    if (this.usageTimer) clearInterval(this.usageTimer);
    if (this.hurryTimer) clearInterval(this.hurryTimer);
    this.hooks.stop();
    this.log('daemon_stop');
  }

  // -------------------------------------------------------------------------
  // Inbound
  // -------------------------------------------------------------------------

  private phone(deviceId: string): PhoneState {
    let state = this.phones.get(deviceId);
    if (!state) {
      state = { conns: new Set(), helloed: false, lastSeen: 0, watching: null, queue: Promise.resolve(), locale: 'en', features: new Set() };
      this.phones.set(deviceId, state);
    }
    return state;
  }

  private onChannelMessage(raw: string): void {
    let message: RelayToMac;
    try {
      message = JSON.parse(raw) as RelayToMac;
    } catch {
      this.log('bad_channel_message', { size: raw.length });
      return;
    }
    if (typeof message.from !== 'string') return; // e.g. our own heartbeat echo is filtered earlier
    const phone = this.phone(message.from);
    switch (message.k) {
      case 'open':
        phone.conns.add(message.connId);
        this.log('phone_connected', { deviceId: message.from, conns: phone.conns.size });
        break;
      case 'close': {
        const wasOnline = this.isOnline(phone);
        phone.conns.delete(message.connId);
        if (phone.conns.size === 0) this.markOffline(message.from, 'disconnected', wasOnline);
        break;
      }
      case 'msg': {
        phone.conns.add(message.connId); // in case `open` was missed
        const request = this.decode(message.from, message.d);
        if (!request) return;
        phone.lastSeen = Date.now();
        void this.handle(message.from, phone, request).catch((err: unknown) => {
          this.log('request_failed', { deviceId: message.from, type: request.type, error: errorText('en', err) });
          this.send(message.from, { type: 'error', ...('reqId' in request ? { reqId: request.reqId } : {}), message: errorText(phone.locale, err) });
        });
        break;
      }
    }
  }

  /**
   * Decrypts a phone request. Handles the plaintext pairing handshake itself
   * and answers `not_paired` for unknown devices; returns undefined then.
   */
  private decode(deviceId: string, d: string): PhoneRequest | undefined {
    let parsed: unknown;
    try {
      parsed = JSON.parse(d);
    } catch {
      this.log('bad_request', { deviceId });
      return undefined;
    }
    if ((parsed as Partial<PairRequest>).type === 'pair') {
      void this.pair(deviceId, parsed as PairRequest);
      return undefined;
    }
    const channel = this.channel(deviceId);
    if (!channel || !isSealed(parsed)) {
      this.log('rejected_unpaired', { deviceId, sealed: isSealed(parsed) });
      this.sendPlain(deviceId, { type: 'not_paired', message: 'This phone is not paired with this Mac. Scan a new pairing code.' });
      return undefined;
    }
    try {
      return JSON.parse(channel.open(parsed)) as PhoneRequest;
    } catch (err) {
      const reason = err instanceof DecryptError ? err.reason : 'bad_format';
      this.log('decrypt_failed', { deviceId, reason });
      if (reason === 'auth_failed') {
        this.sendPlain(deviceId, { type: 'not_paired', message: 'Encryption keys do not match. Pair this phone again.' });
      } else if (reason === 'stale') {
        this.send(deviceId, { type: 'error', message: render(this.phone(deviceId).locale, m('error.clockSkew')) });
      }
      return undefined;
    }
  }

  private async pair(deviceId: string, request: PairRequest): Promise<void> {
    const locale: Locale = isLocale(request.locale) ? request.locale : 'en';
    const fail = (code: string, text: Text) => {
      this.log('pairing_failed', { deviceId, code, error: render('en', text) });
      this.sendPlain(deviceId, { type: 'pair_result', ok: false, code, error: render(locale, text) });
    };
    // `deviceId` is the relay-authenticated sender; the request must agree with it.
    if (request.deviceId !== deviceId) return fail('device_mismatch', m('pair.deviceMismatch'));
    if (this.devices.get(deviceId)) return fail('already_used', m('pair.alreadyUsed'));
    const pending = takePendingPairing(deviceId);
    if (!pending) return fail('expired', m('pair.expired'));
    let keyLength = 0;
    try {
      keyLength = fromB64u(request.devicePub).length;
    } catch {
      // keyLength stays 0
    }
    if (keyLength !== 32) return fail('bad_key', m('pair.badKey'));
    if (!verifyPairingProof(pending.secret, this.config.machineId, deviceId, request.devicePub, request.proof)) {
      return fail('bad_proof', m('pair.badProof'));
    }
    const name = (request.name || pending.name).slice(0, 64);
    try {
      await confirmDeviceRecord(this.redis, deviceId, name);
    } catch (err) {
      return fail('relay_record', errorText(locale, err));
    }
    this.devices.add({ deviceId, publicKey: request.devicePub, name, pairedAt: Date.now() });
    dropPendingPairing(deviceId);
    this.log('device_paired', { deviceId, name });
    this.sendPlain(deviceId, { type: 'pair_result', ok: true, machineName: this.config.machineName });
    // The last self-check may still say no phone is paired; the new phone should not see that.
    void this.checkHealth(true).catch(() => {});
  }

  private async handle(deviceId: string, phone: PhoneState, request: PhoneRequest): Promise<void> {
    switch (request.type) {
      case 'hello': {
        const wasOnline = this.isOnline(phone);
        phone.helloed = true;
        // A hello starts the app's session over (a restarted app can connect before the old
        // connection is closed). It re-sends its watch after `welcome`; that one must not be
        // dropped as a repeat, or the fresh app never receives the history it is waiting for.
        if (phone.watching) phone.resumes = phone.watching;
        phone.watching = null;
        phone.watchedHash = undefined;
        phone.watchedGroups = undefined;
        phone.watchedSignal = undefined;
        phone.locale = isLocale(request.locale) ? request.locale : 'en';
        phone.features = new Set(Array.isArray(request.features) ? request.features.filter((f): f is PhoneFeature => f === 'rich-history' || f === 'visuals') : []);
        if (!wasOnline) this.log('phone_online', { deviceId, app: request.app, version: request.version, locale: phone.locale });
        this.send(deviceId, {
          type: 'welcome',
          machineId: this.config.machineId,
          machineName: this.config.machineName,
          daemonVersion: DAEMON_VERSION,
          serverTime: Date.now(),
        });
        if (Date.now() - this.lastRefreshAt < SNAPSHOT_REUSE_MS) {
          // Fast path: show the recent list at once; the refresh below sends a patch if anything moved.
          // Orca's unread state is a quick local call: include it, so the dots don't pop in later.
          if (await this.readState.refreshOrca(800)) this.publishSessions(this.baseSessions, this.errors);
          this.sendSnapshot(deviceId);
          await this.refreshSessions();
        } else {
          await this.refreshSessions();
          this.sendSnapshot(deviceId);
        }
        if (this.health) this.send(deviceId, { type: 'health', ...renderReport(phone.locale, this.health) });
        this.ensurePolling();
        void this.checkHealth().catch(() => {});
        break;
      }
      case 'heartbeat':
        if (phone.helloed) this.send(deviceId, { type: 'heartbeat_ack', serverTime: Date.now() });
        break;
      case 'list_sessions':
        await this.refreshSessions(true);
        this.sendSnapshot(deviceId, request.reqId);
        break;
      case 'read_session': {
        const limit = Math.min(Math.max(request.limit ?? WATCH_HISTORY_LIMIT, 1), MAX_READ_LIMIT);
        const before = typeof request.before === 'number' && request.before >= 0 ? request.before : undefined;
        const page = await this.registry.read(request.sessionId, limit, before, phone.locale);
        this.send(deviceId, {
          type: 'history',
          reqId: request.reqId,
          sessionId: request.sessionId,
          events: this.shownEvents(phone, request.sessionId, page.events),
          hasMore: page.hasMore,
          ...(before !== undefined ? { before } : {}),
          ...(page.stable ? { stable: true as const } : {}),
        });
        break;
      }
      case 'watch_session': {
        // Repeats are no-ops: only a change of session (or a fresh connection,
        // which clears `watching`) forces a history read.
        if (request.sessionId === phone.watching) break;
        const left = phone.watching;
        const resumed = request.sessionId !== null && request.sessionId === phone.resumes;
        phone.resumes = undefined;
        phone.watching = request.sessionId;
        // Before anything is pushed: the conversation it left shows read at once (see readLeft).
        if (left) void this.readLeft(left, 'now').catch(() => {});
        phone.watchedHash = undefined;
        phone.watchedGroups = undefined;
        phone.watchedSignal = undefined;
        phone.watchHave = typeof request.have === 'string' ? request.have.slice(0, 4_000) : undefined;
        if (request.sessionId) {
          await this.pushWatched(deviceId, phone, true);
          // Opened: no longer unread on any phone (and in Orca once readWatched has told it).
          if (this.sessions.get(request.sessionId)?.unread) this.publishSessions(this.baseSessions, this.errors);
          // Back on it after a reconnect (the app came to the foreground): not opened anew, as a
          // desktop window regaining focus isn't.
          void (resumed ? Promise.resolve() : this.readOpened(request.sessionId))
            .catch(() => {})
            .then(() => this.readWatched())
            .catch(() => {});
        }
        break;
      }
      case 'send_message':
        await this.handleSend(deviceId, request);
        break;
      case 'list_targets': {
        const [targets, codex] = await Promise.all([listTargets(Boolean(request.refresh)), this.codex?.targets().catch(() => undefined)]);
        this.send(deviceId, { type: 'targets', reqId: request.reqId, targets: { ...targets, codex } });
        break;
      }
      case 'create_session':
        await this.handleCreate(deviceId, request);
        break;
      case 'stop_session':
        await this.handleStop(deviceId, request);
        break;
      case 'session_changes':
        this.send(deviceId, { type: 'changes', reqId: request.reqId, sessionId: request.sessionId, changes: await this.changesFor(request.sessionId, phone.locale) });
        break;
      case 'read_change':
        await this.handleReadChange(deviceId, request);
        break;
      case 'read_image':
        await this.handleReadImage(deviceId, request);
        break;
      case 'read_visual':
        this.handleReadVisual(deviceId, request);
        break;
      case 'session_options':
        await this.handleOptions(deviceId, request.reqId, request.sessionId);
        break;
      case 'set_session_option':
        await this.handleSetOption(deviceId, request);
        break;
      case 'upload_image':
        this.handleUpload(deviceId, request);
        break;
      case 'compact_session':
      case 'rename_session':
        await this.handleSessionCommand(deviceId, request);
        break;
      case 'mark_read':
        await this.handleMarkRead(deviceId, request);
        break;
      case 'answer':
      case 'decide':
        this.handleResolution(deviceId, request);
        break;
      case 'health':
        this.send(deviceId, { type: 'health', reqId: request.reqId, ...renderReport(phone.locale, await this.checkHealth(Boolean(request.refresh))) });
        break;
      default:
        this.send(deviceId, { type: 'error', message: render(phone.locale, m('error.unknownRequest', { type: String((request as { type?: string }).type) })) });
    }
  }

  /** The language a phone asked for (English until it says hello). */
  private localeOf(deviceId: string): Locale {
    return this.phones.get(deviceId)?.locale ?? 'en';
  }

  private async handleSend(deviceId: string, request: Extract<PhoneRequest, { type: 'send_message' }>): Promise<void> {
    const reply = (result: SendResult) =>
      this.send(deviceId, {
        type: 'action_result',
        reqId: request.reqId,
        ok: result.ok,
        ...(result.error ? { error: render(this.localeOf(deviceId), result.error) } : {}),
        ...(result.delivery ? { detail: result.delivery } : {}),
      });
    const text = typeof request.text === 'string' ? request.text.trim() : '';
    const imageIds = Array.isArray(request.images) ? request.images.filter((i): i is string => typeof i === 'string') : [];
    if (!text && !imageIds.length) return reply({ ok: false, error: m('error.emptyMessage') });
    if (text.length > MAX_MESSAGE_CHARS) return reply({ ok: false, error: m('error.messageTooLong', { max: MAX_MESSAGE_CHARS }) });
    if (imageIds.length > MAX_IMAGES_PER_MESSAGE) return reply({ ok: false, error: m('error.tooManyImages') });
    const session = this.sessions.get(request.sessionId);
    if (!session?.canSend) return reply({ ok: false, error: m('error.cannotSend') });
    let images: Upload[];
    try {
      images = imageIds.map((id) => this.uploads.get(id));
    } catch (err) {
      return reply({ ok: false, error: err instanceof LocalizedError ? err.text : String(err) });
    }

    const key = `${deviceId}:${String(request.clientMsgId).slice(0, 80)}`;
    let result = this.sent.get(key);
    const repeated = Boolean(result);
    const startedAt = Date.now();
    if (!result) {
      const nativeId = session.id.slice(session.id.indexOf(':') + 1);
      let sending: Promise<SendResult>;
      if (session.source === 'orca') sending = this.sendOrca(nativeId, text, images, request.mode === 'now');
      else if (session.source === 'codex') {
        if (!this.codex) return reply({ ok: false, error: m('error.codexOffline') });
        sending = this.codex.send(nativeId, text, images, request.mode === 'now');
      } else sending = this.sendAntigravity(session.id, nativeId, text, images);
      result = sending;
      this.sent.set(key, sending);
      if (this.sent.size > 500) this.sent.delete(this.sent.keys().next().value!);
      // What went through is final; after a failure a retry tries again. After a timeout the agent
      // may have the message after all: a retry within a minute gets the same answer (the phone sees
      // the message in history meanwhile if it arrived).
      const forget = () => {
        if (this.sent.get(key) === sending) this.sent.delete(key);
      };
      void sending.then(
        (outcome) => {
          if (outcome.ok) return;
          if (outcome.uncertain) setTimeout(forget, UNCERTAIN_SEND_MS).unref();
          else forget();
        },
        forget,
      );
    }
    const outcome = await result;
    if (!repeated) {
      const error = outcome.error ? render('en', outcome.error) : undefined;
      audit({ deviceId, action: 'send_message', sessionId: session.id, mode: request.mode ?? 'queue', chars: text.length, images: images.length, preview: text.slice(0, 200), ok: outcome.ok, delivery: outcome.delivery, error });
      this.log('message_sent', { deviceId, sessionId: session.id, ok: outcome.ok, delivery: outcome.delivery, error, ms: Date.now() - startedAt });
      if (outcome.ok) this.hurry(session.id);
    }
    reply(outcome);
  }

  private async handleCreate(deviceId: string, request: Extract<PhoneRequest, { type: 'create_session' }>): Promise<void> {
    const prompt = typeof request.prompt === 'string' ? request.prompt.trim() : '';
    const reply = (result: CreateResult) =>
      this.send(deviceId, {
        type: 'action_result',
        reqId: request.reqId,
        ok: result.ok,
        ...(result.error ? { error: render(this.localeOf(deviceId), result.error) } : {}),
        ...(result.sessionId ? { detail: result.sessionId } : {}),
      });
    if (!prompt) return reply({ ok: false, error: m('error.emptyPrompt') });
    if (prompt.length > MAX_MESSAGE_CHARS) return reply({ ok: false, error: m('error.promptTooLong', { max: MAX_MESSAGE_CHARS }) });
    const key = `create:${deviceId}:${String(request.clientMsgId).slice(0, 80)}`;
    let pending = this.creates.get(key);
    const repeated = Boolean(pending);
    if (!pending) {
      const target = request.target;
      const model = optionalString(request.model);
      const effort = optionalString(request.effort);
      if (target?.source === 'orca') pending = createOrcaSession(String(target.workspaceId), String(target.agent), prompt, model, effort);
      else if (target?.source === 'antigravity') pending = createAntigravitySession(prompt, model, effort);
      else if (target?.source === 'codex' && this.codex) pending = this.codex.create(target.workspaceId, prompt, model, effort);
      else pending = Promise.resolve({ ok: false, error: m('error.unknownTarget') });
      this.creates.set(key, pending);
      if (this.creates.size > 100) this.creates.delete(this.creates.keys().next().value!);
    }
    const result = await pending;
    if (!repeated) {
      // Let the phone correct a rejected Codex workspace or model and retry with the same id.
      // If delivery was ambiguous, replay only the acknowledgement.
      if (request.target?.source === 'codex' && !result.ok && !result.uncertain && this.creates.get(key) === pending) this.creates.delete(key);
      const error = result.error ? render('en', result.error) : undefined;
      audit({ deviceId, action: 'create_session', target: request.target, chars: prompt.length, preview: prompt.slice(0, 200), ok: result.ok, sessionId: result.sessionId, error });
      this.log('session_created', { deviceId, ok: result.ok, sessionId: result.sessionId, error });
      if (result.ok) {
        // Make the new session show up on the phone right away.
        if (result.sessionId?.startsWith('codex:')) this.hurry(result.sessionId);
        else setTimeout(() => void this.refreshSessions(true).catch(() => {}), 1_500);
      }
    }
    reply(result);
  }

  private async handleStop(deviceId: string, request: Extract<PhoneRequest, { type: 'stop_session' }>): Promise<void> {
    const session = this.sessions.get(request.sessionId);
    const reply = (ok: boolean, error?: Text) =>
      this.send(deviceId, { type: 'action_result', reqId: request.reqId, ok, ...(error ? { error: render(this.localeOf(deviceId), error) } : {}) });
    if (!session) return reply(false, m('error.sessionNotFound'));
    let result: { ok: boolean; error?: Text };
    if (session.source === 'antigravity') {
      // A real cancel, the same RPC as the stop button in the app.
      result = await stopAntigravity(session.id.slice('antigravity:'.length));
    } else if (session.source === 'codex' && session.canSend && this.codex) {
      result = await this.codex.stop(session.id.slice('codex:'.length));
    } else if (session.source === 'orca' && session.canSend) {
      const nativeId = session.id.slice('orca:'.length);
      // Orca's own Stop (an interrupt) when its RPC is reachable; otherwise a "stop now" message.
      let answered = false;
      let interrupted = false;
      try {
        interrupted = await this.orcaRuntime.cancel(nativeId);
        answered = true;
      } catch (err) {
        this.log('orca_runtime_error', { op: 'cancel', error: err instanceof Error ? err.message : String(err) });
      }
      if (answered) {
        // Not running any more (the turn ended while the phone asked): nothing to stop, and no
        // "stop now" message that would start a turn of its own.
        const how = interrupted ? 'interrupt' : 'not_running';
        audit({ deviceId, action: 'stop_session', sessionId: session.id, ok: true, how });
        this.log('session_stop_requested', { deviceId, sessionId: session.id, ok: true, how });
        this.hurry(session.id);
        return this.send(deviceId, { type: 'action_result', reqId: request.reqId, ok: true, detail: interrupted ? 'interrupted' : 'idle' });
      }
      result = await this.registry.adapter<OrcaAdapter>('orca')!.stop(nativeId);
    } else {
      return reply(false, m('error.cannotStop'));
    }
    audit({ deviceId, action: 'stop_session', sessionId: session.id, ok: result.ok, ...(result.error ? { error: render('en', result.error) } : {}) });
    this.log('session_stop_requested', { deviceId, sessionId: session.id, ok: result.ok });
    if (result.ok) this.hurry(session.id);
    reply(result.ok, result.error);
  }

  /** The changes or artifacts of a session, with texts in `locale`. */
  private async changesFor(sessionId: string, locale: Locale): Promise<SessionChanges> {
    const result = await this.changesOf(sessionId);
    return result.kind === 'none' ? { kind: 'none', reason: render(locale, result.reason) } : result;
  }

  private async changesOf(sessionId: string): Promise<ChangesResult> {
    const colon = sessionId.indexOf(':');
    const source = sessionId.slice(0, colon);
    const nativeId = sessionId.slice(colon + 1);
    try {
      if (source === 'orca') {
        const path = this.registry.adapter<OrcaAdapter>('orca')?.workspacePath(nativeId);
        return path ? await gitChanges(path) : { kind: 'none' as const, reason: m('error.noWorkspace') };
      }
      if (source === 'antigravity' && /^[0-9a-f-]{36}$/i.test(nativeId)) {
        return antigravityArtifacts(this.registry.adapter<AntigravityAdapter>('antigravity')!.artifactsDir(nativeId));
      }
      if (source === 'codex') {
        const path = this.registry.adapter<CodexAdapter>('codex')?.workspacePath(nativeId);
        return path ? await gitChanges(path) : { kind: 'none' as const, reason: m('error.noWorkspace') };
      }
    } catch (err) {
      return { kind: 'none' as const, reason: err instanceof LocalizedError ? err.text : err instanceof Error ? err.message.slice(0, 200) : String(err) };
    }
    return { kind: 'none' as const, reason: m('error.unsupported') };
  }

  private async handleReadChange(deviceId: string, request: Extract<PhoneRequest, { type: 'read_change' }>): Promise<void> {
    const colon = request.sessionId.indexOf(':');
    const source = request.sessionId.slice(0, colon);
    const nativeId = request.sessionId.slice(colon + 1);
    const path = String(request.path ?? '');
    try {
      if (source === 'orca' || source === 'codex') {
        const root =
          source === 'orca'
            ? this.registry.adapter<OrcaAdapter>('orca')?.workspacePath(nativeId)
            : this.registry.adapter<CodexAdapter>('codex')?.workspacePath(nativeId);
        if (!root) throw new LocalizedError(m('error.noWorkspace'));
        // A changed image is more use as the picture than as "binary file".
        if (IMAGE_FILE.test(path)) {
          let file: string | undefined;
          try {
            file = resolveLinkedImage(path, [root]);
          } catch {
            // deleted, or outside the workspace: fall through to the diff
          }
          if (file) {
            const image = await toPhoneImage({ file }, 1080);
            this.send(deviceId, { type: 'change_text', reqId: request.reqId, sessionId: request.sessionId, path, format: 'image', text: image.dataUrl });
            return;
          }
        }
        const { text, truncated, binary } = await gitFileDiff(root, path);
        const shown = binary ? render(this.localeOf(deviceId), m('changes.binary')) : text;
        this.send(deviceId, { type: 'change_text', reqId: request.reqId, sessionId: request.sessionId, path, format: 'diff', text: shown, ...(truncated ? { truncated: true as const } : {}) });
        return;
      }
      if (source === 'antigravity' && /^[0-9a-f-]{36}$/i.test(nativeId)) {
        const dir = this.registry.adapter<AntigravityAdapter>('antigravity')!.artifactsDir(nativeId);
        const { text, truncated, image } = await readArtifact(dir, path);
        const format = image ? 'image' : /\.(md|markdown)$/i.test(path) ? 'markdown' : 'text';
        this.send(deviceId, { type: 'change_text', reqId: request.reqId, sessionId: request.sessionId, path, format, text, ...(truncated ? { truncated: true as const } : {}) });
        return;
      }
      throw new LocalizedError(m('error.unsupported'));
    } catch (err) {
      this.send(deviceId, { type: 'error', reqId: request.reqId, message: errorText(this.localeOf(deviceId), err).slice(0, 300) });
    }
  }

  /**
   * History as this phone shows it: Orca chat visuals (`::orca-visual{…}` lines) become Markdown,
   * with a link to the page itself for apps that can open it.
   */
  private shownEvents(phone: PhoneState, sessionId: string, events: SessionEvent[]): SessionEvent[] {
    const shown = eventsFor(phone.features, events);
    if (!sessionId.startsWith('orca:')) return shown;
    const nativeId = sessionId.slice('orca:'.length);
    const options = { locale: phone.locale, canOpen: phone.features.has('visuals') };
    const read = (file: string) => {
      try {
        return readVisual(nativeId, file);
      } catch {
        return undefined;
      }
    };
    return shown.map((event) => {
      if (event.kind !== 'assistant_msg' || !event.text) return event;
      const text = withVisualsAsMarkdown(event.text, read, options);
      return text === event.text ? event : { ...event, text };
    });
  }

  /** An Orca chat visual for the phone to show: the page, and its images (fetched with `read_image`). */
  private handleReadVisual(deviceId: string, request: Extract<PhoneRequest, { type: 'read_visual' }>): void {
    try {
      if (!request.sessionId.startsWith('orca:') || typeof request.file !== 'string') throw new LocalizedError(m('error.unsupported'));
      const page = readVisual(request.sessionId.slice('orca:'.length), request.file);
      this.send(deviceId, {
        type: 'visual',
        reqId: request.reqId,
        sessionId: request.sessionId,
        file: request.file,
        html: page.html,
        // Encoded as in the Markdown the transcript shows, so the phone fetches each image once.
        images: page.images.map(({ src, path }) => ({ src, path: imagePathRef(path) })),
      });
    } catch (err) {
      this.send(deviceId, { type: 'error', reqId: request.reqId, message: errorText(this.localeOf(deviceId), err).slice(0, 300) });
    }
  }

  private async handleReadImage(deviceId: string, request: Extract<PhoneRequest, { type: 'read_image' }>): Promise<void> {
    const colon = request.sessionId.indexOf(':');
    const source = request.sessionId.slice(0, colon);
    const nativeId = request.sessionId.slice(colon + 1);
    const ref = request.image;
    try {
      const valid = ref && typeof ref === 'object' && (typeof (ref as { id?: unknown }).id === 'string' || typeof (ref as { path?: unknown }).path === 'string');
      if (!valid) throw new LocalizedError(m('error.imageNotFound'));
      const key = `${request.sessionId}|${'id' in ref ? `id:${ref.id}` : `path:${ref.path}`}`;
      let image = this.images.get(key);
      if (!image) {
        const adapter =
          source === 'orca'
            ? this.registry.adapter<OrcaAdapter>('orca')
            : source === 'antigravity'
              ? this.registry.adapter<AntigravityAdapter>('antigravity')
              : source === 'codex'
                ? this.registry.adapter<CodexAdapter>('codex')
                : undefined;
        if (!adapter) throw new LocalizedError(m('error.unsupported'));
        image = await toPhoneImage(await adapter.imageSource(nativeId, ref));
        this.images.set(key, image);
      }
      this.send(deviceId, { type: 'image', reqId: request.reqId, sessionId: request.sessionId, ...image });
    } catch (err) {
      this.send(deviceId, { type: 'error', reqId: request.reqId, message: errorText(this.localeOf(deviceId), err).slice(0, 300) });
    }
  }

  private async sendOrca(nativeId: string, text: string, images: Upload[], now: boolean): Promise<SendResult> {
    if (!images.length) return sendToOrca(nativeId, text, now);
    try {
      await this.orcaRuntime.send(nativeId, text, images.map((i) => i.path), now);
      return { ok: true, delivery: 'user' };
    } catch (err) {
      const timedOut = err instanceof OrcaRuntimeError && err.code === 'runtime_timeout';
      return {
        ok: false,
        error: m('error.orcaRuntime', { detail: err instanceof Error ? err.message.slice(0, 200) : String(err) }),
        ...(timedOut ? { uncertain: true as const } : {}),
      };
    }
  }

  private async sendAntigravity(sessionId: string, nativeId: string, text: string, images: Upload[]): Promise<SendResult> {
    if (images.length) {
      return sendToAntigravity(nativeId, text, { images: images.map((i) => ({ mimeType: i.mimeType, data: readFileSync(i.path) })) });
    }
    const choice = this.antigravityChoice.get(sessionId);
    return sendToAntigravity(nativeId, text, choice ? { model: antigravityModelId(choice.model, choice.effort) } : {});
  }

  /** What the phone can change about a session (empty when nothing: read-only sources, Orca not reachable). */
  private async optionsFor(sessionId: string): Promise<SessionOptions> {
    const session = this.sessions.get(sessionId);
    if (!session?.canSend) return {};
    const nativeId = session.id.slice(session.id.indexOf(':') + 1);
    if (session.source === 'codex') return this.codex?.options(nativeId) ?? {};
    if (session.source === 'orca') {
      let options: OrcaSessionOptions;
      try {
        options = await this.orcaRuntime.options(nativeId);
      } catch (err) {
        this.log('orca_runtime_error', { op: 'options', error: err instanceof Error ? err.message : String(err) });
        return {};
      }
      const commands = await this.orcaRuntime.commands(nativeId).catch(() => []);
      const conversationCommands = Array.isArray(options.conversationCommands) ? (options.conversationCommands as unknown[]) : [];
      const current = options.current ?? {};
      return {
        models: (options.models ?? []).map((model) => ({
          id: model.id,
          label: model.label,
          ...(model.efforts?.length ? { efforts: model.efforts.map((e) => ({ value: e.value, label: e.label })) } : {}),
          ...(model.isDefault ? { default: true as const } : {}),
        })),
        ...(current.model ? { model: current.model } : {}),
        ...(current.effort ? { effort: current.effort } : {}),
        ...(current.interactionMode ? { plan: current.interactionMode === 'plan' } : {}),
        ...(options.acceptsImages ? { images: true as const } : {}),
        ...(conversationCommands.includes('compact') ? { compact: true as const } : {}),
        rename: true,
        commands: commands.slice(0, 120).map((c) => ({
          name: c.name,
          ...(c.description ? { description: c.description.slice(0, 200) } : {}),
          ...(c.kind === 'skill' ? { skill: true as const } : {}),
        })),
      };
    }
    if (session.source === 'antigravity') {
      const hub = antigravityHub();
      if (!hub) return { images: true };
      let models: Awaited<ReturnType<typeof antigravityModels>> = [];
      try {
        models = await antigravityModels(hub);
      } catch {
        // offline or signed out
      }
      const used = await this.registry.adapter<AntigravityAdapter>('antigravity')?.lastModel(nativeId);
      const current = this.antigravityChoice.get(sessionId) ?? (used ? splitAntigravityModel(used, models) : undefined);
      return {
        ...(models.length ? { models } : {}),
        ...(current?.model ? { model: current.model } : {}),
        ...(current?.effort ? { effort: current.effort } : {}),
        images: true,
      };
    }
    return {};
  }

  private async handleOptions(deviceId: string, reqId: string, sessionId: string): Promise<void> {
    this.send(deviceId, { type: 'session_options', reqId, sessionId, options: await this.optionsFor(sessionId) });
  }

  private async handleSetOption(deviceId: string, request: Extract<PhoneRequest, { type: 'set_session_option' }>): Promise<void> {
    const session = this.sessions.get(request.sessionId);
    const value = typeof request.value === 'string' ? request.value.slice(0, 200) : '';
    const fail = (error: Text) => this.send(deviceId, { type: 'error', reqId: request.reqId, message: render(this.localeOf(deviceId), error) });
    if (!session?.canSend || !value) return fail(m('error.optionUnsupported'));
    const nativeId = session.id.slice(session.id.indexOf(':') + 1);
    try {
      if (session.source === 'orca') {
        if (request.key === 'plan') await this.orcaRuntime.setOption(nativeId, 'interactionMode', value === 'true' ? 'plan' : 'default');
        else if (request.key === 'model' || request.key === 'effort') await this.orcaRuntime.setOption(nativeId, request.key, value);
        else return fail(m('error.optionUnsupported'));
      } else if (session.source === 'codex' && this.codex && (request.key === 'model' || request.key === 'effort')) {
        await this.codex.setOption(nativeId, request.key, value);
      } else if (session.source === 'antigravity' && (request.key === 'model' || request.key === 'effort')) {
        const current = this.antigravityChoice.get(session.id) ?? (await this.optionsFor(session.id));
        const model = request.key === 'model' ? value : current.model;
        if (!model) return fail(m('error.optionUnsupported'));
        const effort = request.key === 'effort' ? value : request.key === 'model' ? undefined : current.effort;
        this.antigravityChoice.set(session.id, { model, ...(effort ? { effort } : {}) });
      } else return fail(m('error.optionUnsupported'));
    } catch (err) {
      return fail(errorText(this.localeOf(deviceId), err).slice(0, 300));
    }
    audit({ deviceId, action: 'set_session_option', sessionId: session.id, key: request.key, value });
    await this.handleOptions(deviceId, request.reqId, session.id);
  }

  private handleUpload(deviceId: string, request: Extract<PhoneRequest, { type: 'upload_image' }>): void {
    const reply = (ok: boolean, error?: Text) =>
      this.send(deviceId, { type: 'action_result', reqId: request.reqId, ok, ...(error ? { error: render(this.localeOf(deviceId), error) } : {}) });
    try {
      this.uploads.append(String(request.uploadId), Number(request.offset), Number(request.total), String(request.data ?? ''), String(request.mimeType));
      reply(true);
    } catch (err) {
      reply(false, err instanceof LocalizedError ? err.text : err instanceof Error ? err.message : String(err));
    }
  }

  private async handleSessionCommand(deviceId: string, request: Extract<PhoneRequest, { type: 'compact_session' | 'rename_session' }>): Promise<void> {
    const reply = (ok: boolean, error?: Text) =>
      this.send(deviceId, { type: 'action_result', reqId: request.reqId, ok, ...(error ? { error: render(this.localeOf(deviceId), error) } : {}) });
    const session = this.sessions.get(request.sessionId);
    if (!session?.canSend) return reply(false, m('error.optionUnsupported'));
    const runtime = session.source === 'orca' ? this.orcaRuntime : session.source === 'codex' ? this.codex : undefined;
    if (!runtime) return reply(false, m('error.optionUnsupported'));
    const nativeId = session.id.slice(session.source.length + 1);
    try {
      if (request.type === 'compact_session') await runtime.compact(nativeId);
      else {
        const name = typeof request.name === 'string' ? request.name.trim().slice(0, 200) : '';
        if (!name) return reply(false, m('error.optionUnsupported'));
        await runtime.rename(nativeId, name);
        void this.refreshSessions(true).catch(() => {});
      }
    } catch (err) {
      if (session.source === 'codex') return reply(false, errorText(this.localeOf(deviceId), err).slice(0, 300));
      return reply(false, m('error.orcaRuntime', { detail: err instanceof Error ? err.message.slice(0, 200) : String(err) }));
    }
    audit({ deviceId, action: request.type, sessionId: session.id });
    reply(true);
  }

  private async handleMarkRead(deviceId: string, request: Extract<PhoneRequest, { type: 'mark_read' }>): Promise<void> {
    const reply = (ok: boolean, error?: Text) =>
      this.send(deviceId, { type: 'action_result', reqId: request.reqId, ok, ...(error ? { error: render(this.localeOf(deviceId), error) } : {}) });
    const session = this.sessions.get(request.sessionId);
    if (!session) return reply(false, m('error.invalidSessionId'));
    try {
      await this.readState.mark(session, request.read === true);
    } catch (err) {
      if (session.source === 'codex') return reply(false, errorText(this.localeOf(deviceId), err).slice(0, 300));
      if (err instanceof ReadStateError && err.reason === 'needs_desktop') return reply(false, m('error.unreadNeedsDesktop'));
      const detail = err instanceof Error ? err.message.slice(0, 200) : String(err);
      return reply(false, session.source === 'antigravity' ? m('error.agMarkFailed', { detail }) : m('error.orcaRuntime', { detail }));
    }
    this.publishSessions(this.baseSessions, this.errors);
    reply(true);
    // Orca recomputes its verdict in the desktop window; pick it up.
    if (session.source === 'orca') setTimeout(() => void this.refreshReadState().catch(() => {}), 600).unref();
  }

  /** Sessions open on an online phone. */
  private viewing(): Set<string> {
    const ids = new Set<string>();
    for (const [, phone] of this.phones) {
      // A session without history (an Orca terminal without a session id) shows nothing to read.
      if (phone.watching && this.isOnline(phone) && !this.sessions.get(phone.watching)?.noHistory) ids.add(phone.watching);
    }
    return ids;
  }

  /**
   * A session open on an online phone is being read, like a chat on the desktop's screen: whatever
   * arrives in it is marked read in Orca (as Orca's own phone app does), and recorded as viewed in
   * Antigravity, up to what was listed and pushed (as its desktop app records a conversation on
   * screen). The list already shows it read, see `viewing`.
   */
  private async readWatched(): Promise<void> {
    let marked = false;
    for (const id of this.viewing()) {
      const session = this.sessions.get(id);
      try {
        if (session?.source === 'codex') {
          // A list refresh can get ahead of a throttled history push.
          const signal = this.historySignal(session.id);
          const seen = [...this.phones.values()].some((p) => p.watching === id && p.watchedSignal === signal && this.isOnline(p));
          if (!seen) continue;
        }
        if ((session?.source === 'orca' || session?.source === 'codex') && this.readState.isUnread(session)) {
          await this.readState.mark(session, true);
          marked = true;
        } else if (session?.source === 'antigravity' && this.readState.unseen(session)) {
          await this.readState.viewed(session, session.lastActivityAt);
          marked = true;
        }
      } catch {
        // Not reachable: the dot stays until it is.
      }
    }
    if (marked) this.publishSessions(this.baseSessions, this.errors);
  }

  /** Opening an Antigravity conversation marked unread marks it read, as opening it in the app does. */
  private async readOpened(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (session && (await this.readState.opened(session))) this.publishSessions(this.baseSessions, this.errors);
  }

  /**
   * A phone stopped showing an Antigravity conversation; it is recorded as viewed, as Antigravity's
   * app does for one it switches away from. Left for another (`now`): whatever the list says, which
   * can be a round behind (a step, or the phone's own message, that just arrived). The app went to
   * the background (`listed`): up to what was listed and pushed to it, which the phone has shown.
   * (Orca counts turns: one still running when the phone left counts once it ends, as on the
   * desktop.)
   */
  private async readLeft(sessionId: string, upTo: 'now' | 'listed'): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (session?.source !== 'antigravity' || this.viewing().has(sessionId)) return;
    if (upTo === 'listed' && !this.readState.unseen(session)) return;
    await this.readState.viewed(session, upTo === 'now' ? undefined : session.lastActivityAt);
    this.publishSessions(this.baseSessions, this.errors);
  }

  /**
   * Unread state changed on the desktop (Orca's verdict; Antigravity's is read with the list): push
   * it. Also hands Antigravity marks made while it was closed. One at a time.
   */
  private refreshReadState(): Promise<void> {
    this.readStateRun ??= (async () => {
      try {
        if (await this.readState.refreshOrca(2_000)) this.publishSessions(this.baseSessions, this.errors);
        await this.readWatched();
        if (await this.readState.flushAntigravity()) this.publishSessions(this.baseSessions, this.errors);
      } finally {
        this.readStateRun = undefined;
      }
    })();
    return this.readStateRun;
  }

  private handleResolution(deviceId: string, request: Extract<PhoneRequest, { type: 'answer' | 'decide' }>): void {
    const reply = (ok: boolean, error?: Text) =>
      this.send(deviceId, { type: 'action_result', reqId: request.reqId, ok, ...(error ? { error: render(this.localeOf(deviceId), error) } : {}) });
    const entry = this.pending.get(request.pendingId);
    if (!entry || entry.sessionId !== request.sessionId) return reply(false, m('error.pendingGone'));
    if (request.type === 'answer') {
      if (entry.item.kind !== 'question') return reply(false, m('error.notAQuestion'));
      const known = new Set(entry.item.questions.map((q) => q.question));
      const answers: Record<string, string> = {};
      for (const [question, answer] of Object.entries(request.answers ?? {})) {
        if (known.has(question) && typeof answer === 'string' && answer.trim()) answers[question] = answer.trim().slice(0, 2_000);
      }
      if (Object.keys(answers).length !== known.size) return reply(false, m('error.answerAll'));
      this.pending.resolve(entry.item.id, { kind: 'answer', answers });
      audit({ deviceId, action: 'answer', sessionId: entry.sessionId, answers });
    } else {
      if (entry.item.kind === 'question') return reply(false, m('error.isAQuestion'));
      const message = typeof request.message === 'string' ? request.message.slice(0, 2_000) : undefined;
      const allow = request.allow === true;
      this.pending.resolve(entry.item.id, { kind: 'decide', allow, ...(message ? { message } : {}) });
      audit({ deviceId, action: 'decide', sessionId: entry.sessionId, kind: entry.item.kind, allow });
    }
    this.log('interaction_resolved_by_phone', { deviceId, sessionId: entry.sessionId, kind: entry.item.kind });
    reply(true);
  }

  // -------------------------------------------------------------------------
  // Presence and polling
  // -------------------------------------------------------------------------

  private isOnline(phone: PhoneState): boolean {
    return phone.helloed && phone.conns.size > 0 && Date.now() - phone.lastSeen < PHONE_TIMEOUT_MS;
  }

  private markOffline(deviceId: string, reason: string, wasOnline?: boolean): void {
    const phone = this.phones.get(deviceId);
    if (!phone) return;
    const online = wasOnline ?? phone.helloed;
    const watching = phone.watching;
    phone.helloed = false;
    phone.conns.clear();
    if (watching) phone.resumes = watching;
    phone.watching = null;
    if (online) this.log('phone_offline', { deviceId, reason });
    // The app closed its connection (it went to the background): it showed the conversation until
    // now. A silent phone (timeouts) may have stopped long before, so nothing is recorded then.
    if (watching && reason === 'disconnected') void this.readLeft(watching, 'listed').catch(() => {});
  }

  private onlinePhones(): [string, PhoneState][] {
    const online: [string, PhoneState][] = [];
    for (const [deviceId, phone] of this.phones) {
      if (this.isOnline(phone)) online.push([deviceId, phone]);
      else if (phone.helloed) this.markOffline(deviceId, 'heartbeat_timeout');
    }
    return online;
  }

  private ensurePolling(): void {
    if (this.pollTimer) return;
    this.pollTimer = setInterval(() => void this.poll(), POLL_INTERVAL_MS);
    this.pollStats = { startedAt: Date.now(), listCallsAtStart: this.registry.listCalls, historyReads: 0, upstash: upstashUsage() };
    this.log('polling_started');
  }

  private async poll(): Promise<void> {
    if (this.polling) return;
    const online = this.onlinePhones();
    if (online.length === 0) {
      clearInterval(this.pollTimer);
      this.pollTimer = undefined;
      this.log('polling_stopped', {
        seconds: Math.round((Date.now() - this.pollStats.startedAt) / 1000),
        sourceListCalls: this.registry.listCalls - this.pollStats.listCallsAtStart,
        historyReads: this.pollStats.historyReads,
        upstash: usageFields(usageSince(this.pollStats.upstash)),
      });
      return;
    }
    this.polling = true;
    try {
      await this.refreshSessions();
      await Promise.all(online.map(([deviceId, phone]) => this.pushWatched(deviceId, phone, false)));
      // Orca's unread state comes after the pushes and never holds up the next tick.
      void this.refreshReadState().catch(() => {});
      if (!this.health || Date.now() - this.health.checkedAt > HEALTH_MAX_AGE_MS) void this.checkHealth().catch(() => {});
    } catch (err) {
      this.log('poll_failed', { error: err instanceof Error ? err.message : String(err) });
    } finally {
      this.polling = false;
    }
  }

  /**
   * Re-reads the session list. Every change bumps `rev` and is pushed as a patch
   * to all online phones, whoever triggered the refresh, so no phone misses a rev.
   */
  private refreshSessions(force = false, maxAgeMs?: number): Promise<{ changed: boolean }> {
    this.refreshing ??= (async () => {
      try {
        const { sessions, errors } = await this.registry.list({ force, ...(maxAgeMs !== undefined ? { maxAgeMs } : {}) });
        this.lastRefreshAt = Date.now();
        this.baseSessions = sessions;
        this.readState.prune(sessions, new Set(errors.map((e) => e.source)));
        this.releaseAnsweredElsewhere(sessions);
        return { changed: this.publishSessions(sessions, errors) };
      } finally {
        this.refreshing = undefined;
      }
    })();
    return this.refreshing;
  }

  /**
   * Overlays pending interactions on the source list and, if anything changed,
   * bumps `rev` and pushes the diff to every online phone.
   */
  private publishSessions(base: Session[], errors: SourceError[]): boolean {
    const merged = this.readState.apply(
      base.map((session) => {
        const pending = this.pending.forSession(session.id);
        if (!pending) return session;
        return { ...session, pending, status: pending.kind === 'question' ? ('waiting_answer' as const) : ('needs_approval' as const) };
      }),
      this.viewing(),
    );
    const { upserts, removed } = diffSessions(this.sessions, merged);
    const errorsChanged = JSON.stringify(errors) !== JSON.stringify(this.errors);
    if (upserts.length === 0 && removed.length === 0 && !errorsChanged) return false;
    const baseRev = this.rev;
    this.rev += 1;
    this.sessions = new Map(merged.map((s) => [s.id, s]));
    if (errorsChanged) for (const error of errors) this.log('source_error', { ...error });
    this.errors = errors;
    for (const [deviceId] of this.onlinePhones()) {
      this.send(deviceId, { type: 'sessions_patch', baseRev, rev: this.rev, upserts, removed, errors });
    }
    return true;
  }

  /**
   * Runs the self-check (one at a time) unless a recent result can be reused, and pushes it to
   * the online phones when its problems changed.
   */
  private checkHealth(force = false): Promise<HealthReportSpec> {
    if (this.healthRun) return this.healthRun;
    const age = this.health ? Date.now() - this.health.checkedAt : Number.POSITIVE_INFINITY;
    if (this.health && age < (force ? HEALTH_MIN_INTERVAL_MS : HEALTH_MAX_AGE_MS)) return Promise.resolve(this.health);
    this.healthRun = (async () => {
      try {
        const report = await runDoctor({ mode: 'daemon', startedAt: this.startedAt, ...(this.hooksListening !== undefined ? { hooksListening: this.hooksListening } : {}) });
        const key = (r: HealthReportSpec | undefined) => problems(r).map((c) => `${c.id}:${c.level}`).join(',');
        const first = !this.health;
        const changed = key(report) !== key(this.health);
        this.health = report;
        if (first || changed) {
          this.log('health', { problems: problems(report).map((c) => `${c.id}:${c.level}`) });
          for (const [deviceId, phone] of this.onlinePhones()) this.send(deviceId, { type: 'health', ...renderReport(phone.locale, report) });
        }
        return report;
      } finally {
        this.healthRun = undefined;
      }
    })();
    return this.healthRun;
  }

  /**
   * Claude normally ends our hook when the desktop answers first. If it does not,
   * the Orca session moving on (no longer blocked, newer activity) means the
   * question was answered there: release it so the phone stops offering it.
   */
  private releaseAnsweredElsewhere(sessions: Session[]): void {
    const byId = new Map(sessions.map((s) => [s.id, s]));
    for (const { sessionId, item } of this.pending.all()) {
      if (!sessionId.startsWith('orca:')) continue;
      const session = byId.get(sessionId);
      if (!session) continue;
      const movedOn = session.status !== 'waiting_answer' && session.lastActivityAt > item.createdAt + ANSWERED_ELSEWHERE_MS;
      if (movedOn) this.pending.resolve(item.id, { kind: 'release', reason: 'answered_elsewhere' });
    }
  }

  /**
   * The phone just sent a message to (or stopped) this session: show what follows soon. The list is
   * re-read a few times (the session turns "running" or idle), and its history is checked often for
   * a while (the message itself, the first reply).
   */
  private hurry(sessionId: string): void {
    this.hurried.set(sessionId, { until: Date.now() + HURRY_MS, pushes: HURRY_PUSHES });
    for (const delay of HURRY_LIST_AFTER_MS) setTimeout(() => void this.refreshSessions(true).catch(() => {}), delay).unref();
    this.hurryTimer ??= setInterval(() => void this.hurryTick(), HURRY_TICK_MS);
  }

  private async hurryTick(): Promise<void> {
    const now = Date.now();
    for (const [sessionId, entry] of this.hurried) if (entry.until < now || entry.pushes <= 0) this.hurried.delete(sessionId);
    if (!this.hurried.size) {
      clearInterval(this.hurryTimer);
      this.hurryTimer = undefined;
      return;
    }
    await Promise.all(
      this.onlinePhones().flatMap(([deviceId, phone]) => {
        const entry = phone.watching ? this.hurried.get(phone.watching) : undefined;
        if (!entry) return [];
        return [
          this.pushWatched(deviceId, phone, false, true).then((pushed) => {
            if (pushed) entry.pushes -= 1;
          }),
        ];
      }),
    ).catch(() => {});
  }

  /**
   * Push the watched session's history when it may have changed: its activity
   * time in the list or its transcript file moved, or (running sessions only)
   * the last read is older than WATCH_FALLBACK_MS. Reads are the expensive part
   * (an Orca CLI call each), so they are never issued just because time passed;
   * `quick` (right after the phone acted) skips the minimum interval between reads.
   * One read at a time per phone. Resolves true when something was pushed.
   */
  private async pushWatched(deviceId: string, phone: PhoneState, force: boolean, quick = false): Promise<boolean> {
    // A newer change can wait for the next tick. Opening a session waits only for a read of the same
    // session (one of another session drops its result anyway).
    while (phone.pushing) {
      if (!force) return false;
      if (phone.pushingFor !== phone.watching) break;
      await phone.pushing.catch(() => {});
    }
    let pushed = false;
    const run = this.readAndPush(deviceId, phone, force, quick).then((sent) => {
      pushed = sent;
    });
    phone.pushing = run;
    phone.pushingFor = phone.watching ?? undefined;
    try {
      await run;
    } finally {
      if (phone.pushing === run) {
        phone.pushing = undefined;
        phone.pushingFor = undefined;
      }
    }
    return pushed;
  }

  private historySignal(id: string): string {
    return `${this.sessions.get(id)?.lastActivityAt ?? ''}|${this.registry.historyToken(id) ?? ''}`;
  }

  private async readAndPush(deviceId: string, phone: PhoneState, force: boolean, quick: boolean): Promise<boolean> {
    const sessionId = phone.watching;
    if (!sessionId) return false;
    const session = this.sessions.get(sessionId);
    if (session?.noHistory) return false;
    const now = Date.now();
    const signal = this.historySignal(sessionId);
    const stale = session?.status === 'running' && now - (phone.watchedReadAt ?? 0) > WATCH_FALLBACK_MS;
    if (!force && signal === phone.watchedSignal && !stale) return false;
    if (!force && !quick && now - (phone.watchedReadAt ?? 0) < WATCH_MIN_INTERVAL_MS) return false;
    phone.watchedReadAt = now;
    this.pollStats.historyReads += 1;
    const page = await this.registry.read(sessionId, WATCH_HISTORY_LIMIT, undefined, phone.locale);
    if (phone.watching !== sessionId) return false; // switched meanwhile
    phone.watchedSignal = signal;
    const events = this.shownEvents(phone, sessionId, page.events);
    const hash = historyHash(events);
    if (!force && hash === phone.watchedHash) return false;
    phone.watchedHash = hash;
    // Phones that merge deltas get only what changed since the last push (a running session adds a
    // few events at a time; the full window is 50-70 KB with tool details).
    const rich = phone.features.has('rich-history');
    const groups = page.stable ? seqHashes(events) : undefined;
    let from = !force && groups && rich && phone.watchedGroups ? firstChangedSeq(phone.watchedGroups, groups) : undefined;
    // On opening, a phone that kept this history says what it holds: send only what is new, or the
    // whole window with `reset` when its copy cannot be continued.
    let reset = false;
    const have = force ? phone.watchHave : undefined;
    phone.watchHave = undefined;
    if (have !== undefined && page.stable && rich) {
      const plan = syncPlan(parseHave(have), seqDigests(events));
      if (plan === 'reset') reset = true;
      else from = plan.from;
    }
    phone.watchedGroups = groups;
    const sent = from === undefined ? events : events.filter((e) => e.seq >= from);
    if (force) {
      this.log('history_opened', {
        deviceId,
        mode: reset ? 'reset' : from !== undefined ? 'delta' : 'full',
        events: sent.length,
        of: events.length,
        kb: Math.round(Buffer.byteLength(JSON.stringify(sent)) / 102.4) / 10,
      });
    }
    this.send(deviceId, {
      type: 'history',
      sessionId,
      events: sent,
      hasMore: page.hasMore,
      ...(page.stable ? { stable: true as const } : {}),
      ...(from !== undefined ? { from } : {}),
      ...(reset ? { reset: true as const } : {}),
    });
    return true;
  }


  // -------------------------------------------------------------------------
  // Outbound
  // -------------------------------------------------------------------------

  private sendSnapshot(deviceId: string, reqId?: string): void {
    this.send(deviceId, {
      type: 'sessions',
      ...(reqId ? { reqId } : {}),
      rev: this.rev,
      sessions: [...this.sessions.values()],
      errors: this.errors,
    });
  }

  /** Sends an encrypted message. Dropped if the device is not paired. */
  private send(deviceId: string, message: MacMessage): void {
    const channel = this.channel(deviceId);
    if (!channel) {
      this.log('send_dropped_unpaired', { deviceId, type: message.type });
      return;
    }
    this.publish(deviceId, message.type, channel.seal(JSON.stringify(message)));
  }

  /** Pairing handshake and `not_paired` only: nothing secret. */
  private sendPlain(deviceId: string, message: PlainMacMessage): void {
    this.publish(deviceId, message.type, JSON.stringify(message));
  }

  private publish(deviceId: string, type: string, d: string): void {
    const phone = this.phone(deviceId);
    const frame: RelayToPhone = { t: 'msg', d };
    const body = JSON.stringify(frame);
    const publishOnce = () => this.redis.publish(phoneChannel(deviceId), body);
    phone.queue = phone.queue
      .then(async () => {
        let receivers: number;
        try {
          receivers = await publishOnce();
        } catch {
          // One retry for network blips; order is kept because the queue waits.
          await new Promise((resolve) => setTimeout(resolve, 500));
          receivers = await publishOnce();
        }
        if (receivers === 0 && phone.conns.size > 0) {
          // No relay connection is subscribed for this phone any more.
          this.markOffline(deviceId, 'no_receiver');
        }
      })
      .catch((err: unknown) => {
        this.log('publish_failed', { deviceId, type, error: err instanceof Error ? err.message : String(err) });
        // The phone missed this message: make sure the watched history is pushed again.
        if (type === 'history') {
          phone.watchedHash = undefined;
          phone.watchedGroups = undefined;
          phone.watchedSignal = undefined;
        }
      });
  }
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 100) : undefined;
}
