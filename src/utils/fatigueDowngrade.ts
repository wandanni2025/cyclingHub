/**
 * Zero-latency deterministic fatigue-to-schedule conflict detector & 45m Z2 recovery builder.
 * Pure TypeScript (zero React / Node imports) shared identically across browser UI, server routes,
 * and `server/engines/__tests__/verifyEngines.ts`.
 */
import type {
  ActivityRecord,
  FatigueDowngradeRecord,
  FatigueTriggerKind,
  ScheduledWorkoutItem,
  StrengthActivityRecord,
  TrainingPlan,
  Workout,
} from '../types.ts';

export interface FatigueScheduleConflict {
  triggerKind: FatigueTriggerKind;
  triggerKey: string;
  triggerDate: string;
  triggerLabel: string;
  targetDate: string;
  isTomorrow: boolean;
  targetOrigin: 'scheduled' | 'race_plan';
  targetScheduledId?: string;
  targetTitle: string;
  targetCategory: string;
  targetDurationMin: number;
  targetNpPct: number;
  targetEstTss: number;
  targetWorkout: Workout;
  icuSyncedWorkoutId?: string | null;
  message: string;
}

export interface DetectFatigueConflictInput {
  todayYmd: string;
  activities: ActivityRecord[];
  strengthActivities?: StrengthActivityRecord[];
  scheduledWorkouts?: ScheduledWorkoutItem[];
  activePlan?: TrainingPlan | null;
  ftp?: number;
  dismissedTriggerKeys?: string[];
  locale?: 'zh' | 'en';
}

const HIGH_FATIGUE_FEELS = new Set(['heavy', 'hard', 'very_hard', 'exhausted', 'tired']);
const QUALITY_CATEGORIES = new Set([
  'sweetspot',
  'sweet_spot',
  'sweet-spot',
  'threshold',
  'vo2max',
  'vo2',
  'anaerobic',
  'sprint',
]);
const QUALITY_TAG_RE = /sweet\s*[-_]?spot|threshold|vo2|anaerobic|sprint/i;

export function shiftYmdUtc(ymd: string, deltaDays: number): string {
  const [y, m, d] = String(ymd || '').slice(0, 10).split('-').map(Number);
  const dt = new Date(Date.UTC(y || 2026, (m || 1) - 1, (d || 1) + deltaDays));
  return dt.toISOString().slice(0, 10);
}

export function isHighFatigueFeelValue(feel: unknown): boolean {
  if (typeof feel !== 'string') return false;
  return HIGH_FATIGUE_FEELS.has(feel.trim().toLowerCase());
}

export function estimateWorkoutTss(workout: Pick<Workout, 'duration_seconds' | 'normalized_power_pct'> | undefined): number {
  if (!workout) return 0;
  const durationSec = Math.max(0, Number(workout.duration_seconds) || 0);
  const ifVal = Math.max(0.4, Math.min(1.3, Number(workout.normalized_power_pct) || 0.65));
  return Math.round((durationSec * ifVal * ifVal) / 36);
}

export function isQualityTargetWorkout(
  workout: Workout | undefined | null,
  _ftp?: number
): boolean {
  if (!workout) return false;
  if (typeof workout.id === 'string' && workout.id.startsWith('fatigue_z2_45m_')) {
    return false;
  }
  const npPct = Number(workout.normalized_power_pct) || 0;
  const estTss = estimateWorkoutTss(workout);
  const cat = String(workout.category || '').trim().toLowerCase();

  if (cat === 'recovery' && npPct < 0.72 && estTss < 85) {
    return false;
  }
  if (QUALITY_CATEGORIES.has(cat)) return true;
  if (Array.isArray(workout.tags) && workout.tags.some((t) => QUALITY_TAG_RE.test(String(t || '')))) {
    return true;
  }
  if (npPct >= 0.8) return true;
  if (estTss >= 85) return true;
  return false;
}

/**
 * Builds an exact 45-minute (2700s) native %FTP Z2 recovery flush workout.
 * NP% ≈ 0.61, TSS ≈ 28 — guaranteed non-quality across all evaluators and ready for Intervals.icu sync.
 */
export function buildRecoveryZ2Workout(targetDate: string, locale: 'zh' | 'en' = 'zh'): Workout {
  const isEn = locale === 'en';
  return {
    id: `fatigue_z2_45m_${targetDate}`,
    name: isEn ? '45m Z2 Recovery Flush' : '45m Z2 排酸恢复骑',
    description: isEn
      ? '45m low-intensity Z2 active recovery flush (8m warmup, 30m @ 64% FTP, 7m cooldown).'
      : '45 分钟低强度 Z2 排酸恢复骑（8m 热身 + 30m 稳态 64% FTP 高踏频 + 7m 冷身）。',
    category: 'recovery',
    source: 'CyclingHub Fatigue Guard',
    sportType: 'bike',
    tags: ['recovery', 'endurance'],
    author: 'CyclingHub',
    duration_seconds: 2700,
    normalized_power_pct: 0.61,
    blocks: [
      { type: 'Warmup', duration: 480, powerLow: 0.48, powerHigh: 0.58 },
      {
        type: 'SteadyState',
        duration: 1800,
        power: 0.64,
        cadence: 90,
        text: isEn ? 'Easy Z2 spin (90 rpm)' : '轻松 Z2 高踏频排酸',
      },
      { type: 'Cooldown', duration: 420, powerLow: 0.58, powerHigh: 0.45 },
    ],
    raw_zwo_file: '',
  };
}

interface TargetCandidate {
  targetDate: string;
  isTomorrow: boolean;
  targetOrigin: 'scheduled' | 'race_plan';
  targetScheduledId?: string;
  targetTitle: string;
  targetCategory: string;
  targetDurationMin: number;
  targetNpPct: number;
  targetEstTss: number;
  targetWorkout: Workout;
  icuSyncedWorkoutId?: string | null;
}

function collectQualityTargetsForDate(params: {
  dateYmd: string;
  isTomorrow: boolean;
  scheduledWorkouts: ScheduledWorkoutItem[];
  activePlan: TrainingPlan | null;
  ftp?: number;
}): TargetCandidate[] {
  const { dateYmd, isTomorrow, scheduledWorkouts, activePlan, ftp } = params;
  const out: TargetCandidate[] = [];
  let hasPlanOverride = false;

  for (const item of scheduledWorkouts) {
    if (!item || item.date !== dateYmd) continue;
    if (item.source === 'plan_override') hasPlanOverride = true;
    if (item.status === 'skipped' || item.status === 'completed') continue;
    if (!item.workout || !isQualityTargetWorkout(item.workout, ftp)) continue;
    out.push({
      targetDate: dateYmd,
      isTomorrow,
      targetOrigin: 'scheduled',
      targetScheduledId: item.id,
      targetTitle: item.title || item.workout.name,
      targetCategory: String(item.workout.category || 'workout').toLowerCase(),
      targetDurationMin: Math.round((Number(item.workout.duration_seconds) || 0) / 60),
      targetNpPct: Number(item.workout.normalized_power_pct) || 0,
      targetEstTss: estimateWorkoutTss(item.workout),
      targetWorkout: item.workout,
      icuSyncedWorkoutId: item.icuSyncedWorkoutId || null,
    });
  }

  if (
    !hasPlanOverride &&
    activePlan &&
    activePlan.appliedToCalendar === true &&
    Array.isArray(activePlan.days)
  ) {
    for (const day of activePlan.days) {
      if (!day || day.date !== dateYmd || day.dayType === 'rest' || !day.workout) continue;
      if (day.replacedByActivityId) continue;
      if (!isQualityTargetWorkout(day.workout, ftp)) continue;
      out.push({
        targetDate: dateYmd,
        isTomorrow,
        targetOrigin: 'race_plan',
        targetTitle: day.title || day.workout.name,
        targetCategory: String(day.workout.category || 'workout').toLowerCase(),
        targetDurationMin: Math.round((Number(day.workout.duration_seconds) || 0) / 60),
        targetNpPct: Number(day.workout.normalized_power_pct) || 0,
        targetEstTss: estimateWorkoutTss(day.workout),
        targetWorkout: day.workout,
        icuSyncedWorkoutId: day.icuSyncedWorkoutId || null,
      });
    }
  }

  // Prefer scheduled overrides / explicit entries first, then highest TSS load.
  out.sort((a, b) => {
    const originDiff = (a.targetOrigin === 'scheduled' ? 0 : 1) - (b.targetOrigin === 'scheduled' ? 0 : 1);
    if (originDiff !== 0) return originDiff;
    return b.targetEstTss - a.targetEstTss;
  });

  return out;
}

interface FatigueSignalCandidate {
  triggerKind: FatigueTriggerKind;
  entityId: string;
  triggerDate: string;
  priority: number;
  feelWordZh?: string;
  feelWordEn?: string;
  rpe?: number | null;
  strengthFocus?: StrengthActivityRecord['focus'];
  strengthSore?: boolean;
}

function feelWord(feel: unknown, rpe: number | null, locale: 'zh' | 'en'): string {
  const f = typeof feel === 'string' ? feel.trim().toLowerCase() : '';
  if (locale === 'en') {
    if (f === 'exhausted') return 'exhausted';
    if (f === 'very_hard') return 'very hard';
    if (f === 'tired') return 'tired';
    if (f === 'hard') return 'hard';
    if (f === 'heavy') return 'heavy';
    return rpe !== null && rpe >= 9 ? 'very hard' : 'hard';
  }
  if (f === 'exhausted') return '力竭';
  if (f === 'very_hard') return '很累';
  if (f === 'tired') return '疲惫';
  if (f === 'hard') return '吃力';
  if (f === 'heavy') return '偏累';
  return rpe !== null && rpe >= 9 ? '吃力' : '偏累';
}

function buildSignalCandidates(params: {
  todayYmd: string;
  yesterdayYmd: string;
  activities: ActivityRecord[];
  strengthActivities: StrengthActivityRecord[];
}): FatigueSignalCandidate[] {
  const { todayYmd, yesterdayYmd, activities, strengthActivities } = params;
  const signals: FatigueSignalCandidate[] = [];

  // Signal A: Latest checked-in ride across today / yesterday.
  // If the rider's newest check-in (e.g. today's ride) is fresh/normal, do NOT resurrect yesterday's heavy ride.
  const checkedInRecent = (activities || [])
    .filter((a) => {
      if (!a || (a.date !== todayYmd && a.date !== yesterdayYmd)) return false;
      const hasFeel = typeof a.subjectiveFeel === 'string' && a.subjectiveFeel.trim().length > 0;
      const hasRpe = typeof a.rpe === 'number' && Number.isFinite(a.rpe) && a.rpe > 0;
      return Boolean(a.checkinAt) || hasFeel || hasRpe;
    })
    .sort((a, b) => {
      const d = (b.date || '').localeCompare(a.date || '');
      if (d !== 0) return d;
      const c = String(b.checkinAt || '').localeCompare(String(a.checkinAt || ''));
      if (c !== 0) return c;
      return (b.startEpochSec || 0) - (a.startEpochSec || 0);
    });

  const latestCheckedIn = checkedInRecent[0];
  if (latestCheckedIn) {
    const rpeVal =
      typeof latestCheckedIn.rpe === 'number' && Number.isFinite(latestCheckedIn.rpe)
        ? Math.round(latestCheckedIn.rpe)
        : null;
    const isHighRpe = rpeVal !== null && rpeVal >= 8;
    const isHighFeel = isHighFatigueFeelValue(latestCheckedIn.subjectiveFeel);
    if (isHighRpe || isHighFeel) {
      signals.push({
        triggerKind: 'high_rpe',
        entityId: latestCheckedIn.id,
        triggerDate: latestCheckedIn.date,
        priority: latestCheckedIn.date === todayYmd ? 1 : 4,
        feelWordZh: feelWord(latestCheckedIn.subjectiveFeel, rpeVal, 'zh'),
        feelWordEn: feelWord(latestCheckedIn.subjectiveFeel, rpeVal, 'en'),
        rpe: rpeVal,
      });
    }
  }

  // Signal B: Today / yesterday lower_body or full_body strength (ignore upper_core).
  const legStrengths = (strengthActivities || [])
    .filter(
      (s) =>
        s &&
        (s.date === todayYmd || s.date === yesterdayYmd) &&
        (s.focus === 'lower_body' || s.focus === 'full_body')
    )
    .sort((a, b) => {
      const d = (b.date || '').localeCompare(a.date || '');
      if (d !== 0) return d;
      const soreDiff = (b.feel === 'sore' ? 1 : 0) - (a.feel === 'sore' ? 1 : 0);
      if (soreDiff !== 0) return soreDiff;
      return (b.startEpochSec || 0) - (a.startEpochSec || 0);
    });

  for (const s of legStrengths) {
    const isToday = s.date === todayYmd;
    const isSore = s.feel === 'sore';
    signals.push({
      triggerKind: 'strength_legs',
      entityId: s.id,
      triggerDate: s.date,
      priority: isToday ? (isSore ? 2 : 3) : isSore ? 5 : 6,
      strengthFocus: s.focus,
      strengthSore: isSore,
    });
  }

  signals.sort((a, b) => a.priority - b.priority);
  return signals;
}

export function detectFatigueScheduleConflict(
  input: DetectFatigueConflictInput
): FatigueScheduleConflict | null {
  const {
    todayYmd,
    activities = [],
    strengthActivities = [],
    scheduledWorkouts = [],
    activePlan = null,
    ftp,
    dismissedTriggerKeys = [],
    locale = 'zh',
  } = input;

  if (!/^\d{4}-\d{2}-\d{2}$/.test(todayYmd || '')) return null;
  const yesterdayYmd = shiftYmdUtc(todayYmd, -1);
  const tomorrowYmd = shiftYmdUtc(todayYmd, 1);

  const signals = buildSignalCandidates({
    todayYmd,
    yesterdayYmd,
    activities,
    strengthActivities,
  });
  if (signals.length === 0) return null;

  // Prefer tomorrow's planned quality/high-load workout first.
  let target = collectQualityTargetsForDate({
    dateYmd: tomorrowYmd,
    isTomorrow: true,
    scheduledWorkouts,
    activePlan,
    ftp,
  })[0];

  // Fallback to today's pending quality workout ONLY if the athlete hasn't already ridden >= 15m today.
  if (!target) {
    const alreadyRiddenToday = activities.some(
      (a) => a && a.date === todayYmd && (Number(a.movingSec) || 0) >= 900
    );
    if (!alreadyRiddenToday) {
      target = collectQualityTargetsForDate({
        dateYmd: todayYmd,
        isTomorrow: false,
        scheduledWorkouts,
        activePlan,
        ftp,
      })[0];
    }
  }

  if (!target) return null;

  const dismissedSet = new Set(dismissedTriggerKeys || []);
  const activeSignal = signals.find(
    (s) => !dismissedSet.has(`${s.triggerKind}:${s.entityId}:${target.targetDate}`)
  );
  if (!activeSignal) return null;

  const triggerKey = `${activeSignal.triggerKind}:${activeSignal.entityId}:${target.targetDate}`;
  const isEn = locale === 'en';
  const isTriggerToday = activeSignal.triggerDate === todayYmd;

  let triggerLabel: string;
  let message: string;

  if (activeSignal.triggerKind === 'high_rpe') {
    const rpeSuffix = activeSignal.rpe !== null && activeSignal.rpe !== undefined
      ? isEn
        ? `RPE ${activeSignal.rpe}`
        : `RPE ${activeSignal.rpe}`
      : '';
    if (isEn) {
      const dayWord = isTriggerToday ? 'today' : 'yesterday';
      const feelPart = rpeSuffix
        ? `${activeSignal.feelWordEn}, ${rpeSuffix}`
        : String(activeSignal.feelWordEn || 'heavy');
      const targetDayWord = target.isTomorrow ? 'tomorrow' : 'today';
      triggerLabel = `Felt ${feelPart} ${dayWord}`;
      message = `Ride ${dayWord} felt ${feelPart} — ${targetDayWord} has "${target.targetTitle}"`;
    } else {
      const dayWord = isTriggerToday ? '刚骑完' : '昨日骑完';
      const rpeZh = rpeSuffix ? `（${rpeSuffix}）` : '';
      const targetDayWord = target.isTomorrow ? '明日' : '今日';
      triggerLabel = `${dayWord}体感${activeSignal.feelWordZh}${rpeZh}`;
      message = `${triggerLabel}，${targetDayWord}原排「${target.targetTitle}」`;
    }
  } else {
    const isLower = activeSignal.strengthFocus === 'lower_body';
    if (isEn) {
      const dayWord = isTriggerToday ? 'Today' : 'Yesterday';
      const focusWord = isLower ? 'lower-body strength' : 'full-body strength';
      const sorePart = activeSignal.strengthSore ? ' (sore)' : '';
      const targetDayWord = target.isTomorrow ? 'tomorrow' : 'today';
      triggerLabel = `${dayWord}: ${focusWord}${sorePart}`;
      message = `${triggerLabel} — ${targetDayWord} has "${target.targetTitle}"`;
    } else {
      const dayWord = isTriggerToday ? '今日' : '昨日';
      const focusWord = isLower ? '下肢力量' : '全身力量';
      const sorePart = activeSignal.strengthSore ? '（腿酸）' : '';
      const targetDayWord = target.isTomorrow ? '明日' : '今日';
      triggerLabel = `${dayWord}已练${focusWord}${sorePart}`;
      message = `${triggerLabel}，${targetDayWord}原排「${target.targetTitle}」`;
    }
  }

  return {
    triggerKind: activeSignal.triggerKind,
    triggerKey,
    triggerDate: activeSignal.triggerDate,
    triggerLabel,
    targetDate: target.targetDate,
    isTomorrow: target.isTomorrow,
    targetOrigin: target.targetOrigin,
    targetScheduledId: target.targetScheduledId,
    targetTitle: target.targetTitle,
    targetCategory: target.targetCategory,
    targetDurationMin: target.targetDurationMin,
    targetNpPct: target.targetNpPct,
    targetEstTss: target.targetEstTss,
    targetWorkout: target.targetWorkout,
    icuSyncedWorkoutId: target.icuSyncedWorkoutId || null,
    message,
  };
}

function cloneWorkout(w: Workout): Workout {
  return JSON.parse(JSON.stringify(w)) as Workout;
}

export function applyFatigueDowngradeToScheduled(params: {
  scheduledWorkouts: ScheduledWorkoutItem[];
  conflict: FatigueScheduleConflict;
  recoveryWorkout: Workout;
  note: string;
  nowIso?: string;
  downgradeId?: string;
  overrideItemId?: string;
  icuEventId?: string | null;
  icuSynced?: boolean;
  icuError?: string | null;
}): {
  nextScheduledWorkouts: ScheduledWorkoutItem[];
  record: FatigueDowngradeRecord;
} {
  const {
    scheduledWorkouts,
    conflict,
    recoveryWorkout,
    note,
    nowIso = new Date().toISOString(),
    downgradeId = `fdg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    overrideItemId = `sched_fdg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    icuEventId = null,
    icuSynced = false,
    icuError = null,
  } = params;

  const list = [...(scheduledWorkouts || [])];
  const resolvedIcuId = icuEventId || conflict.icuSyncedWorkoutId || null;

  if (conflict.targetOrigin === 'scheduled' && conflict.targetScheduledId) {
    const idx = list.findIndex((x) => x && x.id === conflict.targetScheduledId);
    if (idx >= 0) {
      const prev = JSON.parse(JSON.stringify(list[idx])) as ScheduledWorkoutItem;
      list[idx] = {
        ...list[idx],
        workoutId: recoveryWorkout.id,
        workout: cloneWorkout(recoveryWorkout),
        title: recoveryWorkout.name,
        notes: note,
        ...(resolvedIcuId ? { icuSyncedWorkoutId: resolvedIcuId } : {}),
        ...(icuSynced ? { lastSyncedAt: nowIso } : {}),
        updatedAt: nowIso,
      };
      list.sort((a, b) => a.date.localeCompare(b.date));
      return {
        nextScheduledWorkouts: list,
        record: {
          id: downgradeId,
          triggerKey: conflict.triggerKey,
          triggerKind: conflict.triggerKind,
          targetDate: conflict.targetDate,
          isTomorrow: conflict.isTomorrow,
          targetOrigin: 'scheduled',
          appliedScheduledId: prev.id,
          previousScheduledItem: prev,
          originalTitle: conflict.targetTitle,
          originalCategory: conflict.targetCategory,
          originalWorkout: cloneWorkout(conflict.targetWorkout),
          originalIcuSyncedWorkoutId: prev.icuSyncedWorkoutId || null,
          downgradedIcuEventId: resolvedIcuId,
          icuSynced,
          icuError,
          appliedAt: nowIso,
        },
      };
    }
  }

  // `race_plan` (or fallback if scheduled item vanished): insert a `plan_override` item.
  // `calendarEngine`, `calendarOps`, and `personalizedWorkoutPicker` hide the `activePlan` day on this date.
  const created: ScheduledWorkoutItem = {
    id: overrideItemId,
    date: conflict.targetDate,
    source: 'plan_override',
    workoutId: recoveryWorkout.id,
    workout: cloneWorkout(recoveryWorkout),
    title: recoveryWorkout.name,
    notes: note,
    status: 'planned',
    ...(resolvedIcuId ? { icuSyncedWorkoutId: resolvedIcuId } : {}),
    ...(icuSynced ? { lastSyncedAt: nowIso } : {}),
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  list.push(created);
  list.sort((a, b) => a.date.localeCompare(b.date));

  return {
    nextScheduledWorkouts: list,
    record: {
      id: downgradeId,
      triggerKey: conflict.triggerKey,
      triggerKind: conflict.triggerKind,
      targetDate: conflict.targetDate,
      isTomorrow: conflict.isTomorrow,
      targetOrigin: conflict.targetOrigin,
      appliedScheduledId: created.id,
      previousScheduledItem: null,
      originalTitle: conflict.targetTitle,
      originalCategory: conflict.targetCategory,
      originalWorkout: cloneWorkout(conflict.targetWorkout),
      originalIcuSyncedWorkoutId: conflict.icuSyncedWorkoutId || null,
      downgradedIcuEventId: resolvedIcuId,
      icuSynced,
      icuError,
      appliedAt: nowIso,
    },
  };
}

export function undoFatigueDowngradeFromScheduled(params: {
  scheduledWorkouts: ScheduledWorkoutItem[];
  record: FatigueDowngradeRecord;
  restoredIcuEventId?: string | null;
  nowIso?: string;
}): ScheduledWorkoutItem[] {
  const { scheduledWorkouts, record, restoredIcuEventId = null, nowIso = new Date().toISOString() } = params;
  const list = [...(scheduledWorkouts || [])];

  if (record.targetOrigin === 'scheduled' && record.previousScheduledItem) {
    const restored: ScheduledWorkoutItem = {
      ...(JSON.parse(JSON.stringify(record.previousScheduledItem)) as ScheduledWorkoutItem),
      ...(restoredIcuEventId ? { icuSyncedWorkoutId: restoredIcuEventId, lastSyncedAt: nowIso } : {}),
      updatedAt: nowIso,
    };
    const idx = list.findIndex((x) => x && x.id === record.appliedScheduledId);
    if (idx >= 0) list[idx] = restored;
    else list.push(restored);
    list.sort((a, b) => a.date.localeCompare(b.date));
    return list;
  }

  // `race_plan`: remove the `plan_override` item so the untouched `activePlan` day reappears cleanly.
  return list
    .filter((x) => x && x.id !== record.appliedScheduledId)
    .sort((a, b) => a.date.localeCompare(b.date));
}
