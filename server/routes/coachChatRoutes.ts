/**
 * Proactive Daily Coach Chat Thread, 1-Sentence Auto-Loggers & 1-Click Undo Routes (`/api/coach/chat*`).
 */
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractEntryScriptFromHtml } from '../../src/utils/appVersionGuard.ts';

let cachedDistEntryMtime = -1;
let cachedDistEntryScript: string | null = null;
function readCompiledDistEntryScript(): string | null {
  try {
    const htmlPath = path.resolve(process.cwd(), 'dist', 'index.html');
    const st = fs.statSync(htmlPath);
    if (st.mtimeMs !== cachedDistEntryMtime) {
      cachedDistEntryMtime = st.mtimeMs;
      cachedDistEntryScript = extractEntryScriptFromHtml(fs.readFileSync(htmlPath, 'utf-8'));
    }
    return cachedDistEntryScript;
  } catch {
    return null;
  }
}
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
  deleteCrossSportActivity,
  disconnectProvider,
  findUserByAccount,
  findUserById,
  findUserIdByStravaAthleteId,
  getDefaultCoachMemory,
  getEmpiricalPool,
  getSafeAuthUser,
  getSafeClientState,
  getUserState,
  upsertCrossSportActivities,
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
  updateNutritionMealLog,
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
  countPriorDaysCoachTurns,
  detectDuplicateActionRefusal,
  detectFalseMealLogClaim,
  detectMealAmendmentFallback,
  detectMealLogIntent,
  findRecentAmendableMealFromHistory,
  getActiveDayCoachMessages,
  inferDeterministicCoachReaction,
  inferMealSlotFromText,
  isExplicitAdditiveIntake,
  formatCoachCallName,
  MAX_COACH_CHAT_MESSAGES,
  mergeAmendedMealItems,
  reconcileAmendedMealWithReplyTotals,
  resolveCoachChatQuota,
  resolveMealReferenceFromLogs,
  sanitizeCoachReactionEmoji,
  shouldSkipDuplicateMealLog,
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
  detectRestPeriodMode,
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
import {
  buildMemoryOpFromCoachNote,
  commitGlobalMemoryOps,
  ensureCoachBrain,
  extractDeterministicMemoryOps,
} from '../coach/brain/memoryBus.ts';
import {
  buildBoostFtpDiagnosisCard,
  buildPlanPreviewCardData,
  buildRideReviewCardData,
  buildWeekPlanCardFromScheduledEntries,
} from '../coach/tools/periodizationTools.ts';
import {
  filterLlmEligibleActivities,
  hasOnlyStravaActivities,
} from '../services/stravaCompliance.ts';
import {
  buildAgreedWorkoutLoopFromReceipt,
  buildConsultativeAbProposalLoop,
  findCompletedAgreedWorkoutLoop,
  isConsultativeSingleDayAdjustQuery,
  resolvePendingAbChoice,
} from '../../src/utils/coachingLoopMatcher.ts';
import {
  detectVerbalPushbackSignal,
  recordCoachImplicitFeedback,
  recordCoachReplyFeedback,
  type CoachReplyFeedbackReasonCode,
} from '../services/coachFeedbackFlywheel.ts';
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
  CoachChatLoggedMeal,
  CoachChatLoggedMicronutrients,
  CoachChatLoggedStrength,
  CoachChatMessage,
  CoachChatSavedCustomFood,
  CoachMemoryOp,
  CoachOnboardingFocus,
  CoachReplyFeedback,
  CoachReplyFeedbackReason,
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


const VALID_REPLY_FEEDBACK_REASONS = new Set<CoachReplyFeedbackReason>([
  'data_wrong',
  'too_conservative_or_hard',
  'schedule_mismatch',
]);

/**
 * Persists a rider's 1-second 👍 / 👎 feedback onto the target assistant CoachChatMessage
 * and appends an anonymized summary record to `coach-feedback-flywheel.jsonl`.
 */
export function applyCoachChatReplyFeedback(params: {
  uid: string;
  messageId: string;
  rating: 'up' | 'down';
  reason?: string;
  dateYmd?: string;
}): {
  ok: boolean;
  status: number;
  error?: string;
  dateYmd: string;
  userFeedback?: CoachReplyFeedback;
  targetIntent?: string | null;
  messages?: CoachChatMessage[];
  quota?: ReturnType<typeof resolveCoachChatQuota>;
} {
  const msgId = String(params.messageId || '').trim();
  const rating = params.rating === 'up' || params.rating === 'down' ? params.rating : null;
  const dateYmd = resolveSafeCoachDate(params.dateYmd);
  if (!msgId || !rating) {
    return { ok: false, status: 400, error: 'Invalid messageId or rating', dateYmd };
  }

  const rawReason = typeof params.reason === 'string' ? params.reason.trim() : '';
  const validReason: CoachReplyFeedbackReasonCode | undefined =
    rating === 'down' && VALID_REPLY_FEEDBACK_REASONS.has(rawReason as CoachReplyFeedbackReason)
      ? (rawReason as CoachReplyFeedbackReasonCode)
      : undefined;

  const st = getUserState(params.uid);
  const isPro = st.profile.membership === 'pro' || st.profile.membership === 'pro_race';
  if (!st.coachChat) {
    return { ok: false, status: 404, error: 'Coach chat history not found', dateYmd };
  }

  let matchedDate = dateYmd;
  let thread: CoachChatMessage[] | null = null;
  if (
    st.coachChat.date === dateYmd &&
    Array.isArray(st.coachChat.messages) &&
    st.coachChat.messages.some((m) => m.id === msgId && m.role === 'assistant')
  ) {
    thread = st.coachChat.messages;
  } else if (
    Array.isArray(st.coachChat.historyByDate?.[dateYmd]) &&
    st.coachChat.historyByDate![dateYmd].some((m) => m.id === msgId && m.role === 'assistant')
  ) {
    thread = st.coachChat.historyByDate![dateYmd];
  } else if (
    Array.isArray(st.coachChat.messages) &&
    st.coachChat.messages.some((m) => m.id === msgId && m.role === 'assistant')
  ) {
    matchedDate = st.coachChat.date || dateYmd;
    thread = st.coachChat.messages;
  } else if (st.coachChat.historyByDate) {
    for (const [dKey, msgs] of Object.entries(st.coachChat.historyByDate)) {
      if (Array.isArray(msgs) && msgs.some((m) => m.id === msgId && m.role === 'assistant')) {
        matchedDate = dKey;
        thread = msgs;
        break;
      }
    }
  }

  if (!thread) {
    return { ok: false, status: 404, error: 'Assistant message not found', dateYmd };
  }

  const targetIdx = thread.findIndex((m) => m.id === msgId && m.role === 'assistant');
  if (targetIdx < 0) {
    return { ok: false, status: 404, error: 'Assistant message not found', dateYmd: matchedDate };
  }

  const targetMsg = thread[targetIdx];
  let precedingUserPrompt: string | undefined;
  for (let i = targetIdx - 1; i >= 0; i--) {
    if (thread[i]?.role === 'user' && thread[i].content) {
      precedingUserPrompt = thread[i].content;
      break;
    }
  }

  const userFeedback: CoachReplyFeedback = {
    rating,
    ...(validReason ? { reason: validReason } : {}),
    at: new Date().toISOString(),
  };

  const updatedThread = thread.map((m, idx) =>
    idx === targetIdx ? { ...m, userFeedback } : m
  );

  if (st.coachChat.date === matchedDate) {
    st.coachChat.messages = updatedThread;
  }
  if (!st.coachChat.historyByDate) {
    st.coachChat.historyByDate = {};
  }
  st.coachChat.historyByDate[matchedDate] = updatedThread;
  saveUserState(params.uid, st);

  recordCoachReplyFeedback({
    userId: params.uid,
    messageId: msgId,
    rating,
    ...(validReason ? { reason: validReason } : {}),
    userPrompt: precedingUserPrompt,
    coachReply: targetMsg.content,
    dateYmd: matchedDate,
    intent: targetMsg.intent || null,
  });

  return {
    ok: true,
    status: 200,
    dateYmd: matchedDate,
    userFeedback,
    targetIntent: targetMsg.intent || null,
    messages: getActiveDayCoachMessages(st.coachChat, matchedDate),
    quota: resolveCoachChatQuota(st.coachChat, matchedDate, isPro),
  };
}

/**
 * Applies an in-place amendment to the most recently logged meal in the last 4 chat messages when:
 * 1) The LLM sets `amendLastMeal: true` (with or without full `mealLog.items`), OR
 * 2) Deterministic fallback detects a specification/weight/carb/portion correction turn
 *    (e.g. "win黑胶是45g碳水的") and either the LLM's reply states revised totals or `parseMealWithAi`
 *    can re-estimate the corrected meal.
 * Never inserts a duplicate meal row; updates the existing `mealId` in-place via `updateNutritionMealLog`.
 */
export async function applyCoachChatMealAmendment(params: {
  uid: string;
  dateYmd: string;
  userMessage: string;
  history: CoachChatMessage[];
  llmOut: {
    live: boolean;
    reply: string;
    amendLastMeal?: boolean;
    mealLog: {
      slot: MealSlot;
      rawText: string;
      items: FoodItemEstimate[];
      note: string;
    } | null;
  };
  customFoods?: CustomFoodItem[];
  locale: 'zh' | 'en';
  parseMealFn?: typeof parseMealWithAi;
}): Promise<{
  amended: boolean;
  updatedEntry: MealLogEntry | null;
  loggedMealPayload: CoachChatLoggedMeal | null;
}> {
  const { uid, dateYmd, userMessage, history, llmOut, customFoods = [], locale } = params;
  const isEn = locale === 'en';
  const st = getUserState(uid);
  const dayMeals = st.nutritionLogs?.[dateYmd] || [];
  const recentTarget = findRecentAmendableMealFromHistory(history, dayMeals, 4);
  if (!recentTarget) {
    return { amended: false, updatedEntry: null, loggedMealPayload: null };
  }

  const targetMeal = recentTarget.meal;
  const amendDetect = detectMealAmendmentFallback({
    userMessage,
    replyText: llmOut.reply,
    targetMeal,
  });

  const shouldAmend = Boolean(
    llmOut.amendLastMeal === true ||
      (amendDetect.isCorrectionMessage &&
        (Boolean(llmOut.mealLog && llmOut.mealLog.items.length > 0) ||
          Boolean(amendDetect.extractedReplyTotals?.kcal) ||
          amendDetect.referencesTargetItem))
  );
  if (!shouldAmend) {
    return { amended: false, updatedEntry: null, loggedMealPayload: null };
  }

  let amendedItems: FoodItemEstimate[] = [];
  let mealSource: 'ai' | 'custom' | 'fallback' = 'ai';
  let aiNote = llmOut.mealLog?.note || '';

  if (llmOut.mealLog && llmOut.mealLog.items.length > 0) {
    amendedItems = mergeAmendedMealItems(targetMeal.items || [], llmOut.mealLog.items, userMessage);
    mealSource = 'ai';
  } else if (amendDetect.extractedReplyTotals?.kcal) {
    const reconciled = reconcileAmendedMealWithReplyTotals({
      targetMeal,
      userMessage,
      extractedTotals: amendDetect.extractedReplyTotals,
    });
    if (reconciled && reconciled.length > 0) {
      amendedItems = reconciled;
      mealSource = 'ai';
      aiNote = aiNote || (isEn ? 'Updated per coach revision' : '已按纠偏后数值原地修正');
    }
  } else {
    const combinedText = isEn
      ? `${targetMeal.rawText} (correction: ${userMessage})`
      : `${targetMeal.rawText}（更正说明：${userMessage}）`;
    const parsed = await (params.parseMealFn || parseMealWithAi)(
      combinedText,
      targetMeal.slot,
      locale,
      customFoods,
      { skipCache: true }
    );
    if (parsed.items.length > 0) {
      amendedItems = mergeAmendedMealItems(targetMeal.items || [], parsed.items, userMessage);
      mealSource = parsed.items.some((x) => x.source === 'ai') ? 'ai' : 'fallback';
      aiNote = parsed.aiNote || aiNote;
    }
  }

  if (amendedItems.length === 0) {
    return { amended: false, updatedEntry: null, loggedMealPayload: null };
  }

  const totalKcal = amendedItems.reduce((s, i) => s + (i.kcal || 0), 0);
  const carbG = amendedItems.reduce((s, i) => s + (i.carbG || 0), 0);
  const proteinG = amendedItems.reduce((s, i) => s + (i.proteinG || 0), 0);
  const fatG = amendedItems.reduce((s, i) => s + (i.fatG || 0), 0);
  const nextSlot = llmOut.mealLog?.slot || targetMeal.slot;
  const nextRawText =
    llmOut.mealLog?.rawText && llmOut.mealLog.rawText.length >= targetMeal.rawText.length
      ? llmOut.mealLog.rawText.slice(0, 140)
      : `${targetMeal.rawText}（${userMessage.trim()}）`.slice(0, 140);
  const nextAiNote = aiNote || (isEn ? 'Updated per your correction' : '已按补充规格原地修正');

  const previousSnapshot: NonNullable<CoachChatLoggedMeal['previousSnapshot']> = {
    slot: targetMeal.slot,
    rawText: targetMeal.rawText,
    items: (targetMeal.items || []).map((i) => ({ ...i })),
    totalKcal: targetMeal.totalKcal,
    carbG: targetMeal.carbG,
    proteinG: targetMeal.proteinG,
    fatG: targetMeal.fatG,
    ...(targetMeal.aiNote ? { aiNote: targetMeal.aiNote } : {}),
  };

  const updatedEntry = updateNutritionMealLog(uid, dateYmd, targetMeal.id, {
    slot: nextSlot,
    rawText: nextRawText,
    items: amendedItems,
    totalKcal,
    carbG,
    proteinG,
    fatG,
    aiNote: nextAiNote,
  });
  if (!updatedEntry) {
    return { amended: false, updatedEntry: null, loggedMealPayload: null };
  }

  const loggedMealPayload: CoachChatLoggedMeal = {
    mealId: updatedEntry.id,
    date: dateYmd,
    slot: updatedEntry.slot,
    rawText: updatedEntry.rawText,
    items: updatedEntry.items,
    totalKcal: updatedEntry.totalKcal,
    carbG: updatedEntry.carbG,
    proteinG: updatedEntry.proteinG,
    fatG: updatedEntry.fatG,
    aiNote: updatedEntry.aiNote,
    source: mealSource,
    amended: true,
    previousSnapshot,
  };

  return { amended: true, updatedEntry, loggedMealPayload };
}

export async function handleCoachChatRoutes(ctx: AuthedApiRequestContext): Promise<boolean> {
  const { req, res, parsedUrl, pathname, allowOrigin, authUser, uid, buildNutritionDashboardForDate } = ctx;
  void parsedUrl;
  await (async () => {
    if (req.method === 'GET' && pathname === '/api/coach/chat') {
      const st = getUserState(uid);
      const isPro = st.profile.membership === 'pro' || st.profile.membership === 'pro_race';
      const dateYmd = resolveSafeCoachDate(parsedUrl.searchParams.get('date'));
      const rawMessages = getActiveDayCoachMessages(st.coachChat, dateYmd);
      const messages = rawMessages.map((msg) => {
        if (msg.loggedMeal && !msg.loggedMeal.items?.length) {
          const matchedMeal = (st.nutritionLogs?.[msg.loggedMeal.date] || []).find(
            (m) => m.id === msg.loggedMeal?.mealId
          );
          if (matchedMeal?.items?.length) {
            return {
              ...msg,
              loggedMeal: { ...msg.loggedMeal, items: matchedMeal.items },
            };
          }
        }
        return msg;
      });
      const quota = resolveCoachChatQuota(st.coachChat, dateYmd, isPro);
      const coachBrainSnap =
        st.coachBrain || st.coachMemory
          ? ensureCoachBrain(st.coachBrain, st.coachMemory, dateYmd)
          : undefined;
      const appEntry = readCompiledDistEntryScript();
      return sendJson(
        res,
        200,
        {
          ok: true,
          date: dateYmd,
          messages,
          quota,
          ...(coachBrainSnap ? { coachBrain: coachBrainSnap } : {}),
          ...(appEntry ? { appEntry } : {}),
        },
        allowOrigin
      );
    }

      if (req.method === 'POST' && pathname === '/api/coach/chat') {
      const body = await readJsonBody<{
        message?: string;
        date?: string;
        source?: 'chip' | 'input';
        chipId?: string;
        clientTurnId?: string;
        locale?: 'zh' | 'en';
        localHour?: number;
      }>(req);
      const locale = resolveRequestLocale(req, parsedUrl, body);
      const isEn = locale === 'en';
      const userMessage = String(body.message || '').trim().slice(0, 500);
      if (!userMessage) {
        return sendJson(
          res,
          400,
          { error: isEn ? 'Please enter a message' : '请输入你想说的话' },
          allowOrigin
        );
      }

      let st = getUserState(uid);
      const isPro = st.profile.membership === 'pro' || st.profile.membership === 'pro_race';
      const dateYmd = resolveSafeCoachDate(body.date);
      const quotaBefore = resolveCoachChatQuota(st.coachChat, dateYmd, isPro);
      const dayHistoryForQuota = getActiveDayCoachMessages(st.coachChat, dateYmd);

      // Quota-free actions for Free users (strictly server-validated against state to prevent abuse):
      // 1) Confirming an already-offered A/B option card on today's thread (`choice_option_A/B/C`)
      // 2) First deterministic 6-axis `guide_boost_ftp` diagnosis of the day ($0 LLM)
      // 3) First deterministic 0-data 30s quick-start Week 1 plan (`icebreaker_zero_data_*`, $0 LLM)
      const rawChipId = typeof body.chipId === 'string' ? body.chipId.trim() : '';
      let isQuotaFreeAction = false;
      if (!isPro && quotaBefore.used < 12) {
        if (rawChipId.startsWith('choice_option_')) {
          const optId = rawChipId.slice('choice_option_'.length).toUpperCase();
          for (let i = dayHistoryForQuota.length - 1; i >= 0; i--) {
            const m = dayHistoryForQuota[i];
            if (m.role === 'assistant' && m.structuredCard?.options?.some((o) => o.id === optId)) {
              const hasLaterConfirm = dayHistoryForQuota
                .slice(i + 1)
                .some(
                  (u) =>
                    u.role === 'user' &&
                    m.structuredCard!.options!.some((o) => u.content.trim() === o.sendText.trim())
                );
              if (!hasLaterConfirm) {
                isQuotaFreeAction = true;
              }
              break;
            }
          }
        } else if (rawChipId === 'guide_boost_ftp') {
          const alreadyDiagnosedToday = dayHistoryForQuota.some(
            (m) =>
              m.role === 'assistant' &&
              m.structuredCard?.options?.some((o) => o.actionKind === 'plan_generate')
          );
          if (!alreadyDiagnosedToday) isQuotaFreeAction = true;
        } else if (rawChipId.startsWith('icebreaker_zero_data_')) {
          const alreadyBuiltPlanToday = dayHistoryForQuota.some((m) => Boolean(m.generatedPlanPreview));
          if (!alreadyBuiltPlanToday) isQuotaFreeAction = true;
        }
      }

      if (quotaBefore.remaining <= 0 && !isQuotaFreeAction) {
        trackServerEvent('server_coach_chat_pro_lock', {
          userId: uid,
          path: pathname,
          props: { used: quotaBefore.used, limit: quotaBefore.limit, isPro, source: body.source || 'input' },
        });
        if (!isPro) {
          return sendJson(
            res,
            403,
            {
              ok: false,
              code: 'pro_required',
              error: isEn
                ? `You’ve used today’s ${quotaBefore.limit} free coach turns. Upgrade to Pro for unlimited daily coaching, 1-sentence meal logging, and training memory.`
                : `今日 ${quotaBefore.limit} 次免费私教对话已用完 · 升级 Pro 解锁每日深度私教问答、不限次一句话营养自动记录与长期训练记忆`,
              quota: quotaBefore,
            },
            allowOrigin
          );
        }
        return sendJson(
          res,
          429,
          {
            ok: false,
            code: 'daily_cap',
            error: isEn
              ? 'You’ve reached today’s Pro fair-use limit (30 turns). Come back tomorrow!'
              : '今日 Pro 私教对话已达 30 次上限，明天自动刷新。',
            quota: quotaBefore,
          },
          allowOrigin
        );
      }

      const localHour =
        typeof body.localHour === 'number' && Number.isFinite(body.localHour)
          ? Math.max(0, Math.min(23, Math.floor(body.localHour)))
          : new Date(Date.now() + 8 * 3600_000).getUTCHours();
      const tomorrowYmd = addDaysYmd(dateYmd, 1);

      // Auto-refresh upcoming Intervals.icu planned workouts (throttled 5m TTL, 3.2s max wait)
      // when ICU is connected and the rider asks about courses, tomorrow, today, or calendar
      if (
        st.connections?.icu?.connected &&
        /课|日历|安排|明天|明日|今天|后天|下周|本周|练|骑|注意|workout|calendar|tomorrow|today|plan|schedule/i.test(
          userMessage
        )
      ) {
        const lastCalSync = icuChatCalendarRefreshAt.get(uid) || 0;
        if (Date.now() - lastCalSync > 5 * 60_000) {
          icuChatCalendarRefreshAt.set(uid, Date.now());
          await Promise.race([
            importIcuCalendarEvents(uid, {
              from: dateYmd,
              to: addDaysYmd(dateYmd, 10),
            }).catch(() => null),
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 3200)),
          ]);
          st = getUserState(uid);
        }
      }

      const calToday = resolveCalendarDay({
        date: dateYmd,
        scheduledWorkouts: st.scheduledWorkouts,
        activePlan: st.activePlan,
      });
      const calTomorrow = resolveCalendarDay({
        date: tomorrowYmd,
        scheduledWorkouts: st.scheduledWorkouts,
        activePlan: st.activePlan,
      });

      const todayPlannedTitle = calToday.title;
      const todayPlannedWorkout = calToday.workout ? hydrateWorkoutServerSide(calToday.workout) : null;
      const todayPlannedSummary = formatPlannedWorkoutDetailForCoach({
        title: todayPlannedTitle,
        workout: todayPlannedWorkout,
        dayType: calToday.dayType,
        notes: calToday.notes,
        isDraftPlan: false,
        ftp: st.profile.ftp,
        locale,
      });

      const tomorrowWorkoutTitle = calTomorrow.title;
      const tomorrowWorkoutObj = calTomorrow.workout ? hydrateWorkoutServerSide(calTomorrow.workout) : null;
      const tomorrowWorkoutSummary = formatPlannedWorkoutDetailForCoach({
        title: tomorrowWorkoutTitle,
        workout: tomorrowWorkoutObj,
        dayType: calTomorrow.dayType,
        notes: calTomorrow.notes,
        isDraftPlan: false,
        ftp: st.profile.ftp,
        locale,
      });

      const nutritionBefore = buildNutritionDashboardForDate(dateYmd, 0, 0, true);
      const history = getActiveDayCoachMessages(st.coachChat, dateYmd);

      // Habit-duration & 48h post-quality safe candidate workouts pool
      const catalog = loadServerWorkoutCatalog();
      const effectiveMemoryForHabit = isPro
        ? { ...getDefaultCoachMemory(), ...(st.coachMemory || {}) }
        : st.coachMemory || null;

      // Lazily build the rule-based fallback candidate pack ONLY when needed (offline fallback or
      // empty catalog), saving per-turn chunk loading & scoring on live LLM turns.
      let safeCandidatePackCache: ReturnType<typeof buildHabitAndRecoverySafeCandidates> | null = null;
      const getSafeCandidatePack = () => {
        if (!safeCandidatePackCache) {
          const personalBlueprint = buildPersonalWeekHabitBlueprint({
            todayYmd: dateYmd,
            activities: st.activities || [],
            strengthActivities: st.strengthActivities || [],
            coachBrain: st.coachBrain || null,
            coachMemory: effectiveMemoryForHabit,
          });
          safeCandidatePackCache = buildHabitAndRecoverySafeCandidates({
            userMessage,
            todayYmd: dateYmd,
            tomorrowYmd,
            catalog,
            hydrateWorkout: hydrateWorkoutServerSide,
            blueprint: personalBlueprint,
            activities: st.activities || [],
            scheduledWorkouts: st.scheduledWorkouts || [],
            activePlan: st.activePlan || null,
            locale,
          });
        }
        return safeCandidatePackCache;
      };
      const candidateWorkouts = catalog.length > 0 ? [] : getSafeCandidatePack().candidates;

      // Evaluate calendar freeze & rollback BEFORE running the tool loop so `allowCalendarWrite`
      // is enforced directly inside `schedule_workout` / `clear_calendar_day` (no silent write-drops).
      const preBrain = ensureCoachBrain(st.coachBrain, st.coachMemory, dateYmd);
      const wantsCalendarFreezeOrRollback =
        !/(?:帮我|给我).{0,6}(?:排|改|调)|排一下下(?:一)?周|schedule\s+next\s+week/i.test(userMessage) &&
        /(?:不希望|不要|别|不用).{0,10}(?:改|动|碰|排|调整|修改).{0,12}(?:训练)?(?:课|计划|日历)|(?:课表|课程|训练日历).{0,8}(?:别动|不动|不改|别改|按原计划|保留)|(?:把|将)?.{0,10}(?:刚才|之前).{0,10}(?:改|排).{0,10}(?:撤回|撤销|恢复|还原)|don'?t\s+(?:change|touch|modify|edit)\s+my\s+(?:workouts?|calendar|plan|courses?)/i.test(
          userMessage
        );
      const activeAbChoice = resolvePendingAbChoice({
        brain: preBrain,
        userMessage,
        todayYmd: dateYmd,
      });
      const calendarFrozenThisWeek = Boolean(
        preBrain.activeStates?.calendar_freeze &&
          preBrain.activeStates.calendar_freeze.expiresAtDate >= dateYmd
      );
      const explicitOverrideDuringFreeze =
        Boolean(activeAbChoice) ||
        /(?:帮我|给我).{0,8}(?:排|安排|加|改|换|取消)|下(?:一)?周.{0,12}(?:怎么排|帮我排|安排|排课)|(?:安排|排一下|规划).{0,12}下(?:一)?周|(?:plan|schedule|arrange)\s+(?:next\s+week|tomorrow|this\s+week)/i.test(
          userMessage
        );
      const allowCalendarWriteThisTurn =
        !wantsCalendarFreezeOrRollback && (!calendarFrozenThisWeek || explicitOverrideDuringFreeze);

      const startedAt = Date.now();
      const athleteName = formatCoachCallName(
        st.profile?.nickname,
        st.connections?.icu?.athleteName || st.connections?.strava?.athleteName
      );

      // Fast deterministic path for the「希望提升 FTP」shortcut chip:
      // Always computes 6-dim limiter + 90d power + CTL/TSB (Strava-isolated safe) and emits
      // authoritative statusChips + A/B 4-week planPreset strategy cards immediately.
      if (body.chipId === 'guide_boost_ftp') {
        const pureStrava = hasOnlyStravaActivities(st.activities || []);
        const eligibleForDiag = filterLlmEligibleActivities(st.activities || []);
        const diagDossier = buildAthleteDossier({
          activities: eligibleForDiag,
          wellnessRecent: st.wellnessRecent,
          strengthActivities: st.strengthActivities,
          nutritionLogs: st.nutritionLogs,
          scheduledWorkouts: st.scheduledWorkouts,
          ftp: st.profile.ftp,
          weightKg: st.profile.weightKg,
          todayYmd: dateYmd,
          coachMemory: st.coachMemory,
          coachBrain: preBrain,
        });
        const boostDiag = buildBoostFtpDiagnosisCard({
          activities: eligibleForDiag,
          ftp: st.profile.ftp,
          weightKg: st.profile.weightKg,
          gender: st.profile.gender,
          todayYmd: dateYmd,
          ctl: diagDossier.baselines.ctl,
          tsb: diagDossier.baselines.tsb,
          loadHistoryUnavailable: pureStrava && eligibleForDiag.length === 0,
          locale,
        });
        const nowIso = new Date().toISOString();
        const userEntry: CoachChatMessage = {
          id: `cc_u_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
          role: 'user',
          content: userMessage,
          createdAt: nowIso,
          coachReaction: '🎯',
        };
        const assistantEntry: CoachChatMessage = {
          id: `cc_a_${Date.now() + 1}_${Math.random().toString(36).slice(2, 5)}`,
          role: 'assistant',
          content: boostDiag.reply,
          createdAt: nowIso,
          intent: 'plan_adjust',
          structuredCard: boostDiag.structuredCard,
        };
        const nextMessages = [...history, userEntry, assistantEntry].slice(-MAX_COACH_CHAT_MESSAGES);
        const nextHistoryByDate: Record<string, CoachChatMessage[]> = {
          ...(st.coachChat?.historyByDate || {}),
        };
        if (
          st.coachChat?.date &&
          st.coachChat.date !== dateYmd &&
          Array.isArray(st.coachChat.messages) &&
          st.coachChat.messages.length > 0
        ) {
          nextHistoryByDate[st.coachChat.date] = st.coachChat.messages;
        }
        nextHistoryByDate[dateYmd] = nextMessages;
        const keepDates = Object.keys(nextHistoryByDate).sort().slice(-14);
        const prunedHistoryByDate: Record<string, CoachChatMessage[]> = {};
        for (const d of keepDates) prunedHistoryByDate[d] = nextHistoryByDate[d];
        const priorDaysTurns = countPriorDaysCoachTurns(st.coachChat, dateYmd);
        const nextTurnsToday = isQuotaFreeAction ? quotaBefore.used : quotaBefore.used + 1;
        st.coachChat = {
          date: dateYmd,
          turnsUsedToday: nextTurnsToday,
          totalTurnsUsed: priorDaysTurns + nextTurnsToday,
          messages: nextMessages,
          historyByDate: prunedHistoryByDate,
        };
        saveUserState(uid, st);
        trackServerEvent('server_coach_chat', {
          userId: uid,
          path: pathname,
          durationMs: Date.now() - startedAt,
          props: {
            intent: 'plan_adjust',
            isPro,
            live: true,
            quotaFree: isQuotaFreeAction,
            source: body.source || 'chip',
            chipId: body.chipId,
          },
        });
        return sendJson(
          res,
          200,
          {
            ok: true,
            message: assistantEntry,
            messages: nextMessages,
            quota: resolveCoachChatQuota(st.coachChat, dateYmd, isPro),
          },
          allowOrigin
        );
      }

      // Fast deterministic <300ms path for 0-data / Strava-stub-blocked new users ("30秒无历史破冰排课卡"):
      // Generates a real playable Week 1 schedule + 4-week draft plan ($0 LLM) that pushes straight to ICU / head units.
      if (rawChipId.startsWith('icebreaker_zero_data_')) {
        const parts = rawChipId.slice('icebreaker_zero_data_'.length).split('_');
        const parsedFtp = Math.max(100, Math.min(450, Math.round(Number(parts[0]) || st.profile.ftp || 200)));
        const parsedHours = Math.max(3, Math.min(18, Number(parts[1]) || 6.5));
        const goalKey = parts.slice(2).join('_') || 'ftp';
        const beforeFtp = st.profile.ftp;
        const beforeNutGoal = (st.nutritionGoal || nutritionBefore.budget.goal) as import('../../src/types.ts').NutritionGoal;
        const changes: import('../../src/types.ts').CoachChatProfileUpdateReceipt['changes'] = [];
        if (parsedFtp !== beforeFtp) {
          st.profile.ftp = parsedFtp;
          changes.push({
            field: 'ftp',
            labelZh: 'FTP',
            labelEn: 'FTP',
            fromText: `${beforeFtp}W`,
            toText: `${parsedFtp}W`,
          });
        }
        const nextNutGoal: import('../../src/types.ts').NutritionGoal =
          goalKey === 'fat_loss' ? 'fat_loss' : beforeNutGoal;
        if (nextNutGoal !== beforeNutGoal) {
          st.nutritionGoal = nextNutGoal;
          changes.push({
            field: 'nutritionGoal',
            labelZh: '营养目标',
            labelEn: 'Nutrition Goal',
            fromText: beforeNutGoal === 'fat_loss' ? '减脂' : beforeNutGoal === 'surplus' ? '高负荷冲刺' : '维持',
            toText: '减脂保功率',
          });
        }
        const profileUpdatedIcebreaker: import('../../src/types.ts').CoachChatProfileUpdateReceipt | null =
          changes.length > 0
            ? {
                changes,
                before: {
                  ftp: beforeFtp,
                  weightKg: st.profile.weightKg,
                  nutritionGoal: beforeNutGoal,
                  customDeficitKcal: st.customDeficitKcal ?? null,
                },
                after: {
                  ftp: st.profile.ftp,
                  weightKg: st.profile.weightKg,
                  nutritionGoal: nextNutGoal,
                  customDeficitKcal: st.customDeficitKcal ?? null,
                },
              }
            : null;

        const targetLimiter = goalKey === 'endurance' ? 'durability' : 'threshold';
        const planTitle =
          goalKey === 'endurance'
            ? isEn
              ? '4-Week Aerobic Durability Kickstart'
              : '4 周长距离耐力破冰计划'
            : goalKey === 'fat_loss'
              ? isEn
                ? '4-Week Lean Watts Protection Plan'
                : '4 周减脂保功率破冰计划'
              : isEn
                ? '4-Week FTP Progression Kickstart'
                : '4 周 FTP 提瓦破冰计划';
        const availableDays = parsedHours >= 9.5 ? [2, 3, 4, 6, 7] : parsedHours <= 5.5 ? [2, 4, 6] : [2, 4, 6, 7];
        const planInput: RacePlanInput = {
          goalMode: 'improvement',
          durationWeeks: 4,
          targetLimiter,
          stimulusEmphasis: goalKey === 'endurance' ? 'durability' : 'sweetspot',
          raceName: planTitle,
          raceDate: addDaysYmd(dateYmd, 27),
          raceType: 'climb',
          distanceKm: 40,
          elevationM: 800,
          weeklyHours: parsedHours,
          availableDays,
          strengthDays: st.coachMemory?.strengthDays || [],
          weekendHardRide: false,
          weightKg: st.profile.weightKg,
          ftp: st.profile.ftp,
          startDate: dateYmd,
        };
        let plan = generateRacePlan({
          input: planInput,
          catalog,
          recentActivities: [],
          gender: st.profile.gender,
          coachMemory: st.coachMemory,
        });
        plan.days = plan.days.map((d) =>
          d.workout ? { ...d, workout: hydrateWorkoutServerSide(d.workout) } : d
        );
        plan = enrichPlanWithCoachNotes(plan, {
          ftp: st.profile.ftp,
          coachMemory: st.coachMemory,
          locale,
        });
        plan.appliedToCalendar = false;
        plan.appliedAt = null;
        st.activePlan = plan;
        const preview = buildPlanPreviewCardData({ plan, locale });
        const nowIso = new Date().toISOString();
        const userEntry: CoachChatMessage = {
          id: `cc_u_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
          role: 'user',
          content: userMessage,
          createdAt: nowIso,
          coachReaction: '🚴',
        };
        const assistantEntry: CoachChatMessage = {
          id: `cc_a_${Date.now() + 1}_${Math.random().toString(36).slice(2, 5)}`,
          role: 'assistant',
          content: isEn
            ? `Built your Week 1 kickoff schedule at ${st.profile.ftp}W (~${parsedHours}h/wk) 🚴 Even before historical rides are imported, tap Apply to Calendar below to push these workouts straight to Intervals.icu, Zwift, or your head unit.`
            : `按 ${st.profile.ftp}W、每周约 ${parsedHours}h 给你排好了首周可直接开练的课表 🚴 就算历史骑行还没导进来，点下方「应用到日历」就能把新课表直接同步到 Intervals.icu、码表或骑行台开练。`,
          createdAt: nowIso,
          intent: 'plan_adjust',
          ...(profileUpdatedIcebreaker ? { profileUpdated: profileUpdatedIcebreaker } : {}),
          generatedPlanPreview: preview,
        };
        const nextMessages = [...history, userEntry, assistantEntry].slice(-MAX_COACH_CHAT_MESSAGES);
        const nextHistoryByDate: Record<string, CoachChatMessage[]> = {
          ...(st.coachChat?.historyByDate || {}),
        };
        nextHistoryByDate[dateYmd] = nextMessages;
        const priorDaysIce = countPriorDaysCoachTurns(st.coachChat, dateYmd);
        const nextTurnsIce = isQuotaFreeAction ? quotaBefore.used : quotaBefore.used + 1;
        st.coachChat = {
          date: dateYmd,
          turnsUsedToday: nextTurnsIce,
          totalTurnsUsed: priorDaysIce + nextTurnsIce,
          messages: nextMessages,
          historyByDate: nextHistoryByDate,
        };
        saveUserState(uid, st);
        const updatedDash = buildNutritionDashboardForDate(dateYmd, 0, 0, true);
        trackServerEvent('server_coach_zero_data_icebreaker', {
          userId: uid,
          path: pathname,
          durationMs: Date.now() - startedAt,
          props: { ftp: st.profile.ftp, weeklyHours: parsedHours, goal: goalKey, isPro },
        });
        return sendJson(
          res,
          200,
          {
            ok: true,
            message: assistantEntry,
            messages: nextMessages,
            quota: resolveCoachChatQuota(st.coachChat, dateYmd, isPro),
            activePlan: st.activePlan,
            generatedPlanPreview: preview,
            ...(profileUpdatedIcebreaker ? { profile: st.profile, profileUpdated: profileUpdatedIcebreaker } : {}),
            nutritionDashboard: updatedDash,
          },
          allowOrigin
        );
      }

      const llmOut = await generateDailyCoachChatReply({
        message: userMessage,
        todayYmd: dateYmd,
        localHour,
        athleteName,
        ftp: st.profile.ftp,
        weightKg: st.profile.weightKg,
        gender: st.profile.gender,
        isPro,
        recentActivities: st.activities || [],
        crossSportActivities: st.crossSportActivities || [],
        wellnessRecent: st.wellnessRecent,
        strengthActivities: st.strengthActivities,
        nutritionLogs: st.nutritionLogs,
        micronutrientLogs: st.micronutrientLogs,
        customFoods: st.customFoods || [],
        customFuelPantry: st.customFuelPantry,
        scheduledWorkouts: st.scheduledWorkouts || [],
        activePlan: st.activePlan || null,
        dashboard: nutritionBefore,
        todayPlannedTitle,
        todayPlannedWorkout,
        todayPlannedSummary,
        tomorrowWorkoutTitle,
        tomorrowWorkoutObj,
        tomorrowWorkoutSummary,
        coachMemory: isPro ? { ...getDefaultCoachMemory(), ...(st.coachMemory || {}) } : null,
        coachBrain: st.coachBrain,
        history,
        candidateWorkouts,
        catalogWorkouts: catalog,
        currentNutritionGoal: st.nutritionGoal || nutritionBefore.budget.goal,
        currentCustomDeficitKcal: st.customDeficitKcal ?? null,
        hydrateWorkout: hydrateWorkoutServerSide,
        enrichPlan: (plan) =>
          enrichPlanWithCoachNotes(plan, {
            ftp: st.profile.ftp,
            coachMemory: st.coachMemory,
            locale,
          }),
        allowCalendarWrite: allowCalendarWriteThisTurn,
        locale,
      });

      // LLM-first intent decision when live; regex heuristics strictly as offline (!live) fallback
      const isPureReminderFallback =
        /(?:每天|每日|定时|记得|帮我|请)?提醒我|(?:别|不要|不用|取消)(?:再)?提醒|remind me to|stop reminding/i.test(
          userMessage
        ) &&
        !/(?:刚|刚才|刚刚|已经|昨晚|昨天)(?:吃了|喝了)|just ate|already ate/i.test(userMessage);
      const isReminderOnlyTurn = llmOut.live
        ? llmOut.reminderOps.length > 0 && !llmOut.mealLog && llmOut.micronutrientLogs.length === 0
        : isPureReminderFallback;
      const yesterdayYmd = addDaysYmd(dateYmd, -1);
      const mealRef = resolveMealReferenceFromLogs({
        userMessage,
        todayMeals: nutritionBefore.meals || [],
        yesterdayMeals: st.nutritionLogs?.[yesterdayYmd] || [],
      });
      const llmMealTotalKcal = (llmOut.mealLog?.items || []).reduce((s, i) => s + (i.kcal || 0), 0);
      const llmMissedReferencedMeal = Boolean(
        mealRef.matched &&
          mealRef.referencedMeal &&
          mealRef.referencedMeal.totalKcal > 0 &&
          llmMealTotalKcal < mealRef.referencedMeal.totalKcal * 0.7
      );
      const llmClaimedMealWithoutItems = Boolean(
        llmOut.live &&
          !isReminderOnlyTurn &&
          (!llmOut.mealLog || llmOut.mealLog.items.length === 0) &&
          detectFalseMealLogClaim(llmOut.reply) &&
          (llmOut.intent === 'meal_log' || detectMealLogIntent(userMessage) || mealRef.matched)
      );
      const shouldAutoLogMeal = llmOut.live
        ? Boolean(
            (llmOut.mealLog && llmOut.mealLog.items.length > 0) ||
              llmMissedReferencedMeal ||
              llmClaimedMealWithoutItems ||
              (mealRef.matched && Boolean(mealRef.referencedMeal || mealRef.extraText))
          )
        : !isPureReminderFallback && (detectMealLogIntent(userMessage) || mealRef.matched);

      let loggedMealPayload: CoachChatLoggedMeal | null = null;
      let matchedCustomFoodsInChat: CustomFoodItem[] = [];
      let updatedDashboard = nutritionBefore;
      let replyText = llmOut.reply;
      let resolvedIntent = llmOut.intent || (shouldAutoLogMeal ? 'meal_log' : 'general_coach');
      let recommendedWorkout: Workout | null = null;
      let recommendedTargetDate: string | null = null;
      let memoryUpdated = false;
      let updatedMemory = null as typeof st.coachMemory | null;
      let didAmendLastMeal = false;

      // Priority 0: In-place amendment of a just-logged meal (e.g. "win黑胶是45g碳水的")
      if (!isReminderOnlyTurn) {
        const amendRes = await applyCoachChatMealAmendment({
          uid,
          dateYmd,
          userMessage,
          history,
          llmOut,
          customFoods: st.customFoods || [],
          locale,
        });
        if (amendRes.amended && amendRes.updatedEntry && amendRes.loggedMealPayload) {
          didAmendLastMeal = true;
          resolvedIntent = 'meal_log';
          st.nutritionLogs = getUserState(uid).nutritionLogs;
          updatedDashboard = buildNutritionDashboardForDate(dateYmd, 0, 0, true);
          loggedMealPayload = amendRes.loggedMealPayload;
          trackServerEvent('server_coach_chat_nutrition_autolog', {
            userId: uid,
            path: pathname,
            props: {
              slot: amendRes.updatedEntry.slot,
              totalKcal: amendRes.updatedEntry.totalKcal,
              carbG: amendRes.updatedEntry.carbG,
              proteinG: amendRes.updatedEntry.proteinG,
              source: amendRes.loggedMealPayload.source || 'ai',
              amended: true,
              isPro,
            },
          });
          if (!llmOut.live || !replyText) {
            replyText = isEn
              ? `Updated that meal entry to ~${amendRes.updatedEntry.totalKcal} kcal (C ${amendRes.updatedEntry.carbG}g · P ${amendRes.updatedEntry.proteinG}g · F ${amendRes.updatedEntry.fatG}g).`
              : `已按修正后的规格更新刚才那顿记录：合计约 ${amendRes.updatedEntry.totalKcal} kcal（碳水 ${amendRes.updatedEntry.carbG}g · 蛋白 ${amendRes.updatedEntry.proteinG}g · 脂肪 ${amendRes.updatedEntry.fatG}g）。`;
          }
        }
      }

      if (!didAmendLastMeal && shouldAutoLogMeal) {
        resolvedIntent = 'meal_log';
        const rawFoodText = stripSaveComboCommand(
          llmOut.mealLog?.rawText || stripMealCommandWrapper(userMessage)
        ) || stripMealCommandWrapper(userMessage);
        const mealSlot: MealSlot = llmOut.mealLog?.slot || inferMealSlotFromText(userMessage, localHour);

        // Guardrail: when rider references an earlier meal ("晚上也吃了中午同样的饭 外加20g饼干")
        // and the LLM returned empty mealLog OR omitted the referenced meal's calories, deterministically
        // clone the referenced meal's exact items and parse any appended extra food.
        let clonedRefItems: FoodItemEstimate[] = [];
        let extraItemsFromRef: FoodItemEstimate[] = [];
        let missingRefOnlyLoggedExtra = false;

        if (mealRef.matched && mealRef.referencedMeal && llmMissedReferencedMeal) {
          clonedRefItems = (mealRef.referencedMeal.items || []).map((it) => ({ ...it }));
          if (clonedRefItems.length === 0 && mealRef.referencedMeal.totalKcal > 0) {
            clonedRefItems = [
              {
                name: mealRef.referencedMeal.rawText.slice(0, 28) || (isEn ? 'Same meal' : '同款餐食'),
                portion: isEn ? '1 meal' : '1份',
                kcal: mealRef.referencedMeal.totalKcal,
                carbG: mealRef.referencedMeal.carbG,
                proteinG: mealRef.referencedMeal.proteinG,
                fatG: mealRef.referencedMeal.fatG,
                source: 'custom',
              },
            ];
          }
          if (llmOut.mealLog && llmOut.mealLog.items.length > 0 && llmMealTotalKcal < mealRef.referencedMeal.totalKcal * 0.7) {
            // LLM only emitted the extra item(s) (e.g. 20g biscuits) — keep them alongside cloned lunch
            extraItemsFromRef = llmOut.mealLog.items;
          } else if (mealRef.extraText) {
            const customExtra = matchCustomFoodsFromMealText(mealRef.extraText, st.customFoods || []);
            matchedCustomFoodsInChat.push(...customExtra.matchedCustomFoods);
            extraItemsFromRef.push(...customExtra.matchedItems);
            if (customExtra.unmatchedClauses.length > 0) {
              const restExtraText = customExtra.unmatchedClauses.join(isEn ? ', ' : '、');
              const parsedExtra = await parseMealWithAi(restExtraText, mealSlot, locale, st.customFoods || []);
              if (parsedExtra.items.length > 0) {
                extraItemsFromRef.push(...parsedExtra.items);
              } else {
                extraItemsFromRef.push(
                  ...(isEn ? fallbackParseEnglishMeal(restExtraText) : fallbackParseChineseMeal(restExtraText))
                );
              }
            }
          }
        } else if (mealRef.matched && !mealRef.referencedMeal && (!llmOut.mealLog || llmOut.mealLog.items.length === 0)) {
          // Rider referenced e.g. "中午同样的饭 外加20g饼干", but no lunch exists in today's logs!
          // Never fabricate lunch or let the reply claim lunch was logged; log only explicit extra items and ask.
          if (mealRef.extraText) {
            const parsedExtra = await parseMealWithAi(mealRef.extraText, mealSlot, locale, st.customFoods || []);
            extraItemsFromRef =
              parsedExtra.items.length > 0
                ? parsedExtra.items
                : isEn
                  ? fallbackParseEnglishMeal(mealRef.extraText)
                  : fallbackParseChineseMeal(mealRef.extraText);
            if (extraItemsFromRef.length > 0) {
              missingRefOnlyLoggedExtra = true;
            }
          }
        }

        let finalItems: FoodItemEstimate[] = [];
        let mealSource: 'ai' | 'custom' | 'fallback' = 'ai';
        let aiNote = llmOut.mealLog?.note || '';

        if (clonedRefItems.length > 0 || missingRefOnlyLoggedExtra) {
          finalItems = [...clonedRefItems, ...extraItemsFromRef];
          mealSource = clonedRefItems.length > 0 ? 'custom' : extraItemsFromRef.some((x) => x.source === 'ai') ? 'ai' : 'fallback';
          aiNote =
            clonedRefItems.length > 0
              ? isEn
                ? 'Cloned from earlier meal log'
                : '已按同款餐食准确克隆热量'
              : isEn
                ? 'Logged explicit extra item only (referenced earlier meal not found)'
                : '仅记录明确食物（未查到被引用的前餐记录）';
        } else {
          // Priority 1: Always match user's custom food table first (exact saved macros & linked micronutrients)
          const { matchedItems, unmatchedClauses, matchedCustomFoods } = matchCustomFoodsFromMealText(
            rawFoodText,
            st.customFoods || []
          );
          matchedCustomFoodsInChat = [...matchedCustomFoods];

          // Also match if the live LLM resolved a fuzzy custom-food name in mealLog.items
          if (matchedCustomFoodsInChat.length === 0 && llmOut.mealLog?.items.length && (st.customFoods || []).length > 0) {
            const itemNamesLower = new Set(llmOut.mealLog.items.map((i) => i.name.trim().toLowerCase()));
            for (const cf of st.customFoods || []) {
              if (itemNamesLower.has(cf.name.trim().toLowerCase())) {
                matchedCustomFoodsInChat.push(cf);
              }
            }
          }

          let restItems: typeof matchedItems = [];
          if (unmatchedClauses.length > 0) {
            if (matchedItems.length === 0 && llmOut.mealLog && llmOut.mealLog.items.length > 0) {
              restItems = llmOut.mealLog.items;
              mealSource = 'ai';
            } else {
              const restText = unmatchedClauses.join(isEn ? ', ' : '、');
              const parsed = await parseMealWithAi(restText, mealSlot, locale, st.customFoods || []);
              if (parsed.items.length > 0) {
                restItems = parsed.items;
                mealSource = parsed.items.some((x) => x.source === 'ai') ? 'ai' : 'fallback';
                aiNote = parsed.aiNote || aiNote;
              } else {
                restItems = isEn ? fallbackParseEnglishMeal(restText) : fallbackParseChineseMeal(restText);
                mealSource = 'fallback';
              }
            }
          } else if (matchedItems.length > 0) {
            mealSource = 'custom';
            aiNote = isEn
              ? `Matched ${matchedItems.length} item(s) from your saved foods`
              : `已优先按你的自定义食物表匹配 ${matchedItems.length} 项`;
          } else if (llmOut.mealLog && llmOut.mealLog.items.length > 0) {
            restItems = llmOut.mealLog.items;
            mealSource = 'ai';
          }

          finalItems = [...matchedItems, ...restItems];
        }

        if (finalItems.length > 0) {
          const isDuplicateRetry = shouldSkipDuplicateMealLog({
            userMessage,
            replyText,
            mealSlot,
            rawFoodText,
            candidateItems: finalItems,
            existingDayMeals: st.nutritionLogs?.[dateYmd] || [],
            recentChatMessages: history,
          });

          if (!isDuplicateRetry) {
            const entry = {
              id: `meal_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              date: dateYmd,
              slot: mealSlot,
              rawText: rawFoodText.slice(0, 140),
              items: finalItems,
              totalKcal: finalItems.reduce((s, i) => s + i.kcal, 0),
              carbG: finalItems.reduce((s, i) => s + i.carbG, 0),
              proteinG: finalItems.reduce((s, i) => s + i.proteinG, 0),
              fatG: finalItems.reduce((s, i) => s + i.fatG, 0),
              aiNote,
              createdAt: new Date().toISOString(),
            };

            if (!st.nutritionLogs) st.nutritionLogs = {};
            if (!st.nutritionLogs[dateYmd]) st.nutritionLogs[dateYmd] = [];
            st.nutritionLogs[dateYmd].unshift(entry);
            saveUserState(uid, st);
            updatedDashboard = buildNutritionDashboardForDate(dateYmd, 0, 0, true);

            loggedMealPayload = {
              mealId: entry.id,
              date: dateYmd,
              slot: mealSlot,
              rawText: entry.rawText,
              items: entry.items,
              totalKcal: entry.totalKcal,
              carbG: entry.carbG,
              proteinG: entry.proteinG,
              fatG: entry.fatG,
              aiNote: entry.aiNote,
              source: mealSource,
            };

            trackServerEvent('server_coach_chat_nutrition_autolog', {
              userId: uid,
              path: pathname,
              props: {
                slot: mealSlot,
                totalKcal: entry.totalKcal,
                carbG: entry.carbG,
                proteinG: entry.proteinG,
                source: mealSource,
                isPro,
              },
            });

            if (missingRefOnlyLoggedExtra) {
              const refZh =
                mealRef.referencedLabel === 'breakfast'
                  ? '早餐'
                  : mealRef.referencedLabel === 'yesterday'
                    ? '昨日'
                    : '午餐';
              const extraNames = extraItemsFromRef.map((i) => `${i.name}(${i.portion})`).join('、');
              replyText = isEn
                ? `No earlier ${mealRef.referencedLabel || 'meal'} log found to copy, so I logged ${extraNames} (${entry.totalKcal} kcal) for now. Tell me what you had earlier and I'll add it right away.`
                : `今日暂未查到${refZh}记录，先帮你记上了「${extraNames}」；补一句${refZh}吃了什么，我立刻一并加上。`;
            } else if (!llmOut.live || !replyText) {
              replyText = buildDeterministicMealCoachReply({
                meal: entry,
                dashboard: updatedDashboard,
                tomorrowWorkoutTitle,
                locale,
              });
            }
          } else if (!replyText) {
            replyText = isEn
              ? 'Already logged this meal just now — no need to log it twice.'
              : '这顿刚才已经记好了，不用重复记。';
          }
        }
      } else if (mealRef.matched && !mealRef.referencedMeal && detectFalseMealLogClaim(replyText)) {
        const refZh =
          mealRef.referencedLabel === 'breakfast'
            ? '早餐'
            : mealRef.referencedLabel === 'yesterday'
              ? '昨日'
              : '午餐';
        replyText = isEn
          ? `I don't see an earlier ${mealRef.referencedLabel || 'meal'} logged yet, so nothing was recorded. Tell me what you ate and I'll log the exact calories.`
          : `系统里暂未查到你的${refZh}记录，因此尚未计入热量。直接告诉我这顿具体吃了什么，我马上帮你准确入账。`;
      }

      if (!replyText) {
        const fallbackPack = getSafeCandidatePack();
        const wantsLightSpin = /排酸|短骑|30分|45分|short recovery|easy spin/.test(
          userMessage.toLowerCase()
        );
        const detCandidate = wantsLightSpin
          ? fallbackPack.candidates[fallbackPack.candidates.length - 1] || fallbackPack.primaryCandidate
          : fallbackPack.primaryCandidate;
        const det = buildDeterministicCoachChatReply({
          message: userMessage,
          activities: st.activities || [],
          ftp: st.profile.ftp,
          weightKg: st.profile.weightKg,
          todayYmd: dateYmd,
          dashboard: updatedDashboard,
          todayPlannedTitle,
          todayPlannedWorkout,
          todayPlannedSummary,
          tomorrowWorkoutTitle,
          tomorrowWorkoutObj,
          tomorrowWorkoutSummary,
          hadQualityPrevDayForTarget: fallbackPack.hadQualityPrevDay,
          targetHabitDurationMin: fallbackPack.targetHabitMin,
          candidateWorkout: detCandidate,
          locale,
        });
        resolvedIntent = det.intent;
        replyText = det.reply;
        recommendedWorkout = det.recommendedWorkout;
        recommendedTargetDate = det.recommendedTargetDate;
      } else if (llmOut.compiledPreviewWorkout || llmOut.recommendedWorkoutId) {
        // The model decided the recommendation after querying the calendar tools itself — trust its
        // pick and its date (any day, not just today/tomorrow). Only skip the card on utility turns.
        const isLightUtilityTurn =
          isReminderOnlyTurn ||
          resolvedIntent === 'meal_log' ||
          Boolean(llmOut.saveCustomFood);
        if (!isLightUtilityTurn) {
          const pool = catalog.length > 0 ? catalog : getSafeCandidatePack().candidates;
          const picked =
            llmOut.compiledPreviewWorkout ||
            (llmOut.compiledPreviewWorkouts || []).find((w) => w.id === llmOut.recommendedWorkoutId) ||
            pool.find((w) => w.id === llmOut.recommendedWorkoutId) ||
            candidateWorkouts.find((w) => w.id === llmOut.recommendedWorkoutId) ||
            null;
          recommendedWorkout = picked ? hydrateWorkoutServerSide(picked) : null;
          recommendedTargetDate = recommendedWorkout
            ? llmOut.recommendedTargetDate ||
              (llmOut.recommendedTargetDay === 'tomorrow' ? tomorrowYmd : dateYmd)
            : null;
        }
      }

      // Global Unified Coach Brain write-back (LLM structured actions + deterministic guardrails & plugins)
      let loggedStrengthPayload: CoachChatLoggedStrength | null = null;
      let loggedCrossSportPayload: import('../../src/types.ts').CoachChatLoggedCrossSport | null = null;
      let loggedMicronutrientsPayload: CoachChatLoggedMicronutrients | null = null;
      const pendingOps: CoachMemoryOp[] = [...(llmOut.memoryOps || [])];

      let autoRevertedCalendar = false;
      if (wantsCalendarFreezeOrRollback) {
        const freezeOp = buildMemoryOpFromCoachNote({
          note: '本周课表按原计划保留，不自动改课',
          userMessage,
          todayYmd: dateYmd,
          sourcePlugin: 'brain:daily-chat',
        });
        if (freezeOp) pendingOps.push(freezeOp);

        // If today's chat has an un-undone coach calendar edit, actually revert it to the original plan!
        for (let i = history.length - 1; i >= 0; i--) {
          const rec = history[i]?.scheduledCalendar;
          if (rec && !rec.undone) {
            const removeIds = new Set([
              ...rec.addedItems.map((x) => x.itemId),
              ...(rec.clearedOverrideIds || []),
            ]);
            const removedAdded = (st.scheduledWorkouts || []).filter((item) => item && removeIds.has(item.id));
            const kept = (st.scheduledWorkouts || []).filter((item) => item && !removeIds.has(item.id));
            const restoredPrev = (rec.previousItems || []).map((p) => ({ ...p }));
            if (st.connections?.icu?.connected) {
              const icuDeletes = removedAdded
                .filter((item) => item.icuSyncedWorkoutId)
                .map((item) => deleteIcuPlannedEvent(uid, String(item.icuSyncedWorkoutId)).catch(() => null));
              const icuRestores = restoredPrev
                .filter((prev) => prev.icuSyncedWorkoutId && prev.workout)
                .map(async (prev) => {
                  try {
                    const pushed = await syncNativeWorkoutToIcu(uid, {
                      workout: hydrateWorkoutServerSide(prev.workout),
                      dateYmd: prev.date,
                    });
                    if (pushed.event?.id) {
                      prev.icuSyncedWorkoutId = String(pushed.event.id);
                      prev.lastSyncedAt = new Date().toISOString();
                    }
                  } catch {
                    // Best-effort restore
                  }
                });
              await Promise.allSettled([...icuDeletes, ...icuRestores]);
            }
            st.scheduledWorkouts = [...kept, ...restoredPrev].sort((a, b) =>
              a.date.localeCompare(b.date)
            );
            history[i] = { ...history[i], scheduledCalendar: { ...rec, undone: true } };
            saveUserState(uid, st);
            updatedDashboard = buildNutritionDashboardForDate(dateYmd, 0, 0, true);
            autoRevertedCalendar = true;
            break;
          }
        }
      }

      // Capture implicit verbal pushback / correction into the online negative-feedback flywheel
      const pushbackSig = detectVerbalPushbackSignal(userMessage);
      if (pushbackSig.matched || wantsCalendarFreezeOrRollback) {
        const lastCoachMsg = [...history].reverse().find((m) => m.role === 'assistant');
        recordCoachImplicitFeedback({
          userId: uid,
          signalKind: 'verbal_pushback_or_retraction',
          surface: 'daily_chat',
          userPrompt: userMessage,
          priorCoachReply: lastCoachMsg?.content,
          detail: pushbackSig.triggerPhrase || 'calendar_freeze_rollback',
        });
        trackServerEvent('server_coach_implicit_negative_feedback', {
          userId: uid,
          path: pathname,
          props: {
            signalKind: 'verbal_pushback_or_retraction',
            trigger: pushbackSig.triggerPhrase || 'calendar_freeze_rollback',
          },
        });
      }

      // Mark completed agreed workout loop as followed-up once rider interacts after completing that ride
      const completedLoopHit = findCompletedAgreedWorkoutLoop({
        brain: preBrain,
        activities: st.activities || [],
        todayYmd: dateYmd,
      });
      if (completedLoopHit) {
        pendingOps.push({
          op: 'resolve_pending_loop',
          id: completedLoopHit.loop.id,
          followedUpRideId: completedLoopHit.matchedRide.id,
        });
      }

      if (activeAbChoice) {
        pendingOps.push({
          op: 'resolve_pending_loop',
          id: activeAbChoice.loop.id,
        });
      }

      const isConsultativeAbProposalTurn =
        !wantsCalendarFreezeOrRollback &&
        !activeAbChoice &&
        isConsultativeSingleDayAdjustQuery({
          userMessage,
          hasTodayPlannedWorkout: Boolean(todayPlannedTitle),
        });
      if (isConsultativeAbProposalTurn && todayPlannedTitle) {
        const chatDossierForAb = buildAthleteDossier({
          activities: st.activities || [],
          wellnessRecent: st.wellnessRecent,
          strengthActivities: st.strengthActivities,
          nutritionLogs: st.nutritionLogs,
          scheduledWorkouts: st.scheduledWorkouts,
          ftp: st.profile.ftp,
          weightKg: st.profile.weightKg,
          todayYmd: dateYmd,
          coachMemory: st.coachMemory,
          coachBrain: preBrain,
        });
        const isRedlineFatigued =
          chatDossierForAb.baselines.consecutiveRhrRiseDays >= 2 ||
          (chatDossierForAb.baselines.hrvDropPct !== null && chatDossierForAb.baselines.hrvDropPct >= 10) ||
          chatDossierForAb.baselines.tsb <= -18;
        const hasUpcomingBig =
          (st.scheduledWorkouts || []).some(
            (s) =>
              s &&
              s.status === 'planned' &&
              s.date > dateYmd &&
              s.date <= shiftYmdUtc(dateYmd, 3) &&
              ((s.workout?.duration_seconds || 0) >= 7200 || isHighIntensityWorkout(s.workout, s.title))
          ) ||
          Boolean(
            st.activePlan?.appliedToCalendar === true &&
              st.activePlan.days?.some(
                (d) =>
                  d.date > dateYmd &&
                  d.date <= shiftYmdUtc(dateYmd, 3) &&
                  (d.dayType === 'quality' || d.dayType === 'long')
              )
          );
        const abLoop = buildConsultativeAbProposalLoop({
          todayYmd: dateYmd,
          todayPlannedTitle,
          isFatiguedOrRedline: isRedlineFatigued,
          hasUpcomingBigWeekendOrQuality: hasUpcomingBig,
        });
        pendingOps.push({ op: 'upsert_pending_loop', loop: abLoop });
        if (!llmOut.live) {
          const traj = chatDossierForAb.baselines.wellnessTrajectoryZh || `近 3 天累计 ${chatDossierForAb.baselines.recent3dTss} TSS`;
          replyText = isEn
            ? `Looking at your recent trend (${chatDossierForAb.baselines.wellnessTrajectoryEn || `3d ${chatDossierForAb.baselines.recent3dTss} TSS`}), adjusting today’s "${todayPlannedTitle}" is the smart call.\n\n${abLoop.optionA?.labelEn}\n${abLoop.optionB?.labelEn}\n\nReply A or B and I’ll update your Calendar right away.`
            : `刚看了眼你的恢复数据（${traj}），今天原定的「${todayPlannedTitle}」确实建议收一脚。\n\n${abLoop.optionA?.labelZh}\n${abLoop.optionB?.labelZh}\n\n你想走 A 还是 B？回我一个字母就帮你更新到日历 😊`;
          resolvedIntent = 'plan_adjust';
        }
      }

      // Plugin: Bidirectional Training Calendar Scheduler (single-day & full-week scheduling / clearing)
      let scheduledCalendarPayload: import('../../src/types.ts').CoachChatScheduledCalendar | null = null;
      let freeGatedWeekPlanPayload: import('../../src/types.ts').CoachChatWeekPlanCardData | null = null;
      if (
        allowCalendarWriteThisTurn &&
        !isReminderOnlyTurn &&
        resolvedIntent !== 'meal_log' &&
        !loggedMealPayload
      ) {
        // The model reads the rider's own minute cap / rest-period state out of the message; the
        // regexes below stay only as the fallback when the model didn't state it.
        const explicitTodayMinOverride =
          llmOut.todayMinOverride ?? extractExplicitTodayPlannedMin(userMessage);
        const recentUserMsgs = history
          .filter((m) => m.role === 'user')
          .slice(-4)
          .map((m) => m.content);
        const restModeByRegex = detectRestPeriodMode({
          userMessage,
          recentUserMessages: recentUserMsgs,
          coachBrain: st.coachBrain,
          coachMemory: st.coachMemory,
        });
        const restModeForTurn =
          llmOut.restPeriodDeclared && !restModeByRegex.isRestPeriod
            ? { ...restModeByRegex, isRestPeriod: true, keepShortIntensity: true }
            : restModeByRegex;
        const effectiveCalOps =
          // Model said this is a consultative turn -> never fall back to regex-built ops.
          llmOut.consultativeOnly === true
            ? []
            : buildFallbackCalendarOpsIfNeeded({
                userMessage,
                recentUserMessages: recentUserMsgs,
                existingOps: llmOut.calendarOps || [],
                opsFromTools: Boolean(llmOut.calendarOpsFromTools),
                todayYmd: dateYmd,
                activities: st.activities || [],
                scheduledWorkouts: st.scheduledWorkouts || [],
                activePlan: st.activePlan || null,
                strengthActivities: st.strengthActivities || [],
                coachBrain: st.coachBrain,
                coachMemory: st.coachMemory,
                locale,
              });
        if (effectiveCalOps.length > 0) {
          const calExec = executeCoachCalendarOps({
            ops: effectiveCalOps,
            todayYmd: dateYmd,
            scheduledWorkouts: st.scheduledWorkouts || [],
            recentActivities: st.activities || [],
            activePlan: st.activePlan || null,
            catalog,
            hydrateWorkout: hydrateWorkoutServerSide,
            explicitTodayMinOverride,
            wellnessRecent: st.wellnessRecent,
          });
          if (calExec.receipt && !isPro && calExec.receipt.addedItems.length >= 3) {
            // Free-tier "Preview Free -> Multi-Day Batch Execution Pro Gate":
            // Render the full bespoke 7-day WeekPlanCard so the rider sees every workout & TSS,
            // and gate the 1-click batch calendar apply onto Pro.
            freeGatedWeekPlanPayload = {
              ...buildWeekPlanCardFromScheduledEntries({
                entries: calExec.receipt.addedItems,
                locale,
              }),
              applied: false,
            };
            resolvedIntent = 'plan_adjust';
            recommendedWorkout = null;
            recommendedTargetDate = null;
            trackServerEvent('server_pro_gate_week_schedule_preview', {
              userId: uid,
              path: pathname,
              props: { addedCount: calExec.receipt.addedItems.length },
            });
          } else if (calExec.receipt) {
            st.scheduledWorkouts = calExec.nextScheduledWorkouts;
            saveUserState(uid, st);
            if (st.connections?.icu?.connected && Array.isArray(calExec.receipt.previousItems)) {
              const prevWithIcu = calExec.receipt.previousItems.filter((p) => p && p.icuSyncedWorkoutId);
              if (prevWithIcu.length > 0) {
                await Promise.allSettled(
                  prevWithIcu.map((p) => deleteIcuPlannedEvent(uid, String(p.icuSyncedWorkoutId)))
                );
              }
            }
            scheduledCalendarPayload = calExec.receipt;
            const agreedWorkoutLoop = buildAgreedWorkoutLoopFromReceipt(calExec.receipt, dateYmd);
            if (agreedWorkoutLoop) {
              pendingOps.push({ op: 'upsert_pending_loop', loop: agreedWorkoutLoop });
            }
            const yesterdayYmdForLoop = addDaysYmd(dateYmd, -1);
            for (const l of preBrain.pendingLoops || []) {
              if (l && l.kind === 'agreed_workout' && !l.resolvedAt && l.targetDate === yesterdayYmdForLoop) {
                pendingOps.push({ op: 'resolve_pending_loop', id: l.id });
              }
            }
            if (!llmOut.live && activeAbChoice) {
              replyText = isEn
                ? `Done — applied ${activeAbChoice.chosen.labelEn} to your Training Calendar. Check how your RHR and HRV look tomorrow morning!`
                : `已按你选的${activeAbChoice.chosen.labelZh}更新到训练日历 🤝 今晚早点休息，明早扫一眼静息心率和 HRV 回弹情况～`;
            }
            resolvedIntent = 'plan_adjust';
            // Suppress duplicate single-workout card when calendar items were directly scheduled
            recommendedWorkout = null;
            recommendedTargetDate = null;
            updatedDashboard = buildNutritionDashboardForDate(dateYmd, 0, 0, true);

            const rawSchedSignature = (llmOut.calendarOps || [])
              .map((o) => `${o.action}:${o.date}:${o.focus || ''}:${o.durationMin || ''}`)
              .join(',');
            const effSchedSignature = [
              ...calExec.receipt.clearedDates.map((d) => `clear:${d}::`),
              ...calExec.receipt.addedItems.map((a) => `schedule:${a.date}:${a.category}:${a.durationMin}`),
            ].join(',');
            const opsSynthesizedOrRepaired =
              (llmOut.calendarOps || []).length === 0 || rawSchedSignature !== effSchedSignature;

            if (!llmOut.live || opsSynthesizedOrRepaired) {
              const wdZh = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'];
              const wdEn = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
              const added = calExec.receipt.addedItems;
              const clearedTom = calExec.receipt.clearedDates.includes(tomorrowYmd);
              const qualityDays = added.filter(
                (x) =>
                  x.category === 'threshold' ||
                  x.category === 'sweetspot' ||
                  x.category === 'vo2max'
              );
              const qLabelsZh = qualityDays.map((x) => `${wdZh[getIsoWeekday(x.date)]}「${x.title}」`).join('、');
              const qLabelsEn = qualityDays.map((x) => `${wdEn[getIsoWeekday(x.date)]} "${x.title}"`).join(' & ');

              if (clearedTom) {
                const tomWdZh = wdZh[getIsoWeekday(tomorrowYmd)];
                const tomWdEn = wdEn[getIsoWeekday(tomorrowYmd)];
                const followZh =
                  added.length > 0
                    ? `重点课顺延到恢复满血后的${qLabelsZh || added.map((x) => `${wdZh[getIsoWeekday(x.date)]}「${x.title}」`).join('、')}${
                        added.length >= 2 && added[added.length - 1].category === 'endurance'
                          ? `，${wdZh[getIsoWeekday(added[added.length - 1].date)]}保留纯稳态有氧长骑`
                          : ''
                      }。`
                    : '等身体把这波连续负荷彻底消化完再上下一堂强度课。';
                const followEn =
                  added.length > 0
                    ? `Shifted your key session to fresh legs on ${qLabelsEn || added.map((x) => wdEn[getIsoWeekday(x.date)]).join('/')}.`
                    : 'Let your legs absorb this multi-day block before the next hard session.';
                replyText = isEn
                  ? `Stacking hard intervals right after yesterday’s threshold and today’s long aerobic ride is way too much fatigue — I cleared tomorrow (${tomWdEn}) to full rest on your Calendar. ${followEn}`
                  : `昨天刚顶完高强度课、今天再骑长距离有氧，连续负荷已经吃满了，明天绝不能再连续接强度课！已直接帮你在训练日历里把明天（${tomWdZh}）撤成彻底休息，${followZh}`;
              } else if (added.length >= 2 && restModeForTurn.isRestPeriod) {
                const totalMin = added.reduce((s, x) => s + x.durationMin, 0);
                const allDaysZh = added.map((x) => `${wdZh[getIsoWeekday(x.date)]}「${x.title}」(${x.durationMin}m)`).join('、');
                const allDaysEn = added.map((x) => `${wdEn[getIsoWeekday(x.date)]} "${x.title}" (${x.durationMin}m)`).join(', ');
                const replacedCnt = (calExec.receipt.previousItems || []).length;
                replyText = isEn
                  ? `Updated your rest-period schedule (${added.length} short rides, ${totalMin}m total${replacedCnt > 0 ? `, replaced ${replacedCnt} prior planned item(s)` : ''}): ${allDaysEn}. All other days are kept open for recovery.`
                  : `已按休息期减量降频重排 ${added.length} 节短课（共 ${totalMin} 分钟${replacedCnt > 0 ? `，已替换旧待骑 ${replacedCnt} 节` : ''}）：${allDaysZh}，其余天数全部留白休息。`;
              } else if (added.length >= 2) {
                const nextMonYmd = shiftYmdUtc(getMondayOfWeek(dateYmd), 7);
                const isNextWk = added.every((x) => x.date >= nextMonYmd);
                const scopeZh = isNextWk ? '下周训练日历' : '接下来几天的训练日历';
                const totalHrs =
                  Math.round((added.reduce((s, x) => s + x.durationMin, 0) / 60) * 10) / 10;
                const allDaysZh = added.map((x) => wdZh[getIsoWeekday(x.date)]).join('、');
                const allDaysEn = added.map((x) => wdEn[getIsoWeekday(x.date)]).join('/');
                const qDayNamesZh = qualityDays.map((x) => wdZh[getIsoWeekday(x.date)]).join('、');
                const qDayNamesEn = qualityDays.map((x) => wdEn[getIsoWeekday(x.date)]).join(' & ');
                replyText = isEn
                  ? `Matched your habitual riding rhythm (${allDaysEn}, ~${totalHrs}h total, keeping your usual rest days untouched) and scheduled ${added.length} workouts onto your Calendar${qDayNamesEn ? ` — placing focused quality work on ${qDayNamesEn} after full recovery` : ''}.`
                  : `已严格按你的习惯节奏与连续负荷恢复状态（${allDaysZh}骑行，共约 ${totalHrs} 小时，避开你的固定休息日）排进${scopeZh}：${
                      qDayNamesZh ? `重点强度放在恢复充分的${qDayNamesZh}，` : ''
                    }其余天数保持稳态纯有氧与长距离耐力。`;
              }
            }

            trackServerEvent('server_coach_chat_calendar_schedule', {
              userId: uid,
              path: pathname,
              props: {
                addedCount: calExec.receipt.addedItems.length,
                clearedCount: calExec.receipt.clearedDates.length,
                viaLlm: (llmOut.calendarOps || []).length > 0,
              },
            });
          }
        }
      }

      // 1-Sentence Automatic Micronutrient / Supplement Logging (LLM-first when live; regex fallback when offline!)
      // Also trigger any `linkedMicronutrients` from matched custom foods / supplement combos!
      if (
        matchedCustomFoodsInChat.length === 0 &&
        !isReminderOnlyTurn &&
        (!llmOut.live || llmOut.micronutrientLogs.length > 0 || Boolean(loggedMealPayload))
      ) {
        const probeMatch = matchCustomFoodsFromMealText(
          stripMealCommandWrapper(userMessage),
          st.customFoods || []
        );
        if (probeMatch.matchedCustomFoods.length > 0) {
          matchedCustomFoodsInChat = probeMatch.matchedCustomFoods;
        }
      }
      const linkedFromMatchedCustom = isReminderOnlyTurn
        ? []
        : sanitizeLinkedMicros(
            matchedCustomFoodsInChat.flatMap((cf) => cf.linkedMicronutrients || [])
          );
      const parsedMicro = llmOut.live
        ? buildMicronutrientEntriesFromLlmLogs({
            logs: llmOut.micronutrientLogs,
            todayYmd: dateYmd,
            localHour,
            message: userMessage,
            locale,
            source: 'chat',
          })
        : detectAndParseMicronutrientLog({
            message: userMessage,
            todayYmd: dateYmd,
            localHour,
            locale,
          });
      const linkedMicroEntries =
        linkedFromMatchedCustom.length > 0
          ? buildMicroEntriesFromLinked(linkedFromMatchedCustom, dateYmd, locale, 'chat')
          : [];
      const mergedMicroMap = new Map<MicronutrientKey, MicronutrientLogEntry>();
      // Put explicit LLM/parsed entries first so user-specified doses override combo defaults
      for (const e of [...(parsedMicro?.entries || []), ...linkedMicroEntries]) {
        if (!mergedMicroMap.has(e.key)) mergedMicroMap.set(e.key, e);
      }
      const mergedMicroEntries = Array.from(mergedMicroMap.values());
      const microLogDate = parsedMicro?.date || dateYmd;

      const isDuplicateTurnRefusal =
        detectDuplicateActionRefusal(replyText) && !isExplicitAdditiveIntake(userMessage);

      if (mergedMicroEntries.length > 0 && !isDuplicateTurnRefusal) {
        upsertMicronutrientEntries(uid, microLogDate, mergedMicroEntries);
        const freshMicroSt = getUserState(uid);
        st.micronutrientLogs = freshMicroSt.micronutrientLogs;
        if (microLogDate === dateYmd) {
          updatedDashboard = buildNutritionDashboardForDate(dateYmd, 0, 0, true);
        }
        loggedMicronutrientsPayload = {
          date: microLogDate,
          entries: mergedMicroEntries.map((e) => ({
            id: e.id,
            key: e.key,
            label: e.label,
            amountText: e.amountText,
          })),
          warningHint: parsedMicro?.warningHint || null,
        };
        pendingOps.push(
          ...buildMicronutrientPluginMemoryOps({ entries: mergedMicroEntries, date: microLogDate })
        );
        trackServerEvent('server_coach_chat_micronutrient_autolog', {
          userId: uid,
          path: pathname,
          props: {
            keys: mergedMicroEntries.map((e) => e.key),
            date: microLogDate,
            fromLinkedCustomFood: linkedMicroEntries.length > 0,
            viaLlm: llmOut.live,
          },
        });
      }

      // Auto-Save Reusable Combo / Food Library Entry (LLM-first when live; regex fallback when offline!)
      let savedCustomFoodPayload: CoachChatSavedCustomFood | null = null;
      if (llmOut.live) {
        if (llmOut.saveCustomFood) {
          const sf = llmOut.saveCustomFood;
          const microEntriesForCombo = loggedMicronutrientsPayload?.entries || [];
          const comboLinkedMicros = sanitizeLinkedMicros([
            ...sf.linkedMicronutrients,
            ...microEntriesForCombo.map((e) => ({ key: e.key, amountText: e.amountText })),
          ]);
          const comboName =
            sf.name ||
            composeComboFoodName(loggedMealPayload?.items || [], comboLinkedMicros, locale);
          const hasExplicitMacros =
            sf.kcal !== undefined ||
            sf.carbG !== undefined ||
            sf.proteinG !== undefined ||
            sf.fatG !== undefined;
          const savedFood = upsertCustomFoodInState(st, {
            name: comboName,
            unit: sf.unit || (isEn ? 'set' : '份'),
            kcal: hasExplicitMacros ? sf.kcal ?? loggedMealPayload?.totalKcal ?? 0 : loggedMealPayload?.totalKcal ?? 0,
            carbG: hasExplicitMacros ? sf.carbG ?? loggedMealPayload?.carbG ?? 0 : loggedMealPayload?.carbG ?? 0,
            proteinG: hasExplicitMacros ? sf.proteinG ?? loggedMealPayload?.proteinG ?? 0 : loggedMealPayload?.proteinG ?? 0,
            fatG: hasExplicitMacros ? sf.fatG ?? loggedMealPayload?.fatG ?? 0 : loggedMealPayload?.fatG ?? 0,
            linkedMicronutrients: comboLinkedMicros,
          });
          saveUserState(uid, st);
          updatedDashboard = buildNutritionDashboardForDate(dateYmd, 0, 0, true);
          savedCustomFoodPayload = {
            id: savedFood.id,
            name: savedFood.name,
            unit: savedFood.unit,
            kcal: savedFood.kcal,
            ...(savedFood.linkedMicronutrients?.length
              ? { linkedMicronutrients: savedFood.linkedMicronutrients }
              : {}),
          };
          if (loggedMealPayload) {
            loggedMealPayload = { ...loggedMealPayload, savedCustomFood: savedCustomFoodPayload };
          }
          trackServerEvent('server_nutrition_custom_food_save', {
            userId: uid,
            path: pathname,
            props: {
              via: 'coach_chat_llm_combo',
              kcal: savedFood.kcal,
              linkedMicroCount: comboLinkedMicros.length,
            },
          });
        }
      } else {
        const comboSaveIntent = detectSaveComboIntent(userMessage);
        if (comboSaveIntent.wantsSave && (loggedMealPayload || loggedMicronutrientsPayload)) {
          const mealItemsForCombo = loggedMealPayload?.items || [];
          const microEntriesForCombo = loggedMicronutrientsPayload?.entries || [];
          const comboName =
            comboSaveIntent.customName ||
            composeComboFoodName(mealItemsForCombo, microEntriesForCombo, locale);
          const comboLinkedMicros: CustomFoodLinkedMicro[] = microEntriesForCombo.map((e) => ({
            key: e.key,
            amountText: e.amountText,
          }));
          const savedFood = upsertCustomFoodInState(st, {
            name: comboName,
            unit: isEn ? 'set' : '份',
            kcal: loggedMealPayload?.totalKcal || 0,
            carbG: loggedMealPayload?.carbG || 0,
            proteinG: loggedMealPayload?.proteinG || 0,
            fatG: loggedMealPayload?.fatG || 0,
            linkedMicronutrients: comboLinkedMicros,
          });
          saveUserState(uid, st);
          updatedDashboard = buildNutritionDashboardForDate(dateYmd, 0, 0, true);
          savedCustomFoodPayload = {
            id: savedFood.id,
            name: savedFood.name,
            unit: savedFood.unit,
            kcal: savedFood.kcal,
            ...(savedFood.linkedMicronutrients?.length
              ? { linkedMicronutrients: savedFood.linkedMicronutrients }
              : {}),
          };
          if (loggedMealPayload) {
            loggedMealPayload = { ...loggedMealPayload, savedCustomFood: savedCustomFoodPayload };
          }
          trackServerEvent('server_nutrition_custom_food_save', {
            userId: uid,
            path: pathname,
            props: {
              via: 'coach_chat_combo_fallback',
              kcal: savedFood.kcal,
              linkedMicroCount: comboLinkedMicros.length,
            },
          });
        }
      }

      // 1-Sentence Automatic Strength Session Logging (LLM-first when live; regex fallback when offline!)
      const parsedStrength = llmOut.live
        ? llmOut.strengthLog
          ? buildStrengthRecordFromLlmLog({
              log: llmOut.strengthLog,
              todayYmd: dateYmd,
              weightKg: st.profile.weightKg,
            })
          : null
        : !loggedMealPayload
          ? detectAndParseStrengthLog({
              message: userMessage,
              todayYmd: dateYmd,
              weightKg: st.profile.weightKg,
              locale,
            })
          : null;
      if (parsedStrength && !isDuplicateTurnRefusal) {
        upsertStrengthActivities(uid, [parsedStrength.record]);
        const freshSt = getUserState(uid);
        st.strengthActivities = freshSt.strengthActivities;
        if (parsedStrength.record.date === dateYmd) {
          updatedDashboard = buildNutritionDashboardForDate(dateYmd, 0, 0, true);
        }
        loggedStrengthPayload = {
          strengthId: parsedStrength.record.id,
          date: parsedStrength.record.date,
          focus: parsedStrength.record.focus,
          durationMin: parsedStrength.record.durationMin,
          name: parsedStrength.record.name,
          rpe: parsedStrength.record.rpe ?? null,
          feel: parsedStrength.record.feel ?? null,
          bonusKcal: parsedStrength.bonusKcal,
          bonusProteinG: parsedStrength.bonusProteinG,
        };
        pendingOps.push(
          ...buildStrengthSyncPluginMemoryOps({
            strengthActivities: [parsedStrength.record],
            todayYmd: dateYmd,
          })
        );
        trackServerEvent('server_coach_chat_strength_autolog', {
          userId: uid,
          path: pathname,
          props: {
            focus: parsedStrength.record.focus,
            durationMin: parsedStrength.record.durationMin,
            date: parsedStrength.record.date,
            viaLlm: llmOut.live,
          },
        });
      }

      if (llmOut.crossSportLog && !isDuplicateTurnRefusal) {
        const xs = llmOut.crossSportLog;
        const crossRecord: import('../../src/types.ts').CrossSportActivityRecord = {
          id: `chat_xs_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          date: xs.date,
          startEpochSec: Math.floor(Date.now() / 1000),
          sport: xs.sport,
          name: xs.name,
          durationMin: xs.durationMin,
          ...(xs.distanceKm !== null ? { distanceKm: xs.distanceKm } : {}),
          tss: xs.tss,
          estKcal: xs.estKcal,
          ...(xs.rpe !== null ? { rpe: xs.rpe } : {}),
          isQuality: xs.isQuality,
          isStravaDerived: false,
          source: 'chat',
        };
        upsertCrossSportActivities(uid, [crossRecord]);
        const freshXsSt = getUserState(uid);
        st.crossSportActivities = freshXsSt.crossSportActivities;
        if (crossRecord.date === dateYmd) {
          updatedDashboard = buildNutritionDashboardForDate(dateYmd, 0, 0, true);
        }
        loggedCrossSportPayload = {
          crossId: crossRecord.id,
          date: crossRecord.date,
          sport: crossRecord.sport,
          name: crossRecord.name,
          durationMin: crossRecord.durationMin,
          ...(crossRecord.distanceKm !== undefined ? { distanceKm: crossRecord.distanceKm } : {}),
          tss: crossRecord.tss,
          estKcal: crossRecord.estKcal,
          ...(crossRecord.rpe !== undefined ? { rpe: crossRecord.rpe } : {}),
          isQuality: crossRecord.isQuality,
        };
        trackServerEvent('server_coach_chat_cross_sport_autolog', {
          userId: uid,
          path: pathname,
          props: {
            sport: crossRecord.sport,
            durationMin: crossRecord.durationMin,
            tss: crossRecord.tss,
            estKcal: crossRecord.estKcal,
            date: crossRecord.date,
          },
        });
      }
      if (isPro && llmOut.memoryNoteToAppend) {
        const noteOp = buildMemoryOpFromCoachNote({
          note: llmOut.memoryNoteToAppend,
          userMessage,
          todayYmd: dateYmd,
          sourcePlugin: 'brain:daily-chat',
        });
        if (
          noteOp &&
          !pendingOps.some(
            (o) =>
              (o.op === 'set_active_state' &&
                noteOp.op === 'set_active_state' &&
                o.stateKey === noteOp.stateKey) ||
              (o.op === 'upsert_fact' &&
                noteOp.op === 'upsert_fact' &&
                o.key === noteOp.key)
          )
        ) {
          pendingOps.push(noteOp);
        }
      }
      if (loggedMealPayload) {
        const chatDossier = buildAthleteDossier({
          activities: st.activities || [],
          wellnessRecent: st.wellnessRecent,
          strengthActivities: st.strengthActivities,
          ftp: st.profile.ftp,
          weightKg: st.profile.weightKg,
          todayYmd: dateYmd,
          coachMemory: st.coachMemory,
          coachBrain: st.coachBrain,
        });
        pendingOps.push(
          ...buildNutritionPluginMemoryOps({
            todayYmd: dateYmd,
            weightKg: st.profile.weightKg,
            gender: st.profile.gender,
            activities: st.activities || [],
            nutritionLogs: st.nutritionLogs,
            todayDashboard: updatedDashboard,
            dossier: chatDossier,
          })
        );
      }
      let memorySavedSummaries: string[] = [];
      let profileUpdatedPayload: import('../../src/types.ts').CoachChatProfileUpdateReceipt | null = null;
      if (llmOut.profileUpdate && llmOut.profileUpdate.changes.length > 0) {
        const after = llmOut.profileUpdate.after;
        st.profile.ftp = after.ftp;
        st.profile.weightKg = after.weightKg;
        if (st.activePlan?.input) {
          st.activePlan.input.ftp = after.ftp;
          st.activePlan.input.weightKg = after.weightKg;
        }
        st.nutritionGoal = after.nutritionGoal;
        st.customDeficitKcal = after.customDeficitKcal;
        profileUpdatedPayload = llmOut.profileUpdate;
        saveUserState(uid, st);
        updatedDashboard = buildNutritionDashboardForDate(dateYmd, 0, 0, true);
        trackServerEvent('server_coach_chat_profile_update', {
          userId: uid,
          path: pathname,
          props: {
            fields: llmOut.profileUpdate.changes.map((c) => c.field),
            ftp: after.ftp,
            weightKg: after.weightKg,
            nutritionGoal: after.nutritionGoal,
          },
        });
      }

      let generatedPlanPreviewPayload: import('../../src/types.ts').CoachChatPlanPreviewCardData | null = null;
      if (llmOut.generatedPlan) {
        st.activePlan = llmOut.generatedPlan;
        generatedPlanPreviewPayload = buildPlanPreviewCardData({
          plan: llmOut.generatedPlan,
          locale,
        });
        saveUserState(uid, st);
        trackServerEvent('server_coach_chat_plan_preview', {
          userId: uid,
          path: pathname,
          props: {
            totalWeeks: llmOut.generatedPlan.totalWeeks,
            goalMode: llmOut.generatedPlan.input.goalMode,
            targetLimiter: llmOut.generatedPlan.input.targetLimiter || null,
          },
        });
      }

      if (llmOut.updatedFuelPantry) {
        st.customFuelPantry = llmOut.updatedFuelPantry;
      }
      if (llmOut.fuelPantryToolCalls?.length) {
        trackServerEvent('server_coach_tool_fuel_pantry', {
          userId: uid,
          path: pathname,
          props: {
            surface: 'daily_chat',
            tools: llmOut.fuelPantryToolCalls.map((t) => t.name),
          },
        });
      }
      const curBrain = ensureCoachBrain(st.coachBrain, st.coachMemory, dateYmd);
      curBrain.initialIcebreakerSeen = true;
      if (pendingOps.length > 0) {
        const committed = commitGlobalMemoryOps({
          brain: curBrain,
          legacyMemory: st.coachMemory,
          ops: pendingOps,
          todayYmd: dateYmd,
        });
        st.coachBrain = committed.brain;
        memorySavedSummaries = isEn ? committed.savedSummariesEn : committed.savedSummariesZh;
        if (Object.keys(committed.legacyPatch).length > 0) {
          st.coachMemory = {
            ...getDefaultCoachMemory(),
            ...(st.coachMemory || {}),
            ...committed.legacyPatch,
            updatedAt: new Date().toISOString(),
          };
          updatedMemory = st.coachMemory;
          memoryUpdated = true;
        }
        if (memorySavedSummaries.length > 0) {
          memoryUpdated = true;
        }
      } else {
        st.coachBrain = curBrain;
      }

      const wasDuplicateMealSuppressed = Boolean(
        shouldAutoLogMeal && !didAmendLastMeal && !loggedMealPayload && detectDuplicateActionRefusal(replyText)
      );
      const prevUserCoachReaction =
        [...history]
          .reverse()
          .find((m) => m && m.role === 'user' && typeof m.coachReaction === 'string')?.coachReaction || null;
      const rawCoachReaction = wasDuplicateMealSuppressed
        ? null
        : sanitizeCoachReactionEmoji(llmOut.userReaction) ||
          inferDeterministicCoachReaction({
            userMessage,
            hasLoggedMeal: Boolean(loggedMealPayload),
            hasLoggedStrength: Boolean(loggedStrengthPayload),
            hasLoggedMicro: Boolean(loggedMicronutrientsPayload),
            hasScheduledCalendar: Boolean(scheduledCalendarPayload),
            isDuplicateRetry: wasDuplicateMealSuppressed,
          });
      const resolvedCoachReaction = (() => {
        if (!rawCoachReaction || rawCoachReaction !== prevUserCoachReaction) {
          return rawCoachReaction;
        }
        const rotationPool = loggedMealPayload
          ? ['😋', '🍲', '🍌', '✨']
          : loggedStrengthPayload || loggedCrossSportPayload
            ? ['💪', '🔥', '👏']
            : scheduledCalendarPayload || recommendedWorkout || llmOut.structuredCard
              ? ['🚴', '🎯', '⚡', '🤝']
              : ['🤝', '⚡', '✨', '🚴'];
        return rotationPool.find((e) => e !== prevUserCoachReaction) || rawCoachReaction;
      })();

      const nowIso = new Date().toISOString();
      const userEntry = {
        id: `cc_u_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        role: 'user' as const,
        content: userMessage,
        createdAt: nowIso,
        ...(resolvedCoachReaction ? { coachReaction: resolvedCoachReaction } : {}),
      };
      let hydratedStructuredCard = llmOut.structuredCard
        ? {
            ...llmOut.structuredCard,
            ...(llmOut.structuredCard.options
              ? {
                  options: llmOut.structuredCard.options.map((opt) => {
                    if (!opt.workoutId) return opt;
                    const pool = catalog.length > 0 ? catalog : getSafeCandidatePack().candidates;
                    const picked =
                      (llmOut.compiledPreviewWorkouts || []).find((w) => w.id === opt.workoutId) ||
                      pool.find((w) => w.id === opt.workoutId) ||
                      candidateWorkouts.find((w) => w.id === opt.workoutId) ||
                      null;
                    return picked
                      ? { ...opt, workout: hydrateWorkoutServerSide(picked) }
                      : opt;
                  }),
                }
              : {}),
          }
        : null;
      if (hydratedStructuredCard?.options?.some((opt) => Boolean(opt.workout))) {
        // Side-by-side option cards already embed each option's own workout chart; avoid showing a duplicate solo card below.
        recommendedWorkout = null;
        recommendedTargetDate = null;
      }

      const weekPlanCardPayload =
        freeGatedWeekPlanPayload ||
        (scheduledCalendarPayload && scheduledCalendarPayload.addedItems.length >= 2
          ? buildWeekPlanCardFromScheduledEntries({
              entries: scheduledCalendarPayload.addedItems,
              locale,
            })
          : null);

      const eligibleRidesForCard = filterLlmEligibleActivities(st.activities || []);
      const latestEligibleRide = [...eligibleRidesForCard].sort((a, b) => {
        const dc = (b.date || '').localeCompare(a.date || '');
        if (dc !== 0) return dc;
        return (b.startEpochSec || 0) - (a.startEpochSec || 0);
      })[0];
      const rideReviewCardPayload =
        resolvedIntent === 'ride_review' && latestEligibleRide
          ? buildRideReviewCardData(latestEligibleRide)
          : null;

      const fuelingPlanCardPayload = llmOut.fuelingPlan || null;

      const assistantEntry = {
        id: `cc_a_${Date.now() + 1}_${Math.random().toString(36).slice(2, 5)}`,
        role: 'assistant' as const,
        content: replyText,
        createdAt: nowIso,
        intent: resolvedIntent,
        ...(hydratedStructuredCard ? { structuredCard: hydratedStructuredCard } : {}),
        ...(fuelingPlanCardPayload ? { fuelingPlan: fuelingPlanCardPayload } : {}),
        ...(weekPlanCardPayload ? { weekPlan: weekPlanCardPayload } : {}),
        ...(rideReviewCardPayload ? { rideReview: rideReviewCardPayload } : {}),
        ...(profileUpdatedPayload ? { profileUpdated: profileUpdatedPayload } : {}),
        ...(generatedPlanPreviewPayload ? { generatedPlanPreview: generatedPlanPreviewPayload } : {}),
        loggedMeal: loggedMealPayload,
        loggedStrength: loggedStrengthPayload,
        ...(loggedCrossSportPayload ? { loggedCrossSport: loggedCrossSportPayload } : {}),
        loggedMicronutrients: loggedMicronutrientsPayload,
        ...(savedCustomFoodPayload ? { savedCustomFood: savedCustomFoodPayload } : {}),
        ...(scheduledCalendarPayload ? { scheduledCalendar: scheduledCalendarPayload } : {}),
        recommendedWorkout: recommendedWorkout || null,
        recommendedTargetDate: recommendedTargetDate || null,
        memoryUpdated,
        ...(memorySavedSummaries.length > 0 ? { memorySavedSummaries } : {}),
      };

      const nextMessages = [...history, userEntry, assistantEntry].slice(-MAX_COACH_CHAT_MESSAGES);
      const nextHistoryByDate: Record<string, import('../../src/types.ts').CoachChatMessage[]> = {
        ...(st.coachChat?.historyByDate || {}),
      };
      if (
        st.coachChat?.date &&
        st.coachChat.date !== dateYmd &&
        Array.isArray(st.coachChat.messages) &&
        st.coachChat.messages.length > 0
      ) {
        nextHistoryByDate[st.coachChat.date] = st.coachChat.messages;
      }
      nextHistoryByDate[dateYmd] = nextMessages;
      const keepDates = Object.keys(nextHistoryByDate).sort().slice(-14);
      const prunedHistoryByDate: Record<string, import('../../src/types.ts').CoachChatMessage[]> = {};
      for (const d of keepDates) prunedHistoryByDate[d] = nextHistoryByDate[d];

      const priorDaysMain = countPriorDaysCoachTurns(st.coachChat, dateYmd);
      const nextTurnsMain = isQuotaFreeAction ? quotaBefore.used : quotaBefore.used + 1;
      st.coachChat = {
        date: dateYmd,
        turnsUsedToday: nextTurnsMain,
        totalTurnsUsed: priorDaysMain + nextTurnsMain,
        messages: nextMessages,
        historyByDate: prunedHistoryByDate,
      };
      saveUserState(uid, st);

      const quotaAfter = resolveCoachChatQuota(st.coachChat, dateYmd, isPro);
      trackServerEvent('server_coach_chat', {
        userId: uid,
        path: pathname,
        durationMs: Date.now() - startedAt,
        props: {
          intent: resolvedIntent,
          isPro,
          live: llmOut.live,
          autoLoggedMeal: Boolean(loggedMealPayload),
          hasWorkoutRec: Boolean(
            recommendedWorkout ||
              hydratedStructuredCard?.options?.some((opt) => Boolean(opt.workout))
          ),
          scheduledCalendarCount: scheduledCalendarPayload?.addedItems.length || 0,
          memoryUpdated,
          source: body.source || 'input',
          chipId: body.chipId || null,
        },
      });

      const nutritionMutated = Boolean(
        loggedMealPayload ||
          loggedStrengthPayload ||
          loggedCrossSportPayload ||
          loggedMicronutrientsPayload ||
          savedCustomFoodPayload ||
          scheduledCalendarPayload ||
          profileUpdatedPayload
      );
      const brainMutated = pendingOps.length > 0;

      const appEntry = readCompiledDistEntryScript();
      return sendJson(
        res,
        200,
        {
          ok: true,
          ...(appEntry ? { appEntry } : {}),
          message: assistantEntry,
          messages: nextMessages,
          quota: quotaAfter,
          ...(fuelingPlanCardPayload ? { fuelingPlan: fuelingPlanCardPayload } : {}),
          ...(weekPlanCardPayload ? { weekPlan: weekPlanCardPayload } : {}),
          ...(rideReviewCardPayload ? { rideReview: rideReviewCardPayload } : {}),
          ...(profileUpdatedPayload ? { profileUpdated: profileUpdatedPayload, profile: st.profile } : {}),
          ...(generatedPlanPreviewPayload
            ? { generatedPlanPreview: generatedPlanPreviewPayload, activePlan: st.activePlan }
            : {}),
          loggedMeal: loggedMealPayload,
          loggedStrength: loggedStrengthPayload,
          ...(loggedCrossSportPayload ? { loggedCrossSport: loggedCrossSportPayload } : {}),
          loggedMicronutrients: loggedMicronutrientsPayload,
          savedCustomFood: savedCustomFoodPayload,
          scheduledCalendar: scheduledCalendarPayload,
          ...(scheduledCalendarPayload || autoRevertedCalendar
            ? { scheduledWorkouts: st.scheduledWorkouts || [] }
            : {}),
          ...(nutritionMutated ? { nutritionDashboard: updatedDashboard } : {}),
          ...(brainMutated ? { coachBrain: st.coachBrain } : {}),
          ...(llmOut.updatedFuelPantry ? { customFuelPantry: st.customFuelPantry } : {}),
          ...(loggedStrengthPayload ? { strengthActivities: st.strengthActivities || [] } : {}),
          ...(loggedCrossSportPayload ? { crossSportActivities: st.crossSportActivities || [] } : {}),
          ...(updatedMemory ? { coachMemory: updatedMemory } : {}),
        },
        allowOrigin
      );
    }

    if (req.method === 'POST' && pathname === '/api/coach/chat/undo-meal') {
      const body = await readJsonBody<{
        messageId?: string;
        mealId?: string;
        date?: string;
      }>(req);
      const st = getUserState(uid);
      const dateYmd = resolveSafeCoachDate(body.date);
      const targetMsg =
        st.coachChat && st.coachChat.date === dateYmd && Array.isArray(st.coachChat.messages)
          ? st.coachChat.messages.find(
              (m) =>
                m.loggedMeal &&
                ((body.messageId && m.id === body.messageId) ||
                  (!body.messageId && body.mealId && m.loggedMeal.mealId === body.mealId))
            )
          : undefined;

      if (
        targetMsg?.loggedMeal?.amended &&
        targetMsg.loggedMeal.previousSnapshot &&
        targetMsg.loggedMeal.mealId
      ) {
        const snap = targetMsg.loggedMeal.previousSnapshot;
        updateNutritionMealLog(uid, dateYmd, targetMsg.loggedMeal.mealId, {
          slot: snap.slot,
          rawText: snap.rawText,
          items: snap.items,
          totalKcal: snap.totalKcal,
          carbG: snap.carbG,
          proteinG: snap.proteinG,
          fatG: snap.fatG,
          aiNote: snap.aiNote,
        });
        if (st.coachChat && st.coachChat.date === dateYmd && Array.isArray(st.coachChat.messages)) {
          st.coachChat.messages = st.coachChat.messages.map((m) =>
            m.id === targetMsg.id && m.loggedMeal
              ? { ...m, loggedMeal: { ...m.loggedMeal, undone: true } }
              : m
          );
        }
      } else {
        if (body.mealId && st.nutritionLogs?.[dateYmd]) {
          st.nutritionLogs[dateYmd] = st.nutritionLogs[dateYmd].filter((m) => m.id !== body.mealId);
        }
        if (st.coachChat && st.coachChat.date === dateYmd && Array.isArray(st.coachChat.messages)) {
          st.coachChat.messages = st.coachChat.messages.map((m) => {
            if (
              m.loggedMeal &&
              ((body.messageId && m.id === body.messageId) ||
                (body.mealId && m.loggedMeal.mealId === body.mealId))
            ) {
              return { ...m, loggedMeal: { ...m.loggedMeal, undone: true } };
            }
            return m;
          });
        }
      }
      saveUserState(uid, st);
      recordCoachImplicitFeedback({
        userId: uid,
        signalKind: 'meal_or_supplement_undo',
        surface: 'daily_chat',
        detail: `undo_meal:${body.mealId || body.messageId || dateYmd}`,
      });
      trackServerEvent('server_coach_chat_undo', {
        userId: uid,
        path: pathname,
        props: { kind: 'meal' },
      });
      const isPro = st.profile.membership === 'pro' || st.profile.membership === 'pro_race';
      return sendJson(
        res,
        200,
        {
          ok: true,
          messages: getActiveDayCoachMessages(st.coachChat, dateYmd),
          quota: resolveCoachChatQuota(st.coachChat, dateYmd, isPro),
          nutritionDashboard: buildNutritionDashboardForDate(dateYmd, 0, 0, true),
        },
        allowOrigin
      );
    }

    if (req.method === 'POST' && pathname === '/api/coach/chat/undo-strength') {
      const body = await readJsonBody<{
        messageId?: string;
        strengthId?: string;
        date?: string;
      }>(req);
      const dateYmd = resolveSafeCoachDate(body.date);
      if (body.strengthId) {
        deleteStrengthActivity(uid, body.strengthId);
      }
      const st = getUserState(uid);
      if (st.coachChat && st.coachChat.date === dateYmd && Array.isArray(st.coachChat.messages)) {
        st.coachChat.messages = st.coachChat.messages.map((m) => {
          if (
            m.loggedStrength &&
            ((body.messageId && m.id === body.messageId) ||
              (body.strengthId && m.loggedStrength.strengthId === body.strengthId))
          ) {
            return { ...m, loggedStrength: { ...m.loggedStrength, undone: true } };
          }
          return m;
        });
      }
      saveUserState(uid, st);
      recordCoachImplicitFeedback({
        userId: uid,
        signalKind: 'meal_or_supplement_undo',
        surface: 'daily_chat',
        detail: `undo_strength:${body.strengthId || body.messageId || dateYmd}`,
      });
      trackServerEvent('server_coach_chat_undo', {
        userId: uid,
        path: pathname,
        props: { kind: 'strength' },
      });
      const isPro = st.profile.membership === 'pro' || st.profile.membership === 'pro_race';
      return sendJson(
        res,
        200,
        {
          ok: true,
          messages: getActiveDayCoachMessages(st.coachChat, dateYmd),
          quota: resolveCoachChatQuota(st.coachChat, dateYmd, isPro),
          nutritionDashboard: buildNutritionDashboardForDate(dateYmd, 0, 0, true),
          strengthActivities: st.strengthActivities || [],
        },
        allowOrigin
      );
    }

    if (req.method === 'POST' && pathname === '/api/coach/chat/undo-cross-sport') {
      const body = await readJsonBody<{
        messageId?: string;
        crossId?: string;
        date?: string;
      }>(req);
      const dateYmd = resolveSafeCoachDate(body.date);
      if (body.crossId) {
        deleteCrossSportActivity(uid, body.crossId);
      }
      const st = getUserState(uid);
      if (st.coachChat && st.coachChat.date === dateYmd && Array.isArray(st.coachChat.messages)) {
        st.coachChat.messages = st.coachChat.messages.map((m) => {
          if (
            m.loggedCrossSport &&
            ((body.messageId && m.id === body.messageId) ||
              (body.crossId && m.loggedCrossSport.crossId === body.crossId))
          ) {
            return { ...m, loggedCrossSport: { ...m.loggedCrossSport, undone: true } };
          }
          return m;
        });
      }
      saveUserState(uid, st);
      trackServerEvent('server_coach_chat_undo', {
        userId: uid,
        path: pathname,
        props: { kind: 'cross_sport' },
      });
      const isPro = st.profile.membership === 'pro' || st.profile.membership === 'pro_race';
      return sendJson(
        res,
        200,
        {
          ok: true,
          messages: getActiveDayCoachMessages(st.coachChat, dateYmd),
          quota: resolveCoachChatQuota(st.coachChat, dateYmd, isPro),
          nutritionDashboard: buildNutritionDashboardForDate(dateYmd, 0, 0, true),
          crossSportActivities: st.crossSportActivities || [],
        },
        allowOrigin
      );
    }

    if (req.method === 'POST' && pathname === '/api/coach/chat/undo-micronutrients') {
      const body = await readJsonBody<{
        messageId?: string;
        ids?: string[];
        date?: string;
      }>(req);
      const dateYmd = resolveSafeCoachDate(body.date);
      const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
      if (ids.length > 0) {
        deleteMicronutrientEntries(uid, dateYmd, ids);
      }
      const st = getUserState(uid);
      if (st.coachChat && st.coachChat.date === dateYmd && Array.isArray(st.coachChat.messages)) {
        st.coachChat.messages = st.coachChat.messages.map((m) => {
          if (m.loggedMicronutrients && body.messageId && m.id === body.messageId) {
            return { ...m, loggedMicronutrients: { ...m.loggedMicronutrients, undone: true } };
          }
          return m;
        });
      }
      saveUserState(uid, st);
      recordCoachImplicitFeedback({
        userId: uid,
        signalKind: 'meal_or_supplement_undo',
        surface: 'daily_chat',
        detail: `undo_micronutrients:${ids.length}`,
      });
      trackServerEvent('server_coach_chat_undo', {
        userId: uid,
        path: pathname,
        props: { kind: 'micronutrients', count: ids.length },
      });
      const isPro = st.profile.membership === 'pro' || st.profile.membership === 'pro_race';
      return sendJson(
        res,
        200,
        {
          ok: true,
          messages: getActiveDayCoachMessages(st.coachChat, dateYmd),
          quota: resolveCoachChatQuota(st.coachChat, dateYmd, isPro),
          nutritionDashboard: buildNutritionDashboardForDate(dateYmd, 0, 0, true),
        },
        allowOrigin
      );
    }

    if (req.method === 'POST' && pathname === '/api/coach/chat/undo-calendar') {
      const body = await readJsonBody<{
        messageId?: string;
        date?: string;
      }>(req);
      const dateYmd = resolveSafeCoachDate(body.date);
      const st = getUserState(uid);
      let targetReceipt: import('../../src/types.ts').CoachChatScheduledCalendar | null = null;
      if (st.coachChat && st.coachChat.date === dateYmd && Array.isArray(st.coachChat.messages)) {
        st.coachChat.messages = st.coachChat.messages.map((m) => {
          if (m.scheduledCalendar && body.messageId && m.id === body.messageId) {
            targetReceipt = m.scheduledCalendar;
            return { ...m, scheduledCalendar: { ...m.scheduledCalendar, undone: true } };
          }
          return m;
        });
      }
      if (targetReceipt && !(targetReceipt as any).undone) {
        const rec = targetReceipt as import('../../src/types.ts').CoachChatScheduledCalendar;
        const removeIds = new Set([
          ...rec.addedItems.map((x) => x.itemId),
          ...(rec.clearedOverrideIds || []),
        ]);
        const removedAdded = (st.scheduledWorkouts || []).filter((item) => item && removeIds.has(item.id));
        const kept = (st.scheduledWorkouts || []).filter((item) => item && !removeIds.has(item.id));
        const restoredPrev = (rec.previousItems || []).map((p) => ({ ...p }));
        if (st.connections?.icu?.connected) {
          const icuDeletes = removedAdded
            .filter((item) => item.icuSyncedWorkoutId)
            .map((item) => deleteIcuPlannedEvent(uid, String(item.icuSyncedWorkoutId)).catch(() => null));
          const icuRestores = restoredPrev
            .filter((prev) => prev.icuSyncedWorkoutId && prev.workout)
            .map(async (prev) => {
              try {
                const pushed = await syncNativeWorkoutToIcu(uid, {
                  workout: hydrateWorkoutServerSide(prev.workout),
                  dateYmd: prev.date,
                });
                if (pushed.event?.id) {
                  prev.icuSyncedWorkoutId = String(pushed.event.id);
                  prev.lastSyncedAt = new Date().toISOString();
                }
              } catch {
                // Best-effort restore
              }
            });
          await Promise.allSettled([...icuDeletes, ...icuRestores]);
        }
        const restored = [...kept, ...restoredPrev].sort((a, b) =>
          a.date.localeCompare(b.date)
        );
        st.scheduledWorkouts = restored;
      }
      saveUserState(uid, st);
      if (targetReceipt) {
        const undoneMsg = (st.coachChat?.messages || []).find((m) => m.id === body.messageId);
        recordCoachImplicitFeedback({
          userId: uid,
          signalKind: 'calendar_receipt_undo',
          surface: 'daily_chat',
          priorCoachReply: undoneMsg?.content,
          detail: `added=${(targetReceipt as any).addedItems?.length || 0},cleared=${(targetReceipt as any).clearedDates?.length || 0}`,
        });
      }
      trackServerEvent('server_coach_chat_undo', {
        userId: uid,
        path: pathname,
        props: { kind: 'calendar' },
      });
      const isPro = st.profile.membership === 'pro' || st.profile.membership === 'pro_race';
      return sendJson(
        res,
        200,
        {
          ok: true,
          messages: getActiveDayCoachMessages(st.coachChat, dateYmd),
          quota: resolveCoachChatQuota(st.coachChat, dateYmd, isPro),
          scheduledWorkouts: st.scheduledWorkouts || [],
          nutritionDashboard: buildNutritionDashboardForDate(dateYmd, 0, 0, true),
        },
        allowOrigin
      );
    }

    if (req.method === 'POST' && pathname === '/api/coach/chat/feedback') {
      const body = await readJsonBody<{
        messageId?: string;
        rating?: 'up' | 'down';
        reason?: 'data_wrong' | 'too_conservative_or_hard' | 'schedule_mismatch';
        dateYmd?: string;
        date?: string;
      }>(req);
      const result = applyCoachChatReplyFeedback({
        uid,
        messageId: String(body.messageId || ''),
        rating: body.rating as 'up' | 'down',
        reason: body.reason,
        dateYmd: body.dateYmd || body.date,
      });
      if (!result.ok) {
        return sendJson(
          res,
          result.status,
          { ok: false, error: result.error || 'Failed to save feedback' },
          allowOrigin
        );
      }
      trackServerEvent('server_coach_reply_feedback', {
        userId: uid,
        path: pathname,
        props: {
          rating: result.userFeedback!.rating,
          ...(result.userFeedback?.reason ? { reason: result.userFeedback.reason } : {}),
          intent: result.targetIntent || null,
          dateYmd: result.dateYmd,
        },
      });
      return sendJson(
        res,
        200,
        {
          ok: true,
          messageId: String(body.messageId || '').trim(),
          userFeedback: result.userFeedback,
          messages: result.messages,
          quota: result.quota,
        },
        allowOrigin
      );
    }

    if (req.method === 'POST' && pathname === '/api/coach/chat/confirm-option') {
      const body = await readJsonBody<{
        messageId?: string;
        optionId?: 'A' | 'B' | 'C';
        date?: string;
        locale?: 'zh' | 'en';
      }>(req);
      const locale = resolveRequestLocale(req, parsedUrl, body);
      const isEn = locale === 'en';
      const dateYmd = resolveSafeCoachDate(body.date);
      const msgId = String(body.messageId || '').trim();
      const optionId = String(body.optionId || '').trim().toUpperCase();
      const st = getUserState(uid);
      const isPro = st.profile.membership === 'pro' || st.profile.membership === 'pro_race';
      const history = getActiveDayCoachMessages(st.coachChat, dateYmd);
      const sourceMsg = history.find((m) => m.id === msgId && m.role === 'assistant');
      const option = sourceMsg?.structuredCard?.options?.find((o) => o.id === optionId);
      if (!sourceMsg || !option) {
        return sendJson(res, 404, { ok: false, error: isEn ? 'Option not found' : '未找到该方案卡片' }, allowOrigin);
      }

      const nowIso = new Date().toISOString();
      const persistThread = (nextMessages: CoachChatMessage[]) => {
        const sliced = nextMessages.slice(-MAX_COACH_CHAT_MESSAGES);
        const nextHistoryByDate: Record<string, CoachChatMessage[]> = {
          ...(st.coachChat?.historyByDate || {}),
        };
        if (
          st.coachChat?.date &&
          st.coachChat.date !== dateYmd &&
          Array.isArray(st.coachChat.messages) &&
          st.coachChat.messages.length > 0
        ) {
          nextHistoryByDate[st.coachChat.date] = st.coachChat.messages;
        }
        nextHistoryByDate[dateYmd] = sliced;
        st.coachChat = {
          date: dateYmd,
          turnsUsedToday: st.coachChat?.turnsUsedToday || 0,
          messages: sliced,
          historyByDate: nextHistoryByDate,
        };
        saveUserState(uid, st);
        return sliced;
      };

      // Fast-path A: Workout + targetDate -> direct calendar execution (<200ms, zero second LLM call!)
      if (option.workout && option.targetDate) {
        const hydrated = hydrateWorkoutServerSide(option.workout);
        const targetDate = option.targetDate;
        const catalog = loadServerWorkoutCatalog();
        const calExec = executeCoachCalendarOps({
          ops: [
            {
              action: 'schedule',
              date: targetDate,
              focus: (hydrated.category as any) || 'endurance',
              durationMin: Math.max(25, Math.round((hydrated.duration_seconds || 3600) / 60)),
              title: hydrated.name,
              compiledWorkout: hydrated,
            },
          ],
          todayYmd: dateYmd,
          scheduledWorkouts: st.scheduledWorkouts || [],
          recentActivities: st.activities || [],
          activePlan: st.activePlan || null,
          catalog,
          hydrateWorkout: hydrateWorkoutServerSide,
          wellnessRecent: st.wellnessRecent,
        });
        if (!calExec.receipt) {
          return sendJson(
            res,
            400,
            { ok: false, error: isEn ? 'Could not schedule this option' : '排入日历失败，请重试' },
            allowOrigin
          );
        }
        st.scheduledWorkouts = calExec.nextScheduledWorkouts;
        if (st.connections?.icu?.connected && Array.isArray(calExec.receipt.previousItems)) {
          const prevWithIcu = calExec.receipt.previousItems.filter((p) => p && p.icuSyncedWorkoutId);
          if (prevWithIcu.length > 0) {
            await Promise.allSettled(
              prevWithIcu.map((p) => deleteIcuPlannedEvent(uid, String(p.icuSyncedWorkoutId)))
            );
          }
        }
        const curBrain = ensureCoachBrain(st.coachBrain, st.coachMemory, dateYmd);
        const agreedLoop = buildAgreedWorkoutLoopFromReceipt(calExec.receipt, dateYmd);
        if (agreedLoop) {
          const committed = commitGlobalMemoryOps({
            brain: curBrain,
            legacyMemory: st.coachMemory,
            ops: [{ op: 'upsert_pending_loop', loop: agreedLoop }],
            todayYmd: dateYmd,
          });
          st.coachBrain = committed.brain;
        }
        const userEntry: CoachChatMessage = {
          id: `cc_u_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
          role: 'user',
          content: option.sendText,
          createdAt: nowIso,
          coachReaction: '🤝',
        };
        const assistantEntry: CoachChatMessage = {
          id: `cc_a_${Date.now() + 1}_${Math.random().toString(36).slice(2, 5)}`,
          role: 'assistant',
          content: isEn
            ? `Scheduled Option ${option.id} ("${hydrated.name}") onto ${targetDate.slice(5)} right away — matches the preview chart 100%.`
            : `已秒排方案 ${option.id}「${hydrated.name}」到 ${targetDate.slice(5)} 日历，波形和刚才预览完全一致 🤝`,
          createdAt: nowIso,
          intent: 'plan_adjust',
          scheduledCalendar: calExec.receipt,
        };
        const nextMessages = persistThread([...history, userEntry, assistantEntry]);
        const updatedDash = buildNutritionDashboardForDate(dateYmd, 0, 0, true);
        trackServerEvent('server_coach_chat_confirm_option_fast', {
          userId: uid,
          path: pathname,
          props: { kind: 'workout', optionId: option.id, targetDate },
        });
        return sendJson(
          res,
          200,
          {
            ok: true,
            fastPath: 'workout',
            ...(readCompiledDistEntryScript() ? { appEntry: readCompiledDistEntryScript() } : {}),
            messages: nextMessages,
            quota: resolveCoachChatQuota(st.coachChat, dateYmd, isPro),
            scheduledCalendar: calExec.receipt,
            scheduledWorkouts: st.scheduledWorkouts || [],
            nutritionDashboard: updatedDash,
            coachBrain: st.coachBrain,
          },
          allowOrigin
        );
      }

      // Fast-path B: 4-week plan generation preset -> direct shared activePlan preview (<500ms!)
      if (option.actionKind === 'plan_generate' && option.planPreset) {
        const pp = option.planPreset;
        const eligible = filterLlmEligibleActivities(st.activities || []);
        const audit = buildLast30DaysAudit(eligible, st.profile.ftp, st.profile.weightKg, Date.now(), {
          profile: st.profile,
          empiricalPool: getEmpiricalPool(),
        });
        const durationWeeks =
          pp.goalMode === 'weekly_free' ? 1 : Math.max(4, Math.min(8, pp.durationWeeks || 4));
        const weeklyHours = pp.weeklyHours || audit.habitProfile?.typicalWeeklyHours || 6.5;
        const availableDays =
          pp.availableDays && pp.availableDays.length >= 2
            ? pp.availableDays
            : audit.habitProfile?.inferredAvailableDays && audit.habitProfile.inferredAvailableDays.length >= 2
              ? audit.habitProfile.inferredAvailableDays
              : [2, 4, 6, 7];
        const planInput: RacePlanInput = {
          goalMode: pp.goalMode || 'improvement',
          durationWeeks,
          targetLimiter: pp.targetLimiter || audit.abilityProfile?.limiter?.key || 'threshold',
          ...(pp.stimulusEmphasis ? { stimulusEmphasis: pp.stimulusEmphasis } : {}),
          raceName: pp.planName || option.title,
          raceDate: addDaysYmd(dateYmd, durationWeeks * 7 - 1),
          raceType: 'climb',
          distanceKm: 40,
          elevationM: 800,
          weeklyHours,
          availableDays,
          strengthDays: st.coachMemory?.strengthDays || [],
          weekendHardRide: false,
          weightKg: st.profile.weightKg,
          ftp: st.profile.ftp,
          startDate: dateYmd,
        };
        const catalog = loadServerWorkoutCatalog();
        let plan = generateRacePlan({
          input: planInput,
          catalog,
          recentActivities: eligible,
          gender: st.profile.gender,
          audit,
          coachMemory: st.coachMemory,
        });
        plan.days = plan.days.map((d) =>
          d.workout ? { ...d, workout: hydrateWorkoutServerSide(d.workout) } : d
        );
        plan = enrichPlanWithCoachNotes(plan, {
          ftp: st.profile.ftp,
          audit,
          coachMemory: st.coachMemory,
          locale,
        });
        plan.appliedToCalendar = false;
        plan.appliedAt = null;
        st.activePlan = plan;
        const preview = buildPlanPreviewCardData({ plan, locale });
        const userEntry: CoachChatMessage = {
          id: `cc_u_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
          role: 'user',
          content: option.sendText,
          createdAt: nowIso,
          coachReaction: '🔥',
        };
        const assistantEntry: CoachChatMessage = {
          id: `cc_a_${Date.now() + 1}_${Math.random().toString(36).slice(2, 5)}`,
          role: 'assistant',
          content: isEn
            ? `Built your ${plan.totalWeeks}-week "${plan.input.raceName}" draft. Review Week 1 below and tap Apply to Calendar when ready. ✨`
            : `已生成「${plan.input.raceName}」${plan.totalWeeks} 周计划草稿 ✨ 先看下面第 1 周预览，确认合适直接点「应用到日历」就生效。`,
          createdAt: nowIso,
          intent: 'plan_adjust',
          generatedPlanPreview: preview,
        };
        const nextMessages = persistThread([...history, userEntry, assistantEntry]);
        trackServerEvent('server_coach_chat_confirm_option_fast', {
          userId: uid,
          path: pathname,
          props: { kind: 'plan_generate', optionId: option.id, totalWeeks: plan.totalWeeks },
        });
        return sendJson(
          res,
          200,
          {
            ok: true,
            fastPath: 'plan_generate',
            ...(readCompiledDistEntryScript() ? { appEntry: readCompiledDistEntryScript() } : {}),
            messages: nextMessages,
            quota: resolveCoachChatQuota(st.coachChat, dateYmd, isPro),
            activePlan: st.activePlan,
            generatedPlanPreview: preview,
          },
          allowOrigin
        );
      }

      return sendJson(res, 200, { ok: false, fallbackToChat: true }, allowOrigin);
    }

    if (req.method === 'POST' && pathname === '/api/coach/chat/undo-profile') {
      const body = await readJsonBody<{ messageId?: string; date?: string }>(req);
      const dateYmd = resolveSafeCoachDate(body.date);
      const msgId = String(body.messageId || '').trim();
      const st = getUserState(uid);
      const isPro = st.profile.membership === 'pro' || st.profile.membership === 'pro_race';
      let restored = false;
      if (st.coachChat && st.coachChat.date === dateYmd && Array.isArray(st.coachChat.messages)) {
        st.coachChat.messages = st.coachChat.messages.map((m) => {
          if (m.id === msgId && m.profileUpdated && !m.profileUpdated.undone) {
            const b = m.profileUpdated.before;
            st.profile.ftp = b.ftp;
            st.profile.weightKg = b.weightKg;
            if (st.activePlan?.input) {
              st.activePlan.input.ftp = b.ftp;
              st.activePlan.input.weightKg = b.weightKg;
            }
            st.nutritionGoal = b.nutritionGoal;
            st.customDeficitKcal = b.customDeficitKcal;
            restored = true;
            return { ...m, profileUpdated: { ...m.profileUpdated, undone: true } };
          }
          return m;
        });
        if (st.coachChat.historyByDate?.[dateYmd]) {
          st.coachChat.historyByDate[dateYmd] = st.coachChat.messages;
        }
      }
      if (restored) {
        saveUserState(uid, st);
        trackServerEvent('server_coach_chat_undo', {
          userId: uid,
          path: pathname,
          props: { kind: 'profile' },
        });
      }
      return sendJson(
        res,
        200,
        {
          ok: true,
          messages: getActiveDayCoachMessages(st.coachChat, dateYmd),
          quota: resolveCoachChatQuota(st.coachChat, dateYmd, isPro),
          profile: st.profile,
          nutritionDashboard: buildNutritionDashboardForDate(dateYmd, 0, 0, true),
        },
        allowOrigin
      );
    }

    if (req.method === 'POST' && pathname === '/api/coach/chat/mark-fueling-logged') {
      const body = await readJsonBody<{ messageId?: string; date?: string }>(req);
      const dateYmd = resolveSafeCoachDate(body.date);
      const msgId = String(body.messageId || '').trim();
      const st = getUserState(uid);
      const isPro = st.profile.membership === 'pro' || st.profile.membership === 'pro_race';
      if (st.coachChat && st.coachChat.date === dateYmd && Array.isArray(st.coachChat.messages)) {
        st.coachChat.messages = st.coachChat.messages.map((m) =>
          m.id === msgId && m.fuelingPlan
            ? { ...m, fuelingPlan: { ...m.fuelingPlan, loggedToMeal: true } }
            : m
        );
        if (st.coachChat.historyByDate?.[dateYmd]) {
          st.coachChat.historyByDate[dateYmd] = st.coachChat.messages;
        }
        saveUserState(uid, st);
      }
      return sendJson(
        res,
        200,
        {
          ok: true,
          messages: getActiveDayCoachMessages(st.coachChat, dateYmd),
          quota: resolveCoachChatQuota(st.coachChat, dateYmd, isPro),
        },
        allowOrigin
      );
    }

    if (req.method === 'POST' && pathname === '/api/coach/chat/reaction-echo') {
      const body = await readJsonBody<{
        messageId?: string;
        date?: string;
      }>(req);
      const dateYmd = resolveSafeCoachDate(body.date);
      const msgId = String(body.messageId || '').trim();
      const st = getUserState(uid);
      if (msgId && st.coachChat && st.coachChat.date === dateYmd && Array.isArray(st.coachChat.messages)) {
        st.coachChat.messages = st.coachChat.messages.map((m) =>
          m.id === msgId && m.role === 'user' && m.coachReaction
            ? { ...m, userReactionEchoed: !m.userReactionEchoed }
            : m
        );
        if (st.coachChat.historyByDate?.[dateYmd]) {
          st.coachChat.historyByDate[dateYmd] = st.coachChat.messages;
        }
        saveUserState(uid, st);
      }
      const isPro = st.profile.membership === 'pro' || st.profile.membership === 'pro_race';
      return sendJson(
        res,
        200,
        {
          ok: true,
          messages: getActiveDayCoachMessages(st.coachChat, dateYmd),
          quota: resolveCoachChatQuota(st.coachChat, dateYmd, isPro),
        },
        allowOrigin
      );
    }


  })();
  return res.writableEnded;
}
