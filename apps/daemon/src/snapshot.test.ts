import { describe, expect, it } from 'vitest';
import type { Session } from '@agent-relay/protocol';
import { diffSessions, historyHash } from './snapshot';

const session = (id: string, status: Session['status'] = 'idle', lastActivityAt = 1): Session => ({
  id,
  source: 'orca',
  agent: 'claude',
  surface: 'chat',
  title: id,
  status,
  lastActivityAt,
});

describe('diffSessions', () => {
  it('reports only changed, added and removed sessions', () => {
    const before = new Map([
      ['a', session('a')],
      ['b', session('b')],
      ['c', session('c')],
    ]);
    const { upserts, removed } = diffSessions(before, [session('a'), session('b', 'running', 2), session('d')]);
    expect(upserts.map((s) => s.id)).toEqual(['b', 'd']);
    expect(removed).toEqual(['c']);
  });

  it('is empty when nothing changed', () => {
    const before = new Map([['a', session('a')]]);
    expect(diffSessions(before, [session('a')])).toEqual({ upserts: [], removed: [] });
  });
});

describe('historyHash', () => {
  it('changes with content', () => {
    const one = historyHash([{ sessionId: 's', seq: 0, kind: 'assistant_msg', text: 'a' }]);
    const two = historyHash([{ sessionId: 's', seq: 0, kind: 'assistant_msg', text: 'b' }]);
    expect(one).not.toBe(two);
  });
});
