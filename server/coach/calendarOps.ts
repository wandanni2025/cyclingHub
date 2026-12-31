/**
 * Plugin: Daily Coach <-> Training Calendar Bidirectional Bridge (`server/coach/calendarOps.ts`).
 *
 * Core Principle — Habit-First Scheduling:
 * - Never impose a generic "Tue/Thu 60m + Sat 45m" template onto a rider with real history.
 * - `buildPersonalWeekHabitBlueprint` mines the rider's 28d (65% weight) + 90d (35% weight) activity
 *   history + explicit `coachBrain` / `coachMemory` preferences + `strengthActivities` to extract:
 *     1. Which weekdays they habitually REST vs RIDE (`周一/周五固定休`, `周二三四六日固定练`)
 *     2. How long they actually ride on EACH weekday (`周二~120m`, `周四~150m`, `周六~180m`, `周日~240m`)
 *     3. Which weekdays they habitually run QUALITY/THRESHOLD vs STEADY Z2 vs ANCHOR LONG RIDE
 *     4. Typical weekly total hours (`~14.5h/wk`), weekday time-window caps, and strength days.
 * - Both the LLM prompt (`formatPersonalHabitBlueprintForPrompt`) AND the deterministic planner /
 *   post-LLM guardrail (`alignWeeklyOpsWithPersonalHabits`) strictly honor this personal blueprint.
 */
import type {
  ActivityRecord,
  CoachBrainState,
  CoachChatScheduledCalendar,
  CoachChatScheduledCalendarEntry,
  CoachMemoryProfile,
  ScheduledWorkoutItem,
  StrengthActivityRecord,
  TrainingPlan,
  Workout,
  WorkoutBlock,
} from '../../src/types.ts';
import { buildTailoredDurationWorkout } from '../engines/racePlanEngine.ts';
import { dedupeScheduledWorkouts } from '../../src/utils/scheduledWorkoutDedup.ts';

export type CalendarOpFocus =
  | 'recovery'
  | 'endurance'
  | 'tempo'
  | 'sweetspot'
  | 'threshold'
  | 'vo2max'
  | 'anaerobic'
  | 'sprint';

export interface LlmCalendarOp {
  action: 'schedule' | 'clear';
  date: string;
  focus?: CalendarOpFocus;
  durationMin?: number;
  title?: string;
  note?: string;
}

export interface WeekdayHabitSlot {
  isoWeekday: number; // 1 = Mon .. 7 = Sun
  labelZh: string;
  labelEn: string;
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
  typicalWeeklyHours: number;
  qualityPct90d: number;
  habitualActiveDays: number[];
  habitualRestDays: number[];
  primaryLongWeekday: number;
  recommendedQualityPair: [number, number];
  weekdayDurationCapMin: number | null;
  days: Record<number, WeekdayHabitSlot>;
}

const VALID_FOCUSES = new Set<CalendarOpFocus>([
  'recovery',
  'endurance',
  'tempo',
  'sweetspot',
  'threshold',
  'vo2max',
  'anaerobic',
  'sprint',
]);

const HARD_FOCUSES = new Set<CalendarOpFocus>([
  'threshold',
  'vo2max',
  'anaerobic',
  'sprint',
]);

const ISO_WD_ZH = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'];
const ISO_WD_EN = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const WEEKDAY_ZH_SUN0 = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const WEEKDAY_EN_SUN0 = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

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

function diffDaysUtc(laterYmd: string, earlierYmd: string): number {
  const [y1, m1, d1] = laterYmd.slice(0, 10).split('-').map(Number);
  const [y2, m2, d2] = earlierYmd.slice(0, 10).split('-').map(Number);
  return Math.round(
    (Date.UTC(y1 || 2026, (m1 || 1) - 1, d1 || 1) -
      Date.UTC(y2 || 2026, (m2 || 1) - 1, d2 || 1)) /
      86_400_000
  );
}

function percentileAsc(sortedAsc: number[], q: number): number {
  if (sortedAsc.length === 0) return 0;
  if (sortedAsc.length === 1) return sortedAsc[0];
  const pos = (sortedAsc.length - 1) * Math.max(0, Math.min(1, q));
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sortedAsc[lo] + (sortedAsc[hi] - sortedAsc[lo]) * (pos - lo);
}

function roundHabitMinutes(rawMin: number): number {
  if (rawMin <= 0) return 0;
  if (rawMin >= 110) return Math.max(90, Math.min(300, Math.round(rawMin / 15) * 15));
  return Math.max(35, Math.min(300, Math.round(rawMin / 5) * 5));
}

function formatDurHuman(min: number, isEn = false): string {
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

function normalizeFocus(raw: unknown): CalendarOpFocus {
  const s = String(raw || '').trim().toLowerCase().replace(/[\s_-]+/g, '');
  if (VALID_FOCUSES.has(s as CalendarOpFocus)) return s as CalendarOpFocus;
  if (s === 'z1' || s === 'easy' || s === 'activerecovery') return 'recovery';
  if (s === 'z2' || s === 'aerobic' || s === 'long' || s === 'base') return 'endurance';
  if (s === 'z3') return 'tempo';
  if (s === 'ss' || s === 'sst' || s === 'sweetspot') return 'sweetspot';
  if (s === 'ftp' || s === 'z4' || s === 'overunder') return 'threshold';
  if (s === 'vo2' || s === 'z5') return 'vo2max';
  if (s === 'z6') return 'anaerobic';
  if (s === 'z7') return 'sprint';
  return 'endurance';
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
  for (const d of explicitRideSet) {
    // Explicit ride rule overrides accidental rest match unless explicitly marked rest-only
    if (!explicitRestSet.has(d)) continue;
  }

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

  // Aggregate daily riding totals across 90d and recent 28d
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

  for (const [ymd, info] of dayMap90.entries()) {
    if (info.sec < 1200) continue;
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

    // Prefer recent 28d duration when >=2 samples exist so current winter block volume is exact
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
      blendedRideFreq,
      typicalMin,
      qualityShare,
      isHabitualRest: isExplicitRest || !isHabitualRide,
      isHabitualRide,
      isExplicitRest,
      isExplicitQuality,
      isExplicitLong,
      hasHabitualStrength: strengthDaySet.has(wd),
      role: 'rest', // refined below
    };
  }

  let habitualActiveDays = [1, 2, 3, 4, 5, 6, 7].filter((wd) => days[wd].isHabitualRide);
  if (habitualActiveDays.length < 3 && hasEnoughHistory) {
    // Relax threshold to 0.25 if rider has sparse weeks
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

  // Primary anchor long-ride weekday (highest duration * sqrt(freq) among active days)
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

  // Pick optimal pair of quality weekdays >=48h apart (|wd2 - wd1| >= 2), keeping primaryLongWeekday as pure long endurance whenever >=3 active days exist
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
      // Check both intra-week >=2 days spacing AND wrap-around Mon/Sun spacing (>=2 days)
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

  // Assign day roles
  for (const wd of habitualActiveDays) {
    if (wd === primaryLongWeekday || (days[wd].typicalMin >= 150 && !bestPair.includes(wd))) {
      days[wd].role = 'long_endurance';
    } else if (bestPair.includes(wd)) {
      days[wd].role = 'quality_habit';
    } else {
      days[wd].role = 'aerobic_steady';
    }
  }

  // Typical weekly hours: prefer sum of habitual weekday typicalMins blended with p75 active week hours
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
 * Builds a deterministic, 100% habit-aligned week of `LlmCalendarOp[]` for a given Monday `weekMondayYmd`.
 * Respects the rider's exact habitual riding weekdays, rest weekdays, per-day typical durations,
 * and >=48h spacing between the 2 focused quality sessions.
 */
export function buildHabitAlignedWeekScheduleOps(params: {
  blueprint: PersonalWeekHabitBlueprint;
  weekMondayYmd: string;
  minDateYmd: string;
  userMessage?: string;
  locale?: 'zh' | 'en';
}): LlmCalendarOp[] {
  const { blueprint, weekMondayYmd, minDateYmd, userMessage = '', locale = 'zh' } = params;
  const isEn = locale === 'en';
  const msg = userMessage.toLowerCase();

  const wantsDeload = /减量|恢复周|轻松周|累|疲劳|deload|recovery week|easy week/i.test(msg);
  const durScale = wantsDeload ? 0.75 : 1.0;

  const needsMoreZ2 = blueprint.qualityPct90d >= 26 || /主攻有氧|纯有氧|堆有氧|base only/i.test(msg);
  const needsVo2 = /vo2|最大摄氧|冲刺|无氧|爬坡爆发/i.test(msg);

  const q1Focus: CalendarOpFocus = wantsDeload
    ? 'tempo'
    : needsMoreZ2
      ? 'sweetspot'
      : needsVo2
        ? 'vo2max'
        : 'threshold';
  const q2Focus: CalendarOpFocus = wantsDeload
    ? 'endurance'
    : needsMoreZ2
      ? 'endurance'
      : needsVo2
        ? 'threshold'
        : 'threshold';

  const [q1Wd, q2Wd] = blueprint.recommendedQualityPair;
  // Order primary quality on whichever of [q1Wd, q2Wd] has higher empirical qualityShare
  const primaryQWd =
    (blueprint.days[q1Wd]?.qualityShare || 0) >= (blueprint.days[q2Wd]?.qualityShare || 0)
      ? q1Wd
      : q2Wd;
  const secondaryQWd = primaryQWd === q1Wd ? q2Wd : q1Wd;

  const ops: LlmCalendarOp[] = [];
  for (const wd of blueprint.habitualActiveDays) {
    const date = shiftYmdUtc(weekMondayYmd, wd - 1);
    if (date < minDateYmd) continue;
    const slot = blueprint.days[wd];
    const durationMin = roundHabitMinutes(Math.max(45, (slot.typicalMin || 60) * durScale));

    if (wd === primaryQWd) {
      const isLongSlot = durationMin >= 135;
      const titleZh =
        q1Focus === 'threshold'
          ? isLongSlot
            ? '耐力长骑 + 持续阈值 3×15分'
            : '持续阈值推进 3×15分'
          : q1Focus === 'vo2max'
            ? '高摄氧间歇突破课'
            : '甜区稳态推进 3×15分';
      const titleEn =
        q1Focus === 'threshold'
          ? isLongSlot
            ? 'Endurance + Sustained Threshold 3×15m'
            : 'Sustained Threshold 3×15m'
          : q1Focus === 'vo2max'
            ? 'VO2max Intervals'
            : 'Sweet Spot 3×15m';
      ops.push({
        action: 'schedule',
        date,
        focus: q1Focus,
        durationMin,
        title: isEn ? titleEn : titleZh,
        note: isEn
          ? 'Primary quality session matched to your habitual slot & duration'
          : '顺应你的习惯骑行日与时长，集中补齐重点阈值刺激',
      });
    } else if (wd === secondaryQWd && !wantsDeload) {
      const isLongSlot = durationMin >= 135;
      const focus2: CalendarOpFocus =
        q2Focus === 'threshold' && isLongSlot ? 'sweetspot' : q2Focus;
      const titleZh =
        focus2 === 'threshold'
          ? '阈值高低交替 3×12分'
          : focus2 === 'sweetspot'
            ? isLongSlot
              ? '耐力长骑 + 后程甜区阈值 3×15分'
              : '甜区阈值巩固 3×15分'
            : '稳态有氧耐力骑';
      const titleEn =
        focus2 === 'threshold'
          ? 'Threshold Over-Under 3×12m'
          : focus2 === 'sweetspot'
            ? isLongSlot
              ? 'Long Ride + Late Sweet Spot 3×15m'
              : 'Sweet Spot & Threshold 3×15m'
            : 'Steady Aerobic Endurance';
      ops.push({
        action: 'schedule',
        date,
        focus: focus2,
        durationMin,
        title: isEn ? titleEn : titleZh,
        note: isEn
          ? 'Second quality stimulus spaced >=48h after primary session'
          : '与上一堂重点课留足 48 小时以上恢复，兼顾耐力与高强度有效时长',
      });
    } else if (wd === blueprint.primaryLongWeekday || durationMin >= 150) {
      ops.push({
        action: 'schedule',
        date,
        focus: 'endurance',
        durationMin,
        title: isEn
          ? `Long Aerobic Endurance (${formatDurHuman(durationMin, true)})`
          : `长距离有氧耐力`,
        note: isEn
          ? 'Preserve your habitual long endurance volume; fuel 60–80g carbs/hr'
          : '保持你习惯的长距离有氧时长，全程稳住有氧心率并按时补碳',
      });
    } else {
      // Habitual weekday steady aerobic day (e.g. Tue 2h Z2 or Thu 2.5h post-threshold steady Z2)
      const prevDayWasQuality = wd - 1 === primaryQWd || wd - 1 === secondaryQWd;
      ops.push({
        action: 'schedule',
        date,
        focus: 'endurance',
        durationMin,
        title: prevDayWasQuality
          ? isEn
            ? 'Steady Low-Z2 Aerobic Recovery'
            : '低强度稳态有氧耐力'
          : isEn
            ? 'Steady Z2 Aerobic Base'
            : '稳态有氧耐力',
        note: prevDayWasQuality
          ? isEn
            ? 'Keep habitual duration but cap power strictly in low Z2 to absorb yesterday’s threshold'
            : '保持日常骑行时长，严格压在低强度有氧区消化前一天阈值负荷'
          : isEn
            ? 'Smooth aerobic base riding keeping legs fresh for your next key workout'
            : '按平时习惯时长平稳有氧巡航，为重点强度课留足体能',
      });
    }
  }

  return ops;
}

/**
 * Formats BOTH the rider's 7-Day Personal Habit Blueprint AND Next-Week Habit-Aligned Reference
 * Schedule into the LLM prompt so `reply` text and `calendarOps` both match the rider's real routine 100%.
 */
export function formatPersonalHabitBlueprintForPrompt(params: {
  blueprint: PersonalWeekHabitBlueprint;
  todayYmd: string;
  includeNextWeekTemplate?: boolean;
  locale?: 'zh' | 'en';
}): string {
  const {
    blueprint,
    todayYmd,
    includeNextWeekTemplate = true,
    locale = 'zh',
  } = params;
  const isEn = locale === 'en';
  const thisMon = getMondayOfWeek(todayYmd);
  const nextMon = shiftYmdUtc(thisMon, 7);

  const daySummaries: string[] = [];
  for (let wd = 1; wd <= 7; wd++) {
    const s = blueprint.days[wd];
    const strTag = s.hasHabitualStrength ? (isEn ? ' + Strength' : '+常练力量') : '';
    if (s.isHabitualRest) {
      daySummaries.push(
        isEn
          ? `${s.labelEn}: Habitual REST (${Math.round(s.blendedRideFreq * 100)}% ride rate${strTag})`
          : `${s.labelZh}: 习惯休息（近况出勤 ${Math.round(s.blendedRideFreq * 100)}%${strTag}）`
      );
    } else {
      const roleTagZh =
        s.role === 'long_endurance'
          ? '习惯长骑'
          : s.qualityShare >= 0.45 || s.isExplicitQuality
            ? '常排强度/阈值'
            : '稳态有氧';
      const roleTagEn =
        s.role === 'long_endurance'
          ? 'long ride'
          : s.qualityShare >= 0.45 || s.isExplicitQuality
            ? 'usual quality day'
            : 'steady aerobic';
      daySummaries.push(
        isEn
          ? `${s.labelEn}: ~${formatDurHuman(s.typicalMin, true)} (${roleTagEn}, ${Math.round(s.blendedRideFreq * 100)}% freq${strTag})`
          : `${s.labelZh}: 常骑 ~${formatDurHuman(s.typicalMin, false)}（${roleTagZh}，出勤 ${Math.round(s.blendedRideFreq * 100)}%${strTag}）`
      );
    }
  }

  const restDaysZh = blueprint.habitualRestDays.map((d) => ISO_WD_ZH[d]).join('、') || '无固定休';
  const restDaysEn = blueprint.habitualRestDays.map((d) => ISO_WD_EN[d]).join(', ') || 'flexible';
  const activeDaysZh = blueprint.habitualActiveDays.map((d) => ISO_WD_ZH[d]).join('、');
  const activeDaysEn = blueprint.habitualActiveDays.map((d) => ISO_WD_EN[d]).join(', ');

  if (!includeNextWeekTemplate) {
    return isEn
      ? [
          `Rider's 7-Day Personal Habit Blueprint (match recommended workout duration to that weekday's habitual duration!):`,
          `- Typical weekly volume: ~${blueprint.typicalWeeklyHours}h/week across ${blueprint.habitualActiveDays.length} ride days (${activeDaysEn}); Habitual REST days: ${restDaysEn}.`,
          `- Per-weekday habits: ${daySummaries.join(' | ')}`,
        ].join('\n')
      : [
          `【用户 7 天个人骑行习惯指纹（推荐单日课或评估时长时，必须贴合该星期几的真实习惯时长，严禁把平时骑 2–4h 的日子缩成 45–60m 短课！）】：`,
          `- 常态周总容量：约 ${blueprint.typicalWeeklyHours} 小时/周（习惯骑行日：${activeDaysZh}；习惯休息日：${restDaysZh}）。`,
          `- 每日真实习惯：${daySummaries.join(' ｜ ')}`,
        ].join('\n');
  }

  const refNextWeekOps = buildHabitAlignedWeekScheduleOps({
    blueprint,
    weekMondayYmd: nextMon,
    minDateYmd: nextMon,
    locale,
  });
  const refLines = refNextWeekOps
    .map((op) => {
      const wd = getIsoWeekday(op.date);
      const wdLbl = isEn ? ISO_WD_EN[wd] : ISO_WD_ZH[wd];
      return `  * ${op.date} (${wdLbl}): ${op.title} | focus=${op.focus} | durationMin=${op.durationMin}`;
    })
    .join('\n');

  return isEn
    ? [
        `Rider's 7-Day Personal Habit Blueprint (STRICTLY HONOR WHEN SCHEDULING!):`,
        `- Typical weekly volume: ~${blueprint.typicalWeeklyHours}h/week across ${blueprint.habitualActiveDays.length} habitual ride days (${activeDaysEn}); Habitual REST days: ${restDaysEn}.`,
        `- Per-weekday habits: ${daySummaries.join(' | ')}`,
        `- Habit-Matched Next-Week Reference Template (unless the rider explicitly requested different days or lower volume, align BOTH your reply and calendarOps to these exact habitual days & durations — NEVER put rides on habitual rest days [${restDaysEn}] and NEVER slash habitual 2h–4h days down to 45–60m!):`,
        refLines,
      ].join('\n')
    : [
        `【用户 7 天个人骑行习惯指纹（排课/调周计划时必须 100% 严格贴合，严禁套用脱节的通用模板！）】：`,
        `- 常态周总容量：约 ${blueprint.typicalWeeklyHours} 小时/周（每周习惯 ${blueprint.habitualActiveDays.length} 练：${activeDaysZh}；习惯固定休息日：${restDaysZh}）。`,
        `- 每日真实习惯：${daySummaries.join(' ｜ ')}`,
        `- 贴合个人习惯的下周参考排课骨架（除非用户本轮明确要求改期或减量，否则你的文字回复与 calendarOps 都必须顺应以下习惯骑行日与各天习惯时长——严禁往习惯休息日【${restDaysZh}】塞课、严禁漏掉常骑日、严禁把平时骑 2–4 小时的日子缩水成 45–60 分钟！）：`,
        refLines,
      ].join('\n');
}

/**
 * Formats remaining days of THIS week + all 7 days of NEXT week (Mon–Sun) with exact
 * `YYYY-MM-DD (周X)` labels and existing planned workouts so the LLM never miscalculates dates.
 */
export function formatUpcoming14dCalendarForPrompt(params: {
  todayYmd: string;
  scheduledWorkouts?: ScheduledWorkoutItem[];
  activePlan?: TrainingPlan | null;
  strengthActivities?: StrengthActivityRecord[];
  locale?: 'zh' | 'en';
}): string {
  const {
    todayYmd,
    scheduledWorkouts = [],
    activePlan = null,
    strengthActivities = [],
    locale = 'zh',
  } = params;
  const isEn = locale === 'en';
  const thisMon = getMondayOfWeek(todayYmd);
  const nextMon = shiftYmdUtc(thisMon, 7);
  const nextSun = shiftYmdUtc(nextMon, 6);
  const tomorrowYmd = shiftYmdUtc(todayYmd, 1);

  const schedByDate = new Map<string, ScheduledWorkoutItem[]>();
  const overriddenDates = new Set<string>();
  for (const item of scheduledWorkouts) {
    if (!item || item.status === 'skipped' || item.date < todayYmd || item.date > nextSun) continue;
    if (item.source === 'plan_override') overriddenDates.add(item.date);
    const arr = schedByDate.get(item.date) || [];
    arr.push(item);
    schedByDate.set(item.date, arr);
  }

  const planByDate = new Map<string, { title: string; min: number; ifPct: number }>();
  if (activePlan?.appliedToCalendar === true && Array.isArray(activePlan.days)) {
    for (const d of activePlan.days) {
      if (!d || d.date < todayYmd || d.date > nextSun) continue;
      if (d.dayType === 'rest' || !d.workout || overriddenDates.has(d.date)) continue;
      planByDate.set(d.date, {
        title: d.title || d.workout.name,
        min: Math.round((d.workout.duration_seconds || 0) / 60),
        ifPct: Math.round((d.workout.normalized_power_pct || 0.65) * 100),
      });
    }
  }

  const strengthByDate = new Map<string, StrengthActivityRecord[]>();
  for (const s of strengthActivities) {
    if (!s || s.date < todayYmd || s.date > nextSun) continue;
    const arr = strengthByDate.get(s.date) || [];
    arr.push(s);
    strengthByDate.set(s.date, arr);
  }

  const lines: string[] = [];
  let cur = todayYmd;
  while (cur <= nextSun) {
    const [y, m, d] = cur.split('-').map(Number);
    const sun0 = new Date(Date.UTC(y || 2026, (m || 1) - 1, d || 1)).getUTCDay();
    const isNextWeek = cur >= nextMon;
    const wdLabel = isEn ? WEEKDAY_EN_SUN0[sun0] : WEEKDAY_ZH_SUN0[sun0];
    const relTag =
      cur === todayYmd
        ? isEn
          ? 'Today'
          : '今天/本周'
        : cur === tomorrowYmd
          ? isEn
            ? 'Tomorrow'
            : `明天/${isNextWeek ? '下周' : '本周'}`
          : isNextWeek
            ? isEn
              ? `Next ${wdLabel}`
              : `下${wdLabel}`
            : isEn
              ? `This ${wdLabel}`
              : `本${wdLabel}`;

    const dayScheds = schedByDate.get(cur) || [];
    const dayPlan = planByDate.get(cur);
    const dayStrs = strengthByDate.get(cur) || [];
    const parts: string[] = [];

    for (const s of dayScheds) {
      const min = Math.round((s.workout?.duration_seconds || 3600) / 60);
      const ifPct = Math.round((s.workout?.normalized_power_pct || 0.65) * 100);
      parts.push(`"${s.title || s.workout?.name}" (${min}m, IF ${ifPct}%)`);
    }
    if (dayScheds.length === 0 && dayPlan) {
      parts.push(`"${dayPlan.title}" (${dayPlan.min}m, IF ${dayPlan.ifPct}%)`);
    }
    for (const st of dayStrs) {
      parts.push(isEn ? `Strength: ${st.name} (${st.durationMin}m)` : `力量: ${st.name} (${st.durationMin}m)`);
    }

    const summary = parts.length > 0 ? parts.join(' + ') : isEn ? 'Open / Rest' : '空 / 休息';
    lines.push(`- ${cur} (${wdLabel}, ${relTag}): ${summary}`);
    cur = shiftYmdUtc(cur, 1);
  }

  return isEn
    ? `Upcoming Training Calendar (use these exact YYYY-MM-DD dates for calendarOps):\n${lines.join('\n')}`
    : `未来训练日历（输出 calendarOps 排课/调课时必须严格使用下列准确 YYYY-MM-DD 日期）：\n${lines.join('\n')}`;
}

export function sanitizeLlmCalendarOps(raw: unknown, todayYmd: string): LlmCalendarOp[] {
  if (!Array.isArray(raw)) return [];
  const maxYmd = shiftYmdUtc(todayYmd, 21);
  const byDate = new Map<string, LlmCalendarOp>();

  for (const item of raw.slice(0, 14)) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const date = String(obj.date || '').trim().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    if (date < todayYmd || date > maxYmd) continue;

    const rawAct = String(obj.action || 'schedule').trim().toLowerCase();
    const action: 'schedule' | 'clear' =
      rawAct === 'clear' || rawAct === 'remove' || rawAct === 'delete' || rawAct === 'rest'
        ? 'clear'
        : 'schedule';

    if (action === 'clear') {
      byDate.set(date, { action: 'clear', date });
      continue;
    }

    const focus = normalizeFocus(obj.focus || obj.category);
    const defaultMin = focus === 'endurance' ? 90 : focus === 'recovery' ? 45 : 60;
    const rawMin = Number(obj.durationMin);
    const durationMin = Number.isFinite(rawMin)
      ? Math.max(25, Math.min(300, Math.round(rawMin / 5) * 5))
      : defaultMin;
    const title = String(obj.title || '').trim().slice(0, 44) || undefined;
    const note = String(obj.note || '').trim().slice(0, 90) || undefined;

    byDate.set(date, {
      action: 'schedule',
      date,
      focus,
      durationMin,
      ...(title ? { title } : {}),
      ...(note ? { note } : {}),
    });
  }

  return Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Guardrail + Fallback:
 * 1. If `existingOps` is empty when the rider explicitly asked to schedule next week / this week / a day,
 *    synthesizes the full habit-aligned schedule via `buildHabitAlignedWeekScheduleOps`.
 * 2. If `existingOps` is a multi-day weekly schedule (>=3 workouts) and the rider did NOT explicitly
 *    name override weekdays or request shorter workouts:
 *    - Relocates workouts accidentally placed on a strict habitual rest day (`blendedRideFreq <= 0.2`)
 *      when habitual riding days were skipped;
 *    - Restores per-day habitual durations when the LLM under-sized a habitual >=90m day down to 45–60m!
 */
export function buildFallbackCalendarOpsIfNeeded(params: {
  userMessage: string;
  existingOps: LlmCalendarOp[];
  todayYmd: string;
  activities: ActivityRecord[];
  strengthActivities?: StrengthActivityRecord[];
  coachBrain?: CoachBrainState | null;
  coachMemory?: CoachMemoryProfile | null;
  locale?: 'zh' | 'en';
}): LlmCalendarOp[] {
  const msg = params.userMessage.trim();
  const isEn = params.locale === 'en';
  const blueprint = buildPersonalWeekHabitBlueprint({
    todayYmd: params.todayYmd,
    activities: params.activities,
    strengthActivities: params.strengthActivities,
    coachBrain: params.coachBrain,
    coachMemory: params.coachMemory,
  });

  // Case A: Live LLM already returned calendarOps -> calibrate multi-day weekly ops against rider's personal habits!
  if (params.existingOps.length > 0) {
    const schedOps = params.existingOps.filter((o) => o.action === 'schedule');
    const userNamedSpecificWeekday =
      /周[一二三四五六日天]|星期[一二三四五六日天]|\b(mon|tue|wed|thu|fri|sat|sun)(?:day)?\b/i.test(
        msg
      );
    const userAskedCutVolume =
      /减量|砍量|缩量|恢复周|轻松周|没时间|时间少|只骑\s*\d|less time|cut volume|deload|short/i.test(
        msg
      );

    if (blueprint.hasEnoughHistory && schedOps.length >= 3 && !userNamedSpecificWeekday && !userAskedCutVolume) {
      // Check if LLM violated habitual rest days or skipped >=2 habitual active days in that target week
      const firstMon = getMondayOfWeek(schedOps[0].date);
      const sameWeek = schedOps.every((o) => getMondayOfWeek(o.date) === firstMon);
      const hitStrictRestDay = schedOps.some((o) => {
        const slot = blueprint.days[getIsoWeekday(o.date)];
        return slot && slot.isHabitualRest && slot.blendedRideFreq <= 0.2;
      });
      const scheduledWds = new Set(schedOps.map((o) => getIsoWeekday(o.date)));
      const expectedWdsInRange = blueprint.habitualActiveDays.filter(
        (wd) => shiftYmdUtc(firstMon, wd - 1) >= params.todayYmd
      );
      const missedHabitDays = expectedWdsInRange.filter((wd) => !scheduledWds.has(wd));

      if (sameWeek && (hitStrictRestDay || missedHabitDays.length >= 1)) {
        // Replace misaligned weekday picks with the exact habit-aligned week schedule!
        return buildHabitAlignedWeekScheduleOps({
          blueprint,
          weekMondayYmd: firstMon,
          minDateYmd: params.todayYmd,
          userMessage: msg,
          locale: params.locale,
        });
      }

      // Even when weekdays match, prevent under-sizing habitual >=90m days down to generic 45–60m!
      return params.existingOps.map((op) => {
        if (op.action !== 'schedule') return op;
        const wd = getIsoWeekday(op.date);
        const slot = blueprint.days[wd];
        if (!slot || !slot.isHabitualRide || slot.typicalMin < 85) return op;
        const curDur = op.durationMin || 60;
        if (curDur < slot.typicalMin * 0.72) {
          const upgradedFocus: CalendarOpFocus =
            op.focus === 'recovery' && slot.typicalMin >= 105 ? 'endurance' : op.focus || 'endurance';
          const upgradedTitle =
            op.focus === 'recovery' && slot.typicalMin >= 105
              ? isEn
                ? 'Steady Low-Z2 Aerobic Endurance'
                : '低强度稳态有氧耐力'
              : op.title;
          return {
            ...op,
            focus: upgradedFocus,
            durationMin: slot.typicalMin,
            title: upgradedTitle,
          };
        }
        return op;
      });
    }

    return params.existingOps;
  }

  if (!msg) return [];

  // Case B: Empty existingOps -> check if user explicitly asked to schedule/arrange calendar
  const asksNextWeek =
    /(?:安排|排一下|排个|规划|制定|设计|生成|排入|排好).{0,16}下(?:一)?周.{0,10}(?:课|训练|计划|骑行|日历)|下(?:一)?周.{0,12}(?:怎么排|帮我排|安排.{0,8}课|排课)|(?:plan|schedule|arrange|build).{0,20}next week/i.test(
      msg
    );
  const asksThisWeek =
    !asksNextWeek &&
    /(?:安排|排一下|排个|规划|制定|调整|重排|帮我排).{0,14}(?:这周|本周|这一周|接下来几天).{0,10}(?:课|训练|计划|骑行|日历)|(?:plan|schedule|arrange).{0,20}(?:this week|my week)/i.test(
      msg
    );

  const asksClearTomorrow =
    /(?:把)?明天.{0,8}(?:的课|排课|训练)?.{0,6}(?:取消|删掉|移除|清空|改成休息|不骑了)|cancel tomorrow'?s (?:ride|workout)/i.test(
      msg
    );
  if (asksClearTomorrow) {
    return [{ action: 'clear', date: shiftYmdUtc(params.todayYmd, 1) }];
  }

  if (!asksNextWeek && !asksThisWeek) {
    const singleDayM = msg.match(
      /(?:帮我|给我|在|把)?(今天|明天|后天|下?周[一二三四五六日天]).{0,10}(?:安排|排一节|加一节|排个|换一节|改成).{0,12}(轻松|恢复|排酸|有氧|耐力|甜区|阈值|间歇|冲刺|vo2)/i
    );
    if (singleDayM) {
      const dayWord = singleDayM[1];
      const kindWord = singleDayM[2].toLowerCase();
      let targetDate = params.todayYmd;
      if (dayWord === '明天') targetDate = shiftYmdUtc(params.todayYmd, 1);
      else if (dayWord === '后天') targetDate = shiftYmdUtc(params.todayYmd, 2);
      else {
        const wdMap: Record<string, number> = {
          一: 1,
          二: 2,
          三: 3,
          四: 4,
          五: 5,
          六: 6,
          日: 7,
          天: 7,
        };
        const ch = dayWord.slice(-1);
        const targetIso = wdMap[ch] || 2;
        const thisMon = getMondayOfWeek(params.todayYmd);
        const baseMon = dayWord.startsWith('下') ? shiftYmdUtc(thisMon, 7) : thisMon;
        targetDate = shiftYmdUtc(baseMon, targetIso - 1);
        if (targetDate < params.todayYmd) targetDate = shiftYmdUtc(targetDate, 7);
      }
      const targetWd = getIsoWeekday(targetDate);
      const focus: CalendarOpFocus = /轻松|恢复|排酸/.test(kindWord)
        ? 'recovery'
        : /有氧|耐力/.test(kindWord)
          ? 'endurance'
          : /甜区/.test(kindWord)
            ? 'sweetspot'
            : /vo2|冲刺/.test(kindWord)
              ? 'vo2max'
              : 'threshold';
      const minM = msg.match(/(\d{2,3})\s*(?:分钟|min|m\b)/i);
      const hrM = !minM ? msg.match(/(\d(?:\.\d)?)\s*(?:小时|h\b)/i) : null;
      const habitualDayMin = blueprint.days[targetWd]?.typicalMin || 60;
      const durationMin = minM
        ? Math.max(30, Math.min(240, Number(minM[1])))
        : hrM
          ? Math.max(30, Math.min(300, Math.round(Number(hrM[1]) * 60)))
          : focus === 'recovery'
            ? Math.min(60, habitualDayMin)
            : habitualDayMin;
      return [{ action: 'schedule', date: targetDate, focus, durationMin }];
    }
    return [];
  }

  const thisMon = getMondayOfWeek(params.todayYmd);
  const weekMon = asksNextWeek ? shiftYmdUtc(thisMon, 7) : thisMon;
  return buildHabitAlignedWeekScheduleOps({
    blueprint,
    weekMondayYmd: weekMon,
    minDateYmd: params.todayYmd,
    userMessage: msg,
    locale: params.locale,
  });
}

function resolveCatalogOrSynthesizedWorkout(params: {
  op: LlmCalendarOp;
  catalog: Workout[];
  hydrateWorkout: (w: Workout) => Workout;
  usedIds: Set<string>;
  weekIdx: number;
}): Workout {
  const { op, catalog, hydrateWorkout, usedIds, weekIdx } = params;
  const focus = op.focus || 'endurance';
  const targetSec = Math.max(25, op.durationMin || 60) * 60;

  const npBounds: Record<CalendarOpFocus, [number, number]> = {
    recovery: [0.45, 0.62],
    endurance: [0.61, 0.74],
    tempo: [0.73, 0.82],
    sweetspot: [0.8, 0.89],
    threshold: [0.82, 0.96],
    vo2max: [0.86, 1.02],
    anaerobic: [0.84, 1.05],
    sprint: [0.75, 0.98],
  };
  const [minNp, maxNp] = npBounds[focus];

  // Pure steady Z2 synthesis whenever post-quality low-Z2 or steady aerobic >= 95m is requested
  const wantsPureSteadyZ2 =
    (focus === 'endurance' || focus === 'recovery') &&
    (targetSec >= 5700 ||
      /低强度|稳态|恢复|排酸|low[- ]?z2|steady/i.test(`${op.title || ''} ${op.note || ''}`));
  if (wantsPureSteadyZ2) {
    const pureZ2 = buildPureSteadyZ2Workout({
      durationMin: Math.round(targetSec / 60),
      isPostQuality:
        focus === 'recovery' || /低强度|恢复|排酸|low[- ]?z2|消化/i.test(`${op.title || ''} ${op.note || ''}`),
      customTitle: op.title,
      customNote: op.note,
    });
    usedIds.add(pureZ2.id);
    return pureZ2;
  }

  // For >= 105m sessions, synthesize exact-duration structured workouts so a 2h/2.5h/3h/4h rider gets exact duration!
  if (targetSec < 6300) {
    const candidates = catalog.filter((w) => {
      if (usedIds.has(w.id)) return false;
      const durDiff = Math.abs((w.duration_seconds || 0) - targetSec);
      if (durDiff > 480) return false;
      if ((focus === 'endurance' || focus === 'recovery') && !isPureAerobicWorkout(w)) return false;
      const catMatch =
        w.category === focus || (Array.isArray(w.tags) && w.tags.includes(focus));
      const npMatch = w.normalized_power_pct >= minNp && w.normalized_power_pct <= maxNp;
      return catMatch && npMatch;
    });

    if (candidates.length > 0) {
      candidates.sort(
        (a, b) =>
          Math.abs(a.duration_seconds - targetSec) - Math.abs(b.duration_seconds - targetSec)
      );
      const chosen = hydrateWorkout(candidates[0]);
      usedIds.add(chosen.id);
      if (op.title) {
        return {
          ...chosen,
          name: op.title,
          ...(op.note ? { description: op.note } : {}),
        };
      }
      return chosen;
    }
  }

  const mappedFocus =
    focus === 'anaerobic' || focus === 'sprint' ? 'vo2max' : focus;
  const built = buildTailoredDurationWorkout({
    durationMin: Math.round(targetSec / 60),
    focus: mappedFocus,
    label: op.title,
    weekIndex: weekIdx,
  });
  usedIds.add(built.id);
  if (op.title) {
    built.name = op.title;
  }
  if (op.note) {
    built.description = op.note;
  }
  return built;
}

export function executeCoachCalendarOps(params: {
  ops: LlmCalendarOp[];
  todayYmd: string;
  scheduledWorkouts: ScheduledWorkoutItem[];
  activePlan?: TrainingPlan | null;
  catalog: Workout[];
  hydrateWorkout: (w: Workout) => Workout;
  effectiveMaxDurationMin?: number | null;
  blockHighIntensityToday?: boolean;
}): {
  nextScheduledWorkouts: ScheduledWorkoutItem[];
  receipt: CoachChatScheduledCalendar | null;
} {
  const {
    ops,
    todayYmd,
    scheduledWorkouts,
    activePlan,
    catalog,
    hydrateWorkout,
    effectiveMaxDurationMin,
    blockHighIntensityToday,
  } = params;
  if (!ops || ops.length === 0) {
    return { nextScheduledWorkouts: scheduledWorkouts, receipt: null };
  }

  let lastHardDate: string | null = null;
  const safeOps: LlmCalendarOp[] = ops.map((rawOp) => {
    if (rawOp.action === 'clear') return rawOp;
    let focus: CalendarOpFocus = rawOp.focus || 'endurance';
    let durationMin = rawOp.durationMin || 60;
    let title = rawOp.title;

    if (rawOp.date === todayYmd) {
      if (effectiveMaxDurationMin && durationMin > effectiveMaxDurationMin) {
        durationMin = Math.max(25, effectiveMaxDurationMin);
      }
      if (blockHighIntensityToday && (HARD_FOCUSES.has(focus) || focus === 'sweetspot')) {
        focus = 'recovery';
        title = undefined;
      }
    }

    const isHard = HARD_FOCUSES.has(focus);
    if (isHard && lastHardDate && diffDaysUtc(rawOp.date, lastHardDate) <= 1) {
      focus = 'endurance';
      title = undefined;
    } else if (isHard) {
      lastHardDate = rawOp.date;
    }

    return {
      ...rawOp,
      focus,
      durationMin,
      title,
    };
  });

  const touchedDates = new Set(safeOps.map((o) => o.date));
  const previousItems = (scheduledWorkouts || []).filter(
    (item) => item && touchedDates.has(item.date)
  );
  const untouchedItems = (scheduledWorkouts || []).filter(
    (item) => item && !touchedDates.has(item.date)
  );

  const appliedPlanDates = new Set<string>(
    activePlan?.appliedToCalendar === true && Array.isArray(activePlan.days)
      ? activePlan.days
          .filter((d) => d && d.dayType !== 'rest' && Boolean(d.workout))
          .map((d) => d.date)
      : []
  );

  const nowIso = new Date().toISOString();
  const usedIds = new Set<string>();
  const addedItems: CoachChatScheduledCalendarEntry[] = [];
  const clearedDates: string[] = [];
  const createdRecords: ScheduledWorkoutItem[] = [];

  safeOps.forEach((op, idx) => {
    if (op.action === 'clear') {
      clearedDates.push(op.date);
      return;
    }
    const workout = resolveCatalogOrSynthesizedWorkout({
      op,
      catalog,
      hydrateWorkout,
      usedIds,
      weekIdx: (idx % 3) + 1,
    });
    const source = appliedPlanDates.has(op.date) ? 'plan_override' : 'today_coach';
    const itemId = `sched_chat_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`;
    const title = String(op.title || workout.name || '结构化训练').slice(0, 80);
    const created: ScheduledWorkoutItem = {
      id: itemId,
      date: op.date,
      source,
      workoutId: workout.id,
      workout,
      title,
      notes: op.note || '由今日私教排入训练日历',
      status: 'planned',
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    createdRecords.push(created);
    addedItems.push({
      itemId,
      date: op.date,
      title,
      durationMin: Math.round((workout.duration_seconds || 3600) / 60),
      category: workout.category,
      npPct: Math.round((workout.normalized_power_pct || 0.65) * 100),
      workout,
    });
  });

  const dedupedCreated = dedupeScheduledWorkouts(createdRecords).items;
  const keptItemIds = new Set(dedupedCreated.map((r) => r.id));
  const dedupedAddedItems = addedItems.filter((a) => keptItemIds.has(a.itemId));

  if (dedupedAddedItems.length === 0 && clearedDates.length === 0) {
    return { nextScheduledWorkouts: scheduledWorkouts, receipt: null };
  }

  const nextScheduledWorkouts = [...untouchedItems, ...dedupedCreated].sort((a, b) =>
    a.date.localeCompare(b.date)
  );

  return {
    nextScheduledWorkouts,
    receipt: {
      addedItems: dedupedAddedItems,
      clearedDates,
      previousItems,
    },
  };
}

// ── Planned Calendar Course Inspection + Habit-Duration & 48h Post-Quality Safe Candidate Engine ──

const AEROBIC_DISQUALIFY_TITLE_RE =
  /甜区|阈值|间歇|冲刺|过欠|无氧|最大摄氧|拉扯|爆发|sweet\s*spot|\bsst\b|threshold|vo2|over[- ]?under|sprint|anaerobic|microburst/i;

const HIGH_INTENSITY_TITLE_RE =
  /甜区|阈值|间歇|冲刺|过欠|无氧|最大摄氧|拉扯|sweet\s*spot|\bsst\b|threshold|vo2|over[- ]?under|sprint|anaerobic|interval/i;

function getMaxWorkoutBlockPower(w: Workout | null | undefined): number {
  if (!w) return 0;
  let maxP = 0;
  if (Array.isArray(w.blocks) && w.blocks.length > 0) {
    for (const b of w.blocks) {
      const p = Math.max(b.power ?? 0, b.powerLow ?? 0, b.powerHigh ?? 0);
      if (p > maxP) maxP = p;
    }
  }
  if (Array.isArray(w.previewBars) && w.previewBars.length > 0) {
    for (const bar of w.previewBars) {
      if (Array.isArray(bar) && bar[3] !== 1) {
        const p = Math.max(Number(bar[1] || 0), Number(bar[2] || 0));
        if (p > maxP) maxP = p;
      }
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
  if ((w.normalized_power_pct || 0) > 0.73) return false;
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
  if (Array.isArray(w.previewBars)) {
    for (const bar of w.previewBars) {
      const dur = Number(bar[0] || 0);
      const p = Math.max(Number(bar[1] || 0), Number(bar[2] || 0));
      if ((dur >= 180 && p >= 0.84) || (dur >= 30 && p >= 1.0)) return true;
    }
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
        a.stimulusClass === 'vo2_anaerobic' ||
        HIGH_INTENSITY_TITLE_RE.test(a.name || '')
    );
  }
  const sched = scheduledWorkouts.find(
    (s) => s && s.date === dateYmd && s.status !== 'skipped'
  );
  if (sched) {
    return isHighIntensityWorkout(sched.workout, sched.title);
  }
  const planDay =
    activePlan?.appliedToCalendar === true
      ? activePlan.days?.find((d) => d && d.date === dateYmd && d.dayType !== 'rest')
      : null;
  if (planDay) {
    return (
      planDay.dayType === 'threshold' ||
      planDay.dayType === 'vo2max' ||
      planDay.dayType === 'sweetspot' ||
      isHighIntensityWorkout(planDay.workout, planDay.title)
    );
  }
  return false;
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
 * with precomputed `previewBars` so inline cards render smoothly and respect post-threshold 48h recovery.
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

  const previewBars: [number, number, number, number][] = blocks.map((b) => [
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
    previewBars,
    raw_zwo_file: '',
  };
}

/**
 * Formats a rich, wattage-explicit summary of a scheduled workout (duration, IF%, estimated TSS & kJ,
 * exact %FTP + Watts block breakdown, and notes) so the coach can answer "明天课程我需要注意什么" specifically.
 */
export function formatPlannedWorkoutDetailForCoach(params: {
  title: string | null | undefined;
  workout?: Workout | null;
  dayType?: string | null;
  notes?: string | null;
  isDraftPlan?: boolean;
  ftp: number;
  locale?: 'zh' | 'en';
}): string | null {
  const { title, workout, dayType, notes, isDraftPlan, ftp, locale = 'zh' } = params;
  const cleanTitle = String(title || workout?.name || '').trim();
  if (!cleanTitle) return null;
  const isEn = locale === 'en';
  const safeFtp = Math.max(80, Math.round(ftp || 200));

  const durMin = workout?.duration_seconds
    ? Math.max(15, Math.round(workout.duration_seconds / 60))
    : null;
  const npPct = workout?.normalized_power_pct || null;
  const ifPct = npPct ? Math.round(npPct * 100) : null;
  const estTss =
    durMin && npPct ? Math.round((durMin / 60) * npPct * npPct * 100) : null;
  const estKj =
    durMin && npPct ? Math.round(((durMin * 60) * (npPct * 0.96 * safeFtp)) / 1000) : null;

  const intensityTag =
    ifPct !== null
      ? ifPct <= 60
        ? isEn
          ? 'Z1 active recovery'
          : 'Z1 轻松恢复'
        : ifPct <= 74 && isPureAerobicWorkout(workout)
          ? isEn
            ? 'Z2 steady aerobic endurance (low intensity)'
            : 'Z2 低强度稳态有氧耐力'
          : ifPct <= 84
            ? isEn
              ? 'Z3 tempo / sweet spot'
              : 'Z3 节奏 / 甜区中等偏高强度'
            : isEn
              ? 'Z4/Z5 high-intensity quality'
              : 'Z4/Z5 高强度质量课'
      : dayType
        ? `type=${dayType}`
        : '';

  // Extract concise block structure in Watts & %FTP
  const segTexts: string[] = [];
  if (Array.isArray(workout?.blocks) && workout!.blocks.length > 0) {
    const collapsed: Array<{ count: number; min: number; pLow: number; pHigh: number; type: string }> = [];
    for (const b of workout!.blocks) {
      const rep = Math.max(1, b.repeat || 1);
      const min = Math.max(1, Math.round((b.duration || 0) / 60));
      const pLow = Math.round((b.powerLow ?? b.power ?? 0.65) * 100);
      const pHigh = Math.round((b.powerHigh ?? b.power ?? 0.65) * 100);
      const prev = collapsed[collapsed.length - 1];
      if (
        prev &&
        prev.min === min &&
        Math.abs(prev.pLow - pLow) <= 1 &&
        Math.abs(prev.pHigh - pHigh) <= 1 &&
        prev.type === b.type
      ) {
        prev.count += rep;
      } else {
        collapsed.push({ count: rep, min, pLow, pHigh, type: b.type });
      }
    }
    for (const c of collapsed.slice(0, 7)) {
      const countPrefix = c.count > 1 ? `${c.count}×` : '';
      if (Math.abs(c.pHigh - c.pLow) >= 6) {
        const wLo = Math.round((c.pLow / 100) * safeFtp);
        const wHi = Math.round((c.pHigh / 100) * safeFtp);
        segTexts.push(`${countPrefix}${c.min}m @ ${wLo}–${wHi}W (${c.pLow}–${c.pHigh}%FTP)`);
      } else {
        const pct = Math.round((c.pLow + c.pHigh) / 2);
        const w = Math.round((pct / 100) * safeFtp);
        segTexts.push(`${countPrefix}${c.min}m @ ${w}W (${pct}%FTP)`);
      }
    }
  } else if (durMin && ifPct) {
    const targetW = Math.round(((ifPct - 2) / 100) * safeFtp);
    const capW = Math.round(((ifPct + 4) / 100) * safeFtp);
    segTexts.push(
      isEn
        ? `Target ~${targetW}–${capW}W (${Math.max(50, ifPct - 2)}–${ifPct + 4}%FTP)`
        : `目标功率约 ${targetW}–${capW}W（${Math.max(50, ifPct - 2)}–${ifPct + 4}%FTP）`
    );
  }

  const headerParts = [
    `"${cleanTitle}"${isDraftPlan ? (isEn ? ' (from active plan)' : '（来自当前训练计划）') : ''}`,
    durMin ? `${durMin}m` : '',
    ifPct ? `IF ${ifPct}%` : '',
    intensityTag,
    estTss ? `~${estTss} TSS` : '',
    estKj ? `~${estKj} kJ` : '',
  ].filter(Boolean);

  const noteClean = String(notes || workout?.description || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 110);

  return [
    headerParts.join(' | '),
    segTexts.length > 0
      ? isEn
        ? `Structure: ${segTexts.join(' -> ')}`
        : `分段结构：${segTexts.join(' → ')}`
      : '',
    noteClean ? (isEn ? `Course note: ${noteClean}` : `课表备注：${noteClean}`) : '',
  ]
    .filter(Boolean)
    .join(' ; ');
}

/**
 * Distinguishes whether the rider is asking how to execute / what to watch out for on an EXISTING
 * scheduled calendar workout (e.g. "明天课程我需要注意什么》") versus asking for a new/replacement workout.
 */
export function detectCalendarCourseExecutionQuery(params: {
  userMessage: string;
  todayPlannedTitle?: string | null;
  tomorrowWorkoutTitle?: string | null;
}): {
  targetDay: 'today' | 'tomorrow';
  wantsReplacementOrNew: boolean;
  asksCourseExecution: boolean;
  isAskingExistingCourse: boolean;
} {
  const msg = params.userMessage.trim();
  const targetsTomorrow = /明天|明日|明早|明晚|tomorrow/i.test(msg);
  const targetDay: 'today' | 'tomorrow' = targetsTomorrow ? 'tomorrow' : 'today';

  const wantsReplacementOrNew =
    /推荐|换.{0,6}课|改.{0,6}课|重排|换掉|替代|骑什么|练什么|排一节|加一节|安排.{0,8}课|recommend|suggest a workout|swap|replace|what should i ride/i.test(
      msg
    );

  const asksCourseExecution =
    !wantsReplacementOrNew &&
    /(?:明天|明日|明早|今天|今日|今晚|日历).{0,10}(?:的|里|那节|这节)?(?:课程|课表|课|训练|有氧|长骑|耐力|阈值|间歇)?.{0,10}(?:注意|留意|怎么骑|怎么配|怎么执行|要点|细节|重点|讲究|补给|配速|功率|心率|看什么|骑法)|(?:课程|这节课|那节课).{0,8}(?:注意|怎么骑|要点|重点)|(?:what to watch|precaution|tips|how to ride|how should i ride|notes for).{0,20}(?:tomorrow|today|scheduled|planned|workout|ride)/i.test(
      msg
    );

  const existingTitle =
    targetDay === 'tomorrow' ? params.tomorrowWorkoutTitle : params.todayPlannedTitle;

  return {
    targetDay,
    wantsReplacementOrNew,
    asksCourseExecution,
    isAskingExistingCourse: asksCourseExecution && Boolean(existingTitle),
  };
}

/**
 * Selects candidate workouts strictly matched to:
 * 1. The rider's habitual duration on the target weekday (`blueprint.days[wd].typicalMin`, or explicit requested duration), AND
 * 2. The 48-hour intensity spacing law: if `prevDate` (today when recommending for tomorrow, or yesterday/earlier today when recommending for today)
 *    already had a Threshold/Sweet Spot/VO2 quality session, ZERO Sweet Spot / Threshold / VO2 workouts are allowed in candidates —
 *    every candidate is guaranteed `isPureAerobicWorkout(w) === true`!
 */
export function buildHabitAndRecoverySafeCandidates(params: {
  userMessage: string;
  todayYmd: string;
  tomorrowYmd: string;
  catalog: Workout[];
  hydrateWorkout: (w: Workout) => Workout;
  blueprint: PersonalWeekHabitBlueprint;
  activities?: ActivityRecord[];
  scheduledWorkouts?: ScheduledWorkoutItem[];
  activePlan?: TrainingPlan | null;
  effectiveMaxDurationMin?: number | null;
  blockHighIntensityToday?: boolean;
  locale?: 'zh' | 'en';
}): {
  candidates: Workout[];
  primaryCandidate: Workout;
  targetDay: 'today' | 'tomorrow';
  targetDateYmd: string;
  targetHabitMin: number;
  hadQualityPrevDay: boolean;
} {
  const {
    userMessage,
    todayYmd,
    tomorrowYmd,
    catalog,
    hydrateWorkout,
    blueprint,
    activities = [],
    scheduledWorkouts = [],
    activePlan = null,
    effectiveMaxDurationMin = null,
    blockHighIntensityToday = false,
    locale = 'zh',
  } = params;

  const targetsTomorrow = /明天|明日|明早|明晚|tomorrow/i.test(userMessage);
  const targetDay: 'today' | 'tomorrow' = targetsTomorrow ? 'tomorrow' : 'today';
  const targetDateYmd = targetDay === 'tomorrow' ? tomorrowYmd : todayYmd;
  const prevDateYmd = shiftYmdUtc(targetDateYmd, -1);

  const hadQualityPrevDay =
    targetDay === 'tomorrow'
      ? didHaveQualityOnDate({
          dateYmd: todayYmd,
          activities,
          scheduledWorkouts,
          activePlan,
        })
      : Boolean(blockHighIntensityToday) ||
        didHaveQualityOnDate({ dateYmd: todayYmd, activities }) ||
        didHaveQualityOnDate({ dateYmd: prevDateYmd, activities });

  // Honor explicit user-requested duration ("推荐一节45分钟轻松课") if stated; otherwise use personal weekday habit duration!
  const explicitMinM = userMessage.match(/(\d{2,3})\s*(?:分钟|min|m\b)/i);
  const explicitHrM = !explicitMinM ? userMessage.match(/(\d(?:\.\d)?)\s*(?:小时|h\b)/i) : null;
  let targetHabitMin = explicitMinM
    ? Math.max(30, Math.min(240, Number(explicitMinM[1])))
    : explicitHrM
      ? Math.max(30, Math.min(300, Math.round(Number(explicitHrM[1]) * 60)))
      : resolveHabitTargetDurationMin(blueprint, targetDateYmd);

  if (targetDay === 'today' && effectiveMaxDurationMin && targetHabitMin > effectiveMaxDurationMin) {
    targetHabitMin = Math.max(30, effectiveMaxDurationMin);
  }

  const pickCatalogPureAerobic = (desiredMin: number, maxNp = 0.72): Workout | null => {
    if (desiredMin >= 95) return null; // Always synthesize exact structure for >=95m habits
    const targetSec = desiredMin * 60;
    const matches = catalog.filter(
      (w) =>
        isPureAerobicWorkout(w) &&
        w.normalized_power_pct <= maxNp &&
        Math.abs((w.duration_seconds || 0) - targetSec) <= 600
    );
    if (matches.length === 0) return null;
    matches.sort(
      (a, b) => Math.abs(a.duration_seconds - targetSec) - Math.abs(b.duration_seconds - targetSec)
    );
    const hydrated = hydrateWorkout(matches[0]);
    return isPureAerobicWorkout(hydrated) ? hydrated : null;
  };

  // Primary habit-matched pure Z2 workout
  const habitPureZ2 =
    pickCatalogPureAerobic(targetHabitMin, hadQualityPrevDay ? 0.69 : 0.72) ||
    buildPureSteadyZ2Workout({
      durationMin: targetHabitMin,
      isPostQuality: hadQualityPrevDay,
      locale,
    });

  // Secondary lighter recovery option (only if user wants a shorter/lighter recovery alternative)
  const lighterMin = Math.max(
    45,
    Math.min(75, roundHabitMinutes(Math.round(targetHabitMin * 0.55)))
  );
  const lighterRecovery =
    pickCatalogPureAerobic(lighterMin, 0.62) ||
    buildPureSteadyZ2Workout({
      durationMin: lighterMin,
      isPostQuality: true,
      locale,
      customTitle:
        locale === 'en'
          ? `Easy Z1–Z2 Recovery Spin · ${formatDurHuman(lighterMin, true)}`
          : `轻松排酸恢复骑 · ${formatDurHuman(lighterMin, false)}`,
    });

  if (hadQualityPrevDay) {
    // STRICT 48H RECOVERY GUARD: Zero Sweet Spot / Threshold / VO2max candidates allowed!
    const candidates =
      habitPureZ2.id === lighterRecovery.id ? [habitPureZ2] : [habitPureZ2, lighterRecovery];
    return {
      candidates,
      primaryCandidate: habitPureZ2,
      targetDay,
      targetDateYmd,
      targetHabitMin,
      hadQualityPrevDay: true,
    };
  }

  // Fresh legs (>=48h since last quality ride): offer habit-matched Z2, Sweet Spot, and Threshold options
  const pickOrBuildQuality = (focus: 'sweetspot' | 'threshold'): Workout => {
    const targetSec = targetHabitMin * 60;
    if (targetHabitMin < 95) {
      const [lo, hi] = focus === 'sweetspot' ? [0.78, 0.87] : [0.83, 0.96];
      const hits = catalog.filter(
        (w) =>
          w.category === focus &&
          w.normalized_power_pct >= lo &&
          w.normalized_power_pct <= hi &&
          Math.abs((w.duration_seconds || 0) - targetSec) <= 600
      );
      if (hits.length > 0) {
        hits.sort(
          (a, b) =>
            Math.abs(a.duration_seconds - targetSec) - Math.abs(b.duration_seconds - targetSec)
        );
        return hydrateWorkout(hits[0]);
      }
    }
    return buildTailoredDurationWorkout({
      durationMin: targetHabitMin,
      focus,
      weekIndex: 1,
    });
  };

  const habitSweetSpot = pickOrBuildQuality('sweetspot');
  const habitThreshold = pickOrBuildQuality('threshold');
  const candidates = [habitPureZ2, habitSweetSpot, habitThreshold, lighterRecovery].filter(
    (w, idx, arr) => Boolean(w) && arr.findIndex((x) => x.id === w.id) === idx
  );

  const wantsEasy = /轻松|恢复|排酸|有氧|耐力|recovery|easy|z2|endurance/i.test(userMessage);
  const primaryCandidate = wantsEasy ? habitPureZ2 : habitSweetSpot || habitPureZ2;

  return {
    candidates,
    primaryCandidate,
    targetDay,
    targetDateYmd,
    targetHabitMin,
    hadQualityPrevDay: false,
  };
}
