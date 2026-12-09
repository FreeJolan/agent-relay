/**
 * Minimal Upstash Redis REST client: commands, PUBLISH, and SUBSCRIBE over
 * Server-Sent Events. Everything is outbound HTTPS on port 443, which is the
 * only thing the office Mac and Vercel Functions both allow without extra setup.
 *
 * Docs: https://upstash.com/docs/redis/features/restapi (Subscribe & Publish Commands)
 */

export interface UpstashConfig {
  /** REST URL, e.g. https://xxx.upstash.io */
  url: string;
  /** Standard (read-write) REST token. */
  token: string;
  /** Per-command limit (default `COMMAND_TIMEOUT_MS`). */
  timeoutMs?: number;
}

/** How long one REST command may take; a message to a phone is a few KB to ~70 KB. */
export const COMMAND_TIMEOUT_MS = 12_000;

export class UpstashError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'UpstashError';
  }
}

export interface SubscribeHandlers {
  signal: AbortSignal;
  /** Called once Upstash confirms the subscription. */
  onReady?: () => void;
  onMessage: (message: string) => void;
}

/**
 * What this process sent to Upstash, for usage accounting (Upstash bills per command).
 * `sseMessages` are messages received on subscriptions; whether Upstash bills those too is
 * not documented, so they are counted separately.
 */
export interface UpstashUsage {
  /** Commands by name (`PUBLISH`, `GET`, `SUBSCRIBE`, …). */
  commands: Record<string, number>;
  requestBytes: number;
  responseBytes: number;
  sseMessages: number;
  sseBytes: number;
}

const emptyUsage = (): UpstashUsage => ({ commands: {}, requestBytes: 0, responseBytes: 0, sseMessages: 0, sseBytes: 0 });
/** Process-wide running totals. */
const usage = emptyUsage();

/** Running totals so far (a copy). Diff two of them with `usageSince`. */
export function upstashUsage(): UpstashUsage {
  return { ...usage, commands: { ...usage.commands } };
}

/** What was used after `earlier` (an `upstashUsage()` snapshot). */
export function usageSince(earlier: UpstashUsage): UpstashUsage {
  const now = upstashUsage();
  const commands: Record<string, number> = {};
  for (const [name, n] of Object.entries(now.commands)) {
    const d = n - (earlier.commands[name] ?? 0);
    if (d) commands[name] = d;
  }
  return {
    commands,
    requestBytes: now.requestBytes - earlier.requestBytes,
    responseBytes: now.responseBytes - earlier.responseBytes,
    sseMessages: now.sseMessages - earlier.sseMessages,
    sseBytes: now.sseBytes - earlier.sseBytes,
  };
}

/** Total commands in a usage snapshot. */
export const commandCount = (u: UpstashUsage): number => Object.values(u.commands).reduce((a, b) => a + b, 0);

const countCommand = (name: string) => {
  usage.commands[name] = (usage.commands[name] ?? 0) + 1;
};

/** Reads Upstash credentials from the env vars the Vercel Marketplace integration creates. */
export function upstashConfigFromEnv(env: NodeJS.ProcessEnv = process.env): UpstashConfig {
  const url = env.KV_REST_API_URL ?? env.UPSTASH_REDIS_REST_URL;
  const token = env.KV_REST_API_TOKEN ?? env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) {
    throw new Error(
      'Missing Upstash credentials: set KV_REST_API_URL and KV_REST_API_TOKEN ' +
        '(or UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN).',
    );
  }
  return { url: url.replace(/\/+$/, ''), token };
}

export class Upstash {
  constructor(private readonly config: UpstashConfig) {}

  /**
   * Runs one Redis command, e.g. `command('GET', 'key')`. Gives up after `COMMAND_TIMEOUT_MS`: a
   * pooled connection the network silently dropped (an idle VPN or NAT mapping) would otherwise
   * hang until the HTTP client's own five-minute limit, holding up everything queued behind it.
   */
  async command<T = unknown>(...args: (string | number)[]): Promise<T> {
    const payload = JSON.stringify(args);
    countCommand(String(args[0]).toUpperCase());
    usage.requestBytes += Buffer.byteLength(payload);
    let res: Response;
    let text: string;
    try {
      res = await fetch(this.config.url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.config.token}`,
          'Content-Type': 'application/json',
        },
        body: payload,
        signal: AbortSignal.timeout(this.config.timeoutMs ?? COMMAND_TIMEOUT_MS),
      });
      text = await res.text();
    } catch (err) {
      if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
        throw new UpstashError(`${String(args[0])} timed out`, 0);
      }
      throw err;
    }
    usage.responseBytes += Buffer.byteLength(text);
    let body: { result?: T; error?: string };
    try {
      body = JSON.parse(text) as { result?: T; error?: string };
    } catch {
      throw new UpstashError(`HTTP ${res.status}: ${text.slice(0, 200)}`, res.status);
    }
    if (!res.ok || body.error !== undefined) {
      throw new UpstashError(body.error ?? `HTTP ${res.status}`, res.status);
    }
    return body.result as T;
  }

  /** Publishes a message. Resolves to the number of subscribers that received it. */
  publish(channel: string, message: string): Promise<number> {
    return this.command<number>('PUBLISH', channel, message);
  }

  /**
   * Subscribes to one channel and streams messages until the server ends the
   * stream or `signal` aborts. Resolves when the stream ends (including on
   * abort); rejects on HTTP or network errors so the caller can reconnect.
   *
   * Messages must not contain raw newlines (SSE is line-based). JSON from
   * `JSON.stringify` and base64 are safe.
   */
  async subscribe(channel: string, handlers: SubscribeHandlers): Promise<void> {
    const { signal, onReady } = handlers;
    const onMessage = (message: string) => {
      usage.sseMessages += 1;
      usage.sseBytes += Buffer.byteLength(message);
      handlers.onMessage(message);
    };
    countCommand('SUBSCRIBE');
    let res: Response;
    try {
      res = await fetch(`${this.config.url}/subscribe/${encodeURIComponent(channel)}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.config.token}`,
          Accept: 'text/event-stream',
        },
        signal,
      });
    } catch (err) {
      if (signal.aborted) return;
      throw err;
    }
    if (!res.ok || !res.body) {
      const text = await res.text().catch(() => '');
      throw new UpstashError(`subscribe failed: HTTP ${res.status} ${text.slice(0, 200)}`, res.status);
    }

    const parser = new SseLineParser(channel, { onReady, onMessage });
    const decoder = new TextDecoder();
    const reader = res.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parser.push(decoder.decode(value, { stream: true }));
      }
      parser.push(decoder.decode());
    } catch (err) {
      if (signal.aborted) return;
      throw err;
    } finally {
      reader.releaseLock();
    }
  }
}

/**
 * Parses Upstash's SSE subscribe stream. Each event is one `data:` line:
 *   data: subscribe,<channel>,<count>
 *   data: message,<channel>,<payload>
 * The payload is everything after the channel, so it may contain commas.
 */
export class SseLineParser {
  private buffer = '';
  private readonly messagePrefix: string;
  private readonly subscribePrefix: string;

  constructor(
    channel: string,
    private readonly handlers: Pick<SubscribeHandlers, 'onReady' | 'onMessage'>,
  ) {
    this.messagePrefix = `message,${channel},`;
    this.subscribePrefix = `subscribe,${channel},`;
  }

  push(chunk: string): void {
    this.buffer += chunk;
    let newline: number;
    while ((newline = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, newline).replace(/\r$/, '');
      this.buffer = this.buffer.slice(newline + 1);
      this.line(line);
    }
  }

  private line(line: string): void {
    if (!line.startsWith('data:')) return; // blank separators, comments, `event:` lines
    const data = line.slice(line.startsWith('data: ') ? 6 : 5);
    if (data.startsWith(this.messagePrefix)) {
      this.handlers.onMessage(data.slice(this.messagePrefix.length));
    } else if (data.startsWith(this.subscribePrefix)) {
      this.handlers.onReady?.();
    }
  }
}
