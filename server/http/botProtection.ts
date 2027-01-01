/**
 * Lightweight anti-crawler, bot detection, and memory-bounded IP rate limiting
 * for CyclingHub BFF.
 *
 * Design principles:
 * - Zero external dependencies; O(1) amortized lookup with strict Map cap to prevent OOM.
 * - Zero false positives on real mobile/desktop browsers, WeChat WebView (`MicroMessenger`),
 *   PWA standalone clients, Strava Webhooks, and WeChat Pay APIv3 Webhooks.
 * - Protects auth endpoints, SMS OTP, public LLM endpoints, webhooks, and analytics log integrity.
 */

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
}

const MAX_TRACKED_KEYS = 10_000;
const rateBuckets = new Map<string, number[]>();
let lastPruneAt = 0;

/**
 * Known crawler, AI scraper, headless automation, and CLI HTTP client signatures.
 * Intentionally excludes normal browsers, WeChat (`MicroMessenger`), AppleWebKit PWA,
 * Strava webhooks, and WeChat Pay webhooks.
 */
const BOT_UA_RE =
  /\b(?:bot|crawl(?:er|ing)?|spider|slurp|mediapartners|headlesschrome|phantomjs|playwright|puppeteer|selenium|webdriver|scrapy|pyspider|nutch|httrack|heritrix|archiver|webcopier|wget|curl|python-requests|python-urllib|aiohttp|httpx|go-http-client|libwww-perl|lwp-trivial|mechanize|okhttp|axios|node-fetch|undici|java\/\d|apache-httpclient|guzzlehttp|lighthouse|chrome-lighthouse|pagespeed|gtmetrix|pingdom|uptimerobot|statuscake|datadog|newrelicpinger|gptbot|chatgpt-user|oai-searchbot|claudebot|anthropic-ai|ccbot|bytespider|petalbot|ahrefsbot|semrushbot|mj12bot|dotbot|blexbot|dataforseobot|yandexbot|baiduspider|sogou|360spider|bingbot|bingpreview|duckduckbot|applebot|facebookexternalhit|twitterbot|linkedinbot|slackbot|discordbot|telegrambot|whatsapp|pinterestbot|zgrab|masscan|nmap|nikto|sqlmap|nuclei|dirbuster|gobuster|ffuf|wpscan|censys|shodan)\b/i;

/**
 * Paths commonly probed by scanners/crawlers or non-SPA system files that should never
 * pollute client analytics (`events.jsonl`).
 */
const PROBE_OR_NON_APP_PATH_RE =
  /^\/(?:robots\.txt|sitemap(?:[^/]*)\.xml|manifest\.webmanifest|ads\.txt|security\.txt|humans\.txt|favicon\.ico|\.env(?:\..*)?|\.git(?:\/.*)?|\.well-known\/.*|wp-admin(?:\/.*)?|wp-login\.php|wp-content(?:\/.*)?|wp-includes(?:\/.*)?|xmlrpc\.php|phpmyadmin(?:\/.*)?|cgi-bin(?:\/.*)?|actuator(?:\/.*)?|admin(?:\/.*)?|.*\.php)$/i;

/**
 * Standard defensive HTTP headers attached to API responses.
 */
export const API_SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), geolocation=()',
  'X-Robots-Tag': 'noindex, nofollow',
};

export function normalizeUserAgent(uaHeader: string | string[] | undefined): string {
  const raw = Array.isArray(uaHeader) ? uaHeader[0] : uaHeader;
  return typeof raw === 'string' ? raw.trim() : '';
}

export function isLikelyBotUserAgent(uaHeader: string | string[] | undefined): boolean {
  const ua = normalizeUserAgent(uaHeader);
  if (!ua) return true;
  // Never flag WeChat in-app browser even if wrapped by quirky proxy UAs
  if (/MicroMessenger/i.test(ua) && !/HeadlessChrome|Playwright|Puppeteer|Selenium/i.test(ua)) {
    return false;
  }
  return BOT_UA_RE.test(ua);
}

export function isProbeOrNonAppPath(pathname: string | undefined): boolean {
  if (!pathname || typeof pathname !== 'string') return false;
  const clean = pathname.split('?')[0].split('#')[0].trim();
  if (!clean) return false;
  return PROBE_OR_NON_APP_PATH_RE.test(clean);
}

function pruneStaleBuckets(nowMs: number, maxWindowMs: number): void {
  if (nowMs - lastPruneAt < 60_000 && rateBuckets.size < MAX_TRACKED_KEYS) return;
  lastPruneAt = nowMs;
  const cutoff = nowMs - Math.max(maxWindowMs, 10 * 60_000);
  for (const [key, stamps] of rateBuckets.entries()) {
    const fresh = stamps.filter((t) => t > cutoff);
    if (fresh.length === 0) {
      rateBuckets.delete(key);
    } else if (fresh.length !== stamps.length) {
      rateBuckets.set(key, fresh);
    }
  }
  // Hard cap eviction (oldest inserted keys first) if still above MAX_TRACKED_KEYS
  if (rateBuckets.size > MAX_TRACKED_KEYS) {
    const overflow = rateBuckets.size - Math.floor(MAX_TRACKED_KEYS * 0.8);
    let evicted = 0;
    for (const key of rateBuckets.keys()) {
      rateBuckets.delete(key);
      evicted++;
      if (evicted >= overflow) break;
    }
  }
}

export function checkIpRateLimit(
  bucket: string,
  ip: string,
  maxRequests: number,
  windowMs: number,
  nowMs = Date.now()
): RateLimitResult {
  const safeIp = (ip || 'unknown').trim().slice(0, 64) || 'unknown';
  const safeMax = Math.max(1, Math.floor(maxRequests));
  const safeWindow = Math.max(1000, Math.floor(windowMs));

  pruneStaleBuckets(nowMs, safeWindow);

  const key = `${bucket}:${safeIp}`;
  const cutoff = nowMs - safeWindow;
  const prev = rateBuckets.get(key) || [];
  const active = prev.filter((t) => t > cutoff);

  if (active.length >= safeMax) {
    const oldest = active[0] ?? nowMs;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + safeWindow - nowMs) / 1000));
    rateBuckets.set(key, active);
    return { allowed: false, remaining: 0, retryAfterSec };
  }

  active.push(nowMs);
  rateBuckets.set(key, active);
  return {
    allowed: true,
    remaining: Math.max(0, safeMax - active.length),
    retryAfterSec: 0,
  };
}

export function resetBotRateLimiters(): void {
  rateBuckets.clear();
  lastPruneAt = 0;
}
