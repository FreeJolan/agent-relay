/**
 * The release manifest the app checks for updates (`latest.json` next to the downloads, written by
 * apps/relay/scripts/fetch-downloads.mjs). Pure, so it can be tested without React Native.
 */

export type NotesLocale = 'en' | 'zh';

/** One release's notes (Markdown) from the changelog, in the languages it was written in. */
export interface ReleaseNotes {
  version: string;
  /** YYYY-MM-DD */
  date?: string;
  notes: Partial<Record<NotesLocale, string>>;
}

export interface ReleaseManifest {
  /** Semver of the release, without the leading "v". */
  version: string;
  publishedAt?: string;
  /** Release notes page. */
  notesUrl?: string;
  /** Notes of this and recent earlier releases, newest first. */
  releases?: ReleaseNotes[];
  android?: { url: string; mirrors?: string[]; size?: number; sha256?: string };
  /** Where iOS users get the release (TestFlight or the App Store). */
  ios?: { url: string };
}

export type UpdatePlatform = 'android' | 'ios';

const VERSION = /^\d+\.\d+\.\d+$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_RELEASES = 30;
const MAX_NOTES_CHARS = 8_000;

function isHttpsUrl(value: unknown): value is string {
  if (typeof value !== 'string' || !/^https:\/\/[^\s]+$/.test(value)) return false;
  try {
    const url = new URL(value);
    return !!url.hostname && !url.username && !url.password && !url.hash;
  } catch {
    return false;
  }
}

/** Validates a downloaded manifest. Anything unexpected is dropped rather than trusted. */
export function parseManifest(value: unknown): ReleaseManifest | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.version !== 'string' || !VERSION.test(raw.version)) return null;
  const manifest: ReleaseManifest = { version: raw.version };
  if (typeof raw.publishedAt === 'string') manifest.publishedAt = raw.publishedAt;
  if (isHttpsUrl(raw.notesUrl)) manifest.notesUrl = raw.notesUrl;
  const android = raw.android as Record<string, unknown> | undefined;
  const hash = android?.sha256;
  const validHash = typeof hash === 'string' && /^[a-f0-9]{64}$/i.test(hash);
  if (android && isHttpsUrl(android.url) && (hash === undefined || validHash)) {
    manifest.android = { url: android.url };
    if (typeof android.size === 'number' && Number.isSafeInteger(android.size) && android.size > 0) manifest.android.size = android.size;
    if (validHash) manifest.android.sha256 = hash.toLowerCase();
    // Probe only URLs from the update manifest, and only for a verifiable file.
    if (manifest.android.size && manifest.android.sha256 && Array.isArray(android.mirrors)) {
      const mirrors = new Set(android.mirrors.slice(0, 8).filter(isHttpsUrl));
      mirrors.delete(android.url);
      if (mirrors.size) manifest.android.mirrors = [...mirrors].slice(0, 2);
    }
  }
  const ios = raw.ios as Record<string, unknown> | undefined;
  if (ios && isHttpsUrl(ios.url)) manifest.ios = { url: ios.url };
  const releases = parseReleases(raw.releases);
  if (releases.length) manifest.releases = releases;
  return manifest;
}

function parseReleases(value: unknown): ReleaseNotes[] {
  if (!Array.isArray(value)) return [];
  const releases: ReleaseNotes[] = [];
  for (const item of value.slice(0, MAX_RELEASES)) {
    if (!item || typeof item !== 'object') continue;
    const raw = item as Record<string, unknown>;
    if (typeof raw.version !== 'string' || !VERSION.test(raw.version)) continue;
    const notes: ReleaseNotes['notes'] = {};
    const rawNotes = (raw.notes ?? {}) as Record<string, unknown>;
    for (const locale of ['en', 'zh'] as const) {
      const text = rawNotes[locale];
      if (typeof text === 'string' && text.trim()) notes[locale] = text.slice(0, MAX_NOTES_CHARS);
    }
    if (!notes.en && !notes.zh) continue;
    releases.push({ version: raw.version, ...(typeof raw.date === 'string' && DATE.test(raw.date) ? { date: raw.date } : {}), notes });
  }
  return releases.sort((a, b) => compareVersions(b.version, a.version));
}

/** A release's notes in the app's language, or the other one when it only has that. */
export function notesText(release: ReleaseNotes, locale: NotesLocale): string {
  return release.notes[locale] ?? release.notes.en ?? release.notes.zh ?? '';
}

/** The releases after `from` up to and including `to` (default: all of them), newest first. */
export function releasesBetween(releases: readonly ReleaseNotes[] | undefined, from: string, to?: string): ReleaseNotes[] {
  return (releases ?? []).filter((r) => compareVersions(r.version, from) > 0 && (!to || compareVersions(r.version, to) <= 0));
}

/**
 * What to say after the app was updated, given the version that last ran (`null` when no version
 * was recorded: a new install, or an update from 0.8.0 or older, told apart by `paired`).
 * Returns the version that was running before, or `null` for nothing to say.
 */
export function updatedFrom(lastSeen: string | null, current: string, paired: boolean): string | null {
  if (lastSeen === null) return paired ? '0.0.0' : null;
  return compareVersions(current, lastSeen) > 0 ? lastSeen : null;
}

/** Compares "1.2.3" versions; anything that isn't one sorts first. */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => (VERSION.test(v) ? v.split('.').map(Number) : [-1, -1, -1]);
  const [x, y] = [parse(a), parse(b)];
  for (let i = 0; i < 3; i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** The release to offer on this platform, or null when there is nothing newer to install. */
export function availableUpdate(manifest: ReleaseManifest, platform: UpdatePlatform, current: string): ReleaseManifest | null {
  if (compareVersions(manifest.version, current) <= 0) return null;
  if (platform === 'android' && !manifest.android) return null;
  // iOS builds reach TestFlight separately from the APK; only an iOS entry says one exists.
  if (platform === 'ios' && !manifest.ios) return null;
  return manifest;
}

/** The next byte range to fetch (inclusive), or null when `done` bytes complete the file. */
export function nextRange(done: number, total: number, chunk: number): { start: number; end: number } | null {
  if (done >= total) return null;
  return { start: done, end: Math.min(done + chunk, total) - 1 };
}

/** How long to wait between automatic checks. */
export const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
