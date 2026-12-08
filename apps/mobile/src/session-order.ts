import type { Session } from '@agent-relay/protocol';
import type { T } from './i18n';

export type Bucket = 'waiting' | 'running' | 'recent';

export const bucketOf = (s: Session): Bucket =>
  s.status === 'waiting_answer' || s.status === 'needs_approval' || s.status === 'waiting_desktop' ? 'waiting' : s.status === 'running' ? 'running' : 'recent';

/**
 * Rows in the active sections keep their place: sorting running agents by last activity made rows
 * swap every few seconds, and a tap could land on a different session than the one you aimed at.
 * A session keeps the rank it got when it entered its section; newcomers go on top.
 */
export interface StableOrder {
  /** The list these ranks were computed for. */
  sessions: Session[];
  /** `${bucket}:${id}` -> rank (lower first). */
  ranks: Map<string, number>;
  /** Rank for the next newcomer. */
  next: number;
}

export const rankKey = (s: Session) => `${bucketOf(s)}:${s.id}`;

/** Ranks for `sessions`, keeping the ones `previous` gave. The first non-empty list keeps its own order. */
export function nextOrder(previous: StableOrder | null, sessions: Session[]): StableOrder {
  const seeded = previous !== null && previous.ranks.size > 0;
  let next = previous?.next ?? -1;
  const ranks = new Map<string, number>();
  sessions.forEach((s, i) => {
    const key = rankKey(s);
    const kept = previous?.ranks.get(key);
    ranks.set(key, kept ?? (seeded ? next-- : i));
  });
  return { sessions, ranks, next };
}

/** Sections: waiting on you, running (both in stable order), then recent (as listed). */
export function toSections(sessions: Session[], ranks: Map<string, number>, t: T) {
  const rank = (s: Session) => ranks.get(rankKey(s)) ?? 0;
  const stable = (b: Bucket) => sessions.filter((s) => bucketOf(s) === b).sort((a, z) => rank(a) - rank(z));
  return [
    { title: t('sessions.section.waiting'), data: stable('waiting') },
    { title: t('sessions.section.running'), data: stable('running') },
    { title: t('sessions.section.recent'), data: sessions.filter((s) => bucketOf(s) === 'recent') },
  ].filter((section) => section.data.length > 0);
}
