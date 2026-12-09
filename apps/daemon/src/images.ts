/**
 * Images for the phone: pasted into a chat, returned by a tool, or linked from a reply. The phone asks
 * for one image at a time (`read_image`) and the Mac sends a JPEG of at most MAX_IMAGE_EDGE px.
 */
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { open, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { MAX_IMAGE_EDGE } from '@agent-relay/protocol';
import { LocalizedError, m } from './i18n';

const execFileAsync = promisify(execFile);

export const IMAGE_FILE = /\.(png|jpe?g|gif|webp|heic|heif|bmp|tiff?)$/i;
/** Larger sources are refused (a screenshot is a few MB at most). */
const MAX_SOURCE_BYTES = 40 * 1024 * 1024;

export interface PhoneImage {
  dataUrl: string;
  width: number;
  height: number;
}

/** Where an image comes from: a file, or bytes embedded in a transcript. */
export type ImageSource = { file: string } | { data: Buffer; mediaType?: string };

const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };

async function sipsSize(path: string): Promise<{ width: number; height: number }> {
  const { stdout } = await execFileAsync('/usr/bin/sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', path], { timeout: 10_000 });
  const width = Number(/pixelWidth:\s*(\d+)/.exec(stdout)?.[1]);
  const height = Number(/pixelHeight:\s*(\d+)/.exec(stdout)?.[1]);
  if (!width || !height) throw new LocalizedError(m('error.imageUnreadable'));
  return { width, height };
}

/** Size after fitting into `edge` px; images that already fit are left alone (sips -Z would enlarge them). */
export function fitSize(width: number, height: number, edge: number): { width: number; height: number; scaled: boolean } {
  const long = Math.max(width, height);
  if (long <= edge) return { width, height, scaled: false };
  const k = edge / long;
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)), scaled: true };
}

/** Converts an image to a JPEG data URL of at most `edge` px on the long side. */
export async function toPhoneImage(source: ImageSource, edge = MAX_IMAGE_EDGE): Promise<PhoneImage> {
  const id = randomBytes(6).toString('hex');
  const out = join(tmpdir(), `agent-relay-${id}.jpg`);
  let input: string;
  let temp: string | undefined;
  if ('file' in source) {
    const st = await stat(source.file);
    if (st.size > MAX_SOURCE_BYTES) throw new LocalizedError(m('error.imageTooLarge'));
    input = source.file;
  } else {
    if (source.data.length > MAX_SOURCE_BYTES) throw new LocalizedError(m('error.imageTooLarge'));
    temp = join(tmpdir(), `agent-relay-${id}-src.${EXT[source.mediaType ?? ''] ?? 'png'}`);
    await writeFile(temp, source.data, { mode: 0o600 });
    input = temp;
  }
  try {
    const original = await sipsSize(input);
    const size = fitSize(original.width, original.height, edge);
    const args = [...(size.scaled ? ['-Z', String(edge)] : []), '-s', 'format', 'jpeg', '-s', 'formatOptions', '72', input, '--out', out];
    await execFileAsync('/usr/bin/sips', args, { timeout: 20_000 });
    const data = await readFile(out);
    return { dataUrl: `data:image/jpeg;base64,${data.toString('base64')}`, width: size.width, height: size.height };
  } finally {
    await rm(out, { force: true });
    if (temp) await rm(temp, { force: true });
  }
}

/**
 * An image file a reply links to, resolved against `roots` (the session's workspace, Antigravity's
 * conversation folder). Anything outside them, or not an image, is refused.
 */
export function resolveLinkedImage(path: string, roots: string[]): string {
  let raw = path.trim();
  if (/^file:\/\//i.test(raw)) raw = raw.replace(/^file:\/\//i, '');
  try {
    raw = decodeURI(raw);
  } catch {
    // keep as is
  }
  if (!IMAGE_FILE.test(raw)) throw new LocalizedError(m('error.notAnImage'));
  for (const root of roots) {
    let realRoot: string;
    try {
      realRoot = realpathSync(root);
    } catch {
      continue;
    }
    const candidate = isAbsolute(raw) ? raw : resolve(realRoot, raw);
    let real: string;
    try {
      real = realpathSync(candidate);
    } catch {
      continue;
    }
    if (real === realRoot || real.startsWith(realRoot + sep)) return real;
  }
  throw new LocalizedError(m('error.imageNotFound'));
}

/** One line of a JSONL file that starts at byte `offset` (lines with embedded images run to several MB). */
export async function readLineAt(path: string, offset: number, maxBytes = 64 * 1024 * 1024): Promise<string> {
  const handle = await open(path, 'r');
  try {
    const chunks: Buffer[] = [];
    let position = offset;
    let total = 0;
    for (;;) {
      const buffer = Buffer.alloc(1024 * 1024);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
      if (bytesRead === 0) break;
      const newline = buffer.subarray(0, bytesRead).indexOf(0x0a);
      if (newline >= 0) {
        chunks.push(buffer.subarray(0, newline));
        break;
      }
      chunks.push(buffer.subarray(0, bytesRead));
      position += bytesRead;
      total += bytesRead;
      if (total > maxBytes) throw new LocalizedError(m('error.imageTooLarge'));
    }
    return Buffer.concat(chunks).toString('utf8');
  } finally {
    await handle.close();
  }
}

/** A small most-recently-used cache, so scrolling back and forth does not convert the same image again. */
export class ImageCache {
  private readonly entries = new Map<string, PhoneImage>();
  constructor(private readonly maxBytes = 24 * 1024 * 1024) {}

  get(key: string): PhoneImage | undefined {
    const hit = this.entries.get(key);
    if (hit) {
      this.entries.delete(key);
      this.entries.set(key, hit);
    }
    return hit;
  }

  set(key: string, image: PhoneImage): void {
    this.entries.delete(key);
    this.entries.set(key, image);
    let size = 0;
    for (const entry of this.entries.values()) size += entry.dataUrl.length;
    for (const [oldest, entry] of this.entries) {
      if (size <= this.maxBytes || this.entries.size === 1) break;
      this.entries.delete(oldest);
      size -= entry.dataUrl.length;
    }
  }
}
