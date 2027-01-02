/**
 * Silent SPA Auto-Update Guard for CyclingHub.
 * Detects newly deployed Vite entry bundles (`index-<hash>.js`) without annoying popups
 * and upgrades open browser tabs / installed PWAs seamlessly:
 *  - On next top/bottom tab navigation (`consumePendingAppUpdateNavigation`)
 *  - Or immediately on returning to an idle background tab (only when no modal is open
 *    and no input/textarea/select is focused).
 * Pure helpers (`extractEntryScriptFromHtml`, `isNewerEntryBuild`) are zero-DOM so they run in Node tests.
 */

const RELOAD_ENTRY_KEY = 'chub_auto_reload_entry';
const RELOAD_AT_KEY = 'chub_auto_reload_at';
const CHECK_THROTTLE_MS = 45_000;
const RELOAD_COOLDOWN_MS = 60_000;

let initialized = false;
let currentEntryScript: string | null = null;
let pendingEntryScript: string | null = null;
let bannerDismissedForEntry: string | null = null;
let lastCheckAt = 0;
let inFlightCheck: Promise<boolean> | null = null;
const updateListeners = new Set<(visible: boolean) => void>();

function isBannerVisible(): boolean {
  return Boolean(pendingEntryScript && pendingEntryScript !== bannerDismissedForEntry);
}

function notifyUpdateListeners(): void {
  const visible = isBannerVisible();
  for (const fn of updateListeners) {
    try {
      fn(visible);
    } catch {
      // ignore listener errors
    }
  }
}

export function subscribeAppUpdateAvailable(listener: (visible: boolean) => void): () => void {
  updateListeners.add(listener);
  listener(isBannerVisible());
  return () => {
    updateListeners.delete(listener);
  };
}

export function dismissAppUpdateBanner(): void {
  bannerDismissedForEntry = pendingEntryScript;
  notifyUpdateListeners();
}

export function notifyServerAppEntry(serverEntry?: string | null): void {
  if (!serverEntry || typeof window === 'undefined') return;
  if (!currentEntryScript) currentEntryScript = readCurrentDomEntry();
  if (!currentEntryScript) return;
  if (isNewerEntryBuild(currentEntryScript, serverEntry)) {
    pendingEntryScript = serverEntry;
    notifyUpdateListeners();
  }
}

export function triggerImmediateAppRefresh(): void {
  if (typeof window === 'undefined') return;
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker
      .getRegistration()
      .then((reg) => reg?.update())
      .finally(() => window.location.reload());
    return;
  }
  window.location.reload();
}

export function extractEntryScriptFromHtml(html: string): string | null {
  if (!html || typeof html !== 'string') return null;
  const match = html.match(/<script[^>]+src=["']([^"']*\/assets\/index-[^"']+\.js)["']/i);
  return match ? match[1] : null;
}

export function isNewerEntryBuild(
  currentSrc: string | null | undefined,
  latestSrc: string | null | undefined
): boolean {
  if (!currentSrc || !latestSrc) return false;
  const norm = (s: string) => s.trim().replace(/^https?:\/\/[^/]+/i, '');
  const a = norm(currentSrc);
  const b = norm(latestSrc);
  if (!a.includes('/assets/index-') || !b.includes('/assets/index-')) return false;
  return a !== b;
}

function readCurrentDomEntry(): string | null {
  if (typeof document === 'undefined') return null;
  const el = document.querySelector('script[type="module"][src*="/assets/index-"]');
  return el?.getAttribute('src') || null;
}

function isUserBusyInteracting(): boolean {
  if (typeof document === 'undefined') return true;
  if (document.querySelector('[role="dialog"], dialog[open]')) return true;
  const active = document.activeElement;
  if (active) {
    const tag = active.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if ((active as HTMLElement).isContentEditable) return true;
  }
  return false;
}

function canTriggerReloadFor(entry: string): boolean {
  try {
    const now = Date.now();
    const lastAt = Number(sessionStorage.getItem(RELOAD_AT_KEY) || '0');
    const lastEntry = sessionStorage.getItem(RELOAD_ENTRY_KEY) || '';
    if (lastEntry === entry && Number.isFinite(lastAt) && now - lastAt < RELOAD_COOLDOWN_MS) {
      return false;
    }
    sessionStorage.setItem(RELOAD_ENTRY_KEY, entry);
    sessionStorage.setItem(RELOAD_AT_KEY, String(now));
    return true;
  } catch {
    return false;
  }
}

export function hasPendingAppUpdate(): boolean {
  return Boolean(pendingEntryScript);
}

/**
 * Called by SPA router on plain tab clicks (`header_desktop` / `bottom_mobile`).
 * If a newer deploy was already detected, navigates via full document load so the user
 * gets the latest build seamlessly with zero popup banners and zero lost form input.
 */
export function consumePendingAppUpdateNavigation(targetPath: string): boolean {
  if (!pendingEntryScript) return false;
  if (!canTriggerReloadFor(pendingEntryScript)) {
    pendingEntryScript = null;
    return false;
  }
  window.location.assign(targetPath);
  return true;
}

export async function checkForAppUpdate(opts?: {
  force?: boolean;
  autoReloadIfIdle?: boolean;
}): Promise<boolean> {
  if (typeof window === 'undefined' || typeof fetch === 'undefined') return false;
  if (!currentEntryScript) currentEntryScript = readCurrentDomEntry();
  if (!currentEntryScript) return false;

  const now = Date.now();
  if (!opts?.force && now - lastCheckAt < CHECK_THROTTLE_MS) {
    return Boolean(pendingEntryScript);
  }
  if (inFlightCheck) return inFlightCheck;
  lastCheckAt = now;

  inFlightCheck = (async () => {
    try {
      const resp = await fetch(`/index.html?_=${Date.now()}`, {
        cache: 'no-store',
        headers: { Accept: 'text/html' },
      });
      if (!resp.ok) return false;
      const html = await resp.text();
      const latest = extractEntryScriptFromHtml(html);
      if (isNewerEntryBuild(currentEntryScript, latest)) {
        pendingEntryScript = latest;
        notifyUpdateListeners();
        if ('serviceWorker' in navigator) {
          navigator.serviceWorker
            .getRegistration()
            .then((reg) => reg?.update())
            .catch(() => {});
        }
        if (
          opts?.autoReloadIfIdle &&
          document.visibilityState === 'visible' &&
          !isUserBusyInteracting() &&
          latest &&
          canTriggerReloadFor(latest)
        ) {
          window.location.reload();
        }
        return true;
      }
      return false;
    } catch {
      return false;
    } finally {
      inFlightCheck = null;
    }
  })();

  return inFlightCheck;
}

export function initAppVersionGuard(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;
  currentEntryScript = readCurrentDomEntry();
  if (!currentEntryScript) return;

  let hiddenAt: number | null = null;

  // Guard against weak-network SW fallback serving a stale cached index.html on cold open
  window.setTimeout(() => {
    if (document.visibilityState === 'visible') {
      void checkForAppUpdate({ force: true, autoReloadIfIdle: true });
    }
  }, 3500);

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      hiddenAt = Date.now();
      return;
    }
    const awayMs = hiddenAt ? Date.now() - hiddenAt : 0;
    hiddenAt = null;
    // Reload seamlessly if user returns after stepping away (>= 5s) and isn't typing/in a modal
    void checkForAppUpdate({ autoReloadIfIdle: awayMs >= 5_000 });
  });

  window.addEventListener('online', () => {
    void checkForAppUpdate({ autoReloadIfIdle: true });
  });

  // Gentle 3-minute background heartbeat for pinned desktop tabs
  window.setInterval(() => {
    if (document.visibilityState === 'visible') {
      void checkForAppUpdate({ autoReloadIfIdle: false });
    }
  }, 3 * 60_000);
}
