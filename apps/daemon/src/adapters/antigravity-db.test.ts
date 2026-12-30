import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runDoctor } from '../doctor';
import { SessionRegistry } from '../sessions';
import { AntigravityAdapter } from './antigravity';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function sharedIndex(rows: [string, string, number][]) {
  const base = mkdtempSync(join(tmpdir(), 'ar-ag-'));
  dirs.push(base);
  const root = join(base, 'antigravity');
  mkdirSync(root);
  const db = new DatabaseSync(join(root, 'conversation_summaries.db'));
  try {
    db.exec(`create table conversation_summaries (conversation_id text, title text, last_modified_time text,
      workspace_uris text, status text, nesting_depth integer, killed integer, app_data_dir text, step_count integer)`);
    const insert = db.prepare("insert into conversation_summaries values (?, 'Test', '2026-12-29', '', 'IDLE', 0, 0, ?, ?)");
    for (const row of rows) insert.run(...row);
  } finally {
    db.close();
  }
  return { root, cli: join(base, 'antigravity-cli') };
}

function writeReply(root: string, id: string, content: string) {
  const logs = join(root, 'brain', id, '.system_generated', 'logs');
  mkdirSync(logs, { recursive: true });
  writeFileSync(join(logs, 'transcript.jsonl'), JSON.stringify({ step_index: 0, type: 'PLANNER_RESPONSE', model: 'test', content }));
}

describe('antigravity session list', () => {
  const id = '11111111-2222-4333-8444-555555555555';
  const other = '11111111-2222-4333-8444-666666666666';

  it('passes the phone history check with only CLI conversations and still warns for unreadable history', async () => {
    const { root, cli } = sharedIndex([[id, 'antigravity-cli', 1]]);
    const historyLevel = async () => {
      const report = await runDoctor({ mode: 'daemon', groups: ['antigravity'], antigravityRoot: root, antigravityApp: join(root, 'Antigravity.app') });
      return report.checks.find((c) => c.id === 'antigravity.history')?.level;
    };
    expect(await historyLevel()).toBe('warn');
    writeReply(cli, id, 'Visible on the phone');
    expect(await historyLevel()).toBe('ok');
  });

  it('uses the indexed app directory for direct reads, previews, updates and attachments', async () => {
    const { root, cli } = sharedIndex([[id, 'antigravity-cli', 1], [other, 'antigravity', 1]]);
    writeReply(cli, id, 'CLI reply');
    writeReply(root, id, 'Stale copy');
    writeReply(root, other, 'Desktop reply');
    const adapter = new AntigravityAdapter(root);
    const registry = new SessionRegistry([adapter]);
    const sessionId = `antigravity:${id}`;
    expect((await registry.read(sessionId)).events[0]?.text).toBe('CLI reply');
    const sessions = await adapter.listSessions();
    expect(sessions.find((s) => s.id === sessionId)?.summary).toBe('CLI reply');
    expect(sessions.find((s) => s.id !== sessionId)?.summary).toBe('Desktop reply');
    expect(adapter.artifactsDir(id)).toBe(join(cli, 'brain', id));
    writeFileSync(join(cli, 'brain', id, 'shot.png'), '');
    expect(await adapter.imageSource(id, { path: 'shot.png' })).toHaveProperty('file', expect.stringContaining('/antigravity-cli/brain/'));
    await expect(adapter.imageSource(other, { path: join(cli, 'brain', id, 'shot.png') })).rejects.toThrow();
    expect(await adapter.lastModel(id)).toBe('test');
    const token = registry.historyToken(sessionId);
    writeReply(cli, id, 'New CLI reply');
    expect(registry.historyToken(sessionId)).not.toBe(token);
  });

  it('accepts a missing transcript only for a known zero-step conversation and picks up its first reply', async () => {
    const { root, cli } = sharedIndex([[id, 'antigravity-cli', 0], [other, 'antigravity-cli', 1]]);
    const adapter = new AntigravityAdapter(root);
    expect(await adapter.readSession(id, { limit: 10 })).toEqual({ events: [], hasMore: false, stable: true });
    await expect(adapter.readSession(other, { limit: 10 })).rejects.toMatchObject({ code: 'ENOENT' });
    writeReply(cli, id, 'First reply');
    expect((await adapter.readSession(id, { limit: 10 })).events[0]?.text).toBe('First reply');
  });

  it('never takes an arbitrary directory from the database', async () => {
    const { root } = sharedIndex([[id, '../other', 1]]);
    const adapter = new AntigravityAdapter(root);
    await adapter.listSessions();
    expect(adapter.artifactsDir(id)).toBe(join(root, 'brain', id));
  });

  it('sees conversations that are still only in the WAL', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ar-ag-'));
    dirs.push(root);
    // Antigravity keeps the database open in WAL mode; rows reach the main file only at a checkpoint.
    const writer = new DatabaseSync(join(root, 'conversation_summaries.db'));
    try {
      writer.exec(`pragma journal_mode = wal; pragma wal_autocheckpoint = 0;
        create table conversation_summaries (conversation_id text, title text, last_modified_time text,
          workspace_uris text, status text, nesting_depth integer, killed integer);`);
      writer
        .prepare('insert into conversation_summaries values (?, ?, ?, ?, ?, 0, 0)')
        .run('c1', 'New conversation', '2026-12-08 12:51:00', '', 'CASCADE_RUN_STATUS_RUNNING');

      const sessions = await new AntigravityAdapter(root).listSessions();
      expect(sessions.map((s) => [s.id, s.title, s.status])).toEqual([['antigravity:c1', 'New conversation', 'running']]);
    } finally {
      writer.close();
    }
  });
});
