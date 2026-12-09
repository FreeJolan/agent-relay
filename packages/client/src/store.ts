import type { HealthReport, MacMessage, Session, SessionEvent, SourceError } from '@agent-relay/protocol';
import { eventIdentity, expired, matchDelivered, type Delivered, type OutgoingMessage } from './outgoing';

export interface MachineInfo {
  machineId: string;
  machineName: string;
  daemonVersion: string;
  /** Mac clock minus phone clock at welcome time (ms). */
  clockOffsetMs: number;
}

export interface HistoryView {
  events: SessionEvent[];
  receivedAt: number;
  /** Older events can be requested with read_session { before: events[0].seq }. */
  hasMore: boolean;
  /** seqs are stable, so pages are merged rather than replaced. */
  stable: boolean;
  /** Loaded from the phone's own copy; the Mac has not confirmed it yet. */
  cached?: true;
}

/** Sessions waiting on the user first, then running ones, then the rest by recency. */
export function sortSessions(sessions: Iterable<Session>): Session[] {
  const rank = (s: Session) =>
    s.status === 'waiting_answer' || s.status === 'needs_approval' ? 0 : s.status === 'running' ? 1 : s.status === 'error' ? 2 : 3;
  return [...sessions].sort((a, b) => rank(a) - rank(b) || b.lastActivityAt - a.lastActivityAt);
}

/** What the phone changed about a session before the Mac says so too (a rename, read / unread, a stop). */
export interface LocalChange {
  title?: string;
  unread?: boolean;
  /** 'idle': the turn was stopped (any status but running agrees). */
  status?: Session['status'];
}

/** Told when an outgoing message showed up in the agent's history. */
export type DeliveredListener = (delivered: Delivered) => void;

const NONE: readonly OutgoingMessage[] = [];
/** Events remembered per session as already standing for a sent message. */
const MAX_CLAIMED = 200;

function agrees(session: Session, change: LocalChange): boolean {
  return (
    (change.title === undefined || session.title === change.title) &&
    (change.unread === undefined || Boolean(session.unread) === change.unread) &&
    (change.status === undefined || (change.status === 'idle' ? session.status !== 'running' : session.status === change.status))
  );
}

/**
 * Applies Mac messages to an in-memory view. Framework-agnostic: React binds it
 * with useSyncExternalStore(store.subscribe, store.getVersion).
 *
 * It also holds what the phone did that the Mac has not shown yet: messages being sent (see
 * outgoing.ts) and changes to sessions (`setLocal`), shown until the Mac's own state catches up.
 */
export class SessionStore {
  machine: MachineInfo | undefined;
  rev = -1;
  errors: SourceError[] = [];
  /** The Mac's last self-check. */
  health: HealthReport | undefined;
  private sessions = new Map<string, Session>();
  private histories = new Map<string, HistoryView>();
  private sorted: Session[] | undefined;
  private shown: Session[] | undefined;
  private version = 0;
  private readonly listeners = new Set<() => void>();
  private outgoingBySession = new Map<string, readonly OutgoingMessage[]>();
  private claimed = new Map<string, Set<string>>();
  private local = new Map<string, { change: LocalChange; until: number; base?: Session; shown?: Session }>();
  private onDelivered: DeliveredListener | undefined;

  /** Who wants to know when a sent message shows up in history (one listener; undefined to stop). */
  setDeliveredListener(listener: DeliveredListener | undefined): void {
    this.onDelivered = listener;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getVersion = (): number => this.version;

  private changed(): void {
    this.version += 1;
    this.sorted = undefined;
    this.shown = undefined;
    for (const listener of this.listeners) listener();
  }

  /** Returns `resync: true` when a patch did not apply and the caller should send `list_sessions`. */
  apply(message: MacMessage, now = Date.now()): { resync: boolean } {
    switch (message.type) {
      case 'welcome':
        this.machine = {
          machineId: message.machineId,
          machineName: message.machineName,
          daemonVersion: message.daemonVersion,
          clockOffsetMs: message.serverTime - now,
        };
        break;
      case 'sessions':
        this.sessions = new Map(message.sessions.map((s) => [s.id, s]));
        this.rev = message.rev;
        this.errors = message.errors;
        this.settleLocal();
        break;
      case 'sessions_patch':
        if (message.baseRev !== this.rev) {
          // Patches that arrive before the first snapshot are expected; later gaps need a resync.
          return { resync: this.rev >= 0 && message.baseRev > this.rev };
        }
        for (const s of message.upserts) this.sessions.set(s.id, s);
        for (const id of message.removed) this.sessions.delete(id);
        this.rev = message.rev;
        this.errors = message.errors;
        this.settleLocal();
        break;
      case 'health':
        this.health = { checkedAt: message.checkedAt, checks: message.checks };
        break;
      case 'history': {
        const existing = this.histories.get(message.sessionId);
        const stable = message.stable === true;
        const hasMore = message.hasMore === true;
        if (message.reset) {
          // The phone's copy could not be continued: this window replaces all of it.
          this.histories.set(message.sessionId, { events: message.events, receivedAt: now, hasMore, stable });
        } else if (message.from !== undefined) {
          // A delta: replaces what we hold from `from` on. Without a base to merge into, take it as is
          // (older events can still be paged in).
          const kept = existing?.stable ? existing.events.filter((e) => e.seq < message.from!) : [];
          this.histories.set(message.sessionId, {
            events: [...kept, ...message.events],
            receivedAt: now,
            hasMore: existing?.stable ? existing.hasMore : true,
            stable: true,
          });
        } else if (message.before !== undefined) {
          // An older page: prepend what is older than what we hold.
          if (!existing?.stable || !stable) return { resync: false };
          const oldest = existing.events[0]?.seq ?? Number.POSITIVE_INFINITY;
          const older = message.events.filter((e) => e.seq < oldest);
          this.histories.set(message.sessionId, { ...existing, events: [...older, ...existing.events], hasMore });
        } else if (existing?.stable && stable && message.events.length > 0) {
          // A fresh newest window. Older pages already loaded stay when they lead into it; a copy
          // that doesn't reach it, or the phone's own copy the Mac didn't continue (it sends `from`
          // or `reset` for those), is replaced: keeping it would leave a hole in the middle.
          const first = message.events[0]!.seq;
          const continues = !existing.cached && (existing.events.at(-1)?.seq ?? Number.NEGATIVE_INFINITY) >= first;
          const kept = continues ? existing.events.filter((e) => e.seq < first) : [];
          this.histories.set(message.sessionId, {
            events: [...kept, ...message.events],
            receivedAt: now,
            hasMore: kept.length > 0 ? existing.hasMore : hasMore,
            stable,
          });
        } else {
          this.histories.set(message.sessionId, { events: message.events, receivedAt: now, hasMore, stable });
        }
        this.reconcile(message.sessionId);
        break;
      }
      default:
        return { resync: false };
    }
    this.changed();
    return { resync: false };
  }

  list(): Session[] {
    this.sorted ??= sortSessions(this.sessions.values());
    if (!this.local.size) return this.sorted;
    this.shown ??= this.sorted.map((s) => this.overlaid(s));
    return this.shown;
  }

  get(sessionId: string): Session | undefined {
    const session = this.sessions.get(sessionId);
    return session && this.overlaid(session);
  }

  // -------------------------------------------------------------------------
  // What the phone did that the Mac has not shown yet
  // -------------------------------------------------------------------------

  /** Shows `change` on the session until the Mac's list agrees, `dropLocal` undoes it, or `ttlMs` passes. */
  setLocal(sessionId: string, change: LocalChange, ttlMs = 15_000, now = Date.now()): void {
    const previous = this.local.get(sessionId)?.change;
    this.local.set(sessionId, { change: { ...previous, ...change }, until: now + ttlMs });
    this.changed();
  }

  /** Takes back a change that did not happen (the Mac refused it). */
  dropLocal(sessionId: string, key?: keyof LocalChange): void {
    const entry = this.local.get(sessionId);
    if (!entry) return;
    const change = { ...entry.change };
    if (key) delete change[key];
    if (key && Object.keys(change).length) this.local.set(sessionId, { change, until: entry.until });
    else this.local.delete(sessionId);
    this.changed();
  }

  /** Messages sent to the session that its history does not show yet, oldest first. */
  outgoing(sessionId: string): readonly OutgoingMessage[] {
    return this.outgoingBySession.get(sessionId) ?? NONE;
  }

  addOutgoing(message: OutgoingMessage): void {
    this.outgoingBySession.set(message.sessionId, [...this.outgoing(message.sessionId), message]);
    this.changed();
  }

  updateOutgoing(id: string, patch: Partial<Omit<OutgoingMessage, 'id' | 'sessionId'>>): void {
    for (const [sessionId, list] of this.outgoingBySession) {
      const index = list.findIndex((m) => m.id === id);
      if (index < 0) continue;
      const next = [...list];
      const updated: OutgoingMessage = { ...list[index]!, ...patch };
      for (const key of Object.keys(patch) as (keyof typeof patch)[]) if (patch[key] === undefined) delete (updated as Partial<OutgoingMessage>)[key];
      next[index] = updated;
      this.outgoingBySession.set(sessionId, next);
      // Accepted after its history arrived: it may be there already.
      this.reconcile(sessionId);
      this.changed();
      return;
    }
  }

  removeOutgoing(id: string): OutgoingMessage | undefined {
    for (const [sessionId, list] of this.outgoingBySession) {
      const message = list.find((m) => m.id === id);
      if (!message) continue;
      this.setOutgoing(sessionId, list.filter((m) => m !== message));
      this.changed();
      return message;
    }
    return undefined;
  }

  /** Lets go of sent messages that will not show up and of local changes past their time. */
  tick(now = Date.now()): void {
    let any = false;
    for (const [sessionId, list] of this.outgoingBySession) {
      const kept = list.filter((m) => !expired(m, this.sessions.get(sessionId), now));
      if (kept.length !== list.length) {
        this.setOutgoing(sessionId, kept);
        any = true;
      }
    }
    for (const [sessionId, entry] of this.local) {
      if (entry.until <= now) {
        this.local.delete(sessionId);
        any = true;
      }
    }
    if (any) this.changed();
  }

  /** Something to `tick` for. */
  get hasLocalState(): boolean {
    return this.local.size > 0 || [...this.outgoingBySession.values()].some((list) => list.some((m) => m.state === 'sent'));
  }

  private setOutgoing(sessionId: string, list: readonly OutgoingMessage[]): void {
    if (list.length) this.outgoingBySession.set(sessionId, list);
    else this.outgoingBySession.delete(sessionId);
  }

  /** Drops the outgoing messages the session's history now shows. */
  private reconcile(sessionId: string): void {
    const list = this.outgoingBySession.get(sessionId);
    const history = this.histories.get(sessionId);
    if (!list?.length || !history?.events.length) return;
    let claimed = this.claimed.get(sessionId);
    const matches = matchDelivered(list, history.events, this.machine?.clockOffsetMs ?? 0, claimed ?? new Set(), history.receivedAt);
    if (!matches.length) return;
    if (!claimed) this.claimed.set(sessionId, (claimed = new Set()));
    for (const { event } of matches) {
      const id = eventIdentity(event);
      if (id !== undefined) claimed.add(id);
    }
    while (claimed.size > MAX_CLAIMED) claimed.delete(claimed.values().next().value!);
    const delivered = new Set(matches.map((m) => m.message));
    this.setOutgoing(
      sessionId,
      list.filter((m) => !delivered.has(m)),
    );
    for (const match of matches) this.onDelivered?.(match);
  }

  private overlaid(session: Session): Session {
    const entry = this.local.get(session.id);
    if (!entry) return session;
    if (entry.base === session && entry.shown) return entry.shown;
    const { title, unread, status } = entry.change;
    const shown: Session = { ...session };
    if (title !== undefined) shown.title = title;
    if (unread === true) shown.unread = true;
    else if (unread === false) delete shown.unread;
    if (status !== undefined && !(status === 'idle' && session.status !== 'running')) shown.status = status;
    entry.base = session;
    entry.shown = shown;
    return shown;
  }

  /** Forgets local changes the Mac's list now agrees with (or whose session is gone). */
  private settleLocal(): void {
    for (const [sessionId, entry] of this.local) {
      const session = this.sessions.get(sessionId);
      if (!session || agrees(session, entry.change)) this.local.delete(sessionId);
    }
  }

  /**
   * Shows a history kept on the phone until the Mac's push arrives (which merges into it or, with
   * `reset`, replaces it). Ignored when the session's history is already here.
   */
  seedHistory(sessionId: string, view: Omit<HistoryView, 'cached' | 'receivedAt'> & { receivedAt?: number }): void {
    if (this.histories.has(sessionId) || view.events.length === 0) return;
    this.histories.set(sessionId, { ...view, receivedAt: view.receivedAt ?? 0, cached: true });
    this.changed();
  }

  /** Histories held now (to keep some on the phone). */
  heldHistories(): IterableIterator<[string, HistoryView]> {
    return this.histories.entries();
  }

  history(sessionId: string): HistoryView | undefined {
    return this.histories.get(sessionId);
  }

  clear(): void {
    this.machine = undefined;
    this.rev = -1;
    this.errors = [];
    this.health = undefined;
    this.sessions.clear();
    this.histories.clear();
    this.outgoingBySession.clear();
    this.claimed.clear();
    this.local.clear();
    this.changed();
  }
}
