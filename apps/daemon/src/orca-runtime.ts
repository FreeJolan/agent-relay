/**
 * Orca's local runtime RPC: the newline-delimited JSON the `orca` CLI itself speaks to the running
 * app over a private unix socket (`<userData>/orca-runtime.json` names the socket and its token).
 * It reaches what the CLI does not expose: a chat's model / effort / plan-mode options, sending
 * images, a real interrupt, renaming and conversation commands (/compact).
 *
 * Session mutations carry an envelope with a fingerprint of the request (sha256 over canonical
 * JSON), the way Orca's own clients send them; see Orca's agent-session-mutation-envelope.ts.
 */
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';

const ORCA_DATA = join(homedir(), 'Library', 'Application Support', 'orca');
/** Orca's limit for one request line. */
const MAX_LINE_BYTES = 1_048_576;

interface RuntimeMetadata {
  runtimeId?: string;
  authToken?: string;
  transports?: { kind?: string; endpoint?: string }[];
}

export class OrcaRuntimeError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

function metadata(dataDir: string): { endpoint: string; authToken: string } {
  let meta: RuntimeMetadata;
  try {
    meta = JSON.parse(readFileSync(join(dataDir, 'orca-runtime.json'), 'utf8')) as RuntimeMetadata;
  } catch {
    throw new OrcaRuntimeError('Orca is not running', 'runtime_unavailable');
  }
  const endpoint = meta.transports?.find((t) => t.kind === 'unix')?.endpoint;
  if (!endpoint || !meta.authToken) throw new OrcaRuntimeError('Orca runtime metadata is incomplete', 'runtime_unavailable');
  return { endpoint, authToken: meta.authToken };
}

/** Sorted keys, no undefined fields, no whitespace: how Orca hashes request fields. */
export function canonicalize(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalize(entry)}`).join(',')}}`;
}

export function payloadFingerprint(method: string, sessionId: string, fields: Record<string, unknown>): string {
  return createHash('sha256').update(canonicalize({ method, sessionId, fields })).digest('hex');
}

export function envelope(method: string, sessionId: string, fields: Record<string, unknown>, fence: number | null) {
  return {
    sessionId,
    expectedRuntimeFence: fence,
    clientOperationId: `${Date.now()}-${randomUUID().replaceAll('-', '')}`,
    payloadFingerprint: payloadFingerprint(method, sessionId, fields),
  };
}

/** One RPC over a fresh connection (Orca closes idle sockets after 30 s). */
export function call<T>(method: string, params: unknown, timeoutMs = 20_000, dataDir = ORCA_DATA): Promise<T> {
  let endpoint: string;
  let authToken: string;
  try {
    ({ endpoint, authToken } = metadata(dataDir));
  } catch (err) {
    return Promise.reject(err);
  }
  const id = randomUUID();
  const line = `${JSON.stringify({ id, authToken, method, params })}\n`;
  if (Buffer.byteLength(line) > MAX_LINE_BYTES) return Promise.reject(new OrcaRuntimeError('request too large', 'invalid_argument'));
  return new Promise<T>((resolve, reject) => {
    const socket = createConnection(endpoint);
    let buffer = '';
    let done = false;
    const finish = (error: Error | null, result?: T) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      if (error) reject(error);
      else resolve(result as T);
    };
    const timer = setTimeout(() => finish(new OrcaRuntimeError(`${method}: Orca did not answer in time`, 'runtime_timeout')), timeoutMs);
    socket.setEncoding('utf8');
    socket.on('error', () => finish(new OrcaRuntimeError('Could not connect to Orca', 'runtime_unavailable')));
    socket.on('close', () => finish(new OrcaRuntimeError('Orca closed the connection', 'runtime_unavailable')));
    socket.on('connect', () => socket.write(line));
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      let newline: number;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const text = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!text) continue;
        let frame: { id?: string; ok?: boolean; result?: unknown; error?: { code?: string; message?: string }; type?: string };
        try {
          frame = JSON.parse(text);
        } catch {
          return finish(new OrcaRuntimeError('invalid response from Orca', 'invalid_runtime_response'));
        }
        if (frame.id !== id) continue; // keepalives and other frames
        if (frame.ok === false) return finish(new OrcaRuntimeError(`${method}: ${frame.error?.message ?? 'refused'}`, frame.error?.code ?? 'error'));
        return finish(null, frame.result as T);
      }
    });
  });
}

/** A session mutation's answer: `{ok: true, value}` or a refusal. */
interface MutationResult<V> {
  ok: boolean;
  value?: V;
  refusal?: { code?: string; message?: string };
}

export interface OrcaModel {
  id: string;
  label: string;
  isDefault?: boolean;
  efforts?: { value: string; label: string }[];
  defaultEffort?: string;
  supportsFastMode?: boolean;
}

export interface OrcaSessionOptions {
  models?: OrcaModel[];
  current?: { model?: string; effort?: string; fastMode?: boolean; interactionMode?: string; permissionMode?: string };
  acceptsImages?: boolean;
  conversationCommands?: string[] | unknown;
}

export interface OrcaCommand {
  name: string;
  kind?: string;
  description?: string;
  argumentHint?: string;
}

/** Client for one Orca install (a different data dir in tests). */
export class OrcaRuntime {
  constructor(private readonly dataDir = ORCA_DATA) {}

  call<T>(method: string, params: unknown, timeoutMs?: number): Promise<T> {
    return call<T>(method, params, timeoutMs, this.dataDir);
  }

  /** The session's write fence (from the newest history page). */
  async fence(sessionId: string): Promise<number | null> {
    const history = await this.call<{ page?: { fence?: number } }>('agentSession.history', { sessionId, direction: 'tail', limit: 1 });
    return typeof history.page?.fence === 'number' ? history.page.fence : null;
  }

  async mutate<V>(method: string, sessionId: string, fields: Record<string, unknown>, timeoutMs?: number): Promise<V> {
    const fence = await this.fence(sessionId);
    const result = await this.call<MutationResult<V>>(method, { ...fields, envelope: envelope(method, sessionId, fields, fence) }, timeoutMs);
    if (!result?.ok) throw new OrcaRuntimeError(`${method}: ${result?.refusal?.message ?? result?.refusal?.code ?? 'refused'}`, result?.refusal?.code ?? 'refused');
    return result.value as V;
  }

  options(sessionId: string): Promise<OrcaSessionOptions> {
    return this.call<OrcaSessionOptions>('agentSession.options', { sessionId });
  }

  async setOption(sessionId: string, key: string, value: string): Promise<void> {
    await this.mutate('agentSession.setOption', sessionId, { key, value });
  }

  async commands(sessionId: string): Promise<OrcaCommand[]> {
    const result = await this.call<{ commands?: OrcaCommand[] }>('agentSession.commands', { sessionId }, 8_000);
    return result.commands ?? [];
  }

  /** A user message with images (absolute paths of files on this Mac). `steer`: join the running turn. */
  async send(sessionId: string, text: string, imagePaths: string[], steer: boolean): Promise<void> {
    const blocks = [...(text ? [{ type: 'text', text }] : []), ...imagePaths.map((path) => ({ type: 'image-ref', path }))];
    const body = { kind: 'message', role: 'user', blocks };
    await this.mutate('agentSession.send', sessionId, { body, ...(steer ? {} : { delivery: 'queue-if-active' }) });
  }

  /** Interrupts the running turn (the desktop's Stop). */
  async cancel(sessionId: string): Promise<boolean> {
    const value = await this.mutate<{ cancelled?: boolean }>('agentSession.cancel', sessionId, {});
    return value?.cancelled !== false;
  }

  async compact(sessionId: string): Promise<void> {
    await this.mutate('agentSession.conversationCommand', sessionId, { command: 'compact', delivery: 'queue-if-active' }, 200_000);
  }

  async rename(sessionId: string, name: string): Promise<void> {
    await this.call('agentSession.rename', { sessionId, name });
  }
}
