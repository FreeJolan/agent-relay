/**
 * Orca adapter: Claude Code (and other agents) running in Orca chats and
 * terminals, read through the official `orca agent` CLI (Orca >= 1.4.290).
 */
import { execFile } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { ImageRef, Session, SessionEvent, SessionStatus } from '@agent-relay/protocol';
import type { SendResult } from '../actions';
import { LocalizedError, m } from '../i18n';
import { resolveLinkedImage, type ImageSource } from '../images';
import { scratchFolder, withoutVisualLines } from '../orca-visuals';
import { claudeImage, claudeLink, readTranscriptPage } from './claude-transcript';
import { clip, MAX_EVENT_TEXT, MAX_SUMMARY, statToken, type Adapter, type HistoryPage, type ReadOptions } from './types';

const execFileAsync = promisify(execFile);
const APP_CLI = '/Applications/Orca.app/Contents/Resources/bin/orca';

/** The Orca CLI to run: the one Orca exported, else the app's own, else `orca` on PATH. */
export function defaultOrcaCli(): string {
  return process.env.ORCA_CLI_COMMAND ?? (existsSync(APP_CLI) ? APP_CLI : 'orca');
}

/** Environment for the Orca CLI: the local Orca only, never a paired remote server. */
export function localOrcaEnv(): NodeJS.ProcessEnv {
  const { ORCA_ENVIRONMENT: _env, ORCA_PAIRING_CODE: _code, ...env } = process.env;
  return env;
}

/** Shape of one item in `orca agent list --json` (fields we use). */
export interface OrcaAgent {
  /** Null for older terminal panes Orca never assigned a session to. */
  orcaSessionId: string | null;
  paneKey?: string;
  /** `<repoId>::<absolute path>` of the workspace the agent runs in. */
  worktreeId?: string;
  kind?: string;
  agent?: string;
  state?: string;
  workspace?: string;
  repo?: string;
  title?: string;
  lastAssistantMessage?: string;
  updatedAt?: number;
}

/** Shape of one entry in `orca agent read --json`. */
export interface OrcaEntry {
  kind: 'message' | 'tool' | string;
  role?: 'user' | 'assistant' | 'system' | string;
  text?: string;
  name?: string;
  state?: string;
}

export function orcaStatus(state: string | undefined): SessionStatus {
  switch (state) {
    case 'working':
      return 'running';
    // "blocked and waiting both mean the agent needs a person" (orca agent list --help).
    case 'blocked':
    case 'waiting':
      return 'waiting_answer';
    case 'error':
    case 'failed':
      return 'error';
    default:
      return 'idle';
  }
}

/**
 * A terminal agent that exited mid-turn keeps reporting `working` forever
 * (see `orca agent read --help`). Treat a turn with no activity for this long as stale.
 */
export const STALE_WORKING_MS = 3 * 60 * 60 * 1000;
/** Sent with --now to stop a running chat turn. */
export const STOP_MESSAGE =
  "[From the user's phone] Stop what you are doing now: don't call any more tools, say briefly where you stopped, and wait for my next instruction.";
const PANE_PREFIX = 'pane:';

export function orcaAgentToSession(agent: OrcaAgent, now = Date.now()): Session {
  const project = [agent.repo, agent.workspace].filter(Boolean).join(' · ');
  const summary = clip(withoutVisualLines(agent.lastAssistantMessage), MAX_SUMMARY);
  let status = orcaStatus(agent.state);
  if (status === 'running' && agent.updatedAt && now - agent.updatedAt > STALE_WORKING_MS) status = 'idle';
  // Without a session id, `orca agent read` cannot open the pane: key it by pane and offer no history.
  const nativeId = agent.orcaSessionId ?? `${PANE_PREFIX}${agent.paneKey ?? 'unknown'}`;
  return {
    id: `orca:${nativeId}`,
    ...(agent.orcaSessionId ? {} : { noHistory: true as const }),
    // `orca agent send` takes chats only; terminal agents are refused.
    ...(agent.orcaSessionId && agent.kind !== 'terminal' ? { canSend: true as const } : {}),
    source: 'orca',
    agent: agent.agent ?? 'unknown',
    surface: agent.kind === 'terminal' ? 'terminal' : 'chat',
    title: agent.title?.trim() || agent.workspace || '(untitled)',
    ...(project ? { project } : {}),
    status,
    lastActivityAt: agent.updatedAt ?? 0,
    ...(summary ? { summary } : {}),
  };
}

export function orcaEntriesToEvents(sessionId: string, entries: OrcaEntry[]): SessionEvent[] {
  return entries.map((entry, seq): SessionEvent => {
    if (entry.kind === 'tool') {
      return {
        sessionId,
        seq,
        kind: 'tool_call',
        tool: { name: entry.name ?? 'tool', ...(entry.state ? { state: entry.state } : {}) },
      };
    }
    const kind = entry.role === 'user' ? 'user_msg' : entry.role === 'assistant' ? 'assistant_msg' : 'system_msg';
    const text = clip(entry.text, MAX_EVENT_TEXT);
    return { sessionId, seq, kind, ...(text ? { text } : {}) };
  });
}

/** Orca's session databases; every agent state change writes one of them (verified 2026-12-07). */
const ORCA_DATA = join(homedir(), 'Library', 'Application Support', 'orca');
const STATE_FILES = ['agent-session-domain.db', 'agent-session-domain.db-wal', 'agent-session-journal.db', 'agent-session-journal.db-wal'].map(
  (f) => join(ORCA_DATA, f),
);

export class OrcaAdapter implements Adapter {
  readonly source = 'orca' as const;
  readonly minListIntervalMs = 5_000;
  private readonly cli: string;
  private readonly paths = new Map<string, string>();

  constructor(private readonly command = process.env.ORCA_CLI_COMMAND) {
    this.cli = command ?? defaultOrcaCli();
  }

  /** A bundled CLI alone does not mean this macOS user has set up Orca. */
  configured(): boolean {
    return Boolean(this.command || statSync(ORCA_DATA, { throwIfNoEntry: false }));
  }

  changeToken(): string {
    return statToken(STATE_FILES);
  }

  /** Runs `orca <args> --json` and returns its `result`; throws with the CLI's own error. */
  async run<T>(args: string[]): Promise<T> {
    let stdout: string;
    try {
      ({ stdout } = await execFileAsync(this.cli, [...args, '--json'], {
        timeout: 15_000,
        maxBuffer: 32 * 1024 * 1024,
        env: localOrcaEnv(),
      }));
    } catch (err) {
      // With --json the CLI reports its error on stdout; surface it (or the timeout) instead of "Command failed".
      const e = err as { stdout?: string; stderr?: string; killed?: boolean; signal?: string; code?: unknown };
      if (e.killed) throw new Error(`orca ${args[0]} ${args[1]}: timed out after 15 s`);
      let detail = '';
      try {
        const body = JSON.parse(e.stdout ?? '') as { error?: { code?: string; message?: string } };
        detail = `${body.error?.code ?? ''} ${body.error?.message ?? ''}`.trim();
      } catch {
        detail = (e.stderr || e.stdout || '').trim().slice(0, 300);
      }
      throw new Error(`orca ${args[0]} ${args[1]}: ${detail || `exit ${String(e.code ?? e.signal ?? '?')}`}`);
    }
    const body = JSON.parse(stdout) as { ok?: boolean; result?: T; error?: { code?: string; message?: string } };
    if (body.ok === false || body.result === undefined) {
      throw new Error(`orca ${args[0]} ${args[1]}: ${body.error?.code ?? 'error'} ${body.error?.message ?? ''}`.trim());
    }
    return body.result;
  }

  async available(): Promise<boolean> {
    try {
      await this.run(['agent', 'list']);
      return true;
    } catch {
      return false;
    }
  }

  async listSessions(): Promise<Session[]> {
    if (!this.configured()) return [];
    const result = await this.run<{ agents: OrcaAgent[] }>(['agent', 'list']);
    const now = Date.now();
    for (const agent of result.agents) {
      const path = agent.worktreeId?.split('::')[1];
      if (agent.orcaSessionId && path) this.paths.set(agent.orcaSessionId, path);
    }
    return result.agents.map((agent) => orcaAgentToSession(agent, now));
  }

  historyToken(nativeId: string): string | undefined {
    const link = claudeLink(nativeId);
    return link ? statToken([link.transcriptPath]) : undefined;
  }

  /** Where the session's files live (git worktree or folder). */
  workspacePath(nativeId: string): string | undefined {
    return this.paths.get(nativeId) ?? claudeLink(nativeId)?.workspacePath;
  }

  /** Steer the running turn to stop (chats have no cancel command in the Orca CLI). */
  async stop(nativeId: string): Promise<SendResult> {
    const { sendToOrca } = await import('../actions');
    return sendToOrca(nativeId, STOP_MESSAGE, true);
  }

  /**
   * An image of a Claude session (`EventImage.id`), or an image file inside its workspace or its
   * scratch folder (where Orca keeps the chat's visuals and their screenshots).
   */
  async imageSource(nativeId: string, ref: ImageRef): Promise<ImageSource> {
    if ('path' in ref) {
      const root = this.workspacePath(nativeId);
      return { file: resolveLinkedImage(ref.path, [...(root ? [root] : []), scratchFolder(nativeId)]) };
    }
    const link = claudeLink(nativeId);
    if (!link) throw new LocalizedError(m('error.imageNotFound'));
    return claudeImage(link.transcriptPath, ref.id);
  }

  async readSession(nativeId: string, { limit, before, locale }: ReadOptions): Promise<HistoryPage> {
    if (nativeId.startsWith(PANE_PREFIX)) throw new Error('this Orca terminal has no session id, so its history cannot be read');
    // The id comes from the phone: never let it reach the CLI as a flag (e.g. --environment).
    if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(nativeId)) throw new Error(`invalid Orca session id: ${nativeId}`);
    const sessionId = `orca:${nativeId}`;
    // Claude sessions: the full transcript (tool inputs, timestamps, paging).
    const link = claudeLink(nativeId);
    if (link) {
      const page = await readTranscriptPage(sessionId, link.transcriptPath, limit, before, locale);
      return { ...page, stable: true };
    }
    if (before !== undefined) return { events: [], hasMore: false, stable: false };
    const result = await this.run<{ entries: OrcaEntry[] }>([
      'agent',
      'read',
      nativeId,
      '--limit',
      String(Math.min(Math.max(limit, 1), 100)),
    ]);
    return { events: orcaEntriesToEvents(sessionId, result.entries), hasMore: false, stable: false };
  }

}
