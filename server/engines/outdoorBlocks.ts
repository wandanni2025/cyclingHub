/**
 * Outdoor, race, group-ride, and free-ride work-block detector.
 * Faithfully implements cycling-coach-icu/references/outdoor-work-blocks.md
 * and scripts/outdoor_blocks.py.
 */
import type { OutdoorWorkBlock, StreamPreviewPoint, Zone } from '../../src/types.ts';
import { getZone } from '../../src/types.ts';

export interface OutdoorStreamPayload {
  time: number[];
  watts: number[];
  heartrate?: Array<number | null>;
  cadence?: Array<number | null>;
  altitude?: Array<number | null>;
  grade_smooth?: Array<number | null>;
}

export interface OutdoorAnalysisResult {
  rideDurationSec: number;
  avgWatts: number;
  npWatts: number;
  workKj: number;
  decouplingPct: number | null;
  thresholdWatts: number;
  workBlocks: OutdoorWorkBlock[];
  clusters: Array<{
    summary: string;
    totalHardSec: number;
    blockCount: number;
    placement: 'fresh' | 'mid' | 'late';
  }>;
  stimulusClass: 'recovery' | 'endurance' | 'tempo_threshold' | 'vo2_climb' | 'race_stochastic' | 'mixed_quality';
  countsAsQuality: boolean;
  hrValid: boolean;
  coachingNote: string;
}

export function normalizedPower(power: number[]): number | null {
  if (power.length < 30) return null;
  let sum30 = 0;
  for (let i = 0; i < 30; i++) sum30 += power[i];
  let fourthSum = (sum30 / 30) ** 4;
  let count = 1;
  for (let i = 30; i < power.length; i++) {
    sum30 += power[i] - power[i - 30];
    fourthSum += (sum30 / 30) ** 4;
    count++;
  }
  return (fourthSum / count) ** 0.25;
}

function resample1Hz(raw: OutdoorStreamPayload) {
  const times = raw.time || [];
  const watts = raw.watts || [];
  if (!times.length || times.length !== watts.length) {
    throw new Error('Input stream must contain same-length non-empty time and watts arrays');
  }

  const start = Math.ceil(times[0]);
  const end = Math.floor(times[times.length - 1]);
  const resTime: number[] = [];
  const resWatts: number[] = [];
  const resHr: Array<number | null> = [];
  const resCad: Array<number | null> = [];
  const resAlt: Array<number | null> = [];
  const resGrade: Array<number | null> = [];

  let ptr = 0;
  let lastW = 0;
  let lastHr: number | null = null;
  let lastCad: number | null = null;
  let lastAlt: number | null = null;
  let lastGrade: number | null = null;

  for (let sec = start; sec <= end; sec++) {
    while (ptr < times.length && times[ptr] <= sec) {
      lastW = Math.max(0, Number(watts[ptr]) || 0);
      lastHr = raw.heartrate?.[ptr] ?? null;
      lastCad = raw.cadence?.[ptr] ?? null;
      lastAlt = raw.altitude?.[ptr] ?? null;
      lastGrade = raw.grade_smooth?.[ptr] ?? null;
      ptr++;
    }
    resTime.push(sec);
    resWatts.push(lastW);
    resHr.push(lastHr);
    resCad.push(lastCad);
    resAlt.push(lastAlt);
    resGrade.push(lastGrade);
  }

  return { time: resTime, watts: resWatts, heartrate: resHr, cadence: resCad, altitude: resAlt, grade_smooth: resGrade };
}

function centeredMovingAverage(xs: number[], windowSec: number): number[] {
  if (windowSec <= 1) return [...xs];
  const prefix = new Float64Array(xs.length + 1);
  for (let i = 0; i < xs.length; i++) prefix[i + 1] = prefix[i] + xs[i];
  const half = Math.floor(windowSec / 2);
  const out = new Array<number>(xs.length);
  for (let i = 0; i < xs.length; i++) {
    const lo = Math.max(0, i - half);
    const hi = Math.min(xs.length, i + half + 1);
    out[i] = (prefix[hi] - prefix[lo]) / (hi - lo);
  }
  return out;
}

function meanValid(xs: Array<number | null>, from: number, to: number): number | null {
  let sum = 0;
  let cnt = 0;
  for (let i = from; i < to; i++) {
    const v = xs[i];
    if (v !== null && v !== undefined && Number(v) > 0) {
      sum += Number(v);
      cnt++;
    }
  }
  return cnt > 0 ? sum / cnt : null;
}

function maxValid(xs: Array<number | null>, from: number, to: number): number | null {
  let best = -Infinity;
  for (let i = from; i < to; i++) {
    const v = xs[i];
    if (v !== null && v !== undefined && Number(v) > 0 && Number(v) > best) {
      best = Number(v);
    }
  }
  return best > -Infinity ? best : null;
}

function elevationGain(alt: Array<number | null>, from: number, to: number): number | null {
  const vals: number[] = [];
  for (let i = from; i < to; i++) {
    if (alt[i] !== null && alt[i] !== undefined) vals.push(Number(alt[i]));
  }
  if (vals.length < 2) return null;
  let gain = 0;
  for (let i = 1; i < vals.length; i++) {
    const d = vals[i] - vals[i - 1];
    if (d > 0.5) gain += d;
  }
  return gain;
}

function classifyEffort(durationSec: number, avgWatts: number, ftp: number | null, climbGain: number | null): string {
  const ratio = ftp ? avgWatts / ftp : null;
  if (climbGain !== null && climbGain >= 30 && durationSec >= 120) {
    return ratio && ratio >= 0.9 ? '爬坡高强度段' : '爬坡工作段';
  }
  if (durationSec < 75) return '冲刺/拉扯';
  if (durationSec < 180) return '短高强度';
  if (durationSec < 480) return 'VO2/爬坡段';
  if (durationSec < 1200) return '阈值/节奏段';
  return '持续工作段';
}

function formatBlockBrief(b: OutdoorWorkBlock): string {
  const m = Math.floor(b.durationSec / 60);
  const s = b.durationSec % 60;
  const dur = `${m}:${String(s).padStart(2, '0')}`;
  return b.pctFtp ? `${dur}@${Math.round(b.pctFtp)}%` : `${dur}@${Math.round(b.avgWatts)}W`;
}

/**
 * Validate HR stream before interpreting decoupling (reject flat/implausible/missing HR).
 */
function checkHrValidity(hr: Array<number | null>): boolean {
  const vals = hr.filter((x): x is number => x !== null && x >= 45 && x <= 220);
  if (vals.length < hr.length * 0.6 || vals.length < 60) return false;
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
  const variance = vals.reduce((a, b) => a + (b - mean) ** 2, 0) / vals.length;
  return Math.sqrt(variance) >= 2.5; // Reject frozen/stuck strap readings
}

export function analyzeOutdoorWorkBlocks(
  raw: OutdoorStreamPayload,
  options?: {
    ftp?: number;
    minEffortWatts?: number;
    minDurationSec?: number;
    bridgeSec?: number;
    topN?: number;
  }
): OutdoorAnalysisResult {
  const s = resample1Hz(raw);
  const totalSec = s.time.length;
  const ftp = options?.ftp ?? null;
  const minDuration = options?.minDurationSec ?? 45;
  const bridgeSec = options?.bridgeSec ?? 45;
  const topN = options?.topN ?? 8;

  const sortedWatts = [...s.watts].sort((a, b) => a - b);
  const medianW = sortedWatts[Math.floor(sortedWatts.length / 2)] || 120;
  const threshold = options?.minEffortWatts ?? (ftp ? ftp * 0.78 : Math.max(160, medianW * 1.35));

  const p30 = centeredMovingAverage(s.watts, 30);
  const active = p30.map((v) => v >= threshold);

  // Bridge short easy interruptions inside sustained efforts
  let i = 0;
  while (i < active.length) {
    if (active[i]) {
      i++;
      continue;
    }
    let j = i;
    while (j < active.length && !active[j]) j++;
    if (i > 0 && j < active.length && j - i <= bridgeSec) {
      for (let k = i; k < j; k++) active[k] = true;
    }
    i = j;
  }

  const rawRanges: Array<[number, number]> = [];
  i = 0;
  while (i < active.length) {
    if (!active[i]) {
      i++;
      continue;
    }
    let start = i;
    while (i < active.length && active[i]) i++;
    let end = i;
    while (start < end && s.watts[start] < threshold * 0.6) start++;
    while (end > start && s.watts[end - 1] < threshold * 0.6) end--;
    if (end - start >= minDuration) rawRanges.push([start, end]);
  }

  const allEfforts: OutdoorWorkBlock[] = rawRanges.map(([start, end]) => {
    const dur = end - start;
    const sliceP = s.watts.slice(start, end);
    const avg = sliceP.reduce((a, b) => a + b, 0) / dur;
    const np = normalizedPower(sliceP);
    const elev = elevationGain(s.altitude, start, end);
    const grade = meanValid(s.grade_smooth, start, end);
    const avgHr = meanValid(s.heartrate, start, end);
    const maxHr = maxValid(s.heartrate, start, end);
    const avgCad = meanValid(s.cadence, start, end);
    const ratio = ftp ? avg / ftp : avg / 200;
    const score = dur * ratio * ratio;
    const midFrac = ((start + end) / 2) / Math.max(1, totalSec);
    const placement: 'fresh' | 'mid' | 'late' = midFrac < 0.33 ? 'fresh' : midFrac < 0.67 ? 'mid' : 'late';

    return {
      startSec: s.time[start],
      endSec: s.time[end - 1],
      durationSec: dur,
      avgWatts: Math.round(avg * 10) / 10,
      pctFtp: ftp ? Math.round((avg / ftp) * 1000) / 10 : undefined,
      weightedWatts: np ? Math.round(np * 10) / 10 : null,
      avgHr: avgHr ? Math.round(avgHr * 10) / 10 : null,
      maxHr: maxHr ? Math.round(maxHr * 10) / 10 : null,
      avgCadence: avgCad ? Math.round(avgCad * 10) / 10 : null,
      elevationGainM: elev !== null ? Math.round(elev * 10) / 10 : null,
      avgGradePct: grade !== null ? Math.round(grade * 10) / 10 : null,
      kind: classifyEffort(dur, avg, ftp, elev),
      score: Math.round(score * 10) / 10,
      placement,
    };
  });

  const topEfforts = [...allEfforts]
    .sort((a, b) => b.score - a.score)
    .slice(0, topN)
    .sort((a, b) => a.startSec - b.startSec);

  // Build effort clusters (consecutive efforts within 600s recovery gap)
  const clusters: OutdoorAnalysisResult['clusters'] = [];
  if (topEfforts.length > 0) {
    let group: OutdoorWorkBlock[] = [topEfforts[0]];
    const commitGroup = (g: OutdoorWorkBlock[]) => {
      const totalHardSec = g.reduce((acc, b) => acc + b.durationSec, 0);
      const lateCount = g.filter((b) => b.placement === 'late').length;
      const placement: 'fresh' | 'mid' | 'late' =
        lateCount > 0 ? 'late' : g[0].placement;
      clusters.push({
        summary: g.map(formatBlockBrief).join(' → '),
        totalHardSec,
        blockCount: g.length,
        placement,
      });
    };
    for (let idx = 1; idx < topEfforts.length; idx++) {
      if (topEfforts[idx].startSec - group[group.length - 1].endSec <= 600) {
        group.push(topEfforts[idx]);
      } else {
        commitGroup(group);
        group = [topEfforts[idx]];
      }
    }
    commitGroup(group);
  }

  const avgWatts = s.watts.reduce((a, b) => a + b, 0) / Math.max(1, totalSec);
  const np = normalizedPower(s.watts) ?? avgWatts;
  const workKj = Math.round((avgWatts * totalSec) / 1000);
  const hrValid = checkHrValidity(s.heartrate);

  // Aerobic decoupling (Pw:Hr first half vs second half) when duration >= 45m and HR valid
  let decouplingPct: number | null = null;
  if (hrValid && totalSec >= 2700) {
    const half = Math.floor(totalSec / 2);
    const p1 = s.watts.slice(0, half).reduce((a, b) => a + b, 0) / half;
    const p2 = s.watts.slice(half).reduce((a, b) => a + b, 0) / (totalSec - half);
    const hr1 = meanValid(s.heartrate, 0, half);
    const hr2 = meanValid(s.heartrate, half, totalSec);
    if (hr1 && hr2 && p1 > 50 && p2 > 50) {
      const ef1 = p1 / hr1;
      const ef2 = p2 / hr2;
      decouplingPct = Math.round(((ef1 - ef2) / ef1) * 1000) / 10;
    }
  }

  // Determine stimulus class & whether this ride counts as a quality session (outdoor-work-blocks.md)
  const hardThresholdSec = allEfforts
    .filter((b) => (b.pctFtp ?? 0) >= 90)
    .reduce((acc, b) => acc + b.durationSec, 0);
  const vo2Sec = allEfforts
    .filter((b) => (b.pctFtp ?? 0) >= 105 && b.durationSec >= 120)
    .reduce((acc, b) => acc + b.durationSec, 0);
  const climbHardBlocks = allEfforts.filter((b) => b.kind === '爬坡高强度段');
  const intensityFactor = ftp ? np / ftp : 0.72;

  let stimulusClass: OutdoorAnalysisResult['stimulusClass'] = 'endurance';
  let countsAsQuality = false;

  if (intensityFactor < 0.6 && hardThresholdSec < 120) {
    stimulusClass = 'recovery';
  } else if (vo2Sec >= 360 || climbHardBlocks.length >= 2) {
    stimulusClass = 'vo2_climb';
    countsAsQuality = true;
  } else if (hardThresholdSec >= 720 || (allEfforts.some((b) => (b.pctFtp ?? 0) >= 95 && b.durationSec >= 300))) {
    stimulusClass = totalSec >= 9000 ? 'mixed_quality' : 'tempo_threshold';
    countsAsQuality = true;
  } else if (allEfforts.length >= 4 && intensityFactor >= 0.8) {
    stimulusClass = 'race_stochastic';
    countsAsQuality = true;
  } else {
    stimulusClass = 'endurance';
  }

  const lateHard = topEfforts.some((b) => b.placement === 'late' && (b.pctFtp ?? 0) >= 90);
  const coachingNote = countsAsQuality
    ? `识别到 ${topEfforts.length} 个有效做功块（累计 ≥90%FTP 约 ${Math.round(hardThresholdSec / 60)} 分钟${lateHard ? '，且含后程疲劳态高强度输出' : ''}），应计为 1 次高质量刺激；建议替换而非叠加本周计划质量课。`
    : `本次以有氧耐力输出为主${decouplingPct !== null ? `（后半程功率心率解耦 ${decouplingPct}%）` : ''}，恢复代价可控，可保留后续质量课安排。`;

  return {
    rideDurationSec: totalSec,
    avgWatts: Math.round(avgWatts * 10) / 10,
    npWatts: Math.round(np * 10) / 10,
    workKj,
    decouplingPct,
    thresholdWatts: Math.round(threshold * 10) / 10,
    workBlocks: topEfforts,
    clusters,
    stimulusClass,
    countsAsQuality,
    hrValid,
    coachingNote,
  };
}

/**
 * Compute Z1-Z7 zone time distribution and a compact <=120-point downsampled profile
 * (power, heart rate, altitude) for instant interactive single-ride charts.
 */
export function buildStreamSummary(
  raw: OutdoorStreamPayload,
  ftp: number,
  maxBins = 120
): { zoneSeconds: Record<Zone, number>; streamPreview: StreamPreviewPoint[] } {
  const zoneSeconds: Record<Zone, number> = { Z1: 0, Z2: 0, Z3: 0, Z4: 0, Z5: 0, Z6: 0, Z7: 0 };
  const times = raw.time || [];
  const watts = raw.watts || [];
  const hrs = raw.heartrate || [];
  const alts = raw.altitude || [];
  const n = Math.min(times.length, watts.length);
  if (n < 2) return { zoneSeconds, streamPreview: [] };

  const safeFtp = Math.max(80, ftp || 200);
  const t0 = Number(times[0] || 0);

  for (let i = 0; i < n; i++) {
    const dt = i === 0 ? 1 : Math.max(0, Math.min(10, Number(times[i]) - Number(times[i - 1])));
    const w = Math.max(0, Number(watts[i] || 0));
    const z = getZone(w / safeFtp);
    zoneSeconds[z] += Math.round(dt);
  }

  const binCount = Math.min(maxBins, Math.max(24, Math.floor(n / 10)));
  const binSize = n / binCount;
  const streamPreview: StreamPreviewPoint[] = [];

  for (let b = 0; b < binCount; b++) {
    const start = Math.floor(b * binSize);
    const end = Math.min(n, Math.max(start + 1, Math.floor((b + 1) * binSize)));
    let wSum = 0;
    let hrSum = 0;
    let hrCnt = 0;
    let altSum = 0;
    let altCnt = 0;
    for (let i = start; i < end; i++) {
      wSum += Math.max(0, Number(watts[i] || 0));
      const h = hrs[i];
      if (typeof h === 'number' && Number.isFinite(h) && h > 35 && h < 230) {
        hrSum += h;
        hrCnt++;
      }
      const a = alts[i];
      if (typeof a === 'number' && Number.isFinite(a)) {
        altSum += a;
        altCnt++;
      }
    }
    const midIdx = Math.min(n - 1, Math.floor((start + end) / 2));
    const pt: StreamPreviewPoint = {
      t: Math.max(0, Math.round(Number(times[midIdx]) - t0)),
      w: Math.round(wSum / (end - start)),
    };
    if (hrCnt > 0) pt.hr = Math.round(hrSum / hrCnt);
    if (altCnt > 0) pt.alt = Math.round(altSum / altCnt);
    streamPreview.push(pt);
  }

  return { zoneSeconds, streamPreview };
}
