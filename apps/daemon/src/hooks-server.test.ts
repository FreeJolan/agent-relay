import { describe, expect, it } from 'vitest';
import { antigravityOutput, antigravityPending, claudeOutput, claudePending } from './hooks-server';
import { PendingStore } from './pending';

const askInput = {
  hook_event_name: 'PermissionRequest',
  tool_name: 'AskUserQuestion',
  tool_input: {
    questions: [
      { question: 'Which framework?', header: 'Framework', options: [{ label: 'React', description: 'Component library' }, { label: 'Vue' }], multiSelect: false },
    ],
  },
};

describe('Claude hook mapping', () => {
  it('turns AskUserQuestion into a question and answers with updatedInput.answers', () => {
    const pending = claudePending(askInput);
    expect(pending).toEqual({
      kind: 'question',
      questions: [{ question: 'Which framework?', header: 'Framework', options: [{ label: 'React', description: 'Component library' }, { label: 'Vue' }], multiSelect: false }],
    });
    const out = claudeOutput(askInput, { kind: 'answer', answers: { 'Which framework?': 'Vue' } });
    expect(out).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PermissionRequest',
        decision: { behavior: 'allow', updatedInput: { ...askInput.tool_input, answers: { 'Which framework?': 'Vue' } } },
      },
    });
  });

  it('maps plans and other tools, and gives no decision on release', () => {
    expect(claudePending({ tool_name: 'ExitPlanMode', tool_input: { plan: '## Plan' } })).toEqual({ kind: 'plan', plan: '## Plan' });
    expect(claudePending({ tool_name: 'Bash', tool_input: { command: 'rm -rf build' } })).toEqual({
      kind: 'permission',
      toolName: 'Bash',
      summary: 'rm -rf build',
    });
    const deny = claudeOutput({ tool_name: 'Bash', tool_input: {} }, { kind: 'decide', allow: false, message: 'Do not delete it' }) as {
      hookSpecificOutput: { decision: unknown };
    };
    expect(deny.hookSpecificOutput.decision).toEqual({ behavior: 'deny', message: 'Do not delete it' });
    expect(claudeOutput(askInput, { kind: 'release', reason: 'x' })).toBeUndefined();
  });
});

describe('Antigravity hook mapping', () => {
  const input = {
    conversationId: 'c',
    toolCall: { name: 'ask_question', args: { questions: [{ question: 'A or B?', options: ['A', 'B'], is_multi_select: true }] } },
  };

  it('holds ask_question for the phone and answers via deny + reason', () => {
    expect(antigravityPending(input)).toEqual({
      kind: 'question',
      questions: [{ question: 'A or B?', options: [{ label: 'A' }, { label: 'B' }], multiSelect: true }],
      heldForPhone: true,
    });
    expect(antigravityPending({ toolCall: { name: 'run_command' } })).toBeUndefined();
    const out = antigravityOutput({ kind: 'answer', answers: { 'A or B?': 'A, B' } });
    expect(out.decision).toBe('deny');
    expect(out.reason).toContain('A or B? → A, B');
    expect(antigravityOutput({ kind: 'release', reason: 'user_at_mac' })).toEqual({ decision: 'allow' });
  });
});

describe('PendingStore', () => {
  it('settles once and notifies on add and resolve', async () => {
    const store = new PendingStore();
    let changes = 0;
    store.onChange(() => changes++);
    const { item, done } = store.add('orca:s1', { kind: 'plan', plan: 'p' });
    expect(store.forSession('orca:s1')?.id).toBe(item.id);
    expect(store.resolve(item.id, { kind: 'decide', allow: true })).toBe(true);
    expect(store.resolve(item.id, { kind: 'decide', allow: false })).toBe(false);
    await expect(done).resolves.toEqual({ kind: 'decide', allow: true });
    expect(store.forSession('orca:s1')).toBeUndefined();
    expect(changes).toBe(2);
  });
});
