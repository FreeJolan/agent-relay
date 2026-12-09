import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { entryToEvents, MAX_RESULT_TEXT, readTranscriptPage, toolSummary } from './claude-transcript';

const dir = mkdtempSync(join(tmpdir(), 'ar-transcript-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const lines = [
  { type: 'user', timestamp: '2026-12-07T10:00:00Z', message: { content: 'Fix the login page' } },
  { type: 'attachment', attachment: {} },
  { type: 'user', isMeta: true, message: { content: '<system-reminder>x</system-reminder>' } },
  {
    type: 'assistant',
    message: {
      content: [
        { type: 'thinking', thinking: 'hmm' },
        { type: 'text', text: 'Reading the code first' },
        { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test', description: 'Run tests' } },
      ],
    },
  },
  { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: '3 failed', is_error: true }] } },
  { type: 'assistant', isSidechain: true, message: { content: [{ type: 'text', text: 'subagent noise' }] } },
  { type: 'assistant', message: { content: [{ type: 'text', text: 'Fixed' }] } },
];

describe('claude transcript', () => {
  it('summarizes tool inputs', () => {
    expect(toolSummary('Bash', { command: 'ls', description: 'List' })).toBe('List: ls');
    expect(toolSummary('Edit', { file_path: '/a/b.ts' })).toBe('/a/b.ts');
    expect(toolSummary('Grep', { pattern: 'foo', path: 'src' })).toBe('foo in src');
    expect(toolSummary('Unknown', {})).toBeUndefined();
  });

  it('maps entries, skipping meta and sidechain', () => {
    const names = new Map<string, string>();
    const events = lines.flatMap((entry, i) => entryToEvents('orca:s', i, entry, names));
    expect(events.map((e) => `${e.kind}${e.tool ? `:${e.tool.name}:${e.tool.state ?? ''}` : ''}`)).toEqual([
      'user_msg',
      'thinking',
      'assistant_msg',
      'tool_call:Bash:',
      'tool_result:Bash:error',
      'assistant_msg',
    ]);
    const call = events[3]!.tool!;
    expect(call.summary).toBe('Run tests: npm test');
    expect(call.callId).toBe('t1');
    expect(call.detail).toEqual({ kind: 'shell', command: 'npm test', description: 'Run tests' });
    expect(events[4]!.tool!.callId).toBe('t1');
    expect(events[0]!.ts).toBe(Date.parse('2026-12-07T10:00:00Z'));
  });

  it('shows compaction and interruptions as notices, not as messages', () => {
    const names = new Map<string, string>();
    const entries = [
      { type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted', compactMetadata: { preTokens: 152_000 } },
      { type: 'user', isCompactSummary: true, message: { content: 'This session is being continued from a previous conversation…' } },
      { type: 'user', message: { content: '[Request interrupted by user]' } },
      { type: 'user', message: { content: [{ type: 'text', text: '[Request interrupted by user for tool use]' }] } },
      { type: 'user', message: { content: '<task-notification>\n<task-id>x</task-id>' } },
      { type: 'attachment', attachment: { type: 'queued_command', prompt: 'also check the tests' } },
      { type: 'attachment', attachment: { type: 'queued_command', prompt: '<cross-session-message from="x">hi</cross-session-message>' } },
    ];
    const events = entries.flatMap((entry, i) => entryToEvents('orca:s', i, entry, names));
    expect(events.map((e) => `${e.kind}:${e.notice ?? e.text ?? ''}`)).toEqual([
      'notice:compacted',
      'notice:interrupted',
      'notice:interrupted',
      'user_msg:also check the tests',
    ]);
    expect(events[0]!.text).toBe('152000');
  });

  it('caps long tool output and says so', () => {
    const names = new Map<string, string>([['t9', 'Bash']]);
    const [event] = entryToEvents('orca:s', 0, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't9', content: 'x'.repeat(5_000) }] } }, names);
    expect(event!.text!.length).toBe(MAX_RESULT_TEXT);
    expect(event!.tool!.truncated).toBe(true);
  });

  it('pages backwards by byte offset', async () => {
    const path = join(dir, 's.jsonl');
    writeFileSync(path, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    const newest = await readTranscriptPage('orca:s', path, 2);
    expect(newest.events.map((e) => e.kind)).toEqual(['tool_result', 'assistant_msg']);
    expect(newest.hasMore).toBe(true);
    const older = await readTranscriptPage('orca:s', path, 10, newest.events[0]!.seq);
    expect(older.events.map((e) => e.kind)).toEqual(['user_msg', 'thinking', 'assistant_msg', 'tool_call']);
    expect(older.hasMore).toBe(false);
    expect(older.events.every((e) => e.seq < newest.events[0]!.seq)).toBe(true);
  });
});
