/**
 * Activities (.FIT Upload, Check-In, Detail, Review), Periodic Reports, Calendar & Hexagon Radar Routes.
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
import { recordCoachImplicitFeedback } from '../services/coachFeedbackFlywheel.ts';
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
  buildYearlyReviewPayload,
  getCstDateAndHour,
  getIsoWeekKey,
  pruneDismissedDailySigs,
  resolveDailyReportBanner,
  resolveDailyReviewDefaultDate,
  resolveLatestPushableWeek,
  shiftIsoWeekKey,
} from '../engines/periodicReviewEngine.ts';
import {
  ensureDailyRideReviewsCached,
  ensureSingleRideReviewForUser,
  getTodayRideIdSet,
  onTodayNewRideSynced,
} from '../services/dailyReportService.ts';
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
  composeCustomWorkoutsForPlan,
  CURRENT_AI_REVIEW_VERSION,
  DETERMINISTIC_POWER_MODEL,
  fallbackParseEnglishMeal,
  filterLlmEligibleActivities,
  generateDailyCoachChatReply,
  generateHexagonCoachAdvice,
  generateNutritionAiAdvice,
  generateRaceCoachBrief,
  generateRiduckOneLiner,
  generateSingleRideAiReview,
  generateTodayCoachDecision,
  hasAnyStravaActivity,
  hasOnlyStravaActivities,
  isStravaDerivedActivity,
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
  deleteIcuPlannedWorkoutForItem,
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
  detectCalendarCourseExecutionQuery,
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


export async function handleActivitiesAndCalendarRoutes(ctx: AuthedApiRequestContext): Promise<boolean> {
  const { req, res, parsedUrl, pathname, allowOrigin, authUser, uid, buildNutritionDashboardForDate } = ctx;
  void parsedUrl;
  await (async () => {
    // ── .FIT File Upload (Single & Batch Queue) + UTC+8 Calibration & SHA-256 Dedup ─
    if (req.method === 'POST' && pathname === '/api/activities/upload-fit') {
      const startedAt = Date.now();
      let buf: Buffer;
      try {
        buf = await readBodyBuffer(req);
      } catch (err: any) {
        trackServerEvent('server_fit_upload_error', {
          userId: uid,
          path: pathname,
          durationMs: Date.now() - startedAt,
          props: { errorCategory: 'file_too_large' },
        });
        return sendJson(res, 413, { error: err?.message || '文件体积超过 25MB 上限' }, allowOrigin);
      }
      if (buf.length < 32) {
        trackServerEvent('server_fit_upload_error', {
          userId: uid,
          path: pathname,
          durationMs: Date.now() - startedAt,
          props: { errorCategory: 'file_too_small', sizeBytes: buf.length },
        });
        return sendJson(res, 400, { error: '请上传有效的 .fit 骑行记录文件' }, allowOrigin);
      }
      const rawFileName = String(req.headers['x-file-name'] || 'upload.fit');
      let filename = 'upload.fit';
      try {
        filename = decodeURIComponent(rawFileName).trim() || 'upload.fit';
      } catch {
        filename = rawFileName.trim() || 'upload.fit';
      }
      const rawTzHeader = req.headers['x-timezone-offset-east'];
      const parsedTz = rawTzHeader !== undefined ? Number(Array.isArray(rawTzHeader) ? rawTzHeader[0] : rawTzHeader) : 480;
      const tzOffsetEastMin = Number.isFinite(parsedTz) ? parsedTz : 480;
      const skipBenchmark = parsedUrl.searchParams.get('skipBenchmark') === '1';
      const isBatchUpload = parsedUrl.searchParams.get('batch') === '1';

      const st = getUserState(uid);
      let activity;
      try {
        activity = await parseFitActivityBuffer(buf, { filename, ftp: st.profile.ftp, tzOffsetEastMin });
      } catch (err: any) {
        if (err instanceof FitSkipError) {
          trackServerEvent('server_fit_upload_skipped', {
            userId: uid,
            path: pathname,
            durationMs: Date.now() - startedAt,
            props: {
              reason: err.code,
              sizeBytes: buf.length,
              batch: isBatchUpload,
            },
          });
          if (isBatchUpload) {
            return sendJson(
              res,
              200,
              {
                ok: true,
                skipped: true,
                skipReason: err.code,
                skipMessage: err.message,
              },
              allowOrigin
            );
          }
          return sendJson(res, 422, { error: err.message, code: err.code }, allowOrigin);
        }

        trackServerEvent('server_fit_upload_error', {
          userId: uid,
          path: pathname,
          durationMs: Date.now() - startedAt,
          props: {
            errorCategory: classifyErrorCategory(err),
            sizeBytes: buf.length,
          },
        });
        return sendJson(
          res,
          400,
          { error: err?.message || 'FIT 文件解析失败，请确认上传的是有效的骑行 .fit / .fit.gz 文件' },
          allowOrigin
        );
      }
      const prevTodayRideIds = getTodayRideIdSet(getUserState(uid).activities);
      const mergeStats = upsertRealActivities(uid, [activity]);
      onTodayNewRideSynced(uid, prevTodayRideIds, 'fit_upload');
      const fitReconcile = reconcileUserScheduledWorkouts(uid);
      if (fitReconcile.reconciledCount > 0) {
        trackServerEvent('server_scheduled_workout_reconciled', {
          userId: uid,
          path: pathname,
          props: { count: fitReconcile.reconciledCount, trigger: 'fit_upload' },
        });
      }
      if (!skipBenchmark && activity.npWatts > 0) {
        refreshEmpiricalBenchmarkForUser(uid);
      }
      const duplicate = mergeStats.skippedDuplicates > 0 && mergeStats.added === 0 && mergeStats.updated === 0;
      const hasPower = activity.npWatts > 0;
      trackServerEvent('server_fit_upload_success', {
        userId: uid,
        path: pathname,
        durationMs: Date.now() - startedAt,
        props: {
          sizeBytes: buf.length,
          hasPower,
          workBlocks: activity.workBlocks.length,
          npWatts: Math.round(activity.npWatts),
          movingSec: activity.movingSec,
          added: mergeStats.added,
          updated: mergeStats.updated,
          duplicate,
        },
      });
      return sendJson(res, 200, { ok: true, activity, hasPower, duplicate, ...mergeStats }, allowOrigin);
    }

    if (req.method === 'POST' && pathname === '/api/activities/refresh-benchmark') {
      refreshEmpiricalBenchmarkForUser(uid);
      return sendJson(res, 200, { ok: true }, allowOrigin);
    }

    // ── Periodic Reviews & Weekly Report Push / Email Prefs ──

    if (req.method === 'GET' && pathname === '/api/reports/banner') {
      const st = getUserState(uid);
      const banner = resolveLatestPushableWeek({
        profile: st.profile,
        activities: st.activities,
        strengthActivities: st.strengthActivities || [],
        activePlan: st.activePlan,
        scheduledWorkouts: st.scheduledWorkouts || [],
        nutritionGoal: st.nutritionGoal || 'maintain',
        customDeficitKcal: st.customDeficitKcal ?? null,
        dynamicDeficitProtectQuality: st.dynamicDeficitProtectQuality !== false,
        dismissedWeeklyReportWeeks: st.dismissedWeeklyReportWeeks || [],
      });
      const dailyBanner = resolveDailyReportBanner({
        profile: st.profile,
        activities: st.activities,
        dismissedDailyReportSigs: st.dismissedDailyReportSigs || [],
      });
      return sendJson(res, 200, { ok: true, banner, dailyBanner }, allowOrigin);
    }

    if (req.method === 'GET' && pathname === '/api/reports/review') {
      const stInit = getUserState(uid);
      const locale = resolveRequestLocale(req, parsedUrl);
      const periodParam = parsedUrl.searchParams.get('period') || 'weekly';
      const period = (['daily', 'weekly', 'monthly', 'yearly'].includes(periodParam)
        ? periodParam
        : 'weekly') as 'daily' | 'weekly' | 'monthly' | 'yearly';
      const dateParam = parsedUrl.searchParams.get('date') || undefined;
      const weekParam = parsedUrl.searchParams.get('week') || undefined;
      const monthParam = parsedUrl.searchParams.get('month') || undefined;
      const yearRaw = parsedUrl.searchParams.get('year');
      const yearParam = yearRaw && /^\d{4}$/.test(yearRaw) ? Number(yearRaw) : undefined;
      const empiricalPool = getEmpiricalPool();

      const banner = resolveLatestPushableWeek({
        profile: stInit.profile,
        activities: stInit.activities,
        strengthActivities: stInit.strengthActivities || [],
        activePlan: stInit.activePlan,
        scheduledWorkouts: stInit.scheduledWorkouts || [],
        nutritionGoal: stInit.nutritionGoal || 'maintain',
        customDeficitKcal: stInit.customDeficitKcal ?? null,
        dynamicDeficitProtectQuality: stInit.dynamicDeficitProtectQuality !== false,
        dismissedWeeklyReportWeeks: stInit.dismissedWeeklyReportWeeks || [],
      });
      const dailyBanner = resolveDailyReportBanner({
        profile: stInit.profile,
        activities: stInit.activities,
        dismissedDailyReportSigs: stInit.dismissedDailyReportSigs || [],
      });
      const emailPrefs = buildWeeklyEmailPrefs(uid);

      if (period === 'yearly') {
        const yearly = buildYearlyReviewPayload({
          year: yearParam,
          profile: stInit.profile,
          activities: stInit.activities,
          strengthActivities: stInit.strengthActivities || [],
          empiricalPool,
        });
        return sendJson(res, 200, { ok: true, period, banner, dailyBanner, emailPrefs, yearly }, allowOrigin);
      }

      if (period === 'daily') {
        const { todayYmd } = getCstDateAndHour();
        const targetDate = resolveDailyReviewDefaultDate({
          todayYmd,
          dateYmd: dateParam,
          activities: stInit.activities,
          strengthActivities: stInit.strengthActivities || [],
          nutritionLogs: stInit.nutritionLogs || {},
        });
        await ensureDailyRideReviewsCached({
          uid,
          dateYmd: targetDate,
          locale,
          todayYmd,
          enrichActivity: (activityId) => enrichActivityDetailOnDemand(uid, activityId, false),
        });
        const st = getUserState(uid);
        const daily = buildDailyReviewPayload({
          dateYmd: targetDate,
          locale,
          profile: st.profile,
          activities: st.activities,
          strengthActivities: st.strengthActivities || [],
          activePlan: st.activePlan,
          scheduledWorkouts: st.scheduledWorkouts || [],
          nutritionGoal: st.nutritionGoal || 'maintain',
          customDeficitKcal: st.customDeficitKcal ?? null,
          dynamicDeficitProtectQuality: st.dynamicDeficitProtectQuality !== false,
          nutritionLogs: st.nutritionLogs || {},
          empiricalPool,
        });
        return sendJson(res, 200, { ok: true, period, banner, dailyBanner, emailPrefs, daily }, allowOrigin);
      }

      const st = stInit;
      if (period === 'monthly') {
        const monthly = buildMonthlyReviewPayload({
          monthKey: monthParam,
          profile: st.profile,
          activities: st.activities,
          strengthActivities: st.strengthActivities || [],
          activePlan: st.activePlan,
          scheduledWorkouts: st.scheduledWorkouts || [],
          nutritionGoal: st.nutritionGoal || 'maintain',
          customDeficitKcal: st.customDeficitKcal ?? null,
          dynamicDeficitProtectQuality: st.dynamicDeficitProtectQuality !== false,
          empiricalPool,
        });
        return sendJson(res, 200, { ok: true, period, banner, dailyBanner, emailPrefs, monthly }, allowOrigin);
      }

      const weekly = buildWeeklyReviewPayload({
        weekKey: weekParam || banner?.weekKey,
        profile: st.profile,
        activities: st.activities,
        strengthActivities: st.strengthActivities || [],
        activePlan: st.activePlan,
        scheduledWorkouts: st.scheduledWorkouts || [],
        nutritionGoal: st.nutritionGoal || 'maintain',
        customDeficitKcal: st.customDeficitKcal ?? null,
        dynamicDeficitProtectQuality: st.dynamicDeficitProtectQuality !== false,
        nutritionLogs: st.nutritionLogs || {},
        empiricalPool,
      });
      return sendJson(res, 200, { ok: true, period, banner, dailyBanner, emailPrefs, weekly }, allowOrigin);
    }

    if (req.method === 'POST' && pathname === '/api/reports/daily/dismiss') {
      const body = await readJsonBody<{ dailySig?: string; action?: 'open' | 'close' }>(req);
      const dailySig = String(body.dailySig || '').trim();
      const action = body.action === 'open' ? 'open' : 'close';
      if (!/^\d{4}-\d{2}-\d{2}:.+/.test(dailySig)) {
        return sendJson(res, 400, { error: '无效的日报签名' }, allowOrigin);
      }
      const { todayYmd } = getCstDateAndHour();
      const st = getUserState(uid);
      const nextDismissed = pruneDismissedDailySigs(
        [...(st.dismissedDailyReportSigs || []), dailySig],
        todayYmd
      );
      st.dismissedDailyReportSigs = nextDismissed;
      saveUserState(uid, st);
      trackServerEvent('server_daily_report_dismiss', {
        userId: uid,
        path: pathname,
        props: { date: dailySig.slice(0, 10), action },
      });
      return sendJson(
        res,
        200,
        { ok: true, dismissedDailyReportSigs: nextDismissed },
        allowOrigin
      );
    }

    if (req.method === 'POST' && pathname === '/api/reports/weekly/dismiss') {
      const body = await readJsonBody<{ weekKey?: string; action?: 'open' | 'close' }>(req);
      const weekKey = String(body.weekKey || '').trim();
      const action = body.action === 'open' ? 'open' : 'close';
      if (!/^\d{4}-W\d{2}$/.test(weekKey)) {
        return sendJson(res, 400, { error: '无效的周次格式' }, allowOrigin);
      }
      const st = getUserState(uid);
      const nextDismissed = Array.from(
        new Set([...(st.dismissedWeeklyReportWeeks || []), weekKey])
      ).slice(-104);
      st.dismissedWeeklyReportWeeks = nextDismissed;
      saveUserState(uid, st);
      trackServerEvent('server_weekly_report_dismiss', {
        userId: uid,
        path: pathname,
        props: { weekKey, action },
      });
      return sendJson(
        res,
        200,
        { ok: true, dismissedWeeklyReportWeeks: nextDismissed },
        allowOrigin
      );
    }

    if (req.method === 'PUT' && pathname === '/api/reports/weekly/preferences') {
      const body = await readJsonBody<{
        emailEnabled?: boolean;
        dailyEnabled?: boolean;
        email?: string;
      }>(req);
      let userRec = findUserById(uid);
      if (!userRec) {
        return sendJson(res, 404, { error: '用户不存在' }, allowOrigin);
      }
      if (typeof body.email === 'string' && body.email.trim()) {
        const cleanEmail = body.email.trim().toLowerCase();
        if (isPlaceholderOrInvalidEmail(cleanEmail)) {
          return sendJson(res, 400, { error: '请输入有效的真实邮箱地址' }, allowOrigin);
        }
        try {
          userRec = bindEmailAndPassword(uid, { email: cleanEmail });
        } catch (err: any) {
          return sendJson(res, 400, { error: err?.message || '邮箱保存失败' }, allowOrigin);
        }
      }
      const st = getUserState(uid);
      if (typeof body.emailEnabled === 'boolean') {
        st.weeklyReportEmailOptOut = !body.emailEnabled;
      }
      if (typeof body.dailyEnabled === 'boolean') {
        st.dailyReportEmailOptOut = !body.dailyEnabled;
        trackServerEvent('daily_email_pref_toggle', {
          userId: uid,
          path: pathname,
          props: { enabled: body.dailyEnabled },
        });
      }
      saveUserState(uid, st);
      return sendJson(
        res,
        200,
        {
          ok: true,
          emailPrefs: buildWeeklyEmailPrefs(uid),
          user: getSafeAuthUser(userRec),
        },
        allowOrigin
      );
    }

    if (req.method === 'POST' && pathname === '/api/reports/weekly/send-test') {
      const body = await readJsonBody<{ weekKey?: string }>(req);
      const providerStatus = getEmailProviderStatus();
      if (!providerStatus.configured) {
        return sendJson(
          res,
          400,
          {
            error: '服务端尚未配置发信通道（RESEND_API_KEY 或 SMTP_HOST/SMTP_USER/SMTP_PASS）',
            code: 'EMAIL_NOT_CONFIGURED',
          },
          allowOrigin
        );
      }
      const userRec = findUserById(uid);
      const recipientEmail = userRec?.email || '';
      if (isPlaceholderOrInvalidEmail(recipientEmail)) {
        return sendJson(
          res,
          400,
          { error: '请先填写并保存真实邮箱地址', code: 'EMAIL_MISSING' },
          allowOrigin
        );
      }
      const st = getUserState(uid);
      const nowMs = Date.now();
      const recentSends = (st.weeklyReportTestSentAt || []).filter((ts) => nowMs - ts < 3600_000);
      if (recentSends.length >= 2) {
        return sendJson(
          res,
          429,
          { error: '测试周报每小时最多发送 2 次，请稍后再试', code: 'RATE_LIMITED' },
          allowOrigin
        );
      }
      const weekly = buildWeeklyReviewPayload({
        weekKey: body.weekKey && /^\d{4}-W\d{2}$/.test(body.weekKey) ? body.weekKey : undefined,
        profile: st.profile,
        activities: st.activities,
        strengthActivities: st.strengthActivities || [],
        activePlan: st.activePlan,
        scheduledWorkouts: st.scheduledWorkouts || [],
        nutritionGoal: st.nutritionGoal || 'maintain',
        customDeficitKcal: st.customDeficitKcal ?? null,
        dynamicDeficitProtectQuality: st.dynamicDeficitProtectQuality !== false,
        nutritionLogs: st.nutritionLogs || {},
      });
      const baseUrl = (process.env.PUBLIC_APP_URL || 'https://hub.cycline.top').replace(/\/+$/, '');
      const unsubscribeUrl = `${baseUrl}/api/reports/weekly/unsubscribe?uid=${encodeURIComponent(uid)}&sig=${encodeURIComponent(signUnsubscribeToken(uid))}`;
      const sent = await sendWeeklyReportEmail({
        to: recipientEmail,
        nickname: st.profile.nickname || '骑行者',
        report: weekly,
        unsubscribeUrl,
        appBaseUrl: baseUrl,
      });
      st.weeklyReportTestSentAt = [...recentSends, nowMs].slice(-10);
      saveUserState(uid, st);
      trackServerEvent('server_weekly_report_email_sent', {
        userId: uid,
        path: pathname,
        props: { weekKey: weekly.weekKey, provider: sent.provider, mode: 'test' },
      });
      return sendJson(
        res,
        200,
        {
          ok: true,
          weekKey: weekly.weekKey,
          provider: sent.provider,
          emailMasked: maskAccount(recipientEmail),
        },
        allowOrigin
      );
    }

    // ── Native Training Calendar API (Unified Activities + RacePlan + ScheduledWorkouts + Nutrition) ─
    if (req.method === 'GET' && pathname === '/api/calendar') {
      dedupeUserScheduledWorkouts(uid);
      const st = getUserState(uid);
      const todayYmd = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
      const defaultFrom = getMondayOfWeekYmd(todayYmd);
      const defaultTo = addDaysYmd(defaultFrom, 6);
      const fromParam = parsedUrl.searchParams.get('from') || defaultFrom;
      const toParam = parsedUrl.searchParams.get('to') || defaultTo;
      const validYmd = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);
      const from = validYmd(fromParam) ? fromParam : defaultFrom;
      const to = validYmd(toParam) && toParam >= from ? toParam : addDaysYmd(from, 6);

      const payload = buildCalendarRangePayload({
        profile: st.profile,
        activities: st.activities,
        strengthActivities: st.strengthActivities || [],
        activePlan: st.activePlan,
        scheduledWorkouts: st.scheduledWorkouts || [],
        nutritionGoal: st.nutritionGoal || 'maintain',
        customDeficitKcal: st.customDeficitKcal ?? null,
        dynamicDeficitProtectQuality: st.dynamicDeficitProtectQuality !== false,
        from,
        to,
        today: todayYmd,
      });
      return sendJson(res, 200, { ok: true, calendar: payload }, allowOrigin);
    }

    if (req.method === 'POST' && pathname === '/api/calendar/strength') {
      const body = await readJsonBody<{
        date?: string;
        focus?: StrengthActivityRecord['focus'];
        durationMin?: number;
        name?: string;
        feel?: 'easy' | 'normal' | 'sore' | null;
        rpe?: number | null;
        locale?: 'zh' | 'en';
      }>(req);
      const locale = resolveRequestLocale(req, parsedUrl, body);
      const isEn = locale === 'en';
      const todayYmd = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
      const dateYmd = String(body.date || todayYmd).trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateYmd)) {
        return sendJson(res, 400, { error: isEn ? 'Invalid date (YYYY-MM-DD)' : '请选择有效日期 (YYYY-MM-DD)' }, allowOrigin);
      }
      const validFocus: Array<StrengthActivityRecord['focus']> = ['lower_body', 'full_body', 'upper_core'];
      const focus: StrengthActivityRecord['focus'] = validFocus.includes(body.focus as any)
        ? (body.focus as StrengthActivityRecord['focus'])
        : 'lower_body';
      const durationMin = Math.max(
        10,
        Math.min(120, Math.round(Number(body.durationMin) || (focus === 'upper_core' ? 25 : 35)))
      );
      const defaultName =
        focus === 'lower_body'
          ? isEn
            ? 'Lower-Body Strength (Squat / Deadlift)'
            : '下肢力量（深蹲/硬拉）'
          : focus === 'upper_core'
            ? isEn
              ? 'Core & Upper Strength'
              : '核心 / 上肢力量'
            : isEn
              ? 'Full-Body Strength'
              : '全身综合力量';
      const name = String(body.name || defaultName).trim().slice(0, 60) || defaultName;
      const validFeels = new Set(['easy', 'normal', 'sore']);
      const feel =
        typeof body.feel === 'string' && validFeels.has(body.feel)
          ? (body.feel as 'easy' | 'normal' | 'sore')
          : 'normal';
      const rpe =
        typeof body.rpe === 'number' && Number.isFinite(body.rpe)
          ? Math.max(1, Math.min(10, body.rpe))
          : feel === 'sore'
            ? 8.5
            : feel === 'easy'
              ? 6
              : 7.5;

      const record: StrengthActivityRecord = {
        id: `manual_str_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        date: dateYmd,
        durationMin,
        name,
        focus,
        rpe,
        feel,
        source: 'manual',
      };
      upsertStrengthActivities(uid, [record]);

      const st = getUserState(uid);
      const strOps = buildStrengthSyncPluginMemoryOps({
        strengthActivities: [record],
        todayYmd,
      });
      if (strOps.length > 0) {
        const committed = commitGlobalMemoryOps({
          brain: ensureCoachBrain(st.coachBrain, st.coachMemory),
          legacyMemory: st.coachMemory,
          ops: strOps,
          todayYmd,
        });
        st.coachBrain = committed.brain;
        saveUserState(uid, st);
      }

      const safeW = Math.max(40, Math.min(120, st.profile.weightKg || 65));
      const bonusKcal = focus === 'upper_core' ? 100 : 200;
      const bonusProteinG = focus === 'upper_core' ? Math.round(safeW * 0.1) : Math.round(safeW * 0.2);

      trackServerEvent('server_calendar_strength_add', {
        userId: uid,
        path: pathname,
        props: { date: dateYmd, focus, durationMin, feel },
      });
      return sendJson(
        res,
        200,
        {
          ok: true,
          strength: record,
          bonusKcal,
          bonusProteinG,
          strengthActivities: st.strengthActivities || [],
          nutritionDashboard: buildNutritionDashboardForDate(dateYmd, 0, 0, true),
          coachBrain: st.coachBrain,
        },
        allowOrigin
      );
    }

    if (req.method === 'DELETE' && pathname.startsWith('/api/calendar/strength/')) {
      const strengthId = decodeURIComponent(pathname.slice('/api/calendar/strength/'.length));
      const removed = deleteStrengthActivity(uid, strengthId);
      if (!removed) {
        return sendJson(res, 404, { error: '未找到该力量训练记录' }, allowOrigin);
      }
      const st = getUserState(uid);
      trackServerEvent('server_calendar_strength_delete', { userId: uid, path: '/api/calendar/strength/:id' });
      return sendJson(res, 200, { ok: true, strengthActivities: st.strengthActivities || [] }, allowOrigin);
    }

    if (req.method === 'POST' && pathname === '/api/calendar/items') {
      const body = await readJsonBody<{
        date?: string;
        source?: ScheduledWorkoutSource;
        workout?: Workout;
        workoutId?: string;
        title?: string;
        notes?: string;
        syncIcu?: boolean;
      }>(req);
      const dateYmd = String(body.date || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateYmd)) {
        return sendJson(res, 400, { error: '请选择有效的排课日期 (YYYY-MM-DD)' }, allowOrigin);
      }

      let resolvedWorkout: Workout | null = body.workout || null;
      if (!resolvedWorkout && body.workoutId) {
        const found = loadServerWorkoutCatalog().find((w) => w.id === body.workoutId);
        if (found) resolvedWorkout = found;
      }
      if (!resolvedWorkout) {
        return sendJson(res, 400, { error: '缺少要排入的课表数据' }, allowOrigin);
      }
      const hydrated = hydrateWorkoutServerSide(resolvedWorkout);
      const validSources: ScheduledWorkoutSource[] = [
        'library',
        'custom',
        'today_coach',
        'plan_override',
        'icu_import',
      ];
      const source: ScheduledWorkoutSource = validSources.includes(body.source as ScheduledWorkoutSource)
        ? (body.source as ScheduledWorkoutSource)
        : 'library';

      const { item, deduplicated } = upsertScheduledWorkout(uid, {
        date: dateYmd,
        source,
        workoutId: hydrated.id,
        workout: hydrated,
        title: String(body.title || hydrated.name || '结构化训练').slice(0, 80),
        notes: body.notes ? String(body.notes).slice(0, 240) : undefined,
      });
      const addReconcile = reconcileUserScheduledWorkouts(uid);
      if (addReconcile.reconciledCount > 0) {
        trackServerEvent('server_scheduled_workout_reconciled', {
          userId: uid,
          path: pathname,
          props: { count: addReconcile.reconciledCount, trigger: 'schedule_add' },
        });
      }
      let latestItem = getUserState(uid).scheduledWorkouts.find((x) => x.id === item.id) || item;
      let icuSynced = false;
      let icuError: string | undefined;
      if (body.syncIcu && getUserState(uid).connections?.icu?.connected) {
        try {
          const overrideBearer = req.headers.authorization?.replace(/^Bearer\s+/i, '');
          const pushed = await syncNativeWorkoutToIcu(uid, {
            workout: hydrated,
            dateYmd,
            existingEventId: latestItem.icuSyncedWorkoutId ? String(latestItem.icuSyncedWorkoutId) : undefined,
            overrideBearer,
          });
          if (pushed.event?.id) {
            const syncedEventId = String(pushed.event.id);
            latestItem =
              updateScheduledWorkout(uid, latestItem.id, {
                icuSyncedWorkoutId: syncedEventId,
                lastSyncedAt: new Date().toISOString(),
              }) || latestItem;
          }
          icuSynced = true;
        } catch (err: any) {
          icuError = err?.message || '同步至 Intervals.icu 失败';
        }
      }
      if (deduplicated) {
        trackServerEvent('server_calendar_item_dedup', {
          userId: uid,
          path: pathname,
          props: {
            date: dateYmd,
            source,
            workoutId: hydrated.id,
            hasIcuEventId: Boolean(latestItem.icuSyncedWorkoutId),
          },
        });
      } else {
        trackServerEvent('server_calendar_item_add', {
          userId: uid,
          path: pathname,
          props: { date: dateYmd, source, workoutId: hydrated.id, icuSynced },
        });
      }
      return sendJson(
        res,
        200,
        {
          ok: true,
          item: latestItem,
          deduplicated,
          icuSynced,
          ...(icuError ? { icuError } : {}),
          existingEventId: latestItem.icuSyncedWorkoutId || undefined,
          scheduledWorkouts: getUserState(uid).scheduledWorkouts,
        },
        allowOrigin
      );
    }

    if (req.method === 'PATCH' && pathname.startsWith('/api/calendar/items/')) {
      const itemId = decodeURIComponent(pathname.slice('/api/calendar/items/'.length));
      const body = await readJsonBody<{
        date?: string;
        title?: string;
        notes?: string;
        status?: 'planned' | 'completed' | 'skipped';
        completedActivityId?: string | null;
        icuSyncedWorkoutId?: string;
        lastExportedFormat?: 'fit' | 'zwo' | 'mrc' | 'erg';
        skipIcu?: boolean;
      }>(req);
      if (body.date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(body.date)) {
        return sendJson(res, 400, { error: '无效的改期日期格式' }, allowOrigin);
      }
      const prevState = getUserState(uid);
      const prevItem = (prevState.scheduledWorkouts || []).find((x) => x.id === itemId) || null;
      const updated = updateScheduledWorkout(uid, itemId, {
        ...(body.date !== undefined ? { date: body.date } : {}),
        ...(body.title !== undefined ? { title: String(body.title).slice(0, 80) } : {}),
        ...(body.notes !== undefined ? { notes: String(body.notes).slice(0, 240) } : {}),
        ...(body.status !== undefined ? { status: body.status } : {}),
        ...(body.completedActivityId !== undefined ? { completedActivityId: body.completedActivityId } : {}),
        ...(body.icuSyncedWorkoutId !== undefined
          ? { icuSyncedWorkoutId: body.icuSyncedWorkoutId, lastSyncedAt: new Date().toISOString() }
          : {}),
        ...(body.lastExportedFormat !== undefined ? { lastExportedFormat: body.lastExportedFormat } : {}),
      });
      if (!updated) {
        return sendJson(res, 404, { error: '未找到该排课记录' }, allowOrigin);
      }
      if (body.date !== undefined || (body.status !== 'planned' && body.status !== 'skipped')) {
        const patchReconcile = reconcileUserScheduledWorkouts(uid);
        if (patchReconcile.reconciledCount > 0) {
          trackServerEvent('server_scheduled_workout_reconciled', {
            userId: uid,
            path: '/api/calendar/items/:id',
            props: { count: patchReconcile.reconciledCount, trigger: 'schedule_update' },
          });
        }
      }
      let latestUpdated = getUserState(uid).scheduledWorkouts.find((x) => x.id === updated.id) || updated;
      let icuSynced = false;
      let icuError: string | undefined;
      if (
        !body.skipIcu &&
        body.date !== undefined &&
        prevItem &&
        prevItem.date !== body.date &&
        prevState.connections?.icu?.connected &&
        latestUpdated.workout &&
        (latestUpdated.icuSyncedWorkoutId || prevItem.source === 'icu_import')
      ) {
        try {
          const overrideBearer = req.headers.authorization?.replace(/^Bearer\s+/i, '');
          const pushed = await syncNativeWorkoutToIcu(uid, {
            workout: hydrateWorkoutServerSide(latestUpdated.workout),
            dateYmd: latestUpdated.date,
            existingEventId: latestUpdated.icuSyncedWorkoutId ? String(latestUpdated.icuSyncedWorkoutId) : undefined,
            overrideBearer,
          });
          if (pushed.event?.id) {
            const syncedEventId = String(pushed.event.id);
            latestUpdated =
              updateScheduledWorkout(uid, latestUpdated.id, {
                icuSyncedWorkoutId: syncedEventId,
                lastSyncedAt: new Date().toISOString(),
              }) || latestUpdated;
          }
          icuSynced = true;
        } catch (err: any) {
          icuError = err?.message || '同步改期至 Intervals.icu 失败';
        }
      }
      trackServerEvent('server_calendar_item_update', {
        userId: uid,
        path: '/api/calendar/items/:id',
        props: { movedDate: Boolean(body.date), status: latestUpdated.status || body.status || 'unchanged', icuSynced },
      });
      if (
        body.date !== undefined &&
        prevItem &&
        prevItem.date !== body.date &&
        prevItem.source === 'today_coach' &&
        Date.now() - Date.parse(prevItem.createdAt || '') <= 30 * 60_000
      ) {
        recordCoachImplicitFeedback({
          userId: uid,
          signalKind: 'calendar_rapid_delete_or_move',
          surface: 'calendar',
          detail: `rescheduled today_coach "${prevItem.title}" ${prevItem.date} -> ${body.date}`,
        });
      }
      return sendJson(
        res,
        200,
        {
          ok: true,
          item: latestUpdated,
          icuSynced,
          ...(icuError ? { icuError } : {}),
          scheduledWorkouts: getUserState(uid).scheduledWorkouts,
        },
        allowOrigin
      );
    }

    if (req.method === 'DELETE' && pathname.startsWith('/api/calendar/items/')) {
      const itemId = decodeURIComponent(pathname.slice('/api/calendar/items/'.length));
      const stBefore = getUserState(uid);
      const targetItem = (stBefore.scheduledWorkouts || []).find((x) => x.id === itemId) || null;
      const removed = deleteScheduledWorkout(uid, itemId);
      if (!removed || !targetItem) {
        return sendJson(res, 404, { error: '未找到该排课记录' }, allowOrigin);
      }
      const icuConnected = Boolean(stBefore.connections?.icu?.connected);
      const skipIcu = parsedUrl.searchParams.get('skipIcu') === '1';
      let icuDeleted = false;
      let icuAlreadyMissing = false;
      let icuError: string | undefined;
      if (icuConnected && !skipIcu) {
        try {
          const overrideBearer = req.headers.authorization?.replace(/^Bearer\s+/i, '');
          const delRes = await deleteIcuPlannedWorkoutForItem(uid, {
            icuEventId: targetItem.icuSyncedWorkoutId,
            dateYmd: targetItem.date,
            title: targetItem.title,
            workoutName: targetItem.workout?.name,
            overrideBearer,
          });
          icuDeleted = Boolean(targetItem.icuSyncedWorkoutId)
            ? delRes.deleted
            : delRes.deleted && !delRes.alreadyMissing;
          icuAlreadyMissing = delRes.alreadyMissing;
        } catch (err: any) {
          icuError = err?.message || '同步从 Intervals.icu 移除失败';
        }
      }
      trackServerEvent('server_calendar_item_delete', {
        userId: uid,
        path: '/api/calendar/items/:id',
        props: { icuConnected, icuDeleted, hasIcuError: Boolean(icuError) },
      });
      if (
        targetItem.source === 'today_coach' &&
        Date.now() - Date.parse(targetItem.createdAt || '') <= 30 * 60_000
      ) {
        recordCoachImplicitFeedback({
          userId: uid,
          signalKind: 'calendar_rapid_delete_or_move',
          surface: 'calendar',
          detail: `deleted today_coach "${targetItem.title}" (${targetItem.date})`,
        });
      }
      return sendJson(
        res,
        200,
        {
          ok: true,
          removedItem: targetItem,
          icuConnected,
          icuDeleted,
          icuAlreadyMissing,
          ...(icuError ? { icuError } : {}),
          scheduledWorkouts: getUserState(uid).scheduledWorkouts,
        },
        allowOrigin
      );
    }

    if (req.method === 'POST' && pathname === '/api/calendar/clear-future-planned') {
      const body = await readJsonBody<{ from?: string; syncIcu?: boolean }>(req);
      const todayCn = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
      const fromYmd =
        typeof body.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.from)
          ? body.from
          : todayCn;
      const syncIcu = body.syncIcu !== false;
      const st = getUserState(uid);
      const removedItems = (st.scheduledWorkouts || []).filter(
        (item) => item && item.status === 'planned' && item.date >= fromYmd
      );
      if (removedItems.length === 0) {
        return sendJson(
          res,
          200,
          {
            ok: true,
            removedItems: [],
            removedCount: 0,
            icuConnected: Boolean(st.connections?.icu?.connected),
            icuDeletedCount: 0,
            scheduledWorkouts: st.scheduledWorkouts || [],
          },
          allowOrigin
        );
      }
      const removeIds = new Set(removedItems.map((x) => x.id));
      st.scheduledWorkouts = (st.scheduledWorkouts || []).filter(
        (item) => item && !removeIds.has(item.id)
      );
      saveUserState(uid, st);

      const icuConnected = Boolean(st.connections?.icu?.connected);
      let icuDeletedCount = 0;
      let icuError: string | undefined;
      if (icuConnected && syncIcu) {
        const overrideBearer = req.headers.authorization?.replace(/^Bearer\s+/i, '');
        const icuTargets = removedItems.filter((item) => Boolean(item.icuSyncedWorkoutId));
        if (icuTargets.length > 0) {
          const results = await Promise.allSettled(
            icuTargets.map((item) =>
              deleteIcuPlannedWorkoutForItem(uid, {
                icuEventId: item.icuSyncedWorkoutId,
                dateYmd: item.date,
                title: item.title,
                workoutName: item.workout?.name,
                overrideBearer,
              })
            )
          );
          for (const r of results) {
            if (r.status === 'fulfilled' && r.value.deleted) icuDeletedCount++;
            else if (r.status === 'rejected' && !icuError) {
              icuError = r.reason?.message || '同步清理 Intervals.icu 待骑课表失败';
            }
          }
        }
      }

      trackServerEvent('server_calendar_clear_future_planned', {
        userId: uid,
        path: pathname,
        props: {
          fromYmd,
          removedCount: removedItems.length,
          icuConnected,
          syncIcu,
          icuDeletedCount,
          hasIcuError: Boolean(icuError),
        },
      });
      return sendJson(
        res,
        200,
        {
          ok: true,
          removedItems,
          removedCount: removedItems.length,
          icuConnected,
          icuDeletedCount,
          ...(icuError ? { icuError } : {}),
          scheduledWorkouts: st.scheduledWorkouts,
        },
        allowOrigin
      );
    }

    if (req.method === 'POST' && pathname === '/api/calendar/restore-planned') {
      const body = await readJsonBody<{
        items?: ScheduledWorkoutItem[];
        syncIcu?: boolean;
      }>(req);
      const rawItems = Array.isArray(body.items) ? body.items : [];
      if (rawItems.length === 0) {
        return sendJson(res, 400, { error: '没有可恢复的排课记录' }, allowOrigin);
      }
      const st = getUserState(uid);
      const existingIds = new Set((st.scheduledWorkouts || []).map((x) => x.id));
      const icuConnected = Boolean(st.connections?.icu?.connected);
      const syncIcu = body.syncIcu !== false;
      const overrideBearer = req.headers.authorization?.replace(/^Bearer\s+/i, '');
      const restoredItems: ScheduledWorkoutItem[] = [];
      let icuSyncedCount = 0;

      for (const raw of rawItems.slice(0, 40)) {
        if (!raw || !raw.id || !raw.date || !raw.workout) continue;
        if (existingIds.has(raw.id)) continue;
        const copy: ScheduledWorkoutItem = {
          ...raw,
          status: 'planned',
          updatedAt: new Date().toISOString(),
        };
        if (icuConnected && syncIcu && raw.icuSyncedWorkoutId) {
          try {
            const pushed = await syncNativeWorkoutToIcu(uid, {
              workout: hydrateWorkoutServerSide(copy.workout),
              dateYmd: copy.date,
              overrideBearer,
            });
            if (pushed.event?.id) {
              copy.icuSyncedWorkoutId = String(pushed.event.id);
              copy.lastSyncedAt = new Date().toISOString();
              icuSyncedCount++;
            }
          } catch {
            delete copy.icuSyncedWorkoutId;
          }
        } else if (!syncIcu) {
          delete copy.icuSyncedWorkoutId;
        }
        restoredItems.push(copy);
      }

      st.scheduledWorkouts = [...(st.scheduledWorkouts || []), ...restoredItems].sort((a, b) =>
        a.date.localeCompare(b.date)
      );
      saveUserState(uid, st);
      return sendJson(
        res,
        200,
        {
          ok: true,
          restoredCount: restoredItems.length,
          icuSyncedCount,
          scheduledWorkouts: st.scheduledWorkouts,
        },
        allowOrigin
      );
    }

    if (req.method === 'POST' && pathname === '/api/calendar/import-icu') {
      const startedAt = Date.now();
      const body = await readJsonBody<{ from?: string; to?: string }>(req);
      const todayYmd = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
      const validYmd = (s?: string) => Boolean(s && /^\d{4}-\d{2}-\d{2}$/.test(s));
      const minDefaultFrom = addDaysYmd(todayYmd, -7);
      const maxDefaultTo = addDaysYmd(todayYmd, 42);
      const reqFrom = validYmd(body.from) ? String(body.from) : minDefaultFrom;
      const reqTo = validYmd(body.to) ? String(body.to) : maxDefaultTo;
      const queryFrom = reqFrom < minDefaultFrom ? reqFrom : minDefaultFrom;
      const rawTo = reqTo > maxDefaultTo ? reqTo : maxDefaultTo;
      const maxCapTo = addDaysYmd(queryFrom, 90);
      const queryTo = rawTo <= maxCapTo && rawTo >= queryFrom ? rawTo : maxCapTo;

      const sync = await importIcuCalendarEvents(uid, { from: queryFrom, to: queryTo });
      const calImportReconcile = reconcileUserScheduledWorkouts(uid);
      if (calImportReconcile.reconciledCount > 0) {
        trackServerEvent('server_scheduled_workout_reconciled', {
          userId: uid,
          path: pathname,
          props: { count: calImportReconcile.reconciledCount, trigger: 'icu_calendar_import' },
        });
      }
      trackServerEvent('server_calendar_import_icu', {
        userId: uid,
        path: pathname,
        durationMs: Date.now() - startedAt,
        props: {
          fetchedRaw: sync.fetchedRaw,
          importedCount: sync.importedCount,
          added: sync.added,
          updated: sync.updated,
          removed: sync.removed,
        },
      });
      return sendJson(
        res,
        200,
        { ok: true, sync, scheduledWorkouts: getUserState(uid).scheduledWorkouts },
        allowOrigin
      );
    }

    // ── Single-Ride 1-Tap Subjective Leg Feel / RPE Check-In (Global Coach Brain) ──
    if (req.method === 'POST' && pathname === '/api/activities/checkin') {
      const body = await readJsonBody<{
        activityId?: string;
        subjectiveFeel?: 'fresh' | 'normal' | 'heavy' | null;
        rpe?: number | null;
        locale?: 'zh' | 'en';
      }>(req);
      const locale = resolveRequestLocale(req, parsedUrl, body);
      const isEn = locale === 'en';
      if (!body.activityId) {
        return sendJson(res, 400, { error: isEn ? 'Missing activity ID' : '缺少活动 ID' }, allowOrigin);
      }
      const validFeels = new Set(['fresh', 'normal', 'heavy']);
      const hasFeelParam = body.subjectiveFeel !== undefined && body.subjectiveFeel !== null;
      if (hasFeelParam && !validFeels.has(body.subjectiveFeel!)) {
        return sendJson(res, 400, { error: isEn ? 'Invalid leg feel value' : '无效的体感选项' }, allowOrigin);
      }
      const hasNumericRpe = typeof body.rpe === 'number' && Number.isFinite(body.rpe);
      if (hasNumericRpe && (body.rpe! < 1 || body.rpe! > 10)) {
        return sendJson(res, 400, { error: isEn ? 'Invalid RPE value (1-10)' : 'RPE 须为 1–10' }, allowOrigin);
      }
      if (!hasFeelParam && !hasNumericRpe) {
        return sendJson(
          res,
          400,
          { error: isEn ? 'Provide subjectiveFeel or rpe' : '请传入体感或 RPE' },
          allowOrigin
        );
      }
      const st = getUserState(uid);
      const idx = st.activities.findIndex((a) => a.id === body.activityId);
      if (idx < 0) {
        return sendJson(res, 404, { error: isEn ? 'Activity not found' : '未找到该骑行记录' }, allowOrigin);
      }
      const todayYmd = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
      const act = st.activities[idx];
      // Strictly decouple subjectiveFeel and RPE: never derive or overwrite one from the other!
      const effectiveFeel: 'fresh' | 'normal' | 'heavy' | null = hasFeelParam
        ? (body.subjectiveFeel as 'fresh' | 'normal' | 'heavy')
        : act.subjectiveFeel ?? null;
      const existingRpe =
        typeof act.rpe === 'number' && Number.isFinite(act.rpe) && act.rpe >= 1 && act.rpe <= 10
          ? act.rpe
          : null;
      const plug = buildSubjectiveFeelPluginMemoryOps({
        activity: act,
        subjectiveFeel: effectiveFeel,
        rpe: hasNumericRpe ? body.rpe : undefined,
        existingRpe,
        todayYmd,
      });
      const updatedAct: ActivityRecord = {
        ...act,
        ...(hasFeelParam
          ? {
              subjectiveFeel: body.subjectiveFeel as 'fresh' | 'normal' | 'heavy',
              feel: plug.feelNum ?? act.feel,
            }
          : {}),
        ...(plug.rpeNum !== null ? { rpe: plug.rpeNum } : {}),
        checkinAt: new Date().toISOString(),
      };
      st.activities[idx] = updatedAct;

      const committed = commitGlobalMemoryOps({
        brain: ensureCoachBrain(st.coachBrain, st.coachMemory),
        legacyMemory: st.coachMemory,
        ops: plug.ops,
        todayYmd,
      });
      st.coachBrain = committed.brain;
      saveUserState(uid, st);

      trackServerEvent('server_activity_feel_checkin', {
        userId: uid,
        path: pathname,
        props: {
          subjectiveFeel: updatedAct.subjectiveFeel ?? null,
          rpe: updatedAct.rpe ?? null,
          countsAsQuality: Boolean(act.countsAsQuality),
          intensityFactor: act.intensityFactor,
        },
      });
      return sendJson(
        res,
        200,
        {
          ok: true,
          activity: updatedAct,
          coachBrain: st.coachBrain,
          coachingEcho: isEn ? plug.coachingEchoEn : plug.coachingEchoZh,
        },
        allowOrigin
      );
    }

    // ── Single-Ride Deep Detail (On-Demand Stream) & AI Review ──
    if (req.method === 'POST' && pathname === '/api/activities/detail') {
      const body = await readJsonBody<{ activityId?: string; forceRefresh?: boolean }>(req);
      if (!body.activityId) return sendJson(res, 400, { error: '缺少活动 ID' }, allowOrigin);
      const result = await enrichActivityDetailOnDemand(uid, body.activityId, Boolean(body.forceRefresh));
      return sendJson(res, 200, { ok: true, ...result }, allowOrigin);
    }

    if (req.method === 'POST' && pathname === '/api/activities/ai-review') {
      const body = await readJsonBody<{ activityId?: string; force?: boolean; locale?: 'zh' | 'en' }>(req);
      const locale = resolveRequestLocale(req, parsedUrl, body);
      if (!body.activityId) {
        return sendJson(res, 400, { error: locale === 'en' ? 'Missing activity ID' : '缺少活动 ID' }, allowOrigin);
      }
      const startedAt = Date.now();
      let resAi;
      try {
        resAi = await ensureSingleRideReviewForUser({
          uid,
          activityId: body.activityId,
          locale,
          force: Boolean(body.force),
          enrichActivity: (activityId) => enrichActivityDetailOnDemand(uid, activityId, false),
        });
      } catch (err: any) {
        return sendJson(
          res,
          404,
          { error: err?.message || (locale === 'en' ? 'Activity not found' : '未找到该骑行活动') },
          allowOrigin
        );
      }
      if (!resAi.cached) {
        trackServerEvent('server_ai_ride_review', {
          userId: uid,
          path: pathname,
          durationMs: Date.now() - startedAt,
          props: {
            cached: false,
            originProvider: resAi.activity.originProvider,
            deterministicOnly: Boolean(resAi.deterministicOnly),
          },
        });
      }
      return sendJson(
        res,
        200,
        {
          ok: true,
          activity: resAi.activity,
          review: resAi.review,
          cached: resAi.cached,
          live: resAi.live,
          deterministicOnly: resAi.deterministicOnly,
        },
        allowOrigin
      );
    }

    // ── 6-Dimension Hexagon Report & National Comparison ──
    if (req.method === 'POST' && pathname === '/api/hexagon/report') {
      const body = await readJsonBody<{ cohort?: Partial<CohortFilter>; withAiAdvice?: boolean; locale?: 'zh' | 'en' }>(req);
      const locale = resolveRequestLocale(req, parsedUrl, body);
      const st = getUserState(uid);
      const isPro = st.profile.membership === 'pro' || st.profile.membership === 'pro_race';
      const cohort: CohortFilter = {
        gender: body.cohort?.gender || 'ALL',
        weightBand: body.cohort?.weightBand || 'ALL',
        ageGroup: body.cohort?.ageGroup || 'ALL',
        province: body.cohort?.province || '全国',
      };
      const empiricalPool = getEmpiricalPool();
      const cacheKey = `${uid}|${buildUserActivitySignature(st)}|emp=${empiricalPool.length}|${cohort.gender}|${cohort.weightBand}|${cohort.ageGroup}|${cohort.province}|loc=${locale}`;
      let report = radarReportCache.get(cacheKey);
      if (!report) {
        const baseReport = buildHexagonReport({
          profile: st.profile,
          activities: st.activities,
          cohort,
          empiricalPool,
          isPro,
        });
        report = locale === 'en' ? localizeHexagonReportEn(baseReport, cohort) : baseReport;
        setBoundedCache(radarReportCache, cacheKey, report);
      }

      let aiAdvice: string | undefined;
      let aiModel: string | undefined;
      if (body.withAiAdvice && isPro) {
        const startedAt = Date.now();
        const pureStravaUser = hasOnlyStravaActivities(st.activities);
        const mixedStrava = !pureStravaUser && hasAnyStravaActivity(st.activities);
        const reportForAdvice = mixedStrava
          ? (() => {
              const llmBase = buildHexagonReport({
                profile: st.profile,
                activities: filterLlmEligibleActivities(st.activities),
                cohort,
                empiricalPool,
                isPro,
              });
              return locale === 'en' ? localizeHexagonReportEn(llmBase, cohort) : llmBase;
            })()
          : report;
        const ai = await generateHexagonCoachAdvice(reportForAdvice, locale, {
          deterministicOnly: pureStravaUser,
        });
        aiAdvice = ai.text;
        aiModel = ai.model;
        trackServerEvent('server_ai_radar_diagnosis', {
          userId: uid,
          path: pathname,
          durationMs: Date.now() - startedAt,
          props: {
            cohortGender: cohort.gender,
            province: cohort.province,
            overallPercentile: report.overallPercentile,
          },
        });
      }

      return sendJson(res, 200, { report, aiAdvice, aiModel }, allowOrigin);
    }


  })();
  return res.writableEnded;
}
