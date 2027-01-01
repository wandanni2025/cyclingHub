/**
 * Offline-first local persistence cache for CyclingHub (Stale-While-Revalidate).
 * - Sync localStorage tier: instant 0ms first-paint hydration for auth shell, radar report,
 *   and progress comparison (never flashes loading spinners on refresh or tab switch).
 * - Async IndexedDB tier: stores larger activity arrays & pre-rendered RPG poster PNGs
 *   without hitting localStorage quotas.
 * - Strict multi-user safety: every entry is scoped by `userId` and wiped immediately on
 *   logout or when the server explicitly returns `authenticated: false`.
 */
import type { AuthUserInfo, ClientAppState } from './apiClient';
import type {
  ActivityRecord,
  CalendarRangePayload,
  CoachChatMessage,
  CoachChatQuota,
  DailyNutritionDashboard,
  HexagonReport,
  ProgressCompareReport,
  Workout,
} from '../types';

const LS_PREFIX = 'chub_cache_v1_';
const LS_SHELL_KEY = `${LS_PREFIX}shell`;
const IDB_NAME = 'cyclinghub_offline_v1';
const IDB_STORE = 'kv';

interface CachedShell {
  userId: string;
  user: AuthUserInfo;
  state: ClientAppState; // slimmed shell (recent activities preview + profile/connections)
  cachedAt: number;
}

interface CachedEntry<T> {
  userId: string;
  data: T;
  cachedAt: number;
}

function safeJsonParse<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function safeLsSet(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // quota exceeded or private browsing — silently skip
  }
}

function openIdb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbGet<T>(key: string): Promise<T | null> {
  const db = await openIdb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(key);
      req.onsuccess = () => resolve((req.result as T) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbSet(key: string, val: unknown): Promise<void> {
  const db = await openIdb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(val, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function idbClear(): Promise<void> {
  const db = await openIdb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

function toFiniteNum(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function sanitizeClientActivities(raw: unknown): ActivityRecord[] {
  if (!Array.isArray(raw)) return [];
  const out: ActivityRecord[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const a = item as Record<string, any>;
    if (typeof a.id !== 'string' || !a.id.trim()) continue;
    if (typeof a.date !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(a.date)) continue;
    const date = a.date.slice(0, 10);
    out.push({
      ...(a as ActivityRecord),
      id: a.id.trim(),
      name: typeof a.name === 'string' && a.name.trim() ? a.name : `骑行 (${date})`,
      date,
      movingSec: Math.max(0, Math.round(toFiniteNum(a.movingSec, 0))),
      distanceKm: Math.max(0, toFiniteNum(a.distanceKm, 0)),
      elevationM: Math.max(0, Math.round(toFiniteNum(a.elevationM, 0))),
      avgWatts: Math.max(0, toFiniteNum(a.avgWatts, 0)),
      npWatts: Math.max(0, toFiniteNum(a.npWatts, 0)),
      intensityFactor: Math.max(0, toFiniteNum(a.intensityFactor, 0)),
      tss: Math.max(0, toFiniteNum(a.tss, 0)),
      workKj: Math.max(0, Math.round(toFiniteNum(a.workKj, 0))),
      cpWindows:
        a.cpWindows && typeof a.cpWindows === 'object' && !Array.isArray(a.cpWindows)
          ? a.cpWindows
          : {},
      workBlocks: Array.isArray(a.workBlocks)
        ? a.workBlocks.filter((b: unknown) => Boolean(b && typeof b === 'object'))
        : [],
      countsAsQuality: Boolean(a.countsAsQuality),
    });
  }
  return out;
}

export function sanitizeClientAppState(state: ClientAppState | null | undefined): ClientAppState | null {
  if (!state || typeof state !== 'object' || !state.profile || typeof state.profile !== 'object') {
    return null;
  }
  const cleanActivities = sanitizeClientActivities(state.activities);
  return {
    ...state,
    profile: {
      ...state.profile,
      nickname:
        typeof state.profile.nickname === 'string' && state.profile.nickname.trim()
          ? state.profile.nickname
          : '骑行者',
      ftp: Math.max(50, Math.round(toFiniteNum(state.profile.ftp, 200))),
      weightKg: Math.max(35, toFiniteNum(state.profile.weightKg, 65)),
    },
    connections: {
      icu: state.connections?.icu || { connected: false },
      strava: state.connections?.strava || { connected: false },
    },
    activities: cleanActivities,
    scheduledWorkouts: Array.isArray(state.scheduledWorkouts) ? state.scheduledWorkouts : [],
    writebackLogs: Array.isArray(state.writebackLogs) ? state.writebackLogs : [],
    orders: Array.isArray(state.orders) ? state.orders : [],
  };
}

function stripHeavyStateFields(state: ClientAppState): ClientAppState {
  const clean = sanitizeClientAppState(state) || state;
  return {
    ...clean,
    // Keep only compact activity fields in localStorage shell (full list saved in IndexedDB)
    activities: clean.activities.slice(0, 40).map((a) => ({
      ...a,
      streamPreview: undefined,
      zoneSeconds: undefined,
      aiReview: undefined,
    })),
    // Stored under dedicated date-keyed sync localStorage entries (`chat_v1_*`, `nutr_v1_*`)
    coachChatToday: undefined,
    nutritionToday: undefined,
    syncStatus: undefined,
  };
}

export const offlineCache = {
  /** Synchronous 0ms read of last authenticated shell for instant first paint */
  readShellSync(): { user: AuthUserInfo; state: ClientAppState; cachedAt: number } | null {
    if (typeof localStorage === 'undefined') return null;
    const entry = safeJsonParse<CachedShell>(localStorage.getItem(LS_SHELL_KEY));
    if (!entry?.user?.id || !entry?.state?.profile) return null;
    const rawLen = Array.isArray(entry.state.activities) ? entry.state.activities.length : -1;
    const cleanState = sanitizeClientAppState(entry.state);
    if (!cleanState) return null;
    if (cleanState.activities.length !== rawLen) {
      safeLsSet(LS_SHELL_KEY, { ...entry, state: stripHeavyStateFields(cleanState) });
    }
    return { user: entry.user, state: cleanState, cachedAt: entry.cachedAt };
  },

  /** Persist authenticated shell (sync localStorage) + full state (IndexedDB) */
  saveState(user: AuthUserInfo, state: ClientAppState) {
    const cleanState = sanitizeClientAppState(state);
    if (!cleanState) return;
    if (cleanState.coachChatToday?.date && Array.isArray(cleanState.coachChatToday.messages)) {
      this.saveCoachChat(
        user.id,
        cleanState.coachChatToday.date,
        cleanState.coachChatToday.messages,
        cleanState.coachChatToday.quota
      );
    }
    if (cleanState.nutritionToday?.date && cleanState.nutritionToday?.budget) {
      this.saveNutrition(
        user.id,
        cleanState.nutritionToday.date,
        true,
        cleanState.nutritionToday
      );
    }
    const now = Date.now();
    const shell: CachedShell = {
      userId: user.id,
      user,
      state: stripHeavyStateFields(cleanState),
      cachedAt: now,
    };
    safeLsSet(LS_SHELL_KEY, shell);
    void idbSet(`full_state_${user.id}`, {
      userId: user.id,
      user,
      state: { ...cleanState, syncStatus: undefined },
      cachedAt: now,
    });
  },

  /** Hydrate full activity array from IndexedDB (for offline access to all 365d rides) */
  async readFullState(userId: string): Promise<{ user: AuthUserInfo; state: ClientAppState; cachedAt: number } | null> {
    const full = await idbGet<CachedShell>(`full_state_${userId}`);
    if (!full || full.userId !== userId || !full.state?.profile) return null;
    const cleanState = sanitizeClientAppState(full.state);
    if (!cleanState) return null;
    return { user: full.user, state: cleanState, cachedAt: full.cachedAt };
  },

  // ── Hexagon Radar Report Cache (instant 0ms sync read) ─
  radarKey(
    userId: string,
    cohort: { gender: string; weightBand: string; ageGroup: string; province: string }
  ): string {
    return `${LS_PREFIX}radar_v2_${userId}_${cohort.gender}_${cohort.weightBand}_${cohort.ageGroup}_${cohort.province}`;
  },

  readRadarSync(
    userId: string,
    cohort: { gender: string; weightBand: string; ageGroup: string; province: string }
  ): { report: HexagonReport; aiAdvice?: string; cachedAt: number } | null {
    if (typeof localStorage === 'undefined' || !userId) return null;
    const entry = safeJsonParse<CachedEntry<{ report: HexagonReport; aiAdvice?: string }>>(
      localStorage.getItem(this.radarKey(userId, cohort))
    );
    if (!entry || entry.userId !== userId || !entry.data?.report) return null;
    return { ...entry.data, cachedAt: entry.cachedAt };
  },

  saveRadar(
    userId: string,
    cohort: { gender: string; weightBand: string; ageGroup: string; province: string },
    report: HexagonReport,
    aiAdvice?: string
  ) {
    if (!userId) return;
    const prev = this.readRadarSync(userId, cohort);
    const entry: CachedEntry<{ report: HexagonReport; aiAdvice?: string }> = {
      userId,
      data: { report, aiAdvice: aiAdvice ?? prev?.aiAdvice },
      cachedAt: Date.now(),
    };
    safeLsSet(this.radarKey(userId, cohort), entry);
  },

  // ── Progress Compare Cache (instant 0ms sync read) ────
  progressKey(userId: string, preset: string): string {
    return `${LS_PREFIX}prog_${userId}_${preset}`;
  },

  readProgressSync(userId: string, preset: string): { report: ProgressCompareReport; cachedAt: number } | null {
    if (typeof localStorage === 'undefined' || !userId) return null;
    const entry = safeJsonParse<CachedEntry<ProgressCompareReport>>(
      localStorage.getItem(this.progressKey(userId, preset))
    );
    if (!entry || entry.userId !== userId || !entry.data) return null;
    return { report: entry.data, cachedAt: entry.cachedAt };
  },

  saveProgress(userId: string, preset: string, report: ProgressCompareReport) {
    if (!userId) return;
    safeLsSet(this.progressKey(userId, preset), {
      userId,
      data: report,
      cachedAt: Date.now(),
    } satisfies CachedEntry<ProgressCompareReport>);
  },

  // ── Pre-rendered RPG Poster PNG Cache (IndexedDB) ─────
  async readPosterPng(userId: string, signature: string): Promise<string | null> {
    if (!userId) return null;
    const entry = await idbGet<CachedEntry<string>>(`poster_${userId}_${signature}`);
    if (!entry || entry.userId !== userId || typeof entry.data !== 'string') return null;
    return entry.data;
  },

  savePosterPng(userId: string, signature: string, dataUrl: string) {
    if (!userId || !dataUrl) return;
    void idbSet(`poster_${userId}_${signature}`, {
      userId,
      data: dataUrl,
      cachedAt: Date.now(),
    } satisfies CachedEntry<string>);
  },

  // ── Daily Coach Chat Thread Cache (instant 0ms sync read — never loses today's history) ──
  coachChatKey(userId: string, dateYmd: string): string {
    return `${LS_PREFIX}chat_v1_${userId}_${dateYmd}`;
  },

  readCoachChatSync(
    userId: string,
    dateYmd: string
  ): { messages: CoachChatMessage[]; quota: CoachChatQuota; cachedAt: number } | null {
    if (typeof localStorage === 'undefined' || !userId || !dateYmd) return null;
    const entry = safeJsonParse<CachedEntry<{ messages: CoachChatMessage[]; quota: CoachChatQuota }>>(
      localStorage.getItem(this.coachChatKey(userId, dateYmd))
    );
    if (!entry || entry.userId !== userId || !Array.isArray(entry.data?.messages)) return null;
    return {
      messages: entry.data.messages,
      quota: entry.data.quota,
      cachedAt: entry.cachedAt,
    };
  },

  saveCoachChat(
    userId: string,
    dateYmd: string,
    messages: CoachChatMessage[],
    quota: CoachChatQuota
  ) {
    if (!userId || !dateYmd || !Array.isArray(messages)) return;
    safeLsSet(this.coachChatKey(userId, dateYmd), {
      userId,
      data: { messages, quota },
      cachedAt: Date.now(),
    } satisfies CachedEntry<{ messages: CoachChatMessage[]; quota: CoachChatQuota }>);
  },

  // ── Daily Nutrition Dashboard Cache (instant 0ms sync read) ──
  nutritionKey(userId: string, dateYmd: string, includePlanned: boolean): string {
    return `${LS_PREFIX}nutr_v1_${userId}_${dateYmd}_${includePlanned ? 1 : 0}`;
  },

  readNutritionSync(
    userId: string,
    dateYmd: string,
    includePlanned: boolean
  ): { dashboard: DailyNutritionDashboard; cachedAt: number } | null {
    if (typeof localStorage === 'undefined' || !userId || !dateYmd) return null;
    const entry = safeJsonParse<CachedEntry<DailyNutritionDashboard>>(
      localStorage.getItem(this.nutritionKey(userId, dateYmd, includePlanned))
    );
    if (!entry || entry.userId !== userId || !entry.data?.budget) return null;
    return { dashboard: entry.data, cachedAt: entry.cachedAt };
  },

  saveNutrition(
    userId: string,
    dateYmd: string,
    includePlanned: boolean,
    dashboard: DailyNutritionDashboard
  ) {
    if (!userId || !dateYmd || !dashboard?.budget) return;
    safeLsSet(this.nutritionKey(userId, dateYmd, includePlanned), {
      userId,
      data: dashboard,
      cachedAt: Date.now(),
    } satisfies CachedEntry<DailyNutritionDashboard>);
  },

  // ── Training Calendar Range Cache (instant 0ms sync read) ──
  calendarKey(userId: string, fromYmd: string, toYmd: string): string {
    return `${LS_PREFIX}cal_v1_${userId}_${fromYmd}_${toYmd}`;
  },

  readCalendarSync(
    userId: string,
    fromYmd: string,
    toYmd: string
  ): { calendar: CalendarRangePayload; cachedAt: number } | null {
    if (typeof localStorage === 'undefined' || !userId || !fromYmd || !toYmd) return null;
    const entry = safeJsonParse<CachedEntry<CalendarRangePayload>>(
      localStorage.getItem(this.calendarKey(userId, fromYmd, toYmd))
    );
    if (!entry || entry.userId !== userId || !Array.isArray(entry.data?.plannedEntries)) return null;
    return { calendar: entry.data, cachedAt: entry.cachedAt };
  },

  saveCalendar(userId: string, fromYmd: string, toYmd: string, calendar: CalendarRangePayload) {
    if (!userId || !fromYmd || !toYmd || !Array.isArray(calendar?.plannedEntries)) return;
    safeLsSet(this.calendarKey(userId, fromYmd, toYmd), {
      userId,
      data: calendar,
      cachedAt: Date.now(),
    } satisfies CachedEntry<CalendarRangePayload>);
  },

  // ── Public 955-Workout Catalog Index Cache (IndexedDB) ──
  async readCatalogWorkouts(): Promise<Workout[] | null> {
    const list = await idbGet<Workout[]>('public_catalog_index_v1');
    return Array.isArray(list) && list.length > 0 ? list : null;
  },

  saveCatalogWorkouts(workouts: Workout[]) {
    if (!Array.isArray(workouts) || workouts.length === 0) return;
    void idbSet('public_catalog_index_v1', workouts);
  },

  /** Strict cleanup on logout or confirmed unauthenticated session */
  clearAll() {
    try {
      const toRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(LS_PREFIX)) toRemove.push(k);
      }
      for (const k of toRemove) localStorage.removeItem(k);
    } catch {
      // ignore
    }
    void idbClear();
  },
};
