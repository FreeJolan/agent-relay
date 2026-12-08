import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
  });
});
