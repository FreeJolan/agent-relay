/**
 * The release manifest the app checks for updates (`latest.json` next to the downloads, written by
 * apps/relay/scripts/fetch-downloads.mjs). Pure, so it can be tested without React Native.
 */

export interface ReleaseManifest {
  /** Semver of the release, without the leading "v". */
  version: string;
  publishedAt?: string;
  /** Release notes page. */
  notesUrl?: string;
  android?: { url: string; size?: number; sha256?: string };
  /** Where iOS users get the release (TestFlight or the App Store). */
  ios?: { url: string };
}

export type UpdatePlatform = 'android' | 'ios';

const VERSION = /^\d+\.\d+\.\d+$/;

function isHttpsUrl(value: unknown): value is string {
  return typeof value === 'string' && /^https:\/\/[^\s]+$/.test(value);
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
  if (android && isHttpsUrl(android.url)) {
    manifest.android = { url: android.url };
    if (typeof android.size === 'number') manifest.android.size = android.size;
    if (typeof android.sha256 === 'string') manifest.android.sha256 = android.sha256;
  }
  const ios = raw.ios as Record<string, unknown> | undefined;
  if (ios && isHttpsUrl(ios.url)) manifest.ios = { url: ios.url };
  return manifest;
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
