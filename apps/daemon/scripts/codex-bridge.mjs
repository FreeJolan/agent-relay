// Codex Desktop speaks newline-delimited JSON over stdio. Give its own
// app-server a private Unix socket so Relay can be a second client. The
// desktop's messages pass through unchanged, including requests and approvals.
import { spawn } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readlinkSync, realpathSync, renameSync, symlinkSync, unlinkSync } from 'node:fs';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';

const { AGENT_RELAY_CODEX_BIN: bin, AGENT_RELAY_NODE, CODEX_CLI_PATH, ...env } = process.env;
const dir = join(env.CODEX_HOME, 'agent-relay');
mkdirSync(dir, { recursive: true, mode: 0o700 });
const st = lstatSync(dir);
if (!st.isDirectory() || st.uid !== process.getuid() || (st.mode & 0o077)) throw new Error('Codex socket directory must be private');
// A restarting desktop must never connect to a previous app-server still shutting down.
const path = join(dir, `desktop-${process.pid}.sock`);
const published = join(dir, 'desktop.sock');
const child = spawn(bin, [...process.argv.slice(2), '--listen', 'unix://' + path], { env, stdio: ['ignore', 'ignore', 'inherit'] });
let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  child.kill('SIGTERM');
  setTimeout(() => child.kill('SIGKILL'), 3000).unref();
}
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
process.stdin.on('end', stop);
process.stdout.on('error', stop);
child.on('exit', (code) => {
  try {
    if (readlinkSync(published) === path) unlinkSync(published);
  } catch {
    // The app exited before the socket was published.
  }
  process.exit(stopping ? 0 : (code ?? 1));
});

async function connect() {
  for (let tries = 0; tries < 100 && !stopping; tries++) {
    if (!existsSync(path)) {
      await delay(50);
      continue;
    }
    const socket = new WebSocket('ws+unix:///desktop.sock:/rpc', {
      createConnection: () => createConnection(realpathSync(path)),
      perMessageDeflate: false, handshakeTimeout: 2000,
    });
    const opened = await new Promise((resolve) => {
      socket.once('error', () => resolve(false));
      socket.once('open', () => resolve(true));
    });
    if (opened) return socket;
    await delay(50);
  }
  throw new Error('Codex app-server did not open its socket');
}

try {
  const socket = await connect();
  symlinkSync(path, path + '.ready');
  renameSync(path + '.ready', published);
  socket.on('close', stop);
  socket.on('error', stop);
  socket.on('message', (data) => {
    if (!process.stdout.write(data + '\n')) socket.pause();
  });
  process.stdout.on('drain', () => socket.resume());
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    if (stopping) break;
    if (line) await new Promise((resolve, reject) => socket.send(line, (err) => err ? reject(err) : resolve()));
  }
} finally {
  stop();
}
