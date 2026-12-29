/**
 * Lightweight client-side product analytics SDK for CyclingHub.
 * - Zero external dependencies; resilient against private browsing / storage errors.
 * - Anonymous device ID (`anonId`) in localStorage, tab `sessionId` in sessionStorage.
 * - Batched queue flushing every 4s or 10 events, plus `sendBeacon` flush on unload/hide.
 * - `trackImmediate` uses `sendBeacon` / `keepalive` fetch so OAuth redirects never drop events.
 * - Strictly redacts/drops any sensitive fields (tokens, passwords, emails, redeem codes).
 */
import type { AppRoute } from '../types';

type PrimitiveProp = string | number | boolean | null | undefined;
export type AnalyticsProps = Record<string, PrimitiveProp | string[]>;

interface QueuedEvent {
  event: string;
  ts: string;
  anonId: string;
  sessionId: string;
  path: string;
  referrer?: string;
  device: 'mobile' | 'desktop';
  viewport: string;
  durationMs?: number;
  props?: Record<string, string | number | boolean | null>;
}

const ANON_KEY = 'chub_anon_id';
const SESS_KEY = 'chub_sess_id';
const BATCH_URL = '/api/analytics/batch';
const FLUSH_INTERVAL_MS = 4000;
const MAX_QUEUE_SIZE = 10;
const MAX_BEACON_BATCH = 40;
const SENSITIVE_KEY_RE =
  /token|secret|password|passwd|apikey|api_key|authorization|cookie|email|phone|mobile|credential|redeem|rawcode|authcode/i;
const EMAIL_VALUE_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;

let anonIdCache: string | null = null;
let sessionIdCache: string | null = null;
let queue: QueuedEvent[] = [];
let flushTimer: number | null = null;
let initialized = false;
let isFirstPageView = true;

let activeRoute: string | null = null;
let activePath = '/';
let activeRouteEnteredAt = 0;

function randomId(prefix: string): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    }
  } catch {
    // fallback below
  }
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

function getAnonId(): string {
  if (anonIdCache) return anonIdCache;
  try {
    const existing = localStorage.getItem(ANON_KEY);
    if (existing && /^[a-zA-Z0-9_-]{4,64}$/.test(existing)) {
      anonIdCache = existing;
      return existing;
    }
    const created = randomId('a');
    localStorage.setItem(ANON_KEY, created);
    anonIdCache = created;
    return created;
  } catch {
    anonIdCache = randomId('a');
    return anonIdCache;
  }
}

function getSessionId(): string {
  if (sessionIdCache) return sessionIdCache;
  try {
    const existing = sessionStorage.getItem(SESS_KEY);
    if (existing && /^[a-zA-Z0-9_-]{4,64}$/.test(existing)) {
      sessionIdCache = existing;
      return existing;
    }
    const created = randomId('s');
    sessionStorage.setItem(SESS_KEY, created);
    sessionIdCache = created;
    return created;
  } catch {
    sessionIdCache = randomId('s');
    return sessionIdCache;
  }
}

function detectDevice(): 'mobile' | 'desktop' {
  if (typeof window === 'undefined') return 'desktop';
  const narrow = window.innerWidth < 768;
  const mobileUa = /MicroMessenger|iPhone|iPad|iPod|Android|Mobile/i.test(navigator.userAgent || '');
  return narrow || mobileUa ? 'mobile' : 'desktop';
}

function getViewport(): string {
  if (typeof window === 'undefined') return '0x0';
  return `${Math.round(window.innerWidth)}x${Math.round(window.innerHeight)}`;
}

function getSafeReferrer(): string | undefined {
  if (typeof document === 'undefined' || !document.referrer) return undefined;
  try {
    const u = new URL(document.referrer);
    return `${u.origin}${u.pathname}`.slice(0, 160);
  } catch {
    return undefined;
  }
}

function sanitizeProps(
  props?: AnalyticsProps
): Record<string, string | number | boolean | null> | undefined {
  if (!props) return undefined;
  const out: Record<string, string | number | boolean | null> = {};
  let count = 0;
  for (const [k, v] of Object.entries(props)) {
    if (count >= 24 || SENSITIVE_KEY_RE.test(k)) continue;
    if (v === undefined) continue;
    if (v === null || typeof v === 'boolean') {
      out[k] = v;
      count++;
    } else if (typeof v === 'number') {
      if (Number.isFinite(v)) {
        out[k] = Math.round(v * 100) / 100;
        count++;
      }
    } else if (typeof v === 'string') {
      const clean = v.trim();
      if (EMAIL_VALUE_RE.test(clean)) {
        out[k] = '[redacted_email]';
      } else {
        out[k] = clean.slice(0, 140);
      }
      count++;
    } else if (Array.isArray(v)) {
      const joined = v
        .slice(0, 8)
        .map((s) => String(s).trim().slice(0, 32))
        .filter((s) => s && !EMAIL_VALUE_RE.test(s))
        .join(',');
      if (joined) {
        out[k] = joined.slice(0, 140);
        count++;
      }
    }
  }
  return count > 0 ? out : undefined;
}

function buildRecord(event: string, props?: AnalyticsProps, durationMs?: number): QueuedEvent {
  return {
    event: event.trim().toLowerCase(),
    ts: new Date().toISOString(),
    anonId: getAnonId(),
    sessionId: getSessionId(),
    path: typeof window !== 'undefined' ? window.location.pathname : '/',
    device: detectDevice(),
    viewport: getViewport(),
    ...(durationMs !== undefined && Number.isFinite(durationMs)
      ? { durationMs: Math.max(0, Math.round(durationMs)) }
      : {}),
    props: sanitizeProps(props),
  };
}

function sendBatch(events: QueuedEvent[], useBeacon: boolean): void {
  if (events.length === 0 || typeof window === 'undefined') return;
  const payload = JSON.stringify({ events });

  if (useBeacon && typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
    try {
      const blob = new Blob([payload], { type: 'application/json' });
      const queued = navigator.sendBeacon(BATCH_URL, blob);
      if (queued) return;
    } catch {
      // fall through to keepalive fetch
    }
  }

  try {
    void fetch(BATCH_URL, {
      method: 'POST',
      credentials: 'include',
      keepalive: true,
      headers: { 'Content-Type': 'application/json' },
      body: payload,
    }).catch(() => {});
  } catch {
    // ignore
  }
}

export function flushAnalytics(useBeacon = false): void {
  if (flushTimer !== null) {
    window.clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (queue.length === 0) return;
  const batch = queue;
  queue = [];
  for (let i = 0; i < batch.length; i += MAX_BEACON_BATCH) {
    sendBatch(batch.slice(i, i + MAX_BEACON_BATCH), useBeacon);
  }
}

function scheduleFlush(): void {
  if (flushTimer !== null || typeof window === 'undefined') return;
  flushTimer = window.setTimeout(() => {
    flushTimer = null;
    flushAnalytics(false);
  }, FLUSH_INTERVAL_MS);
}

export function initAnalytics(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  const emitLeaveAndFlush = () => {
    if (activeRoute && activeRouteEnteredAt > 0) {
      const dur = Date.now() - activeRouteEnteredAt;
      if (dur >= 300) {
        queue.push(
          buildRecord('page_leave', { route: activeRoute, path: activePath, trigger: 'unload' }, dur)
        );
      }
      activeRouteEnteredAt = Date.now();
    }
    flushAnalytics(true);
  };

  window.addEventListener('pagehide', emitLeaveAndFlush);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      emitLeaveAndFlush();
    } else if (document.visibilityState === 'visible') {
      activeRouteEnteredAt = Date.now();
    }
  });
}

export function track(event: string, props?: AnalyticsProps, durationMs?: number): void {
  if (typeof window === 'undefined') return;
  initAnalytics();
  queue.push(buildRecord(event, props, durationMs));
  if (queue.length >= MAX_QUEUE_SIZE) {
    flushAnalytics(false);
  } else {
    scheduleFlush();
  }
}

export function trackImmediate(event: string, props?: AnalyticsProps, durationMs?: number): void {
  if (typeof window === 'undefined') return;
  initAnalytics();
  const rec = buildRecord(event, props, durationMs);
  sendBatch([rec], true);
}

export function trackPageView(route: AppRoute | 'oauth_callback', path?: string, extra?: AnalyticsProps): void {
  if (typeof window === 'undefined') return;
  initAnalytics();
  const now = Date.now();
  const resolvedPath = path || window.location.pathname;

  if (activeRoute && (activeRoute !== route || activePath !== resolvedPath) && activeRouteEnteredAt > 0) {
    const dur = now - activeRouteEnteredAt;
    if (dur >= 200) {
      queue.push(
        buildRecord('page_leave', { route: activeRoute, path: activePath, trigger: 'route_change' }, dur)
      );
    }
  }

  activeRoute = route;
  activePath = resolvedPath;
  activeRouteEnteredAt = now;

  const rec = buildRecord('page_view', {
    route,
    firstView: isFirstPageView,
    ...(extra || {}),
  });
  if (isFirstPageView) {
    rec.referrer = getSafeReferrer();
    isFirstPageView = false;
  }
  rec.path = resolvedPath;
  queue.push(rec);
  if (queue.length >= MAX_QUEUE_SIZE) {
    flushAnalytics(false);
  } else {
    scheduleFlush();
  }
}

export function classifyClientError(err: unknown): string {
  const msg = String((err as any)?.message || err || '').toLowerCase();
  if (!msg) return 'unknown';
  if (/已被使用|already_used/.test(msg)) return 'redeem_used';
  if (/已失效|撤销|revoked/.test(msg)) return 'redeem_revoked';
  if (/无效兑换码|invalid_code/.test(msg)) return 'redeem_invalid';
  if (/尝试次数过多|rate_limited|429/.test(msg)) return 'rate_limited';
  if (/limit|max|exceed|capacity|403|number of athletes|too many|上限/.test(msg)) return 'athlete_limit';
  if (/timeout|timed out|abort|超时|504|502/.test(msg)) return 'timeout';
  if (/csrf|state/.test(msg)) return 'oauth_state';
  if (/401|密码|验证码|未注册/.test(msg)) return 'auth_invalid';
  if (/pro|会员/.test(msg)) return 'pro_required';
  if (/fit|parse|解析/.test(msg)) return 'fit_parse';
  if (/network|fetch/.test(msg)) return 'network';
  return 'other';
}

export const analytics = {
  init: initAnalytics,
  track,
  trackImmediate,
  trackPageView,
  flush: flushAnalytics,
  classifyError: classifyClientError,
};
