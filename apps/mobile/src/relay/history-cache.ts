/**
 * The last few conversations opened, kept on the phone so they show at once the next time (even
 * after the app restarts) while the Mac sends only what changed since. Also the session's options
 * (model chips). Lives in the app's cache folder; cleared when the phone is unpaired.
 */
import { hash53, type SessionEvent, type SessionOptions } from '@agent-relay/protocol';
import { Directory, File, Paths } from 'expo-file-system';

/** Conversations kept. */
const MAX_SESSIONS = 30;
/** Newest events kept per conversation (a screenful is ~20; older pages load on scroll). */
const MAX_EVENTS = 150;

export interface CachedSession {
  history?: { events: SessionEvent[]; hasMore: boolean; stable: boolean };
  options?: SessionOptions;
}

interface Stored extends CachedSession {
  v: 1;
  sessionId: string;
  savedAt: number;
}

const folder = () => new Directory(Paths.cache, 'sessions');
const fileFor = (sessionId: string) => new File(folder(), `${hash53(sessionId)}.json`);

/** What the phone kept of a session, or null. Synchronous: a screen can show it on its first frame. */
export function readCached(sessionId: string): CachedSession | null {
  try {
    const file = fileFor(sessionId);
    if (!file.exists) return null;
    const stored = JSON.parse(file.textSync()) as Partial<Stored>;
    if (stored.v !== 1 || stored.sessionId !== sessionId) return null;
    const history = stored.history && Array.isArray(stored.history.events) ? stored.history : undefined;
    return { ...(history ? { history } : {}), ...(stored.options ? { options: stored.options } : {}) };
  } catch {
    return null;
  }
}

/** Keeps (part of) a session for next time; `undefined` parts keep what was there. */
export function writeCached(sessionId: string, update: CachedSession): void {
  try {
    const dir = folder();
    dir.create({ intermediates: true, idempotent: true });
    const previous = readCached(sessionId) ?? {};
    const history = update.history ?? previous.history;
    const stored: Stored = {
      v: 1,
      sessionId,
      savedAt: Date.now(),
      // Without stable seqs the Mac can't continue a copy: keep those only as a first frame.
      ...(history ? { history: { ...history, events: history.events.slice(-MAX_EVENTS), hasMore: history.hasMore || history.events.length > MAX_EVENTS } } : {}),
      ...((update.options ?? previous.options) ? { options: update.options ?? previous.options } : {}),
    };
    const file = fileFor(sessionId);
    if (!file.exists) file.create();
    void file.write(JSON.stringify(stored)).then(prune, () => {});
  } catch {
    // A cache: losing it only costs a slower first frame.
  }
}

/** Drops everything kept (unpairing). */
export function clearCached(): void {
  try {
    const dir = folder();
    if (dir.exists) dir.delete();
  } catch {
    // ignore
  }
}

function prune(): void {
  try {
    const files = folder()
      .list()
      .filter((entry): entry is File => entry instanceof File);
    if (files.length <= MAX_SESSIONS) return;
    files
      .sort((a, b) => (b.modificationTime ?? 0) - (a.modificationTime ?? 0))
      .slice(MAX_SESSIONS)
      .forEach((file) => file.delete());
  } catch {
    // ignore
  }
}
