/**
 * Runs the daemon as a per-user LaunchAgent: starts at login, restarts if it
 * exits, logs to ~/Library/Logs/agent-relay/daemon.log.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const LABEL = 'dev.agent-relay.daemon';
const plistPath = join(homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`);
const logPath = join(homedir(), 'Library', 'Logs', 'agent-relay', 'daemon.log');

function xml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function buildPlist(): { plist: string; repoRoot: string; cli: string } {
  const cli = resolve(dirname(fileURLToPath(import.meta.url)), 'cli.ts');
  const repoRoot = resolve(dirname(cli), '..', '..', '..');
  // `--import tsx` resolves from WorkingDirectory, i.e. the repo's node_modules.
  const args = [process.execPath, '--import', 'tsx', cli, 'run'];
  // ProcessType Interactive: a Standard agent (and every child it spawns) gets throttled CPU and
  // I/O, which made a 0.5 s `orca agent list` take 15-30 s on a busy Mac. The daemon is idle
  // unless a phone is waiting on it, so it runs unthrottled.
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args.map((a) => `    <string>${xml(a)}</string>`).join('\n')}
  </array>
  <key>WorkingDirectory</key><string>${xml(repoRoot)}</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>ProcessType</key><string>Interactive</string>
  <key>StandardOutPath</key><string>${xml(logPath)}</string>
  <key>StandardErrorPath</key><string>${xml(logPath)}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>${xml(`${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`)}</string>
    <key>NODE_NO_WARNINGS</key><string>1</string>
  </dict>
</dict>
</plist>
`;
  return { plist, repoRoot, cli };
}

const domain = () => `gui/${process.getuid?.() ?? 501}`;

export function install(): { plistPath: string; logPath: string } {
  const { plist } = buildPlist();
  mkdirSync(dirname(plistPath), { recursive: true });
  mkdirSync(dirname(logPath), { recursive: true });
  if (existsSync(plistPath)) uninstall();
  writeFileSync(plistPath, plist);
  // `bootout` returns before the old job is gone; bootstrapping too early fails with
  // "Bootstrap failed: 5: Input/output error". Wait for it, and retry once.
  waitUntilUnloaded();
  try {
    execFileSync('/bin/launchctl', ['bootstrap', domain(), plistPath], { stdio: 'pipe' });
  } catch {
    waitUntilUnloaded(10_000);
    execFileSync('/bin/launchctl', ['bootstrap', domain(), plistPath]);
  }
  return { plistPath, logPath };
}

function isLoaded(): boolean {
  try {
    execFileSync('/bin/launchctl', ['print', `${domain()}/${LABEL}`], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function waitUntilUnloaded(timeoutMs = 5_000): void {
  const deadline = Date.now() + timeoutMs;
  while (isLoaded() && Date.now() < deadline) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
}

export function uninstall(): boolean {
  if (!existsSync(plistPath)) return false;
  try {
    execFileSync('/bin/launchctl', ['bootout', `${domain()}/${LABEL}`], { stdio: 'ignore' });
  } catch {
    // Not loaded.
  }
  rmSync(plistPath);
  return true;
}

export function status(): { installed: boolean; running: boolean; pid?: number; plistPath: string; logPath: string } {
  const installed = existsSync(plistPath);
  let running = false;
  let pid: number | undefined;
  try {
    const out = execFileSync('/bin/launchctl', ['print', `${domain()}/${LABEL}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    running = /state = running/.test(out);
    const match = /\bpid = (\d+)/.exec(out);
    if (match) pid = Number(match[1]);
  } catch {
    // Not loaded.
  }
  return { installed, running, ...(pid ? { pid } : {}), plistPath, logPath };
}
