/**
 * Multi-Period Progress Comparison Engine.
 * Answers every cyclist's #1 retention question: "Am I actually getting stronger?"
 *
 * Strictly zero-hallucination:
 * - Uses ONLY genuine continuous-window CP peaks (`cpWindows`) computed from 1Hz power streams.
 * - Compares Recent Window (default last 30d or 42d) vs Prior Baseline Window (preceding 60d or older history).
 * - Also tracks eFTP progression, weekly hours, and Aerobic Efficiency (EF = NP / avgHr) + Pw:HR decoupling.
 */
import type {
  ActivityRecord,
  ProgressCompareReport,
  ProgressCpComparisonRow,
} from '../../src/types.ts';
import { estimateCurrentFtp } from './ftpEstimator.ts';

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

function calcAerobicEf(rides: ActivityRecord[]): number | null {
  const valid = rides
    .filter((r) => r.movingSec >= 2400 && r.npWatts > 60 && r.avgHr && r.avgHr >= 105 && r.avgHr <= 190)
    .map((r) => r.npWatts / (r.avgHr as number));
  if (valid.length === 0) return null;
  return Math.round((valid.reduce((s, v) => s + v, 0) / valid.length) * 100) / 100;
}

function calcAvgDecoupling(rides: ActivityRecord[]): number | null {
  const valid = rides
    .filter((r) => r.movingSec >= 2700 && typeof r.decouplingPct === 'number' && Number.isFinite(r.decouplingPct))
    .map((r) => r.decouplingPct as number);
  if (valid.length === 0) return null;
  return Math.round((valid.reduce((s, v) => s + v, 0) / valid.length) * 10) / 10;
}

export function buildProgressCompareReport(params: {
  activities: ActivityRecord[];
  currentFtp: number;
  weightKg: number;
  recentDays?: number;
  baselineDays?: number;
  nowMs?: number;
}): ProgressCompareReport {
  const nowMs = params.nowMs ?? Date.now();
  const recentDays = Math.min(90, Math.max(14, Math.round(params.recentDays || 30)));
  const baselineDays = Math.min(180, Math.max(30, Math.round(params.baselineDays || 60)));
  const safeW = Math.max(35, Number(params.weightKg || 60));

  const todayYmd = toChinaYmd(nowMs);
  const recentStartYmd = toChinaYmd(nowMs - (recentDays - 1) * 86400_000);
  const baseEndMs = nowMs - recentDays * 86400_000;
  const baseEndYmd = toChinaYmd(baseEndMs);
  const baseStartYmd = toChinaYmd(baseEndMs - (baselineDays - 1) * 86400_000);

  const recentRides = params.activities.filter((a) => a.date >= recentStartYmd && a.date <= todayYmd);
  let baselineRides = params.activities.filter((a) => a.date >= baseStartYmd && a.date <= baseEndYmd);
  let effectiveBaseLabel = `前 ${baselineDays} 天基线`;
  let effectiveBaseRange = `${baseStartYmd} ~ ${baseEndYmd}`;

  // If the immediate prior window is empty, fall back to any older recorded activities before recentStartYmd
  if (baselineRides.length === 0) {
    const older = params.activities.filter((a) => a.date < recentStartYmd);
    if (older.length > 0) {
      baselineRides = older;
      const dates = older.map((o) => o.date).sort();
      effectiveBaseLabel = '更早历史基线';
      effectiveBaseRange = `${dates[0]} ~ ${dates[dates.length - 1]}`;
    }
  }

  const recentWeeklyHours =
    Math.round(((recentRides.reduce((s, a) => s + a.movingSec, 0) / 3600) / (recentDays / 7)) * 10) / 10;
  const baselineWeeklyHours =
    baselineRides.length > 0
      ? Math.round(((baselineRides.reduce((s, a) => s + a.movingSec, 0) / 3600) / (baselineDays / 7)) * 10) / 10
      : 0;

  const recentEst = estimateCurrentFtp({
    activities: recentRides,
    currentFtp: params.currentFtp,
    weightKg: safeW,
    lookbackDays: recentDays,
    nowMs,
  });
  const baseEst = estimateCurrentFtp({
    activities: baselineRides,
    currentFtp: params.currentFtp,
    weightKg: safeW,
    lookbackDays: Math.max(baselineDays, 90),
    nowMs: baseEndMs,
  });

  const recentEFtp = recentEst.estimatedFtp;
  const baselineEFtp = baseEst.estimatedFtp;
  const eFtpDeltaWatts =
    recentEFtp !== null && baselineEFtp !== null ? recentEFtp - baselineEFtp : null;

  const recentEf = calcAerobicEf(recentRides);
  const baselineEf = calcAerobicEf(baselineRides);
  const efDeltaPct =
    recentEf !== null && baselineEf !== null && baselineEf > 0
      ? Math.round(((recentEf - baselineEf) / baselineEf) * 1000) / 10
      : null;

  const recentAvgDecoupling = calcAvgDecoupling(recentRides);
  const baselineAvgDecoupling = calcAvgDecoupling(baselineRides);

  const cpRows: ProgressCpComparisonRow[] = COMPARE_BANDS.map(({ key, label }) => {
    const rec = bestWindowHit(recentRides, key);
    const base = bestWindowHit(baselineRides, key);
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
  const improvedRows = cpRows.filter((r) => r.deltaWatts !== null && r.deltaWatts >= 3);
  if (improvedRows.length > 0) {
    highlights.push(
      `近期在 ${improvedRows.map((r) => `${r.label} (+${r.deltaWatts}W)`).join('、')} 刷新阶段新高`
    );
  }
  if (eFtpDeltaWatts !== null && eFtpDeltaWatts >= 3) {
    highlights.push(`估算 eFTP 较前期提升 +${eFtpDeltaWatts}W（${baselineEFtp}W → ${recentEFtp}W）`);
  }
  if (efDeltaPct !== null && efDeltaPct >= 1.5) {
    highlights.push(`有氧效率 EF 提升 +${efDeltaPct}%（同等功率下心率更稳更省力）`);
  }
  if (
    recentAvgDecoupling !== null &&
    baselineAvgDecoupling !== null &&
    recentAvgDecoupling < baselineAvgDecoupling - 0.8
  ) {
    highlights.push(
      `长骑后程解耦由 ${baselineAvgDecoupling}% 降至 ${recentAvgDecoupling}%，抗衰减明显变好`
    );
  }

  let summary = '';
  if (recentRides.length === 0) {
    summary = `近 ${recentDays} 天暂无已同步骑行记录；点击首页「同步最新」或上传 .FIT 即可查看跨阶段进步对比。`;
  } else if (baselineRides.length === 0) {
    summary = `已记录近 ${recentDays} 天 ${recentRides.length} 场骑行作为当前基准；随着更多历史记录同步或继续训练，这里会自动对照你的 CP 曲线与有氧效率变化。`;
  } else if (highlights.length > 0) {
    summary = `肉眼可见的扎实进步：${highlights.join('；')}。继续保持当前恢复与节奏即可。`;
  } else if (eFtpDeltaWatts !== null && eFtpDeltaWatts < -6) {
    summary = `近期峰值略低于前期基线，但这通常反映近期以有氧打底或未做全力测试（周均 ${recentWeeklyHours}h vs 前期 ${baselineWeeklyHours}h），未必是能力倒退，可结合体感与恢复指标判断。`;
  } else {
    summary = `近 ${recentDays} 天共 ${recentRides.length} 场（周均 ${recentWeeklyHours}h），整体输出与前期（周均 ${baselineWeeklyHours}h）保持稳定，适合通过 1–2 次针对性爬坡/阈值课突破新高度。`;
  }

  return {
    recentLabel: `近 ${recentDays} 天`,
    baselineLabel: effectiveBaseLabel,
    recentRange: `${recentStartYmd} ~ ${todayYmd}`,
    baselineRange: effectiveBaseRange,
    recentRides: recentRides.length,
    baselineRides: baselineRides.length,
    recentWeeklyHours,
    baselineWeeklyHours,
    recentEFtp,
    baselineEFtp,
    eFtpDeltaWatts,
    recentEf,
    baselineEf,
    efDeltaPct,
    recentAvgDecoupling,
    baselineAvgDecoupling,
    highlights,
    summary,
    cpRows,
  };
}
