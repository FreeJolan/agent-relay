// Agent Relay bridge for Antigravity's PreToolUse hook (matcher: ask_question).
//
// Installed to ~/.agent-relay/bin/antigravity-hook.mjs and referenced from
// ~/.gemini/config/hooks.json. Asks the Agent Relay daemon whether the phone
// should answer; on any error it prints {"decision":"allow"}, which hands the
// call back to Antigravity's normal flow (the question shows on the desktop).
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';

let done = false;
const finish = (output) => {
  if (done) return;
  done = true;
  process.stdout.write(JSON.stringify(output ?? { decision: 'allow' }));
  process.exit(0);
};

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => (raw += chunk));
process.stdin.on('end', () => {
  let config;
  let input;
  try {
    input = JSON.parse(raw);
    if (input.hookEventName !== 'PreToolUse' || input.toolCall?.name !== 'ask_question') return finish();
    config = JSON.parse(readFileSync(join(homedir(), '.agent-relay', 'hooks.json'), 'utf8'));
  } catch {
    return finish();
  }
  const body = JSON.stringify({ conversationId: input.conversationId, input });
  const req = request(
    {
      host: '127.0.0.1',
      port: config.port,
      path: '/v1/antigravity/pre-tool-use',
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(body),
        authorization: `Bearer ${config.token}`,
      },
    },
    (res) => {
      let out = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => (out += chunk));
      res.on('end', () => {
        try {
          finish(res.statusCode === 200 ? JSON.parse(out).output : undefined);
        } catch {
          finish();
        }
      });
    },
  );
  req.on('error', () => finish());
  req.end(body);
});
