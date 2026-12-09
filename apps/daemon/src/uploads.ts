/**
 * Images the phone uploads for a message: written piece by piece to ~/.agent-relay/uploads/<id>
 * (0600), checked to be a JPEG or PNG once complete, and removed after two days.
 */
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readSync, renameSync, rmSync, statSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { MAX_UPLOAD_BYTES, UPLOAD_CHUNK_BYTES } from '@agent-relay/protocol';
import { homeDir } from './config';
import { LocalizedError, m } from './i18n';

const ID = /^[A-Za-z0-9_-]{8,64}$/;
const KEEP_MS = 2 * 24 * 60 * 60 * 1000;

export interface Upload {
  path: string;
  mimeType: 'image/jpeg' | 'image/png';
}

export class UploadStore {
  constructor(private readonly dir = join(homeDir, 'uploads')) {}

  private ensureDir(): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
  }

  /** Removes uploads older than two days (sent or abandoned). */
  sweep(now = Date.now()): void {
    if (!existsSync(this.dir)) return;
    for (const name of readdirSync(this.dir)) {
      const path = join(this.dir, name);
      try {
        if (now - statSync(path).mtimeMs > KEEP_MS) rmSync(path, { force: true });
      } catch {
        // gone meanwhile
      }
    }
  }

  private finalPath(id: string, mimeType: string): string {
    return join(this.dir, `${id}.${mimeType === 'image/png' ? 'png' : 'jpg'}`);
  }

  /** Appends one piece; returns true once the image is complete. Pieces must come in order. */
  append(id: string, offset: number, total: number, base64: string, mimeType: string): boolean {
    if (!ID.test(id)) throw new LocalizedError(m('error.uploadInvalid'));
    if (mimeType !== 'image/jpeg' && mimeType !== 'image/png') throw new LocalizedError(m('error.notAnImage'));
    if (!Number.isInteger(total) || total <= 0 || total > MAX_UPLOAD_BYTES) throw new LocalizedError(m('error.imageTooLarge'));
    const data = Buffer.from(base64, 'base64');
    if (data.length === 0 || data.length > UPLOAD_CHUNK_BYTES || offset + data.length > total) throw new LocalizedError(m('error.uploadInvalid'));
    this.ensureDir();
    const part = join(this.dir, `${id}.part`);
    const size = existsSync(part) ? statSync(part).size : 0;
    // A repeated piece (the phone retried after a lost answer) is already written; pieces start at
    // multiples of UPLOAD_CHUNK_BYTES.
    if (offset < size && offset % UPLOAD_CHUNK_BYTES === 0 && offset + data.length <= size) return false;
    if (offset !== size) throw new LocalizedError(m('error.uploadInvalid'));
    const fd = openSync(part, 'a', 0o600);
    try {
      writeSync(fd, data);
    } finally {
      closeSync(fd);
    }
    if (offset + data.length < total) return false;
    const head = Buffer.alloc(8);
    const rd = openSync(part, 'r');
    try {
      readSync(rd, head, 0, 8, 0);
    } finally {
      closeSync(rd);
    }
    const jpeg = head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
    const png = head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    if (!(mimeType === 'image/jpeg' ? jpeg : png)) {
      rmSync(part, { force: true });
      throw new LocalizedError(m('error.notAnImage'));
    }
    renameSync(part, this.finalPath(id, mimeType));
    return true;
  }

  /** A completed upload. */
  get(id: string): Upload {
    if (!ID.test(id)) throw new LocalizedError(m('error.uploadMissing'));
    for (const mimeType of ['image/jpeg', 'image/png'] as const) {
      const path = this.finalPath(id, mimeType);
      if (existsSync(path)) return { path, mimeType };
    }
    throw new LocalizedError(m('error.uploadMissing'));
  }
}
