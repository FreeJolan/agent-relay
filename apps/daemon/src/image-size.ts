/**
 * Pixel size of an image from its first bytes (PNG, JPEG, GIF, WebP), so history can tell the phone
 * how big each image is before it loads and the placeholder doesn't change size. Unknown: undefined.
 */
import { openSync, readSync, closeSync, statSync } from 'node:fs';

export interface PixelSize {
  width: number;
  height: number;
}

/** How much of an image the size is looked for in (JPEG metadata can push the frame header back). */
const HEAD_BYTES = 128 * 1024;

const valid = (width: number, height: number): PixelSize | undefined =>
  width > 0 && height > 0 && width < 100_000 && height < 100_000 ? { width, height } : undefined;

export function imageSize(head: Buffer): PixelSize | undefined {
  if (head.length >= 24 && head.readUInt32BE(0) === 0x89504e47 && head.toString('ascii', 12, 16) === 'IHDR') {
    return valid(head.readUInt32BE(16), head.readUInt32BE(20));
  }
  if (head.length >= 10 && head.toString('ascii', 0, 4) === 'GIF8') return valid(head.readUInt16LE(6), head.readUInt16LE(8));
  if (head.length >= 30 && head.toString('ascii', 0, 4) === 'RIFF' && head.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = head.toString('ascii', 12, 16);
    if (chunk === 'VP8X') return valid(1 + head.readUIntLE(24, 3), 1 + head.readUIntLE(27, 3));
    if (chunk === 'VP8L') {
      const bits = head.readUInt32LE(21);
      return valid(1 + (bits & 0x3fff), 1 + ((bits >> 14) & 0x3fff));
    }
    if (chunk === 'VP8 ') return valid(head.readUInt16LE(26) & 0x3fff, head.readUInt16LE(28) & 0x3fff);
    return undefined;
  }
  if (head.length >= 4 && head[0] === 0xff && head[1] === 0xd8) {
    let i = 2;
    while (i + 9 < head.length) {
      if (head[i] !== 0xff) return undefined;
      const marker = head[i + 1]!;
      if (marker === 0xff) {
        i += 1;
        continue;
      }
      // Start of frame (not DHT/JPG/DAC): height, then width.
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return valid(head.readUInt16BE(i + 7), head.readUInt16BE(i + 5));
      }
      i += 2 + head.readUInt16BE(i + 2);
    }
  }
  return undefined;
}

/** Size of a base64-embedded image, decoding only its beginning. */
export function base64ImageSize(data: string): PixelSize | undefined {
  const chars = Math.min(data.length, Math.ceil(HEAD_BYTES / 3) * 4);
  return imageSize(Buffer.from(data.slice(0, chars - (chars % 4)), 'base64'));
}

const fileSizes = new Map<string, PixelSize | null>();

/** Size of an image file (cached per path, size and mtime). */
export function fileImageSize(path: string): PixelSize | undefined {
  let key: string;
  try {
    const st = statSync(path);
    key = `${path}|${st.size}|${st.mtimeMs}`;
  } catch {
    return undefined;
  }
  const known = fileSizes.get(key);
  if (known !== undefined) return known ?? undefined;
  let size: PixelSize | undefined;
  try {
    const fd = openSync(path, 'r');
    try {
      const head = Buffer.alloc(HEAD_BYTES);
      const read = readSync(fd, head, 0, HEAD_BYTES, 0);
      size = imageSize(head.subarray(0, read));
    } finally {
      closeSync(fd);
    }
  } catch {
    size = undefined;
  }
  if (fileSizes.size > 2_000) fileSizes.clear();
  fileSizes.set(key, size ?? null);
  return size;
}

/** `{width, height}` fields for an `EventImage`, when known. */
export const sizeFields = (size: PixelSize | undefined): Partial<PixelSize> => (size ? { width: size.width, height: size.height } : {});
