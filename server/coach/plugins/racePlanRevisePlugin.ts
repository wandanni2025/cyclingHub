/**
 * Coach Plugin: Natural-Language Training Plan Revision & Custom Workout Synthesis.
 */
import {
  DETERMINISTIC_POWER_MODEL,
  filterLlmEligibleActivities,
  hasOnlyStravaActivities,
} from '../../services/stravaCompliance.ts';
import {
  callStepFunChat,
  DIM_EN_LABEL,
  DIM_EN_SHORT,
  EN_ONLY_GUARD,
  HUMAN_COACH_VOICE_CHARTER_EN,
  HUMAN_COACH_VOICE_CHARTER_ZH,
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
import { compileCoachContext } from '../brain/contextCompiler.ts';
import { extractDeterministicMemoryOps } from '../brain/memoryBus.ts';
import { sanitizeRideReviewText } from './rideReviewAndBriefPlugin.ts';
import {
  createFuelPantryToolRuntime,
  formatFuelPantryBriefLine,
  resolveEffectiveFuelPantry,
  type FuelPantryToolInvocation,
  type StepFunToolDef,
} from '../tools/fuelPantryTools.ts';
import {
  buildPersonalWeekHabitBlueprint,
  didHaveQualityOnDate,
  evaluateDayIntensityEligibility,
  extractExplicitTodayPlannedMin,
  formatMultiDayBlockLoadGuardForPrompt,
  formatPersonalHabitBlueprintForPrompt,
  formatUpcoming14dCalendarForPrompt,
  isHighIntensityWorkout,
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
  sanitizeMealItems,
  stripMealCommandWrapper,
} from '../../engines/coachChat.ts';

const WEEKDAY_ZH_LIST = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'];

export function parseChineseWeekdayMentions(text: string): number[] {
  // Strip "周一(?=[共起般样直定致])" so "每周一共 5.5 小时" ("altogether per week") NEVER false-matches Monday ("周一")!
  const safe = String(text || '').replace(/周一(?=[共起般样直定致])/g, '周_');
  const map: Array<[RegExp, number]> = [
    [/周一|星期一|礼拜一/, 1],
    [/周二|星期二|礼拜二/, 2],
    [/周三|星期三|礼拜三/, 3],
    [/周四|星期四|礼拜四/, 4],
    [/周五|星期五|礼拜五/, 5],
    [/周六|星期六|礼拜六/, 6],
    [/周日|周天|星期日|星期天|礼拜天/, 7],
  ];
  const found: number[] = [];
  for (const [re, wd] of map) {
    if (re.test(safe)) found.push(wd);
  }
  return found;
}

const VALID_RULE_FOCUSES = new Set([
  'recovery',
  'endurance',
  'tempo',
  'sweetspot',
  'threshold',
  'vo2max',
  'climbing',
]);

function inferFocusFromChinese(text: string, durationMin: number): WeekdayTrainingRule['focus'] {
  if (/恢复|排酸|轻松/.test(text)) return 'recovery';
  if (/爬坡|长坡|高山|低踏频|合欢山|武岭|扭矩/.test(text)) return 'climbing';
  if (/vo2|摄氧/i.test(text) && !/不要|别|去掉|减少.*vo2/i.test(text)) return 'vo2max';
  if (/阈值|ftp|itt|计时/i.test(text)) return 'threshold';
  if (/甜区|sweet/i.test(text)) return 'sweetspot';
  if (/节奏|tempo/i.test(text)) return 'tempo';
  return durationMin >= 120 ? 'endurance' : 'endurance';
}

/**
 * Extracts explicit recurring weekday + duration rules from Chinese feedback
 * (e.g. "每周周三固定为 3 小时骑行日" or "周三安排 3h 有氧长坡" -> { weekday: 3, durationMin: 180, focus: 'climbing' }).
 * Guards against misparsing NxMm interval prescriptions ("2×25m") or canceled clauses ("取消每周三的 3 小时长骑，改回 60 分钟").
 */
export function extractExplicitWeekdayDurationRule(
  text: string,
  defaultLongMin = 165
): {
  weekday: number;
  durationMin: number;
  focus: WeekdayTrainingRule['focus'];
  isRecurring: boolean;
  progressiveDuration: boolean;
  removeOverride?: boolean;
} | null {
  let weekdays = parseChineseWeekdayMentions(text);
  // If user mentioned multiple weekdays in one sentence (e.g. "周二三五六日有空，其中每周三下午固定骑 3 小时长坡"),
  // scan individual clauses to isolate the specific recurring weekday rule clause!
  if (weekdays.length > 1) {
    const clauses = text
      .split(/[，,；;。\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    for (const cl of clauses) {
      const clWds = parseChineseWeekdayMentions(cl);
      if (clWds.length === 1 && /(?:每|固定|安排|改回|改成|取消)|(?:\d+\s*(?:个?小时|h\b|分钟|分\b|m\b))|长骑/i.test(cl)) {
        return extractExplicitWeekdayDurationRule(cl, defaultLongMin);
      }
    }
    return null;
  }
  if (weekdays.length !== 1) return null;

  // Never confuse weekly total volume ("每周一共 5.5 小时" / "每周总共 8 小时") with a single-day duration rule!
  if (/每周.*(?:一共|总共|共|合计)|周总|总时长/.test(text)) {
    return null;
  }
  // Never hijack NxMm interval prescriptions (e.g. "把这周六改成 2×25m 88% 甜区") as total session duration rules!
  if (/\d+\s*[×xX*]\s*\d+/.test(text) && !/总长|总时长|总共/.test(text)) {
    return null;
  }

  const hasCancelVerb = /取消|去掉|删掉|不再固定/.test(text);
  const activeText = text
    .replace(/(?:取消|去掉|删掉|不再固定)[^，。；\n]*/g, ' ')
    .replace(/\d+\s*[×xX*]\s*\d+(?:\.\d+)?\s*(?:m|min|分钟|s|秒|组)?/gi, ' ');

  const hMatch = activeText.match(/(\d+(?:\.\d+)?)\s*(?:个?小时|h\b|hr)/i);
  const mMatch = activeText.match(/(\d{2,3})\s*(?:分钟|分\b|m\b|min)/i);
  let durationMin = 0;
  let progressiveDuration = false;
  if (hMatch) {
    durationMin = Math.round(parseFloat(hMatch[1]) * 60);
  } else if (mMatch) {
    durationMin = parseInt(mMatch[1], 10);
  } else if (hasCancelVerb) {
    return {
      weekday: weekdays[0],
      durationMin: 0,
      focus: 'endurance',
      isRecurring: true,
      progressiveDuration: false,
      removeOverride: true,
    };
  } else if (/长骑|长距离|长有氧|长坡耐力|拉练/.test(activeText) && !/休息|不骑|取消/.test(activeText)) {
    durationMin = Math.max(120, Math.min(210, Math.round(defaultLongMin / 15) * 15));
    progressiveDuration = true;
  }
  if (durationMin < 25 || durationMin > 360) return null;
  const isRecurring = hasCancelVerb || /每周|固定|以后|每个|一直|长期|常规|都/.test(text) || progressiveDuration;
  return {
    weekday: weekdays[0],
    durationMin,
    focus: inferFocusFromChinese(activeText.trim() ? activeText : text, durationMin),
    isRecurring,
    progressiveDuration,
  };
}

function extractExplicitWeeklyHoursChange(
  text: string,
  hasExplicitWeekdayRule: boolean,
  mentionedWeekdaysCount: number
): number | null {
  if (hasExplicitWeekdayRule || mentionedWeekdaysCount > 0) return null;
  const m = text.match(
    /(?:每周|周量|周总|总时长|训练量)[^，。；\n]{0,16}?(?:增加到|加到|提高到|调到|调整为|改为|改成|压缩到|减到|降到|控制在|定在|骑|练)?\s*(\d+(?:\.\d+)?)\s*(?:个?小时|h\b)/i
  );
  if (!m) return null;
  const hrs = Math.round(parseFloat(m[1]) * 2) / 2;
  return hrs >= 3 && hrs <= 25 ? hrs : null;
}

function extractExplicitWeekdayCapChange(
  text: string
): { capMin: number; isSingleWeek: boolean } | null {
  if (!/工作日|周中/.test(text)) return null;
  const minM = text.match(
    /(?:工作日|周中)[^，。；\n]{0,20}?(?:不超过|最多|以内|上限|压缩到?|控制在|<=|≤)\s*(\d{2,3})\s*(?:m|min|分钟)/i
  );
  const hrM = text.match(
    /(?:工作日|周中)[^，。；\n]{0,20}?(?:不超过|最多|以内|上限|压缩到?|控制在|<=|≤)\s*(\d+(?:\.\d+)?)\s*(?:h|小时)/i
  );
  const capMin = minM ? parseInt(minM[1], 10) : hrM ? Math.round(parseFloat(hrM[1]) * 60) : null;
  if (!capMin || capMin < 25 || capMin > 150) return null;
  const isSingleWeek =
    /(?:这|本|下)周|第\s*[一二三四五六七八九十\d]+\s*周/.test(text) && !/每周|全周期|所有周|以后/.test(text);
  return { capMin, isSingleWeek };
}

function extractSingleDayCustomIntervalOp(
  text: string,
  weekDays: TrainingPlan['days'],
  mentionedWeekdays: number[]
): PlanRevisionOp | null {
  const intM = text.match(/(\d+)\s*[×xX*]\s*(\d+(?:\.\d+)?)\s*(m|min|分钟|s|秒)/i);
  if (!intM) return null;
  const targetDay =
    (mentionedWeekdays[0] && weekDays.find((d) => d.weekday === mentionedWeekdays[0])) ||
    weekDays.find((d) => d.dayType === 'quality') ||
    weekDays.find((d) => d.dayType !== 'rest' && d.stimulusTag !== 'race_day');
  if (!targetDay) return null;

  const repeat = Math.max(1, Math.min(18, parseInt(intM[1], 10)));
  const rawLen = parseFloat(intM[2]);
  const isSec = /s|秒/i.test(intM[3]);
  const pctM = text.match(/(\d{2,3})\s*%/);
  const rpmM = text.match(/(\d{2,3})\s*rpm/i);
  const onPowerPct = pctM
    ? Math.max(55, Math.min(200, parseInt(pctM[1], 10)))
    : /vo2|摄氧/i.test(text)
      ? 110
      : /无氧/.test(text)
        ? 130
        : /甜区/.test(text)
          ? 88
          : 94;
  const cadence = rpmM
    ? Math.max(55, Math.min(125, parseInt(rpmM[1], 10)))
    : /低踏频|爬坡/.test(text)
      ? 70
      : 90;
  const onSec = isSec ? Math.round(rawLen) : Math.round(rawLen * 60);
  const offSec = onPowerPct >= 106 ? Math.min(240, Math.max(30, Math.round(onSec * 0.75))) : Math.min(300, Math.max(120, Math.round(onSec * 0.35)));
  const category =
    onPowerPct >= 145
      ? 'sprint'
      : onPowerPct >= 121
        ? 'anaerobic'
        : onPowerPct >= 105
          ? 'vo2max'
          : onPowerPct >= 93
            ? 'threshold'
            : onPowerPct >= 84
              ? 'sweetspot'
              : 'tempo';
  const labelPrefix = /低踏频|爬坡/.test(text)
    ? '定制低踏频爬坡'
    : category === 'vo2max'
      ? '定制 VO2max 间歇'
      : category === 'sweetspot'
        ? '定制甜区巡航'
        : '定制专项间歇';
  const unitStr = isSec ? `${Math.round(rawLen)}s` : `${rawLen}m`;

  return {
    op: 'set_custom_workout',
    date: targetDay.date,
    focusNote: text.slice(0, 100),
    workout: {
      name: `${labelPrefix}｜${repeat}×${unitStr} @${onPowerPct}%${rpmM ? ` (${cadence}rpm)` : ''}`,
      category,
      blocks: [
        { type: 'Warmup', durationMin: 12, powerLowPct: 48, powerHighPct: 72, cadence: 90 },
        {
          type: 'IntervalsT',
          repeat,
          onSec,
          offSec,
          onPowerPct,
          offPowerPct: 55,
          cadence,
        },
        { type: 'Cooldown', durationMin: 8, powerLowPct: 60, powerHighPct: 45, cadence: 86 },
      ],
    },
  };
}

/**
 * Translates natural-language user modification feedback on an existing TrainingPlan
 * into surgical day-level / recurring-weekday bespoke operations, prioritizing the user's
 * exact requirements over the static reference workout catalog.
 */
export async function reviseTrainingPlanWithAi(params: {
  plan: TrainingPlan;
  feedback: string;
  selectedWeek?: number;
  ftp: number;
  weightKg: number;
  gender?: 'M' | 'F';
  activities?: ActivityRecord[];
  wellnessRecent?: WellnessSnapshot[];
  strengthActivities?: StrengthActivityRecord[];
  scheduledWorkouts?: ScheduledWorkoutItem[];
  coachMemory?: CoachMemoryProfile | null;
  coachBrain?: CoachBrainState | null;
  customFuelPantry?: CustomFuelProduct[] | null;
  todayYmd?: string;
  locale?: 'zh' | 'en';
}): Promise<{
  mode: 'patch_days' | 'regenerate_with_patch';
  reply: string;
  dayOps: PlanRevisionOp[];
  inputPatch?: Partial<RacePlanInput>;
  live: boolean;
}> {
  const { plan, feedback, ftp, weightKg, locale = 'zh' } = params;
  const isEn = locale === 'en';
  const todayYmd = params.todayYmd || new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  const pureStravaUser = hasOnlyStravaActivities(params.activities);
  const llmActivities = filterLlmEligibleActivities(params.activities);
  const brainCtx = compileCoachContext({
    surface: 'plan_revise',
    todayYmd,
    ftp,
    weightKg,
    gender: params.gender,
    activities: pureStravaUser ? params.activities || [] : llmActivities,
    wellnessRecent: params.wellnessRecent,
    strengthActivities: params.strengthActivities,
    scheduledWorkouts: params.scheduledWorkouts,
    activePlan: plan,
    customFuelPantry: params.customFuelPantry,
    coachMemory: params.coachMemory,
    coachBrain: params.coachBrain,
    userText: feedback,
    locale,
  });
  const revisePantryRuntime = createFuelPantryToolRuntime({
    pantry: resolveEffectiveFuelPantry(
      params.customFuelPantry,
      brainCtx.brain.facts?.['diet.fuel_pantry']?.structuredValue?.items,
      locale
    ),
    ftp,
    weightKg,
    locale,
    allowWrite: false,
    coachBrain: brainCtx.brain,
    legacyMemory: params.coachMemory,
  });
  const focusWeek = Math.max(1, Math.min(plan.totalWeeks, params.selectedWeek || 1));
  const defaultLongMin = Math.max(120, Math.min(210, Math.round((plan.input.weeklyHours * 0.38 * 60) / 15) * 15));
  const explicitRule = extractExplicitWeekdayDurationRule(feedback, defaultLongMin);
  const stimulusIntent = parseFeedbackStimulusEmphasis(feedback);
  const mentionedWeekdays = parseChineseWeekdayMentions(feedback);
  const explicitWeeklyHours = extractExplicitWeeklyHoursChange(
    feedback,
    Boolean(explicitRule),
    mentionedWeekdays.length
  );
  const explicitWeekdayCap = extractExplicitWeekdayCapChange(feedback);

  const mergeCoachNotesWithWeekdayCap = (existingNotes: string | undefined, capMin: number): string => {
    const cleanClauses = String(existingNotes || '')
      .split(/[；;。\n]+/)
      .map((s) => s.trim())
      .filter((s) => Boolean(s) && !/^(?:工作日|周中).*(?:≤|<=|不超过|最多|以内)/.test(s));
    cleanClauses.push(`工作日单次 ≤${capMin}m`);
    return cleanClauses.join('；').slice(0, 260);
  };

  const mentionsWeeklyHours =
    /(?:每周|周量|周总|总时长|每周骑)[^，。；\n]{0,14}\d+(?:\.\d+)?\s*(?:小时|h)|(?:加量|减量|压缩总时长|增加周量|减少周量)/i.test(
      feedback
    ) ||
    (!explicitRule && mentionedWeekdays.length === 0 && /\d+(?:\.\d+)?\s*(?:小时|h)/i.test(feedback));
  const mentionsAvailDaysChange =
    /(?:骑行日|训练日|可骑|能骑|只有.*有空|每周骑\s*\d+\s*天|(?:每|固定)(?:周|星期|礼拜)[一二三四五六日天].*(?:休息|不骑|没空|有空|加一天))/i.test(
      feedback
    );
  const mentionsStrengthChange = /力量/.test(feedback);
  const mentionsDurationWeeks = /\d+\s*周/.test(feedback) && /周期|计划|改成|缩短|延长|共/.test(feedback);
  const mentionsWeekendGroup = /团练|外骑团|车队/.test(feedback);
  const mentionsBackToBack = /背靠背|连练|连续两天|不要背靠背|不连练|隔天|48\s*小时/i.test(feedback);

  // Include focused week + next week so AI sees exact dates and weekday mappings
  const visibleDays = plan.days.filter(
    (d) => d.weekIndex === focusWeek || d.weekIndex === focusWeek + 1 || d.weekIndex === 1
  );
  const scheduleLines = visibleDays
    .slice(0, 21)
    .map(
      (d) =>
        `W${d.weekIndex} ${d.date} (${WEEKDAY_ZH_LIST[d.weekday]}): [${d.dayType}] 「${d.title}」${
          d.workout
            ? ` ${Math.round(d.workout.duration_seconds / 60)}m / NP ${Math.round(
                d.workout.normalized_power_pct * 100
              )}%FTP`
            : ''
        }`
    )
    .join('\n');

  const gpxPrompt = formatGpxProfileForPrompt(plan.input.gpxProfile, isEn ? 'en' : 'zh');
  const memoryPrompt = isEn
    ? formatEnCoachMemory(params.coachMemory)
    : formatCoachMemoryForPrompt(params.coachMemory);

  const systemPrompt = isEn
    ? [
        'You are the rider’s gentle, attentive personal cycling coach surgically revising an existing TrainingPlan based on athlete feedback.',
        'Rules: 1) Only emit fields explicitly requested in inputPatch/dayOps (never echo unchanged fields). 2) For plan-wide stimulus shifts (more VO2max/threshold/sweetspot/climbing/anaerobic/sprint/durability/recovery), use mode="regenerate_with_patch" with inputPatch.stimulusEmphasis and dayOps=[]. 3) For single-day or current-week edits, use mode="patch_days" with set_custom_workout / replace_workout / set_rest / swap_day / scale_week_intensity. 4) Workout titles must match exact block durations/%FTP.',
        HUMAN_COACH_VOICE_CHARTER_EN,
        `Output ONLY strictly valid JSON (no markdown fences): {"mode":"patch_days|regenerate_with_patch","reply":"Concise English summary (50-95 words)","dayOps":[],"inputPatch":{"stimulusEmphasis":"vo2max|threshold|sweetspot|climbing|anaerobic|sprint|durability|recovery","weeklyHours":number,"availableDays":[1..7],"allowBackToBack":boolean,"coachNotes":"string"}}. Focus week: ${focusWeek}. ${EN_ONLY_GUARD}`,
      ].join('\n')
    : [
    '你是车手身边温和细腻的贴身骑行主教练，正在根据车手对【已生成训练计划】的修改意见，进行**精准联动重排**。',
    '核心原则（必须严格执行）：',
    '1. 【只输出本次明确要求修改的项 · 严禁复读未改动的现有参数】',
    '   - 严禁把车手本次未提及的现有 `weeklyHours`、`availableDays`、`weekdayOverrides` 原样抄进 `inputPatch` 或 `dayOps`！',
    '   - 当车手提出【全局刺激偏好调整】（如“我想要更多的 VO2max”、“多排一些阈值课”、“增加甜区”、“多练低踏频爬坡”、“多加无氧/冲刺”、“整体降强度”），必须使用 `mode: "regenerate_with_patch"` 并设置 `inputPatch.stimulusEmphasis`（取值：`vo2max | threshold | sweetspot | climbing | anaerobic | sprint | durability | recovery`），`dayOps` 留空 `[]`，周期引擎会在全周期所有非减量周自动排入阶梯递进的对应主课，同时完整保留车手原有的周固定安排与周时长！',
    '2. 【固定星期几长骑 / 固定时长专项】',
    '   - 仅当车手在本次意见中明确提到固定星期几骑多久/什么专项（如“每周三长骑”、“每周周三固定 3 小时长坡”）时，使用 `op: "set_weekday_rule"`（只传 `weekday`、`durationMin`、`focus`、`label`，严禁塞单一静态 `customWorkout`）。',
    '3. 【单日定制或单周局部微调，标题与 blocks 必须 100% 数值一致】',
    '   - 当车手只针对某一个具体日期或当前单周提出间歇要求（如“把这周六改成 4×8m 90% 68rpm 低踏频爬坡”）时，使用 `mode: "patch_days"` 与 `op: "set_custom_workout"` / `replace_workout` / `set_rest` / `swap_day` / `scale_week_intensity`。',
    '   - 若车手要求将某天换成「GPX 1:1 赛道模拟 / 路书模拟课」且已上传路书，使用 `{ "op": "replace_workout", "date": "YYYY-MM-DD", "targetCategory": "gpx_sim" }`。',
    '   - `set_custom_workout` 字段名规范：`Warmup`/`Cooldown` 用 `{type, durationMin, powerLowPct, powerHighPct}`，`SteadyState` 用 `{type, durationMin, powerPct, cadence}`，`IntervalsT` 用 `{type, repeat, onMin, offMin, onPowerPct, offPowerPct, cadence}`——**标题里写的总时长、组数、%FTP 必须与 `blocks` 严格一致（VO2max 单组 ≤5m、总高强度段 ≤20m）**！',
    '   - 若车手明确要求“周六周日背靠背连练”，设置 `inputPatch.allowBackToBack: true`。',
    '4. 【P0 安全红线高于一切】若下方【主私教大脑】触发了 `(P0_safety)` 否决指令（例如 FTP/20 分钟测试或 A 级赛前 7–10 天内车手想加练大重量保加利亚分腿蹲/单腿强离心），reply 必须明确、果断地劝阻（解释 3–5 天延迟性酸痛 DOMS 与神经募集下降会直接污染测试瓦数，建议挪到测试后再练），严禁批准或妥协！同时照常在 `dayOps` 中执行车手明确要求的其他安全排期改动（如把出差的周五改为 `set_rest`）。',
    '5. 回复（75-165字）像贴心靠谱的主教练和车手说话：出差/加班改期就爽快帮他挪好不添负担，遇到 P0 安全红线就带着关心把利害讲透（当前焦点第 ' +
      focusWeek +
      ' 周，所有日期严格使用给定排期里的 YYYY-MM-DD）。',
    HUMAN_COACH_VOICE_CHARTER_ZH,
    '严格只输出合法 JSON 对象（不要 markdown 代码块或额外解释；未修改的 inputPatch 字段一律省略不要写！）：',
    '{',
    '  "mode": "patch_days 或 regenerate_with_patch",',
    '  "reply": "给车手的简明修改说明（70-140字）",',
    '  "dayOps": [],',
    '  "inputPatch": {',
    '    "stimulusEmphasis": "可选: vo2max | threshold | sweetspot | climbing | anaerobic | sprint | durability | recovery",',
    '    "weeklyHours": "可选 number: 仅当车手明确要求改每周总小时数时填写",',
    '    "availableDays": "可选 number[]: 仅当车手明确要求改每周可骑星期几时填写",',
    '    "allowBackToBack": "可选 boolean: 仅当车手明确提及背靠背/隔天要求时填写",',
    '    "weekdayOverrides": "可选 object: 仅当车手本次新增或修改某星期固定规则时填写",',
    '    "coachNotes": "可选 string: 合并后的长期偏好简述"',
    '  }',
    '}',
  ].join('\n');

  const userPrompt = isEn
    ? [
        `Plan: "${plan.input.raceName}" (${plan.totalWeeks}w, ${plan.input.weeklyHours} h/wk, days ${plan.input.availableDays
          .map((w) => WEEKDAY_EN_LIST[w])
          .join('/')})`,
        `Athlete: FTP ${ftp}W, weight ${weightKg}kg`,
        brainCtx.promptBriefEn,
        plan.input.coachNotes ? `Notes: ${plan.input.coachNotes}` : '',
        gpxPrompt,
        memoryPrompt,
        `Viewing Week ${focusWeek}`,
        `Schedule:\n${scheduleLines}`,
        `Feedback: ${feedback.trim()}`,
      ]
        .filter(Boolean)
        .join('\n')
    : [
    `当前计划：「${plan.input.raceName}」（共 ${plan.totalWeeks} 周，每周 ${plan.input.weeklyHours}h，骑行日 ${plan.input.availableDays
      .map((w) => WEEKDAY_ZH_LIST[w])
      .join('、')}）`,
    `车手参数：FTP ${ftp}W，体重 ${weightKg}kg`,
    brainCtx.promptBriefZh,
    plan.input.coachNotes ? `现有备忘：${plan.input.coachNotes}` : '',
    gpxPrompt,
    memoryPrompt,
    `用户当前正在查看：第 ${focusWeek} 周`,
    `当前排期明细：\n${scheduleLines}`,
    `车手修改意见：${feedback.trim()}`,
  ]
    .filter(Boolean)
    .join('\n');

  const res = pureStravaUser
    ? { text: '', model: DETERMINISTIC_POWER_MODEL, live: false }
    : await callStepFunChat({
        system: systemPrompt,
        user: userPrompt,
        maxTokens: 3200,
        timeoutMs: 28000,
        reasoningEffort: 'low',
        tools: revisePantryRuntime.tools,
        onToolCall: revisePantryRuntime.execute,
      });

  const validDates = new Set(plan.days.map((d) => d.date));
  const validCats = new Set([
    'recovery',
    'endurance',
    'tempo',
    'sweetspot',
    'threshold',
    'vo2max',
    'anaerobic',
    'sprint',
    'gpx_sim',
  ]);
  const validStimulusEmphases = new Set<PlanStimulusEmphasis>([
    'vo2max',
    'threshold',
    'sweetspot',
    'climbing',
    'anaerobic',
    'sprint',
    'durability',
    'recovery',
  ]);

  const mergeCoachNotesForStimulus = (existingNotes: string | undefined, emphasis: PlanStimulusEmphasis): string => {
    const label = STIMULUS_EMPHASIS_LABELS[emphasis];
    const cleanClauses = String(existingNotes || '')
      .split(/[；;。\n]+/)
      .map((s) => s.trim())
      .filter(
        (s) =>
          Boolean(s) &&
          !/^(?:提高|增加|更多|强化|侧重).*训练占比$/.test(s)
      );
    cleanClauses.push(`提高 ${label} 训练占比`);
    return cleanClauses.join('；').slice(0, 260);
  };

  if (res.live && res.text) {
    try {
      const cleaned = res.text.replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
      const first = cleaned.indexOf('{');
      const last = cleaned.lastIndexOf('}');
      if (first >= 0 && last > first) {
        const parsed = JSON.parse(cleaned.slice(first, last + 1));
        let mode: 'patch_days' | 'regenerate_with_patch' =
          parsed.mode === 'regenerate_with_patch' ? 'regenerate_with_patch' : 'patch_days';

        const dayOps: PlanRevisionOp[] = [];
        if (Array.isArray(parsed.dayOps)) {
          for (const raw of parsed.dayOps) {
            if (!raw || typeof raw !== 'object') continue;
            if (raw.op === 'set_weekday_rule') {
              const wd = Math.round(Number(raw.weekday));
              const dur = Math.round(Number(raw.durationMin));
              const applyWeeks = Array.isArray(raw.applyWeeks)
                ? raw.applyWeeks.map(Number).filter((n: number) => Number.isInteger(n) && n >= 1)
                : undefined;
              // Guard against prompt-pollution / re-echoing an unchanged weekday rule that the user never mentioned!
              const userMentionedThisWd =
                explicitRule?.weekday === wd || mentionedWeekdays.includes(wd) || /周末|长骑/.test(feedback);
              if (!userMentionedThisWd) continue;
              const normalizedFocus = VALID_RULE_FOCUSES.has(String(raw.focus)) ? raw.focus : undefined;
              const existingRule = plan.input.weekdayOverrides?.[wd];
              if (
                (!applyWeeks || applyWeeks.length === 0) &&
                existingRule &&
                existingRule.durationMin === dur &&
                existingRule.focus === normalizedFocus
              ) {
                continue;
              }
              if (wd >= 1 && wd <= 7 && dur >= 25 && dur <= 360) {
                dayOps.push({
                  op: 'set_weekday_rule',
                  weekday: wd,
                  durationMin: dur,
                  focus: normalizedFocus,
                  label: typeof raw.label === 'string' ? raw.label.slice(0, 44) : undefined,
                  customWorkout:
                    raw.customWorkout && Array.isArray(raw.customWorkout.blocks)
                      ? raw.customWorkout
                      : undefined,
                  applyWeeks,
                });
              }
            } else if (
              raw.op === 'set_custom_workout' &&
              validDates.has(String(raw.date)) &&
              raw.workout &&
              Array.isArray(raw.workout.blocks)
            ) {
              dayOps.push({
                op: 'set_custom_workout',
                date: String(raw.date),
                workout: raw.workout,
                focusNote: typeof raw.focusNote === 'string' ? raw.focusNote.slice(0, 120) : undefined,
              });
            } else if (raw.op === 'set_rest' && validDates.has(String(raw.date))) {
              dayOps.push({
                op: 'set_rest',
                date: String(raw.date),
                isStrength: Boolean(raw.isStrength),
                reason: typeof raw.reason === 'string' ? raw.reason.slice(0, 100) : undefined,
              });
            } else if (
              raw.op === 'swap_day' &&
              validDates.has(String(raw.dateA)) &&
              validDates.has(String(raw.dateB))
            ) {
              dayOps.push({ op: 'swap_day', dateA: String(raw.dateA), dateB: String(raw.dateB) });
            } else if (
              raw.op === 'replace_workout' &&
              validDates.has(String(raw.date)) &&
              validCats.has(String(raw.targetCategory))
            ) {
              dayOps.push({
                op: 'replace_workout',
                date: String(raw.date),
                targetCategory: raw.targetCategory,
                durationMin: typeof raw.durationMin === 'number' ? raw.durationMin : undefined,
                maxNpPct: typeof raw.maxNpPct === 'number' ? raw.maxNpPct : undefined,
                focusNote: typeof raw.focusNote === 'string' ? raw.focusNote.slice(0, 120) : undefined,
              });
            } else if (
              raw.op === 'scale_week_intensity' &&
              ['easier', 'harder', 'shorter'].includes(String(raw.direction))
            ) {
              const wi = Math.max(1, Math.min(plan.totalWeeks, Math.round(Number(raw.weekIndex) || focusWeek)));
              dayOps.push({
                op: 'scale_week_intensity',
                weekIndex: wi,
                direction: raw.direction,
                maxDurationMin: typeof raw.maxDurationMin === 'number' ? raw.maxDurationMin : undefined,
              });
            }
          }
        }

        let inputPatch: Partial<RacePlanInput> | undefined;
        if (parsed.inputPatch && typeof parsed.inputPatch === 'object') {
          const rp = parsed.inputPatch;
          const patch: Partial<RacePlanInput> = {};
          if (
            mentionsWeeklyHours &&
            typeof rp.weeklyHours === 'number' &&
            rp.weeklyHours >= 3 &&
            rp.weeklyHours <= 25
          ) {
            const roundedHours = Math.round(rp.weeklyHours * 2) / 2;
            if (roundedHours !== plan.input.weeklyHours) {
              patch.weeklyHours = roundedHours;
            }
          }
          if ((mentionsAvailDaysChange || explicitRule?.isRecurring) && Array.isArray(rp.availableDays)) {
            const days = Array.from(
              new Set(rp.availableDays.map(Number).filter((d: number) => Number.isInteger(d) && d >= 1 && d <= 7))
            ).sort((a, b) => a - b) as number[];
            const prevDays = [...(plan.input.availableDays || [])].sort((a, b) => a - b);
            if (days.length >= 2 && JSON.stringify(days) !== JSON.stringify(prevDays)) {
              patch.availableDays = days;
            }
          }
          if (mentionsStrengthChange && Array.isArray(rp.strengthDays)) {
            const sDays = Array.from(
              new Set(rp.strengthDays.map(Number).filter((d: number) => Number.isInteger(d) && d >= 1 && d <= 7))
            ).sort((a, b) => a - b) as number[];
            const prevSDays = [...(plan.input.strengthDays || [])].sort((a, b) => a - b);
            if (JSON.stringify(sDays) !== JSON.stringify(prevSDays)) {
              patch.strengthDays = sDays;
            }
          }
          if (
            mentionsWeekendGroup &&
            typeof rp.weekendHardRide === 'boolean' &&
            rp.weekendHardRide !== plan.input.weekendHardRide
          ) {
            patch.weekendHardRide = rp.weekendHardRide;
          }
          if (
            mentionsBackToBack &&
            typeof rp.allowBackToBack === 'boolean' &&
            rp.allowBackToBack !== plan.input.allowBackToBack
          ) {
            patch.allowBackToBack = rp.allowBackToBack;
          }
          if (
            mentionsDurationWeeks &&
            typeof rp.durationWeeks === 'number' &&
            rp.durationWeeks >= 3 &&
            rp.durationWeeks <= 16 &&
            Math.round(rp.durationWeeks) !== plan.totalWeeks
          ) {
            patch.durationWeeks = Math.round(rp.durationWeeks);
          }
          if (validStimulusEmphases.has(rp.stimulusEmphasis)) {
            patch.stimulusEmphasis = rp.stimulusEmphasis;
          }
          if (rp.weekdayOverrides && typeof rp.weekdayOverrides === 'object') {
            const cleanOverrides: Record<number, WeekdayTrainingRule> = {};
            for (const [k, val] of Object.entries(rp.weekdayOverrides as Record<string, any>)) {
              const wd = Number(k);
              const dur = Math.round(Number(val?.durationMin));
              const userMentionedWd = explicitRule?.weekday === wd || mentionedWeekdays.includes(wd);
              if (!userMentionedWd) continue;
              if (Number.isInteger(wd) && wd >= 1 && wd <= 7 && Number.isFinite(dur) && dur >= 25 && dur <= 360) {
                const focus = VALID_RULE_FOCUSES.has(String(val?.focus)) ? val.focus : undefined;
                const prevOv = plan.input.weekdayOverrides?.[wd];
                if (prevOv && prevOv.durationMin === dur && prevOv.focus === focus) continue;
                cleanOverrides[wd] = {
                  durationMin: dur,
                  focus,
                  label: typeof val?.label === 'string' ? val.label.slice(0, 44) : undefined,
                  customWorkout:
                    val?.customWorkout && Array.isArray(val.customWorkout.blocks)
                      ? val.customWorkout
                      : undefined,
                };
              }
            }
            if (Object.keys(cleanOverrides).length > 0) {
              patch.weekdayOverrides = { ...(plan.input.weekdayOverrides || {}), ...cleanOverrides };
            }
          }
          if (typeof rp.coachNotes === 'string' && rp.coachNotes.trim()) {
            patch.coachNotes = rp.coachNotes.trim().slice(0, 260);
          }
          if (Object.keys(patch).length > 0) inputPatch = patch;
        }

        // Truthfulness Guardrail A0: if user explicitly asks for a GPX 1:1 route simulation on a day when GPX exists,
        // guarantee authentic physics-backed `targetCategory: 'gpx_sim'` instead of an improvised generic block!
        if (
          plan.input.gpxProfile &&
          /gpx|赛道模拟|1\s*[:：]\s*1.*模拟|路书模拟/i.test(feedback) &&
          !explicitRule?.isRecurring
        ) {
          const wkM = feedback.match(/第\s*(\d+)\s*周/);
          const targetWk = wkM
            ? Math.max(1, Math.min(plan.totalWeeks, Number(wkM[1])))
            : focusWeek;
          const wkDays = plan.days.filter(
            (d) => d.weekIndex === targetWk && d.stimulusTag !== 'race_day' && d.stimulusTag !== 'milestone_retest'
          );
          const gpxDay =
            (mentionedWeekdays[0] && wkDays.find((d) => d.weekday === mentionedWeekdays[0])) ||
            wkDays.find((d) => d.dayType === 'long') ||
            wkDays.find((d) => d.weekday >= 6 && d.dayType !== 'rest') ||
            wkDays[0];
          if (gpxDay) {
            mode = 'patch_days';
            const filtered = dayOps.filter((op) => !('date' in op && op.date === gpxDay.date));
            dayOps.length = 0;
            dayOps.push(
              ...filtered,
              {
                op: 'replace_workout',
                date: gpxDay.date,
                targetCategory: 'gpx_sim',
                focusNote: '按你的要求替换为 GPX 路书 1:1 全程赛道模拟课',
              }
            );
          }
        }

        // Truthfulness Guardrail A: if user explicitly requested a global stimulus emphasis (e.g. "我想要更多的vo2max"),
        // ALWAYS enact `stimulusEmphasis` via `regenerate_with_patch` so workouts across every week visibly update!
        if (stimulusIntent?.isGlobal) {
          mode = 'regenerate_with_patch';
          inputPatch = {
            ...(inputPatch || {}),
            stimulusEmphasis: stimulusIntent.emphasis,
            coachNotes: mergeCoachNotesForStimulus(
              inputPatch?.coachNotes || plan.input.coachNotes,
              stimulusIntent.emphasis
            ),
          };
        } else if (stimulusIntent && !stimulusIntent.isGlobal && mode === 'patch_days' && dayOps.length === 0) {
          const weekDays = plan.days.filter((d) => d.weekIndex === focusWeek);
          const targetDay =
            (mentionedWeekdays[0] && weekDays.find((d) => d.weekday === mentionedWeekdays[0])) ||
            weekDays.find((d) => d.dayType === 'quality') ||
            weekDays.find((d) => d.dayType !== 'rest' && d.stimulusTag !== 'race_day');
          if (targetDay) {
            const mappedCat =
              stimulusIntent.emphasis === 'climbing'
                ? 'threshold'
                : stimulusIntent.emphasis === 'durability'
                  ? 'sweetspot'
                  : stimulusIntent.emphasis;
            dayOps.push({
              op: 'replace_workout',
              date: targetDay.date,
              targetCategory: mappedCat,
              durationMin: targetDay.workout ? Math.round(targetDay.workout.duration_seconds / 60) : 65,
              focusNote: feedback.trim().slice(0, 90),
            });
          }
        }

        // Truthfulness Guardrail B: if user explicitly requested a weekday + duration (or canceled an override!),
        // ensure it is ALWAYS enacted in dayOps / weekdayOverrides!
        if (explicitRule) {
          if (explicitRule.removeOverride) {
            mode = 'regenerate_with_patch';
            const nextOv = { ...(plan.input.weekdayOverrides || {}) };
            delete nextOv[explicitRule.weekday];
            inputPatch = {
              ...(inputPatch || {}),
              weekdayOverrides: nextOv,
            };
          } else {
            const hasMatchingRuleOp = dayOps.some(
              (op) => op.op === 'set_weekday_rule' && op.weekday === explicitRule.weekday
            );
            if (mode === 'regenerate_with_patch') {
              inputPatch = inputPatch || {};
              inputPatch.weekdayOverrides = {
                ...(plan.input.weekdayOverrides || {}),
                ...(inputPatch.weekdayOverrides || {}),
                [explicitRule.weekday]: {
                  durationMin: explicitRule.durationMin,
                  focus: explicitRule.focus,
                  label: `${WEEKDAY_ZH_LIST[explicitRule.weekday]}定制 ${
                    explicitRule.durationMin >= 120 && explicitRule.durationMin % 60 === 0
                      ? `${explicitRule.durationMin / 60}h`
                      : `${explicitRule.durationMin}m`
                  }`,
                },
              };
            } else if (explicitRule.isRecurring && !hasMatchingRuleOp) {
              dayOps.push({
                op: 'set_weekday_rule',
                weekday: explicitRule.weekday,
                durationMin: explicitRule.durationMin,
                focus: explicitRule.focus,
                label: `${WEEKDAY_ZH_LIST[explicitRule.weekday]}定制 ${
                  explicitRule.durationMin >= 120 && explicitRule.durationMin % 60 === 0
                    ? `${explicitRule.durationMin / 60}h`
                    : `${explicitRule.durationMin}m`
                }`,
              });
            }
          }
        }

        // Truthfulness Guardrail C: explicit weeklyHours & multi-week weekday duration caps
        if (explicitWeeklyHours !== null && explicitWeeklyHours !== plan.input.weeklyHours) {
          mode = 'regenerate_with_patch';
          inputPatch = { ...(inputPatch || {}), weeklyHours: explicitWeeklyHours };
        }
        if (explicitWeekdayCap && !explicitWeekdayCap.isSingleWeek) {
          mode = 'regenerate_with_patch';
          inputPatch = {
            ...(inputPatch || {}),
            coachNotes: mergeCoachNotesWithWeekdayCap(
              inputPatch?.coachNotes || plan.input.coachNotes,
              explicitWeekdayCap.capMin
            ),
          };
        }

        // Truthfulness Guardrail D: if user explicitly wrote an exact single-day NxMm interval formula
        // (e.g. "把这周六改成 2×25m 88% 甜区巡航"), never let a generic `replace_workout` discard their exact NxMm prescription!
        const weekDaysForGuard = plan.days.filter((d) => d.weekIndex === focusWeek);
        const exactCustomOp =
          !stimulusIntent?.isGlobal
            ? extractSingleDayCustomIntervalOp(feedback, weekDaysForGuard, mentionedWeekdays)
            : null;
        if (exactCustomOp && exactCustomOp.op === 'set_custom_workout') {
          const hasCustomOnDate = dayOps.some(
            (op) => op.op === 'set_custom_workout' && op.date === exactCustomOp.date
          );
          if (!hasCustomOnDate) {
            mode = 'patch_days';
            const filtered = dayOps.filter(
              (op) => !(op.op === 'replace_workout' && op.date === exactCustomOp.date)
            );
            dayOps.length = 0;
            dayOps.push(...filtered, exactCustomOp);
          }
        }

        if ((mode === 'patch_days' && dayOps.length > 0) || (mode === 'regenerate_with_patch' && inputPatch)) {
          return {
            mode,
            reply:
              typeof parsed.reply === 'string' && parsed.reply.trim()
                ? sanitizeRideReviewText(parsed.reply.trim())
                : isEn
                  ? 'Updated your workouts and daily nutrition targets based on your feedback.'
                  : '已按你的修改意见更新对应训练课表与营养预算。',
            dayOps,
            inputPatch,
            live: true,
          };
        }
      }
    } catch {
      // fall through to deterministic parser below
    }
  }

  // Deterministic revision fallback so feedback ALWAYS works cleanly even without LLM
  if (explicitRule?.removeOverride) {
    const nextOv = { ...(plan.input.weekdayOverrides || {}) };
    delete nextOv[explicitRule.weekday];
    return {
      mode: 'regenerate_with_patch',
      reply: isEn
        ? `Removed the fixed ${WEEKDAY_EN_LIST[explicitRule.weekday]} ride rule and rebalanced the weekly load and nutrition targets.`
        : `已取消每${WEEKDAY_ZH_LIST[explicitRule.weekday]}的固定长骑绑定，全周期恢复为灵活均衡排课并同步重算前后训练日负荷与营养预算。`,
      dayOps: [],
      inputPatch: { weekdayOverrides: nextOv },
      live: false,
    };
  }
  if (explicitWeeklyHours !== null && explicitWeeklyHours !== plan.input.weeklyHours) {
    return {
      mode: 'regenerate_with_patch',
      reply: isEn
        ? `Adjusted weekly training volume to ${explicitWeeklyHours}h across the plan while preserving ≥48h recovery between quality sessions.`
        : `已将全周期每周目标训练量调整为 ${explicitWeeklyHours} 小时，有氧容量与周末长骑已按新周量重新平衡，高强度间歇严格保持合理刺激上限与 ≥48h 恢复间隔。`,
      dayOps: [],
      inputPatch: { weeklyHours: explicitWeeklyHours },
      live: false,
    };
  }
  if (explicitWeekdayCap && !explicitWeekdayCap.isSingleWeek) {
    return {
      mode: 'regenerate_with_patch',
      reply: isEn
        ? `Capped Mon–Fri weekday sessions at ${explicitWeekdayCap.capMin} min across the plan and shifted endurance volume to the weekend.`
        : `已将全周期周中工作日（周一至周五）单次骑行严格压缩至 ${explicitWeekdayCap.capMin} 分钟以内，保留高效率核心主课并将有氧耐力合理分配至周末。`,
      dayOps: [],
      inputPatch: {
        coachNotes: mergeCoachNotesWithWeekdayCap(plan.input.coachNotes, explicitWeekdayCap.capMin),
      },
      live: false,
    };
  }
  if (stimulusIntent?.isGlobal) {
    return {
      mode: 'regenerate_with_patch',
      reply: isEn
        ? `Increased ${STIMULUS_EMPHASIS_EN_LABELS[stimulusIntent.emphasis]} focus across the plan with progressive intervals and ≥48h recovery spacing.`
        : `已按你的意见提高全周期「${stimulusIntent.labelZh}」主课占比：在基础期、强化期与模拟期排入随周阶梯递进的 ${stimulusIntent.labelZh} 专项间歇，同时严格保持高强度课 ≥48 小时恢复间隔并保留你原有的固定训练习惯。`,
      dayOps: [],
      inputPatch: {
        stimulusEmphasis: stimulusIntent.emphasis,
        coachNotes: mergeCoachNotesForStimulus(plan.input.coachNotes, stimulusIntent.emphasis),
      },
      live: false,
    };
  }
  const txt = feedback.trim();
  if (mentionsBackToBack) {
    const enableB2B = !/不要|不连练|隔天|避免连续/.test(txt);
    return {
      mode: 'regenerate_with_patch',
      reply: isEn
        ? enableB2B
          ? 'Enabled back-to-back 2-day overload blocks (Day 1 quality + Day 2 fatigued endurance, followed by recovery).'
          : 'Restored ≥48h recovery spacing between hard sessions.'
        : enableB2B
          ? '已为你开启双日背靠背负荷块模式：首日安排高强度质量主课、次日衔接疲劳态稳态续航，随后强制留出恢复窗口（严禁连续3天高负荷及破坏赛前72h减量）。'
          : '已恢复高强度课至少间隔 48 小时的标准恢复保护，避免连续高负荷叠加。',
      dayOps: [],
      inputPatch: { allowBackToBack: enableB2B },
      live: false,
    };
  }

  const weekDays = plan.days.filter((d) => d.weekIndex === focusWeek);
  const dayOps: PlanRevisionOp[] = [];
  const singleDayCustomOp = extractSingleDayCustomIntervalOp(txt, weekDays, mentionedWeekdays);

  if (singleDayCustomOp) {
    dayOps.push(singleDayCustomOp);
  } else if (explicitRule) {
    dayOps.push({
      op: 'set_weekday_rule',
      weekday: explicitRule.weekday,
      durationMin: explicitRule.durationMin,
      focus: explicitRule.focus,
      label: `${WEEKDAY_ZH_LIST[explicitRule.weekday]}定制 ${
        explicitRule.durationMin >= 120 && explicitRule.durationMin % 60 === 0
          ? `${explicitRule.durationMin / 60}h`
          : `${explicitRule.durationMin}m`
      }`,
      applyWeeks: explicitRule.isRecurring ? undefined : [focusWeek],
    });
  } else if (/互换|调换|挪到|改到/.test(txt) && mentionedWeekdays.length >= 2) {
    const da = weekDays.find((d) => d.weekday === mentionedWeekdays[0]);
    const db = weekDays.find((d) => d.weekday === mentionedWeekdays[1]);
    if (da && db) {
      dayOps.push({ op: 'swap_day', dateA: da.date, dateB: db.date });
    }
  } else if (/休息|出差|没空|不骑|停一天/.test(txt) && mentionedWeekdays.length >= 1) {
    const isStrength = /力量/.test(txt);
    for (const wd of mentionedWeekdays) {
      const target = weekDays.find((d) => d.weekday === wd);
      if (target) dayOps.push({ op: 'set_rest', date: target.date, isStrength, reason: txt.slice(0, 80) });
    }
  } else if (/周末.*(?:短|压缩|减|改到|不超过)|长骑.*(?:短|压缩|小时|h)/i.test(txt)) {
    const hm = txt.match(/(\d+(?:\.\d+)?)\s*(?:小时|h)/i);
    const minM = txt.match(/(\d{2,3})\s*(?:分|m)/i);
    const durMin = hm ? Math.round(parseFloat(hm[1]) * 60) : minM ? parseInt(minM[1], 10) : 120;
    const longTarget = [...weekDays].reverse().find((d) => d.dayType === 'long' || d.weekday >= 6);
    if (longTarget) {
      dayOps.push({
        op: 'set_weekday_rule',
        weekday: longTarget.weekday,
        durationMin: Math.max(45, Math.min(240, durMin)),
        focus: 'endurance',
        label: `周末长骑 ${durMin >= 120 && durMin % 60 === 0 ? `${durMin / 60}h` : `${durMin}m`}`,
        applyWeeks: /每周|固定/.test(txt) ? undefined : [focusWeek],
      });
    }
  } else if (/工作日|周中/.test(txt) && /(?:不超过|最多|压缩|以内|分钟|小时|h)/i.test(txt)) {
    const minM = txt.match(/(\d{2,3})\s*(?:分|m)/i);
    const capMin = minM ? parseInt(minM[1], 10) : 60;
    for (const d of weekDays) {
      if (d.weekday <= 5 && d.workout && d.workout.duration_seconds > capMin * 60 + 300) {
        dayOps.push({
          op: 'replace_workout',
          date: d.date,
          targetCategory: d.dayType === 'quality' ? 'sweetspot' : 'endurance',
          durationMin: capMin,
          focusNote: `工作日单次时长控制在 ${capMin} 分钟内`,
        });
      }
    }
  } else if (/模拟|路书|gpx/i.test(txt) && plan.input.gpxProfile) {
    const qTarget =
      (mentionedWeekdays[0] && weekDays.find((d) => d.weekday === mentionedWeekdays[0])) ||
      (plan.input.gpxProfile.estimatedFinishMin > 95
        ? weekDays.find((d) => d.dayType === 'long')
        : undefined) ||
      weekDays.find((d) => d.dayType === 'quality') ||
      weekDays.find((d) => d.dayType !== 'rest');
    if (qTarget) {
      dayOps.push({
        op: 'replace_workout',
        date: qTarget.date,
        targetCategory: 'gpx_sim',
        focusNote: '按你的要求排入 GPX 1:1 全程赛道模拟课',
      });
    }
  } else if (/低踏频|爬坡|甜区|阈值|vo2|无氧|冲刺|恢复|轻松/i.test(txt)) {
    const targetCat:
      | 'recovery'
      | 'endurance'
      | 'tempo'
      | 'sweetspot'
      | 'threshold'
      | 'vo2max'
      | 'anaerobic'
      | 'sprint' = /恢复|轻松|排酸/.test(txt)
      ? 'recovery'
      : /vo2|摄氧/i.test(txt) && !/不要|别|去掉|换掉.*vo2/i.test(txt)
        ? 'vo2max'
        : /无氧/.test(txt)
          ? 'anaerobic'
          : /冲刺/.test(txt)
            ? 'sprint'
            : /低踏频|爬坡/.test(txt)
              ? 'threshold'
              : /阈值/.test(txt)
                ? 'threshold'
                : 'sweetspot';
    const targetDay =
      (mentionedWeekdays[0] && weekDays.find((d) => d.weekday === mentionedWeekdays[0])) ||
      weekDays.find((d) => d.dayType === 'quality') ||
      weekDays.find((d) => d.dayType !== 'rest');
    if (targetDay) {
      dayOps.push({
        op: 'replace_workout',
        date: targetDay.date,
        targetCategory: targetCat,
        durationMin: targetDay.workout ? Math.round(targetDay.workout.duration_seconds / 60) : 60,
        focusNote: txt.slice(0, 90),
      });
    }
  } else if (/降|轻松|太难|太累|太狠|减量|easier|lighter|too hard|reduce|fatigue|tired/i.test(txt)) {
    dayOps.push({ op: 'scale_week_intensity', weekIndex: focusWeek, direction: 'easier' });
  } else if (/加难|太轻|太简单|加强度|狠一点|harder|tougher|more intense/i.test(txt)) {
    dayOps.push({ op: 'scale_week_intensity', weekIndex: focusWeek, direction: 'harder' });
  } else {
    dayOps.push({ op: 'scale_week_intensity', weekIndex: focusWeek, direction: 'easier' });
  }

  return {
    mode: 'patch_days',
    reply: isEn
      ? explicitRule
        ? `Updated ${explicitRule.isRecurring ? 'weekly ' : `Week ${focusWeek} `}${WEEKDAY_EN_LIST[explicitRule.weekday]} to ${explicitRule.durationMin} min progressive structure and rebalanced adjacent recovery days and nutrition budgets.`
        : `Got it — rebalanced Week ${focusWeek} workouts, recovery spacing, and daily nutrition budgets.`
      : explicitRule
      ? `已将${explicitRule.isRecurring ? '每周' : `第 ${focusWeek} 周`}${WEEKDAY_ZH_LIST[explicitRule.weekday]}排为${
          explicitRule.progressiveDuration
            ? '随周期递进的长距离主课'
            : ` ${
                explicitRule.durationMin >= 120 && explicitRule.durationMin % 60 === 0
                  ? `${explicitRule.durationMin / 60} 小时`
                  : `${explicitRule.durationMin} 分钟`
              }周期递进课表（每周结构随阶段进阶不重复）`
        }，并已全局联动重排全周前后相邻训练日（相邻日自动转为恢复/轻激活、高强度质量课拉开 ≥48h 间距、同步重算每日营养预算）。`
      : `收到你的意见，已联动重排第 ${focusWeek} 周课表与前后相邻训练日的强度恢复节奏，并同步更新了每日热量与碳水预算。`,
    dayOps,
    live: false,
  };
}

/**
 * Composes 2–3 bespoke native %FTP workouts tailored directly to the user's specific coachNotes,
 * GPX route climbs, or 90-day limiter during plan generation — treating the static catalog as a
 * structural reference rather than a rigid pool.
 */
export async function composeCustomWorkoutsForPlan(
  plan: TrainingPlan,
  audit90d?: TrainingAudit30d,
  locale: 'zh' | 'en' = 'zh',
  options?: { deterministicOnly?: boolean }
): Promise<PlanRevisionOp[]> {
  if (options?.deterministicOnly) return [];
  const isEn = locale === 'en';
  const hasCustomIntent = Boolean(
    plan.input.coachNotes?.trim() ||
      plan.input.gpxProfile ||
      plan.input.goalMode === 'improvement' ||
      plan.input.goalMode === 'weekly_free'
  );
  if (!hasCustomIntent) return [];

  // Pick up to 3 signature quality/long slots in Weeks 1–2 (skipping race day, taper, gpx_route_sim, or explicit weekday overrides)
  const targetSlots = plan.days
    .filter(
      (d) =>
        d.weekIndex <= 2 &&
        d.phase !== 'Taper' &&
        (d.dayType === 'quality' || d.dayType === 'long') &&
        d.stimulusTag !== 'race_day' &&
        d.stimulusTag !== 'milestone_retest' &&
        d.stimulusTag !== 'gpx_route_sim' &&
        !d.stimulusTag.startsWith('weekday_override_')
    )
    .slice(0, 3);

  if (targetSlots.length === 0) return [];

  const slotLines = targetSlots
    .map((d) =>
      isEn
        ? `- date="${d.date}" (W${d.weekIndex} ${WEEKDAY_EN_LIST[d.weekday]}, ${d.phase}, target ~${Math.round((d.workout?.duration_seconds || 3600) / 60)}m)`
        : `- date="${d.date}" (W${d.weekIndex} ${WEEKDAY_ZH_LIST[d.weekday]}, ${d.phase}, 目标时长约 ${Math.round(
            (d.workout?.duration_seconds || 3600) / 60
          )}m, 当前参考课="${d.title}", 目的="${d.purpose}")`
    )
    .join('\n');

  const gpxText = formatGpxProfileForPrompt(plan.input.gpxProfile, locale);
  const limiterText = audit90d?.abilityProfile
    ? isEn
      ? `90d profile: ${audit90d.abilityProfile.riderTypeEn || 'All-Rounder'}, strength ${DIM_EN_SHORT[audit90d.abilityProfile.strength.key] || audit90d.abilityProfile.strength.key}, #1 limiter ${DIM_EN_SHORT[audit90d.abilityProfile.limiter.key] || audit90d.abilityProfile.limiter.key}`
      : `90天画像：${audit90d.abilityProfile.riderType}，优势 ${audit90d.abilityProfile.strength.shortLabel}，第一短板 ${audit90d.abilityProfile.limiter.label}`
    : '';

  const res = await callStepFunChat({
    system: isEn
      ? [
          'You are a CyclingHub workout architect. Compose 2–3 bespoke native %FTP workouts tailored to the athlete’s goal, GPX climbs, and 90d limiter.',
          'Requirements: 1) Clear English workout name matching exact block durations and %FTP (e.g., "Low-Cadence Climb Sweet Spot | 3×14m @ 88% (70rpm)"). 2) Standard blocks: Warmup/Cooldown {"type":"Warmup","durationMin":10,"powerLowPct":50,"powerHighPct":70}, SteadyState {"type":"SteadyState","durationMin":60,"powerPct":68,"cadence":90}, IntervalsT {"type":"IntervalsT","repeat":3,"onMin":12,"offMin":4,"onPowerPct":90,"offPowerPct":56,"cadence":72}. Total duration within ±10 min of target. 3) Crisp 2-sentence English coach note in description. 4) Output ONLY strictly valid JSON: {"customDays":[{"date":"YYYY-MM-DD","focusNote":"1-line rationale","workout":{"name":"...","description":"...","category":"sweetspot|threshold|vo2max|endurance|tempo|anaerobic|sprint","blocks":[...]}}]}.',
          EN_ONLY_GUARD,
        ].join('\n')
      : [
      '你是 CyclingHub 功率训练课表编排师。请根据车手的具体目标、GPX 路书地形、90 天短板和个人诉求，为下面 2–3 个核心训练日原创编排专属的原生 `%FTP` 结构化课表（现有参考课仅作时长与结构参考，请完全以车手需求为第一优先）。',
      '要求：',
      '1. 每节课使用清晰的中文名称（含组数/强度/踏频亮点，如「高山低踏频爬坡甜区｜3×14m @ 88% (70rpm)」），且标题中的总时长、组数与 %FTP 必须与下方 blocks 严格一致！',
      '2. blocks 必须严格使用标准字段名：Warmup/Cooldown 用 `{"type":"Warmup","durationMin":10,"powerLowPct":50,"powerHighPct":70}`，SteadyState 用 `{"type":"SteadyState","durationMin":60,"powerPct":68,"cadence":90}`，IntervalsT 用 `{"type":"IntervalsT","repeat":3,"onMin":12,"offMin":4,"onPowerPct":90,"offPowerPct":56,"cadence":72}`；总时长严格贴合对应 slot 的目标时长（±10 分钟内）；',
      '3. 每节课的 workout.description 必须是车手一眼能看懂的 2–3 句中文教练笔记（严禁英文或空洞套话），格式如：「周期第X天（第W周·阶段名）｜本周质量课 #1（若力量同日需点明 + 力量同日）。主课执行 3×15m @98% (206 W) 持续阈值，共 45 分钟 Z4 推高 FTP 上限。建议第 1 组微控瓦数（若力量同日则提示先骑车、隔 4 小时以上再练力量且下肢留 1–2 次余力不力竭），骑后立刻补碳水与蛋白。」；',
      '4. 严格只输出合法 JSON：{"customDays":[{"date":"YYYY-MM-DD","focusNote":"一句说明为何按车手需求这样编排","workout":{"name":"...","description":"...","category":"sweetspot|threshold|vo2max|endurance|tempo|anaerobic|sprint","blocks":[...]}}]}',
    ].join('\n'),
    user: isEn
      ? [
          `Plan: ${plan.input.raceName} (${plan.input.goalMode || 'race'})`,
          `Athlete: FTP ${plan.input.ftp}W, weight ${plan.input.weightKg}kg`,
          limiterText,
          plan.input.coachNotes ? `Constraints: ${plan.input.coachNotes}` : '',
          gpxText,
          `Target slots:\n${slotLines}`,
        ]
          .filter(Boolean)
          .join('\n')
      : [
      `计划名称：${plan.input.raceName}（${
        plan.input.goalMode === 'weekly_free'
          ? '本周自由排课'
          : plan.input.goalMode === 'improvement'
            ? '个人短板提升'
            : '赛事/赛段备赛'
      }）`,
      `车手参数：FTP ${plan.input.ftp}W，体重 ${plan.input.weightKg}kg`,
      limiterText,
      plan.input.coachNotes ? `车手明确需求与约束（第一优先）：${plan.input.coachNotes}` : '',
      gpxText,
      `待原创编排的核心训练日：\n${slotLines}`,
    ]
      .filter(Boolean)
      .join('\n'),
    maxTokens: 2400,
    timeoutMs: 18000,
    reasoningEffort: 'low',
  });

  if (!res.live || !res.text) return [];
  try {
    const cleaned = res.text.replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
    const first = cleaned.indexOf('{');
    const last = cleaned.lastIndexOf('}');
    if (first < 0 || last <= first) return [];
    const parsed = JSON.parse(cleaned.slice(first, last + 1));
    const allowedDates = new Set(targetSlots.map((d) => d.date));
    const ops: PlanRevisionOp[] = [];
    if (Array.isArray(parsed.customDays)) {
      for (const item of parsed.customDays) {
        if (!item || !allowedDates.has(String(item.date)) || !item.workout || !Array.isArray(item.workout.blocks)) {
          continue;
        }
        ops.push({
          op: 'set_custom_workout',
          date: String(item.date),
          workout: item.workout,
          focusNote: typeof item.focusNote === 'string' ? item.focusNote.slice(0, 120) : undefined,
        });
      }
    }
    return ops;
  } catch {
    return [];
  }
}

