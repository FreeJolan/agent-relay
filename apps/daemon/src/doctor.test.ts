import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, describe, expect, it } from 'vitest';
import { formatReport, problems, renderReport, runDoctor, type HealthReportSpec } from './doctor';
import { m, type Locale } from './i18n';
import { versionAtLeast } from './version';

const root = mkdtempSync(join(tmpdir(), 'ar-doctor-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** A stand-in for the Orca CLI: version, running state and agents come from env vars. */
function fakeOrca(name: string, { version = '1.4.294', running = true, sendHelp = '--id <id> --text <text> --now' } = {}): string {
  const path = join(root, name);
  const agents = JSON.stringify({
    ok: true,
    result: { agents: [{ orcaSessionId: 's1', kind: 'chat', agent: 'codex', state: 'working', title: 'A', updatedAt: Date.now() }, { orcaSessionId: 't1', kind: 'terminal', agent: 'claude', state: 'idle', title: 'T', updatedAt: 1 }] },
  });
  const status = JSON.stringify({ ok: true, result: { app: { running }, runtime: { reachable: running } } });
  writeFileSync(
    path,
    `#!/bin/sh
case "$*" in
  "--version") echo "${version}" ;;
  "status --json") echo '${status}' ;;
  "agent list --json") echo '${agents}' ;;
  "agent send --help") echo "Usage: orca agent send ${sendHelp}" ;;
  *) echo '{"ok":false,"error":{"code":"unknown"}}'; exit 1 ;;
esac
`,
  );
  chmodSync(path, 0o755);
  return path;
}

/** Antigravity data: one conversation whose transcript uses step types we know (or not). */
function fakeAntigravity(name: string, stepType: string): string {
  const dir = join(root, name);
  const id = '11111111-2222-4333-8444-555555555555';
  mkdirSync(join(dir, 'brain', id, '.system_generated', 'logs'), { recursive: true });
  const db = new DatabaseSync(join(dir, 'conversation_summaries.db'));
  db.exec(`create table conversation_summaries (conversation_id text, title text, last_modified_time text, workspace_uris text, status text, nesting_depth int, killed int)`);
  db.prepare('insert into conversation_summaries values (?, ?, ?, ?, ?, 0, 0)').run(id, 'Research', '2026-12-07 07:29:47.384354+00:00', '', 'CASCADE_RUN_STATUS_IDLE');
  db.close();
  writeFileSync(
    join(dir, 'brain', id, '.system_generated', 'logs', 'transcript.jsonl'),
    [{ step_index: 0, type: stepType, content: '<USER_REQUEST>hi</USER_REQUEST>' }, { step_index: 1, type: stepType, content: 'hello' }].map((s) => JSON.stringify(s)).join('\n') + '\n',
  );
  return dir;
}

function fakeCodex(name: string, withRollout: boolean): string {
  const dir = join(root, name);
  const id = '01a20c94-6f1e-7ea3-9c58-b41fcbf067e3';
  mkdirSync(join(dir, 'sessions', '2026', '12', '08'), { recursive: true });
  writeFileSync(join(dir, 'session_index.jsonl'), JSON.stringify({ id, thread_name: 'Map it', updated_at: '2026-12-08T01:00:00Z' }) + '\n');
  if (withRollout) {
    const line = (type: string, payload: object) => JSON.stringify({ timestamp: '2026-12-08T01:00:00Z', type, payload });
    writeFileSync(
      join(dir, 'sessions', '2026', '12', '08', `rollout-2026-12-08T09-00-00-${id}.jsonl`),
      [line('session_meta', { cwd: '/tmp/x' }), line('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Take a look' }] })].join('\n') + '\n',
    );
  }
  return dir;
}

const byId = (report: HealthReportSpec, id: string, locale: Locale = 'en') => renderReport(locale, report).checks.find((c) => c.id === id);

describe('doctor', () => {
  it('compares versions', () => {
    expect(versionAtLeast('1.4.294', '1.4.290')).toBe(true);
    expect(versionAtLeast('1.4.290', '1.4.290')).toBe(true);
    expect(versionAtLeast('1.4.259', '1.4.290')).toBe(false);
    expect(versionAtLeast('1.10.0', '1.4.290')).toBe(true);
  });

  it('reports a healthy Orca with chats, terminals and send support', async () => {
    const report = await runDoctor({ mode: 'daemon', groups: ['orca'], orcaCli: fakeOrca('orca-ok') });
    expect(byId(report, 'orca.app')).toMatchObject({ level: 'ok', label: 'Orca 1.4.294' });
    expect(byId(report, 'orca.list')?.detail).toMatch(/^Chats: 1 \(1 running\) · terminal agents: 1 \(read-only\)/);
    expect(byId(report, 'orca.list', 'zh')?.detail).toMatch(/^1 个聊天（1 个在运行）、1 个终端 agent（只读）/);
    expect(byId(report, 'orca.send', 'zh')?.label).toBe('发消息');
    expect(byId(report, 'orca.send')?.level).toBe('ok');
    // No Claude chat among the agents: nothing to read history from.
    expect(byId(report, 'orca.history')?.level).toBe('skip');
  });

  it('flags an old Orca, a closed Orca and a changed send command', async () => {
    const old = await runDoctor({ mode: 'daemon', groups: ['orca'], orcaCli: fakeOrca('orca-old', { version: '1.4.259' }) });
    expect(byId(old, 'orca.app')).toMatchObject({ level: 'fail' });
    expect(byId(old, 'orca.list')).toBeUndefined();

    const closed = await runDoctor({ mode: 'daemon', groups: ['orca'], orcaCli: fakeOrca('orca-closed', { running: false }) });
    expect(byId(closed, 'orca.app')).toMatchObject({ level: 'warn', fix: 'Open Orca' });
    expect(byId(closed, 'orca.app', 'zh')).toMatchObject({ fix: '打开 Orca' });

    const changed = await runDoctor({ mode: 'daemon', groups: ['orca'], orcaCli: fakeOrca('orca-changed', { sendHelp: '--to <id> --message <text>' }) });
    expect(byId(changed, 'orca.send')?.level).toBe('fail');

    const missing = await runDoctor({ mode: 'daemon', groups: ['orca'], orcaCli: join(root, 'no-such-orca') });
    expect(missing.checks).toEqual([expect.objectContaining({ id: 'orca.app', level: 'skip' })]);
  });

  it('reads Antigravity data and notices a transcript format it does not know', async () => {
    const app = join(root, 'Antigravity.app');
    const good = await runDoctor({ mode: 'daemon', groups: ['antigravity'], antigravityRoot: fakeAntigravity('ag-ok', 'PLANNER_RESPONSE'), antigravityApp: app });
    expect(byId(good, 'antigravity.list')).toMatchObject({ level: 'ok', detail: 'Conversations: 1 (0 running)' });
    expect(byId(good, 'antigravity.history')?.level).toBe('ok');
    // The fake app is not running: sending is unavailable, but reading still works.
    expect(byId(good, 'antigravity.app')?.level).toBe('warn');

    const moved = await runDoctor({ mode: 'daemon', groups: ['antigravity'], antigravityRoot: fakeAntigravity('ag-moved', 'BRAND_NEW_STEP'), antigravityApp: app });
    expect(byId(moved, 'antigravity.history')?.level).toBe('warn');

    const none = await runDoctor({ mode: 'daemon', groups: ['antigravity'], antigravityRoot: join(root, 'no-ag'), antigravityApp: join(root, 'no-app') });
    expect(none.checks).toEqual([expect.objectContaining({ id: 'antigravity.app', level: 'skip' })]);
  });

  it('reads Codex threads and warns when the index points at nothing', async () => {
    const ok = await runDoctor({ mode: 'daemon', groups: ['codex'], codexRoot: fakeCodex('codex-ok', true) });
    expect(byId(ok, 'codex.data')?.level).toBe('ok');
    expect(byId(ok, 'codex.history')?.level).toBe('ok');

    const lost = await runDoctor({ mode: 'daemon', groups: ['codex'], codexRoot: fakeCodex('codex-lost', false) });
    expect(byId(lost, 'codex.data')?.level).toBe('warn');

    const none = await runDoctor({ mode: 'daemon', groups: ['codex'], codexRoot: join(root, 'no-codex') });
    expect(byId(none, 'codex.data')?.level).toBe('skip');
  });

  it('lists only problems and prints fixes for them', () => {
    const report: HealthReportSpec = {
      checkedAt: 0,
      checks: [
        { id: 'orca.app', group: 'orca', label: m('check.orcaVersion', { version: '1.4.294' }), level: 'ok', detail: m('detail.running') },
        { id: 'orca.hook', group: 'orca', label: m('check.answerQuestions'), level: 'warn', detail: m('detail.claudeHookMissing'), fix: m('fix.hooks') },
        { id: 'codex.data', group: 'codex', label: m('check.codex'), level: 'skip' },
      ],
    };
    expect(problems(report).map((c) => c.id)).toEqual(['orca.hook']);
    expect(formatReport(report, 'en')).toBe(
      [
        'Orca',
        '  ✓ Orca 1.4.294: Running',
        "  ! Answering from the phone: The hook is not installed: Claude's questions and plan approvals won't appear on the phone",
        '      → npm run agent-relay -- hooks install',
        'Codex',
        '  - Codex',
        '',
        '1 problem (0 severe)',
      ].join('\n'),
    );
    expect(formatReport(report, 'zh').split('\n').at(-1)).toBe('1 个问题（0 个严重）');
  });
});
