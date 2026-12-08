import { File } from 'expo-file-system';
import { nextRange } from './manifest';

const CHUNK_BYTES = 2 * 1024 * 1024;
const ATTEMPTS = 4;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Downloads `url` (`total` bytes) into `file` in Range requests, retrying each piece, so a slow or
 * flaky connection neither starts over nor gives up on the first dropped connection. What is
 * already in `file` is kept: calling it again after a failure continues where it stopped.
 */
export async function downloadInPieces(url: string, file: File, total: number, onProgress: (fraction: number) => void): Promise<void> {
  if (!file.exists || file.size > total) {
    if (file.exists) file.delete();
    file.create();
  }
  const part = new File(file.parentDirectory, `${file.name}.part`);
  let done = file.size;
  onProgress(done / total);
  for (let range = nextRange(done, total, CHUNK_BYTES); range; range = nextRange(done, total, CHUNK_BYTES)) {
    const { start, end } = range;
    let lastError: unknown;
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      try {
        if (part.exists) part.delete();
        await File.downloadFileAsync(url, part, {
          headers: { Range: `bytes=${start}-${end}` },
          onProgress: ({ bytesWritten }) => onProgress(Math.min(1, (start + bytesWritten) / total)),
        });
        lastError = undefined;
        break;
      } catch (err) {
        lastError = err;
        await sleep(2_000 * (attempt + 1));
      }
    }
    if (lastError) throw lastError;
    if (part.size === total && start === 0) {
      // The server ignored Range and sent the whole file.
      file.delete();
      await part.move(file);
      onProgress(1);
      return;
    }
    if (part.size !== end - start + 1) throw new Error(`Expected ${end - start + 1} bytes, got ${part.size}`);
    await file.write(await part.bytes(), { append: true });
    part.delete();
    done = end + 1;
    onProgress(done / total);
  }
}
