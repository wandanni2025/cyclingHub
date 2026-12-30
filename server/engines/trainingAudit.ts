/**
 * 90-Day + 30-Day Comprehensive Physiological Training, Ability & Limiter Assessment Engine.
 *
 * Synthesizes:
 * - Past 90 days (Asia/Shanghai) training volume, 3-month progression, continuous CP curve & eFTP
 * - 6-Dimension Hexagon Radar rider archetype, #1 strength, #1 & #2 physiological limiters
 * - Past 30 days / 4 rolling weeks acute training load, stimulus density & fatigue readiness
 */
import type {
  ActivityRecord,
  AthleteProfile,
  RiderHabitArchetype,
  RiderHabitProfile,
  TrainingAudit30d,
} from '../../src/types.ts';
import { estimateCurrentFtp } from './ftpEstimator.ts';
import { buildHexagonReport, type BenchmarkSample } from './hexagonBenchmark.ts';

function toChinaYmd(ms: number): string {
  return new Date(ms + 8 * 3600_000).toISOString().slice(0, 10);
}

function diffDays(olderYmd: string, newerYmd: string): number {
  const [y1, m1, d1] = olderYmd.split('-').map(Number);
  const [y2, m2, d2] = newerYmd.split('-').map(Number);
  return Math.round(
    (Date.UTC(y2, (m2 || 1) - 1, d2 || 1) - Date.UTC(y1, (m1 || 1) - 1, d1 || 1)) / 86400000
  );
}

function extractWindowCpPeaks(
  rides: ActivityRecord[],
  safeFtp: number,
  safeW: number
): TrainingAudit30d['cpPeaks'] {
  const cpKeys: Array<[string, string]> = [
    ['15', '15s'],
    ['60', '1m'],
    ['300', '5m'],
    ['1200', '20m'],
    ['3600', '60m'],
  ];
  const peaks: TrainingAudit30d['cpPeaks'] = [];
  for (const [k, label] of cpKeys) {
    let bestW = 0;
    let bestDate = '';
    for (const r of rides) {
      const hit = r.cpWindows?.[k];
      if (hit && hit.watts > bestW) {
        bestW = hit.watts;
        bestDate = r.date;
      }
    }
    if (bestW > 0) {
      peaks.push({
        key: k,
        label,
        watts: Math.round(bestW),
        wKg: Math.round((bestW / safeW) * 100) / 100,
        pctFtp: Math.round((bestW / safeFtp) * 100),
        date: bestDate,
      });
    }
  }
  return peaks;
}

function calcTrimmedDecoupling(rides: ActivityRecord[], minCount = 2): number | null {
  const validDec = rides
    .filter(
      (r) =>
        r.movingSec >= 4500 &&
        r.avgWatts >= 50 &&
        r.npWatts >= 50 &&
        r.npWatts / r.avgWatts <= 1.12 &&
        typeof r.decouplingPct === 'number' &&
        Number.isFinite(r.decouplingPct) &&
        r.decouplingPct >= -5 &&
        r.decouplingPct <= 15
    )
    .map((r) => r.decouplingPct as number)
    .sort((a, b) => a - b);
  if (validDec.length < minCount) return null;
  if (validDec.length <= 2) {
    return Math.round((validDec.reduce((s, v) => s + v, 0) / validDec.length) * 10) / 10;
  }
  const mid = Math.floor(validDec.length / 2);
  const med = validDec.length % 2 === 1 ? validDec[mid] : (validDec[mid - 1] + validDec[mid]) / 2;
  const absDevs = validDec.map((v) => Math.abs(v - med)).sort((a, b) => a - b);
  const rawMad = absDevs.length % 2 === 1 ? absDevs[mid] : (absDevs[mid - 1] + absDevs[mid]) / 2;
  const mad = Math.max(rawMad, 1.0);
  let lo = med - (3.5 * mad) / 0.6745;
  let hi = med + (3.5 * mad) / 0.6745;
  if (validDec.length >= 4) {
    const q1 = validDec[Math.floor((validDec.length - 1) * 0.25)];
    const q3 = validDec[Math.floor((validDec.length - 1) * 0.75)];
    const iqr = Math.max(q3 - q1, 1.0);
    lo = Math.max(lo, q1 - 1.5 * iqr);
    hi = Math.min(hi, q3 + 1.5 * iqr);
  }
  const inliers = validDec.filter((v) => v >= lo && v <= hi);
  const finalVals = inliers.length >= 2 ? inliers : validDec;
  return Math.round((finalVals.reduce((s, v) => s + v, 0) / finalVals.length) * 10) / 10;
}

const ISO_WD_ZH = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'];

function parseIsoWeekdayYmd(ymd: string): number {
  const [y, m, d] = ymd.slice(0, 10).split('-').map(Number);
  const utcDay = new Date(Date.UTC(y || 2026, (m || 1) - 1, d || 1)).getUTCDay();
  return utcDay === 0 ? 7 : utcDay;
}

function getMondayWeekKey(ymd: string): string {
  const [y, m, d] = ymd.slice(0, 10).split('-').map(Number);
  const dt = new Date(Date.UTC(y || 2026, (m || 1) - 1, d || 1));
  const wd = dt.getUTCDay() === 0 ? 7 : dt.getUTCDay();
  dt.setUTCDate(dt.getUTCDate() - (wd - 1));
  return dt.toISOString().slice(0, 10);
}

function percentileSorted(sortedAsc: number[], q: number): number {
  if (sortedAsc.length === 0) return 0;
  if (sortedAsc.length === 1) return sortedAsc[0];
  const pos = (sortedAsc.length - 1) * Math.max(0, Math.min(1, q));
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sortedAsc[lo] + (sortedAsc[hi] - sortedAsc[lo]) * (pos - lo);
}

function fmtDurShort(min: number): string {
  if (min >= 95) {
    const h = Math.round((min / 60) * 10) / 10;
    return `${Number.isInteger(h) ? h.toFixed(0) : h.toFixed(1)}h`;
  }
  return `${Math.round(min)}m`;
}

/**
 * Analyzes 90 days of actual riding activities (grouped by calendar day & ISO week)
 * to extract the rider's personal weekday-vs-weekend duration preferences, habitual riding days,
 * dual-weekend block habits (e.g. "周中 2h，周末 7–10h"), or weekday-heavy focus (e.g. sunsun).
 */
export function buildRiderHabitProfile(rides90: ActivityRecord[]): RiderHabitProfile | undefined {
  const qualifying = (rides90 || []).filter(
    (r) => r && typeof r.date === 'string' && /^\d{4}-\d{2}-\d{2}/.test(r.date) && (r.movingSec || 0) >= 900
  );
  if (qualifying.length < 6) return undefined;

  // Group same-day multi-rides (e.g. morning + afternoon or warmup + main ride) into true daily riding duration
  const dailySecByDate = new Map<string, number>();
  for (const r of qualifying) {
    const d = r.date.slice(0, 10);
    dailySecByDate.set(d, (dailySecByDate.get(d) || 0) + (r.movingSec || 0));
  }
  if (dailySecByDate.size < 5) return undefined;

  const weekTotalSec = new Map<string, number>();
  const weekWeekdaySec = new Map<string, number>();
  const weekWeekendSec = new Map<string, number>();
  const weekRideDays = new Map<string, number>();
  const minsByWeekday: Record<number, number[]> = { 1: [], 2: [], 3: [], 4: [], 5: [], 6: [], 7: [] };

  let totalWeekdaySecAll = 0;
  let totalWeekendSecAll = 0;

  for (const [date, sec] of dailySecByDate.entries()) {
    if (sec < 1200) continue; // >=20m daily riding counts as an active riding day
    const wd = parseIsoWeekdayYmd(date);
    const wk = getMondayWeekKey(date);
    minsByWeekday[wd].push(sec / 60);
    weekTotalSec.set(wk, (weekTotalSec.get(wk) || 0) + sec);
    weekRideDays.set(wk, (weekRideDays.get(wk) || 0) + 1);
    if (wd >= 6) {
      totalWeekendSecAll += sec;
      weekWeekendSec.set(wk, (weekWeekendSec.get(wk) || 0) + sec);
    } else {
      totalWeekdaySecAll += sec;
      weekWeekdaySec.set(wk, (weekWeekdaySec.get(wk) || 0) + sec);
    }
  }

  const totalSecAll = totalWeekdaySecAll + totalWeekendSecAll;
  if (totalSecAll < 3600 * 4) return undefined;

  const activeWeeks = Math.max(3, weekTotalSec.size);
  const perWeekdayTypicalMin: Record<number, number> = {};
  const perWeekdayFrequency: Record<number, number> = {};

  for (let wd = 1; wd <= 7; wd++) {
    const arr = [...minsByWeekday[wd]].sort((a, b) => a - b);
    const freq = Math.round((arr.length / activeWeeks) * 100) / 100;
    perWeekdayFrequency[wd] = Math.min(1, freq);
    if (arr.length === 0) {
      perWeekdayTypicalMin[wd] = 0;
    } else {
      const avg = arr.reduce((s, v) => s + v, 0) / arr.length;
      const p75 = percentileSorted(arr, 0.75);
      // 50/50 blend of mean & p75 captures typical full training sessions without being skewed down by short commutes
      perWeekdayTypicalMin[wd] = Math.max(30, Math.round(((avg * 0.5 + p75 * 0.5) / 5)) * 5);
    }
  }

  // Infer habitual available riding days (ridden in >= 50% of active weeks; fallback to >= 34% if < 3 days)
  let inferredAvailableDays: number[] = [];
  for (let wd = 1; wd <= 7; wd++) {
    if (minsByWeekday[wd].length >= Math.max(2, Math.ceil(activeWeeks * 0.5))) {
      inferredAvailableDays.push(wd);
    }
  }
  if (inferredAvailableDays.length < 3) {
    inferredAvailableDays = [];
    for (let wd = 1; wd <= 7; wd++) {
      if (minsByWeekday[wd].length >= Math.max(2, Math.ceil(activeWeeks * 0.34))) {
        inferredAvailableDays.push(wd);
      }
    }
  }
  if (inferredAvailableDays.length < 2) {
    inferredAvailableDays = [1, 2, 3, 4, 5, 6, 7]
      .filter((wd) => minsByWeekday[wd].length > 0)
      .sort((a, b) => minsByWeekday[b].length - minsByWeekday[a].length || perWeekdayTypicalMin[b] - perWeekdayTypicalMin[a])
      .slice(0, Math.min(4, Math.max(2, dailySecByDate.size)))
      .sort((a, b) => a - b);
  }
  if (inferredAvailableDays.length < 2) inferredAvailableDays = [2, 4, 6, 7];

  // Typical weekly hours across non-trivial active weeks (>=2 rides in that week if available)
  const steadyWeekHours = Array.from(weekTotalSec.entries())
    .filter(([wk]) => (weekRideDays.get(wk) || 0) >= 2)
    .map(([, s]) => s / 3600)
    .sort((a, b) => a - b);
  const allWeekHours = Array.from(weekTotalSec.values())
    .map((s) => s / 3600)
    .sort((a, b) => a - b);
  const refWeekHours = steadyWeekHours.length >= 2 ? steadyWeekHours : allWeekHours;
  const meanWkH = refWeekHours.reduce((s, v) => s + v, 0) / Math.max(1, refWeekHours.length);
  const p75WkH = percentileSorted(refWeekHours, 0.75);
  const typicalWeeklyHours = Math.max(3.5, Math.min(24, Math.round(((meanWkH * 0.55 + p75WkH * 0.45) * 2)) / 2));

  // Weekday vs Weekend session & weekly totals
  const allWeekdayMins = [1, 2, 3, 4, 5].flatMap((wd) => minsByWeekday[wd]).sort((a, b) => a - b);
  const allWeekendMins = [6, 7].flatMap((wd) => minsByWeekday[wd]).sort((a, b) => a - b);
  const typicalWeekdaySessionMin =
    allWeekdayMins.length > 0
      ? Math.max(35, Math.round(((allWeekdayMins.reduce((s, v) => s + v, 0) / allWeekdayMins.length) * 0.5 + percentileSorted(allWeekdayMins, 0.75) * 0.5) / 5) * 5)
      : 60;
  const typicalWeekendSessionMin =
    allWeekendMins.length > 0
      ? Math.max(45, Math.round(((allWeekendMins.reduce((s, v) => s + v, 0) / allWeekendMins.length) * 0.5 + percentileSorted(allWeekendMins, 0.75) * 0.5) / 5) * 5)
      : typicalWeekdaySessionMin;

  const activeWeekendHoursList = Array.from(weekWeekendSec.values())
    .map((s) => s / 3600)
    .sort((a, b) => a - b);
  const avgWeekdayTotalHours = Math.round(((totalWeekdaySecAll / 3600) / activeWeeks) * 10) / 10;
  const avgWeekendTotalHours = Math.round(((totalWeekendSecAll / 3600) / activeWeeks) * 10) / 10;
  const p75WeekendTotalHours =
    activeWeekendHoursList.length > 0
      ? Math.round(percentileSorted(activeWeekendHoursList, 0.75) * 10) / 10
      : avgWeekendTotalHours;
  const weekendVolumeSharePct = Math.round((totalWeekendSecAll / Math.max(1, totalSecAll)) * 100);

  // Identify primary habitual long-ride weekday (weighted by typical duration * sqrt(frequency))
  let primaryLongDayWeekday = 7;
  let bestLongScore = -1;
  for (let wd = 1; wd <= 7; wd++) {
    if (minsByWeekday[wd].length < 2) continue;
    const score = perWeekdayTypicalMin[wd] * Math.sqrt(Math.max(0.2, perWeekdayFrequency[wd]));
    if (score > bestLongScore) {
      bestLongScore = score;
      primaryLongDayWeekday = wd;
    }
  }

  const maxWeekdayTypical = Math.max(...[1, 2, 3, 4, 5].map((wd) => perWeekdayTypicalMin[wd]));
  const maxWeekendTypical = Math.max(perWeekdayTypicalMin[6], perWeekdayTypicalMin[7]);

  const dualLongWeekendHabit =
    perWeekdayFrequency[6] >= 0.42 &&
    perWeekdayFrequency[7] >= 0.42 &&
    perWeekdayTypicalMin[6] >= 145 &&
    perWeekdayTypicalMin[7] >= 145;

  let archetype: RiderHabitArchetype;
  let archetypeLabel: string;
  if (weekendVolumeSharePct <= 28 || (maxWeekdayTypical >= 135 && maxWeekendTypical <= 95)) {
    archetype = 'weekday_heavy';
    archetypeLabel = '周中主力型';
  } else if (dualLongWeekendHabit) {
    archetype = 'dual_weekend_block';
    archetypeLabel = '周末双日长骑型';
  } else if (weekendVolumeSharePct >= 43) {
    archetype = 'weekend_anchored';
    archetypeLabel = '周中紧凑 + 周末长骑型';
  } else {
    archetype = 'balanced_all_week';
    archetypeLabel = '全周均衡容量型';
  }

  const wkndRangeStr =
    dualLongWeekendHabit && p75WeekendTotalHours > avgWeekendTotalHours + 0.6
      ? `${avgWeekendTotalHours.toFixed(1)}–${p75WeekendTotalHours.toFixed(1)}h`
      : `${Math.max(avgWeekendTotalHours, p75WeekendTotalHours).toFixed(1)}h`;

  const habitSummary =
    archetype === 'weekday_heavy'
      ? `周中主力（单次 ~${fmtDurShort(typicalWeekdaySessionMin)}，占全周 ${100 - weekendVolumeSharePct}%）· 周末轻骑 ~${fmtDurShort(typicalWeekendSessionMin)}`
      : archetype === 'dual_weekend_block'
        ? `周中单次 ~${fmtDurShort(typicalWeekdaySessionMin)} · 周末双日合计 ${wkndRangeStr}`
        : archetype === 'weekend_anchored'
          ? `周中单次 ~${fmtDurShort(typicalWeekdaySessionMin)} · 周末长骑 ~${fmtDurShort(maxWeekendTypical)}`
          : `全周均衡（周中 ~${fmtDurShort(typicalWeekdaySessionMin)} · 周末 ~${fmtDurShort(typicalWeekendSessionMin)}）`;

  return {
    archetype,
    archetypeLabel,
    habitSummary,
    activeWeeks,
    inferredAvailableDays,
    typicalWeeklyHours,
    typicalWeekdaySessionMin,
    typicalWeekendSessionMin,
    avgWeekdayTotalHours,
    avgWeekendTotalHours,
    p75WeekendTotalHours,
    weekendVolumeSharePct,
    primaryLongDayWeekday,
    dualLongWeekendHabit,
    perWeekdayTypicalMin,
    perWeekdayFrequency,
  };
}

export function buildLast30DaysAudit(
  activities: ActivityRecord[],
  ftp: number,
  weightKg: number,
  nowMs = Date.now(),
  options?: {
    profile?: AthleteProfile;
    empiricalPool?: BenchmarkSample[];
  }
): TrainingAudit30d {
  const todayYmd = toChinaYmd(nowMs);
  const start30Ymd = toChinaYmd(nowMs - 29 * 86400_000);
  const start90Ymd = toChinaYmd(nowMs - 89 * 86400_000);
  const safeFtp = Math.max(80, ftp || options?.profile?.ftp || 200);
  const safeW = Math.max(40, weightKg || options?.profile?.weightKg || 60);

  const validActivities = (activities || []).filter(
    (a) => a && typeof a.date === 'string' && a.date <= todayYmd
  );

  // ── 1) 90-Day Comprehensive Volume & Progression ────────
  const rides90 = [...validActivities]
    .filter((a) => a.date >= start90Ymd)
    .sort((a, b) => b.date.localeCompare(a.date));

  const totalRides90 = rides90.length;
  const totalSec90 = rides90.reduce((s, a) => s + (a.movingSec || 0), 0);
  const totalHours90 = Math.round((totalSec90 / 3600) * 10) / 10;
  const avgWeeklyHours90 = Math.round(((totalSec90 / 3600) / (90 / 7)) * 10) / 10;
  const totalDist90 = Math.round(rides90.reduce((s, a) => s + (a.distanceKm || 0), 0) * 10) / 10;
  const totalEle90 = Math.round(rides90.reduce((s, a) => s + (a.elevationM || 0), 0));
  const totalKj90 = Math.round(rides90.reduce((s, a) => s + (a.workKj || 0), 0));
  const totalTss90 = Math.round(rides90.reduce((s, a) => s + (a.tss || 0), 0));
  const avgWeeklyTss90 = Math.round(totalTss90 / (90 / 7));
  const qualityCount90 = rides90.filter((a) => a.countsAsQuality).length;
  const longestRideMin90 =
    rides90.length > 0 ? Math.round(Math.max(0, ...rides90.map((a) => a.movingSec || 0)) / 60) : 0;
  const avgDecoupling90 = calcTrimmedDecoupling(rides90, 3);
  const cpPeaks90d = extractWindowCpPeaks(rides90, safeFtp, safeW);
  const habitProfile = buildRiderHabitProfile(rides90);

  const monthlyBuckets = [
    { label: '前3月', minAge: 60, maxAge: 89 },
    { label: '前2月', minAge: 30, maxAge: 59 },
    { label: '近30天', minAge: 0, maxAge: 29 },
  ].map((b) => {
    const sub = rides90.filter((r) => {
      const age = diffDays(r.date, todayYmd);
      return age >= b.minAge && age <= b.maxAge;
    });
    return {
      label: b.label,
      rides: sub.length,
      hours: Math.round((sub.reduce((s, a) => s + (a.movingSec || 0), 0) / 3600) * 10) / 10,
      tss: Math.round(sub.reduce((s, a) => s + (a.tss || 0), 0)),
      quality: sub.filter((a) => a.countsAsQuality).length,
    };
  });

  const prior60AvgMonthHours = (monthlyBuckets[0].hours + monthlyBuckets[1].hours) / 2;
  const recent30Hours = monthlyBuckets[2].hours;
  let loadTrendLabel = '稳定保持';
  if (totalRides90 === 0) {
    loadTrendLabel = '待同步数据';
  } else if (prior60AvgMonthHours < 2 && recent30Hours >= 4) {
    loadTrendLabel = '近期恢复建量';
  } else if (prior60AvgMonthHours >= 4 && recent30Hours > prior60AvgMonthHours * 1.28) {
    loadTrendLabel = '负荷稳步爬升';
  } else if (prior60AvgMonthHours >= 4 && recent30Hours < prior60AvgMonthHours * 0.68) {
    loadTrendLabel = '近期骑量回落';
  }

  // ── 2) 90-Day Ability (eFTP + 6-Dimension Radar Strengths & Limiters) ──
  const synthProfile: AthleteProfile = options?.profile || {
    id: 'audit_synth',
    nickname: '车手',
    gender: 'M',
    ageGroup: '30-39',
    weightKg: safeW,
    province: '全国',
    ftp: safeFtp,
    membership: 'free',
    proExpiresAt: null,
  };
  const isPro = synthProfile.membership === 'pro' || synthProfile.membership === 'pro_race';

  const ftpEst90 = estimateCurrentFtp({
    activities: rides90,
    currentFtp: safeFtp,
    weightKg: safeW,
    lookbackDays: 90,
    nowMs,
  });

  const hexSourceRides = rides90.length > 0 ? rides90 : validActivities;
  const hexReport = buildHexagonReport({
    profile: { ...synthProfile, ftp: safeFtp, weightKg: safeW },
    activities: hexSourceRides,
    cohort: {
      gender: synthProfile.gender,
      weightBand: 'ALL',
      ageGroup: synthProfile.ageGroup || 'ALL',
      province: '全国',
    },
    empiricalPool: options?.empiricalPool || [],
    isPro,
  });

  const dimsByPctAsc = [...hexReport.dimensions].sort(
    (a, b) => a.percentile - b.percentile || a.score - b.score
  );
  const primaryLimiter = hexReport.limiter || dimsByPctAsc[0];
  const secondaryLimiter =
    dimsByPctAsc.find((d) => d.key !== primaryLimiter.key) || dimsByPctAsc[1] || primaryLimiter;

  // ── 3) 30-Day Acute Audit (backward-compatible fields) ──
  const rides = rides90.filter((a) => a.date >= start30Ymd);
  const totalRides = rides.length;
  const totalSec = rides.reduce((s, a) => s + (a.movingSec || 0), 0);
  const totalHours = Math.round((totalSec / 3600) * 10) / 10;
  const avgWeeklyHours = Math.round(((totalSec / 3600) / (30 / 7)) * 10) / 10;
  const totalDistanceKm = Math.round(rides.reduce((s, a) => s + (a.distanceKm || 0), 0) * 10) / 10;
  const totalElevationM = Math.round(rides.reduce((s, a) => s + (a.elevationM || 0), 0));
  const totalKj = Math.round(rides.reduce((s, a) => s + (a.workKj || 0), 0));
  const totalTss = Math.round(rides.reduce((s, a) => s + (a.tss || 0), 0));
  const avgWeeklyTss = Math.round(totalTss / (30 / 7));
  const qualityCount = rides.filter((a) => a.countsAsQuality).length;
  const longestRideMin =
    rides.length > 0 ? Math.round(Math.max(0, ...rides.map((a) => a.movingSec || 0)) / 60) : 0;

  const weeklyBuckets = [3, 2, 1, 0].map((weeksAgo) => {
    const minAge = weeksAgo * 7;
    const maxAge = minAge + 6;
    const bucketRides = rides.filter((r) => {
      const age = diffDays(r.date, todayYmd);
      return age >= minAge && age <= maxAge;
    });
    const hours = Math.round((bucketRides.reduce((s, a) => s + (a.movingSec || 0), 0) / 3600) * 10) / 10;
    const tss = Math.round(bucketRides.reduce((s, a) => s + (a.tss || 0), 0));
    const quality = bucketRides.filter((a) => a.countsAsQuality).length;
    const label = weeksAgo === 0 ? '近7天' : weeksAgo === 1 ? '前第2周' : weeksAgo === 2 ? '前第3周' : '前第4周';
    return { label, rides: bucketRides.length, hours, tss, quality };
  });

  const stimulusBreakdown: Record<string, number> = {};
  for (const r of rides90) {
    stimulusBreakdown[r.stimulusClass] = (stimulusBreakdown[r.stimulusClass] || 0) + 1;
  }

  const cpPeaks = extractWindowCpPeaks(rides, safeFtp, safeW);
  const avgDecouplingPct = calcTrimmedDecoupling(rides, 2);

  const last7 = weeklyBuckets[3];
  const prev3AvgHours = (weeklyBuckets[0].hours + weeklyBuckets[1].hours + weeklyBuckets[2].hours) / 3;
  const last7Tss = last7.tss;

  let statusTag = '稳定积累';
  let coachOpeningInsight = '';
  const limiterPhrase = `画像属「${hexReport.riderType}」，优势在${hexReport.strength.shortLabel}，第一短板为「${primaryLimiter.label}」`;

  if (totalRides90 === 0) {
    statusTag = '待同步数据';
    coachOpeningInsight =
      '近 90 天暂未读取到已同步骑行记录；建议先同步 Intervals.icu / Strava 或导入 .FIT，也可以直接告诉我你的目标赛事或想补强的能力短板。';
  } else if (totalRides === 0) {
    statusTag = '近期休整复骑';
    coachOpeningInsight = `近 90 天累计 ${totalRides90} 场（周均 ${avgWeeklyHours90}h），${limiterPhrase}；近 30 天处于休整期，首 2 周建议先以有氧与温和甜区重建底座。`;
  } else if (last7Tss >= 480 || (prev3AvgHours >= 3 && last7.hours > prev3AvgHours * 1.45)) {
    statusTag = '近期负荷偏高';
    coachOpeningInsight = `近 90 天骑行 ${totalRides90} 场（周均 ${avgWeeklyHours90}h / ${avgWeeklyTss90} TSS），${limiterPhrase}；近 7 天负荷冲高（${last7.hours}h / ${last7Tss} TSS），排课需先消化疲劳再切入专项。`;
  } else if (qualityCount >= 7) {
    statusTag = '高强度频次偏密';
    coachOpeningInsight = `近 90 天骑行 ${totalRides90} 场（周均 ${avgWeeklyHours90}h），近 30 天含 ${qualityCount} 次高强度刺激；${limiterPhrase}，后续应严控每周最多 2 次质量课并精准针对短板。`;
  } else if (avgWeeklyHours90 >= 6 && longestRideMin90 >= 150) {
    statusTag = '耐力底座扎实';
    coachOpeningInsight = `近 90 天骑行 ${totalRides90} 场（周均 ${avgWeeklyHours90}h，最长单骑 ${(longestRideMin90 / 60).toFixed(1)}h），${limiterPhrase}，可直接衔接赛事地形专项或短板突破周期。`;
  } else {
    statusTag = '稳步建设期';
    coachOpeningInsight = `近 90 天骑行 ${totalRides90} 场（周均 ${avgWeeklyHours90}h / ${avgWeeklyTss90} TSS，最长单骑 ${longestRideMin90} 分钟），${limiterPhrase}，适合循序渐进推进专项与有氧容量。`;
  }

  const prescriptionHeadline =
    totalRides90 > 0
      ? `90天周均 ${avgWeeklyHours90}h（${loadTrendLabel}）· 强项「${hexReport.strength.shortLabel}」· 核心短板「${primaryLimiter.label}」与「${secondaryLimiter.shortLabel}」`
      : `当前基准 FTP ${safeFtp}W（${(safeFtp / safeW).toFixed(2)} W/kg）· 同步历史骑行后可自动定位 90 天六维短板`;

  const keyRides = rides90.slice(0, 12).map((r) => ({
    id: r.id,
    date: r.date,
    name: r.name,
    durationMin: Math.round(r.movingSec / 60),
    distanceKm: r.distanceKm,
    elevationM: r.elevationM,
    npWatts: Math.round(r.npWatts || 0),
    intensityFactor: r.intensityFactor,
    tss: Math.round(r.tss || 0),
    workKj: r.workKj,
    stimulusClass: r.stimulusClass,
    countsAsQuality: r.countsAsQuality,
    decouplingPct: r.decouplingPct ?? null,
    workBlockSummary: (r.workBlocks || [])
      .slice(0, 3)
      .map((b) => `${b.kind} ${Math.round(b.durationSec / 60)}m@${Math.round(b.pctFtp ?? 0)}%`)
      .join(' / '),
  }));

  return {
    startDate: start30Ymd,
    endDate: todayYmd,
    totalRides,
    totalHours,
    avgWeeklyHours,
    totalDistanceKm,
    totalElevationM,
    totalKj,
    totalTss,
    avgWeeklyTss,
    qualityCount,
    longestRideMin,
    avgDecouplingPct,
    statusTag,
    coachOpeningInsight,
    weeklyBuckets,
    stimulusBreakdown,
    cpPeaks,
    keyRides,
    window90d: {
      startDate: start90Ymd,
      endDate: todayYmd,
      totalRides: totalRides90,
      totalHours: totalHours90,
      avgWeeklyHours: avgWeeklyHours90,
      totalDistanceKm: totalDist90,
      totalElevationM: totalEle90,
      totalKj: totalKj90,
      totalTss: totalTss90,
      avgWeeklyTss: avgWeeklyTss90,
      qualityCount: qualityCount90,
      longestRideMin: longestRideMin90,
      avgDecouplingPct: avgDecoupling90,
      loadTrendLabel,
      monthlyBuckets,
      cpPeaks90d,
    },
    abilityProfile: {
      estimatedFtp: ftpEst90.estimatedFtp,
      ftpGapWatts: ftpEst90.deltaWatts,
      riderType: hexReport.riderType,
      overallScore: hexReport.overallScore,
      overallPercentile: hexReport.overallPercentile,
      strength: {
        key: hexReport.strength.key,
        label: hexReport.strength.label,
        shortLabel: hexReport.strength.shortLabel,
        score: hexReport.strength.score,
        percentile: hexReport.strength.percentile,
        rawValue: hexReport.strength.rawValue,
        rawUnit: hexReport.strength.rawUnit,
      },
      limiter: {
        key: primaryLimiter.key,
        label: primaryLimiter.label,
        shortLabel: primaryLimiter.shortLabel,
        score: primaryLimiter.score,
        percentile: primaryLimiter.percentile,
        rawValue: primaryLimiter.rawValue,
        rawUnit: primaryLimiter.rawUnit,
        recommendedTags: primaryLimiter.recommendedTags,
      },
      secondaryLimiter: {
        key: secondaryLimiter.key,
        label: secondaryLimiter.label,
        shortLabel: secondaryLimiter.shortLabel,
        score: secondaryLimiter.score,
        percentile: secondaryLimiter.percentile,
        rawValue: secondaryLimiter.rawValue,
        rawUnit: secondaryLimiter.rawUnit,
        recommendedTags: secondaryLimiter.recommendedTags,
      },
      dimensions: hexReport.dimensions.map((d) => ({
        key: d.key,
        shortLabel: d.shortLabel,
        score: d.score,
        percentile: d.percentile,
      })),
      prescriptionHeadline,
    },
    habitProfile,
  };
}

/** Format the 90-day + 30-day ability & limiter assessment cleanly for LLM coaching prompts. */
export function formatAudit30dForPrompt(audit: TrainingAudit30d): string {
  const w90 = audit.window90d;
  const ab = audit.abilityProfile;

  if ((w90 ? w90.totalRides : audit.totalRides) === 0) {
    return `近 90 天（至 ${audit.endDate}）暂无已同步骑行记录。`;
  }

  const lines: string[] = [];

  if (w90) {
    const monthLine = w90.monthlyBuckets
      .map((m) => `${m.label}: ${m.rides}场 / ${m.hours}h / ${m.tss} TSS / ${m.quality}次质量`)
      .join(' ｜ ');
    const cp90Line =
      w90.cpPeaks90d.length > 0
        ? w90.cpPeaks90d
            .map((c) => `${c.label} ${c.watts}W (${c.wKg}W/kg, ${c.pctFtp}%FTP)`)
            .join(' / ')
        : '暂无连续功率流峰值';
    lines.push(
      `【近 90 天能力与训练量综合评估（${w90.startDate} 至 ${w90.endDate}）】`,
      `- 90天总量：共 ${w90.totalRides} 场，总时长 ${w90.totalHours}h（周均 ${w90.avgWeeklyHours}h），总距离 ${w90.totalDistanceKm}km，累计爬升 ${w90.totalElevationM}m，总做功 ${w90.totalKj}kJ，总 TSS ${w90.totalTss}（周均 ${w90.avgWeeklyTss} TSS），质量刺激 ${w90.qualityCount} 次，最长单骑 ${w90.longestRideMin} 分钟${
        w90.avgDecouplingPct !== null ? `，稳态长骑解耦均值 ${w90.avgDecouplingPct}%` : ''
      }，负荷趋势：${w90.loadTrendLabel}`,
      `- 90天逐月趋势：${monthLine}`,
      `- 90天连续窗峰值：${cp90Line}`
    );
  }

  if (ab) {
    const dimsStr = ab.dimensions
      .map((d) => `${d.shortLabel} ${Math.round(d.score)}分(超越${d.percentile}%)`)
      .join(' / ');
    lines.push(
      `【六维能力画像与核心短板诊断】`,
      `- 车手画像：${ab.riderType}（综合 ${Math.round(ab.overallScore)} 分，超越 ${ab.overallPercentile}%）${
        ab.estimatedFtp ? `；90天科学估算 eFTP ${ab.estimatedFtp}W（与当前设定差值 ${ab.ftpGapWatts && ab.ftpGapWatts > 0 ? `+${ab.ftpGapWatts}` : ab.ftpGapWatts || 0}W）` : ''
      }`,
      `- 六维分项：${dimsStr}`,
      `- 核心优势：${ab.strength.label}（${ab.strength.rawValue}${ab.strength.rawUnit}）；第一短板：${ab.limiter.label}（推荐补强标签：${ab.limiter.recommendedTags.join(', ')}）；第二短板：${ab.secondaryLimiter.label}`
    );
  }

  if (audit.habitProfile) {
    const hp = audit.habitProfile;
    const perDayStr = [1, 2, 3, 4, 5, 6, 7]
      .filter((wd) => hp.perWeekdayTypicalMin[wd] > 0)
      .map(
        (wd) =>
          `${ISO_WD_ZH[wd]} ~${hp.perWeekdayTypicalMin[wd]}m (出勤${Math.round(hp.perWeekdayFrequency[wd] * 100)}%)`
      )
      .join('、');
    lines.push(
      `【近 90 天个人骑行作息与时长分布偏好（排课必须默认尊重此习惯，除非车手明确要求改变）】`,
      `- 作息类型：${hp.archetypeLabel}（${hp.habitSummary}），常规可骑日：${hp.inferredAvailableDays
        .map((wd) => ISO_WD_ZH[wd])
        .join('、')}，稳定活跃周均时长约 ${hp.typicalWeeklyHours}h（周末容量占比 ${hp.weekendVolumeSharePct}%，历史最长骑行常在${ISO_WD_ZH[hp.primaryLongDayWeekday]}）`,
      `- 逐星期单日习惯时长：${perDayStr}`
    );
  }

  const weekLines = audit.weeklyBuckets
    .map((w) => `${w.label}: ${w.rides}场 / ${w.hours}h / ${w.tss} TSS / ${w.quality}次质量`)
    .join(' ｜ ');

  const rideLines = audit.keyRides
    .slice(0, 10)
    .map(
      (r) =>
        `- ${r.date} 「${r.name}」: ${r.durationMin}m, ${r.distanceKm}km, ↗${r.elevationM}m${
          r.npWatts > 0
            ? `, NP ${r.npWatts}W, IF ${r.intensityFactor.toFixed(2)}, TSS ${r.tss}, ${r.workKj}kJ`
            : ''
        }${r.decouplingPct !== null ? `, 解耦 ${r.decouplingPct}%` : ''}${
          r.countsAsQuality ? ' [质量刺激]' : ''
        }${r.workBlockSummary ? `｜做功块: ${r.workBlockSummary}` : ''}`
    )
    .join('\n');

  lines.push(
    `【近 30 天近期疲劳与执行状态（${audit.startDate} 至 ${audit.endDate}）】`,
    `- 近30天周均 ${audit.avgWeeklyHours}h / ${audit.avgWeeklyTss} TSS，近 4 周趋势：${weekLines}；当前状态判定：${audit.statusTag}`,
    `- 近期代表性骑行（最新优先）：\n${rideLines}`
  );

  return lines.join('\n');
}
