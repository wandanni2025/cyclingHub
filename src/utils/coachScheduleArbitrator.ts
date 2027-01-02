/**
 * Shared Coach & Homepage Workout Arbitration Core (`src/utils/coachScheduleArbitrator.ts`).
 *
 * Single Source of Truth shared between:
 * 1. Backend Daily Coach Chat & Calendar Auto-Scheduler (`server/coach/calendarOps.ts`)
 * 2. Frontend Homepage Right-Side Workout Card (`src/utils/personalizedWorkoutPicker.ts`)
 *
 * Guarantees zero contradiction between what the Daily Coach Chat recommends and what the
 * Homepage Personalized Workout Card displays (habitual rest weekdays, per-weekday typical
 * duration, 48h post-quality spacing, and multi-day block-fatigue guards like
 * "Yesterday Threshold + Today >=135m Long Z2 -> Tomorrow Full Rest / Pure Low-Z2").
 */
import type {
  ActivityRecord,
  CoachBrainState,
  CoachMemoryProfile,
  CrossSportActivityRecord,
  PreviewBarTuple,
  ScheduledWorkoutItem,
  StrengthActivityRecord,
  TrainingPlan,
  WellnessSnapshot,
  Workout,
  WorkoutBlock,
} from '../types';

export interface WeekdayHabitSlot {
  isoWeekday: number; // 1 = Mon .. 7 = Sun
  labelZh: string;
  labelEn: string;
  observedRideCount90d: number;
  observedRideCount28d: number;
  blendedRideFreq: number; // 0..1
  typicalMin: number; // 0 on rest days
  qualityShare: number; // 0..1 among rides on this weekday
  isHabitualRest: boolean;
  isHabitualRide: boolean;
  isExplicitRest: boolean;
  isExplicitQuality: boolean;
  isExplicitLong: boolean;
  hasHabitualStrength: boolean;
  role: 'rest' | 'quality_habit' | 'aerobic_steady' | 'long_endurance';
}

export interface PersonalWeekHabitBlueprint {
  hasEnoughHistory: boolean;
  sampleRideCount: number;
  sampleRideDays: number;
  typicalWeeklyHours: number;
  qualityPct90d: number;
  habitualActiveDays: number[];
  habitualRestDays: number[];
  primaryLongWeekday: number;
  recommendedQualityPair: [number, number];
  weekdayDurationCapMin: number | null;
  days: Record<number, WeekdayHabitSlot>;
}

export interface DayEffectiveLoadSnapshot {
  dateYmd: string;
  min: number;
  tss: number;
  isQuality: boolean;
  title: string | null;
  source: 'completed' | 'planned' | 'override' | 'none';
}

export type EnforcementLevel = 'HARD_VETO' | 'SOFT_CAUTION' | 'ADVISORY';
export type EligibilityTier = 'ALLOW' | 'SOFT_CAUTION' | 'HARD_VETO';

export interface DayIntensityEligibilityResult {
  allowHighIntensity: boolean;
  /** Two-tier risk boundary: HARD_VETO blocks scheduling; SOFT_CAUTION allows with warmup/step-down/bailout guidance; ALLOW is fresh green. */
  eligibilityTier: EligibilityTier;
  enforcementLevel: EnforcementLevel;
  recommendRest: boolean;
  reason:
    | 'fresh'
    | 'prev_day_quality'
    | 'quality_plus_long_endurance_block'
    | 'consecutive_3d_block_cap'
    | 'prev_day_ultra_long'
    | 'hard_safety_veto'
    | 'severe_sleep_or_wellness_redline'
    | 'prev_day_eccentric_run'
    | 'moderate_load_soft_caution'
    | 'veteran_accumulation_soft_caution'
    | 'physiology_soft_caution'
    | 'eccentric_run_soft_caution';
  cautionNoteZh?: string | null;
  cautionNoteEn?: string | null;
  softCautionGuidanceZh?: string | null;
  softCautionGuidanceEn?: string | null;
  dMinus1: DayEffectiveLoadSnapshot;
  dMinus2: DayEffectiveLoadSnapshot;
  dMinus3: DayEffectiveLoadSnapshot;
  sum3dMin: number;
  sum3dTss: number;
}

export const ISO_WD_ZH = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'];
export const ISO_WD_EN = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export const AEROBIC_DISQUALIFY_TITLE_RE =
  /甜区|阈值|间歇|冲刺|过欠|无氧|最大摄氧|拉扯|爆发|sweet\s*spot|\bsst\b|threshold|vo2|over[- ]?under|sprint|anaerobic|microburst/i;

export const HIGH_INTENSITY_TITLE_RE =
  /甜区|阈值|间歇|冲刺|过欠|无氧|最大摄氧|拉扯|sweet\s*spot|\bsst\b|threshold|vo2|over[- ]?under|sprint|anaerobic|interval/i;

export function shiftYmdUtc(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.slice(0, 10).split('-').map(Number);
  const dt = new Date(Date.UTC(y || 2026, (m || 1) - 1, (d || 1) + deltaDays));
  return dt.toISOString().slice(0, 10);
}

/** ISO weekday: 1 = Monday .. 7 = Sunday */
export function getIsoWeekday(ymd: string): number {
  const [y, m, d] = ymd.slice(0, 10).split('-').map(Number);
  const sun0 = new Date(Date.UTC(y || 2026, (m || 1) - 1, d || 1)).getUTCDay();
  return sun0 === 0 ? 7 : sun0;
}

export function getMondayOfWeek(ymd: string): string {
  const iso = getIsoWeekday(ymd);
  return shiftYmdUtc(ymd, -(iso - 1));
}

export function diffDaysUtc(laterYmd: string, earlierYmd: string): number {
  const [y1, m1, d1] = laterYmd.slice(0, 10).split('-').map(Number);
  const [y2, m2, d2] = earlierYmd.slice(0, 10).split('-').map(Number);
  return Math.round(
    (Date.UTC(y1 || 2026, (m1 || 1) - 1, d1 || 1) -
      Date.UTC(y2 || 2026, (m2 || 1) - 1, d2 || 1)) /
      86_400_000
  );
}

export function percentileAsc(sortedAsc: number[], q: number): number {
  if (sortedAsc.length === 0) return 0;
  if (sortedAsc.length === 1) return sortedAsc[0];
  const pos = (sortedAsc.length - 1) * Math.max(0, Math.min(1, q));
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sortedAsc[lo] + (sortedAsc[hi] - sortedAsc[lo]) * (pos - lo);
}

export function roundHabitMinutes(rawMin: number): number {
  if (rawMin <= 0) return 0;
  if (rawMin >= 110) return Math.max(90, Math.min(300, Math.round(rawMin / 15) * 15));
  return Math.max(35, Math.min(300, Math.round(rawMin / 5) * 5));
}

export function formatDurHuman(min: number, isEn = false): string {
  if (min >= 120 && min % 60 === 0) return `${min / 60}h`;
  if (min >= 120 && min % 30 === 0) return `${(min / 60).toFixed(1)}h`;
  return isEn ? `${min}m` : `${min}分钟`;
}

function parseWeekdaysFromClauses(text: string, keywordRe: RegExp): number[] {
  const out: number[] = [];
  const wdPatterns: Array<[RegExp, number]> = [
    [/周一|星期一|礼拜一|\bmon(?:day)?\b/i, 1],
    [/周二|星期二|礼拜二|\btue(?:sday)?\b/i, 2],
    [/周三|星期三|礼拜三|\bwed(?:nesday)?\b/i, 3],
    [/周四|星期四|礼拜四|\bthu(?:rsday)?\b/i, 4],
    [/周五|星期五|礼拜五|\bfri(?:day)?\b/i, 5],
    [/周六|星期六|礼拜六|\bsat(?:urday)?\b/i, 6],
    [/周日|周天|星期日|星期天|\bsun(?:day)?\b/i, 7],
  ];
  for (const clause of text.split(/[，,。；;、\n]/)) {
    if (!keywordRe.test(clause)) continue;
    for (const [re, wd] of wdPatterns) {
      if (re.test(clause) && !out.includes(wd)) out.push(wd);
    }
  }
  return out.sort((a, b) => a - b);
}

function parseExplicitWeekdayWindowCapMin(notes: string): number | null {
  const m = notes.match(
    /(?:周中|工作日|晚[上间]?|晨练|早[上晨]?)\s*(\d{1,2})[:：点](\d{2})?\s*[-–~到至]\s*(\d{1,2})[:：点](\d{2})?/
  );
  if (!m) return null;
  let sh = Number(m[1]);
  const sm = Number(m[2] || 0);
  let eh = Number(m[3]);
  const em = Number(m[4] || 0);
  if (sh < 12 && eh < 12 && /晚/.test(m[0])) {
    sh += 12;
    eh += 12;
  } else if (eh < sh && eh <= 11) {
    eh += 12;
  }
  const span = eh * 60 + em - (sh * 60 + sm);
  return span >= 35 && span <= 240 ? span : null;
}

function readPreviewBars(w: Workout | null | undefined): PreviewBarTuple[] {
  if (!w) return [];
  if (Array.isArray(w.preview_bars) && w.preview_bars.length > 0) return w.preview_bars;
  const legacy = (w as unknown as { previewBars?: PreviewBarTuple[] }).previewBars;
  return Array.isArray(legacy) ? legacy : [];
}

export function getMaxWorkoutBlockPower(w: Workout | null | undefined): number {
  if (!w) return 0;
  let maxP = 0;
  if (Array.isArray(w.blocks) && w.blocks.length > 0) {
    for (const b of w.blocks) {
      const p = Math.max(b.power ?? 0, b.powerLow ?? 0, b.powerHigh ?? 0);
      if (p > maxP) maxP = p;
    }
  }
  const bars = readPreviewBars(w);
  for (const bar of bars) {
    if (Array.isArray(bar) && bar[3] !== 1) {
      const p = Math.max(Number(bar[1] || 0), Number(bar[2] || 0));
      if (p > maxP) maxP = p;
    }
  }
  return maxP;
}

/**
 * Strictly verifies that a workout is genuinely pure Z1/Z2 aerobic endurance/recovery
 * (rejects workouts like "甜区 4×8m · Jordan" whose overall NP averages 0.74 due to warmup/cooldown
 * despite containing 88–92% FTP Sweet Spot blocks!).
 */
export function isPureAerobicWorkout(w: Workout | null | undefined): boolean {
  if (!w) return false;
  const cat = String(w.category || '').toLowerCase();
  if (cat !== 'endurance' && cat !== 'recovery') return false;
  if (AEROBIC_DISQUALIFY_TITLE_RE.test(w.name || '')) return false;
  const np = w.normalized_power_pct || 0;
  if (np > 0.73) return false;
  if (cat === 'recovery' && np > 0 && np <= 0.62) return true;
  const maxBlockP = getMaxWorkoutBlockPower(w);
  if (maxBlockP > 0.77) return false;
  return true;
}

/**
 * Checks whether a planned or candidate workout counts as a Sweet Spot / Threshold / VO2 / Anaerobic
 * quality session that MUST NOT be stacked back-to-back (<48h) right after a Threshold/Quality day.
 */
export function isHighIntensityWorkout(
  w: Workout | null | undefined,
  titleOverride?: string | null
): boolean {
  const title = `${titleOverride || ''} ${w?.name || ''}`.trim();
  if (HIGH_INTENSITY_TITLE_RE.test(title)) return true;
  if (!w) return false;
  const cat = String(w.category || '').toLowerCase();
  if (['sweetspot', 'threshold', 'vo2max', 'anaerobic', 'sprint'].includes(cat)) return true;
  if ((w.normalized_power_pct || 0) >= 0.79) return true;
  if (Array.isArray(w.blocks)) {
    for (const b of w.blocks) {
      const p = Math.max(b.power ?? 0, b.powerHigh ?? 0, b.powerLow ?? 0);
      const dur = (b.duration || 0) * Math.max(1, b.repeat || 1);
      if ((dur >= 180 && p >= 0.84) || (dur >= 30 && p >= 1.0)) return true;
    }
  }
  const bars = readPreviewBars(w);
  for (const bar of bars) {
    const dur = Number(bar[0] || 0);
    const p = Math.max(Number(bar[1] || 0), Number(bar[2] || 0));
    if ((dur >= 180 && p >= 0.84) || (dur >= 30 && p >= 1.0)) return true;
  }
  return false;
}

/**
 * Checks whether `dateYmd` already had a completed quality/threshold ride OR (if no completed ride yet on `dateYmd`)
 * has a scheduled high-intensity workout on `dateYmd`.
 */
export function didHaveQualityOnDate(params: {
  dateYmd: string;
  activities?: ActivityRecord[];
  scheduledWorkouts?: ScheduledWorkoutItem[];
  activePlan?: TrainingPlan | null;
}): boolean {
  const { dateYmd, activities = [], scheduledWorkouts = [], activePlan = null } = params;
  const dayRides = activities.filter(
    (a) => a && a.date && a.date.slice(0, 10) === dateYmd && (a.movingSec || 0) >= 1200
  );
  if (dayRides.length > 0) {
    return dayRides.some(
      (a) =>
        Boolean(a.countsAsQuality) ||
        (a.intensityFactor || 0) >= 0.81 ||
        a.stimulusClass === 'tempo_threshold' ||
        a.stimulusClass === 'vo2_climb' ||
        a.stimulusClass === 'mixed_quality' ||
        HIGH_INTENSITY_TITLE_RE.test(a.name || '')
    );
  }
  const sched = scheduledWorkouts.find(
    (s) => s && s.date === dateYmd && s.status !== 'skipped'
  );
  if (sched) {
    return isHighIntensityWorkout(sched.workout, sched.title);
  }
  const overriddenPlan = scheduledWorkouts.some(
    (s) => s && s.date === dateYmd && s.source === 'plan_override'
  );
  const planDay =
    !overriddenPlan && activePlan?.appliedToCalendar === true
      ? activePlan.days?.find((d) => d && d.date === dateYmd && d.dayType !== 'rest')
      : null;
  if (planDay) {
    return (
      planDay.dayType === 'quality' ||
      isHighIntensityWorkout(planDay.workout, planDay.title)
    );
  }
  return false;
}

/**
 * Mines the rider's 7-day Personal Habit Blueprint from 28d + 90d rides, strength logs,
 * and saved Coach Brain / Coach Memory facts.
 */
export function buildPersonalWeekHabitBlueprint(params: {
  todayYmd: string;
  activities?: ActivityRecord[];
  strengthActivities?: StrengthActivityRecord[];
  coachBrain?: CoachBrainState | null;
  coachMemory?: CoachMemoryProfile | null;
}): PersonalWeekHabitBlueprint {
  const {
    todayYmd,
    activities = [],
    strengthActivities = [],
    coachBrain = null,
    coachMemory = null,
  } = params;

  const factText = coachBrain
    ? Object.values(coachBrain.facts || {})
        .map((f) => `${f.summaryZh} ${f.summaryEn}`)
        .join('；')
    : '';
  const allNotes = `${coachMemory?.customNotes || ''}；${factText}`;

  const explicitRestSet = new Set(
    parseWeekdaysFromClauses(allNotes, /休息|全休|不骑|不练|rest|off day/i)
  );
  const explicitQualitySet = new Set(
    parseWeekdaysFromClauses(allNotes, /阈值|强度|甜区|间歇|vo2|质量|threshold|quality|interval/i)
  );
  const explicitLongSet = new Set(
    parseWeekdaysFromClauses(allNotes, /长骑|长距离|拉练|团练|long ride|endurance ride/i)
  );
  const explicitRideSet = new Set([
    ...explicitQualitySet,
    ...explicitLongSet,
    ...parseWeekdaysFromClauses(allNotes, /固定骑|常骑|骑台子|有氧/i),
  ]);

  const strengthDaySet = new Set<number>(coachMemory?.strengthDays || []);
  const strCountByWd: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0 };
  for (const s of strengthActivities) {
    if (!s?.date) continue;
    const age = diffDaysUtc(todayYmd, s.date.slice(0, 10));
    if (age >= 0 && age <= 45) {
      strCountByWd[getIsoWeekday(s.date.slice(0, 10))]++;
    }
  }
  for (let wd = 1; wd <= 7; wd++) {
    if (strCountByWd[wd] >= 2) strengthDaySet.add(wd);
  }

  const weekdayDurationCapMin = parseExplicitWeekdayWindowCapMin(allNotes);

  const rides90 = (activities || []).filter((a) => {
    if (!a?.date || (a.movingSec || 0) < 900) return false;
    const age = diffDaysUtc(todayYmd, a.date.slice(0, 10));
    return age >= 0 && age <= 90;
  });

  const dayMap90 = new Map<string, { sec: number; isQuality: boolean }>();
  let z4PlusSec = 0;
  let zonedTotalSec = 0;
  for (const r of rides90) {
    const ymd = r.date.slice(0, 10);
    const cur = dayMap90.get(ymd) || { sec: 0, isQuality: false };
    cur.sec += r.movingSec || 0;
    if (r.countsAsQuality || (r.intensityFactor || 0) >= 0.82) cur.isQuality = true;
    dayMap90.set(ymd, cur);

    if (r.zoneSeconds) {
      const zTot = Object.values(r.zoneSeconds).reduce((s, v) => s + (Number(v) || 0), 0);
      if (zTot >= 300) {
        zonedTotalSec += zTot;
        z4PlusSec +=
          (Number(r.zoneSeconds.Z4) || 0) +
          (Number(r.zoneSeconds.Z5) || 0) +
          (Number(r.zoneSeconds.Z6) || 0) +
          (Number(r.zoneSeconds.Z7) || 0);
      }
    }
  }
  const qualityPct90d =
    zonedTotalSec >= 3600 ? Math.round((z4PlusSec / zonedTotalSec) * 1000) / 10 : 8;

  const hasEnoughHistory = dayMap90.size >= 5;
  const weeks90 = new Set<string>();
  const weeks28 = new Set<string>();
  const mins90ByWd: Record<number, number[]> = { 1: [], 2: [], 3: [], 4: [], 5: [], 6: [], 7: [] };
  const mins28ByWd: Record<number, number[]> = { 1: [], 2: [], 3: [], 4: [], 5: [], 6: [], 7: [] };
  const qual90ByWd: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0 };
  const qual28ByWd: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0 };
  const weekSecTotals = new Map<string, number>();

  let sampleRideDays = 0;
  for (const [ymd, info] of dayMap90.entries()) {
    if (info.sec < 1200) continue;
    sampleRideDays++;
    const wd = getIsoWeekday(ymd);
    const wkKey = getMondayOfWeek(ymd);
    const age = diffDaysUtc(todayYmd, ymd);
    weeks90.add(wkKey);
    weekSecTotals.set(wkKey, (weekSecTotals.get(wkKey) || 0) + info.sec);
    mins90ByWd[wd].push(info.sec / 60);
    if (info.isQuality) qual90ByWd[wd]++;
    if (age <= 28) {
      weeks28.add(wkKey);
      mins28ByWd[wd].push(info.sec / 60);
      if (info.isQuality) qual28ByWd[wd]++;
    }
  }

  const activeWeeks90 = Math.max(2, weeks90.size);
  const activeWeeks28 = weeks28.size;

  const days: Record<number, WeekdayHabitSlot> = {};
  for (let wd = 1; wd <= 7; wd++) {
    const arr90 = [...mins90ByWd[wd]].sort((a, b) => a - b);
    const arr28 = [...mins28ByWd[wd]].sort((a, b) => a - b);
    const freq90 = Math.min(1, arr90.length / activeWeeks90);
    const freq28 = activeWeeks28 >= 2 ? Math.min(1, arr28.length / activeWeeks28) : freq90;
    const blendedRideFreq = hasEnoughHistory
      ? Math.round((activeWeeks28 >= 2 ? freq28 * 0.65 + freq90 * 0.35 : freq90) * 100) / 100
      : [2, 4, 6, 7].includes(wd)
        ? 0.75
        : 0;

    const durPool = arr28.length >= 2 ? arr28 : arr90;
    let rawMin = 0;
    if (durPool.length > 0) {
      const avg = durPool.reduce((s, v) => s + v, 0) / durPool.length;
      const p75 = percentileAsc(durPool, 0.75);
      rawMin = avg * 0.5 + p75 * 0.5;
    } else if (!hasEnoughHistory && [2, 4, 6, 7].includes(wd)) {
      rawMin = wd === 7 ? 120 : wd === 6 ? 75 : 60;
    }
    if (wd <= 5 && weekdayDurationCapMin && rawMin > weekdayDurationCapMin) {
      rawMin = weekdayDurationCapMin;
    }
    let typicalMin = roundHabitMinutes(rawMin);

    const q90Rate = arr90.length > 0 ? qual90ByWd[wd] / arr90.length : 0;
    const q28Rate = arr28.length > 0 ? qual28ByWd[wd] / arr28.length : q90Rate;
    const qualityShare =
      Math.round((arr28.length >= 2 ? q28Rate * 0.65 + q90Rate * 0.35 : q90Rate) * 100) / 100;

    const isExplicitRest = explicitRestSet.has(wd);
    const isExplicitQuality = explicitQualitySet.has(wd);
    const isExplicitLong = explicitLongSet.has(wd);
    const isHabitualRide =
      !isExplicitRest &&
      (isExplicitQuality ||
        isExplicitLong ||
        explicitRideSet.has(wd) ||
        blendedRideFreq >= 0.38);

    if (isExplicitRest) {
      typicalMin = 0;
    } else if (isHabitualRide && typicalMin < 45) {
      typicalMin = wd >= 6 ? 90 : 60;
    }

    days[wd] = {
      isoWeekday: wd,
      labelZh: ISO_WD_ZH[wd],
      labelEn: ISO_WD_EN[wd],
      observedRideCount90d: arr90.length,
      observedRideCount28d: arr28.length,
      blendedRideFreq,
      typicalMin,
      qualityShare,
      isHabitualRest: isExplicitRest || !isHabitualRide,
      isHabitualRide,
      isExplicitRest,
      isExplicitQuality,
      isExplicitLong,
      hasHabitualStrength: strengthDaySet.has(wd),
      role: 'rest',
    };
  }

  let habitualActiveDays = [1, 2, 3, 4, 5, 6, 7].filter((wd) => days[wd].isHabitualRide);
  if (habitualActiveDays.length < 3 && hasEnoughHistory) {
    habitualActiveDays = [1, 2, 3, 4, 5, 6, 7].filter(
      (wd) => !days[wd].isExplicitRest && (days[wd].blendedRideFreq >= 0.25 || days[wd].typicalMin >= 60)
    );
  }
  if (habitualActiveDays.length < 2) {
    habitualActiveDays = [2, 4, 6, 7].filter((wd) => !days[wd].isExplicitRest);
  }
  for (let wd = 1; wd <= 7; wd++) {
    const active = habitualActiveDays.includes(wd);
    days[wd].isHabitualRide = active;
    days[wd].isHabitualRest = !active;
    if (!active) days[wd].typicalMin = 0;
    else if (days[wd].typicalMin < 45) days[wd].typicalMin = wd >= 6 ? 90 : 60;
  }
  const habitualRestDays = [1, 2, 3, 4, 5, 6, 7].filter((wd) => !habitualActiveDays.includes(wd));

  let primaryLongWeekday = habitualActiveDays[habitualActiveDays.length - 1] || 7;
  let bestLongScore = -1;
  for (const wd of habitualActiveDays) {
    const slot = days[wd];
    const score =
      (slot.isExplicitLong ? 120 : 0) +
      slot.typicalMin * Math.sqrt(Math.max(0.25, slot.blendedRideFreq));
    if (score > bestLongScore) {
      bestLongScore = score;
      primaryLongWeekday = wd;
    }
  }

  const candidateQualityPool =
    habitualActiveDays.length >= 3
      ? habitualActiveDays.filter((wd) => wd !== primaryLongWeekday)
      : [...habitualActiveDays];

  const qualityScore = (wd: number): number => {
    const s = days[wd];
    return (
      (s.isExplicitQuality ? 100 : 0) +
      s.qualityShare * 55 +
      s.blendedRideFreq * 20 -
      (s.hasHabitualStrength ? 22 : 0)
    );
  };

  let bestPair: [number, number] | null = null;
  let bestPairScore = -999;
  for (let i = 0; i < candidateQualityPool.length; i++) {
    for (let j = i + 1; j < candidateQualityPool.length; j++) {
      const a = candidateQualityPool[i];
      const b = candidateQualityPool[j];
      if (Math.abs(b - a) >= 2 && 7 - Math.abs(b - a) >= 2) {
        const sc = qualityScore(a) + qualityScore(b);
        if (sc > bestPairScore) {
          bestPairScore = sc;
          bestPair = [a, b];
        }
      }
    }
  }
  if (!bestPair) {
    const sortedByQ = [...candidateQualityPool].sort((a, b) => qualityScore(b) - qualityScore(a));
    const first = sortedByQ[0] || 2;
    const second =
      habitualActiveDays.find((wd) => wd !== first && Math.abs(wd - first) >= 2) ||
      sortedByQ[1] ||
      4;
    bestPair = [Math.min(first, second), Math.max(first, second)];
  }

  for (const wd of habitualActiveDays) {
    if (wd === primaryLongWeekday || (days[wd].typicalMin >= 150 && !bestPair.includes(wd))) {
      days[wd].role = 'long_endurance';
    } else if (bestPair.includes(wd)) {
      days[wd].role = 'quality_habit';
    } else {
      days[wd].role = 'aerobic_steady';
    }
  }

  const sumHabitHours =
    habitualActiveDays.reduce((s, wd) => s + (days[wd].typicalMin || 0), 0) / 60;
  const wkHoursArr = Array.from(weekSecTotals.values())
    .map((s) => s / 3600)
    .filter((h) => h >= 2)
    .sort((a, b) => a - b);
  const empiricalWkH =
    wkHoursArr.length >= 2
      ? (wkHoursArr.reduce((s, v) => s + v, 0) / wkHoursArr.length) * 0.45 +
        percentileAsc(wkHoursArr, 0.75) * 0.55
      : sumHabitHours;
  const typicalWeeklyHours =
    Math.round(
      Math.max(3.5, Math.min(25, hasEnoughHistory ? sumHabitHours * 0.6 + empiricalWkH * 0.4 : sumHabitHours)) *
        10
    ) / 10;

  return {
    hasEnoughHistory,
    sampleRideCount: rides90.length,
    sampleRideDays,
    typicalWeeklyHours,
    qualityPct90d,
    habitualActiveDays,
    habitualRestDays,
    primaryLongWeekday,
    recommendedQualityPair: bestPair,
    weekdayDurationCapMin,
    days,
  };
}

/**
 * Resolves the rider's habitual duration (in minutes) for `targetDateYmd`.
 * If `targetDateYmd` falls on a habitual rest weekday, falls back to their typical weekday riding duration
 * rather than shrinking a 2h–2.5h rider down to a generic 60m card.
 */
export function resolveHabitTargetDurationMin(
  blueprint: PersonalWeekHabitBlueprint,
  targetDateYmd: string
): number {
  const wd = getIsoWeekday(targetDateYmd);
  const slot = blueprint.days[wd];
  if (slot && slot.typicalMin >= 45) {
    return slot.typicalMin;
  }
  if (!blueprint.hasEnoughHistory) {
    return wd >= 6 ? 90 : 60;
  }
  const weekdayMins = [1, 2, 3, 4, 5]
    .map((d) => blueprint.days[d]?.typicalMin || 0)
    .filter((m) => m >= 45)
    .sort((a, b) => a - b);
  if (weekdayMins.length > 0) {
    return roundHabitMinutes(percentileAsc(weekdayMins, 0.5));
  }
  const allMins = blueprint.habitualActiveDays
    .map((d) => blueprint.days[d]?.typicalMin || 0)
    .filter((m) => m >= 45)
    .sort((a, b) => a - b);
  return allMins.length > 0 ? roundHabitMinutes(percentileAsc(allMins, 0.5)) : 60;
}

/**
 * Synthesizes an exact-duration, 100% pure Z1/Z2 steady aerobic workout (zero Z3/Sweet Spot intervals!)
 * with precomputed `preview_bars` so inline cards render smoothly and respect post-threshold 48h recovery.
 */
export function buildPureSteadyZ2Workout(params: {
  durationMin: number;
  isPostQuality?: boolean;
  locale?: 'zh' | 'en';
  customTitle?: string;
  customNote?: string;
}): Workout {
  const targetMin = Math.max(30, Math.min(360, Math.round(params.durationMin)));
  const targetSec = targetMin * 60;
  const isEn = params.locale === 'en';
  const isPost = Boolean(params.isPostQuality);

  const warmSec = targetMin >= 120 ? 720 : targetMin >= 60 ? 540 : 360;
  const coolSec = targetMin >= 120 ? 600 : targetMin >= 60 ? 420 : 300;
  const mainSec = Math.max(600, targetSec - warmSec - coolSec);

  const lowZ2 = isPost ? 0.63 : 0.66;
  const midZ2 = isPost ? 0.67 : 0.7;
  const segCount = mainSec >= 7200 ? 4 : mainSec >= 3600 ? 3 : 2;
  const baseSegSec = Math.floor(mainSec / segCount / 60) * 60;

  const blocks: WorkoutBlock[] = [
    {
      type: 'Warmup',
      duration: warmSec,
      powerLow: 0.48,
      powerHigh: lowZ2,
      cadence: 88,
      text: isEn ? 'Progressive easy spin warmup' : '渐进轻踏热身，观察前15分钟心率反应',
    },
  ];

  let allocatedMain = 0;
  for (let i = 0; i < segCount; i++) {
    const dur = i === segCount - 1 ? mainSec - allocatedMain : baseSegSec;
    allocatedMain += dur;
    const p = i % 2 === 0 ? lowZ2 : midZ2;
    blocks.push({
      type: 'SteadyState',
      duration: dur,
      power: p,
      cadence: i % 2 === 0 ? 90 : 88,
      text: isPost
        ? isEn
          ? 'Strict low-Z2 aerobic cruise — absorb yesterday’s quality load'
          : '严格稳在低强度有氧区，顺畅踩踏消化昨日高强度负荷'
        : isEn
          ? 'Steady Z2 aerobic cruise — cap HR drift & fuel steadily'
          : '稳态 Z2 有氧巡航，保持呼吸平稳与稳定补水补碳',
    });
  }

  blocks.push({
    type: 'Cooldown',
    duration: coolSec,
    powerLow: lowZ2,
    powerHigh: 0.46,
    cadence: 90,
    text: isEn ? 'Easy spin cooldown' : '轻松高踏频冷身收尾',
  });

  const preview_bars: PreviewBarTuple[] = blocks.map((b) => [
    b.duration,
    b.powerLow ?? b.power ?? lowZ2,
    b.powerHigh ?? b.power ?? lowZ2,
    0,
  ]);

  let weightedP4 = 0;
  for (const b of blocks) {
    const avgP = b.power ?? ((b.powerLow ?? lowZ2) + (b.powerHigh ?? lowZ2)) / 2;
    weightedP4 += b.duration * Math.pow(avgP, 4);
  }
  const npPct = Math.round(Math.pow(weightedP4 / targetSec, 0.25) * 100) / 100;
  const durHuman = formatDurHuman(targetMin, isEn);

  const defaultTitle = isPost
    ? isEn
      ? `Steady Low-Z2 Aerobic Endurance · ${durHuman}`
      : `低强度稳态有氧耐力 · ${durHuman}`
    : isEn
      ? `Steady Z2 Aerobic Endurance · ${durHuman}`
      : `稳态有氧耐力 · ${durHuman}`;
  const defaultDesc = isPost
    ? isEn
      ? `Tailored ${durHuman} steady low-Z2 session (${Math.round(lowZ2 * 100)}–${Math.round(midZ2 * 100)}% FTP) matching your habitual duration while giving ≥48h recovery after yesterday’s hard session.`
      : `贴合你平时 ${durHuman} 骑行习惯的低强度稳态有氧课（全程 ${Math.round(lowZ2 * 100)}%–${Math.round(midZ2 * 100)}% FTP），既保住有氧容量又给前一天的高强度课留足 48 小时恢复窗口。`
    : isEn
      ? `Tailored ${durHuman} steady Z2 aerobic base session (${Math.round(lowZ2 * 100)}–${Math.round(midZ2 * 100)}% FTP) matched to your habitual ride duration.`
      : `贴合你平时 ${durHuman} 骑行习惯的稳态 Z2 有氧耐力课（全程 ${Math.round(lowZ2 * 100)}%–${Math.round(midZ2 * 100)}% FTP），夯实有氧底座。`;

  return {
    id: `habit_z2_${isPost ? 'postq' : 'base'}_${targetMin}m`,
    name: params.customTitle || defaultTitle,
    description: params.customNote || defaultDesc,
    category: 'endurance',
    source: 'CyclingHub Coach',
    sportType: 'bike',
    tags: ['endurance', 'z2'],
    author: 'CyclingHub Coach',
    duration_seconds: targetSec,
    normalized_power_pct: npPct,
    blocks,
    preview_bars,
    raw_zwo_file: '',
  };
}

export function getDayEffectiveRideLoad(params: {
  dateYmd: string;
  todayYmd: string;
  activities?: ActivityRecord[];
  scheduledWorkouts?: ScheduledWorkoutItem[];
  activePlan?: TrainingPlan | null;
  explicitTodayMinOverride?: number | null;
  simulatedOverrides?: Map<string, { min: number; tss: number; isQuality: boolean }>;
}): DayEffectiveLoadSnapshot {
  const {
    dateYmd,
    todayYmd,
    activities = [],
    scheduledWorkouts = [],
    activePlan = null,
    explicitTodayMinOverride = null,
    simulatedOverrides,
  } = params;

  if (simulatedOverrides && simulatedOverrides.has(dateYmd)) {
    const sim = simulatedOverrides.get(dateYmd)!;
    return {
      dateYmd,
      min: sim.min,
      tss: sim.tss,
      isQuality: sim.isQuality,
      title: null,
      source: 'override',
    };
  }

  const dayRides = activities.filter(
    (a) => a && a.date && a.date.slice(0, 10) === dateYmd && (a.movingSec || 0) >= 1200
  );
  if (dayRides.length > 0) {
    let min = Math.round(dayRides.reduce((s, a) => s + (a.movingSec || 0), 0) / 60);
    let tss = Math.round(
      dayRides.reduce(
        (s, a) => s + (a.tss || ((a.movingSec || 0) / 3600) * Math.pow(a.intensityFactor || 0.65, 2) * 100),
        0
      )
    );
    const isQuality = dayRides.some(
      (a) =>
        Boolean(a.countsAsQuality) ||
        (a.intensityFactor || 0) >= 0.81 ||
        a.stimulusClass === 'tempo_threshold' ||
        a.stimulusClass === 'vo2_climb' ||
        a.stimulusClass === 'mixed_quality' ||
        HIGH_INTENSITY_TITLE_RE.test(a.name || '')
    );
    if (dateYmd === todayYmd && explicitTodayMinOverride && explicitTodayMinOverride > min) {
      min = explicitTodayMinOverride;
      tss = Math.max(tss, Math.round((min / 60) * 44));
    }
    return {
      dateYmd,
      min,
      tss,
      isQuality,
      title: dayRides[0].name || null,
      source: 'completed',
    };
  }

  if (dateYmd >= todayYmd) {
    const sched = scheduledWorkouts.find(
      (s) => s && s.date === dateYmd && s.status !== 'skipped'
    );
    const overriddenPlan = scheduledWorkouts.some(
      (s) => s && s.date === dateYmd && s.source === 'plan_override'
    );
    const planDay =
      !sched &&
      !overriddenPlan &&
      activePlan?.appliedToCalendar === true &&
      Array.isArray(activePlan?.days)
        ? activePlan!.days.find((d) => d && d.date === dateYmd && d.dayType !== 'rest')
        : null;
    const w = sched?.workout || planDay?.workout || null;
    const title = sched?.title || planDay?.title || w?.name || null;
    if (w || title) {
      let min = w?.duration_seconds ? Math.round(w.duration_seconds / 60) : 60;
      const np = w?.normalized_power_pct || 0.66;
      let tss = Math.round((min / 60) * np * np * 100);
      const isQuality =
        isHighIntensityWorkout(w, title) || Boolean(planDay && planDay.dayType === 'quality');
      if (dateYmd === todayYmd && explicitTodayMinOverride && explicitTodayMinOverride > min) {
        min = explicitTodayMinOverride;
        tss = Math.max(tss, Math.round((min / 60) * 44));
      }
      return {
        dateYmd,
        min,
        tss,
        isQuality,
        title,
        source: 'planned',
      };
    }
    if (dateYmd === todayYmd && explicitTodayMinOverride) {
      return {
        dateYmd,
        min: explicitTodayMinOverride,
        tss: Math.round((explicitTodayMinOverride / 60) * 44),
        isQuality: false,
        title: `${explicitTodayMinOverride}m planned ride`,
        source: 'override',
      };
    }
  }

  return {
    dateYmd,
    min: 0,
    tss: 0,
    isQuality: false,
    title: null,
    source: 'none',
  };
}

/**
 * Evaluates whether `targetDateYmd` is physiologically eligible for a Sweet Spot / Threshold / Over-Under / VO2
 * high-intensity session, cleanly separating TWO enforcement tiers:
 *   - `HARD_VETO` (`allowHighIntensity: false`): injury/DOMS/glycogen/illness/sleep<4.5h/48h back-to-back/3d heavy cap/ultra-long
 *   - `SOFT_CAUTION` (`allowHighIntensity: true`): moderate negative TSB (-12..-28) or veteran high-CTL accumulation
 *     with normal HRV/sleep, or mild physiological offset — scheduling is ALLOWED with explicit warmup/step-down/bailout guidance.
 *   - `ALLOW` (`allowHighIntensity: true`): fresh green window.
 */
export function evaluateDayIntensityEligibility(params: {
  targetDateYmd: string;
  todayYmd: string;
  activities?: ActivityRecord[];
  crossSportActivities?: CrossSportActivityRecord[];
  scheduledWorkouts?: ScheduledWorkoutItem[];
  activePlan?: TrainingPlan | null;
  blueprint?: PersonalWeekHabitBlueprint | null;
  explicitTodayMinOverride?: number | null;
  simulatedOverrides?: Map<string, { min: number; tss: number; isQuality: boolean }>;
  ctl?: number | null;
  tsb?: number | null;
  wellnessRecent?: WellnessSnapshot[];
  hardVetoReasons?: string[];
  softCautionReasons?: string[];
}): DayIntensityEligibilityResult {
  const {
    targetDateYmd,
    todayYmd,
    activities,
    crossSportActivities = [],
    scheduledWorkouts,
    activePlan,
    blueprint,
    explicitTodayMinOverride,
    simulatedOverrides,
    ctl = null,
    tsb = null,
    wellnessRecent,
    hardVetoReasons = [],
    softCautionReasons = [],
  } = params;

  const loadAt = (delta: number) =>
    getDayEffectiveRideLoad({
      dateYmd: shiftYmdUtc(targetDateYmd, delta),
      todayYmd,
      activities,
      scheduledWorkouts,
      activePlan,
      explicitTodayMinOverride,
      simulatedOverrides,
    });

  const dMinus1 = loadAt(-1);
  const dMinus2 = loadAt(-2);
  const dMinus3 = loadAt(-3);

  const safeCross = Array.isArray(crossSportActivities) ? crossSportActivities : [];
  const crossAtDate = (ymd: string) =>
    safeCross.filter((c) => Boolean(c) && typeof c.date === 'string' && c.date.slice(0, 10) === ymd);
  const crossSystemicLoad = (ymd: string): { systemicTss: number; legEquivMin: number } => {
    const items = crossAtDate(ymd);
    let systemicTss = 0;
    let legEquivMin = 0;
    for (const item of items) {
      const weight = item.sport === 'run' ? 1.0 : 0.85;
      const legWeight = item.sport === 'run' ? 1.0 : 0.35;
      systemicTss += Math.round((item.tss || 0) * weight);
      legEquivMin += Math.round((item.durationMin || 0) * legWeight);
    }
    return { systemicTss, legEquivMin };
  };
  const xs1 = crossSystemicLoad(dMinus1.dateYmd);
  const xs2 = crossSystemicLoad(dMinus2.dateYmd);
  const xs3 = crossSystemicLoad(dMinus3.dateYmd);
  const recentRuns48h = [
    ...crossAtDate(targetDateYmd),
    ...crossAtDate(dMinus1.dateYmd),
  ].filter((c) => c.sport === 'run');
  const severeEccentricRun = recentRuns48h.find(
    (r) =>
      (r.tss || 0) >= 110 ||
      (r.durationMin || 0) >= 100 ||
      (Boolean(r.isQuality) && ((r.tss || 0) >= 85 || (r.durationMin || 0) >= 65))
  );
  const moderateEccentricRun = !severeEccentricRun
    ? recentRuns48h.find(
        (r) => Boolean(r.isQuality) || (r.tss || 0) >= 68 || (r.durationMin || 0) >= 55
      )
    : undefined;

  const sum3dMin = dMinus1.min + dMinus2.min + dMinus3.min + xs1.legEquivMin + xs2.legEquivMin + xs3.legEquivMin;
  const sum3dTss = dMinus1.tss + dMinus2.tss + dMinus3.tss + xs1.systemicTss + xs2.systemicTss + xs3.systemicTss;
  const isHabitRest = Boolean(blueprint?.days[getIsoWeekday(targetDateYmd)]?.isHabitualRest);
  const isToday = targetDateYmd === todayYmd;

  // Deterministic wellness check (zero regex)
  let latestSleep: number | null = null;
  let latestHrv: number | null = null;
  let hrvBase: number | null = null;
  let latestRhr: number | null = null;
  let rhrBase: number | null = null;
  if (Array.isArray(wellnessRecent) && wellnessRecent.length > 0) {
    const sortedW = [...wellnessRecent].sort((a, b) => a.date.localeCompare(b.date));
    const latestW = sortedW[sortedW.length - 1];
    latestSleep = typeof latestW?.sleepHours === 'number' && latestW.sleepHours > 0 ? latestW.sleepHours : null;
    latestHrv = typeof latestW?.hrv === 'number' && latestW.hrv > 5 ? latestW.hrv : null;
    latestRhr = typeof latestW?.restingHr === 'number' && latestW.restingHr > 25 ? latestW.restingHr : null;
    const hrvArr = sortedW.map((w) => w.hrv).filter((v): v is number => typeof v === 'number' && v > 5);
    const rhrArr = sortedW.map((w) => w.restingHr).filter((v): v is number => typeof v === 'number' && v > 25);
    const baseHrvPool = (hrvArr.length >= 5 ? hrvArr.slice(0, -1) : hrvArr).sort((a, b) => a - b);
    const baseRhrPool = (rhrArr.length >= 5 ? rhrArr.slice(0, -1) : rhrArr).sort((a, b) => a - b);
    hrvBase = baseHrvPool.length > 0 ? percentileAsc(baseHrvPool, 0.5) : null;
    rhrBase = baseRhrPool.length > 0 ? percentileAsc(baseRhrPool, 0.5) : null;
  }

  const severeSleepCrash = latestSleep !== null && latestSleep < 4.5;
  const hrvDropRatio = hrvBase && latestHrv ? (hrvBase - latestHrv) / hrvBase : 0;
  const rhrRiseBpm = rhrBase && latestRhr ? latestRhr - rhrBase : 0;
  const severeWellnessRedline = hrvDropRatio >= 0.18 && rhrRiseBpm >= 5;
  const hrvInNorm = hrvBase === null || latestHrv === null || latestHrv >= hrvBase - 5;
  const rhrInNorm = rhrBase === null || latestRhr === null || latestRhr <= rhrBase + 2;
  const sleepInNorm = latestSleep === null || latestSleep >= 5.5;

  // ── TIER 1: HARD_VETO (tool-level hard block for objective safety & recovery closure) ──
  if (isToday && hardVetoReasons.length > 0) {
    return {
      allowHighIntensity: false,
      eligibilityTier: 'HARD_VETO',
      enforcementLevel: 'HARD_VETO',
      recommendRest: true,
      reason: 'hard_safety_veto',
      cautionNoteZh: `触发硬安全红线（${hardVetoReasons.join('、')}），禁止今日安排高强度课。`,
      cautionNoteEn: `Hard safety redline active (${hardVetoReasons.join(', ')}); high-intensity scheduling blocked today.`,
      softCautionGuidanceZh: null,
      softCautionGuidanceEn: null,
      dMinus1,
      dMinus2,
      dMinus3,
      sum3dMin,
      sum3dTss,
    };
  }

  if (isToday && (severeSleepCrash || severeWellnessRedline)) {
    return {
      allowHighIntensity: false,
      eligibilityTier: 'HARD_VETO',
      enforcementLevel: 'HARD_VETO',
      recommendRest: true,
      reason: 'severe_sleep_or_wellness_redline',
      cautionNoteZh: severeSleepCrash
        ? `昨晚严重缺觉（仅 ${latestSleep}h < 4.5h），触发硬安全保护窗，禁止排高强度。`
        : `今早 HRV 骤降 ${Math.round(hrvDropRatio * 100)}% 叠加静息心率飙升 +${Math.round(rhrRiseBpm)}bpm，触发硬生理保护窗。`,
      cautionNoteEn: severeSleepCrash
        ? `Severe sleep crash (${latestSleep}h < 4.5h) — hard safety veto on high-intensity today.`
        : `Objective physiological redline (HRV -${Math.round(hrvDropRatio * 100)}% & RHR +${Math.round(rhrRiseBpm)}bpm) — hard veto on intensity today.`,
      softCautionGuidanceZh: null,
      softCautionGuidanceEn: null,
      dMinus1,
      dMinus2,
      dMinus3,
      sum3dMin,
      sum3dTss,
    };
  }

  if (dMinus1.isQuality) {
    return {
      allowHighIntensity: false,
      eligibilityTier: 'HARD_VETO',
      enforcementLevel: 'HARD_VETO',
      recommendRest: isHabitRest,
      reason: 'prev_day_quality',
      cautionNoteZh: null,
      cautionNoteEn: null,
      softCautionGuidanceZh: null,
      softCautionGuidanceEn: null,
      dMinus1,
      dMinus2,
      dMinus3,
      sum3dMin,
      sum3dTss,
    };
  }

  if (severeEccentricRun) {
    return {
      allowHighIntensity: false,
      eligibilityTier: 'HARD_VETO',
      enforcementLevel: 'HARD_VETO',
      recommendRest: isHabitRest,
      reason: 'prev_day_eccentric_run',
      cautionNoteZh: `铁三跑步高离心保护：${severeEccentricRun.date.slice(5)} 完成了高冲击跑步「${severeEccentricRun.name}」（${severeEccentricRun.durationMin}m · ${Math.round(severeEccentricRun.tss)} TSS），股四头肌与跟腱处于离心恢复窗，禁止叠加高强度骑行间歇，建议改排 ≥90rpm 轻齿比 Z1/Z2 顺畅有氧或休整。`,
      cautionNoteEn: `Triathlon eccentric-run guard: heavy run "${severeEccentricRun.name}" on ${severeEccentricRun.date.slice(5)} (${severeEccentricRun.durationMin}m, ${Math.round(severeEccentricRun.tss)} TSS) leaves high lower-limb eccentric load — skip cycling intervals and use a smooth >=90rpm Z1/Z2 spin or recovery.`,
      softCautionGuidanceZh: null,
      softCautionGuidanceEn: null,
      dMinus1,
      dMinus2,
      dMinus3,
      sum3dMin,
      sum3dTss,
    };
  }

  if (dMinus2.isQuality && (dMinus1.min >= 135 || dMinus1.tss >= 105)) {
    return {
      allowHighIntensity: false,
      eligibilityTier: 'HARD_VETO',
      enforcementLevel: 'HARD_VETO',
      recommendRest: true,
      reason: 'quality_plus_long_endurance_block',
      cautionNoteZh: null,
      cautionNoteEn: null,
      softCautionGuidanceZh: null,
      softCautionGuidanceEn: null,
      dMinus1,
      dMinus2,
      dMinus3,
      sum3dMin,
      sum3dTss,
    };
  }

  const rodeAll3Days = dMinus1.min >= 45 && dMinus2.min >= 45 && dMinus3.min >= 45;
  if (
    sum3dTss >= 230 ||
    (rodeAll3Days && (sum3dMin >= 300 || sum3dTss >= 220))
  ) {
    return {
      allowHighIntensity: false,
      eligibilityTier: 'HARD_VETO',
      enforcementLevel: 'HARD_VETO',
      recommendRest:
        rodeAll3Days && ((isHabitRest && Boolean(blueprint?.hasEnoughHistory)) || sum3dMin >= 360),
      reason: 'consecutive_3d_block_cap',
      cautionNoteZh: null,
      cautionNoteEn: null,
      softCautionGuidanceZh: null,
      softCautionGuidanceEn: null,
      dMinus1,
      dMinus2,
      dMinus3,
      sum3dMin,
      sum3dTss,
    };
  }

  if (dMinus1.min >= 210 || dMinus1.tss >= 165) {
    return {
      allowHighIntensity: false,
      eligibilityTier: 'HARD_VETO',
      enforcementLevel: 'HARD_VETO',
      recommendRest: isHabitRest,
      reason: 'prev_day_ultra_long',
      cautionNoteZh: null,
      cautionNoteEn: null,
      softCautionGuidanceZh: null,
      softCautionGuidanceEn: null,
      dMinus1,
      dMinus2,
      dMinus3,
      sum3dMin,
      sum3dTss,
    };
  }

  // ── TIER 2: SOFT_CAUTION (allow scheduling with explicit warmup, step-down, and bailout guidance!) ──
  const defaultGuidanceZh =
    '建议延长热身至 15–20 分钟确认双腿打开度；主段可按体感微调降 3–5% FTP 或少做 1 组；守住清晰场中止损红线：一旦主段功率持续掉出目标瓦数 5% 以上或踏频明显发沉，立刻体面收手转 62–66% FTP 稳态 Z2 骑满时长。';
  const defaultGuidanceEn =
    'Extend warmup to 15–20 min to check leg opening; allow a 3–5% FTP step-down or 1 fewer rep if legs feel tight; Bailout Rule: if watts stay >5% below target or cadence bogs down, pull the plug cleanly and finish in steady 62–66% Z2.';

  const nearToday = diffDaysUtc(targetDateYmd, todayYmd) >= 0 && diffDaysUtc(targetDateYmd, todayYmd) <= 1;
  const hasEffectiveCtl = typeof ctl === 'number' && Number.isFinite(ctl) && ctl > 0;
  const hasEffectiveTsb = typeof tsb === 'number' && Number.isFinite(tsb);
  const isVeteranCtl = hasEffectiveCtl && ctl! >= 70;
  const moderateNegativeTsb =
    hasEffectiveTsb &&
    ((isVeteranCtl && tsb! <= -10 && tsb! >= -28) || (!isVeteranCtl && tsb! <= -12 && tsb! >= -25));

  if (isToday && softCautionReasons.length > 0) {
    return {
      allowHighIntensity: true,
      eligibilityTier: 'SOFT_CAUTION',
      enforcementLevel: 'SOFT_CAUTION',
      recommendRest: false,
      reason: 'physiology_soft_caution',
      cautionNoteZh: `当前存在软疲劳/生理偏移提示（${softCautionReasons.join('、')}），无硬安全红线冲突，允许带微调与止损线排课。`,
      cautionNoteEn: `Soft physiological caution active (${softCautionReasons.join(', ')}), no hard safety veto — scheduling allowed with step-down & bailout guidance.`,
      softCautionGuidanceZh: defaultGuidanceZh,
      softCautionGuidanceEn: defaultGuidanceEn,
      dMinus1,
      dMinus2,
      dMinus3,
      sum3dMin,
      sum3dTss,
    };
  }

  if (moderateEccentricRun) {
    return {
      allowHighIntensity: true,
      eligibilityTier: 'SOFT_CAUTION',
      enforcementLevel: 'SOFT_CAUTION',
      recommendRest: false,
      reason: 'eccentric_run_soft_caution',
      cautionNoteZh: `铁三跨项软警示：${moderateEccentricRun.date.slice(5)} 有跑步负荷「${moderateEccentricRun.name}」（${moderateEccentricRun.durationMin}m · ${Math.round(moderateEccentricRun.tss)} TSS），下肢带一定离心余震，允许排课但建议高踏频轻齿比并留好降档空间。`,
      cautionNoteEn: `Triathlon eccentric-run caution: recent run "${moderateEccentricRun.name}" (${moderateEccentricRun.durationMin}m, ${Math.round(moderateEccentricRun.tss)} TSS) adds lower-limb eccentric fatigue — allowed with >=90rpm smooth cadence and Bailout Rule.`,
      softCautionGuidanceZh:
        '建议延长热身至 15–20 分钟并保持 ≥90rpm 轻齿比高踏频，减少股四头肌与小腿离心压力；若间歇段掉瓦 >5% 或小腿/跟腱发紧，立刻转 62–66% FTP 稳态 Z2 顺畅转完。',
      softCautionGuidanceEn:
        'Extend warmup to 15–20 min at >=90rpm light gearing to spare eccentric calf/quad load; Bailout Rule: if watts drop >5% or calves/Achilles feel tight, switch smoothly to 62–66% Z2.',
      dMinus1,
      dMinus2,
      dMinus3,
      sum3dMin,
      sum3dTss,
    };
  }

  if (nearToday && moderateNegativeTsb && hrvInNorm && rhrInNorm && sleepInNorm) {
    return {
      allowHighIntensity: true,
      eligibilityTier: 'SOFT_CAUTION',
      enforcementLevel: 'SOFT_CAUTION',
      recommendRest: false,
      reason: isVeteranCtl ? 'veteran_accumulation_soft_caution' : 'moderate_load_soft_caution',
      cautionNoteZh: isVeteranCtl
        ? `老鸟常规蓄积期软警示：CTL ${Math.round(ctl!)} / TSB ${Math.round(tsb!)} 偏负，但 HRV、静息心率与睡眠均在常态带内且已满足 48h 强度间隔，允许按需排课，请附带热身延长与场中止损红线。`
        : `负荷轻中度偏紧软警示：当前 TSB ${Math.round(tsb!)}，但 HRV 与睡眠正常且无背靠背冲突，允许按需微调排课并附带止损红线。`,
      cautionNoteEn: isVeteranCtl
        ? `Veteran accumulation soft caution: CTL ${Math.round(ctl!)} / TSB ${Math.round(tsb!)} with normal HRV, RHR, and sleep plus >=48h intensity spacing — scheduling allowed with extended warmup and Bailout Rule.`
        : `Moderate negative TSB (${Math.round(tsb!)}) with normal HRV/sleep and clean 48h spacing — scheduling allowed with step-down & Bailout Rule.`,
      softCautionGuidanceZh: defaultGuidanceZh,
      softCautionGuidanceEn: defaultGuidanceEn,
      dMinus1,
      dMinus2,
      dMinus3,
      sum3dMin,
      sum3dTss,
    };
  }

  if (sum3dTss >= 170 || (rodeAll3Days && sum3dMin >= 240)) {
    return {
      allowHighIntensity: true,
      eligibilityTier: 'SOFT_CAUTION',
      enforcementLevel: 'SOFT_CAUTION',
      recommendRest: false,
      reason: 'moderate_load_soft_caution',
      cautionNoteZh: `近 3 天已累积 ${sum3dTss} TSS（${sum3dMin} 分钟），未触及硬保护拦截但下肢有一定蓄积疲劳，允许排课但建议附带延长热身与止损红线。`,
      cautionNoteEn: `Moderate 3-day accumulation (${sum3dTss} TSS / ${sum3dMin}m) — below hard veto cap, scheduling allowed with extended warmup and Bailout Rule.`,
      softCautionGuidanceZh: defaultGuidanceZh,
      softCautionGuidanceEn: defaultGuidanceEn,
      dMinus1,
      dMinus2,
      dMinus3,
      sum3dMin,
      sum3dTss,
    };
  }

  return {
    allowHighIntensity: true,
    eligibilityTier: 'ALLOW',
    enforcementLevel: 'ADVISORY',
    recommendRest: false,
    reason: 'fresh',
    cautionNoteZh: null,
    cautionNoteEn: null,
    softCautionGuidanceZh: null,
    softCautionGuidanceEn: null,
    dMinus1,
    dMinus2,
    dMinus3,
    sum3dMin,
    sum3dTss,
  };
}
