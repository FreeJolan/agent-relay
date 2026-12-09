import { describe, expect, it } from 'vitest';
import { eventsFor } from '../snapshot';
import { antigravityToolDetail, buildDiff, claudeToolDetail, diffLines } from './tool-detail';

describe('tool details', () => {
  it('diffs an edit with a little context and marks gaps', () => {
    const before = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'].join('\n');
    const after = ['a', 'B', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'J'].join('\n');
    expect(diffLines(before, after)).toEqual([' a', '-b', '+B', ' c', ' d', ' e', '@@', ' g', ' h', ' i', '-j', '+J']);
    expect(diffLines('', 'new')).toEqual(['+new']);
    const diff = buildDiff([diffLines('x', 'y'), diffLines('1', '2')]);
    expect(diff).toEqual({ diff: '-x\n+y\n@@\n-1\n+2', added: 2, removed: 2 });
  });

  it('caps very long diffs', () => {
    const big = Array.from({ length: 1_000 }, (_, i) => `line ${i}`).join('\n');
    const detail = claudeToolDetail('Write', { file_path: '/a.ts', content: big });
    expect(detail).toMatchObject({ kind: 'edit', path: '/a.ts', write: true, added: 1_000, removed: 0, truncated: true });
  });

  it('describes Claude tools', () => {
    expect(claudeToolDetail('Read', { file_path: '/x/y.ts' })).toEqual({ kind: 'read', path: '/x/y.ts' });
    expect(claudeToolDetail('Grep', { pattern: 'foo', path: 'src' })).toEqual({ kind: 'search', pattern: 'foo', path: 'src' });
    expect(claudeToolDetail('WebSearch', { query: 'expo' })).toEqual({ kind: 'web', query: 'expo' });
    expect(claudeToolDetail('Agent', { description: 'Find usages', subagent_type: 'Explore' })).toEqual({ kind: 'agent', description: 'Find usages', agentType: 'Explore' });
    expect(
      claudeToolDetail('TodoWrite', {
        todos: [
          { content: 'Write tests', activeForm: 'Writing tests', status: 'in_progress' },
          { content: 'Ship', activeForm: 'Shipping', status: 'pending' },
        ],
      }),
    ).toEqual({ kind: 'todos', items: [{ text: 'Write tests', status: 'in_progress', active: 'Writing tests' }, { text: 'Ship', status: 'pending' }] });
    expect(claudeToolDetail('AskUserQuestion', { questions: [{ question: 'Which?', options: [{ label: 'A' }, { label: 'B' }] }] })).toEqual({
      kind: 'question',
      questions: [{ question: 'Which?', options: ['A', 'B'] }],
    });
    expect(claudeToolDetail('ExitPlanMode', { plan: '# Plan' })).toEqual({ kind: 'plan', plan: '# Plan' });
    expect(claudeToolDetail('mcp__github__create_issue', { title: 'x', query: 'bug' })).toEqual({ kind: 'mcp', server: 'github', tool: 'create_issue', arg: 'bug' });
    expect(claudeToolDetail('Skill', { skill: 'x' })).toBeUndefined();
  });

  it('describes Antigravity tools', () => {
    expect(antigravityToolDetail('run_command', { CommandLine: 'ls -la' })).toEqual({ kind: 'shell', command: 'ls -la' });
    expect(antigravityToolDetail('edit_file', { Path: '/a.md', Target: 'old', Replacement: 'new' })).toMatchObject({ kind: 'edit', diff: '-old\n+new' });
    expect(antigravityToolDetail('update_steps', { steps: [{ status: 'done', title: 'One' }, { status: 'in_progress', title: 'Two' }] })).toEqual({
      kind: 'todos',
      items: [
        { text: 'One', status: 'completed' },
        { text: 'Two', status: 'in_progress' },
      ],
    });
  });

  it('gives older apps the 0.6 history shape', () => {
    const events = eventsFor(new Set(), [
      { sessionId: 's', seq: 1, kind: 'thinking', text: 'hmm' },
      { sessionId: 's', seq: 2, kind: 'notice', notice: 'compacted' },
      { sessionId: 's', seq: 3, kind: 'user_msg', text: 'look', images: [{ id: '3.1' }] },
      { sessionId: 's', seq: 4, kind: 'tool_call', tool: { name: 'Bash', summary: 'ls', callId: 'c', detail: { kind: 'shell', command: 'ls' } } },
      { sessionId: 's', seq: 5, kind: 'tool_result', text: 'y'.repeat(2_000), tool: { name: 'Bash', state: 'done', callId: 'c', truncated: true } },
    ]);
    expect(events).toEqual([
      { sessionId: 's', seq: 3, kind: 'user_msg', text: 'look' },
      { sessionId: 's', seq: 4, kind: 'tool_call', tool: { name: 'Bash', summary: 'ls' } },
      { sessionId: 's', seq: 5, kind: 'tool_result', text: `${'y'.repeat(599)}…`, tool: { name: 'Bash', state: 'done' } },
    ]);
    const rich = [{ sessionId: 's', seq: 1, kind: 'thinking' as const, text: 'hmm' }];
    expect(eventsFor(new Set(['rich-history']), rich)).toBe(rich);
  });
});

describe('history deltas', () => {
  it('finds the first new or changed seq', async () => {
    const { firstChangedSeq, seqHashes } = await import('../snapshot');
    const e = (seq: number, text: string) => ({ sessionId: 's', seq, kind: 'assistant_msg' as const, text });
    const before = seqHashes([e(1, 'a'), e(2, 'b'), e(3, 'c')]);
    expect(firstChangedSeq(before, seqHashes([e(2, 'b'), e(3, 'c'), e(4, 'd')]))).toBe(4);
    expect(firstChangedSeq(before, seqHashes([e(2, 'b'), e(3, 'C')]))).toBe(3);
    expect(firstChangedSeq(before, seqHashes([e(2, 'b')]))).toBeUndefined();
  });
});
