import { describe, expect, it } from 'vitest';
import { missingNotes, parseChangelog, readChangelogs, releaseNotes } from './changelog.mjs';

const EN = `# Changelog

Intro text.

## 0.8.1 — 2026-12-10

- In-app release notes.

## v0.8.0 (2026-12-09)

### App
- Send images.

## 0.7.0

- Redesign.
`;

const ZH = `# 更新日志

## 0.8.1 — 2026-12-10

- 应用内更新说明。

## 0.8.0 — 2026-12-09

- 发送图片。
`;

describe('changelog', () => {
  it('splits releases on level-two version headings and keeps their Markdown', () => {
    expect(parseChangelog(EN)).toEqual([
      { version: '0.8.1', date: '2026-12-10', notes: '- In-app release notes.' },
      { version: '0.8.0', date: '2026-12-09', notes: '### App\n- Send images.' },
      { version: '0.7.0', notes: '- Redesign.' },
    ]);
  });

  it('merges both languages newest first, up to the released version', () => {
    expect(releaseNotes({ en: EN, zh: ZH }, { upTo: '0.8.0' })).toEqual([
      { version: '0.8.0', date: '2026-12-09', notes: { en: '### App\n- Send images.', zh: '- 发送图片。' } },
      { version: '0.7.0', notes: { en: '- Redesign.' } },
    ]);
    expect(releaseNotes({ en: EN, zh: ZH }, { limit: 1 }).map((r) => r.version)).toEqual(['0.8.1']);
  });

  it('says which changelog lacks a release', () => {
    expect(missingNotes('0.7.0', { en: EN, zh: ZH })).toEqual(['CHANGELOG.zh-CN.md']);
    expect(missingNotes('0.8.1', { en: EN, zh: ZH })).toEqual([]);
  });

  it("has both languages for every release in this repository's changelogs", () => {
    const notes = releaseNotes(readChangelogs(), { limit: 100 });
    expect(notes.length).toBeGreaterThan(0);
    for (const release of notes) expect(Object.keys(release.notes).sort(), release.version).toEqual(['en', 'zh']);
  });
});
