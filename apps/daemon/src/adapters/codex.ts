/**
 * Codex desktop app (read-only).
 *
 * - Threads: `~/.codex/session_index.jsonl`, one `{id, thread_name, updated_at}` line per rename/update
 *   (the last line for an id wins).
 * - History: `~/.codex/sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl`, append-only. `response_item`
 *   lines hold messages and tool calls, `event_msg` lines hold `task_started` / `task_complete`.
 *
 * Sending is not built: `codex queue` plus an app-server that loads the thread would work (see README).
 */
import { createReadStream, existsSync, openSync, readdirSync, readFileSync, readSync, closeSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';
import type { ImageRef, Session, SessionEvent } from '@agent-relay/protocol';
import { base64ImageSize, sizeFields } from '../image-size';
import type { ImageSource } from '../images';
import { LocalizedError, m, render, type Locale } from '../i18n';
import { clip, MAX_EVENT_TEXT, MAX_SUMMARY, statToken, type Adapter, type HistoryPage, type ReadOptions } from './types';

/** Threads shown: the most recently updated ones. */
const MAX_THREADS = 40;
/** A turn that started but never completed counts as running only if the file moved recently. */
const RUNNING_WINDOW_MS = 15 * 60_000;
const TAIL_BYTES = 512 * 1024;
const MAX_FILE_BYTES = 32 * 1024 * 1024;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface RolloutLine {
  timestamp?: string;
  type?: string;
  payload?: Record<string, unknown> & { type?: string };
}

/** Lines Codex adds to the first user message (instructions, environment): not something the user typed. */
const INJECTED = /^\s*(<environment_context>|<user_instructions>|<INSTRUCTIONS>|# AGENTS\.md instructions|<permissions instructions>|<turn_aborted>)/;

function texts(content: unknown, type: string): string[] {
  if (!Array.isArray(content)) return [];
  return content
    .filter((c): c is { type: string; text: string } => typeof c === 'object' && c !== null && (c as { type?: unknown }).type === type && typeof (c as { text?: unknown }).text === 'string')
    .map((c) => c.text);
}

/** The desktop composer stores some characters as HTML entities (`&#x9;` for a tab). */
export function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');
}

const oneLine = (text: string, max = 120) => {
  const line = text.split('\n').find((l) => l.trim())?.trim() ?? '';
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};
const shortPath = (path: string) => path.replace(/^\/Users\/[^/]+/, '~');

/** What a Codex tool call does, in one line (the command, the file, the title it gave itself…). */
export function codexToolSummary(name: string, payload: Record<string, unknown>): string | undefined {
  if (typeof payload.input === 'string') {
    // custom tools: apply_patch carries a patch, exec carries a script.
    const file = /^\*\*\* (?:Update|Add|Delete) File: (.+)$/m.exec(payload.input);
    if (file) return shortPath(file[1]!.trim());
    // exec scripts usually wrap one shell command: tools.exec_command({cmd: "…"}).
    const cmd = /\bcmd\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(payload.input);
    if (cmd) {
      try {
        return oneLine(JSON.parse(`"${cmd[1]}"`) as string) || undefined;
      } catch {
        return oneLine(cmd[1]!) || undefined;
      }
    }
    return oneLine(payload.input) || undefined;
  }
  let args: Record<string, unknown> = {};
  try {
    args = typeof payload.arguments === 'string' ? (JSON.parse(payload.arguments) as Record<string, unknown>) : {};
  } catch {
    return undefined;
  }
  const str = (key: string) => (typeof args[key] === 'string' && (args[key] as string).trim() ? (args[key] as string) : undefined);
  const command = Array.isArray(args.command) ? (args.command as unknown[]).map(String).join(' ') : (str('cmd') ?? str('command'));
  if (command) return oneLine(command.replace(/^(?:bash|zsh|sh) -l?c /, ''));
  const path = str('path') ?? str('file_path') ?? str('filePath');
  if (path) return shortPath(path);
  const pick = str('title') ?? str('query') ?? str('q') ?? str('url') ?? str('prompt');
  return pick ? oneLine(pick) : name === 'js' && str('code') ? oneLine(str('code')!) : undefined;
}

function outputText(output: unknown): string | undefined {
  if (typeof output === 'string') {
    // function_call_output is often JSON: {"output": "...", "metadata": {...}}.
    try {
      const parsed = JSON.parse(output) as { output?: unknown };
      if (typeof parsed?.output === 'string') return parsed.output;
    } catch {
      // plain text
    }
    return output;
  }
  const parts = texts(output, 'input_text');
  return parts.length ? parts.join('\n') : undefined;
}

/** Rollout lines → phone events. `seq` is the line number, stable because the file is append-only. */
export function rolloutToEvents(sessionId: string, lines: { seq: number; line: RolloutLine }[], locale: Locale = 'en'): SessionEvent[] {
  const events: SessionEvent[] = [];
  const toolNames = new Map<string, string>();
  for (const { seq, line } of lines) {
    const p = line.payload;
    if (!p) continue;
    const ts = line.timestamp ? Date.parse(line.timestamp) : Number.NaN;
    const base = { sessionId, seq, ...(Number.isNaN(ts) ? {} : { ts }) };
    if (line.type === 'response_item') {
      if (p.type === 'message' && p.role === 'user') {
        const typed = texts(p.content, 'input_text').filter((t) => !INJECTED.test(t));
        const text = clip(decodeEntities(typed.join('\n')), MAX_EVENT_TEXT);
        // Pasted images are data URLs in the message: `<line>.<content index>`.
        const images = Array.isArray(p.content)
          ? (p.content as { type?: string; image_url?: unknown }[]).flatMap((c, i) =>
              c?.type === 'input_image' && typeof c.image_url === 'string' && c.image_url.startsWith('data:image/')
                ? [{ id: `${seq}.${i}`, ...sizeFields(base64ImageSize(c.image_url.slice(c.image_url.indexOf(',') + 1))) }]
                : [],
            )
          : [];
        if (text || images.length) events.push({ ...base, kind: 'user_msg', ...(text ? { text } : {}), ...(images.length ? { images } : {}) });
      } else if (p.type === 'message' && p.role === 'assistant') {
        const text = clip(texts(p.content, 'output_text').join('\n'), MAX_EVENT_TEXT);
        if (text) events.push({ ...base, kind: 'assistant_msg', text });
      } else if (p.type === 'function_call' || p.type === 'custom_tool_call') {
        const name = typeof p.name === 'string' ? p.name : 'tool';
        if (typeof p.call_id === 'string') toolNames.set(p.call_id, name);
        const summary = codexToolSummary(name, p);
        events.push({ ...base, kind: 'tool_call', tool: { name, ...(summary ? { summary } : {}) } });
      } else if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
        const name = (typeof p.call_id === 'string' && toolNames.get(p.call_id)) || (typeof p.name === 'string' ? p.name : 'tool');
        const text = clip(outputText(p.output), 500);
        events.push({ ...base, kind: 'tool_result', ...(text ? { text } : {}), tool: { name, state: 'done' } });
      }
    } else if (line.type === 'event_msg' && p.type === 'error' && typeof p.message === 'string') {
      events.push({ ...base, kind: 'error', text: clip(p.message, MAX_EVENT_TEXT)! });
    } else if (line.type === 'event_msg' && p.type === 'turn_aborted') {
      events.push({ ...base, kind: 'system_msg', text: render(locale, m('history.interrupted')) });
    }
  }
  return events;
}

function parseLines(text: string, firstSeq: number): { seq: number; line: RolloutLine }[] {
  const out: { seq: number; line: RolloutLine }[] = [];
  text.split('\n').forEach((raw, i) => {
    if (!raw.trim()) return;
    try {
      out.push({ seq: firstSeq + i, line: JSON.parse(raw) as RolloutLine });
    } catch {
      // partial line while Codex is writing
    }
  });
  return out;
}

function readSlice(path: string, start: number, length: number): string {
  const fd = openSync(path, 'r');
  try {
    const buf = Buffer.alloc(length);
    const n = readSync(fd, buf, 0, length, start);
    return buf.subarray(0, n).toString('utf8');
  } finally {
    closeSync(fd);
  }
}

interface ThreadInfo {
  mtimeMs: number;
  size: number;
  cwd?: string;
  running: boolean;
  summary?: string;
}

export class CodexAdapter implements Adapter {
  readonly source = 'codex' as const;
  private paths = new Map<string, string>();
  private pathsScannedAt = 0;
  private info = new Map<string, ThreadInfo>();
  private shown: string[] = [];

  constructor(private readonly root = join(homedir(), '.codex')) {}

  private get indexPath() {
    return join(this.root, 'session_index.jsonl');
  }

  async available(): Promise<boolean> {
    return existsSync(this.indexPath);
  }

  /** The index plus the rollout files of the threads on screen (they grow while Codex works). */
  changeToken(): string {
    return statToken([this.indexPath, ...this.shown.map((id) => this.paths.get(id) ?? '')]);
  }

  historyToken(nativeId: string): string | undefined {
    const path = this.rolloutPath(nativeId);
    return path ? statToken([path]) : undefined;
  }

  workspacePath(nativeId: string): string | undefined {
    return this.info.get(nativeId)?.cwd;
  }

  /** id → rollout path, by walking sessions/YYYY/MM/DD. Rescanned at most once a minute or on a miss. */
  private rolloutPath(id: string): string | undefined {
    if (!ID.test(id)) return undefined;
    const known = this.paths.get(id);
    if (known && existsSync(known)) return known;
    if (Date.now() - this.pathsScannedAt > 60_000 || !known) this.scan();
    return this.paths.get(id);
  }

  private scan(): void {
    this.pathsScannedAt = Date.now();
    const base = join(this.root, 'sessions');
    if (!existsSync(base)) return;
    const dirs = (dir: string) =>
      readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => join(dir, d.name));
    for (const year of dirs(base)) {
      for (const month of dirs(year)) {
        for (const day of dirs(month)) {
          for (const file of readdirSync(day)) {
            const m = /^rollout-.*-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i.exec(file);
            if (m) this.paths.set(m[1]!.toLowerCase(), join(day, file));
          }
        }
      }
    }
  }

  private threadInfo(id: string, path: string): ThreadInfo {
    const st = statSync(path);
    const cached = this.info.get(id);
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) return cached;
    let cwd = cached?.cwd;
    if (!cwd) {
      const head = parseLines(readSlice(path, 0, Math.min(st.size, 64 * 1024)).split('\n')[0] ?? '', 0)[0]?.line;
      const meta = head?.type === 'session_meta' ? head.payload : undefined;
      if (typeof meta?.cwd === 'string') cwd = meta.cwd;
    }
    const start = Math.max(0, st.size - TAIL_BYTES);
    const tail = parseLines(readSlice(path, start, st.size - start), 0);
    let running = false;
    let summary: string | undefined;
    for (const { line } of tail) {
      const p = line.payload;
      if (line.type === 'event_msg' && p?.type === 'task_started') running = true;
      if (line.type === 'event_msg' && (p?.type === 'task_complete' || p?.type === 'turn_aborted')) running = false;
      if (line.type === 'response_item' && p?.type === 'message' && p.role === 'assistant') {
        summary = texts(p.content, 'output_text').join('\n') || summary;
      }
    }
    const info: ThreadInfo = {
      mtimeMs: st.mtimeMs,
      size: st.size,
      ...(cwd ? { cwd } : {}),
      running: running && Date.now() - st.mtimeMs < RUNNING_WINDOW_MS,
      ...(summary ? { summary: clip(summary, MAX_SUMMARY)! } : {}),
    };
    this.info.set(id, info);
    return info;
  }

  async listSessions(): Promise<Session[]> {
    if (!existsSync(this.indexPath)) return [];
    const threads = new Map<string, { title: string; updatedAt: number }>();
    for (const raw of readFileSync(this.indexPath, 'utf8').split('\n')) {
      if (!raw.trim()) continue;
      try {
        const entry = JSON.parse(raw) as { id?: string; thread_name?: string; updated_at?: string };
        if (!entry.id || !ID.test(entry.id)) continue;
        const updatedAt = entry.updated_at ? Date.parse(entry.updated_at) : 0;
        threads.set(entry.id.toLowerCase(), { title: entry.thread_name?.trim() || 'Codex thread', updatedAt: Number.isNaN(updatedAt) ? 0 : updatedAt });
      } catch {
        // skip a broken line
      }
    }
    const recent = [...threads.entries()].sort((a, b) => b[1].updatedAt - a[1].updatedAt).slice(0, MAX_THREADS);
    const sessions: Session[] = [];
    const shown: string[] = [];
    for (const [id, thread] of recent) {
      const path = this.rolloutPath(id);
      if (!path) continue; // archived or deleted
      let info: ThreadInfo;
      try {
        info = this.threadInfo(id, path);
      } catch {
        continue;
      }
      shown.push(id);
      sessions.push({
        id: `codex:${id}`,
        source: 'codex',
        agent: 'codex',
        surface: 'chat',
        title: thread.title,
        ...(info.cwd ? { project: basename(info.cwd) } : {}),
        status: info.running ? 'running' : 'idle',
        lastActivityAt: Math.max(thread.updatedAt, info.mtimeMs),
        ...(info.summary ? { summary: info.summary } : {}),
      });
    }
    this.shown = shown;
    return sessions;
  }

  /** The image behind an `EventImage.id` (`<line>.<content index>`) of a thread. */
  async imageSource(nativeId: string, ref: ImageRef): Promise<ImageSource> {
    const path = this.rolloutPath(nativeId);
    const match = 'id' in ref ? /^(\d+)\.(\d+)$/.exec(ref.id) : null;
    if (!path || !match) throw new LocalizedError(m('error.imageNotFound'));
    const lineNo = Number(match[1]);
    const lines = createInterface({ input: createReadStream(path, { encoding: 'utf8' }), crlfDelay: Infinity });
    let n = 0;
    for await (const raw of lines) {
      if (n++ !== lineNo) continue;
      lines.close();
      const content = (JSON.parse(raw) as RolloutLine).payload?.content;
      const item = Array.isArray(content) ? (content[Number(match[2])] as { type?: string; image_url?: unknown } | undefined) : undefined;
      const url = item?.type === 'input_image' && typeof item.image_url === 'string' ? item.image_url : '';
      const data = /^data:(image\/[a-z+.-]+);base64,(.*)$/s.exec(url);
      if (!data) break;
      return { data: Buffer.from(data[2]!, 'base64'), mediaType: data[1]! };
    }
    throw new LocalizedError(m('error.imageNotFound'));
  }

  async readSession(nativeId: string, { limit, before, locale }: ReadOptions): Promise<HistoryPage> {
    const path = this.rolloutPath(nativeId);
    if (!path) throw new LocalizedError(m('error.codexNoTranscript'));
    const st = statSync(path);
    // Line numbers must stay stable, so read from the start; very large files keep only the newest part.
    const start = Math.max(0, st.size - MAX_FILE_BYTES);
    let text = readSlice(path, start, st.size - start);
    let firstSeq = 0;
    if (start > 0) {
      // Count the skipped lines so seq stays the real line number.
      const skipped = readSlice(path, 0, start);
      firstSeq = skipped.split('\n').length - 1;
      text = text.slice(text.indexOf('\n') + 1);
      firstSeq += 1;
    }
    const all = rolloutToEvents(`codex:${nativeId}`, parseLines(text, firstSeq), locale);
    const older = before === undefined ? all : all.filter((e) => e.seq < before);
    const events = older.slice(-limit);
    return { events, hasMore: older.length > events.length, stable: true };
  }
}
