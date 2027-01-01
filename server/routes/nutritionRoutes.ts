/**
 * Nutrition, Micronutrients, Custom Food Library, Gel Pantry & Meal Analysis Routes (`/api/nutrition/*`).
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
  BUILTIN_MICRONUTRIENT_KEY_SET,
  getSupplementDisplayMeta,
  isValidSupplementKey,
  resolveEffectiveDailySupplements,
  sanitizeDailySupplements,
} from '../../src/utils/dailySupplements.ts';
import {
  NUTRITION_WORKOUT_FUELING_PLUGIN_ID,
  buildFuelPantryPluginMemoryOps,
  buildMicronutrientPluginMemoryOps,
  buildNutritionPluginMemoryOps,
  buildRideReviewPluginMemoryOps,
  buildStrengthSyncPluginMemoryOps,
  buildSubjectiveFeelPluginMemoryOps,
  detectAndParseMicronutrientLog,
  detectAndParseStrengthLog,
  MICRONUTRIENT_CATALOG,
  resolveWorkoutFuelingPlan,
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
  checkIpRateLimit,
  isLikelyBotUserAgent,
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


/**
 * Optional-auth nutrition plugin endpoint (free acquisition surface for guests AND personalized
 * via `st.customFuelPantry` + `st.coachBrain` + `st.nutritionGoal` for logged-in riders).
 * Canonical route: `POST /api/nutrition/workout-fueling-plan`
 * Backward-compat alias: `POST /api/workouts/fueling-plan`
 */
export async function handlePublicNutritionRoutes(ctx: ApiRequestContext): Promise<boolean> {
  const { req, res, parsedUrl, pathname, allowOrigin } = ctx;
  if (
    req.method !== 'POST' ||
    (pathname !== '/api/nutrition/workout-fueling-plan' &&
      pathname !== '/api/workouts/fueling-plan')
  ) {
    return false;
  }

  const startedAt = Date.now();
  const body = await readJsonBody<{
    workout?: Partial<Workout>;
    ftp?: number;
    weightKg?: number;
    pantryItems?: unknown;
    usingDefaultPantry?: boolean;
    locale?: 'zh' | 'en';
  }>(req);
  const locale = resolveRequestLocale(req, parsedUrl, body);
  const rawWorkout = body?.workout;
  if (!rawWorkout || typeof rawWorkout !== 'object') {
    sendJson(
      res,
      400,
      { error: locale === 'en' ? 'Missing workout payload' : '缺少课表参数' },
      allowOrigin
    );
    return true;
  }

  const authUser = getAuthUser(req);
  if (!authUser) {
    if (isLikelyBotUserAgent(req.headers['user-agent'])) {
      sendJson(res, 403, { error: 'Forbidden' }, allowOrigin);
      return true;
    }
    const pubLimit = checkIpRateLimit('pub_fueling_plan', getClientIp(req), 20, 10 * 60_000);
    if (!pubLimit.allowed) {
      sendJson(
        res,
        429,
        {
          code: 'rate_limited',
          error: locale === 'en' ? 'Too many requests, please try again later' : '请求过于频繁，请稍后再试',
          retryAfterSec: pubLimit.retryAfterSec,
        },
        allowOrigin,
        { 'Retry-After': String(pubLimit.retryAfterSec) }
      );
      return true;
    }
  }
  const userState = authUser ? getUserState(authUser.id) : null;

  let workoutObj: Workout = {
    id: String(rawWorkout.id || 'workout_custom').slice(0, 80),
    name: String(rawWorkout.name || 'Workout').slice(0, 120),
    description: String(rawWorkout.description || '').slice(0, 400),
    category: String(rawWorkout.category || 'endurance').slice(0, 40),
    source: String(rawWorkout.source || 'library').slice(0, 40),
    sportType: String(rawWorkout.sportType || 'bike').slice(0, 20),
    tags: Array.isArray(rawWorkout.tags) ? rawWorkout.tags.slice(0, 12).map(String) : [],
    author: String(rawWorkout.author || '').slice(0, 40),
    duration_seconds: Math.max(0, Math.min(86400, Number(rawWorkout.duration_seconds) || 0)),
    normalized_power_pct: Math.max(0.3, Math.min(1.5, Number(rawWorkout.normalized_power_pct) || 0.65)),
    blocks: Array.isArray(rawWorkout.blocks) ? rawWorkout.blocks.slice(0, 120) : [],
    raw_zwo_file: '',
    chunk: typeof rawWorkout.chunk === 'string' ? rawWorkout.chunk.slice(0, 64) : undefined,
  };

  // Hydrate blocks server-side when caller sends a catalog stub without blocks
  if (workoutObj.blocks.length === 0) {
    if (workoutObj.chunk) {
      workoutObj = hydrateWorkoutServerSide(workoutObj);
    } else if (workoutObj.id) {
      const catalogHit = loadServerWorkoutCatalog().find((w) => w.id === workoutObj.id);
      if (catalogHit) {
        workoutObj = hydrateWorkoutServerSide({ ...catalogHit, ...workoutObj, blocks: catalogHit.blocks });
      }
    }
  }

  // Honor explicit array when provided (e.g. instant optimistic cabinet toggle);
  // otherwise load the authenticated rider's persisted cabinet.
  let pantryItems = Array.isArray(body.pantryItems) ? sanitizeFuelPantry(body.pantryItems) : undefined;
  if (pantryItems === undefined && userState) {
    pantryItems = sanitizeFuelPantry(userState.customFuelPantry || []);
  }

  const plan = await resolveWorkoutFuelingPlan({
    workout: workoutObj,
    ftp: Number(body.ftp) || (userState ? userState.profile.ftp : 200),
    weightKg: Number(body.weightKg) || (userState ? userState.profile.weightKg : 65),
    pantryItems,
    usingDefaultPantry: body.usingDefaultPantry === true,
    locale,
    clientIp: getClientIp(req),
    coachBrain: userState?.coachBrain || null,
    legacyMemory: userState?.coachMemory || null,
    nutritionGoal: userState?.nutritionGoal || null,
  });

  trackServerEvent('server_workout_fueling_plan', {
    userId: authUser?.id || null,
    path: pathname,
    durationMs: Date.now() - startedAt,
    props: {
      plugin: NUTRITION_WORKOUT_FUELING_PLUGIN_ID,
      cached: plan.cached,
      live: plan.live,
      usingDefaultPantry: plan.usingDefaultPantry,
      durationSec: workoutObj.duration_seconds,
      category: workoutObj.category,
      hasCaffeine: plan.caffeineMg > 0,
      constraintCount: plan.appliedConstraints?.length || 0,
    },
  });

  sendJson(res, 200, { ok: true, plan }, allowOrigin);
  return true;
}

export async function handleNutritionRoutes(ctx: AuthedApiRequestContext): Promise<boolean> {
  const { req, res, parsedUrl, pathname, allowOrigin, authUser, uid, buildNutritionDashboardForDate } = ctx;
  void parsedUrl;
  await (async () => {
    if (req.method === 'POST' && pathname === '/api/nutrition/micronutrients/toggle') {
      const body = await readJsonBody<{
        date?: string;
        key?: MicronutrientKey;
        label?: string;
        amountText?: string;
        timing?: MicronutrientLogEntry['timing'];
        extraKj?: number;
        extraMin?: number;
        includePlanned?: boolean;
        locale?: 'zh' | 'en';
      }>(req);
      const locale = resolveRequestLocale(req, parsedUrl, body);
      const isEn = locale === 'en';
      const todayYmd = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
      const dateYmd = body.date && /^\d{4}-\d{2}-\d{2}$/.test(body.date) ? body.date : todayYmd;
      const suppKey = String(body.key || '').trim();
      if (!isValidSupplementKey(suppKey)) {
        return sendJson(res, 400, { error: isEn ? 'Invalid supplement key' : '无效的补剂类型' }, allowOrigin);
      }
      const stBefore = getUserState(uid);
      const effectiveSupps = resolveEffectiveDailySupplements(
        stBefore.customDailySupplements,
        stBefore.micronutrientLogs,
        locale
      );
      const isBuiltin = BUILTIN_MICRONUTRIENT_KEY_SET.has(suppKey);
      const cat = isBuiltin
        ? MICRONUTRIENT_CATALOG[suppKey as keyof typeof MICRONUTRIENT_CATALOG]
        : undefined;
      const fallbackMeta = getSupplementDisplayMeta(suppKey, locale, effectiveSupps);
      const customSupp = effectiveSupps.find((s) => s.id === suppKey);
      const label =
        customSupp?.name ||
        String(body.label || '').trim().slice(0, 32) ||
        (cat ? (isEn ? cat.labelEn : cat.labelZh) : fallbackMeta.name);
      const amountText =
        String(body.amountText || '').trim().slice(0, 24) ||
        customSupp?.dose ||
        (cat ? (isEn ? cat.defaultAmountEn : cat.defaultAmountZh) : fallbackMeta.dose);
      const entry: MicronutrientLogEntry = {
        id: `micro_${suppKey}_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        date: dateYmd,
        key: suppKey,
        label,
        amountText,
        timing: body.timing || cat?.defaultTiming || 'morning',
        source: 'tap',
        createdAt: new Date().toISOString(),
      };
      const { added } = toggleMicronutrientEntry(uid, dateYmd, entry);
      const st = getUserState(uid);
      if (added && isBuiltin) {
        const microOps = buildMicronutrientPluginMemoryOps({ entries: [entry], date: dateYmd });
        if (microOps.length > 0) {
          const committed = commitGlobalMemoryOps({
            brain: ensureCoachBrain(st.coachBrain, st.coachMemory),
            legacyMemory: st.coachMemory,
            ops: microOps,
            todayYmd,
          });
          st.coachBrain = committed.brain;
          saveUserState(uid, st);
        }
      }
      trackServerEvent('server_nutrition_micronutrient_toggle', {
        userId: uid,
        path: pathname,
        props: { key: suppKey, isCustom: !isBuiltin, added, date: dateYmd },
      });
      return sendJson(
        res,
        200,
        {
          ok: true,
          added,
          dashboard: buildNutritionDashboardForDate(
            dateYmd,
            body.extraKj || 0,
            body.extraMin || 0,
            Boolean(body.includePlanned)
          ),
          coachBrain: st.coachBrain,
        },
        allowOrigin
      );
    }

    if (req.method === 'POST' && pathname === '/api/nutrition/micronutrients/copy-yesterday') {
      const body = await readJsonBody<{
        date?: string;
        extraKj?: number;
        extraMin?: number;
        includePlanned?: boolean;
        locale?: 'zh' | 'en';
      }>(req);
      const locale = resolveRequestLocale(req, parsedUrl, body);
      const isEn = locale === 'en';
      const todayYmd = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
      const dateYmd = body.date && /^\d{4}-\d{2}-\d{2}$/.test(body.date) ? body.date : todayYmd;
      const prevYmd = addDaysYmd(dateYmd, -1);
      const st = getUserState(uid);
      const prevEntries = Array.isArray(st.micronutrientLogs?.[prevYmd])
        ? st.micronutrientLogs![prevYmd]
        : [];
      const effectiveSupps = resolveEffectiveDailySupplements(
        st.customDailySupplements,
        st.micronutrientLogs,
        locale
      );
      const activeSuppIds =
        Array.isArray(st.customDailySupplements)
          ? new Set(effectiveSupps.filter((s) => s.active).map((s) => s.id))
          : null;
      const nowIso = new Date().toISOString();
      const clones: MicronutrientLogEntry[] = prevEntries
        .filter((p) => p && isValidSupplementKey(p.key) && (!activeSuppIds || activeSuppIds.has(p.key)))
        .map((p) => {
          const isBuiltin = BUILTIN_MICRONUTRIENT_KEY_SET.has(p.key);
          const cat = isBuiltin
            ? MICRONUTRIENT_CATALOG[p.key as keyof typeof MICRONUTRIENT_CATALOG]
            : undefined;
          const fallbackMeta = getSupplementDisplayMeta(p.key, locale, effectiveSupps);
          return {
            id: `micro_${p.key}_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
            date: dateYmd,
            key: p.key,
            label: p.label || (cat ? (isEn ? cat.labelEn : cat.labelZh) : fallbackMeta.name),
            amountText:
              p.amountText ||
              (cat ? (isEn ? cat.defaultAmountEn : cat.defaultAmountZh) : fallbackMeta.dose),
            timing: p.timing || cat?.defaultTiming || 'morning',
            source: 'tap',
            createdAt: nowIso,
          };
        });
      if (clones.length > 0) {
        upsertMicronutrientEntries(uid, dateYmd, clones);
        const freshSt = getUserState(uid);
        const builtinClones = clones.filter((c) => BUILTIN_MICRONUTRIENT_KEY_SET.has(c.key));
        const microOps =
          builtinClones.length > 0
            ? buildMicronutrientPluginMemoryOps({ entries: builtinClones, date: dateYmd })
            : [];
        if (microOps.length > 0) {
          const committed = commitGlobalMemoryOps({
            brain: ensureCoachBrain(freshSt.coachBrain, freshSt.coachMemory),
            legacyMemory: freshSt.coachMemory,
            ops: microOps,
            todayYmd,
          });
          freshSt.coachBrain = committed.brain;
          saveUserState(uid, freshSt);
        }
      }
      trackServerEvent('server_nutrition_micronutrient_copy', {
        userId: uid,
        path: pathname,
        props: { date: dateYmd, copiedCount: clones.length },
      });
      return sendJson(
        res,
        200,
        {
          ok: true,
          copiedCount: clones.length,
          dashboard: buildNutritionDashboardForDate(
            dateYmd,
            body.extraKj || 0,
            body.extraMin || 0,
            Boolean(body.includePlanned)
          ),
        },
        allowOrigin
      );
    }

    if (req.method === 'GET' && pathname === '/api/nutrition/day') {
      const todayYmd = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
      const dateYmd = parsedUrl.searchParams.get('date') || todayYmd;
      const extraKj = Number(parsedUrl.searchParams.get('extraKj') || 0) || 0;
      const extraMin = Number(parsedUrl.searchParams.get('extraMin') || 0) || 0;
      const includePlanned = parsedUrl.searchParams.get('includePlanned') === '1';
      return sendJson(
        res,
        200,
        { dashboard: buildNutritionDashboardForDate(dateYmd, extraKj, extraMin, includePlanned) },
        allowOrigin
      );
    }

    if (req.method === 'PUT' && pathname === '/api/nutrition/goal') {
      const body = await readJsonBody<{
        goal: NutritionGoal;
        customDeficitKcal?: number | null;
        dynamicDeficitProtectQuality?: boolean;
        date?: string;
        extraKj?: number;
        extraMin?: number;
        includePlanned?: boolean;
      }>(req);
      const validGoals: NutritionGoal[] = ['fat_loss', 'maintain', 'performance'];
      if (!validGoals.includes(body.goal)) {
        return sendJson(res, 400, { error: '无效的营养目标类型' }, allowOrigin);
      }
      const st = getUserState(uid);
      st.nutritionGoal = body.goal;
      if (body.customDeficitKcal !== undefined) {
        if (body.customDeficitKcal === null) {
          st.customDeficitKcal = null;
        } else {
          const parsedDeficit = Number(body.customDeficitKcal);
          if (Number.isFinite(parsedDeficit)) {
            st.customDeficitKcal =
              body.goal === 'fat_loss' && parsedDeficit > 0
                ? -Math.min(600, Math.round(parsedDeficit / 50) * 50)
                : parsedDeficit;
          }
        }
      }
      if (typeof body.dynamicDeficitProtectQuality === 'boolean') {
        st.dynamicDeficitProtectQuality = body.dynamicDeficitProtectQuality;
      }
      saveUserState(uid, st);
      trackServerEvent('server_nutrition_goal_change', {
        userId: uid,
        path: pathname,
        props: {
          goal: body.goal,
          customDeficitKcal: st.customDeficitKcal ?? null,
          dynamicProtect: st.dynamicDeficitProtectQuality !== false,
        },
      });
      const todayYmd = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
      const dateYmd = body.date || todayYmd;
      return sendJson(
        res,
        200,
        {
          ok: true,
          dashboard: buildNutritionDashboardForDate(
            dateYmd,
            body.extraKj || 0,
            body.extraMin || 0,
            Boolean(body.includePlanned)
          ),
        },
        allowOrigin
      );
    }

    // ── Custom Food Library (User Priority Table) ─────────
    if (req.method === 'GET' && pathname === '/api/nutrition/custom-foods') {
      const st = getUserState(uid);
      return sendJson(res, 200, { customFoods: st.customFoods || [] }, allowOrigin);
    }


    if (req.method === 'POST' && pathname === '/api/nutrition/custom-foods') {
      const body = await readJsonBody<{
        id?: string;
        name?: string;
        unit?: string;
        kcal?: number;
        carbG?: number;
        proteinG?: number;
        fatG?: number;
        linkedMicronutrients?: CustomFoodLinkedMicro[];
      }>(req);
      const name = String(body.name || '').trim().slice(0, 28);
      const unit = String(body.unit || '份').trim().slice(0, 12) || '份';
      const kcal = Math.max(0, Math.round(Number(body.kcal) || 0));
      const carbG = Math.max(0, Math.round((Number(body.carbG) || 0) * 10) / 10);
      const proteinG = Math.max(0, Math.round((Number(body.proteinG) || 0) * 10) / 10);
      const fatG = Math.max(0, Math.round((Number(body.fatG) || 0) * 10) / 10);
      const linkedMicronutrients = sanitizeLinkedMicros(body.linkedMicronutrients);
      if (!name) return sendJson(res, 400, { error: '请输入食物名称' }, allowOrigin);

      const st = getUserState(uid);
      const existed = Boolean(
        (st.customFoods || []).some((f) =>
          body.id ? f.id === body.id : f.name.trim().toLowerCase() === name.toLowerCase()
        )
      );
      upsertCustomFoodInState(st, {
        id: body.id,
        name,
        unit,
        kcal,
        carbG,
        proteinG,
        fatG,
        linkedMicronutrients,
      });
      saveUserState(uid, st);
      trackServerEvent('server_nutrition_custom_food_save', {
        userId: uid,
        path: pathname,
        props: { isEdit: existed, kcal, linkedMicroCount: linkedMicronutrients.length },
      });
      return sendJson(res, 200, { ok: true, customFoods: st.customFoods }, allowOrigin);
    }

    if (req.method === 'DELETE' && pathname === '/api/nutrition/custom-foods') {
      const body = await readJsonBody<{ foodId?: string }>(req);
      const st = getUserState(uid);
      if (st.customFoods && body.foodId) {
        st.customFoods = st.customFoods.filter((f) => f.id !== body.foodId);
        saveUserState(uid, st);
      }
      trackServerEvent('server_nutrition_custom_food_delete', { userId: uid, path: pathname });
      return sendJson(res, 200, { ok: true, customFoods: st.customFoods || [] }, allowOrigin);
    }

    if (req.method === 'PUT' && pathname === '/api/nutrition/daily-supplements') {
      const body = await readJsonBody<{
        items?: unknown;
        date?: string;
        extraKj?: number;
        extraMin?: number;
        includePlanned?: boolean;
      }>(req);
      if (!Array.isArray(body.items)) {
        return sendJson(res, 400, { error: '无效的日常补剂柜数据' }, allowOrigin);
      }
      const cleanItems = sanitizeDailySupplements(body.items);
      const st = getUserState(uid);
      const prevItems = resolveEffectiveDailySupplements(
        st.customDailySupplements,
        st.micronutrientLogs,
        'zh'
      );
      const todayYmd = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
      const dateYmd = body.date && /^\d{4}-\d{2}-\d{2}$/.test(body.date) ? body.date : todayYmd;

      st.customDailySupplements = cleanItems;
      const brain = ensureCoachBrain(st.coachBrain, st.coachMemory, todayYmd);
      const nextIds = new Set(cleanItems.map((s) => s.id));
      for (const prev of prevItems) {
        if (!nextIds.has(prev.id)) {
          delete brain.facts[`diet.reminder_${prev.id}`];
        }
      }
      for (const supp of cleanItems) {
        const fKey = `diet.reminder_${supp.id}`;
        if (supp.active && supp.dailyReminder) {
          const summaryZh = `每日补剂提醒：${supp.name}${supp.dose ? ` ${supp.dose}` : ''}`;
          const summaryEn = `Daily supplement reminder: ${supp.name}${supp.dose ? ` ${supp.dose}` : ''}`;
          brain.facts[fKey] = {
            key: fKey,
            category: 'diet_micronutrient',
            summaryZh,
            summaryEn,
            confidence: 0.98,
            sourcePlugin: 'plugin:nutrition',
            updatedAt: new Date().toISOString(),
            structuredValue: { supplementId: supp.id, dose: supp.dose, timing: 'any' },
          };
        } else if (brain.facts[fKey]) {
          delete brain.facts[fKey];
        }
      }
      st.coachBrain = brain;
      saveUserState(uid, st);
      trackServerEvent('server_nutrition_daily_supplement_save', {
        userId: uid,
        path: pathname,
        props: {
          count: cleanItems.length,
          activeCount: cleanItems.filter((s) => s.active).length,
          reminderCount: cleanItems.filter((s) => s.active && s.dailyReminder).length,
        },
      });
      return sendJson(
        res,
        200,
        {
          ok: true,
          customDailySupplements: cleanItems,
          dashboard: buildNutritionDashboardForDate(
            dateYmd,
            body.extraKj || 0,
            body.extraMin || 0,
            Boolean(body.includePlanned)
          ),
          coachBrain: st.coachBrain,
        },
        allowOrigin
      );
    }

    if (req.method === 'PUT' && pathname === '/api/nutrition/fuel-pantry') {
      const body = await readJsonBody<{ items?: unknown }>(req);
      if (!Array.isArray(body.items)) {
        return sendJson(res, 400, { error: '无效的补给柜数据' }, allowOrigin);
      }
      const cleanItems = sanitizeFuelPantry(body.items);
      const st = getUserState(uid);
      st.customFuelPantry = cleanItems;
      const todayYmd = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
      const committed = commitGlobalMemoryOps({
        brain: ensureCoachBrain(st.coachBrain, st.coachMemory),
        legacyMemory: st.coachMemory,
        ops: buildFuelPantryPluginMemoryOps(cleanItems),
        todayYmd,
      });
      st.coachBrain = committed.brain;
      saveUserState(uid, st);
      trackServerEvent('server_nutrition_fuel_pantry_save', {
        userId: uid,
        path: pathname,
        props: {
          count: cleanItems.length,
          inStockCount: cleanItems.filter((p) => p.inStock).length,
          hasCaffeine: cleanItems.some((p) => p.inStock && p.caffeineMg > 0),
        },
      });
      return sendJson(
        res,
        200,
        { ok: true, customFuelPantry: cleanItems, coachBrain: st.coachBrain },
        allowOrigin
      );
    }

    if (req.method === 'POST' && pathname === '/api/nutrition/meals') {
      const body = await readJsonBody<{
        date?: string;
        slot?: MealSlot;
        rawText?: string;
        structuredItems?: FoodItemEstimate[];
        aiNote?: string;
        extraKj?: number;
        extraMin?: number;
        includePlanned?: boolean;
        locale?: 'zh' | 'en';
      }>(req);
      const locale = resolveRequestLocale(req, parsedUrl, body);
      const isEn = locale === 'en';
      const rawText = String(body.rawText || '').trim();
      if (!rawText) return sendJson(res, 400, { error: isEn ? 'Please enter what you ate' : '请输入你吃了什么' }, allowOrigin);
      const todayYmd = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
      const dateYmd = body.date || todayYmd;
      const slot: MealSlot = body.slot || 'lunch';

      const st = getUserState(uid);
      const isPro = st.profile.membership === 'pro' || st.profile.membership === 'pro_race';

      // Fast deterministic path for structured exact entries (e.g. Multi-Gel Mix 1-tap log)
      if (Array.isArray(body.structuredItems) && body.structuredItems.length > 0) {
        const cleanItems: FoodItemEstimate[] = body.structuredItems
          .slice(0, 20)
          .map((raw) => {
            const name = String(raw?.name || '').trim().slice(0, 40);
            if (!name) return null;
            const carbG = Math.max(0, Math.min(500, Math.round((Number(raw?.carbG) || 0) * 10) / 10));
            const proteinG = Math.max(0, Math.min(300, Math.round((Number(raw?.proteinG) || 0) * 10) / 10));
            const fatG = Math.max(0, Math.min(200, Math.round((Number(raw?.fatG) || 0) * 10) / 10));
            const rawKcal = Number(raw?.kcal);
            const kcal =
              Number.isFinite(rawKcal) && rawKcal >= 0
                ? Math.min(3000, Math.round(rawKcal))
                : Math.round(carbG * 4 + proteinG * 4 + fatG * 9);
            return {
              name,
              portion: String(raw?.portion || (isEn ? '1 srv' : '1份')).trim().slice(0, 20),
              kcal,
              carbG,
              proteinG,
              fatG,
              source: 'custom' as const,
            };
          })
          .filter((x): x is NonNullable<typeof x> => x !== null);

        if (cleanItems.length === 0) {
          return sendJson(res, 400, { error: isEn ? 'No valid items provided' : '无有效补给明细' }, allowOrigin);
        }

        const entry: MealLogEntry = {
          id: `meal_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          date: dateYmd,
          slot,
          rawText: rawText.slice(0, 120),
          items: cleanItems,
          totalKcal: cleanItems.reduce((s, i) => s + i.kcal, 0),
          carbG: Math.round(cleanItems.reduce((s, i) => s + i.carbG, 0) * 10) / 10,
          proteinG: Math.round(cleanItems.reduce((s, i) => s + i.proteinG, 0) * 10) / 10,
          fatG: Math.round(cleanItems.reduce((s, i) => s + i.fatG, 0) * 10) / 10,
          aiNote: String(body.aiNote || '').trim().slice(0, 140) || undefined,
          createdAt: new Date().toISOString(),
        };
        if (!st.nutritionLogs) st.nutritionLogs = {};
        if (!st.nutritionLogs[dateYmd]) st.nutritionLogs[dateYmd] = [];
        st.nutritionLogs[dateYmd].unshift(entry);
        saveUserState(uid, st);

        trackServerEvent('server_nutrition_meal_log', {
          userId: uid,
          path: pathname,
          props: {
            slot,
            customMatchedCount: cleanItems.length,
            itemCount: cleanItems.length,
            totalKcal: entry.totalKcal,
            structured: true,
            isPro,
          },
        });
        return sendJson(
          res,
          200,
          {
            ok: true,
            meal: entry,
            dashboard: buildNutritionDashboardForDate(
              dateYmd,
              body.extraKj || 0,
              body.extraMin || 0,
              Boolean(body.includePlanned)
            ),
          },
          allowOrigin
        );
      }

      // Priority 1: Resolve against user's saved custom foods/combos first (exact, instant, 0 tokens).
      // All logged-in riders (Free & Pro, zh & en) use AI macro parsing backed by SQLite + LRU cache;
      // Free accounts have a generous daily live-LLM miss cap (25/day) before falling back to per-100g dict.
      const FREE_DAILY_AI_MEAL_LIMIT = 25;
      const usedLiveMealParsesToday =
        st.mealParseQuota?.date === todayYmd ? Number(st.mealParseQuota.usedToday) || 0 : 0;
      const allowLiveLlm = isPro || usedLiveMealParsesToday < FREE_DAILY_AI_MEAL_LIMIT;

      const fallbackComboSave = detectSaveComboIntent(rawText);
      const cleanedForMatch = allowLiveLlm
        ? rawText
        : fallbackComboSave.wantsSave
          ? stripSaveComboCommand(rawText) || rawText
          : rawText;
      // Fold the rider's on-bike fuel pantry (gels / drink mix / bars) into the match library so
      // chips like "1根等渗胶" resolve deterministically with the exact macros from the cabinet.
      const customFoodNameSet = new Set(
        (st.customFoods || []).map((f) => String(f.name || '').trim().toLowerCase())
      );
      const pantryAsFoods: CustomFoodItem[] = (st.customFuelPantry || [])
        .filter((p) => p && p.name && !customFoodNameSet.has(p.name.trim().toLowerCase()))
        .map((p) => ({
          id: `pantry_${p.id}`,
          name: p.name.trim(),
          unit: p.kind === 'drink_mix' ? (isEn ? 'scoop' : '份') : isEn ? (p.kind === 'solid_bar' ? 'bar' : 'gel') : '根',
          kcal: Math.max(0, Number(p.kcal) || Math.round((Number(p.carbG) || 0) * 4)),
          carbG: Math.max(0, Number(p.carbG) || 0),
          proteinG: 0,
          fatG: 0,
          updatedAt: new Date(0).toISOString(),
        }));
      const { matchedItems, unmatchedClauses, matchedCustomFoods } = matchCustomFoodsFromMealText(
        cleanedForMatch,
        [...(st.customFoods || []), ...pantryAsFoods]
      );

      let restItems: typeof matchedItems = [];
      let aiNote = '';
      let aiParsedLive = false;
      let mealParseCached = false;
      let llmMicroLogs: ReturnType<typeof buildMicronutrientEntriesFromLlmLogs> = null;
      let llmSaveCustomFood: Awaited<ReturnType<typeof parseMealWithAi>>['saveCustomFood'] = null;

      if (unmatchedClauses.length > 0) {
        const restText = unmatchedClauses.join(isEn ? ', ' : '、');
        const parsed = await parseMealWithAi(restText, slot, locale, st.customFoods || [], {
          allowLiveLlm,
        });
        aiParsedLive = parsed.live;
        mealParseCached = Boolean(parsed.cached);
        restItems = parsed.items;
        if (parsed.live && !parsed.cached && !isPro) {
          st.mealParseQuota = { date: todayYmd, usedToday: usedLiveMealParsesToday + 1 };
        }
        if (parsed.live && parsed.micronutrients.length > 0) {
          llmMicroLogs = buildMicronutrientEntriesFromLlmLogs({
            logs: parsed.micronutrients,
            todayYmd: dateYmd,
            message: rawText,
            locale,
            source: 'tap',
          });
        }
        if (parsed.live && parsed.saveCustomFood) {
          llmSaveCustomFood = parsed.saveCustomFood;
        }
        aiNote =
          matchedItems.length > 0
            ? isEn
              ? `Matched ${matchedItems.length} item(s) from your saved foods${parsed.aiNote ? `; ${parsed.aiNote}` : ''}`
              : `已优先按你的自定义食物表匹配 ${matchedItems.length} 项${parsed.aiNote ? `；${parsed.aiNote}` : ''}`
            : parsed.aiNote;
      } else {
        aiNote = isEn
          ? `All ${matchedItems.length} item(s) matched from your saved foods`
          : `已全部从你的自定义食物表精准匹配（${matchedItems.length} 项）`;
      }

      // Micronutrients: LLM-first when live AI parsed; regex detector strictly as offline / Free fallback
      const linkedFromCustom: CustomFoodLinkedMicro[] = sanitizeLinkedMicros(
        matchedCustomFoods.flatMap((cf) => cf.linkedMicronutrients || [])
      );
      const parsedMealMicro = aiParsedLive
        ? llmMicroLogs
        : detectAndParseMicronutrientLog({
            message: `吃了 ${cleanedForMatch}`,
            todayYmd: dateYmd,
            locale,
          });
      const combinedMicroEntries: MicronutrientLogEntry[] = [
        ...(parsedMealMicro?.entries || []),
        ...buildMicroEntriesFromLinked(linkedFromCustom, dateYmd, locale, 'tap'),
      ];
      const dedupMicroByKey = new Map<MicronutrientKey, MicronutrientLogEntry>();
      for (const me of combinedMicroEntries) {
        if (!dedupMicroByKey.has(me.key)) dedupMicroByKey.set(me.key, me);
      }
      const triggeredMicroEntries = Array.from(dedupMicroByKey.values());
      if (triggeredMicroEntries.length > 0) {
        upsertMicronutrientEntries(uid, dateYmd, triggeredMicroEntries);
        st.micronutrientLogs = getUserState(uid).micronutrientLogs;
        const microSummary = triggeredMicroEntries.map((m) => `${m.label} ${m.amountText}`).join(' · ');
        aiNote = aiNote
          ? `${aiNote}${isEn ? ` · Linked: ${microSummary}` : ` · 已联动微量元素：${microSummary}`}`
          : isEn
            ? `Linked micronutrients: ${microSummary}`
            : `已联动微量元素：${microSummary}`;
      }

      const items = [...matchedItems, ...restItems];
      // Auto-save combo/custom food: LLM-first when live AI parsed; regex fallback when offline/Free
      const shouldSaveCombo = aiParsedLive
        ? Boolean(llmSaveCustomFood)
        : fallbackComboSave.wantsSave && (items.length > 0 || triggeredMicroEntries.length > 0);
      if (shouldSaveCombo) {
        const totalKcal = items.reduce((s, i) => s + i.kcal, 0);
        const totalCarb = items.reduce((s, i) => s + i.carbG, 0);
        const totalProtein = items.reduce((s, i) => s + i.proteinG, 0);
        const totalFat = items.reduce((s, i) => s + i.fatG, 0);
        const mergedSaveLinked = sanitizeLinkedMicros([
          ...(llmSaveCustomFood?.linkedMicronutrients || []),
          ...triggeredMicroEntries.map((m) => ({ key: m.key, amountText: m.amountText })),
        ]);
        const comboName =
          (llmSaveCustomFood?.name || fallbackComboSave.customName || '').trim() ||
          composeComboFoodName(items, mergedSaveLinked, locale);
        upsertCustomFoodInState(st, {
          name: comboName,
          unit: llmSaveCustomFood?.unit || (isEn ? 'set' : '份'),
          kcal: llmSaveCustomFood?.kcal !== undefined ? llmSaveCustomFood.kcal : totalKcal,
          carbG: llmSaveCustomFood?.carbG !== undefined ? llmSaveCustomFood.carbG : totalCarb,
          proteinG: llmSaveCustomFood?.proteinG !== undefined ? llmSaveCustomFood.proteinG : totalProtein,
          fatG: llmSaveCustomFood?.fatG !== undefined ? llmSaveCustomFood.fatG : totalFat,
          linkedMicronutrients: mergedSaveLinked,
        });
        aiNote = `${aiNote ? `${aiNote} · ` : ''}${isEn ? `Saved "${comboName}"` : `已存套餐「${comboName}」`}`;
      }
      const entry: MealLogEntry = {
        id: `meal_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        date: dateYmd,
        slot,
        rawText,
        items,
        totalKcal: items.reduce((s, i) => s + i.kcal, 0),
        carbG: items.reduce((s, i) => s + i.carbG, 0),
        proteinG: items.reduce((s, i) => s + i.proteinG, 0),
        fatG: items.reduce((s, i) => s + i.fatG, 0),
        aiNote,
        createdAt: new Date().toISOString(),
      };

      if (items.length > 0 || triggeredMicroEntries.length === 0) {
        if (!st.nutritionLogs) st.nutritionLogs = {};
        if (!st.nutritionLogs[dateYmd]) st.nutritionLogs[dateYmd] = [];
        st.nutritionLogs[dateYmd].unshift(entry);
      }
      // Plugin: Nutrition -> write cross-day micronutrient & glycogen insights back to global Coach Brain
      const nutrDashboardNow = buildNutritionDashboardForDate(
        dateYmd,
        body.extraKj || 0,
        body.extraMin || 0,
        Boolean(body.includePlanned)
      );
      const nutrDossier = buildAthleteDossier({
        activities: st.activities,
        wellnessRecent: st.wellnessRecent,
        strengthActivities: st.strengthActivities,
        ftp: st.profile.ftp,
        weightKg: st.profile.weightKg,
        todayYmd: dateYmd,
        coachMemory: st.coachMemory,
        coachBrain: st.coachBrain,
      });
      const nutrOps = buildNutritionPluginMemoryOps({
        todayYmd: dateYmd,
        weightKg: st.profile.weightKg,
        gender: st.profile.gender,
        activities: st.activities,
        nutritionLogs: st.nutritionLogs,
        todayDashboard: nutrDashboardNow,
        dossier: nutrDossier,
      });
      if (nutrOps.length > 0) {
        const committed = commitGlobalMemoryOps({
          brain: ensureCoachBrain(st.coachBrain, st.coachMemory),
          legacyMemory: st.coachMemory,
          ops: nutrOps,
          todayYmd: dateYmd,
        });
        st.coachBrain = committed.brain;
      }
      saveUserState(uid, st);

      trackServerEvent('server_nutrition_meal_log', {
        userId: uid,
        path: pathname,
        props: {
          slot,
          customMatchedCount: matchedItems.length,
          itemCount: items.length,
          totalKcal: entry.totalKcal,
          isPro,
          aiParsedLive,
          mealParseCached,
        },
      });

      return sendJson(
        res,
        200,
        {
          ok: true,
          meal: entry,
          dashboard: buildNutritionDashboardForDate(
            dateYmd,
            body.extraKj || 0,
            body.extraMin || 0,
            Boolean(body.includePlanned)
          ),
        },
        allowOrigin
      );
    }

    if (req.method === 'DELETE' && pathname === '/api/nutrition/meals') {
      const body = await readJsonBody<{
        date?: string;
        mealId?: string;
        extraKj?: number;
        extraMin?: number;
        includePlanned?: boolean;
      }>(req);
      const todayYmd = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
      const dateYmd = body.date || todayYmd;
      const st = getUserState(uid);
      if (st.nutritionLogs?.[dateYmd] && body.mealId) {
        st.nutritionLogs[dateYmd] = st.nutritionLogs[dateYmd].filter((m) => m.id !== body.mealId);
        saveUserState(uid, st);
      }
      trackServerEvent('server_nutrition_meal_delete', {
        userId: uid,
        path: pathname,
        props: { date: dateYmd },
      });
      return sendJson(
        res,
        200,
        {
          ok: true,
          dashboard: buildNutritionDashboardForDate(
            dateYmd,
            body.extraKj || 0,
            body.extraMin || 0,
            Boolean(body.includePlanned)
          ),
        },
        allowOrigin
      );
    }

    if (req.method === 'POST' && pathname === '/api/nutrition/ai-advice') {
      const body = await readJsonBody<{
        date?: string;
        question?: string;
        extraKj?: number;
        extraMin?: number;
        includePlanned?: boolean;
        locale?: 'zh' | 'en';
      }>(req);
      const locale = resolveRequestLocale(req, parsedUrl, body);
      const todayYmd = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
      const dateYmd = body.date || todayYmd;
      const st = getUserState(uid);
      const isPro = st.profile.membership === 'pro' || st.profile.membership === 'pro_race';
      if (!isPro) {
        return sendJson(
          res,
          403,
          { error: '随餐营养顾问为 Pro 会员专属功能，请先升级 Pro 解锁', code: 'PRO_REQUIRED' },
          allowOrigin
        );
      }
      const startedAt = Date.now();
      // Track A: Extract & immediately commit deterministic dietary preferences / intolerances / weight goals
      // BEFORE generating advice so even this very first reply honors what the rider just shared!
      const memorySavedSummaries: string[] = [];
      let brainDirty = false;
      const preDet = body.question?.trim()
        ? extractDeterministicMemoryOps({
            userMessage: body.question.trim(),
            todayYmd: dateYmd,
            existingStrengthDays: st.coachMemory?.strengthDays,
            sourcePlugin: 'plugin:nutrition',
          })
        : { ops: [], legacyPatch: {} };
      if (preDet.ops.length > 0) {
        const committedPre = commitGlobalMemoryOps({
          brain: ensureCoachBrain(st.coachBrain, st.coachMemory),
          legacyMemory: st.coachMemory,
          ops: preDet.ops,
          todayYmd: dateYmd,
        });
        st.coachBrain = committedPre.brain;
        if (Object.keys(committedPre.legacyPatch).length > 0) {
          st.coachMemory = {
            ...getDefaultCoachMemory(),
            ...(st.coachMemory || {}),
            ...committedPre.legacyPatch,
            updatedAt: new Date().toISOString(),
          };
        }
        memorySavedSummaries.push(
          ...(locale === 'en' ? committedPre.savedSummariesEn : committedPre.savedSummariesZh)
        );
        brainDirty = true;
      }

      let dashboard = buildNutritionDashboardForDate(
        dateYmd,
        body.extraKj || 0,
        body.extraMin || 0,
        Boolean(body.includePlanned)
      );
      const [yy, mm, dd] = dateYmd.split('-').map(Number);
      const nextDayYmd = new Date(Date.UTC(yy || 2026, (mm || 1) - 1, (dd || 1) + 1)).toISOString().slice(0, 10);
      const appliedPlanForNext = st.activePlan?.appliedToCalendar === true ? st.activePlan : null;
      const nextPlanned =
        appliedPlanForNext?.days.find((d) => d.date === nextDayYmd && d.dayType !== 'rest') || null;
      const nextScheduled = (st.scheduledWorkouts || []).find(
        (s) => s && s.date === nextDayYmd && s.status !== 'skipped'
      );
      const tomorrowWorkoutSummary = nextPlanned
        ? `「${nextPlanned.title}」（${
            nextPlanned.dayType === 'quality'
              ? '质量课'
              : nextPlanned.dayType === 'long'
                ? '长距离耐力'
                : '有氧训练'
          }，预计 ${nextPlanned.nutrition.trainingKj} kJ）`
        : nextScheduled
          ? `「${nextScheduled.title}」（${Math.round(
              (nextScheduled.workout?.duration_seconds || 3600) / 60
            )} 分钟，${Math.round((nextScheduled.workout?.normalized_power_pct || 0.7) * 100)}% FTP）`
          : null;

      const advice = await generateNutritionAiAdvice({
        dashboard,
        weightKg: st.profile.weightKg,
        ftp: st.profile.ftp,
        gender: st.profile.gender,
        question: body.question,
        tomorrowWorkoutSummary,
        coachMemory: { ...getDefaultCoachMemory(), ...(st.coachMemory || {}) },
        coachBrain: st.coachBrain,
        customFuelPantry: st.customFuelPantry,
        activities: st.activities,
        wellnessRecent: st.wellnessRecent,
        nutritionLogs: st.nutritionLogs,
        micronutrientLogs: st.micronutrientLogs,
        locale,
      });

      if (advice.updatedFuelPantry) {
        st.customFuelPantry = advice.updatedFuelPantry;
        brainDirty = true;
      }
      if (advice.toolCallsUsed?.length) {
        trackServerEvent('server_coach_tool_fuel_pantry', {
          userId: uid,
          path: pathname,
          props: { surface: 'nutrition_advice', tools: advice.toolCallsUsed },
        });
      }

      // Track B: Commit any long-tail dietary preference extracted by the LLM into the ONE Global Coach Brain!
      if (advice.memoryOps && advice.memoryOps.length > 0) {
        const committedLlm = commitGlobalMemoryOps({
          brain: ensureCoachBrain(st.coachBrain, st.coachMemory),
          legacyMemory: st.coachMemory,
          ops: advice.memoryOps,
          todayYmd: dateYmd,
        });
        st.coachBrain = committedLlm.brain;
        memorySavedSummaries.push(
          ...(locale === 'en' ? committedLlm.savedSummariesEn : committedLlm.savedSummariesZh)
        );
        brainDirty = true;
      }

      if (brainDirty) {
        saveUserState(uid, st);
        dashboard = buildNutritionDashboardForDate(
          dateYmd,
          body.extraKj || 0,
          body.extraMin || 0,
          Boolean(body.includePlanned)
        );
      }

      const uniqueSavedSummaries = Array.from(new Set(memorySavedSummaries.filter(Boolean)));
      trackServerEvent('server_ai_nutrition_advice', {
        userId: uid,
        path: pathname,
        durationMs: Date.now() - startedAt,
        props: {
          hasQuestion: Boolean(body.question?.trim()),
          hasCompletedRide: dashboard.dayActivities.length > 0,
          live: advice.live,
          memorySavedCount: uniqueSavedSummaries.length,
        },
      });
      return sendJson(
        res,
        200,
        {
          ok: true,
          advice: advice.text,
          dashboard,
          memorySavedSummaries: uniqueSavedSummaries,
          ...(advice.updatedFuelPantry ? { customFuelPantry: st.customFuelPantry } : {}),
          ...(brainDirty ? { coachBrain: st.coachBrain } : {}),
        },
        allowOrigin
      );
    }

    if (req.method === 'POST' && pathname === '/api/nutrition/gap-fill') {
      const body = await readJsonBody<{
        date?: string;
        extraKj?: number;
        extraMin?: number;
        includePlanned?: boolean;
        localHour?: number;
        localMinute?: number;
      }>(req);
      const nowChina = new Date(Date.now() + 8 * 3600_000);
      const todayYmd = nowChina.toISOString().slice(0, 10);
      const dateYmd = body.date || todayYmd;
      const localHour =
        typeof body.localHour === 'number' && Number.isFinite(body.localHour)
          ? Math.max(0, Math.min(23, Math.floor(body.localHour)))
          : nowChina.getUTCHours();
      const localMinute =
        typeof body.localMinute === 'number' && Number.isFinite(body.localMinute)
          ? Math.max(0, Math.min(59, Math.floor(body.localMinute)))
          : nowChina.getUTCMinutes();
      const st = getUserState(uid);
      const dashboard = buildNutritionDashboardForDate(
        dateYmd,
        body.extraKj || 0,
        body.extraMin || 0,
        Boolean(body.includePlanned)
      );
      const plan = suggestGapFillMeals({
        remaining: dashboard.remaining,
        customFoods: st.customFoods || [],
        goal: st.nutritionGoal || 'maintain',
        localHour,
        localMinute,
        isToday: dateYmd === todayYmd,
        hasDinnerLogged: (dashboard.meals || []).some((m) => m.slot === 'dinner' && m.totalKcal > 0),
        tomorrowWorkoutTitle: dashboard.tomorrowWorkoutTitle,
      });
      return sendJson(res, 200, { ok: true, plan }, allowOrigin);
    }

    if (req.method === 'GET' && pathname === '/api/nutrition/race-carb') {
      const st = getUserState(uid);
      const durMin = Number(parsedUrl.searchParams.get('durationMin') || '90');
      const gelCarbG = Number(parsedUrl.searchParams.get('gelCarbG') || '30');
      const plan = buildRaceCarbLoadPlan({
        weightKg: st.profile.weightKg,
        raceDurationMin: Number.isFinite(durMin) ? durMin : 90,
        gelCarbEachG: Number.isFinite(gelCarbG) ? gelCarbG : 30,
      });
      return sendJson(res, 200, { ok: true, plan }, allowOrigin);
    }


  })();
  return res.writableEnded;
}
