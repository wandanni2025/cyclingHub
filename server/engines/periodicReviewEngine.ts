/**
 * Periodic Review Engine (Daily / Weekly / Monthly & 4-Week Block).
 * Pure, deterministic aggregator sharing calendar completion reconciliation,
 * nutrition budget computation, progress comparison, and hexagon limiter scoring.
 */
import type {
  ActivityRecord,
  AthleteProfile,
  DailyReviewPayload,
  HexagonDimensionKey,
  MealLogEntry,
  MonthlyReviewPayload,
  NutritionGoal,
  ScheduledWorkoutItem,
  StrengthActivityRecord,
  TrainingPlan,
  WeeklyReportBannerInfo,
  WeeklyReviewPayload,
  Zone,
} from '../../src/types.ts';
import { addDaysYmd, buildCalendarRangePayload, getMondayOfWeekYmd } from './calendarEngine.ts';
import { calculateGoalAwareDailyBudget } from './nutrition.ts';
import { buildProgressCompareReport } from './progressCompare.ts';
import { buildHexagonReport } from './hexagonBenchmark.ts';
import { computeRecoveryCapacityProfile } from '../../src/utils/coachOpeningHook.ts';

function parseYmdUtc(ymd: string): Date {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y || 2026, (m || 1) - 1, d || 1));
}

function fmtYmdUtc(dt: Date): string {
  return dt.toISOString().slice(0, 10);
}

export function getCstDateAndHour(nowMs = Date.now()): { todayYmd: string; hour: number; dow: number } {
  const shifted = new Date(nowMs + 8 * 3600_000);
  return {
    todayYmd: shifted.toISOString().slice(0, 10),
    hour: shifted.getUTCHours(),
    dow: shifted.getUTCDay(), // 0=Sun..6=Sat
  };
}

/**
 * ISO-8601 week key (Monday–Sunday) e.g. "2026-W52".
 */
export function getIsoWeekKey(ymd: string): string {
  const dt = parseYmdUtc(ymd);
  const dow = dt.getUTCDay() || 7; // 1=Mon..7=Sun
  dt.setUTCDate(dt.getUTCDate() + 4 - dow); // nearest Thursday determines ISO year
  const isoYear = dt.getUTCFullYear();
  const yearStart = new Date(Date.UTC(isoYear, 0, 1));
  const weekNo = Math.ceil(((dt.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${isoYear}-W${String(weekNo).padStart(2, '0')}`;
}

export function getIsoWeekBounds(weekKey: string): {
  weekKey: string;
  weekStart: string;
  weekEnd: string;
} {
  const m = String(weekKey || '').match(/^(\d{4})-W(\d{2})$/);
  if (!m) {
    const today = getCstDateAndHour().todayYmd;
    const mon = getMondayOfWeekYmd(today);
    return {
      weekKey: getIsoWeekKey(mon),
      weekStart: mon,
      weekEnd: addDaysYmd(mon, 6),
    };
  }
  const isoYear = Number(m[1]);
  const weekNo = Math.max(1, Math.min(53, Number(m[2])));
  const jan4 = new Date(Date.UTC(isoYear, 0, 4));
  const jan4Dow = jan4.getUTCDay() || 7;
  const week1Mon = new Date(jan4.getTime());
  week1Mon.setUTCDate(jan4.getUTCDate() - (jan4Dow - 1));
  const targetMon = new Date(week1Mon.getTime());
  targetMon.setUTCDate(week1Mon.getUTCDate() + (weekNo - 1) * 7);
  const weekStart = fmtYmdUtc(targetMon);
  const weekEnd = addDaysYmd(weekStart, 6);
  return {
    weekKey: getIsoWeekKey(weekStart),
    weekStart,
    weekEnd,
  };
}

export function shiftIsoWeekKey(weekKey: string, delta: number): string {
  const { weekStart } = getIsoWeekBounds(weekKey);
  return getIsoWeekKey(addDaysYmd(weekStart, delta * 7));
}

export function formatShortMdDot(ymd: string): string {
  return `${Number(ymd.slice(5, 7))}.${String(Number(ymd.slice(8, 10))).padStart(2, '0')}`;
}

export function getMonthKey(ymd: string): string {
  if (/^\d{4}-\d{2}/.test(ymd)) return ymd.slice(0, 7);
  return getCstDateAndHour().todayYmd.slice(0, 7);
}

export function getMonthBounds(monthKey: string): {
  monthKey: string;
  monthStart: string;
  monthEnd: string;
} {
  const m = String(monthKey || '').match(/^(\d{4})-(\d{2})$/);
  const now = getCstDateAndHour().todayYmd;
  const year = m ? Number(m[1]) : Number(now.slice(0, 4));
  const month = m ? Math.max(1, Math.min(12, Number(m[2]))) : Number(now.slice(5, 7));
  const start = new Date(Date.UTC(year, month - 1, 1));
  const end = new Date(Date.UTC(year, month, 0));
  const key = `${year}-${String(month).padStart(2, '0')}`;
  return { monthKey: key, monthStart: fmtYmdUtc(start), monthEnd: fmtYmdUtc(end) };
}

export function shiftMonthKey(monthKey: string, delta: number): string {
  const { monthStart } = getMonthBounds(monthKey);
  const dt = parseYmdUtc(monthStart);
  dt.setUTCMonth(dt.getUTCMonth() + delta);
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
}

function pctDelta(cur: number, prev: number): number | null {
  if (prev <= 0) return null;
  return Math.round(((cur - prev) / prev) * 100);
}

function formatWeekLabel(weekStart: string, weekEnd: string): { labelZh: string; labelEn: string } {
  const range = `${formatShortMdDot(weekStart)}–${formatShortMdDot(weekEnd)}`;
  return {
    labelZh: `周报 · ${range}`,
    labelEn: `Weekly · ${range}`,
  };
}

function summarizeWeekMetrics(params: {
  profile: AthleteProfile;
  activities: ActivityRecord[];
  strengthActivities: StrengthActivityRecord[];
  activePlan: TrainingPlan | null;
  scheduledWorkouts: ScheduledWorkoutItem[];
  nutritionGoal: NutritionGoal;
  customDeficitKcal?: number | null;
  dynamicDeficitProtectQuality?: boolean;
  weekStart: string;
  weekEnd: string;
  todayYmd: string;
}) {
  const cal = buildCalendarRangePayload({
    profile: params.profile,
    activities: params.activities,
    strengthActivities: params.strengthActivities,
    activePlan: params.activePlan,
    scheduledWorkouts: params.scheduledWorkouts,
    nutritionGoal: params.nutritionGoal,
    customDeficitKcal: params.customDeficitKcal,
    dynamicDeficitProtectQuality: params.dynamicDeficitProtectQuality,
    from: params.weekStart,
    to: params.weekEnd,
    today: params.todayYmd,
  });
  const weekActs = params.activities.filter(
    (a) => a && a.date >= params.weekStart && a.date <= params.weekEnd
  );
  const weekStrengths = params.strengthActivities.filter(
    (s) => s && s.date >= params.weekStart && s.date <= params.weekEnd
  );
  const planned = cal.plannedEntries.filter((p) => p.status !== 'skipped');
  const completedPlannedCount = planned.filter((p) => p.status === 'completed').length;
  const totalPlannedCount = planned.length;
  const durationSec = weekActs.reduce((s, a) => s + (a.movingSec || 0), 0);
  const totalTss = Math.round(weekActs.reduce((s, a) => s + (a.tss || 0), 0));
  const totalKj = Math.round(weekActs.reduce((s, a) => s + (a.workKj || 0), 0));
  const distanceKm = Math.round(weekActs.reduce((s, a) => s + (a.distanceKm || 0), 0) * 10) / 10;
  const elevationM = Math.round(weekActs.reduce((s, a) => s + (a.elevationM || 0), 0));
  const sum = cal.weekSummaries[0];

  const zoneSeconds: Record<Zone, number> = {
    Z1: 0,
    Z2: 0,
    Z3: 0,
    Z4: 0,
    Z5: 0,
    Z6: 0,
    Z7: 0,
  };
  for (const a of weekActs) {
    if (a.zoneSeconds) {
      zoneSeconds.Z1 += a.zoneSeconds.Z1 || 0;
      zoneSeconds.Z2 += a.zoneSeconds.Z2 || 0;
      zoneSeconds.Z3 += a.zoneSeconds.Z3 || 0;
      zoneSeconds.Z4 += a.zoneSeconds.Z4 || 0;
      zoneSeconds.Z5 += a.zoneSeconds.Z5 || 0;
      zoneSeconds.Z6 += a.zoneSeconds.Z6 || 0;
      zoneSeconds.Z7 += a.zoneSeconds.Z7 || 0;
    } else {
      const sec = a.movingSec || 0;
      if (a.intensityFactor >= 0.9) {
        zoneSeconds.Z1 += sec * 0.15;
        zoneSeconds.Z2 += sec * 0.25;
        zoneSeconds.Z3 += sec * 0.15;
        zoneSeconds.Z4 += sec * 0.20;
        zoneSeconds.Z5 += sec * 0.18;
        zoneSeconds.Z6 += sec * 0.07;
      } else if (a.intensityFactor >= 0.78) {
        zoneSeconds.Z1 += sec * 0.15;
        zoneSeconds.Z2 += sec * 0.40;
        zoneSeconds.Z3 += sec * 0.23;
        zoneSeconds.Z4 += sec * 0.15;
        zoneSeconds.Z5 += sec * 0.06;
        zoneSeconds.Z6 += sec * 0.01;
      } else if (a.intensityFactor >= 0.65) {
        zoneSeconds.Z1 += sec * 0.20;
        zoneSeconds.Z2 += sec * 0.65;
        zoneSeconds.Z3 += sec * 0.13;
        zoneSeconds.Z4 += sec * 0.02;
      } else {
        zoneSeconds.Z1 += sec * 0.40;
        zoneSeconds.Z2 += sec * 0.55;
        zoneSeconds.Z3 += sec * 0.05;
      }
    }
  }
  (Object.keys(zoneSeconds) as Zone[]).forEach((z) => {
    zoneSeconds[z] = Math.round(zoneSeconds[z]);
  });
  const lowSec = zoneSeconds.Z1 + zoneSeconds.Z2;
  const thresholdSec = zoneSeconds.Z3 + zoneSeconds.Z4;
  const highSec = zoneSeconds.Z5 + zoneSeconds.Z6 + zoneSeconds.Z7;
  const baseSplit = sum?.strainSplit || { lowPct: 0, thresholdPct: 0, highPct: 0 };

  return {
    cal,
    weekActs,
    weekStrengths,
    ridesCount: weekActs.length,
    strengthCount: weekStrengths.length,
    durationSec,
    totalTss,
    totalKj,
    distanceKm,
    elevationM,
    completedPlannedCount,
    totalPlannedCount,
    strainSplit: {
      ...baseSplit,
      lowSec,
      thresholdSec,
      highSec,
    },
    zoneSeconds,
  };
}

/**
 * Determine the latest pushable weekly report for the Dashboard banner.
 * - Default: most recently completed full natural week (`prevWeekKey`).
 * - Exception: Sunday >= 20:00 CST with >=1 logged training session -> pushes `currentWeekKey`.
 * - Only visible (`shouldShow: true`) when week has actual training AND not dismissed.
 */
export function resolveLatestPushableWeek(params: {
  nowMs?: number;
  profile: AthleteProfile;
  activities: ActivityRecord[];
  strengthActivities?: StrengthActivityRecord[];
  activePlan?: TrainingPlan | null;
  scheduledWorkouts?: ScheduledWorkoutItem[];
  nutritionGoal?: NutritionGoal;
  customDeficitKcal?: number | null;
  dynamicDeficitProtectQuality?: boolean;
  dismissedWeeklyReportWeeks?: string[];
}): WeeklyReportBannerInfo | null {
  const { todayYmd, hour, dow } = getCstDateAndHour(params.nowMs);
  const currentWeekKey = getIsoWeekKey(todayYmd);
  const prevWeekKey = shiftIsoWeekKey(currentWeekKey, -1);
  const dismissedSet = new Set(params.dismissedWeeklyReportWeeks || []);
  const strengthActivities = params.strengthActivities || [];
  const scheduledWorkouts = params.scheduledWorkouts || [];
  const nutritionGoal = params.nutritionGoal || 'maintain';

  const makeBanner = (weekKey: string): WeeklyReportBannerInfo => {
    const { weekStart, weekEnd } = getIsoWeekBounds(weekKey);
    const stats = summarizeWeekMetrics({
      profile: params.profile,
      activities: params.activities,
      strengthActivities,
      activePlan: params.activePlan || null,
      scheduledWorkouts,
      nutritionGoal,
      customDeficitKcal: params.customDeficitKcal,
      dynamicDeficitProtectQuality: params.dynamicDeficitProtectQuality,
      weekStart,
      weekEnd,
      todayYmd,
    });
    const labels = formatWeekLabel(weekStart, weekEnd);
    const hasTraining =
      stats.ridesCount > 0 || stats.strengthCount > 0 || stats.completedPlannedCount > 0;
    const dismissed = dismissedSet.has(weekKey);
    return {
      weekKey,
      weekStart,
      weekEnd,
      labelZh: labels.labelZh,
      labelEn: labels.labelEn,
      ridesCount: stats.ridesCount,
      strengthCount: stats.strengthCount,
      durationSec: stats.durationSec,
      totalTss: stats.totalTss,
      totalKj: stats.totalKj,
      completedPlannedCount: stats.completedPlannedCount,
      totalPlannedCount: stats.totalPlannedCount,
      dismissed,
      shouldShow: hasTraining && !dismissed,
    };
  };

  if (dow === 0 && hour >= 20) {
    const curBanner = makeBanner(currentWeekKey);
    if (curBanner.ridesCount > 0 || curBanner.strengthCount > 0 || curBanner.completedPlannedCount > 0) {
      return curBanner;
    }
  }

  return makeBanner(prevWeekKey);
}

const DIM_LABELS_EN: Record<HexagonDimensionKey, string> = {
  sprint: 'Sprint',
  anaerobic: 'Anaerobic',
  vo2max: 'VO2max',
  threshold: 'Threshold',
  durability: 'Durability',
  climbing: 'Climbing',
};

const DIM_LABELS_ZH: Record<HexagonDimensionKey, string> = {
  sprint: '冲刺爆发',
  anaerobic: '无氧能力',
  vo2max: '最大摄氧',
  threshold: '乳酸阈值',
  durability: '有氧耐久',
  climbing: '爬坡能力',
};

export function buildWeeklyReviewPayload(params: {
  nowMs?: number;
  weekKey?: string;
  profile: AthleteProfile;
  activities: ActivityRecord[];
  strengthActivities?: StrengthActivityRecord[];
  activePlan?: TrainingPlan | null;
  scheduledWorkouts?: ScheduledWorkoutItem[];
  nutritionGoal?: NutritionGoal;
  customDeficitKcal?: number | null;
  dynamicDeficitProtectQuality?: boolean;
  nutritionLogs?: Record<string, MealLogEntry[]>;
}): WeeklyReviewPayload {
  const { todayYmd } = getCstDateAndHour(params.nowMs);
  const currentWeekKey = getIsoWeekKey(todayYmd);
  const resolvedKey = params.weekKey && /^\d{4}-W\d{2}$/.test(params.weekKey)
    ? params.weekKey
    : shiftIsoWeekKey(currentWeekKey, -1);
  const { weekKey, weekStart, weekEnd } = getIsoWeekBounds(resolvedKey);
  const prevWeekKey = shiftIsoWeekKey(weekKey, -1);
  const nextWeekKey = shiftIsoWeekKey(weekKey, 1);
  const prevBounds = getIsoWeekBounds(prevWeekKey);
  const nextBounds = getIsoWeekBounds(nextWeekKey);

  const strengthActivities = params.strengthActivities || [];
  const scheduledWorkouts = params.scheduledWorkouts || [];
  const nutritionGoal = params.nutritionGoal || 'maintain';
  const nutritionLogs = params.nutritionLogs || {};

  const cur = summarizeWeekMetrics({
    profile: params.profile,
    activities: params.activities,
    strengthActivities,
    activePlan: params.activePlan || null,
    scheduledWorkouts,
    nutritionGoal,
    customDeficitKcal: params.customDeficitKcal,
    dynamicDeficitProtectQuality: params.dynamicDeficitProtectQuality,
    weekStart,
    weekEnd,
    todayYmd,
  });

  const prev = summarizeWeekMetrics({
    profile: params.profile,
    activities: params.activities,
    strengthActivities,
    activePlan: params.activePlan || null,
    scheduledWorkouts,
    nutritionGoal,
    customDeficitKcal: params.customDeficitKcal,
    dynamicDeficitProtectQuality: params.dynamicDeficitProtectQuality,
    weekStart: prevBounds.weekStart,
    weekEnd: prevBounds.weekEnd,
    todayYmd,
  });

  const nextCal = buildCalendarRangePayload({
    profile: params.profile,
    activities: params.activities,
    strengthActivities,
    activePlan: params.activePlan || null,
    scheduledWorkouts,
    nutritionGoal,
    customDeficitKcal: params.customDeficitKcal,
    dynamicDeficitProtectQuality: params.dynamicDeficitProtectQuality,
    from: nextBounds.weekStart,
    to: nextBounds.weekEnd,
    today: todayYmd,
  });
  const nextWeekPlanned = nextCal.plannedEntries.filter((p) => p.status !== 'skipped');

  // Peak highlights (highest NP, longest ride, highest TSS, plus 90d CP bests)
  let maxNpWatts: number | null = null;
  let maxNpRideName: string | null = null;
  let longestRide: ActivityRecord | null = null;
  let highestTssRide: ActivityRecord | null = null;
  for (const r of cur.weekActs) {
    const np = Math.round(r.npWatts || r.avgWatts || 0);
    if (np > 0 && (maxNpWatts === null || np > maxNpWatts)) {
      maxNpWatts = np;
      maxNpRideName = r.name;
    }
    if (!longestRide || (r.movingSec || 0) > (longestRide.movingSec || 0)) {
      longestRide = r;
    }
    if (!highestTssRide || (r.tss || 0) > (highestTssRide.tss || 0)) {
      highestTssRide = r;
    }
  }

  const peakHighlights: WeeklyReviewPayload['peakHighlights'] = [];
  if (maxNpWatts && maxNpRideName) {
    peakHighlights.push({
      labelZh: '本周最高 NP',
      labelEn: 'Peak NP',
      valueText: `${maxNpWatts}W`,
      rideName: maxNpRideName,
    });
  }
  if (longestRide && longestRide.movingSec > 0) {
    peakHighlights.push({
      labelZh: '最长单场',
      labelEn: 'Longest Ride',
      valueText: `${(longestRide.movingSec / 3600).toFixed(1)}h · ${Math.round(longestRide.distanceKm)}km`,
      rideName: longestRide.name,
    });
  }
  if (highestTssRide && highestTssRide.tss > 0) {
    peakHighlights.push({
      labelZh: '最高单场负荷',
      labelEn: 'Biggest TSS',
      valueText: `${Math.round(highestTssRide.tss)} TSS`,
      rideName: highestTssRide.name,
    });
  }

  // Scan CP windows vs prior 90 days
  const cp90Start = addDaysYmd(weekStart, -90);
  const prior90 = params.activities.filter(
    (a) => a && a.date >= cp90Start && a.date < weekStart
  );
  const cpCheckBands: Array<{ key: string; zh: string; en: string }> = [
    { key: '300', zh: '5m 功率破近 90 天新高', en: '5m 90d Best' },
    { key: '1200', zh: '20m 功率破近 90 天新高', en: '20m 90d Best' },
    { key: '60', zh: '1m 功率破近 90 天新高', en: '1m 90d Best' },
  ];
  for (const band of cpCheckBands) {
    let weekBest = 0;
    let weekBestRide = '';
    for (const r of cur.weekActs) {
      const w = Number(r.cpWindows?.[band.key]?.watts || 0);
      if (w > weekBest) {
        weekBest = Math.round(w);
        weekBestRide = r.name;
      }
    }
    if (weekBest <= 0) continue;
    let priorBest = 0;
    for (const r of prior90) {
      const w = Number(r.cpWindows?.[band.key]?.watts || 0);
      if (w > priorBest) priorBest = Math.round(w);
    }
    if (priorBest > 0 && weekBest > priorBest) {
      peakHighlights.unshift({
        labelZh: band.zh,
        labelEn: band.en,
        valueText: `${weekBest}W (+${weekBest - priorBest}W)`,
        rideName: weekBestRide,
      });
    }
  }

  // Nutrition & feel summary across the 7 days
  let loggedDays = 0;
  let sumKcal = 0;
  let sumCarbG = 0;
  let sumProteinG = 0;
  let sumTargetKcal = 0;
  for (let i = 0; i < 7; i++) {
    const d = addDaysYmd(weekStart, i);
    const meals = (nutritionLogs[d] || []).filter(Boolean);
    if (meals.length > 0) {
      loggedDays++;
      sumKcal += meals.reduce((s, m) => s + (m.totalKcal || 0), 0);
      sumCarbG += meals.reduce((s, m) => s + (m.carbG || 0), 0);
      sumProteinG += meals.reduce((s, m) => s + (m.proteinG || 0), 0);
      if (cur.cal.nutritionByDate[d]) {
        sumTargetKcal += cur.cal.nutritionByDate[d].kcal;
      }
    }
  }
  const feelActs = cur.weekActs.filter((a) => Boolean(a.subjectiveFeel));
  const soreCount = feelActs.filter((a) => a.subjectiveFeel === 'heavy').length;
  const easyCount = feelActs.filter((a) => a.subjectiveFeel === 'fresh').length;

  // Recovery/load diagnosis
  const recovery = computeRecoveryCapacityProfile(params.activities, weekEnd, params.profile.ftp);
  const ctl = recovery.load.hasEnoughLoadHistory ? recovery.load.ctl : null;
  const atl = recovery.load.hasEnoughLoadHistory ? recovery.load.atl : null;
  const tsb = recovery.load.hasEnoughLoadHistory ? recovery.load.tsb : null;
  const tssDeltaPct = pctDelta(cur.totalTss, prev.totalTss);
  const durationDeltaPct = pctDelta(cur.durationSec, prev.durationSec);
  const qualityCount = cur.weekActs.filter((a) => a.countsAsQuality).length;

  let focusSummaryZh = '';
  let focusSummaryEn = '';
  if (cur.ridesCount === 0 && cur.strengthCount === 0) {
    focusSummaryZh = '本周暂无骑行或力量记录，可从一节 45–60 分钟 Z2 有氧轻松重启节奏。';
    focusSummaryEn = 'No rides or strength logged this week. Restart gently with a 45–60m Z2 spin.';
  } else {
    const hrs = (cur.durationSec / 3600).toFixed(1);
    const loadPartZh =
      tssDeltaPct !== null
        ? `较上周${tssDeltaPct >= 0 ? `升 ${tssDeltaPct}%` : `降 ${Math.abs(tssDeltaPct)}%`}`
        : '建立本周负荷基线';
    const loadPartEn =
      tssDeltaPct !== null
        ? `${tssDeltaPct >= 0 ? `+${tssDeltaPct}%` : `${tssDeltaPct}%`} vs last week`
        : 'establishing weekly baseline';
    const planPartZh =
      cur.totalPlannedCount > 0
        ? `，已排课表完成 ${cur.completedPlannedCount}/${cur.totalPlannedCount}`
        : '';
    const planPartEn =
      cur.totalPlannedCount > 0
        ? `, completing ${cur.completedPlannedCount}/${cur.totalPlannedCount} planned sessions`
        : '';
    focusSummaryZh = `本周完成 ${cur.ridesCount} 场骑行（${hrs}h · ${cur.totalTss} TSS，${loadPartZh}）${planPartZh}，含 ${qualityCount} 次质量刺激。${
      tsb !== null && tsb <= -15
        ? `期末 TSB ${tsb} 偏低，疲劳积累明显。`
        : tsb !== null && tsb >= 8
          ? `期末 TSB +${tsb}，体能状态清爽。`
          : cur.strainSplit.lowPct >= 65
            ? '低强度有氧占比扎实，执行纪律到位。'
            : ''
    }`;
    focusSummaryEn = `Logged ${cur.ridesCount} rides (${hrs}h · ${cur.totalTss} TSS, ${loadPartEn})${planPartEn} with ${qualityCount} quality session${qualityCount === 1 ? '' : 's'}.${
      tsb !== null && tsb <= -15
        ? ` Ending TSB ${tsb} signals elevated fatigue.`
        : tsb !== null && tsb >= 8
          ? ` Ending TSB +${tsb} leaves you fresh.`
          : ''
    }`;
  }

  let nextWeekFocusZh = '';
  let nextWeekFocusEn = '';
  if (tsb !== null && tsb <= -18) {
    nextWeekFocusZh = `下周建议安排恢复/减量周（总负荷下调 20–30%），保留 1 次短激活即可，重点补足睡眠与碳水。`;
    nextWeekFocusEn = `Take a recovery/deload week next (cut volume 20–30%) with at most 1 short opener; prioritize sleep and carbs.`;
  } else if (tssDeltaPct !== null && tssDeltaPct >= 25 && cur.totalTss >= 280) {
    nextWeekFocusZh = `本周负荷跃升 +${tssDeltaPct}%，下周稳住当前时长（增幅 ≤10%），两次质量课间隔 ≥48 小时。`;
    nextWeekFocusEn = `Load jumped +${tssDeltaPct}% this week — hold steady next week (≤10% rise) with ≥48h between quality sessions.`;
  } else if (nextWeekPlanned.length > 0) {
    const nextTitles = nextWeekPlanned
      .slice(0, 2)
      .map((p) => p.title)
      .join('、');
    nextWeekFocusZh = `下周已排 ${nextWeekPlanned.length} 节课表（含「${nextTitles}」），保持每周 ≤2 次质量课并按时长补足车上碳水。`;
    nextWeekFocusEn = `${nextWeekPlanned.length} workout${nextWeekPlanned.length === 1 ? '' : 's'} queued next week (${nextWeekPlanned.slice(0, 2).map((p) => p.title).join(', ')}); cap hard days at 2 and fuel longer sessions.`;
  } else {
    nextWeekFocusZh = `下周暂未排课，建议安排 2 次针对短板的质量刺激（间隔 ≥48h）+ 1 次周末稳态 Z2 长骑。`;
    nextWeekFocusEn = `No rides scheduled next week yet — queue 2 limiter-targeted quality days (≥48h apart) plus 1 steady weekend Z2 ride.`;
  }

  const labels = formatWeekLabel(weekStart, weekEnd);
  return {
    weekKey,
    weekStart,
    weekEnd,
    labelZh: labels.labelZh,
    labelEn: labels.labelEn,
    prevWeekKey,
    nextWeekKey,
    canGoNext: weekKey < currentWeekKey,
    isCurrentWeek: weekKey === currentWeekKey,
    ridesCount: cur.ridesCount,
    prevRidesCount: prev.ridesCount,
    durationSec: cur.durationSec,
    prevDurationSec: prev.durationSec,
    durationDeltaPct,
    totalTss: cur.totalTss,
    prevTss: prev.totalTss,
    tssDeltaPct,
    totalKj: cur.totalKj,
    prevKj: prev.totalKj,
    distanceKm: cur.distanceKm,
    elevationM: cur.elevationM,
    completedPlannedCount: cur.completedPlannedCount,
    totalPlannedCount: cur.totalPlannedCount,
    strengthCount: cur.strengthCount,
    maxNpWatts,
    maxNpRideName,
    zoneDistribution: cur.strainSplit,
    zoneSeconds: cur.zoneSeconds,
    peakHighlights: peakHighlights.slice(0, 4),
    nutritionSummary: {
      loggedDays,
      avgKcal: loggedDays > 0 ? Math.round(sumKcal / loggedDays) : null,
      avgCarbG: loggedDays > 0 ? Math.round(sumCarbG / loggedDays) : null,
      avgProteinG: loggedDays > 0 ? Math.round(sumProteinG / loggedDays) : null,
      avgTargetKcal: loggedDays > 0 && sumTargetKcal > 0 ? Math.round(sumTargetKcal / loggedDays) : null,
      feelCount: feelActs.length,
      soreCount,
      easyCount,
    },
    focusSummaryZh,
    focusSummaryEn,
    nextWeekFocusZh,
    nextWeekFocusEn,
    nextWeekPlannedCount: nextWeekPlanned.length,
    ctl,
    atl,
    tsb,
  };
}

export function buildDailyReviewPayload(params: {
  nowMs?: number;
  dateYmd?: string;
  profile: AthleteProfile;
  activities: ActivityRecord[];
  strengthActivities?: StrengthActivityRecord[];
  activePlan?: TrainingPlan | null;
  scheduledWorkouts?: ScheduledWorkoutItem[];
  nutritionGoal?: NutritionGoal;
  customDeficitKcal?: number | null;
  dynamicDeficitProtectQuality?: boolean;
  nutritionLogs?: Record<string, MealLogEntry[]>;
}): DailyReviewPayload {
  const { todayYmd } = getCstDateAndHour(params.nowMs);
  const strengthActivities = params.strengthActivities || [];
  const scheduledWorkouts = params.scheduledWorkouts || [];
  const nutritionGoal = params.nutritionGoal || 'maintain';
  const nutritionLogs = params.nutritionLogs || {};

  // Default to today if active today, else most recent ride/strength day within 14 days, else today
  let date = params.dateYmd && /^\d{4}-\d{2}-\d{2}$/.test(params.dateYmd) ? params.dateYmd : '';
  if (!date) {
    const hasToday =
      params.activities.some((a) => a && a.date === todayYmd) ||
      strengthActivities.some((s) => s && s.date === todayYmd) ||
      (nutritionLogs[todayYmd]?.length || 0) > 0;
    if (hasToday) {
      date = todayYmd;
    } else {
      const cutoff = addDaysYmd(todayYmd, -14);
      const latestAct = [...params.activities]
        .filter((a) => a && a.date <= todayYmd && a.date >= cutoff)
        .sort((a, b) => b.date.localeCompare(a.date))[0];
      date = latestAct?.date || todayYmd;
    }
  }

  const cal = buildCalendarRangePayload({
    profile: params.profile,
    activities: params.activities,
    strengthActivities,
    activePlan: params.activePlan || null,
    scheduledWorkouts,
    nutritionGoal,
    customDeficitKcal: params.customDeficitKcal,
    dynamicDeficitProtectQuality: params.dynamicDeficitProtectQuality,
    from: date,
    to: date,
    today: todayYmd,
  });

  const dayActs = params.activities
    .filter((a) => a && a.date === date)
    .sort((a, b) => (b.startEpochSec || 0) - (a.startEpochSec || 0));
  const dayStrengths = strengthActivities.filter((s) => s && s.date === date);
  const dayMeals = (nutritionLogs[date] || []).filter(Boolean);

  const budget = calculateGoalAwareDailyBudget({
    date,
    weightKg: params.profile.weightKg,
    gender: params.profile.gender,
    goal: nutritionGoal,
    customDeltaKcal: params.customDeficitKcal ?? null,
    dynamicDeficitProtectQuality: params.dynamicDeficitProtectQuality !== false,
    hasStrengthToday: dayStrengths.length > 0,
    strengthFocus: dayStrengths[0]?.focus,
    dayActivities: dayActs,
    plannedDay: null,
  });

  const consumedKcal = Math.round(dayMeals.reduce((s, m) => s + (m.totalKcal || 0), 0));
  const consumedCarbG = Math.round(dayMeals.reduce((s, m) => s + (m.carbG || 0), 0));
  const consumedProteinG = Math.round(dayMeals.reduce((s, m) => s + (m.proteinG || 0), 0));
  const consumedFatG = Math.round(dayMeals.reduce((s, m) => s + (m.fatG || 0), 0));

  const planned = cal.plannedEntries.filter((p) => p.status !== 'skipped');
  const completedPlannedCount = planned.filter((p) => p.status === 'completed').length;
  const totalPlannedCount = planned.length;

  const totalTss = Math.round(dayActs.reduce((s, a) => s + (a.tss || 0), 0));
  let headlineZh = '';
  let headlineEn = '';
  if (dayActs.length > 0) {
    const mins = Math.round(dayActs.reduce((s, a) => s + (a.movingSec || 0), 0) / 60);
    headlineZh = `当日完成 ${dayActs.length} 场骑行（${mins}m · ${totalTss} TSS）${
      dayStrengths.length > 0 ? ` + ${dayStrengths.length} 次力量` : ''
    }`;
    headlineEn = `${dayActs.length} ride${dayActs.length === 1 ? '' : 's'} (${mins}m · ${totalTss} TSS)${
      dayStrengths.length > 0 ? ` + ${dayStrengths.length} strength` : ''
    }`;
  } else if (dayStrengths.length > 0) {
    headlineZh = `力量训练日 · ${dayStrengths.map((s) => `${s.name} ${s.durationMin}m`).join(' / ')}`;
    headlineEn = `Strength day · ${dayStrengths.map((s) => `${s.name} ${s.durationMin}m`).join(' / ')}`;
  } else {
    headlineZh = '休息 / 未记录训练日';
    headlineEn = 'Rest / no training logged';
  }

  return {
    date,
    today: todayYmd,
    canGoNext: date < todayYmd,
    rides: dayActs.map((a) => ({
      id: a.id,
      date: a.date,
      name: a.name,
      movingSec: a.movingSec || 0,
      distanceKm: a.distanceKm || 0,
      elevationM: a.elevationM || 0,
      avgWatts: Math.round(a.avgWatts || 0),
      npWatts: Math.round(a.npWatts || a.avgWatts || 0),
      intensityFactor: Number(a.intensityFactor || 0),
      tss: Math.round(a.tss || 0),
      workKj: Math.round(a.workKj || 0),
      avgHr: a.avgHr ?? null,
      rpe: a.rpe ?? null,
      feel: a.subjectiveFeel ?? null,
      countsAsQuality: Boolean(a.countsAsQuality),
      aiReviewSummary: a.aiReview?.summary || null,
    })),
    plannedEntries: planned.map((p) => ({
      id: p.id,
      title: p.title,
      durationSec: p.durationSec,
      estimatedTss: p.estimatedTss,
      status: p.status,
      sourceLabel: p.sourceLabel,
    })),
    completedPlannedCount,
    totalPlannedCount,
    strengthActivities: dayStrengths,
    nutrition: {
      targetKcal: budget.targetKcal,
      consumedKcal,
      targetCarbG: budget.carbTargetG,
      consumedCarbG,
      targetProteinG: budget.proteinTargetG,
      consumedProteinG,
      targetFatG: budget.fatTargetG,
      consumedFatG,
      mealsCount: dayMeals.length,
      goal: nutritionGoal,
    },
    headlineZh,
    headlineEn,
  };
}

export function buildMonthlyReviewPayload(params: {
  nowMs?: number;
  monthKey?: string;
  profile: AthleteProfile;
  activities: ActivityRecord[];
  strengthActivities?: StrengthActivityRecord[];
  activePlan?: TrainingPlan | null;
  scheduledWorkouts?: ScheduledWorkoutItem[];
  nutritionGoal?: NutritionGoal;
  customDeficitKcal?: number | null;
  dynamicDeficitProtectQuality?: boolean;
}): MonthlyReviewPayload {
  const { todayYmd } = getCstDateAndHour(params.nowMs);
  const currentMonthKey = getMonthKey(todayYmd);
  const { monthKey, monthStart, monthEnd } = getMonthBounds(params.monthKey || currentMonthKey);
  const prevMonthKey = shiftMonthKey(monthKey, -1);
  const nextMonthKey = shiftMonthKey(monthKey, 1);
  const strengthActivities = params.strengthActivities || [];
  const scheduledWorkouts = params.scheduledWorkouts || [];
  const nutritionGoal = params.nutritionGoal || 'maintain';

  const cal = buildCalendarRangePayload({
    profile: params.profile,
    activities: params.activities,
    strengthActivities,
    activePlan: params.activePlan || null,
    scheduledWorkouts,
    nutritionGoal,
    customDeficitKcal: params.customDeficitKcal,
    dynamicDeficitProtectQuality: params.dynamicDeficitProtectQuality,
    from: monthStart,
    to: monthEnd,
    today: todayYmd,
  });

  const monthActs = params.activities.filter(
    (a) => a && a.date >= monthStart && a.date <= monthEnd
  );
  const monthStrengths = strengthActivities.filter(
    (s) => s && s.date >= monthStart && s.date <= monthEnd
  );
  const activeDaySet = new Set<string>([
    ...monthActs.map((a) => a.date),
    ...monthStrengths.map((s) => s.date),
  ]);
  const planned = cal.plannedEntries.filter((p) => p.status !== 'skipped');
  const completedPlannedCount = planned.filter((p) => p.status === 'completed').length;
  const totalPlannedCount = planned.length;

  const durationSec = monthActs.reduce((s, a) => s + (a.movingSec || 0), 0);
  const distanceKm = Math.round(monthActs.reduce((s, a) => s + (a.distanceKm || 0), 0) * 10) / 10;
  const elevationM = Math.round(monthActs.reduce((s, a) => s + (a.elevationM || 0), 0));
  const totalTss = Math.round(monthActs.reduce((s, a) => s + (a.tss || 0), 0));
  const totalKj = Math.round(monthActs.reduce((s, a) => s + (a.workKj || 0), 0));

  // Before/after comparison anchored at monthEnd (capped at today)
  const anchorMs = Date.parse(`${(monthEnd < todayYmd ? monthEnd : todayYmd)}T12:00:00Z`);
  const cmp = buildProgressCompareReport({
    activities: params.activities,
    currentFtp: params.profile.ftp,
    weightKg: params.profile.weightKg,
    preset: '1m_vs_prev1m',
    nowMs: anchorMs,
  });

  // 6D Hexagon snapshot up to monthEnd
  const actsUpToMonth = params.activities.filter((a) => a && a.date <= monthEnd);
  const isPro = params.profile.membership === 'pro' || params.profile.membership === 'pro_race';
  const hex = buildHexagonReport({
    profile: params.profile,
    activities: actsUpToMonth,
    cohort: { gender: params.profile.gender, weightBand: 'ALL', ageGroup: 'ALL', province: '全国' },
    empiricalPool: [],
    isPro,
  });
  const dims = [...hex.dimensions].sort((a, b) => a.percentile - b.percentile);
  const weakest = dims[0] || null;
  const topDims = [...hex.dimensions]
    .sort((a, b) => b.percentile - a.percentile)
    .slice(0, 2)
    .map((d) => ({
      key: d.key,
      labelZh: DIM_LABELS_ZH[d.key],
      labelEn: DIM_LABELS_EN[d.key],
      percentile: d.percentile,
    }));

  const year = Number(monthKey.slice(0, 4));
  const monthNum = Number(monthKey.slice(5, 7));
  const labelZh = `${year} 年 ${monthNum} 月`;
  const labelEn = new Date(Date.UTC(year, monthNum - 1, 15)).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  });

  const hours = (durationSec / 3600).toFixed(1);
  const deltaTextZh =
    cmp.eFtpDeltaWatts !== null
      ? `eFTP ${cmp.eFtpDeltaWatts >= 0 ? `+${cmp.eFtpDeltaWatts}` : cmp.eFtpDeltaWatts}W`
      : '';
  const summaryZh =
    monthActs.length === 0 && monthStrengths.length === 0
      ? `${labelZh}暂无骑行或力量记录。`
      : `${labelZh}共活跃 ${activeDaySet.size} 天（${hours}h · ${Math.round(distanceKm)}km · ${totalTss} TSS）${
          deltaTextZh ? `，较上月${deltaTextZh}` : ''
        }${weakest ? `；当前最值得优先突破的维度为「${DIM_LABELS_ZH[weakest.key]}」。` : '。'}`;
  const summaryEn =
    monthActs.length === 0 && monthStrengths.length === 0
      ? `No rides or strength logged in ${labelEn}.`
      : `${activeDaySet.size} active day${activeDaySet.size === 1 ? '' : 's'} (${hours}h · ${Math.round(distanceKm)}km · ${totalTss} TSS)${
          cmp.eFtpDeltaWatts !== null
            ? `, eFTP ${cmp.eFtpDeltaWatts >= 0 ? `+${cmp.eFtpDeltaWatts}` : cmp.eFtpDeltaWatts}W vs prior month`
            : ''
        }${weakest ? `. Top limiter: ${DIM_LABELS_EN[weakest.key]}.` : '.'}`;

  return {
    monthKey,
    monthStart,
    monthEnd,
    labelZh,
    labelEn,
    prevMonthKey,
    nextMonthKey,
    canGoNext: monthKey < currentMonthKey,
    activeDays: activeDaySet.size,
    ridesCount: monthActs.length,
    strengthCount: monthStrengths.length,
    durationSec,
    distanceKm,
    elevationM,
    totalTss,
    totalKj,
    completedPlannedCount,
    totalPlannedCount,
    comparison: {
      baselineLabelZh: '较上月 30 天',
      baselineLabelEn: 'vs prior 30d',
      recentEFtp: cmp.recentEFtp,
      baselineEFtp: cmp.baselineEFtp,
      eFtpDeltaWatts: cmp.eFtpDeltaWatts,
      recentEf: cmp.recentEf,
      baselineEf: cmp.baselineEf,
      efDeltaPct: cmp.efDeltaPct,
      improvedDims: topDims,
      weakestDimKey: weakest?.key || null,
      weakestDimLabelZh: weakest ? DIM_LABELS_ZH[weakest.key] : null,
      weakestDimLabelEn: weakest ? DIM_LABELS_EN[weakest.key] : null,
      weakestDimPercentile: weakest ? weakest.percentile : null,
    },
    summaryZh,
    summaryEn,
  };
}
