import type { Session, SessionSource, SourceError } from '@agent-relay/protocol';
import { AntigravityAdapter } from './adapters/antigravity';
import { CodexAdapter } from './adapters/codex';
import { OrcaAdapter } from './adapters/orca';
import type { Adapter, HistoryPage } from './adapters/types';
import type { Locale } from './i18n';

/** Even with an unchanged change token, re-list at least this often (stale states, missed signals). */
export const MAX_LIST_AGE_MS = 60_000;
/** After a failed list, keep showing the last good one this long (a busy Orca CLI fails now and then). */
export const KEEP_LAST_GOOD_MS = 2 * 60_000;
const RETRY_DELAY_MS = 400;

interface CachedList {
  token: string | undefined;
  at: number;
  result: PromiseSettledResult<Session[]>;
}

export interface ListOptions {
  /** Ignore change tokens and intervals (explicit refresh from the phone). */
  force?: boolean;
  /** Re-list even with an unchanged token once the cache is this old (default MAX_LIST_AGE_MS). */
  maxAgeMs?: number;
  now?: number;
}

/** All adapters behind one session list. One broken source never hides the others. */
export class SessionRegistry {
  private readonly adapters = new Map<SessionSource, Adapter>();
  private readonly cache = new Map<SessionSource, CachedList>();
  private readonly lastGood = new Map<SessionSource, { at: number; sessions: Session[] }>();
  /** Source-level list calls actually made (for logs and tests). */
  listCalls = 0;

  constructor(
    adapters: Adapter[] = [new OrcaAdapter(), new AntigravityAdapter(), new CodexAdapter()],
    private readonly retryDelayMs = RETRY_DELAY_MS,
  ) {
    for (const adapter of adapters) this.adapters.set(adapter.source, adapter);
  }

  /** One retry: the Orca CLI fails transiently while the app is busy or restarting. */
  private async listWithRetry(adapter: Adapter): Promise<Session[]> {
    try {
      return await adapter.listSessions();
    } catch {
      await new Promise((resolve) => setTimeout(resolve, this.retryDelayMs));
      this.listCalls += 1;
      return adapter.listSessions();
    }
  }

  private async listSource(
    adapter: Adapter,
    { force = false, maxAgeMs = MAX_LIST_AGE_MS, now = Date.now() }: ListOptions,
  ): Promise<PromiseSettledResult<Session[]>> {
    const cached = this.cache.get(adapter.source);
    const token = adapter.changeToken?.();
    if (cached && !force) {
      const age = now - cached.at;
      const unchanged = token !== undefined && token === cached.token;
      const tooSoon = age < (adapter.minListIntervalMs ?? 0);
      if (age < maxAgeMs && (unchanged || tooSoon)) return cached.result;
    }
    this.listCalls += 1;
    let result: PromiseSettledResult<Session[]>;
    try {
      const value = await this.listWithRetry(adapter);
      result = { status: 'fulfilled', value };
      this.lastGood.set(adapter.source, { at: now, sessions: value });
    } catch (reason) {
      result = { status: 'rejected', reason };
    }
    // A failure is not cached against the change token, so the next poll tries again.
    this.cache.set(adapter.source, { token: result.status === 'fulfilled' ? token : undefined, at: now, result });
    return result;
  }

  async list(options: ListOptions = {}): Promise<{ sessions: Session[]; errors: SourceError[] }> {
    const now = options.now ?? Date.now();
    const entries = [...this.adapters.entries()];
    const results = await Promise.all(entries.map(([, adapter]) => this.listSource(adapter, options)));
    const sessions: Session[] = [];
    const errors: SourceError[] = [];
    entries.forEach(([source], i) => {
      const result = results[i]!;
      if (result.status === 'fulfilled') {
        sessions.push(...result.value);
        return;
      }
      errors.push({ source, message: result.reason instanceof Error ? result.reason.message : String(result.reason) });
      // Keep the last good list for a while instead of making every session vanish.
      const good = this.lastGood.get(source);
      if (good && now - good.at < KEEP_LAST_GOOD_MS) sessions.push(...good.sessions);
    });
    // Ids must be unique: the phone and the diff key sessions by id. Keep the most recent.
    const byId = new Map<string, Session>();
    for (const session of sessions) {
      const existing = byId.get(session.id);
      if (!existing || session.lastActivityAt > existing.lastActivityAt) byId.set(session.id, session);
    }
    const unique = [...byId.values()];
    unique.sort((a, b) => statusRank(a) - statusRank(b) || b.lastActivityAt - a.lastActivityAt);
    return { sessions: unique, errors };
  }

  async read(sessionId: string, limit = 100, before?: number, locale?: Locale): Promise<HistoryPage> {
    const { adapter, nativeId } = this.resolve(sessionId);
    return adapter.readSession(nativeId, { limit, ...(before !== undefined ? { before } : {}), ...(locale ? { locale } : {}) });
  }

  /** Cheap signal that a session's history file changed, where the source has one. */
  historyToken(sessionId: string): string | undefined {
    const { adapter, nativeId } = this.resolve(sessionId);
    return adapter.historyToken?.(nativeId);
  }

  adapter<T extends Adapter>(source: SessionSource): T | undefined {
    return this.adapters.get(source) as T | undefined;
  }

  private resolve(sessionId: string): { adapter: Adapter; nativeId: string } {
    const colon = sessionId.indexOf(':');
    const adapter = colon > 0 ? this.adapters.get(sessionId.slice(0, colon) as SessionSource) : undefined;
    if (!adapter) throw new Error(`unknown session: ${sessionId}`);
    return { adapter, nativeId: sessionId.slice(colon + 1) };
  }
}

/** Sessions waiting on the user first, then running ones, then the rest. */
function statusRank(session: Session): number {
  switch (session.status) {
    case 'waiting_answer':
    case 'needs_approval':
      return 0;
    case 'running':
      return 1;
    case 'error':
      return 2;
    default:
      return 3;
  }
}
