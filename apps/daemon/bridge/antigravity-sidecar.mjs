// Agent Relay sidecar for Antigravity.
//
// Antigravity starts this process (see ~/.gemini/config/sidecars/agent-relay/)
// and gives it a sidecar identity, which `agentapi send-message --as-user`
// requires so a phone message is recorded as the user's own message. The
// Antigravity credentials stay in this process; the daemon only gets a local
// port and a random token for this endpoint, in ~/.agent-relay/antigravity-bridge.json.
import { execFile } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';

const dir = join(homedir(), '.agent-relay');
const statePath = join(dir, 'antigravity-bridge.json');
const token = randomBytes(24).toString('base64url');
// `agentapi` is on the sidecar's PATH. ANTIGRAVITY_AGENTAPI_EXE is the language
// server binary itself, which needs `agentapi` as its first argument.
function runAgentapi(args, callback) {
  execFile('agentapi', args, { timeout: 30_000 }, (error, stdout, stderr) => {
    if (error && error.code === 'ENOENT' && process.env.ANTIGRAVITY_AGENTAPI_EXE) {
      return execFile(process.env.ANTIGRAVITY_AGENTAPI_EXE, ['agentapi', ...args], { timeout: 30_000 }, callback);
    }
    callback(error, stdout, stderr);
  });
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function authorized(req) {
  const given = Buffer.from((req.headers.authorization || '').replace(/^Bearer /, ''));
  const expected = Buffer.from(token);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

function reply(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

const MODEL = /^[A-Za-z0-9_.:-]{1,80}$/;

const server = createServer((req, res) => {
  if (!authorized(req)) return reply(res, 404, {});
  if (req.method === 'GET' && req.url === '/v1/health') return reply(res, 200, { ok: true, pid: process.pid });
  if (req.method !== 'POST' || req.url !== '/v1/send') return reply(res, 404, {});
  let raw = '';
  req.setEncoding('utf8');
  req.on('data', (chunk) => {
    raw += chunk;
    if (raw.length > 256 * 1024) req.destroy();
  });
  req.on('end', () => {
    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      return reply(res, 400, { ok: false, error: 'bad json' });
    }
    const { conversationId, text, model } = body;
    if (typeof conversationId !== 'string' || !UUID.test(conversationId) || typeof text !== 'string' || !text.trim()) {
      return reply(res, 400, { ok: false, error: 'bad request' });
    }
    // Optional model for this message (`agentapi send-message --as-user --model=…`).
    if (model !== undefined && (typeof model !== 'string' || !MODEL.test(model))) return reply(res, 400, { ok: false, error: 'bad model' });
    const args = ['send-message', '--as-user', ...(model ? [`--model=${model}`] : []), conversationId, text];
    runAgentapi(args, (error, stdout, stderr) => {
      let parsed;
      try {
        parsed = JSON.parse(stdout);
      } catch {
        // keep raw output below
      }
      if (error || !parsed || parsed.error) {
        const detail = (parsed && parsed.error) || (error ? String(error.message || error) : '') || stdout.slice(0, 300);
        return reply(res, 502, { ok: false, error: String(detail).slice(0, 500) });
      }
      reply(res, 200, { ok: true });
    });
  });
});

server.listen(0, '127.0.0.1', () => {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(statePath, JSON.stringify({ port: server.address().port, token, pid: process.pid, startedAt: Date.now() }) + '\n', {
    mode: 0o600,
  });
  chmodSync(statePath, 0o600);
  console.log(`agent-relay sidecar listening on 127.0.0.1:${server.address().port}`);
});

const shutdown = () => {
  rmSync(statePath, { force: true });
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
