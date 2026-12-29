import { afterEach, describe, expect, it, vi } from 'vitest';
import { File } from 'expo-file-system';
import { downloadInPieces, fastestRange } from './download';

vi.mock('expo-file-system', () => ({
  File: class {
    static downloadFileAsync = vi.fn();
    exists = false;
    data = new Uint8Array();
    get size() { return this.data.length; }
    create() { this.exists = true; }
    delete() { this.exists = false; this.data = new Uint8Array(); }
    async bytes() { return this.data; }
    async write(data: Uint8Array) {
      const result = new Uint8Array(this.size + data.length);
      result.set(this.data);
      result.set(data, this.size);
      this.data = result;
    }
    async move(other: File) {
      other.create();
      await other.write(this.data);
      this.delete();
    }
  },
}));

const site = 'https://site/app.apk';
const mirror = 'https://mirror/app.apk';
const sample = 256 * 1024;
const native = vi.mocked(File.downloadFileAsync);

function response(from: number, length: number, total: number, value = 7) {
  return new Response(new Uint8Array(length).fill(value), {
    status: 206,
    headers: { 'Content-Range': `bytes ${from}-${from + length - 1}/${total}` },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  native.mockReset();
});

describe('Android download selection', () => {
  it('waits for actual bytes, cancels the slower route, and resumes at the requested offset', async () => {
    const signals: AbortSignal[] = [];
    const fetch = vi.fn(async (url: string, init: RequestInit) => {
      signals.push(init.signal!);
      const res = response(5, 3, 8);
      if (url === site) res.arrayBuffer = () => new Promise(() => {});
      return res;
    });
    vi.stubGlobal('fetch', fetch);
    expect(await fastestRange([site, mirror], 5, 8)).toEqual({ url: mirror, bytes: new Uint8Array([7, 7, 7]) });
    expect(fetch.mock.calls.map(([, init]) => init.headers)).toEqual([
      expect.objectContaining({ Range: 'bytes=5-7' }), expect.objectContaining({ Range: 'bytes=5-7' }),
    ]);
    expect(signals[0]?.aborted).toBe(true);
  });

  it('rejects an ignored Range, a mismatched range, wrong length or a missing mirror', async () => {
    const full = new Response(new Uint8Array(3));
    const read = vi.spyOn(full, 'arrayBuffer');
    const truncated = new Response('a', { status: 206, headers: { 'content-range': 'bytes 0-2/3' } });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(full).mockResolvedValueOnce(response(0, 3, 4))
      .mockResolvedValueOnce(truncated).mockResolvedValueOnce(new Response(null, { status: 404 })));
    expect(await fastestRange([site, mirror], 0, 3)).toBeNull();
    expect(read).not.toHaveBeenCalled();
    expect(await fastestRange([site, mirror], 0, 3)).toBeNull();
  });

  it('bounds the wait even when every sample stalls', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    const pending = fastestRange([site, mirror], 0, 5);
    await vi.advanceTimersByTimeAsync(8_000);
    expect(await pending).toBeNull();
  });

  it('reuses the winning bytes and retries a short part at exactly the same offset on the other route', async () => {
    const total = 2 + sample + 3;
    vi.stubGlobal('fetch', vi.fn(async (url) => url === mirror ? response(2, sample, total) : new Response(null, { status: 503 })));
    native.mockImplementation(async (url, to) => {
      const dest = to as File;
      dest.create();
      await dest.write(new Uint8Array(url === mirror ? [9] : [1, 2, 3]));
      return dest;
    });
    const file = new File('file:///cache/a.apk');
    file.create();
    await file.write(new Uint8Array([4, 5]));
    const progress = vi.fn();
    await downloadInPieces(site, file, total, progress, [mirror]);
    expect(native.mock.calls.map(([url, , opts]) => [url, opts?.headers?.Range])).toEqual([
      [mirror, 'bytes=262146-262148'], [site, 'bytes=262146-262148'],
    ]);
    expect(file.size).toBe(total);
    expect([...(await file.bytes()).slice(0, 4)]).toEqual([4, 5, 7, 7]);
    expect([...(await file.bytes()).slice(-4)]).toEqual([7, 1, 2, 3]);
    expect(progress).toHaveBeenLastCalledWith(1);
  });

  it('does not probe a single site or fetch an already complete file', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const file = new File('file:///cache/old.apk');
    native.mockImplementationOnce(async (_, dest) => {
      const part = dest as File;
      part.create();
      await part.write(new Uint8Array([1, 2]));
      return part;
    });
    await downloadInPieces(site, file, 2, vi.fn());
    await downloadInPieces(site, file, 2, vi.fn(), [mirror]);
    expect(fetch).not.toHaveBeenCalled();
    expect(native).toHaveBeenCalledTimes(1);
  });

  it('switches a stalled native download to the backup without waiting for a backoff', async () => {
    vi.useFakeTimers();
    const total = sample + 1;
    vi.stubGlobal('fetch', vi.fn(async (url) => url === site ? response(0, sample, total) : new Response(null, { status: 404 })));
    native.mockImplementationOnce((_, __, options) => new Promise((_, reject) => {
      options?.signal?.addEventListener('abort', () => reject(new Error('timeout')));
    }));
    native.mockImplementationOnce(async (_, dest) => {
      const part = dest as File;
      part.create();
      await part.write(new Uint8Array([42]));
      return part;
    });
    const file = new File('file:///cache/stalled.apk');
    const pending = downloadInPieces(site, file, total, vi.fn(), [mirror]);
    await vi.advanceTimersByTimeAsync(15_000);
    await pending;
    expect(native.mock.calls.map(([url]) => url)).toEqual([site, mirror]);
    expect(file.size).toBe(total);
  });
});
