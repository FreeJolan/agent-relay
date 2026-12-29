import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { basename, isAbsolute } from 'node:path';
import type { LaunchTargets, ModelOption, SessionOptions, Workspace } from '@agent-relay/protocol';
import type { SendResult } from './actions';
import { CodexPrompts } from './codex-prompts';
import { CodexDisconnected, CodexRpc } from './codex-rpc';
import { LocalizedError, m } from './i18n';
import type { CreateResult } from './launch';
import type { PendingStore } from './pending';
import type { Upload } from './uploads';

export const THREAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MAX_THREADS = 40;

interface Thread {
  id: string;
  name?: string | null;
  preview: string;
  cwd: string;
  updatedAt: number;
  recencyAt?: number;
  model?: string;
  reasoningEffort?: string;
  projectId?: string;
  canAcceptDirectInput?: boolean | null;
  status: { type: string; activeFlags?: string[] };
}

interface Receipt {
  revision: string;
  firstUnread: object | null;
}

interface Model {
  model: string;
  displayName: string;
  hidden: boolean;
  isDefault: boolean;
  supportedReasoningEfforts: { reasoningEffort: string }[];
}

type CodexWorkspace = Workspace & { projectId?: string };

export function waitingOnDesktop({ status }: Thread): boolean {
  return status.type === 'active' && Boolean(status.activeFlags?.some((flag) => flag === 'waitingOnApproval' || flag === 'waitingOnUserInput'));
}

function failure(error: unknown): SendResult {
  return {
    ok: false,
    error: error instanceof LocalizedError ? error.text : m('error.codexOffline'),
    ...(error instanceof CodexDisconnected && error.uncertain ? { uncertain: true } : {}),
  };
}

function inputFor(text: string, images: Upload[]) {
  return [
    ...images.map(({ path }) => ({ type: 'localImage', path })),
    ...(text ? [{ type: 'text', text, text_elements: [] }] : []),
  ];
}

/** Thread IDs, workspaces and choices come from the desktop, never from a path supplied by the phone. */
export class CodexDesktop {
  readonly rpc: CodexRpc;
  private threads = new Map<string, Thread>();
  // A newly accepted turn can take a moment to reach the desktop's thread index.
  private starting = new Map<string, { thread: Thread; until: number }>();
  private receipts: Record<string, Receipt> = {};
  private prompts?: CodexPrompts;

  constructor(root: string) {
    this.rpc = new CodexRpc(root);
  }

  attach(pending: PendingStore): void {
    this.prompts = new CodexPrompts(this.rpc, pending, (id) => this.threads.has(id));
  }

  isStarting(id: string): boolean {
    return (this.starting.get(id)?.until ?? 0) > Date.now();
  }

  async list(): Promise<Thread[] | undefined> {
    try {
      const result = await this.rpc.call<{ data: Thread[]; readStates?: Record<string, Receipt> }>('thread/list', {
        archived: false, limit: MAX_THREADS, sortKey: 'updated_at', sourceKinds: ['vscode', 'appServer'],
        currentAccountOnly: true, useStateDbOnly: true,
      }, 3_000);
      const threads = result.data.filter((t) => THREAD_ID.test(t.id));
      for (const [id, { thread, until }] of this.starting) {
        if (Date.now() >= until || threads.some((t) => t.id === id)) this.starting.delete(id);
        else threads.unshift(thread);
      }
      this.threads = new Map(threads.map((t) => [t.id, t]));
      this.receipts = result.readStates ?? {};
      this.prompts?.watch(threads.filter(waitingOnDesktop).map((t) => t.id));
      return threads;
    } catch {
      this.threads.clear();
      this.starting.clear();
      this.receipts = {};
      this.rpc.close();
      return undefined;
    } finally {
      // CLI and doctor only need a snapshot. The service stays subscribed for questions.
      if (!this.prompts) this.rpc.close();
    }
  }

  unread(id: string): boolean | undefined {
    const receipt = this.receipts[id];
    return receipt ? receipt.firstUnread != null : undefined;
  }

  async markRead(id: string, read: boolean): Promise<void> {
    const seen = this.receipts[id];
    if (!seen) throw new CodexDisconnected();
    const { readState } = await this.rpc.call<{ readState: Receipt }>('thread/readState/update', {
      threadId: id, operation: { type: read ? 'read' : 'unread' }, expectedRevision: seen.revision,
    });
    if (seen === this.receipts[id]) this.receipts[id] = readState;
  }

  private async models(): Promise<ModelOption[]> {
    const { data } = await this.rpc.call<{ data: Model[] }>('model/list', { limit: 100 }, 5_000);
    return data.filter((model) => !model.hidden && model.model).map((model) => ({
      id: model.model,
      label: model.displayName || model.model,
      efforts: model.supportedReasoningEfforts.map(({ reasoningEffort: value }) => ({ value, label: value })),
      ...(model.isDefault ? { default: true as const } : {}),
    }));
  }

  /** Include projects without any threads yet, and recent local folders outside projects. */
  private async workspaces(): Promise<CodexWorkspace[]> {
    const found = new Map<string, CodexWorkspace>();
    const add = (id: string, path: string, at: number, name?: string, projectId?: string) => {
      if (!path || !isAbsolute(path) || found.has(path)) return;
      try {
        if (!statSync(path).isDirectory()) return;
      } catch {
        return; // A detached drive or a folder the daemon cannot access.
      }
      found.set(path, { id, path, name: name || basename(path) || path, lastActivityAt: at * 1000, ...(projectId ? { projectId } : {}) });
    };
    type Project = { id: string; name: string; roots: { path: string }[]; recencyAt?: number; updatedAt: number };
    const projects = await this.rpc.call<{ data: Project[] }>('project/list', { limit: MAX_THREADS, sortKey: 'recencyAt' }, 3_000).catch(() => undefined);
    for (const p of projects?.data ?? []) {
      for (const root of p.roots) add(`project:${p.id}:${root.path}`, root.path, p.recencyAt ?? p.updatedAt, p.name, p.id);
    }
    for (const t of this.threads.values()) add(t.id, t.cwd, t.recencyAt ?? t.updatedAt, undefined, t.projectId);
    return [...found.values()].sort((a, b) => b.lastActivityAt - a.lastActivityAt).slice(0, MAX_THREADS);
  }

  async targets(): Promise<LaunchTargets['codex']> {
    if (!this.rpc.available()) return undefined;
    const [workspaces, models] = await Promise.all([this.workspaces(), this.models().catch(() => [])]);
    return { workspaces, models };
  }

  async create(workspaceId: string, text: string, model?: string, effort?: string): Promise<CreateResult> {
    try {
      const workspace = (await this.workspaces()).find((w) => w.id === workspaceId);
      if (!workspace) return { ok: false, error: m('error.workspaceGone') };
      if (model || effort) await this.checkChoice(model, effort);
      const { thread } = await this.rpc.call<{ thread: Thread }>('thread/start', {
        cwd: workspace.path, projectId: workspace.projectId, threadSource: 'user', model,
      });
      if (!THREAD_ID.test(thread.id)) return { ok: false, error: m('error.noSessionId') };
      this.threads.set(thread.id, thread);
      await this.rpc.call('turn/start', { threadId: thread.id, input: inputFor(text, []), clientUserMessageId: randomUUID(), effort });
      const active = { ...thread, preview: text, status: { type: 'active' } };
      this.starting.set(thread.id, { thread: active, until: Date.now() + 10_000 });
      this.threads.set(thread.id, active);
      return { ok: true, sessionId: `codex:${thread.id}` };
    } catch (err) {
      return failure(err);
    }
  }

  /** Join the app's thread without changing its workspace, permissions, model or approval policy. */
  private async resume(threadId: string): Promise<Thread> {
    if (!this.threads.has(threadId)) throw new LocalizedError(m('error.sessionNotFound'));
    const { thread } = await this.rpc.call<{ thread: Thread }>('thread/resume', { threadId, excludeTurns: true });
    if (thread.id !== threadId || thread.canAcceptDirectInput === false) throw new LocalizedError(m('error.cannotSend'));
    return thread;
  }

  private async activeTurn(threadId: string): Promise<string | undefined> {
    const { data } = await this.rpc.call<{ data: { id: string; status: string }[] }>('thread/turns/list', {
      threadId, limit: 1, sortDirection: 'desc', itemsView: 'notLoaded',
    });
    return data[0]?.status === 'inProgress' ? data[0].id : undefined;
  }

  async send(threadId: string, text: string, images: Upload[], now: boolean): Promise<SendResult> {
    try {
      const thread = await this.resume(threadId);
      const params = { threadId, input: inputFor(text, images), clientUserMessageId: randomUUID() };
      if (now) {
        const expectedTurnId = await this.activeTurn(threadId);
        if (!expectedTurnId) return { ok: false, error: m('error.codexTurnEnded') };
        await this.rpc.call('turn/steer', { ...params, expectedTurnId });
      } else {
        await this.rpc.call(thread.status.type === 'active' ? 'thread/queue/add' : 'turn/start', params);
      }
      return { ok: true, delivery: 'user' };
    } catch (err) {
      return failure(err);
    }
  }

  async stop(threadId: string): Promise<SendResult> {
    try {
      if (!this.threads.has(threadId)) return { ok: false, error: m('error.sessionNotFound') };
      const turnId = await this.activeTurn(threadId);
      if (turnId) await this.rpc.call('turn/interrupt', { threadId, turnId });
      return { ok: true };
    } catch (err) {
      return failure(err);
    }
  }

  async options(threadId: string): Promise<SessionOptions> {
    const thread = this.threads.get(threadId);
    if (!thread) return {};
    return {
      images: true, rename: true, compact: true,
      models: await this.models().catch(() => []),
      model: thread.model ?? undefined, effort: thread.reasoningEffort ?? undefined,
    };
  }

  private async checkChoice(model?: string, effort?: string): Promise<void> {
    const found = (await this.models()).find((m) => m.id === model);
    if (!found || (effort && !found.efforts?.some((e) => e.value === effort))) throw new LocalizedError(m('error.optionUnsupported'));
  }

  async setOption(threadId: string, key: 'model' | 'effort', value: string): Promise<void> {
    const thread = await this.resume(threadId);
    await this.checkChoice(key === 'model' ? value : thread.model, key === 'effort' ? value : undefined);
    await this.rpc.call('thread/settings/update', { threadId, [key]: value });
    if (key === 'model') thread.model = value;
    else thread.reasoningEffort = value;
    this.threads.set(threadId, thread);
  }

  async compact(threadId: string): Promise<void> {
    await this.resume(threadId);
    await this.rpc.call('thread/compact/start', { threadId });
  }

  async rename(threadId: string, name: string): Promise<void> {
    if (!this.threads.has(threadId)) throw new LocalizedError(m('error.sessionNotFound'));
    await this.rpc.call('thread/name/set', { threadId, name });
  }
}
