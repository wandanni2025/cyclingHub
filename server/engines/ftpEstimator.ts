/**
 * Deterministic Continuous-Window eFTP Estimation Engine.
 *
 * Principles (strictly inherited from cycling-coach-icu/references/power-analysis.md):
 * 1. Zero hallucination: NEVER invents durations longer than real contiguous 1Hz power streams.
 * 2. Maximal-envelope discipline: filters out sub-maximal Z2/tempo cruises and rest-diluted
 *    interval averages (e.g., 3×12m Over-Under spanning 5m Z1 recovery valleys) so non-test
 *    rides are never falsely cited as FTP estimation evidence.
 * 3. Upper-convex-hull 2-parameter Critical Power regression (`Work = CP * t + W'`, `eFTP = CP + W'/3600s`)
 *    with exact segment timestamps (`startSec`–`endSec`), ride distance/elevation context, and
 *    100% arithmetic consistency between `[主锚点]` and the headline `estimatedFtp`.
 */
import type { ActivityRecord, FtpEstimateCandidate, FtpEstimateReport } from '../../src/types.ts';

function toChinaYmd(ms: number): string {
  return new Date(ms + 8 * 3600_000).toISOString().slice(0, 10);
}

function formatSecClock(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) {
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

interface PeakHit {
  durationSec: number;
  watts: number;
  startSec: number;
  endSec: number;
  activityId: string;
  activityDate: string;
  activityName: string;
  ride: ActivityRecord;
  intermittentRestDiluted: boolean;
}

/**
 * Detects whether a >=20m rolling window actually spans structured intervals separated
 * by deep Z1 recovery breaks (e.g. 3×12m Over-Under with two 5-min 116W rests).
 */
function hasIntermittentRestValleys(
  ride: ActivityRecord,
  startSec: number,
  endSec: number,
  windowWatts: number,
  durationSec: number
): boolean {
  if (durationSec < 1200 || windowWatts <= 0 || endSec <= startSec) return false;
  const preview = ride.streamPreview;
  if (!Array.isArray(preview) || preview.length < 12) return false;
  const inWin = preview.filter(
    (p) => p && typeof p.t === 'number' && p.t >= startSec && p.t <= endSec
  );
  if (inWin.length < 8) return false;
  const valleyThreshold = windowWatts * 0.68;
  const valleyCount = inWin.filter((p) => Number(p.w || 0) < valleyThreshold).length;
  return valleyCount >= 2 && valleyCount / inWin.length >= 0.12;
}

function findBestCpInRides(rides: ActivityRecord[], durationKey: string): PeakHit | null {
  const targetSec = Number(durationKey);
  let best: PeakHit | null = null;
  let bestSteady: PeakHit | null = null;

  for (const r of rides) {
    const hit = r.cpWindows?.[durationKey];
    if (!hit || !(hit.watts > 0)) continue;
    const durationSec = hit.durationSec || targetSec;
    const startSec = typeof hit.startSec === 'number' ? hit.startSec : 0;
    const endSec = typeof hit.endSec === 'number' && hit.endSec > startSec ? hit.endSec : startSec + durationSec;
    const watts = Math.round(hit.watts * 10) / 10;
    const intermittent = hasIntermittentRestValleys(r, startSec, endSec, watts, durationSec);
    const entry: PeakHit = {
      durationSec,
      watts,
      startSec,
      endSec,
      activityId: hit.activityId || r.id,
      activityDate: hit.activityDate || r.date,
      activityName: hit.activityName || r.name,
      ride: r,
      intermittentRestDiluted: intermittent,
    };
    if (!best || entry.watts > best.watts) best = entry;
    if (!intermittent && (!bestSteady || entry.watts > bestSteady.watts)) bestSteady = entry;
  }

  // Prefer non-intermittent steady window if available within reasonable range; otherwise return raw best flagged as intermittent
  if (bestSteady && best && bestSteady.activityId !== best.activityId && bestSteady.watts >= best.watts * 0.96) {
    return bestSteady;
  }
  return best;
}

function buildRideProvenance(hit: PeakHit, referenceFtp: number): {
  windowRange?: string;
  rideMeta?: string;
  plannedNameClarification?: string;
} {
  const windowRange =
    hit.endSec > hit.startSec
      ? `片段 ${formatSecClock(hit.startSec)}–${formatSecClock(hit.endSec)}`
      : undefined;
  const r = hit.ride;
  const modeLabel = r.sportType === 'VirtualRide' ? '虚拟骑行' : '户外骑行';
  const parts = [modeLabel];
  if (r.distanceKm > 0) parts.push(`${Math.round(r.distanceKm)}km`);
  if (r.elevationM >= 50) parts.push(`↗${Math.round(r.elevationM)}m`);
  const rideMeta = parts.join(' · ');

  let plannedNameClarification: string | undefined;
  if (
    r.sportType !== 'VirtualRide' &&
    r.distanceKm >= 20 &&
    /(?:^|[^a-z])z[12](?:[^0-9]|$)|恢复|轻松|排酸|荡腿/i.test(hit.activityName) &&
    hit.watts >= referenceFtp * 0.92
  ) {
    plannedNameClarification = '标题源自当日计划课表，实测户外骑行含该连续高功率爬坡段';
  }
  return { windowRange, rideMeta, plannedNameClarification };
}

interface CpFitPoint {
  t: number;
  p: number;
  work: number;
  label: string;
  hit: PeakHit;
}

/**
 * 2-Parameter Critical Power model: `Work(t) = CP * t + W'` -> 60m sustainable eFTP = `CP + W'/3600`.
 * Fits OLS ONLY across the Upper Convex Envelope of validated maximal/near-maximal points
 * so sub-maximal endurance rides (e.g. 60m @ 179W) or untested intermediate durations never
 * drag `CP` down or blow `W'` past physiological limits.
 */
function fitTwoParameterCp(
  peaks: Record<string, PeakHit | null>,
  validSustainedKeys: Set<string>
): {
  cpWatts: number;
  wPrimeKj: number;
  eFtpWatts: number;
  usedLabels: string[];
  pointsSummary: string;
  dateSpanLabel: string;
} | null {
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

  const sustainedHits = orderedKeys
    .filter(([k]) => Number(k) >= 720 && validSustainedKeys.has(k) && peaks[k])
    .map(([k, label]) => ({ t: Number(k), p: peaks[k]!.watts, work: peaks[k]!.watts * Number(k), label, hit: peaks[k]! }));

  if (sustainedHits.length === 0) return null;
  const maxSustainedWatts = Math.max(...sustainedHits.map((x) => x.p));

  const shortCandidates: CpFitPoint[] = [];
  for (const [k, label] of orderedKeys) {
    const t = Number(k);
    if (t > 480) break;
    const hit = peaks[k];
    if (!hit || hit.watts < 60) continue;
    // Short anchor must genuinely exceed sustained threshold power
    if (hit.watts < maxSustainedWatts * 1.03) continue;
    if (t === 480 && !validSustainedKeys.has('480') && hit.watts < maxSustainedWatts * 1.06) continue;
    shortCandidates.push({ t, p: hit.watts, work: hit.watts * t, label, hit });
  }

  // Ensure strictly decreasing power with duration before convex-hull pruning
  const rawCombined = [...shortCandidates, ...sustainedHits].sort((a, b) => a.t - b.t);
  const monotonic: CpFitPoint[] = [];
  for (let i = 0; i < rawCombined.length; i++) {
    const cur = rawCombined[i];
    const beatenByLonger = rawCombined.slice(i + 1).some((longer) => longer.p >= cur.p * 0.99);
    if (!beatenByLonger) monotonic.push(cur);
  }

  // Upper Convex Envelope filter in (t, Work(t)) space:
  // Because true maximal Work(t) = CP * t + W' is linear, any interior point whose Work(t)
  // sags >2.5% below a chord connecting a shorter and a longer point was sub-maximal.
  let hull = [...monotonic];
  let changed = true;
  while (changed && hull.length >= 3) {
    changed = false;
    for (let k = 1; k < hull.length - 1; k++) {
      let sagsBelowChord = false;
      for (let i = 0; i < k && !sagsBelowChord; i++) {
        for (let j = k + 1; j < hull.length; j++) {
          const expectedWork =
            hull[i].work + ((hull[j].work - hull[i].work) * (hull[k].t - hull[i].t)) / (hull[j].t - hull[i].t);
          if (hull[k].work < expectedWork * 0.975) {
            sagsBelowChord = true;
            break;
          }
        }
      }
      if (sagsBelowChord) {
        hull.splice(k, 1);
        changed = true;
        break;
      }
    }
  }

  const hasShort = hull.some((x) => x.t <= 480);
  const hasLong = hull.some((x) => x.t >= 720);
  if (!hasShort || !hasLong || hull.length < 2) return null;

  const n = hull.length;
  let sumT = 0;
  let sumW = 0;
  let sumTT = 0;
  let sumTW = 0;
  for (const pt of hull) {
    sumT += pt.t;
    sumW += pt.work;
    sumTT += pt.t * pt.t;
    sumTW += pt.t * pt.work;
  }
  const denom = n * sumTT - sumT * sumT;
  if (Math.abs(denom) < 1e-6) return null;

  const cp = (n * sumTW - sumT * sumW) / denom;
  const wPrimeJ = (sumW - cp * sumT) / n;
  const wPrimeKj = Math.round((wPrimeJ / 1000) * 10) / 10;

  // Physiological sanity bounds: CP > 80W and W' between 4 kJ and 36 kJ
  if (cp < 80 || cp > 580 || wPrimeKj < 4 || wPrimeKj > 36) return null;

  // 60-minute sustainable power along the fitted 2-parameter hyperbola: P(3600) = CP + W' / 3600
  const cpRounded = Math.round(cp);
  const wPrime60Bonus = Math.round(wPrimeJ / 3600);
  const eFtpWatts = cpRounded + wPrime60Bonus;

  const dates = hull.map((pt) => pt.hit.activityDate).sort();
  const dateSpanLabel =
    dates[0] === dates[dates.length - 1]
      ? dates[0]
      : `${dates[0].slice(5)} ~ ${dates[dates.length - 1].slice(5)}`;
  const pointsSummary = hull
    .map((pt) => `${pt.label} ${Math.round(pt.p)}W (${pt.hit.activityDate.slice(5)})`)
    .join(' · ');

  return {
    cpWatts: cpRounded,
    wPrimeKj,
    eFtpWatts,
    usedLabels: hull.map((u) => u.label),
    pointsSummary,
    dateSpanLabel,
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

  // Evaluate raw single-window conversions first so we can prune non-maximal / rest-diluted durations
  const highAnaerobic5to20 =
    Boolean(peaks['300'] && peaks['1200'] && peaks['300']!.watts / peaks['1200']!.watts >= 1.25);
  const cp20Factor = highAnaerobic5to20 ? 0.93 : 0.95;

  const rawImplied: Record<string, number> = {};
  if (peaks['3600'] && !peaks['3600'].intermittentRestDiluted) rawImplied['3600'] = Math.round(peaks['3600'].watts * 1.0);
  if (peaks['2700'] && !peaks['2700'].intermittentRestDiluted) rawImplied['2700'] = Math.round(peaks['2700'].watts * 0.98);
  if (peaks['1800'] && !peaks['1800'].intermittentRestDiluted) rawImplied['1800'] = Math.round(peaks['1800'].watts * 0.96);
  if (peaks['1200'] && !peaks['1200'].intermittentRestDiluted) rawImplied['1200'] = Math.round(peaks['1200'].watts * cp20Factor);
  if (peaks['720']) rawImplied['720'] = Math.round(peaks['720'].watts * 0.92);
  if (peaks['480']) rawImplied['480'] = Math.round(peaks['480'].watts * 0.9);

  // Reference ceiling from >=20m steady efforts (plus 12m climb when not anaerobic-skewed)
  const refSustainedFtp = Math.max(
    0,
    rawImplied['3600'] || 0,
    rawImplied['2700'] || 0,
    rawImplied['1800'] || 0,
    rawImplied['1200'] || 0,
    !highAnaerobic5to20 && rawImplied['720'] ? Math.round(rawImplied['720'] * 0.985) : 0
  );

  const validKeys = new Set<string>();
  const excludedLabels: string[] = [];

  // Validate 60m / 45m / 30m: only keep when steady (no Z1 rest valleys) AND within 6% of maximal envelope
  for (const [key, label] of [
    ['3600', '60m'],
    ['2700', '45m'],
    ['1800', '30m'],
  ] as const) {
    const h = peaks[key];
    if (!h) continue;
    if (h.intermittentRestDiluted) {
      excludedLabels.push(`${label} ${Math.round(h.watts)}W（间歇课含恢复段均值）`);
      continue;
    }
    const imp = rawImplied[key] || 0;
    if (refSustainedFtp > 0 && imp < refSustainedFtp * 0.94) {
      excludedLabels.push(`${label} ${Math.round(h.watts)}W（有氧/节奏巡航，未达极限）`);
      continue;
    }
    validKeys.add(key);
  }

  // Validate 20m: never disqualified by shorter 8m/12m efforts; only check intermittent rest or longer valid TT
  const maxLongerValidFtp = Math.max(
    0,
    validKeys.has('3600') ? rawImplied['3600'] : 0,
    validKeys.has('2700') ? rawImplied['2700'] : 0,
    validKeys.has('1800') ? rawImplied['1800'] : 0
  );
  if (peaks['1200']) {
    if (peaks['1200'].intermittentRestDiluted) {
      excludedLabels.push(`20m ${Math.round(peaks['1200'].watts)}W（间歇课含恢复段均值）`);
    } else if (maxLongerValidFtp > 0 && rawImplied['1200'] < maxLongerValidFtp * 0.94) {
      excludedLabels.push(`20m ${Math.round(peaks['1200'].watts)}W（未达较长时段强度）`);
    } else {
      validKeys.add('1200');
    }
  }

  const bestPrimaryFtp = Math.max(
    0,
    validKeys.has('3600') ? rawImplied['3600'] : 0,
    validKeys.has('2700') ? rawImplied['2700'] : 0,
    validKeys.has('1800') ? rawImplied['1800'] : 0,
    validKeys.has('1200') ? rawImplied['1200'] : 0
  );
  const maxPrimaryRawWatts = Math.max(
    0,
    validKeys.has('3600') ? peaks['3600']!.watts : 0,
    validKeys.has('2700') ? peaks['2700']!.watts : 0,
    validKeys.has('1800') ? peaks['1800']!.watts : 0,
    validKeys.has('1200') ? peaks['1200']!.watts : 0
  );

  // Validate 12m & 8m: keep if no >=20m anchor exists, OR if genuinely pushed harder than >=20m (not a flat sub-slice of a 20m ride)
  if (peaks['720']) {
    const h12 = peaks['720'];
    if (
      bestPrimaryFtp === 0 ||
      (h12.watts >= maxPrimaryRawWatts * 1.02 && rawImplied['720'] >= bestPrimaryFtp * 0.965)
    ) {
      validKeys.add('720');
    }
  }
  if (peaks['480']) {
    const h8 = peaks['480'];
    const refWatts = validKeys.has('720') ? peaks['720']!.watts : maxPrimaryRawWatts;
    const refFtp = Math.max(bestPrimaryFtp, validKeys.has('720') ? rawImplied['720'] : 0);
    if (
      refFtp === 0 ||
      (h8.watts >= refWatts * 1.015 && rawImplied['480'] >= refFtp * 0.965)
    ) {
      validKeys.add('480');
    }
  }

  const approxRefFtp = bestPrimaryFtp || rawImplied['720'] || rawImplied['480'] || currentFtp;
  const rawCandidates: FtpEstimateCandidate[] = [];

  const pushDirectCandidate = (
    key: '3600' | '2700' | '1800' | '1200' | '720' | '480',
    id: string,
    method: string,
    durationLabel: string,
    factorLabel: string,
    tier: 'primary' | 'secondary',
    extraNote?: string
  ) => {
    if (!validKeys.has(key) || !peaks[key]) return;
    const h = peaks[key]!;
    const prov = buildRideProvenance(h, approxRefFtp);
    const notes = [extraNote, prov.plannedNameClarification].filter(Boolean).join('；') || undefined;
    rawCandidates.push({
      id,
      method,
      durationLabel,
      rawWatts: Math.round(h.watts),
      factorLabel,
      estimatedFtp: rawImplied[key],
      activityId: h.activityId,
      activityDate: h.activityDate,
      activityName: h.activityName,
      windowRange: prov.windowRange,
      rideMeta: prov.rideMeta,
      tier,
      note: notes,
    });
  };

  pushDirectCandidate('3600', 'cp60', '60 分钟连续最大功率 (CP60)', '60m', '× 1.00', 'primary');
  pushDirectCandidate('2700', 'cp45', '45 分钟连续最大功率 (CP45)', '45m', '× 0.98', 'primary');
  pushDirectCandidate('1800', 'cp30', '30 分钟连续最大功率 (CP30)', '30m', '× 0.96', 'primary');
  pushDirectCandidate(
    '1200',
    'cp20',
    '20 分钟连续最大功率 (CP20)',
    '20m',
    `× ${cp20Factor.toFixed(2)}`,
    'primary',
    highAnaerobic5to20 && peaks['300'] && peaks['1200']
      ? `5m/20m 比值 ${(peaks['300'].watts / peaks['1200'].watts).toFixed(2)} 无氧储备较高，按 93% 折算`
      : undefined
  );

  const cpModel = fitTwoParameterCp(peaks, validKeys);
  if (cpModel) {
    const bonusW = cpModel.eFtpWatts - cpModel.cpWatts;
    rawCandidates.push({
      id: 'cp_model',
      method: `2 参数临界功率模型 (${cpModel.usedLabels.join(' + ')})`,
      durationLabel: '多窗包络',
      rawWatts: cpModel.cpWatts,
      factorLabel: `+ ${bonusW}W (W'=${cpModel.wPrimeKj}kJ)`,
      estimatedFtp: cpModel.eFtpWatts,
      activityId: peaks['1200']?.activityId || peaks['720']?.activityId || '',
      activityDate: cpModel.dateSpanLabel,
      activityName: cpModel.pointsSummary,
      tier: 'model',
      note: `CP ${cpModel.cpWatts}W + W'/3600s → 60 分钟模型持续功率`,
    });
  }

  pushDirectCandidate('720', 'cp12', '12 分钟连续最大功率 (CP12)', '12m', '× 0.92', 'secondary');
  pushDirectCandidate('480', 'cp8', '8 分钟连续最大功率 (CP8)', '8m', '× 0.90', 'secondary');

  const primaryDirect = rawCandidates.filter((c) => c.tier === 'primary');
  const secondaryDirect = rawCandidates.filter((c) => c.tier === 'secondary');
  const modelCandidate = rawCandidates.find((c) => c.tier === 'model') || null;

  let estimatedFtp: number | null = null;
  let confidence: FtpEstimateReport['confidence'] = 'insufficient';
  let confidenceLabel = '样本不足';
  let primaryAnchorId: string | null = null;

  if (primaryDirect.length > 0) {
    const topPrimary = [...primaryDirect].sort((a, b) => b.estimatedFtp - a.estimatedFtp)[0];
    const hasVerified30mPlus = primaryDirect.some(
      (c) => (c.id === 'cp60' || c.id === 'cp45' || c.id === 'cp30') && c.estimatedFtp >= topPrimary.estimatedFtp - 2
    );

    // Prefer the multi-window 2-parameter CP envelope model when it agrees closely with >=20m direct measurement,
    // unless the athlete actually rode a genuine maximal >=30m TT/climb that exceeds it.
    if (
      modelCandidate &&
      !hasVerified30mPlus &&
      Math.abs(modelCandidate.estimatedFtp - topPrimary.estimatedFtp) / Math.max(1, topPrimary.estimatedFtp) <= 0.08
    ) {
      primaryAnchorId = modelCandidate.id;
      estimatedFtp = modelCandidate.estimatedFtp;
    } else {
      primaryAnchorId = topPrimary.id;
      estimatedFtp = topPrimary.estimatedFtp;
    }

    confidence = primaryDirect.length >= 2 || Boolean(modelCandidate) || secondaryDirect.length >= 1 ? 'high' : 'medium';
    confidenceLabel = confidence === 'high' ? '高置信（多窗互证）' : '中等置信（单窗实测）';
  } else if (modelCandidate) {
    primaryAnchorId = modelCandidate.id;
    estimatedFtp = modelCandidate.estimatedFtp;
    confidence = 'medium';
    confidenceLabel = '中等置信（CP 模型推算）';
  } else if (secondaryDirect.length > 0) {
    const topSec = [...secondaryDirect].sort((a, b) => b.estimatedFtp - a.estimatedFtp)[0];
    primaryAnchorId = topSec.id;
    estimatedFtp = topSec.estimatedFtp;
    confidence = secondaryDirect.length >= 2 ? 'medium' : 'low';
    confidenceLabel = confidence === 'medium' ? '中等置信（8–12m 连续段推算）' : '偏低置信（仅短时连续段）';
  }

  if (estimatedFtp !== null) {
    estimatedFtp = Math.max(80, Math.min(580, estimatedFtp));
  }

  // Order candidates cleanly: Primary Anchor first, then model/primary, then secondary
  const tierRank: Record<FtpEstimateCandidate['tier'], number> = {
    model: 1,
    primary: 2,
    secondary: 3,
    fallback: 4,
  };
  const candidates = [...rawCandidates].sort((a, b) => {
    if (a.id === primaryAnchorId) return -1;
    if (b.id === primaryAnchorId) return 1;
    if (tierRank[a.tier] !== tierRank[b.tier]) return tierRank[a.tier] - tierRank[b.tier];
    return b.estimatedFtp - a.estimatedFtp;
  });

  const excludedSubmaximalNote =
    excludedLabels.length > 0 && candidates.length > 0
      ? `已自动过滤未达极限或含间歇休息的较长时段（${excludedLabels.join('；')}），仅采用真实接近极限的连续功率包络线推算。`
      : null;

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
        : `近 ${lookbackDays} 天有 ${ridesWithPower.length} 场功率记录，但暂无 8 分钟以上有效连续功率流。可切换「近 90 天」查看，或在首页点开近期长骑「分析」补齐 1Hz 功率流。`;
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
    excludedSubmaximalNote,
    zonesCurrent: buildZonesPreview(currentFtp),
    zonesEstimated: buildZonesPreview(estimatedFtp ?? currentFtp),
  };
}
