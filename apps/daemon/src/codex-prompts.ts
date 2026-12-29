import type { CodexRpc, ServerEvent } from './codex-rpc';
import type { NewPending, PendingStore, Resolution } from './pending';

interface Question {
  id: string;
  header: string;
  question: string;
  isSecret?: boolean;
  options?: { label: string; description: string }[] | null;
}

interface Prompt {
  pending: NewPending;
  answer: (resolution: Resolution) => object | undefined;
}

function promptFor({ method, params }: ServerEvent): Prompt | undefined {
  if (method === 'item/tool/requestUserInput') {
    const questions = params.questions as Question[];
    // The phone keys answers by question text. Never conflate two questions or log a secret.
    if (!Array.isArray(questions) || !questions.length || questions.some((q) => q.isSecret || !q.question || !q.id)) return;
    if (new Set(questions.map((q) => q.question)).size !== questions.length) return;
    return {
      pending: {
        kind: 'question',
        questions: questions.map(({ header, question, options }) => ({ header, question, options: options ?? [], multiSelect: false })),
      },
      answer: (resolution) => resolution.kind === 'answer'
        ? { answers: Object.fromEntries(questions.map((q) => [q.id, { answers: [resolution.answers[q.question]] }])) }
        : undefined,
    };
  }
  // Only a plain, fully displayed command may be approved once from the phone.
  // Leave permission amendments, human-only approvals and unsupported prompts on the desktop.
  if (method !== 'item/commandExecution/requestApproval' || (params.kind && params.kind !== 'command')) return;
  if (params.additionalPermissions || params.networkApprovalContext || typeof params.command !== 'string' || !params.command) return;
  const choices = params.availableDecisions;
  // Some desktop releases offer only accept, a persistent rule and cancel.
  // Prefer declining just this tool when possible. Never install a rule from the phone.
  if (choices != null && (!Array.isArray(choices) || !choices.includes('accept'))) return;
  const endsTurn = Array.isArray(choices) && !choices.includes('decline');
  if (endsTurn && !choices.includes('cancel')) return;
  const summary = [params.cwd, params.command, params.reason].filter(Boolean).join('\n');
  if (summary.length > 4_000) return;
  return {
    pending: { kind: 'permission', toolName: 'Codex', summary, ...(endsTurn ? { endsTurnOnDeny: true } : {}) },
    answer: (resolution) => resolution.kind === 'decide' ? { decision: resolution.allow ? 'accept' : endsTurn ? 'cancel' : 'decline' } : undefined,
  };
}

/** Desktop and phone can answer the same request. Drop pending cards when either side wins. */
export class CodexPrompts {
  private watching = new Set<string>();
  private active = new Map<string | number, { id: string; threadId: string; turnId: unknown }>();

  constructor(private rpc: CodexRpc, private store: PendingStore, private listed: (threadId: string) => boolean) {
    rpc.onEvent = (event) => this.receive(event);
    rpc.onClose = () => {
      this.watching.clear();
      for (const id of this.active.keys()) this.release(id);
    };
  }

  /** A desktop-started turn replays its pending requests when this client joins it. */
  watch(waiting: string[]): void {
    const previous = this.watching;
    this.watching = new Set(waiting);
    for (const threadId of waiting) {
      if (previous.has(threadId) || this.store.forSession(`codex:${threadId}`)) continue;
      void this.rpc.call('thread/resume', { threadId, excludeTurns: true }).catch(() => this.watching.delete(threadId));
    }
  }

  private release(id: number | string): void {
    const entry = this.active.get(id);
    if (!entry) return;
    this.active.delete(id);
    this.store.resolve(entry.id, { kind: 'release', reason: 'answered_elsewhere' });
  }

  private receive(event: ServerEvent): void {
    const { method, id, params } = event;
    const threadId = params?.threadId;
    if (typeof threadId !== 'string') return;
    if (method === 'serverRequest/resolved') {
      this.release(params.requestId as number | string);
      return;
    }
    if (method === 'turn/completed' || method === 'thread/closed') {
      const turn = params.turn as { id?: string } | undefined;
      for (const [key, entry] of this.active) {
        if (entry.threadId === threadId && (!turn || entry.turnId === turn.id)) this.release(key);
      }
      return;
    }
    if (id == null || !this.listed(threadId) || this.active.has(id)) return;
    const prompt = promptFor(event);
    if (!prompt) return;
    const { item, done } = this.store.add(`codex:${threadId}`, prompt.pending);
    this.active.set(id, { id: item.id, threadId, turnId: params.turnId });
    void done.then((resolution) => {
      if (this.active.get(id)?.id !== item.id) return;
      this.active.delete(id);
      const answer = prompt.answer(resolution);
      if (answer) this.rpc.respond(id, answer);
    });
  }
}
