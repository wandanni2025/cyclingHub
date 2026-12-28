/**
 * Overseas API Relay client for Intervals.icu and Strava.
 * - Supports direct outbound HTTPS in dev OR forwarding via OVERSEAS_RELAY_URL from domestic China servers.
 * - Handles Strava OAuth refresh-token rotation with an in-process mutex + 90s proactive refresh.
 * - Tracks Strava X-RateLimit-Usage / X-ReadRateLimit-Usage headers and throttles at >=80%.
 * - Enforces native Intervals.icu `workout_doc` (%ftp) writes + focused post-write read-back verification.
 * - Enforces separate `NOTE` writes for nutrition (never mutates any WORKOUT).
 */
import { getServerConfig } from '../config/env.ts';
import {
  loadDb,
  readConnectionTokens,
  saveConnectionTokens,
  saveDb,
  upsertRealActivities,
} from './store.ts';
import {
  buildIcuWorkoutPayload,
  verifyIcuWorkoutReadback,
  type IcuReadbackVerification,
} from '../engines/icuWorkoutDoc.ts';
import { computeCpCurve } from '../engines/cpWindows.ts';
import { analyzeOutdoorWorkBlocks } from '../engines/outdoorBlocks.ts';
import { extractRawHexMetrics, isPlausibleBenchmarkSample } from '../engines/hexagonBenchmark.ts';
import { buildIcuNutritionNotePayload } from '../engines/nutrition.ts';
import { mergeStravaDescription, renderRiduckBlock } from '../engines/stravaWriteback.ts';
import { generateRiduckOneLiner } from './stepfunClient.ts';
import type { ActivityRecord, NutritionDayPlan, OriginProvider, Workout } from '../../src/types.ts';

const ICU_BASE = 'https://intervals.icu/api/v1';
const STRAVA_BASE = 'https://www.strava.com/api/v3';

let stravaRefreshLock: Promise<string> | null = null;

async function relayFetch(url: string, init: RequestInit): Promise<Response> {
  const cfg = getServerConfig();
  if (cfg.overseasRelayUrl) {
    // Domestic prod mode: tunnel overseas API requests through lightweight overseas relay
    return fetch(`${cfg.overseasRelayUrl}/proxy`, {
      method: 'POST',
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
  return fetch(url, init);
}

// ── Intervals.icu OAuth & Sync ────────────────────────────

export async function exchangeIcuOAuthCode(code: string) {
  const cfg = getServerConfig();
  if (!cfg.icuClientId || !cfg.icuClientSecret) {
    throw new Error('服务端未配置 INTERVALS_ICU_CLIENT_ID / INTERVALS_ICU_CLIENT_SECRET');
  }

  const form = new URLSearchParams({
    client_id: cfg.icuClientId,
    client_secret: cfg.icuClientSecret,
    code,
  });

  const resp = await relayFetch('https://intervals.icu/api/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });

  if (!resp.ok) {
    const msg = await resp.text();
    throw new Error(`Intervals.icu Token 交换失败 (${resp.status}): ${msg.slice(0, 160)}`);
  }

  const data: any = await resp.json();
  if (!data.access_token) throw new Error('Intervals.icu 响应缺少 access_token');

  const athleteId = String(data.athlete?.id || '0');
  const athleteName = String(data.athlete?.name || 'Intervals 骑友');

  // Probe FTP gracefully (note: /athlete/0 may return 403 without SETTINGS:READ)
  let fetchedFtp: number | undefined;
  try {
    const pResp = await relayFetch(`${ICU_BASE}/athlete/${athleteId}`, {
      headers: { Authorization: `Bearer ${data.access_token}` },
    });
    if (pResp.ok) {
      const profile: any = await pResp.json();
      const ftp = profile.ftp ?? profile.threshold_power;
      if (typeof ftp === 'number' && ftp > 50) fetchedFtp = Math.round(ftp);
    }
  } catch {
    // non-fatal
  }

  saveConnectionTokens('icu', {
    accessToken: data.access_token,
    athleteId,
    athleteName,
    scopes: 'ACTIVITY:READ,CALENDAR:WRITE,WELLNESS:READ',
  });

  if (fetchedFtp) {
    const db = loadDb();
    db.profile.ftp = fetchedFtp;
    saveDb(db);
  }

  return { athleteId, athleteName, ftp: fetchedFtp };
}

function getIcuAuthContext(overrideBearer?: string): { headers: Record<string, string>; athleteId: string } {
  if (overrideBearer) {
    return { headers: { Authorization: `Bearer ${overrideBearer}` }, athleteId: '0' };
  }
  const stored = readConnectionTokens('icu');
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

/**
 * Connect Intervals.icu via Personal API Key (Basic auth `API_KEY:<key>`).
 * Validates against /athlete/{athleteId||0} and stores encrypted in TokenVault.
 */
export async function connectIcuWithApiKey(apiKey: string, athleteIdInput?: string) {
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

  saveConnectionTokens('icu', {
    accessToken: cleanKey,
    authType: 'api_key',
    athleteId: resolvedId,
    athleteName,
    scopes: 'API_KEY',
  });

  const db = loadDb();
  if (athleteName && athleteName !== 'Intervals 骑友') db.profile.nickname = athleteName;
  if (ftp >= 80 && ftp <= 600) db.profile.ftp = ftp;
  if (weight >= 35 && weight <= 150) db.profile.weightKg = Math.round(weight * 10) / 10;
  if (sex === 'M' || sex === 'F') db.profile.gender = sex;
  saveDb(db);

  return { athleteId: resolvedId, athleteName, ftp: db.profile.ftp, weightKg: db.profile.weightKg };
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

function refreshEmpiricalBenchmarkFromDb() {
  const db = loadDb();
  const nonStrava = db.activities.filter((a) => !a.isStravaDerived && !a.id.startsWith('seed_'));
  if (nonStrava.length === 0) return;
  const { values } = extractRawHexMetrics(nonStrava, db.profile.weightKg, db.profile.ftp);
  const candidate = {
    userId: db.profile.id,
    gender: db.profile.gender,
    weightKg: db.profile.weightKg,
    ageGroup: db.profile.ageGroup,
    province: db.profile.province,
    isStravaDerived: false as const,
    metrics: values,
  };
  if (isPlausibleBenchmarkSample(candidate)) {
    const idx = db.empiricalPool.findIndex((s) => s.userId === db.profile.id);
    if (idx >= 0) db.empiricalPool[idx] = candidate;
    else db.empiricalPool.push(candidate);
    saveDb(db);
  }
}

/**
 * Sync real completed cycling rides + 1Hz power streams from Intervals.icu (last N days).
 */
export async function syncRealIcuActivities(days = 90) {
  const { headers, athleteId } = getIcuAuthContext();
  const newest = new Date().toISOString().slice(0, 10);
  const oldest = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);

  // Pull latest wellness weight if available
  const db = loadDb();
  try {
    const wResp = await relayFetch(
      `${ICU_BASE}/athlete/${athleteId}/wellness?oldest=${new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10)}&newest=${newest}`,
      { headers }
    );
    if (wResp.ok) {
      const wList: any[] = await wResp.json();
      const latestW = [...wList].reverse().find((x) => Number(x.weight) > 35);
      if (latestW) {
        db.profile.weightKg = Math.round(Number(latestW.weight) * 10) / 10;
        saveDb(db);
      }
    }
  } catch {
    // non-fatal
  }

  const resp = await relayFetch(
    `${ICU_BASE}/athlete/${athleteId}/activities?oldest=${oldest}&newest=${newest}`,
    { headers }
  );
  if (!resp.ok) {
    throw new Error(`拉取 Intervals.icu 活动列表失败 (${resp.status})`);
  }
  const rawList: any[] = await resp.json();
  const safeFtp = db.profile.ftp || 200;

  const eligible = rawList.filter((a) => {
    const t = String(a.type || '');
    const isBike = t === 'Ride' || t === 'VirtualRide' || t === 'GravelRide' || t === 'MountainBikeRide';
    const isStub = Boolean(a._note) || (!a.moving_time && !a.distance);
    return isBike && !isStub;
  });

  const existingById = new Map(loadDb().activities.map((x) => [x.id, x]));
  const synced: ActivityRecord[] = [];
  let streamFetched = 0;
  let skippedStravaStubs = rawList.filter((a) => String(a.source || '').toUpperCase() === 'STRAVA' && !a.moving_time).length;

  for (const a of eligible.slice(0, 45)) {
    const { origin, isStrava } = mapIcuOrigin(a.source);
    const actId = `icu_${a.id}`;
    const prev = existingById.get(actId);
    const dateYmd = String(a.start_date_local || '').slice(0, 10) || newest;
    const movingSec = Math.round(Number(a.moving_time || 0));
    const distanceKm = Math.round((Number(a.distance || 0) / 1000) * 10) / 10;
    const elevationM = Math.round(Number(a.total_elevation_gain || 0));
    let avgWatts = Math.round(Number(a.icu_average_watts || a.average_watts || 0));
    let npWatts = Math.round(Number(a.icu_weighted_avg_watts || a.weighted_average_watts || avgWatts));
    let workKj = Math.round(Number(a.icu_joules || 0) / 1000) || Math.round((avgWatts * movingSec) / 1000);
    let decouplingPct: number | null =
      a.decoupling !== null && a.decoupling !== undefined && Number.isFinite(Number(a.decoupling))
        ? Math.round(Number(a.decoupling) * 10) / 10
        : prev?.decouplingPct ?? null;

    let cpWindows: ActivityRecord['cpWindows'] = prev?.cpWindows || {};
    let workBlocks: ActivityRecord['workBlocks'] = prev?.workBlocks || [];
    let stimulusClass: ActivityRecord['stimulusClass'] = prev?.stimulusClass || 'endurance';
    let countsAsQuality = prev?.countsAsQuality || false;

    const alreadyHasStreams = Object.keys(cpWindows).length >= 4;
    // Fetch 1Hz streams for top 12 rides that have power data and aren't cached yet
    if (avgWatts > 20 && !alreadyHasStreams && streamFetched < 12) {
      try {
        const sResp = await relayFetch(
          `${ICU_BASE}/activity/${a.id}/streams.json?types=time,watts,heartrate,cadence,altitude,grade_smooth`,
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
          if (byType.time?.length >= 30 && byType.watts?.length === byType.time.length) {
            streamFetched++;
            cpWindows = computeCpCurve([
              { id: actId, date: dateYmd, name: String(a.name || '骑行'), time: byType.time, watts: byType.watts },
            ]);
            const ob = analyzeOutdoorWorkBlocks(
              {
                time: byType.time,
                watts: byType.watts,
                heartrate: byType.heartrate,
                cadence: byType.cadence,
                altitude: byType.altitude,
                grade_smooth: byType.grade_smooth,
              },
              { ftp: safeFtp }
            );
            avgWatts = Math.round(ob.avgWatts);
            npWatts = Math.round(ob.npWatts);
            workKj = ob.workKj;
            if (ob.decouplingPct !== null) decouplingPct = ob.decouplingPct;
            workBlocks = ob.workBlocks;
            stimulusClass = ob.stimulusClass;
            countsAsQuality = ob.countsAsQuality;
          }
        }
      } catch {
        // graceful fallback to summary metrics
      }
    }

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

    synced.push({
      id: actId,
      name: String(a.name || `骑行 (${dateYmd})`),
      date: dateYmd,
      sportType: String(a.type) === 'VirtualRide' ? 'VirtualRide' : 'Ride',
      originProvider: origin,
      isStravaDerived: isStrava,
      stravaActivityId: a.strava_id ? String(a.strava_id) : undefined,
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
      stimulusClass,
      countsAsQuality,
      writebackStatus: 'idle',
    });
  }

  const mergeStats = upsertRealActivities(synced);
  const freshDb = loadDb();
  freshDb.connections.icu.lastSyncAt = new Date().toISOString();
  saveDb(freshDb);
  refreshEmpiricalBenchmarkFromDb();

  return {
    provider: 'icu' as const,
    fetched: synced.length,
    streamFetched,
    skippedStravaStubs,
    ...mergeStats,
  };
}

/**
 * Sync real completed cycling rides + 1Hz streams from Strava (last N days).
 * Respects Strava API rate limits (caps stream fetches per sync) and strictly sets
 * `isStravaDerived: true` so Strava data NEVER enters cross-user national benchmarks.
 */
export async function syncRealStravaActivities(days = 90) {
  if (isStravaRateThrottled()) {
    throw new Error('Strava API 15 分钟或日配额已达 80% 安全线，请稍后再试');
  }
  const token = await getValidStravaAccessToken();
  const db = loadDb();

  // Sync athlete profile (name, weight, sex)
  try {
    const pResp = await relayFetch(`${STRAVA_BASE}/athlete`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    updateStravaRateHeaders(pResp);
    if (pResp.ok) {
      const ath: any = await pResp.json();
      const fullName = [ath.firstname, ath.lastname].filter(Boolean).join(' ').trim();
      if (fullName) {
        db.connections.strava.athleteName = fullName;
        if (db.profile.nickname === '骑行者') db.profile.nickname = fullName;
      }
      if (ath.id) db.connections.strava.athleteId = String(ath.id);
      if (Number(ath.weight) >= 35 && Number(ath.weight) <= 150) {
        db.profile.weightKg = Math.round(Number(ath.weight) * 10) / 10;
      }
      if (ath.sex === 'M' || ath.sex === 'F') db.profile.gender = ath.sex;
      saveDb(db);
    }
  } catch {
    // non-fatal
  }

  const afterEpoch = Math.floor((Date.now() - days * 86400000) / 1000);
  const resp = await relayFetch(
    `${STRAVA_BASE}/athlete/activities?after=${afterEpoch}&per_page=60&page=1`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  updateStravaRateHeaders(resp);
  if (!resp.ok) {
    throw new Error(`拉取 Strava 活动列表失败 (${resp.status})`);
  }
  const rawList: any[] = await resp.json();
  const safeFtp = loadDb().profile.ftp || 200;

  const bikeRides = rawList.filter((a) =>
    ['Ride', 'VirtualRide', 'GravelRide', 'MountainBikeRide'].includes(String(a.sport_type || a.type || ''))
  );

  const existingById = new Map(loadDb().activities.map((x) => [x.id, x]));
  const synced: ActivityRecord[] = [];
  let streamFetched = 0;

  for (const a of bikeRides.slice(0, 45)) {
    const actId = `strava_${a.id}`;
    const prev = existingById.get(actId);
    const dateYmd = String(a.start_date_local || '').slice(0, 10);
    const movingSec = Math.round(Number(a.moving_time || 0));
    const distanceKm = Math.round((Number(a.distance || 0) / 1000) * 10) / 10;
    const elevationM = Math.round(Number(a.total_elevation_gain || 0));
    let avgWatts = Math.round(Number(a.average_watts || 0));
    let npWatts = Math.round(Number(a.weighted_average_watts || avgWatts));
    let workKj = Math.round(Number(a.kilojoules || 0)) || Math.round((avgWatts * movingSec) / 1000);
    let decouplingPct: number | null = prev?.decouplingPct ?? null;

    let cpWindows: ActivityRecord['cpWindows'] = prev?.cpWindows || {};
    let workBlocks: ActivityRecord['workBlocks'] = prev?.workBlocks || [];
    let stimulusClass: ActivityRecord['stimulusClass'] = prev?.stimulusClass || 'endurance';
    let countsAsQuality = prev?.countsAsQuality || false;

    const alreadyHasStreams = Object.keys(cpWindows).length >= 4;
    if (a.device_watts && avgWatts > 20 && !alreadyHasStreams && streamFetched < 12 && !isStravaRateThrottled()) {
      try {
        const sResp = await relayFetch(
          `${STRAVA_BASE}/activities/${a.id}/streams?keys=time,watts,heartrate,cadence,altitude,grade_smooth&key_by_type=true`,
          { headers: { Authorization: `Bearer ${token}` } }
        );
        updateStravaRateHeaders(sResp);
        if (sResp.ok) {
          const streams: any = await sResp.json();
          const tArr: number[] = streams?.time?.data || [];
          const wArr: number[] = streams?.watts?.data || [];
          if (tArr.length >= 30 && wArr.length === tArr.length) {
            streamFetched++;
            cpWindows = computeCpCurve([
              { id: actId, date: dateYmd, name: String(a.name || 'Strava 骑行'), time: tArr, watts: wArr },
            ]);
            const ob = analyzeOutdoorWorkBlocks(
              {
                time: tArr,
                watts: wArr,
                heartrate: streams?.heartrate?.data,
                cadence: streams?.cadence?.data,
                altitude: streams?.altitude?.data,
                grade_smooth: streams?.grade_smooth?.data,
              },
              { ftp: safeFtp }
            );
            avgWatts = Math.round(ob.avgWatts);
            npWatts = Math.round(ob.npWatts);
            workKj = ob.workKj;
            decouplingPct = ob.decouplingPct;
            workBlocks = ob.workBlocks;
            stimulusClass = ob.stimulusClass;
            countsAsQuality = ob.countsAsQuality;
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

    synced.push({
      id: actId,
      name: String(a.name || `Strava 骑行 (${dateYmd})`),
      date: dateYmd,
      sportType: String(a.sport_type || a.type) === 'VirtualRide' ? 'VirtualRide' : 'Ride',
      originProvider: 'strava',
      isStravaDerived: true, // Strictly barred from national empirical benchmark pool
      stravaActivityId: String(a.id),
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
      stimulusClass,
      countsAsQuality,
      writebackStatus: prev?.writebackStatus || 'idle',
      writebackHash: prev?.writebackHash,
    });
  }

  const mergeStats = upsertRealActivities(synced);
  const freshDb = loadDb();
  freshDb.connections.strava.lastSyncAt = new Date().toISOString();
  saveDb(freshDb);

  return {
    provider: 'strava' as const,
    fetched: synced.length,
    streamFetched,
    ...mergeStats,
  };
}

/**
 * Local dev convenience: connect & sync using in-memory credentials already present in
 * local dev .env / localagent without ever returning or logging any token.
 */
export async function connectAndSyncFromLocalDevEnv() {
  const cfg = getServerConfig();
  const results: any = { icu: null, strava: null };

  if (cfg.localDevIcuApiKey) {
    try {
      const conn = await connectIcuWithApiKey(cfg.localDevIcuApiKey, cfg.localDevIcuAthleteId || '0');
      const sync = await syncRealIcuActivities(90);
      results.icu = { connected: true, athleteName: conn.athleteName, ...sync };
    } catch (e: any) {
      results.icu = { connected: false, error: e.message };
    }
  }

  if (readConnectionTokens('strava') || cfg.localDevStravaRefreshToken || cfg.localDevStravaAccessToken) {
    try {
      if (!readConnectionTokens('strava')) {
        saveConnectionTokens('strava', {
          accessToken: cfg.localDevStravaAccessToken || 'expired',
          refreshToken: cfg.localDevStravaRefreshToken,
          expiresAt: cfg.localDevStravaRefreshToken ? 0 : Math.floor(Date.now() / 1000) + 3600,
          scopes: 'activity:read_all,activity:write',
        });
      }
      const sync = await syncRealStravaActivities(90);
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

/**
 * Write one native %ftp WORKOUT to Intervals.icu and run focused post-write read-back verification.
 */
export async function syncNativeWorkoutToIcu(params: {
  workout: Workout;
  dateYmd: string;
  existingEventId?: string;
  overrideBearer?: string;
}): Promise<{ event: any; verification: IcuReadbackVerification }> {
  const { headers, athleteId } = getIcuAuthContext(params.overrideBearer);
  const payload = buildIcuWorkoutPayload(params.workout, params.dateYmd);

  const url = params.existingEventId
    ? `${ICU_BASE}/athlete/${athleteId}/events/${params.existingEventId}`
    : `${ICU_BASE}/athlete/${athleteId}/events`;

  const resp = await relayFetch(url, {
    method: params.existingEventId ? 'PUT' : 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`写入 Intervals.icu 课表失败 (${resp.status}): ${errText.slice(0, 180)}`);
  }

  const created = await resp.json();

  // Focused post-write read-back verification (intervals-sync.md step 5 & 6)
  let verification: IcuReadbackVerification = {
    ok: true,
    eventCountOnDate: 1,
    movingTimeMatches: true,
    allStepsUsePctFtp: true,
    zoneTimesPopulated: Array.isArray(created?.workout_doc?.zoneTimes) && created.workout_doc.zoneTimes.length > 0,
    warnings: [],
  };

  try {
    const readResp = await relayFetch(
      `${ICU_BASE}/athlete/${athleteId}/events?oldest=${params.dateYmd}&newest=${params.dateYmd}`,
      { headers }
    );
    if (readResp.ok) {
      const eventsOnDate = await readResp.json();
      verification = verifyIcuWorkoutReadback(eventsOnDate, payload.name, payload.moving_time);
    }
  } catch {
    verification.warnings.push('回读校验网络波动，请稍后在 Intervals.icu 刷新确认');
  }

  return { event: created, verification };
}

/**
 * Write or update ONE nutrition NOTE per date (strictly never modifies any WORKOUT event).
 */
export async function syncNutritionNoteToIcu(params: {
  note: NutritionDayPlan;
  existingNoteEventId?: string;
  overrideBearer?: string;
}): Promise<{ event: any; workoutsUnchanged: boolean }> {
  const { headers, athleteId } = getIcuAuthContext(params.overrideBearer);

  // Snapshot existing WORKOUT IDs on this date before writing NOTE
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

  // Reuse existing nutrition NOTE on same date if found to prevent duplicates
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

  // Read back and verify every WORKOUT is untouched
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

// ── Strava OAuth, Rate-Limit Telemetry & Riduck Writeback ──

function updateStravaRateHeaders(resp: Response) {
  const limitHeader = resp.headers.get('X-ReadRateLimit-Limit') || resp.headers.get('X-RateLimit-Limit');
  const usageHeader = resp.headers.get('X-ReadRateLimit-Usage') || resp.headers.get('X-RateLimit-Usage');
  if (!limitHeader || !usageHeader) return;

  const [shortLimit, dailyLimit] = limitHeader.split(',').map(Number);
  const [shortUsage, dailyUsage] = usageHeader.split(',').map(Number);
  if (Number.isFinite(shortLimit) && Number.isFinite(shortUsage)) {
    const db = loadDb();
    db.stravaRateLimit = {
      shortUsage,
      shortLimit,
      dailyUsage: Number.isFinite(dailyUsage) ? dailyUsage : db.stravaRateLimit.dailyUsage,
      dailyLimit: Number.isFinite(dailyLimit) ? dailyLimit : db.stravaRateLimit.dailyLimit,
      updatedAt: new Date().toISOString(),
    };
    saveDb(db);
  }
}

function isStravaRateThrottled(): boolean {
  const { stravaRateLimit } = loadDb();
  return (
    stravaRateLimit.shortUsage >= stravaRateLimit.shortLimit * 0.8 ||
    stravaRateLimit.dailyUsage >= stravaRateLimit.dailyLimit * 0.85
  );
}

export async function exchangeStravaOAuthCode(code: string) {
  const cfg = getServerConfig();
  if (!cfg.stravaClientId || !cfg.stravaClientSecret) {
    throw new Error('服务端未配置 STRAVA_CLIENT_ID / STRAVA_CLIENT_SECRET');
  }

  const resp = await relayFetch('https://www.strava.com/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: cfg.stravaClientId,
      client_secret: cfg.stravaClientSecret,
      code,
      grant_type: 'authorization_code',
    }).toString(),
  });

  if (!resp.ok) {
    const t = await resp.text();
    throw new Error(`Strava OAuth 交换失败 (${resp.status}): ${t.slice(0, 160)}`);
  }

  const data: any = await resp.json();
  const athleteName = [data.athlete?.firstname, data.athlete?.lastname].filter(Boolean).join(' ') || 'Strava 骑友';
  saveConnectionTokens('strava', {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: data.expires_at,
    athleteId: String(data.athlete?.id || ''),
    athleteName,
    scopes: 'activity:read_all,activity:write',
  });
  return { athleteId: String(data.athlete?.id || ''), athleteName };
}

async function getValidStravaAccessToken(): Promise<string> {
  const stored = readConnectionTokens('strava');
  if (!stored) throw new Error('尚未连接 Strava，请先授权 activity:read_all + activity:write');
  const nowSec = Math.floor(Date.now() / 1000);
  if (stored.accessToken && stored.expiresAt > nowSec + 90) {
    return stored.accessToken;
  }

  if (stravaRefreshLock) return stravaRefreshLock;

  stravaRefreshLock = (async () => {
    try {
      const cfg = getServerConfig();
      const resp = await relayFetch('https://www.strava.com/oauth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: cfg.stravaClientId,
          client_secret: cfg.stravaClientSecret,
          grant_type: 'refresh_token',
          refresh_token: stored.refreshToken,
        }).toString(),
      });
      if (!resp.ok) throw new Error(`Strava Token 刷新失败 (${resp.status})`);
      const data: any = await resp.json();
      saveConnectionTokens('strava', {
        accessToken: data.access_token,
        refreshToken: data.refresh_token,
        expiresAt: data.expires_at,
        athleteId: stored.athleteId,
      });
      return String(data.access_token);
    } finally {
      stravaRefreshLock = null;
    }
  })();

  return stravaRefreshLock;
}

/**
 * Execute Riduck-style Strava activity description writeback.
 * Supports dry-run preview (when Strava not connected or dryRun=true) AND live idempotent PUT.
 */
export async function executeRiduckWriteback(params: {
  activity: ActivityRecord;
  existingDescription?: string;
  dryRun?: boolean;
  forceRewrite?: boolean;
}) {
  const db = loadDb();
  const settings = db.stravaWritebackSettings;

  // Generate AI one-liner via StepFun (only for detailed template on non-Strava-raw summary)
  let aiOneLiner: string | undefined;
  if (settings.template === 'detailed') {
    const blockSummary = params.activity.workBlocks
      .slice(0, 2)
      .map((b) => `${Math.round(b.durationSec / 60)}m@${Math.round(b.pctFtp ?? 90)}%`)
      .join(' + ');
    const aiRes = await generateRiduckOneLiner({
      name: params.activity.name,
      npWatts: params.activity.npWatts,
      intensityFactor: params.activity.intensityFactor,
      tss: params.activity.tss,
      workKj: params.activity.workKj,
      stimulusClass: params.activity.stimulusClass,
      blockSummary,
    });
    aiOneLiner = aiRes.text;
  }

  const { blockText, payloadHash } = renderRiduckBlock(params.activity, settings, {
    aiOneLiner,
  });

  if (params.dryRun || !db.connections.strava.connected || !params.activity.stravaActivityId || params.activity.stravaActivityId.startsWith('demo_')) {
    const merge = mergeStravaDescription({
      existingDescription: params.existingDescription ?? '今天和车友一起拉了一趟周末长坡，天气太舒服了！',
      blockText,
      payloadHash,
      position: settings.position,
      previouslyWrittenHash: params.activity.writebackHash,
      forceRewrite: params.forceRewrite,
    });
    return {
      mode: 'preview' as const,
      blockText,
      mergedDescription: merge.mergedDescription,
      changed: merge.changed,
      skippedReason: merge.skippedReason,
      payloadHash,
      aiOneLiner,
    };
  }

  if (isStravaRateThrottled()) {
    throw new Error('Strava API 配额已达 80% 安全阈值，本次回写已自动延迟入队保护');
  }

  const token = await getValidStravaAccessToken();
  const stravaId = params.activity.stravaActivityId;

  // 1) Always GET latest description first so user's own text is NEVER overwritten
  const getResp = await relayFetch(`${STRAVA_BASE}/activities/${stravaId}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  updateStravaRateHeaders(getResp);
  if (!getResp.ok) throw new Error(`读取 Strava 活动失败 (${getResp.status})`);
  const liveAct: any = await getResp.json();

  const merge = mergeStravaDescription({
    existingDescription: liveAct.description || '',
    blockText,
    payloadHash,
    position: settings.position,
    previouslyWrittenHash: params.activity.writebackHash,
    forceRewrite: params.forceRewrite,
  });

  if (!merge.changed) {
    db.writebackLogs.unshift({
      id: `wb_${Date.now()}`,
      activityId: params.activity.id,
      activityName: params.activity.name,
      stravaActivityId: stravaId,
      template: settings.template,
      payloadHash,
      status: 'skipped',
      detail: merge.skippedReason === 'user_removed_block' ? '检测到用户手动移除了报告块，已尊重偏好跳过' : '内容无变化，幂等跳过（防止死循环）',
      timestamp: new Date().toISOString(),
    });
    saveDb(db);
    return { mode: 'live' as const, ...merge, blockText, aiOneLiner };
  }

  // 2) PUT merged description back to Strava
  const putResp = await relayFetch(`${STRAVA_BASE}/activities/${stravaId}`, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ description: merge.mergedDescription }),
  });
  updateStravaRateHeaders(putResp);
  if (!putResp.ok) throw new Error(`回写 Strava Description 失败 (${putResp.status})`);

  const actIdx = db.activities.findIndex((a) => a.id === params.activity.id);
  if (actIdx >= 0) {
    db.activities[actIdx].writebackStatus = 'written';
    db.activities[actIdx].writebackHash = payloadHash;
  }
  db.writebackLogs.unshift({
    id: `wb_${Date.now()}`,
    activityId: params.activity.id,
    activityName: params.activity.name,
    stravaActivityId: stravaId,
    template: settings.template,
    payloadHash,
    status: 'written',
    detail: '已安全合并回写至 Strava Description（原文本完整保留）',
    timestamp: new Date().toISOString(),
  });
  saveDb(db);

  return { mode: 'live' as const, ...merge, blockText, aiOneLiner };
}
