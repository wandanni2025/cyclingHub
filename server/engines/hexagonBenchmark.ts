/**
 * 6-Dimension Cycling Ability Hexagon & National Rider Benchmark Engine.
 *
 * Key design properties:
 * 1. Continuous-window CP1-CP60 + body weight (W/kg) + durability/decoupling.
 * 2. Cold-start physiological Log-Normal priors stratified by gender, weight band, age group, province.
 * 3. Empirical Bayesian fusion: F_hat(x) = (k/(k+n)) * F_prior(x) + (n/(k+n)) * F_empirical(x) (k=100).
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

/**
 * Log-Normal prior CDF parameterized by median (50th percentile) and log-sigma.
 * Calibrated against Coggan amateur power-profile distributions & domestic power-meter riders.
 */
interface PriorSpec {
  medianM: number;
  medianF: number;
  sigma: number;
  unit: string;
  label: string;
  shortLabel: string;
  recommendedTags: string[];
}

const DIMENSION_PRIORS: Record<HexagonDimensionKey, PriorSpec> = {
  sprint: {
    // Weighted 0.6 * P5s/kg + 0.4 * P15s/kg
    medianM: 12.6,
    medianF: 9.8,
    sigma: 0.22,
    unit: 'W/kg',
    label: '冲刺爆发 (≤15s)',
    shortLabel: '冲刺',
    recommendedTags: ['sprint', 'anaerobic'],
  },
  anaerobic: {
    // Weighted 0.6 * P1m/kg + 0.4 * P30s/kg
    medianM: 6.4,
    medianF: 5.2,
    sigma: 0.20,
    unit: 'W/kg',
    label: '无氧能力 (30s–1m)',
    shortLabel: '无氧',
    recommendedTags: ['anaerobic', 'interval'],
  },
  vo2max: {
    // Continuous 5m W/kg
    medianM: 4.15,
    medianF: 3.45,
    sigma: 0.19,
    unit: 'W/kg',
    label: '最大摄氧 (5m VO2)',
    shortLabel: 'VO2max',
    recommendedTags: ['vo2max', 'interval'],
  },
  threshold: {
    // Continuous 20m * 0.95 / kg (or eFTP/kg)
    medianM: 3.45,
    medianF: 2.9,
    sigma: 0.20,
    unit: 'W/kg',
    label: '乳酸阈值 (FTP)',
    shortLabel: '阈值',
    recommendedTags: ['threshold', 'sweetspot'],
  },
  durability: {
    // Composite aerobic durability index (0-100 scale prior converted to log-normal around 74)
    medianM: 76,
    medianF: 75,
    sigma: 0.14,
    unit: '指数',
    label: '有氧耐久 (抗衰减)',
    shortLabel: '耐久',
    recommendedTags: ['endurance', 'tempo'],
  },
  climbing: {
    // Climbing W/kg composite: 0.45*FTP/kg + 0.35*VO2(5m)/kg + 0.20*torque/sustained
    medianM: 3.65,
    medianF: 3.1,
    sigma: 0.19,
    unit: 'W/kg',
    label: '爬坡功体比',
    shortLabel: '爬坡',
    recommendedTags: ['shimen-mountain', 'threshold', 'vo2max'],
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
  '<55': { sprint: 0.94, anaerobic: 0.96, vo2max: 1.04, threshold: 1.05, durability: 1.01, climbing: 1.07 },
  '55-65': { sprint: 0.98, anaerobic: 0.99, vo2max: 1.02, threshold: 1.03, durability: 1.01, climbing: 1.04 },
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

export function extractRawHexMetrics(
  activities: ActivityRecord[],
  weightKg: number,
  ftp: number
): {
  values: Record<HexagonDimensionKey, number>;
  confidence: Record<HexagonDimensionKey, 'high' | 'medium' | 'low'>;
  notes: Partial<Record<HexagonDimensionKey, string>>;
} {
  const w = Math.max(38, Math.min(130, weightKg || 60));
  const safeFtp = Math.max(80, Math.min(550, ftp || 200));

  const p5 = bestCp(activities, '5');
  const p15 = bestCp(activities, '15');
  const p30 = bestCp(activities, '30');
  const p60 = bestCp(activities, '60');
  const p180 = bestCp(activities, '180');
  const p300 = bestCp(activities, '300');
  const p1200 = bestCp(activities, '1200');
  const p2700 = bestCp(activities, '2700');
  const p3600 = bestCp(activities, '3600');

  const sprintVal =
    p5 && p15
      ? (0.6 * p5 + 0.4 * p15) / w
      : p5
        ? (p5 * 0.93) / w
        : (safeFtp * 3.1) / w;

  const anaerobicVal =
    p60 && p30
      ? (0.6 * p60 + 0.4 * p30) / w
      : p60
        ? (p60 * 1.08) / w
        : (safeFtp * 1.85) / w;

  const vo2Val = p300
    ? p300 / w
    : p180
      ? (p180 * 0.91) / w
      : (safeFtp * 1.18) / w;

  const thresholdVal = p1200
    ? Math.max(safeFtp, p1200 * 0.95) / w
    : safeFtp / w;

  // Aerobic durability index (0-100): combines CP60/FTP retention + long-ride decoupling
  const longRides = activities.filter((a) => a.movingSec >= 5400);
  const validDecouplings = longRides
    .map((a) => a.decouplingPct)
    .filter((v): v is number => v !== null && v !== undefined && Number.isFinite(v));
  const avgDecoupling =
    validDecouplings.length > 0
      ? validDecouplings.reduce((acc, v) => acc + v, 0) / validDecouplings.length
      : null;

  const cpLong = p3600 ?? (p2700 ? p2700 * 0.97 : null);
  let durabilityVal = 72;
  let durConf: 'high' | 'medium' | 'low' = 'low';
  let durNote: string | undefined;

  if (cpLong && avgDecoupling !== null) {
    const retention = Math.min(1.02, cpLong / safeFtp);
    const decoupScore = Math.max(45, Math.min(98, 92 - Math.max(0, avgDecoupling - 2) * 3.5));
    durabilityVal = Math.round((retention * 55 + decoupScore * 0.48) * 10) / 10;
    durConf = 'high';
  } else if (cpLong) {
    const retention = Math.min(1.02, cpLong / safeFtp);
    durabilityVal = Math.round((50 + retention * 46) * 10) / 10;
    durConf = 'medium';
    durNote = '缺少 ≥90m 有效心率长骑样本，仅基于 CP45–60 保持率评估';
  } else if (longRides.length > 0) {
    durabilityVal = Math.round((70 + Math.min(18, longRides.length * 4)) * 10) / 10;
    durConf = 'medium';
    durNote = '尚未记录到 60m 连续全力窗，暂以长骑完成量与解耦估算';
  } else {
    durNote = '近 90 天缺少 ≥90m 长骑样本，耐久维度置信度较低';
  }

  // Climbing composite W/kg
  const climbBlocks = activities.flatMap((a) => a.workBlocks || []).filter((b) => b.kind.includes('爬坡'));
  const climbBonus = climbBlocks.length > 0 ? 1.03 : 0.99;
  const climbingVal = (0.5 * thresholdVal + 0.35 * vo2Val + 0.15 * (thresholdVal * (durabilityVal / 80))) * climbBonus;

  const notes: Partial<Record<HexagonDimensionKey, string>> = {};
  if (!p5) notes.sprint = '近 90 天缺少全力 5–15s 冲刺记录，当前为基于 FTP 的保守估计';
  if (!p300) notes.vo2max = '缺少 5 分钟连续全力窗，当前由短窗/FTP 估算';
  if (durNote) notes.durability = durNote;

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
      sprint: p5 && p15 ? 'high' : p5 ? 'medium' : 'low',
      anaerobic: p60 && p30 ? 'high' : p60 ? 'medium' : 'low',
      vo2max: p300 ? 'high' : p180 ? 'medium' : 'low',
      threshold: p1200 ? 'high' : 'medium',
      durability: durConf,
      climbing: p1200 && p300 ? 'high' : 'medium',
    },
    notes,
  };
}

function classifyRiderArchetype(dims: HexagonDimensionScore[]): {
  riderType: string;
  riderTypeEn: string;
  riderSummary: string;
} {
  const map = Object.fromEntries(dims.map((d) => [d.key, d.percentile])) as Record<HexagonDimensionKey, number>;
  const spread = Math.max(...Object.values(map)) - Math.min(...Object.values(map));

  if (spread <= 14) {
    return {
      riderType: '六边形全能战士',
      riderTypeEn: 'All-Rounder',
      riderSummary: '六维发展非常均衡，无明显能量系统短板，可按目标赛事直接切入专项强化。',
    };
  }
  if (map.climbing >= map.sprint + 12 && map.vo2max >= map.sprint + 8) {
    return {
      riderType: '山地爬坡手',
      riderTypeEn: 'Climber',
      riderSummary: '功体比与持续爬坡表现突出，适合长坡爬坡赛与石门山类路线刷 PR；补强短时拉扯可提升跟攻容错。',
    };
  }
  if (map.sprint >= map.threshold + 14 && map.anaerobic >= map.threshold + 10) {
    return {
      riderType: '终点冲刺手',
      riderTypeEn: 'Sprinter',
      riderSummary: '神经肌肉爆发与短时无氧拉扯极强，平路绕圈终点抢位优势明显；提高阈值有氧可保证“带腿进终点”。',
    };
  }
  if (map.vo2max >= map.durability + 10 && map.anaerobic >= map.durability + 8) {
    return {
      riderType: '突围古典赛手',
      riderTypeEn: 'Puncheur',
      riderSummary: '擅长 1–6 分钟反复拉扯与起伏陡坡进攻，适合丘陵绕圈与节奏变化大的业余赛。',
    };
  }
  if (map.threshold >= map.sprint + 10 && map.durability >= map.anaerobic + 8) {
    return {
      riderType: '稳态巡航手',
      riderTypeEn: 'Time Trialist / Diesel',
      riderSummary: '阈值稳定输出与抗衰减能力出色，适合格兰芬多、环湖长距离与匀速计时赛。',
    };
  }
  return {
    riderType: '耐力拉爆型骑手',
    riderTypeEn: 'Endurance Randonneur',
    riderSummary: '后程耐力扎实、不易崩盘，适合长距离耐力赛；提升 VO2max 与阈值上限将带来显著均速飞跃。',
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

  // Separate non-Strava activities for benchmark compliance auditing
  const nonStravaActivities = activities.filter((a) => !a.isStravaDerived);
  const stravaExcludedCount = activities.length - nonStravaActivities.length;

  // User's own private radar can use their complete personal data (single-user private analytics),
  // while the cross-user empirical pool strictly filters out any Strava-derived samples.
  const { values, confidence, notes } = extractRawHexMetrics(activities, profile.weightKg, profile.ftp);

  const cleanEmpirical = empiricalPool.filter(
    (s) => !s.isStravaDerived && isPlausibleBenchmarkSample(s) && matchesCohort(s, cohort)
  );
  const n = cleanEmpirical.length;
  const PRIOR_K = 100; // Equivalent prior sample size for smooth Bayesian convergence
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
    // Map percentile gently to 35-99 radar score for readable visual geometry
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
  const archetype = classifyRiderArchetype(dimensions);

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
      eligibleActivityCount: activities.length,
      transparencyNote:
        n === 0
          ? '当前分群处于冷启动期，使用运动生理学对数正态先验分布（100% 透明基线）；随非 Strava 匿名骑友样本累积将自动按贝叶斯权重平滑融合。'
          : `当前分群已融合 ${n} 位非 Strava 匿名骑友真实样本（真实占比 ${Math.round(empiricalWeight * 100)}% + 生理学先验 ${Math.round(priorWeight * 100)}%），严格剔除 Strava API 来源数据。`,
    },
    lockedForFree: !isPro,
  };
}
