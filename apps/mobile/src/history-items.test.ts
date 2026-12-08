import type { SessionEvent } from '@agent-relay/protocol';
import { describe, expect, it } from 'vitest';
import { toItems } from './history-items';
import { translatorFor } from './i18n/translate';

const en = translatorFor('en');

const ev = (seq: number, kind: SessionEvent['kind'], text?: string, ts?: number): SessionEvent => ({
  sessionId: 's',
  seq,
  kind,
  ...(text ? { text } : {}),
  ...(ts !== undefined ? { ts } : {}),
});

describe('history items', () => {
  it('keeps keys when an older page is prepended', () => {
    const newest = [ev(500, 'user_msg', 'hi', 1_000), ev(600, 'assistant_msg', 'ok', 2_000), ev(700, 'tool_call'), ev(700, 'tool_call'), ev(800, 'tool_result')];
    const before = toItems(newest, en).map((i) => i.key);
    const older = [ev(100, 'user_msg', 'earlier', 0), ev(200, 'assistant_msg', 'sure', 500)];
    const after = toItems([...older, ...newest], en).map((i) => i.key);
    // Every row that was there keeps its key (the time marker moves to the older page's first event).
    for (const key of before.filter((k) => !k.startsWith('t-'))) expect(after).toContain(key);
  });

  it('folds consecutive tools into one row keyed by its first event, and tells apart events of one line', () => {
    const items = toItems([ev(10, 'assistant_msg', 'a'), ev(10, 'tool_call'), ev(20, 'tool_result'), ev(20, 'tool_result'), ev(30, 'assistant_msg', 'b')], en);
    expect(items.map((i) => [i.type, i.key])).toEqual([
      ['assistant', '10-assistant_msg'],
      ['tools', '10-tool_call'],
      ['assistant', '30-assistant_msg'],
    ]);
    expect(items[1]!.type === 'tools' && items[1]!.events.length).toBe(3);
    const two = toItems([ev(40, 'assistant_msg', 'x'), ev(40, 'assistant_msg', 'y')], en).map((i) => i.key);
    expect(two).toEqual(['40-assistant_msg', '40-assistant_msg-1']);
  });
});
