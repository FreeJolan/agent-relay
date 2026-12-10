/**
 * Which sessions have something nobody has looked at, and marking them read or unread.
 *
 * - Orca (chats and terminal agents): Orca's own state, the verdict its desktop window publishes in
 *   `worktree.ps` (per pane: an agent turn after the pane's read mark), counted the way the desktop
 *   shows it: only turns its Activity inbox lists (finished, or waiting on you; not running or
 *   stopped), and nothing in a chat put to sleep (Orca's Sleep, which also takes its workspace out
 *   of the sidebar) unless it was marked unread by hand. Reading a chat on the phone calls `agentActivity.setRead`, as Orca's own mobile app does,
 *   so the desktop's dot goes too.
 * - Everything else (Antigravity and Codex have no read state of their own): a read mark per
 *   session kept here; a session is unread when its activity is newer than the mark. Sessions
 *   from before the first run count as read.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Session } from '@agent-relay/protocol';
import { readOnlyDbUri, statToken } from './adapters/types';
import { homeDir } from './config';
import { OrcaRuntime, OrcaRuntimeError } from './orca-runtime';

/** One pane's verdict from Orca's desktop window. */
export interface OrcaPaneActivity {
  paneKey: string;
  unread: boolean;
  /** Time of the pane's latest agent turn (the read mark goes up to it). */
  sortAt?: number;
}

interface LocalMarks {
  /** Activity up to here counts as read (the feature's first run). */
  baseline: number;
  /** Session id → read up to (ms). */
  read: Record<string, number>;
  /** Marked unread by hand, until read again. */
  unread: Record<string, true>;
}

interface PsAgent {
  paneKey?: string;
  orcaSessionId?: string | null;
  state?: string;
  stateStartedAt?: number;
  activity?: { unread?: boolean; sortAt?: number; status?: string };
}

interface WorktreePs {
  worktrees?: { agents?: PsAgent[] }[];
}

interface ActivityMarks {
  marks?: {
    acknowledgedAgentsByPaneKey?: Record<string, number>;
    activityClearedAtByPaneKey?: Record<string, number>;
    manuallyUnreadTurnsByPaneKey?: Record<string, number>;
  };
}

/** States in which a turn counts as something to see (finished, waiting on you, or running). */
const NOTEWORTHY = new Set(['done', 'blocked', 'waiting', 'working']);

/**
 * Orca's own rule, from its read marks, for when no window publishes its verdict (it only does
 * while one of Orca's phone apps is paired): unread when the latest turn began after the pane was
 * read (or cleared), or when it was marked unread by hand.
 */
export function unreadFromMarks(agent: PsAgent, marks: ActivityMarks['marks']): OrcaPaneActivity | undefined {
  if (!agent.paneKey) return undefined;
  const pk = agent.paneKey;
  const at = typeof agent.stateStartedAt === 'number' ? agent.stateStartedAt : undefined;
  const seen = Math.max(marks?.acknowledgedAgentsByPaneKey?.[pk] ?? 0, marks?.activityClearedAtByPaneKey?.[pk] ?? 0);
  const manual = marks?.manuallyUnreadTurnsByPaneKey?.[pk] !== undefined;
  const unread = manual || (at !== undefined && NOTEWORTHY.has(agent.state ?? '') && at > seen);
  return { paneKey: pk, unread, ...(at !== undefined ? { sortAt: at } : {}) };
}

/** Waiting on you: a to-do on the desktop whatever else holds. */
const NEEDS_YOU = new Set(['waiting', 'blocked', 'permission']);
/**
 * What the desktop's Activity inbox lists: a finished turn, or one waiting on you. A running turn
 * shows up once it ends; a stopped one never does.
 */
const LISTED = new Set(['done', 'failed', 'unconfirmed', ...NEEDS_YOU]);

/**
 * Orca's verdict as the desktop shows it. Manual "unread" always stands; otherwise only a turn the
 * inbox lists counts, and not in a chat put to sleep unless it waits on you.
 */
export function shownUnread(unread: boolean, status: string | undefined, asleep: boolean, manual: boolean): boolean {
  if (!unread || manual) return unread;
  if (status !== undefined && !LISTED.has(status)) return false;
  return !asleep || NEEDS_YOU.has(status ?? '');
}

const ORCA_SESSION_DBS = ['agent-session-domain.db', 'agent-session-journal.db'].map((f) => join(homedir(), 'Library', 'Application Support', 'orca', f));

/**
 * Orca chats put to sleep (Orca's Sleep, by hand or by its workspace cleanup): their records carry
 * `sleptAt` until the next message wakes them. Read again only when the database changed.
 */
export function sleepingOrcaChats(dbPaths: readonly string[] = ORCA_SESSION_DBS): () => ReadonlySet<string> {
  let token = '';
  let slept: ReadonlySet<string> = new Set();
  return () => {
    const next = statToken(dbPaths.flatMap((path) => [path, `${path}-wal`]));
    if (next === token) return slept;
    const found = new Set<string>();
    for (const path of dbPaths) {
      if (!existsSync(path)) continue;
      let db: DatabaseSync | undefined;
      try {
        db = new DatabaseSync(readOnlyDbUri(path), { readOnly: true });
        const rows = db
          .prepare("select session_id from agent_session_records where json_valid(record_json) and json_extract(record_json, '$.sleptAt') > 0")
          .all() as { session_id: string }[];
        for (const row of rows) found.add(row.session_id);
      } catch {
        // Unreadable or another schema: nothing counts as asleep (as before this was read).
      } finally {
        db?.close();
      }
    }
    token = next;
    slept = found;
    return slept;
  };
}

const PANE_PREFIX = 'orca:pane:';
/** Marking goes through Orca's renderer; don't let a busy window hold up the caller. */
const MARK_TIMEOUT_MS = 3_000;

export class ReadStateError extends Error {
  constructor(
    message: string,
    readonly reason: 'needs_desktop' | 'orca_unavailable' | 'failed',
  ) {
    super(message);
  }
}

export class ReadState {
  private local: LocalMarks;
  /** By Orca session id and by pane key. */
  private orca = new Map<string, OrcaPaneActivity>();
  private orcaKnown = false;
  private saveTimer: NodeJS.Timeout | undefined;
  private refreshing: Promise<boolean> | undefined;

  constructor(
    private readonly runtime: OrcaRuntime = new OrcaRuntime(),
    private readonly file = join(homeDir, 'read-state.json'),
    private readonly now: () => number = Date.now,
    private readonly sleeping: () => ReadonlySet<string> = sleepingOrcaChats(),
  ) {
    this.local = this.load();
  }

  /**
   * `sessions` with `unread` set where something is new. Sessions open on a phone (`viewing`) are
   * being read as things arrive: never unread (their marks move along; Orca's are set by the caller).
   */
  apply(sessions: Session[], viewing: ReadonlySet<string> = new Set()): Session[] {
    return sessions.map((session) => {
      if (viewing.has(session.id) && session.source !== 'orca' && this.isUnread(session)) {
        this.local.read[session.id] = Math.max(this.now(), session.lastActivityAt);
        delete this.local.unread[session.id];
        this.scheduleSave();
      }
      const unread = !viewing.has(session.id) && this.isUnread(session);
      if (unread === Boolean(session.unread)) return session;
      if (unread) return { ...session, unread: true as const };
      const { unread: _drop, ...rest } = session;
      return rest;
    });
  }

  isUnread(session: Session): boolean {
    if (session.source === 'orca') return this.orcaPane(session)?.unread ?? false;
    if (this.local.unread[session.id]) return true;
    return session.lastActivityAt > Math.max(this.local.baseline, this.local.read[session.id] ?? 0);
  }

  /** Re-reads Orca's verdict. True when it changed. Orca not running: no Orca session is unread. */
  refreshOrca(timeoutMs = 4_000): Promise<boolean> {
    this.refreshing ??= (async () => {
      const before = this.orcaSignature();
      try {
        const [ps, marked] = await Promise.all([
          this.runtime.call<WorktreePs>('worktree.ps', {}, timeoutMs),
          this.runtime.call<ActivityMarks>('agentActivity.marks', {}, timeoutMs).then(
            (reply) => ({ marks: reply.marks ?? {} }),
            (error: unknown) => ({ error }),
          ),
        ]);
        const agents = (ps.worktrees ?? []).flatMap((worktree) => worktree.agents ?? []);
        // The desktop's own verdict when a window publishes it; otherwise Orca's rule on its marks
        // (which are needed then). The marks also say which chats were marked unread by hand.
        const published = agents.some((agent) => agent.activity);
        if (!published && 'error' in marked) throw marked.error;
        const marks = 'marks' in marked ? marked.marks : undefined;
        const sleeping = this.sleeping();
        const next = new Map<string, OrcaPaneActivity>();
        for (const agent of agents) {
          if (!agent.paneKey) continue;
          const entry: OrcaPaneActivity | undefined = agent.activity
            ? {
                paneKey: agent.paneKey,
                unread: agent.activity.unread === true,
                ...(typeof agent.activity.sortAt === 'number' ? { sortAt: agent.activity.sortAt } : {}),
              }
            : marks
              ? unreadFromMarks(agent, marks)
              : undefined;
          if (!entry) continue;
          entry.unread = shownUnread(
            entry.unread,
            agent.activity?.status ?? agent.state,
            Boolean(agent.orcaSessionId && sleeping.has(agent.orcaSessionId)),
            typeof marks?.manuallyUnreadTurnsByPaneKey?.[agent.paneKey] === 'number',
          );
          next.set(`pane:${agent.paneKey}`, entry);
          if (agent.orcaSessionId) next.set(agent.orcaSessionId, entry);
        }
        this.orca = next;
        this.orcaKnown = true;
      } catch (err) {
        // Orca gone: nothing of it is unread. Merely slow: keep what we knew (no dots flickering).
        if (!(err instanceof OrcaRuntimeError && err.code === 'runtime_timeout')) {
          this.orca = new Map();
          this.orcaKnown = false;
        }
      } finally {
        this.refreshing = undefined;
      }
      return this.orcaSignature() !== before;
    })();
    return this.refreshing;
  }

  /** Marks one session read (`read`) or unread, in Orca too for Orca sessions. */
  async mark(session: Session, read: boolean): Promise<void> {
    if (session.source === 'orca') {
      const pane = this.orcaPane(session);
      if (!pane) throw new ReadStateError('Orca does not list this session', this.orcaKnown ? 'failed' : 'orca_unavailable');
      try {
        await this.setOrcaRead(pane, read);
      } catch (err) {
        if (err instanceof OrcaRuntimeError && /needs_desktop_window/.test(`${err.code} ${err.message}`)) {
          throw new ReadStateError(err.message, 'needs_desktop');
        }
        if (err instanceof OrcaRuntimeError && err.code === 'runtime_unavailable') throw new ReadStateError(err.message, 'orca_unavailable');
        throw new ReadStateError(err instanceof Error ? err.message : String(err), 'failed');
      }
      // Reflect it at once; the next refresh confirms it.
      pane.unread = !read;
      return;
    }
    if (read) {
      this.local.read[session.id] = Math.max(this.now(), session.lastActivityAt);
      delete this.local.unread[session.id];
    } else {
      this.local.unread[session.id] = true;
    }
    this.scheduleSave();
  }

  /**
   * `agentActivity.setRead` is what Orca's own apps call. It goes through the desktop's Activity
   * publisher, which Orca runs only while one of its phone apps is paired; without it Orca answers
   * `agent_activity_not_ready`, and the same marks are written directly (`agentActivity.mark`),
   * which the desktop window picks up at once.
   */
  private async setOrcaRead(pane: OrcaPaneActivity, read: boolean): Promise<void> {
    try {
      await this.runtime.call(
        'agentActivity.setRead',
        {
          paneKeys: [pane.paneKey],
          read,
          ...(read && pane.sortAt !== undefined ? { upToTimestamp: pane.sortAt } : {}),
        },
        MARK_TIMEOUT_MS,
      );
      return;
    } catch (err) {
      if (!(err instanceof OrcaRuntimeError && /agent_activity_not_ready/.test(`${err.code} ${err.message}`))) throw err;
    }
    const pk = pane.paneKey;
    const patch = read
      ? { acknowledgedAgentsByPaneKey: { [pk]: Math.max(pane.sortAt ?? 0, this.now()) }, manuallyUnreadTurnsByPaneKey: { [pk]: null } }
      : { acknowledgedAgentsByPaneKey: { [pk]: null }, manuallyUnreadTurnsByPaneKey: { [pk]: pane.sortAt ?? this.now() } };
    await this.runtime.call('agentActivity.mark', { patch }, MARK_TIMEOUT_MS);
  }

  /**
   * Forgets marks of sessions that are no longer listed. Sources that failed to list (`failed`)
   * keep theirs: their sessions are missing only until they list again.
   */
  prune(listed: readonly Session[], failed: ReadonlySet<string> = new Set()): void {
    const ids = new Set(listed.map((s) => s.id));
    let changed = false;
    for (const table of [this.local.read, this.local.unread]) {
      for (const id of Object.keys(table)) {
        if (!ids.has(id) && !failed.has(id.slice(0, id.indexOf(':')))) {
          delete table[id];
          changed = true;
        }
      }
    }
    if (changed) this.scheduleSave();
  }

  flush(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    this.save();
  }

  private orcaPane(session: Session): OrcaPaneActivity | undefined {
    const native = session.id.startsWith(PANE_PREFIX) ? `pane:${session.id.slice(PANE_PREFIX.length)}` : session.id.slice('orca:'.length);
    return this.orca.get(native);
  }

  private orcaSignature(): string {
    return [...this.orca]
      .filter(([, entry]) => entry.unread)
      .map(([key]) => key)
      .sort()
      .join(',');
  }

  private load(): LocalMarks {
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<LocalMarks>;
      if (typeof raw.baseline === 'number') {
        return { baseline: raw.baseline, read: raw.read ?? {}, unread: raw.unread ?? {} };
      }
    } catch {
      // first run (or unreadable): start from now
    }
    const fresh = { baseline: this.now(), read: {}, unread: {} };
    if (!existsSync(this.file)) {
      this.local = fresh;
      this.save();
    }
    return fresh;
  }

  private scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined;
      this.save();
    }, 1_000);
    this.saveTimer.unref?.();
  }

  private save(): void {
    try {
      mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, JSON.stringify(this.local), { mode: 0o600 });
      renameSync(tmp, this.file);
    } catch {
      // Not fatal: marks live in memory until the next save.
    }
  }
}
