/**
 * Tiny i18n runtime shared by the app, the daemon and the CLI (no dependencies).
 *
 * - Locales: English (default) and Chinese.
 * - Templates use `{name}` placeholders.
 * - Plurals: for a `count` param, `<key>_one` is used when count is 1 and that key exists.
 */
export type Locale = 'en' | 'zh';

export const LOCALES: readonly Locale[] = ['en', 'zh'];

export type Params = Record<string, string | number>;

/** A message to be rendered later, in the reader's locale. */
export interface Msg<K extends string = string> {
  key: K;
  params?: Params;
}

/** `zh`, `zh-CN`, `zh-Hans-CN`, `zh_TW.UTF-8` → 'zh'; anything else (or nothing) → 'en'. */
export function resolveLocale(tag: string | null | undefined): Locale {
  return typeof tag === 'string' && /^zh\b|^zh[-_]/i.test(tag.trim()) ? 'zh' : 'en';
}

export function isLocale(value: unknown): value is Locale {
  return value === 'en' || value === 'zh';
}

/** Fills `{name}` placeholders; unknown placeholders are left as they are. */
export function format(template: string, params?: Params): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) => (name in params ? String(params[name]) : match));
}

export type Catalog<K extends string> = Record<K, string>;

/**
 * A translator over an English catalog (the source of keys) and a Chinese one.
 * Missing Chinese entries fall back to English; missing keys render the key itself.
 */
export function createTranslator<K extends string>(catalogs: { en: Catalog<K>; zh: Partial<Catalog<K>> }) {
  const entry = (locale: Locale, key: string): string | undefined => (catalogs[locale] as Record<string, string | undefined>)[key];
  // In one locale: the singular form (count 1) if it has one, else the general form.
  const inLocale = (locale: Locale, key: string, one: boolean): string | undefined =>
    (one ? entry(locale, `${key}_one`) : undefined) ?? entry(locale, key);
  return function translate(locale: Locale, key: K, params?: Params): string {
    const one = params?.count === 1;
    return format(inLocale(locale, key, one) ?? inLocale('en', key, one) ?? key, params);
  };
}
