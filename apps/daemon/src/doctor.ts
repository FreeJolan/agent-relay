/**
 * Self-check: does everything the phone relies on still work on this Mac?
 *
 * `agent-relay doctor` runs all of it. The daemon runs the agent checks (Orca, Antigravity,
 * Codex) at start and every few minutes while a phone is online and sends the result to the
 * phone, so an Orca / Antigravity / Codex update that breaks something shows up there as a
 * reason instead of sessions quietly going missing or messages quietly failing.
 *
 * Read-only: nothing here sends a message, starts a task or changes a file. (The terminal
 * version publishes one empty message on the daemon's own channel to see that it listens.)
 */
import { execFile } from 'node:child_process';
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { DEFAULT_RELAY_URL, macChannel, type HealthCheck, type HealthGroup, type HealthReport, type Session } from '@agent-relay/protocol';
import { durationText, m, render, type Locale, type Text } from './i18n';
import { Upstash } from '@agent-relay/transport';
import { AntigravityAdapter } from './adapters/antigravity';
import { claudeLink, readTranscriptPage } from './adapters/claude-transcript';
import { CodexAdapter } from './adapters/codex';
import { defaultOrcaCli, localOrcaEnv, OrcaAdapter } from './adapters/orca';
import { antigravityHub, hubRpc } from './antigravity-hub';
import { homeDir, loadConfig, type DaemonConfig } from './config';
import { DeviceStore } from './devices';
import * as integrations from './integrations';
import * as launchd from './launchd';
import { DAEMON_VERSION, MIN_ORCA_VERSION, versionAtLeast } from './version';

const execFileAsync = promisify(execFile);

const FIX_HOOKS = m('fix.hooks');
const FIX_RESTART = m('fix.restart');
/** An `orca agent list` slower than this makes the phone's list lag noticeably. */
const SLOW_ORCA_MS = 8_000;
const ANTIGRAVITY_APP = '/Applications/Antigravity.app';

export interface DoctorOptions {
  /** `cli`: everything. `daemon`: skips what only a terminal can check (LaunchAgent, network). */
  mode: 'cli' | 'daemon';
  /** Only these groups (tests). */
  groups?: HealthGroup[];
  /** Daemon mode: whether the local endpoint for the hook bridges is listening (undefined: starting). */
  hooksListening?: boolean;
  /** Daemon mode: when the daemon started. */
  startedAt?: number;
  /** Test seams. */
  orcaCli?: string;
  antigravityRoot?: string;
  antigravityApp?: string;
  codexRoot?: string;
}

type Level = HealthCheck['level'];

/** A check before rendering: label, detail and fix are rendered in the reader's language. */
export interface HealthCheckSpec {
  id: string;
  group: HealthGroup;
  label: Text;
  level: Level;
  detail?: Text;
  fix?: Text;
}

export interface HealthReportSpec {
  checkedAt: number;
  checks: HealthCheckSpec[];
}

const make =
  (group: HealthGroup) =>
  (id: string, label: Text, level: Level, detail?: Text, fix?: Text): HealthCheckSpec => ({
    id: `${group}.${id}`,
    group,
    label,
    level,
    ...(detail ? { detail } : {}),
    ...(fix ? { fix } : {}),
  });

/** The report in one language (what the phone and the CLI show). */
export function renderReport(locale: Locale, report: HealthReportSpec): HealthReport {
  return {
    checkedAt: report.checkedAt,
    checks: report.checks.map((c) => ({
      id: c.id,
      group: c.group,
      label: render(locale, c.label),
      level: c.level,
      ...(c.detail ? { detail: render(locale, c.detail) } : {}),
      ...(c.fix ? { fix: render(locale, c.fix) } : {}),
    })),
  };
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err)).replace(/\s+/g, ' ').trim().slice(0, 300);

async function execText(file: string, args: string[], timeoutMs: number, env?: NodeJS.ProcessEnv): Promise<string> {
  const { stdout } = await execFileAsync(file, args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, ...(env ? { env } : {}) });
  return stdout;
}

function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`${what}: no answer within ${ms / 1000} s`)), ms).unref()),
  ]);
}


/** An unexpected exception inside a group becomes one failed check instead of breaking the report. */
async function guarded(group: HealthGroup, run: () => Promise<HealthCheckSpec[]>): Promise<HealthCheckSpec[]> {
  try {
    return await run();
  } catch (err) {
    return [make(group)('internal', m('check.internal'), 'fail', message(err))];
  }
}

export async function runDoctor(options: DoctorOptions): Promise<HealthReportSpec> {
  const want = (group: HealthGroup) => !options.groups || options.groups.includes(group);
  const cli = options.mode === 'cli';
  const groups = await Promise.all([
    want('mac') ? guarded('mac', () => (cli ? macChecksCli() : macChecksDaemon(options))) : [],
    want('network') && cli ? guarded('network', networkChecks) : [],
    want('orca') ? guarded('orca', () => orcaChecks(options)) : [],
    want('antigravity') ? guarded('antigravity', () => antigravityChecks(options)) : [],
    want('codex') ? guarded('codex', () => codexChecks(options)) : [],
  ]);
  return { checkedAt: Date.now(), checks: groups.flat() };
}

/** Problems only (what the phone shows above the session list). */
export function problems<T extends { level: Level }>(report: { checks: T[] } | undefined): T[] {
  return report?.checks.filter((c) => c.level === 'warn' || c.level === 'fail') ?? [];
}

// ---------------------------------------------------------------------------
// This Mac
// ---------------------------------------------------------------------------

function pairedDevices(): HealthCheckSpec {
  const check = make('mac');
  const devices = new DeviceStore().all();
  return devices.length
    ? check('devices', m('check.devices'), 'ok', devices.map((d) => d.name).join(', '))
    : check('devices', m('check.devices'), 'warn', m('detail.devicesNone'), m('fix.pair'));
}

async function macChecksDaemon(options: DoctorOptions): Promise<HealthCheckSpec[]> {
  const check = make('mac');
  const detail = options.startedAt ? m('detail.daemonUptime', { version: DAEMON_VERSION, uptime: durationText(Date.now() - options.startedAt) }) : DAEMON_VERSION;
  const out = [check('daemon', m('check.daemon'), 'ok', detail)];
  if (options.hooksListening === false) {
    out.push(check('hooks_server', m('check.hooksServer'), 'fail', m('detail.hooksServerDown'), FIX_RESTART));
  }
  out.push(pairedDevices());
  return out;
}

/** Version from the last `daemon_start` line of the daemon log. */
function runningDaemonVersion(logPath: string): string | undefined {
  if (!existsSync(logPath)) return undefined;
  const size = statSync(logPath).size;
  const length = Math.min(size, 512 * 1024);
  const fd = openSync(logPath, 'r');
  let text: string;
  try {
    const buffer = Buffer.alloc(length);
    readSync(fd, buffer, 0, length, size - length);
    text = buffer.toString('utf8');
  } finally {
    closeSync(fd);
  }
  const lines = text.split('\n').filter((l) => l.includes('"event":"daemon_start"'));
  try {
    return (JSON.parse(lines[lines.length - 1] ?? '') as { version?: string }).version;
  } catch {
    return undefined;
  }
}

function tcpOpen(port: number, timeoutMs = 2_000): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port });
    const done = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

async function macChecksCli(): Promise<HealthCheckSpec[]> {
  const check = make('mac');
  const out: HealthCheckSpec[] = [];
  try {
    const config = loadConfig();
    out.push(check('config', m('check.config'), 'ok', config.machineName));
  } catch (err) {
    out.push(check('config', m('check.config'), 'fail', message(err), m('fix.init')));
  }

  const agent = launchd.status();
  if (!agent.installed) {
    out.push(check('daemon', m('check.daemon'), 'fail', m('detail.daemonNotInstalled'), m('fix.install')));
  } else if (!agent.running) {
    out.push(check('daemon', m('check.daemon'), 'fail', m('detail.daemonNotRunning'), FIX_RESTART));
  } else {
    const plist = readFileSync(agent.plistPath, 'utf8');
    const { cli } = launchd.buildPlist();
    const issues: Text[] = [];
    if (!plist.includes(cli)) {
      const other = /<string>([^<]*\/cli\.ts)<\/string>/.exec(plist)?.[1];
      issues.push(m('detail.daemonOtherCheckout', { path: other ?? '?' }));
    }
    if (!plist.includes('<string>Interactive</string>')) issues.push(m('detail.daemonNotInteractive'));
    const running = runningDaemonVersion(agent.logPath);
    if (running && running !== DAEMON_VERSION) issues.push(m('detail.daemonOutdated', { running, current: DAEMON_VERSION }));
    out.push(
      issues.length
        ? check('daemon', m('check.daemon'), 'warn', issues, FIX_RESTART)
        : check('daemon', m('check.daemon'), 'ok', m('detail.daemonRunning', { version: DAEMON_VERSION, pid: agent.pid ?? '?' })),
    );
  }

  // The local endpoint the Claude / Antigravity hook bridges post questions to.
  const hooksFile = join(homeDir, 'hooks.json');
  if (agent.running) {
    let port: number | undefined;
    try {
      port = (JSON.parse(readFileSync(hooksFile, 'utf8')) as { port?: number }).port;
    } catch {
      port = undefined;
    }
    out.push(
      port && (await tcpOpen(port))
        ? check('hooks_server', m('check.hooksServer'), 'ok', m('detail.hooksServerPort', { port }))
        : check('hooks_server', m('check.hooksServer'), 'fail', m('detail.hooksServerUnreachable'), FIX_RESTART),
    );
  }
  out.push(pairedDevices());
  return out;
}

// ---------------------------------------------------------------------------
// Network (terminal only: if the phone can read this report, the path works)
// ---------------------------------------------------------------------------

async function networkChecks(): Promise<HealthCheckSpec[]> {
  const check = make('network');
  const out: HealthCheckSpec[] = [];
  let config: DaemonConfig | undefined;
  try {
    config = loadConfig();
  } catch {
    config = undefined;
  }
  if (config) {
    const redis = new Upstash(config.upstash);
    const started = Date.now();
    try {
      await withTimeout(redis.command('PING'), 10_000, 'Upstash');
      out.push(check('upstash', m('check.upstash'), 'ok', m('detail.ms', { ms: Date.now() - started })));
      // An empty message on the daemon's channel: it ignores it, and PUBLISH says whether anyone listens.
      const receivers = await withTimeout(redis.publish(macChannel(config.machineId), JSON.stringify({ k: 'doctor' })), 10_000, 'Upstash');
      out.push(
        receivers > 0
          ? check('mac_channel', m('check.macChannel'), 'ok', m('detail.macChannelOk'))
          : check('mac_channel', m('check.macChannel'), 'fail', m('detail.macChannelDown'), FIX_RESTART),
      );
    } catch (err) {
      out.push(check('upstash', m('check.upstash'), 'fail', message(err), m('fix.network')));
    }
  }
  const relayUrl = config?.relayUrl ?? DEFAULT_RELAY_URL;
  const health = relayUrl.replace(/^ws(s?):/, 'http$1:').replace(/\/api\/ws$/, '/api/health');
  const started = Date.now();
  try {
    const res = await fetch(health, { signal: AbortSignal.timeout(10_000) });
    const body = (await res.json()) as { ok?: boolean; region?: string };
    out.push(
      res.ok && body.ok
        ? check('relay', m('check.relay'), 'ok', m('detail.relayOk', { region: body.region ?? '?', ms: Date.now() - started }))
        : check('relay', m('check.relay'), 'fail', m('detail.httpStatus', { status: res.status })),
    );
  } catch (err) {
    out.push(check('relay', m('check.relay'), 'fail', message(err), m('fix.relayNetwork', { url: new URL(health).origin })));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Orca
// ---------------------------------------------------------------------------

function claudeHookCheck(): HealthCheckSpec {
  const check = make('orca');
  const label = m('check.answerQuestions');
  let status: integrations.IntegrationStatus;
  try {
    status = integrations.status();
  } catch (err) {
    return check('hook', label, 'warn', m('detail.claudeSettingsUnreadable', { error: message(err) }));
  }
  if (!status.claudeHook || !status.bridges) {
    return check('hook', label, 'warn', m('detail.claudeHookMissing'), FIX_HOOKS);
  }
  const node = integrations.nodePaths().claudeHook;
  if (node && !existsSync(node)) {
    return check('hook', label, 'warn', m('detail.hookNodeMissing', { path: node }), FIX_HOOKS);
  }
  return check('hook', label, 'ok', m('detail.claudeHookOk'));
}

async function orcaChecks(options: DoctorOptions): Promise<HealthCheckSpec[]> {
  const check = make('orca');
  const orca = new OrcaAdapter(options.orcaCli);
  if (!orca.configured()) return [check('app', m('check.orca'), 'skip', m('detail.orcaUnused'))];
  const cli = options.orcaCli ?? defaultOrcaCli();
  const env = localOrcaEnv();
  let version: string;
  try {
    version = (await execText(cli, ['--version'], 15_000, env)).trim().split('\n')[0]!.trim();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [check('app', m('check.orca'), 'skip', m('detail.orcaNotInstalled'))];
    return [check('app', m('check.orca'), 'fail', m('detail.orcaCliFailed', { error: message(err) })), claudeHookCheck()];
  }
  const label = m('check.orcaVersion', { version });
  if (!versionAtLeast(version, MIN_ORCA_VERSION)) {
    return [check('app', label, 'fail', m('detail.orcaTooOld', { min: MIN_ORCA_VERSION }), m('fix.updateOrca')), claudeHookCheck()];
  }

  let running = false;
  let notRunning: Text = m('detail.orcaNotRunning');
  try {
    const status = await orca.run<{ app?: { running?: boolean }; runtime?: { reachable?: boolean } }>(['status']);
    running = status.app?.running === true && status.runtime?.reachable !== false;
  } catch (err) {
    notRunning = m('detail.orcaUnreachable', { error: message(err) });
  }
  if (!running) return [check('app', label, 'warn', notRunning, m('fix.openOrca')), claudeHookCheck()];
  const out = [check('app', label, 'ok', m('detail.running'))];

  let sessions: Session[] = [];
  const started = Date.now();
  try {
    sessions = await orca.listSessions();
    const ms = Date.now() - started;
    const chats = sessions.filter((s) => s.canSend);
    const busy = chats.filter((s) => s.status === 'running').length;
    const terminals = sessions.length - chats.length;
    const detail = m('detail.orcaList', { chats: chats.length, running: busy, terminals, seconds: (ms / 1000).toFixed(1) });
    out.push(
      ms > SLOW_ORCA_MS
        ? check('list', m('check.sessionList'), 'warn', m('detail.orcaSlow', { detail }), m('fix.orcaSlow'))
        : check('list', m('check.sessionList'), 'ok', detail),
    );
  } catch (err) {
    out.push(check('list', m('check.sessionList'), 'fail', m('detail.orcaListFailed', { error: message(err) }), m('fix.restartOrca')));
  }

  // Sending is not exercised (that would post a message); check the command still takes what we pass.
  try {
    const help = await execText(cli, ['agent', 'send', '--help'], 15_000, env);
    out.push(
      /--id\b/.test(help) && /--text\b/.test(help) && /--now\b/.test(help)
        ? check('send', m('check.send'), 'ok', m('detail.sendOk'))
        : check('send', m('check.send'), 'fail', m('detail.sendChanged'), m('fix.updateRelay')),
    );
  } catch (err) {
    out.push(check('send', m('check.send'), 'fail', m('detail.sendUnavailable', { error: message(err) }), m('fix.updateRelay')));
  }

  out.push(await claudeHistoryCheck(sessions));
  out.push(claudeHookCheck());
  return out;
}

/** Full history comes from Claude's own transcript, found through Orca's session database. */
async function claudeHistoryCheck(sessions: Session[]): Promise<HealthCheckSpec> {
  const check = make('orca');
  const label = m('check.chatHistory');
  const claude = sessions
    .filter((s) => s.canSend && /claude/i.test(s.agent))
    .sort((a, b) => b.lastActivityAt - a.lastActivityAt)
    .slice(0, 5);
  if (claude.length === 0) return check('history', label, 'skip', m('detail.noClaudeChats'));
  for (const session of claude) {
    const nativeId = session.id.slice('orca:'.length);
    const link = claudeLink(nativeId);
    if (!link) continue;
    const page = await readTranscriptPage(session.id, link.transcriptPath, 30);
    const title = session.title.slice(0, 24);
    if (page.events.length > 0) return check('history', label, 'ok', m('detail.historyOk', { title }));
    if (statSync(link.transcriptPath).size > 4_096) {
      return check('history', label, 'fail', m('detail.historyUnparsable', { title }), m('fix.updateRelay'));
    }
  }
  return check('history', label, 'warn', m('detail.historyUnlinked'), m('fix.updateRelay'));
}

// ---------------------------------------------------------------------------
// Antigravity
// ---------------------------------------------------------------------------

async function antigravityChecks(options: DoctorOptions): Promise<HealthCheckSpec[]> {
  const check = make('antigravity');
  const app = options.antigravityApp ?? ANTIGRAVITY_APP;
  const adapter = new AntigravityAdapter(options.antigravityRoot);
  const hasData = await adapter.available();
  if (!existsSync(app) && !hasData) return [check('app', m('check.antigravity'), 'skip', m('detail.agNotInstalled'))];
  if (!adapter.configured()) return [check('app', m('check.antigravity'), 'skip', m('detail.agUnused'))];

  let version = '';
  try {
    version = (await execText('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', join(app, 'Contents', 'Info.plist')], 5_000)).trim();
  } catch {
    version = '';
  }
  const label = version ? m('check.antigravityVersion', { version }) : m('check.antigravity');
  // The test seam points at a fake app: never probe the real running one then.
  const hub = options.antigravityRoot ? undefined : antigravityHub();
  let running = false;
  if (hub) {
    try {
      await hubRpc(hub, 'Heartbeat', {}, 5_000);
      running = true;
    } catch {
      running = false;
    }
  }
  const out = [
    running
      ? check('app', label, 'ok', m('detail.running'))
      : check('app', label, 'warn', m('detail.agNotRunning'), m('fix.openAntigravity')),
  ];

  let sessions: Session[] = [];
  if (!hasData) {
    out.push(check('list', m('check.conversations'), 'warn', m('detail.agDbMissing')));
  } else {
    try {
      sessions = await adapter.listSessions();
      const busy = sessions.filter((s) => s.status === 'running').length;
      out.push(check('list', m('check.conversations'), 'ok', m('detail.agList', { count: sessions.length, running: busy })));
    } catch (err) {
      out.push(check('list', m('check.conversations'), 'fail', m('detail.agListFailed', { error: message(err) }), m('fix.updateRelay')));
    }
  }
  if (sessions.length) out.push(await antigravityHistoryCheck(adapter, sessions));

  let status: integrations.IntegrationStatus | undefined;
  try {
    status = integrations.status();
  } catch (err) {
    out.push(check('hook', m('check.answerQuestions'), 'warn', m('detail.agConfigUnreadable', { error: message(err) })));
  }
  if (status) {
    const nodes = integrations.nodePaths();
    if (!status.antigravityHook) {
      out.push(check('hook', m('check.answerQuestions'), 'warn', m('detail.agHookMissing'), FIX_HOOKS));
    } else if (nodes.antigravityHook && !existsSync(nodes.antigravityHook)) {
      out.push(check('hook', m('check.answerQuestions'), 'warn', m('detail.agHookNodeMissing', { path: nodes.antigravityHook }), FIX_HOOKS));
    } else {
      let always = false;
      try {
        always = loadConfig().antigravityHold === 'always';
      } catch {
        // no config yet: the default applies
      }
      out.push(check('hook', m('check.answerQuestions'), 'ok', m(always ? 'detail.agHookAlways' : 'detail.agHookOk')));
    }
    out.push(await sidecarCheck(status, nodes.sidecar, running));
  }
  return out;
}

async function antigravityHistoryCheck(adapter: AntigravityAdapter, sessions: Session[]): Promise<HealthCheckSpec> {
  const check = make('antigravity');
  const label = m('check.conversationHistory');
  for (const session of sessions.slice(0, 5)) {
    let events;
    try {
      ({ events } = await adapter.readSession(session.id.slice('antigravity:'.length), { limit: 30 }));
    } catch {
      continue; // no transcript yet (a brand-new or empty conversation)
    }
    if (events.length === 0) continue;
    // Unknown step types fall back to system rows; only those means the format moved under us.
    const title = session.title.slice(0, 24);
    if (events.every((e) => e.kind === 'system_msg')) {
      return check('history', label, 'warn', m('detail.agHistoryUnknown', { title }), m('fix.updateRelay'));
    }
    return check('history', label, 'ok', m('detail.readableExample', { title }));
  }
  return check('history', label, 'warn', m('detail.agHistoryNone'), m('fix.updateRelay'));
}

async function sidecarCheck(status: integrations.IntegrationStatus, node: string | undefined, appRunning: boolean): Promise<HealthCheckSpec> {
  const check = make('antigravity');
  const label = m('check.sendAsYou');
  if (!status.antigravitySidecar) return check('sidecar', label, 'warn', m('detail.sidecarMissing'), FIX_HOOKS);
  if (node && !existsSync(node)) return check('sidecar', label, 'warn', m('detail.sidecarNodeMissing', { path: node }), FIX_HOOKS);
  if (!appRunning) return check('sidecar', label, 'skip', m('detail.agClosed'));
  const state = integrations.sidecarState();
  if (state) {
    try {
      const res = await fetch(`http://127.0.0.1:${state.port}/v1/health`, {
        headers: { authorization: `Bearer ${state.token}` },
        signal: AbortSignal.timeout(3_000),
      });
      if (res.ok) return check('sidecar', label, 'ok', m('detail.sidecarOk'));
    } catch {
      // fall through
    }
  }
  return check('sidecar', label, 'warn', m('detail.sidecarDown'), m('fix.restartAntigravity'));
}

// ---------------------------------------------------------------------------
// Codex
// ---------------------------------------------------------------------------

async function codexChecks(options: DoctorOptions): Promise<HealthCheckSpec[]> {
  const check = make('codex');
  const adapter = new CodexAdapter(options.codexRoot);
  if (!(await adapter.available())) return [check('data', m('check.codex'), 'skip', m('detail.codexNone'))];
  let sessions: Session[];
  try {
    sessions = await adapter.listSessions();
  } catch (err) {
    return [check('data', m('check.codexThreads'), 'fail', m('detail.codexFailed', { error: message(err) }), m('fix.updateRelay'))];
  }
  if (sessions.length === 0 && !adapter.connected) {
    return [check('data', m('check.codexThreads'), 'warn', m('detail.codexLost'), m('fix.updateRelay'))];
  }
  const busy = sessions.filter((s) => s.status === 'running').length;
  const out = [check('data', m('check.codexThreads'), 'ok', m(adapter.connected ? 'detail.codexOk' : 'detail.codexReadOnly', { count: sessions.length, running: busy }))];
  const newest = sessions[0];
  if (!newest) return out;
  try {
    const { events } = await adapter.readSession(newest.id.slice('codex:'.length), { limit: 30 });
    out.push(
      events.length
        ? check('history', m('check.threadHistory'), 'ok', m('detail.readableExample', { title: newest.title.slice(0, 24) }))
        : check('history', m('check.threadHistory'), 'warn', m('detail.codexUnparsable', { title: newest.title.slice(0, 24) }), m('fix.updateRelay')),
    );
  } catch (err) {
    out.push(check('history', m('check.threadHistory'), 'warn', message(err)));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Terminal output
// ---------------------------------------------------------------------------

const MARK: Record<Level, string> = { ok: '✓', warn: '!', fail: '✗', skip: '-' };
const GROUPS: HealthGroup[] = ['mac', 'network', 'orca', 'antigravity', 'codex'];

export function formatReport(report: HealthReportSpec, locale: Locale): string {
  const lines: string[] = [];
  for (const group of GROUPS) {
    const checks = report.checks.filter((c) => c.group === group);
    if (!checks.length) continue;
    lines.push(render(locale, m(`group.${group}`)));
    for (const c of checks) {
      lines.push(`  ${MARK[c.level]} ${render(locale, c.label)}${c.detail ? `: ${render(locale, c.detail)}` : ''}`);
      if (c.fix && c.level !== 'ok') lines.push(`      → ${render(locale, c.fix)}`);
    }
  }
  const bad = problems(report);
  const fails = bad.filter((c) => c.level === 'fail').length;
  lines.push('');
  lines.push(render(locale, bad.length ? m('report.problems', { count: bad.length, severe: fails }) : m('report.ok')));
  return lines.join('\n');
}
