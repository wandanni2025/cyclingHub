import { findBestActivityMatchForWorkout } from './workoutCompletionMatch';
import type {
  ActivityRecord,
  DayType,
  PlanDayItem,
  TrainingPlan,
} from '../types';

export type BlockSessionStatus = 'pending' | 'needs_feel' | 'checked_in' | 'locked';

export interface BlockSessionNode {
  date: string;
  weekIndex: number;
  weekday: number;
  dayType: DayType;
  title: string;
  durationMin: number;
  status: BlockSessionStatus;
  lockedForFree: boolean;
  hasRide: boolean;
  hasFeel: boolean;
  matchedActivity: ActivityRecord | null;
}

export interface BlockCheckinProgress {
  planId: string;
  goalMode: 'improvement' | 'race' | 'weekly_free';
  totalWeeks: number;
  currentWeekIndex: number;
  daysUntilAnchor: number | null;
  currentWeekSessions: BlockSessionNode[];
  allSessions: BlockSessionNode[];
  checkedInInWeek: number;
  riddenInWeek: number;
  totalInWeek: number;
  checkedInTotal: number;
  riddenTotal: number;
  totalSessions: number;
  week1CheckedInCount: number;
  week1RiddenCount: number;
  hasLockedWeeks: boolean;
  showUnlockProCta: boolean;
  pendingFeelActivity: {
    activity: ActivityRecord;
    isYesterday: boolean;
    matchesPlannedDay: boolean;
  } | null;
  todayCheckedInActivity: ActivityRecord | null;
}

function parseYmdUtcMs(ymd: string): number {
  const [y, m, d] = ymd.split('-').map(Number);
  return Date.UTC(y || 2026, (m || 1) - 1, d || 1);
}

function addDaysYmd(ymd: string, delta: number): string {
  const dt = new Date(parseYmdUtcMs(ymd));
  dt.setUTCDate(dt.getUTCDate() + delta);
  return dt.toISOString().slice(0, 10);
}

function diffDaysYmd(fromYmd: string, toYmd: string): number {
  return Math.round((parseYmdUtcMs(toYmd) - parseYmdUtcMs(fromYmd)) / 86400_000);
}

export function hasActivityFeelRecorded(act: ActivityRecord | null | undefined): boolean {
  if (!act) return false;
  if (act.subjectiveFeel === 'fresh' || act.subjectiveFeel === 'normal' || act.subjectiveFeel === 'heavy') {
    return true;
  }
  if (typeof act.rpe === 'number' && Number.isFinite(act.rpe) && act.rpe > 0) return true;
  if (typeof act.feel === 'number' && Number.isFinite(act.feel) && act.feel > 0) return true;
  return false;
}

function sortLatestFirst(acts: ActivityRecord[]): ActivityRecord[] {
  return [...acts].sort((a, b) => {
    const dc = (b.date || '').localeCompare(a.date || '');
    if (dc !== 0) return dc;
    return (b.startEpochSec || 0) - (a.startEpochSec || 0);
  });
}

function pickCurrentWeekIndex(days: PlanDayItem[], todayYmd: string, totalWeeks: number): number {
  if (days.length === 0) return 1;
  const sorted = [...days].sort((a, b) => a.date.localeCompare(b.date));
  const exact = sorted.find((d) => d.date === todayYmd);
  if (exact) return exact.weekIndex;
  if (todayYmd < sorted[0].date) return sorted[0].weekIndex || 1;
  const last = sorted[sorted.length - 1];
  if (todayYmd > last.date) return last.weekIndex || totalWeeks || 1;
  const next = sorted.find((d) => d.date > todayYmd);
  return next ? next.weekIndex : totalWeeks || 1;
}

export function computeBlockCheckinProgress(params: {
  activePlan: TrainingPlan;
  activities: ActivityRecord[];
  ftp: number;
  todayYmd: string;
  isPro: boolean;
  /** Current client wall-clock ms (optional; used for strict 24h fallback check on yesterday's ride). */
  nowMs?: number;
}): BlockCheckinProgress {
  const { activePlan, activities, ftp, todayYmd, isPro, nowMs } = params;
  const days = Array.isArray(activePlan.days) ? activePlan.days : [];
  const totalWeeks = Math.max(1, activePlan.totalWeeks || 1);
  const goalMode: 'improvement' | 'race' | 'weekly_free' =
    activePlan.input?.goalMode === 'improvement'
      ? 'improvement'
      : activePlan.input?.goalMode === 'weekly_free' || totalWeeks === 1
        ? 'weekly_free'
        : 'race';

  const currentWeekIndex = pickCurrentWeekIndex(days, todayYmd, totalWeeks);
  const anchorDate = activePlan.input?.raceDate;
  const daysUntilAnchor =
    anchorDate && /^\d{4}-\d{2}-\d{2}$/.test(anchorDate) ? diffDaysYmd(todayYmd, anchorDate) : null;

  const actsByDate = new Map<string, ActivityRecord[]>();
  for (const a of activities || []) {
    if (!a || !a.date) continue;
    const arr = actsByDate.get(a.date) || [];
    arr.push(a);
    actsByDate.set(a.date, arr);
  }

  const allSessions: BlockSessionNode[] = [];
  const matchedTodayPlannedIds = new Set<string>();
  const matchedYesterdayPlannedIds = new Set<string>();
  const yesterdayYmd = addDaysYmd(todayYmd, -1);

  const nonRestDays = days
    .filter((d) => d.dayType !== 'rest')
    .sort((a, b) => a.date.localeCompare(b.date));

  for (const d of nonRestDays) {
    const dayActs = actsByDate.get(d.date) || [];
    const matched =
      dayActs.length > 0
        ? findBestActivityMatchForWorkout({
            title: d.title,
            workout: d.workout,
            dayActivities: dayActs,
            ftp,
            allowZeroDurationFallback: true,
          })
        : null;

    if (matched && d.date === todayYmd) matchedTodayPlannedIds.add(matched.id);
    if (matched && d.date === yesterdayYmd) matchedYesterdayPlannedIds.add(matched.id);

    const lockedForFree = !isPro && d.weekIndex > 1;
    const hasRide = Boolean(matched);
    const hasFeel = hasActivityFeelRecorded(matched);

    let status: BlockSessionStatus = 'pending';
    if (lockedForFree) {
      status = 'locked';
    } else if (hasRide && hasFeel) {
      status = 'checked_in';
    } else if (hasRide) {
      status = 'needs_feel';
    }

    const durationMin = d.workout?.duration_seconds
      ? Math.max(15, Math.round(d.workout.duration_seconds / 60))
      : d.dayType === 'long'
        ? 120
        : d.dayType === 'quality'
          ? 60
          : 45;

    allSessions.push({
      date: d.date,
      weekIndex: d.weekIndex,
      weekday: d.weekday,
      dayType: d.dayType,
      title: d.title,
      durationMin,
      status,
      lockedForFree,
      hasRide,
      hasFeel,
      matchedActivity: matched,
    });
  }

  const currentWeekSessions = allSessions.filter((s) => s.weekIndex === currentWeekIndex);
  const week1Sessions = allSessions.filter((s) => s.weekIndex === 1);

  const checkedInInWeek = currentWeekSessions.filter((s) => s.status === 'checked_in').length;
  const riddenInWeek = currentWeekSessions.filter(
    (s) => s.status === 'checked_in' || s.status === 'needs_feel'
  ).length;
  const totalInWeek = currentWeekSessions.length;

  const checkedInTotal = allSessions.filter((s) => s.status === 'checked_in').length;
  const riddenTotal = allSessions.filter(
    (s) => s.status === 'checked_in' || s.status === 'needs_feel'
  ).length;
  const totalSessions = allSessions.length;

  const week1CheckedInCount = week1Sessions.filter((s) => s.status === 'checked_in').length;
  const week1RiddenCount = week1Sessions.filter(
    (s) => s.status === 'checked_in' || s.status === 'needs_feel'
  ).length;

  const hasLockedWeeks = !isPro && totalWeeks > 1;
  const showUnlockProCta =
    hasLockedWeeks && (week1CheckedInCount >= 2 || week1RiddenCount >= 2 || currentWeekIndex > 1);

  // Pick 3-second inline check-in ride (today first, else yesterday within 24h)
  const todayActs = sortLatestFirst((actsByDate.get(todayYmd) || []).filter((a) => (a.movingSec || 0) > 0));
  const yesterdayActs = sortLatestFirst(
    (actsByDate.get(yesterdayYmd) || []).filter((a) => {
      if ((a.movingSec || 0) <= 0) return false;
      if (nowMs !== undefined && typeof a.startEpochSec === 'number' && a.startEpochSec > 0) {
        return nowMs - a.startEpochSec * 1000 <= 36 * 3600_000;
      }
      return true;
    })
  );

  const todayMatchedUnrated = todayActs.find(
    (a) => matchedTodayPlannedIds.has(a.id) && !hasActivityFeelRecorded(a)
  );
  const todayAnyUnrated = todayActs.find((a) => !hasActivityFeelRecorded(a));
  const yesterdayMatchedUnrated = yesterdayActs.find(
    (a) => matchedYesterdayPlannedIds.has(a.id) && !hasActivityFeelRecorded(a)
  );
  const yesterdayAnyUnrated = yesterdayActs.find((a) => !hasActivityFeelRecorded(a));

  let pendingFeelActivity: BlockCheckinProgress['pendingFeelActivity'] = null;
  if (todayMatchedUnrated) {
    pendingFeelActivity = {
      activity: todayMatchedUnrated,
      isYesterday: false,
      matchesPlannedDay: true,
    };
  } else if (todayAnyUnrated) {
    pendingFeelActivity = {
      activity: todayAnyUnrated,
      isYesterday: false,
      matchesPlannedDay: false,
    };
  } else if (yesterdayMatchedUnrated) {
    pendingFeelActivity = {
      activity: yesterdayMatchedUnrated,
      isYesterday: true,
      matchesPlannedDay: true,
    };
  } else if (yesterdayAnyUnrated) {
    pendingFeelActivity = {
      activity: yesterdayAnyUnrated,
      isYesterday: true,
      matchesPlannedDay: false,
    };
  }

  const todayCheckedInActivity = todayActs.find((a) => hasActivityFeelRecorded(a)) || null;

  return {
    planId: activePlan.id,
    goalMode,
    totalWeeks,
    currentWeekIndex,
    daysUntilAnchor,
    currentWeekSessions,
    allSessions,
    checkedInInWeek,
    riddenInWeek,
    totalInWeek,
    checkedInTotal,
    riddenTotal,
    totalSessions,
    week1CheckedInCount,
    week1RiddenCount,
    hasLockedWeeks,
    showUnlockProCta,
    pendingFeelActivity,
    todayCheckedInActivity,
  };
}
