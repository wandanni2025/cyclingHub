/**
 * Human-Understandable AI Coach Workout Notes Synthesizer.
 *
 * Translates any structured %FTP Workout + Athlete Context (FTP in Watts, Training Plan week/day,
 * week-over-week progression, GPX target climb, 90-day limiter, same-day strength training, and
 * user-noted physiological/cycle constraints) into crystal-clear, actionable 2–3 sentence Chinese
 * coaching notes — displayed in WorkoutModal, Plan Daily Cards, Calendar, and Intervals.icu sync.
 */
import {
  expandBlocks,
  getBlockPower,
  getZone,
  previewBarsToBlocks,
  type CoachMemoryProfile,
  type GpxClimbSegment,
  type GpxRouteProfile,
  type GpxSpecialtyRecommendation,
  type PlanPhase,
  type TodayCoachRecommendation,
  type TrainingAudit30d,
  type TrainingPlan,
  type Workout,
  type WorkoutBlock,
  type Zone,
} from '../types';
import { getCurrentLocale, type Locale } from '../i18n';

export interface WorkoutStructureSummary {
  mainSetText: string;
  shortTag: string;
  benefitClause: string;
  maxWorkPow: number;
  dominantCadence: number | null;
  z2Min: number;
  z3Min: number;
  z4Min: number;
  z5PlusMin: number;
  isOverUnder: boolean;
}

const PHASE_ZH: Record<PlanPhase, string> = {
  Capacity: '基础容量期',
  Specificity: '专项强化期',
  Simulation: '赛前模拟期',
  Taper: '减量保锋期',
};

const PHASE_EN: Record<PlanPhase, string> = {
  Capacity: 'Capacity Base',
  Specificity: 'Specificity Build',
  Simulation: 'Race Simulation',
  Taper: 'Taper',
};

const IMPROVEMENT_PHASE_ZH: Record<PlanPhase, string> = {
  Capacity: '有氧底座期',
  Specificity: '短板攻坚期',
  Simulation: '综合转化期',
  Taper: '恢复与复测周',
};

const IMPROVEMENT_PHASE_EN: Record<PlanPhase, string> = {
  Capacity: 'Aerobic Base',
  Specificity: 'Limiter Focus',
  Simulation: 'Integration',
  Taper: 'Recovery & Retest',
};

function fmtBlockDurCompact(secRaw: number): string {
  const sec = Math.max(5, Math.round(secRaw));
  if (sec < 90 && sec !== 60) return `${sec}s`;
  if (sec % 60 === 0) return `${Math.round(sec / 60)}m`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (m >= 10 && (s <= 10 || s >= 50)) return `${Math.round(sec / 60)}m`;
  return `${m}m${s}s`;
}

function classifyEffortLabel(pctFrac: number, locale: Locale = 'zh'): string {
  if (locale === 'en') {
    if (pctFrac >= 1.28) return 'Sprint burst';
    if (pctFrac >= 1.16) return 'Anaerobic intervals';
    if (pctFrac >= 1.05) return 'VO2max efforts';
    if (pctFrac >= 0.94) return 'Sustained threshold';
    if (pctFrac >= 0.90) return 'Sweet Spot / sub-threshold';
    if (pctFrac >= 0.85) return 'Sweet Spot cruise';
    if (pctFrac >= 0.76) return 'Tempo cruise';
    if (pctFrac >= 0.64) return 'Steady aerobic';
    return 'Easy recovery';
  }
  if (pctFrac >= 1.28) return '冲刺爆发';
  if (pctFrac >= 1.16) return '无氧间歇';
  if (pctFrac >= 1.05) return 'VO2max 高摄氧';
  if (pctFrac >= 0.94) return '持续阈值';
  if (pctFrac >= 0.90) return '甜区/亚阈值';
  if (pctFrac >= 0.85) return '甜区巡航';
  if (pctFrac >= 0.76) return '节奏巡航';
  if (pctFrac >= 0.64) return '稳态有氧';
  return '轻松恢复';
}

function classifyShortEffortNoun(pctFrac: number, locale: Locale = 'zh'): string {
  if (locale === 'en') {
    if (pctFrac >= 1.28) return 'Sprint';
    if (pctFrac >= 1.16) return 'Anaerobic';
    if (pctFrac >= 1.05) return 'VO2max';
    if (pctFrac >= 0.91) return 'Threshold';
    if (pctFrac >= 0.85) return 'Sweet Spot';
    if (pctFrac >= 0.76) return 'Tempo';
    if (pctFrac >= 0.64) return 'Z2 Aerobic';
    return 'Active Recovery';
  }
  if (pctFrac >= 1.28) return '冲刺';
  if (pctFrac >= 1.16) return '无氧';
  if (pctFrac >= 1.05) return 'VO2max';
  if (pctFrac >= 0.91) return '阈值';
  if (pctFrac >= 0.85) return '甜区';
  if (pctFrac >= 0.76) return '节奏';
  if (pctFrac >= 0.64) return 'Z2 有氧';
  return '主动恢复';
}

function resolveExpandedBlocks(workout: Workout): WorkoutBlock[] {
  if (workout.blocks && workout.blocks.length > 0) {
    return expandBlocks(workout.blocks).filter((b) => b.duration > 0);
  }
  if (workout.preview_bars && workout.preview_bars.length > 0) {
    return previewBarsToBlocks(workout.preview_bars).filter((b) => b.duration > 0);
  }
  return [];
}

/**
 * Inspects actual workout blocks to extract an immediately understandable summary of the main set
 * (with both %FTP and personalized Watts), zone time totals, and plain-language physiological effect.
 */
export function analyzeWorkoutStructureForNote(
  workout: Workout,
  ftp: number,
  locale?: Locale
): WorkoutStructureSummary {
  const loc: Locale = locale ?? getCurrentLocale();
  const isEn = loc === 'en';
  const safeFtp = Math.max(80, Math.min(600, Math.round(Number(ftp) || 200)));
  const expanded = resolveExpandedBlocks(workout);

  const zoneSec: Record<Zone, number> = { Z1: 0, Z2: 0, Z3: 0, Z4: 0, Z5: 0, Z6: 0, Z7: 0 };
  for (const b of expanded) {
    if (b.type === 'FreeRide') continue;
    const p = getBlockPower(b);
    zoneSec[getZone(p)] += b.duration;
  }

  const z2Min = Math.round(zoneSec.Z2 / 60);
  const z3Min = Math.round(zoneSec.Z3 / 60);
  const z4Min = Math.round(zoneSec.Z4 / 60);
  const z5PlusMin = Math.round((zoneSec.Z5 + zoneSec.Z6 + zoneSec.Z7) / 60);

  // Trim outer Warmup / Cooldown ramps so we examine the active body of the session
  let startIdx = 0;
  let endIdx = expanded.length - 1;
  if (startIdx <= endIdx && expanded[startIdx].type === 'Warmup') startIdx++;
  if (endIdx >= startIdx && expanded[endIdx].type === 'Cooldown') endIdx--;
  const body = expanded.slice(startIdx, endIdx + 1).filter((b) => b.type !== 'FreeRide');

  let maxWorkPow = workout.normalized_power_pct || 0.72;
  const cadWeights = new Map<number, number>();
  for (const b of body) {
    const p = getBlockPower(b);
    if (p > maxWorkPow) maxWorkPow = p;
    if (p >= 0.76 && b.cadence && b.cadence >= 50 && b.cadence <= 120) {
      const roundedCad = Math.round(b.cadence);
      cadWeights.set(roundedCad, (cadWeights.get(roundedCad) || 0) + b.duration);
    }
  }
  let dominantCadence: number | null = null;
  let bestCadSec = 0;
  for (const [cad, sec] of cadWeights.entries()) {
    if (sec > bestCadSec) {
      bestCadSec = sec;
      dominantCadence = cad;
    }
  }

  const totalMin = Math.max(15, Math.round((workout.duration_seconds || 3600) / 60));

  // Build plain-language physiological benefit clause grounded in real zone durations
  let benefitClause: string;
  if (z5PlusMin >= 6) {
    benefitClause = isEn
      ? `${z5PlusMin} min in Z5+ to raise VO2max ceiling and steep-climb surge resistance`
      : `共 ${z5PlusMin} 分钟 Z5+ 高摄氧刺激，直接抬高心肺摄氧天花板与陡坡抗拉爆上限`;
  } else if (maxWorkPow >= 1.22 && zoneSec.Z5 + zoneSec.Z6 + zoneSec.Z7 >= 90) {
    benefitClause = isEn
      ? `high-power anaerobic/neuromuscular stimuli to sharpen accelerations and lactate clearance`
      : `通过高功率无氧/神经爆发刺激，强化瞬间提速响应与高乳酸清酸效率`;
  } else if (z4Min >= 12 && maxWorkPow >= 0.94) {
    benefitClause = isEn
      ? `${z4Min} min in Z4 Threshold to lift sustainable FTP and lactate clearance`
      : `共 ${z4Min} 分钟 Z4 阈值区做功，直接推高 FTP 可持续上限与乳酸清除能力`;
  } else if (z3Min + z4Min >= 12) {
    benefitClause = isEn
      ? `${z3Min + z4Min} min of Sweet Spot / sub-threshold work to build fatigue resistance under controlled load`
      : `共 ${z3Min + z4Min} 分钟甜区/亚阈值有效做功，在可控疲劳下拉长高功率抗衰减时长`;
  } else if (workout.duration_seconds >= 7200) {
    const aeroMin = Math.max(z2Min + z3Min, Math.round(totalMin * 0.78));
    benefitClause = isEn
      ? `${aeroMin} min of aerobic endurance to boost fat oxidation and curb late-ride cardiac drift`
      : `共 ${aeroMin} 分钟有氧耐力累积，夯实脂肪供能底盘并压低后程心率漂移`;
  } else if (maxWorkPow <= 0.65 || workout.category === 'recovery') {
    benefitClause = isEn
      ? `keeps HR in Z1–Z2 to flush the legs and recharge for your next quality session`
      : `全程心率压在 Z1–Z2 低区，加速下肢血流排酸、为下一节质量课蓄力`;
  } else {
    benefitClause = isEn
      ? `${Math.max(15, z2Min + z3Min)} min of steady aerobic work to reinforce base endurance and pedaling economy`
      : `共 ${Math.max(15, z2Min + z3Min)} 分钟稳态有氧输出，巩固有氧底座与踩踏经济性`;
  }

  // 1) Special case: GPX 1:1 Full-Route Terrain Simulation
  if (workout.id.startsWith('ai_gpx_sim_')) {
    const climbBlocks = body.filter((b) => getBlockPower(b) >= 0.75);
    const cruiseBlocks = body.filter((b) => getBlockPower(b) >= 0.63 && getBlockPower(b) < 0.75);
    const durLabel =
      totalMin >= 60
        ? `${Math.floor(totalMin / 60)}h${totalMin % 60 > 0 ? `${totalMin % 60}m` : ''}`
        : `${totalMin}m`;
    if (climbBlocks.length > 0) {
      const pList = climbBlocks.map((b) => getBlockPower(b));
      const minPct = Math.round(Math.min(...pList) * 100);
      const maxPct = Math.round(Math.max(...pList) * 100);
      const minW = Math.round((minPct / 100) * safeFtp);
      const maxW = Math.round((maxPct / 100) * safeFtp);
      const pctSpan = minPct === maxPct ? `${minPct}% (${minW} W)` : `${minPct}%–${maxPct}% (${minW}–${maxW} W)`;
      return {
        mainSetText: isEn
          ? `${durLabel} 1:1 GPX route simulation (key climbs @${pctSpan}, flats & descents paced to terrain)`
          : `全程 ${durLabel} 1:1 路书地形还原（爬坡主段 @${pctSpan}，平路及下坡衔接按真实配速过渡）`,
        shortTag: isEn ? `GPX 1:1 Sim ${durLabel}` : `GPX 1:1 模拟 ${durLabel}`,
        benefitClause,
        maxWorkPow,
        dominantCadence,
        z2Min,
        z3Min,
        z4Min,
        z5PlusMin,
        isOverUnder: false,
      };
    }
    const avgCruisePct =
      cruiseBlocks.length > 0
        ? Math.round(
            (cruiseBlocks.reduce((s, b) => s + getBlockPower(b) * b.duration, 0) /
              Math.max(1, cruiseBlocks.reduce((s, b) => s + b.duration, 0))) *
              100
          )
        : Math.round((workout.normalized_power_pct || 0.74) * 100);
    const cruiseW = Math.round((avgCruisePct / 100) * safeFtp);
    return {
      mainSetText: isEn
        ? `${durLabel} @${avgCruisePct}% (${cruiseW} W) 1:1 GPX cruise simulation`
        : `全程 ${durLabel} @${avgCruisePct}% (${cruiseW} W) 1:1 路书巡航模拟`,
      shortTag: isEn ? `GPX 1:1 Sim ${durLabel}` : `GPX 1:1 模拟 ${durLabel}`,
      benefitClause,
      maxWorkPow,
      dominantCadence,
      z2Min,
      z3Min,
      z4Min,
      z5PlusMin,
      isOverUnder: false,
    };
  }

  // Fallback when neither blocks nor preview_bars exist
  if (body.length === 0) {
    const npPct = Math.round((workout.normalized_power_pct || 0.75) * 100);
    const npW = Math.round((npPct / 100) * safeFtp);
    const noun = classifyEffortLabel(workout.normalized_power_pct || 0.75, loc);
    return {
      mainSetText: isEn
        ? `${totalMin} min ${noun} (target NP ${npPct}% / ${npW} W)`
        : `${totalMin} 分钟 ${noun}（目标 NP ${npPct}% / ${npW} W）`,
      shortTag: `${classifyShortEffortNoun(workout.normalized_power_pct || 0.75, loc)} ${totalMin}m`,
      benefitClause,
      maxWorkPow,
      dominantCadence,
      z2Min,
      z3Min,
      z4Min,
      z5PlusMin,
      isOverUnder: false,
    };
  }

  // Check for trailing steady Z2 aerobic extension after quality intervals (like "3×15m @98% + 30m Z2")
  let z2TailSec = 0;
  let coreEnd = body.length;
  while (coreEnd > 1) {
    const tail = body[coreEnd - 1];
    const p = getBlockPower(tail);
    if (p >= 0.6 && p < 0.75 && tail.duration >= 900) {
      z2TailSec += tail.duration;
      coreEnd--;
    } else {
      break;
    }
  }
  const coreBody = body.slice(0, coreEnd);
  const z2TailMin = Math.round(z2TailSec / 60);
  const tailSuffix =
    z2TailMin >= 18
      ? isEn
        ? ` + ${z2TailMin}m Z2 aerobic extension`
        : ` + ${z2TailMin}m Z2 有氧延展`
      : '';

  // 2) Detect Over-Under alternating threshold blocks (oscillating ~85–96% under & ~99–115% over)
  const ouCandidates = coreBody.filter((b) => {
    const p = getBlockPower(b);
    return p >= 0.84 && p <= 1.16 && b.duration >= 30 && b.duration <= 420;
  });
  let ouAlternations = 0;
  for (let i = 1; i < coreBody.length; i++) {
    const pPrev = getBlockPower(coreBody[i - 1]);
    const pCur = getBlockPower(coreBody[i]);
    const prevUnder = pPrev >= 0.84 && pPrev <= 0.97;
    const prevOver = pPrev >= 0.99 && pPrev <= 1.16;
    const curUnder = pCur >= 0.84 && pCur <= 0.97;
    const curOver = pCur >= 0.99 && pCur <= 1.16;
    if ((prevUnder && curOver) || (prevOver && curUnder)) {
      ouAlternations++;
    }
  }
  if (ouAlternations >= 3 && ouCandidates.length >= 4) {
    // Group contiguous Over-Under clusters separated by Z1/Z2 recovery valleys (< 0.76)
    const clusters: number[] = [];
    let curClusterSec = 0;
    const underPows: number[] = [];
    const overPows: number[] = [];
    for (const b of coreBody) {
      const p = getBlockPower(b);
      if (p >= 0.84 && p <= 1.16) {
        curClusterSec += b.duration;
        if (p < 0.98) underPows.push(p);
        else overPows.push(p);
      } else if (curClusterSec > 0) {
        clusters.push(curClusterSec);
        curClusterSec = 0;
      }
    }
    if (curClusterSec > 0) clusters.push(curClusterSec);

    const underPct = Math.round(
      ((underPows.reduce((a, b) => a + b, 0) / Math.max(1, underPows.length)) || 0.91) * 100
    );
    const overPct = Math.round(
      ((overPows.reduce((a, b) => a + b, 0) / Math.max(1, overPows.length)) || 1.04) * 100
    );
    const underW = Math.round((underPct / 100) * safeFtp);
    const overW = Math.round((overPct / 100) * safeFtp);
    const avgClusterMin = Math.max(4, Math.round(clusters.reduce((a, b) => a + b, 0) / Math.max(1, clusters.length) / 60));
    const setStr = clusters.length >= 2 ? `${clusters.length}×${avgClusterMin}m` : `${avgClusterMin}m`;
    return {
      mainSetText: isEn
        ? `Over-Under ${setStr} @${underPct}%/${overPct}% (${underW}/${overW} W) alternating threshold${tailSuffix}`
        : `Over-Under ${setStr} @${underPct}%/${overPct}% (${underW}/${overW} W) 阈值交替${tailSuffix}`,
      shortTag: `Over-Under ${setStr}`,
      benefitClause,
      maxWorkPow,
      dominantCadence,
      z2Min,
      z3Min,
      z4Min,
      z5PlusMin,
      isOverUnder: true,
    };
  }

  // 3) Quality Work Intervals (>= 76% FTP)
  const workBlocks = coreBody.filter((b) => getBlockPower(b) >= 0.76 && b.duration >= 12);
  if (workBlocks.length >= 1) {
    if (workBlocks.length === 1) {
      const wb = workBlocks[0];
      const p = getBlockPower(wb);
      const pct = Math.round(p * 100);
      const w = Math.round(p * safeFtp);
      const durStr = fmtBlockDurCompact(wb.duration);
      const label = classifyEffortLabel(p, loc);
      return {
        mainSetText: isEn
          ? `Continuous ${durStr} @${pct}% (${w} W) ${label}${tailSuffix}`
          : `连续 ${durStr} @${pct}% (${w} W) ${label}${tailSuffix}`,
        shortTag: `${classifyShortEffortNoun(p, loc)} 1×${durStr}`,
        benefitClause,
        maxWorkPow,
        dominantCadence,
        z2Min,
        z3Min,
        z4Min,
        z5PlusMin,
        isOverUnder: false,
      };
    }

    // Check if workBlocks share a uniform interval duration & power (e.g. 3×15m @98% or 5×4m @112%)
    const durs = workBlocks.map((b) => b.duration);
    const pows = workBlocks.map((b) => getBlockPower(b));
    const medianDur = [...durs].sort((a, b) => a - b)[Math.floor(durs.length / 2)];
    const avgPow = pows.reduce((s, p, idx) => s + p * durs[idx], 0) / Math.max(1, durs.reduce((a, b) => a + b, 0));
    const uniformDur = durs.every((d) => Math.abs(d - medianDur) <= Math.max(20, medianDur * 0.22));
    const uniformPow = pows.every((p) => Math.abs(p - avgPow) <= 0.055);

    if (uniformDur && uniformPow) {
      const count = workBlocks.length;
      const durStr = fmtBlockDurCompact(medianDur);
      const pct = Math.round(avgPow * 100);
      const watts = Math.round(avgPow * safeFtp);
      const label = classifyEffortLabel(avgPow, loc);
      return {
        mainSetText: `${count}×${durStr} @${pct}% (${watts} W) ${label}${tailSuffix}`,
        shortTag: `${classifyShortEffortNoun(avgPow, loc)} ${count}×${durStr}`,
        benefitClause,
        maxWorkPow,
        dominantCadence,
        z2Min,
        z3Min,
        z4Min,
        z5PlusMin,
        isOverUnder: false,
      };
    }

    // Mixed / pyramid / progressive intervals
    const totalWorkMin = Math.max(3, Math.round(durs.reduce((a, b) => a + b, 0) / 60));
    const minPct = Math.round(Math.min(...pows) * 100);
    const maxPct = Math.round(Math.max(...pows) * 100);
    const minW = Math.round((minPct / 100) * safeFtp);
    const maxW = Math.round((maxPct / 100) * safeFtp);
    const pctText = minPct === maxPct ? `${minPct}% (${minW} W)` : `${minPct}%–${maxPct}% (${minW}–${maxW} W)`;
    return {
      mainSetText: isEn
        ? `${workBlocks.length}-block main set (${totalWorkMin}m total @${pctText})${tailSuffix}`
        : `${workBlocks.length} 段组合主课（累计 ${totalWorkMin}m @${pctText}）${tailSuffix}`,
      shortTag: `${classifyShortEffortNoun(avgPow, loc)} ${totalWorkMin}m`,
      benefitClause,
      maxWorkPow,
      dominantCadence,
      z2Min,
      z3Min,
      z4Min,
      z5PlusMin,
      isOverUnder: false,
    };
  }

  // 4) Pure Endurance (Z2) or Active Recovery (Z1–Z2)
  const totalBodySec = Math.max(1, body.reduce((s, b) => s + b.duration, 0));
  const meanPow = body.reduce((s, b) => s + getBlockPower(b) * b.duration, 0) / totalBodySec;
  const pct = Math.round(meanPow * 100);
  const watts = Math.round(meanPow * safeFtp);
  const durHuman =
    totalMin >= 120
      ? `${Math.floor(totalMin / 60)}h${totalMin % 60 > 0 ? `${totalMin % 60}m` : ''}`
      : `${totalMin}m`;

  if (meanPow <= 0.63 || workout.category === 'recovery') {
    return {
      mainSetText: isEn
        ? `${durHuman} @${pct}% (${watts} W) easy high-cadence active recovery`
        : `${durHuman} @${pct}% (${watts} W) 轻松高踏频主动恢复`,
      shortTag: isEn ? `Active Recovery ${durHuman}` : `主动恢复 ${durHuman}`,
      benefitClause,
      maxWorkPow,
      dominantCadence,
      z2Min,
      z3Min,
      z4Min,
      z5PlusMin,
      isOverUnder: false,
    };
  }

  return {
    mainSetText: isEn
      ? `${durHuman} @${pct}% (${watts} W) steady Z2 aerobic cruise`
      : `${durHuman} @${pct}% (${watts} W) 稳态 Z2 有氧巡航`,
    shortTag: isEn ? `Z2 Aerobic ${durHuman}` : `Z2 有氧 ${durHuman}`,
    benefitClause,
    maxWorkPow,
    dominantCadence,
    z2Min,
    z3Min,
    z4Min,
    z5PlusMin,
    isOverUnder: false,
  };
}

function extractExplicitCycleWindowTag(rawNotes: string, locale: Locale = 'zh'): string | null {
  if (!rawNotes) return null;
  if (/卵泡期|排卵前/.test(rawNotes)) return locale === 'en' ? 'Follicular High-Energy Window' : '卵泡期高能窗';
  if (/排卵期/.test(rawNotes)) return locale === 'en' ? 'Ovulatory Peak Window' : '排卵期高能窗';
  if (/黄体期/.test(rawNotes)) return locale === 'en' ? 'Luteal Steady Control' : '黄体期稳态控温';
  if (/经期|生理期/.test(rawNotes)) return locale === 'en' ? 'Menstrual Gentle Load' : '生理期温和调控';
  return null;
}

function buildActionableExecutionSentence(params: {
  workout: Workout;
  struct: WorkoutStructureSummary;
  hasSameDayStrength: boolean;
  isHardOrLong: boolean;
  lowCadenceClimb?: boolean;
  proteinRangeLabel?: string;
  stimulusTag?: string;
  isTaper?: boolean;
  isImprovement?: boolean;
  locale?: Locale;
}): string {
  const {
    workout,
    struct,
    hasSameDayStrength,
    isHardOrLong,
    lowCadenceClimb,
    proteinRangeLabel,
    stimulusTag,
    isTaper,
    isImprovement,
    locale = 'zh',
  } = params;
  const isEn = locale === 'en';
  const durSec = workout.duration_seconds || 3600;

  if (stimulusTag === 'pre_race_openers') {
    return isEn
      ? 'Keep effort at 7/10 and avoid chasing extra watts; spin openers at 95–100 rpm and stop fresh. Carb-load with low fiber post-ride, check bike/tire pressure, and prioritize sleep.'
      : '全程保持 7 分松弛、绝不恋战追瓦，唤醒段拉高到 95–100rpm 轻快踩开即收；骑后做好高碳低纤补库、检查车辆装备与胎压并保证充足睡眠。';
  }

  if (stimulusTag === 'pre_race_flush') {
    return isEn
      ? 'Stay in conversational HR at 88–95 rpm with light gears to flush the legs. Pause lower-body strength within 72h of race day, hydrate with electrolytes, and increase carb intake.'
      : '严控心率在轻松交谈区，保持 88–95rpm 高踏频轻齿比排酸；赛前 72 小时内暂停下肢力量，多补水补电解质并稳步提高饮食碳水比例。';
  }

  if (hasSameDayStrength) {
    if (isHardOrLong) {
      return isEn
        ? 'Complete this ride first and leave 4+ hours before strength work. Refuel carbs and protein immediately post-ride, and leave 1–2 reps in reserve on leg exercises.'
        : '建议先骑完本课、隔 4 小时以上再练力量，骑后立刻补碳水与蛋白；力量下肢留 1–2 次余力不做到力竭。';
    }
    return isEn
      ? `Same-day strength: spin smoothly at 88–95 rpm without accumulating lactate, separate from lower-body lifting, and hit your protein target${
          proteinRangeLabel ? ` (${proteinRangeLabel} today)` : ''
        }.`
      : `今日与力量同日：骑行保持 88–95rpm 轻快踩踏不攒乳酸，与下肢力量错开时段并在练后补足蛋白${
          proteinRangeLabel ? `（今日目标 ${proteinRangeLabel}）` : ''
        }。`;
  }

  if (durSec >= 7200) {
    const carbRate = durSec >= 10800 ? '60–90g' : '45–60g';
    return isEn
      ? `Keep HR controlled for the first 20 min. Fuel ${carbRate} carbs + 500–700ml electrolytes per hour, and take carbs + protein within 30 min after finishing.`
      : `前 20 分钟压住心率克制起步，途中按每小时 ${carbRate} 碳水 + 500–700ml 电解质水定时补给，骑后 30 分钟内及时补碳水与蛋白促恢复。`;
  }

  if (lowCadenceClimb || (struct.dominantCadence && struct.dominantCadence <= 76)) {
    const cadLabel = struct.dominantCadence ? `~${struct.dominantCadence} rpm` : '68–74 rpm';
    return isEn
      ? `Hold ${cadLabel} seated with smooth circular pedaling and a steady core. Leave a half-notch in reserve on the first rep, and refuel carbs + protein post-ride.`
      : `主段刻意稳住 ${struct.dominantCadence ? `${struct.dominantCadence}rpm 左右` : '68–74rpm'} 坐姿圆周发力、核心收紧不晃上半身；第 1 组留半格余力稳住节奏，骑后立刻补碳水与蛋白。`;
  }

  if (struct.maxWorkPow >= 1.05) {
    return isEn
      ? 'Start well-fueled with a thorough warmup. Hold 90–100 rpm during intervals to protect late-rep watts, drop below 55% FTP between sets, and refuel promptly afterwards.'
      : '课前确保碳水充足并彻底热身开肺；间歇段维持 90–100rpm 高踏频咬住后半程瓦数，组间放轻至 55% FTP 以下排酸，骑后及时补碳水与蛋白。';
  }

  if (struct.maxWorkPow >= 0.76) {
    return isEn
      ? 'Pace the first 3 min of rep 1 conservatively. Hold 85–92 rpm and steady breathing through the final minute of each block, then replenish carbs + protein within 30 min post-ride.'
      : '第 1 组前 3 分钟微控瓦数别起步过猛，保持 85–92rpm 平顺呼吸把每组稳到最后 1 分钟；骑后 30 分钟内补碳水与蛋白加速糖原回填。';
  }

  if (isTaper) {
    return isEn
      ? `Respect the power cap (easy conversational effort) at 88–95 rpm to flush legs and bring peak freshness to ${isImprovement ? 'retest day' : 'race day'}.`
      : `全程守住功率上限不追瓦（体感能轻松完整交谈），保持 88–95rpm 轻快踏频促循环排酸，把满格新鲜度留给${isImprovement ? '复测日' : '比赛日'}。`;
  }

  return isEn
    ? 'Respect the power cap (easy conversational effort) at 88–95 rpm to flush legs and stay fresh for your next quality session.'
    : '全程守住功率上限不追瓦（体感能轻松完整交谈），保持 88–95rpm 轻快踏频促循环排酸，把满格状态留给下一节质量课。';
}

function isGenericOrEnglishDescription(desc: string | undefined): boolean {
  const s = (desc || '').trim();
  if (!s) return true;
  const cjkCount = (s.match(/[\u4e00-\u9fff]/g) || []).length;
  if (cjkCount < 8) return true;
  if (/由 CyclingHub (?:AI )?(?:教练|私教)按.*生成的原生 %FTP 课表/.test(s)) return true;
  if (/^按你(?:指定时长|需求|要求)(?:编排|定制)的 \d+ 分钟/.test(s) && !/\d+\s*W\b/.test(s)) return true;
  return false;
}

/**
 * Enriches every riding day in a TrainingPlan (both `day.purpose` and `day.workout.description`)
 * with human-understandable, block-accurate, week-over-week progressive Chinese coach notes.
 * Safe to run both inside `generateRacePlan` and post-hydration on the server.
 */
export function enrichPlanWithCoachNotes(
  plan: TrainingPlan,
  options?: {
    ftp?: number;
    audit?: TrainingAudit30d;
    coachMemory?: CoachMemoryProfile | null;
    locale?: Locale;
  }
): TrainingPlan {
  const loc: Locale = options?.locale ?? getCurrentLocale();
  const isEn = loc === 'en';
  const safeFtp = Math.max(80, Math.min(600, Math.round(Number(options?.ftp || plan.input.ftp) || 200)));
  const isWeeklyFree = plan.input.goalMode === 'weekly_free';
  const isImprovement = plan.input.goalMode === 'improvement';
  const gpx = !isImprovement && !isWeeklyFree ? plan.input.gpxProfile || null : null;
  const keyClimb: GpxClimbSegment | null =
    gpx && gpx.climbs && gpx.climbs.length > 0
      ? [...gpx.climbs].sort((a, b) => b.gainM - a.gainM)[0]
      : null;

  const strengthWeekdays = new Set<number>([
    ...(plan.input.strengthDays || []),
    ...(options?.coachMemory?.strengthDays || []),
  ]);
  const combinedNotes = [plan.input.coachNotes, options?.coachMemory?.customNotes].filter(Boolean).join(' ');
  const explicitCycleTag = extractExplicitCycleWindowTag(combinedNotes, loc);
  const limiterShort = options?.audit?.abilityProfile?.limiter.shortLabel || null;

  // Track each week's role shortTags (e.g. "quality_1", "quality_2", "long") for week-over-week progression notes
  const weekRoleTags = new Map<string, { shortTag: string; category: string }>();
  const weekQualityCounter = new Map<number, number>();

  const nextDays = plan.days.map((day, idx) => {
    if (!day.workout || day.dayType === 'rest' || day.stimulusTag === 'race_day') {
      return day;
    }

    const planDayNum = idx + 1;
    const phaseLabel = isEn
      ? isImprovement
        ? IMPROVEMENT_PHASE_EN[day.phase] || PHASE_EN[day.phase]
        : PHASE_EN[day.phase]
      : isImprovement
        ? IMPROVEMENT_PHASE_ZH[day.phase] || PHASE_ZH[day.phase]
        : PHASE_ZH[day.phase];
    const isPreRaceProtected =
      day.stimulusTag === 'pre_race_openers' || day.stimulusTag === 'pre_race_flush';
    const hasSameDayStrength = !isPreRaceProtected && strengthWeekdays.has(day.weekday);
    const struct = analyzeWorkoutStructureForNote(day.workout, safeFtp, loc);

    let roleKey = 'easy';
    let roleLabel = isEn ? 'Aerobic Recovery Link' : '有氧恢复衔接';
    if (day.stimulusTag === 'milestone_retest') {
      roleKey = 'retest';
      roleLabel = isEn ? 'Phase Retest' : '阶段能力复测';
    } else if (day.stimulusTag === 'pre_race_openers') {
      roleKey = 'pre_race_openers';
      roleLabel = isEn
        ? isImprovement
          ? 'Pre-Retest Openers'
          : 'Pre-Race Openers'
        : isImprovement
          ? '复测前开腿激活'
          : '赛前开腿激活';
    } else if (day.stimulusTag === 'pre_race_flush') {
      roleKey = 'easy';
      roleLabel = isEn
        ? isImprovement
          ? 'Pre-Retest Easy Flush'
          : 'Pre-Race Easy Flush'
        : isImprovement
          ? '复测前轻踩排酸'
          : '赛前轻踩排酸';
    } else if (day.stimulusTag === 'gpx_route_sim') {
      roleKey = day.dayType === 'long' ? 'long' : 'quality_1';
      roleLabel = isEn ? 'GPX 1:1 Route Simulation' : `GPX 1:1 全程模拟`;
    } else if (day.stimulusTag.startsWith('weekday_override_') || day.stimulusTag.startsWith('weekday_rule_')) {
      roleKey = `weekday_anchor_${day.weekday}`;
      roleLabel = isEn
        ? day.dayType === 'long'
          ? 'Anchored Long Ride'
          : day.dayType === 'quality'
            ? 'Anchored Key Session'
            : 'Anchored Aerobic Ride'
        : day.dayType === 'long'
          ? '固定长骑主课'
          : day.dayType === 'quality'
            ? '固定专项主课'
            : '固定有氧课';
    } else if (day.stimulusTag === 'back_to_back_endurance') {
      roleKey = 'long';
      roleLabel = isEn ? 'Back-to-Back Day 2 Endurance' : '背靠背次日续航';
    } else if (day.stimulusTag === 'crit_weekend') {
      roleKey = 'long';
      roleLabel = isEn ? 'Weekend Crit Specialty' : '周末绕圈专项拉练';
    } else if (day.dayType === 'long' || day.stimulusTag === 'long_endurance' || day.stimulusTag === 'weekend_hard') {
      roleKey = 'long';
      roleLabel = isEn
        ? day.stimulusTag === 'weekend_hard'
          ? 'Weekend Hard Long Ride'
          : 'Weekend Key Long Ride'
        : day.stimulusTag === 'weekend_hard'
          ? '周末长距质量拉练'
          : '周末核心长骑';
    } else if (day.dayType === 'quality') {
      const qNum = (weekQualityCounter.get(day.weekIndex) || 0) + 1;
      weekQualityCounter.set(day.weekIndex, qNum);
      roleKey = `quality_${qNum}`;
      roleLabel = isEn ? `Key Session #${qNum}` : `本周质量课 #${qNum}`;
    } else if (day.stimulusTag === 'post_hard_recovery') {
      roleLabel = isEn ? 'Post-Hard Recovery Spin' : '高负荷次日主动排酸';
    } else if (day.stimulusTag === 'pre_long_primer') {
      roleLabel = isEn ? 'Pre-Long-Ride Primer' : '长骑前日轻踩激活';
    }

    if (roleKey !== 'easy') {
      weekRoleTags.set(`${day.weekIndex}:${roleKey}`, {
        shortTag: struct.shortTag,
        category: day.workout.category,
      });
    }

    const weekdayZhName = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'][day.weekday] || '';
    const weekdayEnName = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][day.weekday] || '';
    const cycleBracket = isEn
      ? explicitCycleTag
        ? ` (${explicitCycleTag} · Week ${day.weekIndex} ${phaseLabel})`
        : ` (Week ${day.weekIndex} · ${phaseLabel})`
      : explicitCycleTag
        ? `（${explicitCycleTag} · 第 ${day.weekIndex} 周${phaseLabel}）`
        : `（第 ${day.weekIndex} 周 · ${phaseLabel}）`;
    const header = isEn
      ? isWeeklyFree
        ? `Weekly Schedule · ${weekdayEnName}${explicitCycleTag ? ` (${explicitCycleTag})` : ''} | ${roleLabel}${
            hasSameDayStrength ? ' + Same-Day Strength' : ''
          }. `
        : `Day ${planDayNum}${cycleBracket} | ${roleLabel}${
            hasSameDayStrength ? ' + Same-Day Strength' : ''
          }. `
      : isWeeklyFree
        ? `本周自由排课 · ${weekdayZhName}${explicitCycleTag ? `（${explicitCycleTag}）` : ''}｜${roleLabel}${
            hasSameDayStrength ? ' + 力量同日' : ''
          }。`
        : `周期第 ${planDayNum} 天${cycleBracket}｜${roleLabel}${
            hasSameDayStrength ? ' + 力量同日' : ''
          }。`;

    const isDeloadWeek =
      plan.totalWeeks >= 6 && day.weekIndex >= 4 && day.weekIndex % 4 === 0 && day.phase !== 'Taper';
    const prevPeer =
      day.weekIndex >= 2 && roleKey !== 'easy'
        ? weekRoleTags.get(`${day.weekIndex - 1}:${roleKey}`) ||
          (roleKey === 'quality_2' ? weekRoleTags.get(`${day.weekIndex - 1}:quality_1`) : undefined)
        : undefined;

    // Preserve explicit single-date user-revision / bespoke AI focus note context when present
    // (recurring weekday_override_ / weekday_rule_ days use prevPeer progression across Weeks 2..N!)
    const isSingleDateRevised =
      day.stimulusTag.startsWith('revised_') ||
      day.stimulusTag.startsWith('ai_custom_') ||
      day.stimulusTag.startsWith('quick_');

    const existingRevisedPrefix = (() => {
      if (!isSingleDateRevised || !day.purpose) return '';
      if (!day.purpose.startsWith('周期第 ') && !day.purpose.startsWith('Day ')) {
        return day.purpose.split(/[。.]/)[0].replace(/[。；.]+$/, '').trim();
      }
      const secondPart = day.purpose.split('。')[1] || '';
      return secondPart.includes('；主课执行 ') ? secondPart.split('；主课执行 ')[0].trim() : '';
    })();

    let middleSentence: string;
    if (isEn) {
      if (day.stimulusTag === 'milestone_retest') {
        middleSentence = `Two-anchor 5m VO2max + 20m Threshold test (current FTP ${safeFtp} W) to validate gains and refresh your 6D Power Radar. `;
      } else if (day.stimulusTag === 'pre_race_openers') {
        middleSentence = `Final ${isImprovement ? 'pre-retest' : 'pre-race'} openers under 40 min: ${struct.mainSetText}. Brief high-cadence efforts maintain neuromuscular tension without depleting glycogen. `;
      } else if (day.stimulusTag === 'pre_race_flush') {
        middleSentence = `Within the final 72h taper window: ${struct.mainSetText} to flush legs and promote circulation without adding fatigue. `;
      } else if (day.stimulusTag === 'gpx_route_sim' && gpx) {
        middleSentence = `Modeled on "${gpx.routeName}" (${gpx.distanceKm}km / ↗${gpx.elevationGainM}m): ${struct.mainSetText} — ${struct.benefitClause}. `;
      } else if (existingRevisedPrefix) {
        middleSentence = `${existingRevisedPrefix}; main set: ${struct.mainSetText} — ${struct.benefitClause}. `;
      } else if (prevPeer) {
        if (day.phase === 'Taper') {
          middleSentence = `Tapering down from last week's ${prevPeer.shortTag} to ${struct.mainSetText} to shed deep fatigue while keeping legs sharp. `;
        } else if (isDeloadWeek) {
          middleSentence = `Recovery/deload week: stepping back from last week's ${prevPeer.shortTag} to ${struct.mainSetText} to absorb prior training load. `;
        } else {
          const verb = prevPeer.category === day.workout.category ? 'progressing to' : 'rotating to';
          const gpxHook =
            day.stimulusTag === 'gpx_key_climb' && keyClimb
              ? ` (targeting km ${keyClimb.startKm} climb: ${keyClimb.lengthKm}km @ ${keyClimb.avgGradePct}%)`
              : '';
          middleSentence = `From last week's ${prevPeer.shortTag}, ${verb} ${struct.mainSetText}${gpxHook} — ${struct.benefitClause}. `;
        }
      } else if (day.stimulusTag === 'back_to_back_endurance') {
        middleSentence = `Day 2 of a back-to-back load block: hold ${struct.mainSetText} under pre-fatigue with steady hourly carbs to build multi-day durability (rest tomorrow). `;
      } else if (day.stimulusTag === 'crit_weekend') {
        middleSentence = `Tailored for criterium surges: ${struct.mainSetText} targeting repeated corner accelerations and sprint repeatability. `;
      } else if (day.stimulusTag === 'post_hard_recovery') {
        middleSentence = `Follow-up recovery after yesterday's key load: ${struct.mainSetText} — ${struct.benefitClause}. `;
      } else if (day.stimulusTag === 'pre_long_primer') {
        middleSentence = `Light primer ahead of tomorrow's long ride: ${struct.mainSetText} to wake the legs while preserving glycogen. `;
      } else if (day.stimulusTag === 'gpx_key_climb' && keyClimb) {
        middleSentence = `Targeting km ${keyClimb.startKm} key climb (${keyClimb.lengthKm}km @ ${keyClimb.avgGradePct}%, ~${keyClimb.estMinutes}m): ${struct.mainSetText} — ${struct.benefitClause}. `;
      } else if (day.stimulusTag === 'gpx_punch_hills' && gpx) {
        middleSentence = `Built for rolling/punchy terrain surges: ${struct.mainSetText} — ${struct.benefitClause}. `;
      } else if (day.dayType === 'easy') {
        middleSentence =
          day.phase === 'Taper'
            ? `Easy taper spin: ${struct.mainSetText} to keep blood flowing and top off glycogen for ${isImprovement ? 'retest day' : 'race day'}. `
            : `Between quality days: ${struct.mainSetText} — ${struct.benefitClause}. `;
      } else if (limiterShort && (isImprovement || day.phase === 'Capacity')) {
        middleSentence = `Targeting your 90-day limiter (${limiterShort}): ${struct.mainSetText} — ${struct.benefitClause}. `;
      } else {
        middleSentence = `Main set: ${struct.mainSetText} — ${struct.benefitClause}. `;
      }
    } else if (day.stimulusTag === 'milestone_retest') {
      middleSentence = `通过 5 分钟高摄氧 + 20 分钟阈值连续稳态双锚点测试（当前参考 FTP ${safeFtp} W），验收本周期训练增益并刷新六维能力雷达。`;
    } else if (day.stimulusTag === 'pre_race_openers') {
      middleSentence = `进入${isImprovement ? '复测' : '比赛'}前最后开腿窗口，严控 40 分钟以内完成 ${struct.mainSetText}，通过极短高踏频唤醒维持神经募集与腿部张力，不消耗肌糖原储备。`;
    } else if (day.stimulusTag === 'pre_race_flush') {
      middleSentence = `进入${isImprovement ? '复测' : '比赛'}前最后 72 小时减量保护，仅安排 ${struct.mainSetText} 轻快排酸促循环，严禁拉高强度透支体能。`;
    } else if (day.stimulusTag === 'gpx_route_sim' && gpx) {
      middleSentence = `对标「${gpx.routeName}」${gpx.distanceKm}km / ↗${gpx.elevationGainM}m 完整路书执行 ${struct.mainSetText}，${struct.benefitClause}。`;
    } else if (existingRevisedPrefix) {
      middleSentence = `${existingRevisedPrefix}；主课执行 ${struct.mainSetText}，${struct.benefitClause}。`;
    } else if (prevPeer) {
      if (day.phase === 'Taper') {
        middleSentence = `由上周 ${prevPeer.shortTag} 主动减量至 ${struct.mainSetText}，卸除累积深层疲劳同时保持赛前踩踏状态。`;
      } else if (isDeloadWeek) {
        middleSentence = `本周为阶段减载吸收周，由上周 ${prevPeer.shortTag} 适度回撤至 ${struct.mainSetText}，消化前期刺激促超量恢复。`;
      } else {
        const verb = prevPeer.category === day.workout.category ? '进阶为' : '轮换推进至';
        const gpxHook =
          day.stimulusTag === 'gpx_key_climb' && keyClimb
            ? `（对标路书 km ${keyClimb.startKm} 决胜坡 ${keyClimb.lengthKm}km @ ${keyClimb.avgGradePct}%）`
            : '';
        middleSentence = `由上周 ${prevPeer.shortTag} ${verb} ${struct.mainSetText}${gpxHook}，${struct.benefitClause}。`;
      }
    } else if (day.stimulusTag === 'back_to_back_endurance') {
      middleSentence = `背靠背负荷块次日，在半疲劳态下以 ${struct.mainSetText} 稳住有氧节奏与每小时补碳，专练多日/长程抗衰减（次日务必留出恢复窗口）。`;
    } else if (day.stimulusTag === 'crit_weekend') {
      middleSentence = `契合绕圈赛高频拉扯特性，执行 ${struct.mainSetText}，聚焦出弯反复提速与末端冲刺耐力而不盲目堆长慢骑。`;
    } else if (day.stimulusTag === 'post_hard_recovery') {
      middleSentence = `承接前一日高负荷/长距离主课联动安排 ${struct.mainSetText}，${struct.benefitClause}。`;
    } else if (day.stimulusTag === 'pre_long_primer') {
      middleSentence = `配合次日长距离主课联动安排 ${struct.mainSetText}，激活身体状态同时保留糖原储备不透支。`;
    } else if (day.stimulusTag === 'gpx_key_climb' && keyClimb) {
      middleSentence = `对标路书 km ${keyClimb.startKm} 决胜坡（${keyClimb.lengthKm}km @ ${keyClimb.avgGradePct}%，预计约 ${keyClimb.estMinutes}m），主课安排 ${struct.mainSetText}，${struct.benefitClause}。`;
    } else if (day.stimulusTag === 'gpx_punch_hills' && gpx) {
      middleSentence = `针对路书多段陡坡起伏拉扯需求，主课安排 ${struct.mainSetText}，${struct.benefitClause}。`;
    } else if (day.dayType === 'easy') {
      middleSentence =
        day.phase === 'Taper'
          ? `减量保锋期内轻快执行 ${struct.mainSetText}，严控时长与心率促循环排酸，为${isImprovement ? '复测日' : '比赛日'}蓄积糖原与新鲜度。`
          : `穿插在质量课之间执行 ${struct.mainSetText}，${struct.benefitClause}。`;
    } else if (limiterShort && (isImprovement || day.phase === 'Capacity')) {
      middleSentence = `围绕近 90 天短板「${limiterShort}」切入 ${struct.mainSetText}，${struct.benefitClause}。`;
    } else {
      middleSentence = `主课安排 ${struct.mainSetText}，${struct.benefitClause}。`;
    }

    const executionSentence = buildActionableExecutionSentence({
      workout: day.workout,
      struct,
      hasSameDayStrength,
      isHardOrLong: day.dayType === 'quality' || day.dayType === 'long',
      lowCadenceClimb: Boolean(gpx?.lowCadenceTorqueNeeded && day.stimulusTag === 'gpx_key_climb'),
      proteinRangeLabel: `${day.nutrition.proteinLowG}–${day.nutrition.proteinHighG}g`,
      stimulusTag: day.stimulusTag,
      isTaper: day.phase === 'Taper',
      isImprovement,
      locale: loc,
    });

    const fullCoachNote = `${header}${middleSentence}${executionSentence}`;

    // If an AI bespoke workout already wrote a rich, concrete coach note containing Watts & execution advice, keep it; otherwise attach our structured coach note
    const keepBespokeDesc =
      day.workout.source === 'CyclingHub AI' &&
      day.stimulusTag.startsWith('ai_custom_') &&
      (isEn
        ? !/[\u4e00-\u9fff]/.test(day.workout.description || '') && /\d+\s*W\b/.test(day.workout.description || '') && (day.workout.description || '').length >= 65
        : !isGenericOrEnglishDescription(day.workout.description) &&
          /\d+\s*W\b/.test(day.workout.description) &&
          day.workout.description.length >= 65);

    // Guard against legacy or LLM-authored custom workouts whose title claims a duration/power
    // that contradicts their actual compiled blocks (e.g. title says "120m" or "3×8m @110%" while blocks are 28m / 3×4m @92%).
    // Only checks LLM bespoke workouts (never false-triggers on deterministic multi-segment titles like "30m 预消耗 + 2×20m").
    let reconciledTitle = day.title;
    let reconciledWorkoutName = day.workout.name;
    const isLlmCustomWorkout =
      day.workout.source === 'CyclingHub AI' &&
      (day.workout.id.startsWith('ai_custom') ||
        day.workout.id.startsWith('ai_rev_') ||
        day.workout.id.startsWith('ai_rule_') ||
        day.stimulusTag.startsWith('ai_custom_'));
    if (isLlmCustomWorkout && day.workout.blocks?.length > 0) {
      const actualMin = Math.round((day.workout.duration_seconds || 0) / 60);
      const actualMaxPct = Math.round(struct.maxWorkPow * 100);
      const actualNpPct = Math.round((day.workout.normalized_power_pct || 0.65) * 100);
      const hasCompoundPlus = /\+/.test(reconciledTitle);
      const strippedInt = reconciledTitle
        .replace(/\d+\s*[×xX*]\s*\d+(?:\.\d+)?\s*(?:m|min|分钟|s|秒)/gi, '')
        .replace(/\d{1,3}\s*(?:m|min|分钟)\s*(?:预消耗|Z[123]|热身|主课|有氧)/gi, '');
      const durM = !hasCompoundPlus ? strippedInt.match(/(?:^|[^\d])(\d{2,3})\s*(?:m|min|分钟)(?!\w)/i) : null;
      const pctM = reconciledTitle.match(/@\s*(\d{2,3})(?:\s*[–—-]\s*(\d{2,3}))?\s*%/);
      const intM = reconciledTitle.match(/(\d+)\s*[×xX*]\s*(\d+(?:\.\d+)?)\s*(m|min|分钟)/i);
      const durConflict =
        Boolean(durM) &&
        Math.abs(Number(durM![1]) - actualMin) >= Math.max(10, actualMin * 0.25);
      const pctConflict =
        Boolean(pctM) &&
        Math.min(
          Math.abs(((Number(pctM![1]) + Number(pctM![2] || pctM![1])) / 2) - actualMaxPct),
          Math.abs(((Number(pctM![1]) + Number(pctM![2] || pctM![1])) / 2) - actualNpPct)
        ) >= 12;
      const intWorkClaim = intM ? Number(intM[1]) * Number(intM[2]) : 0;
      const actualWorkMin = Math.round(struct.z3Min + struct.z4Min + struct.z5PlusMin);
      const intConflict =
        Boolean(intM) &&
        (intWorkClaim > actualMin || (actualWorkMin > 0 && Math.abs(intWorkClaim - actualWorkMin) >= Math.max(6, intWorkClaim * 0.3)));
      if (durConflict || pctConflict || intConflict) {
        const prefix = reconciledTitle
          .split(/[｜|·]/)[0]
          .replace(/\d+\s*[×xX*]\s*\d+(?:\.\d+)?\s*(?:m|min|分钟|s|秒)/gi, '')
          .replace(/@\s*\d{2,3}(?:\s*[–—-]\s*\d{2,3})?\s*%/g, '')
          .replace(/\(\s*\d+\s*W\s*\)/gi, '')
          .replace(/\d{2,3}\s*(?:m|min|分钟)/gi, '')
          .trim();
        const safePrefix = prefix.length >= 2 ? prefix : isEn ? 'Custom' : '专属定制课';
        const durLabel =
          actualMin >= 90 && actualMin % 30 === 0
            ? `${(actualMin / 60).toFixed(actualMin % 60 === 0 ? 0 : 1)}h`
            : `${actualMin}m`;
        const cadSuffix = struct.dominantCadence ? ` · ${struct.dominantCadence}rpm` : '';
        reconciledTitle = `${safePrefix}｜${struct.shortTag} (${durLabel}${cadSuffix})`.slice(0, 52);
        reconciledWorkoutName = reconciledTitle;
      }
    }

    const nextWorkout: Workout = {
      ...day.workout,
      name: reconciledWorkoutName,
      description: keepBespokeDesc ? day.workout.description : fullCoachNote,
      hasCoachNote: true,
    };

    return {
      ...day,
      title: reconciledTitle,
      purpose: fullCoachNote,
      workout: nextWorkout,
    };
  });

  return {
    ...plan,
    days: nextDays,
  };
}

/**
 * Attaches clear, block-accurate Chinese coach notes to GPX Specialty Recommended Workouts
 * so opening any card in WorkoutModal shows exact %FTP + Watts, zone time, and execution tips.
 */
export function enrichGpxRecsWithCoachNotes(
  recs: GpxSpecialtyRecommendation[],
  params: {
    gpx: GpxRouteProfile;
    ftp: number;
    coachMemory?: CoachMemoryProfile | null;
    locale?: Locale;
  }
): GpxSpecialtyRecommendation[] {
  const loc: Locale = params.locale ?? getCurrentLocale();
  const isEn = loc === 'en';
  const safeFtp = Math.max(80, Math.min(600, Math.round(Number(params.ftp) || 200)));
  return recs.map((rec) => {
    const struct = analyzeWorkoutStructureForNote(rec.workout, safeFtp, loc);
    const header = isEn
      ? `GPX Course Specialty | ${rec.badge}${rec.targetClimbLabel ? ` (${rec.targetClimbLabel})` : ''}. `
      : `GPX 赛道专项｜${rec.badge}${rec.targetClimbLabel ? `（${rec.targetClimbLabel}）` : ''}。`;
    const middle = isEn
      ? rec.isGpxSimulation
        ? `Modeled on "${params.gpx.routeName}" (${params.gpx.distanceKm}km / ↗${params.gpx.elevationGainM}m): ${struct.mainSetText} — ${struct.benefitClause}. `
        : `${rec.reason.replace(/[。；.]+$/, '')}; main set: ${struct.mainSetText} — ${struct.benefitClause}. `
      : rec.isGpxSimulation
        ? `按「${params.gpx.routeName}」${params.gpx.distanceKm}km / ↗${params.gpx.elevationGainM}m 完整路书执行 ${struct.mainSetText}，${struct.benefitClause}。`
        : `${rec.reason.replace(/[。；.]+$/, '')}；本课主段为 ${struct.mainSetText}，${struct.benefitClause}。`;
    const execution = buildActionableExecutionSentence({
      workout: rec.workout,
      struct,
      hasSameDayStrength: false,
      isHardOrLong: rec.workout.normalized_power_pct >= 0.75 || rec.workout.duration_seconds >= 5400,
      lowCadenceClimb: Boolean(params.gpx.lowCadenceTorqueNeeded && rec.id === 'rec_gpx_primary'),
      locale: loc,
    });

    return {
      ...rec,
      workout: {
        ...rec.workout,
        description: `${header}${middle}${execution}`,
        hasCoachNote: true,
      },
    };
  });
}

/**
 * Attaches clear, block-accurate Chinese/English coach notes to Today AI Coach recommended workouts.
 */
export function enrichTodayCoachWithNotes(
  rec: TodayCoachRecommendation,
  params: {
    ftp: number;
    weekday?: number;
    coachMemory?: CoachMemoryProfile | null;
    locale?: Locale;
  }
): TodayCoachRecommendation {
  const loc: Locale = params.locale ?? getCurrentLocale();
  const isEn = loc === 'en';
  const safeFtp = Math.max(80, Math.min(600, Math.round(Number(params.ftp) || 200)));
  const hasSameDayStrength = Boolean(
    params.weekday && (params.coachMemory?.strengthDays || []).includes(params.weekday)
  );
  return {
    ...rec,
    recommendedWorkouts: rec.recommendedWorkouts.map((w) => {
      const struct = analyzeWorkoutStructureForNote(w, safeFtp, loc);
      const header = isEn
        ? `Today's Coach | ${rec.readinessLabel} (RPE ${rec.difficultyScore}/10)${
            hasSameDayStrength ? ' + Same-Day Strength' : ''
          }. `
        : `今日私教｜${rec.readinessLabel}（体感难度 ${rec.difficultyScore}/10）${
            hasSameDayStrength ? ' + 力量同日' : ''
          }。`;
      const middle = isEn
        ? `Matched to your readiness today: ${struct.mainSetText} — ${struct.benefitClause}. `
        : `结合你今日状态匹配 ${struct.mainSetText}，${struct.benefitClause}。`;
      const execution = buildActionableExecutionSentence({
        workout: w,
        struct,
        hasSameDayStrength,
        isHardOrLong: rec.readinessLevel !== 'recover' && struct.maxWorkPow >= 0.76,
        locale: loc,
      });
      return {
        ...w,
        description: `${header}${middle}${execution}`,
        hasCoachNote: true,
      };
    }),
  };
}

/**
 * Attaches clear Chinese/English coach notes to client-side Dashboard personalized prescription candidates.
 */
export function enrichPersonalizedCandidatesWithNotes(
  candidates: Workout[],
  params: {
    ftp: number;
    focusBadge: string;
    isTomorrow: boolean;
    isStrengthDay: boolean;
    locale?: Locale;
  }
): Workout[] {
  const loc: Locale = params.locale ?? getCurrentLocale();
  const isEn = loc === 'en';
  const safeFtp = Math.max(80, Math.min(600, Math.round(Number(params.ftp) || 200)));
  return candidates.map((w) => {
    const struct = analyzeWorkoutStructureForNote(w, safeFtp, loc);
    const header = isEn
      ? `${params.isTomorrow ? "Tomorrow's" : "Today's"} Prescription | ${params.focusBadge}${
          params.isStrengthDay ? ' + Same-Day Strength' : ''
        }. `
      : `${params.isTomorrow ? '明日' : '今日'}私教处方｜${params.focusBadge}${
          params.isStrengthDay ? ' + 力量同日' : ''
        }。`;
    const middle = isEn
      ? `Main set: ${struct.mainSetText} — ${struct.benefitClause}. `
      : `主课安排 ${struct.mainSetText}，${struct.benefitClause}。`;
    const execution = buildActionableExecutionSentence({
      workout: w,
      struct,
      hasSameDayStrength: params.isStrengthDay,
      isHardOrLong: struct.maxWorkPow >= 0.76 || w.duration_seconds >= 5400,
      locale: loc,
    });
    return {
      ...w,
      description: `${header}${middle}${execution}`,
      hasCoachNote: true,
    };
  });
}
