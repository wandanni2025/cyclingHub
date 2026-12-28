/**
 * Deterministic Continuous-Window eFTP Estimation Engine.
 *
 * Principles (strictly inherited from cycling-coach-icu/references/power-analysis.md):
 * 1. Zero hallucination: NEVER invents durations longer than real contiguous 1Hz power streams.
 * 2. Multi-anchor transparent modeling: evaluates CP60, CP45, CP30, CP20 (anaerobic-ratio adjusted),
 *    2-parameter Critical Power regression (Work = CP * t + W'), CP12, and CP8 with full ride provenance.
 * 3. Honest confidence grading + non-judgmental coaching copy when recent rides were mostly aerobic.
 */
import type { ActivityRecord, FtpEstimateCandidate, FtpEstimateReport } from '../../src/types.ts';

function toChinaYmd(ms: number): string {
  return new Date(ms + 8 * 3600_000).toISOString().slice(0, 10);
}

interface PeakHit {
  durationSec: number;
  watts: number;
  activityId: string;
  activityDate: string;
  activityName: string;
}

function findBestCpInRides(rides: ActivityRecord[], durationKey: string): PeakHit | null {
  let best: PeakHit | null = null;
  for (const r of rides) {
    const hit = r.cpWindows?.[durationKey];
    if (hit && hit.watts > 0 && (!best || hit.watts > best.watts)) {
      best = {
        durationSec: hit.durationSec || Number(durationKey),
        watts: Math.round(hit.watts * 10) / 10,
        activityId: hit.activityId || r.id,
        activityDate: hit.activityDate || r.date,
        activityName: hit.activityName || r.name,
      };
    }
  }
  return best;
}

/**
 * 2-Parameter Critical Power model: Work(t) = CP * t + W'
 * Fits ordinary least squares across available maximal duration anchors in [180s, 3600s].
 * Requires at least one short/VO2 anchor (<=480s) and one long sustained anchor (>=720s).
 */
function fitTwoParameterCp(
  peaks: Record<string, PeakHit | null>
): { cpWatts: number; wPrimeKj: number; eFtpWatts: number; usedLabels: string[] } | null {
  const orderedKeys: Array<[string, string]> = [
    ['180', '3m'],
    ['300', '5m'],
    ['480', '8m'],
    ['720', '12m'],
    ['1200', '20m'],
    ['1800', '30m'],
    ['2700', '45m'],
    ['3600', '60m'],
  ];

  // Keep only monotonic non-increasing power points (envelope of genuine maximal efforts)
  const rawPoints: Array<{ t: number; p: number; label: string }> = [];
  for (const [k, label] of orderedKeys) {
    const hit = peaks[k];
    if (hit && hit.watts >= 60) {
      rawPoints.push({ t: Number(k), p: hit.watts, label });
    }
  }

  // Filter out clearly sub-maximal shorter points (where a longer duration has higher avg power)
  const envelope: Array<{ t: number; p: number; label: string }> = [];
  for (let i = 0; i < rawPoints.length; i++) {
    const cur = rawPoints[i];
    const beatenByLonger = rawPoints.slice(i + 1).some((longer) => longer.p >= cur.p * 0.995);
    if (!beatenByLonger) envelope.push(cur);
  }

  const shortPts = envelope.filter((x) => x.t <= 480);
  const longPts = envelope.filter((x) => x.t >= 720);
  if (shortPts.length === 0 || longPts.length === 0) return null;

  // Use the highest-leverage representative short (prefer 300s or 180s) and long (prefer 1200s+ points)
  const selected = [
    shortPts.find((x) => x.t === 300) || shortPts[0],
    ...longPts.filter((x) => x.t === 1200 || x.t === 1800 || x.t === 2700 || x.t === 3600 || x.t === 720),
  ];
  const unique = Array.from(new Map(selected.map((x) => [x.t, x])).values());
  if (unique.length < 2) return null;

  const n = unique.length;
  let sumT = 0;
  let sumW = 0;
  let sumTT = 0;
  let sumTW = 0;
  for (const pt of unique) {
    const work = pt.p * pt.t;
    sumT += pt.t;
    sumW += work;
    sumTT += pt.t * pt.t;
    sumTW += pt.t * work;
  }
  const denom = n * sumTT - sumT * sumT;
  if (Math.abs(denom) < 1e-6) return null;

  const cp = (n * sumTW - sumT * sumW) / denom;
  const wPrimeJ = (sumW - cp * sumT) / n;
  const wPrimeKj = Math.round((wPrimeJ / 1000) * 10) / 10;

  // Physiological sanity bounds: CP > 80W and W' between 4 kJ and 38 kJ
  if (cp < 80 || cp > 580 || wPrimeKj < 4 || wPrimeKj > 38) return null;

  // Critical Power slightly exceeds classic 60-min FTP by ~2% for most amateurs
  const eFtpWatts = Math.round(cp * 0.98);
  return {
    cpWatts: Math.round(cp),
    wPrimeKj,
    eFtpWatts,
    usedLabels: unique.map((u) => u.label),
  };
}

function buildZonesPreview(ftp: number) {
  const safe = Math.max(80, Math.round(ftp));
  return [
    { zone: 'Z1', label: '主动恢复', minW: 0, maxW: Math.round(safe * 0.55) },
    { zone: 'Z2', label: '有氧耐力', minW: Math.round(safe * 0.56), maxW: Math.round(safe * 0.75) },
    { zone: 'Z3', label: '节奏 / 甜区', minW: Math.round(safe * 0.76), maxW: Math.round(safe * 0.90) },
    { zone: 'Z4', label: '阈值', minW: Math.round(safe * 0.91), maxW: Math.round(safe * 1.05) },
    { zone: 'Z5', label: 'VO2max', minW: Math.round(safe * 1.06), maxW: Math.round(safe * 1.20) },
    { zone: 'Z6', label: '无氧能力', minW: Math.round(safe * 1.21), maxW: Math.round(safe * 1.50) },
  ];
}

export function estimateCurrentFtp(params: {
  activities: ActivityRecord[];
  currentFtp: number;
  weightKg: number;
  lookbackDays?: number;
  nowMs?: number;
}): FtpEstimateReport {
  const lookbackDays = Math.min(180, Math.max(14, Math.round(params.lookbackDays || 42)));
  const nowMs = params.nowMs ?? Date.now();
  const todayYmd = toChinaYmd(nowMs);
  const startYmd = toChinaYmd(nowMs - (lookbackDays - 1) * 86400_000);
  const currentFtp = Math.max(80, Math.round(params.currentFtp || 200));
  const safeWeight = Math.max(35, Number(params.weightKg || 60));

  const windowRides = params.activities
    .filter((a) => a.date >= startYmd && a.date <= todayYmd)
    .sort((a, b) => b.date.localeCompare(a.date));

  const ridesWithPower = windowRides.filter(
    (a) => a.npWatts > 0 || a.avgWatts > 0 || Object.values(a.cpWindows || {}).some((v) => v && v.watts > 0)
  );
  const ridesWithStreams = windowRides.filter((a) =>
    Object.values(a.cpWindows || {}).some((v) => v && v.watts > 0)
  );

  const durations = ['180', '300', '480', '720', '1200', '1800', '2700', '3600'] as const;
  const peaks: Record<string, PeakHit | null> = {};
  for (const d of durations) {
    peaks[d] = findBestCpInRides(windowRides, d);
  }

  const candidates: FtpEstimateCandidate[] = [];

  // 1. Direct 60m effort
  if (peaks['3600']) {
    const h = peaks['3600'];
    candidates.push({
      id: 'cp60',
      method: '60 分钟实测持续功率',
      durationLabel: '60m',
      rawWatts: Math.round(h.watts),
      factorLabel: '× 1.00',
      estimatedFtp: Math.round(h.watts),
      activityId: h.activityId,
      activityDate: h.activityDate,
      activityName: h.activityName,
      tier: 'primary',
    });
  }

  // 2. 45m sustained climb/TT effort
  if (peaks['2700']) {
    const h = peaks['2700'];
    candidates.push({
      id: 'cp45',
      method: '45 分钟持续爬坡 / TT',
      durationLabel: '45m',
      rawWatts: Math.round(h.watts),
      factorLabel: '× 0.98',
      estimatedFtp: Math.round(h.watts * 0.98),
      activityId: h.activityId,
      activityDate: h.activityDate,
      activityName: h.activityName,
      tier: 'primary',
    });
  }

  // 3. 30m sustained effort
  if (peaks['1800']) {
    const h = peaks['1800'];
    candidates.push({
      id: 'cp30',
      method: '30 分钟持续阈值段',
      durationLabel: '30m',
      rawWatts: Math.round(h.watts),
      factorLabel: '× 0.96',
      estimatedFtp: Math.round(h.watts * 0.96),
      activityId: h.activityId,
      activityDate: h.activityDate,
      activityName: h.activityName,
      tier: 'primary',
    });
  }

  // 4. Classic 20m effort with anaerobic-reserve calibration when CP5 is present
  if (peaks['1200']) {
    const h = peaks['1200'];
    let factor = 0.95;
    let note = '经典 95% 系数';
    if (peaks['300'] && peaks['300'].watts > h.watts) {
      const ratio = peaks['300'].watts / h.watts;
      if (ratio >= 1.24) {
        factor = 0.935;
        note = `无氧比例偏高 (5m/20m=${ratio.toFixed(2)})，保守按 93.5%`;
      } else if (ratio <= 1.15) {
        factor = 0.955;
        note = `耐力型功率曲线 (5m/20m=${ratio.toFixed(2)})，按 95.5%`;
      }
    }
    candidates.push({
      id: 'cp20',
      method: '20 分钟连续峰值换算',
      durationLabel: '20m',
      rawWatts: Math.round(h.watts),
      factorLabel: `× ${factor.toFixed(3).replace(/0$/, '')}`,
      estimatedFtp: Math.round(h.watts * factor),
      activityId: h.activityId,
      activityDate: h.activityDate,
      activityName: h.activityName,
      tier: 'primary',
      note,
    });
  }

  // 5. 2-Parameter CP Model (Work = CP * t + W')
  const cpModel = fitTwoParameterCp(peaks);
  if (cpModel) {
    candidates.push({
      id: 'cp_model',
      method: `2 参数 CP 临界功率模型 (${cpModel.usedLabels.join('+')})`,
      durationLabel: '多窗拟合',
      rawWatts: cpModel.cpWatts,
      factorLabel: `CP×0.98 · W'=${cpModel.wPrimeKj}kJ`,
      estimatedFtp: cpModel.eFtpWatts,
      activityId: peaks['1200']?.activityId || peaks['1800']?.activityId || '',
      activityDate: peaks['1200']?.activityDate || peaks['1800']?.activityDate || todayYmd,
      activityName: `基于 ${cpModel.usedLabels.join(' / ')} 连续窗拟合`,
      tier: 'model',
      note: `推算临界功率 CP ${cpModel.cpWatts}W，无氧做功储备 W' ≈ ${cpModel.wPrimeKj} kJ`,
    });
  }

  // 6. 12m & 8m secondary anchors
  if (peaks['720']) {
    const h = peaks['720'];
    candidates.push({
      id: 'cp12',
      method: '12 分钟爬坡 / 阈值段',
      durationLabel: '12m',
      rawWatts: Math.round(h.watts),
      factorLabel: '× 0.92',
      estimatedFtp: Math.round(h.watts * 0.92),
      activityId: h.activityId,
      activityDate: h.activityDate,
      activityName: h.activityName,
      tier: 'secondary',
    });
  }

  if (peaks['480']) {
    const h = peaks['480'];
    candidates.push({
      id: 'cp8',
      method: '8 分钟高强度区间',
      durationLabel: '8m',
      rawWatts: Math.round(h.watts),
      factorLabel: '× 0.90',
      estimatedFtp: Math.round(h.watts * 0.90),
      activityId: h.activityId,
      activityDate: h.activityDate,
      activityName: h.activityName,
      tier: 'secondary',
    });
  }

  // Fallback: when no 1Hz streams exist yet, inspect longest sustained >=45m ride NP conservatively
  if (candidates.length === 0 && ridesWithPower.length > 0) {
    const longNpRides = ridesWithPower
      .filter((r) => r.movingSec >= 2700 && r.npWatts > 0)
      .sort((a, b) => b.npWatts - a.npWatts);
    if (longNpRides.length > 0) {
      const top = longNpRides[0];
      const mins = Math.round(top.movingSec / 60);
      const factor = mins >= 90 ? 1.05 : mins >= 60 ? 1.0 : 0.96;
      candidates.push({
        id: 'summary_np',
        method: `长骑标准化功率粗估（无 1Hz 功率流）`,
        durationLabel: `${mins}m NP`,
        rawWatts: Math.round(top.npWatts),
        factorLabel: `× ${factor.toFixed(2)}`,
        estimatedFtp: Math.round(top.npWatts * factor),
        activityId: top.id,
        activityDate: top.date,
        activityName: top.name,
        tier: 'fallback',
        note: '当前活动尚未拉取 1Hz 功率流，仅作参考；点击单次活动「分析」或「同步最新」可获得高精度连续窗估算。',
      });
    }
  }

  // Sort candidates by estimatedFtp descending within primary/model first for clean display
  const primaryDirect = candidates.filter((c) => c.tier === 'primary');
  const secondaryDirect = candidates.filter((c) => c.tier === 'secondary');
  const modelCandidate = candidates.find((c) => c.tier === 'model') || null;
  const fallbackCandidate = candidates.find((c) => c.tier === 'fallback') || null;

  let estimatedFtp: number | null = null;
  let confidence: FtpEstimateReport['confidence'] = 'insufficient';
  let confidenceLabel = '样本不足';
  let primaryAnchorId: string | null = null;

  if (primaryDirect.length > 0) {
    // Best genuine >=20m continuous anchor
    const topPrimary = [...primaryDirect].sort((a, b) => b.estimatedFtp - a.estimatedFtp)[0];
    primaryAnchorId = topPrimary.id;

    // If 2-parameter CP model agrees within ±7%, blend 75% top direct + 25% CP model for stability
    if (
      modelCandidate &&
      Math.abs(modelCandidate.estimatedFtp - topPrimary.estimatedFtp) / Math.max(1, topPrimary.estimatedFtp) <= 0.07
    ) {
      estimatedFtp = Math.round(topPrimary.estimatedFtp * 0.75 + modelCandidate.estimatedFtp * 0.25);
    } else {
      estimatedFtp = topPrimary.estimatedFtp;
    }

    // If a strong 12m/8m climb clearly exceeds a sub-maximal 20m ride (e.g., rider only did short hills recently),
    // gently cap secondary pull at +4% above 20m anchor unless 20m was very easy (<85% of current FTP).
    if (secondaryDirect.length > 0) {
      const topSec = [...secondaryDirect].sort((a, b) => b.estimatedFtp - a.estimatedFtp)[0];
      if (topSec.estimatedFtp > estimatedFtp + 4) {
        if (topPrimary.estimatedFtp < currentFtp * 0.88 && topSec.estimatedFtp > topPrimary.estimatedFtp) {
          estimatedFtp = Math.round(topSec.estimatedFtp * 0.65 + topPrimary.estimatedFtp * 0.35);
          primaryAnchorId = topSec.id;
        } else {
          estimatedFtp = Math.min(topSec.estimatedFtp, Math.round(estimatedFtp * 1.03));
        }
      }
    }

    confidence = primaryDirect.length >= 2 || Boolean(modelCandidate) ? 'high' : 'medium';
    confidenceLabel = confidence === 'high' ? '高置信（多窗互证）' : '中等置信（单窗实测）';
  } else if (secondaryDirect.length > 0) {
    const topSec = [...secondaryDirect].sort((a, b) => b.estimatedFtp - a.estimatedFtp)[0];
    estimatedFtp = topSec.estimatedFtp;
    primaryAnchorId = topSec.id;
    confidence = secondaryDirect.length >= 2 ? 'medium' : 'low';
    confidenceLabel = confidence === 'medium' ? '中等置信（8–12m 爬坡推算）' : '偏低置信（仅短时峰值）';
  } else if (fallbackCandidate) {
    estimatedFtp = fallbackCandidate.estimatedFtp;
    primaryAnchorId = fallbackCandidate.id;
    confidence = 'low';
    confidenceLabel = '低置信（缺 1Hz 功率流）';
  }

  // Clamp physiological sanity
  if (estimatedFtp !== null) {
    estimatedFtp = Math.max(80, Math.min(580, estimatedFtp));
  }

  const deltaWatts = estimatedFtp !== null ? estimatedFtp - currentFtp : 0;
  const deltaPct = estimatedFtp !== null ? Math.round((deltaWatts / currentFtp) * 1000) / 10 : 0;
  const currentWKg = Math.round((currentFtp / safeWeight) * 100) / 100;
  const estimatedWKg = estimatedFtp !== null ? Math.round((estimatedFtp / safeWeight) * 100) / 100 : null;

  let suggestedAction: FtpEstimateReport['suggestedAction'] = 'need_more_data';
  let explanation = '';

  if (estimatedFtp === null) {
    suggestedAction = 'need_more_data';
    explanation =
      ridesWithPower.length === 0
        ? `近 ${lookbackDays} 天暂未检测到带功率数据的骑行记录。连接 Intervals.icu / Strava 或上传 .FIT 文件后，即可自动估算当前 FTP。`
        : `近 ${lookbackDays} 天有 ${ridesWithPower.length} 场功率记录，但暂无 8 分钟以上连续功率流。可切换「近 90 天」查看，或在首页点开近期长骑「分析」补齐 1Hz 功率流。`;
  } else if (deltaWatts >= 5) {
    suggestedAction = 'upgrade';
    explanation = `近 ${lookbackDays} 天实测连续功率表现已超出当前设定 ${deltaWatts}W（+${deltaPct}%），当前区间偏低，建议一键同步至 ${estimatedFtp}W，避免阈值/VO2 课表强度不足。`;
  } else if (deltaWatts >= -4 && deltaWatts <= 4) {
    suggestedAction = 'keep';
    explanation = `估算结果 ${estimatedFtp}W 与你当前设定的 ${currentFtp}W 基本一致（差值仅 ${deltaWatts >= 0 ? '+' : ''}${deltaWatts}W），现有功率区间设置很准确，无需频繁改动。`;
  } else if (confidence === 'low' || primaryDirect.length === 0) {
    suggestedAction = 'keep';
    explanation = `近 ${lookbackDays} 天估算为 ${estimatedFtp}W（低于设定 ${Math.abs(deltaWatts)}W），但这段时间缺少 20 分钟以上全力持续测试，大概率只是近期以有氧为主，不一定代表能力下滑，建议先保持 ${currentFtp}W 或切换「近 90 天」核对。`;
  } else {
    suggestedAction = 'adjust_down';
    explanation = `近 ${lookbackDays} 天最佳持续输出对应约 ${estimatedFtp}W（较当前 ${currentFtp}W 低 ${Math.abs(deltaWatts)}W）。若近期一直有做阈值/爬坡课却觉得很吃力，建议下调至 ${estimatedFtp}W 保护恢复；若只是近期刻意低强度有氧，也可继续保持原设定。`;
  }

  return {
    lookbackDays,
    startDate: startYmd,
    endDate: todayYmd,
    ridesScanned: windowRides.length,
    ridesWithStreams: ridesWithStreams.length,
    currentFtp,
    currentWKg,
    estimatedFtp,
    estimatedWKg,
    deltaWatts,
    deltaPct,
    wPrimeKj: cpModel?.wPrimeKj ?? null,
    confidence,
    confidenceLabel,
    suggestedAction,
    explanation,
    primaryAnchorId,
    candidates,
    zonesCurrent: buildZonesPreview(currentFtp),
    zonesEstimated: buildZonesPreview(estimatedFtp ?? currentFtp),
  };
}
