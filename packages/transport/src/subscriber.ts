import type { Upstash } from './upstash';

export type SubscriptionEvent =
  | { type: 'connecting'; attempt: number }
  | { type: 'ready'; connectMs: number }
  | { type: 'ended'; afterMs: number; error?: string }
  | { type: 'heartbeat_ok'; rttMs: number }
  | { type: 'heartbeat_missed'; waitedMs: number };

export interface KeepSubscribedOptions {
  onMessage: (message: string) => void;
  onEvent?: (event: SubscriptionEvent) => void;
  /**
   * Liveness check for long-lived subscriptions. When nothing has arrived for
   * `intervalMs`, publish `message` to the same channel and expect it back
   * within `timeoutMs`; otherwise drop the stream and reconnect. A silent
   * half-open TCP stream would otherwise leave the subscriber deaf with no
   * error. Each probe costs one Upstash command.
   */
  heartbeat?: {
    /** Silence before a probe; a function is read on every check (e.g. shorter while phones are online). */
    intervalMs: number | (() => number);
    timeoutMs: number;
    message: string;
  };
  minBackoffMs?: number;
  maxBackoffMs?: number;
}

export interface KeptSubscription {
  stop(): void;
}

/** Keeps one channel subscribed until stopped, reconnecting with exponential backoff. */
export function keepSubscribed(
  client: Upstash,
  channel: string,
  options: KeepSubscribedOptions,
): KeptSubscription {
  const { onMessage, onEvent, heartbeat } = options;
  const minBackoff = options.minBackoffMs ?? 1_000;
  const maxBackoff = options.maxBackoffMs ?? 30_000;
  let stopped = false;
  let current: AbortController | undefined;
  let wake: (() => void) | undefined;

  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });

  async function connectOnce(): Promise<{ wasReady: boolean; error?: string }> {
    const controller = new AbortController();
    current = controller;
    const startedAt = Date.now();
    let readyAt = 0;
    let lastAliveAt = 0;
    let probeSentAt = 0;
    let ticker: NodeJS.Timeout | undefined;

    const tick = () => {
      if (!heartbeat || controller.signal.aborted) return;
      const now = Date.now();
      if (probeSentAt && now - probeSentAt > heartbeat.timeoutMs) {
        onEvent?.({ type: 'heartbeat_missed', waitedMs: now - probeSentAt });
        controller.abort();
      } else if (!probeSentAt && now - lastAliveAt >= (typeof heartbeat.intervalMs === 'function' ? heartbeat.intervalMs() : heartbeat.intervalMs)) {
        probeSentAt = now;
        // A failed publish is a network problem too; the timeout catches it.
        client.publish(channel, heartbeat.message).catch(() => {});
      }
    };

    let error: string | undefined;
    try {
      await client.subscribe(channel, {
        signal: controller.signal,
        onReady: () => {
          readyAt = lastAliveAt = Date.now();
          onEvent?.({ type: 'ready', connectMs: readyAt - startedAt });
          if (heartbeat) {
            ticker = setInterval(tick, Math.min(5_000, heartbeat.timeoutMs / 3));
          }
        },
        onMessage: (message) => {
          const now = Date.now();
          lastAliveAt = now;
          if (heartbeat && message === heartbeat.message) {
            if (probeSentAt) onEvent?.({ type: 'heartbeat_ok', rttMs: now - probeSentAt });
            probeSentAt = 0;
            return;
          }
          onMessage(message);
        },
      });
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      if (ticker) clearInterval(ticker);
      controller.abort();
    }
    if (!stopped) {
      onEvent?.({ type: 'ended', afterMs: Date.now() - startedAt, ...(error ? { error } : {}) });
    }
    return { wasReady: readyAt > 0, ...(error ? { error } : {}) };
  }

  async function run() {
    let attempt = 0;
    let backoff = minBackoff;
    while (!stopped) {
      attempt += 1;
      onEvent?.({ type: 'connecting', attempt });
      const { wasReady, error } = await connectOnce();
      if (stopped) break;
      if (wasReady && !error) {
        // A healthy stream that the server ended: reconnect at once.
        backoff = minBackoff;
        continue;
      }
      if (wasReady) backoff = minBackoff;
      await sleep(backoff);
      backoff = Math.min(backoff * 2, maxBackoff);
    }
  }

  void run();

  return {
    stop() {
      stopped = true;
      current?.abort();
      wake?.();
    },
  };
}
