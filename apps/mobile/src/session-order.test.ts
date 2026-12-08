import type { Session } from '@agent-relay/protocol';
import { describe, expect, it } from 'vitest';
import { translatorFor } from './i18n/translate';
import { nextOrder, toSections } from './session-order';

const en = translatorFor('en');

const s = (id: string, status: Session['status'], lastActivityAt = 0): Session => ({
  id,
  source: 'orca',
  agent: 'claude',
  surface: 'chat',
  title: id,
  status,
  lastActivityAt,
});

const titles = (sessions: Session[], order: ReturnType<typeof nextOrder>, t = en) =>
  toSections(sessions, order.ranks, t).map((section) => `${section.title}: ${section.data.map((x) => x.id).join(' ')}`);

describe('stable session order', () => {
  it('keeps running rows in place when their activity changes, and puts newcomers on top', () => {
    // The Mac sorts by last activity; the first list is shown as it came.
    const first = [s('a', 'running', 3), s('b', 'running', 2), s('c', 'idle', 1)];
    let order = nextOrder(null, first);
    expect(titles(first, order)).toEqual(['Running: a b', 'Recent: c']);

    // b became the most recent: the Mac's order flips, the screen's does not.
    const second = [s('b', 'running', 5), s('a', 'running', 4), s('c', 'idle', 1)];
    order = nextOrder(order, second);
    expect(titles(second, order)).toEqual(['Running: a b', 'Recent: c']);

    // c starts running: it is new in its section, so it goes on top.
    const third = [s('c', 'running', 9), s('b', 'running', 5), s('a', 'running', 4)];
    order = nextOrder(order, third);
    expect(titles(third, order)).toEqual(['Running: c a b']);
  });

  it('seeds from the first non-empty list', () => {
    const empty = nextOrder(null, []);
    const list = [s('x', 'waiting_answer'), s('y', 'needs_approval')];
    expect(titles(list, nextOrder(empty, list))).toEqual(['Needs you: x y']);
    expect(titles(list, nextOrder(empty, list), translatorFor('zh'))).toEqual(['等你处理: x y']);
  });
});
