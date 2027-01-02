/**
 * Safe runtime environment loader for CyclingHub BFF.
 * - Loads repo .env without overwriting already-exported process.env values.
 * - For local dev convenience, optionally resolves StepFun key in-memory from
 *   LOCALAGENT_ENV_PATH (/Users/danni/Documents/localagent/data/.env) when
 *   STEPFUN_API_KEY is not explicitly provided.
 * - NEVER logs or prints any secret value.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  extractCertSerialNo,
  loadPemFromEnvOrFile,
  type WechatPayRuntimeConfig,
} from '../services/wechatPay.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..');

function parseDotEnvFile(filePath: string): Record<string, string> {
  if (!fs.existsSync(filePath)) return {};
  const map: Record<string, string> = {};
  const lines = fs.readFileSync(filePath, 'utf-8').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const k = line.slice(0, eq).trim();
    let v = line.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    map[k] = v;
  }
  return map;
}

const repoEnv = parseDotEnvFile(path.join(repoRoot, '.env'));
for (const [k, v] of Object.entries(repoEnv)) {
  if (!process.env[k]) process.env[k] = v;
}

const localAgentEnvPath =
  process.env.LOCALAGENT_ENV_PATH || '/Users/danni/Documents/localagent/data/.env';
const localAgentEnv =
  process.env.NODE_ENV === 'production' ? {} : parseDotEnvFile(localAgentEnvPath);

const localMcpEnvPath =
  process.env.LOCAL_MCP_ENV_PATH || '/Users/danni/Developer/cycling-coach-cloud-mcp/.env';
const localMcpEnv =
  process.env.NODE_ENV === 'production' ? {} : parseDotEnvFile(localMcpEnvPath);

export interface ServerConfig {
  port: number;
  allowedOrigin: string;
  deployRegion: string;
  tokenVaultSecret: string;
  stepfunBaseUrl: string;
  stepfunModel: string;
  stepfunApiKey: string;
  stepfunSource: 'env' | 'localagent_dev' | 'unconfigured';
  coachChatProvider: 'gemini' | 'stepfun';
  geminiApiKey: string;
  geminiBaseUrl: string;
  geminiProxySecret: string;
  geminiCoachModel: string;
  geminiCoachThinkingLevel: 'MINIMAL' | 'LOW' | 'MEDIUM' | 'HIGH';
  icuClientId: string;
  icuClientSecret: string;
  localDevIcuApiKey: string;
  localDevIcuAthleteId: string;
  stravaClientId: string;
  stravaClientSecret: string;
  stravaAthleteLimit: number;
  localDevStravaAccessToken: string;
  localDevStravaRefreshToken: string;
  stravaWebhookVerifyToken: string;
  overseasRelayUrl: string;
  overseasRelaySecret: string;
  allowLegacyRedeemCodes: boolean;
  realDomesticPayConfigured: boolean;
  wechatPay: WechatPayRuntimeConfig;
  mbd: {
    storeUrl: string;
    urls: {
      pro_race: string;
      pro_month: string;
      pro_quarter: string;
      pro_year: string;
    };
  };
}

function sanitizeHttpUrl(raw?: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  try {
    const u = new URL(trimmed);
    if (u.protocol === 'https:' || u.protocol === 'http:') return u.toString();
  } catch {
    // ignore malformed URL
  }
  return '';
}

export function getServerConfig(): ServerConfig {
  const directStepKey = process.env.STEPFUN_API_KEY || '';
  const fallbackStepKey = !directStepKey ? localAgentEnv.STEP_AUDIO_API_KEY || '' : '';
  const stepfunApiKey = directStepKey || fallbackStepKey;
  const stepfunSource: ServerConfig['stepfunSource'] = directStepKey
    ? 'env'
    : fallbackStepKey
      ? 'localagent_dev'
      : 'unconfigured';

  const rawBase =
    process.env.STEPFUN_BASE_URL ||
    localAgentEnv.STEP_AUDIO_BASE_URL ||
    'https://api.stepfun.com';
  const stepfunBaseUrl = rawBase.replace(/\/+$/, '').endsWith('/v1')
    ? rawBase.replace(/\/+$/, '')
    : `${rawBase.replace(/\/+$/, '')}/v1`;

  const geminiApiKey = (process.env.GEMINI_API_KEY || '').trim();
  const geminiBaseUrl = (
    process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com'
  )
    .trim()
    .replace(/\/+$/, '');
  const geminiProxySecret = (process.env.GEMINI_PROXY_SECRET || '').trim();
  const geminiCoachModel = (process.env.GEMINI_COACH_MODEL || 'gemini-4-helium').trim();
  const rawThinking = (process.env.GEMINI_COACH_THINKING_LEVEL || 'LOW').trim().toUpperCase();
  const geminiCoachThinkingLevel: ServerConfig['geminiCoachThinkingLevel'] =
    rawThinking === 'MINIMAL' ||
    rawThinking === 'LOW' ||
    rawThinking === 'MEDIUM' ||
    rawThinking === 'HIGH'
      ? rawThinking
      : 'LOW';
  const rawProvider = (process.env.COACH_CHAT_PROVIDER || '').trim().toLowerCase();
  const coachChatProvider: ServerConfig['coachChatProvider'] =
    rawProvider === 'stepfun'
      ? 'stepfun'
      : rawProvider === 'gemini' || Boolean(geminiApiKey)
        ? 'gemini'
        : 'stepfun';

  return {
    port: Number(process.env.API_PORT || process.env.PORT || 3001),
    allowedOrigin: process.env.ALLOWED_ORIGIN || 'http://localhost:5173',
    deployRegion: process.env.DEPLOY_REGION || 'cn-domestic',
    tokenVaultSecret:
      process.env.TOKEN_VAULT_SECRET || 'cyclinghub-local-dev-vault-key-do-not-use-in-prod',
    stepfunBaseUrl,
    stepfunModel: process.env.STEPFUN_MODEL || 'step-5',
    stepfunApiKey,
    stepfunSource,
    coachChatProvider,
    geminiApiKey,
    geminiBaseUrl,
    geminiProxySecret,
    geminiCoachModel,
    geminiCoachThinkingLevel,
    icuClientId:
      process.env.INTERVALS_ICU_CLIENT_ID ||
      process.env.VITE_INTERVALS_ICU_CLIENT_ID ||
      localAgentEnv.INTERVALS_ICU_OAUTH_CLIENT_ID ||
      '',
    icuClientSecret:
      process.env.INTERVALS_ICU_CLIENT_SECRET ||
      localAgentEnv.INTERVALS_ICU_OAUTH_CLIENT_SECRET ||
      '',
    localDevIcuApiKey:
      process.env.NODE_ENV === 'production'
        ? ''
        : process.env.INTERVALS_ICU_API_KEY ||
          localMcpEnv.INTERVALS_API_KEY ||
          localAgentEnv.INTERVALS_ICU_API_KEY ||
          localAgentEnv.INTERVAL_KEY ||
          '',
    localDevIcuAthleteId:
      process.env.NODE_ENV === 'production'
        ? '0'
        : process.env.INTERVALS_ATHLETE_ID || localMcpEnv.INTERVALS_ATHLETE_ID || '0',
    stravaClientId:
      process.env.STRAVA_CLIENT_ID ||
      process.env.VITE_STRAVA_CLIENT_ID ||
      localMcpEnv.STRAVA_CLIENT_ID ||
      localAgentEnv.STRAVA_CLIENT_ID ||
      '',
    stravaClientSecret:
      process.env.STRAVA_CLIENT_SECRET ||
      localMcpEnv.STRAVA_CLIENT_SECRET ||
      localAgentEnv.STRAVA_CLIENT_SECRET ||
      '',
    stravaAthleteLimit: (() => {
      const approved = (process.env.STRAVA_QUOTA_APPROVED || '').trim().toLowerCase();
      if (approved === 'true' || approved === '1') return 999_999;
      const parsed = Number(process.env.STRAVA_ATHLETE_LIMIT || 10);
      return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 10;
    })(),
    localDevStravaAccessToken:
      process.env.NODE_ENV === 'production'
        ? ''
        : process.env.STRAVA_ACCESS_TOKEN ||
          localMcpEnv.STRAVA_ACCESS_TOKEN ||
          localAgentEnv.STRAVA_ACCESS_TOKEN ||
          '',
    localDevStravaRefreshToken:
      process.env.NODE_ENV === 'production'
        ? ''
        : process.env.STRAVA_REFRESH_TOKEN ||
          localMcpEnv.STRAVA_REFRESH_TOKEN ||
          localAgentEnv.STRAVA_REFRESH_TOKEN ||
          '',
    stravaWebhookVerifyToken:
      process.env.STRAVA_WEBHOOK_VERIFY_TOKEN || 'cyclinghub-verify-token',
    overseasRelayUrl: (process.env.OVERSEAS_RELAY_URL || '').replace(/\/+$/, ''),
    overseasRelaySecret: process.env.OVERSEAS_RELAY_SECRET || '',
    allowLegacyRedeemCodes: (() => {
      const explicit = (process.env.ALLOW_LEGACY_REDEEM_CODES || '').trim().toLowerCase();
      if (explicit === 'true' || explicit === '1') return true;
      if (explicit === 'false' || explicit === '0') return false;
      return process.env.NODE_ENV !== 'production';
    })(),
    ...(() => {
      const appId = (process.env.WECHAT_PAY_APP_ID || process.env.WECHAT_APP_ID || '').trim();
      const mchId = (process.env.WECHAT_MCH_ID || '').trim();
      const privateKeyPem = loadPemFromEnvOrFile(
        process.env.WECHAT_MCH_PRIVATE_KEY,
        process.env.WECHAT_MCH_PRIVATE_KEY_PATH
      );
      const mchCertPem = loadPemFromEnvOrFile(
        process.env.WECHAT_MCH_CERT_PEM,
        process.env.WECHAT_MCH_CERT_PATH
      );
      const mchSerialNo =
        (process.env.WECHAT_MCH_SERIAL_NO || '').trim().toUpperCase() ||
        extractCertSerialNo(mchCertPem);
      const apiV3Key = (process.env.WECHAT_API_V3_KEY || '').trim();
      const publicKeyId = (process.env.WECHAT_PAY_PUBLIC_KEY_ID || '').trim();
      const publicKeyPem = loadPemFromEnvOrFile(
        process.env.WECHAT_PAY_PUBLIC_KEY,
        process.env.WECHAT_PAY_PUBLIC_KEY_PATH
      );
      const platformCertPem = loadPemFromEnvOrFile(
        process.env.WECHAT_PLATFORM_CERT_PEM,
        process.env.WECHAT_PLATFORM_CERT_PATH
      );
      const publicAppBase = (process.env.PUBLIC_APP_URL || 'https://hub.cycline.top').replace(
        /\/+$/,
        ''
      );
      const notifyUrl =
        sanitizeHttpUrl(process.env.WECHAT_PAY_NOTIFY_URL) ||
        `${publicAppBase}/api/webhooks/wechat-pay`;
      const promoActive = (() => {
        const raw = (process.env.WECHAT_PAY_PROMO_ACTIVE || '').trim().toLowerCase();
        return raw === 'true' || raw === '1';
      })();
      const configured = Boolean(
        appId && mchId && mchSerialNo && privateKeyPem && Buffer.byteLength(apiV3Key, 'utf8') === 32
      );
      const wechatPay: WechatPayRuntimeConfig = {
        appId,
        mchId,
        mchSerialNo,
        privateKeyPem,
        apiV3Key,
        notifyUrl,
        publicKeyId,
        publicKeyPem,
        platformCertPem,
        promoActive,
        configured,
      };
      return {
        wechatPay,
        realDomesticPayConfigured: Boolean(
          configured || (process.env.ALIPAY_APP_ID && process.env.ALIPAY_PRIVATE_KEY)
        ),
      };
    })(),
    mbd: {
      storeUrl: sanitizeHttpUrl(process.env.MBD_STORE_URL),
      urls: {
        pro_race: sanitizeHttpUrl(process.env.MBD_URL_PRO_RACE),
        pro_month: sanitizeHttpUrl(process.env.MBD_URL_PRO_MONTH),
        pro_quarter: sanitizeHttpUrl(process.env.MBD_URL_PRO_QUARTER),
        pro_year: sanitizeHttpUrl(process.env.MBD_URL_PRO_YEAR),
      },
    },
  };
}
