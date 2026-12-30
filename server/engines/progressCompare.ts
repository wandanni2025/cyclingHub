/**
 * Multi-Period Symmetric Progress Comparison Engine.
 * Compares strictly equal-length time windows so every comparison is apples-to-apples:
 *   1. `1m_vs_prev1m`  : 这个月 vs 上个月 (last 30d vs prior 30d)
 *   2. `3m_vs_prev3m`  : 近 3 个月 vs 上 3 个月 (last 90d vs days 91–180 ago)
 *   3. `3m_vs_6m_ago`  : 近 3 个月 vs 半年前 (last 90d vs days 181–270 ago)
 *
 * Strictly zero-hallucination:
 * - Never estimates eFTP from low-confidence summary NP without 1Hz streams.
 * - Uses outlier-trimmed MEAN (MAD + Tukey 1.5xIQR outlier removal, never raw mean or single-ride)
 *   for Aerobic EF & Decoupling.
 * - Excludes Z1 active recovery spins (<60% FTP) from EF so resting-HR floor doesn't depress EF.
 * - Filters decoupling strictly to steady-state long rides (>=75m, VI <= 1.12, -5%..+15%) and
 *   requires >=2 rides (30d) or >=3 rides (90d) so 1 noisy ride or high-VI mountain climb
 *   can never distort a period comparison.
 * - Explicitly flags `baselineInsufficient` when the baseline period has sparse/unstreamed rides
 *   so we never show bogus "+84W" or "+23% EF" comparisons against 3 unsynced boundary rides.
 */
import type {
  ActivityRecord,
  ProgressCompareReport,
  ProgressCpComparisonRow,
} from '../../src/types.ts';
import { estimateCurrentFtp } from './ftpEstimator.ts';

export type ProgressComparePreset = '1m_vs_prev1m' | '3m_vs_prev3m' | '3m_vs_6m_ago';

function toChinaYmd(ms: number): string {
  return new Date(ms + 8 * 3600_000).toISOString().slice(0, 10);
}

const COMPARE_BANDS: ReadonlyArray<{ key: string; label: string }> = [
  { key: '15', label: '15s 冲刺' },
  { key: '60', label: '1m 无氧' },
  { key: '300', label: '5m VO2' },
  { key: '1200', label: '20m 阈值' },
  { key: '3600', label: '60m 耐久' },
];

function bestWindowHit(rides: ActivityRecord[], key: string) {
  let best: { watts: number; date: string; name: string } | null = null;
  for (const r of rides) {
    const hit = r.cpWindows?.[key];
    if (hit && hit.watts > 0 && (!best || hit.watts > best.watts)) {
      best = {
        watts: Math.round(hit.watts),
        date: hit.activityDate || r.date,
        name: hit.activityName || r.name,
      };
    }
  }
  return best;
}

function hasRealStreams(r: ActivityRecord): boolean {
  return Object.values(r.cpWindows || {}).some((v) => Boolean(v && v.watts > 0));
}

function calcTrimmedMean(
  values: number[],
  minSpreadFloor: number
): { value: number; count: number; dropped: number } {
  if (values.length <= 2) {
    const avg = values.reduce((s, v) => s + v, 0) / Math.max(1, values.length);
    return { value: avg, count: values.length, dropped: 0 };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const absDevs = sorted.map((v) => Math.abs(v - median)).sort((a, b) => a - b);
  const rawMad = absDevs.length % 2 === 1 ? absDevs[mid] : (absDevs[mid - 1] + absDevs[mid]) / 2;
  const mad = Math.max(rawMad, minSpreadFloor);

  let lo = median - (3.5 * mad) / 0.6745;
  let hi = median + (3.5 * mad) / 0.6745;
  if (sorted.length >= 4) {
    const q1 = sorted[Math.floor((sorted.length - 1) * 0.25)];
    const q3 = sorted[Math.floor((sorted.length - 1) * 0.75)];
    const iqr = Math.max(q3 - q1, minSpreadFloor);
    lo = Math.max(lo, q1 - 1.5 * iqr);
    hi = Math.min(hi, q3 + 1.5 * iqr);
  }
  const inliers = sorted.filter((v) => v >= lo && v <= hi);
  const finalVals = inliers.length >= 2 ? inliers : sorted;
  const avg = finalVals.reduce((s, v) => s + v, 0) / finalVals.length;
  return { value: avg, count: finalVals.length, dropped: sorted.length - finalVals.length };
}

function calcTrimmedAerobicEf(
  rides: ActivityRecord[],
  ftp: number,
  minCount = 2
): { value: number | null; count: number } {
  const minAerobicNp = Math.max(70, Math.round(Math.max(100, ftp || 200) * 0.6));
  const valid = rides
    .filter((r) => {
      if (r.movingSec < 2400 || r.npWatts < minAerobicNp || !r.avgHr || r.avgHr < 105 || r.avgHr > 190) {
        return false;
      }
      // Exclude extreme stochastic sprint/criterium rides (VI > 1.20) where NP inflates EF
      if (r.avgWatts > 0 && r.npWatts / r.avgWatts > 1.2) return false;
      return true;
    })
    .map((r) => r.npWatts / (r.avgHr as number));
  if (valid.length < minCount) return { value: null, count: valid.length };
  const stat = calcTrimmedMean(valid, 0.04);
  return {
    value: Math.round(stat.value * 100) / 100,
    count: stat.count,
  };
}

function calcTrimmedDecoupling(
  rides: ActivityRecord[],
  minCount = 2
): { value: number | null; count: number } {
  // Aerobic decoupling (Pw:Hr) is only physiologically valid on steady-state long rides:
  // >= 75m moving duration, VI = NP / avgWatts <= 1.12 (rejects mountain climb+coast & interval rides),
  // and within [-5%, +15%] (rejects HR dropouts / extreme downhill or bonk spikes).
  const valid = rides
    .filter((r) => {
      if (r.movingSec < 4500) return false;
      if (r.avgWatts < 50 || r.npWatts < 50) return false;
      if (r.npWatts / r.avgWatts > 1.12) return false;
      if (typeof r.decouplingPct !== 'number' || !Number.isFinite(r.decouplingPct)) return false;
      return r.decouplingPct >= -5 && r.decouplingPct <= 15;
    })
    .map((r) => r.decouplingPct as number);
  if (valid.length < minCount) return { value: null, count: valid.length };
  const stat = calcTrimmedMean(valid, 1.0);
  return {
    value: Math.round(stat.value * 10) / 10,
    count: stat.count,
  };
}

function resolveWindowSpec(preset: ProgressComparePreset, nowMs: number) {
  if (preset === '3m_vs_prev3m') {
    const windowDays = 90;
    const recentEndMs = nowMs;
    const recentStartMs = nowMs - (windowDays - 1) * 86400_000;
    const baseEndMs = nowMs - 90 * 86400_000;
    const baseStartMs = baseEndMs - (windowDays - 1) * 86400_000;
    return {
      windowDays,
      recentLabel: '近 3 个月',
      baselineLabel: '上 3 个月',
      recentStartYmd: toChinaYmd(recentStartMs),
      recentEndYmd: toChinaYmd(recentEndMs),
      baseStartYmd: toChinaYmd(baseStartMs),
      baseEndYmd: toChinaYmd(baseEndMs),
      baseEndMs,
    };
  }

  if (preset === '3m_vs_6m_ago') {
    const windowDays = 90;
    const recentEndMs = nowMs;
    const recentStartMs = nowMs - (windowDays - 1) * 86400_000;
    const baseEndMs = nowMs - 180 * 86400_000;
    const baseStartMs = baseEndMs - (windowDays - 1) * 86400_000;
    return {
      windowDays,
      recentLabel: '近 3 个月',
      baselineLabel: '半年前同期（6–9 个月前）',
      recentStartYmd: toChinaYmd(recentStartMs),
      recentEndYmd: toChinaYmd(recentEndMs),
      baseStartYmd: toChinaYmd(baseStartMs),
      baseEndYmd: toChinaYmd(baseEndMs),
      baseEndMs,
    };
  }

  // Default: '1m_vs_prev1m' (这个月 vs 上个月: equal 30d vs 30d)
  const windowDays = 30;
  const recentEndMs = nowMs;
  const recentStartMs = nowMs - (windowDays - 1) * 86400_000;
  const baseEndMs = nowMs - 30 * 86400_000;
  const baseStartMs = baseEndMs - (windowDays - 1) * 86400_000;
  return {
    windowDays,
    recentLabel: '这个月（近 30 天）',
    baselineLabel: '上个月（前 30 天）',
    recentStartYmd: toChinaYmd(recentStartMs),
    recentEndYmd: toChinaYmd(recentEndMs),
    baseStartYmd: toChinaYmd(baseStartMs),
    baseEndYmd: toChinaYmd(baseEndMs),
    baseEndMs,
  };
}

export function buildProgressCompareReport(params: {
  activities: ActivityRecord[];
  currentFtp: number;
  weightKg: number;
  preset?: ProgressComparePreset;
  nowMs?: number;
}): ProgressCompareReport {
  const nowMs = params.nowMs ?? Date.now();
  const preset: ProgressComparePreset = params.preset || '1m_vs_prev1m';
  const safeW = Math.max(35, Number(params.weightKg || 60));

  const spec = resolveWindowSpec(preset, nowMs);
  const recentRides = params.activities.filter(
    (a) => a.date >= spec.recentStartYmd && a.date <= spec.recentEndYmd
  );
  const baselineRides = params.activities.filter(
    (a) => a.date >= spec.baseStartYmd && a.date <= spec.baseEndYmd
  );
  const baselineStreamedRides = baselineRides.filter(hasRealStreams).length;

  // Detect incomplete historical sync (e.g. only 3 stray rides at the old 90-day cutoff with 0 streams)
  const baselineInsufficient =
    baselineRides.length === 0 ||
    baselineStreamedRides === 0 ||
    (spec.windowDays >= 90 && recentRides.length >= 15 && baselineRides.length < 6);

  const weeksDiv = spec.windowDays / 7;
  const recentWeeklyHours =
    Math.round(((recentRides.reduce((s, a) => s + a.movingSec, 0) / 3600) / weeksDiv) * 10) / 10;
  const baselineWeeklyHours =
    Math.round(((baselineRides.reduce((s, a) => s + a.movingSec, 0) / 3600) / weeksDiv) * 10) / 10;

  const recentEst = estimateCurrentFtp({
    activities: recentRides,
    currentFtp: params.currentFtp,
    weightKg: safeW,
    lookbackDays: spec.windowDays,
    nowMs,
  });
  const baseEst = baselineInsufficient
    ? null
    : estimateCurrentFtp({
        activities: baselineRides,
        currentFtp: params.currentFtp,
        weightKg: safeW,
        lookbackDays: spec.windowDays,
        nowMs: spec.baseEndMs,
      });

  // Only trust eFTP backed by genuine 1Hz CP windows (confidence high or medium)
  const recentEFtp =
    recentEst.confidence === 'high' || recentEst.confidence === 'medium' ? recentEst.estimatedFtp : null;
  const baselineEFtp =
    baseEst && (baseEst.confidence === 'high' || baseEst.confidence === 'medium')
      ? baseEst.estimatedFtp
      : null;
  const eFtpDeltaWatts =
    !baselineInsufficient && recentEFtp !== null && baselineEFtp !== null
      ? recentEFtp - baselineEFtp
      : null;

  // Never let a single ride represent an entire month or quarter (trimmed mean requires >=2 rides in 30d, >=3 in 90d)
  const minMetricRides = spec.windowDays >= 90 ? 3 : 2;
  const recentEfStat = calcTrimmedAerobicEf(recentRides, params.currentFtp, minMetricRides);
  const baselineEfStat = baselineInsufficient
    ? { value: null, count: 0 }
    : calcTrimmedAerobicEf(baselineRides, params.currentFtp, minMetricRides);
  const recentEf = recentEfStat.value;
  const baselineEf = baselineEfStat.value;
  const efDeltaPct =
    recentEf !== null && baselineEf !== null && baselineEf > 0
      ? Math.round(((recentEf - baselineEf) / baselineEf) * 1000) / 10
      : null;

  const recentDecStat = calcTrimmedDecoupling(recentRides, minMetricRides);
  const baselineDecStat = baselineInsufficient
    ? { value: null, count: 0 }
    : calcTrimmedDecoupling(baselineRides, minMetricRides);
  const recentAvgDecoupling = recentDecStat.value;
  const baselineAvgDecoupling = baselineDecStat.value;

  const cpRows: ProgressCpComparisonRow[] = COMPARE_BANDS.map(({ key, label }) => {
    const rec = bestWindowHit(recentRides, key);
    const base = baselineInsufficient ? null : bestWindowHit(baselineRides, key);
    const deltaWatts = rec && base ? rec.watts - base.watts : null;
    const deltaPct =
      rec && base && base.watts > 0 ? Math.round(((rec.watts - base.watts) / base.watts) * 1000) / 10 : null;
    return {
      key,
      label,
      recentWatts: rec ? rec.watts : null,
      recentWKg: rec ? Math.round((rec.watts / safeW) * 100) / 100 : null,
      recentDate: rec?.date,
      recentActivityName: rec?.name,
      baselineWatts: base ? base.watts : null,
      baselineWKg: base ? Math.round((base.watts / safeW) * 100) / 100 : null,
      baselineDate: base?.date,
      deltaWatts,
      deltaPct,
      isNewHigh: Boolean(rec && base && rec.watts > base.watts),
    };
  });

  const highlights: string[] = [];
  if (!baselineInsufficient) {
    const improvedRows = cpRows.filter((r) => r.deltaWatts !== null && r.deltaWatts >= 3);
    if (improvedRows.length > 0) {
      highlights.push(
        `相比${spec.baselineLabel}，在 ${improvedRows.map((r) => `${r.label} (+${r.deltaWatts}W)`).join('、')} 明显提升`
      );
    }
    if (eFtpDeltaWatts !== null && eFtpDeltaWatts >= 3) {
      highlights.push(`估算 eFTP 较${spec.baselineLabel}提升 +${eFtpDeltaWatts}W（${baselineEFtp}W → ${recentEFtp}W）`);
    }
    if (efDeltaPct !== null && efDeltaPct >= 1.5) {
      highlights.push(`有氧效率 EF 均值提升 +${efDeltaPct}%（同等功率下心率更低更稳）`);
    }
    if (
      recentAvgDecoupling !== null &&
      baselineAvgDecoupling !== null &&
      recentAvgDecoupling < baselineAvgDecoupling - 0.8
    ) {
      highlights.push(
        `长骑后程解耦均值从 ${baselineAvgDecoupling}% 降至 ${recentAvgDecoupling}%（${baselineDecStat.count} 场 vs ${recentDecStat.count} 场稳态长骑），抗衰减明显变强`
      );
    }
  }

  let summary = '';
  if (recentRides.length === 0) {
    summary = `${spec.recentLabel}暂无已同步骑行记录；点上方「同步近 1 年峰值数据」即可更新。`;
  } else if (baselineInsufficient) {
    summary = `${spec.baselineLabel}（${spec.baseStartYmd} ~ ${spec.baseEndYmd}）当前仅同步到 ${baselineRides.length} 场骑行（含 ${baselineStreamedRides} 场 1Hz 功率流），历史样本尚不完整，暂不计算增幅。请点击「同步近 1 年峰值数据」补全全年历史记录后再对比。`;
  } else if (highlights.length > 0) {
    summary = `对比${spec.baselineLabel}，进步非常清晰：${highlights.join('；')}。`;
  } else if (eFtpDeltaWatts !== null && eFtpDeltaWatts < -6) {
    summary = `${spec.recentLabel}峰值略低于${spec.baselineLabel}（周均 ${recentWeeklyHours}h vs ${baselineWeeklyHours}h），通常说明近期偏有氧打底或未做全力测试，未必代表能力下滑。`;
  } else {
    summary = `${spec.recentLabel}（${recentRides.length} 场 / 周均 ${recentWeeklyHours}h）与${spec.baselineLabel}（${baselineRides.length} 场 / 周均 ${baselineWeeklyHours}h）输出基本持平，底盘保持稳定。`;
  }

  return {
    recentLabel: spec.recentLabel,
    baselineLabel: spec.baselineLabel,
    recentRange: `${spec.recentStartYmd} ~ ${spec.recentEndYmd}`,
    baselineRange: `${spec.baseStartYmd} ~ ${spec.baseEndYmd}`,
    recentRides: recentRides.length,
    baselineRides: baselineRides.length,
    baselineStreamedRides,
    baselineInsufficient,
    recentWeeklyHours,
    baselineWeeklyHours,
    recentEFtp,
    baselineEFtp,
    eFtpDeltaWatts,
    recentEf,
    baselineEf,
    efDeltaPct,
    recentEfCount: recentEfStat.count,
    baselineEfCount: baselineEfStat.count,
    recentAvgDecoupling,
    baselineAvgDecoupling,
    recentDecouplingCount: recentDecStat.count,
    baselineDecouplingCount: baselineDecStat.count,
    decouplingMinSamples: minMetricRides,
    highlights,
    summary,
    cpRows,
  };
}
