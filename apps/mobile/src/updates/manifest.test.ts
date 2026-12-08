import { describe, expect, it } from 'vitest';
import { availableUpdate, compareVersions, nextRange, parseManifest } from './manifest';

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
});
