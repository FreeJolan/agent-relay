import { describe, expect, it } from 'vitest';
import { commandCount, SseLineParser, Upstash, upstashUsage, usageSince } from './upstash';

function collect(channel: string) {
  const messages: string[] = [];
  let ready = 0;
  const parser = new SseLineParser(channel, { onReady: () => ready++, onMessage: (m) => messages.push(m) });
  return { parser, messages, ready: () => ready };
}

describe('SseLineParser', () => {
  it('reports the subscribe confirmation and messages', () => {
    const { parser, messages, ready } = collect('to:mac:m1');
    parser.push('data: subscribe,to:mac:m1,1\n\ndata: message,to:mac:m1,hello\n\n');
    expect(ready()).toBe(1);
    expect(messages).toEqual(['hello']);
  });

  it('keeps commas and colons inside the payload', () => {
    const { parser, messages } = collect('to:phone:p1');
    parser.push('data: message,to:phone:p1,{"a":1,"b":"x,y"}\n');
    expect(messages).toEqual(['{"a":1,"b":"x,y"}']);
  });

  it('reassembles lines split across chunks and CRLF endings', () => {
    const { parser, messages } = collect('c');
    parser.push('data: mess');
    parser.push('age,c,part');
    expect(messages).toEqual([]);
    parser.push('ial\r\n');
    expect(messages).toEqual(['partial']);
  });

  it('ignores other channels, comments and non-data lines', () => {
    const { parser, messages, ready } = collect('c');
    parser.push(': keepalive\nevent: x\ndata: message,other,nope\ndata: subscribe,other,1\ndata:message,c,tight\n');
    expect(ready()).toBe(0);
    expect(messages).toEqual(['tight']);
  });
});

describe('usage accounting', () => {
  it('counts commands by name, bytes and subscription messages since a snapshot', async () => {
    const realFetch = globalThis.fetch;
    const sse = 'data: subscribe,ch,1\ndata: message,ch,hello\ndata: message,ch,world\n';
    globalThis.fetch = (async (url: string) =>
      String(url).includes('/subscribe/')
        ? new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } })
        : new Response(JSON.stringify({ result: 1 }), { status: 200 })) as typeof fetch;
    try {
      const before = upstashUsage();
      const redis = new Upstash({ url: 'https://example.upstash.io', token: 't' });
      await redis.publish('ch', 'x');
      await redis.publish('ch', 'y');
      await redis.command('get', 'k');
      const received: string[] = [];
      await redis.subscribe('ch', { signal: new AbortController().signal, onMessage: (m) => received.push(m) });
      const used = usageSince(before);
      expect(received).toEqual(['hello', 'world']);
      expect(used.commands).toEqual({ PUBLISH: 2, GET: 1, SUBSCRIBE: 1 });
      expect(commandCount(used)).toBe(4);
      expect(used.sseMessages).toBe(2);
      expect(used.sseBytes).toBe(10);
      expect(used.requestBytes).toBe(JSON.stringify(['PUBLISH', 'ch', 'x']).length * 2 + JSON.stringify(['get', 'k']).length);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe('Upstash commands', () => {
  it('give up on a server that never answers instead of hanging', async () => {
    const { createServer } = await import('node:http');
    // Accepts the request and never responds, like a connection the network silently dropped.
    const server = createServer(() => {});
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    const redis = new Upstash({ url: `http://127.0.0.1:${port}`, token: 't', timeoutMs: 200 });
    const started = Date.now();
    await expect(redis.publish('c', 'x')).rejects.toThrow(/timed out/);
    expect(Date.now() - started).toBeLessThan(2_000);
    server.closeAllConnections();
    server.close();
  });
});
