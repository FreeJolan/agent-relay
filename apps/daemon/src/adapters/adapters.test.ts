import { describe, expect, it } from 'vitest';
import { antigravityStatus, antigravityToolSummary, parseSqlTime, parseSteps, stepsToEvents, userText } from './antigravity';
import { orcaAgentToSession, orcaEntriesToEvents, STALE_WORKING_MS } from './orca';

describe('orca adapter', () => {
  const now = 1_800_000_000_000;

  it('maps an agent to a session', () => {
    const session = orcaAgentToSession(
      {
        orcaSessionId: 'abc',
        kind: 'chat',
        agent: 'claude',
        state: 'blocked',
        repo: 'agent-relay',
        workspace: 'version-1.0',
        title: '  Relay  ',
        lastAssistantMessage: 'done',
        updatedAt: now - 1000,
      },
      now,
    );
    expect(session).toEqual({
      id: 'orca:abc',
      source: 'orca',
      agent: 'claude',
      surface: 'chat',
      title: 'Relay',
      project: 'agent-relay · version-1.0',
      status: 'waiting_answer',
      lastActivityAt: now - 1000,
      summary: 'done',
      canSend: true,
    });
  });

  it('treats a long-silent working agent as idle', () => {
    const fresh = orcaAgentToSession({ orcaSessionId: 'a', kind: 'terminal', state: 'working', updatedAt: now - 60_000 }, now);
    const stale = orcaAgentToSession({ orcaSessionId: 'b', kind: 'terminal', state: 'working', updatedAt: now - STALE_WORKING_MS - 1 }, now);
    expect(fresh.status).toBe('running');
    expect(stale.status).toBe('idle');
    expect(stale.surface).toBe('terminal');
    expect(stale.canSend).toBeUndefined();
    expect(orcaAgentToSession({ orcaSessionId: 'w', state: 'waiting', updatedAt: now }, now).status).toBe('waiting_answer');
  });

  it('keys terminal panes without a session id by pane and marks them unreadable', () => {
    const a = orcaAgentToSession({ orcaSessionId: null, paneKey: 'p1:t1', kind: 'terminal', state: 'done' }, now);
    const b = orcaAgentToSession({ orcaSessionId: null, paneKey: 'p2:t2', kind: 'terminal', state: 'done' }, now);
    expect(a.id).toBe('orca:pane:p1:t1');
    expect(b.id).not.toBe(a.id);
    expect(a.noHistory).toBe(true);
    expect(orcaAgentToSession({ orcaSessionId: 'x' }, now).noHistory).toBeUndefined();
  });

  it('maps read entries to events in order', () => {
    const events = orcaEntriesToEvents('orca:abc', [
      { kind: 'message', role: 'user', text: 'hi' },
      { kind: 'tool', name: 'Bash', state: 'completed' },
      { kind: 'message', role: 'assistant', text: 'ok' },
    ]);
    expect(events.map((e) => [e.seq, e.kind])).toEqual([
      [0, 'user_msg'],
      [1, 'tool_call'],
      [2, 'assistant_msg'],
    ]);
    expect(events[1]!.tool).toEqual({ name: 'Bash', state: 'completed' });
  });
});

describe('antigravity adapter', () => {
  it('parses summary timestamps with microseconds', () => {
    expect(parseSqlTime('2026-12-07 07:29:47.384354+00:00')).toBe(Date.parse('2026-12-07T07:29:47.384Z'));
    expect(parseSqlTime('garbage')).toBe(0);
  });

  it('shows only what the user typed', () => {
    const raw = '<USER_REQUEST>\nFix the tests\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: 2026-12-07T18:54:08+08:00.\n</ADDITIONAL_METADATA>';
    expect(userText(raw)).toBe('Fix the tests');
    expect(userText('plain text')).toBe('plain text');
    expect(userText('<ADDITIONAL_METADATA>x</ADDITIONAL_METADATA>')).toBeUndefined();
  });

  it('maps run status', () => {
    expect(antigravityStatus('CASCADE_RUN_STATUS_RUNNING')).toBe('running');
    expect(antigravityStatus('CASCADE_RUN_STATUS_IDLE')).toBe('idle');
  });

  it('keeps steps with raw control characters', () => {
    const steps = parseSteps(['{"type":"USER_INPUT","content":"a\tb"}', '{"type":"PLANNER_RESPONSE"', '']);
    expect(steps).toHaveLength(1);
    expect(steps[0]!.content).toBe('a\tb');
  });

  it('maps transcript steps to events', () => {
    const events = stepsToEvents('antigravity:x', [
      { step_index: 3, type: 'USER_INPUT', content: 'go', created_at: '2026-12-07T07:00:00Z' },
      { step_index: 4, type: 'PLANNER_RESPONSE', content: 'sure', tool_calls: [{ name: 'run_command' }, { name: 'read_file' }] },
      { step_index: 5, type: 'GENERIC', status: 'DONE', content: 'ok' },
      { step_index: 6, type: 'ERROR_MESSAGE', error: 'boom' },
    ]);
    expect(events.map((e) => `${e.seq}:${e.kind}${e.tool ? `:${e.tool.name}` : ''}`)).toEqual([
      '3:user_msg',
      '4:assistant_msg',
      '4:tool_call:run_command',
      '4:tool_call:read_file',
      '5:tool_result:step',
      '6:error',
    ]);
    expect(events[0]!.ts).toBe(Date.parse('2026-12-07T07:00:00Z'));
    expect(events[5]!.text).toBe('boom');
  });
});

describe('antigravity tool rows', () => {
  it('summarises tool calls from their JSON-encoded arguments', () => {
    expect(antigravityToolSummary('run_command', { CommandLine: '"npm test\\necho done"', toolSummary: '"Run tests"' })).toBe('npm test');
    expect(antigravityToolSummary('read_file', { Path: '"/Users/me/.gemini/antigravity/brain/b038d636-a70f-43e2-a951-ec5c1d881d86/task.md"' })).toBe('task.md');
    expect(antigravityToolSummary('edit_file', { Path: '"/Users/me/proj/index.html"', Target: '"x"' })).toBe('~/proj/index.html');
    expect(antigravityToolSummary('search_web', { query: '"vercel pricing"' })).toBe('vercel pricing');
    expect(antigravityToolSummary('ask_question', { questions: '[{"question":"Where should it be published?","options":[]}]' })).toBe('Where should it be published?');
    expect(antigravityToolSummary('mystery', { n: '3' })).toBeUndefined();
  });

  it('drops timestamp lines from command results and keeps the summary on calls', () => {
    const events = stepsToEvents('antigravity:x', [
      { step_index: 1, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'run_command', args: { CommandLine: '"ls"' } }] },
      { step_index: 2, type: 'GENERIC', status: 'DONE', content: 'Created At: 2026-12-07T21:38:18+08:00\nCompleted At: 2026-12-07T21:38:19+08:00\nOutput: ⣾ ⣽ ⣻ ⢿ a.txt' },
    ]);
    expect(events[0]).toMatchObject({ kind: 'tool_call', tool: { name: 'run_command', summary: 'ls' } });
    expect(events[1]).toMatchObject({ kind: 'tool_result', text: 'Output: a.txt' });
  });
});
