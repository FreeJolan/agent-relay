import { statSync } from 'node:fs';
import type { Session, SessionEvent, SessionSource } from '@agent-relay/protocol';
import type { Locale } from '../i18n';

export interface ReadOptions {
  /** Newest entries to return. */
  limit: number;
  /** Only entries older than this seq (stable sources only). */
  before?: number;
  /** Language for labels the adapter writes itself ("Submit plan", "[image]"…); default English. */
  locale?: Locale;
}

export interface HistoryPage {
  events: SessionEvent[];
  hasMore: boolean;
  /** seq values are stable across reads (pages can be merged). */
  stable: boolean;
}

/** Read-only view of one agent host on this Mac. */
export interface Adapter {
  readonly source: SessionSource;
  /** Whether the host is installed / reachable on this Mac. */
  available(): Promise<boolean>;
  listSessions(): Promise<Session[]>;
  /**
   * Cheap fingerprint of the source's on-disk state (file stats only). While it
   * is unchanged the registry reuses the last list instead of calling
   * listSessions(), which matters for Orca: every CLI call starts an Electron
   * helper process.
   */
  changeToken?(): string;
  /** Lower bound between two listSessions() calls, even when the token changes. */
  readonly minListIntervalMs?: number;
  /** Newest history entries, oldest first. `nativeId` is the part after `<source>:`. */
  readSession(nativeId: string, options: ReadOptions): Promise<HistoryPage>;
  /** Cheap signal that a session's history changed (file stat), when available. */
  historyToken?(nativeId: string): string | undefined;
}

export const MAX_EVENT_TEXT = 4_000;
export const MAX_SUMMARY = 200;

export function clip(text: string | undefined, max: number): string | undefined {
  if (!text) return undefined;
  const flat = text.trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** `mtime:size` of each path ('-' when missing). Never throws. */
export function statToken(paths: string[]): string {
  return paths
    .map((path) => {
      try {
        const st = statSync(path);
        return `${st.mtimeMs}:${st.size}`;
      } catch {
        return '-';
      }
    })
    .join('|');
}

/**
 * How to open another app's SQLite database read-only. `immutable=1` never takes a lock the app
 * could wait on, but SQLite then skips the `-wal` file, which hides rows the app has not
 * checkpointed yet (new Orca sessions, new Antigravity conversations). While the WAL has data, open
 * it as a normal reader instead (WAL readers never block the writer).
 */
export function readOnlyDbUri(dbPath: string): string {
  let walSize = 0;
  try {
    walSize = statSync(`${dbPath}-wal`).size;
  } catch {
    // no WAL file
  }
  return walSize > 0 ? `file:${dbPath}?mode=ro` : `file:${dbPath}?mode=ro&immutable=1`;
}
