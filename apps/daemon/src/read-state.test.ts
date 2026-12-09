import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';
import type { Session } from '@agent-relay/protocol';
import { base64ImageSize, fileImageSize, imageSize } from './image-size';
import { OrcaRuntimeError, type OrcaRuntime } from './orca-runtime';
import { ReadState, ReadStateError } from './read-state';

const dir = mkdtempSync(join(tmpdir(), 'ar-read-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const session = (id: string, lastActivityAt: number, source: Session['source'] = 'antigravity'): Session => ({
  id,
  source,
  agent: source === 'orca' ? 'claude' : 'antigravity',
  surface: 'chat',
  title: id,
  status: 'idle',
  lastActivityAt,
});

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
  it('counts sessions from before the first run as read, newer activity as unread', () => {
    let now = 1_000;
    const state = new ReadState(fakeOrca({}).runtime, join(dir, 'a.json'), () => now);
    expect(state.apply([session('antigravity:old', 900)])[0]!.unread).toBeUndefined();
    now = 2_000;
    const [fresh] = state.apply([session('antigravity:new', 1_500)]);
    expect(fresh!.unread).toBe(true);
  });

  it('marks read and unread, and remembers it across restarts', async () => {
    let now = 1_000;
    const file = join(dir, 'b.json');
    const state = new ReadState(fakeOrca({}).runtime, file, () => now);
    const s = session('antigravity:x', 1_500);
    now = 2_000;
    await state.mark(s, true);
    expect(state.isUnread(s)).toBe(false);
    await state.mark(s, false);
    expect(state.isUnread(s)).toBe(true);
    state.flush();
    const again = new ReadState(fakeOrca({}).runtime, file, () => now);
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
    const state = new ReadState(fakeOrca({}).runtime, join(dir, 'e.json'), () => now);
    now = 3_000;
    const s = session('antigravity:open', 2_000);
    expect(state.apply([s], new Set([s.id]))[0]!.unread).toBeUndefined();
    // Closed again: what arrived while it was open stays read.
    expect(state.apply([s])[0]!.unread).toBeUndefined();
    expect(state.apply([{ ...s, lastActivityAt: 4_000 }])[0]!.unread).toBe(true);
  });

  it("follows Orca's verdict and marks read through agentActivity.setRead", async () => {
    const pane = 'structured-agent-session-abc:1234';
    const ps = { worktrees: [{ agents: [{ paneKey: pane, orcaSessionId: 'abc', activity: { listed: true, unread: true, sortAt: 1_700 } }, { paneKey: 'tab:9', orcaSessionId: null, activity: { listed: false } }] }] };
    const { runtime, calls } = fakeOrca(ps);
    const state = new ReadState(runtime, join(dir, 'c.json'));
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
    const state = new ReadState(runtime, join(dir, 'f.json'));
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
    const state = new ReadState(runtime, join(dir, 'g.json'), () => 5_000);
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
    const state = new ReadState(fakeOrca({}).runtime, file, () => now);
    now = 2_000;
    await state.mark(session('antigravity:kept', 1_500), true);
    state.prune([], new Set(['antigravity']));
    expect(state.isUnread(session('antigravity:kept', 1_900))).toBe(false);
    state.prune([]);
    expect(state.isUnread(session('antigravity:kept', 1_900))).toBe(true);

    let slow = false;
    const ps = { worktrees: [{ agents: [{ paneKey: 'p', orcaSessionId: 'abc', activity: { unread: true } }] }] };
    const runtime = {
      async call(method: string) {
        if (slow) throw new OrcaRuntimeError(`${method}: Orca did not answer in time`, 'runtime_timeout');
        return ps;
      },
    } as unknown as OrcaRuntime;
    const orca = new ReadState(runtime, join(dir, 'i.json'));
    await orca.refreshOrca();
    slow = true;
    expect(await orca.refreshOrca()).toBe(false);
    expect(orca.isUnread(session('orca:abc', 1, 'orca'))).toBe(true);
  });

  it("explains that Orca marks unread only with its window open", async () => {
    const ps = { worktrees: [{ agents: [{ paneKey: 'p', orcaSessionId: 'abc', activity: { unread: false } }] }] };
    const state = new ReadState(fakeOrca(ps, new OrcaRuntimeError('agentActivity.setRead: no window', 'agent_activity_needs_desktop_window')).runtime, join(dir, 'd.json'));
    await state.refreshOrca();
    await expect(state.mark(session('orca:abc', 1, 'orca'), false)).rejects.toMatchObject({ reason: 'needs_desktop' });
    await expect(state.mark(session('orca:other', 1, 'orca'), true)).rejects.toBeInstanceOf(ReadStateError);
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
