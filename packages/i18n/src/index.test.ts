import { describe, expect, it } from 'vitest';
import { createTranslator, format, resolveLocale } from './index';

describe('i18n', () => {
  it('resolves locales', () => {
    expect(resolveLocale('zh-Hans-CN')).toBe('zh');
    expect(resolveLocale('zh_CN.UTF-8')).toBe('zh');
    expect(resolveLocale('ZH')).toBe('zh');
    expect(resolveLocale('en-US')).toBe('en');
    expect(resolveLocale('zu')).toBe('en');
    expect(resolveLocale(undefined)).toBe('en');
  });

  it('formats, pluralizes and falls back to English', () => {
    expect(format('Hi {name}, {missing}', { name: 'A' })).toBe('Hi A, {missing}');
    const t = createTranslator({
      en: { ago: '{count} minutes ago', ago_one: '{count} minute ago', only: 'English only' } as Record<'ago' | 'only', string>,
      zh: { ago: '{count} 分钟前' },
    });
    expect(t('en', 'ago', { count: 1 })).toBe('1 minute ago');
    expect(t('en', 'ago', { count: 3 })).toBe('3 minutes ago');
    expect(t('zh', 'ago', { count: 1 })).toBe('1 分钟前');
    expect(t('zh', 'only')).toBe('English only');
  });
});
