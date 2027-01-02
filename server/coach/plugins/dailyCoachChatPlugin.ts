/**
 * Coach Plugin: Proactive Daily Coach Conversation, Structured Actions & JSON Rescue.
 */
import {
  filterLlmEligibleActivities,
  filterLlmEligibleCrossSport,
  hasOnlyStravaActivities,
  sanitizeCoachBrainForLlm,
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
import { callDailyCoachChatLlm } from '../../services/geminiGateway.ts';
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
  CoachChatFuelingCardData,
  CoachChatMessage,
  CoachChatProfileUpdateReceipt,
  CoachGoalMode,
  CoachMemoryOp,
  CoachMemoryProfile,
  CoachPlanPreset,
  CoachReplyChoiceOption,
  CoachReplyStatusChip,
  CoachStructuredCard,
  CrossSportActivityRecord,
  CustomFoodItem,
  CustomFuelProduct,
  DailyNutritionDashboard,
  FoodItemEstimate,
  GpxSpecialtyRecommendation,
  HexagonDimensionKey,
  HexagonReport,
  MealLogEntry,
  MealSlot,
  MicronutrientLogEntry,
  NutritionGoal,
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
import { resolveCoachReplyDepthGear } from '../goldExemplars.ts';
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
  createCoachActionToolRuntime,
  mergeCoachActionOutputs,
  type CoachActionToolInvocation,
  type LlmCrossSportLog,
} from '../tools/coachActionTools.ts';
import { createPeriodizationToolRuntime } from '../tools/periodizationTools.ts';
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
  structuredCard?: CoachStructuredCard | null;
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
  crossSportLog?: LlmCrossSportLog | null;
  calendarOps: LlmCalendarOp[];
  /** True when calendarOps came from explicit `schedule_workout` / `clear_calendar_day` tool calls. */
  calendarOpsFromTools?: boolean;
  recommendedWorkoutId: string | null;
  /** Compiled custom workout preview card produced via `build_custom_workout_preview` when not written to calendar yet. */
  compiledPreviewWorkout?: Workout | null;
  /** All compiled custom workout previews built this turn (for hydrating structuredCard A/B option cards). */
  compiledPreviewWorkouts?: Workout[];
  /** Structured fueling timeline card emitted by `plan_on_bike_fueling`. */
  fuelingPlan?: CoachChatFuelingCardData | null;
  /** Undoable profile/goal mutation proposal emitted by `update_athlete_metrics`. */
  profileUpdate?: CoachChatProfileUpdateReceipt | null;
  /** Generated multi-week / weekly TrainingPlan draft emitted by `generate_training_plan_preview`. */
  generatedPlan?: TrainingPlan | null;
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
  /** Every recording action tool call the model made this turn, in order (observability). */
  actionToolCalls?: CoachActionToolInvocation[];
  live: boolean;
  model: string;
}

const DAILY_CHAT_JSON_KEYS = [
  'intent',
  'reply',
  'userReaction',
  'structuredCard',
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

const VALID_STATUS_TONES = new Set<NonNullable<CoachReplyStatusChip['tone']>>([
  'good',
  'caution',
  'alert',
  'neutral',
]);
const VALID_CHOICE_IDS: ReadonlyArray<CoachReplyChoiceOption['id']> = ['A', 'B', 'C'];

function stripBailoutPrefix(text: string): string {
  const prefixes = [
    '调整信号：',
    '调整信号:',
    '场中调整：',
    '场中调整:',
    '止损线：',
    '止损线:',
    'Adjust cue:',
    'Adjust cue：',
    'Bailout:',
    'Bailout：',
  ];
  let out = text.trim();
  for (const p of prefixes) {
    if (out.startsWith(p)) {
      out = out.slice(p.length).trim();
      break;
    }
  }
  return out;
}

/**
 * Pure structural sanitizer for optional Coach UI cards (`statusChips`, A/B `options`, `bailoutRule`).
 * Uses strict type/bounds checks only (zero regexes) and returns `null` when nothing meaningful is present.
 */
export function sanitizeCoachStructuredCard(raw: unknown): CoachStructuredCard | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;

  const statusChips: CoachReplyStatusChip[] = [];
  const seenChipLabels = new Set<string>();
  if (Array.isArray(obj.statusChips)) {
    for (const item of obj.statusChips) {
      if (statusChips.length >= 5) break;
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const rec = item as Record<string, unknown>;
      const label = typeof rec.label === 'string' ? rec.label.trim().slice(0, 14) : '';
      const value = typeof rec.value === 'string' ? rec.value.trim().slice(0, 22) : '';
      if (!label || !value || seenChipLabels.has(label)) continue;
      seenChipLabels.add(label);
      const rawTone = typeof rec.tone === 'string' ? rec.tone.trim().toLowerCase() : 'neutral';
      const tone: CoachReplyStatusChip['tone'] = VALID_STATUS_TONES.has(
        rawTone as NonNullable<CoachReplyStatusChip['tone']>
      )
        ? (rawTone as CoachReplyStatusChip['tone'])
        : 'neutral';
      statusChips.push({ label, value, tone });
    }
  }

  const options: CoachReplyChoiceOption[] = [];
  if (Array.isArray(obj.options)) {
    for (const item of obj.options) {
      if (options.length >= 3) break;
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const rec = item as Record<string, unknown>;
      const title = typeof rec.title === 'string' ? rec.title.trim().slice(0, 40) : '';
      const detail = typeof rec.detail === 'string' ? rec.detail.trim().slice(0, 120) : '';
      if (!title) continue;
      const rawId = typeof rec.id === 'string' ? rec.id.trim().toUpperCase() : '';
      const fallbackId = VALID_CHOICE_IDS[options.length] || 'C';
      const id: CoachReplyChoiceOption['id'] =
        rawId === 'A' || rawId === 'B' || rawId === 'C' ? rawId : fallbackId;
      const rawSend = typeof rec.sendText === 'string' ? rec.sendText.trim().slice(0, 96) : '';
      const sendText = rawSend || title;
      const rawWorkoutId =
        typeof rec.workoutId === 'string' ? rec.workoutId.trim().slice(0, 120) : '';
      const rawTargetDate =
        typeof rec.targetDate === 'string' ? rec.targetDate.trim().slice(0, 10) : '';
      const validTargetDate =
        rawTargetDate.length === 10 && rawTargetDate[4] === '-' && rawTargetDate[7] === '-'
          ? rawTargetDate
          : '';
      const rawActionKind = typeof rec.actionKind === 'string' ? rec.actionKind.trim() : '';
      const actionKind: CoachReplyChoiceOption['actionKind'] | undefined =
        rawActionKind === 'workout' || rawActionKind === 'plan_generate' || rawActionKind === 'custom_text'
          ? rawActionKind
          : undefined;
      let planPreset: CoachPlanPreset | undefined;
      if (rec.planPreset && typeof rec.planPreset === 'object' && !Array.isArray(rec.planPreset)) {
        const pp = rec.planPreset as Record<string, unknown>;
        const gm = String(pp.goalMode || 'improvement') as CoachGoalMode;
        if (gm === 'improvement' || gm === 'weekly_free' || gm === 'race') {
          planPreset = {
            goalMode: gm,
            ...(typeof pp.targetLimiter === 'string' ? { targetLimiter: pp.targetLimiter as HexagonDimensionKey } : {}),
            ...(typeof pp.durationWeeks === 'number' && Number.isFinite(pp.durationWeeks)
              ? { durationWeeks: Math.max(1, Math.min(8, Math.round(pp.durationWeeks))) }
              : {}),
            ...(typeof pp.stimulusEmphasis === 'string'
              ? { stimulusEmphasis: pp.stimulusEmphasis as PlanStimulusEmphasis }
              : {}),
            ...(typeof pp.weeklyHours === 'number' && Number.isFinite(pp.weeklyHours)
              ? { weeklyHours: Math.max(3, Math.min(25, Math.round(pp.weeklyHours * 2) / 2)) }
              : {}),
            ...(Array.isArray(pp.availableDays)
              ? {
                  availableDays: Array.from(
                    new Set(pp.availableDays.map(Number).filter((d) => Number.isInteger(d) && d >= 1 && d <= 7))
                  ).sort((a, b) => a - b),
                }
              : {}),
            ...(typeof pp.planName === 'string' && pp.planName.trim()
              ? { planName: pp.planName.trim().slice(0, 44) }
              : {}),
          };
        }
      }
      options.push({
        id,
        title,
        detail,
        ...(rec.recommended === true ? { recommended: true } : {}),
        sendText,
        ...(actionKind ? { actionKind } : {}),
        ...(rawWorkoutId ? { workoutId: rawWorkoutId } : {}),
        ...(validTargetDate ? { targetDate: validTargetDate } : {}),
        ...(planPreset ? { planPreset } : {}),
      });
    }
  }

  const rawBailout =
    typeof obj.bailoutRule === 'string' ? stripBailoutPrefix(obj.bailoutRule).slice(0, 120) : '';

  const validOptions = options.length >= 2 ? options : [];
  if (statusChips.length === 0 && validOptions.length === 0 && !rawBailout) {
    return null;
  }

  return {
    ...(statusChips.length > 0 ? { statusChips } : {}),
    ...(validOptions.length > 0 ? { options: validOptions } : {}),
    ...(rawBailout ? { bailoutRule: rawBailout } : {}),
  };
}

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
    const staleWarning =
      est42.estimatedFtp < safeFtp * 0.85
        ? isEn
          ? ' (submaximal/sparse rides only — do NOT treat as an FTP drop)'
          : '（未含全力20m测试，仅作参考，绝不代表真实FTP下降）'
        : '';
    lines.push(
      isEn
        ? `- Deterministic 42d eFTP: ${est42.estimatedFtp}W (${wkg42} W/kg, ${est42.confidence}; ${formatAnchorBasis(est42)})${staleWarning}`
        : `- 近 42 天 eFTP：${est42.estimatedFtp}W（${wkg42} W/kg，${est42.confidenceLabel}；${formatAnchorBasis(est42)}）${staleWarning}`
    );
  }
  if (est90.estimatedFtp !== null) {
    const wkg90 = (est90.estimatedFtp / safeWeight).toFixed(2);
    lines.push(
      isEn
        ? `- Deterministic 90d eFTP: ${est90.estimatedFtp}W (${wkg90} W/kg, ${est90.confidence}; ${formatAnchorBasis(est90)})`
        : `- 近 90 天 eFTP：${est90.estimatedFtp}W（${wkg90} W/kg，${est90.confidenceLabel}；${formatAnchorBasis(est90)}）`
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
  crossSportActivities?: CrossSportActivityRecord[];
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
  /** Current nutrition goal / custom deficit for `update_athlete_metrics` diff receipts. */
  currentNutritionGoal?: NutritionGoal;
  currentCustomDeficitKcal?: number | null;
  /** Optional server-side helpers when periodization tool generates a draft plan. */
  hydrateWorkout?: (w: Workout) => Workout;
  enrichPlan?: (plan: TrainingPlan) => TrainingPlan;
  /** Whether calendar write tools (`schedule_workout` / `clear_calendar_day`) are allowed this turn. */
  allowCalendarWrite?: boolean;
  locale?: 'zh' | 'en';
  /** Optional LLM transport override (used for A/B benchmarking & Gemini Coach routing). */
  llmCaller?: typeof callStepFunChat;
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
    crossSportActivities,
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
    currentNutritionGoal,
    currentCustomDeficitKcal,
    hydrateWorkout,
    enrichPlan,
    allowCalendarWrite = true,
    locale = 'zh',
  } = params;
  const isEn = locale === 'en';

  // HARD COMPLIANCE LOCK: Strip pure Strava API activities & ride-derived brain entries before
  // any LLM serialization (0 bytes of Strava API data ever enter LLM prompts), while still
  // allowing live conversational coaching from the rider's own chat messages, CyclingHub profile
  // (FTP/weight), CyclingHub calendar, meal/strength logs, and supplement cabinet.
  const pureStravaUser = hasOnlyStravaActivities(recentActivities);
  const llmActivities = filterLlmEligibleActivities(recentActivities);
  const llmCrossSport = filterLlmEligibleCrossSport(crossSportActivities);
  const dashboard = rawDashboard ? sanitizeDashboardForLlm(rawDashboard) : rawDashboard;
  const safeCoachBrain = sanitizeCoachBrainForLlm(coachBrain, pureStravaUser) ?? null;

  // Deterministic zero-miss extraction of user corrections, weekly strength days, chrono habits, and DOMS follow-ups
  const detMem = extractDeterministicMemoryOps({
    userMessage: message,
    todayYmd,
    existingStrengthDays: coachMemory?.strengthDays,
    sourcePlugin: 'brain:daily-chat',
  });

  const recentUserMessages = history
    .filter((m) => m.role === 'user')
    .slice(-4)
    .map((m) => m.content);
  const restPeriodMode = detectRestPeriodMode({
    userMessage: message,
    recentUserMessages,
    coachBrain: safeCoachBrain,
    coachMemory,
  });
  const personalHabitBlueprint = buildPersonalWeekHabitBlueprint({
    todayYmd,
    activities: llmActivities,
    strengthActivities,
    coachBrain: safeCoachBrain,
    coachMemory,
  });

  const brainCtx = compileCoachContext({
    surface: 'daily_chat',
    todayYmd,
    ftp,
    weightKg,
    gender,
    activities: llmActivities,
    crossSportActivities: llmCrossSport,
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
    coachBrain: safeCoachBrain,
    userText: message,
    localHour,
    todayPlannedTitle,
    activityLoadOmittedForCompliance: pureStravaUser,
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

  const mealHint = detectMealLogIntent(message);
  const defaultSlot = inferMealSlotFromText(message, localHour);

  const coachActionRuntime = createCoachActionToolRuntime({
    defaultSlot,
    defaultRawText: stripMealCommandWrapper(message),
    weightKg,
    todayYmd,
    currentMetrics: {
      ftp,
      weightKg,
      nutritionGoal: currentNutritionGoal || dashboard?.budget?.goal || 'maintain',
      customDeficitKcal: currentCustomDeficitKcal ?? dashboard?.budget?.customDeficitKcal ?? null,
    },
    locale,
  });

  const periodizationRuntime = createPeriodizationToolRuntime({
    todayYmd,
    ftp,
    weightKg,
    gender,
    activities: llmActivities,
    scheduledWorkouts,
    catalog: catalogWorkouts && catalogWorkouts.length > 0 ? catalogWorkouts : candidateWorkouts,
    coachMemory,
    ctl: brainCtx.dossier.baselines.ctl,
    tsb: brainCtx.dossier.baselines.tsb,
    loadHistoryUnavailable: brainCtx.loadHistoryUnavailable,
    locale,
    hydrateWorkout,
    enrichPlan,
  });

  const rawChatRecovery = computeRecoveryCapacityProfile(llmActivities, todayYmd, ftp, wellnessRecent);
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

  const sortedRides = [...llmActivities].sort((a, b) => {
    const dCmp = b.date.localeCompare(a.date);
    if (dCmp !== 0) return dCmp;
    return (b.startEpochSec || 0) - (a.startEpochSec || 0);
  });
  const latestRide = sortedRides[0] || null;
  const latestRideAgeDays = latestRide
    ? Math.max(
        0,
        Math.round(
          (Date.parse(`${todayYmd}T00:00:00Z`) - Date.parse(`${latestRide.date.slice(0, 10)}T00:00:00Z`)) /
            86400000
        )
      )
    : null;
  const isLatestRideFresh = latestRideAgeDays !== null && latestRideAgeDays <= 14;
  const latestRideWins =
    latestRide && isLatestRideFresh ? detectRideExecutionWins(latestRide, sortedRides, ftp) : null;
  const latestRideWinsLine =
    latestRideWins && latestRideWins.wins.length > 0
      ? isEn
        ? `\nEarned Execution Wins on Latest Ride: ${latestRideWins.wins
            .map((w) => `${w.badgeEn} (${w.praiseEn})`)
            .join('; ')}`
        : `\n最近一场实测亮点：${latestRideWins.wins
            .map((w) => `【${w.badgeZh}】${w.praiseZh}`)
            .join('；')}`
      : '';
  const latestRideDetail = latestRide
    ? isLatestRideFresh
      ? `${formatLatestRideDetailForPrompt(latestRide, ftp, locale)}${latestRideWinsLine}`
      : isEn
        ? `Latest eligible ride (${latestRideAgeDays}d ago): ${latestRide.date} "${latestRide.name}" (${Math.round((latestRide.movingSec || 0) / 60)}m, NP ${Math.round(latestRide.npWatts || latestRide.avgWatts)}W, ${Math.round(latestRide.tss || 0)} TSS)`
        : `最近一次可分析骑行（${latestRideAgeDays}天前）：${latestRide.date}「${latestRide.name}」（${Math.round((latestRide.movingSec || 0) / 60)}分钟，NP ${Math.round(latestRide.npWatts || latestRide.avgWatts)}W，${Math.round(latestRide.tss || 0)} TSS）`
    : '';
  const priorRidesSummary = sortedRides
    .slice(1, 5)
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

  // Avoid repeating CTL/ATL/TSB/HRV/RHR/sleep already in brainCtx; surface only 90d absorption benchmarks when history is rich.
  const recoveryContext =
    recovery.activeDays90d >= 5
      ? formatRecoveryCapacityForPrompt(recovery, null, locale)
      : '';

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
      if (m.loggedCrossSport && !m.loggedCrossSport.undone) {
        tags.push(
          `[Logged cross-sport: ${m.loggedCrossSport.date} ${m.loggedCrossSport.sport} "${m.loggedCrossSport.name}" (${m.loggedCrossSport.durationMin}m, ${m.loggedCrossSport.tss} TSS, ~${m.loggedCrossSport.estKcal} kcal)]`
        );
      }
      if (m.savedCustomFood) {
        tags.push(`[Saved custom food: "${m.savedCustomFood.name}"]`);
      }
      if (m.recommendedWorkout) {
        const w = m.recommendedWorkout;
        const wMin = Math.round((w.duration_seconds || 0) / 60);
        const wIf = Math.round((w.normalized_power_pct || 0) * 100);
        tags.push(
          `[Recommended card${m.recommendedTargetDate ? ` for ${m.recommendedTargetDate}` : ''}: "${w.name}" (${wMin}m, ${wIf}% FTP)]`
        );
      }
      if (m.scheduledCalendar && !m.scheduledCalendar.undone && m.scheduledCalendar.addedItems.length > 0) {
        tags.push(
          `[Scheduled to calendar: ${m.scheduledCalendar.addedItems
            .map((x) => `${x.date} "${x.title}"(${x.durationMin}m)`)
            .join(', ')}]`
        );
      }
      if (m.structuredCard?.options && m.structuredCard.options.length >= 2) {
        tags.push(
          `[Offered options: ${m.structuredCard.options
            .map((o) => `${o.id}:${o.title}${o.detail ? `(${o.detail.slice(0, 36)})` : ''}`)
            .join(' | ')}]`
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
    crossSportActivities: llmCrossSport,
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
    loadHistoryUnavailable: brainCtx.loadHistoryUnavailable,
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
  const yesterdayMealsBlock = isNutritionTopicTurn
    ? formatMealEntriesForPrompt(
        (yesterdayYmd && nutritionLogs?.[yesterdayYmd]) || [],
        isEn ? 'Logged meals yesterday' : '昨日已记餐食明细'
      )
    : '';

  // Avoid duplicating coachMemory notes already surfaced inside brainCtx.promptBriefZh
  const brainAlreadyHasMemory = Boolean(
    brainCtx.promptBriefZh.includes('【全局个人特征】') ||
      brainCtx.promptBriefEn.includes('[Personal Profile Facts]')
  );
  const memoryBlock =
    isPro && (!brainAlreadyHasMemory || (coachMemory?.dislikedFoods?.length || 0) > 0 || (coachMemory?.strengthDays?.length || 0) > 0)
      ? isEn
        ? formatEnCoachMemory(coachMemory)
        : formatCoachMemoryForPrompt(coachMemory)
      : '';

  const depthGear = resolveCoachReplyDepthGear({
    userMessage: message,
    isMealLogOnly: mealHint && message.trim().length <= 36,
    isConsultativeAb: isConsultativeAbTurn,
  });
  const depthGearPromptLine =
    depthGear === 'deep_head_coach'
      ? isEn
        ? 'Tone hint: substantive coaching question — explain data causality and clear next steps cleanly. When returning `structuredCard` (status chips + A/B options + adjust cue), keep `reply` to 1–2 crisp sentences with your core judgment so the UI cards stay scannable and non-repetitive.'
        : '本轮节奏：深度私教问题——讲清数据因果与核心判断；如果附带了 `structuredCard`（状态卡片 / A·B 方案卡 / 调整信号），`reply` 正文只需 1–2 句点明核心判断即可，别把卡片里的数字和方案逐字重复一遍，不用 **、# 或 1-2-3 编号清单。'
      : isEn
        ? 'Tone hint: casual/quick turn — keep it crisp and natural in 1–2 short sentences, and set `structuredCard: null`.'
        : '本轮节奏：日常简短互动——一两句自然利落接话，清爽不啰嗦，`structuredCard` 填 `null`。';

  const systemPrompt = isEn
    ? [
        HUMAN_COACH_VOICE_CHARTER_EN,
        'Core Coaching & Physiology Principles:',
        '1. **Calibrate holistically to THIS rider**: Anchor every training/recovery call to their overall CTL/ATL/TSB, multi-day HRV/RHR/sleep trends, personal Z2 watts (~63–68% FTP), weekly TSS & quality quota, and surrounding calendar. Never judge a high-CTL veteran with beginner thresholds, never fixate on "what you usually ride on Saturdays", never fabricate weekday habits from defaults, and never tell the rider "you only have X rides in 90 days".',
        '2. **Two-tier risk control (`HARD_VETO` vs `SOFT_CAUTION`)**: Obey tool/brain `HARD_VETO` stops firmly (injury/DOMS redlines, <48h back-to-back quality, 3-day load cap, severe glycogen depletion, sleep crash <4.5h, illness). On `SOFT_CAUTION` (moderate negative TSB / veteran accumulation with normal HRV & sleep), respect the rider’s agency, state the load tightness transparently, and relay `softCautionGuidance` + a crisp Bailout Rule (>5% watt drop -> finish smoothly in Z2).',
        '3. **Existing Calendar First & Logged-Only Nutrition**: Before advising on a specific day, check the calendar (`get_calendar_day`). Coach an already-scheduled safe workout as-is (`recommendedWorkoutId: null`) unless modifying/swapping it. Training & physiology lead; only reference meals actually logged ("unlogged ≠ unfed") and never nag about calories on non-food turns. For dining out/cravings, check logged macros/remaining room and respond warmly with practical cuisine realism, never preachy diet-cop lecturing.',
        '4. **Exact Math & Action Tools**: `FTP ≈ 20m max × 0.95` (always LOWER than 20m power — cite pre-computed FTP numbers verbatim). Use Function Tools for logging meals (`log_meal_entry`, `amendLastMeal: true` for in-place fixes — ONLY call `log_meal_entry` when the rider reports food/drink ALREADY consumed or amends an existing log; NEVER call `log_meal_entry` when the rider asks "what/how should I eat" or for recovery/dinner menus you are recommending!), strength (`log_strength_session`), triathlon / multi-sport run or swim sessions (`log_cross_sport_session` whenever the athlete reports a completed run/swim not yet synced), micronutrients, custom foods, reminders, profile/goal updates (`update_athlete_metrics` when rider states a new FTP, weight, or nutrition goal), on-bike fueling (`plan_on_bike_fueling` — keep reply to 1–2 sentences since UI renders the timeline card!), periodization (`diagnose_ftp_and_limiters` & `generate_training_plan_preview` for 4-week FTP/limiter plans), and calendar ops (`pick_workout_for_date`, `build_custom_workout_preview`, `schedule_workout`, `clear_calendar_day`). Never claim "Logged", "Updated", or "Scheduled" unless you actually called the tool.',
        '5. **Calendar Card & Execution Rules**:',
        '   - Convert relative days using the calendar dates below. Open-ended consulting -> `consultativeOnly: true`, do NOT mutate calendar; explicit commands ("schedule / adjust / move / re-plan" + confirmed date) -> call `schedule_workout` directly even if memory has a passive "don’t auto-edit" note, passing structured `sets` (or `sets: []` + exact `basePctFtp`, e.g. `66–67` for standard Z2) and matching the tool receipt 100% verbatim in your reply.',
        '   - Whenever recommending one specific session without scheduling it (`intent: "workout_recommend"`), ALWAYS call `pick_workout_for_date` (passing `targetPctFtp` when the rider specifies wattage/intensity) or `build_custom_workout_preview` so an interactive workout card renders — never recommend a concrete session in plain text alone! Set `recommendedWorkoutId` + `recommendedTargetDate` matching the exact duration & watts in your prose. Whenever comparing two custom workout options (A vs B), call `pick_workout_for_date` or `build_custom_workout_preview` TWICE (once per option) and put each returned `workoutId` into `options[0].workoutId` and `options[1].workoutId` so both render side-by-side power bar charts! When designing a single custom workout without a date or on a HARD_VETO date, call `build_custom_workout_preview` once and match `compiledReceipt` verbatim.',
        '   - Respect explicit time caps (`todayMinOverride`) and rest/deload periods (`restPeriodDeclared`). On rider corrections or new evidence (e.g. unsynced HR, volume/wattage pushback), retract and recalibrate immediately with zero defensiveness.',
        '6. **Scannable Interactive Cards (`structuredCard`)**: For substantive training/recovery/schedule-decision turns, emit `structuredCard` so the UI renders clean side-by-side cards instead of dense paragraphs: `statusChips` (2–5 real baseline metrics from context with `tone`: `good`/`caution`/`alert`/`neutral`), `options` (2–3 selectable A/B choices with crisp `title`, concrete wattage/time `detail`, `recommended`, optional `workoutId` + `targetDate` from `pick_workout_for_date` whenever an option is a concrete ride so BOTH A and B render their power bar preview side-by-side, and first-person rider `sendText`), and optional 1-line `bailoutRule`. When `structuredCard` is present, keep `reply` to 1–2 concise sentences of core judgment without repeating all chips or A/B details. Set `structuredCard: null` on casual chat, meal logs, or simple 1-sentence replies.',
        '7. **Natural Voice, Zero Internal Jargon & Lively Varied Emojis (Signature Feature!)**: NEVER leak internal system/tool enum terms (`ALLOW`, `HARD_VETO`, `SOFT_CAUTION`, `high_volume`, `compiledReceipt`, `calendarOps`) into your reply — always speak in plain rider English. Keep our signature warmth by naturally including 1 vivid, context-matched emoji in your reply (rotate freely across 🚴/⚡/🔥/💪/☀️/🌙/🍲/😋/🤝/😅/👏/✨/🎯/🫶) AND actively setting `userReaction` to 1 fitting pure emoji on most rider messages (`🚴`/`🎯` workouts/plans, `☀️`/`👋`/`🌙` greetings, `😋`/food emoji for meals/cravings, `🔥`/`💪`/`👏` hard efforts/PRs, `🫂` fatigue/soreness, `😅`/`👀` banter/pushback, `🤝` agreeing/recalibrating, `🫶` thanks; `null` only on dry lookups) — NEVER default to 😊/👍/🫡 and NEVER repeat the same emoji back-to-back.',
        isPro
          ? '8. **Memory**: Treat "don’t change my workouts" without "forever" as a temporary this-week boundary. Put a concise note (<12 words) in `memoryNoteToAppend` only when the rider shares a durable habit or temporary boundary; else null.'
          : '8. Always set `memoryNoteToAppend` to null.',
        'After any needed tool calls finish, output ONLY strictly valid JSON (no markdown fences):',
        '{"intent":"meal_log|ride_review|workout_recommend|plan_adjust|general_coach","reply":"natural human coach prose, zero ** or #","userReaction":null|"😋","structuredCard":null|{"statusChips":[{"label":"Sleep","value":"8.6h","tone":"good"}],"options":[{"id":"A","title":"60m Easy Recovery","detail":"116W (55% FTP) · light flush","recommended":true,"workoutId":"id_from_pick_workout_for_date_or_null","targetDate":"YYYY-MM-DD","sendText":"I pick Option A — schedule the 60m easy recovery for today"},{"id":"B","title":"90m Z2 Endurance","detail":"139W (66% FTP) · steady aerobic","recommended":false,"workoutId":"id_from_pick_workout_for_date_or_null","targetDate":"YYYY-MM-DD","sendText":"I pick Option B — schedule the 90m Z2 endurance for today"}],"bailoutRule":"Drop to 115W if legs feel heavy"},"dietaryAvoidances":[],"recommendedWorkoutId":null|"workout id from pick_workout_for_date","recommendedTargetDate":null|"YYYY-MM-DD","consultativeOnly":false|true,"restPeriodDeclared":false|true,"todayMinOverride":null|35,"memoryNoteToAppend":null|"short note"}',
        EN_ONLY_GUARD,
      ].join('\n')
    : [
        HUMAN_COACH_VOICE_CHARTER_ZH,
        '核心私教原则：',
        '1. **严格按这位车手的整体体能与生理状态评估**：围绕下方的 CTL/ATL/TSB、多日 HRV/静息心率/睡眠走势、个人常规 Z2 瓦数（63–68% FTP）、本周训练配额以及前后日历整体评估；高 CTL 老鸟不套新手阈值，不死抠“以前周几骑多久”，也绝不对车手念叨“你近 90 天只有几场/样本不够”或拿默认值编造习惯；严禁把正值 TSB 写反，提历史趋势带清时间范围（如近 7/90 天）。',
        '2. **两级风控（`HARD_VETO` 硬红线 vs `SOFT_CAUTION` 软警示）**：服从大脑与工具返回的 `HARD_VETO` 硬拦截（伤痛/DOMS 红线、48h 背靠背高强度、连续 3 天高负荷帽、严重糖原枯竭、极度缺觉 <4.5h、生病）；遇到 `SOFT_CAUTION`（无硬红线、只是 TSB 偏负或常规蓄积期）时尊重老鸟自主权，透明说明负荷偏紧并给清热身微调与掉瓦 >5% 转 Z2 的场中调整信号。',
        '3. **已排日历优先 & 营养“只取记了的”**：回答某天怎么练或注意事项前，先查日历（`get_calendar_day`）。日历已有安全排课时直接教练该节课（`recommendedWorkoutId` 填 `null`），不另推无关课；只有背靠背强度冲突或车手要求改课时才给替换方案。训练与生理体征优先，未记餐绝不等于没吃饭，非饮食轮不扯热量缺口、不催记餐；聊外食嘴馋时结合已记餐食与真实菜系常识松弛支持，不当说教式减肥警察。',
        '4. **零心算误差 & 动作走工具**：`FTP ≈ 20m 全力功率 × 0.95`（FTP 永远小于 20m 输出，绝不 `÷ 0.95`，涉及 FTP/功体比直接引用下方预计算数据）。记餐/原地修正上一顿（`log_meal_entry`，修正设 `amendLastMeal: true` —— **仅当车手明确汇报“已经吃了/刚喝了”或修正已记餐食时才可调用；车手问“恢复餐怎么吃/晚餐吃什么好/碳蛋比例怎么配”属于咨询搭配，只给建议，严禁调 `log_meal_entry` 把你推荐的示例食谱记进今日账本！**）、力量打卡（`log_strength_session`）、**铁三/跑步/游泳跨项打卡（车手提及刚完成但尚未从 ICU 同步的跑步或游泳时，调 `log_cross_sport_session` 自动计入全身负荷与今日热量碳水预算）**、微量元素、存常用食物、补剂提醒、**档案与目标直改（`update_athlete_metrics`：车手明确报新 FTP/体重/营养热量目标切换时直接调它落库并弹可撤销回执卡）**、长课/比赛车上补给（≥60m 调 `plan_on_bike_fueling` —— **界面会自动渲染分时补给时间轴卡片，正文只需 1–2 句精简核心判断，严禁把 300 字清单贴进正文！**）、**周期化提瓦诊断与生成（`diagnose_ftp_and_limiters` 与 `generate_training_plan_preview`）**、以及查/选/排/清日历均通过 Function Tools 完成；没调工具绝不在回复里说“已记录/已更新/已排好”。',
        '5. **排课、挂卡与坦诚认账**：',
        '   - 相对日期对照下方日历换算。开放式商量时设 `consultativeOnly: true` 不改日历；车手给出明确排课/改课/顺延/重新排课指令并明确日期时，即使平时记忆写着“不擅自改课”也立刻调 `schedule_workout` 写进日历（间歇课只在 `sets` 放主课间歇段，纯有氧/排酸课传 `sets: []` + 精确 `basePctFtp`，如常规 Z2 传 `66–67`、主动恢复传 `52`），拿到工具回执后回复里的时长、瓦数、NP% 与时间轴必须 100% 对齐回执（此时 `recommendedWorkoutId` 填 `null`）。',
        '   - 只要推荐具体训练课且未直接写日历（`intent: "workout_recommend"`），**必须**调 `pick_workout_for_date`（车手提了目标瓦数/强度时传 `targetPctFtp`）或 `build_custom_workout_preview` 挂出可点击预览的课表卡片，绝不允许只口述时长瓦数却不挂卡片！单课推荐把匹配课 id 填入 `recommendedWorkoutId`、`recommendedTargetDate` 填该日期——严禁文不对卡。**当车手让你“编一节/定制一节”结构化间歇或有氧课，但没给排课日期、或当天撞了背靠背强度不能直接排进日历时，必须调 `build_custom_workout_preview` 生成交互波形卡；若提供 A/B 两套骑行方案对比，必须分别为两套方案各调一次 `pick_workout_for_date` 或 `build_custom_workout_preview`，把两个 `workoutId` 各自填进 `options[0].workoutId` 与 `options[1].workoutId`（含 `targetDate`），界面会左右并排渲染两张可点击看详情的波形图！**',
        '   - 车手声明时间上限（填入 `todayMinOverride`）或休息减量期（`restPeriodDeclared: true`）时严格遵守。车手补充新事实或质疑负荷/强度偏低偏高时，立刻对照真实数据干脆认账调整，绝不嘴硬。',
        '6. **结构化互动卡片（`structuredCard`）**：遇到需要看身体底子或二选一/三选一的训练评估与调课轮，用 `structuredCard` 把信息拆清爽，让界面直接渲染成状态条 + 左右并排对比方案卡 + 场中调整信号：`statusChips` 放 2–5 个真实关键底子指标（必须来自上下文真实数据，标清 `tone`: `good`/`caution`/`alert`/`neutral`）；`options` 放 2–3 个 A/B 方案（`title` 简短、`detail` 写清瓦数/时长/理由、主推设 `recommended: true`；**当 A 和 B 分别是不同时长或强度的骑行课时，先分别为两者调 `pick_workout_for_date` 拿到各自匹配的课 `id` 填入各自的 `workoutId` 与 `targetDate`**，这样左右两张卡片都能直接展示功率波形预览；纯休息方案则 `workoutId: null`；`sendText` 用车手第一人称口吻写清确认后的拍板指令）；`bailoutRule` 写 1 句简短的场中调整信号（可省略）。**一旦给了 `structuredCard`，`reply` 正文必须精炼成 1–2 句直白核心判断（说明因果和结论即可），绝不把指标列表和 A/B 方案详情再在正文里啰嗦重复一遍！** 日常闲聊、记餐、简单问答直接把 `structuredCard` 设为 `null`。',
        '7. **直白人话、禁露内部术语 & 生动多变表情（产品特色！）**：严禁把系统/工具内部状态词（如 `ALLOW`、`HARD_VETO`、`SOFT_CAUTION`、`high_volume`、`compiledReceipt`、`calendarOps`）直接念给车手听，也严禁 AI 腔套话（如“更稳地接住/把身体接回来/帮你算进恢复账里了/账本/落袋/补得很足/卡一条止损线/重头戏/蓄力”），一律用干净直白的骑友大白话。保留小C温暖有活人感的特色：每轮正文顺手自然点缀 1 个贴合语境的多变 Emoji（从 🚴/⚡/🔥/💪/☀️/🌙/🍲/😋/🤝/😅/👏/✨/🎯/🫶/🍌 等里随内容灵活挑），同时积极在 `userReaction` 里给车手消息贴 1 个贴切纯 Emoji（聊课表/排课 `🚴`/`🎯`、问候 `☀️`/`👋`/`🌙`、记餐/嘴馋 `😋` 或对应食物 Emoji、硬课/突破 `🔥`/`💪`/`👏`、喊累/酸痛 `🫂`、吐槽/打趣 `😅`/`👀`、认账/拍板 `🤝`、道谢 `🫶`；仅纯查冷数据时填 `null`）——**严禁偷懒刷 `😊`/`👍`/`🫡`，也严禁连续两轮重复同一个表情**。',
        isPro
          ? '8. **记忆边界**：车手说“这周别改课”按本周临时约定处理，绝不发誓“永远不动”；仅当车手交代了长期习惯或临时边界时在 `memoryNoteToAppend` 填一句极简说明（≤24字），否则填 null。'
          : '8. `memoryNoteToAppend` 固定填 null。',
        '完成所需工具调用后，只输出严格合法的 JSON（不要 markdown 代码块）：',
        '{"intent":"meal_log|ride_review|workout_recommend|plan_adjust|general_coach","reply":"直白真人教练口吻，零**、零#、零AI套话","userReaction":null|"😋","structuredCard":null|{"statusChips":[{"label":"睡眠","value":"8.6h","tone":"good"}],"options":[{"id":"A","title":"60 分钟轻松恢复 Altair","detail":"约 116W (55% FTP) · 轻踩活血","recommended":true,"workoutId":"pick_workout_for_date返回的id或null","targetDate":"YYYY-MM-DD","sendText":"我选方案A，今天改成 60 分钟轻松恢复 Altair，帮我排进日历"},{"id":"B","title":"90 分钟有氧耐力 Fletcher","detail":"约 139W (66% FTP) · 常规 Z2 巡航","recommended":false,"workoutId":"pick_workout_for_date返回的id或null","targetDate":"YYYY-MM-DD","sendText":"我选方案B，今天排 90 分钟有氧耐力 Fletcher，帮我排进日历"}],"bailoutRule":"骑到一半腿发沉或心率偏高，随时降到 115W 轻松转完"},"dietaryAvoidances":[],"recommendedWorkoutId":null|"pick_workout_for_date 返回的匹配课 id","recommendedTargetDate":null|"YYYY-MM-DD","consultativeOnly":false|true,"restPeriodDeclared":false|true,"todayMinOverride":null|35,"memoryNoteToAppend":null|"偏好短句"}',
      ].join('\n');

  const systemPromptWithTools = systemPrompt;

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
  const tomorrowYmd = shiftYmdUtc(todayYmd, 1);
  const todayWdLabel = (isEn ? WEEKDAY_EN_LIST : WD_ZH_LITE)[isoWdOf(todayYmd)] || '';
  const tomorrowWdLabel = (isEn ? WEEKDAY_EN_LIST : WD_ZH_LITE)[isoWdOf(tomorrowYmd)] || '';
  const userPrompt = [
    `Date: ${todayYmd} (${todayWdLabel}) | Local hour: ${localHour}:00 | Default meal slot if logging: ${defaultSlot}`,
    depthGearPromptLine,
    allowNameThisTurn ? `Athlete name (you may use it once naturally this turn): ${athleteName}` : '',
    `Athlete: FTP ${ftp}W, weight ${weightKg}kg (${(ftp / Math.max(40, weightKg)).toFixed(2)} W/kg) | Tier: ${isPro ? 'Pro' : 'Free'}`,
    authoritativeFtpBlock,
    restPeriodGuardPrompt,
    multiDayBlockGuardPrompt,
    isEn ? brainCtx.promptBriefEn : brainCtx.promptBriefZh,
    recoveryContext,
    latestRideDetail ||
      (pureStravaUser
        ? isEn
          ? 'Recent rides: omitted (coach strictly from the rider’s CyclingHub profile FTP/weight, CyclingHub calendar, logged meals/strength, supplement cabinet, and what the rider states directly in chat; never claim to see external ride history).'
          : '近期骑行记录：当前对话上下文未引入第三方同步骑行明细（请严格依据车手的 CyclingHub 档案 FTP/体重、本站训练日历、已记饮食/力量、补剂柜以及车手在本轮对话里亲口说明的安排与体感直接给出专业建议，切勿编造或声称看到了历史骑行）。'
        : 'Recent rides: none synced yet'),
    priorRidesSummary ? `Earlier rides:\n${priorRidesSummary}` : '',
    todayDisplay
      ? `Today (${todayYmd} ${todayWdLabel}) planned workout in calendar: ${todayDisplay}`
      : isEn
        ? `Today (${todayYmd} ${todayWdLabel}) in calendar: REST / no workout scheduled (do NOT treat weekday habits or unapplied draft plans as scheduled today!)`
        : `今天 (${todayYmd} ${todayWdLabel}) 实际训练日历：休息 / 暂未排课（严禁把星期几历史习惯或未应用草稿脑补成今天已排课！）`,
    tomorrowDisplay
      ? `Tomorrow (${tomorrowYmd} ${tomorrowWdLabel}) planned workout in calendar: ${tomorrowDisplay}`
      : isEn
        ? `Tomorrow (${tomorrowYmd} ${tomorrowWdLabel}) in calendar: REST / no workout scheduled (do NOT assume tomorrow has a ride or say "fuel up for tomorrow's long ride" based on weekday habits — check Upcoming Training Calendar below for the ACTUAL next scheduled ride date!)`
        : `明天 (${tomorrowYmd} ${tomorrowWdLabel}) 实际训练日历：休息 / 暂未排课（严禁仅凭星期几历史习惯脑补成“明天长骑/明天有课”或说“给明天长骑蓄力”——下一场真正已排课的日期与内容一律以【未来训练日历】为准！）`,
    personalHabitPromptBlock,
    upcomingCalendarBlock || dateIndexBlock,
    nutritionContext ? `Nutrition today: ${nutritionContext}` : '',
    todayMealsBlock,
    yesterdayMealsBlock,
    customFoodsBlock,
    memoryBlock,
    historyLines ? `Recent chat:\n${historyLines}` : '',
    `Rider message: ${message.trim()}`,
  ]
    .filter(Boolean)
    .join('\n');

  const activeLlmCaller = params.llmCaller || callDailyCoachChatLlm;
  const res = await activeLlmCaller({
    system: systemPromptWithTools,
    user: userPrompt,
    maxTokens: 2800,
    temperature: 0.55,
    timeoutMs: 36000,
    reasoningEffort: 'low',
    tools: [
      ...calendarRuntime.tools,
      ...chatPantryRuntime.tools,
      ...coachActionRuntime.tools,
      ...periodizationRuntime.tools,
    ],
    onToolCall: (name: string, args: Record<string, unknown>) => {
      if (calendarRuntime.tools.some((t) => t.function?.name === name)) {
        return calendarRuntime.execute(name, args);
      }
      if (coachActionRuntime.tools.some((t) => t.function?.name === name)) {
        return coachActionRuntime.execute(name, args);
      }
      if (periodizationRuntime.tools.some((t) => t.function?.name === name)) {
        return periodizationRuntime.execute(name, args);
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
        let jsonMealLog: DailyCoachChatLlmOutput['mealLog'] = null;
        if (parsed.mealLog && typeof parsed.mealLog === 'object') {
          const items = sanitizeMealItems(parsed.mealLog.items, locale, 'ai');
          if (items.length > 0) {
            jsonMealLog = {
              slot: validSlots.includes(parsed.mealLog.slot) ? parsed.mealLog.slot : defaultSlot,
              rawText: String(parsed.mealLog.rawText || stripMealCommandWrapper(message)).trim().slice(0, 140),
              items,
              note: typeof parsed.mealLog.note === 'string' ? parsed.mealLog.note.trim().slice(0, 96) : '',
            };
          }
        }
        const jsonMicronutrientLogs = sanitizeLlmMicronutrientLogs(parsed.micronutrientLogs, locale);
        const jsonSaveCustomFood = sanitizeLlmSaveCustomFood(parsed.saveCustomFood, locale);
        const jsonReminderOps = sanitizeLlmReminderOps(parsed.reminderOps);
        const dietaryAvoidancesOut = sanitizeLlmDietaryAvoidances(parsed.dietaryAvoidances);
        const jsonStrengthLog = sanitizeLlmStrengthLog(parsed.strengthLog, locale);

        // Tool-first merge with 100% backward-compatible legacy JSON fallback + auto-deduplication
        const mergedActions = mergeCoachActionOutputs({
          runtime: coachActionRuntime,
          jsonMealLog,
          jsonAmendLastMeal: parsed.amendLastMeal === true,
          jsonStrengthLog,
          jsonMicronutrientLogs,
          jsonSaveCustomFood,
          jsonReminderOps,
        });
        const mealLog = mergedActions.mealLog;
        const amendLastMeal = mergedActions.amendLastMeal;
        const micronutrientLogsOut = mergedActions.micronutrientLogs;
        const saveCustomFoodOut = mergedActions.saveCustomFood;
        const reminderOpsOut = mergedActions.reminderOps;
        const strengthLogOut = mergedActions.strengthLog;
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

        const rawReply = typeof parsed.reply === 'string' ? parsed.reply.trim() : '';
        const reply = rawReply
          ? guardCoachFtpMathInReply(sanitizeRideReviewText(rawReply), {
              weightKg,
              currentFtp: ftp,
            })
          : '';
        const userReaction = sanitizeCoachReactionEmoji(parsed.userReaction);
        const structuredCard = sanitizeCoachStructuredCard(parsed.structuredCard);
        if (reply) {
          // The model owns the calendar decision: it queried the day with the calendar tools, resolved
          // the relative date itself ("后天", "周六"), and picked a session the tool said was safe.
          // No regex re-derivation, no silent replacement of its recommendation.
          const validIds = new Set((catalogWorkouts || candidateWorkouts).map((w) => w.id));
          const builtPreviews = calendarRuntime.getBuiltPreviews();
          const builtPreviewById = new Map<string, { workout: Workout; targetDate: string | null }>();
          for (const bp of builtPreviews) {
            validIds.add(bp.workout.id);
            builtPreviewById.set(bp.workout.id, bp);
          }
          let recommendedWorkoutId =
            typeof parsed.recommendedWorkoutId === 'string' && validIds.has(parsed.recommendedWorkoutId)
              ? parsed.recommendedWorkoutId
              : null;
          let recommendedWorkoutSource: 'model' | 'model_tool_pick' | null = recommendedWorkoutId
            ? 'model'
            : null;
          if (!recommendedWorkoutId && builtPreviews.length > 0 && calendarOpsOut.length === 0) {
            const latestPreview = builtPreviews[builtPreviews.length - 1];
            recommendedWorkoutId = latestPreview.workout.id;
            recommendedWorkoutSource = 'model';
          }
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
                if (!wObj) return;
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
            const builtOwner = builtPreviewById.get(recommendedWorkoutId);
            const pickOwningId = allPicks.find((p) => p.candidateIds.includes(recommendedWorkoutId!));
            recommendedTargetDate = /^\d{4}-\d{2}-\d{2}$/.test(parsedTargetDate)
              ? parsedTargetDate
              : builtOwner?.targetDate ||
                matchedPickDate ||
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

          // Bind each structuredCard option to its matching workoutId from `builtPreviews` or `allPicks` (pure string matching, zero regex)
          if (structuredCard?.options && structuredCard.options.length >= 2) {
            const flatPickCandidates: Array<{
              date: string;
              cand: CalendarToolPickRecord['candidates'][number];
            }> = [];
            for (const bp of builtPreviews) {
              if (validIds.has(bp.workout.id)) {
                flatPickCandidates.push({
                  date: bp.targetDate || recommendedTargetDate || todayYmd,
                  cand: {
                    id: bp.workout.id,
                    name: bp.workout.name,
                    category: bp.workout.category || null,
                    durationMin: Math.round((bp.workout.duration_seconds || 0) / 60),
                    ifPct: Math.round((bp.workout.normalized_power_pct || 0) * 100),
                    pureAerobic: isPureAerobicWorkout(bp.workout),
                  },
                });
              }
            }
            for (const p of allPicks) {
              for (const cand of p.candidates) {
                if (validIds.has(cand.id)) {
                  flatPickCandidates.push({ date: p.date, cand });
                }
              }
            }
            const usedBuiltIds = new Set<string>();
            structuredCard.options = structuredCard.options.map((opt, optIdx) => {
              if (opt.actionKind === 'plan_generate' && opt.planPreset) {
                return { ...opt, workoutId: undefined };
              }
              if (opt.workoutId && validIds.has(opt.workoutId)) {
                const builtOwner = builtPreviewById.get(opt.workoutId);
                const ownerPick = allPicks.find((p) => p.candidateIds.includes(opt.workoutId!));
                if (builtOwner) usedBuiltIds.add(builtOwner.workout.id);
                return {
                  ...opt,
                  actionKind: opt.actionKind || 'workout',
                  targetDate:
                    opt.targetDate ||
                    builtOwner?.targetDate ||
                    ownerPick?.date ||
                    recommendedTargetDate ||
                    todayYmd,
                };
              }
              const haystack = `${opt.title} ${opt.detail} ${opt.sendText}`.toLowerCase();
              const isRestOpt =
                haystack.includes('彻底休息') ||
                haystack.includes('不骑') ||
                haystack.includes('全休') ||
                haystack.includes('rest day') ||
                haystack.includes('full rest');
              if (isRestOpt || flatPickCandidates.length === 0) {
                return { ...opt, workoutId: undefined };
              }
              let bestMatch: { id: string; date: string; score: number } | null = null;
              for (const entry of flatPickCandidates) {
                const rawName = String(entry.cand.name || '').trim().toLowerCase();
                const dotParts = rawName.split('·').map((s) => s.trim()).filter((s) => s.length >= 3);
                let sc = 0;
                if (rawName.length >= 3 && haystack.includes(rawName)) {
                  sc += 100;
                } else if (dotParts.some((tok) => haystack.includes(tok))) {
                  sc += 70;
                }
                const durStr = String(entry.cand.durationMin);
                if (
                  haystack.includes(`${durStr} 分钟`) ||
                  haystack.includes(`${durStr}分钟`) ||
                  haystack.includes(`${durStr}m`) ||
                  haystack.includes(`${durStr} min`)
                ) {
                  sc += 25;
                }
                const ifStr = String(entry.cand.ifPct);
                if (haystack.includes(`${ifStr}%`)) {
                  sc += 15;
                }
                if (sc >= 40 && (!bestMatch || sc > bestMatch.score)) {
                  bestMatch = { id: entry.cand.id, date: entry.date, score: sc };
                }
              }
              if (bestMatch) {
                if (builtPreviewById.has(bestMatch.id)) usedBuiltIds.add(bestMatch.id);
                return {
                  ...opt,
                  actionKind: opt.actionKind || 'workout',
                  workoutId: bestMatch.id,
                  targetDate: opt.targetDate || bestMatch.date,
                };
              }
              // Positional fallback when the model built >= 2 custom previews specifically for A/B options
              if (
                builtPreviews.length >= 2 &&
                optIdx < builtPreviews.length &&
                !usedBuiltIds.has(builtPreviews[optIdx].workout.id)
              ) {
                const bp = builtPreviews[optIdx];
                usedBuiltIds.add(bp.workout.id);
                return {
                  ...opt,
                  actionKind: opt.actionKind || 'workout',
                  workoutId: bp.workout.id,
                  targetDate: opt.targetDate || bp.targetDate || recommendedTargetDate || todayYmd,
                };
              }
              return { ...opt, workoutId: undefined };
            });
          }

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

          const compiledPreviewWorkout =
            calendarOpsOut.length === 0 && recommendedWorkoutId
              ? builtPreviewById.get(recommendedWorkoutId)?.workout || null
              : null;
          const compiledPreviewWorkouts = builtPreviews.map((bp) => bp.workout);
          const fuelingPlanOut = chatPantryRuntime.getLastFuelingPlan();
          const profileUpdateOut = coachActionRuntime.getProfileUpdateProposal();
          const crossSportLogOut = coachActionRuntime.getCrossSportLog();
          const generatedPlanOut = periodizationRuntime.getGeneratedPlan();

          return {
            intent,
            reply,
            userReaction,
            ...(structuredCard ? { structuredCard } : {}),
            ...(fuelingPlanOut ? { fuelingPlan: fuelingPlanOut } : {}),
            ...(profileUpdateOut ? { profileUpdate: profileUpdateOut } : {}),
            ...(generatedPlanOut ? { generatedPlan: generatedPlanOut } : {}),
            mealLog,
            ...(amendLastMeal ? { amendLastMeal: true } : {}),
            micronutrientLogs: micronutrientLogsOut,
            saveCustomFood: saveCustomFoodOut,
            reminderOps: reminderOpsOut,
            dietaryAvoidances: dietaryAvoidancesOut,
            strengthLog: strengthLogOut,
            ...(crossSportLogOut ? { crossSportLog: crossSportLogOut } : {}),
            calendarOps: calendarOpsOut,
            ...(calendarOpsFromTools ? { calendarOpsFromTools: true } : {}),
            consultativeOnly: consultativeOnlyTurn,
            ...(restPeriodDeclared ? { restPeriodDeclared } : {}),
            ...(todayMinOverride !== null ? { todayMinOverride } : {}),
            recommendedWorkoutId: calendarOpsOut.length > 0 ? null : recommendedWorkoutId,
            ...(compiledPreviewWorkout ? { compiledPreviewWorkout } : {}),
            ...(compiledPreviewWorkouts.length > 0 ? { compiledPreviewWorkouts } : {}),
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
            ...(coachActionRuntime.getInvocations().length > 0
              ? { actionToolCalls: coachActionRuntime.getInvocations() }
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

