import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, utimesSync, writeFileSync, existsSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { antigravityModelId, splitAntigravityModel } from './antigravity-hub';
import { stepsToEvents } from './adapters/antigravity';
import { CodexAdapter, rolloutToEvents } from './adapters/codex';
import { claudeToolDetail } from './adapters/tool-detail';
import { toModelOption } from './launch';
import { canonicalize, envelope, OrcaRuntime, payloadFingerprint } from './orca-runtime';
import { UploadStore } from './uploads';

const dir = mkdtempSync(join(tmpdir(), 'ar-controls-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('Orca runtime requests', () => {
  it('hashes fields the way Orca does: sorted keys, no undefined, no whitespace', () => {
    expect(canonicalize({ b: 1, a: { d: [1, { z: true, y: null }], c: undefined }, e: 'x' })).toBe('{"a":{"d":[1,{"y":null,"z":true}]},"b":1,"e":"x"}');
    const fields = { key: 'effort', value: 'high' };
    const expected = createHash('sha256').update('{"fields":{"key":"effort","value":"high"},"method":"agentSession.setOption","sessionId":"abc12345"}').digest('hex');
    expect(payloadFingerprint('agentSession.setOption', 'abc12345', fields)).toBe(expected);
    const env = envelope('agentSession.setOption', 'abc12345', fields, 4);
    expect(env.clientOperationId).toMatch(/^\d{13}-[0-9a-f]{32}$/);
    expect(env).toMatchObject({ sessionId: 'abc12345', expectedRuntimeFence: 4, payloadFingerprint: expected });
  });

  describe('over the unix socket', () => {
    let server: Server;
    const seen: { method: string; params: Record<string, unknown>; authToken: string }[] = [];
    const socketPath = join(dir, 'orca.sock');
    beforeAll(async () => {
      writeFileSync(join(dir, 'orca-runtime.json'), JSON.stringify({ runtimeId: 'r1', authToken: 'secret', transports: [{ kind: 'unix', endpoint: socketPath }] }));
      server = createServer((socket) => {
        socket.setEncoding('utf8');
        let buffer = '';
        socket.on('data', (chunk: string) => {
          buffer += chunk;
          const newline = buffer.indexOf('\n');
          if (newline < 0) return;
          const frame = JSON.parse(buffer.slice(0, newline)) as { id: string; method: string; params: Record<string, unknown>; authToken: string };
          seen.push(frame);
          socket.write('{"type":"keepalive"}\n');
          const result =
            frame.method === 'agentSession.history'
              ? { page: { fence: 7 } }
              : frame.method === 'agentSession.cancel'
                ? { ok: true, fence: 7, value: { cancelled: true } }
                : frame.method === 'agentSession.setOption'
                  ? { ok: false, refusal: { code: 'optionRejected', message: 'not that one' } }
                  : { ok: true, value: {} };
          socket.write(`${JSON.stringify({ id: frame.id, ok: true, result })}\n`);
        });
      });
      await new Promise<void>((resolve) => server.listen(socketPath, resolve));
    });
    afterAll(() => server.close());

    it('signs a mutation with the session fence and reads the answer past keepalives', async () => {
      const rt = new OrcaRuntime(dir);
      expect(await rt.cancel('session-1')).toBe(true);
      const cancel = seen.find((f) => f.method === 'agentSession.cancel')!;
      expect(cancel.authToken).toBe('secret');
      const env = cancel.params.envelope as { expectedRuntimeFence: number; payloadFingerprint: string };
      expect(env.expectedRuntimeFence).toBe(7);
      expect(env.payloadFingerprint).toBe(payloadFingerprint('agentSession.cancel', 'session-1', {}));
    });

    it('sends text before images and queues unless asked to steer', async () => {
      await new OrcaRuntime(dir).send('session-1', 'look', ['/tmp/a.jpg'], false);
      const send = seen.find((f) => f.method === 'agentSession.send')!;
      expect(send.params.body).toEqual({ kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'look' }, { type: 'image-ref', path: '/tmp/a.jpg' }] });
      expect(send.params.delivery).toBe('queue-if-active');
    });

    it('turns a refusal into an error', async () => {
      await expect(new OrcaRuntime(dir).setOption('session-1', 'model', 'x')).rejects.toThrow(/not that one/);
    });

    it('says Orca is not running when there is no metadata', async () => {
      await expect(new OrcaRuntime(join(dir, 'missing')).options('s')).rejects.toThrow(/not running/);
    });
  });
});

describe('uploads', () => {
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300_000, 7)]);

  it('assembles pieces in order and keeps only real images', () => {
    const store = new UploadStore(join(dir, 'uploads'));
    const a = jpeg.subarray(0, 196_608);
    const b = jpeg.subarray(196_608);
    expect(store.append('upload-001', 0, jpeg.length, a.toString('base64'), 'image/jpeg')).toBe(false);
    // A retried piece is ignored.
    expect(store.append('upload-001', 0, jpeg.length, a.toString('base64'), 'image/jpeg')).toBe(false);
    expect(() => store.append('upload-001', 999, jpeg.length, b.toString('base64'), 'image/jpeg')).toThrow();
    expect(store.append('upload-001', a.length, jpeg.length, b.toString('base64'), 'image/jpeg')).toBe(true);
    expect(store.get('upload-001')).toMatchObject({ mimeType: 'image/jpeg' });
    const fake = Buffer.from('not an image at all');
    expect(() => store.append('upload-002', 0, fake.length, fake.toString('base64'), 'image/jpeg')).toThrow();
    expect(() => store.get('upload-002')).toThrow();
    expect(() => store.append('../../etc', 0, 4, 'AAAA', 'image/jpeg')).toThrow();
  });

  it('removes old uploads', () => {
    const store = new UploadStore(join(dir, 'uploads'));
    const path = store.get('upload-001').path;
    const old = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
    utimesSync(path, old, old);
    store.sweep();
    expect(existsSync(path)).toBe(false);
  });
});

describe('models', () => {
  const models = [
    { id: 'gemini-4-neon', label: 'Gemini 4 Neon', efforts: [{ value: 'low', label: 'Low' }, { value: 'high', label: 'High' }] },
    { id: 'gemini-4-neon-pro', label: 'Gemini 4 Neon Pro' },
  ];

  it('names Antigravity models with their thinking level', () => {
    expect(antigravityModelId('gemini-4-neon', 'low')).toBe('gemini-4-neon-low');
    expect(antigravityModelId('gemini-4-neon-pro')).toBe('gemini-4-neon-pro');
    expect(splitAntigravityModel('gemini-4-neon-high', models)).toEqual({ model: 'gemini-4-neon', effort: 'high' });
    expect(splitAntigravityModel('gemini-4-neon-pro', models)).toEqual({ model: 'gemini-4-neon-pro' });
    expect(splitAntigravityModel('other-model', models)).toEqual({ model: 'other-model' });
  });

  it("reads Orca's model listing", () => {
    expect(
      toModelOption({ id: 'claude-opus-5-5', label: 'Opus 5.5', description: 'Opus 5.5 · Best for everyday tasks · $4/$20', isDefault: true, efforts: [{ value: 'high', label: 'High' }] }),
    ).toEqual({ id: 'claude-opus-5-5', label: 'Opus 5.5', description: 'Best for everyday tasks', efforts: [{ value: 'high', label: 'High' }], default: true });
    expect(toModelOption({ label: 'no id' })).toBeUndefined();
  });
});

describe('history additions', () => {
  it("shows Antigravity's reasoning", () => {
    const events = stepsToEvents('antigravity:x', [{ step_index: 2, type: 'PLANNER_RESPONSE', thinking: 'consider', content: 'done', model: 'gemini-4-neon-low' }]);
    expect(events.map((e) => e.kind)).toEqual(['thinking', 'assistant_msg']);
  });

  it('describes Claude task tools', () => {
    expect(claudeToolDetail('TaskCreate', { subject: 'Read app.js', description: 'x' })).toEqual({ kind: 'task', op: 'create', subject: 'Read app.js' });
    expect(claudeToolDetail('TaskUpdate', { taskId: '1', status: 'completed' })).toEqual({ kind: 'task', op: 'update', taskId: '1', status: 'completed' });
    expect(claudeToolDetail('TaskList', {})).toEqual({ kind: 'task', op: 'list' });
  });

  it('finds images pasted into Codex', async () => {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAEElEQVR4nGP4z8DAwMDAAAAJ/gF/v7wJuQAAAABJRU5ErkJggg==';
    const line = { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'see' }, { type: 'input_image', image_url: `data:image/png;base64,${png}` }] } };
    const events = rolloutToEvents('codex:t', [{ seq: 1, line }]);
    expect(events[0]).toMatchObject({ kind: 'user_msg', text: 'see', images: [{ id: '1.1' }] });
    const path = join(dir, 'rollout.jsonl');
    writeFileSync(path, `${JSON.stringify({ type: 'session_meta', payload: {} })}\n${JSON.stringify(line)}\n`);
    const adapter = new CodexAdapter();
    (adapter as unknown as { rolloutPath: () => string }).rolloutPath = () => path;
    const source = await adapter.imageSource('t', { id: '1.1' });
    expect('data' in source && source.mediaType).toBe('image/png');
    await expect(adapter.imageSource('t', { id: '0.0' })).rejects.toThrow();
  });
});
