import type { ImageRef } from '@agent-relay/protocol';
import { useEffect, useState } from 'react';
import { useRelay } from './RelayProvider';

export interface LoadedImage {
  uri: string;
  width: number;
  height: number;
}

type Query = ReturnType<typeof useRelay>['query'];

const MAX_CACHE_CHARS = 32 * 1024 * 1024;
const MAX_PARALLEL = 2;

const cache = new Map<string, LoadedImage>();
const inflight = new Map<string, Promise<LoadedImage>>();
let active = 0;
const queue: (() => void)[] = [];

export const imageKey = (sessionId: string, ref: ImageRef) => `${sessionId}|${'id' in ref ? `id:${ref.id}` : `path:${ref.path}`}`;

function remember(key: string, image: LoadedImage) {
  cache.delete(key);
  cache.set(key, image);
  let size = 0;
  for (const value of cache.values()) size += value.uri.length;
  for (const [oldest, value] of cache) {
    if (size <= MAX_CACHE_CHARS || cache.size === 1) break;
    cache.delete(oldest);
    size -= value.uri.length;
  }
}

async function slot<T>(run: () => Promise<T>): Promise<T> {
  if (active >= MAX_PARALLEL) await new Promise<void>((resolve) => queue.push(resolve));
  active += 1;
  try {
    return await run();
  } finally {
    active -= 1;
    queue.shift()?.();
  }
}

/** Fetches an image of a session from the Mac once; later calls share the request and the cache. */
export function loadImage(query: Query, sessionId: string, ref: ImageRef): Promise<LoadedImage> {
  const key = imageKey(sessionId, ref);
  const hit = cache.get(key);
  if (hit) return Promise.resolve(hit);
  let pending = inflight.get(key);
  if (!pending) {
    pending = slot(async () => {
      // Only the reference itself (history images also carry their size).
      const reply = await query({ type: 'read_image', sessionId, image: 'id' in ref ? { id: ref.id } : { path: ref.path } });
      if (reply.type !== 'image') throw new Error('unexpected reply');
      const image = { uri: reply.dataUrl, width: reply.width, height: reply.height };
      remember(key, image);
      return image;
    }).finally(() => inflight.delete(key));
    inflight.set(key, pending);
  }
  return pending;
}

/** An image the phone has already (one it sent), so it shows without asking the Mac. */
export function seedImage(sessionId: string, ref: ImageRef, image: LoadedImage): void {
  remember(imageKey(sessionId, ref), image);
}

export function cachedImage(sessionId: string, ref: ImageRef): LoadedImage | undefined {
  return cache.get(imageKey(sessionId, ref));
}

/** The image, loading it when first shown. `retry` asks again after an error. */
export function useSessionImage(sessionId: string, ref: ImageRef): { image?: LoadedImage; error?: string; retry: () => void } {
  const { query } = useRelay();
  const key = imageKey(sessionId, ref);
  const [state, setState] = useState<{ key: string; image?: LoadedImage; error?: string; attempt: number }>(() => ({
    key,
    attempt: 0,
    ...(cachedImage(sessionId, ref) ? { image: cachedImage(sessionId, ref) } : {}),
  }));
  // A different image: start over (derived, not an effect).
  if (state.key !== key) setState({ key, attempt: 0, ...(cachedImage(sessionId, ref) ? { image: cachedImage(sessionId, ref) } : {}) });
  const { attempt } = state;
  const loaded = Boolean(state.image);
  const refId = 'id' in ref ? ref.id : undefined;
  const refPath = 'path' in ref ? ref.path : undefined;
  useEffect(() => {
    if (loaded) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ref = refId !== undefined ? { id: refId } : { path: refPath ?? '' };
    const load = (retry: boolean) =>
      loadImage(query, sessionId, ref).then(
        (image) => !cancelled && setState((s) => (s.key === key ? { ...s, image, error: undefined } : s)),
        (err: unknown) => {
          if (cancelled) return;
          // A just-sent image can be asked for before the Mac has finished writing it: try once more.
          if (retry) timer = setTimeout(() => load(false), 2_500);
          else setState((s) => (s.key === key ? { ...s, error: err instanceof Error ? err.message : String(err) } : s));
        },
      );
    load(attempt === 0);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [key, attempt, loaded, query, sessionId, refId, refPath]);
  return {
    ...(state.image ? { image: state.image } : {}),
    ...(state.error ? { error: state.error } : {}),
    retry: () => setState((s) => ({ ...s, error: undefined, attempt: s.attempt + 1 })),
  };
}
