/**
 * Lightweight client-side product analytics SDK for CyclingHub.
 * - Zero external dependencies; resilient against private browsing / storage errors.
 * - Anonymous device ID (`anonId`) in localStorage, tab `sessionId` in sessionStorage.
 * - Batched queue flushing every 4s or 10 events, plus `sendBeacon` flush on unload/hide.
 * - `trackImmediate` uses `sendBeacon` / `keepalive` fetch so OAuth redirects never drop events.
 * - Strictly redacts/drops any sensitive fields (tokens, passwords, emails, redeem codes).
 */
import type { AppRoute } from '../types';
import { safeRandomUUID } from '../utils/dialogCompat';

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

const HEADLESS_OR_BOT_UA_RE =
  /HeadlessChrome|PhantomJS|Playwright|Puppeteer|Selenium|Googlebot|Bingbot|Bytespider|GPTBot|ClaudeBot|CCBot|AhrefsBot|SemrushBot|Scrapy|Lighthouse/i;

function isAutomatedBrowser(): boolean {
  if (typeof navigator === 'undefined') return false;
  if ((navigator as any).webdriver === true) return true;
  return HEADLESS_OR_BOT_UA_RE.test(navigator.userAgent || '');
}

function randomId(prefix: string): string {
  const uuid = safeRandomUUID().replace(/-/g, '').slice(0, 16);
  return `${prefix}_${uuid}`;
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
  if (typeof window === 'undefined' || isAutomatedBrowser()) return;
  initAnalytics();
  queue.push(buildRecord(event, props, durationMs));
  if (queue.length >= MAX_QUEUE_SIZE) {
    flushAnalytics(false);
  } else {
    scheduleFlush();
  }
}

export function trackImmediate(event: string, props?: AnalyticsProps, durationMs?: number): void {
  if (typeof window === 'undefined' || isAutomatedBrowser()) return;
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

  const isPwaStandalone =
    (typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches) ||
    Boolean((window.navigator as any)?.standalone) ||
    window.location.search.includes('source=pwa');

  const rec = buildRecord('page_view', {
    route,
    firstView: isFirstPageView,
    ...(isPwaStandalone && isFirstPageView ? { source: 'pwa' } : {}),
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
  const rawCode = String((err as any)?.code || '').trim().toLowerCase();
  const rawName = String((err as any)?.name || '').trim().toLowerCase();
  const msg = String((err as any)?.message || err || '').toLowerCase();
  if (!msg && !rawCode && !rawName) return 'unknown';

  if (rawCode === 'already_used' || /已被使用|already_used/.test(msg)) return 'redeem_used';
  if (rawCode === 'revoked' || /已失效|撤销|revoked/.test(msg)) return 'redeem_revoked';
  if (rawCode === 'invalid_code' || /无效兑换码|invalid_code/.test(msg)) return 'redeem_invalid';
  if (rawCode === 'mock_pay_disabled' || /mock_pay_disabled|关闭模拟支付/.test(msg)) return 'mock_pay_disabled';
  if (rawCode === 'pro_required' || /pro_required|升级\s*pro|解锁\s*pro|pro\s*会员|会员专属/.test(msg)) return 'pro_required';
  if (rawCode === 'rate_limited' || /尝试次数过多|rate_limited/.test(msg)) return 'rate_limited';
  if (rawCode === 'fit_too_short' || /记录不足\s*\d+\s*秒|误触碎片/.test(msg)) return 'fit_too_short';
  if (rawCode === 'fit_non_activity' || /非骑行秒级活动|课表\/路书\/设备配置/.test(msg)) return 'fit_non_activity';
  if (rawCode === 'fit_non_cycling' || /非骑行运动记录/.test(msg)) return 'fit_non_cycling';
  if (/fit\s*解析|fit\s*文件|fit_parse/.test(msg)) return 'fit_parse';
  if (/number of athletes|athlete.*limit|已达.*上限|名额已满|容量上限/.test(msg)) return 'athlete_limit';
  if (/csrf|oauth.*state|state.*invalid|state.*mismatch/.test(msg)) return 'oauth_state';
  if (rawName === 'typeerror' || /\btypeerror\b|cannot read propert|is not a function|undefined is not/.test(msg)) return 'type_error';

  const statusMatch = msg.match(
    /(?:http[_\s-]*|status[=:\s]*|\()\s*(400|401|403|404|408|413|422|429|500|502|503|504)\b/
  );
  if (statusMatch) return `http_${statusMatch[1]}`;
  const bareStatus = msg.match(/\b(401|403|429|502|503|504)\b/);
  if (bareStatus) return `http_${bareStatus[1]}`;

  if (/timeout|timed out|abort|超时/.test(msg)) return 'timeout';
  if (/密码|验证码|未注册|unauthorized/.test(msg)) return 'auth_invalid';
  if (/parse|解析/.test(msg)) return 'fit_parse';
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
