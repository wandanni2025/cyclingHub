export interface WorkoutBlock {
  type: string;
  duration: number;
  powerLow?: number;
  powerHigh?: number;
  power?: number;
  cadence?: number;
  cadenceLow?: number;
  cadenceHigh?: number;
  repeat?: number; // number of times to repeat this block (default 1)
  groupId?: string; // blocks with same groupId form a repeat group
  text?: string; // optional roadbook/coaching cue for the block
}

/** Compact preview bar tuple: [duration_s, powerLow, powerHigh, isFreeRide(0|1)] */
export type PreviewBarTuple = [number, number, number, number];

export interface Workout {
  id: string;
  name: string;
  description: string;
  category: string;
  source: string;
  sportType: string;
  tags: string[];
  intensity_tags?: string[];
  author: string;
  duration_seconds: number;
  normalized_power_pct: number;
  blocks: WorkoutBlock[];
  raw_zwo_file: string;
  favoriteAt?: string | null; // ISO timestamp when favorited, null = not favorited
  chunk?: string; // lazy-loaded detail chunk key
  preview_bars?: PreviewBarTuple[]; // compact bars for instant grid thumbnail rendering
  hasCoachNote?: boolean; // true when description is an athlete-tailored AI Coach note (do not overwrite with raw catalog English)
}

export type Zone = 'Z1' | 'Z2' | 'Z3' | 'Z4' | 'Z5' | 'Z6' | 'Z7';

export function getZone(powerPctFtp: number): Zone {
  if (powerPctFtp < 0.55) return 'Z1';
  if (powerPctFtp < 0.75) return 'Z2';
  if (powerPctFtp < 0.90) return 'Z3';
  if (powerPctFtp < 1.05) return 'Z4';
  if (powerPctFtp < 1.20) return 'Z5';
  if (powerPctFtp < 1.50) return 'Z6';
  return 'Z7';
}

export const ZONE_COLORS: Record<Zone, string> = {
  Z1: '#9CA3AF',
  Z2: '#3B82F6',
  Z3: '#22C55E',
  Z4: '#FACC15',
  Z5: '#EF4444',
  Z6: '#991B1B',
  Z7: '#A855F7',
};

export const ZONE_BG_CLASSES: Record<Zone, string> = {
  Z1: 'bg-gray-400',
  Z2: 'bg-blue-500',
  Z3: 'bg-green-500',
  Z4: 'bg-yellow-400',
  Z5: 'bg-red-500',
  Z6: 'bg-red-900',
  Z7: 'bg-purple-500',
};

export const ZONE_LABELS: Record<Zone, string> = {
  Z1: '恢复',
  Z2: '耐力',
  Z3: '节奏',
  Z4: '阈值',
  Z5: 'VO2max',
  Z6: '无氧',
  Z7: '神经肌肉',
};

export const ZONE_LABELS_EN: Record<Zone, string> = {
  Z1: 'Recovery',
  Z2: 'Endurance',
  Z3: 'Tempo',
  Z4: 'Threshold',
  Z5: 'VO2max',
  Z6: 'Anaerobic',
  Z7: 'Neuromuscular',
};

export function getZoneLabel(zone: Zone, locale: 'zh' | 'en' = 'zh'): string {
  return locale === 'en' ? ZONE_LABELS_EN[zone] : ZONE_LABELS[zone];
}

export type IntensityLevel = 'easy' | 'medium' | 'hard';

export function getIntensityLevel(np: number): IntensityLevel {
  if (np < 0.55) return 'easy';
  if (np < 0.85) return 'medium';
  return 'hard';
}

export function formatDuration(seconds: number, locale?: 'zh' | 'en'): string {
  const isEn =
    locale !== undefined
      ? locale === 'en'
      : typeof window !== 'undefined' &&
        (window.localStorage?.getItem('chub_locale') === 'en' ||
          document.documentElement?.lang === 'en');
  if (seconds < 60) return isEn ? `${seconds}s` : `${seconds}秒`;
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}h${m > 0 ? ` ${m}m` : ''}`;
  if (s > 0) return `${m}m${s}s`;
  return `${m}m`;
}

export function expandBlocks(blocks: WorkoutBlock[]): WorkoutBlock[] {
  if (!Array.isArray(blocks) || blocks.length === 0) return [];
  const result: WorkoutBlock[] = [];

  const normalizeBlock = (raw: WorkoutBlock): WorkoutBlock[] => {
    if (!raw || typeof raw !== 'object') return [];
    const anyB = raw as any;
    // Self-heal legacy dirty IntervalsT blocks ({ onDuration, offDuration, onPower, offPower })
    if (anyB.type === 'IntervalsT' || (anyB.onDuration !== undefined && anyB.duration === undefined)) {
      const rep = Math.max(1, Math.min(30, Math.round(Number(anyB.repeat) || 1)));
      const onDur = Math.round(Number(anyB.onDuration ?? (anyB.onMin ? Number(anyB.onMin) * 60 : 0)) || 0);
      const offDur = Math.round(Number(anyB.offDuration ?? (anyB.offMin ? Number(anyB.offMin) * 60 : 0)) || 0);
      const normP = (v: unknown, fb: number) => {
        const n = Number(v);
        if (!Number.isFinite(n) || n <= 0) return fb;
        return n > 3 ? n / 100 : n;
      };
      const onPow = normP(anyB.onPower ?? anyB.onPowerPct ?? anyB.power, 0.9);
      const offPow = normP(anyB.offPower ?? anyB.offPowerPct, 0.56);
      const cad = Number.isFinite(Number(anyB.cadence)) ? Math.round(Number(anyB.cadence)) : undefined;
      const out: WorkoutBlock[] = [];
      for (let r = 0; r < rep; r++) {
        if (onDur > 0) {
          out.push({
            type: 'SteadyState',
            duration: onDur,
            power: onPow,
            ...(cad ? { cadence: cad } : {}),
            ...(anyB.text ? { text: String(anyB.text) } : {}),
          });
        }
        if (offDur > 0) {
          out.push({ type: 'SteadyState', duration: offDur, power: offPow });
        }
      }
      return out;
    }

    const dur = Number(raw.duration);
    if (!Number.isFinite(dur) || dur <= 0) return [];
    const { repeat: _r, groupId: _g, ...rest } = raw;
    if (
      rest.type !== 'FreeRide' &&
      rest.power === undefined &&
      rest.powerLow === undefined &&
      rest.powerHigh === undefined
    ) {
      rest.power = 0.65;
    }
    return [{ ...rest, duration: Math.round(dur) }];
  };

  let i = 0;
  while (i < blocks.length) {
    const cur = blocks[i];
    if (!cur || typeof cur !== 'object') {
      i++;
      continue;
    }
    const anyCur = cur as any;
    if (anyCur.type === 'IntervalsT' || (anyCur.onDuration !== undefined && anyCur.duration === undefined)) {
      result.push(...normalizeBlock(cur));
      i++;
      continue;
    }
    if (cur.groupId) {
      // Group: find all consecutive blocks with same groupId, repeat them as a group
      const gid = cur.groupId;
      const repeat = cur.repeat && cur.repeat > 1 ? Math.round(cur.repeat) : 1;
      const groupBlocks: WorkoutBlock[] = [];
      while (i < blocks.length && blocks[i]?.groupId === gid) {
        groupBlocks.push(...normalizeBlock(blocks[i]));
        i++;
      }
      for (let r = 0; r < repeat; r++) {
        result.push(...groupBlocks);
      }
    } else {
      // Single block: repeat individually
      const repeat = cur.repeat && cur.repeat > 1 ? Math.round(cur.repeat) : 1;
      const normalized = normalizeBlock(cur);
      for (let r = 0; r < repeat; r++) {
        result.push(...normalized);
      }
      i++;
    }
  }
  return result;
}

export function getBlockPower(block: WorkoutBlock): number {
  if (block.power !== undefined && Number.isFinite(block.power) && block.power > 0) {
    return block.power;
  }
  if (
    block.powerLow !== undefined &&
    block.powerHigh !== undefined &&
    Number.isFinite(block.powerLow) &&
    Number.isFinite(block.powerHigh)
  ) {
    const avg = (block.powerLow + block.powerHigh) / 2;
    if (avg > 0) return avg;
  }
  if (block.powerLow !== undefined && Number.isFinite(block.powerLow) && block.powerLow > 0) {
    return block.powerLow;
  }
  if (block.powerHigh !== undefined && Number.isFinite(block.powerHigh) && block.powerHigh > 0) {
    return block.powerHigh;
  }
  return block.type === 'FreeRide' ? 0.58 : 0.6;
}

/** Convert compact preview bars to WorkoutBlock[] for zero-cost thumbnail rendering */
export function previewBarsToBlocks(bars: PreviewBarTuple[]): WorkoutBlock[] {
  return bars.map(([duration, powerLow, powerHigh, isFree]) => {
    if (isFree) return { type: 'FreeRide', duration, power: powerLow };
    if (Math.abs(powerHigh - powerLow) > 0.005) {
      return { type: powerHigh > powerLow ? 'Warmup' : 'Cooldown', duration, powerLow, powerHigh };
    }
    return { type: 'SteadyState', duration, power: powerLow };
  });
}

// ── CyclingHub × AI Coach 领域模型 ─────────────────────────

export type AppRoute = 'dashboard' | 'library' | 'radar' | 'calendar' | 'plan' | 'nutrition' | 'connections' | 'privacy';

export type MembershipTier = 'free' | 'pro_race' | 'pro';

export type OriginProvider =
  | 'icu_garmin'
  | 'icu_coros'
  | 'icu_wahoo'
  | 'icu_zwift'
  | 'fit_upload'
  | 'direct_api'
  | 'strava'
  | 'demo_seed';

export interface AthleteProfile {
  id: string;
  nickname: string;
  gender: 'M' | 'F';
  ageGroup: '18-29' | '30-39' | '40-49' | '50+';
  weightKg: number;
  province: string;
  ftp: number;
  membership: MembershipTier;
  proExpiresAt?: string | null;
}

export interface CpWindowResult {
  durationSec: number;
  watts: number;
  wKg?: number;
  startSec: number;
  endSec: number;
  activityId: string;
  activityDate: string;
  activityName: string;
}

export interface OutdoorWorkBlock {
  startSec: number;
  endSec: number;
  durationSec: number;
  avgWatts: number;
  pctFtp?: number;
  weightedWatts?: number | null;
  avgHr?: number | null;
  maxHr?: number | null;
  avgCadence?: number | null;
  elevationGainM?: number | null;
  avgGradePct?: number | null;
  kind: string;
  score: number;
  placement: 'fresh' | 'mid' | 'late';
}

export interface StreamPreviewPoint {
  t: number; // seconds from start
  w: number; // watts (bin avg)
  hr?: number | null;
  alt?: number | null;
}

export interface ActivityRecord {
  id: string;
  name: string;
  date: string; // YYYY-MM-DD
  sportType: 'Ride' | 'VirtualRide';
  originProvider: OriginProvider;
  /** Strava 合规隔离锁：为 true 时严禁进入全国百分位对比池与模型训练 */
  isStravaDerived: boolean;
  stravaActivityId?: string;
  /** .FIT 原文件 SHA-256 指纹（用于批量上传精确幂等去重） */
  fitSha256?: string;
  /** 活动开始时间戳（秒），用于精确跨源去重与排序 */
  startEpochSec?: number;
  movingSec: number;
  distanceKm: number;
  elevationM: number;
  avgWatts: number;
  npWatts: number;
  intensityFactor: number;
  tss: number;
  workKj: number;
  avgHr?: number | null;
  maxHr?: number | null;
  avgCadence?: number | null;
  /** Right-leg share (%) from dual-sided power meter (normal ~49-51%; <45% right unloading, >53% overload) */
  avgLrBalance?: number | null;
  rpe?: number | null;
  feel?: number | null;
  /** 1-tap post-ride subjective leg feel ('fresh' = 轻松, 'normal' = 刚好, 'heavy' = 偏沉) */
  subjectiveFeel?: 'fresh' | 'normal' | 'heavy' | null;
  checkinAt?: string;
  isRace?: boolean;
  isCommute?: boolean;
  isTrainer?: boolean;
  decouplingPct?: number | null;
  cpWindows: Record<string, CpWindowResult | null>;
  workBlocks: OutdoorWorkBlock[];
  streamPreview?: StreamPreviewPoint[];
  zoneSeconds?: Record<Zone, number>;
  aiReview?: string;
  aiReviewAt?: string;
  aiReviewVersion?: number;
  aiReviewModel?: string;
  stimulusClass: 'recovery' | 'endurance' | 'tempo_threshold' | 'vo2_climb' | 'race_stochastic' | 'mixed_quality';
  countsAsQuality: boolean;
  writebackStatus?: 'idle' | 'written' | 'skipped' | 'failed';
  writebackHash?: string;
}

export type HexagonDimensionKey =
  | 'sprint'
  | 'anaerobic'
  | 'vo2max'
  | 'threshold'
  | 'durability'
  | 'climbing';

export interface HexagonDimensionScore {
  key: HexagonDimensionKey;
  label: string;
  shortLabel: string;
  score: number; // 0-100
  rawValue: number;
  rawUnit: string;
  percentile: number; // 1-99.9
  confidence: 'high' | 'medium' | 'low';
  note?: string;
  recommendedTags: string[];
}

export interface HexagonReport {
  overallScore: number;
  overallPercentile: number;
  riderType: string;
  riderTypeEn: string;
  riderSummary: string;
  limiter: HexagonDimensionScore;
  strength: HexagonDimensionScore;
  dimensions: HexagonDimensionScore[];
  cohortLabel: string;
  benchmarkMeta: {
    priorWeightPct: number;
    empiricalSampleN: number;
    stravaExcludedCount: number;
    eligibleActivityCount: number;
    transparencyNote: string;
  };
  lockedForFree: boolean;
}

export interface RiderPersonaPreview {
  riderType: string;
  riderTypeEn: string;
  overallPercentile: number;
  overallScore: number;
  strengthKey: HexagonDimensionKey;
  limiterKey: HexagonDimensionKey;
}

export type DayType = 'rest' | 'easy' | 'quality' | 'long';

export interface NutritionDayPlan {
  date: string;
  dayType: DayType;
  nonTrainingLowKcal: number;
  nonTrainingHighKcal: number;
  trainingKj: number;
  workSource: string;
  totalLowKcal: number;
  totalHighKcal: number;
  proteinLowG: number;
  proteinHighG: number;
  fatLowG: number;
  fatHighG: number;
  carbLowG: number;
  carbHighG: number;
  carbLowGPerKg: number;
  carbHighGPerKg: number;
  longRideRuleApplied: boolean;
  fuellingSummary: string | null;
  icuNoteTitle: string;
  icuNoteBody: string;
}

export type RaceType = 'climb' | 'gran_fondo' | 'lake_endurance' | 'criterium';

export type PlanPhase = 'Capacity' | 'Specificity' | 'Simulation' | 'Taper';

export type CoachGoalMode = 'weekly_free' | 'improvement' | 'race';

export type WeeklyFreeFocus = 'balanced' | 'endurance' | 'climbing' | 'threshold' | 'recovery';

export type PlanStimulusEmphasis =
  | 'vo2max'
  | 'threshold'
  | 'sweetspot'
  | 'climbing'
  | 'anaerobic'
  | 'sprint'
  | 'durability'
  | 'recovery';

export interface GpxClimbSegment {
  index: number;
  startKm: number;
  endKm: number;
  lengthKm: number;
  gainM: number;
  avgGradePct: number;
  maxGradePct: number;
  endEleM: number;
  category: 'HC' | 'Cat 1' | 'Cat 2' | 'Cat 3' | 'Cat 4';
  estMinutes: number;
  targetPctFtp: number;
  demandLabel: string;
}

export interface GpxRouteProfile {
  routeName: string;
  pointCount: number;
  hasElevation: boolean;
  distanceKm: number;
  elevationGainM: number;
  elevationLossM: number;
  minEleM: number;
  maxEleM: number;
  avgClimbGradePct: number;
  maxGradePct: number;
  recommendedRaceType: RaceType;
  terrainArchetype: string;
  estimatedFinishMin: number;
  estimatedWorkKj: number;
  estimatedTss: number;
  lowCadenceTorqueNeeded: boolean;
  demandSummary: string;
  climbs: GpxClimbSegment[];
  /** Downsampled [km, eleM, gradePct] tuples (<= 140 pts) for instant SVG profile rendering */
  profilePoints: Array<[number, number, number]>;
}

export interface WeekdayTrainingRule {
  durationMin: number;
  focus?: 'recovery' | 'endurance' | 'tempo' | 'sweetspot' | 'threshold' | 'vo2max' | 'climbing';
  label?: string;
  /** When true (e.g. user said "每周三长骑" without fixing an exact hour count), duration scales progressively across phases */
  progressiveDuration?: boolean;
  customWorkout?: AiCustomWorkoutSpec;
}

export interface RacePlanInput {
  goalMode?: CoachGoalMode;
  weeklyFocus?: WeeklyFreeFocus;
  targetLimiter?: HexagonDimensionKey;
  durationWeeks?: number;
  raceName: string;
  raceDate: string; // YYYY-MM-DD
  raceType: RaceType;
  distanceKm: number;
  elevationM: number;
  weeklyHours: number;
  availableDays: number[]; // 1=Mon ... 7=Sun
  strengthDays: number[];
  weekendHardRide: boolean;
  /** When true (e.g. Weekend Warrior or deliberate 2-day overload block), allows 2 consecutive hard/long days (never >=3, never violates D-3..D-1 taper) */
  allowBackToBack?: boolean;
  /** Explicit multi-week physiological stimulus preference requested by the rider (e.g. "我想要更多的vo2max") */
  stimulusEmphasis?: PlanStimulusEmphasis;
  weightKg: number;
  ftp: number;
  startDate?: string;
  coachNotes?: string;
  gpxProfile?: GpxRouteProfile | null;
  /** Per-weekday recurring duration/focus overrides (key: ISO weekday 1..7, e.g. { 3: { durationMin: 180, focus: 'climbing' } }) */
  weekdayOverrides?: Record<number, WeekdayTrainingRule>;
}

export interface GpxSpecialtyRecommendation {
  id: string;
  badge: string;
  reason: string;
  targetClimbLabel?: string;
  isGpxSimulation?: boolean;
  workout: Workout;
}

export type PlanDayQuickAction = 'swap_alt' | 'downgrade_recovery' | 'set_rest' | 'add_easy';

export interface AiCustomWorkoutBlockSpec {
  type: 'Warmup' | 'SteadyState' | 'IntervalsT' | 'Cooldown';
  durationMin?: number;
  durationSec?: number;
  powerPct?: number;
  powerLowPct?: number;
  powerHighPct?: number;
  repeat?: number;
  onMin?: number;
  onSec?: number;
  offMin?: number;
  offSec?: number;
  onPowerPct?: number;
  offPowerPct?: number;
  cadence?: number;
  text?: string;
}

export interface AiCustomWorkoutSpec {
  name: string;
  description?: string;
  category?: 'recovery' | 'endurance' | 'tempo' | 'sweetspot' | 'threshold' | 'vo2max' | 'anaerobic' | 'sprint';
  tags?: string[];
  blocks: AiCustomWorkoutBlockSpec[];
}

export type PlanRevisionOp =
  | {
      op: 'set_rest';
      date: string;
      isStrength?: boolean;
      reason?: string;
    }
  | {
      op: 'swap_day';
      dateA: string;
      dateB: string;
    }
  | {
      op: 'set_custom_workout';
      date: string;
      workout: AiCustomWorkoutSpec;
      focusNote?: string;
    }
  | {
      op: 'set_weekday_rule';
      weekday: number; // 1=Mon..7=Sun
      durationMin: number;
      focus?: 'recovery' | 'endurance' | 'tempo' | 'sweetspot' | 'threshold' | 'vo2max' | 'climbing';
      label?: string;
      customWorkout?: AiCustomWorkoutSpec;
      applyWeeks?: number[]; // omit => all non-taper weeks (taper scaled gently)
    }
  | {
      op: 'replace_workout';
      date: string;
      targetCategory:
        | 'recovery'
        | 'endurance'
        | 'tempo'
        | 'sweetspot'
        | 'threshold'
        | 'vo2max'
        | 'anaerobic'
        | 'sprint'
        | 'gpx_sim';
      durationMin?: number;
      maxNpPct?: number;
      focusNote?: string;
    }
  | {
      op: 'scale_week_intensity';
      weekIndex: number;
      direction: 'easier' | 'harder' | 'shorter';
      maxDurationMin?: number;
    };

export interface PlanRevisionResponse {
  ok: boolean;
  plan: TrainingPlan;
  reply: string;
  changesSummary: string[];
  mode: 'patch_days' | 'regenerate_with_patch';
  live?: boolean;
  weekPlan?: CoachChatWeekPlanCardData | null;
}

export interface PlanChatMessage {
  role: 'user' | 'assistant';
  content: string;
  patchSummary?: string[];
  suggestedReplies?: string[];
  stage?: 'diagnose_and_align' | 'blueprint_ready';
  readyToGenerate?: boolean;
  recommendGpxUpload?: boolean;
  /** Unified coach card protocol shared with Daily Coach */
  structuredCard?: CoachStructuredCard | null;
  recommendedWorkout?: Workout | null;
  recommendedTargetDate?: string | null;
  fuelingPlan?: CoachChatFuelingCardData | null;
  weekPlan?: CoachChatWeekPlanCardData | null;
  rideReview?: CoachChatRideReviewCardData | null;
  generatedPlanPreview?: CoachChatPlanPreviewCardData | null;
}

export type RiderHabitArchetype =
  | 'weekday_heavy'
  | 'dual_weekend_block'
  | 'weekend_anchored'
  | 'balanced_all_week';

export interface RiderHabitProfile {
  archetype: RiderHabitArchetype;
  archetypeLabel: string;
  /** Concise 1-line summary, e.g. "周中单次 ~2.0h · 周末双日合计 7.2–9.3h" */
  habitSummary: string;
  activeWeeks: number;
  inferredAvailableDays: number[]; // ISO weekdays 1..7
  typicalWeeklyHours: number;
  typicalWeekdaySessionMin: number;
  typicalWeekendSessionMin: number;
  avgWeekdayTotalHours: number;
  avgWeekendTotalHours: number;
  p75WeekendTotalHours: number;
  weekendVolumeSharePct: number;
  primaryLongDayWeekday: number; // 1..7
  dualLongWeekendHabit: boolean;
  /** Typical daily riding minutes per ISO weekday 1..7 (0 if rarely ridden) */
  perWeekdayTypicalMin: Record<number, number>;
  /** Ride frequency ratio (0..1) per ISO weekday 1..7 across active weeks */
  perWeekdayFrequency: Record<number, number>;
}

export interface TrainingAudit30d {
  startDate: string;
  endDate: string;
  totalRides: number;
  totalHours: number;
  avgWeeklyHours: number;
  totalDistanceKm: number;
  totalElevationM: number;
  totalKj: number;
  totalTss: number;
  avgWeeklyTss: number;
  qualityCount: number;
  longestRideMin: number;
  avgDecouplingPct: number | null;
  statusTag: string;
  coachOpeningInsight: string;
  weeklyBuckets: Array<{
    label: string;
    rides: number;
    hours: number;
    tss: number;
    quality: number;
  }>;
  stimulusBreakdown: Record<string, number>;
  cpPeaks: Array<{
    key: string;
    label: string;
    watts: number;
    wKg: number;
    pctFtp: number;
    date: string;
  }>;
  keyRides: Array<{
    id: string;
    date: string;
    name: string;
    durationMin: number;
    distanceKm: number;
    elevationM: number;
    npWatts: number;
    intensityFactor: number;
    tss: number;
    workKj: number;
    stimulusClass: string;
    countsAsQuality: boolean;
    decouplingPct: number | null;
    workBlockSummary: string;
  }>;
  /** Extended 90-day training volume + 3-month progression + 90-day CP curve */
  window90d?: {
    startDate: string;
    endDate: string;
    totalRides: number;
    totalHours: number;
    avgWeeklyHours: number;
    totalDistanceKm: number;
    totalElevationM: number;
    totalKj: number;
    totalTss: number;
    avgWeeklyTss: number;
    qualityCount: number;
    longestRideMin: number;
    avgDecouplingPct: number | null;
    loadTrendLabel: string;
    monthlyBuckets: Array<{
      label: string;
      rides: number;
      hours: number;
      tss: number;
      quality: number;
    }>;
    cpPeaks90d: Array<{
      key: string;
      label: string;
      watts: number;
      wKg: number;
      pctFtp: number;
      date: string;
    }>;
  };
  /** Comprehensive 90-day physiological ability, eFTP & 6-dimension limiter assessment */
  abilityProfile?: {
    estimatedFtp: number | null;
    ftpGapWatts: number | null;
    riderType: string;
    overallScore: number;
    overallPercentile: number;
    strength: {
      key: HexagonDimensionKey;
      label: string;
      shortLabel: string;
      score: number;
      percentile: number;
      rawValue: number;
      rawUnit: string;
    };
    limiter: {
      key: HexagonDimensionKey;
      label: string;
      shortLabel: string;
      score: number;
      percentile: number;
      rawValue: number;
      rawUnit: string;
      recommendedTags: string[];
    };
    secondaryLimiter: {
      key: HexagonDimensionKey;
      label: string;
      shortLabel: string;
      score: number;
      percentile: number;
      rawValue: number;
      rawUnit: string;
      recommendedTags: string[];
    };
    dimensions: Array<{
      key: HexagonDimensionKey;
      shortLabel: string;
      score: number;
      percentile: number;
    }>;
    prescriptionHeadline: string;
  };
  /** 90-day personal riding schedule, weekday-vs-weekend duration & habitual riding days fingerprint */
  habitProfile?: RiderHabitProfile;
}

export interface PlanDaySnapshot {
  dayType: DayType;
  title: string;
  purpose: string;
  stimulusTag: string;
  workoutId?: string;
  workout?: Workout;
  nutrition: NutritionDayPlan;
  coachNote?: string;
}

export interface PlanDayItem {
  date: string; // YYYY-MM-DD
  weekday: number; // 1-7
  weekIndex: number;
  phase: PlanPhase;
  dayType: DayType;
  title: string;
  purpose: string;
  stimulusTag: string;
  workoutId?: string;
  workout?: Workout;
  nutrition: NutritionDayPlan;
  replacedByActivityId?: string;
  replacementReason?: string;
  preReplacementSnapshot?: PlanDaySnapshot;
  icuSyncedWorkoutId?: string;
  icuSyncedNoteId?: string;
}

export interface TrainingPlan {
  id: string;
  createdAt: string;
  input: RacePlanInput;
  totalWeeks: number;
  phases: { phase: PlanPhase; label: string; weeks: number; focus: string }[];
  days: PlanDayItem[];
  aiCoachBrief?: string;
  aiModelUsed?: string;
  /** True only after the rider explicitly applies this plan onto the Training Calendar */
  appliedToCalendar?: boolean;
  appliedAt?: string | null;
  /** Keys (`${activityId}:${targetReplaceDate}`) explicitly dismissed by the user */
  dismissedDynamicAlertKeys?: string[];
  lastAppliedReplacement?: {
    targetDate: string;
    activityId: string;
    originalTitle: string;
    replacedTitle: string;
    appliedAt: string;
  } | null;
  dynamicAdjustmentAlert?: {
    activityId: string;
    activityName: string;
    activityDate: string;
    clusterSummary: string;
    suggestedAction: string;
    targetReplaceDate: string;
    gapDays?: number;
    reasonType?: 'same_day' | 'back_to_back' | 'heavy_load_48h' | 'weekly_quota';
  } | null;
}

export type StravaWritebackTemplate =
  | 'compact'
  | 'detailed'
  | 'climb_blocks'
  | 'social_minimal'
  | 'custom';

export type NutritionGoal = 'fat_loss' | 'maintain' | 'performance';

export type MealSlot = 'breakfast' | 'lunch' | 'dinner' | 'ride_fuel' | 'snack';

export interface FoodItemEstimate {
  name: string;
  portion: string;
  kcal: number;
  carbG: number;
  proteinG: number;
  fatG: number;
  source?: 'custom' | 'ai' | 'builtin';
}

export interface CustomFoodLinkedMicro {
  key: MicronutrientKey;
  amountText?: string;
}

export interface CustomFoodItem {
  id: string;
  name: string;
  unit: string;
  kcal: number;
  carbG: number;
  proteinG: number;
  fatG: number;
  /** Optional micronutrients automatically checked off whenever this food/combo is logged */
  linkedMicronutrients?: CustomFoodLinkedMicro[];
  updatedAt: string;
}

export type CustomFuelProductKind =
  | 'isotonic_gel'
  | 'high_carb_gel'
  | 'caffeine_gel'
  | 'drink_mix'
  | 'solid_bar';

export interface CustomFuelProduct {
  id: string;
  name: string;
  kind: CustomFuelProductKind;
  carbG: number;
  kcal: number;
  sodiumMg: number;
  caffeineMg: number;
  inStock: boolean;
}

export interface WorkoutFuelingPackItem {
  name: string;
  kind: CustomFuelProductKind;
  count: number;
  carbG: number;
  sodiumMg: number;
  caffeineMg: number;
}

export interface WorkoutFuelingTimelineStep {
  minuteLabel: string;
  phaseAnchor: string;
  itemText: string;
  carbG: number;
  isCaffeine?: boolean;
  caffeineMg?: number;
}

export interface WorkoutFuelingDietaryConstraints {
  avoidCaffeine: boolean;
  giSensitive: boolean;
  fructoseSensitive: boolean;
  lactoseFree: boolean;
  eveningRider: boolean;
  fatLossGoal: boolean;
  notesZh: string[];
  notesEn: string[];
  /** Compact canonical cache-key segment; `'none'` when no personal constraint applies. */
  signature: string;
}

export interface WorkoutFuelingPlan {
  needsCarbs: boolean;
  usingDefaultPantry: boolean;
  sourceLabel: string;
  packItems: WorkoutFuelingPackItem[];
  packSummary: string;
  totalCarbG: number;
  bottles: number;
  fluidMl: number;
  sodiumMg: number;
  caffeineMg: number;
  timeline: WorkoutFuelingTimelineStep[];
  rationale: string;
  caffeineSafetyNote: string | null;
  /** Compact factual labels reflecting personalized CoachBrain constraints applied to this plan. */
  appliedConstraints?: string[];
  cached: boolean;
  live: boolean;
  cacheKey?: string;
}

export interface MealLogEntry {
  id: string;
  date: string; // YYYY-MM-DD
  slot: MealSlot;
  rawText: string;
  items: FoodItemEstimate[];
  totalKcal: number;
  carbG: number;
  proteinG: number;
  fatG: number;
  aiNote?: string;
  createdAt: string;
}

export interface DailyNutritionBudget {
  date: string;
  goal: NutritionGoal;
  goalLabel: string;
  dayType: DayType;
  dayTypeLabel: string;
  nonTrainingMidKcal: number;
  nonTrainingLowKcal: number;
  nonTrainingHighKcal: number;
  trainingKj: number;
  movingSec: number;
  workSource: string;
  maintenanceLowKcal: number;
  maintenanceHighKcal: number;
  /** Negative for deficit (fat_loss), 0 for maintain, positive for surplus (performance) */
  deltaKcal: number;
  deficitExplanation: string;
  targetKcal: number;
  targetLowKcal: number;
  targetHighKcal: number;
  proteinTargetG: number;
  proteinLowG: number;
  proteinHighG: number;
  fatTargetG: number;
  fatLowG: number;
  fatHighG: number;
  carbTargetG: number;
  carbLowG: number;
  carbHighG: number;
  carbGPerKg: number;
  proteinGPerKg?: number;
  fatGPerKg?: number;
  /** Concise day-type macro split cue (e.g. "低碳 · 高蛋白 · 稳激素脂肪") */
  macroStrategyZh?: string;
  macroStrategyEn?: string;
  rideFuelCarbLowG: number;
  rideFuelCarbHighG: number;
  rideFuelTip: string;
  longRideRuleApplied: boolean;
  /** Whether dynamic deficit protection (0 deficit on quality workout days) is active in fat_loss mode */
  dynamicDeficitProtectQuality?: boolean;
  /** Optional user-configured custom kcal delta (e.g. -400) */
  customDeficitKcal?: number | null;
  /** Previous full-day steps used for NEAT estimation if available */
  prevDayStepsUsed?: number | null;
}

export type BuiltinMicronutrientKey =
  | 'sodium'
  | 'iron'
  | 'magnesium'
  | 'vitamin_d'
  | 'creatine'
  | 'caffeine';

export type MicronutrientKey = BuiltinMicronutrientKey | (string & {});

export interface CustomDailySupplement {
  id: string;
  name: string;
  dose: string;
  active: boolean;
  dailyReminder?: boolean;
}

export interface MicronutrientLogEntry {
  id: string;
  date: string; // YYYY-MM-DD
  key: MicronutrientKey;
  label: string;
  amountText: string;
  timing?: 'morning' | 'pre_ride' | 'on_bike' | 'evening';
  source: 'tap' | 'chat';
  createdAt: string;
}

export interface WeeklyEffortPayoffSummary {
  /** Unique days in the last 7d with >=1 user check-in (meal, micronutrient, leg-feel, or strength) */
  activeRecordDays7d: number;
  milestoneTargetDays: number;
  unlocked5d: boolean;
  mealDays7d: number;
  fullLoggedMealDays7d: number;
  feelCheckinCount7d: number;
  microDays7d: number;
  strengthDays7d: number;
  rides7d: number;
  qualityRides7d: number;
  totalRideKj7d: number;
  /** Cumulative negative calorie deficit banked on logged rest/easy days over the last 7d (e.g. -1420) */
  netDeficitBankedKcal7d: number;
  /** Equivalent grams of pure adipose fat (~7.7 kcal/g) when netDeficitBankedKcal7d < -150 */
  estimatedPureFatG7d: number;
  /** True when the rider logged 'heavy' leg feel and smartly rested or rode easy afterward */
  smartRestraintDetected: boolean;
  headlineZh: string;
  headlineEn: string;
  coachAffirmationZh: string;
  coachAffirmationEn: string;
}

export type CoachOnboardingFocus = 'boost_ftp' | 'watts_safe_fat_loss' | 'race_prep';
export interface DailyNutritionDashboard {
  date: string;
  budget: DailyNutritionBudget;
  meals: MealLogEntry[];
  customFoods: CustomFoodItem[];
  consumed: {
    kcal: number;
    carbG: number;
    proteinG: number;
    fatG: number;
  };
  remaining: {
    kcal: number;
    carbG: number;
    proteinG: number;
    fatG: number;
  };
  dayActivities: Array<{
    id: string;
    name: string;
    movingSec: number;
    workKj: number;
    npWatts: number;
    countsAsQuality: boolean;
  }>;
  plannedWorkoutTitle?: string;
  tomorrowWorkoutTitle?: string;
  todayStrengthName?: string;
  /** Pending scheduled/planned ride on this date (NOT added to calorie budget unless user explicitly previews it) */
  plannedRideEstimate?: {
    title: string;
    kj: number;
    durationMin: number;
    included: boolean;
    isQuality?: boolean;
  };
  micronutrients?: MicronutrientLogEntry[];
  customDailySupplements?: CustomDailySupplement[];
  inferredIronFromMeals?: boolean;
  yesterdayMicronutrientKeys?: MicronutrientKey[];
  /** Distinct days each micronutrient was logged in the past 7 days (excluding current date) */
  recentMicronutrientDays7d?: Partial<Record<MicronutrientKey, number>>;
  /** Explicit daily in-app reminder keys active in global Coach Brain (`diet.reminder_<key>`) */
  activeReminderKeys?: MicronutrientKey[];
  micronutrientHint?: string | null;
  /** User's saved dietary preferences, intolerances, fueling habits & body-comp goals from global Coach Brain */
  nutritionPreferences?: Array<{
    key: string;
    category: 'diet_micronutrient' | 'goal' | 'preference';
    summaryZh: string;
    summaryEn: string;
  }>;
  /** Rolling 7-day effort & fat-loss payoff ledger + coach emotional affirmation */
  weeklyPayoff?: WeeklyEffortPayoffSummary;
}

export interface StravaWritebackSettings {
  enabled: boolean;
  template: StravaWritebackTemplate;
  position: 'append' | 'prepend';
  onlyCycling: boolean;
  includeSignature: boolean;
  includeShareLink: boolean;
  /** Include deterministic load & execution summary in the Strava writeback block (default true) */
  includeCoachNote?: boolean;
  customTemplate?: string;
}

export interface FtpEstimateCandidate {
  id: string;
  method: string;
  durationLabel: string;
  rawWatts: number;
  factorLabel: string;
  estimatedFtp: number;
  activityId: string;
  activityDate: string;
  activityName: string;
  windowRange?: string;
  rideMeta?: string;
  tier: 'primary' | 'model' | 'secondary' | 'fallback';
  note?: string;
}

export interface FtpZoneBand {
  zone: string;
  label: string;
  minW: number;
  maxW: number;
}

export interface FtpEstimateReport {
  lookbackDays: number;
  startDate: string;
  endDate: string;
  ridesScanned: number;
  ridesWithStreams: number;
  currentFtp: number;
  currentWKg: number;
  estimatedFtp: number | null;
  estimatedWKg: number | null;
  deltaWatts: number;
  deltaPct: number;
  wPrimeKj: number | null;
  confidence: 'high' | 'medium' | 'low' | 'insufficient';
  confidenceLabel: string;
  suggestedAction: 'upgrade' | 'keep' | 'adjust_down' | 'need_more_data';
  explanation: string;
  primaryAnchorId: string | null;
  candidates: FtpEstimateCandidate[];
  excludedSubmaximalNote?: string | null;
  zonesCurrent: FtpZoneBand[];
  zonesEstimated: FtpZoneBand[];
}

export interface FtpSyncTargetsStatus {
  icu: {
    connected: boolean;
    authType?: 'oauth' | 'api_key';
    athleteName?: string;
    hasWriteScope: boolean;
    remoteFtp?: number | null;
    remoteIndoorFtp?: number | null;
  };
  strava: {
    connected: boolean;
    apiWriteSupported: false;
    note: string;
  };
}

export interface FtpSyncResponse {
  ok: boolean;
  profile: AthleteProfile;
  icuSync: {
    attempted: boolean;
    synced: boolean;
    needsReauth?: boolean;
    verifiedFtp?: number | null;
    verifiedIndoorFtp?: number | null;
    error?: string;
  };
}

export interface CoachMemoryProfile {
  workSchedule: 'standard' | 'big_small_week' | 'flexible';
  outdoorStyle: 'feel_outdoor_structured_indoor' | 'structured_everywhere' | 'mostly_indoor';
  taperPreference: 'keep_sharpness' | 'standard_taper';
  minHardIntervalHours: number;
  strengthDays: number[];
  allowTwoRidesPerDay: boolean;
  cycleSensitive: boolean;
  customNotes: string;
  updatedAt?: string;
}

export interface TodayCoachRecommendation {
  date: string;
  readinessLevel: 'go' | 'adjust' | 'recover' | 'outdoor_flex';
  readinessLabel: string;
  verdictTitle: string;
  difficultyScore: number; // 1-10
  expectedLegFeel: string;
  coachRationale: string;
  outdoorTip?: string | null;
  plannedTitle?: string | null;
  recommendedWorkouts: Workout[];
}

export interface CoachChatSavedCustomFood {
  id: string;
  name: string;
  unit: string;
  kcal: number;
  linkedMicronutrients?: CustomFoodLinkedMicro[];
}

export interface CoachChatLoggedMeal {
  mealId: string;
  date: string;
  slot: MealSlot;
  rawText: string;
  items?: FoodItemEstimate[];
  totalKcal: number;
  carbG: number;
  proteinG: number;
  fatG: number;
  aiNote?: string;
  source?: 'ai' | 'custom' | 'fallback';
  /** True when this turn amended an existing meal entry in-place rather than inserting a new row. */
  amended?: boolean;
  /** Snapshot before amendment so clicking Undo restores the previous values instead of deleting the meal. */
  previousSnapshot?: {
    slot: MealSlot;
    rawText: string;
    items: FoodItemEstimate[];
    totalKcal: number;
    carbG: number;
    proteinG: number;
    fatG: number;
    aiNote?: string;
  };
  undone?: boolean;
  savedCustomFood?: CoachChatSavedCustomFood;
}

export interface CoachChatLoggedStrength {
  strengthId: string;
  date: string;
  focus: StrengthActivityRecord['focus'];
  durationMin: number;
  name: string;
  rpe?: number | null;
  feel?: 'easy' | 'normal' | 'sore' | null;
  bonusKcal: number;
  bonusProteinG: number;
  undone?: boolean;
}

export interface CoachChatLoggedMicronutrients {
  date: string;
  entries: Array<{
    id: string;
    key: MicronutrientKey;
    label: string;
    amountText: string;
  }>;
  warningHint?: string | null;
  undone?: boolean;
}

export interface CoachChatScheduledCalendarEntry {
  itemId: string;
  date: string;
  title: string;
  durationMin: number;
  category: Workout['category'];
  npPct: number;
  workout: Workout;
}

export interface CoachChatScheduledCalendar {
  addedItems: CoachChatScheduledCalendarEntry[];
  clearedDates: string[];
  /** Hidden `plan_override` skipped tombstones created to clear applied plan days (removed on undo). */
  clearedOverrideIds?: string[];
  previousItems?: ScheduledWorkoutItem[];
  undone?: boolean;
}

export type FatigueTriggerKind = 'high_rpe' | 'strength_legs';

export interface FatigueDowngradeRecord {
  id: string;
  triggerKey: string;
  triggerKind: FatigueTriggerKind;
  targetDate: string; // YYYY-MM-DD
  isTomorrow: boolean;
  targetOrigin: 'scheduled' | 'race_plan';
  appliedScheduledId: string;
  previousScheduledItem?: ScheduledWorkoutItem | null;
  originalTitle: string;
  originalCategory: string;
  originalWorkout: Workout;
  originalIcuSyncedWorkoutId?: string | null;
  downgradedIcuEventId?: string | null;
  icuSynced: boolean;
  icuError?: string | null;
  appliedAt: string;
}

export type CoachReplyFeedbackReason =
  | 'data_wrong'
  | 'too_conservative_or_hard'
  | 'schedule_mismatch';

export interface CoachReplyFeedback {
  rating: 'up' | 'down';
  reason?: CoachReplyFeedbackReason;
  at: string;
}

export interface CoachReplyStatusChip {
  label: string;
  value: string;
  tone?: 'good' | 'caution' | 'alert' | 'neutral';
}

export interface CoachPlanPreset {
  goalMode: CoachGoalMode;
  targetLimiter?: HexagonDimensionKey;
  durationWeeks?: number;
  stimulusEmphasis?: PlanStimulusEmphasis;
  weeklyHours?: number;
  availableDays?: number[];
  planName?: string;
}

export interface CoachChatFuelingCardData {
  workoutName: string;
  durationMin: number;
  needsCarbs: boolean;
  usingDefaultPantry: boolean;
  sourceLabel: string;
  packItems: WorkoutFuelingPackItem[];
  packSummary: string;
  totalCarbG: number;
  carbGPerHour: number;
  totalKcal?: number;
  bottles: number;
  fluidMl: number;
  sodiumMg: number;
  caffeineMg: number;
  timeline: WorkoutFuelingTimelineStep[];
  rationale: string;
  caffeineSafetyNote?: string | null;
  appliedConstraints?: string[];
  loggedToMeal?: boolean;
}

export interface CoachChatWeekPlanDay {
  date: string; // YYYY-MM-DD
  weekday: number; // 1=Mon..7=Sun
  title: string;
  category?: string;
  durationMin: number;
  tss: number;
  isRest: boolean;
  workout?: Workout | null;
}

export interface CoachChatWeekPlanCardData {
  weekLabel: string;
  startDate: string; // Monday YYYY-MM-DD
  endDate: string; // Sunday YYYY-MM-DD
  totalTss: number;
  totalDurationMin: number;
  days: CoachChatWeekPlanDay[];
  source: 'scheduled' | 'plan_preview';
  planId?: string | null;
  applied?: boolean;
}

export interface CoachChatRideReviewCardData {
  activityId: string;
  date: string;
  name: string;
  movingSec: number;
  distanceKm: number;
  elevationM: number;
  npWatts: number;
  intensityFactor: number;
  tss: number;
  workKj: number;
  avgHr?: number | null;
  decouplingPct?: number | null;
  ef?: number | null;
}

export interface CoachChatProfileUpdateSnapshot {
  ftp: number;
  weightKg: number;
  nutritionGoal: NutritionGoal;
  customDeficitKcal: number | null;
}

export interface CoachChatProfileUpdateReceipt {
  before: CoachChatProfileUpdateSnapshot;
  after: CoachChatProfileUpdateSnapshot;
  changes: Array<{
    field: 'ftp' | 'weightKg' | 'nutritionGoal' | 'customDeficitKcal';
    labelZh: string;
    labelEn: string;
    fromText: string;
    toText: string;
  }>;
  undone?: boolean;
}

export interface CoachChatPlanPreviewCardData {
  planId: string;
  planName: string;
  goalMode: CoachGoalMode;
  targetLimiter?: HexagonDimensionKey;
  stimulusEmphasis?: PlanStimulusEmphasis;
  totalWeeks: number;
  weeklyHours: number;
  startDate: string;
  endDate: string;
  phases: Array<{ phase: PlanPhase; label: string; weeks: number }>;
  applied?: boolean;
  week1?: CoachChatWeekPlanCardData | null;
}

export interface CoachReplyChoiceOption {
  id: 'A' | 'B' | 'C';
  title: string;
  detail: string;
  recommended?: boolean;
  sendText: string;
  /** Optional action mode so confirming A/B can hit a fast path without a second LLM call */
  actionKind?: 'workout' | 'plan_generate' | 'custom_text';
  /** Optional catalog workout ID bound to this option so the card can preview its power profile */
  workoutId?: string | null;
  /** Server-hydrated Workout preview payload for side-by-side comparison */
  workout?: Workout | null;
  /** Target YYYY-MM-DD when previewing/scheduling this option's workout */
  targetDate?: string | null;
  /** Optional periodization preset when actionKind === 'plan_generate' */
  planPreset?: CoachPlanPreset | null;
}

export interface CoachStructuredCard {
  statusChips?: CoachReplyStatusChip[];
  options?: CoachReplyChoiceOption[];
  bailoutRule?: string | null;
  fuelingPlan?: CoachChatFuelingCardData | null;
  weekPlan?: CoachChatWeekPlanCardData | null;
  rideReview?: CoachChatRideReviewCardData | null;
}

export interface CoachChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  /** Feishu-style single emoji reaction stuck by the coach onto the rider's message bubble */
  coachReaction?: string | null;
  /** Whether the rider tapped the coach's Feishu reaction pill to echo +1 */
  userReactionEchoed?: boolean;
  /** Optional 1-second 👍 / 👎 rider quality feedback on an assistant reply */
  userFeedback?: CoachReplyFeedback | null;
  intent?: 'meal_log' | 'ride_review' | 'workout_recommend' | 'plan_adjust' | 'general_coach';
  /** Optional scannable status chips, interactive A/B options, and adjustment cue */
  structuredCard?: CoachStructuredCard | null;
  fuelingPlan?: CoachChatFuelingCardData | null;
  weekPlan?: CoachChatWeekPlanCardData | null;
  rideReview?: CoachChatRideReviewCardData | null;
  profileUpdated?: CoachChatProfileUpdateReceipt | null;
  generatedPlanPreview?: CoachChatPlanPreviewCardData | null;
  loggedMeal?: CoachChatLoggedMeal | null;
  loggedStrength?: CoachChatLoggedStrength | null;
  loggedCrossSport?: CoachChatLoggedCrossSport | null;
  loggedMicronutrients?: CoachChatLoggedMicronutrients | null;
  savedCustomFood?: CoachChatSavedCustomFood | null;
  scheduledCalendar?: CoachChatScheduledCalendar | null;
  recommendedWorkout?: Workout | null;
  recommendedTargetDate?: string | null;
  memoryUpdated?: boolean;
  memorySavedSummaries?: string[];
  proGateCard?: boolean;
}

export interface CoachChatQuota {
  used: number;
  limit: number;
  remaining: number;
  isPro: boolean;
  date: string;
  /** Remaining cumulative honeymoon turns before Free tier tightens to 1 turn/day. */
  honeymoonRemaining?: number;
}

export interface WellnessSnapshot {
  date: string; // YYYY-MM-DD
  hrv?: number | null;
  restingHr?: number | null;
  sleepHours?: number | null;
  sleepScore?: number | null;
  readiness?: number | null;
  ctl?: number | null;
  atl?: number | null;
  weightKg?: number | null;
  bodyFatPct?: number | null;
  steps?: number | null;
  menstrualPhase?: string | null;
  soreness?: number | null;
  fatigue?: number | null;
}

export interface StrengthActivityRecord {
  id: string;
  date: string; // YYYY-MM-DD
  startEpochSec?: number;
  durationMin: number;
  name: string;
  focus: 'lower_body' | 'upper_core' | 'full_body';
  rpe?: number | null;
  feel?: 'easy' | 'normal' | 'sore' | null;
  source: 'icu' | 'strava' | 'chat' | 'manual';
}

export type CrossSportKind = 'run' | 'swim' | 'other_endurance';

export interface CrossSportActivityRecord {
  id: string;
  date: string; // YYYY-MM-DD
  startEpochSec?: number;
  sport: CrossSportKind;
  rawSportType?: string;
  name: string;
  durationMin: number;
  distanceKm?: number | null;
  tss: number;
  estKcal: number;
  avgHr?: number | null;
  rpe?: number | null;
  isQuality?: boolean;
  isStravaDerived?: boolean;
  source: 'icu' | 'strava' | 'chat' | 'manual';
}

export interface CoachChatLoggedCrossSport {
  crossId: string;
  date: string;
  sport: CrossSportKind;
  name: string;
  durationMin: number;
  distanceKm?: number | null;
  tss: number;
  estKcal: number;
  rpe?: number | null;
  isQuality?: boolean;
  undone?: boolean;
}

export type CoachFactCategory =
  | 'chrono_schedule'
  | 'health_injury'
  | 'diet_micronutrient'
  | 'strength'
  | 'gear_sensor'
  | 'preference'
  | 'goal';

export interface CoachBrainFact {
  key: string;
  category: CoachFactCategory;
  summaryZh: string;
  summaryEn: string;
  structuredValue?: Record<string, unknown>;
  confidence: 'inferred' | 'confirmed';
  sourcePlugin: string;
  updatedAt: string;
}

export interface CoachCorrectionEntry {
  id: string;
  topic: 'endurance_60m' | 'ftp' | 'recovery' | 'sleep' | 'nutrition' | 'strength' | 'sensor' | 'other';
  retractedClaim: string;
  verifiedTruth: string;
  ruleForAllSurfaces: string;
  sourcePlugin: string;
  createdAt: string;
  active: boolean;
}

export interface CoachEpisodicEntry {
  date: string; // YYYY-MM-DD
  tag: 'ride' | 'nutrition' | 'strength' | 'sleep_wellness' | 'symptom' | 'plan_change';
  summary: string;
  sourcePlugin: string;
  /** Stable idempotent key for in-place updates (e.g. `feel:<activityId>`). */
  episodeKey?: string;
  activityId?: string;
}

export interface CoachActiveState {
  stateKey:
    | 'lower_body_doms'
    | 'injury_knee_protect'
    | 'luteal_phase'
    | 'glycogen_depleted'
    | 'micronutrient_iron_watch'
    | 'pre_test_eccentric_ban';
  labelZh: string;
  labelEn: string;
  severity: 'info' | 'adjust' | 'redline';
  createdAtDate: string;
  expiresAtDate: string;
  sourcePlugin: string;
  meta?: Record<string, unknown>;
}

export interface CoachPendingFollowUp {
  targetDate: string; // YYYY-MM-DD
  priority: number;
  eyebrowZh?: string;
  eyebrowEn?: string;
  questionZh: string;
  questionEn?: string;
  chipsZh: string[];
  chipsEn?: string[];
  sourcePlugin: string;
}

export interface CoachPendingLoopCalendarOp {
  action: 'schedule' | 'clear';
  date: string;
  focus?: 'recovery' | 'endurance' | 'tempo' | 'sweetspot' | 'threshold' | 'vo2max' | 'anaerobic' | 'sprint';
  durationMin?: number;
  title?: string;
  note?: string;
}

export interface CoachPendingLoop {
  id: string;
  createdAtDate: string;
  targetDate: string; // YYYY-MM-DD
  expiresAtDate: string; // YYYY-MM-DD
  kind: 'agreed_workout' | 'ab_proposal' | 'recovery_checkpoint';
  workoutTitle?: string;
  summaryZh: string;
  summaryEn: string;
  optionA?: {
    labelZh: string;
    labelEn: string;
    ops: CoachPendingLoopCalendarOp[];
  };
  optionB?: {
    labelZh: string;
    labelEn: string;
    ops: CoachPendingLoopCalendarOp[];
  };
  followedUpRideId?: string | null;
  resolvedAt?: string | null;
}

export interface CoachBrainState {
  version: 1;
  updatedAt: string;
  facts: Record<string, CoachBrainFact>;
  correctionLedger: CoachCorrectionEntry[];
  episodicTimeline: CoachEpisodicEntry[];
  activeStates: Record<string, CoachActiveState>;
  pendingFollowUp?: CoachPendingFollowUp | null;
  pendingLoops?: CoachPendingLoop[];
  initialIcebreakerSeen?: boolean;
  /** True once the rider completed or dismissed the 30-second first-sync Coach Takeover card */
  onboardingTakeoverDone?: boolean;
}

export type CoachMemoryOp =
  | {
      op: 'upsert_fact';
      key: string;
      category: CoachFactCategory;
      summaryZh: string;
      summaryEn: string;
      structuredValue?: Record<string, unknown>;
      confidence?: 'inferred' | 'confirmed';
      sourcePlugin: string;
    }
  | {
      op: 'delete_fact';
      key: string;
      sourcePlugin: string;
    }
  | {
      op: 'retract_claim';
      topic: CoachCorrectionEntry['topic'];
      retractedClaim: string;
      verifiedTruth: string;
      ruleForAllSurfaces: string;
      sourcePlugin: string;
    }
  | {
      op: 'delete_correction';
      id: string;
      sourcePlugin: string;
    }
  | {
      op: 'append_episode';
      date: string;
      tag: CoachEpisodicEntry['tag'];
      summary: string;
      sourcePlugin: string;
      episodeKey?: string;
      activityId?: string;
    }
  | {
      op: 'set_active_state';
      stateKey: CoachActiveState['stateKey'];
      labelZh: string;
      labelEn: string;
      severity: CoachActiveState['severity'];
      expiresAtDate: string;
      sourcePlugin: string;
      meta?: Record<string, unknown>;
    }
  | {
      op: 'clear_active_state';
      stateKey: string;
      sourcePlugin: string;
    }
  | {
      op: 'set_followup_hook';
      followUp: CoachPendingFollowUp;
    }
  | {
      op: 'upsert_pending_loop';
      loop: CoachPendingLoop;
    }
  | {
      op: 'resolve_pending_loop';
      id: string;
      followedUpRideId?: string;
    };

export interface ProgressCpComparisonRow {
  key: string;
  label: string;
  recentWatts: number | null;
  recentWKg: number | null;
  recentDate?: string;
  recentActivityName?: string;
  baselineWatts: number | null;
  baselineWKg: number | null;
  baselineDate?: string;
  deltaWatts: number | null;
  deltaPct: number | null;
  isNewHigh: boolean;
}

export interface ProgressCompareReport {
  recentLabel: string;
  baselineLabel: string;
  recentRange: string;
  baselineRange: string;
  recentRides: number;
  baselineRides: number;
  baselineStreamedRides?: number;
  baselineInsufficient?: boolean;
  recentWeeklyHours: number;
  baselineWeeklyHours: number;
  recentEFtp: number | null;
  baselineEFtp: number | null;
  eFtpDeltaWatts: number | null;
  recentEf: number | null; // NP / avgHr aerobic efficiency (outlier-trimmed mean)
  baselineEf: number | null;
  efDeltaPct: number | null;
  recentEfCount?: number;
  baselineEfCount?: number;
  recentAvgDecoupling: number | null; // steady long-ride Pw:Hr decoupling (outlier-trimmed mean)
  baselineAvgDecoupling: number | null;
  recentDecouplingCount?: number;
  baselineDecouplingCount?: number;
  decouplingMinSamples?: number;
  highlights: string[];
  summary: string;
  cpRows: ProgressCpComparisonRow[];
}

export interface NutritionGapSuggestionOption {
  title: string;
  tag: string;
  items: Array<{
    name: string;
    portionLabel: string;
    kcal: number;
    carbG: number;
    proteinG: number;
    fatG: number;
    fromCustom?: boolean;
  }>;
  totalKcal: number;
  totalCarbG: number;
  totalProteinG: number;
  totalFatG: number;
  note: string;
}

export interface NutritionGapFillPlan {
  remaining: {
    kcal: number;
    carbG: number;
    proteinG: number;
    fatG: number;
  };
  headline: string;
  options: NutritionGapSuggestionOption[];
}

export interface RaceCarbLoadDay {
  dayLabel: string;
  timing: string;
  carbGPerKg: string;
  carbG: number;
  proteinG: number;
  fatG: number;
  totalKcal: number;
  focus: string;
}

export interface RaceCarbLoadPlan {
  weightKg: number;
  raceDurationMin: number;
  days: RaceCarbLoadDay[];
  gelPlan: {
    carbPerHourG: number;
    totalRideCarbG: number;
    gelCarbEachG: number;
    recommendedGels: number;
    schedule: string[];
  };
}

// ── CyclingHub Native Training Calendar Domain ────────────

export type ScheduledWorkoutSource = 'library' | 'custom' | 'today_coach' | 'plan_override' | 'icu_import';

export interface ScheduledWorkoutItem {
  id: string;
  date: string; // YYYY-MM-DD (UTC+8 local date)
  source: ScheduledWorkoutSource;
  workoutId?: string;
  workout: Workout;
  title: string;
  notes?: string;
  status?: 'planned' | 'completed' | 'skipped';
  completedActivityId?: string | null;
  icuSyncedWorkoutId?: string;
  lastSyncedAt?: string;
  lastExportedFormat?: 'fit' | 'zwo' | 'mrc' | 'erg';
  createdAt: string;
  updatedAt: string;
}

export interface CalendarPlannedEntry {
  id: string;
  date: string;
  origin: 'scheduled' | 'race_plan';
  sourceLabel: string;
  title: string;
  purpose?: string;
  dayType?: DayType;
  phase?: PlanPhase;
  weekIndex?: number;
  workout?: Workout;
  estimatedTss: number;
  estimatedKj: number;
  durationSec: number;
  status: 'planned' | 'completed' | 'skipped';
  completedActivityId?: string | null;
  icuSyncedWorkoutId?: string;
  notes?: string;
  lockedForFree?: boolean;
  longRideRuleApplied?: boolean;
  canUndoReplacement?: boolean;
  nutrition?: NutritionDayPlan;
}

export interface CalendarDayNutritionMini {
  kcal: number;
  carbLowG: number;
  carbHighG: number;
  longRideRuleApplied: boolean;
  workSource: string;
  fuellingTip?: string | null;
}

export interface CalendarWeekSummary {
  weekStart: string; // Monday YYYY-MM-DD
  weekEnd: string;   // Sunday YYYY-MM-DD
  actualSec: number;
  plannedSec: number;
  actualTss: number;
  plannedTss: number;
  actualKj: number;
  plannedKj: number;
  actualQualityCount: number;
  plannedQualityCount: number;
  completedPlanCount: number;
  totalPlanCount: number;
  /** Xert-inspired 3-band strain distribution (%) across low / threshold / high */
  strainSplit: {
    lowPct: number;
    thresholdPct: number;
    highPct: number;
  };
}

export interface CalendarRangePayload {
  from: string;
  to: string;
  today: string;
  activities: ActivityRecord[];
  strengthActivities?: StrengthActivityRecord[];
  plannedEntries: CalendarPlannedEntry[];
  nutritionByDate: Record<string, CalendarDayNutritionMini>;
  weekSummaries: CalendarWeekSummary[];
  hasActivePlan: boolean;
  planName?: string;
  raceDate?: string;
  hasDraftPlan?: boolean;
  draftPlanName?: string;
  /** Count of independent scheduled workouts with status === 'planned' from today onward (across all future dates). */
  futurePlannedCount?: number;
  /** Subset of futurePlannedCount that already have an Intervals.icu synced event ID. */
  futurePlannedIcuCount?: number;
}

// ── Periodic Reviews (Daily / Weekly / Monthly / Yearly) & Weekly Email Push ──

export type PeriodicReviewPeriod = 'daily' | 'weekly' | 'monthly' | 'yearly';

export interface PeriodicReviewBarPoint {
  label: string;
  value: number;
  unit?: string;
  peak?: boolean;
}

export interface PeriodicReviewRecordItem {
  labelZh: string;
  labelEn: string;
  subZh: string;
  subEn: string;
  valueText: string;
  activityId?: string;
}

export interface PeriodicEarnedPrItem {
  windowSec: 5 | 60 | 300 | 1200 | 3600;
  windowLabel: '5s' | '1m' | '5m' | '20m' | '60m';
  watts: number;
  wKg: number;
  kind: 'all_time_pr' | '90d_best';
  deltaWatts: number | null;
}

export interface PeriodicReviewEditorialMeta {
  riderTypeZh: string;
  riderTypeEn: string;
  overallPercentile: number;
  wKg: number;
  ftp: number;
  radarDimensions: Array<{
    key: HexagonDimensionKey;
    shortLabel: string;
    percentile: number;
  }>;
  rankBadgeZh: string;
  rankBadgeEn: string;
  contextLineZh: string;
  contextLineEn: string;
  headlineZh: string;
  headlineEn: string;
  coachCopyZh: string;
  coachCopyEn: string;
  posterHeadlineZh: string;
  posterHeadlineEn: string;
  chartTitleZh: string;
  chartTitleEn: string;
  chartPeakZh: string;
  chartPeakEn: string;
  bars: PeriodicReviewBarPoint[];
  records: PeriodicReviewRecordItem[];
  peakSummaryText: string;
  earnedPrs?: PeriodicEarnedPrItem[];
  peakWatts?: {
    w5s: number | null;
    w60s: number | null;
    w300s: number | null;
    w1200s: number | null;
  };
  sourceNoteZh?: string | null;
  sourceNoteEn?: string | null;
}

export interface WeeklyReportBannerInfo {
  weekKey: string; // ISO week e.g. "2026-W52"
  weekStart: string; // Monday YYYY-MM-DD
  weekEnd: string; // Sunday YYYY-MM-DD
  labelZh: string;
  labelEn: string;
  ridesCount: number;
  strengthCount: number;
  durationSec: number;
  totalTss: number;
  totalKj: number;
  completedPlannedCount: number;
  totalPlannedCount: number;
  dismissed: boolean;
  shouldShow: boolean;
}

export interface DailyReportBannerInfo {
  date: string; // YYYY-MM-DD (UTC+8 today)
  dailySig: string; // `${date}:${sortedRideIds.join(',')}`
  ridesCount: number;
  durationSec: number;
  totalTss: number;
  maxNpWatts: number | null;
  topWinBadgeZh: string | null;
  topWinBadgeEn: string | null;
  headlineZh: string;
  headlineEn: string;
  dismissed: boolean;
  shouldShow: boolean;
}

export interface RideReviewWinBadge {
  id: string;
  tone: 'gold' | 'emerald';
  badgeZh: string;
  badgeEn: string;
  praiseZh: string;
  praiseEn: string;
}

export interface ParsedRideReviewSections {
  verdict: string | null;
  observation: string | null;
  next: string | null;
  extra?: string | null;
}

export interface WeeklyEmailPrefsPayload {
  emailEnabled: boolean;
  dailyEnabled?: boolean;
  hasEmail: boolean;
  emailMasked: string | null;
  isPlaceholderEmail: boolean;
  providerConfigured: boolean;
  providerType: 'resend' | 'smtp' | 'none';
}

export interface PeriodicReviewRideItem {
  id: string;
  date: string;
  name: string;
  movingSec: number;
  distanceKm: number;
  elevationM: number;
  avgWatts: number;
  npWatts: number;
  intensityFactor: number;
  tss: number;
  workKj: number;
  avgHr: number | null;
  rpe?: number | null;
  feel?: ActivityRecord['subjectiveFeel'] | null;
  countsAsQuality: boolean;
  decouplingPct?: number | null;
  workBlocksSummary?: string | null;
  aiReviewSummary?: string | null;
  aiReviewText?: string | null;
  aiReviewSections?: ParsedRideReviewSections | null;
  aiReviewModel?: string | null;
  aiReviewIsDeterministic?: boolean;
  wins?: RideReviewWinBadge[];
  topSpotlightZh?: string | null;
  topSpotlightEn?: string | null;
}

export interface DailyReviewPayload {
  date: string;
  today: string;
  canGoNext: boolean;
  dailySig?: string;
  isMultiRide?: boolean;
  rides: PeriodicReviewRideItem[];
  plannedEntries: Array<{
    id: string;
    title: string;
    durationSec: number;
    estimatedTss: number;
    status: 'planned' | 'completed' | 'skipped';
    sourceLabel: string;
  }>;
  completedPlannedCount: number;
  totalPlannedCount: number;
  strengthActivities: StrengthActivityRecord[];
  nutrition: {
    targetKcal: number;
    consumedKcal: number;
    targetCarbG: number;
    consumedCarbG: number;
    targetProteinG: number;
    consumedProteinG: number;
    targetFatG: number;
    consumedFatG: number;
    mealsCount: number;
    goal: NutritionGoal;
  };
  headlineZh: string;
  headlineEn: string;
  dailySynthesisZh?: string;
  dailySynthesisEn?: string;
  topSpotlightZh?: string | null;
  topSpotlightEn?: string | null;
  editorial?: PeriodicReviewEditorialMeta;
}

export interface WeeklyReviewPayload {
  weekKey: string;
  weekStart: string;
  weekEnd: string;
  labelZh: string;
  labelEn: string;
  prevWeekKey: string;
  nextWeekKey: string;
  canGoNext: boolean;
  isCurrentWeek: boolean;
  ridesCount: number;
  prevRidesCount: number;
  durationSec: number;
  prevDurationSec: number;
  durationDeltaPct: number | null;
  totalTss: number;
  prevTss: number;
  tssDeltaPct: number | null;
  totalKj: number;
  prevKj: number;
  distanceKm: number;
  elevationM: number;
  completedPlannedCount: number;
  totalPlannedCount: number;
  strengthCount: number;
  maxNpWatts: number | null;
  maxNpRideName: string | null;
  zoneDistribution: {
    lowPct: number;
    thresholdPct: number;
    highPct: number;
    lowSec?: number;
    thresholdSec?: number;
    highSec?: number;
  };
  /** Canonical Z1–Z7 weekly time in seconds (rendered with `ZONE_COLORS`) */
  zoneSeconds?: Record<Zone, number>;
  peakHighlights: Array<{
    labelZh: string;
    labelEn: string;
    valueText: string;
    rideName?: string;
  }>;
  nutritionSummary: {
    loggedDays: number;
    avgKcal: number | null;
    avgCarbG: number | null;
    avgProteinG: number | null;
    avgTargetKcal: number | null;
    feelCount: number;
    soreCount: number;
    easyCount: number;
  };
  focusSummaryZh: string;
  focusSummaryEn: string;
  nextWeekFocusZh: string;
  nextWeekFocusEn: string;
  nextWeekPlannedCount: number;
  ctl: number | null;
  atl: number | null;
  tsb: number | null;
  editorial?: PeriodicReviewEditorialMeta;
}

export interface MonthlyReviewPayload {
  monthKey: string;
  monthStart: string;
  monthEnd: string;
  labelZh: string;
  labelEn: string;
  prevMonthKey: string;
  nextMonthKey: string;
  canGoNext: boolean;
  activeDays: number;
  ridesCount: number;
  strengthCount: number;
  durationSec: number;
  distanceKm: number;
  elevationM: number;
  totalTss: number;
  totalKj: number;
  completedPlannedCount: number;
  totalPlannedCount: number;
  /** Canonical Z1–Z7 monthly time in seconds (rendered with `ZONE_COLORS`) */
  zoneSeconds?: Record<Zone, number>;
  comparison: {
    baselineLabelZh: string;
    baselineLabelEn: string;
    recentEFtp: number | null;
    baselineEFtp: number | null;
    eFtpDeltaWatts: number | null;
    recentEf: number | null;
    baselineEf: number | null;
    efDeltaPct: number | null;
    improvedDims: Array<{ key: HexagonDimensionKey; labelZh: string; labelEn: string; percentile: number }>;
    weakestDimKey: HexagonDimensionKey | null;
    weakestDimLabelZh: string | null;
    weakestDimLabelEn: string | null;
    weakestDimPercentile: number | null;
  };
  summaryZh: string;
  summaryEn: string;
  editorial?: PeriodicReviewEditorialMeta;
}

export interface YearlyReviewPayload {
  year: number;
  yearStart: string;
  yearEnd: string;
  labelZh: string;
  labelEn: string;
  prevYear: number;
  nextYear: number;
  canGoNext: boolean;
  availableYears: number[];
  activeDays: number;
  daysInPeriod: number;
  attendancePct: number;
  ridesCount: number;
  strengthCount: number;
  durationSec: number;
  distanceKm: number;
  elevationM: number;
  everests: number;
  totalTss: number;
  totalKj: number;
  fatEquivKg: number;
  prevYearDistanceKm: number | null;
  yoyDistDeltaKm: number | null;
  yoyDistDeltaPct: number | null;
  stravaLinkedCount: number;
  icuOnlyCount: number;
  stravaLinkedDistKm: number;
  icuOnlyDistKm: number;
  monthlySeries: Array<{
    month: number;
    label: string;
    distKm: number;
    hours: number;
    elevationM: number;
    tss: number;
    ridesCount: number;
  }>;
  peakWatts: {
    w5s: number | null;
    w60s: number | null;
    w300s: number | null;
    w1200s: number | null;
  };
  editorial: PeriodicReviewEditorialMeta;
}
