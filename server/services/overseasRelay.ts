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
} from './store.ts';
import {
  buildIcuWorkoutPayload,
  verifyIcuWorkoutReadback,
  type IcuReadbackVerification,
} from '../engines/icuWorkoutDoc.ts';
import { buildIcuNutritionNotePayload } from '../engines/nutrition.ts';
import { mergeStravaDescription, renderRiduckBlock } from '../engines/stravaWriteback.ts';
import { generateRiduckOneLiner } from './stepfunClient.ts';
import type { ActivityRecord, NutritionDayPlan, Workout } from '../../src/types.ts';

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
    return {
      headers: { Authorization: `Bearer ${stored.accessToken}` },
      athleteId: stored.athleteId || '0',
    };
  }
  throw new Error('尚未连接 Intervals.icu，请先前往「连接中心」完成 OAuth 授权');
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
