/**
 * Persistent One-Time Redeem Code Pool for CyclingHub (mbd.pub card-key fulfillment).
 * - Stored in a dedicated `$DATA_DIR/redeem-codes.json` (independent of the multi-MB users-db.json)
 *   so batch imports and single-use redemptions are fast, atomic, and isolated.
 * - Reloads automatically whenever the file's mtime/size changes on disk, so CLI imports via
 *   `scripts/generate-redeem-codes.mjs --remote` take effect immediately without downtime.
 * - Strictly single-use for generated codes, with case/space/hyphen-tolerant lookup,
 *   expiry stacking (renewal extends current proExpiresAt instead of overwriting),
 *   and non-downgrade protection (active `pro` never downgrades to `pro_race`).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export type RedeemSku = 'pro_race' | 'pro_month' | 'pro_quarter' | 'pro_year';

export interface MembershipSkuSpec {
  sku: RedeemSku;
  prefix: 'CHR' | 'CHM' | 'CHQ' | 'CHY';
  priceYuan: number;
  days: number;
  tier: 'pro' | 'pro_race';
  label: string;
}

export const MEMBERSHIP_SKUS: Record<RedeemSku, MembershipSkuSpec> = {
  pro_race: {
    sku: 'pro_race',
    prefix: 'CHR',
    priceYuan: 9.9,
    days: 7,
    tier: 'pro_race',
    label: 'Pro 7天体验卡',
  },
  pro_month: {
    sku: 'pro_month',
    prefix: 'CHM',
    priceYuan: 19.9,
    days: 30,
    tier: 'pro',
    label: 'Pro 月卡（30天）',
  },
  pro_quarter: {
    sku: 'pro_quarter',
    prefix: 'CHQ',
    priceYuan: 49.9,
    days: 90,
    tier: 'pro',
    label: 'Pro 季卡（90天）',
  },
  pro_year: {
    sku: 'pro_year',
    prefix: 'CHY',
    priceYuan: 99,
    days: 365,
    tier: 'pro',
    label: 'Pro 年卡（365天）',
  },
};

/** Legacy reusable beta/friend promo codes (disabled in production unless ALLOW_LEGACY_REDEEM_CODES=true). */
export const LEGACY_REDEEM_CODES: Record<
  string,
  { sku: RedeemSku; tier: 'pro' | 'pro_race'; days: number; label: string }
> = {
  CYCLINGPRO2026: { sku: 'pro_year', tier: 'pro', days: 365, label: 'Pro 创始年卡（内测码）' },
  RACE2026: { sku: 'pro_race', tier: 'pro_race', days: 90, label: '单场赛事备赛包（90天内测码）' },
  VIP7DAYS: { sku: 'pro_race', tier: 'pro', days: 7, label: 'Pro 7 天体验卡（内测码）' },
};

/** 32-char unambiguous alphabet (strictly excludes 0, O, 1, I). */
export const REDEEM_CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

export interface RedeemCodeRecord {
  code: string;
  sku: RedeemSku;
  days: number;
  tier: 'pro' | 'pro_race';
  priceYuan: number;
  batch: string;
  createdAt: string;
  usedByUserId: string | null;
  usedAt: string | null;
  revoked: boolean;
}

export interface RedeemCodesDb {
  version: 1;
  codes: Record<string, RedeemCodeRecord>;
}

export function getRedeemCodesFilePath(): string {
  const dir = process.env.DATA_DIR || path.resolve(__dirname, '..', 'data');
  return path.join(dir, 'redeem-codes.json');
}

function emptyRedeemDb(): RedeemCodesDb {
  return { version: 1, codes: {} };
}

let cachedFilePath = '';
let cachedMtimeMs = -1;
let cachedSize = -1;
let cachedDb: RedeemCodesDb | null = null;

export function resetRedeemStoreCache(): void {
  cachedFilePath = '';
  cachedMtimeMs = -1;
  cachedSize = -1;
  cachedDb = null;
}

export function loadRedeemCodesDb(): RedeemCodesDb {
  const filePath = getRedeemCodesFilePath();
  const dir = path.dirname(filePath);
  if (!fs.existsSync(filePath)) {
    fs.mkdirSync(dir, { recursive: true });
    cachedDb = emptyRedeemDb();
    cachedFilePath = filePath;
    cachedMtimeMs = -1;
    cachedSize = -1;
    return cachedDb;
  }

  try {
    const stat = fs.statSync(filePath);
    if (
      cachedDb &&
      cachedFilePath === filePath &&
      cachedMtimeMs === stat.mtimeMs &&
      cachedSize === stat.size
    ) {
      return cachedDb;
    }
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    if (parsed && parsed.version === 1 && parsed.codes && typeof parsed.codes === 'object') {
      cachedDb = { version: 1, codes: parsed.codes };
      cachedFilePath = filePath;
      cachedMtimeMs = stat.mtimeMs;
      cachedSize = stat.size;
      return cachedDb;
    }
  } catch {
    // fall back to empty DB if unreadable
  }
  cachedDb = emptyRedeemDb();
  cachedFilePath = filePath;
  cachedMtimeMs = -1;
  cachedSize = -1;
  return cachedDb;
}

export function saveRedeemCodesDb(db: RedeemCodesDb): void {
  const filePath = getRedeemCodesFilePath();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, filePath);
  const stat = fs.statSync(filePath);
  cachedDb = db;
  cachedFilePath = filePath;
  cachedMtimeMs = stat.mtimeMs;
  cachedSize = stat.size;
}

/** Normalize user-pasted code: strip whitespace/invisible chars, unify dashes, uppercase. */
export function normalizeRedeemCodeInput(raw: string): { normalized: string; compact: string } {
  const stripped = String(raw || '')
    .replace(/[\u200B-\u200D\uFEFF\s\u3000]+/g, '')
    .replace(/[\u2010-\u2015\u2212_]+/g, '-')
    .toUpperCase();
  const compact = stripped.replace(/-/g, '');
  return { normalized: stripped, compact };
}

function randomChunk(len: number): string {
  let out = '';
  for (let i = 0; i < len; i++) {
    out += REDEEM_CODE_ALPHABET[crypto.randomInt(0, REDEEM_CODE_ALPHABET.length)];
  }
  return out;
}

/** Generate unique one-time codes for a SKU (does NOT persist until imported). */
export function generateOneTimeCodes(params: {
  sku: RedeemSku;
  count: number;
  batch: string;
  existingCodes?: Set<string>;
  nowIso?: string;
}): RedeemCodeRecord[] {
  const spec = MEMBERSHIP_SKUS[params.sku];
  if (!spec) throw new Error(`未知 SKU: ${params.sku}`);
  const count = Math.max(1, Math.floor(params.count));
  const seen = params.existingCodes ? new Set(params.existingCodes) : new Set<string>();
  const nowIso = params.nowIso || new Date().toISOString();
  const out: RedeemCodeRecord[] = [];

  while (out.length < count) {
    const code = `${spec.prefix}-${randomChunk(4)}-${randomChunk(4)}`;
    if (seen.has(code)) continue;
    seen.add(code);
    out.push({
      code,
      sku: spec.sku,
      days: spec.days,
      tier: spec.tier,
      priceYuan: spec.priceYuan,
      batch: params.batch,
      createdAt: nowIso,
      usedByUserId: null,
      usedAt: null,
      revoked: false,
    });
  }
  return out;
}

/** Insert new records into the persistent redeem code pool without overwriting existing codes. */
export function importRedeemCodes(records: RedeemCodeRecord[]): { added: number; skipped: number; total: number } {
  const db = loadRedeemCodesDb();
  let added = 0;
  let skipped = 0;
  for (const rec of records) {
    if (!rec?.code || db.codes[rec.code]) {
      skipped++;
      continue;
    }
    db.codes[rec.code] = {
      code: rec.code,
      sku: rec.sku,
      days: rec.days,
      tier: rec.tier,
      priceYuan: rec.priceYuan,
      batch: rec.batch,
      createdAt: rec.createdAt || new Date().toISOString(),
      usedByUserId: rec.usedByUserId || null,
      usedAt: rec.usedAt || null,
      revoked: Boolean(rec.revoked),
    };
    added++;
  }
  saveRedeemCodesDb(db);
  return { added, skipped, total: Object.keys(db.codes).length };
}

export function findRedeemCodeRecord(rawInput: string): RedeemCodeRecord | null {
  const { normalized, compact } = normalizeRedeemCodeInput(rawInput);
  if (!compact) return null;
  const db = loadRedeemCodesDb();
  if (db.codes[normalized]) return db.codes[normalized];
  // Fallback: match ignoring hyphens (e.g. CHM7K9P3WQX -> CHM-7K9P-3WQX)
  if (/^CH[RMQY][2-9A-HJ-NP-Z]{8}$/.test(compact)) {
    const canonical = `${compact.slice(0, 3)}-${compact.slice(3, 7)}-${compact.slice(7, 11)}`;
    if (db.codes[canonical]) return db.codes[canonical];
  }
  for (const rec of Object.values(db.codes)) {
    if (rec.code.replace(/-/g, '') === compact) return rec;
  }
  return null;
}

export function computeStackedMembership(params: {
  currentTier: 'free' | 'pro_race' | 'pro';
  currentExpiresAt?: string | null;
  addTier: 'pro' | 'pro_race';
  addDays: number;
  nowMs?: number;
}): { membership: 'pro' | 'pro_race'; proExpiresAt: string; extended: boolean } {
  const nowMs = params.nowMs ?? Date.now();
  const curExpMs = params.currentExpiresAt ? Date.parse(params.currentExpiresAt) : NaN;
  const isCurrentlyActive =
    params.currentTier !== 'free' && Number.isFinite(curExpMs) && curExpMs > nowMs;
  const baseMs = isCurrentlyActive ? curExpMs : nowMs;
  const proExpiresAt = new Date(baseMs + params.addDays * 86_400_000).toISOString();
  // Never downgrade an active full `pro` member to `pro_race` when stacking a 7-day sprint code
  const membership: 'pro' | 'pro_race' =
    isCurrentlyActive && params.currentTier === 'pro' ? 'pro' : params.addTier;
  return { membership, proExpiresAt, extended: isCurrentlyActive };
}

export type ConsumeRedeemResult =
  | {
      ok: true;
      source: 'pool' | 'legacy';
      code: string;
      sku: RedeemSku;
      tier: 'pro' | 'pro_race';
      days: number;
      priceYuan: number;
      label: string;
      channel: 'mbd_redeem' | 'redeem';
    }
  | {
      ok: false;
      reason: 'invalid_code' | 'already_used' | 'revoked';
      error: string;
    };

/**
 * Atomically validate and consume a one-time code from the pool (or legacy code if enabled).
 * Caller should verify user existence BEFORE calling so consumption only happens for valid accounts.
 */
export function consumeRedeemCode(params: {
  rawCode: string;
  userId: string;
  allowLegacyCodes: boolean;
  nowIso?: string;
}): ConsumeRedeemResult {
  const { normalized, compact } = normalizeRedeemCodeInput(params.rawCode);
  if (!compact || compact.length < 4) {
    return { ok: false, reason: 'invalid_code', error: '无效兑换码，请检查输入是否正确' };
  }

  const db = loadRedeemCodesDb();
  let matchedKey: string | null = db.codes[normalized] ? normalized : null;
  if (!matchedKey && /^CH[RMQY][2-9A-HJ-NP-Z]{8}$/.test(compact)) {
    const canonical = `${compact.slice(0, 3)}-${compact.slice(3, 7)}-${compact.slice(7, 11)}`;
    if (db.codes[canonical]) matchedKey = canonical;
  }
  if (!matchedKey) {
    for (const key of Object.keys(db.codes)) {
      if (key.replace(/-/g, '') === compact) {
        matchedKey = key;
        break;
      }
    }
  }

  if (matchedKey) {
    const rec = db.codes[matchedKey];
    if (rec.revoked) {
      return { ok: false, reason: 'revoked', error: '该兑换码已失效，请联系客服核实' };
    }
    if (rec.usedByUserId || rec.usedAt) {
      return { ok: false, reason: 'already_used', error: '该兑换码已被使用' };
    }
    rec.usedByUserId = params.userId;
    rec.usedAt = params.nowIso || new Date().toISOString();
    saveRedeemCodesDb(db);
    const spec = MEMBERSHIP_SKUS[rec.sku];
    return {
      ok: true,
      source: 'pool',
      code: rec.code,
      sku: rec.sku,
      tier: rec.tier,
      days: rec.days,
      priceYuan: rec.priceYuan ?? spec?.priceYuan ?? 0,
      label: spec?.label || `${rec.days}天会员`,
      channel: 'mbd_redeem',
    };
  }

  if (params.allowLegacyCodes) {
    const legacy = LEGACY_REDEEM_CODES[compact];
    if (legacy) {
      return {
        ok: true,
        source: 'legacy',
        code: compact,
        sku: legacy.sku,
        tier: legacy.tier,
        days: legacy.days,
        priceYuan: 0,
        label: legacy.label,
        channel: 'redeem',
      };
    }
  }

  return { ok: false, reason: 'invalid_code', error: '无效兑换码，请检查输入是否正确' };
}

export function resolveDomesticPayPolicy(opts: {
  nodeEnv?: string;
  realPayConfigured: boolean;
}): { mockPayAllowed: boolean; realPayConfigured: boolean } {
  const isProd = opts.nodeEnv === 'production';
  return {
    mockPayAllowed: !isProd && !opts.realPayConfigured,
    realPayConfigured: opts.realPayConfigured,
  };
}

// ── Simple In-Memory Sliding-Window Brute-Force Rate Limiter ──
const failBuckets = new Map<string, number[]>();
const RATE_WINDOW_MS = 10 * 60_000;

export function resetRedeemRateLimiter(): void {
  failBuckets.clear();
}

export function checkRedeemRateLimit(
  key: string,
  maxFailures = 8,
  nowMs = Date.now()
): { allowed: boolean; retryAfterSec: number } {
  const arr = (failBuckets.get(key) || []).filter((t) => nowMs - t < RATE_WINDOW_MS);
  if (arr.length === 0) failBuckets.delete(key);
  else failBuckets.set(key, arr);

  if (arr.length >= maxFailures) {
    const oldest = arr[0];
    const retryAfterSec = Math.max(1, Math.ceil((RATE_WINDOW_MS - (nowMs - oldest)) / 1000));
    return { allowed: false, retryAfterSec };
  }
  return { allowed: true, retryAfterSec: 0 };
}

export function recordRedeemFailure(key: string, nowMs = Date.now()): void {
  const arr = (failBuckets.get(key) || []).filter((t) => nowMs - t < RATE_WINDOW_MS);
  arr.push(nowMs);
  failBuckets.set(key, arr);
}
