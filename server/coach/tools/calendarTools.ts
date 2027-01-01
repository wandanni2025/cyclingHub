/**
 * Universal AI Coach Calendar Tools.
 *
 * The rider talks about days in natural language ("明天没空", "后天怎么练", "周六"), so the model —
 * not a regex — resolves the intent to a concrete `YYYY-MM-DD` date and calls these tools.
 * Tools accept ANY date (past for review, future up to +45d for planning).
 *
 * Read tools are always safe. Write tools (`schedule_workout`, `clear_calendar_day`) never mutate
 * state directly: they return an `LlmCalendarOp` proposal that the chat route applies through the
 * existing sanitize + execute + ICU-sync + undo pipeline.
 *
 * Physiology guards are enforced here as data (48h intensity spacing, no high-intensity on a day
 * whose recovery window is closed) — the model gets the reason and adapts, instead of being
 * silently overridden downstream.
 */
import type {
  ActivityRecord,
  ScheduledWorkoutItem,
  TrainingPlan,
  Workout,
} from '../../../src/types.ts';
import {
  getIsoWeekday,
  ISO_WD_EN,
  ISO_WD_ZH,
  resolveHabitTargetDurationMin,
  type PersonalWeekHabitBlueprint,
} from '../../../src/utils/coachScheduleArbitrator.ts';
import {
  evaluateDayIntensityEligibility,
  isPureAerobicWorkout,
  shiftYmdUtc,
  type CalendarOpFocus,
  type LlmCalendarOp,
} from '../calendarOps.ts';
import {
  compileWorkoutFromStructuredSpec,
  hasHighIntensityStructuredSet,
  sanitizeStructuredSets,
  type StructuredWorkoutSpec,
} from '../workoutCompiler.ts';
import { resolveCalendarDay } from '../calendarDay.ts';
import type { StepFunToolDef } from './fuelPantryTools.ts';

const HIGH_INTENSITY_FOCUSES = new Set<CalendarOpFocus>([
  'tempo',
  'sweetspot',
  'threshold',
  'vo2max',
  'anaerobic',
  'sprint',
]);

export const TOOL_GET_CALENDAR_DAY: StepFunToolDef = {
  type: 'function',
  function: {
    name: 'get_calendar_day',
    description:
      'Read what is actually on the rider’s training calendar for ONE date (any date, past or future, YYYY-MM-DD): scheduled session title/workout/duration, rest-day flag, whether high-intensity is physiologically allowed that day (48h recovery guard + reason), and (when sufficient history exists) the rider’s observed habitual ride duration for that weekday. Call this before answering anything about what is planned on a day, or before scheduling.',
    parameters: {
      type: 'object',
      properties: {
        date: { type: 'string', description: 'Target date as YYYY-MM-DD.' },
      },
      required: ['date'],
    },
  },
};

export const TOOL_LIST_CALENDAR_DAYS: StepFunToolDef = {
  type: 'function',
  function: {
    name: 'list_calendar_days',
    description:
      'Read the rider’s calendar + recovery eligibility for a range of consecutive days (e.g. next week, or this weekend). Returns one compact entry per day.',
    parameters: {
      type: 'object',
      properties: {
        startDate: { type: 'string', description: 'First date as YYYY-MM-DD.' },
        days: { type: 'number', description: 'Number of days (1–14). Defaults to 7.' },
      },
      required: ['startDate'],
    },
  },
};

export const TOOL_PICK_WORKOUT_FOR_DATE: StepFunToolDef = {
  type: 'function',
  function: {
    name: 'pick_workout_for_date',
    description:
      'Return 3–5 concrete candidate workouts from the catalog that are SAFE and habit-appropriate for a specific date (already filtered by the 48h recovery guard and the rider’s habitual duration for that weekday). Use the returned `id` in `recommendedWorkoutId` when recommending a session.',
    parameters: {
      type: 'object',
      properties: {
        date: { type: 'string', description: 'Target date as YYYY-MM-DD.' },
        durationMin: {
          type: 'number',
          description: 'Optional desired duration in minutes; defaults to the rider’s habitual duration for that weekday.',
        },
        focus: {
          type: 'string',
          description: 'Optional preferred session focus, e.g. recovery / endurance / sweetspot / threshold / vo2max.',
        },
      },
      required: ['date'],
    },
  },
};

export const TOOL_SCHEDULE_WORKOUT: StepFunToolDef = {
  type: 'function',
  function: {
    name: 'schedule_workout',
    description:
      'Compile and write a structured workout onto the rider’s training calendar for a specific date — ONLY when the rider explicitly asked you to arrange, move, adjust, or build that session. Pass structured main sets in `sets` (or `sets: []` + `basePctFtp` for pure aerobic/recovery spins) to get an immediate deterministic `compiledReceipt` with exact %FTP, Watts, rest durations, and timeline; your reply MUST match `compiledReceipt` 100%. Refuses high-intensity focus or high-intensity sets on a date whose recovery window is closed and returns exact recent load dates/TSS.',
    parameters: {
      type: 'object',
      properties: {
        date: { type: 'string', description: 'Target date as YYYY-MM-DD.' },
        focus: {
          type: 'string',
          enum: ['recovery', 'endurance', 'tempo', 'sweetspot', 'threshold', 'vo2max', 'anaerobic', 'sprint'],
          description: 'Primary session focus.',
        },
        durationMin: { type: 'number', description: 'Total workout duration in minutes (25–360).' },
        title: { type: 'string', description: 'Clear session title (<=80 chars) preserving any set formulas.' },
        note: { type: 'string', description: 'Optional short coach note (<=12 words).' },
        basePctFtp: {
          type: 'number',
          description:
            'Target %FTP for pure aerobic/recovery rides (when `sets` is empty) or the Z2 aerobic base segments of a long ride — e.g. 52 for active recovery spin, 66 for steady Z2 endurance.',
        },
        warmupMin: {
          type: 'number',
          description: 'Optional warmup duration in minutes (3–25).',
        },
        cooldownMin: {
          type: 'number',
          description: 'Optional cooldown duration in minutes (3–20).',
        },
        sets: {
          type: 'array',
          description:
            'Structured main WORK interval sets only (tempo/sweetspot/threshold/vo2max/anaerobic/sprint) in chronological order. NEVER put Z2 aerobic filler segments inside `sets` — the compiler automatically builds Z2 aerobic base segments from `basePctFtp` around early/mid/late placement. Use `[]` with `basePctFtp` for pure steady Z1/Z2 rides with zero intervals.',
          items: {
            type: 'object',
            properties: {
              reps: { type: 'number', description: 'Number of reps (1–20), e.g. 6 for 6×3m, 5 for 5×10m.' },
              workSec: {
                type: 'number',
                description: 'Total work duration per rep in SECONDS (e.g. 1200=20m, 900=15m, 600=10m, 480=8m, 180=3m, 30=30s).',
              },
              restSec: {
                type: 'number',
                description: 'Recovery duration between reps in SECONDS (e.g. 300=5m, 240=4m, 180=3m).',
              },
              targetPctFtp: {
                type: 'number',
                description: 'Target work intensity as %FTP (e.g. 92, 95, 108, 145) or decimal (0.92).',
              },
              category: {
                type: 'string',
                enum: ['recovery', 'endurance', 'tempo', 'sweetspot', 'threshold', 'vo2max', 'anaerobic', 'sprint'],
                description: 'Energy system of this specific set.',
              },
              style: {
                type: 'string',
                enum: ['steady', 'over_under', 'micro_40_20', 'micro_30_15', 'sprint'],
                description: 'Waveform style: steady, over_under, micro_40_20, micro_30_15, or sprint.',
              },
              overSec: { type: 'number', description: 'For over_under: over-threshold sub-block duration in seconds (e.g. 120).' },
              underSec: { type: 'number', description: 'For over_under: under-threshold sub-block duration in seconds (e.g. 60 or 180).' },
              overPctFtp: { type: 'number', description: 'For over_under: over-threshold target %FTP (e.g. 103).' },
              underPctFtp: { type: 'number', description: 'For over_under: under-threshold target %FTP (e.g. 92).' },
              onSec: { type: 'number', description: 'For micro intervals: ON burst duration in seconds (e.g. 40 or 30).' },
              offSec: { type: 'number', description: 'For micro intervals: OFF float duration in seconds (e.g. 20 or 15).' },
              onPctFtp: { type: 'number', description: 'For micro intervals: ON burst target %FTP (e.g. 118).' },
              offPctFtp: { type: 'number', description: 'For micro intervals: OFF float target %FTP (e.g. 55).' },
              placement: {
                type: 'string',
                enum: ['early', 'mid', 'late'],
                description: 'Where in the ride this set sits: early, mid, or late (e.g. late for back-end threshold/tempo/sprints on a long ride).',
              },
              label: { type: 'string', description: 'Short set label, e.g. "后程阈值 2×20m".' },
            },
            required: ['reps', 'workSec'],
          },
        },
      },
      required: ['date', 'focus', 'durationMin'],
    },
  },
};

export const TOOL_CLEAR_CALENDAR_DAY: StepFunToolDef = {
  type: 'function',
  function: {
    name: 'clear_calendar_day',
    description:
      'Clear (cancel / turn into a rest day) whatever is scheduled on a specific date — ONLY when the rider explicitly asked to cancel, skip or move off that day.',
    parameters: {
      type: 'object',
      properties: {
        date: { type: 'string', description: 'Date to clear as YYYY-MM-DD.' },
      },
      required: ['date'],
    },
  },
};

export const CALENDAR_DAILY_COACH_TOOLS: StepFunToolDef[] = [
  TOOL_GET_CALENDAR_DAY,
  TOOL_LIST_CALENDAR_DAYS,
  TOOL_PICK_WORKOUT_FOR_DATE,
  TOOL_SCHEDULE_WORKOUT,
  TOOL_CLEAR_CALENDAR_DAY,
];

export interface CalendarToolInvocation {
  name: string;
  args: Record<string, unknown>;
}

export interface CalendarToolPickCandidate {
  id: string;
  name: string;
  category: string | null;
  durationMin: number;
  ifPct: number;
  pureAerobic: boolean;
}

export interface CalendarToolPickRecord {
  date: string;
  focus: string;
  targetDurationMin: number;
  candidateIds: string[];
  candidates: CalendarToolPickCandidate[];
}

export interface CalendarToolRuntime {
  tools: StepFunToolDef[];
  execute: (name: string, args: Record<string, unknown>) => Record<string, unknown>;
  getProposedOps: () => LlmCalendarOp[];
  getInvocations: () => CalendarToolInvocation[];
  /** Dates the model asked about (so the route can resolve its recommendation date). */
  getQueriedDates: () => string[];
  /** All `pick_workout_for_date` calls made during this turn, in call order. */
  getPicks: () => CalendarToolPickRecord[];
  /** Latest `pick_workout_for_date` result — the model's own shortlist for a date. */
  getLastPick: () => { date: string; candidateIds: string[] } | null;
}

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

function safeYmd(raw: unknown): string | null {
  const s = String(raw || '').trim().slice(0, 10);
  return YMD_RE.test(s) ? s : null;
}

function diffDays(a: string, b: string): number {
  const ma = Date.parse(`${a}T00:00:00Z`);
  const mb = Date.parse(`${b}T00:00:00Z`);
  if (!Number.isFinite(ma) || !Number.isFinite(mb)) return 0;
  return Math.round((ma - mb) / 86400000);
}

export function createCalendarToolRuntime(params: {
  todayYmd: string;
  scheduledWorkouts?: ScheduledWorkoutItem[] | null;
  activePlan?: TrainingPlan | null;
  recentActivities?: ActivityRecord[];
  blueprint?: PersonalWeekHabitBlueprint | null;
  catalog?: Workout[];
  athleteFtp?: number | null;
  locale?: 'zh' | 'en';
  allowWrite?: boolean;
}): CalendarToolRuntime {
  const locale = params.locale === 'en' ? 'en' : 'zh';
  const isEn = locale === 'en';
  const todayYmd = params.todayYmd;
  const maxYmd = shiftYmdUtc(todayYmd, 45);
  const scheduledWorkouts = params.scheduledWorkouts || [];
  const activePlan = params.activePlan || null;
  const recentActivities = params.recentActivities || [];
  const blueprint = params.blueprint || null;
  const catalog = params.catalog || [];
  const athleteFtp =
    typeof params.athleteFtp === 'number' && Number.isFinite(params.athleteFtp) && params.athleteFtp >= 60
      ? Math.round(params.athleteFtp)
      : null;
  const allowWrite = params.allowWrite !== false;

  const invocations: CalendarToolInvocation[] = [];
  const proposedOps: LlmCalendarOp[] = [];
  const queriedDates: string[] = [];
  const picks: CalendarToolPickRecord[] = [];
  let lastPick: { date: string; candidateIds: string[] } | null = null;

  const weekdayLabel = (date: string): string => {
    const wd = getIsoWeekday(date);
    return (isEn ? ISO_WD_EN : ISO_WD_ZH)[wd] || '';
  };

  /** Reflect in-turn queued `schedule_workout` / `clear_calendar_day` calls into 48h checks. */
  const buildSimulatedOverrides = (): Map<string, { min: number; tss: number; isQuality: boolean }> => {
    const sim = new Map<string, { min: number; tss: number; isQuality: boolean }>();
    for (const op of proposedOps) {
      if (op.action === 'clear') {
        sim.set(op.date, { min: 0, tss: 0, isQuality: false });
      } else {
        const min = op.durationMin || 60;
        const isQuality = Boolean(op.focus && HIGH_INTENSITY_FOCUSES.has(op.focus));
        const tss = op.compiledWorkout
          ? Math.round(
              ((op.compiledWorkout.duration_seconds || min * 60) / 3600) *
                Math.pow(op.compiledWorkout.normalized_power_pct || (isQuality ? 0.85 : 0.66), 2) *
                100
            )
          : Math.round(min * (isQuality ? 1.12 : 0.68));
        sim.set(op.date, { min, tss, isQuality });
      }
    }
    return sim;
  };

  const eligibilityFor = (date: string) =>
    evaluateDayIntensityEligibility({
      targetDateYmd: date,
      todayYmd,
      activities: recentActivities,
      scheduledWorkouts,
      activePlan,
      blueprint,
      simulatedOverrides: proposedOps.length > 0 ? buildSimulatedOverrides() : undefined,
    });

  const habitMinFor = (date: string): number => {
    if (!blueprint) return 90;
    return resolveHabitTargetDurationMin(blueprint, date);
  };

  const habitObservationFor = (date: string) => {
    const sampleRideCount = blueprint?.sampleRideCount ?? 0;
    const wdSlot = blueprint?.days?.[getIsoWeekday(date)];
    const weekdayObservedRides = wdSlot?.observedRideCount90d ?? 0;
    const observed = Boolean(
      blueprint && blueprint.hasEnoughHistory && sampleRideCount >= 8 && weekdayObservedRides > 0
    );
    return {
      observed,
      sampleRideCount,
      weekdayObservedRides,
      habitDurationMin: observed ? habitMinFor(date) : null,
      habitNote: observed
        ? undefined
        : isEn
          ? `Only ${sampleRideCount} eligible ride(s) synced recently (${weekdayObservedRides} on ${weekdayLabel(date)}); insufficient sample to claim a personal habitual duration for this weekday.`
          : `近期有效历史骑行仅 ${sampleRideCount} 场（${weekdayLabel(date)}实测 ${weekdayObservedRides} 场），样本不足，切勿把默认时长说成车手平时习惯。`,
    };
  };

  const describeDay = (date: string) => {
    const pendingOp = [...proposedOps].reverse().find((o) => o.date === date) || null;
    const cal = resolveCalendarDay({ date, scheduledWorkouts, activePlan });
    const elig = eligibilityFor(date);
    const habitObs = habitObservationFor(date);
    const w = cal.workout;
    const onCalendar = pendingOp ? pendingOp.action === 'schedule' : cal.hasPlannedWorkout;
    const isRestDay = pendingOp ? pendingOp.action === 'clear' : cal.isRestDay;
    const planned = pendingOp
      ? pendingOp.action === 'schedule'
        ? {
            title: pendingOp.title || pendingOp.focus || 'endurance',
            focus: pendingOp.focus || null,
            durationMin: pendingOp.durationMin || null,
            ifPct: pendingOp.compiledWorkout
              ? Math.round((pendingOp.compiledWorkout.normalized_power_pct || 0) * 100)
              : null,
            notes: pendingOp.note || null,
            queuedThisTurn: true,
          }
        : null
      : cal.hasPlannedWorkout
        ? {
            title: cal.title,
            focus: cal.dayType || null,
            durationMin: w ? Math.round((w.duration_seconds || 0) / 60) : null,
            ifPct: w ? Math.round((w.normalized_power_pct || 0) * 100) : null,
            notes: cal.notes || null,
          }
        : null;
    return {
      date,
      weekday: weekdayLabel(date),
      daysFromToday: diffDays(date, todayYmd),
      onCalendar,
      isRestDay,
      planned,
      allowHighIntensity: elig.allowHighIntensity,
      recoveryReason: elig.reason,
      recommendRest: elig.recommendRest,
      habitDurationMin: habitObs.habitDurationMin,
      habitDurationObserved: habitObs.observed,
      habitSampleRideCount: habitObs.sampleRideCount,
      ...(habitObs.habitNote ? { habitNote: habitObs.habitNote } : {}),
    };
  };

  const scoreForFocus = (w: Workout, focus: string): number => {
    const hay = `${w.name || ''} ${w.category || ''}`.toLowerCase();
    const map: Record<string, RegExp> = {
      recovery: /recovery|恢复|排酸|z1|easy/i,
      endurance: /endurance|有氧|z2|steady/i,
      tempo: /tempo|节奏/i,
      sweetspot: /sweet\s*spot|甜区|\bsst\b/i,
      threshold: /threshold|阈值/i,
      vo2max: /vo2|最大摄氧|间歇/i,
      anaerobic: /anaerobic|无氧/i,
      sprint: /sprint|冲刺/i,
    };
    const re = map[focus];
    return re && re.test(hay) ? 1 : 0;
  };

  const execute = (name: string, args: Record<string, unknown>): Record<string, unknown> => {
    invocations.push({ name, args });

    if (name === 'get_calendar_day') {
      const date = safeYmd(args.date);
      if (!date) return { ok: false, error: 'date must be YYYY-MM-DD' };
      if (!queriedDates.includes(date)) queriedDates.push(date);
      return { ok: true, ...describeDay(date) };
    }

    if (name === 'list_calendar_days') {
      const start = safeYmd(args.startDate) || todayYmd;
      const rawDays = Number(args.days);
      const count = Number.isFinite(rawDays) ? Math.max(1, Math.min(14, Math.round(rawDays))) : 7;
      const days = [] as ReturnType<typeof describeDay>[];
      for (let i = 0; i < count; i++) {
        const d = shiftYmdUtc(start, i);
        if (!queriedDates.includes(d)) queriedDates.push(d);
        days.push(describeDay(d));
      }
      return { ok: true, startDate: start, count, days };
    }

    if (name === 'pick_workout_for_date') {
      const date = safeYmd(args.date);
      if (!date) return { ok: false, error: 'date must be YYYY-MM-DD' };
      if (!queriedDates.includes(date)) queriedDates.push(date);
      const elig = eligibilityFor(date);
      const focus = String(args.focus || '').trim().toLowerCase();
      const wantsRecovery = /^(?:recovery|z1|easy|flush|排酸|恢复)$/.test(focus);
      const wantsEndurance = /^(?:endurance|z2|aerobic|steady|有氧|耐力)$/.test(focus);
      const rawMin = Number(args.durationMin);
      const targetMin = Number.isFinite(rawMin) && rawMin >= 20
        ? Math.round(rawMin)
        : wantsRecovery
          ? 40
          : habitMinFor(date);

      let pool = catalog.filter((w) => w && w.id && (w.duration_seconds || 0) >= 900);
      if (!elig.allowHighIntensity || wantsRecovery || wantsEndurance) {
        const aeroPool = pool.filter((w) => isPureAerobicWorkout(w));
        if (aeroPool.length > 0) pool = aeroPool;
      }
      if (wantsRecovery) {
        const recOnly = pool.filter(
          (w) =>
            String(w.category || '').toLowerCase() === 'recovery' ||
            (w.normalized_power_pct || 0) <= 0.62 ||
            /recovery|恢复|排酸|z1|easy/i.test(w.name || '')
        );
        if (recOnly.length > 0) pool = recOnly;
      }
      if (!pool.length) pool = catalog.filter((w) => w && w.id);

      const scored = pool
        .map((w) => {
          const min = Math.round((w.duration_seconds || 0) / 60);
          const durationPenalty = Math.abs(min - targetMin) / Math.max(30, targetMin);
          const focusBonus = focus ? scoreForFocus(w, focus) * 0.6 : 0;
          return { w, min, score: durationPenalty - focusBonus };
        })
        .sort((a, b) => a.score - b.score)
        .slice(0, 5);

      const candidates: CalendarToolPickCandidate[] = scored.map(({ w, min }) => ({
        id: w.id,
        name: w.name,
        category: w.category || null,
        durationMin: min,
        ifPct: Math.round((w.normalized_power_pct || 0) * 100),
        pureAerobic: isPureAerobicWorkout(w),
      }));

      picks.push({
        date,
        focus,
        targetDurationMin: targetMin,
        candidateIds: candidates.map((c) => c.id),
        candidates,
      });
      lastPick = { date, candidateIds: candidates.map((c) => c.id) };

      const habitObs = habitObservationFor(date);
      return {
        ok: true,
        date,
        weekday: weekdayLabel(date),
        targetDurationMin: targetMin,
        habitDurationMin: habitObs.habitDurationMin,
        habitDurationObserved: habitObs.observed,
        ...(habitObs.habitNote ? { habitNote: habitObs.habitNote } : {}),
        allowHighIntensity: elig.allowHighIntensity,
        recoveryReason: elig.reason,
        cardHint: isEn
          ? `If your reply names one of these sessions, you MUST set recommendedWorkoutId to its id and recommendedTargetDate to "${date}". Leaving recommendedWorkoutId null while naming a session is a failure.`
          : `如果你在回复里点名了下面某一节课，就必须把它的 id 填进 recommendedWorkoutId、把日期填成 "${date}"；点了课名却把 recommendedWorkoutId 留成 null ＝ 失败。`,
        candidates,
      };
    }

    if (name === 'schedule_workout' || name === 'clear_calendar_day') {
      if (!allowWrite) {
        return {
          ok: false,
          error: isEn
            ? 'Calendar writing is disabled for this turn (advisory question only) — answer with advice and offer to schedule if the rider confirms.'
            : '本轮是咨询式提问，不能直接改日历 —— 先给建议，等车手确认后再排课。',
        };
      }
      const date = safeYmd(args.date);
      if (!date) return { ok: false, error: 'date must be YYYY-MM-DD' };
      if (date < todayYmd) {
        return { ok: false, error: isEn ? 'Cannot schedule in the past.' : '不能排到过去的日期。' };
      }
      if (date > maxYmd) {
        return {
          ok: false,
          error: isEn
            ? `Date too far ahead (max ${maxYmd}).`
            : `日期太远了（最多排到 ${maxYmd}）。`,
        };
      }

      if (name === 'clear_calendar_day') {
        const op: LlmCalendarOp = { action: 'clear', date };
        proposedOps.push(op);
        return { ok: true, proposedOp: op, date, weekday: weekdayLabel(date) };
      }

      const focusRaw = String(args.focus || 'endurance').trim().toLowerCase() as CalendarOpFocus;
      const focus: CalendarOpFocus = (
        ['recovery', 'endurance', 'tempo', 'sweetspot', 'threshold', 'vo2max', 'anaerobic', 'sprint'] as CalendarOpFocus[]
      ).includes(focusRaw)
        ? focusRaw
        : 'endurance';
      const hasSetsArg = Array.isArray(args.sets);
      const sanitizedSets = hasSetsArg ? sanitizeStructuredSets(args.sets, focus) : [];
      const setsHaveHighIntensity = hasHighIntensityStructuredSet(sanitizedSets);

      const elig = eligibilityFor(date);
      if ((HIGH_INTENSITY_FOCUSES.has(focus) || setsHaveHighIntensity) && !elig.allowHighIntensity) {
        const habitObs = habitObservationFor(date);
        const recentLoad3d = [elig.dMinus3, elig.dMinus2, elig.dMinus1]
          .filter((d) => d && (d.min > 0 || d.tss > 0))
          .map((d) => ({
            date: d.dateYmd,
            weekday: weekdayLabel(d.dateYmd),
            min: d.min,
            tss: d.tss,
            isQuality: d.isQuality,
            ...(d.title ? { title: d.title } : {}),
          }));
        return {
          ok: false,
          error: isEn
            ? `High-intensity focus "${focus}" blocked on ${date}: recovery window is closed (${elig.reason}, 3-day total ${elig.sum3dTss} TSS / ${elig.sum3dMin}m). Use endurance or recovery, or pick a later date.`
            : `${date} 的恢复窗口未打开（${elig.reason}，近 3 天累计 ${elig.sum3dTss} TSS / ${elig.sum3dMin} 分钟），不能排 ${focus} 这类强度课。可以改排纯有氧/排酸，或顺延到后续开放日期。`,
          date,
          weekday: weekdayLabel(date),
          allowHighIntensity: false,
          recoveryReason: elig.reason,
          sum3dTss: elig.sum3dTss,
          sum3dMin: elig.sum3dMin,
          recentLoad3d,
          suggestedFocus: 'endurance',
          habitDurationMin: habitObs.habitDurationMin,
          habitDurationObserved: habitObs.observed,
        };
      }

      const rawMin = Number(args.durationMin);
      const durationMin = Number.isFinite(rawMin)
        ? Math.max(25, Math.min(360, Math.round(rawMin / 5) * 5))
        : habitMinFor(date);
      const title = String(args.title || '').trim().slice(0, 80);
      const note = String(args.note || '').trim().slice(0, 90);

      const rawBasePct = Number(args.basePctFtp);
      const hasBasePct = args.basePctFtp !== undefined && args.basePctFtp !== null && Number.isFinite(rawBasePct) && rawBasePct > 0;
      const rawWarmMin = Number(args.warmupMin);
      const hasWarmMin = args.warmupMin !== undefined && args.warmupMin !== null && Number.isFinite(rawWarmMin) && rawWarmMin > 0;
      const rawCoolMin = Number(args.cooldownMin);
      const hasCoolMin = args.cooldownMin !== undefined && args.cooldownMin !== null && Number.isFinite(rawCoolMin) && rawCoolMin > 0;
      const hasStructuredParams = hasSetsArg || hasBasePct || hasWarmMin || hasCoolMin;

      if (hasStructuredParams) {
        const structuredSpec: StructuredWorkoutSpec = {
          date,
          focus,
          durationMin,
          ...(title ? { title } : {}),
          ...(note ? { note } : {}),
          sets: sanitizedSets,
          ...(hasBasePct ? { basePctFtp: rawBasePct } : {}),
          ...(hasWarmMin ? { warmupMin: rawWarmMin } : {}),
          ...(hasCoolMin ? { cooldownMin: rawCoolMin } : {}),
          ...(athleteFtp !== null ? { athleteFtp } : {}),
          locale,
        };
        const compiled = compileWorkoutFromStructuredSpec(structuredSpec);
        const op: LlmCalendarOp = {
          action: 'schedule',
          date,
          focus: compiled.receipt.focus,
          durationMin: compiled.receipt.totalDurationMin,
          title: compiled.workout.name,
          ...(note ? { note } : {}),
          structuredSpec,
          compiledWorkout: compiled.workout,
          compiledReceipt: compiled.receipt,
        };
        proposedOps.push(op);
        return {
          ...compiled.receipt,
          date,
          weekday: weekdayLabel(date),
          compiledReceipt: compiled.receipt,
          proposedOp: {
            action: op.action,
            date: op.date,
            focus: op.focus,
            durationMin: op.durationMin,
            title: op.title,
            ...(op.note ? { note: op.note } : {}),
          },
          note: isEn
            ? 'Compiled deterministically and queued for the calendar — quote the exact %FTP, watts, interval cycles, rests, and timeline from compiledReceipt in your reply.'
            : '已确定性编译并排入本轮待写入队列 —— 回复正文中的总时长、组数、过欠/微间歇循环、%FTP/瓦数、组间恢复与前后程时间必须严格照此 compiledReceipt 表述。',
        };
      }

      const op: LlmCalendarOp = {
        action: 'schedule',
        date,
        focus,
        durationMin,
        ...(title ? { title } : {}),
        ...(note ? { note } : {}),
      };
      proposedOps.push(op);
      return {
        ok: true,
        proposedOp: op,
        date,
        weekday: weekdayLabel(date),
        note: isEn
          ? 'Queued for the calendar — it will be written on this turn.'
          : '已排入本轮待写入队列，会在这一轮写进日历。',
      };
    }

    return { ok: false, error: `unknown calendar tool: ${name}` };
  };

  return {
    tools: CALENDAR_DAILY_COACH_TOOLS,
    execute,
    getProposedOps: () => proposedOps.slice(),
    getInvocations: () => invocations.slice(),
    getQueriedDates: () => queriedDates.slice(),
    getPicks: () =>
      picks.map((p) => ({
        ...p,
        candidateIds: p.candidateIds.slice(),
        candidates: p.candidates.map((c) => ({ ...c })),
      })),
    getLastPick: () => (lastPick ? { ...lastPick, candidateIds: lastPick.candidateIds.slice() } : null),
  };
}
