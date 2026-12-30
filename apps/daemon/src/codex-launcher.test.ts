import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CodexRpc } from './codex-rpc';

const shim = fileURLToPath(new URL('../scripts/codex-shim.mjs', import.meta.url));
const ws = createRequire(import.meta.url).resolve('ws');

describe('Codex desktop launcher', () => {
  let home: string;
  let bin: string;
  let cli: string;
  let env: NodeJS.ProcessEnv;

  beforeEach(() => {
    // Keep the fake server below the platform's Unix socket path length limit.
    home = realpathSync(mkdtempSync("/tmp/relay cli's-"));
    bin = join(home, "Test '$HOME' app");
    writeFileSync(bin, '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o700 });
    symlinkSync(home, join(home, 'alias'));
    cli = execFileSync(process.execPath, [shim, join(home, 'alias'), bin], { encoding: 'utf8' }).trim();
    env = { PATH: process.env.PATH, CODEX_CLI_PATH: cli, AGENT_RELAY_CODEX_BIN: bin, AGENT_RELAY_NODE: process.execPath };
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  it('routes browser helpers to the selected bundle even without Relay environment variables', () => {
    expect(cli.startsWith(join(home, 'agent-relay') + '/')).toBe(true);
    expect(statSync(cli).mode & 0o077).toBe(0);
    for (const args of [['sandbox', 'macos', '--', 'node', 'file with spaces'], ['app-server'], ['--version']]) {
      const result = execFileSync(cli, args, { env: { CODEX_CLI_PATH: cli }, encoding: 'utf8' });
      expect(result).toBe(args.join('\n') + '\n');
    }
  });

  it('leaves startup probes, sandbox commands and explicit transports alone', () => {
    for (const flag of ['--stdio', '--listen', '--listen=stdio://', '--startup-oauth', '--print-startup-config', 'sandbox']) {
      const args = [flag, 'app-server', '--analytics-default-enabled'];
      expect(execFileSync(cli, args, { env, encoding: 'utf8' })).toBe(args.join('\n') + '\n');
    }
  });

  it('refuses to write a launcher through a symlink to a different directory', () => {
    const alias = join(home, 'agent-relay');
    rmSync(alias, { recursive: true });
    symlinkSync(home, alias);
    expect(spawnSync(process.execPath, [shim, home, bin]).status).not.toBe(0);
  });

  it('keeps the desktop as parent of the server and connects both clients to the same process', async () => {
    writeFileSync(bin, `#!/usr/bin/env node
      const server = require('node:http').createServer();
      const wss = new (require(${JSON.stringify(ws)}).WebSocketServer)({ server });
      wss.on('connection', socket => socket.on('message', raw => {
        const { id, method } = JSON.parse(raw);
        if (id != null) socket.send(JSON.stringify({ id, result: { method, pid: process.pid, parent: process.ppid, override: process.env.CODEX_CLI_PATH } }));
      }));
      server.listen(process.argv.at(-1).slice('unix://'.length));
    `);
    const app = spawn(cli, ['app-server', '--analytics-default-enabled'], { env });
    const closed = once(app, 'close');
    const lines = createInterface({ input: app.stdout });
    const rpc = new CodexRpc(home);
    try {
      const reply = once(lines, 'line', { signal: AbortSignal.timeout(4000) });
      app.stdin.write('{"id":1,"method":"initialize"}\n');
      const expected = { pid: app.pid, parent: process.pid };
      expect(JSON.parse((await reply)[0]).result).toEqual({ ...expected, method: 'initialize' });
      expect(await rpc.call('thread/list', {}, 3000)).toEqual({ ...expected, method: 'thread/list' });
      rpc.close();
      app.stdin.end();
      await closed;
      expect(existsSync(rpc.path)).toBe(false);
    } finally {
      rpc.close();
      lines.close();
      app.kill();
    }
  }, 10_000);
});
