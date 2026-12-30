import { useCallback, useSyncExternalStore } from 'react';
import type { Locale } from './types';

export const LOCALE_STORAGE_KEY = 'chub_locale';

function normalizeLocale(raw: string | null | undefined): Locale | null {
  if (!raw) return null;
  const v = raw.trim().toLowerCase();
  if (v === 'en' || v.startsWith('en-') || v.startsWith('en_')) return 'en';
  if (v === 'zh' || v.startsWith('zh-') || v.startsWith('zh_')) return 'zh';
  return null;
}

export function detectInitialLocale(): Locale {
  if (typeof window === 'undefined') return 'zh';

  // 1. URL query ?lang=en|zh
  try {
    const params = new URLSearchParams(window.location.search);
    const fromUrl = normalizeLocale(params.get('lang'));
    if (fromUrl) {
      try {
        localStorage.setItem(LOCALE_STORAGE_KEY, fromUrl);
      } catch {
        // ignore storage errors
      }
      return fromUrl;
    }
  } catch {
    // ignore URL errors
  }

  // 2. Saved localStorage preference
  try {
    const saved = normalizeLocale(localStorage.getItem(LOCALE_STORAGE_KEY));
    if (saved) return saved;
  } catch {
    // ignore storage errors
  }

  // 3. navigator.language (starts with 'zh' => zh, otherwise => en)
  try {
    const navLang =
      (Array.isArray(navigator.languages) && navigator.languages[0]) ||
      navigator.language ||
      '';
    if (navLang.trim().toLowerCase().startsWith('zh')) return 'zh';
    if (navLang.trim().length > 0) return 'en';
  } catch {
    // ignore navigator errors
  }

  return 'en';
}

let currentLocale: Locale = detectInitialLocale();
const listeners = new Set<() => void>();

export function syncDocumentLocale(locale: Locale) {
  if (typeof document === 'undefined') return;
  document.documentElement.lang = locale === 'en' ? 'en' : 'zh-CN';
  document.title =
    locale === 'en'
      ? 'CyclingHub × AI Coach | Power Workouts & Adaptive Cycling Coach'
      : 'CyclingHub × AI Coach｜功率课表与 AI 骑行私教';
}

// Sync initial <html lang> and <title> immediately on browser boot
if (typeof document !== 'undefined') {
  syncDocumentLocale(currentLocale);
}

export function getCurrentLocale(): Locale {
  return currentLocale;
}

export function setLocale(next: Locale) {
  if (next === currentLocale) return;
  currentLocale = next;
  try {
    localStorage.setItem(LOCALE_STORAGE_KEY, next);
  } catch {
    // ignore storage errors
  }
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.has('lang')) {
      url.searchParams.set('lang', next);
      window.history.replaceState(window.history.state, '', url.toString());
    }
  } catch {
    // ignore history errors
  }
  syncDocumentLocale(next);
  for (const fn of listeners) fn();
}

export function toggleLocale() {
  setLocale(currentLocale === 'zh' ? 'en' : 'zh');
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Pick localized string using the active locale (or an explicit override).
 */
export function pick(zh: string, en: string, locale?: Locale): string {
  return (locale ?? currentLocale) === 'en' ? en : zh;
}

/**
 * React hook subscribed to locale changes via useSyncExternalStore.
 * Works cleanly inside any component, lazy modal, or ErrorBoundary without losing state.
 */
export function useI18n() {
  const locale = useSyncExternalStore(subscribe, getCurrentLocale, (): Locale => 'zh');
  const isEn = locale === 'en';
  const p = useCallback((zh: string, en: string) => (locale === 'en' ? en : zh), [locale]);
  const changeLocale = useCallback((next: Locale) => setLocale(next), []);
  const toggle = useCallback(() => toggleLocale(), []);

  return {
    locale,
    isEn,
    setLocale: changeLocale,
    toggleLocale: toggle,
    pick: p,
  };
}
