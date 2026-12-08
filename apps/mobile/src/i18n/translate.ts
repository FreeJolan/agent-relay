/**
 * The translator itself, without React or native modules, so pure helpers and their tests
 * (vitest runs in Node) can use it. Screens use `useT()` from `./index`.
 */
import { createTranslator, type Locale, type Params } from '@agent-relay/i18n';
import { en } from './en';
import { zh } from './zh';

export type MessageKey = Exclude<keyof typeof en, `${string}_one`>;
/** Translates a key in the current language (from useT). */
export type T = (key: MessageKey, params?: Params) => string;

export const translate = createTranslator<keyof typeof en>({ en, zh });

/** For tests and code outside React: a translator for a fixed language. */
export function translatorFor(locale: Locale): T {
  return (key, params) => translate(locale, key, params);
}
