import { lazy, type ComponentType } from 'react';

const RELOAD_GUARD_KEY = 'cyclinghub_chunk_reload_at';
const RELOAD_COOLDOWN_MS = 15_000;

export function triggerSafeChunkReload(): boolean {
  try {
    const now = Date.now();
    const last = Number(sessionStorage.getItem(RELOAD_GUARD_KEY) || '0');
    if (!Number.isFinite(last) || now - last > RELOAD_COOLDOWN_MS) {
      sessionStorage.setItem(RELOAD_GUARD_KEY, String(now));
      window.location.reload();
      return true;
    }
  } catch {
    // ignore storage errors
  }
  return false;
}

function isChunkLoadError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return (
    /Failed to fetch dynamically imported module/i.test(msg) ||
    /Importing a module script failed/i.test(msg) ||
    /Loading chunk .* failed/i.test(msg) ||
    /MIME type/i.test(msg) ||
    /error loading dynamically imported module/i.test(msg)
  );
}

/**
 * Wraps React.lazy so that stale hashed chunks after a fresh deployment
 * transparently reload the page once instead of crashing to a white screen.
 */
export function lazyWithRetry<T extends ComponentType<any>>(
  factory: () => Promise<{ default: T }>
) {
  return lazy(async () => {
    try {
      return await factory();
    } catch (err) {
      if (isChunkLoadError(err) && triggerSafeChunkReload()) {
        return new Promise<{ default: T }>(() => {
          // Wait for browser reload
        });
      }
      throw err;
    }
  });
}
