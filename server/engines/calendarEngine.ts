/**
 * CyclingHub Native Training Calendar Engine (Xert & TrainerDay inspired).
 * Pure deterministic aggregator combining:
 * - Real completed rides (`activities`)
 * - AI periodized race plan days (`activePlan.days`)
 * - Independently scheduled workouts (`scheduledWorkouts`) from 956-workout library / custom / Today Coach
 * - Goal-aware daily nutrition targets & >=3h long-ride carb reminders
 * - Weekly Plan-vs-Actual telemetry & 3-band strain distribution (Low / Threshold / High)
 */
import { calculateGoalAwareDailyBudget } from './nutrition.ts';
import { findBestActivityMatchForWorkout } from '../../src/utils/workoutCompletionMatch.ts';
import type {
  ActivityRecord,
  AthleteProfile,
  CalendarDayNutritionMini,
  CalendarPlannedEntry,
  CalendarRangePayload,
  CalendarWeekSummary,
  NutritionGoal,
  ScheduledWorkoutItem,
  ScheduledWorkoutSource,
  StrengthActivityRecord,
  TrainingPlan,
  Workout,
} from '../../src/types.ts';

function parseYmdUtc(ymd: string): Date {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y || 2026, (m || 1) - 1, d || 1));
}

function fmtYmdUtc(dt: Date): string {
  return dt.toISOString().slice(0, 10);
}

export function addDaysYmd(ymd: string, delta: number): string {
  const dt = parseYmdUtc(ymd);
  dt.setUTCDate(dt.getUTCDate() + delta);
  return fmtYmdUtc(dt);
}

export function getMondayOfWeekYmd(ymd: string): string {
  const dt = parseYmdUtc(ymd);
  const dow = dt.getUTCDay(); // 0=Sun..6=Sat
  const diffToMon = dow === 0 ? -6 : 1 - dow;
  dt.setUTCDate(dt.getUTCDate() + diffToMon);
  return fmtYmdUtc(dt);
}

export function estimateWorkoutTssAndKj(workout: Workout | undefined, ftp: number): {
  durationSec: number;
  tss: number;
  kj: number;
  isQuality: boolean;
} {
  if (!workout) return { durationSec: 0, tss: 0, kj: 0, isQuality: false };
  const safeFtp = Math.max(80, Math.min(600, ftp || 200));
  const durationSec = Math.max(0, Math.round(workout.duration_seconds || 0));
  const ifVal = Math.max(0.4, Math.min(1.3, Number(workout.normalized_power_pct) || 0.68));
  const tss = Math.round((durationSec * ifVal * ifVal) / 36);
  // Conservative mean power ratio (~0.92 * NP for structured intervals)
  const avgWattsEst = safeFtp * ifVal * 0.92;
  const kj = Math.round((avgWattsEst * durationSec) / 1000);
  const isQuality =
    ifVal >= 0.83 ||
    workout.category === 'threshold' ||
    workout.category === 'vo2max' ||
    workout.category === 'anaerobic' ||
    (workout.tags || []).some((t) => /sweetspot|threshold|vo2|anaerobic|sprint/i.test(t));
  return { durationSec, tss, kj, isQuality };
}

const SOURCE_LABELS: Record<ScheduledWorkoutSource, string> = {
  library: '课表库排课',
  custom: '自建课表',
  today_coach: '今日私教调课',
  plan_override: '调课替换',
  icu_import: 'ICU 日历',
};

function enumerateDates(from: string, to: string, maxDays = 90): string[] {
  const out: string[] = [];
  let cur = from;
  for (let i = 0; i < maxDays && cur <= to; i++) {
    out.push(cur);
    cur = addDaysYmd(cur, 1);
  }
  return out;
}

export function buildCalendarRangePayload(params: {
  profile: AthleteProfile;
  activities: ActivityRecord[];
  strengthActivities?: StrengthActivityRecord[];
  activePlan: TrainingPlan | null;
  scheduledWorkouts: ScheduledWorkoutItem[];
  nutritionGoal: NutritionGoal;
  customDeficitKcal?: number | null;
  dynamicDeficitProtectQuality?: boolean;
  from: string;
  to: string;
  today: string;
}): CalendarRangePayload {
  const {
    profile,
    activities,
    strengthActivities = [],
    activePlan,
    scheduledWorkouts,
    nutritionGoal,
    customDeficitKcal,
    dynamicDeficitProtectQuality = true,
    from,
    to,
    today,
  } = params;
  const isPro = profile.membership === 'pro' || profile.membership === 'pro_race';
  const appliedPlan =
    activePlan && activePlan.appliedToCalendar === true && activePlan.days?.length ? activePlan : null;
  const draftPlan =
    activePlan && activePlan.appliedToCalendar !== true && activePlan.days?.length ? activePlan : null;

  // 1) Filter completed rides in range
  const rangeActivities = activities
    .filter((a) => a && typeof a.date === 'string' && a.date >= from && a.date <= to)
    .sort((a, b) => {
      const dc = b.date.localeCompare(a.date);
      if (dc !== 0) return dc;
      return (b.startEpochSec || 0) - (a.startEpochSec || 0);
    });

  const actsByDate = new Map<string, ActivityRecord[]>();
  for (const a of rangeActivities) {
    const list = actsByDate.get(a.date) || [];
    list.push(a);
    actsByDate.set(a.date, list);
  }

  const rangeStrength = (strengthActivities || [])
    .filter((s) => s && typeof s.date === 'string' && s.date >= from && s.date <= to)
    .sort((a, b) => b.date.localeCompare(a.date));
  const strengthByDate = new Map<string, StrengthActivityRecord[]>();
  for (const s of rangeStrength) {
    const list = strengthByDate.get(s.date) || [];
    list.push(s);
    strengthByDate.set(s.date, list);
  }

  // 2) Build planned entries: independent scheduledWorkouts + activePlan.days
  const plannedEntries: CalendarPlannedEntry[] = [];
  const overriddenPlanDates = new Set<string>();

  for (const item of scheduledWorkouts) {
    if (!item || item.date < from || item.date > to) continue;
    if (item.source === 'plan_override') overriddenPlanDates.add(item.date);
    const est = estimateWorkoutTssAndKj(item.workout, profile.ftp);
    const dayActs = actsByDate.get(item.date) || [];
    let status: CalendarPlannedEntry['status'] = item.status || 'planned';
    let completedActivityId = item.completedActivityId ?? null;

    if (status === 'planned' && dayActs.length > 0) {
      const bestMatch = findBestActivityMatchForWorkout({
        title: item.title,
        workout: item.workout,
        dayActivities: dayActs,
        ftp: profile.ftp,
      });
      if (bestMatch) {
        status = 'completed';
        completedActivityId = bestMatch.id;
      }
    }

    plannedEntries.push({
      id: item.id,
      date: item.date,
      origin: 'scheduled',
      sourceLabel: SOURCE_LABELS[item.source] || '手动排课',
      title: item.title || item.workout?.name || '结构化训练',
      purpose: item.notes || item.workout?.description?.slice(0, 100),
      workout: item.workout,
      estimatedTss: est.tss,
      estimatedKj: est.kj,
      durationSec: est.durationSec,
      status,
      completedActivityId,
      icuSyncedWorkoutId: item.icuSyncedWorkoutId,
      notes: item.notes,
      lockedForFree: false,
      longRideRuleApplied: est.durationSec >= 10800,
    });
  }

  if (appliedPlan?.days?.length) {
    for (const day of appliedPlan.days) {
      if (day.date < from || day.date > to) continue;
      if (day.dayType === 'rest' && !day.workout) continue;
      if (overriddenPlanDates.has(day.date)) continue;

      const est = estimateWorkoutTssAndKj(day.workout, profile.ftp);
      const dayActs = actsByDate.get(day.date) || [];
      let status: CalendarPlannedEntry['status'] = 'planned';
      let completedActivityId: string | null = day.replacedByActivityId || null;

      if (dayActs.length > 0) {
        const bestMatch = findBestActivityMatchForWorkout({
          title: day.title,
          workout: day.workout,
          dayActivities: dayActs,
          ftp: profile.ftp,
          allowZeroDurationFallback: true,
        });
        if (bestMatch) {
          status = 'completed';
          completedActivityId = bestMatch.id;
        }
      }

      const planSourceLabel =
        appliedPlan.input.goalMode === 'weekly_free' || appliedPlan.totalWeeks === 1
          ? '本周排课'
          : appliedPlan.input.goalMode === 'improvement'
            ? `短板提升 · 第 ${day.weekIndex} 周`
            : `备赛 · 第 ${day.weekIndex} 周`;

      plannedEntries.push({
        id: `plan_${appliedPlan.id}_${day.date}`,
        date: day.date,
        origin: 'race_plan',
        sourceLabel: planSourceLabel,
        title: day.title,
        purpose: day.purpose,
        dayType: day.dayType,
        phase: day.phase,
        weekIndex: day.weekIndex,
        workout: day.workout,
        estimatedTss: est.tss,
        estimatedKj: day.nutrition?.trainingKj || est.kj,
        durationSec: est.durationSec,
        status,
        completedActivityId,
        icuSyncedWorkoutId: day.icuSyncedWorkoutId,
        lockedForFree: !isPro && day.weekIndex > 1,
        longRideRuleApplied: Boolean(day.nutrition?.longRideRuleApplied || est.durationSec >= 10800),
        canUndoReplacement: Boolean(day.preReplacementSnapshot),
        nutrition: day.nutrition,
      });
    }
  }

  plannedEntries.sort((a, b) => a.date.localeCompare(b.date));

  const plannedByDate = new Map<string, CalendarPlannedEntry[]>();
  for (const p of plannedEntries) {
    const list = plannedByDate.get(p.date) || [];
    list.push(p);
    plannedByDate.set(p.date, list);
  }

  // 3) Daily lightweight nutrition summaries (day-by-day calendar semantics):
  // - Past days (ymd < today): strictly based on actual completed rides; missed planned workouts count as NOT ridden (rest).
  // - Today & future days (ymd >= today): if already ridden, use actual rides; otherwise project as-if planned ride(s) will be ridden.
  const dates = enumerateDates(from, to, 62);
  const nutritionByDate: Record<string, CalendarDayNutritionMini> = {};
  for (const ymd of dates) {
    const isPastDay = ymd < today;
    const dayActs = actsByDate.get(ymd) || [];
    const dayPlans = (plannedByDate.get(ymd) || []).filter((p) => p.status !== 'skipped');
    const primaryPlan = dayPlans[0];
    const rawPlanDayFromRace = appliedPlan?.days?.find((d) => d.date === ymd) || null;
    const activePlanDayFromRace =
      !isPastDay &&
      rawPlanDayFromRace &&
      rawPlanDayFromRace.dayType !== 'rest' &&
      !overriddenPlanDates.has(ymd)
        ? rawPlanDayFromRace
        : null;

    // On today & future days with no actual rides yet, include scheduled/planned workouts ("按照骑了算").
    // Avoid double-counting when activePlanDayFromRace is already passed as `plannedDay`.
    const scheduledOnlyPlans = activePlanDayFromRace
      ? dayPlans.filter((p) => p.origin === 'scheduled')
      : dayPlans;
    const shouldProjectPlanned = !isPastDay && dayActs.length === 0;
    const extraKj = shouldProjectPlanned
      ? scheduledOnlyPlans.reduce((s, p) => s + (p.estimatedKj || 0), 0)
      : 0;
    const extraMin = shouldProjectPlanned
      ? Math.round(scheduledOnlyPlans.reduce((s, p) => s + (p.durationSec || 0), 0) / 60)
      : 0;
    const extraIsQuality =
      shouldProjectPlanned &&
      scheduledOnlyPlans.some((p) => estimateWorkoutTssAndKj(p.workout, profile.ftp).isQuality);
    const extraWorkLabel =
      shouldProjectPlanned && scheduledOnlyPlans.length > 0
        ? `计划课表「${scheduledOnlyPlans[0].title}」`
        : undefined;

    const dayStrengths = strengthByDate.get(ymd) || [];
    const primaryStrength = dayStrengths[0];
    const budget = calculateGoalAwareDailyBudget({
      date: ymd,
      weightKg: profile.weightKg,
      gender: profile.gender,
      goal: nutritionGoal || 'maintain',
      customDeltaKcal: customDeficitKcal ?? null,
      dynamicDeficitProtectQuality,
      hasStrengthToday: dayStrengths.length > 0,
      strengthFocus: primaryStrength?.focus,
      dayActivities: dayActs,
      plannedDay: shouldProjectPlanned ? activePlanDayFromRace : null,
      extraRideKj: extraKj,
      extraRideMin: extraMin,
      extraIsQuality,
      extraWorkLabel,
    });

    nutritionByDate[ymd] = {
      kcal: budget.targetKcal,
      carbLowG: budget.carbLowG,
      carbHighG: budget.carbHighG,
      longRideRuleApplied: Boolean(
        budget.longRideRuleApplied || (shouldProjectPlanned && primaryPlan?.longRideRuleApplied)
      ),
      workSource: budget.workSource,
      fuellingTip: budget.rideFuelTip || null,
    };
  }

  // 4) Per-week Plan-vs-Actual telemetry + Xert-inspired 3-band strain split
  const weekBuckets = new Map<string, string[]>();
  for (const ymd of dates) {
    const mon = getMondayOfWeekYmd(ymd);
    const list = weekBuckets.get(mon) || [];
    list.push(ymd);
    weekBuckets.set(mon, list);
  }

  const weekSummaries: CalendarWeekSummary[] = Array.from(weekBuckets.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([weekStart, weekDates]) => {
      const weekEnd = addDaysYmd(weekStart, 6);
      let actualSec = 0;
      let plannedSec = 0;
      let actualTss = 0;
      let plannedTss = 0;
      let actualKj = 0;
      let plannedKj = 0;
      let actualQualityCount = 0;
      let plannedQualityCount = 0;
      let completedPlanCount = 0;
      let totalPlanCount = 0;
      let lowSec = 0;
      let thrSec = 0;
      let highSec = 0;

      for (const d of weekDates) {
        for (const a of actsByDate.get(d) || []) {
          actualSec += a.movingSec || 0;
          actualTss += Math.round(a.tss || 0);
          actualKj += Math.round(a.workKj || 0);
          if (a.countsAsQuality) actualQualityCount++;

          if (a.zoneSeconds) {
            lowSec += (a.zoneSeconds.Z1 || 0) + (a.zoneSeconds.Z2 || 0);
            thrSec += (a.zoneSeconds.Z3 || 0) + (a.zoneSeconds.Z4 || 0);
            highSec += (a.zoneSeconds.Z5 || 0) + (a.zoneSeconds.Z6 || 0) + (a.zoneSeconds.Z7 || 0);
          } else {
            const sec = a.movingSec || 0;
            if (a.intensityFactor >= 0.9) {
              lowSec += sec * 0.4;
              thrSec += sec * 0.35;
              highSec += sec * 0.25;
            } else if (a.intensityFactor >= 0.78) {
              lowSec += sec * 0.55;
              thrSec += sec * 0.38;
              highSec += sec * 0.07;
            } else {
              lowSec += sec * 0.85;
              thrSec += sec * 0.13;
              highSec += sec * 0.02;
            }
          }
        }

        for (const p of plannedByDate.get(d) || []) {
          if (p.status === 'skipped') continue;
          totalPlanCount++;
          if (p.status === 'completed') completedPlanCount++;
          plannedSec += p.durationSec;
          plannedTss += p.estimatedTss;
          plannedKj += p.estimatedKj;
          const isQ =
            p.dayType === 'quality' ||
            (p.workout ? estimateWorkoutTssAndKj(p.workout, profile.ftp).isQuality : false);
          if (isQ) plannedQualityCount++;

          // If no actual rides yet this week, also reflect planned intensity mix
          if (actualSec === 0 && p.durationSec > 0) {
            const ifv = p.workout?.normalized_power_pct || 0.7;
            if (ifv >= 0.88) {
              lowSec += p.durationSec * 0.45;
              thrSec += p.durationSec * 0.28;
              highSec += p.durationSec * 0.27;
            } else if (ifv >= 0.78) {
              lowSec += p.durationSec * 0.55;
              thrSec += p.durationSec * 0.38;
              highSec += p.durationSec * 0.07;
            } else {
              lowSec += p.durationSec * 0.88;
              thrSec += p.durationSec * 0.10;
              highSec += p.durationSec * 0.02;
            }
          }
        }
      }

      const totalStrain = lowSec + thrSec + highSec;
      const strainSplit =
        totalStrain > 0
          ? {
              lowPct: Math.round((lowSec / totalStrain) * 100),
              thresholdPct: Math.round((thrSec / totalStrain) * 100),
              highPct: Math.max(
                0,
                100 - Math.round((lowSec / totalStrain) * 100) - Math.round((thrSec / totalStrain) * 100)
              ),
            }
          : { lowPct: 0, thresholdPct: 0, highPct: 0 };

      return {
        weekStart,
        weekEnd,
        actualSec,
        plannedSec,
        actualTss,
        plannedTss,
        actualKj,
        plannedKj,
        actualQualityCount,
        plannedQualityCount,
        completedPlanCount,
        totalPlanCount,
        strainSplit,
      };
    });

  const futurePlannedItems = (scheduledWorkouts || []).filter(
    (item) => item && item.status === 'planned' && typeof item.date === 'string' && item.date >= today
  );
  const futurePlannedCount = futurePlannedItems.length;
  const futurePlannedIcuCount = futurePlannedItems.filter((item) => Boolean(item.icuSyncedWorkoutId)).length;

  return {
    from,
    to,
    today,
    activities: rangeActivities.map((a) => ({
      ...a,
      streamPreview: undefined,
      zoneSeconds: undefined,
      aiReview: undefined,
    })),
    strengthActivities: rangeStrength,
    plannedEntries,
    nutritionByDate,
    weekSummaries,
    hasActivePlan: Boolean(appliedPlan),
    planName: appliedPlan?.input?.raceName,
    raceDate: appliedPlan?.input?.raceDate,
    hasDraftPlan: Boolean(draftPlan),
    draftPlanName: draftPlan?.input?.raceName,
    futurePlannedCount,
    futurePlannedIcuCount,
  };
}
