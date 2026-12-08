// Agent Relay bridge for Claude Code's PermissionRequest hook.
//
// Installed to ~/.agent-relay/bin/claude-hook.mjs and referenced from
// ~/.claude/settings.json. Only acts inside Orca sessions (ORCA_AGENT_SESSION_ID)
// while the Agent Relay daemon runs. In every other case, or on any error, it
// exits 0 with no output, which leaves the decision to the desktop.
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';

const orcaSessionId = process.env.ORCA_AGENT_SESSION_ID;
const quit = () => process.exit(0);

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => (raw += chunk));
process.stdin.on('end', () => {
  if (!orcaSessionId) return quit();
  let config;
  let input;
  try {
    config = JSON.parse(readFileSync(join(homedir(), '.agent-relay', 'hooks.json'), 'utf8'));
    input = JSON.parse(raw);
  } catch {
    return quit();
  }
  const body = JSON.stringify({ orcaSessionId, input });
  const req = request(
    {
      host: '127.0.0.1',
      port: config.port,
      path: '/v1/claude/permission',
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
        if (res.statusCode === 200) {
          try {
            const { output } = JSON.parse(out);
            if (output) process.stdout.write(JSON.stringify(output));
          } catch {
            // no decision
          }
        }
        quit();
      });
    },
  );
  req.on('error', quit);
  req.end(body);
});
