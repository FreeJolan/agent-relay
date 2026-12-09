/**
 * Turns a session's events into the rows the conversation screen shows, the way Orca's desktop chat
 * does (pure, so it is unit tested):
 *
 * - A turn starts at a user message. Once it is over, its work (tool calls, reasoning, in-between
 *   prose) folds behind a turn bar ("Worked for 1m 3s"); the user message, the final answer, notices
 *   and errors stay visible. The running turn never folds.
 * - Consecutive tool calls and finished reasoning form one tool run with a summary header
 *   ("Read 3 files and ran 2 commands"); a run of one call shows as that call's line.
 * - Questions and plans the agent submitted are rows of their own.
 */
import type { OutgoingImage, OutgoingMessage } from '@agent-relay/client';
import type { EventImage, SessionEvent, ToolDetail } from '@agent-relay/protocol';

export type ToolCategory = 'read' | 'search' | 'list' | 'shell' | 'edit' | 'web' | 'mcp' | 'agent' | 'todos' | 'other';

/** One tool call and its result (either may be missing at a window edge), or a reasoning step. */
export interface RunItem {
  key: string;
  call?: SessionEvent;
  result?: SessionEvent;
  thinking?: SessionEvent;
  /** Reasoning: how long it took (from the event before it; Claude writes each block when it ends). */
  durationMs?: number;
}

export type TurnState = 'live' | 'waiting' | 'done' | 'interrupted' | 'failed';

/** A message the phone sent that history does not show yet: what its row says about it. */
export type OutgoingState = Pick<OutgoingMessage, 'id' | 'state' | 'placement' | 'progress' | 'delivery' | 'error'>;

export type Row =
  | { type: 'user'; key: string; text?: string; images?: EventImage[]; ts?: number; outgoing?: OutgoingState; localImages?: OutgoingImage[] }
  | { type: 'turn'; key: string; turn: string; state: TurnState; startedAt?: number; endedAt?: number; folded: number; open: boolean }
  | { type: 'prose'; key: string; text: string; ts?: number; answer: boolean }
  | { type: 'thinking'; key: string; item: RunItem }
  | { type: 'tool'; key: string; item: RunItem; live: boolean }
  | { type: 'run'; key: string; items: RunItem[]; live: boolean; images: EventImage[] }
  | { type: 'ask'; key: string; item: RunItem }
  | { type: 'plan'; key: string; item: RunItem }
  | { type: 'notice'; key: string; notice: 'compacted' | 'interrupted'; text?: string }
  | { type: 'error'; key: string; text: string }
  | { type: 'system'; key: string; text: string }
  | { type: 'live'; key: string; label: LiveLabel }
  /** Files a finished turn changed, with line counts ("2 files changed +12 −3"). */
  | { type: 'files'; key: string; files: ChangedFile[] };

export interface ChangedFile {
  path: string;
  added: number;
  removed: number;
}

export type LiveLabel = { kind: 'thinking' } | { kind: 'working' } | { kind: 'waiting' } | { kind: 'tool'; item: RunItem };

const READ = new Set(['Read', 'read_file', 'view_file', 'view_file_outline', 'view_code_item', 'NotebookRead']);
const SEARCH = new Set(['Grep', 'Glob', 'grep_search', 'find_by_name', 'codebase_search', 'ToolSearch']);
const LIST = new Set(['LS', 'list_dir']);
const SHELL = new Set(['Bash', 'run_command', 'shell', 'exec_command', 'local_shell', 'BashOutput', 'Monitor']);
const EDIT = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'edit_file', 'write_file', 'write_to_file', 'replace_file_content', 'multi_replace_file_content', 'apply_patch']);
const WEB = new Set(['WebSearch', 'WebFetch', 'search_web', 'read_url_content', 'webview_browser', 'web_search']);
const AGENT = new Set(['Task', 'Agent', 'invoke_subagent', 'browser_subagent', 'SendMessage']);
const TODOS = new Set(['TodoWrite', 'update_steps', 'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet']);
const ASK = new Set(['AskUserQuestion', 'ask_question']);
const PLAN = new Set(['ExitPlanMode']);

export function toolCategory(name: string, detail?: ToolDetail): ToolCategory {
  switch (detail?.kind) {
    case 'read':
      return 'read';
    case 'search':
      return 'search';
    case 'shell':
      return 'shell';
    case 'edit':
      return 'edit';
    case 'web':
      return 'web';
    case 'agent':
      return 'agent';
    case 'todos':
    case 'task':
      return 'todos';
    case 'mcp':
      return 'mcp';
  }
  if (READ.has(name)) return 'read';
  if (SEARCH.has(name)) return 'search';
  if (LIST.has(name)) return 'list';
  if (SHELL.has(name)) return 'shell';
  if (EDIT.has(name)) return 'edit';
  if (WEB.has(name)) return 'web';
  if (AGENT.has(name)) return 'agent';
  if (TODOS.has(name)) return 'todos';
  if (name.startsWith('mcp__')) return 'mcp';
  return 'other';
}

/** Category counts in order of first use, for the run header sentence. */
export function runCategories(items: RunItem[]): { category: ToolCategory; count: number }[] {
  const counts = new Map<ToolCategory, number>();
  for (const item of items) {
    const tool = item.call?.tool ?? item.result?.tool;
    if (!tool) continue;
    const category = toolCategory(tool.name, item.call?.tool?.detail);
    counts.set(category, (counts.get(category) ?? 0) + 1);
  }
  return [...counts].map(([category, count]) => ({ category, count }));
}

export function itemFailed(item: RunItem): boolean {
  return item.result?.tool?.state === 'error';
}

/** Images of a run's results (screenshots, images a tool read), shown even when the run is folded. */
function runImages(items: RunItem[]): EventImage[] {
  return items.flatMap((item) => item.result?.images ?? []);
}

/** Stable keys from the event itself (seq, kind, and a counter for one line with several events). */
export function keyEvents(events: SessionEvent[]): { key: string; event: SessionEvent }[] {
  const seen = new Map<string, number>();
  return events.map((event) => {
    const base = `${event.seq}-${event.kind}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return { key: n ? `${base}-${n}` : base, event };
  });
}

interface Turn {
  key: string;
  user?: { key: string; event: SessionEvent };
  body: { key: string; event: SessionEvent }[];
}

function splitTurns(keyed: { key: string; event: SessionEvent }[]): Turn[] {
  const turns: Turn[] = [];
  let current: Turn | undefined;
  for (const entry of keyed) {
    if (entry.event.kind === 'user_msg') {
      current = { key: `turn-${entry.key}`, user: entry, body: [] };
      turns.push(current);
    } else {
      if (!current) {
        // Events before the first user message in the window (an older turn's tail).
        current = { key: `turn-${entry.key}`, body: [] };
        turns.push(current);
      }
      current.body.push(entry);
    }
  }
  return turns;
}

/** Rows of a turn's body, in order, with tool runs grouped. */
function bodyRows(body: { key: string; event: SessionEvent }[], live: boolean, startTs?: number): Row[] {
  const rows: Row[] = [];
  let run: RunItem[] = [];
  const byCall = new Map<string, RunItem>();
  // Antigravity results carry no call id: they answer the oldest call still without a result.
  const waiting: RunItem[] = [];

  const flush = () => {
    if (!run.length) return;
    const items = run;
    run = [];
    const tools = items.filter((i) => i.call || i.result);
    const key = items[0]!.key;
    if (!tools.length) {
      for (const item of items) rows.push({ type: 'thinking', key: item.key, item });
    } else if (items.length === 1) {
      rows.push({ type: 'tool', key, item: items[0]!, live: false });
    } else {
      rows.push({ type: 'run', key, items, live: false, images: runImages(items) });
    }
  };

  let previousTs: number | undefined = startTs;
  for (const { key, event } of body) {
    const eventTs = event.ts;
    switch (event.kind) {
      case 'tool_call': {
        const name = event.tool?.name ?? 'tool';
        const item: RunItem = { key, call: event };
        if (event.tool?.callId) byCall.set(event.tool.callId, item);
        else waiting.push(item);
        if (ASK.has(name) || PLAN.has(name)) {
          flush();
          rows.push({ type: ASK.has(name) ? 'ask' : 'plan', key, item });
        } else run.push(item);
        break;
      }
      case 'tool_result': {
        const callId = event.tool?.callId;
        const owner = callId ? byCall.get(callId) : waiting.shift();
        if (owner && !owner.result) owner.result = event;
        else run.push({ key, result: event });
        break;
      }
      case 'thinking': {
        const durationMs = event.ts !== undefined && previousTs !== undefined && event.ts > previousTs ? event.ts - previousTs : undefined;
        run.push({ key, thinking: event, ...(durationMs !== undefined ? { durationMs } : {}) });
        break;
      }
      case 'assistant_msg':
        flush();
        rows.push({ type: 'prose', key, text: event.text ?? '', ...(event.ts !== undefined ? { ts: event.ts } : {}), answer: false });
        break;
      case 'notice':
        flush();
        rows.push({ type: 'notice', key, notice: event.notice ?? 'interrupted', ...(event.text ? { text: event.text } : {}) });
        break;
      case 'error':
        flush();
        rows.push({ type: 'error', key, text: event.text ?? '' });
        break;
      default:
        if (event.text) {
          flush();
          rows.push({ type: 'system', key, text: event.text });
        }
    }
    if (eventTs !== undefined) previousTs = eventTs;
  }
  flush();
  if (live) {
    // The newest run is still going.
    const last = rows.at(-1);
    if (last && (last.type === 'run' || last.type === 'tool')) last.live = true;
  }
  return rows;
}

const VISIBLE_WHEN_FOLDED = new Set<Row['type']>(['notice', 'error', 'ask', 'plan']);

/**
 * Rows for the conversation, oldest first. `live`: the last turn is in progress — 'running', or
 * 'waiting' for the user (a question, a plan to approve); either way it does not fold. `open`: turn
 * keys the user expanded. `outgoing`: messages sent from the phone that history does not show yet,
 * at the end; one that starts a turn (the agent was idle) shows that turn at work once the Mac took
 * it, and the turn before it is over.
 */
export function buildRows(
  events: SessionEvent[],
  live: 'running' | 'waiting' | false,
  open: ReadonlySet<string>,
  outgoing: readonly OutgoingMessage[] = [],
): Row[] {
  const turns = splitTurns(keyEvents(events));
  const rows: Row[] = [];
  const pending = [...outgoing].sort((a, b) => a.createdAt - b.createdAt);
  const starting = pending.filter((m) => m.placement === 'turn' && m.state !== 'failed').at(-1);
  // The phone's message starts the next turn: the one before it is over.
  const lastLive = starting ? false : live;
  turns.forEach((turn, index) => {
    const isLive = lastLive !== false && index === turns.length - 1;
    if (turn.user) {
      const e = turn.user.event;
      rows.push({
        type: 'user',
        key: turn.user.key,
        ...(e.text ? { text: e.text } : {}),
        ...(e.images?.length ? { images: e.images } : {}),
        ...(e.ts !== undefined ? { ts: e.ts } : {}),
      });
    }
    const body = bodyRows(turn.body, isLive && lastLive === 'running', turn.user?.event.ts);
    const times = [turn.user?.event.ts, ...turn.body.map((b) => b.event.ts)].filter((ts): ts is number => ts !== undefined);
    const startedAt = times.length ? Math.min(...times) : undefined;
    const endedAt = times.length ? Math.max(...times) : undefined;

    if (isLive) {
      const state = lastLive === 'waiting' ? 'waiting' : 'live';
      if (turn.user) rows.push({ type: 'turn', key: `${turn.key}-bar`, turn: turn.key, state, ...(startedAt !== undefined ? { startedAt } : {}), folded: 0, open: true });
      rows.push(...body);
      const last = turn.body.at(-1)?.event;
      const lastRow = body.at(-1);
      const label: LiveLabel =
        lastLive === 'waiting'
          ? { kind: 'waiting' }
          : last?.kind === 'thinking'
          ? { kind: 'thinking' }
          : lastRow && (lastRow.type === 'tool' || lastRow.type === 'run') && last?.kind === 'tool_call'
            ? { kind: 'tool', item: lastRow.type === 'tool' ? lastRow.item : lastRow.items.at(-1)! }
            : { kind: 'working' };
      rows.push({ type: 'live', key: `${turn.key}-live`, label });
      return;
    }

    // A finished turn: the last prose is the answer; everything else but notices folds.
    let answerIndex = -1;
    for (let i = body.length - 1; i >= 0; i--) {
      if (body[i]!.type === 'prose') {
        answerIndex = i;
        break;
      }
    }
    if (answerIndex >= 0) {
      const answer = body[answerIndex]!;
      if (answer.type === 'prose') answer.answer = true;
    }
    const foldable = body.filter((row, i) => i !== answerIndex && !VISIBLE_WHEN_FOLDED.has(row.type));
    const state: TurnState = body.some((r) => r.type === 'error')
      ? 'failed'
      : body.some((r) => r.type === 'notice' && r.notice === 'interrupted')
        ? 'interrupted'
        : 'done';
    const isOpen = open.has(turn.key);
    // A turn bar only when there is work to fold, or something to say (a turn with a user message).
    if (turn.user || foldable.length) {
      rows.push({
        type: 'turn',
        key: `${turn.key}-bar`,
        turn: turn.key,
        state,
        ...(startedAt !== undefined ? { startedAt } : {}),
        ...(endedAt !== undefined ? { endedAt } : {}),
        folded: foldable.length,
        open: isOpen,
      });
    }
    rows.push(...(isOpen ? body : body.filter((row, i) => i === answerIndex || VISIBLE_WHEN_FOLDED.has(row.type))));
    const files = changedFiles(turn.body.map((b) => b.event));
    if (files.length) rows.push({ type: 'files', key: `${turn.key}-files`, files });
  });
  for (const message of pending) {
    const key = `out-${message.id}`;
    rows.push({
      type: 'user',
      key,
      ...(message.text ? { text: message.text } : {}),
      ...(message.images.length ? { localImages: message.images } : {}),
      outgoing: {
        id: message.id,
        state: message.state,
        placement: message.placement,
        ...(message.progress !== undefined ? { progress: message.progress } : {}),
        ...(message.delivery ? { delivery: message.delivery } : {}),
        ...(message.error ? { error: message.error } : {}),
      },
    });
    if (message === starting && message.state === 'sent') {
      rows.push({ type: 'turn', key: `${key}-bar`, turn: key, state: 'live', startedAt: message.sentAt ?? message.createdAt, folded: 0, open: true });
      rows.push({ type: 'live', key: `${key}-live`, label: { kind: 'working' } });
    }
  }
  return rows;
}

/** Files the edits of a turn changed (failed edits left out), in order of first change. */
export function changedFiles(events: SessionEvent[]): ChangedFile[] {
  const failed = new Set(events.filter((e) => e.kind === 'tool_result' && e.tool?.state === 'error' && e.tool.callId).map((e) => e.tool!.callId!));
  const files = new Map<string, ChangedFile>();
  for (const event of events) {
    const detail = event.kind === 'tool_call' ? event.tool?.detail : undefined;
    if (detail?.kind !== 'edit' || (event.tool?.callId && failed.has(event.tool.callId))) continue;
    const file = files.get(detail.path) ?? { path: detail.path, added: 0, removed: 0 };
    file.added += detail.added;
    file.removed += detail.removed;
    files.set(detail.path, file);
  }
  return [...files.values()];
}

/** "1m 3s", "12s", "1h 2m" (no seconds once it is over an hour). */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h) return `${h}h ${m}m`;
  if (m) return `${m}m ${s}s`;
  return `${s}s`;
}

/** Last path segment ("src/a/b.ts" → "b.ts"). */
export function basename(path: string): string {
  const clean = path.replace(/\/+$/, '');
  return clean.slice(clean.lastIndexOf('/') + 1) || clean;
}

export type TodoChange = { kind: 'started' | 'completed' | 'added' | 'removed' | 'reopened'; text: string };

/** What changed between two task lists (later TodoWrite calls show only this). Tasks match by text. */
export function todoChanges(before: { text: string; status: string }[], after: { text: string; status: string }[]): TodoChange[] {
  const changes: TodoChange[] = [];
  const old = new Map(before.map((item) => [item.text, item.status]));
  const next = new Set(after.map((item) => item.text));
  for (const item of after) {
    const status = old.get(item.text);
    if (status === undefined) changes.push({ kind: 'added', text: item.text });
    else if (status !== item.status) {
      changes.push({ kind: item.status === 'completed' ? 'completed' : item.status === 'in_progress' ? 'started' : 'reopened', text: item.text });
    }
  }
  for (const item of before) if (!next.has(item.text)) changes.push({ kind: 'removed', text: item.text });
  return changes;
}
