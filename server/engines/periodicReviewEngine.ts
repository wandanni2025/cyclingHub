/**
 * Periodic Review Engine (Daily / Weekly / Monthly & 4-Week Block).
 * Pure, deterministic aggregator sharing calendar completion reconciliation,
 * nutrition budget computation, progress comparison, and hexagon limiter scoring.
 */
import type {
  ActivityRecord,
  AthleteProfile,
  DailyReportBannerInfo,
  DailyReviewPayload,
  HexagonDimensionKey,
  MealLogEntry,
  MonthlyReviewPayload,
  NutritionGoal,
  ParsedRideReviewSections,
  PeriodicEarnedPrItem,
  PeriodicReviewBarPoint,
  PeriodicReviewEditorialMeta,
  PeriodicReviewPeriod,
  PeriodicReviewRecordItem,
  PeriodicReviewRideItem,
  RideReviewWinBadge,
  ScheduledWorkoutItem,
  StrengthActivityRecord,
  TrainingPlan,
  WeeklyReportBannerInfo,
  WeeklyReviewPayload,
  YearlyReviewPayload,
  Zone,
} from '../../src/types.ts';
import { addDaysYmd, buildCalendarRangePayload, getMondayOfWeekYmd } from './calendarEngine.ts';
import { calculateGoalAwareDailyBudget } from './nutrition.ts';
import { buildProgressCompareReport } from './progressCompare.ts';
import { buildHexagonReport, type BenchmarkSample } from './hexagonBenchmark.ts';
import { computeRecoveryCapacityProfile } from '../../src/utils/coachOpeningHook.ts';
import { detectRideExecutionWins } from '../../src/utils/rideWinsEngine.ts';
import { DETERMINISTIC_POWER_MODEL } from '../services/stravaCompliance.ts';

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

const EVEREST_M = 8848.86;
const FAT_KJ_PER_KG = 7700;

function interpolatePercentile(value: number, anchors: Array<[number, number]>): number {
  if (value <= 0) return 0;
  for (let i = 0; i < anchors.length - 1; i++) {
    const [x0, y0] = anchors[i];
    const [x1, y1] = anchors[i + 1];
    if (value <= x1) {
      const t = (value - x0) / Math.max(1e-6, x1 - x0);
      return Math.round((y0 + t * (y1 - y0)) * 10) / 10;
    }
  }
  return anchors[anchors.length - 1][1];
}

function formatFatEquivZh(kj: number): string {
  const kg = kj / FAT_KJ_PER_KG;
  if (kg <= 0) return '—';
  if (kg < 1) return `≈ ${Math.round(kg * 1000)}g 脂肪热量当量`;
  return `≈ ${kg.toFixed(1)} kg 脂肪热量当量`;
}

function formatFatEquivEn(kj: number): string {
  const kg = kj / FAT_KJ_PER_KG;
  if (kg <= 0) return '—';
  if (kg < 1) return `≈ ${Math.round(kg * 1000)}g fat eq.`;
  return `≈ ${kg.toFixed(1)} kg fat eq.`;
}

function buildSourceReconciliationNote(acts: ActivityRecord[]): {
  stravaLinkedCount: number;
  icuOnlyCount: number;
  stravaLinkedDistKm: number;
  icuOnlyDistKm: number;
  noteZh: string | null;
  noteEn: string | null;
} {
  let stravaLinkedCount = 0;
  let icuOnlyCount = 0;
  let stravaLinkedDistKm = 0;
  let icuOnlyDistKm = 0;
  for (const a of acts) {
    if (a.stravaActivityId) {
      stravaLinkedCount++;
      stravaLinkedDistKm += a.distanceKm || 0;
    } else if (a.id.startsWith('icu_')) {
      icuOnlyCount++;
      icuOnlyDistKm += a.distanceKm || 0;
    }
  }
  stravaLinkedDistKm = Math.round(stravaLinkedDistKm);
  icuOnlyDistKm = Math.round(icuOnlyDistKm);
  const showNote = stravaLinkedCount > 0 && icuOnlyCount > 0 && icuOnlyDistKm >= 1;
  return {
    stravaLinkedCount,
    icuOnlyCount,
    stravaLinkedDistKm,
    icuOnlyDistKm,
    noteZh: showNote
      ? `含 ${icuOnlyCount} 场仅 ICU 未关联 Strava 记录（${icuOnlyDistKm.toLocaleString()} km）`
      : null,
    noteEn: showNote
      ? `Includes ${icuOnlyCount} ICU-only ride${icuOnlyCount === 1 ? '' : 's'} not on Strava (${icuOnlyDistKm.toLocaleString()} km)`
      : null,
  };
}

function buildRiderPersonaSnapshot(params: {
  profile: AthleteProfile;
  activities: ActivityRecord[];
  empiricalPool?: BenchmarkSample[];
  endDateYmd: string;
}) {
  const upTo = params.activities.filter((a) => a && (!a.date || a.date <= params.endDateYmd));
  const pool = params.empiricalPool || [];
  const hex = buildHexagonReport({
    profile: params.profile,
    activities: upTo,
    cohort: { gender: params.profile.gender, weightBand: 'ALL', ageGroup: 'ALL', province: '全国' },
    empiricalPool: pool,
    isPro: params.profile.membership === 'pro' || params.profile.membership === 'pro_race',
  });
  const ftp = Math.max(80, Math.round(Number(params.profile.ftp) || 200));
  const weightKg = Math.max(35, Number(params.profile.weightKg) || 65);
  const wKg = Math.round((ftp / weightKg) * 100) / 100;
  return {
    hex,
    riderTypeZh: hex.riderType,
    riderTypeEn: hex.riderTypeEn,
    overallPercentile: hex.overallPercentile,
    wKg,
    ftp,
    radarDimensions: hex.dimensions.map((d) => ({
      key: d.key,
      shortLabel: d.shortLabel,
      percentile: d.percentile,
    })),
    hasLargePool: pool.length >= 20,
  };
}

function markPeakBars(bars: PeriodicReviewBarPoint[]): PeriodicReviewBarPoint[] {
  const maxVal = Math.max(0, ...bars.map((b) => b.value));
  if (maxVal <= 0) return bars;
  return bars.map((b) => ({ ...b, peak: b.value === maxVal && b.value > 0 }));
}

function scanPeakCpWatts(acts: ActivityRecord[], keys: string[]): Record<string, { watts: number; ride?: ActivityRecord }> {
  const out: Record<string, { watts: number; ride?: ActivityRecord }> = {};
  for (const k of keys) {
    let best = 0;
    let bestRide: ActivityRecord | undefined;
    for (const a of acts) {
      const w = Number(a.cpWindows?.[k]?.watts || 0);
      if (w > best) {
        best = Math.round(w);
        bestRide = a;
      }
    }
    if (best > 0) out[k] = { watts: best, ride: bestRide };
  }
  return out;
}

function extractPeriodPeakWatts(acts: ActivityRecord[]): {
  w5s: number | null;
  w60s: number | null;
  w300s: number | null;
  w1200s: number | null;
} {
  const peaks = scanPeakCpWatts(acts, ['5', '60', '300', '1200']);
  return {
    w5s: peaks['5']?.watts ?? null,
    w60s: peaks['60']?.watts ?? null,
    w300s: peaks['300']?.watts ?? null,
    w1200s: peaks['1200']?.watts ?? null,
  };
}

const QUALIFIED_PR_WINDOWS: Array<{
  windowSec: PeriodicEarnedPrItem['windowSec'];
  key: '5' | '60' | '300' | '1200' | '3600';
  windowLabel: PeriodicEarnedPrItem['windowLabel'];
  ftpFactor: number;
}> = [
  { windowSec: 5, key: '5', windowLabel: '5s', ftpFactor: 2.35 },
  { windowSec: 60, key: '60', windowLabel: '1m', ftpFactor: 1.45 },
  { windowSec: 300, key: '300', windowLabel: '5m', ftpFactor: 1.12 },
  { windowSec: 1200, key: '1200', windowLabel: '20m', ftpFactor: 1.0 },
  { windowSec: 3600, key: '3600', windowLabel: '60m', ftpFactor: 0.92 },
];

const NP_HIGHLIGHT_FTP_FACTOR = 0.78;
const MIN_PRIOR_CP_BASELINE_RIDES = 3;

function hasAnyCpPowerData(a: ActivityRecord | null | undefined): boolean {
  if (!a || !a.cpWindows) return false;
  for (const w of QUALIFIED_PR_WINDOWS) {
    if (Number(a.cpWindows[w.key]?.watts || 0) > 0) return true;
  }
  return false;
}

function getQualifiedMinWatts(ftp: number, ftpFactor: number): number {
  const safeFtp = Math.max(80, Math.round(Number(ftp) || 200));
  return Math.round(safeFtp * ftpFactor);
}

/**
 * Strictly detect genuinely earned power PRs / 90d bests for a review period.
 * Gate 1: Physiological intensity floor relative to current FTP (never showcase weak efforts).
 * Gate 2: Real record comparison (never label a sub-record effort as a PR).
 */
export function detectQualifiedPeriodPrs(params: {
  period: PeriodicReviewPeriod;
  periodStart: string;
  periodEnd: string;
  periodActs: ActivityRecord[];
  allActivities: ActivityRecord[];
  ftp: number;
  weightKg: number;
}): PeriodicEarnedPrItem[] {
  const { period, periodStart, periodActs, allActivities, ftp, weightKg } = params;
  const safeFtp = Math.max(80, Math.round(Number(ftp) || 200));
  const safeWeightKg = Math.max(35, Number(weightKg) || 65);
  const periodKeys = QUALIFIED_PR_WINDOWS.map((w) => w.key);
  const periodPeaks = scanPeakCpWatts(periodActs, periodKeys);
  const results: PeriodicEarnedPrItem[] = [];

  if (period === 'yearly') {
    const allPeaks = scanPeakCpWatts(allActivities, periodKeys);
    for (const spec of QUALIFIED_PR_WINDOWS) {
      const yearWatts = periodPeaks[spec.key]?.watts || 0;
      const allYearsBest = allPeaks[spec.key]?.watts || 0;
      const minWatts = getQualifiedMinWatts(safeFtp, spec.ftpFactor);
      if (yearWatts >= minWatts && allYearsBest > 0 && yearWatts >= allYearsBest) {
        results.push({
          windowSec: spec.windowSec,
          windowLabel: spec.windowLabel,
          watts: yearWatts,
          wKg: Math.round((yearWatts / safeWeightKg) * 10) / 10,
          kind: 'all_time_pr',
          deltaWatts: null,
        });
      }
    }
    return results;
  }

  const priorAll = allActivities.filter((a) => a && a.date && a.date < periodStart);
  const priorAllCpCount = priorAll.filter(hasAnyCpPowerData).length;
  if (priorAllCpCount < MIN_PRIOR_CP_BASELINE_RIDES) {
    return [];
  }

  const prior90Start = addDaysYmd(periodStart, -90);
  const prior90 = priorAll.filter((a) => a.date >= prior90Start && a.date < periodStart);
  const prior90CpCount = prior90.filter(hasAnyCpPowerData).length;
  const allPriorPeaks = scanPeakCpWatts(priorAll, periodKeys);
  const prior90Peaks = scanPeakCpWatts(prior90, periodKeys);

  for (const spec of QUALIFIED_PR_WINDOWS) {
    const periodWatts = periodPeaks[spec.key]?.watts || 0;
    const minWatts = getQualifiedMinWatts(safeFtp, spec.ftpFactor);
    if (periodWatts < minWatts) continue;

    const allPriorBest = allPriorPeaks[spec.key]?.watts || 0;
    const prior90Best = prior90Peaks[spec.key]?.watts || 0;

    if (allPriorBest > 0 && periodWatts - allPriorBest >= 1) {
      results.push({
        windowSec: spec.windowSec,
        windowLabel: spec.windowLabel,
        watts: periodWatts,
        wKg: Math.round((periodWatts / safeWeightKg) * 10) / 10,
        kind: 'all_time_pr',
        deltaWatts: periodWatts - allPriorBest,
      });
    } else if (prior90CpCount >= MIN_PRIOR_CP_BASELINE_RIDES && prior90Best > 0 && periodWatts - prior90Best >= 1) {
      results.push({
        windowSec: spec.windowSec,
        windowLabel: spec.windowLabel,
        watts: periodWatts,
        wKg: Math.round((periodWatts / safeWeightKg) * 10) / 10,
        kind: '90d_best',
        deltaWatts: periodWatts - prior90Best,
      });
    }
  }

  return results;
}

function buildPeakWattsSummary(acts: ActivityRecord[], ftp: number): string {
  const safeFtp = Math.max(80, Math.round(Number(ftp) || 200));
  const peaks = scanPeakCpWatts(acts, QUALIFIED_PR_WINDOWS.map((w) => w.key));
  const parts: string[] = [];
  for (const spec of QUALIFIED_PR_WINDOWS) {
    if (spec.windowSec === 3600) continue;
    const watts = peaks[spec.key]?.watts || 0;
    if (watts >= getQualifiedMinWatts(safeFtp, spec.ftpFactor)) {
      parts.push(`${spec.windowLabel} ${watts}W`);
    }
  }
  return parts.slice(0, 3).join(' · ');
}

function buildRankWord(pct: number, hasLargePool: boolean): { zh: string; en: string } {
  const p = pct >= 90 ? pct.toFixed(1) : `${Math.round(pct)}`;
  return hasLargePool
    ? { zh: `全站 ${p}%`, en: `Top ${(100 - pct).toFixed(1)}%` }
    : { zh: `活跃车手 ${p}%`, en: `${p}th pct` };
}

function formatWeekLabel(weekStart: string, weekEnd: string): { labelZh: string; labelEn: string } {
  const range = `${formatShortMdDot(weekStart)}–${formatShortMdDot(weekEnd)}`;
  return {
    labelZh: `周报 · ${range}`,
    labelEn: `Weekly · ${range}`,
  };
}

function aggregateZoneSeconds(acts: ActivityRecord[]): Record<Zone, number> {
  const zoneSeconds: Record<Zone, number> = {
    Z1: 0,
    Z2: 0,
    Z3: 0,
    Z4: 0,
    Z5: 0,
    Z6: 0,
    Z7: 0,
  };
  for (const a of acts) {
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
  return zoneSeconds;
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

  const zoneSeconds = aggregateZoneSeconds(weekActs);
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
  empiricalPool?: BenchmarkSample[];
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

  const safeWeeklyFtp = Math.max(80, Math.round(Number(params.profile.ftp) || 200));
  const minHighlightNp = getQualifiedMinWatts(safeWeeklyFtp, NP_HIGHLIGHT_FTP_FACTOR);
  const weeklyEarnedPrs = detectQualifiedPeriodPrs({
    period: 'weekly',
    periodStart: weekStart,
    periodEnd: weekEnd,
    periodActs: cur.weekActs,
    allActivities: params.activities,
    ftp: safeWeeklyFtp,
    weightKg: params.profile.weightKg,
  });

  const peakHighlights: WeeklyReviewPayload['peakHighlights'] = [];
  if (maxNpWatts && maxNpWatts >= minHighlightNp && maxNpRideName) {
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

  // Only surface genuinely earned & physiologically qualified PRs / 90d bests
  const wkPeaksMap = scanPeakCpWatts(cur.weekActs, QUALIFIED_PR_WINDOWS.map((w) => w.key));
  for (const pr of [...weeklyEarnedPrs].reverse()) {
    const rideName = wkPeaksMap[String(pr.windowSec)]?.ride?.name;
    const isAllTime = pr.kind === 'all_time_pr';
    peakHighlights.unshift({
      labelZh: isAllTime
        ? `${pr.windowLabel} 破个人历史最佳`
        : `${pr.windowLabel} 破近 90 天新高`,
      labelEn: isAllTime
        ? `${pr.windowLabel} All-Time PR`
        : `${pr.windowLabel} 90d Best`,
      valueText:
        pr.deltaWatts !== null && pr.deltaWatts > 0
          ? `${pr.watts}W (+${pr.deltaWatts}W)`
          : `${pr.watts}W`,
      rideName,
    });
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
  const persona = buildRiderPersonaSnapshot({
    profile: params.profile,
    activities: params.activities,
    empiricalPool: params.empiricalPool,
    endDateYmd: weekEnd < todayYmd ? weekEnd : todayYmd,
  });
  const activeDaySet = new Set<string>([
    ...cur.weekActs.map((a) => a.date),
    ...cur.weekStrengths.map((s) => s.date),
  ]);
  const dayNamesZh = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
  const dayNamesEn = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
  const tssByDate = new Map<string, number>();
  for (const r of cur.weekActs) {
    tssByDate.set(r.date, Math.round((tssByDate.get(r.date) || 0) + (r.tss || 0)));
  }
  const rawBars: PeriodicReviewBarPoint[] = Array.from({ length: 7 }, (_, idx) => {
    const d = addDaysYmd(weekStart, idx);
    return {
      label: dayNamesZh[idx].slice(1),
      value: tssByDate.get(d) || 0,
      unit: 'TSS',
    };
  });
  const bars = markPeakBars(rawBars);
  let peakDayIdx = -1;
  let peakDayTss = 0;
  bars.forEach((b, idx) => {
    if (b.value > peakDayTss) {
      peakDayTss = b.value;
      peakDayIdx = idx;
    }
  });
  const wkPct = interpolatePercentile(cur.totalTss, [
    [0, 0],
    [80, 28],
    [180, 52],
    [300, 70],
    [450, 83],
    [600, 92],
    [800, 96.8],
    [1100, 99.1],
  ]);
  const wkRankWord = buildRankWord(wkPct, persona.hasLargePool);
  const rankBadgeZh =
    cur.totalTss > 0 ? `本周负荷超越${wkRankWord.zh}` : '本周负荷待累积';
  const rankBadgeEn =
    cur.totalTss > 0 ? `Weekly load ${wkRankWord.en}` : 'Baseline week';
  const weekHrs = (cur.durationSec / 3600).toFixed(1);
  const contextLineZh = `${weekKey.replace('-', ' · ')} · ${cur.ridesCount} 场骑行${cur.strengthCount > 0 ? ` · ${cur.strengthCount} 力量` : ''}`;
  const contextLineEn = `${weekKey.replace('-', ' · ')} · ${cur.ridesCount} ride${cur.ridesCount === 1 ? '' : 's'}${cur.strengthCount > 0 ? ` · ${cur.strengthCount} str` : ''}`;

  let headlineZh = '';
  let headlineEn = '';
  let posterHeadlineZh = '';
  let posterHeadlineEn = '';
  if (cur.ridesCount === 0 && cur.strengthCount === 0) {
    headlineZh = '本周留出休整窗口，下周重启有氧节奏';
    headlineEn = 'Recovery window open — ready to restart aerobic rhythm';
    posterHeadlineZh = '休整蓄力周，等待下一场出发。';
    posterHeadlineEn = 'Reset week, ready for the next ride.';
  } else if (cur.distanceKm >= 350 || cur.totalTss >= 550) {
    headlineZh = `单周 ${Math.round(cur.distanceKm)} km 高容量收官，耐力与强度双线在线`;
    headlineEn = `High-volume ${Math.round(cur.distanceKm)} km week — endurance & intensity aligned`;
    posterHeadlineZh = `单周 ${activeDaySet.size} 天出勤累计 ${Math.round(cur.distanceKm)} km（${cur.totalTss} TSS），扎实兑现高负荷。`;
    posterHeadlineEn = `${activeDaySet.size} active days, ${Math.round(cur.distanceKm)} km (${cur.totalTss} TSS) locked in.`;
  } else if (qualityCount >= 2) {
    headlineZh = `${activeDaySet.size} 天出勤完成 ${qualityCount} 场质量刺激，执行节奏清晰`;
    headlineEn = `${qualityCount} quality sessions across ${activeDaySet.size} active days`;
    posterHeadlineZh = `出勤 ${activeDaySet.size} 天完成 ${weekHrs} 小时（${cur.totalTss} TSS），${qualityCount} 场质量课稳定落袋。`;
    posterHeadlineEn = `${activeDaySet.size} active days, ${weekHrs}h (${cur.totalTss} TSS) with ${qualityCount} quality sessions.`;
  } else {
    headlineZh = `稳步完成 ${weekHrs} 小时骑行，${Math.round(cur.distanceKm)} km 有氧底座持续累积`;
    headlineEn = `Steady ${weekHrs}h aerobic block · ${Math.round(cur.distanceKm)} km logged`;
    posterHeadlineZh = `出勤 ${activeDaySet.size} 天累计 ${Math.round(cur.distanceKm)} km · ${cur.totalTss} TSS，训练连续性在线。`;
    posterHeadlineEn = `${activeDaySet.size} active days, ${Math.round(cur.distanceKm)} km · ${cur.totalTss} TSS.`;
  }

  let coachCopyZh = focusSummaryZh;
  let coachCopyEn = focusSummaryEn;
  const hasStrongPeakNp = Boolean(maxNpWatts && maxNpWatts >= minHighlightNp);
  if (cur.ridesCount > 0 && longestRide) {
    const longHr = (longestRide.movingSec / 3600).toFixed(1);
    const loadPhraseZh =
      tssDeltaPct !== null
        ? `（较上周${tssDeltaPct >= 0 ? ` +${tssDeltaPct}%` : ` ${tssDeltaPct}%`}）`
        : '';
    const loadPhraseEn =
      tssDeltaPct !== null
        ? ` (${tssDeltaPct >= 0 ? `+${tssDeltaPct}%` : `${tssDeltaPct}%`} vs prior week)`
        : '';
    const enduranceTailZh =
      cur.strainSplit.lowPct >= 65
        ? '低强度有氧占比扎实，负荷分配合理。'
        : qualityCount >= 2
          ? '容量之下仍保持稳定质量输出，抗疲劳表现不错。'
          : '训练节奏连贯，注意维持 48 小时强课间隔。';
    const npClauseZh =
      hasStrongPeakNp && maxNpWatts
        ? `，峰值 NP 达到 ${maxNpWatts}W（${(maxNpWatts / Math.max(35, persona.ftp / persona.wKg)).toFixed(2)} W/kg）`
        : '';
    const npClauseEn =
      hasStrongPeakNp && maxNpWatts ? ` with peak NP ${maxNpWatts}W` : '';
    coachCopyZh = `本周 ${activeDaySet.size} 天出勤累计 ${weekHrs} 小时、${cur.totalTss} TSS${loadPhraseZh}：最长单场完成 ${longHr} 小时 ${Math.round(longestRide.distanceKm)} km${npClauseZh}。${enduranceTailZh}`;
    coachCopyEn = `${activeDaySet.size} active days, ${weekHrs}h and ${cur.totalTss} TSS${loadPhraseEn}: longest ride hit ${longHr}h (${Math.round(longestRide.distanceKm)} km)${npClauseEn}. ${
      cur.strainSplit.lowPct >= 65
        ? 'Strong aerobic base discipline.'
        : 'Solid execution across the week.'
    }`;
  }

  const wkRecords: PeriodicReviewRecordItem[] = [];
  if (longestRide && longestRide.movingSec > 0) {
    wkRecords.push({
      labelZh: '本周耐力代表作',
      labelEn: 'Endurance Pick',
      subZh: `${formatShortMdDot(longestRide.date)} ${longestRide.name}`,
      subEn: `${formatShortMdDot(longestRide.date)} ${longestRide.name}`,
      valueText: `${longestRide.distanceKm.toFixed(1)} km · ${Math.round(longestRide.tss)} TSS`,
      activityId: longestRide.id,
    });
  }
  const bestNpRide = [...cur.weekActs].sort(
    (a, b) => (b.npWatts || b.avgWatts || 0) - (a.npWatts || a.avgWatts || 0)
  )[0];
  const bestRideNp = bestNpRide ? Math.round(bestNpRide.npWatts || bestNpRide.avgWatts || 0) : 0;
  if (bestNpRide && bestRideNp >= minHighlightNp && bestNpRide.id !== longestRide?.id) {
    wkRecords.push({
      labelZh: '本周强度代表作',
      labelEn: 'Intensity Pick',
      subZh: `${formatShortMdDot(bestNpRide.date)} ${bestNpRide.name}`,
      subEn: `${formatShortMdDot(bestNpRide.date)} ${bestNpRide.name}`,
      valueText: `${bestRideNp}W NP · IF ${bestNpRide.intensityFactor.toFixed(2)}`,
      activityId: bestNpRide.id,
    });
  }
  if (highestTssRide && highestTssRide.tss > 0 && highestTssRide.id !== longestRide?.id && highestTssRide.id !== bestNpRide?.id) {
    wkRecords.push({
      labelZh: '最高单场负荷',
      labelEn: 'Biggest Load',
      subZh: `${formatShortMdDot(highestTssRide.date)} ${highestTssRide.name}`,
      subEn: `${formatShortMdDot(highestTssRide.date)} ${highestTssRide.name}`,
      valueText: `${Math.round(highestTssRide.tss)} TSS · ${(highestTssRide.movingSec / 3600).toFixed(1)}h`,
      activityId: highestTssRide.id,
    });
  }
  if (cur.ridesCount > 0 && wkRecords.length < 3) {
    wkRecords.push({
      labelZh: '训练结构配比',
      labelEn: 'Intensity Mix',
      subZh: `低强 ${cur.strainSplit.lowPct}% · 甜区/阈值 ${cur.strainSplit.thresholdPct}% · 高强 ${cur.strainSplit.highPct}%`,
      subEn: `Z1–2 ${cur.strainSplit.lowPct}% · Z3–4 ${cur.strainSplit.thresholdPct}% · Z5+ ${cur.strainSplit.highPct}%`,
      valueText: cur.strainSplit.lowPct >= 65 ? '极化结构良好' : `${qualityCount} 场质量刺激`,
    });
  }
  const wkSourceNote = buildSourceReconciliationNote(cur.weekActs);
  const peakSummaryParts: string[] = [];
  if (hasStrongPeakNp && maxNpWatts) peakSummaryParts.push(`最高 NP ${maxNpWatts}W`);
  if (peakDayTss > 0) peakSummaryParts.push(`单日峰值 ${peakDayTss} TSS`);
  const wkPeakSummary = peakSummaryParts.join(' · ') || buildPeakWattsSummary(cur.weekActs, persona.ftp);

  const editorial: PeriodicReviewEditorialMeta = {
    riderTypeZh: persona.riderTypeZh,
    riderTypeEn: persona.riderTypeEn,
    overallPercentile: persona.overallPercentile,
    wKg: persona.wKg,
    ftp: persona.ftp,
    radarDimensions: persona.radarDimensions,
    rankBadgeZh,
    rankBadgeEn,
    contextLineZh,
    contextLineEn,
    headlineZh,
    headlineEn,
    coachCopyZh,
    coachCopyEn,
    posterHeadlineZh,
    posterHeadlineEn,
    chartTitleZh: `本周 7 天负荷分布 · 共 ${cur.totalTss} TSS`,
    chartTitleEn: `7-Day TSS Rhythm · ${cur.totalTss} TSS`,
    chartPeakZh:
      peakDayIdx >= 0 ? `${dayNamesZh[peakDayIdx]}最高 ${peakDayTss} TSS` : '暂无负荷',
    chartPeakEn:
      peakDayIdx >= 0 ? `${dayNamesEn[peakDayIdx]} peak ${peakDayTss} TSS` : 'No load',
    bars,
    records: wkRecords.slice(0, 3),
    peakSummaryText: wkPeakSummary,
    earnedPrs: weeklyEarnedPrs,
    peakWatts: extractPeriodPeakWatts(cur.weekActs),
    sourceNoteZh: wkSourceNote.noteZh,
    sourceNoteEn: wkSourceNote.noteEn,
  };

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
    editorial,
  };
}

/**
 * Cross-source stable daily ride fingerprint so upgrading a ride from Strava Webhook (`strava_xxx`)
 * to Intervals.icu (`icu_xxx` carrying the same `stravaActivityId`) or merging a local `.fit` file
 * with ICU (`startEpochSec` within the same 5-minute window) preserves the exact same `dailySig`.
 */
export function canonicalDailyRideKey(
  a: Pick<ActivityRecord, 'id' | 'stravaActivityId' | 'startEpochSec'>
): string {
  const stravaId = a.stravaActivityId ? String(a.stravaActivityId).trim() : '';
  if (stravaId) return `strava:${stravaId}`;
  if (typeof a.startEpochSec === 'number' && Number.isFinite(a.startEpochSec) && a.startEpochSec > 0) {
    return `start:${Math.round(a.startEpochSec / 300)}`;
  }
  return String(a.id || '').trim();
}

export function computeDailyReportSig(dateYmd: string, rideIds: string[]): string {
  const cleanIds = Array.from(new Set(rideIds.map((id) => String(id || '').trim()).filter(Boolean))).sort();
  return `${dateYmd}:${cleanIds.join(',')}`;
}

export function computeDailyReportSigFromActivities(
  dateYmd: string,
  rides: Array<Pick<ActivityRecord, 'id' | 'stravaActivityId' | 'startEpochSec'>>
): string {
  return computeDailyReportSig(
    dateYmd,
    (rides || []).map((r) => canonicalDailyRideKey(r)).filter(Boolean)
  );
}

export function pruneDismissedDailySigs(
  sigs: string[] | undefined,
  todayYmd: string
): string[] {
  const cutoff = addDaysYmd(todayYmd, -14);
  return Array.from(
    new Set(
      (sigs || [])
        .map((s) => String(s || '').trim())
        .filter((s) => /^\d{4}-\d{2}-\d{2}:.+/.test(s) && s.slice(0, 10) >= cutoff)
    )
  ).slice(-40);
}

export function resolveDailyReviewDefaultDate(params: {
  todayYmd: string;
  dateYmd?: string;
  activities: ActivityRecord[];
  strengthActivities?: StrengthActivityRecord[];
  nutritionLogs?: Record<string, MealLogEntry[]>;
}): string {
  if (params.dateYmd && /^\d{4}-\d{2}-\d{2}$/.test(params.dateYmd)) {
    return params.dateYmd;
  }
  const strengthActivities = params.strengthActivities || [];
  const nutritionLogs = params.nutritionLogs || {};
  const hasToday =
    params.activities.some((a) => a && a.date === params.todayYmd) ||
    strengthActivities.some((s) => s && s.date === params.todayYmd) ||
    (nutritionLogs[params.todayYmd]?.length || 0) > 0;
  if (hasToday) return params.todayYmd;
  const cutoff = addDaysYmd(params.todayYmd, -14);
  const latestAct = [...params.activities]
    .filter((a) => a && a.date <= params.todayYmd && a.date >= cutoff)
    .sort((a, b) => b.date.localeCompare(a.date))[0];
  return latestAct?.date || params.todayYmd;
}

export function parseRideReviewSections(
  rawText?: string | null
): ParsedRideReviewSections | null {
  if (typeof rawText !== 'string') return null;
  const clean = rawText
    .replace(/\r\n/g, '\n')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/__([^_\n]+)__/g, '$1')
    .trim();
  if (!clean) return null;

  let verdict: string | null = null;
  let observation: string | null = null;
  let next: string | null = null;
  const extras: string[] = [];

  for (const rawLine of clean.split(/\n+/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const m = line.match(/^([^：:]{2,14})[：:]\s*(.+)$/);
    if (!m) {
      extras.push(line);
      continue;
    }
    const label = m[1].trim().toLowerCase();
    const content = m[2].trim();
    if (!content) continue;
    if (/^(定调|verdict|总结|点评)$/.test(label)) {
      verdict = verdict ? `${verdict} ${content}` : content;
    } else if (/^(观察|key read|read|亮点|执行|数据观察)$/.test(label)) {
      observation = observation ? `${observation} ${content}` : content;
    } else if (/^(衔接|next|建议|下一步|恢复)$/.test(label)) {
      next = next ? `${next} ${content}` : content;
    } else {
      extras.push(line);
    }
  }

  if (!verdict && !observation && !next && extras.length === 0) return null;
  if (!verdict && !observation && !next) {
    return { verdict: extras[0] || null, observation: extras.slice(1).join(' ') || null, next: null, extra: null };
  }
  return {
    verdict,
    observation,
    next,
    extra: extras.length > 0 ? extras.join('；') : null,
  };
}

function summarizeRideWorkBlocks(act: ActivityRecord, ftp: number): string | null {
  const blocks = Array.isArray(act.workBlocks) ? act.workBlocks.filter((b) => b && b.durationSec >= 120) : [];
  if (blocks.length === 0) return null;
  const safeFtp = Math.max(80, ftp || 200);
  const topBlocks = [...blocks]
    .sort((a, b) => (b.avgWatts || 0) * (b.durationSec || 0) - (a.avgWatts || 0) * (a.durationSec || 0))
    .slice(0, 3);
  if (topBlocks.length >= 2) {
    const first = topBlocks[0];
    const avgDurMin = Math.max(
      1,
      Math.round(topBlocks.reduce((s, b) => s + b.durationSec, 0) / topBlocks.length / 60)
    );
    const avgW = Math.round(topBlocks.reduce((s, b) => s + b.avgWatts, 0) / topBlocks.length);
    const avgPct = Math.round((avgW / safeFtp) * 100);
    if (Math.abs(first.avgWatts - avgW) <= 18) {
      return `${blocks.length}段做功 · 代表 ${topBlocks.length}×${avgDurMin}m @ ${avgW}W (${avgPct}% FTP)`;
    }
  }
  const best = topBlocks[0];
  const mins = Math.max(1, Math.round(best.durationSec / 60));
  const w = Math.round(best.avgWatts);
  const pct = Math.round(best.pctFtp ?? (best.avgWatts / safeFtp) * 100);
  return `主做功块 ${mins}m @ ${w}W (${pct}% FTP)`;
}

function truncatePosterLine(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  const cut = clean.slice(0, maxLen);
  const punctIdx = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('！'), cut.lastIndexOf('；'), cut.lastIndexOf('. '));
  if (punctIdx >= Math.floor(maxLen * 0.5)) {
    return cut.slice(0, punctIdx + 1).trim();
  }
  return `${cut.replace(/[，,、；;\s]+$/, '')}…`;
}

export function resolveDailyReportBanner(params: {
  nowMs?: number;
  profile: AthleteProfile;
  activities: ActivityRecord[];
  dismissedDailyReportSigs?: string[];
}): DailyReportBannerInfo | null {
  const { todayYmd } = getCstDateAndHour(params.nowMs);
  const todayRides = params.activities
    .filter((a) => a && a.date === todayYmd)
    .sort((a, b) => (b.tss || b.movingSec || 0) - (a.tss || a.movingSec || 0));
  if (todayRides.length === 0) return null;

  const dailySig = computeDailyReportSigFromActivities(todayYmd, todayRides);
  const legacySig = computeDailyReportSig(todayYmd, todayRides.map((a) => a.id));
  const dismissedSet = new Set(pruneDismissedDailySigs(params.dismissedDailyReportSigs, todayYmd));
  const dismissed = dismissedSet.has(dailySig) || dismissedSet.has(legacySig);

  const durationSec = todayRides.reduce((s, a) => s + (a.movingSec || 0), 0);
  const totalTss = Math.round(todayRides.reduce((s, a) => s + (a.tss || 0), 0));
  const maxNp = todayRides.reduce((m, a) => Math.max(m, Math.round(a.npWatts || a.avgWatts || 0)), 0);
  const maxNpWatts = maxNp > 0 ? maxNp : null;

  let topWinBadgeZh: string | null = null;
  let topWinBadgeEn: string | null = null;
  for (const r of todayRides) {
    const winRes = detectRideExecutionWins(r, params.activities, params.profile.ftp);
    if (winRes.wins.length > 0) {
      topWinBadgeZh = winRes.wins[0].badgeZh;
      topWinBadgeEn = winRes.wins[0].badgeEn;
      break;
    }
  }

  const mainRide = todayRides[0];
  const mins = Math.round(durationSec / 60);
  const durStr = durationSec >= 3600 ? `${(durationSec / 3600).toFixed(1)}h` : `${mins}m`;
  const headlineZh =
    todayRides.length >= 2
      ? `今日 ${todayRides.length} 场训练日报已生成（${durStr} · ${totalTss} TSS）`
      : `今日骑后日报已生成：${mainRide.name}（${durStr} · ${totalTss} TSS）`;
  const headlineEn =
    todayRides.length >= 2
      ? `Today's ${todayRides.length}-ride report is ready (${durStr} · ${totalTss} TSS)`
      : `Today's ride report is ready: ${mainRide.name} (${durStr} · ${totalTss} TSS)`;

  return {
    date: todayYmd,
    dailySig,
    ridesCount: todayRides.length,
    durationSec,
    totalTss,
    maxNpWatts,
    topWinBadgeZh,
    topWinBadgeEn,
    headlineZh,
    headlineEn,
    dismissed,
    shouldShow: !dismissed,
  };
}

export function buildDailyReviewPayload(params: {
  nowMs?: number;
  dateYmd?: string;
  locale?: 'zh' | 'en';
  profile: AthleteProfile;
  activities: ActivityRecord[];
  strengthActivities?: StrengthActivityRecord[];
  activePlan?: TrainingPlan | null;
  scheduledWorkouts?: ScheduledWorkoutItem[];
  nutritionGoal?: NutritionGoal;
  customDeficitKcal?: number | null;
  dynamicDeficitProtectQuality?: boolean;
  nutritionLogs?: Record<string, MealLogEntry[]>;
  empiricalPool?: BenchmarkSample[];
}): DailyReviewPayload {
  const { todayYmd } = getCstDateAndHour(params.nowMs);
  const strengthActivities = params.strengthActivities || [];
  const scheduledWorkouts = params.scheduledWorkouts || [];
  const nutritionGoal = params.nutritionGoal || 'maintain';
  const nutritionLogs = params.nutritionLogs || {};

  // Default to today if active today, else most recent ride/strength day within 14 days, else today
  const date = resolveDailyReviewDefaultDate({
    todayYmd,
    dateYmd: params.dateYmd,
    activities: params.activities,
    strengthActivities,
    nutritionLogs,
  });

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

  // Sort by importance (TSS desc, then duration desc) so key workout leads multi-ride reviews
  const dayActs = params.activities
    .filter((a) => a && a.date === date)
    .sort((a, b) => {
      const tssDiff = (b.tss || 0) - (a.tss || 0);
      if (Math.abs(tssDiff) >= 3) return tssDiff;
      const secDiff = (b.movingSec || 0) - (a.movingSec || 0);
      if (secDiff !== 0) return secDiff;
      return (b.startEpochSec || 0) - (a.startEpochSec || 0);
    });
  const dayStrengths = strengthActivities.filter((s) => s && s.date === date);
  const dayMeals = (nutritionLogs[date] || []).filter(Boolean);
  const dailySig = dayActs.length > 0 ? computeDailyReportSigFromActivities(date, dayActs) : undefined;
  const isMultiRide = dayActs.length >= 2;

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
  const remainingKcal = Math.round(budget.targetKcal - consumedKcal);

  const planned = cal.plannedEntries.filter((p) => p.status !== 'skipped');
  const completedPlannedCount = planned.filter((p) => p.status === 'completed').length;
  const totalPlannedCount = planned.length;

  const totalTss = Math.round(dayActs.reduce((s, a) => s + (a.tss || 0), 0));
  const totalDaySec = dayActs.reduce((s, a) => s + (a.movingSec || 0), 0);
  const totalDayDistKm = Math.round(dayActs.reduce((s, a) => s + (a.distanceKm || 0), 0) * 10) / 10;
  const totalDayKj = Math.round(dayActs.reduce((s, a) => s + (a.workKj || 0), 0));
  const mainRide = dayActs[0] || null;

  // Hydrate per-ride deep review string, structured sections, and earned execution wins
  const enrichedRideItems: PeriodicReviewRideItem[] = dayActs.map((a) => {
    const rawReview = typeof a.aiReview === 'string' ? a.aiReview.trim() : '';
    const sections = parseRideReviewSections(rawReview);
    const winsReport = detectRideExecutionWins(a, params.activities, params.profile.ftp);
    const winBadges: RideReviewWinBadge[] = winsReport.wins.map((w) => ({
      id: w.id,
      tone: w.tone,
      badgeZh: w.badgeZh,
      badgeEn: w.badgeEn,
      praiseZh: w.praiseZh,
      praiseEn: w.praiseEn,
    }));
    const legacyObjSummary =
      !rawReview && a.aiReview && typeof a.aiReview === 'object'
        ? String((a.aiReview as { summary?: string }).summary || '').trim() || null
        : null;
    const summaryText = sections?.verdict || (rawReview ? rawReview.split(/\n+/)[0]?.slice(0, 140) : null) || legacyObjSummary;
    const isDet = Boolean(a.isStravaDerived) || a.aiReviewModel === DETERMINISTIC_POWER_MODEL;
    return {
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
      decouplingPct: typeof a.decouplingPct === 'number' && Number.isFinite(a.decouplingPct) ? Math.round(a.decouplingPct * 10) / 10 : null,
      workBlocksSummary: summarizeRideWorkBlocks(a, params.profile.ftp),
      aiReviewSummary: summaryText || null,
      aiReviewText: rawReview || null,
      aiReviewSections: sections,
      aiReviewModel: a.aiReviewModel || null,
      aiReviewIsDeterministic: rawReview ? isDet : undefined,
      wins: winBadges,
      topSpotlightZh: winsReport.topSpotlightZh,
      topSpotlightEn: winsReport.topSpotlightEn,
    };
  });

  const mainItem = enrichedRideItems[0] || null;
  const topDayWin =
    enrichedRideItems.flatMap((r) => r.wins || [])[0] || null;
  const topSpotlightZh = mainItem?.topSpotlightZh || enrichedRideItems.find((r) => r.topSpotlightZh)?.topSpotlightZh || null;
  const topSpotlightEn = mainItem?.topSpotlightEn || enrichedRideItems.find((r) => r.topSpotlightEn)?.topSpotlightEn || null;

  let headlineZh = '';
  let headlineEn = '';
  if (dayActs.length === 1 && mainRide && mainItem) {
    const mins = Math.round(totalDaySec / 60);
    const durShort = totalDaySec >= 3600 ? `${(totalDaySec / 3600).toFixed(1)}h` : `${mins}m`;
    const npMain = mainItem.npWatts;
    headlineZh = topDayWin
      ? `${topDayWin.badgeZh} · ${durShort} ${mainRide.name}`
      : npMain > 0
        ? `${durShort} ${mainRide.name}稳压 ${npMain}W NP（IF ${mainRide.intensityFactor.toFixed(2)}）`
        : `${durShort} ${mainRide.name}（${totalTss} TSS）`;
    headlineEn = topDayWin
      ? `${topDayWin.badgeEn} · ${durShort} ${mainRide.name}`
      : npMain > 0
        ? `${durShort} ${mainRide.name} at ${npMain}W NP (IF ${mainRide.intensityFactor.toFixed(2)})`
        : `${durShort} ${mainRide.name} (${totalTss} TSS)`;
  } else if (dayActs.length >= 2) {
    const hrsLabel = totalDaySec >= 3600 ? `${(totalDaySec / 3600).toFixed(1)}h` : `${Math.round(totalDaySec / 60)}m`;
    headlineZh = `当日 ${dayActs.length} 场骑行合计 ${hrsLabel} · ${totalDayDistKm.toFixed(1)} km · ${totalTss} TSS${
      dayStrengths.length > 0 ? ` + ${dayStrengths.length} 次力量` : ''
    }`;
    headlineEn = `${dayActs.length} rides · ${hrsLabel} · ${totalDayDistKm.toFixed(1)} km · ${totalTss} TSS${
      dayStrengths.length > 0 ? ` + ${dayStrengths.length} strength` : ''
    }`;
  } else if (dayStrengths.length > 0) {
    headlineZh = `力量训练日 · ${dayStrengths.map((s) => `${s.name} ${s.durationMin}m`).join(' / ')}`;
    headlineEn = `Strength day · ${dayStrengths.map((s) => `${s.name} ${s.durationMin}m`).join(' / ')}`;
  } else {
    headlineZh = '休息 / 未记录训练日';
    headlineEn = 'Rest / no training logged';
  }

  const persona = buildRiderPersonaSnapshot({
    profile: params.profile,
    activities: params.activities,
    empiricalPool: params.empiricalPool,
    endDateYmd: date,
  });
  const dayPct = interpolatePercentile(totalTss, [
    [0, 0],
    [30, 28],
    [60, 50],
    [95, 70],
    [135, 84],
    [180, 93],
    [250, 97.5],
    [350, 99.2],
  ]);
  const dayRank = buildRankWord(dayPct, persona.hasLargePool);
  const cpKeys: Array<{ key: string; label: string }> = [
    { key: '5', label: '5s' },
    { key: '60', label: '1m' },
    { key: '300', label: '5m' },
    { key: '1200', label: '20m' },
    { key: '3600', label: '60m' },
  ];
  const cutoff365 = addDaysYmd(date, -364);
  const annualRef = params.activities.filter((a) => a && a.date >= cutoff365 && a.date <= date);
  const dayPeaks = scanPeakCpWatts(dayActs, cpKeys.map((c) => c.key));
  const bestPeaks = scanPeakCpWatts(annualRef.length > 0 ? annualRef : params.activities, cpKeys.map((c) => c.key));
  let dayBars: PeriodicReviewBarPoint[] = [];
  let chartTitleZh = '各时长功率（占个人最佳）';
  let chartTitleEn = 'Power vs 365d Personal Best';
  let chartPeakZh = '暂无 1Hz 功率流';
  let chartPeakEn = 'No 1Hz power stream';

  const cpRatioBars = cpKeys.map(({ key, label }) => {
    const curW = dayPeaks[key]?.watts || 0;
    const refW = bestPeaks[key]?.watts || 0;
    const pct = curW > 0 && refW > 0 ? Math.min(100, Math.round((curW / refW) * 100)) : 0;
    return { label, value: pct, unit: '%' };
  });
  if (cpRatioBars.filter((b) => b.value > 0).length >= 2) {
    dayBars = markPeakBars(cpRatioBars);
    const bestBar = [...dayBars].sort((a, b) => b.value - a.value)[0];
    if (bestBar && bestBar.value > 0) {
      chartPeakZh = `${bestBar.label} 达年度最佳 ${bestBar.value}%`;
      chartPeakEn = `${bestBar.label} at ${bestBar.value}% of best`;
    }
  } else if (mainRide?.zoneSeconds) {
    const zs = mainRide.zoneSeconds;
    const zTotal = Math.max(1, Object.values(zs).reduce((s, v) => s + (v || 0), 0));
    const zKeys: Zone[] = ['Z1', 'Z2', 'Z3', 'Z4', 'Z5', 'Z6'];
    dayBars = markPeakBars(
      zKeys.map((z) => ({
        label: z,
        value: Math.round(((zs[z] || 0) / zTotal) * 100),
        unit: '%',
      }))
    );
    chartTitleZh = '主课功率区间占比';
    chartTitleEn = 'Power Zone Share';
    const topZ = [...dayBars].sort((a, b) => b.value - a.value)[0];
    chartPeakZh = topZ ? `${topZ.label} 占比最高 ${topZ.value}%` : '';
    chartPeakEn = topZ ? `${topZ.label} ${topZ.value}%` : '';
  } else {
    dayBars = cpRatioBars;
  }

  const mainNp = mainRide ? Math.round(mainRide.npWatts || mainRide.avgWatts || 0) : 0;
  const mainWkg = mainNp > 0 ? (mainNp / Math.max(35, params.profile.weightKg || 65)).toFixed(2) : '0.00';
  const mainHr = mainRide?.avgHr ?? null;
  const mainDec = mainRide?.decouplingPct ?? null;

  // Build Daily Synthesis (used directly for multi-ride days & fallback for unreviewed rides)
  let dailySynthesisZh = '';
  let dailySynthesisEn = '';
  if (isMultiRide && mainItem) {
    const others = enrichedRideItems.slice(1);
    const otherNamesZh = others
      .map((r) => `「${r.name}」${Math.round(r.movingSec / 60)}m/${r.tss}TSS`)
      .join('、');
    const otherNamesEn = others
      .map((r) => `${r.name} (${Math.round(r.movingSec / 60)}m / ${r.tss} TSS)`)
      .join(', ');
    const structureZh = mainItem.countsAsQuality
      ? `结构呈「主课 + 辅助」组合：主课「${mainItem.name}」（${Math.round(mainItem.movingSec / 60)}m · ${mainItem.npWatts > 0 ? `${mainItem.npWatts}W NP · ` : ''}${mainItem.tss} TSS），搭配 ${otherNamesZh}。`
      : `全天分 ${enrichedRideItems.length} 段完成容量积累，主段「${mainItem.name}」（${Math.round(mainItem.movingSec / 60)}m · ${mainItem.tss} TSS），配合 ${otherNamesZh}。`;
    const structureEn = mainItem.countsAsQuality
      ? `Split structure: key session "${mainItem.name}" (${Math.round(mainItem.movingSec / 60)}m · ${mainItem.tss} TSS) paired with ${otherNamesEn}.`
      : `Accumulated across ${enrichedRideItems.length} rides, led by "${mainItem.name}" (${Math.round(mainItem.movingSec / 60)}m · ${mainItem.tss} TSS) plus ${otherNamesEn}.`;
    const strTailZh =
      dayStrengths.length > 0
        ? `另叠加 ${dayStrengths.length} 次力量训练（${dayStrengths.map((s) => `${s.name} ${s.durationMin}m`).join('、')}）。`
        : '';
    const strTailEn =
      dayStrengths.length > 0
        ? ` Plus ${dayStrengths.length} strength session (${dayStrengths.map((s) => `${s.name} ${s.durationMin}m`).join(', ')}).`
        : '';
    const nutTailZh =
      dayMeals.length > 0
        ? `全天总做功 ${totalDayKj.toLocaleString()} kJ，已记饮食 ${consumedKcal.toLocaleString()} / ${budget.targetKcal.toLocaleString()} kcal（余量 ${remainingKcal.toLocaleString()} kcal）。`
        : `全天总做功 ${totalDayKj.toLocaleString()} kJ，建议补足碳水与蛋白覆盖今日目标 ${budget.targetKcal.toLocaleString()} kcal。`;
    const nutTailEn =
      dayMeals.length > 0
        ? `Total work ${totalDayKj.toLocaleString()} kJ; nutrition logged ${consumedKcal}/${budget.targetKcal} kcal (${remainingKcal} left).`
        : `Total work ${totalDayKj.toLocaleString()} kJ; refuel toward ${budget.targetKcal} kcal.`;
    const anyQuality = enrichedRideItems.some((r) => r.countsAsQuality);
    const recTailZh =
      totalTss >= 140 || (anyQuality && totalTss >= 100)
        ? '今日综合负荷偏高，明天建议安排轻松 Z1/Z2 排酸或全休，拉足睡眠。'
        : '全天多场节奏可控，留意两场之间的糖原回填，明天可按体感推进。';
    const recTailEn =
      totalTss >= 140 || (anyQuality && totalTss >= 100)
        ? 'Combined daily load is high — keep tomorrow easy Z1/Z2 or full rest.'
        : 'Combined load stays manageable; top up glycogen and check legs tomorrow.';
    dailySynthesisZh = `${structureZh}${strTailZh}${nutTailZh}${recTailZh}`;
    dailySynthesisEn = `${structureEn}${strTailEn} ${nutTailEn} ${recTailEn}`;
  } else if (dayActs.length === 1 && mainRide && mainItem) {
    dailySynthesisZh =
      mainItem.aiReviewText ||
      `${topSpotlightZh ? `${topSpotlightZh} ` : ''}今日「${mainRide.name}」完成 ${(mainRide.movingSec / 3600).toFixed(1)} 小时（${mainRide.distanceKm.toFixed(1)} km · ${totalTss} TSS · ${totalDayKj.toLocaleString()} kJ）${
        mainNp > 0 ? `，标准化功率 ${mainNp}W（${mainWkg} W/kg，IF ${mainRide.intensityFactor.toFixed(2)}）` : ''
      }${mainDec !== null ? `，功率心率解耦 ${mainDec.toFixed(1)}%` : ''}${mainHr ? `，均心率 ${mainHr} bpm` : ''}。${
        dayMeals.length > 0
          ? `当日已记录饮食 ${consumedKcal} / ${budget.targetKcal} kcal（余量 ${remainingKcal} kcal）。`
          : '骑后及时补足碳水与蛋白，巩固本场训练适应。'
      }`;
    dailySynthesisEn =
      mainItem.aiReviewText ||
      `${topSpotlightEn ? `${topSpotlightEn} ` : ''}${mainRide.name}: ${(mainRide.movingSec / 3600).toFixed(1)}h (${mainRide.distanceKm.toFixed(1)} km · ${totalTss} TSS)${
        mainNp > 0 ? `, ${mainNp}W NP (${mainWkg} W/kg, IF ${mainRide.intensityFactor.toFixed(2)})` : ''
      }${mainDec !== null ? `, decoupling ${mainDec.toFixed(1)}%` : ''}.`;
  } else if (dayStrengths.length > 0) {
    dailySynthesisZh = `今天完成 ${dayStrengths.map((s) => `${s.name} ${s.durationMin}m`).join('、')}，兼顾下肢稳定性与骑行力量输出。`;
    dailySynthesisEn = `Logged ${dayStrengths.map((s) => `${s.name} ${s.durationMin}m`).join(', ')}.`;
  } else {
    dailySynthesisZh = '今日无骑行负荷记录，适合主动恢复、拉伸与充足睡眠。';
    dailySynthesisEn = 'Rest day — prioritize recovery, mobility, and fueling.';
  }

  const edHeadlineZh = headlineZh;
  const edHeadlineEn = headlineEn;
  const edCopyZh = dayActs.length === 1 && mainItem?.aiReviewText ? mainItem.aiReviewText : dailySynthesisZh;
  const edCopyEn = dayActs.length === 1 && mainItem?.aiReviewText ? mainItem.aiReviewText : dailySynthesisEn;

  const singleVerdict = mainItem?.aiReviewSections?.verdict || null;
  const posterHeadlineZh =
    dayActs.length === 1 && singleVerdict
      ? truncatePosterLine(singleVerdict, 72)
      : isMultiRide
        ? `${dayActs.length} 场累计 ${(totalDaySec / 3600).toFixed(1)}h · ${totalDayDistKm.toFixed(1)} km · ${totalTss} TSS${mainNp > 0 ? `，主课稳压 ${mainNp}W NP。` : '。'}`
        : mainRide && mainNp > 0
          ? `主课 ${(mainRide.movingSec / 3600).toFixed(1)}h 稳压 ${mainNp}W NP（IF ${mainRide.intensityFactor.toFixed(2)}），累计 ${totalTss} TSS。`
          : headlineZh;
  const posterHeadlineEn =
    dayActs.length === 1 && singleVerdict
      ? truncatePosterLine(singleVerdict, 118)
      : isMultiRide
        ? `${dayActs.length} rides totaling ${(totalDaySec / 3600).toFixed(1)}h · ${totalDayDistKm.toFixed(1)} km · ${totalTss} TSS.`
        : mainRide && mainNp > 0
          ? `${(mainRide.movingSec / 3600).toFixed(1)}h at ${mainNp}W NP (IF ${mainRide.intensityFactor.toFixed(2)}), ${totalTss} TSS.`
          : headlineEn;

  const dayRecords: PeriodicReviewRecordItem[] = dayActs.slice(0, isMultiRide ? 4 : 3).map((a, idx) => ({
    labelZh: isMultiRide && idx === 0 ? '核心主课' : a.countsAsQuality ? '质量主课' : '当日骑行',
    labelEn: isMultiRide && idx === 0 ? 'Key Ride' : a.countsAsQuality ? 'Key Session' : 'Ride',
    subZh: a.name,
    subEn: a.name,
    valueText: `${Math.round(a.npWatts || a.avgWatts)}W NP · ${Math.round(a.tss)} TSS`,
    activityId: a.id,
  }));
  if (!isMultiRide && mainRide && mainNp > 0 && dayRecords.length < 3) {
    dayRecords.push({
      labelZh: '功体比表现',
      labelEn: 'Power / Weight',
      subZh: `${params.profile.weightKg} kg · FTP ${persona.ftp}W`,
      subEn: `${params.profile.weightKg} kg · FTP ${persona.ftp}W`,
      valueText: `${mainWkg} W/kg`,
    });
  }

  const dailyEarnedPrs = detectQualifiedPeriodPrs({
    period: 'daily',
    periodStart: date,
    periodEnd: date,
    periodActs: dayActs,
    allActivities: params.activities,
    ftp: persona.ftp,
    weightKg: params.profile.weightKg,
  });
  const dailyMinHighlightNp = getQualifiedMinWatts(persona.ftp, NP_HIGHLIGHT_FTP_FACTOR);

  const editorial: PeriodicReviewEditorialMeta = {
    riderTypeZh: persona.riderTypeZh,
    riderTypeEn: persona.riderTypeEn,
    overallPercentile: persona.overallPercentile,
    wKg: persona.wKg,
    ftp: persona.ftp,
    radarDimensions: persona.radarDimensions,
    rankBadgeZh: totalTss > 0 ? `当日负荷超越${dayRank.zh}` : '主动恢复日',
    rankBadgeEn: totalTss > 0 ? `Daily load ${dayRank.en}` : 'Recovery day',
    contextLineZh: `${date}${isMultiRide ? ` · ${dayActs.length} 场骑行` : mainRide?.countsAsQuality ? ' · 质量训练日' : dayStrengths.length > 0 ? ' · 力量训练日' : ''}`,
    contextLineEn: `${date}${isMultiRide ? ` · ${dayActs.length} rides` : mainRide?.countsAsQuality ? ' · Quality Day' : dayStrengths.length > 0 ? ' · Strength Day' : ''}`,
    headlineZh: edHeadlineZh,
    headlineEn: edHeadlineEn,
    coachCopyZh: edCopyZh,
    coachCopyEn: edCopyEn,
    posterHeadlineZh,
    posterHeadlineEn,
    chartTitleZh,
    chartTitleEn,
    chartPeakZh,
    chartPeakEn,
    bars: dayBars,
    records: dayRecords,
    peakSummaryText:
      buildPeakWattsSummary(dayActs, persona.ftp) ||
      (mainNp >= dailyMinHighlightNp ? `NP ${mainNp}W (${mainWkg} W/kg) · ${totalDayKj.toLocaleString()} kJ` : `${totalDayKj.toLocaleString()} kJ`),
    earnedPrs: dailyEarnedPrs,
    peakWatts: extractPeriodPeakWatts(dayActs),
  };

  return {
    date,
    today: todayYmd,
    canGoNext: date < todayYmd,
    dailySig,
    isMultiRide,
    rides: enrichedRideItems,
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
    dailySynthesisZh,
    dailySynthesisEn,
    topSpotlightZh,
    topSpotlightEn,
    editorial,
  };
}

export function resolveDefaultMonthlyReviewKey(params: {
  todayYmd: string;
  activities: ActivityRecord[];
  strengthActivities?: StrengthActivityRecord[];
}): string {
  const currentMonthKey = getMonthKey(params.todayYmd);
  const prevMonthKey = shiftMonthKey(currentMonthKey, -1);
  const strength = params.strengthActivities || [];
  const hasCurMonth =
    params.activities.some((a) => a?.date?.startsWith(currentMonthKey)) ||
    strength.some((s) => s?.date?.startsWith(currentMonthKey));
  if (hasCurMonth) return currentMonthKey;
  const hasPrevMonth =
    params.activities.some((a) => a?.date?.startsWith(prevMonthKey)) ||
    strength.some((s) => s?.date?.startsWith(prevMonthKey));
  return hasPrevMonth ? prevMonthKey : currentMonthKey;
}

export function resolveDefaultAnnualReviewYear(params: {
  todayYmd: string;
  activities: ActivityRecord[];
  strengthActivities?: StrengthActivityRecord[];
}): number {
  const currentYear = Number(params.todayYmd.slice(0, 4)) || 2026;
  const currentMonth = Number(params.todayYmd.slice(5, 7)) || 1;
  const prevYear = currentYear - 1;
  const curPrefix = `${currentYear}-`;
  const prevPrefix = `${prevYear}-`;
  const strength = params.strengthActivities || [];
  const hasCurYear =
    params.activities.some((a) => a?.date?.startsWith(curPrefix)) ||
    strength.some((s) => s?.date?.startsWith(curPrefix));
  const hasPrevYear =
    params.activities.some((a) => a?.date?.startsWith(prevPrefix)) ||
    strength.some((s) => s?.date?.startsWith(prevPrefix));

  // Throughout January (Year-in-Review season), always default to the just-completed previous year
  // unless the athlete only has rides in the new year and zero rides in the previous year.
  if (currentMonth === 1) {
    return hasPrevYear || !hasCurYear ? prevYear : currentYear;
  }
  if (!hasCurYear && hasPrevYear) {
    return prevYear;
  }
  return currentYear;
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
  empiricalPool?: BenchmarkSample[];
}): MonthlyReviewPayload {
  const { todayYmd } = getCstDateAndHour(params.nowMs);
  const currentMonthKey = getMonthKey(todayYmd);
  const strengthActivities = params.strengthActivities || [];
  const defaultMonthKey = resolveDefaultMonthlyReviewKey({
    todayYmd,
    activities: params.activities,
    strengthActivities,
  });
  const { monthKey, monthStart, monthEnd } = getMonthBounds(params.monthKey || defaultMonthKey);
  const prevMonthKey = shiftMonthKey(monthKey, -1);
  const nextMonthKey = shiftMonthKey(monthKey, 1);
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
  const zoneSeconds = aggregateZoneSeconds(monthActs);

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
  const persona = buildRiderPersonaSnapshot({
    profile: params.profile,
    activities: params.activities,
    empiricalPool: params.empiricalPool,
    endDateYmd: monthEnd,
  });
  const hex = persona.hex;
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

  const monthEndDayNum = Number(monthEnd.slice(8, 10)) || 30;
  const elapsedMonthDays =
    monthKey === currentMonthKey
      ? Math.min(monthEndDayNum, Number(todayYmd.slice(8, 10)) || monthEndDayNum)
      : monthEndDayNum;
  // Group into real Mon–Sun calendar weeks clipped to [1..monthEndDayNum] so 31-day months never inflate Week 4 with 10 days
  const tssByDay = new Map<number, number>();
  for (const a of monthActs) {
    const dayOfMonth = Number(a.date.slice(8, 10)) || 1;
    tssByDay.set(dayOfMonth, (tssByDay.get(dayOfMonth) || 0) + Math.round(a.tss || 0));
  }
  const calWeeks: Array<{ start: number; end: number; tss: number }> = [];
  for (let d = 1; d <= monthEndDayNum; d++) {
    const ymd = `${monthKey}-${String(d).padStart(2, '0')}`;
    const dow = parseYmdUtc(ymd).getUTCDay() || 7; // 1=Mon..7=Sun
    if (calWeeks.length === 0 || dow === 1) {
      calWeeks.push({ start: d, end: d, tss: 0 });
    }
    const curW = calWeeks[calWeeks.length - 1];
    curW.end = d;
    curW.tss += tssByDay.get(d) || 0;
  }
  const rawMonthBars: PeriodicReviewBarPoint[] = calWeeks.map((w) => ({
    label: w.start === w.end ? `${w.start}日` : `${w.start}–${w.end}日`,
    value: w.tss,
    unit: 'TSS',
  }));
  const monthBars = markPeakBars(rawMonthBars);
  const peakWk = [...monthBars].sort((a, b) => b.value - a.value)[0];
  const mPct = interpolatePercentile(distanceKm, [
    [0, 0],
    [120, 28],
    [300, 52],
    [600, 72],
    [1000, 85],
    [1500, 93],
    [2000, 97.2],
    [2500, 99.0],
  ]);
  const mRank = buildRankWord(mPct, persona.hasLargePool);

  // Check if this month is peak month of the year
  const sameYearMonths = new Map<string, number>();
  for (const a of params.activities) {
    if (a && a.date && a.date.startsWith(`${year}-`)) {
      const mk = a.date.slice(0, 7);
      sameYearMonths.set(mk, (sameYearMonths.get(mk) || 0) + (a.distanceKm || 0));
    }
  }
  const maxYearMonthDist = Math.max(0, ...Array.from(sameYearMonths.values()));
  const isYearPeakMonth =
    distanceKm > 0 && sameYearMonths.size >= 3 && Math.round(distanceKm) >= Math.round(maxYearMonthDist);

  const longestMonthRide = [...monthActs].sort((a, b) => (b.distanceKm || 0) - (a.distanceKm || 0))[0] || null;
  const bestMonthNpRide = [...monthActs]
    .filter((a) => (a.movingSec || 0) >= 1800)
    .sort((a, b) => (b.npWatts || b.avgWatts || 0) - (a.npWatts || a.avgWatts || 0))[0] || null;
  const biggestMonthClimb = [...monthActs].sort((a, b) => (b.elevationM || 0) - (a.elevationM || 0))[0] || null;

  const monthlyEarnedPrs = detectQualifiedPeriodPrs({
    period: 'monthly',
    periodStart: monthStart,
    periodEnd: monthEnd,
    periodActs: monthActs,
    allActivities: params.activities,
    ftp: persona.ftp,
    weightKg: params.profile.weightKg,
  });
  const monthlyMinHighlightNp = getQualifiedMinWatts(persona.ftp, NP_HIGHLIGHT_FTP_FACTOR);

  const mRecords: PeriodicReviewRecordItem[] = [];
  if (longestMonthRide && longestMonthRide.distanceKm > 0) {
    mRecords.push({
      labelZh: '月度最远单场',
      labelEn: 'Longest Ride',
      subZh: `${formatShortMdDot(longestMonthRide.date)} ${longestMonthRide.name}`,
      subEn: `${formatShortMdDot(longestMonthRide.date)} ${longestMonthRide.name}`,
      valueText: `${longestMonthRide.distanceKm.toFixed(1)} km · ${Math.round(longestMonthRide.tss)} TSS`,
      activityId: longestMonthRide.id,
    });
  }
  const bestMonthNp = bestMonthNpRide ? Math.round(bestMonthNpRide.npWatts || bestMonthNpRide.avgWatts || 0) : 0;
  if (bestMonthNpRide && bestMonthNp >= monthlyMinHighlightNp && bestMonthNpRide.id !== longestMonthRide?.id) {
    mRecords.push({
      labelZh: '月度质量代表作',
      labelEn: 'Quality Pick',
      subZh: `${formatShortMdDot(bestMonthNpRide.date)} ${bestMonthNpRide.name}`,
      subEn: `${formatShortMdDot(bestMonthNpRide.date)} ${bestMonthNpRide.name}`,
      valueText: `${bestMonthNp}W NP · IF ${bestMonthNpRide.intensityFactor.toFixed(2)}`,
      activityId: bestMonthNpRide.id,
    });
  }
  if (
    biggestMonthClimb &&
    biggestMonthClimb.elevationM >= 300 &&
    biggestMonthClimb.id !== longestMonthRide?.id &&
    biggestMonthClimb.id !== bestMonthNpRide?.id
  ) {
    mRecords.push({
      labelZh: '月度最高爬升',
      labelEn: 'Biggest Climb',
      subZh: `${formatShortMdDot(biggestMonthClimb.date)} ${biggestMonthClimb.name}`,
      subEn: `${formatShortMdDot(biggestMonthClimb.date)} ${biggestMonthClimb.name}`,
      valueText: `↗ ${biggestMonthClimb.elevationM.toLocaleString()} m`,
      activityId: biggestMonthClimb.id,
    });
  }
  const mSourceNote = buildSourceReconciliationNote(monthActs);
  const mHeadlineZh =
    monthActs.length === 0
      ? `${labelZh}暂无骑行记录，随时可重启月度节奏`
      : isYearPeakMonth
        ? `${monthNum} 月骑出全年最高的 ${Math.round(distanceKm).toLocaleString()} km${longestMonthRide && longestMonthRide.distanceKm >= 100 ? ` 与单日 ${Math.round(longestMonthRide.distanceKm)} km` : ''}`
        : `出勤 ${activeDaySet.size} 天完成 ${Math.round(distanceKm).toLocaleString()} km（${totalTss.toLocaleString()} TSS）`;
  const mHeadlineEn =
    monthActs.length === 0
      ? `No rides logged in ${labelEn}`
      : isYearPeakMonth
        ? `${labelEn} hit a year-high ${Math.round(distanceKm).toLocaleString()} km`
        : `${activeDaySet.size} active days · ${Math.round(distanceKm).toLocaleString()} km (${totalTss.toLocaleString()} TSS)`;
  const mCopyZh =
    monthActs.length === 0
      ? summaryZh
      : `本月 ${elapsedMonthDays} 天里你出勤了 ${activeDaySet.size} 天（${hours} 小时 · ${totalTss.toLocaleString()} TSS），累计里程 ${Math.round(distanceKm).toLocaleString()} km${
          longestMonthRide && longestMonthRide.distanceKm >= 50
            ? `，最远单场达到 ${longestMonthRide.distanceKm.toFixed(1)} km`
            : ''
        }${
          cmp.eFtpDeltaWatts !== null
            ? `，估算 eFTP 较上月 ${cmp.eFtpDeltaWatts >= 0 ? `+${cmp.eFtpDeltaWatts}` : cmp.eFtpDeltaWatts}W`
            : ''
        }${
          weakest ? `。下一步重点补强「${DIM_LABELS_ZH[weakest.key]}」，可平滑提升整体战力结构。` : '。有氧积累节奏稳健。'
        }`;
  const mCopyEn =
    monthActs.length === 0
      ? summaryEn
      : `${activeDaySet.size}/${elapsedMonthDays} active days (${hours}h · ${totalTss.toLocaleString()} TSS · ${Math.round(distanceKm).toLocaleString()} km)${
          longestMonthRide && longestMonthRide.distanceKm >= 50
            ? `, peaking at ${longestMonthRide.distanceKm.toFixed(1)} km`
            : ''
        }.`;

  const editorial: PeriodicReviewEditorialMeta = {
    riderTypeZh: persona.riderTypeZh,
    riderTypeEn: persona.riderTypeEn,
    overallPercentile: persona.overallPercentile,
    wKg: persona.wKg,
    ftp: persona.ftp,
    radarDimensions: persona.radarDimensions,
    rankBadgeZh:
      distanceKm > 0 ? `${monthNum}月里程超越${mRank.zh}` : '月度蓄力期',
    rankBadgeEn:
      distanceKm > 0 ? `Month ${mRank.en}` : 'Base month',
    contextLineZh: `${labelZh}${isYearPeakMonth ? ' · 全年最高单月' : ` · 出勤 ${activeDaySet.size}/${elapsedMonthDays} 天`}`,
    contextLineEn: `${labelEn}${isYearPeakMonth ? ' · Year-High Month' : ` · ${activeDaySet.size}/${elapsedMonthDays} days`}`,
    headlineZh: mHeadlineZh,
    headlineEn: mHeadlineEn,
    coachCopyZh: mCopyZh,
    coachCopyEn: mCopyEn,
    posterHeadlineZh:
      monthActs.length > 0
        ? `出勤 ${activeDaySet.size} 天累计 ${Math.round(distanceKm).toLocaleString()} km（${hours}h · ${totalTss.toLocaleString()} TSS）。`
        : summaryZh,
    posterHeadlineEn:
      monthActs.length > 0
        ? `${activeDaySet.size} active days, ${Math.round(distanceKm).toLocaleString()} km (${hours}h · ${totalTss.toLocaleString()} TSS).`
        : summaryEn,
    chartTitleZh: `${monthNum} 月每周训练负荷推进`,
    chartTitleEn: `${labelEn} Weekly TSS`,
    chartPeakZh:
      peakWk && peakWk.value > 0 ? `${peakWk.label}最高 ${peakWk.value.toLocaleString()} TSS` : '暂无负荷',
    chartPeakEn:
      peakWk && peakWk.value > 0 ? `${peakWk.label} peak ${peakWk.value.toLocaleString()} TSS` : 'No load',
    bars: monthBars,
    records: mRecords.slice(0, 3),
    peakSummaryText: buildPeakWattsSummary(monthActs, persona.ftp) || `${totalKj.toLocaleString()} kJ`,
    earnedPrs: monthlyEarnedPrs,
    peakWatts: extractPeriodPeakWatts(monthActs),
    sourceNoteZh: mSourceNote.noteZh,
    sourceNoteEn: mSourceNote.noteEn,
  };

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
    zoneSeconds,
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
    editorial,
  };
}

export function buildYearlyReviewPayload(params: {
  nowMs?: number;
  year?: number;
  profile: AthleteProfile;
  activities: ActivityRecord[];
  strengthActivities?: StrengthActivityRecord[];
  empiricalPool?: BenchmarkSample[];
}): YearlyReviewPayload {
  const { todayYmd } = getCstDateAndHour(params.nowMs);
  const currentYear = Number(todayYmd.slice(0, 4)) || 2026;
  const strengthActivities = params.strengthActivities || [];
  const defaultYear = resolveDefaultAnnualReviewYear({
    todayYmd,
    activities: params.activities,
    strengthActivities,
  });
  const year =
    typeof params.year === 'number' && Number.isFinite(params.year) && params.year >= 2015 && params.year <= currentYear
      ? Math.round(params.year)
      : defaultYear;
  const yearStart = `${year}-01-01`;
  const yearEnd = `${year}-12-31`;
  const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const daysInFullYear = isLeap ? 366 : 365;
  const daysInPeriod =
    year === currentYear
      ? Math.min(
          daysInFullYear,
          Math.max(1, Math.floor((parseYmdUtc(todayYmd).getTime() - parseYmdUtc(yearStart).getTime()) / 86_400_000) + 1)
        )
      : daysInFullYear;

  const yearActs = params.activities.filter((a) => a && a.date >= yearStart && a.date <= yearEnd);
  const yearStrengths = strengthActivities.filter((s) => s && s.date >= yearStart && s.date <= yearEnd);
  const prevYearStart = `${year - 1}-01-01`;
  const prevYearEnd = `${year - 1}-12-31`;
  const prevYearActs = params.activities.filter(
    (a) => a && a.date >= prevYearStart && a.date <= prevYearEnd
  );

  const availableYearSet = new Set<number>([currentYear, year]);
  for (const a of params.activities) {
    if (a?.date && /^\d{4}/.test(a.date)) {
      const y = Number(a.date.slice(0, 4));
      if (y >= 2015 && y <= currentYear) availableYearSet.add(y);
    }
  }
  const availableYears = Array.from(availableYearSet).sort((a, b) => a - b);

  const activeDaySet = new Set<string>([
    ...yearActs.map((a) => a.date),
    ...yearStrengths.map((s) => s.date),
  ]);
  const activeDays = activeDaySet.size;
  const attendancePct = Math.min(100, Math.round((activeDays / daysInPeriod) * 100));
  const durationSec = yearActs.reduce((s, a) => s + (a.movingSec || 0), 0);
  const distanceKm = Math.round(yearActs.reduce((s, a) => s + (a.distanceKm || 0), 0));
  const elevationM = Math.round(yearActs.reduce((s, a) => s + (a.elevationM || 0), 0));
  const everests = Math.round((elevationM / EVEREST_M) * 10) / 10;
  const totalTss = Math.round(yearActs.reduce((s, a) => s + (a.tss || 0), 0));
  const totalKj = Math.round(yearActs.reduce((s, a) => s + (a.workKj || 0), 0));
  const fatEquivKg = Math.round((totalKj / FAT_KJ_PER_KG) * 10) / 10;

  const prevYearDistRaw = Math.round(prevYearActs.reduce((s, a) => s + (a.distanceKm || 0), 0));
  const prevYearActiveMonths = new Set(prevYearActs.map((a) => a.date.slice(0, 7)));
  const prevYearEarliestMonth = prevYearActs.reduce(
    (minM, a) => Math.min(minM, Number(a.date.slice(5, 7)) || 12),
    12
  );
  // Require genuine multi-season prior-year history (>=6 active months starting in H1)
  // so 365-day sync windows that only contain late-December trailing rides never produce bogus YoY percentages.
  const hasPrevBaseline =
    prevYearDistRaw >= 200 &&
    prevYearActs.length >= 12 &&
    prevYearActiveMonths.size >= 6 &&
    prevYearEarliestMonth <= 6;
  const prevYearDistanceKm = hasPrevBaseline ? prevYearDistRaw : null;
  const yoyDistDeltaKm = hasPrevBaseline ? distanceKm - prevYearDistRaw : null;
  const yoyDistDeltaPct =
    hasPrevBaseline && prevYearDistRaw > 0
      ? Math.round(((distanceKm - prevYearDistRaw) / prevYearDistRaw) * 100)
      : null;

  const srcRecon = buildSourceReconciliationNote(yearActs);

  const monthlySeries = Array.from({ length: 12 }, (_, idx) => {
    const m = idx + 1;
    const prefix = `${year}-${String(m).padStart(2, '0')}`;
    const mActs = yearActs.filter((a) => a.date.startsWith(prefix));
    return {
      month: m,
      label: `${m}月`,
      distKm: Math.round(mActs.reduce((s, a) => s + (a.distanceKm || 0), 0)),
      hours: Math.round((mActs.reduce((s, a) => s + (a.movingSec || 0), 0) / 3600) * 10) / 10,
      elevationM: Math.round(mActs.reduce((s, a) => s + (a.elevationM || 0), 0)),
      tss: Math.round(mActs.reduce((s, a) => s + (a.tss || 0), 0)),
      ridesCount: mActs.length,
    };
  });

  const bars = markPeakBars(
    monthlySeries.map((ms) => ({
      label: ms.label,
      value: ms.distKm,
      unit: 'km',
    }))
  );
  const peakMonth = [...monthlySeries].sort((a, b) => b.distKm - a.distKm)[0];
  const nonZeroMonths = monthlySeries.filter((m) => m.distKm > 0);
  const minMonthlyFloor =
    nonZeroMonths.length >= 6
      ? Math.floor(Math.min(...nonZeroMonths.map((m) => m.distKm)) / 50) * 50
      : 0;

  const peaksMap = scanPeakCpWatts(yearActs, ['5', '60', '300', '1200']);
  const peakWatts = {
    w5s: peaksMap['5']?.watts ?? null,
    w60s: peaksMap['60']?.watts ?? null,
    w300s: peaksMap['300']?.watts ?? null,
    w1200s: peaksMap['1200']?.watts ?? null,
  };

  const persona = buildRiderPersonaSnapshot({
    profile: params.profile,
    activities: params.activities,
    empiricalPool: params.empiricalPool,
    endDateYmd: yearEnd < todayYmd ? yearEnd : todayYmd,
  });

  const volScore = Math.max(
    interpolatePercentile(distanceKm, [
      [0, 0],
      [1000, 25],
      [3000, 50],
      [6000, 72],
      [10000, 85],
      [15000, 93],
      [20000, 97.5],
      [25000, 99.2],
    ]),
    interpolatePercentile(totalKj, [
      [0, 0],
      [15000, 28],
      [45000, 52],
      [90000, 72],
      [150000, 86],
      [220000, 94],
      [300000, 98.6],
      [360000, 99.5],
    ])
  );
  const yrRank = buildRankWord(volScore, persona.hasLargePool);

  const longestRide = [...yearActs].sort((a, b) => (b.distanceKm || 0) - (a.distanceKm || 0))[0] || null;
  const highestClimbRide = [...yearActs].sort((a, b) => (b.elevationM || 0) - (a.elevationM || 0))[0] || null;

  const records: PeriodicReviewRecordItem[] = [];
  if (longestRide && longestRide.distanceKm > 0) {
    records.push({
      labelZh: '年度最远单场',
      labelEn: 'Longest Ride',
      subZh: `${formatShortMdDot(longestRide.date)} ${longestRide.name}`,
      subEn: `${formatShortMdDot(longestRide.date)} ${longestRide.name}`,
      valueText: `${longestRide.distanceKm.toFixed(1)} km · ${Math.round(longestRide.tss)} TSS`,
      activityId: longestRide.id,
    });
  }
  if (highestClimbRide && highestClimbRide.elevationM > 0) {
    records.push({
      labelZh: '年度最高爬升',
      labelEn: 'Biggest Climb',
      subZh: `${formatShortMdDot(highestClimbRide.date)} ${highestClimbRide.name}`,
      subEn: `${formatShortMdDot(highestClimbRide.date)} ${highestClimbRide.name}`,
      valueText: `↗ ${highestClimbRide.elevationM.toLocaleString()} m · ${highestClimbRide.distanceKm.toFixed(1)} km`,
      activityId: highestClimbRide.id,
    });
  }
  const yearlyEarnedPrs = detectQualifiedPeriodPrs({
    period: 'yearly',
    periodStart: yearStart,
    periodEnd: yearEnd,
    periodActs: yearActs,
    allActivities: params.activities,
    ftp: persona.ftp,
    weightKg: params.profile.weightKg,
  });
  const qualifiedYearPrs = yearlyEarnedPrs.filter((p) => p.kind === 'all_time_pr').slice(0, 3);
  if (qualifiedYearPrs.length >= 1) {
    records.push({
      labelZh: '年度巅峰功率',
      labelEn: 'Peak Power',
      subZh: `${qualifiedYearPrs.map((p) => p.windowLabel).join(' / ')} 个人最佳`,
      subEn: `${qualifiedYearPrs.map((p) => p.windowLabel).join(' / ')} best`,
      valueText: qualifiedYearPrs.map((p) => `${p.watts}W`).join(' / '),
    });
  }

  const yoyTextZh =
    yoyDistDeltaPct !== null && yoyDistDeltaKm !== null
      ? `同比去年 ${yoyDistDeltaPct >= 0 ? `+${yoyDistDeltaPct}%` : `${yoyDistDeltaPct}%`} (${yoyDistDeltaKm >= 0 ? '+' : ''}${yoyDistDeltaKm.toLocaleString()} km)`
      : `${yearActs.length} 场骑行 · ${totalTss.toLocaleString()} TSS`;
  const yoyTextEn =
    yoyDistDeltaPct !== null && yoyDistDeltaKm !== null
      ? `${yoyDistDeltaPct >= 0 ? `+${yoyDistDeltaPct}%` : `${yoyDistDeltaPct}%`} YoY (${yoyDistDeltaKm >= 0 ? '+' : ''}${yoyDistDeltaKm.toLocaleString()} km)`
      : `${yearActs.length} rides · ${totalTss.toLocaleString()} TSS`;

  const headlineZh =
    yearActs.length === 0
      ? `${year} 年暂无骑行记录，随时可开启新赛季`
      : volScore >= 95
        ? `全年出勤 ${activeDays} 天，把耐力与爬坡骑进${persona.hasLargePool ? '全站' : '活跃车手'}前 ${Math.max(1, Math.ceil(100 - volScore))}%`
        : activeDays >= 180
          ? `全年出勤 ${activeDays} 天，骑出 ${distanceKm.toLocaleString()} km 稳固耐力底座`
          : `${year} 年累计 ${distanceKm.toLocaleString()} km，爬升折合 ${everests.toFixed(1)} 座珠峰`;
  const headlineEn =
    yearActs.length === 0
      ? `No rides logged in ${year} yet`
      : `${activeDays} days on the bike · ${distanceKm.toLocaleString()} km · ${everests.toFixed(1)}× Everest`;

  const streakClauseZh =
    nonZeroMonths.length >= 10 && minMonthlyFloor >= 200
      ? `，连续 ${nonZeroMonths.length} 个月月均突破 ${minMonthlyFloor.toLocaleString()} km`
      : '';
  const peakMonthClauseZh =
    peakMonth && peakMonth.distKm > 0
      ? `，在 ${peakMonth.month} 月创下 ${peakMonth.distKm.toLocaleString()} km 单月新高`
      : '';
  const qualifiedYear5s = yearlyEarnedPrs.find((p) => p.windowSec === 5);
  const peakStr = qualifiedYear5s ? `与 5 秒 ${qualifiedYear5s.watts}W 峰值` : '';
  const coachCopyZh =
    yearActs.length === 0
      ? `${year} 年尚未同步骑行记录，连接 Intervals.icu 或 Strava 后即可自动生成完整年度战报。`
      : `这一年 ${daysInPeriod} 天你有 ${activeDays} 天在车座上度过${
          yoyDistDeltaKm !== null && yoyDistDeltaPct !== null
            ? `，比去年${yoyDistDeltaKm >= 0 ? `多骑了 ${yoyDistDeltaKm.toLocaleString()} km（+${yoyDistDeltaPct}%）` : `少骑了 ${Math.abs(yoyDistDeltaKm).toLocaleString()} km（${yoyDistDeltaPct}%）`}`
            : ''
        }${streakClauseZh}${peakMonthClauseZh}。${params.profile.weightKg} kg 体重踩出 ${persona.wKg.toFixed(2)} W/kg（${persona.ftp}W FTP）${peakStr}，这是一份极具自律分量的年度答卷。`;
  const coachCopyEn =
    yearActs.length === 0
      ? `Connect Intervals.icu or Strava to generate your ${year} review.`
      : `${activeDays} of ${daysInPeriod} days spent riding (${(durationSec / 3600).toFixed(1)}h, ${distanceKm.toLocaleString()} km, ${elevationM.toLocaleString()}m climbing). Holding ${persona.wKg.toFixed(2)} W/kg at ${params.profile.weightKg} kg (${persona.ftp}W FTP).`;

  const chartTitleZh =
    nonZeroMonths.length >= 10 && minMonthlyFloor >= 200
      ? `${year} 全年 12 个月里程分布（${nonZeroMonths.length}/12 月均破 ${minMonthlyFloor.toLocaleString()} km）`
      : `${year} 全年 12 个月里程分布`;
  const chartTitleEn = `${year} Monthly Distance`;

  const editorial: PeriodicReviewEditorialMeta = {
    riderTypeZh: persona.riderTypeZh,
    riderTypeEn: persona.riderTypeEn,
    overallPercentile: persona.overallPercentile,
    wKg: persona.wKg,
    ftp: persona.ftp,
    radarDimensions: persona.radarDimensions,
    rankBadgeZh: volScore > 0 ? `年度总做功超越${yrRank.zh}` : `${year} 年度待启程`,
    rankBadgeEn: volScore > 0 ? `Year work ${yrRank.en}` : `${year} baseline`,
    contextLineZh: yoyTextZh,
    contextLineEn: yoyTextEn,
    headlineZh,
    headlineEn,
    coachCopyZh,
    coachCopyEn,
    posterHeadlineZh:
      yearActs.length > 0
        ? `全年出勤 ${activeDays} 天${streakClauseZh}，累计爬升相当于 ${everests.toFixed(1)} 座珠峰。`
        : `${year} 年暂无骑行记录。`,
    posterHeadlineEn:
      yearActs.length > 0
        ? `${activeDays} active days, ${distanceKm.toLocaleString()} km and ${everests.toFixed(1)}× Everest climbed.`
        : `No rides logged in ${year}.`,
    chartTitleZh,
    chartTitleEn,
    chartPeakZh:
      peakMonth && peakMonth.distKm > 0 ? `${peakMonth.month} 月峰值 ${peakMonth.distKm.toLocaleString()} km` : '暂无数据',
    chartPeakEn:
      peakMonth && peakMonth.distKm > 0 ? `M${peakMonth.month} peak ${peakMonth.distKm.toLocaleString()} km` : 'No data',
    bars,
    records,
    peakSummaryText: buildPeakWattsSummary(yearActs, persona.ftp) || `${totalKj.toLocaleString()} kJ`,
    earnedPrs: yearlyEarnedPrs,
    peakWatts,
    sourceNoteZh: srcRecon.noteZh,
    sourceNoteEn: srcRecon.noteEn,
  };

  return {
    year,
    yearStart,
    yearEnd,
    labelZh: `${year} 年度`,
    labelEn: `${year} Year`,
    prevYear: year - 1,
    nextYear: year + 1,
    canGoNext: year < currentYear,
    availableYears,
    activeDays,
    daysInPeriod,
    attendancePct,
    ridesCount: yearActs.length,
    strengthCount: yearStrengths.length,
    durationSec,
    distanceKm,
    elevationM,
    everests,
    totalTss,
    totalKj,
    fatEquivKg,
    prevYearDistanceKm,
    yoyDistDeltaKm,
    yoyDistDeltaPct,
    stravaLinkedCount: srcRecon.stravaLinkedCount,
    icuOnlyCount: srcRecon.icuOnlyCount,
    stravaLinkedDistKm: srcRecon.stravaLinkedDistKm,
    icuOnlyDistKm: srcRecon.icuOnlyDistKm,
    monthlySeries,
    peakWatts,
    editorial,
  };
}
