import { useCallback, useEffect, useRef, useState } from 'react';

export type PullToRefreshPhase =
  | 'idle'
  | 'pulling'
  | 'ready'
  | 'refreshing'
  | 'done'
  | 'offline'
  | 'updating';

export type PullToRefreshOutcome = 'updated' | 'offline' | 'updating';

export const PTR_DEADZONE_PX = 8;
export const PTR_THRESHOLD_PX = 62;
export const PTR_MAX_PULL_PX = 96;
export const PTR_HOLD_HEIGHT_PX = 48;

const PTR_MIN_SPIN_MS = 420;
const PTR_DONE_HOLD_MS = 560;
const PTR_TIMEOUT_MS = 10_000;

/**
 * Pure iOS-style rubber-band damping curve for pull distance.
 * Returns 0 inside the deadzone, tracks smoothly below threshold, and asymptotically caps at PTR_MAX_PULL_PX.
 */
export function computePullDistance(rawDeltaY: number): number {
  if (!Number.isFinite(rawDeltaY) || rawDeltaY <= PTR_DEADZONE_PX) return 0;
  const effective = rawDeltaY - PTR_DEADZONE_PX;
  return Math.round(PTR_MAX_PULL_PX * (1 - Math.exp(-effective / 140)) * 10) / 10;
}

/**
 * Pure direction lock predicate: aborts pull-to-refresh if the user drags upward
 * or swipes predominantly horizontally (e.g. horizontal chip strips / tables).
 */
export function resolvePullLock(dx: number, dy: number): 'none' | 'pull' | 'ignore' {
  if (Math.abs(dx) < PTR_DEADZONE_PX && Math.abs(dy) < PTR_DEADZONE_PX) return 'none';
  if (dy <= 0 || Math.abs(dx) > Math.abs(dy) * 0.9) return 'ignore';
  return 'pull';
}

function isInteractiveOrIgnoredTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (
    target.closest(
      'dialog, [role="dialog"], [aria-modal="true"], input, textarea, select, [contenteditable="true"], [data-ptr-ignore], [aria-roledescription="sortable"]'
    )
  ) {
    return true;
  }
  return false;
}

function hasOpenModal(): boolean {
  if (typeof document === 'undefined') return false;
  return Boolean(document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]'));
}

function isInsideScrolledContainer(target: EventTarget | null): boolean {
  if (!(target instanceof Element) || typeof window === 'undefined') return false;
  let el: Element | null = target;
  while (el && el !== document.body && el !== document.documentElement) {
    const style = window.getComputedStyle(el);
    const oy = style.overflowY;
    if (
      (oy === 'auto' || oy === 'scroll' || oy === 'overlay') &&
      el.scrollHeight > el.clientHeight + 2 &&
      el.scrollTop > 1
    ) {
      return true;
    }
    el = el.parentElement;
  }
  return false;
}

function isAtDocumentTop(): boolean {
  if (typeof window === 'undefined') return false;
  return (window.scrollY || document.documentElement.scrollTop || 0) <= 1;
}

function isMobileTouchViewport(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.innerWidth < 1024) return true;
  try {
    return window.matchMedia('(pointer: coarse)').matches;
  } catch {
    return false;
  }
}

interface UsePullToRefreshOptions {
  enabled?: boolean;
  onRefresh: () => Promise<PullToRefreshOutcome>;
}

export interface PullToRefreshState {
  phase: PullToRefreshPhase;
  pullDistance: number;
  progress: number;
  isDragging: boolean;
}

export function usePullToRefresh({
  enabled = true,
  onRefresh,
}: UsePullToRefreshOptions): PullToRefreshState {
  const [phase, setPhase] = useState<PullToRefreshPhase>('idle');
  const [pullDistance, setPullDistance] = useState(0);
  const [isDragging, setIsDragging] = useState(false);

  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;

  const phaseRef = useRef<PullToRefreshPhase>('idle');
  phaseRef.current = phase;

  const doneTimerRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);

  const clearTimers = useCallback(() => {
    if (doneTimerRef.current !== null) {
      window.clearTimeout(doneTimerRef.current);
      doneTimerRef.current = null;
    }
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return;

    let active = false;
    let startX = 0;
    let startY = 0;
    let lock: 'none' | 'pull' | 'ignore' = 'none';
    let latestPull = 0;
    let crossedThreshold = false;

    const detachActiveListeners = () => {
      window.removeEventListener('touchmove', handleTouchMove);
      window.removeEventListener('touchend', handleTouchEnd);
      window.removeEventListener('touchcancel', handleTouchCancel);
      active = false;
    };

    const scheduleVisualPull = (dist: number) => {
      latestPull = dist;
      if (rafRef.current !== null) return;
      rafRef.current = window.requestAnimationFrame(() => {
        rafRef.current = null;
        if (!active || lock !== 'pull') return;
        setPullDistance(latestPull);
        setPhase(latestPull >= PTR_THRESHOLD_PX ? 'ready' : 'pulling');
      });
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (!active || e.touches.length !== 1) {
        handleTouchCancel();
        return;
      }
      const t = e.touches[0];
      const dx = t.clientX - startX;
      const dy = t.clientY - startY;

      if (lock === 'none') {
        const nextLock = resolvePullLock(dx, dy);
        if (nextLock === 'none') return;
        if (nextLock === 'ignore' || !isAtDocumentTop()) {
          lock = 'ignore';
          detachActiveListeners();
          return;
        }
        lock = 'pull';
        setIsDragging(true);
      }

      if (lock === 'pull') {
        if (dy <= 0) {
          scheduleVisualPull(0);
          return;
        }
        if (e.cancelable) e.preventDefault();
        const dist = computePullDistance(dy);
        if (dist >= PTR_THRESHOLD_PX && !crossedThreshold) {
          crossedThreshold = true;
          try {
            if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
              navigator.vibrate(8);
            }
          } catch {
            // ignore unsupported haptic API
          }
        } else if (dist < PTR_THRESHOLD_PX) {
          crossedThreshold = false;
        }
        scheduleVisualPull(dist);
      }
    };

    const resetToIdle = () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      setIsDragging(false);
      setPullDistance(0);
      setPhase('idle');
    };

    const handleTouchCancel = () => {
      const wasPulling = lock === 'pull';
      detachActiveListeners();
      lock = 'none';
      if (wasPulling && phaseRef.current !== 'refreshing') {
        resetToIdle();
      }
    };

    const handleTouchEnd = () => {
      const wasPulling = lock === 'pull';
      const finalPull = latestPull;
      detachActiveListeners();
      lock = 'none';
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      setIsDragging(false);

      if (!wasPulling) return;

      if (finalPull < PTR_THRESHOLD_PX || phaseRef.current === 'refreshing') {
        resetToIdle();
        return;
      }

      setPhase('refreshing');
      phaseRef.current = 'refreshing';
      setPullDistance(PTR_HOLD_HEIGHT_PX);

      const startedAt = Date.now();
      let timeoutHandle: number | null = null;
      const runRefresh = Promise.race<PullToRefreshOutcome>([
        Promise.resolve()
          .then(() => onRefreshRef.current())
          .catch(() => 'offline' as const),
        new Promise<PullToRefreshOutcome>((resolve) => {
          timeoutHandle = window.setTimeout(() => resolve('offline'), PTR_TIMEOUT_MS);
        }),
      ]);

      void runRefresh.then((outcome) => {
        if (timeoutHandle !== null) window.clearTimeout(timeoutHandle);
        const remainingSpin = Math.max(0, PTR_MIN_SPIN_MS - (Date.now() - startedAt));
        doneTimerRef.current = window.setTimeout(() => {
          if (outcome === 'updating') {
            setPhase('updating');
            phaseRef.current = 'updating';
            return;
          }
          const finalPhase: PullToRefreshPhase = outcome === 'offline' ? 'offline' : 'done';
          setPhase(finalPhase);
          phaseRef.current = finalPhase;
          doneTimerRef.current = window.setTimeout(() => {
            setPullDistance(0);
            setPhase('idle');
            phaseRef.current = 'idle';
          }, PTR_DONE_HOLD_MS);
        }, remainingSpin);
      });
    };

    const handleTouchStart = (e: TouchEvent) => {
      if (active) return;
      if (phaseRef.current !== 'idle') return;
      if (e.touches.length !== 1) return;
      if (!isMobileTouchViewport()) return;
      if (!isAtDocumentTop()) return;
      if (hasOpenModal()) return;
      if (isInteractiveOrIgnoredTarget(e.target)) return;
      if (isInsideScrolledContainer(e.target)) return;

      const t = e.touches[0];
      active = true;
      startX = t.clientX;
      startY = t.clientY;
      lock = 'none';
      latestPull = 0;
      crossedThreshold = false;

      // Only bind non-passive touchmove while a candidate top-of-page gesture is in progress
      window.addEventListener('touchmove', handleTouchMove, { passive: false });
      window.addEventListener('touchend', handleTouchEnd, { passive: true });
      window.addEventListener('touchcancel', handleTouchCancel, { passive: true });
    };

    window.addEventListener('touchstart', handleTouchStart, { passive: true });

    return () => {
      window.removeEventListener('touchstart', handleTouchStart);
      detachActiveListeners();
      clearTimers();
    };
  }, [enabled, clearTimers]);

  const progress = Math.max(0, Math.min(1, pullDistance / PTR_THRESHOLD_PX));

  return {
    phase,
    pullDistance,
    progress,
    isDragging,
  };
}
