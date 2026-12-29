import { describe, expect, it } from 'vitest';
import { availableUpdate, compareVersions, nextRange, notesText, parseManifest, releasesBetween, updatedFrom } from './manifest';

const apk = { url: 'https://example.com/dl/agent-relay-0.7.0.apk', size: 1000 };

describe('release manifest', () => {
  it('parses a manifest and drops what it does not trust', () => {
    expect(parseManifest({ version: '0.7.0', android: apk, ios: { url: 'itms-beta://x' }, notesUrl: 'http://x' })).toEqual({
      version: '0.7.0',
      android: apk,
    });
    expect(parseManifest({ version: 'v0.7.0' })).toBeNull();
    expect(parseManifest({ version: '0.7.0', android: { url: 'http://example.com/a.apk' } })).toEqual({ version: '0.7.0' });
    expect(parseManifest('0.7.0')).toBeNull();
    expect(parseManifest(null)).toBeNull();
  });

  it('compares versions numerically', () => {
    expect(compareVersions('0.10.0', '0.9.9')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
    expect(compareVersions('0.6.0', '0.6.1')).toBeLessThan(0);
    expect(compareVersions('x', '0.0.1')).toBeLessThan(0);
  });

  it('offers only newer releases the platform can install', () => {
    const manifest = { version: '0.7.0', android: apk };
    expect(availableUpdate(manifest, 'android', '0.6.0')).toBe(manifest);
    expect(availableUpdate(manifest, 'android', '0.7.0')).toBeNull();
    expect(availableUpdate({ version: '0.7.0' }, 'android', '0.6.0')).toBeNull();
    expect(availableUpdate({ version: '0.7.0', android: apk }, 'ios', '0.6.0')).toBeNull();
    const ios = { version: '0.7.0', ios: { url: 'https://testflight.apple.com/join/x' } };
    expect(availableUpdate(ios, 'ios', '0.6.0')).toBe(ios);
  });

  it('splits a download into ranges and resumes from what is there', () => {
    expect(nextRange(0, 10, 4)).toEqual({ start: 0, end: 3 });
    expect(nextRange(8, 10, 4)).toEqual({ start: 8, end: 9 });
    expect(nextRange(10, 10, 4)).toBeNull();
  });

  it('reads release notes and keeps only well-formed ones, newest first', () => {
    const manifest = parseManifest({
      version: '0.8.1',
      releases: [
        { version: '0.8.0', date: '2026-12-09', notes: { en: '- Images', zh: '- 图片', fr: 'x' } },
        { version: '0.8.1', date: 'yesterday', notes: { zh: '- 更新日志' } },
        { version: '0.7', notes: { en: 'bad version' } },
        { version: '0.6.0', notes: { en: '   ' } },
        'nonsense',
      ],
    });
    expect(manifest?.releases).toEqual([
      { version: '0.8.1', notes: { zh: '- 更新日志' } },
      { version: '0.8.0', date: '2026-12-09', notes: { en: '- Images', zh: '- 图片' } },
    ]);
    expect(notesText(manifest!.releases![0]!, 'en')).toBe('- 更新日志');
    expect(notesText(manifest!.releases![1]!, 'zh')).toBe('- 图片');
    expect(parseManifest({ version: '0.8.1', releases: 'x' })?.releases).toBeUndefined();
  });

  it('picks the releases since the installed version', () => {
    const releases = ['0.8.2', '0.8.1', '0.8.0', '0.7.0'].map((version) => ({ version, notes: { en: version } }));
    expect(releasesBetween(releases, '0.8.0').map((r) => r.version)).toEqual(['0.8.2', '0.8.1']);
    expect(releasesBetween(releases, '0.7.0', '0.8.1').map((r) => r.version)).toEqual(['0.8.1', '0.8.0']);
    expect(releasesBetween(undefined, '0.7.0')).toEqual([]);
  });

  it('tells an update from a new install', () => {
    expect(updatedFrom('0.8.1', '0.8.2', true)).toBe('0.8.1');
    expect(updatedFrom('0.8.2', '0.8.2', true)).toBeNull();
    // Nothing recorded: 0.8.0 and older did not record the version; a fresh install is not paired yet.
    expect(updatedFrom(null, '0.8.1', true)).toBe('0.0.0');
    expect(updatedFrom(null, '0.8.1', false)).toBeNull();
  });
});

describe('Android mirrors', () => {
  const hash = 'a'.repeat(64);
  const mirror = 'https://mirror.example.com/dl/app.apk';
  const android = { ...apk, sha256: hash, mirrors: [mirror] };

  it('keeps distinct HTTPS mirrors and drops credentials, broken URLs and excess probes', () => {
    const mirrors = [apk.url, 'http://bad/apk', mirror, 'https://a:b@example.org/x', mirror, 'https://[', 'https://m2/a', 'https://m3/a'];
    expect(parseManifest({ version: '0.10.0', android: { ...android, mirrors } })?.android).toEqual({
      ...android, mirrors: [mirror, 'https://m2/a'],
    });
  });

  it('uses only the original URL for legacy manifests and rejects a malformed checksum', () => {
    const parse = (patch: object) => parseManifest({ version: '0.10.0', android: { ...android, ...patch } })?.android;
    expect(parse({ sha256: undefined })).toEqual(apk);
    expect(parse({ size: -1 })?.mirrors).toBeUndefined();
    expect(parse({ sha256: 'incomplete' })).toBeUndefined();
  });
});
