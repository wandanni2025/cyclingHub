/**
 * Deterministic verification suite for CyclingHub training science engines.
 * Run with: npx tsx server/engines/__tests__/verifyEngines.ts
 */
import {
  getFuelUnitLabel,
  buildMultiGelMealLogPayload,
  buildPresetTargetWorkout,
  detectMainIntervalOffsetMin,
  FUEL_PANTRY_STORAGE_KEY,
  getDefaultFuelPantry,
  hasRedundantSpecInName,
  inferFuelFoodProfile,
  MAX_SAFE_CAFFEINE_MG,
  planMultiGelMix,
  readFuelPantry,
  sanitizeFuelPantry,
  writeFuelPantry,
} from '../../../src/utils/multiGelPlanner.ts';
import {
  resolveEffectiveDailySupplements,
  sanitizeDailySupplements,
} from '../../../src/utils/dailySupplements.ts';
import {
  getStandardDefaultMixPool,
} from '../../../src/utils/fuelPantryStorage.ts';
import {
  analyzeWorkoutStructure,
  buildLocalWorkoutFuelingPlan,
  isMinuteInsideHardEffort,
} from '../../../src/utils/workoutFuelingSchedule.ts';
import {
  computeFuelingPlanCacheKey,
  parseAndValidateLlmFuelingJson,
  resetFuelingPlanMemoryCache,
  resolveWorkoutFuelingPlan,
} from '../../coach/plugins/workoutFuelingPlugin.ts';
import { buildNutritionDashboardForUser } from '../../http/sharedContext.ts';
import {
  checkIpRateLimit,
  isLikelyBotUserAgent,
  isProbeOrNonAppPath,
  resetBotRateLimiters,
} from '../../http/botProtection.ts';
import {
  buildWechatPayAuthorizationHeader,
  decryptWechatPayResource,
  findReusablePendingWechatOrder,
  generateWechatOutTradeNo,
  getWechatPayOrder,
  resetWechatOrdersStoreCache,
  resolveWechatPaySkuAmount,
  verifyWechatPaySignature,
} from '../../services/wechatPay.ts';
import {
  fulfillWechatPayOrder,
  recordPendingWechatPayOrder,
} from '../../services/store.ts';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildPeriodicPosterModel,
  buildPeriodicReviewCopyText,
} from '../../../src/utils/periodicReviewPoster.ts';
import {
  buildDailyReviewPayload,
  buildMonthlyReviewPayload,
  buildWeeklyReviewPayload,
  buildYearlyReviewPayload,
  canonicalDailyRideKey,
  computeDailyReportSig,
  computeDailyReportSigFromActivities,
  detectQualifiedPeriodPrs,
  getIsoWeekBounds,
  getIsoWeekKey,
  parseRideReviewSections,
  resolveDefaultAnnualReviewYear,
  resolveDefaultMonthlyReviewKey,
  resolveDailyReportBanner,
  resolveLatestPushableWeek,
} from '../periodicReviewEngine.ts';
import {
  buildDailyReportEmailHtml,
  buildWeeklyReportEmailHtml,
  isPlaceholderOrInvalidEmail,
  signUnsubscribeToken,
  verifyUnsubscribeToken,
} from '../../services/weeklyReportMailer.ts';
import {
  getTodayRideIdSet,
  getTodayRideKeySet,
  isDailyEmailEnabled,
  processTodayNewRideSyncNow,
} from '../../services/dailyReportService.ts';
import {
  buildDeterministicFtpPromptBlock,
  buildPublicHealthPayload,
  composeCustomWorkoutsForPlan,
  DETERMINISTIC_POWER_MODEL,
  filterLlmEligibleActivities,
  generateDailyCoachChatReply,
  generateHexagonCoachAdvice,
  generateNutritionAiAdvice,
  generateRaceCoachBrief,
  generateRiduckOneLiner,
  generateSingleRideAiReview,
  generateTodayCoachDecision,
  guardCoachFtpMathInReply,
  hasOnlyStravaActivities,
  normalizeEscapedNewlines,
  parseDailyCoachChatLlmOutput,
  sanitizeDashboardForLlm,
} from '../../services/stepfunClient.ts';
import {
  applyCoachChatMealAmendment,
  applyCoachChatReplyFeedback,
  handleCoachChatRoutes,
} from '../../routes/coachChatRoutes.ts';
import {
  COACH_ACTION_TOOLS,
  createCoachActionToolRuntime,
  mergeCoachActionOutputs,
} from '../../coach/tools/coachActionTools.ts';
import {
  callDailyCoachChatLlm,
  callGeminiChat,
} from '../../services/geminiGateway.ts';
import { createCalendarToolRuntime } from '../../coach/tools/calendarTools.ts';
import { GOLD_COACH_EXEMPLARS } from '../../coach/goldExemplars.ts';
import {
  readCapturedCoachFeedbackCases,
  summarizeCoachFeedbackFlywheel,
} from '../../services/coachFeedbackFlywheel.ts';
import {
  buildDeterministicCoachChatReply,
  formatLatestRideDetailForPrompt,
  getActiveDayCoachMessages,
  MAX_COACH_CHAT_MESSAGES,
} from '../coachChat.ts';
import { bestContinuousWindow, computeCpCurve } from '../cpWindows.ts';
import { analyzeOutdoorWorkBlocks } from '../outdoorBlocks.ts';
import {
  buildIcuWorkoutPayload,
  parseIcuCalendarEventToWorkout,
  verifyIcuWorkoutReadback,
} from '../icuWorkoutDoc.ts';
import {
  buildRaceCarbLoadPlan,
  calculateDailyNutrition,
  calculateGoalAwareDailyBudget,
  composeComboFoodName,
  detectSaveComboIntent,
  fallbackParseChineseMeal,
  healLegacyFallbackNutritionLogs,
  matchCustomFoodsFromMealText,
  stripSaveComboCommand,
  suggestGapFillMeals,
} from '../nutrition.ts';
import {
  computeMealParseCacheKey,
  normalizeMealCacheText,
  parseMealWithAi,
  resetMealParseMemoryCache,
} from '../../coach/plugins/nutritionLlmPlugin.ts';
import { buildHexagonReport, isPlausibleBenchmarkSample, type BenchmarkSample } from '../hexagonBenchmark.ts';
import {
  DEFAULT_CUSTOM_WRITEBACK_TEMPLATE,
  MARKER_END,
  MARKER_START,
  extractCoachOneLinerForWriteback,
  extractUserHandwrittenNote,
  mergeStravaDescription,
  renderRiduckBlock,
} from '../stravaWriteback.ts';
import {
  applyPlanRevisionOps,
  applySingleDayQuickAction,
  buildGpxRouteSimulationWorkout,
  evaluateDynamicAdjustmentAlert,
  findUndoableReplacementTarget,
  generateRacePlan,
  healWorkoutObject,
  recommendGpxSpecialtyWorkouts,
  restorePlanDayFromSnapshot,
  sanitizeAiCustomWorkout,
  selectUnriddenIcuSyncedDaysForRemoval,
  snapshotPlanDay,
} from '../racePlanEngine.ts';
import {
  findBestActivityMatchForWorkout,
  reconcileScheduledWorkoutsWithActivities,
} from '../../../src/utils/workoutCompletionMatch.ts';
import { computeBlockCheckinProgress } from '../../../src/utils/blockCheckinProgress.ts';
import { buildCalendarRangePayload } from '../calendarEngine.ts';
import { expandBlocks, getBlockPower } from '../../../src/types.ts';
import { buildCustomFoodPayloadFromItem } from '../../../src/utils/customFoodFromMealItem.ts';
import { buildPendingSupplementReminders } from '../../../src/utils/supplementReminders.ts';
import {
  calculateOnBikeFueling,
  readFuelingSpec,
  writeFuelingSpec,
} from '../../../src/utils/onBikeFueling.ts';
import {
  applyFatigueDowngradeToScheduled,
  buildRecoveryZ2Workout,
  detectFatigueScheduleConflict,
  isQualityTargetWorkout,
  undoFatigueDowngradeFromScheduled,
} from '../../../src/utils/fatigueDowngrade.ts';
import { calculatePostRideRecoveryFuel } from '../../../src/utils/postRideRecoveryFuel.ts';
import { parseCoachNoteDirectives, parseFeedbackStimulusEmphasis } from '../goalWorkoutComposer.ts';
import { enrichPlanWithCoachNotes } from '../../../src/utils/coachWorkoutNotes.ts';
import { analyzeGpxRoute } from '../../../src/utils/gpxAnalyzer.ts';
import { buildLast30DaysAudit, formatAudit30dForPrompt } from '../trainingAudit.ts';
import { estimateCurrentFtp } from '../ftpEstimator.ts';
import {
  COACH_PLUGIN_REGISTRY,
  NUTRITION_WORKOUT_FUELING_PLUGIN_ID,
  buildFuelPantryPluginMemoryOps,
  buildStrengthSyncPluginMemoryOps,
  buildSubjectiveFeelPluginMemoryOps,
  detectAndParseMicronutrientLog,
  detectAndParseStrengthLog,
  extractFuelingDietaryConstraints,
} from '../../coach/plugins/index.ts';
import {
  createFuelPantryToolRuntime,
  FUEL_PANTRY_ALL_TOOLS,
  FUEL_PANTRY_READ_TOOLS,
  resolveEffectiveFuelPantry,
} from '../../coach/tools/fuelPantryTools.ts';
import {
  buildFallbackCalendarOpsIfNeeded,
  buildHabitAndRecoverySafeCandidates,
  buildPersonalWeekHabitBlueprint,
  buildPureSteadyZ2Workout,
  buildRestPeriodWeekScheduleOps,
  buildStructuredWorkoutFromTitleSpec,
  compileWorkoutFromStructuredSpec,
  detectRestPeriodMode,
  doesWorkoutMatchTitleSpec,
  evaluateDayIntensityEligibility,
  executeCoachCalendarOps,
  formatMultiDayBlockLoadGuardForPrompt,
  formatPersonalHabitBlueprintForPrompt,
  formatPlannedWorkoutDetailForCoach,
  formatUpcoming14dCalendarForPrompt,
  getIsoWeekday,
  hasExplicitCalendarMutationIntent,
  healScheduledWorkoutTitleBlockMismatch,
  isPureAerobicWorkout,
  sanitizeLlmCalendarOps,
} from '../../coach/calendarOps.ts';
import { createCalendarToolRuntime } from '../../coach/tools/calendarTools.ts';
import { resolveCalendarDay } from '../../coach/calendarDay.ts';
import {
  buildMemoryOpsFromLlmActions,
  buildMicronutrientEntriesFromLlmLogs,
  buildStrengthRecordFromLlmLog,
  formatCustomFoodsForPrompt,
  sanitizeLlmDietaryAvoidances,
  sanitizeLlmMicronutrientLogs,
  sanitizeLlmReminderOps,
  sanitizeLlmSaveCustomFood,
  sanitizeLlmStrengthLog,
} from '../../coach/llmActions.ts';
import { diagnoseDeadLegs, scanNutritionAndMicronutrientSignals } from '../../coach/brain/diagnostics.ts';
import { buildAthleteDossier } from '../../coach/brain/athleteDossier.ts';
import {
  buildMemoryOpFromCoachNote,
  commitGlobalMemoryOps,
  createEmptyCoachBrain,
  dedupeCustomNoteClauses,
  ensureCoachBrain,
  extractDeterministicMemoryOps,
  extractDeterministicNutritionMemoryOps,
  healCoachBrainAndMemory,
} from '../../coach/brain/memoryBus.ts';
import { compileCoachContext } from '../../coach/brain/contextCompiler.ts';
import { evaluateGlobalArbitration } from '../../coach/brain/arbitration.ts';
import {
  computeWeeklyTrainingBudget,
  formatWeeklyBudgetForPrompt,
} from '../../coach/brain/weeklyBudget.ts';
import { parseAndStripNutritionMemoryTrailer } from '../../services/stepfunClient.ts';
import {
  deleteCrossSportActivity,
  deleteMicronutrientEntries,
  deleteStrengthActivity,
  toggleMicronutrientEntry,
  updateNutritionMealLog,
  upsertCrossSportActivities,
  upsertMicronutrientEntries,
  upsertStrengthActivities,
} from '../../services/store.ts';
import { filterLlmEligibleCrossSport } from '../../services/stravaCompliance.ts';
import { buildProgressCompareReport } from '../progressCompare.ts';
import {
  MEMBERSHIP_SKUS,
  REDEEM_CODE_ALPHABET,
  checkRedeemRateLimit,
  computeStackedMembership,
  consumeRedeemCode,
  generateOneTimeCodes,
  importRedeemCodes,
  loadRedeemCodesDb,
  recordRedeemFailure,
  resetRedeemRateLimiter,
  resetRedeemStoreCache,
  resolveDomesticPayPolicy,
  saveRedeemCodesDb,
} from '../../services/redeemStore.ts';
import { FitSkipError, estimateNoPowerLoad, formatLocalYmd, parseFitActivityBuffer } from '../../services/fitParser.ts';
import { getPlanCodePrefix, resolveDefaultProSku } from '../../../src/components/ProUpgradeDialog.tsx';
import {
  buildCheatCardSummary,
  buildErgText,
  buildFitWorkoutBytes,
  buildMrcText,
  buildZwoXml,
  encodeZwoBytes,
  inspectFitWorkoutPlan,
} from '../../../src/services/workoutExport.ts';
import {
  extractFitFilesFromFileList,
  extractFitFilesFromZip,
  MAX_DIRECTORY_FIT_FILES,
} from '../../../src/utils/zipExtract.ts';
import { resolveDefaultStubRescueTab } from '../../../src/components/StravaStubNoticeCard.tsx';
import { resolveDashboardWorkoutSlot } from '../../../src/utils/personalizedWorkoutPicker.ts';
import { shiftYmdUtc } from '../../../src/utils/coachScheduleArbitrator.ts';
import {
  buildFirstSyncTakeoverDiagnosis,
  buildWeeklyEffortPayoffSummary,
} from '../../../src/utils/coachOnboardingPayoff.ts';
import { detectRideExecutionWins } from '../../../src/utils/rideWinsEngine.ts';
import {
  analyzeWorkoutStructureForNote,
  enrichPlanWithCoachNotes,
} from '../../../src/utils/coachWorkoutNotes.ts';
import { buildCalendarRangePayload } from '../calendarEngine.ts';
import { chatForRacePlanIntake, sanitizeRideReviewText } from '../../services/stepfunClient.ts';
import FitParserModule from 'fit-file-parser';
import zlib from 'node:zlib';
import { classifyErrorCategory, rotateEventsLogIfNeeded } from '../../services/analytics.ts';
import { classifyClientError } from '../../../src/services/analytics.ts';
import {
  addScheduledWorkout,
  countConnectedStravaAthletes,
  createSessionForUser,
  createUserAccount,
  dedupeRealActivitiesList,
  deleteScheduledWorkout,
  findOrCreateOAuthUser,
  getSafeClientState,
  getSqliteDbFilePath,
  getUserState,
  loadMultiUserDb,
  resetMultiUserDbCache,
  resolveAndMergeProviderAccount,
  resolveSessionUser,
  sanitizeActivityRecord,
  saveConnectionTokens,
  saveUserState,
  updateScheduledWorkout,
  upsertEmpiricalSample,
  upsertImportedIcuScheduledWorkouts,
  upsertRealActivities,
  upsertScheduledWorkout,
} from '../../services/store.ts';
import {
  dedupeScheduledWorkouts,
  findScheduledWorkoutOnDate,
} from '../../../src/utils/scheduledWorkoutDedup.ts';
import { sanitizeClientActivities, sanitizeClientAppState } from '../../../src/services/offlineCache.ts';
import {
  classifyCrossSportType,
  estimateCrossSportLoadAndKcal,
  extractIcuProfileFtp,
  extractIcuUpstreamSyncFlags,
  parseIcuStartEpochSec,
  parseStravaStartEpochSec,
} from '../../services/overseasRelay.ts';
import {
  buildDeterministicCoachChatReply,
  buildDeterministicMealCoachReply,
  detectMealLogIntent,
  formatLatestRideDetailForPrompt,
  formatRecoveryCapacityForPrompt,
  FREE_DAILY_COACH_TURNS,
  inferMealSlotFromText,
  PRO_DAILY_COACH_TURNS,
  resolveCoachChatQuota,
  detectDuplicateActionRefusal,
  detectFalseMealLogClaim,
  formatCoachCallName,
  inferDeterministicCoachReaction,
  isExplicitAdditiveIntake,
  resolveMealReferenceFromLogs,
  sanitizeCoachReactionEmoji,
  sanitizeMealItems,
  shouldSkipDuplicateMealLog,
  stripMealCommandWrapper,
  summarizeWellnessForPrompt,
} from '../coachChat.ts';
import {
  buildCoachOpeningHook,
  computeRecoveryCapacityProfile,
  computeTrainingLoadMetrics,
  isEmptyStubActivity,
} from '../../../src/utils/coachOpeningHook.ts';
import {
  buildAgreedWorkoutLoopFromReceipt,
  buildConsultativeAbProposalLoop,
  findCompletedAgreedWorkoutLoop,
  isConsultativeSingleDayAdjustQuery,
  resolvePendingAbChoice,
} from '../../../src/utils/coachingLoopMatcher.ts';
import {
  resolveCoachReplyDepthGear,
  selectDynamicGoldExemplars,
} from '../../coach/goldExemplars.ts';
import {
  detectVerbalPushbackSignal,
  recordCoachImplicitFeedback,
  summarizeCoachFeedbackFlywheel,
} from '../../services/coachFeedbackFlywheel.ts';
import {
  encodeMonoWav16k,
  formatRecordingSeconds,
} from '../../../src/utils/voiceRecorder.ts';
import { resolveSafeAudioFormat } from '../../services/stepfunClient.ts';
import {
  getPostRideSeenKey,
  readLastImpressedRideId,
  shouldShowPostRideHook,
  writeLastImpressedRideId,
} from '../../../src/utils/postRideImpression.ts';
import type { ActivityRecord, AthleteProfile, Workout } from '../../../src/types.ts';

const repeatFixtureWorkout: Workout = {
  id: 'fixture-climb-threshold',
  name: '爬坡阈值 3×15m',
  description: '3×15 分钟阈值间歇测试样例',
  category: 'threshold',
  source: 'test',
  sportType: 'bike',
  tags: ['threshold', 'sweetspot'],
  author: 'test',
  duration_seconds: 5760,
  normalized_power_pct: 0.80,
  blocks: [
    { type: 'Warmup', duration: 900, powerLow: 0.50, powerHigh: 0.70 },
    { type: 'SteadyState', duration: 600, power: 0.90, cadence: 85, groupId: 'thr-grp', repeat: 3 },
    { type: 'SteadyState', duration: 300, power: 0.95, cadence: 75, groupId: 'thr-grp', repeat: 3 },
    { type: 'SteadyState', duration: 420, power: 0.55, groupId: 'thr-grp', repeat: 3 },
    { type: 'Cooldown', duration: 900, powerLow: 0.70, powerHigh: 0.50 },
  ],
  raw_zwo_file: '',
};

// 1. Cross-check cpWindows.ts against Python cp_windows.py on synthetic 1Hz ride
const streamLen = 2400; // 40 min
const time = Array.from({ length: streamLen }, (_, i) => i);
const watts = time.map((t) => {
  if (t >= 300 && t < 315) return 520; // 15s sprint
  if (t >= 600 && t < 900) return 260; // 5m VO2 climb
  if (t >= 1100 && t < 2300) return 215; // 20m threshold
  return 145;
});
const altitude = time.map((t) => (t >= 600 && t < 900 ? 100 + (t - 600) * 0.25 : 100));
const heartrate = time.map((t) => (t >= 600 && t < 900 ? 174 : t >= 1100 && t < 2300 ? 164 : 138));

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chub-test-'));
const cpInputPath = path.join(tmpDir, 'cp_in.json');
fs.writeFileSync(cpInputPath, JSON.stringify([{ id: 'r1', date: '2026-12-20', name: 'Test Ride', time, watts }]));

const tsCp = computeCpCurve([{ id: 'r1', date: '2026-12-20', name: 'Test Ride', time, watts }], [15, 60, 300, 1200, 3600]);
const cpPyCandidate = [
  path.join(os.homedir(), '.codex/skills/cycling-coach-icu/scripts/cp_windows.py'),
  '/Users/danni/.codex/skills/cycling-coach-icu/scripts/cp_windows.py',
].find((p) => fs.existsSync(p));

if (cpPyCandidate) {
  const pyCpRaw = execFileSync('python3', [cpPyCandidate, cpInputPath, '--durations', '15,60,300,1200,3600'], {
    encoding: 'utf-8',
  });
  const pyCp = JSON.parse(pyCpRaw).best_windows;
  for (const d of ['15', '60', '300', '1200']) {
    assert.ok(pyCp[d] && tsCp[d], `Duration ${d}s should be found`);
    const diff = Math.abs(pyCp[d].watts - tsCp[d]!.watts);
    assert.ok(diff < 0.2, `CP${d} mismatch: py=${pyCp[d].watts}, ts=${tsCp[d]!.watts}`);
  }
  assert.equal(pyCp['3600'], null);
} else {
  assert.ok(Math.abs((tsCp['15']?.watts ?? 0) - 520) < 0.5);
  assert.ok(Math.abs((tsCp['300']?.watts ?? 0) - 260) < 0.5);
  assert.ok(Math.abs((tsCp['1200']?.watts ?? 0) - 215) < 0.5);
}
// 40-min ride MUST NOT produce CP60 (3600s)
assert.equal(tsCp['3600'], null);

// Gap test: 10s pause breaks strict stitching across pause
const gappedTime = [...Array.from({ length: 100 }, (_, i) => i), ...Array.from({ length: 100 }, (_, i) => 115 + i)];
const gappedWatts = gappedTime.map(() => 300);
assert.equal(bestContinuousWindow(gappedTime, gappedWatts, 150), null, 'Must never stitch across 15s pause');
assert.ok(bestContinuousWindow(gappedTime, gappedWatts, 60)?.watts === 300, 'Contiguous 60s inside segment valid');

// 2. Cross-check outdoorBlocks.ts against Python outdoor_blocks.py (when present)
const obInputPath = path.join(tmpDir, 'ob_in.json');
fs.writeFileSync(obInputPath, JSON.stringify({ time, watts, altitude, heartrate }));
const tsOb = analyzeOutdoorWorkBlocks({ time, watts, altitude, heartrate }, { ftp: 205 });
const obPyCandidate = [
  path.join(os.homedir(), '.codex/skills/cycling-coach-icu/scripts/outdoor_blocks.py'),
  '/Users/danni/.codex/skills/cycling-coach-icu/scripts/outdoor_blocks.py',
].find((p) => fs.existsSync(p));

assert.equal(tsOb.countsAsQuality, true, 'Ride with 5m@260W + 20m@215W must count as quality');
assert.ok(tsOb.workBlocks.length >= 2, 'Should detect both 5m VO2 climb and 20m threshold blocks');
if (obPyCandidate) {
  const pyObRaw = execFileSync('python3', [obPyCandidate, obInputPath, '--ftp', '205'], { encoding: 'utf-8' });
  const pyOb = JSON.parse(pyObRaw);
  assert.equal(tsOb.workBlocks.length, pyOb.detected_work_blocks.length, 'Outdoor block count should match Python');
  for (let i = 0; i < tsOb.workBlocks.length; i++) {
    const diffW = Math.abs(tsOb.workBlocks[i].avgWatts - pyOb.detected_work_blocks[i].avg_watts);
    assert.ok(diffW < 1.5, `Block ${i} avgWatts mismatch: ts=${tsOb.workBlocks[i].avgWatts} vs py=${pyOb.detected_work_blocks[i].avg_watts}`);
  }
}

// 3. Native ICU workout_doc %ftp + nested reps + readback verification
const icuPayload = buildIcuWorkoutPayload(repeatFixtureWorkout, '2026-12-28');
assert.equal(icuPayload.category, 'WORKOUT');
// Actual summed block duration: 900 + 3*(600+300+420) + 900 = 5760s
assert.equal(icuPayload.moving_time, 5760);
const hasNestedReps = icuPayload.workout_doc.steps.some((s) => s.reps === 3);
assert.ok(hasNestedReps, 'Workout should preserve reps=3 natively');
assert.ok(icuPayload.description.includes('Warmup\n- 15m ramp 50%-70% ftp'), 'ICU DSL must emit Warmup ramp block');
assert.ok(icuPayload.description.includes('3x\n- 10m 90% ftp 85rpm\n- 5m 95% ftp 75rpm\n- 7m 55% ftp'), 'ICU DSL must emit 3x nested repeat block');
assert.ok(icuPayload.description.includes('Cooldown\n- 15m ramp 70%-50% ftp'), 'ICU DSL must emit Cooldown ramp block');
const verifyRes = verifyIcuWorkoutReadback([icuPayload], icuPayload.name, icuPayload.moving_time);
assert.equal(verifyRes.ok, true);
assert.equal(verifyRes.allStepsUsePctFtp, true);
assert.equal(verifyRes.zoneTimesPopulated, false); // honest: not populated until ICU parses

// 4. Nutrition >=3h long-ride rule (exact worked example from nutrition-planning.md: 50kg, 3.5h @ 156W => ~3650-3750 kcal)
const nutLong = calculateDailyNutrition({
  date: '2026-12-28',
  weightKg: 50,
  gender: 'F',
  movingSec: 12600,
  avgWatts: 156,
  workSourceLabel: '计划 156W × 3小时30分',
});
assert.equal(nutLong.dayType, 'long');
assert.equal(nutLong.longRideRuleApplied, true);
assert.ok(nutLong.totalLowKcal >= 3600 && nutLong.totalHighKcal <= 3800, `Expected ~3650-3750, got ${nutLong.totalLowKcal}-${nutLong.totalHighKcal}`);
assert.ok(nutLong.icuNoteTitle.startsWith('营养｜'));

// 4b. Goal-aware fat-loss vs maintain budget & Chinese meal fallback parser
const fatLossRest = calculateGoalAwareDailyBudget({
  date: '2026-12-28',
  weightKg: 50,
  gender: 'F',
  goal: 'fat_loss',
  dayActivities: [],
});
assert.equal(fatLossRest.deltaKcal, -350, 'Fat loss rest day should apply -350 kcal deficit');
assert.ok(fatLossRest.proteinLowG >= 95, 'Fat loss should protect protein >= 1.9 g/kg');
assert.ok(fatLossRest.targetKcal >= 1450, 'Fat loss must respect physiological floor');
const parsedMeal = fallbackParseChineseMeal('2个水煮蛋、1碗米饭、2条能量胶');
assert.equal(parsedMeal.length, 3);
assert.ok(parsedMeal.reduce((s, x) => s + x.kcal, 0) >= 500);

// 4c. Custom food library priority matching (custom values MUST override built-in defaults)
const customMatch = matchCustomFoodsFromMealText('2条迈胜能量胶、150g鸡胸肉、半碗米饭、1杯冰美式', [
  { id: 'f1', name: '能量胶', unit: '条', kcal: 100, carbG: 25, proteinG: 0, fatG: 0, updatedAt: '' },
  { id: 'f2', name: '迈胜能量胶', unit: '条', kcal: 120, carbG: 30, proteinG: 0, fatG: 0, updatedAt: '' },
  { id: 'f3', name: '鸡胸肉', unit: '100g', kcal: 130, carbG: 0, proteinG: 24, fatG: 3, updatedAt: '' },
  { id: 'f4', name: '米饭', unit: '碗', kcal: 260, carbG: 56, proteinG: 5, fatG: 0.5, updatedAt: '' },
]);
assert.equal(customMatch.matchedItems.length, 3, 'Should match 3 custom foods');
assert.equal(customMatch.matchedItems[0].name, '迈胜能量胶', 'Longer custom name should win');
assert.equal(customMatch.matchedItems[0].kcal, 240, '2 x 120 kcal from custom table');
assert.equal(customMatch.matchedItems[1].kcal, 195, '150g / 100g x 130 kcal = 195');
assert.equal(customMatch.matchedItems[2].kcal, 130, '0.5 x 260 kcal = 130');
assert.deepEqual(customMatch.unmatchedClauses, ['1杯冰美式']);

// 5. Strava Compliance Wall in Hexagon Benchmark
const stravaSample: BenchmarkSample = {
  userId: 'bad',
  gender: 'M',
  weightKg: 70,
  ageGroup: '30-39',
  province: '浙江',
  isStravaDerived: true as any,
  metrics: { sprint: 14, anaerobic: 8.0, vo2max: 4.5, threshold: 3.8, durability: 3.5, climbing: 4.0 },
};
assert.equal(isPlausibleBenchmarkSample(stravaSample), false, 'Strava-derived sample MUST be blocked from benchmark pool');
assert.equal(
  isPlausibleBenchmarkSample({
    ...stravaSample,
    isStravaDerived: false,
    metrics: { ...stravaSample.metrics, durability: 82 },
  }),
  false,
  'Legacy 0-100 scale durability samples must be rejected from empirical pool'
);

const profile: AthleteProfile = {
  id: 'u1',
  nickname: '测试车手',
  gender: 'F',
  ageGroup: '30-39',
  weightKg: 52,
  province: '浙江',
  ftp: 205,
  membership: 'pro',
};
const sampleActivity: ActivityRecord = {
  id: 'act1',
  name: '周末长坡爬坡拉练',
  date: '2026-12-26',
  sportType: 'Ride',
  originProvider: 'icu_garmin',
  isStravaDerived: false,
  movingSec: 7200,
  distanceKm: 52,
  elevationM: 1180,
  avgWatts: 168,
  npWatts: 192,
  intensityFactor: 0.94,
  tss: 175,
  workKj: 1210,
  decouplingPct: 3.4,
  cpWindows: tsCp,
  workBlocks: tsOb.workBlocks,
  stimulusClass: tsOb.stimulusClass,
  countsAsQuality: tsOb.countsAsQuality,
};
const hex = buildHexagonReport({
  profile,
  activities: [sampleActivity],
  cohort: { gender: 'F', weightBand: '<55', ageGroup: 'ALL', province: '全国' },
  empiricalPool: [],
  isPro: true,
});
assert.equal(hex.dimensions.length, 6);
assert.equal(hex.benchmarkMeta.priorWeightPct, 100);

// 6. Riduck Strava Writeback idempotency & non-overwrite guarantee
const settings = {
  enabled: true,
  template: 'detailed' as const,
  position: 'append' as const,
  onlyCycling: true,
  includeSignature: true,
  includeShareLink: true,
};
const { blockText, payloadHash } = renderRiduckBlock(sampleActivity, settings, { aiOneLiner: '爬坡输出扎实，明日轻松 Z1 排酸。' });
const m1 = mergeStravaDescription({
  existingDescription: '今天和车友一起拉长坡，风景超绝！',
  blockText,
  payloadHash,
  position: 'append',
});
assert.equal(m1.changed, true);
assert.ok(m1.mergedDescription.includes('今天和车友一起拉长坡，风景超绝！'));
assert.ok(m1.mergedDescription.includes(MARKER_START));

// Re-running with same hash MUST skip (no webhook loop!)
const m2 = mergeStravaDescription({
  existingDescription: m1.mergedDescription,
  blockText,
  payloadHash,
  position: 'append',
  previouslyWrittenHash: m1.payloadHash,
});
assert.equal(m2.changed, false);
assert.equal(m2.skippedReason, 'idempotent_same_hash');

// User manually deleting CyclingHub block MUST be respected (opt-out)
const m3 = mergeStravaDescription({
  existingDescription: '我只要自己的日记',
  blockText,
  payloadHash,
  position: 'append',
  previouslyWrittenHash: m1.payloadHash,
});
assert.equal(m3.changed, false);
assert.equal(m3.skippedReason, 'user_removed_block');

// 7. Periodized Race Plan + Dynamic Re-plan alert (only triggers on genuine <48h overlap, not 3+ days apart)
const plan = generateRacePlan({
  input: {
    raceName: '春季长爬坡赛',
    raceDate: '2027-02-28',
    raceType: 'climb',
    distanceKm: 35,
    elevationM: 1150,
    weeklyHours: 10,
    availableDays: [2, 4, 6, 7],
    strengthDays: [3],
    weekendHardRide: true,
    weightKg: 52,
    ftp: 205,
    startDate: '2026-12-28',
  },
  catalog: [repeatFixtureWorkout],
  recentActivities: [{ ...sampleActivity, date: '2026-12-28' }], // Monday hard ride right before Tuesday quality (1 day gap)
  gender: 'F',
});
assert.ok(plan.totalWeeks >= 8);
assert.ok(plan.phases.some((p) => p.phase === 'Taper'));
assert.ok(plan.dynamicAdjustmentAlert !== null, 'Back-to-back hard ride (1 day gap) should trigger dynamic re-plan suggestion');
assert.ok(plan.days.some((d) => d.nutrition.longRideRuleApplied), '10h/wk plan should include >=3h long ride triggering formula rule');

// 7b. 30-day training audit summary for AI Coach intake
const audit30d = buildLast30DaysAudit([sampleActivity], 205, 52, Date.UTC(2026, 11, 28, 12, 0, 0));
assert.equal(audit30d.totalRides, 1);
assert.equal(audit30d.qualityCount, 1);
assert.equal(audit30d.longestRideMin, 120);
assert.equal(audit30d.weeklyBuckets.length, 4);
assert.ok(formatAudit30dForPrompt(audit30d).includes('周末长坡爬坡拉练'));

// 8. Continuous-window eFTP estimation (CP20 + 2-param CP model + zero hallucination on empty rides)
const ftpEst = estimateCurrentFtp({
  activities: [sampleActivity],
  currentFtp: 195,
  weightKg: 52,
  lookbackDays: 42,
  nowMs: Date.UTC(2026, 11, 28, 12, 0, 0),
});
assert.ok(ftpEst.estimatedFtp !== null && ftpEst.estimatedFtp >= 200 && ftpEst.estimatedFtp <= 212, `Expected eFTP ~204W, got ${ftpEst.estimatedFtp}`);
assert.equal(ftpEst.suggestedAction, 'upgrade');
assert.ok(ftpEst.candidates.some((c) => c.id === 'cp20'), 'Should include CP20 evidence');
assert.ok(ftpEst.candidates.some((c) => c.id === 'cp_model'), 'Should fit 2-parameter CP model with 5m + 20m');
assert.ok(ftpEst.wPrimeKj !== null && ftpEst.wPrimeKj >= 5 && ftpEst.wPrimeKj <= 30, `Expected plausible W', got ${ftpEst.wPrimeKj}`);

const ftpEmpty = estimateCurrentFtp({
  activities: [],
  currentFtp: 205,
  weightKg: 52,
  lookbackDays: 42,
  nowMs: Date.UTC(2026, 11, 28, 12, 0, 0),
});
assert.equal(ftpEmpty.estimatedFtp, null, 'Must never hallucinate FTP with zero rides');
assert.equal(ftpEmpty.confidence, 'insufficient');

// 9. Symmetric Multi-Period CP & Aerobic Efficiency progress comparison (1m vs prev1m, 3m vs prev3m, 3m vs 6m ago)
const olderActivity: ActivityRecord = {
  ...sampleActivity,
  id: 'act_old',
  name: '上月有氧爬坡',
  date: '2026-11-15',
  avgWatts: 175,
  npWatts: 184,
  avgHr: 158,
  decouplingPct: 5.2,
  cpWindows: {
    '300': { durationSec: 300, watts: 242, startSec: 0, endSec: 300, activityId: 'act_old', activityDate: '2026-11-15', activityName: '上月有氧爬坡' },
    '1200': { durationSec: 1200, watts: 200, startSec: 0, endSec: 1200, activityId: 'act_old', activityDate: '2026-11-15', activityName: '上月有氧爬坡' },
  },
};
const olderActivity2: ActivityRecord = {
  ...olderActivity,
  id: 'act_old_2',
  date: '2026-11-22',
  avgHr: 160,
  decouplingPct: 5.8,
};
const olderHighViMountain: ActivityRecord = {
  ...olderActivity,
  id: 'act_old_mtn',
  date: '2026-11-18',
  avgWatts: 100,
  npWatts: 148, // VI = 1.48 mountain climb + downhill coast -> MUST be excluded from steady decoupling!
  avgHr: 132,
  decouplingPct: 14.4,
};
const halfYearAgoActivity: ActivityRecord = {
  ...olderActivity,
  id: 'act_6m',
  name: '半年前基础爬坡',
  date: '2026-05-20',
  avgHr: 162,
  decouplingPct: 6.1,
  cpWindows: {
    '300': { durationSec: 300, watts: 230, startSec: 0, endSec: 300, activityId: 'act_6m', activityDate: '2026-05-20', activityName: '半年前基础爬坡' },
    '1200': { durationSec: 1200, watts: 190, startSec: 0, endSec: 1200, activityId: 'act_6m', activityDate: '2026-05-20', activityName: '半年前基础爬坡' },
  },
};
const newerActivity: ActivityRecord = {
  ...sampleActivity,
  avgWatts: 178,
  npWatts: 186,
  avgHr: 150,
  decouplingPct: 2.4,
};
const newerActivity2: ActivityRecord = {
  ...newerActivity,
  id: 'act_new_2',
  date: '2026-12-20',
  avgHr: 148,
  decouplingPct: 2.8,
};
const newerActivityOutlier: ActivityRecord = {
  ...newerActivity,
  id: 'act_new_outlier',
  date: '2026-12-12',
  avgHr: 152,
  decouplingPct: 14.2, // single outlier ride inside [-5..15] -> MAD+IQR trimmed mean must drop it (2.6%), NOT jump to 6.5%!
};
const newerActivityZ1Recovery: ActivityRecord = {
  ...newerActivity,
  id: 'act_new_z1',
  date: '2026-12-10',
  avgWatts: 112,
  npWatts: 114, // < 60% FTP Z1 recovery spin -> MUST be excluded from EF so resting HR floor doesn't depress EF!
  avgHr: 118,
  decouplingPct: 2.5,
};
const progress = buildProgressCompareReport({
  activities: [newerActivity, newerActivity2, newerActivityOutlier, newerActivityZ1Recovery, olderActivity, olderActivity2, olderHighViMountain, halfYearAgoActivity],
  currentFtp: 205,
  weightKg: 52,
  preset: '1m_vs_prev1m',
  nowMs: Date.UTC(2026, 11, 28, 12, 0, 0),
});
const row20 = progress.cpRows.find((r) => r.key === '1200');
assert.ok(row20 && row20.deltaWatts !== null && row20.deltaWatts >= 10, `Expected 20m gain >=10W, got ${row20?.deltaWatts}`);
assert.ok(progress.efDeltaPct !== null && progress.efDeltaPct > 0, 'Lower HR at same NP should show positive EF gain');
assert.equal(progress.recentEfCount, 3, `Z1 <60% FTP recovery ride must be excluded from EF, got count ${progress.recentEfCount}`);
assert.equal(progress.recentAvgDecoupling, 2.6, `Outlier-trimmed mean decoupling must drop single 14.2% outlier, got ${progress.recentAvgDecoupling}`);
assert.equal(progress.baselineAvgDecoupling, 5.5, `High-VI 1.48 mountain climb must be excluded from steady baseline decoupling, got ${progress.baselineAvgDecoupling}`);
assert.equal(progress.baselineDecouplingCount, 2, 'High-VI mountain ride must not be counted in baselineDecouplingCount');
assert.ok(progress.highlights.length >= 2);

const progress6m = buildProgressCompareReport({
  activities: [newerActivity, newerActivity2, olderActivity, halfYearAgoActivity],
  currentFtp: 205,
  weightKg: 52,
  preset: '3m_vs_6m_ago',
  nowMs: Date.UTC(2026, 11, 28, 12, 0, 0),
});
const row20_6m = progress6m.cpRows.find((r) => r.key === '1200');
assert.ok(row20_6m && row20_6m.deltaWatts !== null && row20_6m.deltaWatts >= 20, `Expected 6m-ago 20m gain >=20W, got ${row20_6m?.deltaWatts}`);
assert.equal(progress6m.baselineAvgDecoupling, null, 'Single 6m-ago ride must NEVER represent 90-day decoupling');
assert.equal(progress6m.baselineEf, null, 'Single 6m-ago ride must NEVER represent 90-day EF');

// 9b. Sparse/unstreamed baseline MUST NEVER fabricate fake +84W eFTP or 25.8% decoupling jumps
const sparseOldRide: ActivityRecord = {
  ...olderActivity,
  id: 'act_sparse_old',
  date: '2026-09-29',
  npWatts: 126,
  decouplingPct: 25.8,
  cpWindows: {},
};
const sparseProgress = buildProgressCompareReport({
  activities: [newerActivity, sparseOldRide],
  currentFtp: 210,
  weightKg: 50,
  preset: '3m_vs_prev3m',
  nowMs: Date.UTC(2026, 11, 28, 12, 0, 0),
});
assert.equal(sparseProgress.baselineInsufficient, true, 'Unstreamed sparse baseline must be flagged insufficient');
assert.equal(sparseProgress.baselineEFtp, null, 'Must never fabricate baseline eFTP without 1Hz streams');
assert.equal(sparseProgress.eFtpDeltaWatts, null, 'Must never show bogus +84W jump on insufficient baseline');
assert.equal(sparseProgress.baselineAvgDecoupling, null, 'Must reject 25.8% sensor-glitch decoupling');
assert.equal(sparseProgress.recentAvgDecoupling, null, 'Single recent ride must NEVER populate 90-day decoupling');

// 10. Nutrition Gap-Filler (custom-food-first) & Race 3-Day Carb Load Plan
const gapPlan = suggestGapFillMeals({
  remaining: { kcal: 720, carbG: 105, proteinG: 36, fatG: 12 },
  customFoods: [
    { id: 'cf1', name: '熟米饭', unit: '100g', kcal: 116, carbG: 26, proteinG: 2.6, fatG: 0.3, updatedAt: '' },
    { id: 'cf2', name: '鸡胸肉', unit: '100g', kcal: 130, carbG: 0, proteinG: 24, fatG: 3, updatedAt: '' },
  ],
  goal: 'maintain',
});
assert.ok(gapPlan.options.length >= 2, 'Should produce custom-priority and standard options');
assert.ok(gapPlan.options[0].items.some((x) => x.fromCustom), 'Option A should prioritize custom food library');
const raceCarb = buildRaceCarbLoadPlan({ weightKg: 50, raceDurationMin: 95, gelCarbEachG: 35 });
assert.equal(raceCarb.days.length, 4);
assert.ok(raceCarb.gelPlan.recommendedGels >= 2);

// 11. 9-Archetype Diversity Test (ensure Sprinter, Puncheur, TT, Rouleur, Climber, Randonneur, All-Rounder DO NOT collapse into Climber!)
const mkAct = (opts: {
  id: string;
  distKm: number;
  elevM: number;
  movingSec: number;
  avgWatts?: number;
  npWatts?: number;
  workKj?: number;
  decoupling?: number | null;
  cp: Record<string, number>;
  climbBlocks?: number;
}): ActivityRecord => {
  const avgW = opts.avgWatts ?? 200;
  const npW = opts.npWatts ?? Math.round(avgW * 1.06);
  const kj = opts.workKj ?? Math.round((avgW * opts.movingSec) / 1000);
  return {
    id: opts.id,
    name: opts.id,
    date: '2026-11-20',
    sportType: 'Ride',
    originProvider: 'icu_garmin',
    isStravaDerived: false,
    movingSec: opts.movingSec,
    distanceKm: opts.distKm,
    elevationM: opts.elevM,
    avgWatts: avgW,
    npWatts: npW,
    intensityFactor: 0.85,
    tss: 120,
    workKj: kj,
    decouplingPct: opts.decoupling ?? 4.5,
    cpWindows: Object.fromEntries(
      Object.entries(opts.cp).map(([k, watts]) => [
        k,
        { durationSec: Number(k), watts, startSec: 0, endSec: Number(k), activityId: opts.id, activityDate: '2026-11-20', activityName: opts.id },
      ])
    ),
    workBlocks: Array.from({ length: opts.climbBlocks || 0 }, () => ({
      startSec: 0,
      endSec: 600,
      durationSec: 600,
      avgWatts: 240,
      pctFtp: 105,
      kind: '爬坡阈值',
      score: 80,
      placement: 'mid' as const,
    })),
    stimulusClass: 'tempo_threshold',
    countsAsQuality: true,
  };
};

const baseCohort = { gender: 'M' as const, weightBand: 'ALL' as const, ageGroup: 'ALL' as const, province: '全国' };
const mkProfile = (weightKg: number, ftp: number, gender: 'M' | 'F' = 'M'): AthleteProfile => ({
  id: 'u_arch',
  nickname: '测试',
  gender,
  ageGroup: '30-39',
  weightKg,
  province: '全国',
  ftp,
  membership: 'pro',
});

const sprinterRep = buildHexagonReport({
  profile: mkProfile(76, 250),
  activities: [mkAct({ id: 's1', distKm: 60, elevM: 120, movingSec: 5400, cp: { '5': 1320, '15': 1140, '30': 680, '60': 510, '300': 305, '1200': 260 } })],
  cohort: baseCohort,
  empiricalPool: [],
  isPro: true,
});
assert.equal(sprinterRep.riderTypeEn, 'Sprinter', `Expected Sprinter, got ${sprinterRep.riderTypeEn}`);

const puncheurRep = buildHexagonReport({
  profile: mkProfile(68, 235),
  activities: [mkAct({ id: 'p1', distKm: 65, elevM: 420, movingSec: 5400, cp: { '5': 920, '15': 780, '30': 700, '60': 590, '300': 365, '1200': 248 } })],
  cohort: baseCohort,
  empiricalPool: [],
  isPro: true,
});
assert.equal(puncheurRep.riderTypeEn, 'Puncheur', `Expected Puncheur, got ${puncheurRep.riderTypeEn}`);

const ttRep = buildHexagonReport({
  profile: mkProfile(74, 305),
  activities: [
    mkAct({ id: 't1', distKm: 90, elevM: 180, movingSec: 7200, avgWatts: 225, npWatts: 238, decoupling: 6.5, cp: { '5': 940, '15': 810, '30': 550, '60': 460, '300': 330, '1200': 320, '3600': 250 } }),
    mkAct({ id: 't2', distKm: 80, elevM: 150, movingSec: 6000, avgWatts: 220, npWatts: 230, decoupling: 6.2, cp: { '1200': 315 } }),
    mkAct({ id: 't3', distKm: 70, elevM: 120, movingSec: 5400, avgWatts: 215, npWatts: 225, decoupling: 6.0, cp: { '1200': 310 } }),
  ],
  cohort: baseCohort,
  empiricalPool: [],
  isPro: true,
});
assert.ok(ttRep.riderTypeEn === 'TT Specialist' || ttRep.riderTypeEn === 'Rouleur / Diesel', `Expected TT/Rouleur, got ${ttRep.riderTypeEn}`);

const climberRep = buildHexagonReport({
  profile: mkProfile(56, 250),
  activities: [
    mkAct({ id: 'c1', distKm: 75, elevM: 1600, movingSec: 9000, avgWatts: 185, npWatts: 200, decoupling: 4.5, cp: { '5': 680, '15': 580, '30': 420, '60': 360, '300': 315, '1200': 265, '3600': 225 }, climbBlocks: 3 }),
    mkAct({ id: 'c2', distKm: 70, elevM: 1400, movingSec: 8400, avgWatts: 180, npWatts: 196, decoupling: 4.8, cp: { '300': 305, '1200': 260 }, climbBlocks: 3 }),
    mkAct({ id: 'c3', distKm: 65, elevM: 1300, movingSec: 7800, avgWatts: 175, npWatts: 192, decoupling: 4.9, cp: { '300': 298, '1200': 255 }, climbBlocks: 2 }),
  ],
  cohort: baseCohort,
  empiricalPool: [],
  isPro: true,
});
assert.ok(climberRep.riderTypeEn === 'Pure Climber' || climberRep.riderTypeEn === 'GC Contender', `Expected Pure Climber/GC, got ${climberRep.riderTypeEn}`);

const randonneurRep = buildHexagonReport({
  profile: mkProfile(70, 215),
  activities: Array.from({ length: 24 }, (_, i) =>
    mkAct({
      id: `r${i}`,
      distKm: 130,
      elevM: 450,
      movingSec: 14400,
      avgWatts: 192,
      npWatts: 205,
      workKj: 2800,
      decoupling: 1.8,
      cp: { '5': 820, '15': 710, '30': 490, '60': 420, '300': 265, '1200': 225, '3600': 214 },
    })
  ),
  cohort: baseCohort,
  empiricalPool: [],
  isPro: true,
});
assert.equal(randonneurRep.riderTypeEn, 'Endurance Randonneur', `Expected Endurance Randonneur, got ${randonneurRep.riderTypeEn}`);

const allRounderRep = buildHexagonReport({
  profile: mkProfile(68, 241),
  activities: Array.from({ length: 24 }, (_, i) =>
    mkAct({
      id: `a${i}`,
      distKm: 80,
      elevM: 520,
      movingSec: 7800,
      avgWatts: 185,
      npWatts: 198,
      workKj: 2200,
      decoupling: 4.8,
      cp: { '5': 840, '15': 730, '30': 515, '60': 435, '300': 296, '1200': 254, '3600': 218 },
    })
  ),
  cohort: baseCohort,
  empiricalPool: [],
  isPro: true,
});
assert.equal(allRounderRep.riderTypeEn, 'All-Rounder', `Expected All-Rounder, got ${allRounderRep.riderTypeEn}`);

// 12. V2 Durability & OpenData BSA Sprint Realism Checks (zero manual-FTP bias + accurate female GC endurance vs moderate sprint)
const femaleEnduranceRides = Array.from({ length: 65 }, (_, i) =>
  mkAct({
    id: `f${i}`,
    distKm: 95,
    elevM: 600,
    movingSec: i < 40 ? 11400 : 7800,
    avgWatts: 162,
    npWatts: 175,
    workKj: i < 10 ? 2750 : 1850,
    decoupling: 4.2,
    cp: { '5': 682, '15': 638, '30': 496, '60': 374, '300': 242, '1200': 220, '3600': 191 },
    climbBlocks: i < 4 ? 2 : 0,
  })
);
const fRepLowFtp = buildHexagonReport({
  profile: mkProfile(50, 190, 'F'),
  activities: femaleEnduranceRides,
  cohort: { gender: 'F', weightBand: 'ALL', ageGroup: 'ALL', province: '全国' },
  empiricalPool: [],
  isPro: true,
});
const fRepHighFtp = buildHexagonReport({
  profile: mkProfile(50, 240, 'F'),
  activities: femaleEnduranceRides,
  cohort: { gender: 'F', weightBand: 'ALL', ageGroup: 'ALL', province: '全国' },
  empiricalPool: [],
  isPro: true,
});
const durLow = fRepLowFtp.dimensions.find((d) => d.key === 'durability')!;
const durHigh = fRepHighFtp.dimensions.find((d) => d.key === 'durability')!;
const sprF = fRepLowFtp.dimensions.find((d) => d.key === 'sprint')!;
assert.equal(durLow.rawValue, durHigh.rawValue, 'V2 durability must be 100% immune to manual FTP changes');
assert.ok(durLow.percentile >= 92, `Expected 50kg female with 65 long rides & 3.82W/kg CP60 to be Top 8% durability, got ${durLow.percentile}%`);
assert.ok(sprF.percentile >= 65 && sprF.percentile <= 85, `Expected 682W 5s sprint on 50kg female to be realistic Top 15-35%, not Top 4%, got ${sprF.percentile}%`);
assert.ok(
  fRepLowFtp.riderTypeEn === 'GC Contender' || fRepLowFtp.riderTypeEn === 'Pure Climber',
  `Expected GC Contender / Pure Climber for female endurance climber, got ${fRepLowFtp.riderTypeEn}`
);

// 13. One-Time Redeem Code Pool, Single-Use Guard, Renewal Stacking & Production Mock-Pay Lock
const prevDataDir = process.env.DATA_DIR;
const redeemTestDir = path.join(tmpDir, 'redeem-store');
process.env.DATA_DIR = redeemTestDir;
resetRedeemStoreCache();
resetRedeemRateLimiter();
try {
  // Alphabet strictly excludes 0, O, 1, I and prefixes match SKU specs
  for (const ch of ['0', 'O', '1', 'I']) {
    assert.equal(REDEEM_CODE_ALPHABET.includes(ch), false, `Alphabet must omit confusing char ${ch}`);
  }
  const monthCodes = generateOneTimeCodes({ sku: 'pro_month', count: 5, batch: 'test_b1' });
  const quarterCodes = generateOneTimeCodes({ sku: 'pro_quarter', count: 2, batch: 'test_b1' });
  const yearCodes = generateOneTimeCodes({ sku: 'pro_year', count: 2, batch: 'test_b1' });
  const raceCodes = generateOneTimeCodes({ sku: 'pro_race', count: 2, batch: 'test_b1' });
  assert.ok(monthCodes.every((r) => /^CHM-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/.test(r.code) && r.days === 30 && r.priceYuan === 19.9));
  assert.ok(quarterCodes.every((r) => /^CHQ-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/.test(r.code) && r.days === 90 && r.priceYuan === 49.9));
  assert.ok(yearCodes.every((r) => /^CHY-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/.test(r.code) && r.days === 365 && r.priceYuan === 99));
  assert.ok(raceCodes.every((r) => /^CHR-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/.test(r.code) && r.days === 7 && r.priceYuan === 9.9 && r.tier === 'pro_race'));
  assert.equal(MEMBERSHIP_SKUS.pro_race.days, 7);

  const importRes = importRedeemCodes([...monthCodes, ...quarterCodes, ...yearCodes, ...raceCodes]);
  assert.equal(importRes.added, 11);
  const dupImport = importRedeemCodes([monthCodes[0]]);
  assert.equal(dupImport.added, 0);
  assert.equal(dupImport.skipped, 1);

  // Case + whitespace + missing-hyphen tolerance on first redemption
  const targetCode = monthCodes[0].code;
  const messyInput = `  ${targetCode.toLowerCase().replace(/-/g, ' ')}  `;
  const r1 = consumeRedeemCode({ rawCode: messyInput, userId: 'u_alice', allowLegacyCodes: false });
  assert.equal(r1.ok, true);
  if (r1.ok) {
    assert.equal(r1.channel, 'mbd_redeem');
    assert.equal(r1.sku, 'pro_month');
    assert.equal(r1.days, 30);
    assert.equal(r1.priceYuan, 19.9);
  }

  // Second redemption by same OR another user MUST fail with exact message
  const r2 = consumeRedeemCode({ rawCode: targetCode, userId: 'u_alice', allowLegacyCodes: false });
  assert.equal(r2.ok, false);
  if (!r2.ok) {
    assert.equal(r2.reason, 'already_used');
    assert.equal(r2.error, '该兑换码已被使用');
  }
  const r3 = consumeRedeemCode({ rawCode: targetCode.replace(/-/g, ''), userId: 'u_bob', allowLegacyCodes: false });
  assert.equal(r3.ok, false);
  if (!r3.ok) assert.equal(r3.error, '该兑换码已被使用');

  // Revoked code rejected
  const poolDb = loadRedeemCodesDb();
  poolDb.codes[monthCodes[1].code].revoked = true;
  saveRedeemCodesDb(poolDb);
  const rRev = consumeRedeemCode({ rawCode: monthCodes[1].code, userId: 'u_bob', allowLegacyCodes: false });
  assert.equal(rRev.ok, false);
  if (!rRev.ok) assert.equal(rRev.reason, 'revoked');

  // Legacy code switch respected
  const rLegOff = consumeRedeemCode({ rawCode: 'CYCLINGPRO2026', userId: 'u_bob', allowLegacyCodes: false });
  assert.equal(rLegOff.ok, false);
  const rLegOn = consumeRedeemCode({ rawCode: 'cyclingpro2026', userId: 'u_bob', allowLegacyCodes: true });
  assert.equal(rLegOn.ok, true);
  if (rLegOn.ok) assert.equal(rLegOn.channel, 'redeem');

  // Renewal expiry stacking & non-downgrade protection
  const baseNow = Date.UTC(2026, 11, 29, 0, 0, 0);
  const firstGrant = computeStackedMembership({
    currentTier: 'free',
    currentExpiresAt: null,
    addTier: 'pro',
    addDays: 30,
    nowMs: baseNow,
  });
  assert.equal(firstGrant.extended, false);
  const stackedGrant = computeStackedMembership({
    currentTier: firstGrant.membership,
    currentExpiresAt: firstGrant.proExpiresAt,
    addTier: 'pro',
    addDays: 90,
    nowMs: baseNow,
  });
  assert.equal(stackedGrant.extended, true);
  const totalDays = Math.round((Date.parse(stackedGrant.proExpiresAt) - baseNow) / 86_400_000);
  assert.equal(totalDays, 120, `Expected stacked 30+90=120 days, got ${totalDays}`);

  const noDowngrade = computeStackedMembership({
    currentTier: 'pro',
    currentExpiresAt: stackedGrant.proExpiresAt,
    addTier: 'pro_race',
    addDays: 7,
    nowMs: baseNow,
  });
  assert.equal(noDowngrade.membership, 'pro', 'Stacking 7-day pro_race must never downgrade active pro');
  assert.equal(Math.round((Date.parse(noDowngrade.proExpiresAt) - baseNow) / 86_400_000), 127);

  // Brute-force rate limiter blocks after 8 failures in 10 minutes
  for (let i = 0; i < 8; i++) {
    assert.equal(checkRedeemRateLimit('user:brute', 8, baseNow + i * 1000).allowed, true);
    recordRedeemFailure('user:brute', baseNow + i * 1000);
  }
  assert.equal(checkRedeemRateLimit('user:brute', 8, baseNow + 9000).allowed, false);
  assert.equal(checkRedeemRateLimit('user:brute', 8, baseNow + 11 * 60_000).allowed, true);

  // Production mock payment MUST be disabled when no real merchant configured
  assert.equal(
    resolveDomesticPayPolicy({ nodeEnv: 'production', realPayConfigured: false }).mockPayAllowed,
    false
  );
  assert.equal(
    resolveDomesticPayPolicy({ nodeEnv: 'development', realPayConfigured: false }).mockPayAllowed,
    true
  );
} finally {
  if (prevDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = prevDataDir;
  resetRedeemStoreCache();
  resetRedeemRateLimiter();
}

// 14. FIT Parser async signature + corrupted/missing-options safe rejection & error taxonomy regression
await (async () => {
  await assert.rejects(
    () => parseFitActivityBuffer(Buffer.from('not-a-valid-fit-binary-at-all-0123456789'), { filename: 'bad.fit', ftp: 220 }),
    (err: unknown) => {
      const msg = String((err as any)?.message || err);
      assert.ok(!/cannot read properties of undefined/i.test(msg), `Must not throw undefined deref: ${msg}`);
      assert.equal(classifyErrorCategory(err), 'fit_parse');
      assert.equal(classifyClientError(err), 'fit_parse');
      return true;
    }
  );
  await assert.rejects(
    () => (parseFitActivityBuffer as any)(Buffer.from('corrupt-bytes-no-options-0123456789'), undefined),
    (err: unknown) => {
      const msg = String((err as any)?.message || err);
      assert.ok(!/cannot read properties of undefined/i.test(msg), `Missing options must fall back safely: ${msg}`);
      assert.equal(classifyErrorCategory(err), 'fit_parse');
      return true;
    }
  );

  // Error classifier false-positive regression: words containing "pro" must NEVER map to pro_required
  for (const falsePositive of [
    new TypeError("Cannot read properties of undefined (reading 'replace')"),
    new Error('proxy connection reset'),
    new Error('profile payload malformed'),
    new Error('protocol mismatch during handshake'),
  ]) {
    assert.notEqual(classifyErrorCategory(falsePositive), 'pro_required', `Server misclassified: ${falsePositive.message}`);
    assert.notEqual(classifyClientError(falsePositive), 'pro_required', `Client misclassified: ${falsePositive.message}`);
  }
  assert.equal(
    classifyErrorCategory(new TypeError("Cannot read properties of undefined (reading 'replace')")),
    'type_error'
  );
  assert.equal(classifyErrorCategory(new Error('拉取 Intervals.icu 活动列表失败 (401)')), 'http_401');
  assert.equal(classifyErrorCategory(new Error('拉取 Intervals.icu 活动列表失败 (403)')), 'http_403');
  assert.equal(classifyErrorCategory(new Error('拉取 Intervals.icu 活动列表失败 (429)')), 'http_429');
  assert.equal(classifyErrorCategory(new Error('拉取 Intervals.icu 活动列表失败 (502)')), 'http_502');
  assert.equal(classifyErrorCategory(new Error('拉取 Intervals.icu 活动列表失败 (504)')), 'http_504');
  assert.equal(classifyErrorCategory({ code: 'MOCK_PAY_DISABLED', message: '线上已关闭模拟支付' }), 'mock_pay_disabled');
  assert.equal(classifyErrorCategory({ code: 'PRO_REQUIRED', message: '请升级' }), 'pro_required');
  assert.equal(classifyErrorCategory(new Error('AI 灵活营养师为 Pro 会员专属功能，请先升级 Pro 解锁')), 'pro_required');
  assert.equal(classifyClientError(new Error('请求失败 (429)')), 'http_429');
  assert.equal(classifyClientError({ code: 'MOCK_PAY_DISABLED', message: '线上已关闭模拟支付' }), 'mock_pay_disabled');
  assert.equal(classifyClientError(new Error('请先解锁 Pro 功能')), 'pro_required');
  assert.equal(classifyClientError(new Error('该兑换码已被使用')), 'redeem_used');
})();

// 15. Corrupted `{}` FIT-Promise activity self-healing in users-db.json, upsertRealActivities & offlineCache
{
  assert.equal(sanitizeActivityRecord({}), null, 'Empty Promise artifact `{}` must be dropped');
  assert.equal(sanitizeActivityRecord({ id: 'x' }), null, 'Missing date must be dropped');
  const cleanedFront = sanitizeClientActivities([
    {} as any,
    null as any,
    { id: 'icu_1', date: '2026-12-20', movingSec: 3600 } as any,
  ]);
  assert.equal(cleanedFront.length, 1);
  assert.deepEqual(cleanedFront[0].workBlocks, []);
  assert.equal(cleanedFront[0].name, '骑行 (2026-12-20)');

  const cleanApp = sanitizeClientAppState({
    profile: { id: 'u1', nickname: '骑友', gender: 'M', ageGroup: '30-39', weightKg: 70, province: '浙江', ftp: 220, membership: 'free' },
    connections: { icu: { connected: true }, strava: { connected: false } },
    stravaWritebackSettings: settings,
    stravaRateLimit: { shortUsage: 0, shortLimit: 100, dailyUsage: 0, dailyLimit: 1000, updatedAt: '' },
    writebackLogs: [],
    activities: [{} as any, sampleActivity],
    activePlan: null,
    orders: [],
  });
  assert.ok(cleanApp);
  assert.equal(cleanApp!.activities.length, 1);
  assert.equal(cleanApp!.activities[0].id, sampleActivity.id);

  const prevDir = process.env.DATA_DIR;
  const healDir = path.join(tmpDir, 'heal-store');
  process.env.DATA_DIR = healDir;
  resetMultiUserDbCache();
  try {
    fs.mkdirSync(healDir, { recursive: true });
    // Simulate legacy pre-SQLite users-db.json containing corrupted `{}` Promise records on disk
    const legacyUid = 'u_legacy_heal_01';
    const legacyDb = {
      version: 2,
      users: {
        [legacyUid]: {
          id: legacyUid,
          account: 'heal@example.com',
          accountKind: 'email',
          email: 'heal@example.com',
          createdAt: '2026-12-01T00:00:00.000Z',
          state: {
            profile: {
              id: legacyUid,
              nickname: 'Heal',
              gender: 'M',
              ageGroup: '30-39',
              weightKg: 70,
              province: '浙江',
              ftp: 220,
              membership: 'free',
              proExpiresAt: null,
            },
            connections: {
              icu: { provider: 'icu', connected: false },
              strava: { provider: 'strava', connected: false },
            },
            stravaWritebackSettings: settings,
            stravaRateLimit: { shortUsage: 0, shortLimit: 100, dailyUsage: 0, dailyLimit: 1000, updatedAt: '' },
            writebackLogs: [],
            activities: [{}, {}, sampleActivity],
            activePlan: null,
            scheduledWorkouts: [],
            nutritionGoal: 'maintain',
            nutritionLogs: {},
            orders: [],
            usedRedeemCodes: [],
          },
        },
      },
      accountIndex: { 'heal@example.com': legacyUid },
      sessions: {},
      smsCodes: {},
      empiricalPool: [],
    };
    const dbPath = path.join(healDir, 'users-db.json');
    fs.writeFileSync(dbPath, JSON.stringify(legacyDb));

    resetMultiUserDbCache();
    const reloaded = loadMultiUserDb();
    assert.equal(
      reloaded.users[legacyUid].state.activities.length,
      1,
      'loadMultiUserDb must migrate users-db.json -> cycling-hub.sqlite and strip `{}` records on startup'
    );
    assert.ok(fs.existsSync(getSqliteDbFilePath()), 'cycling-hub.sqlite must be created in DATA_DIR');
    assert.ok(
      fs.existsSync(path.join(healDir, 'users-db.pre-sqlite.bak.json')),
      'Non-destructive safety backup users-db.pre-sqlite.bak.json must be preserved'
    );
    // Reloading again from SQLite WAL after cache reset must preserve healed activity & full cpWindows
    resetMultiUserDbCache();
    const fromSqlite = loadMultiUserDb();
    assert.equal(fromSqlite.users[legacyUid].state.activities.length, 1);
    const safeClient = getSafeClientState(legacyUid);
    assert.equal(safeClient.activities.length, 1);
    // upsertRealActivities must never throw TypeError on b.date.localeCompare
    const upRes = upsertRealActivities(legacyUid, [{} as any, sampleActivity]);
    assert.equal(upRes.totalReal, 1);
  } finally {
    if (prevDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDir;
    resetMultiUserDbCache();
  }
}

// 16. FTP Estimator Maximal-Envelope Discipline: reject sub-maximal Z2 60m & intermittent 45m Over-Under w/ rest valleys,
//     preserve genuine maximal climbs + upper-convex-hull 2-param CP, and enforce headline === [主锚点] consistency
{
  const mkCp = (d: number, w: number, startSec: number, id: string, date: string, name: string) => ({
    durationSec: d,
    watts: w,
    startSec,
    endSec: startSec + d,
    activityId: id,
    activityDate: date,
    activityName: name,
  });

  // Simulated Over-Under 3x12m @ ~209W with two 5m @ 116W Z1 recovery valleys
  const overUnderPreview = Array.from({ length: 80 }, (_, idx) => {
    const t = idx * 60;
    const inRest = (t >= 1920 && t <= 2220) || (t >= 2940 && t <= 3240);
    return { t, w: inRest ? 116 : t >= 1200 && t <= 3960 ? 208 : 130, hr: inRest ? 132 : 168 };
  });

  const realWorldMix: ActivityRecord[] = [
    mkAct({
      id: 'zwift_z2',
      distKm: 77.6,
      elevM: 117,
      movingSec: 7232,
      avgWatts: 169,
      npWatts: 171,
      cp: {},
    }),
    {
      ...mkAct({ id: 'zwift_ou', distKm: 56.4, elevM: 85, movingSec: 5447, avgWatts: 160, npWatts: 174, cp: {} }),
      sportType: 'VirtualRide',
      name: 'Zwift - Over-Under 3×12分',
      date: '2026-12-23',
      cpWindows: {
        '1800': mkCp(1800, 191.1, 1140, 'zwift_ou', '2026-12-23', 'Zwift - Over-Under 3×12分'),
        '2700': mkCp(2700, 188.1, 1200, 'zwift_ou', '2026-12-23', 'Zwift - Over-Under 3×12分'),
        '3600': mkCp(3600, 176.1, 400, 'zwift_ou', '2026-12-23', 'Zwift - Over-Under 3×12分'),
      },
      streamPreview: overUnderPreview,
    },
    {
      ...mkAct({ id: 'tempo_5h', distKm: 122.4, elevM: 2376, movingSec: 19017, avgWatts: 115, npWatts: 162, cp: {} }),
      name: '户外爬坡日',
      date: '2026-11-15',
      cpWindows: {
        '1800': mkCp(1800, 197.6, 11605, 'tempo_5h', '2026-11-15', '户外爬坡日'),
      },
    },
    {
      ...mkAct({ id: 'shaoxing_20m', distKm: 102.4, elevM: 1958, movingSec: 18009, avgWatts: 86, npWatts: 141, cp: {} }),
      name: '绍兴市 骑行',
      date: '2026-11-01',
      cpWindows: {
        '1200': mkCp(1200, 213.5, 13252, 'shaoxing_20m', '2026-11-01', '绍兴市 骑行'),
      },
    },
    {
      ...mkAct({ id: 'outdoor_12m', distKm: 102, elevM: 1351, movingSec: 14288, avgWatts: 108, npWatts: 162, cp: {} }),
      name: '长Z2｜3小时40分',
      date: '2026-10-11',
      cpWindows: {
        '720': mkCp(720, 229.4, 9971, 'outdoor_12m', '2026-10-11', '长Z2｜3小时40分'),
      },
    },
    {
      ...mkAct({ id: 'outdoor_8m', distKm: 115, elevM: 2360, movingSec: 18735, avgWatts: 111, npWatts: 159, cp: {} }),
      name: '拉扯模拟',
      date: '2026-11-07',
      cpWindows: {
        '300': mkCp(300, 240.1, 2492, 'outdoor_8m', '2026-11-07', '拉扯模拟'),
        '480': mkCp(480, 234.5, 2420, 'outdoor_8m', '2026-11-07', '拉扯模拟'),
      },
    },
    {
      ...mkAct({ id: 'attack_3m', distKm: 208, elevM: 439, movingSec: 22719, avgWatts: 126, npWatts: 155, cp: {} }),
      name: '自行车',
      date: '2026-12-05',
      cpWindows: {
        '180': mkCp(180, 270.8, 14388, 'attack_3m', '2026-12-05', '自行车'),
      },
    },
  ];
  realWorldMix[0].name = 'Zwift - Tempus Fugit';
  realWorldMix[0].date = '2026-11-14';
  realWorldMix[0].sportType = 'VirtualRide';
  realWorldMix[0].cpWindows = {
    '3600': mkCp(3600, 179.0, 3585, 'zwift_z2', '2026-11-14', 'Zwift - Tempus Fugit'),
  };

  const est90 = estimateCurrentFtp({
    activities: realWorldMix,
    currentFtp: 210,
    weightKg: 50,
    lookbackDays: 90,
    nowMs: Date.UTC(2026, 11, 29, 4, 0, 0),
  });
  assert.equal(est90.candidates.some((c) => c.id === 'cp60'), false, 'Sub-maximal 179W Z2 60m MUST NOT be listed as FTP basis');
  assert.equal(est90.candidates.some((c) => c.id === 'cp45'), false, 'Intermittent 188W Over-Under 45m MUST NOT be listed as FTP basis');
  assert.equal(est90.candidates.some((c) => c.id === 'cp30'), false, 'Sub-maximal 198W tempo 30m MUST NOT be listed as FTP basis');
  assert.ok(est90.candidates.some((c) => c.id === 'cp_model'), 'Upper-convex-hull 2-param CP model must fit cleanly');
  assert.ok(est90.candidates.some((c) => c.id === 'cp20'), 'Maximal 20m climb must be retained');
  assert.equal(est90.candidates[0].id, est90.primaryAnchorId, 'Primary anchor must be displayed first');
  assert.equal(est90.candidates[0].estimatedFtp, est90.estimatedFtp, 'Headline eFTP must exactly match [主锚点] wattage');
  assert.ok(est90.estimatedFtp! >= 205 && est90.estimatedFtp! <= 210, `Expected ~207W, got ${est90.estimatedFtp}`);
  assert.ok(est90.excludedSubmaximalNote?.includes('60m'), 'Should explain why sub-maximal longer windows were filtered');
  const cp12Row = est90.candidates.find((c) => c.id === 'cp12');
  assert.ok(cp12Row?.windowRange?.includes('02:46:11'), 'Must attach exact elapsed segment clock range');
  assert.ok(cp12Row?.note?.includes('计划课表'), 'Must clarify when ICU copied a Z2 planned workout title onto an outdoor climb ride');
}

// 17. Strava Writeback Repeat-Preview Fix, Live Handwritten Note Extraction & User Custom Template Engine
{
  // (a) Repeat preview after first writeback (`previouslyWrittenHash` exists + plain note without markers)
  //     MUST always render full CyclingHub report block when `forceRewrite: true` (preview mode),
  //     while background webhook (`forceRewrite: false`) still respects user opt-out!
  const socialSettings = {
    enabled: true,
    template: 'social_minimal' as const,
    position: 'append' as const,
    includeSignature: true,
    includeShareLink: false,
  };
  const renderedSocial = renderRiduckBlock(sampleActivity, socialSettings);
  assert.ok(renderedSocial.blockText.includes(MARKER_START));

  const webhookOptOut = mergeStravaDescription({
    existingDescription: '今天室内有氧2小时',
    blockText: renderedSocial.blockText,
    payloadHash: renderedSocial.payloadHash,
    position: 'append',
    previouslyWrittenHash: 'prev_hash_123456',
    forceRewrite: false,
  });
  assert.equal(webhookOptOut.changed, false);
  assert.equal(webhookOptOut.skippedReason, 'user_removed_block');

  const repeatPreviewMerge = mergeStravaDescription({
    existingDescription: '今天室内有氧2小时',
    blockText: renderedSocial.blockText,
    payloadHash: renderedSocial.payloadHash,
    position: 'append',
    previouslyWrittenHash: 'prev_hash_123456',
    forceRewrite: true,
  });
  assert.equal(repeatPreviewMerge.changed, true);
  assert.ok(
    repeatPreviewMerge.mergedDescription.includes(MARKER_START) &&
      repeatPreviewMerge.mergedDescription.includes('今天室内有氧2小时'),
    'Preview after first sync must NEVER be empty!'
  );

  // (b) extractUserHandwrittenNote strips CyclingHub report block while keeping handwritten text before/after
  const onlyReport = extractUserHandwrittenNote(renderedSocial.blockText);
  assert.equal(onlyReport.hasCyclingHubBlock, true);
  assert.equal(onlyReport.userNote, '', 'Ride with only CyclingHub block must extract empty handwritten note');

  const mixedDesc = `早起龙井爬坡两趟，状态回暖！\n\n${renderedSocial.blockText}\n\n#杭州骑行`;
  const extractedMixed = extractUserHandwrittenNote(mixedDesc);
  assert.equal(extractedMixed.hasCyclingHubBlock, true);
  assert.equal(extractedMixed.userNote, '早起龙井爬坡两趟，状态回暖！\n\n#杭州骑行');
  assert.ok(!extractedMixed.userNote.includes(MARKER_START) && !extractedMixed.userNote.includes(MARKER_END));

  const untouchedDesc = extractUserHandwrittenNote('Zwift Z2 轻松踩 2 小时');
  assert.equal(untouchedDesc.hasCyclingHubBlock, false);
  assert.equal(untouchedDesc.userNote, 'Zwift Z2 轻松踩 2 小时');

  // (c) Custom template variable substitution & automatic pruning of unavailable optional clauses/lines
  const noHrNoBlockRide: ActivityRecord = {
    ...sampleActivity,
    avgHr: null,
    decouplingPct: null,
    workBlocks: [],
  };
  const customRendered = renderRiduckBlock(
    noHrNoBlockRide,
    {
      enabled: true,
      template: 'custom',
      customTemplate: `${DEFAULT_CUSTOM_WRITEBACK_TEMPLATE}\n🤖 点评: {ai_comment}`,
      position: 'append',
      includeSignature: false,
      includeShareLink: false,
    },
    { aiOneLiner: '有氧底子扎实，注意补水。' }
  );
  assert.ok(customRendered.blockText.includes(`🚴 ${noHrNoBlockRide.distanceKm} km`), 'Must render distance');
  assert.ok(customRendered.blockText.includes(`NP ${Math.round(noHrNoBlockRide.npWatts)}W`), 'Must render NP');
  assert.ok(customRendered.blockText.includes('碗米饭'), 'Must render rice equivalent');
  assert.ok(customRendered.blockText.includes('🤖 点评: 有氧底子扎实，注意补水。'), 'Must render AI comment token');
  assert.ok(!customRendered.blockText.includes('心率'), 'Missing avgHr clause `· 心率 {avg_hr}` must drop cleanly');
  assert.ok(!customRendered.blockText.includes('核心分段'), 'Empty workBlocks line must drop cleanly');
}

// 18. FIT V2 Binary Workout Encoder Round-Trip (%FTP vs Watts, Repeat Folding, Cadence, UTF-8) + .MRC/.ERG + Cheat Card
await (async () => {
  const FitParserCtor = (FitParserModule as any).default || FitParserModule;
  const parseFit = (bytes: Uint8Array) =>
    new Promise<any>((resolve, reject) => {
      const p = new FitParserCtor({ force: true, mode: 'list' });
      p.parse(Buffer.from(bytes), (err: any, data: any) => (err ? reject(err) : resolve(data)));
    });

  const pctBytes = buildFitWorkoutBytes(repeatFixtureWorkout, 240, {
    powerMode: 'pct_ftp',
    foldRepeats: true,
    splitRamps: true,
  });
  const pctParsed = await parseFit(pctBytes);
  assert.equal(pctParsed.messages?.file_id?.[0]?.type, 'workout', 'FIT file_id.type must be workout');
  assert.equal(pctParsed.messages?.workout?.[0]?.sport, 'cycling');
  assert.equal(pctParsed.messages?.workout?.[0]?.wkt_name, '爬坡阈值 3×15m', 'UTF-8 Chinese workout name must round-trip');
  const pctSteps: any[] = pctParsed.messages?.workout_step || [];
  const repeatStep = pctSteps.find((s) => s.duration_type === 'repeat_until_steps_cmplt');
  assert.ok(repeatStep, 'FIT V2 must encode native repeat_until_steps_cmplt step');
  assert.equal(repeatStep.target_value, 3, 'Repeat count must equal 3');
  assert.equal(repeatStep.duration_value, 3, 'Repeat loop must jump back to step index 3 (SweetSpot)');
  const powerWorkStep = pctSteps.find((s) => s.wkt_step_name === 'SweetSpot');
  assert.ok(powerWorkStep, 'Should preserve SweetSpot step name');
  assert.ok(
    powerWorkStep.custom_target_value_low >= 85 && powerWorkStep.custom_target_value_low <= 90,
    `%FTP mode MUST encode integer %FTP <1000 (expected ~87, got ${powerWorkStep.custom_target_value_low})`
  );
  assert.ok(
    powerWorkStep.custom_target_value_high >= 91 && powerWorkStep.custom_target_value_high <= 96,
    `%FTP high target must be ~93, got ${powerWorkStep.custom_target_value_high}`
  );
  assert.equal(powerWorkStep.secondary_target_type, 'cadence', 'Cadence secondary target must round-trip');
  assert.equal(powerWorkStep.secondary_custom_target_value_low, 80);
  assert.equal(powerWorkStep.secondary_custom_target_value_high, 90);

  // Absolute watts mode must encode watts + 1000
  const wattBytes = buildFitWorkoutBytes(repeatFixtureWorkout, 240, {
    powerMode: 'watts',
    foldRepeats: true,
    splitRamps: false,
  });
  const wattParsed = await parseFit(wattBytes);
  const wattWorkStep = (wattParsed.messages?.workout_step || []).find((s: any) => s.wkt_step_name === 'SweetSpot');
  assert.ok(wattWorkStep && wattWorkStep.custom_target_value_low >= 1200 && wattWorkStep.custom_target_value_low <= 1220);

  // ASCII fallback name check & inspection stats
  const asciiBytes = buildFitWorkoutBytes(repeatFixtureWorkout, 240, { asciiNameOnly: true });
  const asciiParsed = await parseFit(asciiBytes);
  assert.ok(/^[\x20-\x7e]+$/.test(asciiParsed.messages?.workout?.[0]?.wkt_name || ''), 'ASCII mode must strip non-ASCII');
  const insp = inspectFitWorkoutPlan(repeatFixtureWorkout, 240, { powerMode: 'pct_ftp', foldRepeats: true });
  assert.equal(insp.repeatGroupCount, 1);
  assert.equal(insp.hasCadence, true);
  assert.ok(insp.encodedStepCount < insp.rawStepCount + 5);

  // .ZWO / .MRC / .ERG / Cheat Card checks
  const zwo3Step = buildZwoXml(repeatFixtureWorkout);
  assert.ok(zwo3Step.startsWith('<workout_file>\n'), 'Native Zwift .zwo must start directly with <workout_file>');
  assert.ok(zwo3Step.includes('<Warmup Duration="900"') && zwo3Step.includes('<Cooldown Duration="900"'));
  assert.ok(
    !zwo3Step.includes('<IntervalsT'),
    '3-step stepped climb motif must expand cleanly into SteadyState blocks without losing the 3rd step'
  );

  const twoStepZwo = buildZwoXml({
    ...repeatFixtureWorkout,
    blocks: [
      { type: 'Warmup', duration: 600, powerLow: 0.5, powerHigh: 0.72 },
      { type: 'SteadyState', duration: 900, power: 0.98, cadence: 89, repeat: 3, groupId: 'g1' },
      { type: 'SteadyState', duration: 300, power: 0.55, cadence: 90, repeat: 3, groupId: 'g1' },
      { type: 'Ramp', duration: 240, powerLow: 0.65, powerHigh: 0.82 },
      { type: 'Cooldown', duration: 480, powerLow: 0.65, powerHigh: 0.45 },
    ],
  });
  assert.ok(
    twoStepZwo.includes('<IntervalsT Repeat="3" OnDuration="900" OffDuration="300" OnPower="0.9800" OffPower="0.5500" Cadence="89" CadenceResting="90" />'),
    `Expected native Zwift <IntervalsT Repeat="3" .../>, got:\n${twoStepZwo}`
  );
  assert.ok(
    twoStepZwo.includes('<Ramp Duration="240" PowerLow="0.6500" PowerHigh="0.8200" />'),
    'Mid-workout ramp must use <Ramp>, not duplicate <Warmup>/<Cooldown>'
  );
  const zwoBytes = encodeZwoBytes(repeatFixtureWorkout);
  assert.equal(new TextDecoder().decode(zwoBytes), zwo3Step, 'UTF-8 binary .zwo bytes must round-trip cleanly');
  const mrc = buildMrcText(repeatFixtureWorkout);
  assert.ok(mrc.includes('MINUTES PERCENT') && mrc.includes('[COURSE DATA]'));
  const erg = buildErgText(repeatFixtureWorkout, 240);
  assert.ok(erg.includes('MINUTES WATTS') && erg.includes('FTP = 240'));
  const cheat = buildCheatCardSummary(repeatFixtureWorkout, 240);
  assert.ok(cheat.oneLiner.includes('3×('), `Expected compressed repeat formula, got: ${cheat.oneLiner}`);
  assert.ok(cheat.oneLiner.includes('热身 15m 50→70%'), `Expected warmup ramp direction, got: ${cheat.oneLiner}`);
  assert.ok(cheat.oneLiner.includes('冷身 15m 70→50%'), `Expected cooldown ramp direction 70→50%, got: ${cheat.oneLiner}`);
  assert.ok(cheat.plainText.includes('FTP 240W'));
})();

// 19. ZIP Extractor + UTC+8 Early-Morning Date Calibration + SHA-256 & VirtualRide Dedup
await (async () => {
  // Build minimal valid compressed ZIP (method 8 deflate) containing 2 .fit files + macOS junk + txt
  const buildTestZip = (entries: Array<{ name: string; data: Uint8Array; deflate?: boolean }>): Uint8Array => {
    const localChunks: Buffer[] = [];
    const centralChunks: Buffer[] = [];
    let offset = 0;
    for (const ent of entries) {
      const nameBuf = Buffer.from(ent.name, 'utf-8');
      const rawBuf = Buffer.from(ent.data);
      const compBuf = ent.deflate ? zlib.deflateRawSync(rawBuf) : rawBuf;
      const method = ent.deflate ? 8 : 0;

      const lh = Buffer.alloc(30);
      lh.writeUInt32LE(0x04034b50, 0);
      lh.writeUInt16LE(20, 4);
      lh.writeUInt16LE(method, 8);
      lh.writeUInt32LE(compBuf.length, 18);
      lh.writeUInt32LE(rawBuf.length, 22);
      lh.writeUInt16LE(nameBuf.length, 26);
      localChunks.push(lh, nameBuf, compBuf);

      const ch = Buffer.alloc(46);
      ch.writeUInt32LE(0x02014b50, 0);
      ch.writeUInt16LE(20, 4);
      ch.writeUInt16LE(20, 6);
      ch.writeUInt16LE(method, 10);
      ch.writeUInt32LE(compBuf.length, 20);
      ch.writeUInt32LE(rawBuf.length, 24);
      ch.writeUInt16LE(nameBuf.length, 28);
      ch.writeUInt32LE(offset, 42);
      centralChunks.push(ch, nameBuf);

      offset += lh.length + nameBuf.length + compBuf.length;
    }
    const cdBuf = Buffer.concat(centralChunks);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(cdBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    return new Uint8Array(Buffer.concat([...localChunks, cdBuf, eocd]));
  };

  const payloadA = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  const payloadB = new Uint8Array([99, 98, 97, 96, 95, 94, 93, 92]);
  const zipBytes = buildTestZip([
    { name: 'rides/morning.fit', data: payloadA, deflate: true },
    { name: 'rides/evening.FIT', data: payloadB, deflate: false },
    { name: '__MACOSX/rides/._morning.fit', data: new Uint8Array([0, 0]), deflate: false },
    { name: 'readme.txt', data: Buffer.from('hello'), deflate: false },
  ]);
  const extracted = await extractFitFilesFromZip(zipBytes);
  assert.equal(extracted.files.length, 2, 'Should extract only the 2 real .fit entries');
  assert.equal(extracted.skippedNonFit, 1);
  assert.deepEqual(Array.from(extracted.files[0].bytes), Array.from(payloadA));
  assert.deepEqual(Array.from(extracted.files[1].bytes), Array.from(payloadB));

  // Early-morning Beijing ride (06:30+08 = 22:30 UTC previous day) MUST resolve to 2026-12-27
  assert.equal(formatLocalYmd(new Date('2026-12-26T22:30:00.000Z'), 480), '2026-12-27');
  assert.equal(formatLocalYmd(new Date('2026-12-27T15:59:00.000Z'), 480), '2026-12-27');

  // SHA-256 idempotent skip + two same-day VirtualRides with distinct startEpochSec MUST NOT collide
  const prevDir = process.env.DATA_DIR;
  const dedupDir = path.join(tmpDir, 'dedup-store');
  process.env.DATA_DIR = dedupDir;
  resetMultiUserDbCache();
  try {
    const u = createUserAccount({ account: 'dedup@example.com', accountKind: 'email', nickname: 'Dedup' });
    const vrMorning: ActivityRecord = {
      ...sampleActivity,
      id: 'fit_aaaa1111bbbb2222',
      name: '晨骑骑行台',
      date: '2026-12-27',
      sportType: 'VirtualRide',
      originProvider: 'fit_upload',
      distanceKm: 0,
      movingSec: 3600,
      avgWatts: 180,
      fitSha256: 'aaaa1111bbbb2222cccc3333dddd4444',
      startEpochSec: 1798324200,
    };
    const vrEvening: ActivityRecord = {
      ...vrMorning,
      id: 'fit_eeee5555ffff6666',
      name: '晚骑骑行台',
      avgWatts: 210,
      fitSha256: 'eeee5555ffff66667777888899990000',
      startEpochSec: 1798367400, // 12h later
    };
    const r1 = upsertRealActivities(u.id, [vrMorning]);
    assert.equal(r1.added, 1);
    const rDup = upsertRealActivities(u.id, [vrMorning]);
    assert.equal(rDup.added, 0);
    assert.equal(rDup.skippedDuplicates, 1, 'Same fitSha256 must skip idempotently');
    const r2 = upsertRealActivities(u.id, [vrEvening]);
    assert.equal(r2.added, 1, 'Second distinct same-day VirtualRide must NOT collide');
    assert.equal(r2.totalReal, 2);
  } finally {
    if (prevDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDir;
    resetMultiUserDbCache();
  }
})();

// 20. Native Training Calendar Engine & CRUD Persistence (Free independent scheduling + RacePlan integration + Weekly telemetry)
{
  const prevDir = process.env.DATA_DIR;
  const calDir = path.join(tmpDir, 'cal-store');
  process.env.DATA_DIR = calDir;
  resetMultiUserDbCache();
  try {
    const u = createUserAccount({ account: 'cal@example.com', accountKind: 'email', nickname: 'CalRider' });
    const added = addScheduledWorkout(u.id, {
      date: '2026-12-29',
      source: 'library',
      workoutId: repeatFixtureWorkout.id,
      workout: repeatFixtureWorkout,
      title: repeatFixtureWorkout.name,
    });
    assert.ok(added.id.startsWith('sched_'));
    const moved = updateScheduledWorkout(u.id, added.id, { date: '2026-12-30' });
    assert.equal(moved?.date, '2026-12-30');

    const safeState = getSafeClientState(u.id);
    assert.equal(safeState.scheduledWorkouts.length, 1);

    const freeProfile: AthleteProfile = { ...profile, membership: 'free' };

    // Unapplied draft plan must NOT project onto Training Calendar until explicitly applied
    const draftCalPayload = buildCalendarRangePayload({
      profile: freeProfile,
      activities: [{ ...sampleActivity, date: '2026-12-30', movingSec: 5200, tss: 120 }],
      activePlan: { ...plan, appliedToCalendar: false },
      scheduledWorkouts: safeState.scheduledWorkouts,
      nutritionGoal: 'maintain',
      from: '2026-12-28',
      to: '2027-01-10',
      today: '2026-12-30',
    });
    assert.equal(draftCalPayload.hasActivePlan, false, 'Draft plan must not mark hasActivePlan');
    assert.equal(draftCalPayload.hasDraftPlan, true, 'Draft plan must report hasDraftPlan');
    assert.equal(
      draftCalPayload.plannedEntries.some((e) => e.origin === 'race_plan'),
      false,
      'Unapplied draft plan days must NOT appear on calendar'
    );

    const calPayload = buildCalendarRangePayload({
      profile: freeProfile,
      activities: [{ ...sampleActivity, date: '2026-12-30', movingSec: 5200, tss: 120 }],
      activePlan: { ...plan, appliedToCalendar: true },
      scheduledWorkouts: safeState.scheduledWorkouts,
      nutritionGoal: 'maintain',
      from: '2026-12-28',
      to: '2027-01-10',
      today: '2026-12-30',
    });
    assert.equal(calPayload.hasActivePlan, true, 'Applied plan must activate on calendar');
    const matchedSched = calPayload.plannedEntries.find((e) => e.id === added.id);
    assert.ok(matchedSched, 'Independent scheduled workout must appear on calendar');
    assert.equal(matchedSched!.lockedForFree, false, 'Independent scheduled workouts MUST remain 100% free');
    assert.equal(matchedSched!.status, 'completed', 'Same-day matching actual ride should auto-mark completed');

    const week2RacePlan = calPayload.plannedEntries.find((e) => e.origin === 'race_plan' && (e.weekIndex || 1) >= 2);
    if (week2RacePlan) {
      assert.equal(week2RacePlan.lockedForFree, true, 'AI race plan week 2+ stays Pro-gated for free users');
    }

    // Calendar day-by-day nutrition rule:
    // - Past day (< today) with missed planned workout & 0 actual rides MUST count as rest (NOT ridden)
    // - Today & future days (>= today) with scheduled/planned workout & 0 actual rides MUST count as planned ride ("按照骑了算")
    const twoHourWorkout: Workout = {
      ...repeatFixtureWorkout,
      id: 'w_cal_2h_thr',
      name: '持续阈值 3×15分｜2小时',
      duration_seconds: 7200,
      normalized_power_pct: 0.81,
    };
    const calDayRulePayload = buildCalendarRangePayload({
      profile: { ...freeProfile, weightKg: 50, gender: 'F', ftp: 210 },
      activities: [],
      activePlan: null,
      scheduledWorkouts: [
        {
          id: 'sched_past_missed',
          date: '2026-12-29', // yesterday (< today), missed!
          source: 'icu_import',
          workoutId: twoHourWorkout.id,
          workout: twoHourWorkout,
          title: twoHourWorkout.name,
          status: 'planned',
          createdAt: '2026-12-28T00:00:00Z',
          updatedAt: '2026-12-28T00:00:00Z',
        },
        {
          id: 'sched_today_planned',
          date: '2026-12-30', // today (>= today), projected as ridden in calendar!
          source: 'icu_import',
          workoutId: twoHourWorkout.id,
          workout: twoHourWorkout,
          title: twoHourWorkout.name,
          status: 'planned',
          createdAt: '2026-12-28T00:00:00Z',
          updatedAt: '2026-12-28T00:00:00Z',
        },
        {
          id: 'sched_future_planned',
          date: '2026-12-31', // tomorrow (> today), projected as ridden in calendar!
          source: 'icu_import',
          workoutId: twoHourWorkout.id,
          workout: twoHourWorkout,
          title: twoHourWorkout.name,
          status: 'planned',
          createdAt: '2026-12-28T00:00:00Z',
          updatedAt: '2026-12-28T00:00:00Z',
        },
      ],
      nutritionGoal: 'maintain',
      from: '2026-12-28',
      to: '2027-01-03',
      today: '2026-12-30',
    });
    const nutYesterdayMissed = calDayRulePayload.nutritionByDate['2026-12-29'];
    const nutTodayPlanned = calDayRulePayload.nutritionByDate['2026-12-30'];
    const nutTomorrowPlanned = calDayRulePayload.nutritionByDate['2026-12-31'];
    assert.equal(
      nutYesterdayMissed?.workSource,
      '当日休息恢复日',
      `Past missed workout on 2026-12-29 must count as rest, got ${nutYesterdayMissed?.workSource}`
    );
    assert.equal(
      nutYesterdayMissed?.kcal,
      1500,
      `Past missed workout on 2026-12-29 must equal 50kg realistic BMR+NEAT rest-day baseline (1500 kcal), got ${nutYesterdayMissed?.kcal}`
    );
    // Verify dynamicDeficitProtectQuality toggle behavior (true protects quality days at 0 deficit; false honors custom fixed deficit)
    const dynProtected = calculateGoalAwareDailyBudget({
      date: '2026-12-30',
      weightKg: 75,
      gender: 'M',
      goal: 'fat_loss',
      customDeltaKcal: -400,
      dynamicDeficitProtectQuality: true,
      dayActivities: [{ ...sampleActivity, id: 'q_dyn', date: '2026-12-30', movingSec: 5400, workKj: 1200, countsAsQuality: true }],
    });
    assert.equal(dynProtected.deltaKcal, 0, 'Dynamic fat-loss protection must hold quality day at 0 deficit');
    const fixedCustom = calculateGoalAwareDailyBudget({
      date: '2026-12-30',
      weightKg: 75,
      gender: 'M',
      goal: 'fat_loss',
      customDeltaKcal: -400,
      dynamicDeficitProtectQuality: false,
      dayActivities: [{ ...sampleActivity, id: 'q_fix', date: '2026-12-30', movingSec: 5400, workKj: 1200, countsAsQuality: true }],
    });
    assert.equal(fixedCustom.deltaKcal, -400, 'Disabling dynamic protection must honor user custom deficit (-400)');
    assert.ok(
      nutTodayPlanned && nutTodayPlanned.kcal >= 2500 && nutTodayPlanned.workSource.includes('持续阈值'),
      `Today scheduled 2h threshold on 2026-12-30 must calculate as ridden in calendar (>=2500 kcal), got ${nutTodayPlanned?.kcal} (${nutTodayPlanned?.workSource})`
    );
    assert.ok(
      nutTomorrowPlanned && nutTomorrowPlanned.kcal >= 2500 && nutTomorrowPlanned.workSource.includes('持续阈值'),
      `Future scheduled 2h threshold on 2026-12-31 must calculate as ridden in calendar (>=2500 kcal), got ${nutTomorrowPlanned?.kcal} (${nutTomorrowPlanned?.workSource})`
    );

    assert.equal(calPayload.weekSummaries.length, 2);
    const w1 = calPayload.weekSummaries[0];
    assert.ok(w1.actualTss >= 120 && w1.plannedTss > 0);
    assert.equal(w1.strainSplit.lowPct + w1.strainSplit.thresholdPct + w1.strainSplit.highPct, 100);
    assert.ok(calPayload.nutritionByDate['2026-12-30'].kcal >= 1500);

    // ICU planned event parser + idempotent calendar upsert & prune
    const parsedDocEvent = parseIcuCalendarEventToWorkout(
      {
        id: 771001,
        category: 'WORKOUT',
        type: 'Ride',
        start_date_local: '2027-01-02T00:00:00',
        name: 'Sweet Spot 3x10',
        description: 'Coach assigned sweet spot',
        workout_doc: {
          ftp: 220,
          steps: [
            { duration: 600, warmup: true, ramp: true, power: { start: 50, end: 75, units: '%ftp' } },
            {
              reps: 3,
              steps: [
                { duration: 600, power: { value: 90, units: '%ftp' }, cadence: { value: 88, units: 'cadence' } },
                { duration: 180, power: { value: 55, units: '%ftp' } },
              ],
            },
            { duration: 360, cooldown: true, ramp: true, power: { start: 65, end: 45, units: '%ftp' } },
          ],
        },
      },
      220
    );
    assert.ok(parsedDocEvent, 'Structured ICU workout_doc event must parse');
    assert.equal(parsedDocEvent!.workout.duration_seconds, 600 + 3 * 780 + 360);
    assert.ok(parsedDocEvent!.workout.normalized_power_pct > 0.78 && parsedDocEvent!.workout.normalized_power_pct < 0.92);

    const parsedDslEvent = parseIcuCalendarEventToWorkout(
      {
        id: 771002,
        category: 'WORKOUT',
        type: 'VirtualRide',
        start_date_local: '2027-01-04T08:00:00',
        name: 'VO2 4x3m',
        description: 'VO2 session\n\nWarmup\n- 10m 55% ftp\n\n4x\n- 3m 112% ftp 95rpm\n- 3m 50% ftp\n\nCooldown\n- 8m 50% ftp',
      },
      220
    );
    assert.ok(parsedDslEvent, 'DSL-only ICU event must parse');
    assert.equal(parsedDslEvent!.workout.duration_seconds, 600 + 4 * 360 + 480);
    assert.equal(parsedDslEvent!.workout.category, 'vo2max');

    assert.equal(
      parseIcuCalendarEventToWorkout(
        { id: 771003, category: 'WORKOUT', type: 'Run', start_date_local: '2027-01-05T00:00:00', moving_time: 3600 },
        220
      ),
      null,
      'Non-cycling Run workouts must be skipped'
    );

    const sync1 = upsertImportedIcuScheduledWorkouts(
      u.id,
      [parsedDocEvent!, parsedDslEvent!],
      { from: '2027-01-01', to: '2027-01-10' }
    );
    assert.equal(sync1.added, 2);
    assert.equal(sync1.updated, 0);

    const sync2 = upsertImportedIcuScheduledWorkouts(
      u.id,
      [parsedDocEvent!],
      { from: '2027-01-01', to: '2027-01-10' }
    );
    assert.equal(sync2.added, 0);
    assert.equal(sync2.updated, 1);
    assert.equal(sync2.removed, 1, 'Deleted ICU event inside queried window must be pruned');

    assert.equal(deleteScheduledWorkout(u.id, added.id), true);
    assert.equal(getSafeClientState(u.id).scheduledWorkouts.length, 1);
  } finally {
    if (prevDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDir;
    resetMultiUserDbCache();
  }
}

// 21. Cross-Provider Split Account Lossless Merge (Strava Pro account + ICU free account -> unified Pro + dual connections + session re-pointing)
{
  const prevDir = process.env.DATA_DIR;
  const mergeDir = path.join(tmpDir, 'merge-store');
  process.env.DATA_DIR = mergeDir;
  resetMultiUserDbCache();
  try {
    // User originally logged in via Strava (no email returned by Strava) and redeemed Pro
    const { user: stravaAcc } = findOrCreateOAuthUser({
      provider: 'strava',
      athleteId: '88812345',
      nickname: '骑友甲',
    });
    saveConnectionTokens(stravaAcc.id, 'strava', {
      accessToken: 'strava_acc_tok',
      refreshToken: 'strava_ref_tok',
      expiresAt: Math.floor(Date.now() / 1000) + 7200,
      athleteId: '88812345',
      athleteName: '骑友甲',
    });
    const stA = getUserState(stravaAcc.id);
    stA.profile.membership = 'pro';
    stA.profile.proExpiresAt = '2027-12-28T00:00:00.000Z';
    stA.usedRedeemCodes = ['CHY-ABCD-EFGH'];
    stA.activities = [{ ...sampleActivity, id: 'strava_9001', date: '2026-12-20' }];
    saveUserState(stravaAcc.id, stA);

    // Later on another device, user logged in via Intervals.icu (creating a second account without Pro or Strava)
    const { user: icuAcc } = findOrCreateOAuthUser({
      provider: 'icu',
      athleteId: 'i999111',
      email: 'riderA@example.com',
      nickname: 'RiderA',
    });
    assert.notEqual(icuAcc.id, stravaAcc.id);
    saveConnectionTokens(icuAcc.id, 'icu', {
      accessToken: 'icu_acc_tok',
      athleteId: 'i999111',
      athleteName: 'RiderA',
    });
    const icuSessionTok = createSessionForUser(icuAcc.id);
    upsertRealActivities(icuAcc.id, [{ ...sampleActivity, id: 'icu_7001', date: '2026-12-25' }]);

    // When user binds Strava while logged into icuAcc, resolveAndMergeProviderAccount MUST merge both accounts!
    const mergedId = resolveAndMergeProviderAccount({
      existingUserId: icuAcc.id,
      provider: 'strava',
      athleteId: '88812345',
    });
    assert.equal(mergedId, stravaAcc.id, 'Pro account must survive as canonical userId');
    const unified = getSafeClientState(mergedId);
    assert.equal(unified.profile.membership, 'pro', 'Pro membership must be recovered after merge');
    assert.equal(unified.profile.proExpiresAt, '2027-12-28T00:00:00.000Z');
    assert.equal(unified.connections.icu.connected, true, 'ICU connection must be preserved');
    assert.equal(unified.connections.strava.connected, true, 'Strava connection must be preserved');
    assert.equal(unified.activities.length, 2, 'Rides from both accounts must be merged without loss');
    assert.equal(
      resolveSessionUser(icuSessionTok)?.id,
      mergedId,
      'Existing browser session cookie on absorbed account must seamlessly resolve to merged Pro account'
    );
  } finally {
    if (prevDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDir;
    resetMultiUserDbCache();
  }
}

// 22. Real-Time GPX Route Terrain & Climb Physics + 90-Day Ability/Limiter Assessment + Dual-Mode AI Coach Plan
{
  // Build synthetic 45km mountain race GPX: 15km flat (100m) -> 10km 6.5% climb (+650m to 750m) -> 20km descent/flat
  const gpxPts: string[] = [];
  const baseLat = 30.25;
  let lon = 119.8;
  // ~1 deg lon at 30.25N = 96,170m => 0.00208 deg per 200m
  const totalSteps = 225; // 225 * 200m = 45.0 km
  for (let s = 0; s <= totalSteps; s++) {
    const km = s * 0.2;
    let ele = 100;
    if (km > 15 && km <= 25) {
      ele = 100 + (km - 15) * 65; // +65m/km = 6.5% steady climb
    } else if (km > 25 && km <= 35) {
      ele = 750 - (km - 25) * 63; // descent to 120m
    } else if (km > 35) {
      ele = 120;
    }
    // Add realistic ±0.7m GPS barometric ripple to verify 2m hysteresis + spatial smoothing rejects jitter
    const jitter = (s % 2 === 0 ? 0.65 : -0.65);
    gpxPts.push(`<trkpt lat="${baseLat.toFixed(6)}" lon="${lon.toFixed(6)}"><ele>${(ele + jitter).toFixed(1)}</ele></trkpt>`);
    lon += 200 / 96170;
  }
  const gpxXml = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1"><trk><name><![CDATA[莫干山挑战赛 GPX]]></name><trkseg>${gpxPts.join('')}</trkseg></trk></gpx>`;

  const gpxParsed = analyzeGpxRoute(gpxXml, { ftp: 220, weightKg: 62, fileName: 'moganshan.gpx' });
  assert.equal(gpxParsed.routeName, '莫干山挑战赛 GPX');
  assert.ok(gpxParsed.distanceKm >= 43.5 && gpxParsed.distanceKm <= 46.5, `Expected ~45km, got ${gpxParsed.distanceKm}`);
  assert.ok(
    gpxParsed.elevationGainM >= 610 && gpxParsed.elevationGainM <= 685,
    `Expected smoothed gain ~650m without jitter inflation, got ${gpxParsed.elevationGainM}`
  );
  assert.equal(gpxParsed.recommendedRaceType, 'climb');
  assert.ok(gpxParsed.climbs.length >= 1, 'Must detect the 10km 6.5% mountain climb');
  const mainClimb = gpxParsed.climbs[0];
  assert.ok(mainClimb.lengthKm >= 8.8 && mainClimb.lengthKm <= 11.2);
  assert.ok(mainClimb.avgGradePct >= 5.8 && mainClimb.avgGradePct <= 7.0);
  assert.ok(mainClimb.estMinutes >= 26 && mainClimb.estMinutes <= 50, `Realistic physics climb time: ${mainClimb.estMinutes}m`);
  assert.ok(gpxParsed.profilePoints.length >= 20 && gpxParsed.profilePoints.length <= 135);

  // 90-day assessment must include rides 70 days ago + 6D ability & limiter profile
  const fixedNowMs = Date.UTC(2026, 11, 29, 4, 0, 0);
  const audit90 = buildLast30DaysAudit(
    [
      { ...sampleActivity, id: 'a_recent', date: '2026-12-24', movingSec: 5400, tss: 105 },
      { ...sampleActivity, id: 'a_70d_ago', date: '2026-10-18', movingSec: 7200, tss: 145 },
    ],
    220,
    62,
    fixedNowMs,
    { profile }
  );
  assert.equal(audit90.totalRides, 1, '30-day acute count stays 1');
  assert.equal(audit90.window90d?.totalRides, 2, '90-day window must include the ride from 70 days ago');
  assert.equal(audit90.window90d?.monthlyBuckets.length, 3);
  assert.ok(audit90.abilityProfile?.limiter.key, '90-day assessment must identify primary 6D limiter');
  assert.ok(audit90.abilityProfile?.secondaryLimiter.key, '90-day assessment must identify secondary 6D limiter');

  // Personal Limiter Improvement mode plan (6 weeks, VO2max target)
  const impPlan = generateRacePlan({
    input: {
      goalMode: 'improvement',
      targetLimiter: 'vo2max',
      durationWeeks: 6,
      raceName: 'VO2max 6 周定向突破',
      raceDate: '2027-02-08',
      raceType: 'climb',
      distanceKm: 40,
      elevationM: 600,
      weeklyHours: 8,
      availableDays: [2, 4, 6, 7],
      strengthDays: [3],
      weekendHardRide: false,
      weightKg: 62,
      ftp: 220,
      startDate: '2026-12-29',
    },
    catalog: [repeatFixtureWorkout],
    gender: 'F',
    audit: audit90,
  });
  assert.equal(impPlan.totalWeeks, 6);
  assert.ok(impPlan.phases.some((p) => p.label === '短板攻坚期'));
  assert.ok(impPlan.days.some((d) => d.stimulusTag === 'milestone_retest' && Boolean(d.workout)));

  // GPX Terrain-tailored Race Prep plan
  const gpxPlan = generateRacePlan({
    input: {
      goalMode: 'race',
      raceName: gpxParsed.routeName,
      raceDate: '2027-02-15',
      raceType: gpxParsed.recommendedRaceType,
      distanceKm: Math.round(gpxParsed.distanceKm),
      elevationM: gpxParsed.elevationGainM,
      weeklyHours: 9,
      availableDays: [2, 4, 6, 7],
      strengthDays: [3],
      weekendHardRide: false,
      weightKg: 62,
      ftp: 220,
      startDate: '2026-12-29',
      gpxProfile: gpxParsed,
    },
    catalog: [repeatFixtureWorkout],
    gender: 'F',
    audit: audit90,
  });
  assert.ok(
    gpxPlan.days.some((d) => d.stimulusTag === 'gpx_key_climb'),
    'GPX race plan must schedule dedicated gpx_key_climb sessions matching the route decisive climb'
  );

  // 23. Dashboard Workout Slot Resolver: Calendar-Scheduled First (Free & Pro), Pro-Gated Personalized Prescription
  const recoveryCatalogWorkout: Workout = {
    ...repeatFixtureWorkout,
    id: 'cat_recovery_45',
    name: '主动恢复排酸 45m',
    category: 'recovery',
    tags: ['recovery', 'endurance'],
    duration_seconds: 2700,
    normalized_power_pct: 0.56,
  };
  const vo2CatalogWorkout: Workout = {
    ...repeatFixtureWorkout,
    id: 'cat_vo2_60',
    name: 'VO2max 5x4m 突破',
    category: 'vo2max',
    tags: ['vo2max'],
    duration_seconds: 3600,
    normalized_power_pct: 0.88,
  };
  const miniCatalog = [repeatFixtureWorkout, recoveryCatalogWorkout, vo2CatalogWorkout];

  // Free user WITH an already-scheduled calendar workout MUST see that scheduled workout
  const freeWithScheduled = resolveDashboardWorkoutSlot({
    todayYmd: '2026-12-29',
    isPro: false,
    profile: { ...profile, membership: 'free' },
    activities: [],
    scheduledWorkouts: [
      {
        id: 'sched_1',
        date: '2026-12-29',
        source: 'icu_import',
        workout: repeatFixtureWorkout,
        title: 'ICU 今日阈值课',
        status: 'planned',
        createdAt: '2026-12-29T00:00:00Z',
        updatedAt: '2026-12-29T00:00:00Z',
      },
    ],
    catalogWorkouts: miniCatalog,
  });
  assert.equal(freeWithScheduled.kind, 'scheduled');
  assert.equal(freeWithScheduled.title, 'ICU 今日阈值课');

  // Free user WITHOUT any scheduled calendar workout MUST hit pro_locked
  const freeWithoutScheduled = resolveDashboardWorkoutSlot({
    todayYmd: '2026-12-29',
    isPro: false,
    profile: { ...profile, membership: 'free' },
    activities: [sampleActivity],
    scheduledWorkouts: [],
    catalogWorkouts: miniCatalog,
  });
  assert.equal(freeWithoutScheduled.kind, 'pro_locked');

  // Pro user who already rode 2h (84 TSS) today after 197 + 157 TSS weekend gets Tomorrow's Active Recovery
  const proAfterHeavyBlock = resolveDashboardWorkoutSlot({
    todayYmd: '2026-12-29',
    isPro: true,
    profile: { ...profile, membership: 'pro' },
    activities: [
      { ...sampleActivity, id: 'r_today', date: '2026-12-29', movingSec: 7200, tss: 84, countsAsQuality: false },
      { ...sampleActivity, id: 'r_d2', date: '2026-12-27', movingSec: 14460, tss: 197, countsAsQuality: true },
      { ...sampleActivity, id: 'r_d3', date: '2026-12-26', movingSec: 10800, tss: 157, countsAsQuality: true },
    ],
    scheduledWorkouts: [],
    catalogWorkouts: miniCatalog,
    limiterKey: 'vo2max',
  });
  assert.equal(proAfterHeavyBlock.kind, 'personalized');
  assert.equal(proAfterHeavyBlock.isTomorrow, true, 'Already rode 2h today -> should plan tomorrow');
  assert.equal(proAfterHeavyBlock.focusBadge, '主动恢复排酸');
  assert.equal(proAfterHeavyBlock.candidates[0].id, 'cat_recovery_45');

  // Pro user on a fresh day gets Today's Limiter-Targeted Quality Workout
  const proFreshDay = resolveDashboardWorkoutSlot({
    todayYmd: '2026-12-29',
    isPro: true,
    profile: { ...profile, membership: 'pro' },
    activities: [
      { ...sampleActivity, id: 'r_old', date: '2026-12-25', movingSec: 3600, tss: 45, countsAsQuality: false },
    ],
    scheduledWorkouts: [],
    catalogWorkouts: miniCatalog,
    limiterKey: 'vo2max',
    limiterLabel: '最大摄氧 (5m VO2max)',
  });
  assert.equal(proFreshDay.kind, 'personalized');
  assert.equal(proFreshDay.isTomorrow, false);
  assert.equal(proFreshDay.focusBadge, '短板补强 · VO2max');
  assert.equal(proFreshDay.candidates[0].id, 'cat_vo2_60');
}

// 24. Post-Ride vs Pre-Ride Nutrition Context (never tell a finished rider pre-ride / on-bike boilerplate!)
{
  const postRideBudget = calculateGoalAwareDailyBudget({
    date: '2026-12-29',
    weightKg: 50,
    gender: 'F',
    goal: 'maintain',
    dayActivities: [
      {
        ...sampleActivity,
        id: 'done_2h',
        date: '2026-12-29',
        movingSec: 7200,
        workKj: 978,
        countsAsQuality: false,
      },
    ],
  });
  assert.ok(
    postRideBudget.rideFuelTip.includes('已完成'),
    `Completed ride must show post-ride recovery tip, got: ${postRideBudget.rideFuelTip}`
  );
  assert.ok(
    !postRideBudget.rideFuelTip.includes('课前 2–3h'),
    `Completed ride must NEVER tell rider pre-ride 2-3h advice, got: ${postRideBudget.rideFuelTip}`
  );

  const preRideBudget = calculateGoalAwareDailyBudget({
    date: '2026-12-29',
    weightKg: 50,
    gender: 'F',
    goal: 'maintain',
    dayActivities: [],
    extraRideKj: 960,
    extraRideMin: 120,
    extraWorkLabel: '已排课表「有氧耐力 2h」',
  });
  assert.ok(preRideBudget.workSource.includes('已排课表「有氧耐力 2h」'));
  assert.ok(preRideBudget.rideFuelTip.includes('骑行中建议'));
}

// 25. GPX Specialty Recommended Courses (incl. 1:1 GPX Terrain Simulation) + Surgical Plan Revisions & Single-Day Quick Tweaks
{
  const gpxFixture: NonNullable<RacePlanInput['gpxProfile']> = {
    routeName: '妙峰山经典爬坡赛',
    pointCount: 240,
    hasElevation: true,
    distanceKm: 21.5,
    elevationGainM: 880,
    elevationLossM: 40,
    minEleM: 120,
    maxEleM: 1000,
    avgClimbGradePct: 5.4,
    maxGradePct: 10.6,
    recommendedRaceType: 'climb',
    terrainArchetype: '长爬坡专项赛道',
    estimatedFinishMin: 68,
    estimatedWorkKj: 780,
    estimatedTss: 92,
    lowCadenceTorqueNeeded: true,
    demandSummary: '20.5km 持续爬坡 + 最大 10.6% 陡段',
    climbs: [
      {
        index: 1,
        startKm: 0.8,
        endKm: 21.3,
        lengthKm: 20.5,
        gainM: 865,
        avgGradePct: 4.2,
        maxGradePct: 10.6,
        endEleM: 1000,
        category: 'HC',
        estMinutes: 64,
        targetPctFtp: 0.92,
        demandLabel: '长坡可持续阈值 + 低踏频扭矩',
      },
    ],
    profilePoints: [
      [0, 120, 0],
      [10, 540, 4.2],
      [21.5, 1000, 5.8],
    ],
  };

  const simW = buildGpxRouteSimulationWorkout(gpxFixture);
  assert.ok(simW.name.includes('GPX 赛道模拟'));
  assert.ok(simW.blocks.length >= 4, 'GPX 1:1 simulation must emit structured %FTP climb blocks');
  assert.ok(simW.duration_seconds >= 2400 && simW.duration_seconds <= 5400);

  const gpxCatalog: Workout[] = [
    repeatFixtureWorkout,
    {
      ...repeatFixtureWorkout,
      id: 'gpx_cat_ss_60',
      name: '甜区长爬坡 3×15m',
      category: 'sweetspot',
      tags: ['sweetspot', 'threshold'],
      duration_seconds: 3600,
      normalized_power_pct: 0.84,
    },
    {
      ...repeatFixtureWorkout,
      id: 'gpx_cat_vo2_55',
      name: '陡坡 VO2 5×4m',
      category: 'vo2max',
      tags: ['vo2max'],
      duration_seconds: 3300,
      normalized_power_pct: 0.88,
    },
    {
      ...repeatFixtureWorkout,
      id: 'gpx_cat_rec_45',
      name: '轻松恢复排酸 45m',
      category: 'recovery',
      tags: ['recovery', 'endurance'],
      duration_seconds: 2700,
      normalized_power_pct: 0.56,
    },
  ];

  const recs = recommendGpxSpecialtyWorkouts({
    gpx: gpxFixture,
    catalog: gpxCatalog,
    audit: audit30d,
  });
  assert.ok(recs.length >= 3, `Expected >=3 GPX specialty recommendations, got ${recs.length}`);
  assert.equal(recs[0].isGpxSimulation, true, 'First recommendation must be 1:1 GPX simulation');
  assert.ok(recs.some((r) => r.workout.id === 'gpx_cat_vo2_55'), 'Steep 10.6% route must recommend VO2 climb course');

  // Generate plan with GPX, then apply surgical AI revisions & single-day quick actions
  const gpxPlan = generateRacePlan({
    input: {
      goalMode: 'race',
      raceName: '妙峰山经典爬坡赛',
      raceDate: '2027-02-14',
      raceType: 'climb',
      distanceKm: 22,
      elevationM: 880,
      weeklyHours: 8,
      availableDays: [2, 4, 6, 7],
      strengthDays: [3],
      weekendHardRide: false,
      weightKg: 52,
      ftp: 205,
      startDate: '2026-12-28',
      gpxProfile: gpxFixture,
    },
    catalog: gpxCatalog,
    recentActivities: [sampleActivity],
    gender: 'F',
    audit: audit30d,
  });
  assert.ok(
    gpxPlan.days.some((d) => d.stimulusTag === 'gpx_route_sim'),
    'GPX race plan Simulation week must embed the 1:1 GPX route simulation workout'
  );

  const w1Quality = gpxPlan.days.find((d) => d.weekIndex === 1 && d.dayType === 'quality')!;
  const w1Rest = gpxPlan.days.find((d) => d.weekIndex === 1 && d.dayType === 'rest')!;
  assert.ok(w1Quality && w1Rest);

  const revRes = applyPlanRevisionOps({
    plan: gpxPlan,
    ops: [
      { op: 'replace_workout', date: w1Quality.date, targetCategory: 'gpx_sim', focusNote: '提前演练妙峰山坡段' },
      { op: 'swap_day', dateA: w1Quality.date, dateB: w1Rest.date },
    ],
    catalog: gpxCatalog,
    gender: 'F',
  });
  assert.equal(revRes.appliedChanges.length, 2);
  const movedDay = revRes.plan.days.find((d) => d.date === w1Rest.date)!;
  const vacatedDay = revRes.plan.days.find((d) => d.date === w1Quality.date)!;
  assert.equal(movedDay.stimulusTag, 'revised_gpx_sim');
  assert.equal(vacatedDay.dayType, 'rest');
  assert.equal(vacatedDay.nutrition.trainingKj, 0, 'Swapped rest day must recalculate trainingKj to 0');

  const quickDown = applySingleDayQuickAction({
    plan: revRes.plan,
    date: movedDay.date,
    action: 'downgrade_recovery',
    catalog: gpxCatalog,
    gender: 'F',
  });
  const afterDown = quickDown.plan.days.find((d) => d.date === movedDay.date)!;
  assert.equal(afterDown.dayType, 'easy');
  assert.ok((afterDown.workout?.normalized_power_pct || 1) <= 0.65);

  const quickAdd = applySingleDayQuickAction({
    plan: quickDown.plan,
    date: vacatedDay.date,
    action: 'add_easy',
    catalog: gpxCatalog,
    gender: 'F',
  });
  assert.ok(quickAdd.plan.days.find((d) => d.date === vacatedDay.date)!.workout, 'add_easy must attach a workout');

  // Verify ITT route detection ("Liv环南京itt🏆") classifies as solo ITT (lake_endurance), NOT group criterium
  const flatIttTrkpts = Array.from({ length: 180 }, (_, idx) => {
    const lat = 32.06 + idx * 0.0012; // ~24km
    const ele = 25 + Math.sin(idx / 12) * 8;
    return `<trkpt lat="${lat.toFixed(5)}" lon="118.79000"><ele>${ele.toFixed(1)}</ele></trkpt>`;
  }).join('');
  const ittXml = `<?xml version="1.0"?><gpx><trk><name>Liv环南京itt🏆</name><trkseg>${flatIttTrkpts}</trkseg></trk></gpx>`;
  const ittParsed = analyzeGpxRoute(ittXml, { ftp: 210, weightKg: 50, fileName: 'Liv环南京itt.gpx' });
  assert.equal(ittParsed.recommendedRaceType, 'lake_endurance', `ITT must not be misclassified as criterium, got ${ittParsed.recommendedRaceType}`);
  assert.ok(ittParsed.terrainArchetype.includes('个人计时赛'), `Expected ITT archetype, got ${ittParsed.terrainArchetype}`);
  assert.ok(ittParsed.demandSummary.includes('个人计时赛'));

  // 26. User-First AI Custom %FTP Workout Composer + Exact-Duration Recurring Weekday Rule (e.g. Wednesday 3h)
  const aiCustom = sanitizeAiCustomWorkout({
    name: '高山低踏频爬坡｜4×8m @ 90% (68rpm)',
    category: 'threshold',
    blocks: [
      { type: 'Warmup', durationMin: 10, powerLowPct: 50, powerHighPct: 70 },
      { type: 'IntervalsT', repeat: 4, onMin: 8, offMin: 4, onPowerPct: 90, offPowerPct: 56, cadence: 68 },
      { type: 'Cooldown', durationMin: 8, powerLowPct: 60, powerHighPct: 45 },
    ],
  });
  assert.ok(aiCustom, 'sanitizeAiCustomWorkout must compile valid AI block specs');
  assert.equal(aiCustom!.duration_seconds, (10 + 4 * 12 + 8) * 60, 'Custom workout duration must match exact sum of blocks (66m)');
  assert.equal(aiCustom!.source, 'CyclingHub AI');
  assert.equal(aiCustom!.blocks[1].cadence, 68);

  const wedRuleRes = applyPlanRevisionOps({
    plan: gpxPlan,
    ops: [
      {
        op: 'set_weekday_rule',
        weekday: 3,
        durationMin: 180,
        focus: 'climbing',
        label: '周三 3h 合欢山长坡耐力',
      },
      {
        op: 'set_custom_workout',
        date: w1Quality.date,
        workout: {
          name: '定制低踏频爬坡｜4×8m @ 90%',
          category: 'threshold',
          blocks: [
            { type: 'Warmup', durationMin: 10, powerLowPct: 50, powerHighPct: 70 },
            { type: 'IntervalsT', repeat: 4, onMin: 8, offMin: 4, onPowerPct: 90, offPowerPct: 56, cadence: 68 },
            { type: 'Cooldown', durationMin: 8, powerLowPct: 60, powerHighPct: 45 },
          ],
        },
        focusNote: '按用户要求定制低踏频爬坡课',
      },
    ],
    catalog: gpxCatalog,
    gender: 'F',
  });
  const nonTaperWeds = wedRuleRes.plan.days.filter((d) => d.weekday === 3 && d.phase !== 'Taper');
  assert.ok(nonTaperWeds.length >= 4, 'Expected multiple non-taper Wednesdays');
  for (const wed of nonTaperWeds) {
    assert.equal(
      wed.workout?.duration_seconds,
      10800,
      `Every non-taper Wednesday must be EXACTLY 3h (10800s), got ${wed.workout?.duration_seconds}s on ${wed.date}`
    );
    assert.equal(wed.dayType, 'long', '3h Wednesday must be classified as long ride');
    assert.equal(wed.nutrition.longRideRuleApplied, true, '3h Wednesday must trigger >=3h long-ride nutrition formula');
  }
  // Verify weekdayOverrides also survives full plan regeneration!
  const regenWithOverride = generateRacePlan({
    input: wedRuleRes.plan.input,
    catalog: gpxCatalog,
    recentActivities: [sampleActivity],
    gender: 'F',
    audit: audit30d,
  });
  const w1WedAfterRegen = regenWithOverride.days.find((d) => d.weekIndex === 1 && d.weekday === 3)!;
  assert.equal(
    w1WedAfterRegen.workout?.duration_seconds,
    10800,
    `Regenerated plan must preserve Wednesday 3h override, got ${w1WedAfterRegen.workout?.duration_seconds}s`
  );

  // 27. Canonical Repeat-Group Emission + Auto-Healing & Backfill of Dirty Legacy Workout Blocks
  // 27a. sanitizeAiCustomWorkout must NEVER emit raw IntervalsT blocks (breaks WorkoutBarChart)
  assert.equal(
    aiCustom!.blocks.some((b) => b.type === 'IntervalsT'),
    false,
    'sanitizeAiCustomWorkout must compile IntervalsT into canonical groupId SteadyState pairs'
  );
  const aiCustomExpanded = expandBlocks(aiCustom!.blocks);
  assert.equal(
    aiCustomExpanded.reduce((s, b) => s + b.duration, 0),
    aiCustom!.duration_seconds,
    'Expanded canonical blocks must sum exactly to duration_seconds'
  );
  assert.ok(
    aiCustomExpanded.every((b) => Number.isFinite(b.duration) && b.duration > 0),
    'Every expanded block must have finite positive duration'
  );

  // 27b. healWorkoutObject repairs exact production dirty IntervalsT 3h Wednesday workout
  const dirtyProdWorkout: any = {
    id: 'ai_rule_w2_dirty',
    name: '周三长坡耐力｜3h Z2+甜区爬坡',
    description: '已按你的意见将每周周三固定为 3h 长坡有氧耐力',
    category: 'sweetspot',
    source: 'CyclingHub AI',
    sportType: 'bike',
    tags: ['sweetspot', 'endurance'],
    author: 'CyclingHub AI',
    duration_seconds: 10800,
    normalized_power_pct: 0.73,
    blocks: [
      { type: 'Warmup', duration: 900, powerLow: 0.48, powerHigh: 0.68 },
      { type: 'SteadyState', duration: 3300, power: 0.68, cadence: 88 },
      { type: 'IntervalsT', repeat: 3, onDuration: 1200, offDuration: 600, onPower: 0.84, offPower: 0.62, cadence: 72 },
      { type: 'SteadyState', duration: 600, power: 0.66 },
      { type: 'Cooldown', duration: 600, powerLow: 0.6, powerHigh: 0.45 },
    ],
    raw_zwo_file: '',
  };
  // Client-side expandBlocks resilience on raw dirty blocks directly
  const clientExpandedDirty = expandBlocks(dirtyProdWorkout.blocks);
  assert.equal(
    clientExpandedDirty.reduce((s, b) => s + b.duration, 0),
    10800,
    'Client-side expandBlocks must self-heal legacy IntervalsT to exact 10800s without NaN'
  );
  assert.equal(clientExpandedDirty.filter((b) => b.type === 'IntervalsT').length, 0);

  // Server-side healWorkoutObject (store boot migration & API hydration)
  const healedDirty = healWorkoutObject(dirtyProdWorkout);
  assert.equal(healedDirty.healed, true, 'healWorkoutObject must detect & repair dirty IntervalsT workout');
  assert.equal(healedDirty.workout.blocks.some((b) => b.type === 'IntervalsT'), false);
  assert.equal(healedDirty.workout.duration_seconds, 10800);
  assert.equal(
    expandBlocks(healedDirty.workout.blocks).reduce((s, b) => s + b.duration, 0),
    10800
  );
  // Idempotent: healing an already-clean workout returns healed === false
  assert.equal(healWorkoutObject(healedDirty.workout).healed, false, 'healWorkoutObject must be idempotent on clean workouts');

  // 27c. healWorkoutObject backfills completely empty OR truncated (<55%) blocks
  const emptyBlocksWorkout: any = {
    ...dirtyProdWorkout,
    id: 'ai_empty_3h',
    blocks: [],
  };
  const backfilledEmpty = healWorkoutObject(emptyBlocksWorkout);
  assert.equal(backfilledEmpty.healed, true, 'Empty non-lazy workout must be backfilled');
  assert.equal(backfilledEmpty.workout.duration_seconds, 10800);
  assert.ok(backfilledEmpty.workout.blocks.length >= 4, 'Backfilled 3h climbing workout must have rich structured blocks');
  assert.equal(
    expandBlocks(backfilledEmpty.workout.blocks).reduce((s, b) => s + b.duration, 0),
    10800
  );

  const truncatedBlocksWorkout: any = {
    ...dirtyProdWorkout,
    id: 'ai_truncated_3h',
    blocks: [
      { type: 'Warmup', duration: 900, powerLow: 0.48, powerHigh: 0.68 },
      { type: 'Cooldown', duration: 600, powerLow: 0.6, powerHigh: 0.45 },
    ],
  };
  const backfilledTrunc = healWorkoutObject(truncatedBlocksWorkout);
  assert.equal(backfilledTrunc.healed, true, 'Truncated (<55%) workout blocks must be backfilled');
  assert.equal(backfilledTrunc.workout.duration_seconds, 10800);

  // 28. True 1:1 Full-Course GPX Simulation for 100km Multi-Mountain (8 climbs) & 100km Flat Routes
  const wuling100kmGpx: NonNullable<RacePlanInput['gpxProfile']> = {
    routeName: '合歡山（西進武嶺）',
    pointCount: 1200,
    hasElevation: true,
    distanceKm: 100.2,
    elevationGainM: 3280,
    elevationLossM: 380,
    minEleM: 95,
    maxEleM: 3275,
    avgClimbGradePct: 6.4,
    maxGradePct: 12.8,
    recommendedRaceType: 'gran_fondo',
    terrainArchetype: '长距离多山格兰芬多',
    estimatedFinishMin: 312, // 5h 12m real physics duration for 100km Wuling
    estimatedWorkKj: 2680,
    estimatedTss: 315,
    lowCadenceTorqueNeeded: true,
    demandSummary: '100km 西进武岭 +3280m 8段爬坡',
    climbs: [
      { index: 1, startKm: 22.7, endKm: 36.7, lengthKm: 14.0, gainM: 966, avgGradePct: 6.9, maxGradePct: 11.2, endEleM: 1140, category: 'HC', estMinutes: 60, targetPctFtp: 0.85, demandLabel: 'HC 长坡稳态' },
      { index: 2, startKm: 42.0, endKm: 48.5, lengthKm: 6.5, gainM: 380, avgGradePct: 5.8, maxGradePct: 9.4, endEleM: 1510, category: 'Cat 2', estMinutes: 26, targetPctFtp: 0.90, demandLabel: '甜区爬升' },
      { index: 3, startKm: 52.0, endKm: 58.0, lengthKm: 6.0, gainM: 360, avgGradePct: 6.0, maxGradePct: 8.8, endEleM: 1850, category: 'Cat 2', estMinutes: 24, targetPctFtp: 0.90, demandLabel: '甜区爬升' },
      { index: 4, startKm: 61.5, endKm: 66.5, lengthKm: 5.0, gainM: 310, avgGradePct: 6.2, maxGradePct: 9.6, endEleM: 2140, category: 'Cat 2', estMinutes: 21, targetPctFtp: 0.90, demandLabel: '甜区爬升' },
      { index: 5, startKm: 69.0, endKm: 74.0, lengthKm: 5.0, gainM: 325, avgGradePct: 6.5, maxGradePct: 10.2, endEleM: 2450, category: 'Cat 2', estMinutes: 22, targetPctFtp: 0.90, demandLabel: '甜区爬升' },
      { index: 6, startKm: 76.5, endKm: 82.5, lengthKm: 6.0, gainM: 430, avgGradePct: 7.2, maxGradePct: 11.5, endEleM: 2756, category: 'Cat 1', estMinutes: 29, targetPctFtp: 0.88, demandLabel: '高海拔爬升' },
      { index: 7, startKm: 85.0, endKm: 92.5, lengthKm: 7.5, gainM: 340, avgGradePct: 4.5, maxGradePct: 8.5, endEleM: 3070, category: 'Cat 3', estMinutes: 26, targetPctFtp: 0.88, demandLabel: '高海拔续航' },
      { index: 8, startKm: 94.0, endKm: 100.2, lengthKm: 6.2, gainM: 245, avgGradePct: 4.0, maxGradePct: 12.8, endEleM: 3275, category: 'Cat 3', estMinutes: 24, targetPctFtp: 0.90, demandLabel: '天堂路冲顶' },
    ],
    profilePoints: [
      [0, 95, 0.3],
      [12, 140, 0.4],
      [22.7, 175, 0.8],
      [36.7, 1140, 6.9],
      [42.0, 1130, -0.2],
      [58.0, 1850, 6.0],
      [74.0, 2450, 6.5],
      [82.5, 2756, 7.2],
      [92.5, 3070, 4.5],
      [100.2, 3275, 4.0],
    ],
  };

  const wulingSim = buildGpxRouteSimulationWorkout(wuling100kmGpx);
  assert.equal(
    wulingSim.duration_seconds,
    312 * 60,
    `100km Wuling 1:1 simulation must match full 312m (5h12m) duration, got ${wulingSim.duration_seconds / 60}m`
  );
  assert.ok(
    wulingSim.blocks.length >= 14 && wulingSim.blocks.length <= 40,
    `100km 8-climb simulation must model all 8 climbs & transitions cleanly, got ${wulingSim.blocks.length} blocks`
  );
  assert.ok(
    wulingSim.normalized_power_pct >= 0.72 && wulingSim.normalized_power_pct <= 0.86,
    `5h 1:1 simulation NP must be physiologically sustainable, got ${wulingSim.normalized_power_pct}`
  );

  const wulingRecs = recommendGpxSpecialtyWorkouts({
    gpx: wuling100kmGpx,
    catalog: gpxCatalog,
    audit: audit30d,
  });
  assert.ok(wulingRecs[0].targetClimbLabel?.includes('100.2km'), '1:1 rec label must state full 100.2km route');
  assert.ok(!wulingRecs[0].reason.includes('浓缩建模'), '1:1 rec reason must not say condensed modeling');

  const flat100kmGpx: NonNullable<RacePlanInput['gpxProfile']> = {
    ...wuling100kmGpx,
    routeName: '环太湖 100km 耐力赛',
    distanceKm: 100,
    elevationGainM: 180,
    elevationLossM: 180,
    maxEleM: 65,
    maxGradePct: 2.1,
    recommendedRaceType: 'lake_endurance',
    terrainArchetype: '平路 / 缓起伏巡航耐力',
    estimatedFinishMin: 192,
    estimatedWorkKj: 1580,
    estimatedTss: 168,
    lowCadenceTorqueNeeded: false,
    climbs: [],
    profilePoints: [
      [0, 15, 0],
      [25, 32, 0.5],
      [50, 18, -0.4],
      [75, 45, 0.8],
      [100, 16, -0.3],
    ],
  };
  const flat100Sim = buildGpxRouteSimulationWorkout(flat100kmGpx);
  assert.equal(flat100Sim.duration_seconds, 192 * 60, '100km flat 1:1 simulation must match full 192m (3h12m)');

  // 100km GPX plan must schedule the 5h 1:1 simulation on the Simulation weekend long ride, NOT on a 60m weekday
  const wulingPlan = generateRacePlan({
    input: {
      goalMode: 'race',
      raceName: wuling100kmGpx.routeName,
      raceDate: '2027-02-14',
      raceType: wuling100kmGpx.recommendedRaceType,
      distanceKm: 100,
      elevationM: 3280,
      weeklyHours: 10,
      availableDays: [2, 4, 6, 7],
      strengthDays: [],
      weekendHardRide: false,
      weightKg: 60,
      ftp: 220,
      startDate: '2026-12-28',
      coachNotes: '工作日最多 60 分钟',
      gpxProfile: wuling100kmGpx,
    },
    catalog: gpxCatalog,
    recentActivities: [sampleActivity],
    gender: 'F',
    audit: audit30d,
  });
  const wulingSimDay = wulingPlan.days.find((d) => d.stimulusTag === 'gpx_route_sim');
  assert.ok(wulingSimDay, '100km GPX plan must include gpx_route_sim');
  assert.equal(wulingSimDay!.weekday, 7, '5h 1:1 GPX simulation must be scheduled on Sunday longDay, not Tuesday');
  assert.equal(wulingSimDay!.dayType, 'long');

  // 28. Human-Understandable AI Coach Workout Notes (Block breakdown + %FTP/Watts + Zone minutes + Progression + Same-Day Strength)
  const threshold3x15_2h: Workout = {
    id: 'cat_sustained_3x15_2h',
    name: '持续阈值 3×15分｜2小时',
    description: '3x15min at 98% FTP with 30min Z2 endurance finish | Raw English Catalog String',
    category: 'threshold',
    source: 'library',
    sportType: 'bike',
    tags: ['threshold'],
    author: 'Catalog',
    duration_seconds: 7200,
    normalized_power_pct: 0.81,
    blocks: [
      { type: 'Warmup', duration: 900, powerLow: 0.5, powerHigh: 0.7 },
      { type: 'SteadyState', duration: 300, power: 0.62 },
      { type: 'SteadyState', duration: 900, power: 0.98, cadence: 89 },
      { type: 'SteadyState', duration: 300, power: 0.55, cadence: 90 },
      { type: 'SteadyState', duration: 900, power: 0.98, cadence: 89 },
      { type: 'SteadyState', duration: 300, power: 0.55, cadence: 90 },
      { type: 'SteadyState', duration: 900, power: 0.98, cadence: 89 },
      { type: 'SteadyState', duration: 300, power: 0.55, cadence: 90 },
      { type: 'SteadyState', duration: 1800, power: 0.7 },
      { type: 'Cooldown', duration: 600, powerLow: 0.65, powerHigh: 0.48 },
    ],
    raw_zwo_file: '',
  };

  const overUnder3x12: Workout = {
    ...threshold3x15_2h,
    id: 'cat_ou_3x12',
    name: 'Over-Under 3×12m',
    duration_seconds: 3600,
    normalized_power_pct: 0.86,
    blocks: [
      { type: 'Warmup', duration: 600, powerLow: 0.5, powerHigh: 0.72 },
      // Cluster 1 (12m = 3 × (2m@92% + 2m@104%))
      { type: 'SteadyState', duration: 120, power: 0.92 },
      { type: 'SteadyState', duration: 120, power: 1.04 },
      { type: 'SteadyState', duration: 120, power: 0.92 },
      { type: 'SteadyState', duration: 120, power: 1.04 },
      { type: 'SteadyState', duration: 120, power: 0.92 },
      { type: 'SteadyState', duration: 120, power: 1.04 },
      { type: 'SteadyState', duration: 240, power: 0.55 },
      // Cluster 2 (12m)
      { type: 'SteadyState', duration: 120, power: 0.92 },
      { type: 'SteadyState', duration: 120, power: 1.04 },
      { type: 'SteadyState', duration: 120, power: 0.92 },
      { type: 'SteadyState', duration: 120, power: 1.04 },
      { type: 'SteadyState', duration: 120, power: 0.92 },
      { type: 'SteadyState', duration: 120, power: 1.04 },
      { type: 'SteadyState', duration: 240, power: 0.55 },
      // Cluster 3 (12m)
      { type: 'SteadyState', duration: 120, power: 0.92 },
      { type: 'SteadyState', duration: 120, power: 1.04 },
      { type: 'SteadyState', duration: 120, power: 0.92 },
      { type: 'SteadyState', duration: 120, power: 1.04 },
      { type: 'SteadyState', duration: 120, power: 0.92 },
      { type: 'SteadyState', duration: 120, power: 1.04 },
      { type: 'Cooldown', duration: 360, powerLow: 0.62, powerHigh: 0.45 },
    ],
  };

  const struct3x15 = analyzeWorkoutStructureForNote(threshold3x15_2h, 210);
  assert.ok(
    struct3x15.mainSetText.includes('3×15m @98% (206 W)'),
    `Expected 3×15m @98% (206 W), got: ${struct3x15.mainSetText}`
  );
  assert.equal(struct3x15.z4Min, 45, 'Must compute exact 45 minutes in Z4');

  const structOu = analyzeWorkoutStructureForNote(overUnder3x12, 210);
  assert.equal(structOu.isOverUnder, true, 'Must detect Over-Under oscillation blocks');
  assert.equal(structOu.shortTag, 'Over-Under 3×12m');

  // Verify full plan note generation with Week 1 -> Week 2 progression + Same-day Strength + Cycle Window
  const baseNotesPlan = generateRacePlan({
    input: {
      goalMode: 'improvement',
      targetLimiter: 'threshold',
      durationWeeks: 4,
      raceName: 'FTP 阈值突破',
      raceDate: '2027-01-25',
      raceType: 'climb',
      distanceKm: 40,
      elevationM: 600,
      weeklyHours: 8,
      availableDays: [2, 4, 6, 7],
      strengthDays: [2], // Tuesday is BOTH ride quality #1 AND strength day!
      weekendHardRide: false,
      weightKg: 54,
      ftp: 210,
      startDate: '2026-12-28',
      coachNotes: '目前处于卵泡期排卵前高能窗',
    },
    catalog: [overUnder3x12, threshold3x15_2h, ...gpxCatalog],
    gender: 'F',
    audit: audit30d,
  });

  // Pin Week 1 Tuesday to Over-Under 3x12m and Week 2 Tuesday to Sustained Threshold 3x15m, then enrich
  const pinnedDays = baseNotesPlan.days.map((d) => {
    if (d.weekIndex === 1 && d.weekday === 2) {
      return { ...d, dayType: 'quality' as const, workout: overUnder3x12, workoutId: overUnder3x12.id };
    }
    if (d.weekIndex === 2 && d.weekday === 2) {
      return { ...d, dayType: 'quality' as const, workout: threshold3x15_2h, workoutId: threshold3x15_2h.id };
    }
    return d;
  });
  const enrichedOnce = enrichPlanWithCoachNotes({ ...baseNotesPlan, days: pinnedDays }, { ftp: 210 });
  const enrichedTwice = enrichPlanWithCoachNotes(enrichedOnce, { ftp: 210 });

  const w2Tue = enrichedOnce.days.find((d) => d.weekIndex === 2 && d.weekday === 2)!;
  const note = w2Tue.workout!.description;
  assert.equal(w2Tue.workout!.hasCoachNote, true);
  assert.equal(note, w2Tue.purpose, 'Plan card purpose and WorkoutModal description must stay aligned');
  assert.equal(note, enrichedTwice.days.find((d) => d.weekIndex === 2 && d.weekday === 2)!.purpose, 'Enrichment must be idempotent');
  assert.ok(note.includes('本周质量课 #1 + 力量同日'), `Must flag quality #1 + same-day strength, got: ${note}`);
  assert.ok(note.includes('卵泡期高能窗'), `Must reflect user cycle context when noted, got: ${note}`);
  assert.ok(note.includes('由上周 Over-Under 3×12m 进阶为 3×15m @98% (206 W)'), `Must explain W1->W2 progression & Watts, got: ${note}`);
  assert.ok(note.includes('共 45 分钟 Z4'), `Must include 45m Z4 duration & purpose, got: ${note}`);
  assert.ok(note.includes('隔 4 小时以上再练力量') && note.includes('留 1–2 次余力'), `Must include same-day ride+strength spacing protocol, got: ${note}`);
  assert.ok(!note.includes('Raw English Catalog String'), 'Must replace raw English catalog boilerplate');

  // Verify GPX recommendations & Dashboard personalized candidates also carry clear Chinese coach notes
  assert.ok(
    wulingRecs.every((r) => r.workout.hasCoachNote && /W\)/.test(r.workout.description)),
    'Every GPX recommended workout must carry a personalized Watts coach note'
  );

  // 29. Multi-Week Progressive Weekday Rule (NO identical Wednesday clones!) + Holistic Microcycle Re-Orchestration
  const holisticWedRes = applyPlanRevisionOps({
    plan: gpxPlan, // originally availableDays: [2, 4, 6, 7] (Tue, Thu, Sat, Sun)
    ops: [
      {
        op: 'set_weekday_rule',
        weekday: 3, // Add Wednesday 3h long climb!
        durationMin: 180,
        focus: 'climbing',
        label: '周三长坡耐力',
        // Even if an AI model attached a static customWorkout, recurring rules MUST progress across weeks!
        customWorkout: {
          name: '周三长坡耐力｜静态模板',
          category: 'sweetspot',
          blocks: [
            { type: 'Warmup', durationMin: 15, powerLowPct: 50, powerHighPct: 68 },
            { type: 'SteadyState', durationMin: 155, powerPct: 80 },
            { type: 'Cooldown', durationMin: 10, powerLowPct: 60, powerHighPct: 45 },
          ],
        },
      },
    ],
    catalog: gpxCatalog,
    gender: 'F',
  });

  const wedDays = holisticWedRes.plan.days.filter((d) => d.weekday === 3 && d.phase !== 'Taper');
  assert.ok(wedDays.length >= 4, `Expected >=4 non-taper Wednesdays, got ${wedDays.length}`);
  const uniqueWedNames = new Set(wedDays.map((d) => d.workout?.name));
  assert.ok(
    uniqueWedNames.size >= 4,
    `Every week's Wednesday long ride must progress distinctly instead of repeating one static workout! Got names: ${Array.from(uniqueWedNames).join(' | ')}`
  );
  for (const w of wedDays) {
    assert.equal(w.workout?.duration_seconds, 10800, 'Every non-taper Wednesday still honors exact 3h (10800s)');
  }
  // Week 2+ Wednesday coach notes must explicitly articulate progression from the previous Wednesday ("由上周 ... 进阶为/轮换推进至/回撤至")
  assert.ok(
    wedDays[1].purpose.includes('由上周'),
    `Week 2 Wednesday coach note must reference Week 1 Wednesday progression, got: ${wedDays[1].purpose}`
  );

  // Holistic Intra-Week Check on Week 2 (Tue=2, Wed=3 [3h climb], Thu=4, Sat=6, Sun=7):
  // Neither Tuesday (day before 3h Wed) nor Thursday (day after 3h Wed) may remain a hard quality collision;
  // Saturday (72h after Wed!) must carry the spaced quality stimulus!
  const w2TueAfter = holisticWedRes.plan.days.find((d) => d.weekIndex === 2 && d.weekday === 2)!;
  const w2ThuAfter = holisticWedRes.plan.days.find((d) => d.weekIndex === 2 && d.weekday === 4)!;
  const w2SatAfter = holisticWedRes.plan.days.find((d) => d.weekIndex === 2 && d.weekday === 6)!;
  assert.equal(w2TueAfter.dayType, 'easy', `Tuesday before 3h Wednesday must rebalance to easy primer, got ${w2TueAfter.dayType}`);
  assert.equal(w2ThuAfter.dayType, 'easy', `Thursday after 3h Wednesday must rebalance to easy recovery, got ${w2ThuAfter.dayType}`);
  assert.equal(w2SatAfter.dayType, 'quality', `Saturday (72h after Wednesday) must host spaced quality session, got ${w2SatAfter.dayType}`);

  // Single-date hard insertion on Wednesday of a normal [Tue=Quality, Wed=Rest, Thu=Quality, Sat=Easy, Sun=Long] week
  // must ALSO holistically rebalance Tuesday/Thursday collisions and promote Saturday!
  const w2WedNormal = gpxPlan.days.find((d) => d.weekIndex === 2 && d.weekday === 3)!;
  const singleDateHardRes = applyPlanRevisionOps({
    plan: gpxPlan,
    ops: [
      {
        op: 'set_custom_workout',
        date: w2WedNormal.date,
        workout: {
          name: '周三临时加练｜高强度爬坡阈值 4×10m',
          category: 'threshold',
          blocks: [
            { type: 'Warmup', durationMin: 10, powerLowPct: 50, powerHighPct: 70 },
            { type: 'IntervalsT', repeat: 4, onMin: 10, offMin: 4, onPowerPct: 96, offPowerPct: 55, cadence: 75 },
            { type: 'Cooldown', durationMin: 8, powerLowPct: 60, powerHighPct: 45 },
          ],
        },
      },
    ],
    catalog: gpxCatalog,
    gender: 'F',
  });
  const sTue = singleDateHardRes.plan.days.find((d) => d.weekIndex === 2 && d.weekday === 2)!;
  const sThu = singleDateHardRes.plan.days.find((d) => d.weekIndex === 2 && d.weekday === 4)!;
  const sSat = singleDateHardRes.plan.days.find((d) => d.weekIndex === 2 && d.weekday === 6)!;
  assert.equal(sTue.dayType, 'easy', 'Single-day Wednesday hard ride must downgrade adjacent Tuesday quality collision');
  assert.equal(sThu.dayType, 'easy', 'Single-day Wednesday hard ride must downgrade adjacent Thursday quality collision');
  assert.equal(sSat.dayType, 'quality', 'Displaced quality stimulus must relocate to well-spaced Saturday');

  // 30. Physical W/kg Honesty & Power-Duration Monotonicity on 6D Hexagon (NEVER inflate 3.58–3.82 CP60m into fake 4.38 W/kg > 4.20 FTP!)
  const screenshotExactProfile = mkProfile(50, 210, 'F');
  const screenshotExactRides = Array.from({ length: 65 }, (_, i) =>
    mkAct({
      id: `real_f_${i}`,
      distKm: 95,
      elevM: 1150,
      movingSec: i < 40 ? 11400 : 7800,
      avgWatts: 162,
      npWatts: 175,
      workKj: i < 10 ? 2750 : 1850,
      decoupling: 4.0,
      cp: { '5': 682, '15': 638, '30': 496, '60': 374, '300': 242.5, '1200': 213.5, '3600': 179 },
      climbBlocks: i < 4 ? 2 : 0,
    })
  );
  const honestRep = buildHexagonReport({
    profile: screenshotExactProfile,
    activities: screenshotExactRides,
    cohort: { gender: 'F', weightBand: 'ALL', ageGroup: 'ALL', province: '全国' },
    empiricalPool: [],
    isPro: true,
  });
  const dimByKey = Object.fromEntries(honestRep.dimensions.map((d) => [d.key, d]));
  assert.equal(
    dimByKey.durability.rawValue,
    3.58,
    `60m durability rawValue must be true measured CP60m 179W/50kg = 3.58 W/kg (NOT inflated 4.38 W/kg!), got ${dimByKey.durability.rawValue}`
  );
  assert.equal(
    dimByKey.climbing.rawValue,
    4.27,
    `Climbing rawValue must be true measured 20m climbing 213.5W/50kg = 4.27 W/kg (NOT phantom-multiplied 4.63 W/kg!), got ${dimByKey.climbing.rawValue}`
  );
  assert.ok(
    dimByKey.vo2max.rawValue >= dimByKey.climbing.rawValue &&
      dimByKey.climbing.rawValue >= dimByKey.threshold.rawValue &&
      dimByKey.threshold.rawValue >= dimByKey.durability.rawValue,
    `Physical W/kg values must obey strict power-duration monotonicity (5m ${dimByKey.vo2max.rawValue} >= 20m ${dimByKey.climbing.rawValue} >= FTP ${dimByKey.threshold.rawValue} >= 60m ${dimByKey.durability.rawValue})`
  );
  assert.ok(
    dimByKey.durability.percentile >= 90,
    `Durability percentile must still credit 65 long rides & low decoupling, got ${dimByKey.durability.percentile}%`
  );

  // 31. Three-Mode AI Coach: (1) 1-Week Free Schedule (`weekly_free`), (2) 4-8w Limiter Block (`improvement`), (3) Segment PR / Race with Proactive GPX Recommendation
  {
    const freeBalancedPlan = generateRacePlan({
      input: {
        goalMode: 'weekly_free',
        weeklyFocus: 'balanced',
        raceName: '本周综合自由训练',
        raceDate: '2027-01-03',
        raceType: 'climb',
        distanceKm: 35,
        elevationM: 500,
        weeklyHours: 6.5,
        availableDays: [2, 4, 6, 7],
        strengthDays: [],
        weekendHardRide: false,
        weightKg: 54,
        ftp: 210,
        startDate: '2026-12-28',
      },
      catalog: gpxCatalog,
      gender: 'F',
      audit: audit30d,
    });
    assert.equal(freeBalancedPlan.totalWeeks, 1, 'weekly_free MUST schedule strictly 1 week');
    assert.equal(freeBalancedPlan.days.length, 7, 'weekly_free MUST generate exactly 7 days');
    assert.equal(
      freeBalancedPlan.days.some((d) => d.stimulusTag === 'race_day' || d.stimulusTag === 'milestone_retest'),
      false,
      'weekly_free MUST NOT inject a fake race day or milestone retest day'
    );
    assert.ok(
      freeBalancedPlan.days.some((d) => d.dayType === 'quality'),
      'balanced weekly_free should schedule 1–2 quality sessions'
    );
    const firstWorkoutDay = freeBalancedPlan.days.find((d) => d.workout)!;
    assert.ok(
      firstWorkoutDay.purpose.startsWith('本周自由排课 · 周'),
      `weekly_free coach note should use light weekly header instead of multi-week periodization jargon, got: ${firstWorkoutDay.purpose}`
    );

    // Recovery weekly_free focus must schedule 0 quality sessions (pure recovery/endurance week)
    const freeRecoveryPlan = generateRacePlan({
      input: {
        ...freeBalancedPlan.input,
        weeklyFocus: 'recovery',
        raceName: '本周主动恢复排酸',
      },
      catalog: gpxCatalog,
      gender: 'F',
      audit: audit30d,
    });
    assert.equal(freeRecoveryPlan.totalWeeks, 1);
    assert.equal(
      freeRecoveryPlan.days.filter((d) => d.dayType === 'quality').length,
      0,
      'recovery weekly_free must schedule 0 hard quality workouts'
    );

    // Calendar integration for applied weekly_free plan must display 'AI 本周排课' instead of 'AI 备赛'
    const calFree = buildCalendarRangePayload({
      profile: screenshotExactProfile,
      activities: [],
      activePlan: { ...freeBalancedPlan, appliedToCalendar: true },
      scheduledWorkouts: [],
      nutritionGoal: 'maintain',
      from: '2026-12-28',
      to: '2027-01-03',
      today: '2026-12-28',
    });
    assert.ok(calFree.plannedEntries.length >= 3);
    assert.ok(
      calFree.plannedEntries.every((e) => e.sourceLabel === '本周排课'),
      `Expected '本周排课' sourceLabel for weekly_free plan, got: ${calFree.plannedEntries.map((e) => e.sourceLabel).join(', ')}`
    );

    // Verify deterministic chat routing & proactive GPX recommendation across all 3 intents
    const prevStepFunKey = process.env.STEPFUN_API_KEY;
    delete process.env.STEPFUN_API_KEY;
    try {
      const chatWeekly = await chatForRacePlanIntake({
        messages: [{ role: 'user', content: '帮我安排这一周的课，周二周四晚上能骑，周末长骑，共6小时' }],
        currentInput: { goalMode: 'weekly_free' },
        ftp: 210,
        weightKg: 54,
        audit: audit30d,
      });
      assert.equal(chatWeekly.extractedPatch.goalMode, 'weekly_free');
      assert.equal(chatWeekly.readyToGenerate, true, '1-week free schedule should be ready to generate immediately without asking for a race date');
      assert.equal(chatWeekly.recommendGpxUpload, false, '1-week free schedule should NOT nag for GPX upload');

      const chatImp = await chatForRacePlanIntake({
        messages: [{ role: 'user', content: '我想用 6 周长期提升一下 FTP 阈值短板' }],
        currentInput: { goalMode: 'improvement' },
        ftp: 210,
        weightKg: 54,
        audit: audit30d,
      });
      assert.equal(chatImp.extractedPatch.goalMode, 'improvement');
      assert.equal(chatImp.extractedPatch.durationWeeks, 6);
      assert.equal(chatImp.extractedPatch.targetLimiter, 'threshold');
      assert.equal(chatImp.recommendGpxUpload, false, 'Limiter improvement mode should NOT nag for GPX upload');

      const chatSegmentNoGpx = await chatForRacePlanIntake({
        messages: [{ role: 'user', content: '我想在 4 周内刷一段 12km 爬升 750m 的妙峰山爬坡赛段 PR，该怎么练？' }],
        currentInput: { goalMode: 'weekly_free', gpxProfile: null },
        ftp: 210,
        weightKg: 54,
        audit: audit30d,
      });
      assert.equal(chatSegmentNoGpx.extractedPatch.goalMode, 'race', 'Brushing a climb segment PR must route to race/segment mode');
      assert.equal(chatSegmentNoGpx.recommendGpxUpload, true, 'Segment/race intent without GPX MUST proactively recommend uploading GPX');
      assert.ok(
        /gpx/i.test(chatSegmentNoGpx.reply),
        `Coach reply must mention GPX context enrichment, got: ${chatSegmentNoGpx.reply}`
      );

      const chatRaceWithGpx = await chatForRacePlanIntake({
        messages: [{ role: 'user', content: '这场我想冲个人 PB 成绩，每周能练 8 小时' }],
        currentInput: { goalMode: 'race', gpxProfile: wuling100kmGpx },
        ftp: 210,
        weightKg: 54,
        audit: audit30d,
      });
      assert.equal(chatRaceWithGpx.recommendGpxUpload, false, 'Once GPX is uploaded, recommendGpxUpload must turn false');
    } finally {
      if (prevStepFunKey !== undefined) process.env.STEPFUN_API_KEY = prevStepFunKey;
    }
  }
}

// 33. Taper & Final 72h Pre-Race Countdown Guard (reproduces Monday race Wuling scenario: NEVER 2.5h Tempo on D-1!)
{
  const tempoLongFixture: Workout = {
    id: 'pine-mountain-tempo-2h30',
    name: '节奏 2.5h · Pine Mountain',
    description: '2.5h Tempo endurance block',
    category: 'tempo',
    source: 'test',
    sportType: 'bike',
    tags: ['tempo', 'endurance'],
    author: 'test',
    duration_seconds: 9000,
    normalized_power_pct: 0.75,
    blocks: [
      { type: 'Warmup', duration: 900, powerLow: 0.5, powerHigh: 0.68 },
      { type: 'SteadyState', duration: 7200, power: 0.76 },
      { type: 'Cooldown', duration: 900, powerLow: 0.65, powerHigh: 0.48 },
    ],
    raw_zwo_file: '',
  };

  // Monday 2027-02-08 race, riding Tue/Thu/Sat/Sun -> Sun 02-07 is D-1, Sat 02-06 is D-2, Fri 02-05 is D-3
  const wulingPlan = generateRacePlan({
    input: {
      goalMode: 'race',
      raceName: '合欢山（西进武岭）',
      raceDate: '2027-02-08',
      startDate: '2026-12-29',
      raceType: 'climb',
      distanceKm: 109,
      elevationM: 2930,
      weeklyHours: 10,
      availableDays: [2, 4, 6, 7],
      strengthDays: [5, 6, 7],
      weekendHardRide: true,
      weightKg: 54,
      ftp: 210,
    },
    catalog: [repeatFixtureWorkout, tempoLongFixture],
    recentActivities: [sampleActivity],
    gender: 'F',
  });

  const d0 = wulingPlan.days.find((d) => d.date === '2027-02-08');
  const d1 = wulingPlan.days.find((d) => d.date === '2027-02-07');
  const d2 = wulingPlan.days.find((d) => d.date === '2027-02-06');
  const d3 = wulingPlan.days.find((d) => d.date === '2027-02-05');

  assert.equal(d0?.stimulusTag, 'race_day', 'Race day must be 2027-02-08');
  assert.equal(d1?.stimulusTag, 'pre_race_openers', 'D-1 (Sunday before Monday race) must be pre-race openers, NEVER a 2.5h tempo long ride');
  assert.ok(d1?.workout && d1.workout.duration_seconds <= 2700, `D-1 openers must be <= 45m, got ${d1?.workout?.duration_seconds}s`);
  assert.ok((d1?.workout?.normalized_power_pct || 0) <= 0.72, `D-1 NP must be <= 0.72, got ${d1?.workout?.normalized_power_pct}`);
  assert.equal(d2?.stimulusTag, 'pre_race_rest', 'D-2 before D-1 openers must be complete rest & carb-loading (no long ride or strength DOMS)');
  assert.equal(d2?.dayType, 'rest');
  assert.equal(d3?.stimulusTag, 'pre_race_rest', 'D-3 non-riding day must NOT schedule lower-body strength');

  // Every single day in Taper week (excluding race day) must have ZERO workouts > 75m and ZERO long_endurance / weekend_hard
  const taperPreDays = wulingPlan.days.filter((d) => d.phase === 'Taper' && d.stimulusTag !== 'race_day');
  for (const td of taperPreDays) {
    assert.ok(
      td.stimulusTag !== 'long_endurance' && td.stimulusTag !== 'weekend_hard',
      `Taper week must NEVER contain long_endurance or weekend_hard, found ${td.stimulusTag} on ${td.date}`
    );
    if (td.workout) {
      assert.ok(
        td.workout.duration_seconds <= 4500,
        `Taper workout on ${td.date} (${td.title}) must be <= 75m, got ${Math.round(td.workout.duration_seconds / 60)}m`
      );
    }
  }

  // Case B: When D-1 (Sunday) is NOT an available riding day, D-1 is rest and D-2 (Saturday) gets the 40m openers
  const wulingNoSunPlan = generateRacePlan({
    input: {
      goalMode: 'race',
      raceName: '合欢山（西进武岭）',
      raceDate: '2027-02-08',
      startDate: '2026-12-29',
      raceType: 'climb',
      distanceKm: 109,
      elevationM: 2930,
      weeklyHours: 9,
      availableDays: [2, 4, 6],
      strengthDays: [7],
      weekendHardRide: false,
      weightKg: 54,
      ftp: 210,
    },
    catalog: [repeatFixtureWorkout, tempoLongFixture],
    recentActivities: [sampleActivity],
    gender: 'F',
  });
  const d1B = wulingNoSunPlan.days.find((d) => d.date === '2027-02-07');
  const d2B = wulingNoSunPlan.days.find((d) => d.date === '2027-02-06');
  assert.equal(d1B?.stimulusTag, 'pre_race_rest', 'Non-available D-1 must be pure rest (no strength)');
  assert.equal(d2B?.stimulusTag, 'pre_race_openers', 'When D-1 is rest, D-2 should carry the 40m pre-race openers');
  assert.ok(d2B?.workout && d2B.workout.duration_seconds <= 2700);
}

// 34. Goal-Driven Native Differentiation: Climb vs Criterium vs Lake Endurance must diverge in skeleton, duration & intervals!
{
  const fullCatalogRaw = JSON.parse(
    fs.readFileSync(path.resolve(process.cwd(), 'public', 'data', 'workouts-index.json'), 'utf-8')
  );
  const realCatalog: Workout[] = fullCatalogRaw.map((x: any) => ({ ...x, blocks: [], raw_zwo_file: '' }));
  const commonInput = {
    goalMode: 'race' as const,
    startDate: '2026-12-29',
    raceDate: '2027-02-08',
    weeklyHours: 8,
    availableDays: [2, 4, 6, 7],
    strengthDays: [3],
    weekendHardRide: false,
    weightKg: 54,
    ftp: 210,
  };

  const climbP = generateRacePlan({
    input: { ...commonInput, raceName: '西进武岭', raceType: 'climb', distanceKm: 109, elevationM: 2930 },
    catalog: realCatalog,
    recentActivities: [],
    gender: 'F',
  });
  const critP = generateRacePlan({
    input: { ...commonInput, raceName: '城市绕圈赛', raceType: 'criterium', distanceKm: 48, elevationM: 220 },
    catalog: realCatalog,
    recentActivities: [],
    gender: 'F',
  });
  const lakeP = generateRacePlan({
    input: { ...commonInput, raceName: '环太湖耐力赛', raceType: 'lake_endurance', distanceKm: 150, elevationM: 600 },
    catalog: realCatalog,
    recentActivities: [],
    gender: 'F',
  });

  // Criterium must NEVER schedule a 2.5h–3h flat cruise! Every non-race workout <= 115m (6900s)
  for (const d of critP.days) {
    if (d.workout && d.stimulusTag !== 'race_day') {
      assert.ok(
        d.workout.duration_seconds <= 6900,
        `Criterium must never schedule >115m long cruise, found ${Math.round(d.workout.duration_seconds / 60)}m (${d.title}) on ${d.date}`
      );
    }
  }
  assert.ok(
    critP.days.some((d) => /30\/15|40\/20|冲刺|绕圈/.test(d.title)),
    'Criterium plan must contain native crit-specific surge/sprint workouts'
  );
  assert.ok(
    climbP.days.some((d) => /低踏频|爬坡|长坡/.test(d.title)),
    'Alpine Climb plan must contain native low-cadence/long-climb prescriptions'
  );
  assert.ok(
    lakeP.days.some((d) => /气动|环湖|侧风|低漂移/.test(d.title)),
    'Lake Endurance plan must contain native aero cruise / echelon prescriptions'
  );

  // Quality titles across Climb vs Criterium vs Lake Endurance must have ZERO overlap
  const climbQ = new Set(climbP.days.filter((d) => d.dayType === 'quality').map((d) => d.title));
  const critQ = new Set(critP.days.filter((d) => d.dayType === 'quality').map((d) => d.title));
  const lakeQ = new Set(lakeP.days.filter((d) => d.dayType === 'quality').map((d) => d.title));
  const overlapClimbCrit = Array.from(climbQ).filter((t) => critQ.has(t));
  const overlapClimbLake = Array.from(climbQ).filter((t) => lakeQ.has(t));
  assert.equal(overlapClimbCrit.length, 0, `Climb & Criterium quality workouts should be distinct, overlapped: ${overlapClimbCrit.join(', ')}`);
  assert.equal(overlapClimbLake.length, 0, `Climb & Lake Endurance quality workouts should be distinct, overlapped: ${overlapClimbLake.join(', ')}`);
}

// 35. Preference-Aware Back-to-Back Support (Weekend Warrior & explicit allowBackToBack -> 2-day block, NEVER 3-day streak, NEVER breaks D-3..D-1)
{
  const b2bPlan = generateRacePlan({
    input: {
      goalMode: 'race',
      raceName: '格兰芬多周末战士',
      raceDate: '2027-02-08',
      startDate: '2026-12-29',
      raceType: 'gran_fondo',
      distanceKm: 120,
      elevationM: 1650,
      weeklyHours: 8,
      availableDays: [3, 6, 7],
      strengthDays: [1],
      weekendHardRide: false,
      allowBackToBack: true,
      coachNotes: '周末两天背靠背连练，周六强度周日疲劳态续航',
      weightKg: 65,
      ftp: 250,
    },
    catalog: [repeatFixtureWorkout],
    recentActivities: [],
    gender: 'M',
  });
  // Non-taper weeks should include a Day-2 back-to-back fatigued endurance ride on Sunday following Saturday quality
  const hasB2BDay2 = b2bPlan.days.some(
    (d) => d.phase !== 'Taper' && d.weekday === 7 && d.stimulusTag === 'back_to_back_endurance'
  );
  assert.equal(hasB2BDay2, true, 'allowBackToBack plan should build 2-day weekend overload block (Sat quality + Sun fatigued endurance)');
  // Final 72h Taper guard MUST STILL hold even when allowBackToBack is true
  const b2bD1 = b2bPlan.days.find((d) => d.date === '2027-02-07');
  assert.equal(b2bD1?.stimulusTag, 'pre_race_openers', 'Back-to-back preference must NEVER override D-1 pre-race openers guard');
}

// 36. AI Custom Workout Field Aliases + Physiological Cap + Title-vs-Blocks Truth Reconciler
{
  // Case A1: LLM uses PascalCase Zwift-like field aliases (`OnDuration`, `OnPower`, `Duration`, `Cadence`) on valid 3×12m @96% threshold
  const aliasedThr = sanitizeAiCustomWorkout({
    name: '阈值抗衰减｜3×12m @96% (264W) · 90rpm',
    category: 'threshold',
    blocks: [
      { type: 'Warmup', Duration: 600, PowerLow: 0.5, PowerHigh: 0.72, Cadence: 90 } as any,
      { type: 'IntervalsT', Repeat: 3, OnDuration: 720, OffDuration: 240, OnPower: 0.96, OffPower: 0.55, Cadence: 90 } as any,
      { type: 'Cooldown', Duration: 480, PowerLow: 0.6, PowerHigh: 0.45 } as any,
    ],
  });
  assert.ok(aliasedThr, 'PascalCase aliased IntervalsT should compile cleanly');
  assert.equal(aliasedThr!.duration_seconds, 600 + 3 * (720 + 240) + 480, '3×12m @96% with PascalCase aliases must preserve exact 720s work duration, NOT fall back to 4m!');
  assert.ok(aliasedThr!.blocks.some((b) => b.duration === 720 && b.power === 0.96 && b.cadence === 90), 'Must preserve 720s @ 96% @ 90rpm');

  // Case A2: Physiological Plausibility Cap — if LLM hallucinates humanly-impossible 3×8m @110% VO2max (24m Z5!),
  // clamp single VO2max rep to <=5m (300s) AND reconcile title so title and blocks stay 100% truthful!
  const aliasedVo2 = sanitizeAiCustomWorkout({
    name: '短VO2唤醒｜3×8m @110% (305W) · 90rpm',
    category: 'vo2max',
    blocks: [
      { type: 'Warmup', duration: 600, powerLow: 0.5, powerHigh: 0.7 } as any,
      { type: 'IntervalsT', repeat: 3, onDuration: 480, offDuration: 180, onPower: 1.1, offPower: 0.55, cadence: 90 } as any,
      { type: 'Cooldown', duration: 480, powerLow: 0.6, powerHigh: 0.45 } as any,
    ],
  });
  assert.ok(aliasedVo2, 'Aliased VO2 IntervalsT should compile cleanly');
  assert.equal(aliasedVo2!.duration_seconds, 600 + 3 * (300 + 180) + 480, '3×8m @110% hallucination must clamp to physiologically sound 3×5m @110% (2520s)');
  assert.ok(aliasedVo2!.blocks.some((b) => b.duration === 300 && b.power === 1.1), 'Must clamp work rep to 300s @ 110%');
  assert.ok(!aliasedVo2!.name.includes('3×8m'), `Clamped VO2 workout must reconcile title away from 3×8m, got: ${aliasedVo2!.name}`);

  const aliasedLong = sanitizeAiCustomWorkout({
    name: '降量恢复有氧｜120m @60–65% · 85rpm',
    category: 'endurance',
    blocks: [
      { type: 'Warmup', duration: 600, powerLow: 0.48, powerHigh: 0.6 } as any,
      { type: 'SteadyState', duration: 6120, power: 0.63, cadence: 85 } as any,
      { type: 'Cooldown', duration: 480, powerLow: 0.6, powerHigh: 0.45 } as any,
    ],
  });
  assert.ok(aliasedLong, 'Aliased 120m SteadyState should compile cleanly');
  assert.equal(aliasedLong!.duration_seconds, 7200, 'Must preserve full 120m (7200s), NOT fall back to 10m (28m total)!');

  // Case B: Even when an LLM writes an explicitly contradicting title ("3×8m @110%" while blocks are actually 3×4m @92%),
  // the title reconciler MUST rewrite the spec suffix to match the real compiled blocks!
  const mismatched = sanitizeAiCustomWorkout({
    name: '短VO2唤醒｜3×8m @110% (305W) · 90rpm',
    category: 'threshold',
    blocks: [
      { type: 'Warmup', durationMin: 10, powerLowPct: 50, powerHighPct: 70 },
      { type: 'IntervalsT', repeat: 3, onMin: 4, offMin: 3, onPowerPct: 92, offPowerPct: 55, cadence: 90 },
      { type: 'Cooldown', durationMin: 8, powerLowPct: 60, powerHighPct: 45 },
    ],
  });
  assert.ok(mismatched);
  assert.ok(!mismatched!.name.includes('3×8m') && !mismatched!.name.includes('110%'), `Mismatched title must be reconciled to actual blocks, got: ${mismatched!.name}`);
  assert.ok(mismatched!.name.includes('3×4m') && mismatched!.name.includes('39m'), `Reconciled title must accurately reflect 3×4m (39m), got: ${mismatched!.name}`);
}

// 37. Real User `sunsun` Reproduction: Legacy Broken `ai_rev_*` Auto-Heal + Week-1 Tactical Directives + Non-Monday Cross-Week 48h Guard
{
  const healedEasy = healWorkoutObject({
    id: 'ai_rev_20270102_legacy',
    name: '降量恢复有氧｜120m @60–65% · 85rpm',
    description: '首周降量恢复',
    category: 'endurance',
    source: 'CyclingHub AI',
    sportType: 'bike',
    tags: ['endurance'],
    author: 'CyclingHub AI',
    duration_seconds: 1680,
    normalized_power_pct: 0.63,
    blocks: [
      { type: 'Warmup', duration: 600, powerLow: 0.5, powerHigh: 0.72 },
      { type: 'SteadyState', duration: 600, power: 0.72 },
      { type: 'Cooldown', duration: 480, powerLow: 0.6, powerHigh: 0.45 },
    ],
    raw_zwo_file: '',
  });
  assert.equal(healedEasy.healed, true, 'Legacy 28m dropped 120m custom ride must auto-heal');
  assert.equal(healedEasy.workout.duration_seconds, 7200, 'Healed 120m custom ride must restore full 7200s');

  const sunsunPlan = enrichPlanWithCoachNotes(
    generateRacePlan({
      input: {
        goalMode: 'race',
        targetLimiter: 'threshold',
        raceName: '经典长爬坡赛',
        raceDate: '2027-02-23',
        raceType: 'climb',
        distanceKm: 35,
        elevationM: 1150,
        weeklyHours: 17.5,
        availableDays: [1, 2, 3, 5, 6],
        strengthDays: [2, 3, 5],
        weekendHardRide: false,
        weightKg: 75,
        ftp: 275,
        startDate: '2026-12-29',
        coachNotes:
          '本周降量；周一、周二已骑完；周三休息或极轻恢复；周四、周日休息；周五短VO2 60–75分钟，高质量段≤12分钟，疲劳明显则顺延；周六轻松骑≤2小时；强度课至少间隔48小时；近期负荷偏高',
      },
      catalog: [repeatFixtureWorkout],
      gender: 'M',
      coachMemory: {
        workSchedule: 'flexible',
        outdoorStyle: 'structured_everywhere',
        taperPreference: 'keep_sharpness',
        minHardIntervalHours: 48,
        strengthDays: [4],
        allowTwoRidesPerDay: true,
        cycleSensitive: false,
        customNotes: '30分钟左右慢慢热身',
        updatedAt: '2026-12-29T08:49:11.882Z',
      },
    }),
    { ftp: 275 }
  );
  assert.equal(sunsunPlan.days[0].dayType, 'rest', 'Tuesday start day marked 已骑完 must be rest');
  assert.equal(sunsunPlan.days[1].dayType, 'easy', 'Wednesday 极轻恢复 must be easy');
  const sunFri = sunsunPlan.days[3];
  assert.equal(sunFri.workout?.category, 'vo2max', 'Friday 短VO2 directive must schedule VO2max workout');
  const friHighSec = expandBlocks(sunFri.workout!.blocks)
    .filter((b) => getBlockPower(b) >= 1.05)
    .reduce((s, b) => s + b.duration, 0);
  assert.ok(friHighSec <= 720, `Friday high-intensity work must honor <=12m cap, got ${friHighSec}s`);
  assert.equal(sunsunPlan.days[4].dayType, 'easy', 'Saturday 轻松骑≤2小时 must stay easy');
  assert.ok((sunsunPlan.days[4].workout?.duration_seconds || 0) <= 7200, 'Saturday 轻松骑 must be <=2h');
  assert.equal(sunsunPlan.days[7].dayType, 'easy', 'Week 2 Tuesday immediately after Week 1 Monday quality must be easy recovery');
}

// 38. Natural-Language Multi-Week Stimulus Revision ("我想要更多的vo2max" on Wuling 109km/2930m + Wed 3h Override)
{
  const globalVo2 = parseFeedbackStimulusEmphasis('我想要更多的vo2max');
  assert.ok(globalVo2 && globalVo2.emphasis === 'vo2max' && globalVo2.isGlobal === true, 'Global VO2max revision must parse as isGlobal=true');
  const singleDayVo2 = parseFeedbackStimulusEmphasis('把这周六换成 vo2max');
  assert.ok(singleDayVo2 && singleDayVo2.emphasis === 'vo2max' && singleDayVo2.isGlobal === false, 'Single-day VO2max revision must parse as isGlobal=false');
  const wedRuleOnly = parseFeedbackStimulusEmphasis('每周三排 3 小时长坡');
  assert.equal(wedRuleOnly, null, 'Fixed weekday duration rule must not hijack global stimulus emphasis');

  const wulingVo2Plan = generateRacePlan({
    input: {
      goalMode: 'race',
      targetLimiter: 'sprint',
      raceName: '合歡山（西進武嶺）',
      raceDate: '2027-02-08',
      raceType: 'gran_fondo',
      distanceKm: 109,
      elevationM: 2930,
      weeklyHours: 14,
      availableDays: [1, 2, 3, 4, 5, 6, 7],
      strengthDays: [1, 3],
      weekendHardRide: true,
      stimulusEmphasis: 'vo2max',
      weightKg: 50,
      ftp: 210,
      startDate: '2026-12-29',
      weekdayOverrides: {
        3: { durationMin: 180, focus: 'climbing', label: '周三 3h 户外爬坡耐力' },
      },
    },
    catalog: [repeatFixtureWorkout],
    gender: 'F',
  });

  // Every non-Taper week (W1..W5, including Deload W4 and focused W3!) must visibly contain progressive VO2max workouts
  for (let w = 1; w <= 5; w++) {
    const wDays = wulingVo2Plan.days.filter((d) => d.weekIndex === w);
    const vo2Count = wDays.filter((d) => d.workout?.category === 'vo2max' || d.workout?.tags?.includes('vo2max')).length;
    assert.ok(vo2Count >= (w === 4 ? 1 : 2), `Week ${w} of VO2max-emphasized Wuling plan must have VO2max sessions, got ${vo2Count}`);
    const wed = wDays.find((d) => d.weekday === 3)!;
    assert.equal(wed.workout?.duration_seconds, 10800, `Week ${w} Wednesday 3h override must remain intact`);
  }
}

// 39. 50-Case E2E Regression: FreeRide Zero-Power Guard, "每周一共" Ambiguity Guard & Today Coach Target Duration Floor
{
  assert.equal(
    getBlockPower({ type: 'FreeRide', duration: 300 }),
    0.58,
    'FreeRide blocks without explicit power must default to 0.58 FTP (never 0W hole!)'
  );
  const dirs = parseCoachNoteDirectives({
    coachNotes: '工作日出差休息，仅周六和周日背靠背连练，每周一共 5.5 小时',
    startWeekday: 2,
  });
  assert.equal(
    dirs.week1ByWeekday.size,
    0,
    'Multi-week strategy notes without Week-1 markers or with "每周一共" must never create spurious Week-1 day overrides'
  );

  const paddedMicro = sanitizeAiCustomWorkout(
    {
      name: '高踏频 VO2 微间歇｜6×30/15s @118%',
      category: 'vo2max',
      blocks: [
        { type: 'Warmup', durationMin: 8, powerLowPct: 50, powerHighPct: 70 },
        { type: 'IntervalsT', repeat: 6, onSec: 30, offSec: 15, onPowerPct: 118, offPowerPct: 54, cadence: 98 },
        { type: 'Cooldown', durationMin: 6, powerLowPct: 60, powerHighPct: 45 },
      ],
    },
    { targetDurationMin: 60 }
  )!;
  assert.ok(
    paddedMicro.duration_seconds >= 3060,
    `60m requested custom micro-interval workout must scale to >=51m (got ${paddedMicro.duration_seconds}s), never 18.5m!`
  );
}

// 40. 50-Case E2E Regression: 3-Day Consecutive Hard WeekdayOverrides Breaker & Strict Weekday Duration Cap
{
  const tripleOverridePlan = generateRacePlan({
    input: {
      goalMode: 'race',
      raceName: '三连长骑熔断测试',
      raceDate: '2027-02-08',
      raceType: 'climb',
      distanceKm: 40,
      elevationM: 1200,
      weeklyHours: 14,
      availableDays: [1, 2, 3, 4, 5, 6, 7],
      strengthDays: [],
      weekendHardRide: true,
      allowBackToBack: true,
      weightKg: 66,
      ftp: 240,
      startDate: '2026-12-29',
      coachNotes: '工作日单次 ≤60m',
      weekdayOverrides: {
        5: { durationMin: 180, focus: 'climbing', label: '周五3h' },
        6: { durationMin: 180, focus: 'climbing', label: '周六3h' },
        7: { durationMin: 180, focus: 'climbing', label: '周日3h' },
      },
    },
    catalog: [repeatFixtureWorkout],
    gender: 'M',
  });

  const isHardDay = (idx: number) => {
    const x = tripleOverridePlan.days[idx];
    return Boolean(
      x &&
        x.stimulusTag !== 'race_day' &&
        (x.dayType === 'quality' || x.dayType === 'long' || (x.workout?.duration_seconds || 0) >= 8400)
    );
  };
  for (let i = 2; i < tripleOverridePlan.days.length; i++) {
    assert.ok(
      !(isHardDay(i - 2) && isHardDay(i - 1) && isHardDay(i)),
      `3rd consecutive hard weekdayOverride must automatically soften into recovery! Streak at ${tripleOverridePlan.days[i].date}`
    );
  }
  const nonOverrideWeekdays = tripleOverridePlan.days.filter(
    (d) => d.weekday <= 4 && d.workout && !d.stimulusTag.startsWith('weekday_override_')
  );
  for (const d of nonOverrideWeekdays) {
    assert.ok(
      d.workout!.duration_seconds <= 3900,
      `Weekday <=60m cap must hold across all non-override Mon-Thu days, got ${d.workout!.duration_seconds}s on ${d.date}`
    );
  }
}

// 41. 90-Day Rider Habit Analyzer & Personalized Weekday-vs-Weekend Volume Distribution ("周中2h / 周末7-10h" vs sunsun "周中主力 / 周末~1h")
{
  const addDaysUtc = (ymd: string, delta: number) => {
    const [y, m, d] = ymd.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    dt.setUTCDate(dt.getUTCDate() + delta);
    return dt.toISOString().slice(0, 10);
  };
  const isoWdUtc = (ymd: string) => {
    const [y, m, d] = ymd.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d)).getUTCDay() || 7;
  };
  const mkHistRide = (date: string, min: number, isQ = false) => ({
    ...sampleActivity,
    id: `hab_${date}_${min}`,
    date,
    movingSec: min * 60,
    tss: Math.round((min / 60) * (isQ ? 75 : 54)),
    workKj: Math.round(min * 10),
    countsAsQuality: isQ,
    workBlocks: [],
  });
  const refNowMs = Date.UTC(2026, 11, 29, 12, 0, 0);

  // A) Dual-weekend long rider: ~2h Tue-Fri, 3.8h-5h Sat + Sun (7.5-9.5h weekend total)
  const dualWkndRides = [];
  for (let d = -84; d <= -1; d++) {
    const ymd = addDaysUtc('2026-12-29', d);
    const wd = isoWdUtc(ymd);
    if (wd >= 2 && wd <= 5) dualWkndRides.push(mkHistRide(ymd, 120, wd === 2 || wd === 4));
    if (wd === 6) dualWkndRides.push(mkHistRide(ymd, 240));
    if (wd === 7) dualWkndRides.push(mkHistRide(ymd, 260));
  }
  const dualAudit = buildLast30DaysAudit(dualWkndRides, 210, 50, refNowMs);
  assert.ok(dualAudit.habitProfile, 'Must infer habitProfile from 90d ride history');
  assert.equal(dualAudit.habitProfile!.archetype, 'dual_weekend_block');
  assert.equal(dualAudit.habitProfile!.dualLongWeekendHabit, true);
  assert.deepEqual(dualAudit.habitProfile!.inferredAvailableDays, [2, 3, 4, 5, 6, 7]);

  const dualPlan = generateRacePlan({
    input: {
      goalMode: 'race',
      raceName: '西進武嶺',
      raceDate: '2027-02-08',
      raceType: 'gran_fondo',
      distanceKm: 109,
      elevationM: 2930,
      weeklyHours: dualAudit.habitProfile!.typicalWeeklyHours,
      availableDays: dualAudit.habitProfile!.inferredAvailableDays,
      strengthDays: [1],
      weekendHardRide: false,
      weightKg: 50,
      ftp: 210,
      startDate: '2026-12-29',
    },
    catalog: [repeatFixtureWorkout],
    gender: 'F',
    audit: dualAudit,
  });
  const dualW2 = dualPlan.days.filter((x) => x.weekIndex === 2);
  const dualW2QualCount = dualW2.filter((x) => x.dayType === 'quality').length;
  const dualW2WeekendHours =
    dualW2.filter((x) => x.weekday >= 6 && x.workout).reduce((s, x) => s + x.workout!.duration_seconds, 0) / 3600;
  assert.equal(dualW2QualCount, 2, `Dual-weekend rider W2 must pack 2 spaced weekday quality rides (Tue & Thu), got ${dualW2QualCount}`);
  assert.ok(dualW2WeekendHours >= 7.0, `Dual-weekend rider W2 Sat+Sun must total >=7.0h, got ${dualW2WeekendHours.toFixed(1)}h`);

  // B) Weekday-heavy rider (sunsun archetype): Mon 200m, Tue 145m, Wed 140m, Fri 95m, Sat 60m
  const wkdayHeavyRides = [];
  for (let d = -84; d <= -1; d++) {
    const ymd = addDaysUtc('2026-12-29', d);
    const wd = isoWdUtc(ymd);
    if (wd === 1) wkdayHeavyRides.push(mkHistRide(ymd, 200));
    if (wd === 2) wkdayHeavyRides.push(mkHistRide(ymd, 145, true));
    if (wd === 3) wkdayHeavyRides.push(mkHistRide(ymd, 140));
    if (wd === 5) wkdayHeavyRides.push(mkHistRide(ymd, 95, true));
    if (wd === 6) wkdayHeavyRides.push(mkHistRide(ymd, 60));
  }
  const wkdayAudit = buildLast30DaysAudit(wkdayHeavyRides, 275, 75, refNowMs);
  assert.equal(wkdayAudit.habitProfile?.archetype, 'weekday_heavy');
  assert.deepEqual(wkdayAudit.habitProfile?.inferredAvailableDays, [1, 2, 3, 5, 6]);
  assert.equal(wkdayAudit.habitProfile?.primaryLongDayWeekday, 1);

  const wkdayPlan = generateRacePlan({
    input: {
      goalMode: 'race',
      raceName: '长爬坡赛',
      raceDate: '2027-02-23',
      raceType: 'climb',
      distanceKm: 35,
      elevationM: 1150,
      weeklyHours: wkdayAudit.habitProfile!.typicalWeeklyHours,
      availableDays: wkdayAudit.habitProfile!.inferredAvailableDays,
      strengthDays: [4],
      weekendHardRide: false,
      weightKg: 75,
      ftp: 275,
      startDate: '2026-12-29',
    },
    catalog: [repeatFixtureWorkout],
    gender: 'M',
    audit: wkdayAudit,
  });
  const wkdayW2 = wkdayPlan.days.filter((x) => x.weekIndex === 2);
  const monSec = wkdayW2.find((x) => x.weekday === 1)?.workout?.duration_seconds || 0;
  const satSec = wkdayW2.find((x) => x.weekday === 6)?.workout?.duration_seconds || 0;
  assert.ok(monSec >= 9600, `Weekday-heavy rider Monday must host primary long ride (>=160m), got ${monSec / 60}m`);
  assert.ok(satSec <= 6000, `Weekday-heavy rider Saturday must stay compact (<=100m, never 5h!), got ${satSec / 60}m`);
}

// 42. No-Power HR/GPS .FIT + .FIT.GZ Decompression + Granular FitSkipError & Pro Checkout Prefix Regression
await (async () => {
  const fitCrc16 = (bytes: Uint8Array): number => {
    const tbl = [
      0x0000, 0xcc01, 0xd801, 0x1400, 0xf001, 0x3c00, 0x2800, 0xe401,
      0xa001, 0x6c00, 0x7800, 0xb401, 0x5000, 0x9c01, 0x8801, 0x4400,
    ];
    let crc = 0;
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i];
      let tmp = tbl[crc & 0xf];
      crc = ((crc >> 4) & 0x0fff) ^ tmp ^ tbl[b & 0xf];
      tmp = tbl[crc & 0xf];
      crc = ((crc >> 4) & 0x0fff) ^ tmp ^ tbl[(b >> 4) & 0xf];
    }
    return crc;
  };

  const pushU16 = (arr: number[], v: number) => arr.push(v & 0xff, (v >> 8) & 0xff);
  const pushU32 = (arr: number[], v: number) =>
    arr.push(v & 0xff, (v >> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);

  const buildSyntheticActivityFit = (opts: {
    sport: number; // 2 = cycling, 1 = running
    recordCount: number;
    watts: number;
    hr: number;
  }): Buffer => {
    const data: number[] = [];
    const baseFitTs = Math.floor(Date.parse('2026-12-29T01:00:00Z') / 1000) - 631065600;

    // file_id (global 0, local 0): type=4 (activity)
    data.push(0x40, 0x00, 0x00, 0x00, 0x00, 0x02, 0, 1, 0x00, 4, 4, 0x86);
    data.push(0x00, 4);
    pushU32(data, baseFitTs);

    // session (global 18, local 1): start_time(2,u32), total_timer_time(8,u32,ms), total_distance(9,u32,cm), total_calories(11,u16), sport(5,enum)
    data.push(
      0x41, 0x00, 0x00, 18, 0x00, 0x05,
      2, 4, 0x86,
      8, 4, 0x86,
      9, 4, 0x86,
      11, 2, 0x84,
      5, 1, 0x00
    );
    data.push(0x01);
    pushU32(data, baseFitTs);
    pushU32(data, Math.max(1, opts.recordCount) * 1000);
    pushU32(data, opts.recordCount * 800); // 8 m/s = 28.8 km/h (scale 100 in FIT)
    pushU16(data, 480);
    data.push(opts.sport & 0xff);

    // record (global 20, local 2): timestamp(253,u32), heart_rate(3,u8), cadence(4,u8), distance(5,u32,cm), power(7,u16), altitude(2,u16,scale5+500m)
    data.push(
      0x42, 0x00, 0x00, 20, 0x00, 0x06,
      253, 4, 0x86,
      3, 1, 0x02,
      4, 1, 0x02,
      5, 4, 0x86,
      7, 2, 0x84,
      2, 2, 0x84
    );
    for (let i = 0; i < opts.recordCount; i++) {
      data.push(0x02);
      pushU32(data, baseFitTs + i);
      data.push(opts.hr & 0xff);
      data.push(86);
      pushU32(data, (i + 1) * 800);
      pushU16(data, opts.watts);
      pushU16(data, (120 + (i % 15) + 500) * 5);
    }

    const dataBytes = new Uint8Array(data);
    const header = new Uint8Array(14);
    header[0] = 14;
    header[1] = 0x20;
    header[2] = 0x7d;
    header[3] = 0x08;
    header[4] = dataBytes.length & 0xff;
    header[5] = (dataBytes.length >> 8) & 0xff;
    header[6] = (dataBytes.length >>> 16) & 0xff;
    header[7] = (dataBytes.length >>> 24) & 0xff;
    header[8] = 0x2e;
    header[9] = 0x46;
    header[10] = 0x49;
    header[11] = 0x54;
    const hCrc = fitCrc16(header.subarray(0, 12));
    header[12] = hCrc & 0xff;
    header[13] = (hCrc >> 8) & 0xff;

    const full = new Uint8Array(14 + dataBytes.length + 2);
    full.set(header, 0);
    full.set(dataBytes, 14);
    const tCrc = fitCrc16(full.subarray(0, 14 + dataBytes.length));
    full[full.length - 2] = tCrc & 0xff;
    full[full.length - 1] = (tCrc >> 8) & 0xff;
    return Buffer.from(full);
  };

  // A) No-power HR+GPS cycling FIT must succeed cleanly without throwing fit_parse!
  const noPowerBuf = buildSyntheticActivityFit({ sport: 2, recordCount: 60, watts: 0, hr: 146 });
  const parsedNoPower = await parseFitActivityBuffer(noPowerBuf, {
    filename: '21506680030_Commute_Ride.fit',
    ftp: 230,
  });
  assert.equal(parsedNoPower.name, '21506680030_Commute_Ride');
  assert.equal(parsedNoPower.date, '2026-12-29');
  assert.equal(parsedNoPower.avgWatts, 0);
  assert.equal(parsedNoPower.npWatts, 0);
  assert.equal(parsedNoPower.avgHr, 146);
  assert.ok(parsedNoPower.tss > 0, 'HR-only ride should estimate positive aerobic TSS');
  assert.ok(parsedNoPower.workKj > 0, 'HR-only ride should carry calorie-derived workKj for nutrition');
  assert.deepEqual(parsedNoPower.cpWindows, {});
  assert.equal(parsedNoPower.zoneSeconds?.Z1, 0, 'No-power ride must not fake Z1 power seconds');
  assert.ok((parsedNoPower.streamPreview?.length || 0) >= 24, 'Should preserve HR/altitude stream preview');
  assert.equal(parsedNoPower.streamPreview?.[0]?.hr, 146);

  // B) Gzipped .fit.gz (Strava bulk export format) must transparently gunzip & match exact fitSha256!
  const gzBuf = zlib.gzipSync(noPowerBuf);
  const parsedGz = await parseFitActivityBuffer(gzBuf, {
    filename: '21506680030_Commute_Ride.fit.gz',
    ftp: 230,
  });
  assert.equal(parsedGz.name, '21506680030_Commute_Ride');
  assert.equal(parsedGz.fitSha256, parsedNoPower.fitSha256, '.fit.gz must deduplicate identically with .fit');
  assert.equal(parsedGz.id, parsedNoPower.id);

  // C) ZIP containing .fit.gz entry must extract & gunzip cleanly
  const buildSimpleStoredZip = (name: string, payload: Buffer): Uint8Array => {
    const nameBuf = Buffer.from(name, 'utf-8');
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0, 8);
    lh.writeUInt32LE(payload.length, 18);
    lh.writeUInt32LE(payload.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0, 10);
    ch.writeUInt32LE(payload.length, 20);
    ch.writeUInt32LE(payload.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(0, 42);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(1, 8);
    eocd.writeUInt16LE(1, 10);
    eocd.writeUInt32LE(ch.length + nameBuf.length, 12);
    eocd.writeUInt32LE(lh.length + nameBuf.length + payload.length, 16);
    return new Uint8Array(Buffer.concat([lh, nameBuf, payload, ch, nameBuf, eocd]));
  };
  const zipWithGz = buildSimpleStoredZip('activities/99887766.fit.gz', gzBuf);
  const extractedGzZip = await extractFitFilesFromZip(zipWithGz);
  assert.equal(extractedGzZip.files.length, 1);
  assert.equal(extractedGzZip.files[0].name, '99887766.fit');
  const parsedFromZipGz = await parseFitActivityBuffer(Buffer.from(extractedGzZip.files[0].bytes), {
    filename: extractedGzZip.files[0].name,
    ftp: 230,
  });
  assert.equal(parsedFromZipGz.fitSha256, parsedNoPower.fitSha256);

  // D) Non-activity (workout .fit), <10s fragment, and running .fit throw FitSkipError & classify outside fit_parse!
  const workoutFitBuf = Buffer.from(buildFitWorkoutBytes(repeatFixtureWorkout, 240));
  await assert.rejects(
    () => parseFitActivityBuffer(workoutFitBuf, { filename: 'workout.fit', ftp: 240 }),
    (err: unknown) => {
      assert.ok(err instanceof FitSkipError);
      assert.equal(err.code, 'fit_non_activity');
      assert.equal(classifyErrorCategory(err), 'fit_non_activity');
      assert.equal(classifyClientError(err), 'fit_non_activity');
      return true;
    }
  );

  const shortFragBuf = buildSyntheticActivityFit({ sport: 2, recordCount: 5, watts: 180, hr: 130 });
  await assert.rejects(
    () => parseFitActivityBuffer(shortFragBuf, { filename: 'accidental_start.fit', ftp: 240 }),
    (err: unknown) => {
      assert.ok(err instanceof FitSkipError);
      assert.equal(err.code, 'fit_too_short');
      assert.equal(classifyErrorCategory(err), 'fit_too_short');
      assert.equal(classifyClientError(err), 'fit_too_short');
      return true;
    }
  );

  const runFitBuf = buildSyntheticActivityFit({ sport: 1, recordCount: 45, watts: 0, hr: 158 });
  await assert.rejects(
    () => parseFitActivityBuffer(runFitBuf, { filename: 'morning_run.fit', ftp: 240 }),
    (err: unknown) => {
      assert.ok(err instanceof FitSkipError);
      assert.equal(err.code, 'fit_non_cycling');
      assert.equal(classifyErrorCategory(err), 'fit_non_cycling');
      assert.equal(classifyClientError(err), 'fit_non_cycling');
      return true;
    }
  );

  // E) Pro SKU defaults & redeem code prefixes match redeemStore MEMBERSHIP_SKUS
  assert.equal(resolveDefaultProSku('free', 'radar_banner'), 'pro_race');
  assert.equal(getPlanCodePrefix('pro_race'), 'CHR');
  assert.equal(getPlanCodePrefix('pro_month'), 'CHM');
  assert.equal(getPlanCodePrefix('pro_quarter'), 'CHQ');
  assert.equal(getPlanCodePrefix('pro_year'), 'CHY');
  const estHrOnly = estimateNoPowerLoad({ movingSec: 3600, avgHr: 145, totalCalories: null });
  assert.ok(estHrOnly.tss >= 50 && estHrOnly.tss <= 95);
})();

// 43. Strava 10/10 Capacity Athlete Counter & Intervals.icu sportSettings.ftp Extraction Regression
{
  // Intervals.icu v1 stores cycling FTP inside sportSettings[{ types: ['Ride', ...], ftp }] with top-level ftp=null
  assert.equal(
    extractIcuProfileFtp({
      id: 'i12345',
      ftp: null,
      sportSettings: [
        { types: ['Run'], ftp: 310 },
        { types: ['Ride', 'VirtualRide'], ftp: 248 },
      ],
    }),
    248
  );
  assert.equal(
    extractIcuProfileFtp({
      id: 'i67890',
      ftp: null,
      sportSettings: [{ types: ['VirtualRide'], indoor_ftp: 225 }],
    }),
    225
  );
  assert.equal(extractIcuProfileFtp({ id: 'i999', ftp: 265 }), 265);
  assert.equal(extractIcuProfileFtp({ id: 'i000', ftp: null, sportSettings: [] }), undefined);

  const prevDataDir = process.env.DATA_DIR;
  const capDir = path.join(tmpDir, 'strava-cap-store');
  process.env.DATA_DIR = capDir;
  resetMultiUserDbCache();
  try {
    assert.equal(countConnectedStravaAthletes(), 0);
    const u1 = findOrCreateOAuthUser({ provider: 'strava', athleteId: 's_1001', nickname: 'R1' });
    saveConnectionTokens(u1.user.id, 'strava', { accessToken: 'tok1', athleteId: 's_1001', athleteName: 'R1' });
    const u2 = findOrCreateOAuthUser({ provider: 'strava', athleteId: 's_1002', nickname: 'R2' });
    saveConnectionTokens(u2.user.id, 'strava', { accessToken: 'tok2', athleteId: 's_1002', athleteName: 'R2' });
    assert.equal(countConnectedStravaAthletes(), 2);
  } finally {
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
    resetMultiUserDbCache();
  }
}

// 44. Sports-Science Dynamic Adjustment Alert Guardrails (no cross-week / stale / normal-48h false positives + indoor venue labeling)
{
  const mkPlanQualityDay = (date: string, title = '爬坡 Rønnestad 30/15s 高摄氧建量', category = 'vo2max', np = 0.88): any => ({
    date,
    weekday: 6,
    weekIndex: 1,
    phase: 'Capacity',
    dayType: 'quality',
    title,
    purpose: '测试质量课',
    stimulusTag: 'vo2',
    workoutId: 'w_test',
    workout: {
      id: 'w_test',
      name: title,
      description: '',
      category,
      source: 'CyclingHub',
      sportType: 'bike',
      tags: [category],
      author: 'test',
      duration_seconds: 3600,
      normalized_power_pct: np,
      blocks: [],
      raw_zwo_file: '',
    },
    nutrition: plan.days[0].nutrition,
  });

  // 44a. Exact reported production bug: 2026-12-27 (Sun) 4h Zwift ride vs 2027-01-02 (Sat) VO2max (6 days apart & cross-week!) -> MUST be null
  const zwift4hSun: ActivityRecord = {
    ...sampleActivity,
    id: 'strava_zwift_4h',
    name: 'Zwift - Intervals icu: 弹性：户外长骑 / 室内4h长距离耐力+后程甜区 3×12分｜4小时',
    date: '2026-12-27',
    sportType: 'VirtualRide',
    originProvider: 'icu_zwift',
    movingSec: 14495,
    tss: 197,
    intensityFactor: 0.7,
    workKj: 2066,
  };
  assert.equal(
    evaluateDynamicAdjustmentAlert({
      days: [mkPlanQualityDay('2027-01-02')],
      recentActivities: [zwift4hSun],
      referenceDate: '2026-12-30',
    }),
    null,
    '6 days apart & cross-week (Sun 12-27 -> Sat 01-02) MUST NEVER suggest cancelling Saturday quality session'
  );

  // 44b. Stale historical activity (months or weeks old) -> MUST be null
  assert.equal(
    evaluateDynamicAdjustmentAlert({
      days: [mkPlanQualityDay('2026-12-30')],
      recentActivities: [{ ...sampleActivity, id: 'old_feb', date: '2026-02-08', tss: 150 }],
      referenceDate: '2026-12-30',
    }),
    null,
    'Stale historical rides must never trigger dynamic adjustment'
  );

  // 44c. Normal ride with 48h recovery (Sun TSS 80 -> Tue quality, gapDays=2) -> MUST be null
  assert.equal(
    evaluateDynamicAdjustmentAlert({
      days: [mkPlanQualityDay('2026-12-29', '阈值 3×16m', 'threshold', 0.85)],
      recentActivities: [{ ...sampleActivity, id: 'sun_normal', date: '2026-12-27', movingSec: 4440, tss: 80, intensityFactor: 0.8 }],
      referenceDate: '2026-12-29',
    }),
    null,
    'Normal 80 TSS ride 48h earlier is standard healthy recovery and MUST NOT trigger'
  );

  // 44d. 72h recovery even after a 288 TSS monster ride (Tue 12-29 -> Fri 01-01, gapDays=3) -> MUST be null
  assert.equal(
    evaluateDynamicAdjustmentAlert({
      days: [mkPlanQualityDay('2027-01-01')],
      recentActivities: [{ ...sampleActivity, id: 'tue_epic', date: '2026-12-29', movingSec: 12408, tss: 288, intensityFactor: 0.91 }],
      referenceDate: '2026-12-30',
    }),
    null,
    '72h (3 days) after a single ride must NOT preemptively cancel quality session'
  );

  // 44e. True 24h back-to-back indoor Zwift ride (12-29 -> 12-30, gapDays=1) -> MUST trigger AND label as 室内骑行 (NEVER 外骑!)
  const b2bIndoor = evaluateDynamicAdjustmentAlert({
    days: [mkPlanQualityDay('2026-12-30', '冲刺峰值神经爆发', 'sprint', 0.82)],
    recentActivities: [{ ...zwift4hSun, id: 'zwift_yday', name: 'Zwift - 室内间歇', date: '2026-12-29', tss: 154, movingSec: 5400 }],
    referenceDate: '2026-12-30',
  });
  assert.ok(b2bIndoor !== null && b2bIndoor.reasonType === 'back_to_back' && b2bIndoor.gapDays === 1);
  assert.ok(b2bIndoor!.suggestedAction.includes('室内骑行'), `Expected 室内骑行 label, got: ${b2bIndoor!.suggestedAction}`);
  assert.ok(!b2bIndoor!.suggestedAction.includes('外骑'), 'Indoor ride must NEVER be mislabeled as 外骑');

  // 44f. Dismissed alert key stays suppressed
  assert.equal(
    evaluateDynamicAdjustmentAlert({
      days: [mkPlanQualityDay('2026-12-30', '冲刺峰值神经爆发', 'sprint', 0.82)],
      recentActivities: [{ ...zwift4hSun, id: 'zwift_yday', name: 'Zwift - 室内间歇', date: '2026-12-29', tss: 154, movingSec: 5400 }],
      referenceDate: '2026-12-30',
      dismissedAlertKeys: ['zwift_yday:2026-12-30'],
    }),
    null,
    'Dismissed dynamic adjustment alert key must stay suppressed'
  );

  // 44g. Heavy monster ride 48h protection (12-27 4h TSS 197 -> 12-29 Tue VO2max, gapDays=2) -> triggers heavy_load_48h
  const heavy48h = evaluateDynamicAdjustmentAlert({
    days: [mkPlanQualityDay('2026-12-29')],
    recentActivities: [zwift4hSun],
    referenceDate: '2026-12-29',
  });
  assert.ok(heavy48h !== null && heavy48h.reasonType === 'heavy_load_48h' && heavy48h.gapDays === 2);

  // 44h. Same ISO Mon–Sun week quality quota overflow (Mon + Wed done, Fri is 3rd quality within 2d) -> triggers weekly_quota
  const weekOverflow = evaluateDynamicAdjustmentAlert({
    days: [
      mkPlanQualityDay('2026-12-29', '周二阈值', 'threshold', 0.86),
      mkPlanQualityDay('2027-01-01', '周五VO2', 'vo2max', 0.89),
    ],
    recentActivities: [
      { ...sampleActivity, id: 'mon_q', date: '2026-12-28', tss: 95, movingSec: 4200, intensityFactor: 0.88 },
      { ...sampleActivity, id: 'wed_q', date: '2026-12-30', tss: 105, movingSec: 4500, intensityFactor: 0.89 },
    ],
    referenceDate: '2026-12-31',
  });
  assert.ok(weekOverflow !== null && weekOverflow.reasonType === 'weekly_quota', `Expected weekly_quota, got ${JSON.stringify(weekOverflow)}`);
}

// 45. P0 ICU Phase-2 Stream Enrichment Must NEVER Be Discarded for originProvider='fit_upload' + Incomplete-Stream Radar Guard
{
  const prevDir = process.env.DATA_DIR;
  const icuStreamDir = path.join(tmpDir, 'icu-fit-stream-store');
  process.env.DATA_DIR = icuStreamDir;
  resetMultiUserDbCache();
  try {
    const u = createUserAccount({ account: 'hua@example.com', accountKind: 'email', nickname: '花无缺测试' });
    // Phase 1: ICU summary saved with originProvider='fit_upload' (e.g. UPLOAD / IGPSPORT / MAGENE source in ICU) and empty cpWindows
    const phase1Summary: ActivityRecord = {
      ...sampleActivity,
      id: 'icu_i201455867',
      name: 'Afternoon 虚拟骑行',
      date: '2026-10-23',
      originProvider: 'fit_upload',
      movingSec: 5385,
      avgWatts: 166,
      npWatts: 228,
      cpWindows: {},
      workBlocks: [],
      streamPreview: undefined,
      zoneSeconds: undefined,
    };
    const rPhase1 = upsertRealActivities(u.id, [phase1Summary]);
    assert.equal(rPhase1.added, 1);

    // Phase 2: Same icu_ ID arrives with full 1Hz cpWindows + workBlocks + streamPreview
    const phase2Enriched: ActivityRecord = {
      ...phase1Summary,
      cpWindows: sampleActivity.cpWindows,
      workBlocks: sampleActivity.workBlocks,
      streamPreview: [{ t: 0, w: 180 }, { t: 60, w: 220 }],
      zoneSeconds: { Z1: 300, Z2: 2000, Z3: 1500, Z4: 1200, Z5: 385, Z6: 0, Z7: 0 },
    };
    const rPhase2 = upsertRealActivities(u.id, [phase2Enriched]);
    assert.equal(rPhase2.updated, 1, 'Phase-2 ICU stream enrichment MUST update existing fit_upload summary (never skip!)');
    assert.equal(rPhase2.skippedDuplicates, 0);

    const savedAct = getUserState(u.id).activities.find((a) => a.id === 'icu_i201455867')!;
    assert.ok(Object.keys(savedAct.cpWindows).length >= 5, 'Enriched cpWindows must be persisted');
    assert.ok((savedAct.streamPreview?.length || 0) >= 2, 'Enriched streamPreview must be persisted');

    // Re-running Phase 1 summary later MUST NOT wipe already-cached cpWindows or streamPreview
    const rPhase1Again = upsertRealActivities(u.id, [phase1Summary]);
    assert.equal(rPhase1Again.updated, 1);
    const afterResyncSummary = getUserState(u.id).activities.find((a) => a.id === 'icu_i201455867')!;
    assert.ok(Object.keys(afterResyncSummary.cpWindows).length >= 5, 'Summary resync must never clobber cached cpWindows');

    // Incomplete-stream radar guard: 1 easy 109W spin has cpWindows while unstreamed 20m+ rides have npWatts=228W
    const easyStreamedSpin: ActivityRecord = {
      ...phase1Summary,
      id: 'icu_easy_spin',
      date: '2026-10-24',
      movingSec: 2188,
      avgWatts: 109,
      npWatts: 132,
      cpWindows: {
        '5': { durationSec: 5, watts: 181, startSec: 0, endSec: 5, activityId: 'icu_easy_spin', activityDate: '2026-10-24', activityName: 'Easy' },
        '15': { durationSec: 15, watts: 175, startSec: 0, endSec: 15, activityId: 'icu_easy_spin', activityDate: '2026-10-24', activityName: 'Easy' },
        '30': { durationSec: 30, watts: 171, startSec: 0, endSec: 30, activityId: 'icu_easy_spin', activityDate: '2026-10-24', activityName: 'Easy' },
        '60': { durationSec: 60, watts: 166, startSec: 0, endSec: 60, activityId: 'icu_easy_spin', activityDate: '2026-10-24', activityName: 'Easy' },
        '300': { durationSec: 300, watts: 155, startSec: 0, endSec: 300, activityId: 'icu_easy_spin', activityDate: '2026-10-24', activityName: 'Easy' },
        '1200': { durationSec: 1200, watts: 147, startSec: 0, endSec: 1200, activityId: 'icu_easy_spin', activityDate: '2026-10-24', activityName: 'Easy' },
      },
    };
    const hexIncomplete = buildHexagonReport({
      profile: { ...profile, ftp: 220, weightKg: 55, gender: 'M' },
      activities: [easyStreamedSpin, phase1Summary],
      cohort: { gender: 'M', weightBand: '55-65', ageGroup: 'ALL', province: '全国' },
      empiricalPool: [],
      isPro: true,
    });
    const byKey = Object.fromEntries(hexIncomplete.dimensions.map((d) => [d.key, d]));
    assert.ok(byKey.vo2max.rawValue >= byKey.threshold.rawValue, `Incomplete streams must not produce VO2 (${byKey.vo2max.rawValue}) < Threshold (${byKey.threshold.rawValue})`);
    assert.ok(byKey.sprint.rawValue > byKey.anaerobic.rawValue, `Incomplete streams must not invert Sprint (${byKey.sprint.rawValue}) < Anaerobic (${byKey.anaerobic.rawValue})`);
    assert.equal(byKey.vo2max.confidence, 'low');
  } finally {
    if (prevDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDir;
    resetMultiUserDbCache();
  }
}

// 46. Intervals.icu Upstream Zwift/Garmin Direct-Sync Flag Detection
{
  const flagsOff = extractIcuUpstreamSyncFlags({
    id: 'i155914',
    zwift_sync_activities: false,
    icu_garmin_sync_activities: false,
  });
  assert.equal(flagsOff.zwiftDirectSync, false);
  assert.equal(flagsOff.garminDirectSync, false);

  const flagsOn = extractIcuUpstreamSyncFlags({
    id: 'i999999',
    zwift_sync_activities: true,
    icu_garmin_sync_activities: true,
  });
  assert.equal(flagsOn.zwiftDirectSync, true);
  assert.equal(flagsOn.garminDirectSync, true);

  const flagsEmpty = extractIcuUpstreamSyncFlags({ id: 'i0' });
  assert.equal(flagsEmpty.zwiftDirectSync, null);
  assert.equal(flagsEmpty.garminDirectSync, null);
}

// 47. Daily AI Coach Proactive Opening Hook, Meal Auto-Log Intent & Free/Pro Quota
{
  const today = '2026-12-30';
  const coachProfile: AthleteProfile = {
    id: 'u_coach_test',
    nickname: 'Alex',
    gender: 'M',
    ageGroup: '30-39',
    weightKg: 68,
    province: '浙江',
    ftp: 240,
    membership: 'free',
  };

  // Case C: Not yet synced (zh & en)
  const hookEmptyZh = buildCoachOpeningHook({
    activities: [],
    profile: coachProfile,
    icuConnected: false,
    stravaConnected: false,
    todayYmd: today,
    locale: 'zh',
  });
  assert.equal(hookEmptyZh.hookCase, 'not_synced');
  assert.equal(hookEmptyZh.chips.length, 3);
  assert.equal(hookEmptyZh.chips[0].action, 'navigate_connections');
  assert.equal(hookEmptyZh.chips[1].action, 'focus_meal');
  assert.equal(hookEmptyZh.chips[1].label, '记一下刚吃的饭');

  const hookEmptyEn = buildCoachOpeningHook({
    activities: [],
    profile: coachProfile,
    icuConnected: false,
    stravaConnected: false,
    todayYmd: today,
    locale: 'en',
  });
  assert.equal(hookEmptyEn.hookCase, 'not_synced');
  assert.equal(hookEmptyEn.chips[1].label, 'Log a meal');
  assert.ok(!/[\u4e00-\u9fa5]/.test(hookEmptyEn.message), 'English opening hook must contain zero Chinese chars');
  assert.ok(hookEmptyEn.chips.every((c) => !/[\u4e00-\u9fa5]/.test(c.label)));

  // Case A: Recent ride within 48h (zh & en)
  const recentRide: ActivityRecord = {
    ...sampleActivity,
    id: 'act_today',
    name: 'Morning Tempo Loop',
    date: '2026-12-30',
    movingSec: 3900,
    distanceKm: 42,
    npWatts: 218,
    workKj: 760,
    tss: 72,
    decouplingPct: 2.3,
    countsAsQuality: false,
    workBlocks: [],
  };
  const hookRecentZh = buildCoachOpeningHook({
    activities: [recentRide],
    profile: coachProfile,
    icuConnected: true,
    stravaConnected: false,
    todayYmd: today,
    locale: 'zh',
  });
  assert.equal(hookRecentZh.hookCase, 'recent_ride');
  assert.ok(hookRecentZh.message.includes('Morning Tempo Loop'));
  assert.ok(hookRecentZh.message.includes('NP 218W'));
  assert.ok(hookRecentZh.message.includes('2.3%'));
  assert.equal(hookRecentZh.chips.length, 4);
  assert.equal(hookRecentZh.chips[2].id, 'log_post_ride_meal');
  assert.equal(hookRecentZh.chips[2].label, '记一下刚吃的饭');
  assert.equal(hookRecentZh.chips[2].action, 'focus_meal');
  assert.equal(hookRecentZh.chips[3].id, 'log_today_strength');
  assert.equal(hookRecentZh.chips[3].label, '记一下力量训练');
  assert.equal(hookRecentZh.chips[3].action, 'focus_strength');
  assert.ok(Boolean(hookRecentZh.chips[3].strengthHint));

  const hookRecentEn = buildCoachOpeningHook({
    activities: [recentRide],
    profile: coachProfile,
    icuConnected: true,
    stravaConnected: false,
    todayYmd: today,
    locale: 'en',
  });
  assert.equal(hookRecentEn.hookCase, 'recent_ride');
  assert.ok(hookRecentEn.message.includes('NP 218W'));
  assert.ok(!/[\u4e00-\u9fa5]/.test(hookRecentEn.message));

  // Case B: Once the latest ride greeting has already been impressed on a prior visit,
  // re-entering falls through cleanly to the quiet daily check-in with CTL/ATL/TSB + calorie target.
  const sixRides: ActivityRecord[] = [2, 3, 5, 7, 10, 14].map((daysAgo, i) => ({
    ...recentRide,
    id: `act_hist_${i}`,
    date: new Date(Date.parse('2026-12-30T00:00:00Z') - daysAgo * 86_400_000).toISOString().slice(0, 10),
    tss: 85,
  }));
  const load = computeTrainingLoadMetrics(sixRides, today, 240);
  assert.equal(load.hasEnoughLoadHistory, true);
  assert.ok(load.ctl > 0 && load.atl > 0);
  const hookRestZh = buildCoachOpeningHook({
    activities: sixRides,
    nutritionToday: {
      date: today,
      budget: {
        date: today,
        goal: 'maintain',
        goalLabel: '维持平衡',
        dayType: 'rest',
        dayTypeLabel: '休息日',
        nonTrainingMidKcal: 2150,
        nonTrainingLowKcal: 2100,
        nonTrainingHighKcal: 2200,
        trainingKj: 0,
        movingSec: 0,
        workSource: '休息日',
        maintenanceLowKcal: 2100,
        maintenanceHighKcal: 2200,
        deltaKcal: 0,
        deficitExplanation: '',
        targetKcal: 2150,
        targetLowKcal: 2100,
        targetHighKcal: 2200,
        proteinTargetG: 120,
        proteinLowG: 110,
        proteinHighG: 130,
        fatTargetG: 65,
        fatLowG: 60,
        fatHighG: 70,
        carbTargetG: 260,
        carbLowG: 240,
        carbHighG: 280,
        carbGPerKg: 3.8,
        rideFuelCarbLowG: 0,
        rideFuelCarbHighG: 0,
        rideFuelTip: '',
        longRideRuleApplied: false,
      },
      meals: [],
      customFoods: [],
      consumed: { kcal: 0, carbG: 0, proteinG: 0, fatG: 0 },
      remaining: { kcal: 2150, carbG: 260, proteinG: 120, fatG: 65 },
      dayActivities: [],
    },
    profile: coachProfile,
    icuConnected: true,
    stravaConnected: false,
    todayYmd: today,
    locale: 'zh',
    lastImpressedRideId: 'act_hist_0',
  });
  assert.equal(hookRestZh.hookCase, 'rest_day');
  assert.equal(hookRestZh.hookSource, 'daily_checkin');
  assert.ok(hookRestZh.message.includes('TSB'));
  assert.ok(!hookRestZh.message.includes('2150'), 'Unlogged day must not push calorie target in quiet daily check-in');
  assert.equal(hookRestZh.chips.length, 5);
  assert.ok(hookRestZh.chips.some((c) => c.id === 'plan_on_bike_fuel' && c.label === '算车上补给'));
  assert.ok(hookRestZh.chips.some((c) => c.id === 'log_today_meal' && c.label === '记一下刚吃的饭' && c.action === 'focus_meal'));
  assert.ok(hookRestZh.chips.some((c) => c.id === 'log_today_strength' && c.label === '记一下力量训练' && c.action === 'focus_strength'));

  // Restrained anti-intrusion: hide strength chip once logged today; hide meal chip once >= 4 meals logged today
  const todayStrength = {
    id: 'str_today',
    date: today,
    durationMin: 40,
    name: 'Lower Body Strength',
    focus: 'lower_body' as const,
    feel: 'normal' as const,
    source: 'manual' as const,
  };
  const fourMeals = [0, 1, 2, 3].map((i) => ({
    id: `m_${i}`,
    date: today,
    slot: 'snack' as const,
    rawText: `Meal ${i}`,
    items: [],
    totalKcal: 400,
    carbG: 50,
    proteinG: 20,
    fatG: 12,
    createdAt: `${today}T12:00:00Z`,
  }));
  const hookRestWithStrength = buildCoachOpeningHook({
    activities: sixRides,
    strengthActivities: [todayStrength],
    profile: coachProfile,
    icuConnected: true,
    stravaConnected: false,
    todayYmd: today,
    locale: 'zh',
    lastImpressedRideId: 'act_hist_0',
  });
  assert.equal(hookRestWithStrength.chips.length, 4);
  assert.ok(!hookRestWithStrength.chips.some((c) => c.action === 'focus_strength'));
  assert.ok(hookRestWithStrength.chips.some((c) => c.id === 'log_today_meal'));

  const hookPostRideWithStrength = buildCoachOpeningHook({
    activities: [recentRide],
    strengthActivities: [todayStrength],
    profile: coachProfile,
    icuConnected: true,
    stravaConnected: false,
    todayYmd: today,
    locale: 'en',
  });
  assert.equal(hookPostRideWithStrength.chips.length, 3);
  assert.ok(!hookPostRideWithStrength.chips.some((c) => c.action === 'focus_strength'));
  assert.ok(hookPostRideWithStrength.chips.some((c) => c.id === 'log_post_ride_meal' && c.label === 'Log a meal'));

  const hookRestFourMeals = buildCoachOpeningHook({
    activities: sixRides,
    nutritionToday: {
      date: today,
      budget: {
        date: today,
        goal: 'maintain',
        goalLabel: '维持平衡',
        dayType: 'rest',
        dayTypeLabel: '休息日',
        nonTrainingMidKcal: 2150,
        nonTrainingLowKcal: 2100,
        nonTrainingHighKcal: 2200,
        trainingKj: 0,
        movingSec: 0,
        workSource: '休息日',
        maintenanceLowKcal: 2100,
        maintenanceHighKcal: 2200,
        deltaKcal: 0,
        deficitExplanation: '',
        targetKcal: 2150,
        targetLowKcal: 2100,
        targetHighKcal: 2200,
        proteinTargetG: 120,
        proteinLowG: 110,
        proteinHighG: 130,
        fatTargetG: 65,
        fatLowG: 60,
        fatHighG: 70,
        carbTargetG: 260,
        carbLowG: 240,
        carbHighG: 280,
        carbGPerKg: 3.8,
        rideFuelCarbLowG: 0,
        rideFuelCarbHighG: 0,
        rideFuelTip: '',
        longRideRuleApplied: false,
      },
      meals: fourMeals,
      customFoods: [],
      consumed: { kcal: 1600, carbG: 200, proteinG: 80, fatG: 48 },
      remaining: { kcal: 550, carbG: 60, proteinG: 40, fatG: 17 },
      dayActivities: [],
    },
    profile: coachProfile,
    icuConnected: true,
    stravaConnected: false,
    todayYmd: today,
    locale: 'zh',
    lastImpressedRideId: 'act_hist_0',
  });
  assert.equal(hookRestFourMeals.chips.length, 4);
  assert.ok(!hookRestFourMeals.chips.some((c) => c.action === 'focus_meal'));
  assert.ok(hookRestFourMeals.chips.some((c) => c.id === 'log_today_strength'));

  const hookRestBothDone = buildCoachOpeningHook({
    activities: sixRides,
    strengthActivities: [todayStrength],
    nutritionToday: {
      date: today,
      budget: {
        date: today,
        goal: 'maintain',
        goalLabel: '维持平衡',
        dayType: 'rest',
        dayTypeLabel: '休息日',
        nonTrainingMidKcal: 2150,
        nonTrainingLowKcal: 2100,
        nonTrainingHighKcal: 2200,
        trainingKj: 0,
        movingSec: 0,
        workSource: '休息日',
        maintenanceLowKcal: 2100,
        maintenanceHighKcal: 2200,
        deltaKcal: 0,
        deficitExplanation: '',
        targetKcal: 2150,
        targetLowKcal: 2100,
        targetHighKcal: 2200,
        proteinTargetG: 120,
        proteinLowG: 110,
        proteinHighG: 130,
        fatTargetG: 65,
        fatLowG: 60,
        fatHighG: 70,
        carbTargetG: 260,
        carbLowG: 240,
        carbHighG: 280,
        carbGPerKg: 3.8,
        rideFuelCarbLowG: 0,
        rideFuelCarbHighG: 0,
        rideFuelTip: '',
        longRideRuleApplied: false,
      },
      meals: fourMeals,
      customFoods: [],
      consumed: { kcal: 1600, carbG: 200, proteinG: 80, fatG: 48 },
      remaining: { kcal: 550, carbG: 60, proteinG: 40, fatG: 17 },
      dayActivities: [],
    },
    profile: coachProfile,
    icuConnected: true,
    stravaConnected: false,
    todayYmd: today,
    locale: 'zh',
    lastImpressedRideId: 'act_hist_0',
  });
  assert.equal(hookRestBothDone.chips.length, 3);
  assert.ok(!hookRestBothDone.chips.some((c) => c.action === 'focus_meal' || c.action === 'focus_strength'));

  // Follow-up hook must stay pure (3 follow-up chips, no injected meal/strength chips)
  const hookFollowUp = buildCoachOpeningHook({
    activities: sixRides,
    pendingFollowUp: {
      createdDate: '2026-12-29',
      targetDate: today,
      topic: 'soreness',
      eyebrowZh: '惦记昨天的状态',
      eyebrowEn: 'Following up',
      questionZh: '今天腿恢复得怎么样？',
      questionEn: 'How are the legs today?',
      chipsZh: ['松快多了', '还是酸', '今天没空'],
      chipsEn: ['Fresher', 'Still sore', 'No time'],
    },
    profile: coachProfile,
    icuConnected: true,
    stravaConnected: false,
    todayYmd: today,
    locale: 'zh',
  });
  assert.equal(hookFollowUp.hookSource, 'follow_up');
  assert.equal(hookFollowUp.chips.length, 3);
  assert.ok(!hookFollowUp.chips.some((c) => c.action === 'focus_meal' || c.action === 'focus_strength'));

  // 47b. Latest-ride post-ride greeting (no 48h cap), empty Strava stub filtering,
  // natural time wording (zh & en), and show-once-per-ride impression lifecycle.
  const nowFixedMs = Date.parse('2026-12-30T12:00:00Z');
  const stubRide: ActivityRecord = {
    ...recentRide,
    id: 'strava_stub_zero',
    name: 'Empty Strava Stub',
    date: '2026-12-30',
    originProvider: 'strava',
    isStravaDerived: true,
    startEpochSec: Math.round(nowFixedMs / 1000) - 600,
    movingSec: 0,
    distanceKm: 0,
    elevationM: 0,
    avgWatts: 0,
    npWatts: 0,
    workKj: 0,
    tss: 0,
  };
  assert.equal(isEmptyStubActivity(stubRide), true);
  assert.equal(isEmptyStubActivity(recentRide), false);

  // Stub-only array must fall back cleanly to not_synced (never show a 0m/0W greeting)
  const hookStubOnly = buildCoachOpeningHook({
    activities: [stubRide],
    profile: coachProfile,
    icuConnected: true,
    stravaConnected: true,
    todayYmd: today,
    locale: 'zh',
    nowMs: nowFixedMs,
  });
  assert.equal(hookStubOnly.hookCase, 'not_synced');

  // Today <6h ago (with timestamp) -> natural "刚完成" / "just wrapped up"
  const justNowRide: ActivityRecord = {
    ...recentRide,
    id: 'ride_just_now',
    name: 'Lunch Spin',
    date: '2026-12-30',
    startEpochSec: Math.round(nowFixedMs / 1000) - 2 * 3600,
  };
  const hJustZh = buildCoachOpeningHook({
    activities: [stubRide, justNowRide],
    profile: coachProfile,
    icuConnected: true,
    stravaConnected: true,
    todayYmd: today,
    locale: 'zh',
    nowMs: nowFixedMs,
  });
  assert.equal(hJustZh.hookCase, 'recent_ride');
  assert.equal(hJustZh.hookSource, 'post_ride');
  assert.equal(hJustZh.latestRide?.id, 'ride_just_now');
  assert.equal(hJustZh.postRideMeta?.timeBucket, 'just_now');
  assert.ok(hJustZh.message.startsWith('看到你刚完成了【Lunch Spin】'), `got: ${hJustZh.message}`);

  const hJustEn = buildCoachOpeningHook({
    activities: [stubRide, justNowRide],
    profile: coachProfile,
    icuConnected: true,
    stravaConnected: true,
    todayYmd: today,
    locale: 'en',
    nowMs: nowFixedMs,
  });
  assert.equal(hJustEn.postRideMeta?.timeBucket, 'just_now');
  assert.ok(hJustEn.message.startsWith('Saw you just wrapped up "Lunch Spin"'), `got: ${hJustEn.message}`);
  assert.ok(!/[\u4e00-\u9fa5]/.test(hJustEn.message));
  assert.ok(!/[\u4e00-\u9fa5]/.test(hJustEn.eyebrow));
  assert.ok(hJustEn.chips.every((c) => !/[\u4e00-\u9fa5]/.test(c.label)));

  // Today >6h ago -> MUST NOT falsely say "刚" / "just"
  const earlierTodayRide: ActivityRecord = {
    ...recentRide,
    id: 'ride_early',
    name: 'Dawn Base',
    date: '2026-12-30',
    startEpochSec: Math.round(nowFixedMs / 1000) - 8 * 3600,
  };
  const hEarlyZh = buildCoachOpeningHook({
    activities: [earlierTodayRide],
    profile: coachProfile,
    icuConnected: true,
    stravaConnected: false,
    todayYmd: today,
    locale: 'zh',
    nowMs: nowFixedMs,
  });
  assert.equal(hEarlyZh.postRideMeta?.timeBucket, 'earlier_today');
  assert.ok(hEarlyZh.message.startsWith('今天你完成了【Dawn Base】'), `got: ${hEarlyZh.message}`);
  assert.ok(!hEarlyZh.message.includes('刚'), `>6h ride must not say 刚: ${hEarlyZh.message}`);

  const hEarlyEn = buildCoachOpeningHook({
    activities: [earlierTodayRide],
    profile: coachProfile,
    icuConnected: true,
    stravaConnected: false,
    todayYmd: today,
    locale: 'en',
    nowMs: nowFixedMs,
  });
  assert.ok(hEarlyEn.message.startsWith('Earlier today you finished "Dawn Base"'), `got: ${hEarlyEn.message}`);
  assert.ok(!/\bjust\b/i.test(hEarlyEn.message));

  // Today WITHOUT startEpochSec -> honest earlier_today (never fake "刚")
  assert.equal(hookRecentZh.postRideMeta?.timeBucket, 'earlier_today');
  assert.ok(!hookRecentZh.message.includes('刚'));

  // Yesterday -> natural "昨天你完成了" / "Yesterday you completed"
  const yesterdayRide: ActivityRecord = {
    ...recentRide,
    id: 'ride_yday',
    name: 'Evening Sweet Spot',
    date: '2026-12-29',
    elevationM: 760,
    decouplingPct: null,
  };
  const hYdayZh = buildCoachOpeningHook({
    activities: [yesterdayRide],
    profile: coachProfile,
    icuConnected: true,
    stravaConnected: false,
    todayYmd: today,
    locale: 'zh',
    nowMs: nowFixedMs,
  });
  assert.equal(hYdayZh.postRideMeta?.timeBucket, 'yesterday');
  assert.equal(hYdayZh.postRideMeta?.daysSinceRide, 1);
  assert.ok(hYdayZh.message.startsWith('昨天你完成了【Evening Sweet Spot】'), `got: ${hYdayZh.message}`);
  assert.ok(hYdayZh.message.includes('760'), 'Elevation highlight should appear');
  assert.ok(!hYdayZh.message.includes('刚'));
  assert.ok(!hYdayZh.message.includes('今天'));

  const hYdayEn = buildCoachOpeningHook({
    activities: [yesterdayRide],
    profile: coachProfile,
    icuConnected: true,
    stravaConnected: false,
    todayYmd: today,
    locale: 'en',
    nowMs: nowFixedMs,
  });
  assert.ok(hYdayEn.message.startsWith('Yesterday you completed "Evening Sweet Spot"'), `got: ${hYdayEn.message}`);
  assert.ok(!/[\u4e00-\u9fa5]/.test(hYdayEn.message));

  // 2+ days ago (and 20+ days ago!) -> still triggers post-ride greeting with short date, zero fake "刚/昨天"
  const oldRide: ActivityRecord = {
    ...recentRide,
    id: 'ride_dec28',
    name: 'Sunday Coastal Ride',
    date: '2026-12-28',
    originProvider: 'fit_upload',
  };
  const hOldZh = buildCoachOpeningHook({
    activities: [oldRide],
    profile: coachProfile,
    icuConnected: false,
    stravaConnected: false,
    todayYmd: today,
    locale: 'zh',
    nowMs: nowFixedMs,
  });
  assert.equal(hOldZh.hookCase, 'recent_ride');
  assert.equal(hOldZh.postRideMeta?.timeBucket, 'older_date');
  assert.equal(hOldZh.postRideMeta?.daysSinceRide, 2);
  assert.ok(hOldZh.message.startsWith('最近一场（12月28日）你完成了【Sunday Coastal Ride】'), `got: ${hOldZh.message}`);
  assert.ok(!hOldZh.message.includes('刚'));
  assert.ok(!hOldZh.message.includes('昨天'));
  assert.ok(!hOldZh.message.includes('今天'));
  assert.equal(hOldZh.chips[1].label, '下一课怎么练');

  const hOldEn = buildCoachOpeningHook({
    activities: [oldRide],
    profile: coachProfile,
    icuConnected: false,
    stravaConnected: false,
    todayYmd: today,
    locale: 'en',
    nowMs: nowFixedMs,
  });
  assert.ok(hOldEn.message.startsWith('On your last ride (Dec 28), you completed "Sunday Coastal Ride"'), `got: ${hOldEn.message}`);
  assert.ok(!/\b(just|yesterday|today)\b/i.test(hOldEn.message));
  assert.ok(!/[\u4e00-\u9fa5]/.test(hOldEn.message));

  // Cross-year short date includes year
  const prevYearRide: ActivityRecord = { ...oldRide, id: 'ride_2025', date: '2025-12-28' };
  const hPrevYrZh = buildCoachOpeningHook({
    activities: [prevYearRide],
    profile: coachProfile,
    icuConnected: false,
    stravaConnected: false,
    todayYmd: today,
    locale: 'zh',
    nowMs: nowFixedMs,
  });
  assert.ok(hPrevYrZh.message.includes('2025年12月28日'), `got: ${hPrevYrZh.message}`);
  const hPrevYrEn = buildCoachOpeningHook({
    activities: [prevYearRide],
    profile: coachProfile,
    icuConnected: false,
    stravaConnected: false,
    todayYmd: today,
    locale: 'en',
    nowMs: nowFixedMs,
  });
  assert.ok(hPrevYrEn.message.includes('Dec 28, 2025'), `got: ${hPrevYrEn.message}`);

  // Impression lifecycle: first visit -> impressed -> reload disappears -> new ride reappears
  const memMap = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => memMap.get(k) ?? null,
    setItem: (k: string, v: string) => {
      memMap.set(k, v);
    },
  };
  assert.equal(getPostRideSeenKey('u_123'), 'cyclinghub:post_ride_seen:u_123');
  assert.equal(readLastImpressedRideId('u_123', mockStorage), null);
  assert.equal(shouldShowPostRideHook('ride_dec28', readLastImpressedRideId('u_123', mockStorage)), true);
  assert.equal(writeLastImpressedRideId('u_123', 'ride_dec28', mockStorage), true);
  assert.equal(memMap.get('cyclinghub:post_ride_seen:u_123'), 'ride_dec28');
  assert.equal(shouldShowPostRideHook('ride_dec28', readLastImpressedRideId('u_123', mockStorage)), false);
  // Multi-user isolation: another user still sees it
  assert.equal(shouldShowPostRideHook('ride_dec28', readLastImpressedRideId('u_other', mockStorage)), true);
  // Reload after impression hides post-ride greeting
  const hReloaded = buildCoachOpeningHook({
    activities: [oldRide],
    profile: coachProfile,
    icuConnected: true,
    stravaConnected: false,
    todayYmd: today,
    locale: 'zh',
    lastImpressedRideId: readLastImpressedRideId('u_123', mockStorage),
  });
  assert.equal(hReloaded.hookCase, 'rest_day');
  assert.equal(hReloaded.hookSource, 'daily_checkin');
  // New ride arrives -> automatically reappears!
  const hNewRide = buildCoachOpeningHook({
    activities: [oldRide, justNowRide],
    profile: coachProfile,
    icuConnected: true,
    stravaConnected: false,
    todayYmd: today,
    locale: 'zh',
    nowMs: nowFixedMs,
    lastImpressedRideId: readLastImpressedRideId('u_123', mockStorage),
  });
  assert.equal(hNewRide.hookCase, 'recent_ride');
  assert.equal(hNewRide.latestRide?.id, 'ride_just_now');

  // Meal intent detector (zh + en positives & strict question negatives)
  assert.equal(detectMealLogIntent('中午吃了一碗牛肉面加卤蛋和冰美式'), true);
  assert.equal(detectMealLogIntent('Post-ride: latte, 2 eggs on toast, banana'), true);
  assert.equal(detectMealLogIntent('早餐喝了牛奶吃了两个水煮蛋'), true);
  assert.equal(detectMealLogIntent('2 eggs, toast, banana'), true);
  assert.equal(detectMealLogIntent('晚上吃什么？'), false);
  assert.equal(detectMealLogIntent('练后怎么补碳？'), false);
  assert.equal(detectMealLogIntent('What should I eat for dinner?'), false);
  assert.equal(detectMealLogIntent('复盘我最近这场表现，哪段掉功了'), false);
  assert.equal(detectMealLogIntent('推荐一节轻松恢复课'), false);

  assert.equal(inferMealSlotFromText('中午吃了一碗牛肉面', 19), 'lunch');
  assert.equal(inferMealSlotFromText('Post-ride: banana and latte', 14), 'snack');
  assert.equal(inferMealSlotFromText('吃了个苹果', 8), 'breakfast');
  assert.equal(stripMealCommandWrapper('中午吃了一碗牛肉面加卤蛋'), '一碗牛肉面加卤蛋');

  // Quota enforcement & midnight reset
  const qFree0 = resolveCoachChatQuota(undefined, today, false);
  assert.equal(qFree0.limit, FREE_DAILY_COACH_TURNS);
  assert.equal(qFree0.remaining, 3);
  const qFree3 = resolveCoachChatQuota({ date: today, turnsUsedToday: 3, messages: [] }, today, false);
  assert.equal(qFree3.remaining, 0);
  const qFreeNextDay = resolveCoachChatQuota({ date: '2026-12-29', turnsUsedToday: 3, messages: [] }, today, false);
  assert.equal(qFreeNextDay.remaining, 3, 'Daily free quota must reset on a new date');
  const qPro = resolveCoachChatQuota({ date: today, turnsUsedToday: 5, messages: [] }, today, true);
  assert.equal(qPro.limit, PRO_DAILY_COACH_TURNS);
  assert.equal(qPro.remaining, 25);

  // Sanitization & deterministic meal/coach replies
  const safeItems = sanitizeMealItems(
    [{ name: 'Beef Noodles', portion: '1 bowl', kcal: 540, carbG: 68, proteinG: 26, fatG: 16 }],
    'en'
  );
  assert.equal(safeItems.length, 1);
  assert.equal(safeItems[0].kcal, 540);

  const detMealReply = buildDeterministicMealCoachReply({
    meal: {
      id: 'm1',
      date: today,
      slot: 'lunch',
      rawText: '牛肉面加卤蛋',
      items: safeItems,
      totalKcal: 620,
      carbG: 70,
      proteinG: 32,
      fatG: 18,
      createdAt: new Date().toISOString(),
    },
    dashboard: {
      date: today,
      budget: {
        date: today,
        goal: 'maintain',
        goalLabel: '维持平衡',
        dayType: 'easy',
        dayTypeLabel: '轻松骑',
        nonTrainingMidKcal: 2100,
        nonTrainingLowKcal: 2050,
        nonTrainingHighKcal: 2150,
        trainingKj: 760,
        movingSec: 3900,
        workSource: '骑行',
        maintenanceLowKcal: 2800,
        maintenanceHighKcal: 2900,
        deltaKcal: 0,
        deficitExplanation: '',
        targetKcal: 2860,
        targetLowKcal: 2800,
        targetHighKcal: 2900,
        proteinTargetG: 120,
        proteinLowG: 110,
        proteinHighG: 130,
        fatTargetG: 65,
        fatLowG: 60,
        fatHighG: 70,
        carbTargetG: 400,
        carbLowG: 380,
        carbHighG: 420,
        carbGPerKg: 5.8,
        rideFuelCarbLowG: 0,
        rideFuelCarbHighG: 0,
        rideFuelTip: '',
        longRideRuleApplied: false,
      },
      meals: [],
      customFoods: [],
      consumed: { kcal: 620, carbG: 70, proteinG: 32, fatG: 18 },
      remaining: { kcal: 2240, carbG: 330, proteinG: 88, fatG: 47 },
      dayActivities: [],
    },
    tomorrowWorkoutTitle: 'Threshold 3×12m',
    locale: 'zh',
  });
  assert.ok(detMealReply.includes('760') && detMealReply.includes('Threshold 3×12m'));

  const detReview = buildDeterministicCoachChatReply({
    message: '复盘这场表现',
    activities: [recentRide],
    ftp: 240,
    weightKg: 68,
    todayYmd: today,
    dashboard: null,
    locale: 'zh',
  });
  assert.equal(detReview.intent, 'ride_review');
  assert.ok(detReview.reply.includes('Morning Tempo Loop'));
}

// 48. Personal Recovery Capacity Calibration (High-CTL Endurance vs Base-Building Rider + Full 4-Block/HR Prompt)
{
  const today = '2026-12-30';
  const mkDay = (daysAgo: number) =>
    new Date(Date.parse('2026-12-30T00:00:00Z') - daysAgo * 86_400_000).toISOString().slice(0, 10);

  // High-capacity endurance rider: ~11h/wk, ~580 TSS/wk across 150 days, regular 3h weekend Z2 after quality
  const highCapActs: ActivityRecord[] = [];
  for (let d = 150; d >= 2; d--) {
    const mod = d % 7;
    if (mod === 0 || mod === 3) continue; // 2 rest days / week
    const isLong = mod === 1; // 3h endurance right after quality day (mod===2)!
    const isQuality = mod === 2 || mod === 5;
    highCapActs.push({
      ...sampleActivity,
      id: `hc_${d}`,
      name: isLong ? 'Weekend 3h Z2' : isQuality ? 'Threshold 4x10m' : 'Steady Z2',
      date: mkDay(d),
      movingSec: isLong ? 10800 : isQuality ? 4800 : 5400,
      tss: isLong ? 155 : isQuality ? 100 : 85,
      npWatts: isQuality ? 200 : 165,
      avgWatts: isQuality ? 185 : 160,
      avgHr: isQuality ? 166 : 142,
      countsAsQuality: isQuality,
      workBlocks: isQuality
        ? [
            { startSec: 600, endSec: 1500, durationSec: 900, avgWatts: 207, pctFtp: 100, avgHr: 168, kind: '阈值', score: 90, placement: 'fresh' },
            { startSec: 1800, endSec: 2700, durationSec: 900, avgWatts: 207, pctFtp: 100, avgHr: 171, kind: '阈值', score: 90, placement: 'mid' },
            { startSec: 3000, endSec: 3480, durationSec: 480, avgWatts: 207, pctFtp: 100, avgHr: 173, kind: '阈值', score: 85, placement: 'mid' },
            { startSec: 3780, endSec: 4260, durationSec: 480, avgWatts: 206, pctFtp: 100, avgHr: 174, kind: '阈值', score: 85, placement: 'late' },
          ]
        : [],
    });
  }
  // Today's threshold ride (103 TSS, 4 work blocks, avgHr recorded)
  highCapActs.push({
    ...sampleActivity,
    id: 'hc_today',
    name: 'Zwift - Intervals icu: 持续阈值',
    date: today,
    movingSec: 4860,
    tss: 103,
    npWatts: 183,
    avgWatts: 172,
    avgHr: 164,
    decouplingPct: null,
    countsAsQuality: true,
    workBlocks: [
      { startSec: 600, endSec: 1500, durationSec: 900, avgWatts: 207, pctFtp: 101, avgHr: 168, kind: '阈值', score: 90, placement: 'fresh' },
      { startSec: 1800, endSec: 2700, durationSec: 900, avgWatts: 207, pctFtp: 101, avgHr: 171, kind: '阈值', score: 90, placement: 'mid' },
      { startSec: 3000, endSec: 3480, durationSec: 480, avgWatts: 207, pctFtp: 101, avgHr: 173, kind: '阈值', score: 85, placement: 'mid' },
      { startSec: 3780, endSec: 4260, durationSec: 480, avgWatts: 206, pctFtp: 100, avgHr: 175, kind: '阈值', score: 85, placement: 'late' },
    ],
  });

  const highRec = computeRecoveryCapacityProfile(highCapActs, today, 205);
  assert.equal(highRec.recoveryTier, 'high', `Expected high recovery tier, got ${highRec.recoveryTier} (CTL=${highRec.load.ctl})`);
  assert.ok(highRec.readinessZone !== 'high_fatigue', `High-CTL rider at normal load must NOT be flagged high_fatigue, got ${highRec.readinessZone}`);
  assert.equal(highRec.z2EnduranceNextDaySafe, true, 'High-CTL rider should be cleared for planned Z2 endurance tomorrow');
  assert.ok(highRec.postQualityEnduranceCount90d >= 5, 'Should detect empirical next-day endurance absorption history');
  assert.ok(highRec.tss3dRatio !== null && highRec.tss3dRatio < 1.35, `Expected normal 3d load ratio, got ${highRec.tss3dRatio}`);

  // Full 4-block + HR prompt verification (must NOT drop block #4 or falsely claim HR missing!)
  const ridePromptZh = formatLatestRideDetailForPrompt(highCapActs[highCapActs.length - 1], 205, 'zh');
  assert.ok(ridePromptZh.includes('#4 [后程]'), 'Must include 4th work block in prompt');
  assert.ok(ridePromptZh.includes('164bpm') && ridePromptZh.includes('HR 175'), 'Must include ride-level and block-level HR');
  assert.ok(ridePromptZh.includes('对比各做功块心率与功率变化'), 'Must guide LLM to evaluate block-by-block HR trend on interval workouts');

  // Contrast: Base-building beginner with same 3-day ~187 TSS spike MUST be flagged high_fatigue
  const beginnerActs: ActivityRecord[] = [
    ...[75, 65, 55, 45, 35, 25, 18, 12, 7].map((d) => ({
      ...sampleActivity,
      id: `beg_${d}`,
      name: 'Easy Spin',
      date: mkDay(d),
      movingSec: 2700,
      tss: 35,
      countsAsQuality: false,
      workBlocks: [],
    })),
    { ...sampleActivity, id: 'beg_2', name: 'Hard Group Ride', date: mkDay(2), movingSec: 4500, tss: 84, countsAsQuality: true, workBlocks: [] },
    { ...sampleActivity, id: 'beg_0', name: 'Threshold Today', date: today, movingSec: 4860, tss: 103, countsAsQuality: true, workBlocks: [] },
  ];
  const begRec = computeRecoveryCapacityProfile(beginnerActs, today, 205);
  assert.equal(begRec.recoveryTier, 'building', `Expected building tier, got ${begRec.recoveryTier}`);
  assert.equal(begRec.readinessZone, 'high_fatigue', `Beginner with 187 TSS in 3d must be high_fatigue, got ${begRec.readinessZone}`);
  assert.equal(begRec.z2EnduranceNextDaySafe, false, 'Beginner under acute spike must NOT be cleared for long next-day ride');

  // Wellness baseline formatting
  const wellnessLineZh = summarizeWellnessForPrompt(
    [
      { date: '2026-12-27', hrv: 66, restingHr: 48, sleepHours: 7.4 },
      { date: '2026-12-28', hrv: 68, restingHr: 47, sleepHours: 7.6 },
      { date: '2026-12-29', hrv: 72, restingHr: 46, sleepHours: 7.8 },
    ],
    'zh'
  );
  assert.ok(wellnessLineZh.includes('HRV 72ms') && wellnessLineZh.includes('静息心率 46bpm') && wellnessLineZh.includes('睡眠 7.8h'));

  const recPromptZh = formatRecoveryCapacityForPrompt(highRec, [{ date: '2026-12-29', hrv: 72, restingHr: 46, sleepHours: 7.8 }], 'zh');
  assert.ok(recPromptZh.includes('高底盘耐力车手') && recPromptZh.includes('不要无故把常规 2.5–3h 有氧砍半'));

  // Ride review markdown sanitizer strips raw ** and numbered prefixes
  const cleanedReview = sanitizeRideReviewText('1. **定调：** 扎实的有氧底座。\n2. **观察：** VI 1.01 控功极稳。\n### 3. 衔接：下次可顺手戴心率带。');
  assert.ok(!cleanedReview.includes('**') && !cleanedReview.includes('###') && !/^1\./m.test(cleanedReview), cleanedReview);
}

// 49. 1-Sentence Strength Auto-Logger, Manual Calendar Strength CRUD & Nutrition/Calendar Linkage
{
  const today = '2026-12-30';
  const parsedLower = detectAndParseStrengthLog({
    message: '刚练了40分钟深蹲和硬拉，RPE 8，大腿有点酸',
    todayYmd: today,
    weightKg: 75,
    locale: 'zh',
  });
  assert.ok(parsedLower, 'Should detect completed lower-body strength log');
  assert.equal(parsedLower!.record.date, today);
  assert.equal(parsedLower!.record.focus, 'lower_body');
  assert.equal(parsedLower!.record.durationMin, 40);
  assert.equal(parsedLower!.record.rpe, 8);
  assert.equal(parsedLower!.record.feel, 'sore');
  assert.equal(parsedLower!.bonusKcal, 200);
  assert.equal(parsedLower!.bonusProteinG, 15);

  const parsedYesterday = detectAndParseStrengthLog({
    message: '昨天下午练了半小时核心和上肢',
    todayYmd: today,
    weightKg: 60,
    locale: 'zh',
  });
  assert.ok(parsedYesterday, 'Should detect yesterday upper/core strength');
  assert.equal(parsedYesterday!.record.date, '2026-12-29');
  assert.equal(parsedYesterday!.record.focus, 'upper_core');
  assert.equal(parsedYesterday!.record.durationMin, 30);

  const parsedEn = detectAndParseStrengthLog({
    message: 'Just finished 35m squats and deadlifts',
    todayYmd: today,
    weightKg: 70,
    locale: 'en',
  });
  assert.ok(parsedEn && parsedEn.record.focus === 'lower_body' && parsedEn.record.durationMin === 35);

  // Strict negatives: pure questions & meal logs MUST NOT trigger strength auto-logging
  assert.equal(detectAndParseStrengthLog({ message: '明天能练腿吗？', todayYmd: today, weightKg: 75 }), null);
  assert.equal(detectAndParseStrengthLog({ message: '这周下肢力量放哪天好？', todayYmd: today, weightKg: 75 }), null);
  assert.equal(detectAndParseStrengthLog({ message: '中午吃了一碗牛肉面加卤蛋', todayYmd: today, weightKg: 75 }), null);

  // DOMS memory plugin ops + calendar nutrition linkage
  const memOps = buildStrengthSyncPluginMemoryOps({
    strengthActivities: [parsedLower!.record],
    todayYmd: today,
  });
  assert.ok(memOps.some((o) => o.op === 'set_active_state' && o.stateKey === 'lower_body_doms'));
  assert.ok(memOps.some((o) => o.op === 'set_followup_hook'));

  const calNoStr = buildCalendarRangePayload({
    profile: { ...profile, weightKg: 75, gender: 'M', ftp: 280 },
    activities: [],
    strengthActivities: [],
    activePlan: null,
    scheduledWorkouts: [],
    nutritionGoal: 'maintain',
    from: '2026-12-28',
    to: '2027-01-03',
    today,
  });
  const calWithStr = buildCalendarRangePayload({
    profile: { ...profile, weightKg: 75, gender: 'M', ftp: 280 },
    activities: [],
    strengthActivities: [parsedLower!.record],
    activePlan: null,
    scheduledWorkouts: [],
    nutritionGoal: 'maintain',
    from: '2026-12-28',
    to: '2027-01-03',
    today,
  });
  assert.equal(calWithStr.strengthActivities?.length, 1);
  assert.ok(
    calWithStr.nutritionByDate[today].kcal >= calNoStr.nutritionByDate[today].kcal + 150,
    `Strength day calendar kcal (${calWithStr.nutritionByDate[today].kcal}) should exceed rest day (${calNoStr.nutritionByDate[today].kcal})`
  );

  // Store upsert + delete roundtrip
  const prevDir = process.env.DATA_DIR;
  const strDir = path.join(tmpDir, 'strength-store');
  process.env.DATA_DIR = strDir;
  resetMultiUserDbCache();
  try {
    const u = createUserAccount({ account: 'str@test.com', accountKind: 'email', passwordHash: 'x' });
    upsertStrengthActivities(u.id, [parsedLower!.record]);
    assert.equal(getSafeClientState(u.id).strengthActivities?.length, 1);
    assert.equal(deleteStrengthActivity(u.id, parsedLower!.record.id), true);
    assert.equal(getSafeClientState(u.id).strengthActivities?.length, 0);
  } finally {
    if (prevDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDir;
    resetMultiUserDbCache();
  }
}

// 50. 6-Item Cycling Micronutrient 1-Tap Tracker, 1-Sentence Chat Auto-Logger & 14d Brain Radar
{
  const today = '2026-12-30';
  const parsedCrVd = detectAndParseMicronutrientLog({
    message: '刚吃了5g肌酸和2000IU维D',
    todayYmd: today,
    localHour: 9,
    locale: 'zh',
  });
  assert.ok(parsedCrVd && parsedCrVd.entries.length === 2, 'Should extract creatine + vitamin D');
  assert.equal(parsedCrVd!.entries.find((e) => e.key === 'creatine')?.amountText, '5g');
  assert.equal(parsedCrVd!.entries.find((e) => e.key === 'vitamin_d')?.amountText, '2000IU');
  assert.ok(parsedCrVd!.memoryOps.some((o) => o.op === 'upsert_fact' && o.key === 'diet.creatine_user'));

  const parsedSodium = detectAndParseMicronutrientLog({
    message: '今天骑台子补了2粒盐丸800mg钠',
    todayYmd: today,
    localHour: 19,
    locale: 'zh',
  });
  assert.ok(parsedSodium && parsedSodium.entries.some((e) => e.key === 'sodium' && e.amountText === '800mg'));

  const parsedIronCoffee = detectAndParseMicronutrientLog({
    message: '中午吃了补铁剂顺便喝了杯冰美式',
    todayYmd: today,
    localHour: 12,
    locale: 'zh',
  });
  assert.ok(parsedIronCoffee && parsedIronCoffee.entries.some((e) => e.key === 'iron'));
  assert.ok(parsedIronCoffee!.warningHint?.includes('1–2 小时'), 'Should warn separating iron from coffee/tea');

  const parsedLateCaff = detectAndParseMicronutrientLog({
    message: '下午4点嗑了1条咖啡因胶',
    todayYmd: today,
    localHour: 16,
    locale: 'zh',
  });
  assert.ok(parsedLateCaff && parsedLateCaff.entries.some((e) => e.key === 'caffeine'));
  assert.ok(parsedLateCaff!.warningHint?.includes('15:00'), 'Should warn late caffeine after 15:00');

  assert.equal(
    detectAndParseMicronutrientLog({ message: '减脂期要不要吃肌酸？', todayYmd: today, localHour: 10 }),
    null,
    'Pure question must NOT auto-log supplement'
  );

  // 14d radar reads real micronutrientLogs (creatine water note + adherence summary)
  const dossier = buildAthleteDossier({
    activities: [],
    ftp: 250,
    weightKg: 68,
    todayYmd: today,
  });
  const sig = scanNutritionAndMicronutrientSignals({
    todayYmd: today,
    weightKg: 68,
    gender: 'M',
    activities: [],
    micronutrientLogs: { [today]: parsedCrVd!.entries },
    dossier,
  });
  assert.ok(sig.creatineWaterNoteZh?.includes('肌酸'), 'Should emit creatine water-retention guard');
  assert.ok(sig.micronutrientSummary14dZh?.includes('肌酸 1天'), 'Should summarize 14d micronutrient logs');

  // Store toggle / upsert / delete roundtrip
  const prevDir = process.env.DATA_DIR;
  const microDir = path.join(tmpDir, 'micro-store');
  process.env.DATA_DIR = microDir;
  resetMultiUserDbCache();
  try {
    const u = createUserAccount({ account: 'micro@test.com', accountKind: 'email', passwordHash: 'x' });
    const t1 = toggleMicronutrientEntry(u.id, today, parsedCrVd!.entries[0]);
    assert.equal(t1.added, true);
    assert.equal(t1.dayEntries.length, 1);
    const t2 = toggleMicronutrientEntry(u.id, today, parsedCrVd!.entries[0]);
    assert.equal(t2.added, false);
    assert.equal(t2.dayEntries.length, 0);
    const up = upsertMicronutrientEntries(u.id, today, parsedCrVd!.entries);
    assert.equal(up.length, 2);
    const afterDel = deleteMicronutrientEntries(u.id, today, [parsedCrVd!.entries[0].id]);
    assert.equal(afterDel.length, 1);
  } finally {
    if (prevDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDir;
    resetMultiUserDbCache();
  }
}

// 51. Scientific Fat-Loss Full C/P/F Day-Type Periodization (Rest vs Easy vs Quality vs Long vs Strength vs Scheduled Quality)
{
  const restFL = calculateGoalAwareDailyBudget({
    date: '2026-12-30',
    weightKg: 75,
    gender: 'M',
    goal: 'fat_loss',
    dayActivities: [],
  });
  const easyFL = calculateGoalAwareDailyBudget({
    date: '2026-12-30',
    weightKg: 75,
    gender: 'M',
    goal: 'fat_loss',
    dayActivities: [
      { ...sampleActivity, id: 'fl_easy', date: '2026-12-30', movingSec: 3600, workKj: 660, countsAsQuality: false, intensityFactor: 0.65 },
    ],
  });
  const qualityFL = calculateGoalAwareDailyBudget({
    date: '2026-12-30',
    weightKg: 75,
    gender: 'M',
    goal: 'fat_loss',
    dayActivities: [
      { ...sampleActivity, id: 'fl_qual', date: '2026-12-30', movingSec: 5400, workKj: 1200, countsAsQuality: true, intensityFactor: 0.89 },
    ],
  });
  const longFL = calculateGoalAwareDailyBudget({
    date: '2026-12-30',
    weightKg: 75,
    gender: 'M',
    goal: 'fat_loss',
    dayActivities: [
      { ...sampleActivity, id: 'fl_long', date: '2026-12-30', movingSec: 12600, workKj: 1960, countsAsQuality: false, intensityFactor: 0.68 },
    ],
  });
  const restStrengthFL = calculateGoalAwareDailyBudget({
    date: '2026-12-30',
    weightKg: 75,
    gender: 'M',
    goal: 'fat_loss',
    hasStrengthToday: true,
    strengthFocus: 'lower_body',
    dayActivities: [],
  });
  const scheduledQualityFL = calculateGoalAwareDailyBudget({
    date: '2026-12-30',
    weightKg: 75,
    gender: 'M',
    goal: 'fat_loss',
    dayActivities: [],
    extraRideKj: 1150,
    extraRideMin: 80,
    extraIsQuality: true,
    extraWorkLabel: '今日课表「持续阈值 2x20m」',
  });
  const forcedDeficitQualityFL = calculateGoalAwareDailyBudget({
    date: '2026-12-30',
    weightKg: 75,
    gender: 'M',
    goal: 'fat_loss',
    customDeltaKcal: -400,
    dynamicDeficitProtectQuality: false,
    dayActivities: [
      { ...sampleActivity, id: 'fl_q_fix', date: '2026-12-30', movingSec: 5400, workKj: 1200, countsAsQuality: true, intensityFactor: 0.89 },
    ],
  });

  // Carbs surge from Rest -> Easy -> Quality -> Long
  assert.ok(
    longFL.carbTargetG > qualityFL.carbTargetG &&
      qualityFL.carbTargetG > easyFL.carbTargetG &&
      easyFL.carbTargetG > restFL.carbTargetG,
    `Fat-loss carbs must scale strictly Rest < Easy < Quality < Long: ${restFL.carbTargetG} < ${easyFL.carbTargetG} < ${qualityFL.carbTargetG} < ${longFL.carbTargetG}`
  );
  // Protein is highest on Rest / Lower-Body Strength (satiety + FFM) and moderated on 0-deficit high-carb Quality day
  assert.ok(
    restStrengthFL.proteinTargetG > restFL.proteinTargetG &&
      restFL.proteinTargetG >= easyFL.proteinTargetG &&
      easyFL.proteinTargetG > qualityFL.proteinTargetG,
    `Fat-loss protein must periodize Strength > Rest >= Easy > Quality: ${restStrengthFL.proteinTargetG}, ${restFL.proteinTargetG}, ${easyFL.proteinTargetG}, ${qualityFL.proteinTargetG}`
  );
  // Fat is highest on Rest (hormone stability & satiety) and lowest on Quality day (freeing glycogen budget & faster digestion)
  assert.ok(
    restFL.fatTargetG > easyFL.fatTargetG && easyFL.fatTargetG > qualityFL.fatTargetG,
    `Fat-loss fat must periodize Rest > Easy > Quality: ${restFL.fatTargetG} > ${easyFL.fatTargetG} > ${qualityFL.fatTargetG}`
  );
  // Forced-deficit Quality day raises protein back up vs 0-deficit Quality day to protect lean mass
  assert.ok(
    forcedDeficitQualityFL.proteinTargetG > qualityFL.proteinTargetG && forcedDeficitQualityFL.deltaKcal === -400,
    `Forced-deficit quality day must protect protein (${forcedDeficitQualityFL.proteinTargetG} > ${qualityFL.proteinTargetG}) and keep -400 delta`
  );
  // Scheduled (unridden) quality workout via extraIsQuality triggers quality dayType + 0 deficit + high-carb low-fat BEFORE riding
  assert.equal(scheduledQualityFL.dayType, 'quality', 'extraIsQuality=true must classify scheduled workout as quality');
  assert.equal(scheduledQualityFL.deltaKcal, 0, 'Scheduled quality workout in dynamic fat_loss must set 0 deficit');
  assert.equal(scheduledQualityFL.fatTargetG, qualityFL.fatTargetG, 'Scheduled quality workout must apply low-fat quality target');
  assert.ok((scheduledQualityFL.proteinGPerKg || 0) > 0 && (scheduledQualityFL.fatGPerKg || 0) > 0);
}

// 52. AI Nutritionist User Dietary Preferences & Specialization Memory (Global Coach Brain)
{
  const ops1 = extractDeterministicNutritionMemoryOps({
    userMessage: '我乳糖不耐受不能喝牛奶，平时主要点外卖，想减到 116 斤，而且吃能量胶容易胃胀',
  });
  const keys1 = ops1.filter((o) => o.op === 'upsert_fact').map((o) => (o as any).key);
  assert.ok(keys1.includes('diet.intolerance_lactose'), 'Must capture lactose intolerance');
  assert.ok(keys1.includes('diet.lifestyle_takeout'), 'Must capture takeout lifestyle');
  assert.ok(keys1.includes('diet.gut_fueling'), 'Must capture energy-gel stomach sensitivity');
  assert.ok(keys1.includes('goal.weight_target'), 'Must capture weight goal');
  const weightOp = ops1.find((o) => o.op === 'upsert_fact' && o.key === 'goal.weight_target') as any;
  assert.equal(weightOp?.structuredValue?.targetWeightKg, 58, '116 斤 must convert cleanly to 58 kg');

  // Coexistence: adding seafood allergy later must NOT overwrite lactose intolerance!
  const detAll = extractDeterministicMemoryOps({
    userMessage: '对了我也对海鲜过敏，不吃虾蟹',
    todayYmd: '2026-12-30',
    sourcePlugin: 'plugin:nutrition',
  });
  const committed1 = commitGlobalMemoryOps({
    brain: ensureCoachBrain(null, null),
    ops: ops1,
    todayYmd: '2026-12-30',
  });
  const committed2 = commitGlobalMemoryOps({
    brain: committed1.brain,
    ops: detAll.ops,
    todayYmd: '2026-12-30',
  });
  assert.ok(committed2.brain.facts['diet.intolerance_lactose'], 'Lactose fact must persist');
  assert.ok(committed2.brain.facts['diet.intolerance_seafood'], 'Seafood allergy fact must coexist');

  // Pure hypothetical question must NOT falsely save dietary restriction
  const hypoOps = extractDeterministicNutritionMemoryOps({
    userMessage: '减脂期能不能吃素吗？',
  });
  assert.equal(hypoOps.length, 0, 'Pure hypothetical diet question must not save a permanent restriction');

  // LLM trailer parser cleanly strips <<<MEMORY_JSON>>> and never leaks JSON to prose
  const trailerGood = parseAndStripNutritionMemoryTrailer(
    '今晚推荐清炒时蔬配鸡腿肉和米饭。\n<<<MEMORY_JSON>>>{"key":"diet.custom_no_sweetener","category":"diet_micronutrient","summaryZh":"对蛋白粉甜味剂反胃，偏好无糖豆浆和鸡蛋","summaryEn":"Dislikes artificial sweetener in protein powder"}'
  );
  assert.equal(trailerGood.text, '今晚推荐清炒时蔬配鸡腿肉和米饭。');
  assert.equal(trailerGood.memoryOps.length, 1);
  assert.equal((trailerGood.memoryOps[0] as any).key, 'diet.custom_no_sweetener');

  const trailerBroken = parseAndStripNutritionMemoryTrailer('先吃碗米饭加瘦牛肉。\n<<<MEMORY_JSON>>>{bad json');
  assert.equal(trailerBroken.text, '先吃碗米饭加瘦牛肉。', 'Malformed trailer must still be stripped cleanly');
  assert.equal(trailerBroken.memoryOps.length, 0);

  // Context compiler surfaces dietary constraints in dedicated high-priority section (both zh & en)
  const compiledZh = compileCoachContext({
    surface: 'nutrition_advice',
    todayYmd: '2026-12-30',
    ftp: 240,
    weightKg: 62,
    gender: 'M',
    activities: [],
    coachBrain: committed2.brain,
    locale: 'zh',
  });
  assert.ok(
    compiledZh.promptBriefZh.includes('用户饮食禁忌、偏好与个性化营养诉求') &&
      compiledZh.promptBriefZh.includes('乳糖不耐受') &&
      compiledZh.promptBriefZh.includes('58 kg'),
    'Compiled zh brief must prioritize dietary constraints and weight goal'
  );
  assert.ok(
    compiledZh.promptBriefEn.includes('User Dietary Restrictions') &&
      compiledZh.promptBriefEn.includes('Lactose intolerant'),
    'Compiled en brief must also include dietary restrictions'
  );
}

// 53. PWA Manifest & Icons + Amplified Strava Coach Writeback + 1-Tap Subjective Leg Feel / RPE Check-in
{
  // (a) PWA manifest + home-screen icons exist and parse cleanly
  const manifestPath = path.resolve(process.cwd(), 'public', 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
  assert.equal(manifest.display, 'standalone');
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 3);
  for (const ico of manifest.icons) {
    const abs = path.resolve(process.cwd(), 'public', String(ico.src).replace(/^\//, ''));
    assert.ok(fs.existsSync(abs) && fs.statSync(abs).size > 500, `Missing PWA icon ${ico.src}`);
  }
  assert.ok(fs.existsSync(path.resolve(process.cwd(), 'public', 'apple-touch-icon.png')));

  // (b) Amplified Strava writeback reuses cached AI review & renders coach 1-liner + feel + return CTA
  const reviewedRide: ActivityRecord = {
    ...sampleActivity,
    subjectiveFeel: 'heavy',
    feel: 5,
    rpe: 8,
    aiReview: '定调：这节阈值课踩得很扎实，后程功率稳住没掉。\n观察：最后一组踏频略降到 86 转。\n衔接：明天先轻松骑 45 分钟排酸。',
  };
  const extractedOneLiner = extractCoachOneLinerForWriteback(reviewedRide, 'zh');
  assert.equal(extractedOneLiner, '这节阈值课踩得很扎实，后程功率稳住没掉。', 'Should extract Verdict line cleanly');

  const compactAmplified = renderRiduckBlock(reviewedRide, {
    enabled: true,
    template: 'compact',
    position: 'append',
    onlyCycling: true,
    includeSignature: true,
    includeShareLink: true,
  });
  assert.ok(compactAmplified.blockText.includes('🤖 私教点评: 这节阈值课踩得很扎实'), 'Compact template must include Coach Note by default');
  assert.ok(compactAmplified.blockText.includes('体感偏累 · RPE 8'), 'Must include checked-in ride feel & RPE');
  assert.ok(compactAmplified.blockText.includes('📊 CyclingHub · hub.cycline.top'), 'Must include concise CyclingHub link signature');

  const coachDisabled = renderRiduckBlock(reviewedRide, {
    enabled: true,
    template: 'compact',
    position: 'append',
    onlyCycling: true,
    includeSignature: true,
    includeShareLink: true,
    includeCoachNote: false,
  });
  assert.ok(!coachDisabled.blockText.includes('🤖 私教点评:'), 'includeCoachNote=false must suppress coach line');

  // (c) 1-Tap Subjective Leg Feel / RPE check-in -> Global Coach Brain write-back
  const aerobicRide: ActivityRecord = {
    ...sampleActivity,
    id: 'feel_z2_1',
    date: '2026-12-30',
    name: '60m Z2 有氧',
    intensityFactor: 0.66,
    countsAsQuality: false,
    stimulusClass: 'endurance',
  };
  const heavyPlug = buildSubjectiveFeelPluginMemoryOps({
    activity: aerobicRide,
    subjectiveFeel: 'heavy',
    rpe: 8,
    todayYmd: '2026-12-30',
  });
  assert.equal(heavyPlug.feelNum, 5);
  assert.equal(heavyPlug.rpeNum, 8);
  const brainAfterHeavy = commitGlobalMemoryOps({
    brain: ensureCoachBrain(null, null),
    ops: heavyPlug.ops,
    todayYmd: '2026-12-30',
  }).brain;
  assert.ok(brainAfterHeavy.activeStates['subjective_heavy_legs'], 'Heavy legs on aerobic ride must set active fatigue state');
  assert.ok(brainAfterHeavy.pendingFollowUp?.targetDate === '2026-12-31', 'Must set next-day leg-feel follow-up');
  assert.ok(brainAfterHeavy.episodicTimeline.some((e) => e.summary.includes('骑后体感偏累')));

  const freshPlug = buildSubjectiveFeelPluginMemoryOps({
    activity: aerobicRide,
    subjectiveFeel: 'fresh',
    todayYmd: '2026-12-30',
  });
  const brainAfterFresh = commitGlobalMemoryOps({
    brain: brainAfterHeavy,
    ops: freshPlug.ops,
    todayYmd: '2026-12-30',
  }).brain;
  assert.equal(brainAfterFresh.activeStates['subjective_heavy_legs'], undefined, 'Fresh feel must clear heavy-legs state');
}

// ── 54. E2E Regression Guards: Fat-loss positive customDeltaKcal clamp & General Food Dislike Memory ──
{
  // (a) fat_loss with dynamicDeficitProtectQuality=false must NEVER produce a caloric surplus even if positive customDeltaKcal is passed
  const badPositiveDeficit = calculateGoalAwareDailyBudget({
    date: '2026-12-30',
    weightKg: 68,
    gender: 'M',
    goal: 'fat_loss',
    customDeltaKcal: 400,
    dynamicDeficitProtectQuality: false,
    dayActivities: [
      { ...sampleActivity, id: 'fl_pos_guard', date: '2026-12-30', movingSec: 3900, workKj: 583, countsAsQuality: true, intensityFactor: 0.89 },
    ],
  });
  assert.ok(badPositiveDeficit.deltaKcal <= 0, `fat_loss must never create surplus; got deltaKcal=${badPositiveDeficit.deltaKcal}`);

  // (b) General culinary dislike capture (e.g. 不吃香菜 / 不爱吃蘑菇) without false positives on stop phrases
  const dislikeRes = extractDeterministicMemoryOps({
    userMessage: '我不吃香菜，也不爱吃蘑菇，乳糖不耐受，目标体重64kg，今晚练完吃什么？',
    todayYmd: '2026-12-30',
    sourcePlugin: 'plugin:nutrition',
  });
  const dislikeSummaries = dislikeRes.ops
    .filter((o): o is Extract<typeof o, { op: 'upsert_fact' }> => o.op === 'upsert_fact')
    .map((o) => o.summaryZh);
  assert.ok(dislikeSummaries.some((s) => s.includes('香菜')), 'Must capture general dislike: 香菜');
  assert.ok(dislikeSummaries.some((s) => s.includes('蘑菇')), 'Must capture general dislike: 蘑菇');
  assert.ok(dislikeSummaries.some((s) => s.includes('乳糖不耐受')), 'Must still capture lactose intolerance');
  assert.ok(dislikeSummaries.some((s) => s.includes('64 kg')), 'Must still capture target weight');

  const noFalsePos = extractDeterministicMemoryOps({
    userMessage: '平时不吃早餐，今晚实在吃不下了',
    todayYmd: '2026-12-30',
    sourcePlugin: 'plugin:nutrition',
  });
  const falseAvoids = noFalsePos.ops.filter(
    (o) => o.op === 'upsert_fact' && o.key.startsWith('diet.pref_avoid_')
  );
  assert.equal(falseAvoids.length, 0, `Must not false-trigger generic avoid on stop phrases; got ${JSON.stringify(falseAvoids)}`);
}

// ── 55. 30-Second First-Sync Coach Takeover & 7-Day Effort/Emotional Payoff Engine ──
{
  const syncProfile: AthleteProfile = {
    ...profile,
    ftp: 246,
    weightKg: 68,
    gender: 'M',
  };
  const baseRides: ActivityRecord[] = [0, 2, 4, 7, 9, 12, 14, 16].map((ago, idx) => ({
    ...sampleActivity,
    id: `onb_r_${idx}`,
    date: new Date(Date.parse('2026-12-30T00:00:00Z') - ago * 86_400_000).toISOString().slice(0, 10),
    movingSec: 7200,
    workKj: 1150,
    intensityFactor: 0.68,
    countsAsQuality: false,
    zoneSeconds: { Z1: 1200, Z2: 5600, Z3: 300, Z4: 100, Z5: 0, Z6: 0, Z7: 0 },
  }));

  const diag = buildFirstSyncTakeoverDiagnosis({
    activities: baseRides,
    profile: syncProfile,
    coachBrain: ensureCoachBrain(null, null),
    todayYmd: '2026-12-30',
  });
  assert.ok(diag, 'New synced rider must see 30s first-sync coach diagnosis');
  assert.equal(diag!.wKg, 3.62);
  assert.ok(diag!.diagnosisZh.includes('3.62 W/kg') && diag!.diagnosisZh.includes('阈值'), 'Diagnosis must call out W/kg & low threshold TIZ');
  assert.equal(diag!.options.length, 3);

  const doneBrain = { ...ensureCoachBrain(null, null), onboardingTakeoverDone: true };
  assert.equal(
    buildFirstSyncTakeoverDiagnosis({
      activities: baseRides,
      profile: syncProfile,
      coachBrain: doneBrain,
      todayYmd: '2026-12-30',
    }),
    null,
    'Completed takeover must hide onboarding card'
  );

  // Early 2-day streak -> 2/5 milestone encouragement
  const earlyPayoff = buildWeeklyEffortPayoffSummary({
    todayYmd: '2026-12-30',
    weightKg: 75,
    gender: 'M',
    goal: 'fat_loss',
    activities: [{ ...baseRides[0], date: '2026-12-29', subjectiveFeel: 'normal', rpe: 6 }],
    nutritionLogs: {
      '2026-12-28': [
        { id: 'm1', date: '2026-12-28', slot: 'lunch', rawText: '鸡胸肉饭', items: [], totalKcal: 1650, carbG: 140, proteinG: 155, fatG: 50, createdAt: '' },
      ],
    },
  });
  assert.equal(earlyPayoff.activeRecordDays7d, 2);
  assert.equal(earlyPayoff.unlocked5d, false);
  assert.ok(earlyPayoff.coachAffirmationZh.includes('2/5 天'));

  // Full 5-day logged week in fat_loss -> unlocks pure-fat grams banked + quality watts assurance!
  const fiveDayMeals: Record<string, any[]> = {};
  for (const d of ['2026-12-25', '2026-12-26', '2026-12-27', '2026-12-28', '2026-12-29']) {
    fiveDayMeals[d] = [
      { id: `m_${d}`, date: d, slot: 'dinner', rawText: '减脂三餐合计', items: [], totalKcal: 1620, carbG: 130, proteinG: 160, fatG: 50, createdAt: '' },
    ];
  }
  const fullPayoff = buildWeeklyEffortPayoffSummary({
    todayYmd: '2026-12-30',
    weightKg: 75,
    gender: 'M',
    goal: 'fat_loss',
    activities: [
      { ...baseRides[0], id: 'q_ok', date: '2026-12-27', movingSec: 4500, workKj: 980, countsAsQuality: true, intensityFactor: 0.88, subjectiveFeel: 'heavy', rpe: 8 },
    ],
    nutritionLogs: fiveDayMeals,
  });
  assert.equal(fullPayoff.activeRecordDays7d, 5);
  assert.equal(fullPayoff.unlocked5d, true);
  assert.equal(fullPayoff.smartRestraintDetected, true, 'Heavy feel followed by rest next day must detect smart restraint');
  assert.ok(fullPayoff.estimatedPureFatG7d >= 150, `Expected >=150g pure fat deficit banked, got ${fullPayoff.estimatedPureFatG7d}g`);
  assert.ok(fullPayoff.coachAffirmationZh.includes('纯脂缺口') && fullPayoff.coachAffirmationZh.includes('质量课'));
}

// ── 56. Quick Save Meal Item to Custom Food Library + Proportional Match Round-Trip ──
{
  const milkFood = buildCustomFoodPayloadFromItem({
    name: '纯牛奶',
    portion: '1瓶（250ml）',
    kcal: 150,
    carbG: 12,
    proteinG: 8,
    fatG: 8,
  });
  assert.equal(milkFood.unit, '250ml');
  assert.equal(milkFood.kcal, 150);

  const breadFood = buildCustomFoodPayloadFromItem({
    name: '核桃葡萄面包',
    portion: '100g',
    kcal: 320,
    carbG: 48,
    proteinG: 9,
    fatG: 10,
  });
  assert.equal(breadFood.unit, '100g');

  const eggFood = buildCustomFoodPayloadFromItem({
    name: '水煮蛋',
    portion: '2个',
    kcal: 140,
    carbG: 1,
    proteinG: 12,
    fatG: 10,
  });
  assert.equal(eggFood.unit, '个');
  assert.equal(eggFood.kcal, 70);
  assert.equal(eggFood.proteinG, 6);

  // Saved items must match & scale proportionally on subsequent meal text!
  const savedLibrary = [
    { id: 'cf_milk', ...milkFood, updatedAt: '2026-12-30T00:00:00Z' },
    { id: 'cf_bread', ...breadFood, updatedAt: '2026-12-30T00:00:00Z' },
  ];
  const matched = matchCustomFoodsFromMealText('50g核桃葡萄面包、500ml纯牛奶', savedLibrary);
  assert.equal(matched.matchedItems.length, 2);
  assert.equal(matched.unmatchedClauses.length, 0);
  const breadHit = matched.matchedItems.find((i) => i.name === '核桃葡萄面包');
  const milkHit = matched.matchedItems.find((i) => i.name === '纯牛奶');
  assert.equal(breadHit?.kcal, 160);
  assert.equal(breadHit?.carbG, 24);
  assert.equal(milkHit?.kcal, 300);
  assert.equal(milkHit?.proteinG, 16);
}

// ── 57. Ride Execution Wins & Training Emotional-Value Spotlight Engine ──
{
  const priorPeers: ActivityRecord[] = [5, 10, 15, 22].map((ago, idx) => ({
    ...sampleActivity,
    id: `peer_${idx}`,
    date: new Date(Date.parse('2026-12-30T00:00:00Z') - ago * 86_400_000).toISOString().slice(0, 10),
    movingSec: 5400,
    avgWatts: 184,
    npWatts: 188,
    avgHr: 146,
    intensityFactor: 0.68,
    workKj: 990,
    countsAsQuality: false,
    cpWindows: { '1200': { watts: 235, startSec: 300, endSec: 1500 }, '300': { watts: 268, startSec: 300, endSec: 600 } },
    workBlocks: [],
  }));

  // (a) 90d 20m Power PR + Negative-Split Interval Grit
  const prIntervalRide: ActivityRecord = {
    ...sampleActivity,
    id: 'win_pr_neg',
    date: '2026-12-30',
    name: '3×12m 阈值突破课',
    movingSec: 4200,
    avgWatts: 215,
    npWatts: 244,
    intensityFactor: 0.89,
    tss: 94,
    workKj: 903,
    countsAsQuality: true,
    cpWindows: { '1200': { watts: 245, startSec: 1800, endSec: 3000 } },
    workBlocks: [
      { startSec: 600, endSec: 1320, durationSec: 720, avgWatts: 240, pctFtp: 96, avgCadence: 92, kind: '阈值', score: 85, placement: 'fresh' },
      { startSec: 1620, endSec: 2340, durationSec: 720, avgWatts: 243, pctFtp: 97, avgCadence: 91, kind: '阈值', score: 87, placement: 'mid' },
      { startSec: 2640, endSec: 3360, durationSec: 720, avgWatts: 248, pctFtp: 99, avgCadence: 91, kind: '阈值', score: 90, placement: 'late' },
    ],
  };
  const prReport = detectRideExecutionWins(prIntervalRide, [prIntervalRide, ...priorPeers], 250);
  assert.ok(prReport.wins.some((w) => w.id === 'pr_90d' && w.badgeZh.includes('20分钟新高 245W')), 'Must spot 90d 20m PR in plain Chinese');
  assert.ok(prReport.wins.some((w) => w.id === 'interval_grit' && w.badgeZh.includes('3组间歇越踩越强')), 'Must spot negative-split interval grit in plain Chinese');

  // (b) Same-Watts Lower Heart Rate + Textbook Z2 Pacing Discipline
  const efRide: ActivityRecord = {
    ...priorPeers[0],
    id: 'win_ef_z2',
    date: '2026-12-30',
    name: '90m 稳态有氧',
    avgWatts: 186,
    npWatts: 189,
    avgHr: 141, // 5 bpm lower than 146 bpm peer norm!
    decouplingPct: 1.9,
    cpWindows: {},
  };
  const efReport = detectRideExecutionWins(efRide, [efRide, ...priorPeers], 275);
  assert.ok(efReport.wins.some((w) => w.id === 'ef_gain' && w.badgeZh.includes('同功率心率低 5 次')), 'Must spot 5bpm lower HR in plain Chinese');
  assert.ok(efReport.wins.some((w) => w.id === 'z2_discipline' && w.badgeZh === '有氧心率很稳'), 'Must spot steady aerobic HR without obscure abbreviations');
  assert.ok(efReport.wins.every((w) => !w.badgeZh.includes('控功')), 'Never output obscure 控功 jargon');

  // (c) Guard: Knee-unloading / 14rpm cadence-collapse ride MUST NOT falsely win interval_grit!
  const kneeRiskRide: ActivityRecord = {
    ...prIntervalRide,
    id: 'knee_guard',
    avgLrBalance: 43.5,
    cpWindows: {},
    workBlocks: [
      { startSec: 600, endSec: 1800, durationSec: 1200, avgWatts: 245, pctFtp: 98, avgCadence: 95, kind: '阈值', score: 85, placement: 'fresh' },
      { startSec: 2100, endSec: 3300, durationSec: 1200, avgWatts: 244, pctFtp: 98, avgCadence: 81, kind: '阈值', score: 84, placement: 'late' },
    ],
  };
  const kneeReport = detectRideExecutionWins(kneeRiskRide, [kneeRiskRide, ...priorPeers], 250);
  assert.ok(!kneeReport.wins.some((w) => w.id === 'interval_grit'), 'Cadence collapse / knee unloading must NOT celebrate interval grit');
}

// ── 58. In-App Smart Supplement Micro-Reminders (Conversational + 7d Habit + Evening Timing + No False Auto-Log) ──
{
  const falseLog = detectAndParseMicronutrientLog({
    message: '每天提醒我吃肌酸',
    todayYmd: '2026-12-30',
    localHour: 10,
    locale: 'zh',
  });
  assert.equal(falseLog, null, 'Reminder setup sentence must NOT auto-log intake today');

  const setOps = extractDeterministicMemoryOps({
    userMessage: '每天提醒我吃肌酸',
    todayYmd: '2026-12-30',
    sourcePlugin: 'coach_chat',
  });
  const setMagOps = extractDeterministicMemoryOps({
    userMessage: '睡前提醒我吃镁',
    todayYmd: '2026-12-30',
    sourcePlugin: 'coach_chat',
  });
  const brainWithReminders = commitGlobalMemoryOps({
    brain: ensureCoachBrain(null, null),
    ops: [...setOps.ops, ...setMagOps.ops],
    todayYmd: '2026-12-30',
  }).brain;
  assert.ok(brainWithReminders.facts['diet.reminder_creatine'], 'Must save diet.reminder_creatine');
  assert.ok(brainWithReminders.facts['diet.reminder_magnesium'], 'Must save diet.reminder_magnesium');

  // At 10:00 AM, creatine shows (timing=any) & magnesium (timing=evening) stays quiet
  const morningReminders = buildPendingSupplementReminders({
    coachBrain: brainWithReminders,
    nutritionToday: {
      date: '2026-12-30',
      budget: {} as any,
      meals: [],
      customFoods: [],
      consumed: { kcal: 0, carbG: 0, proteinG: 0, fatG: 0 },
      remaining: { kcal: 0, carbG: 0, proteinG: 0, fatG: 0 },
      dayActivities: [],
      micronutrients: [],
      recentMicronutrientDays7d: { vitamin_d: 3 },
    },
    todayYmd: '2026-12-30',
    localHour: 10,
  });
  assert.ok(morningReminders.some((r) => r.key === 'creatine'), 'Creatine reminder must surface in morning');
  assert.ok(!morningReminders.some((r) => r.key === 'magnesium'), 'Evening magnesium must stay quiet at 10:00 AM');
  assert.ok(morningReminders.some((r) => r.key === 'vitamin_d' && r.source === 'habit'), '7d habit (>=2d) must auto-surface vitamin_d');

  // At 20:00 PM, magnesium also surfaces
  const eveningReminders = buildPendingSupplementReminders({
    coachBrain: brainWithReminders,
    nutritionToday: {
      date: '2026-12-30',
      budget: {} as any,
      meals: [],
      customFoods: [],
      consumed: { kcal: 0, carbG: 0, proteinG: 0, fatG: 0 },
      remaining: { kcal: 0, carbG: 0, proteinG: 0, fatG: 0 },
      dayActivities: [],
      micronutrients: [{ id: 'm1', date: '2026-12-30', key: 'creatine', label: '肌酸', amountText: '5g', source: 'tap', createdAt: '' }],
    },
    todayYmd: '2026-12-30',
    localHour: 20,
  });
  assert.ok(!eveningReminders.some((r) => r.key === 'creatine'), 'Logged creatine must disappear immediately');
  assert.ok(eveningReminders.some((r) => r.key === 'magnesium'), 'Evening magnesium must surface at 20:00');

  // Natural-language cancel removes reminder
  const cancelOps = extractDeterministicMemoryOps({
    userMessage: '不用提醒我吃肌酸了',
    todayYmd: '2026-12-30',
    sourcePlugin: 'coach_chat',
  });
  const brainAfterCancel = commitGlobalMemoryOps({
    brain: brainWithReminders,
    ops: cancelOps.ops,
    todayYmd: '2026-12-30',
  }).brain;
  assert.equal(brainAfterCancel.facts['diet.reminder_creatine'], undefined, 'Cancel phrase must remove diet.reminder_creatine');
}

// ── 59. Combo Auto-Save to Food Library + Micronutrient Binding + Iron/D3 Shorthand Parsing ──
{
  const userComboMsg = '吃了鱼油2粒 铁1粒 d3 一粒 保存为套餐';
  const parsedComboMicro = detectAndParseMicronutrientLog({
    message: userComboMsg,
    todayYmd: '2026-12-30',
    localHour: 19,
    locale: 'zh',
  });
  assert.ok(parsedComboMicro, 'Must detect iron + vitamin D3 in shorthand phrase');
  const ironEntry = parsedComboMicro!.entries.find((e) => e.key === 'iron');
  const d3Entry = parsedComboMicro!.entries.find((e) => e.key === 'vitamin_d');
  assert.ok(ironEntry, 'Must match 铁1粒');
  assert.equal(ironEntry!.amountText, '1粒', 'Must extract 1粒 for iron, not 2粒 from 鱼油2粒');
  assert.ok(d3Entry, 'Must match d3 一粒');
  assert.equal(d3Entry!.amountText, '1粒', 'Must normalize 一粒 -> 1粒 for D3');

  const intentGeneric = detectSaveComboIntent(userComboMsg);
  assert.equal(intentGeneric.wantsSave, true);
  assert.equal(intentGeneric.customName, null);

  const intentNamed = detectSaveComboIntent('吃了鱼油2粒 铁1粒 d3 一粒 保存为早间补剂套餐');
  assert.equal(intentNamed.wantsSave, true);
  assert.equal(intentNamed.customName, '早间补剂套餐');

  assert.equal(stripSaveComboCommand(userComboMsg), '吃了鱼油2粒 铁1粒 d3 一粒');

  const autoComboName = composeComboFoodName(
    [{ name: '鱼油', portion: '2粒', kcal: 20, carbG: 0, proteinG: 0, fatG: 2 }],
    parsedComboMicro!.entries,
    'zh'
  );
  assert.equal(autoComboName, '鱼油·铁·维D套餐');

  const savedComboFood = {
    id: 'cf_combo_1',
    name: autoComboName,
    unit: '份',
    kcal: 20,
    carbG: 0,
    proteinG: 0,
    fatG: 2,
    linkedMicronutrients: [
      { key: 'iron' as const, amountText: '1粒' },
      { key: 'vitamin_d' as const, amountText: '1粒' },
    ],
    updatedAt: '2026-12-30T11:00:00Z',
  };
  const replay = matchCustomFoodsFromMealText('1份鱼油·铁·维D套餐', [savedComboFood]);
  assert.equal(replay.matchedItems.length, 1);
  assert.equal(replay.matchedCustomFoods.length, 1);
  assert.equal(replay.matchedCustomFoods[0].linkedMicronutrients?.length, 2);
}

// ── 60. LLM-First Structured Action Sanitizers & Translators (Zero-Regex-Enumeration Architecture) ──
{
  // Reject unknown keys, tolerate minor aliases, enforce bounds
  const microLogs = sanitizeLlmMicronutrientLogs(
    [
      { key: 'iron', amountText: '1粒', day: 'today' },
      { key: 'vitamin_d3', amountText: '1粒', day: 'today' },
      { key: 'fish_oil_not_tracked', amountText: '2粒', day: 'today' },
      { key: 'iron', amountText: '99粒', day: 'yesterday' }, // duplicate key ignored
    ],
    'zh'
  );
  assert.equal(microLogs.length, 2, 'Must drop non-enum keys and deduplicate');
  assert.equal(microLogs[0].key, 'iron');
  assert.equal(microLogs[1].key, 'vitamin_d', 'Must normalize vitamin_d3 alias -> vitamin_d');

  const microBuilt = buildMicronutrientEntriesFromLlmLogs({
    logs: microLogs,
    todayYmd: '2026-12-30',
    localHour: 9,
    message: '喝了美式并吃了铁和维D',
    locale: 'zh',
  });
  assert.ok(microBuilt);
  assert.equal(microBuilt!.entries.length, 2);
  assert.ok(microBuilt!.warningHint?.includes('咖啡'), 'Must keep iron + coffee absorption warning');

  const savedCombo = sanitizeLlmSaveCustomFood(
    {
      name: '早间固定搭配',
      unit: '份',
      kcal: 20,
      carbG: 0,
      proteinG: 0,
      fatG: 2,
      linkedMicronutrients: [
        { key: 'iron', amountText: '1粒' },
        { key: 'vit_d', amountText: '1粒' },
        { key: 'bogus_key', amountText: '1粒' },
      ],
    },
    'zh'
  );
  assert.ok(savedCombo);
  assert.equal(savedCombo!.name, '早间固定搭配');
  assert.equal(savedCombo!.linkedMicronutrients.length, 2);
  assert.equal(savedCombo!.linkedMicronutrients[1].key, 'vitamin_d');

  const reminders = sanitizeLlmReminderOps([
    { action: 'set', key: 'magnesium', timing: 'evening' },
    { action: 'cancel', key: 'creatine', timing: 'any' },
    { action: 'set', key: 'invalid_supp', timing: 'morning' },
  ]);
  assert.equal(reminders.length, 2);
  const avoids = sanitizeLlmDietaryAvoidances(['不吃香菇', '芹菜', '花生', '芹菜']);
  assert.deepEqual(avoids, ['香菇', '芹菜', '花生']);

  const llmOps = buildMemoryOpsFromLlmActions({
    reminderOps: reminders,
    dietaryAvoidances: avoids,
    existingOps: [
      {
        op: 'upsert_fact',
        key: 'diet.intolerance_nuts',
        category: 'diet_micronutrient',
        summaryZh: '坚果/花生过敏',
        summaryEn: 'Nut/peanut allergy',
        confidence: 'confirmed',
        sourcePlugin: 'brain:daily-chat',
      },
    ],
  });
  assert.ok(
    llmOps.some((o) => o.op === 'upsert_fact' && o.key === 'diet.reminder_magnesium'),
    'Must emit upsert_fact for magnesium evening reminder'
  );
  assert.ok(
    llmOps.some((o) => o.op === 'delete_fact' && o.key === 'diet.reminder_creatine'),
    'Must emit delete_fact for canceled creatine reminder'
  );
  assert.equal(
    llmOps.filter((o) => o.op === 'upsert_fact' && o.key.startsWith('diet.pref_avoid_')).length,
    2,
    'Must emit 香菇 & 芹菜 avoidances while deduplicating 花生 against diet.intolerance_nuts'
  );

  const strLog = sanitizeLlmStrengthLog(
    { focus: 'lower_body', durationMin: 40, name: '健身房深蹲', feel: 'sore', rpe: 8.5, day: 'today' },
    'zh'
  );
  assert.ok(strLog);
  const strRec = buildStrengthRecordFromLlmLog({ log: strLog!, todayYmd: '2026-12-30', weightKg: 65 });
  assert.equal(strRec.record.durationMin, 40);
  assert.equal(strRec.bonusKcal, 200);
  assert.equal(strRec.bonusProteinG, 13);

  const promptBlock = formatCustomFoodsForPrompt(
    [
      {
        id: 'cf_1',
        name: '早间固定搭配',
        unit: '份',
        kcal: 20,
        carbG: 0,
        proteinG: 0,
        fatG: 2,
        linkedMicronutrients: [{ key: 'iron', amountText: '1粒' }],
        updatedAt: '',
      },
    ],
    'zh'
  );
  assert.ok(promptBlock.includes('早间固定搭配') && promptBlock.includes('iron 1粒'));
}

// ── 61. Bidirectional Daily Coach <-> Training Calendar Scheduling & 1-Click Undo ──
{
  const calTestZ2 = healWorkoutObject({
    id: 'w_cal_test_z2',
    name: '长距离有氧耐力',
    description: 'Z2 有氧耐力',
    category: 'endurance',
    source: 'library',
    sportType: 'bike',
    tags: ['endurance'],
    author: 'CyclingHub',
    duration_seconds: 3600,
    normalized_power_pct: 0.66,
    blocks: [{ type: 'SteadyState', duration: 3600, power: 0.66 }],
    raw_zwo_file: '',
  });
  const calTestThr = healWorkoutObject({
    id: 'w_cal_test_thr',
    name: '持续阈值 3×12分钟',
    description: '阈值训练',
    category: 'threshold',
    source: 'library',
    sportType: 'bike',
    tags: ['threshold'],
    author: 'CyclingHub',
    duration_seconds: 3900,
    normalized_power_pct: 0.89,
    blocks: [{ type: 'SteadyState', duration: 3900, power: 0.89 }],
    raw_zwo_file: '',
  });
  const calTestCatalog = [calTestZ2, calTestThr];

  const calPrompt = formatUpcoming14dCalendarForPrompt({
    todayYmd: '2026-12-30',
    scheduledWorkouts: [
      {
        id: 'existing_thu',
        date: '2026-12-31',
        source: 'library',
        workoutId: 'w_z2',
        workout: calTestZ2,
        title: '长距离有氧耐力',
        status: 'planned',
        createdAt: '',
        updatedAt: '',
      },
    ],
    locale: 'zh',
  });
  assert.ok(calPrompt.includes('2026-12-31 (周四, 明天/本周): "长距离有氧耐力"'), 'Must show existing scheduled workouts with exact date & weekday');
  assert.ok(calPrompt.includes('2027-01-05 (周一, 下周一)') || calPrompt.includes('2027-01-04 (周一, 下周一)'), 'Must list next week Monday explicitly');

  // Rider says: "我希望你按照我最近忽略的地方安排下周的课"
  const lowThrActs: ActivityRecord[] = [1, 3, 6, 8, 10, 13, 15].map((ago, idx) => ({
    ...sampleActivity,
    id: `cal_act_${idx}`,
    date: new Date(Date.parse('2026-12-30T00:00:00Z') - ago * 86_400_000).toISOString().slice(0, 10),
    movingSec: 7200,
    workKj: 1100,
    countsAsQuality: false,
    intensityFactor: 0.66,
    zoneSeconds: { Z1: 1000, Z2: 5800, Z3: 300, Z4: 100, Z5: 0, Z6: 0, Z7: 0 },
  }));
  const fallbackOps = buildFallbackCalendarOpsIfNeeded({
    userMessage: '我希望你按照我最近忽略的地方安排下周的课',
    existingOps: [],
    todayYmd: '2026-12-30',
    activities: lowThrActs,
    locale: 'zh',
  });
  assert.equal(fallbackOps.length, 3, `3-day/wk Tue/Thu/Sun rider must get exact 3 habitual days scheduled, got ${fallbackOps.length}`);
  assert.ok(fallbackOps.every((o) => o.date >= '2027-01-04' && o.date <= '2027-01-10'), 'All ops must target next week Mon..Sun');
  assert.ok(
    fallbackOps.some((o) => o.focus === 'threshold' || o.focus === 'sweetspot'),
    'Must target neglected threshold/sweetspot zone'
  );

  // Also verify consecutive hard-day physical safety guardrail & previousItems snapshot for 1-click Undo
  const sanitizedConsecutive = sanitizeLlmCalendarOps(
    [
      { action: 'schedule', date: '2027-01-05', focus: 'threshold', durationMin: 65, title: '周二持续阈值' },
      { action: 'schedule', date: '2027-01-06', focus: 'vo2max', durationMin: 60, title: '背靠背高强度违规测试' },
    ],
    '2026-12-30'
  );
  const priorOnTue = {
    id: 'old_tue',
    date: '2027-01-05',
    source: 'library' as const,
    workoutId: calTestZ2.id,
    workout: calTestZ2,
    title: '旧课表',
    status: 'planned' as const,
    createdAt: '',
    updatedAt: '',
  };
  const execRes = executeCoachCalendarOps({
    ops: sanitizedConsecutive,
    todayYmd: '2026-12-30',
    scheduledWorkouts: [priorOnTue],
    catalog: calTestCatalog,
    hydrateWorkout: healWorkoutObject,
  });
  assert.ok(execRes.receipt, 'Must produce calendar receipt');
  assert.equal(execRes.receipt!.addedItems.length, 2);
  assert.equal(execRes.receipt!.previousItems?.length, 1, 'Must snapshot replaced item for 1-click Undo');
  assert.equal(
    execRes.receipt!.addedItems[1].category,
    'endurance',
    'Second consecutive hard day must be auto-downgraded to steady endurance (>=48h guard)'
  );

  // Verify /api/calendar range payload immediately reflects the newly scheduled next-week workouts!
  const nextWeekCal = buildCalendarRangePayload({
    profile,
    activities: lowThrActs,
    activePlan: null,
    scheduledWorkouts: execRes.nextScheduledWorkouts,
    nutritionGoal: 'fat_loss',
    from: '2027-01-04',
    to: '2027-01-10',
    today: '2026-12-30',
  });
  assert.equal(nextWeekCal.plannedEntries.length, 2, 'Training Calendar must immediately display scheduled workouts');
  assert.ok(
    (nextWeekCal.nutritionByDate['2027-01-05']?.carbLowG || 0) >
      (nextWeekCal.nutritionByDate['2027-01-04']?.carbLowG || 0) + 80,
    'Periodized fat-loss nutrition on scheduled quality Tuesday must automatically boost carbs vs rest Monday!'
  );
}

// ── 62. Personal 7-Day Habit Blueprint Alignment (Rest Days, Per-Weekday Durations & Quality Slot Habits) ──
{
  // Simulate a serious ~13.5-14h/week rider:
  // Mon (1) & Fri (5) = ALWAYS REST
  // Tue (2) = 120m steady Z2
  // Wed (3) = 110m Threshold quality
  // Thu (4) = 150m long Z2 aerobic
  // Sat (6) = 180m weekend endurance + threshold/climb
  // Sun (7) = 240m Sunday anchor long ride
  const habitHistory: ActivityRecord[] = [];
  const weekMondays = ['2026-12-07', '2026-12-14', '2026-12-21', '2026-12-28'];
  for (const mon of weekMondays) {
    const addRide = (offset: number, sec: number, isQ: boolean, ifVal: number, name: string) => {
      const date = new Date(Date.parse(`${mon}T00:00:00Z`) + offset * 86_400_000)
        .toISOString()
        .slice(0, 10);
      if (date > '2026-12-30') return;
      habitHistory.push({
        ...sampleActivity,
        id: `hb_${date}`,
        date,
        name,
        movingSec: sec,
        workKj: Math.round(sec * 0.14),
        countsAsQuality: isQ,
        intensityFactor: ifVal,
        zoneSeconds: isQ
          ? { Z1: 600, Z2: sec - 3300, Z3: 600, Z4: 2100, Z5: 0, Z6: 0, Z7: 0 }
          : { Z1: 600, Z2: sec - 700, Z3: 100, Z4: 0, Z5: 0, Z6: 0, Z7: 0 },
      });
    };
    addRide(1, 7200, false, 0.66, '周二有氧耐力 2h'); // Tue
    addRide(2, 6600, true, 0.88, '周三持续阈值 3x15m'); // Wed
    addRide(3, 9000, false, 0.67, '周四长有氧耐力 2.5h'); // Thu
    addRide(5, 10800, true, 0.83, '周六长骑+阈值 3h'); // Sat
    addRide(6, 14400, false, 0.69, '周日长距离耐力 4h'); // Sun
  }

  const bp = buildPersonalWeekHabitBlueprint({
    todayYmd: '2026-12-30',
    activities: habitHistory,
  });
  assert.deepEqual(bp.habitualActiveDays, [2, 3, 4, 6, 7], 'Must detect exact Tue/Wed/Thu/Sat/Sun riding habit');
  assert.deepEqual(bp.habitualRestDays, [1, 5], 'Must preserve Mon & Fri as habitual rest days');
  assert.equal(bp.primaryLongWeekday, 7, 'Sunday 4h must be detected as primary anchor long ride');
  assert.deepEqual(
    bp.recommendedQualityPair,
    [3, 6],
    'Must select Wed & Sat (72h apart) matching the rider’s real quality habit!'
  );
  assert.ok(bp.typicalWeeklyHours >= 12.5, `Expected >=12.5h/wk habit volume, got ${bp.typicalWeeklyHours}`);

  const promptStr = formatPersonalHabitBlueprintForPrompt({
    blueprint: bp,
    todayYmd: '2026-12-30',
    locale: 'zh',
  });
  assert.ok(promptStr.includes('周一、周五') && promptStr.includes('2027-01-05 (周二)'), 'Prompt must inject 7-day habit table & next-week reference');

  // Even if a misaligned LLM output put Friday (rest day!) + skipped Tuesday + slashed Saturday to 45m:
  const misalignedLlmOps = sanitizeLlmCalendarOps(
    [
      { action: 'schedule', date: '2027-01-06', focus: 'threshold', durationMin: 90, title: '持续阈值' }, // Wed
      { action: 'schedule', date: '2027-01-07', focus: 'endurance', durationMin: 60, title: '有氧恢复' }, // Thu
      { action: 'schedule', date: '2027-01-08', focus: 'threshold', durationMin: 90, title: '周五错误排课' }, // Fri (REST!)
      { action: 'schedule', date: '2027-01-09', focus: 'recovery', durationMin: 45, title: '轻松排酸' }, // Sat (45m?!)
      { action: 'schedule', date: '2027-01-10', focus: 'endurance', durationMin: 120, title: '周日长骑' }, // Sun
    ],
    '2026-12-30'
  );
  const repairedOps = buildFallbackCalendarOpsIfNeeded({
    userMessage: '我希望你按照我最近忽略的地方安排下周的课',
    existingOps: misalignedLlmOps,
    todayYmd: '2026-12-30',
    activities: habitHistory,
    locale: 'zh',
  });
  const scheduledWds = repairedOps.map((o) => getIsoWeekday(o.date));
  assert.deepEqual(
    scheduledWds,
    [2, 3, 4, 6, 7],
    'Guardrail must reject Friday rest-day violation & restore Tue/Wed/Thu/Sat/Sun habit!'
  );
  const satOp = repairedOps.find((o) => getIsoWeekday(o.date) === 6)!;
  const sunOp = repairedOps.find((o) => getIsoWeekday(o.date) === 7)!;
  assert.ok((satOp.durationMin || 0) >= 165, `Saturday must preserve ~3h habit, got ${satOp.durationMin}m`);
  assert.ok((sunOp.durationMin || 0) >= 210, `Sunday must preserve ~4h habit, got ${sunOp.durationMin}m`);
}

// ── 63. On-Bike Fueling & Hydration Prescription Engine ──
{
  // < 60m recovery/endurance: no gel noise on cards, hydration only in modal
  const rx45 = calculateOnBikeFueling({
    workout: { duration_seconds: 2700, normalized_power_pct: 0.65, category: 'endurance' },
    ftp: 200,
    weightKg: 65,
    gelSpec: '25g',
    locale: 'zh',
  });
  assert.equal(rx45.tier, 'hydration_only');
  assert.equal(rx45.needsCarbs, false);
  assert.equal(rx45.showOnCard, false);
  assert.equal(rx45.bottles, 1);
  assert.equal(rx45.fluidMl, 500);
  assert.equal(rx45.recommendedGels, 0);
  assert.ok(rx45.modalSummary.includes('无需能量胶'));

  // 60-74m easy endurance: still hydration only
  const rx60Easy = calculateOnBikeFueling({
    workout: { duration_seconds: 3600, normalized_power_pct: 0.68, category: 'endurance' },
    ftp: 200,
    weightKg: 65,
    gelSpec: '25g',
    locale: 'zh',
  });
  assert.equal(rx60Easy.needsCarbs, false);
  assert.equal(rx60Easy.showOnCard, false);

  // 60-74m high intensity (IF >= 0.85 or threshold/vo2max/anaerobic): 1 gel + 1 bottle
  const rx60Hard = calculateOnBikeFueling({
    workout: { duration_seconds: 3600, normalized_power_pct: 0.88, category: 'threshold' },
    ftp: 200,
    weightKg: 65,
    gelSpec: '30g',
    locale: 'zh',
  });
  assert.equal(rx60Hard.tier, 'short_hard');
  assert.equal(rx60Hard.needsCarbs, true);
  assert.equal(rx60Hard.showOnCard, true);
  assert.equal(rx60Hard.bottles, 1);
  assert.equal(rx60Hard.recommendedGels, 1);
  assert.equal(rx60Hard.totalCarbG, 30);
  assert.ok(rx60Hard.cardLabel.includes('1 根胶') && rx60Hard.cardLabel.includes('~30g'));

  const rx65Vo2 = calculateOnBikeFueling({
    workout: { duration_seconds: 3900, normalized_power_pct: 0.81, category: 'vo2max' },
    ftp: 200,
    weightKg: 65,
    gelSpec: '25g',
    locale: 'en',
  });
  assert.equal(rx65Vo2.tier, 'short_hard', 'vo2max category at 65m must trigger short_hard even if NP% < 0.85');
  assert.equal(rx65Vo2.recommendedGels, 1);
  assert.ok(rx65Vo2.cardLabel.includes('1 gel') && rx65Vo2.cardLabel.includes('1 bottle'));

  // 75-119m mid ride: 45-60 g/h tier across all 3 specs
  const rx90_25 = calculateOnBikeFueling({
    workout: { duration_seconds: 5400, normalized_power_pct: 0.82, category: 'sweetspot' },
    ftp: 200,
    weightKg: 65,
    gelSpec: '25g',
    locale: 'zh',
  });
  assert.equal(rx90_25.tier, 'mid');
  assert.equal(rx90_25.bottles, 1.5);
  assert.equal(rx90_25.recommendedGels, 3);
  assert.equal(rx90_25.totalCarbG, 75);
  assert.ok(rx90_25.carbGPerHour >= 45 && rx90_25.carbGPerHour <= 60);
  assert.ok(rx90_25.modalSummary.includes('约 50g/h'));

  const rx90_mix = calculateOnBikeFueling({
    workout: { duration_seconds: 5400, normalized_power_pct: 0.82, category: 'sweetspot' },
    ftp: 200,
    weightKg: 65,
    gelSpec: 'drink_mix',
    locale: 'en',
  });
  assert.equal(rx90_mix.recommendedGels, 0);
  assert.equal(rx90_mix.drinkMixServings, 2);
  assert.equal(rx90_mix.totalCarbG, 80);
  assert.ok(rx90_mix.cardLabel.includes('2 mix scoops'));

  // 120-179m long aerobic: 60-75 g/h tier
  const rx120 = calculateOnBikeFueling({
    workout: { duration_seconds: 7200, normalized_power_pct: 0.72, category: 'endurance' },
    ftp: 210,
    weightKg: 65,
    gelSpec: '30g',
    locale: 'zh',
  });
  assert.equal(rx120.tier, 'long_aerobic');
  assert.ok(rx120.carbGPerHour >= 60 && rx120.carbGPerHour <= 75, `Expected 60-75 g/h, got ${rx120.carbGPerHour}`);
  assert.ok(rx120.bottles >= 2);

  // >= 180m long endurance: GI safety ceiling min(90 g/h, estKj * 0.14 / hours)
  // Case A: Light, lower-FTP rider must be capped BELOW 60 g/h
  const rx240Light = calculateOnBikeFueling({
    workout: { duration_seconds: 14400, normalized_power_pct: 0.65, category: 'endurance' },
    ftp: 150,
    weightKg: 48,
    gelSpec: '25g',
    locale: 'zh',
  });
  assert.equal(rx240Light.tier, 'long_endurance');
  const lightCap = Math.min(90, (rx240Light.estKj * 0.14) / 4);
  assert.ok(lightCap < 60, 'Light low-FTP rider energy cap should be < 60 g/h');
  assert.ok(
    rx240Light.totalCarbG <= rx240Light.estKj * 0.14,
    `Light rider carbs ${rx240Light.totalCarbG}g must not exceed estKj*0.14 (${rx240Light.estKj * 0.14})`
  );

  // Case B: High-FTP rider must be capped at <= 90 g/h
  const rx180Strong = calculateOnBikeFueling({
    workout: { duration_seconds: 10800, normalized_power_pct: 0.85, category: 'tempo' },
    ftp: 320,
    weightKg: 75,
    gelSpec: '30g',
    locale: 'en',
  });
  assert.equal(rx180Strong.tier, 'long_endurance');
  assert.ok(rx180Strong.carbGPerHour <= 90, `Strong rider must be capped <= 90 g/h, got ${rx180Strong.carbGPerHour}`);
  assert.ok(rx180Strong.totalCarbG >= 180);

  // Storage helper round-trip
  const memMap = new Map<string, string>();
  const mockStore = {
    getItem: (k: string) => memMap.get(k) ?? null,
    setItem: (k: string, v: string) => {
      memMap.set(k, v);
    },
  };
  assert.equal(readFuelingSpec(mockStore), '25g');
  writeFuelingSpec('drink_mix', mockStore);
  assert.equal(readFuelingSpec(mockStore), 'drink_mix');
  mockStore.setItem('chub_fueling_spec', 'invalid');
  assert.equal(readFuelingSpec(mockStore), '25g');

  // Zero duration safe guard
  const rxZero = calculateOnBikeFueling({
    workout: { duration_seconds: 0, normalized_power_pct: 0.7, category: 'endurance' },
    locale: 'zh',
  });
  assert.equal(rxZero.showOnCard, false);
  assert.equal(rxZero.bottles, 0);
}

// ── 64. Fatigue-to-Schedule Conflict Guard & 45m Z2 Downgrade/Undo ──
{
  const makeWorkout = (overrides: Partial<Workout> = {}): Workout => ({
    id: 'w_thr_test',
    name: '阈值进阶 3×15m',
    description: 'Threshold test workout',
    category: 'threshold',
    source: 'library',
    sportType: 'bike',
    tags: ['threshold'],
    author: 'test',
    duration_seconds: 3600,
    normalized_power_pct: 0.85,
    blocks: [
      { type: 'Warmup', duration: 600, powerLow: 0.5, powerHigh: 0.7 },
      { type: 'SteadyState', duration: 2400, power: 0.92 },
      { type: 'Cooldown', duration: 600, powerLow: 0.65, powerHigh: 0.45 },
    ],
    raw_zwo_file: '',
    ...overrides,
  });

  const makeAct = (overrides: Partial<ActivityRecord> = {}): ActivityRecord => ({
    id: 'act_today_1',
    name: '晚间阈值骑',
    date: '2026-12-30',
    sportType: 'VirtualRide',
    originProvider: 'icu_zwift',
    isStravaDerived: false,
    movingSec: 3600,
    distanceKm: 35,
    elevationM: 200,
    avgWatts: 185,
    npWatts: 205,
    intensityFactor: 0.85,
    tss: 72,
    workKj: 660,
    cpWindows: {},
    workBlocks: [],
    stimulusClass: 'tempo_threshold',
    countsAsQuality: true,
    ...overrides,
  });

  const tomorrowThr = {
    id: 'sched_tmrw_thr',
    date: '2026-12-31',
    source: 'library' as const,
    workoutId: 'w_thr_test',
    workout: makeWorkout(),
    title: '阈值进阶 3×15m',
    status: 'planned' as const,
    icuSyncedWorkoutId: 'icu_ev_777',
    createdAt: '2026-12-30T08:00:00Z',
    updatedAt: '2026-12-30T08:00:00Z',
  };

  // Recovery Z2 workout invariants
  const z2Zh = buildRecoveryZ2Workout('2026-12-31', 'zh');
  assert.equal(z2Zh.duration_seconds, 2700, 'Recovery Z2 must be exact 45m (2700s)');
  assert.equal(z2Zh.category, 'recovery');
  assert.ok(z2Zh.normalized_power_pct < 0.72);
  assert.equal(isQualityTargetWorkout(z2Zh), false, 'Recovery Z2 must never re-trigger conflict');

  // Target classification rules
  assert.equal(isQualityTargetWorkout(makeWorkout({ category: 'sweetspot', normalized_power_pct: 0.78 })), true);
  assert.equal(isQualityTargetWorkout(makeWorkout({ category: 'vo2max', normalized_power_pct: 0.76 })), true);
  assert.equal(isQualityTargetWorkout(makeWorkout({ category: 'anaerobic', normalized_power_pct: 0.74 })), true);
  assert.equal(isQualityTargetWorkout(makeWorkout({ category: 'sprint', normalized_power_pct: 0.72 })), true);
  assert.equal(isQualityTargetWorkout(makeWorkout({ category: 'endurance', tags: [], normalized_power_pct: 0.80, duration_seconds: 2400 })), true);
  assert.equal(isQualityTargetWorkout(makeWorkout({ category: 'endurance', tags: [], normalized_power_pct: 0.72, duration_seconds: 6000 })), true, 'High TSS >= 85 long endurance ride must trigger');
  assert.equal(isQualityTargetWorkout(makeWorkout({ category: 'endurance', tags: [], normalized_power_pct: 0.65, duration_seconds: 3600 })), false, 'Easy 60m Z2 must not trigger');

  // Signal A: High RPE >= 8 & high fatigue feels
  const cRpe8Zh = detectFatigueScheduleConflict({
    todayYmd: '2026-12-30',
    activities: [makeAct({ rpe: 8, subjectiveFeel: 'heavy', checkinAt: '2026-12-30T12:00:00Z' })],
    scheduledWorkouts: [tomorrowThr],
    locale: 'zh',
  });
  assert.ok(cRpe8Zh);
  assert.equal(cRpe8Zh.triggerKind, 'high_rpe');
  assert.equal(cRpe8Zh.isTomorrow, true);
  assert.equal(cRpe8Zh.targetDate, '2026-12-31');
  assert.ok(cRpe8Zh.message.includes('RPE 8') && cRpe8Zh.message.includes('阈值进阶 3×15m'));

  // Extended feel label 'exhausted' in English
  const cExhaustedEn = detectFatigueScheduleConflict({
    todayYmd: '2026-12-30',
    activities: [makeAct({ subjectiveFeel: 'exhausted' as any, rpe: 9, checkinAt: '2026-12-30T12:00:00Z' })],
    scheduledWorkouts: [tomorrowThr],
    locale: 'en',
  });
  assert.ok(cExhaustedEn);
  assert.ok(cExhaustedEn.message.includes('exhausted') && cExhaustedEn.message.includes('tomorrow'));

  // Newer 'fresh' check-in today supersedes yesterday's heavy ride
  const cSuperseded = detectFatigueScheduleConflict({
    todayYmd: '2026-12-30',
    activities: [
      makeAct({ id: 'act_yest', date: '2026-12-29', rpe: 9, subjectiveFeel: 'heavy', checkinAt: '2026-12-29T12:00:00Z' }),
      makeAct({ id: 'act_today', date: '2026-12-30', rpe: 4, subjectiveFeel: 'fresh', checkinAt: '2026-12-30T12:00:00Z' }),
    ],
    scheduledWorkouts: [tomorrowThr],
    locale: 'zh',
  });
  assert.equal(cSuperseded, null, 'Fresh check-in today must clear yesterday high-RPE signal');

  // Stale 2-day-old heavy ride must NOT trigger
  const cStale = detectFatigueScheduleConflict({
    todayYmd: '2026-12-30',
    activities: [makeAct({ id: 'act_old', date: '2026-12-28', rpe: 9, subjectiveFeel: 'heavy' })],
    scheduledWorkouts: [tomorrowThr],
    locale: 'zh',
  });
  assert.equal(cStale, null);

  // Signal B: lower_body / full_body strength (including chat auto-log); upper_core ignored
  const cUpper = detectFatigueScheduleConflict({
    todayYmd: '2026-12-30',
    activities: [],
    strengthActivities: [{ id: 's_up', date: '2026-12-30', durationMin: 30, name: '核心力量', focus: 'upper_core', source: 'chat' }],
    scheduledWorkouts: [tomorrowThr],
    locale: 'zh',
  });
  assert.equal(cUpper, null, 'upper_core strength must not trigger lower-body downgrade');

  const cLegs = detectFatigueScheduleConflict({
    todayYmd: '2026-12-30',
    activities: [],
    strengthActivities: [{ id: 's_leg', date: '2026-12-30', durationMin: 40, name: '深蹲硬拉', focus: 'lower_body', feel: 'sore', source: 'chat' }],
    scheduledWorkouts: [tomorrowThr],
    locale: 'zh',
  });
  assert.ok(cLegs);
  assert.equal(cLegs.triggerKind, 'strength_legs');
  assert.ok(cLegs.message.includes('下肢力量') && cLegs.message.includes('腿酸'));

  // Dismissed trigger key suppresses that signal, without hiding a brand-new strength signal
  const cDismissed = detectFatigueScheduleConflict({
    todayYmd: '2026-12-30',
    activities: [makeAct({ rpe: 8, subjectiveFeel: 'heavy', checkinAt: '2026-12-30T12:00:00Z' })],
    scheduledWorkouts: [tomorrowThr],
    dismissedTriggerKeys: [cRpe8Zh.triggerKey],
    locale: 'zh',
  });
  assert.equal(cDismissed, null);

  const cNewSignalAfterDismiss = detectFatigueScheduleConflict({
    todayYmd: '2026-12-30',
    activities: [makeAct({ rpe: 8, subjectiveFeel: 'heavy', checkinAt: '2026-12-30T12:00:00Z' })],
    strengthActivities: [{ id: 's_full', date: '2026-12-30', durationMin: 35, name: '全身力量', focus: 'full_body', source: 'manual' }],
    scheduledWorkouts: [tomorrowThr],
    dismissedTriggerKeys: [cRpe8Zh.triggerKey],
    locale: 'zh',
  });
  assert.ok(cNewSignalAfterDismiss);
  assert.equal(cNewSignalAfterDismiss.triggerKind, 'strength_legs');

  // Today fallback: allowed when today is un-ridden, blocked when today already has >=15m ride
  const todayThr = { ...tomorrowThr, id: 'sched_today_thr', date: '2026-12-30' };
  const cTodayFallback = detectFatigueScheduleConflict({
    todayYmd: '2026-12-30',
    activities: [],
    strengthActivities: [{ id: 's_yest_leg', date: '2026-12-29', durationMin: 40, name: '腿日', focus: 'lower_body', source: 'manual' }],
    scheduledWorkouts: [todayThr],
    locale: 'zh',
  });
  assert.ok(cTodayFallback);
  assert.equal(cTodayFallback.isTomorrow, false);
  assert.equal(cTodayFallback.targetDate, '2026-12-30');

  const cTodayAlreadyRidden = detectFatigueScheduleConflict({
    todayYmd: '2026-12-30',
    activities: [makeAct({ date: '2026-12-30', movingSec: 1800, subjectiveFeel: 'normal', rpe: 6 })],
    strengthActivities: [{ id: 's_yest_leg', date: '2026-12-29', durationMin: 40, name: '腿日', focus: 'lower_body', source: 'manual' }],
    scheduledWorkouts: [todayThr],
    locale: 'zh',
  });
  assert.equal(cTodayAlreadyRidden, null, 'Already-ridden today must not be downgraded');

  // Apply & Undo round-trip for scheduled item (preserves original workout & ICU ID)
  const appliedSched = applyFatigueDowngradeToScheduled({
    scheduledWorkouts: [tomorrowThr],
    conflict: cRpe8Zh,
    recoveryWorkout: z2Zh,
    note: 'test downgrade',
    icuEventId: 'icu_ev_777',
    icuSynced: true,
    nowIso: '2026-12-30T13:00:00Z',
  });
  assert.equal(appliedSched.nextScheduledWorkouts.length, 1);
  assert.equal(appliedSched.nextScheduledWorkouts[0].workout.duration_seconds, 2700);
  assert.equal(appliedSched.record.icuSynced, true);
  assert.equal(appliedSched.record.originalWorkout.id, 'w_thr_test');

  const restoredSched = undoFatigueDowngradeFromScheduled({
    scheduledWorkouts: appliedSched.nextScheduledWorkouts,
    record: appliedSched.record,
    restoredIcuEventId: 'icu_ev_777',
    nowIso: '2026-12-30T13:05:00Z',
  });
  assert.equal(restoredSched.length, 1);
  assert.equal(restoredSched[0].workout.id, 'w_thr_test');
  assert.equal(restoredSched[0].title, '阈值进阶 3×15m');
  assert.equal(restoredSched[0].icuSyncedWorkoutId, 'icu_ev_777');

  // Apply & Undo round-trip for activePlan (appliedToCalendar: true -> plan_override -> restore)
  const mockPlan = {
    id: 'plan_1',
    createdAt: '2026-12-28T00:00:00Z',
    appliedToCalendar: true,
    totalWeeks: 4,
    phases: [],
    input: {} as any,
    days: [
      {
        date: '2026-12-31',
        weekday: 4,
        weekIndex: 1,
        phase: 'Capacity' as const,
        dayType: 'quality' as const,
        title: '甜区强化 2×20m',
        purpose: 'SS build',
        stimulusTag: 'sweetspot',
        workout: makeWorkout({ id: 'w_ss_plan', name: '甜区强化 2×20m', category: 'sweetspot', normalized_power_pct: 0.84 }),
        icuSyncedWorkoutId: 'icu_plan_99',
        nutrition: {} as any,
      },
    ],
  };
  const cPlan = detectFatigueScheduleConflict({
    todayYmd: '2026-12-30',
    activities: [makeAct({ rpe: 8, subjectiveFeel: 'heavy', checkinAt: '2026-12-30T12:00:00Z' })],
    activePlan: mockPlan,
    locale: 'zh',
  });
  assert.ok(cPlan);
  assert.equal(cPlan.targetOrigin, 'race_plan');
  assert.equal(cPlan.icuSyncedWorkoutId, 'icu_plan_99');

  const appliedPlan = applyFatigueDowngradeToScheduled({
    scheduledWorkouts: [],
    conflict: cPlan,
    recoveryWorkout: z2Zh,
    note: 'override test',
    icuEventId: 'icu_plan_99',
    icuSynced: true,
    overrideItemId: 'sched_override_1',
  });
  assert.equal(appliedPlan.nextScheduledWorkouts.length, 1);
  assert.equal(appliedPlan.nextScheduledWorkouts[0].source, 'plan_override');
  // Once overridden, conflict engine must see Z2 override and NOT re-trigger
  const cAfterOverride = detectFatigueScheduleConflict({
    todayYmd: '2026-12-30',
    activities: [makeAct({ rpe: 8, subjectiveFeel: 'heavy', checkinAt: '2026-12-30T12:00:00Z' })],
    scheduledWorkouts: appliedPlan.nextScheduledWorkouts,
    activePlan: mockPlan,
    locale: 'zh',
  });
  assert.equal(cAfterOverride, null, 'plan_override with 45m Z2 must suppress original activePlan conflict');

  // Undo removes plan_override so original activePlan day reappears
  const restoredPlanSched = undoFatigueDowngradeFromScheduled({
    scheduledWorkouts: appliedPlan.nextScheduledWorkouts,
    record: appliedPlan.record,
  });
  assert.equal(restoredPlanSched.length, 0);
  const cAfterPlanUndo = detectFatigueScheduleConflict({
    todayYmd: '2026-12-30',
    activities: [makeAct({ rpe: 8, subjectiveFeel: 'heavy', checkinAt: '2026-12-30T12:00:00Z' })],
    scheduledWorkouts: restoredPlanSched,
    activePlan: mockPlan,
    locale: 'zh',
  });
  assert.ok(cAfterPlanUndo);
  assert.equal(cAfterPlanUndo.targetTitle, '甜区强化 2×20m');

  // Unapplied draft activePlan must NOT trigger
  const cDraft = detectFatigueScheduleConflict({
    todayYmd: '2026-12-30',
    activities: [makeAct({ rpe: 8, subjectiveFeel: 'heavy' })],
    activePlan: { ...mockPlan, appliedToCalendar: false },
    locale: 'zh',
  });
  assert.equal(cDraft, null);
}

// 65. Post-Ride Recovery Meal Prescription Engine (P3)
{
  const makeFuelRide = (over: Partial<ActivityRecord> = {}) => ({
    id: 'act_fuel_1',
    name: '傍晚间歇',
    date: '2026-12-30',
    movingSec: 5400,
    workKj: 1000,
    avgWatts: 185,
    avgHr: 150,
    tss: 90,
    intensityFactor: 0.88,
    countsAsQuality: true,
    distanceKm: 42,
    ...over,
  });

  const makeSchedWorkout = (over: Partial<Workout> = {}): Workout => ({
    id: 'w_fuel_tmr',
    name: '阈值进阶 3×15m',
    description: '',
    category: 'threshold',
    source: 'test',
    sportType: 'bike',
    tags: ['threshold'],
    author: 'test',
    duration_seconds: 3600,
    normalized_power_pct: 0.9,
    blocks: [],
    raw_zwo_file: '',
    ...over,
  });

  // (a) Real workKj, maintain, no tomorrow ride
  const rxMaintain = calculatePostRideRecoveryFuel({
    ride: makeFuelRide(),
    weightKg: 65,
    ftp: 240,
    goal: 'maintain',
    todayYmd: '2026-12-30',
    locale: 'zh',
  });
  assert.ok(rxMaintain);
  assert.equal(rxMaintain.workKj, 1000);
  assert.equal(rxMaintain.energyEstimated, false);
  assert.equal(rxMaintain.hasTomorrowQuality, false);
  assert.equal(rxMaintain.showFatLossProtectNote, false);
  assert.equal(rxMaintain.carbG, 65);
  assert.equal(rxMaintain.cookedRiceBowls, 1.5);
  assert.equal(rxMaintain.proteinG, 25);
  assert.equal(rxMaintain.needsElectrolytes, true);
  assert.equal(rxMaintain.fluidMl, 800);
  assert.ok(rxMaintain.prescriptionLine.startsWith('下顿恢复餐：'));
  assert.ok(rxMaintain.prescriptionLine.includes('约 1.5 碗熟米饭（~65g 碳水）+ 25g 瘦肉/鸡蛋蛋白'));
  assert.ok(rxMaintain.prescriptionLine.includes('800ml 电解质水'));
  assert.ok(rxMaintain.askPrompt.includes('1000 kJ') && rxMaintain.askPrompt.includes('65g 碳水'));

  // (b) Fat loss + high burn (>= 700 kJ): MUST protect recovery carbs & show counter-intuitive note
  const rxFatLossHigh = calculatePostRideRecoveryFuel({
    ride: makeFuelRide({ workKj: 850, movingSec: 4200, distanceKm: 32 }),
    weightKg: 65,
    goal: 'fat_loss',
    todayYmd: '2026-12-30',
    locale: 'zh',
  });
  assert.ok(rxFatLossHigh);
  assert.equal(rxFatLossHigh.showFatLossProtectNote, true);
  assert.ok(rxFatLossHigh.fatLossProtectNote?.includes('减脂也别省这顿主食'));
  assert.ok(rxFatLossHigh.proteinG >= rxMaintain.proteinG);

  // (c) Fat loss + light short ride (< 700 kJ) + no tomorrow quality -> no protect note, carbs gently trimmed, no electrolytes
  const rxFatLossLight = calculatePostRideRecoveryFuel({
    ride: makeFuelRide({ workKj: 400, movingSec: 2700, distanceKm: 20, countsAsQuality: false, intensityFactor: 0.65 }),
    weightKg: 65,
    goal: 'fat_loss',
    todayYmd: '2026-12-30',
    locale: 'zh',
  });
  const rxMaintainLight = calculatePostRideRecoveryFuel({
    ride: makeFuelRide({ workKj: 400, movingSec: 2700, distanceKm: 20, countsAsQuality: false, intensityFactor: 0.65 }),
    weightKg: 65,
    goal: 'maintain',
    todayYmd: '2026-12-30',
    locale: 'zh',
  });
  assert.ok(rxFatLossLight && rxMaintainLight);
  assert.equal(rxFatLossLight.showFatLossProtectNote, false);
  assert.equal(rxFatLossLight.fatLossProtectNote, null);
  assert.equal(rxFatLossLight.needsElectrolytes, false);
  assert.ok(rxFatLossLight.carbG < rxMaintainLight.carbG, 'Light fat_loss ride should trim carbs vs maintain');

  // (d) Fat loss + light ride + tomorrow quality ride -> MUST protect carbs & boost carbG
  const rxFatLossTomorrowQ = calculatePostRideRecoveryFuel({
    ride: makeFuelRide({ workKj: 400, movingSec: 2700, distanceKm: 20, countsAsQuality: false, intensityFactor: 0.65 }),
    weightKg: 65,
    goal: 'fat_loss',
    todayYmd: '2026-12-30',
    scheduledWorkouts: [
      {
        id: 'sch_tmr_q',
        date: '2026-12-31',
        source: 'library',
        workout: makeSchedWorkout(),
        title: '阈值进阶 3×15m',
        status: 'planned',
        createdAt: '2026-12-30T00:00:00Z',
        updatedAt: '2026-12-30T00:00:00Z',
      },
    ],
    locale: 'zh',
  });
  assert.ok(rxFatLossTomorrowQ);
  assert.equal(rxFatLossTomorrowQ.hasTomorrowQuality, true);
  assert.equal(rxFatLossTomorrowQ.tomorrowRideType, 'quality');
  assert.equal(rxFatLossTomorrowQ.showFatLossProtectNote, true);
  assert.ok(rxFatLossTomorrowQ.carbG > rxFatLossLight.carbG);
  assert.ok(rxFatLossTomorrowQ.fatLossProtectNote?.includes('明日有强度课'));

  // (e) Applied activePlan tomorrow long ride triggers, unapplied draft does NOT, P2 Z2 override suppresses it
  const longPlan = {
    id: 'plan_fuel',
    createdAt: '2026-12-28T00:00:00Z',
    appliedToCalendar: true,
    totalWeeks: 4,
    phases: [],
    input: {} as any,
    days: [
      {
        date: '2026-12-31',
        weekday: 4,
        weekIndex: 1,
        phase: 'Capacity' as const,
        dayType: 'long' as const,
        title: '周末 3h 有氧长骑',
        purpose: 'endurance',
        stimulusTag: 'endurance',
        workout: makeSchedWorkout({ id: 'w_long_plan', category: 'endurance', duration_seconds: 10800, normalized_power_pct: 0.68 }),
        nutrition: {} as any,
      },
    ],
  };
  const rxPlanLong = calculatePostRideRecoveryFuel({
    ride: makeFuelRide({ workKj: 400, movingSec: 2700, distanceKm: 20 }),
    weightKg: 65,
    goal: 'fat_loss',
    activePlan: longPlan,
    todayYmd: '2026-12-30',
    locale: 'en',
  });
  assert.ok(rxPlanLong);
  assert.equal(rxPlanLong.hasTomorrowQuality, true);
  assert.equal(rxPlanLong.tomorrowRideType, 'long');
  assert.ok(rxPlanLong.fatLossProtectNote?.includes('long ride tomorrow'));

  const rxDraftIgnored = calculatePostRideRecoveryFuel({
    ride: makeFuelRide({ workKj: 400, movingSec: 2700, distanceKm: 20 }),
    weightKg: 65,
    goal: 'fat_loss',
    activePlan: { ...longPlan, appliedToCalendar: false },
    todayYmd: '2026-12-30',
    locale: 'en',
  });
  assert.ok(rxDraftIgnored);
  assert.equal(rxDraftIgnored.hasTomorrowQuality, false);

  const rxOverriddenByZ2 = calculatePostRideRecoveryFuel({
    ride: makeFuelRide({ workKj: 400, movingSec: 2700, distanceKm: 20 }),
    weightKg: 65,
    goal: 'fat_loss',
    activePlan: longPlan,
    scheduledWorkouts: [
      {
        id: 'sch_ovr',
        date: '2026-12-31',
        source: 'plan_override',
        workout: buildRecoveryZ2Workout('2026-12-31', 'zh'),
        title: '45m Z2 排酸恢复骑',
        status: 'planned',
        createdAt: '2026-12-30T00:00:00Z',
        updatedAt: '2026-12-30T00:00:00Z',
      },
    ],
    todayYmd: '2026-12-30',
    locale: 'zh',
  });
  assert.ok(rxOverriddenByZ2);
  assert.equal(rxOverriddenByZ2.hasTomorrowQuality, false, 'P2 Z2 plan_override must suppress tomorrow long/quality demand');

  // (f) No-power HR+duration fallback & performance boost & historical wording
  const rxNoPowerHr = calculatePostRideRecoveryFuel({
    ride: makeFuelRide({ workKj: 0, avgWatts: 0, avgHr: 152, movingSec: 5400, distanceKm: 35 }),
    weightKg: 65,
    goal: 'performance',
    daysSinceRide: 2,
    todayYmd: '2026-12-30',
    locale: 'zh',
  });
  assert.ok(rxNoPowerHr);
  assert.equal(rxNoPowerHr.energyEstimated, true);
  assert.ok(rxNoPowerHr.workKj >= 700 && rxNoPowerHr.workKj <= 850, `Expected ~765 kJ HR est, got ${rxNoPowerHr.workKj}`);
  assert.ok(rxNoPowerHr.askPrompt.includes('无功率按时长心率估算'));
  assert.ok(rxNoPowerHr.prescriptionLine.startsWith('练后恢复餐参考：'));

  const rxPerf = calculatePostRideRecoveryFuel({
    ride: makeFuelRide(),
    weightKg: 65,
    goal: 'performance',
    todayYmd: '2026-12-30',
    locale: 'en',
  });
  assert.ok(rxPerf && rxPerf.carbG > rxMaintain.carbG);
  assert.ok(rxPerf.prescriptionLine.startsWith('Recovery meal:'));

  // (g) No-power & no-HR fallback and 0s ride guard
  const rxNoPowerNoHr = calculatePostRideRecoveryFuel({
    ride: makeFuelRide({ workKj: 0, avgWatts: 0, avgHr: null, movingSec: 3600, countsAsQuality: false, intensityFactor: 0.7 }),
    weightKg: 65,
    goal: 'maintain',
    todayYmd: '2026-12-30',
    locale: 'zh',
  });
  assert.ok(rxNoPowerNoHr && rxNoPowerNoHr.energyEstimated && rxNoPowerNoHr.workKj > 300);

  const rxZero = calculatePostRideRecoveryFuel({
    ride: makeFuelRide({ workKj: 0, avgWatts: 0, movingSec: 0 }),
    weightKg: 65,
    goal: 'maintain',
    todayYmd: '2026-12-30',
  });
  assert.equal(rxZero, null);
}

// 69. Scheduled Workout Auto-Reconciliation, Reversible Dynamic Adjustment & Unapply ICU Selection
{
  const aspenWorkout: Workout = {
    id: 'w_aspen_45',
    name: '轻松恢复 45m · Aspen',
    description: 'Easy spin',
    category: 'recovery',
    source: 'CyclingHub',
    sportType: 'bike',
    tags: ['recovery'],
    author: 'CyclingHub',
    duration_seconds: 2700,
    normalized_power_pct: 0.56,
    blocks: [{ type: 'SteadyState', duration: 2700, power: 0.56 }],
    raw_zwo_file: '',
  };
  const vo2Workout: Workout = {
    id: 'w_vo2_5x4',
    name: 'VO2max 5×4m',
    description: 'Hard intervals',
    category: 'vo2max',
    source: 'CyclingHub',
    sportType: 'bike',
    tags: ['vo2max'],
    author: 'CyclingHub',
    duration_seconds: 3600,
    normalized_power_pct: 0.9,
    blocks: [{ type: 'SteadyState', duration: 3600, power: 0.9 }],
    raw_zwo_file: '',
  };
  const baseAct = (over: Partial<ActivityRecord>): ActivityRecord => ({
    id: 'act_base',
    name: 'Morning Ride',
    date: '2026-12-30',
    sportType: 'VirtualRide',
    originProvider: 'fit_upload',
    isStravaDerived: false,
    movingSec: 2700,
    distanceKm: 24,
    elevationM: 120,
    avgWatts: 170,
    npWatts: 187,
    intensityFactor: 0.56,
    tss: 24,
    workKj: 460,
    avgHr: 132,
    decouplingPct: null,
    cpWindows: {},
    workBlocks: [],
    stimulusClass: 'recovery',
    countsAsQuality: false,
    ...over,
  });

  // (a) Name match picks exact Aspen ride over an unrelated generic ride even if shorter >= 600s
  const unrelatedLong = baseAct({ id: 'act_other', name: 'Commute Spin', movingSec: 2800, tss: 26 });
  const aspenRide = baseAct({
    id: 'act_aspen',
    name: 'Zwift_Intervals_icu_轻松恢复_45m_Aspen',
    movingSec: 2700,
    npWatts: 187,
    tss: 24,
  });
  const bestAspen = findBestActivityMatchForWorkout({
    title: '轻松恢复 45m · Aspen',
    workout: aspenWorkout,
    dayActivities: [unrelatedLong, aspenRide],
    ftp: 250,
  });
  assert.equal(bestAspen?.id, 'act_aspen');

  // (b) Reconcile persists completedActivityId, ignores short name match (<600s), skips 'skipped', preserves manual completed without id
  const shortAspen = baseAct({ id: 'act_short', name: 'Aspen warmup', movingSec: 400, tss: 5 });
  const durOnlyMatch = baseAct({ id: 'act_dur', name: 'Unrelated spin', movingSec: 2200, tss: 10 });
  const tssOnlyMatch = baseAct({ id: 'act_tss', name: 'Hard short effort', movingSec: 900, tss: 50 });
  const stateObj = {
    profile: { ftp: 250 },
    activities: [aspenRide, shortAspen, durOnlyMatch, tssOnlyMatch],
    scheduledWorkouts: [
      {
        id: 'sch_1',
        date: '2026-12-30',
        source: 'today_coach' as const,
        workout: aspenWorkout,
        title: '轻松恢复 45m · Aspen',
        status: 'planned' as const,
        createdAt: '2026-12-30T08:38:00Z',
        updatedAt: '2026-12-30T08:38:00Z',
      },
      {
        id: 'sch_skip',
        date: '2026-12-30',
        source: 'library' as const,
        workout: aspenWorkout,
        title: 'Skipped workout',
        status: 'skipped' as const,
        createdAt: '2026-12-30T08:38:00Z',
        updatedAt: '2026-12-30T08:38:00Z',
      },
      {
        id: 'sch_manual_done',
        date: '2026-12-28',
        source: 'library' as const,
        workout: aspenWorkout,
        title: 'Manual done no activityId',
        status: 'completed' as const,
        createdAt: '2026-12-28T08:00:00Z',
        updatedAt: '2026-12-28T08:00:00Z',
      },
      {
        id: 'sch_dur',
        date: '2026-12-29',
        source: 'library' as const,
        workout: { ...vo2Workout, duration_seconds: 3600 },
        title: 'Tempo 60m',
        status: 'planned' as const,
        createdAt: '2026-12-29T08:00:00Z',
        updatedAt: '2026-12-29T08:00:00Z',
      },
    ],
  };
  stateObj.activities.push(
    baseAct({ id: 'act_d29_tss', date: '2026-12-29', name: 'Hill effort', movingSec: 1200, tss: 50 })
  );
  const rec1 = reconcileScheduledWorkoutsWithActivities(stateObj);
  assert.equal(rec1.reconciledCount, 2);
  assert.equal(rec1.revertedCount, 0);
  assert.equal(stateObj.scheduledWorkouts[0].status, 'completed');
  assert.equal(stateObj.scheduledWorkouts[0].completedActivityId, 'act_aspen');
  assert.equal(stateObj.scheduledWorkouts[1].status, 'skipped');
  assert.equal(stateObj.scheduledWorkouts[2].status, 'completed');
  assert.equal(stateObj.scheduledWorkouts[2].completedActivityId, undefined);
  assert.equal(stateObj.scheduledWorkouts[3].status, 'completed');
  assert.equal(stateObj.scheduledWorkouts[3].completedActivityId, 'act_d29_tss');

  // Re-running is idempotent
  const recIdem = reconcileScheduledWorkoutsWithActivities(stateObj);
  assert.equal(recIdem.changed, false);

  // Deleting linked activity on a day with no other matching ride reverts to 'planned' & clears completedActivityId
  stateObj.activities = stateObj.activities.filter((a) => a.id !== 'act_d29_tss');
  const recRev = reconcileScheduledWorkoutsWithActivities(stateObj);
  assert.equal(recRev.revertedCount, 1);
  assert.equal(stateObj.scheduledWorkouts[3].status, 'planned');
  assert.equal(stateObj.scheduledWorkouts[3].completedActivityId, null);
  // Manual completed without id stays completed!
  assert.equal(stateObj.scheduledWorkouts[2].status, 'completed');

  // Short-duration-only (<600s) name match does NOT trigger completion
  const shortOnlyState = {
    profile: { ftp: 250 },
    activities: [baseAct({ id: 'act_tiny', date: '2026-12-27', name: 'Aspen test', movingSec: 300, tss: 3 })],
    scheduledWorkouts: [
      {
        id: 'sch_tiny',
        date: '2026-12-27',
        source: 'today_coach' as const,
        workout: aspenWorkout,
        title: '轻松恢复 45m · Aspen',
        status: 'planned' as const,
        createdAt: '2026-12-27T08:00:00Z',
        updatedAt: '2026-12-27T08:00:00Z',
      },
    ],
  };
  assert.equal(reconcileScheduledWorkoutsWithActivities(shortOnlyState).changed, false);
  assert.equal(shortOnlyState.scheduledWorkouts[0].status, 'planned');

  // (c) Store integration: getSafeClientState auto-heals and persists completed status
  const prevDataDir = process.env.DATA_DIR;
  const isoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chub-reconcile-'));
  try {
    process.env.DATA_DIR = isoDir;
    resetMultiUserDbCache();
    const u = createUserAccount({
      account: 'youyuzhou@test.local',
      accountKind: 'email',
      nickname: 'Youyuzhou',
      ftp: 250,
    });
    upsertRealActivities(u.id, [aspenRide]);
    addScheduledWorkout(u.id, {
      date: '2026-12-30',
      source: 'today_coach',
      workoutId: aspenWorkout.id,
      workout: aspenWorkout,
      title: '轻松恢复 45m · Aspen',
    });
    const safe = getSafeClientState(u.id);
    assert.equal(safe.scheduledWorkouts[0].status, 'completed');
    assert.equal(safe.scheduledWorkouts[0].completedActivityId, 'act_aspen');
    // Re-read from store confirms persisted
    assert.equal(getUserState(u.id).scheduledWorkouts[0].status, 'completed');
  } finally {
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
    resetMultiUserDbCache();
    fs.rmSync(isoDir, { recursive: true, force: true });
  }

  // (d) Dynamic adjustment snapshot + undo full round-trip
  const origDay: any = {
    date: '2026-12-31',
    weekday: 4,
    weekIndex: 1,
    phase: 'Build',
    dayType: 'quality',
    title: 'VO2max 5×4m',
    purpose: 'Push VO2 ceiling',
    stimulusTag: 'vo2max',
    workoutId: vo2Workout.id,
    workout: vo2Workout,
    nutrition: { date: '2026-12-31', trainingKj: 750, targetKcal: 2600 },
    icuSyncedWorkoutId: 'icu_ev_101',
  };
  origDay.preReplacementSnapshot = snapshotPlanDay(origDay);
  // Overwrite as replacement
  origDay.dayType = 'easy';
  origDay.title = '动态调课｜轻松有氧恢复 60m';
  origDay.purpose = 'Replaced by heavy outdoor ride';
  origDay.stimulusTag = 'revised_dynamic_recovery';
  origDay.workoutId = aspenWorkout.id;
  origDay.workout = aspenWorkout;
  origDay.replacedByActivityId = 'act_heavy_1';
  origDay.replacementReason = 'Fatigue guard';
  origDay.nutrition = { date: '2026-12-31', trainingKj: 400, targetKcal: 2200 };

  const fakePlan: any = {
    id: 'p_undo',
    createdAt: '2026-12-30T14:00:00Z',
    totalWeeks: 4,
    phases: [],
    input: { raceName: 'VO2max Block', raceDate: '2027-01-24', goalMode: 'improvement' },
    days: [origDay],
    dismissedDynamicAlertKeys: ['act_heavy_1:2026-12-31'],
    lastAppliedReplacement: {
      targetDate: '2026-12-31',
      activityId: 'act_heavy_1',
      originalTitle: 'VO2max 5×4m',
      replacedTitle: '动态调课｜轻松有氧恢复 60m',
      appliedAt: '2026-12-30T14:10:25Z',
    },
  };
  const foundUndo = findUndoableReplacementTarget(fakePlan);
  assert.equal(foundUndo?.date, '2026-12-31');
  assert.equal(restorePlanDayFromSnapshot(foundUndo!), true);
  fakePlan.lastAppliedReplacement = null;
  assert.equal(origDay.dayType, 'quality');
  assert.equal(origDay.title, 'VO2max 5×4m');
  assert.equal(origDay.purpose, 'Push VO2 ceiling');
  assert.equal(origDay.stimulusTag, 'vo2max');
  assert.equal(origDay.workoutId, vo2Workout.id);
  assert.equal(origDay.workout.name, 'VO2max 5×4m');
  assert.equal(origDay.nutrition.targetKcal, 2600);
  assert.equal(origDay.icuSyncedWorkoutId, 'icu_ev_101');
  assert.equal(origDay.preReplacementSnapshot, undefined);
  assert.equal(origDay.replacedByActivityId, undefined);
  assert.equal(origDay.replacementReason, undefined);
  assert.deepEqual(fakePlan.dismissedDynamicAlertKeys, ['act_heavy_1:2026-12-31']);

  // (e) selectUnriddenIcuSyncedDaysForRemoval only selects future/today unridden days with icuSyncedWorkoutId
  const planDaysForUnapply: any[] = [
    { date: '2026-12-29', title: 'Past Ride', workout: vo2Workout, icuSyncedWorkoutId: 'icu_past' },
    { date: '2026-12-30', title: '轻松恢复 45m · Aspen', workout: aspenWorkout, icuSyncedWorkoutId: 'icu_today_done' },
    { date: '2026-12-31', title: 'VO2max 5×4m', workout: vo2Workout, icuSyncedWorkoutId: 'icu_future_1' },
    { date: '2027-01-01', title: 'Endurance', workout: aspenWorkout },
    { date: '2027-01-02', title: 'Threshold', workout: vo2Workout, icuSyncedWorkoutId: 'icu_future_2' },
  ];
  const removable = selectUnriddenIcuSyncedDaysForRemoval(
    planDaysForUnapply,
    [aspenRide],
    250,
    '2026-12-30'
  );
  assert.deepEqual(
    removable.map((d) => d.icuSyncedWorkoutId),
    ['icu_future_1', 'icu_future_2']
  );
}

// ── 67. Idempotent scheduled workout deduplication & legacy self-healing ─
{
  const isoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chub-sched-dedup-'));
  const prevDataDir = process.env.DATA_DIR;
  process.env.DATA_DIR = isoDir;
  resetMultiUserDbCache();
  try {
    const fondoWorkout: any = {
      id: 'Fondo_W1D2_Intervals',
      name: '格兰芬多间歇 55m · 节奏切换',
      category: 'threshold',
      duration_seconds: 3300,
      normalized_power_pct: 0.88,
      blocks: [
        { type: 'warmup', duration_seconds: 600, start_power_pct: 0.55, end_power_pct: 0.7 },
        { type: 'steady', duration_seconds: 1200, start_power_pct: 0.88, end_power_pct: 0.88 },
      ],
    };

    const u = createUserAccount({
      account: 'm4yhow@test.local',
      accountKind: 'email',
      nickname: 'M4YHOW',
      weightKg: 68,
      ftp: 260,
    });

    // (a) First schedule via today_coach with ICU event ID & note
    const first = upsertScheduledWorkout(u.id, {
      date: '2026-12-31',
      source: 'today_coach',
      workoutId: fondoWorkout.id,
      workout: fondoWorkout,
      title: fondoWorkout.name,
      notes: '来自首页私教初诊推荐',
      icuSyncedWorkoutId: 'icu_ev_fondo_1',
    });
    assert.equal(first.deduplicated, false);
    assert.equal(getUserState(u.id).scheduledWorkouts.length, 1);

    // (b) Second schedule 20s later via library without notes or ICU event ID -> idempotent merge
    const second = upsertScheduledWorkout(u.id, {
      date: '2026-12-31',
      source: 'library',
      workoutId: fondoWorkout.id,
      workout: fondoWorkout,
      title: fondoWorkout.name,
    });
    assert.equal(second.deduplicated, true);
    assert.equal(second.item.id, first.item.id);
    assert.equal(second.item.source, 'today_coach');
    assert.equal(second.item.icuSyncedWorkoutId, 'icu_ev_fondo_1');
    assert.equal(second.item.notes, '来自首页私教初诊推荐');
    assert.equal(getUserState(u.id).scheduledWorkouts.length, 1);

    // (c) Mark completed, then re-schedule same workout with new note -> preserves completed & merges note
    updateScheduledWorkout(u.id, first.item.id, {
      status: 'completed',
      completedActivityId: 'act_fondo_done',
    });
    const third = upsertScheduledWorkout(u.id, {
      date: '2026-12-31',
      source: 'library',
      workoutId: fondoWorkout.id,
      workout: fondoWorkout,
      title: fondoWorkout.name,
      notes: '补做说明',
    });
    assert.equal(third.deduplicated, true);
    assert.equal(third.item.id, first.item.id);
    assert.equal(third.item.status, 'completed');
    assert.equal(third.item.completedActivityId, 'act_fondo_done');
    assert.equal(third.item.icuSyncedWorkoutId, 'icu_ev_fondo_1');
    assert.ok(third.item.notes?.includes('来自首页私教初诊推荐') && third.item.notes?.includes('补做说明'));

    // (d) Same workout on a different date creates a distinct entry
    const nextDay = addScheduledWorkout(u.id, {
      date: '2027-01-01',
      source: 'library',
      workoutId: fondoWorkout.id,
      workout: fondoWorkout,
      title: fondoWorkout.name,
    });
    assert.notEqual(nextDay.id, first.item.id);
    assert.equal(getUserState(u.id).scheduledWorkouts.length, 2);

    // (e) No standard workout ID: normalized title dedupes, while skipped row does NOT block new planned row
    const noIdWorkoutA: any = { id: '', name: 'Sweet Spot 2x20m', category: 'sweetspot', duration_seconds: 3600, normalized_power_pct: 0.88, blocks: [] };
    const noIdWorkoutB: any = { id: '', name: '  sweet   spot 2x20m ', category: 'sweetspot', duration_seconds: 3600, normalized_power_pct: 0.88, blocks: [] };
    const noIdFirst = upsertScheduledWorkout(u.id, {
      date: '2027-01-02',
      source: 'custom',
      workoutId: '',
      workout: noIdWorkoutA,
      title: 'Sweet Spot 2x20m',
    });
    const noIdSecond = upsertScheduledWorkout(u.id, {
      date: '2027-01-02',
      source: 'custom',
      workoutId: '',
      workout: noIdWorkoutB,
      title: '  sweet   spot 2x20m ',
      icuSyncedWorkoutId: 'icu_noid_88',
    });
    assert.equal(noIdSecond.deduplicated, true);
    assert.equal(noIdSecond.item.id, noIdFirst.item.id);
    assert.equal(noIdSecond.item.icuSyncedWorkoutId, 'icu_noid_88');

    // Mark skipped, then add same workout again -> creates fresh planned item without touching skipped
    updateScheduledWorkout(u.id, noIdFirst.item.id, { status: 'skipped' });
    const afterSkipped = upsertScheduledWorkout(u.id, {
      date: '2027-01-02',
      source: 'custom',
      workoutId: '',
      workout: noIdWorkoutA,
      title: 'Sweet Spot 2x20m',
    });
    assert.equal(afterSkipped.deduplicated, false);
    assert.notEqual(afterSkipped.item.id, noIdFirst.item.id);
    assert.equal(afterSkipped.item.status, 'planned');

    // (f) Legacy dirty DB self-healing via loadMultiUserDb / getSafeClientState persists to disk across cache reset
    const dirtySt = getUserState(u.id);
    dirtySt.activities = [
      {
        id: 'act_legacy_done',
        name: '格兰芬多间歇 55m · 节奏切换',
        date: '2026-12-31',
        sportType: 'VirtualRide',
        originProvider: 'icu_zwift',
        isStravaDerived: false,
        movingSec: 3300,
        distanceKm: 32,
        elevationM: 220,
        avgWatts: 215,
        npWatts: 229,
        intensityFactor: 0.88,
        tss: 71,
        workKj: 710,
        avgHr: 158,
        decouplingPct: 2.1,
        cpWindows: {},
        workBlocks: [],
        stimulusClass: 'tempo_threshold',
        countsAsQuality: true,
      },
    ];
    dirtySt.scheduledWorkouts = [
      {
        id: 'sched_legacy_lib',
        date: '2026-12-31',
        source: 'library',
        workoutId: 'Fondo_W1D2_Intervals',
        workout: fondoWorkout,
        title: fondoWorkout.name,
        status: 'planned',
        icuSyncedWorkoutId: 'icu_legacy_999',
        createdAt: '2026-12-31T00:01:00.000Z',
        updatedAt: '2026-12-31T00:01:00.000Z',
      },
      {
        id: 'sched_legacy_coach',
        date: '2026-12-31',
        source: 'today_coach',
        workoutId: 'Fondo_W1D2_Intervals',
        workout: fondoWorkout,
        title: fondoWorkout.name,
        notes: '保留原备注',
        status: 'completed',
        completedActivityId: 'act_legacy_done',
        createdAt: '2026-12-31T00:00:40.000Z',
        updatedAt: '2026-12-31T00:00:40.000Z',
      },
    ];
    saveUserState(u.id, dirtySt);
    resetMultiUserDbCache();

    const healed = getSafeClientState(u.id);
    assert.equal(healed.scheduledWorkouts.length, 1);
    assert.equal(healed.scheduledWorkouts[0].id, 'sched_legacy_coach');
    assert.equal(healed.scheduledWorkouts[0].status, 'completed');
    assert.equal(healed.scheduledWorkouts[0].completedActivityId, 'act_legacy_done');
    assert.equal(healed.scheduledWorkouts[0].icuSyncedWorkoutId, 'icu_legacy_999');
    assert.equal(healed.scheduledWorkouts[0].notes, '保留原备注');

    // Confirm persisted to disk
    resetMultiUserDbCache();
    assert.equal(getUserState(u.id).scheduledWorkouts.length, 1);
    assert.equal(getUserState(u.id).scheduledWorkouts[0].icuSyncedWorkoutId, 'icu_legacy_999');

    // (g) Frontend lookup helper & pure dedupe check
    assert.ok(findScheduledWorkoutOnDate(healed.scheduledWorkouts, '2026-12-31', fondoWorkout));
    assert.equal(findScheduledWorkoutOnDate(healed.scheduledWorkouts, '2027-01-05', fondoWorkout), null);
    assert.equal(
      dedupeScheduledWorkouts([
        { ...healed.scheduledWorkouts[0], id: 'dup_1', status: 'skipped' },
        { ...healed.scheduledWorkouts[0], id: 'dup_2', status: 'planned' },
      ]).removedCount,
      0
    );
  } finally {
    if (prevDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDataDir;
    resetMultiUserDbCache();
    fs.rmSync(isoDir, { recursive: true, force: true });
  }
}

// 68. 4-Week Limiter Block Check-in Progress & Free Week 1 Unlock / Weeks 2-4 Lock
{
  const plan4Wk = generateRacePlan({
    input: {
      goalMode: 'improvement',
      targetLimiter: 'vo2max',
      durationWeeks: 4,
      raceName: 'VO2max 4 周定向突破',
      raceDate: '2027-02-28',
      raceType: 'climb',
      distanceKm: 35,
      elevationM: 950,
      weeklyHours: 6.5,
      availableDays: [2, 4, 6, 7],
      strengthDays: [],
      weekendHardRide: false,
      weightKg: 66,
      ftp: 240,
      startDate: '2027-02-01',
    },
    catalog: [repeatFixtureWorkout],
  });
  plan4Wk.appliedToCalendar = true;
  plan4Wk.appliedAt = '2027-02-01T08:00:00.000Z';

  const nonRestDays = plan4Wk.days.filter((d) => d.dayType !== 'rest');
  const wk1NonRest = nonRestDays.filter((d) => d.weekIndex === 1);
  assert.ok(wk1NonRest.length >= 2, '4-week plan should have at least 2 Week-1 sessions');
  const dayA = wk1NonRest[0];
  const dayB = wk1NonRest[1];

  const actCheckedIn: any = {
    id: 'act_blk_done',
    name: dayA.title,
    date: dayA.date,
    sportType: 'VirtualRide',
    originProvider: 'icu_zwift',
    isStravaDerived: false,
    movingSec: 3600,
    distanceKm: 30,
    elevationM: 180,
    avgWatts: 195,
    npWatts: 210,
    intensityFactor: 0.88,
    tss: 77,
    workKj: 702,
    cpWindows: {},
    workBlocks: [],
    stimulusClass: 'vo2_climb',
    countsAsQuality: true,
    subjectiveFeel: 'normal',
    rpe: 7,
  };
  const actNeedsFeel: any = {
    id: 'act_blk_needs_feel',
    name: dayB.title,
    date: dayB.date,
    sportType: 'VirtualRide',
    originProvider: 'icu_zwift',
    isStravaDerived: false,
    movingSec: 2700,
    distanceKm: 24,
    elevationM: 120,
    avgWatts: 175,
    npWatts: 187,
    intensityFactor: 0.78,
    tss: 46,
    workKj: 472,
    cpWindows: {},
    workBlocks: [],
    stimulusClass: 'tempo_threshold',
    countsAsQuality: false,
  };

  // Free user: 1 checked-in + 1 ridden without feel in Week 1 -> Weeks 2-4 locked, unlock CTA visible
  const progFree = computeBlockCheckinProgress({
    activePlan: plan4Wk,
    activities: [actCheckedIn, actNeedsFeel],
    ftp: 240,
    todayYmd: dayB.date,
    isPro: false,
  });
  assert.equal(progFree.goalMode, 'improvement');
  assert.equal(progFree.currentWeekIndex, 1);
  assert.equal(progFree.checkedInInWeek, 1);
  assert.equal(progFree.riddenInWeek, 2);
  assert.equal(progFree.totalInWeek, wk1NonRest.length);
  assert.equal(progFree.checkedInTotal, 1);
  assert.equal(progFree.totalSessions, nonRestDays.length);
  assert.equal(progFree.hasLockedWeeks, true);
  assert.equal(progFree.showUnlockProCta, true);
  assert.equal(progFree.pendingFeelActivity?.activity.id, 'act_blk_needs_feel');
  assert.equal(progFree.pendingFeelActivity?.isYesterday, false);
  assert.equal(progFree.pendingFeelActivity?.matchesPlannedDay, true);
  assert.ok(progFree.allSessions.filter((s) => s.weekIndex > 1).every((s) => s.status === 'locked'));

  // After 3s feel check-in on Day B: checked-in increments immediately and pending row clears
  const actBChecked = { ...actNeedsFeel, subjectiveFeel: 'fresh' as const, rpe: 4 };
  const progAfterFeel = computeBlockCheckinProgress({
    activePlan: plan4Wk,
    activities: [actCheckedIn, actBChecked],
    ftp: 240,
    todayYmd: dayB.date,
    isPro: false,
  });
  assert.equal(progAfterFeel.checkedInInWeek, 2);
  assert.equal(progAfterFeel.checkedInTotal, 2);
  assert.equal(progAfterFeel.pendingFeelActivity, null);
  assert.equal(progAfterFeel.todayCheckedInActivity?.id, 'act_blk_needs_feel');

  // Pro user: Weeks 2-4 fully unlocked
  const progPro = computeBlockCheckinProgress({
    activePlan: plan4Wk,
    activities: [actCheckedIn, actBChecked],
    ftp: 240,
    todayYmd: dayB.date,
    isPro: true,
  });
  assert.equal(progPro.hasLockedWeeks, false);
  assert.equal(progPro.showUnlockProCta, false);
  assert.ok(progPro.allSessions.filter((s) => s.weekIndex > 1).every((s) => s.status === 'pending'));

  // Calendar range lock contract: Free unlocks Week 1 and locks Weeks 2-4; Pro unlocks all 4 weeks
  const calFree = buildCalendarRangePayload({
    profile: {
      id: 'u_free_blk',
      nickname: 'FreeRider',
      gender: 'M',
      ageGroup: '30-39',
      weightKg: 66,
      province: '上海',
      ftp: 240,
      membership: 'free',
    },
    activities: [actCheckedIn, actNeedsFeel],
    activePlan: plan4Wk,
    scheduledWorkouts: [],
    nutritionGoal: 'maintain',
    from: '2027-02-01',
    to: '2027-02-28',
    today: dayB.date,
  });
  const freePlanEntries = calFree.plannedEntries.filter((e) => e.origin === 'race_plan');
  assert.ok(freePlanEntries.some((e) => e.weekIndex === 1 && e.lockedForFree === false));
  assert.ok(freePlanEntries.some((e) => (e.weekIndex || 0) >= 2));
  assert.ok(freePlanEntries.filter((e) => (e.weekIndex || 0) >= 2).every((e) => e.lockedForFree === true));

  const calPro = buildCalendarRangePayload({
    profile: {
      id: 'u_pro_blk',
      nickname: 'ProRider',
      gender: 'M',
      ageGroup: '30-39',
      weightKg: 66,
      province: '上海',
      ftp: 240,
      membership: 'pro',
    },
    activities: [actCheckedIn, actNeedsFeel],
    activePlan: plan4Wk,
    scheduledWorkouts: [],
    nutritionGoal: 'maintain',
    from: '2027-02-01',
    to: '2027-02-28',
    today: dayB.date,
  });
  assert.ok(
    calPro.plannedEntries
      .filter((e) => e.origin === 'race_plan')
      .every((e) => e.lockedForFree === false)
  );
}

// ── 69. Custom Fuel Pantry & Free Multi-Gel Mix Planner Engine ─────────
{
  const defaultsZh = getDefaultFuelPantry('zh');
  assert.equal(defaultsZh.length, 6);
  assert.equal(defaultsZh.filter((p) => p.inStock).length, 3);
  assert.equal(defaultsZh[0].name, '等渗胶');
  assert.equal(defaultsZh[1].name, '咖啡因胶');

  // Legacy preset names auto-migrate cleanly without duplicate specs
  const migratedLegacy = sanitizeFuelPantry([
    { id: 'preset_caf_30_75', name: '30g 咖啡因胶 (75mg)', kind: 'caffeine_gel', carbG: 30, kcal: 120, sodiumMg: 100, caffeineMg: 75, inStock: true },
  ]);
  assert.equal(migratedLegacy[0].name, '咖啡因胶');
  assert.deepEqual(hasRedundantSpecInName('Maurten Caf 100', 25, 100), { hideCarb: false, hideCaf: true });
  assert.deepEqual(hasRedundantSpecInName('30g 咖啡因胶 (75mg)', 30, 75), { hideCarb: true, hideCaf: true });

  // Sanitization auto-computes kcal = carbG * 4 when missing & clamps bounds
  const sanitized = sanitizeFuelPantry([
    { id: 'my_gel', name: '自制糖盐胶', kind: 'isotonic_gel', carbG: 32, kcal: 0, sodiumMg: 9999, caffeineMg: -5, inStock: true },
    { id: 'my_gel', name: '重复ID', kind: 'isotonic_gel', carbG: 20, kcal: 80, sodiumMg: 0, caffeineMg: 0, inStock: true },
    { name: '   ', kind: 'isotonic_gel', carbG: 20, kcal: 80, sodiumMg: 0, caffeineMg: 0, inStock: true },
  ]);
  assert.equal(sanitized.length, 1);
  assert.equal(sanitized[0].kcal, 128);
  assert.equal(sanitized[0].sodiumMg, 2000);
  assert.equal(sanitized[0].caffeineMg, 0);

  // Storage read/write round-trip
  const memStore = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => memStore.get(k) ?? null,
    setItem: (k: string, v: string) => { memStore.set(k, v); },
  };
  writeFuelPantry(sanitized, mockStorage);
  const loadedPantry = readFuelPantry('zh', mockStorage);
  assert.equal(loadedPantry.length, 1);
  assert.equal(loadedPantry[0].id, 'my_gel');

  // Short easy ride -> hydration only, no gels needed
  const easy45 = buildPresetTargetWorkout(45, 'endurance', 'zh');
  const easyPlan = planMultiGelMix({ workout: easy45, pantry: defaultsZh, ftp: 220, weightKg: 65, locale: 'zh' });
  assert.equal(easyPlan.needsCarbs, false);
  assert.equal(easyPlan.items.length, 0);

  // Empty pantry -> graceful empty state
  const sst2h = buildPresetTargetWorkout(120, 'sweetspot_threshold', 'zh');
  const emptyPlan = planMultiGelMix({
    workout: sst2h,
    pantry: defaultsZh.map((p) => ({ ...p, inStock: false })),
    ftp: 250,
    weightKg: 68,
    locale: 'zh',
  });
  assert.equal(emptyPlan.needsCarbs, true);
  assert.equal(emptyPlan.emptyPantry, true);
  assert.equal(emptyPlan.items.length, 0);

  // Multi-fuel mix on 2h SST/Threshold with default pantry (mix + isotonic + caffeine)
  const mix2h = planMultiGelMix({ workout: sst2h, pantry: defaultsZh, ftp: 250, weightKg: 68, locale: 'zh' });
  assert.equal(mix2h.needsCarbs, true);
  assert.ok(mix2h.items.length >= 2, 'Should combine multiple active fuel items');
  assert.ok(mix2h.items.some((i) => i.product.kind === 'drink_mix'), 'Should allocate drink mix base');
  assert.ok(mix2h.items.some((i) => i.product.kind === 'caffeine_gel'), 'Should include caffeine gel for >=90m high intensity');
  assert.ok(mix2h.totalCaffeineMg > 0 && mix2h.totalCaffeineMg <= MAX_SAFE_CAFFEINE_MG);
  assert.equal(mix2h.totalCarbG, mix2h.items.reduce((s, i) => s + i.totalCarbG, 0));
  assert.equal(mix2h.totalKcal, mix2h.items.reduce((s, i) => s + i.totalKcal, 0));
  assert.equal(mix2h.totalSodiumMg, mix2h.items.reduce((s, i) => s + i.totalSodiumMg, 0));
  assert.ok(mix2h.caffeineSafetyNote && mix2h.caffeineSafetyNote.includes('19:00'));
  assert.ok(mix2h.previewLabel.length > 0 && mix2h.packSummary.length > 0);
  assert.ok(Math.abs(mix2h.totalCarbG - mix2h.targetCarbG) <= 20, `Mix ${mix2h.totalCarbG}g should closely track target ${mix2h.targetCarbG}g`);

  // Structured workout blocks: caffeine gel timed ~25-30m before main interval at 55'
  const blockedWorkout = {
    id: 'blk_test_1',
    name: 'Late Threshold 2x15',
    duration_seconds: 110 * 60,
    normalized_power_pct: 0.87,
    category: 'threshold',
    blocks: [
      { type: 'Warmup', duration: 15 * 60, powerLow: 0.5, powerHigh: 0.7 },
      { type: 'SteadyState', duration: 40 * 60, power: 0.68 },
      { type: 'SteadyState', duration: 15 * 60, power: 0.96 },
      { type: 'SteadyState', duration: 10 * 60, power: 0.55 },
      { type: 'SteadyState', duration: 15 * 60, power: 0.96 },
      { type: 'Cooldown', duration: 15 * 60, powerLow: 0.65, powerHigh: 0.45 },
    ],
  };
  assert.equal(detectMainIntervalOffsetMin(blockedWorkout), 55);
  const blkPlan = planMultiGelMix({ workout: blockedWorkout, pantry: defaultsZh, ftp: 250, weightKg: 68, locale: 'zh' });
  const cafStep = blkPlan.timeline.find((s) => s.role === 'caffeine_boost');
  assert.ok(cafStep && cafStep.minute !== null);
  assert.ok(cafStep.minute >= 25 && cafStep.minute <= 32, `Caffeine gel expected ~28', got ${cafStep.minute}'`);
  assert.ok(!cafStep.note.includes('mg'), `Caffeine timeline note should not repeat caffeine mg: ${cafStep.note}`);

  // Long ride (>= 150m) with solid bar stocked places solid bar in first 45-60m, and keeps caffeine <= 200mg on 4h ride
  const fullPantry = defaultsZh.map((p) => ({ ...p, inStock: true }));
  const long4h = buildPresetTargetWorkout(240, 'endurance', 'zh');
  const longPlan = planMultiGelMix({ workout: long4h, pantry: fullPantry, ftp: 260, weightKg: 70, locale: 'zh' });
  const barStep = longPlan.timeline.find((s) => s.role === 'solid_base');
  assert.ok(barStep && barStep.minute !== null && barStep.minute <= 60, 'Solid bar must be scheduled inside first 60m');
  assert.ok(longPlan.totalCaffeineMg <= MAX_SAFE_CAFFEINE_MG, `4h caffeine ${longPlan.totalCaffeineMg}mg must stay <= 200mg`);
  assert.ok(longPlan.items.some((i) => i.product.kind === 'high_carb_gel'), 'Long ride >=60g/h should prioritize dual-source high-carb gel');

  // Extreme >200mg single caffeine gel must be blocked automatically
  const extremeCafPantry = [
    { id: 'caf_250', name: '超浓咖啡因胶', kind: 'caffeine_gel' as const, carbG: 25, kcal: 100, sodiumMg: 50, caffeineMg: 250, inStock: true },
    { id: 'iso_25', name: '25g 等渗胶', kind: 'isotonic_gel' as const, carbG: 25, kcal: 100, sodiumMg: 100, caffeineMg: 0, inStock: true },
  ];
  const blockedCafPlan = planMultiGelMix({ workout: sst2h, pantry: extremeCafPantry, ftp: 240, weightKg: 65, locale: 'zh' });
  assert.equal(blockedCafPlan.totalCaffeineMg, 0);
  assert.equal(blockedCafPlan.caffeineBlockedByCap, true);
  assert.ok(blockedCafPlan.caffeineSafetyNote && blockedCafPlan.caffeineSafetyNote.includes('200mg'));

  // Single-gel-only degradation fallback (caffeine-only pantry still respects <= 200mg cap)
  const onlyCafPantry = [
    { id: 'caf_100', name: 'Caf 100', kind: 'caffeine_gel' as const, carbG: 25, kcal: 100, sodiumMg: 55, caffeineMg: 100, inStock: true },
  ];
  const onlyCaf4h = planMultiGelMix({ workout: long4h, pantry: onlyCafPantry, ftp: 250, weightKg: 68, locale: 'zh' });
  assert.ok(onlyCaf4h.totalCaffeineMg <= MAX_SAFE_CAFFEINE_MG);
  assert.ok(onlyCaf4h.items.length === 1 && onlyCaf4h.items[0].count <= 2);

  // Single isotonic gel only
  const onlyIsoPantry = [
    { id: 'iso_only', name: '单品等渗胶', kind: 'isotonic_gel' as const, carbG: 25, kcal: 100, sodiumMg: 100, caffeineMg: 0, inStock: true },
  ];
  const onlyIsoPlan = planMultiGelMix({ workout: sst2h, pantry: onlyIsoPantry, ftp: 240, weightKg: 65, locale: 'zh' });
  assert.equal(onlyIsoPlan.items.length, 1);
  assert.ok(onlyIsoPlan.items[0].count >= 3);

  // 1-tap meal log payload matches plan totals exactly
  const mealPayload = buildMultiGelMealLogPayload(mix2h, sst2h.name, 'zh');
  assert.equal(mealPayload.slot, 'ride_fuel');
  assert.equal(
    mealPayload.structuredItems.reduce((s, i) => s + i.kcal, 0),
    mix2h.totalKcal
  );
  assert.equal(
    mealPayload.structuredItems.reduce((s, i) => s + i.carbG, 0),
    mix2h.totalCarbG
  );
  assert.ok(mealPayload.aiNote.includes(`${mix2h.totalCaffeineMg}mg`));
}

// ── 70. Periodic Reviews (Daily / Weekly / Monthly) & WoW Deltas ──────
{
  assert.equal(getIsoWeekKey('2026-12-28'), '2026-W53');
  assert.equal(getIsoWeekKey('2026-12-22'), '2026-W52');
  const w52 = getIsoWeekBounds('2026-W52');
  assert.equal(w52.weekStart, '2026-12-21');
  assert.equal(w52.weekEnd, '2026-12-27');

  const reviewProfile = {
    id: 'u_review_test',
    nickname: 'CC Wang',
    gender: 'M' as const,
    ageGroup: '30-39' as const,
    weightKg: 68,
    province: '上海',
    ftp: 250,
    membership: 'pro' as const,
    proExpiresAt: '2027-12-31T00:00:00Z',
  };
  const makeRide = (id: string, date: string, sec: number, tss: number, np: number, km: number) => ({
    id,
    name: `Ride ${id}`,
    date,
    sportType: 'Ride' as const,
    originProvider: 'icu_garmin' as const,
    isStravaDerived: false,
    movingSec: sec,
    distanceKm: km,
    elevationM: 250,
    avgWatts: np - 12,
    npWatts: np,
    intensityFactor: Number((np / 250).toFixed(2)),
    tss,
    workKj: Math.round(((np - 12) * sec) / 1000),
    avgHr: 145,
    decouplingPct: 2.1,
    cpWindows: { '300': { watts: np + 40, activityDate: date, activityName: `Ride ${id}` } },
    workBlocks: [],
    countsAsQuality: tss >= 75,
    subjectiveFeel: 'fresh' as const,
  });

  const sampleActs = [
    // Prior week (2026-W51: Dec 14–20)
    makeRide('p1', '2026-12-16', 3600, 60, 195, 34),
    makeRide('p2', '2026-12-19', 7200, 120, 200, 68),
    // Target week (2026-W52: Dec 21–27)
    makeRide('c1', '2026-12-22', 3600, 80, 235, 35),
    makeRide('c2', '2026-12-24', 5400, 100, 210, 52),
    makeRide('c3', '2026-12-26', 7200, 140, 220, 72),
  ];

  const sampleStrength = [
    { id: 'st1', date: '2026-12-23', durationMin: 35, name: '下肢力量', focus: 'lower_body' as const, source: 'manual' as const, rpe: 7 },
  ];

  const weekly = buildWeeklyReviewPayload({
    nowMs: Date.parse('2026-12-31T02:00:00Z'), // Thu 10:00 CST -> W53
    weekKey: '2026-W52',
    profile: reviewProfile,
    activities: sampleActs,
    strengthActivities: sampleStrength,
    nutritionLogs: {
      '2026-12-22': [
        {
          id: 'm1',
          date: '2026-12-22',
          slot: 'lunch',
          rawText: '牛肉饭',
          items: [{ name: '牛肉饭', portion: '1碗', kcal: 720, carbG: 90, proteinG: 36, fatG: 20 }],
          totalKcal: 720,
          carbG: 90,
          proteinG: 36,
          fatG: 20,
          createdAt: '2026-12-22T04:00:00Z',
        },
      ],
    },
  });
  assert.equal(weekly.ridesCount, 3);
  assert.equal(weekly.prevRidesCount, 2);
  assert.equal(weekly.totalTss, 320);
  assert.equal(weekly.prevTss, 180);
  assert.equal(weekly.tssDeltaPct, 78);
  assert.equal(weekly.durationDeltaPct, 50);
  assert.equal(weekly.strengthCount, 1);
  assert.equal(weekly.maxNpWatts, 235);
  assert.equal(weekly.nutritionSummary.loggedDays, 1);
  assert.equal(weekly.nutritionSummary.avgKcal, 720);
  assert.ok(!weekly.focusSummaryZh.includes('disciplined'));

  const daily = buildDailyReviewPayload({
    nowMs: Date.parse('2026-12-22T12:00:00Z'),
    dateYmd: '2026-12-22',
    profile: reviewProfile,
    activities: sampleActs,
    strengthActivities: sampleStrength,
    nutritionLogs: {
      '2026-12-22': [
        {
          id: 'm1',
          date: '2026-12-22',
          slot: 'lunch',
          rawText: '牛肉饭',
          items: [{ name: '牛肉饭', portion: '1碗', kcal: 720, carbG: 90, proteinG: 36, fatG: 20 }],
          totalKcal: 720,
          carbG: 90,
          proteinG: 36,
          fatG: 20,
          createdAt: '2026-12-22T04:00:00Z',
        },
      ],
    },
  });
  assert.equal(daily.rides.length, 1);
  assert.equal(daily.rides[0].npWatts, 235);
  assert.equal(daily.nutrition.consumedKcal, 720);

  const monthly = buildMonthlyReviewPayload({
    nowMs: Date.parse('2026-12-31T02:00:00Z'),
    monthKey: '2026-12',
    profile: reviewProfile,
    activities: sampleActs,
    strengthActivities: sampleStrength,
  });
  assert.equal(monthly.ridesCount, 5);
  assert.equal(monthly.strengthCount, 1);
  assert.equal(monthly.activeDays, 6);
  assert.equal(monthly.totalTss, 500);
  assert.ok(monthly.zoneSeconds && (monthly.zoneSeconds.Z2 + monthly.zoneSeconds.Z3 + monthly.zoneSeconds.Z4) > 0, 'Monthly review must aggregate Z1-Z7 zoneSeconds');
  assert.equal(monthly.editorial?.bars.length, 5, 'December 2026 must split into 5 real Mon-Sun calendar weeks (never cram 10 days into Week 4)');
  assert.deepEqual(
    monthly.editorial?.bars.map((b) => b.label),
    ['1–6日', '7–13日', '14–20日', '21–27日', '28–31日']
  );
  assert.ok(monthly.comparison.weakestDimKey !== null);

  // ── 71. Weekly Report Push Banner & Instant Dismissal ────────────────
  // Thursday morning -> defaults to previous completed natural week (2026-W52)
  const bannerVisible = resolveLatestPushableWeek({
    nowMs: Date.parse('2026-12-31T02:00:00Z'),
    profile: reviewProfile,
    activities: sampleActs,
    dismissedWeeklyReportWeeks: [],
  });
  assert.ok(bannerVisible && bannerVisible.weekKey === '2026-W52' && bannerVisible.shouldShow === true);

  // Dismissed via open or close -> immediately hidden
  const bannerDismissed = resolveLatestPushableWeek({
    nowMs: Date.parse('2026-12-31T02:00:00Z'),
    profile: reviewProfile,
    activities: sampleActs,
    dismissedWeeklyReportWeeks: ['2026-W52'],
  });
  assert.ok(bannerDismissed && bannerDismissed.weekKey === '2026-W52' && bannerDismissed.shouldShow === false);

  // Sunday >= 20:00 CST with activity in current week -> pushes current week
  const sunActs = [...sampleActs, makeRide('s1', '2026-12-27', 3600, 70, 210, 35)];
  const sunBanner = resolveLatestPushableWeek({
    nowMs: Date.parse('2026-12-27T12:30:00Z'), // Sun 20:30 CST (still W52)
    profile: reviewProfile,
    activities: sunActs,
    dismissedWeeklyReportWeeks: [],
  });
  assert.ok(sunBanner && sunBanner.weekKey === '2026-W52' && sunBanner.shouldShow === true);

  // Weekly mailer template + placeholder check + HMAC unsubscribe verification
  assert.equal(isPlaceholderOrInvalidEmail('icu_12345@cycline.local'), true);
  assert.equal(isPlaceholderOrInvalidEmail('rider@qq.com'), false);
  const sig = signUnsubscribeToken('u_review_test');
  assert.equal(verifyUnsubscribeToken('u_review_test', sig), true);
  assert.equal(verifyUnsubscribeToken('u_other_user', sig), false);
  const emailBuilt = buildWeeklyReportEmailHtml({
    nickname: 'CC Wang',
    report: weekly,
    unsubscribeUrl: `https://hub.cycline.top/api/reports/weekly/unsubscribe?uid=u_review_test&sig=${sig}`,
  });
  assert.ok(emailBuilt.html.includes('查看完整周报与下周排课 →'));
  assert.ok(emailBuilt.html.includes('period=weekly&amp;week=2026-W52'));
  assert.ok(emailBuilt.html.includes('一键退订'));

  // ── 72. P0 AI Coach JSON Rescue & Double-Period Regression ───────────
  const unescapedJson = `{"intent":"general_coach","reply":"台子上踩不出"高踏频"很常见，因为飞轮惯性比路骑小，建议先降一档用88-92rpm稳住节奏，风扇直接对着吹。","mealLog":null,"calendarOps":[]}`;
  const rescued = parseDailyCoachChatLlmOutput(unescapedJson);
  assert.ok(rescued && rescued.mode === 'rescued_json');
  assert.ok(rescued.parsed.reply.includes('高踏频'));
  assert.equal(rescued.parsed.intent, 'general_coach');

  const plainNatural = '室内台子惯性偏小，脚下死点更明显，所以很难像路骑那样轻松保持高踏频。试着降一个齿比把节奏放到88-92rpm练两周神经适应，并加台大风扇降心率漂移。';
  const naturalParsed = parseDailyCoachChatLlmOutput(plainNatural);
  assert.ok(naturalParsed && naturalParsed.mode === 'natural_text');
  assert.equal(naturalParsed.parsed.reply, plainNatural);

  const strictJson = '{"intent":"ride_review","reply":"这节阈值执行很稳，末组没掉功率。","mealLog":null}';
  const strictParsed = parseDailyCoachChatLlmOutput(strictJson);
  assert.ok(strictParsed && strictParsed.mode === 'strict_json');
  assert.equal(strictParsed.parsed.intent, 'ride_review');

  const brokenGarbage = '{"mealLog": [';
  assert.equal(parseDailyCoachChatLlmOutput(brokenGarbage), null);

  const detReply = buildDeterministicCoachChatReply({
    message: '最近只能室内骑台子',
    todayYmd: '2026-12-31',
    ftp: 250,
    weightKg: 68,
    activities: sampleActs,
    dashboard: {
      date: '2026-12-31',
      budget: {
        date: '2026-12-31',
        goal: 'maintain',
        goalLabel: '维持',
        dayType: 'rest',
        dayTypeLabel: '休息',
        nonTrainingMidKcal: 2100,
        nonTrainingLowKcal: 2000,
        nonTrainingHighKcal: 2200,
        trainingKj: 0,
        movingSec: 0,
        workSource: '休息日',
        maintenanceLowKcal: 2000,
        maintenanceHighKcal: 2200,
        deltaKcal: 0,
        deficitExplanation: '',
        targetKcal: 2100,
        targetLowKcal: 2000,
        targetHighKcal: 2200,
        proteinTargetG: 120,
        proteinLowG: 110,
        proteinHighG: 130,
        fatTargetG: 65,
        fatLowG: 55,
        fatHighG: 75,
        carbTargetG: 260,
        carbLowG: 240,
        carbHighG: 280,
        carbGPerKg: 3.8,
        rideFuelCarbLowG: 0,
        rideFuelCarbHighG: 0,
        rideFuelTip: '',
        longRideRuleApplied: false,
      },
      meals: [],
      customFoods: [],
      consumed: { kcal: 500, carbG: 60, proteinG: 25, fatG: 15 },
      remaining: { kcal: 1600, carbG: 200, proteinG: 95, fatG: 50 },
      dayActivities: [],
    },
    locale: 'zh',
  });
  assert.ok(!detReply.reply.includes('。。'), `Unexpected double period in fallback reply: ${detReply.reply}`);
}

// ── 73. Daily Coach Voice Input: 16kHz Mono WAV Encoder & Safe Audio Format Resolver ──
{
  // Downsample 1 second of 48kHz sine wave -> 16kHz mono 16-bit PCM WAV
  const srcRate = 48000;
  const srcSamples = new Float32Array(srcRate);
  for (let i = 0; i < srcSamples.length; i++) {
    srcSamples[i] = Math.sin((2 * Math.PI * 440 * i) / srcRate) * 0.5;
  }
  const wav = encodeMonoWav16k(srcSamples, srcRate);
  assert.equal(wav.byteLength, 44 + 16000 * 2);
  const dv = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  assert.equal(String.fromCharCode(wav[0], wav[1], wav[2], wav[3]), 'RIFF');
  assert.equal(String.fromCharCode(wav[8], wav[9], wav[10], wav[11]), 'WAVE');
  assert.equal(dv.getUint16(20, true), 1, 'PCM format');
  assert.equal(dv.getUint16(22, true), 1, 'Mono');
  assert.equal(dv.getUint32(24, true), 16000, '16kHz sample rate');
  assert.equal(dv.getUint16(34, true), 16, '16-bit depth');
  assert.equal(dv.getUint32(40, true), 16000 * 2, 'Data payload length');

  assert.equal(formatRecordingSeconds(0), '0:00');
  assert.equal(formatRecordingSeconds(9), '0:09');
  assert.equal(formatRecordingSeconds(65), '1:05');

  assert.deepEqual(resolveSafeAudioFormat('audio/wav'), { mimeType: 'audio/wav', filename: 'voice.wav' });
  assert.deepEqual(resolveSafeAudioFormat('audio/webm;codecs=opus'), {
    mimeType: 'audio/webm',
    filename: 'voice.webm',
  });
  assert.deepEqual(resolveSafeAudioFormat('audio/mp4'), { mimeType: 'audio/mp4', filename: 'voice.m4a' });
  assert.equal(resolveSafeAudioFormat('application/json'), null);
}

// ── 67. Same-Meal Reference Cloning & Time/Calorie-Calibrated Macro Gap-Filler ──
{
  const lunchMeal = {
    id: 'm_lunch',
    date: '2026-12-30',
    slot: 'lunch' as const,
    rawText: '米饭和鸡胸肉',
    items: [
      { name: '白米饭', portion: '1碗', kcal: 230, carbG: 50, proteinG: 5, fatG: 1, source: 'ai' as const },
      { name: '鸡胸肉', portion: '150g', kcal: 200, carbG: 0, proteinG: 36, fatG: 4, source: 'ai' as const },
    ],
    totalKcal: 430,
    carbG: 50,
    proteinG: 41,
    fatG: 5,
    createdAt: '2026-12-30T04:30:00Z',
  };
  const refHit = resolveMealReferenceFromLogs({
    userMessage: '晚上也吃了中午同样的饭 外加20g饼干',
    todayMeals: [lunchMeal],
  });
  assert.equal(refHit.matched, true);
  assert.equal(refHit.referencedLabel, 'lunch');
  assert.equal(refHit.referencedMeal?.id, 'm_lunch');
  assert.equal(refHit.extraText, '20g饼干');

  const refMissing = resolveMealReferenceFromLogs({
    userMessage: '晚上也吃了中午同样的饭 外加20g饼干',
    todayMeals: [],
  });
  assert.equal(refMissing.matched, true);
  assert.equal(refMissing.referencedMeal, null);
  assert.equal(refMissing.extraText, '20g饼干');

  assert.equal(detectFalseMealLogClaim('晚餐已按中午同款记录，另加20克饼干；具体热量按实际份量核算。'), true);
  assert.equal(detectFalseMealLogClaim('今天建议补点碳水再睡。'), false);

  const biscuitItems = fallbackParseChineseMeal('20g饼干');
  assert.equal(biscuitItems.length, 1);
  assert.equal(biscuitItems[0].portion, '20g');
  assert.ok(biscuitItems[0].kcal >= 80 && biscuitItems[0].kcal <= 105, `Expected ~92 kcal, got ${biscuitItems[0].kcal}`);

  const dayGap = suggestGapFillMeals({
    remaining: { kcal: 897, carbG: 194, proteinG: 42, fatG: 0 },
    customFoods: [],
    goal: 'maintain',
    localHour: 17,
    localMinute: 30,
    isToday: true,
    hasDinnerLogged: false,
  });
  assert.ok(dayGap.options.length >= 2);
  const dinnerOpt = dayGap.options[0];
  assert.ok(
    dinnerOpt.totalKcal >= 800 && dinnerOpt.totalKcal <= 930,
    `Daytime weighed meal must track 897 kcal closely, got ${dinnerOpt.totalKcal}`
  );
  assert.ok(
    dinnerOpt.totalProteinG >= 36 && dinnerOpt.totalProteinG <= 48,
    `Daytime protein must account for staple protein (~42g), got ${dinnerOpt.totalProteinG}g`
  );

  const nightGap = suggestGapFillMeals({
    remaining: { kcal: 897, carbG: 194, proteinG: 42, fatG: 0 },
    customFoods: [],
    goal: 'maintain',
    localHour: 20,
    localMinute: 55,
    isToday: true,
    hasDinnerLogged: false,
  });
  assert.ok(nightGap.headline.includes('20:55') && nightGap.headline.includes('不建议睡前硬吃正餐'));
  assert.ok(nightGap.options.length >= 1);
  for (const opt of nightGap.options) {
    assert.ok(opt.totalKcal <= 310, `20:55 bedtime snack must stay <=310 kcal, got ${opt.totalKcal}`);
    assert.ok(
      !/上班加餐|红薯|白米饭|瘦牛肉|鸡胸肉/.test(opt.title + opt.items.map((i) => i.name).join('')),
      `Must not suggest heavy dinner or office snack at 20:55: ${opt.title}`
    );
  }

  const nightFatLoss = suggestGapFillMeals({
    remaining: { kcal: 620, carbG: 110, proteinG: 35, fatG: 10 },
    customFoods: [],
    goal: 'fat_loss',
    localHour: 21,
    localMinute: 15,
    isToday: true,
    hasDinnerLogged: true,
  });
  assert.ok(nightFatLoss.options.length >= 1);
  for (const opt of nightFatLoss.options) {
    assert.ok(opt.totalKcal <= 235, `Fat-loss bedtime snack must stay <=235 kcal, got ${opt.totalKcal}`);
  }
}

// ── 68. Scheduled Calendar Course Execution Priority + Habit Duration & 48h Post-Threshold Recovery Guard ──
{
  // Reconstruct a rider with habitual Thursday = 150m (2.5h) Z2, who completed "持续阈值 3×15分" today (2026-12-30 Wed)
  const thursdayRiderHistory: ActivityRecord[] = [];
  for (const mon of ['2026-12-07', '2026-12-14', '2026-12-21', '2026-12-28']) {
    const mk = (offset: number, sec: number, isQ: boolean, ifVal: number, name: string) => {
      const date = new Date(Date.parse(`${mon}T00:00:00Z`) + offset * 86_400_000)
        .toISOString()
        .slice(0, 10);
      if (date > '2026-12-30') return;
      thursdayRiderHistory.push({
        ...sampleActivity,
        id: `thr_guard_${date}`,
        date,
        name,
        movingSec: sec,
        workKj: Math.round(sec * 0.145),
        tss: Math.round((sec / 3600) * ifVal * ifVal * 100),
        countsAsQuality: isQ,
        intensityFactor: ifVal,
      });
    };
    mk(1, 7200, false, 0.66, '有氧耐力 | 2小时'); // Tue 120m
    mk(2, 4860, true, 0.87, '持续阈值 3×15分 | 2小时'); // Wed quality threshold
    mk(3, 9000, false, 0.65, '长有氧耐力 | 2小时30分'); // Thu 150m
    mk(5, 10800, false, 0.72, '周末耐力 3h'); // Sat 180m
    mk(6, 14400, false, 0.68, '周日长距离 4h'); // Sun 240m
  }

  const bp68 = buildPersonalWeekHabitBlueprint({
    todayYmd: '2026-12-30',
    activities: thursdayRiderHistory,
  });
  assert.equal(bp68.days[4].typicalMin, 150, `Expected Thursday habitual duration 150m, got ${bp68.days[4].typicalMin}m`);

  // The exact culprit workout from screenshot: "甜区 4×8m · Jordan" (1h · overall NP 0.74, but category='sweetspot' & 90% FTP blocks!)
  const jordanSweetSpot: Workout = {
    id: 'jordan_ss_4x8',
    name: '甜区 4×8m · Jordan',
    description: '4×8m sweet spot intervals',
    category: 'sweetspot',
    source: 'Catalog',
    sportType: 'bike',
    tags: ['sweetspot'],
    author: 'Catalog',
    duration_seconds: 3600,
    normalized_power_pct: 0.74,
    blocks: [
      { type: 'Warmup', duration: 600, powerLow: 0.5, powerHigh: 0.65 },
      { type: 'SteadyState', duration: 480, power: 0.9 },
      { type: 'SteadyState', duration: 240, power: 0.55 },
      { type: 'SteadyState', duration: 480, power: 0.9 },
      { type: 'SteadyState', duration: 240, power: 0.55 },
      { type: 'SteadyState', duration: 480, power: 0.9 },
      { type: 'SteadyState', duration: 240, power: 0.55 },
      { type: 'SteadyState', duration: 480, power: 0.9 },
      { type: 'Cooldown', duration: 360, powerLow: 0.6, powerHigh: 0.45 },
    ],
    previewBars: [
      [600, 0.5, 0.65, 0],
      [480, 0.9, 0.9, 0],
      [240, 0.55, 0.55, 0],
    ],
    raw_zwo_file: '',
  };
  assert.equal(
    isPureAerobicWorkout(jordanSweetSpot),
    false,
    'isPureAerobicWorkout MUST reject "甜区 4×8m · Jordan" even when overall NP is 0.74!'
  );

  // Case 1: Tomorrow (2026-12-31 Thu) already has "长有氧耐力 | 2小时30分" scheduled in calendar, rider asks "明天课程我需要注意什么》"
  const tomorrowPlannedZ2 = buildPureSteadyZ2Workout({
    durationMin: 150,
    isPostQuality: true,
    customTitle: '长有氧耐力 | 2小时30分',
  });
  const plannedSummary = formatPlannedWorkoutDetailForCoach({
    title: tomorrowPlannedZ2.name,
    workout: tomorrowPlannedZ2,
    notes: '控制低心率有氧巡航',
    ftp: 210,
    locale: 'zh',
  });
  assert.ok(
    plannedSummary && plannedSummary.includes('150m') && plannedSummary.includes('W'),
    `Planned workout detail must expose duration & exact Watts: ${plannedSummary}`
  );

  const safePack68 = buildHabitAndRecoverySafeCandidates({
    userMessage: '明天课程我需要注意什么》',
    todayYmd: '2026-12-30',
    tomorrowYmd: '2026-12-31',
    targetDateYmd: '2026-12-31',
    catalog: [jordanSweetSpot],
    hydrateWorkout: (w) => w,
    blueprint: bp68,
    activities: thursdayRiderHistory,
    locale: 'zh',
  });
  assert.equal(safePack68.hadQualityPrevDay, true, 'Must detect today (12-30) was a quality threshold ride');
  assert.equal(safePack68.targetHabitMin, 150, 'Must resolve tomorrow Thursday habitual duration = 150m');
  assert.ok(
    safePack68.candidates.every((w) => isPureAerobicWorkout(w)),
    'Every candidate for tomorrow after today’s threshold ride MUST be pure Z1/Z2 aerobic (zero Sweet Spot!)'
  );
  assert.equal(
    Math.round(safePack68.primaryCandidate.duration_seconds / 60),
    150,
    'Primary candidate for tomorrow MUST match 150m Thursday habit (never 60m!)'
  );

  const detExistingZ2 = buildDeterministicCoachChatReply({
    message: '明天课程我需要注意什么》',
    activities: thursdayRiderHistory,
    ftp: 210,
    weightKg: 50,
    todayYmd: '2026-12-30',
    dashboard: null,
    tomorrowWorkoutTitle: tomorrowPlannedZ2.name,
    tomorrowWorkoutObj: tomorrowPlannedZ2,
    tomorrowWorkoutSummary: plannedSummary,
    hadQualityPrevDayForTarget: safePack68.hadQualityPrevDay,
    targetHabitDurationMin: safePack68.targetHabitMin,
    candidateWorkout: safePack68.primaryCandidate,
    locale: 'zh',
  });
  assert.ok(
    detExistingZ2.reply.includes('长有氧耐力 | 2小时30分') && detExistingZ2.reply.includes('60–80g'),
    `Coach reply must directly coach tomorrow’s scheduled course with fueling cues, got: ${detExistingZ2.reply}`
  );
  assert.equal(
    detExistingZ2.recommendedWorkout,
    null,
    'Must NOT push an unsolicited replacement workout card when coaching an existing safe scheduled course!'
  );
  assert.ok(
    !/硬顶|硬踩|硬压|硬扛/.test(detExistingZ2.reply),
    `Must never output banned "硬X" jargon: ${detExistingZ2.reply}`
  );

  // Case 2: Tomorrow calendar is empty and rider asks for tomorrow’s workout -> must recommend 150m pure Z2 (never 1h Jordan Sweet Spot!)
  const detEmptyTomorrow = buildDeterministicCoachChatReply({
    message: '明天骑什么课合适？',
    activities: thursdayRiderHistory,
    ftp: 210,
    weightKg: 50,
    todayYmd: '2026-12-30',
    dashboard: null,
    tomorrowWorkoutTitle: null,
    hadQualityPrevDayForTarget: safePack68.hadQualityPrevDay,
    targetHabitDurationMin: safePack68.targetHabitMin,
    candidateWorkout: safePack68.primaryCandidate,
    locale: 'zh',
  });
  assert.ok(detEmptyTomorrow.recommendedWorkout, 'Must attach a recommended workout when asked what to ride');
  assert.equal(
    isPureAerobicWorkout(detEmptyTomorrow.recommendedWorkout),
    true,
    'Recommended workout the day after threshold MUST be pure Z2 aerobic!'
  );
  assert.equal(
    Math.round((detEmptyTomorrow.recommendedWorkout?.duration_seconds || 0) / 60),
    150,
    'Recommended workout duration MUST match rider’s 150m Thursday habit!'
  );

  // Case 3: Tomorrow calendar mistakenly has Sweet Spot ("甜区 4×8m · Jordan") right after today’s Threshold -> warn & offer 150m Z2 replacement!
  const detConflictTomorrow = buildDeterministicCoachChatReply({
    message: '明天课程我需要注意什么》',
    activities: thursdayRiderHistory,
    ftp: 210,
    weightKg: 50,
    todayYmd: '2026-12-30',
    dashboard: null,
    tomorrowWorkoutTitle: jordanSweetSpot.name,
    tomorrowWorkoutObj: jordanSweetSpot,
    hadQualityPrevDayForTarget: true,
    targetHabitDurationMin: 150,
    candidateWorkout: safePack68.primaryCandidate,
    locale: 'zh',
  });
  assert.ok(
    detConflictTomorrow.reply.includes('甜区 4×8m · Jordan') && detConflictTomorrow.reply.includes('48 小时'),
    `Must flag back-to-back high-intensity conflict on tomorrow’s calendar: ${detConflictTomorrow.reply}`
  );
  assert.ok(
    detConflictTomorrow.recommendedWorkout &&
      isPureAerobicWorkout(detConflictTomorrow.recommendedWorkout) &&
      Math.round(detConflictTomorrow.recommendedWorkout.duration_seconds / 60) === 150,
    'Must offer the 150m habit-matched steady low-Z2 replacement when tomorrow’s calendar has a back-to-back hard session!'
  );
}

// ── 76. Gel Pantry -> Global Coach Brain Sync & Universal AI Coach Toolset ──
{
  const customPantry = [
    { id: 'g1', name: '迈胜等渗胶', kind: 'isotonic_gel' as const, carbG: 25, kcal: 100, sodiumMg: 120, caffeineMg: 0, inStock: true },
    { id: 'g2', name: 'Maurten Caf 100', kind: 'caffeine_gel' as const, carbG: 25, kcal: 100, sodiumMg: 55, caffeineMg: 100, inStock: true },
    { id: 'g3', name: '宝矿力碳水粉', kind: 'drink_mix' as const, carbG: 40, kcal: 160, sodiumMg: 300, caffeineMg: 0, inStock: true },
    { id: 'g4', name: '固态能量棒', kind: 'solid_bar' as const, carbG: 35, kcal: 155, sodiumMg: 120, caffeineMg: 0, inStock: false },
  ];

  // (a) Plugin writes structured `diet.fuel_pantry` fact into Global Coach Brain
  const ops = buildFuelPantryPluginMemoryOps(customPantry);
  assert.equal(ops.length, 1);
  assert.equal(ops[0].op, 'upsert_fact');
  const committed = commitGlobalMemoryOps({
    brain: ensureCoachBrain(null, null),
    legacyMemory: null,
    ops,
    todayYmd: '2026-12-31',
  });
  const pantryFact = committed.brain.facts['diet.fuel_pantry'];
  assert.ok(pantryFact);
  assert.ok(pantryFact.summaryZh.includes('迈胜等渗胶'));
  assert.ok(pantryFact.summaryZh.includes('Maurten Caf 100'));
  assert.equal((pantryFact.structuredValue?.items as unknown[]).length, 4);

  // (b) Unified compileCoachContext exposes pantry to ALL AI surfaces even when only stored in brain
  const compiled = compileCoachContext({
    surface: 'plan_intake',
    todayYmd: '2026-12-31',
    ftp: 250,
    weightKg: 68,
    activities: [],
    coachBrain: committed.brain,
    locale: 'zh',
  });
  assert.ok(compiled.promptBriefZh.includes('迈胜等渗胶'));
  assert.ok(compiled.promptBriefZh.includes('plan_on_bike_fueling'));
  assert.ok(compiled.promptBriefEn.includes('Maurten Caf 100'));

  // (c) Universal tool runtime: read-only surface blocks update_fuel_pantry, allows get & plan
  const roRuntime = createFuelPantryToolRuntime({
    pantry: resolveEffectiveFuelPantry(null, pantryFact.structuredValue?.items, 'zh'),
    ftp: 250,
    weightKg: 68,
    locale: 'zh',
    allowWrite: false,
  });
  assert.equal(roRuntime.tools.length, FUEL_PANTRY_READ_TOOLS.length);
  const readRes = roRuntime.execute('get_fuel_pantry', {});
  assert.equal(readRes.ok, true);
  assert.equal(readRes.activeCount, 3);
  const planRes = roRuntime.execute('plan_on_bike_fueling', {
    durationMin: 180,
    intensity: 'sweetspot_threshold',
    workoutName: '四明山 3h 拉练',
  });
  assert.equal(planRes.ok, true);
  assert.equal(planRes.needsCarbs, true);
  assert.ok(Number(planRes.totalCarbG) >= 120);
  assert.ok(Number(planRes.totalCaffeineMg) <= MAX_SAFE_CAFFEINE_MG);
  const blockedWrite = roRuntime.execute('update_fuel_pantry', {
    action: 'upsert',
    name: '自制糖盐水',
    carbG: 60,
  });
  assert.equal(blockedWrite.ok, false);
  assert.equal(roRuntime.wasMutated(), false);

  // (d) Write-enabled runtime (Daily Coach Chat / Nutrition Advisor): upsert + toggle + delete
  const rwRuntime = createFuelPantryToolRuntime({
    pantry: customPantry,
    ftp: 250,
    weightKg: 68,
    locale: 'zh',
    allowWrite: true,
  });
  assert.equal(rwRuntime.tools.length, FUEL_PANTRY_ALL_TOOLS.length);
  const added = rwRuntime.execute('update_fuel_pantry', {
    action: 'upsert',
    name: 'SiS Beta 双源胶',
    carbG: 40,
    sodiumMg: 50,
  });
  assert.equal(added.ok, true);
  assert.equal(rwRuntime.wasMutated(), true);
  assert.equal(rwRuntime.getPantry().length, 5);
  assert.ok(rwRuntime.getPantry().some((p) => p.name === 'SiS Beta 双源胶' && p.kind === 'high_carb_gel'));

  const toggled = rwRuntime.execute('update_fuel_pantry', {
    action: 'toggle',
    name: 'Maurten Caf 100',
    inStock: false,
  });
  assert.equal(toggled.ok, true);
  assert.equal(rwRuntime.getPantry().find((p) => p.id === 'g2')?.inStock, false);

  const deleted = rwRuntime.execute('update_fuel_pantry', {
    action: 'delete',
    name: '固态能量棒',
  });
  assert.equal(deleted.ok, true);
  assert.equal(rwRuntime.getPantry().length, 4);
}

// ── 77. 1:1 Title-to-Blocks Synthesis + Auto-Healer + Multi-Day (Threshold + 3h Z2) Block-Fatigue Guard ──
{
  // (a) Exact screenshot mismatch bug: a 90m 3×20m catalog workout was slapped with title "阈值过欠 5×10分钟"!
  const fake3x20Catalog: Workout = {
    id: 'cat_3x20_steady',
    name: '3×20m Steady Threshold',
    description: '3×20m threshold',
    category: 'threshold',
    source: 'Catalog',
    sportType: 'bike',
    tags: ['threshold'],
    author: 'Catalog',
    duration_seconds: 5400,
    normalized_power_pct: 0.85,
    blocks: [
      { type: 'Warmup', duration: 600, powerLow: 0.5, powerHigh: 0.72 },
      { type: 'SteadyState', duration: 1200, power: 0.96 },
      { type: 'SteadyState', duration: 300, power: 0.4 },
      { type: 'SteadyState', duration: 1200, power: 0.96 },
      { type: 'SteadyState', duration: 300, power: 0.4 },
      { type: 'SteadyState', duration: 1200, power: 0.96 },
      { type: 'Cooldown', duration: 600, powerLow: 0.6, powerHigh: 0.45 },
    ],
    raw_zwo_file: '',
  };

  assert.equal(
    doesWorkoutMatchTitleSpec('阈值过欠 5×10分钟', fake3x20Catalog),
    false,
    '3×20m flat steady workout MUST fail doesWorkoutMatchTitleSpec for "阈值过欠 5×10分钟"!'
  );

  // Scheduling "阈值过欠 5×10分钟" (90m) even when `fake3x20Catalog` is in `catalog` MUST build 5×10m serrated Over-Under blocks!
  const execOu = executeCoachCalendarOps({
    ops: [
      {
        action: 'schedule',
        date: '2027-01-02',
        focus: 'threshold',
        durationMin: 90,
        title: '阈值过欠 5×10分钟',
      },
    ],
    todayYmd: '2026-12-31',
    scheduledWorkouts: [],
    catalog: [fake3x20Catalog],
    hydrateWorkout: (w) => w,
  });
  const scheduledOu = execOu.nextScheduledWorkouts[0];
  assert.ok(scheduledOu, 'Expected scheduled Over-Under workout');
  assert.equal(scheduledOu.title, '阈值过欠 5×10分钟');
  assert.equal(scheduledOu.workout.duration_seconds, 5400);
  assert.equal(
    doesWorkoutMatchTitleSpec('阈值过欠 5×10分钟', scheduledOu.workout),
    true,
    'Synthesized "阈值过欠 5×10分钟" MUST contain 5 real 10m serrated Under(93%)/Over(104%) sets!'
  );

  // Auto-healer on server startup (`healScheduledWorkoutTitleBlockMismatch`) fixes existing saved 3×20m records in place!
  const corruptSavedItem: ScheduledWorkoutItem = {
    id: 'sched_corrupt_ou',
    date: '2027-01-01',
    source: 'today_coach',
    workoutId: fake3x20Catalog.id,
    workout: { ...fake3x20Catalog, name: '阈值过欠 5×10分钟' },
    title: '阈值过欠 5×10分钟',
    notes: '昨天阈值后恢复48小时',
    status: 'planned',
    createdAt: '2026-12-30T12:00:00Z',
    updatedAt: '2026-12-30T12:00:00Z',
  };
  const healedRes = healScheduledWorkoutTitleBlockMismatch(corruptSavedItem);
  assert.equal(healedRes.healed, true, 'Must auto-heal saved 3×20m workout masquerading as "阈值过欠 5×10分钟"');
  assert.equal(
    doesWorkoutMatchTitleSpec('阈值过欠 5×10分钟', healedRes.item.workout),
    true,
    'Auto-healed workout blocks must match 5×10m Over-Under 1:1'
  );
  assert.ok(
    !/昨天阈值/.test(healedRes.item.workout.description),
    `Healed workout description must not leak confusing "昨天" note: ${healedRes.item.workout.description}`
  );

  // Also verify "长骑 + VO2 6×3分钟" (240m) compiles 6 distinct 3-minute @108% VO2 blocks inside exact 4h duration
  const vo2Long = buildStructuredWorkoutFromTitleSpec({
    rawTitle: '长骑 + VO2 6×3分钟',
    durationMin: 240,
    focus: 'vo2max',
  });
  assert.equal(vo2Long.duration_seconds, 14400);
  assert.equal(doesWorkoutMatchTitleSpec('长骑 + VO2 6×3分钟', vo2Long), true);

  // (b) Exact multi-day block fatigue scenario from user (`我昨天阈值 今天3小时 明天还推荐我阈值 就很蠢`):
  // Rider habits: Mon/Fri REST, Tue 2h, Wed Threshold, Thu 2.5-3h Z2, Sat 3h, Sun 4h Long Ride.
  // Today is Thu 2026-12-31; Wed 12-30 was Threshold (103 TSS); Thu 12-31 has 3h Z2 scheduled!
  const hist77: ActivityRecord[] = [];
  for (const mon of ['2026-12-07', '2026-12-14', '2026-12-21', '2026-12-28']) {
    const mk = (offset: number, sec: number, isQ: boolean, ifVal: number, name: string) => {
      const date = new Date(Date.parse(`${mon}T00:00:00Z`) + offset * 86_400_000)
        .toISOString()
        .slice(0, 10);
      if (date > '2026-12-30') return;
      hist77.push({
        ...sampleActivity,
        id: `h77_${date}`,
        date,
        name,
        movingSec: sec,
        workKj: Math.round(sec * 0.145),
        tss: Math.round((sec / 3600) * ifVal * ifVal * 100),
        countsAsQuality: isQ,
        intensityFactor: ifVal,
      });
    };
    mk(1, 7200, false, 0.66, '有氧耐力 2h'); // Tue
    mk(2, 4860, true, 0.87, '持续阈值 3×15分'); // Wed (incl 2026-12-30!)
    mk(3, 9000, false, 0.65, '长有氧耐力 2.5h'); // Thu (prior weeks)
    mk(5, 10800, true, 0.83, '周六长骑+阈值 3h'); // Sat
    mk(6, 14400, false, 0.68, '周日长距离耐力 4h'); // Sun
  }

  const thu3hPlanned: ScheduledWorkoutItem = {
    id: 'sched_thu_3h',
    date: '2026-12-31',
    source: 'icu_import',
    workoutId: 'icu_thu_3h',
    workout: buildPureSteadyZ2Workout({ durationMin: 180, customTitle: '有氧耐力 3h' }),
    title: '有氧耐力 3h',
    status: 'planned',
    createdAt: '2026-12-30T10:00:00Z',
    updatedAt: '2026-12-30T10:00:00Z',
  };

  const bp77 = buildPersonalWeekHabitBlueprint({
    todayYmd: '2026-12-31',
    activities: hist77,
  });

  // Eligibility for tomorrow Friday 2027-01-01 MUST forbid high intensity (`quality_plus_long_endurance_block`) & recommend rest!
  const friElig = evaluateDayIntensityEligibility({
    targetDateYmd: '2027-01-01',
    todayYmd: '2026-12-31',
    activities: hist77,
    scheduledWorkouts: [thu3hPlanned],
    blueprint: bp77,
  });
  assert.equal(friElig.allowHighIntensity, false, 'Tomorrow Fri 01-01 MUST forbid Threshold after Wed Threshold + Thu 3h Z2!');
  assert.equal(friElig.reason, 'quality_plus_long_endurance_block');
  assert.equal(friElig.recommendRest, true);

  const guardPrompt = formatMultiDayBlockLoadGuardForPrompt({
    todayYmd: '2026-12-31',
    userMessage: '明天怎么练',
    activities: hist77,
    scheduledWorkouts: [thu3hPlanned],
    blueprint: bp77,
    locale: 'zh',
  });
  assert.ok(
    guardPrompt.includes('2027-01-01') && guardPrompt.includes('彻底全休') && guardPrompt.includes('2027-01-02'),
    `Multi-day prompt guard must mandate Fri 01-01 Full Rest & shift quality to Sat 01-02: ${guardPrompt}`
  );

  // Even when a misaligned LLM returns ONLY 2 ops (`周五 01-01 阈值过欠 5×10分钟` + `周日 01-03 长骑 + VO2 6×3分钟`),
  // `buildFallbackCalendarOpsIfNeeded` MUST reject Friday rest-day & block-fatigue violation -> schedule Sat 01-02 + Sun 01-03 pure Z2!
  const bad2Ops = sanitizeLlmCalendarOps(
    [
      { action: 'schedule', date: '2027-01-01', focus: 'threshold', durationMin: 90, title: '阈值过欠 5×10分钟' },
      { action: 'schedule', date: '2027-01-03', focus: 'vo2max', durationMin: 240, title: '长骑 + VO2 6×3分钟' },
    ],
    '2026-12-31'
  );
  const repairedPartialOps = buildFallbackCalendarOpsIfNeeded({
    userMessage: '调整本周接下来的计划',
    existingOps: bad2Ops,
    todayYmd: '2026-12-31',
    activities: hist77,
    scheduledWorkouts: [thu3hPlanned],
    locale: 'zh',
  });
  assert.ok(
    !repairedPartialOps.some((o) => o.action === 'schedule' && o.date === '2027-01-01'),
    'Must NEVER leave a scheduled workout on Friday 2027-01-01 (habitual rest day + post Threshold & 3h Z2)!'
  );
  const satRepaired = repairedPartialOps.find((o) => o.action === 'schedule' && o.date === '2027-01-02');
  const sunRepaired = repairedPartialOps.find((o) => o.action === 'schedule' && o.date === '2027-01-03');
  assert.ok(satRepaired, 'Must schedule quality/endurance on habitual Saturday 2027-01-02 after Friday rest');
  assert.ok(sunRepaired && sunRepaired.focus === 'endurance', 'Sunday 2027-01-03 MUST stay pure Z2 endurance (never back-to-back VO2 after Saturday quality!)');

  // And when Friday 01-01 ALREADY had "阈值过欠 5×10分钟" scheduled and rider pushes back "可是我今天要骑3小时",
  // `buildFallbackCalendarOpsIfNeeded` deterministically emits `{ action: 'clear', date: '2027-01-01' }` + moves quality to Sat 01-02!
  const pushbackOps = buildFallbackCalendarOpsIfNeeded({
    userMessage: '可是我今天要骑3小时',
    existingOps: [],
    todayYmd: '2026-12-31',
    activities: hist77,
    scheduledWorkouts: [thu3hPlanned, healedRes.item],
    locale: 'zh',
  });
  assert.ok(
    pushbackOps.some((o) => o.action === 'clear' && o.date === '2027-01-01'),
    'Rider pushback "可是我今天要骑3小时" MUST clear tomorrow Friday 2027-01-01’s mistaken Threshold workout to Full Rest!'
  );
  assert.ok(
    pushbackOps.some((o) => o.action === 'schedule' && o.date === '2027-01-02'),
    'Rider pushback MUST shift the weekend quality session to fresh legs on Saturday 2027-01-02!'
  );
}

// 78. Homepage First-Screen Zero-Jump Coach Chat Retention (64 Messages + historyByDate) & Payload Compaction
{
  assert.ok(
    MAX_COACH_CHAT_MESSAGES >= 64,
    `MAX_COACH_CHAT_MESSAGES must cover full 30-turn Pro daily conversations (>=64), got ${MAX_COACH_CHAT_MESSAGES}`
  );
  const full60Msgs = Array.from({ length: 60 }, (_, idx) => ({
    id: `m_${idx}`,
    role: (idx % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
    content: `turn ${idx}`,
    createdAt: '2026-12-31T08:00:00Z',
  }));
  const archivedYesterday = [
    { id: 'y_1', role: 'user' as const, content: '昨天吃了牛肉面', createdAt: '2026-12-30T12:00:00Z' },
    { id: 'y_2', role: 'assistant' as const, content: '已记入昨日营养', createdAt: '2026-12-30T12:00:02Z' },
  ];
  const storedChat = {
    date: '2026-12-31',
    turnsUsed: 30,
    messages: full60Msgs,
    historyByDate: {
      '2026-12-30': archivedYesterday,
    },
  };
  const todayMsgs = getActiveDayCoachMessages(storedChat, '2026-12-31');
  assert.equal(todayMsgs.length, 60, 'All 60 messages (30 Pro turns) of today MUST remain intact without mid-day truncation');
  const yesterdayMsgs = getActiveDayCoachMessages(storedChat, '2026-12-30');
  assert.equal(yesterdayMsgs.length, 2, 'Archived yesterday messages must remain retrievable from historyByDate');
  const tomorrowMsgs = getActiveDayCoachMessages(storedChat, '2027-01-01');
  assert.equal(tomorrowMsgs.length, 0, 'Unseen future date must start cleanly with 0 messages');
}

// 79. SQLite WAL Incremental Persistence, Unified Homepage-Coach Arbitrator & Analytics Log Rotation
{
  // (a) SQLite WAL round-trip: sessions, meal/chat core_state, in-place activity mutation, cpWindows rehydration, empiricalPool
  const prevDir = process.env.DATA_DIR;
  const sqlDir = path.join(tmpDir, 'sqlite-wal-verify');
  process.env.DATA_DIR = sqlDir;
  resetMultiUserDbCache();
  try {
    const u = createUserAccount({
      account: 'wal@example.com',
      accountKind: 'email',
      nickname: 'WAL Rider',
      ftp: 230,
      weightKg: 55,
      gender: 'F',
    });
    const tok = createSessionForUser(u.id);
    upsertRealActivities(u.id, [
      {
        ...sampleActivity,
        id: 'act_wal_1',
        name: 'Zwift 阈值 3×15分',
        date: '2026-12-30',
        streamPreview: [{ t: 0, w: 200 }, { t: 60, w: 220 }],
        cpWindows: {
          '300': {
            durationSec: 300,
            watts: 265,
            startSec: 120,
            endSec: 420,
            activityId: 'act_wal_1',
            activityName: 'Zwift 阈值 3×15分',
            date: '2026-12-30',
          },
        },
      },
    ]);
    // Mutate activity in-place (simulating Strava writeback / leg-feel check-in) + add meal log
    const st = getUserState(u.id);
    st.activities[0].subjectiveFeel = 'normal';
    st.activities[0].aiReview = '间歇功率输出非常稳。';
    st.activities[0].aiReviewVersion = 2;
    st.nutritionLogs['2026-12-31'] = [
      {
        id: 'meal_wal_1',
        date: '2026-12-31',
        slot: 'lunch',
        rawText: '牛肉面',
        items: [{ name: '牛肉面', amountText: '1碗', kcal: 580, carbG: 75, proteinG: 28, fatG: 16 }],
        totalKcal: 580,
        carbG: 75,
        proteinG: 28,
        fatG: 16,
        createdAt: '2026-12-31T04:00:00Z',
      },
    ];
    saveUserState(u.id, st);
    upsertEmpiricalSample(u.id, {
      gender: 'F',
      ageGroup: '30-39',
      weightKg: 55,
      province: '浙江',
      w5s: 650,
      w1m: 380,
      w5m: 265,
      w20m: 235,
      w60m: 215,
      durabilityRatio: 0.94,
    });

    // Force cold reload from cycling-hub.sqlite
    resetMultiUserDbCache();
    const sessUser = resolveSessionUser(tok);
    assert.ok(sessUser && sessUser.id === u.id, 'Session must survive SQLite WAL reload');
    const reloadedSt = getUserState(u.id);
    assert.equal(reloadedSt.nutritionLogs['2026-12-31']?.length, 1, 'Core state meal log must persist in SQLite WAL');
    const reAct = reloadedSt.activities[0];
    assert.equal(reAct.subjectiveFeel, 'normal', 'In-place activity mutation must be detected & persisted in SQLite WAL');
    assert.equal(reAct.aiReview, '间歇功率输出非常稳。', 'Cold detail_json (aiReview/streamPreview) must rehydrate');
    assert.equal(reAct.streamPreview?.length, 2, 'Cold streamPreview must rehydrate');
    assert.equal(
      reAct.cpWindows['300']?.activityName,
      'Zwift 阈值 3×15分',
      'Deduplicated cpWindows activityName must rehydrate 1:1'
    );
    assert.equal(loadMultiUserDb().empiricalPool.length, 1, 'empirical_pool row must persist in SQLite WAL');
  } finally {
    if (prevDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDir;
    resetMultiUserDbCache();
  }

  // (b) Unified Homepage-Coach Arbitrator: "Yesterday Wed Threshold + Today Thu 3h Z2 -> Tomorrow Fri habitual rest"
  // Homepage Right-Side Card (`resolveDashboardWorkoutSlot`) MUST NOT recommend Threshold on Fri 2027-01-01;
  // it must defer prescription to habitual Saturday 2027-01-02 (matching Coach Brain 100%)!
  const arbitratedHist: ActivityRecord[] = [];
  for (let w = 1; w <= 6; w++) {
    const baseMon = shiftYmdUtc('2026-12-28', -7 * w);
    arbitratedHist.push(
      { ...sampleActivity, id: `arb_tue_${w}`, date: shiftYmdUtc(baseMon, 1), movingSec: 7200, tss: 82, countsAsQuality: false, intensityFactor: 0.68, stimulusClass: 'endurance' },
      { ...sampleActivity, id: `arb_wed_${w}`, date: shiftYmdUtc(baseMon, 2), movingSec: 7200, tss: 105, countsAsQuality: true, intensityFactor: 0.85, stimulusClass: 'tempo_threshold' },
      { ...sampleActivity, id: `arb_thu_${w}`, date: shiftYmdUtc(baseMon, 3), movingSec: 9000, tss: 98, countsAsQuality: false, intensityFactor: 0.67, stimulusClass: 'endurance' },
      { ...sampleActivity, id: `arb_sat_${w}`, date: shiftYmdUtc(baseMon, 5), movingSec: 10800, tss: 142, countsAsQuality: true, intensityFactor: 0.82, stimulusClass: 'tempo_threshold' },
      { ...sampleActivity, id: `arb_sun_${w}`, date: shiftYmdUtc(baseMon, 6), movingSec: 14400, tss: 168, countsAsQuality: false, intensityFactor: 0.66, stimulusClass: 'endurance' }
    );
  }
  arbitratedHist.push(
    { ...sampleActivity, id: 'arb_cur_wed_thresh', date: '2026-12-30', movingSec: 7200, tss: 103, countsAsQuality: true, intensityFactor: 0.85, stimulusClass: 'tempo_threshold' },
    { ...sampleActivity, id: 'arb_cur_thu_3h', date: '2026-12-31', movingSec: 10800, tss: 122, countsAsQuality: false, intensityFactor: 0.66, stimulusClass: 'endurance' }
  );
  const slotAfterWedThreshThu3h = resolveDashboardWorkoutSlot({
    todayYmd: '2026-12-31',
    isPro: true,
    profile: { ...profile, membership: 'pro', ftp: 210, weightKg: 50 },
    activities: arbitratedHist,
    scheduledWorkouts: [],
    catalogWorkouts: [
      {
        ...repeatFixtureWorkout,
        id: 'cat_thresh_90',
        name: '持续阈值 3×15分',
        category: 'threshold',
        tags: ['threshold'],
        duration_seconds: 5400,
        normalized_power_pct: 0.86,
      },
    ],
    limiterKey: 'threshold',
  });
  assert.equal(slotAfterWedThreshThu3h.kind, 'personalized');
  assert.equal(
    slotAfterWedThreshThu3h.date,
    '2027-01-02',
    `Homepage card MUST defer habitual rest + post-block Friday 2027-01-01 to Saturday 2027-01-02, got ${slotAfterWedThreshThu3h.date}`
  );
  assert.ok(
    slotAfterWedThreshThu3h.rationale.includes('全休'),
    `Homepage card rationale must explain keeping Friday as full rest: ${slotAfterWedThreshThu3h.rationale}`
  );

  // (c) Analytics monthly log rotation (>6MB archives >35d old events while preserving recent 35d hot lines)
  const rotDir = path.join(tmpDir, 'events-rot');
  fs.mkdirSync(rotDir, { recursive: true });
  const rotFile = path.join(rotDir, 'events.jsonl');
  const oldLine = JSON.stringify({ ts: '2026-10-15T08:00:00Z', date: '2026-10-15', source: 'client', event: 'page_view', userId: null, pad: 'x'.repeat(240) });
  const newLine = JSON.stringify({ ts: '2026-12-30T08:00:00Z', date: '2026-12-30', source: 'client', event: 'page_view', userId: null, pad: 'y'.repeat(240) });
  const bigBuf = `${Array(15000).fill(oldLine).join('\n')}\n${Array(12000).fill(newLine).join('\n')}\n`;
  fs.writeFileSync(rotFile, bigBuf);
  const rotated = rotateEventsLogIfNeeded(rotFile, Date.UTC(2026, 11, 31, 2, 0, 0));
  assert.equal(rotated, true, 'rotateEventsLogIfNeeded must archive >35d lines when file exceeds 6MB');
  assert.ok(fs.existsSync(path.join(rotDir, 'archive', 'events-2026-10.jsonl')), 'Archived month file must exist');
  const remainingHot = fs.readFileSync(rotFile, 'utf-8').trim().split('\n');
  assert.equal(remainingHot.length, 12000, 'All recent 35d hot lines must stay in events.jsonl');
}

// 80. Mobile Post-Send Chat Retention, Older Workout Card Auto-Collapse & Duplicate Meal Retry Guard
{
  // (a) Duplicate acknowledgement replies MUST NOT be treated as a missed new meal log claim
  assert.equal(
    detectFalseMealLogClaim('早餐的红薯已经记好了，不用重复记。今天先按原计划骑满3小时Z2，明天安心休息。'),
    false,
    'Duplicate meal reassurance must NOT trigger fallback double-logging'
  );
  assert.equal(
    detectFalseMealLogClaim('这个红薯刚才已经记过了，今天先按原计划骑满3小时Z2。'),
    false
  );
  assert.equal(
    detectFalseMealLogClaim('Already logged earlier — no need to log again.'),
    false
  );
  assert.equal(
    detectFalseMealLogClaim('红薯已记到早餐。个儿大小没说的话，我先按中等大小估算。'),
    true
  );

  // (a2) Speech-Action Consistency: even if LLM populates candidateItems while saying "不用重复记 / 不要重复记",
  // shouldSkipDuplicateMealLog MUST block double-insertion, while still allowing explicit "又吃了一个"
  assert.equal(detectDuplicateActionRefusal('早餐的红薯已经记好了，不用重复记。'), true);
  assert.equal(detectDuplicateActionRefusal('不要重复记啦，早上那份已经入账了。'), true);
  assert.equal(detectDuplicateActionRefusal('别重复记，已经在早餐里了。'), true);
  assert.equal(isExplicitAdditiveIntake('早上又吃了一个红薯'), true);
  assert.equal(isExplicitAdditiveIntake('早上吃了一个红薯'), false);

  const existingSweetPotato = [
    {
      id: 'meal_sp_1',
      date: '2026-12-31',
      slot: 'breakfast' as const,
      rawText: '早上吃了一个红薯',
      items: [{ name: '红薯', portion: '1个', kcal: 130, carbG: 30, proteinG: 2, fatG: 0, source: 'ai' as const }],
      totalKcal: 130,
      carbG: 30,
      proteinG: 2,
      fatG: 0,
      createdAt: '2026-12-31T03:33:26.000Z',
    },
  ];
  const candidateSteamedSp = [
    { name: '蒸红薯', portion: '1个（约200克）', kcal: 172, carbG: 40, proteinG: 3, fatG: 0, source: 'ai' as const },
  ];

  // LLM says "不用重复记" YET returned `mealLog` ("蒸红薯" 172 kcal) -> MUST skip!
  assert.equal(
    shouldSkipDuplicateMealLog({
      userMessage: '早上吃了一个红薯',
      replyText: '早餐的红薯已经记好了，不用重复记。今天先按原计划骑满3小时Z2，明天安心休息。',
      mealSlot: 'breakfast',
      rawFoodText: '一个红薯',
      candidateItems: candidateSteamedSp,
      existingDayMeals: existingSweetPotato,
      nowMs: Date.parse('2026-12-31T05:00:00.000Z'), // even 90 min later!
    }),
    true,
    'Reply refusing duplicate log MUST suppress meal insertion regardless of elapsed time'
  );

  // Within 10 min retry ("红薯" vs "蒸红薯") even if reply text didn't mention duplicate -> MUST skip!
  assert.equal(
    shouldSkipDuplicateMealLog({
      userMessage: '早上吃了一个红薯',
      replyText: '红薯优质碳水，适合今天Z2垫底。',
      mealSlot: 'breakfast',
      rawFoodText: '一个红薯',
      candidateItems: candidateSteamedSp,
      existingDayMeals: existingSweetPotato,
      nowMs: Date.parse('2026-12-31T03:38:00.000Z'),
    }),
    true,
    'Normalized food token retry within 10m ("红薯" <-> "蒸红薯") MUST suppress duplicate insertion'
  );

  // Explicit additive ("我又吃了一个红薯") -> MUST allow!
  assert.equal(
    shouldSkipDuplicateMealLog({
      userMessage: '早上我又吃了一个红薯',
      replyText: '第二个红薯也帮你记上早餐了。',
      mealSlot: 'breakfast',
      rawFoodText: '一个红薯',
      candidateItems: candidateSteamedSp,
      existingDayMeals: existingSweetPotato,
      nowMs: Date.parse('2026-12-31T03:35:00.000Z'),
    }),
    false,
    'Explicit additive meal ("又吃了一个") MUST NOT be blocked'
  );

  // (b) useCoachChatSession must NEVER re-apply stale initialCoachChat when `sending` flips true -> false
  const sessionSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/coach/useCoachChatSession.ts'),
    'utf-8'
  );
  assert.ok(
    !/\[profileId,\s*todayYmd,\s*isPro,\s*initialCoachChat,\s*sending\]/.test(sessionSrc),
    'initialCoachChat hydration effect MUST NOT depend on `sending` (causes post-send message disappearance)'
  );
  assert.ok(
    sessionSrc.includes('lastAppliedInitialSigRef') && sessionSrc.includes('onCoachChatUpdated'),
    'useCoachChatSession must guard against stale initialCoachChat snapshots and propagate live updates to App state'
  );

  // (c) CoachChatThread must auto-collapse non-latest InlineWorkoutCards so older course cards never obstruct mobile chat
  const threadSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/coach/CoachChatThread.tsx'),
    'utf-8'
  );
  assert.ok(
    threadSrc.includes('defaultCollapsed={!isLatestMessage}'),
    'Older turns with recommendedWorkout must auto-collapse on mobile/chat history'
  );

  // (d) Anti-cliché human tone sanitizer: strips greasy LLM endings ("，川菜这顿就稳了。") while keeping natural "稳住了"
  assert.equal(
    sanitizeRideReviewText('配碗米饭和青菜，川菜这顿就稳了。'),
    '配碗米饭和青菜。'
  );
  assert.equal(
    sanitizeRideReviewText('今晚早点睡，恢复就稳了！'),
    '今晚早点睡！'
  );
  assert.equal(
    sanitizeRideReviewText('后半程心率稳住了，踏频也很顺。'),
    '后半程心率稳住了，踏频也很顺。'
  );

  // (e) Global Human Coach Voice Charter wired across all 6 LLM plugins + Feishu-style emoji reactions
  const pluginFiles = [
    'server/coach/plugins/dailyCoachChatPlugin.ts',
    'server/coach/plugins/nutritionLlmPlugin.ts',
    'server/coach/plugins/rideReviewAndBriefPlugin.ts',
    'server/coach/plugins/todayDecisionPlugin.ts',
    'server/coach/plugins/racePlanIntakePlugin.ts',
    'server/coach/plugins/racePlanRevisePlugin.ts',
  ];
  for (const rel of pluginFiles) {
    const src = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf-8');
    assert.ok(
      src.includes('HUMAN_COACH_VOICE_CHARTER_ZH'),
      `Plugin ${rel} must enforce global HUMAN_COACH_VOICE_CHARTER_ZH`
    );
  }

  assert.equal(sanitizeCoachReactionEmoji('😋'), '😋');
  assert.equal(sanitizeCoachReactionEmoji('🌶️'), '🌶️');
  assert.equal(sanitizeCoachReactionEmoji('🔥💪'), '🔥');
  assert.equal(sanitizeCoachReactionEmoji('好棒'), null);
  assert.equal(sanitizeCoachReactionEmoji('ok'), null);
  assert.equal(sanitizeCoachReactionEmoji(null), null);

  assert.equal(
    inferDeterministicCoachReaction({ userMessage: '今天加班太累了不想骑' }),
    '🫂'
  );
  assert.equal(
    inferDeterministicCoachReaction({ userMessage: '但是我想要吃腰花儿' }),
    '😋'
  );
  assert.equal(
    inferDeterministicCoachReaction({ userMessage: '早上吃了一个红薯', hasLoggedMeal: true }),
    '🍠'
  );
  assert.equal(
    inferDeterministicCoachReaction({ userMessage: '今天顶完了3x15阈值没掉瓦' }),
    '🔥'
  );
  assert.equal(
    inferDeterministicCoachReaction({ userMessage: '明天课程我需要注意什么' }),
    null
  );
  assert.equal(
    inferDeterministicCoachReaction({ userMessage: '早上好' }),
    '☀️'
  );
  assert.equal(
    inferDeterministicCoachReaction({ userMessage: '你好呀' }),
    '👋'
  );
  assert.equal(
    inferDeterministicCoachReaction({ userMessage: '晚安' }),
    '🌙'
  );
  assert.equal(
    inferDeterministicCoachReaction({ userMessage: '谢谢教练' }),
    '😊'
  );
  assert.equal(formatCoachCallName('实心 兜兜（减肥版）', 'Tozuki'), '兜兜');
  assert.equal(formatCoachCallName('实心兜兜'), '兜兜');
  assert.equal(formatCoachCallName('陈方波'), '方波');
  assert.equal(formatCoachCallName('阿才才66'), '阿才才');
  assert.equal(formatCoachCallName('lemon97722'), 'Lemon');
  assert.equal(formatCoachCallName('骑行者', 'Haipeng'), 'Haipeng');
  assert.equal(formatCoachCallName('david qin'), 'David');
  assert.equal(formatCoachCallName('春阳 刘'), '春阳');
  assert.equal(formatCoachCallName('骑行者'), null);

  // 80f: Strict calendar mutation opt-in gate — greetings & read-only chats MUST NEVER auto-schedule!
  assert.equal(hasExplicitCalendarMutationIntent('早上好'), false);
  assert.equal(hasExplicitCalendarMutationIntent('但是我想要吃腰花儿'), false);
  assert.equal(hasExplicitCalendarMutationIntent('明天课程我需要注意什么'), false);
  assert.equal(hasExplicitCalendarMutationIntent('调整本周接下来的计划'), true);
  assert.equal(hasExplicitCalendarMutationIntent('可是我今天要骑3小时'), true);
  assert.equal(hasExplicitCalendarMutationIntent('帮我排一下下周训练'), true);
  assert.equal(hasExplicitCalendarMutationIntent('把明天的课取消'), true);
  const rogueOpsOnGreeting = sanitizeLlmCalendarOps(
    [{ action: 'clear', date: '2027-01-01' }],
    '2026-12-31'
  );
  const greetingCalOut = buildFallbackCalendarOpsIfNeeded({
    userMessage: '早上好',
    existingOps: rogueOpsOnGreeting,
    todayYmd: '2026-12-31',
    activities: [],
    scheduledWorkouts: [],
    locale: 'zh',
  });
  assert.deepEqual(greetingCalOut, []);
  const greetingGuardPrompt = formatMultiDayBlockLoadGuardForPrompt({
    todayYmd: '2026-12-31',
    userMessage: '早上好',
    activities: [],
    scheduledWorkouts: [],
    blueprint: buildPersonalWeekHabitBlueprint({
      todayYmd: '2026-12-31',
      activities: [],
    }),
    locale: 'zh',
  });
  assert.equal(greetingGuardPrompt, '');

  // 80g: Temporary ("this week don't touch my courses") vs Durable long-term memory + Impression visibility!
  const freezeOp = buildMemoryOpFromCoachNote({
    note: '不擅自修改训练课程',
    userMessage: '我不希望你改我的课程',
    todayYmd: '2026-12-31',
  });
  assert.ok(freezeOp && freezeOp.op === 'set_active_state', 'Calendar freeze pushback MUST be a temporary activeState, NOT permanent!');
  if (freezeOp && freezeOp.op === 'set_active_state') {
    assert.equal(freezeOp.stateKey, 'calendar_freeze');
    assert.equal(freezeOp.expiresAtDate, '2027-01-03'); // End of current ISO week (Sunday)
  }
  const committedFreeze = commitGlobalMemoryOps({
    brain: ensureCoachBrain(null, null, '2026-12-31'),
    ops: freezeOp ? [freezeOp] : [],
    todayYmd: '2026-12-31',
  });
  assert.ok(committedFreeze.brain.activeStates['calendar_freeze']);
  assert.ok(
    committedFreeze.savedSummariesZh.some((s) => s.includes('至 01-03 自动解除')),
    `Temporary activeState commit must surface explicit expiry summary: ${committedFreeze.savedSummariesZh.join(',')}`
  );
  // Next Monday 2027-01-04 -> auto-expired!
  const nextWeekBrain = ensureCoachBrain(committedFreeze.brain, null, '2027-01-04');
  assert.equal(nextWeekBrain.activeStates['calendar_freeze'], undefined, 'Temporary this-week calendar freeze MUST auto-expire next Monday!');

  // Legacy customNotes migration -> visible as temporary activeState on 2026-12-31
  const migratedFromLegacy = ensureCoachBrain(
    null,
    {
      workSchedule: 'standard',
      outdoorStyle: 'feel_outdoor_structured_indoor',
      taperPreference: 'keep_sharpness',
      minHardIntervalHours: 48,
      strengthDays: [],
      allowTwoRidesPerDay: false,
      cycleSensitive: false,
      customNotes: '不擅自修改训练课程；这几天不要调整或改动训练课程',
      updatedAt: '2026-12-31T05:58:52.226Z',
    },
    '2026-12-31'
  );
  assert.ok(migratedFromLegacy.activeStates['calendar_freeze']);
  assert.equal(migratedFromLegacy.activeStates['calendar_freeze'].expiresAtDate, '2027-01-03');
  assert.equal(migratedFromLegacy.facts['user.custom_notes'], undefined);

  // Explicit permanent request -> durable fact
  const permOp = buildMemoryOpFromCoachNote({
    note: '以后一直都不要自动修改课表',
    userMessage: '以后一直都不要自动修改我的课表',
    todayYmd: '2026-12-31',
  });
  assert.ok(permOp && permOp.op === 'upsert_fact', 'Explicit permanent phrasing must create a durable fact');
}

// ── 81. Unified Supplement Cabinet (Empty-by-Default Fuel Funnel + Dynamic Daily Supplements) ──
{
  // (a) Unconfigured v2 fuel pantry MUST be empty (inStockCount === 0) and MUST ignore fake legacy v1 defaults
  assert.equal(FUEL_PANTRY_STORAGE_KEY, 'chub_fuel_pantry_v2');
  const rawStore = new Map<string, string>();
  rawStore.set(
    'chub_fuel_pantry_v1',
    JSON.stringify([{ id: 'preset_iso_25', name: '等渗胶', kind: 'isotonic_gel', carbG: 25, kcal: 100, sodiumMg: 110, caffeineMg: 0, inStock: true }])
  );
  const v2MockStorage = {
    getItem: (k: string) => rawStore.get(k) ?? null,
    setItem: (k: string, v: string) => { rawStore.set(k, v); },
  };
  const emptyPantry = readFuelPantry('zh', v2MockStorage);
  assert.equal(emptyPantry.length, 0, 'Unconfigured v2 pantry must start empty without inheriting v1 defaults');
  const workout90 = buildPresetTargetWorkout(90, 'sweetspot_threshold', 'zh');
  const placeholderMix = planMultiGelMix({
    workout: workout90,
    pantry: emptyPantry,
    ftp: 240,
    weightKg: 65,
    locale: 'zh',
  });
  assert.equal(placeholderMix.inStockCount, 0);
  assert.equal(placeholderMix.emptyPantry, true);
  assert.equal(placeholderMix.items.length, 0);

  // Server helper resolveEffectiveFuelPantry also stays empty when unconfigured
  assert.equal(resolveEffectiveFuelPantry(undefined, undefined, 'zh').length, 0);

  // Once user configures their own cabinet products, single-workout planner pulls real brand names!
  const userCabinetFuel = sanitizeFuelPantry([
    { id: 'brand_pocari', name: '宝矿力粉', kind: 'drink_mix', carbG: 35, kcal: 140, sodiumMg: 260, caffeineMg: 0, inStock: true },
    { id: 'brand_maction', name: '迈胜等渗胶', kind: 'isotonic_gel', carbG: 25, kcal: 100, sodiumMg: 110, caffeineMg: 0, inStock: true },
  ]);
  writeFuelPantry(userCabinetFuel, v2MockStorage);
  assert.equal(readFuelPantry('zh', v2MockStorage).length, 2);
  const personalizedMix = planMultiGelMix({
    workout: workout90,
    pantry: userCabinetFuel,
    ftp: 240,
    weightKg: 65,
    locale: 'zh',
  });
  assert.equal(personalizedMix.inStockCount, 2);
  assert.equal(personalizedMix.emptyPantry, false);
  assert.ok(
    personalizedMix.packSummary.includes('宝矿力粉') || personalizedMix.packSummary.includes('迈胜等渗胶'),
    `Personalized mix must use real user brand names, got: ${personalizedMix.packSummary}`
  );

  // (b) Dynamic Daily Supplements: empty by default, legacy auto-migration, explicit [] honored, arbitrary custom keys!
  assert.equal(resolveEffectiveDailySupplements(undefined, undefined, 'zh').length, 0);
  const migratedFromLogs = resolveEffectiveDailySupplements(
    undefined,
    {
      '2026-12-29': [
        { id: 'm1', date: '2026-12-29', key: 'iron', label: '铁', amountText: '1粒', source: 'tap', createdAt: '' },
        { id: 'm2', date: '2026-12-29', key: 'magnesium', label: '镁', amountText: '300mg', source: 'tap', createdAt: '' },
      ],
    },
    'zh'
  );
  assert.equal(migratedFromLogs.length, 2);
  assert.ok(migratedFromLogs.some((s) => s.id === 'iron' && s.active));
  assert.ok(migratedFromLogs.some((s) => s.id === 'magnesium' && s.dose === '300mg'));
  assert.equal(resolveEffectiveDailySupplements([], { '2026-12-29': [{ id: 'm1', date: '2026-12-29', key: 'iron', label: '铁', amountText: '1粒', source: 'tap', createdAt: '' }] }, 'zh').length, 0);

  const customSupps = sanitizeDailySupplements([
    { id: 'fish_oil', name: '鱼油 Omega-3', dose: '2粒', active: true, dailyReminder: true },
    { id: 'coq10', name: '辅酶 Q10', dose: '1粒', active: true },
    { id: 'fish_oil', name: '重复', dose: '1粒', active: true },
    { id: 'bad_empty', name: '   ', dose: '1粒', active: true },
  ]);
  assert.equal(customSupps.length, 2);
  assert.equal(customSupps[0].dailyReminder, true);

  // End-to-end SQLite WAL persistence + dashboard projection for custom supplement check-ins (strictly isolated tmpDir!)
  const prevDir = process.env.DATA_DIR;
  const cabinetDir = path.join(tmpDir, 'cabinet-store');
  process.env.DATA_DIR = cabinetDir;
  resetMultiUserDbCache();
  try {
    const cabinetUser = createUserAccount({
      account: 'cabinet_test@example.com',
      accountKind: 'email',
      nickname: 'CabinetTester',
    });
    const stCab = getUserState(cabinetUser.id);
    stCab.customDailySupplements = customSupps;
    saveUserState(cabinetUser.id, stCab);

    const toggledFishOil = toggleMicronutrientEntry(cabinetUser.id, '2026-12-31', {
      id: 'micro_fish_oil_1',
      date: '2026-12-31',
      key: 'fish_oil',
      label: '鱼油 Omega-3',
      amountText: '2粒',
      source: 'tap',
      createdAt: new Date().toISOString(),
    });
    assert.equal(toggledFishOil.added, true);
    const toggledCoq10 = toggleMicronutrientEntry(cabinetUser.id, '2026-12-31', {
      id: 'micro_coq10_1',
      date: '2026-12-31',
      key: 'coq10',
      label: '辅酶 Q10',
      amountText: '1粒',
      source: 'tap',
      createdAt: new Date().toISOString(),
    });
    assert.equal(toggledCoq10.added, true);

    const dashCab = buildNutritionDashboardForUser(cabinetUser.id, '2026-12-31', 0, 0, true);
    assert.equal(dashCab.customDailySupplements?.length, 2);
    assert.ok(dashCab.micronutrients?.some((m) => m.key === 'fish_oil' && m.label === '鱼油 Omega-3'));
    assert.ok(dashCab.micronutrients?.some((m) => m.key === 'coq10' && m.amountText === '1粒'));
    assert.ok(dashCab.activeReminderKeys?.includes('fish_oil'));
  } finally {
    resetMultiUserDbCache();
    if (prevDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDir;
  }
}

// ── 82. LLM Workout Multi-Gel Combination, Recovery-Valley Timing & SQLite Persistent Cache ──
{
  const defaultPoolZh = getStandardDefaultMixPool('zh');
  assert.equal(defaultPoolZh.length, 4, 'Default multi-gel pool must contain 4 standard items');
  assert.ok(defaultPoolZh.some((p) => p.kind === 'isotonic_gel' && p.carbG === 25 && p.sodiumMg === 110));
  assert.ok(defaultPoolZh.some((p) => p.kind === 'caffeine_gel' && p.carbG === 25 && p.caffeineMg === 75));
  assert.ok(defaultPoolZh.some((p) => p.kind === 'drink_mix' && p.carbG === 40 && p.sodiumMg === 300));
  assert.ok(defaultPoolZh.some((p) => p.kind === 'solid_bar' && p.carbG === 35));

  // (a) 45–60m high-intensity VO2max / threshold qualifies for short_hard fueling
  const rx50Vo2 = calculateOnBikeFueling({
    workout: { duration_seconds: 3000, normalized_power_pct: 0.92, category: 'vo2max' },
    ftp: 220,
    weightKg: 65,
    gelSpec: '25g',
    locale: 'zh',
  });
  assert.equal(rx50Vo2.tier, 'short_hard', '50m VO2max must trigger short_hard pre/warmup fueling');
  assert.equal(rx50Vo2.needsCarbs, true);

  // (b) Empty pantry (inStockCount === 0) on threshold interval workout uses Default Multi-Gel Pool
  //     with caffeine gel + recovery-valley timing (NEVER inside >=90% FTP intervals!)
  const thresholdWorkout = {
    id: 'w_thr_test_80m',
    name: '3x12m Threshold Intervals',
    category: 'threshold',
    duration_seconds: 4800,
    normalized_power_pct: 0.89,
    blocks: [
      { type: 'Warmup', duration: 600, powerLow: 0.45, powerHigh: 0.65 },
      { type: 'SteadyState', duration: 720, power: 0.95 }, // 10-22m
      { type: 'SteadyState', duration: 300, power: 0.50 }, // 22-27m valley #1
      { type: 'SteadyState', duration: 720, power: 0.95 }, // 27-39m
      { type: 'SteadyState', duration: 300, power: 0.50 }, // 39-44m valley #2
      { type: 'SteadyState', duration: 720, power: 0.95 }, // 44-56m
      { type: 'SteadyState', duration: 840, power: 0.62 }, // 56-70m aerobic cruise
      { type: 'Cooldown', duration: 600, powerLow: 0.60, powerHigh: 0.40 },
    ],
  };
  const thrStructure = analyzeWorkoutStructure(thresholdWorkout);
  assert.equal(thrStructure.hardIntervals.length, 3);
  assert.equal(thrStructure.isPureLowIntensityAerobic, false);
  const thrLocal = buildLocalWorkoutFuelingPlan({
    workout: thresholdWorkout,
    ftp: 220,
    weightKg: 65,
    pantry: [], // empty cabinet!
    locale: 'zh',
  });
  assert.equal(thrLocal.usingDefaultPantry, true);
  assert.equal(thrLocal.sourceLabel, '默认多胶组合');
  assert.ok(thrLocal.caffeineMg > 0 && thrLocal.caffeineMg <= MAX_SAFE_CAFFEINE_MG, 'High-intensity threshold must include safe caffeine gel');
  assert.ok(thrLocal.packItems.some((i) => i.kind === 'caffeine_gel'), 'Must pick caffeine gel from default pool');
  for (const step of thrLocal.timeline) {
    if (/全程|前/.test(step.minuteLabel)) continue;
    const m = step.minuteLabel.match(/(\d+)/);
    if (m) {
      assert.equal(
        isMinuteInsideHardEffort(Number(m[1]), thrStructure.segments, 0.9),
        false,
        `Gel timing ${step.minuteLabel} (${step.phaseAnchor}) must NOT fall inside >=90% FTP interval!`
      );
    }
  }

  // (c) Pure Z1/Z2 low-intensity aerobic workout (90m) MUST NOT include caffeine gel
  const easyZ2Workout = {
    id: 'w_z2_90m',
    name: '90m Aerobic Base',
    category: 'endurance',
    duration_seconds: 5400,
    normalized_power_pct: 0.66,
    blocks: [
      { type: 'Warmup', duration: 600, powerLow: 0.45, powerHigh: 0.62 },
      { type: 'SteadyState', duration: 4200, power: 0.66 },
      { type: 'Cooldown', duration: 600, powerLow: 0.62, powerHigh: 0.42 },
    ],
  };
  const z2Structure = analyzeWorkoutStructure(easyZ2Workout);
  assert.equal(z2Structure.isPureLowIntensityAerobic, true);
  const z2Local = buildLocalWorkoutFuelingPlan({
    workout: easyZ2Workout,
    ftp: 220,
    weightKg: 65,
    pantry: [],
    locale: 'zh',
  });
  assert.equal(z2Local.caffeineMg, 0, 'Pure Z1/Z2 aerobic ride MUST NOT prescribe caffeine gel');
  assert.ok(!z2Local.packItems.some((i) => i.kind === 'caffeine_gel'));

  // (d) Cache key bucketing & idempotency (202W vs 208W -> 200W bucket, 64kg vs 66kg -> 65kg bucket)
  const keyA = computeFuelingPlanCacheKey({
    workout: thresholdWorkout,
    ftp: 202,
    weightKg: 64,
    pool: defaultPoolZh,
    usingDefaultPantry: true,
    locale: 'zh',
  });
  const keyB = computeFuelingPlanCacheKey({
    workout: thresholdWorkout,
    ftp: 208,
    weightKg: 66,
    pool: defaultPoolZh,
    usingDefaultPantry: true,
    locale: 'zh',
  });
  assert.equal(keyA, keyB, 'Nearby FTP/weight within same bucket must share identical cacheKey');

  // (e) Fault-tolerant LLM JSON parser: markdown fence stripping, mid-interval snapping, safety rejection
  const fencedGood = '```json\n' + JSON.stringify({
    packItems: [
      { name: '咖啡因能量胶', kind: 'caffeine_gel', count: 1 },
      { name: '等渗能量胶', kind: 'isotonic_gel', count: 2 },
    ],
    bottles: 1.5,
    timeline: [
      { minuteLabel: "15'", phaseAnchor: '第1组阈值中段', itemText: '咖啡因能量胶 ×1', carbG: 25, isCaffeine: true },
      { minuteLabel: "25'", phaseAnchor: '第1组后 Z1 恢复谷', itemText: '等渗能量胶 ×1', carbG: 25 },
      { minuteLabel: "42'", phaseAnchor: '第2组后 Z1 恢复谷', itemText: '等渗能量胶 ×1', carbG: 25 },
      { minuteLabel: '全程', phaseAnchor: '每 15 分钟小口补水', itemText: '1.5 壶水 / 电解质', carbG: 0 },
    ],
    rationale: '主间歇搭配 1 根咖啡因胶提神，其余等渗胶全卡在组间 Z1 恢复谷避免喘气吞咽；晚间训练可换无咖啡因胶。',
  }) + '\n```';
  const parsedGood = parseAndValidateLlmFuelingJson({
    rawText: fencedGood,
    pool: defaultPoolZh.filter((p) => p.kind !== 'solid_bar'),
    structure: thrStructure,
    maxSafeCarbG: 120,
    bottles: 1.5,
    fluidMl: 750,
    baseSodiumMg: 650,
    usingDefaultPantry: true,
    sourceLabel: '默认多胶组合',
    locale: 'zh',
  });
  assert.ok(parsedGood, 'Valid fenced LLM JSON must parse cleanly');
  assert.equal(parsedGood!.totalCarbG, 75);
  assert.equal(parsedGood!.caffeineMg, 75);
  // 15' inside 10-22m @ 95% FTP MUST be snapped to pre-ride / warmup end!
  assert.ok(!parsedGood!.timeline[0].minuteLabel.includes("15'"), `Mid-interval 15' must be snapped out, got ${parsedGood!.timeline[0].minuteLabel}`);

  // Reject hallucinated caffeine on pure Z2 aerobic ride & garbage text
  const badCafOnZ2 = JSON.stringify({
    packItems: [{ name: '咖啡因能量胶', kind: 'caffeine_gel', count: 1 }],
    bottles: 1.5,
    timeline: [{ minuteLabel: "30'", phaseAnchor: 'Z2 稳态', itemText: '咖啡因能量胶 ×1', carbG: 25, isCaffeine: true }],
    rationale: '测试拦截纯有氧乱加咖啡因。',
  });
  assert.equal(
    parseAndValidateLlmFuelingJson({
      rawText: badCafOnZ2,
      pool: defaultPoolZh,
      structure: z2Structure,
      maxSafeCarbG: 120,
      bottles: 1.5,
      fluidMl: 750,
      baseSodiumMg: 750,
      usingDefaultPantry: true,
      sourceLabel: '默认多胶组合',
      locale: 'zh',
    }),
    null,
    'Parser must reject caffeine gel on pure Z1/Z2 low-intensity aerobic workout'
  );

  // Reject dumping ×2 energy gels at one single timestamp (must stagger ×1 per slot)
  const badDoubleGelDump = JSON.stringify({
    packItems: [{ name: '等渗能量胶', kind: 'isotonic_gel', count: 2 }],
    bottles: 1.5,
    timeline: [{ minuteLabel: "热身末（开骑第 10'）", phaseAnchor: '热身末', itemText: '等渗能量胶 ×2', carbG: 50 }],
    rationale: '测试拦截单点连吞两根胶。',
  });
  assert.equal(
    parseAndValidateLlmFuelingJson({
      rawText: badDoubleGelDump,
      pool: defaultPoolZh,
      structure: z2Structure,
      maxSafeCarbG: 120,
      bottles: 1.5,
      fluidMl: 750,
      baseSodiumMg: 750,
      usingDefaultPantry: true,
      sourceLabel: '默认多胶组合',
      locale: 'zh',
    }),
    null,
    'Parser must reject dumping ×2 gels in a single timeline row'
  );

  // (f) SQLite persistent cache hit across memory reset + fallback never poisons cache
  const prevDirFuel = process.env.DATA_DIR;
  const fuelCacheDir = path.join(tmpDir, 'fuel-cache-store');
  process.env.DATA_DIR = fuelCacheDir;
  resetMultiUserDbCache();
  resetFuelingPlanMemoryCache();
  try {
    let llmCalls = 0;
    const fakeOkCaller = async () => {
      llmCalls++;
      return { text: fencedGood, model: 'step-5', live: true };
    };
    const r1 = await resolveWorkoutFuelingPlan({
      workout: thresholdWorkout,
      ftp: 202,
      weightKg: 64,
      pantryItems: [],
      locale: 'zh',
      llmCaller: fakeOkCaller,
    });
    assert.equal(r1.live, true);
    assert.equal(r1.cached, false);
    assert.equal(llmCalls, 1);

    // Clear in-memory LRU to prove SQLite layer persists across server restarts!
    resetFuelingPlanMemoryCache();
    const r2 = await resolveWorkoutFuelingPlan({
      workout: thresholdWorkout,
      ftp: 208,
      weightKg: 66,
      pantryItems: [],
      locale: 'zh',
      llmCaller: fakeOkCaller,
    });
    assert.equal(r2.live, true);
    assert.equal(r2.cached, true, '2nd request in same FTP/weight bucket must hit SQLite cache!');
    assert.equal(llmCalls, 1, 'LLM must NOT be invoked again on cache hit');

    // Garbage LLM output degrades gracefully without throwing and without poisoning cache
    const brokenRes = await resolveWorkoutFuelingPlan({
      workout: easyZ2Workout,
      ftp: 220,
      weightKg: 65,
      pantryItems: [],
      locale: 'zh',
      llmCaller: async () => ({ text: 'not valid json {{{', model: 'step-5', live: true }),
    });
    assert.equal(brokenRes.live, false);
    assert.equal(brokenRes.cached, false);
    assert.equal(brokenRes.caffeineMg, 0);
    assert.ok(brokenRes.timeline.length >= 2);
  } finally {
    resetFuelingPlanMemoryCache();
    resetMultiUserDbCache();
    if (prevDirFuel === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDirFuel;
  }
}

// ── 83. Nutrition Workout Fueling Coach Plugin × CoachBrain Dietary Constraints & Tool Parity ──
{
  assert.equal(NUTRITION_WORKOUT_FUELING_PLUGIN_ID, 'plugin:nutrition-workout-fueling');
  assert.ok(
    COACH_PLUGIN_REGISTRY.some((p) => p.id === 'plugin:nutrition-workout-fueling'),
    'plugin:nutrition-workout-fueling must be registered in COACH_PLUGIN_REGISTRY'
  );

  const defaultPoolZh = getStandardDefaultMixPool('zh');
  const thresholdWorkout = {
    id: 'w_thr_brain_75m',
    name: '3x12m Threshold Intervals',
    category: 'threshold',
    duration_seconds: 4500,
    normalized_power_pct: 0.89,
    blocks: [
      { type: 'Warmup', duration: 600, powerLow: 0.45, powerHigh: 0.65 },
      { type: 'SteadyState', duration: 720, power: 0.95 },
      { type: 'SteadyState', duration: 300, power: 0.5 },
      { type: 'SteadyState', duration: 720, power: 0.95 },
      { type: 'SteadyState', duration: 300, power: 0.5 },
      { type: 'SteadyState', duration: 720, power: 0.95 },
      { type: 'SteadyState', duration: 540, power: 0.62 },
      { type: 'Cooldown', duration: 600, powerLow: 0.6, powerHigh: 0.4 },
    ],
  };

  // (a) Evening slot boilerplate ("晚课禁咖啡因") sets eveningRider ONLY — NOT blanket avoidCaffeine
  const eveningOnlyBrain = createEmptyCoachBrain();
  eveningOnlyBrain.facts['chrono.evening_slot'] = {
    key: 'chrono.evening_slot',
    category: 'chrono_schedule',
    summaryZh: '周中固定晚课 19:00–21:00（21:00 准时收工，晚课禁咖啡因）',
    summaryEn: 'Weekday evening training 19:00–21:00 (hard stop 21:00, no late caffeine)',
    structuredValue: { slotType: 'evening_fixed_end', hardEndHHMM: '21:00' },
    confidence: 'confirmed',
    sourcePlugin: 'brain:daily-chat',
    updatedAt: '2026-12-31T00:00:00Z',
  };
  const eveningDc = extractFuelingDietaryConstraints({ coachBrain: eveningOnlyBrain });
  assert.equal(eveningDc.eveningRider, true);
  assert.equal(eveningDc.avoidCaffeine, false, 'Evening slot note must NOT blanket-ban daytime caffeine');

  // (b) Explicit caffeine sensitivity in CoachBrain removes caffeine gel on hard threshold workouts
  //     AND isolates cacheKey so the public guest cache is NEVER polluted!
  const cafSensitiveBrain = createEmptyCoachBrain();
  cafSensitiveBrain.facts['diet.caffeine_sensitive'] = {
    key: 'diet.caffeine_sensitive',
    category: 'diet_micronutrient',
    summaryZh: '咖啡因敏感（喝咖啡失眠、心率易飘，忌咖啡因胶）',
    summaryEn: 'Caffeine sensitive (insomnia & elevated HR; avoid caffeine gels)',
    confidence: 'confirmed',
    sourcePlugin: 'plugin:nutrition',
    updatedAt: '2026-12-31T00:00:00Z',
  };
  const cafDc = extractFuelingDietaryConstraints({
    coachBrain: cafSensitiveBrain,
    nutritionGoal: 'fat_loss',
  });
  assert.equal(cafDc.avoidCaffeine, true);
  assert.equal(cafDc.fatLossGoal, true);
  assert.ok(cafDc.signature.includes('caf:0'));
  assert.ok(cafDc.signature.includes('fl:1'));

  const publicKey = computeFuelingPlanCacheKey({
    workout: thresholdWorkout,
    ftp: 225,
    weightKg: 65,
    pool: defaultPoolZh,
    usingDefaultPantry: true,
    locale: 'zh',
  });
  const cafSensitiveKey = computeFuelingPlanCacheKey({
    workout: thresholdWorkout,
    ftp: 225,
    weightKg: 65,
    pool: defaultPoolZh,
    usingDefaultPantry: true,
    locale: 'zh',
    dietaryConstraints: cafDc,
  });
  assert.notEqual(
    publicKey,
    cafSensitiveKey,
    'Caffeine-sensitive CoachBrain plan MUST use an isolated cacheKey distinct from public guest cache'
  );

  const prevDirBrainFuel = process.env.DATA_DIR;
  const brainFuelDir = path.join(tmpDir, 'fuel-brain-cache-store');
  process.env.DATA_DIR = brainFuelDir;
  resetMultiUserDbCache();
  resetFuelingPlanMemoryCache();
  try {
    // Public guest request gets caffeine gel on hard threshold workout
    const guestPlan = await resolveWorkoutFuelingPlan({
      workout: thresholdWorkout,
      ftp: 225,
      weightKg: 65,
      pantryItems: [],
      locale: 'zh',
      llmCaller: async () => ({
        text: JSON.stringify({
          packItems: [
            { name: '咖啡因能量胶', kind: 'caffeine_gel', count: 1 },
            { name: '等渗能量胶', kind: 'isotonic_gel', count: 2 },
          ],
          bottles: 1.5,
          timeline: [
            { minuteLabel: "开骑前 10'", phaseAnchor: '开骑前预充', itemText: '咖啡因能量胶 ×1', carbG: 25, isCaffeine: true },
            { minuteLabel: "25'", phaseAnchor: '第1组后 Z1 恢复谷', itemText: '等渗能量胶 ×1', carbG: 25 },
            { minuteLabel: "42'", phaseAnchor: '第2组后 Z1 恢复谷', itemText: '等渗能量胶 ×1', carbG: 25 },
            { minuteLabel: '全程', phaseAnchor: '每 15 分钟小口补水', itemText: '1.5 壶水 / 电解质', carbG: 0 },
          ],
          rationale: '主间歇前 25 分钟吃 1 根咖啡因胶提神，其余等渗胶落在恢复谷。',
        }),
        model: 'step-5',
        live: true,
      }),
    });
    assert.ok(guestPlan.caffeineMg > 0, 'Guest hard threshold workout should still receive caffeine gel');
    assert.equal(guestPlan.cacheKey, publicKey);

    // Caffeine-sensitive rider: even if LLM hallucinates caffeine gel, validator rejects it and
    // falls back safely to caffeine-free isotonic/drink-mix without touching the public guest cache!
    const sensitivePlan = await resolveWorkoutFuelingPlan({
      workout: thresholdWorkout,
      ftp: 225,
      weightKg: 65,
      pantryItems: [],
      locale: 'zh',
      coachBrain: cafSensitiveBrain,
      nutritionGoal: 'fat_loss',
      llmCaller: async () => ({
        text: JSON.stringify({
          packItems: [
            { name: '咖啡因能量胶', kind: 'caffeine_gel', count: 1 },
            { name: '等渗能量胶', kind: 'isotonic_gel', count: 2 },
          ],
          bottles: 1.5,
          timeline: [
            { minuteLabel: "开骑前 10'", phaseAnchor: '开骑前预充', itemText: '咖啡因能量胶 ×1', carbG: 25, isCaffeine: true },
            { minuteLabel: "25'", phaseAnchor: '第1组后 Z1 恢复谷', itemText: '等渗能量胶 ×1', carbG: 25 },
            { minuteLabel: '全程', phaseAnchor: '每 15 分钟小口补水', itemText: '1.5 壶水 / 电解质', carbG: 0 },
          ],
          rationale: '错误输出了咖啡因胶。',
        }),
        model: 'step-5',
        live: true,
      }),
    });
    assert.equal(sensitivePlan.caffeineMg, 0, 'Caffeine-sensitive rider MUST receive 0mg caffeine');
    assert.ok(!sensitivePlan.packItems.some((i) => i.kind === 'caffeine_gel'));
    assert.ok(sensitivePlan.rationale.includes('咖啡因敏感'), `Rationale must explain caffeine avoidance, got: ${sensitivePlan.rationale}`);
    assert.ok(sensitivePlan.appliedConstraints?.includes('无咖啡因'));
    assert.equal(sensitivePlan.cacheKey, cafSensitiveKey);

    // Verify public guest cache remains untouched and still serves caffeine gel!
    const guestAgain = await resolveWorkoutFuelingPlan({
      workout: thresholdWorkout,
      ftp: 225,
      weightKg: 65,
      pantryItems: [],
      locale: 'zh',
      llmCaller: async () => {
        throw new Error('Should hit public cache!');
      },
    });
    assert.equal(guestAgain.cached, true);
    assert.ok(guestAgain.caffeineMg > 0, 'Public guest cache must remain unpolluted by personal CoachBrain constraints');

    // (c) GI-sensitive + fructose-sensitive rider tilts toward liquid drink mix & isotonic gel
    const giBrain = createEmptyCoachBrain();
    giBrain.facts['diet.gut_fueling'] = {
      key: 'diet.gut_fueling',
      category: 'diet_micronutrient',
      summaryZh: '吃浓胶易胃胀，果糖不耐受',
      summaryEn: 'Gets bloated from thick gels; fructose intolerant',
      confidence: 'confirmed',
      sourcePlugin: 'plugin:nutrition',
      updatedAt: '2026-12-31T00:00:00Z',
    };
    const giPlan = buildLocalWorkoutFuelingPlan({
      workout: thresholdWorkout,
      ftp: 225,
      weightKg: 65,
      pantry: [
        { id: 'u_hc', name: '双源高碳胶', kind: 'high_carb_gel', carbG: 40, kcal: 160, sodiumMg: 50, caffeineMg: 0, inStock: true },
        { id: 'u_mix', name: '电解质碳水粉', kind: 'drink_mix', carbG: 40, kcal: 160, sodiumMg: 300, caffeineMg: 0, inStock: true },
        { id: 'u_iso', name: '等渗胶', kind: 'isotonic_gel', carbG: 25, kcal: 100, sodiumMg: 110, caffeineMg: 0, inStock: true },
      ],
      locale: 'zh',
      dietaryConstraints: extractFuelingDietaryConstraints({ coachBrain: giBrain }),
    });
    assert.ok(giPlan.packItems.some((i) => i.kind === 'drink_mix' || i.kind === 'isotonic_gel'));
    assert.ok(!giPlan.packItems.some((i) => i.kind === 'high_carb_gel'), 'GI/fructose-sensitive rider should avoid concentrated dual-source gels');
    assert.ok(giPlan.appliedConstraints?.includes('护胃低渗'));
    assert.ok(giPlan.appliedConstraints?.includes('控果糖'));

    // (d) AI Coach tool runtime parity: empty pantry auto-falls back to default multi-gel pool
    //     and respects CoachBrain caffeine sensitivity across ALL coach surfaces!
    const emptyGuestTool = createFuelPantryToolRuntime({
      pantry: [],
      ftp: 220,
      weightKg: 65,
      locale: 'zh',
      allowWrite: false,
    });
    const hardToolRes = emptyGuestTool.execute('plan_on_bike_fueling', {
      durationMin: 90,
      intensity: 'sweetspot_threshold',
    });
    assert.equal(hardToolRes.ok, true);
    assert.equal(hardToolRes.usingDefaultPantry, true);
    assert.ok(Number(hardToolRes.totalCarbG) > 0);
    assert.ok(Number(hardToolRes.totalCaffeineMg) > 0, 'Empty-pantry tool on hard session must include caffeine gel from default pool');

    const easyToolRes = emptyGuestTool.execute('plan_on_bike_fueling', {
      durationMin: 90,
      intensity: 'endurance',
    });
    assert.equal(easyToolRes.usingDefaultPantry, true);
    assert.equal(easyToolRes.totalCaffeineMg, 0, 'Pure Z1/Z2 endurance tool plan must skip caffeine');

    const cafSensitiveTool = createFuelPantryToolRuntime({
      pantry: [],
      ftp: 220,
      weightKg: 65,
      locale: 'zh',
      allowWrite: false,
      coachBrain: cafSensitiveBrain,
    });
    const sensHardToolRes = cafSensitiveTool.execute('plan_on_bike_fueling', {
      durationMin: 90,
      intensity: 'sweetspot_threshold',
    });
    assert.equal(sensHardToolRes.totalCaffeineMg, 0, 'Tool runtime must respect CoachBrain caffeine sensitivity even on hard sessions');
  } finally {
    resetFuelingPlanMemoryCache();
    resetMultiUserDbCache();
    if (prevDirBrainFuel === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDirBrainFuel;
  }
}

// 84. Calendar Delete + Intervals.icu Event Cleanup + 1-Click Undo Restoration (Scheduled & Applied Plan)
{
  const prevDirCalDel = process.env.DATA_DIR;
  const calDelDir = path.join(tmpDir, 'cal-delete-undo-84');
  process.env.DATA_DIR = calDelDir;
  resetMultiUserDbCache();
  try {
    const u = createUserAccount({
      account: 'cal-delete-undo@cycline.top',
      accountKind: 'email',
      nickname: 'CalUndoRider',
    });
    const sampleW = buildPureSteadyZ2Workout({
      durationMin: 75,
      customTitle: '稳态有氧耐力 75m',
    });
    const { item: created } = upsertScheduledWorkout(u.id, {
      date: '2027-01-06',
      source: 'icu_import',
      workoutId: sampleW.id,
      workout: sampleW,
      title: sampleW.name,
      notes: 'ICU 导入排课',
    });
    const synced = updateScheduledWorkout(u.id, created.id, {
      icuSyncedWorkoutId: 'icu_evt_8801',
      lastSyncedAt: '2027-01-01T08:00:00Z',
    });
    assert.equal(synced?.icuSyncedWorkoutId, 'icu_evt_8801');

    // Capture removedItem right before deleteScheduledWorkout (mirrors DELETE /api/calendar/items/:id)
    const stBeforeDel = getUserState(u.id);
    const removedItem = stBeforeDel.scheduledWorkouts.find((x) => x.id === created.id);
    assert.ok(removedItem);
    assert.equal(removedItem.icuSyncedWorkoutId, 'icu_evt_8801');
    assert.equal(deleteScheduledWorkout(u.id, created.id), true);
    assert.equal(getUserState(u.id).scheduledWorkouts.length, 0);

    // 1-Click Undo restores workout on original date & re-links new ICU event ID
    const { item: restored } = upsertScheduledWorkout(u.id, {
      date: removedItem.date,
      source: removedItem.source,
      workoutId: removedItem.workoutId,
      workout: removedItem.workout,
      title: removedItem.title,
      notes: removedItem.notes,
    });
    const relinked = updateScheduledWorkout(u.id, restored.id, {
      icuSyncedWorkoutId: 'icu_evt_8802',
      lastSyncedAt: '2027-01-01T08:01:00Z',
    });
    assert.equal(getUserState(u.id).scheduledWorkouts.length, 1);
    assert.equal(relinked?.date, '2027-01-06');
    assert.equal(relinked?.title, '稳态有氧耐力 75m');
    assert.equal(relinked?.icuSyncedWorkoutId, 'icu_evt_8802');

    // Applied 4-week plan day removal -> snapshot capture -> clean Undo restoration without polluting dynamic replacement banner
    const plan84 = generateRacePlan({
      input: {
        goalMode: 'improvement',
        raceName: '4 周阈值提瓦',
        raceDate: '2027-01-29',
        startDate: '2027-01-01',
        raceType: 'climb',
        distanceKm: 80,
        elevationM: 1200,
        weeklyHours: 8,
        availableDays: [2, 4, 6, 7],
        strengthDays: [],
        weekendHardRide: false,
        weightKg: 54,
        ftp: 210,
      },
      catalog: [sampleW],
      recentActivities: [],
      gender: 'F',
    });
    plan84.appliedToCalendar = true;
    const rideDay = plan84.days.find((d) => d.dayType !== 'rest' && Boolean(d.workout))!;
    assert.ok(rideDay, 'Generated plan must contain at least one workout day');
    rideDay.icuSyncedWorkoutId = 'icu_plan_evt_991';
    const origTitle = rideDay.title;
    const origDayType = rideDay.dayType;
    const savedSnap = snapshotPlanDay(rideDay);

    const afterRest = applySingleDayQuickAction({
      plan: plan84,
      date: rideDay.date,
      action: 'set_rest',
      catalog: [sampleW],
      gender: 'F',
    }).plan;
    const restTarget = afterRest.days.find((d) => d.date === rideDay.date)!;
    restTarget.icuSyncedWorkoutId = undefined;
    assert.equal(restTarget.dayType, 'rest');
    assert.equal(restTarget.workout, undefined);
    assert.equal(
      findUndoableReplacementTarget(afterRest),
      null,
      'set_rest must NOT trigger the adaptive fatigue replacement banner'
    );

    // Restore from snapshot (mirrors POST /api/plan/restore-day)
    restTarget.preReplacementSnapshot = savedSnap;
    assert.equal(restorePlanDayFromSnapshot(restTarget), true);
    assert.equal(restTarget.dayType, origDayType);
    assert.equal(restTarget.title, origTitle);
    assert.ok(restTarget.workout);
    assert.equal(restTarget.preReplacementSnapshot, undefined);
  } finally {
    resetMultiUserDbCache();
    if (prevDirCalDel === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDirCalDel;
  }
}

// 85. Per-100g Chinese Meal Parser, SQLite/LRU Meal Parse Cache & Legacy 220/28/10 Auto-Heal
{
  const broccoli = fallbackParseChineseMeal('西蓝花50g');
  assert.equal(broccoli.length, 1);
  assert.equal(broccoli[0].portion, '50g');
  assert.ok(broccoli[0].kcal < 30 && broccoli[0].kcal >= 10, `西蓝花50g expected ~17 kcal, got ${broccoli[0].kcal}`);

  const spinach = fallbackParseChineseMeal('菠菜200g');
  assert.equal(spinach.length, 1);
  assert.equal(spinach[0].portion, '200g');
  assert.ok(spinach[0].kcal < 65 && spinach[0].kcal >= 35, `菠菜200g expected ~48 kcal, got ${spinach[0].kcal}`);

  const pork = fallbackParseChineseMeal('猪肉200g');
  assert.equal(pork.length, 1);
  assert.equal(pork[0].portion, '200g');
  assert.ok(pork[0].kcal >= 440 && pork[0].kcal <= 520, `猪肉200g expected ~480 kcal, got ${pork[0].kcal}`);

  const leanPork = fallbackParseChineseMeal('猪里脊200g');
  assert.equal(leanPork.length, 1);
  assert.ok(leanPork[0].kcal >= 260 && leanPork[0].kcal <= 310, `猪里脊200g expected ~286 kcal, got ${leanPork[0].kcal}`);

  const friedRice = fallbackParseChineseMeal('蛋炒饭 206g');
  assert.equal(friedRice.length, 1);
  assert.equal(friedRice[0].name, '蛋炒饭');
  assert.equal(friedRice[0].portion, '206g');
  assert.ok(friedRice[0].kcal >= 320 && friedRice[0].kcal <= 390, `蛋炒饭 206g expected ~361 kcal, got ${friedRice[0].kcal}`);

  const milk = fallbackParseChineseMeal('纯牛奶250ml');
  assert.equal(milk.length, 1);
  assert.equal(milk[0].portion, '250ml');
  assert.ok(milk[0].kcal >= 150 && milk[0].kcal <= 175, `纯牛奶250ml expected ~163 kcal, got ${milk[0].kcal}`);

  const rice170 = fallbackParseChineseMeal('米饭170g');
  assert.equal(rice170.length, 1);
  assert.equal(rice170[0].portion, '170g');
  assert.ok(rice170[0].kcal >= 185 && rice170[0].kcal <= 210, `米饭170g expected ~197 kcal, got ${rice170[0].kcal}`);

  const bread100 = fallbackParseChineseMeal('全麦面包100g');
  assert.equal(bread100.length, 1);
  assert.equal(bread100[0].portion, '100g');
  assert.ok(bread100[0].kcal >= 230 && bread100[0].kcal <= 265, `全麦面包100g expected ~245 kcal, got ${bread100[0].kcal}`);

  const oatsDry = fallbackParseChineseMeal('燕麦200g');
  assert.equal(oatsDry[0].portion, '200g');
  assert.ok(oatsDry[0].kcal >= 700 && oatsDry[0].kcal <= 790, `燕麦200g dry expected ~750 kcal, got ${oatsDry[0].kcal}`);
  const oatsCooked = fallbackParseChineseMeal('熟燕麦粥200g');
  assert.ok(oatsCooked[0].kcal >= 130 && oatsCooked[0].kcal <= 170, `熟燕麦粥200g expected ~150 kcal, got ${oatsCooked[0].kcal}`);

  const greens5 = fallbackParseChineseMeal('5根青菜');
  assert.equal(greens5[0].portion, '5根');
  assert.ok(greens5[0].kcal < 60, `5根青菜 expected ~28 kcal, got ${greens5[0].kcal}`);

  const halfJinBeef = fallbackParseChineseMeal('半斤瘦牛肉');
  assert.equal(halfJinBeef[0].portion, '250g');
  assert.ok(halfJinBeef[0].kcal >= 330 && halfJinBeef[0].kcal <= 390, `半斤瘦牛肉 expected ~363 kcal, got ${halfJinBeef[0].kcal}`);

  const bunsAndSoy = fallbackParseChineseMeal('两个菜包、500ml豆浆');
  assert.equal(bunsAndSoy.length, 2);
  assert.equal(bunsAndSoy[0].name, '菜包/素包');
  assert.equal(bunsAndSoy[0].portion, '2个');
  assert.equal(bunsAndSoy[1].name, '豆浆');
  assert.equal(bunsAndSoy[1].portion, '500ml');

  const unknown50g = fallbackParseChineseMeal('某种罕见野菜50g');
  assert.equal(unknown50g[0].portion, '50g');
  assert.ok(unknown50g[0].kcal < 120, `Unknown 50g food must scale by weight, got ${unknown50g[0].kcal}`);

  // Cache normalization parity
  assert.equal(normalizeMealCacheText('西蓝花 50 克'), normalizeMealCacheText('西蓝花50g'));
  assert.equal(
    computeMealParseCacheKey('西蓝花 50 克', 'zh'),
    computeMealParseCacheKey('西蓝花50g', 'zh')
  );
  assert.notEqual(
    computeMealParseCacheKey('西蓝花50g', 'zh'),
    computeMealParseCacheKey('西蓝花50g', 'en')
  );

  // SQLite boot auto-heal & idempotency + double-layer LRU/SQLite meal_parse_cache
  const prevDirMeal85 = process.env.DATA_DIR;
  const meal85Dir = path.join(tmpDir, 'meal-heal-cache-85');
  process.env.DATA_DIR = meal85Dir;
  resetMultiUserDbCache();
  resetMealParseMemoryCache();
  try {
    const u85 = createUserAccount({
      account: 'meal-heal-85@cycline.top',
      accountKind: 'email',
      nickname: '巡山测试员',
    });
    const st85 = getUserState(u85.id);
    st85.nutritionLogs = {
      '2026-12-30': [
        {
          id: 'm_broc',
          date: '2026-12-30',
          slot: 'lunch',
          rawText: '西蓝花50g',
          items: [{ name: '西蓝花50g', portion: '1份（估算）', kcal: 220, carbG: 28, proteinG: 10, fatG: 7, source: 'builtin' }],
          totalKcal: 220,
          carbG: 28,
          proteinG: 10,
          fatG: 7,
          createdAt: '2026-12-30T06:00:00Z',
        },
        {
          id: 'm_milk',
          date: '2026-12-30',
          slot: 'breakfast',
          rawText: '纯牛奶250ml',
          items: [{ name: '拿铁/牛奶', portion: '1.7杯', kcal: 255, carbG: 20, proteinG: 14, fatG: 14, source: 'builtin' }],
          totalKcal: 255,
          carbG: 20,
          proteinG: 14,
          fatG: 14,
          createdAt: '2026-12-30T00:38:54Z',
        },
        {
          id: 'm_rice_170',
          date: '2026-12-30',
          slot: 'lunch',
          rawText: '米饭170g',
          items: [{ name: '米饭', portion: '1.1碗', kcal: 253, carbG: 55, proteinG: 5, fatG: 1, source: 'builtin' }],
          totalKcal: 253,
          carbG: 55,
          proteinG: 5,
          fatG: 1,
          createdAt: '2026-12-30T06:00:04Z',
        },
        {
          id: 'm_ai_keep',
          date: '2026-12-30',
          slot: 'snack',
          rawText: '特调蛋白饮',
          items: [{ name: '特调蛋白饮', portion: '1杯', kcal: 220, carbG: 28, proteinG: 10, fatG: 7, source: 'ai' }],
          totalKcal: 220,
          carbG: 28,
          proteinG: 10,
          fatG: 7,
          createdAt: '2026-12-30T09:00:00Z',
        },
      ],
      '2026-12-31': [
        {
          id: 'm_fried_rice',
          date: '2026-12-31',
          slot: 'breakfast',
          rawText: '蛋炒饭 206g',
          items: [{ name: '蛋炒饭 206g', portion: '1份（估算）', kcal: 220, carbG: 28, proteinG: 10, fatG: 7, source: 'fallback' as any }],
          totalKcal: 220,
          carbG: 28,
          proteinG: 10,
          fatG: 7,
          createdAt: '2026-12-31T01:07:25Z',
        },
      ],
    };
    saveUserState(u85.id, st85);

    // Reload from SQLite -> triggers healLoadedMultiUserDb
    resetMultiUserDbCache();
    const afterHeal = getUserState(u85.id);
    const hBroc = afterHeal.nutritionLogs['2026-12-30'].find((m) => m.id === 'm_broc')!;
    const hMilk = afterHeal.nutritionLogs['2026-12-30'].find((m) => m.id === 'm_milk')!;
    const hRice = afterHeal.nutritionLogs['2026-12-30'].find((m) => m.id === 'm_rice_170')!;
    const hAi = afterHeal.nutritionLogs['2026-12-30'].find((m) => m.id === 'm_ai_keep')!;
    const hFried = afterHeal.nutritionLogs['2026-12-31'].find((m) => m.id === 'm_fried_rice')!;
    assert.ok(hBroc.totalKcal < 30 && hBroc.createdAt === '2026-12-30T06:00:00Z');
    assert.ok(hMilk.totalKcal >= 150 && hMilk.totalKcal <= 175 && hMilk.items[0].portion === '250ml');
    assert.ok(hRice.totalKcal >= 185 && hRice.totalKcal <= 210 && hRice.items[0].portion === '170g');
    assert.equal(hAi.totalKcal, 220, 'AI-parsed meal MUST NOT be overwritten by legacy fallback healer');
    assert.ok(hFried.totalKcal >= 320 && hFried.totalKcal <= 390 && hFried.items[0].portion === '206g');

    // Second pass must be strictly idempotent (0 healed)
    assert.equal(healLegacyFallbackNutritionLogs(afterHeal.nutritionLogs, afterHeal.customFoods), 0);

    // Double-layer cache verification
    let llmCalls = 0;
    const mockLlm = async () => {
      llmCalls++;
      return {
        live: true,
        model: 'step-mock',
        text: JSON.stringify({
          items: [{ name: '西兰花', portion: '50g', kcal: 17, carbG: 2, proteinG: 2, fatG: 0 }],
          micronutrients: [],
          saveCustomFood: null,
          note: '清爽低卡高纤维',
        }),
      };
    };

    const p1 = await parseMealWithAi('西蓝花50g', 'lunch', 'zh', [], { llmCaller: mockLlm });
    assert.equal(p1.live, true);
    assert.equal(p1.cached, false);
    assert.equal(p1.items[0].kcal, 17);
    assert.equal(llmCalls, 1);

    // Normalized equivalent hits memory LRU without calling LLM
    const p2 = await parseMealWithAi('西蓝花 50 克', 'dinner', 'zh', [], { llmCaller: mockLlm });
    assert.equal(p2.cached, true);
    assert.equal(p2.items[0].kcal, 17);
    assert.equal(llmCalls, 1);

    // Clearing memory LRU still hits persistent SQLite meal_parse_cache
    resetMealParseMemoryCache();
    const p3 = await parseMealWithAi('西蓝花50g', 'lunch', 'zh', [], { llmCaller: mockLlm });
    assert.equal(p3.cached, true);
    assert.equal(p3.items[0].kcal, 17);
    assert.equal(llmCalls, 1);

    // Even when allowLiveLlm=false (Free user past daily cap), cache hit still works!
    const p4 = await parseMealWithAi('西蓝花50g', 'lunch', 'zh', [], { allowLiveLlm: false, llmCaller: mockLlm });
    assert.equal(p4.live, true);
    assert.equal(p4.cached, true);
    assert.equal(llmCalls, 1);

    // Cache miss with allowLiveLlm=false degrades cleanly to per-100g fallback (0 LLM calls)
    const p5 = await parseMealWithAi('菠菜200g', 'lunch', 'zh', [], { allowLiveLlm: false, llmCaller: mockLlm });
    assert.equal(p5.live, false);
    assert.equal(p5.cached, false);
    assert.ok(p5.items[0].kcal < 65);
    assert.equal(llmCalls, 1);

    // Save-as-combo request bypasses cache
    await parseMealWithAi('西蓝花50g，保存为晚间蔬菜套餐', 'dinner', 'zh', [], { llmCaller: mockLlm });
    assert.equal(llmCalls, 2);
  } finally {
    resetMealParseMemoryCache();
    resetMultiUserDbCache();
    if (prevDirMeal85 === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDirMeal85;
  }
}

// ── 86. Cross-Source Activity Dedup (stravaActivityId, UTC epoch, Dual-Record, SQLite Orphan Cleanup & 365d Window) ──
{
  const icuEpoch = parseIcuStartEpochSec({
    start_date: '2026-12-30T00:30:00Z',
    start_date_local: '2026-12-30T08:30:00',
  });
  const stravaEpoch = parseStravaStartEpochSec({
    start_date: '2026-12-30T00:30:00Z',
    start_date_local: '2026-12-30T08:30:00Z', // fake Z local time must NEVER be parsed!
  });
  assert.equal(icuEpoch, stravaEpoch, 'ICU and Strava startEpochSec must align on identical true UTC epoch');
  assert.equal(
    parseStravaStartEpochSec({ start_date_local: '2026-12-30T08:30:00Z' }),
    undefined,
    'Strava parser must never fall back to fake-Z start_date_local'
  );

  // Test 86b: SQLite orphan deletion when strava_* is replaced by icu_* (same row count 1 -> 1!)
  const prevDir86 = process.env.DATA_DIR;
  const dedupDir86 = path.join(tmpDir, 'dedup-sqlite-86');
  process.env.DATA_DIR = dedupDir86;
  resetMultiUserDbCache();
  try {
    const u = createUserAccount({ account: 'dualbind86@example.com', accountKind: 'email', nickname: 'Dual86' });
    // Legacy Strava ride with 12.4% shorter movingSec & user check-in + AI review
    const stravaDup: ActivityRecord = {
      ...sampleActivity,
      id: 'strava_16900852679',
      name: '元旦拉练',
      date: '2026-01-01',
      originProvider: 'strava',
      isStravaDerived: true,
      stravaActivityId: '16900852679',
      movingSec: 21343,
      distanceKm: 117.8,
      avgWatts: 87,
      subjectiveFeel: 'heavy',
      rpe: 8,
      checkinAt: '2026-01-01T10:00:00Z',
      aiReview: {
        summary: '保留此复盘',
        keyFindings: [],
        actionableTip: '注意恢复',
        source: 'ai',
      },
      cpWindows: sampleActivity.cpWindows,
    };
    // Auto-paused >72% diff on same stravaActivityId (mirrors 20415172964)
    const stravaHugeDrift: ActivityRecord = {
      ...sampleActivity,
      id: 'strava_20415172964',
      name: '休闲骑',
      date: '2026-10-02',
      originProvider: 'strava',
      isStravaDerived: true,
      stravaActivityId: '20415172964',
      movingSec: 7348,
      distanceKm: 11.4,
      avgWatts: 0,
      avgHr: null,
      cpWindows: {},
      workBlocks: [],
    };
    upsertRealActivities(u.id, [stravaDup]);

    // Incoming ICU ride shares stravaActivityId='16900852679' -> replaces strava_16900852679 (row count stays 1!)
    const icuPrimary: ActivityRecord = {
      ...sampleActivity,
      id: 'icu_i115004557',
      name: '元旦拉练',
      date: '2026-01-01',
      originProvider: 'icu_wahoo',
      isStravaDerived: false,
      stravaActivityId: '16900852679',
      movingSec: 23981,
      distanceKm: 141.6,
      avgWatts: 83,
      cpWindows: {},
      workBlocks: [],
      subjectiveFeel: undefined,
      rpe: undefined,
      aiReview: undefined,
    };
    const rMerge = upsertRealActivities(u.id, [icuPrimary]);
    assert.equal(rMerge.totalReal, 1, 'Same stravaActivityId must merge into 1 record despite 12.4% movingSec drift');
    const mergedOne = getUserState(u.id).activities[0];
    assert.equal(mergedOne.id, 'icu_i115004557', 'Must retain non-Strava ICU record as primary');
    assert.equal(mergedOne.isStravaDerived, false);
    assert.equal(mergedOne.stravaActivityId, '16900852679');
    assert.equal(mergedOne.subjectiveFeel, 'heavy', 'Must preserve check-in subjectiveFeel');
    assert.equal(mergedOne.rpe, 8, 'Must preserve check-in rpe');
    assert.equal(mergedOne.aiReview?.summary, '保留此复盘', 'Must preserve aiReview');
    assert.ok(Object.keys(mergedOne.cpWindows).length >= 5, 'Must preserve richer cpWindows');

    // Force full SQLite reload -> old strava_16900852679 MUST NOT resurrect!
    resetMultiUserDbCache();
    const afterReload = getUserState(u.id).activities;
    assert.equal(afterReload.length, 1, 'Orphan strava_16900852679 must be deleted from SQLite user_activities table');
    assert.equal(afterReload[0].id, 'icu_i115004557');

    // Huge movingSec drift (72.7%) with exact stravaActivityId still merges
    const icuHugeDrift: ActivityRecord = {
      ...stravaHugeDrift,
      id: 'icu_i192477130',
      originProvider: 'icu_wahoo',
      isStravaDerived: false,
      movingSec: 4254,
      avgWatts: 35,
    };
    const resHuge = dedupeRealActivitiesList([stravaHugeDrift, icuHugeDrift]);
    assert.equal(resHuge.removedCount, 1);
    assert.equal(resHuge.items[0].id, 'icu_i192477130');

    // Dual-headunit same-day merge (Garmin + Wahoo: 48.0km vs 48.0km, 23.4% movingSec diff <= 28%)
    const wahooRec: ActivityRecord = {
      ...sampleActivity,
      id: 'icu_i193243845',
      date: '2026-10-04',
      originProvider: 'icu_wahoo',
      isStravaDerived: false,
      stravaActivityId: '20441840767',
      movingSec: 8990,
      distanceKm: 48.0,
      avgWatts: 75,
      avgHr: null,
    };
    const garminStravaRec: ActivityRecord = {
      ...sampleActivity,
      id: 'strava_20441840768',
      date: '2026-10-04',
      originProvider: 'strava',
      isStravaDerived: true,
      stravaActivityId: '20441840768',
      movingSec: 11733,
      distanceKm: 48.0,
      avgWatts: 0,
      avgHr: null,
    };
    const resDual = dedupeRealActivitiesList([wahooRec, garminStravaRec]);
    assert.equal(resDual.removedCount, 1, 'Garmin+Wahoo dual recording (same dist, <=28% dur diff) must merge');
    assert.equal(resDual.items[0].id, 'icu_i193243845');

    // Guard: two distinct same-origin Zwift rides with distinct stravaActivityIds must NOT collapse
    const zwift1: ActivityRecord = {
      ...sampleActivity,
      id: 'icu_zw1',
      date: '2026-12-25',
      originProvider: 'icu_zwift',
      isStravaDerived: false,
      stravaActivityId: '21463589485',
      movingSec: 1202,
      distanceKm: 12.9,
      avgWatts: 149,
      avgHr: 133,
    };
    const zwift2: ActivityRecord = {
      ...zwift1,
      id: 'icu_zw2',
      stravaActivityId: '21463394207',
      movingSec: 1559,
      distanceKm: 13.2,
      avgWatts: 154,
      avgHr: 135,
    };
    assert.equal(dedupeRealActivitiesList([zwift1, zwift2]).items.length, 2);

    // Guard: conflicting avgWatts (52W vs 167W) must NOT merge
    const rideLow: ActivityRecord = { ...wahooRec, id: 'icu_a', distanceKm: 28.7, movingSec: 3878, avgWatts: 52, originProvider: 'icu_wahoo' };
    const rideHigh: ActivityRecord = { ...garminStravaRec, id: 'strava_b', distanceKm: 29.6, movingSec: 5118, avgWatts: 167, originProvider: 'strava' };
    assert.equal(dedupeRealActivitiesList([rideLow, rideHigh]).items.length, 2);

    // Strict 365-day annualVolume boundary: exclude 365d-ago ride, include 364d-ago ride
    const todayCnMs = Date.now() + 8 * 3600_000;
    const d364 = new Date(todayCnMs - 364 * 86_400_000).toISOString().slice(0, 10);
    const d365 = new Date(todayCnMs - 365 * 86_400_000).toISOString().slice(0, 10);
    upsertRealActivities(u.id, [
      { ...sampleActivity, id: 'icu_d364', date: d364, distanceKm: 100, movingSec: 10800, stravaActivityId: undefined },
      { ...sampleActivity, id: 'icu_d365', date: d365, distanceKm: 200, movingSec: 21600, stravaActivityId: undefined },
    ]);
    const pubState = getSafeClientState(u.id);
    assert.ok(pubState.annualVolume, 'annualVolume should exist');
    const expectedAnnualIds = getUserState(u.id).activities.filter((a) => a.date >= d364);
    assert.equal(pubState.annualVolume!.count, expectedAnnualIds.length, '365-day-old ride must be excluded from 365d annualVolume');
    assert.equal(
      pubState.annualVolume!.distKm,
      Math.round(expectedAnnualIds.reduce((s, a) => s + (a.distanceKm || 0), 0)),
      '365d annualVolume distKm must match rides strictly within 0..364 days ago'
    );
  } finally {
    resetMultiUserDbCache();
    if (prevDir86 === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDir86;
  }
}

// ── 87. Four-Dimension Periodic Review (Yearly + Editorial Meta + Dual-Source Reconciliation) ──
{
  const yProfile: AthleteProfile = {
    id: 'u_yearly_87',
    nickname: '实心兜兜',
    gender: 'F',
    ageGroup: '25-29',
    weightKg: 50,
    province: '云南',
    ftp: 210,
    membership: 'pro',
    proExpiresAt: '2027-12-31',
  };
  const yActs: ActivityRecord[] = [
    // 2025 full multi-season baseline (12 rides across 6 months Jan–Jun -> valid YoY)
    ...Array.from({ length: 12 }, (_, i) => ({
      ...sampleActivity,
      id: `icu_2025_${i}`,
      name: `2025 Ride ${i}`,
      date: `2025-0${(i % 6) + 1}-${String(10 + i).padStart(2, '0')}`,
      distanceKm: 100,
      movingSec: 12600,
      elevationM: 600,
      tss: 90,
      workKj: 1400,
      stravaActivityId: undefined,
    })),
    // 2026 mixed Strava-linked + ICU-only rides
    {
      ...sampleActivity,
      id: 'icu_2026_jan',
      name: '杨武镇-元江-墨江',
      date: '2026-02-17',
      distanceKm: 131.7,
      movingSec: 18000,
      elevationM: 2554,
      tss: 240,
      workKj: 2600,
      stravaActivityId: '9990001',
    },
    {
      ...sampleActivity,
      id: 'icu_2026_dec_long',
      name: '超长耐力骑行',
      date: '2026-12-05',
      distanceKm: 208.0,
      movingSec: 26400,
      elevationM: 1400,
      tss: 344,
      workKj: 3800,
      stravaActivityId: undefined,
    },
    {
      ...sampleActivity,
      id: 'icu_2026_dec_th',
      name: '持续阈值 3x15m',
      date: '2026-12-30',
      distanceKm: 62.5,
      movingSec: 7200,
      elevationM: 420,
      npWatts: 182,
      avgWatts: 169,
      intensityFactor: 0.87,
      tss: 148,
      workKj: 1216,
      countsAsQuality: true,
      stravaActivityId: '9990002',
    },
  ];
  const yr = buildYearlyReviewPayload({
    nowMs: Date.parse('2026-12-31T08:00:00Z'),
    year: 2026,
    profile: yProfile,
    activities: yActs,
  });
  assert.equal(yr.year, 2026);
  assert.equal(yr.ridesCount, 3);
  assert.equal(yr.distanceKm, 402);
  assert.equal(yr.elevationM, 4374);
  assert.equal(yr.everests, 0.5);
  assert.equal(yr.totalKj, 7616);
  assert.equal(yr.fatEquivKg, 1.0);
  assert.equal(yr.prevYearDistanceKm, 1200);
  assert.equal(yr.yoyDistDeltaKm, -798);
  assert.equal(yr.yoyDistDeltaPct, -66);
  assert.equal(yr.monthlySeries.length, 12);
  assert.equal(yr.stravaLinkedCount, 2);
  assert.equal(yr.icuOnlyCount, 1);
  assert.equal(yr.icuOnlyDistKm, 208);
  assert.ok(yr.editorial.sourceNoteZh?.includes('仅 ICU 未关联 Strava'), 'Must surface dual-source reconciliation note');
  assert.ok(yr.editorial.bars.some((b) => b.label === '12月' && b.peak === true), 'Peak month 12月 must be highlighted');
  assert.equal(yr.editorial.records[0].activityId, 'icu_2026_dec_long', 'Signature record must link real activityId');
  assert.equal(yr.editorial.radarDimensions.length, 6, 'Editorial radar must carry 6 dimensions');

  // Guard: partial late-December 2025 trailing rides (from a 365d sync window) MUST NOT trigger bogus YoY (+3713%)
  const trailingOnly2025 = [
    ...Array.from({ length: 7 }, (_, i) => ({
      ...sampleActivity,
      id: `icu_2025_dec_${i}`,
      name: `Dec 2025 Ride ${i}`,
      date: `2025-12-${String(24 + i).padStart(2, '0')}`,
      distanceKm: 85,
      movingSec: 9000,
      tss: 110,
      workKj: 1200,
    })),
    ...yActs.filter((a) => a.date.startsWith('2026-')),
  ];
  const yrNoYoy = buildYearlyReviewPayload({
    nowMs: Date.parse('2026-12-31T08:00:00Z'),
    year: 2026,
    profile: yProfile,
    activities: trailingOnly2025,
  });
  // New Year's Day (January) default year & month rollover guard:
  // On 2027-01-01 (and throughout Jan even after a Jan 2027 ride), default yearly report must open 2026 (with canGoNext=true).
  assert.equal(
    resolveDefaultAnnualReviewYear({
      todayYmd: '2027-01-01',
      activities: yActs,
    }),
    2026
  );
  assert.equal(
    resolveDefaultAnnualReviewYear({
      todayYmd: '2027-01-18',
      activities: [...yActs, { ...sampleActivity, id: 'jan27_1', date: '2027-01-03' }],
    }),
    2026,
    'Throughout January, athletes with prior-year history must still default to 2026 Annual Review'
  );
  assert.equal(
    resolveDefaultAnnualReviewYear({
      todayYmd: '2027-01-05',
      activities: [{ ...sampleActivity, id: 'only_2027', date: '2027-01-02' }],
    }),
    2027,
    'Brand-new 2027-only rider with zero 2026 rides defaults to 2027'
  );
  const nyDefaultYearly = buildYearlyReviewPayload({
    nowMs: Date.parse('2027-01-01T00:30:00Z'), // 2027-01-01 08:30 CST
    profile: yProfile,
    activities: yActs,
  });
  assert.equal(nyDefaultYearly.year, 2026, 'Omitting year on New Year Day must return 2026 report');
  assert.equal(nyDefaultYearly.canGoNext, true, 'User can still step forward to 2027');

  assert.equal(
    resolveDefaultMonthlyReviewKey({
      todayYmd: '2027-01-01',
      activities: yActs,
    }),
    '2026-12',
    'On 1st of month before any new-month ride, Monthly Review defaults to completed prior month'
  );
  const nyDefaultMonthly = buildMonthlyReviewPayload({
    nowMs: Date.parse('2027-01-01T00:30:00Z'),
    profile: yProfile,
    activities: yActs,
  });
  assert.equal(nyDefaultMonthly.monthKey, '2026-12');
  assert.equal(nyDefaultMonthly.canGoNext, true);
}

// ── 88. Strava API Agreement (2024–2026) AI/LLM Hard Isolation Compliance Test ──
{
  const secretStravaName = 'SECRET_STRAVA_ONLY_RIDE_XYZ_991';
  const icuRideName = 'ICU_NATIVE_TEMPO_RIDE_OK_101';
  const dualBoundName = 'DUAL_BOUND_MERGED_ICU_STRAVA_202';

  const stravaOnlyRide: ActivityRecord = {
    ...sampleActivity,
    id: 'strava_only_comp_1',
    name: secretStravaName,
    date: '2026-12-30',
    originProvider: 'strava',
    isStravaDerived: true,
    stravaActivityId: '7770001',
    movingSec: 5400,
    distanceKm: 48.2,
    elevationM: 520,
    avgWatts: 205,
    npWatts: 228,
    intensityFactor: 0.91,
    tss: 124,
    workKj: 1107,
    avgHr: 158,
    decouplingPct: 3.4,
    countsAsQuality: true,
    cpWindows: {
      '300': { watts: 285, startSec: 1200, endSec: 1500 },
      '1200': { watts: 252, startSec: 1800, endSec: 3000 },
    },
    zoneSeconds: { Z1: 600, Z2: 1800, Z3: 900, Z4: 1800, Z5: 300, Z6: 0, Z7: 0 },
    workBlocks: [
      {
        startSec: 1200,
        endSec: 2100,
        durationSec: 900,
        avgWatts: 245,
        pctFtp: 98,
        avgHr: 164,
        avgCadence: 90,
        kind: '阈值',
        score: 88,
        placement: 'mid',
      },
    ],
  };

  const icuRide: ActivityRecord = {
    ...sampleActivity,
    id: 'icu_native_comp_1',
    name: icuRideName,
    date: '2026-12-29',
    originProvider: 'icu',
    isStravaDerived: false,
    stravaActivityId: undefined,
    movingSec: 3600,
    distanceKm: 32,
    npWatts: 190,
    avgWatts: 180,
    intensityFactor: 0.76,
    tss: 58,
    workKj: 648,
    countsAsQuality: false,
  };

  const dualBoundMergedRide: ActivityRecord = {
    ...sampleActivity,
    id: 'icu_merged_comp_2',
    name: dualBoundName,
    date: '2026-12-28',
    originProvider: 'icu',
    isStravaDerived: false,
    stravaActivityId: '7770002',
    movingSec: 4200,
    distanceKm: 38,
    npWatts: 205,
    avgWatts: 195,
    intensityFactor: 0.82,
    tss: 78,
    workKj: 819,
    countsAsQuality: true,
  };

  // (a) Pure filter helpers keep ICU + dual-bound merged (isStravaDerived === false), drop Strava-only
  const mixed = [stravaOnlyRide, icuRide, dualBoundMergedRide];
  const eligible = filterLlmEligibleActivities(mixed);
  assert.deepEqual(
    eligible.map((a) => a.id),
    ['icu_native_comp_1', 'icu_merged_comp_2'],
    'filterLlmEligibleActivities must strip pure Strava rides and preserve ICU & dual-bound merged rides'
  );
  assert.equal(hasOnlyStravaActivities([stravaOnlyRide]), true);
  assert.equal(hasOnlyStravaActivities(mixed), false);
  assert.equal(hasOnlyStravaActivities([]), false);

  const sanitizedDash = sanitizeDashboardForLlm({
    date: '2026-12-30',
    dayActivities: [stravaOnlyRide, icuRide],
    budget: {
      date: '2026-12-30',
      goal: 'maintenance',
      goalLabel: '维持',
      deltaKcal: 0,
      bmrKcal: 1500,
      baseNonRideKcal: 1900,
      trainingKj: 1755,
      trainingKcal: 1755,
      targetKcal: 3655,
      carbTargetG: 400,
      carbGPerKg: 6.2,
      proteinTargetG: 120,
      fatTargetG: 80,
      workSource: 'test',
    },
    meals: [],
    consumed: { kcal: 0, carbG: 0, proteinG: 0, fatG: 0 },
    remaining: { kcal: 3655, carbG: 400, proteinG: 120, fatG: 80 },
    customFoods: [],
  } as any);
  assert.equal(sanitizedDash.dayActivities.length, 1);
  assert.equal(sanitizedDash.dayActivities[0].id, icuRide.id);
  assert.equal(sanitizedDash.budget.trainingKj, icuRide.workKj);

  // (b) Even with a live API key set, pure Strava flows MUST make ZERO outbound fetch calls!
  const prevFetch = globalThis.fetch;
  const prevKey = process.env.STEPFUN_API_KEY;
  process.env.STEPFUN_API_KEY = 'sk-compliance-test-must-not-be-called';
  let fetchCalls = 0;
  const capturedBodies: string[] = [];

  try {
    globalThis.fetch = (async (_url: any, init?: any) => {
      fetchCalls += 1;
      capturedBodies.push(String(init?.body || ''));
      throw new Error('COMPLIANCE_VIOLATION: external fetch called for Strava-derived data');
    }) as typeof fetch;

    // 1. Strava writeback 1-liner (zh & en) — 0 external calls for BOTH Strava and non-Strava
    const oneLinerEn = await generateRiduckOneLiner(
      {
        name: stravaOnlyRide.name,
        avgWatts: stravaOnlyRide.avgWatts,
        npWatts: stravaOnlyRide.npWatts,
        intensityFactor: stravaOnlyRide.intensityFactor,
        tss: stravaOnlyRide.tss,
        workKj: stravaOnlyRide.workKj,
        movingSec: stravaOnlyRide.movingSec,
        elevationM: stravaOnlyRide.elevationM,
        decouplingPct: stravaOnlyRide.decouplingPct,
        weightKg: 65,
        ftp: 250,
        stimulusClass: stravaOnlyRide.stimulusClass,
        countsAsQuality: stravaOnlyRide.countsAsQuality,
        workBlocks: stravaOnlyRide.workBlocks,
        isStravaDerived: true,
      },
      'en'
    );
    const oneLinerZh = await generateRiduckOneLiner(
      {
        name: icuRide.name,
        npWatts: icuRide.npWatts,
        intensityFactor: icuRide.intensityFactor,
        tss: icuRide.tss,
        workKj: icuRide.workKj,
        movingSec: icuRide.movingSec,
        weightKg: 65,
        stimulusClass: icuRide.stimulusClass,
        isStravaDerived: false,
      },
      'zh'
    );
    assert.equal(oneLinerEn.live, false);
    assert.equal(oneLinerEn.deterministicOnly, true);
    assert.ok(oneLinerEn.text.includes('NP 228W') && oneLinerEn.text.includes('3.4%'));
    assert.equal(oneLinerZh.live, false);
    assert.equal(oneLinerZh.deterministicOnly, true);
    assert.ok(oneLinerZh.text.includes('NP 190W'));

    // 2. Single-ride review on pure Strava activity (en & zh)
    const revEn = await generateSingleRideAiReview({
      activity: stravaOnlyRide,
      ftp: 250,
      weightKg: 65,
      allActivities: [stravaOnlyRide],
      todayYmd: '2026-12-30',
      locale: 'en',
    });
    const revZh = await generateSingleRideAiReview({
      activity: stravaOnlyRide,
      ftp: 250,
      weightKg: 65,
      allActivities: [stravaOnlyRide],
      todayYmd: '2026-12-30',
      locale: 'zh',
    });
    assert.equal(revEn.live, false);
    assert.equal(revEn.deterministicOnly, true);
    assert.equal(revEn.model, DETERMINISTIC_POWER_MODEL);
    assert.ok(revEn.text.includes('Verdict:') && revEn.text.includes('Zones & peaks:') && revEn.text.includes('285W'));
    assert.ok(revZh.text.includes('定调：') && revZh.text.includes('分布与峰值：') && revZh.text.includes('252W'));

    const complianceCatalog: Workout[] = [
      {
        id: 'comp_z2_60',
        name: 'Steady Z2 60m',
        description: 'Aerobic base spin',
        category: 'endurance',
        source: 'library',
        sportType: 'Ride',
        tags: ['endurance'],
        author: 'CyclingHub',
        duration_seconds: 3600,
        normalized_power_pct: 0.68,
        blocks: [{ type: 'SteadyState', duration: 3600, power: 0.68 }],
        raw_zwo_file: '',
      },
      {
        id: 'comp_ss_60',
        name: 'Sweet Spot 3x12m',
        description: 'Sustained sweet spot',
        category: 'sweetspot',
        source: 'library',
        sportType: 'Ride',
        tags: ['sweetspot'],
        author: 'CyclingHub',
        duration_seconds: 3600,
        normalized_power_pct: 0.85,
        blocks: [{ type: 'SteadyState', duration: 3600, power: 0.85 }],
        raw_zwo_file: '',
      },
    ];

    // 3. Today Coach decision for pure Strava user -> 0 fetch calls + structured workouts returned
    const todayRec = await generateTodayCoachDecision({
      ftp: 250,
      weightKg: 65,
      recentActivities: [stravaOnlyRide],
      quickTags: [],
      userNote: '',
      candidates: complianceCatalog,
      todayYmd: '2026-12-30',
      locale: 'en',
    });
    assert.ok(todayRec.recommendedWorkouts.length > 0);
    assert.ok(todayRec.verdictTitle.length > 5);

    // 4. Hexagon Advice, Race Plan Brief, Custom Plan Composer, Nutrition Advice (pure Strava) -> 0 fetch calls
    const hexReport = buildHexagonReport({
      profile: { ...profile, ftp: 250, weightKg: 65 },
      activities: [stravaOnlyRide],
      cohort: { gender: 'ALL', weightBand: 'ALL', ageGroup: 'ALL', province: '全国' },
      empiricalPool: [],
      isPro: true,
    });
    const hexAdvice = await generateHexagonCoachAdvice(hexReport, 'en', { deterministicOnly: true });
    assert.equal(hexAdvice.live, false);
    assert.equal(hexAdvice.model, DETERMINISTIC_POWER_MODEL);

    const dummyPlan = generateRacePlan({
      input: {
        goalMode: 'improvement',
        raceName: 'Threshold Build',
        raceType: 'climb',
        raceDate: '2027-01-28',
        durationWeeks: 4,
        distanceKm: 60,
        elevationM: 1200,
        weeklyHours: 6,
        availableDays: [2, 4, 6],
        strengthDays: [],
        weekendHardRide: false,
        ftp: 250,
        weightKg: 65,
      },
      catalog: complianceCatalog,
      recentActivities: [stravaOnlyRide],
    });
    const briefOut = await generateRaceCoachBrief(dummyPlan, undefined, 'en', null, { deterministicOnly: true });
    assert.equal(briefOut.live, false);
    const customOps = await composeCustomWorkoutsForPlan(dummyPlan, undefined, 'en', { deterministicOnly: true });
    assert.equal(customOps.length, 0);

    const nutrOut = await generateNutritionAiAdvice({
      dashboard: sanitizedDash.dayActivities.length
        ? { ...sanitizedDash, dayActivities: [stravaOnlyRide] }
        : sanitizedDash,
      weightKg: 65,
      ftp: 250,
      activities: [stravaOnlyRide],
      locale: 'en',
    });
    assert.equal(nutrOut.live, false);

    assert.equal(fetchCalls, 0, `Expected 0 external LLM calls for pure Strava ride-analysis flows, got ${fetchCalls}`);

    // (b2) Pure-Strava user conversational Daily Coach Chat (e.g. asking about their own typed schedule/FTP):
    // MUST still answer live (`live: true`) while leaking ZERO bytes of Strava API activity data or ride-derived brain entries!
    const stravaPollutedBrain = {
      version: 1 as const,
      updatedAt: '2026-12-30T08:00:00Z',
      facts: {
        'pref.outdoor_feel': {
          key: 'pref.outdoor_feel',
          category: 'preference' as const,
          summaryZh: '户外按体感骑',
          summaryEn: 'Ride outdoors by feel',
          confidence: 'confirmed' as const,
          sourcePlugin: 'legacy:coachMemory',
          updatedAt: '2026-12-30T08:00:00Z',
        },
        'ride.strava_secret': {
          key: 'ride.strava_secret',
          category: 'physiology' as const,
          summaryZh: `包含 ${secretStravaName} 228W`,
          summaryEn: `Contains ${secretStravaName} 228W`,
          confidence: 'inferred' as const,
          sourcePlugin: 'plugin:ride-review',
          updatedAt: '2026-12-30T08:00:00Z',
        },
      },
      correctionLedger: [],
      episodicTimeline: [
        {
          date: '2026-12-30',
          tag: 'ride' as const,
          summary: `[feel] ${secretStravaName} 228W`,
          sourcePlugin: 'plugin:subjective-feel',
        },
      ],
      activeStates: {},
    };
    const pureStravaChatBodies: string[] = [];
    globalThis.fetch = (async (_url: any, init?: any) => {
      pureStravaChatBodies.push(String(init?.body || ''));
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  intent: 'workout_recommend',
                  reply: 'With 4h at 0.67 tomorrow and 2.5h at 0.60 the day after, Monday is a great slot for 3x12m Threshold at 315W.',
                  userReaction: '🤝',
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;
    const pureStravaChat = await generateDailyCoachChatReply({
      message: '明天4小时0.67，后天2.5小时0.6，大后天休息，下周一安排什么强度课？',
      todayYmd: '2026-12-30',
      localHour: 20,
      ftp: 332,
      weightKg: 68,
      isPro: true,
      recentActivities: [stravaOnlyRide],
      coachBrain: stravaPollutedBrain,
      dashboard: { ...sanitizedDash, dayActivities: [stravaOnlyRide] },
      history: [],
      candidateWorkouts: complianceCatalog,
      locale: 'zh',
    });
    assert.equal(pureStravaChat.live, true, 'Pure Strava user asking own typed schedule question must get live coach chat');
    assert.ok(pureStravaChatBodies.length >= 1, 'Expected live LLM request for user-authored chat');
    const joinedPureStravaBody = pureStravaChatBodies.join('\n');
    assert.ok(!joinedPureStravaBody.includes(secretStravaName), 'Pure Strava ride name MUST NEVER leak into Daily Coach Chat LLM body');
    assert.ok(!joinedPureStravaBody.includes('7770001'), 'Pure Strava activity ID MUST NEVER leak into Daily Coach Chat LLM body');
    assert.ok(!joinedPureStravaBody.includes('228W'), 'Pure Strava NP MUST NEVER leak into Daily Coach Chat LLM body');
    assert.ok(joinedPureStravaBody.includes('332W'), 'User own CyclingHub profile FTP should remain available');

    // (c) Mixed user (ICU + Strava): outbound LLM payload MUST contain ICU ride and ZERO Strava bytes!
    globalThis.fetch = (async (_url: any, init?: any) => {
      fetchCalls += 1;
      capturedBodies.push(String(init?.body || ''));
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: 'Verdict: Clean ride.\nKey read: Steady.\nNext: Easy tomorrow.' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const mixedRev = await generateSingleRideAiReview({
      activity: icuRide,
      ftp: 250,
      weightKg: 65,
      allActivities: mixed,
      todayYmd: '2026-12-30',
      locale: 'en',
    });
    assert.equal(mixedRev.live, true);
    assert.equal(fetchCalls, 1);
    assert.ok(capturedBodies[0].includes(icuRideName), 'Non-Strava ICU ride should remain eligible for LLM review');
    assert.ok(!capturedBodies[0].includes(secretStravaName), 'Pure Strava ride name MUST NEVER appear in LLM request body');
    assert.ok(!capturedBodies[0].includes('7770001'), 'Pure Strava activity ID MUST NEVER appear in LLM request body');

    // Also test mixed user in Daily Coach Chat
    capturedBodies.length = 0;
    await generateDailyCoachChatReply({
      message: 'How was my latest ride?',
      todayYmd: '2026-12-30',
      localHour: 19,
      ftp: 250,
      weightKg: 65,
      isPro: true,
      recentActivities: mixed,
      dashboard: { ...sanitizedDash, dayActivities: [stravaOnlyRide, icuRide] },
      history: [],
      candidateWorkouts: complianceCatalog,
      locale: 'en',
    });
    assert.ok(capturedBodies.length >= 1);
    assert.ok(capturedBodies[0].includes(icuRideName), 'Mixed chat prompt must include ICU ride');
    assert.ok(!capturedBodies[0].includes(secretStravaName), 'Mixed chat prompt MUST exclude pure Strava ride');
  } finally {
    globalThis.fetch = prevFetch;
    if (prevKey === undefined) delete process.env.STEPFUN_API_KEY;
    else process.env.STEPFUN_API_KEY = prevKey;
  }

  // (d) Public /api/health payload omits all internal LLM vendor/model fields
  const healthPayload = buildPublicHealthPayload({
    cfg: {
      deployRegion: 'domestic',
      stepfunApiKey: 'sk-secret',
      stepfunModel: 'step-5-pro',
      stepfunSource: 'env',
      stepfunBaseUrl: 'https://api.stepfun.com/v1',
      icuClientId: 'icu_id',
      icuClientSecret: 'icu_secret',
      stravaClientId: 'strava_id',
      stravaClientSecret: 'strava_secret',
      stravaAthleteLimit: 1000,
      overseasRelayUrl: '',
      localDevIcuApiKey: '',
      localDevStravaRefreshToken: '',
      localDevStravaAccessToken: '',
      realDomesticPayConfigured: false,
      mbd: { storeUrl: '', urls: {} },
    } as any,
    stravaAtCapacity: false,
    clientCountry: 'US',
    mockPayEnabled: false,
    uptimeSec: 123,
  });
  const healthJson = JSON.stringify(healthPayload);
  assert.equal(healthPayload.ok, true);
  assert.equal(healthPayload.status, 'healthy');
  assert.equal(healthPayload.region, 'domestic');
  assert.equal(healthPayload.uptimeSec, 123);
  assert.ok(!/stepfun|step-5|阶跃|"llm"/i.test(healthJson), `Public /api/health leaked LLM metadata: ${healthJson}`);
}

// ── 89. Regression Guards: Decoupled Feel/RPE + Idempotent [feel] Timeline + SQLite Memory Heal + Rest-Period Anti-Stack Scheduling ──
{
  const restRide: ActivityRecord = {
    ...sampleActivity,
    id: 'icu_i230337340',
    date: '2026-12-31',
    name: '室内骑行',
    movingSec: 3230,
    npWatts: 138,
    intensityFactor: 0.43,
    countsAsQuality: false,
    stimulusClass: 'recovery',
  };

  // (a) Feel `heavy` + manual `rpe: 3` stay completely decoupled and never overwrite each other
  const heavyRpe3 = buildSubjectiveFeelPluginMemoryOps({
    activity: restRide,
    subjectiveFeel: 'heavy',
    rpe: 3,
    todayYmd: '2026-12-31',
  });
  assert.equal(heavyRpe3.feelNum, 5);
  assert.equal(heavyRpe3.rpeNum, 3, 'Manual RPE 3 must NOT be overwritten when feel is heavy');

  // Switching feel to fresh while existingRpe=3 MUST preserve rpe=3 (not reset to 4)
  const freshKeepRpe3 = buildSubjectiveFeelPluginMemoryOps({
    activity: restRide,
    subjectiveFeel: 'fresh',
    existingRpe: 3,
    todayYmd: '2026-12-31',
  });
  assert.equal(freshKeepRpe3.feelNum, 1);
  assert.equal(freshKeepRpe3.rpeNum, 3, 'Switching feel MUST preserve existing RPE');

  // Logging RPE-only when feel is null MUST NOT invent subjectiveFeel
  const rpeOnly = buildSubjectiveFeelPluginMemoryOps({
    activity: restRide,
    subjectiveFeel: null,
    rpe: 3,
    todayYmd: '2026-12-31',
  });
  assert.equal(rpeOnly.feelNum, null, 'Setting RPE without feel must keep feel null');
  assert.equal(rpeOnly.rpeNum, 3);

  // (b) Submitting 5 sequential feel/RPE updates for the SAME ride keeps strictly 1 [feel] episode in episodicTimeline
  let seqBrain = ensureCoachBrain(null, null, '2026-12-31');
  const seqSteps: Array<{ feel: 'fresh' | 'normal' | 'heavy'; rpe: number }> = [
    { feel: 'heavy', rpe: 8 },
    { feel: 'normal', rpe: 6 },
    { feel: 'normal', rpe: 3 },
    { feel: 'fresh', rpe: 4 },
    { feel: 'heavy', rpe: 3 },
  ];
  for (const step of seqSteps) {
    const plug = buildSubjectiveFeelPluginMemoryOps({
      activity: restRide,
      subjectiveFeel: step.feel,
      rpe: step.rpe,
      todayYmd: '2026-12-31',
    });
    seqBrain = commitGlobalMemoryOps({
      brain: seqBrain,
      ops: plug.ops,
      todayYmd: '2026-12-31',
    }).brain;
  }
  const feelEntriesAfterSeq = seqBrain.episodicTimeline.filter(
    (e) => e.sourcePlugin === 'plugin:subjective-feel' || e.summary.startsWith('[feel]')
  );
  assert.equal(feelEntriesAfterSeq.length, 1, 'Same ride updated 5 times must produce exactly 1 [feel] entry');
  assert.ok(
    feelEntriesAfterSeq[0].summary.includes('骑后体感偏累') && feelEntriesAfterSeq[0].summary.includes('RPE 3'),
    `Latest [feel] entry mismatch: ${feelEntriesAfterSeq[0].summary}`
  );
  assert.equal(feelEntriesAfterSeq[0].episodeKey, 'feel:icu_i230337340');
  assert.equal(feelEntriesAfterSeq[0].activityId, 'icu_i230337340');

  // (c) Boot/migration healer collapses 17 legacy duplicate [feel] rows into 1 newest entry & dedupes near-duplicate customNotes
  const dirtyTimeline = [
    {
      date: '2026-12-31',
      tag: 'ride' as const,
      summary: '[feel] 「室内骑行」骑后体感偏累（RPE 3 · NP 138W · IF 0.43）',
      sourcePlugin: 'plugin:subjective-feel',
    },
    ...Array.from({ length: 16 }, (_, idx) => ({
      date: '2026-12-31',
      tag: 'ride' as const,
      summary: `[feel] 「室内骑行」骑后体感刚好（RPE ${(idx % 6) + 4} · NP 138W · IF 0.43）`,
      sourcePlugin: 'plugin:subjective-feel',
    })),
    {
      date: '2026-12-30',
      tag: 'ride' as const,
      summary: '[feel] 「室内骑行」骑后体感轻松（RPE 6 · NP 207W · IF 0.63）',
      sourcePlugin: 'plugin:subjective-feel',
    },
    {
      date: '2026-12-30',
      tag: 'ride' as const,
      summary: '[feel] 「室内骑行」骑后体感轻松（RPE 4 · NP 206W · IF 0.63）',
      sourcePlugin: 'plugin:subjective-feel',
    },
  ];
  const dirtyBrain = {
    ...ensureCoachBrain(null, null, '2026-12-31'),
    episodicTimeline: dirtyTimeline,
    facts: {
      'user.custom_notes': {
        key: 'user.custom_notes',
        category: 'preference' as const,
        summaryZh: '休息期希望减少骑行总量，保留短强度',
        summaryEn: '休息期希望减少骑行总量，保留短强度',
        confidence: 'confirmed' as const,
        sourcePlugin: 'legacy:coachMemory',
        updatedAt: '2026-12-31T01:09:05.254Z',
      },
    },
  };
  const dirtyMemory = {
    strengthDays: [],
    cycleSensitive: false,
    outdoorStyle: 'feel_outdoor_structured_indoor' as const,
    customNotes: '休息期希望减少骑行总量，保留短强度；休息期偏好降低骑行时长和频次，保留短强度',
    updatedAt: '2026-12-31T01:10:04.672Z',
  };
  const healedRes = healCoachBrainAndMemory(dirtyBrain, dirtyMemory, '2026-12-31');
  assert.equal(healedRes.changed, true);
  assert.equal(healedRes.removedEpisodes, 17, '17 dupes (16 on 12-31 + 1 on 12-30) should be removed');
  assert.equal(healedRes.brain?.episodicTimeline.length, 2, 'Should retain exactly 1 [feel] entry per ride date');
  assert.ok(healedRes.brain?.episodicTimeline[0].summary.includes('RPE 3'));
  assert.equal(
    healedRes.legacyMemory?.customNotes,
    '休息期偏好降低骑行时长和频次，保留短强度',
    'Near-duplicate rest-period clauses should merge cleanly keeping the more specific newer clause'
  );
  // Distinct clauses (e.g. weekdays / food dislikes) must NEVER be collapsed
  const distinctDedup = dedupeCustomNoteClauses('周一固定休息；周五固定休息；不吃香菜；不吃牛奶');
  assert.equal(distinctDedup.removedCount, 0);

  // (d) Rest-period / deload scheduling enforces <= 3 days/wk, <= 45 min/session, anti-stacking replacement & full Undo
  const restMode1 = detectRestPeriodMode({
    userMessage: '最近在休息期 请帮我安排休息期课表',
    coachMemory: dirtyMemory,
  });
  assert.equal(restMode1.isRestPeriod, true);
  assert.equal(restMode1.keepShortIntensity, true);

  const restModeMore = detectRestPeriodMode({
    userMessage: '时长和频次都降低',
    recentUserMessages: ['最近在休息期 请帮我安排休息期课表', '需要从今天开始安排', '我在休息期我不想骑太多'],
    coachMemory: dirtyMemory,
  });
  assert.equal(restModeMore.isRestPeriod, true);
  assert.equal(restModeMore.wantsExtraShortAndFewer, true);

  // Build 6 existing stale planned workouts inside [2026-12-31 .. 2027-01-05]
  const basePlannedWorkout = buildPureSteadyZ2Workout({ durationMin: 90, locale: 'zh' });
  const stalePlanned: ScheduledWorkoutItem[] = Array.from({ length: 6 }, (_, i) => ({
    id: `stale_plan_${i}`,
    date: `2027-01-0${i + 1}`,
    source: 'today_coach' as const,
    workoutId: basePlannedWorkout.id,
    workout: { ...basePlannedWorkout, id: `sw_${i}`, duration_seconds: 5400 },
    title: `旧课 ${i + 1}`,
    status: 'planned' as const,
    createdAt: '2026-12-31T01:04:00.000Z',
    updatedAt: '2026-12-31T01:04:00.000Z',
  }));
  const completedItem: ScheduledWorkoutItem = {
    id: 'completed_keep_me',
    date: '2026-12-31',
    source: 'library',
    workoutId: basePlannedWorkout.id,
    workout: basePlannedWorkout,
    title: '已完成历史课',
    status: 'completed',
    createdAt: '2026-12-30T01:00:00.000Z',
    updatedAt: '2026-12-31T01:00:00.000Z',
  };

  // Simulate LLM over-scheduling 5 long 75-90m workouts during rest period -> guardrail must clamp to <=3 days, <=45m
  const guardedOps = buildFallbackCalendarOpsIfNeeded({
    userMessage: '我在休息期我不想骑太多，从今天开始安排',
    recentUserMessages: ['最近在休息期 请帮我安排休息期课表'],
    existingOps: [
      { action: 'schedule', date: '2026-12-31', focus: 'threshold', durationMin: 90, title: '阈值 3×15分' },
      { action: 'schedule', date: '2027-01-01', focus: 'endurance', durationMin: 75 },
      { action: 'schedule', date: '2027-01-02', focus: 'sweetspot', durationMin: 80 },
      { action: 'schedule', date: '2027-01-03', focus: 'endurance', durationMin: 90 },
      { action: 'schedule', date: '2027-01-04', focus: 'vo2max', durationMin: 60 },
    ],
    todayYmd: '2026-12-31',
    activities: [restRide],
    scheduledWorkouts: stalePlanned,
    coachBrain: healedRes.brain,
    coachMemory: healedRes.legacyMemory,
    locale: 'zh',
  });
  const schedGuarded = guardedOps.filter((o) => o.action === 'schedule');
  assert.ok(schedGuarded.length <= 3 && schedGuarded.length >= 2, `Rest-period days must be <=3, got ${schedGuarded.length}`);
  assert.ok(
    schedGuarded.every((o) => (o.durationMin || 0) <= 45),
    `Every rest-period ride must be <=45m, got ${schedGuarded.map((o) => o.durationMin).join(',')}`
  );
  const hardCountGuarded = schedGuarded.filter(
    (o) => o.focus === 'tempo' || o.focus === 'threshold' || o.focus === 'sweetspot' || o.focus === 'vo2max'
  ).length;
  assert.ok(hardCountGuarded <= 1, `At most 1 short opener allowed in rest period, got ${hardCountGuarded}`);

  // Execute replacement -> must wipe old 6 planned workouts in window (never stack to 9!), keep completed items, & support full Undo
  const execRes = executeCoachCalendarOps({
    ops: guardedOps,
    todayYmd: '2026-12-31',
    scheduledWorkouts: [...stalePlanned, completedItem],
    recentActivities: [restRide],
    catalog: [basePlannedWorkout],
    hydrateWorkout: (w) => w,
  });
  assert.ok(execRes.receipt, 'Must return calendar receipt');
  const remainingPlanned = execRes.nextScheduledWorkouts.filter((x) => x.status === 'planned');
  assert.equal(
    remainingPlanned.length,
    schedGuarded.length,
    `Old 6 planned workouts must be replaced (not stacked): expected ${schedGuarded.length}, got ${remainingPlanned.length}`
  );
  assert.ok(
    remainingPlanned.every((x) => (x.workout.duration_seconds || 0) <= 45 * 60 + 60),
    'All scheduled rest-period workout durations must be <= 45m'
  );
  assert.ok(
    (execRes.receipt?.previousItems || []).length >= 6,
    'Undo snapshot must contain all replaced stale planned workouts'
  );
  // Simulate Undo
  const addedIds = new Set(execRes.receipt!.addedItems.map((x) => x.itemId));
  const restoredAfterUndo = [
    ...execRes.nextScheduledWorkouts.filter((x) => !addedIds.has(x.id)),
    ...(execRes.receipt!.previousItems || []),
  ];
  assert.equal(
    restoredAfterUndo.filter((x) => x.status === 'planned').length,
    6,
    'Undo must restore all 6 previous planned workouts intact'
  );

  // Follow-up "时长和频次都降低" must strictly shrink days and duration below the previous rest-period schedule
  const prevAvgMin = Math.round(
    remainingPlanned.reduce((s, x) => s + x.workout.duration_seconds / 60, 0) / remainingPlanned.length
  );
  const tighterOps = buildFallbackCalendarOpsIfNeeded({
    userMessage: '时长和频次都降低',
    recentUserMessages: ['最近在休息期 请帮我安排休息期课表', '需要从今天开始安排', '我在休息期我不想骑太多'],
    existingOps: [],
    todayYmd: '2026-12-31',
    activities: [restRide],
    scheduledWorkouts: remainingPlanned,
    coachBrain: healedRes.brain,
    coachMemory: healedRes.legacyMemory,
    locale: 'zh',
  });
  const tighterSched = tighterOps.filter((o) => o.action === 'schedule');
  assert.ok(
    tighterSched.length < remainingPlanned.length && tighterSched.length <= 2,
    `Follow-up reduction must cut days strictly (${tighterSched.length} vs ${remainingPlanned.length})`
  );
  const tighterAvgMin = Math.round(
    tighterSched.reduce((s, o) => s + (o.durationMin || 0), 0) / tighterSched.length
  );
  assert.ok(
    tighterAvgMin < prevAvgMin || tighterAvgMin <= 35,
    `Follow-up reduction must cut duration (${tighterAvgMin}m vs ${prevAvgMin}m)`
  );

  // Verify buildRestPeriodWeekScheduleOps directly without keepShortIntensity has ZERO hard sessions
  const pureRestOps = buildRestPeriodWeekScheduleOps({
    blueprint: buildPersonalWeekHabitBlueprint({ todayYmd: '2026-12-31', activities: [restRide] }),
    startDateYmd: '2026-12-31',
    keepShortIntensity: false,
  });
  assert.ok(pureRestOps.length <= 3 && pureRestOps.every((o) => o.focus === 'recovery' || o.focus === 'endurance'));
}

// ── 89. Daily Review Deep Integration, Multi-Ride, dailySig Push & Strava Lock ────────
{
  const todayYmd = '2026-12-31';
  const nowMs = Date.parse('2026-12-31T10:00:00Z'); // 18:00 CST
  const profile89: AthleteProfile = {
    id: 'u_daily_89',
    nickname: 'Alex',
    ftp: 250,
    weightKg: 65,
    gender: 'M',
    membership: 'pro',
    age: 30,
    province: '上海',
  };
  const makePrior = (id: string, date: string, w20m: number): ActivityRecord => ({
    id,
    name: `历史骑行 ${id}`,
    date,
    sportType: 'Ride',
    originProvider: 'icu_garmin',
    isStravaDerived: false,
    movingSec: 3600,
    distanceKm: 35,
    elevationM: 200,
    avgWatts: 190,
    npWatts: 205,
    intensityFactor: 0.82,
    tss: 67,
    workKj: 684,
    avgHr: 152,
    decouplingPct: 2.1,
    cpWindows: {
      '1200': {
        durationSec: 1200,
        watts: w20m,
        startSec: 600,
        endSec: 1800,
        activityId: id,
        activityName: `历史骑行 ${id}`,
        activityDate: date,
      },
    },
    workBlocks: [],
    stimulusClass: 'endurance',
    countsAsQuality: false,
  });

  const priorRides89 = [
    makePrior('p1', '2026-12-10', 228),
    makePrior('p2', '2026-12-15', 231),
    makePrior('p3', '2026-12-20', 234),
    makePrior('p4', '2026-12-25', 230),
  ];

  const ride1ReviewText =
    '定调：这场 20 分钟输出 246W 刷新近 90 天新高（+12W），配速和后程抗衰减都在线。\n观察：三组阈值块从 242W 稳步抬升到 250W，心率功率解耦仅 1.8%，有氧底盘稳固。\n衔接：48 小时内不再叠加 Z4/Z5，明天接轻松 Z2 有氧并补足碳水。';

  const ride1: ActivityRecord = {
    ...makePrior('r_main_1', todayYmd, 246),
    name: '傍晚阈值主课',
    movingSec: 4200,
    distanceKm: 42.5,
    elevationM: 320,
    avgWatts: 215,
    npWatts: 238,
    intensityFactor: 0.95,
    tss: 92,
    workKj: 903,
    decouplingPct: 1.8,
    countsAsQuality: true,
    stimulusClass: 'tempo_threshold',
    workBlocks: [
      { startSec: 600, endSec: 1080, durationSec: 480, avgWatts: 242, pctFtp: 97, kind: 'threshold', placement: 'fresh' },
      { startSec: 1500, endSec: 1980, durationSec: 480, avgWatts: 246, pctFtp: 98, kind: 'threshold', placement: 'mid' },
      { startSec: 2400, endSec: 2880, durationSec: 480, avgWatts: 250, pctFtp: 100, kind: 'threshold', placement: 'late' },
    ],
    aiReview: ride1ReviewText,
    aiReviewVersion: 3,
    aiReviewModel: 'stepfun-live',
  };

  // 89a. Single-ride daily review merges string aiReview sections + detectRideExecutionWins
  const parsedSec = parseRideReviewSections(ride1ReviewText);
  assert.equal(parsedSec?.verdict?.includes('246W'), true);
  assert.equal(parsedSec?.observation?.includes('1.8%'), true);
  assert.equal(parsedSec?.next?.includes('48 小时'), true);

  const singleDaily = buildDailyReviewPayload({
    nowMs,
    dateYmd: todayYmd,
    profile: profile89,
    activities: [ride1, ...priorRides89],
  });
  assert.equal(singleDaily.isMultiRide, false);
  assert.equal(singleDaily.rides.length, 1);
  assert.equal(singleDaily.rides[0].aiReviewText, ride1ReviewText);
  assert.ok(singleDaily.rides[0].aiReviewSummary?.includes('246W'), 'Must fix legacy aiReview?.summary bug');
  assert.ok((singleDaily.rides[0].wins || []).some((w) => w.id === 'pr_90d'), 'Must inject 90d PR win badge');
  assert.ok(singleDaily.editorial?.coachCopyZh.includes('定调：'), 'Single-ride coachCopy must directly reuse rich 3-part review');
  assert.ok(singleDaily.editorial?.posterHeadlineZh.includes('246W'), 'Poster headline must extract verdict punchline');

  // 89b. Multi-ride (2 rides on same day) generates all-day synthesis + per-ride deep reviews & wins
  const ride2ReviewText =
    '定调：轻松通勤排酸骑，心率压在有氧低区很克制。\n观察：全程解耦 1.2%，输出平稳。\n衔接：为傍晚主课留足糖原储备。';
  const ride2: ActivityRecord = {
    ...makePrior('r_commute_2', todayYmd, 165),
    name: '晨间轻松通勤',
    movingSec: 2700,
    distanceKm: 20.5,
    elevationM: 60,
    avgWatts: 150,
    npWatts: 158,
    intensityFactor: 0.63,
    tss: 30,
    workKj: 405,
    decouplingPct: 1.2,
    countsAsQuality: false,
    stimulusClass: 'recovery',
    aiReview: ride2ReviewText,
    aiReviewVersion: 3,
    aiReviewModel: 'stepfun-live',
  };
  const multiDaily = buildDailyReviewPayload({
    nowMs,
    dateYmd: todayYmd,
    profile: profile89,
    activities: [ride1, ride2, ...priorRides89],
  });
  assert.equal(multiDaily.isMultiRide, true);
  assert.equal(multiDaily.rides.length, 2);
  assert.equal(multiDaily.rides[0].id, 'r_main_1', 'Higher TSS key session must lead multi-ride list');
  assert.ok(multiDaily.dailySynthesisZh?.includes('主课 + 辅助'), 'Multi-ride synthesis must highlight split structure');
  assert.ok(multiDaily.rides[0].aiReviewSections?.verdict?.includes('246W'));
  assert.ok(multiDaily.rides[1].aiReviewSections?.verdict?.includes('通勤排酸'));
  assert.ok((multiDaily.rides[0].wins || []).length >= 1);

  // 89c. dailySig instant dismiss + 2nd-ride re-push lifecycle
  const sig1 = computeDailyReportSig(todayYmd, [ride1.id]);
  const b1Open = resolveDailyReportBanner({
    nowMs,
    profile: profile89,
    activities: [ride1, ...priorRides89],
    dismissedDailyReportSigs: [],
  });
  assert.ok(b1Open && b1Open.dailySig === sig1 && b1Open.shouldShow === true);

  const b1Dismissed = resolveDailyReportBanner({
    nowMs,
    profile: profile89,
    activities: [ride1, ...priorRides89],
    dismissedDailyReportSigs: [sig1],
  });
  assert.ok(b1Dismissed && b1Dismissed.shouldShow === false);

  // Add 2nd ride same day -> dailySig changes -> banner reappears!
  const sig12 = computeDailyReportSig(todayYmd, [ride1.id, ride2.id]);
  assert.notEqual(sig1, sig12);
  const b2RePushed = resolveDailyReportBanner({
    nowMs,
    profile: profile89,
    activities: [ride1, ride2, ...priorRides89],
    dismissedDailyReportSigs: [sig1],
  });
  assert.ok(b2RePushed && b2RePushed.dailySig === sig12 && b2RePushed.shouldShow === true && b2RePushed.ridesCount === 2);

  const b2Dismissed = resolveDailyReportBanner({
    nowMs,
    profile: profile89,
    activities: [ride1, ride2, ...priorRides89],
    dismissedDailyReportSigs: [sig1, sig12],
  });
  assert.ok(b2Dismissed && b2Dismissed.shouldShow === false);

  // 89d. Daily report email HTML template & unsubscribe scope=daily
  const dailyEmail = buildDailyReportEmailHtml({
    nickname: 'Alex',
    report: multiDaily,
    unsubscribeUrl: 'https://hub.cycline.top/api/reports/weekly/unsubscribe?uid=u_89&sig=abc&scope=daily',
  });
  assert.ok(dailyEmail.html.includes(`period=daily&amp;date=${todayYmd}`), 'Email CTA must link directly to daily review');
  assert.ok(dailyEmail.html.includes('scope=daily'), 'Email must use daily-scoped unsubscribe link');
  assert.ok(dailyEmail.html.includes('分场执行摘要'), 'Multi-ride email must include per-ride summary rows');

  // 89e. Historical backfill NEVER triggers daily report; pure Strava warmup does 0 LLM calls
  const prevDir89 = process.env.DATA_DIR;
  const daily89Dir = path.join(tmpDir, 'daily-89-store');
  fs.mkdirSync(daily89Dir, { recursive: true });
  process.env.DATA_DIR = daily89Dir;
  resetMultiUserDbCache();
  try {
  const uDaily = createUserAccount({
    account: 'daily_push_test@cycline.test',
    accountKind: 'email',
    email: 'daily_push_test@cycline.test',
    nickname: 'DailyTester',
  });
  const stDaily = getUserState(uDaily.id);
  assert.equal(isDailyEmailEnabled(stDaily), true);
  const prevEmpty = getTodayRideIdSet(stDaily.activities, todayYmd);
  // Insert ONLY a historical ride (< todayYmd)
  upsertRealActivities(uDaily.id, [
    { ...makePrior('hist_only_89', '2026-12-01', 210), movingSec: 3600 },
  ]);
  let emailCallCount = 0;
  const mockSend = async () => {
    emailCallCount++;
    return { provider: 'resend' as const };
  };
  const histRes = await processTodayNewRideSyncNow({
    userId: uDaily.id,
    prevTodayRideIds: prevEmpty,
    source: 'fit_upload',
    nowMs,
    ignoreEmailProviderCheck: true,
    sendEmailFn: mockSend,
  });
  assert.equal(histRes.triggered, false, 'Historical ride must never trigger today daily report');
  assert.equal(emailCallCount, 0);

  // Now insert a PURE Strava ride on todayYmd -> warms with DETERMINISTIC_POWER_MODEL (0 LLM calls) & sends email once
  const stravaToday: ActivityRecord = {
    ...makePrior('strava_today_89', todayYmd, 225),
    originProvider: 'strava',
    isStravaDerived: true,
    stravaActivityId: '99887766',
    movingSec: 3600,
    aiReview: undefined,
    aiReviewModel: undefined,
  };
  upsertRealActivities(uDaily.id, [stravaToday]);
  const todayRes = await processTodayNewRideSyncNow({
    userId: uDaily.id,
    prevTodayRideIds: prevEmpty,
    source: 'strava_webhook',
    nowMs,
    ignoreEmailProviderCheck: true,
    sendEmailFn: mockSend,
  });
  assert.equal(todayRes.triggered, true);
  assert.equal(todayRes.warmedCount, 1);
  assert.equal(todayRes.emailSent, true);
  assert.equal(emailCallCount, 1);
  const savedStravaAct = getUserState(uDaily.id).activities.find((a) => a.id === 'strava_today_89');
  assert.equal(
    savedStravaAct?.aiReviewModel,
    DETERMINISTIC_POWER_MODEL,
    'Strava ride warmup MUST stay 100% deterministic with zero external LLM calls'
  );
  assert.ok(typeof savedStravaAct?.aiReview === 'string' && savedStravaAct.aiReview.length > 20);

  // Duplicate call with same dailySig MUST NOT re-send email
  const dupEmailRes = await processTodayNewRideSyncNow({
    userId: uDaily.id,
    prevTodayRideIds: new Set(),
    source: 'auto_diff',
    nowMs,
    ignoreEmailProviderCheck: true,
    sendEmailFn: mockSend,
  });
  assert.equal(dupEmailRes.emailSent, false);
  assert.equal(dupEmailRes.skippedReason, 'already_sent_sig');
  assert.equal(emailCallCount, 1);

  // Force SQLite reload -> aiReviewModel & aiReview must persist in cold detail_json
  resetMultiUserDbCache();
  const reStrava = getUserState(uDaily.id).activities.find((a) => a.id === 'strava_today_89');
  assert.equal(reStrava?.aiReviewModel, DETERMINISTIC_POWER_MODEL);
  assert.equal(reStrava?.aiReview, savedStravaAct?.aiReview);
  } finally {
    resetMultiUserDbCache();
    if (prevDir89 === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDir89;
  }
}

// 90. Logged-Only Nutrition Weighting ("只取记了的，没记 ≠ 没吃") + Multi-Day Wellness Trajectory & HR Dropout Filter
{
  const today90 = '2026-12-25';
  const bigRideYesterday: ActivityRecord = {
    ...sampleActivity,
    id: 'icu_long_90',
    date: '2026-12-24',
    name: 'Zwift 4h 长距离有氧耐力',
    originProvider: 'icu_zwift',
    isStravaDerived: false,
    movingSec: 14400,
    avgWatts: 143,
    npWatts: 145,
    intensityFactor: 0.69,
    tss: 194,
    workKj: 2062,
    avgHr: 57, // Broken HR strap dropout (<75 bpm)
  };
  const z2Base1: ActivityRecord = {
    ...sampleActivity,
    id: 'icu_z2_b1',
    date: '2026-11-28',
    originProvider: 'icu_zwift',
    isStravaDerived: false,
    movingSec: 7200,
    avgWatts: 132,
    npWatts: 133,
    intensityFactor: 0.63,
    tss: 80,
    workKj: 950,
    avgHr: 125,
  };
  const z2Base2: ActivityRecord = { ...z2Base1, id: 'icu_z2_b2', date: '2026-12-03', avgHr: 124 };
  const z2Rec1: ActivityRecord = {
    ...z2Base1,
    id: 'icu_z2_r1',
    date: '2026-12-18',
    avgWatts: 148,
    npWatts: 149,
    avgHr: 130,
  };
  const wellness90 = [
    { date: '2026-12-20', hrv: 52, restingHr: 45, sleepHours: 8.1, ctl: 98, atl: 96 },
    { date: '2026-12-21', hrv: 51, restingHr: 44, sleepHours: 8.0, ctl: 98, atl: 95 },
    { date: '2026-12-22', hrv: 50, restingHr: 44, sleepHours: 8.2, ctl: 98, atl: 96 },
    { date: '2026-12-23', hrv: 49, restingHr: 45, sleepHours: 7.9, ctl: 99, atl: 101 },
    { date: '2026-12-24', hrv: 46, restingHr: 48, sleepHours: 7.7, ctl: 99, atl: 108 },
    { date: '2026-12-25', hrv: 43, restingHr: 50, sleepHours: 7.3, ctl: 99, atl: 114 },
  ];

  const dossier90 = buildAthleteDossier({
    activities: [bigRideYesterday, z2Rec1, z2Base2, z2Base1],
    wellnessRecent: wellness90,
    ftp: 210,
    weightKg: 50,
    todayYmd: today90,
  });
  assert.equal(dossier90.baselines.consecutiveRhrRiseDays, 3, '44 -> 45 -> 48 -> 50 must detect 3 consecutive days of RHR rise');
  assert.ok(dossier90.baselines.wellnessTrajectoryZh?.includes('44→45→48→50bpm'));
  assert.ok(dossier90.baselines.z2EfRecent && dossier90.baselines.z2EfBaseline);
  assert.ok(dossier90.baselines.z2EfRecent! > dossier90.baselines.z2EfBaseline!, '149W@130bpm EF (~1.15) > 133W@125bpm EF (~1.06)');

  // (a) ZERO meals logged today & yesterday after a 2062 kJ ride -> MUST NOT trigger false glycogen depletion!
  const emptyDashboard = {
    date: today90,
    budget: calculateGoalAwareDailyBudget({
      date: today90,
      weightKg: 50,
      gender: 'F',
      goal: 'maintain',
      dayActivities: [],
    }),
    meals: [],
    consumed: { kcal: 0, carbG: 0, proteinG: 0, fatG: 0 },
    remaining: { kcal: 2200, carbG: 260, proteinG: 85, fatG: 50 },
  };
  const unloggedSig = scanNutritionAndMicronutrientSignals({
    todayYmd: today90,
    weightKg: 50,
    gender: 'F',
    activities: [bigRideYesterday],
    nutritionLogs: {},
    todayDashboard: emptyDashboard,
    dossier: dossier90,
  });
  assert.equal(
    unloggedSig.glycogenDepletionLikely,
    false,
    'Unlogged meals (0 kcal / 0g carbs) must NEVER be misdiagnosed as carb starvation!'
  );
  assert.equal(unloggedSig.glycogenEvidenceZh, null);

  // (b) PARTIAL meal log (only 1 breakfast sweet potato logged so far) -> STILL must NOT trigger false full-day carb starvation!
  const partialBreakfast: import('../../../src/types.ts').MealLogEntry = {
    id: 'm_sweet_potato',
    date: today90,
    slot: 'breakfast',
    rawText: '早上吃了一个红薯',
    items: [{ name: '烤红薯', portion: '1个', kcal: 160, carbG: 36, proteinG: 2, fatG: 0.4, source: 'rule' }],
    totalKcal: 160,
    carbG: 36,
    proteinG: 2,
    fatG: 0.4,
    createdAt: `${today90}T08:00:00Z`,
  };
  const partialSig = scanNutritionAndMicronutrientSignals({
    todayYmd: today90,
    weightKg: 50,
    gender: 'F',
    activities: [bigRideYesterday],
    nutritionLogs: { [today90]: [partialBreakfast] },
    todayDashboard: {
      ...emptyDashboard,
      meals: [partialBreakfast],
      consumed: { kcal: 160, carbG: 36, proteinG: 2, fatG: 0.4 },
    },
    dossier: dossier90,
  });
  assert.equal(partialSig.todayIsFullDayLog, false);
  assert.equal(
    partialSig.glycogenDepletionLikely,
    false,
    '1 partial breakfast log must NOT trigger full-day glycogen depletion false alarm'
  );

  // (c) Dead-legs diagnosis for non-logging rider with consecutive RHR rise + HRV drop -> attributes to acute_load, NEVER "0g carbs"!
  const dlUnlogged = diagnoseDeadLegs({
    userMessage: '今天腿沉骑不动，感觉有点累',
    todayYmd: today90,
    activities: [bigRideYesterday],
    dossier: dossier90,
    nutrSignals: unloggedSig,
  });
  assert.equal(dlUnlogged.primaryCause, 'acute_load');
  assert.ok(dlUnlogged.verdictDirectiveZh?.includes('44→45→48→50bpm'));

  // (d) Confirmed multi-meal low-carb yesterday DOES trigger glycogenDepletionLikely
  const fullLowCarbYesterday: import('../../../src/types.ts').MealLogEntry[] = [
    { ...partialBreakfast, id: 'y1', date: '2026-12-24', slot: 'breakfast', totalKcal: 260, carbG: 25 },
    { ...partialBreakfast, id: 'y2', date: '2026-12-24', slot: 'lunch', totalKcal: 420, carbG: 35 },
    { ...partialBreakfast, id: 'y3', date: '2026-12-24', slot: 'dinner', totalKcal: 360, carbG: 20 },
  ];
  const confirmedLowCarbSig = scanNutritionAndMicronutrientSignals({
    todayYmd: today90,
    weightKg: 50,
    gender: 'F',
    activities: [bigRideYesterday],
    nutritionLogs: { '2026-12-24': fullLowCarbYesterday },
    todayDashboard: emptyDashboard,
    dossier: dossier90,
  });
  assert.equal(confirmedLowCarbSig.glycogenDepletionLikely, true);

  // (e) Broken HR strap dropout (57 bpm) flagged cleanly, and deterministic fallback hides "0 / 2200 kcal" when 0 meals logged
  const rideBreakdown57 = formatLatestRideDetailForPrompt(bigRideYesterday, 210, 'zh');
  assert.ok(rideBreakdown57.includes('心率传感器断连异常(57bpm'), `Expected sensor dropout notice, got: ${rideBreakdown57}`);
  assert.ok(!rideBreakdown57.includes('EF '), 'Broken 57bpm HR must NOT compute a bogus EF');

  const detReplyUnlogged = buildDeterministicCoachChatReply({
    message: '你好',
    ftp: 210,
    weightKg: 50,
    activities: [bigRideYesterday],
    dashboard: emptyDashboard,
    candidateWorkouts: [],
    todayYmd: today90,
    locale: 'zh',
  });
  assert.ok(!detReplyUnlogged.reply.includes('0 / '), `Unlogged day must not print 0 / target kcal: ${detReplyUnlogged.reply}`);
}

// 91. WeChat Pay APIv3 RSA-SHA256 Signing/Verification, AES-256-GCM Decrypt, Order Reuse & Idempotent Pro Auto-Activation
{
  // (a) Real RSA-2048 signing & webhook signature verification
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const reqBody = JSON.stringify({ out_trade_no: 'CHW20261231210000ABCD1234', amount: { total: 1990 } });
  const authHeader = buildWechatPayAuthorizationHeader({
    method: 'POST',
    canonicalUrl: '/v3/pay/transactions/native',
    body: reqBody,
    mchId: '1699999999',
    serialNo: 'ABCDEF1234567890',
    privateKeyPem: privateKey,
    timestamp: 1798722000,
    nonceStr: 'nonce1234567890',
  });
  assert.ok(authHeader.startsWith('WECHATPAY2-SHA256-RSA2048 '));
  const sigMatch = authHeader.match(/signature="([^"]+)"/);
  assert.ok(sigMatch && sigMatch[1].length > 32);
  const reqVerify = crypto.createVerify('RSA-SHA256');
  reqVerify.update(`POST\n/v3/pay/transactions/native\n1798722000\nnonce1234567890\n${reqBody}\n`, 'utf8');
  reqVerify.end();
  assert.equal(reqVerify.verify(publicKey, sigMatch[1], 'base64'), true);

  // Webhook signature check (valid, tampered body, replay expired)
  const webhookNowSec = 1798722500;
  const webhookBody = JSON.stringify({ event_type: 'TRANSACTION.SUCCESS', id: 'ev_wx_91' });
  const webhookNonce = 'wxnonce91';
  const webhookSigner = crypto.createSign('RSA-SHA256');
  webhookSigner.update(`${webhookNowSec}\n${webhookNonce}\n${webhookBody}\n`, 'utf8');
  webhookSigner.end();
  const webhookSig = webhookSigner.sign(privateKey, 'base64');

  assert.equal(
    verifyWechatPaySignature({
      timestamp: String(webhookNowSec),
      nonce: webhookNonce,
      body: webhookBody,
      signatureBase64: webhookSig,
      verifyKeyPem: publicKey,
      nowEpochSec: webhookNowSec + 10,
    }).ok,
    true
  );
  assert.equal(
    verifyWechatPaySignature({
      timestamp: String(webhookNowSec),
      nonce: webhookNonce,
      body: webhookBody + ' ',
      signatureBase64: webhookSig,
      verifyKeyPem: publicKey,
      nowEpochSec: webhookNowSec + 10,
    }).reason,
    'signature_mismatch'
  );
  assert.equal(
    verifyWechatPaySignature({
      timestamp: String(webhookNowSec - 600),
      nonce: webhookNonce,
      body: webhookBody,
      signatureBase64: webhookSig,
      verifyKeyPem: publicKey,
      nowEpochSec: webhookNowSec,
    }).reason,
    'timestamp_expired'
  );

  // (b) AES-256-GCM webhook resource decryption round-trip & tamper rejection
  const apiV3Key = '12345678901234567890123456789012';
  const gcmNonce = '123456789012';
  const aad = 'transaction';
  const txPayload = {
    out_trade_no: 'CHW20261231210000TEST0001',
    transaction_id: '42000024992026123100000001',
    trade_state: 'SUCCESS',
    amount: { total: 1990, payer_total: 1990, currency: 'CNY' },
  };
  const cipher = crypto.createCipheriv('aes-256-gcm', Buffer.from(apiV3Key, 'utf8'), Buffer.from(gcmNonce, 'utf8'));
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const enc = Buffer.concat([cipher.update(JSON.stringify(txPayload), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  const ciphertext = Buffer.concat([enc, tag]).toString('base64');

  const decrypted = decryptWechatPayResource<typeof txPayload>({
    ciphertext,
    nonce: gcmNonce,
    associatedData: aad,
    apiV3Key,
  });
  assert.equal(decrypted.out_trade_no, txPayload.out_trade_no);
  assert.equal(decrypted.amount.total, 1990);
  assert.throws(() =>
    decryptWechatPayResource({
      ciphertext,
      nonce: gcmNonce,
      associatedData: 'tampered',
      apiV3Key,
    })
  );

  // (c) Pricing, out_trade_no format, pending order reuse & idempotent Pro activation
  const monthStd = resolveWechatPaySkuAmount('pro_month', false);
  const monthPromo = resolveWechatPaySkuAmount('pro_month', true);
  assert.equal(monthStd.amountFen, 1990);
  assert.equal(monthPromo.amountFen, 1790);
  const tradeNo = generateWechatOutTradeNo(Date.parse('2026-12-31T13:00:00Z'));
  assert.ok(/^CHW[0-9A-F]{22}$/.test(tradeNo) && tradeNo.length <= 32);

  const prevDir91 = process.env.DATA_DIR;
  const dir91 = fs.mkdtempSync(path.join(os.tmpdir(), 'chub-wxpay-91-'));
  try {
    process.env.DATA_DIR = dir91;
    resetMultiUserDbCache();
    resetWechatOrdersStoreCache();
    const wxUser = createUserAccount({
      account: 'wxpay91@example.com',
      accountKind: 'email',
      nickname: 'WeChatPayRider',
    });
    assert.equal(getUserState(wxUser.id).profile.membership, 'free');

    const nowMs = Date.parse('2026-12-31T13:10:00Z');
    const pendingOrd = recordPendingWechatPayOrder({
      orderNo: tradeNo,
      userId: wxUser.id,
      sku: 'pro_month',
      label: monthStd.label,
      tier: 'pro',
      days: 30,
      amountFen: 1990,
      amountYuan: 19.9,
      codeUrl: 'weixin://wxpay/bizpayurl?pr=TESTQR91',
      status: 'pending',
      createdAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + 2 * 3600_000).toISOString(),
    });
    const reused = findReusablePendingWechatOrder({
      userId: wxUser.id,
      sku: 'pro_month',
      amountFen: 1990,
      nowMs: nowMs + 60_000,
    });
    assert.equal(reused?.orderNo, pendingOrd.orderNo);

    // Mismatched amount MUST be rejected and leave user on free tier
    const badAmt = fulfillWechatPayOrder({
      orderNo: tradeNo,
      transactionId: 'tx_bad_amt',
      paidFen: 1,
    });
    assert.equal(badAmt.ok, false);
    assert.equal(getUserState(wxUser.id).profile.membership, 'free');

    // Valid fulfillment grants 30 days Pro
    const firstFulfill = fulfillWechatPayOrder({
      orderNo: tradeNo,
      transactionId: 'tx_ok_91',
      paidFen: 1990,
      paidAtIso: new Date(nowMs + 90_000).toISOString(),
    });
    assert.equal(firstFulfill.ok, true);
    if (firstFulfill.ok) {
      assert.equal(firstFulfill.alreadyPaid, false);
      assert.equal(firstFulfill.profile.membership, 'pro');
      assert.ok(firstFulfill.profile.proExpiresAt);
    }
    const expAfterFirst = getUserState(wxUser.id).profile.proExpiresAt;

    // Duplicate webhook retry MUST be strictly idempotent (no double-granting 30 days)
    const dupFulfill = fulfillWechatPayOrder({
      orderNo: tradeNo,
      transactionId: 'tx_ok_91',
      paidFen: 1990,
    });
    assert.equal(dupFulfill.ok, true);
    if (dupFulfill.ok) {
      assert.equal(dupFulfill.alreadyPaid, true);
    }
    assert.equal(getUserState(wxUser.id).profile.proExpiresAt, expAfterFirst);
    assert.equal(getWechatPayOrder(tradeNo)?.status, 'paid');
  } finally {
    resetMultiUserDbCache();
    resetWechatOrdersStoreCache();
    fs.rmSync(dir91, { recursive: true, force: true });
    if (prevDir91 === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDir91;
  }
}

// 92. Periodic Review Qualified PR Gate & Weak-Power Suppression Regression Tests
{
  const prProfile: AthleteProfile = {
    id: 'u_pr_92',
    nickname: 'Danni',
    gender: 'F',
    ageGroup: '30-39',
    weightKg: 50,
    province: '上海',
    ftp: 210,
    membership: 'pro',
  };
  const makeCpMap = (id: string, date: string, name: string, vals: Record<string, number>) => {
    const out: Record<string, import('../../../src/types.ts').CpWindowResult | null> = {};
    for (const [k, w] of Object.entries(vals)) {
      const sec = Number(k);
      out[k] = { durationSec: sec, watts: w, wKg: w / 50, startSec: 0, endSec: sec, activityId: id, activityDate: date, activityName: name };
    }
    return out;
  };
  const mkRide = (id: string, date: string, name: string, cp: Record<string, number>, npWatts: number, tss: number, distKm: number, movingSec: number): ActivityRecord => ({
    ...sampleActivity,
    id,
    name,
    date,
    sportType: 'VirtualRide',
    distanceKm: distKm,
    movingSec,
    elevationM: 280,
    avgWatts: Math.round(npWatts * 0.96),
    npWatts,
    intensityFactor: Math.round((npWatts / 210) * 100) / 100,
    tss,
    workKj: Math.round(npWatts * 0.96 * movingSec / 1000),
    cpWindows: makeCpMap(id, date, name, cp),
    countsAsQuality: npWatts >= 185,
    stimulusClass: npWatts >= 185 ? 'tempo_threshold' : 'endurance',
  });

  // Historical baseline (>= 3 rides before 2026-W52 starting 2026-12-21): 5s 682W / 1m 374W / 5m 242.5W / 20m 220.5W
  const priorRides92: ActivityRecord[] = [
    mkRide('h1', '2026-08-10', '夏季爬坡测试', { '5': 682, '60': 374, '300': 242.5, '1200': 220.5 }, 206, 130, 82, 10800),
    mkRide('h2', '2026-10-15', '秋季间歇课', { '5': 610, '60': 340, '300': 230, '1200': 205 }, 192, 95, 55, 5400),
    mkRide('h3', '2026-11-20', '冬训阈值课', { '5': 580, '60': 330, '300': 228, '1200': 210 }, 195, 100, 60, 5700),
    mkRide('h4', '2026-12-10', '近期基础耐力', { '5': 520, '60': 310, '300': 225, '1200': 202 }, 182, 110, 72, 7200),
  ];

  // (a) 2026-W52 endurance/sweetspot high-volume week with mediocre peaks: 5s 271W / 1m 225W / 5m 212W / 20m 187W
  const w52EnduranceRides: ActivityRecord[] = [
    mkRide('w52_1', '2026-12-22', '室内耐力 149km', { '5': 271, '60': 225, '300': 212, '1200': 187 }, 155, 197, 149.3, 14400),
    mkRide('w52_2', '2026-12-24', '轻松恢复骑', { '5': 210, '60': 170, '300': 155, '1200': 142 }, 138, 85, 68.0, 7200),
    mkRide('w52_3', '2026-12-26', '稳态耐力骑', { '5': 250, '60': 205, '300': 190, '1200': 176 }, 152, 190, 140.2, 13800),
    mkRide('w52_4', '2026-12-27', '周末甜区有氧', { '5': 260, '60': 218, '300': 204, '1200': 183 }, 159, 214, 156.4, 15360),
  ];
  const w52Payload = buildWeeklyReviewPayload({
    nowMs: Date.parse('2026-12-31T08:00:00Z'),
    weekKey: '2026-W52',
    profile: prProfile,
    activities: [...priorRides92, ...w52EnduranceRides],
  });
  assert.equal(w52Payload.editorial?.earnedPrs?.length, 0, 'Mediocre sub-threshold week MUST earn 0 PRs');
  assert.ok(!w52Payload.editorial?.coachCopyZh.includes('159W'), 'Sub-0.78*FTP max NP must not be flexed in weekly coach copy');
  assert.ok(!w52Payload.editorial?.peakSummaryText.includes('271W'), 'Weak 5s peak must not leak into peakSummaryText');
  assert.ok(!w52Payload.editorial?.peakSummaryText.includes('187W'), 'Weak 20m peak must not leak into peakSummaryText');
  assert.ok(!w52Payload.peakHighlights.some((h) => h.labelZh.includes('NP') || h.labelZh.includes('新高') || h.labelZh.includes('最佳')));

  const w52Poster = buildPeriodicPosterModel({
    period: 'weekly',
    isEn: false,
    nickname: prProfile.nickname,
    weekly: w52Payload,
  });
  assert.ok(w52Poster, 'Weekly poster model should build');
  assert.equal(w52Poster.earnedPrTiles.length, 0, 'No fake PR tiles allowed');
  assert.equal(w52Poster.radarDimensions.length, 6, '6D mini radar must always be present');
  assert.equal(w52Poster.bars.length, 7, '7-day TSS rhythm bars must always be present');
  const w52Copy = buildPeriodicReviewCopyText(w52Poster, false);
  const w52Serialized = JSON.stringify(w52Poster) + '\n' + w52Copy;
  assert.ok(!w52Serialized.includes('PR'), `W52 poster/copy must NOT contain "PR": ${w52Serialized}`);
  assert.ok(!w52Serialized.includes('271W'), `W52 poster/copy must NOT leak 271W: ${w52Serialized}`);
  assert.ok(!w52Serialized.includes('187W'), `W52 poster/copy must NOT leak 187W: ${w52Serialized}`);

  // (b) True PR breakthrough week: only 20m 225W > 221W qualifies; sub-threshold 5s/1m/5m stay out
  const w52BreakthroughRides: ActivityRecord[] = [
    mkRide('w52_pr', '2026-12-23', '室内FTP突破测试', { '5': 271, '60': 225, '300': 212, '1200': 225 }, 208, 120, 62, 5400),
  ];
  const w52PrPayload = buildWeeklyReviewPayload({
    nowMs: Date.parse('2026-12-31T08:00:00Z'),
    weekKey: '2026-W52',
    profile: prProfile,
    activities: [...priorRides92, ...w52BreakthroughRides],
  });
  assert.equal(w52PrPayload.editorial?.earnedPrs?.length, 1, 'Only true qualified 20m PR should enter earnedPrs');
  assert.equal(w52PrPayload.editorial?.earnedPrs?.[0].windowLabel, '20m');
  assert.equal(w52PrPayload.editorial?.earnedPrs?.[0].kind, 'all_time_pr');
  assert.equal(w52PrPayload.editorial?.earnedPrs?.[0].watts, 225);
  assert.equal(w52PrPayload.editorial?.earnedPrs?.[0].deltaWatts, 4);
  const w52PrPoster = buildPeriodicPosterModel({
    period: 'weekly',
    isEn: false,
    nickname: prProfile.nickname,
    weekly: w52PrPayload,
  });
  assert.equal(w52PrPoster?.earnedPrTiles.length, 1, 'Poster must adapt to 1 tile without padding');
  assert.ok(w52PrPoster?.earnedPrTiles[0].tag.includes('20m PR'));

  // (c) 90-day best (beats recent 90d but NOT all-time) MUST be labeled 90d_best / 90天最佳, NEVER "PR"
  const w52RecentBestRides: ActivityRecord[] = [
    mkRide('w52_90d', '2026-12-25', '冬训爬坡冲刺', { '5': 550, '60': 315, '300': 210, '1200': 215 }, 198, 110, 58, 5400),
  ];
  const w52Recent90 = detectQualifiedPeriodPrs({
    period: 'weekly',
    periodStart: '2026-12-21',
    periodEnd: '2026-12-27',
    periodActs: w52RecentBestRides,
    allActivities: [...priorRides92, ...w52RecentBestRides],
    ftp: 210,
    weightKg: 50,
  });
  const w52RecentPayload = buildWeeklyReviewPayload({
    nowMs: Date.parse('2026-12-31T08:00:00Z'),
    weekKey: '2026-W52',
    profile: prProfile,
    activities: [...priorRides92, ...w52RecentBestRides],
  });
  assert.ok(w52Recent90.some((p) => p.windowLabel === '20m' && p.kind === '90d_best'), '215W > recent 210W but < all-time 221W => 90d_best');
  const w52RecentPoster = buildPeriodicPosterModel({
    period: 'weekly',
    isEn: false,
    nickname: prProfile.nickname,
    weekly: w52RecentPayload,
  });
  assert.ok(w52RecentPoster && w52RecentPoster.earnedPrTiles.every((t) => !t.tag.includes('PR')), '90d best tiles MUST NEVER say PR');
  assert.ok(!w52RecentPoster?.earnedPrSectionTitle.includes('PR'));

  // (d) 2026 Yearly review: 5s 682W, 1m 374W, 5m 242.5W (243W), 20m 220.5W (221W) all pass >= threshold & match all-time best
  const yr2026Acts = [
    mkRide('y26_1', '2026-08-10', '夏季峰值骑行', { '5': 682, '60': 374, '300': 242.5, '1200': 220.5 }, 206, 130, 82, 10800),
    mkRide('y26_2', '2026-10-15', '秋季长距离', { '5': 610, '60': 340, '300': 230, '1200': 205 }, 190, 120, 95, 11400),
  ];
  const yr2026 = buildYearlyReviewPayload({
    nowMs: Date.parse('2026-12-31T08:00:00Z'),
    year: 2026,
    profile: prProfile,
    activities: yr2026Acts,
  });
  assert.deepEqual(
    yr2026.editorial.earnedPrs?.map((p) => `${p.windowLabel}:${p.watts}`),
    ['5s:682', '1m:374', '5m:243', '20m:221']
  );
  // Yearly filter: if 5s is below 2.35*FTP (e.g. 380W < 494W), it must be dropped from earnedPrs, records, and coachCopy
  const yr2026Low5s = buildYearlyReviewPayload({
    nowMs: Date.parse('2026-12-31T08:00:00Z'),
    year: 2026,
    profile: prProfile,
    activities: [
      mkRide('y26_low', '2026-08-10', '爬坡为主', { '5': 380, '60': 374, '300': 242.5, '1200': 220.5 }, 206, 130, 82, 10800),
    ],
  });
  assert.deepEqual(
    yr2026Low5s.editorial.earnedPrs?.map((p) => p.windowLabel),
    ['1m', '5m', '20m'],
    'Sub-threshold 5s 380W must be filtered out of yearly earnedPrs'
  );
  assert.ok(!yr2026Low5s.editorial.coachCopyZh.includes('380W'), 'Sub-threshold 5s must not be praised in yearly coachCopy');
  assert.ok(!yr2026Low5s.editorial.records.some((r) => r.valueText.includes('380W')), 'Sub-threshold 5s must not appear in yearly records');

  // (e) New rider with < 3 prior CP rides must NOT get fake PRs on weekly review
  const rookieWeek = detectQualifiedPeriodPrs({
    period: 'weekly',
    periodStart: '2026-12-21',
    periodEnd: '2026-12-27',
    periodActs: [mkRide('rk1', '2026-12-22', '首场骑行', { '5': 650, '60': 360, '300': 250, '1200': 230 }, 205, 110, 60, 5400)],
    allActivities: [
      mkRide('rk0', '2026-12-10', '旧骑行1', { '5': 500, '60': 310, '300': 236, '1200': 210 }, 190, 90, 50, 5400),
      mkRide('rk1', '2026-12-22', '首场骑行', { '5': 650, '60': 360, '300': 250, '1200': 230 }, 205, 110, 60, 5400),
    ],
    ftp: 210,
    weightKg: 50,
  });
  assert.equal(rookieWeek.length, 0, 'Must require >= 3 prior rides with cpWindows before awarding weekly PRs');
}

// 91. Coach Trust & Intelligence System: Personal Response Fingerprint + Pending Loops & A/B Negotiation + Dynamic Gold Exemplars + Implicit Feedback Flywheel
{
  const today91 = '2026-12-25';
  const mkEasy = (id: string, date: string, watts: number, hr: number | undefined, startEpochSec?: number): ActivityRecord => ({
    ...sampleActivity,
    id,
    date,
    name: `Zwift 耐力骑 ${watts}W`,
    originProvider: 'icu_zwift',
    isStravaDerived: false,
    movingSec: 7200,
    avgWatts: watts,
    npWatts: watts,
    intensityFactor: Math.round((watts / 210) * 100) / 100,
    tss: Math.round((2 * (watts / 210) * (watts / 210)) * 100),
    workKj: Math.round((watts * 7200) / 1000),
    avgHr: hr,
    workBlocks: [],
    countsAsQuality: false,
    ...(startEpochSec ? { startEpochSec } : {}),
  });
  const mkHard = (id: string, date: string, name: string, tss: number): ActivityRecord => ({
    ...sampleActivity,
    id,
    date,
    name,
    originProvider: 'icu_zwift',
    isStravaDerived: false,
    movingSec: 7200,
    avgWatts: 162,
    npWatts: 178,
    intensityFactor: 0.85,
    tss,
    workKj: 1160,
    avgHr: 158,
    countsAsQuality: true,
  });

  // Late-night finish on 2026-12-24: start 21:02 CST (13:02 UTC) + 61m -> finishes 22:03 CST
  const lateStartEpoch = Math.floor(Date.parse('2026-12-24T13:02:00Z') / 1000);
  const lateEveningSpin: ActivityRecord = {
    ...mkEasy('late_1224', '2026-12-24', 133, 129, lateStartEpoch),
    movingSec: 3660,
    tss: 45,
    workKj: 490,
  };

  // Grey-zone ride without low-HR excuse (149W @ 144bpm vs disciplined 130W @ 124bpm)
  const acts91: ActivityRecord[] = [
    lateEveningSpin,
    mkEasy('crept_1222', '2026-12-22', 149, 144),
    mkHard('hard_1219', '2026-12-19', '3h 长骑+末段VO2 5×4分', 170),
    mkHard('hard_1217', '2026-12-17', '阈值高低拉扯 Over-Under 3×12分', 125),
    mkEasy('easy_1211', '2026-12-11', 130, 124),
    mkEasy('easy_1204', '2026-12-04', 129, 125),
    mkEasy('easy_1127', '2026-11-27', 131, 124),
  ];
  const wellness91 = [
    { date: '2026-12-17', hrv: 51, restingHr: 46, sleepHours: 8.1, ctl: 97, atl: 98 },
    { date: '2026-12-18', hrv: 50, restingHr: 46, sleepHours: 8.0, ctl: 98, atl: 96 }, // Rebounded 24h after 12/17!
    { date: '2026-12-19', hrv: 51, restingHr: 46, sleepHours: 8.2, ctl: 98, atl: 102 },
    { date: '2026-12-20', hrv: 50, restingHr: 47, sleepHours: 8.0, ctl: 99, atl: 108 }, // Rebounded 24h after 12/19!
    { date: '2026-12-22', hrv: 50, restingHr: 44, sleepHours: 8.1, ctl: 99, atl: 96 },
    { date: '2026-12-23', hrv: 49, restingHr: 45, sleepHours: 7.9, ctl: 99, atl: 100 },
    { date: '2026-12-24', hrv: 47, restingHr: 48, sleepHours: 7.6, ctl: 99, atl: 106 },
    { date: '2026-12-25', hrv: 43, restingHr: 50, sleepHours: 7.3, ctl: 99, atl: 112 }, // Spiked morning after 22:03 late ride!
  ];
  const strConflict: import('../../../src/types.ts').StrengthActivityRecord = {
    id: 'str_thu_1218',
    date: '2026-12-18',
    name: '下肢力量',
    focus: 'lower_body',
    durationMin: 40,
    createdAt: '2026-12-18T10:00:00Z',
  };

  const dossier91 = buildAthleteDossier({
    activities: acts91,
    wellnessRecent: wellness91,
    strengthActivities: [strConflict],
    ftp: 210,
    weightKg: 50,
    todayYmd: today91,
  });
  const fp91 = dossier91.responseFingerprint;
  assert.equal(fp91.recoveryHalfLifeHours, 24, 'Both hard days rebounded within 24h');
  assert.equal(fp91.greyZoneCreepDetected, true, '149W @ 144bpm vs 130W baseline must flag grey-zone creep');
  assert.ok(fp91.greyZoneSummaryZh?.includes('悄悄进灰区'));
  assert.equal(fp91.lateRidePenaltyDetected, true, '22:03 finish followed by RHR 50 / HRV 43 must detect late-ride penalty');
  assert.ok(fp91.lateRideSummaryZh?.includes('22:03'));
  assert.ok(fp91.strengthSynergySummaryZh?.includes('前车之鉴'), '12-18 strength <48h before 12-19 big VO2 ride must surface interference lesson');
  assert.ok(fp91.fourWeekSplitLedgerZh?.includes('近4周周中/周末真实负荷对账单'));

  // (b) Consultative A/B adjustment negotiation: "今天课程需要调整" holds immediate calendar mutation, records ab_proposal, and "A" executes it!
  const plannedTodayItem: import('../../../src/types.ts').ScheduledWorkoutItem = {
    id: 'sched_1225',
    date: today91,
    source: 'library',
    workoutId: 'lib_z2_120',
    workout: buildPureSteadyZ2Workout({ durationMin: 120, customTitle: '有氧耐力 2小时' }),
    title: '有氧耐力 2小时',
    status: 'planned',
    createdAt: '2026-12-21T08:00:00Z',
    updatedAt: '2026-12-21T08:00:00Z',
  };
  assert.equal(
    isConsultativeSingleDayAdjustQuery({ userMessage: '今天课程需要调整', hasTodayPlannedWorkout: true }),
    true
  );
  assert.equal(
    isConsultativeSingleDayAdjustQuery({ userMessage: '今晚最多只有35分钟，咋安排？', hasTodayPlannedWorkout: true }),
    false,
    'Explicit time-cap override must remain immediate execution, not consultative A/B'
  );
  const opsOnConsult = buildFallbackCalendarOpsIfNeeded({
    userMessage: '今天课程需要调整',
    existingOps: [],
    todayYmd: today91,
    activities: acts91,
    scheduledWorkouts: [plannedTodayItem],
    locale: 'zh',
  });
  assert.deepEqual(opsOnConsult, [], 'Consultative turn must NOT mutate calendar before rider picks Plan A or Plan B');

  const abLoop91 = buildConsultativeAbProposalLoop({
    todayYmd: today91,
    todayPlannedTitle: plannedTodayItem.title,
    isFatiguedOrRedline: true,
    hasUpcomingBigWeekendOrQuality: true,
  });
  let brain91 = commitGlobalMemoryOps({
    brain: createEmptyCoachBrain(),
    ops: [{ op: 'upsert_pending_loop', loop: abLoop91 }],
    todayYmd: today91,
  }).brain;
  assert.equal(brain91.pendingLoops?.length, 1);

  const pickedA = resolvePendingAbChoice({ brain: brain91, userMessage: 'A', todayYmd: today91 });
  assert.ok(pickedA && pickedA.choice === 'A');
  const opsAfterPickA = buildFallbackCalendarOpsIfNeeded({
    userMessage: 'A',
    existingOps: [],
    todayYmd: today91,
    activities: acts91,
    scheduledWorkouts: [plannedTodayItem],
    coachBrain: brain91,
    locale: 'zh',
  });
  assert.equal(opsAfterPickA.length, 1);
  assert.equal(opsAfterPickA[0].action, 'clear');
  assert.equal(opsAfterPickA[0].date, today91);

  // (c) Pending Agreed-Workout Continuity Loop -> Homepage opening hook proactively celebrates follow-through!
  const agreedLoop = buildAgreedWorkoutLoopFromReceipt(
    {
      addedItems: [
        {
          itemId: 'sched_sat_vo2',
          date: '2026-12-26',
          title: '3h长骑+末段VO2 5×4分',
          durationMin: 180,
          category: 'vo2max',
          npPct: 76,
          workout: buildPureSteadyZ2Workout({ durationMin: 180, customTitle: '3h长骑+末段VO2 5×4分' }),
        },
      ],
      clearedDates: [],
    },
    today91
  );
  assert.ok(agreedLoop);
  brain91 = commitGlobalMemoryOps({
    brain: brain91,
    ops: [
      { op: 'resolve_pending_loop', id: abLoop91.id },
      { op: 'upsert_pending_loop', loop: agreedLoop! },
    ],
    todayYmd: today91,
  }).brain;

  const satCompletedRide = mkHard('sat_done_1226', '2026-12-26', 'Zwift - 3h长骑+末段VO2 5×4分', 170);
  const completedHit = findCompletedAgreedWorkoutLoop({
    brain: brain91,
    activities: [satCompletedRide, ...acts91],
    todayYmd: '2026-12-26',
  });
  assert.equal(completedHit?.matchedRide.id, 'sat_done_1226');

  const hookWithAgreedFollowThrough = buildCoachOpeningHook({
    profile: { id: 'u91', nickname: '兜兜', weightKg: 50, ftp: 210, gender: 'F', membership: 'pro' },
    activities: [satCompletedRide, ...acts91],
    nutritionToday: null,
    icuConnected: true,
    stravaConnected: false,
    coachBrain: { ...brain91, initialIcebreakerSeen: true },
    todayYmd: '2026-12-26',
    nowMs: Date.parse('2026-12-26T09:00:00Z'),
    locale: 'zh',
  });
  assert.ok(
    hookWithAgreedFollowThrough.message.includes('之前咱们敲定的【3h长骑+末段VO2 5×4分】你已经兑现拿下了'),
    `Expected proactive agreed-loop follow-through greeting, got: ${hookWithAgreedFollowThrough.message}`
  );

  // (d) 2-Gear Adaptive Depth & Dynamic Gold Exemplars
  assert.equal(resolveCoachReplyDepthGear({ userMessage: '早上好' }), 'light_breezy');
  assert.equal(resolveCoachReplyDepthGear({ userMessage: '我这样凭感觉骑会出现问题吗' }), 'deep_head_coach');
  assert.equal(resolveCoachReplyDepthGear({ userMessage: '我心率没传 今天130左右' }), 'deep_head_coach');
  const exRetract = selectDynamicGoldExemplars({
    userMessage: '我心率没传 今天130左右',
    depthGear: 'deep_head_coach',
    locale: 'zh',
  });
  assert.ok(exRetract.includes('收回刚才“今天骑重了”的担心'));

  // (e) Online Implicit Negative-Feedback Flywheel persistence & anonymization
  const prevDir91 = process.env.DATA_DIR;
  const fbDir91 = path.join(tmpDir, 'flywheel-91');
  process.env.DATA_DIR = fbDir91;
  try {
    assert.equal(detectVerbalPushbackSignal('这周周中的负荷会不会太少了一点').matched, true);
    assert.equal(detectVerbalPushbackSignal('早上吃了一个红薯').matched, false);
    const rec1 = recordCoachImplicitFeedback({
      userId: 'sensitive_uid_123',
      signalKind: 'verbal_pushback_or_retraction',
      surface: 'daily_chat',
      userPrompt: '心率带没传，今天才130',
      detail: '心率带没传',
    });
    assert.ok(rec1 && !rec1.userHash.includes('sensitive_uid_123'));
    recordCoachImplicitFeedback({
      userId: 'sensitive_uid_123',
      signalKind: 'calendar_receipt_undo',
      surface: 'daily_chat',
      detail: 'added=3',
    });
    const sumFb = summarizeCoachFeedbackFlywheel();
    assert.equal(sumFb.totalCaptured, 2);
    assert.equal(sumFb.bySignalKind.verbal_pushback_or_retraction, 1);
    assert.equal(sumFb.bySignalKind.calendar_receipt_undo, 1);
  } finally {
    if (prevDir91 === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDir91;
  }
}

// ── Universal AI Coach calendar tools: model-resolved dates, no regex day guessing ──
{
  const todayYmd = '2026-03-10'; // Tuesday
  const dayAfterYmd = '2026-03-12'; // "后天"
  const satYmd = '2026-03-14';

  const catalog: any[] = [
    { id: 'w_z2_90', name: 'Z2 Endurance 90m', category: 'Endurance', duration_seconds: 5400, normalized_power_pct: 0.65 },
    { id: 'w_thr_60', name: 'Threshold 3x12m', category: 'Threshold', duration_seconds: 3600, normalized_power_pct: 0.95 },
    { id: 'w_z2_150', name: 'Z2 Long Ride 150m', category: 'Endurance', duration_seconds: 9000, normalized_power_pct: 0.63 },
  ];

  // 1) An UNAPPLIED draft plan must never look like something on the calendar (the "2h Z1" bug).
  const draftPlan: any = {
    appliedToCalendar: false,
    days: [{ date: dayAfterYmd, dayType: 'endurance', title: '2 小时 Z1', workout: catalog[0] }],
  };
  const draftRt = createCalendarToolRuntime({
    todayYmd,
    scheduledWorkouts: [],
    activePlan: draftPlan,
    recentActivities: [],
    catalog,
  });
  const draftDay: any = draftRt.execute('get_calendar_day', { date: dayAfterYmd });
  assert.equal(draftDay.ok, true);
  assert.equal(draftDay.onCalendar, false);
  assert.equal(draftDay.planned, null);

  // 2) An APPLIED plan day counts, and rest days are reported as rest.
  const appliedPlan: any = {
    appliedToCalendar: true,
    days: [
      { date: dayAfterYmd, dayType: 'endurance', title: '2 小时 Z1', workout: catalog[0] },
      { date: satYmd, dayType: 'rest', title: '休息日' },
    ],
  };
  const appliedRt = createCalendarToolRuntime({
    todayYmd,
    scheduledWorkouts: [],
    activePlan: appliedPlan,
    recentActivities: [],
    catalog,
  });
  const appliedDay: any = appliedRt.execute('get_calendar_day', { date: dayAfterYmd });
  assert.equal(appliedDay.onCalendar, true);
  assert.equal(appliedDay.planned.title, '2 小时 Z1');
  const restDay: any = appliedRt.execute('get_calendar_day', { date: satYmd });
  assert.equal(restDay.isRestDay, true);
  assert.equal(restDay.onCalendar, false);

  // 3) ANY date can be scheduled — "后天" is no longer impossible.
  const sched: any = appliedRt.execute('schedule_workout', {
    date: dayAfterYmd,
    focus: 'endurance',
    durationMin: 90,
  });
  assert.equal(sched.ok, true);
  const ops = appliedRt.getProposedOps();
  assert.equal(ops.length, 1);
  assert.equal(ops[0].action, 'schedule');
  assert.equal(ops[0].date, dayAfterYmd);
  assert.equal(ops[0].focus, 'endurance');

  // 4) Clearing a day proposes a clear op (still applied through the normal pipeline).
  const cleared: any = appliedRt.execute('clear_calendar_day', { date: satYmd });
  assert.equal(cleared.ok, true);
  assert.equal(appliedRt.getProposedOps().length, 2);
  assert.equal(appliedRt.getProposedOps()[1].action, 'clear');

  // 5) Dates in the past are refused; the queried dates are exposed for the route.
  const pastDate: any = appliedRt.execute('schedule_workout', {
    date: '2026-03-01',
    focus: 'endurance',
    durationMin: 60,
  });
  assert.equal(pastDate.ok, false);
  assert.ok(appliedRt.getQueriedDates().includes(dayAfterYmd));

  // 6) 48h recovery guard: a quality session the day before blocks high-intensity focus on the target
  //    day, and the tool explains why instead of silently overwriting the model's choice.
  const guardRt = createCalendarToolRuntime({
    todayYmd,
    scheduledWorkouts: [
      {
        id: 'sched_quality_prev',
        date: '2026-03-11',
        title: '阈值 3×12分钟',
        status: 'planned',
        workout: catalog[1],
      } as any,
    ],
    activePlan: null,
    recentActivities: [],
    catalog,
  });
  const blocked: any = guardRt.execute('schedule_workout', {
    date: dayAfterYmd,
    focus: 'threshold',
    durationMin: 60,
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.allowHighIntensity, false);
  assert.equal(guardRt.getProposedOps().length, 0);
  const pickedForGuardedDay: any = guardRt.execute('pick_workout_for_date', { date: dayAfterYmd });
  assert.equal(pickedForGuardedDay.ok, true);
  assert.ok(pickedForGuardedDay.candidates.length > 0);
  assert.ok(pickedForGuardedDay.candidates.every((c: any) => c.pureAerobic === true));

  // 7) Candidate picking honours the requested duration and returns catalog ids.
  const freeRt = createCalendarToolRuntime({
    todayYmd,
    scheduledWorkouts: [],
    activePlan: null,
    recentActivities: [],
    catalog,
  });
  const picked: any = freeRt.execute('pick_workout_for_date', { date: dayAfterYmd, durationMin: 150 });
  assert.equal(picked.ok, true);
  assert.equal(picked.candidates[0].id, 'w_z2_150');

  // 8) Multi-call in-turn 48h check: queuing threshold on day 1 immediately blocks vo2max on day 2.
  const chainRt = createCalendarToolRuntime({
    todayYmd,
    scheduledWorkouts: [],
    activePlan: null,
    recentActivities: [],
    catalog,
  });
  const firstHard: any = chainRt.execute('schedule_workout', {
    date: '2026-03-11',
    focus: 'threshold',
    durationMin: 60,
  });
  assert.equal(firstHard.ok, true);
  const secondHard: any = chainRt.execute('schedule_workout', {
    date: dayAfterYmd,
    focus: 'vo2max',
    durationMin: 60,
  });
  assert.equal(secondHard.ok, false, 'Consecutive in-turn hard schedule_workout MUST be blocked by 48h guard');
  assert.equal(chainRt.getProposedOps().length, 1);
  const inspectedDay1: any = chainRt.execute('get_calendar_day', { date: '2026-03-11' });
  assert.equal(inspectedDay1.onCalendar, true);

  // 9) focus="recovery" filters to pure recovery ~40m even on a fresh day with 90m habit, and getPicks() retains all calls.
  const recCatalog: any[] = [
    ...catalog,
    { id: 'w_rec_35', name: '高踏频主动排酸 Z1 35m', category: 'recovery', duration_seconds: 2100, normalized_power_pct: 0.54 },
    { id: 'w_rec_45', name: '轻松排酸恢复骑 45m', category: 'recovery', duration_seconds: 2700, normalized_power_pct: 0.56 },
  ];
  const recRt = createCalendarToolRuntime({
    todayYmd,
    scheduledWorkouts: [],
    activePlan: null,
    recentActivities: [],
    catalog: recCatalog,
  });
  const recPick: any = recRt.execute('pick_workout_for_date', { date: todayYmd, focus: 'recovery' });
  assert.equal(recPick.ok, true);
  assert.ok(recPick.candidates.every((c: any) => c.id === 'w_rec_35' || c.id === 'w_rec_45'));
  recRt.execute('pick_workout_for_date', { date: satYmd, durationMin: 150 });
  assert.equal(recRt.getPicks().length, 2, 'getPicks() must preserve earlier picks instead of overwriting');
  assert.equal(recRt.getPicks()[0].date, todayYmd);

  // 10) allowWrite: false refuses schedule_workout / clear_calendar_day upfront (prevents hallucinated writes).
  const readOnlyRt = createCalendarToolRuntime({
    todayYmd,
    scheduledWorkouts: [],
    activePlan: null,
    recentActivities: [],
    catalog,
    allowWrite: false,
  });
  assert.equal(
    (readOnlyRt.execute('schedule_workout', { date: dayAfterYmd, focus: 'endurance', durationMin: 60 }) as any).ok,
    false
  );
  assert.equal(readOnlyRt.getProposedOps().length, 0);

  // 11) Clearing an applied activePlan day inserts a plan_override skipped tombstone that hides it everywhere, and undo restores it.
  const clearExec = executeCoachCalendarOps({
    ops: [{ action: 'clear', date: dayAfterYmd }],
    todayYmd,
    scheduledWorkouts: [],
    recentActivities: [],
    activePlan: appliedPlan,
    catalog,
    hydrateWorkout: (w) => w,
  });
  assert.ok(clearExec.receipt?.clearedDates.includes(dayAfterYmd));
  assert.equal(clearExec.receipt?.clearedOverrideIds?.length, 1);
  const afterClear = resolveCalendarDay({
    date: dayAfterYmd,
    scheduledWorkouts: clearExec.nextScheduledWorkouts,
    activePlan: appliedPlan,
  });
  assert.equal(afterClear.hasPlannedWorkout, false, 'Cleared applied plan day must disappear from resolveCalendarDay');
  assert.equal(afterClear.isRestDay, true);
  // Undo removes the tombstone and restores the applied plan day
  const undoIds = new Set(clearExec.receipt?.clearedOverrideIds || []);
  const afterUndo = resolveCalendarDay({
    date: dayAfterYmd,
    scheduledWorkouts: clearExec.nextScheduledWorkouts.filter((x) => !undoIds.has(x.id)),
    activePlan: appliedPlan,
  });
  assert.equal(afterUndo.hasPlannedWorkout, true, 'Undoing clear must restore the underlying applied plan day');

  // 12) opsFromTools: true bypasses the legacy phrasing regex gate in buildFallbackCalendarOpsIfNeeded.
  const toolOpsKept = buildFallbackCalendarOpsIfNeeded({
    userMessage: '那周六就来个两小时吧',
    existingOps: [{ action: 'schedule', date: satYmd, focus: 'endurance', durationMin: 120 }],
    opsFromTools: true,
    todayYmd,
    activities: [],
  });
  assert.equal(toolOpsKept.length, 1);
  assert.equal(toolOpsKept[0].date, satYmd);
}

// ── 91. Production Regressions (2027-01-01): FTP Math Guard, Dual-Source Daily Report Dedup & In-Place Meal Amendment ──
{
  // Test A: FTP Math Guard (jhon DOC: 20m = 209W -> FTP = 199W / 2.84 W/kg, NEVER 220W = 209 ÷ 0.95)
  const jhonRide: ActivityRecord = {
    id: 'icu_jhon_209w',
    name: '元旦前夜 20 分钟测试',
    date: '2026-12-31',
    sportType: 'VirtualRide',
    originProvider: 'icu_zwift',
    isStravaDerived: false,
    movingSec: 3600,
    distanceKm: 34,
    elevationM: 220,
    avgWatts: 188,
    npWatts: 198,
    intensityFactor: 0.97,
    tss: 94,
    workKj: 677,
    avgHr: 164,
    decouplingPct: 2.3,
    cpWindows: {
      '1200': {
        durationSec: 1200,
        watts: 209,
        startSec: 900,
        endSec: 2100,
        activityId: 'icu_jhon_209w',
        activityName: '元旦前夜 20 分钟测试',
        activityDate: '2026-12-31',
      },
    },
    workBlocks: [],
    stimulusClass: 'tempo_threshold',
    countsAsQuality: true,
  };
  // Strava-only activity with 280W MUST NEVER leak into LLM FTP prompt block
  const stravaLeakTrap: ActivityRecord = {
    ...jhonRide,
    id: 'strava_leak_280',
    originProvider: 'strava',
    isStravaDerived: true,
    stravaActivityId: '777777',
    cpWindows: {
      '1200': {
        durationSec: 1200,
        watts: 280,
        startSec: 600,
        endSec: 1800,
        activityId: 'strava_leak_280',
        activityName: 'Strava Only',
        activityDate: '2026-12-31',
      },
    },
  };
  const ftpPromptZh = buildDeterministicFtpPromptBlock({
    activities: [jhonRide, stravaLeakTrap],
    ftp: 203,
    weightKg: 70,
    todayYmd: '2027-01-01',
    locale: 'zh',
  });
  assert.ok(ftpPromptZh.includes('203W'), 'FTP block must show profile FTP 203W');
  assert.ok(ftpPromptZh.includes('2.90 W/kg'), 'FTP block must show exact profile W/kg 2.90');
  assert.ok(ftpPromptZh.includes('209W'), 'FTP block must show latest 20m peak 209W');
  assert.ok(ftpPromptZh.includes('199W'), 'FTP block must pre-compute exact 20m × 0.95 = 199W');
  assert.ok(ftpPromptZh.includes('2.84 W/kg'), 'FTP block must pre-compute exact 199/70 = 2.84 W/kg');
  assert.ok(!ftpPromptZh.includes('280W') && !ftpPromptZh.includes('266W'), 'Strava-derived activity MUST be stripped from LLM FTP block');

  // Guardrail catches the exact real production hallucination (209W -> 220W, 3.01W/kg, inverted 95% prose)
  const buggyZh =
    '按你昨晚 20 分钟稳定输出 209W 估算，FTP 约在 220W，也就是 3.01W/kg。20 分钟成绩通常按 FTP 的约 95% 折算，建议先观察一周。';
  const fixedZh = guardCoachFtpMathInReply(buggyZh, { weightKg: 70, currentFtp: 203 });
  assert.ok(fixedZh.includes('199W'), `Expected 199W in fixed reply, got: ${fixedZh}`);
  assert.ok(fixedZh.includes('2.84W/kg'), `Expected 2.84W/kg in fixed reply, got: ${fixedZh}`);
  assert.ok(!fixedZh.includes('220W'), `220W hallucination must be removed, got: ${fixedZh}`);
  assert.ok(!fixedZh.includes('3.01W/kg'), `3.01W/kg hallucination must be removed, got: ${fixedZh}`);
  assert.ok(
    fixedZh.includes('FTP 通常按 20 分钟全力功率的 95% 折算'),
    `Inverted 95% prose must be corrected, got: ${fixedZh}`
  );

  // Guardrail also catches FTP-first order & English inverted reply
  const buggyReverse = '估算你的最新 FTP 约 220W（3.14 W/kg），是按昨晚 20 分钟输出 209W 折算的。';
  const fixedReverse = guardCoachFtpMathInReply(buggyReverse, { weightKg: 70, currentFtp: 203 });
  assert.ok(fixedReverse.includes('199W') && fixedReverse.includes('2.84 W/kg') && !fixedReverse.includes('220W'));

  const buggyEn =
    'Based on your 20-minute output of 209W, your estimated FTP is ~220W (3.14 W/kg). Note that 20-minute power is typically ~95% of FTP.';
  const fixedEn = guardCoachFtpMathInReply(buggyEn, { weightKg: 70, currentFtp: 203 });
  assert.ok(fixedEn.includes('199W') && fixedEn.includes('2.84 W/kg') && !fixedEn.includes('220W'));
  assert.ok(fixedEn.includes('FTP is typically ~95% of 20-minute maximal power'));

  // Zero false positives on valid replies or profile FTP references
  const validReply =
    '按昨晚 20 分钟峰值 209W × 0.95 折算，单场估算 FTP 约 199W（2.84 W/kg），略低于你当前档案 FTP 203W（2.90 W/kg）。';
  assert.equal(guardCoachFtpMathInReply(validReply, { weightKg: 70, currentFtp: 203 }), validReply);
  const validProfileRef =
    '昨晚放松骑 20 分钟输出 180W，以你当前档案 FTP 250W（3.57 W/kg）来看完全在有氧区。';
  assert.equal(guardCoachFtpMathInReply(validProfileRef, { weightKg: 70, currentFtp: 250 }), validProfileRef);
  const validExactProfileMatch =
    '昨晚 20 分钟稳定输出 209W，比你当前档案 FTP 220W 略低。';
  assert.equal(
    guardCoachFtpMathInReply(validExactProfileMatch, { weightKg: 70, currentFtp: 220 }),
    validExactProfileMatch
  );

  // Test B: Dual-Source Daily Report Dedup (Sunsun: Strava Webhook -> ICU merge -> 2nd ride same day)
  const sunDay = '2027-01-01';
  const sunNowMs = Date.parse('2027-01-01T04:40:00Z'); // 12:40 CST
  const sunStartEpoch = Math.floor(Date.parse('2027-01-01T03:00:00Z') / 1000);
  const sunStravaRide: ActivityRecord = {
    id: 'strava_1001',
    name: '元旦晨骑',
    date: sunDay,
    startEpochSec: sunStartEpoch,
    sportType: 'Ride',
    originProvider: 'strava',
    isStravaDerived: true,
    stravaActivityId: '1001',
    movingSec: 3900,
    distanceKm: 36.2,
    elevationM: 280,
    avgWatts: 195,
    npWatts: 210,
    intensityFactor: 0.84,
    tss: 76,
    workKj: 760,
    avgHr: 151,
    decouplingPct: 2.0,
    cpWindows: {},
    workBlocks: [],
    stimulusClass: 'endurance',
    countsAsQuality: false,
  };
  const sunIcuMergedRide: ActivityRecord = {
    ...sunStravaRide,
    id: 'icu_i2001',
    originProvider: 'icu_garmin',
    isStravaDerived: false,
    stravaActivityId: '1001',
    startEpochSec: sunStartEpoch + 10,
  };
  const sunSecondRide: ActivityRecord = {
    ...sunIcuMergedRide,
    id: 'icu_i2002',
    name: '元旦下午加练',
    stravaActivityId: '1002',
    startEpochSec: sunStartEpoch + 5 * 3600,
    movingSec: 2700,
    distanceKm: 24,
    tss: 45,
  };
  assert.equal(canonicalDailyRideKey(sunStravaRide), 'strava:1001');
  assert.equal(canonicalDailyRideKey(sunIcuMergedRide), 'strava:1001');
  assert.equal(
    computeDailyReportSigFromActivities(sunDay, [sunStravaRide]),
    computeDailyReportSigFromActivities(sunDay, [sunIcuMergedRide]),
    'Strava -> ICU cross-source upgrade MUST preserve identical dailySig'
  );

  // Also verify startEpochSec 5-min fallback stabilizes FIT upload -> ICU merge without stravaActivityId
  const fitRideNoStrava: ActivityRecord = {
    ...sunIcuMergedRide,
    id: 'fit_local_1',
    originProvider: 'fit_upload',
    stravaActivityId: undefined,
    startEpochSec: sunStartEpoch,
  };
  const icuRideNoStrava: ActivityRecord = {
    ...sunIcuMergedRide,
    id: 'icu_nostrava_1',
    stravaActivityId: undefined,
    startEpochSec: sunStartEpoch + 35,
  };
  assert.equal(
    canonicalDailyRideKey(fitRideNoStrava),
    canonicalDailyRideKey(icuRideNoStrava),
    'FIT -> ICU merge without stravaActivityId must share stable 5-min start bucket fingerprint'
  );

  const prevDir91 = process.env.DATA_DIR;
  const reg91Dir = path.join(tmpDir, 'regression-91-store');
  fs.mkdirSync(reg91Dir, { recursive: true });
  process.env.DATA_DIR = reg91Dir;
  resetMultiUserDbCache();
  try {
    const uSun = createUserAccount({
      account: 'sunsun_dedup@cycline.test',
      accountKind: 'email',
      email: 'sunsun_dedup@cycline.test',
      nickname: 'Sunsun',
    });
    let sunEmails = 0;
    let lastEmailRidesCount = 0;
    const mockSunSend = async (args: any) => {
      sunEmails++;
      lastEmailRidesCount = args?.report?.rides?.length || 0;
      return { provider: 'resend' as const };
    };

    // 1) 12:32 Strava Webhook ingests strava_1001 -> sends Email #1
    const prev1 = getTodayRideKeySet(getUserState(uSun.id).activities, sunDay);
    upsertRealActivities(uSun.id, [sunStravaRide]);
    const res1 = await processTodayNewRideSyncNow({
      userId: uSun.id,
      prevTodayRideKeys: prev1,
      source: 'strava_webhook',
      nowMs: sunNowMs,
      ignoreEmailProviderCheck: true,
      sendEmailFn: mockSunSend,
    });
    assert.equal(res1.triggered, true);
    assert.equal(res1.emailSent, true);
    assert.equal(res1.dailySig, `${sunDay}:strava:1001`);
    assert.equal(sunEmails, 1);
    assert.equal(lastEmailRidesCount, 1);

    // User dismisses today's banner on Strava sig
    const bannerDismissedBeforeMerge = resolveDailyReportBanner({
      nowMs: sunNowMs,
      profile: getUserState(uSun.id).profile,
      activities: getUserState(uSun.id).activities,
      dismissedDailyReportSigs: [res1.dailySig!],
    });
    assert.equal(bannerDismissedBeforeMerge?.shouldShow, false);

    // 2) 12:40 ICU auto_diff merges same ride into icu_i2001 (stravaActivityId: '1001')
    const prev2 = getTodayRideKeySet(getUserState(uSun.id).activities, sunDay);
    upsertRealActivities(uSun.id, [sunIcuMergedRide]);
    const afterMergeActs = getUserState(uSun.id).activities.filter((a) => a.date === sunDay);
    assert.equal(afterMergeActs.length, 1);
    assert.equal(afterMergeActs[0].id, 'icu_i2001');
    assert.equal(afterMergeActs[0].stravaActivityId, '1001');

    const res2 = await processTodayNewRideSyncNow({
      userId: uSun.id,
      prevTodayRideKeys: prev2,
      source: 'auto_diff',
      nowMs: sunNowMs + 8 * 60_000,
      ignoreEmailProviderCheck: true,
      sendEmailFn: mockSunSend,
    });
    assert.equal(res2.triggered, false, 'Cross-source upgrade MUST NOT trigger as a new ride');
    assert.equal(res2.emailSent, false);
    assert.equal(res2.skippedReason, 'no_new_today_ride');
    assert.equal(sunEmails, 1, 'MUST NOT send duplicate 2nd daily email after Strava -> ICU merge');

    // Even if prevTodayRideKeys were empty, lastSentDailyReportSig idempotency lock still blocks duplicate email!
    const res2Force = await processTodayNewRideSyncNow({
      userId: uSun.id,
      prevTodayRideKeys: new Set(),
      source: 'icu_sync',
      nowMs: sunNowMs + 9 * 60_000,
      ignoreEmailProviderCheck: true,
      sendEmailFn: mockSunSend,
    });
    assert.equal(res2Force.dailySig, `${sunDay}:strava:1001`);
    assert.equal(res2Force.emailSent, false);
    assert.equal(res2Force.skippedReason, 'already_sent_sig');
    assert.equal(sunEmails, 1);

    // Banner stays dismissed (does not re-pop after ICU merge)
    const bannerAfterMerge = resolveDailyReportBanner({
      nowMs: sunNowMs + 9 * 60_000,
      profile: getUserState(uSun.id).profile,
      activities: getUserState(uSun.id).activities,
      dismissedDailyReportSigs: [res1.dailySig!],
    });
    assert.equal(bannerAfterMerge?.dailySig, `${sunDay}:strava:1001`);
    assert.equal(bannerAfterMerge?.shouldShow, false);

    // 3) Same afternoon: genuinely NEW 2nd ride icu_i2002 (stravaActivityId: '1002') -> dailySig changes & triggers 2-ride email!
    const prev3 = getTodayRideKeySet(getUserState(uSun.id).activities, sunDay);
    upsertRealActivities(uSun.id, [sunSecondRide]);
    const res3 = await processTodayNewRideSyncNow({
      userId: uSun.id,
      prevTodayRideKeys: prev3,
      source: 'icu_sync',
      nowMs: sunNowMs + 5 * 3600_000,
      ignoreEmailProviderCheck: true,
      sendEmailFn: mockSunSend,
    });
    assert.equal(res3.triggered, true, 'Genuine 2nd ride on same day MUST trigger');
    assert.equal(res3.emailSent, true, 'Genuine 2nd ride MUST send updated dual-ride daily email');
    assert.equal(res3.dailySig, `${sunDay}:strava:1001,strava:1002`);
    assert.equal(sunEmails, 2);
    assert.equal(lastEmailRidesCount, 2);

    const bannerRide2 = resolveDailyReportBanner({
      nowMs: sunNowMs + 5 * 3600_000,
      profile: getUserState(uSun.id).profile,
      activities: getUserState(uSun.id).activities,
      dismissedDailyReportSigs: [res1.dailySig!],
    });
    assert.equal(bannerRide2?.shouldShow, true);
    assert.equal(bannerRide2?.ridesCount, 2);

    // Test C: In-Place Meal Amendment (Youyuzhou: 850 kcal -> "win黑胶是45g碳水的" -> 1010 kcal / 165g carb, 0 duplicates)
    const uMeal = createUserAccount({
      account: 'youyuzhou_meal@cycline.test',
      accountKind: 'email',
      email: 'youyuzhou_meal@cycline.test',
      nickname: 'Youyuzhou',
    });
    const mealDate = '2027-01-01';
    const initialMeal: MealLogEntry = {
      id: 'meal_youyuzhou_1',
      date: mealDate,
      slot: 'ride_fuel',
      rawText: '两根win黑胶 吃了一碗三两猪肝面',
      items: [
        { name: 'win黑胶', portion: '2根', kcal: 200, carbG: 50, proteinG: 0, fatG: 0, source: 'ai' },
        { name: '三两猪肝面', portion: '1碗', kcal: 650, carbG: 75, proteinG: 32, fatG: 22, source: 'ai' },
      ],
      totalKcal: 850,
      carbG: 125,
      proteinG: 32,
      fatG: 22,
      aiNote: '骑中补胶 + 骑后面食',
      createdAt: '2027-01-01T00:12:00.000Z',
    };
    const stMeal = getUserState(uMeal.id);
    stMeal.nutritionLogs[mealDate] = [initialMeal];
    saveUserState(uMeal.id, stMeal);

    const historyAfterTurn1: CoachChatMessage[] = [
      {
        id: 'cc_u_1',
        role: 'user',
        content: '路上吃了两根win黑胶 吃了一碗三两猪肝面 这是多少热量',
        createdAt: '2027-01-01T00:12:00.000Z',
      },
      {
        id: 'cc_a_1',
        role: 'assistant',
        content: '两根黑胶约 200 kcal、三两猪肝面约 650 kcal，合计约 850 kcal（碳水 125g）。',
        createdAt: '2027-01-01T00:12:05.000Z',
        intent: 'meal_log',
        loggedMeal: {
          mealId: initialMeal.id,
          date: mealDate,
          slot: initialMeal.slot,
          rawText: initialMeal.rawText,
          items: initialMeal.items,
          totalKcal: initialMeal.totalKcal,
          carbG: initialMeal.carbG,
          proteinG: initialMeal.proteinG,
          fatG: initialMeal.fatG,
          source: 'ai',
        },
      },
    ];

    // C1: Reply-total deterministic fallback (LLM omitted mealLog & amendLastMeal, only gave corrected totals in reply)
    const fallbackAmend = await applyCoachChatMealAmendment({
      uid: uMeal.id,
      dateYmd: mealDate,
      userMessage: 'win黑胶是45g碳水的',
      history: historyAfterTurn1,
      llmOut: {
        live: true,
        reply: '明白，是每根 45g 碳水，两根共 90g。按每根约 180 kcal 修正：这顿合计约 1010 kcal、碳水 165g。',
        mealLog: null,
      },
      locale: 'zh',
    });
    assert.equal(fallbackAmend.amended, true, 'Reply-total fallback MUST amend last meal in-place');
    assert.equal(fallbackAmend.loggedMealPayload?.amended, true);
    assert.equal(fallbackAmend.loggedMealPayload?.mealId, 'meal_youyuzhou_1');
    assert.equal(fallbackAmend.loggedMealPayload?.totalKcal, 1010);
    assert.equal(fallbackAmend.loggedMealPayload?.carbG, 165);
    assert.equal(fallbackAmend.loggedMealPayload?.previousSnapshot?.totalKcal, 850);

    // Force SQLite cold reload -> confirm persisted in-place with ZERO duplicates!
    resetMultiUserDbCache();
    const persistedMeals1 = getUserState(uMeal.id).nutritionLogs[mealDate] || [];
    assert.equal(persistedMeals1.length, 1, 'In-place meal amendment MUST NOT create a duplicate meal entry');
    assert.equal(persistedMeals1[0].id, 'meal_youyuzhou_1');
    assert.equal(persistedMeals1[0].totalKcal, 1010);
    assert.equal(persistedMeals1[0].carbG, 165);
    assert.equal(persistedMeals1[0].proteinG, 32);
    assert.equal(persistedMeals1[0].fatG, 22);
    assert.equal(persistedMeals1[0].items.length, 2);
    assert.equal(persistedMeals1[0].items[0].kcal, 360);
    assert.equal(persistedMeals1[0].items[0].carbG, 90);
    assert.equal(persistedMeals1[0].items[1].kcal, 650);

    // C2: Undo rollback restores previousSnapshot (850 kcal / 125g carb) via updateNutritionMealLog
    const snap = fallbackAmend.loggedMealPayload!.previousSnapshot!;
    const rolledBack = updateNutritionMealLog(uMeal.id, mealDate, initialMeal.id, {
      slot: snap.slot,
      rawText: snap.rawText,
      items: snap.items,
      totalKcal: snap.totalKcal,
      carbG: snap.carbG,
      proteinG: snap.proteinG,
      fatG: snap.fatG,
      aiNote: snap.aiNote,
    });
    assert.equal(rolledBack?.totalKcal, 850);
    assert.equal(rolledBack?.carbG, 125);

    // C3: LLM sets amendLastMeal: true with ONLY the changed item -> mergeAmendedMealItems preserves 三两猪肝面!
    const llmAmend = await applyCoachChatMealAmendment({
      uid: uMeal.id,
      dateYmd: mealDate,
      userMessage: 'win黑胶是45g碳水的',
      history: historyAfterTurn1,
      llmOut: {
        live: true,
        amendLastMeal: true,
        reply: '明白，已把这顿修正为 1010 kcal、碳水 165g。',
        mealLog: {
          slot: 'ride_fuel',
          rawText: '两根win黑胶',
          items: [
            { name: 'win黑胶', portion: '2根', kcal: 360, carbG: 90, proteinG: 0, fatG: 0, source: 'ai' },
          ],
          note: '按每根45g碳水修正',
        },
      },
      locale: 'zh',
    });
    assert.equal(llmAmend.amended, true);
    const persistedMeals2 = getUserState(uMeal.id).nutritionLogs[mealDate] || [];
    assert.equal(persistedMeals2.length, 1);
    assert.equal(persistedMeals2[0].items.length, 2, 'Unchanged item 三两猪肝面 must be preserved');
    assert.equal(persistedMeals2[0].totalKcal, 1010);
    assert.equal(persistedMeals2[0].carbG, 165);

    // C4: Unrelated new meal or additive intake MUST NOT hijack/overwrite the previous meal
    const nonCorrection = await applyCoachChatMealAmendment({
      uid: uMeal.id,
      dateYmd: mealDate,
      userMessage: '我又吃了一根香蕉',
      history: historyAfterTurn1,
      llmOut: {
        live: true,
        reply: '记上啦',
        mealLog: {
          slot: 'snack',
          rawText: '一根香蕉',
          items: [{ name: '香蕉', portion: '1根', kcal: 105, carbG: 27, proteinG: 1, fatG: 0, source: 'ai' }],
          note: '',
        },
      },
      locale: 'zh',
    });
    assert.equal(nonCorrection.amended, false, 'Additive intake must NOT overwrite previous meal');
  } finally {
    resetMultiUserDbCache();
    if (prevDir91 === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDir91;
  }
}

// ───────────────────────────────────────────────────────────────────────────
// 92. Coach Reply Literal \n\n Unescaping + Bot Protection & IP Rate Limiting
// ───────────────────────────────────────────────────────────────────────────
{
  // Reproduces kaoya@16:59 prod bug: valid JSON whose "reply" contains double-escaped \\n\\n
  const doubleEscapedJson = JSON.stringify({
    intent: 'general_coach',
    reply: '别因为腿轻就全程顶住。\n\n\\n\\n功率按课表走：前两段 209W。\n\n\\n\\n两小时骑行每小时补 60–80g 碳水。',
  });
  const parsedStrict = parseDailyCoachChatLlmOutput(doubleEscapedJson);
  assert.ok(parsedStrict && parsedStrict.mode === 'strict_json');
  assert.equal(parsedStrict!.parsed.reply.includes('\\n'), false, 'strict_json reply must unescape literal \\n');
  assert.equal(
    parsedStrict!.parsed.reply,
    '别因为腿轻就全程顶住。\n\n功率按课表走：前两段 209W。\n\n两小时骑行每小时补 60–80g 碳水。'
  );

  // sanitizeRideReviewText also strips double-escaped newlines & collapses 3+ blanks
  const sanitized = sanitizeRideReviewText('第一段。\\n\\n\\n第二段\\t数据准确。');
  assert.equal(sanitized.includes('\\n'), false);
  assert.equal(sanitized.includes('\\t'), false);
  assert.equal(sanitized, '第一段。\n\n第二段 数据准确。');

  // Natural-text path unescapes literal \n too
  const naturalEscaped = parseDailyCoachChatLlmOutput('今天状态不错\\n\\n明天轻松骑 45 分钟。');
  assert.ok(naturalEscaped && naturalEscaped.mode === 'natural_text');
  assert.equal(naturalEscaped!.parsed.reply, '今天状态不错\n\n明天轻松骑 45 分钟。');

  // Bot UA detection: blocks known scrapers/headless/CLI, allows real browsers & WeChat
  assert.equal(isLikelyBotUserAgent(''), true, 'Empty UA flagged as bot');
  assert.equal(isLikelyBotUserAgent('Mozilla/5.0 (compatible; GPTBot/1.0; +https://openai.com/gptbot)'), true);
  assert.equal(isLikelyBotUserAgent('Mozilla/5.0 (compatible; Bytespider; spider-feedback@bytedance.com)'), true);
  assert.equal(isLikelyBotUserAgent('Mozilla/5.0 HeadlessChrome/128.0.0.0 Safari/537.36'), true);
  assert.equal(isLikelyBotUserAgent('curl/8.4.0'), true);
  assert.equal(isLikelyBotUserAgent('python-requests/2.31.0'), true);
  assert.equal(
    isLikelyBotUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'),
    false,
    'Real iOS Safari must NOT be flagged'
  );
  assert.equal(
    isLikelyBotUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.50 NetType/WIFI Language/zh_CN'),
    false,
    'Real WeChat WebView must NOT be flagged'
  );
  assert.equal(
    isLikelyBotUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'),
    false,
    'Real macOS Chrome must NOT be flagged'
  );

  // Probe & non-app path filtering
  assert.equal(isProbeOrNonAppPath('/robots.txt'), true);
  assert.equal(isProbeOrNonAppPath('/manifest.webmanifest'), true);
  assert.equal(isProbeOrNonAppPath('/.env'), true);
  assert.equal(isProbeOrNonAppPath('/wp-login.php'), true);
  assert.equal(isProbeOrNonAppPath('/'), false);
  assert.equal(isProbeOrNonAppPath('/library'), false);
  assert.equal(isProbeOrNonAppPath('/privacy'), false);

  // Sliding-window IP rate limiter
  resetBotRateLimiters();
  const t0 = 1_798_800_000_000;
  assert.equal(checkIpRateLimit('test_auth', '203.0.113.9', 3, 60_000, t0).allowed, true);
  assert.equal(checkIpRateLimit('test_auth', '203.0.113.9', 3, 60_000, t0 + 1000).allowed, true);
  assert.equal(checkIpRateLimit('test_auth', '203.0.113.9', 3, 60_000, t0 + 2000).allowed, true);
  const blocked = checkIpRateLimit('test_auth', '203.0.113.9', 3, 60_000, t0 + 3000);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSec >= 55 && blocked.retryAfterSec <= 60);
  // Different IP is unaffected
  assert.equal(checkIpRateLimit('test_auth', '203.0.113.10', 3, 60_000, t0 + 3000).allowed, true);
  // Window expiry restores access
  assert.equal(checkIpRateLimit('test_auth', '203.0.113.9', 3, 60_000, t0 + 61_000).allowed, true);
  resetBotRateLimiters();
}

// ───────────────────────────────────────────────────────────────────────────
// 93. Zero-Regex Coach Quality Polish: Sparse-History Habit Honesty, Open
//     Fueling Tools (No Regex Gate), Veteran Coach Prompt & Multi-Layer \n\n
// ───────────────────────────────────────────────────────────────────────────
{
  // 93a. Sparse history (kaoya scenario: 1 ride 40 days ago) -> honest sample disclosure, ZERO fake "周五常骑 ~60分钟"!
  const kaoyaOneRide: ActivityRecord = {
    ...sampleActivity,
    id: 'kaoya_old_ride_1',
    date: '2026-11-22',
    name: '历史单场骑行',
    movingSec: 3900,
    workKj: 780,
    tss: 72,
    countsAsQuality: false,
    intensityFactor: 0.74,
  };
  const sparseBp = buildPersonalWeekHabitBlueprint({
    todayYmd: '2027-01-01',
    activities: [kaoyaOneRide],
    coachMemory: {
      strengthDays: [3],
      customNotes: '周一固定休息，周中 19:00-20:30 可骑',
    },
  });
  assert.equal(sparseBp.sampleRideCount, 1);
  assert.equal(sparseBp.days[5].observedRideCount90d, 0);

  const sparseZh = formatPersonalHabitBlueprintForPrompt({
    blueprint: sparseBp,
    todayYmd: '2027-01-01',
    includeNextWeekTemplate: false,
    locale: 'zh',
  });
  assert.ok(sparseZh.includes('仅 1 场'), `Sparse prompt must disclose exact ride count: ${sparseZh}`);
  assert.ok(sparseZh.includes('不足'), 'Sparse prompt must clearly state insufficient sample');
  assert.equal(sparseZh.includes('周五: 常骑'), false, 'MUST NOT fabricate Friday habitual duration');
  assert.equal(sparseZh.includes('常骑 ~60分钟'), false, 'MUST NOT present 60m fallback as personal habit');
  assert.equal(sparseZh.includes('每日真实习惯'), false, 'MUST NOT emit fake 7-day habit line on sparse history');
  assert.ok(sparseZh.includes('周一'), 'Confirmed explicit rest day from coachMemory should still be preserved');
  assert.ok(sparseZh.includes('周三'), 'Confirmed strength day should still be preserved');
  assert.ok(sparseZh.includes('90 分钟'), 'Confirmed weekday window cap should still be preserved');

  const sparseEn = formatPersonalHabitBlueprintForPrompt({
    blueprint: sparseBp,
    todayYmd: '2027-01-01',
    includeNextWeekTemplate: true,
    locale: 'en',
  });
  assert.ok(sparseEn.includes('Only 1 qualifying ride'), `EN sparse prompt must disclose count: ${sparseEn}`);
  assert.equal(sparseEn.includes('Habit-Matched Next-Week Reference Template'), false, 'MUST NOT emit fake next-week habit template when history is sparse');

  // Calendar tool `get_calendar_day` must ALSO report habitDurationMin: null & habitDurationObserved: false on sparse history!
  const sparseCalTool = createCalendarToolRuntime({
    todayYmd: '2027-01-01',
    recentActivities: [kaoyaOneRide],
    blueprint: sparseBp,
    locale: 'zh',
    allowWrite: false,
  });
  const friDayRes = sparseCalTool.execute('get_calendar_day', { date: '2027-01-01' });
  assert.equal(friDayRes.habitDurationMin, null, 'get_calendar_day must NOT leak fake 60m fallback as habitDurationMin');
  assert.equal(friDayRes.habitDurationObserved, false);
  assert.equal(friDayRes.habitSampleRideCount, 1);

  // 93b. Sufficient history (>= 12 multi-week rides) -> full 7-day personal habit fingerprint intact!
  const richHistory93: ActivityRecord[] = [];
  for (const mon of ['2026-12-07', '2026-12-14', '2026-12-21', '2026-12-28']) {
    for (const [offset, sec, isQ, ifVal] of [
      [1, 7200, false, 0.66], // Tue 120m
      [2, 5400, true, 0.88],  // Wed 90m quality
      [3, 9000, false, 0.67], // Thu 150m
      [5, 10800, true, 0.84], // Sat 180m quality
      [6, 14400, false, 0.69],// Sun 240m long
    ] as Array<[number, number, boolean, number]>) {
      const date = new Date(Date.parse(`${mon}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
      if (date > '2026-12-31') continue;
      richHistory93.push({
        ...sampleActivity,
        id: `rich93_${date}`,
        date,
        name: `训练 ${date}`,
        movingSec: sec,
        workKj: Math.round(sec * 0.15),
        tss: Math.round((sec / 3600) * ifVal * ifVal * 100),
        countsAsQuality: isQ,
        intensityFactor: ifVal,
      });
    }
  }
  assert.ok(richHistory93.length >= 12);
  const richBp = buildPersonalWeekHabitBlueprint({
    todayYmd: '2027-01-01',
    activities: richHistory93,
  });
  assert.equal(richBp.sampleRideCount, richHistory93.length);
  assert.ok(richBp.days[2].observedRideCount90d >= 3);
  const richZh = formatPersonalHabitBlueprintForPrompt({
    blueprint: richBp,
    todayYmd: '2027-01-01',
    includeNextWeekTemplate: true,
    locale: 'zh',
  });
  assert.ok(richZh.includes('每日真实习惯'), 'Sufficient history must render full 7-day habit line');
  assert.ok(richZh.includes('周二: 常骑 ~2h'), `Must include observed Tue habit: ${richZh}`);
  assert.ok(richZh.includes('周日: 常骑 ~4h'), `Must include observed Sun habit: ${richZh}`);
  assert.ok(richZh.includes('周一、周五'), 'Must preserve observed rest days');

  const richCalTool = createCalendarToolRuntime({
    todayYmd: '2027-01-01',
    recentActivities: richHistory93,
    blueprint: richBp,
    locale: 'zh',
    allowWrite: false,
  });
  const tueRes = richCalTool.execute('get_calendar_day', { date: '2027-01-05' });
  assert.equal(tueRes.habitDurationObserved, true);
  assert.equal(tueRes.habitDurationMin, 120);

  // 93c. `dailyCoachChatPlugin.ts` removed `needsPantryTools` regex gate, exposes pantry tools openly,
  //      and no longer induces literal `\n\n` in system/depth prompts!
  const dailyPluginSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'server/coach/plugins/dailyCoachChatPlugin.ts'),
    'utf-8'
  );
  assert.equal(
    dailyPluginSrc.includes('needsPantryTools'),
    false,
    'Fragile needsPantryTools regex gate MUST be removed from dailyCoachChatPlugin.ts'
  );
  assert.ok(
    dailyPluginSrc.includes('...calendarRuntime.tools') &&
      dailyPluginSrc.includes('...chatPantryRuntime.tools') &&
      dailyPluginSrc.includes('...coachActionRuntime.tools') &&
      dailyPluginSrc.includes('...periodizationRuntime.tools'),
    'Fuel pantry, recording action, and periodization tools must be unconditionally open alongside calendar tools'
  );
  assert.equal(
    dailyPluginSrc.includes('\\\\n\\\\n'),
    false,
    'Prompt instructions MUST NOT contain literal \\n\\n that induces models to emit escaped newlines'
  );
  assert.ok(
    dailyPluginSrc.includes('plan_on_bike_fueling'),
    'System prompt must guide the model to call plan_on_bike_fueling naturally'
  );
  assert.ok(
    dailyPluginSrc.includes('Bailout Rule'),
    'System prompt must include veteran-savvy Bailout Rule coaching guidance'
  );

  // 93d. Multi-layer escaped newline normalization (pure string, zero stray backslashes)
  assert.equal(normalizeEscapedNewlines('段落一\\n\\n段落二'), '段落一\n\n段落二');
  assert.equal(normalizeEscapedNewlines('段落一\\\\n\\\\n段落二'), '段落一\n\n段落二');
  assert.equal(normalizeEscapedNewlines('段落一\\\\\\n\\\\\\n段落二'), '段落一\n\n段落二');
  assert.equal(normalizeEscapedNewlines('段落一\\\n\\\n段落二'), '段落一\n\n段落二');
  assert.equal(normalizeEscapedNewlines('段落一\n\n\\n\\n段落二\\r\\n\\r\\n段落三'), '段落一\n\n段落二\n\n段落三');
  assert.equal(normalizeEscapedNewlines('段落一\\\\t指标 209W'), '段落一 指标 209W');
  assert.equal(
    sanitizeRideReviewText('第一段\\\\n\\\\n第二段\\\n\\\n第三段'),
    '第一段\n\n第二段\n\n第三段'
  );
}

// ───────────────────────────────────────────────────────────────────────────
// 94. Step 1/3 Structured Workout Protocol & Receipt-Locked Deterministic Compiler
// ───────────────────────────────────────────────────────────────────────────
{
  const ftp300 = 300;

  // 94a. Steady threshold 3×15m @ 92% FTP (integer % & decimal normalized identically)
  const steadyInt = compileWorkoutFromStructuredSpec({
    date: '2027-01-02',
    focus: 'threshold',
    durationMin: 75,
    title: '持续阈值 3×15分钟',
    athleteFtp: ftp300,
    sets: [{ reps: 3, workSec: 900, restSec: 360, targetPctFtp: 92, category: 'threshold', style: 'steady', placement: 'mid' }],
  });
  const steadyDec = compileWorkoutFromStructuredSpec({
    date: '2027-01-02',
    focus: 'threshold',
    durationMin: 75,
    title: '持续阈值 3×15分钟',
    athleteFtp: ftp300,
    sets: [{ reps: 3, workSec: 900, restSec: 360, targetPctFtp: 0.92, category: 'threshold', style: 'steady', placement: 'mid' }],
  });
  assert.equal(steadyInt.workout.duration_seconds, 75 * 60);
  assert.equal(steadyInt.receipt.totalDurationMin, 75);
  assert.equal(steadyInt.receipt.setsSummary.length, 1);
  assert.equal(steadyInt.receipt.setsSummary[0].targetPctFtp, 92);
  assert.equal(steadyInt.receipt.setsSummary[0].targetWatts, 276);
  assert.equal(steadyInt.receipt.setsSummary[0].restSec, 360);
  assert.equal(steadyDec.receipt.setsSummary[0].targetWatts, 276);
  const steadyWorkBlocks = expandBlocks(steadyInt.workout.blocks).filter(
    (b) => b.type === 'SteadyState' && (b.power ?? 0) >= 0.85
  );
  assert.equal(steadyWorkBlocks.length, 3);
  assert.ok(steadyWorkBlocks.every((b) => b.duration === 900 && b.power === 0.92));

  // 94b. Over-Under 5×10m (2m @ 103% + 1m @ 92% × 3 + 1m @ 92% = 600s/rep) + ICU payload parity
  const ou = compileWorkoutFromStructuredSpec({
    date: '2026-12-31',
    focus: 'threshold',
    durationMin: 90,
    title: '阈值过欠 5×10分钟',
    athleteFtp: ftp300,
    sets: [
      {
        reps: 5,
        workSec: 600,
        restSec: 240,
        category: 'threshold',
        style: 'over_under',
        overSec: 120,
        underSec: 60,
        overPctFtp: 103,
        underPctFtp: 92,
        placement: 'mid',
      },
    ],
  });
  assert.equal(ou.workout.duration_seconds, 90 * 60);
  const ouExpanded = expandBlocks(ou.workout.blocks);
  const ouOvers = ouExpanded.filter((b) => b.power === 1.03 && b.duration === 120);
  const ouUnders = ouExpanded.filter((b) => b.power === 0.92 && b.duration === 60);
  assert.equal(ouOvers.length, 15, '5 reps × 3 cycles = 15 exact 2m@103% over blocks');
  assert.equal(ouUnders.length, 20, '5 reps × (3 cycles + 1m closing) = 20 exact 1m@92% under blocks');
  assert.ok(ou.receipt.setsSummary[0].formula.includes('309W') && ou.receipt.setsSummary[0].formula.includes('276W'));
  const ouIcu = buildIcuWorkoutPayload(ou.workout, '2026-12-31');
  assert.equal(ouIcu.moving_time, 90 * 60);
  assert.equal(verifyIcuWorkoutReadback([ouIcu], ouIcu.name, ouIcu.moving_time).allStepsUsePctFtp, true);

  // 94c. Micro 40/20 3×8m @ 118% / 55%, rest 5m
  const micro = compileWorkoutFromStructuredSpec({
    date: '2027-01-01',
    focus: 'vo2max',
    durationMin: 60,
    title: '40/20 微间歇 3×8分钟',
    athleteFtp: ftp300,
    sets: [
      {
        reps: 3,
        workSec: 480,
        restSec: 300,
        category: 'vo2max',
        style: 'micro_40_20',
        onSec: 40,
        offSec: 20,
        onPctFtp: 118,
        offPctFtp: 55,
        placement: 'mid',
      },
    ],
  });
  assert.equal(micro.workout.duration_seconds, 60 * 60);
  const microExp = expandBlocks(micro.workout.blocks);
  const microBursts = microExp.filter((b) => b.duration === 40 && b.power === 1.18);
  const microFloats = microExp.filter((b) => b.duration === 20 && b.power === 0.55);
  assert.equal(microBursts.length, 24, '3×8m 40/20 must produce 24 exact 40s@118% bursts');
  assert.equal(microFloats.length, 24, '3×8m 40/20 must produce 24 exact 20s@55% floats');
  assert.equal(micro.receipt.setsSummary[0].targetWatts, 354);
  // preview_bars must alternate on/off properly (not grouped on,on,on...off,off,off)
  const firstBurstBarIdx = (micro.workout.preview_bars || []).findIndex((bar) => bar[0] === 40 && bar[1] === 1.18);
  assert.ok(firstBurstBarIdx >= 0);
  assert.equal(micro.workout.preview_bars![firstBurstBarIdx + 1][0], 20);

  // 94d. Sprint 8×30s @ 145%, rest 4m
  const sprint = compileWorkoutFromStructuredSpec({
    date: '2027-01-01',
    focus: 'sprint',
    durationMin: 60,
    title: '冲刺 8×30秒',
    athleteFtp: ftp300,
    sets: [{ reps: 8, workSec: 30, restSec: 240, targetPctFtp: 145, category: 'sprint', style: 'sprint', placement: 'mid' }],
  });
  assert.equal(sprint.workout.duration_seconds, 60 * 60);
  const sprintBursts = expandBlocks(sprint.workout.blocks).filter((b) => b.duration === 30 && b.power === 1.45);
  assert.equal(sprintBursts.length, 8);
  assert.equal(sprint.receipt.setsSummary[0].targetWatts, 435);
  assert.equal(sprint.receipt.setsSummary[0].restSec, 240);
  assert.equal(sprint.receipt.setsSummary[0].restPctFtp, 45, 'Sprint rest must stay <=45% FTP for full PCr/neural recovery');
  assert.equal(sprint.receipt.setsSummary[0].restWatts, 135);
  assert.equal(
    parseDailyCoachChatLlmOutput('<tool_call_abc><function=pick_workout_for_date></function></tool_call_abc>'),
    null,
    'Raw <tool_call> XML leak MUST be rejected instead of passed through as natural_text'
  );

  // 94e. Pure aerobic / recovery: 35m @ 52% & 180m @ 66% (ZERO intervals, ZERO overshoot!)
  const pureRec35 = compileWorkoutFromStructuredSpec({
    date: '2026-12-30',
    focus: 'recovery',
    durationMin: 35,
    title: '35分钟高踏频主动排酸',
    basePctFtp: 52,
    sets: [],
    athleteFtp: ftp300,
  });
  assert.equal(pureRec35.workout.duration_seconds, 35 * 60);
  assert.equal(isPureAerobicWorkout(pureRec35.workout), true);
  assert.ok(
    expandBlocks(pureRec35.workout.blocks).every((b) => Math.max(b.power ?? 0, b.powerHigh ?? 0, b.powerLow ?? 0) <= 0.52),
    '35m @ 52% recovery must NEVER spike to 63% or 67%'
  );
  assert.ok(pureRec35.receipt.baseZoneSummary?.includes('52% FTP (156W)'));

  const pureZ2_180 = compileWorkoutFromStructuredSpec({
    date: '2027-01-02',
    focus: 'endurance',
    durationMin: 180,
    title: '3小时纯 Z2 长距离有氧',
    basePctFtp: 66,
    sets: [],
    athleteFtp: ftp300,
  });
  assert.equal(pureZ2_180.workout.duration_seconds, 180 * 60);
  assert.equal(isPureAerobicWorkout(pureZ2_180.workout), true);
  assert.ok(
    expandBlocks(pureZ2_180.workout.blocks).every((b) => Math.max(b.power ?? 0, b.powerHigh ?? 0, b.powerLow ?? 0) <= 0.66),
    '180m @ 66% pure Z2 must stay steady at 66% without creeping to 70%'
  );

  // 94f. Three-set chain (WG8): 4h long ride + late 2×20m @ 95% + closing 6×30s @ 145%
  const chain = compileWorkoutFromStructuredSpec({
    date: '2027-01-02',
    focus: 'threshold',
    durationMin: 240,
    title: '4小时长骑 + 后程 2×20分钟阈值 + 收尾 6×30秒冲刺',
    basePctFtp: 66,
    athleteFtp: ftp300,
    sets: [
      { reps: 2, workSec: 1200, restSec: 300, targetPctFtp: 95, category: 'threshold', style: 'steady', placement: 'late', label: '后程阈值' },
      { reps: 6, workSec: 30, restSec: 180, targetPctFtp: 145, category: 'sprint', style: 'sprint', placement: 'late', label: '收尾冲刺' },
    ],
  });
  assert.equal(chain.workout.duration_seconds, 240 * 60);
  const chainExp = expandBlocks(chain.workout.blocks);
  let chainCursor = 0;
  let firstThrStart = -1;
  let firstSprStart = -1;
  let thrCount = 0;
  let sprCount = 0;
  for (const b of chainExp) {
    if (b.duration === 1200 && b.power === 0.95) {
      if (firstThrStart < 0) firstThrStart = chainCursor;
      thrCount++;
    }
    if (b.duration === 30 && b.power === 1.45) {
      if (firstSprStart < 0) firstSprStart = chainCursor;
      sprCount++;
    }
    chainCursor += b.duration;
  }
  assert.equal(thrCount, 2, 'WG8 must preserve exact 2×20m threshold (NEVER truncated to 2×5m)');
  assert.equal(sprCount, 6, 'WG8 must preserve exact 6×30s sprints');
  assert.ok(firstThrStart >= 240 * 60 * 0.6, `Late 2×20m must start in late portion, got ${firstThrStart}s`);
  assert.ok(firstSprStart > firstThrStart, 'Closing 6×30s sprints must follow late 2×20m threshold');
  assert.equal(chain.receipt.setsSummary.length, 2);

  // 94g. WG1 mid VO2 6×3m @ 108% + late Tempo 2×15m @ 90%
  const wg1 = compileWorkoutFromStructuredSpec({
    date: '2027-01-02',
    focus: 'vo2max',
    durationMin: 240,
    title: '4小时户外长距离：VO2 6×3分钟＋后程节奏2×15分钟',
    basePctFtp: 66,
    athleteFtp: ftp300,
    sets: [
      { reps: 6, workSec: 180, restSec: 180, targetPctFtp: 108, category: 'vo2max', style: 'steady', placement: 'mid', label: 'VO2' },
      { reps: 2, workSec: 900, restSec: 300, targetPctFtp: 90, category: 'tempo', style: 'steady', placement: 'late', label: '后程节奏' },
    ],
  });
  assert.equal(wg1.workout.duration_seconds, 240 * 60);
  const wg1Exp = expandBlocks(wg1.workout.blocks);
  const wg1Vo2 = wg1Exp.filter((b) => b.duration === 180 && b.power === 1.08);
  const wg1Tempo = wg1Exp.filter((b) => b.duration === 900 && b.power === 0.9);
  assert.equal(wg1Vo2.length, 6);
  assert.equal(wg1Tempo.length, 2, 'WG1 tempo @ 90% MUST compile to exact 0.90 (NOT hardcoded 0.81)');

  // 94h. End-to-end tool -> sanitize -> executeCoachCalendarOps -> startup healer lock + blocked-day set guard
  const specRt = createCalendarToolRuntime({
    todayYmd: '2026-12-30',
    scheduledWorkouts: [],
    activePlan: null,
    recentActivities: [
      { ...sampleActivity, id: 'load_d3', date: '2026-12-27', movingSec: 10800, tss: 139, countsAsQuality: false },
      { ...sampleActivity, id: 'load_d2', date: '2026-12-28', movingSec: 12600, tss: 202, countsAsQuality: true },
    ],
    athleteFtp: 300,
    locale: 'zh',
  });
  // Disguised high-intensity sets under focus="endurance" on a load-blocked day MUST be refused with exact recentLoad3d!
  const blockedDisguised: any = specRt.execute('schedule_workout', {
    date: '2026-12-30',
    focus: 'endurance',
    durationMin: 75,
    sets: [{ reps: 3, workSec: 900, targetPctFtp: 95, category: 'threshold' }],
  });
  assert.equal(blockedDisguised.ok, false, 'High-intensity sets disguised under endurance focus must be blocked');
  assert.equal(blockedDisguised.sum3dTss, 341);
  assert.ok(Array.isArray(blockedDisguised.recentLoad3d) && blockedDisguised.recentLoad3d.length === 2);

  // Valid structured call on open day compiles & flows untouched through sanitize -> execute -> healer
  const satReceipt: any = specRt.execute('schedule_workout', {
    date: '2027-01-02',
    focus: 'threshold',
    durationMin: 240,
    title: '4小时长骑 + 后程 2×20分钟阈值 + 收尾 6×30秒冲刺',
    basePctFtp: 66,
    sets: [
      { reps: 2, workSec: 1200, restSec: 300, targetPctFtp: 95, category: 'threshold', style: 'steady', placement: 'late' },
      { reps: 6, workSec: 30, restSec: 180, targetPctFtp: 145, category: 'sprint', style: 'sprint', placement: 'late' },
    ],
  });
  assert.equal(satReceipt.ok, true);
  assert.equal(satReceipt.totalDurationMin, 240);
  assert.equal(satReceipt.athleteFtpW, 300);
  assert.equal(satReceipt.setsSummary.length, 2);
  const sanitizedOps = sanitizeLlmCalendarOps(specRt.getProposedOps(), '2026-12-30', '周六长骑4小时后程2×20阈值收尾6×30秒冲刺');
  assert.equal(sanitizedOps.length, 1);
  assert.ok(sanitizedOps[0].compiledWorkout?.id.startsWith('coach_spec_'), 'sanitizeLlmCalendarOps must preserve compiledWorkout');
  const execSpec = executeCoachCalendarOps({
    ops: sanitizedOps,
    todayYmd: '2026-12-30',
    scheduledWorkouts: [],
    recentActivities: [],
    catalog: [],
    hydrateWorkout: (w) => w,
  });
  assert.equal(execSpec.nextScheduledWorkouts.length, 1);
  const savedItem = execSpec.nextScheduledWorkouts[0];
  assert.equal(savedItem.workout.id, sanitizedOps[0].compiledWorkout!.id, 'executeCoachCalendarOps must persist exact compiledWorkout');
  assert.equal(healScheduledWorkoutTitleBlockMismatch(savedItem).healed, false, 'Startup healer must NEVER overwrite coach_spec_* workout');

  // 94i. Strict Zero-Regex architectural guarantee on workoutCompiler.ts
  const compilerSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'server/coach/workoutCompiler.ts'),
    'utf-8'
  );
  assert.equal(compilerSrc.includes('new RegExp'), false, 'workoutCompiler.ts must have zero new RegExp');
  assert.equal(compilerSrc.includes('.match('), false, 'workoutCompiler.ts must have zero regex .match()');
  assert.equal(compilerSrc.includes('.test('), false, 'workoutCompiler.ts must have zero regex .test()');
}

// ───────────────────────────────────────────────────────────────────────────
// 95. Step 2/3: WeeklyTrainingBudget + HARD_VETO vs SOFT_CAUTION + All-Waveform Duration Precision
// ───────────────────────────────────────────────────────────────────────────
{
  const weekToday = '2026-12-31'; // Thursday (Week: Mon 2026-12-28 .. Sun 2027-01-03)

  // Build 6 prior weeks (~500 TSS/week) so personal typicalWeeklyTss anchors cleanly
  const priorHistory: ActivityRecord[] = [];
  for (let wk = 1; wk <= 6; wk++) {
    const mon = shiftYmdUtc('2026-12-28', -wk * 7);
    for (const offset of [1, 3, 5, 6]) {
      const d = shiftYmdUtc(mon, offset);
      const isLong = offset >= 5;
      priorHistory.push({
        ...sampleActivity,
        id: `hist_${wk}_${offset}`,
        date: d,
        movingSec: isLong ? 10800 : 5400,
        tss: isLong ? 170 : 80,
        intensityFactor: offset === 1 ? 0.87 : 0.67,
        countsAsQuality: offset === 1,
        stimulusClass: offset === 1 ? 'tempo_threshold' : 'endurance',
      });
    }
  }
  const bp95 = buildPersonalWeekHabitBlueprint({ todayYmd: weekToday, activities: priorHistory });

  // 95a-1. Quality quota progression: 0/2 -> 1/2 -> 2/2 + midweek 200 TSS group-ride spike rebalance
  const budget0 = computeWeeklyTrainingBudget({
    todayYmd: weekToday,
    activities: priorHistory,
    scheduledWorkouts: [],
    activePlan: null,
    strengthActivities: [{ id: 'str_1', date: '2026-12-30', name: '下肢力量', focus: 'lower_body', durationMin: 40, rpe: 7, source: 'chat' }],
    blueprint: bp95,
    ftp: 300,
  });
  assert.equal(budget0.weekStartYmd, '2026-12-28');
  assert.equal(budget0.weekEndYmd, '2027-01-03');
  assert.equal(budget0.targetSource, 'personal_history');
  assert.equal(budget0.targetWeeklyTss, 500);
  assert.equal(budget0.completedTss, 0);
  assert.equal(budget0.qualityQuota.maxQualityPerWeek, 2);
  assert.equal(budget0.qualityQuota.completedQualityCount, 0);
  assert.equal(budget0.qualityQuota.remainingQualitySlots, 2);
  assert.equal(budget0.qualityQuota.status, 'open');
  assert.equal(budget0.completedStrengthCount, 1);

  const tueQuality: ActivityRecord = {
    ...sampleActivity,
    id: 'w95_tue_q1',
    date: '2026-12-29',
    name: '周二持续阈值 3×15m',
    movingSec: 5400,
    tss: 112,
    intensityFactor: 0.88,
    countsAsQuality: true,
    stimulusClass: 'tempo_threshold',
  };
  const satPlannedLong: ScheduledWorkoutItem = {
    id: 'w95_sat_long',
    date: '2027-01-02',
    source: 'today_coach',
    status: 'planned',
    workoutId: 'w95_sat_z2',
    title: '3小时长距离有氧耐力',
    workout: buildPureSteadyZ2Workout({ durationMin: 180, locale: 'zh' }),
    createdAt: '2026-12-28',
  };
  const budget1 = computeWeeklyTrainingBudget({
    todayYmd: weekToday,
    activities: [tueQuality, ...priorHistory],
    scheduledWorkouts: [satPlannedLong],
    activePlan: null,
    blueprint: bp95,
    ftp: 300,
  });
  assert.equal(budget1.qualityQuota.completedQualityCount, 1);
  assert.equal(budget1.qualityQuota.remainingQualitySlots, 1);
  assert.equal(budget1.completedTss, 112);
  assert.ok(budget1.plannedRemainingTss > 100);
  assert.equal(budget1.longRideAnchor.hasAnchor, true);
  assert.equal(budget1.longRideAnchor.anchorDate, '2027-01-02');
  assert.equal(budget1.longRideAnchor.status, 'planned');
  assert.equal(budget1.longRideAnchor.shouldRebalanceToAerobic, false);

  const thuGroupBlast: ActivityRecord = {
    ...sampleActivity,
    id: 'w95_thu_blast',
    date: '2026-12-31',
    name: '周四户外团练拉爆',
    movingSec: 9600,
    tss: 215,
    intensityFactor: 0.86,
    countsAsQuality: true,
    stimulusClass: 'mixed_quality',
  };
  const wedZ2: ActivityRecord = {
    ...sampleActivity,
    id: 'w95_wed_z2',
    date: '2026-12-30',
    name: '周三稳态有氧',
    movingSec: 5400,
    tss: 118,
    intensityFactor: 0.68,
    countsAsQuality: false,
    stimulusClass: 'endurance',
  };
  const budget2 = computeWeeklyTrainingBudget({
    todayYmd: '2027-01-01',
    activities: [thuGroupBlast, wedZ2, tueQuality, ...priorHistory],
    scheduledWorkouts: [satPlannedLong],
    activePlan: null,
    blueprint: bp95,
    ftp: 300,
  });
  assert.equal(budget2.completedTss, 445);
  assert.equal(budget2.qualityQuota.completedQualityCount, 2);
  assert.equal(budget2.qualityQuota.remainingQualitySlots, 0);
  assert.equal(budget2.qualityQuota.status, 'completed_full');
  assert.equal(budget2.hasUnplannedLoadSpike, true);
  assert.equal(budget2.longRideAnchor.shouldRebalanceToAerobic, true);
  assert.ok(
    budget2.rebalanceHintZh.includes('2/2') && budget2.rebalanceHintZh.includes('纯有氧'),
    `Quota-full rebalance hint must advise aerobic base: ${budget2.rebalanceHintZh}`
  );

  // Rest/deload week caps quality quota at 0 and scales weekly TSS down
  const budgetRest = computeWeeklyTrainingBudget({
    todayYmd: weekToday,
    activities: priorHistory,
    scheduledWorkouts: [],
    activePlan: null,
    blueprint: bp95,
    ftp: 300,
    isRestPeriod: true,
  });
  assert.equal(budgetRest.isDeloadOrRestWeek, true);
  assert.equal(budgetRest.qualityQuota.maxQualityPerWeek, 0);
  assert.ok(budgetRest.targetWeeklyTss < budget0.targetWeeklyTss);

  // Context compiler wires WeeklyTrainingBudget into daily_chat / today_adjust / plan_revise only
  const ctxDaily95 = compileCoachContext({
    surface: 'daily_chat',
    todayYmd: '2027-01-01',
    ftp: 300,
    weightKg: 75,
    activities: [thuGroupBlast, wedZ2, tueQuality, ...priorHistory],
    scheduledWorkouts: [satPlannedLong],
    blueprint: bp95,
    locale: 'zh',
  });
  assert.equal(ctxDaily95.weeklyBudget.qualityQuota.completedQualityCount, 2);
  assert.ok(ctxDaily95.promptBriefZh.includes('【本周训练配额账本'));
  assert.ok(ctxDaily95.promptBriefEn.includes('[Weekly Training Budget'));

  const ctxReview95 = compileCoachContext({
    surface: 'ride_review',
    todayYmd: '2027-01-01',
    ftp: 300,
    weightKg: 75,
    activities: [thuGroupBlast, ...priorHistory],
    locale: 'zh',
  });
  assert.equal(ctxReview95.promptBriefZh.includes('【本周训练配额账本'), false);

  // Calendar tools return weeklyBudget in both get_calendar_day & list_calendar_days
  const budgetToolRt = createCalendarToolRuntime({
    todayYmd: '2027-01-01',
    scheduledWorkouts: [satPlannedLong],
    recentActivities: [thuGroupBlast, wedZ2, tueQuality, ...priorHistory],
    blueprint: bp95,
    athleteFtp: 300,
    locale: 'zh',
  });
  const dayWithBudget: any = budgetToolRt.execute('get_calendar_day', { date: '2027-01-02' });
  assert.equal(dayWithBudget.ok, true);
  assert.equal(dayWithBudget.weeklyBudget.qualityQuota.completedQualityCount, 2);
  const listWithBudget: any = budgetToolRt.execute('list_calendar_days', { startDate: '2027-01-01', days: 3 });
  assert.equal(listWithBudget.ok, true);
  assert.equal(listWithBudget.weeklyBudget.completedTss, 445);

  // Zero-regex guarantee on weeklyBudget.ts
  const budgetSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'server/coach/brain/weeklyBudget.ts'),
    'utf-8'
  );
  assert.equal(budgetSrc.includes('new RegExp'), false, 'weeklyBudget.ts must have zero new RegExp');
  assert.equal(budgetSrc.includes('.match('), false, 'weeklyBudget.ts must have zero regex .match()');
  assert.equal(budgetSrc.includes('.test('), false, 'weeklyBudget.ts must have zero regex .test()');
  assert.ok(formatWeeklyBudgetForPrompt(budget2, 'zh').includes('445/500 TSS'));

  // 95b. Two-tier Risk Control: HARD_VETO vs SOFT_CAUTION
  const normalWellness95: WellnessSnapshot[] = Array.from({ length: 10 }, (_, idx) => ({
    date: shiftYmdUtc('2026-12-30', -9 + idx),
    hrv: 86,
    restingHr: 42,
    sleepHours: 7.2,
    sleepScore: 84,
    ctl: 92,
    atl: 110, // TSB = -18!
  }));

  // Veteran CTL 92 + TSB -18 + normal HRV/RHR/sleep + >=48h spacing + light 3d TSS -> SOFT_CAUTION (ALLOWED!)
  const veteranLightRecent: ActivityRecord[] = [
    { ...sampleActivity, id: 'vet_q_old', date: '2026-12-27', name: '周日持续阈值', movingSec: 4500, tss: 98, intensityFactor: 0.88, countsAsQuality: true, stimulusClass: 'tempo_threshold' },
    { ...sampleActivity, id: 'vet_z2_yest', date: '2026-12-29', name: '周二轻松有氧 Z2', movingSec: 3600, tss: 45, intensityFactor: 0.65, countsAsQuality: false, stimulusClass: 'endurance' },
  ];
  const vetElig = evaluateDayIntensityEligibility({
    targetDateYmd: '2026-12-30',
    todayYmd: '2026-12-30',
    activities: veteranLightRecent,
    ctl: 92,
    tsb: -18,
    wellnessRecent: normalWellness95,
  });
  assert.equal(vetElig.allowHighIntensity, true, 'Veteran CTL 92 + TSB -18 + normal HRV must NOT be hard-vetoed');
  assert.equal(vetElig.eligibilityTier, 'SOFT_CAUTION');
  assert.equal(vetElig.enforcementLevel, 'SOFT_CAUTION');
  assert.ok(Boolean(vetElig.softCautionGuidanceZh && vetElig.softCautionGuidanceZh.includes('15–20')));

  const vetRt = createCalendarToolRuntime({
    todayYmd: '2026-12-30',
    scheduledWorkouts: [],
    activePlan: null,
    recentActivities: veteranLightRecent,
    wellnessRecent: normalWellness95,
    athleteFtp: 300,
    ctl: 92,
    tsb: -18,
    locale: 'zh',
  });
  const vetSched: any = vetRt.execute('schedule_workout', {
    date: '2026-12-30',
    focus: 'threshold',
    durationMin: 75,
    title: '微调阈值 3×12分钟',
    sets: [{ reps: 3, workSec: 720, restSec: 240, targetPctFtp: 95, category: 'threshold', style: 'steady', placement: 'mid' }],
  });
  assert.equal(vetSched.ok, true, 'SOFT_CAUTION day MUST allow schedule_workout');
  assert.equal(vetSched.eligibilityTier, 'SOFT_CAUTION');
  assert.ok(typeof vetSched.softCautionGuidance === 'string' && vetSched.softCautionGuidance.includes('5%'));
  assert.equal(vetRt.getProposedOps().length, 1);

  // executeCoachCalendarOps MUST preserve SOFT_CAUTION threshold session (no silent downgrade!)
  const vetExec = executeCoachCalendarOps({
    ops: vetRt.getProposedOps(),
    todayYmd: '2026-12-30',
    scheduledWorkouts: [],
    recentActivities: veteranLightRecent,
    catalog: [],
    hydrateWorkout: (w) => w,
    ctl: 92,
    tsb: -18,
    wellnessRecent: normalWellness95,
  });
  assert.equal(vetExec.nextScheduledWorkouts.length, 1);
  assert.equal(vetExec.nextScheduledWorkouts[0].workout.category, 'threshold');

  // HARD_VETO 1: WG9 consecutive 3d 341 TSS cap STILL hard-blocks even for CTL 92 veteran!
  const wg9Elig = evaluateDayIntensityEligibility({
    targetDateYmd: '2026-12-30',
    todayYmd: '2026-12-30',
    activities: [
      { ...sampleActivity, id: 'wg9_1', date: '2026-12-27', movingSec: 10800, tss: 139, countsAsQuality: false },
      { ...sampleActivity, id: 'wg9_2', date: '2026-12-28', movingSec: 12600, tss: 202, countsAsQuality: true },
    ],
    ctl: 92,
    tsb: -18,
    wellnessRecent: normalWellness95,
  });
  assert.equal(wg9Elig.allowHighIntensity, false);
  assert.equal(wg9Elig.eligibilityTier, 'HARD_VETO');
  assert.equal(wg9Elig.reason, 'consecutive_3d_block_cap');

  // HARD_VETO 2: Severe sleep crash (<4.5h) -> HARD_VETO
  const crashWellness = [
    ...normalWellness95.slice(0, -1),
    { date: '2026-12-30', hrv: 70, restingHr: 48, sleepHours: 4.1, sleepScore: 48, ctl: 92, atl: 100 },
  ];
  const sleepCrashElig = evaluateDayIntensityEligibility({
    targetDateYmd: '2026-12-30',
    todayYmd: '2026-12-30',
    activities: veteranLightRecent,
    ctl: 92,
    tsb: -8,
    wellnessRecent: crashWellness,
  });
  assert.equal(sleepCrashElig.allowHighIntensity, false);
  assert.equal(sleepCrashElig.eligibilityTier, 'HARD_VETO');
  assert.equal(sleepCrashElig.reason, 'severe_sleep_or_wellness_redline');

  // HARD_VETO 3: Arbitration classifies pre-test single-leg, DOMS, severe sleep, and glycogen as HARD_VETO vs veteran TSB -18 as SOFT_CAUTION
  const vetDossier = buildAthleteDossier({
    activities: veteranLightRecent,
    wellnessRecent: normalWellness95,
    ftp: 300,
    weightKg: 75,
    todayYmd: '2026-12-30',
  });
  const vetArb = evaluateGlobalArbitration({
    todayYmd: '2026-12-30',
    userText: '今天想练一节阈值课',
    dossier: vetDossier,
  });
  assert.equal(vetArb.hardVetoHighIntensity, false);
  assert.equal(vetArb.softCautionActive, true);
  assert.ok(vetArb.constraints.some((c) => c.enforcementLevel === 'SOFT_CAUTION'));

  const domsArb = evaluateGlobalArbitration({
    todayYmd: '2026-12-30',
    userText: '昨天练深蹲今天大腿好酸，今晚间歇还骑吗？',
    dossier: vetDossier,
  });
  assert.equal(domsArb.hardVetoHighIntensity, true);
  assert.ok(domsArb.constraints.some((c) => c.code === 'LOWER_BODY_DOMS_PROTOCOL' && c.enforcementLevel === 'HARD_VETO'));

  const preTestArb = evaluateGlobalArbitration({
    todayYmd: '2026-12-30',
    userText: '下周要测FTP，周日能加练保加利亚分腿蹲吗？',
    dossier: vetDossier,
  });
  assert.ok(
    preTestArb.constraints.some(
      (c) => c.code === 'PRE_TEST_SINGLE_LEG_ECCENTRIC_BAN' && c.enforcementLevel === 'HARD_VETO'
    )
  );

  // 95c. All-waveform exact duration verification (`sum(expandBlocks(blocks).duration) === totalDurationMin * 60`, 0s drift!)
  const allWaveformSpecs: Array<{ label: string; spec: Parameters<typeof compileWorkoutFromStructuredSpec>[0] }> = [
    {
      label: 'steady_3x15',
      spec: { focus: 'threshold', durationMin: 75, athleteFtp: 300, sets: [{ reps: 3, workSec: 900, restSec: 360, targetPctFtp: 95, category: 'threshold', style: 'steady', placement: 'mid' }] },
    },
    {
      label: 'over_under_5x10',
      spec: { focus: 'threshold', durationMin: 90, athleteFtp: 300, sets: [{ reps: 5, workSec: 600, restSec: 240, category: 'threshold', style: 'over_under', overSec: 120, underSec: 60, overPctFtp: 103, underPctFtp: 92, placement: 'mid' }] },
    },
    {
      label: 'over_under_degenerate_cycle_guard_5x10',
      spec: { focus: 'threshold', durationMin: 90, athleteFtp: 300, sets: [{ reps: 5, workSec: 600, restSec: 300, category: 'threshold', style: 'over_under', overSec: 120, underSec: 360, overPctFtp: 103, underPctFtp: 90, placement: 'mid' }] },
    },
    {
      label: 'micro_40_20_60m',
      spec: { focus: 'vo2max', durationMin: 60, athleteFtp: 300, sets: [{ reps: 3, workSec: 480, restSec: 300, category: 'vo2max', style: 'micro_40_20', onSec: 40, offSec: 20, onPctFtp: 118, offPctFtp: 55, placement: 'mid' }] },
    },
    {
      label: 'micro_40_20_90m',
      spec: { focus: 'vo2max', durationMin: 90, athleteFtp: 300, sets: [{ reps: 3, workSec: 480, restSec: 300, category: 'vo2max', style: 'micro_40_20', onSec: 40, offSec: 20, onPctFtp: 118, offPctFtp: 55, placement: 'mid' }] },
    },
    {
      label: 'micro_40_20_odd_490s',
      spec: { focus: 'vo2max', durationMin: 60, athleteFtp: 300, sets: [{ reps: 3, workSec: 490, restSec: 300, category: 'vo2max', style: 'micro_40_20', onSec: 40, offSec: 20, onPctFtp: 118, offPctFtp: 55, placement: 'mid' }] },
    },
    {
      label: 'micro_40_20_short_90s',
      spec: { focus: 'vo2max', durationMin: 40, athleteFtp: 300, sets: [{ reps: 3, workSec: 90, restSec: 180, category: 'vo2max', style: 'micro_40_20', onSec: 40, offSec: 20, onPctFtp: 118, offPctFtp: 55, placement: 'mid' }] },
    },
    {
      label: 'micro_30_15_65m',
      spec: { focus: 'vo2max', durationMin: 65, athleteFtp: 300, sets: [{ reps: 3, workSec: 540, restSec: 300, category: 'vo2max', style: 'micro_30_15', onSec: 30, offSec: 15, onPctFtp: 120, offPctFtp: 55, placement: 'mid' }] },
    },
    {
      label: 'sprint_8x30s',
      spec: { focus: 'sprint', durationMin: 60, athleteFtp: 300, sets: [{ reps: 8, workSec: 30, restSec: 240, targetPctFtp: 145, category: 'sprint', style: 'sprint', placement: 'mid' }] },
    },
    {
      label: 'pure_z1_35m',
      spec: { focus: 'recovery', durationMin: 35, basePctFtp: 52, sets: [], athleteFtp: 300 },
    },
    {
      label: 'pure_z2_180m',
      spec: { focus: 'endurance', durationMin: 180, basePctFtp: 66, sets: [], athleteFtp: 300 },
    },
    {
      label: 'three_bucket_chain_tight',
      spec: {
        focus: 'threshold',
        durationMin: 60,
        athleteFtp: 300,
        sets: [
          { reps: 2, workSec: 300, restSec: 180, category: 'tempo', placement: 'early' },
          { reps: 2, workSec: 480, restSec: 180, category: 'threshold', placement: 'mid' },
          { reps: 4, workSec: 30, restSec: 120, category: 'sprint', style: 'sprint', placement: 'late' },
        ],
      },
    },
  ];
  for (const item of allWaveformSpecs) {
    const compiled = compileWorkoutFromStructuredSpec(item.spec);
    const expandedSumSec = expandBlocks(compiled.workout.blocks).reduce((s, b) => s + b.duration, 0);
    assert.equal(
      expandedSumSec,
      compiled.workout.duration_seconds,
      `${item.label}: expanded blocks sum (${expandedSumSec}s) must equal workout.duration_seconds (${compiled.workout.duration_seconds}s)`
    );
    assert.equal(
      expandedSumSec,
      compiled.receipt.totalDurationMin * 60,
      `${item.label}: expanded blocks sum (${expandedSumSec}s) must equal receipt.totalDurationMin*60 (${compiled.receipt.totalDurationMin * 60}s)`
    );
    const lastPhase = compiled.receipt.phaseTimeline[compiled.receipt.phaseTimeline.length - 1] || '';
    assert.ok(
      lastPhase.includes(`-${compiled.receipt.totalDurationMin}m `),
      `${item.label}: phaseTimeline end must match totalDurationMin (${compiled.receipt.totalDurationMin}m), got "${lastPhase}"`
    );
    if (item.label === 'over_under_degenerate_cycle_guard_5x10') {
      const ouExp = expandBlocks(compiled.workout.blocks);
      const overs = ouExp.filter((b) => (b.power ?? 0) >= 1.0);
      const unders = ouExp.filter((b) => (b.power ?? 0) >= 0.85 && (b.power ?? 0) <= 0.96);
      assert.ok(overs.length >= 10 && unders.length >= 10, `Degenerate over_under cycle must auto-normalize to >=2 alternating cycles/rep (got over=${overs.length}, under=${unders.length})`);
      for (let bi = 1; bi < ouExp.length; bi++) {
        assert.ok(
          !((ouExp[bi - 1].power ?? 0) >= 1.0 && (ouExp[bi].power ?? 0) >= 1.0),
          'Over-under must NEVER emit two consecutive over blocks back-to-back'
        );
      }
    }
  }
}

// =========================================================================
// 96. Step 3/3: Thin-Brain Function Action Tools + Backward-Compat Dedup
//     + POST /api/coach/chat/feedback Persistence & Flywheel Logging
// =========================================================================
{
  // 96a. Tool schema completeness & zero-regex guarantee
  assert.equal(COACH_ACTION_TOOLS.length, 7);
  const actionToolNames = COACH_ACTION_TOOLS.map((t) => t.function.name).sort();
  assert.deepEqual(actionToolNames, [
    'log_cross_sport_session',
    'log_meal_entry',
    'log_micronutrients',
    'log_strength_session',
    'manage_supplement_reminder',
    'save_custom_food_combo',
    'update_athlete_metrics',
  ]);
  const actionToolSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'server/coach/tools/coachActionTools.ts'),
    'utf-8'
  );
  assert.equal(actionToolSrc.includes('new RegExp'), false, 'coachActionTools.ts must have zero new RegExp');
  assert.equal(actionToolSrc.includes('.match('), false, 'coachActionTools.ts must have zero regex .match()');
  assert.equal(actionToolSrc.includes('.test('), false, 'coachActionTools.ts must have zero regex .test()');

  // 96b. log_meal_entry new meal + exact computed totals + same-slot dedup merge
  const actRt = createCoachActionToolRuntime({
    defaultSlot: 'lunch',
    defaultRawText: '牛肉面加卤蛋',
    weightKg: 70,
    locale: 'zh',
  });
  const mealRes1: any = actRt.execute('log_meal_entry', {
    slot: 'lunch',
    rawText: '牛肉面 + 卤蛋',
    items: [
      { name: '牛肉面', portion: '1碗', kcal: 520, carbG: 65, proteinG: 24, fatG: 16 },
      { name: '卤蛋', portion: '1个', kcal: 78, carbG: 1, proteinG: 7, fatG: 5 },
    ],
    note: '碳蛋均衡',
  });
  assert.equal(mealRes1.ok, true);
  assert.equal(mealRes1.totalKcal, 598);
  assert.equal(mealRes1.totalCarbG, 66);
  assert.equal(mealRes1.totalProteinG, 31);
  assert.equal(mealRes1.totalFatG, 21);
  assert.equal(mealRes1.amendLastMeal, false);

  // Calling again with 1 duplicate item + 1 new item merges & deduplicates cleanly
  const mealRes2: any = actRt.execute('log_meal_entry', {
    slot: 'lunch',
    rawText: '卤蛋 + 冰美式',
    items: [
      { name: '卤蛋', portion: '1个', kcal: 78, carbG: 1, proteinG: 7, fatG: 5 },
      { name: '香蕉', portion: '1根', kcal: 105, carbG: 27, proteinG: 1, fatG: 0 },
    ],
  });
  assert.equal(mealRes2.ok, true);
  assert.equal(mealRes2.itemCount, 3);
  assert.equal(mealRes2.totalKcal, 703);

  // 96c. log_meal_entry with amendLastMeal: true replaces in-place
  const amendRt = createCoachActionToolRuntime({
    defaultSlot: 'ride_fuel',
    weightKg: 70,
    locale: 'zh',
  });
  const amendRes: any = amendRt.execute('log_meal_entry', {
    slot: 'ride_fuel',
    rawText: '2根Win黑胶(45g碳水)',
    items: [{ name: 'Win黑胶', portion: '2根', kcal: 360, carbG: 90, proteinG: 0, fatG: 0 }],
    amendLastMeal: true,
  });
  assert.equal(amendRes.ok, true);
  assert.equal(amendRes.action, 'amend_last_meal');
  assert.equal(amendRes.amendLastMeal, true);
  assert.equal(amendRes.totalKcal, 360);
  assert.equal(amendRes.totalCarbG, 90);
  assert.equal(amendRt.getAmendLastMeal(), true);
  assert.equal(amendRt.getMealLog()?.items.length, 1);

  // 96d. log_strength_session, log_micronutrients, save_custom_food_combo, manage_supplement_reminder
  const strRes: any = actRt.execute('log_strength_session', {
    focus: 'lower_body',
    durationMin: 40,
    name: '深蹲+保加利亚分腿蹲',
    feel: 'sore',
    rpe: 8,
    day: 'today',
  });
  assert.equal(strRes.ok, true);
  assert.equal(strRes.session.focus, 'lower_body');
  assert.equal(strRes.estimatedBonusKcal, 200);
  assert.equal(strRes.estimatedBonusProteinG, 14);

  const microRes: any = actRt.execute('log_micronutrients', {
    entries: [
      { key: 'magnesium', amountText: '300mg', day: 'today' },
      { key: 'creatine', amountText: '5g', day: 'today' },
    ],
  });
  assert.equal(microRes.ok, true);
  assert.equal(microRes.count, 2);

  const comboRes: any = actRt.execute('save_custom_food_combo', {
    name: '早间固定补剂',
    unit: '套',
    kcal: 20,
    carbG: 0,
    proteinG: 0,
    fatG: 2,
    linkedMicronutrients: [{ key: 'iron', amountText: '1粒' }, { key: 'vitamin_d', amountText: '2000IU' }],
  });
  assert.equal(comboRes.ok, true);
  assert.equal(comboRes.saved.name, '早间固定补剂');
  assert.equal(comboRes.saved.linkedMicronutrients.length, 2);

  const remRes: any = actRt.execute('manage_supplement_reminder', {
    ops: [
      { action: 'set', key: 'magnesium', timing: 'evening' },
      { action: 'cancel', key: 'creatine', timing: 'any' },
    ],
  });
  assert.equal(remRes.ok, true);
  assert.equal(remRes.count, 2);

  // 96e. Backward-compatible tool-first merge + automatic dedup with legacy JSON fields
  const mergedWithBoth = mergeCoachActionOutputs({
    runtime: actRt,
    jsonMealLog: {
      slot: 'lunch',
      rawText: 'legacy duplicate meal',
      items: [{ name: '旧格式重复项', portion: '1份', kcal: 999, carbG: 100, proteinG: 50, fatG: 20 }],
      note: '',
    },
    jsonAmendLastMeal: false,
    jsonStrengthLog: { focus: 'upper_core', durationMin: 20, name: 'Legacy Core', feel: 'easy', rpe: 5, day: 'today' },
    jsonMicronutrientLogs: [
      { key: 'magnesium', amountText: '100mg', day: 'today' }, // collides with tool -> tool wins
      { key: 'sodium', amountText: '500mg', day: 'today' }, // unique legacy -> kept
    ],
    jsonSaveCustomFood: { name: 'Legacy Combo', unit: '份', kcal: 10, linkedMicronutrients: [] },
    jsonReminderOps: [
      { action: 'cancel', key: 'magnesium', timing: 'morning' }, // collides with tool -> tool wins
      { action: 'set', key: 'iron', timing: 'morning' }, // unique legacy -> kept
    ],
  });
  assert.equal(mergedWithBoth.mealLog?.items.length, 3, 'Tool meal must take precedence without duplicating JSON meal');
  assert.equal(mergedWithBoth.strengthLog?.focus, 'lower_body', 'Tool strength must take precedence over JSON');
  assert.equal(mergedWithBoth.saveCustomFood?.name, '早间固定补剂', 'Tool custom food must take precedence');
  assert.equal(mergedWithBoth.micronutrientLogs.length, 3, 'Micronutrients must dedupe overlapping keys & keep non-overlapping');
  assert.equal(
    mergedWithBoth.micronutrientLogs.find((m) => m.key === 'magnesium')?.amountText,
    '300mg',
    'Tool micronutrient dose must beat legacy JSON dose on same key'
  );
  assert.equal(mergedWithBoth.reminderOps.length, 3);
  assert.equal(
    mergedWithBoth.reminderOps.find((r) => r.key === 'magnesium')?.action,
    'set',
    'Tool reminder op must beat legacy JSON op on same key'
  );

  // Pure legacy JSON path (when model invokes zero action tools) still works 100%
  const emptyActRt = createCoachActionToolRuntime({ defaultSlot: 'dinner', locale: 'zh' });
  const mergedLegacyOnly = mergeCoachActionOutputs({
    runtime: emptyActRt,
    jsonMealLog: {
      slot: 'dinner',
      rawText: '鸡胸肉沙拉',
      items: [{ name: '鸡胸肉沙拉', portion: '1份', kcal: 420, carbG: 28, proteinG: 42, fatG: 14 }],
      note: '高蛋白',
    },
    jsonAmendLastMeal: true,
    jsonStrengthLog: { focus: 'upper_core', durationMin: 25, name: '核心训练', feel: 'easy', rpe: 6, day: 'today' },
    jsonMicronutrientLogs: [{ key: 'iron', amountText: '1粒', day: 'today' }],
    jsonSaveCustomFood: { name: '晚餐沙拉', unit: '份', kcal: 420, linkedMicronutrients: [] },
    jsonReminderOps: [{ action: 'set', key: 'iron', timing: 'morning' }],
  });
  assert.equal(mergedLegacyOnly.mealLog?.items[0].kcal, 420);
  assert.equal(mergedLegacyOnly.amendLastMeal, true);
  assert.equal(mergedLegacyOnly.strengthLog?.durationMin, 25);
  assert.equal(mergedLegacyOnly.micronutrientLogs.length, 1);
  assert.equal(mergedLegacyOnly.saveCustomFood?.name, '晚餐沙拉');
  assert.equal(mergedLegacyOnly.reminderOps.length, 1);

  // 96f. POST /api/coach/chat/feedback persistence + anonymous flywheel write + PII redaction
  const prevDir96 = process.env.DATA_DIR;
  const fbDir96 = path.join(tmpDir, 'step3-feedback-96');
  process.env.DATA_DIR = fbDir96;
  resetMultiUserDbCache();
  try {
    const fbUser = createUserAccount({
      account: 'coach_fb_tester@example.com',
      accountKind: 'email',
      nickname: '反馈测试车手',
    });
    const fbUid = fbUser.id;
    const fbDate = '2027-01-01';
    const fbState = getUserState(fbUid);
    fbState.coachChat = {
      date: fbDate,
      turnsUsedToday: 1,
      messages: [
        {
          id: 'cc_u_fb_1',
          role: 'user',
          content: '我明天还能顶阈值吗？联系邮箱 rider@secret.com 手机 13800138000',
          createdAt: '2027-01-01T08:00:00.000Z',
        },
        {
          id: 'cc_a_fb_1',
          role: 'assistant',
          content: '昨天刚骑完高强度，明天建议改为 90 分钟纯 Z2 有氧。',
          createdAt: '2027-01-01T08:00:05.000Z',
          intent: 'plan_adjust',
        },
      ],
      historyByDate: {
        [fbDate]: [
          {
            id: 'cc_u_fb_1',
            role: 'user',
            content: '我明天还能顶阈值吗？联系邮箱 rider@secret.com 手机 13800138000',
            createdAt: '2027-01-01T08:00:00.000Z',
          },
          {
            id: 'cc_a_fb_1',
            role: 'assistant',
            content: '昨天刚骑完高强度，明天建议改为 90 分钟纯 Z2 有氧。',
            createdAt: '2027-01-01T08:00:05.000Z',
            intent: 'plan_adjust',
          },
        ],
      },
    };
    saveUserState(fbUid, fbState);

    // Test real HTTP handler `handleCoachChatRoutes` for POST /api/coach/chat/feedback
    const { Readable } = await import('node:stream');
    const invokeFeedbackHttp = async (payload: Record<string, unknown>) => {
      const reqStream: any = Readable.from([Buffer.from(JSON.stringify(payload), 'utf-8')]);
      reqStream.method = 'POST';
      reqStream.url = '/api/coach/chat/feedback';
      reqStream.headers = { 'content-type': 'application/json' };
      let statusCode = 0;
      let bodyStr = '';
      const resMock: any = {
        writableEnded: false,
        writeHead(code: number) {
          statusCode = code;
        },
        end(chunk?: string | Buffer) {
          if (chunk) bodyStr += chunk.toString();
          this.writableEnded = true;
        },
      };
      const handled = await handleCoachChatRoutes({
        req: reqStream,
        res: resMock,
        parsedUrl: new URL('http://localhost:3480/api/coach/chat/feedback'),
        pathname: '/api/coach/chat/feedback',
        allowOrigin: 'http://localhost:5173',
        authUser: fbUser,
        uid: fbUid,
        buildNutritionDashboardForDate: () => buildNutritionDashboardForUser(fbUid, fbDate, 0, 0, true),
      });
      return { handled, statusCode, json: JSON.parse(bodyStr || '{}') };
    };

    // Thumbs up
    const upResp = await invokeFeedbackHttp({
      messageId: 'cc_a_fb_1',
      rating: 'up',
      dateYmd: fbDate,
    });
    assert.equal(upResp.handled, true);
    assert.equal(upResp.statusCode, 200);
    assert.equal(upResp.json.ok, true);
    assert.equal(upResp.json.userFeedback.rating, 'up');

    // Thumbs down with structured reason
    const downResp = await invokeFeedbackHttp({
      messageId: 'cc_a_fb_1',
      rating: 'down',
      reason: 'schedule_mismatch',
      dateYmd: fbDate,
    });
    assert.equal(downResp.statusCode, 200);
    assert.equal(downResp.json.userFeedback.rating, 'down');
    assert.equal(downResp.json.userFeedback.reason, 'schedule_mismatch');

    // Verify persisted on CoachChatMessage in store
    const persistedFbMsg = getUserState(fbUid).coachChat?.messages.find((m) => m.id === 'cc_a_fb_1');
    assert.equal(persistedFbMsg?.userFeedback?.rating, 'down');
    assert.equal(persistedFbMsg?.userFeedback?.reason, 'schedule_mismatch');
    assert.ok(Boolean(persistedFbMsg?.userFeedback?.at));

    // Verify anonymized JSONL flywheel log + PII redaction
    const expectedUserHash = crypto.createHash('sha256').update(fbUid).digest('hex').slice(0, 12);
    const capturedFb = readCapturedCoachFeedbackCases(50).filter((r) => r.messageId === 'cc_a_fb_1');
    assert.equal(capturedFb.length, 2, 'Both up and down feedback records must be written to flywheel JSONL');
    const downRec = capturedFb.find((r) => r.rating === 'down');
    assert.ok(downRec, 'Thumbs-down flywheel record must exist');
    assert.equal(downRec?.signalKind, 'reply_thumbs_down');
    assert.equal(downRec?.reason, 'schedule_mismatch');
    assert.equal(downRec?.userHash, expectedUserHash);
    assert.equal(JSON.stringify(downRec).includes(fbUid), false, 'Raw userId must never appear in flywheel JSONL');
    assert.equal(JSON.stringify(downRec).includes('rider@secret.com'), false, 'Email must be redacted from flywheel summary');
    assert.equal(JSON.stringify(downRec).includes('13800138000'), false, 'Phone must be redacted from flywheel summary');
    assert.ok(downRec?.priorCoachReply?.includes('90 分钟纯 Z2'));

    const fbSummary = summarizeCoachFeedbackFlywheel();
    assert.ok(fbSummary.bySignalKind.reply_thumbs_up >= 1);
    assert.ok(fbSummary.bySignalKind.reply_thumbs_down >= 1);

    // Validation guards: invalid rating -> 400, missing message -> 404
    const badRating = applyCoachChatReplyFeedback({
      uid: fbUid,
      messageId: 'cc_a_fb_1',
      rating: 'maybe' as any,
      dateYmd: fbDate,
    });
    assert.equal(badRating.ok, false);
    assert.equal(badRating.status, 400);

    const missingMsg = applyCoachChatReplyFeedback({
      uid: fbUid,
      messageId: 'non_existent_msg',
      rating: 'up',
      dateYmd: fbDate,
    });
    assert.equal(missingMsg.ok, false);
    assert.equal(missingMsg.status, 404);
  } finally {
    resetMultiUserDbCache();
    if (prevDir96 === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = prevDir96;
  }
}

// 97. Semantic Food-Category Fuel Recognition (馒头/固态真食物) + Zero "根" Unit + Long-Z2 Snapping & Drink-Mix Timeline Dedup
{
  // (a) Auto-heals misclassified everyday food ("馒头" saved under default `isotonic_gel` -> `solid_bar` / real_solid_food)
  const rawPantry97 = sanitizeFuelPantry([
    { id: 'p_iso', name: '等渗胶', kind: 'isotonic_gel', carbG: 50, kcal: 200, sodiumMg: 110, caffeineMg: 0, inStock: true },
    { id: 'p_caf', name: '咖啡因胶', kind: 'caffeine_gel', carbG: 30, kcal: 120, sodiumMg: 100, caffeineMg: 75, inStock: true },
    { id: 'p_mix', name: '电解质碳水粉', kind: 'drink_mix', carbG: 40, kcal: 160, sodiumMg: 300, caffeineMg: 0, inStock: true },
    { id: 'p_hc', name: 'SiS Beta 双源胶', kind: 'high_carb_gel', carbG: 40, kcal: 160, sodiumMg: 50, caffeineMg: 0, inStock: true },
    { id: 'p_bun', name: '馒头', kind: 'isotonic_gel', carbG: 40, kcal: 160, sodiumMg: 0, caffeineMg: 0, inStock: true },
  ]);
  const healedBun = rawPantry97.find((p) => p.id === 'p_bun');
  assert.equal(healedBun?.kind, 'solid_bar', '馒头 saved under default isotonic_gel must self-heal to solid_bar');
  const bunProfile = inferFuelFoodProfile('馒头', 'isotonic_gel', 0);
  assert.equal(bunProfile.effectiveKind, 'solid_bar');
  assert.equal(bunProfile.isRealSolidFood, true);

  // (b) Unit labels never produce "根" for 馒头 or gels
  assert.equal(getFuelUnitLabel('solid_bar', 1, 'zh', '馒头'), '个');
  assert.equal(getFuelUnitLabel('isotonic_gel', 2, 'zh', 'SiS Beta 双源胶'), '条');
  assert.equal(getFuelUnitLabel('solid_bar', 1, 'zh', '碳水软糖'), '包');

  // (c) Local 4h calendar ride with 115m early Z2 + late VO2: 馒头 lands in early Z2 cruising (NOT 0' pre-interval or inside VO2), zero "根"
  const ride4h97: Workout = {
    id: 'cal_4h_97',
    name: '室内4h长距离耐力+后程VO2',
    description: '',
    category: 'vo2max',
    source: 'calendar',
    sportType: 'bike',
    tags: [],
    author: 'CyclingHub',
    duration_seconds: 14400,
    normalized_power_pct: 0.72,
    blocks: [
      { type: 'Warmup', duration: 900, powerLow: 0.5, powerHigh: 0.65 },
      { type: 'SteadyState', duration: 6900, power: 0.66 },
      { type: 'IntervalsT', repeat: 6, onDuration: 180, offDuration: 180, onPower: 1.13, offPower: 0.52 },
      { type: 'Cooldown', duration: 900, powerLow: 0.58, powerHigh: 0.45 },
    ],
    raw_zwo_file: '',
  };
  const local4h = buildLocalWorkoutFuelingPlan({
    workout: ride4h97,
    ftp: 210,
    weightKg: 50,
    pantry: rawPantry97,
    locale: 'zh',
  });
  assert.equal(local4h.packSummary.includes('根'), false, `packSummary must NEVER contain "根": ${local4h.packSummary}`);
  assert.ok(local4h.packSummary.includes('馒头 ×1'), `packSummary should format as 馒头 ×1, got: ${local4h.packSummary}`);
  const bunStep = local4h.timeline.find((s) => s.itemText.includes('馒头'));
  assert.ok(bunStep, '4h endurance ride must schedule 馒头 in timeline');
  assert.ok(
    bunStep.phaseAnchor.includes('Z2') || bunStep.phaseAnchor.includes('开骑前'),
    `馒头 must land in early Z2 cruising or pre-ride, got: ${bunStep.minuteLabel} ${bunStep.phaseAnchor}`
  );

  // (d) Short 60m threshold skips 馒头 when fast gels exist
  const thr60_97: Workout = {
    ...ride4h97,
    id: 'thr_60_97',
    name: '60m 阈值课',
    category: 'threshold',
    duration_seconds: 3600,
    normalized_power_pct: 0.88,
    blocks: [
      { type: 'Warmup', duration: 600, powerLow: 0.45, powerHigh: 0.65 },
      { type: 'SteadyState', duration: 600, power: 0.95 },
      { type: 'SteadyState', duration: 300, power: 0.5 },
      { type: 'SteadyState', duration: 600, power: 0.95 },
      { type: 'Cooldown', duration: 600, powerLow: 0.6, powerHigh: 0.4 },
    ],
  };
  const local60 = buildLocalWorkoutFuelingPlan({
    workout: thr60_97,
    ftp: 210,
    weightKg: 50,
    pantry: rawPantry97,
    locale: 'zh',
  });
  assert.equal(
    local60.packItems.some((i) => i.name === '馒头'),
    false,
    'Short 60m high-intensity threshold must skip 馒头 when fast gels/mix are stocked'
  );

  // (e) LLM JSON validator deduplicates single-minute drink_mix rows into ONE clean "全程" row & scrubs "1根馒头"
  const llmDupMixJson = JSON.stringify({
    packItems: [
      { name: '电解质碳水粉', kind: 'drink_mix', count: 3 },
      { name: '馒头', kind: 'solid_bar', count: 1 },
      { name: 'SiS Beta 双源胶', kind: 'high_carb_gel', count: 2 },
      { name: '咖啡因胶', kind: 'caffeine_gel', count: 1 },
    ],
    bottles: 3.5,
    timeline: [
      { minuteLabel: "15'", phaseAnchor: '热身末', itemText: '电解质碳水粉 ×1', carbG: 40 },
      { minuteLabel: "50'", phaseAnchor: '前半程 Z2 稳态巡航配水慢吃', itemText: '馒头 ×1', carbG: 40 },
      { minuteLabel: "115'", phaseAnchor: '首组 VO2 前 20m', itemText: '咖啡因胶 ×1', carbG: 30, isCaffeine: true },
      { minuteLabel: "145'", phaseAnchor: '组间恢复谷', itemText: 'SiS Beta 双源胶 ×1', carbG: 40 },
      { minuteLabel: "170'", phaseAnchor: '组间恢复谷', itemText: 'SiS Beta 双源胶 ×1', carbG: 40 },
      { minuteLabel: '全程', phaseAnchor: '每15分钟小口补水', itemText: '电解质碳水粉 ×1', carbG: 40 },
    ],
    rationale: '前半程低强度先吃1根馒头配水垫底，进主间歇前换2根双源胶与咖啡因胶，总碳水270g。',
  });
  const parsed97 = parseAndValidateLlmFuelingJson({
    rawText: llmDupMixJson,
    pool: rawPantry97,
    structure: analyzeWorkoutStructure(ride4h97),
    targetHighG: 280,
    maxSafeCarbG: 320,
    bottles: 3.5,
    fluidMl: 1750,
    baseSodiumMg: 1200,
    usingDefaultPantry: false,
    sourceLabel: '按你的补剂柜',
    locale: 'zh',
  });
  assert.ok(parsed97, 'Valid 4h LLM fueling JSON must pass validation');
  assert.equal(parsed97!.packSummary.includes('根'), false);
  assert.equal(parsed97!.rationale.includes('根馒头'), false, 'Awkward 1根馒头 must be scrubbed to 1个馒头');
  assert.equal(
    parsed97!.timeline.filter((r) => r.itemText.includes('电解质碳水粉')).length,
    1,
    'Drink mix must ONLY appear once in the 全程 row'
  );
  assert.ok(
    parsed97!.timeline.some((r) => r.minuteLabel === '全程' && r.itemText.includes('电解质碳水粉 ×3')),
    'All-ride row must summarize total drink mix count ×3'
  );
}

// 98. 7-Class Food Taxonomy (咖啡液 0g / 碳水软糖 / 燕麦棒) + Evening Weekday Caffeine Lock + Bottle/Order/1:1 Parity Guards
{
  const diverse98 = sanitizeFuelPantry([
    { id: 'f_cof', name: '黑咖啡液', kind: 'isotonic_gel', carbG: 0, kcal: 0, sodiumMg: 0, caffeineMg: 80, inStock: true },
    { id: 'f_chew', name: '碳水软糖', kind: 'solid_bar', carbG: 42, kcal: 168, sodiumMg: 50, caffeineMg: 0, inStock: true },
    { id: 'f_oat', name: '燕麦能量棒', kind: 'solid_bar', carbG: 35, kcal: 170, sodiumMg: 90, caffeineMg: 0, inStock: true },
    { id: 'f_iso', name: '等渗胶', kind: 'isotonic_gel', carbG: 25, kcal: 100, sodiumMg: 110, caffeineMg: 0, inStock: true },
    { id: 'f_mix', name: '电解质碳水粉', kind: 'drink_mix', carbG: 40, kcal: 160, sodiumMg: 300, caffeineMg: 0, inStock: true },
  ]);
  const coffeeItem = diverse98.find((x) => x.id === 'f_cof')!;
  assert.equal(coffeeItem.carbG, 0, '0g-carb coffee liquid must NOT be coerced to 1g');
  assert.equal(coffeeItem.kcal, 0, '0g-carb black coffee must keep 0 kcal');
  assert.equal(coffeeItem.kind, 'caffeine_gel', 'Coffee liquid must auto-heal to caffeine_gel kind');
  assert.equal(inferFuelFoodProfile('黑咖啡液', 'isotonic_gel', 80, 0).subType, 'coffee_liquid');
  assert.equal(inferFuelFoodProfile('碳水软糖', 'solid_bar', 0, 42).subType, 'carb_chew');
  assert.equal(inferFuelFoodProfile('燕麦能量棒', 'solid_bar', 0, 35).subType, 'oat_energy_bar');

  // Evening fixed-end rider on 90m weekday sweetspot -> proactively removes coffee liquid (0mg) while keeping avoidCaffeine=false for weekend long rides
  const eveBrain98 = createEmptyCoachBrain();
  eveBrain98.facts['chrono.window'] = {
    key: 'chrono.window',
    category: 'chrono_habit',
    summaryZh: '周中固定 19:00–21:00 晚间骑台子，23:30 睡',
    summaryEn: 'Weekday evening training 19:00-21:00',
    structuredValue: { slotType: 'evening_fixed_end', hardEndHHMM: '21:00' },
    confidence: 'confirmed',
    sourcePlugin: 'test',
    updatedAt: '2027-01-01T00:00:00Z',
  };
  const sst90_98: Workout = {
    id: 'sst90_98',
    name: '90m 甜区 3×15m',
    description: '',
    category: 'sweetspot',
    source: 'test',
    sportType: 'bike',
    tags: [],
    author: 'Test',
    duration_seconds: 5400,
    normalized_power_pct: 0.86,
    blocks: [
      { type: 'Warmup', duration: 600, powerLow: 0.45, powerHigh: 0.68 },
      { type: 'SteadyState', duration: 900, power: 0.89 },
      { type: 'SteadyState', duration: 300, power: 0.55 },
      { type: 'SteadyState', duration: 900, power: 0.89 },
      { type: 'SteadyState', duration: 300, power: 0.55 },
      { type: 'SteadyState', duration: 900, power: 0.89 },
      { type: 'Cooldown', duration: 900, powerLow: 0.6, powerHigh: 0.45 },
    ],
    raw_zwo_file: '',
  };
  const evePlan98 = buildLocalWorkoutFuelingPlan({
    workout: sst90_98,
    ftp: 220,
    weightKg: 62,
    pantry: diverse98,
    locale: 'zh',
    dietaryConstraints: extractFuelingDietaryConstraints({ coachBrain: eveBrain98 }),
  });
  assert.equal(evePlan98.caffeineMg, 0, 'Evening weekday 90m session must proactively drop coffee liquid to protect sleep');
  assert.ok(evePlan98.appliedConstraints?.includes('晚课无咖'));
  assert.equal(evePlan98.packItems.some((i) => i.name === '燕麦能量棒'), false, '90m sweetspot must drop slow-digesting oat bar');

  // Post-LLM validator guards: rejects single-row ×2 dump, enforces chronological order & bottle minimum for 3 scoops drink mix
  const w180_98: Workout = {
    ...sst90_98,
    id: 'thr180_98',
    name: '3h 耐力 + 后程阈值',
    category: 'threshold',
    duration_seconds: 10800,
    normalized_power_pct: 0.76,
    blocks: [
      { type: 'Warmup', duration: 900, powerLow: 0.5, powerHigh: 0.65 },
      { type: 'SteadyState', duration: 5100, power: 0.66 },
      { type: 'IntervalsT', repeat: 3, onDuration: 720, offDuration: 300, onPower: 0.96, offPower: 0.55 },
      { type: 'Cooldown', duration: 600, powerLow: 0.58, powerHigh: 0.45 },
    ],
  };
  const st180 = analyzeWorkoutStructure(w180_98);
  const badDoubleCoffee = parseAndValidateLlmFuelingJson({
    rawText: JSON.stringify({
      packItems: [
        { name: '电解质碳水粉', kind: 'drink_mix', count: 3 },
        { name: '黑咖啡液', kind: 'caffeine_gel', count: 2 },
      ],
      bottles: 3,
      timeline: [
        { minuteLabel: "开骑前 10'", phaseAnchor: '提神', itemText: '黑咖啡液 ×2', carbG: 0, isCaffeine: true },
        { minuteLabel: '全程', phaseAnchor: '补水', itemText: '电解质碳水粉 ×3（3 壶）', carbG: 120 },
      ],
      rationale: '测试拦截单次连喝两份咖啡液。',
    }),
    pool: diverse98,
    structure: st180,
    targetHighG: 240,
    maxSafeCarbG: 260,
    bottles: 3,
    fluidMl: 1500,
    baseSodiumMg: 1000,
    usingDefaultPantry: false,
    sourceLabel: '按你的补剂柜',
    locale: 'zh',
  });
  assert.equal(badDoubleCoffee, null, 'Must reject single-row ×2 coffee shot dump');

  // Out-of-order timeline + under-sized bottles (1.5 bottles for 3 scoops!) auto-healed cleanly
  const unsortedOut = parseAndValidateLlmFuelingJson({
    rawText: JSON.stringify({
      packItems: [
        { name: '电解质碳水粉', kind: 'drink_mix', count: 3 },
        { name: '燕麦能量棒', kind: 'solid_bar', count: 1 },
        { name: '碳水软糖', kind: 'solid_bar', count: 1 },
        { name: '黑咖啡液', kind: 'caffeine_gel', count: 1 },
      ],
      bottles: 1.5, // Too concentrated for 3 scoops on 3h ride!
      timeline: [
        { minuteLabel: "75'", phaseAnchor: '阈值前提神', itemText: '黑咖啡液 ×1', carbG: 0, isCaffeine: true },
        { minuteLabel: "92'", phaseAnchor: '晚吃燕麦棒会被自动前移', itemText: '燕麦能量棒 ×1', carbG: 35 },
        { minuteLabel: "50'", phaseAnchor: 'Z2 稳态轻嚼', itemText: '碳水软糖 ×1', carbG: 42 },
        { minuteLabel: '全程', phaseAnchor: '每15分钟小口补水', itemText: '电解质碳水粉 ×3（1.5 壶）', carbG: 120 },
      ],
      rationale: '燕麦棒早吃、软糖稳态嚼、咖啡液阈值前25m喝，总碳水197g。',
    }),
    pool: diverse98,
    structure: st180,
    targetHighG: 240,
    maxSafeCarbG: 260,
    bottles: 3,
    fluidMl: 1500,
    baseSodiumMg: 1000,
    usingDefaultPantry: false,
    sourceLabel: '按你的补剂柜',
    locale: 'zh',
  });
  assert.ok(unsortedOut, 'Valid 1:1 count plan must pass and auto-heal order/bottles/slow-oat timing');
  assert.ok(unsortedOut!.bottles >= 2.5, `3 scoops on 3h ride must clamp bottles >= 2.5, got ${unsortedOut!.bottles}`);
  const oatRow98 = unsortedOut!.timeline.find((r) => r.itemText.includes('燕麦能量棒'))!;
  assert.ok(!oatRow98.minuteLabel.includes('92'), `Oat bar at 92' (8m before 100' threshold) must be snapped earlier, got ${oatRow98.minuteLabel}`);
  assert.equal(unsortedOut!.timeline[unsortedOut!.timeline.length - 1].minuteLabel, '全程');
}

// 99. Zwift Directory Filter (extractFitFilesFromFileList) + Stub Rescue Tab Router + Wellness CTL/ATL/TSB Backfill for 0-Ride / Sparse ICU Users
{
  const dirSample = [
    { name: 'inProgressActivity.fit', size: 12000, lastModified: 999999, webkitRelativePath: 'Activities/inProgressActivity.fit' },
    { name: 'inProgressActivity_backup.fit', size: 4000, lastModified: 999998, webkitRelativePath: 'Activities/inProgressActivity_backup.fit' },
    { name: 'empty_ride.fit', size: 0, lastModified: 999997, webkitRelativePath: 'Activities/empty_ride.fit' },
    { name: '._2026-12-30.fit', size: 4096, lastModified: 999996, webkitRelativePath: 'Activities/._2026-12-30.fit' },
    { name: 'ride_macos.fit', size: 50000, lastModified: 999995, webkitRelativePath: '__MACOSX/Activities/ride_macos.fit' },
    { name: '.DS_Store', size: 6148, lastModified: 999994, webkitRelativePath: 'Activities/.DS_Store' },
    { name: 'prefs.xml', size: 2048, lastModified: 999993, webkitRelativePath: 'Zwift/prefs.xml' },
    { name: 'sweetspot.zwo', size: 1024, lastModified: 999992, webkitRelativePath: 'Workouts/sweetspot.zwo' },
    { name: '2026-12-01-19-00-00.fit', size: 84000, lastModified: 1000, webkitRelativePath: 'Activities/2026-12-01-19-00-00.fit' },
    { name: '2026-12-28-20-00-00.FIT.GZ', size: 32000, lastModified: 5000, webkitRelativePath: 'Activities/2026-12-28-20-00-00.FIT.GZ' },
    { name: '2026-12-15-18-30-00.fit', size: 65000, lastModified: 3000, webkitRelativePath: 'Activities/2026-12-15-18-30-00.fit' },
  ];
  const filteredDir = extractFitFilesFromFileList(dirSample);
  assert.equal(filteredDir.files.length, 3, 'Must keep only valid non-empty .fit / .fit.gz files');
  assert.equal(filteredDir.files[0].name, '2026-12-28-20-00-00.FIT.GZ', 'Must sort newest lastModified first');
  assert.equal(filteredDir.files[1].name, '2026-12-15-18-30-00.fit');
  assert.equal(filteredDir.files[2].name, '2026-12-01-19-00-00.fit');
  assert.equal(filteredDir.skippedTempOrEmpty, 3, 'Must skip inProgressActivity*.fit and 0-byte .fit');
  assert.equal(filteredDir.skippedNonFit, 5, 'Must skip __MACOSX, dotfiles, xml, zwo');
  assert.equal(filteredDir.truncatedCount, 0);

  // Cap enforcement (default 400 newest)
  const manyFits = Array.from({ length: MAX_DIRECTORY_FIT_FILES + 25 }, (_, i) => ({
    name: `ride_${String(i).padStart(4, '0')}.fit`,
    size: 50000,
    lastModified: 1_700_000_000_000 + i * 1000,
  }));
  const capped = extractFitFilesFromFileList(manyFits);
  assert.equal(capped.files.length, MAX_DIRECTORY_FIT_FILES);
  assert.equal(capped.truncatedCount, 25);
  assert.equal(capped.files[0].name, `ride_${String(MAX_DIRECTORY_FIT_FILES + 24).padStart(4, '0')}.fit`);

  // Device router default tab selection
  assert.equal(resolveDefaultStubRescueTab({ zwiftDirectSync: true, garminDirectSync: false }), 'zwift');
  assert.equal(resolveDefaultStubRescueTab({ zwiftDirectSync: true, garminDirectSync: true }), 'zwift');
  assert.equal(resolveDefaultStubRescueTab({ zwiftDirectSync: false, garminDirectSync: true }), 'headunit');
  assert.equal(resolveDefaultStubRescueTab({ zwiftDirectSync: null, garminDirectSync: null }), 'zwift');

  // Plan 2: 0-ride ICU rider (e.g. 18w骑圆) with real wellnessRecent ctl=44.7, atl=27.8
  const zeroRideRec = computeRecoveryCapacityProfile([], '2026-12-30', 210, [
    { date: '2026-12-29', ctl: 43.9, atl: 29.1 },
    { date: '2026-12-30', ctl: 44.7, atl: 27.8 },
  ]);
  assert.equal(zeroRideRec.load.ctl, 45, '0-ride rider must backfill CTL=45 from recent ICU wellness');
  assert.equal(zeroRideRec.load.atl, 28, '0-ride rider must backfill ATL=28 from recent ICU wellness');
  assert.equal(zeroRideRec.load.tsb, 17, '0-ride rider must backfill TSB=+17 from recent ICU wellness');
  assert.equal(zeroRideRec.load.hasEnoughLoadHistory, true);
  assert.equal(zeroRideRec.load.formPct, 38);
  assert.equal(zeroRideRec.load.acwr, 0.62);
  assert.equal(zeroRideRec.recoveryTier, 'moderate');
  assert.equal(zeroRideRec.readinessZone, 'fresh');
  assert.equal(zeroRideRec.z2EnduranceNextDaySafe, true);

  // Sparse 1-ride ICU rider (e.g. kaoya) with real wellnessRecent ctl=95.2, atl=72.8 within 7 days
  const sparseRideRec = computeRecoveryCapacityProfile([sampleActivity], '2026-12-30', 250, [
    { date: '2026-12-28', ctl: 95.2, atl: 72.8 },
  ]);
  assert.equal(sparseRideRec.load.ctl, 95);
  assert.equal(sparseRideRec.load.atl, 73);
  assert.equal(sparseRideRec.load.tsb, 22);
  assert.equal(sparseRideRec.load.hasEnoughLoadHistory, true);
  assert.equal(sparseRideRec.recoveryTier, 'high');
  assert.equal(sparseRideRec.readinessZone, 'fresh');

  // High fatigue from wellness-only backfill must still flag high_fatigue safely
  const fatiguedZeroRideRec = computeRecoveryCapacityProfile([], '2026-12-30', 210, [
    { date: '2026-12-30', ctl: 50, atl: 70 },
  ]);
  assert.equal(fatiguedZeroRideRec.load.tsb, -20);
  assert.equal(fatiguedZeroRideRec.load.formPct, -40);
  assert.equal(fatiguedZeroRideRec.readinessZone, 'high_fatigue');
  assert.equal(fatiguedZeroRideRec.z2EnduranceNextDaySafe, false);

  // Stale wellness (>7d old) must NOT backfill
  const staleWellnessRec = computeRecoveryCapacityProfile([], '2026-12-30', 210, [
    { date: '2026-12-15', ctl: 55, atl: 40 },
  ]);
  assert.equal(staleWellnessRec.load.ctl, 0);
  assert.equal(staleWellnessRec.load.hasEnoughLoadHistory, false);
  assert.equal(staleWellnessRec.readinessZone, 'unknown');

  // Normal rider (>=5 rides with real computed CTL > 0) must keep normal activity-based calculation unchanged
  const normalActs99: ActivityRecord[] = [25, 20, 15, 10, 5, 2].map((d) => ({
    ...sampleActivity,
    id: `norm99_${d}`,
    date: shiftYmdUtc('2026-12-30', -d),
    tss: 80,
  }));
  const normalWithoutW = computeRecoveryCapacityProfile(normalActs99, '2026-12-30', 205);
  const normalWithW = computeRecoveryCapacityProfile(normalActs99, '2026-12-30', 205, [
    { date: '2026-12-30', ctl: 99, atl: 99 },
  ]);
  assert.equal(normalWithW.load.ctl, normalWithoutW.load.ctl, 'Normal >=5-ride rider must NOT be overwritten by fallback');
  assert.equal(normalWithW.load.tsb, normalWithoutW.load.tsb);
}

// 100. Gemini Coach Gateway + StepFun Auto-Fallback + Z2 Intensity Anchor + Zero-😊 Exemplars
{
  // (a) No gold exemplar may end with the robotic 😊 anchor
  for (const ex of GOLD_COACH_EXEMPLARS) {
    assert.ok(!ex.coachExampleZh.trim().endsWith('😊'), `ZH exemplar ${ex.id} must not end with 😊`);
    assert.ok(!ex.coachExampleEn.trim().endsWith('😊'), `EN exemplar ${ex.id} must not end with 😊`);
  }

  // (b) pick_workout_for_date intensity anchor: 2h endurance must prefer ~66% FTP (139-141W) over 51-55% FTP
  const syntheticCatalog: Workout[] = [
    {
      id: 'slow_2h_51',
      name: '长骑耐力 2h · 51% 巡航',
      description: 'Easy spin',
      category: 'endurance',
      source: 'library',
      sportType: 'bike',
      tags: ['endurance'],
      author: '',
      duration_seconds: 7200,
      normalized_power_pct: 0.51,
      blocks: [{ type: 'SteadyState', duration: 7200, power: 0.51 }],
      raw_zwo_file: '',
    },
    {
      id: 'gibbs_2h_55',
      name: '有氧耐力 2h · Gibbs -1',
      description: 'Light Z2',
      category: 'endurance',
      source: 'library',
      sportType: 'bike',
      tags: ['endurance'],
      author: '',
      duration_seconds: 7200,
      normalized_power_pct: 0.55,
      blocks: [{ type: 'SteadyState', duration: 7200, power: 0.55 }],
      raw_zwo_file: '',
    },
    {
      id: 'klahane_2h_67',
      name: '有氧耐力 2h · Klahane Ridge',
      description: 'Solid Z2',
      category: 'endurance',
      source: 'library',
      sportType: 'bike',
      tags: ['endurance'],
      author: '',
      duration_seconds: 7200,
      normalized_power_pct: 0.67,
      blocks: [{ type: 'SteadyState', duration: 7200, power: 0.67 }],
      raw_zwo_file: '',
    },
    {
      id: 'rec_45m_54',
      name: '轻松恢复 45m · Port',
      description: 'Active recovery',
      category: 'recovery',
      source: 'library',
      sportType: 'bike',
      tags: ['recovery'],
      author: '',
      duration_seconds: 2700,
      normalized_power_pct: 0.54,
      blocks: [{ type: 'SteadyState', duration: 2700, power: 0.54 }],
      raw_zwo_file: '',
    },
  ];
  const calRt100 = createCalendarToolRuntime({
    todayYmd: '2027-01-02',
    catalog: syntheticCatalog,
    athleteFtp: 210,
    locale: 'zh',
  });
  const enduRes = calRt100.execute('pick_workout_for_date', {
    date: '2027-01-02',
    durationMin: 120,
    focus: 'endurance',
  }) as any;
  assert.equal(enduRes.candidates[0].id, 'klahane_2h_67', '2h endurance must rank 67% FTP ahead of 51%/55%');
  assert.equal(enduRes.candidates[0].approxWatts, 141, 'approxWatts must anchor to athlete FTP 210W');

  const recRes = calRt100.execute('pick_workout_for_date', {
    date: '2027-01-02',
    durationMin: 45,
    focus: 'recovery',
  }) as any;
  assert.equal(recRes.candidates[0].id, 'rec_45m_54', 'Recovery focus must still rank 54% FTP first');

  // (c) callGeminiChat: header-only auth, thoughtSignature preservation across tool call, and clean JSON text return
  const prevGemKey = process.env.GEMINI_API_KEY;
  const prevGemBase = process.env.GEMINI_BASE_URL;
  const prevGemProxy = process.env.GEMINI_PROXY_SECRET;
  const prevProvider = process.env.COACH_CHAT_PROVIDER;
  try {
    process.env.GEMINI_API_KEY = 'test-gem-key-unit';
    process.env.GEMINI_BASE_URL = 'https://relay.example.test/internal-gemini-relay';
    process.env.GEMINI_PROXY_SECRET = 'test-proxy-sec';
    process.env.COACH_CHAT_PROVIDER = 'gemini';

    const seenRequests: Array<{ url: string; headers: Record<string, string>; body: any }> = [];
    let callIdx = 0;
    const mockFetch = (async (url: any, init: any) => {
      callIdx += 1;
      const body = JSON.parse(String(init?.body || '{}'));
      seenRequests.push({ url: String(url), headers: init?.headers || {}, body });
      if (callIdx === 1) {
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  role: 'model',
                  parts: [
                    {
                      functionCall: { name: 'get_calendar_day', args: { date: '2027-01-02' } },
                      thoughtSignature: 'sig_preserve_me_100',
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                role: 'model',
                parts: [
                  { text: 'internal reasoning', thought: true },
                  { text: '{"intent":"general_coach","reply":"稳在141W踩顺就行。","userReaction":null}' },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const gemOut = await callGeminiChat({
      system: 'Coach system prompt',
      user: '今天骑什么',
      tools: [
        {
          type: 'function',
          function: {
            name: 'get_calendar_day',
            description: 'Read calendar day',
            parameters: { type: 'object', properties: { date: { type: 'string' } }, required: ['date'] },
          },
        },
      ],
      onToolCall: (_name, args) => ({ ok: true, date: args.date, onCalendar: false }),
      maxToolRounds: 2,
      fetchImpl: mockFetch,
    });
    assert.equal(gemOut.live, true);
    assert.equal(gemOut.model, 'gemini-4-helium');
    assert.ok(gemOut.text.includes('141W'));
    assert.ok(!gemOut.text.includes('internal reasoning'), 'Thought parts must be excluded from reply text');
    assert.equal(seenRequests.length, 2);
    assert.ok(!seenRequests[0].url.includes('key='), 'API key must NEVER be in URL query string');
    assert.equal(seenRequests[0].headers['x-goog-api-key'], 'test-gem-key-unit');
    assert.equal(seenRequests[0].headers['X-Gemini-Proxy-Key'], 'test-proxy-sec');
    assert.equal(
      seenRequests[1].body.contents[1].parts[0].thoughtSignature,
      'sig_preserve_me_100',
      'thoughtSignature must be preserved verbatim into Round 2'
    );

    // (d) callDailyCoachChatLlm must silently fall back to StepFun when Gemini fails
    let fallbackCalled = false;
    const routedFallback = await callDailyCoachChatLlm(
      { system: 'sys', user: 'hi' },
      {
        geminiCaller: async () => ({ text: '', model: 'fallback-rule', live: false }),
        stepfunCaller: async () => {
          fallbackCalled = true;
          return { text: '{"intent":"general_coach","reply":"stepfun ok"}', model: 'step-5', live: true };
        },
      }
    );
    assert.equal(fallbackCalled, true, 'Must silently fall back to StepFun when Gemini is unavailable');
    assert.equal(routedFallback.model, 'step-5');
    assert.equal(routedFallback.live, true);

    // (e) Physiology context integrity: zero "undefined TSS", no inverted HRV dip when HRV > norm,
    // and completed non-Strava calendar workouts counted into weekly TSS budget
    const physioCtx = compileCoachContext({
      surface: 'daily_chat',
      todayYmd: '2027-01-02',
      ftp: 210,
      weightKg: 50,
      gender: 'F',
      activities: [],
      wellnessRecent: [
        { date: '2026-12-30', hrv: 51, restingHr: 49, sleepHours: 7.7, ctl: 98.6, atl: 97 },
        { date: '2026-12-31', hrv: 58, restingHr: 49, sleepHours: 7.9, ctl: 99.3, atl: 101.1 },
        { date: '2027-01-01', hrv: 47, restingHr: 47, sleepHours: 7.7, ctl: 96.9, atl: 87.6 },
        { date: '2027-01-02', hrv: 59, restingHr: 47, sleepHours: 8.6, ctl: 94.7, atl: 76.0 },
      ],
      scheduledWorkouts: [
        {
          id: 'sw_done_1',
          date: '2026-12-30',
          source: 'icu_import',
          status: 'completed',
          workoutId: 'w_thr',
          title: '持续阈值 3×15分｜2小时',
          workout: {
            id: 'w_thr',
            name: '持续阈值 3×15分｜2小时',
            description: '',
            category: 'threshold',
            source: 'icu_calendar',
            sportType: 'bike',
            tags: ['threshold'],
            author: 'Intervals.icu',
            duration_seconds: 7200,
            normalized_power_pct: 0.81,
            blocks: [],
            raw_zwo_file: '',
          },
          createdAt: '2026-12-29T00:00:00Z',
        },
        {
          id: 'sw_done_2',
          date: '2026-12-31',
          source: 'icu_import',
          status: 'completed',
          workoutId: 'w_z2',
          title: '长距离有氧耐力｜3小时',
          workout: {
            id: 'w_z2',
            name: '长距离有氧耐力｜3小时',
            description: '',
            category: 'endurance',
            source: 'icu_calendar',
            sportType: 'bike',
            tags: ['endurance'],
            author: 'Intervals.icu',
            duration_seconds: 10800,
            normalized_power_pct: 0.65,
            blocks: [],
            raw_zwo_file: '',
          },
          createdAt: '2026-12-29T00:00:00Z',
        },
      ],
      userText: '推荐今天最合适的一节训练课',
      locale: 'zh',
    });
    assert.ok(!physioCtx.promptBriefZh.includes('undefined'), 'Coach brief must NEVER leak literal undefined');
    assert.ok(!physioCtx.promptBriefZh.includes('有下移') && !physioCtx.promptBriefZh.includes('偏低'), 'HRV 59ms > 52ms norm must NOT be flagged as HRV dip');
    assert.ok(physioCtx.weeklyBudget.completedTss >= 200, `Completed ICU calendar workouts must count into weekly completedTss (got ${physioCtx.weeklyBudget.completedTss})`);
    assert.equal(physioCtx.weeklyBudget.qualityQuota.completedQualityCount, 1, 'Completed threshold calendar workout must count toward quality quota');
    assert.equal(physioCtx.weeklyBudget.targetSource, 'ctl_baseline', 'CTL=95 athlete with partial/Strava-filtered rides must anchor weekly target to CTL*7');
    assert.equal(physioCtx.weeklyBudget.targetWeeklyTss, 665, 'CTL=95 must produce ~665 TSS weekly baseline, never 300/314');

    // (f) Strength logging accepts recent YYYY-MM-DD (e.g. day before yesterday) & pantry carb specs surface in prompt
    const actRt100 = createCoachActionToolRuntime({
      defaultSlot: 'breakfast',
      weightKg: 50,
      todayYmd: '2027-01-02',
      locale: 'zh',
    });
    const strRes = actRt100.execute('log_strength_session', {
      focus: 'lower_body',
      durationMin: 40,
      name: '下肢力量',
      feel: 'sore',
      rpe: 7,
      day: '2026-12-31',
    }) as any;
    assert.equal(strRes.ok, true);
    assert.equal(strRes.date, '2026-12-31', 'Strength tool must resolve recent YYYY-MM-DD accurately');
    assert.equal(actRt100.getStrengthLog()?.day, '2026-12-31');

    const pantryCtx100 = compileCoachContext({
      surface: 'daily_chat',
      todayYmd: '2027-01-02',
      ftp: 210,
      weightKg: 50,
      activities: [],
      customFuelPantry: [
        {
          id: 'g1',
          name: '等渗胶',
          kind: 'high_carb_gel',
          carbG: 50,
          kcal: 200,
          sodiumMg: 110,
          caffeineMg: 0,
          inStock: true,
        },
      ],
      locale: 'zh',
    });
    assert.ok(pantryCtx100.promptBriefZh.includes('等渗胶(50g碳)'), 'Prompt must include compact pantry carb spec for meal logging');

    // (g) Structured coach reply card sanitizer + anti-AI-cliche voice charter
    const { sanitizeCoachStructuredCard } = await import('../../coach/plugins/dailyCoachChatPlugin.ts');
    const { HUMAN_COACH_VOICE_CHARTER_ZH } = await import('../../services/stepfunGateway.ts');
    assert.ok(
      HUMAN_COACH_VOICE_CHARTER_ZH.includes('更稳地接住') &&
        HUMAN_COACH_VOICE_CHARTER_ZH.includes('恢复账') &&
        HUMAN_COACH_VOICE_CHARTER_ZH.includes('补得很足'),
      'Voice charter must explicitly ban AI-ish phrases flagged by riders'
    );
    assert.equal(sanitizeCoachStructuredCard(null), null);
    assert.equal(sanitizeCoachStructuredCard({ statusChips: [], options: [{ id: 'A', title: 'Only one', detail: '', sendText: 'A' }] }), null);
    const cleanedCard = sanitizeCoachStructuredCard({
      statusChips: [
        { label: '睡眠', value: '8.6h', tone: 'good' },
        { label: '睡眠', value: 'duplicate', tone: 'bad' },
        { label: 'HRV', value: '59ms', tone: 'good' },
        { label: 'TSB', value: '+19', tone: 'unknown_tone' },
        { label: '静息心率', value: '47bpm', tone: 'good' },
        { label: '体感', value: '股四头肌酸痛', tone: 'caution' },
        { label: '溢出第6项', value: 'ignored', tone: 'neutral' },
      ],
      options: [
        {
          id: 'a',
          title: '45 分钟排酸轻踩',
          detail: '105–115W · 90–95rpm 轻齿比促进循环',
          recommended: true,
          workoutId: 'w_altair_60m',
          targetDate: '2027-01-02',
          sendText: '我选方案A，今天改成 45 分钟排酸轻踩，帮我排进日历',
        },
        {
          id: 'B',
          title: '今天彻底休息',
          detail: '拉伸放松，留体力给明天 4h 大课',
          recommended: false,
        },
      ],
      bailoutRule: '止损线：热身 10 分钟后大腿仍发紧或刺痛，立刻下台休息',
    });
    assert.ok(cleanedCard);
    assert.equal(cleanedCard!.statusChips?.length, 5, 'statusChips must deduplicate and cap at 5');
    assert.equal(cleanedCard!.statusChips?.[2]?.tone, 'neutral', 'Invalid tone must normalize to neutral');
    assert.equal(cleanedCard!.options?.length, 2);
    assert.equal(cleanedCard!.options?.[0]?.id, 'A');
    assert.equal(cleanedCard!.options?.[0]?.recommended, true);
    assert.equal(cleanedCard!.options?.[0]?.workoutId, 'w_altair_60m');
    assert.equal(cleanedCard!.options?.[0]?.targetDate, '2027-01-02');
    assert.equal(cleanedCard!.options?.[1]?.sendText, '今天彻底休息', 'Missing sendText must fall back to title');
    assert.equal(
      cleanedCard!.bailoutRule,
      '热身 10 分钟后大腿仍发紧或刺痛，立刻下台休息',
      'bailoutRule must strip duplicate prefix cleanly'
    );

    // (h) Strava-isolated user with no non-Strava CTL/TSS must NEVER be told "近3天 0 TSS" or "0/276 TSS"
    const stravaIsolatedCtx = compileCoachContext({
      surface: 'daily_chat',
      todayYmd: '2027-01-02',
      ftp: 332,
      weightKg: 68,
      activities: [],
      wellnessRecent: [],
      activityLoadOmittedForCompliance: true,
      userText: '推荐今天最合适的一节训练课',
      locale: 'zh',
    });
    assert.equal(stravaIsolatedCtx.loadHistoryUnavailable, true);
    assert.ok(stravaIsolatedCtx.promptBriefZh.includes('FTP 332W'));
    assert.equal(
      stravaIsolatedCtx.promptBriefZh.includes('近3天 0 TSS'),
      false,
      'Strava-isolated user without non-Strava telemetry must NEVER get fake 0 TSS prompt'
    );
    assert.equal(
      stravaIsolatedCtx.promptBriefZh.includes('本周训练配额账本'),
      false,
      'Strava-isolated user without non-Strava telemetry must NOT receive fake 0/276 weekly budget'
    );
    const stravaCalRt = createCalendarToolRuntime({
      todayYmd: '2027-01-02',
      athleteFtp: 332,
      recentActivities: [],
      scheduledWorkouts: [],
      activePlan: null,
      catalog: [],
      weeklyBudget: stravaIsolatedCtx.weeklyBudget,
      loadHistoryUnavailable: stravaIsolatedCtx.loadHistoryUnavailable,
      locale: 'zh',
    });
    const stravaCalDay = stravaCalRt.execute('get_calendar_day', { date: '2027-01-02' }) as any;
    assert.equal(stravaCalDay.weeklyBudget?.unavailable, true, 'Calendar tool must mark weeklyBudget unavailable for Strava-isolated zero-telemetry user');

    // (i) build_custom_workout_preview compiles structured 90m Sweet Spot 3x15m into a real Workout card without mutating calendar
    const previewRt = createCalendarToolRuntime({
      todayYmd: '2027-01-02',
      athleteFtp: 210,
      recentActivities: [],
      scheduledWorkouts: [],
      activePlan: null,
      catalog: [],
      allowWrite: false,
      locale: 'zh',
    });
    const previewRes = previewRt.execute('build_custom_workout_preview', {
      focus: 'sweetspot',
      durationMin: 90,
      title: '甜区 3×15m · 90m',
      sets: [{ reps: 3, workSec: 900, restSec: 300, targetPctFtp: 90, category: 'sweetspot', style: 'steady' }],
      warmupMin: 12,
      cooldownMin: 8,
    }) as any;
    assert.equal(previewRes.ok, true);
    assert.ok(typeof previewRes.workoutId === 'string' && previewRes.workoutId.length > 0);
    assert.equal(previewRt.getProposedOps().length, 0, 'build_custom_workout_preview must NEVER mutate calendar');
    const builtList = previewRt.getBuiltPreviews();
    assert.equal(builtList.length, 1);
    assert.equal(builtList[0].workout.duration_seconds, 5400, 'Compiled 90m workout must be exactly 5400s');
    assert.ok(builtList[0].workout.preview_bars.length >= 5, 'Compiled preview must include power bars for UI card');
  } finally {
    if (prevGemKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevGemKey;
    if (prevGemBase === undefined) delete process.env.GEMINI_BASE_URL;
    else process.env.GEMINI_BASE_URL = prevGemBase;
    if (prevGemProxy === undefined) delete process.env.GEMINI_PROXY_SECRET;
    else process.env.GEMINI_PROXY_SECRET = prevGemProxy;
    if (prevProvider === undefined) delete process.env.COACH_CHAT_PROVIDER;
    else process.env.COACH_CHAT_PROVIDER = prevProvider;
  }
}

// 101. Unified Coach Card Protocol, Periodization Tools, Fueling Card, update_athlete_metrics, WeekPlanCard & RideReviewCard
{
  const coachActionSrc = fs.readFileSync(
    path.join(process.cwd(), 'server/coach/tools/coachActionTools.ts'),
    'utf8'
  );
  assert.equal(
    coachActionSrc.includes('.test('),
    false,
    'coachActionTools.ts must remain strictly free of .test( regex checks'
  );

  // (a) update_athlete_metrics tool diff + undoable receipt + bounds guard
  const metRt = createCoachActionToolRuntime({
    defaultSlot: 'lunch',
    weightKg: 50,
    todayYmd: '2027-01-02',
    currentMetrics: {
      ftp: 210,
      weightKg: 50,
      nutritionGoal: 'fat_loss',
      customDeficitKcal: -300,
    },
    locale: 'zh',
  });
  const badFtp = metRt.execute('update_athlete_metrics', { ftp: 999 }) as any;
  assert.equal(badFtp.ok, false, 'Out-of-range FTP must be rejected cleanly');
  const okUpd = metRt.execute('update_athlete_metrics', {
    ftp: 225,
    weightKg: 48.5,
    nutritionGoal: 'maintain',
  }) as any;
  assert.equal(okUpd.ok, true);
  assert.equal(okUpd.changed, true);
  const prop = metRt.getProfileUpdateProposal();
  assert.ok(prop);
  assert.equal(prop!.before.ftp, 210);
  assert.equal(prop!.after.ftp, 225);
  assert.equal(prop!.after.weightKg, 48.5);
  assert.equal(prop!.after.nutritionGoal, 'maintain');
  assert.equal(prop!.after.customDeficitKcal, null, 'Switching off fat_loss must clear customDeficitKcal');
  assert.equal(prop!.changes.length, 4);

  // (b) plan_on_bike_fueling captures structured FuelingPlanCard data
  const fuelRt = createFuelPantryToolRuntime({
    pantry: getDefaultFuelPantry('zh'),
    ftp: 210,
    weightKg: 50,
    locale: 'zh',
    allowWrite: false,
  });
  const fuelRes = fuelRt.execute('plan_on_bike_fueling', {
    durationMin: 180,
    intensity: 'sweetspot_threshold',
    workoutName: '周六 3h 甜区长骑',
  }) as any;
  assert.equal(fuelRes.ok, true);
  const fuelCard = fuelRt.getLastFuelingPlan();
  assert.ok(fuelCard, 'FuelPantryToolRuntime must expose structured fueling plan card');
  assert.equal(fuelCard!.durationMin, 180);
  assert.ok(fuelCard!.totalCarbG > 0 && fuelCard!.carbGPerHour > 0);
  assert.ok(fuelCard!.bottles >= 1 && fuelCard!.timeline.length >= 2);
  assert.ok(fuelCard!.packItems.length >= 1);

  // (c) Periodization tools + Boost FTP diagnosis + Strava compliance hard isolation
  const {
    buildBoostFtpDiagnosisCard,
    buildRideReviewCardData,
    buildWeekPlanCardFromScheduledEntries,
    createPeriodizationToolRuntime,
  } = await import('../../coach/tools/periodizationTools.ts');
  const { sanitizeCoachStructuredCard } = await import('../../coach/plugins/dailyCoachChatPlugin.ts');

  const stravaRide = {
    id: 'strava_1',
    name: 'Strava Secret Ride',
    date: '2027-01-01',
    sportType: 'Ride' as const,
    originProvider: 'strava' as const,
    isStravaDerived: true,
    movingSec: 5400,
    distanceKm: 45,
    elevationM: 600,
    avgWatts: 180,
    npWatts: 195,
    intensityFactor: 0.93,
    tss: 130,
    workKj: 970,
    avgHr: 158,
    cpWindows: {},
    workBlocks: [],
    stimulusClass: 'tempo_threshold' as const,
    countsAsQuality: true,
  };
  assert.equal(buildRideReviewCardData(stravaRide), null, 'Strava-derived rides must never generate RideReviewCard');

  const icuRide = { ...stravaRide, id: 'icu_1', originProvider: 'icu_garmin' as const, isStravaDerived: false, decouplingPct: 3.4 };
  const rrCard = buildRideReviewCardData(icuRide);
  assert.ok(rrCard);
  assert.equal(rrCard!.npWatts, 195);
  assert.equal(rrCard!.decouplingPct, 3.4);
  assert.equal(rrCard!.ef, 1.23);

  const stravaDiag = buildBoostFtpDiagnosisCard({
    activities: [stravaRide],
    ftp: 220,
    weightKg: 60,
    todayYmd: '2027-01-02',
    ctl: 0,
    tsb: 0,
    loadHistoryUnavailable: true,
    locale: 'zh',
  });
  assert.equal(stravaDiag.structuredCard.options?.length, 2);
  assert.equal(stravaDiag.structuredCard.options?.[0]?.actionKind, 'plan_generate');
  assert.equal(stravaDiag.structuredCard.statusChips?.some((c) => c.label === 'CTL / TSB'), false);

  const normalDiag = buildBoostFtpDiagnosisCard({
    activities: [icuRide],
    ftp: 210,
    weightKg: 50,
    todayYmd: '2027-01-02',
    ctl: 52,
    tsb: -4,
    loadHistoryUnavailable: false,
    locale: 'zh',
  });
  assert.equal(normalDiag.structuredCard.options?.length, 2);
  assert.ok(normalDiag.structuredCard.options?.[0]?.planPreset?.durationWeeks === 4);

  const sanitizedPlanCard = sanitizeCoachStructuredCard(normalDiag.structuredCard);
  assert.ok(sanitizedPlanCard);
  assert.equal(sanitizedPlanCard!.options?.[0]?.actionKind, 'plan_generate');
  assert.equal(sanitizedPlanCard!.options?.[1]?.planPreset?.stimulusEmphasis, 'vo2max');

  const perRt = createPeriodizationToolRuntime({
    todayYmd: '2027-01-02',
    ftp: 210,
    weightKg: 50,
    gender: 'F',
    activities: [icuRide],
    catalog: [],
    ctl: 52,
    tsb: -4,
    locale: 'zh',
  });
  const diagOut = perRt.execute('diagnose_ftp_and_limiters', {}) as any;
  assert.equal(diagOut.ok, true);
  assert.equal(diagOut.ftp, 210);
  const genOut = perRt.execute('generate_training_plan_preview', {
    goalMode: 'improvement',
    durationWeeks: 4,
    targetLimiter: 'threshold',
    stimulusEmphasis: 'sweetspot',
    weeklyHours: 6,
    availableDays: [2, 4, 6, 7],
    planName: '4 周阈值/甜区筑基',
  }) as any;
  assert.equal(genOut.ok, true);
  assert.equal(genOut.totalWeeks, 4);
  const genPlan = perRt.getGeneratedPlan();
  assert.ok(genPlan);
  assert.equal(genPlan!.appliedToCalendar, false, 'Generated plan preview must remain draft until confirmed');
  assert.ok(genOut.week1TotalTss > 0, 'Generated plan Week 1 must have positive TSS');

  const sampleWorkout = genPlan!.days.find((d) => d.workout)?.workout!;
  const weekCard = buildWeekPlanCardFromScheduledEntries({
    entries: [
      { date: '2027-01-05', title: '甜区 3×15m', durationMin: 90, workout: sampleWorkout },
      { date: '2027-01-07', title: '有氧耐力', durationMin: 60, workout: sampleWorkout },
    ],
    locale: 'zh',
  });
  assert.ok(weekCard);
  assert.equal(weekCard!.days.length, 7, 'WeekPlanCard must always cover Mon-Sun (7 slots)');
  assert.equal(weekCard!.totalDurationMin, 150);

  // Strategic upgrades: accountability missed-ride rebalance, tomorrow key-session glycogen preload,
  // Strava-compliant FTP breakthrough promotion, and appVersionGuard update banner subscription
  const {
    detectRecentFtpBreakthroughSignal,
    detectTomorrowKeySessionPreloadSignal,
    findYesterdayMissedWorkout,
  } = await import('../../../src/utils/coachingLoopMatcher.ts');

  const missedSig = findYesterdayMissedWorkout({
    todayYmd: '2027-01-02',
    activities: [],
    scheduledWorkouts: [
      {
        id: 'sw_yest_1',
        date: '2027-01-01',
        title: '甜区 3×15m · 90m',
        source: 'coach',
        createdAt: '2026-12-31T10:00:00Z',
        workout: sampleWorkout,
      },
    ],
    brain: null,
  });
  assert.ok(missedSig && missedSig.title.includes('甜区 3×15m'), 'Yesterday uncompleted scheduled workout must trigger gentle missed-ride signal');

  const preloadSig = detectTomorrowKeySessionPreloadSignal({
    todayYmd: '2027-01-02',
    ftp: 210,
    scheduledWorkouts: [
      {
        id: 'sw_tom_long',
        date: '2027-01-03',
        title: '户外长距离有氧 4h',
        source: 'coach',
        createdAt: '2027-01-01T10:00:00Z',
        workout: {
          ...sampleWorkout,
          name: '户外长距离有氧 4h',
          duration_seconds: 4 * 3600,
          normalized_power_pct: 0.68,
        },
      },
    ],
    activePlan: null,
  });
  assert.ok(preloadSig && preloadSig.durationMin === 240 && preloadSig.estKj > 1000, 'Tomorrow >=150m session must trigger glycogen & fuel preload signal');

  // Strava-derived ride MUST be ignored by FTP breakthrough detector; ICU/FIT ride >= +4W MUST trigger
  const stravaBreakRide = {
    ...icuRide,
    id: 'strava_pr_1',
    date: '2027-01-01',
    isStravaDerived: true,
    cpWindows: { '1200': { watts: 260 } },
  };
  assert.equal(
    detectRecentFtpBreakthroughSignal({
      activities: [stravaBreakRide],
      currentFtp: 210,
      todayYmd: '2027-01-02',
    }),
    null,
    'FTP breakthrough detector must strictly ignore Strava-derived rides'
  );
  const icuBreakRide = {
    ...icuRide,
    id: 'icu_pr_1',
    date: '2027-01-01',
    isStravaDerived: false,
    cpWindows: { '1200': { watts: 232 } }, // 232 * 0.95 = 220W (+10W over 210W)
  };
  const ftpSig = detectRecentFtpBreakthroughSignal({
    activities: [stravaBreakRide, icuBreakRide],
    currentFtp: 210,
    todayYmd: '2027-01-02',
  });
  assert.ok(ftpSig && ftpSig.suggestedFtp === 220 && ftpSig.deltaWatts === 10);

  // Opening hook surfaces missed-ride gentle rebalance, tomorrow fuel prep, and FTP upgrade chip cleanly
  const hookStrategic = buildCoachOpeningHook({
    activities: [
      {
        ...icuBreakRide,
        date: '2026-12-28',
      },
    ],
    scheduledWorkouts: [
      {
        id: 'sw_yest_1',
        date: '2027-01-01',
        title: '甜区 3×15m',
        source: 'coach',
        createdAt: '2026-12-31T10:00:00Z',
        workout: sampleWorkout,
      },
      {
        id: 'sw_tom_long',
        date: '2027-01-03',
        title: '长距离有氧 4h',
        source: 'coach',
        createdAt: '2027-01-01T10:00:00Z',
        workout: {
          ...sampleWorkout,
          name: '长距离有氧 4h',
          duration_seconds: 4 * 3600,
          normalized_power_pct: 0.68,
        },
      },
    ],
    profile: {
      id: 'u_strat',
      nickname: 'Rider',
      gender: 'M',
      ageGroup: '30-39',
      weightKg: 65,
      province: '上海',
      ftp: 210,
      membership: 'free',
    },
    icuConnected: true,
    stravaConnected: false,
    todayYmd: '2027-01-02',
    locale: 'zh',
    lastImpressedRideId: 'icu_pr_1',
  });
  assert.ok(hookStrategic.message.includes('没骑上没事'));
  assert.ok(hookStrategic.chips.some((c) => c.label === '顺延/重排昨天的课'));
  assert.ok(hookStrategic.chips.some((c) => c.label === '备好明日大课碳水与补给'));
  assert.ok(hookStrategic.chips.some((c) => c.id === 'ftp_breakthrough_upgrade' && c.label.includes('220W')));
}

// =========================================================================
// 101. Triathlon & Multi-Sport Optimization (Swim / Run / Cross-Sport Load,
//      Eccentric Run vs Upper-Body Swim Fatigue Arbitration, Daily Nutrition
//      Calorie/Carb Auto-Scaling & Strava Isolation)
// =========================================================================
{
  // 101a. Activity sport classification keeps pure cycling isolated from crossSportActivities
  assert.equal(classifyCrossSportType('Run'), 'run');
  assert.equal(classifyCrossSportType('VirtualRun'), 'run');
  assert.equal(classifyCrossSportType('TrailRun'), 'run');
  assert.equal(classifyCrossSportType('Swim'), 'swim');
  assert.equal(classifyCrossSportType('OpenWaterSwim'), 'swim');
  assert.equal(classifyCrossSportType('Rowing'), 'other_endurance');
  assert.equal(classifyCrossSportType('Ride'), null);
  assert.equal(classifyCrossSportType('VirtualRide'), null);

  const runEst = estimateCrossSportLoadAndKcal({
    sport: 'run',
    durationMin: 50,
    distanceKm: 10,
    weightKg: 70,
    name: '晨跑 10km 阈值节奏',
  });
  assert.equal(runEst.isQuality, true);
  assert.ok(runEst.estKcal >= 680 && runEst.estKcal <= 760, `Expected ~714 kcal for 10km@70kg, got ${runEst.estKcal}`);
  assert.ok(runEst.tss >= 60);

  // 101b. Strava isolation on cross-sport activities
  const filteredXs = filterLlmEligibleCrossSport([
    {
      id: 'icu_xs_1',
      date: '2027-01-01',
      sport: 'run',
      name: 'Garmin Run 12km',
      durationMin: 56,
      distanceKm: 12,
      tss: 78,
      estKcal: 840,
      isStravaDerived: false,
      source: 'icu',
    },
    {
      id: 'icu_xs_strava',
      date: '2027-01-01',
      sport: 'swim',
      name: 'Strava Synced Swim',
      durationMin: 40,
      tss: 45,
      estKcal: 360,
      isStravaDerived: true,
      source: 'icu',
    },
    {
      id: 'strava_xs_2',
      date: '2027-01-02',
      sport: 'run',
      name: 'Direct Strava Run',
      durationMin: 30,
      tss: 35,
      estKcal: 350,
      isStravaDerived: true,
      source: 'strava',
    },
  ]);
  assert.equal(filteredXs.length, 1);
  assert.equal(filteredXs[0].id, 'icu_xs_1');

  // 101c. Zero-regex log_cross_sport_session tool execution
  const xsToolRt = createCoachActionToolRuntime({
    defaultSlot: 'breakfast',
    weightKg: 68,
    todayYmd: '2027-01-02',
    locale: 'zh',
  });
  const swimToolRes: any = xsToolRt.execute('log_cross_sport_session', {
    sport: 'swim',
    durationMin: 45,
    distanceKm: 2.2,
    name: '泳池有氧 2200m',
    day: 'today',
  });
  assert.equal(swimToolRes.ok, true);
  assert.equal(swimToolRes.date, '2027-01-02');
  const xsProp = xsToolRt.getCrossSportLog();
  assert.ok(xsProp && xsProp.sport === 'swim' && xsProp.durationMin === 45 && xsProp.estKcal >= 320);

  // 101d. Triathlon exercise physiology: Upper-body swim vs Eccentric run in 48h/3d arbitration
  const eligAfterSwim = evaluateDayIntensityEligibility({
    targetDateYmd: '2027-01-02',
    todayYmd: '2027-01-02',
    activities: [],
    crossSportActivities: [
      {
        id: 'xs_swim_yest',
        date: '2027-01-01',
        sport: 'swim',
        name: '泳池间歇 2500m',
        durationMin: 55,
        distanceKm: 2.5,
        tss: 72,
        estKcal: 520,
        isQuality: true,
        source: 'icu',
      },
    ],
  });
  assert.equal(
    eligAfterSwim.allowHighIntensity,
    true,
    'Upper-body swimming must NOT block lower-body cycling intervals'
  );
  assert.equal(eligAfterSwim.eligibilityTier, 'ALLOW');
  assert.equal(eligAfterSwim.sum3dTss, Math.round(72 * 0.85));

  const eligAfterModerateRun = evaluateDayIntensityEligibility({
    targetDateYmd: '2027-01-02',
    todayYmd: '2027-01-02',
    activities: [],
    crossSportActivities: [
      {
        id: 'xs_run_mod',
        date: '2027-01-01',
        sport: 'run',
        name: '12km 节奏跑',
        durationMin: 58,
        distanceKm: 12,
        tss: 76,
        estKcal: 810,
        isQuality: true,
        source: 'icu',
      },
    ],
  });
  assert.equal(eligAfterModerateRun.allowHighIntensity, true);
  assert.equal(eligAfterModerateRun.eligibilityTier, 'SOFT_CAUTION');
  assert.equal(eligAfterModerateRun.reason, 'eccentric_run_soft_caution');
  assert.ok(eligAfterModerateRun.softCautionGuidanceZh?.includes('90rpm'));

  const eligAfterHeavyLongRun = evaluateDayIntensityEligibility({
    targetDateYmd: '2027-01-02',
    todayYmd: '2027-01-02',
    activities: [],
    crossSportActivities: [
      {
        id: 'xs_run_heavy',
        date: '2027-01-01',
        sport: 'run',
        name: '半马长距离拉练 21km',
        durationMin: 105,
        distanceKm: 21.1,
        tss: 124,
        estKcal: 1450,
        isQuality: false,
        source: 'icu',
      },
    ],
  });
  assert.equal(eligAfterHeavyLongRun.allowHighIntensity, false);
  assert.equal(eligAfterHeavyLongRun.eligibilityTier, 'HARD_VETO');
  assert.equal(eligAfterHeavyLongRun.reason, 'prev_day_eccentric_run');

  // 101e. Coach Brain Context Compiler injects Triathlon multi-sport block ONLY when cross-sport exists
  const pureBikeCtx = compileCoachContext({
    surface: 'daily_chat',
    todayYmd: '2027-01-02',
    ftp: 280,
    weightKg: 70,
    activities: [],
    crossSportActivities: [],
  });
  assert.equal(pureBikeCtx.promptBriefZh.includes('铁三 / 跨项训练负荷'), false);

  const triCtx = compileCoachContext({
    surface: 'daily_chat',
    todayYmd: '2027-01-02',
    ftp: 280,
    weightKg: 70,
    activities: [],
    crossSportActivities: [
      {
        id: 'xs_tri_run',
        date: '2027-01-01',
        sport: 'run',
        name: '10km 有氧跑',
        durationMin: 48,
        distanceKm: 10,
        tss: 66,
        estKcal: 714,
        source: 'icu',
      },
      {
        id: 'xs_tri_swim',
        date: '2027-01-02',
        sport: 'swim',
        name: '早课游泳 2000m',
        durationMin: 42,
        distanceKm: 2.0,
        tss: 50,
        estKcal: 390,
        source: 'icu',
      },
    ],
  });
  assert.equal(triCtx.promptBriefZh.includes('【铁三 / 跨项训练负荷（游·骑·跑全身统筹）】'), true);
  assert.equal(triCtx.promptBriefZh.includes('骑+跨项合计：近3天 116 TSS / 近7天 116 TSS'), true);
  assert.equal(triCtx.promptBriefEn.includes('[Triathlon / Multi-Sport Systemic Load (Swim · Bike · Run)]'), true);

  // 101f. Daily Nutrition Dashboard auto-adds today's swim/run expenditure & carbs + store CRUD
  const triUser = createUserAccount({
    account: `triathlete_0574_${Date.now()}_${Math.random().toString(36).slice(2, 6)}@test.local`,
    accountKind: 'email',
    passwordHash: 'h',
    nickname: '0574YuRen',
  });
  const baseDash = buildNutritionDashboardForUser(triUser.id, '2027-01-02', 0, 0, true);
  upsertCrossSportActivities(triUser.id, [
    {
      id: 'xs_today_run',
      date: '2027-01-02',
      sport: 'run',
      name: '晨跑 12km',
      durationMin: 56,
      distanceKm: 12,
      tss: 78,
      estKcal: 800,
      isQuality: true,
      source: 'icu',
    },
  ]);
  const triDash = buildNutritionDashboardForUser(triUser.id, '2027-01-02', 0, 0, true);
  assert.ok(
    triDash.budget.targetKcal >= baseDash.budget.targetKcal + 700,
    `Expected daily targetKcal to rise by ~800 kcal after 12km run (${baseDash.budget.targetKcal} -> ${triDash.budget.targetKcal})`
  );
  assert.ok(triDash.budget.workSource.includes('跑步「晨跑 12km」'));
  assert.equal(getSafeClientState(triUser.id).crossSportActivities?.length, 1);
  assert.equal(deleteCrossSportActivity(triUser.id, 'xs_today_run'), true);
  assert.equal(getUserState(triUser.id).crossSportActivities?.length, 0);
}

// 102. Honeymoon -> Post-Honeymoon Quota, 7-Day Trial Annual Credit, Aerobic-Only FTP Limiter, 45d eFTP Window & Hike Filter
await (async () => {
  const {
    HONEYMOON_TOTAL_FREE_TURNS,
    POST_HONEYMOON_DAILY_FREE_TURNS,
  } = await import('../coachChat.ts');
  const {
    resolveTrialToAnnualCreditYuan,
  } = await import('../../services/wechatPay.ts');
  const {
    computeClientTrialUpgradeCreditYuan,
  } = await import('../../../src/components/ProUpgradeDialog.tsx');
  const {
    detectRecentFtpBreakthroughSignal,
  } = await import('../../../src/utils/coachingLoopMatcher.ts');
  const {
    buildBoostFtpDiagnosisCard,
  } = await import('../../coach/tools/periodizationTools.ts');

  // 102a. 8-Turn Honeymoon (3/day) -> Post-Honeymoon (1/day)
  assert.equal(HONEYMOON_TOTAL_FREE_TURNS, 8);
  assert.equal(POST_HONEYMOON_DAILY_FREE_TURNS, 1);
  const qHoneymoonDay3 = resolveCoachChatQuota(
    {
      date: '2027-01-02',
      turnsUsedToday: 1,
      totalTurnsUsed: 7, // 6 prior + 1 today -> priorDaysTurns = 6 < 8
      messages: [],
    },
    '2027-01-02',
    false
  );
  assert.equal(qHoneymoonDay3.limit, 3);
  assert.equal(qHoneymoonDay3.remaining, 2);
  assert.equal(qHoneymoonDay3.honeymoonRemaining, 1);

  const qPostHoneymoon = resolveCoachChatQuota(
    {
      date: '2027-01-02',
      turnsUsedToday: 3,
      totalTurnsUsed: 9, // 9 prior turns by tomorrow (2027-01-03)
      messages: [],
    },
    '2027-01-03',
    false
  );
  assert.equal(qPostHoneymoon.limit, 1);
  assert.equal(qPostHoneymoon.remaining, 1);
  assert.equal(qPostHoneymoon.honeymoonRemaining, 0);

  const qPostHoneymoonExhausted = resolveCoachChatQuota(
    {
      date: '2027-01-03',
      turnsUsedToday: 1,
      totalTurnsUsed: 10,
      messages: [],
    },
    '2027-01-03',
    false
  );
  assert.equal(qPostHoneymoonExhausted.limit, 1);
  assert.equal(qPostHoneymoonExhausted.remaining, 0);

  // 102b. 7-Day Trial Pass (`pro_race`) 100% credit toward Annual (`pro_year`) + contextual SKU defaults
  const nowMs = Date.parse('2027-01-02T10:00:00.000Z');
  const trialOrders = [
    {
      sku: 'pro_race',
      amountYuan: 8.9,
      status: 'paid',
      createdAt: '2027-01-01T08:00:00.000Z',
    },
  ];
  const creditWithin7d = resolveTrialToAnnualCreditYuan({
    membership: 'pro_race',
    proExpiresAt: '2027-01-08T08:00:00.000Z',
    orders: trialOrders,
    promoActive: true,
    nowMs,
  });
  assert.equal(creditWithin7d, 8.9);
  assert.equal(
    computeClientTrialUpgradeCreditYuan({
      membership: 'pro_race',
      proExpiresAt: '2027-01-08T08:00:00.000Z',
      orders: trialOrders.map((o, i) => ({ ...o, orderNo: `ORD_${i}`, channel: 'wechat' })),
      usePromoPrice: true,
      nowMs,
    }),
    8.9
  );
  const annualPriced = resolveWechatPaySkuAmount('pro_year', true, creditWithin7d);
  assert.equal(annualPriced.baseAmountYuan, 89);
  assert.equal(annualPriced.creditAppliedYuan, 8.9);
  assert.equal(annualPriced.amountYuan, 80.1);
  assert.equal(annualPriced.amountFen, 8010);

  // Once annual is already paid after the trial, credit resets to 0
  const creditAfterAnnualConsumed = resolveTrialToAnnualCreditYuan({
    membership: 'pro',
    proExpiresAt: '2028-01-08T08:00:00.000Z',
    orders: [
      ...trialOrders,
      {
        sku: 'pro_year',
        amountYuan: 80.1,
        status: 'paid',
        createdAt: '2027-01-02T09:00:00.000Z',
      },
    ],
    promoActive: true,
    nowMs,
  });
  assert.equal(creditAfterAnnualConsumed, 0);

  // Expired >7d trial gets 0 credit
  assert.equal(
    resolveTrialToAnnualCreditYuan({
      membership: 'free',
      proExpiresAt: '2026-12-20T08:00:00.000Z',
      orders: [
        {
          sku: 'pro_race',
          amountYuan: 8.9,
          status: 'paid',
          createdAt: '2026-12-13T08:00:00.000Z',
        },
      ],
      promoActive: true,
      nowMs,
    }),
    0
  );

  // Contextual SKU routing: execution locks & active trial default to Annual; exploratory banners keep 7d trial
  assert.equal(resolveDefaultProSku('free', 'plan_apply_4wk'), 'pro_year');
  assert.equal(resolveDefaultProSku('free', 'week_plan_apply'), 'pro_year');
  assert.equal(resolveDefaultProSku('pro_race', 'header_badge'), 'pro_year');
  assert.equal(resolveDefaultProSku('free', 'radar_banner'), 'pro_race');

  // 102c. Aerobic-Only FTP Limiter Alignment: `sprint` overall hexagon weakness never hijacks FTP diagnosis
  const sprintWeakAudit: any = {
    totalRides: 10,
    totalHours: 16,
    weeklyAvgHours: 6.5,
    totalTss: 820,
    ridesWithPower: 10,
    longestRideSec: 9000,
    longestRideKm: 75,
    maxElevationM: 900,
    hasOver2h30Ride: true,
    zonePct: { endurance: 0.78, tempoThreshold: 0.17, highIntensity: 0.05 },
    diagnosisTag: 'balanced',
    summaryNote: '',
    habitProfile: {
      weekdayRideCounts: { 2: 4, 4: 4, 6: 4, 7: 4 },
      preferredWeekdays: [2, 4, 6, 7],
      typicalWeekdayMaxMin: 75,
      typicalWeekendMaxMin: 150,
    },
    abilityProfile: {
      dimensions: [
        { key: 'sprint', label: '冲刺爆发', score: 28, wattsPerKg: 9.1, rawWatts: 550, note: '' },
        { key: 'anaerobic', label: '无氧容量', score: 42, wattsPerKg: 5.5, rawWatts: 330, note: '' },
        { key: 'vo2max', label: '最大摄氧', score: 51, wattsPerKg: 4.1, rawWatts: 246, note: '' },
        { key: 'threshold', label: '乳酸阈值', score: 66, wattsPerKg: 3.6, rawWatts: 216, note: '' },
        { key: 'durability', label: '有氧抗衰', score: 64, wattsPerKg: 3.1, rawWatts: 186, note: '' },
        { key: 'climbing', label: '爬坡功重', score: 63, wattsPerKg: 3.6, rawWatts: 216, note: '' },
      ],
      strength: { key: 'threshold', label: '乳酸阈值', score: 66, wattsPerKg: 3.6, rawWatts: 216, note: '' },
      limiter: { key: 'sprint', label: '冲刺爆发', score: 28, wattsPerKg: 9.1, rawWatts: 550, note: '' },
      summaryNote: '',
    },
  };
  const aerobicDiag = buildBoostFtpDiagnosisCard({
    activities: [],
    ftp: 216,
    weightKg: 60,
    todayYmd: '2027-01-02',
    ctl: 48,
    tsb: 2,
    locale: 'zh',
    audit: sprintWeakAudit,
  });
  const limiterChip = aerobicDiag.structuredCard.statusChips?.find((c) => c.label === '提瓦限速');
  assert.ok(limiterChip, 'Expected aerobic FTP limiter status chip');
  assert.equal(
    limiterChip!.value.includes('最大摄氧') || limiterChip!.value.includes('VO2max'),
    true,
    `Expected VO2max aerobic limiter, got ${limiterChip!.value}`
  );
  assert.equal(aerobicDiag.recommendedStimulus, 'vo2max');
  assert.equal(aerobicDiag.reply.includes('冲刺'), false, 'FTP boost diagnosis must not blame 5s sprint');

  // 102d. 45-Day `.FIT` eFTP Breakthrough Window catches 32-day-old batch import while isolating Strava
  const fit32dAgo: any = {
    id: 'fit_32d',
    name: 'Morning Climb FIT',
    date: '2026-12-01',
    sportType: 'Ride',
    originProvider: 'fit_upload',
    isStravaDerived: false,
    movingSec: 3600,
    distanceKm: 32,
    elevationM: 520,
    avgWatts: 215,
    npWatts: 228,
    intensityFactor: 1.14,
    tss: 130,
    workKj: 774,
    cpWindows: { '1200': { watts: 240 } },
    workBlocks: [],
    stimulusClass: 'tempo_threshold',
    countsAsQuality: true,
  };
  const btSig = detectRecentFtpBreakthroughSignal({
    activities: [fit32dAgo],
    currentFtp: 200,
    todayYmd: '2027-01-02',
  });
  assert.ok(btSig, '32-day-old FIT upload should trigger 1-tap eFTP breakthrough chip within 45d window');
  assert.equal(btSig!.suggestedFtp, 228);

  // 102e. Casual `<25 TSS` `other_endurance` hike/walk does not hijack Coach opening greeting
  const hikeHook = buildCoachOpeningHook({
    todayYmd: '2027-01-02',
    locale: 'zh',
    icuConnected: true,
    stravaConnected: false,
    profile: { ftp: 240, weightKg: 65, membership: 'free' } as any,
    activities: [fit32dAgo],
    suppressPostRideGreeting: true,
    scheduledWorkouts: [],
    crossSportActivities: [
      {
        id: 'xs_lunch_hike',
        date: '2027-01-02',
        sport: 'other_endurance',
        name: 'Lunch 徒步',
        durationMin: 25,
        distanceKm: 2.1,
        tss: 10,
        estKcal: 110,
        source: 'icu',
      },
    ],
  });
  assert.equal(hikeHook.message.includes('跨项'), false, '10 TSS lunch walk must not hijack coach greeting');
  assert.equal(hikeHook.eyebrow.includes('游/跑7天'), false, '10 TSS lunch walk must not add cross-sport eyebrow badge');

  const swimHook = buildCoachOpeningHook({
    todayYmd: '2027-01-02',
    locale: 'zh',
    icuConnected: true,
    stravaConnected: false,
    profile: { ftp: 240, weightKg: 65, membership: 'free' } as any,
    activities: [fit32dAgo],
    suppressPostRideGreeting: true,
    scheduledWorkouts: [],
    crossSportActivities: [
      {
        id: 'xs_morning_swim',
        date: '2027-01-02',
        sport: 'swim',
        name: '早课游泳 2000m',
        durationMin: 42,
        distanceKm: 2.0,
        tss: 50,
        estKcal: 390,
        source: 'icu',
      },
    ],
  });
  assert.equal(swimHook.eyebrow.includes('游/跑7天 +50 TSS'), true, 'Real swim session should surface in cross-sport eyebrow');
  assert.equal(swimHook.message.includes('42 分钟游泳'), true, 'Real swim session should surface in rest-day greeting');
})();

// 103. Hypothetical Meal Guard (`alreadyConsumedByRider: false`) & Quality Workout Pick Card Binding
await (async () => {
  // 103a. Hypothetical / coach-recommended meals (`alreadyConsumedByRider: false`) must NEVER create a meal proposal
  const actionRt = createCoachActionToolRuntime({
    todayYmd: '2027-01-02',
    defaultSlot: 'snack',
    defaultRawText: '帮我算一下这场骑后的恢复餐碳蛋比例怎么吃',
    weightKg: 75,
    locale: 'zh',
  });
  const hypoRes = actionRt.execute('log_meal_entry', {
    alreadyConsumedByRider: false,
    slot: 'snack',
    rawText: '骑后恢复餐：米饭200g、鸡胸肉150g',
    items: [
      { name: '米饭', portion: '200g', kcal: 232, carbG: 52, proteinG: 5, fatG: 1 },
      { name: '鸡胸肉', portion: '150g', kcal: 248, carbG: 0, proteinG: 47, fatG: 5 },
    ],
  });
  assert.equal(hypoRes.ok, false, 'Hypothetical recommended meal must be rejected by log_meal_entry');
  assert.equal(actionRt.getMealLog(), null, 'Rejected hypothetical meal must leave mealProposal null');

  const realRes = actionRt.execute('log_meal_entry', {
    alreadyConsumedByRider: true,
    slot: 'lunch',
    rawText: '400g馒头和2块大排',
    items: [
      { name: '馒头', portion: '400g', kcal: 892, carbG: 176, proteinG: 29, fatG: 2 },
      { name: '大排', portion: '2块', kcal: 450, carbG: 0, proteinG: 30, fatG: 35 },
    ],
  });
  assert.equal(realRes.ok, true);
  assert.equal(realRes.totalKcal, 1342);
  assert.ok(actionRt.getMealLog());

  // 103b. Quality `pick_workout_for_date` candidate still binds `recommendedWorkoutId` even when JSON omits it
  const sstWorkout: any = {
    id: 'sst_60_galena_mini',
    name: '甜区强化 60m · Galena Mini',
    description: '3x12m Sweet Spot',
    category: 'sweetspot',
    source: 'CyclingHub',
    sportType: 'bike',
    tags: ['sweetspot'],
    duration_seconds: 3600,
    normalized_power_pct: 0.86,
    tss: 74,
    blocks: [
      { type: 'Warmup', duration: 600, powerLow: 0.5, powerHigh: 0.7 },
      { type: 'SteadyState', duration: 2400, power: 0.88 },
      { type: 'Cooldown', duration: 600, powerLow: 0.6, powerHigh: 0.45 },
    ],
    raw_zwo_file: '',
  };
  const chatOut = await generateDailyCoachChatReply({
    message: '今天状态满血，推荐一节 60 分钟甜区课',
    todayYmd: '2027-01-02',
    localHour: 15,
    ftp: 260,
    weightKg: 70,
    isPro: true,
    recentActivities: [],
    scheduledWorkouts: [],
    history: [],
    candidateWorkouts: [sstWorkout],
    catalogWorkouts: [sstWorkout],
    locale: 'zh',
    llmCaller: async (req) => {
      req.onToolCall?.('pick_workout_for_date', {
        date: '2027-01-02',
        durationMin: 60,
        focus: 'sweetspot',
      });
      return {
        live: true,
        text: JSON.stringify({
          intent: 'workout_recommend',
          reply: '今天状态很新鲜，推荐上 60 分钟的甜区强化 60m · Galena Mini（约 224W）🎯',
          userReaction: '🚴',
          structuredCard: null,
          recommendedWorkoutId: null,
          recommendedTargetDate: null,
          consultativeOnly: true,
        }),
      };
    },
  });
  assert.equal(
    chatOut.recommendedWorkoutId,
    'sst_60_galena_mini',
    'Non-aerobic safe pick from pick_workout_for_date must bind to recommendedWorkoutId when omitted in JSON'
  );
})();

resetMultiUserDbCache();
fs.rmSync(tmpDir, { recursive: true, force: true });
console.log('✅ ALL 100 TRAINING SCIENCE, GEMINI COACH GATEWAY + STEPFUN AUTO-FALLBACK + Z2 INTENSITY ANCHOR + ZERO-😊 EXEMPLARS, ZWIFT DIRECTORY IMPORT + ICU STUB RESCUE + WELLNESS CTL/ATL/TSB BACKFILL, 7-CLASS FUEL TAXONOMY (0G COFFEE LIQUID / CHEW / OAT BAR / MANTOU) + EVENING CAF LOCK + 1:1 TIMELINE PARITY, SEMANTIC REAL-FOOD FUELING TIMING (ZERO-根 + LONG-Z2 + LLM DRINK-MIX DEDUP), THIN-BRAIN FUNCTION ACTION TOOLS + 1S THUMBS FEEDBACK FLYWHEEL (STEP 3/3), WEEKLY TRAINING BUDGET + HARD_VETO/SOFT_CAUTION TWO-TIER RISK CONTROL + ALL-WAVEFORM DURATION PRECISION (STEP 2/3), STRUCTURED WORKOUT PROTOCOL & RECEIPT-LOCKED COMPILER (STEP 1/3), ZERO-REGEX COACH QUALITY POLISH (VETERAN BAILOUT PERSONA + OPEN FUEL PANTRY TOOLS + SPARSE-HISTORY HABIT HONESTY + MULTI-LAYER NEWLINE NORMALIZATION), COACH ESCAPED-NEWLINE SANITIZER + ANTI-CRAWLER/BOT PROTECTION & RATE LIMITER, FTP MATH GUARD + DUAL-SOURCE DAILY REPORT DEDUP + IN-PLACE MEAL AMENDMENT, COACH TRUST & RESPONSE FINGERPRINT + PENDING LOOPS + A/B NEGOTIATION + GOLD EXEMPLARS + FEEDBACK FLYWHEEL, LOGGED-ONLY NUTRITION WEIGHTING & MULTI-DAY WELLNESS/EF TRAJECTORY, STRAVA AI/LLM HARD ISOLATION COMPLIANCE, CROSS-SOURCE DEDUP + SQLITE ORPHAN CLEANUP, 4D PERIODIC REVIEW & YEARLY EDITORIAL REPORT, PER-100G MEAL PARSER + CACHE + AUTO-HEAL, CALENDAR DELETE + ICU AUTO-SYNC + 1-CLICK UNDO, COACHBRAIN DIETARY FUELING PLUGIN & TOOL PARITY, LLM WORKOUT MULTI-GEL & SQLITE CACHE, UNIFIED SUPPLEMENT CABINET & EMPTY-PANTRY FUNNEL, MOBILE CHAT POST-SEND RETENTION & AUTO-COLLAPSE, SQLITE WAL INCREMENTAL PERSISTENCE, UNIFIED COACH-HOMEPAGE ARBITRATOR, HOMEPAGE FIRST-SCREEN ZERO-JUMP HYDRATION & CHAT RETENTION, 1:1 TITLE-BLOCK SYNTHESIS & MULTI-DAY BLOCK FATIGUE GUARD, GEL PANTRY BRAIN & UNIVERSAL AI TOOLSET, PERIODIC REVIEWS & WEEKLY PUSH/MAILER, AI COACH JSON RESCUE, CUSTOM GEL PANTRY & MULTI-GEL MIX PLANNER, 4-WEEK BLOCK CHECK-IN & WEEK 1 UNLOCK, SCHEDULED WORKOUT IDEMPOTENT DEDUP, SCHEDULED WORKOUT AUTO-RECONCILE & UNDO/ICU CLEANUP, SCHEDULED CALENDAR COURSE COACHING & 48H HABIT GUARD, SAME-MEAL CLONE & LATE-NIGHT GAP-FILL, VOICE ASR WAV ENCODER, POST-RIDE RECOVERY FUEL, FATIGUE DOWNGRADE GUARD, ON-BIKE FUELING, RECOVERY CALIBRATION, FAT-LOSS C/P/F PERIODIZATION, DIETARY PREFERENCE MEMORY, ONBOARDING TAKEOVER & 7D PAYOFF, RIDE EXECUTION WINS, QUICK SAVE TO FOOD LIBRARY, SMART SUPPLEMENT REMINDERS, COMBO FOOD + MICRONUTRIENT BINDING, LLM-FIRST STRUCTURED ACTIONS, BIDIRECTIONAL HABIT-ALIGNED COACH-CALENDAR SCHEDULING, PWA + STRAVA COACH WRITEBACK + LEG-FEEL CHECKIN, STRENGTH & MICRONUTRIENT LOGGING, FIT/FIT.GZ/NO-POWER PARSER, ICU STREAM MERGE, ZWIFT DIRECT-SYNC, DAILY COACH CHAT & E2E REGRESSION ASSERTIONS PASSED!');
