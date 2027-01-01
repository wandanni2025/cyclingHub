/**
 * Lightweight, non-blocking append-only product analytics logger for CyclingHub BFF.
 * - Writes NDJSON lines to `$DATA_DIR/events.jsonl` (defaults to `server/data/events.jsonl`).
 * - Strictly redacts/drops sensitive fields (tokens, passwords, emails, API keys, redeem codes).
 * - Never blocks or throws into business request paths.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export type AnalyticsSource = 'client' | 'server';

export interface AnalyticsEventRecord {
  ts: string;
  date: string; // YYYY-MM-DD (Asia/Shanghai UTC+8)
  source: AnalyticsSource;
  event: string;
  userId: string | null;
  anonId?: string;
  sessionId?: string;
  path?: string;
  referrer?: string;
  device?: 'mobile' | 'desktop';
  viewport?: string;
  ua?: string;
  durationMs?: number;
  props?: Record<string, string | number | boolean | null>;
}

export interface RawClientAnalyticsEvent {
  event?: unknown;
  ts?: unknown;
  anonId?: unknown;
  sessionId?: unknown;
  path?: unknown;
  referrer?: unknown;
  device?: unknown;
  viewport?: unknown;
  durationMs?: unknown;
  props?: unknown;
}

const SENSITIVE_KEY_RE =
  /token|secret|password|passwd|apikey|api_key|authorization|cookie|email|phone|mobile|credential|redeem|rawcode|authcode/i;
const EMAIL_VALUE_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const EVENT_NAME_RE = /^[a-z0-9_.:-]{1,64}$/;

let dirReadyFor: string | null = null;

export function getEventsFilePath(): string {
  const dataDir = process.env.DATA_DIR || path.resolve(__dirname, '..', 'data');
  return path.join(dataDir, 'events.jsonl');
}

function getChinaDateYmd(ms = Date.now()): string {
  return new Date(ms + 8 * 3600_000).toISOString().slice(0, 10);
}

function ensureEventsDir(filePath: string): void {
  const dir = path.dirname(filePath);
  if (dirReadyFor === dir) return;
  try {
    fs.mkdirSync(dir, { recursive: true });
    dirReadyFor = dir;
  } catch {
    // ignore; appendFile error callback will stay silent
  }
}

function sanitizeString(val: string, maxLen = 160): string {
  const trimmed = val.trim();
  if (!trimmed) return '';
  if (EMAIL_VALUE_RE.test(trimmed)) return '[redacted_email]';
  if (/^bearer\s+/i.test(trimmed) || /^eyJ[a-zA-Z0-9_-]{20,}/.test(trimmed)) {
    return '[redacted_token]';
  }
  return trimmed.slice(0, maxLen);
}

export function sanitizeProps(
  input: unknown
): Record<string, string | number | boolean | null> | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const out: Record<string, string | number | boolean | null> = {};
  let count = 0;
  for (const [rawKey, rawVal] of Object.entries(input as Record<string, unknown>)) {
    if (count >= 24) break;
    const key = String(rawKey).trim().slice(0, 48);
    if (!key || SENSITIVE_KEY_RE.test(key)) continue;
    if (rawVal === null || rawVal === undefined) {
      out[key] = null;
      count++;
    } else if (typeof rawVal === 'boolean') {
      out[key] = rawVal;
      count++;
    } else if (typeof rawVal === 'number') {
      if (Number.isFinite(rawVal)) {
        out[key] = Math.round(rawVal * 100) / 100;
        count++;
      }
    } else if (typeof rawVal === 'string') {
      out[key] = sanitizeString(rawVal, 160);
      count++;
    } else if (Array.isArray(rawVal)) {
      const compact = rawVal
        .slice(0, 8)
        .map((item) => (typeof item === 'string' ? sanitizeString(item, 40) : String(item).slice(0, 24)))
        .filter(Boolean)
        .join(',');
      if (compact) {
        out[key] = compact.slice(0, 160);
        count++;
      }
    }
  }
  return count > 0 ? out : undefined;
}

export function normalizeEventName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const name = raw.trim().toLowerCase().replace(/\s+/g, '_');
  if (!EVENT_NAME_RE.test(name)) return null;
  return name;
}

export function summarizeUserAgent(uaHeader: string | string[] | undefined): string | undefined {
  const ua = Array.isArray(uaHeader) ? uaHeader[0] : uaHeader;
  if (!ua || typeof ua !== 'string') return undefined;
  const flags: string[] = [];
  if (/MicroMessenger/i.test(ua)) flags.push('wechat');
  if (/iPhone|iPad|iPod/i.test(ua)) flags.push('ios');
  else if (/Android/i.test(ua)) flags.push('android');
  else if (/Mac OS X|Macintosh/i.test(ua)) flags.push('mac');
  else if (/Windows/i.test(ua)) flags.push('win');
  else if (/Linux/i.test(ua)) flags.push('linux');
  if (/Edg\//i.test(ua)) flags.push('edge');
  else if (/Chrome\//i.test(ua)) flags.push('chrome');
  else if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) flags.push('safari');
  else if (/Firefox\//i.test(ua)) flags.push('firefox');
  return flags.length > 0 ? flags.join('/') : 'other';
}

export function classifyErrorCategory(err: unknown): string {
  const rawCode = String((err as any)?.code || '').trim().toLowerCase();
  const rawName = String((err as any)?.name || '').trim().toLowerCase();
  const msg = String((err as any)?.message || err || '').toLowerCase();
  if (!msg && !rawCode && !rawName) return 'unknown';

  if (rawCode === 'pro_required') return 'pro_required';
  if (rawCode === 'mock_pay_disabled') return 'mock_pay_disabled';
  if (rawCode === 'rate_limited') return 'rate_limited';
  if (rawCode === 'auth_required') return 'http_401';
  if (rawCode === 'fit_too_short') return 'fit_too_short';
  if (rawCode === 'fit_non_activity') return 'fit_non_activity';
  if (rawCode === 'fit_non_cycling') return 'fit_non_cycling';

  if (/mock_pay_disabled|关闭模拟支付/.test(msg)) return 'mock_pay_disabled';
  if (/pro_required|升级\s*pro|解锁\s*pro|pro\s*会员|会员专属/.test(msg)) return 'pro_required';
  if (/记录不足\s*\d+\s*秒|误触碎片/.test(msg)) return 'fit_too_short';
  if (/非骑行秒级活动|课表\/路书\/设备配置/.test(msg)) return 'fit_non_activity';
  if (/非骑行运动记录/.test(msg)) return 'fit_non_cycling';
  if (/fit\s*解析|fit\s*文件|fit_parse/.test(msg)) return 'fit_parse';
  if (/number of athletes|athlete.*limit|已达.*上限|名额已满|容量上限/.test(msg)) return 'rate_or_athlete_limit';
  if (/csrf|oauth.*state|state.*invalid|state.*mismatch/.test(msg)) return 'oauth_state';
  if (rawName === 'typeerror' || /\btypeerror\b|cannot read propert|is not a function|undefined is not/.test(msg)) return 'type_error';

  const statusMatch = msg.match(
    /(?:http[_\s-]*|status[=:\s]*|\()\s*(400|401|403|404|408|413|422|429|500|502|503|504)\b/
  );
  if (statusMatch) return `http_${statusMatch[1]}`;
  const bareStatus = msg.match(/\b(401|403|429|502|503|504)\b/);
  if (bareStatus) return `http_${bareStatus[1]}`;

  if (/timeout|timed out|abort|超时/.test(msg)) return 'timeout';
  if (/unauthorized|invalid.*token|expired|密码|未注册|验证码/.test(msg)) return 'auth_invalid';
  if (/too many|rate.?limit|配额/.test(msg)) return 'rate_or_athlete_limit';
  if (/network|fetch failed|econn|enotfound|socket hang up/.test(msg)) return 'network';
  if (/api key|invalid.*param|bad request/.test(msg)) return 'bad_request';
  if (/parse|解析/.test(msg)) return 'fit_parse';
  return 'other';
}

const ROTATE_CHECK_INTERVAL_MS = 30 * 60_000;
const ROTATE_THRESHOLD_BYTES = 6 * 1024 * 1024; // Rotate older than 35d once active file > 6MB
const HOT_WINDOW_DAYS = 35;
let lastRotateCheckAt = 0;
let rotationInProgress = false;

export function rotateEventsLogIfNeeded(filePath = getEventsFilePath(), nowMs = Date.now()): boolean {
  if (rotationInProgress) return false;
  try {
    if (!fs.existsSync(filePath)) return false;
    const stat = fs.statSync(filePath);
    if (stat.size < ROTATE_THRESHOLD_BYTES) return false;

    rotationInProgress = true;
    const cutoffYmd = getChinaDateYmd(nowMs - HOT_WINDOW_DAYS * 86_400_000);
    const raw = fs.readFileSync(filePath, 'utf-8');
    const lines = raw.split(/\r?\n/);
    const keepLines: string[] = [];
    const archiveByMonth = new Map<string, string[]>();

    for (const line of lines) {
      if (!line.trim()) continue;
      const dateMatch = line.match(/"date"\s*:\s*"(\d{4}-\d{2}-\d{2})"/);
      const ymd = dateMatch ? dateMatch[1] : '';
      if (ymd && ymd < cutoffYmd) {
        const ym = ymd.slice(0, 7);
        let bucket = archiveByMonth.get(ym);
        if (!bucket) {
          bucket = [];
          archiveByMonth.set(ym, bucket);
        }
        bucket.push(line);
      } else {
        keepLines.push(line);
      }
    }

    if (archiveByMonth.size === 0) return false;

    const archiveDir = path.join(path.dirname(filePath), 'archive');
    fs.mkdirSync(archiveDir, { recursive: true });
    for (const [ym, archivedLines] of archiveByMonth.entries()) {
      const archPath = path.join(archiveDir, `events-${ym}.jsonl`);
      fs.appendFileSync(archPath, `${archivedLines.join('\n')}\n`, {
        encoding: 'utf-8',
        mode: 0o600,
      });
    }

    const tmpPath = `${filePath}.rot.tmp`;
    fs.writeFileSync(
      tmpPath,
      keepLines.length > 0 ? `${keepLines.join('\n')}\n` : '',
      { encoding: 'utf-8', mode: 0o600 }
    );
    fs.renameSync(tmpPath, filePath);
    return true;
  } catch {
    return false;
  } finally {
    rotationInProgress = false;
  }
}

function appendRecords(records: AnalyticsEventRecord[]): void {
  if (records.length === 0) return;
  try {
    const filePath = getEventsFilePath();
    ensureEventsDir(filePath);
    const now = Date.now();
    if (now - lastRotateCheckAt > ROTATE_CHECK_INTERVAL_MS) {
      lastRotateCheckAt = now;
      rotateEventsLogIfNeeded(filePath, now);
    }
    const payload = `${records.map((r) => JSON.stringify(r)).join('\n')}\n`;
    fs.appendFile(filePath, payload, { encoding: 'utf-8', mode: 0o600 }, () => {
      // swallow IO errors so analytics never impact users
    });
  } catch {
    // ignore
  }
}

function sanitizeSafePath(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const noQuery = trimmed.split('?')[0].split('#')[0];
  return noQuery.startsWith('/') ? noQuery.slice(0, 120) : `/${noQuery.slice(0, 119)}`;
}

function sanitizeReferrer(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const u = new URL(trimmed);
    return `${u.origin}${u.pathname}`.slice(0, 160);
  } catch {
    return sanitizeString(trimmed.split('?')[0], 120);
  }
}

function sanitizeId(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9_-]/g, '');
  return cleaned ? cleaned.slice(0, 64) : undefined;
}

export function ingestClientEvents(
  rawEvents: RawClientAnalyticsEvent[],
  ctx: { userId: string | null; uaHeader?: string | string[] }
): number {
  if (!Array.isArray(rawEvents) || rawEvents.length === 0) return 0;
  const uaSummary = summarizeUserAgent(ctx.uaHeader);
  const nowMs = Date.now();
  const records: AnalyticsEventRecord[] = [];

  for (const raw of rawEvents.slice(0, 50)) {
    if (!raw || typeof raw !== 'object') continue;
    const event = normalizeEventName(raw.event);
    if (!event) continue;

    let tsIso = new Date(nowMs).toISOString();
    let dateMs = nowMs;
    if (typeof raw.ts === 'string') {
      const parsedMs = Date.parse(raw.ts);
      // Accept client timestamp only within ±24h to guard against wildly skewed clocks
      if (Number.isFinite(parsedMs) && Math.abs(parsedMs - nowMs) < 86_400_000) {
        tsIso = new Date(parsedMs).toISOString();
        dateMs = parsedMs;
      }
    }

    const device =
      raw.device === 'mobile' || raw.device === 'desktop'
        ? raw.device
        : uaSummary && /ios|android|wechat/.test(uaSummary)
          ? 'mobile'
          : undefined;

    const viewport =
      typeof raw.viewport === 'string' && /^\d{2,5}x\d{2,5}$/.test(raw.viewport.trim())
        ? raw.viewport.trim()
        : undefined;

    const durationMs =
      typeof raw.durationMs === 'number' && Number.isFinite(raw.durationMs) && raw.durationMs >= 0
        ? Math.min(86_400_000, Math.round(raw.durationMs))
        : undefined;

    records.push({
      ts: tsIso,
      date: getChinaDateYmd(dateMs),
      source: 'client',
      event,
      userId: ctx.userId,
      anonId: sanitizeId(raw.anonId),
      sessionId: sanitizeId(raw.sessionId),
      path: sanitizeSafePath(raw.path),
      referrer: sanitizeReferrer(raw.referrer),
      device,
      viewport,
      ua: uaSummary,
      ...(durationMs !== undefined ? { durationMs } : {}),
      props: sanitizeProps(raw.props),
    });
  }

  appendRecords(records);
  return records.length;
}

export function trackServerEvent(
  eventName: string,
  opts?: {
    userId?: string | null;
    path?: string;
    durationMs?: number;
    props?: Record<string, unknown>;
  }
): void {
  const event = normalizeEventName(eventName);
  if (!event) return;
  const nowMs = Date.now();
  const durationMs =
    typeof opts?.durationMs === 'number' && Number.isFinite(opts.durationMs) && opts.durationMs >= 0
      ? Math.round(opts.durationMs)
      : undefined;

  appendRecords([
    {
      ts: new Date(nowMs).toISOString(),
      date: getChinaDateYmd(nowMs),
      source: 'server',
      event,
      userId: opts?.userId ?? null,
      path: sanitizeSafePath(opts?.path),
      ...(durationMs !== undefined ? { durationMs } : {}),
      props: sanitizeProps(opts?.props),
    },
  ]);
}
