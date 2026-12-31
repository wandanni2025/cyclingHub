/**
 * CyclingHub × AI Coach Domestic BFF API Server (Multi-User Isolated).
 *
 * Run locally: npm run dev:server (listens on http://localhost:3001, proxied by Vite /api)
 * Production: deploy on domestic ICP-filed cloud host; set OVERSEAS_RELAY_URL for
 *             resilient Strava / Intervals.icu outbound proxy.
 */
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getServerConfig } from './config/env.ts';
import {
  buildClearSessionCookie,
  buildSessionCookie,
  hashPassword,
  maskAccount,
  normalizeAccount,
  normalizePhone,
  readSessionTokenFromReq,
  verifyPassword,
} from './services/auth.ts';
import {
  classifyErrorCategory,
  ingestClientEvents,
  trackServerEvent,
  type RawClientAnalyticsEvent,
} from './services/analytics.ts';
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
} from './services/store.ts';
import { FitSkipError, parseFitActivityBuffer } from './services/fitParser.ts';
import {
  addDaysYmd,
  buildCalendarRangePayload,
  estimateWorkoutTssAndKj,
  getMondayOfWeekYmd,
} from './engines/calendarEngine.ts';
import {
  buildDailyReviewPayload,
  buildMonthlyReviewPayload,
  buildWeeklyReviewPayload,
  getCstDateAndHour,
  getIsoWeekKey,
  resolveLatestPushableWeek,
  shiftIsoWeekKey,
} from './engines/periodicReviewEngine.ts';
import {
  buildUnsubscribeHtmlPage,
  getEmailProviderStatus,
  isPlaceholderOrInvalidEmail,
  sendWeeklyReportEmail,
  signUnsubscribeToken,
  verifyUnsubscribeToken,
} from './services/weeklyReportMailer.ts';
import {
  buildHexagonReport,
  type CohortFilter,
} from './engines/hexagonBenchmark.ts';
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
} from './engines/racePlanEngine.ts';
import {
  detectStimulusEmphasis,
  STIMULUS_EMPHASIS_LABELS,
} from './engines/goalWorkoutComposer.ts';
import {
  enrichGpxRecsWithCoachNotes,
  enrichPlanWithCoachNotes,
  enrichTodayCoachWithNotes,
} from '../src/utils/coachWorkoutNotes.ts';
import { findMatchingScheduledWorkoutIndex } from '../src/utils/scheduledWorkoutDedup.ts';
import {
  applyFatigueDowngradeToScheduled,
  buildRecoveryZ2Workout,
  detectFatigueScheduleConflict,
  undoFatigueDowngradeFromScheduled,
} from '../src/utils/fatigueDowngrade.ts';
import { buildLast30DaysAudit } from './engines/trainingAudit.ts';
import { estimateCurrentFtp } from './engines/ftpEstimator.ts';
import { buildProgressCompareReport } from './engines/progressCompare.ts';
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
} from './services/stepfunClient.ts';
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
} from './engines/coachChat.ts';
import {
  extractUserHandwrittenNote,
  mergeStravaDescription,
  renderRiduckBlock,
} from './engines/stravaWriteback.ts';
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
} from './engines/nutrition.ts';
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
} from './services/overseasRelay.ts';
import {
  buildAthleteDossier,
} from './coach/brain/athleteDossier.ts';
import {
  buildMicronutrientEntriesFromLlmLogs,
  buildStrengthRecordFromLlmLog,
} from './coach/llmActions.ts';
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
} from './coach/calendarOps.ts';
import {
  commitGlobalMemoryOps,
  ensureCoachBrain,
  extractDeterministicMemoryOps,
} from './coach/brain/memoryBus.ts';
import { buildWeeklyEffortPayoffSummary } from '../src/utils/coachOnboardingPayoff.ts';
import { sanitizeFuelPantry } from '../src/utils/multiGelPlanner.ts';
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
} from './coach/plugins/index.ts';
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
} from '../src/types.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = fs.existsSync(path.join(process.cwd(), 'public', 'data'))
  ? process.cwd()
  : path.resolve(__dirname, '..');

let catalogCache: Workout[] | null = null;
const voiceTranscribeRateMap = new Map<string, number[]>();
const icuChatCalendarRefreshAt = new Map<string, number>();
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

function getClientIp(req: http.IncomingMessage): string {
  const fwd = req.headers['x-forwarded-for'];
  const raw = Array.isArray(fwd) ? fwd[0] : fwd;
  if (raw) return raw.split(',')[0].trim().slice(0, 64);
  return String(req.socket.remoteAddress || '').slice(0, 64);
}

function sendJson(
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
    ...(extraHeaders || {}),
  });
  res.end(JSON.stringify(payload));
}

function resolveRequestLocale(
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

function localizeHexagonDimNoteEn(key: HexagonDimensionKey, note?: string): string | undefined {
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

function localizeHexagonReportEn(report: HexagonReport, cohort: CohortFilter): HexagonReport {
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

function hasChineseChars(text?: string | null): boolean {
  return Boolean(text && /[\u4e00-\u9fa5]/.test(text));
}

async function executeWritebackEn(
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
    const blockSummary = (activity.workBlocks || [])
      .slice(0, 2)
      .map((b) => `${Math.round(b.durationSec / 60)}m@${Math.round(b.pctFtp ?? 90)}%`)
      .join(' + ');
    const aiRes = await generateRiduckOneLiner(
      {
        name: activity.name,
        npWatts: activity.npWatts,
        intensityFactor: activity.intensityFactor,
        tss: activity.tss,
        workKj: activity.workKj,
        stimulusClass: activity.stimulusClass,
        blockSummary,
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

function getAuthUser(req: http.IncomingMessage): StoredUserAccount | null {
  const rawToken = readSessionTokenFromReq(req);
  return resolveSessionUser(rawToken);
}

function getClientStateWithSync(userId: string) {
  return {
    ...getSafeClientState(userId),
    syncStatus: getUserSyncStatus(userId),
  };
}

const cfg = getServerConfig();

// Lightweight in-memory memoization for /api/hexagon/report and /api/progress/compare (<0.5ms cache hit)
const radarReportCache = new Map<string, ReturnType<typeof buildHexagonReport>>();
const progressReportCache = new Map<string, ReturnType<typeof buildProgressCompareReport>>();
// Prevent repeated backfill storms inside the same process if a legacy user's ICU token fails
const legacyIcuBackfillAttempted = new Set<string>();

function buildUserActivitySignature(st: ReturnType<typeof getUserState>): string {
  const n = st.activities.length;
  let streamed = 0;
  for (let i = 0; i < n; i++) {
    const cp = st.activities[i].cpWindows;
    if (cp && Object.keys(cp).length >= 3) streamed++;
  }
  const latest = st.activities[0];
  return `${st.profile.ftp}_${st.profile.weightKg}_${st.profile.gender}_${st.profile.membership}_${n}_${streamed}_${latest?.id || ''}_${latest?.npWatts || 0}_${st.connections.icu.lastSyncAt || ''}_${st.connections.strava.lastSyncAt || ''}`;
}

function setBoundedCache<V>(map: Map<string, V>, key: string, val: V, maxSize = 256) {
  if (map.size >= maxSize) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) map.delete(oldestKey);
  }
  map.set(key, val);
}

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
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-File-Name, X-Timezone-Offset-East, X-Locale',
    });
    res.end();
    return;
  }

  const parsedUrl = new URL(req.url || '/', `http://localhost:${cfg.port}`);
  const pathname = parsedUrl.pathname;

  try {
    // ── Public: Product Analytics Ingestion (supports sendBeacon) ─
    if (req.method === 'POST' && (pathname === '/api/analytics/event' || pathname === '/api/analytics/batch')) {
      const user = getAuthUser(req);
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
          const list: RawClientAnalyticsEvent[] = pathname.endsWith('/batch')
            ? Array.isArray((parsed as any)?.events)
              ? (parsed as any).events
              : []
            : Array.isArray(parsed)
              ? parsed
              : [parsed as RawClientAnalyticsEvent];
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
        {
          ok: true,
          deployRegion: cfg.deployRegion,
          ...(clientCountry ? { clientCountry } : {}),
          llm: {
            provider: 'StepFun 阶跃星辰',
            model: cfg.stepfunModel,
            configured: Boolean(cfg.stepfunApiKey),
            source: cfg.stepfunSource,
          },
          oauth: {
            icuConfigured: Boolean(cfg.icuClientId && cfg.icuClientSecret),
            icuClientId: cfg.icuClientId || undefined,
            stravaConfigured: Boolean(cfg.stravaClientId && cfg.stravaClientSecret),
            stravaClientId: cfg.stravaClientId || undefined,
            stravaAtCapacity,
            stravaAthleteLimit: cfg.stravaAthleteLimit < 100_000 ? cfg.stravaAthleteLimit : null,
            overseasRelayEnabled: Boolean(cfg.overseasRelayUrl),
            localDevCredentialsAvailable: Boolean(
              cfg.localDevIcuApiKey || cfg.localDevStravaRefreshToken || cfg.localDevStravaAccessToken
            ),
          },
          membership: {
            paymentMode: cfg.realDomesticPayConfigured ? 'direct_pay' : 'mbd_redeem',
            mockPayEnabled: resolveDomesticPayPolicy({
              nodeEnv: process.env.NODE_ENV,
              realPayConfigured: cfg.realDomesticPayConfigured,
            }).mockPayAllowed,
            mbdStoreUrl: cfg.mbd.storeUrl || undefined,
            mbdUrls: {
              pro_race: cfg.mbd.urls.pro_race || undefined,
              pro_month: cfg.mbd.urls.pro_month || undefined,
              pro_quarter: cfg.mbd.urls.pro_quarter || undefined,
              pro_year: cfg.mbd.urls.pro_year || undefined,
            },
          },
        },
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

    if (req.method === 'POST' && pathname === '/api/auth/register') {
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
          trackServerEvent('server_auth_register_error', {
            userId: existing.id,
            path: pathname,
            durationMs: Date.now() - startedAt,
            props: { errorCategory: 'oauth_only_account' },
          });
          return sendJson(
            res,
            409,
            {
              code: 'OAUTH_ONLY_ACCOUNT',
              error: isEn
                ? 'This email is already linked via Intervals.icu / Strava. Sign in with Intervals.icu above (you can set a password in Connections afterwards).'
                : '该邮箱已通过骑行平台授权创建，请直接用上方 Intervals.icu 一键登录（登录后可在连接中心设置邮箱密码）',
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
            error: isEn
              ? 'This email is not registered yet — you can create an account right away with one click.'
              : '该邮箱尚未注册，可直接用刚填的邮箱与密码一键创建账号',
          },
          allowOrigin
        );
      }
      if (!user.passwordHash) {
        trackServerEvent('server_auth_login_error', {
          userId: user.id,
          path: pathname,
          durationMs: Date.now() - startedAt,
          props: { errorCategory: 'oauth_only_account' },
        });
        return sendJson(
          res,
          401,
          {
            code: 'OAUTH_ONLY_ACCOUNT',
            error: isEn
              ? 'This email was created via Intervals.icu / Strava. Please sign in with Intervals.icu above (you can add an email password in Connections afterwards).'
              : '该邮箱已通过骑行平台授权创建，请直接用上方 Intervals.icu 一键登录（登录后可在连接中心设置邮箱密码）',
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
      const appUrl = `${(process.env.PUBLIC_APP_URL || 'https://hub.cycline.top').replace(/\/+$/, '')}/calendar?tab=review`;
      if (!targetUid || !sig || !verifyUnsubscribeToken(targetUid, sig)) {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(
          buildUnsubscribeHtmlPage({
            ok: false,
            message: '链接签名校验未通过或已失效，请在 CyclingHub「日历 → 周期复盘」内手动关闭周报邮件推送。',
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
      st.weeklyReportEmailOptOut = true;
      saveUserState(targetUid, st);
      trackServerEvent('server_weekly_report_unsubscribe', {
        userId: targetUid,
        path: pathname,
      });
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(
        buildUnsubscribeHtmlPage({
          ok: true,
          message: '你将不再收到每周训练周报邮件；随时可在「日历 → 周期复盘」重新开启。',
          appUrl,
        })
      );
      return;
    }

    // ── Auth Guard: all personal & mutation routes below ──
    const authUser = getAuthUser(req);
    if (!authUser) {
      return sendJson(res, 401, { error: '请先登录后再继续操作', code: 'AUTH_REQUIRED' }, allowOrigin);
    }
    const uid = authUser.id;

    // ── Athlete Profile & Account Email/Password Binding ──
    if (req.method === 'POST' && pathname === '/api/auth/set-email-password') {
      const body = await readJsonBody<{ email?: string; password?: string }>(req);
      if (body.password && body.password.length < 6) {
        return sendJson(res, 400, { error: '密码长度至少为 6 位' }, allowOrigin);
      }
      const updated = bindEmailAndPassword(uid, {
        email: body.email,
        passwordHash: body.password ? hashPassword(body.password) : undefined,
      });
      trackServerEvent('server_account_set_password', {
        userId: uid,
        path: pathname,
        props: {
          hasEmailUpdate: Boolean(body.email),
          hasPasswordUpdate: Boolean(body.password),
        },
      });
      return sendJson(res, 200, { ok: true, user: getSafeAuthUser(updated) }, allowOrigin);
    }

    if (req.method === 'PATCH' && pathname === '/api/profile') {
      const body = await readJsonBody(req);
      const st = getUserState(uid);
      const allowed = ['nickname', 'gender', 'ageGroup', 'weightKg', 'province', 'ftp'] as const;
      const updatedFields: string[] = [];
      for (const k of allowed) {
        if (body[k] !== undefined) {
          (st.profile as any)[k] = body[k];
          updatedFields.push(k);
        }
      }
      saveUserState(uid, st);
      trackServerEvent('server_profile_update', {
        userId: uid,
        path: pathname,
        props: {
          fields: updatedFields,
          ftp: st.profile.ftp,
          weightKg: st.profile.weightKg,
        },
      });
      return sendJson(res, 200, { profile: st.profile }, allowOrigin);
    }

    // ── Continuous-Window eFTP Estimation & One-Click Sync ─
    if (req.method === 'GET' && pathname === '/api/ftp/estimate') {
      const daysParam = Number(parsedUrl.searchParams.get('days') || '42');
      const lookbackDays = Number.isFinite(daysParam) ? Math.min(180, Math.max(14, Math.round(daysParam))) : 42;
      const st = getUserState(uid);
      const report = estimateCurrentFtp({
        activities: st.activities,
        currentFtp: st.profile.ftp,
        weightKg: st.profile.weightKg,
        lookbackDays,
      });
      const icuStatus = await getIcuFtpSyncStatus(uid);
      trackServerEvent('server_ftp_estimate', {
        userId: uid,
        path: pathname,
        props: {
          lookbackDays,
          hasEstimate: report.estimatedFtp !== null,
          confidence: report.confidence,
        },
      });
      return sendJson(
        res,
        200,
        {
          ok: true,
          report,
          syncTargets: {
            icu: icuStatus,
            strava: {
              connected: Boolean(st.connections.strava.connected),
              apiWriteSupported: false,
              note: 'Strava 官方 API 仅支持读取 FTP、暂不开放第三方写入；同步到 Intervals.icu 后，下发至 Zwift / Garmin / 高驰 / Wahoo 的 %FTP 课表都会自动按新 FTP 换算。',
            },
          },
        },
        allowOrigin
      );
    }

    if (req.method === 'POST' && pathname === '/api/ftp/sync') {
      const body = await readJsonBody<{
        ftp?: number;
        syncToIcu?: boolean;
        syncIndoorFtp?: boolean;
      }>(req);
      const targetFtp = Math.round(Number(body.ftp));
      if (!Number.isFinite(targetFtp) || targetFtp < 80 || targetFtp > 600) {
        return sendJson(res, 400, { error: '请输入有效的 FTP 数值（80–600 W）' }, allowOrigin);
      }
      const st = getUserState(uid);
      st.profile.ftp = targetFtp;
      if (st.activePlan?.input) {
        st.activePlan.input.ftp = targetFtp;
      }
      saveUserState(uid, st);

      let icuSync: {
        attempted: boolean;
        synced: boolean;
        needsReauth?: boolean;
        verifiedFtp?: number | null;
        verifiedIndoorFtp?: number | null;
        error?: string;
      } = { attempted: false, synced: false };

      if (body.syncToIcu && st.connections.icu.connected) {
        icuSync = await syncFtpToIcu(uid, targetFtp, {
          syncIndoorFtp: Boolean(body.syncIndoorFtp),
        });
      }

      trackServerEvent('server_ftp_sync', {
        userId: uid,
        path: pathname,
        props: {
          ftp: targetFtp,
          syncToIcu: Boolean(body.syncToIcu),
          icuSynced: icuSync.synced,
          needsReauth: Boolean(icuSync.needsReauth),
        },
      });

      return sendJson(
        res,
        200,
        {
          ok: true,
          profile: st.profile,
          icuSync,
        },
        allowOrigin
      );
    }

    // ── Membership: One-Time Redeem Code Pool & Domestic Payment ──
    if (req.method === 'POST' && pathname === '/api/membership/redeem') {
      const clientIp = getClientIp(req);
      const userLimit = checkRedeemRateLimit(`user:${uid}`, 8);
      const ipLimit = clientIp ? checkRedeemRateLimit(`ip:${clientIp}`, 20) : { allowed: true, retryAfterSec: 0 };
      if (!userLimit.allowed || !ipLimit.allowed) {
        const retrySec = Math.max(userLimit.retryAfterSec, ipLimit.retryAfterSec);
        const waitMin = Math.max(1, Math.ceil(retrySec / 60));
        trackServerEvent('server_pro_redeem_fail', {
          userId: uid,
          path: pathname,
          props: { reason: 'rate_limited', retryAfterSec: retrySec },
        });
        return sendJson(
          res,
          429,
          { error: `尝试次数过多，请 ${waitMin} 分钟后再试`, code: 'RATE_LIMITED' },
          allowOrigin,
          { 'Retry-After': String(retrySec) }
        );
      }

      const { code } = await readJsonBody<{ code?: string }>(req);
      const rawInput = String(code || '');
      const st = getUserState(uid);
      const consumed = consumeRedeemCode({
        rawCode: rawInput,
        userId: uid,
        allowLegacyCodes: cfg.allowLegacyRedeemCodes,
      });
      if (!consumed.ok) {
        recordRedeemFailure(`user:${uid}`);
        if (clientIp) recordRedeemFailure(`ip:${clientIp}`);
        trackServerEvent('server_pro_redeem_fail', {
          userId: uid,
          path: pathname,
          props: { codeLen: rawInput.trim().length, reason: consumed.reason },
        });
        return sendJson(res, 400, { error: consumed.error, code: consumed.reason.toUpperCase() }, allowOrigin);
      }

      const nowIso = new Date().toISOString();
      const stacked = computeStackedMembership({
        currentTier: st.profile.membership,
        currentExpiresAt: st.profile.proExpiresAt,
        addTier: consumed.tier,
        addDays: consumed.days,
      });
      st.profile.membership = stacked.membership;
      st.profile.proExpiresAt = stacked.proExpiresAt;
      if (!st.usedRedeemCodes.includes(consumed.code)) st.usedRedeemCodes.push(consumed.code);
      st.orders.unshift({
        orderNo: `${consumed.channel === 'mbd_redeem' ? 'MBD' : 'RDM'}${Date.now()}${crypto
          .randomBytes(2)
          .toString('hex')
          .toUpperCase()}`,
        sku: consumed.sku,
        channel: consumed.channel,
        amountYuan: consumed.priceYuan,
        status: 'paid',
        createdAt: nowIso,
        paidAt: nowIso,
      });
      saveUserState(uid, st);
      trackServerEvent('server_pro_redeem_success', {
        userId: uid,
        path: pathname,
        props: {
          source: consumed.source,
          sku: consumed.sku,
          channel: consumed.channel,
          tier: stacked.membership,
          days: consumed.days,
          extended: stacked.extended,
          label: consumed.label,
        },
      });
      return sendJson(
        res,
        200,
        {
          ok: true,
          sku: consumed.sku,
          label: consumed.label,
          days: consumed.days,
          extended: stacked.extended,
          proExpiresAt: stacked.proExpiresAt,
          profile: st.profile,
        },
        allowOrigin
      );
    }

    if (req.method === 'POST' && pathname === '/api/membership/domestic-pay') {
      const payPolicy = resolveDomesticPayPolicy({
        nodeEnv: process.env.NODE_ENV,
        realPayConfigured: cfg.realDomesticPayConfigured,
      });
      if (!payPolicy.mockPayAllowed && !payPolicy.realPayConfigured) {
        trackServerEvent('server_pro_mock_pay_blocked', {
          userId: uid,
          path: pathname,
          props: { nodeEnv: process.env.NODE_ENV || 'unknown' },
        });
        return sendJson(
          res,
          403,
          {
            error: '线上已关闭模拟支付，请前往面包多购买兑换码并在弹窗内兑换激活 Pro',
            code: 'MOCK_PAY_DISABLED',
          },
          allowOrigin
        );
      }

      const { sku, channel, confirmMockPay } = await readJsonBody<{
        sku: RedeemSku;
        channel: 'alipay_f2f' | 'wechat_native';
        confirmMockPay?: boolean;
      }>(req);
      const spec = MEMBERSHIP_SKUS[sku];
      if (!spec) return sendJson(res, 400, { error: '无效会员套餐 SKU' }, allowOrigin);

      const st = getUserState(uid);
      const allowGrant = payPolicy.mockPayAllowed && Boolean(confirmMockPay);
      const orderNo = `CH${Date.now()}`;
      const order = {
        orderNo,
        sku,
        channel: channel || 'wechat_native',
        amountYuan: spec.priceYuan,
        status: allowGrant ? ('paid' as const) : ('pending' as const),
        createdAt: new Date().toISOString(),
        paidAt: allowGrant ? new Date().toISOString() : undefined,
      };
      st.orders.unshift(order);
      if (allowGrant) {
        const stacked = computeStackedMembership({
          currentTier: st.profile.membership,
          currentExpiresAt: st.profile.proExpiresAt,
          addTier: spec.tier,
          addDays: spec.days,
        });
        st.profile.membership = stacked.membership;
        st.profile.proExpiresAt = stacked.proExpiresAt;
      }
      saveUserState(uid, st);
      trackServerEvent('server_pro_order', {
        userId: uid,
        path: pathname,
        props: {
          sku,
          channel: order.channel,
          amountYuan: order.amountYuan,
          status: order.status,
        },
      });
      return sendJson(
        res,
        200,
        {
          ok: true,
          order,
          profile: st.profile,
          message: allowGrant
            ? `已完成「${spec.label}」国内收款（开发态验证开通）`
            : '已生成待支付订单，接入正式微信/支付宝商户私钥后返回真实收款二维码',
        },
        allowOrigin
      );
    }

    if (req.method === 'POST' && pathname === '/api/membership/reset-free') {
      if (process.env.NODE_ENV === 'production') {
        return sendJson(
          res,
          403,
          { error: '生产环境禁止直接清空会员状态', code: 'RESET_FREE_DISABLED' },
          allowOrigin
        );
      }
      const st = getUserState(uid);
      st.profile.membership = 'free';
      st.profile.proExpiresAt = null;
      saveUserState(uid, st);
      return sendJson(res, 200, { ok: true, profile: st.profile }, allowOrigin);
    }

    // ── In-App Nutrition Tracking & AI Meal Analysis ──────
    const buildNutritionDashboardForDate = (
      dateYmd: string,
      extraKj = 0,
      extraMin = 0,
      includePlanned = false
    ): DailyNutritionDashboard => {
      const st = getUserState(uid);
      const dayActivities = st.activities.filter((a) => a.date === dateYmd);
      const appliedPlan = st.activePlan?.appliedToCalendar === true ? st.activePlan : null;
      const plannedDay = appliedPlan?.days.find((d) => d.date === dateYmd) || null;
      const scheduledToday = (st.scheduledWorkouts || []).filter(
        (s) => s && s.date === dateYmd && s.status !== 'skipped'
      );

      // Compute pending uncompleted ride estimate for today & future dates ONLY.
      // Past missed rides count strictly as NOT ridden (rest); today & future can auto-align macros to planned/scheduled workouts.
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
      const effectiveExtraKj =
        useScheduledEstimate && plannedRideEstimate ? plannedRideEstimate.kj + safeExtraKj : safeExtraKj;
      const effectiveExtraMin =
        useScheduledEstimate && plannedRideEstimate ? plannedRideEstimate.durationMin + safeExtraMin : safeExtraMin;
      const effectiveExtraIsQuality = Boolean(useScheduledEstimate && scheduledIsQuality);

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
        extraWorkLabel: useScheduledEstimate && plannedRideEstimate
          ? `今日课表「${plannedRideEstimate.title}」`
          : undefined,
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
      const micronutrients = Array.isArray(st.micronutrientLogs?.[dateYmd])
        ? st.micronutrientLogs![dateYmd]
        : [];
      const yesterdayMicro = Array.isArray(st.micronutrientLogs?.[prevDateYmd])
        ? st.micronutrientLogs![prevDateYmd]
        : [];
      const yesterdayMicronutrientKeys = Array.from(
        new Set(yesterdayMicro.map((x) => x.key))
      );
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

      const brainForNutr = ensureCoachBrain(st.coachBrain, st.coachMemory);
      const validMicroSet = new Set<MicronutrientKey>([
        'sodium',
        'iron',
        'magnesium',
        'vitamin_d',
        'creatine',
        'caffeine',
      ]);
      const activeReminderKeys: MicronutrientKey[] = Object.values(brainForNutr.facts || {})
        .filter((f) => f?.key?.startsWith('diet.reminder_'))
        .map((f) => f.key.slice('diet.reminder_'.length) as MicronutrientKey)
        .filter((k) => validMicroSet.has(k));
      const nutritionPreferences = Object.values(brainForNutr.facts || {})
        .filter(
          (f) => f.category === 'diet_micronutrient' || f.category === 'goal' || f.key.startsWith('diet.')
        )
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
        inferredIronFromMeals,
        yesterdayMicronutrientKeys,
        recentMicronutrientDays7d,
        activeReminderKeys,
        micronutrientHint,
        nutritionPreferences,
        weeklyPayoff,
      };
    };

    if (req.method === 'POST' && pathname === '/api/nutrition/micronutrients/toggle') {
      const body = await readJsonBody<{
        date?: string;
        key?: MicronutrientKey;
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
      const validKeys: MicronutrientKey[] = ['sodium', 'iron', 'magnesium', 'vitamin_d', 'creatine', 'caffeine'];
      if (!body.key || !validKeys.includes(body.key)) {
        return sendJson(res, 400, { error: isEn ? 'Invalid micronutrient key' : '无效的微量元素类型' }, allowOrigin);
      }
      const cat = MICRONUTRIENT_CATALOG[body.key];
      const entry: MicronutrientLogEntry = {
        id: `micro_${body.key}_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        date: dateYmd,
        key: body.key,
        label: isEn ? cat.labelEn : cat.labelZh,
        amountText:
          String(body.amountText || '').trim().slice(0, 24) ||
          (isEn ? cat.defaultAmountEn : cat.defaultAmountZh),
        timing: body.timing || cat.defaultTiming,
        source: 'tap',
        createdAt: new Date().toISOString(),
      };
      const { added } = toggleMicronutrientEntry(uid, dateYmd, entry);
      const st = getUserState(uid);
      if (added) {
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
        props: { key: body.key, added, date: dateYmd },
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
      const nowIso = new Date().toISOString();
      const clones: MicronutrientLogEntry[] = prevEntries.map((p) => {
        const cat = MICRONUTRIENT_CATALOG[p.key];
        return {
          id: `micro_${p.key}_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
          date: dateYmd,
          key: p.key,
          label: isEn ? cat.labelEn : cat.labelZh,
          amountText: p.amountText || (isEn ? cat.defaultAmountEn : cat.defaultAmountZh),
          timing: p.timing || cat.defaultTiming,
          source: 'tap',
          createdAt: nowIso,
        };
      });
      if (clones.length > 0) {
        upsertMicronutrientEntries(uid, dateYmd, clones);
        const freshSt = getUserState(uid);
        const microOps = buildMicronutrientPluginMemoryOps({ entries: clones, date: dateYmd });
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

    const VALID_MICRO_KEYS = new Set<MicronutrientKey>([
      'sodium',
      'iron',
      'magnesium',
      'vitamin_d',
      'creatine',
      'caffeine',
    ]);
    const sanitizeLinkedMicros = (raw: unknown): CustomFoodLinkedMicro[] => {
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
    const buildMicroEntriesFromLinked = (
      linked: CustomFoodLinkedMicro[],
      dateYmd: string,
      locale: 'zh' | 'en',
      source: 'tap' | 'chat'
    ): MicronutrientLogEntry[] => {
      const nowIso = new Date().toISOString();
      const isEn = locale === 'en';
      return linked.map((lm) => {
        const cat = MICRONUTRIENT_CATALOG[lm.key];
        return {
          id: `micro_${lm.key}_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
          date: dateYmd,
          key: lm.key,
          label: isEn ? cat.labelEn : cat.labelZh,
          amountText: lm.amountText || (isEn ? cat.defaultAmountEn : cat.defaultAmountZh),
          timing: cat.defaultTiming,
          source,
          createdAt: nowIso,
        };
      });
    };
    const upsertCustomFoodInState = (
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
      // For offline/Free fallback, strip trailing save-combo commands before matching.
      const fallbackComboSave = detectSaveComboIntent(rawText);
      const cleanedForMatch = isPro
        ? rawText
        : fallbackComboSave.wantsSave
          ? stripSaveComboCommand(rawText) || rawText
          : rawText;
      const { matchedItems, unmatchedClauses, matchedCustomFoods } = matchCustomFoodsFromMealText(
        cleanedForMatch,
        st.customFoods || []
      );

      let restItems: typeof matchedItems = [];
      let aiNote = '';
      let aiParsedLive = false;
      let llmMicroLogs: ReturnType<typeof buildMicronutrientEntriesFromLlmLogs> = null;
      let llmSaveCustomFood: Awaited<ReturnType<typeof parseMealWithAi>>['saveCustomFood'] = null;

      if (unmatchedClauses.length > 0) {
        const restText = unmatchedClauses.join(isEn ? ', ' : '、');
        if (isPro) {
          const parsed = await parseMealWithAi(restText, slot, locale, st.customFoods || []);
          aiParsedLive = parsed.live;
          restItems = parsed.items;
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
          const freeParsed = isEn ? await parseMealWithAi(restText, slot, 'en', st.customFoods || []) : null;
          restItems = freeParsed ? freeParsed.items : fallbackParseChineseMeal(restText);
          aiNote =
            matchedItems.length > 0
              ? isEn
                ? `Matched ${matchedItems.length} item(s) from your saved foods; rest estimated`
                : `已优先按你的自定义食物表匹配 ${matchedItems.length} 项，其余按标准估算`
              : isEn
                ? 'Estimated using standard references (customize values in My Foods)'
                : '已按常见食物标准估算（可在上方「我的食物表」自定义精准热量）';
        }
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
      const mergeStats = upsertRealActivities(uid, [activity]);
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
    const buildWeeklyEmailPrefs = (targetUid: string) => {
      const userRec = findUserById(targetUid);
      const st = getUserState(targetUid);
      const rawEmail = userRec?.email || '';
      const isPlaceholder = rawEmail ? isPlaceholderOrInvalidEmail(rawEmail) : true;
      const hasRealEmail = Boolean(rawEmail && !isPlaceholder);
      const providerStatus = getEmailProviderStatus();
      return {
        emailEnabled: !st.weeklyReportEmailOptOut,
        hasEmail: hasRealEmail,
        emailMasked: hasRealEmail ? maskAccount(rawEmail) : null,
        isPlaceholderEmail: Boolean(rawEmail && isPlaceholder),
        providerConfigured: providerStatus.configured,
        providerType: providerStatus.provider,
      };
    };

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
      return sendJson(res, 200, { ok: true, banner }, allowOrigin);
    }

    if (req.method === 'GET' && pathname === '/api/reports/review') {
      const st = getUserState(uid);
      const periodParam = parsedUrl.searchParams.get('period') || 'weekly';
      const period = (['daily', 'weekly', 'monthly'].includes(periodParam)
        ? periodParam
        : 'weekly') as 'daily' | 'weekly' | 'monthly';
      const dateParam = parsedUrl.searchParams.get('date') || undefined;
      const weekParam = parsedUrl.searchParams.get('week') || undefined;
      const monthParam = parsedUrl.searchParams.get('month') || undefined;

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
      const emailPrefs = buildWeeklyEmailPrefs(uid);

      if (period === 'daily') {
        const daily = buildDailyReviewPayload({
          dateYmd: dateParam,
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
        return sendJson(res, 200, { ok: true, period, banner, emailPrefs, daily }, allowOrigin);
      }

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
        });
        return sendJson(res, 200, { ok: true, period, banner, emailPrefs, monthly }, allowOrigin);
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
      });
      return sendJson(res, 200, { ok: true, period, banner, emailPrefs, weekly }, allowOrigin);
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
      const body = await readJsonBody<{ emailEnabled?: boolean; email?: string }>(req);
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
      const latestItem = getUserState(uid).scheduledWorkouts.find((x) => x.id === item.id) || item;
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
          props: { date: dateYmd, source, workoutId: hydrated.id },
        });
      }
      return sendJson(
        res,
        200,
        {
          ok: true,
          item: latestItem,
          deduplicated,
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
      }>(req);
      if (body.date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(body.date)) {
        return sendJson(res, 400, { error: '无效的改期日期格式' }, allowOrigin);
      }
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
      const latestUpdated = getUserState(uid).scheduledWorkouts.find((x) => x.id === updated.id) || updated;
      trackServerEvent('server_calendar_item_update', {
        userId: uid,
        path: '/api/calendar/items/:id',
        props: { movedDate: Boolean(body.date), status: latestUpdated.status || body.status || 'unchanged' },
      });
      return sendJson(res, 200, { ok: true, item: latestUpdated, scheduledWorkouts: getUserState(uid).scheduledWorkouts }, allowOrigin);
    }

    if (req.method === 'DELETE' && pathname.startsWith('/api/calendar/items/')) {
      const itemId = decodeURIComponent(pathname.slice('/api/calendar/items/'.length));
      const removed = deleteScheduledWorkout(uid, itemId);
      if (!removed) {
        return sendJson(res, 404, { error: '未找到该排课记录' }, allowOrigin);
      }
      trackServerEvent('server_calendar_item_delete', { userId: uid, path: '/api/calendar/items/:id' });
      return sendJson(res, 200, { ok: true, scheduledWorkouts: getUserState(uid).scheduledWorkouts }, allowOrigin);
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
        subjectiveFeel?: 'fresh' | 'normal' | 'heavy';
        rpe?: number | null;
        locale?: 'zh' | 'en';
      }>(req);
      const locale = resolveRequestLocale(req, parsedUrl, body);
      const isEn = locale === 'en';
      if (!body.activityId) {
        return sendJson(res, 400, { error: isEn ? 'Missing activity ID' : '缺少活动 ID' }, allowOrigin);
      }
      const validFeels = new Set(['fresh', 'normal', 'heavy']);
      if (!body.subjectiveFeel || !validFeels.has(body.subjectiveFeel)) {
        return sendJson(res, 400, { error: isEn ? 'Invalid leg feel value' : '无效的体感选项' }, allowOrigin);
      }
      const st = getUserState(uid);
      const idx = st.activities.findIndex((a) => a.id === body.activityId);
      if (idx < 0) {
        return sendJson(res, 404, { error: isEn ? 'Activity not found' : '未找到该骑行记录' }, allowOrigin);
      }
      const todayYmd = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
      const act = st.activities[idx];
      const plug = buildSubjectiveFeelPluginMemoryOps({
        activity: act,
        subjectiveFeel: body.subjectiveFeel,
        rpe: body.rpe,
        todayYmd,
      });
      const updatedAct: ActivityRecord = {
        ...act,
        subjectiveFeel: body.subjectiveFeel,
        feel: plug.feelNum,
        rpe: plug.rpeNum,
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
          subjectiveFeel: body.subjectiveFeel,
          rpe: plug.rpeNum,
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
      if (!body.activityId) return sendJson(res, 400, { error: locale === 'en' ? 'Missing activity ID' : '缺少活动 ID' }, allowOrigin);
      // Ensure streams/blocks are enriched first if possible
      const { activity: enriched } = await enrichActivityDetailOnDemand(uid, body.activityId, false);
      const st = getUserState(uid);
      const idx = st.activities.findIndex((a) => a.id === enriched.id);
      if (idx < 0) return sendJson(res, 404, { error: locale === 'en' ? 'Activity not found' : '未找到该骑行活动' }, allowOrigin);

      const cachedReview = st.activities[idx].aiReview;
      const cacheIsCurrentVersion =
        (st.activities[idx].aiReviewVersion || 1) >= CURRENT_AI_REVIEW_VERSION;
      const cacheMatchesLocale =
        Boolean(cachedReview) &&
        cacheIsCurrentVersion &&
        (locale === 'en' ? !hasChineseChars(cachedReview) : hasChineseChars(cachedReview));

      if (!body.force && cachedReview && cacheMatchesLocale) {
        return sendJson(
          res,
          200,
          { ok: true, activity: st.activities[idx], review: cachedReview, cached: true },
          allowOrigin
        );
      }

      const todayYmd = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
      const sevenDaysAgo = new Date(Date.now() - 7 * 86400_000).toISOString().slice(0, 10);
      const recent7dTss = Math.round(
        st.activities
          .filter((a) => a.date >= sevenDaysAgo)
          .reduce((s, a) => s + (a.tss || 0), 0)
      );

      const rideDateYmd = (st.activities[idx].date || todayYmd).slice(0, 10);
      const nextDayYmd = addDaysYmd(rideDateYmd, 1);
      const appliedPlanForReview = st.activePlan?.appliedToCalendar === true ? st.activePlan : null;
      const summarizeCalendarDay = (ymd: string): string | null => {
        const parts: string[] = [];
        const schedItems = (st.scheduledWorkouts || []).filter(
          (s) => s && s.date === ymd && s.status !== 'skipped'
        );
        for (const item of schedItems.slice(0, 2)) {
          const min = item.workout?.duration_seconds
            ? `${Math.round(item.workout.duration_seconds / 60)}分钟`
            : '';
          const npPct = item.workout?.normalized_power_pct
            ? `目标约 ${Math.round(item.workout.normalized_power_pct * 100)}% FTP`
            : '';
          parts.push(`排课「${item.title}」${min || npPct ? `（${[min, npPct].filter(Boolean).join(' · ')}）` : ''}`);
        }
        if (parts.length === 0 && appliedPlanForReview) {
          const planDay = appliedPlanForReview.days.find((d) => d.date === ymd);
          if (planDay) {
            if (planDay.dayType === 'rest') {
              parts.push('备赛计划：休息日');
            } else {
              const min = planDay.workout?.duration_seconds
                ? `${Math.round(planDay.workout.duration_seconds / 60)}分钟`
                : '';
              parts.push(`备赛计划「${planDay.title}」${min ? `（${min}）` : ''}`);
            }
          }
        }
        const dayStrs = (st.strengthActivities || []).filter((s) => s && s.date === ymd);
        for (const s of dayStrs.slice(0, 1)) {
          parts.push(`同日力量「${s.name}」(${s.durationMin}m)`);
        }
        return parts.length > 0 ? parts.join('；') : null;
      };
      const sameDayCalendarSummary = summarizeCalendarDay(rideDateYmd);
      const nextDayCalendarSummary = summarizeCalendarDay(nextDayYmd);

      const startedAt = Date.now();
      const resAi = await generateSingleRideAiReview({
        activity: st.activities[idx],
        ftp: st.profile.ftp,
        weightKg: st.profile.weightKg,
        gender: st.profile.gender,
        recent7dTss,
        allActivities: st.activities,
        wellnessRecent: st.wellnessRecent,
        coachMemory: { ...getDefaultCoachMemory(), ...(st.coachMemory || {}) },
        coachBrain: st.coachBrain,
        customFuelPantry: st.customFuelPantry,
        sameDayCalendarSummary,
        nextDayCalendarSummary,
        todayYmd,
        locale,
      });

      // Plugin: Ride Review -> write biomechanics/L-R knee protection back to global Coach Brain
      const rrDossier = buildAthleteDossier({
        activities: st.activities,
        wellnessRecent: st.wellnessRecent,
        strengthActivities: st.strengthActivities,
        ftp: st.profile.ftp,
        weightKg: st.profile.weightKg,
        todayYmd,
        coachMemory: st.coachMemory,
        coachBrain: st.coachBrain,
      });
      const rrOps = buildRideReviewPluginMemoryOps({
        activity: st.activities[idx],
        todayYmd,
        dossier: rrDossier,
      });
      if (rrOps.length > 0) {
        const committed = commitGlobalMemoryOps({
          brain: ensureCoachBrain(st.coachBrain, st.coachMemory),
          legacyMemory: st.coachMemory,
          ops: rrOps,
          todayYmd,
        });
        st.coachBrain = committed.brain;
      }

      st.activities[idx] = {
        ...st.activities[idx],
        aiReview: resAi.text,
        aiReviewAt: new Date().toISOString(),
        aiReviewVersion: CURRENT_AI_REVIEW_VERSION,
      };
      saveUserState(uid, st);
      trackServerEvent('server_ai_ride_review', {
        userId: uid,
        path: pathname,
        durationMs: Date.now() - startedAt,
        props: { cached: false, originProvider: st.activities[idx].originProvider },
      });
      return sendJson(
        res,
        200,
        { ok: true, activity: st.activities[idx], review: resAi.text, cached: false },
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
        const ai = await generateHexagonCoachAdvice(report, locale);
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
        const validCats = new Set([
          'chrono_schedule',
          'health_injury',
          'diet_micronutrient',
          'strength',
          'gear_sensor',
          'preference',
          'goal',
        ]);
        const category =
          body.category && validCats.has(body.category)
            ? body.category
            : /深蹲|练腿|力量|硬拉|撸铁|squat|lift|strength/i.test(cleanText)
              ? 'strength'
              : /点|小时|睡|周一|周二|周三|周四|周五|周六|周日|晚课|早起|sleep|pm|am/i.test(cleanText)
                ? 'chrono_schedule'
                : /膝|腰|伤|痛|生理期|黄体|经期|出汗|盐|knee|injury|cycle/i.test(cleanText)
                  ? 'health_injury'
                  : /减脂|肌酸|吃素|牛肉|红肉|咖啡|饮食|忌口|过敏|乳糖|外卖|食堂|能量胶|diet|creatine|iron|lactose|vegan/i.test(
                        cleanText
                      )
                    ? 'diet_micronutrient'
                    : 'preference';
        ops.push({
          op: 'upsert_fact',
          key:
            category === 'diet_micronutrient'
              ? `diet.note_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`
              : `user.note_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
          category,
          summaryZh: cleanText,
          summaryEn: cleanText,
          confidence: 'confirmed',
          sourcePlugin: category === 'diet_micronutrient' ? 'user:nutrition_pref' : 'user:impression',
        });
      }
      const committed = commitGlobalMemoryOps({
        brain: ensureCoachBrain(st.coachBrain, st.coachMemory),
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
      const schedToday = (st.scheduledWorkouts || []).find(
        (s) => s && s.date === todayYmd && s.status !== 'skipped'
      );
      const appliedPlanDay =
        st.activePlan?.appliedToCalendar === true
          ? st.activePlan.days.find((d) => d.date === todayYmd) || null
          : null;
      const todayPlanTitle = schedToday?.title || appliedPlanDay?.title || null;
      const todayPlanPurpose =
        schedToday?.notes || schedToday?.workout?.description?.slice(0, 100) || appliedPlanDay?.purpose || null;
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

    // ── Daily AI Coach Conversation + 1-Sentence Meal Auto-Logger ──
    const resolveSafeCoachDate = (raw?: string | null): string => {
      const serverToday = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
      if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return serverToday;
      const diffMs = Math.abs(Date.parse(`${raw}T00:00:00Z`) - Date.parse(`${serverToday}T00:00:00Z`));
      return Number.isFinite(diffMs) && diffMs <= 86_400_000 * 1.5 ? raw : serverToday;
    };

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
      return sendJson(res, 200, { ok: true, date: dateYmd, messages, quota }, allowOrigin);
    }

      if (req.method === 'POST' && pathname === '/api/coach/chat') {
      const body = await readJsonBody<{
        message?: string;
        date?: string;
        source?: 'chip' | 'input';
        chipId?: string;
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

      if (quotaBefore.remaining <= 0) {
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
                ? 'You’ve used today’s 2 free coach turns. Upgrade to Pro for unlimited daily coaching, 1-sentence meal logging, and training memory.'
                : '今日 2 次免费私教对话已用完 · 升级 Pro 解锁每日深度私教问答、不限次一句话营养自动记录与长期训练记忆',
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

      const schedToday = (st.scheduledWorkouts || []).find(
        (s) => s && s.date === dateYmd && s.status !== 'skipped'
      );
      const schedTomorrow = (st.scheduledWorkouts || []).find(
        (s) => s && s.date === tomorrowYmd && s.status !== 'skipped'
      );
      const planTodayApplied =
        st.activePlan?.appliedToCalendar === true
          ? st.activePlan.days.find((d) => d.date === dateYmd && d.dayType !== 'rest') || null
          : null;
      const planTomorrowApplied =
        st.activePlan?.appliedToCalendar === true
          ? st.activePlan.days.find((d) => d.date === tomorrowYmd && d.dayType !== 'rest') || null
          : null;
      const planTodayDraft =
        !schedToday && !planTodayApplied && Array.isArray(st.activePlan?.days)
          ? st.activePlan!.days.find((d) => d.date === dateYmd && d.dayType !== 'rest') || null
          : null;
      const planTomorrowDraft =
        !schedTomorrow && !planTomorrowApplied && Array.isArray(st.activePlan?.days)
          ? st.activePlan!.days.find((d) => d.date === tomorrowYmd && d.dayType !== 'rest') || null
          : null;
      const planToday = planTodayApplied || planTodayDraft;
      const planTomorrow = planTomorrowApplied || planTomorrowDraft;

      const todayPlannedTitle = schedToday?.title || planToday?.title || schedToday?.workout?.name || planToday?.workout?.name || null;
      const todayPlannedWorkout = schedToday?.workout
        ? hydrateWorkoutServerSide(schedToday.workout)
        : planToday?.workout
          ? hydrateWorkoutServerSide(planToday.workout)
          : null;
      const todayPlannedSummary = formatPlannedWorkoutDetailForCoach({
        title: todayPlannedTitle,
        workout: todayPlannedWorkout,
        dayType: planToday?.dayType || null,
        notes: schedToday?.notes || planToday?.coachNote || null,
        isDraftPlan: Boolean(planTodayDraft && !schedToday),
        ftp: st.profile.ftp,
        locale,
      });

      const tomorrowWorkoutTitle =
        schedTomorrow?.title ||
        planTomorrow?.title ||
        schedTomorrow?.workout?.name ||
        planTomorrow?.workout?.name ||
        null;
      const tomorrowWorkoutObj = schedTomorrow?.workout
        ? hydrateWorkoutServerSide(schedTomorrow.workout)
        : planTomorrow?.workout
          ? hydrateWorkoutServerSide(planTomorrow.workout)
          : null;
      const tomorrowWorkoutSummary = formatPlannedWorkoutDetailForCoach({
        title: tomorrowWorkoutTitle,
        workout: tomorrowWorkoutObj,
        dayType: planTomorrow?.dayType || null,
        notes: schedTomorrow?.notes || planTomorrow?.coachNote || null,
        isDraftPlan: Boolean(planTomorrowDraft && !schedTomorrow),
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
      const personalBlueprint = buildPersonalWeekHabitBlueprint({
        todayYmd: dateYmd,
        activities: st.activities || [],
        strengthActivities: st.strengthActivities || [],
        coachBrain: st.coachBrain || null,
        coachMemory: effectiveMemoryForHabit,
      });
      const safeCandidatePack = buildHabitAndRecoverySafeCandidates({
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
      const candidateWorkouts = safeCandidatePack.candidates;
      const courseQuery = detectCalendarCourseExecutionQuery({
        userMessage,
        todayPlannedTitle,
        tomorrowWorkoutTitle,
      });

      const startedAt = Date.now();
      const llmOut = await generateDailyCoachChatReply({
        message: userMessage,
        todayYmd: dateYmd,
        localHour,
        ftp: st.profile.ftp,
        weightKg: st.profile.weightKg,
        gender: st.profile.gender,
        isPro,
        recentActivities: st.activities || [],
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
          (detectMealLogIntent(userMessage) || mealRef.matched)
      );
      const shouldAutoLogMeal = llmOut.live
        ? Boolean(
            (llmOut.mealLog && llmOut.mealLog.items.length > 0) ||
              llmMissedReferencedMeal ||
              llmClaimedMealWithoutItems ||
              (mealRef.matched && Boolean(mealRef.referencedMeal || mealRef.extraText))
          )
        : !isPureReminderFallback && (detectMealLogIntent(userMessage) || mealRef.matched);

      let loggedMealPayload: {
        mealId: string;
        date: string;
        slot: MealSlot;
        rawText: string;
        items?: FoodItemEstimate[];
        totalKcal: number;
        carbG: number;
        proteinG: number;
        fatG: number;
        aiNote?: string;
        source: 'ai' | 'custom' | 'fallback';
        savedCustomFood?: CoachChatSavedCustomFood;
      } | null = null;
      let matchedCustomFoodsInChat: CustomFoodItem[] = [];
      let updatedDashboard = nutritionBefore;
      let replyText = llmOut.reply;
      let resolvedIntent = llmOut.intent || (shouldAutoLogMeal ? 'meal_log' : 'general_coach');
      let recommendedWorkout: Workout | null = null;
      let recommendedTargetDate: string | null = null;
      let memoryUpdated = false;
      let updatedMemory = null as typeof st.coachMemory | null;

      if (shouldAutoLogMeal) {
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
        const wantsLightSpin = /排酸|短骑|30分|45分|short recovery|easy spin/.test(
          userMessage.toLowerCase()
        );
        const detCandidate = wantsLightSpin
          ? candidateWorkouts[candidateWorkouts.length - 1] || safeCandidatePack.primaryCandidate
          : safeCandidatePack.primaryCandidate;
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
          hadQualityPrevDayForTarget: safeCandidatePack.hadQualityPrevDay,
          targetHabitDurationMin: safeCandidatePack.targetHabitMin,
          candidateWorkout: detCandidate,
          locale,
        });
        resolvedIntent = det.intent;
        replyText = det.reply;
        recommendedWorkout = det.recommendedWorkout;
        recommendedTargetDate = det.recommendedTargetDate;
      } else if (llmOut.recommendedWorkoutId) {
        const plannedObjForQuery =
          courseQuery.targetDay === 'tomorrow' ? tomorrowWorkoutObj : todayPlannedWorkout;
        const plannedTitleForQuery =
          courseQuery.targetDay === 'tomorrow' ? tomorrowWorkoutTitle : todayPlannedTitle;
        const hasBackToBackConflict =
          courseQuery.isAskingExistingCourse &&
          safeCandidatePack.hadQualityPrevDay &&
          isHighIntensityWorkout(plannedObjForQuery, plannedTitleForQuery);
        const suppressUnsolicitedCard =
          courseQuery.isAskingExistingCourse && !hasBackToBackConflict;

        const asksForWorkout =
          !suppressUnsolicitedCard &&
          (resolvedIntent === 'workout_recommend' ||
            resolvedIntent === 'plan_adjust' ||
            hasBackToBackConflict ||
            /课|练|骑|训练|换课|排课|排酸|酸痛|加班|压缩|明天|workout|ride|train|plan|sore/i.test(
              userMessage
            ));
        const isLightUtilityTurn =
          isReminderOnlyTurn ||
          resolvedIntent === 'meal_log' ||
          Boolean(llmOut.saveCustomFood);
        if (asksForWorkout && !isLightUtilityTurn) {
          let picked =
            candidateWorkouts.find((w) => w.id === llmOut.recommendedWorkoutId) || null;
          if (picked && safeCandidatePack.hadQualityPrevDay && !isPureAerobicWorkout(picked)) {
            picked = safeCandidatePack.primaryCandidate;
          }
          recommendedWorkout = picked;
          recommendedTargetDate = picked
            ? llmOut.recommendedTargetDay === 'tomorrow' || safeCandidatePack.targetDay === 'tomorrow'
              ? tomorrowYmd
              : dateYmd
            : null;
        }
      }

      // Global Unified Coach Brain write-back (LLM structured actions + deterministic guardrails & plugins)
      let loggedStrengthPayload: CoachChatLoggedStrength | null = null;
      let loggedMicronutrientsPayload: CoachChatLoggedMicronutrients | null = null;
      const pendingOps: CoachMemoryOp[] = [...(llmOut.memoryOps || [])];

      // Plugin: Bidirectional Training Calendar Scheduler (single-day & full-week scheduling / clearing)
      let scheduledCalendarPayload: import('../src/types.ts').CoachChatScheduledCalendar | null = null;
      if (!isReminderOnlyTurn && resolvedIntent !== 'meal_log' && !loggedMealPayload) {
        const explicitTodayMinOverride = extractExplicitTodayPlannedMin(userMessage);
        const effectiveCalOps = buildFallbackCalendarOpsIfNeeded({
          userMessage,
          existingOps: llmOut.calendarOps || [],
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
          });
          if (calExec.receipt) {
            st.scheduledWorkouts = calExec.nextScheduledWorkouts;
            saveUserState(uid, st);
            scheduledCalendarPayload = calExec.receipt;
            resolvedIntent = 'plan_adjust';
            // Suppress duplicate single-workout card when calendar items were directly scheduled
            recommendedWorkout = null;
            recommendedTargetDate = null;
            updatedDashboard = buildNutritionDashboardForDate(dateYmd, 0, 0, true);

            const rawSchedSignature = (llmOut.calendarOps || [])
              .map((o) => `${o.action}:${o.date}:${o.focus || ''}`)
              .join(',');
            const effSchedSignature = [
              ...calExec.receipt.clearedDates.map((d) => `clear:${d}:`),
              ...calExec.receipt.addedItems.map((a) => `schedule:${a.date}:${a.category}`),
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
                  : `昨天刚顶完高强度课、今天再骑长距离有氧，连续负荷已经吃满了，明天绝不能再硬接强度课！已直接帮你在训练日历里把明天（${tomWdZh}）撤成彻底休息，${followZh}`;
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

      if (mergedMicroEntries.length > 0) {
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
      if (parsedStrength) {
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
      if (isPro && llmOut.memoryNoteToAppend) {
        const note = llmOut.memoryNoteToAppend.trim();
        if (note.length >= 2) {
          const prevMem = { ...getDefaultCoachMemory(), ...(st.coachMemory || {}) };
          if (!prevMem.customNotes.includes(note)) {
            const combined = prevMem.customNotes ? `${prevMem.customNotes}；${note}` : note;
            st.coachMemory = {
              ...prevMem,
              customNotes: combined.slice(0, 300),
              updatedAt: new Date().toISOString(),
            };
            updatedMemory = st.coachMemory;
            memoryUpdated = true;
          }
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
      const curBrain = ensureCoachBrain(st.coachBrain, st.coachMemory);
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

      const nowIso = new Date().toISOString();
      const userEntry = {
        id: `cc_u_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        role: 'user' as const,
        content: userMessage,
        createdAt: nowIso,
      };
      const assistantEntry = {
        id: `cc_a_${Date.now() + 1}_${Math.random().toString(36).slice(2, 5)}`,
        role: 'assistant' as const,
        content: replyText,
        createdAt: nowIso,
        intent: resolvedIntent,
        loggedMeal: loggedMealPayload,
        loggedStrength: loggedStrengthPayload,
        loggedMicronutrients: loggedMicronutrientsPayload,
        ...(savedCustomFoodPayload ? { savedCustomFood: savedCustomFoodPayload } : {}),
        ...(scheduledCalendarPayload ? { scheduledCalendar: scheduledCalendarPayload } : {}),
        recommendedWorkout: recommendedWorkout || null,
        recommendedTargetDate: recommendedTargetDate || null,
        memoryUpdated,
        ...(memorySavedSummaries.length > 0 ? { memorySavedSummaries } : {}),
      };

      const nextMessages = [...history, userEntry, assistantEntry].slice(-MAX_COACH_CHAT_MESSAGES);
      st.coachChat = {
        date: dateYmd,
        turnsUsedToday: quotaBefore.used + 1,
        messages: nextMessages,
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
          hasWorkoutRec: Boolean(recommendedWorkout),
          scheduledCalendarCount: scheduledCalendarPayload?.addedItems.length || 0,
          memoryUpdated,
          source: body.source || 'input',
          chipId: body.chipId || null,
        },
      });

      return sendJson(
        res,
        200,
        {
          ok: true,
          message: assistantEntry,
          messages: nextMessages,
          quota: quotaAfter,
          loggedMeal: loggedMealPayload,
          loggedStrength: loggedStrengthPayload,
          loggedMicronutrients: loggedMicronutrientsPayload,
          savedCustomFood: savedCustomFoodPayload,
          scheduledCalendar: scheduledCalendarPayload,
          ...(scheduledCalendarPayload ? { scheduledWorkouts: st.scheduledWorkouts || [] } : {}),
          nutritionDashboard: updatedDashboard,
          coachBrain: st.coachBrain,
          ...(llmOut.updatedFuelPantry ? { customFuelPantry: st.customFuelPantry } : {}),
          ...(loggedStrengthPayload ? { strengthActivities: st.strengthActivities || [] } : {}),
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
      saveUserState(uid, st);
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
      let targetReceipt: import('../src/types.ts').CoachChatScheduledCalendar | null = null;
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
        const rec = targetReceipt as import('../src/types.ts').CoachChatScheduledCalendar;
        const addedIds = new Set(rec.addedItems.map((x) => x.itemId));
        const kept = (st.scheduledWorkouts || []).filter((item) => item && !addedIds.has(item.id));
        const restored = [...kept, ...(rec.previousItems || [])].sort((a, b) =>
          a.date.localeCompare(b.date)
        );
        st.scheduledWorkouts = restored;
      }
      saveUserState(uid, st);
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
      return sendJson(res, 200, { ok: true, audit, ...chatRes }, allowOrigin);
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
      st.activePlan = result.plan;
      saveUserState(uid, st);
      trackServerEvent('server_plan_day_action', {
        userId: uid,
        path: pathname,
        props: { action: body.action, date: body.date },
      });
      return sendJson(res, 200, { ok: true, plan: result.plan, summary: result.summary }, allowOrigin);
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
        const [brief, bespokeOps] = await Promise.all([
          generateRaceCoachBrief(plan, audit90d, locale, st.customFuelPantry),
          composeCustomWorkoutsForPlan(plan, audit90d, locale),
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
      const audit90d = buildLast30DaysAudit(st.activities, st.profile.ftp, st.profile.weightKg, Date.now(), {
        profile: st.profile,
        empiricalPool: getEmpiricalPool(),
      });
      const brief = await generateRaceCoachBrief(planSnapshot, audit90d, locale, st.customFuelPantry);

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
      const sync = await syncRealIcuActivities(uid, days || 365);
      return sendJson(res, 200, { ok: true, sync }, allowOrigin);
    }

    if (req.method === 'POST' && pathname === '/api/sync/strava') {
      const { days } = await readJsonBody<{ days?: number }>(req);
      const sync = await syncRealStravaActivities(uid, days || 365);
      return sendJson(res, 200, { ok: true, sync }, allowOrigin);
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

    return sendJson(res, 404, { error: `未知接口: ${req.method} ${pathname}` }, allowOrigin);
  } catch (err: any) {
    trackServerEvent('server_api_error', {
      userId: getAuthUser(req)?.id || null,
      path: pathname,
      props: { method: req.method || 'GET', errorCategory: classifyErrorCategory(err) },
    });
    return sendJson(res, 500, { error: err?.message || '服务端内部错误' }, allowOrigin);
  }
});

let weeklyEmailSweepRunning = false;

async function runWeeklyReportEmailSweep(): Promise<void> {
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

function startWeeklyReportEmailScheduler(): void {
  const timer = setInterval(() => {
    void runWeeklyReportEmailSweep();
  }, 20 * 60_000);
  if (typeof timer.unref === 'function') timer.unref();
}

process.on('unhandledRejection', (reason) => {
  const errName = String((reason as any)?.name || 'Unknown');
  const rawMsg = String((reason as any)?.message || reason || '').slice(0, 200);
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
  console.log(`[CyclingHub BFF] Region: ${cfg.deployRegion} | StepFun LLM: ${cfg.stepfunModel} (${cfg.stepfunSource})`);
});
