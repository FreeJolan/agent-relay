/**
 * Things the phone can make happen on the Mac: send messages to agents.
 * (Answers and approvals go through pending.ts / hooks-server.ts.)
 */
import { execFile } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { agentapiEnv, antigravityHub, sendWithImages } from './antigravity-hub';
import { homeDir } from './config';
import { m, type Text } from './i18n';

const execFileAsync = promisify(execFile);
const ORCA_CLI = process.env.ORCA_CLI_COMMAND ?? (existsSync('/Applications/Orca.app/Contents/Resources/bin/orca') ? '/Applications/Orca.app/Contents/Resources/bin/orca' : 'orca');
const LANGUAGE_SERVER = '/Applications/Antigravity.app/Contents/Resources/bin/language_server';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ORCA_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
/** Shown to Antigravity when the message could not be posted as the user. */
export const PHONE_PREFIX = "[From the user's phone] ";

export interface SendResult {
  ok: boolean;
  /** 'user': recorded as the user's own message. 'system': delivered as a system note. */
  delivery?: 'user' | 'system';
  error?: Text;
  /** Failed by timing out: the agent may have the message all the same. */
  uncertain?: true;
}

// ---------------------------------------------------------------------------
// Orca
// ---------------------------------------------------------------------------

export async function sendToOrca(orcaSessionId: string, text: string, now: boolean): Promise<SendResult> {
  if (!ORCA_ID.test(orcaSessionId) || orcaSessionId.startsWith('pane:')) return { ok: false, error: m('error.cannotSend') };
  const { ORCA_ENVIRONMENT: _env, ORCA_PAIRING_CODE: _code, ...env } = process.env;
  const args = ['agent', 'send', '--id', orcaSessionId, '--text', text, ...(now ? ['--now'] : []), '--json'];
  let stdout: string;
  try {
    ({ stdout } = await execFileAsync(ORCA_CLI, args, { timeout: 30_000, maxBuffer: 4 * 1024 * 1024, env }));
  } catch (err) {
    // The CLI exits non-zero with JSON on stdout for refusals.
    stdout = (err as { stdout?: string }).stdout ?? '';
    if ((err as { killed?: boolean }).killed) return { ok: false, error: m('error.orcaTimeout'), uncertain: true };
    if (!stdout) return { ok: false, error: err instanceof Error ? err.message.slice(0, 300) : String(err) };
  }
  try {
    const body = JSON.parse(stdout) as { ok?: boolean; result?: { status?: string }; error?: { message?: string; code?: string } };
    if (body.ok && body.result?.status === 'accepted') return { ok: true, delivery: 'user' };
    return { ok: false, error: body.error?.message ?? body.error?.code ?? m('error.orcaStatus', { status: body.result?.status ?? '?' }) };
  } catch {
    return { ok: false, error: stdout.slice(0, 300) };
  }
}

// ---------------------------------------------------------------------------
// Antigravity
// ---------------------------------------------------------------------------

function postJson(port: number, token: string, path: string, body: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path,
        method: 'POST',
        timeout: 40_000,
        headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload), authorization: `Bearer ${token}` },
      },
      (res) => {
        let out = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (out += c));
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode ?? 0, json: JSON.parse(out) as Record<string, unknown> });
          } catch {
            resolve({ status: res.statusCode ?? 0, json: {} });
          }
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(payload);
  });
}

/** Through the agent-relay sidecar: recorded as the user's own message. */
async function sendViaSidecar(conversationId: string, text: string, model?: string): Promise<SendResult | undefined> {
  const path = join(homeDir, 'antigravity-bridge.json');
  if (!existsSync(path)) return undefined;
  let state: { port: number; token: string };
  try {
    state = JSON.parse(readFileSync(path, 'utf8')) as typeof state;
  } catch {
    return undefined;
  }
  try {
    const { status, json } = await postJson(state.port, state.token, '/v1/send', { conversationId, text, ...(model ? { model } : {}) });
    if (status === 200 && json.ok) return { ok: true, delivery: 'user' };
    return { ok: false, error: String(json.error ?? `sidecar HTTP ${status}`) };
  } catch {
    return undefined; // sidecar not reachable: fall back
  }
}

/** Without the sidecar, agentapi can only post a system message (needs the running app's hub). */
async function sendAsSystemMessage(conversationId: string, text: string): Promise<SendResult> {
  const hub = antigravityHub();
  if (!hub) return { ok: false, error: m('error.agNotRunning') };
  try {
    const { stdout } = await execFileAsync(LANGUAGE_SERVER, ['agentapi', 'send-message', conversationId, `${PHONE_PREFIX}${text}`], {
      timeout: 30_000,
      env: agentapiEnv(hub),
    });
    const body = JSON.parse(stdout) as { error?: string };
    return body.error ? { ok: false, error: agentapiError(body.error) } : { ok: true, delivery: 'system' };
  } catch (err) {
    // agentapi exits non-zero with its JSON on stdout; the exec error itself only repeats the command line.
    const stdout = (err as { stdout?: string }).stdout ?? '';
    try {
      const body = JSON.parse(stdout) as { error?: string };
      if (body.error) return { ok: false, error: agentapiError(body.error) };
    } catch {
      // not JSON
    }
    return { ok: false, error: err instanceof Error ? (err.message.split('\n').at(-1) || err.message).slice(0, 300) : String(err) };
  }
}

/** A gRPC error from agentapi; Antigravity's language server not answering means it was closed. */
function agentapiError(error: string): Text {
  return /connection refused|code = Unavailable/i.test(error) ? m('error.agNotRunning') : error.slice(0, 300);
}

/**
 * `model`: an `agentapi --model` id for this message (needs the sidecar). `images`: sent through
 * the app's own send call, which records them on the message (the model choice does not apply).
 */
export async function sendToAntigravity(
  conversationId: string,
  text: string,
  options: { model?: string; images?: { mimeType: string; data: Buffer }[] } = {},
): Promise<SendResult> {
  if (!UUID.test(conversationId)) return { ok: false, error: m('error.invalidSessionId') };
  if (options.images?.length) {
    const hub = antigravityHub();
    if (!hub) return { ok: false, error: m('error.agNotRunning') };
    try {
      await sendWithImages(hub, conversationId, text, options.images);
      return { ok: true, delivery: 'user' };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message.slice(0, 300) : String(err) };
    }
  }
  return (await sendViaSidecar(conversationId, text, options.model)) ?? sendAsSystemMessage(conversationId, text);
}

// ---------------------------------------------------------------------------
// Audit log
// ---------------------------------------------------------------------------

/** One JSON line per remote action in ~/.agent-relay/audit.log (0600). */
export function audit(entry: Record<string, unknown>): void {
  try {
    appendFileSync(join(homeDir, 'audit.log'), JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n', { mode: 0o600 });
  } catch {
    // never let auditing break an action
  }
}
