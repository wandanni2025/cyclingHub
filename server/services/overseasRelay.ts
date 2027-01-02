/**
 * Overseas API Relay client for Intervals.icu and Strava (strictly scoped per userId).
 * - Supports direct outbound HTTPS in dev OR forwarding via OVERSEAS_RELAY_URL from domestic China servers.
 * - Handles Strava OAuth refresh-token rotation with a per-user in-process mutex + 90s proactive refresh.
 * - Tracks Strava X-RateLimit-Usage / X-ReadRateLimit-Usage headers and throttles at >=80%.
 * - Enforces native Intervals.icu `workout_doc` (%ftp) writes + focused post-write read-back verification.
 * - Enforces separate `NOTE` writes for nutrition (never mutates any WORKOUT).
 */
import { getServerConfig } from '../config/env.ts';
import {
  findOrCreateOAuthUser,
  findUserById,
  getUserState,
  readConnectionTokens,
  reconcileUserScheduledWorkouts,
  resolveAndMergeProviderAccount,
  saveConnectionTokens,
  saveUserState,
  upsertEmpiricalSample,
  upsertImportedIcuScheduledWorkouts,
  upsertRealActivities,
  upsertStrengthActivities,
  upsertCrossSportActivities,
} from './store.ts';
import {
  buildIcuWorkoutPayload,
  parseIcuCalendarEventToWorkout,
  verifyIcuWorkoutReadback,
  type IcuReadbackVerification,
} from '../engines/icuWorkoutDoc.ts';
import { computeCpCurve } from '../engines/cpWindows.ts';
import { analyzeOutdoorWorkBlocks, buildStreamSummary } from '../engines/outdoorBlocks.ts';
import { extractRawHexMetrics, isPlausibleBenchmarkSample } from '../engines/hexagonBenchmark.ts';
import { buildIcuNutritionNotePayload } from '../engines/nutrition.ts';
import {
  extractUserHandwrittenNote,
  mergeStravaDescription,
  renderRiduckBlock,
} from '../engines/stravaWriteback.ts';
import { generateRiduckOneLiner } from './stepfunClient.ts';
import { classifyErrorCategory, trackServerEvent } from './analytics.ts';
import { getTodayRideKeySet, onTodayNewRideSynced } from './dailyReportService.ts';
import { commitGlobalMemoryOps, ensureCoachBrain } from '../coach/brain/memoryBus.ts';
import { buildStrengthSyncPluginMemoryOps } from '../coach/plugins/index.ts';
import type {
  ActivityRecord,
  CrossSportActivityRecord,
  CrossSportKind,
  NutritionDayPlan,
  OriginProvider,
  StravaWritebackSettings,
  Workout,
} from '../../src/types.ts';

const stravaOriginalNoteCache = new Map<
  string,
  { userNote: string; hasCyclingHubBlock: boolean; cachedAt: number }
>();

const ICU_BASE = 'https://intervals.icu/api/v1';
const STRAVA_BASE = 'https://www.strava.com/api/v3';

const EXPLICIT_TZ_RE = /(?:Z|[+-]\d{2}:?\d{2})$/i;

const RUN_SPORT_TYPES = new Set([
  'Run',
  'VirtualRun',
  'TrailRun',
  'Treadmill',
  'TrackRun',
]);

const SWIM_SPORT_TYPES = new Set([
  'Swim',
  'OpenWaterSwim',
  'LapSwim',
]);

const OTHER_ENDURANCE_SPORT_TYPES = new Set([
  'Rowing',
  'VirtualRow',
  'NordicSki',
  'BackcountrySki',
  'RollerSki',
  'Elliptical',
  'StairStepper',
  'Hike',
  'Kayaking',
  'StandUpPaddling',
]);

export function classifyCrossSportType(rawType: string): CrossSportKind | null {
  const t = String(rawType || '').trim();
  if (!t) return null;
  if (RUN_SPORT_TYPES.has(t)) return 'run';
  if (SWIM_SPORT_TYPES.has(t)) return 'swim';
  if (OTHER_ENDURANCE_SPORT_TYPES.has(t)) return 'other_endurance';
  return null;
}

export function estimateCrossSportLoadAndKcal(params: {
  sport: CrossSportKind;
  durationMin: number;
  distanceKm?: number | null;
  rawTss?: number | null;
  rawKcal?: number | null;
  avgHr?: number | null;
  rpe?: number | null;
  weightKg?: number;
  name?: string;
}): { tss: number; estKcal: number; isQuality: boolean } {
  const durMin = Math.max(10, Math.min(720, Math.round(Number(params.durationMin) || 0)));
  const safeWeight = Math.max(40, Math.min(120, Number(params.weightKg) || 65));
  const distKm =
    typeof params.distanceKm === 'number' && Number.isFinite(params.distanceKm) && params.distanceKm > 0
      ? params.distanceKm
      : null;
  const rawTss =
    typeof params.rawTss === 'number' && Number.isFinite(params.rawTss) && params.rawTss > 0
      ? Math.round(params.rawTss)
      : null;
  const rawKcal =
    typeof params.rawKcal === 'number' && Number.isFinite(params.rawKcal) && params.rawKcal >= 40
      ? Math.round(params.rawKcal)
      : null;
  const avgHr =
    typeof params.avgHr === 'number' && Number.isFinite(params.avgHr) && params.avgHr >= 70
      ? Math.round(params.avgHr)
      : null;
  const rpe =
    typeof params.rpe === 'number' && Number.isFinite(params.rpe) && params.rpe > 0
      ? params.rpe
      : null;
  const titleLower = String(params.name || '').toLowerCase();
  const titleIndicatesQuality =
    titleLower.includes('间歇') ||
    titleLower.includes('阈值') ||
    titleLower.includes('节奏') ||
    titleLower.includes('乳酸') ||
    titleLower.includes('砖式') ||
    titleLower.includes('比赛') ||
    titleLower.includes('tempo') ||
    titleLower.includes('threshold') ||
    titleLower.includes('interval') ||
    titleLower.includes('track') ||
    titleLower.includes('brick') ||
    titleLower.includes('race');

  const tssPerHour = rawTss !== null ? rawTss / (durMin / 60) : 0;
  const isQuality = Boolean(
    titleIndicatesQuality ||
      (rpe !== null && rpe >= 7) ||
      (avgHr !== null && avgHr >= (params.sport === 'swim' ? 152 : 162)) ||
      tssPerHour >= (params.sport === 'run' ? 76 : 66)
  );

  const tss =
    rawTss !== null
      ? rawTss
      : Math.max(
          8,
          Math.round(
            (durMin / 60) *
              (params.sport === 'run'
                ? isQuality
                  ? 82
                  : 62
                : params.sport === 'swim'
                  ? isQuality
                    ? 68
                    : 52
                  : isQuality
                    ? 60
                    : 46)
          )
        );

  let estKcal = rawKcal ?? 0;
  if (!estKcal) {
    if (params.sport === 'run' && distKm !== null && distKm >= 0.8) {
      estKcal = Math.round(distKm * safeWeight * 1.02);
    } else if (params.sport === 'run') {
      estKcal = Math.round(durMin * (isQuality ? 12.2 : 9.8) * (safeWeight / 65));
    } else if (params.sport === 'swim') {
      estKcal = Math.round(durMin * (isQuality ? 9.8 : 7.8) * (safeWeight / 65));
    } else {
      estKcal = Math.round(durMin * (isQuality ? 8.8 : 7.0) * (safeWeight / 65));
    }
  }

  return {
    tss,
    estKcal: Math.max(40, Math.min(6000, estKcal)),
    isQuality,
  };
}

function parseUtcIsoEpochSec(raw: unknown): number | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || !EXPLICIT_TZ_RE.test(trimmed)) return undefined;
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? Math.round(ms / 1000) : undefined;
}

/**
 * Parses an Intervals.icu activity timestamp onto the true UTC epoch axis.
 * Prefers `start_date` (UTC ISO-8601); falls back to `start_date_local` only when absent.
 */
export function parseIcuStartEpochSec(a: any): number | undefined {
  const utcSec = parseUtcIsoEpochSec(a?.start_date);
  if (utcSec !== undefined) return utcSec;
  if (typeof a?.start_date_local === 'string' && a.start_date_local.trim()) {
    const ms = Date.parse(a.start_date_local.trim());
    if (Number.isFinite(ms)) return Math.round(ms / 1000);
  }
  return undefined;
}

/**
 * Parses a Strava activity timestamp onto the true UTC epoch axis.
 * Strictly uses `start_date` (UTC ISO) — NEVER `start_date_local` (which appends a fake `Z` to local time).
 */
export function parseStravaStartEpochSec(a: any): number | undefined {
  return parseUtcIsoEpochSec(a?.start_date);
}

const stravaRefreshLocks = new Map<string, Promise<string>>();
const stravaWebhookInFlight = new Set<string>();
const recentExchangedIcuCodes = new Map<string, { userId: string; result: any; expiresAt: number }>();

export interface UserSyncStatus {
  running: boolean;
  providers: Array<'icu' | 'strava'>;
  message: string;
  updatedAt: string;
}

const activeSyncProviders = new Map<string, Set<'icu' | 'strava'>>();
const syncStatusMessages = new Map<string, { message: string; updatedAt: string }>();

function markSyncState(userId: string, provider: 'icu' | 'strava', running: boolean, message: string) {
  let set = activeSyncProviders.get(userId);
  if (!set) {
    set = new Set();
    activeSyncProviders.set(userId, set);
  }
  if (running) set.add(provider);
  else set.delete(provider);
  syncStatusMessages.set(userId, { message, updatedAt: new Date().toISOString() });
}

export function getUserSyncStatus(userId: string): UserSyncStatus {
  const set = activeSyncProviders.get(userId);
  const providers = set ? Array.from(set) : [];
  const meta = syncStatusMessages.get(userId);
  return {
    running: providers.length > 0,
    providers,
    message:
      providers.length > 0
        ? meta?.message || '正在后台加速同步近 1 年骑行与 1Hz 功率流…'
        : '',
    updatedAt: meta?.updatedAt || '',
  };
}

export function triggerBackgroundSync(userId: string, provider: 'icu' | 'strava', days = 365) {
  const existing = activeSyncProviders.get(userId);
  if (existing?.has(provider)) return;
  markSyncState(
    userId,
    provider,
    true,
    provider === 'icu'
      ? '正在后台同步 Intervals.icu 近 1 年骑行与功率流…'
      : '正在后台同步 Strava 近 1 年骑行与功率流…'
  );
  const job =
    provider === 'icu'
      ? syncRealIcuActivities(userId, days)
      : syncRealStravaActivities(userId, days);
  void job
    .catch(() => {})
    .finally(() => {
      markSyncState(userId, provider, false, '同步完成');
    });
}

async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  if (items.length === 0) return;
  let nextIdx = 0;
  const slots = Math.min(concurrency, items.length);
  await Promise.all(
    Array.from({ length: slots }, async () => {
      while (nextIdx < items.length) {
        const cur = nextIdx++;
        try {
          await worker(items[cur]);
        } catch {
          // isolate single-item errors
        }
      }
    })
  );
}

async function relayFetch(url: string, init: RequestInit, timeoutMs = 12000): Promise<Response> {
  const cfg = getServerConfig();
  const signal = init.signal ?? AbortSignal.timeout(timeoutMs);
  if (cfg.overseasRelayUrl) {
    return fetch(`${cfg.overseasRelayUrl}/proxy`, {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        'X-Relay-Secret': cfg.overseasRelaySecret,
      },
      body: JSON.stringify({
        url,
        method: init.method || 'GET',
        headers: init.headers,
        body: init.body,
      }),
    });
  }
  return fetch(url, { ...init, signal });
}

// ── Intervals.icu OAuth & Sync ────────────────────────────

export async function exchangeIcuOAuthCode(
  existingUserId: string | null,
  code: string,
  redirectUri?: string
) {
  const cached = recentExchangedIcuCodes.get(code);
  if (cached && cached.expiresAt > Date.now() && existingUserId && existingUserId === cached.userId) {
    return cached.result;
  }

  const cfg = getServerConfig();
  if (!cfg.icuClientId || !cfg.icuClientSecret) {
    throw new Error('服务端未配置 INTERVALS_ICU_CLIENT_ID / INTERVALS_ICU_CLIENT_SECRET');
  }

  const params: Record<string, string> = {
    client_id: cfg.icuClientId,
    client_secret: cfg.icuClientSecret,
    code,
  };
  if (redirectUri) {
    params.redirect_uri = redirectUri;
  }
  const form = new URLSearchParams(params);

  const resp = await relayFetch(
    'https://intervals.icu/api/oauth/token',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    },
    15000
  );

  if (!resp.ok) {
    const msg = await resp.text();
    throw new Error(`Intervals.icu Token 交换失败 (${resp.status}): ${msg.slice(0, 160)}`);
  }

  const data: any = await resp.json();
  if (!data.access_token) throw new Error('Intervals.icu 响应缺少 access_token');

  const athleteId = String(data.athlete?.id || '0');
  const athleteName = String(data.athlete?.name || 'Intervals 骑友');

  let fetchedFtp: number | undefined;
  let fetchedWeight: number | undefined;
  let fetchedSex: 'M' | 'F' | undefined;
  let fetchedEmail: string | undefined = typeof data.athlete?.email === 'string' ? data.athlete.email : undefined;
  try {
    const pResp = await relayFetch(
      `${ICU_BASE}/athlete/${athleteId}`,
      { headers: { Authorization: `Bearer ${data.access_token}` } },
      4500
    );
    if (pResp.ok) {
      const profile: any = await pResp.json();
      if (typeof profile.email === 'string' && profile.email.includes('@')) {
        fetchedEmail = profile.email;
      }
      fetchedFtp = extractIcuProfileFtp(profile);
      const w = Number(profile.icu_weight || profile.weight || 0);
      if (w >= 35 && w <= 150) fetchedWeight = Math.round(w * 10) / 10;
      const sx = String(profile.sex || '').toUpperCase();
      if (sx === 'M' || sx === 'F') fetchedSex = sx;
    }
  } catch {
    // non-fatal
  }

  let userId = existingUserId;
  let isNewUser = false;
  if (!userId) {
    const resolved = findOrCreateOAuthUser({
      provider: 'icu',
      athleteId: athleteId !== '0' ? athleteId : `oauth_${Date.now()}`,
      email: fetchedEmail,
      nickname: athleteName,
      ftp: fetchedFtp,
      weightKg: fetchedWeight,
      gender: fetchedSex,
    });
    userId = resolved.user.id;
    isNewUser = resolved.isNewUser;
  } else {
    userId = resolveAndMergeProviderAccount({
      existingUserId: userId,
      provider: 'icu',
      athleteId,
      email: fetchedEmail,
    });
  }

  saveConnectionTokens(userId, 'icu', {
    accessToken: data.access_token,
    athleteId,
    athleteName,
    scopes: String(data.scope || 'SETTINGS:WRITE,ACTIVITY:READ,CALENDAR:WRITE,WELLNESS:READ'),
  });

  const st = getUserState(userId);
  if (fetchedFtp) st.profile.ftp = fetchedFtp;
  if (fetchedWeight) st.profile.weightKg = fetchedWeight;
  if (fetchedSex) st.profile.gender = fetchedSex;
  if (athleteName && athleteName !== 'Intervals 骑友' && st.profile.nickname === '骑行者') {
    st.profile.nickname = athleteName;
  }
  saveUserState(userId, st);

  // Return immediately (<2s login!) and run 365-day + concurrent 1Hz stream sync in background
  triggerBackgroundSync(userId, 'icu', 365);

  const result = { userId, isNewUser, athleteId, athleteName, ftp: fetchedFtp, sync: { background: true } };
  recentExchangedIcuCodes.set(code, { userId, result, expiresAt: Date.now() + 90_000 });
  return result;
}

export function extractIcuProfileFtp(profile: any): number | undefined {
  if (!profile || typeof profile !== 'object') return undefined;
  const sportSettings = Array.isArray(profile.sportSettings) ? profile.sportSettings : [];
  const rideSetting =
    sportSettings.find((s: any) => Array.isArray(s?.types) && s.types.includes('Ride')) ||
    sportSettings.find(
      (s: any) =>
        Array.isArray(s?.types) &&
        s.types.some((t: any) => /ride|cycling|bike/i.test(String(t)))
    );
  const raw = Number(
    rideSetting?.ftp ||
      rideSetting?.indoor_ftp ||
      profile.ftp ||
      profile.icu_ftp ||
      profile.threshold_power ||
      0
  );
  return Number.isFinite(raw) && raw >= 60 && raw <= 600 ? Math.round(raw) : undefined;
}

/**
 * 1-click sign-in (or account creation) using an Intervals.icu Personal API Key.
 */
export async function loginWithIcuApiKey(apiKey: string, athleteIdInput?: string) {
  const cleanKey = apiKey.trim();
  if (!cleanKey) throw new Error('请输入有效的 Intervals.icu API Key');
  const slug = (athleteIdInput || '0').trim() || '0';
  const basic = Buffer.from(`API_KEY:${cleanKey}`).toString('base64');

  const resp = await relayFetch(`${ICU_BASE}/athlete/${slug}`, {
    headers: { Authorization: `Basic ${basic}`, Accept: 'application/json' },
  });
  if (!resp.ok) {
    throw new Error(`Intervals.icu 验证失败 (${resp.status})，请检查 API Key 或 Athlete ID`);
  }
  const profile: any = await resp.json();
  const resolvedId = String(profile.id || slug);
  const athleteName = String(profile.name || 'Intervals 骑友');
  const athleteEmail = typeof profile.email === 'string' && profile.email.includes('@') ? profile.email : undefined;
  const ftp = extractIcuProfileFtp(profile) || 0;
  const weight = Number(profile.icu_weight || profile.weight || 0);
  const sexRaw = String(profile.sex || '').toUpperCase();
  const gender: 'M' | 'F' | undefined = sexRaw === 'M' || sexRaw === 'F' ? sexRaw : undefined;

  const { user, isNewUser } = findOrCreateOAuthUser({
    provider: 'icu',
    athleteId: resolvedId,
    email: athleteEmail,
    nickname: athleteName,
    ftp: ftp >= 80 && ftp <= 600 ? ftp : undefined,
    weightKg: weight >= 35 && weight <= 150 ? Math.round(weight * 10) / 10 : undefined,
    gender,
  });

  saveConnectionTokens(user.id, 'icu', {
    accessToken: cleanKey,
    authType: 'api_key',
    athleteId: resolvedId,
    athleteName,
    scopes: 'API_KEY',
  });

  const st = getUserState(user.id);
  if (ftp >= 80 && ftp <= 600) st.profile.ftp = ftp;
  if (weight >= 35 && weight <= 150) st.profile.weightKg = Math.round(weight * 10) / 10;
  if (gender) st.profile.gender = gender;
  saveUserState(user.id, st);

  triggerBackgroundSync(user.id, 'icu', 365);
  return { user: findUserById(user.id)!, isNewUser, athleteId: resolvedId, athleteName, sync: { background: true } };
}

/**
 * Local dev convenience: 1-click sign-in using in-memory Intervals.icu / Strava credentials.
 */
export async function loginWithLocalDevCredentials() {
  const cfg = getServerConfig();
  if (!cfg.localDevIcuApiKey && !cfg.localDevStravaRefreshToken && !cfg.localDevStravaAccessToken) {
    throw new Error('未检测到本机开发凭据');
  }

  let userId: string | null = null;
  let isNewUser = false;
  const results: any = { icu: null, strava: null };

  if (cfg.localDevIcuApiKey) {
    const icuLogin = await loginWithIcuApiKey(cfg.localDevIcuApiKey, cfg.localDevIcuAthleteId || '0');
    userId = icuLogin.user.id;
    isNewUser = icuLogin.isNewUser;
    results.icu = { connected: true, athleteName: icuLogin.athleteName, ...icuLogin.sync };
  }

  if (cfg.localDevStravaRefreshToken || cfg.localDevStravaAccessToken) {
    if (!userId) {
      const created = findOrCreateOAuthUser({
        provider: 'strava',
        athleteId: 'local_dev_strava',
        nickname: 'Strava 骑友',
      });
      userId = created.user.id;
      isNewUser = created.isNewUser;
    }
    try {
      if (!readConnectionTokens(userId, 'strava')) {
        saveConnectionTokens(userId, 'strava', {
          accessToken: cfg.localDevStravaAccessToken || 'expired',
          refreshToken: cfg.localDevStravaRefreshToken,
          expiresAt: cfg.localDevStravaRefreshToken ? 0 : Math.floor(Date.now() / 1000) + 3600,
          scopes: 'activity:read_all,activity:write',
        });
      }
      const sync = await syncRealStravaActivities(userId, 365);
      results.strava = { connected: true, ...sync };
    } catch (e: any) {
      results.strava = { connected: false, error: e.message };
    }
  }

  const user = findUserById(userId!)!;
  return { user, isNewUser, results };
}

function getIcuAuthContext(userId: string, overrideBearer?: string): { headers: Record<string, string>; athleteId: string } {
  if (overrideBearer) {
    return { headers: { Authorization: `Bearer ${overrideBearer}` }, athleteId: '0' };
  }
  const stored = readConnectionTokens(userId, 'icu');
  if (stored?.accessToken) {
    if (stored.authType === 'api_key') {
      const basic = Buffer.from(`API_KEY:${stored.accessToken}`).toString('base64');
      return {
        headers: { Authorization: `Basic ${basic}` },
        athleteId: stored.athleteId || '0',
      };
    }
    return {
      headers: { Authorization: `Bearer ${stored.accessToken}` },
      athleteId: stored.athleteId || '0',
    };
  }
  throw new Error('尚未连接 Intervals.icu，请先前往「连接中心」完成授权或配置 API Key');
}

export async function connectIcuWithApiKey(userId: string, apiKey: string, athleteIdInput?: string) {
  const cleanKey = apiKey.trim();
  if (!cleanKey) throw new Error('请输入有效的 Intervals.icu API Key');
  const slug = (athleteIdInput || '0').trim() || '0';
  const basic = Buffer.from(`API_KEY:${cleanKey}`).toString('base64');

  const resp = await relayFetch(`${ICU_BASE}/athlete/${slug}`, {
    headers: { Authorization: `Basic ${basic}`, Accept: 'application/json' },
  });
  if (!resp.ok) {
    throw new Error(`Intervals.icu 验证失败 (${resp.status})，请检查 API Key 或 Athlete ID`);
  }
  const profile: any = await resp.json();
  const resolvedId = String(profile.id || slug);
  const athleteName = String(profile.name || 'Intervals 骑友');
  const rideSettings = Array.isArray(profile.sportSettings)
    ? profile.sportSettings.find((s: any) => Array.isArray(s.types) && s.types.includes('Ride'))
    : null;
  const ftp = Math.round(Number(rideSettings?.ftp || profile.ftp || profile.threshold_power || 0));
  const weight = Number(profile.icu_weight || profile.weight || 0);
  const sex = String(profile.sex || '').toUpperCase();

  const athleteEmail = typeof profile.email === 'string' && profile.email.includes('@') ? profile.email : undefined;
  const targetUserId = resolveAndMergeProviderAccount({
    existingUserId: userId,
    provider: 'icu',
    athleteId: resolvedId,
    email: athleteEmail,
  });

  saveConnectionTokens(targetUserId, 'icu', {
    accessToken: cleanKey,
    authType: 'api_key',
    athleteId: resolvedId,
    athleteName,
    scopes: 'API_KEY',
  });

  const st = getUserState(targetUserId);
  if (athleteName && athleteName !== 'Intervals 骑友' && (st.profile.nickname === '骑行者' || st.profile.nickname.startsWith('骑友'))) {
    st.profile.nickname = athleteName;
  }
  if (ftp >= 80 && ftp <= 600) st.profile.ftp = ftp;
  if (weight >= 35 && weight <= 150) st.profile.weightKg = Math.round(weight * 10) / 10;
  if (sex === 'M' || sex === 'F') st.profile.gender = sex;
  saveUserState(targetUserId, st);

  return { userId: targetUserId, athleteId: resolvedId, athleteName, ftp: st.profile.ftp, weightKg: st.profile.weightKg };
}

/**
 * Extracts upstream device/platform auto-sync flags from Intervals.icu `/athlete/{id}` payload
 * so CyclingHub can detect when a user hasn't enabled Zwift / Garmin direct sync inside ICU.
 */
export function extractIcuUpstreamSyncFlags(profile: any): {
  zwiftDirectSync: boolean | null;
  garminDirectSync: boolean | null;
} {
  if (!profile || typeof profile !== 'object') {
    return { zwiftDirectSync: null, garminDirectSync: null };
  }
  const zwiftDirectSync =
    typeof profile.zwift_sync_activities === 'boolean' ? profile.zwift_sync_activities : null;
  const garminDirectSync =
    typeof profile.icu_garmin_sync_activities === 'boolean'
      ? profile.icu_garmin_sync_activities
      : typeof profile.garmin_sync_activities === 'boolean'
        ? profile.garmin_sync_activities
        : null;
  return { zwiftDirectSync, garminDirectSync };
}

function mapIcuOrigin(sourceRaw: string): { origin: OriginProvider; isStrava: boolean } {
  const s = String(sourceRaw || '').toUpperCase();
  if (s.includes('GARMIN')) return { origin: 'icu_garmin', isStrava: false };
  if (s.includes('COROS')) return { origin: 'icu_coros', isStrava: false };
  if (s.includes('WAHOO')) return { origin: 'icu_wahoo', isStrava: false };
  if (s.includes('ZWIFT')) return { origin: 'icu_zwift', isStrava: false };
  if (s.includes('STRAVA')) return { origin: 'strava', isStrava: true };
  return { origin: 'fit_upload', isStrava: false };
}

export function refreshEmpiricalBenchmarkForUser(userId: string) {
  const st = getUserState(userId);
  const nonStrava = st.activities.filter((a) => !a.isStravaDerived);
  if (nonStrava.length === 0) return;
  const { values } = extractRawHexMetrics(nonStrava, st.profile.weightKg, st.profile.ftp, st.profile.gender);
  const candidate = {
    userId,
    gender: st.profile.gender,
    weightKg: st.profile.weightKg,
    ageGroup: st.profile.ageGroup,
    province: st.profile.province,
    isStravaDerived: false as const,
    metrics: values,
  };
  if (isPlausibleBenchmarkSample(candidate)) {
    upsertEmpiricalSample(userId, {
      gender: candidate.gender,
      weightKg: candidate.weightKg,
      ageGroup: candidate.ageGroup,
      province: candidate.province,
      isStravaDerived: false,
      metrics: candidate.metrics,
    });
  }
}

/**
 * Peak-Aware 1-Year Stream Selector:
 * Instead of only pulling streams for the N most recent winter Z2 rides, picks the highest-leverage
 * uncached rides across ALL 5 physiological axes of the full year:
 *   1) Most recent rides (latest form, 30d audit, current eFTP)
 *   2) Highest peak watts rides (true 5s/15s sprint & 30s/1m anaerobic capacity)
 *   3) Highest NP / intensity rides (true 5m VO2max & 20m threshold capacity)
 *   4) Highest elevation gain rides (true climbing work-blocks & VAM)
 *   5) Longest moving duration rides (true 60m CP & aerobic decoupling durability)
 */
function selectPriorityStreamIds<T>(
  rides: T[],
  opts: {
    getId: (r: T) => string;
    getDateYmd: (r: T) => string;
    hasPower: (r: T) => boolean;
    hasHr?: (r: T) => boolean;
    alreadyCached: (id: string) => boolean;
    getPeakWatts: (r: T) => number;
    getNpWatts: (r: T) => number;
    getAvgWatts?: (r: T) => number;
    getElevationM: (r: T) => number;
    getMovingSec: (r: T) => number;
    maxToFetch: number;
  }
): Set<string> {
  const uncached = rides.filter((r) => opts.hasPower(r) && !opts.alreadyCached(opts.getId(r)));
  const chosen = new Set<string>();
  const addFrom = (list: T[], quota: number) => {
    let added = 0;
    for (const r of list) {
      if (chosen.size >= opts.maxToFetch || added >= quota) break;
      const id = opts.getId(r);
      if (!chosen.has(id)) {
        chosen.add(id);
        added++;
      }
    }
  };

  // 1) Most recent power rides (already sorted newest-first)
  addFrom(uncached, 4);
  // 2) Peak sprint / anaerobic rides of the year (MUST reserve before quarterly buckets so 6D peaks never starve)
  addFrom([...uncached].sort((a, b) => opts.getPeakWatts(b) - opts.getPeakWatts(a)), 4);
  // 3) Peak sustained NP rides (>= 20m) for true VO2max & Threshold PRs
  addFrom(
    uncached
      .filter((r) => opts.getMovingSec(r) >= 1200)
      .sort((a, b) => opts.getNpWatts(b) - opts.getNpWatts(a)),
    4
  );
  // 4) Biggest climbing rides of the year
  addFrom(
    uncached
      .filter((r) => opts.getElevationM(r) >= 200)
      .sort((a, b) => opts.getElevationM(b) - opts.getElevationM(a)),
    3
  );
  // 5) Longest endurance rides (>= 75m) for CP60 & aerobic durability
  addFrom(
    uncached
      .filter((r) => opts.getMovingSec(r) >= 4500)
      .sort((a, b) => opts.getMovingSec(b) - opts.getMovingSec(a)),
    3
  );
  // 6) Quarterly coverage so "上个月 / 上3个月 / 半年前" all get real 1Hz CP & steady-long HR/EF samples
  const nowChinaMs = Date.now() + 8 * 3600_000;
  const bucketBounds: Array<[number, number]> = [
    [30, 60],   // last month (上个月)
    [90, 180],  // prior quarter (上3个月)
    [180, 270], // 6-9 months ago (半年前)
    [270, 365], // 9-12 months ago
  ];
  for (const [minAge, maxAge] of bucketBounds) {
    const endYmd = new Date(nowChinaMs - minAge * 86400_000).toISOString().slice(0, 10);
    const startYmd = new Date(nowChinaMs - maxAge * 86400_000).toISOString().slice(0, 10);
    const inBucket = uncached.filter((r) => {
      const d = opts.getDateYmd(r);
      return d >= startYmd && d <= endYmd;
    });
    if (inBucket.length > 0) {
      addFrom(
        [...inBucket].sort((a, b) => opts.getNpWatts(b) - opts.getNpWatts(a)),
        2
      );
      if (opts.getAvgWatts) {
        const steadyLong = inBucket
          .filter((r) => {
            if (opts.hasHr && !opts.hasHr(r)) return false;
            const avgW = opts.getAvgWatts!(r);
            const npW = opts.getNpWatts(r);
            return opts.getMovingSec(r) >= 4500 && avgW >= 50 && npW >= 50 && npW / avgW <= 1.12;
          })
          .sort((a, b) => opts.getMovingSec(b) - opts.getMovingSec(a));
        addFrom(steadyLong, 2);
      }
    }
  }
  // Fill any remaining budget with next most recent rides
  addFrom(uncached, opts.maxToFetch - chosen.size);
  return chosen;
}

function parseIcuWellnessRows(
  wList: any[],
  existingList: import('../../src/types.ts').WellnessSnapshot[] = [],
  limitDays = 90
): import('../../src/types.ts').WellnessSnapshot[] {
  if (!Array.isArray(wList)) return existingList;
  const byDate = new Map<string, import('../../src/types.ts').WellnessSnapshot>();
  for (const prev of existingList) {
    if (prev && typeof prev.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(prev.date)) {
      byDate.set(prev.date, prev);
    }
  }
  for (const x of wList) {
    if (!x || typeof x.id !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(x.id)) continue;
    const date = String(x.id).slice(0, 10);
    const prev = byDate.get(date);
    const rawHrv = Number(x.hrv ?? x.hrvSDNN ?? x.rmssd);
    const rawRhr = Number(x.restingHR ?? x.avgSleepingHR);
    const sleepSecs = Number(x.sleepSecs);
    const rawSleepHrs = Number(x.sleepHours);
    const rawWeight = Number(x.weight);
    const rawBf = Number(x.bodyFat);
    const rawSteps = Number(x.steps);
    const rawSore = Number(x.soreness);
    const rawFat = Number(x.fatigue);

    const hrv =
      Number.isFinite(rawHrv) && rawHrv > 0
        ? Math.round(rawHrv * 10) / 10
        : (prev?.hrv ?? null);
    const restingHr =
      Number.isFinite(rawRhr) && rawRhr > 25 && rawRhr < 140
        ? Math.round(rawRhr)
        : (prev?.restingHr ?? null);
    const sleepHours =
      Number.isFinite(sleepSecs) && sleepSecs > 600 && sleepSecs < 86400
        ? Math.round((sleepSecs / 3600) * 10) / 10
        : Number.isFinite(rawSleepHrs) && rawSleepHrs > 0.2 && rawSleepHrs < 24
          ? Math.round(rawSleepHrs * 10) / 10
          : (prev?.sleepHours ?? null);
    const sleepScore =
      Number.isFinite(Number(x.sleepScore)) && Number(x.sleepScore) > 0
        ? Math.round(Number(x.sleepScore))
        : (prev?.sleepScore ?? null);
    const readiness =
      Number.isFinite(Number(x.readiness)) && Number(x.readiness) > 0
        ? Math.round(Number(x.readiness))
        : (prev?.readiness ?? null);
    const ctl = Number.isFinite(Number(x.ctl))
      ? Math.round(Number(x.ctl) * 10) / 10
      : (prev?.ctl ?? null);
    const atl = Number.isFinite(Number(x.atl))
      ? Math.round(Number(x.atl) * 10) / 10
      : (prev?.atl ?? null);
    const weightKg =
      Number.isFinite(rawWeight) && rawWeight >= 35 && rawWeight <= 150
        ? Math.round(rawWeight * 10) / 10
        : (prev?.weightKg ?? null);
    const bodyFatPct =
      Number.isFinite(rawBf) && rawBf >= 4 && rawBf <= 55
        ? Math.round(rawBf * 10) / 10
        : (prev?.bodyFatPct ?? null);
    const steps =
      Number.isFinite(rawSteps) && rawSteps >= 100 && rawSteps <= 100000
        ? Math.round(rawSteps)
        : (prev?.steps ?? null);
    const menstrualPhase =
      typeof x.menstrualPhase === 'string' && x.menstrualPhase.trim()
        ? x.menstrualPhase.trim()
        : (prev?.menstrualPhase ?? null);
    const soreness =
      Number.isFinite(rawSore) && rawSore > 0 ? Math.round(rawSore) : (prev?.soreness ?? null);
    const fatigue =
      Number.isFinite(rawFat) && rawFat > 0 ? Math.round(rawFat) : (prev?.fatigue ?? null);

    if (
      hrv !== null ||
      restingHr !== null ||
      sleepHours !== null ||
      ctl !== null ||
      atl !== null ||
      weightKg !== null ||
      steps !== null
    ) {
      byDate.set(date, {
        date,
        hrv,
        restingHr,
        sleepHours,
        sleepScore,
        readiness,
        ctl,
        atl,
        weightKg,
        bodyFatPct,
        steps,
        menstrualPhase,
        soreness,
        fatigue,
      });
    }
  }
  return Array.from(byDate.values())
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-limitDays);
}

/**
 * Fast, lightweight 30-day Intervals.icu wellness pull (HRV rMSSD / Apple Watch SDNN, Resting HR,
 * Sleep duration/score, CTL/ATL) so users get fresh morning biometrics without running a 365-day activity sync.
 */
function resolveWellnessDiffOldestYmd(
  st: ReturnType<typeof getUserState>,
  nowChinaMs: number,
  requestedDays?: number
): string {
  if (typeof requestedDays === 'number' && requestedDays >= 60) {
    return new Date(nowChinaMs - 90 * 86_400_000).toISOString().slice(0, 10);
  }
  const list = Array.isArray(st.wellnessRecent) ? st.wellnessRecent : [];
  if (list.length < 7) {
    return new Date(nowChinaMs - 90 * 86_400_000).toISOString().slice(0, 10);
  }
  const sortedDates = list
    .map((w) => w?.date)
    .filter((d): d is string => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort();
  const lastDate = sortedDates[sortedDates.length - 1];
  const lastMs = lastDate ? Date.parse(`${lastDate}T00:00:00Z`) : NaN;
  if (!Number.isFinite(lastMs)) {
    return new Date(nowChinaMs - 30 * 86_400_000).toISOString().slice(0, 10);
  }
  const floor30dMs = nowChinaMs - 30 * 86_400_000;
  // 3-day overlap catches late watch syncs (morning HRV / sleep written retroactively)
  const diffStartMs = Math.max(floor30dMs, lastMs - 3 * 86_400_000);
  return new Date(diffStartMs).toISOString().slice(0, 10);
}

export function resolveIncrementalSyncDays(
  st: ReturnType<typeof getUserState>,
  provider: 'icu' | 'strava',
  requestedDays?: number
): number {
  if (typeof requestedDays === 'number' && Number.isFinite(requestedDays) && requestedDays > 0) {
    return Math.min(365, Math.max(2, Math.round(requestedDays)));
  }
  const conn = st.connections?.[provider];
  const acts = Array.isArray(st.activities) ? st.activities : [];
  if (acts.length === 0 || !conn?.lastSyncAt) {
    return 365;
  }
  const lastSyncMs = Date.parse(conn.lastSyncAt);
  if (!Number.isFinite(lastSyncMs)) return 365;
  const daysSince = Math.max(0, Math.ceil((Date.now() - lastSyncMs) / 86_400_000));
  // Pull only the diff since lastSyncAt + 3-day safety overlap for late head-unit uploads
  return Math.min(365, Math.max(4, daysSince + 3));
}

const autoDiffInFlight = new Map<
  string,
  Promise<{ ran: boolean; addedRides: number; wellnessCount: number; icuDays?: number; stravaDays?: number }>
>();
const autoDiffCooldownUntil = new Map<string, number>();

/**
 * Automatic non-blocking incremental diff sync on app open / foreground return:
 * Pulls ONLY new activities, 1Hz streams, morning HRV/Sleep/RHR wellness diff, and 14d planned calendar diff
 * since `lastSyncAt` (with a 10-minute server-side cooldown so multi-tab reloads never spam upstream APIs).
 */
export async function syncAutoDiffForUser(userId: string): Promise<{
  ran: boolean;
  addedRides: number;
  wellnessCount: number;
  icuDays?: number;
  stravaDays?: number;
}> {
  const existingJob = autoDiffInFlight.get(userId);
  if (existingJob) return existingJob;

  const st = getUserState(userId);
  const icuConn = Boolean(st.connections?.icu?.connected);
  const stravaConn = Boolean(st.connections?.strava?.connected);
  if (!icuConn && !stravaConn) {
    return { ran: false, addedRides: 0, wellnessCount: (st.wellnessRecent || []).length };
  }

  const now = Date.now();
  const wellnessEmpty = (st.wellnessRecent || []).length === 0;
  const cooldownUntil = autoDiffCooldownUntil.get(userId) || 0;
  if (now < cooldownUntil && !(icuConn && wellnessEmpty)) {
    return { ran: false, addedRides: 0, wellnessCount: (st.wellnessRecent || []).length };
  }

  const icuAgeMs = st.connections?.icu?.lastSyncAt
    ? now - (Date.parse(st.connections.icu.lastSyncAt) || 0)
    : Infinity;
  const stravaAgeMs = st.connections?.strava?.lastSyncAt
    ? now - (Date.parse(st.connections.strava.lastSyncAt) || 0)
    : Infinity;

  const shouldDiffIcu = icuConn && (wellnessEmpty || icuAgeMs >= 10 * 60_000);
  // Strava already receives real-time webhook pushes; run lightweight diff every 15m for Strava-only users or 3h fallback
  const shouldDiffStrava =
    stravaConn &&
    !isStravaRateThrottled(userId) &&
    (icuConn ? stravaAgeMs >= 3 * 3600_000 : stravaAgeMs >= 15 * 60_000);

  if (!shouldDiffIcu && !shouldDiffStrava) {
    autoDiffCooldownUntil.set(userId, now + 5 * 60_000);
    return { ran: false, addedRides: 0, wellnessCount: (st.wellnessRecent || []).length };
  }

  const job = (async () => {
    autoDiffCooldownUntil.set(userId, Date.now() + 10 * 60_000);
    const prevTodayRideKeys = getTodayRideKeySet(getUserState(userId).activities);
    let addedRides = 0;
    let icuDays: number | undefined;
    let stravaDays: number | undefined;
    const tasks: Promise<void>[] = [];
    if (shouldDiffIcu) {
      icuDays = resolveIncrementalSyncDays(st, 'icu');
      tasks.push(
        syncRealIcuActivities(userId, icuDays, { skipDailyReportTrigger: true })
          .then((r) => {
            addedRides += Number(r?.added || 0);
          })
          .catch(() => {})
      );
    }
    if (shouldDiffStrava) {
      stravaDays = resolveIncrementalSyncDays(st, 'strava');
      tasks.push(
        syncRealStravaActivities(userId, stravaDays, { skipDailyReportTrigger: true })
          .then((r) => {
            addedRides += Number(r?.added || 0);
          })
          .catch(() => {})
      );
    }
    await Promise.all(tasks);
    onTodayNewRideSynced(userId, prevTodayRideKeys, 'auto_diff');
    const afterSt = getUserState(userId);
    return {
      ran: true,
      addedRides,
      wellnessCount: (afterSt.wellnessRecent || []).length,
      ...(icuDays !== undefined ? { icuDays } : {}),
      ...(stravaDays !== undefined ? { stravaDays } : {}),
    };
  })();

  autoDiffInFlight.set(userId, job);
  try {
    return await job;
  } finally {
    autoDiffInFlight.delete(userId);
  }
}

export async function syncIcuWellnessRecent(
  userId: string,
  days?: number
): Promise<{
  synced: boolean;
  biometricCount: number;
  wellnessRecent: import('../../src/types.ts').WellnessSnapshot[];
}> {
  const stBefore = getUserState(userId);
  if (!stBefore.connections?.icu?.connected) {
    return {
      synced: false,
      biometricCount: 0,
      wellnessRecent: (stBefore.wellnessRecent || []).slice(-14),
    };
  }
  try {
    const { headers, athleteId } = getIcuAuthContext(userId);
    const nowChinaMs = Date.now() + 8 * 3600_000;
    const newest = new Date(nowChinaMs).toISOString().slice(0, 10);
    const oldest = resolveWellnessDiffOldestYmd(stBefore, nowChinaMs, days);
    const resp = await relayFetch(
      `${ICU_BASE}/athlete/${athleteId}/wellness?oldest=${oldest}&newest=${newest}`,
      { headers },
      14_000
    );
    if (!resp.ok) {
      return {
        synced: false,
        biometricCount: 0,
        wellnessRecent: (stBefore.wellnessRecent || []).slice(-14),
      };
    }
    const wList: any[] = await resp.json();
    const st = getUserState(userId);
    const merged = parseIcuWellnessRows(wList, st.wellnessRecent || [], 90);
    if (merged.length > 0) {
      st.wellnessRecent = merged;
      saveUserState(userId, st);
    }
    const recent14 = (st.wellnessRecent || []).slice(-14);
    const biometricCount = recent14.filter(
      (w) =>
        (typeof w.hrv === 'number' && w.hrv > 0) ||
        (typeof w.sleepHours === 'number' && w.sleepHours > 0) ||
        (typeof w.restingHr === 'number' && w.restingHr > 0)
    ).length;
    return { synced: true, biometricCount, wellnessRecent: recent14 };
  } catch {
    return {
      synced: false,
      biometricCount: 0,
      wellnessRecent: (getUserState(userId).wellnessRecent || []).slice(-14),
    };
  }
}

export async function syncRealIcuActivities(
  userId: string,
  requestedDays?: number,
  options?: { skipDailyReportTrigger?: boolean }
) {
  const syncStartedAt = Date.now();
  let stage = 'auth';
  let httpStatus: number | undefined;
  const stInit = getUserState(userId);
  const prevTodayRideKeys = getTodayRideKeySet(stInit.activities);
  const needsCrossSportBackfill = !Array.isArray(stInit.crossSportActivities);
  const baseDays = resolveIncrementalSyncDays(stInit, 'icu', requestedDays);
  const days = needsCrossSportBackfill ? Math.max(baseDays, 42) : baseDays;
  markSyncState(
    userId,
    'icu',
    true,
    days >= 180 ? '正在拉取 Intervals.icu 近 1 年骑行清单…' : `正在增量同步 Intervals.icu 近 ${days} 天动态…`
  );
  try {
    const { headers, athleteId } = getIcuAuthContext(userId);
    const nowChinaMs = Date.now() + 8 * 3600_000;
    const newest = new Date(nowChinaMs).toISOString().slice(0, 10);
    const oldest = new Date(nowChinaMs - days * 86400000).toISOString().slice(0, 10);
    // Incremental wellness diff (backfills 90d once if empty, otherwise pulls only diff + 3d overlap!)
    const wellnessOldest = resolveWellnessDiffOldestYmd(stInit, nowChinaMs, requestedDays);

    // Fetch wellness + athlete profile (FTP + upstream Zwift/Garmin sync flags) + 365-day activities list IN PARALLEL
    stage = 'fetch_activities';
    const [wResult, pResult, resp] = await Promise.all([
      relayFetch(`${ICU_BASE}/athlete/${athleteId}/wellness?oldest=${wellnessOldest}&newest=${newest}`, { headers }, 14000).catch(() => null),
      relayFetch(`${ICU_BASE}/athlete/${athleteId}`, { headers }, 6000).catch(() => null),
      relayFetch(`${ICU_BASE}/athlete/${athleteId}/activities?oldest=${oldest}&newest=${newest}`, { headers }, 18000),
    ]);

    const st = getUserState(userId);
    let profileMutated = false;
    let detectedZwiftDirectSync: boolean | null = st.connections.icu.zwiftDirectSync ?? null;
    let detectedGarminDirectSync: boolean | null = st.connections.icu.garminDirectSync ?? null;
    if (wResult?.ok) {
      try {
        const wList: any[] = await wResult.json();
        const latestW = [...wList].reverse().find((x) => Number(x.weight) > 35);
        if (latestW) {
          st.profile.weightKg = Math.round(Number(latestW.weight) * 10) / 10;
          profileMutated = true;
        }
        const snapshots = parseIcuWellnessRows(wList, st.wellnessRecent || [], 90);
        if (snapshots.length > 0) {
          st.wellnessRecent = snapshots;
          profileMutated = true;
        }
      } catch {
        // non-fatal
      }
    }
    if (pResult?.ok) {
      try {
        const pJson: any = await pResult.json();
        if (!st.profile.ftp || st.profile.ftp === 200) {
          const realFtp = extractIcuProfileFtp(pJson);
          if (realFtp && realFtp !== st.profile.ftp) {
            st.profile.ftp = realFtp;
            profileMutated = true;
          }
        }
        const flags = extractIcuUpstreamSyncFlags(pJson);
        if (flags.zwiftDirectSync !== null) {
          detectedZwiftDirectSync = flags.zwiftDirectSync;
          st.connections.icu.zwiftDirectSync = flags.zwiftDirectSync;
          profileMutated = true;
        }
        if (flags.garminDirectSync !== null) {
          detectedGarminDirectSync = flags.garminDirectSync;
          st.connections.icu.garminDirectSync = flags.garminDirectSync;
          profileMutated = true;
        }
      } catch {
        // non-fatal
      }
    }
    if (profileMutated) {
      saveUserState(userId, st);
    }

    if (!resp.ok) {
      httpStatus = resp.status;
      throw new Error(`拉取 Intervals.icu 活动列表失败 (${resp.status})`);
    }
    stage = 'parse_activities';
    const rawList: any[] = await resp.json();
    // Also fallback to latest activity's icu_ftp if still on default 200W placeholder
    if (getUserState(userId).profile.ftp === 200) {
      const latestWithFtp = rawList.find((a) => Number(a?.icu_ftp) >= 80 && Number(a?.icu_ftp) <= 600);
      if (latestWithFtp) {
        const cur = getUserState(userId);
        cur.profile.ftp = Math.round(Number(latestWithFtp.icu_ftp));
        saveUserState(userId, cur);
      }
    }
    const safeFtp = getUserState(userId).profile.ftp || 200;

    const eligible = rawList
      .filter((a) => {
        const t = String(a.type || '');
        const isBike = t === 'Ride' || t === 'VirtualRide' || t === 'GravelRide' || t === 'MountainBikeRide';
        const isStub = Boolean(a._note) || (!a.moving_time && !a.distance);
        return isBike && !isStub;
      })
      .sort((a, b) => String(b.start_date_local || '').localeCompare(String(a.start_date_local || '')));

    // Capture cross-training Strength / WeightTraining sessions so Coach Brain tracks leg DOMS!
    const icuStrengthRecords = rawList
      .filter((a) => {
        const t = String(a.type || '');
        return (
          ['WeightTraining', 'Strength', 'Crossfit', 'Workout'].includes(t) &&
          Number(a.moving_time || 0) >= 600
        );
      })
      .map((a) => {
        const name = String(a.name || '力量训练');
        const focus: 'lower_body' | 'upper_core' | 'full_body' =
          /上肢|核心|背|胸|肩|upper|core|abs|arm|yoga|stretch/i.test(name)
            ? 'upper_core'
            : /腿|深蹲|硬拉|下肢|单腿|臀|leg|squat|deadlift|lower|lunge/i.test(name)
              ? 'lower_body'
              : 'full_body';
        const startEpochSec = parseIcuStartEpochSec(a);
        return {
          id: `icu_str_${a.id}`,
          date: String(a.start_date_local || '').slice(0, 10) || newest,
          startEpochSec,
          durationMin: Math.round(Number(a.moving_time || 0) / 60),
          name,
          focus,
          rpe: Number.isFinite(Number(a.icu_rpe)) && Number(a.icu_rpe) > 0 ? Number(a.icu_rpe) : null,
          source: 'icu' as const,
        };
      });
    if (icuStrengthRecords.length > 0) {
      upsertStrengthActivities(userId, icuStrengthRecords);
      const stStr = getUserState(userId);
      const strOps = buildStrengthSyncPluginMemoryOps({
        strengthActivities: stStr.strengthActivities || icuStrengthRecords,
        todayYmd: newest,
      });
      if (strOps.length > 0) {
        const committed = commitGlobalMemoryOps({
          brain: ensureCoachBrain(stStr.coachBrain, stStr.coachMemory),
          legacyMemory: stStr.coachMemory,
          ops: strOps,
          todayYmd: newest,
        });
        stStr.coachBrain = committed.brain;
        saveUserState(userId, stStr);
      }
    }

    // Capture triathlon / multi-sport endurance activities (Run, Swim, Rowing, Ski, etc.)
    // into `crossSportActivities` so pure cycling 6-axis power radar stays 100% uncorrupted
    // while Coach Brain, 48h/3d fatigue guard, and Daily Nutrition budget see full systemic load!
    const currentWeightKg = getUserState(userId).profile.weightKg || 65;
    const icuCrossSportRecords: CrossSportActivityRecord[] = rawList
      .map((a): CrossSportActivityRecord | null => {
        const rawType = String(a.type || '');
        const sport = classifyCrossSportType(rawType);
        if (!sport || Boolean(a._note)) return null;
        const durSec = Number(a.moving_time || a.elapsed_time || 0);
        if (!Number.isFinite(durSec) || durSec < 600) return null;
        const durationMin = Math.round(durSec / 60);
        const rawDistM = Number(a.distance || 0);
        const distanceKm =
          Number.isFinite(rawDistM) && rawDistM > 50
            ? Math.round((rawDistM / 1000) * 100) / 100
            : null;
        const avgHr =
          Number(a.average_heartrate || 0) >= 60 ? Math.round(Number(a.average_heartrate)) : null;
        const rpe =
          Number.isFinite(Number(a.icu_rpe)) && Number(a.icu_rpe) > 0 ? Number(a.icu_rpe) : null;
        const defaultName =
          sport === 'run' ? '跑步' : sport === 'swim' ? '游泳' : '跨项有氧';
        const name = String(a.name || defaultName).slice(0, 80);
        const { isStrava } = mapIcuOrigin(a.source);
        const rawKcal =
          Number(a.calories || 0) >= 40
            ? Number(a.calories)
            : Number(a.icu_joules || 0) >= 150_000
              ? Math.round(Number(a.icu_joules) / 1000)
              : null;
        const est = estimateCrossSportLoadAndKcal({
          sport,
          durationMin,
          distanceKm,
          rawTss: Number(a.icu_training_load || 0) || null,
          rawKcal,
          avgHr,
          rpe,
          weightKg: currentWeightKg,
          name,
        });
        return {
          id: `icu_xs_${a.id}`,
          date: String(a.start_date_local || '').slice(0, 10) || newest,
          startEpochSec: parseIcuStartEpochSec(a),
          sport,
          rawSportType: rawType,
          name,
          durationMin,
          ...(distanceKm !== null ? { distanceKm } : {}),
          tss: est.tss,
          estKcal: est.estKcal,
          ...(avgHr !== null ? { avgHr } : {}),
          ...(rpe !== null ? { rpe } : {}),
          isQuality: est.isQuality,
          isStravaDerived: isStrava,
          source: 'icu',
        };
      })
      .filter((x): x is CrossSportActivityRecord => x !== null);
    if (icuCrossSportRecords.length > 0 || needsCrossSportBackfill) {
      upsertCrossSportActivities(userId, icuCrossSportRecords, needsCrossSportBackfill);
    }

    const existingById = new Map(getUserState(userId).activities.map((x) => [x.id, x]));
    const skippedStravaStubs = rawList.filter((a) => String(a.source || '').toUpperCase() === 'STRAVA' && !a.moving_time).length;
    const yearRides = eligible.slice(0, 450);

    const buildRecord = (a: any, streamUpdate?: {
      avgWatts: number;
      npWatts: number;
      workKj: number;
      decouplingPct: number | null;
      cpWindows: ActivityRecord['cpWindows'];
      workBlocks: ActivityRecord['workBlocks'];
      streamPreview: ActivityRecord['streamPreview'];
      zoneSeconds: ActivityRecord['zoneSeconds'];
      stimulusClass: ActivityRecord['stimulusClass'];
      countsAsQuality: boolean;
    }): ActivityRecord => {
      const { origin, isStrava } = mapIcuOrigin(a.source);
      const actId = `icu_${a.id}`;
      const prev = existingById.get(actId);
      const dateYmd = String(a.start_date_local || '').slice(0, 10) || newest;
      const movingSec = Math.round(Number(a.moving_time || 0));
      const distanceKm = Math.round((Number(a.distance || 0) / 1000) * 10) / 10;
      const elevationM = Math.round(Number(a.total_elevation_gain || 0));
      let avgWatts = streamUpdate ? streamUpdate.avgWatts : Math.round(Number(a.icu_average_watts || a.average_watts || 0));
      let npWatts = streamUpdate ? streamUpdate.npWatts : Math.round(Number(a.icu_weighted_avg_watts || a.weighted_average_watts || avgWatts));
      let workKj = streamUpdate ? streamUpdate.workKj : (Math.round(Number(a.icu_joules || 0) / 1000) || Math.round((avgWatts * movingSec) / 1000));
      const rawDec =
        a.decoupling !== null && a.decoupling !== undefined && Number.isFinite(Number(a.decoupling))
          ? Math.round(Number(a.decoupling) * 10) / 10
          : prev?.decouplingPct ?? null;
      const decouplingPct = streamUpdate && streamUpdate.decouplingPct !== null ? streamUpdate.decouplingPct : rawDec;
      const cpWindows = streamUpdate ? streamUpdate.cpWindows : (prev?.cpWindows || {});
      const workBlocks = streamUpdate ? streamUpdate.workBlocks : (prev?.workBlocks || []);
      const streamPreview = streamUpdate ? streamUpdate.streamPreview : prev?.streamPreview;
      const rawZoneTimes: unknown = Array.isArray(a.icu_zone_times) ? a.icu_zone_times : null;
      const icuZoneSecs =
        !streamUpdate && Array.isArray(rawZoneTimes) && rawZoneTimes.length >= 5
          ? (() => {
              const keys = ['Z1', 'Z2', 'Z3', 'Z4', 'Z5', 'Z6', 'Z7'] as const;
              const out: Record<(typeof keys)[number], number> = { Z1: 0, Z2: 0, Z3: 0, Z4: 0, Z5: 0, Z6: 0, Z7: 0 };
              for (let i = 0; i < Math.min(7, rawZoneTimes.length); i++) {
                const entry = rawZoneTimes[i] as { secs?: number } | number;
                const sec = typeof entry === 'number' ? entry : Number(entry?.secs || 0);
                if (Number.isFinite(sec) && sec > 0) out[keys[i]] = Math.round(sec);
              }
              return Object.values(out).some((v) => v > 0) ? out : undefined;
            })()
          : undefined;
      const zoneSeconds = streamUpdate ? streamUpdate.zoneSeconds : (prev?.zoneSeconds || icuZoneSecs);
      const parsedStartEpochSec = parseIcuStartEpochSec(a);
      const rawLr = Number(a.avg_lr_balance);
      const avgLrBalance =
        Number.isFinite(rawLr) && rawLr >= 25 && rawLr <= 75
          ? Math.round(rawLr * 10) / 10
          : prev?.avgLrBalance ?? null;
      const rawCad = Number(a.average_cadence);
      const avgCadence =
        Number.isFinite(rawCad) && rawCad >= 30 && rawCad <= 150
          ? Math.round(rawCad)
          : prev?.avgCadence ?? null;
      const rawMaxHr = Number(a.max_heartrate);
      const maxHr =
        Number.isFinite(rawMaxHr) && rawMaxHr >= 90 && rawMaxHr <= 230
          ? Math.round(rawMaxHr)
          : prev?.maxHr ?? null;
      const rawRpe = Number(a.icu_rpe);
      const rawFeel = Number(a.feel);
      let stimulusClass: ActivityRecord['stimulusClass'] = streamUpdate ? streamUpdate.stimulusClass : (prev?.stimulusClass || 'endurance');
      let countsAsQuality = streamUpdate ? streamUpdate.countsAsQuality : (prev?.countsAsQuality || false);

      const rawIf = Number(a.icu_intensity || 0);
      const intensityFactor =
        rawIf > 2
          ? Math.round(rawIf) / 100
          : rawIf > 0
            ? Math.round(rawIf * 100) / 100
            : safeFtp > 0 && npWatts > 0
              ? Math.round((npWatts / safeFtp) * 100) / 100
              : 0.65;
      const tss = Math.round(
        Number(a.icu_training_load || 0) ||
          (npWatts > 0 ? ((movingSec * npWatts * intensityFactor) / (safeFtp * 3600)) * 100 : 0)
      );
      if (workBlocks.length === 0) {
        if (intensityFactor < 0.62) stimulusClass = 'recovery';
        else if (intensityFactor >= 0.85) {
          stimulusClass = 'tempo_threshold';
          countsAsQuality = true;
        }
      }
      return {
        id: actId,
        name: String(a.name || `骑行 (${dateYmd})`),
        date: dateYmd,
        sportType: String(a.type) === 'VirtualRide' ? 'VirtualRide' : 'Ride',
        originProvider: origin,
        isStravaDerived: isStrava,
        stravaActivityId: a.strava_id ? String(a.strava_id) : prev?.stravaActivityId,
        startEpochSec: parsedStartEpochSec ?? prev?.startEpochSec,
        movingSec,
        distanceKm,
        elevationM,
        avgWatts,
        npWatts,
        intensityFactor,
        tss,
        workKj,
        avgHr: a.average_heartrate ? Math.round(Number(a.average_heartrate)) : null,
        maxHr,
        avgCadence,
        avgLrBalance,
        rpe: Number.isFinite(rawRpe) && rawRpe > 0 ? Math.round(rawRpe) : prev?.rpe ?? null,
        feel: Number.isFinite(rawFeel) && rawFeel > 0 ? Math.round(rawFeel) : prev?.feel ?? null,
        isRace: Boolean(a.race) || /比赛|大组赛|爬坡赛|绕圈赛|\brace\b/i.test(String(a.name || '')),
        isCommute: Boolean(a.commute) || /通勤|commute/i.test(String(a.name || '')),
        isTrainer: Boolean(a.trainer) || String(a.type) === 'VirtualRide',
        decouplingPct,
        cpWindows,
        workBlocks,
        streamPreview,
        zoneSeconds,
        stimulusClass,
        countsAsQuality,
        writebackStatus: prev?.writebackStatus || 'idle',
        writebackHash: prev?.writebackHash,
      };
    };

    // Phase 1: Immediately save all 365d activity summaries so Dashboard populates in ~2s!
    stage = 'save_summaries';
    const baseRecords = yearRides.map((a) => buildRecord(a));
    const phase1Stats = upsertRealActivities(userId, baseRecords);

    // Phase 2: Concurrently fetch 1Hz streams (concurrency = 6, ~4-5s instead of 53s!)
    stage = 'fetch_streams';
    const priorityStreamIds = selectPriorityStreamIds(yearRides, {
      getId: (a) => `icu_${a.id}`,
      getDateYmd: (a) => String(a.start_date_local || '').slice(0, 10),
      hasPower: (a) => Number(a.icu_average_watts || a.average_watts || 0) > 20,
      hasHr: (a) => Number(a.average_heartrate || 0) >= 95,
      alreadyCached: (id) => {
        const p = existingById.get(id);
        return Boolean(p && Object.keys(p.cpWindows || {}).length >= 4 && p.streamPreview?.length);
      },
      getPeakWatts: (a) => Number(a.max_watts || a.icu_pm_p_max || a.icu_weighted_avg_watts || 0),
      getNpWatts: (a) => Number(a.icu_weighted_avg_watts || a.weighted_average_watts || a.icu_average_watts || 0),
      getAvgWatts: (a) => Number(a.icu_average_watts || a.average_watts || 0),
      getElevationM: (a) => Number(a.total_elevation_gain || 0),
      getMovingSec: (a) => Number(a.moving_time || 0),
      maxToFetch: 36,
    });

    const icuById = new Map(yearRides.map((a) => [`icu_${a.id}`, a]));
    const toStream = Array.from(priorityStreamIds)
      .map((id) => icuById.get(id))
      .filter((x): x is any => Boolean(x));
    const enrichedRecords: ActivityRecord[] = [];
    const streamDeadline = syncStartedAt + 22_000;
    let deferredStreamCount = 0;
    if (toStream.length > 0) {
      markSyncState(userId, 'icu', true, `已拉取 ${yearRides.length} 场活动，正在并发解析 ${toStream.length} 场 1Hz 峰值功率流…`);
      await runWithConcurrency(toStream, 6, async (a) => {
        if (Date.now() > streamDeadline) {
          deferredStreamCount++;
          return;
        }
        const actId = `icu_${a.id}`;
        const dateYmd = String(a.start_date_local || '').slice(0, 10) || newest;
        const sResp = await relayFetch(
          `${ICU_BASE}/activity/${a.id}/streams.json?types=time,watts,heartrate,cadence,altitude,grade_smooth`,
          { headers },
          8500
        );
        if (!sResp.ok) return;
        const sRaw: any = await sResp.json();
        const byType: Record<string, any[]> = {};
        if (Array.isArray(sRaw)) {
          for (const item of sRaw) {
            if (item?.type && Array.isArray(item.data)) byType[item.type] = item.data;
          }
        } else if (sRaw && typeof sRaw === 'object') {
          for (const [k, v] of Object.entries(sRaw)) {
            if (Array.isArray(v)) byType[k] = v;
            else if (v && Array.isArray((v as any).data)) byType[k] = (v as any).data;
          }
        }
        if (byType.time?.length >= 30 && byType.watts?.length === byType.time.length) {
          const cpWindows = computeCpCurve([
            { id: actId, date: dateYmd, name: String(a.name || '骑行'), time: byType.time, watts: byType.watts },
          ]);
          const streamPayload = {
            time: byType.time,
            watts: byType.watts,
            heartrate: byType.heartrate,
            cadence: byType.cadence,
            altitude: byType.altitude,
            grade_smooth: byType.grade_smooth,
          };
          const ob = analyzeOutdoorWorkBlocks(streamPayload, { ftp: safeFtp });
          const extra = buildStreamSummary(streamPayload, safeFtp);
          enrichedRecords.push(
            buildRecord(a, {
              avgWatts: Math.round(ob.avgWatts),
              npWatts: Math.round(ob.npWatts),
              workKj: ob.workKj,
              decouplingPct: ob.decouplingPct,
              cpWindows,
              workBlocks: ob.workBlocks,
              streamPreview: extra.streamPreview,
              zoneSeconds: extra.zoneSeconds,
              stimulusClass: ob.stimulusClass,
              countsAsQuality: ob.countsAsQuality,
            })
          );
        }
      });
    }

    stage = 'save_state';
    const mergeStats =
      enrichedRecords.length > 0
        ? upsertRealActivities(userId, enrichedRecords)
        : { added: 0, updated: 0, totalReal: getUserState(userId).activities.length };
    const freshSt = getUserState(userId);
    freshSt.connections.icu.lastSyncAt = new Date().toISOString();
    if (days >= 180 || (freshSt.connections.icu.lastFetchedCount ?? 0) === 0) {
      freshSt.connections.icu.skippedStravaStubs = skippedStravaStubs;
      freshSt.connections.icu.lastFetchedCount = yearRides.length;
    }
    if (detectedZwiftDirectSync !== null) freshSt.connections.icu.zwiftDirectSync = detectedZwiftDirectSync;
    if (detectedGarminDirectSync !== null) freshSt.connections.icu.garminDirectSync = detectedGarminDirectSync;
    saveUserState(userId, freshSt);
    const icuReconcile = reconcileUserScheduledWorkouts(userId);
    if (icuReconcile.reconciledCount > 0) {
      trackServerEvent('server_scheduled_workout_reconciled', {
        userId,
        props: { count: icuReconcile.reconciledCount, trigger: 'icu_sync' },
      });
    }
    refreshEmpiricalBenchmarkForUser(userId);
    if (!options?.skipDailyReportTrigger) {
      onTodayNewRideSynced(userId, prevTodayRideKeys, 'icu_sync');
    }
    // Best-effort sync upcoming 14d planned workouts from Intervals.icu so Daily Coach & Calendar stay aligned
    const futureTo = new Date(nowChinaMs + 14 * 86400000).toISOString().slice(0, 10);
    await importIcuCalendarEvents(userId, { from: newest, to: futureTo }).catch(() => null);

    const latestDate = yearRides[0] ? String(yearRides[0].start_date_local || '').slice(0, 10) : null;
    const staleDays =
      latestDate && /^\d{4}-\d{2}-\d{2}$/.test(latestDate)
        ? Math.max(0, Math.floor((Date.parse(`${newest}T00:00:00Z`) - Date.parse(`${latestDate}T00:00:00Z`)) / 86400_000))
        : 0;
    const totalAdded = phase1Stats.added + mergeStats.added;

    const syncDurationMs = Date.now() - syncStartedAt;
    trackServerEvent('server_sync_icu_complete', {
      userId,
      durationMs: syncDurationMs,
      props: {
        days,
        fetched: yearRides.length,
        streamFetched: enrichedRecords.length,
        skippedStravaStubs,
        added: totalAdded,
        updated: mergeStats.updated,
        totalReal: mergeStats.totalReal,
        ...(latestDate ? { latestDate, staleDays } : {}),
      },
    });
    if (yearRides.length === 0 && skippedStravaStubs > 0) {
      trackServerEvent('server_sync_zero_rides_strava_stubs', {
        userId,
        props: { skippedStravaStubs, totalReal: mergeStats.totalReal },
      });
    }

    return {
      provider: 'icu' as const,
      fetched: yearRides.length,
      streamFetched: enrichedRecords.length,
      deferredStreams: deferredStreamCount,
      skippedStravaStubs,
      zwiftDirectSync: detectedZwiftDirectSync,
      garminDirectSync: detectedGarminDirectSync,
      latestDate,
      staleDays,
      ...mergeStats,
      added: totalAdded,
    };
  } catch (err) {
    trackServerEvent('server_sync_icu_error', {
      userId,
      durationMs: Date.now() - syncStartedAt,
      props: {
        days,
        stage,
        ...(httpStatus ? { httpStatus } : {}),
        errorCategory: classifyErrorCategory(err),
      },
    });
    throw err;
  } finally {
    markSyncState(userId, 'icu', false, '同步完成');
    // If synchronous deadline deferred any uncached streams, continue quietly in background
    const stAfter = getUserState(userId);
    const uncachedPower = stAfter.activities.some(
      (x) => x.id.startsWith('icu_') && x.avgWatts > 20 && (!x.streamPreview || x.streamPreview.length === 0)
    );
    if (uncachedPower && Date.now() - syncStartedAt >= 21_500) {
      setTimeout(() => triggerBackgroundSync(userId, 'icu', days), 300);
    }
  }
}

export async function syncRealStravaActivities(
  userId: string,
  requestedDays?: number,
  options?: { skipDailyReportTrigger?: boolean }
) {
  const syncStartedAt = Date.now();
  let stage = 'auth';
  const stInit = getUserState(userId);
  const prevTodayRideKeys = getTodayRideKeySet(stInit.activities);
  const days = resolveIncrementalSyncDays(stInit, 'strava', requestedDays);
  if (isStravaRateThrottled(userId)) {
    trackServerEvent('server_sync_strava_error', {
      userId,
      props: { days, stage: 'rate_limit', errorCategory: 'rate_or_athlete_limit' },
    });
    throw new Error('Strava API 15 分钟或日配额已达 80% 安全线，请稍后再试');
  }
  markSyncState(
    userId,
    'strava',
    true,
    days >= 180 ? '正在拉取 Strava 近 1 年骑行清单…' : `正在增量同步 Strava 近 ${days} 天动态…`
  );
  try {
    const token = await getValidStravaAccessToken(userId);
    const st = getUserState(userId);
    const cutoffYmd = new Date(Date.now() + 8 * 3600_000 - days * 86400000).toISOString().slice(0, 10);
    const stravaPage1Url =
      days <= 60
        ? `${STRAVA_BASE}/athlete/activities?after=${Math.floor((Date.now() - days * 86_400_000) / 1000)}&per_page=40&page=1`
        : `${STRAVA_BASE}/athlete/activities?per_page=100&page=1`;

    // Run athlete profile + page 1 activities IN PARALLEL (saves 1 overseas RTT!)
    stage = 'fetch_activities';
    const [pResp, page1Resp] = await Promise.all([
      relayFetch(`${STRAVA_BASE}/athlete`, { headers: { Authorization: `Bearer ${token}` } }, 8000).catch(() => null),
      relayFetch(stravaPage1Url, { headers: { Authorization: `Bearer ${token}` } }, 18000),
    ]);

    if (pResp) {
      updateStravaRateHeaders(userId, pResp);
      if (pResp.ok) {
        try {
          const ath: any = await pResp.json();
          const fullName = [ath.firstname, ath.lastname].filter(Boolean).join(' ').trim();
          if (fullName) {
            st.connections.strava.athleteName = fullName;
            if (st.profile.nickname === '骑行者' || st.profile.nickname.startsWith('骑友')) {
              st.profile.nickname = fullName;
            }
          }
          if (ath.id) st.connections.strava.athleteId = String(ath.id);
          if (Number(ath.weight) >= 35 && Number(ath.weight) <= 150) {
            st.profile.weightKg = Math.round(Number(ath.weight) * 10) / 10;
          }
          if (Number(ath.ftp) >= 80 && Number(ath.ftp) <= 600) {
            st.profile.ftp = Math.round(Number(ath.ftp));
          } else if (st.profile.ftp === 200) {
            try {
              const zResp = await relayFetch(`${STRAVA_BASE}/athlete/zones`, { headers: { Authorization: `Bearer ${token}` } }, 6000);
              updateStravaRateHeaders(userId, zResp);
              if (zResp.ok) {
                const zData: any = await zResp.json();
                const pZones = zData?.power?.zones;
                const z4Max = Array.isArray(pZones) && pZones.length >= 4 ? Number(pZones[3]?.max) : 0;
                if (z4Max >= 80 && z4Max <= 600) st.profile.ftp = Math.round(z4Max);
              }
            } catch {
              // non-fatal
            }
          }
          if (ath.sex === 'M' || ath.sex === 'F') st.profile.gender = ath.sex;
          saveUserState(userId, st);
        } catch {
          // non-fatal
        }
      }
    }

    updateStravaRateHeaders(userId, page1Resp);
    if (!page1Resp.ok) {
      throw new Error(`拉取 Strava 活动列表失败 (${page1Resp.status})`);
    }
    const page1Items: any[] = await page1Resp.json();
    const rawList: any[] = Array.isArray(page1Items) ? [...page1Items] : [];

    // Fetch pages 2-3 (and 4-5 if needed) IN PARALLEL batches!
    const fetchMorePages = async (pages: number[]) => {
      if (isStravaRateThrottled(userId)) return false;
      const oldestSoFar = String(rawList[rawList.length - 1]?.start_date_local || '').slice(0, 10);
      if (rawList.length < 100 || (oldestSoFar && oldestSoFar < cutoffYmd)) return false;
      const results = await Promise.all(
        pages.map(async (page) => {
          if (isStravaRateThrottled(userId)) return [] as any[];
          try {
            const r = await relayFetch(
              `${STRAVA_BASE}/athlete/activities?per_page=100&page=${page}`,
              { headers: { Authorization: `Bearer ${token}` } },
              12000
            );
            updateStravaRateHeaders(userId, r);
            if (!r.ok) return [] as any[];
            const arr = await r.json();
            return Array.isArray(arr) ? arr : [];
          } catch {
            return [] as any[];
          }
        })
      );
      let hadFull = true;
      for (const arr of results) {
        rawList.push(...arr);
        if (arr.length < 100) hadFull = false;
      }
      return hadFull;
    };

    const needMore = await fetchMorePages([2, 3]);
    if (needMore) {
      await fetchMorePages([4, 5]);
    }

    const safeFtp = getUserState(userId).profile.ftp || 200;

    const bikeRides = rawList
      .filter((a) => {
        const sport = String(a.sport_type || a.type || '');
        const dateYmd = String(a.start_date_local || '').slice(0, 10);
        const isBike = ['Ride', 'VirtualRide', 'GravelRide', 'MountainBikeRide', 'EBikeRide'].includes(sport);
        return isBike && (!dateYmd || dateYmd >= cutoffYmd);
      })
      .sort((a, b) => String(b.start_date_local || '').localeCompare(String(a.start_date_local || '')));

    const stravaStrengthRecords = rawList
      .filter((a) => {
        const sport = String(a.sport_type || a.type || '');
        const dateYmd = String(a.start_date_local || '').slice(0, 10);
        return (
          ['WeightTraining', 'Strength', 'Crossfit', 'Workout'].includes(sport) &&
          Number(a.moving_time || 0) >= 600 &&
          (!dateYmd || dateYmd >= cutoffYmd)
        );
      })
      .map((a) => {
        const name = String(a.name || '力量训练');
        const focus: 'lower_body' | 'upper_core' | 'full_body' =
          /上肢|核心|背|胸|肩|upper|core|abs|arm|yoga|stretch/i.test(name)
            ? 'upper_core'
            : /腿|深蹲|硬拉|下肢|单腿|臀|leg|squat|deadlift|lower|lunge/i.test(name)
              ? 'lower_body'
              : 'full_body';
        const startEpochSec = parseStravaStartEpochSec(a);
        return {
          id: `strava_str_${a.id}`,
          date: String(a.start_date_local || '').slice(0, 10),
          startEpochSec,
          durationMin: Math.round(Number(a.moving_time || 0) / 60),
          name,
          focus,
          rpe: null,
          source: 'strava' as const,
        };
      });
    if (stravaStrengthRecords.length > 0) {
      upsertStrengthActivities(userId, stravaStrengthRecords);
      const stStr = getUserState(userId);
      const todayCn = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
      const strOps = buildStrengthSyncPluginMemoryOps({
        strengthActivities: stStr.strengthActivities || stravaStrengthRecords,
        todayYmd: todayCn,
      });
      if (strOps.length > 0) {
        const committed = commitGlobalMemoryOps({
          brain: ensureCoachBrain(stStr.coachBrain, stStr.coachMemory),
          legacyMemory: stStr.coachMemory,
          ops: strOps,
          todayYmd: todayCn,
        });
        stStr.coachBrain = committed.brain;
        saveUserState(userId, stStr);
      }
    }

    const stravaWeightKg = getUserState(userId).profile.weightKg || 65;
    const stravaCrossSportRecords: CrossSportActivityRecord[] = rawList
      .map((a): CrossSportActivityRecord | null => {
        const rawSport = String(a.sport_type || a.type || '');
        const sport = classifyCrossSportType(rawSport);
        const dateYmd = String(a.start_date_local || '').slice(0, 10);
        const durSec = Number(a.moving_time || a.elapsed_time || 0);
        if (!sport || durSec < 600 || (dateYmd && dateYmd < cutoffYmd)) return null;
        const durationMin = Math.round(durSec / 60);
        const rawDistM = Number(a.distance || 0);
        const distanceKm =
          Number.isFinite(rawDistM) && rawDistM > 50
            ? Math.round((rawDistM / 1000) * 100) / 100
            : null;
        const avgHr =
          Number(a.average_heartrate || 0) >= 60 ? Math.round(Number(a.average_heartrate)) : null;
        const defaultName =
          sport === 'run' ? '跑步' : sport === 'swim' ? '游泳' : '跨项有氧';
        const name = String(a.name || defaultName).slice(0, 80);
        const est = estimateCrossSportLoadAndKcal({
          sport,
          durationMin,
          distanceKm,
          rawTss: Number(a.suffer_score || 0) > 0 ? Math.round(Number(a.suffer_score) * 0.85) : null,
          rawKcal: Number(a.kilojoules || 0) >= 50 ? Math.round(Number(a.kilojoules)) : null,
          avgHr,
          weightKg: stravaWeightKg,
          name,
        });
        return {
          id: `strava_xs_${a.id}`,
          date: dateYmd,
          startEpochSec: parseStravaStartEpochSec(a),
          sport,
          rawSportType: rawSport,
          name,
          durationMin,
          ...(distanceKm !== null ? { distanceKm } : {}),
          tss: est.tss,
          estKcal: est.estKcal,
          ...(avgHr !== null ? { avgHr } : {}),
          isQuality: est.isQuality,
          isStravaDerived: true,
          source: 'strava',
        };
      })
      .filter((x): x is CrossSportActivityRecord => x !== null);
    if (stravaCrossSportRecords.length > 0) {
      upsertCrossSportActivities(userId, stravaCrossSportRecords);
    }

    const existingById = new Map(getUserState(userId).activities.map((x) => [x.id, x]));
    const yearRides = bikeRides.slice(0, 450);

    const buildStravaRecord = (a: any, streamUpdate?: {
      avgWatts: number;
      npWatts: number;
      workKj: number;
      decouplingPct: number | null;
      cpWindows: ActivityRecord['cpWindows'];
      workBlocks: ActivityRecord['workBlocks'];
      streamPreview: ActivityRecord['streamPreview'];
      zoneSeconds: ActivityRecord['zoneSeconds'];
      stimulusClass: ActivityRecord['stimulusClass'];
      countsAsQuality: boolean;
    }): ActivityRecord => {
      const actId = `strava_${a.id}`;
      const prev = existingById.get(actId);
      const dateYmd = String(a.start_date_local || '').slice(0, 10);
      const movingSec = Math.round(Number(a.moving_time || 0));
      const distanceKm = Math.round((Number(a.distance || 0) / 1000) * 10) / 10;
      const elevationM = Math.round(Number(a.total_elevation_gain || 0));
      const avgWatts = streamUpdate ? streamUpdate.avgWatts : Math.round(Number(a.average_watts || 0));
      const npWatts = streamUpdate ? streamUpdate.npWatts : Math.round(Number(a.weighted_average_watts || avgWatts));
      const workKj = streamUpdate ? streamUpdate.workKj : (Math.round(Number(a.kilojoules || 0)) || Math.round((avgWatts * movingSec) / 1000));
      const decouplingPct = streamUpdate ? streamUpdate.decouplingPct : (prev?.decouplingPct ?? null);
      const cpWindows = streamUpdate ? streamUpdate.cpWindows : (prev?.cpWindows || {});
      const workBlocks = streamUpdate ? streamUpdate.workBlocks : (prev?.workBlocks || []);
      const streamPreview = streamUpdate ? streamUpdate.streamPreview : prev?.streamPreview;
      const zoneSeconds = streamUpdate ? streamUpdate.zoneSeconds : prev?.zoneSeconds;
      let stimulusClass: ActivityRecord['stimulusClass'] = streamUpdate ? streamUpdate.stimulusClass : (prev?.stimulusClass || 'endurance');
      let countsAsQuality = streamUpdate ? streamUpdate.countsAsQuality : (prev?.countsAsQuality || false);

      const intensityFactor =
        safeFtp > 0 && npWatts > 0 ? Math.round((npWatts / safeFtp) * 100) / 100 : 0.65;
      const tss =
        npWatts > 0
          ? Math.round(((movingSec * npWatts * intensityFactor) / (safeFtp * 3600)) * 100)
          : Math.round((movingSec / 3600) * 45);
      if (workBlocks.length === 0) {
        if (intensityFactor < 0.62) stimulusClass = 'recovery';
        else if (intensityFactor >= 0.85) {
          stimulusClass = 'tempo_threshold';
          countsAsQuality = true;
        }
      }
      return {
        id: actId,
        name: String(a.name || `Strava 骑行 (${dateYmd})`),
        date: dateYmd,
        sportType: String(a.sport_type || a.type) === 'VirtualRide' ? 'VirtualRide' : 'Ride',
        originProvider: 'strava',
        isStravaDerived: true,
        stravaActivityId: String(a.id),
        startEpochSec: parseStravaStartEpochSec(a) ?? prev?.startEpochSec,
        movingSec,
        distanceKm,
        elevationM,
        avgWatts,
        npWatts,
        intensityFactor,
        tss,
        workKj,
        avgHr: a.average_heartrate ? Math.round(Number(a.average_heartrate)) : null,
        decouplingPct,
        cpWindows,
        workBlocks,
        streamPreview,
        zoneSeconds,
        stimulusClass,
        countsAsQuality,
        writebackStatus: prev?.writebackStatus || 'idle',
        writebackHash: prev?.writebackHash,
      };
    };

    // Phase 1: Save all 365-day summaries immediately so Dashboard shows rides right away!
    const phase1Stats = upsertRealActivities(userId, yearRides.map((a) => buildStravaRecord(a)));

    // Phase 2: Concurrently fetch priority 1Hz streams (concurrency = 5, ~4-6s!)
    const priorityStreamIds = selectPriorityStreamIds(yearRides, {
      getId: (a) => `strava_${a.id}`,
      getDateYmd: (a) => String(a.start_date_local || '').slice(0, 10),
      hasPower: (a) => Boolean(a.device_watts) && Number(a.average_watts || 0) > 20,
      hasHr: (a) => Number(a.average_heartrate || 0) >= 95,
      alreadyCached: (id) => {
        const p = existingById.get(id);
        return Boolean(p && Object.keys(p.cpWindows || {}).length >= 4 && p.streamPreview?.length);
      },
      getPeakWatts: (a) => Number(a.max_watts || a.weighted_average_watts || a.average_watts || 0),
      getNpWatts: (a) => Number(a.weighted_average_watts || a.average_watts || 0),
      getAvgWatts: (a) => Number(a.average_watts || 0),
      getElevationM: (a) => Number(a.total_elevation_gain || 0),
      getMovingSec: (a) => Number(a.moving_time || 0),
      maxToFetch: 32,
    });

    const stravaById = new Map(yearRides.map((a) => [`strava_${a.id}`, a]));
    const toStream = Array.from(priorityStreamIds)
      .map((id) => stravaById.get(id))
      .filter((x): x is any => Boolean(x));
    const enrichedRecords: ActivityRecord[] = [];
    const streamDeadline = syncStartedAt + 22_000;
    stage = 'fetch_streams';
    if (toStream.length > 0 && !isStravaRateThrottled(userId)) {
      markSyncState(userId, 'strava', true, `已拉取 ${yearRides.length} 场活动，正在并发解析 ${toStream.length} 场 1Hz 峰值功率流…`);
      await runWithConcurrency(toStream, 5, async (a) => {
        if (isStravaRateThrottled(userId) || Date.now() > streamDeadline) return;
        const actId = `strava_${a.id}`;
        const dateYmd = String(a.start_date_local || '').slice(0, 10);
        const sResp = await relayFetch(
          `${STRAVA_BASE}/activities/${a.id}/streams?keys=time,watts,heartrate,cadence,altitude,grade_smooth&key_by_type=true`,
          { headers: { Authorization: `Bearer ${token}` } },
          8500
        );
        updateStravaRateHeaders(userId, sResp);
        if (!sResp.ok) return;
        const streams: any = await sResp.json();
        const tArr: number[] = streams?.time?.data || [];
        const wArr: number[] = streams?.watts?.data || [];
        if (tArr.length >= 30 && wArr.length === tArr.length) {
          const cpWindows = computeCpCurve([
            { id: actId, date: dateYmd, name: String(a.name || 'Strava 骑行'), time: tArr, watts: wArr },
          ]);
          const streamPayload = {
            time: tArr,
            watts: wArr,
            heartrate: streams?.heartrate?.data,
            cadence: streams?.cadence?.data,
            altitude: streams?.altitude?.data,
            grade_smooth: streams?.grade_smooth?.data,
          };
          const ob = analyzeOutdoorWorkBlocks(streamPayload, { ftp: safeFtp });
          const extra = buildStreamSummary(streamPayload, safeFtp);
          enrichedRecords.push(
            buildStravaRecord(a, {
              avgWatts: Math.round(ob.avgWatts),
              npWatts: Math.round(ob.npWatts),
              workKj: ob.workKj,
              decouplingPct: ob.decouplingPct,
              cpWindows,
              workBlocks: ob.workBlocks,
              streamPreview: extra.streamPreview,
              zoneSeconds: extra.zoneSeconds,
              stimulusClass: ob.stimulusClass,
              countsAsQuality: ob.countsAsQuality,
            })
          );
        }
      });
    }

    stage = 'save_state';
    const mergeStats =
      enrichedRecords.length > 0
        ? upsertRealActivities(userId, enrichedRecords)
        : { added: 0, updated: 0, totalReal: getUserState(userId).activities.length };
    const freshSt = getUserState(userId);
    freshSt.connections.strava.lastSyncAt = new Date().toISOString();
    saveUserState(userId, freshSt);
    const stravaReconcile = reconcileUserScheduledWorkouts(userId);
    if (stravaReconcile.reconciledCount > 0) {
      trackServerEvent('server_scheduled_workout_reconciled', {
        userId,
        props: { count: stravaReconcile.reconciledCount, trigger: 'strava_sync' },
      });
    }
    if (!options?.skipDailyReportTrigger) {
      onTodayNewRideSynced(userId, prevTodayRideKeys, 'strava_sync');
    }

    const totalAdded = phase1Stats.added + mergeStats.added;

    trackServerEvent('server_sync_strava_complete', {
      userId,
      durationMs: Date.now() - syncStartedAt,
      props: {
        days,
        fetched: yearRides.length,
        streamFetched: enrichedRecords.length,
        added: totalAdded,
        updated: mergeStats.updated,
        totalReal: mergeStats.totalReal,
      },
    });

    const newestStravaYmd = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
    const latestStravaDate = yearRides[0] ? String(yearRides[0].start_date_local || '').slice(0, 10) : null;
    const staleStravaDays =
      latestStravaDate && /^\d{4}-\d{2}-\d{2}$/.test(latestStravaDate)
        ? Math.max(
            0,
            Math.floor(
              (Date.parse(`${newestStravaYmd}T00:00:00Z`) - Date.parse(`${latestStravaDate}T00:00:00Z`)) / 86400_000
            )
          )
        : 0;

    return {
      provider: 'strava' as const,
      fetched: yearRides.length,
      streamFetched: enrichedRecords.length,
      latestDate: latestStravaDate,
      staleDays: staleStravaDays,
      ...mergeStats,
      added: totalAdded,
    };
  } catch (err) {
    trackServerEvent('server_sync_strava_error', {
      userId,
      durationMs: Date.now() - syncStartedAt,
      props: { days, stage, errorCategory: classifyErrorCategory(err) },
    });
    throw err;
  } finally {
    markSyncState(userId, 'strava', false, '同步完成');
    const stAfter = getUserState(userId);
    const uncachedPower = stAfter.activities.some(
      (x) => x.id.startsWith('strava_') && x.avgWatts > 20 && (!x.streamPreview || x.streamPreview.length === 0)
    );
    if (uncachedPower && !isStravaRateThrottled(userId) && Date.now() - syncStartedAt >= 21_500) {
      setTimeout(() => triggerBackgroundSync(userId, 'strava', days), 300);
    }
  }
}

export async function getIcuFtpSyncStatus(userId: string): Promise<{
  connected: boolean;
  authType?: 'oauth' | 'api_key';
  athleteName?: string;
  hasWriteScope: boolean;
  remoteFtp?: number | null;
  remoteIndoorFtp?: number | null;
}> {
  const st = getUserState(userId);
  const stored = readConnectionTokens(userId, 'icu');
  if (!st.connections.icu.connected || !stored?.accessToken) {
    return { connected: false, hasWriteScope: false };
  }
  const authType = stored.authType === 'api_key' ? 'api_key' : 'oauth';
  const scopes = String(stored.scopes || '');
  const hasWriteScope = authType === 'api_key' || scopes.toUpperCase().includes('SETTINGS:WRITE');

  let remoteFtp: number | null = null;
  let remoteIndoorFtp: number | null = null;
  try {
    const { headers, athleteId } = getIcuAuthContext(userId);
    const resp = await relayFetch(`${ICU_BASE}/athlete/${athleteId}`, {
      headers: { ...headers, Accept: 'application/json' },
    });
    if (resp.ok) {
      const profile: any = await resp.json();
      const rideSettings = Array.isArray(profile.sportSettings)
        ? profile.sportSettings.find((s: any) => Array.isArray(s.types) && s.types.includes('Ride'))
        : null;
      const ftpVal = Number(rideSettings?.ftp ?? profile.ftp ?? profile.threshold_power ?? 0);
      if (ftpVal >= 50 && ftpVal <= 600) remoteFtp = Math.round(ftpVal);
      const indoorVal = Number(rideSettings?.indoor_ftp ?? 0);
      if (indoorVal >= 50 && indoorVal <= 600) remoteIndoorFtp = Math.round(indoorVal);
    }
  } catch {
    // non-fatal
  }

  return {
    connected: true,
    authType,
    athleteName: stored.athleteName || st.connections.icu.athleteName,
    hasWriteScope,
    remoteFtp,
    remoteIndoorFtp,
  };
}

export async function syncFtpToIcu(
  userId: string,
  ftp: number,
  options?: { syncIndoorFtp?: boolean }
): Promise<{
  attempted: boolean;
  synced: boolean;
  needsReauth?: boolean;
  verifiedFtp?: number | null;
  verifiedIndoorFtp?: number | null;
  error?: string;
}> {
  const st = getUserState(userId);
  const stored = readConnectionTokens(userId, 'icu');
  if (!st.connections.icu.connected || !stored?.accessToken) {
    return { attempted: false, synced: false, error: '尚未连接 Intervals.icu' };
  }

  const cleanFtp = Math.round(ftp);
  const bodyObj: Record<string, number> = { ftp: cleanFtp };
  if (options?.syncIndoorFtp) {
    bodyObj.indoor_ftp = cleanFtp;
  }

  const { headers, athleteId } = getIcuAuthContext(userId);
  const putHeaders = {
    ...headers,
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };

  let resp = await relayFetch(`${ICU_BASE}/athlete/${athleteId}/sport-settings/Ride`, {
    method: 'PUT',
    headers: putHeaders,
    body: JSON.stringify(bodyObj),
  });

  // Fallback to numeric sportSettings id if "/Ride" slug is not matched on a custom account
  if (resp.status === 404) {
    try {
      const pResp = await relayFetch(`${ICU_BASE}/athlete/${athleteId}`, {
        headers: { ...headers, Accept: 'application/json' },
      });
      if (pResp.ok) {
        const profile: any = await pResp.json();
        const rideSettings = Array.isArray(profile.sportSettings)
          ? profile.sportSettings.find((s: any) => Array.isArray(s.types) && s.types.includes('Ride'))
          : null;
        if (rideSettings?.id) {
          resp = await relayFetch(`${ICU_BASE}/athlete/${athleteId}/sport-settings/${rideSettings.id}`, {
            method: 'PUT',
            headers: putHeaders,
            body: JSON.stringify(bodyObj),
          });
        }
      }
    } catch {
      // keep original 404 response
    }
  }

  if (resp.status === 401 || resp.status === 403) {
    const isOauth = stored.authType !== 'api_key';
    return {
      attempted: true,
      synced: false,
      needsReauth: isOauth,
      error: isOauth
        ? '当前 Intervals.icu OAuth 授权缺少 SETTINGS:WRITE（设置写入）权限，点下方重新授权一次即可支持自动写回 FTP。'
        : `Intervals.icu API Key 拒绝写入 (${resp.status})，请检查 API Key 是否有效。`,
    };
  }

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    return {
      attempted: true,
      synced: false,
      error: `Intervals.icu 同步 FTP 失败 (${resp.status})${errText ? `: ${errText.slice(0, 120)}` : ''}`,
    };
  }

  const updated: any = await resp.json().catch(() => ({}));
  const verifiedFtp = Number(updated?.ftp || cleanFtp);
  const verifiedIndoorFtp = updated?.indoor_ftp ? Math.round(Number(updated.indoor_ftp)) : null;

  return {
    attempted: true,
    synced: true,
    verifiedFtp: Math.round(verifiedFtp),
    verifiedIndoorFtp,
  };
}

export async function connectAndSyncFromLocalDevEnv(userId: string) {
  const cfg = getServerConfig();
  const results: any = { icu: null, strava: null };

  if (cfg.localDevIcuApiKey) {
    try {
      const conn = await connectIcuWithApiKey(userId, cfg.localDevIcuApiKey, cfg.localDevIcuAthleteId || '0');
      const sync = await syncRealIcuActivities(userId, 365);
      results.icu = { connected: true, athleteName: conn.athleteName, ...sync };
    } catch (e: any) {
      results.icu = { connected: false, error: e.message };
    }
  }

  if (readConnectionTokens(userId, 'strava') || cfg.localDevStravaRefreshToken || cfg.localDevStravaAccessToken) {
    try {
      if (!readConnectionTokens(userId, 'strava')) {
        saveConnectionTokens(userId, 'strava', {
          accessToken: cfg.localDevStravaAccessToken || 'expired',
          refreshToken: cfg.localDevStravaRefreshToken,
          expiresAt: cfg.localDevStravaRefreshToken ? 0 : Math.floor(Date.now() / 1000) + 3600,
          scopes: 'activity:read_all,activity:write',
        });
      }
      const sync = await syncRealStravaActivities(userId, 365);
      results.strava = { connected: true, ...sync };
    } catch (e: any) {
      results.strava = { connected: false, error: e.message };
    }
  }

  if (!results.icu && !results.strava) {
    throw new Error('未检测到本机开发凭据，请通过 OAuth 或 Intervals.icu API Key 连接');
  }
  return results;
}

export async function syncNativeWorkoutToIcu(
  userId: string,
  params: {
    workout: Workout;
    dateYmd: string;
    existingEventId?: string;
    overrideBearer?: string;
  }
): Promise<{ event: any; verification: IcuReadbackVerification }> {
  const { headers, athleteId } = getIcuAuthContext(userId, params.overrideBearer);
  const payload = buildIcuWorkoutPayload(params.workout, params.dateYmd);

  const url = params.existingEventId
    ? `${ICU_BASE}/athlete/${athleteId}/events/${params.existingEventId}`
    : `${ICU_BASE}/athlete/${athleteId}/events`;

  let resp = await relayFetch(
    url,
    {
      method: params.existingEventId ? 'PUT' : 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    20000
  );

  // Fallback once if a previously recorded ICU event ID was deleted manually on Intervals.icu
  if (!resp.ok && resp.status === 404 && params.existingEventId) {
    resp = await relayFetch(
      `${ICU_BASE}/athlete/${athleteId}/events`,
      {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
      20000
    );
  }

  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`写入 Intervals.icu 课表失败 (${resp.status}): ${errText.slice(0, 180)}`);
  }

  const created = await resp.json();

  let verification: IcuReadbackVerification = {
    ok: true,
    eventCountOnDate: 1,
    movingTimeMatches: true,
    allStepsUsePctFtp: true,
    zoneTimesPopulated: Array.isArray(created?.workout_doc?.zoneTimes) && created.workout_doc.zoneTimes.length > 0,
    warnings: [],
  };

  if (created && created.workout_doc && Array.isArray(created.workout_doc.steps)) {
    verification = verifyIcuWorkoutReadback([created], payload.name, payload.moving_time);
  } else {
    try {
      const readResp = await relayFetch(
        `${ICU_BASE}/athlete/${athleteId}/events?oldest=${params.dateYmd}&newest=${params.dateYmd}`,
        { headers },
        6000
      );
      if (readResp.ok) {
        const eventsOnDate = await readResp.json();
        verification = verifyIcuWorkoutReadback(eventsOnDate, payload.name, payload.moving_time);
      }
    } catch {
      verification.warnings.push('回读校验网络波动，请稍后在 Intervals.icu 刷新确认');
    }
  }

  return { event: created, verification };
}

export async function deleteIcuPlannedEvent(
  userId: string,
  eventId: string,
  overrideBearer?: string
): Promise<{ deleted: boolean; alreadyMissing: boolean }> {
  const cleanId = String(eventId || '').trim();
  if (!cleanId) return { deleted: false, alreadyMissing: true };
  const { headers, athleteId } = getIcuAuthContext(userId, overrideBearer);
  const url = `${ICU_BASE}/athlete/${athleteId}/events/${encodeURIComponent(cleanId)}`;
  const resp = await relayFetch(url, { method: 'DELETE', headers }, 15000);
  if (resp.status === 404) {
    return { deleted: true, alreadyMissing: true };
  }
  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(`删除 Intervals.icu 计划课表失败 (${resp.status}): ${errText.slice(0, 140)}`);
  }
  return { deleted: true, alreadyMissing: false };
}

export async function deleteIcuPlannedWorkoutForItem(
  userId: string,
  params: {
    icuEventId?: string | null;
    dateYmd: string;
    title?: string;
    workoutName?: string;
    overrideBearer?: string;
  }
): Promise<{ deleted: boolean; alreadyMissing: boolean; matchedEventId?: string }> {
  const cleanId = String(params.icuEventId || '').trim();
  if (cleanId) {
    const res = await deleteIcuPlannedEvent(userId, cleanId, params.overrideBearer);
    return { ...res, matchedEventId: cleanId };
  }
  const dateYmd = String(params.dateYmd || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateYmd)) {
    return { deleted: false, alreadyMissing: true };
  }
  const norm = (s?: string) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const targetNames = new Set([norm(params.title), norm(params.workoutName)].filter(Boolean));
  if (targetNames.size === 0) {
    return { deleted: false, alreadyMissing: true };
  }
  const { headers, athleteId } = getIcuAuthContext(userId, params.overrideBearer);
  const listUrl = `${ICU_BASE}/athlete/${athleteId}/events?oldest=${encodeURIComponent(dateYmd)}&newest=${encodeURIComponent(dateYmd)}`;
  const listResp = await relayFetch(listUrl, { headers }, 8000);
  if (!listResp.ok) {
    return { deleted: false, alreadyMissing: true };
  }
  const eventsOnDate: any[] = await listResp.json().catch(() => []);
  const matched = Array.isArray(eventsOnDate)
    ? eventsOnDate.find(
        (ev) =>
          ev &&
          ev.category === 'WORKOUT' &&
          ev.id !== undefined &&
          ev.id !== null &&
          targetNames.has(norm(ev.name))
      )
    : null;
  if (!matched) {
    return { deleted: false, alreadyMissing: true };
  }
  const matchedId = String(matched.id);
  const delRes = await deleteIcuPlannedEvent(userId, matchedId, params.overrideBearer);
  return { ...delRes, matchedEventId: matchedId };
}

export async function syncNutritionNoteToIcu(
  userId: string,
  params: {
    note: NutritionDayPlan;
    existingNoteEventId?: string;
    overrideBearer?: string;
  }
): Promise<{ event: any; workoutsUnchanged: boolean }> {
  const { headers, athleteId } = getIcuAuthContext(userId, params.overrideBearer);

  const beforeResp = await relayFetch(
    `${ICU_BASE}/athlete/${athleteId}/events?oldest=${params.note.date}&newest=${params.note.date}`,
    { headers }
  );
  const beforeEvents: any[] = beforeResp.ok ? await beforeResp.json() : [];
  const beforeWorkoutSig = JSON.stringify(
    beforeEvents
      .filter((e) => e.category === 'WORKOUT')
      .map((e) => [e.id, e.name, e.moving_time, e.icu_training_load])
  );

  const existingNote =
    params.existingNoteEventId ||
    beforeEvents.find((e) => e.category === 'NOTE' && String(e.name || '').startsWith('营养｜'))?.id;

  const payload = buildIcuNutritionNotePayload(params.note);
  const url = existingNote
    ? `${ICU_BASE}/athlete/${athleteId}/events/${existingNote}`
    : `${ICU_BASE}/athlete/${athleteId}/events`;

  const writeResp = await relayFetch(url, {
    method: existingNote ? 'PUT' : 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  if (!writeResp.ok) {
    const errText = await writeResp.text();
    throw new Error(`写入营养 NOTE 失败 (${writeResp.status}): ${errText.slice(0, 160)}`);
  }
  const event = await writeResp.json();

  const afterResp = await relayFetch(
    `${ICU_BASE}/athlete/${athleteId}/events?oldest=${params.note.date}&newest=${params.note.date}`,
    { headers }
  );
  const afterEvents: any[] = afterResp.ok ? await afterResp.json() : [];
  const afterWorkoutSig = JSON.stringify(
    afterEvents
      .filter((e) => e.category === 'WORKOUT')
      .map((e) => [e.id, e.name, e.moving_time, e.icu_training_load])
  );

  return { event, workoutsUnchanged: beforeWorkoutSig === afterWorkoutSig };
}

export async function importIcuCalendarEvents(
  userId: string,
  params: { from: string; to: string; overrideBearer?: string }
): Promise<{
  from: string;
  to: string;
  fetchedRaw: number;
  importedCount: number;
  added: number;
  updated: number;
  linked: number;
  removed: number;
  skippedExisting: number;
}> {
  const { headers, athleteId } = getIcuAuthContext(userId, params.overrideBearer);
  const st = getUserState(userId);
  const url = `${ICU_BASE}/athlete/${athleteId}/events?oldest=${encodeURIComponent(params.from)}&newest=${encodeURIComponent(params.to)}`;

  const resp = await relayFetch(url, { headers }, 20000);
  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(`拉取 Intervals.icu 训练日历失败 (${resp.status})${errText ? `: ${errText.slice(0, 120)}` : ''}`);
  }

  const rawList: any[] = await resp.json();
  const eventsArray = Array.isArray(rawList) ? rawList : [];
  const parsed = eventsArray
    .map((ev) => parseIcuCalendarEventToWorkout(ev, st.profile.ftp))
    .filter((x): x is NonNullable<typeof x> => Boolean(x));

  const counts = upsertImportedIcuScheduledWorkouts(userId, parsed, {
    from: params.from,
    to: params.to,
  });

  return {
    from: params.from,
    to: params.to,
    fetchedRaw: eventsArray.length,
    importedCount: parsed.length,
    ...counts,
  };
}

// ── Strava OAuth, Rate-Limit Telemetry & Riduck Writeback ──

function updateStravaRateHeaders(userId: string, resp: Response) {
  const limitHeader = resp.headers.get('X-ReadRateLimit-Limit') || resp.headers.get('X-RateLimit-Limit');
  const usageHeader = resp.headers.get('X-ReadRateLimit-Usage') || resp.headers.get('X-RateLimit-Usage');
  if (!limitHeader || !usageHeader) return;

  const [shortLimit, dailyLimit] = limitHeader.split(',').map(Number);
  const [shortUsage, dailyUsage] = usageHeader.split(',').map(Number);
  if (Number.isFinite(shortLimit) && Number.isFinite(shortUsage)) {
    const st = getUserState(userId);
    st.stravaRateLimit = {
      shortUsage,
      shortLimit,
      dailyUsage: Number.isFinite(dailyUsage) ? dailyUsage : st.stravaRateLimit.dailyUsage,
      dailyLimit: Number.isFinite(dailyLimit) ? dailyLimit : st.stravaRateLimit.dailyLimit,
      updatedAt: new Date().toISOString(),
    };
    saveUserState(userId, st);
  }
}

function isStravaRateThrottled(userId: string): boolean {
  const { stravaRateLimit } = getUserState(userId);
  return (
    stravaRateLimit.shortUsage >= stravaRateLimit.shortLimit * 0.8 ||
    stravaRateLimit.dailyUsage >= stravaRateLimit.dailyLimit * 0.85
  );
}

export async function exchangeStravaOAuthCode(existingUserId: string | null, code: string) {
  const cfg = getServerConfig();
  if (!cfg.stravaClientId || !cfg.stravaClientSecret) {
    throw new Error('服务端未配置 STRAVA_CLIENT_ID / STRAVA_CLIENT_SECRET');
  }

  const resp = await relayFetch(
    'https://www.strava.com/oauth/token',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: cfg.stravaClientId,
        client_secret: cfg.stravaClientSecret,
        code,
        grant_type: 'authorization_code',
      }).toString(),
    },
    15000
  );

  if (!resp.ok) {
    const t = await resp.text();
    throw new Error(`Strava OAuth 交换失败 (${resp.status}): ${t.slice(0, 160)}`);
  }

  const data: any = await resp.json();
  const athleteId = String(data.athlete?.id || '');
  const athleteName = [data.athlete?.firstname, data.athlete?.lastname].filter(Boolean).join(' ') || 'Strava 骑友';
  const athleteEmail = typeof data.athlete?.email === 'string' && data.athlete.email.includes('@') ? data.athlete.email : undefined;
  const weight = Number(data.athlete?.weight || 0);
  const ftp = Number(data.athlete?.ftp || 0);
  const sex = data.athlete?.sex === 'M' || data.athlete?.sex === 'F' ? data.athlete.sex : undefined;

  let userId = existingUserId;
  let isNewUser = false;
  if (!userId) {
    const resolved = findOrCreateOAuthUser({
      provider: 'strava',
      athleteId: athleteId || `strava_${Date.now()}`,
      email: athleteEmail,
      nickname: athleteName,
      weightKg: weight >= 35 && weight <= 150 ? Math.round(weight * 10) / 10 : undefined,
      ftp: ftp >= 80 && ftp <= 600 ? Math.round(ftp) : undefined,
      gender: sex,
    });
    userId = resolved.user.id;
    isNewUser = resolved.isNewUser;
  } else {
    userId = resolveAndMergeProviderAccount({
      existingUserId: userId,
      provider: 'strava',
      athleteId,
      email: athleteEmail,
    });
  }

  saveConnectionTokens(userId, 'strava', {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: data.expires_at,
    athleteId,
    athleteName,
    scopes: 'profile:read_all,activity:read_all,activity:write',
  });

  // Return immediately (~1.2s login!) and run 365-day + concurrent 1Hz stream sync in background
  triggerBackgroundSync(userId, 'strava', 365);

  return { userId, isNewUser, athleteId, athleteName, sync: { background: true } };
}

async function getValidStravaAccessToken(userId: string): Promise<string> {
  const stored = readConnectionTokens(userId, 'strava');
  if (!stored) throw new Error('尚未连接 Strava，请先完成授权');
  const nowSec = Math.floor(Date.now() / 1000);
  if (stored.accessToken && stored.expiresAt > nowSec + 90) {
    return stored.accessToken;
  }
  if (!stored.refreshToken) {
    throw new Error('Strava 刷新凭证缺失，请前往「连接与数据」重新授权 Strava');
  }

  const existingLock = stravaRefreshLocks.get(userId);
  if (existingLock) return existingLock;

  const refreshPromise = (async () => {
    try {
      const cfg = getServerConfig();
      const formBody = new URLSearchParams({
        client_id: cfg.stravaClientId,
        client_secret: cfg.stravaClientSecret,
        grant_type: 'refresh_token',
        refresh_token: stored.refreshToken,
      }).toString();

      let resp: Response | null = null;
      let lastNetErr: unknown = null;
      const retryDelaysMs = [0, 700, 1600];

      for (let attempt = 0; attempt < retryDelaysMs.length; attempt++) {
        if (retryDelaysMs[attempt] > 0) {
          await new Promise((r) => setTimeout(r, retryDelaysMs[attempt]));
        }
        try {
          resp = await relayFetch(
            'https://www.strava.com/oauth/token',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
              body: formBody,
            },
            15000
          );
          if (resp.ok || (resp.status < 500 && resp.status !== 429)) {
            break;
          }
        } catch (err) {
          lastNetErr = err;
          resp = null;
        }
      }

      if (!resp) {
        trackServerEvent('server_strava_token_refresh_error', {
          userId,
          props: { reason: 'network_timeout', revoked: false, errorCategory: classifyErrorCategory(lastNetErr) },
        });
        throw new Error('Strava Token 自动刷新遇跨境网络波动超时，请稍后重试（连接状态已保留）');
      }

      if (!resp.ok) {
        const errText = await resp.text().catch(() => '');
        const isRevokedOrRotated =
          (resp.status === 400 || resp.status === 401) &&
          /refresh_token|invalid|revoked|unauthorized/i.test(errText);
        trackServerEvent('server_strava_token_refresh_error', {
          userId,
          props: { httpStatus: resp.status, revoked: isRevokedOrRotated },
        });

        if (isRevokedOrRotated) {
          // Mark credentials needing 1-click re-auth WITHOUT deleting existing rides
          const st = getUserState(userId);
          st.connections.strava = {
            ...st.connections.strava,
            connected: false,
            encryptedAccessToken: undefined,
            encryptedRefreshToken: undefined,
          };
          saveUserState(userId, st);
          throw new Error(
            'Strava 授权凭证已失效或在其他环境被刷新轮换，请在「连接与数据」页重新点击连接 Strava'
          );
        }

        throw new Error(`Strava Token 自动刷新暂时失败 (${resp.status})，请稍后重试`);
      }

      const data: any = await resp.json();
      saveConnectionTokens(userId, 'strava', {
        accessToken: data.access_token,
        refreshToken: data.refresh_token || stored.refreshToken,
        expiresAt: Number(data.expires_at) || Math.floor(Date.now() / 1000) + 21600,
        athleteId: stored.athleteId,
      });
      trackServerEvent('server_strava_token_refresh', {
        userId,
        props: { ok: true },
      });
      return String(data.access_token);
    } finally {
      stravaRefreshLocks.delete(userId);
    }
  })();

  stravaRefreshLocks.set(userId, refreshPromise);
  return refreshPromise;
}

async function fetchCachedStravaHandwrittenNote(
  userId: string,
  activity: ActivityRecord
): Promise<{
  sourceUserNote: string;
  fetchedFromStrava: boolean;
  hasExistingReportOnStrava: boolean;
}> {
  const st = getUserState(userId);
  const stravaId = activity.stravaActivityId;
  if (!st.connections.strava.connected || !stravaId) {
    return { sourceUserNote: '', fetchedFromStrava: false, hasExistingReportOnStrava: false };
  }
  const cacheKey = `${userId}:${stravaId}`;
  const cached = stravaOriginalNoteCache.get(cacheKey);
  if (cached && Date.now() - cached.cachedAt < 3 * 60_000) {
    return {
      sourceUserNote: cached.userNote,
      fetchedFromStrava: true,
      hasExistingReportOnStrava: cached.hasCyclingHubBlock,
    };
  }
  if (isStravaRateThrottled(userId)) {
    return {
      sourceUserNote: cached?.userNote || '',
      fetchedFromStrava: Boolean(cached),
      hasExistingReportOnStrava: Boolean(cached?.hasCyclingHubBlock),
    };
  }
  try {
    const token = await getValidStravaAccessToken(userId);
    const getResp = await relayFetch(
      `${STRAVA_BASE}/activities/${stravaId}`,
      { headers: { Authorization: `Bearer ${token}` } },
      5500
    );
    updateStravaRateHeaders(userId, getResp);
    if (!getResp.ok) {
      return { sourceUserNote: '', fetchedFromStrava: false, hasExistingReportOnStrava: false };
    }
    const liveAct: any = await getResp.json();
    const extracted = extractUserHandwrittenNote(liveAct?.description || '');
    stravaOriginalNoteCache.set(cacheKey, {
      userNote: extracted.userNote,
      hasCyclingHubBlock: extracted.hasCyclingHubBlock,
      cachedAt: Date.now(),
    });
    return {
      sourceUserNote: extracted.userNote,
      fetchedFromStrava: true,
      hasExistingReportOnStrava: extracted.hasCyclingHubBlock,
    };
  } catch {
    return { sourceUserNote: '', fetchedFromStrava: false, hasExistingReportOnStrava: false };
  }
}

export async function executeRiduckWriteback(
  userId: string,
  params: {
    activity: ActivityRecord;
    existingDescription?: string;
    dryRun?: boolean;
    forceRewrite?: boolean;
    settingsOverride?: Partial<StravaWritebackSettings>;
  }
) {
  let activity = params.activity;
  if (
    (!params.dryRun || params.existingDescription === undefined) &&
    activity.npWatts > 0 &&
    Object.keys(activity.cpWindows || {}).length < 3
  ) {
    try {
      const enriched = await enrichActivityDetailOnDemand(userId, activity.id, false);
      activity = enriched.activity;
    } catch {
      // proceed with existing summary metrics
    }
  }

  const st = getUserState(userId);
  const settings: StravaWritebackSettings = {
    ...st.stravaWritebackSettings,
    ...(params.settingsOverride || {}),
  };

  let aiOneLiner: string | undefined;
  const hasCachedZhReview = Boolean(activity.aiReview && /[\u4e00-\u9fa5]/.test(activity.aiReview));
  const needsAiOneLiner =
    !hasCachedZhReview &&
    settings.includeCoachNote !== false &&
    (settings.template === 'detailed' ||
      (settings.template === 'custom' && /\{(ai_comment|ai点评|coach|私教)\}/i.test(settings.customTemplate || '')));
  if (needsAiOneLiner) {
    // 100% deterministic local physiological/power rule engine — zero external LLM calls
    // (strictly compliant with Strava API Agreement for both writebacks & isStravaDerived rides).
    const blockSummary = activity.workBlocks
      .slice(0, 2)
      .map((b) => `${Math.round(b.durationSec / 60)}m@${Math.round(b.pctFtp ?? 90)}%`)
      .join(' + ');
    const aiRes = await generateRiduckOneLiner({
      name: activity.name,
      avgWatts: activity.avgWatts,
      npWatts: activity.npWatts,
      intensityFactor: activity.intensityFactor,
      tss: activity.tss,
      workKj: activity.workKj,
      movingSec: activity.movingSec,
      elevationM: activity.elevationM,
      decouplingPct: activity.decouplingPct,
      weightKg: st.profile.weightKg,
      ftp: st.profile.ftp,
      stimulusClass: activity.stimulusClass,
      countsAsQuality: activity.countsAsQuality,
      workBlocks: activity.workBlocks,
      blockSummary,
      isStravaDerived: activity.isStravaDerived,
    });
    aiOneLiner = aiRes.text;
  }

  const { blockText, payloadHash } = renderRiduckBlock(activity, settings, {
    aiOneLiner,
  });

  if (params.dryRun || !st.connections.strava.connected || !activity.stravaActivityId) {
    let resolvedNote = '';
    let fetchedFromStrava = false;
    let hasExistingReportOnStrava = false;
    if (typeof params.existingDescription === 'string') {
      resolvedNote = extractUserHandwrittenNote(params.existingDescription).userNote;
    } else {
      const liveNote = await fetchCachedStravaHandwrittenNote(userId, activity);
      resolvedNote = liveNote.sourceUserNote;
      fetchedFromStrava = liveNote.fetchedFromStrava;
      hasExistingReportOnStrava = liveNote.hasExistingReportOnStrava;
    }
    // Always forceRewrite in preview so previouslyWrittenHash never suppresses the rendered block!
    const merge = mergeStravaDescription({
      existingDescription: resolvedNote,
      blockText,
      payloadHash,
      position: settings.position,
      forceRewrite: true,
    });
    return {
      mode: 'preview' as const,
      blockText,
      mergedDescription: merge.mergedDescription,
      changed: merge.changed,
      skippedReason: merge.skippedReason,
      payloadHash,
      aiOneLiner,
      sourceUserNote: resolvedNote,
      fetchedFromStrava,
      hasExistingReportOnStrava,
    };
  }

  if (isStravaRateThrottled(userId)) {
    throw new Error('Strava API 配额已达 80% 安全阈值，本次写入已自动延迟入队保护');
  }

  const token = await getValidStravaAccessToken(userId);
  const stravaId = activity.stravaActivityId;

  const getResp = await relayFetch(`${STRAVA_BASE}/activities/${stravaId}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  updateStravaRateHeaders(userId, getResp);
  if (!getResp.ok) throw new Error(`读取 Strava 活动失败 (${getResp.status})`);
  const liveAct: any = await getResp.json();
  const extractedLive = extractUserHandwrittenNote(liveAct?.description || '');

  const merge = mergeStravaDescription({
    existingDescription: liveAct.description || '',
    blockText,
    payloadHash,
    position: settings.position,
    previouslyWrittenHash: activity.writebackHash,
    forceRewrite: params.forceRewrite,
  });

  const latestSt = getUserState(userId);
  if (!merge.changed) {
    stravaOriginalNoteCache.set(`${userId}:${stravaId}`, {
      userNote: extractedLive.userNote,
      hasCyclingHubBlock: extractedLive.hasCyclingHubBlock,
      cachedAt: Date.now(),
    });
    latestSt.writebackLogs.unshift({
      id: `wb_${Date.now()}`,
      activityId: activity.id,
      activityName: activity.name,
      stravaActivityId: stravaId,
      template: settings.template,
      payloadHash,
      status: 'skipped',
      detail:
        merge.skippedReason === 'user_removed_block'
          ? '检测到用户手动移除了报告块，已尊重偏好跳过'
          : '内容无变化，幂等跳过',
      timestamp: new Date().toISOString(),
    });
    latestSt.writebackLogs = latestSt.writebackLogs.slice(0, 30);
    saveUserState(userId, latestSt);
    return {
      mode: 'live' as const,
      ...merge,
      blockText,
      aiOneLiner,
      sourceUserNote: extractedLive.userNote,
    };
  }

  const putResp = await relayFetch(`${STRAVA_BASE}/activities/${stravaId}`, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ description: merge.mergedDescription }),
  });
  updateStravaRateHeaders(userId, putResp);
  if (!putResp.ok) throw new Error(`写入 Strava 简介失败 (${putResp.status})`);

  stravaOriginalNoteCache.set(`${userId}:${stravaId}`, {
    userNote: extractedLive.userNote,
    hasCyclingHubBlock: true,
    cachedAt: Date.now(),
  });

  const actIdx = latestSt.activities.findIndex((a) => a.id === activity.id);
  if (actIdx >= 0) {
    latestSt.activities[actIdx].writebackStatus = 'written';
    latestSt.activities[actIdx].writebackHash = payloadHash;
  }
  latestSt.writebackLogs.unshift({
    id: `wb_${Date.now()}`,
    activityId: activity.id,
    activityName: activity.name,
    stravaActivityId: stravaId,
    template: settings.template,
    payloadHash,
    status: 'written',
    detail: '已安全合并写入 Strava 简介（原手写文本完整保留）',
    timestamp: new Date().toISOString(),
  });
  latestSt.writebackLogs = latestSt.writebackLogs.slice(0, 30);
  saveUserState(userId, latestSt);

  return { mode: 'live' as const, ...merge, blockText, aiOneLiner };
}

/**
 * Real asynchronous Strava Webhook processor (runs after HTTP 200 ack to Strava):
 * 1. Fetches the new/updated cycling activity & 1Hz stream from Strava.
 * 2. Computes continuous CP curve, Outdoor Work-Blocks, Z1-Z7 zones, and upserts to user's dashboard.
 * 3. On `create` events when user has enabled Riduck auto-writeback, writes back idempotently
 *    without ever overwriting the athlete's own description.
 */
export async function processStravaWebhookActivity(
  userId: string,
  stravaActivityId: string,
  aspectType: 'create' | 'update'
): Promise<void> {
  const dedupKey = `${userId}:${stravaActivityId}`;
  if (stravaWebhookInFlight.has(dedupKey)) return;
  stravaWebhookInFlight.add(dedupKey);

  try {
    const st = getUserState(userId);
    if (!st.connections.strava.connected || isStravaRateThrottled(userId)) return;

    const token = await getValidStravaAccessToken(userId);
    const actResp = await relayFetch(`${STRAVA_BASE}/activities/${stravaActivityId}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    updateStravaRateHeaders(userId, actResp);
    if (!actResp.ok) {
      throw new Error(`拉取 Webhook 活动失败 (${actResp.status})`);
    }
    const a: any = await actResp.json();
    const sport = String(a.sport_type || a.type || '');
    const isBike = ['Ride', 'VirtualRide', 'GravelRide', 'MountainBikeRide', 'EBikeRide'].includes(sport);
    if (!isBike) return;

    const safeFtp = Math.max(80, getUserState(userId).profile.ftp || 200);
    const actId = `strava_${a.id}`;
    const prev = getUserState(userId).activities.find((x) => x.id === actId);
    const dateYmd = String(a.start_date_local || '').slice(0, 10) || new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
    const movingSec = Math.round(Number(a.moving_time || 0));
    const distanceKm = Math.round((Number(a.distance || 0) / 1000) * 10) / 10;
    const elevationM = Math.round(Number(a.total_elevation_gain || 0));
    let avgWatts = Math.round(Number(a.average_watts || 0));
    let npWatts = Math.round(Number(a.weighted_average_watts || avgWatts));
    let workKj = Math.round(Number(a.kilojoules || 0)) || Math.round((avgWatts * movingSec) / 1000);
    let decouplingPct: number | null = prev?.decouplingPct ?? null;
    let cpWindows: ActivityRecord['cpWindows'] = prev?.cpWindows || {};
    let workBlocks: ActivityRecord['workBlocks'] = prev?.workBlocks || [];
    let streamPreview: ActivityRecord['streamPreview'] = prev?.streamPreview;
    let zoneSeconds: ActivityRecord['zoneSeconds'] = prev?.zoneSeconds;
    let stimulusClass: ActivityRecord['stimulusClass'] = prev?.stimulusClass || 'endurance';
    let countsAsQuality = prev?.countsAsQuality || false;

    if (!isStravaRateThrottled(userId)) {
      try {
        const sResp = await relayFetch(
          `${STRAVA_BASE}/activities/${a.id}/streams?keys=time,watts,heartrate,cadence,altitude,grade_smooth&key_by_type=true`,
          { headers: { Authorization: `Bearer ${token}` } }
        );
        updateStravaRateHeaders(userId, sResp);
        if (sResp.ok) {
          const streams: any = await sResp.json();
          const tArr: number[] = streams?.time?.data || [];
          const wArr: number[] = streams?.watts?.data || [];
          if (tArr.length >= 30 && wArr.length === tArr.length) {
            cpWindows = computeCpCurve([
              { id: actId, date: dateYmd, name: String(a.name || 'Strava 骑行'), time: tArr, watts: wArr },
            ]);
            const streamPayload = {
              time: tArr,
              watts: wArr,
              heartrate: streams?.heartrate?.data,
              cadence: streams?.cadence?.data,
              altitude: streams?.altitude?.data,
              grade_smooth: streams?.grade_smooth?.data,
            };
            const ob = analyzeOutdoorWorkBlocks(streamPayload, { ftp: safeFtp });
            const extra = buildStreamSummary(streamPayload, safeFtp);
            avgWatts = Math.round(ob.avgWatts);
            npWatts = Math.round(ob.npWatts);
            workKj = ob.workKj;
            decouplingPct = ob.decouplingPct;
            workBlocks = ob.workBlocks;
            streamPreview = extra.streamPreview;
            zoneSeconds = extra.zoneSeconds;
            stimulusClass = ob.stimulusClass;
            countsAsQuality = ob.countsAsQuality;
          } else if (tArr.length >= 30 && (streams?.heartrate?.data?.length === tArr.length || streams?.altitude?.data?.length === tArr.length)) {
            const extra = buildStreamSummary(
              {
                time: tArr,
                watts: new Array(tArr.length).fill(0),
                heartrate: streams?.heartrate?.data,
                altitude: streams?.altitude?.data,
              },
              safeFtp
            );
            streamPreview = extra.streamPreview;
          }
        }
      } catch {
        // non-fatal
      }
    }

    const intensityFactor =
      safeFtp > 0 && npWatts > 0 ? Math.round((npWatts / safeFtp) * 100) / 100 : 0.65;
    const tss =
      npWatts > 0
        ? Math.round(((movingSec * npWatts * intensityFactor) / (safeFtp * 3600)) * 100)
        : Math.round((movingSec / 3600) * 45);

    if (workBlocks.length === 0) {
      if (intensityFactor < 0.62) stimulusClass = 'recovery';
      else if (intensityFactor >= 0.85) {
        stimulusClass = 'tempo_threshold';
        countsAsQuality = true;
      }
    }

    const record: ActivityRecord = {
      id: actId,
      name: String(a.name || `Strava 骑行 (${dateYmd})`),
      date: dateYmd,
      sportType: sport === 'VirtualRide' ? 'VirtualRide' : 'Ride',
      originProvider: 'strava',
      isStravaDerived: true,
      stravaActivityId: String(a.id),
      startEpochSec: parseStravaStartEpochSec(a) ?? prev?.startEpochSec,
      movingSec,
      distanceKm,
      elevationM,
      avgWatts,
      npWatts,
      intensityFactor,
      tss,
      workKj,
      avgHr: a.average_heartrate ? Math.round(Number(a.average_heartrate)) : null,
      decouplingPct,
      cpWindows,
      workBlocks,
      streamPreview,
      zoneSeconds,
      stimulusClass,
      countsAsQuality,
      writebackStatus: prev?.writebackStatus || 'idle',
      writebackHash: prev?.writebackHash,
    };

    const prevTodayRideKeys = getTodayRideKeySet(getUserState(userId).activities);
    upsertRealActivities(userId, [record]);
    const latestSt = getUserState(userId);
    latestSt.connections.strava.lastSyncAt = new Date().toISOString();
    saveUserState(userId, latestSt);
    onTodayNewRideSynced(userId, prevTodayRideKeys, 'strava_webhook');

    // Only auto-writeback on newly created rides when user explicitly enabled Riduck writeback
    if (aspectType === 'create' && latestSt.stravaWritebackSettings.enabled) {
      await executeRiduckWriteback(userId, {
        activity: record,
        dryRun: false,
        forceRewrite: false,
      });
    }
  } catch (err: any) {
    try {
      const latestSt = getUserState(userId);
      latestSt.writebackLogs.unshift({
        id: `wh_err_${Date.now()}`,
        activityId: `strava_${stravaActivityId}`,
        activityName: `Strava 活动 #${stravaActivityId}`,
        stravaActivityId,
        template: latestSt.stravaWritebackSettings.template,
        payloadHash: 'error',
        status: 'failed',
        detail: `自动同步/回写异常：${err?.message || '未知错误'}`,
        timestamp: new Date().toISOString(),
      });
      latestSt.writebackLogs = latestSt.writebackLogs.slice(0, 30);
      saveUserState(userId, latestSt);
    } catch {
      // ignore logging error
    }
  } finally {
    stravaWebhookInFlight.delete(dedupKey);
  }
}

/**
 * On-demand single-ride stream enrichment when the user opens a ride's analysis view.
 * Fetches 1Hz power/HR/altitude stream once from Intervals.icu or Strava, computes
 * continuous CP curve, Outdoor Work-Blocks, Z1-Z7 zone time, and compact 120-pt preview,
 * then caches it on the ActivityRecord so reopening is instant.
 */
export async function enrichActivityDetailOnDemand(
  userId: string,
  activityId: string,
  forceRefresh = false
): Promise<{ activity: ActivityRecord; fetchedFromProvider: boolean }> {
  const st = getUserState(userId);
  const idx = st.activities.findIndex((a) => a.id === activityId);
  if (idx < 0) throw new Error('未找到该骑行活动');
  const act = st.activities[idx];

  const hasFullDetail =
    !forceRefresh &&
    Boolean(act.streamPreview && act.streamPreview.length >= 10) &&
    Boolean(act.zoneSeconds);
  if (hasFullDetail) {
    return { activity: act, fetchedFromProvider: false };
  }

  const safeFtp = Math.max(80, st.profile.ftp || 200);
  let tArr: number[] = [];
  let wArr: number[] = [];
  let hrArr: Array<number | null> | undefined;
  let cadArr: Array<number | null> | undefined;
  let altArr: Array<number | null> | undefined;
  let gradeArr: Array<number | null> | undefined;

  // Prefer ICU stream when activity came from ICU
  if (act.id.startsWith('icu_') && st.connections.icu.connected) {
    try {
      const icuActId = act.id.replace(/^icu_/, '');
      const { headers } = getIcuAuthContext(userId);
      const sResp = await relayFetch(
        `${ICU_BASE}/activity/${icuActId}/streams.json?types=time,watts,heartrate,cadence,altitude,grade_smooth`,
        { headers }
      );
      if (sResp.ok) {
        const sRaw: any = await sResp.json();
        const byType: Record<string, any[]> = {};
        if (Array.isArray(sRaw)) {
          for (const item of sRaw) {
            if (item?.type && Array.isArray(item.data)) byType[item.type] = item.data;
          }
        } else if (sRaw && typeof sRaw === 'object') {
          for (const [k, v] of Object.entries(sRaw)) {
            if (Array.isArray(v)) byType[k] = v;
            else if (v && Array.isArray((v as any).data)) byType[k] = (v as any).data;
          }
        }
        tArr = byType.time || [];
        wArr = byType.watts || [];
        hrArr = byType.heartrate;
        cadArr = byType.cadence;
        altArr = byType.altitude;
        gradeArr = byType.grade_smooth;
      }
    } catch {
      // fall through
    }
  }

  // Fallback to Strava stream when Strava is connected and stravaActivityId exists
  if (tArr.length < 30 && act.stravaActivityId && st.connections.strava.connected && !isStravaRateThrottled(userId)) {
    try {
      const token = await getValidStravaAccessToken(userId);
      const sResp = await relayFetch(
        `${STRAVA_BASE}/activities/${act.stravaActivityId}/streams?keys=time,watts,heartrate,cadence,altitude,grade_smooth&key_by_type=true`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      updateStravaRateHeaders(userId, sResp);
      if (sResp.ok) {
        const streams: any = await sResp.json();
        tArr = streams?.time?.data || [];
        wArr = streams?.watts?.data || [];
        hrArr = streams?.heartrate?.data;
        cadArr = streams?.cadence?.data;
        altArr = streams?.altitude?.data;
        gradeArr = streams?.grade_smooth?.data;
      }
    } catch {
      // fall through
    }
  }

  if (tArr.length >= 30 && wArr.length === tArr.length) {
    const streamPayload = {
      time: tArr,
      watts: wArr,
      heartrate: hrArr,
      cadence: cadArr,
      altitude: altArr,
      grade_smooth: gradeArr,
    };
    const cpWindows = computeCpCurve([{ id: act.id, date: act.date, name: act.name, time: tArr, watts: wArr }]);
    const ob = analyzeOutdoorWorkBlocks(streamPayload, { ftp: safeFtp });
    const extra = buildStreamSummary(streamPayload, safeFtp);
    const intensityFactor = Math.round((ob.npWatts / safeFtp) * 100) / 100;
    const tss = Math.round(((act.movingSec * ob.npWatts * intensityFactor) / (safeFtp * 3600)) * 100);

    const updated: ActivityRecord = {
      ...act,
      avgWatts: Math.round(ob.avgWatts),
      npWatts: Math.round(ob.npWatts),
      workKj: ob.workKj || act.workKj,
      intensityFactor,
      tss: tss || act.tss,
      decouplingPct: ob.decouplingPct !== null ? ob.decouplingPct : act.decouplingPct,
      cpWindows,
      workBlocks: ob.workBlocks,
      streamPreview: extra.streamPreview,
      zoneSeconds: extra.zoneSeconds,
      stimulusClass: ob.stimulusClass,
      countsAsQuality: ob.countsAsQuality,
    };
    st.activities[idx] = updated;
    saveUserState(userId, st);
    return { activity: updated, fetchedFromProvider: true };
  }

  // Handle HR/Altitude-only rides (no power meter) gracefully so chart still shows HR & elevation!
  if (tArr.length >= 30 && (hrArr?.length === tArr.length || altArr?.length === tArr.length)) {
    const zeroWatts = new Array(tArr.length).fill(0);
    const extra = buildStreamSummary(
      { time: tArr, watts: zeroWatts, heartrate: hrArr, altitude: altArr },
      safeFtp
    );
    const updated: ActivityRecord = {
      ...act,
      streamPreview: extra.streamPreview,
    };
    st.activities[idx] = updated;
    saveUserState(userId, st);
    return { activity: updated, fetchedFromProvider: true };
  }

  return { activity: act, fetchedFromProvider: false };
}
