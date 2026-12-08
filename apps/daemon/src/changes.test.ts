import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { antigravityArtifacts, gitChanges, gitFileDiff, readArtifact } from './changes';

const base = mkdtempSync(join(tmpdir(), 'ar-changes-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const repo = join(base, 'repo');
mkdirSync(join(repo, 'src'), { recursive: true });
const git = (...args: string[]) =>
  execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { stdio: 'pipe' });
git('init', '-q', '-b', 'main');
writeFileSync(join(repo, 'src', 'a.ts'), 'one\ntwo\n');
writeFileSync(join(repo, 'gone.txt'), 'bye\n');
git('add', '.');
git('commit', '-q', '-m', 'first commit');
writeFileSync(join(repo, 'src', 'a.ts'), 'one\nTWO\nthree\n');
rmSync(join(repo, 'gone.txt'));
writeFileSync(join(repo, 'src', 'new file.ts'), 'fresh\n');

describe('gitChanges', () => {
  it('lists modified, deleted and untracked files with line counts and commits', async () => {
    const changes = await gitChanges(join(repo, 'src'));
    expect(changes.kind).toBe('git');
    if (changes.kind !== 'git') return;
    expect(changes.branch).toBe('main');
    const byPath = Object.fromEntries(changes.files.map((f) => [f.path, f]));
    expect(byPath['src/a.ts']).toMatchObject({ status: 'modified', added: 2, removed: 1 });
    expect(byPath['gone.txt']).toMatchObject({ status: 'deleted' });
    expect(byPath['src/new file.ts']).toMatchObject({ status: 'untracked' });
    expect(changes.commits[0]).toMatchObject({ subject: 'first commit' });
  });

  it('diffs only listed files', async () => {
    const diff = await gitFileDiff(repo, 'src/a.ts');
    expect(diff.text).toContain('+TWO');
    const untracked = await gitFileDiff(repo, 'src/new file.ts');
    expect(untracked.text).toBe('+fresh\n+');
    await expect(gitFileDiff(repo, '../../etc/passwd')).rejects.toThrow();
    await expect(gitFileDiff(repo, '.git/config')).rejects.toThrow();
  });

  it('reports non-repos', async () => {
    const plain = join(base, 'plain');
    mkdirSync(plain);
    expect((await gitChanges(plain)).kind).toBe('none');
  });
});

describe('antigravity artifacts', () => {
  it('lists Markdown artifacts and refuses anything else', async () => {
    const brain = join(base, 'brain');
    mkdirSync(brain);
    writeFileSync(join(brain, 'task.md'), '# Task\n- [x] done\n');
    writeFileSync(join(brain, 'image.png'), 'png');
    writeFileSync(join(brain, 'empty.md'), '');
    mkdirSync(join(brain, 'browser_sandbox', 'screenshots'), { recursive: true });
    writeFileSync(join(brain, 'browser_sandbox', 'screenshots', 'step_2.png'), 'png');
    const listing = antigravityArtifacts(brain);
    expect(listing.kind === 'artifacts' && listing.files.map((f) => f.path).sort()).toEqual(
      ['browser_sandbox/screenshots/step_2.png', 'image.png', 'task.md'].sort(),
    );
    expect((await readArtifact(brain, 'task.md')).text).toContain('# Task');
    await expect(readArtifact(brain, '../repo/src/a.ts')).rejects.toThrow();
    await expect(readArtifact(brain, 'secret.png')).rejects.toThrow();
  });
});
