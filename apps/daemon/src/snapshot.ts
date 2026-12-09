import { createHash } from 'node:crypto';
import type { PhoneFeature, Session, SessionEvent } from '@agent-relay/protocol';
import { clip } from './adapters/types';

export interface SessionDiff {
  upserts: Session[];
  removed: string[];
}

/** What changed between the last list and a fresh one. Unchanged sessions are left out. */
export function diffSessions(previous: ReadonlyMap<string, Session>, next: readonly Session[]): SessionDiff {
  const upserts: Session[] = [];
  const seen = new Set<string>();
  for (const session of next) {
    seen.add(session.id);
    const before = previous.get(session.id);
    if (!before || JSON.stringify(before) !== JSON.stringify(session)) upserts.push(session);
  }
  const removed = [...previous.keys()].filter((id) => !seen.has(id));
  return { upserts, removed };
}

/** Content hash of a history window, to skip pushes when nothing changed. */
export function historyHash(events: readonly SessionEvent[]): string {
  return createHash('sha1').update(JSON.stringify(events)).digest('base64url');
}

/** Tool output an app without `rich-history` gets (what 0.6 sent). */
const LEGACY_RESULT_TEXT = 600;

/**
 * History in the shape the phone understands: apps without `rich-history` (0.6 and older) get no
 * thinking, notices, images or tool details, and tool output as short as before.
 */
export function eventsFor(features: ReadonlySet<PhoneFeature>, events: SessionEvent[]): SessionEvent[] {
  if (features.has('rich-history')) return events;
  const legacy: SessionEvent[] = [];
  for (const event of events) {
    if (event.kind === 'thinking' || event.kind === 'notice') continue;
    const { images: _images, notice: _notice, tool, text, ...rest } = event;
    const shown = event.kind === 'tool_result' ? clip(text, LEGACY_RESULT_TEXT) : text;
    legacy.push({
      ...rest,
      ...(shown ? { text: shown } : {}),
      ...(tool ? { tool: { name: tool.name, ...(tool.state ? { state: tool.state } : {}), ...(tool.summary ? { summary: tool.summary } : {}) } } : {}),
    });
  }
  return legacy;
}

/** Hash of the events of each seq (one transcript line or step), in order. */
export function seqHashes(events: readonly SessionEvent[]): Map<number, string> {
  const groups = new Map<number, SessionEvent[]>();
  for (const event of events) {
    const list = groups.get(event.seq);
    if (list) list.push(event);
    else groups.set(event.seq, [event]);
  }
  return new Map([...groups].map(([seq, list]) => [seq, historyHash(list)]));
}

/**
 * The first seq of `next` that is new or changed since `previous`: a delta from there replaces what
 * the phone holds from that seq on. Undefined when nothing is new (e.g. events vanished): send it all.
 */
export function firstChangedSeq(previous: ReadonlyMap<number, string>, next: ReadonlyMap<number, string>): number | undefined {
  for (const [seq, hash] of next) if (previous.get(seq) !== hash) return seq;
  return undefined;
}
