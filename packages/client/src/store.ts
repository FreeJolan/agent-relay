import type { HealthReport, MacMessage, Session, SessionEvent, SourceError } from '@agent-relay/protocol';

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

/**
 * Applies Mac messages to an in-memory view. Framework-agnostic: React binds it
 * with useSyncExternalStore(store.subscribe, store.getVersion).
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
  private version = 0;
  private readonly listeners = new Set<() => void>();

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getVersion = (): number => this.version;

  private changed(): void {
    this.version += 1;
    this.sorted = undefined;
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
    return this.sorted;
  }

  get(sessionId: string): Session | undefined {
    return this.sessions.get(sessionId);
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
    this.changed();
  }
}
