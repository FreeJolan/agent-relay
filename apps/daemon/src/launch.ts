/**
 * New tasks from the phone: start an agent in an Orca workspace, or a new
 * Antigravity conversation.
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';
import type { LaunchTargets, ModelOption } from '@agent-relay/protocol';
import { agentapiEnv, antigravityHub, antigravityModelId, antigravityModels } from './antigravity-hub';
import { m, type Text } from './i18n';

const execFileAsync = promisify(execFile);
const ORCA_CLI = process.env.ORCA_CLI_COMMAND ?? (existsSync('/Applications/Orca.app/Contents/Resources/bin/orca') ? '/Applications/Orca.app/Contents/Resources/bin/orca' : 'orca');
const LANGUAGE_SERVER = '/Applications/Antigravity.app/Contents/Resources/bin/language_server';
const MAX_WORKSPACES = 40;
const CACHE_MS = 60_000;

async function orca<T>(args: string[], timeout = 60_000): Promise<T> {
  const { ORCA_ENVIRONMENT: _env, ORCA_PAIRING_CODE: _code, ...env } = process.env;
  let stdout: string;
  try {
    ({ stdout } = await execFileAsync(ORCA_CLI, [...args, '--json'], { timeout, maxBuffer: 16 * 1024 * 1024, env }));
  } catch (err) {
    stdout = (err as { stdout?: string }).stdout ?? '';
    if (!stdout) throw err;
  }
  const body = JSON.parse(stdout) as { ok?: boolean; result?: T; error?: { message?: string; code?: string } };
  if (body.ok === false || body.result === undefined) throw new Error(body.error?.message ?? body.error?.code ?? 'Orca error');
  return body.result;
}

interface OrcaWorktree {
  id: string;
  repoId?: string;
  path: string;
  displayName?: string;
  branch?: string;
  isArchived?: boolean;
  lastActivityAt?: number;
}

let cache: { at: number; targets: LaunchTargets } | undefined;

/** Where new tasks can go. Cached for a minute (each Orca call starts a helper process). */
export async function listTargets(force = false): Promise<LaunchTargets> {
  if (!force && cache && Date.now() - cache.at < CACHE_MS) return cache.targets;
  const targets: LaunchTargets = {};
  try {
    const [worktrees, repos, agents] = await Promise.all([
      orca<{ worktrees: OrcaWorktree[] }>(['worktree', 'list']),
      orca<{ repos: { id: string; displayName?: string }[] }>(['repo', 'list']),
      orca<{ agents: { id: string; name: string; default?: boolean }[] }>(['agent', 'installed']),
    ]);
    const repoNames = new Map(repos.repos.map((r) => [r.id, r.displayName ?? '']));
    targets.orca = {
      agents: agents.agents.map((a) => ({ id: a.id, name: a.name, ...(a.default ? { default: true as const } : {}) })),
      workspaces: worktrees.worktrees
        .filter((w) => !w.isArchived && w.path)
        .sort((a, b) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0))
        .slice(0, MAX_WORKSPACES)
        .map((w) => {
          const repo = w.repoId ? repoNames.get(w.repoId) : undefined;
          return {
            id: w.id,
            name: w.displayName || w.path.split('/').pop() || w.path,
            ...(repo ? { repo } : {}),
            ...(w.branch ? { branch: w.branch.replace(/^refs\/heads\//, '') } : {}),
            path: w.path,
            lastActivityAt: w.lastActivityAt ?? 0,
          };
        }),
    };
  } catch {
    // Orca not running: no Orca targets.
  }
  if (targets.orca) {
    // Models Orca can list for agents that start as chats (Claude today); a slow or failing
    // listing just leaves the picker out.
    const models: Record<string, ModelOption[]> = {};
    await Promise.all(
      targets.orca.agents
        .filter((a) => a.id === 'claude')
        .map(async (a) => {
          try {
            // A slow listing (the provider's first model query) must not hold up the screen.
            const listed = await orca<{ models?: OrcaListedModel[] }>(['agent', 'models', '--agent', a.id], 10_000);
            const options = (listed.models ?? []).map(toModelOption).filter((o): o is ModelOption => o !== undefined);
            if (options.length) models[a.id] = options;
          } catch {
            // no listing
          }
        }),
    );
    if (Object.keys(models).length) targets.orca.models = models;
  }
  const hub = antigravityHub();
  targets.antigravity = { available: Boolean(hub) };
  if (hub) {
    try {
      const models = await antigravityModels(hub, undefined, 6_000);
      if (models.length) targets.antigravity.models = models;
    } catch {
      // not signed in, or offline
    }
  }
  cache = { at: Date.now(), targets };
  return targets;
}

interface OrcaListedModel {
  id?: string;
  label?: string;
  description?: string;
  isDefault?: boolean;
  efforts?: { value?: string; label?: string }[];
}

/** Orca's model listing ("Opus 5.5 · Best for everyday, complex tasks · $4/$20 per Mtok") as a ModelOption. */
export function toModelOption(model: OrcaListedModel): ModelOption | undefined {
  if (!model.id) return undefined;
  const efforts = (model.efforts ?? []).flatMap((e) => (e.value ? [{ value: e.value, label: e.label ?? e.value }] : []));
  const description = model.description?.split(' · ')[1];
  return {
    id: model.id,
    label: model.label ?? model.id,
    ...(description ? { description } : {}),
    ...(efforts.length ? { efforts } : {}),
    ...(model.isDefault ? { default: true as const } : {}),
  };
}

const MODEL_ARG = /^[A-Za-z0-9_.:[\]-]{1,80}$/;

export interface CreateResult {
  ok: boolean;
  sessionId?: string;
  error?: Text;
  uncertain?: boolean;
}

export async function createOrcaSession(workspaceId: string, agent: string, prompt: string, model?: string, effort?: string): Promise<CreateResult> {
  const targets = await listTargets();
  const workspace = targets.orca?.workspaces.find((w) => w.id === workspaceId);
  if (!workspace) return { ok: false, error: m('error.workspaceGone') };
  if (!targets.orca?.agents.some((a) => a.id === agent)) return { ok: false, error: m('error.agentNotInstalled', { agent }) };
  try {
    const result = await orca<{ outcome?: { kind?: string; sessionId?: string } }>([
      'agent',
      'launch',
      '--agent',
      agent,
      '--worktree',
      `path:${workspace.path}`,
      '--surface',
      'chat',
      ...(model && MODEL_ARG.test(model) ? ['--model', model, ...(effort && MODEL_ARG.test(effort) ? ['--effort', effort] : [])] : []),
      '--prompt',
      prompt,
    ]);
    const nativeId = result.outcome?.sessionId;
    return nativeId ? { ok: true, sessionId: `orca:${nativeId}` } : { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message.slice(0, 300) : String(err) };
  }
}

export async function createAntigravitySession(prompt: string, model?: string, effort?: string): Promise<CreateResult> {
  const hub = antigravityHub();
  if (!hub) return { ok: false, error: m('error.agNotRunning') };
  const modelId = model && MODEL_ARG.test(model) ? antigravityModelId(model, effort && MODEL_ARG.test(effort) ? effort : undefined) : undefined;
  try {
    const { stdout } = await execFileAsync(LANGUAGE_SERVER, ['agentapi', 'new-conversation', ...(modelId ? [`--model=${modelId}`] : []), prompt], {
      timeout: 60_000,
      env: agentapiEnv(hub),
    });
    const body = JSON.parse(stdout) as { response?: { newConversation?: { conversationId?: string } }; error?: string };
    const id = body.response?.newConversation?.conversationId;
    if (body.error || !id) return { ok: false, error: body.error ?? m('error.noSessionId') };
    return { ok: true, sessionId: `antigravity:${id}` };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message.slice(0, 300) : String(err) };
  }
}
