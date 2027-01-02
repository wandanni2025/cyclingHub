/**
 * WeChat Pay APIv3 Native QR Checkout, Signature Verification & AES-256-GCM Webhook Service.
 *
 * Pure Node.js (`node:crypto` + `fetch`), zero external dependencies.
 * Supports BOTH WeChat Pay verification modes automatically:
 * 1. WeChat Pay Public Key (`WECHAT_PAY_PUBLIC_KEY_ID` + `WECHAT_PAY_PUBLIC_KEY[_PATH]`) — default for 2025+ merchants.
 * 2. Classic Platform Certificates (`GET /v3/certificates` auto-download + AES-256-GCM decrypt + in-memory cache).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ServerConfig } from '../config/env.ts';
import { MEMBERSHIP_SKUS, type RedeemSku } from './redeemStore.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WECHAT_PAY_API_ORIGIN = 'https://api.mch.weixin.qq.com';
const PLATFORM_CERT_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const WEBHOOK_MAX_SKEW_SEC = 300;
const ORDER_REUSE_WINDOW_MS = 10 * 60 * 1000;
const ORDER_EXPIRE_MS = 2 * 60 * 60 * 1000;

export interface WechatPayRuntimeConfig {
  appId: string;
  mchId: string;
  mchSerialNo: string;
  privateKeyPem: string;
  apiV3Key: string;
  notifyUrl: string;
  publicKeyId: string;
  publicKeyPem: string;
  platformCertPem: string;
  promoActive: boolean;
  configured: boolean;
}

export interface WechatPayOrderRecord {
  orderNo: string;
  userId: string;
  sku: RedeemSku;
  label: string;
  tier: 'pro' | 'pro_race';
  days: number;
  amountFen: number;
  amountYuan: number;
  codeUrl: string;
  status: 'pending' | 'paid' | 'closed' | 'expired';
  createdAt: string;
  expiresAt: string;
  paidAt?: string;
  transactionId?: string;
  payerOpenId?: string;
  lastSyncedAt?: string;
}

interface WechatOrdersDb {
  version: 1;
  orders: Record<string, WechatPayOrderRecord>;
}

const PROMO_PRICE_YUAN: Record<RedeemSku, number> = {
  pro_race: 8.9,
  pro_month: 17.9,
  pro_quarter: 44.9,
  pro_year: 89,
};

const TRIAL_CREDIT_WINDOW_MS = 7 * 86_400_000;

/**
 * Computes the 100% 7-day Trial Pass (`pro_race`) upgrade credit toward an Annual Pass (`pro_year`).
 * Valid within 7 days of purchasing `pro_race` (or while `pro_race` membership is still active)
 * as long as no subsequent `pro_year` order has already consumed it.
 */
export function resolveTrialToAnnualCreditYuan(params: {
  membership?: string | null;
  proExpiresAt?: string | null;
  orders?: Array<{
    sku: string;
    amountYuan: number;
    status: string;
    createdAt: string;
  }> | null;
  promoActive?: boolean;
  nowMs?: number;
}): number {
  const now = params.nowMs ?? Date.now();
  const orders = Array.isArray(params.orders) ? params.orders : [];
  let latestAnnualMs = -Infinity;
  for (const o of orders) {
    if (!o || o.status !== 'paid' || o.sku !== 'pro_year') continue;
    const ms = Date.parse(o.createdAt);
    if (Number.isFinite(ms) && ms > latestAnnualMs) {
      latestAnnualMs = ms;
    }
  }
  let bestCredit = 0;
  let bestTrialMs = -Infinity;
  for (const o of orders) {
    if (!o || o.status !== 'paid' || o.sku !== 'pro_race') continue;
    const ms = Date.parse(o.createdAt);
    const amt = Number(o.amountYuan);
    if (!Number.isFinite(ms) || !Number.isFinite(amt) || amt <= 0 || amt > 15) continue;
    if (ms <= latestAnnualMs) continue;
    if (now - ms <= TRIAL_CREDIT_WINDOW_MS && ms <= now + 60_000 && ms > bestTrialMs) {
      bestTrialMs = ms;
      bestCredit = Math.round(amt * 100) / 100;
    }
  }
  if (bestCredit > 0) return bestCredit;

  if (params.membership === 'pro_race' && params.proExpiresAt) {
    const expMs = Date.parse(params.proExpiresAt);
    if (Number.isFinite(expMs) && expMs > now && expMs > latestAnnualMs) {
      return params.promoActive ? PROMO_PRICE_YUAN.pro_race : MEMBERSHIP_SKUS.pro_race.priceYuan;
    }
  }
  return 0;
}

export function resolveWechatPaySkuAmount(
  sku: RedeemSku,
  promoActive = false,
  trialCreditYuan = 0
): {
  amountYuan: number;
  amountFen: number;
  baseAmountYuan: number;
  creditAppliedYuan: number;
  label: string;
  days: number;
  tier: 'pro' | 'pro_race';
} {
  const spec = MEMBERSHIP_SKUS[sku];
  if (!spec) throw new Error(`无效会员套餐 SKU: ${sku}`);
  const baseAmountYuan = promoActive ? PROMO_PRICE_YUAN[sku] : spec.priceYuan;
  const creditAppliedYuan =
    sku === 'pro_year' && trialCreditYuan > 0
      ? Math.min(15, Math.max(0, Math.round(trialCreditYuan * 100) / 100))
      : 0;
  const amountYuan = Math.max(1, Math.round((baseAmountYuan - creditAppliedYuan) * 100) / 100);
  const amountFen = Math.round(amountYuan * 100);
  const label =
    creditAppliedYuan > 0
      ? `${spec.label}（已抵扣体验卡 ¥${creditAppliedYuan}）`
      : spec.label;
  return {
    amountYuan,
    amountFen,
    baseAmountYuan,
    creditAppliedYuan,
    label,
    days: spec.days,
    tier: spec.tier,
  };
}

export function normalizePemInput(raw?: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  return trimmed.replace(/\\n/g, '\n');
}

export function loadPemFromEnvOrFile(inlinePem?: string, filePath?: string): string {
  const direct = normalizePemInput(inlinePem);
  if (direct) return direct;
  const target = String(filePath || '').trim();
  if (!target) return '';
  try {
    if (fs.existsSync(target)) {
      return fs.readFileSync(target, 'utf-8').trim();
    }
  } catch {
    // ignore unreadable file path
  }
  return '';
}

export function extractCertSerialNo(certPem: string): string {
  if (!certPem) return '';
  try {
    const x509 = new crypto.X509Certificate(certPem);
    return x509.serialNumber.replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
  } catch {
    return '';
  }
}

export function extractPublicKeyFromCertOrPem(pem: string): string {
  const cleaned = normalizePemInput(pem);
  if (!cleaned) return '';
  if (cleaned.includes('BEGIN CERTIFICATE')) {
    const x509 = new crypto.X509Certificate(cleaned);
    return x509.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  }
  return cleaned;
}

export function generateWechatOutTradeNo(nowMs = Date.now()): string {
  const d = new Date(nowMs + 8 * 3600_000);
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}${pad(
    d.getUTCHours()
  )}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;
  const rand = crypto.randomBytes(4).toString('hex').toUpperCase();
  // 3 + 14 + 8 = 25 chars (<= 32 alphanumeric WeChat Pay out_trade_no limit)
  return `CHW${stamp}${rand}`;
}

export function formatWechatRfc3339Cst(epochMs: number): string {
  const d = new Date(epochMs + 8 * 3600_000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(
    d.getUTCHours()
  )}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}+08:00`;
}

// ── APIv3 Signing, Verification & AES-256-GCM Decryption ─────────────

export function buildWechatPayAuthorizationHeader(params: {
  method: 'GET' | 'POST';
  canonicalUrl: string;
  body?: string;
  mchId: string;
  serialNo: string;
  privateKeyPem: string;
  timestamp?: number;
  nonceStr?: string;
}): string {
  const timestamp = params.timestamp ?? Math.floor(Date.now() / 1000);
  const nonceStr = params.nonceStr || crypto.randomBytes(16).toString('hex');
  const bodyStr = params.body ?? '';
  const message = `${params.method}\n${params.canonicalUrl}\n${timestamp}\n${nonceStr}\n${bodyStr}\n`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(message, 'utf8');
  signer.end();
  const signature = signer.sign(params.privateKeyPem, 'base64');
  return (
    `WECHATPAY2-SHA256-RSA2048 ` +
    `mchid="${params.mchId}",` +
    `nonce_str="${nonceStr}",` +
    `signature="${signature}",` +
    `timestamp="${timestamp}",` +
    `serial_no="${params.serialNo}"`
  );
}

export function verifyWechatPaySignature(params: {
  timestamp: string;
  nonce: string;
  body: string;
  signatureBase64: string;
  verifyKeyPem: string;
  nowEpochSec?: number;
  maxSkewSec?: number;
}): { ok: boolean; reason?: string } {
  const ts = Number(params.timestamp);
  if (!Number.isFinite(ts) || ts <= 0) {
    return { ok: false, reason: 'invalid_timestamp' };
  }
  const nowSec = params.nowEpochSec ?? Math.floor(Date.now() / 1000);
  const maxSkew = params.maxSkewSec ?? WEBHOOK_MAX_SKEW_SEC;
  if (Math.abs(nowSec - ts) > maxSkew) {
    return { ok: false, reason: 'timestamp_expired' };
  }
  if (!params.nonce || !params.signatureBase64 || !params.verifyKeyPem) {
    return { ok: false, reason: 'missing_signature_params' };
  }
  try {
    const publicKeyPem = extractPublicKeyFromCertOrPem(params.verifyKeyPem);
    const message = `${params.timestamp}\n${params.nonce}\n${params.body}\n`;
    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(message, 'utf8');
    verifier.end();
    const valid = verifier.verify(publicKeyPem, params.signatureBase64, 'base64');
    return valid ? { ok: true } : { ok: false, reason: 'signature_mismatch' };
  } catch {
    return { ok: false, reason: 'verify_exception' };
  }
}

export function decryptWechatPayResource<T = Record<string, any>>(params: {
  ciphertext: string;
  nonce: string;
  associatedData?: string;
  apiV3Key: string;
}): T {
  const keyBuf = Buffer.from(params.apiV3Key, 'utf8');
  if (keyBuf.length !== 32) {
    throw new Error('WECHAT_API_V3_KEY 必须为 32 字节 UTF-8 字符串');
  }
  const cipherBuf = Buffer.from(params.ciphertext, 'base64');
  if (cipherBuf.length <= 16) {
    throw new Error('密文长度无效');
  }
  const authTag = cipherBuf.subarray(cipherBuf.length - 16);
  const encrypted = cipherBuf.subarray(0, cipherBuf.length - 16);
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    keyBuf,
    Buffer.from(params.nonce, 'utf8')
  );
  if (params.associatedData) {
    decipher.setAAD(Buffer.from(params.associatedData, 'utf8'));
  }
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  return JSON.parse(decrypted.toString('utf8')) as T;
}

// ── Platform Certificate Auto-Cache (for classic platform-cert mode) ──

let platformCertCache: { fetchedAt: number; certsBySerial: Map<string, string> } = {
  fetchedAt: 0,
  certsBySerial: new Map(),
};

export function resetWechatPayPlatformCertCache(): void {
  platformCertCache = { fetchedAt: 0, certsBySerial: new Map() };
}

async function fetchWechatPlatformCertificates(wp: WechatPayRuntimeConfig): Promise<Map<string, string>> {
  const canonicalUrl = '/v3/certificates';
  const authHeader = buildWechatPayAuthorizationHeader({
    method: 'GET',
    canonicalUrl,
    body: '',
    mchId: wp.mchId,
    serialNo: wp.mchSerialNo,
    privateKeyPem: wp.privateKeyPem,
  });
  const resp = await fetch(`${WECHAT_PAY_API_ORIGIN}${canonicalUrl}`, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      'User-Agent': 'CyclingHub-BFF/1.0',
      Authorization: authHeader,
    },
    signal: AbortSignal.timeout(12_000),
  });
  const text = await resp.text();
  if (!resp.ok) {
    throw new Error(`拉取微信支付平台证书失败 (${resp.status}): ${text.slice(0, 200)}`);
  }
  const parsed = JSON.parse(text) as {
    data?: Array<{
      serial_no: string;
      encrypt_certificate?: {
        algorithm: string;
        nonce: string;
        associated_data: string;
        ciphertext: string;
      };
    }>;
  };
  const map = new Map<string, string>();
  for (const item of parsed.data || []) {
    if (!item?.serial_no || !item.encrypt_certificate) continue;
    const keyBuf = Buffer.from(wp.apiV3Key, 'utf8');
    const cipherBuf = Buffer.from(item.encrypt_certificate.ciphertext, 'base64');
    const authTag = cipherBuf.subarray(cipherBuf.length - 16);
    const encrypted = cipherBuf.subarray(0, cipherBuf.length - 16);
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      keyBuf,
      Buffer.from(item.encrypt_certificate.nonce, 'utf8')
    );
    if (item.encrypt_certificate.associated_data) {
      decipher.setAAD(Buffer.from(item.encrypt_certificate.associated_data, 'utf8'));
    }
    decipher.setAuthTag(authTag);
    const certPem = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
    map.set(item.serial_no.toUpperCase(), certPem);
  }
  platformCertCache = { fetchedAt: Date.now(), certsBySerial: map };
  return map;
}

export async function resolveWechatPayVerifyKey(
  wp: WechatPayRuntimeConfig,
  serialHeader: string
): Promise<string | null> {
  const serial = String(serialHeader || '').trim();
  if (!serial) return null;

  // 1. New WeChat Pay Public Key mode (PUB_KEY_ID_...)
  if (wp.publicKeyPem) {
    if (!wp.publicKeyId || serial === wp.publicKeyId) {
      return wp.publicKeyPem;
    }
  }

  // 2. Explicit static platform cert (PEM / file)
  if (wp.platformCertPem) {
    const staticSerial = extractCertSerialNo(wp.platformCertPem);
    if (!staticSerial || staticSerial === serial.toUpperCase()) {
      return wp.platformCertPem;
    }
  }

  // 3. Cached or dynamically fetched platform certificates
  const upperSerial = serial.toUpperCase();
  const cacheFresh = Date.now() - platformCertCache.fetchedAt < PLATFORM_CERT_CACHE_TTL_MS;
  if (cacheFresh && platformCertCache.certsBySerial.has(upperSerial)) {
    return platformCertCache.certsBySerial.get(upperSerial) || null;
  }

  if (wp.mchId && wp.mchSerialNo && wp.privateKeyPem && wp.apiV3Key) {
    try {
      const certs = await fetchWechatPlatformCertificates(wp);
      if (certs.has(upperSerial)) {
        return certs.get(upperSerial) || null;
      }
    } catch {
      // fall through
    }
  }

  return null;
}

// ── Live WeChat Pay APIv3 Calls ───────────────────────────────────────

export async function createWechatNativePayOrder(
  wp: WechatPayRuntimeConfig,
  params: {
    outTradeNo: string;
    description: string;
    amountFen: number;
    attach?: string;
    expiresAtMs: number;
  }
): Promise<{ codeUrl: string }> {
  if (!wp.configured) {
    throw new Error('微信支付商户参数尚未配置完成');
  }
  const canonicalUrl = '/v3/pay/transactions/native';
  const payload: Record<string, any> = {
    appid: wp.appId,
    mchid: wp.mchId,
    description: params.description.slice(0, 120),
    out_trade_no: params.outTradeNo,
    time_expire: formatWechatRfc3339Cst(params.expiresAtMs),
    notify_url: wp.notifyUrl,
    amount: {
      total: params.amountFen,
      currency: 'CNY',
    },
  };
  if (params.attach) {
    payload.attach = params.attach.slice(0, 128);
  }
  const bodyStr = JSON.stringify(payload);
  const authHeader = buildWechatPayAuthorizationHeader({
    method: 'POST',
    canonicalUrl,
    body: bodyStr,
    mchId: wp.mchId,
    serialNo: wp.mchSerialNo,
    privateKeyPem: wp.privateKeyPem,
  });

  const resp = await fetch(`${WECHAT_PAY_API_ORIGIN}${canonicalUrl}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'User-Agent': 'CyclingHub-BFF/1.0',
      Authorization: authHeader,
    },
    body: bodyStr,
    signal: AbortSignal.timeout(15_000),
  });

  const text = await resp.text();
  let parsed: any = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    // non-json response
  }

  if (!resp.ok || !parsed?.code_url) {
    const code = parsed?.code ? `[${parsed.code}] ` : '';
    const msg = parsed?.message || text.slice(0, 180) || `HTTP ${resp.status}`;
    throw new Error(`微信支付下单失败: ${code}${msg}`);
  }
  return { codeUrl: String(parsed.code_url) };
}

export interface WechatPayQueryTransactionResult {
  out_trade_no: string;
  transaction_id?: string;
  trade_state: 'SUCCESS' | 'REFUND' | 'NOTPAY' | 'CLOSED' | 'REVOKED' | 'USERPAYING' | 'PAYERROR';
  trade_state_desc?: string;
  success_time?: string;
  appid?: string;
  mchid?: string;
  payer?: { openid?: string };
  amount?: { total?: number; payer_total?: number; currency?: string };
}

export async function queryWechatPayOrderByOutTradeNo(
  wp: WechatPayRuntimeConfig,
  outTradeNo: string
): Promise<WechatPayQueryTransactionResult> {
  if (!wp.configured) {
    throw new Error('微信支付商户参数尚未配置完成');
  }
  const canonicalUrl = `/v3/pay/transactions/out-trade-no/${encodeURIComponent(
    outTradeNo
  )}?mchid=${encodeURIComponent(wp.mchId)}`;
  const authHeader = buildWechatPayAuthorizationHeader({
    method: 'GET',
    canonicalUrl,
    body: '',
    mchId: wp.mchId,
    serialNo: wp.mchSerialNo,
    privateKeyPem: wp.privateKeyPem,
  });

  const resp = await fetch(`${WECHAT_PAY_API_ORIGIN}${canonicalUrl}`, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      'User-Agent': 'CyclingHub-BFF/1.0',
      Authorization: authHeader,
    },
    signal: AbortSignal.timeout(12_000),
  });

  const text = await resp.text();
  let parsed: any = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    // ignore
  }
  if (!resp.ok || !parsed?.trade_state) {
    const code = parsed?.code ? `[${parsed.code}] ` : '';
    const msg = parsed?.message || text.slice(0, 180) || `HTTP ${resp.status}`;
    throw new Error(`查询微信支付订单失败: ${code}${msg}`);
  }
  return parsed as WechatPayQueryTransactionResult;
}

// ── Persistent WeChat Order Store (`$DATA_DIR/wechat-orders.json`) ────

export function getWechatOrdersFilePath(): string {
  const dir = process.env.DATA_DIR || path.resolve(__dirname, '..', 'data');
  return path.join(dir, 'wechat-orders.json');
}

let cachedOrdersPath = '';
let cachedOrdersMtimeMs = -1;
let cachedOrdersSize = -1;
let cachedOrdersDb: WechatOrdersDb | null = null;

export function resetWechatOrdersStoreCache(): void {
  cachedOrdersPath = '';
  cachedOrdersMtimeMs = -1;
  cachedOrdersSize = -1;
  cachedOrdersDb = null;
}

export function loadWechatOrdersDb(): WechatOrdersDb {
  const filePath = getWechatOrdersFilePath();
  if (!fs.existsSync(filePath)) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    cachedOrdersDb = { version: 1, orders: {} };
    cachedOrdersPath = filePath;
    cachedOrdersMtimeMs = -1;
    cachedOrdersSize = -1;
    return cachedOrdersDb;
  }
  try {
    const stat = fs.statSync(filePath);
    if (
      cachedOrdersDb &&
      cachedOrdersPath === filePath &&
      cachedOrdersMtimeMs === stat.mtimeMs &&
      cachedOrdersSize === stat.size
    ) {
      return cachedOrdersDb;
    }
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    if (parsed && parsed.version === 1 && parsed.orders && typeof parsed.orders === 'object') {
      cachedOrdersDb = { version: 1, orders: parsed.orders };
      cachedOrdersPath = filePath;
      cachedOrdersMtimeMs = stat.mtimeMs;
      cachedOrdersSize = stat.size;
      return cachedOrdersDb;
    }
  } catch {
    // fall through
  }
  cachedOrdersDb = { version: 1, orders: {} };
  cachedOrdersPath = filePath;
  cachedOrdersMtimeMs = -1;
  cachedOrdersSize = -1;
  return cachedOrdersDb;
}

export function saveWechatOrdersDb(db: WechatOrdersDb): void {
  const filePath = getWechatOrdersFilePath();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, filePath);
  const stat = fs.statSync(filePath);
  cachedOrdersDb = db;
  cachedOrdersPath = filePath;
  cachedOrdersMtimeMs = stat.mtimeMs;
  cachedOrdersSize = stat.size;
}

export function findReusablePendingWechatOrder(params: {
  userId: string;
  sku: RedeemSku;
  amountFen: number;
  nowMs?: number;
}): WechatPayOrderRecord | null {
  const nowMs = params.nowMs ?? Date.now();
  const db = loadWechatOrdersDb();
  let best: WechatPayOrderRecord | null = null;
  for (const ord of Object.values(db.orders)) {
    if (!ord || ord.userId !== params.userId || ord.sku !== params.sku) continue;
    if (ord.status !== 'pending' || !ord.codeUrl || ord.amountFen !== params.amountFen) continue;
    const createdMs = Date.parse(ord.createdAt);
    const expiresMs = Date.parse(ord.expiresAt);
    if (!Number.isFinite(createdMs) || !Number.isFinite(expiresMs)) continue;
    if (nowMs - createdMs > ORDER_REUSE_WINDOW_MS) continue;
    if (expiresMs - nowMs < 15 * 60_000) continue;
    if (!best || createdMs > Date.parse(best.createdAt)) {
      best = ord;
    }
  }
  return best;
}

export function getWechatPayOrder(orderNo: string): WechatPayOrderRecord | null {
  const key = String(orderNo || '').trim();
  if (!key) return null;
  const db = loadWechatOrdersDb();
  return db.orders[key] || null;
}

export function upsertWechatPayOrder(record: WechatPayOrderRecord): WechatPayOrderRecord {
  const db = loadWechatOrdersDb();
  db.orders[record.orderNo] = record;
  saveWechatOrdersDb(db);
  return record;
}

export function markWechatPayOrderStatus(
  orderNo: string,
  patch: Partial<Pick<WechatPayOrderRecord, 'status' | 'paidAt' | 'transactionId' | 'payerOpenId' | 'lastSyncedAt'>>
): WechatPayOrderRecord | null {
  const db = loadWechatOrdersDb();
  const existing = db.orders[orderNo];
  if (!existing) return null;
  const updated: WechatPayOrderRecord = {
    ...existing,
    ...patch,
  };
  db.orders[orderNo] = updated;
  saveWechatOrdersDb(db);
  return updated;
}

export function resolveOrderExpireMs(nowMs = Date.now()): number {
  return nowMs + ORDER_EXPIRE_MS;
}

export function resolveWechatPayConfigFromEnv(
  cfg: Pick<ServerConfig, 'wechatPay'>
): WechatPayRuntimeConfig {
  return cfg.wechatPay;
}
