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
  CrossSportActivityRecord,
  ScheduledWorkoutItem,
  StrengthActivityRecord,
  TrainingPlan,
  WellnessSnapshot,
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
import {
  computeWeeklyTrainingBudget,
  toWeeklyBudgetToolSummary,
  type WeeklyTrainingBudget,
} from '../brain/weeklyBudget.ts';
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
      'Read what is actually on the rider’s training calendar for ONE date (any date, past or future, YYYY-MM-DD): scheduled session title/workout/duration, rest-day flag, two-tier intensity eligibility (`ALLOW` / `SOFT_CAUTION` / `HARD_VETO` + recovery reason & caution guidance), current Mon–Sun `weeklyBudget` (TSS progress, quality quota, open days, long-ride anchor), and observed habitual ride duration when sufficient history exists. Call this before answering anything about what is planned on a day, or before scheduling.',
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
      'Read the rider’s calendar + two-tier recovery eligibility (`ALLOW` / `SOFT_CAUTION` / `HARD_VETO`) for a range of consecutive days, plus the current Mon–Sun `weeklyBudget` (TSS progress, quality quota, long-ride anchor, and rebalance hint).',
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
        targetPctFtp: {
          type: 'number',
          description:
            'Optional target intensity as %FTP (e.g. 52–56 for active recovery spin, 65–68 for standard Z2 aerobic endurance, 88 for sweet spot). When omitted, endurance defaults to ~66% FTP instead of ultra-slow ~51% spins.',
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
      'Compile and write a structured workout onto the rider’s training calendar for a specific date — ONLY when the rider explicitly asked you to arrange, move, adjust, or build that session. Pass structured main sets in `sets` (or `sets: []` + `basePctFtp` for pure aerobic/recovery spins) to get an immediate deterministic `compiledReceipt` with exact %FTP, Watts, rest durations, and timeline; your reply MUST match `compiledReceipt` 100%. Enforces two-tier risk control: refuses high-intensity on `HARD_VETO` days (48h back-to-back, 3d block cap, injury/DOMS/glycogen/sleep<4.5h) with exact `recentLoad3d`; ALLOWS high-intensity on `SOFT_CAUTION` days (moderate negative TSB / veteran accumulation with normal HRV & sleep) and returns `eligibilityTier: "SOFT_CAUTION"` plus `softCautionGuidance` (extended warmup, 3–5% FTP / -1 rep option, >5% drop Bailout Rule) that your reply MUST relay.',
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

export const TOOL_BUILD_CUSTOM_WORKOUT_PREVIEW: StepFunToolDef = {
  type: 'function',
  function: {
    name: 'build_custom_workout_preview',
    description:
      'Compile a structured custom workout into an interactive Workout Preview Card (power bar chart, exact blocks, ZWO/ICU export, 1-click Add to Calendar) WITHOUT mutating the calendar yet. ALWAYS call this whenever the rider asks you to design/compose/build a custom workout (e.g. "帮我编一节 90 分钟甜区 3×15 分钟的课") without specifying a date, OR when the requested date is blocked by a recovery conflict (HARD_VETO) so you cannot schedule it directly yet. NEVER just describe a custom workout in plain text without calling this tool!',
    parameters: {
      type: 'object',
      properties: {
        focus: {
          type: 'string',
          enum: ['recovery', 'endurance', 'tempo', 'sweetspot', 'threshold', 'vo2max', 'anaerobic', 'sprint'],
          description: 'Primary session focus.',
        },
        durationMin: { type: 'number', description: 'Total workout duration in minutes (25–360).' },
        title: { type: 'string', description: 'Clear session title (<=80 chars) preserving any set formulas, e.g. "甜区 3×15m · 90m".' },
        note: { type: 'string', description: 'Optional short coach note (<=12 words).' },
        suggestedDate: {
          type: 'string',
          description: 'Optional recommended YYYY-MM-DD for the 1-click Add to Calendar button on the card.',
        },
        basePctFtp: {
          type: 'number',
          description: 'Target %FTP for pure aerobic/recovery rides (when `sets` is empty) or Z2 aerobic base segments.',
        },
        warmupMin: { type: 'number', description: 'Optional warmup duration in minutes (3–25).' },
        cooldownMin: { type: 'number', description: 'Optional cooldown duration in minutes (3–20).' },
        sets: (TOOL_SCHEDULE_WORKOUT.function.parameters.properties as Record<string, unknown>).sets,
      },
      required: ['focus', 'durationMin'],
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
  TOOL_BUILD_CUSTOM_WORKOUT_PREVIEW,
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
  approxWatts?: number | null;
  pureAerobic: boolean;
}

export interface CalendarToolPickRecord {
  date: string;
  focus: string;
  targetDurationMin: number;
  candidateIds: string[];
  candidates: CalendarToolPickCandidate[];
}

export interface CalendarBuiltPreviewRecord {
  workout: Workout;
  targetDate: string | null;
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
  /** Compiled custom workout preview cards built this turn without mutating calendar. */
  getBuiltPreviews: () => CalendarBuiltPreviewRecord[];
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
  crossSportActivities?: CrossSportActivityRecord[];
  strengthActivities?: StrengthActivityRecord[];
  wellnessRecent?: WellnessSnapshot[];
  blueprint?: PersonalWeekHabitBlueprint | null;
  catalog?: Workout[];
  athleteFtp?: number | null;
  ctl?: number | null;
  tsb?: number | null;
  hardVetoReasons?: string[];
  softCautionReasons?: string[];
  weeklyBudget?: WeeklyTrainingBudget | null;
  /** True when external ride load is omitted for Strava compliance and no non-Strava CTL/TSS exists. */
  loadHistoryUnavailable?: boolean;
  isRestPeriod?: boolean;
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
  const crossSportActivities = params.crossSportActivities || [];
  const strengthActivities = params.strengthActivities || [];
  const wellnessRecent = params.wellnessRecent || [];
  const blueprint = params.blueprint || null;
  const catalog = params.catalog || [];
  const athleteFtp =
    typeof params.athleteFtp === 'number' && Number.isFinite(params.athleteFtp) && params.athleteFtp >= 60
      ? Math.round(params.athleteFtp)
      : null;
  const ctl = typeof params.ctl === 'number' && Number.isFinite(params.ctl) ? params.ctl : null;
  const tsb = typeof params.tsb === 'number' && Number.isFinite(params.tsb) ? params.tsb : null;
  const hardVetoReasons = Array.isArray(params.hardVetoReasons) ? params.hardVetoReasons : [];
  const softCautionReasons = Array.isArray(params.softCautionReasons) ? params.softCautionReasons : [];
  const precomputedWeeklyBudget = params.weeklyBudget || null;
  const loadHistoryUnavailable = Boolean(params.loadHistoryUnavailable);
  const isRestPeriod = Boolean(params.isRestPeriod);
  const allowWrite = params.allowWrite !== false;

  const invocations: CalendarToolInvocation[] = [];
  const proposedOps: LlmCalendarOp[] = [];
  const queriedDates: string[] = [];
  const picks: CalendarToolPickRecord[] = [];
  const builtPreviews: CalendarBuiltPreviewRecord[] = [];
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
      crossSportActivities,
      scheduledWorkouts,
      activePlan,
      blueprint,
      simulatedOverrides: proposedOps.length > 0 ? buildSimulatedOverrides() : undefined,
      ctl,
      tsb,
      wellnessRecent,
      hardVetoReasons,
      softCautionReasons,
    });

  const getCurrentWeeklyBudget = (): WeeklyTrainingBudget => {
    if (precomputedWeeklyBudget && proposedOps.length === 0) {
      return precomputedWeeklyBudget;
    }
    const mergedScheduled: ScheduledWorkoutItem[] = [...scheduledWorkouts];
    if (proposedOps.length > 0) {
      const touched = new Set(proposedOps.map((o) => o.date));
      const kept = mergedScheduled.filter((s) => s && !touched.has(s.date));
      for (let i = 0; i < proposedOps.length; i++) {
        const op = proposedOps[i];
        if (op.action === 'clear') {
          kept.push({
            id: `sim_clear_${i}`,
            date: op.date,
            source: 'plan_override',
            status: 'skipped',
            workoutId: `sim_rest_${op.date}`,
            title: 'Rest',
            workout: {
              id: `sim_rest_${op.date}`,
              name: 'Rest',
              description: '',
              category: 'recovery',
              source: 'CyclingHub Coach',
              sportType: 'bike',
              tags: [],
              author: 'CyclingHub Coach',
              duration_seconds: 0,
              normalized_power_pct: 0.5,
              blocks: [],
              raw_zwo_file: '',
            },
            createdAt: todayYmd,
          });
        } else {
          const w: Workout =
            op.compiledWorkout || {
              id: `sim_sched_${i}`,
              name: op.title || op.focus || 'endurance',
              description: op.note || '',
              category: op.focus || 'endurance',
              source: 'CyclingHub Coach',
              sportType: 'bike',
              tags: op.focus ? [op.focus] : [],
              author: 'CyclingHub Coach',
              duration_seconds: (op.durationMin || 60) * 60,
              normalized_power_pct:
                op.focus && HIGH_INTENSITY_FOCUSES.has(op.focus) ? 0.85 : 0.66,
              blocks: [],
              raw_zwo_file: '',
            };
          kept.push({
            id: `sim_sched_${i}`,
            date: op.date,
            source: 'today_coach',
            status: 'planned',
            workoutId: w.id,
            title: op.title || w.name,
            workout: w,
            createdAt: todayYmd,
          });
        }
      }
      return computeWeeklyTrainingBudget({
        todayYmd,
        activities: recentActivities,
        scheduledWorkouts: kept,
        activePlan,
        strengthActivities,
        blueprint,
        ftp: athleteFtp ?? undefined,
        ctl,
        isRestPeriod,
      });
    }
    return computeWeeklyTrainingBudget({
      todayYmd,
      activities: recentActivities,
      scheduledWorkouts,
      activePlan,
      strengthActivities,
      blueprint,
      ftp: athleteFtp ?? undefined,
      ctl,
      isRestPeriod,
    });
  };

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
    const dayCrossSport = crossSportActivities
      .filter((c) => c && typeof c.date === 'string' && c.date.slice(0, 10) === date)
      .map((c) => ({
        sport: c.sport,
        name: c.name,
        durationMin: c.durationMin,
        ...(c.distanceKm ? { distanceKm: c.distanceKm } : {}),
        tss: c.tss,
        estKcal: c.estKcal,
        isQuality: Boolean(c.isQuality),
      }));
    return {
      date,
      weekday: weekdayLabel(date),
      daysFromToday: diffDays(date, todayYmd),
      onCalendar,
      isRestDay,
      planned,
      ...(dayCrossSport.length > 0 ? { crossSportCompleted: dayCrossSport } : {}),
      allowHighIntensity: elig.allowHighIntensity,
      eligibilityTier: elig.eligibilityTier,
      enforcementLevel: elig.enforcementLevel,
      recoveryReason: elig.reason,
      ...(elig.eligibilityTier === 'SOFT_CAUTION'
        ? {
            cautionNote: isEn ? elig.cautionNoteEn : elig.cautionNoteZh,
            softCautionGuidance: isEn ? elig.softCautionGuidanceEn : elig.softCautionGuidanceZh,
          }
        : {}),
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

  const getWeeklyBudgetPayload = (): Record<string, unknown> => {
    if (loadHistoryUnavailable) {
      return {
        unavailable: true,
        note: isEn
          ? 'External ride load history is omitted in chat; do NOT assume 0 TSS or tell the rider their weekly load is empty — coach from FTP, calendar, and rider feel.'
          : '当前对话未引入第三方同步负荷明细，切勿假设近期 0 TSS 或对车手说“近期负荷是空的/本周进度 0 TSS”；请结合 FTP、日历与车手主观体感评估。',
      };
    }
    return toWeeklyBudgetToolSummary(getCurrentWeeklyBudget(), locale);
  };

  const execute = (name: string, args: Record<string, unknown>): Record<string, unknown> => {
    invocations.push({ name, args });

    if (name === 'get_calendar_day') {
      const date = safeYmd(args.date);
      if (!date) return { ok: false, error: 'date must be YYYY-MM-DD' };
      if (!queriedDates.includes(date)) queriedDates.push(date);
      return {
        ok: true,
        ...describeDay(date),
        weeklyBudget: getWeeklyBudgetPayload(),
      };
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
      return {
        ok: true,
        startDate: start,
        count,
        days,
        weeklyBudget: getWeeklyBudgetPayload(),
      };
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

      const rawTargetPct = Number(args.targetPctFtp);
      const explicitTargetPct =
        Number.isFinite(rawTargetPct) && rawTargetPct > 0
          ? Math.max(45, Math.min(130, Math.round(rawTargetPct <= 1.5 ? rawTargetPct * 100 : rawTargetPct)))
          : null;

      let pool = catalog.filter((w) => w && w.id && (w.duration_seconds || 0) >= 900);
      const pureAerobicEnforced = !elig.allowHighIntensity || wantsRecovery || wantsEndurance;
      if (pureAerobicEnforced) {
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

      // Anchor intensity scoring so standard Z2 endurance picks ~66% FTP (135–145W on 210W FTP)
      // instead of catalog-index-order 51–55% recovery spins, while keeping recovery at ~54%.
      const desiredIfPct: number | null =
        explicitTargetPct !== null
          ? explicitTargetPct
          : wantsRecovery
            ? 54
            : pureAerobicEnforced
              ? elig.recommendRest || isRestPeriod
                ? 60
                : 66
              : focus === 'tempo'
                ? 80
                : focus === 'sweetspot'
                  ? 86
                  : focus === 'threshold'
                    ? 90
                    : focus === 'vo2max'
                      ? 94
                      : null;

      const scored = pool
        .map((w) => {
          const min = Math.round((w.duration_seconds || 0) / 60);
          const durationPenalty = Math.abs(min - targetMin) / Math.max(30, targetMin);
          const wIfPct = Math.round((w.normalized_power_pct || 0) * 100);
          const intensityPenalty =
            desiredIfPct !== null && wIfPct > 0 ? Math.abs(wIfPct - desiredIfPct) / 25 : 0;
          const focusBonus = focus ? scoreForFocus(w, focus) * 0.6 : 0;
          return { w, min, wIfPct, score: durationPenalty + intensityPenalty - focusBonus };
        })
        .sort((a, b) => a.score - b.score)
        .slice(0, 5);

      const candidates: CalendarToolPickCandidate[] = scored.map(({ w, min, wIfPct }) => ({
        id: w.id,
        name: w.name,
        category: w.category || null,
        durationMin: min,
        ifPct: wIfPct,
        ...(athleteFtp && wIfPct > 0 ? { approxWatts: Math.round((athleteFtp * wIfPct) / 100) } : {}),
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
        eligibilityTier: elig.eligibilityTier,
        enforcementLevel: elig.enforcementLevel,
        recoveryReason: elig.reason,
        ...(elig.eligibilityTier === 'SOFT_CAUTION'
          ? {
              cautionNote: isEn ? elig.cautionNoteEn : elig.cautionNoteZh,
              softCautionGuidance: isEn ? elig.softCautionGuidanceEn : elig.softCautionGuidanceZh,
            }
          : {}),
        cardHint: isEn
          ? `Match your reply's duration & watts to the candidate you pick! If your reply names one of these sessions, set recommendedWorkoutId to its id and recommendedTargetDate to "${date}". NEVER attach a 55% FTP card while promising 67% FTP in prose — pick a matching-IF candidate or call schedule_workout with exact basePctFtp when the rider asked to schedule.`
          : `回复里写的时长和瓦数必须与你选中的候选课完全一致！若点名下面某节课，必须把它的 id 填进 recommendedWorkoutId、日期填 "${date}"；严禁嘴上说 67% FTP/140W 却挂一张 55% FTP/115W 的错配卡片——优先挑 ifPct 匹配的候选，若用户已明确要求排课则直接调 schedule_workout 按精确 basePctFtp 编译落盘。`,
        candidates,
      };
    }

    if (name === 'build_custom_workout_preview') {
      const focusRaw = String(args.focus || 'endurance').trim().toLowerCase() as CalendarOpFocus;
      const focus: CalendarOpFocus = (
        ['recovery', 'endurance', 'tempo', 'sweetspot', 'threshold', 'vo2max', 'anaerobic', 'sprint'] as CalendarOpFocus[]
      ).includes(focusRaw)
        ? focusRaw
        : 'endurance';
      const rawMin = Number(args.durationMin);
      const durationMin = Number.isFinite(rawMin)
        ? Math.max(25, Math.min(360, Math.round(rawMin / 5) * 5))
        : 60;
      const title = String(args.title || '').trim().slice(0, 80);
      const note = String(args.note || '').trim().slice(0, 90);
      const suggestedDate = safeYmd(args.suggestedDate) || null;
      const sanitizedSets = Array.isArray(args.sets) ? sanitizeStructuredSets(args.sets, focus) : [];
      const rawBasePct = Number(args.basePctFtp);
      const hasBasePct =
        args.basePctFtp !== undefined &&
        args.basePctFtp !== null &&
        Number.isFinite(rawBasePct) &&
        rawBasePct > 0;
      const rawWarmMin = Number(args.warmupMin);
      const hasWarmMin =
        args.warmupMin !== undefined &&
        args.warmupMin !== null &&
        Number.isFinite(rawWarmMin) &&
        rawWarmMin > 0;
      const rawCoolMin = Number(args.cooldownMin);
      const hasCoolMin =
        args.cooldownMin !== undefined &&
        args.cooldownMin !== null &&
        Number.isFinite(rawCoolMin) &&
        rawCoolMin > 0;

      const structuredSpec: StructuredWorkoutSpec = {
        date: suggestedDate || todayYmd,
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
      builtPreviews.push({ workout: compiled.workout, targetDate: suggestedDate });
      return {
        ok: true,
        workoutId: compiled.workout.id,
        suggestedDate,
        ...compiled.receipt,
        compiledReceipt: compiled.receipt,
        note: isEn
          ? 'Compiled into an interactive Workout Preview Card (calendar untouched). Quote the exact duration, sets, %FTP/Watts, and rests from compiledReceipt in your reply, and set recommendedWorkoutId (or structuredCard option workoutId) to workoutId.'
          : '已编译成可交互课程卡片（未改动日历）。回复正文中的总时长、组数、%FTP/瓦数与组间恢复必须严格对齐 compiledReceipt，并把 workoutId 填入 recommendedWorkoutId（或方案卡 workoutId），前端会自动展示功率波形卡片和一键排入日历按钮。',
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
      const requestsHighIntensity = HIGH_INTENSITY_FOCUSES.has(focus) || setsHaveHighIntensity;
      if (requestsHighIntensity && elig.eligibilityTier === 'HARD_VETO') {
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
          eligibilityTier: 'HARD_VETO',
          enforcementLevel: 'HARD_VETO',
          error: isEn
            ? `High-intensity focus "${focus}" blocked on ${date} (HARD_VETO): recovery window is closed (${elig.reason}, 3-day total ${elig.sum3dTss} TSS / ${elig.sum3dMin}m). Use endurance or recovery, or pick a later date.`
            : `${date} 触发硬拦截（HARD_VETO · ${elig.reason}，近 3 天累计 ${elig.sum3dTss} TSS / ${elig.sum3dMin} 分钟），恢复窗口未打开，不能排 ${focus} 这类强度课。可以改排纯有氧/排酸，或顺延到后续开放日期。`,
          date,
          weekday: weekdayLabel(date),
          allowHighIntensity: false,
          recoveryReason: elig.reason,
          ...(elig.cautionNoteZh || elig.cautionNoteEn
            ? { cautionNote: isEn ? elig.cautionNoteEn : elig.cautionNoteZh }
            : {}),
          sum3dTss: elig.sum3dTss,
          sum3dMin: elig.sum3dMin,
          recentLoad3d,
          suggestedFocus: 'endurance',
          habitDurationMin: habitObs.habitDurationMin,
          habitDurationObserved: habitObs.observed,
        };
      }
      const softCautionPayload =
        requestsHighIntensity && elig.eligibilityTier === 'SOFT_CAUTION'
          ? {
              eligibilityTier: 'SOFT_CAUTION' as const,
              enforcementLevel: 'SOFT_CAUTION' as const,
              recoveryReason: elig.reason,
              cautionNote: isEn ? elig.cautionNoteEn : elig.cautionNoteZh,
              softCautionGuidance: isEn ? elig.softCautionGuidanceEn : elig.softCautionGuidanceZh,
            }
          : {
              eligibilityTier: elig.eligibilityTier,
              enforcementLevel: elig.enforcementLevel,
            };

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
          ...softCautionPayload,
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
          note:
            requestsHighIntensity && elig.eligibilityTier === 'SOFT_CAUTION'
              ? isEn
                ? 'Compiled deterministically and queued under SOFT_CAUTION — quote exact compiledReceipt numbers AND relay cautionNote + softCautionGuidance (extended warmup, optional 3–5% FTP / -1 rep step-down, >5% watt drop Bailout Rule) in your reply.'
                : '已确定性编译并按 SOFT_CAUTION（软警示放行）排入日历 —— 回复必须严格照 compiledReceipt 报准数字，同时清楚交代 cautionNote 与 softCautionGuidance（延长热身、可降 3–5% FTP 或少做 1 组、掉瓦 >5% 转 Z2 止损红线）。'
              : isEn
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
        ...softCautionPayload,
        proposedOp: op,
        date,
        weekday: weekdayLabel(date),
        note:
          requestsHighIntensity && elig.eligibilityTier === 'SOFT_CAUTION'
            ? isEn
              ? 'Queued for the calendar under SOFT_CAUTION — relay cautionNote and softCautionGuidance (extended warmup, step-down option, Bailout Rule) in your reply.'
              : '已按 SOFT_CAUTION（软警示放行）排入日历 —— 请在回复中交代延长热身、降档预案与场中止损红线。'
            : isEn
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
    getBuiltPreviews: () => builtPreviews.map((p) => ({ workout: p.workout, targetDate: p.targetDate })),
  };
}
