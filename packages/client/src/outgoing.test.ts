import { describe, expect, it } from 'vitest';
import type { Session, SessionEvent } from '@agent-relay/protocol';
import { expired, matchDelivered, normalizeText, QUEUED_GIVE_UP_MS, TURN_GIVE_UP_MS, type OutgoingMessage } from './outgoing';
import { SessionStore } from './store';

const msg = (over: Partial<OutgoingMessage> = {}): OutgoingMessage => ({
  id: 'm1',
  sessionId: 'orca:a',
  text: 'run the tests',
  images: [],
  createdAt: 100_000,
  placement: 'turn',
  state: 'sent',
  sentAt: 101_000,
  ...over,
});
const ev = (seq: number, kind: SessionEvent['kind'], text?: string, ts?: number): SessionEvent => ({
  sessionId: 'orca:a',
  seq,
  kind,
  ...(text !== undefined ? { text } : {}),
  ...(ts !== undefined ? { ts } : {}),
});
const session = (status: Session['status']): Session => ({ id: 'orca:a', source: 'orca', agent: 'claude', surface: 'chat', title: 'a', status, lastActivityAt: 1 });

describe('matchDelivered', () => {
  it('pairs a message with the newer user message of the same text', () => {
    const old = ev(1, 'user_msg', 'run the tests', 1_000);
    const mine = ev(5, 'user_msg', 'run  the\ntests', 102_000);
    const matches = matchDelivered([msg()], [old, ev(2, 'assistant_msg', 'ok', 2_000), mine], 0, new Set());
    expect(matches.map((m) => m.event)).toEqual([mine]);
  });

  it('allows for the Mac clock and ignores events already taken', () => {
    // The Mac is 60 s ahead of the phone.
    const mine = ev(5, 'user_msg', 'run the tests', 160_500);
    expect(matchDelivered([msg()], [mine], 60_000, new Set())).toHaveLength(1);
    expect(matchDelivered([msg()], [mine], 60_000, new Set(['5|160500|user_msg']))).toHaveLength(0);
    // Two sends of the same text take one event each, oldest first.
    const second = ev(9, 'user_msg', 'run the tests', 161_000);
    const pairs = matchDelivered([msg({ id: 'b', createdAt: 100_500 }), msg({ id: 'a' })], [mine, second], 60_000, new Set());
    expect(pairs.map((p) => `${p.message.id}:${p.event.seq}`)).toEqual(['a:5', 'b:9']);
  });

  it('matches clipped, prefixed and image-only messages', () => {
    const long = 'x'.repeat(5_000);
    expect(matchDelivered([msg({ text: long })], [ev(5, 'user_msg', `${'x'.repeat(3_999)}…`, 102_000)], 0, new Set())).toHaveLength(1);
    expect(matchDelivered([msg({ text: 'hi' })], [ev(5, 'user_msg', "[From the user's phone] hi", 102_000)], 0, new Set())).toHaveLength(1);
    const picture = { ...ev(5, 'user_msg', '[Image #1]', 102_000), images: [{ id: '0.1' }] };
    expect(matchDelivered([msg({ text: '', images: [{ uri: 'data:', width: 1, height: 1 }] })], [picture], 0, new Set())).toHaveLength(1);
    expect(normalizeText('look [Image #1]  here')).toBe('look here');
  });

  it("takes a turn's first new event once accepted when the text differs (slash commands)", () => {
    const reply = ev(6, 'assistant_msg', 'Compacted.', 101_500);
    expect(matchDelivered([msg({ text: '/compact', state: 'sending' })], [reply], 0, new Set())).toHaveLength(0);
    expect(matchDelivered([msg({ text: '/compact' })], [reply], 0, new Set())).toEqual([expect.objectContaining({ exact: false })]);
    // Plain text waits for its own user message: an answer on the desktop is not it.
    expect(matchDelivered([msg()], [reply], 0, new Set())).toHaveLength(0);
    // The agent's own spelling of a message that started a turn.
    expect(matchDelivered([msg()], [ev(6, 'user_msg', 'Run the tests please', 101_500)], 0, new Set())).toHaveLength(1);
    // A queued message only gives way to its own text: the running turn keeps writing meanwhile.
    expect(matchDelivered([msg({ text: '/compact', placement: 'queued' })], [reply], 0, new Set())).toHaveLength(0);
    // Events older than the send are the previous turn's.
    expect(matchDelivered([msg({ text: '/compact' })], [ev(4, 'assistant_msg', 'done', 99_000)], 0, new Set())).toHaveLength(0);
  });

  it('matches a message on its way before a failed copy of the same text', () => {
    const failed = msg({ id: 'old', state: 'failed', createdAt: 99_000, sentAt: undefined });
    const resent = msg({ id: 'new', placement: 'queued' });
    const pairs = matchDelivered([failed, resent], [ev(5, 'user_msg', 'run the tests', 102_000)], 0, new Set());
    expect(pairs.map((p) => p.message.id)).toEqual(['new']);
  });

  it('without timestamps, takes only the newest user message of a window that came after the send was accepted', () => {
    // Orca chats of other agents: seq is a place in the window, no ts.
    const events = [ev(10, 'user_msg', 'yes'), ev(11, 'assistant_msg', 'ok'), ev(12, 'user_msg', 'yes')];
    expect(matchDelivered([msg({ text: 'yes', state: 'sending', sentAt: undefined })], events, 0, new Set(), 200_000)).toHaveLength(0);
    expect(matchDelivered([msg({ text: 'yes' })], events, 0, new Set(), 100_000)).toHaveLength(0);
    const [pair] = matchDelivered([msg({ text: 'yes' })], events, 0, new Set(['12||user_msg']), 102_000);
    expect(pair?.event.seq).toBe(12);
  });
});

describe('expired', () => {
  it('gives up on accepted messages once the session is quiet for long enough', () => {
    const sent = msg({ sentAt: 0 });
    expect(expired(sent, session('running'), TURN_GIVE_UP_MS + 1)).toBe(false);
    expect(expired(sent, session('idle'), TURN_GIVE_UP_MS - 1)).toBe(false);
    expect(expired(sent, session('idle'), TURN_GIVE_UP_MS + 1)).toBe(true);
    expect(expired(msg({ sentAt: 0, placement: 'queued' }), session('idle'), QUEUED_GIVE_UP_MS + 1)).toBe(true);
    expect(expired(msg({ state: 'failed' }), session('idle'), 10 * TURN_GIVE_UP_MS)).toBe(false);
    // Waiting on an approval or an answer: a queued message is still on its way.
    expect(expired(msg({ sentAt: 0, placement: 'queued' }), session('needs_approval'), QUEUED_GIVE_UP_MS + 1)).toBe(false);
  });
});

describe('SessionStore outgoing messages', () => {
  it('drops a message when its history arrives and reports the event', () => {
    const delivered: string[] = [];
    const store = new SessionStore();
    store.setDeliveredListener(({ message, event, exact }) => delivered.push(`${message.id}:${event.seq}:${exact}`));
    store.addOutgoing(msg({ state: 'sending', sentAt: undefined }));
    expect(store.outgoing('orca:a')).toHaveLength(1);
    // History shows it before the Mac's answer to the send arrives.
    store.apply({ type: 'history', sessionId: 'orca:a', events: [ev(5, 'user_msg', 'run the tests', 102_000)], stable: true });
    expect(store.outgoing('orca:a')).toHaveLength(0);
    expect(delivered).toEqual(['m1:5:true']);
  });

  it('keeps failed messages and lets them go when asked', () => {
    const store = new SessionStore();
    store.addOutgoing(msg({ state: 'sending' }));
    store.updateOutgoing('m1', { state: 'failed', error: 'Orca is not running', sentAt: undefined });
    expect(store.outgoing('orca:a')[0]).toMatchObject({ state: 'failed', error: 'Orca is not running' });
    expect(store.outgoing('orca:a')[0]!.sentAt).toBeUndefined();
    store.tick(10 * 60_000);
    expect(store.outgoing('orca:a')).toHaveLength(1);
    expect(store.removeOutgoing('m1')?.text).toBe('run the tests');
    expect(store.outgoing('orca:a')).toHaveLength(0);
  });
});

describe('SessionStore local changes', () => {
  const s = (over: Partial<Session> = {}): Session => ({ ...session('idle'), unread: true, ...over });

  it('shows a change until the Mac agrees, and takes it back on failure', () => {
    const store = new SessionStore();
    store.apply({ type: 'sessions', rev: 1, sessions: [s()], errors: [] });
    store.setLocal('orca:a', { unread: false, title: 'Renamed' }, 15_000, 0);
    expect(store.get('orca:a')).toMatchObject({ title: 'Renamed' });
    expect(store.get('orca:a')!.unread).toBeUndefined();
    expect(store.list()[0]).toBe(store.get('orca:a'));
    store.dropLocal('orca:a', 'title');
    expect(store.get('orca:a')!.title).toBe('a');
    expect(store.get('orca:a')!.unread).toBeUndefined();
    // The Mac agrees: the change is forgotten, later news shows as is.
    store.apply({ type: 'sessions_patch', baseRev: 1, rev: 2, upserts: [s({ unread: undefined })], removed: [], errors: [] });
    store.apply({ type: 'sessions_patch', baseRev: 2, rev: 3, upserts: [s()], removed: [], errors: [] });
    expect(store.get('orca:a')!.unread).toBe(true);
  });

  it('shows a stopped turn as idle until the list says it stopped, then expires', () => {
    const store = new SessionStore();
    store.apply({ type: 'sessions', rev: 1, sessions: [s({ status: 'running' })], errors: [] });
    store.setLocal('orca:a', { status: 'idle' }, 15_000, 0);
    expect(store.get('orca:a')!.status).toBe('idle');
    store.tick(16_000);
    expect(store.get('orca:a')!.status).toBe('running');
  });
});
