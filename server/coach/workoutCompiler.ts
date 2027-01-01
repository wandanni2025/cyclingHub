/**
 * Deterministic Structured Workout Compiler (`server/coach/workoutCompiler.ts`).
 *
 * Pure mathematical compiler (strictly ZERO regexes) that turns a structured tool spec
 * (`StructuredWorkoutSpec` / `StructuredSetSpec[]`) into:
 *   1. A ready-to-save, Intervals.icu / Zwift / Garmin / FIT-compatible `Workout`
 *      with exact `%FTP` blocks, `preview_bars`, `duration_seconds`, and 4th-power `normalized_power_pct`.
 *   2. A compact, athlete-watt-explicit `CompiledWorkoutReceipt` returned immediately to the LLM
 *      so coach prose and calendar/head-unit blocks are 100% locked to the exact same source of truth.
 */
import {
  expandBlocks,
  type PreviewBarTuple,
  type Workout,
  type WorkoutBlock,
} from '../../src/types.ts';

export type StructuredSetCategory =
  | 'recovery'
  | 'endurance'
  | 'tempo'
  | 'sweetspot'
  | 'threshold'
  | 'vo2max'
  | 'anaerobic'
  | 'sprint';

export type StructuredSetStyle =
  | 'steady'
  | 'over_under'
  | 'micro_40_20'
  | 'micro_30_15'
  | 'sprint';

export type StructuredSetPlacement = 'early' | 'mid' | 'late';

export interface StructuredSetSpec {
  reps: number;
  workSec: number;
  restSec?: number;
  targetPctFtp?: number;
  category?: StructuredSetCategory;
  style?: StructuredSetStyle;
  // over_under specific
  overSec?: number;
  underSec?: number;
  overPctFtp?: number;
  underPctFtp?: number;
  // micro interval specific
  onSec?: number;
  offSec?: number;
  onPctFtp?: number;
  offPctFtp?: number;
  placement?: StructuredSetPlacement;
  label?: string;
}

export interface StructuredWorkoutSpec {
  date?: string;
  focus: StructuredSetCategory;
  durationMin: number;
  title?: string;
  note?: string;
  sets?: StructuredSetSpec[];
  basePctFtp?: number;
  warmupMin?: number;
  cooldownMin?: number;
  athleteFtp?: number;
  locale?: 'zh' | 'en';
}

export interface NormalizedSetSpec {
  reps: number;
  workSec: number;
  restSec: number;
  restPctFtp: number;
  targetPctFtp: number;
  category: StructuredSetCategory;
  style: StructuredSetStyle;
  placement: StructuredSetPlacement;
  label?: string;
  overSec?: number;
  underSec?: number;
  overPctFtp?: number;
  underPctFtp?: number;
  onSec?: number;
  offSec?: number;
  onPctFtp?: number;
  offPctFtp?: number;
}

export interface CompiledSetSummary {
  placement: StructuredSetPlacement;
  category: StructuredSetCategory;
  style: StructuredSetStyle;
  reps: number;
  workSec: number;
  restSec: number;
  targetPctFtp: number;
  targetWatts: number | null;
  restPctFtp: number;
  restWatts: number | null;
  overSec?: number;
  underSec?: number;
  overPctFtp?: number;
  underPctFtp?: number;
  onSec?: number;
  offSec?: number;
  onPctFtp?: number;
  offPctFtp?: number;
  formula: string;
}

export interface CompiledWorkoutReceipt {
  ok: true;
  date?: string;
  title: string;
  focus: StructuredSetCategory;
  totalDurationMin: number;
  npPctFtp: number;
  estimatedTss: number;
  athleteFtpW: number | null;
  warmupSummary: string;
  cooldownSummary: string;
  setsSummary: CompiledSetSummary[];
  baseZoneSummary: string | null;
  phaseTimeline: string[];
  blocksCompact: string;
}

export interface CompiledWorkoutResult {
  workout: Workout;
  receipt: CompiledWorkoutReceipt;
  normalizedSpec: {
    focus: StructuredSetCategory;
    durationMin: number;
    basePctFtp: number;
    sets: NormalizedSetSpec[];
  };
}

const VALID_CATEGORIES = new Set<StructuredSetCategory>([
  'recovery',
  'endurance',
  'tempo',
  'sweetspot',
  'threshold',
  'vo2max',
  'anaerobic',
  'sprint',
]);

const VALID_STYLES = new Set<StructuredSetStyle>([
  'steady',
  'over_under',
  'micro_40_20',
  'micro_30_15',
  'sprint',
]);

const VALID_PLACEMENTS = new Set<StructuredSetPlacement>(['early', 'mid', 'late']);

const CATEGORY_INTENSITY_RANK: Record<StructuredSetCategory, number> = {
  recovery: 0,
  endurance: 1,
  tempo: 2,
  sweetspot: 3,
  threshold: 4,
  vo2max: 5,
  anaerobic: 6,
  sprint: 7,
};

const CATEGORY_PCT_BOUNDS: Record<
  StructuredSetCategory,
  { min: number; max: number; def: number; cadence: number }
> = {
  recovery: { min: 0.42, max: 0.62, def: 0.52, cadence: 92 },
  endurance: { min: 0.55, max: 0.73, def: 0.66, cadence: 89 },
  tempo: { min: 0.75, max: 0.95, def: 0.84, cadence: 89 },
  sweetspot: { min: 0.84, max: 0.95, def: 0.9, cadence: 90 },
  threshold: { min: 0.88, max: 1.06, def: 0.96, cadence: 92 },
  vo2max: { min: 1.05, max: 1.35, def: 1.1, cadence: 95 },
  anaerobic: { min: 1.15, max: 1.65, def: 1.25, cadence: 98 },
  sprint: { min: 1.25, max: 2.0, def: 1.45, cadence: 105 },
};

const CATEGORY_LABEL_ZH: Record<StructuredSetCategory, string> = {
  recovery: '主动恢复',
  endurance: '有氧耐力',
  tempo: '节奏',
  sweetspot: '甜区',
  threshold: '阈值',
  vo2max: 'VO2',
  anaerobic: '无氧',
  sprint: '冲刺',
};

const CATEGORY_LABEL_EN: Record<StructuredSetCategory, string> = {
  recovery: 'Recovery',
  endurance: 'Endurance',
  tempo: 'Tempo',
  sweetspot: 'Sweet Spot',
  threshold: 'Threshold',
  vo2max: 'VO2max',
  anaerobic: 'Anaerobic',
  sprint: 'Sprint',
};

const PLACEMENT_LABEL_ZH: Record<StructuredSetPlacement, string> = {
  early: '前段',
  mid: '中段',
  late: '后程',
};

const PLACEMENT_LABEL_EN: Record<StructuredSetPlacement, string> = {
  early: 'Early',
  mid: 'Mid',
  late: 'Late',
};

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function safePositiveNumber(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function safeNonNegativeNumber(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/**
 * Normalizes a `%FTP` value that may arrive as either integer percent (e.g. `92`, `145`)
 * or decimal ratio (e.g. `0.92`, `1.45`) into a 2-decimal ratio.
 */
export function normalizePctFtp(raw: unknown): number | null {
  const n = safePositiveNumber(raw);
  if (n === null) return null;
  const ratio = n > 3 ? n / 100 : n;
  if (!Number.isFinite(ratio) || ratio < 0.3 || ratio > 2.5) return null;
  return round2(ratio);
}

function wattsFor(pctRatio: number, ftp: number | null): number | null {
  if (!ftp || !Number.isFinite(ftp) || ftp <= 0) return null;
  return Math.round(pctRatio * ftp);
}

function fmtSecCompact(sec: number): string {
  const s = Math.max(1, Math.round(sec));
  if (s >= 60 && s % 60 === 0) return `${s / 60}m`;
  if (s > 60) return `${Math.floor(s / 60)}m${s % 60}s`;
  return `${s}s`;
}

function fmtPctAndWatts(pctRatio: number, ftp: number | null): string {
  const pct = Math.round(pctRatio * 100);
  const w = wattsFor(pctRatio, ftp);
  return w !== null ? `${pct}% FTP (${w}W)` : `${pct}% FTP`;
}

function fmtPctInline(pctRatio: number, ftp: number | null): string {
  const pct = Math.round(pctRatio * 100);
  const w = wattsFor(pctRatio, ftp);
  return w !== null ? `${pct}% [${w}W]` : `${pct}%`;
}

function pickDefaultOverUnderCycle(workSec: number): { overSec: number; underSec: number } {
  if (workSec % 300 === 0) return { underSec: 180, overSec: 120 };
  if (workSec % 240 === 0) return { underSec: 150, overSec: 90 };
  if (workSec % 180 === 0) return { underSec: 120, overSec: 60 };
  return { underSec: 120, overSec: 60 };
}

function pickDefaultWorkSec(style: StructuredSetStyle, category: StructuredSetCategory): number {
  if (style === 'sprint' || category === 'sprint') return 30;
  if (style === 'micro_40_20' || style === 'micro_30_15') return 480;
  if (style === 'over_under') return 600;
  if (category === 'anaerobic') return 60;
  if (category === 'vo2max') return 180;
  if (category === 'threshold' || category === 'sweetspot' || category === 'tempo') return 900;
  return 600;
}

function pickDefaultRestSec(
  style: StructuredSetStyle,
  category: StructuredSetCategory,
  workSec: number,
  multiSetCount: number
): number {
  if (style === 'sprint' || category === 'sprint') {
    return multiSetCount > 1 ? 180 : 240;
  }
  if (style === 'micro_40_20' || style === 'micro_30_15') return 300;
  if (style === 'over_under') return workSec >= 600 ? 300 : 240;
  if (category === 'vo2max') {
    return clamp(Math.round(workSec / 30) * 30, 180, 360);
  }
  if (category === 'anaerobic') {
    return clamp(Math.round((workSec * 3) / 30) * 30, 180, 300);
  }
  if (workSec >= 900) return 300;
  if (workSec >= 480) return 240;
  return 180;
}

function normalizeCategory(raw: unknown, fallback: StructuredSetCategory): StructuredSetCategory {
  if (typeof raw === 'string') {
    const key = raw.trim().toLowerCase() as StructuredSetCategory;
    if (VALID_CATEGORIES.has(key)) return key;
  }
  return fallback;
}

/**
 * Pure structural sanitizer for `sets` arrays received from tool calls or JSON payloads.
 * Strictly zero regexes — validates enums and clamps numeric fields into safe physiological bounds.
 */
export function sanitizeStructuredSets(
  rawSets: unknown,
  fallbackFocus: StructuredSetCategory
): StructuredSetSpec[] {
  if (!Array.isArray(rawSets)) return [];
  const out: StructuredSetSpec[] = [];
  for (const entry of rawSets.slice(0, 6)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const obj = entry as Record<string, unknown>;

    const rawStyleStr = typeof obj.style === 'string' ? obj.style.trim().toLowerCase() : '';
    const hasOverUnderHints =
      safePositiveNumber(obj.overSec) !== null ||
      safePositiveNumber(obj.underSec) !== null ||
      normalizePctFtp(obj.overPctFtp) !== null ||
      normalizePctFtp(obj.underPctFtp) !== null;
    const rawOnSec = safePositiveNumber(obj.onSec);
    const rawOffSec = safePositiveNumber(obj.offSec);
    const hasMicroHints = rawOnSec !== null || rawOffSec !== null;

    const rawCat = typeof obj.category === 'string' ? obj.category.trim().toLowerCase() : '';
    const explicitCat = VALID_CATEGORIES.has(rawCat as StructuredSetCategory)
      ? (rawCat as StructuredSetCategory)
      : undefined;

    let style: StructuredSetStyle;
    if (VALID_STYLES.has(rawStyleStr as StructuredSetStyle)) {
      style = rawStyleStr as StructuredSetStyle;
    } else if (hasOverUnderHints) {
      style = 'over_under';
    } else if (hasMicroHints) {
      style =
        (rawOnSec ?? 40) <= 35 && (rawOffSec ?? 20) <= 18 ? 'micro_30_15' : 'micro_40_20';
    } else if (
      explicitCat === 'sprint' ||
      (explicitCat === 'anaerobic' && (safePositiveNumber(obj.workSec) ?? 60) <= 45)
    ) {
      style = 'sprint';
    } else {
      style = 'steady';
    }

    const inferredCat: StructuredSetCategory =
      explicitCat ??
      (style === 'sprint'
        ? 'sprint'
        : style === 'micro_40_20' || style === 'micro_30_15'
          ? 'vo2max'
          : style === 'over_under'
            ? 'threshold'
            : fallbackFocus);

    const rawReps = safePositiveNumber(obj.reps);
    const reps = clamp(Math.round(rawReps ?? 3), 1, 20);
    const rawWorkSec = safePositiveNumber(obj.workSec);
    const workSec = clamp(
      Math.round(rawWorkSec ?? pickDefaultWorkSec(style, inferredCat)),
      10,
      3600
    );
    const rawRestSec = safeNonNegativeNumber(obj.restSec);
    const restSec = rawRestSec !== null ? clamp(Math.round(rawRestSec), 0, 900) : undefined;

    const targetPctFtp = normalizePctFtp(obj.targetPctFtp) ?? undefined;
    const overSec =
      safePositiveNumber(obj.overSec) !== null
        ? clamp(Math.round(safePositiveNumber(obj.overSec)!), 15, 360)
        : undefined;
    const underSec =
      safePositiveNumber(obj.underSec) !== null
        ? clamp(Math.round(safePositiveNumber(obj.underSec)!), 15, 360)
        : undefined;
    const overPctFtp = normalizePctFtp(obj.overPctFtp) ?? undefined;
    const underPctFtp = normalizePctFtp(obj.underPctFtp) ?? undefined;

    const onSec = rawOnSec !== null ? clamp(Math.round(rawOnSec), 15, 90) : undefined;
    const offSec = rawOffSec !== null ? clamp(Math.round(rawOffSec), 15, 90) : undefined;
    const onPctFtp = normalizePctFtp(obj.onPctFtp) ?? undefined;
    const offPctFtp = normalizePctFtp(obj.offPctFtp) ?? undefined;

    const rawPlacement =
      typeof obj.placement === 'string' ? obj.placement.trim().toLowerCase() : '';
    const placement: StructuredSetPlacement | undefined = VALID_PLACEMENTS.has(
      rawPlacement as StructuredSetPlacement
    )
      ? (rawPlacement as StructuredSetPlacement)
      : undefined;

    const label =
      typeof obj.label === 'string' && obj.label.trim()
        ? obj.label.trim().slice(0, 48)
        : undefined;

    out.push({
      reps,
      workSec,
      ...(restSec !== undefined ? { restSec } : {}),
      ...(targetPctFtp !== undefined ? { targetPctFtp } : {}),
      category: inferredCat,
      style,
      ...(overSec !== undefined ? { overSec } : {}),
      ...(underSec !== undefined ? { underSec } : {}),
      ...(overPctFtp !== undefined ? { overPctFtp } : {}),
      ...(underPctFtp !== undefined ? { underPctFtp } : {}),
      ...(onSec !== undefined ? { onSec } : {}),
      ...(offSec !== undefined ? { offSec } : {}),
      ...(onPctFtp !== undefined ? { onPctFtp } : {}),
      ...(offPctFtp !== undefined ? { offPctFtp } : {}),
      ...(placement ? { placement } : {}),
      ...(label ? { label } : {}),
    });
  }
  return out;
}

/**
 * Checks whether any sanitized set represents high-intensity work (>= tempo or >= 78% FTP).
 */
export function hasHighIntensityStructuredSet(sets: StructuredSetSpec[]): boolean {
  const highCats = new Set<StructuredSetCategory>([
    'tempo',
    'sweetspot',
    'threshold',
    'vo2max',
    'anaerobic',
    'sprint',
  ]);
  for (const s of sets) {
    if (s.category && highCats.has(s.category)) return true;
    if (s.style && s.style !== 'steady') return true;
    const t = normalizePctFtp(s.targetPctFtp);
    const ov = normalizePctFtp(s.overPctFtp);
    const on = normalizePctFtp(s.onPctFtp);
    if ((t !== null && t >= 0.78) || (ov !== null && ov >= 0.78) || (on !== null && on >= 0.78)) {
      return true;
    }
  }
  return false;
}

function normalizeSetForCompile(
  raw: StructuredSetSpec,
  fallbackFocus: StructuredSetCategory,
  totalSetsCount: number
): NormalizedSetSpec {
  const style: StructuredSetStyle =
    raw.style && VALID_STYLES.has(raw.style) ? raw.style : 'steady';
  const category: StructuredSetCategory = normalizeCategory(
    raw.category,
    style === 'sprint'
      ? 'sprint'
      : style === 'micro_40_20' || style === 'micro_30_15'
        ? 'vo2max'
        : style === 'over_under'
          ? 'threshold'
          : fallbackFocus
  );
  const reps = clamp(Math.round(raw.reps || 3), 1, 20);
  const workSec = clamp(
    Math.round(raw.workSec || pickDefaultWorkSec(style, category)),
    10,
    3600
  );
  const restSec =
    raw.restSec !== undefined && Number.isFinite(raw.restSec) && raw.restSec >= 0
      ? clamp(Math.round(raw.restSec), 0, 900)
      : pickDefaultRestSec(style, category, workSec, totalSetsCount);
  const restPctFtp =
    style === 'sprint' || category === 'sprint' || category === 'anaerobic' ? 0.45 : 0.55;
  const placement: StructuredSetPlacement =
    raw.placement && VALID_PLACEMENTS.has(raw.placement) ? raw.placement : 'mid';
  const bounds = CATEGORY_PCT_BOUNDS[category];

  if (style === 'over_under') {
    const ouWorkSec = Math.max(60, workSec);
    const defCycle = pickDefaultOverUnderCycle(ouWorkSec);
    let overSec = clamp(Math.round(raw.overSec ?? defCycle.overSec), 15, 360);
    let underSec = clamp(Math.round(raw.underSec ?? defCycle.underSec), 15, 360);
    // An authentic over-under rep MUST fit at least 2 full alternating cycles (never collapse to 1 single wave!).
    if (overSec + underSec > Math.floor(ouWorkSec / 2)) {
      overSec = defCycle.overSec;
      underSec = defCycle.underSec;
    }
    const rawOver = normalizePctFtp(raw.overPctFtp);
    const rawUnder = normalizePctFtp(raw.underPctFtp);
    const underPctFtp = clamp(rawUnder ?? 0.92, 0.85, 0.98);
    let overPctFtp = clamp(rawOver ?? 1.04, 1.0, 1.15);
    if (overPctFtp <= underPctFtp) {
      overPctFtp = round2(Math.min(1.15, underPctFtp + 0.06));
    }
    const weightedP4 =
      (overSec * Math.pow(overPctFtp, 4) + underSec * Math.pow(underPctFtp, 4)) /
      (overSec + underSec);
    const effTarget = round2(Math.pow(weightedP4, 0.25));
    return {
      reps,
      workSec: ouWorkSec,
      restSec,
      restPctFtp,
      targetPctFtp: effTarget,
      category,
      style,
      placement,
      label: raw.label,
      overSec,
      underSec,
      overPctFtp,
      underPctFtp,
    };
  }

  if (style === 'micro_40_20' || style === 'micro_30_15') {
    const onSec = clamp(
      Math.round(raw.onSec ?? (style === 'micro_30_15' ? 30 : 40)),
      15,
      90
    );
    const offSec = clamp(
      Math.round(raw.offSec ?? (style === 'micro_30_15' ? 15 : 20)),
      15,
      90
    );
    const cycleSec = onSec + offSec;
    const clampedWorkSec = Math.max(cycleSec * 2, workSec);
    const cycles = Math.max(2, Math.floor(clampedWorkSec / cycleSec));
    const remSec = clampedWorkSec - cycles * cycleSec;
    // Align normalized workSec to exact emitted micro duration so blocks sum === totalDurationMin * 60 with zero drift!
    const exactMicroWorkSec = remSec >= 15 ? clampedWorkSec : cycles * cycleSec;
    const onPctFtp = clamp(
      normalizePctFtp(raw.onPctFtp) ?? normalizePctFtp(raw.targetPctFtp) ?? 1.18,
      1.05,
      1.5
    );
    const offPctFtp = clamp(normalizePctFtp(raw.offPctFtp) ?? 0.55, 0.45, 0.7);
    return {
      reps,
      workSec: exactMicroWorkSec,
      restSec,
      restPctFtp,
      targetPctFtp: onPctFtp,
      category,
      style,
      placement,
      label: raw.label,
      onSec,
      offSec,
      onPctFtp,
      offPctFtp,
    };
  }

  const rawTarget = normalizePctFtp(raw.targetPctFtp);
  const targetPctFtp = clamp(rawTarget ?? bounds.def, bounds.min, bounds.max);
  return {
    reps,
    workSec,
    restSec,
    restPctFtp,
    targetPctFtp,
    category,
    style,
    placement,
    label: raw.label,
  };
}

function setSpanSec(s: NormalizedSetSpec): number {
  return s.reps * s.workSec + Math.max(0, s.reps - 1) * s.restSec;
}

function buildOverUnderRepBlocks(
  s: NormalizedSetSpec,
  repIdx: number,
  isEn: boolean
): { blocks: WorkoutBlock[]; fullCycles: number; leftoverSec: number; overFirst: boolean } {
  const overSec = s.overSec ?? 120;
  const underSec = s.underSec ?? 60;
  const overP = s.overPctFtp ?? 1.04;
  const underP = s.underPctFtp ?? 0.92;
  const cycle = overSec + underSec;
  const overFirst = overSec > underSec;

  const blocks: WorkoutBlock[] = [];
  if (s.workSec < cycle) {
    const oDur = Math.max(15, Math.round((s.workSec * overSec) / cycle));
    const uDur = Math.max(15, s.workSec - oDur);
    if (overFirst) {
      blocks.push({ type: 'SteadyState', duration: oDur, power: overP, cadence: 93 });
      blocks.push({ type: 'SteadyState', duration: uDur, power: underP, cadence: 90 });
    } else {
      blocks.push({ type: 'SteadyState', duration: uDur, power: underP, cadence: 90 });
      blocks.push({ type: 'SteadyState', duration: oDur, power: overP, cadence: 93 });
    }
    return { blocks, fullCycles: 1, leftoverSec: 0, overFirst };
  }

  const fullCycles = Math.floor(s.workSec / cycle);
  const leftoverSec = s.workSec - fullCycles * cycle;
  for (let c = 0; c < fullCycles; c++) {
    const firstIsOver = overFirst;
    if (firstIsOver) {
      blocks.push({
        type: 'SteadyState',
        duration: overSec,
        power: overP,
        cadence: 93,
        ...(c === 0
          ? {
              text: isEn
                ? `Set ${repIdx + 1}/${s.reps} Over ${Math.round(overP * 100)}% FTP`
                : `第 ${repIdx + 1}/${s.reps} 组过载 ${Math.round(overP * 100)}% FTP`,
            }
          : {}),
      });
      blocks.push({
        type: 'SteadyState',
        duration: underSec,
        power: underP,
        cadence: 90,
        ...(c === 0
          ? {
              text: isEn
                ? `Under ${Math.round(underP * 100)}% FTP lactate clearance`
                : `欠载 ${Math.round(underP * 100)}% FTP 稳住清酸`,
            }
          : {}),
      });
    } else {
      blocks.push({
        type: 'SteadyState',
        duration: underSec,
        power: underP,
        cadence: 90,
        ...(c === 0
          ? {
              text: isEn
                ? `Set ${repIdx + 1}/${s.reps} Under ${Math.round(underP * 100)}% FTP`
                : `第 ${repIdx + 1}/${s.reps} 组欠载 ${Math.round(underP * 100)}% FTP 稳住`,
            }
          : {}),
      });
      blocks.push({
        type: 'SteadyState',
        duration: overSec,
        power: overP,
        cadence: 93,
        ...(c === 0
          ? {
              text: isEn
                ? `Over ${Math.round(overP * 100)}% FTP surge`
                : `过载 ${Math.round(overP * 100)}% FTP 越过阈值`,
            }
          : {}),
      });
    }
  }
  if (leftoverSec > 0) {
    // Always close any leftover seconds at `underP` (lactate clearance finish) to stay 100% consistent
    // with `buildSetSummaryAndCompact` and never emit two consecutive `over` blocks back-to-back.
    blocks.push({
      type: 'SteadyState',
      duration: leftoverSec,
      power: underP,
      cadence: 90,
      text: isEn
        ? `Set ${repIdx + 1}/${s.reps} closing under ${Math.round(underP * 100)}% FTP`
        : `第 ${repIdx + 1}/${s.reps} 组收尾欠载 ${Math.round(underP * 100)}% FTP`,
    });
  }
  return { blocks, fullCycles, leftoverSec, overFirst };
}

function buildSetSummaryAndCompact(
  s: NormalizedSetSpec,
  athleteFtp: number | null,
  isEn: boolean
): { summary: CompiledSetSummary; compact: string } {
  const catLbl = isEn ? CATEGORY_LABEL_EN[s.category] : CATEGORY_LABEL_ZH[s.category];
  const placeLbl = isEn ? PLACEMENT_LABEL_EN[s.placement] : PLACEMENT_LABEL_ZH[s.placement];
  const workStr = fmtSecCompact(s.workSec);
  const restStr = fmtSecCompact(s.restSec);
  const restDesc =
    s.reps > 1 && s.restSec > 0
      ? isEn
        ? `, rest ${restStr} @ ${fmtPctAndWatts(s.restPctFtp, athleteFtp)}`
        : `，组间休 ${restStr} @ ${fmtPctAndWatts(s.restPctFtp, athleteFtp)}`
      : '';
  const restCompact =
    s.reps > 1 && s.restSec > 0
      ? ` (休${restStr}@${Math.round(s.restPctFtp * 100)}%)`
      : '';

  if (s.style === 'over_under') {
    const overSec = s.overSec ?? 120;
    const underSec = s.underSec ?? 60;
    const overP = s.overPctFtp ?? 1.04;
    const underP = s.underPctFtp ?? 0.92;
    const cycle = overSec + underSec;
    const fullCycles = Math.max(1, Math.floor(s.workSec / cycle));
    const leftoverSec = Math.max(0, s.workSec - fullCycles * cycle);
    const overFirst = overSec > underSec;
    const firstPart = overFirst
      ? `${fmtSecCompact(overSec)}@${fmtPctInline(overP, athleteFtp)}`
      : `${fmtSecCompact(underSec)}@${fmtPctInline(underP, athleteFtp)}`;
    const secondPart = overFirst
      ? `${fmtSecCompact(underSec)}@${fmtPctInline(underP, athleteFtp)}`
      : `${fmtSecCompact(overSec)}@${fmtPctInline(overP, athleteFtp)}`;
    const tailPart =
      leftoverSec > 0
        ? isEn
          ? ` + ${fmtSecCompact(leftoverSec)}@${fmtPctInline(underP, athleteFtp)}`
          : ` + 收尾${fmtSecCompact(leftoverSec)}@${fmtPctInline(underP, athleteFtp)}`
        : '';
    const formula = isEn
      ? `${placeLbl} Over-Under ${s.reps}×${workStr} (${fullCycles}×(${firstPart} + ${secondPart})${tailPart})${restDesc}`
      : `${catLbl}过欠 ${s.reps}×${workStr}（每组 ${fullCycles}×(${firstPart} + ${secondPart})${tailPart}）${restDesc}`;

    const cFirst = overFirst
      ? `${fmtSecCompact(overSec)}@${Math.round(overP * 100)}%`
      : `${fmtSecCompact(underSec)}@${Math.round(underP * 100)}%`;
    const cSecond = overFirst
      ? `${fmtSecCompact(underSec)}@${Math.round(underP * 100)}%`
      : `${fmtSecCompact(overSec)}@${Math.round(overP * 100)}%`;
    const cTail =
      leftoverSec > 0 ? `+${fmtSecCompact(leftoverSec)}@${Math.round(underP * 100)}%` : '';
    const compact = `${s.reps}×${workStr}[${fullCycles}×(${cFirst}+${cSecond})${cTail}]${restCompact}`;

    return {
      summary: {
        placement: s.placement,
        category: s.category,
        style: s.style,
        reps: s.reps,
        workSec: s.workSec,
        restSec: s.restSec,
        targetPctFtp: Math.round(s.targetPctFtp * 100),
        targetWatts: wattsFor(s.targetPctFtp, athleteFtp),
        restPctFtp: Math.round(s.restPctFtp * 100),
        restWatts: wattsFor(s.restPctFtp, athleteFtp),
        overSec,
        underSec,
        overPctFtp: Math.round(overP * 100),
        underPctFtp: Math.round(underP * 100),
        formula,
      },
      compact,
    };
  }

  if (s.style === 'micro_40_20' || s.style === 'micro_30_15') {
    const onSec = s.onSec ?? 40;
    const offSec = s.offSec ?? 20;
    const onP = s.onPctFtp ?? 1.18;
    const offP = s.offPctFtp ?? 0.55;
    const cycles = Math.max(2, Math.floor(s.workSec / (onSec + offSec)));
    const totalSetSpan = fmtSecCompact(setSpanSec(s));
    const formula = isEn
      ? `${onSec}/${offSec} Micro-Intervals ${s.reps}×${workStr} (${cycles}×(${onSec}s@${fmtPctInline(onP, athleteFtp)} + ${offSec}s@${fmtPctInline(offP, athleteFtp)}))${restDesc} [main set total ${totalSetSpan}]`
      : `${onSec}/${offSec} 微间歇 ${s.reps}×${workStr}（每组 ${cycles}×(${onSec}s@${fmtPctInline(onP, athleteFtp)} + ${offSec}s@${fmtPctInline(offP, athleteFtp)})）${restDesc}（主课含休共 ${totalSetSpan}）`;
    const compact = `${s.reps}×${workStr}[${cycles}×(${onSec}s@${Math.round(onP * 100)}%+${offSec}s@${Math.round(offP * 100)}%)]${restCompact}`;

    return {
      summary: {
        placement: s.placement,
        category: s.category,
        style: s.style,
        reps: s.reps,
        workSec: s.workSec,
        restSec: s.restSec,
        targetPctFtp: Math.round(onP * 100),
        targetWatts: wattsFor(onP, athleteFtp),
        restPctFtp: Math.round(s.restPctFtp * 100),
        restWatts: wattsFor(s.restPctFtp, athleteFtp),
        onSec,
        offSec,
        onPctFtp: Math.round(onP * 100),
        offPctFtp: Math.round(offP * 100),
        formula,
      },
      compact,
    };
  }

  const labelPrefix = s.label || catLbl;
  const formula = isEn
    ? `${labelPrefix} ${s.reps}×${workStr} @ ${fmtPctAndWatts(s.targetPctFtp, athleteFtp)}${restDesc}`
    : `${labelPrefix} ${s.reps}×${workStr} @ ${fmtPctAndWatts(s.targetPctFtp, athleteFtp)}${restDesc}`;
  const compact = `${s.reps}×${workStr}@${Math.round(s.targetPctFtp * 100)}%${restCompact}`;

  return {
    summary: {
      placement: s.placement,
      category: s.category,
      style: s.style,
      reps: s.reps,
      workSec: s.workSec,
      restSec: s.restSec,
      targetPctFtp: Math.round(s.targetPctFtp * 100),
      targetWatts: wattsFor(s.targetPctFtp, athleteFtp),
      restPctFtp: Math.round(s.restPctFtp * 100),
      restWatts: wattsFor(s.restPctFtp, athleteFtp),
      formula,
    },
    compact,
  };
}

function buildDefaultTitle(params: {
  focus: StructuredSetCategory;
  durationMin: number;
  sets: NormalizedSetSpec[];
  basePctFtp: number;
  isEn: boolean;
}): string {
  const { focus, durationMin, sets, basePctFtp, isEn } = params;
  const durDisp =
    durationMin >= 120 && durationMin % 60 === 0
      ? isEn
        ? `${durationMin / 60}h`
        : `${durationMin / 60}小时`
      : isEn
        ? `${durationMin}m`
        : `${durationMin}分钟`;

  if (sets.length === 0) {
    if (focus === 'recovery') {
      return isEn
        ? `Active Recovery Spin · ${durDisp} @ ${Math.round(basePctFtp * 100)}%`
        : `${durDisp}高踏频主动排酸`;
    }
    return isEn
      ? `Steady Z2 Aerobic Endurance · ${durDisp}`
      : `${durDisp}纯Z2稳态有氧耐力`;
  }

  const parts = sets.map((s) => {
    const workStr =
      s.workSec % 60 === 0
        ? isEn
          ? `${s.workSec / 60}m`
          : `${s.workSec / 60}分钟`
        : isEn
          ? `${s.workSec}s`
          : `${s.workSec}秒`;
    const placePrefix = s.placement === 'late' ? (isEn ? 'Late ' : '后程') : '';
    if (s.style === 'over_under') {
      return isEn ? `Over-Under ${s.reps}×${workStr}` : `阈值过欠 ${s.reps}×${workStr}`;
    }
    if (s.style === 'micro_40_20' || s.style === 'micro_30_15') {
      return `${s.onSec ?? 40}/${s.offSec ?? 20} ${isEn ? 'Micro' : '微间歇'} ${s.reps}×${workStr}`;
    }
    const catLbl = isEn ? CATEGORY_LABEL_EN[s.category] : CATEGORY_LABEL_ZH[s.category];
    return `${placePrefix}${catLbl} ${s.reps}×${workStr}`;
  });
  if (durationMin >= 150) {
    return isEn
      ? `${durDisp} Long Ride + ${parts.join(' + ')}`
      : `${durDisp}长骑 + ${parts.join(' + ')}`;
  }
  return parts.join(' + ');
}

/**
 * Pure deterministic workout compiler: transforms `StructuredWorkoutSpec` into exact `%FTP`
 * `Workout` blocks + human/LLM-readable `CompiledWorkoutReceipt`. Zero regexes.
 */
export function compileWorkoutFromStructuredSpec(
  spec: StructuredWorkoutSpec
): CompiledWorkoutResult {
  const isEn = spec.locale === 'en';
  const athleteFtp =
    typeof spec.athleteFtp === 'number' && Number.isFinite(spec.athleteFtp) && spec.athleteFtp >= 60
      ? Math.round(spec.athleteFtp)
      : null;

  const rawFocus = normalizeCategory(spec.focus, 'endurance');
  const requestedMin = clamp(Math.round(spec.durationMin || 60), 20, 360);
  const sanitizedSets = sanitizeStructuredSets(spec.sets, rawFocus);

  const normalizedSets: NormalizedSetSpec[] = sanitizedSets.map((s) =>
    normalizeSetForCompile(s, rawFocus, sanitizedSets.length)
  );

  // Order sets cleanly by placement bucket: early -> mid -> late (preserving relative order inside each bucket)
  const orderedSets: NormalizedSetSpec[] = [
    ...normalizedSets.filter((s) => s.placement === 'early'),
    ...normalizedSets.filter((s) => s.placement === 'mid'),
    ...normalizedSets.filter((s) => s.placement === 'late'),
  ];

  // Strongest category across sets (or rawFocus if pure aerobic)
  let effectiveFocus: StructuredSetCategory = rawFocus;
  for (const s of orderedSets) {
    if (CATEGORY_INTENSITY_RANK[s.category] > CATEGORY_INTENSITY_RANK[effectiveFocus]) {
      effectiveFocus = s.category;
    }
  }
  if (orderedSets.length === 0 && effectiveFocus !== 'recovery') {
    effectiveFocus = 'endurance';
  }

  // Base aerobic/recovery steady power
  const rawBasePct = normalizePctFtp(spec.basePctFtp);
  const basePctFtp =
    orderedSets.length === 0 && effectiveFocus === 'recovery'
      ? clamp(rawBasePct ?? 0.52, 0.45, 0.62)
      : orderedSets.length === 0
        ? clamp(rawBasePct ?? 0.66, 0.5, 0.73)
        : clamp(rawBasePct ?? 0.66, 0.52, 0.73);

  const blocks: WorkoutBlock[] = [];
  const compactParts: string[] = [];
  const phaseTimeline: string[] = [];
  let cursorSec = 0;

  const pushTimeline = (durSec: number, text: string) => {
    const startMin = Math.round(cursorSec / 60);
    const endMin = Math.round((cursorSec + durSec) / 60);
    phaseTimeline.push(`${startMin}-${endMin}m ${text}`);
    cursorSec += durSec;
  };

  let warmupSummary = '';
  let cooldownSummary = '';
  let baseZoneSummary: string | null = null;
  const setsSummary: CompiledSetSummary[] = [];

  // ── PATH A: Pure Aerobic / Recovery (zero work intervals) ──
  if (orderedSets.length === 0) {
    const totalSec = requestedMin * 60;
    const rawWarmSec =
      spec.warmupMin !== undefined && Number.isFinite(spec.warmupMin)
        ? clamp(Math.round(spec.warmupMin), 3, 25) * 60
        : requestedMin >= 120
          ? 600
          : requestedMin >= 60
            ? 480
            : 300;
    const rawCoolSec =
      spec.cooldownMin !== undefined && Number.isFinite(spec.cooldownMin)
        ? clamp(Math.round(spec.cooldownMin), 3, 20) * 60
        : requestedMin >= 120
          ? 600
          : requestedMin >= 60
            ? 420
            : 300;
    const maxEdgeSec = Math.floor((totalSec * 0.4) / 60) * 60;
    const warmSec = Math.min(rawWarmSec, Math.max(180, Math.floor(maxEdgeSec / 2 / 60) * 60));
    const coolSec = Math.min(rawCoolSec, Math.max(180, Math.floor(maxEdgeSec / 2 / 60) * 60));
    const mainSec = Math.max(300, totalSec - warmSec - coolSec);

    const edgeLow = Math.max(0.42, round2(basePctFtp - 0.1));
    const cadence = effectiveFocus === 'recovery' ? 92 : 89;

    blocks.push({
      type: 'Warmup',
      duration: warmSec,
      powerLow: edgeLow,
      powerHigh: basePctFtp,
      cadence,
      text: isEn ? 'Easy progressive warmup' : '渐进轻踏热身',
    });
    const wLoPct = Math.round(edgeLow * 100);
    const wHiPct = Math.round(basePctFtp * 100);
    const wLoW = wattsFor(edgeLow, athleteFtp);
    const wHiW = wattsFor(basePctFtp, athleteFtp);
    warmupSummary = isEn
      ? `Warmup ${fmtSecCompact(warmSec)} (${wLoPct}%→${wHiPct}% FTP${wLoW && wHiW ? `, ${wLoW}→${wHiW}W` : ''})`
      : `热身 ${fmtSecCompact(warmSec)}（${wLoPct}%→${wHiPct}% FTP${wLoW && wHiW ? `，${wLoW}→${wHiW}W` : ''}）`;
    compactParts.push(`${fmtSecCompact(warmSec)}@${wLoPct}-${wHiPct}%`);
    pushTimeline(warmSec, warmupSummary);

    blocks.push({
      type: 'SteadyState',
      duration: mainSec,
      power: basePctFtp,
      cadence,
      text:
        effectiveFocus === 'recovery'
          ? isEn
            ? `Steady active recovery spin @ ${wHiPct}% FTP`
            : `稳态高踏频排酸 @ ${wHiPct}% FTP`
          : isEn
            ? `Steady pure Z2 aerobic cruise @ ${wHiPct}% FTP`
            : `纯稳态 Z2 有氧巡航 @ ${wHiPct}% FTP`,
    });
    baseZoneSummary =
      effectiveFocus === 'recovery'
        ? isEn
          ? `Pure active recovery main block ${fmtSecCompact(mainSec)} @ ${fmtPctAndWatts(basePctFtp, athleteFtp)}, zero intervals`
          : `纯稳态排酸主段 ${fmtSecCompact(mainSec)} @ ${fmtPctAndWatts(basePctFtp, athleteFtp)}，无间歇`
        : isEn
          ? `Pure steady Z2 aerobic main block ${fmtSecCompact(mainSec)} @ ${fmtPctAndWatts(basePctFtp, athleteFtp)}, zero intervals`
          : `纯稳态 Z2 有氧主段 ${fmtSecCompact(mainSec)} @ ${fmtPctAndWatts(basePctFtp, athleteFtp)}，无间歇`;
    compactParts.push(`${fmtSecCompact(mainSec)}@${wHiPct}%`);
    pushTimeline(mainSec, baseZoneSummary);

    blocks.push({
      type: 'Cooldown',
      duration: coolSec,
      powerLow: basePctFtp,
      powerHigh: edgeLow,
      cadence,
      text: isEn ? 'Easy high-cadence cooldown' : '轻松高踏频冷身收尾',
    });
    cooldownSummary = isEn
      ? `Cooldown ${fmtSecCompact(coolSec)} (${wHiPct}%→${wLoPct}% FTP${wHiW && wLoW ? `, ${wHiW}→${wLoW}W` : ''})`
      : `冷身 ${fmtSecCompact(coolSec)}（${wHiPct}%→${wLoPct}% FTP${wHiW && wLoW ? `，${wHiW}→${wLoW}W` : ''}）`;
    compactParts.push(`${fmtSecCompact(coolSec)}@${wHiPct}-${wLoPct}%`);
    pushTimeline(coolSec, cooldownSummary);
  } else {
    // ── PATH B: Structured Multi-Set / Single-Set Workout ──
    const earlySets = orderedSets.filter((s) => s.placement === 'early');
    const midSets = orderedSets.filter((s) => s.placement === 'mid');
    const lateSets = orderedSets.filter((s) => s.placement === 'late');

    let interSetRestSec = 300;
    const sameBucketTransitionCount =
      Math.max(0, earlySets.length - 1) +
      Math.max(0, midSets.length - 1) +
      Math.max(0, lateSets.length - 1);
    const totalSetsSpan = orderedSets.reduce((sum, s) => sum + setSpanSec(s), 0);

    let warmSec =
      spec.warmupMin !== undefined && Number.isFinite(spec.warmupMin)
        ? clamp(Math.round(spec.warmupMin), 5, 25) * 60
        : requestedMin >= 150
          ? 900
          : requestedMin >= 60
            ? 600
            : 360;
    let coolSec =
      spec.cooldownMin !== undefined && Number.isFinite(spec.cooldownMin)
        ? clamp(Math.round(spec.cooldownMin), 5, 20) * 60
        : requestedMin >= 150
          ? 600
          : requestedMin >= 60
            ? 480
            : 300;

    let requestedSec = requestedMin * 60;
    const nonEmptyBucketCount =
      (earlySets.length > 0 ? 1 : 0) + (midSets.length > 0 ? 1 : 0) + (lateSets.length > 0 ? 1 : 0);
    const crossBucketMinTransitions = Math.max(0, nonEmptyBucketCount - 1);

    // Ensure sets + transitions + warm + cool fit cleanly without ever dropping/shrinking sets
    const minRequired = () =>
      warmSec +
      coolSec +
      totalSetsSpan +
      (sameBucketTransitionCount + crossBucketMinTransitions) * interSetRestSec;

    if (minRequired() > requestedSec) {
      interSetRestSec = 240;
      if (spec.warmupMin === undefined) warmSec = Math.min(warmSec, 480);
      if (spec.cooldownMin === undefined) coolSec = Math.min(coolSec, 360);
    }
    if (minRequired() > requestedSec) {
      interSetRestSec = 180;
      if (spec.warmupMin === undefined) warmSec = Math.min(warmSec, 360);
      if (spec.cooldownMin === undefined) coolSec = Math.min(coolSec, 300);
    }
    if (minRequired() > requestedSec) {
      // Honor every set requested rather than silently cutting 2×20m down to 2×5m!
      requestedSec = Math.ceil(minRequired() / 300) * 300;
    }

    const fixedMainSec = totalSetsSpan + sameBucketTransitionCount * interSetRestSec;
    let extraZ2Sec = Math.max(0, requestedSec - warmSec - coolSec - fixedMainSec);

    let preBaseSec = 0;
    let earlyToMidBaseSec = 0;
    let midToLateBaseSec = 0;
    let postBaseSec = 0;

    const hasEarly = earlySets.length > 0;
    const hasMid = midSets.length > 0;
    const hasLate = lateSets.length > 0;

    if (extraZ2Sec > 0 && extraZ2Sec < 600 && !hasLate && !(hasEarly && hasMid)) {
      // Small slack (<10m) on a compact interval session: fold cleanly into warmup & cooldown
      const addWarm = Math.min(300, Math.floor(extraZ2Sec / 2 / 60) * 60);
      const addCool = extraZ2Sec - addWarm;
      warmSec += addWarm;
      coolSec += addCool;
      extraZ2Sec = 0;
    } else if (extraZ2Sec > 0) {
      const round60 = (x: number) => Math.floor(x / 60) * 60;
      if (hasEarly && hasMid && hasLate) {
        earlyToMidBaseSec = Math.max(interSetRestSec, round60(extraZ2Sec * 0.5));
        midToLateBaseSec = Math.max(interSetRestSec, extraZ2Sec - earlyToMidBaseSec);
      } else if (hasEarly && hasLate) {
        midToLateBaseSec = extraZ2Sec;
      } else if (hasMid && hasLate) {
        const desiredPre = round60(extraZ2Sec * 0.52);
        midToLateBaseSec = Math.max(interSetRestSec, extraZ2Sec - desiredPre);
        preBaseSec = Math.max(0, extraZ2Sec - midToLateBaseSec);
      } else if (hasEarly && hasMid) {
        earlyToMidBaseSec = Math.max(interSetRestSec, round60(extraZ2Sec * 0.6));
        postBaseSec = Math.max(0, extraZ2Sec - earlyToMidBaseSec);
      } else if (hasLate) {
        // Pure late placement (e.g. 4h long ride + late 2×20m threshold + closing 6×30s sprint):
        // Put 100% of aerobic endurance base BEFORE the late work blocks so the late sets truly finish the ride!
        preBaseSec = extraZ2Sec;
      } else if (hasEarly) {
        postBaseSec = extraZ2Sec;
      } else {
        // Pure mid placement
        preBaseSec = round60(extraZ2Sec * 0.5);
        postBaseSec = extraZ2Sec - preBaseSec;
      }
    }

    const warmLow = 0.48;
    const warmHigh = round2(clamp(basePctFtp + 0.04, 0.62, 0.74));
    const coolLow = round2(Math.min(0.6, basePctFtp));
    const coolHigh = 0.45;

    // 1. Warmup
    blocks.push({
      type: 'Warmup',
      duration: warmSec,
      powerLow: warmLow,
      powerHigh: warmHigh,
      cadence: 90,
      text: isEn ? 'Progressive warmup to activate legs and lungs' : '渐进热身激活心肺与腿部转速',
    });
    const wLoPct = Math.round(warmLow * 100);
    const wHiPct = Math.round(warmHigh * 100);
    const wLoW = wattsFor(warmLow, athleteFtp);
    const wHiW = wattsFor(warmHigh, athleteFtp);
    warmupSummary = isEn
      ? `Warmup ${fmtSecCompact(warmSec)} (${wLoPct}%→${wHiPct}% FTP${wLoW && wHiW ? `, ${wLoW}→${wHiW}W` : ''})`
      : `热身 ${fmtSecCompact(warmSec)}（${wLoPct}%→${wHiPct}% FTP${wLoW && wHiW ? `，${wLoW}→${wHiW}W` : ''}）`;
    compactParts.push(`${fmtSecCompact(warmSec)}@${wLoPct}-${wHiPct}%`);
    pushTimeline(warmSec, warmupSummary);

    let totalBaseSec = 0;
    const emitBaseSegment = (durSec: number, labelZh: string, labelEn: string) => {
      if (durSec <= 0) return;
      totalBaseSec += durSec;
      blocks.push({
        type: 'SteadyState',
        duration: durSec,
        power: basePctFtp,
        cadence: 89,
        text: isEn ? labelEn : labelZh,
      });
      const bPct = Math.round(basePctFtp * 100);
      compactParts.push(`${fmtSecCompact(durSec)}@${bPct}%`);
      pushTimeline(
        durSec,
        isEn
          ? `${labelEn} ${fmtSecCompact(durSec)} @ ${fmtPctAndWatts(basePctFtp, athleteFtp)}`
          : `${labelZh} ${fmtSecCompact(durSec)} @ ${fmtPctAndWatts(basePctFtp, athleteFtp)}`
      );
    };

    const emitTransitionSegment = (durSec: number) => {
      if (durSec <= 0) return;
      const tP = 0.55;
      blocks.push({
        type: 'SteadyState',
        duration: durSec,
        power: tP,
        cadence: 88,
        text: isEn ? 'Easy recovery spin before next main set' : '段间轻松恢复巡航，准备切入下一段主课',
      });
      compactParts.push(`${fmtSecCompact(durSec)}@55%`);
      pushTimeline(
        durSec,
        isEn
          ? `Set transition ${fmtSecCompact(durSec)} @ ${fmtPctAndWatts(tP, athleteFtp)}`
          : `段间过渡 ${fmtSecCompact(durSec)} @ ${fmtPctAndWatts(tP, athleteFtp)}`
      );
    };

    let globalSetIdx = 0;
    const emitBucket = (bucket: NormalizedSetSpec[]) => {
      for (let bi = 0; bi < bucket.length; bi++) {
        if (bi > 0) emitTransitionSegment(interSetRestSec);
        const s = bucket[bi];
        const setIdx = globalSetIdx++;
        const { summary, compact } = buildSetSummaryAndCompact(s, athleteFtp, isEn);
        setsSummary.push(summary);
        compactParts.push(compact);

        const beforeSetSec = expandBlocks(blocks).reduce((sum, b) => sum + b.duration, 0);
        const cadence = CATEGORY_PCT_BOUNDS[s.category].cadence;
        for (let r = 0; r < s.reps; r++) {
          if (s.style === 'over_under') {
            const builtOu = buildOverUnderRepBlocks(s, r, isEn);
            blocks.push(...builtOu.blocks);
          } else if (s.style === 'micro_40_20' || s.style === 'micro_30_15') {
            const onSec = s.onSec ?? 40;
            const offSec = s.offSec ?? 20;
            const onP = s.onPctFtp ?? 1.18;
            const offP = s.offPctFtp ?? 0.55;
            const cycles = Math.max(2, Math.floor(s.workSec / (onSec + offSec)));
            const gid = `spec_micro_${setIdx}_${r}`;
            blocks.push({
              type: 'SteadyState',
              duration: onSec,
              power: onP,
              cadence: 96,
              repeat: cycles,
              groupId: gid,
              text: isEn
                ? `Set ${r + 1}/${s.reps} ${onSec}/${offSec} micro-burst @ ${Math.round(onP * 100)}% FTP`
                : `第 ${r + 1}/${s.reps} 组 ${onSec}/${offSec} 微间歇冲刺 @ ${Math.round(onP * 100)}% FTP`,
            });
            blocks.push({
              type: 'SteadyState',
              duration: offSec,
              power: offP,
              cadence: 88,
              repeat: cycles,
              groupId: gid,
            });
            const leftover = s.workSec - cycles * (onSec + offSec);
            if (leftover >= 15) {
              blocks.push({
                type: 'SteadyState',
                duration: leftover,
                power: offP,
                cadence: 88,
              });
            }
          } else {
            blocks.push({
              type: 'SteadyState',
              duration: s.workSec,
              power: s.targetPctFtp,
              cadence,
              text: isEn
                ? `${s.label || CATEGORY_LABEL_EN[s.category]} ${r + 1}/${s.reps} @ ${Math.round(s.targetPctFtp * 100)}% FTP`
                : `${s.label || CATEGORY_LABEL_ZH[s.category]} 第 ${r + 1}/${s.reps} 组 @ ${Math.round(s.targetPctFtp * 100)}% FTP`,
            });
          }

          if (r < s.reps - 1 && s.restSec > 0) {
            blocks.push({
              type: 'SteadyState',
              duration: s.restSec,
              power: s.restPctFtp,
              cadence: 88,
              text: isEn ? 'Easy recovery spin between reps' : '组间轻松顺腿恢复，及时喝水补碳',
            });
          }
        }
        const afterSetSec = expandBlocks(blocks).reduce((sum, b) => sum + b.duration, 0);
        pushTimeline(afterSetSec - beforeSetSec, summary.formula);
      }
    };

    // 2. Pre-base -> Early -> Early-to-Mid -> Mid -> Mid-to-Late -> Late -> Post-base
    emitBaseSegment(preBaseSec, '前程有氧底盘', 'Early aerobic base');
    if (hasEarly) emitBucket(earlySets);
    if (hasEarly && hasMid) {
      if (earlyToMidBaseSec >= 300) {
        emitBaseSegment(earlyToMidBaseSec, '中段有氧过渡', 'Mid aerobic cruise');
      } else {
        emitTransitionSegment(earlyToMidBaseSec || interSetRestSec);
      }
    }
    if (hasMid) emitBucket(midSets);
    if ((hasEarly || hasMid) && hasLate) {
      if (midToLateBaseSec >= 300) {
        emitBaseSegment(midToLateBaseSec, '中后程有氧巡航', 'Mid-to-late aerobic cruise');
      } else {
        emitTransitionSegment(midToLateBaseSec || interSetRestSec);
      }
    }
    if (hasLate) emitBucket(lateSets);
    emitBaseSegment(postBaseSec, '主课后有氧耐力巡航', 'Post-set aerobic cruise');

    if (totalBaseSec > 0) {
      baseZoneSummary = isEn
        ? `Aerobic base segments total ${fmtSecCompact(totalBaseSec)} @ ${fmtPctAndWatts(basePctFtp, athleteFtp)}`
        : `有氧底盘段共 ${fmtSecCompact(totalBaseSec)} @ ${fmtPctAndWatts(basePctFtp, athleteFtp)}`;
    }

    // 3. Cooldown (absorb any residual seconds to hit exact integer-minute requestedSec with zero drift!)
    const sumBeforeCool = expandBlocks(blocks).reduce((sum, b) => sum + b.duration, 0);
    if (requestedSec - sumBeforeCool < 240) {
      requestedSec = Math.ceil((sumBeforeCool + 240) / 60) * 60;
    }
    const exactCoolSec = requestedSec - sumBeforeCool;
    blocks.push({
      type: 'Cooldown',
      duration: exactCoolSec,
      powerLow: coolLow,
      powerHigh: coolHigh,
      cadence: 90,
      text: isEn ? 'Easy high-cadence cooldown spin' : '轻松高踏频冷身排酸',
    });
    const cLoPct = Math.round(coolLow * 100);
    const cHiPct = Math.round(coolHigh * 100);
    const cLoW = wattsFor(coolLow, athleteFtp);
    const cHiW = wattsFor(coolHigh, athleteFtp);
    cooldownSummary = isEn
      ? `Cooldown ${fmtSecCompact(exactCoolSec)} (${cLoPct}%→${cHiPct}% FTP${cLoW && cHiW ? `, ${cLoW}→${cHiW}W` : ''})`
      : `冷身 ${fmtSecCompact(exactCoolSec)}（${cLoPct}%→${cHiPct}% FTP${cLoW && cHiW ? `，${cLoW}→${cHiW}W` : ''}）`;
    compactParts.push(`${fmtSecCompact(exactCoolSec)}@${cLoPct}-${cHiPct}%`);
    pushTimeline(exactCoolSec, cooldownSummary);
  }

  // Expand blocks via canonical `expandBlocks` so micro `groupId` + `repeat` bars, duration, and 4th-power NP are exact!
  const expanded = expandBlocks(blocks);
  let totalSec = 0;
  let weightedP4 = 0;
  const previewBars: PreviewBarTuple[] = [];
  for (const b of expanded) {
    const dur = Math.max(1, Math.round(b.duration || 0));
    const pLo = b.powerLow ?? b.power ?? 0.65;
    const pHi = b.powerHigh ?? b.power ?? 0.65;
    const avgP = b.power ?? (pLo + pHi) / 2;
    totalSec += dur;
    weightedP4 += dur * Math.pow(avgP, 4);
    previewBars.push([dur, pLo, pHi, 0]);
  }

  const totalDurationMin = Math.round(totalSec / 60);
  const npRatio = round2(Math.pow(weightedP4 / Math.max(1, totalSec), 0.25));
  const npPctFtp = Math.round(npRatio * 100);
  const estimatedTss = Math.round((totalSec / 3600) * npRatio * npRatio * 100);

  const cleanTitle =
    (typeof spec.title === 'string' && spec.title.trim() ? spec.title.trim().slice(0, 80) : '') ||
    buildDefaultTitle({
      focus: effectiveFocus,
      durationMin: totalDurationMin,
      sets: orderedSets,
      basePctFtp,
      isEn,
    });

  const descParts: string[] = [];
  if (setsSummary.length > 0) {
    descParts.push(setsSummary.map((s) => s.formula).join(isEn ? '; ' : '；'));
  }
  if (baseZoneSummary) {
    descParts.push(baseZoneSummary);
  }
  if (spec.note && spec.note.trim()) {
    descParts.push(spec.note.trim());
  }
  const description = descParts.join(isEn ? '. ' : '。');

  const sig =
    orderedSets.length > 0
      ? orderedSets.map((s) => `${s.style}_${s.reps}x${s.workSec}`).join('-')
      : `base${Math.round(basePctFtp * 100)}`;

  const tags = Array.from(
    new Set([
      effectiveFocus,
      ...orderedSets.map((s) => s.category),
      orderedSets.length > 0 ? 'interval' : 'z2',
    ])
  );

  const workout: Workout = {
    id: `coach_spec_${effectiveFocus}_${sig}_${totalDurationMin}m`,
    name: cleanTitle,
    description,
    category: effectiveFocus,
    source: 'CyclingHub Coach',
    sportType: 'bike',
    tags,
    author: 'CyclingHub Coach',
    duration_seconds: totalSec,
    normalized_power_pct: npRatio,
    blocks,
    preview_bars: previewBars,
    raw_zwo_file: '',
  };

  const receipt: CompiledWorkoutReceipt = {
    ok: true,
    ...(spec.date ? { date: spec.date } : {}),
    title: cleanTitle,
    focus: effectiveFocus,
    totalDurationMin,
    npPctFtp,
    estimatedTss,
    athleteFtpW: athleteFtp,
    warmupSummary,
    cooldownSummary,
    setsSummary,
    baseZoneSummary,
    phaseTimeline,
    blocksCompact: compactParts.join(' · '),
  };

  return {
    workout,
    receipt,
    normalizedSpec: {
      focus: effectiveFocus,
      durationMin: totalDurationMin,
      basePctFtp,
      sets: orderedSets,
    },
  };
}
