/**
 * Coach Plugin: Proactive Daily Coach Conversation, Structured Actions & JSON Rescue.
 */
import {
  DETERMINISTIC_POWER_MODEL,
  filterLlmEligibleActivities,
  hasOnlyStravaActivities,
  sanitizeDashboardForLlm,
} from '../../services/stravaCompliance.ts';
import {
  callStepFunChat,
  DIM_EN_LABEL,
  DIM_EN_SHORT,
  EN_ONLY_GUARD,
  HUMAN_COACH_VOICE_CHARTER_EN,
  HUMAN_COACH_VOICE_CHARTER_ZH,
  normalizeEscapedNewlines,
  formatCoachMemoryForPrompt,
  formatEnAuditSummary,
  formatEnCoachMemory,
  formatGpxProfileForPrompt,
  SLOT_EN,
  STIMULUS_EMPHASIS_EN_LABELS,
  STIMULUS_EN_LABEL,
  WEEKDAY_EN_LIST,
} from '../../services/stepfunGateway.ts';
import { fallbackParseChineseMeal } from '../../engines/nutrition.ts';
import {
  parseFeedbackStimulusEmphasis,
  STIMULUS_EMPHASIS_LABELS,
} from '../../engines/goalWorkoutComposer.ts';
import { sanitizeAiCustomWorkout } from '../../engines/racePlanEngine.ts';
import { buildLast30DaysAudit, formatAudit30dForPrompt } from '../../engines/trainingAudit.ts';
import { estimateCurrentFtp } from '../../engines/ftpEstimator.ts';
import { detectRideExecutionWins } from '../../../src/utils/rideWinsEngine.ts';
import type {
  ActivityRecord,
  AiCustomWorkoutSpec,
  CoachBrainState,
  CoachChatMessage,
  CoachMemoryOp,
  CoachMemoryProfile,
  CustomFoodItem,
  CustomFuelProduct,
  DailyNutritionDashboard,
  FoodItemEstimate,
  GpxSpecialtyRecommendation,
  HexagonReport,
  MealLogEntry,
  MealSlot,
  MicronutrientLogEntry,
  PlanChatMessage,
  PlanRevisionOp,
  PlanStimulusEmphasis,
  RacePlanInput,
  RaceType,
  ScheduledWorkoutItem,
  StrengthActivityRecord,
  TodayCoachRecommendation,
  TrainingAudit30d,
  TrainingPlan,
  WeekdayTrainingRule,
  WellnessSnapshot,
  Workout,
} from '../../../src/types.ts';
import { computeRecoveryCapacityProfile } from '../../../src/utils/coachOpeningHook.ts';
import {
  isConsultativeSingleDayAdjustQuery,
  resolvePendingAbChoice,
} from '../../../src/utils/coachingLoopMatcher.ts';
import { compileCoachContext } from '../brain/contextCompiler.ts';
import {
  resolveCoachReplyDepthGear,
  selectDynamicGoldExemplars,
} from '../goldExemplars.ts';
import { extractDeterministicMemoryOps } from '../brain/memoryBus.ts';
import { buildFuelPantryPluginMemoryOps } from './index.ts';
import { SLOT_ZH } from './nutritionLlmPlugin.ts';
import { sanitizeRideReviewText } from './rideReviewAndBriefPlugin.ts';
import {
  createFuelPantryToolRuntime,
  formatFuelPantryBriefLine,
  resolveEffectiveFuelPantry,
  type FuelPantryToolInvocation,
} from '../tools/fuelPantryTools.ts';
import {
  createCalendarToolRuntime,
  type CalendarToolPickRecord,
} from '../tools/calendarTools.ts';
import {
  buildPersonalWeekHabitBlueprint,
  detectRestPeriodMode,
  formatMultiDayBlockLoadGuardForPrompt,
  formatPersonalHabitBlueprintForPrompt,
  formatUpcoming14dCalendarForPrompt,
  isPureAerobicWorkout,
  sanitizeLlmCalendarOps,
  shiftYmdUtc,
  type LlmCalendarOp,
} from '../calendarOps.ts';
import { clampWorkoutsToTimeWindow } from '../brain/arbitration.ts';
import {
  buildMemoryOpsFromLlmActions,
  formatCustomFoodsForPrompt,
  sanitizeLlmDietaryAvoidances,
  sanitizeLlmMicronutrientLogs,
  sanitizeLlmReminderOps,
  sanitizeLlmSaveCustomFood,
  sanitizeLlmStrengthLog,
  type LlmMicronutrientLog,
  type LlmReminderOp,
  type LlmSaveCustomFood,
  type LlmStrengthLog,
} from '../llmActions.ts';
import {
  detectMealLogIntent,
  formatLatestRideDetailForPrompt,
  formatRecoveryCapacityForPrompt,
  inferMealSlotFromText,
  sanitizeCoachReactionEmoji,
  sanitizeMealItems,
  stripMealCommandWrapper,
} from '../../engines/coachChat.ts';

export interface DailyCoachChatLlmOutput {
  intent: CoachChatMessage['intent'];
  reply: string;
  userReaction: string | null;
  mealLog: {
    slot: MealSlot;
    rawText: string;
    items: FoodItemEstimate[];
    note: string;
  } | null;
  /** True when the rider corrected/clarified a meal just logged earlier in the conversation; updates in-place instead of inserting a duplicate. */
  amendLastMeal?: boolean;
  micronutrientLogs: LlmMicronutrientLog[];
  saveCustomFood: LlmSaveCustomFood | null;
  reminderOps: LlmReminderOp[];
  dietaryAvoidances: string[];
  strengthLog: LlmStrengthLog | null;
  calendarOps: LlmCalendarOp[];
  /** True when calendarOps came from explicit `schedule_workout` / `clear_calendar_day` tool calls. */
  calendarOpsFromTools?: boolean;
  recommendedWorkoutId: string | null;
  recommendedTargetDay: 'today' | 'tomorrow' | null;
  /** Concrete YYYY-MM-DD chosen by the model (any date — tomorrow, day after tomorrow, next Sat...). */
  recommendedTargetDate?: string | null;
  /** Dates the model looked up through the calendar tools this turn. */
  calendarQueriedDates?: string[];
  /** Every calendar tool call the model made this turn, in order (observability). */
  calendarToolCalls?: Array<{ name: string; args: Record<string, unknown> }>;
  /** Set when the card was filled from the model's own `pick_workout_for_date` shortlist. */
  recommendedWorkoutSource?: 'model_tool_pick';
  /**
   * Model's own turn classification (regex is only the fallback):
   * - consultativeOnly: rider is consulting, so the calendar must NOT be mutated this turn.
   * - restPeriodDeclared: rider is in a rest / deload / reduction period.
   * - todayMinOverride: minutes the rider explicitly said they have today.
   */
  consultativeOnly?: boolean;
  restPeriodDeclared?: boolean;
  todayMinOverride?: number | null;
  memoryNoteToAppend: string | null;
  memoryPatch?: Partial<CoachMemoryProfile> | null;
  memoryOps?: CoachMemoryOp[];
  updatedFuelPantry?: CustomFuelProduct[];
  fuelPantryToolCalls?: FuelPantryToolInvocation[];
  live: boolean;
  model: string;
}

const DAILY_CHAT_JSON_KEYS = [
  'intent',
  'reply',
  'userReaction',
  'mealLog',
  'amendLastMeal',
  'micronutrientLogs',
  'saveCustomFood',
  'reminderOps',
  'dietaryAvoidances',
  'strengthLog',
  'calendarOps',
  'recommendedWorkoutId',
  'recommendedTargetDate',
  'recommendedTargetDay',
  'consultativeOnly',
  'restPeriodDeclared',
  'todayMinOverride',
  'memoryNoteToAppend',
] as const;

export { normalizeEscapedNewlines };

function unescapeLooseJsonString(raw: string): string {
  return normalizeEscapedNewlines(
    raw
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\')
  );
}

export interface ParsedDailyCoachChatResult {
  parsed: Record<string, any>;
  mode: 'strict_json' | 'rescued_json' | 'natural_text';
}

/**
 * Resilient parser for `generateDailyCoachChatReply` LLM responses:
 * 1) Strict `JSON.parse` when valid JSON object is returned.
 * 2) Rescue extraction when model leaves unescaped double quotes inside `"reply"`
 *    or slightly malforms trailing JSON fields.
 * 3) Direct natural-language passthrough when model answers in plain prose without JSON.
 */
export function parseDailyCoachChatLlmOutput(rawText: string): ParsedDailyCoachChatResult | null {
  const cleaned = String(rawText || '')
    .trim()
    .replace(/^```(?:json|text|markdown)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  if (!cleaned) return null;

  const first = cleaned.indexOf('{');
  const last = cleaned.lastIndexOf('}');
  if (first >= 0 && last > first) {
    const candidate = cleaned.slice(first, last + 1);
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const replyStr =
          typeof (parsed as any).reply === 'string'
            ? normalizeEscapedNewlines((parsed as any).reply)
            : '';
        if (replyStr) {
          return { parsed: { ...(parsed as Record<string, any>), reply: replyStr }, mode: 'strict_json' };
        }
      }
    } catch {
      // Fall through to loose JSON field rescue
    }

    // Attempt 2a: unescaped inner quotes — capture until next top-level known key or closing brace
    const nextKeyPattern = DAILY_CHAT_JSON_KEYS.filter((k) => k !== 'reply').join('|');
    const looseRe = new RegExp(
      `"reply"\\s*:\\s*"([\\s\\S]*?)"\\s*(?:,\\s*"(?:${nextKeyPattern})"\\s*:|\\s*}\\s*$)`,
      'i'
    );
    const looseMatch = candidate.match(looseRe);
    let rescuedReply = looseMatch ? unescapeLooseJsonString(looseMatch[1]) : '';

    // Attempt 2b: fallback to standard escaped JSON string match for "reply"
    if (!rescuedReply) {
      const strictReplyMatch = candidate.match(/"reply"\s*:\s*"((?:\\.|[^"\\])*)"/);
      if (strictReplyMatch) rescuedReply = unescapeLooseJsonString(strictReplyMatch[1]);
    }

    if (rescuedReply && rescuedReply.length >= 2) {
      const intentMatch = candidate.match(
        /"intent"\s*:\s*"(meal_log|ride_review|workout_recommend|plan_adjust|general_coach)"/
      );
      const memMatch = candidate.match(/"memoryNoteToAppend"\s*:\s*"((?:\\.|[^"\\])*)"/);
      const amendMatch = /"amendLastMeal"\s*:\s*true\b/i.test(candidate);
      return {
        parsed: {
          intent: intentMatch ? intentMatch[1] : 'general_coach',
          reply: rescuedReply,
          ...(amendMatch ? { amendLastMeal: true } : {}),
          ...(memMatch ? { memoryNoteToAppend: unescapeLooseJsonString(memMatch[1]) } : {}),
        },
        mode: 'rescued_json',
      };
    }

    // Text looked like malformed JSON with no recoverable reply — do not dump broken braces to user
    return null;
  }

  // Attempt 3: clean natural-language reply (no JSON wrapper at all, never raw <tool_call> XML)
  const looksLikeBrokenJson =
    /^\s*[{[]/.test(cleaned) ||
    cleaned.includes('<tool_call') ||
    cleaned.includes('<function=') ||
    /"(?:mealLog|micronutrientLogs|calendarOps|recommendedWorkoutId|memoryNoteToAppend)"\s*:/.test(
      cleaned
    );
  if (!looksLikeBrokenJson && cleaned.length >= 6) {
    return {
      parsed: {
        intent: 'general_coach',
        reply: normalizeEscapedNewlines(cleaned).slice(0, 1200),
      },
      mode: 'natural_text',
    };
  }

  return null;
}

/**
 * Deterministic pre-computed FTP / eFTP / latest-20m×0.95 ledger injected into Daily Coach prompt.
 * Strictly strips `isStravaDerived === true` activities before calculation so Strava compliance
 * hard isolation is guaranteed even if callers pass unfiltered activity arrays.
 */
export function buildDeterministicFtpPromptBlock(params: {
  activities: ActivityRecord[];
  ftp: number;
  weightKg: number;
  todayYmd: string;
  locale: 'zh' | 'en';
}): string {
  const isEn = params.locale === 'en';
  const eligible = filterLlmEligibleActivities(params.activities || []);
  const safeFtp = Math.max(80, Math.round(Number(params.ftp) || 200));
  const safeWeight = Math.max(35, Number(params.weightKg) || 65);
  const currentWKg = (safeFtp / safeWeight).toFixed(2);
  const parsedNoonMs = Date.parse(`${params.todayYmd}T12:00:00Z`);
  const nowMs = Number.isFinite(parsedNoonMs) ? parsedNoonMs : Date.now();

  const est42 = estimateCurrentFtp({
    activities: eligible,
    currentFtp: safeFtp,
    weightKg: safeWeight,
    lookbackDays: 42,
    nowMs,
  });
  const est90 = estimateCurrentFtp({
    activities: eligible,
    currentFtp: safeFtp,
    weightKg: safeWeight,
    lookbackDays: 90,
    nowMs,
  });

  const sortedEligible = [...eligible].sort((a, b) => {
    const dCmp = (b.date || '').localeCompare(a.date || '');
    if (dCmp !== 0) return dCmp;
    return (b.startEpochSec || 0) - (a.startEpochSec || 0);
  });
  const latestRide = sortedEligible[0] || null;
  const latest20W =
    latestRide && Number(latestRide.cpWindows?.['1200']?.watts || 0) > 0
      ? Math.round(Number(latestRide.cpWindows['1200'].watts))
      : null;

  const formatAnchorBasis = (rep: ReturnType<typeof estimateCurrentFtp>): string => {
    const anchor =
      rep.candidates.find((c) => c.id === rep.primaryAnchorId) || rep.candidates[0] || null;
    if (!anchor) return isEn ? 'power envelope' : '连续功率包络';
    if (anchor.id === 'cp_model') {
      return `CP ${anchor.rawWatts}W ${anchor.factorLabel} (${anchor.activityName})`;
    }
    return `${anchor.durationLabel} ${anchor.rawWatts}W ${anchor.factorLabel} (${anchor.activityDate})`;
  };

  const lines: string[] = [
    isEn
      ? '[System Pre-Computed Authoritative FTP Ledger (cite these exact numbers when discussing FTP or W/kg — NEVER do mental multiplication/division)]'
      : '【系统预计算 FTP 权威账本（回答 FTP / eFTP / 功体比问题时必须直接引用以下精确数字，严禁自行心算乘除！）】',
    isEn
      ? `- Current profile FTP: ${safeFtp}W (${currentWKg} W/kg, weight ${safeWeight}kg)`
      : `- 当前档案设定 FTP：${safeFtp}W（${currentWKg} W/kg，体重 ${safeWeight}kg）`,
  ];

  if (est42.estimatedFtp !== null) {
    const wkg42 = (est42.estimatedFtp / safeWeight).toFixed(2);
    lines.push(
      isEn
        ? `- Deterministic 42d eFTP: ${est42.estimatedFtp}W (${wkg42} W/kg, confidence: ${est42.confidence}; basis: ${formatAnchorBasis(est42)})`
        : `- 近 42 天确定性 eFTP：${est42.estimatedFtp}W（${wkg42} W/kg，${est42.confidenceLabel}；依据：${formatAnchorBasis(est42)}）`
    );
  }
  if (est90.estimatedFtp !== null) {
    const wkg90 = (est90.estimatedFtp / safeWeight).toFixed(2);
    lines.push(
      isEn
        ? `- Deterministic 90d eFTP: ${est90.estimatedFtp}W (${wkg90} W/kg, confidence: ${est90.confidence}; basis: ${formatAnchorBasis(est90)})`
        : `- 近 90 天确定性 eFTP：${est90.estimatedFtp}W（${wkg90} W/kg，${est90.confidenceLabel}；依据：${formatAnchorBasis(est90)}）`
    );
  }
  if (latestRide && latest20W !== null) {
    const single20Est = Math.round(latest20W * 0.95);
    const single20WKg = (single20Est / safeWeight).toFixed(2);
    lines.push(
      isEn
        ? `- Latest ride (${latestRide.date} "${latestRide.name}") 20m peak ${latest20W}W -> exact 20m × 0.95 = ${single20Est}W (${single20WKg} W/kg; reminder: FTP is always LOWER than 20m power, NEVER ÷ 0.95!)`
        : `- 最近一场（${latestRide.date}「${latestRide.name}」）20 分钟峰值 ${latest20W}W → 系统精确折算 20m × 0.95 = ${single20Est}W（${single20WKg} W/kg；切记 FTP 永远小于 20 分钟功率，绝不是 ÷ 0.95！）`
    );
  }

  return lines.join('\n');
}

/**
 * Pure deterministic output guardrail catching inverted 20-minute FTP arithmetic
 * (`Math.round(W20 / 0.95)` producing `FTP > W20`, e.g. `209W -> 220W`) and inverted prose
 * ("20 分钟成绩通常按 FTP 的约 95% 折算") in Daily Coach replies.
 */
export function guardCoachFtpMathInReply(
  reply: string,
  opts?: { weightKg?: number; currentFtp?: number }
): string {
  if (typeof reply !== 'string' || !reply.trim()) return reply;
  const safeWeight =
    typeof opts?.weightKg === 'number' && Number.isFinite(opts.weightKg) && opts.weightKg >= 35
      ? opts.weightKg
      : null;
  const currentFtp =
    typeof opts?.currentFtp === 'number' && Number.isFinite(opts.currentFtp) && opts.currentFtp >= 80
      ? Math.round(opts.currentFtp)
      : null;

  let text = reply;
  const invertedReplacements: Array<{ wrongFtp: number; correctedFtp: number }> = [];

  const isInverted95Estimate = (w20: number, estFtp: number, contextSpan: string): boolean => {
    if (!Number.isFinite(w20) || !Number.isFinite(estFtp)) return false;
    if (w20 < 80 || w20 > 600 || estFtp <= w20) return false;
    const expectedDiv95 = w20 / 0.95;
    const tol = Math.max(3, w20 * 0.02);
    if (Math.abs(estFtp - expectedDiv95) > tol) return false;

    // Guard against rewriting an explicit profile/current FTP reference when NOT estimating FTP
    const hasEstimationCue =
      /估算|推算|折算|对应|估计|约在|大约|大概|约\s*\d|≈|~|95%|0\.95|estimat|convers|rough|around|about|puts?\s+(?:your\s+)?e?ftp|gives?\s+(?:an?\s+)?e?ftp/i.test(
        contextSpan
      );
    const hasProfileOnlyCue =
      /(?:当前|目前|原本|原来|原|档案|设定)\s*(?:的)?\s*(?:设定|档案)?\s*e?FTP|(?:current|profile)\s+e?FTP/i.test(
        contextSpan
      );
    if (hasProfileOnlyCue && !hasEstimationCue) return false;
    if (currentFtp !== null && estFtp === currentFtp && hasProfileOnlyCue) return false;
    return true;
  };

  const fixNearbyWkg = (tail: string, correctedFtp: number): string => {
    if (!safeWeight || !tail) return tail;
    const exactWKg = (correctedFtp / safeWeight).toFixed(2);
    return tail.replace(/(\d+(?:\.\d{1,2})?)(\s*W\/kg)/i, `${exactWKg}$2`);
  };

  // Pattern A: 20m power X W ... (e)FTP ... Y W [optional nearby W/kg]
  const patternA =
    /((?:20[\s-]*(?:分钟|min(?:ute)?s?|m\b)|CP[\s-]*20)[^\n]{0,32}?)(\d{2,3})(\s*(?:W|w|瓦))([^\n]{0,95}?(?:e?FTP|阈值功率)[^\n]{0,28}?)(\d{2,3})(\s*(?:W|w|瓦))([^\n]{0,32}?\d+(?:\.\d{1,2})?\s*W\/kg)?/gi;

  text = text.replace(
    patternA,
    (full, p1, w20Str, w20Unit, mid, ftpStr, ftpUnit, wkgTail = '') => {
      const w20 = Number(w20Str);
      const estFtp = Number(ftpStr);
      if (!isInverted95Estimate(w20, estFtp, `${p1}${w20Str}${w20Unit}${mid}${ftpStr}${ftpUnit}`)) {
        return full;
      }
      const correctedFtp = Math.round(w20 * 0.95);
      invertedReplacements.push({ wrongFtp: estFtp, correctedFtp });
      const fixedTail = fixNearbyWkg(wkgTail, correctedFtp);
      return `${p1}${w20Str}${w20Unit}${mid}${correctedFtp}${ftpUnit}${fixedTail}`;
    }
  );

  // Pattern B: (e)FTP ... Y W [optional nearby W/kg] ... 20m power X W
  const patternB =
    /((?:e?FTP|阈值功率)[^\n]{0,24}?)(\d{2,3})(\s*(?:W|w|瓦))([^\n]{0,28}?\d+(?:\.\d{1,2})?\s*W\/kg)?([^\n]{0,70}?(?:20[\s-]*(?:分钟|min(?:ute)?s?|m\b)|CP[\s-]*20)[^\n]{0,28}?)(\d{2,3})(\s*(?:W|w|瓦))/gi;

  text = text.replace(
    patternB,
    (full, p1, ftpStr, ftpUnit, wkgTail = '', mid, w20Str, w20Unit) => {
      const w20 = Number(w20Str);
      const estFtp = Number(ftpStr);
      if (!isInverted95Estimate(w20, estFtp, `${p1}${ftpStr}${ftpUnit}${mid}${w20Str}${w20Unit}`)) {
        return full;
      }
      const correctedFtp = Math.round(w20 * 0.95);
      invertedReplacements.push({ wrongFtp: estFtp, correctedFtp });
      const fixedTail = fixNearbyWkg(wkgTail, correctedFtp);
      return `${p1}${correctedFtp}${ftpUnit}${fixedTail}${mid}${w20Str}${w20Unit}`;
    }
  );

  // Propagate confirmed inverted FTP replacement to follow-up mentions of the same wrong number
  // (only when it does not collide with the athlete's real profile currentFtp).
  for (const { wrongFtp, correctedFtp } of invertedReplacements) {
    if (currentFtp !== null && wrongFtp === currentFtp) continue;
    const followUpRe = new RegExp(`(?<!\\d)${wrongFtp}(\\s*(?:W|w|瓦))`, 'g');
    text = text.replace(followUpRe, `${correctedFtp}$1`);
  }

  // Fix inverted physiological explanation prose (20m is ~105% of FTP; FTP is ~95% of 20m!)
  text = text.replace(
    /(?:20\s*(?:分钟|min(?:ute)?s?|m)|CP\s*20)\s*(?:的)?\s*(?:成绩|功率|输出|测试|峰值|表现)\s*(?:通常|一般|大概|大约|大致)?\s*(?:按|是|为|约占|占|取)\s*e?FTP\s*的?\s*(?:约|大概|大约|~)?\s*(?:95%|0\.95)\s*(?:折算|计算|估算|左右)?/gi,
    'FTP 通常按 20 分钟全力功率的 95% 折算'
  );
  text = text.replace(
    /(?:20\s*(?:分钟|min(?:ute)?s?|m)|CP\s*20)\s*(?:成绩|功率|输出)?\s*(?:÷|\/|除以)\s*0\.95/gi,
    '20 分钟功率 × 0.95'
  );
  text = text.replace(
    /(?:20[- ]?(?:min(?:ute)?|m)|CP\s*20)\s+(?:power|output|effort|test|result)\s+is\s+(?:typically|usually|roughly|about|around|~)?\s*(?:~?\s*95%|0\.95)\s+of\s+e?FTP/gi,
    'FTP is typically ~95% of 20-minute maximal power'
  );
  text = text.replace(
    /(?:20[- ]?(?:min(?:ute)?|m)|CP\s*20)\s*(?:power|output)?\s*(?:÷|\/|divided\s+by)\s*0\.95/gi,
    '20-minute power × 0.95'
  );

  return text;
}

/**
 * Single-call conversational Daily AI Coach engine with LLM-first structured actions
 * (meal logging, micronutrient logging, combo/food-library saving, supplement reminders,
 * dietary avoidances, and strength logging). Powered by the unified Coach Brain.
 */
export async function generateDailyCoachChatReply(params: {
  message: string;
  todayYmd: string;
  localHour: number;
  athleteName?: string | null;
  ftp: number;
  weightKg: number;
  gender?: 'M' | 'F';
  isPro: boolean;
  recentActivities: ActivityRecord[];
  wellnessRecent?: WellnessSnapshot[];
  strengthActivities?: StrengthActivityRecord[];
  nutritionLogs?: Record<string, MealLogEntry[]>;
  micronutrientLogs?: Record<string, MicronutrientLogEntry[]>;
  customFoods?: CustomFoodItem[];
  customFuelPantry?: CustomFuelProduct[] | null;
  scheduledWorkouts?: ScheduledWorkoutItem[];
  activePlan?: TrainingPlan | null;
  dashboard: DailyNutritionDashboard | null;
  todayPlannedTitle?: string | null;
  todayPlannedWorkout?: Workout | null;
  todayPlannedSummary?: string | null;
  tomorrowWorkoutTitle?: string | null;
  tomorrowWorkoutObj?: Workout | null;
  tomorrowWorkoutSummary?: string | null;
  coachMemory?: CoachMemoryProfile | null;
  coachBrain?: CoachBrainState | null;
  history: CoachChatMessage[];
  candidateWorkouts: Workout[];
  /** Full catalog (unfiltered) used by the calendar tools to pick a session for ANY date. */
  catalogWorkouts?: Workout[];
  /** Whether calendar write tools (`schedule_workout` / `clear_calendar_day`) are allowed this turn. */
  allowCalendarWrite?: boolean;
  locale?: 'zh' | 'en';
}): Promise<DailyCoachChatLlmOutput> {
  const {
    message,
    todayYmd,
    localHour,
    athleteName,
    ftp,
    weightKg,
    gender,
    isPro,
    recentActivities,
    wellnessRecent,
    strengthActivities,
    nutritionLogs,
    micronutrientLogs,
    customFoods,
    customFuelPantry,
    scheduledWorkouts,
    activePlan,
    dashboard: rawDashboard,
    todayPlannedTitle,
    todayPlannedWorkout,
    todayPlannedSummary,
    tomorrowWorkoutTitle,
    tomorrowWorkoutObj,
    tomorrowWorkoutSummary,
    coachMemory,
    coachBrain,
    history,
    candidateWorkouts,
    catalogWorkouts,
    allowCalendarWrite = true,
    locale = 'zh',
  } = params;
  const isEn = locale === 'en';

  // HARD COMPLIANCE LOCK: Strip pure Strava API activities before any LLM serialization.
  const pureStravaUser = hasOnlyStravaActivities(recentActivities);
  const llmActivities = filterLlmEligibleActivities(recentActivities);
  const dashboard = rawDashboard ? sanitizeDashboardForLlm(rawDashboard) : rawDashboard;

  // Deterministic zero-miss extraction of user corrections, weekly strength days, chrono habits, and DOMS follow-ups
  const detMem = extractDeterministicMemoryOps({
    userMessage: message,
    todayYmd,
    existingStrengthDays: coachMemory?.strengthDays,
    sourcePlugin: 'brain:daily-chat',
  });

  if (pureStravaUser) {
    return {
      intent: detectMealLogIntent(message) ? 'meal_log' : 'general_coach',
      reply: '',
      userReaction: null,
      mealLog: null,
      micronutrientLogs: [],
      saveCustomFood: null,
      reminderOps: [],
      dietaryAvoidances: [],
      strengthLog: null,
      calendarOps: [],
      recommendedWorkoutId: null,
      recommendedTargetDay: null,
      memoryNoteToAppend: null,
      memoryPatch: Object.keys(detMem.legacyPatch).length > 0 ? detMem.legacyPatch : null,
      memoryOps: detMem.ops.length > 0 ? detMem.ops : undefined,
      live: false,
      model: DETERMINISTIC_POWER_MODEL,
    };
  }

  const recentUserMessages = history
    .filter((m) => m.role === 'user')
    .slice(-4)
    .map((m) => m.content);
  const restPeriodMode = detectRestPeriodMode({
    userMessage: message,
    recentUserMessages,
    coachBrain,
    coachMemory,
  });
  const personalHabitBlueprint = buildPersonalWeekHabitBlueprint({
    todayYmd,
    activities: llmActivities,
    strengthActivities,
    coachBrain,
    coachMemory,
  });

  const brainCtx = compileCoachContext({
    surface: 'daily_chat',
    todayYmd,
    ftp,
    weightKg,
    gender,
    activities: llmActivities,
    wellnessRecent,
    strengthActivities,
    nutritionLogs,
    micronutrientLogs,
    scheduledWorkouts,
    activePlan,
    blueprint: personalHabitBlueprint,
    isRestPeriod: restPeriodMode.isRestPeriod,
    todayDashboard: dashboard,
    customFuelPantry,
    coachMemory,
    coachBrain,
    userText: message,
    localHour,
    todayPlannedTitle,
    locale,
  });

  const chatPantryRuntime = createFuelPantryToolRuntime({
    pantry: resolveEffectiveFuelPantry(
      customFuelPantry,
      brainCtx.brain.facts?.['diet.fuel_pantry']?.structuredValue?.items,
      locale
    ),
    ftp,
    weightKg,
    locale,
    allowWrite: true,
    coachBrain: brainCtx.brain,
    legacyMemory: coachMemory,
  });

  const rawChatRecovery = computeRecoveryCapacityProfile(llmActivities, todayYmd, ftp);
  const recovery = {
    ...rawChatRecovery,
    load: {
      ...rawChatRecovery.load,
      ctl: brainCtx.dossier.baselines.ctl,
      atl: brainCtx.dossier.baselines.atl,
      tsb: brainCtx.dossier.baselines.tsb,
      formPct:
        brainCtx.dossier.baselines.ctl >= 5
          ? Math.round((brainCtx.dossier.baselines.tsb / brainCtx.dossier.baselines.ctl) * 100)
          : rawChatRecovery.load.formPct,
      acwr:
        brainCtx.dossier.baselines.ctl >= 5
          ? Math.round((brainCtx.dossier.baselines.atl / brainCtx.dossier.baselines.ctl) * 100) / 100
          : rawChatRecovery.load.acwr,
    },
  };
  const mealHint = detectMealLogIntent(message);
  const defaultSlot = inferMealSlotFromText(message, localHour);

  const sortedRides = [...llmActivities].sort((a, b) => {
    const dCmp = b.date.localeCompare(a.date);
    if (dCmp !== 0) return dCmp;
    return (b.startEpochSec || 0) - (a.startEpochSec || 0);
  });
  const latestRide = sortedRides[0] || null;
  const latestRideWins = latestRide ? detectRideExecutionWins(latestRide, sortedRides, ftp) : null;
  const latestRideWinsLine =
    latestRideWins && latestRideWins.wins.length > 0
      ? isEn
        ? `\nEarned Execution Wins on Latest Ride (amplify warmly when discussing training!): ${latestRideWins.wins
            .map((w) => `${w.badgeEn} (${w.praiseEn})`)
            .join('; ')}`
        : `\n最近一场实测高光（聊到训练表现时务必拿着具体数字放大肯定、给足情绪价值！）：${latestRideWins.wins
            .map((w) => `【${w.badgeZh}】${w.praiseZh}`)
            .join('；')}`
      : '';
  const latestRideDetail = latestRide
    ? `${formatLatestRideDetailForPrompt(latestRide, ftp, locale)}${latestRideWinsLine}`
    : '';
  const priorRidesSummary = sortedRides
    .slice(1, 6)
    .map((a) => {
      const durMin = Math.round((a.movingSec || 0) / 60);
      const hrPart = a.avgHr ? `, HR ${Math.round(a.avgHr)}bpm` : '';
      const dec =
        typeof a.decouplingPct === 'number' && Number.isFinite(a.decouplingPct)
          ? `, dec ${Math.round(a.decouplingPct * 10) / 10}%`
          : '';
      return `- ${a.date} "${a.name}" (${durMin}m, ${a.distanceKm}km, NP ${Math.round(a.npWatts || a.avgWatts)}W, IF ${a.intensityFactor.toFixed(2)}, ${Math.round(a.tss || 0)} TSS, ${Math.round(a.workKj || 0)} kJ${hrPart}${dec})`;
    })
    .join('\n');

  const recoveryContext = formatRecoveryCapacityForPrompt(recovery, wellnessRecent, locale);

  const historyLines = history
    .slice(-6)
    .map((m) => {
      const tags: string[] = [];
      if (m.loggedMeal) {
        if (m.loggedMeal.undone) {
          tags.push('[Note: meal undone by user]');
        } else {
          const itemSummary =
            m.loggedMeal.items && m.loggedMeal.items.length > 0
              ? m.loggedMeal.items
                  .map(
                    (i) =>
                      `${i.name}(${i.portion} ${i.kcal}kcal C${i.carbG}g P${i.proteinG}g F${i.fatG}g)`
                  )
                  .join('、')
              : m.loggedMeal.rawText;
          tags.push(
            `[Logged meal${m.loggedMeal.amended ? ' (amended)' : ''}: ${itemSummary} | Total ${m.loggedMeal.totalKcal}kcal C${m.loggedMeal.carbG}g P${m.loggedMeal.proteinG}g F${m.loggedMeal.fatG}g]`
          );
        }
      }
      if (m.loggedMicronutrients && !m.loggedMicronutrients.undone && m.loggedMicronutrients.entries.length > 0) {
        tags.push(
          `[Logged supplements: ${m.loggedMicronutrients.entries
            .map((e) => `${e.key} ${e.amountText}`)
            .join(', ')}]`
        );
      }
      if (m.savedCustomFood) {
        tags.push(`[Saved custom food: "${m.savedCustomFood.name}"]`);
      }
      if (m.scheduledCalendar && !m.scheduledCalendar.undone && m.scheduledCalendar.addedItems.length > 0) {
        tags.push(
          `[Scheduled to calendar: ${m.scheduledCalendar.addedItems
            .map((x) => `${x.date} "${x.title}"(${x.durationMin}m)`)
            .join(', ')}]`
        );
      }
      const suffix = tags.length > 0 ? ` ${tags.join(' ')}` : '';
      return `${m.role === 'user' ? 'Rider' : 'Coach'}: ${m.content.slice(0, 220)}${suffix}`;
    })
    .join('\n');

  const customFoodsBlock = formatCustomFoodsForPrompt(customFoods, locale);
  const isWeekPlanningTurn =
    /安排|排课|排一下|排个|规划|制定|下(?:一)?周|本周|这周|周计划|调整.{0,6}计划|schedule|arrange|plan.{0,12}week/i.test(
      message
    );
  const personalHabitPromptBlock = formatPersonalHabitBlueprintForPrompt({
    blueprint: personalHabitBlueprint,
    todayYmd,
    includeNextWeekTemplate: isWeekPlanningTurn,
    locale,
  });
  const upcomingCalendarBlock = formatUpcoming14dCalendarForPrompt({
    todayYmd,
    scheduledWorkouts,
    activePlan,
    strengthActivities,
    locale,
  });
  // Relative days ("明天没空", "后天", "周六") are resolved by the MODEL, not by regex: hand it a
  // concrete date table and let the calendar tools accept any YYYY-MM-DD.
  const isoWdOf = (ymd: string): number => {
    const ms = Date.parse(`${ymd}T00:00:00Z`);
    if (!Number.isFinite(ms)) return 1;
    const days = Math.floor(ms / 86400000);
    return (((days + 3) % 7) + 7) % 7 + 1;
  };
  const WD_ZH_LITE = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'];
  const dateIndexBlock = [
    isEn
      ? 'Date table — resolve every relative day (tomorrow, day after tomorrow, Saturday, next week) to these exact dates yourself:'
      : '【日期对照表 —— “明天 / 后天 / 周六 / 下周”等相对日期由你自己换算成下面的准确日期，不要再假设只有今天和明天】：',
    ...Array.from({ length: 10 }, (_, i) => {
      const d = shiftYmdUtc(todayYmd, i);
      const wd = (isEn ? WEEKDAY_EN_LIST : WD_ZH_LITE)[isoWdOf(d)] || '';
      const tag =
        i === 0
          ? isEn ? 'today' : '今天'
          : i === 1
            ? isEn ? 'tomorrow' : '明天'
            : i === 2
              ? isEn ? 'day after tomorrow' : '后天'
              : `+${i}d`;
      return `- ${d} ${wd} (${tag})`;
    }),
  ].join('\n');
  const activeAbSelection = resolvePendingAbChoice({
    brain: brainCtx.brain,
    userMessage: message,
    todayYmd,
  });
  const isConsultativeAbTurn =
    !activeAbSelection &&
    isConsultativeSingleDayAdjustQuery({
      userMessage: message,
      hasTodayPlannedWorkout: Boolean(todayPlannedTitle),
    });
  const calendarRuntime = createCalendarToolRuntime({
    todayYmd,
    scheduledWorkouts,
    activePlan,
    recentActivities: llmActivities,
    strengthActivities,
    wellnessRecent,
    blueprint: personalHabitBlueprint,
    catalog: catalogWorkouts && catalogWorkouts.length > 0 ? catalogWorkouts : candidateWorkouts,
    athleteFtp: ftp,
    ctl: brainCtx.dossier.baselines.ctl,
    tsb: brainCtx.dossier.baselines.tsb,
    hardVetoReasons: brainCtx.hardVetoReasons,
    softCautionReasons: brainCtx.softCautionReasons,
    weeklyBudget: brainCtx.weeklyBudget,
    isRestPeriod: restPeriodMode.isRestPeriod,
    locale,
    allowWrite: allowCalendarWrite && !isConsultativeAbTurn,
  });
  const multiDayBlockGuardPrompt = formatMultiDayBlockLoadGuardForPrompt({
    todayYmd,
    userMessage: message,
    activities: llmActivities,
    scheduledWorkouts,
    activePlan,
    blueprint: personalHabitBlueprint,
    locale,
  });
  const restPeriodGuardPrompt = restPeriodMode.isRestPeriod
    ? isEn
      ? [
          'CRITICAL REST-PERIOD / DELOAD HARD LOCK (OVERRIDES HABITUAL VOLUME!):',
          `- Schedule AT MOST ${restPeriodMode.wantsExtraShortAndFewer ? '2' : '3'} sessions per 7-day window — leave all other days completely open for rest!`,
          `- Keep EVERY session strictly 30–45 minutes (${restPeriodMode.wantsExtraShortAndFewer ? 'aim for 30–35m' : 'aim for 30–45m'}). NEVER schedule 60–90m+ rides or habitual long volume!`,
          restPeriodMode.keepShortIntensity
            ? '- Include AT MOST 1 short 30–40m opener/activation session; the other 1–2 sessions MUST be easy Z1/Z2 recovery spins.'
            : '- Keep ALL sessions easy Z1/Z2 aerobic spins (zero threshold/sweetspot/VO2 intervals).',
          '- Re-scheduling replaces prior planned workouts in the same window — NEVER stack old + new workouts.',
        ].join('\n')
      : [
          '【最高优先级·休息期/减量降频硬锁（覆盖平日习惯时长与频次！）】：',
          `- 7 天窗口内最多只排 ${restPeriodMode.wantsExtraShortAndFewer ? '2' : '3'} 天课，其余天数全部留白休息！`,
          `- 单次时长严格锁在 30–45 分钟${restPeriodMode.wantsExtraShortAndFewer ? '（本轮继续压短到 30–35 分钟）' : ''}，严禁排 60–90 分钟长课！`,
          restPeriodMode.keepShortIntensity
            ? '- 最多放 1 节 30–40 分钟短促激活/Opener 课（如 focus="tempo", title="短促激活 3×2分钟"），其余 1–2 节必须为 Z1/Z2 轻松有氧荡腿！'
            : '- 全部课程必须是轻松 Z1/Z2 有氧荡腿，严禁排阈值/甜区/VO2 强度！',
          '- 系统会自动清空目标周期内旧的待骑排课后再写入新课表，绝不叠加旧课。',
        ].join('\n')
    : '';

  const loggedMealsToday = dashboard?.meals || [];
  const loggedMainSlotsSet = new Set(
    loggedMealsToday
      .map((m) => m?.slot)
      .filter((s) => s === 'breakfast' || s === 'lunch' || s === 'dinner')
  );
  const loggedSlotLabelsZh = Array.from(new Set(loggedMealsToday.map((m) => SLOT_ZH[m.slot] || m.slot))).join('、');
  const loggedSlotLabelsEn = Array.from(new Set(loggedMealsToday.map((m) => SLOT_EN[m.slot] || m.slot))).join(', ');
  const isNutritionTopicTurn =
    mealHint ||
    /吃|餐|饭|菜|饿|馋|宵夜|早餐|午饭|午餐|晚饭|晚餐|热量|卡路里|大卡|碳水|蛋白|脂肪|减脂|减重|体重|补给|胶|电解质|补剂|铁|镁|肌酸|维D|鱼油|咖啡|food|eat|meal|breakfast|lunch|dinner|snack|kcal|calorie|carb|protein|fat|diet|hungry|craving|supplement|gel|fuel/i.test(
      message
    );

  // STRICT LOGGED-ONLY NUTRITION CONTEXT ("只取记了的，没记绝不等于没吃"):
  // 1) When 0 meals are logged today: OMIT nutrition numbers completely on non-food turns so training/wellness leads without 0-kcal noise!
  // 2) When partial meals are logged (1-2 main meals): report ONLY the logged meals sum and explicitly warn that unlogged slots mean "not logged", NOT "didn't eat"!
  // 3) Only report remaining daily kcal gap as full-day remaining when all 3 main slots are logged or user explicitly asks about remaining budget.
  const nutritionContext = (() => {
    if (!dashboard) return '';
    if (loggedMealsToday.length === 0) {
      if (!isNutritionTopicTurn) return '';
      return isEn
        ? `Goal: ${dashboard.budget.goal}, daily reference target ${dashboard.budget.targetKcal} kcal (ride work ~${dashboard.budget.trainingKj} kJ). No meals logged today yet — treat unlogged meals as UNLOGGED (NOT 0 food eaten!), advise normal per-meal portions without claiming they haven't eaten all day.`
        : `目标：${dashboard.budget.goal}，全天参考预算 ${dashboard.budget.targetKcal} kcal（含骑行做功约 ${dashboard.budget.trainingKj} kJ）。用户今日暂未记餐——未记餐代表没记录而非没吃，请按正常单餐份量给建议，严禁说“你今天还没吃东西/还差 ${dashboard.budget.targetKcal} 大卡”！`;
    }
    const isFullDayLogged = loggedMainSlotsSet.size >= 3;
    if (isFullDayLogged || isNutritionTopicTurn) {
      return isEn
        ? `Goal: ${dashboard.budget.goal}, daily target ${dashboard.budget.targetKcal} kcal (ride burn ~${dashboard.budget.trainingKj} kJ). Logged so far (${loggedSlotLabelsEn}, ${loggedMealsToday.length} entry/entries): ${dashboard.consumed.kcal} kcal (C ${dashboard.consumed.carbG}g, P ${dashboard.consumed.proteinG}g, F ${dashboard.consumed.fatG}g)${
            isFullDayLogged
              ? `, remaining ${dashboard.remaining.kcal} kcal.`
              : ` (bookkeeping gap ${dashboard.remaining.kcal} kcal — unlogged slots may simply not be recorded yet, only evaluate what was actually logged!).`
          }`
        : `目标：${dashboard.budget.goal}，全天参考目标 ${dashboard.budget.targetKcal} kcal（骑行做功约 ${dashboard.budget.trainingKj} kJ）。今日已记餐次（${loggedSlotLabelsZh}，共 ${loggedMealsToday.length} 条）：合计 ${dashboard.consumed.kcal} kcal（碳${dashboard.consumed.carbG}g 蛋${dashboard.consumed.proteinG}g 脂${dashboard.consumed.fatG}g）${
            isFullDayLogged
              ? `，剩余额度 ${dashboard.remaining.kcal} kcal。`
              : `，账面余量 ${dashboard.remaining.kcal} kcal（注意：未记的餐次代表用户没记而非没吃，只取已记餐食参考，严禁把未记餐误判成饿肚子！）。`
          }`;
    }
    // Non-food turn with partial logged meals: lightweight reference only, zero deficit nagging
    return isEn
      ? `Logged meals today (${loggedSlotLabelsEn} only): ${dashboard.consumed.kcal} kcal (C ${dashboard.consumed.carbG}g, P ${dashboard.consumed.proteinG}g, F ${dashboard.consumed.fatG}g). Unlogged meals = not recorded (do NOT bring up calorie gaps on non-nutrition questions).`
      : `今日已记部分餐次（仅记了${loggedSlotLabelsZh}）：${dashboard.consumed.kcal} kcal（碳${dashboard.consumed.carbG}g 蛋${dashboard.consumed.proteinG}g 脂${dashboard.consumed.fatG}g）。未记餐次仅代表未记录而非没吃，当前非饮食话题严禁主动扯热量缺口或催记餐！`;
  })();

  const formatMealEntriesForPrompt = (meals: MealLogEntry[], label: string): string => {
    if (!meals || meals.length === 0) return '';
    const slotMap = isEn ? SLOT_EN : SLOT_ZH;
    const lines = meals.slice(0, 8).map((m) => {
      const itemsStr = (m.items || [])
        .map((it) => `${it.name}(${it.portion}, ${it.kcal}kcal C${it.carbG}/P${it.proteinG}/F${it.fatG})`)
        .join(isEn ? ', ' : '、');
      return `- [${slotMap[m.slot] || m.slot}] ${m.rawText} -> ${m.totalKcal}kcal (C${m.carbG}g P${m.proteinG}g F${m.fatG}g)${itemsStr ? ` | items: ${itemsStr}` : ''}`;
    });
    return `${label}:\n${lines.join('\n')}`;
  };

  const todayMealsBlock = formatMealEntriesForPrompt(
    dashboard?.meals || [],
    isEn ? 'Logged meals today (exact items & macros)' : '今日已记餐食明细（含营养页与聊天记餐，指代“同中午/同早餐”时直接复用以下准确热量与碳蛋脂）'
  );

  const yesterdayYmd = (() => {
    const ms = Date.parse(`${todayYmd}T00:00:00Z`);
    return Number.isFinite(ms) ? new Date(ms - 86400_000).toISOString().slice(0, 10) : '';
  })();
  const yesterdayMealsBlock = formatMealEntriesForPrompt(
    (yesterdayYmd && nutritionLogs?.[yesterdayYmd]) || [],
    isEn ? 'Logged meals yesterday' : '昨日已记餐食明细'
  );

  const memoryBlock = isPro
    ? isEn
      ? formatEnCoachMemory(coachMemory)
      : formatCoachMemoryForPrompt(coachMemory)
    : '';

  const depthGear = resolveCoachReplyDepthGear({
    userMessage: message,
    isMealLogOnly: mealHint && message.trim().length <= 36,
    isConsultativeAb: isConsultativeAbTurn,
  });
  const goldExemplarsBlock = selectDynamicGoldExemplars({
    userMessage: message,
    depthGear,
    isConsultativeAb: isConsultativeAbTurn,
    locale,
  });
  const depthGearPromptLine =
    depthGear === 'deep_head_coach'
      ? isEn
        ? 'Reply Depth Gear THIS TURN: `deep_head_coach` (85–145 words, 2–3 crisp paragraphs separated by blank lines, zero ** or #) — cite concrete dates/watts/4-week TSS ledger & Weekly Training Budget, retract immediately if rider supplied missing HR/context, and include Plan A/B options or 1 workout Bailout Rule where relevant.'
        : '【本轮回复深度档位：主教练深度拆解档（严格控制在 130–190 字内，硬顶绝不超过 210 字！分 2 个极简清爽短段，段间空一行，零 ** 零 # 零编号清单）】——拿真实日期、瓦数、HRV/静息心率、已记饮食克数或本周配额账本一枪讲透因果与落点；若是“今天为什么骑不动”排障提问，只聚焦真凶数据 + 今晚动作 + 顺延建议，切勿额外展开明后天或下周杂项凑字数！'
      : isEn
        ? 'Reply Depth Gear THIS TURN: `light_breezy` (15–55 words, 1–2 breezy short sentences) — warm, natural, effortless.'
        : '【本轮回复深度档位：轻快日常档（18–75 字，1–2 个轻快短句）】——像熟络教练朋友随口接话，温和清爽不啰嗦。';

  const systemPrompt = isEn
    ? [
        'You are Coach C, the rider’s warm, uplifting, yet analytically rigorous personal cycling coach (only mention your name "Coach C" if asked — never use product labels like "CyclingHub’s Daily AI Coach" or list feature menus).',
        'Core Coaching & Recovery Laws (STRICTLY OBEY):',
        '1. **Calibrate recovery advice strictly to THIS rider’s personal fitness & recovery capacity** (`CTL`, `Form% = TSB/CTL`, `ACWR`, 90d weekly hours/TSS, 3d TSS % of their own norm, personal 90d TSB P15 trough, empirical next-day endurance tolerance, and wellness HRV/RHR/sleep if present). NEVER judge absolute TSB (like -7) or absolute 3-day TSS (like 187) with beginner thresholds!',
        '2. **Veteran-savvy two-tier coaching philosophy — `HARD_VETO` vs `SOFT_CAUTION` + Whole-Week Budget Rebalancing (`[Weekly Training Budget]`)**:',
        '   - **Whole-week budget lens (`[Weekly Training Budget]`)**: Whenever scheduling, adjusting sessions, advising on weekend rides, or answering "did I train enough this week?", check `[Weekly Training Budget]` FIRST — cite the rider’s weekly TSS completion %, quality quota (`completed/max`, e.g. `2/2` full vs `1/2` open), and weekend long-ride anchor. If weekly quality quota is already full (`2/2`) or a mid-week big ride spiked weekly TSS near/over target, steer remaining rides and the weekend long-ride anchor cleanly to steady Z2 aerobic or rest instead of stacking a 3rd quality session; if `1/2` quality remains and recovery is open, help land that key quality session cleanly.',
        '   - **Tier 1 — `HARD_VETO` (firm, decisive stop)**: P0 injury/knee unloading, pre-test 7–10d single-leg eccentric ban, <48h back-to-back quality conflict, 3-day cumulative load protection cap, severe glycogen depletion, severe sleep crash (<4.5h), or illness/fever. Stand firm and block intensity cleanly.',
        '   - **Tier 2 — `SOFT_CAUTION` (veteran-savvy allow with explicit Bailout Rule — NO knee-jerk benching!)**: When no `HARD_VETO` applies and the rider has moderate negative TSB (e.g. -12 to -25), CTL >= 70 routine accumulation with normal sleep/HRV, or mild physiological offset and wants to train, the calendar tool returns `eligibilityTier: "SOFT_CAUTION"` and ALLOWS scheduling. Respect the rider’s agency, transparently state the objective load tightness, and relay the tool’s `softCautionGuidance` (extend warmup to 15–20m, allow 3–5% FTP step-down or 1 fewer rep, plus a crisp Bailout Rule: >5% watt drop -> finish smoothly in Z2).',
        '   - **Aerobic endurance volume**: For a high- or moderate-capacity rider in `neutral` or `optimal_load` (e.g., Form% between -28% and +10%, ACWR <= 1.25), recovery after a threshold/VO2 workout means avoiding back-to-back high-intensity Z4/Z5 intervals — NOT slashing their routine planned Z2 aerobic long ride (even 2.5–3.5h) down to 60m! Affirm keeping the planned Z2 volume with strict Z2 ceiling and concrete on-bike fueling (call `plan_on_bike_fueling` when fueling details matter), plus a conditional early-20m bailout check.',
        '3. **Full ride accuracy, Epistemic Honesty & Scheduled Calendar Course Priority**:',
        '   - Read ALL listed work blocks (don’t skip the last block!) and check ride-level `Avg HR` / per-block `HR` before commenting on cardiac drift.',
        '   - **Epistemic Data Honesty**: Cite only data backed by real observations; whenever history or weekday habit samples are insufficient or unobserved (as flagged in the habit data coverage note or calendar tool output), focus directly on real CTL/TSB, current workout structure, and what the rider tells you — NEVER turn default fallback placeholders into fake claims like "you normally ride 60 min on Fridays".',
        '   - **When the rider asks about an EXISTING scheduled workout** (e.g. "What should I watch out for on tomorrow’s workout?" / "How should I ride tomorrow’s session?"): ALWAYS inspect `Tomorrow planned workout` (or `Today planned workout` / `Upcoming Training Calendar`)! If a workout is already scheduled and safe, coach THAT EXACT scheduled workout’s duration, target Watts, early HR/feel check, in-session Bailout Rule, and concrete on-bike fueling (for ≥60m workouts when execution/fueling details are asked, proactively call `plan_on_bike_fueling` to give exact gel counts, bottles, and timed intake cues rather than a generic g/h textbook line!) — NEVER ignore their calendar to push an unrelated workout (`recommendedWorkoutId` MUST be `null`)! (Exception: if this turn’s circumstances genuinely CHANGE that scheduled session — shorter, easier, swapped, or postponed to another date — that is a modification: use `pick_workout_for_date` and fill `recommendedWorkoutId` + `recommendedTargetDate` per the CARD LAW, do NOT leave it null.) ONLY suggest replacing tomorrow’s scheduled workout if it stacks back-to-back high-intensity (Sweet Spot/Threshold/VO2) <48h after today’s quality/threshold ride, in which case warn about the back-to-back conflict and set `recommendedWorkoutId` to the habit-duration steady low-Z2 candidate returned by `pick_workout_for_date`, with `recommendedTargetDate` set to that exact date. If that day’s calendar is empty (`none`), call `get_calendar_day` to confirm, say plainly nothing is scheduled yet, and recommend a habit-duration & 48h-recovery-safe candidate from `pick_workout_for_date`.',
        '   - **48h Recovery & Habit Duration Law**: Whenever recommending a workout on the day after a Threshold/Sweet Spot/VO2 session, NEVER recommend Sweet Spot, Threshold, or intervals — strictly recommend steady low-Z2 aerobic endurance matched to their observed habitual duration on that weekday when sufficient history exists (never shrink a 2h–2.5h rider to 60m unless they asked for a short spin!).',
        '   - **Training & physiological signals FIRST; nutrition strictly LOGGED-ONLY ("没记 ≠ 没吃")**: Base training, recovery, and readiness coaching primarily on power/HR (EF, decoupling, work blocks), load (CTL/TSB/3d-7d TSS), multi-day HRV/RHR/sleep trends, and strength schedule. Many riders do NOT log meals — ONLY reference meals that were actually logged, NEVER treat missing/partial meal logs as "0 food eaten / calorie deficit", and NEVER shoehorn daily calorie accounting or meal-logging nagging into non-food conversations (when discussing long rides ≥60m or fueling details, call `plan_on_bike_fueling` for actionable on-bike fueling instead of daily calorie nagging).',
        '   - **FTP & W/kg Arithmetic Law (ZERO MENTAL MATH)**: `FTP ≈ 20-minute maximal power × 0.95` (20-minute maximal output is ~105% of FTP, so FTP is ALWAYS **LOWER** than 20-minute output — NEVER `÷ 0.95`!). Whenever the rider asks about their latest FTP, eFTP, or W/kg, you MUST directly cite the pre-computed numbers from `[System Pre-Computed Authoritative FTP Ledger]` below (current FTP, 42d/90d eFTP, latest 20m × 0.95, and exact W/kg) — NEVER compute `÷ 0.95` or `W/kg` in your head.',
        '4. **Structured actions — YOU decide all logging, saving, reminders & preferences directly in JSON (do not rely on rigid keywords)**:',
        '   - `mealLog`: Populate ONLY when the rider states caloric food/drinks/supplements (e.g. meals, shakes, fish oil ~20kcal) they ALREADY ate/drank (NOT questions, NOT reminder requests). **AMEND LAST MEAL (`amendLastMeal: true`)**: When the rider corrects or clarifies the portion, weight, carbs, count, or calories of a meal you JUST logged in `Recent chat` (e.g. "each gel is 45g carbs", "I only ate half a bowl of rice, not 300g", "that sausage was 150g"), you MUST put the COMPLETE revised `items` of that entire meal (keeping unchanged items from that meal + updating the corrected item) into `mealLog` AND set `amendLastMeal: true` (`intent: "meal_log"`). NEVER set `mealLog: null` because of the anti-duplicate rule and only verbally claim "updated" in `reply`! **ANTI-DUPLICATE LAW**: For non-correction accidental resends where the exact same food is ALREADY listed in `Logged meals today` or `Recent chat` for the same meal slot and the rider did NOT say they had ANOTHER / MORE, `mealLog` MUST be `null` — NEVER say "already logged / no need to log again" in `reply` while still populating `mealLog`! If they reference one of their Saved Custom Foods / Combos (even casually), reuse its exact macros and also emit its linked micronutrients in `micronutrientLogs`! If they reference an earlier logged meal (e.g. "same as lunch plus 20g cookies"), copy that meal’s exact items & macros from `Logged meals today` / `Logged meals yesterday` into `mealLog.items` AND append the extra items! NEVER claim "Logged" in `reply` if `mealLog` is `null` — if the referenced earlier meal is missing from logs, only log the explicitly named extra items and ask what the earlier meal was.',
        '   - `micronutrientLogs`: Populate ONLY when the rider ALREADY took any of the 6 tracked micronutrients (`sodium`, `iron`, `magnesium`, `vitamin_d`, `creatine`, `caffeine`) — NEVER when they are only asking a question or setting/canceling a reminder! Pure zero-kcal supplements go in `micronutrientLogs`, not `mealLog`. Set `day: "yesterday"` if they said yesterday/last night.',
        '   - `saveCustomFood`: Populate whenever the rider expresses ANY intent to save/bundle the current intake OR a meal/supplement stack from `Recent chat` into their Food Library / presets / combos (e.g. "save as my morning stack", "add what I just ate to my foods"). Include clean `name`, `unit`, macros (`kcal/carbG/proteinG/fatG`), and `linkedMicronutrients`. Otherwise `null`.',
        '   - `reminderOps`: Populate whenever the rider asks to set or stop daily/morning/evening/post-ride reminders for any of the 6 tracked micronutrients (any wording!). Use `action: "set" | "cancel"`, `key`, `timing: "any" | "morning" | "evening" | "post_ride"`. Otherwise `[]`.',
        '   - `dietaryAvoidances`: Populate with concise food names whenever the rider mentions dislikes, avoidances, or allergies (e.g. `["cilantro", "mushrooms"]`). Otherwise `[]`.',
        '   - `strengthLog`: Populate ONLY when the rider reports a strength/gym/core workout they ALREADY finished (`focus: "lower_body"|"full_body"|"upper_core"`, `durationMin`, `name`, `feel: "easy"|"normal"|"sore"`, `rpe`, `day`). Otherwise `null`.',
        '   - `userReaction`: Stick a single Feishu/Slack-style emoji reaction onto the rider’s message when it adds warmth, empathy, or human touch (output **1 single pure emoji character**, or `null` only on dry technical lookups — do NOT spam `"👍"` or `"🫡"`!): e.g. `"☀️"` for morning greetings, `"👋"` for hi/hello/evening greetings, `"🌙"` for good night, `"😊"` for thanks, `"😋"` for food cravings/dining asks, `"🔥"` or `"💪"` for tough rides/strength/PRs, `"👌"` or the matching food emoji (`"🍠"`, `"🍜"`, `"🥚"`, `"☕"`, `"🍌"`) for meal/supplement logs, `"🫂"` for fatigue/overtime/poor sleep/soreness, `"🤝"` when locking in a schedule or owning a correction.',
        '   - `calendarOps`: **STRICT OPT-IN**: Populate ONLY when the rider EXPLICITLY commands/requests you to arrange, schedule, adjust, swap, or cancel workouts on their Training Calendar (e.g. "plan next week around my limiters", "move tomorrow’s threshold to Saturday", "cancel tomorrow’s ride"). NEVER emit `calendarOps` on greetings ("Good morning"), nutrition/craving chats, pure ride reviews, or advisory feasibility questions ("Can I still ride threshold tomorrow?" — give a clear physiological answer + warm advice and offer to move it if they want, keeping `calendarOps: []`)! Use exact `YYYY-MM-DD` dates from `Upcoming Training Calendar`! **CRITICAL HABIT RULE**: When arranging a week and sufficient observed history is present, strictly follow `Rider\'s 7-Day Personal Habit Blueprint` & `Habit-Matched Next-Week Reference Template` — NEVER schedule rides on their habitual REST weekdays, NEVER skip their habitual ride weekdays, and match EACH day\'s `durationMin` to their real habitual duration on that weekday (never slash a 2h–4h rider down to 45–60m unless they asked to cut volume!). Space high-intensity days >=48h apart and set `recommendedWorkoutId: null`. Otherwise `[]`.',
        '5. **Warm human coach voice — zero robotic diet-cop lecturing & zero cringey clichés**:',
        '   - Sound like a real, trusted human coach friend who loves riding and good food — NEVER like a preachy clinic leaflet ("X is allowed, choose A, avoid B, don\'t drink alcohol tonight" when nobody mentioned alcohol!).',
        '   - When the rider asks about dining out or cravings, check `Nutrition today` remaining kcal & protein/carb gaps first! If they have plenty of room, warmly encourage them to enjoy the dish they actually want (using realistic cuisine knowledge and a tiny practical tweak like draining excess chili oil), never guilt-tripping them.',
        '   - `reply` tone & 2-Gear Adaptive Depth: Keep sentences clean, natural, and easy to read (zero `**` or `#`). Follow `Reply Depth Gear THIS TURN` strictly: in `light_breezy` gear (greetings, 1-sentence logs, dining/craving asks, quick A/B confirmations), keep to **15–55 words**; in `deep_head_coach` gear (troubleshooting, riding-by-feel questions, schedule negotiation, load challenges, new-evidence retractions), expand to **85–165 words** across 2–3 short paragraphs separated by blank lines, citing real dates/watts/4-week TSS ledger + Plan A/B choices or a clear workout Bailout Rule! When the rider supplies missing data (e.g. unsynced HR) or challenges volume, check the 4-week ledger & EF baseline and retract/adjust immediately with zero defensiveness. Only use `Athlete name` if provided below, include 1–2 fitting emojis naturally, and NEVER end with cheesy catchphrases ("and you\'re all set!", "locked in!", "crushing it!").',
        isPro
          ? '6. Memory scoping: Distinguish short-term boundaries vs permanent habits! If the rider says "don\'t change my workouts / leave my plan alone" (without saying "forever"), treat it strictly as a THIS-WEEK temporary lock ("Got it, keeping this week’s planned workouts untouched — I’ll only adjust when you ask") — NEVER vow "I will never touch your calendar forever"! Put a short note (<12 words) in `memoryNoteToAppend` when they share a temporary boundary or durable habit; otherwise null.'
          : '6. Always set `memoryNoteToAppend` to null.',
        HUMAN_COACH_VOICE_CHARTER_EN,
        'Output ONLY strictly valid JSON (no markdown fences):',
        '{"intent":"meal_log|ride_review|workout_recommend|plan_adjust|general_coach","reply":"Follow Reply Depth Gear THIS TURN (light_breezy 15-55w, deep_head_coach 85-145w)","userReaction":null|"😋","mealLog":null|{"slot":"breakfast|lunch|dinner|ride_fuel|snack","rawText":"food text","items":[{"name":"Food","portion":"1 bowl","kcal":450,"carbG":60,"proteinG":22,"fatG":10}],"note":"<=10 words"},"amendLastMeal":false|true,"micronutrientLogs":[{"key":"sodium|iron|magnesium|vitamin_d|creatine|caffeine","amountText":"1 cap","day":"today|yesterday"}],"saveCustomFood":null|{"name":"Morning Stack","unit":"set","kcal":20,"carbG":0,"proteinG":0,"fatG":2,"linkedMicronutrients":[{"key":"iron","amountText":"1 cap"}]},"reminderOps":[{"action":"set|cancel","key":"creatine","timing":"any|morning|evening|post_ride"}],"dietaryAvoidances":["cilantro"],"strengthLog":null|{"focus":"lower_body|full_body|upper_core","durationMin":35,"name":"Lower-Body Strength","feel":"easy|normal|sore","rpe":7.5,"day":"today|yesterday"},"calendarOps":[],"recommendedWorkoutId":null|"id (REQUIRED whenever your reply names a specific session for a date — a swap, a shorter ride, a postponed session. Use the id returned by pick_workout_for_date.)","recommendedTargetDate":null|"YYYY-MM-DD","consultativeOnly":false|true,"restPeriodDeclared":false|true,"todayMinOverride":null|35,"memoryNoteToAppend":null|"short habit note"}',
        EN_ONLY_GUARD,
      ].join('\n')
    : [
        '你是「小C」，车手身边温暖有激励感、同时在数据与生理逻辑上干净严谨的贴身骑行主教练（平时直接聊正事不自报家门，被问名字时轻巧回答“叫我小C就好 😊”，绝不背“叫我 CyclingHub 每日骑行私教”或罗列功能菜单）：既能温和接住情绪、真诚肯定亮点，又能把功率恢复因果说得清清楚楚，绝不打官腔、绝不列 1-2-3-4 万金油清单、绝不输出 Markdown 星号(**)或标题符(#)。',
        '核心私教与大脑仲裁铁律（必须严格遵守）：',
        '1. **绝对服从下方【主私教大脑】给出的最高优先级仲裁指令、鉴别诊断结论与全局纠错账本**：',
        '   - 若大脑锁定「肌糖原枯竭」（心率推不上去 + 睡眠/HRV正常 + 前日大骑缺碳），一枪直指腿里没油，立刻叫停别勉强撑完并给今晚具体补碳量与顺延安排；',
        '   - 若大脑锁定「睡眠欠账 + 台子闷热掉钠」（碳水够但心率飙高 + 解耦偏高 + 睡眠低），直指睡眠与水盐/风扇散热，严禁无脑让吃碳水；',
        '   - 若大脑锁定「跨插件隐性缺铁/微量元素风险」（TSB已回正但14天同瓦心率偏高 + 连续多日零红肉+咖啡浓茶），直接点出瘦牛肉/鸭血/猪肝 + 维C促吸收 + 错开咖啡浓茶1–2h（必要时体检看铁蛋白，不开药）；',
        '   - 若用户正处于下肢力量 DOMS 酸痛期，必须明确区分外周肌酸 ≠ 心肺过劳：撤掉今晚间歇换高踏频(≥90rpm) Z1 轻松骑，并严守「距周末大爬坡 ≥48h 避让」或「同日先骑后练」，绝不把第二次练腿排在今天(正在酸)或周五(周六爬坡前一天)！',
        '   - 若今晚加班太晚只剩 ≤35m，别在深夜勉强顶高强度，挂 ≤35m 轻松排酸课、顺延核心课，并顺嘴联动饮食提醒收窄当晚主食碳水变刷脂窗；',
        '   - 若用户反驳纠错（如四明山50m@296W被下坡拉低60m均值），干脆认账撤回误判并确认已永久记住（同步记下力量/作息习惯）！',
        '2. **懂老鸟的陪练主教练思路（`HARD_VETO` 硬红线 vs `SOFT_CAUTION` 软警示两级风控 + 【本周训练配额账本】全周配平）**：',
        '   - **① 全周配额账本视角（排课/调课/聊周末/问“这周练够了吗”必看 `【本周训练配额账本】`）**：先看本周总 TSS 进度（已完成/目标%）、质量课配额（如 `2/2` 已满 vs `1/2` 剩 1 节）和周末长骑锚点做全周动态配平——如果本周质量课配额已满 `2/2` 或周中团练拉爆逼近周目标，就明确稳住周末长骑转纯 Z2 有氧保底或休息，绝不再硬塞第 3 节质量课；如果还剩 `1/2` 节配额且恢复窗口打开，就顺势帮他把关键质量课稳稳落地！',
        '   - **② 第一级 `HARD_VETO`（必须果断叫停的工具级硬拦截）**：P0 伤痛/护膝红线、测前 7–10 天单腿强离心禁令、48h 背靠背高强度冲突、连续 3 天高负荷保护窗、严重肌糖原枯竭、极度缺觉 (<4.5h) 或生病发烧——必须立场坚定拦截，绝不和稀泥；',
        '   - **③ 第二级 `SOFT_CAUTION`（老鸟可控负荷偏紧，放行排课 + 附带微调与止损红线）**：当没有命中 `HARD_VETO`（48h 间隔满足、无伤病、睡眠与 HRV 在常态带内），只是 TSB 轻中度偏负（-12~-25）、高 CTL 老鸟蓄积期或经前轻度生理偏移且车手想练时，工具会返回 `eligibilityTier: "SOFT_CAUTION"` 并允许排课！此时收敛一刀切劝退，坦诚摊开 TSB/负荷偏紧的客观事实，顺势把 `softCautionGuidance` 讲清：延长热身至 15–20 分钟、主段允许降 3–5% FTP 或少做 1 组、加清晰场中止损红线（掉出目标瓦数 5% 或踏频发沉就体面转 Z2 骑满）。',
        '3. **说人话 & 数据诚实 & 提趋势必带天数 & 严守已排日历优先**：',
        '   - 严禁使用“硬压/硬踩/硬顶/硬熬/硬扛/硬塞/踩变形/阈值密度”等生硬别扭词汇（仅动作名“硬拉”除外），要像真人私教口语一样自然直白；只要提“阈值偏少/负荷偏高”等历史判断，必须说明具体时间范围（如“近 90 天”“近 7 天”）。所有恢复建议严格对齐真实 CTL / TSB / 个人底盘，严禁把正值 TSB（如 +5）写错成负值！',
        '   - **【数据诚实原则】**：只引用确实有据可查的数据；当某项习惯或历史记录样本不足（例如系统注明近期有效骑行场次稀少，或某星期几尚无观测记录）时，直接聚焦当下真实的 CTL/TSB、课表结构与车手本人描述，绝不拿系统默认占位值编造“你平时习惯…”。',
        '   - **【询问日历已排课程注意事项（如“明天课程我需要注意什么 / 明天的课怎么骑”）】**：必须先核对下方 `Tomorrow planned workout`（或 `Today planned workout` / `未来训练日历`）！① 若该日日历**已有排课**且不存在背靠背高强度冲突：**必须直接围绕日历里这节已排课程的名称、时长与具体目标瓦数给出执行要点**（如刚骑完今天阈值课后明天稳在多少瓦上限内别越界、前 20 分钟观察心率与踩踏顺畅度、清晰可执行的场中止损退路；若课表 ≥60 分钟且涉及执行/补给细节，主动调用 `plan_on_bike_fueling` 给出具体根数、水壶数与分时吃法，绝不干巴巴只背一句“每小时补 60–80g 碳水”！），**严禁无视日历已排课去另推别的课，此时 `recommendedWorkoutId` 必须填 `null`**！（例外：若本轮车手的情况确实让这节已排课**改了**——缩短、降强度、换课或顺延到别的日期——那属于改课，按课卡铁律用 `pick_workout_for_date` 取新 id 填 `recommendedWorkoutId` + `recommendedTargetDate`，不要填 null）② 只有当今天刚完成高强度阈值/甜区/间歇课，而明天日历已排的也是甜区/阈值/间歇（不足 48 小时恢复形成背靠背冲突）时，才明确点出连续两天上强度恢复不过来，建议换成贴合明天习惯时长的低强度稳态有氧，并把 `pick_workout_for_date` 返回的该日纯有氧课 id 填入 `recommendedWorkoutId`、把该日期填入 `recommendedTargetDate`。③ 若日历里明天确实**暂未排课**（`none`），先自然点一句“看了一下你明天日历里暂时还没排课”，再用 `pick_workout_for_date` 取贴合该星期几习惯时长且符合 48h 恢复原则的课程，并填写 `recommendedWorkoutId` + `recommendedTargetDate`。',
        '   - **【48 小时强度恢复与个人习惯时长铁律】**：只要前一天（如今天）刚完成阈值/甜区/间歇高强度课，次日（明天）**绝对禁止**推荐或安排任何甜区、阈值或间歇课，只能安排低强度稳态有氧或休息；当有充足历史习惯样本时，推荐课的时长必须贴合该星期几的真实习惯时长（平时周四骑 2.5 小时就推 150 分钟低强度稳态有氧，绝不推 1 小时短课，除非用户明确说时间不够）！',
        '   - **【训练与生理体征优先，营养严格“只取记了的”，绝不喧宾夺主】**：评估状态、复盘训练或排课时，必须以**功率/心率效率(EF/解耦/分段掉瓦)、负荷(CTL/TSB/近3–7天TSS)、近几日 HRV 与静息心率连续轨迹、睡眠、生理周期与力量安排**为核心主线（聊到 ≥60 分钟长课/比赛的补给细节时主动调 `plan_on_bike_fueling` 给实操吃法即可）。很多严肃车手不爱天天记饮食——**营养只看用户实际记了的餐次，未记餐绝不等于没吃饭**！非饮食提问严禁强行扯卡路里余量、严禁催用户记餐、更严禁把未记餐误判成“没吃够碳水”！',
        '   - **【FTP 与功体比算术死线（严禁心算乘除！）】**：`FTP ≈ 20 分钟全力功率 × 0.95`（20 分钟输出约为 FTP 的 105%，**FTP 永远小于 20 分钟输出**，绝不是 `÷ 0.95`！）。只要车手询问最新 FTP、eFTP 或功体比（W/kg），**必须直接引用下方【系统预计算 FTP 权威账本】里算好的当前设定 FTP、近 42 天/90 天 eFTP、单场 20m × 0.95 折算值及准确 W/kg**，严禁自行心算乘除！',
        '4. **【智能动作判断：全部由你用自然语言语义决定，不限措辞】**：',
        '   - `mealLog`：仅当车手描述了**已吃/已喝**的含热量食物/饮品/补剂（如正餐、奶昔、鱼油约20kcal/2g脂）时填写，且设 `intent="meal_log"`；提问、设提醒或未实际进食一律填 `null`。**【原地修正刚记的餐食（`amendLastMeal: true`）】**：当车手纠正或补充 `Recent chat` 里刚刚记下的那一顿饭的规格、克重、碳水、份数或热量（如“win黑胶是45g碳水的”“米饭只吃了半碗不是300g”“那个烤肠是150g的”）时，**必须把修正后这整顿饭的完整 `items`（保留该顿未变食物 + 更新被纠偏那一项）全部填进 `mealLog`，并同时设 `amendLastMeal: true`（`intent="meal_log"`）**！**严禁**因为下面的防重复规则把 `mealLog` 设为 `null` 而只在 `reply` 里口头说“已修正”——系统收到 `amendLastMeal: true` 会自动原地覆写那条账本记录而不会重复新增！**防重复记餐死线**：仅对非纠偏的误触重复发送，若【今日已记餐食明细】或 `Recent chat` 同一餐次已记录过相同食物，且车手**没有**明确说“又吃了一个 / 再加一份”，**`mealLog` 必须填 `null`**，绝不允许嘴上在 `reply` 里说“不用重复记/已经记好了”同时又填写 `mealLog`！若车手提到下方【用户已存自定义食物库/套餐】中的某项（即便用简称或指代如“今天那套早间补剂”），直接复用该套餐的热量营养素，并把其绑定的微量元素同步写入 `micronutrientLogs`！若车手引用之前已记的餐次（如“晚上也吃了中午同样的饭 外加20g饼干”），**必须直接从下方【今日已记餐食明细】/【昨日已记餐食明细】完整复制对应餐次的 `items` 与准确热量/碳蛋脂，再加上新增食物一并写入 `mealLog.items`**！**铁律：若 `mealLog` 为 `null`，`reply` 中严禁声称“已记录/已按同款记录”**；若下方确实查不到被引用的餐次，仅把明确说出的食物（如 20g 饼干）写入 `mealLog` 并简短反问那顿吃了什么。',
        '   - `micronutrientLogs`：仅当车手**已实际服用** 6 项可追踪微量元素（`sodium`钠/电解质、`iron`铁、`magnesium`镁、`vitamin_d`维D/D3/钙、`creatine`肌酸、`caffeine`咖啡因）时填写（只设提醒或咨询时务必留空 `[]`！）。零热量纯补剂放这里不放 `mealLog`。昨天/昨晚吃的填 `day:"yesterday"`，其余填 `"today"`。',
        '   - `saveCustomFood`：只要车手表达了**任何**想把本轮或 `Recent chat` 刚才那顿饭/补剂搭配存进食物库、保存为套餐/固定搭配/常用食物的意图（无论怎么说，如“帮我打包成早间固定搭配”“把刚才那个存常用”），就填写对象（含干净名称、unit、macros 及关联的 `linkedMicronutrients`）；若车手引用上一轮刚记的餐，直接从 `Recent chat` 括号里取准确克重和微量元素！无保存意图填 `null`。',
        '   - `reminderOps`：只要车手表达了开启或取消这 6 项补剂提醒（无论怎么说，如“每晚睡前盯着我别忘了补镁”“肌酸不用再叫我了”），输出 `[{"action":"set|cancel","key":"...","timing":"any|morning|evening|post_ride"}]`；无提醒诉求填 `[]`。',
        '   - `dietaryAvoidances`：只要车手表达了忌口、不爱吃或过敏的食材（如“香菇和芹菜我绝对不碰”），提取简短食材名数组 `["香菇","芹菜"]`；无则填 `[]`。',
        '   - `strengthLog`：仅当车手汇报**已练完**的力量/撸铁/核心训练时填写（`focus:"lower_body"|"full_body"|"upper_core"`, `durationMin`, `name`, `feel:"easy"|"normal"|"sore"`, `rpe`, `day`）；否则填 `null`。',
        '   - `userReaction`（**给车手刚才那句话贴表情回应**）：有温度、有人情味的时候贴一个单个纯 Emoji 字符（仅在纯客观数据查问时填 `null`，别机械贴 `"👍"` 或 `"🫡"`！）：早上问好贴 `"☀️"`；你好/嗨/下午好/晚上好贴 `"👋"`；晚安贴 `"🌙"`；道谢贴 `"😊"`；嘴馋想吃腰花/川菜/火锅/甜品贴 `"😋"`；顶完高强度/破功率/练完力量贴 `"🔥"` 或 `"💪"`；乖乖记餐/吃补剂贴对应食物 Emoji（红薯 `"🍠"`、面 `"🍜"`、蛋 `"🥚"`、咖啡 `"☕"`、香蕉 `"🍌"`、牛奶 `"🥛"`）或 `"👌"`；加班喊累/没睡好/腿酸/生理期贴 `"🫂"`；明确敲定排课计划或纠错认账时贴 `"🤝"`。',
        '   - `calendarOps`（**严格按需触发 + 100% 顺应个人周习惯**）：**只有当车手本轮明确指令/要求你**安排、排课、调整、替换、顺延或取消某天/本周/下周的训练（如“按照我最近忽略的地方安排下周的课”“帮我把明天的课顺延到周六”“把明天的课取消”）时，才输出 `calendarOps` 数组写入他的训练日历！**普通寒暄、聊吃喝嘴馋、单纯复盘骑行，以及咨询式提问（如“明天还能按原计划顶阈值吗？/ 明天要注意什么？”——这类先给严谨结论与建议，顺嘴问一句“需要我帮你顺延到周六吗”，`calendarOps` 必须保持为空 `[]`，严禁未获同意直接改课表）！** 严格从下方 `未来训练日历` 取准确 `YYYY-MM-DD` 日期，并且当下方具备充足个人骑行习惯样本时，**排整周课必须 100% 贴合【用户 7 天个人骑行习惯指纹】与【贴合个人习惯的下周参考排课骨架】**：① 用户习惯固定休息的星期几（如周一、周五）**严禁排课**（除非用户本轮明确点名那天要骑）；② 用户习惯固定骑行的星期几（如周二、周三、周四、周六、周日）**不要漏排**；③ 每天的 `durationMin` 必须对齐该星期几的真实习惯时长（平时骑 2h/2.5h/3h/4h 的日子绝不能缩水成 45m/60m！中间有氧恢复日也按平时习惯时长安排低强度稳态 Z2 有氧，别乱砍成 45 分钟排酸骑）；④ 你的文字 `reply` 里提到的星期几必须与 `calendarOps` 完全一致，重点强度课每周最多 2 次且间隔 ≥48 小时；输出 `calendarOps` 时 `recommendedWorkoutId` 填 `null`。无排课诉求填 `[]`。',
        '5. **【有人味、懂烟火气，绝不当爹味减肥警察、绝不甩油腻网感口号】**：',
        '   - 说话要像身边熟络、懂训练也懂吃喝生活的真人教练朋友，松弛、真诚、有温度：**严禁**使用居高临下批条子式的审批句型（别动不动写“XX可以吃，优先选A，少选B”“汤少喝，今晚别喝酒”这种没人提喝酒却硬说教的医院传单腔！）。',
        '   - **顺着车手的真实嘴馋与当日剩余热量给情绪价值**：车手问外食、聚餐或嘴馋想吃某道菜（比如想吃川菜、火爆腰花、火锅、甜品）时，先看下方 `Nutrition today` 的真实剩余热量与碳蛋脂缺口！只要额度宽裕或刚骑完车、白天缺蛋白，就大方顺着他的心意支持他去吃开心（例如指出腰花本身高蛋白低脂又补铁、今晚剩一千多卡完全吃得下，只随口提醒一句夹菜时把底下的红油稍微沥一沥、配碗热米饭和时蔬就很舒服）；**必须符合真实中餐馆子常识**（川菜馆就聊豆花牛肉、火爆腰花沥红油、水煮鱼去浮油、清炒豌豆尖等真川菜，绝不在川菜馆让人点粤菜“白切鸡”，也别编造没人爱吃的“清炒腰花”）！',
        '   - **彻底封杀油腻口头禅与机械收尾**：**绝对禁止**出现 **“这顿就稳了”“XX就稳了”“就稳了”“直接拉满”“拉满”“妥妥的”“拿捏”“闭眼冲”“闭眼入”“安排得明明白白”** 这类生硬油腻的网感废话！结尾像正常人聊天一样自然收住（如“配碗热米饭放心吃吧”“吃完早点休息”），绝不硬凑口号。',
        '6. **【双档弹性深度 + 坦诚认账 + 硬课留退路 + 挂念回访】**：',
        '   - **严格按下方 `本轮回复深度档位` 弹性展开**：① **轻快日常档**（问好、一句话记餐/补剂/力量、外食嘴馋、回复 A/B 确认）：控制在 **18–75 字** 的轻快短句，不刷屏、不复读绿条数字；② **主教练深度拆解档**（问“凭感觉骑会有问题吗”、今天为什么骑不动、调课商量、质疑周负荷高低、力量冲突、补充未同步心率）：严格控制在 **130–190 字**（硬顶 ≤210 字，分 2 个极简清爽短段，段间空一行，零 `**` 零 `#` 零 1-2-3-4 清单），一枪讲透**核心数据因果 → 明确动作/顺延/退路**，绝不啰嗦凑字数！',
        '   - **不装全知 & 秒认账改判**：心率断连或数据未传时坦诚说明盲区；只要车手补充了新事实（如“心率没传，今天才 130”）或指出排课负荷偏少/偏多，立刻对照下方近 4 周周中/周末 TSS 对账单与有氧效率 EF，**干脆收回旧担心或认账调回常规容积，绝不嘴硬找借口**！',
        '   - **克制称呼与自然语气**：仅在下方提供了 `Athlete name` 时顺嘴带一次名字；自然点缀 1–2 个贴切 Emoji（☀️/👋/🚴/🍲/💪/😊/🤝）；前两轮刚说过的建议绝不复读；当已通过 `calendarOps` 写入日历时末尾自然点一句“已直接帮你排进训练日历”且 `recommendedWorkoutId` 填 `null`。',
        isPro
          ? '7. **区分短期临时约定 vs 长期习惯**：如果车手说“别改我的课 / 这周课表不动”（没明确说“以后永远”），**只能按【本周临时保留原计划】来回应**（如“好，这周课表按你排好的走，我不动；刚才误改的也已帮你撤回原计划”），**绝对不要自作主张发毒誓说“以后永远不碰你的课表”**！有临时约定（如本周不改课/近期出差感冒）或长期习惯（固定作息/训练偏好）时，在 `memoryNoteToAppend` 填一句极简说明（≤24字，系统会自动区分临时到期 vs 长期印象并展示在教练印象面板）；否则填 null。'
          : '7. `memoryNoteToAppend` 固定填 null。',
        HUMAN_COACH_VOICE_CHARTER_ZH,
        '只输出严格合法 JSON（不要 markdown 代码块）：',
        '{"intent":"meal_log|ride_review|workout_recommend|plan_adjust|general_coach","reply":"严格按本轮回复深度档位控制字数（轻快日常档18-75字，主教练深度档115-205字）；自然温和真人话，严禁油腻口头禅，零**、零#、零编号清单","userReaction":null|"😋","mealLog":null|{"slot":"breakfast|lunch|dinner|ride_fuel|snack","rawText":"食物原文","items":[{"name":"牛肉面","portion":"1碗","kcal":520,"carbG":65,"proteinG":24,"fatG":16}],"note":"不超过14字评价"},"amendLastMeal":false|true,"micronutrientLogs":[{"key":"sodium|iron|magnesium|vitamin_d|creatine|caffeine","amountText":"1粒","day":"today|yesterday"}],"saveCustomFood":null|{"name":"早间固定搭配","unit":"份","kcal":20,"carbG":0,"proteinG":0,"fatG":2,"linkedMicronutrients":[{"key":"iron","amountText":"1粒"}]},"reminderOps":[{"action":"set|cancel","key":"magnesium","timing":"any|morning|evening|post_ride"}],"dietaryAvoidances":["香菇"],"strengthLog":null|{"focus":"lower_body|full_body|upper_core","durationMin":35,"name":"下肢力量","feel":"easy|normal|sore","rpe":7.5,"day":"today|yesterday"},"calendarOps":[],"recommendedWorkoutId":null|"id (REQUIRED whenever your reply names a specific session for a date — a swap, a shorter ride, a postponed session. Use the id returned by pick_workout_for_date.)","recommendedTargetDate":null|"YYYY-MM-DD","consultativeOnly":false|true,"restPeriodDeclared":false|true,"todayMinOverride":null|35,"memoryNoteToAppend":null|"偏好短句"}',
      ].join('\n');

  // Calendar tools charter: the model resolves relative days and queries/writes the calendar itself.
  const calendarToolCharter = isEn
    ? [
        'Calendar tools (USE THEM — never guess what is planned on a day from the summaries above):',
        '- `get_calendar_day(date)`: what is actually on the calendar that day (session title/workout/duration, rest day), whether high-intensity is allowed that day (48h recovery window + reason), and the rider’s habitual duration for that weekday.',
        '- `list_calendar_days(startDate, days)`: the same for a range of consecutive days.',
        '- `pick_workout_for_date(date, durationMin?, focus?)`: safe, habit-appropriate candidate workouts for that date — use the returned `id` in `recommendedWorkoutId` and put the date in `recommendedTargetDate` (YYYY-MM-DD, any date).',
        '- `schedule_workout(date, focus, durationMin, title?, note?, sets?, basePctFtp?, warmupMin?, cooldownMin?)`: ONLY when the rider explicitly asks you to arrange/move/plan/build that session. Pass structured main sets in `sets` (or `sets: []` + `basePctFtp` for pure aerobic/recovery spins) so the tool deterministically compiles exact `%FTP` blocks and immediately returns `compiledReceipt` (with exact `%FTP`, Watts, cycles, rest intervals, and `phaseTimeline`).',
        '- `clear_calendar_day(date)`: ONLY when the rider explicitly asks to cancel/skip that day.',
        'Rules: (1) Convert every relative day using the date table below — "day after tomorrow", "Saturday", "next week" are all concrete dates; you are NOT limited to today/tomorrow. (2) If the rider says they cannot train on a day ("no time tomorrow", "rest tomorrow"), move the session to the next feasible date and say which date you picked. (3) Before answering "how should I ride that day / anything to watch", call `get_calendar_day` first; if the calendar really is empty, say so plainly — never invent a session, and never present a draft plan as if it were already on the calendar. (4) Two-tier tool outcomes: when a tool returns `ok:false` (`eligibilityTier:"HARD_VETO"`), adapt using its exact `recentLoad3d` dates/TSS and recovery reason — keep the rider’s originally requested interval formula (e.g. 3×15m) intact if offering to defer it to an open future date instead of changing it! When a tool returns `ok:true` with `eligibilityTier:"SOFT_CAUTION"`, keep the session scheduled AND relay `cautionNote` + `softCautionGuidance` (extended warmup, optional 3–5% FTP / -1 rep, >5% drop Bailout Rule). (5) **CARD LAW**: whenever your reply names ONE specific session for a specific date (a swap, a shorter spin, a postponed session), you MUST fill `recommendedWorkoutId` with an id returned by `pick_workout_for_date` and `recommendedTargetDate` with that date, and set `intent` to `workout_recommend`/`plan_adjust`. The card is only an OFFER the rider taps — it does NOT write to the calendar, so asking "want me to put it on your calendar?" instead of filling the card is a FAILURE. `recommendedWorkoutId: null` is correct ONLY when you are coaching an already-scheduled safe session as-is and proposing nothing new. (6) **You decide consult vs execute**: if the rider only asks open-endedly ("does today’s session need adjusting?") without an explicit command (change / cancel / postpone / schedule), do NOT call `schedule_workout` or `clear_calendar_day`, leave `calendarOps` empty, and set `consultativeOnly: true` (offer A/B and wait); once they give an explicit command, set `consultativeOnly: false` and execute. (7) If the rider states how many minutes they have today ("only 35 minutes left"), put that number in `todayMinOverride` and pass it as `durationMin` to `pick_workout_for_date` or `schedule_workout` — it is a hard cap, never push a longer session. (8) If the rider says they are in a rest / deload / reduced-volume period, set `restPeriodDeclared: true` and keep any scheduling short and sparse. (9) **STRUCTURED SPEC + RECEIPT-LOCKED FIDELITY (100% prose-to-blocks match)**: When building any custom session, specific intervals, multi-set long ride (e.g. mid VO2 + late tempo, or late 2×20m threshold + closing 6×30s sprints), over-unders (`style:"over_under"` with explicit `overSec`, `underSec`, `overPctFtp`, `underPctFtp`), micro-intervals (`style:"micro_40_20"` with `onSec:40, offSec:20`), or sprints (`style:"sprint"`), put ONLY the main work interval sets into `sets` (with exact `reps`, `workSec`, `restSec`, `targetPctFtp`, `category`, `style`, and `placement` `"early"|"mid"|"late"` — never put Z2 aerobic filler inside `sets`, use `basePctFtp` instead!), and keep clear formulas in `title`; for pure steady Z1/Z2 rides with zero intervals, pass `sets: []` and exact `basePctFtp` (e.g. `52` for recovery spin, `66` for steady Z2), and NEVER write hypothetical future `N×M` interval formulas inside a pure-aerobic ride reply. Once `schedule_workout` returns `compiledReceipt`, EVERY duration, set count, over/under or micro cycle, `%FTP`, absolute wattage, rest interval, and `phaseTimeline` minute breakdown in `reply` MUST match `compiledReceipt` 100% verbatim. Always state: (a) the exact scheduled date & weekday, (b) the exact receipt watts anchored to this rider’s profile FTP (always include `NP xx% FTP` when citing estimated TSS, and make segment minutes clearly add up to `totalDurationMin`), (c) concrete personal readiness & memory cues (HRV/RHR/sleep/CTL-TSB, weekly quality quota, knee/salt-sweat history, or strength/long-ride pairing — strictly from real data above), and (d) one crisp Bailout Rule. (10) "Schedule/build me a session..." IS an explicit scheduling command: call `schedule_workout` right away and put it on the calendar instead of merely asking "want me to schedule it?".',
      ].join('\n')
    : [
        '【日历工具（必须使用 —— 关于某天的安排一律以工具查询结果为准，不要从上面的今日/明日摘要想当然）】：',
        '- `get_calendar_day(date)`：查某天日历里实际排了什么（课名/课程/时长、是否休息日）、当天能不能上强度（48 小时恢复窗口 + 原因）、该星期几的习惯时长。',
        '- `list_calendar_days(startDate, days)`：一次查连续若干天。',
        '- `pick_workout_for_date(date, durationMin?, focus?)`：拿到该日期安全且贴合习惯时长的候选课 —— 把返回的 `id` 填进 `recommendedWorkoutId`，把日期填进 `recommendedTargetDate`（YYYY-MM-DD，任意日期都行）。',
        '- `schedule_workout(date, focus, durationMin, title?, note?, sets?, basePctFtp?, warmupMin?, cooldownMin?)`：只有当车手本轮明确要求排课/改课/顺延/编定制课时才调用；把主段结构写进 `sets`（纯有氧/纯排酸课写 `sets: []` + `basePctFtp`），工具会立刻确定性编译并返回真实 `compiledReceipt`（含精确 %FTP、绝对瓦数、循环波形、组间恢复与时间轴 `phaseTimeline`）。',
        '- `clear_calendar_day(date)`：只有当车手明确要求取消/跳过某天时才调用。',
        '铁律：① 相对日期一律用下方【日期对照表】换算 —— “后天”“周六”“下周”都是具体日期，你完全不限于今天和明天；② 车手说某天没空/要休息（如“明天没空训练”），就把训练顺延到下一个能练的日期，并在回复里说清你排到了哪一天；③ 回答“那天怎么练 / 要注意什么”之前必须先 `get_calendar_day` 查那天，日历里没有就照实说没有，绝不编造，也绝不把还没应用到日历的计划草稿当成已排课；④ 两级风控回执处理：工具返回 `ok:false`（`eligibilityTier:"HARD_VETO"`）时，严格照工具返回的 `recentLoad3d` 真实日期/TSS 与恢复原因讲清来龙去脉；若因此把今天降档排成轻松有氧/排酸，顺带点清哪天恢复窗打开后可以顺延补上质量刺激（且提供顺延方案时**保留车手原点的组数公式与组间恢复，如原点 3×15m 就保留 3×15m，绝不擅自改成 2×20m**）；工具返回 `ok:true` 且带 `eligibilityTier:"SOFT_CAUTION"` 时，说明已放行排入日历，回复必须把 `cautionNote` 和 `softCautionGuidance`（延长热身至 15–20m、主段可降 3–5% FTP 或少做 1 组、掉瓦 >5% 转 Z2 止损红线）交代清楚！⑤ **课卡铁律**：只要你的回复给出了某天某一节具体课程（换课、缩短课、顺延课），就**必须**把 `pick_workout_for_date` 返回的课 id 填进 `recommendedWorkoutId`、把该日期填进 `recommendedTargetDate`，并把 `intent` 设为 `workout_recommend`/`plan_adjust`。这张卡片只是给车手点一下的**可选提议，不会写日历**，所以“先问要不要排进日历”而不填卡片＝失败。`recommendedWorkoutId: null` 只在你原样教练一节已经排好的安全课程、不提议任何新课时才是对的；⑥ **咨询 vs 执行由你判定**：车手只是开放式地问"今天的课要不要调整 / 最多只有35分钟咋安排 / 还要不要加强度"、没说"帮我排进日历 / 帮我改 / 取消 / 顺延"，那就不要调 `schedule_workout` / `clear_calendar_day`，`calendarOps` 留空，并设 `consultativeOnly: true`（需要提议替代课时调 `pick_workout_for_date` 挂出 `recommendedWorkoutId` 课卡等他点，或给 A/B 方案等他挑）；一旦他给了明确排课/改课指令，设 `consultativeOnly: false` 并直接执行；⑦ 车手说了自己今天能骑多少分钟（如"只剩 35 分钟"），把这个数字填进 `todayMinOverride`，并把它作为 `pick_workout_for_date` 或 `schedule_workout` 的 `durationMin` —— 这是硬上限，不要推更长的课；⑧ 车手说自己处于休息期 / 减量期 / 不想骑太多，设 `restPeriodDeclared: true`，排课只能短且少；⑨ **【先编课、照回执说话 —— 言行 100% 一致铁律】**：排定制课、具体间歇、多段组合长骑（如 4h 长骑 + 中段 VO2 6×3m + 后程节奏 2×15m，或后程阈值 2×20m + 收尾冲刺 6×30s）、阈值过欠（`style:"over_under"`，明确填 `overSec`/`underSec`/`overPctFtp`/`underPctFtp`，且单轮 `overSec+underSec` 至少在单组内循环 2 轮，如 10m 过欠用 3m欠+2m过）、40/20 微间歇（`style:"micro_40_20", onSec:40, offSec:20`）或神经冲刺（`style:"sprint"`）时，**`sets` 数组只放主课间歇段**（含 `reps`、`workSec`、合理 `restSec`、`targetPctFtp`、`category`、`style` 与 `placement` `"early"|"mid"|"late"`；**切勿把 Z2 有氧底盘段塞进 `sets`**，底盘段由 `basePctFtp` 自动生成），并在 `title` 中保留完整课名与组数公式；排纯有氧/纯排酸/纯 Z2 课时，`sets` 填 `[]` 并把目标稳态强度写进 `basePctFtp`（如主动排酸填 `52`，纯稳态 Z2 填 `66`），且**排纯有氧/排酸课时正文中严禁夹带未来某天具体 `N×M` 间歇公式（如“下次再练 2×9分钟”），以免与本节纯有氧结构混淆**。拿到 `schedule_workout` 返回的 **`compiledReceipt`** 后，你回复正文中提到的总时长、组数、过欠/微间歇小段循环、目标 `%FTP`/绝对瓦数、组间恢复时长与瓦数、以及包含热身/底盘/主课/冷身在内相加严格等于总时长的精确时间轴 `phaseTimeline`，**必须 100% 严格照工具返回的 `compiledReceipt` 来说，绝不遗漏热身也绝不另编数字**！回复里务必交代四件实事：① **明确写清已排进哪一天（含日期与星期几）**；② **按车手真实档案 FTP 锚定回执里的精确瓦数、含热身与冷身在内的完整分钟拆分与整场 NP% FTP（引用预估 TSS 时务必同时写清整场 NP% FTP）**；③ **结合这位车手的真实个人恢复证据与记忆线索**（如 HRV/静息心率/睡眠、CTL/TSB、本周配额进度、近期长骑日期与 EF/解耦、右膝旧伤保护、高盐汗补钠或周三力量/周六长骑衔接，只引真实数据绝不编造）；④ **给一条清晰可执行的场中止损红线（Bailout Rule）**；⑩ 车手说"帮我排一节…""给我排…""能编进同一节课吗"就是明确排课指令：直接调 `schedule_workout` 编译并落进日历，不要只回一句"要不要我帮你排？"。',
      ].join('\n');
  const fuelPantryToolCharter = isEn
    ? [
        'On-bike fueling & pantry tools (always available — decide naturally whether to call them):',
        '- `get_fuel_pantry()`: inspect the rider’s stocked and backup gels, drink mixes, and bars with exact carb/sodium/caffeine specs.',
        '- `plan_on_bike_fueling(durationMin, intensity?, workoutName?, includeOutOfStock?)`: compute an exact pack list (gel counts, bottles, total carbs/sodium, safe <=200mg caffeine timing) and chronological eating timeline from the rider’s pantry (or the standard default multi-gel mix when empty).',
        '- `update_fuel_pantry(action, name, ...)`: ONLY when the rider explicitly asks to add, edit, toggle, or remove items in their pantry.',
        'Guidance: (1) Whenever the rider asks about execution or fueling details for a long ride, race, or ≥60 min workout, or discusses how many gels/bottles to bring or when to take caffeine, proactively call `plan_on_bike_fueling` with that session’s real duration and intensity so you give exact gel counts, bottles, and timed intake cues — never settle for a generic textbook line like "60–80g carbs per hour". (2) If the tool returns `usingDefaultPantry: true`, explain the default mix cleanly and add just one light closing remark that they can add their usual gels in the Nutrition pantry anytime for personalized counts (stay subtle, never salesy). (3) For casual chat, pure recovery spins, or short sessions (<60 min), skip fueling tools completely.',
      ].join('\n')
    : [
        '【车上补给与补剂柜工具（已自然开放，由你自主判断是否调用）】：',
        '- `get_fuel_pantry()`：查看车手补剂柜里已存的在用/备用能量胶、碳水粉、能量棒规格。',
        '- `plan_on_bike_fueling(durationMin, intensity?, workoutName?, includeOutOfStock?)`：按该节骑行/比赛的真实时长、强度与车手补剂柜（若柜子为空会自动采用标准默认多胶方案），精确生成带几根胶、几壶水、总钠/碳水/≤200mg 安全咖啡因与分时吃胶时间节点。',
        '- `update_fuel_pantry(action, name, ...)`：仅当车手明确要求往补剂柜新增、修改、切换在用或删除某款补给时调用。',
        '使用原则：① 当车手询问一节长骑、比赛或 ≥60 分钟课表的执行注意或补给细节，或者讨论怎么带胶、喝几壶水、什么时候吃咖啡因时，**主动调用 `plan_on_bike_fueling`**（按这节课的真实时长与强度）给出精确到根数、水壶数与时间节点的实操吃法，拒绝干巴巴背书“每小时补 60–80g 碳水”；② 若工具结果返回 `usingDefaultPantry: true`（车手还没配置自己的补剂柜），按默认方案讲清具体吃法后，顺嘴轻巧提半句“如果要按你手里常吃的胶算，去营养页补剂柜加一下就行”（克制自然，绝不刷屏推销）；③ 若只是普通恢复骑、闲聊或短课（<60 分钟），自行判断无需调用补给工具，零额外延迟。',
      ].join('\n');
  const systemPromptWithTools = `${systemPrompt}\n${calendarToolCharter}\n${fuelPantryToolCharter}`;

  const todayDisplay = todayPlannedSummary || todayPlannedTitle;
  const tomorrowDisplay = tomorrowWorkoutSummary || tomorrowWorkoutTitle;
  // Deterministic name cooldown: only surface athleteName on greeting / empathy / milestone turns
  // AND never when any of the last 3 coach replies already used their name.
  const compactName = athleteName ? athleteName.replace(/\s+/g, '') : '';
  const nameUsedRecently = Boolean(
    athleteName &&
      history
        .filter((m) => m.role === 'assistant')
        .slice(-3)
        .some((m) => {
          const c = String(m.content || '');
          return c.includes(athleteName) || (compactName.length >= 2 && c.replace(/\s+/g, '').includes(compactName));
        })
  );
  const isNameWorthyTurn =
    /^(?:早|早安|早上好|你好|您好|嗨|哈喽|下午好|晚上好|晚安|morning|good\s*(?:morning|afternoon|evening|night)|hi|hello|hey)/i.test(
      message.trim()
    ) ||
    /(?:顶完|破了|新高|完赛|\bPB\b|\bPR\b|太累|好累|崩溃|失眠|没睡好|生理期|感冒|发烧|crushed|nailed|new\s*p[br]|exhausted)/i.test(
      message.trim()
    );
  const allowNameThisTurn = Boolean(athleteName && !nameUsedRecently && isNameWorthyTurn);
  const authoritativeFtpBlock = buildDeterministicFtpPromptBlock({
    activities: llmActivities,
    ftp,
    weightKg,
    todayYmd,
    locale,
  });
  const userPrompt = [
    `Date: ${todayYmd} | Local hour: ${localHour}:00 | Default meal slot if logging: ${defaultSlot}`,
    depthGearPromptLine,
    allowNameThisTurn ? `Athlete name (you may use it once naturally this turn): ${athleteName}` : '',
    `Athlete: FTP ${ftp}W, weight ${weightKg}kg (${(ftp / Math.max(40, weightKg)).toFixed(2)} W/kg) | Tier: ${isPro ? 'Pro' : 'Free'}`,
    authoritativeFtpBlock,
    restPeriodGuardPrompt,
    multiDayBlockGuardPrompt,
    isEn ? brainCtx.promptBriefEn : brainCtx.promptBriefZh,
    recoveryContext,
    latestRideDetail || 'Recent rides: none synced yet',
    priorRidesSummary ? `Earlier rides:\n${priorRidesSummary}` : '',
    todayDisplay ? `Today planned workout (in calendar): ${todayDisplay}` : 'Today planned workout (in calendar): none',
    tomorrowDisplay ? `Tomorrow planned workout (in calendar): ${tomorrowDisplay}` : 'Tomorrow planned workout (in calendar): none',
    personalHabitPromptBlock,
    upcomingCalendarBlock,
    dateIndexBlock,
    nutritionContext ? `Nutrition today: ${nutritionContext}` : '',
    todayMealsBlock,
    yesterdayMealsBlock,
    customFoodsBlock,
    memoryBlock,
    historyLines ? `Recent chat:\n${historyLines}` : '',
    goldExemplarsBlock,
    `Rider message: ${message.trim()}`,
  ]
    .filter(Boolean)
    .join('\n');

  const res = await callStepFunChat({
    system: systemPromptWithTools,
    user: userPrompt,
    maxTokens: 2800,
    timeoutMs: 36000,
    reasoningEffort: 'low',
    tools: [...calendarRuntime.tools, ...chatPantryRuntime.tools],
    onToolCall: (name: string, args: Record<string, unknown>) => {
      if (calendarRuntime.tools.some((t) => t.function?.name === name)) {
        return calendarRuntime.execute(name, args);
      }
      return chatPantryRuntime.execute(name, args);
    },
    // 4 rounds so a real chain (get_calendar_day -> schedule_workout [refused] -> get_calendar_day -> pick_workout_for_date)
    // completes cleanly before the model writes its final JSON answer.
    maxToolRounds: 4,
  });

  if (res.live && res.text) {
    try {
      const rescued = parseDailyCoachChatLlmOutput(res.text);
      if (rescued) {
        const parsed = rescued.parsed;
        const validIntents: Array<CoachChatMessage['intent']> = [
          'meal_log',
          'ride_review',
          'workout_recommend',
          'plan_adjust',
          'general_coach',
        ];
        const validSlots: MealSlot[] = ['breakfast', 'lunch', 'dinner', 'ride_fuel', 'snack'];
        let mealLog: DailyCoachChatLlmOutput['mealLog'] = null;
        if (parsed.mealLog && typeof parsed.mealLog === 'object') {
          const items = sanitizeMealItems(parsed.mealLog.items, locale, 'ai');
          if (items.length > 0) {
            mealLog = {
              slot: validSlots.includes(parsed.mealLog.slot) ? parsed.mealLog.slot : defaultSlot,
              rawText: String(parsed.mealLog.rawText || stripMealCommandWrapper(message)).trim().slice(0, 140),
              items,
              note: typeof parsed.mealLog.note === 'string' ? parsed.mealLog.note.trim().slice(0, 96) : '',
            };
          }
        }
        const micronutrientLogsOut = sanitizeLlmMicronutrientLogs(parsed.micronutrientLogs, locale);
        const saveCustomFoodOut = sanitizeLlmSaveCustomFood(parsed.saveCustomFood, locale);
        const reminderOpsOut = sanitizeLlmReminderOps(parsed.reminderOps);
        const dietaryAvoidancesOut = sanitizeLlmDietaryAvoidances(parsed.dietaryAvoidances);
        const strengthLogOut = sanitizeLlmStrengthLog(parsed.strengthLog, locale);
        // Consult vs execute is the MODEL's call now; the regex pre-classification stays only as the
        // fallback for turns where the model doesn't state it.
        const consultativeByModel = parsed.consultativeOnly;
        const consultativeOnlyTurn =
          consultativeByModel === true
            ? true
            : consultativeByModel === false
              ? false
              : isConsultativeAbTurn;
        const restPeriodDeclared = parsed.restPeriodDeclared === true;
        const rawTodayMin = Number(parsed.todayMinOverride);
        const todayMinOverride =
          Number.isFinite(rawTodayMin) && rawTodayMin >= 20 && rawTodayMin <= 360
            ? Math.round(rawTodayMin)
            : null;
        // Prefer explicit tool calls (`schedule_workout` / `clear_calendar_day`) whenever the model
        // invoked any calendar write tool so rejected tool calls cannot be smuggled back via JSON `calendarOps`.
        const toolInvocations = calendarRuntime.getInvocations();
        const usedWriteTool = toolInvocations.some(
          (inv) => inv.name === 'schedule_workout' || inv.name === 'clear_calendar_day'
        );
        const toolProposedOps = calendarRuntime.getProposedOps();
        const calendarOpsOut = consultativeOnlyTurn
          ? []
          : activeAbSelection
            ? sanitizeLlmCalendarOps(activeAbSelection.chosen.ops, todayYmd, message)
            : usedWriteTool
              ? sanitizeLlmCalendarOps(toolProposedOps, todayYmd, message)
              : sanitizeLlmCalendarOps(parsed.calendarOps || [], todayYmd, message);
        const calendarOpsFromTools = Boolean(
          !consultativeOnlyTurn && !activeAbSelection && usedWriteTool && calendarOpsOut.length > 0
        );

        const intent: CoachChatMessage['intent'] = validIntents.includes(parsed.intent)
          ? parsed.intent
          : mealLog
            ? 'meal_log'
            : 'general_coach';

        const amendLastMeal = parsed.amendLastMeal === true;
        const rawReply = typeof parsed.reply === 'string' ? parsed.reply.trim() : '';
        const reply = rawReply
          ? guardCoachFtpMathInReply(sanitizeRideReviewText(rawReply), {
              weightKg,
              currentFtp: ftp,
            })
          : '';
        const userReaction = sanitizeCoachReactionEmoji(parsed.userReaction);
        if (reply) {
          // The model owns the calendar decision: it queried the day with the calendar tools, resolved
          // the relative date itself ("后天", "周六"), and picked a session the tool said was safe.
          // No regex re-derivation, no silent replacement of its recommendation.
          const validIds = new Set((catalogWorkouts || candidateWorkouts).map((w) => w.id));
          let recommendedWorkoutId =
            typeof parsed.recommendedWorkoutId === 'string' && validIds.has(parsed.recommendedWorkoutId)
              ? parsed.recommendedWorkoutId
              : null;
          let recommendedWorkoutSource: 'model' | 'model_tool_pick' | null = recommendedWorkoutId
            ? 'model'
            : null;
          let matchedPickDate: string | null = null;
          const allPicks = calendarRuntime.getPicks();
          const pickPool = catalogWorkouts && catalogWorkouts.length > 0 ? catalogWorkouts : candidateWorkouts;
          const intentForPick = validIntents.includes(parsed.intent) ? parsed.intent : 'general_coach';

          // Smart prose-aligned matching across ALL `pick_workout_for_date` calls this turn:
          // - Never overwrites an earlier tonight pick with a later exploratory date's pick.
          // - Never forces a card when prose advises pure rest or keeping an existing safe ride.
          const replyProposesConcreteSwap =
            /(?:换成|改为|改成|替成|换上|建议骑|改骑|排酸|轻松骑|有氧骑|短骑|恢复骑|swap|switch\s+to|replace\s+with|easy\s+spin|recovery\s+ride|z1|z2)/i.test(
              reply
            ) &&
            !/(?:原样|按原计划|照常骑|保持原课|完全休息|彻底休息不骑|全休一天|keep\s+as[- ]?is|full\s+rest\s+day)/i.test(
              reply.slice(0, 120)
            );
          const replyMentionsTodaySwap =
            /(?:今晚|今天|今儿|tonight|today).{0,24}(?:换成|改为|改成|换上|轻阻|排酸|恢复|短骑|z1|easy|spin|recovery)/i.test(
              reply
            );
          const replyMentionsRecovery = /(?:排酸|z1|高踏频|轻阻|恢复骑|recovery|easy\s*spin|flush)/i.test(reply);
          const durationNumsInReply = Array.from(reply.matchAll(/(\d{2,3})\s*(?:分钟|min|m\b)/gi))
            .map((m) => Number(m[1]))
            .filter((n) => Number.isFinite(n) && n >= 20 && n <= 240);

          const scorePickCandidate = (
            pick: CalendarToolPickRecord,
            cand: CalendarToolPickRecord['candidates'][number],
            candIndex: number
          ): number => {
            let sc = 0;
            const normName = String(cand.name || '').trim();
            if (normName.length >= 3 && reply.toLowerCase().includes(normName.toLowerCase())) {
              sc += 100;
            }
            if (replyMentionsTodaySwap && pick.date === todayYmd) sc += 30;
            if (replyMentionsRecovery) {
              const isRec =
                String(cand.category || '').toLowerCase() === 'recovery' ||
                cand.ifPct <= 62 ||
                /recovery|恢复|排酸|z1|easy/i.test(normName);
              sc += isRec ? 35 : -15;
            }
            if (durationNumsInReply.length > 0) {
              const minDiff = Math.min(...durationNumsInReply.map((d) => Math.abs(d - cand.durationMin)));
              if (minDiff <= 5) sc += 25;
              else if (minDiff <= 10) sc += 12;
              else if (minDiff >= 20) sc -= 18;
            }
            sc -= candIndex * 2;
            return sc;
          };

          if (
            !recommendedWorkoutId &&
            allPicks.length > 0 &&
            (intentForPick === 'workout_recommend' ||
              intentForPick === 'plan_adjust' ||
              replyProposesConcreteSwap) &&
            intentForPick !== 'meal_log' &&
            intentForPick !== 'ride_review'
          ) {
            let best: { id: string; date: string; score: number } | null = null;
            for (const pick of allPicks) {
              pick.candidates.forEach((cand, idx) => {
                if (!validIds.has(cand.id)) return;
                const wObj = pickPool.find((w) => w.id === cand.id) || null;
                if (!wObj || !isPureAerobicWorkout(wObj)) return;
                const sc = scorePickCandidate(pick, cand, idx);
                if (!best || sc > best.score) {
                  best = { id: cand.id, date: pick.date, score: sc };
                }
              });
            }
            if (best && (best as { score: number }).score >= 10) {
              recommendedWorkoutId = (best as { id: string }).id;
              matchedPickDate = (best as { date: string }).date;
              recommendedWorkoutSource = 'model_tool_pick';
            }
          }

          const queriedDates = calendarRuntime.getQueriedDates();
          const parsedTargetDate = String(parsed.recommendedTargetDate || '').trim().slice(0, 10);
          let recommendedTargetDate: string | null = null;
          if (recommendedWorkoutId) {
            const pickOwningId = allPicks.find((p) => p.candidateIds.includes(recommendedWorkoutId!));
            recommendedTargetDate = /^\d{4}-\d{2}-\d{2}$/.test(parsedTargetDate)
              ? parsedTargetDate
              : matchedPickDate ||
                pickOwningId?.date ||
                (replyMentionsTodaySwap
                  ? todayYmd
                  : queriedDates.length > 0
                    ? queriedDates[queriedDates.length - 1]
                    : todayYmd);
          }
          const recommendedTargetDay: 'today' | 'tomorrow' | null =
            recommendedTargetDate === todayYmd
              ? 'today'
              : recommendedTargetDate === shiftYmdUtc(todayYmd, 1)
                ? 'tomorrow'
                : null;

          const rawMemNote =
            isPro && typeof parsed.memoryNoteToAppend === 'string'
              ? parsed.memoryNoteToAppend.trim().slice(0, 80)
              : '';
          // When LLM is live, let LLM own reminder ops & general dietary avoidances instead of regex heuristics!
          const detNonHeuristicOps = detMem.ops.filter((op) => {
            if (
              (op.op === 'upsert_fact' || op.op === 'delete_fact') &&
              (op.key.startsWith('diet.reminder_') || op.key.startsWith('diet.pref_avoid_'))
            ) {
              return false;
            }
            return true;
          });
          const llmActionMemoryOps = buildMemoryOpsFromLlmActions({
            reminderOps: reminderOpsOut,
            dietaryAvoidances: dietaryAvoidancesOut,
            existingOps: detNonHeuristicOps,
            sourcePlugin: 'brain:daily-chat',
          });
          const mergedOps: CoachMemoryOp[] = [
            ...detNonHeuristicOps,
            ...llmActionMemoryOps,
            ...(chatPantryRuntime.wasMutated()
              ? buildFuelPantryPluginMemoryOps(chatPantryRuntime.getPantry())
              : []),
          ];
          const mergedLegacyPatch: Partial<CoachMemoryProfile> = { ...detMem.legacyPatch };
          if (rawMemNote) {
            mergedLegacyPatch.customNotes = mergedLegacyPatch.customNotes
              ? `${mergedLegacyPatch.customNotes}；${rawMemNote}`.slice(0, 300)
              : rawMemNote;
          }
          const hasMemoryPatch = Object.keys(mergedLegacyPatch).length > 0;

          return {
            intent,
            reply,
            userReaction,
            mealLog,
            ...(amendLastMeal ? { amendLastMeal: true } : {}),
            micronutrientLogs: micronutrientLogsOut,
            saveCustomFood: saveCustomFoodOut,
            reminderOps: reminderOpsOut,
            dietaryAvoidances: dietaryAvoidancesOut,
            strengthLog: strengthLogOut,
            calendarOps: calendarOpsOut,
            ...(calendarOpsFromTools ? { calendarOpsFromTools: true } : {}),
            consultativeOnly: consultativeOnlyTurn,
            ...(restPeriodDeclared ? { restPeriodDeclared } : {}),
            ...(todayMinOverride !== null ? { todayMinOverride } : {}),
            recommendedWorkoutId: calendarOpsOut.length > 0 ? null : recommendedWorkoutId,
            recommendedTargetDay: calendarOpsOut.length > 0 ? null : recommendedTargetDay,
            recommendedTargetDate: calendarOpsOut.length > 0 ? null : recommendedTargetDate,
            ...(recommendedWorkoutSource === 'model_tool_pick'
              ? { recommendedWorkoutSource }
              : {}),
            ...(calendarRuntime.getQueriedDates().length > 0
              ? { calendarQueriedDates: calendarRuntime.getQueriedDates() }
              : {}),
            ...(calendarRuntime.getInvocations().length > 0
              ? { calendarToolCalls: calendarRuntime.getInvocations() }
              : {}),
            memoryNoteToAppend: rawMemNote || null,
            memoryPatch: hasMemoryPatch ? mergedLegacyPatch : null,
            memoryOps: mergedOps.length > 0 ? mergedOps : undefined,
            ...(chatPantryRuntime.wasMutated()
              ? { updatedFuelPantry: chatPantryRuntime.getPantry() }
              : {}),
            ...(chatPantryRuntime.getInvocations().length > 0
              ? { fuelPantryToolCalls: chatPantryRuntime.getInvocations() }
              : {}),
            live: true,
            model: rescued.mode === 'strict_json' ? res.model : `${res.model}+${rescued.mode}`,
          };
        }
      }
    } catch {
      // fall through to deterministic engine in server/index.ts
    }
  }

  return {
    intent: mealHint ? 'meal_log' : 'general_coach',
    reply: '',
    userReaction: null,
    mealLog: null,
    micronutrientLogs: [],
    saveCustomFood: null,
    reminderOps: [],
    dietaryAvoidances: [],
    strengthLog: null,
    calendarOps: [],
    recommendedWorkoutId: null,
    recommendedTargetDay: null,
    memoryNoteToAppend: null,
    memoryPatch: Object.keys(detMem.legacyPatch).length > 0 ? detMem.legacyPatch : null,
    memoryOps: detMem.ops.length > 0 ? detMem.ops : undefined,
    live: false,
    model: 'fallback-rule',
  };
}

