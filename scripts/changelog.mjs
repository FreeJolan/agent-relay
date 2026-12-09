// Reads the release notes in CHANGELOG.md (English) and CHANGELOG.zh-CN.md (Chinese). Each release
// is a `## 0.8.1 — 2026-12-09` section; its body is Markdown. The app shows these notes before an
// update (via dl/latest.json), and the GitHub release uses the English ones.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const CHANGELOGS = { en: 'CHANGELOG.md', zh: 'CHANGELOG.zh-CN.md' };

const HEADING = /^##\s+v?(\d+\.\d+\.\d+)\b(?:[^\d\n]*(\d{4}-\d{2}-\d{2}))?.*$/;

/** The releases in one changelog, in file order: `{version, date?, notes}`. */
export function parseChangelog(text) {
  const releases = [];
  let current = null;
  for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
    const heading = line.match(HEADING);
    if (heading) {
      current = { version: heading[1], ...(heading[2] ? { date: heading[2] } : {}), lines: [] };
      releases.push(current);
    } else if (/^#{1,2}\s/.test(line)) {
      current = null; // another top-level section ends the release
    } else if (current) {
      current.lines.push(line);
    }
  }
  return releases.map(({ lines, ...release }) => ({ ...release, notes: lines.join('\n').trim() }));
}

/** Compares "1.2.3" versions. */
export function compareVersions(a, b) {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

/**
 * Both languages merged per version, newest first, up to `upTo` (the released version) and at most
 * `limit` releases: `{version, date?, notes: {en?, zh?}}`.
 */
export function releaseNotes({ en = '', zh = '' }, { upTo, limit = 12 } = {}) {
  const byVersion = new Map();
  for (const [locale, text] of Object.entries({ en, zh })) {
    for (const release of parseChangelog(text)) {
      if (!release.notes) continue;
      const entry = byVersion.get(release.version) ?? { version: release.version, notes: {} };
      if (release.date && !entry.date) entry.date = release.date;
      entry.notes[locale] = release.notes;
      byVersion.set(release.version, entry);
    }
  }
  return [...byVersion.values()]
    .filter((release) => !upTo || compareVersions(release.version, upTo) <= 0)
    .sort((a, b) => compareVersions(b.version, a.version))
    .slice(0, limit);
}

/** Reads both changelogs from the repository (missing files count as empty). */
export function readChangelogs(root = ROOT) {
  const read = (name) => (existsSync(join(root, name)) ? readFileSync(join(root, name), 'utf8') : '');
  return { en: read(CHANGELOGS.en), zh: read(CHANGELOGS.zh) };
}

/** The changelog files that have no notes for `version`. */
export function missingNotes(version, changelogs = readChangelogs()) {
  return Object.entries(CHANGELOGS)
    .filter(([locale]) => !parseChangelog(changelogs[locale]).some((r) => r.version === version && r.notes))
    .map(([, file]) => file);
}

// `node scripts/changelog.mjs 0.8.1 [en|zh]` prints that release's notes (the release workflow
// uses it for the GitHub release).
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [version, locale = 'en'] = process.argv.slice(2);
  const release = parseChangelog(readChangelogs()[locale] ?? '').find((r) => r.version === version?.replace(/^v/, ''));
  if (!release?.notes) {
    console.error(`No ${locale} notes for ${version} in ${CHANGELOGS[locale] ?? '?'}`);
    process.exit(1);
  }
  console.log(release.notes);
}
