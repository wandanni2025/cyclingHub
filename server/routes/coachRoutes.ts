/**
 * Coach Brain/Memory, 30s Onboarding Takeover, Today Coach, Voice ASR, Fatigue Downgrade & Progress Compare Routes.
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
import { resolveCalendarDay } from '../coach/calendarDay.ts';
import { syncIcuWellnessRecent } from '../services/overseasRelay.ts';
import {
  buildMemoryOpFromCoachNote,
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


export async function handleCoachRoutes(ctx: AuthedApiRequestContext): Promise<boolean> {
  const { req, res, parsedUrl, pathname, allowOrigin, authUser, uid, buildNutritionDashboardForDate } = ctx;
  void parsedUrl;
  await (async () => {
    // ── Today AI Coach, Persistent Coach Memory & Progress Compare ─
    if (req.method === 'GET' && pathname === '/api/coach/memory') {
      const st = getUserState(uid);
      return sendJson(
        res,
        200,
        { ok: true, coachMemory: { ...getDefaultCoachMemory(), ...(st.coachMemory || {}) } },
        allowOrigin
      );
    }

    if (req.method === 'PUT' && pathname === '/api/coach/memory') {
      const body = await readJsonBody<any>(req);
      const st = getUserState(uid);
      const prev = { ...getDefaultCoachMemory(), ...(st.coachMemory || {}) };
      const next = {
        ...prev,
        ...(body.workSchedule ? { workSchedule: body.workSchedule } : {}),
        ...(body.outdoorStyle ? { outdoorStyle: body.outdoorStyle } : {}),
        ...(body.taperPreference ? { taperPreference: body.taperPreference } : {}),
        ...(typeof body.minHardIntervalHours === 'number'
          ? { minHardIntervalHours: Math.max(24, Math.min(96, Math.round(body.minHardIntervalHours))) }
          : {}),
        ...(Array.isArray(body.strengthDays)
          ? {
              strengthDays: Array.from(
                new Set(body.strengthDays.map(Number).filter((d: number) => Number.isInteger(d) && d >= 1 && d <= 7))
              ).sort((a: any, b: any) => a - b) as number[],
            }
          : {}),
        ...(typeof body.allowTwoRidesPerDay === 'boolean' ? { allowTwoRidesPerDay: body.allowTwoRidesPerDay } : {}),
        ...(typeof body.cycleSensitive === 'boolean' ? { cycleSensitive: body.cycleSensitive } : {}),
        ...(typeof body.customNotes === 'string' ? { customNotes: body.customNotes.trim().slice(0, 300) } : {}),
        updatedAt: new Date().toISOString(),
      };
      st.coachMemory = next;
      saveUserState(uid, st);
      trackServerEvent('server_coach_memory_save', { userId: uid, path: pathname });
      return sendJson(res, 200, { ok: true, coachMemory: next }, allowOrigin);
    }

    if (req.method === 'PUT' && pathname === '/api/coach/wellness') {
      const body = await readJsonBody<{
        date?: string;
        sleepHours?: number | null;
        hrv?: number | null;
        restingHr?: number | null;
      }>(req);
      const todayCn = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
      const dateYmd =
        typeof body.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.date.trim())
          ? body.date.trim()
          : todayCn;
      const clampOpt = (v: unknown, min: number, max: number, round10 = false): number | null | undefined => {
        if (v === undefined) return undefined;
        if (v === null || v === '') return null;
        const n = Number(v);
        if (!Number.isFinite(n)) return undefined;
        const clamped = Math.max(min, Math.min(max, n));
        return round10 ? Math.round(clamped * 10) / 10 : Math.round(clamped);
      };
      const sleepHours = clampOpt(body.sleepHours, 0.5, 20, true);
      const hrv = clampOpt(body.hrv, 5, 300);
      const restingHr = clampOpt(body.restingHr, 25, 160);

      const st = getUserState(uid);
      const list = Array.isArray(st.wellnessRecent) ? [...st.wellnessRecent] : [];
      const idx = list.findIndex((x) => x && x.date === dateYmd);
      const base = idx >= 0 ? list[idx] : { date: dateYmd };
      const merged = {
        ...base,
        date: dateYmd,
        ...(sleepHours !== undefined ? { sleepHours } : {}),
        ...(hrv !== undefined ? { hrv } : {}),
        ...(restingHr !== undefined ? { restingHr } : {}),
      };
      if (idx >= 0) list[idx] = merged;
      else list.push(merged);
      st.wellnessRecent = list
        .filter((x) => Boolean(x && x.date))
        .sort((a, b) => a.date.localeCompare(b.date))
        .slice(-30);
      saveUserState(uid, st);
      trackServerEvent('server_wellness_manual_save', {
        userId: uid,
        path: pathname,
        props: {
          hasSleep: typeof merged.sleepHours === 'number',
          hasHrv: typeof merged.hrv === 'number',
          hasRhr: typeof merged.restingHr === 'number',
        },
      });
      return sendJson(
        res,
        200,
        { ok: true, wellnessRecent: st.wellnessRecent.slice(-14) },
        allowOrigin
      );
    }

    if (req.method === 'POST' && pathname === '/api/coach/wellness/sync') {
      const result = await syncIcuWellnessRecent(uid, 30);
      return sendJson(
        res,
        200,
        {
          ok: true,
          synced: result.synced,
          biometricCount: result.biometricCount,
          wellnessRecent: result.wellnessRecent,
        },
        allowOrigin
      );
    }

    if (req.method === 'POST' && pathname === '/api/coach/onboarding-takeover') {
      const body = await readJsonBody<{
        focus?: CoachOnboardingFocus | 'dismiss';
        locale?: 'zh' | 'en';
      }>(req);
      const locale = resolveRequestLocale(req, parsedUrl, body);
      const isEn = locale === 'en';
      const valid = new Set(['boost_ftp', 'watts_safe_fat_loss', 'race_prep', 'dismiss']);
      if (!body.focus || !valid.has(body.focus)) {
        return sendJson(res, 400, { error: isEn ? 'Invalid onboarding focus' : '无效的目标选项' }, allowOrigin);
      }
      const st = getUserState(uid);
      const todayYmd = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
      const tomorrowYmd = addDaysYmd(todayYmd, 1);
      const brain = ensureCoachBrain(st.coachBrain, st.coachMemory);
      brain.onboardingTakeoverDone = true;
      brain.initialIcebreakerSeen = true;

      if (body.focus === 'dismiss') {
        st.coachBrain = brain;
        saveUserState(uid, st);
        trackServerEvent('server_coach_onboarding_takeover', {
          userId: uid,
          path: pathname,
          props: { focus: 'dismiss' },
        });
        return sendJson(res, 200, { ok: true, focus: 'dismiss', coachBrain: st.coachBrain }, allowOrigin);
      }

      const safeW = Math.max(40, Math.min(120, st.profile.weightKg || 65));
      const lossKg = safeW >= 72 ? 3 : 2;
      const targetWeightKg = Math.max(40, Math.round((safeW - lossKg) * 10) / 10);
      const ops: CoachMemoryOp[] = [];
      let replyText = '';
      let recommendedWorkout: Workout | null = null;
      const onboardingBlueprint = buildPersonalWeekHabitBlueprint({
        todayYmd,
        activities: st.activities || [],
        strengthActivities: st.strengthActivities || [],
        coachBrain: brain,
        coachMemory: st.coachMemory || null,
      });
      const tomOnboardingElig = evaluateDayIntensityEligibility({
        targetDateYmd: tomorrowYmd,
        todayYmd,
        activities: st.activities || [],
        scheduledWorkouts: st.scheduledWorkouts || [],
        activePlan: st.activePlan || null,
        blueprint: onboardingBlueprint,
      });
      const tomHabitMin = resolveHabitTargetDurationMin(onboardingBlueprint, tomorrowYmd);
      const isTomHabitRest = Boolean(onboardingBlueprint.days[getIsoWeekday(tomorrowYmd)]?.isHabitualRest);

      if (body.focus === 'boost_ftp') {
        st.nutritionGoal = 'maintain';
        st.customDeficitKcal = null;
        st.dynamicDeficitProtectQuality = true;
        ops.push({
          op: 'upsert_fact',
          key: 'goal.primary_focus',
          category: 'goal',
          summaryZh: '当前 4 周主攻：涨 FTP 与阈值持续输出（维持期 0 缺口保恢复与瓦数）',
          summaryEn: '4-week focus: Boost FTP & threshold durability (0-deficit maintenance fueling)',
          structuredValue: { focus: 'boost_ftp' },
          confidence: 'confirmed',
          sourcePlugin: 'coach:onboarding',
        });
        if (!tomOnboardingElig.allowHighIntensity) {
          recommendedWorkout = isTomHabitRest
            ? null
            : buildPureSteadyZ2Workout({
                durationMin: tomHabitMin,
                isPostQuality: true,
                locale,
              });
          replyText = isEn
            ? `All set! Your next 4 weeks are focused on raising FTP and threshold endurance with balanced maintenance fueling. Since you just completed heavy training load, ${
                isTomHabitRest
                  ? 'keep tomorrow as your habitual rest day and hit your next threshold workout fresh after 48h recovery!'
                  : `start tomorrow with a ${tomHabitMin}m steady low-Z2 aerobic ride before hitting your next threshold session after 48h recovery.`
              }`
            : `设好了！接下来 4 周我们主攻提升 FTP 与阈值耐力，日常饮食已调成「热量平衡」保恢复。看到你刚完成高负荷训练，${
                isTomHabitRest
                  ? '明天先按你的习惯彻底休息回血，等恢复满 48 小时后再上重点阈值课！'
                  : `明天不宜连上强度，先给你配了一节贴合你日常习惯时长的 ${tomHabitMin} 分钟低强度稳态有氧过渡，恢复满 48 小时后再上重点阈值课。`
              }`;
        } else {
          recommendedWorkout = buildStructuredWorkoutFromTitleSpec({
            rawTitle: isEn ? 'Sweet Spot & Threshold 3×12m' : '甜区阈值推进 3×12分',
            durationMin: tomHabitMin,
            focus: 'sweetspot',
          });
          replyText = isEn
            ? `All set! Your next 4 weeks are focused on raising FTP and threshold endurance with balanced calories. Here is a ${tomHabitMin}m 3×12m sweet-spot & threshold session matched to your habitual ride duration.`
            : `设好了！接下来 4 周我们主攻提升 FTP 与阈值耐力，日常饮食已调成「热量平衡」来保证训练恢复。按你平时的骑行时长习惯配了一节 ${tomHabitMin} 分钟「甜区阈值推进 3×12分」，点下面按钮就能排进明天日历。`;
        }
      } else if (body.focus === 'watts_safe_fat_loss') {
        st.nutritionGoal = 'fat_loss';
        st.customDeficitKcal = null; // standard -350 kcal
        st.dynamicDeficitProtectQuality = true;
        ops.push(
          {
            op: 'upsert_fact',
            key: 'goal.primary_focus',
            category: 'goal',
            summaryZh: `当前 4 周主攻：保功率科学减重 ${lossKg}kg（休息/轻松日 -350 kcal 高蛋白低碳刷脂，质量课 0 缺口满碳保瓦）`,
            summaryEn: `4-week focus: Drop ${lossKg}kg without losing watts (-350 kcal on rest/easy days, 0 deficit on quality days)`,
            structuredValue: { focus: 'watts_safe_fat_loss', lossKg },
            confidence: 'confirmed',
            sourcePlugin: 'coach:onboarding',
          },
          {
            op: 'upsert_fact',
            key: 'goal.weight_target',
            category: 'goal',
            summaryZh: `阶段体重目标：${targetWeightKg} kg（保住 FTP 瓦数推高功重比）`,
            summaryEn: `Stage weight target: ${targetWeightKg} kg (preserve FTP watts)`,
            structuredValue: { targetWeightKg },
            confidence: 'confirmed',
            sourcePlugin: 'coach:onboarding',
          }
        );
        recommendedWorkout = isTomHabitRest
          ? null
          : buildPureSteadyZ2Workout({
              durationMin: tomHabitMin,
              isPostQuality: !tomOnboardingElig.allowHighIntensity,
              locale,
            });
        replyText = isEn
          ? `All set! Periodized Fat Loss is now active (target ${targetWeightKg} kg): rest & easy days run a gentle 350 kcal high-protein deficit, while hard interval days automatically restore full carbs so your power stays strong. Just tell me what you ate in one sentence anytime!`
          : `设好了！已帮你开启「保功率减重」（阶段目标 ${targetWeightKg} kg）：休息日和轻松骑行日每天少吃约 350 千卡、提高蛋白温和减脂；遇到高强度训练日自动补足碳水，不饿掉功率。平时吃完饭在下面随口说一句就能记下来。`;
      } else {
        st.nutritionGoal = 'performance';
        st.customDeficitKcal = null;
        st.dynamicDeficitProtectQuality = true;
        ops.push({
          op: 'upsert_fact',
          key: 'goal.primary_focus',
          category: 'goal',
          summaryZh: '当前主攻：赛事备战与长距离抗衰减（备赛充碳恢复优先，重视骑中补给）',
          summaryEn: 'Primary focus: Race preparation & long-ride durability (performance fueling priority)',
          structuredValue: { focus: 'race_prep' },
          confidence: 'confirmed',
          sourcePlugin: 'coach:onboarding',
        });
        replyText = isEn
          ? `All set! Nutrition is switched to Performance Fueling so glycogen and recovery stay topped up for endurance and race prep. Tap below anytime to enter your event date or upload a course GPX to build your training calendar.`
          : `设好了！饮食已调成「备赛充碳与恢复优先」，接下来重点帮你提升长距离耐力与赛前状态。点下面按钮填一下比赛日期或上传赛段路书（GPX），就能直接生成备赛课表。`;
      }

      const committed = commitGlobalMemoryOps({
        brain,
        legacyMemory: st.coachMemory,
        ops,
        todayYmd,
      });
      committed.brain.onboardingTakeoverDone = true;
      committed.brain.initialIcebreakerSeen = true;
      st.coachBrain = committed.brain;
      saveUserState(uid, st);

      const nutritionDashboard = buildNutritionDashboardForDate(todayYmd, 0, 0, true);
      trackServerEvent('server_coach_onboarding_takeover', {
        userId: uid,
        path: pathname,
        props: { focus: body.focus, goal: st.nutritionGoal },
      });
      return sendJson(
        res,
        200,
        {
          ok: true,
          focus: body.focus,
          nutritionGoal: st.nutritionGoal,
          customDeficitKcal: st.customDeficitKcal ?? null,
          dynamicDeficitProtectQuality: st.dynamicDeficitProtectQuality !== false,
          coachBrain: st.coachBrain,
          nutritionDashboard,
          recommendedWorkout,
          recommendedTargetDate: tomorrowYmd,
          replyText,
        },
        allowOrigin
      );
    }

    if (req.method === 'DELETE' && pathname === '/api/coach/brain/item') {
      const body = await readJsonBody<{
        kind?: 'fact' | 'correction' | 'state';
        keyOrId?: string;
      }>(req);
      if (!body.kind || !body.keyOrId) {
        return sendJson(res, 400, { error: '缺少要删除的记忆条目参数' }, allowOrigin);
      }
      const st = getUserState(uid);
      const todayYmd = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
      const op: CoachMemoryOp =
        body.kind === 'fact'
          ? { op: 'delete_fact', key: String(body.keyOrId) }
          : body.kind === 'correction'
            ? { op: 'delete_correction', id: String(body.keyOrId) }
            : { op: 'clear_active_state', stateKey: String(body.keyOrId) };
      const committed = commitGlobalMemoryOps({
        brain: ensureCoachBrain(st.coachBrain, st.coachMemory),
        legacyMemory: st.coachMemory,
        ops: [op],
        todayYmd,
      });
      st.coachBrain = committed.brain;
      if (Object.keys(committed.legacyPatch).length > 0) {
        st.coachMemory = {
          ...getDefaultCoachMemory(),
          ...(st.coachMemory || {}),
          ...committed.legacyPatch,
          updatedAt: new Date().toISOString(),
        };
      }
      saveUserState(uid, st);
      trackServerEvent('server_coach_memory_delete', {
        userId: uid,
        path: pathname,
        props: { kind: body.kind },
      });
      return sendJson(
        res,
        200,
        { ok: true, coachBrain: st.coachBrain, coachMemory: st.coachMemory },
        allowOrigin
      );
    }

    if (req.method === 'POST' && pathname === '/api/coach/brain/item') {
      const body = await readJsonBody<{
        text?: string;
        category?: 'chrono_schedule' | 'health_injury' | 'diet_micronutrient' | 'strength' | 'gear_sensor' | 'preference' | 'goal';
        locale?: 'zh' | 'en';
      }>(req);
      const locale = resolveRequestLocale(req, parsedUrl, body);
      const isEn = locale === 'en';
      const cleanText = String(body.text || '').trim().slice(0, 140);
      if (!cleanText) {
        return sendJson(
          res,
          400,
          { error: isEn ? 'Please enter a note' : '请输入想让教练记住的内容' },
          allowOrigin
        );
      }
      const st = getUserState(uid);
      const todayYmd = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
      const det = extractDeterministicMemoryOps({
        userMessage: cleanText,
        todayYmd,
        existingStrengthDays: st.coachMemory?.strengthDays,
        sourcePlugin: body.category === 'diet_micronutrient' ? 'user:nutrition_pref' : 'user:impression',
      });
      const ops: CoachMemoryOp[] = [...det.ops];
      const hasVisibleFactOrCorrection = ops.some(
        (o) => o.op === 'upsert_fact' || o.op === 'retract_claim' || o.op === 'set_active_state'
      );
      if (!hasVisibleFactOrCorrection) {
        const noteOp = buildMemoryOpFromCoachNote({
          note: cleanText,
          userMessage: cleanText,
          todayYmd,
          sourcePlugin:
            body.category === 'diet_micronutrient' ? 'user:nutrition_pref' : 'user:impression',
          forcedCategory: body.category,
        });
        if (noteOp) ops.push(noteOp);
      }
      const committed = commitGlobalMemoryOps({
        brain: ensureCoachBrain(st.coachBrain, st.coachMemory, todayYmd),
        legacyMemory: st.coachMemory,
        ops,
        todayYmd,
      });
      st.coachBrain = committed.brain;
      if (Object.keys(committed.legacyPatch).length > 0) {
        st.coachMemory = {
          ...getDefaultCoachMemory(),
          ...(st.coachMemory || {}),
          ...committed.legacyPatch,
          updatedAt: new Date().toISOString(),
        };
      }
      saveUserState(uid, st);
      trackServerEvent('server_coach_memory_add', {
        userId: uid,
        path: pathname,
        props: { charLen: cleanText.length, opCount: ops.length },
      });
      return sendJson(
        res,
        200,
        { ok: true, coachBrain: st.coachBrain, coachMemory: st.coachMemory },
        allowOrigin
      );
    }

    if (req.method === 'POST' && pathname === '/api/coach/today') {
      const st = getUserState(uid);
      const isPro = st.profile.membership === 'pro' || st.profile.membership === 'pro_race';
      if (!isPro) {
        return sendJson(
          res,
          403,
          { code: 'pro_required', error: '升级 Pro 会员即可解锁个性化智能排课与今日私教调课' },
          allowOrigin
        );
      }
      const body = await readJsonBody<{
        quickTags?: string[];
        note?: string;
        availableMin?: number | null;
        locale?: 'zh' | 'en';
      }>(req);
      const locale = resolveRequestLocale(req, parsedUrl, body);
      const todayYmd = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
      const calToday = resolveCalendarDay({
        date: todayYmd,
        scheduledWorkouts: st.scheduledWorkouts,
        activePlan: st.activePlan,
      });
      // Keep applied rest days visible to the decision card ("今天计划休息") — drafts never count.
      const todayPlanTitle = calToday.title || (calToday.isRestDay ? calToday.planDay?.title || null : null);
      const todayPlanPurpose =
        calToday.scheduled?.notes ||
        calToday.scheduled?.workout?.description?.slice(0, 100) ||
        calToday.planDay?.purpose ||
        null;
      const quickTags = Array.isArray(body.quickTags) ? body.quickTags.map(String).slice(0, 8) : [];
      const note = String(body.note || '').trim().slice(0, 300);

      let maxMin = body.availableMin && body.availableMin >= 30 ? Math.round(body.availableMin) : 95;
      if (quickTags.some((t) => /60/.test(t)) || /60\s*分|1\s*小时|一小时/.test(note)) {
        maxMin = Math.min(maxMin, 65);
      }
      const minSec = Math.max(1800, (maxMin - 35) * 60);
      const maxSec = (maxMin + 10) * 60;

      const catalog = loadServerWorkoutCatalog();
      const inRange = catalog.filter((w) => w.duration_seconds >= minSec && w.duration_seconds <= maxSec);
      const pool = inRange.length >= 8 ? inRange : catalog.filter((w) => w.duration_seconds <= maxSec + 1800);

      const pickBy = (pred: (w: Workout) => boolean, limit: number): Workout[] => {
        const hits = pool.filter(pred);
        if (hits.length <= limit) return hits;
        const step = Math.max(1, Math.floor(hits.length / limit));
        const resList: Workout[] = [];
        for (let i = 0; i < hits.length && resList.length < limit; i += step) {
          resList.push(hits[i]);
        }
        return resList;
      };

      const rawCandidates = [
        ...pickBy((w) => w.normalized_power_pct <= 0.68, 2),
        ...pickBy((w) => w.normalized_power_pct > 0.68 && w.normalized_power_pct <= 0.78, 2),
        ...pickBy((w) => w.normalized_power_pct > 0.78 && w.normalized_power_pct <= 0.88, 2),
        ...pickBy((w) => w.normalized_power_pct > 0.88 || w.category === 'vo2max' || w.category === 'threshold', 2),
      ];
      const uniqueCandidates = Array.from(new Map(rawCandidates.map((w) => [w.id, w])).values())
        .slice(0, 8)
        .map((w) => hydrateWorkoutServerSide(w));

      const startedAt = Date.now();
      const rawRecommendation = await generateTodayCoachDecision({
        ftp: st.profile.ftp,
        weightKg: st.profile.weightKg,
        gender: st.profile.gender,
        recentActivities: st.activities,
        wellnessRecent: st.wellnessRecent,
        strengthActivities: st.strengthActivities,
        scheduledWorkouts: st.scheduledWorkouts,
        activePlan: st.activePlan,
        coachMemory: { ...getDefaultCoachMemory(), ...(st.coachMemory || {}) },
        coachBrain: st.coachBrain,
        customFuelPantry: st.customFuelPantry,
        todayPlannedTitle: todayPlanTitle,
        todayPlannedPurpose: todayPlanPurpose,
        quickTags,
        userNote: note,
        availableMin: body.availableMin || null,
        candidates: uniqueCandidates,
        todayYmd,
        locale,
      });
      if (note) {
        const detOps = extractDeterministicMemoryOps({
          userMessage: note,
          todayYmd,
          existingStrengthDays: st.coachMemory?.strengthDays,
          sourcePlugin: 'plugin:today-adjust',
        });
        if (detOps.ops.length > 0) {
          const committed = commitGlobalMemoryOps({
            brain: ensureCoachBrain(st.coachBrain, st.coachMemory),
            legacyMemory: st.coachMemory,
            ops: detOps.ops,
            todayYmd,
          });
          st.coachBrain = committed.brain;
          if (Object.keys(committed.legacyPatch).length > 0) {
            st.coachMemory = {
              ...getDefaultCoachMemory(),
              ...(st.coachMemory || {}),
              ...committed.legacyPatch,
              updatedAt: new Date().toISOString(),
            };
          }
          saveUserState(uid, st);
        }
      }
      const todayChina = new Date(Date.now() + 8 * 3600_000);
      const todayIsoWeekday = todayChina.getUTCDay() === 0 ? 7 : todayChina.getUTCDay();
      const recommendation = enrichTodayCoachWithNotes(
        {
          ...rawRecommendation,
          recommendedWorkouts: rawRecommendation.recommendedWorkouts.map((w) =>
            hydrateWorkoutServerSide(w)
          ),
        },
        {
          ftp: st.profile.ftp,
          weekday: todayIsoWeekday,
          coachMemory: st.coachMemory,
          locale,
        }
      );

      trackServerEvent('server_ai_today_coach', {
        userId: uid,
        path: pathname,
        durationMs: Date.now() - startedAt,
        props: {
          readinessLevel: recommendation.readinessLevel,
          tagCount: quickTags.length,
          hasNote: Boolean(note),
          recCount: recommendation.recommendedWorkouts.length,
        },
      });

      return sendJson(res, 200, { ok: true, recommendation }, allowOrigin);
    }

    // ── Daily AI Coach Voice-to-Text (StepFun step-asr) ──
    if (req.method === 'POST' && pathname === '/api/coach/transcribe') {
      const locale = resolveRequestLocale(req, parsedUrl);
      const isEn = locale === 'en';
      const nowMs = Date.now();
      const recentHits = (voiceTranscribeRateMap.get(uid) || []).filter(
        (ts) => nowMs - ts < 5 * 60_000
      );
      if (recentHits.length >= 25) {
        return sendJson(
          res,
          429,
          {
            ok: false,
            code: 'rate_limited',
            error: isEn
              ? 'Too many voice requests — wait a moment and try again.'
              : '语音识别过于频繁，请稍等片刻再试',
          },
          allowOrigin
        );
      }
      recentHits.push(nowMs);
      voiceTranscribeRateMap.set(uid, recentHits);

      const contentType = String(req.headers['content-type'] || '');
      if (!resolveSafeAudioFormat(contentType)) {
        return sendJson(
          res,
          400,
          {
            ok: false,
            code: 'unsupported_audio_format',
            error: isEn ? 'Unsupported audio format.' : '不支持的音频格式',
          },
          allowOrigin
        );
      }

      let audioBuf: Buffer;
      try {
        audioBuf = await readBodyBuffer(req, 6 * 1024 * 1024);
      } catch {
        return sendJson(
          res,
          413,
          {
            ok: false,
            code: 'audio_too_large',
            error: isEn ? 'Voice clip is too long (max 60s).' : '录音过长，请控制在 60 秒以内',
          },
          allowOrigin
        );
      }
      if (audioBuf.length < 200) {
        return sendJson(
          res,
          400,
          {
            ok: false,
            code: 'audio_too_short',
            error: isEn ? 'Recording is too short.' : '录音太短，请说完再点完成',
          },
          allowOrigin
        );
      }

      const asr = await transcribeStepFunAudio({
        audioBuffer: audioBuf,
        contentType,
        locale,
      });

      trackServerEvent('server_coach_voice_transcribe', {
        userId: uid,
        path: pathname,
        durationMs: asr.durationMs,
        props: {
          ok: asr.ok,
          emptySpeech: Boolean(asr.emptySpeech),
          audioBytes: audioBuf.length,
          charLen: asr.text.length,
          ...(asr.code ? { errorCategory: asr.code } : {}),
        },
      });

      if (!asr.ok) {
        const status = asr.code === 'asr_unconfigured' ? 503 : 502;
        return sendJson(
          res,
          status,
          { ok: false, code: asr.code || 'asr_failed', error: asr.error },
          allowOrigin
        );
      }

      return sendJson(
        res,
        200,
        { ok: true, text: asr.text, emptySpeech: Boolean(asr.emptySpeech) },
        allowOrigin
      );
    }


    // ── Fatigue -> Schedule Conflict Guard (1-Tap 45m Z2 Downgrade + ICU Sync + Undo) ──
    if (req.method === 'POST' && pathname === '/api/coach/fatigue-downgrade/apply') {
      const body = await readJsonBody<{
        targetDate?: string;
        triggerKey?: string;
        date?: string;
        locale?: 'zh' | 'en';
      }>(req);
      const locale = resolveRequestLocale(req, parsedUrl, body);
      const isEn = locale === 'en';
      const todayYmd = resolveSafeCoachDate(body.date);
      const stSnapshot = getUserState(uid);
      const conflict = detectFatigueScheduleConflict({
        todayYmd,
        activities: stSnapshot.activities || [],
        strengthActivities: stSnapshot.strengthActivities || [],
        scheduledWorkouts: stSnapshot.scheduledWorkouts || [],
        activePlan: stSnapshot.activePlan || null,
        ftp: stSnapshot.profile.ftp,
        dismissedTriggerKeys: stSnapshot.dismissedFatigueTriggerKeys || [],
        locale,
      });
      if (!conflict) {
        return sendJson(
          res,
          409,
          {
            error: isEn
              ? 'No fatigue-schedule conflict found for today or tomorrow.'
              : '当前未检测到需要降阶的高负荷排课冲突',
          },
          allowOrigin
        );
      }

      const recoveryWorkout = hydrateWorkoutServerSide(
        buildRecoveryZ2Workout(conflict.targetDate, locale)
      );
      const icuConnected = Boolean(
        stSnapshot.connections.icu.connected && stSnapshot.connections.icu.encryptedAccessToken
      );
      const overrideBearer = req.headers.authorization?.replace(/^Bearer\s+/i, '');

      let icuSynced = false;
      let icuEventId: string | null = conflict.icuSyncedWorkoutId || null;
      let icuError: string | null = null;
      if (icuConnected) {
        try {
          const synced = await syncNativeWorkoutToIcu(uid, {
            workout: recoveryWorkout,
            dateYmd: conflict.targetDate,
            existingEventId: conflict.icuSyncedWorkoutId || undefined,
            overrideBearer,
          });
          icuSynced = true;
          if (synced.event?.id !== undefined && synced.event?.id !== null) {
            icuEventId = String(synced.event.id);
          }
        } catch (err: unknown) {
          icuError = err instanceof Error ? err.message.slice(0, 180) : 'ICU sync failed';
        }
      }

      const st = getUserState(uid);
      const noteText = isEn
        ? `Fatigue guard downgrade (${conflict.triggerLabel}) — replaced "${conflict.targetTitle}"`
        : `疲劳护航降阶（${conflict.triggerLabel}），原排「${conflict.targetTitle}」`;
      const applied = applyFatigueDowngradeToScheduled({
        scheduledWorkouts: st.scheduledWorkouts || [],
        conflict,
        recoveryWorkout,
        note: noteText,
        icuEventId,
        icuSynced,
        icuError,
      });
      st.scheduledWorkouts = applied.nextScheduledWorkouts;
      st.activeFatigueDowngrade = applied.record;

      const committed = commitGlobalMemoryOps({
        brain: ensureCoachBrain(st.coachBrain, st.coachMemory),
        legacyMemory: st.coachMemory,
        ops: [
          {
            op: 'append_episode',
            date: conflict.targetDate,
            tag: 'plan_change',
            summary: `[fatigue-guard] 因${conflict.triggerLabel}，已将「${conflict.targetTitle}」一键降阶为 45m Z2 排酸${icuSynced ? '（已同步 ICU）' : ''}`,
            sourcePlugin: 'plugin:fatigue-guard',
          },
        ],
        todayYmd,
      });
      st.coachBrain = committed.brain;
      saveUserState(uid, st);

      trackServerEvent('server_fatigue_downgrade_apply', {
        userId: uid,
        path: pathname,
        props: {
          triggerKind: conflict.triggerKind,
          originalCategory: conflict.targetCategory,
          targetOrigin: conflict.targetOrigin,
          targetDate: conflict.targetDate,
          isTomorrow: conflict.isTomorrow,
          icuSynced,
        },
      });
      return sendJson(
        res,
        200,
        {
          ok: true,
          downgrade: applied.record,
          icuSynced,
          icuError,
          scheduledWorkouts: st.scheduledWorkouts,
          coachBrain: st.coachBrain,
        },
        allowOrigin
      );
    }

    if (req.method === 'POST' && pathname === '/api/coach/fatigue-downgrade/undo') {
      const body = await readJsonBody<{
        downgradeId?: string;
        date?: string;
        locale?: 'zh' | 'en';
      }>(req);
      const locale = resolveRequestLocale(req, parsedUrl, body);
      const isEn = locale === 'en';
      const todayYmd = resolveSafeCoachDate(body.date);
      const stSnapshot = getUserState(uid);
      const rec = stSnapshot.activeFatigueDowngrade;
      if (!rec || (body.downgradeId && rec.id !== body.downgradeId)) {
        return sendJson(
          res,
          404,
          { error: isEn ? 'No downgrade record to restore.' : '未找到可撤销的降阶记录' },
          allowOrigin
        );
      }

      const icuConnected = Boolean(
        stSnapshot.connections.icu.connected && stSnapshot.connections.icu.encryptedAccessToken
      );
      const targetIcuEventId = rec.downgradedIcuEventId || rec.originalIcuSyncedWorkoutId || null;
      const overrideBearer = req.headers.authorization?.replace(/^Bearer\s+/i, '');

      let icuSynced = false;
      let restoredIcuEventId: string | null = targetIcuEventId;
      let icuError: string | null = null;
      if (icuConnected && targetIcuEventId && rec.originalWorkout) {
        try {
          const restoredWorkout = hydrateWorkoutServerSide(rec.originalWorkout);
          const synced = await syncNativeWorkoutToIcu(uid, {
            workout: restoredWorkout,
            dateYmd: rec.targetDate,
            existingEventId: targetIcuEventId,
            overrideBearer,
          });
          icuSynced = true;
          if (synced.event?.id !== undefined && synced.event?.id !== null) {
            restoredIcuEventId = String(synced.event.id);
          }
        } catch (err: unknown) {
          icuError = err instanceof Error ? err.message.slice(0, 180) : 'ICU restore failed';
        }
      }

      const st = getUserState(uid);
      st.scheduledWorkouts = undoFatigueDowngradeFromScheduled({
        scheduledWorkouts: st.scheduledWorkouts || [],
        record: rec,
        restoredIcuEventId: icuSynced ? restoredIcuEventId : null,
      });
      st.activeFatigueDowngrade = null;

      const committed = commitGlobalMemoryOps({
        brain: ensureCoachBrain(st.coachBrain, st.coachMemory),
        legacyMemory: st.coachMemory,
        ops: [
          {
            op: 'append_episode',
            date: rec.targetDate,
            tag: 'plan_change',
            summary: `[fatigue-guard] 已撤销 45m Z2 降阶，恢复原定课表「${rec.originalTitle}」${icuSynced ? '（已同步 ICU）' : ''}`,
            sourcePlugin: 'plugin:fatigue-guard',
          },
        ],
        todayYmd,
      });
      st.coachBrain = committed.brain;
      saveUserState(uid, st);

      trackServerEvent('server_fatigue_downgrade_undo', {
        userId: uid,
        path: pathname,
        props: {
          triggerKind: rec.triggerKind,
          originalCategory: rec.originalCategory,
          targetOrigin: rec.targetOrigin,
          targetDate: rec.targetDate,
          icuSynced,
        },
      });
      return sendJson(
        res,
        200,
        {
          ok: true,
          restoredTitle: rec.originalTitle,
          targetDate: rec.targetDate,
          icuSynced,
          icuError,
          scheduledWorkouts: st.scheduledWorkouts,
          coachBrain: st.coachBrain,
        },
        allowOrigin
      );
    }

    if (req.method === 'POST' && pathname === '/api/coach/fatigue-downgrade/dismiss') {
      const body = await readJsonBody<{ triggerKey?: string }>(req);
      const triggerKey = String(body.triggerKey || '').trim().slice(0, 180);
      if (!triggerKey) {
        return sendJson(res, 400, { error: 'Missing triggerKey' }, allowOrigin);
      }
      const st = getUserState(uid);
      st.dismissedFatigueTriggerKeys = Array.from(
        new Set([...(st.dismissedFatigueTriggerKeys || []), triggerKey])
      ).slice(-40);
      saveUserState(uid, st);

      trackServerEvent('server_fatigue_downgrade_dismiss', {
        userId: uid,
        path: pathname,
        props: { triggerKey },
      });
      return sendJson(
        res,
        200,
        { ok: true, dismissedFatigueTriggerKeys: st.dismissedFatigueTriggerKeys },
        allowOrigin
      );
    }

    if (req.method === 'GET' && pathname === '/api/progress/compare') {
      const st = getUserState(uid);
      const rawPreset = parsedUrl.searchParams.get('preset') || '1m_vs_prev1m';
      const preset =
        rawPreset === '3m_vs_prev3m' || rawPreset === '3m_vs_6m_ago' ? rawPreset : '1m_vs_prev1m';
      const cacheKey = `${uid}|${buildUserActivitySignature(st)}|${preset}`;
      let report = progressReportCache.get(cacheKey);
      if (!report) {
        report = buildProgressCompareReport({
          activities: st.activities,
          currentFtp: st.profile.ftp,
          weightKg: st.profile.weightKg,
          preset,
        });
        setBoundedCache(progressReportCache, cacheKey, report);
      }
      return sendJson(res, 200, { ok: true, report }, allowOrigin);
    }


  })();
  return res.writableEnded;
}
