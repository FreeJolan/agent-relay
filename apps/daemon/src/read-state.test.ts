import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { deflateSync } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';
import type { Session } from '@agent-relay/protocol';
import { base64ImageSize, fileImageSize, imageSize } from './image-size';
import { AntigravityMarkError, applyChange, NO_MARK, type AnnotationChange, type AntigravityMark } from './antigravity-read';
import { OrcaRuntimeError, type OrcaRuntime } from './orca-runtime';
import { ReadState, ReadStateError, shownUnread, sleepingOrcaChats, type AntigravityReadSource } from './read-state';

const dir = mkdtempSync(join(tmpdir(), 'ar-read-'));
/** No Orca chat asleep (and no reading the real Orca's database in tests). */
const awake = () => new Set<string>();
/** No Antigravity read state (and no reading the real one in tests). */
const noAg: AntigravityReadSource = { marks: { current: () => undefined, expect: () => () => {} }, mark: async () => {} };
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const session = (id: string, lastActivityAt: number, source: Session['source'] = 'codex'): Session => ({
  id,
  source,
  agent: source === 'orca' ? 'claude' : source,
  surface: 'chat',
  title: id,
  status: 'idle',
  lastActivityAt,
});

/**
 * A stand-in for Antigravity: its marks (files, and when each was written) and the app, which
 * records changes while `running`.
 */
function fakeAntigravity(files: Record<string, Partial<AntigravityMark>> = {}, busy: string[] = []) {
  const calls: { ids: string[]; change: AnnotationChange }[] = [];
  const expected = new Map<string, AntigravityMark>();
  const changedAt: Record<string, number> = {};
  const state = { running: true, refuse: undefined as AntigravityMarkError | undefined, clock: 0, during: undefined as (() => void) | undefined };
  const full = (m: Partial<AntigravityMark> = {}): AntigravityMark => ({ ...NO_MARK, ...m });
  const source: AntigravityReadSource = {
    marks: {
      current: () => {
        const byId = new Map(Object.entries(files).map(([id, m]) => [id, full(m)]));
        for (const [id, m] of expected) byId.set(id, m);
        return { byId, changedAt: new Map(Object.entries(changedAt)), busy: new Set(busy) };
      },
      expect: (id, change) => {
        expected.set(id, applyChange(expected.get(id) ?? full(files[id]), change));
        return () => expected.delete(id);
      },
    },
    mark: async (ids, change) => {
      calls.push({ ids, change });
      state.during?.();
      if (!state.running) throw new AntigravityMarkError('Antigravity is not running', 'unavailable');
      if (state.refuse) throw state.refuse;
      // The app writes the files; what the phone expected is superseded.
      for (const id of ids) {
        files[id] = applyChange(full(files[id]), change);
        changedAt[id] = state.clock;
        expected.delete(id);
      }
    },
  };
  return { source, calls, state, files, changedAt };
}

/** A stand-in for Orca's runtime RPC that records calls. */
function fakeOrca(ps: unknown, failSetRead?: OrcaRuntimeError) {
  const calls: { method: string; params: unknown }[] = [];
  const runtime = {
    async call(method: string, params: unknown) {
      calls.push({ method, params });
      if (method === 'worktree.ps') return ps;
      if (method === 'agentActivity.setRead') {
        if (failSetRead) throw failSetRead;
        return { applied: true };
      }
      throw new Error(`unexpected ${method}`);
    },
  } as unknown as OrcaRuntime;
  return { runtime, calls };
}

describe('read state', () => {
  it('keeps desktop receipts after Codex quits and still detects later offline activity', () => {
    const file = join(dir, 'desktop-quit.json');
    let now = 1_000;
    const state = new ReadState(fakeOrca({}).runtime, file, () => now, awake, noAg);
    now = 2_000;
    const interrupted = session('codex:interrupted', 1_500);
    const marked = session('codex:marked', 800);
    state.codex = { unread: (id) => id === 'marked', markRead: async () => { throw Error('unexpected write'); } };
    state.apply([interrupted, marked]);
    state.flush();
    const offline = new ReadState(fakeOrca({}).runtime, file, () => now, awake, noAg);
    expect(offline.isUnread(interrupted)).toBe(false);
    expect(offline.isUnread(marked)).toBe(true);
    expect(offline.isUnread({ ...interrupted, lastActivityAt: 2_100 })).toBe(true);
  });

  it('counts sessions from before the first run as read, newer activity as unread', () => {
    let now = 1_000;
    const state = new ReadState(fakeOrca({}).runtime, join(dir, 'a.json'), () => now, awake, noAg);
    expect(state.apply([session('codex:old', 900)])[0]!.unread).toBeUndefined();
    now = 2_000;
    const [fresh] = state.apply([session('codex:new', 1_500)]);
    expect(fresh!.unread).toBe(true);
  });

  it('marks read and unread, and remembers it across restarts', async () => {
    let now = 1_000;
    const file = join(dir, 'b.json');
    const state = new ReadState(fakeOrca({}).runtime, file, () => now, awake, noAg);
    const s = session('codex:x', 1_500);
    now = 2_000;
    await state.mark(s, true);
    expect(state.isUnread(s)).toBe(false);
    await state.mark(s, false);
    expect(state.isUnread(s)).toBe(true);
    state.flush();
    const again = new ReadState(fakeOrca({}).runtime, file, () => now, awake, noAg);
    expect(again.isUnread(s)).toBe(true);
    await again.mark(s, true);
    expect(again.isUnread({ ...s, lastActivityAt: 1_900 })).toBe(false);
    expect(again.isUnread({ ...s, lastActivityAt: 2_500 })).toBe(true);
    again.prune([]);
    again.flush();
    expect(JSON.parse(readFileSync(file, 'utf8')).read).toEqual({});
  });

  it('never shows a session open on a phone as unread, and moves its mark along', () => {
    let now = 1_000;
    const state = new ReadState(fakeOrca({}).runtime, join(dir, 'e.json'), () => now, awake, noAg);
    now = 3_000;
    const s = session('codex:open', 2_000);
    expect(state.apply([s], new Set([s.id]))[0]!.unread).toBeUndefined();
    // Closed again: what arrived while it was open stays read.
    expect(state.apply([s])[0]!.unread).toBeUndefined();
    expect(state.apply([{ ...s, lastActivityAt: 4_000 }])[0]!.unread).toBe(true);
  });

  it("follows Orca's verdict and marks read through agentActivity.setRead", async () => {
    const pane = 'structured-agent-session-abc:1234';
    const ps = { worktrees: [{ agents: [{ paneKey: pane, orcaSessionId: 'abc', activity: { listed: true, unread: true, sortAt: 1_700 } }, { paneKey: 'tab:9', orcaSessionId: null, activity: { listed: false } }] }] };
    const { runtime, calls } = fakeOrca(ps);
    const state = new ReadState(runtime, join(dir, 'c.json'), Date.now, awake, noAg);
    const chat = session('orca:abc', 1_700, 'orca');
    expect(state.isUnread(chat)).toBe(false); // nothing known before the first refresh
    expect(await state.refreshOrca()).toBe(true);
    expect(state.isUnread(chat)).toBe(true);
    expect(state.isUnread(session('orca:pane:tab:9', 5, 'orca'))).toBe(false);
    expect(await state.refreshOrca()).toBe(false);
    await state.mark(chat, true);
    expect(calls.at(-1)).toEqual({ method: 'agentActivity.setRead', params: { paneKeys: [pane], read: true, upToTimestamp: 1_700 } });
    expect(state.isUnread(chat)).toBe(false);
    await state.mark(chat, false);
    expect(calls.at(-1)!.params).toEqual({ paneKeys: [pane], read: false });
  });

  it("applies Orca's rule to its read marks when no window publishes a verdict", async () => {
    const ps = {
      worktrees: [
        {
          agents: [
            { paneKey: 'p1', orcaSessionId: 'done-unseen', state: 'done', stateStartedAt: 2_000 },
            { paneKey: 'p2', orcaSessionId: 'done-seen', state: 'done', stateStartedAt: 2_000 },
            { paneKey: 'p3', orcaSessionId: 'idle', state: 'idle', stateStartedAt: 3_000 },
            { paneKey: 'p4', orcaSessionId: 'manual', state: 'done', stateStartedAt: 1_000 },
          ],
        },
      ],
    };
    const marks = { epoch: 'e', revision: 3, marks: { acknowledgedAgentsByPaneKey: { p2: 2_500, p4: 1_500 }, manuallyUnreadTurnsByPaneKey: { p4: 1_000 } } };
    const runtime = {
      async call(method: string) {
        return method === 'worktree.ps' ? ps : method === 'agentActivity.marks' ? marks : { applied: true };
      },
    } as unknown as OrcaRuntime;
    const state = new ReadState(runtime, join(dir, 'f.json'), Date.now, awake, noAg);
    await state.refreshOrca();
    const unread = (id: string) => state.isUnread(session(`orca:${id}`, 0, 'orca'));
    expect([unread('done-unseen'), unread('done-seen'), unread('idle'), unread('manual')]).toEqual([true, false, false, true]);
  });

  it("writes Orca's marks itself when Orca's Activity publisher isn't running", async () => {
    const pane = 'structured-agent-session-abc:1';
    const ps = { worktrees: [{ agents: [{ paneKey: pane, orcaSessionId: 'abc', state: 'done', stateStartedAt: 2_000 }] }] };
    const calls: { method: string; params: unknown }[] = [];
    const runtime = {
      async call(method: string, params: unknown) {
        calls.push({ method, params });
        if (method === 'worktree.ps') return ps;
        if (method === 'agentActivity.marks') return { marks: {} };
        if (method === 'agentActivity.setRead') throw new OrcaRuntimeError('agentActivity.setRead: agent_activity_not_ready', 'runtime_error');
        return { epoch: 'e', revision: 1 };
      },
    } as unknown as OrcaRuntime;
    const state = new ReadState(runtime, join(dir, 'g.json'), () => 5_000, awake, noAg);
    await state.refreshOrca();
    const chat = session('orca:abc', 2_000, 'orca');
    await state.mark(chat, false);
    expect(calls.at(-1)).toEqual({ method: 'agentActivity.mark', params: { patch: { acknowledgedAgentsByPaneKey: { [pane]: null }, manuallyUnreadTurnsByPaneKey: { [pane]: 2_000 } } } });
    await state.mark(chat, true);
    expect(calls.at(-1)).toEqual({ method: 'agentActivity.mark', params: { patch: { acknowledgedAgentsByPaneKey: { [pane]: 5_000 }, manuallyUnreadTurnsByPaneKey: { [pane]: null } } } });
  });

  it('keeps marks of a source that failed to list, and Orca dots when Orca is only slow', async () => {
    let now = 1_000;
    const file = join(dir, 'h.json');
    const state = new ReadState(fakeOrca({}).runtime, file, () => now, awake, noAg);
    now = 2_000;
    await state.mark(session('codex:kept', 1_500), true);
    state.prune([], new Set(['codex']));
    expect(state.isUnread(session('codex:kept', 1_900))).toBe(false);
    state.prune([]);
    expect(state.isUnread(session('codex:kept', 1_900))).toBe(true);

    let slow = false;
    const ps = { worktrees: [{ agents: [{ paneKey: 'p', orcaSessionId: 'abc', activity: { unread: true } }] }] };
    const runtime = {
      async call(method: string) {
        if (slow) throw new OrcaRuntimeError(`${method}: Orca did not answer in time`, 'runtime_timeout');
        return ps;
      },
    } as unknown as OrcaRuntime;
    const orca = new ReadState(runtime, join(dir, 'i.json'), Date.now, awake, noAg);
    await orca.refreshOrca();
    slow = true;
    expect(await orca.refreshOrca()).toBe(false);
    expect(orca.isUnread(session('orca:abc', 1, 'orca'))).toBe(true);
  });

  it('counts Orca chats the way the desktop shows them: no running turns, no sleeping chats', async () => {
    const agent = (id: string, status: string) => ({ paneKey: `pane-${id}`, orcaSessionId: id, activity: { listed: true, unread: true, status, sortAt: 1 } });
    const ps = {
      worktrees: [
        { agents: [agent('awake-done', 'done'), agent('running', 'working'), agent('asleep-done', 'done')] },
        { agents: [agent('asleep-manual', 'done'), agent('asleep-asking', 'waiting'), agent('running-manual', 'working')] },
      ],
    };
    const marks = { marks: { manuallyUnreadTurnsByPaneKey: { 'pane-asleep-manual': 1, 'pane-running-manual': 1 } } };
    const runtime = {
      async call(method: string) {
        return method === 'worktree.ps' ? ps : marks;
      },
    } as unknown as OrcaRuntime;
    const asleep = new Set(['asleep-done', 'asleep-manual', 'asleep-asking']);
    const state = new ReadState(runtime, join(dir, 'j.json'), Date.now, () => asleep, noAg);
    await state.refreshOrca();
    const unread = (id: string) => state.isUnread(session(`orca:${id}`, 0, 'orca'));
    expect(['awake-done', 'running', 'asleep-done', 'asleep-manual', 'asleep-asking', 'running-manual'].map(unread)).toEqual([true, false, false, true, true, true]);

    // Woken up (a new message clears Orca's Sleep): its unread turn counts again.
    asleep.delete('asleep-done');
    expect(await state.refreshOrca()).toBe(true);
    expect(unread('asleep-done')).toBe(true);
  });

  it('applies the same counting to the marks-only rule, and does without the marks when a verdict is published', async () => {
    expect(shownUnread(true, 'working', false, false)).toBe(false);
    expect(shownUnread(true, 'interrupted', false, false)).toBe(false);
    expect(shownUnread(true, 'failed', false, false)).toBe(true);
    expect(shownUnread(true, undefined, false, false)).toBe(true);
    expect(shownUnread(true, 'done', true, false)).toBe(false);
    expect(shownUnread(true, 'blocked', true, false)).toBe(true);
    expect(shownUnread(false, 'done', false, true)).toBe(false);
    const ps = { worktrees: [{ agents: [{ paneKey: 'p', orcaSessionId: 'abc', activity: { unread: true, status: 'done' } }] }] };
    // fakeOrca refuses agentActivity.marks: the published verdict is enough.
    const state = new ReadState(fakeOrca(ps).runtime, join(dir, 'k.json'), Date.now, awake, noAg);
    await state.refreshOrca();
    expect(state.isUnread(session('orca:abc', 1, 'orca'))).toBe(true);
  });

  it("reads which Orca chats are asleep from Orca's session records", () => {
    const path = join(dir, 'agent-session-domain.db');
    const db = new DatabaseSync(path);
    db.exec('create table agent_session_records (session_id text primary key, record_json text not null)');
    const insert = db.prepare('insert into agent_session_records values (?, ?)');
    insert.run('slept', JSON.stringify({ sleptAt: 1_700_000_000_000 }));
    insert.run('awake', JSON.stringify({ provider: 'claude' }));
    insert.run('broken', 'not json');
    const read = sleepingOrcaChats([path, join(dir, 'missing.db')]);
    expect([...read()]).toEqual(['slept']);
    // Unchanged database: the same answer without reading it again.
    expect(read()).toBe(read());
    insert.run('slept-later', JSON.stringify({ sleptAt: 1_700_000_000_500 }));
    db.close();
    expect([...read()].sort()).toEqual(['slept', 'slept-later']);
    expect([...sleepingOrcaChats([join(dir, 'missing.db')])()]).toEqual([]);
  });

  it("explains that Orca marks unread only with its window open", async () => {
    const ps = { worktrees: [{ agents: [{ paneKey: 'p', orcaSessionId: 'abc', activity: { unread: false } }] }] };
    const state = new ReadState(fakeOrca(ps, new OrcaRuntimeError('agentActivity.setRead: no window', 'agent_activity_needs_desktop_window')).runtime, join(dir, 'd.json'), Date.now, awake, noAg);
    await state.refreshOrca();
    await expect(state.mark(session('orca:abc', 1, 'orca'), false)).rejects.toMatchObject({ reason: 'needs_desktop' });
    await expect(state.mark(session('orca:other', 1, 'orca'), true)).rejects.toBeInstanceOf(ReadStateError);
  });
});

describe('Antigravity read state', () => {
  const ag = (id: string, lastActivityAt: number) => session(`antigravity:${id}`, lastActivityAt, 'antigravity');
  const T = 1_800_000_000_000;
  const state = (source: AntigravityReadSource, file: string, now: () => number = () => T) => new ReadState(fakeOrca({}).runtime, join(dir, file), now, awake, source);

  it("follows Antigravity's own marks and rule", () => {
    const { source } = fakeAntigravity(
      { seen: { viewedAt: T + 2_000 }, changed: { viewedAt: T - 1 }, manual: { viewedAt: T + 9_000, markedUnread: true }, busy: { viewedAt: 0 }, archived: { hidden: true } },
      ['busy'],
    );
    const read = state(source, 'ag-a.json');
    const ids = ['seen', 'changed', 'manual', 'busy', 'archived', 'never'];
    const shown = read.apply(ids.map((id) => ag(id, T + 1_000)));
    expect(shown.map((s) => Boolean(s.unread))).toEqual([false, true, true, false, false, true]);
    // Open on a phone: not unread there.
    expect(read.apply([ag('changed', T + 1_000)], new Set(['antigravity:changed']))[0]!.unread).toBeUndefined();
    // Changed since viewed, whatever else holds (busy, marked unread).
    expect(ids.map((id) => read.unseen(ag(id, T + 1_000)))).toEqual([false, true, false, true, true, true]);
    // No read state from Antigravity at all: nothing to go by.
    const none = state(noAg, 'ag-b.json');
    expect([none.isUnread(ag('never', T)), none.unseen(ag('never', T))]).toEqual([false, false]);
  });

  it('records views and marks the way the app does', async () => {
    const { source, calls } = fakeAntigravity({ x: { viewedAt: T - 5_000 }, flagged: { viewedAt: T - 5_000, markedUnread: true } });
    const read = state(source, 'ag-c.json');
    const x = ag('x', T - 1_000);
    expect(read.isUnread(x)).toBe(true);
    await read.mark(x, true);
    expect(calls.at(-1)).toEqual({ ids: ['x'], change: { viewedAt: T, markedUnread: false } });
    expect(read.isUnread(x)).toBe(false);
    await read.mark(x, false);
    expect(calls.at(-1)).toEqual({ ids: ['x'], change: { markedUnread: true } });
    expect(read.isUnread(x)).toBe(true);

    // While open on a phone, views leave "marked unread" alone, as on the desktop.
    const flagged = ag('flagged', T - 1_000);
    expect(read.unseen(flagged)).toBe(true);
    await read.viewed(flagged, T - 1_000);
    expect(calls.at(-1)).toEqual({ ids: ['flagged'], change: { viewedAt: T - 1_000 } });
    expect([read.unseen(flagged), read.isUnread(flagged)]).toEqual([false, true]);
    // Opening one marked unread marks it read, as opening it in the app does; others are left alone.
    const before = calls.length;
    expect(await read.opened(flagged)).toBe(true);
    expect(calls.at(-1)).toEqual({ ids: ['flagged'], change: { viewedAt: T, markedUnread: false } });
    expect(read.isUnread(flagged)).toBe(false);
    expect(await read.opened(flagged)).toBe(false);
    expect(await read.opened(session('codex:c', T))).toBe(false);
    expect(calls.length).toBe(before + 1);
  });

  it('keeps changes while Antigravity is closed and hands them over once it runs', async () => {
    const file = 'ag-d.json';
    let now = T;
    const { source, calls, state: app } = fakeAntigravity({ x: { viewedAt: T - 5_000 } });
    app.running = false;
    const read = state(source, file, () => now);
    const x = ag('x', T - 1_000);
    await read.mark(x, false);
    now = T + 10;
    await read.viewed(x, T - 1_000);
    expect([read.isUnread(x), read.unseen(x)]).toEqual([true, false]);
    read.flush();
    // Merged, in the order they were made.
    expect(JSON.parse(readFileSync(join(dir, file), 'utf8')).antigravity).toEqual({ 'antigravity:x': { markedUnread: true, viewedAt: T - 1_000, at: T + 10 } });

    // Restarted daemon, app still closed.
    const again = state(source, file, () => T + 60_000);
    expect(again.isUnread(x)).toBe(true);
    expect(await again.flushAntigravity()).toBe(false);
    // Failing on its side right after it starts: kept for another try.
    app.running = true;
    app.refuse = new AntigravityMarkError('HTTP 503', 'failing');
    expect(await again.flushAntigravity()).toBe(false);
    app.refuse = undefined;
    expect(await again.flushAntigravity()).toBe(true);
    expect(calls.at(-1)).toEqual({ ids: ['x'], change: { markedUnread: true, viewedAt: T - 1_000 } });
    expect([again.isUnread(x), again.unseen(x)]).toEqual([true, false]);
    expect(await again.flushAntigravity()).toBe(false);
    again.flush();
    expect(JSON.parse(readFileSync(join(dir, file), 'utf8')).antigravity).toEqual({});
  });

  it('drops a waiting change the desktop overtook or the app refuses', async () => {
    const { source, calls, state: app, changedAt, files } = fakeAntigravity({ desk: { viewedAt: T - 5_000 }, gone: {}, ok: {} });
    app.running = false;
    const read = state(source, 'ag-e.json');
    for (const id of ['desk', 'gone', 'ok']) await read.mark(ag(id, T - 1_000), false);
    // `desk` was viewed on the desktop after the phone's change.
    files.desk = { viewedAt: T + 1 };
    changedAt.desk = T + 1;
    app.running = true;
    app.during = () => {
      app.refuse = calls.at(-1)!.ids[0] === 'gone' ? new AntigravityMarkError('not found', 'not_found') : undefined;
    };
    expect(await read.flushAntigravity()).toBe(true);
    expect(calls.slice(3).map((c) => c.ids[0])).toEqual(['gone', 'ok']);
    expect(read.isUnread(ag('desk', T - 1_000))).toBe(false); // the desktop's state stands
    expect(read.isUnread(ag('gone', T - 1_000))).toBe(true); // `gone` has no read state left (its own file: none)
    expect(await read.flushAntigravity()).toBe(false);
  });

  it('keeps a change made while an earlier one goes over, and sends it next', async () => {
    let now = T;
    const { source, calls, state: app } = fakeAntigravity({ x: { viewedAt: T - 5_000 } });
    app.running = false;
    const read = state(source, 'ag-h.json', () => now);
    const x = ag('x', T - 1_000);
    await read.mark(x, true);
    app.running = true;
    now = T + 100;
    // The phone marks it unread (at T+100) while the waiting "read" goes over; the app writes its
    // file for that at T+101 and answers at T+102.
    app.clock = T + 101;
    app.during = () => {
      void read.mark(x, false);
      now = T + 102;
    };
    expect(await read.flushAntigravity()).toBe(true);
    app.during = undefined;
    expect(read.isUnread(x)).toBe(true);
    expect(await read.flushAntigravity()).toBe(true);
    // (The first try, while the app was closed, then what went over.)
    expect(calls.slice(1).map((c) => c.change)).toEqual([{ viewedAt: T, markedUnread: false }, { markedUnread: true }]);
    expect(read.isUnread(x)).toBe(true);
  });

  it('goes on past a change the app keeps failing on, and gives that one up after a few rounds', async () => {
    const { source, calls, state: app } = fakeAntigravity({ bad: {}, good: {} });
    app.running = false;
    const read = state(source, 'ag-i.json');
    await read.mark(ag('bad', T - 1_000), false);
    await read.mark(ag('good', T - 1_000), false);
    app.running = true;
    app.during = () => {
      app.refuse = calls.at(-1)!.ids[0] === 'bad' ? new AntigravityMarkError('HTTP 500', 'failing') : undefined;
    };
    expect(await read.flushAntigravity()).toBe(true);
    expect(calls.slice(2).map((c) => c.ids[0])).toEqual(['bad', 'good']);
    for (let i = 0; i < 6; i++) await read.flushAntigravity();
    // Five tries in all, then it is given up.
    expect(calls.filter((c) => c.ids[0] === 'bad').length).toBe(1 + 5);
    expect(read.isUnread(ag('bad', T - 1_000))).toBe(true); // never viewed: unread by the app's own rule
    read.flush();
    expect(JSON.parse(readFileSync(join(dir, 'ag-i.json'), 'utf8')).antigravity).toEqual({});
  });

  it('reports a refused mark and shows the state as it was', async () => {
    const { source, state: app } = fakeAntigravity({ x: { viewedAt: T - 5_000 } });
    app.refuse = new AntigravityMarkError('HTTP 400', 'failed');
    const read = state(source, 'ag-f.json');
    await expect(read.mark(ag('x', T - 1_000), true)).rejects.toBeInstanceOf(ReadStateError);
    expect(read.isUnread(ag('x', T - 1_000))).toBe(true);
  });

  it('forgets the Antigravity marks older versions kept here (its own state counts now)', () => {
    const file = join(dir, 'ag-g.json');
    writeFileSync(file, JSON.stringify({ baseline: 1, read: { 'antigravity:x': T * 2, 'codex:y': T * 2 }, unread: { 'antigravity:z': true } }));
    const read = new ReadState(fakeOrca({}).runtime, file, () => T, awake, fakeAntigravity().source);
    expect(read.isUnread(ag('x', T))).toBe(true);
    expect(read.isUnread(session('codex:y', T))).toBe(false);
    read.flush();
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ baseline: 1, read: { 'codex:y': T * 2 }, unread: {}, antigravity: {} });
  });
});

describe('image size', () => {
  const png = (w: number, h: number) => {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0);
    ihdr.writeUInt32BE(h, 4);
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from([0, 0, 0, 13]), Buffer.from('IHDR'), ihdr, deflateSync(Buffer.alloc(1))]);
  };
  const jpeg = (w: number, h: number) => {
    const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x10, ...Buffer.from('JFIF\0'), 1, 1, 0, 0, 1, 0, 1, 0, 0]);
    const sof = Buffer.from([0xff, 0xc0, 0x00, 0x11, 8, h >> 8, h & 0xff, w >> 8, w & 0xff, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
    return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof, Buffer.from([0xff, 0xd9])]);
  };

  it('reads PNG, JPEG and GIF headers', () => {
    expect(imageSize(png(1206, 2622))).toEqual({ width: 1206, height: 2622 });
    expect(imageSize(jpeg(1600, 900))).toEqual({ width: 1600, height: 900 });
    expect(imageSize(Buffer.from('GIF89a\x40\x01\xf0\x00', 'latin1'))).toEqual({ width: 320, height: 240 });
    expect(imageSize(Buffer.from('not an image'))).toBeUndefined();
    expect(base64ImageSize(jpeg(640, 480).toString('base64'))).toEqual({ width: 640, height: 480 });
  });

  it('reads files and survives missing ones', () => {
    const path = join(dir, 'shot.png');
    writeFileSync(path, png(800, 600));
    expect(fileImageSize(path)).toEqual({ width: 800, height: 600 });
    expect(fileImageSize(join(dir, 'missing.png'))).toBeUndefined();
  });
});
