import { once } from 'node:events';
import { chmodSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import { CodexAdapter } from './adapters/codex';
import { PendingStore } from './pending';
import { ReadState } from './read-state';

const id = '01a20c94-6f1e-7ea3-9c58-b41fcbf067e3';
const next = '01a20c60-519a-7d91-9a0c-4eb56c81bfbd';
const sessionId = `codex:${id}`;

async function startDesktop() {
  const root = mkdtempSync('/tmp/relay codex-');
  const adapter = new CodexAdapter(root);
  const desktop = adapter.desktop;
  const pending = new PendingStore();
  desktop.attach(pending);
  mkdirSync(join(root, 'agent-relay'), { mode: 0o700 });
  const server = createServer();
  const wss = new WebSocketServer({ server, path: '/rpc' });
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const replies: unknown[] = [];
  const thread = { id, name: 'App thread', cwd: root, updatedAt: 1_800_000_000, status: { type: 'idle', activeFlags: [] as string[] }, model: 'a' };
  const receipt = { revision: 'seen', firstUnread: { type: 'threadStart' } };
  const state = { turn: 'turn-1', disconnect: '', fail: '' };
  let peer: WebSocket;
  const send = (data: object) => peer.send(JSON.stringify(data));
  wss.on('connection', (ws) => {
    peer = ws;
    ws.on('message', (raw) => {
      const req = JSON.parse(raw.toString());
      if (!req.method) return replies.push(req);
      calls.push(req);
      if (req.method === 'initialized') return;
      if (req.method === state.disconnect) return ws.terminate();
      if (req.method === state.fail) return send({ id: req.id, error: { code: -32000, message: 'revision conflict' } });
      const responses: Record<string, unknown> = {
        initialize: { userAgent: 'codex/test' },
        'thread/list': { data: [thread], readStates: { [id]: receipt } },
        'thread/resume': { thread },
        'thread/turns/list': { data: [{ id: state.turn, status: state.turn ? 'inProgress' : 'completed' }] },
        'thread/start': { thread: { ...thread, id: next } },
        'turn/start': { turn: { id: state.turn } },
        'thread/readState/update': { readState: { revision: 'updated', firstUnread: null } },
        'model/list': { data: [{ model: 'a', displayName: 'Model A', supportedReasoningEfforts: [{ reasoningEffort: 'high' }] }] },
        'project/list': { data: [{ id: 'p', name: 'Phone', roots: [{ path: root }], updatedAt: thread.updatedAt }] },
      };
      send({ id: req.id, result: responses[req.method] ?? {} });
    });
  });
  server.listen(desktop.rpc.path);
  await once(server, 'listening');
  const sessions = await adapter.listSessions();
  const close = async () => {
    desktop.rpc.close();
    wss.close();
    server.close();
    await once(server, 'close');
    rmSync(root, { recursive: true, force: true });
  };
  return { root, adapter, desktop, pending, sessions, thread, state, calls, replies, send, close };
}

describe('Codex desktop over its local app-server socket', () => {
  let f: Awaited<ReturnType<typeof startDesktop>>;
  beforeEach(async () => { f = await startDesktop(); });
  afterEach(async () => f.close());

  it('lists without a JSONL index, resumes by id, and sends only uploaded paths and user text', async () => {
    expect(f.calls.map((r) => r.method)).toEqual(['initialize', 'initialized', 'thread/list']);
    expect(f.sessions[0]).toMatchObject({ id: sessionId, canSend: true, title: 'App thread' });
    const image = { path: '/tmp/test.jpg', mimeType: 'image/jpeg' as const };
    expect(await f.desktop.send(id, 'look', [image], false)).toEqual({ ok: true, delivery: 'user' });
    expect(f.calls.at(-2)?.params).toEqual({ threadId: id, excludeTurns: true });
    expect(f.calls.at(-1)).toMatchObject({ method: 'turn/start', params: { threadId: id, input: [
      { type: 'localImage', path: image.path }, { type: 'text', text: 'look', text_elements: [] },
    ] } });
    expect(f.calls.at(-1)?.params).not.toHaveProperty('approvalPolicy');
    expect((await f.desktop.send(next, 'not listed', [], false)).ok).toBe(false);
  });

  it('queues during a turn, steers and stops only a live turn, and never starts one on a stale steer', async () => {
    f.thread.status.type = 'active';
    expect((await f.adapter.listSessions())[0]?.status).toBe('running');
    await f.desktop.send(id, 'later', [], false);
    expect(f.calls.at(-1)?.method).toBe('thread/queue/add');
    await f.desktop.send(id, 'now', [], true);
    expect(f.calls.at(-1)).toMatchObject({ method: 'turn/steer', params: { expectedTurnId: 'turn-1' } });
    await f.desktop.stop(id);
    expect(f.calls.at(-1)).toMatchObject({ method: 'turn/interrupt', params: { threadId: id, turnId: 'turn-1' } });
    f.state.turn = '';
    expect((await f.desktop.send(id, 'stale', [], true)).ok).toBe(false);
    expect((await f.desktop.stop(id)).ok).toBe(true);
    expect(f.calls.filter((r) => r.method === 'turn/interrupt')).toHaveLength(1);
    expect(f.calls.some((r) => r.method === 'turn/start')).toBe(false);
  });

  it('validates selected workspaces, models and effort against the desktop', async () => {
    const targets = await f.desktop.targets();
    const workspace = targets!.workspaces[0]!;
    expect(workspace).toMatchObject({ name: 'Phone', path: f.root });
    expect((await f.desktop.create('/etc', 'go')).ok).toBe(false);
    expect((await f.desktop.create(workspace.id, 'go', 'a', 'unknown')).ok).toBe(false);
    expect(f.calls.some((r) => r.method === 'thread/start')).toBe(false);
    expect(await f.desktop.create(workspace.id, 'go', 'a', 'high')).toEqual({ ok: true, sessionId: `codex:${next}` });
    expect(f.calls.at(-2)?.params).toEqual({ cwd: f.root, projectId: 'p', threadSource: 'user', model: 'a' });
    expect(f.calls.at(-1)?.params).toMatchObject({ threadId: next, effort: 'high' });
    expect((await f.adapter.readSession(next, { limit: 10 })).events).toEqual([]);
    expect((await f.adapter.listSessions())[0]).toMatchObject({ id: `codex:${next}`, canSend: true, status: 'running' });
    expect(await f.desktop.options(id)).toMatchObject({ images: true, rename: true, model: 'a' });
    await f.desktop.setOption(id, 'effort', 'high');
    expect(f.calls.at(-1)).toMatchObject({ method: 'thread/settings/update', params: { threadId: id, effort: 'high' } });
    await f.desktop.rename(id, 'New title');
    expect(f.calls.at(-1)?.method).toBe('thread/name/set');
    await f.desktop.compact(id);
    expect(f.calls.at(-1)?.method).toBe('thread/compact/start');
  });

  it('joins a desktop request once even when the question predates the connection', async () => {
    f.thread.status = { type: 'active', activeFlags: ['waitingOnUserInput'] };
    expect((await f.adapter.listSessions())[0]?.status).toBe('waiting_desktop');
    await f.adapter.listSessions();
    expect(f.calls.filter((r) => r.method === 'thread/resume').map((r) => r.params)).toEqual([{ threadId: id, excludeTurns: true }]);
    f.send({ id: 7, method: 'item/tool/requestUserInput', params: {
      threadId: id, turnId: 't', questions: [{ id: 'answer', question: 'Which?', options: [] }],
    } });
    await vi.waitFor(() => expect(f.pending.all()).toHaveLength(1));
    f.desktop.rpc.close();
    expect(f.pending.all()).toHaveLength(0);
  });

  it('refuses to connect through a shared directory', async () => {
    f.desktop.rpc.close();
    chmodSync(join(f.root, 'agent-relay'), 0o755);
    expect(await f.adapter.listSessions()).toEqual([]);
    expect(await f.desktop.targets()).toBeUndefined();
    expect(f.calls.filter((r) => r.method === 'initialize')).toHaveLength(1);
  });

  it('marks the revision the phone saw and does not blindly retry a conflict', async () => {
    const marks = new ReadState(undefined, join(f.root, 'marks.json'));
    marks.codex = f.desktop;
    const session = f.sessions[0]!;
    expect(marks.apply([session])[0]!.unread).toBe(true);
    await marks.mark(session, true);
    expect(marks.isUnread(session)).toBe(false);
    expect(f.calls.at(-1)?.params).toEqual({ threadId: id, operation: { type: 'read' }, expectedRevision: 'seen' });
    f.state.fail = 'thread/readState/update';
    await expect(marks.mark(session, false)).rejects.toThrow(/revision conflict/);
    expect(f.calls.at(-1)?.params.expectedRevision).toBe('updated');
    expect(marks.isUnread(session)).toBe(false);
    marks.flush();
  });

  it('maps questions back to Codex ids, handles a desktop answer, and never approves automatically', async () => {
    const ask = (n: number, isSecret = false) => f.send({ id: n, method: 'item/tool/requestUserInput', params: {
      threadId: id, turnId: 't', questions: [{ id: 'region', header: 'Server', question: 'Where?', isSecret, options: [] }],
    } });
    ask(1);
    await vi.waitFor(() => expect(f.pending.forSession(sessionId)?.kind).toBe('question'));
    f.pending.resolve(f.pending.forSession(sessionId)!.id, { kind: 'answer', answers: { 'Where?': 'here' } });
    await vi.waitFor(() => expect(f.replies).toContainEqual({ id: 1, result: { answers: { region: { answers: ['here'] } } } }));
    ask(2, true);
    const prompt = (n: number) => f.send({ id: n, method: 'item/commandExecution/requestApproval', params: { threadId: id, command: 'npm test' } });
    prompt(3);
    await vi.waitFor(() => expect(f.pending.forSession(sessionId)?.kind).toBe('permission'));
    f.send({ method: 'serverRequest/resolved', params: { threadId: id, requestId: 3 } });
    await vi.waitFor(() => expect(f.pending.all()).toHaveLength(0));
    expect(f.replies).toHaveLength(1);
    prompt(4);
    await vi.waitFor(() => expect(f.pending.all()).toHaveLength(1));
    f.pending.resolve(f.pending.forSession(sessionId)!.id, { kind: 'decide', allow: true });
    await vi.waitFor(() => expect(f.replies.at(-1)).toEqual({ id: 4, result: { decision: 'accept' } }));
  });

  it('treats a disconnect after a write as uncertain and never replays it', async () => {
    f.state.disconnect = 'turn/start';
    expect(await f.desktop.send(id, 'once', [], false)).toMatchObject({ ok: false, uncertain: true });
    expect((await f.adapter.listSessions())[0]?.canSend).toBe(true);
    expect(f.calls.filter((r) => r.method === 'turn/start')).toHaveLength(1);
  });

  it('leaves restricted approvals on the desktop and declines only the displayed command', async () => {
    const ask = (requestId: number, params: object) => f.send({
      id: requestId, method: 'item/commandExecution/requestApproval',
      params: { threadId: id, kind: 'command', command: 'npm test', ...params },
    });
    ask(1, { kind: 'humanCommand' });
    ask(2, { additionalPermissions: { network: { enabled: true } } });
    ask(3, { availableDecisions: ['acceptForSession', 'decline'] });
    ask(4, { command: 'x'.repeat(4_001) });
    ask(5, { availableDecisions: ['accept', 'decline'] });
    await vi.waitFor(() => expect(f.pending.all()).toHaveLength(1));
    f.pending.resolve(f.pending.forSession(sessionId)!.id, { kind: 'decide', allow: false });
    await vi.waitFor(() => expect(f.replies).toEqual([{ id: 5, result: { decision: 'decline' } }]));
  });

  it('offers single-use approval or explicit turn cancellation when declining is unavailable', async () => {
    const choices = ['accept', { acceptWithExecpolicyAmendment: { execpolicy_amendment: ['echo'] } }, 'cancel'];
    const prompt = (n: number) => f.send({ id: n, method: 'item/commandExecution/requestApproval', params: {
      threadId: id, kind: 'command', command: 'echo test', availableDecisions: choices,
    } });
    for (const [n, allow] of [[8, false], [9, true]] as const) {
      prompt(n);
      await vi.waitFor(() => expect(f.pending.forSession(sessionId)).toMatchObject({ kind: 'permission', endsTurnOnDeny: true }));
      f.pending.resolve(f.pending.forSession(sessionId)!.id, { kind: 'decide', allow });
      await vi.waitFor(() => expect(f.replies.at(-1)).toEqual({ id: n, result: { decision: allow ? 'accept' : 'cancel' } }));
    }
  });
});
