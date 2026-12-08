import { describe, expect, it } from 'vitest';
import { relativeTime, statusLabel } from './format';
import { translatorFor } from './i18n/translate';

const en = translatorFor('en');
const zh = translatorFor('zh');
const now = 1_000_000_000_000;

describe('format', () => {
  it('says how long ago, singular and plural', () => {
    expect(relativeTime(now - 10_000, en, now)).toBe('just now');
    expect(relativeTime(now - 60_000, en, now)).toBe('1 minute ago');
    expect(relativeTime(now - 5 * 60_000, en, now)).toBe('5 minutes ago');
    expect(relativeTime(now - 3 * 3_600_000, en, now)).toBe('3 hours ago');
    expect(relativeTime(now - 24 * 3_600_000, en, now)).toBe('1 day ago');
    expect(relativeTime(now - 5 * 60_000, zh, now)).toBe('5 分钟前');
    expect(relativeTime(0, en, now)).toBe('');
  });

  it('labels a status', () => {
    expect(statusLabel('waiting_answer', en)).toBe('Needs answer');
    expect(statusLabel('running', zh)).toBe('运行中');
  });
});
