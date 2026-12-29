import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, describe, expect, it } from 'vitest';
import { CodexAdapter, codexToolSummary, decodeEntities } from './codex';

const root = mkdtempSync(join(tmpdir(), 'ar-codex-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const done = '01a20c94-6f1e-7ea3-9c58-b41fcbf067e3';
const busy = '01a20c60-519a-7d91-9a0c-4eb56c81bfbd';
const archived = '01a207c1-06db-7520-be50-cf75071d3a92';

const line = (type: string, payload: Record<string, unknown>, ts = '2026-11-24T08:00:00Z') => JSON.stringify({ timestamp: ts, type, payload });
const msg = (role: string, kind: string, text: string) => line('response_item', { type: 'message', role, content: [{ type: kind, text }] });

const day = join(root, 'sessions', '2026', '11', '24');
mkdirSync(day, { recursive: true });
writeFileSync(
  join(root, 'session_index.jsonl'),
  [
    JSON.stringify({ id: done, thread_name: 'Old name', updated_at: '2026-11-24T07:00:00Z' }),
    JSON.stringify({ id: busy, thread_name: 'Investigate the build error', updated_at: '2026-11-24T07:06:16Z' }),
    JSON.stringify({ id: archived, thread_name: 'Archived', updated_at: '2026-11-23T09:00:00Z' }),
    JSON.stringify({ id: done, thread_name: 'Map the dependencies', updated_at: '2026-11-24T08:03:12Z' }),
  ].join('\n') + '\n',
);
writeFileSync(
  join(day, `rollout-2026-11-24T16-03-04-${done}.jsonl`),
  [
    line('session_meta', { id: done, cwd: '/Users/me/proj/shop' }),
    line('event_msg', { type: 'task_started' }),
    msg('developer', 'input_text', 'You are Codex'),
    line('response_item', {
      type: 'message',
      role: 'user',
      content: [
        { type: 'input_text', text: '# AGENTS.md instructions for /Users/me/proj\n<INSTRUCTIONS>…' },
        { type: 'input_text', text: '<environment_context>\n  <cwd>/Users/me/proj</cwd>' },
        { type: 'input_text', text: 'Draw a sketch&#x9;please' },
      ],
    }),
    msg('assistant', 'output_text', 'Let me read the code first.'),
    line('response_item', { type: 'custom_tool_call', name: 'exec', call_id: 'c1', input: 'const r = await tools.exec_command({cmd:"cat README.md"});' }),
    line('response_item', { type: 'custom_tool_call_output', call_id: 'c1', output: [{ type: 'input_text', text: 'Script completed' }] }),
    line('response_item', { type: 'function_call', name: 'shell', call_id: 'c2', arguments: JSON.stringify({ command: ['bash', '-lc', 'npm test'] }) }),
    line('response_item', { type: 'function_call_output', call_id: 'c2', output: JSON.stringify({ output: 'ok 3 tests' }) }),
    msg('assistant', 'output_text', 'Done.'),
    line('event_msg', { type: 'task_complete' }),
  ].join('\n') + '\n',
);
const busyPath = join(day, `rollout-2026-11-24T15-06-08-${busy}.jsonl`);
writeFileSync(busyPath, [line('session_meta', { id: busy, cwd: '/Users/me/proj/web' }), line('event_msg', { type: 'task_started' }), msg('user', 'input_text', 'Take a look')].join('\n') + '\n');

describe('codex adapter', () => {
  const adapter = new CodexAdapter(root);

  it('lists recent threads with their latest title, folder, status and last reply; skips archived ones', async () => {
    const sessions = await adapter.listSessions();
    expect(sessions.map((s) => s.id)).toEqual([`codex:${done}`, `codex:${busy}`]);
    expect(sessions[0]).toMatchObject({ source: 'codex', agent: 'codex', title: 'Map the dependencies', project: 'shop', status: 'idle', summary: 'Done.' });
    expect(sessions[0]!.canSend).toBeUndefined();
    expect(sessions[1]).toMatchObject({ status: 'running', project: 'web' });
    expect(adapter.workspacePath(done)).toBe('/Users/me/proj/shop');
  });

  it('treats an unfinished turn in a file that stopped moving as idle', async () => {
    const old = new Date(Date.now() - 60 * 60_000);
    utimesSync(busyPath, old, old);
    const sessions = await new CodexAdapter(root).listSessions();
    expect(sessions.find((s) => s.id === `codex:${busy}`)?.status).toBe('idle');
  });

  it('reads history without injected context, with tool summaries, and pages by line number', async () => {
    const page = await adapter.readSession(done, { limit: 100 });
    expect(page.stable).toBe(true);
    expect(page.events.map((e) => e.kind)).toEqual(['user_msg', 'assistant_msg', 'tool_call', 'tool_result', 'tool_call', 'tool_result', 'assistant_msg']);
    expect(page.events[0]!.text).toBe('Draw a sketch\tplease');
    expect(page.events[2]!.tool).toMatchObject({ name: 'exec', summary: 'cat README.md' });
    expect(page.events[4]!.tool).toMatchObject({ name: 'shell', summary: 'npm test' });
    expect(page.events[5]).toMatchObject({ text: 'ok 3 tests', tool: { name: 'shell' } });

    const newest = await adapter.readSession(done, { limit: 2 });
    expect(newest.hasMore).toBe(true);
    const older = await adapter.readSession(done, { limit: 100, before: newest.events[0]!.seq });
    expect(older.events.length + newest.events.length).toBe(page.events.length);
    expect(older.hasMore).toBe(false);
  });

  it('summarises patches and decodes entities', () => {
    expect(codexToolSummary('apply_patch', { input: '*** Begin Patch\n*** Update File: /Users/me/proj/a.ts\n@@' })).toBe('~/proj/a.ts');
    expect(decodeEntities('a&#x9;b &lt;c&gt; &amp;')).toBe('a\tb <c> &');
    expect(decodeEntities('&#x110000;')).toBe('&#x110000;');
  });

  it('keeps real answers but replaces a compaction handoff with one notice in both list and history', async () => {
    const home = join(root, 'compaction');
    const folder = join(home, 'sessions', '2026', '12', '29');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(home, 'session_index.jsonl'), JSON.stringify({ id: done, thread_name: 'Compact' }));
    const handoff = 'internal summary '.repeat(400);
    writeFileSync(join(folder, `rollout-date-${done}.jsonl`), [
      msg('assistant', 'output_text', 'Visible answer'),
      line('event_msg', { type: 'task_complete' }),
      line('event_msg', { type: 'task_started' }),
      msg('assistant', 'output_text', handoff),
      line('event_msg', { type: 'token_count' }),
      line('compacted', { message: 'Handoff:\n' + handoff }),
      line('event_msg', { type: 'item_completed', item: { type: 'ContextCompaction' } }),
      line('event_msg', { type: 'turn_aborted' }),
    ].join('\n'));
    const local = new CodexAdapter(home);
    expect((await local.listSessions())[0]?.summary).toBe('Visible answer');
    expect((await local.readSession(done, { limit: 10 })).events).toMatchObject([
      { seq: 0, kind: 'assistant_msg', text: 'Visible answer' },
      { seq: 5, kind: 'notice', notice: 'compacted' },
      { seq: 7, kind: 'notice', notice: 'interrupted' },
    ]);
  });

  it('pages retired rollouts from the desktop database and only serves embedded images', async () => {
    const home = join(root, 'db-only');
    mkdirSync(home);
    const state = new DatabaseSync(join(home, 'state_5.sqlite'));
    state.exec(`CREATE TABLE threads (id, cwd, name, title, preview, recency_at_ms, updated_at_ms,
      updated_at, archived, source, attached_thread_parent_id)`);
    const insert = state.prepare("INSERT INTO threads VALUES (?, '/work/mobile', ?, 'old title', '', NULL, ?, 0, ?, 'vscode', NULL)");
    insert.run(done, 'New title', Date.now(), 0);
    insert.run(busy, 'Long turn', Date.now(), 0);
    insert.run(archived, 'Hidden', Date.now(), 1);
    state.close();
    const history = new DatabaseSync(join(home, 'thread_history_1.sqlite'));
    history.exec(`CREATE TABLE thread_turns (thread_id, turn_id, status, rollout_ordinal, final_agent_item_id);
      CREATE TABLE thread_items (thread_id, turn_id, item_id, rollout_ordinal, created_at_ms, item_type, item_json)`);
    const turn = history.prepare("INSERT INTO thread_turns VALUES (?, 'turn', ?, 1, ?)");
    turn.run(done, 'completed', '4');
    turn.run(busy, 'inProgress', null);
    turn.run(archived, 'completed', null);
    const item = history.prepare("INSERT INTO thread_items VALUES (?, 'turn', ?, ?, 123, ?, ?)");
    const add = (seq: number, type: string, data: object) =>
      item.run(done, String(seq), seq, type, JSON.stringify({ id: String(seq), type, ...data }));
    add(1, 'userMessage', { content: [
      { type: 'text', text: 'Look' }, { type: 'image', url: 'data:image/png;base64,YWJj' },
      { type: 'localImage', path: join(home, 'state_5.sqlite') },
    ] });
    add(2, 'reasoning', { text: 'private' });
    add(3, 'commandExecution', { command: 'pwd', status: 'completed', aggregatedOutput: '/work/mobile' });
    add(4, 'agentMessage', { text: 'Ready' });
    history.close();

    const local = new CodexAdapter(home);
    const sessions = await local.listSessions();
    expect(sessions).toHaveLength(2);
    expect(sessions.find((s) => s.id === `codex:${done}`)).toMatchObject({ project: 'mobile', title: 'New title', status: 'idle', summary: 'Ready' });
    expect(sessions.find((s) => s.id === `codex:${busy}`)).toMatchObject({ status: 'running' });
    expect(sessions.some((s) => s.canSend)).toBe(false);
    const latest = await local.readSession(done, { limit: 2 });
    expect(latest.events.map((e) => e.text)).toEqual(['Ready']);
    expect(latest.hasMore).toBe(true);
    const middle = await local.readSession(done, { limit: 1, before: latest.events[0]!.seq });
    expect(middle.events.map((e) => e.kind)).toEqual(['tool_call', 'tool_result']);
    expect(middle.events[1]?.text).toBe('/work/mobile');
    const first = await local.readSession(done, { limit: 5, before: middle.events[0]!.seq });
    expect(first).toMatchObject({ hasMore: false, events: [{ text: 'Look', images: [{ id: 'db.1.1' }] }] });
    expect(await local.imageSource(done, { id: 'db.1.1' })).toEqual({ data: Buffer.from('abc'), mediaType: 'image/png' });
    await expect(local.imageSource(done, { id: 'db.1.2' })).rejects.toThrow();
    await expect(local.readSession(archived, { limit: 10 })).rejects.toThrow();
  });
});
