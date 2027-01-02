/**
 * CyclingHub × Coach Domestic BFF API Server Entrypoint (`server/index.ts`).
 *
 * Modular Architecture:
 * - `server/http/sharedContext.ts`: request helpers, bounded caches, shared builders & weekly digest scheduler.
 * - `server/routes/publicAndAuthRoutes.ts`: public health, analytics, session/OAuth auth, webhooks & `/api/state`.
 * - `server/routes/profileAndBillingRoutes.ts`: athlete profile, eFTP & Pro redeem/membership endpoints.
 * - `server/routes/nutritionRoutes.ts`: periodized nutrition, micronutrients, custom foods & gel pantry.
 * - `server/routes/activitiesAndCalendarRoutes.ts`: `.FIT` upload, ride detail/review, periodic reports, calendar & radar.
 * - `server/routes/coachRoutes.ts`: global coach brain/memory, onboarding takeover, voice ASR & fatigue downgrade.
 * - `server/routes/coachChatRoutes.ts`: daily coach conversation, 1-sentence auto-logging & undo actions.
 * - `server/routes/planAndSyncRoutes.ts`: 90d audit, GPX & block plan studio, Intervals.icu & Strava sync/writeback.
 */
import http from 'node:http';
import { classifyErrorCategory, trackServerEvent } from './services/analytics.ts';
import { loadMultiUserDb } from './services/store.ts';
import {
  buildNutritionDashboardForUser,
  cfg,
  getAuthUser,
  getClientIp,
  sendJson,
  startWeeklyReportEmailScheduler,
  type ApiRequestContext,
  type AuthedApiRequestContext,
} from './http/sharedContext.ts';
import { checkIpRateLimit } from './http/botProtection.ts';
import { handlePublicAndAuthRoutes } from './routes/publicAndAuthRoutes.ts';
import { handleProfileAndBillingRoutes } from './routes/profileAndBillingRoutes.ts';
import { handlePublicNutritionRoutes, handleNutritionRoutes } from './routes/nutritionRoutes.ts';
import { handleActivitiesAndCalendarRoutes } from './routes/activitiesAndCalendarRoutes.ts';
import { handleCoachRoutes } from './routes/coachRoutes.ts';
import { handleCoachChatRoutes } from './routes/coachChatRoutes.ts';
import { handlePlanAndSyncRoutes } from './routes/planAndSyncRoutes.ts';

const AUTHED_DOMAIN_ROUTERS: ReadonlyArray<
  (ctx: AuthedApiRequestContext) => Promise<boolean>
> = [
  handleProfileAndBillingRoutes,
  handleNutritionRoutes,
  handleActivitiesAndCalendarRoutes,
  handleCoachRoutes,
  handleCoachChatRoutes,
  handlePlanAndSyncRoutes,
];

const server = http.createServer(async (req, res) => {
  const reqOrigin = req.headers.origin || cfg.allowedOrigin;
  const allowOrigin =
    reqOrigin.startsWith('http://localhost:') ||
    reqOrigin.startsWith('http://127.0.0.1:') ||
    reqOrigin === cfg.allowedOrigin
      ? reqOrigin
      : cfg.allowedOrigin;

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': allowOrigin,
      'Access-Control-Allow-Credentials': 'true',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
      'Access-Control-Allow-Headers':
        'Content-Type, Authorization, X-File-Name, X-Timezone-Offset-East, X-Locale',
    });
    res.end();
    return;
  }

  const parsedUrl = new URL(req.url || '/', `http://localhost:${cfg.port}`);
  const pathname = parsedUrl.pathname;
  const baseCtx: ApiRequestContext = { req, res, parsedUrl, pathname, allowOrigin };

  try {
    // Global per-IP API rate ceiling (webhooks & health have dedicated handling below)
    if (
      pathname.startsWith('/api/') &&
      pathname !== '/api/health' &&
      !pathname.startsWith('/api/webhooks/')
    ) {
      const preAuth = getAuthUser(req);
      const clientIp = getClientIp(req);
      const globalLimit = preAuth
        ? checkIpRateLimit('api_authed', clientIp, 240, 60_000)
        : checkIpRateLimit('api_anon', clientIp, 90, 60_000);
      if (!globalLimit.allowed) {
        return sendJson(
          res,
          429,
          { error: '请求过于频繁，请稍后再试', code: 'rate_limited', retryAfterSec: globalLimit.retryAfterSec },
          allowOrigin,
          { 'Retry-After': String(globalLimit.retryAfterSec) }
        );
      }
    }

    if (await handlePublicAndAuthRoutes(baseCtx)) return;
    if (await handlePublicNutritionRoutes(baseCtx)) return;

    // Auth Guard: all personal & mutation routes below require an active session
    const authUser = getAuthUser(req);
    if (!authUser) {
      return sendJson(res, 401, { error: '请先登录后再继续操作', code: 'AUTH_REQUIRED' }, allowOrigin);
    }
    const uid = authUser.id;
    const authedCtx: AuthedApiRequestContext = {
      ...baseCtx,
      authUser,
      uid,
      buildNutritionDashboardForDate: (dateYmd, extraKj = 0, extraMin = 0, includePlanned = false) =>
        buildNutritionDashboardForUser(uid, dateYmd, extraKj, extraMin, includePlanned),
    };

    for (const handleDomain of AUTHED_DOMAIN_ROUTERS) {
      if (await handleDomain(authedCtx)) return;
    }

    return sendJson(res, 404, { error: `未知接口: ${req.method} ${pathname}` }, allowOrigin);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : undefined;
    trackServerEvent('server_api_error', {
      userId: getAuthUser(req)?.id || null,
      path: pathname,
      props: { method: req.method || 'GET', errorCategory: classifyErrorCategory(err) },
    });
    return sendJson(res, 500, { error: message || '服务端内部错误' }, allowOrigin);
  }
});

process.on('unhandledRejection', (reason) => {
  const errName = String((reason as { name?: string })?.name || 'Unknown');
  const rawMsg = String((reason as { message?: string })?.message || reason || '').slice(0, 200);
  const safeMsg = rawMsg
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[redacted_email]')
    .replace(/bearer\s+\S+/gi, 'Bearer [redacted]');
  console.error(`[CyclingHub BFF] Unhandled rejection (${errName}): ${safeMsg}`);
  trackServerEvent('server_unhandled_rejection', {
    props: {
      errorName: errName,
      errorCategory: classifyErrorCategory(reason),
    },
  });
});

server.listen(cfg.port, () => {
  loadMultiUserDb();
  startWeeklyReportEmailScheduler();
  console.log(`[CyclingHub BFF] Multi-user API running on http://localhost:${cfg.port}`);
  console.log(
    `[CyclingHub BFF] Region: ${cfg.deployRegion} | StepFun LLM: ${cfg.stepfunModel} (${cfg.stepfunSource}) | CoachChat: ${
      cfg.coachChatProvider === 'gemini' && cfg.geminiApiKey
        ? `gemini/${cfg.geminiCoachModel}(${cfg.geminiCoachThinkingLevel}) -> fallback stepfun`
        : `stepfun/${cfg.stepfunModel}`
    }`
  );
});
