/** Recent Codex versions retain paginated items after retiring the original JSONL rollout. */
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import type { SessionEvent, ToolInfo } from '@agent-relay/protocol';
import { base64ImageSize, sizeFields } from '../image-size';
import type { ImageSource } from '../images';
import { clip, MAX_EVENT_TEXT, MAX_SUMMARY, readOnlyDbUri, type HistoryPage, type ReadOptions } from './types';

interface Item {
  type: string;
  id: string;
  text?: string;
  content?: { type: string; text?: string; url?: string }[];
  command?: string;
  aggregatedOutput?: string;
  status?: string;
  query?: string;
  tool?: string;
  server?: string;
  changes?: { path: string }[];
}

interface Row {
  seq: number;
  ts: number;
  item_json: string;
}

interface Latest {
  status: string;
  summary?: string;
}

function withHistory<T>(file: string, read: (db: DatabaseSync) => T): T | undefined {
  if (!existsSync(file)) return;
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(readOnlyDbUri(file), { readOnly: true });
    return read(db);
  } catch {
    // The JSONL reader still works on other versions.
    return;
  } finally {
    db?.close();
  }
}

/** Indexed lookups, including for long turns whose start has scrolled out of the rollout tail. */
export function latestTurns(file: string, ids: string[]): Map<string, Latest> {
  return withHistory(file, (db) => {
    const turn = db.prepare(`select status, turn_id, final_agent_item_id from thread_turns
      where thread_id = ? order by rollout_ordinal desc limit 1`);
    const reply = db.prepare(`select substr(json_extract(item_json, '$.text'), 1, ?) as summary
      from thread_items where thread_id = ? and turn_id = ? and item_id = ?`);
    const map = new Map<string, Latest>();
    for (const id of ids) {
      const row = turn.get(id);
      if (!row) continue;
      const summary = row.final_agent_item_id && reply.get(MAX_SUMMARY, id, row.turn_id!, row.final_agent_item_id)?.summary;
      map.set(id, { status: String(row.status), ...(typeof summary === 'string' ? { summary } : {}) });
    }
    return map;
  }) ?? new Map();
}

function eventsForItem(sessionId: string, { seq, ts, item_json }: Row): SessionEvent[] {
  const item = JSON.parse(item_json) as Item;
  const base = { sessionId, seq, ts };
  if (item.type === 'userMessage') {
    const content = item.content ?? [];
    const text = clip(content.filter((c) => c.type === 'text').map((c) => c.text).join('\n'), MAX_EVENT_TEXT);
    const images = content.flatMap((c, index) => {
      if (c.type !== 'image' || !c.url?.startsWith('data:image/')) return [];
      return [{ id: `db.${seq}.${index}`, ...sizeFields(base64ImageSize(c.url.slice(c.url.indexOf(',') + 1))) }];
    });
    return [{ ...base, kind: 'user_msg', text, ...(images.length ? { images } : {}) }];
  }
  if (item.type === 'agentMessage' || item.type === 'plan') return [{ ...base, kind: 'assistant_msg', text: clip(item.text, MAX_EVENT_TEXT) }];
  if (item.type === 'contextCompaction') return [{ ...base, kind: 'notice', notice: 'compacted' }];
  const command = clip(item.command, MAX_EVENT_TEXT);
  const tool: ToolInfo = {
    name: item.tool ?? item.type,
    callId: item.id,
    summary: clip(command ?? item.query ?? item.changes?.map((c) => c.path).join(', '), MAX_SUMMARY),
    ...(command ? { detail: { kind: 'shell', command } } : {}),
  };
  const events: SessionEvent[] = [{ ...base, kind: 'tool_call', tool }];
  if (item.status !== 'inProgress') {
    const state = item.status === 'failed' || item.status === 'declined' ? 'error' : 'done';
    events.push({ ...base, kind: 'tool_result', tool: { name: tool.name, callId: item.id, state }, text: clip(item.aggregatedOutput, MAX_EVENT_TEXT) });
  }
  return events;
}

export function storedHistory(file: string, id: string, { before, limit }: ReadOptions): HistoryPage | undefined {
  return withHistory(file, (db) => {
    const rows = db.prepare(`select rollout_ordinal as seq, created_at_ms as ts, item_json from thread_items
      where thread_id = ? and rollout_ordinal < ? and item_type in
        ('userMessage','agentMessage','plan','commandExecution','fileChange','mcpToolCall','dynamicToolCall','webSearch','contextCompaction')
      order by rollout_ordinal desc limit ?`).all(id, before ?? Number.MAX_SAFE_INTEGER, limit + 1) as unknown as Row[];
    // A call and its result share an ordinal. Never split that pair between two pages.
    const groups = rows.map((row) => eventsForItem(`codex:${id}`, row));
    const events: SessionEvent[] = [];
    let count = 0;
    for (const group of groups) {
      if (events.length && events.length + group.length > limit) break;
      events.unshift(...group);
      count++;
    }
    return { events, hasMore: count < groups.length, stable: true };
  });
}

export function storedImage(file: string, id: string, seq: number, index: number): ImageSource | undefined {
  return withHistory(file, (db) => {
    const row = db.prepare("select item_json from thread_items where thread_id = ? and rollout_ordinal = ? and item_type = 'userMessage'").get(id, seq);
    if (typeof row?.item_json !== 'string') return;
    const image = (JSON.parse(row.item_json) as Item).content?.[index];
    // A localImage path in history is not authority to read a file from the Mac.
    const data = image?.type === 'image' && /^data:(image\/[a-z+.-]+);base64,(.*)$/s.exec(image.url ?? '');
    return data ? { data: Buffer.from(data[2]!, 'base64'), mediaType: data[1]! } : undefined;
  });
}
