/**
 * Usage probe: behaves like the app left open on one session for a while and counts what
 * reached the phone. Compare with the daemon's `polling_stopped` line (its Upstash commands)
 * and the relay's `conn_closed` lines (`vercel logs`), and with Upstash's own counter
 * (INFO total_commands_processed, summed over the replicas) before and after.
 *
 *   npx tsx tools/probes/src/usage.ts [minutes=20] [sessionId]
 *
 * Without a session id it watches the running session with the newest activity. Read-only:
 * it never sends a message or answers anything.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RelayClient, SessionStore, type PairedMachine } from '@agent-relay/client';
import { stateDir } from './state';

const minutes = Number(process.argv[2] ?? 20);
const machine = JSON.parse(readFileSync(join(stateDir, 'machine.json'), 'utf8')) as PairedMachine;
const store = new SessionStore();
const received: Record<string, number> = {};
let bytes = 0;
let connects = 0;
let watching: string | undefined = process.argv[3];

const client = new RelayClient({
  machine,
  app: 'usage-probe',
  version: '0',
  onStatus: (info) => {
    if (info.status === 'online') connects += 1;
  },
  onMessage: (m) => {
    received[m.type] = (received[m.type] ?? 0) + 1;
    bytes += JSON.stringify(m).length;
    store.apply(m);
    if (m.type === 'sessions' && !watching) {
      const running = store.list().filter((s) => s.status === 'running' && !s.noHistory);
      watching = running.sort((a, b) => b.lastActivityAt - a.lastActivityAt)[0]?.id ?? store.list()[0]?.id;
      if (watching) {
        console.log(`watching ${watching} (${store.get(watching)?.title})`);
        client.watch(watching);
      }
    }
  },
});

const started = Date.now();
if (watching) client.watch(watching);
client.start();
await new Promise((resolve) => setTimeout(resolve, minutes * 60_000));
client.stop();
const summary = {
  minutes,
  connectsOnline: connects,
  receivedByType: received,
  receivedTotal: Object.values(received).reduce((a, b) => a + b, 0),
  kbReceived: Math.round(bytes / 1024),
  seconds: Math.round((Date.now() - started) / 1000),
};
console.log(JSON.stringify(summary, null, 2));
setTimeout(() => process.exit(0), 500);
