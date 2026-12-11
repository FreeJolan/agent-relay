/**
 * Antigravity's own read state, kept by its desktop app:
 *
 * - `~/.gemini/antigravity/annotations/<conversation id>.pbtxt` (a text protobuf,
 *   `ConversationAnnotations`): `last_user_view_time` (set whenever the conversation is on screen in
 *   the app), `marked_as_unread` ("Mark as unread"), `archived` and `tags`. The app writes it through
 *   its language server's `UpdateConversationAnnotations`, which is how the phone marks too.
 * - `conversation_summaries.db`: `not_fully_idle`, a conversation still finishing background work.
 *
 * The app counts a conversation unread when it was marked unread, or changed (in whole seconds)
 * after it was last viewed. Archived conversations, ones still working in the background and
 * proactive suggestions nobody acted on don't count, whatever their marks say.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { readOnlyDbUri, statToken } from './adapters/types';
import { antigravityHub, hubRpc, HubRpcError, type AntigravityHub } from './antigravity-hub';

export interface AntigravityMark {
  /** When the conversation was last on screen in the app (ms); 0: never. */
  viewedAt: number;
  /** Marked unread by hand. */
  markedUnread: boolean;
  /** Not counted whatever its marks say: archived, or a proactive suggestion nobody acted on. */
  hidden: boolean;
}

export interface AntigravityMarks {
  /** By conversation id. A conversation without an entry was never viewed. */
  byId: ReadonlyMap<string, AntigravityMark>;
  /** When Antigravity last wrote a conversation's marks (ms). */
  changedAt: ReadonlyMap<string, number>;
  /** Conversations still finishing background work. */
  busy: ReadonlySet<string>;
}

/**
 * A change to a conversation's marks, as the app makes them: viewing it records the time (and
 * leaves "marked unread" alone); "Mark as read" also clears that flag; "Mark as unread" sets it.
 */
export interface AnnotationChange {
  viewedAt?: number;
  markedUnread?: boolean;
}

export const NO_MARK: AntigravityMark = { viewedAt: 0, markedUnread: false, hidden: false };

/** `mark` after `change` (a view time never goes back). */
export function applyChange(mark: AntigravityMark, change: AnnotationChange): AntigravityMark {
  return {
    ...mark,
    viewedAt: change.viewedAt === undefined ? mark.viewedAt : Math.max(mark.viewedAt, change.viewedAt),
    markedUnread: change.markedUnread ?? mark.markedUnread,
  };
}

/** Changed after it was last viewed. The app compares the change's whole seconds with the exact view time. */
export function changedSinceViewed(lastModifiedMs: number, viewedAt: number): boolean {
  const seconds = Math.floor(lastModifiedMs / 1000);
  return seconds > 0 && seconds * 1000 > viewedAt;
}

/** Antigravity's rule (its conversation list's unread dot and count). */
export function antigravityUnread(lastModifiedMs: number, mark: AntigravityMark | undefined, busy = false): boolean {
  if (busy || mark?.hidden) return false;
  if (mark?.markedUnread) return true;
  return changedSinceViewed(lastModifiedMs, mark?.viewedAt ?? 0);
}

// ---------------------------------------------------------------------------
// Text protobuf
// ---------------------------------------------------------------------------

/** A text-format protobuf message: every field's values in order (scalars as written, unquoted strings). */
export interface TextProto {
  [field: string]: (string | TextProto)[];
}

const ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', f: '\f', v: '\v', '?': '?' };

function tokenize(text: string): { kind: 'word' | 'string' | 'punct'; value: string }[] {
  const tokens: { kind: 'word' | 'string' | 'punct'; value: string }[] = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (/\s/.test(c)) {
      i += 1;
    } else if (c === '#') {
      while (i < text.length && text[i] !== '\n') i += 1;
    } else if (c === '"' || c === "'") {
      let value = '';
      i += 1;
      while (i < text.length && text[i] !== c) {
        if (text[i] === '\\' && i + 1 < text.length) {
          const e = text[i + 1]!;
          if (/[0-7]/.test(e)) {
            const oct = /^[0-7]{1,3}/.exec(text.slice(i + 1))![0];
            value += String.fromCharCode(parseInt(oct, 8));
            i += 1 + oct.length;
          } else if (e === 'x') {
            const hex = /^[0-9a-fA-F]{1,2}/.exec(text.slice(i + 2))?.[0] ?? '';
            value += hex ? String.fromCharCode(parseInt(hex, 16)) : 'x';
            i += 2 + hex.length;
          } else if (e === 'u' || e === 'U') {
            const hex = (e === 'u' ? /^[0-9a-fA-F]{4}/ : /^[0-9a-fA-F]{8}/).exec(text.slice(i + 2))?.[0] ?? '';
            value += hex ? String.fromCodePoint(parseInt(hex, 16)) : e;
            i += 2 + hex.length;
          } else {
            value += ESCAPES[e] ?? e;
            i += 2;
          }
        } else {
          value += text[i];
          i += 1;
        }
      }
      if (i >= text.length) throw new Error('unterminated string');
      i += 1;
      // Adjacent strings are one value ("a" "b").
      const last = tokens.at(-1);
      if (last?.kind === 'string') last.value += value;
      else tokens.push({ kind: 'string', value });
    } else if ('{}<>[]:,;'.includes(c)) {
      tokens.push({ kind: 'punct', value: c });
      i += 1;
    } else {
      const word = /^[^\s{}<>[\]:,;"'#]+/.exec(text.slice(i))![0];
      tokens.push({ kind: 'word', value: word });
      i += word.length;
    }
  }
  return tokens;
}

/** Parses a text-format protobuf message. Throws on malformed input. */
export function parseTextProto(text: string): TextProto {
  const tokens = tokenize(text);
  let pos = 0;
  const next = () => tokens[pos++];
  const peek = () => tokens[pos];

  const value = (): string | TextProto => {
    const token = next();
    if (!token) throw new Error('missing value');
    if (token.kind === 'punct' && (token.value === '{' || token.value === '<')) return message(token.value === '{' ? '}' : '>');
    if (token.kind === 'punct') throw new Error(`unexpected ${token.value}`);
    return token.value;
  };

  const message = (end?: string): TextProto => {
    const out: TextProto = {};
    for (;;) {
      const token = next();
      if (!token) {
        if (end) throw new Error('unterminated message');
        return out;
      }
      if (token.kind === 'punct' && token.value === end) return out;
      if (token.kind === 'punct' && (token.value === ',' || token.value === ';')) continue;
      let name: string;
      if (token.kind === 'word') {
        name = token.value;
      } else if (token.kind === 'punct' && token.value === '[') {
        // Extension or Any type URL: [pkg.ext]
        name = '[';
        for (let t = next(); t && !(t.kind === 'punct' && t.value === ']'); t = next()) name += t.value;
        name += ']';
      } else {
        throw new Error(`unexpected ${token.value}`);
      }
      if (peek()?.kind === 'punct' && peek()!.value === ':') next();
      const values = (out[name] ??= []);
      if (peek()?.kind === 'punct' && peek()!.value === '[') {
        next();
        while (!(peek()?.kind === 'punct' && peek()!.value === ']')) {
          if (!peek()) throw new Error('unterminated list');
          values.push(value());
          if (peek()?.kind === 'punct' && peek()!.value === ',') next();
        }
        next();
      } else {
        values.push(value());
      }
    }
  };

  return message();
}

const isTrue = (value: string | TextProto | undefined) => typeof value === 'string' && /^(true|t|1)$/i.test(value);

/** One conversation's annotations file. */
export function parseAnnotations(text: string): AntigravityMark {
  const proto = parseTextProto(text);
  const view = proto.last_user_view_time?.at(-1);
  let viewedAt = 0;
  if (view && typeof view === 'object') {
    const seconds = Number(view.seconds?.at(-1) ?? 0);
    const nanos = Number(view.nanos?.at(-1) ?? 0);
    if (Number.isFinite(seconds) && Number.isFinite(nanos)) viewedAt = seconds * 1000 + nanos / 1e6;
  }
  const tags = (proto.tags ?? []).filter((t): t is string => typeof t === 'string');
  const proactive = tags.includes('proactive') && !tags.includes('proactive_acted');
  return {
    viewedAt,
    markedUnread: isTrue(proto.marked_as_unread?.at(-1)),
    hidden: isTrue(proto.archived?.at(-1)) || proactive,
  };
}

// ---------------------------------------------------------------------------
// Reading the marks
// ---------------------------------------------------------------------------

const ANTIGRAVITY_ROOT = join(homedir(), '.gemini', 'antigravity');

/**
 * Antigravity's marks, re-read only where its files changed. What the phone just told Antigravity
 * (`expect`) shows until the conversation's file changes, so a mark shows at once.
 */
export class AntigravityReadMarks {
  private readonly files = new Map<string, { stat: string; mark: AntigravityMark }>();
  private readonly expected = new Map<string, { stat: string; mark: AntigravityMark }>();
  private dbToken: string | undefined;
  private busy: ReadonlySet<string> = new Set();

  constructor(private readonly root = ANTIGRAVITY_ROOT) {}

  /** Undefined when Antigravity keeps no read state on this Mac (not installed, or too old). */
  current(): AntigravityMarks | undefined {
    const dir = join(this.root, 'annotations');
    let names: string[];
    try {
      names = readdirSync(dir).filter((name) => name.endsWith('.pbtxt'));
    } catch {
      return undefined;
    }
    const byId = new Map<string, AntigravityMark>();
    const changedAt = new Map<string, number>();
    const stats = new Map<string, string>();
    for (const name of names) {
      const id = name.slice(0, -'.pbtxt'.length);
      const path = join(dir, name);
      const stat = statToken([path]);
      stats.set(id, stat);
      let entry = this.files.get(id);
      if (entry?.stat !== stat) {
        try {
          const text = readFileSync(path, 'utf8');
          // Empty: being written right now. Keep what it said until it changes again.
          if (!text.trim() && entry) throw new Error('empty');
          entry = { stat, mark: parseAnnotations(text) };
          this.files.set(id, entry);
        } catch {
          if (!entry) continue;
        }
      }
      byId.set(id, entry.mark);
      changedAt.set(id, Number(stat.split(':')[0]));
    }
    for (const id of this.files.keys()) if (!stats.has(id)) this.files.delete(id);
    // What the phone just marked holds until Antigravity rewrites the file ('-': none yet).
    for (const [id, expected] of this.expected) {
      if ((stats.get(id) ?? '-') === expected.stat) byId.set(id, expected.mark);
      else this.expected.delete(id);
    }
    return { byId, changedAt, busy: this.busyConversations() };
  }

  /** What Antigravity was just told to record. Returns an undo for when it refused. */
  expect(conversationId: string, change: AnnotationChange): () => void {
    const stat = statToken([join(this.root, 'annotations', `${conversationId}.pbtxt`)]);
    const base = this.expected.get(conversationId)?.mark ?? this.files.get(conversationId)?.mark ?? NO_MARK;
    const entry = { stat, mark: applyChange(base, change) };
    this.expected.set(conversationId, entry);
    return () => {
      if (this.expected.get(conversationId) === entry) this.expected.delete(conversationId);
    };
  }

  private busyConversations(): ReadonlySet<string> {
    const db = join(this.root, 'conversation_summaries.db');
    const token = statToken([db, `${db}-wal`]);
    if (token === this.dbToken) return this.busy;
    const busy = new Set<string>();
    let handle: DatabaseSync | undefined;
    try {
      if (!existsSync(db)) throw new Error('no database');
      handle = new DatabaseSync(readOnlyDbUri(db), { readOnly: true });
      const rows = handle
        .prepare("select conversation_id from conversation_summaries where not_fully_idle in (1, '1', 'true')")
        .all() as { conversation_id: string }[];
      for (const row of rows) busy.add(row.conversation_id);
    } catch {
      // Missing or another schema: nothing counts as busy.
    } finally {
      handle?.close();
    }
    this.dbToken = token;
    this.busy = busy;
    return busy;
  }
}

// ---------------------------------------------------------------------------
// Marking
// ---------------------------------------------------------------------------

export class AntigravityMarkError extends Error {
  constructor(
    message: string,
    /**
     * `unavailable`: the app is not running or did not answer; `failing`: it failed on its side
     * (both: try again later); `not_found`: no such conversation; `failed`: it refused.
     */
    readonly reason: 'unavailable' | 'failing' | 'not_found' | 'failed',
  ) {
    super(message);
  }
}

/** Changes conversations' marks through the running app, the way its own conversation list does. */
export async function markAntigravity(
  conversationIds: string[],
  change: AnnotationChange,
  /** null: the app is not running. */
  hub: AntigravityHub | null = antigravityHub() ?? null,
  timeoutMs = 3_000,
): Promise<void> {
  if (!hub) throw new AntigravityMarkError('Antigravity is not running', 'unavailable');
  try {
    await hubRpc(
      hub,
      'UpdateConversationAnnotations',
      {
        cascadeIds: conversationIds,
        annotations: {
          ...(change.markedUnread !== undefined ? { markedAsUnread: change.markedUnread } : {}),
          ...(change.viewedAt !== undefined ? { lastUserViewTime: new Date(change.viewedAt).toISOString() } : {}),
        },
        mergeAnnotations: true,
      },
      timeoutMs,
    );
  } catch (err) {
    if (err instanceof HubRpcError) {
      if (err.status === 0) throw new AntigravityMarkError(err.message, 'unavailable');
      if (err.status >= 500) throw new AntigravityMarkError(err.message, 'failing');
      if (err.code === 'not_found') throw new AntigravityMarkError(err.message, 'not_found');
    }
    throw new AntigravityMarkError(err instanceof Error ? err.message : String(err), 'failed');
  }
}
