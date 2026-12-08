/**
 * M2 test CLI: acts as the paired "probe simulator" phone (see app.ts for pairing).
 *
 *   npm run m2 -w @agent-relay/probes -- list
 *   npm run m2 -w @agent-relay/probes -- send <sessionId> <text> [--now]
 *   npm run m2 -w @agent-relay/probes -- wait-pending <sessionId> [--timeout 180]
 *   npm run m2 -w @agent-relay/probes -- answer <sessionId> <option label or free text> [--timeout 180]
 *   npm run m2 -w @agent-relay/probes -- decide <sessionId> allow|deny [--timeout 180]
 *   npm run m2 -w @agent-relay/probes -- history <sessionId> [--limit 8] [--before <seq>]
 *   npm run m2 -w @agent-relay/probes -- targets
 *   npm run m2 -w @agent-relay/probes -- create orca <workspace path substring> <agent> <prompt>
 *   npm run m2 -w @agent-relay/probes -- create antigravity <prompt>
 *   npm run m2 -w @agent-relay/probes -- stop <sessionId>
 *   npm run m2 -w @agent-relay/probes -- changes <sessionId>
 *   npm run m2 -w @agent-relay/probes -- change <sessionId> <path>
 *   npm run m2 -w @agent-relay/probes -- health [refresh]
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { RelayClient, SessionStore, type PairedMachine } from '@agent-relay/client';
import type { MacMessage, PhoneRequest, Session } from '@agent-relay/protocol';
import { stateDir } from './state';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    now: { type: 'boolean', default: false },
    timeout: { type: 'string', default: '180' },
    limit: { type: 'string', default: '8' },
    before: { type: 'string' },
  },
});
const [command, sessionId, arg, extra, extra2] = positionals;
const machine = JSON.parse(readFileSync(join(stateDir, 'machine.json'), 'utf8')) as PairedMachine;
const store = new SessionStore();
const waiters = new Map<string, (m: MacMessage) => void>();
let ready: () => void;
const snapshot = new Promise<void>((r) => (ready = r));
const out = (o: unknown) => console.log(JSON.stringify(o, null, 2));

const client = new RelayClient({
  machine,
  app: 'm2-probe',
  version: '0',
  onMessage: (m) => {
    store.apply(m);
    if (m.type === 'sessions') ready();
    if ('reqId' in m && m.reqId && waiters.has(m.reqId)) waiters.get(m.reqId)!(m);
  },
});

function call<T extends MacMessage>(request: PhoneRequest & { reqId: string }, timeoutMs = 60_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${request.type} timed out`)), timeoutMs);
    waiters.set(request.reqId, (m) => {
      clearTimeout(timer);
      resolve(m as T);
    });
    client.request(request);
  });
}

async function waitFor(predicate: () => Session | undefined, timeoutMs: number): Promise<Session> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = predicate();
    if (found) return found;
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 300));
  }
}

client.start();
await snapshot;
const timeoutMs = Number(values.timeout) * 1000;
const reqId = () => `m2-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

try {
  switch (command) {
    case 'list':
      for (const s of store.list().slice(0, 15)) {
        console.log(`${s.status.padEnd(15)} ${s.canSend ? 'send' : '    '} ${s.pending ? `pending:${s.pending.kind}` : ''} ${s.id}  ${s.title}`);
      }
      break;
    case 'send': {
      const result = await call({ type: 'send_message', reqId: reqId(), sessionId: sessionId!, text: arg!, mode: values.now ? 'now' : 'queue', clientMsgId: reqId() });
      out(result);
      break;
    }
    case 'wait-pending': {
      const s = await waitFor(() => (store.get(sessionId!)?.pending ? store.get(sessionId!) : undefined), timeoutMs);
      out({ status: s.status, pending: s.pending });
      break;
    }
    case 'answer':
    case 'decide': {
      const s = await waitFor(() => (store.get(sessionId!)?.pending ? store.get(sessionId!) : undefined), timeoutMs);
      const pending = s.pending!;
      console.error(`pending ${pending.kind}: ${JSON.stringify(pending).slice(0, 300)}`);
      const result =
        command === 'answer' && pending.kind === 'question'
          ? await call({
              type: 'answer',
              reqId: reqId(),
              sessionId: s.id,
              pendingId: pending.id,
              answers: Object.fromEntries(pending.questions.map((q) => [q.question, arg!])),
            })
          : await call({ type: 'decide', reqId: reqId(), sessionId: s.id, pendingId: pending.id, allow: arg === 'allow', message: arg === 'deny' ? 'Test: rejected on the phone' : undefined } as PhoneRequest & { reqId: string });
      out(result);
      // Confirm the card disappears.
      await waitFor(() => (store.get(s.id)?.pending ? undefined : store.get(s.id)), 15_000);
      console.error('pending cleared');
      break;
    }
    case 'history': {
      const result = await call<Extract<MacMessage, { type: 'history' }>>({
        type: 'read_session',
        reqId: reqId(),
        sessionId: sessionId!,
        limit: Number(values.limit),
        ...(values.before ? { before: Number(values.before) } : {}),
      });
      console.log(`hasMore=${result.hasMore} stable=${result.stable}`);
      for (const e of result.events) {
        console.log(`#${e.seq} ${e.kind}${e.tool ? `(${e.tool.name}${e.tool.summary ? ` ${e.tool.summary.slice(0, 60)}` : ''})` : ''} ${(e.text ?? '').replace(/\s+/g, ' ').slice(0, 120)}`);
      }
      break;
    }
    case 'targets': {
      const result = await call<Extract<MacMessage, { type: 'targets' }>>({ type: 'list_targets', reqId: reqId() });
      const t = result.targets;
      console.log('antigravity:', t.antigravity);
      console.log('agents:', t.orca?.agents.map((a) => `${a.id}${a.default ? '*' : ''}`).join(' '));
      for (const w of t.orca?.workspaces.slice(0, 8) ?? []) console.log(`  ${w.name} [${w.repo ?? ''}${w.branch ? ` @${w.branch}` : ''}] ${w.path}`);
      console.log(`  … ${t.orca?.workspaces.length ?? 0} workspaces`);
      break;
    }
    case 'create': {
      let target: { source: 'orca'; workspaceId: string; agent: string } | { source: 'antigravity' };
      let prompt: string;
      if (sessionId === 'orca') {
        const t = await call<Extract<MacMessage, { type: 'targets' }>>({ type: 'list_targets', reqId: reqId() });
        const ws = t.targets.orca?.workspaces.find((w) => w.path.includes(arg!));
        if (!ws) throw new Error(`no workspace matching ${arg}`);
        target = { source: 'orca', workspaceId: ws.id, agent: extra! };
        prompt = extra2!;
      } else {
        target = { source: 'antigravity' };
        prompt = arg!;
      }
      out(await call({ type: 'create_session', reqId: reqId(), clientMsgId: reqId(), target, prompt }, 90_000));
      break;
    }
    case 'stop':
      out(await call({ type: 'stop_session', reqId: reqId(), sessionId: sessionId! }));
      break;
    case 'changes':
      out((await call<Extract<MacMessage, { type: 'changes' }>>({ type: 'session_changes', reqId: reqId(), sessionId: sessionId! })).changes);
      break;
    case 'change': {
      const result = await call<MacMessage>({ type: 'read_change', reqId: reqId(), sessionId: sessionId!, path: arg! });
      if (result.type === 'change_text') console.log(`[${result.format}${result.truncated ? ', truncated' : ''}]\n${result.text.slice(0, 1200)}`);
      else out(result);
      break;
    }
    case 'health': {
      // Pushed after the snapshot on hello (when the Mac has a result), and the answer to a request.
      const pushed = store.health;
      const result = await call<Extract<MacMessage, { type: 'health' }>>({ type: 'health', reqId: reqId(), ...(sessionId === 'refresh' ? { refresh: true } : {}) });
      console.log(`pushed on hello: ${pushed ? `yes (${new Date(pushed.checkedAt).toISOString()})` : 'no'}`);
      console.log(`checked ${new Date(result.checkedAt).toISOString()}`);
      for (const c of result.checks) console.log(`  ${c.level.padEnd(4)} ${c.id.padEnd(22)} ${c.label}${c.detail ? `: ${c.detail}` : ''}${c.fix && c.level !== 'ok' ? `  → ${c.fix}` : ''}`);
      break;
    }
    default:
      console.error('usage: list | send <id> <text> [--now] | wait-pending <id> | answer <id> <label> | decide <id> allow|deny | history <id>');
  }
} finally {
  client.stop();
  setTimeout(() => process.exit(0), 200);
}
