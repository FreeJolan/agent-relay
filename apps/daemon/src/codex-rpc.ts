/** A second client of the desktop app's own app-server. Never spawn a headless agent on a send. */
import { lstatSync, realpathSync, statSync } from 'node:fs';
import { createConnection } from 'node:net';
import { dirname, join } from 'node:path';
import WebSocket from 'ws';
import { LocalizedError, m } from './i18n';
import { DAEMON_VERSION } from './version';

export interface ServerEvent {
  id?: number | string;
  method: string;
  params: Record<string, unknown>;
}

interface Waiting {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

export class CodexDisconnected extends LocalizedError {
  constructor(readonly uncertain = false) {
    super(m(uncertain ? 'error.codexUnconfirmed' : 'error.codexOffline'));
  }
}

export class CodexRpc {
  readonly path: string;
  private ws?: WebSocket;
  private ready?: Promise<void>;
  private serial = 0;
  private waiting = new Map<number, Waiting>();
  onEvent?: (event: ServerEvent) => void;
  onClose?: () => void;

  constructor(root: string) {
    this.path = join(root, 'agent-relay', 'desktop.sock');
  }

  /** Codex may implement a long socket path as a symlink into a private temporary directory. */
  available(): boolean {
    try {
      const dir = lstatSync(dirname(this.path));
      const socket = statSync(this.path);
      return dir.isDirectory() && dir.uid === process.getuid?.() && !(dir.mode & 0o077) && socket.isSocket() && socket.uid === dir.uid;
    } catch {
      return false;
    }
  }

  private connect(): Promise<void> {
    if (this.ready) return this.ready;
    if (!this.available()) throw new CodexDisconnected();
    // Pass the raw path to Node so spaces and colons in CODEX_HOME survive URL parsing.
    const ws = new WebSocket('ws+unix:///desktop.sock:/rpc', {
      createConnection: () => createConnection(realpathSync(this.path)),
      perMessageDeflate: false, handshakeTimeout: 2_000,
    });
    this.ws = ws;
    this.ready = new Promise<void>((resolve, reject) => {
      ws.once('open', () => {
        this.request(ws, 'initialize', {
          clientInfo: { name: 'agent-relay', title: 'Agent Relay', version: DAEMON_VERSION },
          capabilities: { experimentalApi: true },
        }, 3_000).then(() => {
          ws.send(JSON.stringify({ method: 'initialized' }));
          resolve();
        }, (error) => {
          reject(error);
          ws.terminate();
        });
      });
      ws.on('message', (raw) => {
        if (this.ws !== ws) return;
        let message;
        try {
          message = JSON.parse(raw.toString());
        } catch {
          ws.terminate();
          return;
        }
        if (typeof message?.method === 'string') {
          this.onEvent?.(message);
          return;
        }
        const waiter = this.waiting.get(message?.id);
        if (!waiter) return;
        if (message.error) waiter.reject(new LocalizedError(m('error.codexRuntime', { detail: String(message.error.message ?? 'RPC error').slice(0, 240) })));
        else waiter.resolve(message.result);
      });
      ws.on('error', () => ws.terminate());
      ws.once('close', () => {
        reject(new CodexDisconnected());
        if (this.ws === ws) this.close();
      });
    });
    return this.ready;
  }

  private request(ws: WebSocket, method: string, params: object, timeout: number): Promise<unknown> {
    const id = ++this.serial;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new CodexDisconnected(true)), timeout);
      this.waiting.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
      ws.send(JSON.stringify({ id, method, params }));
    }).finally(() => this.waiting.delete(id));
  }

  async call<T>(method: string, params: object, timeout = 15_000): Promise<T> {
    await this.connect();
    if (this.ws?.readyState !== WebSocket.OPEN) throw new CodexDisconnected();
    return this.request(this.ws, method, params, timeout) as Promise<T>;
  }

  respond(id: number | string, result: object): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ id, result }));
  }

  close(): void {
    const ws = this.ws;
    this.ws = undefined;
    this.ready = undefined;
    for (const waiter of this.waiting.values()) waiter.reject(new CodexDisconnected(true));
    this.waiting.clear();
    ws?.terminate();
    this.onClose?.();
  }
}
