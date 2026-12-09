/**
 * Lets a phone that kept a session's history (say, from the last time it was opened) tell the Mac
 * what it holds, so the Mac sends only what changed. Both sides hash each seq's events the same
 * way; plain JS, so it runs in the app as well as in Node.
 */

/** How many of the newest seqs a phone describes in `watch_session.have`. */
export const HAVE_MAX_SEQS = 80;

interface Seqd {
  seq: number;
}

/** cyrb53: a fast 53-bit string hash, base 36. Enough to tell whether an event changed. */
export function hash53(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** Each seq's events hashed together, in seq order. */
export function seqDigests(events: readonly Seqd[]): Map<number, string> {
  const groups = new Map<number, Seqd[]>();
  for (const event of events) {
    const list = groups.get(event.seq);
    if (list) list.push(event);
    else groups.set(event.seq, [event]);
  }
  return new Map([...groups].map(([seq, list]) => [seq, hash53(JSON.stringify(list))]));
}

/** `watch_session.have`: "seq.hash" for the newest seqs the phone holds, comma-separated. */
export function describeHistory(events: readonly Seqd[], max = HAVE_MAX_SEQS): string {
  const digests = [...seqDigests(events)];
  return digests
    .slice(-max)
    .map(([seq, hash]) => `${seq}.${hash}`)
    .join(',');
}

/** Reads `watch_session.have`; anything malformed is skipped. */
export function parseHave(have: string): Map<number, string> {
  const held = new Map<number, string>();
  for (const part of have.split(',').slice(0, HAVE_MAX_SEQS * 2)) {
    const dot = part.indexOf('.');
    const seq = Number(part.slice(0, dot));
    const hash = part.slice(dot + 1);
    if (dot > 0 && Number.isSafeInteger(seq) && /^[0-9a-z]{1,12}$/.test(hash)) held.set(seq, hash);
  }
  return held;
}

/**
 * How to bring the phone's copy up to date with the Mac's newest window (`window`: seq → digest, in
 * order, from `seqDigests`):
 * - `{from}`: send the window's events from this seq on; the phone keeps what it has before it
 *   (`from` past the last seq: nothing changed).
 * - `'reset'`: the copy does not reach the window (too old, or the history was rewritten): send
 *   the whole window and have the phone drop everything else.
 *
 * The window's first seq may be cut short by the page limit, so overlap is judged from the second.
 */
export function syncPlan(held: ReadonlyMap<number, string>, window: ReadonlyMap<number, string>): { from: number } | 'reset' {
  const seqs = [...window.keys()];
  if (seqs.length === 0) return 'reset';
  const anchor = seqs.length > 1 ? seqs[1]! : seqs[0]!;
  if (held.get(anchor) !== window.get(anchor)) return 'reset';
  let from = Number.POSITIVE_INFINITY;
  for (const seq of seqs) {
    if (seq < anchor) continue;
    if (held.get(seq) !== window.get(seq)) {
      from = seq;
      break;
    }
  }
  // Events the phone holds that are gone from the Mac's window (rewritten history) go too.
  for (const seq of held.keys()) if (seq >= anchor && !window.has(seq) && seq < from) from = seq;
  return { from: Number.isFinite(from) ? from : seqs[seqs.length - 1]! + 1 };
}
