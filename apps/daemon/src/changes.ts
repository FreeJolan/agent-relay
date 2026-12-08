/**
 * Review what a session changed, from the phone.
 *
 * - Orca sessions: git state of the session's workspace (uncommitted changes
 *   against HEAD, untracked files, recent commits) and per-file diffs.
 * - Antigravity: the conversation's Markdown artifacts (task.md,
 *   implementation_plan.md, walkthrough.md…).
 *
 * Paths requested by the phone must come from the listing just computed, so
 * the phone can never read arbitrary files.
 */
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { open, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { SessionChanges } from '@agent-relay/protocol';
import { LocalizedError, m, type Text } from './i18n';

/** SessionChanges whose 'none' reason is rendered in the reader's language by the service. */
export type ChangesResult = Exclude<SessionChanges, { kind: 'none' }> | { kind: 'none'; reason: Text };

const execFileAsync = promisify(execFile);
const MAX_FILES = 200;
const MAX_TEXT_BYTES = 200 * 1024;

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', ['-C', cwd, ...args], {
    timeout: 15_000,
    maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_PAGER: 'cat', LC_ALL: 'C' },
  });
  return stdout;
}

type GitFile = Extract<SessionChanges, { kind: 'git' }>['files'][number];

function statusOf(code: string): GitFile['status'] {
  if (code === '??') return 'untracked';
  if (code.includes('R')) return 'renamed';
  if (code.includes('A')) return 'added';
  if (code.includes('D')) return 'deleted';
  if (code.includes('M') || code.includes('T')) return 'modified';
  return 'other';
}

export async function gitChanges(workspacePath: string): Promise<ChangesResult> {
  if (!existsSync(workspacePath)) return { kind: 'none', reason: m('changes.noFolder') };
  let root: string;
  try {
    root = (await git(workspacePath, ['rev-parse', '--show-toplevel'])).trim();
  } catch {
    return { kind: 'none', reason: m('changes.notGit') };
  }
  const [branch, status, numstat, log] = await Promise.all([
    git(root, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => ''),
    git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all']),
    git(root, ['diff', '--numstat', '-z', 'HEAD']).catch(() => ''),
    git(root, ['log', '-8', '--pretty=format:%h%x1f%s%x1f%ct']).catch(() => ''),
  ]);

  const counts = new Map<string, { added?: number; removed?: number }>();
  // -z numstat: "added\tremoved\tpath\0" (renames: "a\tr\t\0old\0new\0")
  const parts = numstat.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const m = /^(\d+|-)\t(\d+|-)\t(.*)$/.exec(parts[i]!);
    if (!m) continue;
    let path = m[3]!;
    if (!path) {
      i += 2;
      path = parts[i] ?? '';
    }
    counts.set(path, { ...(m[1] !== '-' ? { added: Number(m[1]) } : {}), ...(m[2] !== '-' ? { removed: Number(m[2]) } : {}) });
  }

  const files: GitFile[] = [];
  const entries = status.split('\0');
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    if (entry.length < 4) continue;
    const code = entry.slice(0, 2);
    const path = entry.slice(3);
    if (code.includes('R') || code.includes('C')) i++; // skip the rename source
    files.push({ path, status: statusOf(code), ...(counts.get(path) ?? {}) });
  }

  const commits = log
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [hash, subject, ts] = line.split('\x1f');
      return { hash: hash ?? '', subject: subject ?? '', ts: Number(ts ?? 0) * 1000 };
    });

  return {
    kind: 'git',
    root,
    ...(branch.trim() && branch.trim() !== 'HEAD' ? { branch: branch.trim() } : {}),
    files: files.slice(0, MAX_FILES),
    commits,
    ...(files.length > MAX_FILES ? { truncated: true as const } : {}),
  };
}

async function readCapped(path: string): Promise<{ text: string; truncated: boolean }> {
  const handle = await open(path, 'r');
  try {
    const buffer = Buffer.alloc(MAX_TEXT_BYTES + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const truncated = bytesRead > MAX_TEXT_BYTES;
    return { text: buffer.subarray(0, Math.min(bytesRead, MAX_TEXT_BYTES)).toString('utf8'), truncated };
  } finally {
    await handle.close();
  }
}

/** `binary`: the file is not text (the service shows a label instead of `text`). */
export async function gitFileDiff(workspacePath: string, path: string): Promise<{ text: string; truncated: boolean; binary?: true }> {
  const changes = await gitChanges(workspacePath);
  if (changes.kind !== 'git') throw new LocalizedError(m('changes.none'));
  const file = changes.files.find((f) => f.path === path);
  if (!file) throw new LocalizedError(m('changes.fileNotChanged'));
  if (file.status === 'untracked') {
    const { text, truncated } = await readCapped(join(changes.root, path));
    if (text.includes('\0')) return { text: '', truncated: false, binary: true };
    return { text: text.split('\n').map((l) => `+${l}`).join('\n'), truncated };
  }
  const diff = await git(changes.root, ['diff', '--no-color', '--no-ext-diff', 'HEAD', '--', path]);
  const truncated = Buffer.byteLength(diff) > MAX_TEXT_BYTES;
  return { text: truncated ? Buffer.from(diff).subarray(0, MAX_TEXT_BYTES).toString('utf8') : diff, truncated };
}

const DOCUMENT = /\.(md|markdown|txt)$/i;
const IMAGE = /\.(png|jpe?g|webp)$/i;
/** Where Antigravity's browser agent saves its screenshots. */
const SCREENSHOT_DIR = join('browser_sandbox', 'screenshots');
const MAX_IMAGES = 30;

function listDir(dir: string, sub: string, pattern: RegExp) {
  const full = join(dir, sub);
  if (!existsSync(full)) return [];
  return readdirSync(full)
    .filter((name) => pattern.test(name) && !name.startsWith('.'))
    .map((name) => {
      const st = statSync(join(full, name));
      return { path: sub ? join(sub, name) : name, size: st.size, mtime: st.mtimeMs };
    })
    .filter((f) => f.size > 0);
}

/** Antigravity documents (top level) and browser screenshots, newest first. */
export function antigravityArtifacts(dir: string): ChangesResult {
  if (!existsSync(dir)) return { kind: 'none', reason: m('changes.noArtifacts') };
  const docs = listDir(dir, '', DOCUMENT);
  const images = [...listDir(dir, '', IMAGE), ...listDir(dir, SCREENSHOT_DIR, IMAGE)]
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, MAX_IMAGES);
  const files = [...docs.sort((a, b) => b.mtime - a.mtime), ...images];
  return files.length ? { kind: 'artifacts', files } : { kind: 'none', reason: m('changes.noArtifactsDocs') };
}

export function isImagePath(path: string): boolean {
  return IMAGE.test(path);
}

/** Downscales a screenshot for the phone (max 1080 px JPEG) and returns a data URL. */
async function imageDataUrl(path: string): Promise<string> {
  const out = join(tmpdir(), `agent-relay-${randomBytes(6).toString('hex')}.jpg`);
  try {
    await execFileAsync('/usr/bin/sips', ['-Z', '1080', '-s', 'format', 'jpeg', '-s', 'formatOptions', '70', path, '--out', out], {
      timeout: 20_000,
    });
    return `data:image/jpeg;base64,${(await readFile(out)).toString('base64')}`;
  } finally {
    await rm(out, { force: true });
  }
}

export async function readArtifact(dir: string, name: string): Promise<{ text: string; truncated: boolean; image?: true }> {
  const listing = antigravityArtifacts(dir);
  if (listing.kind !== 'artifacts' || !listing.files.some((f) => f.path === name)) throw new LocalizedError(m('changes.noSuchArtifact'));
  if (isImagePath(name)) return { text: await imageDataUrl(join(dir, name)), truncated: false, image: true };
  return readCapped(join(dir, name));
}
