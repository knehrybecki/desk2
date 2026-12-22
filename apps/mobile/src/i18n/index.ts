import * as SecureStore from 'expo-secure-store';
import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { en } from './en';
import { pl, type Messages } from './pl';

export type Locale = 'pl' | 'en';

export type { Messages };

const DICTIONARIES: Record<Locale, Messages> = { pl, en };

/**
 * Picks English when the device locale starts with "en", otherwise defaults to Polish.
 * Uses standard Intl API so no extra native module is required.
 */
export function detectDeviceLocale(): Locale {
  try {
    const raw = Intl.DateTimeFormat().resolvedOptions().locale;
    if (typeof raw === 'string' && raw.toLowerCase().startsWith('en')) {
      return 'en';
    }
  } catch {
    // Fall back to Polish
  }
  return 'pl';
}

export function formatString(template: string, params: Record<string, string | number>): string {
  let out = template;
  for (const key of Object.keys(params)) {
    out = out.replace(`{${key}}`, String(params[key]));
  }
  return out;
}

interface I18nContextValue {
  locale: Locale;
  setLocale: (next: Locale) => void;
  t: Messages;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({ children }: { children: React.ReactNode }) {
  const [locale, setLocale] = useState<Locale>(() => detectDeviceLocale());

  // The language of the phone, unless the user chose another one in the settings.
  useEffect(() => {
    let active = true;
    SecureStore.getItemAsync('desk2.locale').then((v) => { if (active && (v === 'pl' || v === 'en')) setLocale(v); }).catch(() => {});
    return () => { active = false; };
  }, []);

  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      setLocale: (next) => {
        setLocale(next);
        SecureStore.setItemAsync('desk2.locale', next).catch(() => {});
      },
      t: DICTIONARIES[locale],
    }),
    [locale]
  );

  return React.createElement(I18nContext.Provider, { value }, children);
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error('useI18n must be used inside I18nProvider');
  }
  return ctx;
}
