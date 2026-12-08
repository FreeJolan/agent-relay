import { describe, expect, it } from 'vitest';
import type { Session } from '@agent-relay/protocol';
import type { Adapter } from './adapters/types';
import { KEEP_LAST_GOOD_MS, MAX_LIST_AGE_MS, SessionRegistry } from './sessions';

function fakeAdapter(minListIntervalMs = 5_000) {
  let token = 'a';
  let calls = 0;
  const adapter: Adapter = {
    source: 'orca',
    minListIntervalMs,
    available: async () => true,
    changeToken: () => token,
    listSessions: async () => {
      calls += 1;
      const s: Session = { id: `orca:${calls}`, source: 'orca', agent: 'claude', surface: 'chat', title: 't', status: 'idle', lastActivityAt: calls };
      return [s];
    },
    readSession: async () => ({ events: [], hasMore: false, stable: false }),
  };
  return { adapter, setToken: (t: string) => (token = t), calls: () => calls };
}

describe('SessionRegistry change gating', () => {
  it('reuses the list while the change token is unchanged', async () => {
    const f = fakeAdapter();
    const registry = new SessionRegistry([f.adapter]);
    await registry.list({ now: 0 });
    await registry.list({ now: 10_000 });
    await registry.list({ now: 20_000 });
    expect(f.calls()).toBe(1);
  });

  it('re-lists when the token changes, but not faster than the minimum interval', async () => {
    const f = fakeAdapter(5_000);
    const registry = new SessionRegistry([f.adapter]);
    await registry.list({ now: 0 });
    f.setToken('b');
    await registry.list({ now: 2_000 });
    expect(f.calls()).toBe(1);
    await registry.list({ now: 6_000 });
    expect(f.calls()).toBe(2);
  });

  it('re-lists after the max age and on force', async () => {
    const f = fakeAdapter();
    const registry = new SessionRegistry([f.adapter]);
    await registry.list({ now: 0 });
    await registry.list({ now: MAX_LIST_AGE_MS + 1 });
    expect(f.calls()).toBe(2);
    await registry.list({ now: MAX_LIST_AGE_MS + 2, force: true });
    expect(f.calls()).toBe(3);
  });

  it('with an infinite max age only a token change triggers a re-list', async () => {
    const f = fakeAdapter();
    const registry = new SessionRegistry([f.adapter]);
    await registry.list({ now: 0 });
    await registry.list({ now: 10 * MAX_LIST_AGE_MS, maxAgeMs: Number.POSITIVE_INFINITY });
    expect(f.calls()).toBe(1);
    f.setToken('changed');
    await registry.list({ now: 11 * MAX_LIST_AGE_MS, maxAgeMs: Number.POSITIVE_INFINITY });
    expect(f.calls()).toBe(2);
  });
});

describe('SessionRegistry failures', () => {
  function flakyAdapter() {
    let failing = 0;
    let calls = 0;
    let token = 'a';
    const adapter: Adapter = {
      source: 'orca',
      minListIntervalMs: 5_000,
      available: async () => true,
      changeToken: () => token,
      listSessions: async () => {
        calls += 1;
        if (failing > 0) {
          failing -= 1;
          throw new Error('runtime_unavailable');
        }
        return [{ id: 'orca:x', source: 'orca', agent: 'claude', surface: 'chat', title: 't', status: 'running', lastActivityAt: 1 }];
      },
      readSession: async () => ({ events: [], hasMore: false, stable: false }),
    };
    return { adapter, fail: (n: number) => (failing = n), setToken: (t: string) => (token = t), calls: () => calls };
  }

  it('retries a failed list once', async () => {
    const f = flakyAdapter();
    const registry = new SessionRegistry([f.adapter], 0);
    f.fail(1);
    const { sessions, errors } = await registry.list({ now: 0 });
    expect(sessions.map((s) => s.id)).toEqual(['orca:x']);
    expect(errors).toEqual([]);
    expect(f.calls()).toBe(2);
  });

  it('keeps the last good list for a while when the source keeps failing, then tries again', async () => {
    const f = flakyAdapter();
    const registry = new SessionRegistry([f.adapter], 0);
    await registry.list({ now: 0 });
    f.fail(100);
    f.setToken('b');
    const failed = await registry.list({ now: 10_000 });
    expect(failed.sessions.map((s) => s.id)).toEqual(['orca:x']);
    expect(failed.errors[0]?.source).toBe('orca');
    // A failure is not cached against the token: the next poll after the interval lists again.
    const before = f.calls();
    await registry.list({ now: 16_000 });
    expect(f.calls()).toBeGreaterThan(before);
    const late = await registry.list({ now: KEEP_LAST_GOOD_MS + 1 });
    expect(late.sessions).toEqual([]);
  });
});
