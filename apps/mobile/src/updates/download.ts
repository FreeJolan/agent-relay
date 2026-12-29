import { File } from 'expo-file-system';
import { nextRange } from './manifest';

const CHUNK_BYTES = 2 * 1024 * 1024;
const SAMPLE_BYTES = 256 * 1024;
const ATTEMPTS = 4;
const STALL_MS = 15_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface Sample {
  url: string;
  bytes: Uint8Array;
}

/** Race complete, equal-size ranges, including the cost of connecting. Reuse the winner's bytes. */
export async function fastestRange(urls: readonly string[], start: number, total: number): Promise<Sample | null> {
  const range = nextRange(start, total, SAMPLE_BYTES);
  if (!range || urls.length < 2) return null;
  const { end } = range;
  const length = end - start + 1;
  const controllers = urls.map(() => new AbortController());
  const abort = () => controllers.forEach((controller) => controller.abort());
  let remaining = urls.length;
  return new Promise<Sample | null>((resolve) => {
    const timer = setTimeout(() => {
      resolve(null);
      abort();
    }, 8_000);
    urls.forEach(async (url, i) => {
      const controller = controllers[i]!;
      try {
        const response = await fetch(url, {
          headers: { Range: `bytes=${start}-${end}`, 'Cache-Control': 'no-cache' },
          credentials: 'omit',
          cache: 'no-store',
          signal: controller.signal,
        });
        // Refuse full responses before reading their bodies. A 200 or a fast
        // HTML error page must not win a race against an actual APK range.
        if (response.status !== 206 || response.headers.get('content-range') !== `bytes ${start}-${end}/${total}`) return;
        const declared = response.headers.get('content-length');
        if (declared !== null && Number(declared) !== length) return;
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (bytes.length !== length) return;
        resolve({ url, bytes });
        clearTimeout(timer);
        abort();
      } catch {
        // Another route may still finish. If none do, try the regular downloader.
      } finally {
        controller.abort();
        if (--remaining === 0) {
          clearTimeout(timer);
          resolve(null);
        }
      }
    });
  });
}

/** Resume at the last committed byte. A failed piece can come from another server. */
export async function downloadInPieces(
  url: string,
  file: File,
  total: number,
  onProgress: (fraction: number) => void,
  mirrors: readonly string[] = [],
): Promise<void> {
  if (!file.exists || file.size > total) {
    if (file.exists) file.delete();
    file.create();
  }
  const part = new File(file.parentDirectory, `${file.name}.part`);
  if (part.exists) part.delete();
  const routes = [url, ...mirrors];
  let done = file.size;
  onProgress(done / total);
  const sample = await fastestRange(routes, done, total);
  if (sample) {
    await file.write(sample.bytes, { append: true });
    done += sample.bytes.length;
    onProgress(done / total);
    // Keep the original URL first in line if the winning mirror later fails.
    routes.splice(routes.indexOf(sample.url), 1);
    routes.unshift(sample.url);
  }

  for (let range = nextRange(done, total, CHUNK_BYTES); range; range = nextRange(done, total, CHUNK_BYTES)) {
    const { start, end } = range;
    for (let attempt = 0; ; attempt++) {
      const controller = new AbortController();
      const timeout = () => controller.abort();
      let timer = setTimeout(timeout, STALL_MS);
      try {
        if (part.exists) part.delete();
        await File.downloadFileAsync(routes[0]!, part, {
          headers: { Range: `bytes=${start}-${end}` },
          signal: controller.signal,
          onProgress: ({ bytesWritten }) => {
            clearTimeout(timer);
            timer = setTimeout(timeout, STALL_MS);
            if (start > 0 && bytesWritten > end - start + 1) return controller.abort();
            onProgress(Math.min(1, (start + bytesWritten) / total));
          },
        });
        if (part.size !== end - start + 1 && !(part.size === total && start === 0)) {
          throw new Error(`Expected ${end - start + 1} bytes, got ${part.size}`);
        }
        break;
      } catch (err) {
        clearTimeout(timer);
        if (part.exists) part.delete();
        if (attempt + 1 >= ATTEMPTS) throw err;
        routes.push(routes.shift()!);
        if ((attempt + 1) % routes.length === 0) await sleep(2_000 * (attempt + 1));
      } finally {
        clearTimeout(timer);
      }
    }
    if (part.size === total && start === 0) {
      // The server ignored Range and sent the whole file.
      file.delete();
      await part.move(file);
      onProgress(1);
      return;
    }
    await file.write(await part.bytes(), { append: true });
    part.delete();
    done = end + 1;
    onProgress(done / total);
  }
}
