/**
 * Unified Periodization & Card-Builder Tools for Daily Coach and Race Plan Studio.
 *
 * Strictly zero regexes and zero Strava-derived telemetry leaks: callers MUST pass
 * `filterLlmEligibleActivities(...)` so `isStravaDerived === true` never enters diagnostics or LLM output.
 */
import type {
  ActivityRecord,
  CoachChatPlanPreviewCardData,
  CoachChatRideReviewCardData,
  CoachChatWeekPlanCardData,
  CoachChatWeekPlanDay,
  CoachGoalMode,
  CoachMemoryProfile,
  CoachReplyChoiceOption,
  CoachReplyStatusChip,
  CoachStructuredCard,
  HexagonDimensionKey,
  PlanStimulusEmphasis,
  RacePlanInput,
  ScheduledWorkoutItem,
  TrainingAudit30d,
  TrainingPlan,
  Workout,
} from '../../../src/types.ts';
import { estimateWorkoutTssAndKj, getMondayOfWeekYmd, addDaysYmd } from '../../engines/calendarEngine.ts';
import { buildLast30DaysAudit } from '../../engines/trainingAudit.ts';
import { generateRacePlan } from '../../engines/racePlanEngine.ts';
import { estimateCurrentFtp } from '../../engines/ftpEstimator.ts';
import type { StepFunToolDef } from './fuelPantryTools.ts';

const VALID_GOAL_MODES = new Set<CoachGoalMode>(['weekly_free', 'improvement', 'race']);
const VALID_LIMITERS = new Set<HexagonDimensionKey>([
  'sprint',
  'anaerobic',
  'vo2max',
  'threshold',
  'durability',
  'climbing',
]);
const VALID_STIMULUS = new Set<PlanStimulusEmphasis>([
  'vo2max',
  'threshold',
  'sweetspot',
  'climbing',
  'anaerobic',
  'sprint',
  'durability',
  'recovery',
]);

export const TOOL_DIAGNOSE_FTP_AND_LIMITERS: StepFunToolDef = {
  type: 'function',
  function: {
    name: 'diagnose_ftp_and_limiters',
    description:
      'Run a deterministic diagnostic of the rider’s 6-dimension power profile (primary limiter & strength), 90-day power distribution (5s/1m/5m/20m), eFTP vs current FTP, weekly hours, CTL/TSB, and habitual riding days. Call this when the rider asks to boost FTP, assess weaknesses, or choose a 4-week training block.',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
};

export const TOOL_GENERATE_TRAINING_PLAN_PREVIEW: StepFunToolDef = {
  type: 'function',
  function: {
    name: 'generate_training_plan_preview',
    description:
      'Generate a real multi-week periodized training plan preview (or 7-day weekly block) saved to the rider’s shared `activePlan` draft (`appliedToCalendar: false`), identical to the Calendar "4-Wk Build / Race Plan" studio. Call this once the rider confirms which 4-week strategy/limiter they want, so the chat shows a Plan Preview Card + Week 1 mini week card with 1-click Apply to Calendar.',
    parameters: {
      type: 'object',
      properties: {
        goalMode: {
          type: 'string',
          enum: ['improvement', 'weekly_free'],
          description: 'Use "improvement" for a 4–8 week limiter/FTP build or "weekly_free" for a 1-week flexible block.',
        },
        durationWeeks: {
          type: 'number',
          description: 'Block length in weeks (1 for weekly_free; 4, 6, or 8 for improvement). Defaults to 4.',
        },
        targetLimiter: {
          type: 'string',
          enum: ['threshold', 'vo2max', 'climbing', 'durability', 'anaerobic', 'sprint'],
          description: 'Primary limiter / focus dimension to build.',
        },
        stimulusEmphasis: {
          type: 'string',
          enum: ['vo2max', 'threshold', 'sweetspot', 'climbing', 'anaerobic', 'sprint', 'durability', 'recovery'],
          description: 'Optional physiological emphasis (e.g. "sweetspot" for threshold/SST base, "vo2max" for ceiling push).',
        },
        weeklyHours: {
          type: 'number',
          description: 'Optional weekly riding hours (3–25); defaults to rider’s 90d habitual weekly hours.',
        },
        availableDays: {
          type: 'array',
          items: { type: 'number' },
          description: 'Optional ISO weekday numbers 1=Mon..7=Sun.',
        },
        planName: {
          type: 'string',
          description: 'Short clear title for the plan preview (<=44 chars).',
        },
      },
      required: ['goalMode'],
    },
  },
};

export const PERIODIZATION_DAILY_COACH_TOOLS: StepFunToolDef[] = [
  TOOL_DIAGNOSE_FTP_AND_LIMITERS,
  TOOL_GENERATE_TRAINING_PLAN_PREVIEW,
];

function getIsoWeekdayFromYmd(ymd: string): number {
  const ms = Date.parse(`${ymd.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(ms)) return 1;
  const days = Math.floor(ms / 86400000);
  return (((days + 3) % 7) + 7) % 7 + 1;
}

function estimateSingleWorkoutTss(w: Workout | null | undefined): number {
  if (!w) return 0;
  return Math.round(estimateWorkoutTssAndKj(w, 200).tss || 0);
}

/**
 * Builds a clean Monday–Sunday 7-slot mini week card from a TrainingPlan week.
 */
export function buildWeekPlanCardFromPlanDays(params: {
  plan: TrainingPlan;
  weekIndex?: number;
  locale?: 'zh' | 'en';
}): CoachChatWeekPlanCardData | null {
  const { plan, locale = 'zh' } = params;
  const isEn = locale === 'en';
  const targetWeek = params.weekIndex || 1;
  const weekDays = (plan.days || []).filter((d) => d.weekIndex === targetWeek);
  if (weekDays.length === 0) return null;

  const anchorDate = weekDays[0].date;
  const startDate = getMondayOfWeekYmd(anchorDate);
  const endDate = addDaysYmd(startDate, 6);
  const byDate = new Map(weekDays.map((d) => [d.date, d]));

  const days: CoachChatWeekPlanDay[] = [];
  let totalTss = 0;
  let totalDurationMin = 0;

  for (let i = 0; i < 7; i++) {
    const date = addDaysYmd(startDate, i);
    const weekday = i + 1;
    const item = byDate.get(date);
    if (!item || item.dayType === 'rest' || !item.workout) {
      days.push({
        date,
        weekday,
        title: isEn ? 'Rest' : '休息',
        durationMin: 0,
        tss: 0,
        isRest: true,
        workout: null,
      });
      continue;
    }
    const durationMin = Math.round((item.workout.duration_seconds || 0) / 60);
    const tss = estimateSingleWorkoutTss(item.workout);
    totalTss += tss;
    totalDurationMin += durationMin;
    days.push({
      date,
      weekday,
      title: item.title || item.workout.name,
      category: item.workout.category || item.dayType,
      durationMin,
      tss,
      isRest: false,
      workout: item.workout,
    });
  }

  return {
    weekLabel: isEn ? `Week ${targetWeek}` : `第 ${targetWeek} 周`,
    startDate,
    endDate,
    totalTss,
    totalDurationMin,
    days,
    source: 'plan_preview',
    planId: plan.id,
    applied: Boolean(plan.appliedToCalendar),
  };
}

/**
 * Builds a clean Monday–Sunday 7-slot mini week card from scheduled calendar receipt entries.
 */
export function buildWeekPlanCardFromScheduledEntries(params: {
  entries: Array<{
    date: string;
    title: string;
    category?: string;
    durationMin: number;
    workout: Workout;
  }>;
  locale?: 'zh' | 'en';
}): CoachChatWeekPlanCardData | null {
  const { entries, locale = 'zh' } = params;
  if (!entries || entries.length < 2) return null;
  const isEn = locale === 'en';
  const sorted = [...entries].sort((a, b) => a.date.localeCompare(b.date));
  const startDate = getMondayOfWeekYmd(sorted[0].date);
  const endDate = addDaysYmd(startDate, 6);

  const byDate = new Map<string, (typeof entries)[number]>();
  for (const e of sorted) {
    if (e.date >= startDate && e.date <= endDate && !byDate.has(e.date)) {
      byDate.set(e.date, e);
    }
  }
  if (byDate.size < 2) {
    // Fallback: span from first entry's Monday to 7 days covering the most entries
    byDate.clear();
    for (const e of sorted.slice(0, 7)) {
      if (!byDate.has(e.date)) byDate.set(e.date, e);
    }
  }

  const days: CoachChatWeekPlanDay[] = [];
  let totalTss = 0;
  let totalDurationMin = 0;

  for (let i = 0; i < 7; i++) {
    const date = addDaysYmd(startDate, i);
    const weekday = getIsoWeekdayFromYmd(date);
    const entry = byDate.get(date);
    if (!entry) {
      days.push({
        date,
        weekday,
        title: isEn ? 'Rest' : '休息',
        durationMin: 0,
        tss: 0,
        isRest: true,
        workout: null,
      });
      continue;
    }
    const tss = estimateSingleWorkoutTss(entry.workout);
    totalTss += tss;
    totalDurationMin += entry.durationMin;
    days.push({
      date,
      weekday,
      title: entry.title,
      category: entry.category || entry.workout.category,
      durationMin: entry.durationMin,
      tss,
      isRest: false,
      workout: entry.workout,
    });
  }

  return {
    weekLabel: isEn ? `${startDate.slice(5)} – ${endDate.slice(5)}` : `${startDate.slice(5)} – ${endDate.slice(5)}`,
    startDate,
    endDate,
    totalTss,
    totalDurationMin,
    days,
    source: 'scheduled',
    applied: true,
  };
}

export function buildPlanPreviewCardData(params: {
  plan: TrainingPlan;
  locale?: 'zh' | 'en';
}): CoachChatPlanPreviewCardData {
  const { plan, locale = 'zh' } = params;
  const startDate = plan.days[0]?.date || plan.input.startDate || '';
  const endDate = plan.days[plan.days.length - 1]?.date || plan.input.raceDate || startDate;
  return {
    planId: plan.id,
    planName: plan.input.raceName,
    goalMode: plan.input.goalMode || 'improvement',
    targetLimiter: plan.input.targetLimiter,
    stimulusEmphasis: plan.input.stimulusEmphasis,
    totalWeeks: plan.totalWeeks,
    weeklyHours: plan.input.weeklyHours,
    startDate,
    endDate,
    phases: (plan.phases || []).map((p) => ({
      phase: p.phase,
      label: p.label,
      weeks: p.weeks,
    })),
    applied: Boolean(plan.appliedToCalendar),
    week1: buildWeekPlanCardFromPlanDays({ plan, weekIndex: 1, locale }),
  };
}

/**
 * Strictly non-Strava ride summary card for post-ride coaching bubbles.
 */
export function buildRideReviewCardData(
  activity: ActivityRecord | null | undefined
): CoachChatRideReviewCardData | null {
  if (!activity || activity.isStravaDerived) return null;
  const movingSec = Math.max(0, Math.round(activity.movingSec || 0));
  if (movingSec <= 0) return null;
  const npWatts = Math.round(activity.npWatts || activity.avgWatts || 0);
  const avgHr =
    typeof activity.avgHr === 'number' && Number.isFinite(activity.avgHr) && activity.avgHr > 30
      ? Math.round(activity.avgHr)
      : null;
  const ef = npWatts > 0 && avgHr ? Math.round((npWatts / avgHr) * 100) / 100 : null;
  const decouplingPct =
    typeof activity.decouplingPct === 'number' && Number.isFinite(activity.decouplingPct)
      ? Math.round(activity.decouplingPct * 10) / 10
      : null;

  return {
    activityId: activity.id,
    date: activity.date,
    name: activity.name,
    movingSec,
    distanceKm: Math.round((activity.distanceKm || 0) * 10) / 10,
    elevationM: Math.round(activity.elevationM || 0),
    npWatts,
    intensityFactor: Math.round((activity.intensityFactor || 0) * 100) / 100,
    tss: Math.round(activity.tss || 0),
    workKj: Math.round(activity.workKj || 0),
    avgHr,
    decouplingPct,
    ef,
  };
}

export interface BoostFtpDiagnosisResult {
  reply: string;
  structuredCard: CoachStructuredCard;
  recommendedStimulus: 'sweetspot' | 'vo2max';
}

/**
 * Deterministic diagnostic + A/B 4-week FTP strategy builder for the「希望提升 FTP」flow.
 * Guarantees accurate 6-dim limiter chips, 90d power data, CTL/TSB (omitted when Strava-isolated),
 * and two actionable `plan_generate` strategy cards that execute in <500ms on confirm.
 */
export function buildBoostFtpDiagnosisCard(params: {
  activities: ActivityRecord[];
  ftp: number;
  weightKg: number;
  gender?: 'M' | 'F';
  todayYmd: string;
  ctl: number | null;
  tsb: number | null;
  loadHistoryUnavailable?: boolean;
  locale?: 'zh' | 'en';
  audit?: TrainingAudit30d | null;
}): BoostFtpDiagnosisResult {
  const {
    activities,
    ftp,
    weightKg,
    todayYmd,
    ctl,
    tsb,
    loadHistoryUnavailable = false,
    locale = 'zh',
  } = params;
  const isEn = locale === 'en';
  const eligible = (activities || []).filter((a) => !a.isStravaDerived);
  const audit =
    params.audit ||
    buildLast30DaysAudit(eligible, ftp, weightKg, Date.parse(`${todayYmd}T12:00:00Z`) || Date.now());
  const est = estimateCurrentFtp({
    activities: eligible,
    currentFtp: ftp,
    weightKg,
    lookbackDays: 90,
  });

  const w90 = audit.window90d;
  const ab = audit.abilityProfile;
  const hp = audit.habitProfile;
  const avgWeeklyHours =
    hp?.typicalWeeklyHours && hp.typicalWeeklyHours >= 3
      ? Math.round(hp.typicalWeeklyHours * 2) / 2
      : w90?.avgWeeklyHours && w90.avgWeeklyHours >= 3
        ? Math.round(w90.avgWeeklyHours * 2) / 2
        : 6.5;
  const availableDays =
    hp?.inferredAvailableDays && hp.inferredAvailableDays.length >= 2
      ? hp.inferredAvailableDays
      : [2, 4, 6, 7];

  // For boosting FTP (aerobic threshold), evaluate aerobic FTP-relevant dimensions first
  // so 5s sprint or 1m anaerobic never contradicts VO2max / Threshold FTP prescriptions.
  const cp5m = w90?.cpPeaks90d?.find((p) => p.key === '300');
  const cp20m = w90?.cpPeaks90d?.find((p) => p.key === '1200');
  const ceilingRatio =
    cp5m && cp20m && cp20m.watts > 0 ? cp5m.watts / cp20m.watts : null;
  const AEROBIC_FTP_KEYS = new Set<HexagonDimensionKey>([
    'vo2max',
    'threshold',
    'durability',
    'climbing',
  ]);
  const aerobicDims = (ab?.dimensions || [])
    .filter((d) => d && AEROBIC_FTP_KEYS.has(d.key))
    .sort((a, b) => a.score - b.score);
  const rawLimiter =
    ab?.limiter && AEROBIC_FTP_KEYS.has(ab.limiter.key)
      ? ab.limiter
      : ab?.secondaryLimiter && AEROBIC_FTP_KEYS.has(ab.secondaryLimiter.key)
        ? ab.secondaryLimiter
        : aerobicDims[0] || null;
  const recommendVo2 =
    rawLimiter?.key === 'vo2max' ||
    (ceilingRatio !== null && ceilingRatio < 1.14);
  const rawShortZh =
    (rawLimiter as { shortLabel?: string; label?: string } | null)?.shortLabel ||
    (rawLimiter as { label?: string } | null)?.label;
  const ftpLimiterLabelZh = rawShortZh
    ? rawShortZh
    : ab?.limiter
      ? recommendVo2
        ? 'VO2max'
        : '乳酸阈值'
      : null;
  const ftpLimiterLabelEn = rawLimiter?.key
    ? rawLimiter.key.toUpperCase()
    : ab?.limiter
      ? recommendVo2
        ? 'VO2MAX'
        : 'THRESHOLD'
      : null;

  const statusChips: CoachReplyStatusChip[] = [];
  if (ftpLimiterLabelZh && ftpLimiterLabelEn) {
    statusChips.push({
      label: isEn ? 'FTP limiter' : '提瓦限速',
      value: isEn ? ftpLimiterLabelEn : ftpLimiterLabelZh,
      tone: 'caution',
    });
  }
  statusChips.push({
    label: isEn ? 'FTP / W/kg' : 'FTP',
    value: `${Math.round(ftp)}W · ${(ftp / Math.max(35, weightKg)).toFixed(2)}`,
    tone: 'neutral',
  });
  if (!loadHistoryUnavailable && est.estimatedFtp && est.estimatedFtp > ftp + 2) {
    statusChips.push({
      label: isEn ? '90d eFTP' : '90天 eFTP',
      value: `${Math.round(est.estimatedFtp)}W`,
      tone: 'good',
    });
  }
  if (!loadHistoryUnavailable && ctl !== null && tsb !== null && eligible.length >= 3) {
    statusChips.push({
      label: 'CTL / TSB',
      value: `${Math.round(ctl)} / ${tsb >= 0 ? `+${Math.round(tsb)}` : Math.round(tsb)}`,
      tone: tsb >= -10 ? 'good' : tsb >= -20 ? 'caution' : 'alert',
    });
  }
  if (!loadHistoryUnavailable && (w90?.avgWeeklyHours || audit.avgWeeklyHours) > 0) {
    const wkH = w90?.avgWeeklyHours || audit.avgWeeklyHours;
    statusChips.push({
      label: isEn ? '90d Avg' : '近90天周均',
      value: isEn ? `${wkH}h/wk` : `${wkH}h/周`,
      tone: 'neutral',
    });
  }

  const optionA: CoachReplyChoiceOption = {
    id: 'A',
    title: isEn ? '4-Wk Threshold / SST Base' : '4 周阈值 / 甜区筑基',
    detail: isEn
      ? `~${avgWeeklyHours}h/wk · 2x Sweet Spot / Threshold TiZ + steady Z2, Day 28 FTP retest`
      : `约 ${avgWeeklyHours}h/周 · 每周 2 节甜区/阈值拉长稳态续航，第 28 天复测`,
    recommended: !recommendVo2,
    actionKind: 'plan_generate',
    sendText: isEn
      ? 'I pick Option A — build my 4-week Threshold / Sweet Spot FTP plan.'
      : '我选方案A，帮我生成 4 周阈值/甜区筑基提瓦计划',
    planPreset: {
      goalMode: 'improvement',
      targetLimiter: 'threshold',
      stimulusEmphasis: 'sweetspot',
      durationWeeks: 4,
      weeklyHours: avgWeeklyHours,
      availableDays,
      planName: isEn ? '4-Wk Threshold / SST FTP Build' : '4 周阈值 / 甜区筑基提瓦',
    },
  };

  const optionB: CoachReplyChoiceOption = {
    id: 'B',
    title: isEn ? '4-Wk VO2max Ceiling Push' : '4 周 VO2max 拔顶',
    detail: isEn
      ? `~${avgWeeklyHours}h/wk · 3–5m VO2max ceiling blocks + aerobic flush, Day 28 retest`
      : `约 ${avgWeeklyHours}h/周 · 拉高 5m 最大摄氧天花板给 FTP 腾空间，第 28 天复测`,
    recommended: recommendVo2,
    actionKind: 'plan_generate',
    sendText: isEn
      ? 'I pick Option B — build my 4-week VO2max ceiling FTP plan.'
      : '我选方案B，帮我生成 4 周 VO2max 拔顶提瓦计划',
    planPreset: {
      goalMode: 'improvement',
      targetLimiter: 'vo2max',
      stimulusEmphasis: 'vo2max',
      durationWeeks: 4,
      weeklyHours: avgWeeklyHours,
      availableDays,
      planName: isEn ? '4-Wk VO2max Ceiling FTP Build' : '4 周 VO2max 拔顶提瓦',
    },
  };

  const limiterPhraseZh = ftpLimiterLabelZh
    ? `提瓦核心限速在「${ftpLimiterLabelZh}」`
    : '当前以 FTP 阈值推进为核心';
  const ratioNoteZh =
    ceilingRatio !== null
      ? `，近 90 天 5m/20m 比值约 ${ceilingRatio.toFixed(2)}`
      : '';
  const reply = isEn
    ? `Looked at your baseline${ftpLimiterLabelEn ? ` (FTP limiter: ${ftpLimiterLabelEn.toLowerCase()})` : ''}. Pick A for steady Threshold/SST duration or B to raise your VO2max ceiling first — confirming builds your 4-week preview right away. 🎯`
    : loadHistoryUnavailable
      ? `结合你的 FTP ${Math.round(ftp)}W（${(ftp / Math.max(35, weightKg)).toFixed(2)} W/kg），我给你拆了两条 4 周提瓦路线 🎯 选好点确认，立刻生成可预览/一键应用日历的 4 周课表。`
      : `看了你的近 90 天底子和状态，${limiterPhraseZh}${ratioNoteZh}，${
          recommendVo2 ? '建议优先拔高 VO2max 天花板再推阈值' : '建议先用甜区和阈值筑牢稳态续航'
        } 🎯 点选 A 或 B 确认，我立刻生成 4 周课表预览。`;

  return {
    reply,
    recommendedStimulus: recommendVo2 ? 'vo2max' : 'sweetspot',
    structuredCard: {
      statusChips: statusChips.slice(0, 5),
      options: [optionA, optionB],
      bailoutRule: isEn
        ? 'Keep weekly quality capped at 2 sessions with ≥48h between hard days.'
        : '每周最多 2 节质量课，两节高强度之间至少间隔 48 小时恢复。',
    },
  };
}

export interface PeriodizationToolRuntime {
  tools: StepFunToolDef[];
  execute: (name: string, args: Record<string, unknown>) => Record<string, unknown>;
  getGeneratedPlan: () => TrainingPlan | null;
  getInvocations: () => Array<{ name: string; args: Record<string, unknown> }>;
}

export function createPeriodizationToolRuntime(params: {
  todayYmd: string;
  ftp: number;
  weightKg: number;
  gender?: 'M' | 'F';
  activities: ActivityRecord[];
  scheduledWorkouts?: ScheduledWorkoutItem[];
  catalog: Workout[];
  coachMemory?: CoachMemoryProfile | null;
  ctl: number | null;
  tsb: number | null;
  loadHistoryUnavailable?: boolean;
  locale?: 'zh' | 'en';
  hydrateWorkout?: (w: Workout) => Workout;
  enrichPlan?: (plan: TrainingPlan) => TrainingPlan;
}): PeriodizationToolRuntime {
  const {
    todayYmd,
    ftp,
    weightKg,
    gender = 'M',
    activities,
    catalog,
    coachMemory = null,
    ctl,
    tsb,
    loadHistoryUnavailable = false,
    locale = 'zh',
  } = params;
  const isEn = locale === 'en';
  const eligible = (activities || []).filter((a) => !a.isStravaDerived);
  let generatedPlan: TrainingPlan | null = null;
  const invocations: Array<{ name: string; args: Record<string, unknown> }> = [];

  const getAudit = () =>
    buildLast30DaysAudit(eligible, ftp, weightKg, Date.parse(`${todayYmd}T12:00:00Z`) || Date.now());

  const execute = (name: string, args: Record<string, unknown>): Record<string, unknown> => {
    invocations.push({ name, args });

    if (name === 'diagnose_ftp_and_limiters') {
      const audit = getAudit();
      const diag = buildBoostFtpDiagnosisCard({
        activities: eligible,
        ftp,
        weightKg,
        gender,
        todayYmd,
        ctl,
        tsb,
        loadHistoryUnavailable,
        locale,
        audit,
      });
      return {
        ok: true,
        ftp,
        weightKg,
        wKg: Math.round((ftp / Math.max(35, weightKg)) * 100) / 100,
        loadHistoryUnavailable,
        ...(!loadHistoryUnavailable
          ? {
              ctl,
              tsb,
              avgWeeklyHours90d: audit.window90d?.avgWeeklyHours ?? audit.avgWeeklyHours,
              cpPeaks90d: audit.window90d?.cpPeaks90d || [],
            }
          : {}),
        limiter: audit.abilityProfile?.limiter || null,
        strength: audit.abilityProfile?.strength || null,
        recommendedStimulus: diag.recommendedStimulus,
        suggestedOptions: diag.structuredCard.options,
        statusChips: diag.structuredCard.statusChips,
      };
    }

    if (name === 'generate_training_plan_preview') {
      const rawGoalMode = String(args.goalMode || 'improvement').trim() as CoachGoalMode;
      const goalMode: CoachGoalMode = VALID_GOAL_MODES.has(rawGoalMode) ? rawGoalMode : 'improvement';
      const audit = getAudit();
      const hp = audit.habitProfile;
      const rawWeeks = Number(args.durationWeeks);
      const durationWeeks =
        goalMode === 'weekly_free'
          ? 1
          : Number.isFinite(rawWeeks) && rawWeeks >= 4 && rawWeeks <= 8
            ? Math.round(rawWeeks)
            : 4;
      const rawLimiter = String(args.targetLimiter || '').trim() as HexagonDimensionKey;
      const targetLimiter: HexagonDimensionKey = VALID_LIMITERS.has(rawLimiter)
        ? rawLimiter
        : audit.abilityProfile?.limiter?.key || 'threshold';
      const rawStim = String(args.stimulusEmphasis || '').trim() as PlanStimulusEmphasis;
      const stimulusEmphasis = VALID_STIMULUS.has(rawStim) ? rawStim : undefined;
      const rawHrs = Number(args.weeklyHours);
      const weeklyHours =
        Number.isFinite(rawHrs) && rawHrs >= 3 && rawHrs <= 25
          ? Math.round(rawHrs * 2) / 2
          : hp?.typicalWeeklyHours && hp.typicalWeeklyHours >= 3
            ? Math.round(hp.typicalWeeklyHours * 2) / 2
            : 6.5;
      const rawDays = Array.isArray(args.availableDays)
        ? Array.from(
            new Set(args.availableDays.map(Number).filter((d) => Number.isInteger(d) && d >= 1 && d <= 7))
          ).sort((a, b) => a - b)
        : [];
      const availableDays =
        rawDays.length >= 2
          ? rawDays
          : hp?.inferredAvailableDays && hp.inferredAvailableDays.length >= 2
            ? hp.inferredAvailableDays
            : [2, 4, 6, 7];

      const raceDate = addDaysYmd(todayYmd, durationWeeks * 7 - 1);
      const defaultName =
        goalMode === 'weekly_free'
          ? isEn
            ? 'This Week Balanced Plan'
            : '本周自由训练安排'
          : isEn
            ? `${durationWeeks}-Wk ${targetLimiter.toUpperCase()} Build`
            : `${durationWeeks} 周 ${
                stimulusEmphasis === 'vo2max'
                  ? 'VO2max 拔顶提瓦'
                  : stimulusEmphasis === 'sweetspot'
                    ? '阈值 / 甜区筑基提瓦'
                    : `${targetLimiter} 突破`
              }`;
      const planName =
        typeof args.planName === 'string' && args.planName.trim()
          ? args.planName.trim().slice(0, 44)
          : defaultName;

      const input: RacePlanInput = {
        goalMode,
        durationWeeks,
        targetLimiter,
        ...(stimulusEmphasis ? { stimulusEmphasis } : {}),
        raceName: planName,
        raceDate,
        raceType: 'climb',
        distanceKm: 40,
        elevationM: 800,
        weeklyHours,
        availableDays,
        strengthDays: coachMemory?.strengthDays || [],
        weekendHardRide: false,
        weightKg,
        ftp,
        startDate: todayYmd,
      };

      let plan = generateRacePlan({
        input,
        catalog,
        recentActivities: eligible,
        gender,
        audit,
        coachMemory,
      });
      if (params.hydrateWorkout) {
        plan.days = plan.days.map((d) =>
          d.workout ? { ...d, workout: params.hydrateWorkout!(d.workout) } : d
        );
      }
      if (params.enrichPlan) {
        plan = params.enrichPlan(plan);
      }
      plan.appliedToCalendar = false;
      plan.appliedAt = null;
      generatedPlan = plan;

      const preview = buildPlanPreviewCardData({ plan, locale });
      return {
        ok: true,
        planId: plan.id,
        planName: plan.input.raceName,
        totalWeeks: plan.totalWeeks,
        weeklyHours: plan.input.weeklyHours,
        startDate: preview.startDate,
        endDate: preview.endDate,
        week1TotalTss: preview.week1?.totalTss || 0,
        note: isEn
          ? 'Generated draft plan preview saved to activePlan (not yet applied to calendar). The UI renders the Plan Preview Card + Week 1 grid with Apply to Calendar — keep your reply to 1–2 concise sentences.'
          : '已生成并写入共享 activePlan 草稿（未覆盖日历）。界面会自动展示周期预览卡与第 1 周 7 格迷你周视图（含一键应用日历按钮），回复只需 1–2 句点明核心安排即可。',
      };
    }

    return { ok: false, error: `unknown periodization tool: ${name}` };
  };

  return {
    tools: PERIODIZATION_DAILY_COACH_TOOLS,
    execute,
    getGeneratedPlan: () => generatedPlan,
    getInvocations: () => invocations.slice(),
  };
}
