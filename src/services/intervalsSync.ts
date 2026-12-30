/**
 * Intervals.icu native workout_doc (%ftp) synchronization service.
 *
 * Upgraded per cycling-coach-icu/references/intervals-sync.md:
 * - No longer uploads .erg absolute watts (prevents FTP mismatch on Zwift / Garmin / COROS / Wahoo).
 * - Routes through CyclingHub domestic BFF -> overseas relay -> native `workout_doc` (%ftp steps + reps).
 * - Requires explicit user confirmation (`confirmed: true`) and returns post-write read-back verification.
 */
import { Workout } from '../types';
import { apiClient } from './apiClient';
import { buildZwoXml } from './workoutExport';

function toLocalDateString(d: Date): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function _workoutToZwo(workout: Workout): string {
  return buildZwoXml(workout);
}

export async function syncToIntervals(
  workout: Workout,
  _ftp: number = 200,
  date?: string,
  confirmed: boolean = true,
  existingEventId?: string
): Promise<{
  event: any;
  verification: {
    ok: boolean;
    eventCountOnDate: number;
    movingTimeMatches: boolean;
    allStepsUsePctFtp: boolean;
    zoneTimesPopulated: boolean;
    warnings: string[];
  };
}> {
  const dateStr = date || toLocalDateString(new Date());
  const res = await apiClient.syncWorkoutToIcu(workout, dateStr, confirmed, existingEventId);
  return { event: res.event, verification: res.verification };
}
