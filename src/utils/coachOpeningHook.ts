/**
 * Zero-cost deterministic proactive opening hook & personal recovery-capacity calibration engine.
 * Pure TypeScript — runs instantly on client mount ($0 LLM cost) and is shared with the backend
 * AI Coach so fatigue/recovery advice always calibrates to THIS rider's chronic fitness & absorption level.
 */
import type {
  ActivityRecord,
  AthleteProfile,
  CoachBrainState,
  CoachPendingFollowUp,
  DailyNutritionDashboard,
  ScheduledWorkoutItem,
  TrainingPlan,
  WellnessSnapshot,
} from '../types.ts';
import { formatDuration } from '../types.ts';
import { detectRideExecutionWins } from './rideWinsEngine.ts';

export type CoachHookCase = 'recent_ride' | 'rest_day' | 'not_synced';

export interface CoachOpeningChip {
  id: string;
  label: string;
  action: 'send' | 'focus_meal' | 'navigate_connections';
  prompt?: string;
  mealHint?: string;
}

export type RecoveryCapacityTier = 'high' | 'moderate' | 'building' | 'limited_history';

export type CalibratedReadinessZone =
  | 'fresh'
  | 'neutral'
  | 'optimal_load'
  | 'high_fatigue'
  | 'unknown';

export interface TrainingLoadMetrics {
  ctl: number; // 42-day exponential moving average TSS (180d warmup)
  atl: number; // 7-day exponential moving average TSS
  tsb: number; // Start-of-day Form (CTL_prev - ATL_prev)
  formPct: number | null; // TSB / CTL * 100 (Intervals.icu Form% standard)
  acwr: number | null; // Acute:Chronic Workload Ratio (ATL / CTL)
  yesterdayTss: number;
  tss3d: number;
  tss7d: number;
  hasEnoughLoadHistory: boolean;
}

export interface RecoveryCapacityProfile {
  load: TrainingLoadMetrics;
  recoveryTier: RecoveryCapacityTier;
  readinessZone: CalibratedReadinessZone;
  /** Personal 90-day volume baselines */
  activeDays90d: number;
  avgWeeklyHours90d: number;
  avgWeeklyTss90d: number;
  longestRideMin90d: number;
  p75LongRideMin90d: number;
  /** Today's short-term load expressed as ratio to THIS rider's own 90d average */
  tss3dRatio: number | null; // e.g. 0.78 means 3d TSS is 78% of their usual 3-day norm
  tss7dRatio: number | null;
  /** Rider's own 90-day historical TSB working trough */
  personalTsbP15: number | null;
  personalTsbMin: number | null;
  /** Empirical proof of how this rider absorbs next-day aerobic riding after a quality/hard day */
  postQualityEnduranceCount90d: number;
  postQualityEnduranceAvgMin90d: number;
  postQualityEnduranceMaxMin90d: number;
  /** Steady-state long-ride decoupling average (lower = stronger aerobic durability & faster recovery) */
  avgSteadyDecoupling90d: number | null;
  /** True when a planned Z2 endurance ride tomorrow fits this rider's fitness & recovery envelope */
  z2EnduranceNextDaySafe: boolean;
}

export interface CoachOpeningHook {
  hookCase: CoachHookCase;
  eyebrow: string;
  message: string;
  chips: [CoachOpeningChip, CoachOpeningChip, CoachOpeningChip];
  load: TrainingLoadMetrics;
  recovery: RecoveryCapacityProfile;
  latestRide: ActivityRecord | null;
}

function parseYmdUtcMs(ymd: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(ymd || '');
  if (!m) return NaN;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function formatYmdUtcMs(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function diffDaysYmd(laterYmd: string, earlierYmd: string): number {
  const a = parseYmdUtcMs(laterYmd);
  const b = parseYmdUtcMs(earlierYmd);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 999;
  return Math.round((a - b) / 86_400_000);
}

function estimateActivityTss(a: ActivityRecord, ftp: number): number {
  if (typeof a.tss === 'number' && Number.isFinite(a.tss) && a.tss > 0) {
    return a.tss;
  }
  const safeFtp = Math.max(80, ftp || 200);
  if (a.movingSec > 0 && a.npWatts > 0) {
    const intensity = a.npWatts / safeFtp;
    return ((a.movingSec * a.npWatts * intensity) / (safeFtp * 3600)) * 100;
  }
  if (a.movingSec > 0) {
    return (a.movingSec / 3600) * 42;
  }
  return 0;
}

function percentileAsc(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const idx = (sorted.length - 1) * Math.max(0, Math.min(1, q));
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

/**
 * Computes Banister-style CTL (42d), ATL (7d), Form (TSB), Form% (TSB/CTL), and ACWR (ATL/CTL)
 * using a 180-day EMA warmup so CTL closely matches Intervals.icu steady-state values.
 */
export function computeTrainingLoadMetrics(
  activities: ActivityRecord[],
  todayYmd: string,
  ftp = 200
): TrainingLoadMetrics {
  const todayMs = parseYmdUtcMs(todayYmd);
  if (!Number.isFinite(todayMs) || !Array.isArray(activities) || activities.length === 0) {
    return {
      ctl: 0,
      atl: 0,
      tsb: 0,
      formPct: null,
      acwr: null,
      yesterdayTss: 0,
      tss3d: 0,
      tss7d: 0,
      hasEnoughLoadHistory: false,
    };
  }

  const dailyTss = new Map<string, number>();
  const activeDates90 = new Set<string>();
  for (const a of activities) {
    if (!a?.date) continue;
    const d = a.date.slice(0, 10);
    const tss = estimateActivityTss(a, ftp);
    dailyTss.set(d, (dailyTss.get(d) || 0) + tss);
    const age = diffDaysYmd(todayYmd, d);
    if (age >= 0 && age <= 90) activeDates90.add(d);
  }

  const lookbackDays = 180;
  const ctlK = 1 - Math.exp(-1 / 42);
  const atlK = 1 - Math.exp(-1 / 7);
  let ctl = 0;
  let atl = 0;
  let prevCtl = 0;
  let prevAtl = 0;

  for (let offset = lookbackDays; offset >= 0; offset--) {
    const dayStr = formatYmdUtcMs(todayMs - offset * 86_400_000);
    if (offset === 0) {
      prevCtl = ctl;
      prevAtl = atl;
    }
    const tss = dailyTss.get(dayStr) || 0;
    ctl += (tss - ctl) * ctlK;
    atl += (tss - atl) * atlK;
  }

  const yesterdayStr = formatYmdUtcMs(todayMs - 86_400_000);
  let tss3d = 0;
  let tss7d = 0;
  for (let offset = 0; offset < 7; offset++) {
    const dayStr = formatYmdUtcMs(todayMs - offset * 86_400_000);
    const v = dailyTss.get(dayStr) || 0;
    if (offset < 3) tss3d += v;
    tss7d += v;
  }

  const ctlRound = Math.round(ctl);
  const atlRound = Math.round(atl);
  const todayTss = dailyTss.get(todayYmd) || 0;
  // When the rider already rode today, reflect post-ride Form (ctl - atl) for tomorrow's recovery readiness;
  // on rest days before riding, use classic start-of-day Form (prevCtl - prevAtl).
  const effCtl = todayTss > 0 ? ctl : prevCtl;
  const effAtl = todayTss > 0 ? atl : prevAtl;
  const tsbRound = Math.round(effCtl - effAtl);
  const hasEnoughLoadHistory = activeDates90.size >= 5;
  const formPct =
    hasEnoughLoadHistory && effCtl >= 5
      ? Math.round(((effCtl - effAtl) / effCtl) * 100)
      : null;
  const acwr =
    hasEnoughLoadHistory && effCtl >= 5
      ? Math.round((effAtl / effCtl) * 100) / 100
      : null;

  return {
    ctl: ctlRound,
    atl: atlRound,
    tsb: tsbRound,
    formPct,
    acwr,
    yesterdayTss: Math.round(dailyTss.get(yesterdayStr) || 0),
    tss3d: Math.round(tss3d),
    tss7d: Math.round(tss7d),
    hasEnoughLoadHistory,
  };
}

/**
 * Calibrates fatigue & next-day recovery readiness strictly against THIS rider's own 90-day fitness,
 * working TSB envelope, habitual ride duration, and empirical post-quality absorption history.
 */
export function computeRecoveryCapacityProfile(
  activities: ActivityRecord[],
  todayYmd: string,
  ftp = 200
): RecoveryCapacityProfile {
  const load = computeTrainingLoadMetrics(activities, todayYmd, ftp);
  const todayMs = parseYmdUtcMs(todayYmd);

  if (!Number.isFinite(todayMs) || !Array.isArray(activities) || activities.length === 0) {
    return {
      load,
      recoveryTier: 'limited_history',
      readinessZone: 'unknown',
      activeDays90d: 0,
      avgWeeklyHours90d: 0,
      avgWeeklyTss90d: 0,
      longestRideMin90d: 0,
      p75LongRideMin90d: 0,
      tss3dRatio: null,
      tss7dRatio: null,
      personalTsbP15: null,
      personalTsbMin: null,
      postQualityEnduranceCount90d: 0,
      postQualityEnduranceAvgMin90d: 0,
      postQualityEnduranceMaxMin90d: 0,
      avgSteadyDecoupling90d: null,
      z2EnduranceNextDaySafe: true,
    };
  }

  // Group daily stats across 180d for TSB envelope & 90d for personal baselines
  const dailyTssAll = new Map<string, number>();
  const dailySec90 = new Map<string, number>();
  const dailyTss90 = new Map<string, number>();
  const dailyQuality90 = new Set<string>();
  const rides90: ActivityRecord[] = [];
  let earliestAgeIn90 = 0;

  for (const a of activities) {
    if (!a?.date) continue;
    const d = a.date.slice(0, 10);
    const tss = estimateActivityTss(a, ftp);
    dailyTssAll.set(d, (dailyTssAll.get(d) || 0) + tss);

    const age = diffDaysYmd(todayYmd, d);
    if (age >= 0 && age <= 90) {
      rides90.push(a);
      earliestAgeIn90 = Math.max(earliestAgeIn90, age);
      dailySec90.set(d, (dailySec90.get(d) || 0) + Math.max(0, a.movingSec || 0));
      dailyTss90.set(d, (dailyTss90.get(d) || 0) + tss);
      if (a.countsAsQuality || tss >= 85 || a.intensityFactor >= 0.85) {
        dailyQuality90.add(d);
      }
    }
  }

  const activeDays90d = dailySec90.size;
  // Span in weeks (at least 4 weeks once >=15 days of history exist, so a 2-week burst doesn't inflate weekly avg)
  const observedSpanWeeks = Math.max(4, Math.min(90 / 7, (Math.max(28, earliestAgeIn90 + 1)) / 7));
  const totalSec90 = Array.from(dailySec90.values()).reduce((s, v) => s + v, 0);
  const totalTss90 = Array.from(dailyTss90.values()).reduce((s, v) => s + v, 0);
  const avgWeeklyHours90d = Math.round((totalSec90 / 3600 / observedSpanWeeks) * 10) / 10;
  const avgWeeklyTss90d = Math.round(totalTss90 / observedSpanWeeks);

  const dailyMinsSorted = Array.from(dailySec90.values())
    .map((s) => Math.round(s / 60))
    .filter((m) => m >= 20)
    .sort((a, b) => a - b);
  const longestRideMin90d = dailyMinsSorted.length > 0 ? dailyMinsSorted[dailyMinsSorted.length - 1] : 0;
  const p75LongRideMin90d =
    dailyMinsSorted.length > 0 ? Math.round(percentileAsc(dailyMinsSorted, 0.75)) : 0;

  // Replay 180d EMA to collect the rider's own 90-day daily TSB distribution (on days with CTL >= 15)
  const ctlK = 1 - Math.exp(-1 / 42);
  const atlK = 1 - Math.exp(-1 / 7);
  let ctl = 0;
  let atl = 0;
  const tsbHistory90: number[] = [];
  for (let offset = 180; offset >= 0; offset--) {
    const dayStr = formatYmdUtcMs(todayMs - offset * 86_400_000);
    if (offset <= 90 && ctl >= 15) {
      tsbHistory90.push(Math.round(ctl - atl));
    }
    const tss = dailyTssAll.get(dayStr) || 0;
    ctl += (tss - ctl) * ctlK;
    atl += (tss - atl) * atlK;
  }
  tsbHistory90.sort((a, b) => a - b);
  const personalTsbP15 =
    tsbHistory90.length >= 14 ? Math.round(percentileAsc(tsbHistory90, 0.15)) : null;
  const personalTsbMin = tsbHistory90.length >= 14 ? tsbHistory90[0] : null;

  // Empirical proof: how often did THIS rider follow a quality/hard day with an aerobic/endurance ride (>=50m) the very next day?
  const postQualityNextMins: number[] = [];
  for (const qDate of dailyQuality90) {
    const qMs = parseYmdUtcMs(qDate);
    if (!Number.isFinite(qMs)) continue;
    const nextDay = formatYmdUtcMs(qMs + 86_400_000);
    const nextSec = dailySec90.get(nextDay) || 0;
    if (nextSec >= 3000) {
      postQualityNextMins.push(Math.round(nextSec / 60));
    }
  }
  const postQualityEnduranceCount90d = postQualityNextMins.length;
  const postQualityEnduranceAvgMin90d =
    postQualityNextMins.length > 0
      ? Math.round(postQualityNextMins.reduce((s, v) => s + v, 0) / postQualityNextMins.length)
      : 0;
  const postQualityEnduranceMaxMin90d =
    postQualityNextMins.length > 0 ? Math.max(...postQualityNextMins) : 0;

  // Steady long-ride aerobic decoupling baseline (VI <= 1.12, >= 60m)
  const steadyDecs = rides90
    .filter(
      (r) =>
        r.movingSec >= 3600 &&
        r.avgWatts > 40 &&
        r.npWatts > 40 &&
        r.npWatts / r.avgWatts <= 1.12 &&
        typeof r.decouplingPct === 'number' &&
        Number.isFinite(r.decouplingPct) &&
        r.decouplingPct >= -5 &&
        r.decouplingPct <= 15
    )
    .map((r) => r.decouplingPct as number)
    .sort((a, b) => a - b);
  const avgSteadyDecoupling90d =
    steadyDecs.length >= 2
      ? Math.round((steadyDecs.reduce((s, v) => s + v, 0) / steadyDecs.length) * 10) / 10
      : null;

  // Relative 3d & 7d load ratios vs THIS rider's own 90d baseline
  const norm3dTss = (avgWeeklyTss90d * 3) / 7;
  const tss3dRatio =
    activeDays90d >= 5 && norm3dTss >= 8
      ? Math.round((load.tss3d / norm3dTss) * 100) / 100
      : null;
  const tss7dRatio =
    activeDays90d >= 5 && avgWeeklyTss90d >= 20
      ? Math.round((load.tss7d / avgWeeklyTss90d) * 100) / 100
      : null;

  // Classify personal chronic recovery tier
  let recoveryTier: RecoveryCapacityTier = 'limited_history';
  if (activeDays90d >= 5) {
    if (load.ctl >= 65 || avgWeeklyHours90d >= 9 || avgWeeklyTss90d >= 450) {
      recoveryTier = 'high';
    } else if (load.ctl >= 35 || avgWeeklyHours90d >= 5 || avgWeeklyTss90d >= 240) {
      recoveryTier = 'moderate';
    } else {
      recoveryTier = 'building';
    }
  }

  // Intervals.icu Form% + ACWR + personal TSB floor calibrated readiness zone
  let readinessZone: CalibratedReadinessZone = 'unknown';
  if (load.hasEnoughLoadHistory) {
    const formPct = load.formPct ?? 0;
    const acwr = load.acwr ?? 1.0;
    const belowPersonalFloor =
      personalTsbP15 !== null && load.tsb < Math.min(personalTsbP15 - 4, -14);
    const acuteSpike = (tss3dRatio !== null && tss3dRatio >= 1.75 && load.tss3d >= 120) || acwr >= 1.35;

    if (
      formPct < -30 ||
      (belowPersonalFloor && acwr >= 1.25) ||
      (recoveryTier === 'building' && (formPct < -22 || acuteSpike || load.tss3d >= 140))
    ) {
      readinessZone = 'high_fatigue';
    } else if (formPct < -10) {
      // Intervals.icu Green Optimal Training Zone (-10% to -30%): productive load, NOT overtraining!
      readinessZone = 'optimal_load';
    } else if (formPct >= 10 || load.tsb >= 8) {
      readinessZone = 'fresh';
    } else {
      readinessZone = 'neutral';
    }
  }

  const z2EnduranceNextDaySafe =
    readinessZone !== 'high_fatigue' &&
    (recoveryTier === 'high' ||
      (recoveryTier === 'moderate' && (load.acwr === null || load.acwr <= 1.25)));

  return {
    load,
    recoveryTier,
    readinessZone,
    activeDays90d,
    avgWeeklyHours90d,
    avgWeeklyTss90d,
    longestRideMin90d,
    p75LongRideMin90d,
    tss3dRatio,
    tss7dRatio,
    personalTsbP15,
    personalTsbMin,
    postQualityEnduranceCount90d,
    postQualityEnduranceAvgMin90d,
    postQualityEnduranceMaxMin90d,
    avgSteadyDecoupling90d,
    z2EnduranceNextDaySafe,
  };
}

function getLatestActivity(activities: ActivityRecord[]): ActivityRecord | null {
  if (!Array.isArray(activities) || activities.length === 0) return null;
  const sorted = [...activities].filter((a) => a && typeof a.date === 'string').sort((a, b) => {
    const dCmp = b.date.localeCompare(a.date);
    if (dCmp !== 0) return dCmp;
    return (b.startEpochSec || 0) - (a.startEpochSec || 0);
  });
  return sorted[0] || null;
}

function isWithin48Hours(act: ActivityRecord, todayYmd: string, nowMs: number): boolean {
  if (typeof act.startEpochSec === 'number' && Number.isFinite(act.startEpochSec) && act.startEpochSec > 0) {
    const ageHours = (nowMs / 1000 - act.startEpochSec) / 3600;
    if (ageHours >= -2 && ageHours <= 48) return true;
    if (ageHours > 48) return false;
  }
  const daysAgo = diffDaysYmd(todayYmd, act.date.slice(0, 10));
  return daysAgo >= 0 && daysAgo <= 1;
}

function buildRideHighlight(
  act: ActivityRecord,
  locale: 'zh' | 'en',
  allActivities: ActivityRecord[] = [],
  ftp = 200
): string {
  const isEn = locale === 'en';
  const winReport = detectRideExecutionWins(act, allActivities, ftp);
  if (isEn && winReport.openingClauseEn) return winReport.openingClauseEn;
  if (!isEn && winReport.openingClauseZh) return winReport.openingClauseZh;

  const dec =
    typeof act.decouplingPct === 'number' && Number.isFinite(act.decouplingPct)
      ? Math.round(act.decouplingPct * 10) / 10
      : null;
  const blockCount = Array.isArray(act.workBlocks) ? act.workBlocks.length : 0;
  const kj = Math.round(act.workKj || 0);

  if (dec !== null && dec >= 0 && dec <= 3.5 && act.movingSec >= 2400) {
    return isEn
      ? `HR drift stayed rock-solid at ${dec}%`
      : `心率漂移仅 ${dec}% 很稳`;
  }
  if (act.countsAsQuality && blockCount >= 2) {
    return isEn
      ? `nailed ${blockCount} quality work blocks cleanly`
      : `${blockCount} 组高强度做功稳稳拿下，完成度很漂亮`;
  }
  if (dec !== null && dec >= 8 && act.movingSec >= 2400) {
    return isEn
      ? `solid work banked (late HR drift hit ${dec}%, so hydrate & cool down well)`
      : `整场训练量吃得很扎实（后程心率漂移 ${dec}%，记得多补水电解质）`;
  }
  if (act.intensityFactor >= 0.85) {
    return isEn
      ? `strong intensity stimulus banked at IF ${act.intensityFactor.toFixed(2)}`
      : `高强度刺激到位（IF ${act.intensityFactor.toFixed(2)}），这课含金量很高`;
  }
  if (kj >= 500) {
    return isEn
      ? `put ${kj} kJ of solid work in the bank — refuel carbs promptly`
      : `实打实攒下 ${kj} kJ 做功，记得及时补碳促恢复`;
  }
  if (kj > 0) {
    return isEn
      ? `banked ${kj} kJ of clean aerobic work`
      : `稳稳攒下 ${kj} kJ 有氧底盘`;
  }
  if (act.distanceKm > 0) {
    return isEn
      ? `logged ${act.distanceKm} km in the bank`
      : `干脆利落拿下 ${act.distanceKm} km`;
  }
  return isEn ? 'nice effort getting out there' : '兑现训练计划，执行很扎实';
}

function getTodayPlannedTitle(
  todayYmd: string,
  scheduledWorkouts?: ScheduledWorkoutItem[],
  activePlan?: TrainingPlan | null
): string | null {
  const sched = (scheduledWorkouts || []).find(
    (s) => s && s.date === todayYmd && s.status !== 'skipped'
  );
  if (sched?.title) return sched.title;
  if (activePlan?.appliedToCalendar === true) {
    const planDay = activePlan.days.find((d) => d.date === todayYmd && d.dayType !== 'rest');
    if (planDay?.title) return planDay.title;
  }
  return null;
}

function detectFirstSyncStructureSnapshot(
  activities: ActivityRecord[],
  todayYmd: string,
  ftp: number
): {
  rides90d: number;
  qualityTimePct: number;
  cantRestCount: number;
} {
  let rides90d = 0;
  let totalSec = 0;
  let qualitySec = 0;
  let cantRestCount = 0;
  for (const a of activities) {
    if (!a?.date) continue;
    const age = diffDaysYmd(todayYmd, a.date.slice(0, 10));
    if (age < 0 || age > 90) continue;
    rides90d++;
    const sec = Math.max(0, a.movingSec || 0);
    totalSec += sec;
    if (a.zoneSeconds && Object.keys(a.zoneSeconds).length > 0) {
      qualitySec +=
        (a.zoneSeconds.Z4 || 0) +
        (a.zoneSeconds.Z5 || 0) +
        (a.zoneSeconds.Z6 || 0) +
        (a.zoneSeconds.Z7 || 0);
    } else if (a.countsAsQuality || (a.intensityFactor || 0) >= 0.88) {
      qualitySec += Math.round(sec * 0.45);
    }
    const ifVal = a.intensityFactor || (ftp > 0 && a.npWatts > 0 ? a.npWatts / ftp : 0);
    if (!a.countsAsQuality && sec >= 3000 && ifVal >= 0.68 && ifVal <= 0.78) {
      cantRestCount++;
    }
  }
  const qualityTimePct = totalSec > 0 ? Math.round((qualitySec / totalSec) * 100) : 0;
  return { rides90d, qualityTimePct, cantRestCount };
}

export function buildCoachOpeningHook(params: {
  activities: ActivityRecord[];
  scheduledWorkouts?: ScheduledWorkoutItem[];
  activePlan?: TrainingPlan | null;
  nutritionToday?: DailyNutritionDashboard | null;
  wellnessRecent?: WellnessSnapshot[];
  coachBrain?: CoachBrainState | null;
  pendingFollowUp?: CoachPendingFollowUp | null;
  profile: AthleteProfile;
  icuConnected: boolean;
  stravaConnected: boolean;
  todayYmd: string;
  locale: 'zh' | 'en';
  nowMs?: number;
}): CoachOpeningHook {
  const {
    activities,
    scheduledWorkouts,
    activePlan,
    nutritionToday,
    wellnessRecent,
    coachBrain,
    pendingFollowUp,
    profile,
    icuConnected,
    stravaConnected,
    todayYmd,
    locale,
    nowMs = Date.now(),
  } = params;
  const isEn = locale === 'en';
  const safeActs = Array.isArray(activities) ? activities.filter((a) => a && typeof a.date === 'string') : [];
  const recovery = computeRecoveryCapacityProfile(safeActs, todayYmd, profile.ftp);
  // Prefer official ICU wellness CTL/ATL when available so displayed Fitness/Form matches ICU exactly
  const latestWellness = Array.isArray(wellnessRecent)
    ? [...wellnessRecent]
        .filter((w) => w && typeof w.date === 'string' && typeof w.ctl === 'number' && typeof w.atl === 'number')
        .sort((a, b) => b.date.localeCompare(a.date))[0]
    : undefined;
  const load: TrainingLoadMetrics = latestWellness
    ? {
        ...recovery.load,
        ctl: Math.round(latestWellness.ctl!),
        atl: Math.round(latestWellness.atl!),
        tsb: Math.round(latestWellness.ctl! - latestWellness.atl!),
        formPct:
          latestWellness.ctl! >= 5
            ? Math.round(((latestWellness.ctl! - latestWellness.atl!) / latestWellness.ctl!) * 100)
            : recovery.load.formPct,
        acwr:
          latestWellness.ctl! >= 5
            ? Math.round((latestWellness.atl! / latestWellness.ctl!) * 100) / 100
            : recovery.load.acwr,
        hasEnoughLoadHistory: true,
      }
    : recovery.load;
  const latestRide = getLatestActivity(safeActs);
  const mealLoggedCount = nutritionToday?.meals?.length || 0;
  const targetKcal = nutritionToday?.budget?.targetKcal || 0;
  const remainingKcal = nutritionToday?.remaining?.kcal;
  const todayPlannedTitle = getTodayPlannedTitle(todayYmd, scheduledWorkouts, activePlan);

  // ── Priority 1: Yesterday -> Today Episodic Follow-Up Continuity Hook ──
  const activeFollowUp = pendingFollowUp || coachBrain?.pendingFollowUp || null;
  if (
    activeFollowUp &&
    safeActs.length > 0 &&
    activeFollowUp.targetDate === todayYmd
  ) {
    const rawChips = isEn
      ? activeFollowUp.chipsEn?.length
        ? activeFollowUp.chipsEn
        : ['Legs feel fresher — normal session', 'Still sore — easy spin', 'No time to ride today']
      : activeFollowUp.chipsZh?.length
        ? activeFollowUp.chipsZh
        : ['松快多了，今晚正常练', '大腿还是酸，换排酸骑', '今晚没空骑'];
    const c0 = rawChips[0] || (isEn ? 'Normal session' : '今晚正常练');
    const c1 = rawChips[1] || (isEn ? 'Easy recovery spin' : '换轻松排酸骑');
    const c2 = rawChips[2] || (isEn ? 'No time today' : '今晚没空骑');
    const eyebrow = isEn
      ? activeFollowUp.eyebrowEn || 'Following up from yesterday'
      : activeFollowUp.eyebrowZh || '惦记昨天的状态 · 私教跟进';
    const message = isEn
      ? activeFollowUp.questionEn || activeFollowUp.questionZh
      : activeFollowUp.questionZh;
    return {
      hookCase: 'rest_day',
      eyebrow,
      message,
      chips: [
        { id: 'followup_0', label: c0, action: 'send', prompt: c0 },
        { id: 'followup_1', label: c1, action: 'send', prompt: c1 },
        { id: 'followup_2', label: c2, action: 'send', prompt: c2 },
      ],
      load,
      recovery,
      latestRide,
    };
  }

  // ── Priority 2: First-Sync 3-Sentence Icebreaker (High-Volume / Plateau Dossier Hook) ──
  if (!coachBrain?.initialIcebreakerSeen && safeActs.length >= 10) {
    const daysSinceLatest = latestRide ? diffDaysYmd(todayYmd, latestRide.date.slice(0, 10)) : 99;
    const snap = detectFirstSyncStructureSnapshot(safeActs, todayYmd, profile.ftp);
    if (daysSinceLatest >= 1 && snap.rides90d >= 10 && recovery.avgWeeklyHours90d >= 6 && snap.qualityTimePct <= 14) {
      const avgH = recovery.avgWeeklyHours90d;
      const tsbStr = load.tsb >= 0 ? `+${load.tsb}` : `${load.tsb}`;
      const cantRestClauseZh =
        snap.cantRestCount >= 2 ? '，而且你恢复日总爱加戏闲不住' : '';
      const cantRestClauseEn =
        snap.cantRestCount >= 2 ? ', and you rarely keep recovery days truly easy' : '';
      const iceMsg = isEn
        ? `I scanned your last 90 days: solid ${avgH}h/wk aerobic base, but only ${snap.qualityTimePct}% above threshold — mostly cruising in the comfort zone${cantRestClauseEn}. That’s why watts stall. What’s your main goal right now?`
        : `我翻完你近 90 天骑行：周均 ${avgH}h 有氧底子很厚，但阈值以上刺激(TIZ)只占 ${snap.qualityTimePct}%，大多在舒适区溜达${cantRestClauseZh}。想破瓶颈，先告诉我你近期的目标？`;
      return {
        hookCase: 'rest_day',
        eyebrow: isEn
          ? `90d First Read · CTL ${load.ctl} · TSB ${tsbStr}`
          : `90天初诊画像 · CTL ${load.ctl} · TSB ${tsbStr}`,
        message: iceMsg,
        chips: [
          {
            id: 'goal_race',
            label: isEn ? 'Upcoming race' : '最近有比赛要备战',
            action: 'send',
            prompt: isEn
              ? 'I have a race coming up — help me break through my low-threshold bottleneck.'
              : '我最近有比赛要备战，结合我的有氧底盘和阈值短板帮我规划一下',
          },
          {
            id: 'goal_watts',
            label: isEn ? 'Boost FTP / watts' : '没比赛，想把功率涨上去',
            action: 'send',
            prompt: isEn
              ? 'No race yet, I want to raise my FTP and threshold power.'
              : '最近没比赛，我想针对阈值短板把功率和 FTP 涨上去',
          },
          {
            id: 'goal_fat_loss',
            label: isEn ? 'Lean out while riding' : '想边骑边健康减重',
            action: 'send',
            prompt: isEn
              ? 'I want to drop weight without losing watts — how should we structure riding and carbs?'
              : '我想边骑边健康减重又不掉瓦，训练和饮食怎么配合？',
          },
        ],
        load,
        recovery,
        latestRide,
      };
    }
  }

  // ── Case C: Not yet synced ──────────────────────────────
  if (safeActs.length === 0) {
    const mealHint = isEn
      ? 'e.g. Lunch: chicken rice bowl, latte, and a banana'
      : '例：中午吃了一碗牛肉面加卤蛋和冰美式';
    return {
      hookCase: 'not_synced',
      eyebrow:
        icuConnected || stravaConnected
          ? isEn
            ? 'Connected · Ready to sync'
            : '已绑账号 · 待拉取骑行'
          : isEn
            ? 'Daily AI Coach · Preview'
            : '每日私教 · 抢先体验',
      message: isEn
        ? `Sync Intervals.icu / Strava or drop a .FIT file and I'll analyze every ride, track fatigue, and suggest your next workout automatically. No rides synced yet? You can still tell me what you ate in one sentence to log calories & carbs right now.`
        : `连接 Intervals.icu / Strava 或上传 .FIT 后，我会在每次骑完自动复盘功率漂移、结合疲劳度安排明天课表。还没同步数据？也可以先发一句话告诉我今天吃了啥，立刻体验自动算热量与碳水～`,
      chips: [
        {
          id: 'connect_sources',
          label: isEn ? 'Connect ICU / Strava / .FIT' : '连 Intervals.icu / Strava / .FIT',
          action: 'navigate_connections',
        },
        {
          id: 'try_meal_log',
          label: isEn ? 'Try 1-line meal logging' : '先用一句话记餐（自动算碳水）',
          action: 'focus_meal',
          mealHint,
        },
        {
          id: 'how_to_start',
          label: isEn ? 'How to train before syncing?' : '没连数据前，今天怎么练？',
          action: 'send',
          prompt: isEn
            ? "I haven't synced rides yet. Suggest a balanced first workout around 60 minutes based on my FTP."
            : '我还没同步骑行数据，按我当前 FTP 推荐一节 60 分钟适合开练的课表',
        },
      ],
      load,
      recovery,
      latestRide: null,
    };
  }

  // ── Case A: Recent ride within 48h ──────────────────────
  if (latestRide && isWithin48Hours(latestRide, todayYmd, nowMs)) {
    const daysAgo = diffDaysYmd(todayYmd, latestRide.date.slice(0, 10));
    const title = (latestRide.name || (isEn ? 'Recent Ride' : '最近骑行')).slice(0, 28);
    const dur = formatDuration(latestRide.movingSec || 0, locale);
    const powerOrDist =
      latestRide.npWatts > 0
        ? `NP ${Math.round(latestRide.npWatts)}W`
        : `${latestRide.distanceKm || 0}km`;
    const highlight = buildRideHighlight(latestRide, locale, safeActs, profile.ftp);
    const mealHint = isEn
      ? 'e.g. Post-ride: latte, 2 eggs on toast, banana'
      : '例：练后喝了拿铁、2个水煮蛋、1根香蕉和一碗牛肉面';

    const zhTimePrefix = daysAgo <= 0 ? '看到你刚完成了' : '看到你昨天完成了';
    const enTimePrefix = daysAgo <= 0 ? 'Just saw you finished' : 'Following up on yesterday’s';
    const message = isEn
      ? `${enTimePrefix} [${title} · ${dur} · ${powerOrDist}] — ${highlight}. ${
          mealLoggedCount === 0
            ? 'How are the legs feeling? You can also drop what you ate post-ride in one sentence.'
            : 'How are the legs feeling? Ask for a breakdown or log your next meal anytime.'
        }`
      : `${zhTimePrefix}【${title} · ${dur} · ${powerOrDist}】，${highlight}。${
          mealLoggedCount === 0
            ? '今天腿感怎么样？也可以直接跟我说一句练后吃了啥～'
            : '今天腿感怎么样？想细拆哪段或继续记下一餐都可以～'
        }`;

    const eyebrowParts = [
      daysAgo <= 0 ? (isEn ? 'Today’s ride' : '刚完成') : isEn ? 'Yesterday’s ride' : '昨日骑行',
    ];
    if (latestRide.tss > 0) eyebrowParts.push(`${Math.round(latestRide.tss)} TSS`);
    if (load.hasEnoughLoadHistory) {
      eyebrowParts.push(`CTL ${load.ctl}`, `TSB ${load.tsb >= 0 ? `+${load.tsb}` : load.tsb}`);
    }

    return {
      hookCase: 'recent_ride',
      eyebrow: eyebrowParts.join(' · '),
      message,
      chips: [
        {
          id: 'review_ride',
          label: isEn ? 'Review this ride / any fade?' : '复盘这场表现 / 哪段掉功了',
          action: 'send',
          prompt: isEn
            ? `Review my latest ride "${title}" — did my power or HR fade, and what should I note for recovery?`
            : `复盘我最近这场「${title}」，看看整体表现、有没有掉功或心率漂移，以及恢复重点`,
        },
        {
          id: 'log_post_ride_meal',
          label: isEn ? 'Log post-ride meal in 1 line' : '一句话记练后饮食（自动算碳水）',
          action: 'focus_meal',
          mealHint,
        },
        {
          id: 'recommend_tomorrow',
          label: isEn ? "Suggest tomorrow's workout" : '按今天状态推荐明天课程',
          action: 'send',
          prompt: isEn
            ? 'Based on this recent ride and my current fatigue, what workout should I do tomorrow?'
            : '按我最近这场骑行和当前疲劳状态，推荐明天最合适的一节训练课',
        },
      ],
      load,
      recovery,
      latestRide,
    };
  }

  // ── Case B: Rest day / No ride within 48h ───────────────
  const daysSinceLast = latestRide ? Math.max(2, diffDaysYmd(todayYmd, latestRide.date.slice(0, 10))) : 0;
  const tsbStr = load.tsb >= 0 ? `+${load.tsb}` : `${load.tsb}`;
  const formSuffixZh = load.formPct !== null ? `，占底盘 ${load.formPct >= 0 ? `+${load.formPct}` : load.formPct}%` : '';
  const formSuffixEn = load.formPct !== null ? `, ${load.formPct >= 0 ? `+${load.formPct}` : load.formPct}% of CTL` : '';

  const formTagZh = load.hasEnoughLoadHistory
    ? recovery.readinessZone === 'high_fatigue'
      ? `相对你的体能底盘疲劳偏高（CTL ${load.ctl} · TSB ${tsbStr}${formSuffixZh}），优先轻松排酸恢复`
      : recovery.readinessZone === 'optimal_load'
        ? `处于高效训练区间（CTL ${load.ctl} · TSB ${tsbStr}${formSuffixZh}），负荷在你日常承受范围内`
        : recovery.readinessZone === 'fresh'
          ? `状态比较轻盈（CTL ${load.ctl} · TSB ${tsbStr}），随时可以上点质量刺激`
          : `负荷节奏平稳（CTL ${load.ctl} · TSB ${tsbStr}）`
    : load.tss7d > 0
      ? `近 7 天累计 ${load.tss7d} TSS，恢复节奏挺稳`
      : `距上一场骑行已休息 ${daysSinceLast} 天`;

  const formTagEn = load.hasEnoughLoadHistory
    ? recovery.readinessZone === 'high_fatigue'
      ? `fatigue is high relative to your fitness base (CTL ${load.ctl} · TSB ${tsbStr}${formSuffixEn}) — lean toward easy recovery`
      : recovery.readinessZone === 'optimal_load'
        ? `you’re in a productive training zone (CTL ${load.ctl} · TSB ${tsbStr}${formSuffixEn}), well within your normal capacity`
        : recovery.readinessZone === 'fresh'
          ? `legs look fresh (CTL ${load.ctl} · TSB ${tsbStr}) — good window for quality work`
          : `form is balanced (CTL ${load.ctl} · TSB ${tsbStr})`
    : load.tss7d > 0
      ? `7-day load sits at ${load.tss7d} TSS`
      : `it's been ${daysSinceLast} days since your last ride`;

  const kcalClauseZh =
    targetKcal > 0
      ? mealLoggedCount > 0 && remainingKcal !== undefined
        ? `今日热量目标 ${targetKcal} kcal（${
            remainingKcal >= 0 ? `还剩 ${remainingKcal}` : `已超 ${Math.abs(remainingKcal)}`
          } kcal）`
        : `今日建议热量目标约 ${targetKcal} kcal`
      : '';
  const kcalClauseEn =
    targetKcal > 0
      ? mealLoggedCount > 0 && remainingKcal !== undefined
        ? `today's target is ${targetKcal} kcal (${
            remainingKcal >= 0 ? `${remainingKcal} left` : `${Math.abs(remainingKcal)} over`
          })`
        : `today's fueling target is ~${targetKcal} kcal`
      : '';

  const planClauseZh = todayPlannedTitle ? `，日历上今天排了「${todayPlannedTitle}」` : '';
  const planClauseEn = todayPlannedTitle ? `, with "${todayPlannedTitle}" on today's calendar` : '';

  const message = isEn
    ? `${
        load.yesterdayTss > 0 ? `Yesterday added ${load.yesterdayTss} TSS — ` : `Rest day check-in — `
      }${formTagEn}${planClauseEn}${kcalClauseEn ? `, and ${kcalClauseEn}` : ''}. Want to pick today's ride or log what you ate in one sentence?`
    : `${
        load.yesterdayTss > 0 ? `昨天累计 ${load.yesterdayTss} TSS，当前` : `今天暂无骑行记录，当前`
      }${formTagZh}${planClauseZh}${kcalClauseZh ? `，${kcalClauseZh}` : ''}。想选一节今天的课，还是直接说一句今天吃了啥？`;

  const eyebrowParts: string[] = [isEn ? 'Daily Check-In' : '今日状态'];
  if (load.hasEnoughLoadHistory) {
    eyebrowParts.push(`CTL ${load.ctl}`, `TSB ${tsbStr}`);
  } else if (load.tss7d > 0) {
    eyebrowParts.push(isEn ? `7d ${load.tss7d} TSS` : `近7天 ${load.tss7d} TSS`);
  }

  const mealHint = isEn
    ? 'e.g. Lunch: salmon rice bowl, greens, and an Americano'
    : '例：中午吃了一碗牛肉面加卤蛋和冰美式';

  return {
    hookCase: 'rest_day',
    eyebrow: eyebrowParts.join(' · '),
    message,
    chips: [
      {
        id: 'recommend_recovery',
        label: isEn ? 'Pick an easy recovery ride' : '推荐一节轻松恢复课',
        action: 'send',
        prompt: isEn
          ? 'Recommend an easy 45–60 minute recovery or Z2 ride for today based on my current load.'
          : '结合我当前负荷，推荐一节 45–60 分钟轻松排酸或 Z2 恢复课',
      },
      {
        id: 'log_today_meal',
        label: isEn ? 'Log meal & check calorie gap' : '记一下今天吃了啥，看热量缺口',
        action: 'focus_meal',
        mealHint,
      },
      {
        id: 'adjust_week_plan',
        label: isEn ? "Adjust this week's training" : '调整本周训练计划',
        action: 'send',
        prompt: isEn
          ? 'Look at my recent load and help me structure the rest of this week’s key rides and recovery days.'
          : '结合我最近训练负荷，帮我梳理本周接下来的强度课与恢复日安排',
      },
    ],
    load,
    recovery,
    latestRide,
  };
}
