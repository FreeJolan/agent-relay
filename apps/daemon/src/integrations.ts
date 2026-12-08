/**
 * Installs the pieces that let the phone answer questions and send messages:
 *
 * - Claude Code: a PermissionRequest hook in ~/.claude/settings.json that runs
 *   ~/.agent-relay/bin/claude-hook.mjs (acts only in Orca sessions).
 * - Antigravity: a PreToolUse hook for ask_question in ~/.gemini/config/hooks.json,
 *   and the `agent-relay` sidecar (send-message --as-user) enabled in config.json.
 *
 * Only our own entries are added or removed. Every file is backed up to
 * ~/.agent-relay/backups/ before it is changed and written atomically.
 */
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homeDir } from './config';

const bridgeSrc = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'bridge');
const binDir = join(homeDir, 'bin');
const backupDir = join(homeDir, 'backups');
const claudeSettings = join(homedir(), '.claude', 'settings.json');
const geminiConfig = join(homedir(), '.gemini', 'config');
const agHooks = join(geminiConfig, 'hooks.json');
const agConfig = join(geminiConfig, 'config.json');
const sidecarDir = join(geminiConfig, 'sidecars', 'agent-relay');

const CLAUDE_HOOK = join(binDir, 'claude-hook.mjs');
const AG_HOOK = join(binDir, 'antigravity-hook.mjs');
const MARK_CLAUDE = '.agent-relay/bin/claude-hook.mjs';
const AG_GROUP = 'agent-relay';
const SIDECAR_ID = 'agent-relay';

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

type Json = Record<string, unknown>;

function readJson(path: string): Json | undefined {
  if (!existsSync(path)) return undefined;
  return JSON.parse(readFileSync(path, 'utf8')) as Json;
}

/** Keeps the file's indentation; atomic replace; backup first. */
function writeJson(path: string, value: Json, original: string | undefined): void {
  if (original !== undefined) {
    mkdirSync(backupDir, { recursive: true, mode: 0o700 });
    // ~/.claude/settings.json -> claude_settings.json (no leading dot, so it is not hidden)
    const name = path.replace(homedir(), '').replace(/[/.]+/g, '_').replace(/^_+/, '').replace(/_json$/, '.json');
    writeFileSync(join(backupDir, `${name}.${new Date().toISOString().replace(/[:.]/g, '-')}`), original, { mode: 0o600 });
  }
  const indent = original ? (/\n([ \t]+)"/.exec(original)?.[1] ?? '  ') : '  ';
  const tmp = `${path}.agent-relay-tmp`;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(tmp, JSON.stringify(value, null, indent) + '\n', { mode: 0o600 });
  renameSync(tmp, path);
}

function edit(path: string, change: (json: Json) => boolean): boolean {
  const original = existsSync(path) ? readFileSync(path, 'utf8') : undefined;
  const json = original ? (JSON.parse(original) as Json) : {};
  if (!change(json)) return false;
  writeJson(path, json, original);
  return true;
}

// ---------------------------------------------------------------------------
// Claude Code
// ---------------------------------------------------------------------------

interface ClaudeHookEntry {
  matcher?: string;
  hooks?: { type?: string; command?: string; timeout?: number }[];
}

const isOurs = (entry: ClaudeHookEntry) => (entry.hooks ?? []).some((h) => h.command?.includes(MARK_CLAUDE));

function claudeEntry(node: string): ClaudeHookEntry {
  return {
    matcher: '*',
    hooks: [
      {
        type: 'command',
        // Missing node/script must never break Claude: exit 0 = no decision.
        command: `[ -x ${q(node)} ] && [ -f ${q(CLAUDE_HOOK)} ] || exit 0; exec ${q(node)} ${q(CLAUDE_HOOK)}`,
        // Runs next to the desktop prompt (whichever answers first wins), so it can wait.
        timeout: 86400,
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// Install / uninstall / status
// ---------------------------------------------------------------------------

export interface IntegrationStatus {
  bridges: boolean;
  claudeHook: boolean;
  antigravityHook: boolean;
  antigravitySidecar: boolean;
  sidecarRunning: boolean;
}

export function status(): IntegrationStatus {
  const claude = readJson(claudeSettings);
  const permission = ((claude?.hooks as Json | undefined)?.PermissionRequest ?? []) as ClaudeHookEntry[];
  const agHooksJson = readJson(agHooks);
  const sidecars = (readJson(agConfig)?.sidecars ?? {}) as Record<string, { enabled?: boolean }>;
  return {
    bridges: existsSync(CLAUDE_HOOK) && existsSync(AG_HOOK),
    claudeHook: permission.some(isOurs),
    antigravityHook: Boolean(agHooksJson?.[AG_GROUP]),
    antigravitySidecar: Boolean(sidecars[SIDECAR_ID]?.enabled) && existsSync(join(sidecarDir, 'sidecar.json')),
    sidecarRunning: existsSync(join(homeDir, 'antigravity-bridge.json')),
  };
}

const NODE_IN_COMMAND = /\[ -x '((?:[^']|'\\'')*)' \]/;

/**
 * The node binary each installed piece runs. The hook commands exit quietly when it is gone
 * (so a broken install never blocks Claude or Antigravity), which also makes them silently do nothing.
 */
export function nodePaths(): { claudeHook?: string; antigravityHook?: string; sidecar?: string } {
  const fromCommand = (command: unknown) => {
    const match = typeof command === 'string' ? NODE_IN_COMMAND.exec(command) : null;
    return match ? match[1]!.replace(/'\\''/g, "'") : undefined;
  };
  const out: { claudeHook?: string; antigravityHook?: string; sidecar?: string } = {};
  try {
    const permission = (((readJson(claudeSettings)?.hooks as Json | undefined)?.PermissionRequest ?? []) as ClaudeHookEntry[]).find(isOurs);
    const node = fromCommand(permission?.hooks?.find((h) => h.command?.includes(MARK_CLAUDE))?.command);
    if (node) out.claudeHook = node;
  } catch {
    // unreadable settings: status() reports it
  }
  try {
    const group = readJson(agHooks)?.[AG_GROUP] as { PreToolUse?: { hooks?: { command?: string }[] }[] } | undefined;
    const node = fromCommand(group?.PreToolUse?.[0]?.hooks?.[0]?.command);
    if (node) out.antigravityHook = node;
  } catch {
    // ditto
  }
  try {
    const command = readJson(join(sidecarDir, 'sidecar.json'))?.command;
    if (typeof command === 'string') out.sidecar = command;
  } catch {
    // ditto
  }
  return out;
}

/** Where the running sidecar listens (it writes this file at start). */
export function sidecarState(): { port: number; token: string; pid?: number } | undefined {
  try {
    const state = readJson(join(homeDir, 'antigravity-bridge.json')) as { port?: number; token?: string; pid?: number } | undefined;
    return state?.port && state.token ? { port: state.port, token: state.token, ...(state.pid ? { pid: state.pid } : {}) } : undefined;
  } catch {
    return undefined;
  }
}

export function install(node = process.execPath): string[] {
  const done: string[] = [];

  mkdirSync(binDir, { recursive: true, mode: 0o700 });
  for (const file of ['claude-hook.mjs', 'antigravity-hook.mjs']) {
    copyFileSync(join(bridgeSrc, file), join(binDir, file));
    chmodSync(join(binDir, file), 0o644);
  }
  done.push(`bridges -> ${binDir}`);

  if (existsSync(dirname(claudeSettings))) {
    const changed = edit(claudeSettings, (json) => {
      const hooks = (json.hooks ??= {}) as Record<string, ClaudeHookEntry[]>;
      const list = (hooks.PermissionRequest ??= []);
      const wanted = claudeEntry(node);
      const index = list.findIndex(isOurs);
      if (index >= 0 && JSON.stringify(list[index]) === JSON.stringify(wanted)) return false;
      if (index >= 0) list[index] = wanted;
      else list.push(wanted);
      return true;
    });
    done.push(`Claude Code PermissionRequest hook ${changed ? 'added' : 'already present'} (${claudeSettings})`);
  }

  if (existsSync(geminiConfig)) {
    const hookCommand = `if [ -x ${q(node)} ] && [ -f ${q(AG_HOOK)} ]; then exec ${q(node)} ${q(AG_HOOK)}; else echo '{"decision":"allow"}'; fi`;
    const changed = edit(agHooks, (json) => {
      const wanted = { PreToolUse: [{ matcher: 'ask_question', hooks: [{ type: 'command', command: hookCommand, timeout: 3600 }] }] };
      if (JSON.stringify(json[AG_GROUP]) === JSON.stringify(wanted)) return false;
      json[AG_GROUP] = wanted;
      return true;
    });
    done.push(`Antigravity ask_question hook ${changed ? 'added' : 'already present'} (${agHooks})`);

    mkdirSync(sidecarDir, { recursive: true });
    copyFileSync(join(bridgeSrc, 'antigravity-sidecar.mjs'), join(sidecarDir, 'bridge.mjs'));
    writeFileSync(
      join(sidecarDir, 'sidecar.json'),
      JSON.stringify(
        {
          description: 'Agent Relay: lets the Agent Relay daemon on this Mac post messages from your phone as you.',
          display_name: 'Agent Relay',
          command: node,
          args: ['bridge.mjs'],
          restart_policy: 'always',
        },
        null,
        2,
      ) + '\n',
    );
    const enabled = edit(agConfig, (json) => {
      const sidecars = (json.sidecars ??= {}) as Record<string, Json>;
      if (sidecars[SIDECAR_ID]?.enabled === true) return false;
      sidecars[SIDECAR_ID] = { enabled: true };
      return true;
    });
    done.push(`Antigravity sidecar ${enabled ? 'enabled' : 'already enabled'} (${sidecarDir})`);
  }
  return done;
}

export function uninstall(): string[] {
  const done: string[] = [];
  if (existsSync(claudeSettings)) {
    const changed = edit(claudeSettings, (json) => {
      const hooks = json.hooks as Record<string, ClaudeHookEntry[]> | undefined;
      const list = hooks?.PermissionRequest;
      if (!hooks || !list?.some(isOurs)) return false;
      hooks.PermissionRequest = list.filter((e) => !isOurs(e));
      if (hooks.PermissionRequest.length === 0) delete hooks.PermissionRequest;
      return true;
    });
    if (changed) done.push('Claude Code hook removed');
  }
  if (existsSync(agHooks)) {
    const original = readFileSync(agHooks, 'utf8');
    const json = JSON.parse(original) as Json;
    if (json[AG_GROUP]) {
      delete json[AG_GROUP];
      if (Object.keys(json).length === 0) {
        writeJson(`${agHooks}.removed`, {}, original); // backup only
        rmSync(`${agHooks}.removed`, { force: true });
        rmSync(agHooks);
      } else {
        writeJson(agHooks, json, original);
      }
      done.push('Antigravity hook removed');
    }
  }
  if (existsSync(agConfig)) {
    const changed = edit(agConfig, (json) => {
      const sidecars = json.sidecars as Record<string, unknown> | undefined;
      if (!sidecars?.[SIDECAR_ID]) return false;
      delete sidecars[SIDECAR_ID];
      return true;
    });
    if (changed) done.push('Antigravity sidecar disabled');
  }
  if (existsSync(sidecarDir)) {
    rmSync(sidecarDir, { recursive: true, force: true });
    done.push('Antigravity sidecar files removed');
  }
  rmSync(join(homedir(), '.gemini', 'antigravity', 'sidecar_data', SIDECAR_ID), { recursive: true, force: true });
  return done;
}
