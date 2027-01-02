/**
 * Single Source of Truth: Weekly Training Budget State Machine (`server/coach/brain/weeklyBudget.ts`).
 *
 * Pure deterministic aggregator (strictly ZERO regexes) that computes a unified Mon–Sun (UTC+8)
 * training ledger combining completed rides, remaining calendar workouts, active plan targets,
 * strength sessions, personal habit blueprint, and quality-session quota.
 *
 * Consumed by:
 *   - `compileCoachContext` (`daily_chat`, `today_adjust`, `plan_revise`)
 *   - `calendarTools` (`get_calendar_day`, `list_calendar_days`)
 *   - `dailyCoachChatPlugin` (whole-week dynamic rebalancing)
 */
import type {
  ActivityRecord,
  DayType,
  ScheduledWorkoutItem,
  StrengthActivityRecord,
  TrainingPlan,
  Workout,
} from '../../../src/types.ts';
import {
  getIsoWeekday,
  getMondayOfWeek,
  ISO_WD_EN,
  ISO_WD_ZH,
  shiftYmdUtc,
  type PersonalWeekHabitBlueprint,
} from '../../../src/utils/coachScheduleArbitrator.ts';
import {
  isPlanAppliedToCalendar,
  resolveCalendarDay,
} from '../calendarDay.ts';

export interface WeeklyQualityQuota {
  maxQualityPerWeek: number;
  completedQualityCount: number;
  completedQualityDates: string[];
  plannedRemainingQualityCount: number;
  plannedRemainingQualityDates: string[];
  remainingQualitySlots: number;
  status: 'open' | 'filled_by_plan' | 'completed_full' | 'exceeded';
}

export interface WeeklyLongRideAnchor {
  hasAnchor: boolean;
  anchorDate: string | null;
  anchorWeekday: number | null;
  status: 'completed' | 'planned' | 'open_habit_day' | 'none';
  durationMin: number | null;
  title: string | null;
  shouldRebalanceToAerobic: boolean;
}

export interface WeeklyTrainingBudget {
  todayYmd: string;
  weekStartYmd: string;
  weekEndYmd: string;
  targetWeeklyTss: number;
  typicalWeeklyTss: number | null;
  targetSource: 'active_plan' | 'personal_history' | 'ctl_baseline' | 'blueprint_estimate' | 'default';
  isDeloadOrRestWeek: boolean;
  completedTss: number;
  completedDurationMin: number;
  completedRideDates: string[];
  plannedRemainingTss: number;
  plannedRemainingDurationMin: number;
  plannedRemainingDates: string[];
  projectedWeeklyTss: number;
  remainingTssBudget: number;
  completionPct: number;
  projectedCompletionPct: number;
  qualityQuota: WeeklyQualityQuota;
  remainingOpenRideDays: string[];
  remainingRideableDays: string[];
  longRideAnchor: WeeklyLongRideAnchor;
  completedStrengthCount: number;
  completedStrengthDates: string[];
  hasUnplannedLoadSpike: boolean;
  rebalanceHintZh: string;
  rebalanceHintEn: string;
}

const QUALITY_WORKOUT_CATEGORIES = new Set<string>([
  'sweetspot',
  'threshold',
  'vo2max',
  'anaerobic',
  'sprint',
]);

const QUALITY_STIMULUS_CLASSES = new Set<string>([
  'tempo_threshold',
  'vo2_climb',
  'mixed_quality',
]);

const DELOAD_PLAN_PHASES = new Set<string>(['recovery', 'taper', 'deload']);

function medianValue(nums: number[]): number | null {
  if (nums.length === 0) return null;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

function estimateCompletedRideTss(a: ActivityRecord, ftp?: number): number {
  if (typeof a.tss === 'number' && Number.isFinite(a.tss) && a.tss > 0) {
    return Math.round(a.tss);
  }
  const movingSec = Math.max(0, Number(a.movingSec) || 0);
  if (movingSec <= 0) return 0;
  let ifVal =
    typeof a.intensityFactor === 'number' && Number.isFinite(a.intensityFactor) && a.intensityFactor > 0
      ? a.intensityFactor
      : 0;
  if (ifVal <= 0 && typeof ftp === 'number' && ftp >= 60) {
    const p = Number(a.npWatts || a.avgWatts || 0);
    if (p > 0) ifVal = p / ftp;
  }
  if (ifVal <= 0) ifVal = 0.65;
  return Math.round((movingSec / 3600) * ifVal * ifVal * 100);
}

function estimatePlannedWorkoutTss(w: Workout | null | undefined): number {
  if (!w) return 55;
  const rawTss = (w as Workout & { tss?: number }).tss;
  if (typeof rawTss === 'number' && Number.isFinite(rawTss) && rawTss > 0) {
    return Math.round(rawTss);
  }
  const durSec = Math.max(600, Number(w.duration_seconds) || 3600);
  const np =
    typeof w.normalized_power_pct === 'number' &&
    Number.isFinite(w.normalized_power_pct) &&
    w.normalized_power_pct > 0
      ? w.normalized_power_pct
      : 0.66;
  return Math.round((durSec / 3600) * np * np * 100);
}

function isCompletedRideQuality(a: ActivityRecord): boolean {
  if (a.countsAsQuality === true) return true;
  if (typeof a.intensityFactor === 'number' && Number.isFinite(a.intensityFactor) && a.intensityFactor >= 0.85) {
    return true;
  }
  if (typeof a.stimulusClass === 'string' && QUALITY_STIMULUS_CLASSES.has(a.stimulusClass)) {
    return true;
  }
  return false;
}

function isStructuredPlannedQuality(
  w: Workout | null | undefined,
  dayType?: DayType | null
): boolean {
  if (dayType === 'quality') return true;
  if (!w) return false;
  const cat = String(w.category || '').trim().toLowerCase();
  if (QUALITY_WORKOUT_CATEGORIES.has(cat)) return true;
  if (typeof w.normalized_power_pct === 'number' && w.normalized_power_pct >= 0.8) {
    return true;
  }
  if (Array.isArray(w.blocks)) {
    for (const b of w.blocks) {
      const p = Math.max(b.power ?? 0, b.powerHigh ?? 0, b.powerLow ?? 0);
      const dur = (b.duration || 0) * Math.max(1, b.repeat || 1);
      if ((dur >= 180 && p >= 0.84) || (dur >= 30 && p >= 1.0)) return true;
    }
  }
  if (Array.isArray(w.preview_bars)) {
    for (const bar of w.preview_bars) {
      if (!Array.isArray(bar) || bar[3] === 1) continue;
      const dur = Number(bar[0] || 0);
      const p = Math.max(Number(bar[1] || 0), Number(bar[2] || 0));
      if ((dur >= 180 && p >= 0.84) || (dur >= 30 && p >= 1.0)) return true;
    }
  }
  return false;
}

function formatDateTagZh(ymd: string): string {
  const wd = getIsoWeekday(ymd);
  return `${ymd.slice(5)}(${ISO_WD_ZH[wd] || ''})`;
}

function formatDateTagEn(ymd: string): string {
  const wd = getIsoWeekday(ymd);
  return `${ymd.slice(5)} (${ISO_WD_EN[wd] || ''})`;
}

function computeHistoricalTypicalWeeklyTss(params: {
  activities: ActivityRecord[];
  weekStartYmd: string;
  ftp?: number;
}): number | null {
  const { activities, weekStartYmd, ftp } = params;
  const earliestYmd = shiftYmdUtc(weekStartYmd, -84); // 12 full weeks prior
  const recent4wStartYmd = shiftYmdUtc(weekStartYmd, -28);
  const weekTotals = new Map<string, number>();

  for (const a of activities) {
    if (!a?.date || (a.movingSec || 0) < 900) continue;
    const d = a.date.slice(0, 10);
    if (d >= weekStartYmd || d < earliestYmd) continue;
    const wkMon = getMondayOfWeek(d);
    const tss = estimateCompletedRideTss(a, ftp);
    weekTotals.set(wkMon, (weekTotals.get(wkMon) || 0) + tss);
  }

  const allEntries = Array.from(weekTotals.entries()).filter(([, tss]) => tss > 0);
  if (allEntries.length === 0) return null;

  const activeEntries = allEntries.filter(([, tss]) => tss >= 50);
  const pool = activeEntries.length >= 2 ? activeEntries : allEntries;
  const allVals = pool.map(([, tss]) => tss);
  const recent4wVals = pool
    .filter(([wkMon]) => wkMon >= recent4wStartYmd)
    .map(([, tss]) => tss);

  const medAll = medianValue(allVals);
  if (medAll === null) return null;

  if (recent4wVals.length >= 2) {
    const meanRecent = recent4wVals.reduce((s, v) => s + v, 0) / recent4wVals.length;
    return Math.round(meanRecent * 0.6 + medAll * 0.4);
  }
  return Math.round(medAll);
}

/**
 * Pure deterministic WeeklyTrainingBudget calculator for the natural Mon–Sun week containing `todayYmd`.
 */
export function computeWeeklyTrainingBudget(params: {
  todayYmd: string;
  activities?: ActivityRecord[];
  scheduledWorkouts?: ScheduledWorkoutItem[];
  activePlan?: TrainingPlan | null;
  strengthActivities?: StrengthActivityRecord[];
  blueprint?: PersonalWeekHabitBlueprint | null;
  ftp?: number;
  /** Rider's current CTL (42-day EMA daily TSS); anchors weekly baseline (~CTL×7) when ride history is partial or Strava-filtered. */
  ctl?: number | null;
  isRestPeriod?: boolean;
  /** Allow activePlan's target TSS to anchor the budget even before appliedToCalendar (e.g. plan_revise). */
  usePlanTargetEvenIfUnapplied?: boolean;
}): WeeklyTrainingBudget {
  const todayYmd = String(params.todayYmd || '').slice(0, 10);
  const weekStartYmd = getMondayOfWeek(todayYmd);
  const weekEndYmd = shiftYmdUtc(weekStartYmd, 6);
  const activities = Array.isArray(params.activities) ? params.activities : [];
  const scheduledWorkouts = Array.isArray(params.scheduledWorkouts) ? params.scheduledWorkouts : [];
  const activePlan = params.activePlan || null;
  const strengthActivities = Array.isArray(params.strengthActivities) ? params.strengthActivities : [];
  const blueprint = params.blueprint || null;
  const ftp = params.ftp;

  // 1. Historical typical weekly TSS (prior 4–12 weeks)
  const typicalWeeklyTss = computeHistoricalTypicalWeeklyTss({
    activities,
    weekStartYmd,
    ftp,
  });

  // 2. Check activePlan coverage for this Mon–Sun week
  const canUsePlanForTarget = Boolean(
    activePlan &&
      Array.isArray(activePlan.days) &&
      (isPlanAppliedToCalendar(activePlan) || params.usePlanTargetEvenIfUnapplied)
  );
  const planWeekDays = canUsePlanForTarget
    ? activePlan!.days.filter((d) => d && d.date >= weekStartYmd && d.date <= weekEndYmd)
    : [];
  const planRideDays = planWeekDays.filter((d) => d.dayType !== 'rest');
  const planWeekTss = planRideDays.reduce(
    (sum, d) => sum + estimatePlannedWorkoutTss(d.workout),
    0
  );
  const planIsDeload =
    planWeekDays.length > 0 &&
    planWeekDays.some((d) => typeof d.phase === 'string' && DELOAD_PLAN_PHASES.has(d.phase.toLowerCase()));
  const planQualityDaysCount = planRideDays.filter((d) =>
    isStructuredPlannedQuality(d.workout, d.dayType)
  ).length;

  const isDeloadOrRestWeek = Boolean(params.isRestPeriod) || planIsDeload;

  // 3. Anchor targetWeeklyTss (never let Strava-filtered / partial history underestimate a high-CTL athlete's real weekly volume!)
  const ctlWeeklyBaseline =
    typeof params.ctl === 'number' && Number.isFinite(params.ctl) && params.ctl >= 20
      ? Math.round(params.ctl * 7)
      : null;
  let targetWeeklyTss = 300;
  let targetSource: WeeklyTrainingBudget['targetSource'] = 'default';
  if (planWeekTss > 0) {
    targetWeeklyTss = Math.round(planWeekTss);
    targetSource = 'active_plan';
  } else if (
    ctlWeeklyBaseline !== null &&
    (typicalWeeklyTss === null || typicalWeeklyTss < ctlWeeklyBaseline * 0.8)
  ) {
    targetWeeklyTss = isDeloadOrRestWeek
      ? Math.max(120, Math.round(ctlWeeklyBaseline * 0.65))
      : ctlWeeklyBaseline;
    targetSource = 'ctl_baseline';
  } else if (typicalWeeklyTss !== null && typicalWeeklyTss >= 80) {
    targetWeeklyTss = isDeloadOrRestWeek
      ? Math.max(80, Math.round(typicalWeeklyTss * 0.65))
      : typicalWeeklyTss;
    targetSource = 'personal_history';
  } else if (blueprint && blueprint.typicalWeeklyHours > 0) {
    const est = Math.round(blueprint.typicalWeeklyHours * 52);
    targetWeeklyTss = isDeloadOrRestWeek ? Math.max(80, Math.round(est * 0.65)) : est;
    targetSource = 'blueprint_estimate';
  } else {
    targetWeeklyTss = isDeloadOrRestWeek ? 180 : 300;
    targetSource = 'default';
  }

  // 4. Aggregate current Mon–Sun week day-by-day
  let completedTss = 0;
  let completedDurationMin = 0;
  const completedRideDates: string[] = [];
  let completedQualityCount = 0;
  const completedQualityDates: string[] = [];

  let plannedRemainingTss = 0;
  let plannedRemainingDurationMin = 0;
  const plannedRemainingDates: string[] = [];
  let plannedRemainingQualityCount = 0;
  const plannedRemainingQualityDates: string[] = [];

  const remainingOpenRideDays: string[] = [];
  const remainingRideableDays: string[] = [];

  interface DaySummary {
    date: string;
    wd: number;
    completedMin: number;
    completedTss: number;
    completedTitle: string | null;
    plannedMin: number;
    plannedTss: number;
    plannedTitle: string | null;
    hasPlanned: boolean;
    isRest: boolean;
  }
  const weekDays: DaySummary[] = [];
  let maxSingleCompletedTss = 0;

  for (let offset = 0; offset < 7; offset++) {
    const date = shiftYmdUtc(weekStartYmd, offset);
    const wd = getIsoWeekday(date);

    // Completed rides on `date`
    const dayRides = activities.filter(
      (a) => a && a.date && a.date.slice(0, 10) === date && (a.movingSec || 0) >= 900
    );
    let dayCompTss = 0;
    let dayCompMin = 0;
    let dayCompQuality = false;
    let dayCompTitle: string | null = null;
    for (const r of dayRides) {
      const rTss = estimateCompletedRideTss(r, ftp);
      dayCompTss += rTss;
      dayCompMin += Math.round((r.movingSec || 0) / 60);
      if (isCompletedRideQuality(r)) dayCompQuality = true;
      if (!dayCompTitle && r.name) dayCompTitle = r.name;
    }
    // When no eligible activity record exists on this date (e.g. Strava-derived activity filtered
    // for compliance), honor completed non-Strava CyclingHub/ICU calendar workouts so weekly TSS
    // and quality quota stay accurate without leaking any external ride bytes.
    if (dayCompMin === 0 && date <= todayYmd) {
      const completedScheduled = scheduledWorkouts.filter(
        (s) => s && s.date === date && s.status === 'completed' && s.workout
      );
      for (const sw of completedScheduled) {
        const swMin = sw.workout?.duration_seconds
          ? Math.round(sw.workout.duration_seconds / 60)
          : 60;
        if (swMin < 15) continue;
        dayCompTss += estimatePlannedWorkoutTss(sw.workout);
        dayCompMin += swMin;
        if (isStructuredPlannedQuality(sw.workout)) dayCompQuality = true;
        if (!dayCompTitle) dayCompTitle = sw.title || sw.workout?.name || null;
      }
    }
    if (dayCompMin > 0) {
      completedTss += dayCompTss;
      completedDurationMin += dayCompMin;
      completedRideDates.push(date);
      if (dayCompTss > maxSingleCompletedTss) maxSingleCompletedTss = dayCompTss;
    }
    if (dayCompQuality) {
      completedQualityCount++;
      completedQualityDates.push(date);
    }

    // Remaining planned workouts on `date` (>= todayYmd, and do not double-count today if already ridden >=20m)
    const cal = resolveCalendarDay({ date, scheduledWorkouts, activePlan });
    const alreadyRodeToday = date === todayYmd && dayCompMin >= 20;
    let dayPlanTss = 0;
    let dayPlanMin = 0;
    const countsAsRemainingPlan =
      date >= todayYmd && !alreadyRodeToday && cal.hasPlannedWorkout && !cal.isRestDay;

    if (countsAsRemainingPlan) {
      dayPlanTss = estimatePlannedWorkoutTss(cal.workout);
      dayPlanMin = cal.workout?.duration_seconds
        ? Math.round(cal.workout.duration_seconds / 60)
        : 60;
      plannedRemainingTss += dayPlanTss;
      plannedRemainingDurationMin += dayPlanMin;
      plannedRemainingDates.push(date);
      if (isStructuredPlannedQuality(cal.workout, cal.dayType)) {
        plannedRemainingQualityCount++;
        plannedRemainingQualityDates.push(date);
      }
    }

    if (date >= todayYmd && !alreadyRodeToday) {
      const isHabitRest = Boolean(
        blueprint && blueprint.hasEnoughHistory && blueprint.days[wd]?.isHabitualRest
      );
      if (!isHabitRest && !cal.isRestDay) {
        remainingRideableDays.push(date);
        if (!countsAsRemainingPlan) {
          remainingOpenRideDays.push(date);
        }
      }
    }

    weekDays.push({
      date,
      wd,
      completedMin: dayCompMin,
      completedTss: dayCompTss,
      completedTitle: dayCompTitle,
      plannedMin: dayPlanMin,
      plannedTss: dayPlanTss,
      plannedTitle: cal.title,
      hasPlanned: countsAsRemainingPlan,
      isRest: cal.isRestDay,
    });
  }

  // 5. Strength sessions completed in this week
  const strengthDateSet = new Set<string>();
  let completedStrengthCount = 0;
  for (const s of strengthActivities) {
    if (!s?.date) continue;
    const d = s.date.slice(0, 10);
    if (d >= weekStartYmd && d <= weekEndYmd) {
      completedStrengthCount++;
      strengthDateSet.add(d);
    }
  }
  const completedStrengthDates = Array.from(strengthDateSet).sort();

  // 6. Totals & Quality Quota
  const projectedWeeklyTss = completedTss + plannedRemainingTss;
  const remainingTssBudget = Math.max(0, targetWeeklyTss - completedTss);
  const completionPct =
    targetWeeklyTss > 0 ? Math.round((completedTss / targetWeeklyTss) * 100) : 0;
  const projectedCompletionPct =
    targetWeeklyTss > 0 ? Math.round((projectedWeeklyTss / targetWeeklyTss) * 100) : 0;

  const maxQualityPerWeek = isDeloadOrRestWeek
    ? params.isRestPeriod
      ? 0
      : planQualityDaysCount >= 1
        ? 1
        : 0
    : 2;

  const remainingQualitySlots = Math.max(
    0,
    maxQualityPerWeek - completedQualityCount - plannedRemainingQualityCount
  );

  const quotaStatus: WeeklyQualityQuota['status'] =
    completedQualityCount > maxQualityPerWeek
      ? 'exceeded'
      : completedQualityCount === maxQualityPerWeek
        ? 'completed_full'
        : completedQualityCount + plannedRemainingQualityCount >= maxQualityPerWeek
          ? 'filled_by_plan'
          : 'open';

  const qualityQuota: WeeklyQualityQuota = {
    maxQualityPerWeek,
    completedQualityCount,
    completedQualityDates,
    plannedRemainingQualityCount,
    plannedRemainingQualityDates,
    remainingQualitySlots,
    status: quotaStatus,
  };

  // 7. Unplanned load spike & Weekend Long Ride Anchor
  const satYmd = shiftYmdUtc(weekStartYmd, 5);
  const hasUnplannedLoadSpike =
    completedTss >= Math.round(targetWeeklyTss * 0.85) ||
    projectedWeeklyTss > Math.round(targetWeeklyTss * 1.15) ||
    (maxSingleCompletedTss >= 180 && completionPct >= 70 && todayYmd < satYmd);

  const preferredLongWd = blueprint?.primaryLongWeekday || 6;
  const candidateLongDays = weekDays.filter(
    (d) => d.wd === preferredLongWd || d.wd === 6 || d.wd === 7
  );
  // Prioritize: (1) planned long ride >=120m/120TSS, (2) completed long ride >=120m/120TSS, (3) open preferred long weekday
  const plannedLong =
    candidateLongDays.find(
      (d) => d.hasPlanned && (d.plannedMin >= 120 || d.plannedTss >= 120)
    ) ||
    weekDays.find((d) => d.hasPlanned && (d.plannedMin >= 120 || d.plannedTss >= 120)) ||
    null;
  const completedLong =
    candidateLongDays.find(
      (d) => d.completedMin >= 120 || d.completedTss >= 120
    ) ||
    weekDays.find((d) => d.completedMin >= 120 || d.completedTss >= 120) ||
    null;
  const openHabitLong =
    weekDays.find(
      (d) =>
        d.date >= todayYmd &&
        d.wd === preferredLongWd &&
        !d.hasPlanned &&
        d.completedMin === 0 &&
        !d.isRest
    ) ||
    weekDays.find(
      (d) =>
        d.date >= todayYmd &&
        (d.wd === 6 || d.wd === 7) &&
        !d.hasPlanned &&
        d.completedMin === 0 &&
        !d.isRest
    ) ||
    null;

  const shouldRebalanceToAerobic =
    isDeloadOrRestWeek ||
    completedQualityCount >= maxQualityPerWeek ||
    hasUnplannedLoadSpike ||
    projectedCompletionPct >= 115;

  let longRideAnchor: WeeklyLongRideAnchor;
  if (plannedLong) {
    longRideAnchor = {
      hasAnchor: true,
      anchorDate: plannedLong.date,
      anchorWeekday: plannedLong.wd,
      status: 'planned',
      durationMin: plannedLong.plannedMin,
      title: plannedLong.plannedTitle,
      shouldRebalanceToAerobic,
    };
  } else if (completedLong) {
    longRideAnchor = {
      hasAnchor: true,
      anchorDate: completedLong.date,
      anchorWeekday: completedLong.wd,
      status: 'completed',
      durationMin: completedLong.completedMin,
      title: completedLong.completedTitle,
      shouldRebalanceToAerobic,
    };
  } else if (openHabitLong) {
    const habitMin = blueprint?.days[openHabitLong.wd]?.typicalMin || 150;
    longRideAnchor = {
      hasAnchor: true,
      anchorDate: openHabitLong.date,
      anchorWeekday: openHabitLong.wd,
      status: 'open_habit_day',
      durationMin: habitMin >= 90 ? habitMin : null,
      title: null,
      shouldRebalanceToAerobic,
    };
  } else {
    longRideAnchor = {
      hasAnchor: false,
      anchorDate: null,
      anchorWeekday: null,
      status: 'none',
      durationMin: null,
      title: null,
      shouldRebalanceToAerobic,
    };
  }

  // 8. Pure objective data-grounded rebalance hint (1 crisp sentence)
  const anchorTagZh = longRideAnchor.anchorDate
    ? formatDateTagZh(longRideAnchor.anchorDate)
    : '周末长骑';
  const anchorTagEn = longRideAnchor.anchorDate
    ? formatDateTagEn(longRideAnchor.anchorDate)
    : 'the weekend long ride';

  // Pick a clean candidate day for any remaining quality slot (prefer non-adjacent to last completed quality)
  const lastQualDate =
    completedQualityDates.length > 0
      ? completedQualityDates[completedQualityDates.length - 1]
      : null;
  const candidateSlotDays =
    remainingOpenRideDays.length > 0 ? remainingOpenRideDays : remainingRideableDays;
  const bestSlotDay =
    candidateSlotDays.find((d) => !lastQualDate || d >= shiftYmdUtc(lastQualDate, 2)) ||
    candidateSlotDays[0] ||
    null;

  let rebalanceHintZh: string;
  let rebalanceHintEn: string;

  if (isDeloadOrRestWeek) {
    rebalanceHintZh = `本周处于休息/减量周期，周负荷已完成 ${completionPct}%（${completedTss}/${targetWeeklyTss} TSS）、质量课配额上限 ${maxQualityPerWeek} 节，其余骑行日保持轻松有氧荡腿即可。`;
    rebalanceHintEn = `This is a rest/deload week: ${completionPct}% of target load completed (${completedTss}/${targetWeeklyTss} TSS) with max ${maxQualityPerWeek} quality slot(s); keep remaining rides easy aerobic.`;
  } else if (quotaStatus === 'completed_full' || quotaStatus === 'exceeded') {
    rebalanceHintZh = `本周质量课配额已满（${completedQualityCount}/${maxQualityPerWeek}），周负荷已完成 ${completionPct}%（${completedTss}/${targetWeeklyTss} TSS）；本周剩余骑行与 ${anchorTagZh} 建议转纯有氧保底或休息，不再叠加高强度。`;
    rebalanceHintEn = `Weekly quality quota is already full (${completedQualityCount}/${maxQualityPerWeek}) at ${completionPct}% weekly load (${completedTss}/${targetWeeklyTss} TSS); keep remaining rides and ${anchorTagEn} steady Z2 aerobic or rest rather than stacking extra intensity.`;
  } else if (hasUnplannedLoadSpike) {
    rebalanceHintZh = `本周已累积 ${completedTss}/${targetWeeklyTss} TSS（${completionPct}%，含待骑预计 ${projectedWeeklyTss} TSS），质量课已完成 ${completedQualityCount}/${maxQualityPerWeek} 节；周负荷已近饱和，后续排课与 ${anchorTagZh} 建议控量并优先转稳态 Z2 有氧保底。`;
    rebalanceHintEn = `Weekly load is already near/above budget (${completedTss}/${targetWeeklyTss} TSS, ${completionPct}%; projected ${projectedWeeklyTss} TSS) with ${completedQualityCount}/${maxQualityPerWeek} quality completed; dial back remaining volume and keep ${anchorTagEn} steady Z2 aerobic.`;
  } else if (quotaStatus === 'filled_by_plan') {
    const plannedQStrZh = plannedRemainingQualityDates.map(formatDateTagZh).join('、');
    const plannedQStrEn = plannedRemainingQualityDates.map(formatDateTagEn).join(', ');
    rebalanceHintZh = `本周已完成 ${completedQualityCount}/${maxQualityPerWeek} 节质量课（待骑已排 ${plannedRemainingQualityCount} 节：${plannedQStrZh}），周负荷进度 ${completionPct}%（${completedTss}/${targetWeeklyTss} TSS，含待骑预计 ${projectedWeeklyTss} TSS）；若周中额外团练拉爆，待骑质量课或 ${anchorTagZh} 及时转有氧配平。`;
    rebalanceHintEn = `Completed ${completedQualityCount}/${maxQualityPerWeek} quality sessions (${plannedRemainingQualityCount} more scheduled on ${plannedQStrEn}), weekly load at ${completionPct}% (${completedTss}/${targetWeeklyTss} TSS; projected ${projectedWeeklyTss} TSS); rebalance upcoming quality or ${anchorTagEn} to Z2 if an unplanned hard ride spikes load.`;
  } else {
    const slotDescZh = bestSlotDay ? `可落在 ${formatDateTagZh(bestSlotDay)}` : '视恢复窗口安排';
    const slotDescEn = bestSlotDay ? `best placed on ${formatDateTagEn(bestSlotDay)}` : 'placed once recovery opens';
    rebalanceHintZh = `本周已完成 ${completedQualityCount}/${maxQualityPerWeek} 节质量课、周负荷进度 ${completionPct}%（${completedTss}/${targetWeeklyTss} TSS），还剩 ${remainingQualitySlots} 节质量课配额${slotDescZh}；若周中团练拉爆则 ${anchorTagZh} 转有氧保底。`;
    rebalanceHintEn = `Completed ${completedQualityCount}/${maxQualityPerWeek} quality sessions at ${completionPct}% weekly load (${completedTss}/${targetWeeklyTss} TSS), with ${remainingQualitySlots} quality slot(s) open (${slotDescEn}); shift ${anchorTagEn} to steady Z2 if mid-week load spikes.`;
  }

  return {
    todayYmd,
    weekStartYmd,
    weekEndYmd,
    targetWeeklyTss,
    typicalWeeklyTss,
    targetSource,
    isDeloadOrRestWeek,
    completedTss,
    completedDurationMin,
    completedRideDates,
    plannedRemainingTss,
    plannedRemainingDurationMin,
    plannedRemainingDates,
    projectedWeeklyTss,
    remainingTssBudget,
    completionPct,
    projectedCompletionPct,
    qualityQuota,
    remainingOpenRideDays,
    remainingRideableDays,
    longRideAnchor,
    completedStrengthCount,
    completedStrengthDates,
    hasUnplannedLoadSpike,
    rebalanceHintZh,
    rebalanceHintEn,
  };
}

/**
 * Formats a compact 3-line high-density Weekly Training Budget block for LLM prompts.
 */
export function formatWeeklyBudgetForPrompt(
  budget: WeeklyTrainingBudget,
  locale: 'zh' | 'en' = 'zh'
): string {
  const isEn = locale === 'en';
  const q = budget.qualityQuota;
  const openDaysList =
    budget.remainingOpenRideDays.length > 0
      ? budget.remainingOpenRideDays
          .map(isEn ? formatDateTagEn : formatDateTagZh)
          .join(isEn ? ', ' : '、')
      : isEn
        ? 'none open'
        : '无空余常骑日';

  const anchorDescZh = budget.longRideAnchor.hasAnchor && budget.longRideAnchor.anchorDate
    ? `${formatDateTagZh(budget.longRideAnchor.anchorDate)}${
        budget.longRideAnchor.status === 'planned'
          ? `已排${budget.longRideAnchor.durationMin ? `${budget.longRideAnchor.durationMin}m` : ''}`
          : budget.longRideAnchor.status === 'completed'
            ? '已完成'
            : '习惯长骑日待排'
      }${budget.longRideAnchor.shouldRebalanceToAerobic ? '（建议转纯有氧保底）' : ''}`
    : '本周暂无长骑锚点';

  const anchorDescEn = budget.longRideAnchor.hasAnchor && budget.longRideAnchor.anchorDate
    ? `${formatDateTagEn(budget.longRideAnchor.anchorDate)} (${budget.longRideAnchor.status}${
        budget.longRideAnchor.durationMin ? `, ${budget.longRideAnchor.durationMin}m` : ''
      }${budget.longRideAnchor.shouldRebalanceToAerobic ? '; rebalance to steady Z2' : ''})`
    : 'none';

  if (isEn) {
    return [
      `[Weekly Training Budget (${budget.weekStartYmd.slice(5)} Mon – ${budget.weekEndYmd.slice(5)} Sun${budget.isDeloadOrRestWeek ? ' · Deload/Rest' : ''})]`,
      `- Weekly TSS: ${budget.completedTss}/${budget.targetWeeklyTss} TSS (${budget.completionPct}%) | Remaining planned +${budget.plannedRemainingTss} TSS (projected ${budget.projectedWeeklyTss} TSS, ${budget.projectedCompletionPct}%) | Strength done: ${budget.completedStrengthCount}`,
      `- Quality Quota: ${q.completedQualityCount}/${q.maxQualityPerWeek} completed, ${q.plannedRemainingQualityCount} scheduled remaining, ${q.remainingQualitySlots} slot(s) open | Unscheduled/Rest days: ${openDaysList} | Long-ride anchor: ${anchorDescEn}`,
      `- Rebalance Note: ${budget.rebalanceHintEn}`,
    ].join('\n');
  }

  return [
    `【本周训练配额账本（${budget.weekStartYmd.slice(5)} 周一 ~ ${budget.weekEndYmd.slice(5)} 周日${budget.isDeloadOrRestWeek ? ' · 休息/减量周' : ''}）】`,
    `- 周负荷进度：已完成 ${budget.completedTss}/${budget.targetWeeklyTss} TSS（${budget.completionPct}%）｜待骑排课 +${budget.plannedRemainingTss} TSS（预计总计 ${budget.projectedWeeklyTss} TSS，${budget.projectedCompletionPct}%）｜本周已完成力量 ${budget.completedStrengthCount} 次`,
    `- 质量课配额：已完成 ${q.completedQualityCount}/${q.maxQualityPerWeek} 节${
      q.completedQualityDates.length > 0 ? `（${q.completedQualityDates.map((d) => d.slice(5)).join('、')}）` : ''
    }，待骑已排 ${q.plannedRemainingQualityCount} 节，还剩 ${q.remainingQualitySlots} 节配额｜日历未排课/休息空档：${openDaysList}｜周末长骑锚点：${anchorDescZh}`,
    `- 全周配平观察：${budget.rebalanceHintZh}`,
  ].join('\n');
}

/**
 * Compact JSON summary returned inside `get_calendar_day` and `list_calendar_days` tool responses.
 */
export function toWeeklyBudgetToolSummary(
  budget: WeeklyTrainingBudget,
  locale: 'zh' | 'en' = 'zh'
): Record<string, unknown> {
  return {
    weekStartYmd: budget.weekStartYmd,
    weekEndYmd: budget.weekEndYmd,
    targetWeeklyTss: budget.targetWeeklyTss,
    completedTss: budget.completedTss,
    plannedRemainingTss: budget.plannedRemainingTss,
    projectedWeeklyTss: budget.projectedWeeklyTss,
    completionPct: budget.completionPct,
    isDeloadOrRestWeek: budget.isDeloadOrRestWeek,
    qualityQuota: budget.qualityQuota,
    remainingOpenRideDays: budget.remainingOpenRideDays,
    longRideAnchor: budget.longRideAnchor,
    completedStrengthCount: budget.completedStrengthCount,
    rebalanceHint: locale === 'en' ? budget.rebalanceHintEn : budget.rebalanceHintZh,
  };
}
