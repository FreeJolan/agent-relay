/**
 * Claude Code transcripts (~/.claude/projects/<cwd>/<sessionId>.jsonl) for
 * Orca-hosted Claude sessions: full history with tool inputs, results and
 * timestamps, beyond the 100 newest entries `orca agent read` returns.
 *
 * Orca maps its session id to the Claude session id in
 * ~/Library/Application Support/orca/agent-session-domain.db (Orca >= 1.4.29x;
 * older builds used agent-session-journal.db).
 *
 * Event `seq` is the byte offset of the line in the transcript: stable, so the
 * phone can merge pages and ask for older ones with `before`.
 */
import { existsSync, readdirSync } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { EventImage, SessionEvent } from '@agent-relay/protocol';
import { base64ImageSize, sizeFields } from '../image-size';
import { LocalizedError, m, render, type Locale } from '../i18n';
import { readLineAt, type ImageSource } from '../images';
import { claudeToolDetail } from './tool-detail';
import { clip, MAX_EVENT_TEXT, readOnlyDbUri } from './types';

const ORCA_DATA = join(homedir(), 'Library', 'Application Support', 'orca');
const ORCA_DBS = ['agent-session-domain.db', 'agent-session-journal.db'].map((f) => join(ORCA_DATA, f));
const UUID = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;

export interface ClaudeLink {
  transcriptPath: string;
  /** Worktree / folder the session runs in, when Orca records it. */
  workspacePath?: string;
}

interface OrcaRecord {
  providerHandleChain?: { linkId?: string; handle?: { sessionId?: string; nativeId?: string } }[];
  location?: { workspaceId?: string };
  /** e.g. { variable: 'CLAUDE_CONFIG_DIR', path: '/Users/me/.claude' } */
  accountHome?: { variable?: string; path?: string } | string;
  provider?: string;
}

const linkCache = new Map<string, ClaudeLink | null>();

function readRecord(orcaSessionId: string): OrcaRecord | undefined {
  for (const path of ORCA_DBS) {
    if (!existsSync(path)) continue;
    let db: DatabaseSync | undefined;
    try {
      db = new DatabaseSync(readOnlyDbUri(path), { readOnly: true });
      const row = db.prepare('select record_json from agent_session_records where session_id = ?').get(orcaSessionId) as
        | { record_json: string }
        | undefined;
      if (row) return JSON.parse(row.record_json) as OrcaRecord;
    } catch {
      // unreadable or schema changed: try the next database
    } finally {
      db?.close();
    }
  }
  return undefined;
}

function findTranscript(claudeSessionId: string, accountHome: OrcaRecord['accountHome']): string | undefined {
  const configDir = typeof accountHome === 'string' ? accountHome : accountHome?.path;
  const roots = [join(homedir(), '.claude', 'projects')];
  if (configDir) roots.unshift(join(configDir, 'projects'));
  for (const root of roots) {
    if (!existsSync(root)) continue;
    for (const dir of readdirSync(root)) {
      const candidate = join(root, dir, `${claudeSessionId}.jsonl`);
      if (existsSync(candidate)) return candidate;
    }
  }
  return undefined;
}

/** Finds the Claude transcript behind an Orca session (cached; null = not a Claude session we can map). */
export function claudeLink(orcaSessionId: string): ClaudeLink | undefined {
  const cached = linkCache.get(orcaSessionId);
  if (cached !== undefined) return cached ?? undefined;
  const record = readRecord(orcaSessionId);
  const chain = record?.providerHandleChain ?? [];
  const last = chain[chain.length - 1];
  const nativeId = last?.handle?.sessionId ?? last?.handle?.nativeId ?? UUID.exec(last?.linkId ?? '')?.[1];
  const transcriptPath = nativeId ? findTranscript(nativeId, record?.accountHome) : undefined;
  const workspacePath = record?.location?.workspaceId?.split('::')[1];
  const link = transcriptPath ? { transcriptPath, ...(workspacePath ? { workspacePath } : {}) } : null;
  // Do not cache misses forever: a new session's transcript appears after its first turn.
  if (link) linkCache.set(orcaSessionId, link);
  return link ?? undefined;
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

interface Block {
  type?: string;
  text?: string;
  name?: string;
  id?: string;
  input?: Record<string, unknown>;
  source?: { type?: string; media_type?: string; data?: string };
  tool_use_id?: string;
  content?: unknown;
  is_error?: boolean;
}

interface Entry {
  type?: string;
  subtype?: string;
  isMeta?: boolean;
  isSidechain?: boolean;
  isCompactSummary?: boolean;
  timestamp?: string;
  message?: { role?: string; content?: string | Block[] };
  attachment?: { type?: string; prompt?: unknown };
  compactMetadata?: { preTokens?: number };
}

const str = (v: unknown) => (typeof v === 'string' ? v : undefined);

/** One line describing what a tool call does, from its input. */
export function toolSummary(name: string, input: Record<string, unknown> = {}, locale: Locale = 'en'): string | undefined {
  switch (name) {
    case 'Bash':
      return str(input.description) ? `${str(input.description)}: ${str(input.command) ?? ''}` : str(input.command);
    case 'Read':
    case 'Write':
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return str(input.file_path) ?? str(input.notebook_path);
    case 'Grep':
    case 'Glob':
      return [str(input.pattern), str(input.path)].filter(Boolean).join(' in ');
    case 'WebFetch':
      return str(input.url);
    case 'WebSearch':
      return str(input.query);
    case 'Task':
    case 'Agent':
      return str(input.description) ?? str(input.prompt);
    case 'TodoWrite':
      return Array.isArray(input.todos) ? render(locale, m('history.todos', { count: input.todos.length })) : undefined;
    case 'AskUserQuestion':
      return Array.isArray(input.questions) ? (input.questions as { question?: string }[]).map((q) => q.question).join(' / ') : undefined;
    case 'ExitPlanMode':
      return render(locale, m('history.submitPlan'));
    default: {
      const json = JSON.stringify(input);
      return json && json !== '{}' ? json : undefined;
    }
  }
}

function resultText(content: unknown, locale: Locale): string | undefined {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return (content as Block[])
      .map((b) => (b.type === 'text' ? b.text : b.type === 'image' ? render(locale, m('history.image')) : ''))
      .filter(Boolean)
      .join('\n');
  }
  return undefined;
}

/** Claude Code's marker for a turn the user stopped. */
const INTERRUPTED = /^\[Request interrupted by user[^\]]*\]$/;

/** Text the user typed, without Claude Code's injected wrappers. */
function userText(text: string): string | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  // Slash-command plumbing, local command output and background-task notices are not user messages.
  if (/^<(command-name|command-message|local-command-stdout|local-command-caveat|task-notification|cross-session-message)[\s>]/.test(trimmed)) return undefined;
  const cleaned = trimmed.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
  return cleaned || undefined;
}

/** Longest tool output sent to phones that show it (older phones get the first 600 characters). */
export const MAX_RESULT_TEXT = 2_000;

const isEmbeddedImage = (block: Block) => block.source?.type === 'base64' && typeof block.source.data === 'string';

/** `EventImage.id` of an image in a transcript line: `<byte offset of the line>.<block>[.<block inside a tool result>]`. */
const imageId = (offset: number, block: number, inner?: number) => (inner === undefined ? `${offset}.${block}` : `${offset}.${block}.${inner}`);

/** The image behind an `EventImage.id` of this transcript. */
export async function claudeImage(transcriptPath: string, id: string): Promise<ImageSource> {
  const match = /^(\d+)\.(\d+)(?:\.(\d+))?$/.exec(id);
  if (!match) throw new LocalizedError(m('error.imageNotFound'));
  let entry: Entry;
  try {
    entry = JSON.parse(await readLineAt(transcriptPath, Number(match[1]))) as Entry;
  } catch (err) {
    if (err instanceof LocalizedError) throw err;
    throw new LocalizedError(m('error.imageNotFound'));
  }
  const content = entry.message?.content;
  let block = Array.isArray(content) ? content[Number(match[2])] : undefined;
  if (match[3] !== undefined) block = Array.isArray(block?.content) ? (block.content as Block[])[Number(match[3])] : undefined;
  if (!block || block.type !== 'image' || !isEmbeddedImage(block)) throw new LocalizedError(m('error.imageNotFound'));
  return { data: Buffer.from(block.source!.data!, 'base64'), ...(block.source?.media_type ? { mediaType: block.source.media_type } : {}) };
}

export function entryToEvents(sessionId: string, offset: number, entry: Entry, toolNames: Map<string, string>, locale: Locale = 'en'): SessionEvent[] {
  if (entry.isSidechain) return [];
  const ts = entry.timestamp ? Date.parse(entry.timestamp) : Number.NaN;
  const base = { sessionId, seq: offset, ...(Number.isNaN(ts) ? {} : { ts }) };
  if (entry.type === 'system' && entry.subtype === 'compact_boundary') {
    const before = entry.compactMetadata?.preTokens;
    return [{ ...base, kind: 'notice', notice: 'compacted', ...(typeof before === 'number' ? { text: String(before) } : {}) }];
  }
  // A message sent while a turn was running (Orca's queue, a steer) is recorded as an attachment.
  if (entry.type === 'attachment' && entry.attachment?.type === 'queued_command' && typeof entry.attachment.prompt === 'string') {
    const text = userText(entry.attachment.prompt);
    return text ? [{ ...base, kind: 'user_msg', text: clip(text, MAX_EVENT_TEXT)! }] : [];
  }
  // The summary Claude writes when it compacts the conversation is not something the user said.
  if (entry.isMeta || entry.isCompactSummary) return [];
  const content = entry.message?.content;
  const events: SessionEvent[] = [];
  if (entry.type === 'user') {
    if (typeof content === 'string') {
      const text = userText(content);
      if (text && INTERRUPTED.test(text)) return [{ ...base, kind: 'notice', notice: 'interrupted' }];
      if (text) events.push({ ...base, kind: 'user_msg', text: clip(text, MAX_EVENT_TEXT)! });
      return events;
    }
    const texts: string[] = [];
    const images: EventImage[] = [];
    let interrupted = false;
    (content ?? []).forEach((block, index) => {
      if (block.type === 'text' && block.text) {
        const text = userText(block.text);
        if (text && INTERRUPTED.test(text)) interrupted = true;
        else if (text) texts.push(text);
      } else if (block.type === 'image' && isEmbeddedImage(block)) {
        images.push({ id: imageId(offset, index), ...sizeFields(base64ImageSize(block.source!.data!)) });
      } else if (block.type === 'tool_result') {
        const name = toolNames.get(block.tool_use_id ?? '') ?? 'tool';
        const full = resultText(block.content, locale)?.trim();
        const text = clip(full, MAX_RESULT_TEXT);
        const shots = Array.isArray(block.content)
          ? (block.content as Block[]).flatMap((inner, i) => (inner.type === 'image' && isEmbeddedImage(inner) ? [{ id: imageId(offset, index, i), ...sizeFields(base64ImageSize(inner.source!.data!)) }] : []))
          : [];
        events.push({
          ...base,
          kind: 'tool_result',
          tool: {
            name,
            state: block.is_error ? 'error' : 'done',
            ...(block.tool_use_id ? { callId: block.tool_use_id } : {}),
            ...(full && full.length > MAX_RESULT_TEXT ? { truncated: true as const } : {}),
          },
          ...(text ? { text } : {}),
          ...(shots.length ? { images: shots } : {}),
        });
      }
    });
    if (texts.length || images.length) {
      const text = clip(texts.join('\n\n'), MAX_EVENT_TEXT);
      events.unshift({ ...base, kind: 'user_msg', ...(text ? { text } : {}), ...(images.length ? { images } : {}) });
    }
    if (interrupted) events.push({ ...base, kind: 'notice', notice: 'interrupted' });
    return events;
  }
  if (entry.type === 'assistant' && Array.isArray(content)) {
    for (const block of content) {
      if (block.type === 'text' && block.text?.trim()) {
        events.push({ ...base, kind: 'assistant_msg', text: clip(block.text, MAX_EVENT_TEXT)! });
      } else if (block.type === 'thinking' && typeof (block as { thinking?: unknown }).thinking === 'string') {
        const text = clip((block as { thinking: string }).thinking, MAX_EVENT_TEXT);
        if (text) events.push({ ...base, kind: 'thinking', text });
      } else if (block.type === 'tool_use' && block.name) {
        if (block.id) toolNames.set(block.id, block.name);
        const summary = clip(toolSummary(block.name, block.input, locale), 300);
        const detail = claudeToolDetail(block.name, block.input);
        events.push({
          ...base,
          kind: 'tool_call',
          tool: { name: block.name, ...(summary ? { summary } : {}), ...(block.id ? { callId: block.id } : {}), ...(detail ? { detail } : {}) },
        });
      }
    }
  }
  return events;
}

// ---------------------------------------------------------------------------
// Paged reading from the end of the file
// ---------------------------------------------------------------------------

export interface TranscriptPage {
  events: SessionEvent[];
  /** Older events exist before the first returned one. */
  hasMore: boolean;
}

const START_WINDOW = 256 * 1024;
const MAX_WINDOW = 32 * 1024 * 1024;

/**
 * Newest `limit` events that start before byte offset `before` (default: end
 * of file), oldest first. Reads a growing window backwards, so a 50 MB
 * transcript costs a few hundred KB per page.
 */
export async function readTranscriptPage(sessionId: string, path: string, limit: number, before?: number, locale: Locale = 'en'): Promise<TranscriptPage> {
  const { size } = await stat(path);
  const end = Math.min(before ?? size, size);
  const handle = await open(path, 'r');
  try {
    let window = START_WINDOW;
    for (;;) {
      const start = Math.max(0, end - window);
      const buffer = Buffer.alloc(end - start);
      await handle.read(buffer, 0, buffer.length, start);
      // Split on newlines by byte position, so offsets stay exact for UTF-8.
      const lines: { offset: number; text: string }[] = [];
      let lineStart = 0;
      for (let i = 0; i <= buffer.length; i++) {
        if (i === buffer.length || buffer[i] === 0x0a) {
          if (i > lineStart) lines.push({ offset: start + lineStart, text: buffer.subarray(lineStart, i).toString('utf8') });
          lineStart = i + 1;
        }
      }
      if (start > 0) lines.shift(); // partial first line
      // tool_use ids are resolved within the window; results whose call is older show as "tool".
      const toolNames = new Map<string, string>();
      const events: SessionEvent[] = [];
      for (const line of lines) {
        let entry: Entry;
        try {
          entry = JSON.parse(line.text) as Entry;
        } catch {
          continue;
        }
        events.push(...entryToEvents(sessionId, line.offset, entry, toolNames, locale));
      }
      if (events.length >= limit || start === 0 || window >= MAX_WINDOW) {
        const page = events.slice(-limit);
        return { events: page, hasMore: start > 0 || events.length > page.length };
      }
      window *= 4;
    }
  } finally {
    await handle.close();
  }
}
