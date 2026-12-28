/**
 * Authentication helpers for CyclingHub multi-user system.
 * - Password hashing via Node native `crypto.scryptSync` + per-user random salt + timingSafeEqual.
 * - Session tokens hashed with SHA-256 before persistence; delivered via HttpOnly SameSite=Lax cookie.
 * - Supports domestic China phone + SMS OTP and phone/email + password login.
 */
import crypto from 'node:crypto';
import type http from 'node:http';

export const SESSION_COOKIE_NAME = 'chub_sid';
export const SESSION_TTL_SECONDS = 30 * 24 * 3600; // 30 days

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password: string, storedHash?: string): boolean {
  if (!storedHash || !storedHash.startsWith('scrypt$')) return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3) return false;
  const [, salt, hex] = parts;
  const expected = Buffer.from(hex, 'hex');
  const actual = crypto.scryptSync(password, salt, 64);
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

export function generateSessionToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function hashSessionToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function parseCookies(req: http.IncomingMessage): Record<string, string> {
  const header = req.headers.cookie;
  if (!header) return {};
  const out: Record<string, string> = {};
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    out[k] = decodeURIComponent(v);
  }
  return out;
}

export function readSessionTokenFromReq(req: http.IncomingMessage): string | null {
  const cookies = parseCookies(req);
  if (cookies[SESSION_COOKIE_NAME]) return cookies[SESSION_COOKIE_NAME];
  return null;
}

export function buildSessionCookie(rawToken: string): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    'HttpOnly',
    'Path=/',
    'SameSite=Lax',
    `Max-Age=${SESSION_TTL_SECONDS}`,
  ];
  if (process.env.NODE_ENV === 'production') {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function buildClearSessionCookie(): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'HttpOnly',
    'Path=/',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (process.env.NODE_ENV === 'production') {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function normalizePhone(raw: string): string | null {
  const digits = raw.trim().replace(/[\s\-()]/g, '').replace(/^\+?86/, '');
  if (/^1[3-9]\d{9}$/.test(digits)) return digits;
  return null;
}

export function normalizeAccount(raw: string): { normalized: string; kind: 'phone' | 'email' } | null {
  const trimmed = raw.trim().toLowerCase();
  const phone = normalizePhone(trimmed);
  if (phone) return { normalized: phone, kind: 'phone' };
  if (/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed)) {
    return { normalized: trimmed, kind: 'email' };
  }
  return null;
}

export function maskAccount(account: string): string {
  if (account.startsWith('icu:')) return `Intervals.icu #${account.slice(4)}`;
  if (account.startsWith('strava:')) return `Strava #${account.slice(7)}`;
  if (/^1[3-9]\d{9}$/.test(account)) {
    return `${account.slice(0, 3)}****${account.slice(7)}`;
  }
  const [local, domain] = account.split('@');
  if (!domain) return account;
  const visible = local.length <= 2 ? local[0] || '*' : `${local.slice(0, 2)}***`;
  return `${visible}@${domain}`;
}
