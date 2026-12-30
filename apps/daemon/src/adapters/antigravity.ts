/**
 * Antigravity adapter: desktop and CLI conversations, read from local data only.
 *
 * - Session list: `~/.gemini/antigravity/conversation_summaries.db` (SQLite), opened read-only.
 *   While Antigravity has it open in WAL mode, recent rows live only in the `-wal` file, so it is
 *   read as a normal reader (WAL readers never block the writer); otherwise immutable, so a read
 *   never takes a lock Antigravity would wait on.
 * - History: `brain/<id>/.system_generated/logs/transcript.jsonl` under the app's own data
 *   directory. The desktop app and CLI share the index but write separate transcripts.
 */
import { open, stat } from 'node:fs/promises';
import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { EventImage, ImageRef, Session, SessionEvent, SessionStatus } from '@agent-relay/protocol';
import { fileImageSize, sizeFields } from '../image-size';
import { LocalizedError, m } from '../i18n';
import { resolveLinkedImage, type ImageSource } from '../images';
import { antigravityToolDetail } from './tool-detail';
import { clip, MAX_EVENT_TEXT, MAX_SUMMARY, readOnlyDbUri, statToken, type Adapter, type HistoryPage, type ReadOptions } from './types';

export interface SummaryRow {
  conversation_id: string;
  title: string;
  last_modified_time: string;
  workspace_uris: string;
  status: string;
  app_data_dir?: string | null;
  step_count?: number | null;
}

/** One line of transcript.jsonl (fields we use). */
export interface TranscriptStep {
  step_index?: number;
  type?: string;
  source?: string;
  status?: string;
  created_at?: string;
  content?: string;
  error?: string;
  tool_calls?: { name?: string; args?: unknown }[];
  /** PLANNER_RESPONSE: the model's reasoning, and which model answered ("gemini-4-neon-medium"). */
  thinking?: string;
  model?: string;
  /** Images of the step (user uploads, browser screenshots) as file URIs or paths. */
  media?: { mime_type?: string; uri?: string }[];
}

export function antigravityStatus(status: string): SessionStatus {
  if (status.includes('RUNNING')) return 'running';
  if (status.includes('ERROR')) return 'error';
  if (status.includes('WAIT')) return 'waiting_desktop';
  return 'idle';
}

/** `2026-12-07 07:29:47.384354+00:00` -> epoch ms (Date.parse rejects the space and microseconds). */
export function parseSqlTime(value: string): number {
  const iso = value.replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1');
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? 0 : ms;
}

function workspaceName(uris: string): string | undefined {
  const first = uris
    .split(/[\s,]+/)
    .map((u) => u.replace(/^\[?"?|"?\]?$/g, ''))
    .find(Boolean);
  if (!first) return undefined;
  return decodeURIComponent(first.replace(/\/+$/, '').split('/').pop() ?? '') || undefined;
}

/**
 * USER_INPUT content wraps what the user typed in <USER_REQUEST> and appends
 * <ADDITIONAL_METADATA> (local time etc.). Show only what the user typed.
 */
export function userText(content: string | undefined): string | undefined {
  if (!content) return undefined;
  const request = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/.exec(content);
  const text = (request ? request[1]! : content).replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, '').trim();
  return text || undefined;
}

/** Tool arguments are JSON-encoded strings (`{"Path": "\"/a/b\""}`); decode one value. */
function argValue(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

const oneLine = (text: string, max = 120) => {
  const line = text.split('\n').find((l) => l.trim())?.trim() ?? '';
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};
const shortPath = (path: string) => path.replace(/^\/Users\/[^/]+/, '~').replace(/^~\/\.gemini\/antigravity(?:-cli)?\/brain\/[0-9a-f-]{36}\//, '');

/** Tool arguments with their JSON-encoded values decoded. */
function parsedArgs(rawArgs: object): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rawArgs as Record<string, unknown>)) args[key] = argValue(value);
  return args;
}

/** One line describing what a tool call does: the command, file, query… (like Claude's tool rows). */
export function antigravityToolSummary(name: string, rawArgs: unknown): string | undefined {
  if (!rawArgs || typeof rawArgs !== 'object') return undefined;
  const args = parsedArgs(rawArgs);
  const str = (key: string) => (typeof args[key] === 'string' && (args[key] as string).trim() ? (args[key] as string) : undefined);
  if (name === 'run_command' && str('CommandLine')) return oneLine(str('CommandLine')!);
  const path = str('Path') ?? str('AbsolutePath') ?? str('TargetFile') ?? str('File');
  if (path) return shortPath(path);
  const pick =
    str('toolSummary') ?? str('query') ?? str('Query') ?? str('focus') ?? str('intention') ?? str('ImageName') ?? str('Message') ?? str('Prompt') ?? str('Action') ?? str('Url') ?? str('URL');
  if (pick) return oneLine(pick);
  if (Array.isArray(args.questions)) {
    const first = (args.questions as { question?: unknown }[])[0]?.question;
    if (typeof first === 'string') return oneLine(first);
  }
  return undefined;
}

/** Command results repeat "Created At / Completed At" lines and spinner frames; they say nothing on a phone. */
function cleanResult(text: string | undefined): string | undefined {
  const cleaned = text
    ?.split('\n')
    .filter((line) => !/^\s*(Created|Completed) At:/.test(line))
    .join('\n')
    .replace(/(?:[\u2800-\u28ff]\s*){3,}/g, '') // CLI spinner frames (⣾⣽⣻…)
    .trim();
  return cleaned || undefined;
}

/** `EventImage.id` of a step's image: `<step index>.<media index>`. */
function stepImages(step: TranscriptStep): EventImage[] | undefined {
  const images = (step.media ?? []).flatMap((media, i) =>
    media.uri && (media.mime_type ?? '').startsWith('image/') && step.step_index !== undefined
      ? [{ id: `${step.step_index}.${i}`, ...(isAbsolute(mediaPath(media.uri)) ? sizeFields(fileImageSize(mediaPath(media.uri))) : {}) }]
      : [],
  );
  return images.length ? images : undefined;
}

/** A `file://` URI or a plain path, as a path. */
export function mediaPath(uri: string): string {
  if (!/^file:\/\//i.test(uri)) return uri;
  try {
    return decodeURIComponent(uri.replace(/^file:\/\//i, ''));
  } catch {
    return uri.replace(/^file:\/\//i, '');
  }
}

export function stepsToEvents(sessionId: string, steps: TranscriptStep[]): SessionEvent[] {
  const events: SessionEvent[] = [];
  for (const step of steps) {
    const seq = step.step_index ?? events.length;
    const ts = step.created_at ? Date.parse(step.created_at) : Number.NaN;
    const base = { sessionId, seq, ...(Number.isNaN(ts) ? {} : { ts }) };
    const text = clip(step.content, MAX_EVENT_TEXT);
    switch (step.type) {
      case 'USER_INPUT': {
        const typed = clip(userText(step.content), MAX_EVENT_TEXT);
        const images = stepImages(step);
        events.push({ ...base, kind: 'user_msg', ...(typed ? { text: typed } : {}), ...(images ? { images } : {}) });
        break;
      }
      case 'PLANNER_RESPONSE': {
        const thinking = clip(step.thinking, MAX_EVENT_TEXT);
        if (thinking) events.push({ ...base, kind: 'thinking', text: thinking });
        if (text) events.push({ ...base, kind: 'assistant_msg', text });
        for (const call of step.tool_calls ?? []) {
          const name = call.name ?? 'tool';
          const summary = antigravityToolSummary(name, call.args);
          const detail = call.args && typeof call.args === 'object' ? antigravityToolDetail(name, parsedArgs(call.args)) : undefined;
          events.push({ ...base, kind: 'tool_call', tool: { name, ...(summary ? { summary } : {}), ...(detail ? { detail } : {}) } });
        }
        break;
      }
      case 'GENERIC': {
        const result = cleanResult(text);
        const images = stepImages(step);
        events.push({
          ...base,
          kind: 'tool_result',
          ...(result ? { text: clip(result, 500) } : {}),
          ...(step.status ? { tool: { name: 'step', state: step.status.toLowerCase() } } : {}),
          ...(images ? { images } : {}),
        });
        break;
      }
      case 'ERROR_MESSAGE': {
        const message = clip(step.error ?? step.content, MAX_EVENT_TEXT);
        events.push({ ...base, kind: 'error', ...(message ? { text: message } : {}) });
        break;
      }
      default:
        events.push({ ...base, kind: 'system_msg', ...(text ? { text } : {}) });
    }
  }
  return events;
}

/** Reads at most `bytes` from the end of a file and returns its complete lines. */
async function readTailLines(path: string, bytes: number): Promise<string[]> {
  const handle = await open(path, 'r');
  try {
    const { size } = await handle.stat();
    const start = Math.max(0, size - bytes);
    const buffer = Buffer.alloc(size - start);
    await handle.read(buffer, 0, buffer.length, start);
    const lines = buffer.toString('utf8').split('\n');
    if (start > 0) lines.shift(); // first line is partial
    return lines.filter((line) => line.trim().length > 0);
  } finally {
    await handle.close();
  }
}

/**
 * Transcript lines can carry raw control characters inside strings (seen in
 * M0), which strict JSON rejects. Retry with them escaped before giving up.
 */
export function parseSteps(lines: string[]): TranscriptStep[] {
  const steps: TranscriptStep[] = [];
  for (const line of lines) {
    try {
      steps.push(JSON.parse(line) as TranscriptStep);
    } catch {
      try {
        const escaped = line.replace(/[\u0000-\u001f]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
        steps.push(JSON.parse(escaped) as TranscriptStep);
      } catch {
        // A line being written right now, or an unknown format: skip it.
      }
    }
  }
  return steps;
}

/** How to open the summaries database (see readOnlyDbUri: a new conversation can sit in the WAL for hours). */
export const summaryDbUri = readOnlyDbUri;

export class AntigravityAdapter implements Adapter {
  readonly source = 'antigravity' as const;
  private readonly summaryCache = new Map<string, { mtimeMs: number; summary: string | undefined }>();
  private readonly storage = new Map<string, { dir: string; empty: boolean }>();
  private indexToken?: string;

  constructor(private readonly root = join(homedir(), '.gemini', 'antigravity')) {}

  private get dbPath() {
    return join(this.root, 'conversation_summaries.db');
  }

  private transcriptPath(conversationId: string) {
    return join(this.artifactsDir(conversationId), '.system_generated', 'logs', 'transcript.jsonl');
  }

  configured(): boolean {
    return Boolean(statSync(this.root, { throwIfNoEntry: false }));
  }

  async available(): Promise<boolean> {
    return existsSync(this.dbPath);
  }

  changeToken(): string {
    return statToken([this.dbPath, `${this.dbPath}-wal`]);
  }

  historyToken(conversationId: string): string {
    return statToken([this.transcriptPath(conversationId)]);
  }

  /** Antigravity's own documents for a conversation (task.md, implementation_plan.md, walkthrough.md…). */
  artifactsDir(conversationId: string): string {
    // A phone can reopen a conversation before it has requested the session list.
    if (!this.storage.has(conversationId) && this.indexToken !== this.changeToken() && existsSync(this.dbPath)) {
      try {
        this.loadSummaries();
      } catch {
        // Desktop transcripts can still be read if the index is unavailable.
      }
    }
    return this.storage.get(conversationId)?.dir ?? join(this.root, 'brain', conversationId);
  }

  private loadSummaries(): SummaryRow[] {
    const token = this.changeToken();
    const db = new DatabaseSync(summaryDbUri(this.dbPath), { readOnly: true });
    try {
      // Older desktop databases don't have the CLI or step count columns.
      const columns = db.prepare('pragma table_info(conversation_summaries)').all().map((c) => c.name);
      const fields = ['conversation_id', 'title', 'last_modified_time', 'workspace_uris', 'status'];
      if (columns.includes('app_data_dir')) fields.push('app_data_dir');
      if (columns.includes('step_count')) fields.push('step_count');
      const rows = db
        .prepare(
          `select ${fields.join(', ')}
             from conversation_summaries
            where nesting_depth = 0 and killed = 0
            order by last_modified_time desc`,
        )
        .all() as unknown as SummaryRow[];
      this.storage.clear();
      for (const row of rows) {
        // Only the known CLI value selects a sibling directory.
        const root = row.app_data_dir === 'antigravity-cli' ? join(dirname(this.root), 'antigravity-cli') : this.root;
        this.storage.set(row.conversation_id, { dir: join(root, 'brain', row.conversation_id), empty: row.step_count === 0 });
      }
      this.indexToken = token;
      return rows;
    } finally {
      db.close();
    }
  }

  async listSessions(): Promise<Session[]> {
    if (!this.configured()) return [];
    return Promise.all(this.loadSummaries().map((row) => this.rowToSession(row)));
  }

  private async rowToSession(row: SummaryRow): Promise<Session> {
    const project = workspaceName(row.workspace_uris);
    const summary = await this.latestReply(row.conversation_id);
    return {
      id: `antigravity:${row.conversation_id}`,
      source: 'antigravity',
      agent: 'antigravity',
      surface: 'chat',
      canSend: true,
      title: row.title.trim() || '(untitled)',
      ...(project ? { project } : {}),
      status: antigravityStatus(row.status),
      lastActivityAt: parseSqlTime(row.last_modified_time),
      ...(summary ? { summary } : {}),
    };
  }

  /** Latest assistant text from the transcript tail, cached by file mtime. */
  private async latestReply(conversationId: string): Promise<string | undefined> {
    const path = this.transcriptPath(conversationId);
    let mtimeMs: number;
    try {
      mtimeMs = (await stat(path)).mtimeMs;
    } catch {
      return undefined;
    }
    const cached = this.summaryCache.get(path);
    if (cached?.mtimeMs === mtimeMs) return cached.summary;
    const steps = parseSteps(await readTailLines(path, 64 * 1024));
    const reply = steps.reverse().find((s) => s.type === 'PLANNER_RESPONSE' && s.content?.trim());
    const summary = clip(reply?.content, MAX_SUMMARY);
    this.summaryCache.set(path, { mtimeMs, summary });
    return summary;
  }

  async readSession(nativeId: string, { limit, before }: ReadOptions): Promise<HistoryPage> {
    if (!/^[0-9a-f-]{36}$/i.test(nativeId)) throw new Error(`invalid conversation id: ${nativeId}`);
    // Transcripts are small (steps, not tokens); a page reaches back as far as needed.
    let lines: string[];
    try {
      lines = await readTailLines(this.transcriptPath(nativeId), before === undefined ? 2 * 1024 * 1024 : 32 * 1024 * 1024);
    } catch (error) {
      // A new conversation has no transcript until its first step is written.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || !this.storage.get(nativeId)?.empty) throw error;
      return { events: [], hasMore: false, stable: true };
    }
    let steps = parseSteps(lines);
    if (before !== undefined) steps = steps.filter((s) => (s.step_index ?? 0) < before);
    const page = steps.slice(-limit);
    return { events: stepsToEvents(`antigravity:${nativeId}`, page), hasMore: steps.length > page.length, stable: true };
  }

  /** The model that wrote the conversation's latest reply ("gemini-4-neon-medium"). */
  async lastModel(conversationId: string): Promise<string | undefined> {
    if (!/^[0-9a-f-]{36}$/i.test(conversationId)) return undefined;
    try {
      const steps = parseSteps(await readTailLines(this.transcriptPath(conversationId), 256 * 1024));
      return steps.reverse().find((s) => s.type === 'PLANNER_RESPONSE' && s.model)?.model;
    } catch {
      return undefined;
    }
  }

  /**
   * The image behind an `EventImage.id` (`<step>.<media>`) or a linked image file. Only files inside the
   * conversation's own folder are served.
   */
  async imageSource(nativeId: string, ref: ImageRef): Promise<ImageSource> {
    if (!/^[0-9a-f-]{36}$/i.test(nativeId)) throw new LocalizedError(m('error.imageNotFound'));
    const dir = this.artifactsDir(nativeId);
    if ('path' in ref) return { file: resolveLinkedImage(ref.path, [dir]) };
    const match = /^(\d+)\.(\d+)$/.exec(ref.id);
    if (!match) throw new LocalizedError(m('error.imageNotFound'));
    const stepIndex = Number(match[1]);
    const steps = parseSteps(await readTailLines(this.transcriptPath(nativeId), 32 * 1024 * 1024));
    const media = steps.find((s) => s.step_index === stepIndex)?.media?.[Number(match[2])];
    if (!media?.uri) throw new LocalizedError(m('error.imageNotFound'));
    return { file: resolveLinkedImage(mediaPath(media.uri), [dir]) };
  }

}
