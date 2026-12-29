import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it, vi } from 'vitest';

const home = mkdtempSync(join(tmpdir(), 'ar-codex-only-'));
vi.stubEnv('ORCA_CLI_COMMAND', undefined);
vi.doMock('node:os', async () => ({ ...(await vi.importActual('node:os')), homedir: () => home }));
const { OrcaAdapter } = await import('./orca');
const { AntigravityAdapter } = await import('./antigravity');
const { runDoctor } = await import('../doctor');
afterAll(() => {
  vi.unstubAllEnvs();
  vi.doUnmock('node:os');
  rmSync(home, { recursive: true, force: true });
});

it('skips unused apps on a Codex-only Mac, even if other apps are installed', async () => {
  const orca = new OrcaAdapter();
  const run = vi.spyOn(orca, 'run').mockRejectedValue(new Error('runtime unavailable'));
  expect(await orca.listSessions()).toEqual([]);
  expect(run).not.toHaveBeenCalled();
  expect(await new AntigravityAdapter().listSessions()).toEqual([]);
  const result = await runDoctor({ mode: 'daemon', groups: ['orca', 'antigravity'], antigravityApp: home });
  expect(result.checks.map((c) => [c.id, c.level])).toEqual([['orca.app', 'skip'], ['antigravity.app', 'skip']]);

  // The same running adapters must notice setup and report genuine read errors.
  mkdirSync(join(home, 'Library', 'Application Support', 'orca'), { recursive: true });
  await expect(orca.listSessions()).rejects.toThrow('runtime unavailable');
  const root = join(home, '.gemini', 'antigravity');
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'conversation_summaries.db'), 'broken');
  await expect(new AntigravityAdapter().listSessions()).rejects.toThrow();
});
