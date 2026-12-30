import { useCallback, useSyncExternalStore } from 'react';
import type { Locale } from './types';

export const LOCALE_STORAGE_KEY = 'chub_locale';

const ZH_LANG_TAGS = new Set(['zh', 'cmn', 'yue', 'wuu', 'nan', 'hak', 'gan', 'hsn']);
const ZH_REGION_CODES = new Set(['CN', 'HK', 'MO', 'TW']);
const GREATER_CHINA_TIMEZONES = new Set([
  'Asia/Shanghai',
  'Asia/Chongqing',
  'Asia/Chungking',
  'Asia/Harbin',
  'Asia/Urumqi',
  'Asia/Kashgar',
  'Asia/Hong_Kong',
  'Asia/Macau',
  'Asia/Macao',
  'Asia/Taipei',
  'PRC',
  'ROC',
  'Hongkong',
]);

function normalizeLocale(raw: string | null | undefined): Locale | null {
  if (!raw) return null;
  const v = raw.trim().toLowerCase();
  if (v === 'en' || v.startsWith('en-') || v.startsWith('en_')) return 'en';
  if (v === 'zh' || v.startsWith('zh-') || v.startsWith('zh_')) return 'zh';
  return null;
}

function parsePrimaryLanguage(tag: string): string | null {
  const clean = tag.trim().toLowerCase();
  if (!clean || clean === 'c' || clean === 'posix' || clean === 'und') return null;
  const parts = clean.split(/[-_]/);
  return parts[0] || null;
}

/**
 * Extracts ISO-3166 alpha-2 region subtag from a BCP-47 locale tag
 * (e.g. "zh-Hans-CN" -> "CN", "en-US" -> "US", "ja-JP" -> "JP").
 */
function parseRegionSubtag(tag: string): string | null {
  const parts = tag.trim().split(/[-_]/).slice(1);
  for (const part of parts) {
    // Stop before extension singletons (-u-, -x-, -t-)
    if (part.length === 1) break;
    if (/^[a-z]{2}$/i.test(part)) {
      return part.toUpperCase();
    }
  }
  return null;
}

export interface LocaleDetectionSignals {
  urlLang?: string | null;
  savedPreference?: string | null;
  systemLanguages?: readonly string[];
  intlLocale?: string | null;
  timeZone?: string | null;
  serverCountry?: string | null;
}

export interface LocaleDetectionResult {
  locale: Locale;
  source: 'url' | 'saved' | 'system_lang' | 'region_locale' | 'region_tz' | 'region_server' | 'fallback';
}

/**
 * Pure deterministic locale resolver following strict precedence:
 * 1. Explicit URL query (`?lang=zh|en`) — session override (does not overwrite saved pref)
 * 2. User's explicit saved toggle (`localStorage`)
 * 3. System / Browser Language (`navigator.languages` / `navigator.language` / `Intl` locale)
 *    - Checks primary language subtag only (`zh` vs `en`), so e.g. `en-CN` -> `en` and `zh-US` -> `zh`.
 * 4. Current Region (only when system language is neither `zh` nor `en`, or unavailable)
 *    - 4a. BCP-47 region subtag (`CN`/`HK`/`MO`/`TW` -> `zh`; other region -> `en`)
 *    - 4b. Current IANA timezone (Greater China timezones -> `zh`; other non-UTC timezone -> `en`)
 *    - 4c. Server geo country header (`CN`/`HK`/`MO`/`TW` -> `zh`; other country -> `en`)
 * 5. Final fallback -> `en`
 */
export function resolveDefaultLocale(signals: LocaleDetectionSignals): LocaleDetectionResult {
  // 1. Explicit URL query ?lang=en|zh
  const fromUrl = normalizeLocale(signals.urlLang);
  if (fromUrl) {
    return { locale: fromUrl, source: 'url' };
  }

  // 2. Saved manual toggle preference
  const saved = normalizeLocale(signals.savedPreference);
  if (saved) {
    return { locale: saved, source: 'saved' };
  }

  // Collect ordered system/browser locale tags
  const rawTags: string[] = [];
  if (Array.isArray(signals.systemLanguages)) {
    for (const lang of signals.systemLanguages) {
      if (typeof lang === 'string' && lang.trim()) rawTags.push(lang.trim());
    }
  }
  if (typeof signals.intlLocale === 'string' && signals.intlLocale.trim()) {
    rawTags.push(signals.intlLocale.trim());
  }

  // 3. System Language (strictly higher priority than Current Region)
  for (const tag of rawTags) {
    const primary = parsePrimaryLanguage(tag);
    if (!primary) continue;
    if (ZH_LANG_TAGS.has(primary)) {
      return { locale: 'zh', source: 'system_lang' };
    }
    if (primary === 'en') {
      return { locale: 'en', source: 'system_lang' };
    }
  }

  // 4a. Current Region from BCP-47 region subtag (e.g. bo-CN, ug-CN -> zh; ja-JP, de-DE -> en)
  for (const tag of rawTags) {
    const region = parseRegionSubtag(tag);
    if (!region) continue;
    return {
      locale: ZH_REGION_CODES.has(region) ? 'zh' : 'en',
      source: 'region_locale',
    };
  }

  // 4b. Current Region from IANA timezone
  const tz = typeof signals.timeZone === 'string' ? signals.timeZone.trim() : '';
  if (tz) {
    if (GREATER_CHINA_TIMEZONES.has(tz)) {
      return { locale: 'zh', source: 'region_tz' };
    }
    if (tz !== 'UTC' && tz !== 'Etc/UTC' && tz !== 'GMT' && tz !== 'Etc/GMT') {
      return { locale: 'en', source: 'region_tz' };
    }
  }

  // 4c. Current Region from server geo country header (e.g. CF-IPCountry / X-Country-Code)
  const country = typeof signals.serverCountry === 'string' ? signals.serverCountry.trim().toUpperCase() : '';
  if (/^[A-Z]{2}$/.test(country) && country !== 'XX' && country !== 'T1') {
    return {
      locale: ZH_REGION_CODES.has(country) ? 'zh' : 'en',
      source: 'region_server',
    };
  }

  // 5. Fallback
  return { locale: 'en', source: 'fallback' };
}

function collectBrowserSignals(): LocaleDetectionSignals {
  if (typeof window === 'undefined') return {};

  let urlLang: string | null = null;
  try {
    urlLang = new URLSearchParams(window.location.search).get('lang');
  } catch {
    // ignore URL errors
  }

  let savedPreference: string | null = null;
  try {
    savedPreference = localStorage.getItem(LOCALE_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }

  const systemLanguages: string[] = [];
  try {
    if (Array.isArray(navigator.languages)) {
      for (const l of navigator.languages) {
        if (typeof l === 'string' && l.trim()) systemLanguages.push(l.trim());
      }
    }
    if (typeof navigator.language === 'string' && navigator.language.trim()) {
      if (!systemLanguages.includes(navigator.language.trim())) {
        systemLanguages.push(navigator.language.trim());
      }
    }
  } catch {
    // ignore navigator errors
  }

  let intlLocale: string | null = null;
  let timeZone: string | null = null;
  try {
    const opts = Intl.DateTimeFormat().resolvedOptions();
    intlLocale = opts.locale || null;
    timeZone = opts.timeZone || null;
  } catch {
    // ignore Intl errors
  }

  return {
    urlLang,
    savedPreference,
    systemLanguages,
    intlLocale,
    timeZone,
  };
}

export function detectInitialLocale(): Locale {
  if (typeof window === 'undefined') return 'zh';
  return resolveDefaultLocale(collectBrowserSignals()).locale;
}

const initialDetection: LocaleDetectionResult =
  typeof window === 'undefined'
    ? { locale: 'zh', source: 'fallback' }
    : resolveDefaultLocale(collectBrowserSignals());

let currentLocale: Locale = initialDetection.locale;
let currentLocaleSource: LocaleDetectionResult['source'] = initialDetection.source;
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

/**
 * Applies a server-provided ISO country code (from /api/health geo headers) ONLY when
 * neither URL query, saved user toggle, system language, nor client region/timezone resolved.
 */
export function applyServerRegionHint(countryCode?: string | null) {
  if (!countryCode || currentLocaleSource !== 'fallback') return;
  const resolved = resolveDefaultLocale({
    ...collectBrowserSignals(),
    serverCountry: countryCode,
  });
  if (resolved.source !== 'region_server') return;
  currentLocaleSource = 'region_server';
  if (resolved.locale !== currentLocale) {
    currentLocale = resolved.locale;
    syncDocumentLocale(currentLocale);
    for (const fn of listeners) fn();
  }
}

export function setLocale(next: Locale) {
  currentLocaleSource = 'saved';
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
  if (next === currentLocale) return;
  currentLocale = next;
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
