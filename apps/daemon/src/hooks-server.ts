/**
 * Local endpoint for the hook bridges (~/.agent-relay/bin/*-hook.mjs).
 *
 * Listens on 127.0.0.1 only, on a random port, behind a random bearer token
 * written to ~/.agent-relay/hooks.json (0600). A bridge POSTs the hook's stdin
 * and the request stays open until the phone answers, the interaction is
 * released, or the bridge goes away (the agent got its answer elsewhere).
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import type { PendingQuestionItem } from '@agent-relay/protocol';
import { homeDir } from './config';
import { secondsSinceUserInput } from './idle';
import type { NewPending, PendingStore, Resolution } from './pending';

export const hooksConfigPath = join(homeDir, 'hooks.json');

/** Claude hooks run next to the desktop UI, so they can wait long (settings timeout: 86400 s). */
const CLAUDE_MAX_HOLD_MS = 23 * 60 * 60_000;
/** Antigravity's hook timeout is 3600 s; always answer before it. */
const ANTIGRAVITY_MAX_HOLD_MS = 55 * 60_000;
/** Hold an Antigravity question for the phone only if the Mac has been idle this long. */
const AWAY_AFTER_S = 120;
/** While holding, release as soon as someone touches the Mac. */
const BACK_AT_DESK_S = 5;
const MAX_BODY_BYTES = 2 * 1024 * 1024;

export type HookLogger = (event: string, fields?: Record<string, unknown>) => void;

// --------------------------------------------------------------------------
// Hook input -> pending interaction
// --------------------------------------------------------------------------

interface ClaudeHookInput {
  hook_event_name?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function claudePending(input: ClaudeHookInput): NewPending | undefined {
  const tool = input.tool_name ?? '';
  const args = input.tool_input ?? {};
  if (tool === 'AskUserQuestion') {
    const raw = Array.isArray(args.questions) ? (args.questions as Record<string, unknown>[]) : [];
    const questions: PendingQuestionItem[] = raw.map((q) => ({
      question: String(q.question ?? ''),
      ...(q.header ? { header: String(q.header) } : {}),
      options: (Array.isArray(q.options) ? (q.options as Record<string, unknown>[]) : []).map((o) => ({
        label: String(o.label ?? ''),
        ...(o.description ? { description: String(o.description) } : {}),
      })),
      multiSelect: Boolean(q.multiSelect),
    }));
    return questions.length ? { kind: 'question', questions } : undefined;
  }
  if (tool === 'ExitPlanMode') {
    return { kind: 'plan', plan: clip(String(args.plan ?? ''), 20_000) };
  }
  if (!tool) return undefined;
  const summary =
    typeof args.command === 'string'
      ? args.command
      : typeof args.file_path === 'string'
        ? args.file_path
        : JSON.stringify(args);
  return { kind: 'permission', toolName: tool, summary: clip(summary, 1_000) };
}

/** The PermissionRequest hook output for a phone resolution (undefined = no decision). */
export function claudeOutput(input: ClaudeHookInput, resolution: Resolution): unknown {
  const decision = (d: Record<string, unknown>) => ({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: d } });
  const toolInput = input.tool_input ?? {};
  switch (resolution.kind) {
    case 'answer':
      return decision({ behavior: 'allow', updatedInput: { ...toolInput, answers: resolution.answers } });
    case 'decide':
      return resolution.allow
        ? decision({ behavior: 'allow', updatedInput: toolInput })
        : decision({ behavior: 'deny', message: resolution.message?.trim() || 'The user rejected this step on their phone.' });
    case 'release':
      return undefined;
  }
}

interface AntigravityHookInput {
  conversationId?: string;
  toolCall?: { name?: string; args?: { questions?: { question?: string; options?: string[]; is_multi_select?: boolean }[] } };
}

export function antigravityPending(input: AntigravityHookInput): NewPending | undefined {
  if (input.toolCall?.name !== 'ask_question') return undefined;
  const questions: PendingQuestionItem[] = (input.toolCall.args?.questions ?? []).map((q) => ({
    question: String(q.question ?? ''),
    options: (q.options ?? []).map((label) => ({ label: String(label) })),
    multiSelect: Boolean(q.is_multi_select),
  }));
  return questions.length ? { kind: 'question', questions, heldForPhone: true } : undefined;
}

export function antigravityOutput(resolution: Resolution): { decision: string; reason?: string } {
  if (resolution.kind !== 'answer') return { decision: 'allow' };
  const lines = Object.entries(resolution.answers).map(([question, answer]) => `- ${question} → ${answer}`);
  return {
    decision: 'deny',
    reason: `The user answered this question on their phone (Agent Relay):\n${lines.join('\n')}\nContinue with this answer; don't ask it again.`,
  };
}

// --------------------------------------------------------------------------
// Server
// --------------------------------------------------------------------------

export class HooksServer {
  private server: Server | undefined;
  private readonly token = randomBytes(24).toString('base64url');

  constructor(
    private readonly pending: PendingStore,
    private readonly log: HookLogger,
    private readonly antigravityHold: 'away' | 'always' = 'away',
  ) {}

  async start(): Promise<void> {
    const server = createServer((req, res) => void this.route(req, res));
    // Long holds: never time out an open hook request.
    server.requestTimeout = 0;
    server.headersTimeout = 30_000;
    server.keepAliveTimeout = 5_000;
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    this.server = server;
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    mkdirSync(homeDir, { recursive: true, mode: 0o700 });
    writeFileSync(hooksConfigPath, JSON.stringify({ port, token: this.token, pid: process.pid }) + '\n', { mode: 0o600 });
    chmodSync(hooksConfigPath, 0o600);
    this.log('hooks_listening', { port });
  }

  stop(): void {
    this.server?.close();
    rmSync(hooksConfigPath, { force: true });
  }

  private authorized(req: IncomingMessage): boolean {
    const header = req.headers.authorization ?? '';
    const given = Buffer.from(header.replace(/^Bearer /, ''));
    const expected = Buffer.from(this.token);
    return given.length === expected.length && timingSafeEqual(given, expected);
  }

  private async readJson(req: IncomingMessage): Promise<unknown> {
    let size = 0;
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > MAX_BODY_BYTES) throw new Error('body too large');
      chunks.push(chunk as Buffer);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }

  private async route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const reply = (status: number, body?: unknown) => {
      if (res.writableEnded) return;
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(body === undefined ? '' : JSON.stringify(body));
    };
    if (req.method !== 'POST' || !this.authorized(req)) return reply(404);
    let body: { orcaSessionId?: string; conversationId?: string; input?: unknown };
    try {
      body = (await this.readJson(req)) as typeof body;
    } catch {
      return reply(400);
    }
    // The bridge disconnecting means the agent stopped waiting for us.
    const gone = new Promise<Resolution>((resolve) => res.on('close', () => resolve({ kind: 'release', reason: 'hook_closed' })));

    if (req.url === '/v1/claude/permission' && typeof body.orcaSessionId === 'string') {
      const input = (body.input ?? {}) as ClaudeHookInput;
      const pending = claudePending(input);
      if (!pending) return reply(204);
      const sessionId = `orca:${body.orcaSessionId}`;
      const resolution = await this.hold(sessionId, pending, CLAUDE_MAX_HOLD_MS, gone);
      const output = claudeOutput(input, resolution);
      return output === undefined ? reply(204) : reply(200, { output });
    }

    if (req.url === '/v1/antigravity/pre-tool-use' && typeof body.conversationId === 'string') {
      const input = (body.input ?? {}) as AntigravityHookInput;
      const pending = antigravityPending(input);
      if (!pending) return reply(200, { output: { decision: 'allow' } });
      const away = this.antigravityHold === 'away';
      const idle = away ? await secondsSinceUserInput() : undefined;
      if (idle !== undefined && idle < AWAY_AFTER_S) {
        // Someone is at the Mac: let Antigravity show the question there.
        this.log('hook_not_held', { sessionId: `antigravity:${body.conversationId}`, idleSeconds: Math.round(idle) });
        return reply(200, { output: { decision: 'allow' } });
      }
      const backAtDesk = away ? this.watchForUser() : { promise: new Promise<Resolution>(() => {}), stop: () => {} };
      const resolution = await this.hold(
        `antigravity:${body.conversationId}`,
        pending,
        ANTIGRAVITY_MAX_HOLD_MS,
        Promise.race([gone, backAtDesk.promise]),
      );
      backAtDesk.stop();
      return reply(200, { output: antigravityOutput(resolution) });
    }

    reply(404);
  }

  /** Registers the interaction and waits for the first of: phone, `also`, max hold. */
  private async hold(sessionId: string, pending: NewPending, maxMs: number, also: Promise<Resolution>): Promise<Resolution> {
    const { item, done } = this.pending.add(sessionId, pending);
    this.log('hook_held', { sessionId, pendingId: item.id, kind: item.kind });
    let timer: NodeJS.Timeout | undefined;
    const expired = new Promise<Resolution>((resolve) => {
      timer = setTimeout(() => resolve({ kind: 'release', reason: 'max_hold' }), maxMs);
    });
    const resolution = await Promise.race([done, also, expired]);
    clearTimeout(timer);
    // Settles the store entry if `also` or the timer won (no-op if the phone did).
    this.pending.resolve(item.id, resolution);
    this.log('hook_resolved', { sessionId, pendingId: item.id, outcome: resolution.kind, ...(resolution.kind === 'release' ? { reason: resolution.reason } : {}) });
    return resolution;
  }

  /** Resolves when the Mac sees keyboard/mouse input again. */
  private watchForUser(): { promise: Promise<Resolution>; stop: () => void } {
    let timer: NodeJS.Timeout | undefined;
    const promise = new Promise<Resolution>((resolve) => {
      timer = setInterval(() => {
        void secondsSinceUserInput().then((idle) => {
          if (idle !== undefined && idle < BACK_AT_DESK_S) resolve({ kind: 'release', reason: 'user_at_mac' });
        });
      }, 2_000);
    });
    return { promise, stop: () => clearInterval(timer) };
  }
}
