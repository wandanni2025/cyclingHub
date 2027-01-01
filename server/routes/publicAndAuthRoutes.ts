/**
 * Public & Authentication Routes (`/api/health`, `/api/analytics/*`, `/api/auth/*`, OAuth, Webhooks, `/api/state`, Unsubscribe).
 */
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getServerConfig } from '../config/env.ts';
import {
  buildClearSessionCookie,
  buildSessionCookie,
  hashPassword,
  maskAccount,
  normalizeAccount,
  normalizePhone,
  readSessionTokenFromReq,
  verifyPassword,
} from '../services/auth.ts';
import {
  classifyErrorCategory,
  ingestClientEvents,
  trackServerEvent,
  type RawClientAnalyticsEvent,
} from '../services/analytics.ts';
import {
  addScheduledWorkout,
  bindEmailAndPassword,
  checkRedeemRateLimit,
  computeStackedMembership,
  consumeRedeemCode,
  countConnectedStravaAthletes,
  createSessionForUser,
  createUserAccount,
  dedupeUserScheduledWorkouts,
  deleteMicronutrientEntries,
  deleteScheduledWorkout,
  deleteSessionByToken,
  deleteStrengthActivity,
  disconnectProvider,
  findUserByAccount,
  findUserById,
  findUserIdByStravaAthleteId,
  fulfillWechatPayOrder,
  getDefaultCoachMemory,
  getEmpiricalPool,
  getSafeAuthUser,
  getSafeClientState,
  getUserState,
  upsertScheduledWorkout,
  issueSmsOtp,
  loadMultiUserDb,
  MEMBERSHIP_SKUS,
  readConnectionTokens,
  reconcileUserScheduledWorkouts,
  recordRedeemFailure,
  resolveDomesticPayPolicy,
  resolveSessionUser,
  saveConnectionTokens,
  saveUserState,
  toggleMicronutrientEntry,
  updateScheduledWorkout,
  upsertMicronutrientEntries,
  upsertRealActivities,
  upsertStrengthActivities,
  verifySmsOtp,
  type RedeemSku,
  type StoredUserAccount,
} from '../services/store.ts';
import { FitSkipError, parseFitActivityBuffer } from '../services/fitParser.ts';
import {
  addDaysYmd,
  buildCalendarRangePayload,
  estimateWorkoutTssAndKj,
  getMondayOfWeekYmd,
} from '../engines/calendarEngine.ts';
import {
  buildDailyReviewPayload,
  buildMonthlyReviewPayload,
  buildWeeklyReviewPayload,
  getCstDateAndHour,
  getIsoWeekKey,
  resolveLatestPushableWeek,
  shiftIsoWeekKey,
} from '../engines/periodicReviewEngine.ts';
import {
  buildUnsubscribeHtmlPage,
  getEmailProviderStatus,
  isPlaceholderOrInvalidEmail,
  sendWeeklyReportEmail,
  signUnsubscribeToken,
  verifyUnsubscribeToken,
} from '../services/weeklyReportMailer.ts';
import {
  buildHexagonReport,
  type CohortFilter,
} from '../engines/hexagonBenchmark.ts';
import {
  applyPlanRevisionOps,
  applySingleDayQuickAction,
  evaluateDynamicAdjustmentAlert,
  findUndoableReplacementTarget,
  generateRacePlan,
  healWorkoutObject,
  recommendGpxSpecialtyWorkouts,
  restorePlanDayFromSnapshot,
  selectUnriddenIcuSyncedDaysForRemoval,
  snapshotPlanDay,
} from '../engines/racePlanEngine.ts';
import {
  detectStimulusEmphasis,
  STIMULUS_EMPHASIS_LABELS,
} from '../engines/goalWorkoutComposer.ts';
import {
  enrichGpxRecsWithCoachNotes,
  enrichPlanWithCoachNotes,
  enrichTodayCoachWithNotes,
} from '../../src/utils/coachWorkoutNotes.ts';
import { findMatchingScheduledWorkoutIndex } from '../../src/utils/scheduledWorkoutDedup.ts';
import {
  applyFatigueDowngradeToScheduled,
  buildRecoveryZ2Workout,
  detectFatigueScheduleConflict,
  undoFatigueDowngradeFromScheduled,
} from '../../src/utils/fatigueDowngrade.ts';
import { buildLast30DaysAudit } from '../engines/trainingAudit.ts';
import { estimateCurrentFtp } from '../engines/ftpEstimator.ts';
import { buildProgressCompareReport } from '../engines/progressCompare.ts';
import {
  buildPublicHealthPayload,
  composeCustomWorkoutsForPlan,
  CURRENT_AI_REVIEW_VERSION,
  fallbackParseEnglishMeal,
  generateDailyCoachChatReply,
  generateHexagonCoachAdvice,
  generateNutritionAiAdvice,
  generateRaceCoachBrief,
  generateRiduckOneLiner,
  generateSingleRideAiReview,
  generateTodayCoachDecision,
  chatForRacePlanIntake,
  parseMealWithAi,
  resolveSafeAudioFormat,
  reviseTrainingPlanWithAi,
  transcribeStepFunAudio,
} from '../services/stepfunClient.ts';
import {
  buildDeterministicCoachChatReply,
  buildDeterministicMealCoachReply,
  detectFalseMealLogClaim,
  detectMealLogIntent,
  getActiveDayCoachMessages,
  inferMealSlotFromText,
  MAX_COACH_CHAT_MESSAGES,
  resolveCoachChatQuota,
  resolveMealReferenceFromLogs,
  stripMealCommandWrapper,
} from '../engines/coachChat.ts';
import {
  extractUserHandwrittenNote,
  mergeStravaDescription,
  renderRiduckBlock,
} from '../engines/stravaWriteback.ts';
import {
  buildRaceCarbLoadPlan,
  calculateDailyNutrition,
  calculateGoalAwareDailyBudget,
  composeComboFoodName,
  detectSaveComboIntent,
  fallbackParseChineseMeal,
  matchCustomFoodsFromMealText,
  stripSaveComboCommand,
  suggestGapFillMeals,
} from '../engines/nutrition.ts';
import {
  connectAndSyncFromLocalDevEnv,
  connectIcuWithApiKey,
  deleteIcuPlannedEvent,
  enrichActivityDetailOnDemand,
  exchangeIcuOAuthCode,
  exchangeStravaOAuthCode,
  executeRiduckWriteback,
  getIcuFtpSyncStatus,
  getUserSyncStatus,
  importIcuCalendarEvents,
  loginWithIcuApiKey,
  loginWithLocalDevCredentials,
  processStravaWebhookActivity,
  refreshEmpiricalBenchmarkForUser,
  syncFtpToIcu,
  syncNativeWorkoutToIcu,
  syncNutritionNoteToIcu,
  syncRealIcuActivities,
  syncRealStravaActivities,
  triggerBackgroundSync,
} from '../services/overseasRelay.ts';
import {
  buildAthleteDossier,
} from '../coach/brain/athleteDossier.ts';
import {
  buildMicronutrientEntriesFromLlmLogs,
  buildStrengthRecordFromLlmLog,
} from '../coach/llmActions.ts';
import {
  buildFallbackCalendarOpsIfNeeded,
  buildHabitAndRecoverySafeCandidates,
  buildPersonalWeekHabitBlueprint,
  buildPureSteadyZ2Workout,
  buildStructuredWorkoutFromTitleSpec,
  evaluateDayIntensityEligibility,
  executeCoachCalendarOps,
  extractExplicitTodayPlannedMin,
  formatPlannedWorkoutDetailForCoach,
  getIsoWeekday,
  getMondayOfWeek,
  isHighIntensityWorkout,
  isPureAerobicWorkout,
  resolveHabitTargetDurationMin,
  shiftYmdUtc,
} from '../coach/calendarOps.ts';
import {
  commitGlobalMemoryOps,
  ensureCoachBrain,
  extractDeterministicMemoryOps,
} from '../coach/brain/memoryBus.ts';
import { buildWeeklyEffortPayoffSummary } from '../../src/utils/coachOnboardingPayoff.ts';
import { sanitizeFuelPantry } from '../../src/utils/multiGelPlanner.ts';
import {
  buildFuelPantryPluginMemoryOps,
  buildMicronutrientPluginMemoryOps,
  buildNutritionPluginMemoryOps,
  buildRideReviewPluginMemoryOps,
  buildStrengthSyncPluginMemoryOps,
  buildSubjectiveFeelPluginMemoryOps,
  detectAndParseMicronutrientLog,
  detectAndParseStrengthLog,
  MICRONUTRIENT_CATALOG,
} from '../coach/plugins/index.ts';
import type {
  ActivityRecord,
  CoachChatLoggedMicronutrients,
  CoachChatLoggedStrength,
  CoachChatSavedCustomFood,
  CoachMemoryOp,
  CoachOnboardingFocus,
  CustomFoodItem,
  CustomFoodLinkedMicro,
  DailyNutritionDashboard,
  FoodItemEstimate,
  GpxRouteProfile,
  HexagonDimensionKey,
  HexagonReport,
  MealLogEntry,
  MealSlot,
  MicronutrientKey,
  MicronutrientLogEntry,
  NutritionGoal,
  PlanDayQuickAction,
  RacePlanInput,
  ScheduledWorkoutSource,
  StravaWritebackSettings,
  StrengthActivityRecord,
  Workout,
} from '../../src/types.ts';


import {
  decryptWechatPayResource,
  resolveWechatPayVerifyKey,
  verifyWechatPaySignature,
} from '../services/wechatPay.ts';
import {
  checkIpRateLimit,
  isLikelyBotUserAgent,
  isProbeOrNonAppPath,
} from '../http/botProtection.ts';
import {
  buildMicroEntriesFromLinked,
  buildNutritionDashboardForUser,
  buildUserActivitySignature,
  buildWeeklyEmailPrefs,
  cfg,
  executeWritebackEn,
  getAuthUser,
  getClientIp,
  getClientStateWithSync,
  hasChineseChars,
  hydrateWorkoutServerSide,
  icuChatCalendarRefreshAt,
  legacyIcuBackfillAttempted,
  loadServerWorkoutCatalog,
  localizeHexagonDimNoteEn,
  localizeHexagonReportEn,
  progressReportCache,
  radarReportCache,
  readBodyBuffer,
  readJsonBody,
  resolveRequestLocale,
  resolveSafeCoachDate,
  sanitizeLinkedMicros,
  sendJson,
  setBoundedCache,
  upsertCustomFoodInState,
  VALID_MICRO_KEYS,
  voiceTranscribeRateMap,
  type ApiRequestContext,
  type AuthedApiRequestContext,
} from '../http/sharedContext.ts';


export async function handlePublicAndAuthRoutes(ctx: ApiRequestContext): Promise<boolean> {
  const { req, res, parsedUrl, pathname, allowOrigin } = ctx;
  void parsedUrl;
  await (async () => {
    // ── Public: Product Analytics Ingestion (supports sendBeacon) ─
    if (req.method === 'POST' && (pathname === '/api/analytics/event' || pathname === '/api/analytics/batch')) {
      const user = getAuthUser(req);
      // Drop unauthenticated crawler/headless/CLI noise silently so bots never pollute events.jsonl
      if (!user) {
        if (isLikelyBotUserAgent(req.headers['user-agent'])) {
          return sendJson(res, 202, { ok: true, accepted: 0 }, allowOrigin);
        }
        const analyticsLimit = checkIpRateLimit('analytics_anon', getClientIp(req), 60, 60_000);
        if (!analyticsLimit.allowed) {
          return sendJson(res, 202, { ok: true, accepted: 0 }, allowOrigin);
        }
      }
      let rawBuf: Buffer;
      try {
        rawBuf = await readBodyBuffer(req, 64 * 1024);
      } catch {
        return sendJson(res, 413, { ok: false, error: 'analytics payload too large' }, allowOrigin);
      }
      let accepted = 0;
      if (rawBuf.length > 0) {
        try {
          const parsed = JSON.parse(rawBuf.toString('utf-8')) as
            | RawClientAnalyticsEvent
            | { events?: RawClientAnalyticsEvent[] };
          const rawList: RawClientAnalyticsEvent[] = pathname.endsWith('/batch')
            ? Array.isArray((parsed as any)?.events)
              ? (parsed as any).events
              : []
            : Array.isArray(parsed)
              ? parsed
              : [parsed as RawClientAnalyticsEvent];
          const list = user
            ? rawList
            : rawList.filter((ev) => !isProbeOrNonAppPath(typeof ev?.path === 'string' ? ev.path : undefined));
          accepted = ingestClientEvents(list, {
            userId: user?.id || null,
            uaHeader: req.headers['user-agent'],
          });
        } catch {
          // Malformed analytics payload must never error noisily
          return sendJson(res, 202, { ok: true, accepted: 0 }, allowOrigin);
        }
      }
      return sendJson(res, 202, { ok: true, accepted }, allowOrigin);
    }

    // ── Public: Health & Runtime Info (never exposes keys) ─
    if (req.method === 'GET' && pathname === '/api/health') {
      const stravaConnectedCount = countConnectedStravaAthletes();
      const stravaAtCapacity = Boolean(
        cfg.stravaClientId &&
          cfg.stravaAthleteLimit > 0 &&
          stravaConnectedCount >= cfg.stravaAthleteLimit
      );
      const rawCountryHeader =
        req.headers['cf-ipcountry'] ||
        req.headers['x-vercel-ip-country'] ||
        req.headers['x-country-code'] ||
        req.headers['x-geo-country'];
      const clientCountry =
        typeof rawCountryHeader === 'string' && /^[A-Za-z]{2}$/.test(rawCountryHeader.trim())
          ? rawCountryHeader.trim().toUpperCase()
          : undefined;
      return sendJson(
        res,
        200,
        buildPublicHealthPayload({
          cfg,
          stravaAtCapacity,
          clientCountry,
          mockPayEnabled: resolveDomesticPayPolicy({
            nodeEnv: process.env.NODE_ENV,
            realPayConfigured: cfg.realDomesticPayConfigured,
          }).mockPayAllowed,
        }),
        allowOrigin
      );
    }

    // ── Authentication Endpoints ──────────────────────────
    if (req.method === 'GET' && pathname === '/api/auth/me') {
      const user = getAuthUser(req);
      return sendJson(
        res,
        200,
        {
          authenticated: Boolean(user),
          user: user ? getSafeAuthUser(user) : null,
        },
        allowOrigin
      );
    }

      const resolveOAuthProviderHint = (u: StoredUserAccount): 'icu' | 'strava' | 'both' => {
        const hasIcu = Boolean(u.state.connections.icu.connected || u.accountKind === 'icu');
        const hasStrava = Boolean(u.state.connections.strava.connected || u.accountKind === 'strava');
        if (hasIcu && hasStrava) return 'both';
        if (hasStrava) return 'strava';
        return 'icu';
      };

    if (req.method === 'POST' && pathname === '/api/auth/register') {
      const regLimit = checkIpRateLimit('auth_register', getClientIp(req), 15, 10 * 60_000);
      if (!regLimit.allowed) {
        return sendJson(
          res,
          429,
          { code: 'rate_limited', error: '操作过于频繁，请稍后再试', retryAfterSec: regLimit.retryAfterSec },
          allowOrigin,
          { 'Retry-After': String(regLimit.retryAfterSec) }
        );
      }
      const startedAt = Date.now();
      const body = await readJsonBody<{
        account?: string;
        password?: string;
        nickname?: string;
        gender?: 'M' | 'F';
        weightKg?: number;
        ftp?: number;
        locale?: 'zh' | 'en';
      }>(req);
      const locale = resolveRequestLocale(req, parsedUrl, body);
      const isEn = locale === 'en';
      const parsed = normalizeAccount(String(body.account || ''));
      if (!parsed) {
        trackServerEvent('server_auth_register_error', {
          path: pathname,
          durationMs: Date.now() - startedAt,
          props: { errorCategory: 'invalid_account' },
        });
        return sendJson(
          res,
          400,
          {
            code: 'INVALID_ACCOUNT',
            error: isEn
              ? 'Please enter a valid email address or mobile number'
              : '请输入有效的中国大陆手机号或邮箱地址',
          },
          allowOrigin
        );
      }
      const password = String(body.password || '');
      if (password.length < 6) {
        trackServerEvent('server_auth_register_error', {
          path: pathname,
          durationMs: Date.now() - startedAt,
          props: { errorCategory: 'weak_password' },
        });
        return sendJson(
          res,
          400,
          {
            code: 'WEAK_PASSWORD',
            error: isEn ? 'Password must be at least 6 characters' : '密码长度至少为 6 位',
          },
          allowOrigin
        );
      }

      const existing = findUserByAccount(parsed.normalized);
      if (existing) {
        if (!existing.passwordHash) {
          const oauthProvider = resolveOAuthProviderHint(existing);
          const providerLabel =
            oauthProvider === 'both'
              ? 'Intervals.icu / Strava'
              : oauthProvider === 'strava'
                ? 'Strava'
                : 'Intervals.icu';
          trackServerEvent('server_auth_register_error', {
            userId: existing.id,
            path: pathname,
            durationMs: Date.now() - startedAt,
            props: { errorCategory: 'oauth_only_account', oauthProvider },
          });
          return sendJson(
            res,
            409,
            {
              code: 'OAUTH_ONLY_ACCOUNT',
              oauthProvider,
              error: isEn
                ? `This account was created via ${providerLabel} OAuth (no password set).`
                : `该账号通过 ${providerLabel} 授权创建（未设置独立密码）`,
            },
            allowOrigin
          );
        }
        // If user accidentally used the Register tab with their valid existing password, sign them right in!
        if (verifyPassword(password, existing.passwordHash)) {
          const sessionToken = createSessionForUser(existing.id);
          trackServerEvent('server_auth_login_success', {
            userId: existing.id,
            path: pathname,
            durationMs: Date.now() - startedAt,
            props: { kind: parsed.kind, viaRegisterAutoLogin: true },
          });
          return sendJson(
            res,
            200,
            {
              ok: true,
              authenticated: true,
              user: getSafeAuthUser(existing),
              state: getSafeClientState(existing.id),
            },
            allowOrigin,
            { 'Set-Cookie': buildSessionCookie(sessionToken) }
          );
        }
        trackServerEvent('server_auth_register_error', {
          userId: existing.id,
          path: pathname,
          durationMs: Date.now() - startedAt,
          props: { errorCategory: 'already_exists' },
        });
        return sendJson(
          res,
          409,
          {
            code: 'ACCOUNT_ALREADY_EXISTS',
            error: isEn
              ? 'This email is already registered — please sign in with your password'
              : '该邮箱已注册，请直接输入原密码登录',
          },
          allowOrigin
        );
      }

      const user = createUserAccount({
        account: parsed.normalized,
        accountKind: parsed.kind,
        passwordHash: hashPassword(password),
        nickname: body.nickname,
        gender: body.gender,
        weightKg: body.weightKg ? Number(body.weightKg) : undefined,
        ftp: body.ftp ? Number(body.ftp) : undefined,
      });
      const sessionToken = createSessionForUser(user.id);
      trackServerEvent('server_auth_register_success', {
        userId: user.id,
        path: pathname,
        durationMs: Date.now() - startedAt,
        props: { kind: parsed.kind },
      });
      return sendJson(
        res,
        200,
        {
          ok: true,
          authenticated: true,
          user: getSafeAuthUser(user),
          state: getSafeClientState(user.id),
        },
        allowOrigin,
        { 'Set-Cookie': buildSessionCookie(sessionToken) }
      );
    }

    if (req.method === 'POST' && pathname === '/api/auth/login') {
      const loginLimit = checkIpRateLimit('auth_login', getClientIp(req), 15, 10 * 60_000);
      if (!loginLimit.allowed) {
        return sendJson(
          res,
          429,
          { code: 'rate_limited', error: '登录尝试过于频繁，请稍后再试', retryAfterSec: loginLimit.retryAfterSec },
          allowOrigin,
          { 'Retry-After': String(loginLimit.retryAfterSec) }
        );
      }
      const startedAt = Date.now();
      const body = await readJsonBody<{ account?: string; password?: string; locale?: 'zh' | 'en' }>(req);
      const locale = resolveRequestLocale(req, parsedUrl, body);
      const isEn = locale === 'en';
      const parsed = normalizeAccount(String(body.account || ''));
      if (!parsed) {
        trackServerEvent('server_auth_login_error', {
          path: pathname,
          durationMs: Date.now() - startedAt,
          props: { errorCategory: 'invalid_account' },
        });
        return sendJson(
          res,
          400,
          {
            code: 'INVALID_ACCOUNT',
            error: isEn ? 'Please enter a valid email address or mobile number' : '请输入有效的手机号或邮箱',
          },
          allowOrigin
        );
      }
      const user = findUserByAccount(parsed.normalized);
      if (!user) {
        trackServerEvent('server_auth_login_error', {
          path: pathname,
          durationMs: Date.now() - startedAt,
          props: { errorCategory: 'not_found' },
        });
        return sendJson(
          res,
          401,
          {
            code: 'ACCOUNT_NOT_FOUND',
            error: isEn ? 'No account found for this email.' : '该邮箱尚未注册账号',
          },
          allowOrigin
        );
      }
      if (!user.passwordHash) {
        const oauthProvider = resolveOAuthProviderHint(user);
        const providerLabel =
          oauthProvider === 'both'
            ? 'Intervals.icu / Strava'
            : oauthProvider === 'strava'
              ? 'Strava'
              : 'Intervals.icu';
        trackServerEvent('server_auth_login_error', {
          userId: user.id,
          path: pathname,
          durationMs: Date.now() - startedAt,
          props: { errorCategory: 'oauth_only_account', oauthProvider },
        });
        return sendJson(
          res,
          401,
          {
            code: 'OAUTH_ONLY_ACCOUNT',
            oauthProvider,
            error: isEn
              ? `This account was created via ${providerLabel} OAuth (no password set).`
              : `该账号通过 ${providerLabel} 授权创建（未设置独立密码）`,
          },
          allowOrigin
        );
      }
      if (!verifyPassword(String(body.password || ''), user.passwordHash)) {
        trackServerEvent('server_auth_login_error', {
          userId: user.id,
          path: pathname,
          durationMs: Date.now() - startedAt,
          props: { errorCategory: 'wrong_password' },
        });
        return sendJson(
          res,
          401,
          {
            code: 'WRONG_PASSWORD',
            error: isEn ? 'Incorrect email or password' : '邮箱或密码不正确',
          },
          allowOrigin
        );
      }
      const sessionToken = createSessionForUser(user.id);
      trackServerEvent('server_auth_login_success', {
        userId: user.id,
        path: pathname,
        durationMs: Date.now() - startedAt,
        props: { kind: parsed.kind },
      });
      return sendJson(
        res,
        200,
        {
          ok: true,
          authenticated: true,
          user: getSafeAuthUser(user),
          state: getSafeClientState(user.id),
        },
        allowOrigin,
        { 'Set-Cookie': buildSessionCookie(sessionToken) }
      );
    }

    if (req.method === 'POST' && pathname === '/api/auth/sms/send') {
      const smsLimit = checkIpRateLimit('auth_sms_send', getClientIp(req), 5, 10 * 60_000);
      if (!smsLimit.allowed) {
        return sendJson(
          res,
          429,
          { code: 'rate_limited', error: '验证码发送过于频繁，请稍后再试', retryAfterSec: smsLimit.retryAfterSec },
          allowOrigin,
          { 'Retry-After': String(smsLimit.retryAfterSec) }
        );
      }
      const body = await readJsonBody<{ phone?: string }>(req);
      const phone = normalizePhone(String(body.phone || ''));
      if (!phone) {
        return sendJson(res, 400, { error: '请输入有效的 11 位中国大陆手机号' }, allowOrigin);
      }
      const { code, ttlSec } = issueSmsOtp(phone);
      const isDevMode = process.env.NODE_ENV !== 'production' || !process.env.SMS_PROVIDER_KEY;
      return sendJson(
        res,
        200,
        {
          ok: true,
          ttlSec,
          devMode: isDevMode,
          ...(isDevMode ? { devCode: code } : {}),
          message: isDevMode
            ? `开发模式验证码已生成（5 分钟内有效）`
            : '短信验证码已发送，请注意查收',
        },
        allowOrigin
      );
    }

    if (req.method === 'POST' && pathname === '/api/auth/sms/login') {
      const smsLoginLimit = checkIpRateLimit('auth_sms_login', getClientIp(req), 10, 10 * 60_000);
      if (!smsLoginLimit.allowed) {
        return sendJson(
          res,
          429,
          { code: 'rate_limited', error: '验证码尝试过于频繁，请稍后再试', retryAfterSec: smsLoginLimit.retryAfterSec },
          allowOrigin,
          { 'Retry-After': String(smsLoginLimit.retryAfterSec) }
        );
      }
      const body = await readJsonBody<{ phone?: string; code?: string; nickname?: string }>(req);
      const phone = normalizePhone(String(body.phone || ''));
      if (!phone) {
        return sendJson(res, 400, { error: '请输入有效的 11 位手机号' }, allowOrigin);
      }
      const valid = verifySmsOtp(phone, String(body.code || ''));
      if (!valid) {
        return sendJson(res, 401, { error: '验证码错误或已过期，请重新获取' }, allowOrigin);
      }
      let user = findUserByAccount(phone);
      let isNewUser = false;
      if (!user) {
        user = createUserAccount({
          account: phone,
          accountKind: 'phone',
          nickname: body.nickname,
        });
        isNewUser = true;
      }
      const sessionToken = createSessionForUser(user.id);
      return sendJson(
        res,
        200,
        {
          ok: true,
          authenticated: true,
          isNewUser,
          user: getSafeAuthUser(user),
          state: getSafeClientState(user.id),
        },
        allowOrigin,
        { 'Set-Cookie': buildSessionCookie(sessionToken) }
      );
    }

    if (req.method === 'POST' && pathname === '/api/auth/logout') {
      const user = getAuthUser(req);
      const rawToken = readSessionTokenFromReq(req);
      deleteSessionByToken(rawToken);
      trackServerEvent('server_auth_logout', { userId: user?.id || null, path: pathname });
      return sendJson(
        res,
        200,
        { ok: true, authenticated: false },
        allowOrigin,
        { 'Set-Cookie': buildClearSessionCookie() }
      );
    }

    // ── 1-Click Cycling Platform Login (ICU OAuth / Strava OAuth / ICU API Key / Local Dev) ─
    if (req.method === 'POST' && (pathname === '/api/icu/oauth/token' || pathname === '/api/oauth-token')) {
      const startedAt = Date.now();
      const { code, redirect_uri } = await readJsonBody<{ code?: string; redirect_uri?: string }>(req);
      if (!code) return sendJson(res, 400, { error: '缺少 authorization code' }, allowOrigin);
      const currentUser = getAuthUser(req);
      let info;
      try {
        info = await exchangeIcuOAuthCode(currentUser?.id || null, code, redirect_uri);
      } catch (err) {
        trackServerEvent('server_oauth_icu_error', {
          userId: currentUser?.id || null,
          path: pathname,
          durationMs: Date.now() - startedAt,
          props: { errorCategory: classifyErrorCategory(err) },
        });
        throw err;
      }
      const targetUser = findUserById(info.userId)!;
      const extraHeaders: Record<string, string> = {};
      if (!currentUser) {
        extraHeaders['Set-Cookie'] = buildSessionCookie(createSessionForUser(targetUser.id));
      }
      trackServerEvent('server_oauth_icu_success', {
        userId: targetUser.id,
        path: pathname,
        durationMs: Date.now() - startedAt,
        props: {
          isNewUser: info.isNewUser,
          isBind: Boolean(currentUser),
          hasFtp: Boolean(info.ftp),
        },
      });
      return sendJson(
        res,
        200,
        {
          ok: true,
          authenticated: true,
          user: getSafeAuthUser(targetUser),
          state: getClientStateWithSync(targetUser.id),
          ...info,
        },
        allowOrigin,
        extraHeaders
      );
    }

    if (req.method === 'POST' && pathname === '/api/strava/oauth/token') {
      const startedAt = Date.now();
      const { code } = await readJsonBody<{ code?: string }>(req);
      if (!code) return sendJson(res, 400, { error: '缺少 Strava authorization code' }, allowOrigin);
      const currentUser = getAuthUser(req);
      let info;
      try {
        info = await exchangeStravaOAuthCode(currentUser?.id || null, code);
      } catch (err) {
        trackServerEvent('server_oauth_strava_error', {
          userId: currentUser?.id || null,
          path: pathname,
          durationMs: Date.now() - startedAt,
          props: { errorCategory: classifyErrorCategory(err) },
        });
        throw err;
      }
      const targetUser = findUserById(info.userId)!;
      const extraHeaders: Record<string, string> = {};
      if (!currentUser) {
        extraHeaders['Set-Cookie'] = buildSessionCookie(createSessionForUser(targetUser.id));
      }
      trackServerEvent('server_oauth_strava_success', {
        userId: targetUser.id,
        path: pathname,
        durationMs: Date.now() - startedAt,
        props: {
          isNewUser: info.isNewUser,
          isBind: Boolean(currentUser),
        },
      });
      return sendJson(
        res,
        200,
        {
          ok: true,
          authenticated: true,
          user: getSafeAuthUser(targetUser),
          state: getClientStateWithSync(targetUser.id),
          ...info,
        },
        allowOrigin,
        extraHeaders
      );
    }

    if (req.method === 'POST' && pathname === '/api/auth/icu-key') {
      const icuKeyLimit = checkIpRateLimit('auth_icu_key', getClientIp(req), 15, 10 * 60_000);
      if (!icuKeyLimit.allowed) {
        return sendJson(
          res,
          429,
          { code: 'rate_limited', error: '请求过于频繁，请稍后再试', retryAfterSec: icuKeyLimit.retryAfterSec },
          allowOrigin,
          { 'Retry-After': String(icuKeyLimit.retryAfterSec) }
        );
      }
      const startedAt = Date.now();
      const { apiKey, athleteId } = await readJsonBody<{ apiKey?: string; athleteId?: string }>(req);
      let info;
      try {
        info = await loginWithIcuApiKey(apiKey || '', athleteId);
      } catch (err) {
        trackServerEvent('server_auth_icu_key_error', {
          path: pathname,
          durationMs: Date.now() - startedAt,
          props: { errorCategory: classifyErrorCategory(err) },
        });
        throw err;
      }
      const sessionToken = createSessionForUser(info.user.id);
      trackServerEvent('server_auth_icu_key_success', {
        userId: info.user.id,
        path: pathname,
        durationMs: Date.now() - startedAt,
        props: { isNewUser: info.isNewUser },
      });
      return sendJson(
        res,
        200,
        {
          ok: true,
          authenticated: true,
          isNewUser: info.isNewUser,
          user: getSafeAuthUser(info.user),
          state: getClientStateWithSync(info.user.id),
          sync: info.sync,
        },
        allowOrigin,
        { 'Set-Cookie': buildSessionCookie(sessionToken) }
      );
    }

    if (req.method === 'POST' && pathname === '/api/auth/local-dev') {
      if (process.env.NODE_ENV === 'production') {
        return sendJson(res, 403, { error: 'Forbidden' }, allowOrigin);
      }
      const info = await loginWithLocalDevCredentials();
      const sessionToken = createSessionForUser(info.user.id);
      return sendJson(
        res,
        200,
        {
          ok: true,
          authenticated: true,
          isNewUser: info.isNewUser,
          user: getSafeAuthUser(info.user),
          state: getSafeClientState(info.user.id),
          results: info.results,
        },
        allowOrigin,
        { 'Set-Cookie': buildSessionCookie(sessionToken) }
      );
    }

    // ── Strava Webhook (Public endpoint; routes by owner_id) ─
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
      const whLimit = checkIpRateLimit('webhook_strava', getClientIp(req), 60, 60_000);
      if (!whLimit.allowed) {
        return sendJson(res, 429, { error: 'rate_limited' }, allowOrigin, {
          'Retry-After': String(whLimit.retryAfterSec),
        });
      }
      const event = await readJsonBody<any>(req);
      // Strava Deauthorization compliance: immediately disconnect & purge Strava data when athlete revokes access
      if (
        event?.object_type === 'athlete' &&
        event?.aspect_type === 'update' &&
        String(event?.updates?.authorized) === 'false'
      ) {
        const ownerUserId = event.owner_id ? findUserIdByStravaAthleteId(String(event.owner_id)) : null;
        if (ownerUserId) {
          disconnectProvider(ownerUserId, 'strava');
        }
        return sendJson(res, 200, { received: true, deauthorized: true }, allowOrigin);
      }
      if (event?.object_type === 'activity' && (event?.aspect_type === 'create' || event?.aspect_type === 'update')) {
        const ownerUserId = event.owner_id ? findUserIdByStravaAthleteId(String(event.owner_id)) : null;
        const objectId = String(event.object_id || '');
        if (ownerUserId && objectId) {
          // Respond to Strava within <2s, then pull activity + 1Hz stream + auto-writeback in background
          void processStravaWebhookActivity(ownerUserId, objectId, event.aspect_type);
        }
      }
      return sendJson(res, 200, { received: true }, allowOrigin);
    }

    // ── WeChat Pay APIv3 Async Payment Notification Webhook (Public; RSA-SHA256 verified) ─
    if (req.method === 'POST' && pathname === '/api/webhooks/wechat-pay') {
      const whLimit = checkIpRateLimit('webhook_wechat', getClientIp(req), 60, 60_000);
      if (!whLimit.allowed) {
        return sendJson(res, 429, { code: 'FAIL', message: 'rate_limited' }, allowOrigin, {
          'Retry-After': String(whLimit.retryAfterSec),
        });
      }
      if (!cfg.wechatPay.configured) {
        return sendJson(res, 503, { code: 'FAIL', message: 'WeChat Pay not configured' }, allowOrigin);
      }
      const rawBuf = await readBodyBuffer(req, 1024 * 1024);
      const rawBody = rawBuf.toString('utf8');
      const getHeader = (name: string): string => {
        const v = req.headers[name.toLowerCase()];
        return Array.isArray(v) ? String(v[0] || '').trim() : String(v || '').trim();
      };
      const timestamp = getHeader('wechatpay-timestamp');
      const nonce = getHeader('wechatpay-nonce');
      const signature = getHeader('wechatpay-signature');
      const serial = getHeader('wechatpay-serial');

      const verifyKeyPem = await resolveWechatPayVerifyKey(cfg.wechatPay, serial);
      if (!verifyKeyPem) {
        trackServerEvent('server_wechat_pay_webhook_reject', {
          path: pathname,
          props: { reason: 'unknown_serial', serial: serial.slice(0, 48) },
        });
        return sendJson(res, 401, { code: 'FAIL', message: '无法获取验签公钥或平台证书' }, allowOrigin);
      }

      const verified = verifyWechatPaySignature({
        timestamp,
        nonce,
        body: rawBody,
        signatureBase64: signature,
        verifyKeyPem,
      });
      if (!verified.ok) {
        trackServerEvent('server_wechat_pay_webhook_reject', {
          path: pathname,
          props: { reason: verified.reason || 'invalid_signature' },
        });
        return sendJson(res, 401, { code: 'FAIL', message: '微信支付回调验签失败' }, allowOrigin);
      }

      let envelope: any = null;
      try {
        envelope = JSON.parse(rawBody);
      } catch {
        return sendJson(res, 400, { code: 'FAIL', message: '无效 JSON 报文' }, allowOrigin);
      }

      if (envelope?.event_type !== 'TRANSACTION.SUCCESS' || !envelope?.resource?.ciphertext) {
        return sendJson(res, 200, { code: 'SUCCESS', message: '成功' }, allowOrigin);
      }

      let tx: any;
      try {
        tx = decryptWechatPayResource({
          ciphertext: String(envelope.resource.ciphertext),
          nonce: String(envelope.resource.nonce || ''),
          associatedData: String(envelope.resource.associated_data || ''),
          apiV3Key: cfg.wechatPay.apiV3Key,
        });
      } catch (err) {
        trackServerEvent('server_wechat_pay_webhook_reject', {
          path: pathname,
          props: { reason: 'decrypt_failed', errorCategory: classifyErrorCategory(err) },
        });
        return sendJson(res, 400, { code: 'FAIL', message: '回调密文解密失败' }, allowOrigin);
      }

      if (tx?.trade_state !== 'SUCCESS') {
        return sendJson(res, 200, { code: 'SUCCESS', message: '成功' }, allowOrigin);
      }
      if (tx?.appid !== cfg.wechatPay.appId || tx?.mchid !== cfg.wechatPay.mchId) {
        trackServerEvent('server_wechat_pay_webhook_reject', {
          path: pathname,
          props: { reason: 'merchant_mismatch' },
        });
        return sendJson(res, 400, { code: 'FAIL', message: '商户号或 AppID 不匹配' }, allowOrigin);
      }

      const outTradeNo = String(tx.out_trade_no || '').trim();
      const paidFen = typeof tx?.amount?.total === 'number' ? tx.amount.total : undefined;
      const fulfilled = fulfillWechatPayOrder({
        orderNo: outTradeNo,
        transactionId: tx.transaction_id ? String(tx.transaction_id) : undefined,
        payerOpenId: tx.payer?.openid ? String(tx.payer.openid) : undefined,
        paidFen,
        paidAtIso: tx.success_time ? String(tx.success_time) : undefined,
      });

      if (!fulfilled.ok) {
        if (fulfilled.reason === 'amount_mismatch') {
          trackServerEvent('server_wechat_pay_webhook_reject', {
            path: pathname,
            props: { reason: 'amount_mismatch', outTradeNo },
          });
          return sendJson(res, 400, { code: 'FAIL', message: '支付金额校验失败' }, allowOrigin);
        }
        trackServerEvent('server_wechat_pay_webhook_unknown_order', {
          path: pathname,
          props: { reason: fulfilled.reason, outTradeNo },
        });
        return sendJson(res, 200, { code: 'SUCCESS', message: '成功' }, allowOrigin);
      }

      if (!fulfilled.alreadyPaid) {
        trackServerEvent('server_pro_wechat_pay_success', {
          userId: fulfilled.userId,
          path: pathname,
          props: {
            via: 'webhook',
            sku: fulfilled.order.sku,
            amountYuan: fulfilled.order.amountYuan,
            days: fulfilled.order.days,
            extended: fulfilled.extended,
          },
        });
      }
      return sendJson(res, 200, { code: 'SUCCESS', message: '成功' }, allowOrigin);
    }

    // ── Session-Aware State Snapshot (Zero leaks for guests) ─
    if (req.method === 'GET' && pathname === '/api/state') {
      const user = getAuthUser(req);
      if (!user) {
        return sendJson(res, 200, { authenticated: false, user: null, state: null }, allowOrigin);
      }
      const st = getUserState(user.id);
      if (st.activePlan && !st.activePlan.appliedToCalendar) {
        const expectedEmph = detectStimulusEmphasis({
          input: st.activePlan.input,
          coachMemory: st.coachMemory,
        });
        if (
          expectedEmph === 'vo2max' &&
          !st.activePlan.days.some((d) => d.workout?.category === 'vo2max' || d.workout?.tags?.includes('vo2max'))
        ) {
          const catalog = loadServerWorkoutCatalog();
          const audit90d = buildLast30DaysAudit(st.activities, st.profile.ftp, st.profile.weightKg, Date.now(), {
            profile: st.profile,
            empiricalPool: getEmpiricalPool(),
          });
          let healedPlan = generateRacePlan({
            input: {
              ...st.activePlan.input,
              stimulusEmphasis: 'vo2max',
              startDate: st.activePlan.input.startDate || st.activePlan.days[0]?.date,
            },
            catalog,
            recentActivities: st.activities,
            gender: st.profile.gender,
            audit: audit90d,
            coachMemory: st.coachMemory,
          });
          healedPlan.days = healedPlan.days.map((d) =>
            d.workout ? { ...d, workout: hydrateWorkoutServerSide(d.workout) } : d
          );
          healedPlan = enrichPlanWithCoachNotes(healedPlan, {
            ftp: st.profile.ftp,
            audit: audit90d,
            coachMemory: st.coachMemory,
          });
          healedPlan.id = st.activePlan.id;
          healedPlan.createdAt = st.activePlan.createdAt;
          healedPlan.aiCoachBrief = st.activePlan.aiCoachBrief;
          st.activePlan = healedPlan;
          saveUserState(user.id, st);
        }
      }
      if (st.activePlan?.days?.length) {
        const todayYmdCn = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
        const freshAlert = evaluateDynamicAdjustmentAlert({
          days: st.activePlan.days,
          recentActivities: st.activities,
          referenceDate: todayYmdCn,
          allowBackToBack: Boolean(st.activePlan.input?.allowBackToBack),
          dismissedAlertKeys: st.activePlan.dismissedDynamicAlertKeys,
        });
        if (
          JSON.stringify(st.activePlan.dynamicAdjustmentAlert ?? null) !==
          JSON.stringify(freshAlert ?? null)
        ) {
          st.activePlan.dynamicAdjustmentAlert = freshAlert;
          saveUserState(user.id, st);
        }
      }
      const syncStatus = getUserSyncStatus(user.id);
      if (
        st.connections.icu.connected &&
        st.activities.length === 0 &&
        st.connections.icu.lastFetchedCount === undefined &&
        !syncStatus.providers.includes('icu') &&
        !legacyIcuBackfillAttempted.has(user.id)
      ) {
        legacyIcuBackfillAttempted.add(user.id);
        trackServerEvent('server_legacy_icu_backfill_trigger', {
          userId: user.id,
          path: pathname,
        });
        triggerBackgroundSync(user.id, 'icu', 365);
      } else if (
        st.connections.icu.connected &&
        !syncStatus.providers.includes('icu') &&
        !legacyIcuBackfillAttempted.has(user.id)
      ) {
        // Auto-backfill ICU users whose fit_upload Phase-2 1Hz streams were previously discarded
        const icuPowerActs = st.activities.filter(
          (a) => a.id.startsWith('icu_') && a.avgWatts > 20
        );
        const icuStreamedActs = icuPowerActs.filter((a) =>
          Object.values(a.cpWindows || {}).some((v) => v && v.watts > 0)
        );
        const needsPeakStreamBackfill =
          icuPowerActs.length >= 3 && icuStreamedActs.length < Math.min(12, icuPowerActs.length);
        if (needsPeakStreamBackfill) {
          legacyIcuBackfillAttempted.add(user.id);
          trackServerEvent('server_icu_stream_backfill_trigger', {
            userId: user.id,
            path: pathname,
            props: { powerCount: icuPowerActs.length, streamedCount: icuStreamedActs.length },
          });
          triggerBackgroundSync(user.id, 'icu', 365);
        }
      }
      return sendJson(
        res,
        200,
        {
          authenticated: true,
          user: getSafeAuthUser(user),
          state: getClientStateWithSync(user.id),
        },
        allowOrigin
      );
    }

    // ── Public One-Click Weekly Email Unsubscribe (HMAC-SHA256 verified, GET + RFC 8058 POST, no login required) ──
    if ((req.method === 'GET' || req.method === 'POST') && pathname === '/api/reports/weekly/unsubscribe') {
      const targetUid = String(parsedUrl.searchParams.get('uid') || '').trim();
      const sig = String(parsedUrl.searchParams.get('sig') || '').trim();
      const scope = parsedUrl.searchParams.get('scope') === 'daily' ? 'daily' : 'weekly';
      const appUrl = `${(process.env.PUBLIC_APP_URL || 'https://hub.cycline.top').replace(/\/+$/, '')}/calendar?tab=review`;
      if (!targetUid || !sig || !verifyUnsubscribeToken(targetUid, sig)) {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(
          buildUnsubscribeHtmlPage({
            ok: false,
            message: '链接签名校验未通过或已失效，请在 CyclingHub「日历 → 周期复盘」内手动关闭邮件推送。',
            appUrl,
          })
        );
        return;
      }
      const targetUser = findUserById(targetUid);
      if (!targetUser) {
        res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(
          buildUnsubscribeHtmlPage({
            ok: false,
            message: '未找到对应账号，可能已注销。',
            appUrl,
          })
        );
        return;
      }
      const st = getUserState(targetUid);
      if (scope === 'daily') {
        st.dailyReportEmailOptOut = true;
      } else {
        st.weeklyReportEmailOptOut = true;
      }
      saveUserState(targetUid, st);
      trackServerEvent('server_weekly_report_unsubscribe', {
        userId: targetUid,
        path: pathname,
        props: { scope },
      });
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(
        buildUnsubscribeHtmlPage({
          ok: true,
          headingOk: scope === 'daily' ? '已退订骑后训练日报邮件' : '已退订每周训练周报',
          message:
            scope === 'daily'
              ? '你将不再收到骑后训练日报邮件；随时可在「日历 → 周期复盘」重新开启。'
              : '你将不再收到每周训练周报邮件；随时可在「日历 → 周期复盘」重新开启。',
          appUrl,
        })
      );
      return;
    }


  })();
  return res.writableEnded;
}
