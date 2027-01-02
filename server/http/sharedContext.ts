/**
 * Shared HTTP Context, Caches, Nutrition/Writeback Builders & Weekly Digest Scheduler
 * for CyclingHub BFF domain route modules (`server/routes/*`).
 */
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { API_SECURITY_HEADERS } from './botProtection.ts';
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
import { resolveEffectiveDailySupplements } from '../../src/utils/dailySupplements.ts';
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



export interface ApiRequestContext {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  parsedUrl: URL;
  pathname: string;
  allowOrigin: string;
}

export interface AuthedApiRequestContext extends ApiRequestContext {
  authUser: StoredUserAccount;
  uid: string;
  buildNutritionDashboardForDate: (
    dateYmd: string,
    extraKj?: number,
    extraMin?: number,
    includePlanned?: boolean
  ) => DailyNutritionDashboard;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = fs.existsSync(path.join(process.cwd(), 'public', 'data'))
  ? process.cwd()
  : path.resolve(__dirname, '..', '..');

let catalogCache: Workout[] | null = null;
export const voiceTranscribeRateMap = new Map<string, number[]>();
export const icuChatCalendarRefreshAt = new Map<string, number>();
export function loadServerWorkoutCatalog(): Workout[] {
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

export function hydrateWorkoutServerSide(workout: Workout): Workout {
  let hydrated = workout;
  if ((!hydrated.blocks || hydrated.blocks.length === 0) && hydrated.chunk) {
    const chunkPath = path.join(repoRoot, 'public', 'data', 'chunks', `${hydrated.chunk}.json`);
    if (fs.existsSync(chunkPath)) {
      const chunkMap = JSON.parse(fs.readFileSync(chunkPath, 'utf-8'));
      const entry = chunkMap[hydrated.id];
      if (entry?.blocks) {
        hydrated = {
          ...hydrated,
          description: hydrated.hasCoachNote
            ? hydrated.description
            : entry.description || hydrated.description,
          blocks: entry.blocks,
        };
      }
    }
  }
  return healWorkoutObject(hydrated).workout;
}

export function getClientIp(req: http.IncomingMessage): string {
  const fwd = req.headers['x-forwarded-for'];
  const raw = Array.isArray(fwd) ? fwd[0] : fwd;
  if (raw) return raw.split(',')[0].trim().slice(0, 64);
  return String(req.socket.remoteAddress || '').slice(0, 64);
}

export function sendJson(
  res: http.ServerResponse,
  status: number,
  payload: unknown,
  origin: string,
  extraHeaders?: Record<string, string | string[]>
) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-File-Name, X-Timezone-Offset-East, X-Locale',
    ...API_SECURITY_HEADERS,
    ...(extraHeaders || {}),
  });
  res.end(JSON.stringify(payload));
}

export function resolveRequestLocale(
  req: http.IncomingMessage,
  parsedUrl: URL,
  body?: any
): 'zh' | 'en' {
  const fromBody = typeof body?.locale === 'string' ? body.locale : '';
  const fromQuery = parsedUrl.searchParams.get('lang') || '';
  const rawHeader = req.headers['x-locale'];
  const fromHeader = Array.isArray(rawHeader) ? rawHeader[0] || '' : rawHeader || '';
  const candidate = (fromBody || fromQuery || fromHeader).trim().toLowerCase();
  return candidate.startsWith('en') ? 'en' : 'zh';
}

const HEX_DIM_EN: Record<HexagonDimensionKey, { label: string; shortLabel: string }> = {
  sprint: { label: 'Sprint (≤15s)', shortLabel: 'Sprint' },
  anaerobic: { label: 'Anaerobic (30s–1m)', shortLabel: 'Anaerobic' },
  vo2max: { label: 'VO2max (5m)', shortLabel: 'VO2max' },
  threshold: { label: 'Threshold (FTP)', shortLabel: 'Threshold' },
  durability: { label: 'Durability (60m)', shortLabel: 'Durability' },
  climbing: { label: 'Climbing (20m W/kg)', shortLabel: 'Climbing' },
};

const RIDER_SUMMARY_EN: Record<string, string> = {
  'All-Rounder':
    'Highly balanced across all six energy systems with no major limiter — ready for flat surges, rolling hills, and sustained climbs.',
  Sprinter:
    'Standout neuromuscular and short-duration punch makes you dangerous in bunch sprints and crits; lifting threshold helps you arrive fresh for the final 500m.',
  Puncheur:
    'Built for 1–5 minute steep efforts, repeated attacks, and variable pacing — ideal for classics-style rollers and breakaways.',
  'GC Contender':
    'High threshold cruising, strong climbing W/kg, and solid late-ride durability — classic stage-race and mountainous Gran Fondo engine.',
  'Pure Climber':
    'Exceptional climbing power-to-weight and sustained uphill output — steeper gradients play directly to your strengths.',
  'Endurance Randonneur':
    'Low cardiac drift and minimal late-ride fade shine past hour three; raising threshold and VO2max ceilings lifts your cruising speed.',
  'TT Specialist':
    'Deep lactate-threshold sustainability engineered for steady solo pacing, time trials, and high-speed aero pulls.',
  'Rouleur / Diesel':
    'Durable threshold paired with relentless fatigue resistance — built for headwinds, pacelines, and fast centuries.',
  'All-Terrain Attack':
    'Strong 5-minute VO2max and aerobic bridge capacity let you follow accelerations and launch decisive moves over rolling terrain.',
};

export function localizeHexagonDimNoteEn(key: HexagonDimensionKey, note?: string): string | undefined {
  if (!note) return undefined;
  if (!/[\u4e00-\u9fa5]/.test(note)) return note;
  if (/1Hz/.test(note)) {
    return 'Some high-power rides are still awaiting 1Hz stream sync; conservative estimate used until re-synced.';
  }
  if (key === 'sprint') return 'Few all-out 5–15s sprint efforts in the past year; estimated from FTP baseline.';
  if (key === 'anaerobic') return 'Few all-out 30s–1m anaerobic efforts in the past year; estimated from FTP baseline.';
  if (key === 'vo2max') return 'No continuous 5-min peak window yet; estimated from shorter windows / FTP.';
  if (key === 'durability') return 'Limited 90m+ long rides with power streams; durability confidence is moderate/low.';
  if (key === 'climbing') {
    const m = note.match(/(\d+)\s*m/);
    return m
      ? `Mostly flat riding over the past year (~${m[1]}m gain per 100km); climbing bonus kept conservative.`
      : 'Mostly flat riding over the past year; climbing bonus kept conservative.';
  }
  return undefined;
}

export function localizeHexagonReportEn(report: HexagonReport, cohort: CohortFilter): HexagonReport {
  const dimensions = report.dimensions.map((d) => ({
    ...d,
    label: HEX_DIM_EN[d.key]?.label || d.label,
    shortLabel: HEX_DIM_EN[d.key]?.shortLabel || d.shortLabel,
    note: localizeHexagonDimNoteEn(d.key, d.note),
  }));
  const strength = dimensions.find((d) => d.key === report.strength.key) || dimensions[0];
  const limiter = dimensions.find((d) => d.key === report.limiter.key) || dimensions[0];
  const cohortParts = [
    cohort.province === '全国' ? 'All Regions' : cohort.province,
    cohort.gender === 'ALL' ? 'All Genders' : cohort.gender === 'M' ? 'Men' : 'Women',
    cohort.weightBand === 'ALL' ? 'All Weights' : `${cohort.weightBand}kg`,
    cohort.ageGroup === 'ALL' ? 'All Ages' : `${cohort.ageGroup} yrs`,
  ];
  const n = report.benchmarkMeta.empiricalSampleN;
  const priorPct = report.benchmarkMeta.priorWeightPct;
  const empPct = Math.max(0, 100 - priorPct);
  const rides = report.benchmarkMeta.eligibleActivityCount;
  const streamMatch = report.benchmarkMeta.transparencyNote.match(/含\s*(\d+)\s*场\s*1Hz/);
  const streamedCount = streamMatch ? Number(streamMatch[1]) : 0;
  const transparencyNote =
    n === 0
      ? `Based on ${rides} rides over the past year (${streamedCount} with 1Hz peak power streams), benchmarked against GoldenCheetah OpenData (n=216) and Cycling Analytics published percentiles; non-Strava peer samples blend in automatically via Bayesian weighting.`
      : `Based on ${rides} rides over the past year (${streamedCount} with 1Hz peak power streams), blended with ${n} anonymized non-Strava peer samples (${empPct}% peer weight + ${priorPct}% published reference prior).`;

  return {
    ...report,
    riderType: report.riderTypeEn || report.riderType,
    riderSummary: RIDER_SUMMARY_EN[report.riderTypeEn] || RIDER_SUMMARY_EN['All-Rounder'],
    dimensions,
    strength,
    limiter,
    cohortLabel: cohortParts.join(' · '),
    benchmarkMeta: {
      ...report.benchmarkMeta,
      transparencyNote,
    },
  };
}

export function hasChineseChars(text?: string | null): boolean {
  return Boolean(text && /[\u4e00-\u9fa5]/.test(text));
}

export async function executeWritebackEn(
  userId: string,
  params: {
    activity: ActivityRecord;
    existingDescription?: string;
    dryRun?: boolean;
    forceRewrite?: boolean;
    settingsOverride?: Partial<StravaWritebackSettings>;
  }
) {
  const st = getUserState(userId);
  const activity = params.activity;
  const settings: StravaWritebackSettings = {
    ...st.stravaWritebackSettings,
    ...(params.settingsOverride || {}),
  };

  let aiOneLiner: string | undefined;
  const hasCachedEnReview = Boolean(activity.aiReview && !/[\u4e00-\u9fa5]/.test(activity.aiReview));
  const needsAiOneLiner =
    !hasCachedEnReview &&
    settings.includeCoachNote !== false &&
    (settings.template === 'detailed' ||
      (settings.template === 'custom' && /\{(ai_comment|ai点评|coach|私教)\}/i.test(settings.customTemplate || '')));
  if (needsAiOneLiner) {
    // 100% deterministic local physiological/power rule engine — zero external LLM calls.
    const blockSummary = (activity.workBlocks || [])
      .slice(0, 2)
      .map((b) => `${Math.round(b.durationSec / 60)}m@${Math.round(b.pctFtp ?? 90)}%`)
      .join(' + ');
    const aiRes = await generateRiduckOneLiner(
      {
        name: activity.name,
        avgWatts: activity.avgWatts,
        npWatts: activity.npWatts,
        intensityFactor: activity.intensityFactor,
        tss: activity.tss,
        workKj: activity.workKj,
        movingSec: activity.movingSec,
        elevationM: activity.elevationM,
        decouplingPct: activity.decouplingPct,
        weightKg: st.profile.weightKg,
        ftp: st.profile.ftp,
        stimulusClass: activity.stimulusClass,
        countsAsQuality: activity.countsAsQuality,
        workBlocks: activity.workBlocks,
        blockSummary,
        isStravaDerived: activity.isStravaDerived,
      },
      'en'
    );
    aiOneLiner = aiRes.text;
  }

  const { blockText, payloadHash } = renderRiduckBlock(activity, settings, {
    aiOneLiner,
    locale: 'en',
  });

  if (params.dryRun || !st.connections.strava.connected || !activity.stravaActivityId) {
    let resolvedNote = '';
    let fetchedFromStrava = false;
    let hasExistingReportOnStrava = false;
    if (typeof params.existingDescription === 'string') {
      resolvedNote = extractUserHandwrittenNote(params.existingDescription).userNote;
    } else {
      const previewProbe = await executeRiduckWriteback(userId, {
        activity,
        dryRun: true,
      });
      resolvedNote = previewProbe.sourceUserNote || '';
      fetchedFromStrava = Boolean(previewProbe.fetchedFromStrava);
      hasExistingReportOnStrava = Boolean(previewProbe.hasExistingReportOnStrava);
    }
    const merge = mergeStravaDescription({
      existingDescription: resolvedNote,
      blockText,
      payloadHash,
      position: settings.position,
      forceRewrite: true,
    });
    return {
      mode: 'preview' as const,
      blockText,
      mergedDescription: merge.mergedDescription,
      changed: merge.changed,
      skippedReason: merge.skippedReason,
      payloadHash,
      aiOneLiner,
      sourceUserNote: resolvedNote,
      fetchedFromStrava,
      hasExistingReportOnStrava,
    };
  }

  // Live Strava write in English (mirrors overseasRelay idempotency & opt-out guards)
  const stored = readConnectionTokens(userId, 'strava');
  if (!stored) throw new Error('Strava is not connected — please authorize first.');
  const doRelayFetch = async (url: string, init: RequestInit) => {
    if (cfg.overseasRelayUrl) {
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
  };

  let token = stored.accessToken;
  const nowSec = Math.floor(Date.now() / 1000);
  if ((!token || stored.expiresAt <= nowSec + 90) && stored.refreshToken) {
    const rResp = await doRelayFetch('https://www.strava.com/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: cfg.stravaClientId,
        client_secret: cfg.stravaClientSecret,
        grant_type: 'refresh_token',
        refresh_token: stored.refreshToken,
      }).toString(),
    });
    if (!rResp.ok) throw new Error(`Strava token refresh failed (${rResp.status})`);
    const rData: any = await rResp.json();
    token = String(rData.access_token);
    saveConnectionTokens(userId, 'strava', {
      accessToken: token,
      refreshToken: rData.refresh_token || stored.refreshToken,
      expiresAt: Number(rData.expires_at) || nowSec + 21600,
      athleteId: stored.athleteId,
    });
  }

  const stravaId = activity.stravaActivityId;
  const getResp = await doRelayFetch(`https://www.strava.com/api/v3/activities/${stravaId}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!getResp.ok) throw new Error(`Failed to fetch Strava activity (${getResp.status})`);
  const liveAct: any = await getResp.json();
  const extractedLive = extractUserHandwrittenNote(liveAct?.description || '');

  const merge = mergeStravaDescription({
    existingDescription: liveAct.description || '',
    blockText,
    payloadHash,
    position: settings.position,
    previouslyWrittenHash: activity.writebackHash,
    forceRewrite: params.forceRewrite,
  });

  const latestSt = getUserState(userId);
  if (!merge.changed) {
    latestSt.writebackLogs.unshift({
      id: `wb_${Date.now()}`,
      activityId: activity.id,
      activityName: activity.name,
      stravaActivityId: stravaId,
      template: settings.template,
      payloadHash,
      status: 'skipped',
      detail:
        merge.skippedReason === 'user_removed_block'
          ? 'Detected user removed report block; skipped to respect preference'
          : 'No changes detected; idempotent skip',
      timestamp: new Date().toISOString(),
    });
    latestSt.writebackLogs = latestSt.writebackLogs.slice(0, 30);
    saveUserState(userId, latestSt);
    return {
      mode: 'live' as const,
      ...merge,
      blockText,
      aiOneLiner,
      sourceUserNote: extractedLive.userNote,
    };
  }

  const putResp = await doRelayFetch(`https://www.strava.com/api/v3/activities/${stravaId}`, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ description: merge.mergedDescription }),
  });
  if (!putResp.ok) throw new Error(`Failed to update Strava description (${putResp.status})`);

  const actIdx = latestSt.activities.findIndex((a) => a.id === activity.id);
  if (actIdx >= 0) {
    latestSt.activities[actIdx].writebackStatus = 'written';
    latestSt.activities[actIdx].writebackHash = payloadHash;
  }
  latestSt.writebackLogs.unshift({
    id: `wb_${Date.now()}`,
    activityId: activity.id,
    activityName: activity.name,
    stravaActivityId: stravaId,
    template: settings.template,
    payloadHash,
    status: 'written',
    detail: 'Safely merged English report into Strava description (original notes preserved)',
    timestamp: new Date().toISOString(),
  });
  latestSt.writebackLogs = latestSt.writebackLogs.slice(0, 30);
  saveUserState(userId, latestSt);

  return { mode: 'live' as const, ...merge, blockText, aiOneLiner };
}

export async function readBodyBuffer(req: http.IncomingMessage, maxBytes = 25 * 1024 * 1024): Promise<Buffer> {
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

export async function readJsonBody<T = any>(req: http.IncomingMessage): Promise<T> {
  const buf = await readBodyBuffer(req);
  if (!buf.length) return {} as T;
  return JSON.parse(buf.toString('utf-8')) as T;
}

export function getAuthUser(req: http.IncomingMessage): StoredUserAccount | null {
  const rawToken = readSessionTokenFromReq(req);
  return resolveSessionUser(rawToken);
}

export function buildNutritionDashboardForUser(
  userId: string,
  dateYmd: string,
  extraKj = 0,
  extraMin = 0,
  includePlanned = false
): DailyNutritionDashboard {
  const st = getUserState(userId);
  const dayActivities = st.activities.filter((a) => a.date === dateYmd);
  const appliedPlan = st.activePlan?.appliedToCalendar === true ? st.activePlan : null;
  const plannedDay = appliedPlan?.days.find((d) => d.date === dateYmd) || null;
  const scheduledToday = (st.scheduledWorkouts || []).filter(
    (s) => s && s.date === dateYmd && s.status !== 'skipped'
  );

  const todayYmdCn = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  const isPastDate = dateYmd < todayYmdCn;
  let plannedRideEstimate: DailyNutritionDashboard['plannedRideEstimate'] = undefined;
  let scheduledIsQuality = false;
  if (dayActivities.length === 0 && !isPastDate) {
    if (plannedDay && plannedDay.dayType !== 'rest' && (plannedDay.nutrition?.trainingKj || 0) > 0) {
      const durSec = plannedDay.workout?.duration_seconds || (plannedDay.dayType === 'long' ? 10800 : 3600);
      plannedRideEstimate = {
        title: plannedDay.title,
        kj: Math.round(plannedDay.nutrition.trainingKj || 0),
        durationMin: Math.round(durSec / 60),
        included: Boolean(includePlanned),
        isQuality: plannedDay.dayType === 'quality',
      };
    } else if (scheduledToday.length > 0) {
      const estTotal = scheduledToday.reduce(
        (acc, item) => {
          const est = estimateWorkoutTssAndKj(item.workout, st.profile.ftp);
          return {
            kj: acc.kj + est.kj,
            min: acc.min + Math.round(est.durationSec / 60),
            isQuality: acc.isQuality || est.isQuality,
          };
        },
        { kj: 0, min: 0, isQuality: false }
      );
      scheduledIsQuality = estTotal.isQuality;
      if (estTotal.kj > 0) {
        plannedRideEstimate = {
          title: scheduledToday[0].title,
          kj: Math.round(estTotal.kj),
          durationMin: estTotal.min,
          included: Boolean(includePlanned),
          isQuality: estTotal.isQuality,
        };
      }
    }
  }

  const usePlannedPlanDay = Boolean(
    includePlanned && !isPastDate && dayActivities.length === 0 && plannedDay && plannedDay.dayType !== 'rest'
  );
  const useScheduledEstimate = Boolean(
    includePlanned && !isPastDate && dayActivities.length === 0 && !usePlannedPlanDay && scheduledToday.length > 0
  );
  const safeExtraKj = Math.max(0, Number(extraKj) || 0);
  const safeExtraMin = safeExtraKj > 0 ? Math.max(0, Number(extraMin) || 0) : 0;
  const todayCrossSport = (st.crossSportActivities || []).filter(
    (c) => c && typeof c.date === 'string' && c.date.slice(0, 10) === dateYmd
  );
  const crossSportKcal = todayCrossSport.reduce(
    (sum, c) => sum + Math.max(0, Math.round(Number(c.estKcal) || 0)),
    0
  );
  const crossSportMin = todayCrossSport.reduce(
    (sum, c) => sum + Math.max(0, Math.round(Number(c.durationMin) || 0)),
    0
  );
  const crossSportIsQuality = todayCrossSport.some((c) => Boolean(c.isQuality));
  const crossSportLabel =
    todayCrossSport.length === 1
      ? `${
          todayCrossSport[0].sport === 'run'
            ? '跑步'
            : todayCrossSport[0].sport === 'swim'
              ? '游泳'
              : '跨项'
        }「${todayCrossSport[0].name}」`
      : todayCrossSport.length > 1
        ? `当日 ${todayCrossSport.length} 场跑/游跨项`
        : '';

  const effectiveExtraKj =
    (useScheduledEstimate && plannedRideEstimate ? plannedRideEstimate.kj : 0) +
    safeExtraKj +
    crossSportKcal;
  const effectiveExtraMin =
    (useScheduledEstimate && plannedRideEstimate ? plannedRideEstimate.durationMin : 0) +
    safeExtraMin +
    crossSportMin;
  const effectiveExtraIsQuality = Boolean(
    (useScheduledEstimate && scheduledIsQuality) || crossSportIsQuality
  );
  const extraWorkLabelParts: string[] = [];
  if (useScheduledEstimate && plannedRideEstimate) {
    extraWorkLabelParts.push(`今日课表「${plannedRideEstimate.title}」`);
  }
  if (crossSportLabel) {
    extraWorkLabelParts.push(crossSportLabel);
  }
  if (safeExtraKj > 0 && extraWorkLabelParts.length === 0) {
    extraWorkLabelParts.push('手动补充消耗');
  }

  const prevDateYmd = addDaysYmd(dateYmd, -1);
  const nextDateYmd = addDaysYmd(dateYmd, 1);
  const prevWellness = (st.wellnessRecent || []).find((w) => w && w.date === prevDateYmd);
  const todayStrength = (st.strengthActivities || []).find((s) => s && s.date === dateYmd);
  const nextPlanDay = appliedPlan?.days.find((d) => d.date === nextDateYmd) || null;
  const nextSchedItem = (st.scheduledWorkouts || []).find(
    (s) => s && s.date === nextDateYmd && s.status !== 'skipped'
  );
  const tomorrowIsHardMorning = Boolean(
    (nextPlanDay && (nextPlanDay.dayType === 'quality' || nextPlanDay.dayType === 'long')) ||
      (nextSchedItem && (nextSchedItem.workout?.normalized_power_pct || 0) >= 0.8)
  );

  const budget = calculateGoalAwareDailyBudget({
    date: dateYmd,
    weightKg: st.profile.weightKg,
    gender: st.profile.gender,
    goal: st.nutritionGoal || 'maintain',
    customDeltaKcal: st.customDeficitKcal ?? null,
    dynamicDeficitProtectQuality: st.dynamicDeficitProtectQuality !== false,
    prevDaySteps: prevWellness?.steps ?? null,
    hasStrengthToday: Boolean(todayStrength),
    strengthFocus: todayStrength?.focus,
    tomorrowIsHardMorning,
    dayActivities,
    plannedDay: usePlannedPlanDay ? plannedDay : null,
    extraRideKj: effectiveExtraKj,
    extraRideMin: effectiveExtraMin,
    extraIsQuality: effectiveExtraIsQuality,
    extraWorkLabel: extraWorkLabelParts.length > 0 ? extraWorkLabelParts.join(' + ') : undefined,
  });
  const meals = st.nutritionLogs?.[dateYmd] || [];
  const consumed = {
    kcal: meals.reduce((s, m) => s + m.totalKcal, 0),
    carbG: meals.reduce((s, m) => s + m.carbG, 0),
    proteinG: meals.reduce((s, m) => s + m.proteinG, 0),
    fatG: meals.reduce((s, m) => s + m.fatG, 0),
  };
  const remaining = {
    kcal: budget.targetKcal - consumed.kcal,
    carbG: budget.carbTargetG - consumed.carbG,
    proteinG: budget.proteinTargetG - consumed.proteinG,
    fatG: budget.fatTargetG - consumed.fatG,
  };
  const micronutrients = Array.isArray(st.micronutrientLogs?.[dateYmd]) ? st.micronutrientLogs![dateYmd] : [];
  const yesterdayMicro = Array.isArray(st.micronutrientLogs?.[prevDateYmd])
    ? st.micronutrientLogs![prevDateYmd]
    : [];
  const yesterdayMicronutrientKeys = Array.from(new Set(yesterdayMicro.map((x) => x.key)));
  const recentMicronutrientDays7d: Partial<Record<MicronutrientKey, number>> = {};
  if (st.micronutrientLogs) {
    for (let offset = 1; offset <= 7; offset++) {
      const d = addDaysYmd(dateYmd, -offset);
      const entries = st.micronutrientLogs[d];
      if (!Array.isArray(entries) || entries.length === 0) continue;
      for (const k of new Set(entries.map((x) => x.key))) {
        recentMicronutrientDays7d[k] = (recentMicronutrientDays7d[k] || 0) + 1;
      }
    }
  }
  const inferredIronFromMeals = meals.some((m) =>
    /牛肉|牛排|瘦牛|牛腩|牛腱|猪肝|羊肝|鸭血|猪血|红肉|羊肉|猪肉|里脊|beef|steak|liver|lamb|pork/i.test(
      `${m.rawText || ''} ${(m.items || []).map((i) => i.name).join(' ')}`
    )
  );
  const hasCoffeeOrTeaToday = meals.some((m) =>
    /美式|咖啡|拿铁|浓茶|红茶|绿茶|乌龙|coffee|latte|espresso|tea/i.test(m.rawText || '')
  );
  const hasSodiumLogged = micronutrients.some((m) => m.key === 'sodium');
  const hasIronLogged = micronutrients.some((m) => m.key === 'iron');
  const hasHardOrLongOrIndoorRide = dayActivities.some(
    (a) => a.movingSec >= 3600 || a.countsAsQuality || a.isTrainer || a.sportType === 'VirtualRide'
  );
  let micronutrientHint: string | null = null;
  if (hasIronLogged && hasCoffeeOrTeaToday) {
    micronutrientHint = '今日同时摄入了铁剂与咖啡/茶，建议错开 1–2 小时以防单宁酸阻碍吸收';
  } else if (hasHardOrLongOrIndoorRide && !hasSodiumLogged) {
    micronutrientHint = '今日有室内台子或 ≥60m 骑行，别忘了补钠/电解质（约 400–800mg/h）';
  } else if (todayStrength && !micronutrients.some((m) => m.key === 'magnesium')) {
    micronutrientHint = '今日有力量训练，晚间可补镁（深绿叶菜/坚果或甘氨酸镁）助放松恢复';
  }

  const customDailySupplements = resolveEffectiveDailySupplements(
    st.customDailySupplements,
    st.micronutrientLogs,
    'zh'
  );
  const brainForNutr = ensureCoachBrain(st.coachBrain, st.coachMemory);
  const activeReminderKeySet = new Set<MicronutrientKey>();
  for (const f of Object.values(brainForNutr.facts || {})) {
    if (f?.key?.startsWith('diet.reminder_')) {
      activeReminderKeySet.add(f.key.slice('diet.reminder_'.length));
    }
  }
  for (const supp of customDailySupplements) {
    if (supp.active && supp.dailyReminder) activeReminderKeySet.add(supp.id);
  }
  const activeReminderKeys: MicronutrientKey[] = Array.from(activeReminderKeySet);
  const nutritionPreferences = Object.values(brainForNutr.facts || {})
    .filter((f) => f.category === 'diet_micronutrient' || f.category === 'goal' || f.key.startsWith('diet.'))
    .slice(0, 8)
    .map((f) => ({
      key: f.key,
      category: (f.category === 'goal' ? 'goal' : 'diet_micronutrient') as 'diet_micronutrient' | 'goal',
      summaryZh: f.summaryZh,
      summaryEn: f.summaryEn || f.summaryZh,
    }));

  const weeklyPayoff = buildWeeklyEffortPayoffSummary({
    todayYmd: todayYmdCn,
    weightKg: st.profile.weightKg,
    ftp: st.profile.ftp,
    gender: st.profile.gender,
    goal: st.nutritionGoal || 'maintain',
    todayBudget: budget,
    activities: st.activities || [],
    strengthActivities: st.strengthActivities || [],
    nutritionLogs: st.nutritionLogs || {},
    micronutrientLogs: st.micronutrientLogs || {},
  });

  return {
    date: dateYmd,
    budget,
    meals,
    customFoods: st.customFoods || [],
    consumed,
    remaining,
    dayActivities: dayActivities.map((a) => ({
      id: a.id,
      name: a.name,
      movingSec: a.movingSec,
      workKj: a.workKj,
      npWatts: a.npWatts,
      countsAsQuality: a.countsAsQuality,
    })),
    plannedWorkoutTitle:
      plannedDay && plannedDay.dayType !== 'rest'
        ? plannedDay.title
        : scheduledToday[0]?.title || undefined,
    tomorrowWorkoutTitle:
      nextPlanDay && nextPlanDay.dayType !== 'rest'
        ? nextPlanDay.title
        : nextSchedItem?.title || undefined,
    todayStrengthName: todayStrength?.name || undefined,
    plannedRideEstimate,
    micronutrients,
    customDailySupplements,
    inferredIronFromMeals,
    yesterdayMicronutrientKeys,
    recentMicronutrientDays7d,
    activeReminderKeys,
    micronutrientHint,
    nutritionPreferences,
    weeklyPayoff,
  };
}

export function getClientStateWithSync(userId: string) {
  const todayYmdCn = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  return {
    ...getSafeClientState(userId),
    nutritionToday: buildNutritionDashboardForUser(userId, todayYmdCn, 0, 0, true),
    syncStatus: getUserSyncStatus(userId),
  };
}

export const cfg = getServerConfig();

// Lightweight in-memory memoization for /api/hexagon/report and /api/progress/compare (<0.5ms cache hit)
export const radarReportCache = new Map<string, ReturnType<typeof buildHexagonReport>>();
export const progressReportCache = new Map<string, ReturnType<typeof buildProgressCompareReport>>();
// Prevent repeated backfill storms inside the same process if a legacy user's ICU token fails
export const legacyIcuBackfillAttempted = new Set<string>();

export function buildUserActivitySignature(st: ReturnType<typeof getUserState>): string {
  const n = st.activities.length;
  let streamed = 0;
  for (let i = 0; i < n; i++) {
    const cp = st.activities[i].cpWindows;
    if (cp && Object.keys(cp).length >= 3) streamed++;
  }
  const latest = st.activities[0];
  return `${st.profile.ftp}_${st.profile.weightKg}_${st.profile.gender}_${st.profile.membership}_${n}_${streamed}_${latest?.id || ''}_${latest?.npWatts || 0}_${st.connections.icu.lastSyncAt || ''}_${st.connections.strava.lastSyncAt || ''}`;
}

export function setBoundedCache<V>(map: Map<string, V>, key: string, val: V, maxSize = 256) {
  if (map.size >= maxSize) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) map.delete(oldestKey);
  }
  map.set(key, val);
}



export const VALID_MICRO_KEYS = new Set<MicronutrientKey>([
      'sodium',
      'iron',
      'magnesium',
      'vitamin_d',
      'creatine',
      'caffeine',
    ]);
export const sanitizeLinkedMicros = (raw: unknown): CustomFoodLinkedMicro[] => {
      if (!Array.isArray(raw)) return [];
      const seen = new Set<MicronutrientKey>();
      const out: CustomFoodLinkedMicro[] = [];
      for (const item of raw) {
        const key = String((item as any)?.key || '') as MicronutrientKey;
        if (!VALID_MICRO_KEYS.has(key) || seen.has(key)) continue;
        seen.add(key);
        const amt = String((item as any)?.amountText || '').trim().slice(0, 16);
        out.push(amt ? { key, amountText: amt } : { key });
      }
      return out;
    };
export const buildMicroEntriesFromLinked = (
      linked: CustomFoodLinkedMicro[],
      dateYmd: string,
      locale: 'zh' | 'en',
      source: 'tap' | 'chat'
    ): MicronutrientLogEntry[] => {
      const nowIso = new Date().toISOString();
      const isEn = locale === 'en';
      return linked
        .map((lm) => {
          const cat = MICRONUTRIENT_CATALOG[lm.key as keyof typeof MICRONUTRIENT_CATALOG];
          if (!cat) return null;
          return {
            id: `micro_${lm.key}_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
            date: dateYmd,
            key: lm.key,
            label: isEn ? cat.labelEn : cat.labelZh,
            amountText: lm.amountText || (isEn ? cat.defaultAmountEn : cat.defaultAmountZh),
            timing: cat.defaultTiming,
            source,
            createdAt: nowIso,
          } as MicronutrientLogEntry;
        })
        .filter((x): x is MicronutrientLogEntry => x !== null);
    };
export const upsertCustomFoodInState = (
      st: ReturnType<typeof getUserState>,
      payload: {
        id?: string;
        name: string;
        unit: string;
        kcal: number;
        carbG: number;
        proteinG: number;
        fatG: number;
        linkedMicronutrients?: CustomFoodLinkedMicro[];
      }
    ): CustomFoodItem => {
      if (!st.customFoods) st.customFoods = [];
      const nowIso = new Date().toISOString();
      const cleanLinked = sanitizeLinkedMicros(payload.linkedMicronutrients);
      const existingIdx = payload.id
        ? st.customFoods.findIndex((f) => f.id === payload.id)
        : st.customFoods.findIndex(
            (f) => f.name.trim().toLowerCase() === payload.name.trim().toLowerCase()
          );
      if (existingIdx >= 0) {
        const updated: CustomFoodItem = {
          ...st.customFoods[existingIdx],
          name: payload.name,
          unit: payload.unit,
          kcal: payload.kcal,
          carbG: payload.carbG,
          proteinG: payload.proteinG,
          fatG: payload.fatG,
          linkedMicronutrients: cleanLinked.length > 0 ? cleanLinked : undefined,
          updatedAt: nowIso,
        };
        st.customFoods[existingIdx] = updated;
        return updated;
      }
      const created: CustomFoodItem = {
        id: `food_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        name: payload.name,
        unit: payload.unit,
        kcal: payload.kcal,
        carbG: payload.carbG,
        proteinG: payload.proteinG,
        fatG: payload.fatG,
        ...(cleanLinked.length > 0 ? { linkedMicronutrients: cleanLinked } : {}),
        updatedAt: nowIso,
      };
      st.customFoods.unshift(created);
      return created;
    };



export const buildWeeklyEmailPrefs = (targetUid: string) => {
      const userRec = findUserById(targetUid);
      const st = getUserState(targetUid);
      const rawEmail = userRec?.email || '';
      const isPlaceholder = rawEmail ? isPlaceholderOrInvalidEmail(rawEmail) : true;
      const hasRealEmail = Boolean(rawEmail && !isPlaceholder);
      const providerStatus = getEmailProviderStatus();
      return {
        emailEnabled: !st.weeklyReportEmailOptOut,
        dailyEnabled:
          typeof st.dailyReportEmailOptOut === 'boolean'
            ? !st.dailyReportEmailOptOut
            : !st.weeklyReportEmailOptOut,
        hasEmail: hasRealEmail,
        emailMasked: hasRealEmail ? maskAccount(rawEmail) : null,
        isPlaceholderEmail: Boolean(rawEmail && isPlaceholder),
        providerConfigured: providerStatus.configured,
        providerType: providerStatus.provider,
      };
    };



    // ── Daily AI Coach Conversation + 1-Sentence Meal Auto-Logger ──
export const resolveSafeCoachDate = (raw?: string | null): string => {
      const serverToday = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
      if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return serverToday;
      const diffMs = Math.abs(Date.parse(`${raw}T00:00:00Z`) - Date.parse(`${serverToday}T00:00:00Z`));
      return Number.isFinite(diffMs) && diffMs <= 86_400_000 * 1.5 ? raw : serverToday;
    };



let weeklyEmailSweepRunning = false;

export async function runWeeklyReportEmailSweep(): Promise<void> {
  if (weeklyEmailSweepRunning) return;
  const providerStatus = getEmailProviderStatus();
  if (!providerStatus.configured) return;
  const { todayYmd, hour, dow } = getCstDateAndHour();
  // Only run on Monday between 08:00 and 21:00 CST
  if (dow !== 1 || hour < 8 || hour >= 21) return;

  weeklyEmailSweepRunning = true;
  try {
    const prevWeekKey = shiftIsoWeekKey(getIsoWeekKey(todayYmd), -1);
    const db = loadMultiUserDb();
    const baseUrl = (process.env.PUBLIC_APP_URL || 'https://hub.cycline.top').replace(/\/+$/, '');
    const users = Object.values(db.users);
    for (const user of users) {
      const targetEmail = user?.email;
      if (!targetEmail || isPlaceholderOrInvalidEmail(targetEmail)) continue;
      const st = user.state;
      if (!st || st.weeklyReportEmailOptOut === true) continue;
      if ((st.sentWeeklyReportWeeks || []).includes(prevWeekKey)) continue;

      const weekly = buildWeeklyReviewPayload({
        weekKey: prevWeekKey,
        profile: st.profile,
        activities: st.activities || [],
        strengthActivities: st.strengthActivities || [],
        activePlan: st.activePlan,
        scheduledWorkouts: st.scheduledWorkouts || [],
        nutritionGoal: st.nutritionGoal || 'maintain',
        customDeficitKcal: st.customDeficitKcal ?? null,
        dynamicDeficitProtectQuality: st.dynamicDeficitProtectQuality !== false,
        nutritionLogs: st.nutritionLogs || {},
      });
      if (weekly.ridesCount <= 0 && weekly.strengthCount <= 0) continue;

      const unsubscribeUrl = `${baseUrl}/api/reports/weekly/unsubscribe?uid=${encodeURIComponent(user.id)}&sig=${encodeURIComponent(signUnsubscribeToken(user.id))}`;
      try {
        const sent = await sendWeeklyReportEmail({
          to: targetEmail,
          nickname: st.profile.nickname || '骑行者',
          report: weekly,
          unsubscribeUrl,
          appBaseUrl: baseUrl,
        });
        const freshState = getUserState(user.id);
        freshState.sentWeeklyReportWeeks = Array.from(
          new Set([...(freshState.sentWeeklyReportWeeks || []), prevWeekKey])
        ).slice(-104);
        saveUserState(user.id, freshState);
        trackServerEvent('server_weekly_report_email_sent', {
          userId: user.id,
          props: { weekKey: prevWeekKey, provider: sent.provider, mode: 'auto_monday' },
        });
      } catch (err: any) {
        const safeErr = String(err?.message || 'send_error')
          .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[redacted_email]')
          .slice(0, 120);
        console.error(`[CyclingHub Mailer] Failed weekly digest for uid=${user.id}: ${safeErr}`);
      }
      // Pace outbound sends to avoid gateway rate limits
      await new Promise((r) => setTimeout(r, 800));
    }
  } finally {
    weeklyEmailSweepRunning = false;
  }
}

export function startWeeklyReportEmailScheduler(): void {
  const timer = setInterval(() => {
    void runWeeklyReportEmailSweep();
  }, 20 * 60_000);
  if (typeof timer.unref === 'function') timer.unref();
}


