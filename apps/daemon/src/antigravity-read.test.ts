import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, describe, expect, it } from 'vitest';
import { AntigravityReadMarks, antigravityUnread, applyChange, markAntigravity, NO_MARK, parseAnnotations, parseTextProto } from './antigravity-read';

const dir = mkdtempSync(join(tmpdir(), 'ar-agread-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const T = Date.UTC(2026, 11, 11, 10, 38, 53); // whole second

describe('text protobuf', () => {
  it('reads what Antigravity writes (Go prototext, spacing varies)', () => {
    const proto = parseTextProto('title:"DNS 污染原理解析"  last_user_view_time:{seconds:1796985534  nanos:498000000}');
    expect(proto.title).toEqual(['DNS 污染原理解析']);
    expect(proto.last_user_view_time).toEqual([{ seconds: ['1796985534'], nanos: ['498000000'] }]);
  });

  it('handles escapes, lists, angle brackets, comments and separators', () => {
    const proto = parseTextProto(
      'title: "say \\"hi\\" \\x41\\101\\u00e9" # a comment\n tags: ["proactive", \'x\'] ; nested < a: 1, b { c: true } > [ext.field]: 2 str: "a" "b"',
    );
    expect(proto.title).toEqual(['say "hi" AAé']);
    expect(proto.tags).toEqual(['proactive', 'x']);
    expect(proto.nested).toEqual([{ a: ['1'], b: [{ c: ['true'] }] }]);
    expect(proto['[ext.field]']).toEqual(['2']);
    expect(proto.str).toEqual(['ab']);
  });

  it('does not read fields out of a title', () => {
    const mark = parseAnnotations('title:"marked_as_unread:true last_user_view_time:{seconds:9}"');
    expect(mark).toEqual({ viewedAt: 0, markedUnread: false, hidden: false });
  });

  it('rejects malformed input', () => {
    expect(() => parseTextProto('title:"unterminated')).toThrow();
    expect(() => parseTextProto('a:{seconds:1')).toThrow();
  });

  it('reads the marks that count', () => {
    expect(parseAnnotations('title:"x" last_user_view_time:{seconds:1796985534 nanos:498000000} marked_as_unread:true')).toEqual({
      viewedAt: 1796985534498,
      markedUnread: true,
      hidden: false,
    });
    expect(parseAnnotations('marked_as_unread:false').markedUnread).toBe(false);
    expect(parseAnnotations('archived:true').hidden).toBe(true);
    expect(parseAnnotations('tags:"proactive"').hidden).toBe(true);
    expect(parseAnnotations('tags:"proactive" tags:"proactive_acted"').hidden).toBe(false);
    expect(parseAnnotations('').viewedAt).toBe(0);
  });
});

describe("Antigravity's unread rule", () => {
  const mark = (viewedAt: number, more: Partial<{ markedUnread: boolean; hidden: boolean }> = {}) => ({ viewedAt, markedUnread: false, hidden: false, ...more });

  it('compares the whole seconds of the change with the view time', () => {
    expect(antigravityUnread(T + 900, mark(T + 500))).toBe(false); // same second, viewed after it began
    expect(antigravityUnread(T + 1_000, mark(T + 500))).toBe(true);
    expect(antigravityUnread(T, mark(T))).toBe(false);
  });

  it('counts a conversation never viewed, and one marked unread', () => {
    expect(antigravityUnread(T, undefined)).toBe(true);
    expect(antigravityUnread(0, undefined)).toBe(false);
    expect(antigravityUnread(T, mark(T + 5_000, { markedUnread: true }))).toBe(true);
  });

  it('leaves out archived ones, unacted suggestions and background work, even marked unread', () => {
    expect(antigravityUnread(T, mark(0, { hidden: true, markedUnread: true }))).toBe(false);
    expect(antigravityUnread(T, mark(0, { markedUnread: true }), true)).toBe(false);
  });

  it('applies changes as the app does: viewing keeps "marked unread", a view time never goes back', () => {
    const flagged = mark(T, { markedUnread: true });
    expect(applyChange(flagged, { viewedAt: T + 1 })).toEqual(mark(T + 1, { markedUnread: true }));
    expect(applyChange(flagged, { viewedAt: T - 1, markedUnread: false })).toEqual(mark(T));
    expect(applyChange(NO_MARK, { markedUnread: true })).toEqual(mark(0, { markedUnread: true }));
  });
});

describe('reading the marks', () => {
  const root = join(dir, 'antigravity');
  const annotations = join(root, 'annotations');
  mkdirSync(annotations, { recursive: true });
  /** Written the way Antigravity does: a new file renamed into place. */
  const write = (id: string, text: string) => {
    writeFileSync(join(dir, 'tmp.pbtxt'), text);
    renameSync(join(dir, 'tmp.pbtxt'), join(annotations, `${id}.pbtxt`));
  };

  it('reads every conversation, again only where a file changed, and which are busy', () => {
    const db = new DatabaseSync(join(root, 'conversation_summaries.db'));
    db.exec('create table conversation_summaries (conversation_id text primary key, not_fully_idle numeric not null default false)');
    db.prepare('insert into conversation_summaries values (?, ?)').run('busy', 1);
    db.prepare('insert into conversation_summaries values (?, ?)').run('a', 0);
    write('a', 'title:"A" last_user_view_time:{seconds:100 nanos:0}');
    write('b', 'title:"B" marked_as_unread:true');
    const marks = new AntigravityReadMarks(root);
    const first = marks.current()!;
    expect(first.byId.get('a')).toEqual({ viewedAt: 100_000, markedUnread: false, hidden: false });
    expect(first.byId.get('b')!.markedUnread).toBe(true);
    expect([...first.busy]).toEqual(['busy']);
    expect(marks.current()!.byId.get('a')).toBe(first.byId.get('a')); // unchanged: not parsed again

    write('a', 'title:"A" last_user_view_time:{seconds:200 nanos:0}');
    db.prepare('update conversation_summaries set not_fully_idle = 0').run();
    db.close();
    const second = marks.current()!;
    expect(second.byId.get('a')!.viewedAt).toBe(200_000);
    expect(second.byId.get('b')).toBe(first.byId.get('b'));
    expect(second.busy.size).toBe(0);
    expect(second.changedAt.get('a')).toBeGreaterThan(0);
  });

  it("shows a mark at once, until Antigravity's file changes; undone when it was refused", () => {
    write('c', 'title:"C"');
    const marks = new AntigravityReadMarks(root);
    marks.current();
    marks.expect('c', { viewedAt: 5_000, markedUnread: false });
    expect(marks.current()!.byId.get('c')).toEqual({ viewedAt: 5_000, markedUnread: false, hidden: false });
    // Antigravity wrote what it took (here: something else won).
    write('c', 'title:"C" marked_as_unread:true');
    expect(marks.current()!.byId.get('c')!.markedUnread).toBe(true);

    // Never viewed: no file until Antigravity writes one.
    const undo = marks.expect('new', { markedUnread: true });
    expect(marks.current()!.byId.get('new')!.markedUnread).toBe(true);
    undo();
    expect(marks.current()!.byId.has('new')).toBe(false);
  });

  it('keeps what a file said while it is empty, and has nothing without the folder', () => {
    write('d', 'last_user_view_time:{seconds:300}');
    const marks = new AntigravityReadMarks(root);
    expect(marks.current()!.byId.get('d')!.viewedAt).toBe(300_000);
    write('d', '');
    expect(marks.current()!.byId.get('d')!.viewedAt).toBe(300_000);
    expect(new AntigravityReadMarks(join(dir, 'missing')).current()).toBeUndefined();
  });
});

describe('marking through the app', () => {
  let server: Server;
  const calls: unknown[] = [];
  const hub = async (status: number, body: string) => {
    server = createServer((req, res) => {
      let data = '';
      req.on('data', (chunk: Buffer) => (data += chunk.toString()));
      req.on('end', () => {
        calls.push({ url: req.url, csrf: req.headers['x-codeium-csrf-token'], body: JSON.parse(data) as unknown });
        res.writeHead(status, { 'Content-Type': 'application/json' }).end(body);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return { httpPort: (server.address() as AddressInfo).port, csrfToken: 'tok' };
  };
  const close = () => new Promise((resolve) => server.close(resolve));

  it('sends what the app sends for a view, "Mark as read" and "Mark as unread"', async () => {
    const h = await hub(200, '{}');
    await markAntigravity(['id-1'], { viewedAt: T }, h);
    await markAntigravity(['id-1'], { viewedAt: T, markedUnread: false }, h);
    await markAntigravity(['id-1'], { markedUnread: true }, h);
    await close();
    expect(calls).toEqual([
      {
        url: '/exa.language_server_pb.LanguageServerService/UpdateConversationAnnotations',
        csrf: 'tok',
        body: { cascadeIds: ['id-1'], annotations: { lastUserViewTime: '2026-12-11T10:38:53.000Z' }, mergeAnnotations: true },
      },
      expect.objectContaining({ body: { cascadeIds: ['id-1'], annotations: { markedAsUnread: false, lastUserViewTime: '2026-12-11T10:38:53.000Z' }, mergeAnnotations: true } }),
      expect.objectContaining({ body: { cascadeIds: ['id-1'], annotations: { markedAsUnread: true }, mergeAnnotations: true } }),
    ]);
  });

  it('tells a closed or failing app, a missing conversation and a refusal apart', async () => {
    await expect(markAntigravity(['x'], { markedUnread: true }, null)).rejects.toMatchObject({ reason: 'unavailable' });
    const gone = await hub(404, '{"code":"not_found","message":"trajectory x not found on disk"}');
    await expect(markAntigravity(['x'], { markedUnread: true }, gone)).rejects.toMatchObject({ reason: 'not_found' });
    await close();
    const refused = await hub(400, '{"code":"invalid_argument"}');
    await expect(markAntigravity(['x'], { markedUnread: true }, refused)).rejects.toMatchObject({ reason: 'failed' });
    await close();
    // Its own failure (5xx): worth another try later.
    const broken = await hub(503, '{"code":"unavailable"}');
    await expect(markAntigravity(['x'], { markedUnread: true }, broken)).rejects.toMatchObject({ reason: 'failing' });
    await close();
    // Nothing listening there any more.
    await expect(markAntigravity(['x'], { markedUnread: true }, broken)).rejects.toMatchObject({ reason: 'unavailable' });
  });
});
