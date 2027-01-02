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
  CrossSportActivityRecord,
  DailyNutritionDashboard,
  ScheduledWorkoutItem,
  StrengthActivityRecord,
  TrainingPlan,
  WellnessSnapshot,
} from '../types.ts';
import { formatDuration } from '../types.ts';
import { formatShortDateLabel } from '../i18n/cyclingTerms.ts';
import { detectRideExecutionWins } from './rideWinsEngine.ts';
import {
  detectRecentFtpBreakthroughSignal,
  detectTomorrowKeySessionPreloadSignal,
  findCompletedAgreedWorkoutLoop,
  findYesterdayMissedWorkout,
} from './coachingLoopMatcher.ts';
import { shouldShowPostRideHook } from './postRideImpression.ts';

export type CoachHookCase = 'recent_ride' | 'rest_day' | 'not_synced';
export type CoachHookSource =
  | 'follow_up'
  | 'icebreaker'
  | 'post_ride'
  | 'daily_checkin'
  | 'not_synced';
export type PostRideTimeBucket = 'just_now' | 'earlier_today' | 'yesterday' | 'older_date';

export interface PostRideHookMeta {
  rideId: string;
  rideDate: string;
  daysSinceRide: number;
  ageHours: number | null;
  timeBucket: PostRideTimeBucket;
}

export interface CoachOpeningChip {
  id: string;
  label: string;
  action: 'send' | 'focus_meal' | 'focus_strength' | 'navigate_connections';
  prompt?: string;
  mealHint?: string;
  strengthHint?: string;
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
  hookSource?: CoachHookSource;
  postRideMeta?: PostRideHookMeta | null;
  eyebrow: string;
  message: string;
  chips: CoachOpeningChip[];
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

function findRecentWellnessLoad(
  wellnessRecent: WellnessSnapshot[] | undefined,
  todayYmd: string
): {
  ctl: number;
  atl: number;
  tsb: number;
  formPct: number | null;
  acwr: number | null;
} | null {
  if (!Array.isArray(wellnessRecent) || wellnessRecent.length === 0) return null;
  const latest = [...wellnessRecent]
    .filter((w) => {
      if (!w || typeof w.date !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(w.date)) return false;
      const age = diffDaysYmd(todayYmd, w.date.slice(0, 10));
      if (age < -1 || age > 7) return false;
      return typeof w.ctl === 'number' && Number.isFinite(w.ctl) && w.ctl > 0;
    })
    .sort((a, b) => b.date.localeCompare(a.date))[0];
  if (!latest || typeof latest.ctl !== 'number') return null;

  const rawCtl = latest.ctl;
  const rawAtl =
    typeof latest.atl === 'number' && Number.isFinite(latest.atl) && latest.atl >= 0
      ? latest.atl
      : 0;
  const ctl = Math.round(rawCtl);
  const atl = Math.round(rawAtl);
  const tsb = Math.round(rawCtl - rawAtl);
  const formPct = rawCtl >= 5 ? Math.round(((rawCtl - rawAtl) / rawCtl) * 100) : null;
  const acwr = rawCtl >= 5 ? Math.round((rawAtl / rawCtl) * 100) / 100 : null;
  return { ctl, atl, tsb, formPct, acwr };
}

/**
 * Calibrates fatigue & next-day recovery readiness strictly against THIS rider's own 90-day fitness,
 * working TSB envelope, habitual ride duration, and empirical post-quality absorption history.
 * When activity history is empty or sparse (<5 rides) or computed CTL is 0 (e.g. Strava-stub-only ICU),
 * falls back to recent (<=7d) official Intervals.icu wellness CTL/ATL so fitness & readiness stay accurate.
 */
export function computeRecoveryCapacityProfile(
  activities: ActivityRecord[],
  todayYmd: string,
  ftp = 200,
  wellnessRecent?: WellnessSnapshot[]
): RecoveryCapacityProfile {
  const rawLoad = computeTrainingLoadMetrics(activities, todayYmd, ftp);
  const todayMs = parseYmdUtcMs(todayYmd);
  const validActCount = Array.isArray(activities)
    ? activities.filter((a) => !isEmptyStubActivity(a)).length
    : 0;
  const shouldBackfillFromWellness =
    Number.isFinite(todayMs) && (rawLoad.ctl <= 0 || validActCount < 5);
  const wellnessFallback = shouldBackfillFromWellness
    ? findRecentWellnessLoad(wellnessRecent, todayYmd)
    : null;
  const load: TrainingLoadMetrics = wellnessFallback
    ? {
        ...rawLoad,
        ctl: wellnessFallback.ctl,
        atl: wellnessFallback.atl,
        tsb: wellnessFallback.tsb,
        formPct: wellnessFallback.formPct,
        acwr: wellnessFallback.acwr,
        hasEnoughLoadHistory: true,
      }
    : rawLoad;

  if (!Number.isFinite(todayMs) || !Array.isArray(activities) || activities.length === 0) {
    if (!wellnessFallback) {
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

    const recoveryTier: RecoveryCapacityTier =
      load.ctl >= 65 ? 'high' : load.ctl >= 35 ? 'moderate' : 'building';
    const formPct = load.formPct ?? 0;
    const acwr = load.acwr ?? 1.0;
    let readinessZone: CalibratedReadinessZone = 'neutral';
    if (formPct < -30 || (recoveryTier === 'building' && (formPct < -22 || acwr >= 1.35))) {
      readinessZone = 'high_fatigue';
    } else if (formPct < -10) {
      readinessZone = 'optimal_load';
    } else if (formPct >= 10 || load.tsb >= 8) {
      readinessZone = 'fresh';
    }
    const z2EnduranceNextDaySafe =
      readinessZone !== 'high_fatigue' &&
      (recoveryTier === 'high' ||
        (recoveryTier === 'moderate' && (load.acwr === null || load.acwr <= 1.25)));

    return {
      load,
      recoveryTier,
      readinessZone,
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
      z2EnduranceNextDaySafe,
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
  if (activeDays90d >= 5 || wellnessFallback) {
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

/**
 * Detects empty placeholder / Strava stub entries with zero duration, power, distance, and work.
 */
export function isEmptyStubActivity(act: ActivityRecord | null | undefined): boolean {
  if (!act || typeof act.date !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(act.date)) {
    return true;
  }
  const movingSec = Number(act.movingSec || 0);
  const avgWatts = Number(act.avgWatts || 0);
  const npWatts = Number(act.npWatts || 0);
  const distanceKm = Number(act.distanceKm || 0);
  const workKj = Number(act.workKj || 0);
  return movingSec <= 0 && avgWatts <= 0 && npWatts <= 0 && distanceKm <= 0 && workKj <= 0;
}

function getLatestActivity(activities: ActivityRecord[]): ActivityRecord | null {
  if (!Array.isArray(activities) || activities.length === 0) return null;
  const sorted = [...activities]
    .filter((a) => !isEmptyStubActivity(a) && a.originProvider !== 'demo_seed')
    .sort((a, b) => {
      const dCmp = b.date.slice(0, 10).localeCompare(a.date.slice(0, 10));
      if (dCmp !== 0) return dCmp;
      const epochCmp = (b.startEpochSec || 0) - (a.startEpochSec || 0);
      if (epochCmp !== 0) return epochCmp;
      return b.date.localeCompare(a.date);
    });
  return sorted[0] || null;
}

function resolvePostRideTimeBucket(
  act: ActivityRecord,
  todayYmd: string,
  nowMs: number
): PostRideHookMeta {
  const rideDate = act.date.slice(0, 10);
  const daysSinceRide = Math.max(0, diffDaysYmd(todayYmd, rideDate));
  const hasStartEpoch =
    typeof act.startEpochSec === 'number' &&
    Number.isFinite(act.startEpochSec) &&
    act.startEpochSec > 0;
  const ageHours = hasStartEpoch
    ? Math.round(((nowMs / 1000 - act.startEpochSec!) / 3600) * 10) / 10
    : null;

  let timeBucket: PostRideTimeBucket;
  if (daysSinceRide <= 0) {
    // Never claim "just wrapped up" / "刚完成" unless a real timestamp confirms <6h ago
    timeBucket = ageHours !== null && ageHours >= -2 && ageHours < 6 ? 'just_now' : 'earlier_today';
  } else if (daysSinceRide === 1) {
    timeBucket = 'yesterday';
  } else {
    timeBucket = 'older_date';
  }

  return {
    rideId: act.id,
    rideDate,
    daysSinceRide,
    ageHours,
    timeBucket,
  };
}

function buildRideHighlight(
  act: ActivityRecord,
  locale: 'zh' | 'en',
  allActivities: ActivityRecord[] = [],
  ftp = 200,
  weightKg = 0,
  recentRides14d = 0
): string {
  const isEn = locale === 'en';
  const winReport = detectRideExecutionWins(act, allActivities, ftp);
  if (isEn && winReport.openingClauseEn) return winReport.openingClauseEn;
  if (!isEn && winReport.openingClauseZh) return winReport.openingClauseZh;

  const safeFtp = Math.max(80, ftp || 200);
  const dec =
    typeof act.decouplingPct === 'number' && Number.isFinite(act.decouplingPct)
      ? Math.round(act.decouplingPct * 10) / 10
      : null;
  const blockCount = Array.isArray(act.workBlocks) ? act.workBlocks.length : 0;
  const kj = Math.round(act.workKj || 0);
  const elev = Math.round(act.elevationM || 0);
  const wKg =
    act.npWatts > 0 && weightKg >= 35
      ? Math.round((act.npWatts / weightKg) * 100) / 100
      : 0;
  const peak5m = Math.round(Number(act.cpWindows?.['300']?.watts || 0));
  const peak1m = Math.round(Number(act.cpWindows?.['60']?.watts || 0));
  const peak5s = Math.round(Number(act.cpWindows?.['5']?.watts || 0));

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
  if (elev >= 600) {
    return isEn
      ? `climbed a solid ${elev.toLocaleString()} m of vertical`
      : `实打实爬升 ${elev.toLocaleString()} 米，爬坡输出很扎实`;
  }
  if (wKg >= 3.2 && act.movingSec >= 1800) {
    return isEn
      ? `held ${wKg.toFixed(2)} W/kg normalized power`
      : `标准化功重比达 ${wKg.toFixed(2)} W/kg，输出很在线`;
  }
  if (peak5m >= Math.round(safeFtp * 0.98)) {
    return isEn
      ? `hit a strong 5-min peak of ${peak5m}W`
      : `5 分钟峰值踩到 ${peak5m}W，高强度刺激很到位`;
  }
  if (peak1m >= Math.round(safeFtp * 1.25)) {
    return isEn
      ? `punched a ${peak1m}W 1-min peak`
      : `1 分钟峰值飙到 ${peak1m}W，爆发力很在线`;
  }
  if (peak5s >= Math.round(safeFtp * 2.1)) {
    return isEn
      ? `snapped a ${peak5s}W 5-sec sprint peak`
      : `5 秒冲刺峰值踩出 ${peak5s}W`;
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
      ? `burned ~${kj.toLocaleString()} kcal of solid work`
      : `实打实消耗约 ${kj.toLocaleString()} kcal，做功很扎实`;
  }
  if (kj >= 150) {
    return isEn
      ? `banked ~${kj.toLocaleString()} kcal of clean aerobic work`
      : `稳稳攒下约 ${kj.toLocaleString()} kcal 有氧做功`;
  }
  if (recentRides14d >= 3) {
    return isEn
      ? `consistent momentum — ${recentRides14d} rides in the last 14 days`
      : `近 14 天已稳稳完成 ${recentRides14d} 场，节奏保持得很棒`;
  }
  if (act.distanceKm > 0) {
    return isEn
      ? `logged ${act.distanceKm} km in the bank`
      : `干脆利落拿下 ${act.distanceKm} km`;
  }
  return isEn ? 'nice effort getting out there' : '按计划把课骑完了，执行很扎实';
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

function buildAdaptiveMealHint(
  locale: 'zh' | 'en',
  nowMs: number,
  isPostRide: boolean
): string {
  const isEn = locale === 'en';
  if (isPostRide) {
    return isEn
      ? 'e.g. Post-ride: latte, 2 eggs on toast, banana'
      : '例：练后喝了拿铁、2个水煮蛋、1根香蕉';
  }
  const hour = new Date(nowMs).getHours();
  if (hour >= 5 && hour < 11) {
    return isEn
      ? 'e.g. Breakfast: oats with milk and 2 eggs'
      : '例：早上吃了燕麦牛奶加2个鸡蛋';
  }
  if (hour >= 11 && hour < 15) {
    return isEn
      ? 'e.g. Lunch: beef noodle soup, egg, iced Americano'
      : '例：中午吃了一碗牛肉面加卤蛋和冰美式';
  }
  if (hour >= 17 && hour < 22) {
    return isEn
      ? 'e.g. Dinner: chicken rice bowl, broccoli, corn'
      : '例：晚饭吃了鸡胸肉饭、西兰花和冰美式';
  }
  return isEn
    ? 'e.g. Snack: protein shake, banana, handful of nuts'
    : '例：加餐喝了蛋白粉、1根香蕉和一把坚果';
}

function buildStrengthHint(locale: 'zh' | 'en'): string {
  return locale === 'en'
    ? 'e.g. 40m lower-body squats & deadlifts, legs slightly sore'
    : '例：40分钟下肢深蹲硬拉，腿微酸';
}

export function buildCoachOpeningHook(params: {
  activities: ActivityRecord[];
  crossSportActivities?: CrossSportActivityRecord[];
  strengthActivities?: StrengthActivityRecord[];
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
  /** Latest ride ID already impressed on a prior page visit (show-once-per-ride lifecycle) */
  lastImpressedRideId?: string | null;
  /** Explicitly skip emitting the proactive post-ride greeting card */
  suppressPostRideGreeting?: boolean;
}): CoachOpeningHook {
  const {
    activities,
    crossSportActivities,
    strengthActivities,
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
    lastImpressedRideId = null,
    suppressPostRideGreeting = false,
  } = params;
  const isEn = locale === 'en';
  const safeActs = Array.isArray(activities)
    ? activities.filter((a) => !isEmptyStubActivity(a) && a.originProvider !== 'demo_seed')
    : [];
  const safeCross = Array.isArray(crossSportActivities)
    ? crossSportActivities.filter(
        (c) =>
          Boolean(c) &&
          (c.durationMin || 0) >= 10 &&
          (c.sport === 'run' || c.sport === 'swim' || Math.round(c.tss || 0) >= 25)
      )
    : [];
  const crossRecent7d = safeCross.filter((c) => {
    const age = diffDaysYmd(todayYmd, String(c.date || '').slice(0, 10));
    return age >= 0 && age < 7;
  });
  const cross7dTss = crossRecent7d.reduce((s, c) => s + Math.round(c.tss || 0), 0);
  const recentCross48h = [...safeCross]
    .filter((c) => {
      const age = diffDaysYmd(todayYmd, String(c.date || '').slice(0, 10));
      return age >= 0 && age <= 1;
    })
    .sort((a, b) => b.date.localeCompare(a.date))[0] || null;
  const recovery = computeRecoveryCapacityProfile(safeActs, todayYmd, profile.ftp, wellnessRecent);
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
  const hasLoggedStrengthToday = Array.isArray(strengthActivities)
    ? strengthActivities.some(
        (s) => s && typeof s.date === 'string' && s.date.slice(0, 10) === todayYmd
      )
    : false;
  const shouldShowMealChip = mealLoggedCount < 4;
  const shouldShowStrengthChip = !hasLoggedStrengthToday;
  const targetKcal = nutritionToday?.budget?.targetKcal || 0;
  const remainingKcal = nutritionToday?.remaining?.kcal;
  const todayPlannedTitle = getTodayPlannedTitle(todayYmd, scheduledWorkouts, activePlan);
  const tomorrowYmd = formatYmdUtcMs(parseYmdUtcMs(todayYmd) + 86_400_000);
  const tomorrowPlannedTitle = getTodayPlannedTitle(tomorrowYmd, scheduledWorkouts, activePlan);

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
      hookSource: 'follow_up',
      postRideMeta: null,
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
        : `我翻完你近 90 天骑行：周均 ${avgH} 小时有氧底子很厚，但阈值以上高强度训练只占 ${snap.qualityTimePct}%，大多在舒适区巡航${cantRestClauseZh}。想破瓶颈，先告诉我你近期的目标？`;
      return {
        hookCase: 'rest_day',
        hookSource: 'icebreaker',
        postRideMeta: null,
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
              : '我想边骑边健康减重又不掉功率，训练和饮食怎么配合？',
          },
        ],
        load,
        recovery,
        latestRide,
      };
    }
  }

  // ── Case C: Not yet synced (and zero cross-sport sessions) ──────────────────────────────
  if (safeActs.length === 0 && safeCross.length === 0) {
    const mealHint = buildAdaptiveMealHint(locale, nowMs, false);
    return {
      hookCase: 'not_synced',
      hookSource: 'not_synced',
      postRideMeta: null,
      eyebrow:
        icuConnected || stravaConnected
          ? isEn
            ? 'Connected · Ready to sync'
            : '已绑账号 · 待拉取骑行'
          : isEn
            ? 'Daily Coach · Preview'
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
          label: isEn ? 'Log a meal' : '记一下刚吃的饭',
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

  // ── Case A: Latest synced ride (any age; shown once per ride until impressed) ──
  const postRideAllowed =
    !suppressPostRideGreeting &&
    Boolean(latestRide) &&
    shouldShowPostRideHook(latestRide!.id, lastImpressedRideId);

  if (latestRide && postRideAllowed) {
    const postRideMeta = resolvePostRideTimeBucket(latestRide, todayYmd, nowMs);
    const { daysSinceRide, timeBucket, rideDate } = postRideMeta;
    const shortDate = formatShortDateLabel(rideDate, locale, todayYmd);
    const title = (latestRide.name || (isEn ? 'Recent Ride' : '最近骑行')).slice(0, 28);
    const dur = formatDuration(latestRide.movingSec || 0, locale);
    const metricParts: string[] = [];
    if (latestRide.npWatts > 0) {
      metricParts.push(`NP ${Math.round(latestRide.npWatts)}W`);
    } else if (latestRide.distanceKm > 0) {
      metricParts.push(`${latestRide.distanceKm} km`);
    } else if (latestRide.avgWatts > 0) {
      metricParts.push(`${Math.round(latestRide.avgWatts)}W`);
    }
    if (latestRide.elevationM >= 500) {
      metricParts.push(`+${Math.round(latestRide.elevationM)}m`);
    }
    const summaryMetrics = metricParts.length > 0 ? `${dur} · ${metricParts.join(' · ')}` : dur;

    const recentRides14d = safeActs.filter((a) => {
      const age = diffDaysYmd(todayYmd, a.date.slice(0, 10));
      return age >= 0 && age < 14;
    }).length;
    const highlight = buildRideHighlight(
      latestRide,
      locale,
      safeActs,
      profile.ftp,
      profile.weightKg,
      recentRides14d
    );
    const mealHint = buildAdaptiveMealHint(locale, nowMs, daysSinceRide <= 0);
    const strengthHint = buildStrengthHint(locale);

    const loggedFeel: 'fresh' | 'normal' | 'heavy' | null =
      latestRide.subjectiveFeel ||
      (typeof latestRide.feel === 'number' && latestRide.feel > 0
        ? latestRide.feel <= 2
          ? 'fresh'
          : latestRide.feel >= 4
            ? 'heavy'
            : 'normal'
        : null);

    const completedLoopMatch = findCompletedAgreedWorkoutLoop({
      brain: coachBrain,
      activities: safeActs,
      todayYmd,
    });
    const matchedAgreedLoop =
      completedLoopMatch && completedLoopMatch.matchedRide.id === latestRide.id
        ? completedLoopMatch.loop
        : null;

    const leadZh = matchedAgreedLoop?.workoutTitle
      ? `之前咱们敲定的【${matchedAgreedLoop.workoutTitle.slice(0, 24)}】你已经兑现拿下了`
      : timeBucket === 'just_now'
        ? `看到你刚完成了【${title}】`
        : timeBucket === 'earlier_today'
          ? `今天你完成了【${title}】`
          : timeBucket === 'yesterday'
            ? `昨天你完成了【${title}】`
            : `最近一场（${shortDate}）你完成了【${title}】`;
    const leadEn = matchedAgreedLoop?.workoutTitle
      ? `You followed through on our agreed "${matchedAgreedLoop.workoutTitle.slice(0, 28)}"`
      : timeBucket === 'just_now'
        ? `Saw you just wrapped up "${title}"`
        : timeBucket === 'earlier_today'
          ? `Earlier today you finished "${title}"`
          : timeBucket === 'yesterday'
            ? `Yesterday you completed "${title}"`
            : `On your last ride (${shortDate}), you completed "${title}"`;

    const tailZh =
      loggedFeel === 'heavy'
        ? daysSinceRide <= 1
          ? '已记下这场偏累，优先补足碳水早点休息～'
          : '这场偏累的体感已记下，想聊聊恢复还是下一课？'
        : loggedFeel === 'fresh'
          ? '已记下这场状态轻松，想复盘细节还是聊聊下一课？'
          : loggedFeel === 'normal'
            ? '体感已记下，想复盘哪段或记一餐直接跟我说～'
            : daysSinceRide <= 0
              ? '这场骑完体感怎么样？'
              : daysSinceRide === 1
                ? '昨天这场骑完感觉怎么样？'
                : '那场骑完感觉怎么样？想复盘还是聊聊下一课？';
    const tailEn =
      loggedFeel === 'heavy'
        ? daysSinceRide <= 1
          ? 'Heavy feel noted — refuel carbs and rest up.'
          : 'Heavy feel noted — want to check recovery or line up your next ride?'
        : loggedFeel
          ? 'Ride feel logged — want to debrief splits or plan your next session?'
          : daysSinceRide <= 0
            ? 'How did the legs feel?'
            : daysSinceRide === 1
              ? 'How did your legs feel after that one?'
              : 'How did that one feel — want to debrief or plan your next ride?';

    const message = isEn
      ? `${leadEn} (${summaryMetrics}) — ${highlight}. ${tailEn}`
      : `${leadZh}（${summaryMetrics}），${highlight}。${tailZh}`;

    const eyebrowParts = [
      timeBucket === 'just_now'
        ? isEn
          ? 'Just finished'
          : '刚完成'
        : timeBucket === 'earlier_today'
          ? isEn
            ? 'Today’s ride'
            : '今日骑行'
          : timeBucket === 'yesterday'
            ? isEn
              ? 'Yesterday’s ride'
              : '昨日骑行'
            : isEn
              ? `Last ride · ${shortDate}`
              : `最近一场 · ${shortDate}`,
    ];
    if (latestRide.tss > 0) eyebrowParts.push(`${Math.round(latestRide.tss)} TSS`);
    if (load.hasEnoughLoadHistory) {
      eyebrowParts.push(`CTL ${load.ctl}`, `TSB ${load.tsb >= 0 ? `+${load.tsb}` : load.tsb}`);
    }
    if (loggedFeel) {
      eyebrowParts.push(
        isEn
          ? `Feel: ${loggedFeel === 'fresh' ? 'Fresh' : loggedFeel === 'heavy' ? 'Heavy' : 'Solid'}`
          : `体感${loggedFeel === 'fresh' ? '轻松' : loggedFeel === 'heavy' ? '偏累' : '刚好'}`
      );
    }

    const isTodayRide = daysSinceRide <= 0;
    const ftpBreakthrough = detectRecentFtpBreakthroughSignal({
      activities: safeActs,
      currentFtp: profile.ftp,
      todayYmd,
    });
    const postRideChips: CoachOpeningChip[] = [
      matchedAgreedLoop?.workoutTitle
        ? {
            id: 'review_ride',
            label: isEn ? 'Check agreed targets' : '验收约定课表现',
            action: 'send',
            prompt: isEn
              ? `Check my execution on our agreed workout "${matchedAgreedLoop.workoutTitle}" (ridden as "${title}") — how well did I hit the target watts/duration, and should we progress the next session?`
              : `验收我刚兑现的约定课「${matchedAgreedLoop.workoutTitle}」（实骑「${title}」），对照目标功率和时长看看完成度，接下来该升一档还是稳一下？`,
          }
        : {
            id: 'review_ride',
            label: isEn ? 'Debrief this ride' : '复盘这场表现',
            action: 'send',
            prompt: isEn
              ? `Review my latest ride "${title}" — did my power or HR fade, and what should I note for recovery?`
              : `复盘我最近这场「${title}」，看看整体表现、有没有掉功或心率漂移，以及恢复重点`,
          },
      {
        id: 'recommend_tomorrow',
        label: isTodayRide
          ? tomorrowPlannedTitle
            ? isEn
              ? "Tomorrow's planned ride"
              : '明天排课要点'
            : isEn
              ? "Tomorrow's ride"
              : '明天怎么练'
          : todayPlannedTitle
            ? isEn
              ? "Today's planned ride"
              : '今日排课要点'
            : isEn
              ? 'Next workout'
              : '下一课怎么练',
        action: 'send',
        prompt: isTodayRide
          ? tomorrowPlannedTitle
            ? isEn
              ? `Check my scheduled workout "${tomorrowPlannedTitle}" for tomorrow — based on today's ride load, is the intensity appropriate and what power/fueling details should I watch?`
              : `看看我明天日历已排的「${tomorrowPlannedTitle}」，结合今天刚骑完的负荷，强度是否合适、需要注意什么功率和补给细节？`
            : isEn
              ? 'Based on today’s ride load and my habitual weekday schedule, should I rest or ride easy Z2 tomorrow?'
              : '结合我今天刚完成的训练负荷与平时每周骑行习惯，明天该休息还是怎么安排？'
          : todayPlannedTitle
            ? isEn
              ? `Check my scheduled workout "${todayPlannedTitle}" for today — based on recent load, what power and fueling details should I watch?`
              : `看看我今天日历已排的「${todayPlannedTitle}」，结合最近负荷需要注意什么功率与补给细节？`
            : isEn
              ? 'Based on my recent ride load and habitual schedule, what should I do for my next session?'
              : '结合我最近训练负荷与平时习惯时长，下一节训练怎么安排最合适？',
      },
    ];
    if (shouldShowMealChip) {
      postRideChips.push({
        id: 'log_post_ride_meal',
        label: isEn ? 'Log a meal' : '记一下刚吃的饭',
        action: 'focus_meal',
        mealHint,
      });
    }
    if (shouldShowStrengthChip) {
      postRideChips.push({
        id: 'log_today_strength',
        label: isEn ? 'Log strength' : '记一下力量训练',
        action: 'focus_strength',
        strengthHint,
      });
    }
    if (ftpBreakthrough) {
      postRideChips.push({
        id: 'ftp_breakthrough_upgrade',
        label: isEn
          ? `⚡ Upgrade FTP to ${ftpBreakthrough.suggestedFtp}W`
          : `⚡ 实测可升 FTP 至 ${ftpBreakthrough.suggestedFtp}W`,
        action: 'send',
        prompt: isEn
          ? `My recent ${ftpBreakthrough.basis} effort (${ftpBreakthrough.rawWatts}W) points to an eFTP of ~${ftpBreakthrough.suggestedFtp}W (vs current ${profile.ftp}W). Verify the data and update my FTP if solid.`
          : `我近期 ${ftpBreakthrough.basis} 实测达到 ${ftpBreakthrough.rawWatts}W，推算 eFTP 约 ${ftpBreakthrough.suggestedFtp}W（当前设置 ${profile.ftp}W），帮我核对数据并把 FTP 更新上去`,
      });
    }

    return {
      hookCase: 'recent_ride',
      hookSource: 'post_ride',
      postRideMeta,
      eyebrow: eyebrowParts.join(' · '),
      message,
      chips: postRideChips,
      load,
      recovery,
      latestRide,
    };
  }

  // ── Case B: Rest day / No ride within 48h ───────────────
  const daysSinceLast = latestRide ? Math.max(2, diffDaysYmd(todayYmd, latestRide.date.slice(0, 10))) : 0;
  const tsbStr = load.tsb >= 0 ? `+${load.tsb}` : `${load.tsb}`;
  const yesterdayMissed = findYesterdayMissedWorkout({
    todayYmd,
    activities: safeActs,
    scheduledWorkouts,
    brain: coachBrain,
  });
  const tomorrowPreload = detectTomorrowKeySessionPreloadSignal({
    todayYmd,
    scheduledWorkouts,
    activePlan,
    ftp: profile.ftp,
  });
  const restDayFtpBreakthrough = detectRecentFtpBreakthroughSignal({
    activities: safeActs,
    currentFtp: profile.ftp,
    todayYmd,
  });

  const formTagZh = load.hasEnoughLoadHistory
    ? recovery.readinessZone === 'high_fatigue'
      ? `这两天练得挺满（TSB ${tsbStr}），先把节奏放慢养一养`
      : recovery.readinessZone === 'optimal_load'
        ? `目前身体在不错的训练节奏里（TSB ${tsbStr}）`
        : recovery.readinessZone === 'fresh'
          ? `这两天歇得不错，身体挺轻快（TSB ${tsbStr}）`
          : `今天负荷挺平稳（TSB ${tsbStr}）`
    : load.tss7d > 0
      ? `这周已经攒了 ${load.tss7d} TSS`
      : `已经歇了 ${daysSinceLast} 天`;

  const formTagEn = load.hasEnoughLoadHistory
    ? recovery.readinessZone === 'high_fatigue'
      ? `You’ve put in a solid block lately (TSB ${tsbStr}), so take today nice and easy`
      : recovery.readinessZone === 'optimal_load'
        ? `You’re in a good training rhythm right now (TSB ${tsbStr})`
        : recovery.readinessZone === 'fresh'
          ? `You’re well rested with fresh legs today (TSB ${tsbStr})`
          : `Your training load is nicely balanced today (TSB ${tsbStr})`
    : load.tss7d > 0
      ? `You’ve logged ${load.tss7d} TSS over the past 7 days`
      : `It’s been ${daysSinceLast} days since your last ride`;

  const consumedKcalToday = nutritionToday?.consumed?.kcal || 0;
  const kcalClauseZh =
    mealLoggedCount > 0
      ? mealLoggedCount >= 3 && targetKcal > 0 && remainingKcal !== undefined
        ? `，已记饮食 ${consumedKcalToday} / ${targetKcal} kcal`
        : `，今天已记 ${mealLoggedCount} 餐（${consumedKcalToday} kcal）`
      : '';
  const kcalClauseEn =
    mealLoggedCount > 0
      ? mealLoggedCount >= 3 && targetKcal > 0
        ? `, with ${consumedKcalToday} / ${targetKcal} kcal logged`
        : `, with ${mealLoggedCount} meal${mealLoggedCount === 1 ? '' : 's'} logged (${consumedKcalToday} kcal)`
      : '';

  const planClauseZh = todayPlannedTitle
    ? `，日历里排了「${todayPlannedTitle}」`
    : tomorrowPreload
      ? `，明天有 ${tomorrowPreload.durationMin} 分钟重点课「${tomorrowPreload.title.slice(0, 22)}」`
      : '';
  const planClauseEn = todayPlannedTitle
    ? `, and "${todayPlannedTitle}" is on your calendar`
    : tomorrowPreload
      ? `, with "${tomorrowPreload.title.slice(0, 26)}" (${tomorrowPreload.durationMin}m) coming up tomorrow`
      : '';

  const crossClauseZh = recentCross48h
    ? `，${recentCross48h.date.slice(0, 10) === todayYmd ? '今天' : '昨天'}还完成了 ${recentCross48h.durationMin} 分钟${
        recentCross48h.sport === 'run' ? '跑步' : recentCross48h.sport === 'swim' ? '游泳' : '跨项'
      }（${Math.round(recentCross48h.tss)} TSS）`
    : cross7dTss > 0
      ? `，近 7 天跑/游累计 +${cross7dTss} TSS 已一并算入全身负荷`
      : '';
  const crossClauseEn = recentCross48h
    ? `, plus ${recentCross48h.durationMin}m of ${
        recentCross48h.sport === 'run' ? 'running' : recentCross48h.sport === 'swim' ? 'swimming' : 'cross-training'
      } (${Math.round(recentCross48h.tss)} TSS) ${
        recentCross48h.date.slice(0, 10) === todayYmd ? 'today' : 'yesterday'
      }`
    : cross7dTss > 0
      ? `, with +${cross7dTss} TSS of 7d swim/run load factored in`
      : '';

  const missedClauseZh = yesterdayMissed
    ? `昨天原定的「${yesterdayMissed.title.slice(0, 22)}」没骑上没事，顺着生活节奏来就好——`
    : '';
  const missedClauseEn = yesterdayMissed
    ? `No worries about missing yesterday's "${yesterdayMissed.title.slice(0, 26)}" — `
    : '';

  const message = isEn
    ? `${missedClauseEn}${formTagEn}${crossClauseEn}${planClauseEn}${kcalClauseEn}. ${
        yesterdayMissed
          ? 'Want to slide yesterday’s ride forward or rebalance the week?'
          : tomorrowPreload
            ? 'Want to prep tonight’s carbs and tomorrow’s bottles/gels?'
            : 'Want to talk through today’s training?'
      }`
    : `${missedClauseZh}${formTagZh}${crossClauseZh}${planClauseZh}${kcalClauseZh}。${
        yesterdayMissed
          ? '要把昨天的课顺延补上，还是按今天状态重新排？'
          : tomorrowPreload
            ? '要先备好今晚碳水预充和明天的车上补给吗？'
            : '想聊聊今天怎么安排吗？'
      }`;

  const eyebrowParts: string[] = [isEn ? 'Daily Check-In' : '今日状态'];
  if (load.hasEnoughLoadHistory) {
    eyebrowParts.push(`CTL ${load.ctl}`, `TSB ${tsbStr}`);
  } else if (load.tss7d > 0) {
    eyebrowParts.push(isEn ? `7d ${load.tss7d} TSS` : `近7天 ${load.tss7d} TSS`);
  }
  if (cross7dTss > 0) {
    eyebrowParts.push(isEn ? `Swim/Run 7d +${cross7dTss} TSS` : `游/跑7天 +${cross7dTss} TSS`);
  }

  const mealHint = buildAdaptiveMealHint(locale, nowMs, false);
  const strengthHint = buildStrengthHint(locale);

  const dailyChips: CoachOpeningChip[] = [
    todayPlannedTitle
      ? {
          id: 'today_planned_tips',
          label: isEn ? "Today's ride tips" : '今日排课要点',
          action: 'send',
          prompt: isEn
            ? `Check my scheduled workout "${todayPlannedTitle}" for today — based on my recent load, is the intensity appropriate and what pacing/fueling details should I watch?`
            : `看看我今天日历已排的「${todayPlannedTitle}」，结合最近几天连续负荷，强度是否合适、执行和补给要注意什么？`,
        }
      : recovery.readinessZone === 'high_fatigue'
        ? {
            id: 'recommend_recovery',
            label: isEn ? 'Easy recovery plan' : '今天怎么恢复',
            action: 'send',
            prompt: isEn
              ? 'Based on my current fatigue and recovery signals, should I rest today or do a low-intensity Z2 spin?'
              : '结合我当前的疲劳和恢复体征，今天该彻底休息还是安排低强度有氧恢复？',
          }
        : {
            id: 'recommend_today',
            label: isEn ? "Today's best ride" : '今天怎么练',
            action: 'send',
            prompt: isEn
              ? 'Based on my current readiness and this week’s training schedule, what workout fits best today?'
              : '结合我当前的体能恢复状态和本周日历安排，推荐今天最合适的一节训练课',
          },
    yesterdayMissed
      ? {
          id: 'adjust_week_plan',
          label: isEn ? 'Reschedule missed ride' : '顺延/重排昨天的课',
          action: 'send',
          prompt: isEn
            ? `I missed yesterday's "${yesterdayMissed.title}". Check my remaining calendar open days and recovery state, and give me A/B options to slide it forward or absorb it cleanly into the week.`
            : `昨天原定的「${yesterdayMissed.title}」没骑上，请结合我本周接下来的空档和恢复状态，给我顺延补课或平滑并入周末的两个方案让我选`,
        }
      : {
          id: 'adjust_week_plan',
          label: isEn ? "Adjust week's plan" : '调整接下来安排',
          action: 'send',
          prompt: isEn
            ? 'Check my current recovery, weekly load, and calendar, and help adjust my upcoming workouts.'
            : '结合我当前的恢复状态、本周负荷和已排课表，帮我调整安排好接下来几天的训练',
        },
    tomorrowPreload
      ? {
          id: 'plan_on_bike_fuel',
          label: isEn ? 'Prep tomorrow’s fuel & carbs' : '备好明日大课碳水与补给',
          action: 'send',
          prompt: isEn
            ? `Tomorrow I have "${tomorrowPreload.title}" (${tomorrowPreload.durationMin}m, ~${tomorrowPreload.estKj} kJ). Using my logged meals today and my supplement cabinet, tell me how many carbs to top up tonight and build tomorrow's exact on-bike fueling timeline.`
            : `明天有 ${tomorrowPreload.durationMin} 分钟的「${tomorrowPreload.title}」（预估消耗约 ${tomorrowPreload.estKj} kJ），按我今天已记饮食和补剂柜库存，帮我算好今晚还该补多少碳水、并生成明天车上的分时补给方案`,
        }
      : {
          id: 'plan_on_bike_fuel',
          label: isEn ? 'On-bike fueling' : '算车上补给',
          action: 'send',
          prompt: isEn
            ? 'Using my supplement cabinet, calculate my exact gels, bottles, and timed fueling schedule for my next long ride.'
            : '按我补剂柜里的东西，帮我算一下接下来长骑怎么带胶、喝水和分时吃法',
        },
  ];
  if (shouldShowMealChip) {
    dailyChips.push({
      id: 'log_today_meal',
      label: isEn ? 'Log a meal' : '记一下刚吃的饭',
      action: 'focus_meal',
      mealHint,
    });
  }
  if (shouldShowStrengthChip) {
    dailyChips.push({
      id: 'log_today_strength',
      label: isEn ? 'Log strength' : '记一下力量训练',
      action: 'focus_strength',
      strengthHint,
    });
  }
  if (restDayFtpBreakthrough) {
    dailyChips.push({
      id: 'ftp_breakthrough_upgrade',
      label: isEn
        ? `⚡ Upgrade FTP to ${restDayFtpBreakthrough.suggestedFtp}W`
        : `⚡ 实测可升 FTP 至 ${restDayFtpBreakthrough.suggestedFtp}W`,
      action: 'send',
      prompt: isEn
        ? `My recent ${restDayFtpBreakthrough.basis} effort (${restDayFtpBreakthrough.rawWatts}W) points to an eFTP of ~${restDayFtpBreakthrough.suggestedFtp}W (vs current ${profile.ftp}W). Verify the data and update my FTP if solid.`
        : `我近期 ${restDayFtpBreakthrough.basis} 实测达到 ${restDayFtpBreakthrough.rawWatts}W，推算 eFTP 约 ${restDayFtpBreakthrough.suggestedFtp}W（当前设置 ${profile.ftp}W），帮我核对数据并把 FTP 更新上去`,
    });
  }

  return {
    hookCase: 'rest_day',
    hookSource: 'daily_checkin',
    postRideMeta: null,
    eyebrow: eyebrowParts.join(' · '),
    message,
    chips: dailyChips,
    load,
    recovery,
    latestRide,
  };
}
