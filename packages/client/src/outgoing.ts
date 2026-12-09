/**
 * Messages the phone sent that the Mac's history does not show yet. They are on screen at once (with
 * "sending…", "queued", or a retry when they failed) and give way to the real message when the
 * agent's history has it. Pure functions here; SessionStore keeps the list.
 */
import type { Session, SessionEvent } from '@agent-relay/protocol';

export interface OutgoingImage {
  /** A local preview (data or file URI). */
  uri: string;
  width: number;
  height: number;
}

export interface OutgoingMessage {
  /** The send's clientMsgId (a retry reuses it, so the Mac never sends it twice). */
  id: string;
  sessionId: string;
  text: string;
  images: OutgoingImage[];
  /** Phone clock. */
  createdAt: number;
  /**
   * Where it goes. 'turn': the agent was idle, so it starts a turn. 'queued': it waits for the running
   * turn to end. 'steer': it joins the running turn.
   */
  placement: 'turn' | 'queued' | 'steer';
  state: 'sending' | 'sent' | 'failed';
  /** Images uploaded so far (0..1) while sending. */
  progress?: number;
  /** When the Mac accepted it (phone clock). */
  sentAt?: number;
  /** How the agent got it ('system': as a note, Antigravity without its sidecar). */
  delivery?: 'user' | 'system';
  error?: string;
}

/** How far the Mac's clock reading of an event may trail the phone's (latency, clock offset error). */
const SKEW_MS = 5_000;
/** A message that started a turn and never showed up once the agent stopped working. */
export const TURN_GIVE_UP_MS = 90_000;
/** A queued message whose session stopped working without it showing up. */
export const QUEUED_GIVE_UP_MS = 60_000;
/** Give up on any accepted message after this long. */
export const MAX_SHOWN_MS = 20 * 60_000;

/** Text as the agent's history shows it: no phone prefix or image placeholders, one space between words. */
export function normalizeText(text: string | undefined): string {
  return (text ?? '')
    .replace(/^\[From the user's phone\]\s*/, '')
    .replace(/\[Image #\d+\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function sameText(message: OutgoingMessage, event: SessionEvent): boolean {
  const sent = normalizeText(message.text);
  const shown = normalizeText(event.text);
  if (!sent) return !shown && (event.images?.length ?? 0) > 0 && message.images.length > 0;
  if (sent === shown) return true;
  // Long messages are clipped in history ("…" at the end).
  return shown.endsWith('…') && shown.length > 40 && sent.startsWith(shown.slice(0, -1).trimEnd());
}

/**
 * An event's identity inside one session's history, for remembering which events already stood for a
 * sent message. Only events with a timestamp have one: histories without timestamps (Orca chats of
 * other agents) number events by their place in a sliding window, which says nothing about identity.
 */
export const eventIdentity = (event: SessionEvent): string | undefined =>
  event.ts === undefined ? undefined : `${event.seq}|${event.ts}|${event.kind}`;

export interface Delivered {
  message: OutgoingMessage;
  event: SessionEvent;
  /** The agent's history has the message itself (same text), not just something that followed it. */
  exact: boolean;
}

/**
 * The outgoing messages the history now shows, each paired with the event that stands for it:
 *
 * - A user message with the same text, newer than the send (by the Mac's clock), is the message
 *   itself. Without timestamps only the newest user message of a window received after the Mac
 *   accepted the send can be it.
 * - A message that started a turn (the agent was idle) and was accepted also gives way to a newer
 *   user message with other text (the agent's own spelling of it), and a slash command or a system
 *   note to the first thing the agent wrote after it (those don't show as user messages).
 *
 * Messages on their way are matched before failed ones, so a failed copy left on screen does not
 * take the event of the same text sent again.
 */
export function matchDelivered(
  outgoing: readonly OutgoingMessage[],
  events: readonly SessionEvent[],
  clockOffsetMs: number,
  claimed: ReadonlySet<string>,
  /** When this history window arrived (phone clock). */
  windowAt = Number.POSITIVE_INFINITY,
): Delivered[] {
  const taken = new Set(claimed);
  const free = (event: SessionEvent) => {
    const id = eventIdentity(event);
    return id === undefined || !taken.has(id);
  };
  const take = (event: SessionEvent) => {
    const id = eventIdentity(event);
    if (id !== undefined) taken.add(id);
  };
  const matches: Delivered[] = [];
  const newest = events.reduce<SessionEvent | undefined>((last, e) => (e.kind === 'user_msg' ? e : last), undefined);
  const isNew = (message: OutgoingMessage, event: SessionEvent, slack = SKEW_MS) =>
    event.ts !== undefined
      ? event.ts >= message.createdAt + clockOffsetMs - slack
      : message.state === 'sent' && message.sentAt !== undefined && windowAt >= message.sentAt && event === newest;
  const rank = (m: OutgoingMessage) => (m.state === 'failed' ? 1 : 0);
  const ordered = [...outgoing].sort((a, b) => rank(a) - rank(b) || a.createdAt - b.createdAt);
  const left: OutgoingMessage[] = [];
  for (const message of ordered) {
    const event = events.find((e) => e.kind === 'user_msg' && free(e) && isNew(message, e) && sameText(message, e));
    if (event) {
      take(event);
      matches.push({ message, event, exact: true });
    } else left.push(message);
  }
  for (const message of left) {
    if (message.placement !== 'turn' || message.state !== 'sent') continue;
    const fresh = events.filter((e) => e.ts !== undefined && free(e) && isNew(message, e, 0));
    const user = fresh.find((e) => e.kind === 'user_msg');
    const sentAt = (message.sentAt ?? message.createdAt) + clockOffsetMs;
    const noUserMessage = message.text.trimStart().startsWith('/') || message.delivery === 'system';
    const reply = !user && noUserMessage ? fresh.find((e) => e.kind !== 'user_msg' && e.ts! >= sentAt) : undefined;
    const event = user ?? reply;
    if (!event) continue;
    take(event);
    matches.push({ message, event, exact: false });
  }
  return matches;
}

/**
 * Accepted messages that will not show up any more: the session went idle well after they were
 * accepted (a turn of their own would have recorded them by now), or they are very old. While the
 * agent works or waits on someone, a queued message is still on its way.
 */
export function expired(message: OutgoingMessage, session: Session | undefined, now: number): boolean {
  if (message.state !== 'sent') return false;
  const age = now - (message.sentAt ?? message.createdAt);
  if (age > MAX_SHOWN_MS) return true;
  if (session && session.status !== 'idle' && session.status !== 'error') return false;
  if (session?.pending) return false;
  return age > (message.placement === 'turn' ? TURN_GIVE_UP_MS : QUEUED_GIVE_UP_MS);
}
