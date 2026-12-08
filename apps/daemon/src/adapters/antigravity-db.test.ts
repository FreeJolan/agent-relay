import { mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AntigravityAdapter } from './antigravity';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('antigravity session list', () => {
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
