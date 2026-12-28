/**
 * 6-Dimension Cycling Ability Hexagon & National Rider Benchmark Engine.
 *
 * Key design properties:
 * 1. Uses a full 365-day annual power profile (continuous-window CP5s–CP60m + body weight + terrain elevation + durability).
 * 2. Balanced Log-Normal cold-start priors calibrated so a typical all-round rider scores ~50th percentile uniformly across all 6 axes (eliminating artificial Climber bias).
 * 3. Relative-strength 9-archetype classifier (All-Rounder, Sprinter, Puncheur, TT Specialist, Pure Climber, GC Contender, Rouleur/Diesel, Endurance Randonneur, All-Terrain Attack) combining 6D percentiles with actual climbing terrain density.
 * 4. STRICT STRAVA COMPLIANCE WALL: Empirical national pool ONLY ingests non-Strava activities
 *    (`isStravaDerived === false`: ICU native device sync Garmin/COROS/Wahoo/Zwift, .fit upload, direct API).
 */
import type {
  ActivityRecord,
  AthleteProfile,
  HexagonDimensionKey,
  HexagonDimensionScore,
  HexagonReport,
} from '../../src/types.ts';

export interface CohortFilter {
  gender: 'ALL' | 'M' | 'F';
  weightBand: 'ALL' | '<55' | '55-65' | '65-75' | '75+';
  ageGroup: 'ALL' | '18-29' | '30-39' | '40-49' | '50+';
  province: string; // '全国' or province name
}

export interface BenchmarkSample {
  userId: string;
  gender: 'M' | 'F';
  weightKg: number;
  ageGroup: '18-29' | '30-39' | '40-49' | '50+';
  province: string;
  /** Must always be false; Strava-derived data is blocked at ingestion */
  isStravaDerived: false;
  metrics: Record<HexagonDimensionKey, number>;
}

/**
 * Standard normal CDF via Abramowitz & Stegun approximation (error < 7.5e-8).
 */
function normalCdf(z: number): number {
  const sign = z < 0 ? -1 : 1;
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const y =
    1 -
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t +
      0.254829592) *
      t) *
      Math.exp(-x * x);
  return 0.5 * (1 + sign * y);
}

interface PriorSpec {
  medianM: number;
  medianF: number;
  sigma: number;
  unit: string;
  label: string;
  shortLabel: string;
  recommendedTags: string[];
}

/**
 * Co-calibrated Log-Normal priors (domestic power-meter cyclists across 365d annual peaks).
 * Every dimension's median is mutually aligned around a neutral 3.40 W/kg (M) / 2.85 W/kg (F) baseline
 * so no single dimension systematically inflates or suppresses rider archetype assignment.
 */
const DIMENSION_PRIORS: Record<HexagonDimensionKey, PriorSpec> = {
  sprint: {
    // Weighted 0.6 * P5s/kg + 0.4 * P15s/kg
    medianM: 11.4,
    medianF: 9.0,
    sigma: 0.22,
    unit: 'W/kg',
    label: '冲刺爆发 (≤15s)',
    shortLabel: '冲刺',
    recommendedTags: ['sprint', 'anaerobic'],
  },
  anaerobic: {
    // Weighted 0.6 * P1m/kg + 0.4 * P30s/kg
    medianM: 5.95,
    medianF: 4.85,
    sigma: 0.20,
    unit: 'W/kg',
    label: '无氧能力 (30s–1m)',
    shortLabel: '无氧',
    recommendedTags: ['anaerobic', 'interval'],
  },
  vo2max: {
    // Continuous 5m W/kg
    medianM: 4.08,
    medianF: 3.40,
    sigma: 0.19,
    unit: 'W/kg',
    label: '最大摄氧 (5m VO2)',
    shortLabel: 'VO2max',
    recommendedTags: ['vo2max', 'interval'],
  },
  threshold: {
    // Continuous 20m * 0.95 / kg (or eFTP/kg)
    medianM: 3.40,
    medianF: 2.85,
    sigma: 0.20,
    unit: 'W/kg',
    label: '乳酸阈值 (FTP)',
    shortLabel: '阈值',
    recommendedTags: ['threshold', 'sweetspot'],
  },
  durability: {
    // Composite aerobic durability index (0-100)
    medianM: 75,
    medianF: 74,
    sigma: 0.14,
    unit: '指数',
    label: '有氧耐久 (抗衰减)',
    shortLabel: '耐久',
    recommendedTags: ['endurance', 'tempo'],
  },
  climbing: {
    // Terrain-calibrated climbing W/kg index (sustained W/kg * real elevation terrain & gravity factor)
    medianM: 3.58,
    medianF: 3.00,
    sigma: 0.19,
    unit: 'W/kg',
    label: '爬坡能力',
    shortLabel: '爬坡',
    recommendedTags: ['threshold', 'vo2max', 'sweetspot'],
  },
};

const AGE_FACTORS: Record<string, number> = {
  ALL: 1.0,
  '18-29': 1.03,
  '30-39': 1.0,
  '40-49': 0.95,
  '50+': 0.89,
};

const WEIGHT_FACTORS: Record<string, Record<HexagonDimensionKey, number>> = {
  ALL: { sprint: 1, anaerobic: 1, vo2max: 1, threshold: 1, durability: 1, climbing: 1 },
  '<55': { sprint: 0.94, anaerobic: 0.96, vo2max: 1.04, threshold: 1.05, durability: 1.01, climbing: 1.06 },
  '55-65': { sprint: 0.98, anaerobic: 0.99, vo2max: 1.02, threshold: 1.03, durability: 1.01, climbing: 1.03 },
  '65-75': { sprint: 1.02, anaerobic: 1.01, vo2max: 0.99, threshold: 0.99, durability: 1.0, climbing: 0.98 },
  '75+': { sprint: 1.05, anaerobic: 1.02, vo2max: 0.94, threshold: 0.93, durability: 0.98, climbing: 0.92 },
};

function priorPercentile(
  dim: HexagonDimensionKey,
  value: number,
  cohort: CohortFilter,
  userGender: 'M' | 'F'
): number {
  const spec = DIMENSION_PRIORS[dim];
  const baseMedian =
    cohort.gender === 'M'
      ? spec.medianM
      : cohort.gender === 'F'
        ? spec.medianF
        : userGender === 'F'
          ? spec.medianM * 0.82 + spec.medianF * 0.18
          : spec.medianM * 0.86 + spec.medianF * 0.14;
  const ageMul = AGE_FACTORS[cohort.ageGroup] ?? 1.0;
  const weightMul = WEIGHT_FACTORS[cohort.weightBand]?.[dim] ?? 1.0;
  const adjustedMedian = Math.max(0.1, baseMedian * ageMul * weightMul);
  const safeVal = Math.max(0.05, value);
  const z = (Math.log(safeVal) - Math.log(adjustedMedian)) / spec.sigma;
  return Math.max(1, Math.min(99.5, normalCdf(z) * 100));
}

function matchesCohort(s: BenchmarkSample, filter: CohortFilter): boolean {
  if (filter.gender !== 'ALL' && s.gender !== filter.gender) return false;
  if (filter.ageGroup !== 'ALL' && s.ageGroup !== filter.ageGroup) return false;
  if (filter.province && filter.province !== '全国' && s.province !== filter.province) return false;
  if (filter.weightBand !== 'ALL') {
    if (filter.weightBand === '<55' && s.weightKg >= 55) return false;
    if (filter.weightBand === '55-65' && (s.weightKg < 55 || s.weightKg >= 65)) return false;
    if (filter.weightBand === '65-75' && (s.weightKg < 65 || s.weightKg >= 75)) return false;
    if (filter.weightBand === '75+' && s.weightKg < 75) return false;
  }
  return true;
}

/**
 * Sanity filter rejecting miscalibrated power meters before entering national benchmark pool.
 */
export function isPlausibleBenchmarkSample(sample: BenchmarkSample): boolean {
  if (sample.isStravaDerived) return false; // Hard Strava compliance wall
  if (sample.weightKg < 35 || sample.weightKg > 150) return false;
  if (sample.metrics.sprint > 28 || sample.metrics.sprint < 3) return false;
  if (sample.metrics.threshold > 6.8 || sample.metrics.threshold < 1.0) return false;
  if (sample.metrics.vo2max > 8.5 || sample.metrics.vo2max < 1.2) return false;
  return true;
}

function bestCp(activities: ActivityRecord[], secKey: string): number | null {
  let best = 0;
  for (const a of activities) {
    const hit = a.cpWindows?.[secKey];
    if (hit && hit.watts > best) best = hit.watts;
  }
  return best > 0 ? best : null;
}

function filterAnnualActivities(activities: ActivityRecord[]): ActivityRecord[] {
  if (activities.length === 0) return [];
  const cutoffYmd = new Date(Date.now() + 8 * 3600_000 - 365 * 86400_000).toISOString().slice(0, 10);
  const inYear = activities.filter((a) => !a.date || a.date >= cutoffYmd);
  return inYear.length > 0 ? inYear : activities;
}

export function extractRawHexMetrics(
  activities: ActivityRecord[],
  weightKg: number,
  ftp: number
): {
  values: Record<HexagonDimensionKey, number>;
  confidence: Record<HexagonDimensionKey, 'high' | 'medium' | 'low'>;
  notes: Partial<Record<HexagonDimensionKey, string>>;
  terrainContext: {
    elevPer100km: number;
    climbBlockCount: number;
    longRideCount: number;
    annualRidesCount: number;
    streamedRidesCount: number;
  };
} {
  const annual = filterAnnualActivities(activities);
  const w = Math.max(38, Math.min(130, weightKg || 60));
  const safeFtp = Math.max(80, Math.min(550, ftp || 200));

  const p5 = bestCp(annual, '5');
  const p15 = bestCp(annual, '15');
  const p30 = bestCp(annual, '30');
  const p60 = bestCp(annual, '60');
  const p180 = bestCp(annual, '180');
  const p300 = bestCp(annual, '300');
  const p1200 = bestCp(annual, '1200');
  const p2700 = bestCp(annual, '2700');
  const p3600 = bestCp(annual, '3600');

  const streamedRidesCount = annual.filter((a) =>
    Object.values(a.cpWindows || {}).some((v) => v && v.watts > 0)
  ).length;

  // Neutral fallback multipliers calibrated directly to DIMENSION_PRIORS ratios (zero artificial skew)
  const sprintVal =
    p5 && p15
      ? (0.6 * p5 + 0.4 * p15) / w
      : p5
        ? (p5 * 0.93) / w
        : p15
          ? (p15 * 1.07) / w
          : (safeFtp * 3.35) / w;

  const anaerobicVal =
    p60 && p30
      ? (0.6 * p60 + 0.4 * p30) / w
      : p60
        ? (p60 * 1.08) / w
        : p30
          ? (p30 * 0.86) / w
          : (safeFtp * 1.75) / w;

  const vo2Val = p300
    ? p300 / w
    : p180
      ? (p180 * 0.91) / w
      : (safeFtp * 1.20) / w;

  const thresholdVal = p1200
    ? Math.max(safeFtp, p1200 * 0.95) / w
    : safeFtp / w;

  // Aerobic durability index (0-100): CP45-60 retention + >=90m decoupling + annual long-ride consistency
  const longRides = annual.filter((a) => a.movingSec >= 5400);
  const validDecouplings = longRides
    .map((a) => a.decouplingPct)
    .filter(
      (v): v is number =>
        v !== null && v !== undefined && Number.isFinite(v) && v >= -15 && v <= 20
    );
  const avgDecoupling =
    validDecouplings.length > 0
      ? validDecouplings.reduce((acc, v) => acc + v, 0) / validDecouplings.length
      : null;

  const cpLong = p3600 ?? (p2700 ? p2700 * 0.97 : null);
  let durabilityVal = 73;
  let durConf: 'high' | 'medium' | 'low' = 'low';
  let durNote: string | undefined;

  if (cpLong && avgDecoupling !== null) {
    const retention = Math.min(1.03, cpLong / safeFtp);
    const decoupScore = Math.max(42, Math.min(96, 90 - Math.max(0, avgDecoupling - 2) * 3.5));
    const volumeBonus = Math.min(5, longRides.length * 0.4);
    durabilityVal = Math.round((retention * 44 + decoupScore * 0.43 + volumeBonus) * 10) / 10;
    durConf = 'high';
  } else if (cpLong) {
    const retention = Math.min(1.03, cpLong / safeFtp);
    durabilityVal = Math.round((35 + retention * 42 + Math.min(5, longRides.length * 0.4)) * 10) / 10;
    durConf = 'medium';
    durNote = '缺少 ≥90m 有效心率长骑样本，基于 CP45–60 保持率与长骑频次评估';
  } else if (longRides.length > 0) {
    const decoupAdj = avgDecoupling !== null ? Math.max(-7, Math.min(8, (5.5 - avgDecoupling) * 1.6)) : 0;
    durabilityVal = Math.round((66 + Math.min(14, longRides.length * 1.4) + decoupAdj) * 10) / 10;
    durConf = 'medium';
    durNote = '尚未记录到 60m 连续全力窗，暂以长骑完成量与解耦估算';
  } else {
    durNote = '近 1 年缺少 ≥90m 长骑样本，耐久维度置信度较低';
  }

  // Terrain-calibrated climbing W/kg: combines sustained climbing power with real elevation & gravity efficiency
  const totalDistKm = annual.reduce((s, a) => s + (a.distanceKm || 0), 0);
  const totalElevM = annual.reduce((s, a) => s + (a.elevationM || 0), 0);
  const elevPer100km = totalDistKm >= 20 ? Math.round((totalElevM / totalDistKm) * 100) : 0;
  const climbBlocks = annual.flatMap((a) => a.workBlocks || []).filter((b) => b.kind.includes('爬坡'));

  let terrainMul = 1.0;
  if (annual.length >= 3 && totalDistKm >= 50) {
    if (elevPer100km < 300 && climbBlocks.length === 0) terrainMul = 0.91;
    else if (elevPer100km < 550 && climbBlocks.length <= 1) terrainMul = 0.96;
    else if (elevPer100km >= 1100 || climbBlocks.length >= 6) terrainMul = 1.05;
    else if (elevPer100km >= 800 || climbBlocks.length >= 3) terrainMul = 1.02;
  }
  const gravityMul = w <= 58 ? 1.02 : w >= 78 ? 0.96 : 1.0;
  const cpLongWkg = cpLong ? cpLong / w : thresholdVal * 0.92;
  const baseClimbWkg = 0.50 * thresholdVal + 0.30 * vo2Val + 0.20 * cpLongWkg;
  const climbingVal = baseClimbWkg * terrainMul * gravityMul;

  const notes: Partial<Record<HexagonDimensionKey, string>> = {};
  if (!p5) notes.sprint = '近 1 年缺少全力 5–15s 冲刺流，当前按 FTP 中性基准估算';
  if (!p60) notes.anaerobic = '近 1 年缺少 30s–1m 全力无氧流，当前按 FTP 中性基准估算';
  if (!p300) notes.vo2max = '缺少 5 分钟连续全力窗，当前由短窗/FTP 估算';
  if (durNote) notes.durability = durNote;
  if (annual.length >= 3 && elevPer100km < 350 && climbBlocks.length === 0) {
    notes.climbing = `近 1 年以平路骑行为主（每百公里爬升 ${elevPer100km}m），爬坡专项加成保守`;
  }

  return {
    values: {
      sprint: Math.round(sprintVal * 100) / 100,
      anaerobic: Math.round(anaerobicVal * 100) / 100,
      vo2max: Math.round(vo2Val * 100) / 100,
      threshold: Math.round(thresholdVal * 100) / 100,
      durability: Math.round(Math.max(40, Math.min(99, durabilityVal)) * 10) / 10,
      climbing: Math.round(climbingVal * 100) / 100,
    },
    confidence: {
      sprint: p5 && p15 ? 'high' : p5 || p15 ? 'medium' : 'low',
      anaerobic: p60 && p30 ? 'high' : p60 || p30 ? 'medium' : 'low',
      vo2max: p300 ? 'high' : p180 ? 'medium' : 'low',
      threshold: p1200 ? 'high' : 'medium',
      durability: durConf,
      climbing: p1200 && p300 ? 'high' : 'medium',
    },
    notes,
    terrainContext: {
      elevPer100km,
      climbBlockCount: climbBlocks.length,
      longRideCount: longRides.length,
      annualRidesCount: annual.length,
      streamedRidesCount,
    },
  };
}

/**
 * 9-Archetype Relative-Strength Classifier:
 * Evaluates each rider's TOP-2 relative strengths above their own 6-axis mean alongside
 * actual terrain & weight context, avoiding any single-archetype collapse.
 */
function classifyRiderArchetype(
  dims: HexagonDimensionScore[],
  ctx: { elevPer100km: number; climbBlockCount: number; weightKg: number; gender: 'M' | 'F'; overallPercentile: number }
): {
  riderType: string;
  riderTypeEn: string;
  riderSummary: string;
} {
  const map = Object.fromEntries(dims.map((d) => [d.key, d.percentile])) as Record<HexagonDimensionKey, number>;
  const vals = Object.values(map);
  const meanPct = vals.reduce((s, v) => s + v, 0) / vals.length;
  const spread = Math.max(...vals) - Math.min(...vals);

  const ranked = [...dims].sort((a, b) => b.percentile - a.percentile);
  const top1 = ranked[0].key;
  const top2 = ranked[1].key;
  const top2Set = new Set<HexagonDimensionKey>([top1, top2]);
  const top3Set = new Set<HexagonDimensionKey>([top1, top2, ranked[2].key]);
  const rel = (k: HexagonDimensionKey) => map[k] - meanPct;

  // 1. All-Rounder: tightly balanced across all 6 energy systems
  if (spread <= 11) {
    return {
      riderType: '六边形全能战士',
      riderTypeEn: 'All-Rounder',
      riderSummary: '六大能量系统高度均衡、几乎没有明显短板，能从容应对平路拉扯、丘陵起伏与长坡决战。',
    };
  }

  // 2. Pure Sprinter: explosive neuromuscular & anaerobic peak leads the profile
  if (
    (top1 === 'sprint' && rel('sprint') >= 5) ||
    (top2Set.has('sprint') && top2Set.has('anaerobic') && map.sprint >= map.threshold + 6)
  ) {
    return {
      riderType: '终点冲刺手',
      riderTypeEn: 'Sprinter',
      riderSummary: '瞬时爆发与短时冲刺优势突出，平路绕圈与终点抢位杀伤力极强；夯实阈值有氧可保证“带腿进最后 500 米”。',
    };
  }

  // 3. Puncheur / Classics Specialist: 30s–5m steep-roller & repeated attack engine
  if (
    (top2Set.has('anaerobic') && top2Set.has('vo2max')) ||
    (top1 === 'anaerobic' && rel('anaerobic') >= 5) ||
    (top1 === 'vo2max' && top2 === 'sprint')
  ) {
    return {
      riderType: '古典赛突围手',
      riderTypeEn: 'Puncheur',
      riderSummary: '擅长 1–5 分钟高强度拉扯、陡短坡进攻与反复变速，非常适合丘陵起伏赛与节奏多变的集团突围。',
    };
  }

  // 4. GC Contender: high aerobic engine across threshold + climbing + durability/vo2
  const gcCoreHigh =
    ctx.overallPercentile >= 62 &&
    top3Set.has('threshold') &&
    top3Set.has('climbing') &&
    (top3Set.has('durability') || top3Set.has('vo2max')) &&
    Math.abs(map.threshold - map.climbing) <= 7 &&
    map.durability >= meanPct - 2;
  if (gcCoreHigh) {
    return {
      riderType: 'GC 总成绩车手',
      riderTypeEn: 'GC Contender',
      riderSummary: '兼具高阈值巡航、长坡功体比与后程抗衰减能力，是大环赛与多日长距离爬坡赛的综合争冠型画像。',
    };
  }

  // 5. Pure Climber: climbing must genuinely be top-1 (or paired with VO2max ahead of threshold/durability) + real climbing profile
  const isClimberPeak =
    (top1 === 'climbing' && map.climbing >= map.sprint + 5) ||
    (top1 === 'vo2max' && top2 === 'climbing' && map.climbing >= map.threshold + 2);
  const hasRealClimbProfile =
    ctx.elevPer100km >= 550 || ctx.climbBlockCount >= 2 || map.climbing >= map.threshold + 5;
  if (isClimberPeak && hasRealClimbProfile) {
    return {
      riderType: '纯血爬坡手',
      riderTypeEn: 'Pure Climber',
      riderSummary: '爬坡功体比与持续高输出尤为抢眼，坡度越陡优势越大；补强短时爆发与平路卡位可进一步拉大胜势。',
    };
  }

  // 6. Endurance Randonneur: durability clearly dominates the profile (beats threshold by >=10 pts)
  if (top1 === 'durability' && rel('durability') >= 6 && map.durability >= map.threshold + 10) {
    return {
      riderType: '超长耐力骑士',
      riderTypeEn: 'Endurance Randonneur',
      riderSummary: '后程心率稳、掉功少，别人第三小时开始抽筋掉速时才进入你的主场；提升阈值与 VO2 上限会让均速跃升一档。',
    };
  }

  // 7. TT Specialist: threshold stands clearly at the top
  if (top1 === 'threshold' && map.threshold >= map.durability + 4 && map.threshold >= map.sprint + 4) {
    return {
      riderType: '个人计时赛专家',
      riderTypeEn: 'TT Specialist',
      riderSummary: '乳酸阈值持续输出极其扎实，擅长高速稳态控功率推进，是计时赛、单飞拉扯与高速巡航的功率机器。',
    };
  }

  // 8. Rouleur / Diesel: threshold + durability duo (classic headwind & Gran Fondo crusher)
  if (
    (top2Set.has('threshold') && top2Set.has('durability')) ||
    (top1 === 'threshold' && map.durability >= meanPct) ||
    (top1 === 'durability' && rel('durability') >= 4)
  ) {
    return {
      riderType: '平路破风手',
      riderTypeEn: 'Rouleur / Diesel',
      riderSummary: '稳态阈值与长距离抗衰减兼备，顶风领骑和百公里高速巡航越骑越稳；补强 VO2 变节奏能力即可应对拉扯。',
    };
  }

  // 9. All-Terrain Attack: VO2max-led versatile rider (e.g. VO2 + Threshold/Durability without steep-climb skew)
  return {
    riderType: '全地形进攻手',
    riderTypeEn: 'All-Terrain Attack',
    riderSummary: '具备优秀的 5 分钟最大摄氧与有氧衔接能力，既能在起伏路接住拉扯，也能在关键坡段主动加速甩开对手。',
  };
}

export function buildHexagonReport(params: {
  profile: AthleteProfile;
  activities: ActivityRecord[];
  cohort: CohortFilter;
  empiricalPool: BenchmarkSample[];
  isPro: boolean;
}): HexagonReport {
  const { profile, activities, cohort, empiricalPool, isPro } = params;

  const annualActivities = filterAnnualActivities(activities);
  const nonStravaActivities = annualActivities.filter((a) => !a.isStravaDerived);
  const stravaExcludedCount = annualActivities.length - nonStravaActivities.length;

  const { values, confidence, notes, terrainContext } = extractRawHexMetrics(
    annualActivities,
    profile.weightKg,
    profile.ftp
  );

  const cleanEmpirical = empiricalPool.filter(
    (s) => !s.isStravaDerived && isPlausibleBenchmarkSample(s) && matchesCohort(s, cohort)
  );
  const n = cleanEmpirical.length;
  const PRIOR_K = 100;
  const priorWeight = PRIOR_K / (PRIOR_K + n);
  const empiricalWeight = n / (PRIOR_K + n);

  const orderedKeys: HexagonDimensionKey[] = [
    'sprint',
    'anaerobic',
    'vo2max',
    'threshold',
    'durability',
    'climbing',
  ];

  const dimensions: HexagonDimensionScore[] = orderedKeys.map((key) => {
    const spec = DIMENSION_PRIORS[key];
    const rawVal = values[key];
    const pPrior = priorPercentile(key, rawVal, cohort, profile.gender);
    let fusedPct = pPrior;
    if (n > 0) {
      const below = cleanEmpirical.filter((s) => s.metrics[key] <= rawVal).length;
      const pEmp = Math.max(1, Math.min(99.5, ((below + 0.5) / (n + 1)) * 100));
      fusedPct = priorWeight * pPrior + empiricalWeight * pEmp;
    }
    const roundedPct = Math.round(fusedPct * 10) / 10;
    const score = Math.round(Math.max(25, Math.min(99, 28 + roundedPct * 0.71)));
    return {
      key,
      label: spec.label,
      shortLabel: spec.shortLabel,
      score,
      rawValue: rawVal,
      rawUnit: spec.unit,
      percentile: roundedPct,
      confidence: confidence[key],
      note: notes[key],
      recommendedTags: spec.recommendedTags,
    };
  });

  const overallPercentile =
    Math.round((dimensions.reduce((acc, d) => acc + d.percentile, 0) / dimensions.length) * 10) / 10;
  const overallScore = Math.round(
    dimensions.reduce((acc, d) => acc + d.score, 0) / dimensions.length
  );

  const sortedByPct = [...dimensions].sort((a, b) => a.percentile - b.percentile);
  const limiter = sortedByPct[0];
  const strength = sortedByPct[sortedByPct.length - 1];
  const archetype = classifyRiderArchetype(dimensions, {
    elevPer100km: terrainContext.elevPer100km,
    climbBlockCount: terrainContext.climbBlockCount,
    weightKg: profile.weightKg,
    gender: profile.gender,
    overallPercentile,
  });

  const cohortParts = [
    cohort.province === '全国' ? '全国' : cohort.province,
    cohort.gender === 'ALL' ? '全性别' : cohort.gender === 'M' ? '男子组' : '女子组',
    cohort.weightBand === 'ALL' ? '全量级' : `${cohort.weightBand}kg`,
    cohort.ageGroup === 'ALL' ? '全年龄' : `${cohort.ageGroup}岁`,
  ];

  return {
    overallScore,
    overallPercentile,
    ...archetype,
    limiter,
    strength,
    dimensions,
    cohortLabel: cohortParts.join(' · '),
    benchmarkMeta: {
      priorWeightPct: Math.round(priorWeight * 100),
      empiricalSampleN: n,
      stravaExcludedCount,
      eligibleActivityCount: terrainContext.annualRidesCount,
      transparencyNote:
        n === 0
          ? `基于近 1 年 ${terrainContext.annualRidesCount} 场骑行（含 ${terrainContext.streamedRidesCount} 场 1Hz 峰值功率流），结合运动生理学对数正态基准评估；随非 Strava 匿名骑友样本累积将自动按贝叶斯权重平滑融合。`
          : `基于近 1 年 ${terrainContext.annualRidesCount} 场骑行（含 ${terrainContext.streamedRidesCount} 场 1Hz 峰值功率流），已融合 ${n} 位非 Strava 匿名骑友真实样本（真实占比 ${Math.round(empiricalWeight * 100)}% + 生理学先验 ${Math.round(priorWeight * 100)}%）。`,
    },
    lockedForFree: !isPro,
  };
}
