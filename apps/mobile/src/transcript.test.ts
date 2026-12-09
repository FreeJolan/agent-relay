import type { OutgoingMessage } from '@agent-relay/client';
import type { SessionEvent } from '@agent-relay/protocol';
import { describe, expect, it } from 'vitest';
import { basename, buildRows, formatDuration, runCategories, todoChanges, type Row } from './transcript';

let seq = 0;
const at = (s: number) => Date.parse('2026-12-09T10:00:00Z') + s * 1000;
const ev = (kind: SessionEvent['kind'], extra: Partial<SessionEvent> = {}): SessionEvent => ({ sessionId: 's', seq: seq++, kind, ...extra });
const call = (name: string, callId: string, s: number, extra: Partial<NonNullable<SessionEvent['tool']>> = {}) =>
  ev('tool_call', { ts: at(s), tool: { name, callId, ...extra } });
const result = (name: string, callId: string, s: number, state = 'done') => ev('tool_result', { ts: at(s), text: 'ok', tool: { name, callId, state } });

const shape = (rows: Row[]) =>
  rows.map((r) => {
    switch (r.type) {
      case 'turn':
        return `turn:${r.state}:${r.folded}${r.open ? ':open' : ''}`;
      case 'prose':
        return `prose${r.answer ? ':answer' : ''}`;
      case 'run':
        return `run:${r.items.length}${r.live ? ':live' : ''}`;
      case 'tool':
        return `tool:${r.item.call?.tool?.name ?? r.item.result?.tool?.name}${r.live ? ':live' : ''}`;
      case 'live':
        return `live:${r.label.kind}`;
      case 'notice':
        return `notice:${r.notice}`;
      default:
        return r.type;
    }
  });

function conversation(): SessionEvent[] {
  seq = 0;
  return [
    ev('user_msg', { text: 'Fix the tests', ts: at(0) }),
    ev('thinking', { text: 'Let me look', ts: at(4) }),
    ev('assistant_msg', { text: 'Looking at the failures first.', ts: at(5) }),
    call('Read', 'a', 6, { detail: { kind: 'read', path: '/r/a.ts' } }),
    result('Read', 'a', 7),
    call('Bash', 'b', 8, { detail: { kind: 'shell', command: 'npm test' } }),
    result('Bash', 'b', 20, 'error'),
    call('Edit', 'c', 21, { detail: { kind: 'edit', path: '/r/a.ts', diff: '-a\n+b', added: 1, removed: 1 } }),
    result('Edit', 'c', 22),
    ev('assistant_msg', { text: 'Fixed: the import was wrong.', ts: at(63) }),
    ev('user_msg', { text: 'Thanks, now commit', ts: at(100) }),
    call('Bash', 'd', 101, { detail: { kind: 'shell', command: 'git commit -am fix' } }),
  ];
}

describe('transcript rows', () => {
  it('folds a finished turn down to the question, a turn bar and the answer', () => {
    const rows = buildRows(conversation(), false, new Set());
    // A failed tool call is not a failed turn; a turn without prose folds everything.
    expect(shape(rows)).toEqual(['user', 'turn:done:3', 'prose:answer', 'files', 'user', 'turn:done:1']);
    const files = rows.find((r) => r.type === 'files');
    expect(files?.type === 'files' && files.files).toEqual([{ path: '/r/a.ts', added: 1, removed: 1 }]);
  });

  it('opens a turn to show its work in order, with tool runs grouped', () => {
    const events = conversation();
    const closed = buildRows(events, false, new Set());
    const bar = closed.find((r) => r.type === 'turn')!;
    if (bar.type !== 'turn') throw new Error();
    const rows = buildRows(events, false, new Set([bar.turn]));
    expect(shape(rows).slice(0, 7)).toEqual(['user', 'turn:done:3:open', 'thinking', 'prose', 'run:3', 'prose:answer', 'files']);
    expect(bar.startedAt).toBe(at(0));
    expect(bar.endedAt).toBe(at(63));
  });

  it('never folds the running turn and says what is happening', () => {
    const rows = buildRows(conversation(), 'running', new Set());
    expect(shape(rows).slice(-4)).toEqual(['user', 'turn:live:0:open', 'tool:Bash:live', 'live:tool']);
  });

  it("shows a message sent from the phone at the end, and its turn at work once the Mac took it", () => {
    const sent = (over: Partial<OutgoingMessage>): OutgoingMessage => ({
      id: 'm',
      sessionId: 's',
      text: 'Push it',
      images: [],
      createdAt: at(200),
      placement: 'turn',
      state: 'sending',
      ...over,
    });
    // Sending: the message, and the turn before it is over even if the Mac already says "running".
    let rows = buildRows(conversation(), 'running', new Set(), [sent({})]);
    expect(shape(rows).slice(-3)).toEqual(['user', 'turn:done:1', 'user']);
    const mine = rows.at(-1)!;
    expect(mine.type === 'user' && mine.outgoing).toMatchObject({ id: 'm', state: 'sending', placement: 'turn' });
    // Taken: its own turn is at work.
    rows = buildRows(conversation(), false, new Set(), [sent({ state: 'sent', sentAt: at(201) })]);
    expect(shape(rows).slice(-3)).toEqual(['user', 'turn:live:0:open', 'live:working']);
    // Failed: nothing at work.
    rows = buildRows(conversation(), false, new Set(), [sent({ state: 'failed', error: 'no' })]);
    expect(shape(rows).slice(-2)).toEqual(['turn:done:1', 'user']);
    // Queued behind a running turn: after it, and the running turn stays as it is.
    rows = buildRows(conversation(), 'running', new Set(), [sent({ state: 'sent', placement: 'queued' })]);
    expect(shape(rows).slice(-4)).toEqual(['turn:live:0:open', 'tool:Bash:live', 'live:tool', 'user']);
  });

  it('keeps a turn that waits for the user open', () => {
    const rows = buildRows(conversation(), 'waiting', new Set());
    expect(shape(rows).slice(-3)).toEqual(['turn:waiting:0:open', 'tool:Bash', 'live:waiting']);
  });

  it('pairs results with calls by id and counts categories in order of use', () => {
    const rows = buildRows(conversation(), false, new Set(['turn-0-user_msg']));
    const run = rows.find((r) => r.type === 'run');
    if (run?.type !== 'run') throw new Error('no run');
    expect(run.items.map((i) => `${i.call?.tool?.name}->${i.result?.tool?.state}`)).toEqual(['Read->done', 'Bash->error', 'Edit->done']);
    expect(runCategories(run.items)).toEqual([
      { category: 'read', count: 1 },
      { category: 'shell', count: 1 },
      { category: 'edit', count: 1 },
    ]);
  });

  it('times reasoning from the event before it', () => {
    const rows = buildRows(conversation(), false, new Set(['turn-0-user_msg']));
    const thinking = rows.find((r) => r.type === 'thinking');
    if (thinking?.type !== 'thinking') throw new Error();
    expect(thinking.item.durationMs).toBe(4_000);
  });

  it('pairs Antigravity results (no call ids) with the oldest open call', () => {
    seq = 0;
    const events = [
      ev('user_msg', { text: 'go' }),
      ev('tool_call', { tool: { name: 'run_command' } }),
      ev('tool_call', { tool: { name: 'read_file' } }),
      ev('tool_result', { tool: { name: 'step', state: 'done' } }),
      ev('tool_result', { tool: { name: 'step', state: 'error' } }),
      ev('assistant_msg', { text: 'done' }),
    ];
    const rows = buildRows(events, false, new Set(['turn-0-user_msg']));
    const run = rows.find((r) => r.type === 'run');
    if (run?.type !== 'run') throw new Error();
    expect(run.items.map((i) => `${i.call?.tool?.name}:${i.result?.tool?.state}`)).toEqual(['run_command:done', 'read_file:error']);
  });

  it('keeps notices, questions and plans visible in a folded turn', () => {
    seq = 0;
    const events = [
      ev('user_msg', { text: 'plan it' }),
      call('Read', 'r', 1),
      result('Read', 'r', 2),
      call('ExitPlanMode', 'p', 3, { detail: { kind: 'plan', plan: '# Plan' } }),
      ev('notice', { notice: 'interrupted' }),
    ];
    expect(shape(buildRows(events, false, new Set()))).toEqual(['user', 'turn:interrupted:1', 'plan', 'notice:interrupted']);
  });

  it('formats durations and file names', () => {
    expect(formatDuration(3_400)).toBe('3s');
    expect(formatDuration(63_000)).toBe('1m 3s');
    expect(formatDuration(3_723_000)).toBe('1h 2m');
    expect(basename('/a/b/c.ts')).toBe('c.ts');
    expect(basename('c.ts')).toBe('c.ts');
  });

  it('lists what changed between task lists', () => {
    expect(
      todoChanges(
        [
          { text: 'A', status: 'in_progress' },
          { text: 'B', status: 'pending' },
          { text: 'C', status: 'pending' },
        ],
        [
          { text: 'A', status: 'completed' },
          { text: 'B', status: 'in_progress' },
          { text: 'D', status: 'pending' },
        ],
      ),
    ).toEqual([
      { kind: 'completed', text: 'A' },
      { kind: 'started', text: 'B' },
      { kind: 'added', text: 'D' },
      { kind: 'removed', text: 'C' },
    ]);
  });
});
