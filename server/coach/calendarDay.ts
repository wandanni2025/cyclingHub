/**
 * Single source of truth for "what is on the rider's calendar on date X".
 *
 * Every surface that tells the coach (or the rider) what is planned for a day MUST go through here,
 * so the chat, today-decision card, 14-day calendar prompt and calendar ops never disagree.
 *
 * Rules:
 * - Scheduled workouts (`scheduledWorkouts`) with status !== 'skipped' are on the calendar.
 * - Training-plan days only count when the plan has been applied (`appliedToCalendar === true`).
 *   Un-applied draft plans are NOT on the calendar and must never be presented as such.
 * - A `plan_override` scheduled item on a date suppresses the applied plan day for that date.
 * - Scheduled items take priority over the plan day when both exist.
 */
import type {
  DayType,
  PlanDayItem,
  ScheduledWorkoutItem,
  TrainingPlan,
  Workout,
} from '../../src/types.ts';

type PlanLike = Pick<TrainingPlan, 'appliedToCalendar' | 'days'> | null | undefined;

export function isPlanAppliedToCalendar(activePlan: PlanLike): activePlan is Pick<TrainingPlan, 'appliedToCalendar' | 'days'> {
  return Boolean(activePlan && activePlan.appliedToCalendar === true && Array.isArray(activePlan.days));
}

/** Non-skipped scheduled items on `date`, in stored order. */
export function getActiveScheduledOnDate(
  scheduledWorkouts: ScheduledWorkoutItem[] | null | undefined,
  date: string
): ScheduledWorkoutItem[] {
  return (scheduledWorkouts || []).filter((s) => s && s.date === date && s.status !== 'skipped');
}

/**
 * Applied plan day on `date` (any dayType, including rest), or null when the plan is a draft,
 * has no entry for the date, or the date is overridden by a `plan_override` scheduled item.
 */
export function getAppliedPlanDayOnDate(
  activePlan: PlanLike,
  date: string,
  scheduledWorkouts?: ScheduledWorkoutItem[] | null
): PlanDayItem | null {
  if (!isPlanAppliedToCalendar(activePlan)) return null;
  // Both active replacements AND `status: 'skipped'` clear tombstones with source === 'plan_override'
  // suppress the underlying applied plan day so cleared dates truly disappear from the calendar.
  const overridden = (scheduledWorkouts || []).some(
    (s) => s && s.date === date && s.source === 'plan_override'
  );
  if (overridden) return null;
  return activePlan.days.find((d) => d && d.date === date) || null;
}

/** All applied, non-rest plan days that carry a workout (for range scans). */
export function listAppliedPlanWorkoutDays(activePlan: PlanLike): PlanDayItem[] {
  if (!isPlanAppliedToCalendar(activePlan)) return [];
  return activePlan.days.filter((d) => d && d.dayType !== 'rest' && Boolean(d.workout));
}

export interface CalendarDayPlan {
  date: string;
  /** First non-skipped scheduled item (takes priority). */
  scheduled: ScheduledWorkoutItem | null;
  /** All non-skipped scheduled items on the date. */
  scheduledAll: ScheduledWorkoutItem[];
  /** Applied plan day (may be a rest day); null for drafts / overridden dates. */
  planDay: PlanDayItem | null;
  /** Applied plan marks the day as rest and nothing is scheduled. */
  isRestDay: boolean;
  /** Title of the planned session (null when nothing to ride, incl. rest days). */
  title: string | null;
  /** Raw (un-hydrated) workout of the planned session. */
  workout: Workout | null;
  /** Scheduled notes, else plan coach note. */
  notes: string | null;
  /** Plan purpose (only from plan day). */
  purpose: string | null;
  dayType: DayType | null;
  /** Something to ride is on the calendar. */
  hasPlannedWorkout: boolean;
}

export function resolveCalendarDay(params: {
  date: string;
  scheduledWorkouts?: ScheduledWorkoutItem[] | null;
  activePlan?: PlanLike;
}): CalendarDayPlan {
  const { date, scheduledWorkouts, activePlan } = params;
  const scheduledAll = getActiveScheduledOnDate(scheduledWorkouts, date);
  const scheduled = scheduledAll[0] || null;
  const planDay = getAppliedPlanDayOnDate(activePlan, date, scheduledWorkouts);
  const planRide = planDay && planDay.dayType !== 'rest' ? planDay : null;
  const planNote = (planRide as (PlanDayItem & { coachNote?: string }) | null)?.coachNote || null;

  const title =
    scheduled?.title || planRide?.title || scheduled?.workout?.name || planRide?.workout?.name || null;
  const workout = scheduled?.workout || planRide?.workout || null;

  const clearedByOverride =
    !scheduled &&
    (scheduledWorkouts || []).some(
      (s) => s && s.date === date && s.source === 'plan_override' && s.status === 'skipped'
    );

  return {
    date,
    scheduled,
    scheduledAll,
    planDay,
    isRestDay: !scheduled && (planDay?.dayType === 'rest' || clearedByOverride),
    title,
    workout,
    notes: scheduled?.notes || planNote || null,
    purpose: planRide?.purpose || null,
    dayType: planRide?.dayType || null,
    hasPlannedWorkout: Boolean(scheduled || planRide),
  };
}
