import { createElement, lazy, type ComponentProps, type ComponentType, type ReactElement } from 'react';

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
    /error loading dynamically imported module/i.test(msg) ||
    /Chunk default export missing/i.test(msg) ||
    /evaluating '.*\.default'/i.test(msg) ||
    /reading 'default'/i.test(msg)
  );
}

export interface PreloadableComponent<P = any> {
  (props: P): ReactElement | null;
  preload: () => Promise<void>;
}

/**
 * Wraps React.lazy with two upgrades:
 * 1. Synchronous fast-path once `.preload()` has resolved — zero 1-frame `<Suspense>` skeleton flash on tab click.
 * 2. Stale hashed chunk recovery after deployment — reloads once safely instead of crashing.
 */
export function lazyWithRetry<T extends ComponentType<any>>(
  factory: () => Promise<{ default: T }>
): PreloadableComponent<ComponentProps<T>> {
  let Resolved: T | null = null;
  let pending: Promise<{ default: T }> | null = null;

  const load = (): Promise<{ default: T }> => {
    if (!pending) {
      pending = factory()
        .then((mod) => {
          if (!mod || !mod.default) {
            throw new Error('Chunk default export missing');
          }
          Resolved = mod.default;
          return mod;
        })
        .catch((err) => {
          pending = null;
          if (isChunkLoadError(err) && triggerSafeChunkReload()) {
            return new Promise<{ default: T }>(() => {
              // Wait for browser reload
            });
          }
          throw err;
        });
    }
    return pending;
  };

  const LazyFallback = lazy(load);

  const PreloadableWrapper = ((props: ComponentProps<T>) => {
    if (Resolved) {
      return createElement(Resolved, props);
    }
    return createElement(LazyFallback, props);
  }) as PreloadableComponent<ComponentProps<T>>;

  PreloadableWrapper.preload = () =>
    load()
      .then(() => undefined)
      .catch(() => undefined);

  return PreloadableWrapper;
}
