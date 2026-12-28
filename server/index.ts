/**
 * CyclingHub × AI Coach Domestic BFF API Server.
 *
 * Run locally: npm run dev:server (listens on http://localhost:3001, proxied by Vite /api)
 * Production: deploy on domestic ICP-filed cloud host; set OVERSEAS_RELAY_URL for
 *             resilient Strava / Intervals.icu outbound proxy.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getServerConfig } from './config/env.ts';
import {
  disconnectProvider,
  getSafeClientState,
  loadDb,
  saveDb,
} from './services/store.ts';
import { parseFitActivityBuffer } from './services/fitParser.ts';
import {
  buildHexagonReport,
  extractRawHexMetrics,
  isPlausibleBenchmarkSample,
  type CohortFilter,
} from './engines/hexagonBenchmark.ts';
import { generateRacePlan } from './engines/racePlanEngine.ts';
import {
  generateHexagonCoachAdvice,
  generateRaceCoachBrief,
} from './services/stepfunClient.ts';
import {
  connectAndSyncFromLocalDevEnv,
  connectIcuWithApiKey,
  exchangeIcuOAuthCode,
  exchangeStravaOAuthCode,
  executeRiduckWriteback,
  syncNativeWorkoutToIcu,
  syncNutritionNoteToIcu,
  syncRealIcuActivities,
  syncRealStravaActivities,
} from './services/overseasRelay.ts';
import type { RacePlanInput, Workout } from '../src/types.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

let catalogCache: Workout[] | null = null;
function loadServerWorkoutCatalog(): Workout[] {
  if (catalogCache) return catalogCache;
  const idxPath = path.join(repoRoot, 'public', 'data', 'workouts-index.json');
  const fullPath = path.join(repoRoot, 'src', 'data', 'workouts.json');
  let list: Workout[] = [];
  if (fs.existsSync(idxPath)) {
    const raw = JSON.parse(fs.readFileSync(idxPath, 'utf-8'));
    list = raw.map((x: any) => ({ ...x, blocks: [], raw_zwo_file: '' }));
  } else if (fs.existsSync(fullPath)) {
    list = JSON.parse(fs.readFileSync(fullPath, 'utf-8'));
  }
  catalogCache = list;
  return catalogCache;
}

function hydrateWorkoutServerSide(workout: Workout): Workout {
  if (workout.blocks && workout.blocks.length > 0) return workout;
  if (workout.chunk) {
    const chunkPath = path.join(repoRoot, 'public', 'data', 'chunks', `${workout.chunk}.json`);
    if (fs.existsSync(chunkPath)) {
      const chunkMap = JSON.parse(fs.readFileSync(chunkPath, 'utf-8'));
      const entry = chunkMap[workout.id];
      if (entry?.blocks) {
        return { ...workout, description: entry.description || workout.description, blocks: entry.blocks };
      }
    }
  }
  return workout;
}

const REDEEM_CODES: Record<string, { tier: 'pro' | 'pro_race'; days: number; label: string }> = {
  CYCLINGPRO2026: { tier: 'pro', days: 365, label: 'Pro 创始年卡' },
  RACE2026: { tier: 'pro_race', days: 90, label: '单场赛事备赛包（90天）' },
  VIP7DAYS: { tier: 'pro', days: 7, label: 'Pro 7 天体验卡' },
};

const DOMESTIC_SKUS = {
  pro_race: { price: 9.9, days: 90, tier: 'pro_race' as const, label: '单场备赛计划包（最多12周）' },
  pro_month: { price: 9.9, days: 30, tier: 'pro' as const, label: 'Pro 月卡（30天）' },
  pro_quarter: { price: 25, days: 90, tier: 'pro' as const, label: 'Pro 季卡（90天）' },
  pro_year: { price: 68, days: 365, tier: 'pro' as const, label: 'Pro 年卡（365天）' },
};

function sendJson(res: http.ServerResponse, status: number, payload: unknown, origin: string) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  });
  res.end(JSON.stringify(payload));
}

async function readBodyBuffer(req: http.IncomingMessage, maxBytes = 25 * 1024 * 1024): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) throw new Error('请求体超过 25MB 上限');
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody<T = any>(req: http.IncomingMessage): Promise<T> {
  const buf = await readBodyBuffer(req);
  if (!buf.length) return {} as T;
  return JSON.parse(buf.toString('utf-8')) as T;
}

const cfg = getServerConfig();

const server = http.createServer(async (req, res) => {
  const reqOrigin = req.headers.origin || cfg.allowedOrigin;
  const allowOrigin =
    reqOrigin.startsWith('http://localhost:') || reqOrigin === cfg.allowedOrigin
      ? reqOrigin
      : cfg.allowedOrigin;

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': allowOrigin,
      'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    });
    res.end();
    return;
  }

  const parsedUrl = new URL(req.url || '/', `http://localhost:${cfg.port}`);
  const pathname = parsedUrl.pathname;

  try {
    // ── Health & Runtime Info (never exposes keys) ────────
    if (req.method === 'GET' && pathname === '/api/health') {
      return sendJson(
        res,
        200,
        {
          ok: true,
          deployRegion: cfg.deployRegion,
          llm: {
            provider: 'StepFun 阶跃星辰',
            model: cfg.stepfunModel,
            configured: Boolean(cfg.stepfunApiKey),
            source: cfg.stepfunSource,
          },
          oauth: {
            icuConfigured: Boolean(cfg.icuClientId && cfg.icuClientSecret),
            stravaConfigured: Boolean(cfg.stravaClientId && cfg.stravaClientSecret),
            overseasRelayEnabled: Boolean(cfg.overseasRelayUrl),
            localDevCredentialsAvailable: Boolean(
              cfg.localDevIcuApiKey || cfg.localDevStravaRefreshToken || cfg.localDevStravaAccessToken
            ),
          },
        },
        allowOrigin
      );
    }

    // ── State & Athlete Profile ───────────────────────────
    if (req.method === 'GET' && pathname === '/api/state') {
      return sendJson(res, 200, getSafeClientState(), allowOrigin);
    }

    if (req.method === 'PATCH' && pathname === '/api/profile') {
      const body = await readJsonBody(req);
      const db = loadDb();
      const allowed = ['nickname', 'gender', 'ageGroup', 'weightKg', 'province', 'ftp'] as const;
      for (const k of allowed) {
        if (body[k] !== undefined) (db.profile as any)[k] = body[k];
      }
      saveDb(db);
      return sendJson(res, 200, { profile: db.profile }, allowOrigin);
    }

    // ── Membership: Domestic Payment & Redeem Code ────────
    if (req.method === 'POST' && pathname === '/api/membership/redeem') {
      const { code } = await readJsonBody<{ code?: string }>(req);
      const normalized = String(code || '').trim().toUpperCase();
      const spec = REDEEM_CODES[normalized];
      if (!spec) {
        return sendJson(res, 400, { error: '无效兑换码（测试可用：CYCLINGPRO2026 / RACE2026 / VIP7DAYS）' }, allowOrigin);
      }
      const db = loadDb();
      const exp = new Date(Date.now() + spec.days * 86400000).toISOString();
      db.profile.membership = spec.tier;
      db.profile.proExpiresAt = exp;
      if (!db.usedRedeemCodes.includes(normalized)) db.usedRedeemCodes.push(normalized);
      db.orders.unshift({
        orderNo: `RDM${Date.now()}`,
        sku: spec.tier === 'pro_race' ? 'pro_race' : 'pro_year',
        channel: 'redeem',
        amountYuan: 0,
        status: 'paid',
        createdAt: new Date().toISOString(),
        paidAt: new Date().toISOString(),
      });
      saveDb(db);
      return sendJson(res, 200, { ok: true, label: spec.label, profile: db.profile }, allowOrigin);
    }

    if (req.method === 'POST' && pathname === '/api/membership/domestic-pay') {
      const { sku, channel, confirmMockPay } = await readJsonBody<{
        sku: keyof typeof DOMESTIC_SKUS;
        channel: 'alipay_f2f' | 'wechat_native';
        confirmMockPay?: boolean;
      }>(req);
      const spec = DOMESTIC_SKUS[sku];
      if (!spec) return sendJson(res, 400, { error: '无效会员套餐 SKU' }, allowOrigin);

      const db = loadDb();
      const orderNo = `CH${Date.now()}`;
      const order = {
        orderNo,
        sku,
        channel: channel || 'wechat_native',
        amountYuan: spec.price,
        status: confirmMockPay ? ('paid' as const) : ('pending' as const),
        createdAt: new Date().toISOString(),
        paidAt: confirmMockPay ? new Date().toISOString() : undefined,
      };
      db.orders.unshift(order);
      if (confirmMockPay) {
        db.profile.membership = spec.tier;
        db.profile.proExpiresAt = new Date(Date.now() + spec.days * 86400000).toISOString();
      }
      saveDb(db);
      return sendJson(
        res,
        200,
        {
          ok: true,
          order,
          profile: db.profile,
          message: confirmMockPay
            ? `已完成「${spec.label}」国内收款（开发态验证开通）`
            : '已生成待支付订单，接入正式微信/支付宝商户私钥后返回真实收款二维码',
        },
        allowOrigin
      );
    }

    if (req.method === 'POST' && pathname === '/api/membership/reset-free') {
      const db = loadDb();
      db.profile.membership = 'free';
      db.profile.proExpiresAt = null;
      saveDb(db);
      return sendJson(res, 200, { ok: true, profile: db.profile }, allowOrigin);
    }

    // ── .FIT File Upload & Continuous-Window Analysis ─────
    if (req.method === 'POST' && pathname === '/api/activities/upload-fit') {
      const filename = decodeURIComponent(String(req.headers['x-file-name'] || 'upload.fit'));
      const rawBuf = await readBodyBuffer(req);
      const db = loadDb();
      const activity = await parseFitActivityBuffer(rawBuf, {
        filename,
        ftp: db.profile.ftp,
      });

      db.activities.unshift(activity);

      // Contribute non-Strava sample to national empirical pool (strictly isStravaDerived=false)
      const nonStrava = db.activities.filter((a) => !a.isStravaDerived);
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
      }

      saveDb(db);
      return sendJson(res, 200, { ok: true, activity }, allowOrigin);
    }

    // ── 6-Dimension Hexagon Report & National Comparison ──
    if (req.method === 'POST' && pathname === '/api/hexagon/report') {
      const body = await readJsonBody<{ cohort?: Partial<CohortFilter>; withAiAdvice?: boolean }>(req);
      const db = loadDb();
      const isPro = db.profile.membership === 'pro' || db.profile.membership === 'pro_race';
      const cohort: CohortFilter = {
        gender: body.cohort?.gender || 'ALL',
        weightBand: body.cohort?.weightBand || 'ALL',
        ageGroup: body.cohort?.ageGroup || 'ALL',
        province: body.cohort?.province || '全国',
      };
      const report = buildHexagonReport({
        profile: db.profile,
        activities: db.activities,
        cohort,
        empiricalPool: db.empiricalPool,
        isPro,
      });

      let aiAdvice: string | undefined;
      let aiModel: string | undefined;
      if (body.withAiAdvice && isPro) {
        const ai = await generateHexagonCoachAdvice(report);
        aiAdvice = ai.text;
        aiModel = ai.model;
      }

      return sendJson(res, 200, { report, aiAdvice, aiModel }, allowOrigin);
    }

    // ── AI Periodized Race Plan Generator ─────────────────
    if (req.method === 'POST' && pathname === '/api/plan/generate') {
      const body = await readJsonBody<{ input: RacePlanInput; withAiBrief?: boolean }>(req);
      const db = loadDb();
      const catalog = loadServerWorkoutCatalog();

      const plan = generateRacePlan({
        input: {
          ...body.input,
          weightKg: body.input.weightKg || db.profile.weightKg,
          ftp: body.input.ftp || db.profile.ftp,
        },
        catalog,
        recentActivities: db.activities,
        gender: db.profile.gender,
      });

      // Hydrate first 2 weeks of workout blocks so WorkoutBarChart / ICU sync work seamlessly
      plan.days = plan.days.map((d, idx) =>
        d.workout && idx < 21 ? { ...d, workout: hydrateWorkoutServerSide(d.workout) } : d
      );

      if (body.withAiBrief !== false) {
        const brief = await generateRaceCoachBrief(plan);
        plan.aiCoachBrief = brief.text;
        plan.aiModelUsed = brief.model;
      }

      db.activePlan = plan;
      saveDb(db);
      return sendJson(res, 200, { plan }, allowOrigin);
    }

    if (req.method === 'POST' && pathname === '/api/plan/apply-replacement') {
      const db = loadDb();
      const alert = db.activePlan?.dynamicAdjustmentAlert;
      if (!db.activePlan || !alert) {
        return sendJson(res, 400, { error: '当前没有待处理的动态调课建议' }, allowOrigin);
      }
      const target = db.activePlan.days.find((d) => d.date === alert.targetReplaceDate);
      if (target) {
        target.dayType = 'easy';
        target.title = '动态调课｜轻松有氧恢复 60m';
        target.purpose = `原质量课已由 ${alert.activityDate} 外骑「${alert.activityName}」(${alert.clusterSummary}) 替代，今日仅做轻松排酸不叠加负荷。`;
        target.replacedByActivityId = alert.activityId;
        target.replacementReason = alert.suggestedAction;
        target.workout = {
          id: `dynamic_easy_${target.date}`,
          name: target.title,
          description: target.purpose,
          category: 'recovery',
          source: 'CyclingHub AI 动态调课',
          sportType: 'bike',
          tags: ['recovery', 'endurance'],
          author: 'CyclingHub AI',
          duration_seconds: 3600,
          normalized_power_pct: 0.58,
          blocks: [
            { type: 'Warmup', duration: 600, powerLow: 0.48, powerHigh: 0.58 },
            { type: 'SteadyState', duration: 2400, power: 0.6, cadence: 90 },
            { type: 'Cooldown', duration: 600, powerLow: 0.58, powerHigh: 0.45 },
          ],
          raw_zwo_file: '',
        };
      }
      db.activePlan.dynamicAdjustmentAlert = null;
      saveDb(db);
      return sendJson(res, 200, { ok: true, plan: db.activePlan }, allowOrigin);
    }

    // ── Intervals.icu OAuth & Native %FTP / NOTE Sync ─────
    if (req.method === 'POST' && (pathname === '/api/icu/oauth/token' || pathname === '/api/oauth-token')) {
      const { code } = await readJsonBody<{ code?: string }>(req);
      if (!code) return sendJson(res, 400, { error: '缺少 authorization code' }, allowOrigin);
      const info = await exchangeIcuOAuthCode(code);
      return sendJson(res, 200, { ok: true, ...info }, allowOrigin);
    }

    if (req.method === 'POST' && pathname === '/api/icu/connect-key') {
      const { apiKey, athleteId } = await readJsonBody<{ apiKey?: string; athleteId?: string }>(req);
      const info = await connectIcuWithApiKey(apiKey || '', athleteId);
      const sync = await syncRealIcuActivities(90);
      return sendJson(res, 200, { ok: true, ...info, sync }, allowOrigin);
    }

    if (req.method === 'POST' && pathname === '/api/sync/icu') {
      const { days } = await readJsonBody<{ days?: number }>(req);
      const sync = await syncRealIcuActivities(days || 90);
      return sendJson(res, 200, { ok: true, sync }, allowOrigin);
    }

    if (req.method === 'POST' && pathname === '/api/sync/strava') {
      const { days } = await readJsonBody<{ days?: number }>(req);
      const sync = await syncRealStravaActivities(days || 90);
      return sendJson(res, 200, { ok: true, sync }, allowOrigin);
    }

    if (req.method === 'POST' && pathname === '/api/sync/local-dev') {
      const results = await connectAndSyncFromLocalDevEnv();
      return sendJson(res, 200, { ok: true, results }, allowOrigin);
    }

    if (req.method === 'POST' && pathname === '/api/icu/disconnect') {
      disconnectProvider('icu');
      return sendJson(res, 200, { ok: true }, allowOrigin);
    }

    if (req.method === 'POST' && pathname === '/api/icu/sync-workout') {
      const { workout, date, existingEventId, confirmed } = await readJsonBody<{
        workout: Workout;
        date: string;
        existingEventId?: string;
        confirmed?: boolean;
      }>(req);
      if (!confirmed) {
        return sendJson(res, 400, { error: '写入日历属于外部变更，请先通过确认弹窗明确确认' }, allowOrigin);
      }
      const hydrated = hydrateWorkoutServerSide(workout);
      const overrideBearer = req.headers.authorization?.replace(/^Bearer\s+/i, '');
      const result = await syncNativeWorkoutToIcu({
        workout: hydrated,
        dateYmd: date,
        existingEventId,
        overrideBearer,
      });
      return sendJson(res, 200, { ok: true, ...result }, allowOrigin);
    }

    if (req.method === 'POST' && pathname === '/api/icu/sync-note') {
      const { note, existingNoteEventId, confirmed } = await readJsonBody<{
        note: any;
        existingNoteEventId?: string;
        confirmed?: boolean;
      }>(req);
      if (!confirmed) {
        return sendJson(res, 400, { error: '请先确认营养 NOTE 目标后再写入 Intervals.icu' }, allowOrigin);
      }
      const overrideBearer = req.headers.authorization?.replace(/^Bearer\s+/i, '');
      const result = await syncNutritionNoteToIcu({
        note,
        existingNoteEventId,
        overrideBearer,
      });
      return sendJson(res, 200, { ok: true, ...result }, allowOrigin);
    }

    // ── Strava OAuth, Webhook & Riduck Writeback ──────────
    if (req.method === 'POST' && pathname === '/api/strava/oauth/token') {
      const { code } = await readJsonBody<{ code?: string }>(req);
      if (!code) return sendJson(res, 400, { error: '缺少 Strava authorization code' }, allowOrigin);
      const info = await exchangeStravaOAuthCode(code);
      return sendJson(res, 200, { ok: true, ...info }, allowOrigin);
    }

    if (req.method === 'POST' && pathname === '/api/strava/disconnect') {
      disconnectProvider('strava');
      return sendJson(res, 200, { ok: true }, allowOrigin);
    }

    if (req.method === 'PUT' && pathname === '/api/strava/writeback/settings') {
      const body = await readJsonBody(req);
      const db = loadDb();
      db.stravaWritebackSettings = { ...db.stravaWritebackSettings, ...body };
      saveDb(db);
      return sendJson(res, 200, { ok: true, settings: db.stravaWritebackSettings }, allowOrigin);
    }

    if (req.method === 'POST' && (pathname === '/api/strava/writeback/preview' || pathname === '/api/strava/writeback/execute')) {
      const { activityId, existingDescription, forceRewrite } = await readJsonBody<{
        activityId: string;
        existingDescription?: string;
        forceRewrite?: boolean;
      }>(req);
      const db = loadDb();
      const act = db.activities.find((a) => a.id === activityId) || db.activities[0];
      if (!act) return sendJson(res, 404, { error: '未找到对应骑行记录' }, allowOrigin);
      const result = await executeRiduckWriteback({
        activity: act,
        existingDescription,
        dryRun: pathname.endsWith('/preview'),
        forceRewrite,
      });
      return sendJson(res, 200, { ok: true, ...result }, allowOrigin);
    }

    // Strava Webhook handshake (GET) & async event intake (POST)
    if (req.method === 'GET' && pathname === '/api/webhooks/strava') {
      const mode = parsedUrl.searchParams.get('hub.mode');
      const token = parsedUrl.searchParams.get('hub.verify_token');
      const challenge = parsedUrl.searchParams.get('hub.challenge');
      if (mode === 'subscribe' && token === cfg.stravaWebhookVerifyToken && challenge) {
        return sendJson(res, 200, { 'hub.challenge': challenge }, allowOrigin);
      }
      return sendJson(res, 403, { error: 'Invalid webhook verify token' }, allowOrigin);
    }

    if (req.method === 'POST' && pathname === '/api/webhooks/strava') {
      const event = await readJsonBody<any>(req);
      // Respond 200 immediately per Strava 2s SLA; enqueue async processing
      if (event?.object_type === 'activity' && (event?.aspect_type === 'create' || event?.aspect_type === 'update')) {
        const db = loadDb();
        db.writebackLogs.unshift({
          id: `wh_${Date.now()}`,
          activityId: String(event.object_id || 'unknown'),
          activityName: `Strava Webhook (${event.aspect_type})`,
          stravaActivityId: String(event.object_id || ''),
          template: db.stravaWritebackSettings.template,
          payloadHash: 'queued',
          status: 'preview',
          detail: '已接收 Strava Webhook 事件并进入幂等异步分析队列',
          timestamp: new Date().toISOString(),
        });
        saveDb(db);
      }
      return sendJson(res, 200, { received: true }, allowOrigin);
    }

    return sendJson(res, 404, { error: `未知接口: ${req.method} ${pathname}` }, allowOrigin);
  } catch (err: any) {
    return sendJson(res, 500, { error: err?.message || '服务端内部错误' }, allowOrigin);
  }
});

server.listen(cfg.port, () => {
  console.log(`[CyclingHub BFF] Running on http://localhost:${cfg.port}`);
  console.log(`[CyclingHub BFF] Region: ${cfg.deployRegion} | StepFun LLM: ${cfg.stepfunModel} (${cfg.stepfunSource})`);
});
