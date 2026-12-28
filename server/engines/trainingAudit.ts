/**
 * 30-Day Physiological Training Audit Engine.
 * Reads the athlete's real synced rides from the past 30 days (Asia/Shanghai)
 * and synthesizes weekly volume/TSS progression, stimulus mix, continuous CP peaks,
 * aerobic decoupling, longest ride, and readiness cues for the AI Coach.
 */
import type { ActivityRecord, TrainingAudit30d } from '../../src/types.ts';

function toChinaYmd(ms: number): string {
  return new Date(ms + 8 * 3600_000).toISOString().slice(0, 10);
}

function diffDays(olderYmd: string, newerYmd: string): number {
  const [y1, m1, d1] = olderYmd.split('-').map(Number);
  const [y2, m2, d2] = newerYmd.split('-').map(Number);
  return Math.round((Date.UTC(y2, (m2 || 1) - 1, d2 || 1) - Date.UTC(y1, (m1 || 1) - 1, d1 || 1)) / 86400000);
}

export function buildLast30DaysAudit(
  activities: ActivityRecord[],
  ftp: number,
  weightKg: number,
  nowMs = Date.now()
): TrainingAudit30d {
  const todayYmd = toChinaYmd(nowMs);
  const startYmd = toChinaYmd(nowMs - 29 * 86400_000);
  const safeFtp = Math.max(80, ftp || 200);
  const safeW = Math.max(40, weightKg || 60);

  const rides = [...activities]
    .filter((a) => a.date >= startYmd && a.date <= todayYmd)
    .sort((a, b) => b.date.localeCompare(a.date));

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
  const longestRideMin = Math.round(Math.max(0, ...rides.map((a) => a.movingSec || 0)) / 60);

  // 4 rolling 7-day buckets: W-4 (days 21-27 ago) -> W-1 (last 7 days)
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

  // Stimulus breakdown
  const stimulusBreakdown: Record<string, number> = {};
  for (const r of rides) {
    stimulusBreakdown[r.stimulusClass] = (stimulusBreakdown[r.stimulusClass] || 0) + 1;
  }

  // 30-day best continuous CP peaks
  const cpKeys: Array<[string, string]> = [
    ['15', '15s'],
    ['60', '1m'],
    ['300', '5m'],
    ['1200', '20m'],
    ['3600', '60m'],
  ];
  const cpPeaks: TrainingAudit30d['cpPeaks'] = [];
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
      cpPeaks.push({
        key: k,
        label,
        watts: Math.round(bestW),
        wKg: Math.round((bestW / safeW) * 100) / 100,
        pctFtp: Math.round((bestW / safeFtp) * 100),
        date: bestDate,
      });
    }
  }

  // Average aerobic decoupling on rides >= 45m with physiologically valid decoupling (-15%..+20%)
  const validDec = rides
    .filter(
      (r) =>
        r.movingSec >= 2700 &&
        typeof r.decouplingPct === 'number' &&
        Number.isFinite(r.decouplingPct) &&
        r.decouplingPct >= -15 &&
        r.decouplingPct <= 20
    )
    .map((r) => r.decouplingPct as number);
  const avgDecouplingPct =
    validDec.length > 0
      ? Math.round((validDec.reduce((s, v) => s + v, 0) / validDec.length) * 10) / 10
      : null;

  // Readiness & trend verdict
  const last7 = weeklyBuckets[3];
  const prev3AvgHours = (weeklyBuckets[0].hours + weeklyBuckets[1].hours + weeklyBuckets[2].hours) / 3;
  const last7Tss = last7.tss;

  let statusTag = '稳定积累';
  let coachOpeningInsight = '';
  if (totalRides === 0) {
    statusTag = '待同步数据';
    coachOpeningInsight = '近 30 天暂未读取到已同步骑行记录；你可以先点上方「同步最新」或直接告诉我你近一个月的骑量与状态。';
  } else if (last7.rides === 0) {
    statusTag = '近7天休整';
    coachOpeningInsight = `近 30 天共骑行 ${totalRides} 场（周均 ${avgWeeklyHours}h，累计 ${totalTss} TSS），但近 7 天暂无记录，首周建议温和过渡激活。`;
  } else if (last7Tss >= 480 || (prev3AvgHours >= 3 && last7.hours > prev3AvgHours * 1.45)) {
    statusTag = '近期负荷偏高';
    coachOpeningInsight = `近 30 天共骑行 ${totalRides} 场（周均 ${avgWeeklyHours}h，累计 ${totalTss} TSS），且近 7 天负荷明显冲高（${last7.hours}h / ${last7Tss} TSS），制定计划时需先注意防过劳与恢复。`;
  } else if (qualityCount >= 7) {
    statusTag = '高强度频次偏密';
    coachOpeningInsight = `近 30 天共骑行 ${totalRides} 场、包含 ${qualityCount} 次质量刺激（周均 ${avgWeeklyHours}h），强度密度偏高，后续计划应严格守住“每周最多 2 次质量课”并补充有氧底座。`;
  } else if (avgWeeklyHours >= 6 && longestRideMin >= 150) {
    statusTag = '耐力底座扎实';
    coachOpeningInsight = `近 30 天共骑行 ${totalRides} 场（周均 ${avgWeeklyHours}h，最长单骑 ${(longestRideMin / 60).toFixed(1)}h，${qualityCount} 次质量刺激），有氧耐力底座扎实，可以直接衔接专项强度提升。`;
  } else {
    statusTag = '稳步建设期';
    coachOpeningInsight = `近 30 天共骑行 ${totalRides} 场（周均 ${avgWeeklyHours}h，累计 ${totalTss} TSS，${qualityCount} 次质量刺激，最长单骑 ${longestRideMin} 分钟），具备良好的循序渐进起点。`;
  }

  // Representative rides list for LLM context (up to 12 most recent / impactful rides within 30d)
  const keyRides = rides.slice(0, 12).map((r) => ({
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
    workBlockSummary: r.workBlocks
      .slice(0, 3)
      .map((b) => `${b.kind} ${Math.round(b.durationSec / 60)}m@${Math.round(b.pctFtp ?? 0)}%`)
      .join(' / '),
  }));

  return {
    startDate: startYmd,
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
  };
}

/** Format the 30-day audit cleanly for LLM coaching prompts (aggregated summary only, zero raw stream arrays). */
export function formatAudit30dForPrompt(audit: TrainingAudit30d): string {
  if (audit.totalRides === 0) {
    return `近 30 天（${audit.startDate} 至 ${audit.endDate}）暂无已同步骑行记录。`;
  }

  const weekLines = audit.weeklyBuckets
    .map((w) => `${w.label}: ${w.rides}场 / ${w.hours}h / ${w.tss} TSS / ${w.quality}次质量`)
    .join(' ｜ ');

  const cpLine =
    audit.cpPeaks.length > 0
      ? audit.cpPeaks.map((c) => `${c.label} ${c.watts}W (${c.wKg}W/kg, ${c.pctFtp}%FTP)`).join(' / ')
      : '暂无功率峰值流';

  const rideLines = audit.keyRides
    .map(
      (r) =>
        `- ${r.date} 「${r.name}」: ${r.durationMin}m, ${r.distanceKm}km, ↗${r.elevationM}m${
          r.npWatts > 0 ? `, NP ${r.npWatts}W, IF ${r.intensityFactor.toFixed(2)}, TSS ${r.tss}, ${r.workKj}kJ` : ''
        }${r.decouplingPct !== null ? `, 解耦 ${r.decouplingPct}%` : ''}${
          r.countsAsQuality ? ' [质量刺激]' : ''
        }${r.workBlockSummary ? `｜做功块: ${r.workBlockSummary}` : ''}`
    )
    .join('\n');

  return [
    `【近 30 天训练审计（${audit.startDate} 至 ${audit.endDate}）】`,
    `- 总体负荷：共 ${audit.totalRides} 场，总时长 ${audit.totalHours}h（周均 ${audit.avgWeeklyHours}h），总距离 ${audit.totalDistanceKm}km，总爬升 ${audit.totalElevationM}m，累计做功 ${audit.totalKj}kJ，总 TSS ${audit.totalTss}（周均 ${audit.avgWeeklyTss} TSS）`,
    `- 质量与耐力：有效质量刺激 ${audit.qualityCount} 次，最长单次骑行 ${audit.longestRideMin} 分钟${
      audit.avgDecouplingPct !== null ? `，长骑平均功率心率解耦 ${audit.avgDecouplingPct}%` : ''
    }，系统状态初判：${audit.statusTag}`,
    `- 近 4 周负荷趋势：${weekLines}`,
    `- 近 30 天连续窗峰值：${cpLine}`,
    `- 近 30 天具体骑行明细（最新优先）：\n${rideLines}`,
  ].join('\n');
}
