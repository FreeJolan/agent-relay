import type { SessionEvent } from '@agent-relay/protocol';
import type { T } from './i18n';

export type HistoryItem =
  | { key: string; type: 'user' | 'assistant' | 'system' | 'error'; text: string }
  | { key: string; type: 'tools'; events: SessionEvent[] }
  | { key: string; type: 'time'; ts: number };

/** A time marker before an item that comes this long after the previous one. */
const TIME_GAP_MS = 10 * 60_000;

/**
 * Folds consecutive tool calls/results into one collapsible item and adds time markers.
 *
 * Keys come from the event itself (its seq and kind, plus a counter when one transcript line yields
 * several events of the same kind), never from its position: older pages are prepended as you scroll
 * up, and a position-based key would change for every row, which re-mounts the whole list and loses
 * the row the history screen freezes on.
 */
export function toItems(events: SessionEvent[], t: T): HistoryItem[] {
  const items: HistoryItem[] = [];
  const seen = new Map<string, number>();
  let lastTs: number | undefined;
  for (const event of events) {
    const base = `${event.seq}-${event.kind}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    const key = n ? `${base}-${n}` : base;
    if (event.ts !== undefined && (lastTs === undefined || event.ts - lastTs > TIME_GAP_MS)) {
      items.push({ key: `t-${key}`, type: 'time', ts: event.ts });
    }
    if (event.ts !== undefined) lastTs = event.ts;
    if (event.kind === 'tool_call' || event.kind === 'tool_result') {
      const last = items.at(-1);
      if (last?.type === 'tools') last.events.push(event);
      else items.push({ key, type: 'tools', events: [event] });
      continue;
    }
    const type =
      event.kind === 'user_msg' ? 'user' : event.kind === 'assistant_msg' ? 'assistant' : event.kind === 'error' ? 'error' : 'system';
    if (!event.text && type !== 'error') continue;
    items.push({ key, type, text: event.text ?? t('history.noContent') });
  }
  return items;
}
