import { isLocale, resolveLocale, type Locale } from '@agent-relay/i18n';
import { useLocales } from 'expo-localization';
import * as SecureStore from 'expo-secure-store';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Platform } from 'react-native';
import { translate, type T } from './translate';

export { translatorFor, type MessageKey, type T } from './translate';
/** 'system' follows the phone's language. */
export type LanguagePreference = 'system' | Locale;

const STORAGE_KEY = 'agent-relay.language.v1';

async function loadPreference(): Promise<LanguagePreference> {
  try {
    const raw = Platform.OS === 'web' ? globalThis.localStorage?.getItem(STORAGE_KEY) : await SecureStore.getItemAsync(STORAGE_KEY);
    return raw === 'system' || isLocale(raw) ? raw : 'system';
  } catch {
    return 'system';
  }
}

async function savePreference(preference: LanguagePreference): Promise<void> {
  try {
    if (Platform.OS === 'web') globalThis.localStorage?.setItem(STORAGE_KEY, preference);
    else await SecureStore.setItemAsync(STORAGE_KEY, preference);
  } catch {
    // keep the in-memory choice
  }
}

interface I18nValue {
  /** The language in use. */
  locale: Locale;
  preference: LanguagePreference;
  setPreference(preference: LanguagePreference): void;
  t: T;
}

const I18nContext = createContext<I18nValue | null>(null);

/** English and Chinese; follows the phone's language unless the user picked one in settings. */
export function I18nProvider({ children }: { children: ReactNode }) {
  const system = resolveLocale(useLocales()[0]?.languageTag);
  const [preference, setPreferenceState] = useState<LanguagePreference>('system');
  useEffect(() => {
    let alive = true;
    void loadPreference().then((stored) => alive && setPreferenceState(stored));
    return () => {
      alive = false;
    };
  }, []);
  const setPreference = useCallback((next: LanguagePreference) => {
    setPreferenceState(next);
    void savePreference(next);
  }, []);
  const locale: Locale = preference === 'system' ? system : preference;
  const t = useCallback<T>((key, params) => translate(locale, key, params), [locale]);
  const value = useMemo(() => ({ locale, preference, setPreference, t }), [locale, preference, setPreference, t]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nValue {
  const value = useContext(I18nContext);
  if (!value) throw new Error('useI18n must be used inside <I18nProvider>');
  return value;
}

export function useT(): T {
  return useI18n().t;
}
