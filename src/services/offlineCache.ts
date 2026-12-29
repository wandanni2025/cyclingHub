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
import type { HexagonReport, ProgressCompareReport } from '../types';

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

function stripHeavyStateFields(state: ClientAppState): ClientAppState {
  return {
    ...state,
    // Keep only compact activity fields in localStorage shell (full list saved in IndexedDB)
    activities: state.activities.slice(0, 40).map((a) => ({
      ...a,
      streamPreview: undefined,
      zoneSeconds: undefined,
      aiReview: undefined,
    })),
    syncStatus: undefined,
  };
}

export const offlineCache = {
  /** Synchronous 0ms read of last authenticated shell for instant first paint */
  readShellSync(): { user: AuthUserInfo; state: ClientAppState; cachedAt: number } | null {
    if (typeof localStorage === 'undefined') return null;
    const entry = safeJsonParse<CachedShell>(localStorage.getItem(LS_SHELL_KEY));
    if (!entry?.user?.id || !entry?.state?.profile) return null;
    return { user: entry.user, state: entry.state, cachedAt: entry.cachedAt };
  },

  /** Persist authenticated shell (sync localStorage) + full state (IndexedDB) */
  saveState(user: AuthUserInfo, state: ClientAppState) {
    const now = Date.now();
    const shell: CachedShell = {
      userId: user.id,
      user,
      state: stripHeavyStateFields(state),
      cachedAt: now,
    };
    safeLsSet(LS_SHELL_KEY, shell);
    void idbSet(`full_state_${user.id}`, {
      userId: user.id,
      user,
      state: { ...state, syncStatus: undefined },
      cachedAt: now,
    });
  },

  /** Hydrate full activity array from IndexedDB (for offline access to all 365d rides) */
  async readFullState(userId: string): Promise<{ user: AuthUserInfo; state: ClientAppState; cachedAt: number } | null> {
    const full = await idbGet<CachedShell>(`full_state_${userId}`);
    if (!full || full.userId !== userId || !full.state?.profile) return null;
    return { user: full.user, state: full.state, cachedAt: full.cachedAt };
  },

  // ── Hexagon Radar Report Cache (instant 0ms sync read) ─
  radarKey(
    userId: string,
    cohort: { gender: string; weightBand: string; ageGroup: string; province: string }
  ): string {
    return `${LS_PREFIX}radar_${userId}_${cohort.gender}_${cohort.weightBand}_${cohort.ageGroup}_${cohort.province}`;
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
