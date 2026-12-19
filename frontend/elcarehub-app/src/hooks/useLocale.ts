// ─────────────────────────────────────────────────────────────
// hooks/useLocale.ts — React hook for i18n locale management
//
// Hydrates from localStorage on mount and exposes a stable
// `setLocale` callback so consumer re-renders are minimal.
//
// Fallback policy (see lib/i18n.ts):
//   - Missing keys in the active locale fall back to the English
//     ('en') resource before any placeholder is shown.
//   - If a key is missing from every locale, `t` returns a
//     human-readable placeholder derived from the key rather than
//     the raw translation key, so no raw key is ever rendered.
// ─────────────────────────────────────────────────────────────

import { useState, useEffect, useCallback } from 'react';
import {
  type Locale,
  type TranslationKey,
  getLocale,
  setLocale as persistLocale,
  t as translate,
} from '@/lib/i18n';

export interface UseLocaleReturn {
  /** Currently active locale */
  locale: Locale;
  /** Switch the active locale (updates state + persists to localStorage) */
  setLocale: (locale: Locale) => void;
  /** Translate a key using the currently active locale (never returns a raw key) */
  t: (key: TranslationKey | string) => string;
}

/**
 * Convert a raw translation key into a human-readable fallback label.
 * e.g. "support.privacy.title" -> "Privacy title"
 */
function humanizeKey(key: string): string {
  const lastSegment = key.split('.').pop() ?? key;
  const spaced = lastSegment
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .trim();
  if (!spaced) return '';
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

export function useLocale(): UseLocaleReturn {
  // Start with 'en' for SSR safety; hydrate on the client in useEffect
  const [locale, setLocaleState] = useState<Locale>('en');

  // Hydrate from localStorage (or browser lang) after mount
  useEffect(() => {
    setLocaleState(getLocale());
  }, []);

  const setLocale = useCallback((newLocale: Locale) => {
    persistLocale(newLocale);
    setLocaleState(newLocale);
  }, []);

  const t = useCallback(
    (key: TranslationKey | string) => {
      const result = translate(key as TranslationKey, locale);
      // Guard against raw keys leaking to the UI: if the translation
      // layer returns the key itself (or an empty value), fall back to
      // a humanized label instead of exposing the raw key.
      if (!result || result === key) {
        return humanizeKey(String(key));
      }
      return result;
    },
    [locale],
  );

  return { locale, setLocale, t };
}