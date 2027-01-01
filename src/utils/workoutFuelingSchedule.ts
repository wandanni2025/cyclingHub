/**
 * Pure block-aware multi-gel schedule & recovery-valley timing engine.
 * Zero React & zero Node imports so both browser (0ms first frame) and BFF LLM plugin
 * share the exact same compression, valley-snapping, caffeine guard, and fallback logic.
 */
import type {
  CoachBrainState,
  CoachMemoryProfile,
  CustomFuelProduct,
  NutritionGoal,
  Workout,
  WorkoutFuelingDietaryConstraints,
  WorkoutFuelingPackItem,
  WorkoutFuelingPlan,
  WorkoutFuelingTimelineStep,
} from '../types.ts';
import { expandBlocks, getBlockPower } from '../types.ts';
import { calculateOnBikeFueling } from './onBikeFueling.ts';
import {
  getDefaultFuelPantry,
  getStandardDefaultMixPool,
  MAX_SAFE_CAFFEINE_MG,
  sanitizeFuelPantry,
} from './fuelPantryStorage.ts';
import { getFuelUnitLabel, planMultiGelMix } from './multiGelPlanner.ts';

export type WorkoutFuelingSegmentRole = 'warmup' | 'interval' | 'steady' | 'valley' | 'cooldown';

export interface WorkoutSegmentSummary {
  index: number;
  startSec: number;
  endSec: number;
  startMin: number;
  endMin: number;
  powerPct: number; // average %FTP (e.g. 0.95)
  powerLowPct: number;
  powerHighPct: number;
  role: WorkoutFuelingSegmentRole;
  intervalNum?: number; // 1-based index among hard intervals
  afterIntervalNum?: number; // 1-based index of preceding hard interval (for valleys)
  labelZh: string;
  labelEn: string;
}

export interface AnalyzedWorkoutStructure {
  durationSec: number;
  durationMin: number;
  ifPct: number;
  segments: WorkoutSegmentSummary[];
  compressedTimelineZh: string;
  compressedTimelineEn: string;
  blocksSignature: string;
  hardIntervals: WorkoutSegmentSummary[];
  recoveryValleys: WorkoutSegmentSummary[];
  isPureLowIntensityAerobic: boolean;
  isHardSession: boolean;
}

export type FuelingWorkoutInput = Pick<
  Workout,
  'id' | 'name' | 'category' | 'duration_seconds' | 'normalized_power_pct'
> & {
  blocks?: Workout['blocks'];
};

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

function fmtMinRange(startSec: number, endSec: number): string {
  const s = Math.round(startSec / 60);
  const e = Math.round(endSec / 60);
  return `${s}-${Math.max(s, e)}m`;
}

function fmtPct(pct: number): string {
  return `${Math.round(pct * 100)}%`;
}

function getBlockPowerRange(b: Workout['blocks'][number]): {
  avg: number;
  low: number;
  high: number;
} {
  const avg = getBlockPower(b);
  const isRamp = b.type === 'Warmup' || b.type === 'Cooldown' || b.type === 'Ramp';
  if (isRamp && (b.powerLow !== undefined || b.powerHigh !== undefined)) {
    const low = b.powerLow ?? b.powerHigh ?? avg;
    const high = b.powerHigh ?? b.powerLow ?? avg;
    return { avg, low: Math.min(low, high), high: Math.max(low, high) };
  }
  return { avg, low: avg, high: avg };
}

/**
 * Expands workout blocks and compresses them into clean, human-readable physiological phases:
 * warmup, hard intervals (>=85% FTP), Z1/Z2 recovery valleys (<80% FTP), steady aerobic/tempo, cooldown.
 */
export function analyzeWorkoutStructure(workout: FuelingWorkoutInput): AnalyzedWorkoutStructure {
  const durationSec = Math.max(0, Number(workout.duration_seconds) || 0);
  const durationMin = Math.round(durationSec / 60);
  const ifPct = Math.max(0.3, Math.min(1.5, Number(workout.normalized_power_pct) || 0.65));
  const cat = String(workout.category || '').toLowerCase();

  const expanded = Array.isArray(workout.blocks) ? expandBlocks(workout.blocks) : [];
  type RawSeg = {
    startSec: number;
    endSec: number;
    avg: number;
    low: number;
    high: number;
    rawType: string;
  };
  const rawSegs: RawSeg[] = [];
  let cursor = 0;

  for (const b of expanded) {
    const dur = Math.max(0, Number(b.duration) || 0);
    if (dur <= 0) continue;
    const pr = getBlockPowerRange(b);
    const prev = rawSegs[rawSegs.length - 1];
    // Merge adjacent steady blocks with nearly identical intensity (<= 5% diff) to keep LLM context compact
    const bothHard = prev && prev.avg >= 0.85 && pr.avg >= 0.85;
    const bothEasy = prev && prev.avg < 0.78 && pr.avg < 0.78;
    const closePower = prev && Math.abs(prev.avg - pr.avg) <= 0.06;
    if (
      prev &&
      (prev.rawType === 'SteadyState' || prev.rawType === 'FreeRide') &&
      (b.type === 'SteadyState' || b.type === 'FreeRide') &&
      closePower &&
      (bothHard || bothEasy || Math.abs(prev.avg - pr.avg) <= 0.04)
    ) {
      const prevDur = prev.endSec - prev.startSec;
      const totDur = prevDur + dur;
      prev.avg = (prev.avg * prevDur + pr.avg * dur) / totDur;
      prev.low = Math.min(prev.low, pr.low);
      prev.high = Math.max(prev.high, pr.high);
      prev.endSec += dur;
    } else if (
      prev &&
      prev.avg >= 0.85 &&
      pr.avg >= 0.85 &&
      dur <= 90 &&
      prev.endSec - prev.startSec <= 180
    ) {
      // Collapse micro-surges inside an over-under / VO2 cluster only if tiny and both high
      const prevDur = prev.endSec - prev.startSec;
      const totDur = prevDur + dur;
      prev.avg = (prev.avg * prevDur + pr.avg * dur) / totDur;
      prev.low = Math.min(prev.low, pr.low);
      prev.high = Math.max(prev.high, pr.high);
      prev.endSec += dur;
    } else {
      rawSegs.push({
        startSec: cursor,
        endSec: cursor + dur,
        avg: pr.avg,
        low: pr.low,
        high: pr.high,
        rawType: b.type,
      });
    }
    cursor += dur;
  }

  // If rawSegs is still long (> 26), greedily merge shortest consecutive easy/steady pairs so prompts stay lean
  while (rawSegs.length > 26) {
    let bestIdx = -1;
    let bestSpan = Infinity;
    for (let i = 0; i < rawSegs.length - 1; i++) {
      const a = rawSegs[i];
      const b = rawSegs[i + 1];
      const diff = Math.abs(a.avg - b.avg);
      if (diff <= 0.14) {
        const span = b.endSec - a.startSec;
        if (span < bestSpan) {
          bestSpan = span;
          bestIdx = i;
        }
      }
    }
    if (bestIdx < 0) break;
    const a = rawSegs[bestIdx];
    const b = rawSegs[bestIdx + 1];
    const dA = a.endSec - a.startSec;
    const dB = b.endSec - b.startSec;
    rawSegs.splice(bestIdx, 2, {
      startSec: a.startSec,
      endSec: b.endSec,
      avg: (a.avg * dA + b.avg * dB) / (dA + dB),
      low: Math.min(a.low, b.low),
      high: Math.max(a.high, b.high),
      rawType: a.rawType,
    });
  }

  const totalSec = cursor > 0 ? cursor : durationSec;
  let intervalCounter = 0;
  let lastHardIntervalNum = 0;

  const segments: WorkoutSegmentSummary[] = rawSegs.map((s, idx) => {
    const isFirstWarm =
      idx === 0 && (s.rawType === 'Warmup' || (rawSegs.length > 1 && s.avg < 0.78 && s.endSec <= totalSec * 0.4));
    const isLastCool =
      idx === rawSegs.length - 1 &&
      rawSegs.length > 1 &&
      (s.rawType === 'Cooldown' || (s.avg < 0.72 && s.startSec >= totalSec * 0.65));
    const isHard = s.avg >= 0.85 && s.endSec - s.startSec >= 30;
    const isEasyValley = !isFirstWarm && !isLastCool && s.avg < 0.8;

    let role: WorkoutFuelingSegmentRole = 'steady';
    let intervalNum: number | undefined;
    let afterIntervalNum: number | undefined;
    let labelZh = '稳态段';
    let labelEn = 'Steady';

    if (isFirstWarm) {
      role = 'warmup';
      labelZh = '热身';
      labelEn = 'Warmup';
    } else if (isLastCool) {
      role = 'cooldown';
      labelZh = '冷身';
      labelEn = 'Cooldown';
    } else if (isHard) {
      intervalCounter += 1;
      intervalNum = intervalCounter;
      lastHardIntervalNum = intervalCounter;
      role = 'interval';
      if (s.avg >= 1.15) {
        labelZh = `无氧/冲刺#${intervalCounter}`;
        labelEn = `Anaerobic/Sprint #${intervalCounter}`;
      } else if (s.avg >= 1.03) {
        labelZh = `VO2max 间歇#${intervalCounter}`;
        labelEn = `VO2max #${intervalCounter}`;
      } else if (s.avg >= 0.91) {
        labelZh = `主间歇#${intervalCounter}`;
        labelEn = `Threshold #${intervalCounter}`;
      } else {
        labelZh = `甜区间歇#${intervalCounter}`;
        labelEn = `Sweet Spot #${intervalCounter}`;
      }
    } else if (isEasyValley) {
      role = 'valley';
      if (lastHardIntervalNum > 0) {
        afterIntervalNum = lastHardIntervalNum;
        labelZh = `恢复谷(第${lastHardIntervalNum}组后)`;
        labelEn = `Recovery (after #${lastHardIntervalNum})`;
      } else {
        labelZh = '低强度衔接';
        labelEn = 'Easy transition';
      }
    } else {
      role = 'steady';
      labelZh = s.avg >= 0.76 ? '节奏巡航' : '有氧耐力';
      labelEn = s.avg >= 0.76 ? 'Tempo' : 'Endurance';
    }

    return {
      index: idx,
      startSec: s.startSec,
      endSec: s.endSec,
      startMin: round1(s.startSec / 60),
      endMin: round1(s.endSec / 60),
      powerPct: Math.round(s.avg * 100) / 100,
      powerLowPct: Math.round(s.low * 100) / 100,
      powerHighPct: Math.round(s.high * 100) / 100,
      role,
      intervalNum,
      afterIntervalNum,
      labelZh,
      labelEn,
    };
  });

  const hardIntervals = segments.filter((s) => s.role === 'interval');
  const recoveryValleys = segments.filter(
    (s) => (s.role === 'valley' || s.role === 'warmup') && s.endSec - s.startSec >= 30
  );

  // Detect pure Z1/Z2 steady low-intensity aerobic rides so caffeine is NEVER prescribed inappropriately
  const hasHardCategory =
    cat === 'threshold' ||
    cat === 'vo2max' ||
    cat === 'vo2' ||
    cat === 'anaerobic' ||
    cat === 'sprint' ||
    cat === 'sweetspot' ||
    cat === 'sweet_spot' ||
    cat === 'race' ||
    cat === 'climbing';
  const hasSustainedHardBlock = hardIntervals.some((s) => s.endSec - s.startSec >= 60 && s.powerPct >= 0.85);
  const isPureLowIntensityAerobic = !hasHardCategory && !hasSustainedHardBlock && ifPct < 0.78;

  const isHardSession =
    ifPct >= 0.85 ||
    cat === 'threshold' ||
    cat === 'vo2max' ||
    cat === 'vo2' ||
    cat === 'anaerobic' ||
    cat === 'sprint' ||
    hardIntervals.some((s) => s.powerPct >= 0.9 && s.endSec - s.startSec >= 60);

  const compressedLinesZh = segments.slice(0, 22).map((s) => {
    const pText =
      Math.abs(s.powerHighPct - s.powerLowPct) >= 0.08
        ? `${fmtPct(s.powerLowPct)}→${fmtPct(s.powerHighPct)}FTP`
        : `${fmtPct(s.powerPct)}FTP`;
    return `${fmtMinRange(s.startSec, s.endSec)} ${s.labelZh} ${pText}`;
  });
  const compressedLinesEn = segments.slice(0, 22).map((s) => {
    const pText =
      Math.abs(s.powerHighPct - s.powerLowPct) >= 0.08
        ? `${fmtPct(s.powerLowPct)}→${fmtPct(s.powerHighPct)}FTP`
        : `${fmtPct(s.powerPct)}FTP`;
    return `${fmtMinRange(s.startSec, s.endSec)} ${s.labelEn} ${pText}`;
  });
  if (segments.length > 22) {
    compressedLinesZh.push(`…共${segments.length}段`);
    compressedLinesEn.push(`…${segments.length} segs total`);
  }

  const blocksSignature =
    segments.length > 0
      ? segments
          .map(
            (s) =>
              `${Math.round(s.startSec / 60)}-${Math.round(s.endSec / 60)}@${
                Math.round((s.powerPct * 100) / 5) * 5
              }`
          )
          .join('|')
      : `noblocks:${Math.round(durationSec / 60)}@${Math.round((ifPct * 100) / 5) * 5}:${cat}`;

  return {
    durationSec,
    durationMin,
    ifPct,
    segments,
    compressedTimelineZh: compressedLinesZh.join(' | '),
    compressedTimelineEn: compressedLinesEn.join(' | '),
    blocksSignature,
    hardIntervals,
    recoveryValleys,
    isPureLowIntensityAerobic,
    isHardSession,
  };
}

/**
 * Checks whether a minute offset lies inside a hard interval (>= 90% FTP).
 */
export function isMinuteInsideHardEffort(
  minute: number,
  segments: WorkoutSegmentSummary[],
  minHardPowerPct = 0.9
): boolean {
  const sec = minute * 60;
  return segments.some(
    (s) =>
      s.powerPct >= minHardPowerPct &&
      s.endSec - s.startSec >= 60 &&
      sec > s.startSec + 20 &&
      sec < s.endSec - 20
  );
}

export interface SnappedTiming {
  minute: number;
  minuteLabel: string;
  phaseAnchor: string;
}

/**
 * Snaps a candidate fueling minute to the nearest valid warmup end or Z1/Z2 recovery valley
 * so riders are NEVER told to rip open a gel mid-interval at >= 90% FTP.
 */
export function snapMinuteToRecoveryValley(
  targetMin: number,
  structure: AnalyzedWorkoutStructure,
  locale: 'zh' | 'en',
  opts?: { isCaffeine?: boolean; usedMinutes?: number[] }
): SnappedTiming {
  const isEn = locale === 'en';
  const durationMin = Math.max(1, structure.durationMin);
  const clamped = Math.max(0, Math.min(Math.max(0, durationMin - 3), Math.round(targetMin)));
  const isCaf = Boolean(opts?.isCaffeine);
  const used = opts?.usedMinutes || [];

  // Short high-intensity workouts (45–65m) or caffeine when warmup is brief -> pre-ride / warmup end
  const firstHard = structure.hardIntervals[0];
  if (isCaf && firstHard) {
    const firstHardStartMin = Math.round(firstHard.startSec / 60);
    if (firstHardStartMin <= 22) {
      const preLabel = isEn ? 'Pre-ride 10\'' : '开骑前 10\'';
      const anchor = isEn
        ? `Before warmup (peaks at Interval #1, ~${firstHardStartMin}')`
        : `热身前预充（进第 1 组主课前达峰）`;
      return { minute: 0, minuteLabel: preLabel, phaseAnchor: anchor };
    }
    const idealCafMin = Math.max(0, firstHardStartMin - 27);
    if (idealCafMin <= 8) {
      return {
        minute: 0,
        minuteLabel: isEn ? 'Pre-ride 10\'' : '开骑前 10\'',
        phaseAnchor: isEn
          ? `Pre-ride (~${firstHardStartMin + 10}' to main block)`
          : `开骑前预充（主间歇前 ~27m 起效）`,
      };
    }
  }

  // No block data: produce sensible physiological labels without hallucinating interval numbers
  if (structure.segments.length === 0) {
    const minText = clamped <= 0 ? (isEn ? 'Pre-ride' : '开骑前') : `${clamped}'`;
    const anchor = isCaf
      ? isEn
        ? 'Pre-effort boost (25–30m ahead)'
        : '高强攻坚前 ~25m 预充'
      : clamped <= Math.round(durationMin * 0.3)
        ? isEn
          ? 'Early aerobic segment'
          : '前半程稳态段'
        : clamped >= Math.round(durationMin * 0.65)
          ? isEn
            ? 'Back-third endurance'
            : '后程续航段'
          : isEn
            ? 'Mid-ride steady pace'
            : '中段平稳输出';
    return { minute: clamped, minuteLabel: minText, phaseAnchor: anchor };
  }

  // Gather candidate safe anchor spots: end of warmup, every recovery valley midpoint/early, or safe steady points
  const candidates: Array<{ min: number; anchor: string; dist: number }> = [];

  for (const seg of structure.segments) {
    const segDurSec = seg.endSec - seg.startSec;
    if (segDurSec < 25) continue;
    if (seg.role === 'warmup') {
      const m = Math.max(0, Math.round(seg.endSec / 60) - 1);
      const nextHard = structure.segments[seg.index + 1];
      const anchor =
        nextHard && nextHard.role === 'interval'
          ? isEn
            ? `End of warmup (before #${nextHard.intervalNum})`
            : `热身末（进第 ${nextHard.intervalNum} 组前）`
          : isEn
            ? 'End of warmup'
            : '热身末段';
      candidates.push({ min: m, anchor, dist: Math.abs(m - clamped) });
    } else if (seg.role === 'valley') {
      const mid = Math.round((seg.startSec + Math.min(seg.endSec - seg.startSec, 120) * 0.45) / 60);
      const safeM = Math.max(Math.round(seg.startSec / 60), Math.min(Math.round(seg.endSec / 60), mid));
      const zoneTag = seg.powerPct < 0.56 ? 'Z1' : 'Z2';
      const anchor = seg.afterIntervalNum
        ? isEn
          ? `${zoneTag} valley after #${seg.afterIntervalNum}`
          : `第 ${seg.afterIntervalNum} 组后 ${zoneTag} 恢复谷`
        : isEn
          ? `${zoneTag} easy transition`
          : `${zoneTag} 低强度衔接`;
      candidates.push({ min: safeM, anchor, dist: Math.abs(safeM - clamped) });
    } else if (seg.role === 'steady' && seg.powerPct < 0.85) {
      const safeM = Math.max(1, Math.min(durationMin - 5, clamped >= seg.startMin && clamped <= seg.endMin ? clamped : Math.round((seg.startMin + seg.endMin) / 2)));
      const anchor = isEn
        ? `${seg.powerPct < 0.76 ? 'Z2 steady' : 'Tempo steady'}`
        : `${seg.powerPct < 0.76 ? 'Z2 稳态巡航' : '节奏平稳段'}`;
      candidates.push({ min: safeM, anchor, dist: Math.abs(safeM - clamped) });
    }
  }

  // Filter out any candidate that collides with already placed caffeine/gel slots when other options exist
  if (candidates.length > 0) {
    const insideHard = isMinuteInsideHardEffort(clamped, structure.segments, 0.85);
    const nonColliding = candidates.filter((c) => !used.some((u) => Math.abs(u - c.min) < 5));
    const pool = nonColliding.length > 0 ? nonColliding : candidates;
    // Prefer recovery valleys / warmup end strictly when currently inside hard interval
    const preferred = insideHard
      ? pool.filter((c) => c.anchor.includes('谷') || c.anchor.includes('热身') || c.anchor.includes('valley') || c.anchor.includes('warmup'))
      : pool;
    const sorted = (preferred.length > 0 ? preferred : pool).sort((a, b) => a.dist - b.dist);
    const best = sorted[0];
    // For very early caffeine or interval-start rides, accept exact pre-ride if nearest valley is still late
    if (best.dist <= 28 || insideHard) {
      const minText = best.min <= 0 ? (isEn ? 'Pre-ride' : '开骑前') : `${best.min}'`;
      return { minute: best.min, minuteLabel: minText, phaseAnchor: best.anchor };
    }
  }

  // Fallback pre-ride if workout opens immediately with hard effort
  if (firstHard && clamped <= Math.round(firstHard.startSec / 60) + 2) {
    return {
      minute: 0,
      minuteLabel: isEn ? 'Pre-ride' : '开骑前',
      phaseAnchor: isEn ? 'Before Interval #1' : '开骑前（进主间歇前）',
    };
  }

  return {
    minute: clamped,
    minuteLabel: clamped <= 0 ? (isEn ? 'Pre-ride' : '开骑前') : `${clamped}'`,
    phaseAnchor: isEn ? 'Between efforts' : '组间歇脚口',
  };
}

export function createEmptyDietaryConstraints(): WorkoutFuelingDietaryConstraints {
  return {
    avoidCaffeine: false,
    giSensitive: false,
    fructoseSensitive: false,
    lactoseFree: false,
    eveningRider: false,
    fatLossGoal: false,
    notesZh: [],
    notesEn: [],
    signature: 'none',
  };
}

/**
 * Extracts compact on-bike fueling dietary constraints from the global CoachBrain
 * (`facts`, non-expired `activeStates`, active `correctionLedger`, and legacy notes)
 * so workout fueling respects personal sensitivities without private plugin memory.
 */
export function extractFuelingDietaryConstraints(params: {
  coachBrain?: CoachBrainState | null;
  nutritionGoal?: NutritionGoal | null;
  legacyMemory?: CoachMemoryProfile | null;
  todayYmd?: string;
}): WorkoutFuelingDietaryConstraints {
  const brain = params.coachBrain;
  const todayYmd = (params.todayYmd || '').slice(0, 10);
  const textChunks: string[] = [];
  const keys = new Set<string>();
  let eveningSlotStruct = false;

  if (brain) {
    for (const fact of Object.values(brain.facts || {})) {
      if (!fact || !fact.key) continue;
      // Exclude pantry inventory & supplement check-in reminders from dietary sensitivity scan
      if (fact.key === 'diet.fuel_pantry' || fact.key.startsWith('diet.reminder_')) continue;
      keys.add(fact.key);
      if (fact.structuredValue?.slotType === 'evening_fixed_end') {
        eveningSlotStruct = true;
      }
      if (fact.summaryZh) textChunks.push(fact.summaryZh);
      if (fact.summaryEn && fact.summaryEn !== fact.summaryZh) textChunks.push(fact.summaryEn);
    }
    for (const st of Object.values(brain.activeStates || {})) {
      if (!st) continue;
      if (todayYmd && st.expiresAtDate && st.expiresAtDate < todayYmd) continue;
      if (st.labelZh) textChunks.push(st.labelZh);
      if (st.labelEn && st.labelEn !== st.labelZh) textChunks.push(st.labelEn);
    }
    for (const corr of brain.correctionLedger || []) {
      if (!corr || !corr.active) continue;
      if (corr.verifiedTruth) textChunks.push(corr.verifiedTruth);
      if (corr.ruleForAllSurfaces) textChunks.push(corr.ruleForAllSurfaces);
    }
  }
  if (params.legacyMemory?.customNotes?.trim()) {
    textChunks.push(params.legacyMemory.customNotes.trim());
  }

  const combined = textChunks.join(' \n ');
  // Strip evening-window boilerplate ("晚课禁咖啡因") before testing global caffeine avoidance
  // so weekday evening riders get evening cautions without losing caffeine on daytime rides.
  const combinedWithoutEveningBoilerplate = combined
    .replace(/晚课禁咖啡因/g, '')
    .replace(/no late caffeine/gi, '');

  const avoidCaffeine =
    keys.has('diet.caffeine_sensitive') ||
    /咖啡因敏感|忌咖啡因|不[喝吃碰用]咖啡因|禁[用吃喝]?咖啡因|戒咖啡因|无咖啡因|咖啡因.{0,10}(?:失眠|睡不着|心慌|手抖|心率[易偏]?[飘高快]|不耐|不适|焦虑)|喝咖啡.{0,8}(?:失眠|睡不着|心慌|手抖)|(?:caffeine[- ]?(?:sensitive|free|intoleran|allerg)|(?:avoid|no|zero|skip)\s+caffeine)/i.test(
      combinedWithoutEveningBoilerplate
    );

  const giSensitive =
    keys.has('diet.gut_fueling') ||
    /(?:能量胶|吃胶|喝胶|浓胶|补胶).{0,10}(?:胃胀|反酸|恶心|拉肚|腹泻|胀气|难受|不舒服|胃痛|太甜|喝不下|吐)|肠胃敏感|胃容易?胀|gels?\s+(?:upset|bloat)|gi\s+sensitiv|sensitive\s+stomach/i.test(
      combined
    );

  const fructoseSensitive =
    /果糖(?:不耐|敏感|吸收不良)|低果糖|fructose\s*(?:intoleran|sensitiv|malabsorp|free)/i.test(
      combined
    );

  const lactoseFree =
    keys.has('diet.intolerance_lactose') ||
    /乳糖不耐|牛奶过敏|lactose\s*intoleran|dairy[- ]?free/i.test(combined);

  const eveningRider =
    eveningSlotStruct ||
    /晚间骑台子|固定晚课|晚课党|晚课禁咖啡因|晚上骑台子|晚间训练|weekday evening training|evening rider|no late caffeine/i.test(
      combined
    );

  const fatLossGoal =
    params.nutritionGoal === 'fat_loss' ||
    /(?:^|\s|[^a-z])(?:减脂|减重|控体脂|刷脂|fat\s*loss|cut(?:ting)?)(?:\s|$|[^a-z])/i.test(
      combined
    );

  const notesZh: string[] = [];
  const notesEn: string[] = [];
  const sigParts: string[] = [];

  if (avoidCaffeine) {
    sigParts.push('caf:0');
    notesZh.push('咖啡因敏感/忌咖啡因：剔除咖啡因胶，改用等渗胶/碳水粉');
    notesEn.push('Caffeine-sensitive: exclude caffeine gels, use isotonic/drink mix');
  }
  if (giSensitive) {
    sigParts.push('gi:1');
    notesZh.push('吃胶易胃胀/肠胃敏感：优先水壶液态碳水粉与等渗胶，减少浓胶');
    notesEn.push('GI-sensitive: favor liquid drink mix & isotonic gels over concentrated gels');
  }
  if (fructoseSensitive) {
    sigParts.push('fru:1');
    notesZh.push('果糖不耐受：避开高果糖双源浓胶，优选等渗/水壶补给');
    notesEn.push('Fructose-sensitive: avoid high-fructose dual-source gels');
  }
  if (lactoseFree) {
    sigParts.push('lac:1');
    notesZh.push('乳糖不耐受：保持车上补给无乳制品成分');
    notesEn.push('Lactose-free: keep on-bike fuel dairy-free');
  }
  if (eveningRider) {
    sigParts.push('eve:1');
    notesZh.push('习惯晚间骑台子：19:00 后切无咖啡因胶护睡眠');
    notesEn.push('Evening rider: swap to caffeine-free after 19:00');
  }
  if (fatLossGoal) {
    sigParts.push('fl:1');
    notesZh.push('当前减脂/保功率目标：按课上实际消耗精准供能，不盲目超补也不饿踩');
    notesEn.push('Fat-loss goal: fuel the work cleanly without overshooting carbs');
  }

  return {
    avoidCaffeine,
    giSensitive,
    fructoseSensitive,
    lactoseFree,
    eveningRider,
    fatLossGoal,
    notesZh,
    notesEn,
    signature: sigParts.length > 0 ? sigParts.join('|') : 'none',
  };
}

export function buildAppliedConstraintLabels(
  constraints: WorkoutFuelingDietaryConstraints | undefined,
  locale: 'zh' | 'en'
): string[] {
  if (!constraints || constraints.signature === 'none') return [];
  const isEn = locale === 'en';
  const labels: string[] = [];
  if (constraints.avoidCaffeine) labels.push(isEn ? 'Caffeine-free' : '无咖啡因');
  if (constraints.giSensitive) labels.push(isEn ? 'GI-gentle' : '护胃低渗');
  if (constraints.fructoseSensitive) labels.push(isEn ? 'Low-fructose' : '控果糖');
  if (constraints.lactoseFree) labels.push(isEn ? 'Dairy-free' : '无乳糖');
  if (constraints.fatLossGoal) labels.push(isEn ? 'Fat-loss fueled' : '减脂保功率');
  return labels;
}

/**
 * Resolves the active fueling candidate pool:
 * - If user has >= 1 in-stock product -> uses user's real stocked cabinet items (`usingDefaultPantry = false`).
 * - If empty (or guest) -> uses Standard Default Multi-Gel Mix Pool (`usingDefaultPantry = true`).
 * - Excludes `solid_bar` under 150 min and excludes `caffeine_gel` for pure Z1/Z2 steady aerobic rides
 *   or riders with `avoidCaffeine` in CoachBrain.
 * - For GI/fructose-sensitive riders, favors `drink_mix` + `isotonic_gel` over concentrated `high_carb_gel`/`solid_bar`.
 */
export function resolveEffectiveFuelingCandidates(params: {
  pantry?: CustomFuelProduct[];
  usingDefaultPantry?: boolean;
  locale: 'zh' | 'en';
  structure: AnalyzedWorkoutStructure;
  dietaryConstraints?: WorkoutFuelingDietaryConstraints;
}): {
  pool: CustomFuelProduct[];
  usingDefaultPantry: boolean;
  sourceLabel: string;
  hasNonCaffeineOption: boolean;
} {
  const isEn = params.locale === 'en';
  const dc = params.dietaryConstraints;
  const cleanedUser = sanitizeFuelPantry(params.pantry || []).filter((p) => p.inStock);
  const usingDefaultPantry = params.usingDefaultPantry === true || cleanedUser.length === 0;
  let pool = usingDefaultPantry
    ? getStandardDefaultMixPool(params.locale)
    : cleanedUser;

  // Exclude solid bar on rides < 150 min (only keep if it's the rider's sole stocked item)
  if (params.structure.durationMin < 150) {
    const withoutBar = pool.filter((p) => p.kind !== 'solid_bar');
    if (withoutBar.length > 0) pool = withoutBar;
  }

  // GI / fructose sensitive -> favor drink mix + isotonic gels over concentrated dual-source gels / bars
  if (dc?.giSensitive || dc?.fructoseSensitive) {
    const gentle = pool.filter((p) => p.kind === 'drink_mix' || p.kind === 'isotonic_gel' || (!dc.avoidCaffeine && p.kind === 'caffeine_gel'));
    if (gentle.length > 0) pool = gentle;
  }

  // Pure Z1/Z2 steady low-intensity aerobic ride OR caffeine-sensitive rider -> remove caffeine gels when alternatives exist
  const hasNonCaffeineOption = pool.some((p) => p.kind !== 'caffeine_gel' && p.caffeineMg <= 0);
  if (params.structure.isPureLowIntensityAerobic || dc?.avoidCaffeine) {
    const cafFree = pool.filter((p) => p.kind !== 'caffeine_gel' && p.caffeineMg <= 0);
    if (cafFree.length > 0) pool = cafFree;
  }

  const sourceLabel = usingDefaultPantry
    ? isEn
      ? 'Default mix'
      : '默认多胶组合'
    : isEn
      ? 'Your cabinet'
      : '按你的补剂柜';

  return { pool, usingDefaultPantry, sourceLabel, hasNonCaffeineOption };
}

function formatBottleNum(bottles: number): string {
  return Number.isInteger(bottles) ? String(bottles) : bottles.toFixed(1);
}

/**
 * Generates an instant, block-aware, deterministic fueling plan (used for 0ms first frame
 * on the client and zero-error fallback on the server).
 */
export function buildLocalWorkoutFuelingPlan(params: {
  workout: FuelingWorkoutInput;
  ftp?: number;
  weightKg?: number;
  pantry?: CustomFuelProduct[];
  usingDefaultPantry?: boolean;
  locale?: 'zh' | 'en';
  dietaryConstraints?: WorkoutFuelingDietaryConstraints;
}): WorkoutFuelingPlan {
  const locale = params.locale === 'en' ? 'en' : 'zh';
  const isEn = locale === 'en';
  const ftp = Math.max(80, Math.min(600, Number(params.ftp) || 200));
  const weightKg = Math.max(35, Math.min(130, Number(params.weightKg) || 65));
  const structure = analyzeWorkoutStructure(params.workout);
  const dc = params.dietaryConstraints;
  const appliedConstraints = buildAppliedConstraintLabels(dc, locale);

  const base = calculateOnBikeFueling({
    workout: params.workout,
    ftp,
    weightKg,
    gelSpec: '25g',
    locale,
  });

  const { pool, usingDefaultPantry, sourceLabel } = resolveEffectiveFuelingCandidates({
    pantry: params.pantry,
    usingDefaultPantry: params.usingDefaultPantry,
    locale,
    structure,
    dietaryConstraints: dc,
  });

  // Short / easy hydration-only fast path (0 LLM tokens!)
  if (!base.needsCarbs || structure.durationSec <= 0) {
    const btlText = formatBottleNum(base.bottles);
    const hydrationRow: WorkoutFuelingTimelineStep = {
      minuteLabel: isEn ? 'All ride' : '全程',
      phaseAnchor: isEn ? 'Sip every 15 min' : '每 15 分钟小口补水',
      itemText: isEn
        ? `${btlText} ${base.bottles === 1 ? 'bottle' : 'bottles'} electrolytes (${base.fluidMl}ml)`
        : `${btlText} 壶电解质水（${base.fluidMl}ml）`,
      carbG: 0,
    };
    return {
      needsCarbs: false,
      usingDefaultPantry,
      sourceLabel,
      packItems: [],
      packSummary: hydrationRow.itemText,
      totalCarbG: 0,
      bottles: base.bottles,
      fluidMl: base.fluidMl,
      sodiumMg: base.sodiumMg,
      caffeineMg: 0,
      timeline: base.bottles > 0 ? [hydrationRow] : [],
      rationale: isEn
        ? `${structure.durationMin}m low-intensity riding runs on stored glycogen — water and ~${base.sodiumMg}mg sodium cover it.`
        : `${structure.durationMin} 分钟低强度课靠现有肌糖原足够撑住，补足水和约 ${base.sodiumMg}mg 钠即可。`,
      caffeineSafetyNote: null,
      cached: false,
      live: false,
    };
  }

  // Run multi-gel knapsack planner on resolved effective pool
  const mix = planMultiGelMix({
    workout: params.workout,
    pantry: pool,
    ftp,
    weightKg,
    locale,
    avoidCaffeine: Boolean(dc?.avoidCaffeine),
    giSensitive: Boolean(dc?.giSensitive || dc?.fructoseSensitive),
  });

  const packItems: WorkoutFuelingPackItem[] = mix.items.map((it) => ({
    name: it.product.name,
    kind: it.product.kind,
    count: it.count,
    carbG: it.totalCarbG,
    sodiumMg: it.totalSodiumMg,
    caffeineMg: it.totalCaffeineMg,
  }));

  // Ensure caffeine is never added if pure low-intensity aerobic unless rider only owns caffeine gels
  const totalCaffeineMg = mix.totalCaffeineMg;
  const usedMinutes: number[] = [];

  const timeline: WorkoutFuelingTimelineStep[] = [];

  // Place timed intake steps (gels & bars), snapping strictly onto warmup end or Z1/Z2 recovery valleys
  const timedRaw = mix.timeline.filter((s) => s.minute !== null);
  for (const step of timedRaw) {
    const isCaf = step.role === 'caffeine_boost' || step.product.caffeineMg > 0;
    const rawTarget = step.minute ?? 0;
    const snapped = snapMinuteToRecoveryValley(rawTarget, structure, locale, {
      isCaffeine: isCaf,
      usedMinutes,
    });
    usedMinutes.push(snapped.minute);
    const itemText = `${step.product.name} ×1`;
    timeline.push({
      minuteLabel: snapped.minuteLabel,
      phaseAnchor: snapped.phaseAnchor,
      itemText,
      carbG: step.product.carbG,
      ...(isCaf ? { isCaffeine: true, caffeineMg: step.product.caffeineMg } : {}),
    });
  }

  // Sort timed entries chronologically
  timeline.sort((a, b) => {
    const parseMin = (lbl: string) => {
      if (/前|pre/i.test(lbl)) return -10;
      const m = lbl.match(/(\d+(?:\.\d+)?)/);
      return m ? Number(m[1]) : 999;
    };
    return parseMin(a.minuteLabel) - parseMin(b.minuteLabel);
  });

  // Always include the all-ride bottle / drink-mix line
  const btlText = formatBottleNum(mix.bottles);
  const mixEntry = mix.items.find((it) => it.product.kind === 'drink_mix');
  if (mixEntry) {
    const unit = getFuelUnitLabel('drink_mix', mixEntry.count, locale);
    timeline.push({
      minuteLabel: isEn ? 'All ride' : '全程',
      phaseAnchor: isEn ? 'Sip every 15 min' : '每 15 分钟小口补水',
      itemText: isEn
        ? `${mixEntry.product.name} ×${mixEntry.count} (${btlText} ${mix.bottles === 1 ? 'btl' : 'btls'})`
        : `${mixEntry.product.name} ${mixEntry.count}${unit}（${btlText} 壶）`,
      carbG: mixEntry.totalCarbG,
    });
  } else {
    timeline.push({
      minuteLabel: isEn ? 'All ride' : '全程',
      phaseAnchor: isEn ? 'Sip every 15 min' : '每 15 分钟小口补水',
      itemText: isEn
        ? `${btlText} ${mix.bottles === 1 ? 'btl' : 'btls'} water / electrolytes`
        : `${btlText} 壶水 / 电解质`,
      carbG: 0,
    });
  }

  // Build crisp, domain-grounded rationale (25–65 chars ZH)
  const rationaleParts: string[] = [];
  if (dc?.avoidCaffeine && totalCaffeineMg === 0) {
    rationaleParts.push(
      isEn
        ? 'Caffeine-sensitive profile detected — swapped caffeine gel for isotonic/drink mix'
        : '结合你的咖啡因敏感记录，已剔除咖啡因胶改用等渗胶与碳水粉'
    );
  } else if (totalCaffeineMg > 0) {
    rationaleParts.push(
      isEn
        ? `Caffeine (${totalCaffeineMg}mg) lands 25–30m ahead of hard intervals for peak focus`
        : `高强间歇搭配 ${totalCaffeineMg}mg 咖啡因，提前 25–30 分钟摄入卡住血药达峰`
    );
  } else if (structure.isPureLowIntensityAerobic) {
    rationaleParts.push(
      isEn
        ? `Steady Z1/Z2 aerobic ride skips caffeine and relies on clean carbs + sodium`
        : `纯低强度有氧课不加咖啡因，稳补碳水与电解质保续航`
    );
  } else if (mix.totalCarbG >= 55) {
    rationaleParts.push(
      isEn
        ? `Combined fuel hits ~${mix.actualCarbGPerHour}g/h with intake anchored in easy valleys`
        : `组合补给约 ${mix.actualCarbGPerHour}g/h，摄入全部卡在低强度恢复口`
    );
  }
  if (dc?.giSensitive) {
    rationaleParts.push(
      isEn
        ? 'liquid mix & isotonic gels favored for GI comfort'
        : '考虑到吃胶易胃胀，优先液态碳水粉与等渗胶'
    );
  } else if (dc?.fructoseSensitive) {
    rationaleParts.push(
      isEn
        ? 'low-fructose isotonic fuel prioritized'
        : '避开高果糖双源浓胶，优选等渗与水壶补给'
    );
  } else if (mixEntry && totalCaffeineMg > 0) {
    rationaleParts.push(
      isEn
        ? 'liquid drink mix lowers palate fatigue'
        : '碳水粉分担液态糖分避免连吃胶发腻'
    );
  } else if (structure.hardIntervals.length > 0 && rationaleParts.length < 2 && !structure.isPureLowIntensityAerobic) {
    rationaleParts.push(
      isEn
        ? 'every gel sits in recovery valleys away from ≥90% FTP blocks'
        : '吃胶均避开高强度主间歇正中，落在恢复谷吞咽更稳'
    );
  }
  if (dc?.fatLossGoal && rationaleParts.length < 3) {
    rationaleParts.push(
      isEn
        ? 'keeps work fueled to protect watts during fat loss'
        : '减脂期保留必要碳水以保功率输出'
    );
  }
  const rationale =
    rationaleParts.length > 0
      ? `${rationaleParts.join(isEn ? '; ' : '，')}${isEn ? '.' : '。'}`
      : isEn
        ? `${mix.totalCarbG}g carbs across ${btlText} bottles matched to ${structure.durationMin}m load.`
        : `按 ${structure.durationMin}m 课表负荷配齐 ${mix.totalCarbG}g 碳水与 ${btlText} 壶补水。`;

  const packSummary = isEn
    ? `${mix.packSummary} · ${mix.totalCarbG}g carbs · ${btlText} ${mix.bottles === 1 ? 'btl' : 'btls'}`
    : `${mix.packSummary} · ${mix.totalCarbG}g 碳水 · ${btlText} 壶`;

  const caffeineSafetyNote =
    dc?.avoidCaffeine && totalCaffeineMg > 0
      ? isEn
        ? 'Caffeine-sensitive: consider adding a caffeine-free gel'
        : '你有咖啡因敏感记录，建议补入无咖啡因等渗胶替换'
      : totalCaffeineMg > 0
        ? isEn
          ? 'Swap to caffeine-free after 19:00'
          : '19:00 后训练可换无咖啡因胶'
        : mix.caffeineBlockedByCap
          ? isEn
            ? `Skipped caffeine >${MAX_SAFE_CAFFEINE_MG}mg cap`
            : `单份咖啡因超 ${MAX_SAFE_CAFFEINE_MG}mg 上限已跳过`
          : null;

  return {
    needsCarbs: true,
    usingDefaultPantry,
    sourceLabel,
    packItems,
    packSummary,
    totalCarbG: mix.totalCarbG,
    bottles: mix.bottles,
    fluidMl: mix.fluidMl,
    sodiumMg: mix.totalSodiumMg > 0 ? mix.totalSodiumMg : base.sodiumMg,
    caffeineMg: totalCaffeineMg,
    timeline: timeline.slice(0, 6),
    rationale,
    caffeineSafetyNote,
    ...(appliedConstraints.length > 0 ? { appliedConstraints } : {}),
    cached: false,
    live: false,
  };
}

/**
 * Helper to expose default fuel pantry name list neatly if needed without breaking empty-cabinet UX.
 */
export { getDefaultFuelPantry, getStandardDefaultMixPool };
