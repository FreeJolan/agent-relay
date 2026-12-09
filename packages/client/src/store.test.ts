import { describe, expect, it } from 'vitest';
import type { Session } from '@agent-relay/protocol';
import { SessionStore, sortSessions } from './store';

const s = (id: string, status: Session['status'], lastActivityAt: number): Session => ({
  id,
  source: 'orca',
  agent: 'claude',
  surface: 'chat',
  title: id,
  status,
  lastActivityAt,
});

describe('SessionStore', () => {
  it('applies a snapshot, then patches in order', () => {
    const store = new SessionStore();
    let notified = 0;
    store.subscribe(() => notified++);
    store.apply({ type: 'sessions', rev: 3, sessions: [s('a', 'idle', 1), s('b', 'idle', 2)], errors: [] });
    expect(store.list().map((x) => x.id)).toEqual(['b', 'a']);
    store.apply({ type: 'sessions_patch', baseRev: 3, rev: 4, upserts: [s('a', 'running', 3)], removed: ['b'], errors: [] });
    expect(store.list().map((x) => `${x.id}:${x.status}`)).toEqual(['a:running']);
    expect(store.rev).toBe(4);
    expect(notified).toBe(2);
  });

  it('ignores patches before the first snapshot and asks for a resync after a gap', () => {
    const store = new SessionStore();
    expect(store.apply({ type: 'sessions_patch', baseRev: 0, rev: 1, upserts: [], removed: [], errors: [] })).toEqual({ resync: false });
    store.apply({ type: 'sessions', rev: 5, sessions: [], errors: [] });
    expect(store.apply({ type: 'sessions_patch', baseRev: 4, rev: 5, upserts: [], removed: [], errors: [] })).toEqual({ resync: false });
    expect(store.apply({ type: 'sessions_patch', baseRev: 7, rev: 8, upserts: [], removed: [], errors: [] })).toEqual({ resync: true });
  });

  it('keeps per-session history and the Mac clock offset', () => {
    const store = new SessionStore();
    store.apply({ type: 'welcome', machineId: 'm', machineName: 'Mac', daemonVersion: '1', serverTime: 1_500 }, 1_000);
    expect(store.machine?.clockOffsetMs).toBe(500);
    store.apply({ type: 'history', sessionId: 'a', events: [{ sessionId: 'a', seq: 0, kind: 'user_msg', text: 'hi' }] }, 2_000);
    expect(store.history('a')?.events).toHaveLength(1);
  });
});

describe('sortSessions', () => {
  it('puts sessions waiting on the user first', () => {
    const sorted = sortSessions([s('idle', 'idle', 9), s('ask', 'waiting_answer', 1), s('run', 'running', 5)]);
    expect(sorted.map((x) => x.id)).toEqual(['ask', 'run', 'idle']);
  });
});

describe('SessionStore history paging', () => {
  const ev = (seq: number, text = `e${seq}`) => ({ sessionId: 'a', seq, kind: 'assistant_msg' as const, text });

  it('prepends older pages and keeps them when a new window arrives', () => {
    const store = new SessionStore();
    store.apply({ type: 'history', sessionId: 'a', events: [ev(30), ev(40)], hasMore: true, stable: true });
    store.apply({ type: 'history', sessionId: 'a', events: [ev(10), ev(20), ev(30)], hasMore: false, before: 30, stable: true });
    expect(store.history('a')!.events.map((e) => e.seq)).toEqual([10, 20, 30, 40]);
    expect(store.history('a')!.hasMore).toBe(false);
    // Live push: newest window starts at 30 and has a new event 50.
    store.apply({ type: 'history', sessionId: 'a', events: [ev(30), ev(40, 'edited'), ev(50)], hasMore: true, stable: true });
    const h = store.history('a')!;
    expect(h.events.map((e) => e.seq)).toEqual([10, 20, 30, 40, 50]);
    expect(h.events[3]!.text).toBe('edited');
    expect(h.hasMore).toBe(false);
  });

  it('merges deltas from their first seq on', () => {
    const store = new SessionStore();
    store.apply({ type: 'history', sessionId: 'a', events: [ev(10), ev(20), ev(30)], hasMore: true, stable: true });
    // 30 changed (a step finished) and 40 is new.
    store.apply({ type: 'history', sessionId: 'a', events: [ev(30, 'done'), ev(40)], hasMore: true, stable: true, from: 30 });
    const h = store.history('a')!;
    expect(h.events.map((e) => `${e.seq}:${e.text}`)).toEqual(['10:e10', '20:e20', '30:done', '40:e40']);
    expect(h.hasMore).toBe(true);
    // A delta without anything to merge into is taken as is.
    store.apply({ type: 'history', sessionId: 'b', events: [ev(5)], stable: true, from: 5 });
    expect(store.history('b')!.events.map((e) => e.seq)).toEqual([5]);
    expect(store.history('b')!.hasMore).toBe(true);
  });

  it("shows the phone's copy until the Mac continues or replaces it", () => {
    const store = new SessionStore();
    store.seedHistory('a', { events: [ev(10), ev(20, 'working')], hasMore: true, stable: true });
    expect(store.history('a')!.cached).toBe(true);
    // A seed never overwrites what the Mac already sent.
    store.seedHistory('a', { events: [ev(1)], hasMore: false, stable: true });
    expect(store.history('a')!.events.map((e) => e.seq)).toEqual([10, 20]);
    // The Mac continues it from seq 20 (it changed) ...
    store.apply({ type: 'history', sessionId: 'a', events: [ev(20, 'done'), ev(30)], hasMore: true, stable: true, from: 20 });
    let h = store.history('a')!;
    expect(h.events.map((e) => `${e.seq}:${e.text}`)).toEqual(['10:e10', '20:done', '30:e30']);
    expect(h.cached).toBeUndefined();
    // ... or, when the copy is too old to continue, replaces all of it.
    store.apply({ type: 'history', sessionId: 'a', events: [ev(90), ev(95)], hasMore: true, stable: true, reset: true });
    h = store.history('a')!;
    expect(h.events.map((e) => e.seq)).toEqual([90, 95]);
    expect(h.hasMore).toBe(true);
  });

  it('replaces a copy that a plain window does not continue, so no hole is left', () => {
    const store = new SessionStore();
    // The phone's own copy, answered by a Mac that ignores `have` (0.8) with a plain window.
    store.seedHistory('a', { events: [ev(10), ev(20)], hasMore: true, stable: true });
    store.apply({ type: 'history', sessionId: 'a', events: [ev(90), ev(95)], hasMore: true, stable: true });
    expect(store.history('a')!.events.map((e) => e.seq)).toEqual([90, 95]);
    // A copy held from earlier that ends before the new window starts.
    store.apply({ type: 'history', sessionId: 'b', events: [ev(10), ev(20)], hasMore: false, stable: true });
    store.apply({ type: 'history', sessionId: 'b', events: [ev(90), ev(95)], hasMore: true, stable: true });
    expect(store.history('b')!.events.map((e) => e.seq)).toEqual([90, 95]);
    expect(store.history('b')!.hasMore).toBe(true);
  });

  it('replaces unstable histories and ignores pages for them', () => {
    const store = new SessionStore();
    store.apply({ type: 'history', sessionId: 'a', events: [ev(0), ev(1)] });
    store.apply({ type: 'history', sessionId: 'a', events: [ev(0)], before: 0 });
    expect(store.history('a')!.events).toHaveLength(2);
    store.apply({ type: 'history', sessionId: 'a', events: [ev(0, 'x')] });
    expect(store.history('a')!.events.map((e) => e.text)).toEqual(['x']);
  });

  it('keeps the latest self-check and forgets it on clear', () => {
    const store = new SessionStore();
    const check = { id: 'orca.app', group: 'orca' as const, label: 'Orca', level: 'warn' as const, detail: 'Not open' };
    store.apply({ type: 'health', reqId: 'q1', checkedAt: 5, checks: [check] });
    expect(store.health).toEqual({ checkedAt: 5, checks: [check] });
    store.clear();
    expect(store.health).toBeUndefined();
  });
});
