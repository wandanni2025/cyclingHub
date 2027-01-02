/**
 * 90-Day Training Audit, GPX & Multi-Week Plan Studio, Intervals.icu Sync & Strava Writeback Routes.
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
  syncAutoDiffForUser,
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
import { buildWeekPlanCardFromPlanDays } from '../coach/tools/periodizationTools.ts';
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


export async function handlePlanAndSyncRoutes(ctx: AuthedApiRequestContext): Promise<boolean> {
  const { req, res, parsedUrl, pathname, allowOrigin, authUser, uid, buildNutritionDashboardForDate } = ctx;
  void parsedUrl;
  await (async () => {
    // ── AI Coach 90-Day Ability/Limiter Assessment, Chat & Plan Generator ──
    if (req.method === 'GET' && pathname === '/api/plan/training-audit') {
      const st = getUserState(uid);
      const audit = buildLast30DaysAudit(st.activities, st.profile.ftp, st.profile.weightKg, Date.now(), {
        profile: st.profile,
        empiricalPool: getEmpiricalPool(),
      });
      return sendJson(res, 200, { ok: true, audit }, allowOrigin);
    }

    if (req.method === 'POST' && pathname === '/api/plan/gpx-recommendations') {
      const body = await readJsonBody<{ gpxProfile?: GpxRouteProfile | null }>(req);
      if (!body.gpxProfile || typeof body.gpxProfile.distanceKm !== 'number') {
        return sendJson(res, 400, { error: '请先上传并解析有效的 GPX 路线文件' }, allowOrigin);
      }
      const st = getUserState(uid);
      const catalog = loadServerWorkoutCatalog();
      const audit = buildLast30DaysAudit(st.activities, st.profile.ftp, st.profile.weightKg, Date.now(), {
        profile: st.profile,
        empiricalPool: getEmpiricalPool(),
      });
      const rawRecs = recommendGpxSpecialtyWorkouts({
        gpx: body.gpxProfile,
        catalog,
        audit,
        ftp: st.profile.ftp,
      });
      const recommendations = enrichGpxRecsWithCoachNotes(
        rawRecs.map((rec) => ({
          ...rec,
          workout: hydrateWorkoutServerSide(rec.workout),
        })),
        {
          gpx: body.gpxProfile,
          ftp: st.profile.ftp,
          coachMemory: st.coachMemory,
        }
      );
      trackServerEvent('server_gpx_specialty_recs', {
        userId: uid,
        path: pathname,
        props: {
          distanceKm: body.gpxProfile.distanceKm,
          elevationGainM: body.gpxProfile.elevationGainM,
          climbCount: body.gpxProfile.climbs?.length || 0,
          recCount: recommendations.length,
        },
      });
      return sendJson(res, 200, { ok: true, recommendations }, allowOrigin);
    }

    if (req.method === 'POST' && pathname === '/api/plan/chat') {
      const body = await readJsonBody<{
        messages?: Array<{ role: 'user' | 'assistant'; content: string }>;
        currentInput?: Partial<RacePlanInput>;
        locale?: 'zh' | 'en';
      }>(req);
      const locale = resolveRequestLocale(req, parsedUrl, body);
      const msgs = Array.isArray(body.messages) ? body.messages.filter((m) => m?.content?.trim()) : [];
      if (msgs.length === 0) return sendJson(res, 400, { error: locale === 'en' ? 'Please enter a message for your coach' : '请输入你想和教练沟通的内容' }, allowOrigin);
      const st = getUserState(uid);
      const audit = buildLast30DaysAudit(st.activities, st.profile.ftp, st.profile.weightKg, Date.now(), {
        profile: st.profile,
        empiricalPool: getEmpiricalPool(),
      });
      const gpxRecommendations = body.currentInput?.gpxProfile
        ? recommendGpxSpecialtyWorkouts({
            gpx: body.currentInput.gpxProfile,
            catalog: loadServerWorkoutCatalog(),
            audit,
          })
        : undefined;
      const startedAt = Date.now();
      const chatRes = await chatForRacePlanIntake({
        messages: msgs,
        currentInput: body.currentInput || {},
        ftp: st.profile.ftp,
        weightKg: st.profile.weightKg,
        gender: st.profile.gender,
        recentActivities: st.activities,
        wellnessRecent: st.wellnessRecent,
        strengthActivities: st.strengthActivities,
        activePlan: st.activePlan,
        coachMemory: { ...getDefaultCoachMemory(), ...(st.coachMemory || {}) },
        coachBrain: st.coachBrain,
        customFuelPantry: st.customFuelPantry,
        audit,
        gpxRecommendations,
        locale,
      });
      trackServerEvent('server_ai_plan_chat', {
        userId: uid,
        path: pathname,
        durationMs: Date.now() - startedAt,
        props: {
          msgCount: msgs.length,
          readyToGenerate: Boolean(chatRes.readyToGenerate),
          hasGpx: Boolean(body.currentInput?.gpxProfile),
        },
      });
      const pureStravaForCard = hasOnlyStravaActivities(st.activities);
      const planStatusChips: import('../../src/types.ts').CoachReplyStatusChip[] = [];
      if (audit.abilityProfile?.limiter?.shortLabel && !pureStravaForCard) {
        planStatusChips.push({
          label: locale === 'en' ? 'Limiter' : '短板',
          value: locale === 'en' ? audit.abilityProfile.limiter.key.toUpperCase() : audit.abilityProfile.limiter.shortLabel,
          tone: 'caution',
        });
      }
      if (!pureStravaForCard && (audit.window90d?.avgWeeklyHours || audit.avgWeeklyHours) > 0) {
        const wkH = audit.window90d?.avgWeeklyHours || audit.avgWeeklyHours;
        planStatusChips.push({
          label: locale === 'en' ? '90d Avg' : '近90天周均',
          value: locale === 'en' ? `${wkH}h/wk` : `${wkH}h/周`,
          tone: 'neutral',
        });
      }
      planStatusChips.push({
        label: 'FTP',
        value: `${st.profile.ftp}W`,
        tone: 'neutral',
      });
      const structuredCard =
        planStatusChips.length >= 2 && msgs.length <= 2
          ? { statusChips: planStatusChips.slice(0, 4) }
          : null;
      return sendJson(
        res,
        200,
        { ok: true, audit, ...chatRes, ...(structuredCard ? { structuredCard } : {}) },
        allowOrigin
      );
    }

    if (req.method === 'POST' && pathname === '/api/plan/revise') {
      const body = await readJsonBody<{ feedback?: string; selectedWeek?: number; locale?: 'zh' | 'en' }>(req);
      const locale = resolveRequestLocale(req, parsedUrl, body);
      const feedback = String(body.feedback || '').trim();
      if (!feedback) return sendJson(res, 400, { error: locale === 'en' ? 'Please enter your revision feedback' : '请输入你的修改意见' }, allowOrigin);
      const st = getUserState(uid);
      if (!st.activePlan) {
        return sendJson(res, 400, { error: locale === 'en' ? 'Generate a training plan before revising it' : '请先生成一份训练计划，再对课表提出修改意见' }, allowOrigin);
      }

      const startedAt = Date.now();
      const catalog = loadServerWorkoutCatalog();
      const rev = await reviseTrainingPlanWithAi({
        plan: st.activePlan,
        feedback,
        selectedWeek: body.selectedWeek || 1,
        ftp: st.profile.ftp,
        weightKg: st.profile.weightKg,
        gender: st.profile.gender,
        activities: st.activities,
        wellnessRecent: st.wellnessRecent,
        strengthActivities: st.strengthActivities,
        scheduledWorkouts: st.scheduledWorkouts,
        coachMemory: { ...getDefaultCoachMemory(), ...(st.coachMemory || {}) },
        coachBrain: st.coachBrain,
        customFuelPantry: st.customFuelPantry,
        locale,
      });

      let updatedPlan = st.activePlan;
      let changesSummary: string[] = [];
      const focusWeek = Math.max(1, Math.min(st.activePlan.totalWeeks, body.selectedWeek || 1));
      const audit90d = buildLast30DaysAudit(st.activities, st.profile.ftp, st.profile.weightKg, Date.now(), {
        profile: st.profile,
        empiricalPool: getEmpiricalPool(),
      });

      if (rev.mode === 'regenerate_with_patch' && rev.inputPatch) {
        const prevInput = st.activePlan.input;
        const mergedInput: RacePlanInput = {
          ...prevInput,
          ...rev.inputPatch,
          ...(rev.inputPatch.weekdayOverrides !== undefined
            ? { weekdayOverrides: rev.inputPatch.weekdayOverrides }
            : {}),
          startDate:
            rev.inputPatch.startDate ||
            prevInput.startDate ||
            (!rev.inputPatch.durationWeeks ? st.activePlan.days[0]?.date : undefined),
          coachNotes:
            rev.inputPatch.coachNotes ||
            (prevInput.coachNotes
              ? `${prevInput.coachNotes}；${feedback.slice(0, 80)}`
              : feedback.slice(0, 120)),
        };
        let regenerated = generateRacePlan({
          input: mergedInput,
          catalog,
          recentActivities: st.activities,
          gender: st.profile.gender,
          audit: audit90d,
          coachMemory: st.coachMemory,
        });
        if (rev.dayOps.length > 0) {
          const patchedAfterRegen = applyPlanRevisionOps({
            plan: regenerated,
            ops: rev.dayOps,
            catalog,
            gender: st.profile.gender,
            audit: audit90d,
            coachMemory: st.coachMemory,
            recentActivities: st.activities,
          });
          regenerated = patchedAfterRegen.plan;
          changesSummary.push(...patchedAfterRegen.appliedChanges);
        }
        regenerated.days = regenerated.days.map((d) =>
          d.workout ? { ...d, workout: hydrateWorkoutServerSide(d.workout) } : d
        );
        regenerated = enrichPlanWithCoachNotes(regenerated, {
          ftp: st.profile.ftp,
          audit: audit90d,
          coachMemory: st.coachMemory,
          locale,
        });
        regenerated.aiCoachBrief = st.activePlan.aiCoachBrief;
        regenerated.appliedToCalendar = st.activePlan.appliedToCalendar;
        regenerated.appliedAt = st.activePlan.appliedAt;
        updatedPlan = regenerated;

        if (rev.inputPatch.stimulusEmphasis) {
          const emph = rev.inputPatch.stimulusEmphasis;
          const emphLabel = STIMULUS_EMPHASIS_LABELS[emph] || emph;
          const matchesEmph = (d: (typeof regenerated.days)[number]) => {
            const w = d.workout;
            if (!w || d.dayType === 'rest') return false;
            const tags = w.tags || [];
            if (emph === 'vo2max') return w.category === 'vo2max' || tags.includes('vo2max');
            if (emph === 'threshold') return w.category === 'threshold' || tags.includes('threshold');
            if (emph === 'sweetspot') return w.category === 'sweetspot' || tags.includes('sweetspot');
            if (emph === 'climbing') return tags.includes('climbing');
            if (emph === 'anaerobic') return w.category === 'anaerobic' || tags.includes('anaerobic');
            if (emph === 'sprint') return w.category === 'sprint' || tags.includes('sprint');
            if (emph === 'durability') return tags.includes('durability') || d.dayType === 'long';
            return d.dayType === 'quality' || d.dayType === 'easy';
          };
          const matchedDays = regenerated.days.filter(matchesEmph);
          const focusWeekUpdated = regenerated.days.filter(
            (d) => d.weekIndex === focusWeek && d.dayType === 'quality' && matchesEmph(d)
          );
          if (matchedDays.length > 0) {
            changesSummary.push(`全周期排入 ${matchedDays.length} 节阶梯递进 ${emphLabel}主课`);
          }
          if (focusWeekUpdated.length > 0) {
            const leadTitle = focusWeekUpdated[0].title.split(' · ')[0];
            changesSummary.push(
              `第 ${focusWeek} 周已更新为「${leadTitle}」${
                focusWeekUpdated.length > 1 ? `等 ${focusWeekUpdated.length} 节专项课` : ''
              }`
            );
          }
        }
        if (rev.inputPatch.weeklyHours && rev.inputPatch.weeklyHours !== prevInput.weeklyHours) {
          changesSummary.push(`每周时长调整为 ${rev.inputPatch.weeklyHours}h`);
        }
        if (regenerated.totalWeeks !== st.activePlan.totalWeeks) {
          changesSummary.push(`总周期调整为 ${regenerated.totalWeeks} 周`);
        }
        if (
          rev.inputPatch.availableDays &&
          JSON.stringify([...rev.inputPatch.availableDays].sort()) !==
            JSON.stringify([...(prevInput.availableDays || [])].sort())
        ) {
          changesSummary.push('已重排每周骑行日');
        }
        if (rev.inputPatch.weekdayOverrides) {
          const wdNames = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'];
          for (const [wdKey, rule] of Object.entries(rev.inputPatch.weekdayOverrides)) {
            const wd = Number(wdKey);
            const prevRule = prevInput.weekdayOverrides?.[wd];
            const changed =
              !prevRule || prevRule.durationMin !== rule?.durationMin || prevRule.focus !== rule?.focus;
            if (wd >= 1 && wd <= 7 && rule?.durationMin && changed) {
              const durZh =
                rule.durationMin >= 120 && rule.durationMin % 60 === 0
                  ? `${rule.durationMin / 60}h`
                  : `${rule.durationMin}m`;
              if (!changesSummary.some((s) => s.includes(`每${wdNames[wd]}`))) {
                changesSummary.push(`每${wdNames[wd]}固定 ${durZh}`);
              }
            }
          }
        }
        if (
          rev.inputPatch.weekendHardRide !== undefined &&
          rev.inputPatch.weekendHardRide !== prevInput.weekendHardRide
        ) {
          changesSummary.push(rev.inputPatch.weekendHardRide ? '开启周末团练替换' : '关闭周末团练替换');
        }
        if (
          rev.inputPatch.allowBackToBack !== undefined &&
          rev.inputPatch.allowBackToBack !== prevInput.allowBackToBack
        ) {
          changesSummary.push(rev.inputPatch.allowBackToBack ? '开启双日背靠背负荷块' : '恢复 ≥48h 强度间隔保护');
        }
        if (changesSummary.length === 0) {
          const diffCount = regenerated.days.filter(
            (d, i) => st.activePlan?.days[i] && st.activePlan.days[i].title !== d.title
          ).length;
          changesSummary.push(
            diffCount > 0 ? `已联动更新全周期 ${diffCount} 节训练课表` : '已按最新偏好重排全周期课表'
          );
        }
      } else {
        const applied = applyPlanRevisionOps({
          plan: st.activePlan,
          ops: rev.dayOps,
          catalog,
          gender: st.profile.gender,
          audit: audit90d,
          coachMemory: st.coachMemory,
          recentActivities: st.activities,
        });
        applied.plan.days = applied.plan.days.map((d) =>
          d.workout ? { ...d, workout: hydrateWorkoutServerSide(d.workout) } : d
        );
        updatedPlan = enrichPlanWithCoachNotes(applied.plan, {
          ftp: st.profile.ftp,
          audit: audit90d,
          coachMemory: st.coachMemory,
          locale,
        });
        changesSummary = applied.appliedChanges;
      }

      updatedPlan.dismissedDynamicAlertKeys = st.activePlan.dismissedDynamicAlertKeys;
      updatedPlan.dynamicAdjustmentAlert = evaluateDynamicAdjustmentAlert({
        days: updatedPlan.days,
        recentActivities: st.activities,
        referenceDate: new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10),
        allowBackToBack: Boolean(updatedPlan.input?.allowBackToBack),
        dismissedAlertKeys: updatedPlan.dismissedDynamicAlertKeys,
      });
      st.activePlan = updatedPlan;
      saveUserState(uid, st);
      trackServerEvent('server_ai_plan_revise', {
        userId: uid,
        path: pathname,
        durationMs: Date.now() - startedAt,
        props: {
          mode: rev.mode,
          changeCount: changesSummary.length,
          live: rev.live,
        },
      });
      const weekPlan = buildWeekPlanCardFromPlanDays({
        plan: updatedPlan,
        weekIndex: focusWeek,
        locale,
      });
      return sendJson(
        res,
        200,
        {
          ok: true,
          plan: updatedPlan,
          reply: rev.reply,
          changesSummary,
          mode: rev.mode,
          live: rev.live,
          ...(weekPlan ? { weekPlan } : {}),
        },
        allowOrigin
      );
    }

    if (req.method === 'POST' && pathname === '/api/plan/day-action') {
      const body = await readJsonBody<{ date?: string; action?: PlanDayQuickAction }>(req);
      const validActions: PlanDayQuickAction[] = ['swap_alt', 'downgrade_recovery', 'set_rest', 'add_easy'];
      if (!body.date || !body.action || !validActions.includes(body.action)) {
        return sendJson(res, 400, { error: '无效的单日修改参数' }, allowOrigin);
      }
      const st = getUserState(uid);
      if (!st.activePlan) {
        return sendJson(res, 400, { error: '当前暂无训练计划' }, allowOrigin);
      }
      const prevDay = st.activePlan.days.find((d) => d.date === body.date) || null;
      const previousDaySnapshot = prevDay ? snapshotPlanDay(prevDay) : null;
      const prevIcuEventId = prevDay?.icuSyncedWorkoutId ? String(prevDay.icuSyncedWorkoutId) : undefined;
      const prevTitle = prevDay?.title;
      const prevWorkoutName = prevDay?.workout?.name;
      const catalog = loadServerWorkoutCatalog();
      const result = applySingleDayQuickAction({
        plan: st.activePlan,
        date: body.date,
        action: body.action,
        catalog,
        gender: st.profile.gender,
      });
      result.plan.days = result.plan.days.map((d) =>
        d.workout ? { ...d, workout: hydrateWorkoutServerSide(d.workout) } : d
      );
      result.plan = enrichPlanWithCoachNotes(result.plan, {
        ftp: st.profile.ftp,
        coachMemory: st.coachMemory,
      });
      result.plan.dynamicAdjustmentAlert = evaluateDynamicAdjustmentAlert({
        days: result.plan.days,
        recentActivities: st.activities,
        referenceDate: new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10),
        allowBackToBack: Boolean(result.plan.input?.allowBackToBack),
        dismissedAlertKeys: result.plan.dismissedDynamicAlertKeys,
      });

      let icuDeleted = false;
      let icuSynced = false;
      let icuWarning: string | undefined;
      const updatedDay = result.plan.days.find((d) => d.date === body.date);
      if (result.plan.appliedToCalendar && st.connections.icu.connected && updatedDay) {
        const overrideBearer = req.headers.authorization?.replace(/^Bearer\s+/i, '');
        if (body.action === 'set_rest') {
          try {
            const delRes = await deleteIcuPlannedWorkoutForItem(uid, {
              icuEventId: prevIcuEventId,
              dateYmd: body.date,
              title: prevTitle,
              workoutName: prevWorkoutName,
              overrideBearer,
            });
            icuDeleted = Boolean(prevIcuEventId) ? delRes.deleted : delRes.deleted && !delRes.alreadyMissing;
            updatedDay.icuSyncedWorkoutId = undefined;
          } catch (err: any) {
            icuWarning = err?.message || '同步从 Intervals.icu 移除失败';
          }
        } else if (updatedDay.workout && (prevIcuEventId || updatedDay.icuSyncedWorkoutId)) {
          try {
            const pushed = await syncNativeWorkoutToIcu(uid, {
              workout: updatedDay.workout,
              dateYmd: updatedDay.date,
              existingEventId: prevIcuEventId || updatedDay.icuSyncedWorkoutId,
              overrideBearer,
            });
            if (pushed.event?.id) updatedDay.icuSyncedWorkoutId = String(pushed.event.id);
            icuSynced = true;
          } catch (err: any) {
            icuWarning = err?.message || '同步更新 Intervals.icu 失败';
          }
        }
      }

      st.activePlan = result.plan;
      saveUserState(uid, st);
      trackServerEvent('server_plan_day_action', {
        userId: uid,
        path: pathname,
        props: { action: body.action, date: body.date, icuDeleted, icuSynced },
      });
      return sendJson(
        res,
        200,
        {
          ok: true,
          plan: result.plan,
          summary: result.summary,
          previousDaySnapshot,
          icuDeleted,
          icuSynced,
          ...(icuWarning ? { icuWarning } : {}),
        },
        allowOrigin
      );
    }

    if (req.method === 'POST' && pathname === '/api/plan/restore-day') {
      const body = await readJsonBody<{
        date?: string;
        snapshot?: NonNullable<import('../../src/types.ts').PlanDayItem['preReplacementSnapshot']>;
      }>(req);
      if (!body.date || !/^\d{4}-\d{2}-\d{2}$/.test(body.date) || !body.snapshot) {
        return sendJson(res, 400, { error: '缺少恢复课表的日期或快照' }, allowOrigin);
      }
      const st = getUserState(uid);
      if (!st.activePlan) {
        return sendJson(res, 400, { error: '当前暂无训练计划' }, allowOrigin);
      }
      const target = st.activePlan.days.find((d) => d.date === body.date);
      if (!target) {
        return sendJson(res, 404, { error: '未找到对应计划日期' }, allowOrigin);
      }
      target.preReplacementSnapshot = body.snapshot;
      const restored = restorePlanDayFromSnapshot(target);
      if (!restored) {
        return sendJson(res, 400, { error: '课表快照不完整，无法恢复' }, allowOrigin);
      }
      if (target.workout) {
        target.workout = hydrateWorkoutServerSide(target.workout);
      }
      let icuSynced = false;
      let icuWarning: string | undefined;
      if (st.activePlan.appliedToCalendar && st.connections.icu.connected && target.workout && target.dayType !== 'rest') {
        try {
          const overrideBearer = req.headers.authorization?.replace(/^Bearer\s+/i, '');
          const pushed = await syncNativeWorkoutToIcu(uid, {
            workout: target.workout,
            dateYmd: target.date,
            existingEventId: target.icuSyncedWorkoutId,
            overrideBearer,
          });
          if (pushed.event?.id) {
            target.icuSyncedWorkoutId = String(pushed.event.id);
          }
          icuSynced = true;
        } catch (err: any) {
          icuWarning = err?.message || '重新同步至 Intervals.icu 失败';
        }
      }
      st.activePlan.dynamicAdjustmentAlert = evaluateDynamicAdjustmentAlert({
        days: st.activePlan.days,
        recentActivities: st.activities,
        referenceDate: new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10),
        allowBackToBack: Boolean(st.activePlan.input?.allowBackToBack),
        dismissedAlertKeys: st.activePlan.dismissedDynamicAlertKeys,
      });
      saveUserState(uid, st);
      trackServerEvent('server_plan_day_restore', {
        userId: uid,
        path: pathname,
        props: { date: body.date, icuSynced },
      });
      return sendJson(
        res,
        200,
        {
          ok: true,
          plan: st.activePlan,
          restoredTitle: target.title,
          icuSynced,
          ...(icuWarning ? { icuWarning } : {}),
        },
        allowOrigin
      );
    }

    if (req.method === 'POST' && pathname === '/api/plan/generate') {
      const startedAt = Date.now();
      const body = await readJsonBody<{ input: RacePlanInput; withAiBrief?: boolean; locale?: 'zh' | 'en' }>(req);
      const locale = resolveRequestLocale(req, parsedUrl, body);
      const st = getUserState(uid);
      const catalog = loadServerWorkoutCatalog();
      const audit90d = buildLast30DaysAudit(st.activities, st.profile.ftp, st.profile.weightKg, Date.now(), {
        profile: st.profile,
        empiricalPool: getEmpiricalPool(),
      });

      let plan = generateRacePlan({
        input: {
          ...body.input,
          weightKg: body.input.weightKg || st.profile.weightKg,
          ftp: body.input.ftp || st.profile.ftp,
        },
        catalog,
        recentActivities: st.activities,
        gender: st.profile.gender,
        audit: audit90d,
        coachMemory: st.coachMemory,
      });

      if (body.withAiBrief !== false) {
        const pureStravaUser = hasOnlyStravaActivities(st.activities);
        const mixedStrava = !pureStravaUser && hasAnyStravaActivity(st.activities);
        const llmAudit = pureStravaUser
          ? undefined
          : mixedStrava
            ? buildLast30DaysAudit(filterLlmEligibleActivities(st.activities), st.profile.ftp, st.profile.weightKg, Date.now(), {
                profile: st.profile,
                empiricalPool: getEmpiricalPool(),
              })
            : audit90d;
        const [brief, bespokeOps] = await Promise.all([
          generateRaceCoachBrief(plan, llmAudit, locale, st.customFuelPantry, {
            deterministicOnly: pureStravaUser,
          }),
          composeCustomWorkoutsForPlan(plan, llmAudit, locale, {
            deterministicOnly: pureStravaUser,
          }),
        ]);
        if (bespokeOps.length > 0) {
          plan = applyPlanRevisionOps({
            plan,
            ops: bespokeOps,
            catalog,
            gender: st.profile.gender,
            audit: audit90d,
            coachMemory: st.coachMemory,
            recentActivities: st.activities,
          }).plan;
        }
        plan.aiCoachBrief = brief.text;
        plan.aiModelUsed = brief.model;
      }

      // Hydrate all workout blocks across every week so colorful WorkoutBarChart & ICU sync work on every day
      plan.days = plan.days.map((d) =>
        d.workout ? { ...d, workout: hydrateWorkoutServerSide(d.workout) } : d
      );
      plan = enrichPlanWithCoachNotes(plan, {
        ftp: st.profile.ftp,
        audit: audit90d,
        coachMemory: st.coachMemory,
        locale,
      });

      // Newly generated plans start in Studio Preview mode; user explicitly applies onto Training Calendar
      plan.appliedToCalendar = false;
      plan.appliedAt = null;
      st.activePlan = plan;
      saveUserState(uid, st);
      trackServerEvent('server_ai_plan_generate', {
        userId: uid,
        path: pathname,
        durationMs: Date.now() - startedAt,
        props: {
          raceType: plan.input.raceType,
          totalWeeks: plan.totalWeeks,
          distanceKm: plan.input.distanceKm,
          elevationM: plan.input.elevationM,
          withAiBrief: body.withAiBrief !== false,
        },
      });
      return sendJson(res, 200, { plan }, allowOrigin);
    }

    if (req.method === 'POST' && pathname === '/api/plan/brief') {
      const startedAt = Date.now();
      const body = await readJsonBody<{ planId?: string; force?: boolean; locale?: 'zh' | 'en' }>(req);
      const locale = resolveRequestLocale(req, parsedUrl, body);
      const st = getUserState(uid);
      if (!st.activePlan) {
        return sendJson(res, 404, { error: locale === 'en' ? 'No active training plan' : '当前暂无训练计划' }, allowOrigin);
      }
      if (body.planId && st.activePlan.id !== body.planId) {
        return sendJson(
          res,
          409,
          { ok: false, stale: true, error: locale === 'en' ? 'Plan has been updated; please reopen the latest plan' : '当前计划已更新，请重新打开最新计划' },
          allowOrigin
        );
      }
      const existingBrief = st.activePlan.aiCoachBrief;
      const briefMatchesLocale =
        Boolean(existingBrief) &&
        (locale === 'en' ? !hasChineseChars(existingBrief) : hasChineseChars(existingBrief));
      if (existingBrief && briefMatchesLocale && !body.force) {
        return sendJson(
          res,
          200,
          {
            ok: true,
            plan: st.activePlan,
            aiCoachBrief: existingBrief,
            aiModelUsed: st.activePlan.aiModelUsed,
            cached: true,
          },
          allowOrigin
        );
      }

      const planSnapshot = st.activePlan;
      const pureStravaUser = hasOnlyStravaActivities(st.activities);
      const mixedStrava = !pureStravaUser && hasAnyStravaActivity(st.activities);
      const llmAudit = pureStravaUser
        ? undefined
        : mixedStrava
          ? buildLast30DaysAudit(filterLlmEligibleActivities(st.activities), st.profile.ftp, st.profile.weightKg, Date.now(), {
              profile: st.profile,
              empiricalPool: getEmpiricalPool(),
            })
          : buildLast30DaysAudit(st.activities, st.profile.ftp, st.profile.weightKg, Date.now(), {
              profile: st.profile,
              empiricalPool: getEmpiricalPool(),
            });
      const brief = await generateRaceCoachBrief(planSnapshot, llmAudit, locale, st.customFuelPantry, {
        deterministicOnly: pureStravaUser,
      });

      // Re-read state after async LLM call so concurrent edits/regenerations are never clobbered
      const latestSt = getUserState(uid);
      let stale = false;
      if (latestSt.activePlan && latestSt.activePlan.id === planSnapshot.id) {
        latestSt.activePlan.aiCoachBrief = brief.text;
        latestSt.activePlan.aiModelUsed = brief.model;
        saveUserState(uid, latestSt);
      } else {
        stale = true;
      }

      trackServerEvent('server_ai_plan_brief', {
        userId: uid,
        path: pathname,
        durationMs: Date.now() - startedAt,
        props: {
          raceType: planSnapshot.input.raceType,
          totalWeeks: planSnapshot.totalWeeks,
          live: brief.live,
          stale,
        },
      });
      return sendJson(
        res,
        200,
        {
          ok: true,
          stale,
          plan: latestSt.activePlan || planSnapshot,
          aiCoachBrief: brief.text,
          aiModelUsed: brief.model,
        },
        allowOrigin
      );
    }

    if (req.method === 'POST' && pathname === '/api/plan/apply-to-calendar') {
      const body = await readJsonBody<{ pushFirstWeekToIcu?: boolean }>(req);
      const st = getUserState(uid);
      if (!st.activePlan) {
        return sendJson(res, 400, { error: '请先在训练私教页生成一份备赛计划' }, allowOrigin);
      }
      const isPro = st.profile.membership === 'pro' || st.profile.membership === 'pro_race';
      if (!isPro && (st.activePlan.totalWeeks || 1) >= 2) {
        trackServerEvent('server_pro_gate_plan_apply', {
          userId: uid,
          path: pathname,
          props: {
            totalWeeks: st.activePlan.totalWeeks,
            goalMode: st.activePlan.input?.goalMode || null,
          },
        });
        return sendJson(
          res,
          403,
          {
            ok: false,
            code: 'pro_required',
            trigger: 'plan_apply_4wk',
            error: '升级 Pro 即可将多周定制计划写入训练日历并自动同步码表',
          },
          allowOrigin
        );
      }
      st.activePlan.appliedToCalendar = true;
      st.activePlan.appliedAt = new Date().toISOString();

      let icuPushedCount = 0;
      let icuPushWarning: string | undefined;
      if (body.pushFirstWeekToIcu && st.connections.icu.connected) {
        const week1Days = st.activePlan.days.filter(
          (d) => d.weekIndex === 1 && d.workout && d.dayType !== 'rest'
        );
        for (const day of week1Days) {
          try {
            const pushed = await syncNativeWorkoutToIcu(uid, {
              workout: day.workout!,
              dateYmd: day.date,
              existingEventId: day.icuSyncedWorkoutId,
            });
            if (pushed.event?.id) {
              day.icuSyncedWorkoutId = String(pushed.event.id);
            }
            icuPushedCount++;
          } catch (err: any) {
            icuPushWarning = err?.message || '部分第 1 周课表同步至 Intervals.icu 失败';
          }
        }
      }

      saveUserState(uid, st);
      trackServerEvent('server_plan_apply_calendar', {
        userId: uid,
        path: pathname,
        props: {
          totalWeeks: st.activePlan.totalWeeks,
          pushFirstWeekToIcu: Boolean(body.pushFirstWeekToIcu),
          icuPushedCount,
        },
      });
      return sendJson(
        res,
        200,
        { ok: true, plan: st.activePlan, icuPushedCount, icuPushWarning },
        allowOrigin
      );
    }

    if (req.method === 'POST' && pathname === '/api/plan/unapply-from-calendar') {
      const st = getUserState(uid);
      if (!st.activePlan) {
        return sendJson(res, 400, { error: '当前没有备赛计划' }, allowOrigin);
      }
      const todayYmd = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
      let icuRemovedCount = 0;
      let icuWarning: string | undefined;

      if (st.connections.icu.connected && Array.isArray(st.activePlan.days)) {
        const toRemove = selectUnriddenIcuSyncedDaysForRemoval(
          st.activePlan.days,
          st.activities || [],
          st.profile.ftp,
          todayYmd
        );
        if (toRemove.length > 0) {
          const results = await Promise.allSettled(
            toRemove.map(async (day) => {
              await deleteIcuPlannedEvent(uid, String(day.icuSyncedWorkoutId));
              return day;
            })
          );
          for (const resItem of results) {
            if (resItem.status === 'fulfilled') {
              resItem.value.icuSyncedWorkoutId = undefined;
              icuRemovedCount++;
            } else {
              icuWarning =
                (resItem.reason instanceof Error ? resItem.reason.message : String(resItem.reason || '')) ||
                '部分 Intervals.icu 待练课表清理失败';
            }
          }
        }
      }

      st.activePlan.appliedToCalendar = false;
      st.activePlan.appliedAt = null;
      saveUserState(uid, st);
      trackServerEvent('server_plan_unapply_calendar', {
        userId: uid,
        path: pathname,
        props: { icuRemovedCount },
      });
      return sendJson(
        res,
        200,
        { ok: true, plan: st.activePlan, icuRemovedCount, ...(icuWarning ? { icuWarning } : {}) },
        allowOrigin
      );
    }

    if (req.method === 'POST' && pathname === '/api/plan/apply-replacement') {
      const st = getUserState(uid);
      const alert = st.activePlan?.dynamicAdjustmentAlert;
      if (!st.activePlan || !alert) {
        return sendJson(res, 400, { error: '当前没有待处理的动态调课建议' }, allowOrigin);
      }
      const target = st.activePlan.days.find((d) => d.date === alert.targetReplaceDate);
      let icuSynced = false;
      let icuWarning: string | undefined;
      if (target) {
        const originalTitle = target.title;
        target.preReplacementSnapshot = snapshotPlanDay(target);
        const catalog = loadServerWorkoutCatalog();
        const libRecovery = catalog.find(
          (w) =>
            (w.tags.includes('recovery') || w.tags.includes('endurance')) &&
            w.duration_seconds >= 2700 &&
            w.duration_seconds <= 4200 &&
            w.normalized_power_pct <= 0.65
        );
        target.dayType = 'easy';
        target.title = libRecovery ? `动态调课｜${libRecovery.name}` : '动态调课｜轻松有氧恢复 60m';
        target.purpose = `原质量课已由 ${alert.activityDate} 骑行「${alert.activityName}」(${alert.clusterSummary}) 替代，今日优先选用课表库轻松恢复课排酸，不叠加负荷。`;
        target.replacedByActivityId = alert.activityId;
        target.replacementReason = alert.suggestedAction;
        target.workout = libRecovery
          ? hydrateWorkoutServerSide(libRecovery)
          : {
              id: `dynamic_easy_${target.date}`,
              name: target.title,
              description: target.purpose,
              category: 'recovery',
              source: 'CyclingHub 动态调课',
              sportType: 'bike',
              tags: ['recovery', 'endurance'],
              author: 'CyclingHub',
              duration_seconds: 3600,
              normalized_power_pct: 0.58,
              blocks: [
                { type: 'Warmup', duration: 600, powerLow: 0.48, powerHigh: 0.58 },
                { type: 'SteadyState', duration: 2400, power: 0.6, cadence: 90 },
                { type: 'Cooldown', duration: 600, powerLow: 0.58, powerHigh: 0.45 },
              ],
              raw_zwo_file: '',
            };
        target.workoutId = target.workout.id;
        target.stimulusTag = 'revised_dynamic_recovery';
        const recAvgWatts = Math.round(
          st.profile.ftp * Math.max(0.52, (target.workout.normalized_power_pct || 0.58) * 0.94)
        );
        target.nutrition = calculateDailyNutrition({
          date: target.date,
          weightKg: st.profile.weightKg,
          gender: st.profile.gender,
          movingSec: target.workout.duration_seconds,
          avgWatts: recAvgWatts,
          isQuality: false,
          workSourceLabel: `动态调课恢复约 ${recAvgWatts}W × ${(target.workout.duration_seconds / 3600).toFixed(1)}h`,
        });

        const replacedTitle = target.title;
        st.activePlan = enrichPlanWithCoachNotes(st.activePlan, {
          ftp: st.profile.ftp,
          coachMemory: st.coachMemory,
        });
        st.activePlan.lastAppliedReplacement = {
          targetDate: target.date,
          activityId: alert.activityId,
          originalTitle,
          replacedTitle,
          appliedAt: new Date().toISOString(),
        };

        const freshTarget = st.activePlan.days.find((d) => d.date === alert.targetReplaceDate);
        if (freshTarget?.icuSyncedWorkoutId && st.connections.icu.connected && freshTarget.workout) {
          try {
            const pushed = await syncNativeWorkoutToIcu(uid, {
              workout: freshTarget.workout,
              dateYmd: freshTarget.date,
              existingEventId: freshTarget.icuSyncedWorkoutId,
            });
            if (pushed.event?.id) freshTarget.icuSyncedWorkoutId = String(pushed.event.id);
            icuSynced = true;
          } catch (err: any) {
            icuWarning = err?.message || '同步替换课表至 Intervals.icu 失败';
          }
        }
      }
      const appliedKey = `${alert.activityId}:${alert.targetReplaceDate}`;
      st.activePlan.dismissedDynamicAlertKeys = Array.from(
        new Set([...(st.activePlan.dismissedDynamicAlertKeys || []), appliedKey])
      ).slice(-30);
      st.activePlan.dynamicAdjustmentAlert = null;
      saveUserState(uid, st);
      trackServerEvent('server_plan_apply_replacement', {
        userId: uid,
        path: pathname,
        props: { targetDate: alert.targetReplaceDate, icuSynced },
      });
      return sendJson(
        res,
        200,
        { ok: true, plan: st.activePlan, icuSynced, ...(icuWarning ? { icuWarning } : {}) },
        allowOrigin
      );
    }

    if (req.method === 'POST' && pathname === '/api/plan/undo-replacement') {
      const st = getUserState(uid);
      if (!st.activePlan) {
        return sendJson(res, 400, { error: '当前没有备赛计划' }, allowOrigin);
      }
      const target = findUndoableReplacementTarget(st.activePlan);
      if (!target || !target.preReplacementSnapshot) {
        return sendJson(res, 400, { error: '当前没有可恢复的原课表快照' }, allowOrigin);
      }
      const restored = restorePlanDayFromSnapshot(target);
      if (!restored) {
        return sendJson(res, 400, { error: '原课表快照不完整，无法恢复' }, allowOrigin);
      }
      st.activePlan.lastAppliedReplacement = null;
      // Preserve dismissedDynamicAlertKeys so the exact same alert doesn't immediately nag the rider again.

      let icuSynced = false;
      let icuWarning: string | undefined;
      if (target.icuSyncedWorkoutId && st.connections.icu.connected && target.workout) {
        try {
          const pushed = await syncNativeWorkoutToIcu(uid, {
            workout: target.workout,
            dateYmd: target.date,
            existingEventId: target.icuSyncedWorkoutId,
          });
          if (pushed.event?.id) target.icuSyncedWorkoutId = String(pushed.event.id);
          icuSynced = true;
        } catch (err: any) {
          icuWarning = err?.message || '还原原课表至 Intervals.icu 失败';
        }
      }

      saveUserState(uid, st);
      trackServerEvent('server_plan_undo_replacement', {
        userId: uid,
        path: pathname,
        props: { targetDate: target.date, restoredTitle: target.title, icuSynced },
      });
      return sendJson(
        res,
        200,
        {
          ok: true,
          plan: st.activePlan,
          restoredTitle: target.title,
          targetDate: target.date,
          icuSynced,
          ...(icuWarning ? { icuWarning } : {}),
        },
        allowOrigin
      );
    }

    if (req.method === 'POST' && pathname === '/api/plan/dismiss-replacement') {
      const st = getUserState(uid);
      if (!st.activePlan) {
        return sendJson(res, 400, { error: '当前暂无训练计划' }, allowOrigin);
      }
      const alert = st.activePlan.dynamicAdjustmentAlert;
      if (alert) {
        const dismissedKey = `${alert.activityId}:${alert.targetReplaceDate}`;
        st.activePlan.dismissedDynamicAlertKeys = Array.from(
          new Set([...(st.activePlan.dismissedDynamicAlertKeys || []), dismissedKey])
        ).slice(-30);
      }
      st.activePlan.dynamicAdjustmentAlert = null;
      saveUserState(uid, st);
      trackServerEvent('server_plan_dismiss_replacement', { userId: uid, path: pathname });
      return sendJson(res, 200, { ok: true, plan: st.activePlan }, allowOrigin);
    }

    // ── Intervals.icu Native %FTP / NOTE Sync ─────────────
    if (req.method === 'POST' && pathname === '/api/icu/connect-key') {
      const { apiKey, athleteId } = await readJsonBody<{ apiKey?: string; athleteId?: string }>(req);
      const info = await connectIcuWithApiKey(uid, apiKey || '', athleteId);
      triggerBackgroundSync(info.userId || uid, 'icu', 365);
      return sendJson(res, 200, { ok: true, ...info, sync: { background: true, fetched: 0, streamFetched: 0 } }, allowOrigin);
    }

    if (req.method === 'POST' && pathname === '/api/sync/icu') {
      const { days } = await readJsonBody<{ days?: number }>(req);
      const sync = await syncRealIcuActivities(uid, days);
      return sendJson(res, 200, { ok: true, sync }, allowOrigin);
    }

    if (req.method === 'POST' && pathname === '/api/sync/strava') {
      const { days } = await readJsonBody<{ days?: number }>(req);
      const sync = await syncRealStravaActivities(uid, days);
      return sendJson(res, 200, { ok: true, sync }, allowOrigin);
    }

    if (req.method === 'POST' && pathname === '/api/sync/auto-diff') {
      const diff = await syncAutoDiffForUser(uid);
      return sendJson(res, 200, { ok: true, ...diff }, allowOrigin);
    }

    if (req.method === 'POST' && pathname === '/api/sync/local-dev') {
      const results = await connectAndSyncFromLocalDevEnv(uid);
      return sendJson(res, 200, { ok: true, results }, allowOrigin);
    }

    if (req.method === 'POST' && pathname === '/api/icu/disconnect') {
      disconnectProvider(uid, 'icu');
      trackServerEvent('server_provider_disconnect', {
        userId: uid,
        path: pathname,
        props: { provider: 'icu' },
      });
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
      const stForSync = getUserState(uid);
      const matchedIdx = findMatchingScheduledWorkoutIndex(stForSync.scheduledWorkouts || [], {
        date,
        status: 'planned',
        workoutId: hydrated.id,
        workout: hydrated,
        title: hydrated.name,
      });
      const matchedScheduled = matchedIdx >= 0 ? stForSync.scheduledWorkouts[matchedIdx] : null;
      const resolvedExistingEventId =
        (existingEventId && String(existingEventId).trim()) ||
        (matchedScheduled?.icuSyncedWorkoutId ? String(matchedScheduled.icuSyncedWorkoutId) : '') ||
        undefined;
      const overrideBearer = req.headers.authorization?.replace(/^Bearer\s+/i, '');
      const result = await syncNativeWorkoutToIcu(uid, {
        workout: hydrated,
        dateYmd: date,
        existingEventId: resolvedExistingEventId,
        overrideBearer,
      });
      if (matchedScheduled && result.event?.id) {
        const syncedEventId = String(result.event.id);
        if (matchedScheduled.icuSyncedWorkoutId !== syncedEventId) {
          updateScheduledWorkout(uid, matchedScheduled.id, {
            icuSyncedWorkoutId: syncedEventId,
            lastSyncedAt: new Date().toISOString(),
          });
        }
      }
      trackServerEvent('server_icu_sync_workout', {
        userId: uid,
        path: pathname,
        props: {
          date,
          allPctFtp: Boolean(result.verification?.allStepsUsePctFtp),
          dedupUpdate: Boolean(resolvedExistingEventId),
        },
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
      const result = await syncNutritionNoteToIcu(uid, {
        note,
        existingNoteEventId,
        overrideBearer,
      });
      trackServerEvent('server_icu_sync_note', { userId: uid, path: pathname });
      return sendJson(res, 200, { ok: true, ...result }, allowOrigin);
    }

    // ── Strava Disconnect & Auto-Description Settings ─────
    if (req.method === 'POST' && pathname === '/api/strava/disconnect') {
      disconnectProvider(uid, 'strava');
      trackServerEvent('server_provider_disconnect', {
        userId: uid,
        path: pathname,
        props: { provider: 'strava' },
      });
      return sendJson(res, 200, { ok: true }, allowOrigin);
    }

    if (req.method === 'PUT' && pathname === '/api/strava/writeback/settings') {
      const body = await readJsonBody(req);
      const st = getUserState(uid);
      const validTemplates = new Set(['compact', 'detailed', 'climb_blocks', 'social_minimal', 'custom']);
      const patch: Record<string, unknown> = {};
      if (typeof body.enabled === 'boolean') patch.enabled = body.enabled;
      if (typeof body.template === 'string' && validTemplates.has(body.template)) patch.template = body.template;
      if (body.position === 'append' || body.position === 'prepend') patch.position = body.position;
      if (typeof body.onlyCycling === 'boolean') patch.onlyCycling = body.onlyCycling;
      if (typeof body.includeSignature === 'boolean') patch.includeSignature = body.includeSignature;
      if (typeof body.includeShareLink === 'boolean') patch.includeShareLink = body.includeShareLink;
      if (typeof body.includeCoachNote === 'boolean') patch.includeCoachNote = body.includeCoachNote;
      if (typeof body.customTemplate === 'string') patch.customTemplate = body.customTemplate.slice(0, 800);
      st.stravaWritebackSettings = { ...st.stravaWritebackSettings, ...patch };
      saveUserState(uid, st);
      trackServerEvent('server_strava_writeback_settings', {
        userId: uid,
        path: pathname,
        props: { fields: Object.keys(patch) },
      });
      return sendJson(res, 200, { ok: true, settings: st.stravaWritebackSettings }, allowOrigin);
    }

    if (req.method === 'POST' && (pathname === '/api/strava/writeback/preview' || pathname === '/api/strava/writeback/execute')) {
      const body = await readJsonBody<{
        activityId: string;
        existingDescription?: string;
        forceRewrite?: boolean;
        settingsOverride?: Record<string, unknown>;
        locale?: 'zh' | 'en';
      }>(req);
      const { activityId, existingDescription, forceRewrite, settingsOverride } = body;
      const locale = resolveRequestLocale(req, parsedUrl, body);
      const st = getUserState(uid);
      const act = st.activities.find((a) => a.id === activityId) || st.activities[0];
      if (!act) {
        return sendJson(
          res,
          404,
          {
            error:
              locale === 'en'
                ? 'No synced rides yet — connect a data source or upload a .FIT file first'
                : '还没有已同步的骑行活动，请先连接数据源或上传 .FIT',
          },
          allowOrigin
        );
      }
      const override =
        pathname.endsWith('/preview') && settingsOverride && typeof settingsOverride === 'object'
          ? (settingsOverride as Partial<StravaWritebackSettings>)
          : undefined;
      const result =
        locale === 'en'
          ? await executeWritebackEn(uid, {
              activity: act,
              existingDescription,
              dryRun: pathname.endsWith('/preview'),
              forceRewrite,
              settingsOverride: override,
            })
          : await executeRiduckWriteback(uid, {
              activity: act,
              existingDescription,
              dryRun: pathname.endsWith('/preview'),
              forceRewrite,
              settingsOverride: override,
            });
      if (pathname.endsWith('/execute')) {
        trackServerEvent('server_strava_writeback_execute', {
          userId: uid,
          path: pathname,
          props: {
            changed: Boolean(result.changed),
            template: st.stravaWritebackSettings.template,
            mode: result.mode,
          },
        });
      }
      return sendJson(res, 200, { ok: true, ...result }, allowOrigin);
    }


  })();
  return res.writableEnded;
}
