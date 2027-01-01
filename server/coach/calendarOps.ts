/**
 * Plugin: Daily Coach <-> Training Calendar Bidirectional Bridge (`server/coach/calendarOps.ts`).
 *
 * Core Principle — Habit-First Scheduling:
 * - Never impose a generic "Tue/Thu 60m + Sat 45m" template onto a rider with real history.
 * - `buildPersonalWeekHabitBlueprint` mines the rider's 28d (65% weight) + 90d (35% weight) activity
 *   history + explicit `coachBrain` / `coachMemory` preferences + `strengthActivities` to extract:
 *     1. Which weekdays they habitually REST vs RIDE (`周一/周五固定休`, `周二三四六日固定练`)
 *     2. How long they actually ride on EACH weekday (`周二~120m`, `周四~150m`, `周六~180m`, `周日~240m`)
 *     3. Which weekdays they habitually run QUALITY/THRESHOLD vs STEADY Z2 vs ANCHOR LONG RIDE
 *     4. Typical weekly total hours (`~14.5h/wk`), weekday time-window caps, and strength days.
 * - Both the LLM prompt (`formatPersonalHabitBlueprintForPrompt`) AND the deterministic planner /
 *   post-LLM guardrail (`alignWeeklyOpsWithPersonalHabits`) strictly honor this personal blueprint.
 */
import type {
  ActivityRecord,
  CoachBrainState,
  CoachChatScheduledCalendar,
  CoachChatScheduledCalendarEntry,
  CoachMemoryProfile,
  ScheduledWorkoutItem,
  StrengthActivityRecord,
  TrainingPlan,
  WellnessSnapshot,
  Workout,
  WorkoutBlock,
} from '../../src/types.ts';
import {
  buildTailoredDurationWorkout,
  reconcileWorkoutTitleWithBlocks,
} from '../engines/racePlanEngine.ts';
import { dedupeScheduledWorkouts } from '../../src/utils/scheduledWorkoutDedup.ts';
import { listAppliedPlanWorkoutDays } from './calendarDay.ts';
import {
  isConsultativeSingleDayAdjustQuery,
  resolvePendingAbChoice,
} from '../../src/utils/coachingLoopMatcher.ts';
import {
  AEROBIC_DISQUALIFY_TITLE_RE,
  buildPersonalWeekHabitBlueprint,
  buildPureSteadyZ2Workout,
  didHaveQualityOnDate,
  diffDaysUtc,
  evaluateDayIntensityEligibility,
  formatDurHuman,
  getDayEffectiveRideLoad,
  getIsoWeekday,
  getMaxWorkoutBlockPower,
  getMondayOfWeek,
  HIGH_INTENSITY_TITLE_RE,
  isHighIntensityWorkout,
  ISO_WD_EN,
  ISO_WD_ZH,
  isPureAerobicWorkout,
  percentileAsc,
  resolveHabitTargetDurationMin,
  roundHabitMinutes,
  shiftYmdUtc,
  type DayEffectiveLoadSnapshot,
  type DayIntensityEligibilityResult,
  type EligibilityTier,
  type EnforcementLevel,
  type PersonalWeekHabitBlueprint,
  type WeekdayHabitSlot,
} from '../../src/utils/coachScheduleArbitrator.ts';

import {
  compileWorkoutFromStructuredSpec,
  sanitizeStructuredSets,
  type CompiledWorkoutReceipt,
  type StructuredSetSpec,
  type StructuredWorkoutSpec,
} from './workoutCompiler.ts';

export {
  buildPersonalWeekHabitBlueprint,
  buildPureSteadyZ2Workout,
  compileWorkoutFromStructuredSpec,
  didHaveQualityOnDate,
  evaluateDayIntensityEligibility,
  getDayEffectiveRideLoad,
  getIsoWeekday,
  getMondayOfWeek,
  isHighIntensityWorkout,
  isPureAerobicWorkout,
  resolveHabitTargetDurationMin,
  shiftYmdUtc,
  type CompiledWorkoutReceipt,
  type DayEffectiveLoadSnapshot,
  type DayIntensityEligibilityResult,
  type EligibilityTier,
  type EnforcementLevel,
  type PersonalWeekHabitBlueprint,
  type StructuredSetSpec,
  type StructuredWorkoutSpec,
  type WeekdayHabitSlot,
};

export type CalendarOpFocus =
  | 'recovery'
  | 'endurance'
  | 'tempo'
  | 'sweetspot'
  | 'threshold'
  | 'vo2max'
  | 'anaerobic'
  | 'sprint';

export interface LlmCalendarOp {
  action: 'schedule' | 'clear';
  date: string;
  focus?: CalendarOpFocus;
  durationMin?: number;
  title?: string;
  note?: string;
  structuredSpec?: StructuredWorkoutSpec;
  compiledWorkout?: Workout;
  compiledReceipt?: CompiledWorkoutReceipt;
}

const VALID_FOCUSES = new Set<CalendarOpFocus>([
  'recovery',
  'endurance',
  'tempo',
  'sweetspot',
  'threshold',
  'vo2max',
  'anaerobic',
  'sprint',
]);

const HARD_FOCUSES = new Set<CalendarOpFocus>([
  'sweetspot',
  'threshold',
  'vo2max',
  'anaerobic',
  'sprint',
]);

const WEEKDAY_ZH_SUN0 = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const WEEKDAY_EN_SUN0 = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function normalizeFocus(raw: unknown): CalendarOpFocus {
  const s = String(raw || '').trim().toLowerCase().replace(/[\s_-]+/g, '');
  if (VALID_FOCUSES.has(s as CalendarOpFocus)) return s as CalendarOpFocus;
  if (s === 'z1' || s === 'easy' || s === 'activerecovery') return 'recovery';
  if (s === 'z2' || s === 'aerobic' || s === 'long' || s === 'base') return 'endurance';
  if (s === 'z3') return 'tempo';
  if (s === 'ss' || s === 'sst' || s === 'sweetspot') return 'sweetspot';
  if (s === 'ftp' || s === 'z4' || s === 'overunder') return 'threshold';
  if (s === 'vo2' || s === 'z5') return 'vo2max';
  if (s === 'z6') return 'anaerobic';
  if (s === 'z7') return 'sprint';
  return 'endurance';
}

/**
 * Builds a deterministic, 100% habit-aligned week of `LlmCalendarOp[]` for a given Monday `weekMondayYmd`.
 * Respects the rider's exact habitual riding weekdays, rest weekdays, per-day typical durations,
 * and >=48h spacing between the 2 focused quality sessions.
 */
export function buildHabitAlignedWeekScheduleOps(params: {
  blueprint: PersonalWeekHabitBlueprint;
  weekMondayYmd: string;
  minDateYmd: string;
  todayYmd?: string;
  activities?: ActivityRecord[];
  scheduledWorkouts?: ScheduledWorkoutItem[];
  activePlan?: TrainingPlan | null;
  explicitTodayMinOverride?: number | null;
  userMessage?: string;
  locale?: 'zh' | 'en';
}): LlmCalendarOp[] {
  const {
    blueprint,
    weekMondayYmd,
    minDateYmd,
    todayYmd = minDateYmd,
    activities = [],
    scheduledWorkouts = [],
    activePlan = null,
    explicitTodayMinOverride = null,
    userMessage = '',
    locale = 'zh',
  } = params;
  const isEn = locale === 'en';
  const msg = userMessage.toLowerCase();
  const weekSundayYmd = shiftYmdUtc(weekMondayYmd, 6);

  const wantsDeload = /减量|恢复周|轻松周|累|疲劳|deload|recovery week|easy week/i.test(msg);
  const durScale = wantsDeload ? 0.75 : 1.0;

  const needsMoreZ2 = blueprint.qualityPct90d >= 26 || /主攻有氧|纯有氧|堆有氧|base only/i.test(msg);
  const needsVo2 = /vo2|最大摄氧|冲刺|无氧|爬坡爆发/i.test(msg);

  const q1Focus: CalendarOpFocus = wantsDeload
    ? 'tempo'
    : needsMoreZ2
      ? 'sweetspot'
      : needsVo2
        ? 'vo2max'
        : 'threshold';
  const q2Focus: CalendarOpFocus = wantsDeload
    ? 'endurance'
    : needsMoreZ2
      ? 'endurance'
      : needsVo2
        ? 'threshold'
        : 'threshold';

  // Count how many quality sessions were ALREADY completed earlier in this target week (< minDateYmd or on todayYmd)
  let completedQualityInWeek = 0;
  for (let offset = 0; offset < 7; offset++) {
    const d = shiftYmdUtc(weekMondayYmd, offset);
    if (d > todayYmd) break;
    if (didHaveQualityOnDate({ dateYmd: d, activities })) {
      completedQualityInWeek++;
    }
  }

  const [q1Wd, q2Wd] = blueprint.recommendedQualityPair;
  const primaryQWd =
    (blueprint.days[q1Wd]?.qualityShare || 0) >= (blueprint.days[q2Wd]?.qualityShare || 0)
      ? q1Wd
      : q2Wd;
  const secondaryQWd = primaryQWd === q1Wd ? q2Wd : q1Wd;

  const ops: LlmCalendarOp[] = [];

  // Clear any mistakenly scheduled workouts sitting on habitual rest days in [minDateYmd .. weekSundayYmd]
  for (const restWd of blueprint.habitualRestDays) {
    const restDate = shiftYmdUtc(weekMondayYmd, restWd - 1);
    if (restDate < minDateYmd || restDate > weekSundayYmd) continue;
    const hasExistingOnRest = scheduledWorkouts.some(
      (s) => s && s.date === restDate && s.status !== 'skipped'
    );
    if (hasExistingOnRest) {
      ops.push({ action: 'clear', date: restDate });
    }
  }

  // Track simulated timeline as we assign days so consecutive days & 48h spacing are strictly respected
  const simPlannedLoads = new Map<string, { min: number; tss: number; isQuality: boolean }>();
  let remainingQualityQuota = wantsDeload ? 0 : Math.max(0, 2 - completedQualityInWeek);

  for (const wd of blueprint.habitualActiveDays) {
    const date = shiftYmdUtc(weekMondayYmd, wd - 1);
    if (date < minDateYmd) continue;

    // If scheduling on `todayYmd` and today ALREADY has a completed ride or a safe planned ride (unless user explicitly asked to replace today), keep today intact!
    if (date === todayYmd) {
      const todayDone = activities.some(
        (a) => a && a.date?.slice(0, 10) === todayYmd && (a.movingSec || 0) >= 1200
      );
      const todaySched = scheduledWorkouts.find(
        (s) => s && s.date === todayYmd && s.status !== 'skipped'
      );
      if (todayDone || (todaySched && !/把今天|今天换|今天改|replace today/i.test(msg))) {
        continue;
      }
    }

    const slot = blueprint.days[wd];
    const durationMin = roundHabitMinutes(Math.max(45, (slot.typicalMin || 60) * durScale));

    const elig = evaluateDayIntensityEligibility({
      targetDateYmd: date,
      todayYmd,
      activities,
      scheduledWorkouts,
      activePlan,
      blueprint,
      explicitTodayMinOverride,
      simulatedOverrides: simPlannedLoads,
    });

    const wantsQualityHere =
      remainingQualityQuota > 0 &&
      elig.allowHighIntensity &&
      (wd === primaryQWd ||
        wd === secondaryQWd ||
        (completedQualityInWeek >= 1 && wd !== blueprint.primaryLongWeekday));

    if (wantsQualityHere && wd === primaryQWd) {
      const isLongSlot = durationMin >= 135;
      const titleZh =
        q1Focus === 'threshold'
          ? isLongSlot
            ? '耐力长骑 + 持续阈值 3×15分'
            : '持续阈值推进 3×15分'
          : q1Focus === 'vo2max'
            ? '高摄氧间歇 5×4分'
            : '甜区稳态推进 3×15分';
      const titleEn =
        q1Focus === 'threshold'
          ? isLongSlot
            ? 'Endurance + Sustained Threshold 3×15m'
            : 'Sustained Threshold 3×15m'
          : q1Focus === 'vo2max'
            ? 'VO2max Intervals 5×4m'
            : 'Sweet Spot 3×15m';
      ops.push({
        action: 'schedule',
        date,
        focus: q1Focus,
        durationMin,
        title: isEn ? titleEn : titleZh,
        note: isEn
          ? 'Primary quality session matched to your habitual slot & duration'
          : '顺应你的习惯骑行日与时长，集中补齐重点阈值刺激',
      });
      remainingQualityQuota--;
      simPlannedLoads.set(date, { min: durationMin, tss: Math.round(durationMin * 1.15), isQuality: true });
    } else if (wantsQualityHere) {
      const isLongSlot = durationMin >= 135;
      const focus2: CalendarOpFocus =
        q2Focus === 'threshold' && isLongSlot ? 'sweetspot' : q2Focus;
      const titleZh =
        focus2 === 'threshold'
          ? '阈值高低交替 3×12分'
          : focus2 === 'sweetspot'
            ? isLongSlot
              ? '耐力长骑 + 后程甜区阈值 3×15分'
              : '甜区阈值巩固 3×15分'
            : '稳态有氧耐力骑';
      const titleEn =
        focus2 === 'threshold'
          ? 'Threshold Over-Under 3×12m'
          : focus2 === 'sweetspot'
            ? isLongSlot
              ? 'Long Ride + Late Sweet Spot 3×15m'
              : 'Sweet Spot & Threshold 3×15m'
            : 'Steady Aerobic Endurance';
      const isQual2 = HARD_FOCUSES.has(focus2);
      ops.push({
        action: 'schedule',
        date,
        focus: focus2,
        durationMin,
        title: isEn ? titleEn : titleZh,
        note: isEn
          ? 'Quality stimulus scheduled after full recovery rest day'
          : '在前一轮连续负荷充分恢复后安排重点刺激，兼顾耐力与高强度有效时长',
      });
      if (isQual2) remainingQualityQuota--;
      simPlannedLoads.set(date, { min: durationMin, tss: Math.round(durationMin * (isQual2 ? 1.1 : 0.72)), isQuality: isQual2 });
    } else if (wd === blueprint.primaryLongWeekday || durationMin >= 150) {
      ops.push({
        action: 'schedule',
        date,
        focus: 'endurance',
        durationMin,
        title: isEn
          ? `Long Aerobic Endurance · ${formatDurHuman(durationMin, true)}`
          : `长距离有氧耐力 · ${formatDurHuman(durationMin, false)}`,
        note: isEn
          ? 'Preserve your habitual long endurance volume in pure Z2; fuel 60–80g carbs/hr'
          : '保持你习惯的长距离有氧时长，全程稳在纯 Z2 有氧心率并按每小时 60–80g 碳水补给',
      });
      simPlannedLoads.set(date, { min: durationMin, tss: Math.round(durationMin * 0.72), isQuality: false });
    } else {
      const prevLoad = simPlannedLoads.get(shiftYmdUtc(date, -1));
      const prevDayWasQuality =
        Boolean(prevLoad?.isQuality) ||
        didHaveQualityOnDate({
          dateYmd: shiftYmdUtc(date, -1),
          activities,
          scheduledWorkouts,
          activePlan,
        });
      ops.push({
        action: 'schedule',
        date,
        focus: 'endurance',
        durationMin,
        title: prevDayWasQuality
          ? isEn
            ? `Steady Low-Z2 Aerobic Endurance · ${formatDurHuman(durationMin, true)}`
            : `低强度稳态有氧耐力 · ${formatDurHuman(durationMin, false)}`
          : isEn
            ? `Steady Z2 Aerobic Base · ${formatDurHuman(durationMin, true)}`
            : `稳态有氧耐力 · ${formatDurHuman(durationMin, false)}`,
        note: prevDayWasQuality
          ? isEn
            ? 'Keep habitual duration but cap power strictly in low Z2 to absorb yesterday’s threshold'
            : '保持日常骑行时长，严格压在低强度有氧区消化前一天阈值负荷'
          : isEn
            ? 'Smooth aerobic base riding keeping legs fresh for your next key workout'
            : '按平时习惯时长平稳有氧巡航，为重点强度课留足体能',
      });
      simPlannedLoads.set(date, { min: durationMin, tss: Math.round(durationMin * 0.7), isQuality: false });
    }
  }

  return ops.sort((a, b) => a.date.localeCompare(b.date));
}

const MIN_PROMPT_HABIT_SAMPLE_RIDES = 8;

/**
 * Formats BOTH the rider's 7-Day Personal Habit Blueprint AND Next-Week Habit-Aligned Reference
 * Schedule into the LLM prompt so `reply` text and `calendarOps` both match the rider's real routine 100%.
 * When qualifying historical ride samples are sparse (< 8 rides), honestly discloses insufficient
 * sample size instead of presenting default placeholder durations as the rider's personal habit.
 */
export function formatPersonalHabitBlueprintForPrompt(params: {
  blueprint: PersonalWeekHabitBlueprint;
  todayYmd: string;
  includeNextWeekTemplate?: boolean;
  locale?: 'zh' | 'en';
}): string {
  const {
    blueprint,
    todayYmd,
    includeNextWeekTemplate = true,
    locale = 'zh',
  } = params;
  const isEn = locale === 'en';
  const thisMon = getMondayOfWeek(todayYmd);
  const nextMon = shiftYmdUtc(thisMon, 7);
  const sampleRideCount =
    typeof blueprint.sampleRideCount === 'number' ? blueprint.sampleRideCount : 0;
  const hasReliableHabitSamples =
    blueprint.hasEnoughHistory && sampleRideCount >= MIN_PROMPT_HABIT_SAMPLE_RIDES;

  if (!hasReliableHabitSamples) {
    const explicitRestWds: number[] = [];
    const explicitQualityWds: number[] = [];
    const explicitLongWds: number[] = [];
    const strengthWds: number[] = [];
    for (let wd = 1; wd <= 7; wd++) {
      const s = blueprint.days[wd];
      if (!s) continue;
      if (s.isExplicitRest) explicitRestWds.push(wd);
      if (s.isExplicitQuality) explicitQualityWds.push(wd);
      if (s.isExplicitLong) explicitLongWds.push(wd);
      if (s.hasHabitualStrength) strengthWds.push(wd);
    }

    const confirmedZh: string[] = [];
    const confirmedEn: string[] = [];
    if (explicitRestWds.length > 0) {
      confirmedZh.push(`明确休息日：${explicitRestWds.map((d) => ISO_WD_ZH[d]).join('、')}`);
      confirmedEn.push(`Confirmed rest days: ${explicitRestWds.map((d) => ISO_WD_EN[d]).join(', ')}`);
    }
    if (explicitQualityWds.length > 0) {
      confirmedZh.push(`偏好强度日：${explicitQualityWds.map((d) => ISO_WD_ZH[d]).join('、')}`);
      confirmedEn.push(`Preferred quality days: ${explicitQualityWds.map((d) => ISO_WD_EN[d]).join(', ')}`);
    }
    if (explicitLongWds.length > 0) {
      confirmedZh.push(`偏好长骑日：${explicitLongWds.map((d) => ISO_WD_ZH[d]).join('、')}`);
      confirmedEn.push(`Preferred long-ride days: ${explicitLongWds.map((d) => ISO_WD_EN[d]).join(', ')}`);
    }
    if (strengthWds.length > 0) {
      confirmedZh.push(`已记录/确认力量日：${strengthWds.map((d) => ISO_WD_ZH[d]).join('、')}`);
      confirmedEn.push(`Confirmed strength days: ${strengthWds.map((d) => ISO_WD_EN[d]).join(', ')}`);
    }
    if (blueprint.weekdayDurationCapMin) {
      confirmedZh.push(`工作日可用时长上限：约 ${blueprint.weekdayDurationCapMin} 分钟`);
      confirmedEn.push(`Weekday duration cap: ~${blueprint.weekdayDurationCapMin}m`);
    }

    if (isEn) {
      return [
        `Rider Weekly Habit Data Coverage (Insufficient Sample — DO NOT invent weekday habits from defaults!):`,
        `- Only ${sampleRideCount} qualifying ride(s) synced in the past 90 days (below the ${MIN_PROMPT_HABIT_SAMPLE_RIDES}-ride threshold), so there is NOT enough history to infer per-weekday habitual ride durations or rest days.`,
        `- NEVER claim a default fallback (e.g. "~60m on Fridays") as the rider's real habit; base your coaching strictly on real CTL/TSB, current workout structure, and what the rider tells you.`,
        ...(confirmedEn.length > 0 ? [`- Rider-confirmed preferences only: ${confirmedEn.join('; ')}.`] : []),
      ].join('\n');
    }

    return [
      `【用户周骑行习惯样本说明（历史样本不足，严禁把系统默认占位时长说成车手真实习惯！）】：`,
      `- 近期（近 90 天）已同步的有效历史骑行仅 ${sampleRideCount} 场（不足 ${MIN_PROMPT_HABIT_SAMPLE_RIDES} 场门槛），尚不足以可靠推断车手每周各天的真实骑行习惯时长或固定休息日。`,
      `- 严禁拿系统默认占位时长编造“你平时周X习惯骑 ~60 分钟”或拿它对比当前课表；请直接聚焦当下真实的 CTL/TSB、课表结构与车手本人描述。`,
      ...(confirmedZh.length > 0 ? [`- 仅以下车手已明确确认的作息/力量偏好可直接参考：${confirmedZh.join('；')}。`] : []),
    ].join('\n');
  }

  const daySummaries: string[] = [];
  for (let wd = 1; wd <= 7; wd++) {
    const s = blueprint.days[wd];
    const strTag = s.hasHabitualStrength ? (isEn ? ' + Strength' : '+常练力量') : '';
    const obsCount = typeof s.observedRideCount90d === 'number' ? s.observedRideCount90d : 0;
    if (s.isHabitualRest) {
      daySummaries.push(
        isEn
          ? `${s.labelEn}: Habitual REST (${Math.round(s.blendedRideFreq * 100)}% ride rate${strTag})`
          : `${s.labelZh}: 习惯休息（近况出勤 ${Math.round(s.blendedRideFreq * 100)}%${strTag}）`
      );
    } else if (obsCount === 0) {
      const explicitTagZh = s.isExplicitQuality
        ? '用户注明排强度'
        : s.isExplicitLong
          ? '用户注明长骑'
          : '近期暂无该日实测记录';
      const explicitTagEn = s.isExplicitQuality
        ? 'explicit quality day'
        : s.isExplicitLong
          ? 'explicit long day'
          : 'no observed rides on this weekday yet';
      daySummaries.push(
        isEn
          ? `${s.labelEn}: unobserved duration (${explicitTagEn}${strTag}; do not assume habitual minutes)`
          : `${s.labelZh}: 暂无该日实测骑行样本（${explicitTagZh}${strTag}，切勿臆测习惯时长）`
      );
    } else {
      const roleTagZh =
        s.role === 'long_endurance'
          ? '习惯长骑'
          : s.qualityShare >= 0.45 || s.isExplicitQuality
            ? '常排强度/阈值'
            : '稳态有氧';
      const roleTagEn =
        s.role === 'long_endurance'
          ? 'long ride'
          : s.qualityShare >= 0.45 || s.isExplicitQuality
            ? 'usual quality day'
            : 'steady aerobic';
      daySummaries.push(
        isEn
          ? `${s.labelEn}: ~${formatDurHuman(s.typicalMin, true)} (${roleTagEn}, ${obsCount} rides in 90d, ${Math.round(s.blendedRideFreq * 100)}% freq${strTag})`
          : `${s.labelZh}: 常骑 ~${formatDurHuman(s.typicalMin, false)}（${roleTagZh}，近90天实测 ${obsCount} 场，出勤 ${Math.round(s.blendedRideFreq * 100)}%${strTag}）`
      );
    }
  }

  const restDaysZh = blueprint.habitualRestDays.map((d) => ISO_WD_ZH[d]).join('、') || '无固定休';
  const restDaysEn = blueprint.habitualRestDays.map((d) => ISO_WD_EN[d]).join(', ') || 'flexible';
  const activeDaysZh = blueprint.habitualActiveDays.map((d) => ISO_WD_ZH[d]).join('、');
  const activeDaysEn = blueprint.habitualActiveDays.map((d) => ISO_WD_EN[d]).join(', ');

  if (!includeNextWeekTemplate) {
    return isEn
      ? [
          `Rider's 7-Day Historical Habit Reference (based on ${sampleRideCount} rides in 90d — reference ONLY when recommending/scheduling new workouts; NEVER treat habitual weekdays as scheduled rides when Upcoming Training Calendar shows Open / Rest!):`,
          `- Typical weekly volume: ~${blueprint.typicalWeeklyHours}h/week across ${blueprint.habitualActiveDays.length} ride days (${activeDaysEn}); Habitual REST days: ${restDaysEn}.`,
          `- Per-weekday historical pattern: ${daySummaries.join(' | ')}`,
        ].join('\n')
      : [
          `【用户 7 天历史骑行习惯参考（基于近 90 天 ${sampleRideCount} 场有效骑行统计；仅在推荐/排新课时作时长参考，绝不可把习惯日当成已排课——若【未来训练日历】某天显示“空 / 休息”，则当天按休息日看待！）】：`,
          `- 常态周总容量：约 ${blueprint.typicalWeeklyHours} 小时/周（习惯骑行日：${activeDaysZh}；习惯休息日：${restDaysZh}）。`,
          `- 历史分布参考：${daySummaries.join(' ｜ ')}`,
        ].join('\n');
  }

  const refNextWeekOps = buildHabitAlignedWeekScheduleOps({
    blueprint,
    weekMondayYmd: nextMon,
    minDateYmd: nextMon,
    locale,
  });
  const refLines = refNextWeekOps
    .map((op) => {
      const wd = getIsoWeekday(op.date);
      const wdLbl = isEn ? ISO_WD_EN[wd] : ISO_WD_ZH[wd];
      return `  * ${op.date} (${wdLbl}): ${op.title} | focus=${op.focus} | durationMin=${op.durationMin}`;
    })
    .join('\n');

  return isEn
    ? [
        `Rider's 7-Day Personal Habit Blueprint (based on ${sampleRideCount} synced rides in 90d — STRICTLY HONOR WHEN SCHEDULING!):`,
        `- Typical weekly volume: ~${blueprint.typicalWeeklyHours}h/week across ${blueprint.habitualActiveDays.length} habitual ride days (${activeDaysEn}); Habitual REST days: ${restDaysEn}.`,
        `- Per-weekday habits: ${daySummaries.join(' | ')}`,
        `- Habit-Matched Next-Week Reference Template (unless the rider explicitly requested different days or lower volume, align BOTH your reply and calendarOps to these exact habitual days & durations — NEVER put rides on habitual rest days [${restDaysEn}] and NEVER slash habitual 2h–4h days down to 45–60m!):`,
        refLines,
      ].join('\n')
    : [
        `【用户 7 天个人骑行习惯指纹（基于近 90 天 ${sampleRideCount} 场有效骑行统计；排课/调周计划时必须 100% 严格贴合，严禁套用脱节的通用模板！）】：`,
        `- 常态周总容量：约 ${blueprint.typicalWeeklyHours} 小时/周（每周习惯 ${blueprint.habitualActiveDays.length} 练：${activeDaysZh}；习惯固定休息日：${restDaysZh}）。`,
        `- 每日真实习惯：${daySummaries.join(' ｜ ')}`,
        `- 贴合个人习惯的下周参考排课骨架（除非用户本轮明确要求改期或减量，否则你的文字回复与 calendarOps 都必须顺应以下习惯骑行日与各天习惯时长——严禁往习惯休息日【${restDaysZh}】塞课、严禁漏掉常骑日、严禁把平时骑 2–4 小时的日子缩水成 45–60 分钟！）：`,
        refLines,
      ].join('\n');
}

/**
 * Formats remaining days of THIS week + all 7 days of NEXT week (Mon–Sun) with exact
 * `YYYY-MM-DD (周X)` labels and existing planned workouts so the LLM never miscalculates dates.
 */
export function formatUpcoming14dCalendarForPrompt(params: {
  todayYmd: string;
  scheduledWorkouts?: ScheduledWorkoutItem[];
  activePlan?: TrainingPlan | null;
  strengthActivities?: StrengthActivityRecord[];
  locale?: 'zh' | 'en';
}): string {
  const {
    todayYmd,
    scheduledWorkouts = [],
    activePlan = null,
    strengthActivities = [],
    locale = 'zh',
  } = params;
  const isEn = locale === 'en';
  const thisMon = getMondayOfWeek(todayYmd);
  const nextMon = shiftYmdUtc(thisMon, 7);
  const nextSun = shiftYmdUtc(nextMon, 6);
  const tomorrowYmd = shiftYmdUtc(todayYmd, 1);

  const schedByDate = new Map<string, ScheduledWorkoutItem[]>();
  const overriddenDates = new Set<string>();
  for (const item of scheduledWorkouts) {
    if (!item || item.date < todayYmd || item.date > nextSun) continue;
    if (item.source === 'plan_override') overriddenDates.add(item.date);
    if (item.status === 'skipped') continue;
    const arr = schedByDate.get(item.date) || [];
    arr.push(item);
    schedByDate.set(item.date, arr);
  }

  const planByDate = new Map<string, { title: string; min: number; ifPct: number }>();
  for (const d of listAppliedPlanWorkoutDays(activePlan)) {
    if (d.date < todayYmd || d.date > nextSun || overriddenDates.has(d.date) || !d.workout) continue;
    planByDate.set(d.date, {
      title: d.title || d.workout.name,
      min: Math.round((d.workout.duration_seconds || 0) / 60),
      ifPct: Math.round((d.workout.normalized_power_pct || 0.65) * 100),
    });
  }

  const strengthByDate = new Map<string, StrengthActivityRecord[]>();
  for (const s of strengthActivities) {
    if (!s || s.date < todayYmd || s.date > nextSun) continue;
    const arr = strengthByDate.get(s.date) || [];
    arr.push(s);
    strengthByDate.set(s.date, arr);
  }

  const lines: string[] = [];
  let cur = todayYmd;
  while (cur <= nextSun) {
    const [y, m, d] = cur.split('-').map(Number);
    const sun0 = new Date(Date.UTC(y || 2026, (m || 1) - 1, d || 1)).getUTCDay();
    const isNextWeek = cur >= nextMon;
    const wdLabel = isEn ? WEEKDAY_EN_SUN0[sun0] : WEEKDAY_ZH_SUN0[sun0];
    const relTag =
      cur === todayYmd
        ? isEn
          ? 'Today'
          : '今天/本周'
        : cur === tomorrowYmd
          ? isEn
            ? 'Tomorrow'
            : `明天/${isNextWeek ? '下周' : '本周'}`
          : isNextWeek
            ? isEn
              ? `Next ${wdLabel}`
              : `下${wdLabel}`
            : isEn
              ? `This ${wdLabel}`
              : `本${wdLabel}`;

    const dayScheds = schedByDate.get(cur) || [];
    const dayPlan = planByDate.get(cur);
    const dayStrs = strengthByDate.get(cur) || [];
    const parts: string[] = [];

    for (const s of dayScheds) {
      const min = Math.round((s.workout?.duration_seconds || 3600) / 60);
      const ifPct = Math.round((s.workout?.normalized_power_pct || 0.65) * 100);
      parts.push(`"${s.title || s.workout?.name}" (${min}m, IF ${ifPct}%)`);
    }
    if (dayScheds.length === 0 && dayPlan) {
      parts.push(`"${dayPlan.title}" (${dayPlan.min}m, IF ${dayPlan.ifPct}%)`);
    }
    for (const st of dayStrs) {
      parts.push(isEn ? `Strength: ${st.name} (${st.durationMin}m)` : `力量: ${st.name} (${st.durationMin}m)`);
    }

    const summary = parts.length > 0 ? parts.join(' + ') : isEn ? 'Open / Rest' : '空 / 休息';
    lines.push(`- ${cur} (${wdLabel}, ${relTag}): ${summary}`);
    cur = shiftYmdUtc(cur, 1);
  }

  return isEn
    ? `Upcoming Training Calendar (use these exact YYYY-MM-DD dates for calendarOps):\n${lines.join('\n')}`
    : `未来训练日历（输出 calendarOps 排课/调课时必须严格使用下列准确 YYYY-MM-DD 日期）：\n${lines.join('\n')}`;
}

export function sanitizeLlmCalendarOps(
  raw: unknown,
  todayYmd: string,
  userMessage?: string | null
): LlmCalendarOp[] {
  if (!Array.isArray(raw)) return [];
  const maxYmd = shiftYmdUtc(todayYmd, 45);
  const byDate = new Map<string, LlmCalendarOp>();

  for (const item of raw.slice(0, 14)) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const date = String(obj.date || '').trim().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    if (date < todayYmd || date > maxYmd) continue;

    const rawAct = String(obj.action || 'schedule').trim().toLowerCase();
    const action: 'schedule' | 'clear' =
      rawAct === 'clear' || rawAct === 'remove' || rawAct === 'delete' || rawAct === 'rest'
        ? 'clear'
        : 'schedule';

    if (action === 'clear') {
      byDate.set(date, { action: 'clear', date });
      continue;
    }

    const focus = normalizeFocus(obj.focus || obj.category);
    const defaultMin = focus === 'endurance' ? 90 : focus === 'recovery' ? 45 : 60;
    const rawCompiled =
      obj.compiledWorkout &&
      typeof obj.compiledWorkout === 'object' &&
      Array.isArray((obj.compiledWorkout as Workout).blocks) &&
      (obj.compiledWorkout as Workout).blocks.length > 0
        ? (obj.compiledWorkout as Workout)
        : undefined;
    const rawStructuredSpec =
      obj.structuredSpec && typeof obj.structuredSpec === 'object'
        ? (obj.structuredSpec as StructuredWorkoutSpec)
        : undefined;
    const rawCompiledReceipt =
      obj.compiledReceipt && typeof obj.compiledReceipt === 'object'
        ? (obj.compiledReceipt as CompiledWorkoutReceipt)
        : undefined;

    const note = String(obj.note || '').trim().slice(0, 90) || undefined;

    // Fast path: op already compiled deterministically from StructuredWorkoutSpec via `schedule_workout`.
    // Preserve exact compiledWorkout / structuredSpec / compiledReceipt without regex title rewriting!
    if (rawCompiled) {
      const compiledMin = Math.max(
        20,
        Math.min(360, Math.round((rawCompiled.duration_seconds || defaultMin * 60) / 60))
      );
      const compiledTitle = String(obj.title || rawCompiled.name || '').trim().slice(0, 80) || undefined;
      byDate.set(date, {
        action: 'schedule',
        date,
        focus,
        durationMin: compiledMin,
        ...(compiledTitle ? { title: compiledTitle } : {}),
        ...(note ? { note } : {}),
        ...(rawStructuredSpec ? { structuredSpec: rawStructuredSpec } : {}),
        compiledWorkout: rawCompiled,
        ...(rawCompiledReceipt ? { compiledReceipt: rawCompiledReceipt } : {}),
      });
      continue;
    }

    const rawMin = Number(obj.durationMin);
    const durationMin = Number.isFinite(rawMin)
      ? Math.max(25, Math.min(360, Math.round(rawMin / 5) * 5))
      : defaultMin;

    // Structured spec passed directly without pre-compiled workout (e.g. JSON calendarOps with sets/basePctFtp)
    const inlineSets = Array.isArray(obj.sets) ? sanitizeStructuredSets(obj.sets, focus) : undefined;
    const inlineBasePct = Number.isFinite(Number(obj.basePctFtp)) && Number(obj.basePctFtp) > 0
      ? Number(obj.basePctFtp)
      : undefined;
    const inlineWarmMin = Number.isFinite(Number(obj.warmupMin)) && Number(obj.warmupMin) > 0
      ? Number(obj.warmupMin)
      : undefined;
    const inlineCoolMin = Number.isFinite(Number(obj.cooldownMin)) && Number(obj.cooldownMin) > 0
      ? Number(obj.cooldownMin)
      : undefined;
    const preservedSpec: StructuredWorkoutSpec | undefined =
      rawStructuredSpec ||
      (inlineSets !== undefined || inlineBasePct !== undefined || inlineWarmMin !== undefined || inlineCoolMin !== undefined
        ? {
            date,
            focus,
            durationMin,
            ...(typeof obj.title === 'string' && obj.title.trim() ? { title: obj.title.trim().slice(0, 80) } : {}),
            ...(note ? { note } : {}),
            ...(inlineSets !== undefined ? { sets: inlineSets } : {}),
            ...(inlineBasePct !== undefined ? { basePctFtp: inlineBasePct } : {}),
            ...(inlineWarmMin !== undefined ? { warmupMin: inlineWarmMin } : {}),
            ...(inlineCoolMin !== undefined ? { cooldownMin: inlineCoolMin } : {}),
          }
        : undefined);

    if (preservedSpec) {
      const specTitle = String(obj.title || preservedSpec.title || '').trim().slice(0, 80) || undefined;
      byDate.set(date, {
        action: 'schedule',
        date,
        focus,
        durationMin,
        ...(specTitle ? { title: specTitle } : {}),
        ...(note ? { note } : {}),
        structuredSpec: preservedSpec,
      });
      continue;
    }

    const title = String(obj.title || '').trim().slice(0, 80) || undefined;

    // A title that paraphrases the rider's named sets ("VO2＋后程节奏") destroys the custom workout:
    // the compiler needs the N×M formulas. Repair deterministically before anything is compiled.
    const repaired = reconcileCustomWorkoutTitle({ title, userMessage });
    const repTitle = repaired.title.slice(0, 80);
    const effectiveFocus = repaired.focusHint || focus;

    byDate.set(date, {
      action: 'schedule',
      date,
      focus: effectiveFocus,
      durationMin,
      ...(repTitle ? { title: repTitle } : {}),
      ...(note ? { note } : {}),
    });
  }

  return Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Guardrail + Fallback:
 * 1. If `existingOps` is empty when the rider explicitly asked to schedule next week / this week / a day,
 *    synthesizes the full habit-aligned schedule via `buildHabitAlignedWeekScheduleOps`.
 * 2. If `existingOps` is a multi-day weekly schedule (>=3 workouts) and the rider did NOT explicitly
 *    name override weekdays or request shorter workouts:
 *    - Relocates workouts accidentally placed on a strict habitual rest day (`blendedRideFreq <= 0.2`)
 *      when habitual riding days were skipped;
 *    - Restores per-day habitual durations when the LLM under-sized a habitual >=90m day down to 45–60m!
 */
/**
 * Strict intent gate ensuring the coach NEVER auto-schedules, overwrites, or clears the rider's
 * Training Calendar on casual greetings ("早上好"), dining/nutrition chats, or read-only questions.
 */
export const REST_PERIOD_INTENT_RE =
  /休息期|休赛期|淡季|停训期|不想骑太多|不想练太多|少骑点?|少骑一点?|减量|降频|降量|降低.{0,8}(?:时长|频次|频率|总量|量)|(?:时长|频次|频率|总量).{0,8}(?:降低|减少|降一降|减一减|缩一缩|少一点)|少排.{0,4}点?|recovery\s+week|off[- ]?season|deload|taper\s+down|ride\s+less|fewer\s+(?:days|rides|sessions)|shorter\s+(?:rides|sessions)/i;

const EXTRA_REDUCE_INTENT_RE =
  /时长.{0,8}(?:频次|频率).{0,6}(?:都|也|再)?(?:降|减|少|低)|(?:频次|频率).{0,8}时长.{0,6}(?:都|也|再)?(?:降|减|少|低)|再少点?|再短点?|更少|更短|fewer\s+and\s+shorter|shorter\s+and\s+fewer/i;

const KEEP_SHORT_INTENSITY_RE =
  /保留短强度|短强度|短激活|激活课|opener|short\s+intensity/i;

export interface RestPeriodModeResult {
  isRestPeriod: boolean;
  wantsExtraShortAndFewer: boolean;
  keepShortIntensity: boolean;
}

export function detectRestPeriodMode(params: {
  userMessage: string;
  recentUserMessages?: string[];
  coachBrain?: CoachBrainState | null;
  coachMemory?: CoachMemoryProfile | null;
}): RestPeriodModeResult {
  const cur = String(params.userMessage || '').trim();
  const recentText = (params.recentUserMessages || []).slice(-4).join(' ');
  const memoryParts: string[] = [];
  if (params.coachMemory?.customNotes) memoryParts.push(params.coachMemory.customNotes);
  for (const fact of Object.values(params.coachBrain?.facts || {})) {
    if (fact?.summaryZh) memoryParts.push(fact.summaryZh);
    if (fact?.summaryEn) memoryParts.push(fact.summaryEn);
  }
  const memoryText = memoryParts.join(' ');
  const msgMatchesRest = REST_PERIOD_INTENT_RE.test(cur);
  const recentMatchesRest = REST_PERIOD_INTENT_RE.test(recentText);
  const memMatchesRest = /休息期|休赛期|淡季|off[- ]?season/i.test(memoryText);
  const isFollowUpScheduleTurn =
    /(?:从今天开始|从明天开始|重新排|重排|安排|排课|时长|频次|频率|不想骑|少骑|降低|减少)/i.test(
      cur
    );
  const isRestPeriod =
    msgMatchesRest ||
    (isFollowUpScheduleTurn && (recentMatchesRest || memMatchesRest));
  const wantsExtraShortAndFewer = EXTRA_REDUCE_INTENT_RE.test(cur);
  const keepShortIntensity = KEEP_SHORT_INTENSITY_RE.test(`${cur} ${recentText} ${memoryText}`);
  return { isRestPeriod, wantsExtraShortAndFewer, keepShortIntensity };
}

/**
 * Generates a genuinely reduced rest-period / deload schedule:
 * - Strictly <= 3 sessions in any 7-day window (drops to 2 when user asks to cut further).
 * - Strictly 30–45 min per session (never 60–90m+).
 * - Leaves all other days completely open for recovery.
 * - If `keepShortIntensity` is set, places at most ONE 30–40m short opener/activation ride.
 */
export function buildRestPeriodWeekScheduleOps(params: {
  blueprint: PersonalWeekHabitBlueprint;
  startDateYmd: string;
  windowDays?: number;
  maxSessions?: number;
  targetMin?: number;
  keepShortIntensity?: boolean;
  locale?: 'zh' | 'en';
}): LlmCalendarOp[] {
  const {
    blueprint,
    startDateYmd,
    windowDays = 7,
    keepShortIntensity = false,
    locale = 'zh',
  } = params;
  const isEn = locale === 'en';
  const maxSessions = Math.max(2, Math.min(3, params.maxSessions ?? 3));
  const baseMin = Math.max(30, Math.min(45, Math.round((params.targetMin ?? 35) / 5) * 5));
  const easyMin = Math.max(30, Math.min(45, baseMin));
  const openerMin = Math.max(30, Math.min(40, baseMin));

  const windowDates: string[] = [];
  for (let i = 0; i < Math.max(5, Math.min(7, windowDays)); i++) {
    windowDates.push(shiftYmdUtc(startDateYmd, i));
  }

  // Prefer spreading sessions >= 2 days apart across habitual riding days
  const picked: string[] = [];
  const activeCandidates = windowDates.filter((d) =>
    blueprint.habitualActiveDays.includes(getIsoWeekday(d))
  );
  const pools = [activeCandidates, windowDates];

  for (const pool of pools) {
    for (const d of pool) {
      if (picked.length >= maxSessions) break;
      if (picked.includes(d)) continue;
      const tooClose = picked.some((p) => Math.abs(diffDaysUtc(d, p)) < 2);
      if (!tooClose) picked.push(d);
    }
    if (picked.length >= maxSessions) break;
  }
  picked.sort((a, b) => a.localeCompare(b));

  // If keepShortIntensity: place at most 1 short opener in the middle (or last if 2 sessions)
  const openerIdx = keepShortIntensity && picked.length >= 2 ? Math.floor(picked.length / 2) : keepShortIntensity ? 0 : -1;

  return picked.map((date, idx) => {
    if (idx === openerIdx) {
      return {
        action: 'schedule' as const,
        date,
        focus: 'tempo' as CalendarOpFocus,
        durationMin: openerMin,
        title: isEn
          ? `Short Opener Activation 3×2m`
          : `短促激活 3×2分钟`,
        note: isEn
          ? 'Rest-period micro-opener to keep leg snap without fatigue'
          : '休息期保留短促激活刺激，不累积疲劳',
      };
    }
    const isEasyRecovery = idx === 0;
    return {
      action: 'schedule' as const,
      date,
      focus: (isEasyRecovery ? 'recovery' : 'endurance') as CalendarOpFocus,
      durationMin: easyMin,
      title: isEn
        ? isEasyRecovery
          ? `Easy Z1 Spin · ${easyMin}m`
          : `Light Z2 Aerobic Spin · ${easyMin}m`
        : isEasyRecovery
          ? `轻松排酸荡腿 · ${easyMin}分钟`
          : `轻松低强度有氧 · ${easyMin}分钟`,
      note: isEn
        ? 'Rest-period low-volume aerobic maintenance'
        : '休息期减量低强度有氧，保持腿感轻快',
    };
  });
}

function enforceRestPeriodOpsGuardrail(params: {
  ops: LlmCalendarOp[];
  restMode: RestPeriodModeResult;
  previousPlannedCount: number;
  previousAvgMin: number;
  todayYmd: string;
  locale?: 'zh' | 'en';
}): LlmCalendarOp[] {
  const { ops, restMode, previousPlannedCount, previousAvgMin, todayYmd, locale = 'zh' } = params;
  const isEn = locale === 'en';
  const clears = ops.filter((o) => o.action === 'clear');
  const scheds = ops.filter((o) => o.action === 'schedule').sort((a, b) => a.date.localeCompare(b.date));
  if (scheds.length === 0) return ops;

  const targetMaxDays =
    restMode.wantsExtraShortAndFewer && previousPlannedCount >= 3
      ? Math.max(2, Math.min(2, previousPlannedCount - 1))
      : restMode.wantsExtraShortAndFewer
        ? 2
        : 3;

  const targetMaxMin =
    restMode.wantsExtraShortAndFewer && previousAvgMin > 0
      ? Math.max(30, Math.min(40, Math.round((previousAvgMin - 5) / 5) * 5))
      : 45;

  // Keep well-spaced subset up to `targetMaxDays`
  const kept: LlmCalendarOp[] = [];
  for (const op of scheds) {
    if (kept.length >= targetMaxDays) break;
    if (kept.some((k) => Math.abs(diffDaysUtc(op.date, k.date)) < 2)) continue;
    kept.push(op);
  }
  if (kept.length < Math.min(targetMaxDays, scheds.length)) {
    for (const op of scheds) {
      if (kept.length >= targetMaxDays) break;
      if (!kept.some((k) => k.date === op.date)) kept.push(op);
    }
  }
  kept.sort((a, b) => a.date.localeCompare(b.date));

  let usedHardCount = 0;
  const clamped = kept.map((op, idx) => {
    const clampedMin = Math.max(
      30,
      Math.min(targetMaxMin, Math.round((op.durationMin || 35) / 5) * 5)
    );
    const isHardOrTempo =
      HARD_FOCUSES.has(op.focus || 'endurance') ||
      op.focus === 'tempo' ||
      Boolean(op.title && /激活|opener|阈值|间歇|甜区|vo2/i.test(op.title));

    let nextFocus: CalendarOpFocus = op.focus || 'endurance';
    let nextTitle = op.title;

    if (isHardOrTempo) {
      if (restMode.keepShortIntensity && usedHardCount === 0) {
        usedHardCount++;
        nextFocus = 'tempo';
        nextTitle = isEn ? `Short Opener Activation 3×2m` : `短促激活 3×2分钟`;
      } else {
        nextFocus = idx === 0 ? 'recovery' : 'endurance';
        nextTitle = isEn
          ? idx === 0
            ? `Easy Z1 Spin · ${clampedMin}m`
            : `Light Z2 Aerobic Spin · ${clampedMin}m`
          : idx === 0
            ? `轻松排酸荡腿 · ${clampedMin}分钟`
            : `轻松低强度有氧 · ${clampedMin}分钟`;
      }
    } else if (clampedMin !== op.durationMin) {
      nextTitle = isEn
        ? nextFocus === 'recovery'
          ? `Easy Z1 Spin · ${clampedMin}m`
          : `Light Z2 Aerobic Spin · ${clampedMin}m`
        : nextFocus === 'recovery'
          ? `轻松排酸荡腿 · ${clampedMin}分钟`
          : `轻松低强度有氧 · ${clampedMin}分钟`;
    }

    const nextDur = Math.min(45, clampedMin);
    const changedByRestGuard =
      nextFocus !== (op.focus || 'endurance') || nextDur !== (op.durationMin || 35) || nextTitle !== op.title;
    return {
      ...op,
      focus: nextFocus,
      durationMin: nextDur,
      title: nextTitle,
      ...(changedByRestGuard
        ? { compiledWorkout: undefined, structuredSpec: undefined, compiledReceipt: undefined }
        : {}),
    };
  });

  void todayYmd;
  return [...clears, ...clamped].sort((a, b) => a.date.localeCompare(b.date));
}

export function hasExplicitCalendarMutationIntent(
  userMessage: string,
  recentUserMessages?: string[]
): boolean {
  const msg = String(userMessage || '').trim();
  if (!msg) return false;

  if (extractExplicitTodayPlannedMin(msg) !== null) return true;

  // Explicit Chinese calendar scheduling / rescheduling / clearing / overload pushback
  if (
    /(?:安排|排一下|排个|排一节|排入|排好|排课|规划|制定|设计|生成|重排|改课|换课|调课|调整|挪到|移到|顺延).{0,18}(?:课|训练|计划|骑行|日历|本周|这周|这一周|下(?:一)?周|接下来|今天|明天|后天|周[一二三四五六日天]|星期[一二三四五六日天])|(?:下(?:一)?周|这周|本周|明天|今天|后天|周[一二三四五六日天]).{0,14}(?:怎么排|帮我排|给我排|加一?[节堂个]|排一?[节堂个]|换一?[节堂个]|改一?[节堂个]|改成|换成|取消|删掉|移除|清空|不骑了|改休息|全休|歇了|受不了|吃不消|顶不住|真要|还上|再上)|(?:把|将).{0,12}(?:课|训练|明天|今天|后天|周[一二三四五六日天]).{0,12}(?:取消|删掉|移除|清空|改成|换成|挪到|移到|顺延)|(?:取消|删掉|清空).{0,10}(?:课|训练|骑行|排课|日程)/i.test(
      msg
    )
  ) {
    return true;
  }

  // Follow-up refinements right after a scheduling turn (e.g. "需要从今天开始安排" / "我在休息期我不想骑太多" / "时长和频次都降低")
  const recentText = (recentUserMessages || []).slice(-3).join(' ');
  const hadRecentScheduleTurn =
    /(?:安排|排一下|排个|排课|重排|课表|计划|schedule|arrange|plan)/i.test(recentText);
  if (
    hadRecentScheduleTurn &&
    /(?:从今天开始|从明天开始|今天开始|明天开始|安排|不想骑太多|不想练太多|少骑|减量|降频|降量|时长.{0,8}(?:降|减|少|低)|频次.{0,8}(?:降|减|少|低)|频率.{0,8}(?:降|减|少|低)|休息期)/i.test(
      msg
    )
  ) {
    return true;
  }

  // Explicit English calendar scheduling / clearing / shifting
  if (
    /\b(?:schedule|reschedule|rearrange|arrange|plan|build|adjust|move|swap|shift|push|cancel|clear|remove|delete|skip)\b.{0,28}\b(?:week|tomorrow|today|mon|tue|wed|thu|fri|sat|sun|monday|tuesday|wednesday|thursday|friday|saturday|sunday|workout|ride|session|calendar|plan|threshold|endurance|recovery|intervals?)\b|\b(?:take|make)\s+(?:tomorrow|today)\s+(?:off|rest)\b/i.test(
      msg
    )
  ) {
    return true;
  }

  return false;
}

export function buildFallbackCalendarOpsIfNeeded(params: {
  userMessage: string;
  recentUserMessages?: string[];
  existingOps: LlmCalendarOp[];
  /** True when `existingOps` came from explicit `schedule_workout` / `clear_calendar_day` tool calls. */
  opsFromTools?: boolean;
  todayYmd: string;
  activities: ActivityRecord[];
  scheduledWorkouts?: ScheduledWorkoutItem[];
  activePlan?: TrainingPlan | null;
  strengthActivities?: StrengthActivityRecord[];
  coachBrain?: CoachBrainState | null;
  coachMemory?: CoachMemoryProfile | null;
  locale?: 'zh' | 'en';
}): LlmCalendarOp[] {
  const msg = params.userMessage.trim();
  const isEn = params.locale === 'en';
  const scheduledWorkouts = params.scheduledWorkouts || [];
  const activePlan = params.activePlan || null;

  // 1) If rider replied "A" or "B" to an active consultative Plan A / Plan B proposal, execute that chosen option immediately!
  const pendingAbPick = resolvePendingAbChoice({
    brain: params.coachBrain,
    userMessage: msg,
    todayYmd: params.todayYmd,
  });
  if (pendingAbPick && pendingAbPick.chosen.ops.length > 0) {
    return sanitizeLlmCalendarOps(pendingAbPick.chosen.ops, params.todayYmd);
  }

  // 2) If rider is asking an open-ended single-day adjustment consultation ("今天课程需要调整"),
  //    present Plan A vs Plan B first and wait for their choice instead of mutating calendar unprompted!
  const hasTodayPlanned =
    scheduledWorkouts.some((s) => s && s.status === 'planned' && s.date === params.todayYmd) ||
    listAppliedPlanWorkoutDays(activePlan).some((d) => d.date === params.todayYmd);
  if (
    isConsultativeSingleDayAdjustQuery({
      userMessage: msg,
      hasTodayPlannedWorkout: hasTodayPlanned,
    })
  ) {
    return [];
  }

  // When the model explicitly called `schedule_workout` / `clear_calendar_day` under `allowWrite: true`,
  // never let the legacy phrasing regex silently drop those tool ops. Only gate JSON/fallback synthesis.
  if (
    !(params.opsFromTools && params.existingOps.length > 0) &&
    !hasExplicitCalendarMutationIntent(msg, params.recentUserMessages)
  ) {
    return [];
  }
  const explicitTodayMinOverride = extractExplicitTodayPlannedMin(msg);

  const blueprint = buildPersonalWeekHabitBlueprint({
    todayYmd: params.todayYmd,
    activities: params.activities,
    strengthActivities: params.strengthActivities,
    coachBrain: params.coachBrain,
    coachMemory: params.coachMemory,
  });

  const restMode = detectRestPeriodMode({
    userMessage: msg,
    recentUserMessages: params.recentUserMessages,
    coachBrain: params.coachBrain,
    coachMemory: params.coachMemory,
  });

  const futurePlannedNow = scheduledWorkouts.filter(
    (s) => s && s.status === 'planned' && s.date >= params.todayYmd && s.date <= shiftYmdUtc(params.todayYmd, 13)
  );
  const previousPlannedCount = futurePlannedNow.length;
  const previousAvgMin =
    previousPlannedCount > 0
      ? Math.round(
          futurePlannedNow.reduce((sum, s) => sum + Math.round((s.workout?.duration_seconds || 0) / 60), 0) /
            previousPlannedCount
        )
      : 0;

  const userNamedSpecificWeekday =
    /周[一二三四五六日天]|星期[一二三四五六日天]|\b(mon|tue|wed|thu|fri|sat|sun)(?:day)?\b/i.test(
      msg
    );
  const userAskedCutVolume =
    restMode.isRestPeriod ||
    /减量|砍量|缩量|恢复周|轻松周|没时间|时间少|只骑\s*\d|less time|cut volume|deload|short/i.test(
      msg
    );

  // Case A: Live LLM already returned calendarOps -> enforce rest-period limits FIRST (never inflate!)
  if (params.existingOps.length > 0) {
    if (restMode.isRestPeriod) {
      return enforceRestPeriodOpsGuardrail({
        ops: params.existingOps,
        restMode,
        previousPlannedCount,
        previousAvgMin,
        todayYmd: params.todayYmd,
        locale: params.locale,
      });
    }

    const schedOps = params.existingOps.filter((o) => o.action === 'schedule');

    if (blueprint.hasEnoughHistory && schedOps.length >= 1 && !userNamedSpecificWeekday && !userAskedCutVolume) {
      const firstMon = getMondayOfWeek(schedOps[0].date);
      const sameWeek = schedOps.every((o) => getMondayOfWeek(o.date) === firstMon);
      const hitStrictRestDay = schedOps.some((o) => {
        const slot = blueprint.days[getIsoWeekday(o.date)];
        return Boolean(slot && slot.isHabitualRest && slot.blendedRideFreq <= 0.22);
      });
      const hitBlockFatigueIntensityViolation = schedOps.some((o) => {
        if (!HARD_FOCUSES.has(o.focus || 'endurance')) return false;
        const elig = evaluateDayIntensityEligibility({
          targetDateYmd: o.date,
          todayYmd: params.todayYmd,
          activities: params.activities,
          scheduledWorkouts,
          activePlan,
          blueprint,
          explicitTodayMinOverride,
        });
        return !elig.allowHighIntensity;
      });
      const minSchedDate = schedOps[0].date;
      const scheduledWds = new Set(schedOps.map((o) => getIsoWeekday(o.date)));
      const minFloorDate = params.todayYmd > minSchedDate ? params.todayYmd : minSchedDate;
      const expectedWdsInRange = blueprint.habitualActiveDays.filter(
        (wd) => shiftYmdUtc(firstMon, wd - 1) >= minFloorDate
      );
      const missedHabitDays =
        schedOps.length >= 2
          ? expectedWdsInRange.filter((wd) => !scheduledWds.has(wd))
          : [];

      if (
        sameWeek &&
        (hitBlockFatigueIntensityViolation ||
          (schedOps.length >= 2 && (hitStrictRestDay || missedHabitDays.length >= 1)) ||
          (schedOps.length === 1 && hitStrictRestDay && !/明天|今天|后天|tomorrow|today/i.test(msg)))
      ) {
        return buildHabitAlignedWeekScheduleOps({
          blueprint,
          weekMondayYmd: firstMon,
          minDateYmd: params.todayYmd,
          todayYmd: params.todayYmd,
          activities: params.activities,
          scheduledWorkouts,
          activePlan,
          explicitTodayMinOverride,
          userMessage: msg,
          locale: params.locale,
        });
      }

      // Even when weekdays match, prevent under-sizing habitual >=90m days down to generic 45–60m!
      // Never silently inflate an explicitly compiled custom workout (compiledWorkout / structuredSpec).
      return params.existingOps.map((op) => {
        if (op.action !== 'schedule') return op;
        if (op.compiledWorkout || op.structuredSpec) return op;
        const wd = getIsoWeekday(op.date);
        const slot = blueprint.days[wd];
        if (!slot || !slot.isHabitualRide || slot.typicalMin < 85) return op;
        const curDur = op.durationMin || 60;
        if (curDur < slot.typicalMin * 0.72) {
          const upgradedFocus: CalendarOpFocus =
            op.focus === 'recovery' && slot.typicalMin >= 105 ? 'endurance' : op.focus || 'endurance';
          const upgradedTitle =
            op.focus === 'recovery' && slot.typicalMin >= 105
              ? isEn
                ? 'Steady Low-Z2 Aerobic Endurance'
                : '低强度稳态有氧耐力'
              : op.title;
          return {
            ...op,
            focus: upgradedFocus,
            durationMin: slot.typicalMin,
            title: upgradedTitle,
          };
        }
        return op;
      });
    }

    return params.existingOps;
  }

  if (!msg) return [];

  // Guardrail for pushback / overload notice ("可是我今天要骑3小时" / "明天再上阈值吃不消") when tomorrow currently has an unsafe hard workout scheduled!
  const tomorrowYmd = shiftYmdUtc(params.todayYmd, 1);
  const schedTomorrow = scheduledWorkouts.find(
    (s) => s && s.date === tomorrowYmd && s.status !== 'skipped'
  );
  if (
    schedTomorrow &&
    isHighIntensityWorkout(schedTomorrow.workout, schedTomorrow.title) &&
    (explicitTodayMinOverride !== null ||
      /明天.{0,12}(?:还|再|怎么|真要|受不了|吃不消|太累|休息|阈值|强度)|调整.{0,8}(?:明天|接下来|本周|这周)/i.test(
        msg
      ))
  ) {
    const tomorrowElig = evaluateDayIntensityEligibility({
      targetDateYmd: tomorrowYmd,
      todayYmd: params.todayYmd,
      activities: params.activities,
      scheduledWorkouts,
      activePlan,
      blueprint,
      explicitTodayMinOverride,
    });
    if (!tomorrowElig.allowHighIntensity) {
      const thisMon = getMondayOfWeek(tomorrowYmd);
      return buildHabitAlignedWeekScheduleOps({
        blueprint,
        weekMondayYmd: thisMon,
        minDateYmd: tomorrowYmd,
        todayYmd: params.todayYmd,
        activities: params.activities,
        scheduledWorkouts,
        activePlan,
        explicitTodayMinOverride,
        userMessage: msg,
        locale: params.locale,
      });
    }
  }

  // Case B: Empty existingOps -> synthesize rest-period or habit-aligned schedule
  if (restMode.isRestPeriod) {
    const asksNextWeekRest = /下(?:一)?周|next\s+week/i.test(msg);
    const startFromToday = /从今天开始|今天开始|from\s+today|starting\s+today/i.test(msg) || !asksNextWeekRest;
    const startDate = startFromToday
      ? params.todayYmd
      : shiftYmdUtc(getMondayOfWeek(params.todayYmd), 7);
    const maxSessions =
      restMode.wantsExtraShortAndFewer && previousPlannedCount >= 3
        ? Math.max(2, Math.min(2, previousPlannedCount - 1))
        : restMode.wantsExtraShortAndFewer
          ? 2
          : 3;
    const targetMin =
      restMode.wantsExtraShortAndFewer && previousAvgMin > 0
        ? Math.max(30, Math.min(35, Math.round((previousAvgMin - 5) / 5) * 5))
        : restMode.wantsExtraShortAndFewer
          ? 30
          : 40;
    return buildRestPeriodWeekScheduleOps({
      blueprint,
      startDateYmd: startDate,
      windowDays: 7,
      maxSessions,
      targetMin,
      keepShortIntensity: restMode.keepShortIntensity,
      locale: params.locale,
    });
  }

  const asksNextWeek =
    /(?:安排|排一下|排个|规划|制定|设计|生成|排入|排好).{0,16}下(?:一)?周.{0,10}(?:课|训练|计划|骑行|日历)|下(?:一)?周.{0,12}(?:怎么排|帮我排|安排.{0,8}课|排课)|(?:plan|schedule|arrange|build).{0,20}next week/i.test(
      msg
    );
  const asksThisWeek =
    !asksNextWeek &&
    /(?:安排|排一下|排个|规划|制定|调整|重排|帮我排).{0,14}(?:这周|本周|这一周|接下来几天).{0,10}(?:课|训练|计划|骑行|日历)|(?:plan|schedule|arrange).{0,20}(?:this week|my week)/i.test(
      msg
    );

  const asksClearTomorrow =
    /(?:把)?明天.{0,8}(?:的课|排课|训练)?.{0,6}(?:取消|删掉|移除|清空|改成休息|不骑了)|cancel tomorrow'?s (?:ride|workout)/i.test(
      msg
    );
  if (asksClearTomorrow) {
    return [{ action: 'clear', date: shiftYmdUtc(params.todayYmd, 1) }];
  }

  if (!asksNextWeek && !asksThisWeek) {
    const singleDayM = msg.match(
      /(?:帮我|给我|在|把)?(今天|明天|后天|下?周[一二三四五六日天]).{0,10}(?:安排|排一节|加一节|排个|换一节|改成).{0,12}(轻松|恢复|排酸|有氧|耐力|甜区|阈值|间歇|冲刺|vo2)/i
    );
    if (singleDayM) {
      const dayWord = singleDayM[1];
      const kindWord = singleDayM[2].toLowerCase();
      let targetDate = params.todayYmd;
      if (dayWord === '明天') targetDate = shiftYmdUtc(params.todayYmd, 1);
      else if (dayWord === '后天') targetDate = shiftYmdUtc(params.todayYmd, 2);
      else {
        const wdMap: Record<string, number> = {
          一: 1,
          二: 2,
          三: 3,
          四: 4,
          五: 5,
          六: 6,
          日: 7,
          天: 7,
        };
        const ch = dayWord.slice(-1);
        const targetIso = wdMap[ch] || 2;
        const thisMon = getMondayOfWeek(params.todayYmd);
        const baseMon = dayWord.startsWith('下') ? shiftYmdUtc(thisMon, 7) : thisMon;
        targetDate = shiftYmdUtc(baseMon, targetIso - 1);
        if (targetDate < params.todayYmd) targetDate = shiftYmdUtc(targetDate, 7);
      }
      const targetWd = getIsoWeekday(targetDate);
      const focus: CalendarOpFocus = /轻松|恢复|排酸/.test(kindWord)
        ? 'recovery'
        : /有氧|耐力/.test(kindWord)
          ? 'endurance'
          : /甜区/.test(kindWord)
            ? 'sweetspot'
            : /vo2|冲刺/.test(kindWord)
              ? 'vo2max'
              : 'threshold';
      const minM = msg.match(/(\d{2,3})\s*(?:分钟|min|m\b)/i);
      const hrM = !minM ? msg.match(/(\d(?:\.\d)?)\s*(?:小时|h\b)/i) : null;
      const habitualDayMin = blueprint.days[targetWd]?.typicalMin || 60;
      const durationMin = minM
        ? Math.max(30, Math.min(240, Number(minM[1])))
        : hrM
          ? Math.max(30, Math.min(300, Math.round(Number(hrM[1]) * 60)))
          : focus === 'recovery'
            ? Math.min(60, habitualDayMin)
            : habitualDayMin;
      return [{ action: 'schedule', date: targetDate, focus, durationMin }];
    }
    return [];
  }

  const thisMon = getMondayOfWeek(params.todayYmd);
  const weekMon = asksNextWeek ? shiftYmdUtc(thisMon, 7) : thisMon;
  return buildHabitAlignedWeekScheduleOps({
    blueprint,
    weekMondayYmd: weekMon,
    minDateYmd: params.todayYmd,
    todayYmd: params.todayYmd,
    activities: params.activities,
    scheduledWorkouts,
    activePlan,
    explicitTodayMinOverride,
    userMessage: msg,
    locale: params.locale,
  });
}

function sanitizeCoachOpNoteForDescription(rawNote: string | undefined, targetDate: string, todayYmd: string): string {
  const clean = String(rawNote || '').trim();
  if (!clean) return '';
  // Strip confusing relative date words ("昨天阈值后...") when targetDate is in the future (> todayYmd + 1)
  if (targetDate > shiftYmdUtc(todayYmd, 1) && /昨天|昨日|yesterday/i.test(clean)) {
    return '';
  }
  return clean;
}

export function resolveCatalogOrSynthesizedWorkout(params: {
  op: LlmCalendarOp;
  todayYmd: string;
  catalog: Workout[];
  hydrateWorkout: (w: Workout) => Workout;
  usedIds: Set<string>;
  weekIdx: number;
}): Workout {
  const { op, todayYmd, catalog, hydrateWorkout, usedIds, weekIdx } = params;

  // 0. AUTHORITATIVE PRE-COMPILED STRUCTURED WORKOUT:
  // When `schedule_workout` already compiled the workout deterministically from `StructuredWorkoutSpec`
  // and returned `compiledReceipt` to the LLM, use that exact workout directly without re-guessing!
  if (
    op.compiledWorkout &&
    Array.isArray(op.compiledWorkout.blocks) &&
    op.compiledWorkout.blocks.length > 0
  ) {
    usedIds.add(op.compiledWorkout.id);
    return op.compiledWorkout;
  }
  if (op.structuredSpec) {
    const compiled = compileWorkoutFromStructuredSpec(op.structuredSpec);
    usedIds.add(compiled.workout.id);
    return compiled.workout;
  }

  const focus = op.focus || 'endurance';
  const targetMin = Math.max(25, op.durationMin || 60);
  const targetSec = targetMin * 60;
  const safeNote = sanitizeCoachOpNoteForDescription(op.note, op.date, todayYmd);

  // 1. Pure steady Z2 synthesis whenever post-quality low-Z2 or steady aerobic >= 95m is requested (without interval spec)
  const titleSpec = parseWorkoutTitleStructureSpec(op.title, focus);
  const wantsPureSteadyZ2 =
    !titleSpec &&
    (focus === 'endurance' || focus === 'recovery') &&
    (targetSec >= 5700 ||
      /低强度|稳态|恢复|排酸|low[- ]?z2|steady/i.test(`${op.title || ''} ${safeNote}`));
  if (wantsPureSteadyZ2) {
    const pureZ2 = buildPureSteadyZ2Workout({
      durationMin: targetMin,
      isPostQuality:
        focus === 'recovery' || /低强度|恢复|排酸|low[- ]?z2|消化/i.test(`${op.title || ''} ${safeNote}`),
      customTitle: op.title,
      customNote: safeNote || undefined,
    });
    usedIds.add(pureZ2.id);
    return pureZ2;
  }

  // 2. STRICT 1:1 TITLE-TO-BLOCKS SYNTHESIS:
  // Whenever `op.title` specifies an explicit interval formula (e.g. "阈值过欠 5×10分钟", "阈值高低交替 3×12分",
  // "持续阈值 3×15分", "长骑 + VO2 6×3分钟", "40/20 间歇 3×8分"), synthesize exact matching blocks so
  // title and bar chart NEVER disagree!
  if (titleSpec) {
    const exactBuilt = buildStructuredWorkoutFromTitleSpec({
      spec: titleSpec,
      rawTitle: op.title || '',
      durationMin: targetMin,
      focus,
      note: safeNote || undefined,
    });
    usedIds.add(exactBuilt.id);
    return exactBuilt;
  }

  const npBounds: Record<CalendarOpFocus, [number, number]> = {
    recovery: [0.45, 0.62],
    endurance: [0.61, 0.74],
    tempo: [0.73, 0.82],
    sweetspot: [0.8, 0.89],
    threshold: [0.82, 0.96],
    vo2max: [0.86, 1.02],
    anaerobic: [0.84, 1.05],
    sprint: [0.75, 0.98],
  };
  const [minNp, maxNp] = npBounds[focus];

  // 3. Generic title without interval numbers on <105m ride: pick matching catalog workout & KEEP its real structure-accurate name!
  if (targetSec < 6300) {
    const candidates = catalog.filter((w) => {
      if (usedIds.has(w.id)) return false;
      const durDiff = Math.abs((w.duration_seconds || 0) - targetSec);
      if (durDiff > 480) return false;
      if ((focus === 'endurance' || focus === 'recovery') && !isPureAerobicWorkout(w)) return false;
      if (w.category === 'test') return false;
      const catMatch =
        w.category === focus || (Array.isArray(w.tags) && w.tags.includes(focus));
      const npMatch = w.normalized_power_pct >= minNp && w.normalized_power_pct <= maxNp;
      return catMatch && npMatch;
    });

    if (candidates.length > 0) {
      candidates.sort(
        (a, b) =>
          Math.abs(a.duration_seconds - targetSec) - Math.abs(b.duration_seconds - targetSec)
      );
      const chosen = hydrateWorkout(candidates[0]);
      usedIds.add(chosen.id);
      // NEVER overwrite a structured catalog workout's name (e.g. 3×20m) with a conflicting custom title!
      return {
        ...chosen,
        ...(safeNote && !chosen.description ? { description: safeNote } : {}),
      };
    }
  }

  // 4. Synthesize tailored duration workout and reconcile its title against actual blocks (never overwrite after reconcile!)
  const mappedFocus =
    focus === 'anaerobic' || focus === 'sprint' ? 'vo2max' : focus;
  const built = buildTailoredDurationWorkout({
    durationMin: targetMin,
    focus: mappedFocus,
    label: op.title,
    weekIndex: weekIdx,
  });
  built.name = reconcileWorkoutTitleWithBlocks(built);
  if (safeNote && !built.description) {
    built.description = safeNote;
  }
  usedIds.add(built.id);
  return built;
}

export function executeCoachCalendarOps(params: {
  ops: LlmCalendarOp[];
  todayYmd: string;
  scheduledWorkouts: ScheduledWorkoutItem[];
  recentActivities?: ActivityRecord[];
  activePlan?: TrainingPlan | null;
  catalog: Workout[];
  hydrateWorkout: (w: Workout) => Workout;
  effectiveMaxDurationMin?: number | null;
  blockHighIntensityToday?: boolean;
  explicitTodayMinOverride?: number | null;
  replaceWindow?: { from: string; to: string } | null;
  ctl?: number | null;
  tsb?: number | null;
  wellnessRecent?: WellnessSnapshot[];
  hardVetoReasons?: string[];
  softCautionReasons?: string[];
}): {
  nextScheduledWorkouts: ScheduledWorkoutItem[];
  receipt: CoachChatScheduledCalendar | null;
} {
  const {
    ops,
    todayYmd,
    scheduledWorkouts,
    recentActivities = [],
    activePlan,
    catalog,
    hydrateWorkout,
    effectiveMaxDurationMin,
    blockHighIntensityToday,
    explicitTodayMinOverride = null,
    replaceWindow = null,
    ctl = null,
    tsb = null,
    wellnessRecent,
    hardVetoReasons,
    softCautionReasons,
  } = params;
  if (!ops || ops.length === 0) {
    return { nextScheduledWorkouts: scheduledWorkouts, receipt: null };
  }

  const simLoads = new Map<string, { min: number; tss: number; isQuality: boolean }>();
  const safeOps: LlmCalendarOp[] = [];

  for (const rawOp of ops) {
    if (rawOp.action === 'clear') {
      simLoads.set(rawOp.date, { min: 0, tss: 0, isQuality: false });
      safeOps.push(rawOp);
      continue;
    }
    let focus: CalendarOpFocus = rawOp.focus || 'endurance';
    let durationMin = rawOp.durationMin || 60;
    let title = rawOp.title;

    if (rawOp.date === todayYmd) {
      if (effectiveMaxDurationMin && durationMin > effectiveMaxDurationMin) {
        durationMin = Math.max(25, effectiveMaxDurationMin);
      }
      if (blockHighIntensityToday && HARD_FOCUSES.has(focus)) {
        focus = 'recovery';
        title = undefined;
      }
    }

    const isHard =
      HARD_FOCUSES.has(focus) ||
      Boolean(title && HIGH_INTENSITY_TITLE_RE.test(title)) ||
      Boolean(rawOp.compiledWorkout && isHighIntensityWorkout(rawOp.compiledWorkout, title));
    if (isHard) {
      const elig = evaluateDayIntensityEligibility({
        targetDateYmd: rawOp.date,
        todayYmd,
        activities: recentActivities,
        scheduledWorkouts,
        activePlan,
        explicitTodayMinOverride,
        simulatedOverrides: simLoads,
        ctl,
        tsb,
        wellnessRecent,
        hardVetoReasons,
        softCautionReasons,
      });
      if (elig.eligibilityTier === 'HARD_VETO') {
        focus = durationMin >= 75 ? 'endurance' : 'recovery';
        title = durationMin >= 75 ? '低强度稳态有氧耐力' : '轻松排酸恢复骑';
      }
    }

    const modifiedBySafety =
      focus !== (rawOp.focus || 'endurance') || durationMin !== (rawOp.durationMin || 60);
    const finalIsHard = HARD_FOCUSES.has(focus);
    const effectiveTss =
      !modifiedBySafety && rawOp.compiledWorkout
        ? Math.round(
            ((rawOp.compiledWorkout.duration_seconds || durationMin * 60) / 3600) *
              Math.pow(rawOp.compiledWorkout.normalized_power_pct || (finalIsHard ? 0.85 : 0.66), 2) *
              100
          )
        : Math.round(durationMin * (finalIsHard ? 1.12 : 0.68));
    simLoads.set(rawOp.date, {
      min: durationMin,
      tss: effectiveTss,
      isQuality: finalIsHard,
    });

    safeOps.push({
      ...rawOp,
      focus,
      durationMin,
      title,
      ...(modifiedBySafety
        ? { compiledWorkout: undefined, structuredSpec: undefined, compiledReceipt: undefined }
        : {}),
    });
  }

  const touchedDates = new Set(safeOps.map((o) => o.date));
  const schedDates = safeOps
    .filter((o) => o.action === 'schedule')
    .map((o) => o.date)
    .sort();
  // Anti-stacking: whenever re-scheduling >= 2 days, clear ALL prior unfinished `planned` workouts
  // inside the target 7~14 day cycle window so old 6-day plans and new 3-day plans NEVER stack!
  let effectiveWindow: { from: string; to: string } | null = replaceWindow;
  if (!effectiveWindow && schedDates.length >= 2) {
    const minD = schedDates[0];
    const maxD = schedDates[schedDates.length - 1];
    const minEnd = shiftYmdUtc(minD, 6);
    const maxEnd = shiftYmdUtc(minD, 13);
    const rawTo = maxD > minEnd ? maxD : minEnd;
    effectiveWindow = {
      from: minD,
      to: rawTo > maxEnd ? maxEnd : rawTo,
    };
  }
  const shouldReplaceItem = (item: ScheduledWorkoutItem): boolean => {
    if (!item) return false;
    if (touchedDates.has(item.date)) return true;
    if (
      effectiveWindow &&
      item.status === 'planned' &&
      item.date >= effectiveWindow.from &&
      item.date <= effectiveWindow.to
    ) {
      return true;
    }
    return false;
  };
  const previousItems = (scheduledWorkouts || []).filter(shouldReplaceItem);
  const untouchedItems = (scheduledWorkouts || []).filter((item) => !shouldReplaceItem(item));

  const appliedPlanDates = new Set<string>(listAppliedPlanWorkoutDays(activePlan).map((d) => d.date));

  const nowIso = new Date().toISOString();
  const usedIds = new Set<string>();
  const addedItems: CoachChatScheduledCalendarEntry[] = [];
  const clearedDates: string[] = [];
  const clearedOverrideIds: string[] = [];
  const createdRecords: ScheduledWorkoutItem[] = [];
  const clearTombstones: ScheduledWorkoutItem[] = [];

  safeOps.forEach((op, idx) => {
    if (op.action === 'clear') {
      clearedDates.push(op.date);
      // If this cleared date came from an applied training plan (`appliedToCalendar === true`),
      // insert a hidden `plan_override` skipped tombstone so `resolveCalendarDay`, `calendarEngine`,
      // and 48h eligibility actually suppress that plan day (and undo cleanly removes the tombstone).
      if (appliedPlanDates.has(op.date)) {
        const tombstoneId = `sched_clear_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`;
        clearedOverrideIds.push(tombstoneId);
        clearTombstones.push({
          id: tombstoneId,
          date: op.date,
          source: 'plan_override',
          workoutId: `rest_clear_${op.date}`,
          workout: {
            id: `rest_clear_${op.date}`,
            name: '休息日',
            category: 'recovery',
            duration_seconds: 0,
            normalized_power_pct: 0,
            intensity_factor: 0,
            tss: 0,
            description: '由私教取消当日排课改为休息',
            tags: ['rest'],
            blocks: [],
            raw_zwo_file: '',
          },
          title: '休息日（已取消排课）',
          notes: '由私教取消当日排课改为休息',
          status: 'skipped',
          createdAt: nowIso,
          updatedAt: nowIso,
        });
      }
      return;
    }
    const workout = resolveCatalogOrSynthesizedWorkout({
      op,
      todayYmd,
      catalog,
      hydrateWorkout,
      usedIds,
      weekIdx: (idx % 3) + 1,
    });
    const source = appliedPlanDates.has(op.date) ? 'plan_override' : 'today_coach';
    const itemId = `sched_chat_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`;
    // ALWAYS synchronize scheduled title with `workout.name` so title and blocks can NEVER diverge!
    const title = String(workout.name || op.title || '结构化训练').slice(0, 80);
    const created: ScheduledWorkoutItem = {
      id: itemId,
      date: op.date,
      source,
      workoutId: workout.id,
      workout,
      title,
      notes: sanitizeCoachOpNoteForDescription(op.note, op.date, todayYmd) || '由今日私教排入训练日历',
      status: 'planned',
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    createdRecords.push(created);
    addedItems.push({
      itemId,
      date: op.date,
      title,
      durationMin: Math.round((workout.duration_seconds || 3600) / 60),
      category: workout.category,
      npPct: Math.round((workout.normalized_power_pct || 0.65) * 100),
      workout,
    });
  });

  const dedupedCreated = dedupeScheduledWorkouts(createdRecords).items;
  const keptItemIds = new Set(dedupedCreated.map((r) => r.id));
  const dedupedAddedItems = addedItems.filter((a) => keptItemIds.has(a.itemId));

  const windowClearedDates = Array.from(
    new Set(
      previousItems
        .filter((p) => p && !touchedDates.has(p.date))
        .map((p) => p.date)
    )
  ).sort();
  const allClearedDates = Array.from(new Set([...clearedDates, ...windowClearedDates])).sort();

  if (dedupedAddedItems.length === 0 && allClearedDates.length === 0) {
    return { nextScheduledWorkouts: scheduledWorkouts, receipt: null };
  }

  const nextScheduledWorkouts = [...untouchedItems, ...dedupedCreated, ...clearTombstones].sort((a, b) =>
    a.date.localeCompare(b.date)
  );

  return {
    nextScheduledWorkouts,
    receipt: {
      addedItems: dedupedAddedItems,
      clearedDates: allClearedDates,
      ...(clearedOverrideIds.length > 0 ? { clearedOverrideIds } : {}),
      previousItems,
    },
  };
}

// Planned Calendar Course Inspection + Habit-Duration & 48h Post-Quality Safe Candidate Engine
// (Core functions `isPureAerobicWorkout`, `isHighIntensityWorkout`, `didHaveQualityOnDate`,
//  `resolveHabitTargetDurationMin`, `buildPureSteadyZ2Workout` are shared from `coachScheduleArbitrator.ts`.)

/**
 * Formats a rich, wattage-explicit summary of a scheduled workout (duration, IF%, estimated TSS & kJ,
 * exact %FTP + Watts block breakdown, and notes) so the coach can answer "明天课程我需要注意什么" specifically.
 */
export function formatPlannedWorkoutDetailForCoach(params: {
  title: string | null | undefined;
  workout?: Workout | null;
  dayType?: string | null;
  notes?: string | null;
  isDraftPlan?: boolean;
  ftp: number;
  locale?: 'zh' | 'en';
}): string | null {
  const { title, workout, dayType, notes, isDraftPlan, ftp, locale = 'zh' } = params;
  const cleanTitle = String(title || workout?.name || '').trim();
  if (!cleanTitle) return null;
  const isEn = locale === 'en';
  const safeFtp = Math.max(80, Math.round(ftp || 200));

  const durMin = workout?.duration_seconds
    ? Math.max(15, Math.round(workout.duration_seconds / 60))
    : null;
  const npPct = workout?.normalized_power_pct || null;
  const ifPct = npPct ? Math.round(npPct * 100) : null;
  const estTss =
    durMin && npPct ? Math.round((durMin / 60) * npPct * npPct * 100) : null;
  const estKj =
    durMin && npPct ? Math.round(((durMin * 60) * (npPct * 0.96 * safeFtp)) / 1000) : null;

  const intensityTag =
    ifPct !== null
      ? ifPct <= 60
        ? isEn
          ? 'Z1 active recovery'
          : 'Z1 轻松恢复'
        : ifPct <= 74 && isPureAerobicWorkout(workout)
          ? isEn
            ? 'Z2 steady aerobic endurance (low intensity)'
            : 'Z2 低强度稳态有氧耐力'
          : ifPct <= 84
            ? isEn
              ? 'Z3 tempo / sweet spot'
              : 'Z3 节奏 / 甜区中等偏高强度'
            : isEn
              ? 'Z4/Z5 high-intensity quality'
              : 'Z4/Z5 高强度质量课'
      : dayType
        ? `type=${dayType}`
        : '';

  // Extract concise block structure in Watts & %FTP
  const segTexts: string[] = [];
  if (Array.isArray(workout?.blocks) && workout!.blocks.length > 0) {
    const collapsed: Array<{ count: number; min: number; pLow: number; pHigh: number; type: string }> = [];
    for (const b of workout!.blocks) {
      const rep = Math.max(1, b.repeat || 1);
      const min = Math.max(1, Math.round((b.duration || 0) / 60));
      const pLow = Math.round((b.powerLow ?? b.power ?? 0.65) * 100);
      const pHigh = Math.round((b.powerHigh ?? b.power ?? 0.65) * 100);
      const prev = collapsed[collapsed.length - 1];
      if (
        prev &&
        prev.min === min &&
        Math.abs(prev.pLow - pLow) <= 1 &&
        Math.abs(prev.pHigh - pHigh) <= 1 &&
        prev.type === b.type
      ) {
        prev.count += rep;
      } else {
        collapsed.push({ count: rep, min, pLow, pHigh, type: b.type });
      }
    }
    for (const c of collapsed.slice(0, 7)) {
      const countPrefix = c.count > 1 ? `${c.count}×` : '';
      if (Math.abs(c.pHigh - c.pLow) >= 6) {
        const wLo = Math.round((c.pLow / 100) * safeFtp);
        const wHi = Math.round((c.pHigh / 100) * safeFtp);
        segTexts.push(`${countPrefix}${c.min}m @ ${wLo}–${wHi}W (${c.pLow}–${c.pHigh}%FTP)`);
      } else {
        const pct = Math.round((c.pLow + c.pHigh) / 2);
        const w = Math.round((pct / 100) * safeFtp);
        segTexts.push(`${countPrefix}${c.min}m @ ${w}W (${pct}%FTP)`);
      }
    }
  } else if (durMin && ifPct) {
    const targetW = Math.round(((ifPct - 2) / 100) * safeFtp);
    const capW = Math.round(((ifPct + 4) / 100) * safeFtp);
    segTexts.push(
      isEn
        ? `Target ~${targetW}–${capW}W (${Math.max(50, ifPct - 2)}–${ifPct + 4}%FTP)`
        : `目标功率约 ${targetW}–${capW}W（${Math.max(50, ifPct - 2)}–${ifPct + 4}%FTP）`
    );
  }

  const headerParts = [
    `"${cleanTitle}"${isDraftPlan ? (isEn ? ' (from active plan)' : '（来自当前训练计划）') : ''}`,
    durMin ? `${durMin}m` : '',
    ifPct ? `IF ${ifPct}%` : '',
    intensityTag,
    estTss ? `~${estTss} TSS` : '',
    estKj ? `~${estKj} kJ` : '',
  ].filter(Boolean);

  const noteClean = String(notes || workout?.description || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 110);

  return [
    headerParts.join(' | '),
    segTexts.length > 0
      ? isEn
        ? `Structure: ${segTexts.join(' -> ')}`
        : `分段结构：${segTexts.join(' → ')}`
      : '',
    noteClean ? (isEn ? `Course note: ${noteClean}` : `课表备注：${noteClean}`) : '',
  ]
    .filter(Boolean)
    .join(' ; ');
}

/**
 * Selects candidate workouts strictly matched to:
 * 1. The rider's habitual duration on the target weekday (`blueprint.days[wd].typicalMin`, or explicit requested duration), AND
 * 2. The 48-hour intensity spacing law: if `prevDate` (today when recommending for tomorrow, or yesterday/earlier today when recommending for today)
 *    already had a Threshold/Sweet Spot/VO2 quality session, ZERO Sweet Spot / Threshold / VO2 workouts are allowed in candidates —
 *    every candidate is guaranteed `isPureAerobicWorkout(w) === true`!
 */
export function buildHabitAndRecoverySafeCandidates(params: {
  userMessage: string;
  todayYmd: string;
  tomorrowYmd: string;
  /**
   * Target date resolved by the MODEL (calendar tools) or the caller. Defaults to today —
   * relative days ("明天"/"后天"/"周六") are never regex-guessed here.
   */
  targetDateYmd?: string | null;
  /** Duration the model read out of the rider's message (regex only as fallback). */
  explicitRequestedMin?: number | null;
  catalog: Workout[];
  hydrateWorkout: (w: Workout) => Workout;
  blueprint: PersonalWeekHabitBlueprint;
  activities?: ActivityRecord[];
  scheduledWorkouts?: ScheduledWorkoutItem[];
  activePlan?: TrainingPlan | null;
  effectiveMaxDurationMin?: number | null;
  blockHighIntensityToday?: boolean;
  locale?: 'zh' | 'en';
}): {
  candidates: Workout[];
  primaryCandidate: Workout;
  targetDay: 'today' | 'tomorrow';
  targetDateYmd: string;
  targetHabitMin: number;
  hadQualityPrevDay: boolean;
} {
  const {
    userMessage,
    todayYmd,
    tomorrowYmd,
    catalog,
    hydrateWorkout,
    blueprint,
    activities = [],
    scheduledWorkouts = [],
    activePlan = null,
    effectiveMaxDurationMin = null,
    blockHighIntensityToday = false,
    locale = 'zh',
  } = params;

  // Target date comes from the model / caller. No regex day-guessing.
  const targetDateYmd = params.targetDateYmd || todayYmd;
  const targetDay: 'today' | 'tomorrow' = targetDateYmd === tomorrowYmd ? 'tomorrow' : 'today';
  const prevDateYmd = shiftYmdUtc(targetDateYmd, -1);
  const explicitTodayMinOverride = extractExplicitTodayPlannedMin(userMessage);

  const eligibility = evaluateDayIntensityEligibility({
    targetDateYmd,
    todayYmd,
    activities,
    scheduledWorkouts,
    activePlan,
    blueprint,
    explicitTodayMinOverride,
  });

  const hadQualityPrevDay =
    !eligibility.allowHighIntensity ||
    didHaveQualityOnDate({
      dateYmd: prevDateYmd,
      activities,
      scheduledWorkouts,
      activePlan,
    }) ||
    (targetDateYmd === todayYmd &&
      (Boolean(blockHighIntensityToday) || didHaveQualityOnDate({ dateYmd: todayYmd, activities })));

  // Honor explicit user-requested duration ONLY when it refers to the target workout (never confuse "可是我今天要骑3小时" with requesting a 3h ride tomorrow!)
  const modelRequestedMin =
    typeof params.explicitRequestedMin === 'number' && Number.isFinite(params.explicitRequestedMin)
      ? Math.max(30, Math.min(300, Math.round(params.explicitRequestedMin)))
      : null;
  const durationRefersOnlyToToday =
    targetDateYmd !== todayYmd && explicitTodayMinOverride !== null && !/明天.{0,8}\d/.test(userMessage);
  const explicitMinM = !durationRefersOnlyToToday
    ? userMessage.match(/(\d{2,3})\s*(?:分钟|min|m\b)/i)
    : null;
  const explicitHrM =
    !durationRefersOnlyToToday && !explicitMinM
      ? userMessage.match(/(\d(?:\.\d)?)\s*(?:小时|h\b)/i)
      : null;
  let targetHabitMin = modelRequestedMin
    ? modelRequestedMin
    : explicitMinM
      ? Math.max(30, Math.min(240, Number(explicitMinM[1])))
      : explicitHrM
        ? Math.max(30, Math.min(300, Math.round(Number(explicitHrM[1]) * 60)))
        : resolveHabitTargetDurationMin(blueprint, targetDateYmd);

  if (targetDateYmd === todayYmd && effectiveMaxDurationMin && targetHabitMin > effectiveMaxDurationMin) {
    targetHabitMin = Math.max(30, effectiveMaxDurationMin);
  }

  const pickCatalogPureAerobic = (desiredMin: number, maxNp = 0.72): Workout | null => {
    if (desiredMin >= 95) return null; // Always synthesize exact structure for >=95m habits
    const targetSec = desiredMin * 60;
    const matches = catalog.filter(
      (w) =>
        isPureAerobicWorkout(w) &&
        w.normalized_power_pct <= maxNp &&
        Math.abs((w.duration_seconds || 0) - targetSec) <= 600
    );
    if (matches.length === 0) return null;
    matches.sort(
      (a, b) => Math.abs(a.duration_seconds - targetSec) - Math.abs(b.duration_seconds - targetSec)
    );
    const hydrated = hydrateWorkout(matches[0]);
    return isPureAerobicWorkout(hydrated) ? hydrated : null;
  };

  // Primary habit-matched pure Z2 workout
  const habitPureZ2 =
    pickCatalogPureAerobic(targetHabitMin, hadQualityPrevDay ? 0.69 : 0.72) ||
    buildPureSteadyZ2Workout({
      durationMin: targetHabitMin,
      isPostQuality: hadQualityPrevDay,
      locale,
    });

  // Secondary lighter recovery option (only if user wants a shorter/lighter recovery alternative)
  const lighterMin = Math.max(
    45,
    Math.min(75, roundHabitMinutes(Math.round(targetHabitMin * 0.55)))
  );
  const lighterRecovery =
    pickCatalogPureAerobic(lighterMin, 0.62) ||
    buildPureSteadyZ2Workout({
      durationMin: lighterMin,
      isPostQuality: true,
      locale,
      customTitle:
        locale === 'en'
          ? `Easy Z1–Z2 Recovery Spin · ${formatDurHuman(lighterMin, true)}`
          : `轻松排酸恢复骑 · ${formatDurHuman(lighterMin, false)}`,
    });

  if (hadQualityPrevDay) {
    // STRICT 48H RECOVERY GUARD: Zero Sweet Spot / Threshold / VO2max candidates allowed!
    const candidates =
      habitPureZ2.id === lighterRecovery.id ? [habitPureZ2] : [habitPureZ2, lighterRecovery];
    return {
      candidates,
      primaryCandidate: habitPureZ2,
      targetDay,
      targetDateYmd,
      targetHabitMin,
      hadQualityPrevDay: true,
    };
  }

  // Fresh legs (>=48h since last quality ride): offer habit-matched Z2, Sweet Spot, and Threshold options
  const pickOrBuildQuality = (focus: 'sweetspot' | 'threshold'): Workout => {
    const targetSec = targetHabitMin * 60;
    if (targetHabitMin < 95) {
      const [lo, hi] = focus === 'sweetspot' ? [0.78, 0.87] : [0.83, 0.96];
      const hits = catalog.filter(
        (w) =>
          w.category === focus &&
          w.normalized_power_pct >= lo &&
          w.normalized_power_pct <= hi &&
          Math.abs((w.duration_seconds || 0) - targetSec) <= 600
      );
      if (hits.length > 0) {
        hits.sort(
          (a, b) =>
            Math.abs(a.duration_seconds - targetSec) - Math.abs(b.duration_seconds - targetSec)
        );
        return hydrateWorkout(hits[0]);
      }
    }
    return buildTailoredDurationWorkout({
      durationMin: targetHabitMin,
      focus,
      weekIndex: 1,
    });
  };

  const habitSweetSpot = pickOrBuildQuality('sweetspot');
  const habitThreshold = pickOrBuildQuality('threshold');
  const candidates = [habitPureZ2, habitSweetSpot, habitThreshold, lighterRecovery].filter(
    (w, idx, arr) => Boolean(w) && arr.findIndex((x) => x.id === w.id) === idx
  );

  const wantsEasy = /轻松|恢复|排酸|有氧|耐力|recovery|easy|z2|endurance/i.test(userMessage);
  const primaryCandidate = wantsEasy ? habitPureZ2 : habitSweetSpot || habitPureZ2;

  return {
    candidates,
    primaryCandidate,
    targetDay,
    targetDateYmd,
    targetHabitMin,
    hadQualityPrevDay: false,
  };
}

// ── Multi-Day Cumulative Block-Fatigue Eligibility + Exact 1:1 Title-to-Blocks Synthesis & Auto-Healer ──

export function extractExplicitTodayPlannedMin(userMessage: string): number | null {
  const hrM = userMessage.match(
    /(?:今天|今日|今晚).{0,10}(?:要|准备|打算|排了|有|得|还)?(?:骑|练)\s*(\d(?:\.\d)?)\s*(?:小时|h\b)/i
  );
  if (hrM) {
    const mins = Math.round(Number(hrM[1]) * 60);
    if (mins >= 30 && mins <= 360) return mins;
  }
  const minM = userMessage.match(
    /(?:今天|今日|今晚).{0,10}(?:要|准备|打算|排了|有|得|还)?(?:骑|练)\s*(\d{2,3})\s*(?:分钟|min|m\b)/i
  );
  if (minM) {
    const mins = Number(minM[1]);
    if (mins >= 30 && mins <= 360) return mins;
  }
  return null;
}

// Multi-day cumulative block-fatigue & 48h intensity eligibility (`getDayEffectiveRideLoad`,
// `evaluateDayIntensityEligibility`) are shared from `coachScheduleArbitrator.ts`.

/**
 * Produces a concise, high-priority physiological guardrail block for the LLM prompt whenever
 * tomorrow (or today) is blocked from high-intensity due to multi-day cumulative block fatigue
 * (e.g. "Yesterday Threshold + Today 3h Long Ride -> Tomorrow MUST NOT be Threshold!").
 */
export function formatMultiDayBlockLoadGuardForPrompt(params: {
  todayYmd: string;
  userMessage: string;
  activities?: ActivityRecord[];
  scheduledWorkouts?: ScheduledWorkoutItem[];
  activePlan?: TrainingPlan | null;
  blueprint: PersonalWeekHabitBlueprint;
  locale?: 'zh' | 'en';
}): string {
  const {
    todayYmd,
    userMessage,
    activities = [],
    scheduledWorkouts = [],
    activePlan = null,
    blueprint,
    locale = 'zh',
  } = params;
  const isEn = locale === 'en';
  const userTalkingAboutTrainingOrTomorrow =
    /明天|后天|课|排|骑|练|计划|阈值|甜区|间歇|有氧|耐力|强度|恢复|疲劳|太累|受不了|吃不消|日历|周[一二三四五六日天]|下周|本周|workout|ride|train|tomorrow|plan|threshold|interval|tired|fatigue|schedule|calendar/i.test(
      userMessage
    );
  if (!userTalkingAboutTrainingOrTomorrow) return '';
  const tomorrowYmd = shiftYmdUtc(todayYmd, 1);
  const explicitTodayMinOverride = extractExplicitTodayPlannedMin(userMessage);

  const tomorrowElig = evaluateDayIntensityEligibility({
    targetDateYmd: tomorrowYmd,
    todayYmd,
    activities,
    scheduledWorkouts,
    activePlan,
    blueprint,
    explicitTodayMinOverride,
  });

  if (tomorrowElig.allowHighIntensity) return '';

  const tomWd = getIsoWeekday(tomorrowYmd);
  const tomWdZh = ISO_WD_ZH[tomWd];
  const tomWdEn = ISO_WD_EN[tomWd];
  const isTomHabitRest = Boolean(blueprint.days[tomWd]?.isHabitualRest);
  const schedTom = scheduledWorkouts.find(
    (s) => s && s.date === tomorrowYmd && s.status !== 'skipped'
  );
  const tomHasHardConflict = Boolean(
    schedTom && isHighIntensityWorkout(schedTom.workout, schedTom.title)
  );
  const nextActiveDayYmd = [1, 2, 3]
    .map((k) => shiftYmdUtc(tomorrowYmd, k))
    .find((d) => blueprint.days[getIsoWeekday(d)]?.isHabitualRide) || shiftYmdUtc(tomorrowYmd, 1);
  const nextActiveWdZh = ISO_WD_ZH[getIsoWeekday(nextActiveDayYmd)];
  const nextActiveWdEn = ISO_WD_EN[getIsoWeekday(nextActiveDayYmd)];

  const whyZh =
    tomorrowElig.reason === 'quality_plus_long_endurance_block'
      ? `昨天(${tomorrowElig.dMinus2.dateYmd.slice(5)})刚完成高强度课（${tomorrowElig.dMinus2.tss} TSS），今天(${todayYmd.slice(5)})又要骑 ${tomorrowElig.dMinus1.min} 分钟长距离有氧，两天高负荷+大容量连续叠加后肌糖原与外周疲劳尚未清空`
      : tomorrowElig.reason === 'consecutive_3d_block_cap'
        ? `截至今天已连续 3 天骑行累计 ${Math.round((tomorrowElig.sum3dMin / 60) * 10) / 10} 小时（约 ${tomorrowElig.sum3dTss} TSS）`
        : tomorrowElig.reason === 'prev_day_quality'
          ? `今天(${todayYmd.slice(5)})刚排/完成了高强度课，距明天不足 48 小时恢复`
          : `今天(${todayYmd.slice(5)})骑行长达 ${tomorrowElig.dMinus1.min} 分钟`;

  const whyEn =
    tomorrowElig.reason === 'quality_plus_long_endurance_block'
      ? `yesterday (${tomorrowElig.dMinus2.dateYmd.slice(5)}) was a high-intensity threshold session (${tomorrowElig.dMinus2.tss} TSS) followed by today’s ${tomorrowElig.dMinus1.min}m long endurance ride — glycogen and neuromuscular fatigue are stacked`
      : tomorrowElig.reason === 'consecutive_3d_block_cap'
        ? `the rider has stacked 3 consecutive days totalling ${Math.round((tomorrowElig.sum3dMin / 60) * 10) / 10}h (~${tomorrowElig.sum3dTss} TSS)`
        : tomorrowElig.reason === 'prev_day_quality'
          ? `today already includes a high-intensity session (<48h recovery)`
          : `today’s ride is ${tomorrowElig.dMinus1.min}m ultra-long endurance`;

  if (isEn) {
    return [
      `CRITICAL MULTI-DAY LOAD & TOMORROW GUARDRAIL (STRICTLY OBEY — NEVER VIOLATE):`,
      `- Because ${whyEn}, tomorrow ${tomorrowYmd} (${tomWdEn}${isTomHabitRest ? ', also their habitual REST day' : ''}) MUST NOT have ANY Threshold, Over-Under, Sweet Spot, or VO2max session!`,
      isTomHabitRest || tomorrowElig.recommendRest
        ? `- Prescribe FULL REST on tomorrow ${tomorrowYmd} (${tomWdEn}) and place the next quality workout on ${nextActiveDayYmd} (${nextActiveWdEn}) after fresh recovery (keeping the day after that as pure steady Z2 long endurance)!`
        : `- Only prescribe low-intensity Z1/Z2 recovery on tomorrow ${tomorrowYmd} (${tomWdEn}), pushing hard intervals to ${nextActiveDayYmd} (${nextActiveWdEn}).`,
      tomHasHardConflict
        ? `- Note: Tomorrow ${tomorrowYmd} currently has "${schedTom!.title}" scheduled on the calendar. Point out the overload clearly in your reply, and ONLY emit calendarOps to clear ${tomorrowYmd} if the rider explicitly asked to modify or reschedule the calendar — otherwise leave calendarOps as []!`
        : '',
    ]
      .filter(Boolean)
      .join('\n');
  }

  return [
    `【最高优先级·连续负荷生理红线（严禁违背！违背会让车手觉得教练极蠢！）】：`,
    `- 原因：${whyZh}，因此**明天 ${tomorrowYmd}（${tomWdZh}${isTomHabitRest ? '，且原本就是用户的固定习惯休息日' : ''}）绝对禁止安排或提及任何阈值、过欠、甜区或 VO2 间歇强度课**！`,
    isTomHabitRest || tomorrowElig.recommendRest
      ? `- 正确安排：明天 ${tomorrowYmd}（${tomWdZh}）必须**彻底全休**消化连续负荷，把下一堂重点强度课放到满血恢复后的 **${nextActiveDayYmd}（${nextActiveWdZh}）**，再隔天保留纯稳态 Z2 长有氧（严禁在周六强度课次日周日再叠 VO2 高强度）！`
      : `- 正确安排：明天 ${tomorrowYmd}（${tomWdZh}）只能排低强度稳态 Z1–Z2 有氧，把重点强度课顺延到 **${nextActiveDayYmd}（${nextActiveWdZh}）**！`,
    tomHasHardConflict
      ? `- 【日历冲突提醒】：检测到日历里明天 ${tomorrowYmd} 目前排着高强度课「${schedTom!.title}」。若用户在聊明天怎么练/调整计划，请在回复中干脆提醒“昨天阈值+今天长骑后明天不建议再上阈值，建议改为休息”；**仅当用户明确要求修改/排课/顺延时**才输出 calendarOps 把 ${tomorrowYmd} 清空休息，否则严禁擅自改动日历（calendarOps 必须留空 []）！`
      : '',
  ]
    .filter(Boolean)
    .join('\n');
}

export interface ParsedTitleSegment {
  kind: 'over_under' | 'micro_intervals' | 'steady_intervals';
  reps: number;
  eachSec: number;
  microOnSec?: number;
  microOffSec?: number;
  workPowerPct: number;
  underPowerPct?: number;
  overPowerPct?: number;
  /** The rider/model placed this set later in the ride ("后程" / "末段" / "last"). */
  latePlacement: boolean;
  category: Workout['category'];
  /** Verbatim formula this set came from, e.g. "6×3分钟". */
  rawFormula?: string;
}

export interface ParsedTitleStructureSpec extends ParsedTitleSegment {
  /**
   * Every main set the title names, in title order. A title like
   * "4小时长距离 + VO2 6×3分钟 + 后程 2×15分钟节奏" carries BOTH sets here so the compiled
   * blocks honour all of them instead of silently dropping everything after the first formula.
   */
  segments?: ParsedTitleSegment[];
}

const TITLE_NXM_SRC = '(\\d+)\\s*[×xX*]\\s*(\\d+(?:\\.\\d+)?)\\s*(m|min|分钟|分|s|秒)?';
const TITLE_LATE_MARKER_RE = /后程|末段|结尾|最后|收尾|after the|late/i;

/** Derives kind / power / category for ONE main set from the text that describes it. */
function deriveTitleSegmentShape(params: {
  ctx: string;
  reps: number;
  rawVal: number;
  unitRaw: string;
  fallbackFocus: CalendarOpFocus;
  latePlacement: boolean;
}): ParsedTitleSegment {
  const { ctx, fallbackFocus, latePlacement } = params;
  const microM = ctx.match(/\b(40\s*\/\s*20|30\s*\/\s*15|30\s*\/\s*30|20\s*\/\s*40)\b/);
  const isOverUnder = /过欠|高低交替|高低拉扯|阈值拉扯|over[- ]?under/i.test(ctx);

  if (microM) {
    const [onStr, offStr] = microM[1].split('/').map((x) => Number(x.trim()));
    const setMin = Math.max(4, Math.min(12, Math.round(params.rawVal)));
    return {
      kind: 'micro_intervals',
      reps: Math.max(2, Math.min(6, Math.round(params.reps))),
      eachSec: setMin * 60,
      microOnSec: onStr || 40,
      microOffSec: offStr || 20,
      workPowerPct: 1.18,
      latePlacement,
      category: 'vo2max',
    };
  }

  if (isOverUnder) {
    const setMin = Math.max(6, Math.min(16, Math.round(params.rawVal)));
    return {
      kind: 'over_under',
      reps: Math.max(2, Math.min(6, Math.round(params.reps))),
      eachSec: setMin * 60,
      workPowerPct: 0.97,
      underPowerPct: 0.93,
      overPowerPct: 1.04,
      latePlacement,
      category: 'threshold',
    };
  }

  let reps = Math.max(1, Math.min(12, Math.round(params.reps)));
  const isSecondsUnit =
    params.unitRaw === 's' ||
    params.unitRaw === '秒' ||
    (!params.unitRaw && params.rawVal >= 20 && /冲刺|爆发|无氧|sprint|anaerobic/i.test(ctx));
  let eachSec = isSecondsUnit
    ? Math.max(15, Math.min(180, Math.round(params.rawVal)))
    : Math.max(60, Math.min(2400, Math.round(params.rawVal * 60)));

  const kwSprint = /冲刺|爆发|sprint/i.test(ctx);
  const kwVo2 = /vo2|摄氧|无氧|anaerobic/i.test(ctx);
  const kwSweetThreshold = /甜区阈值|sweet\s*spot\s*&?\s*threshold/i.test(ctx);
  const kwSweet = /甜区|sweet\s*spot|\bsst\b/i.test(ctx);
  const kwTempo = /节奏|tempo/i.test(ctx);
  // Only fall back to the op's focus when the segment's own text names no energy system —
  // otherwise a "4h 长距离(VO2 focus) + 后程 2×15 节奏" title would turn the tempo set into VO2.
  const useFocus = !kwSprint && !kwVo2 && !kwSweetThreshold && !kwSweet && !kwTempo;

  let category: Workout['category'] = 'threshold';
  let workPowerPct = 0.97;

  if (kwSprint || (useFocus && fallbackFocus === 'sprint')) {
    category = 'anaerobic';
    workPowerPct = 1.45;
  } else if (kwVo2 || (useFocus && (fallbackFocus === 'vo2max' || fallbackFocus === 'anaerobic'))) {
    category = 'vo2max';
    workPowerPct = 1.08;
    // Physiological cap for VO2max intervals: max 6m per rep, max 24m total VO2 work
    if (eachSec > 360) eachSec = 300;
    if (reps * eachSec > 1440) reps = Math.max(3, Math.floor(1440 / eachSec));
  } else if (kwSweetThreshold) {
    category = 'sweetspot';
    workPowerPct = 0.93;
  } else if (kwSweet || (useFocus && fallbackFocus === 'sweetspot')) {
    category = 'sweetspot';
    workPowerPct = 0.9;
  } else if (kwTempo || (useFocus && fallbackFocus === 'tempo')) {
    category = 'tempo';
    workPowerPct = 0.81;
  } else {
    category = 'threshold';
    workPowerPct = eachSec >= 1080 ? 0.95 : 0.97;
  }

  const explicitPctM = ctx.match(/@\s*(\d{2,3})\s*%/);
  if (explicitPctM) {
    const pct = Number(explicitPctM[1]) / 100;
    if (pct >= 0.65 && pct <= 1.8) workPowerPct = Math.round(pct * 100) / 100;
  }

  return {
    kind: 'steady_intervals',
    reps,
    eachSec,
    workPowerPct,
    latePlacement,
    category,
  };
}

/**
 * Splits a custom-workout title into ALL of its main sets (`N×M`). Each set keeps its own
 * energy system / power target, so "VO2 6×3分钟 + 后程 2×15分钟节奏" yields two sets.
 */
export function parseWorkoutTitleSegments(
  rawTitle: string | undefined | null,
  fallbackFocus: CalendarOpFocus = 'threshold'
): ParsedTitleSegment[] {
  const title = String(rawTitle || '').trim();
  if (!title) return [];
  const re = new RegExp(TITLE_NXM_SRC, 'gi');
  const matches = Array.from(title.matchAll(re));
  if (matches.length === 0) return [];

  const segments: ParsedTitleSegment[] = [];
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    const formulaStart = m.index ?? 0;
    const formulaEnd = formulaStart + m[0].length;
    const prevEnd = i === 0 ? 0 : (matches[i - 1].index ?? 0) + matches[i - 1][0].length;
    const nextStart = i + 1 < matches.length ? (matches[i + 1].index ?? title.length) : title.length;
    // Label = the clause leading up to this formula + the short suffix right after it, stopping at
    // the next formula or at a clause separator so neighbouring sets never borrow each other's label.
    const before = title.slice(prevEnd, formulaStart);
    const tail = title
      .slice(formulaEnd, nextStart)
      .split(/[，,、；;。+＋]/)[0]
      .slice(0, 12);
    const seg = deriveTitleSegmentShape({
      ctx: `${before} ${tail}`,
      reps: Number(m[1]),
      rawVal: Number(m[2]),
      unitRaw: String(m[3] || '').toLowerCase(),
      fallbackFocus,
      latePlacement: TITLE_LATE_MARKER_RE.test(before),
    });
    seg.rawFormula = m[0].trim();
    segments.push(seg);
  }
  return segments;
}

/** Human label for one set, reused in block texts and the workout description. */
export function describeTitleSegment(sg: ParsedTitleSegment, compact = false): string {
  const eachDisp = sg.eachSec % 60 === 0 ? `${sg.eachSec / 60} 分钟` : `${sg.eachSec} 秒`;
  const pct = Math.round(sg.workPowerPct * 100);
  if (sg.kind === 'over_under')
    return `${sg.reps}×${eachDisp} 阈值过欠交替（上沿 ${Math.round((sg.overPowerPct || 1.04) * 100)}% / 下沿 ${Math.round(
      (sg.underPowerPct || 0.93) * 100
    )}% FTP）`;
  if (sg.kind === 'micro_intervals')
    return `${sg.reps}×${eachDisp} ${sg.microOnSec}/${sg.microOffSec} 微间歇（${pct}% FTP）`;
  const label =
    sg.category === 'vo2max'
      ? 'VO2'
      : sg.category === 'sweetspot'
        ? '甜区'
        : sg.category === 'tempo'
          ? '节奏'
          : sg.category === 'anaerobic'
            ? '冲刺'
            : '阈值';
  return compact ? `${sg.reps}×${eachDisp} ${label}` : `${sg.reps}×${eachDisp} ${label}（${pct}% FTP）`;
}

/**
 * Extracts explicit workout interval formulas from a title (e.g. "阈值过欠 5×10分钟", "阈值高低交替 3×12分",
 * "持续阈值 3×15分", "长骑 + VO2 6×3分钟", "甜区 4×8m", "40/20 间歇 3×8分") so compiled blocks match 1:1.
 */
export function parseWorkoutTitleStructureSpec(
  rawTitle: string | undefined | null,
  fallbackFocus: CalendarOpFocus = 'threshold'
): ParsedTitleStructureSpec | null {
  const title = String(rawTitle || '').trim();
  if (!title) return null;

  // Multi-set titles ("4h 长距离 + VO2 6×3分钟 + 后程 2×15分钟节奏"): keep EVERY set. The single-set
  // parser below can only describe one, which used to silently drop the second main set.
  const multiSegments = parseWorkoutTitleSegments(title, fallbackFocus);
  if (multiSegments.length > 1) {
    const primary = multiSegments[0];
    const latePlacement =
      /后程|长骑\s*\+|耐力长骑\s*\+|long ride\s*\+/i.test(title) ||
      multiSegments.some((s) => s.latePlacement);
    return { ...primary, latePlacement, segments: multiSegments };
  }

  const isOverUnder = /过欠|高低交替|高低拉扯|阈值拉扯|over[- ]?under/i.test(title);
  const microM = title.match(/\b(40\s*\/\s*20|30\s*\/\s*15|30\s*\/\s*30|20\s*\/\s*40)\b/);
  const nxmM = title.match(/(\d+)\s*[×xX*]\s*(\d+(?:\.\d+)?)\s*(m|min|分钟|分|s|秒)?/i);

  if (!isOverUnder && !microM && !nxmM) {
    return null;
  }

  const latePlacement = /后程|长骑\s*\+|耐力长骑\s*\+|long ride\s*\+|late/i.test(title);

  if (microM) {
    const [onStr, offStr] = microM[1].split('/').map((x) => Number(x.trim()));
    const reps = nxmM ? Math.max(2, Math.min(6, Math.round(Number(nxmM[1])))) : 3;
    const setMin = nxmM ? Math.max(4, Math.min(12, Math.round(Number(nxmM[2])))) : 8;
    return {
      kind: 'micro_intervals',
      reps,
      eachSec: setMin * 60,
      microOnSec: onStr || 40,
      microOffSec: offStr || 20,
      workPowerPct: 1.18,
      latePlacement,
      category: 'vo2max',
    };
  }

  if (isOverUnder) {
    const reps = nxmM ? Math.max(2, Math.min(6, Math.round(Number(nxmM[1])))) : 4;
    const setMin = nxmM ? Math.max(6, Math.min(16, Math.round(Number(nxmM[2])))) : 10;
    return {
      kind: 'over_under',
      reps,
      eachSec: setMin * 60,
      workPowerPct: 0.97,
      underPowerPct: 0.93,
      overPowerPct: 1.04,
      latePlacement,
      category: 'threshold',
    };
  }

  // Classic N × M steady intervals
  let reps = Math.max(1, Math.min(12, Math.round(Number(nxmM![1]))));
  const rawVal = Number(nxmM![2]);
  const unitRaw = String(nxmM![3] || '').toLowerCase();
  const isSecondsUnit =
    unitRaw === 's' ||
    unitRaw === '秒' ||
    (!unitRaw && rawVal >= 20 && /冲刺|爆发|无氧|sprint|anaerobic/i.test(title));
  let eachSec = isSecondsUnit
    ? Math.max(15, Math.min(180, Math.round(rawVal)))
    : Math.max(60, Math.min(2400, Math.round(rawVal * 60)));

  const explicitPctM = title.match(/@\s*(\d{2,3})\s*%/);
  let category: Workout['category'] = 'threshold';
  let workPowerPct = 0.97;

  if (/冲刺|爆发|sprint/i.test(title) || fallbackFocus === 'sprint') {
    category = 'anaerobic';
    workPowerPct = 1.45;
  } else if (/vo2|摄氧|无氧|anaerobic/i.test(title) || fallbackFocus === 'vo2max' || fallbackFocus === 'anaerobic') {
    category = 'vo2max';
    workPowerPct = 1.08;
    // Physiological cap for VO2max intervals: max 6m per rep, max 24m total VO2 work
    if (eachSec > 360) eachSec = 300;
    if (reps * eachSec > 1440) reps = Math.max(3, Math.floor(1440 / eachSec));
  } else if (/甜区阈值|sweet\s*spot\s*&?\s*threshold/i.test(title)) {
    category = 'sweetspot';
    workPowerPct = 0.93;
  } else if (/甜区|sweet\s*spot|\bsst\b/i.test(title) || fallbackFocus === 'sweetspot') {
    category = 'sweetspot';
    workPowerPct = 0.9;
  } else if (/节奏|tempo/i.test(title) || fallbackFocus === 'tempo') {
    category = 'tempo';
    workPowerPct = 0.81;
  } else {
    category = 'threshold';
    workPowerPct = eachSec >= 1080 ? 0.95 : 0.97;
  }

  if (explicitPctM) {
    const pct = Number(explicitPctM[1]) / 100;
    if (pct >= 0.65 && pct <= 1.8) workPowerPct = Math.round(pct * 100) / 100;
  }

  return {
    kind: 'steady_intervals',
    reps,
    eachSec,
    workPowerPct,
    latePlacement,
    category,
  };
}

function rewriteTitleIntervalFormula(
  rawTitle: string,
  actualReps: number,
  actualEachSec: number
): string {
  const isSec = actualEachSec < 60 || actualEachSec % 60 !== 0;
  const valStr = isSec ? `${actualEachSec}秒` : `${Math.round(actualEachSec / 60)}`;
  const nxmRe = /(\d+)\s*[×xX*]\s*(\d+(?:\.\d+)?)\s*(m|min|分钟|分|s|秒)?/i;
  if (nxmRe.test(rawTitle)) {
    return rawTitle.replace(nxmRe, (_full, _r, _e, unit) => {
      if (isSec) return `${actualReps}×${valStr}`;
      const cleanUnit = unit || '分';
      return `${actualReps}×${Math.round(actualEachSec / 60)}${cleanUnit}`;
    });
  }
  return `${rawTitle} ${actualReps}×${isSec ? valStr : `${Math.round(actualEachSec / 60)}分`}`.trim();
}

/**
 * Rewrites EVERY `N×M` formula in the title to the set that was actually compiled, so a truncated
 * or re-shaped multi-set workout can never advertise a structure its blocks don't contain.
 */
function rewriteAllTitleIntervalFormulas(
  rawTitle: string,
  segments: ParsedTitleSegment[]
): string {
  const fmt = (reps: number, eachSec: number, unit: string | undefined): string => {
    const isSec = eachSec < 60 || eachSec % 60 !== 0;
    if (isSec) return `${reps}×${eachSec}秒`;
    return `${reps}×${Math.round(eachSec / 60)}${unit || '分'}`;
  };
  let idx = 0;
  let touched = false;
  const out = rawTitle.replace(
    new RegExp(TITLE_NXM_SRC, 'gi'),
    (full: string, _r: string, _e: string, unit: string | undefined) => {
      const seg = segments[idx++];
      if (!seg) return full;
      touched = true;
      return fmt(seg.reps, seg.eachSec, unit);
    }
  );
  if (touched) return out;
  const first = segments[0];
  if (!first) return rawTitle;
  const isSec = first.eachSec < 60 || first.eachSec % 60 !== 0;
  return `${rawTitle} ${first.reps}×${
    isSec ? `${first.eachSec}秒` : `${Math.round(first.eachSec / 60)}分`
  }`.trim();
}

/**
 * Verifies whether an existing `Workout`'s compiled `blocks` truly match what `title` claims
 * (checks Over-Under stepped waves vs flat steady blocks, rep count `N`, and interval duration `M`).
 */
export function doesWorkoutMatchTitleSpec(
  title: string | undefined | null,
  workout: Workout | undefined | null
): boolean {
  const spec = parseWorkoutTitleStructureSpec(title);
  if (!spec) return true;
  if (!workout || !Array.isArray(workout.blocks) || workout.blocks.length === 0) return false;

  // Expand repeat blocks
  const expanded: Array<{ duration: number; power: number; type: string }> = [];
  for (const b of workout.blocks) {
    const rep = Math.max(1, b.repeat || 1);
    const p = b.power ?? ((b.powerLow ?? 0.6) + (b.powerHigh ?? 0.6)) / 2;
    for (let i = 0; i < rep; i++) {
      expanded.push({ duration: b.duration || 0, power: p, type: b.type || 'SteadyState' });
    }
  }

  const segs: ParsedTitleSegment[] =
    spec.segments && spec.segments.length > 0 ? spec.segments : [spec];
  const allSteady = segs.every((sg) => sg.kind === 'steady_intervals');

  if (segs.length === 1 && segs[0].kind === 'over_under') {
    const sg = segs[0];
    // True Over-Under MUST contain alternating under (~0.88–0.96) and over (>=1.01) blocks, NOT flat 20m steady bars!
    const overBlocks = expanded.filter((b) => b.power >= 1.01 && b.duration >= 45 && b.duration <= 300);
    const underBlocks = expanded.filter((b) => b.power >= 0.87 && b.power <= 0.97 && b.duration >= 60 && b.duration <= 360);
    if (overBlocks.length < sg.reps || underBlocks.length < sg.reps) {
      return false;
    }
    const totalOuWorkSec = [...overBlocks, ...underBlocks].reduce((s, b) => s + b.duration, 0);
    const claimedOuWorkSec = sg.reps * sg.eachSec;
    return Math.abs(totalOuWorkSec - claimedOuWorkSec) <= Math.max(180, claimedOuWorkSec * 0.2);
  }

  if (segs.length === 1 && segs[0].kind === 'micro_intervals') {
    const sg = segs[0];
    const bursts = expanded.filter((b) => b.power >= 1.08 && b.duration >= 15 && b.duration <= 60);
    return bursts.length >= sg.reps * 4;
  }

  // Non-steady sets inside a multi-set chain are verified by their own pattern rules.
  const ouSegs = segs.filter((sg) => sg.kind === 'over_under');
  const microSegs = segs.filter((sg) => sg.kind === 'micro_intervals');
  if (ouSegs.length > 0) {
    const needReps = ouSegs.reduce((s, sg) => s + sg.reps, 0);
    const overBlocks = expanded.filter((b) => b.power >= 1.01 && b.duration >= 45 && b.duration <= 300);
    const underBlocks = expanded.filter((b) => b.power >= 0.87 && b.power <= 0.97 && b.duration >= 60 && b.duration <= 360);
    if (overBlocks.length < needReps || underBlocks.length < needReps) return false;
  }
  if (microSegs.length > 0) {
    const needBursts = microSegs.reduce((s, sg) => s + sg.reps * 4, 0);
    const bursts = expanded.filter((b) => b.power >= 1.08 && b.duration >= 15 && b.duration <= 60);
    if (bursts.length < needBursts) return false;
  }

  // Steady work efforts: contiguous stretches >= 0.78 FTP (rests / Z2 / warmup split them apart).
  const efforts: Array<{ sec: number; power: number }> = [];
  let accSec = 0;
  let accP4 = 0;
  const flushEffort = () => {
    if (accSec > 0) efforts.push({ sec: accSec, power: Math.pow(accP4 / accSec, 0.25) });
    accSec = 0;
    accP4 = 0;
  };
  for (const b of expanded) {
    if (b.type !== 'Warmup' && b.type !== 'Cooldown' && b.power >= 0.78) {
      accSec += b.duration;
      accP4 += b.duration * Math.pow(b.power, 4);
    } else {
      flushEffort();
    }
  }
  flushEffort();

  // Every steady set the title names must be present in order, with the right length AND power.
  const steadySegs = segs.filter((sg) => sg.kind === 'steady_intervals');
  let cursor = 0;
  for (const sg of steadySegs) {
    for (let r = 0; r < sg.reps; r++) {
      const eff = efforts[cursor];
      if (!eff) return false;
      const durOk = Math.abs(eff.sec - sg.eachSec) <= Math.max(60, sg.eachSec * 0.22);
      const powerOk = Math.abs(eff.power - sg.workPowerPct) <= 0.09;
      if (!durOk || !powerOk) return false;
      cursor++;
    }
  }
  return allSteady ? cursor === efforts.length : true;
}

/** Verbatim `N×M` interval formulas found in a text, in order. */
export function extractIntervalFormulas(text: string | undefined | null): string[] {
  return Array.from(String(text || '').matchAll(new RegExp(TITLE_NXM_SRC, 'gi'))).map((m) => m[0].trim());
}

const FOCUS_INTENSITY_ORDER: CalendarOpFocus[] = [
  'recovery',
  'endurance',
  'tempo',
  'sweetspot',
  'threshold',
  'vo2max',
  'anaerobic',
  'sprint',
];

/**
 * The rider's own words are the spec. When the model's op title paraphrases away the interval
 * formulas the rider named (e.g. "4小时户外长距离：VO2＋后程节奏" instead of "...VO2 6×3分钟＋后程
 * 2×15分钟节奏"), the compiler has nothing to build and the prose promises sessions that no longer
 * exist. This restores every missing set from the rider's message, in request order.
 */
export function reconcileCustomWorkoutTitle(params: {
  title?: string | null;
  userMessage?: string | null;
  focus?: CalendarOpFocus;
}): { title: string; repaired: boolean; focusHint: CalendarOpFocus | null } {
  const title = String(params.title || '').trim();
  const userMessage = String(params.userMessage || '').trim();
  if (!userMessage) return { title, repaired: false, focusHint: null };

  const wantSegments = parseWorkoutTitleSegments(userMessage, params.focus || 'threshold');
  if (wantSegments.length === 0) return { title, repaired: false, focusHint: null };
  const haveFormulas = extractIntervalFormulas(title);
  const haveCount = haveFormulas.length;

  // Same number of formulas, but the model changed the numbers (2×20 → 2×5)? The rider's numbers win.
  if (haveCount === wantSegments.length && haveCount > 0) {
    const haveParsed = parseWorkoutTitleSegments(title, params.focus || 'threshold');
    const sameShape =
      haveParsed.length === wantSegments.length &&
      haveParsed.every(
        (sg, i) => sg.reps === wantSegments[i].reps && sg.eachSec === wantSegments[i].eachSec
      );
    if (sameShape) {
      return {
        title,
        repaired: false,
        focusHint: pickStrongestFocusFromSegments(wantSegments, title),
      };
    }
    let idx = 0;
    const rewritten = title.replace(new RegExp(TITLE_NXM_SRC, 'gi'), (full: string) => {
      const sg = wantSegments[idx++];
      if (!sg) return full;
      const disp =
        sg.eachSec % 60 === 0 ? `${Math.round(sg.eachSec / 60)}分钟` : `${sg.eachSec}秒`;
      return `${sg.reps}×${disp}`;
    });
    return {
      title: rewritten,
      repaired: rewritten !== title,
      focusHint: pickStrongestFocusFromSegments(wantSegments, rewritten),
    };
  }

  if (haveCount >= wantSegments.length) {
    const focusHint = pickStrongestFocusFromSegments(wantSegments, userMessage);
    return { title, repaired: false, focusHint };
  }

  const missing = wantSegments.slice(haveCount, haveCount + 1);
  // Only restore the FIRST missing set per pass: the remaining ones are added by re-running on the
  // repaired title, which keeps every `latePlacement` marker attached to the clause that owns it.
  const hasLateWord = /后程|末段|结尾|收尾/.test(title);
  const parts = missing.map(
    (sg) => `${sg.latePlacement && !hasLateWord ? '后程 ' : ''}${describeTitleSegment(sg, true)}`
  );
  const base = title || (params.focus === 'endurance' ? '长距离有氧' : '定制课');
  const sep = base ? (/[+＋]$/.test(base) ? ' ' : ' + ') : '';
  const next = `${base}${sep}${parts.join(' + ')}`.trim();
  if (next === title) return { title, repaired: false, focusHint: null };
  // Recurse until every named set has a formula in the title.
  const again = reconcileCustomWorkoutTitle({ title: next, userMessage, focus: params.focus });
  return {
    title: again.title,
    repaired: true,
    focusHint: again.focusHint || pickStrongestFocusFromSegments(wantSegments, again.title),
  };
}

function pickStrongestFocusFromSegments(
  segments: ParsedTitleSegment[],
  evidenceText: string
): CalendarOpFocus | null {
  const parsed = parseWorkoutTitleSegments(evidenceText, 'threshold');
  const all = parsed.length > 0 ? parsed : segments;
  if (all.length === 0) return null;
  let best: CalendarOpFocus | null = null;
  for (const sg of all) {
    const f = sg.category as CalendarOpFocus;
    if (!FOCUS_INTENSITY_ORDER.includes(f)) continue;
    if (!best || FOCUS_INTENSITY_ORDER.indexOf(f) > FOCUS_INTENSITY_ORDER.indexOf(best)) best = f;
  }
  return best;
}

/**
 * Audits every interval formula the COACH's prose promises (`6×3分钟`, `2×15分钟`...) against the
 * blocks that were actually compiled. A reply that describes a set the workout does not contain is
 * the single most damaging failure of custom-workout generation, so this is checked deterministically.
 */
export function auditReplyWorkoutClaims(
  replyText: string,
  workout: Workout | undefined | null
): { claims: string[]; missing: string[] } {
  const text = String(replyText || '');
  const claims = Array.from(text.matchAll(new RegExp(TITLE_NXM_SRC, 'gi'))).map((m) => m[0].trim());
  if (claims.length === 0) return { claims: [], missing: [] };
  if (!workout || !Array.isArray(workout.blocks) || workout.blocks.length === 0) {
    return { claims, missing: claims };
  }

  // Work efforts = contiguous stretches at >= 0.78 FTP (warmup / Z2 / rests split them apart).
  const efforts: number[] = [];
  let acc = 0;
  for (const b of workout.blocks) {
    const rep = Math.max(1, b.repeat || 1);
    const p = b.power ?? ((b.powerLow ?? 0.6) + (b.powerHigh ?? 0.6)) / 2;
    const isWork = b.type !== 'Warmup' && b.type !== 'Cooldown' && p >= 0.78;
    for (let i = 0; i < rep; i++) {
      if (isWork) acc += b.duration || 0;
      else {
        if (acc > 0) efforts.push(acc);
        acc = 0;
      }
    }
  }
  if (acc > 0) efforts.push(acc);
  const bursts = workout.blocks.reduce((s, b) => {
    const p = b.power ?? 0.5;
    const rep = Math.max(1, b.repeat || 1);
    return p >= 1.08 && (b.duration || 0) >= 15 && (b.duration || 0) <= 60 ? s + rep : s;
  }, 0);

  const missing: string[] = [];
  for (const claim of claims) {
    const m = claim.match(new RegExp(TITLE_NXM_SRC, 'i'));
    if (!m) continue;
    const reps = Number(m[1]);
    const rawVal = Number(m[2]);
    const unit = String(m[3] || '').toLowerCase();
    const eachSec =
      unit === 's' || unit === '秒' || (!unit && rawVal < 20)
        ? Math.round(rawVal)
        : Math.round(rawVal * 60);
    const tol = Math.max(60, eachSec * 0.25);
    const matched = efforts.filter((sec) => Math.abs(sec - eachSec) <= tol).length;
    // Micro-burst claims ("40/20 3×8分") never form one contiguous effort; accept the burst count.
    const okByEfforts = matched >= reps;
    const okByBursts = reps >= 2 && bursts >= reps * 4;
    if (!okByEfforts && !okByBursts) missing.push(claim);
  }
  return { claims, missing };
}

/**
 * Compiles an exact 1:1 structured %FTP `Workout` whose bar chart, interval count, interval length,
 * Over-Under waves / micro-bursts, and total duration match `rawTitle` & `durationMin` without contradiction.
 */
export function buildStructuredWorkoutFromTitleSpec(params: {
  spec?: ParsedTitleStructureSpec | null;
  rawTitle: string;
  durationMin: number;
  focus?: CalendarOpFocus;
  note?: string;
}): Workout {
  const focus = params.focus || 'threshold';
  const spec =
    params.spec ||
    parseWorkoutTitleStructureSpec(params.rawTitle, focus) || {
      kind: 'steady_intervals',
      reps: 3,
      eachSec: 720,
      workPowerPct: 0.96,
      latePlacement: false,
      category: 'threshold',
    };

  // Every main set the title names becomes its own segment, so a multi-set custom workout
  // ("VO2 6×3分钟 + 后程 2×15分钟节奏") compiles BOTH sets instead of silently dropping the rest.
  const segments: ParsedTitleSegment[] =
    spec.segments && spec.segments.length > 0
      ? spec.segments.map((s) => ({ ...s }))
      : [{ ...spec, rawFormula: undefined }];
  const restFor = (sg: ParsedTitleSegment): number => {
    // VO2/micro intervals need a ~1:1 work:rest ratio (3m on → 3m off); anything shorter turns the
    // session into threshold work. Over-under and steady threshold keep their shorter recoveries.
    if (sg.kind === 'micro_intervals') return 300;
    if (sg.category === 'vo2max' || sg.category === 'anaerobic') {
      return Math.max(180, Math.min(420, Math.round(sg.eachSec / 30) * 30));
    }
    return sg.eachSec >= 900 ? 300 : sg.eachSec >= 480 ? 240 : Math.max(120, Math.round(sg.eachSec * 0.6));
  };
  const interSegmentRestSec = 240;
  const minRepsPerSegment = segments.length > 1 ? 1 : 2;

  const minWarmSec = 600;
  const minCoolSec = 420;
  let requestedSec = Math.max(30, Math.round(params.durationMin || 60)) * 60;

  const spanOf = (sg: ParsedTitleSegment): number =>
    sg.reps * sg.eachSec + Math.max(0, sg.reps - 1) * restFor(sg);
  const totalMainSpan = (): number =>
    segments.reduce((s, sg) => s + spanOf(sg), 0) +
    Math.max(0, segments.length - 1) * interSegmentRestSec;

  // Check if requested duration can hold every set + rests + warmup + cooldown
  let mainSpanSec = totalMainSpan();
  if (mainSpanSec + minWarmSec + minCoolSec > requestedSec) {
    // If off by <= 15m, expand total workout duration slightly to honor exact N×M; otherwise trim
    // reps from the heaviest set (the title is rewritten to match what was actually built).
    if (mainSpanSec + minWarmSec + minCoolSec <= requestedSec + 900) {
      requestedSec = Math.ceil((mainSpanSec + minWarmSec + minCoolSec) / 300) * 300;
    } else {
      let guard = 0;
      while (
        guard++ < 24 &&
        mainSpanSec + minWarmSec + minCoolSec > requestedSec &&
        segments.some((sg) => sg.reps > minRepsPerSegment)
      ) {
        let worstIdx = -1;
        let worstSpan = -1;
        segments.forEach((sg, i) => {
          const sp = spanOf(sg);
          if (sg.reps > minRepsPerSegment && sp > worstSpan) {
            worstSpan = sp;
            worstIdx = i;
          }
        });
        if (worstIdx < 0) break;
        segments[worstIdx].reps -= 1;
        mainSpanSec = totalMainSpan();
      }
      if (mainSpanSec + minWarmSec + minCoolSec > requestedSec) {
        requestedSec = Math.ceil((mainSpanSec + minWarmSec + minCoolSec) / 300) * 300;
      }
    }
  }

  const warmSec = requestedSec >= 7200 ? 900 : 720;
  const coolSec = requestedSec >= 7200 ? 600 : 480;
  const extraZ2Sec = Math.max(0, requestedSec - warmSec - coolSec - mainSpanSec);
  const frontZ2Sec = spec.latePlacement
    ? Math.round((extraZ2Sec * 0.78) / 30) * 30
    : Math.round((extraZ2Sec * 0.45) / 30) * 30;
  const backZ2Sec = Math.max(0, extraZ2Sec - frontZ2Sec);

  const blocks: WorkoutBlock[] = [
    {
      type: 'Warmup',
      duration: warmSec,
      powerLow: 0.48,
      powerHigh: 0.73,
      cadence: 90,
      text: '渐进热身激活心肺与腿部转速',
    },
  ];

  if (frontZ2Sec >= 120) {
    blocks.push({
      type: 'SteadyState',
      duration: frontZ2Sec,
      power: 0.66,
      cadence: 89,
      text: spec.latePlacement ? '前程稳态 Z2 有氧预消耗，攒住碳水迎接后程主课' : '平稳 Z2 有氧过渡进入主课',
    });
  }

  for (let si = 0; si < segments.length; si++) {
    const sg = segments[si];
    const segReps = sg.reps;
    const segEachSec = sg.eachSec;
    const segRestSec = restFor(sg);
    const segTag = segments.length > 1 ? `${describeTitleSegment(sg)} ` : '';
    if (si > 0) {
      blocks.push({
        type: 'SteadyState',
        duration: interSegmentRestSec,
        power: 0.55,
        cadence: 88,
        text: `切换下一段主课（${describeTitleSegment(sg)}）前的恢复巡航`,
      });
    }
    for (let r = 0; r < segReps; r++) {
      if (sg.kind === 'over_under') {
        const underP = sg.underPowerPct || 0.93;
        const overP = sg.overPowerPct || 1.04;
        // Build crisp serrated Under/Over waves summing to exact `segEachSec`!
        // For 10m (600s) / 15m (900s): waves of 3m @ 93% + 2m @ 104% (300s/wave); for 12m (720s) / 8m (480s): waves of 150s @ 93% + 90s @ 104% (240s/wave)
        const use300Wave = segEachSec % 300 === 0;
        const use240Wave = !use300Wave && segEachSec % 240 === 0;
        const underWaveSec = use300Wave ? 180 : use240Wave ? 150 : 120;
        const overWaveSec = use300Wave ? 120 : use240Wave ? 90 : 60;
        let rem = segEachSec;
        let waveIdx = 0;
        while (rem > 0) {
          const uDur = Math.min(rem, underWaveSec);
          blocks.push({
            type: 'SteadyState',
            duration: uDur,
            power: underP,
            cadence: 90,
            text: waveIdx === 0 ? `第 ${r + 1}/${segReps} 组过欠：阈值下沿 ${Math.round(underP * 100)}% 稳住清酸` : undefined,
          });
          rem -= uDur;
          if (rem <= 0) break;
          const oDur = Math.min(rem, overWaveSec);
          blocks.push({
            type: 'SteadyState',
            duration: oDur,
            power: overP,
            cadence: 93,
            text: waveIdx === 0 ? `越过阈值 ${Math.round(overP * 100)}% 保持顺畅踏频` : undefined,
          });
          rem -= oDur;
          waveIdx++;
        }
      } else if (sg.kind === 'micro_intervals') {
        const onS = sg.microOnSec || 40;
        const offS = sg.microOffSec || 20;
        const cycle = onS + offS;
        const cycles = Math.max(2, Math.floor(segEachSec / cycle));
        const gid = `micro_${r + 1}_${Math.random().toString(36).slice(2, 5)}`;
        blocks.push({
          type: 'SteadyState',
          duration: onS,
          power: sg.workPowerPct,
          cadence: 96,
          repeat: cycles,
          groupId: gid,
          text: `第 ${r + 1}/${segReps} 组 ${onS}/${offS} 微间歇冲刺段`,
        });
        blocks.push({
          type: 'SteadyState',
          duration: offS,
          power: 0.5,
          cadence: 88,
          repeat: cycles,
          groupId: gid,
        });
        const leftover = segEachSec - cycles * cycle;
        if (leftover >= 15) {
          blocks.push({ type: 'SteadyState', duration: leftover, power: 0.55, cadence: 88 });
        }
      } else {
        blocks.push({
          type: 'SteadyState',
          duration: segEachSec,
          power: sg.workPowerPct,
          cadence: sg.category === 'vo2max' ? 95 : 90,
          text: `${segTag}第 ${r + 1}/${segReps} 组主课 · 稳在 ${Math.round(sg.workPowerPct * 100)}% FTP`,
        });
      }

      if (r < segReps - 1) {
        blocks.push({
          type: 'SteadyState',
          duration: segRestSec,
          power: 0.52,
          cadence: 88,
          text: '组间轻松顺腿回血，及时喝水补碳',
        });
      }
    }
  }

  if (backZ2Sec >= 120) {
    blocks.push({
      type: 'SteadyState',
      duration: backZ2Sec,
      power: 0.65,
      cadence: 89,
      text: '主课后平稳 Z2 有氧巡航巩固耐力',
    });
  }

  // Exact total duration alignment on Cooldown
  const sumBeforeCool = blocks.reduce((s, b) => s + b.duration * Math.max(1, b.repeat || 1), 0);
  const exactCoolSec = Math.max(300, requestedSec - sumBeforeCool);
  const totalSec = sumBeforeCool + exactCoolSec;
  blocks.push({
    type: 'Cooldown',
    duration: exactCoolSec,
    powerLow: 0.6,
    powerHigh: 0.45,
    cadence: 90,
    text: '轻松高踏频冷身排酸',
  });

  // Expand blocks to compute exact fourth-power NP & previewBars
  const previewBars: [number, number, number, number][] = [];
  let weightedP4 = 0;
  for (const b of blocks) {
    const rep = Math.max(1, b.repeat || 1);
    const pLo = b.powerLow ?? b.power ?? 0.65;
    const pHi = b.powerHigh ?? b.power ?? 0.65;
    const avgP = b.power ?? (pLo + pHi) / 2;
    for (let i = 0; i < rep; i++) {
      previewBars.push([b.duration, pLo, pHi, 0]);
      weightedP4 += b.duration * Math.pow(avgP, 4);
    }
  }
  const npPct = Math.round(Math.pow(weightedP4 / Math.max(1, totalSec), 0.25) * 100) / 100;

  const finalTitle = rewriteAllTitleIntervalFormulas(params.rawTitle.trim(), segments);
  const structDescParts = segments.map((sg) => {
    const eachMinDisp = sg.eachSec % 60 === 0 ? `${sg.eachSec / 60} 分钟` : `${sg.eachSec} 秒`;
    const restMin = Math.round(restFor(sg) / 60);
    if (sg.kind === 'over_under') {
      return `${sg.reps} 组 × ${eachMinDisp}阈值过欠交替（${Math.round((sg.underPowerPct || 0.93) * 100)}% FTP 阈值下沿稳住清酸 ↔ ${Math.round((sg.overPowerPct || 1.04) * 100)}% FTP 阈值上沿突破，组间 ${restMin} 分钟轻松恢复）`;
    }
    if (sg.kind === 'micro_intervals') {
      return `${sg.reps} 组 × ${eachMinDisp} ${sg.microOnSec}/${sg.microOffSec} 高摄氧微间歇（${Math.round(sg.workPowerPct * 100)}% FTP 高功率刺激，组间 ${restMin} 分钟轻松恢复）`;
    }
    return `${sg.reps} 组 × ${eachMinDisp} @ ${Math.round(sg.workPowerPct * 100)}% FTP 结构化主课（组间 ${restMin} 分钟轻松恢复）`;
  });
  const structDesc = `${structDescParts.join('；')}${
    segments.length > 1 ? '；各段之间留 4 分钟轻松巡航切换' : ''
  }${extraZ2Sec >= 1800 ? '，配合稳态 Z2 有氧耐力建量' : ''}。`;

  const description = params.note ? `${structDesc}${params.note}` : structDesc;

  return {
    id: `coach_struct_${spec.kind}_${segments.map((sg) => `${sg.reps}x${sg.eachSec}`).join('-')}_${Math.round(totalSec / 60)}m`,
    name: finalTitle,
    description,
    category: spec.category,
    source: 'CyclingHub Coach',
    sportType: 'bike',
    tags: [spec.category, 'interval'],
    author: 'CyclingHub Coach',
    duration_seconds: totalSec,
    normalized_power_pct: npPct,
    blocks,
    preview_bars: previewBars,
    raw_zwo_file: '',
  };
}

/**
 * Auto-heals any existing `ScheduledWorkoutItem` (e.g. from `users-db.json` or earlier chat turns)
 * whose title claims an explicit structure like "阈值过欠 5×10分钟" or "长骑 + VO2 6×3分钟" while
 * `workout.blocks` actually holds a mismatched `3×20m` catalog or generic template!
 */
export function healScheduledWorkoutTitleBlockMismatch(item: ScheduledWorkoutItem): {
  item: ScheduledWorkoutItem;
  healed: boolean;
} {
  if (!item || !item.workout || item.source === 'icu_import') {
    return { item, healed: false };
  }
  // Never overwrite workouts deterministically compiled from StructuredWorkoutSpec.
  if (typeof item.workout.id === 'string' && item.workout.id.startsWith('coach_spec_')) {
    return { item, healed: false };
  }
  const effectiveTitle = String(item.title || item.workout.name || '').trim();
  if (!effectiveTitle) return { item, healed: false };

  const spec = parseWorkoutTitleStructureSpec(effectiveTitle, (item.workout.category as CalendarOpFocus) || 'threshold');
  if (spec && !doesWorkoutMatchTitleSpec(effectiveTitle, item.workout)) {
    const durMin = Math.max(30, Math.round((item.workout.duration_seconds || 3600) / 60));
    const cleanNote =
      item.notes && !/昨天|昨日|由今日私教/.test(item.notes) ? item.notes : undefined;
    const rebuilt = buildStructuredWorkoutFromTitleSpec({
      spec,
      rawTitle: effectiveTitle,
      durationMin: durMin,
      focus: (item.workout.category as CalendarOpFocus) || 'threshold',
      note: cleanNote,
    });
    return {
      item: {
        ...item,
        title: rebuilt.name,
        workoutId: rebuilt.id,
        workout: rebuilt,
      },
      healed: true,
    };
  }

  return { item, healed: false };
}
