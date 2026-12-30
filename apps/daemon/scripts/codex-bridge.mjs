// Codex Desktop speaks newline-delimited JSON over stdio. Give its own
// app-server a private Unix socket so Relay can be a second client. The
// desktop's messages pass through unchanged, including requests and approvals.
import { existsSync, readlinkSync, realpathSync, renameSync, symlinkSync, unlinkSync } from 'node:fs';
import { createConnection } from 'node:net';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';

// The launcher execs the real CLI in place. Never signal a reparented process.
const parent = Number(process.argv[2]);
const path = process.argv[3];
const published = join(dirname(path), 'desktop.sock');
const attached = () => parent > 1 && process.ppid === parent;
function stop(error) {
  if (error instanceof Error) console.error(error.message);
  try {
    if (readlinkSync(published) === path) unlinkSync(published);
  } catch {
    // The app exited before the socket was published.
  }
  if (attached()) {
    try {
      process.kill(parent, 'SIGTERM');
    } catch (err) {
      if (err.code !== 'ESRCH') throw err;
    }
  }
  process.exit(error instanceof Error ? 1 : 0);
}
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
process.stdin.on('end', stop);
process.stdout.on('error', stop);

async function connect() {
  for (let tries = 0; tries < 100; tries++) {
    if (!attached()) stop();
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
    if (line) await new Promise((resolve, reject) => socket.send(line, (err) => err ? reject(err) : resolve()));
  }
  stop();
} catch (err) {
  stop(err);
}
