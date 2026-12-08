import { createHash } from 'node:crypto';
import type { Session, SessionEvent } from '@agent-relay/protocol';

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
