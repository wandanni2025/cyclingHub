/**
 * Deterministic continuous-window Critical Power (CP) calculator.
 * Faithfully implements cycling-coach-icu/references/power-analysis.md & scripts/cp_windows.py:
 * - Strictly requires near-1Hz continuous coverage (gap <= 2s).
 * - Never stitches power across pauses/gaps.
 * - Never reports a duration longer than a contiguous power segment.
 */

export const DEFAULT_CP_DURATIONS = [
  1, 5, 15, 30, 60, 120, 180, 300, 480, 720, 1200, 1800, 2700, 3600,
] as const;

export interface StreamActivityInput {
  id: string;
  date: string;
  name: string;
  time: number[];
  watts: number[];
}

export interface ContinuousWindowHit {
  durationSec: number;
  watts: number;
  startSec: number;
  endSec: number;
  activityId: string;
  activityDate: string;
  activityName: string;
}

/**
 * Split a time-indexed power stream into contiguous ~1Hz segments where adjacent samples
 * have delta <= 2s, resampled onto integer seconds inside each segment (never bridging gaps > 2s).
 */
function extractContiguous1HzSegments(time: number[], watts: number[]): Array<{ startSec: number; values: number[] }> {
  const n = Math.min(time.length, watts.length);
  if (n < 2) return [];

  const segments: Array<{ startSec: number; values: number[] }> = [];
  let segStartIdx = 0;

  const flush = (from: number, to: number) => {
    if (to - from < 2) return;
    const startSec = Math.ceil(time[from]);
    const endSec = Math.floor(time[to - 1]);
    if (endSec <= startSec) return;

    const map = new Map<number, number>();
    for (let k = from; k < to; k++) {
      const sec = Math.round(time[k]);
      map.set(sec, Math.max(0, Number(watts[k]) || 0));
    }

    // Build strictly 1Hz continuous runs allowing at most 1-second interpolation when delta == 2
    let runStart = startSec;
    let runVals: number[] = [];
    for (let sec = startSec; sec <= endSec; sec++) {
      const direct = map.get(sec);
      if (direct !== undefined) {
        if (runVals.length === 0) runStart = sec;
        runVals.push(direct);
      } else {
        const prev = map.get(sec - 1);
        const next = map.get(sec + 1);
        if (prev !== undefined && next !== undefined) {
          if (runVals.length === 0) runStart = sec;
          runVals.push((prev + next) / 2);
        } else {
          if (runVals.length >= 2) segments.push({ startSec: runStart, values: runVals });
          runVals = [];
        }
      }
    }
    if (runVals.length >= 2) segments.push({ startSec: runStart, values: runVals });
  };

  for (let i = 1; i < n; i++) {
    const dt = time[i] - time[i - 1];
    if (dt > 2 || dt < 0) {
      flush(segStartIdx, i);
      segStartIdx = i;
    }
  }
  flush(segStartIdx, n);
  return segments;
}

/**
 * Find best continuous rolling-average power window of `durationSec` in one activity.
 * Returns null if no contiguous segment covers `durationSec`.
 */
export function bestContinuousWindow(
  time: number[],
  watts: number[],
  durationSec: number,
  options?: { strictWholeStream?: boolean }
): { watts: number; startSec: number; endSec: number } | null {
  if (time.length < 2 || watts.length < 2 || durationSec <= 0) return null;

  if (options?.strictWholeStream) {
    // Exact mirror of cp_windows.py behavior: reject entire stream if any gap > 2s
    for (let i = 1; i < time.length; i++) {
      if (time[i] - time[i - 1] > 2) return null;
    }
  }

  const segments = extractContiguous1HzSegments(time, watts);
  let bestWatts = -1;
  let bestStart = 0;

  for (const seg of segments) {
    if (seg.values.length < durationSec) continue;
    const prefix = new Float64Array(seg.values.length + 1);
    for (let i = 0; i < seg.values.length; i++) {
      prefix[i + 1] = prefix[i] + seg.values[i];
    }
    for (let i = 0; i <= seg.values.length - durationSec; i++) {
      const avg = (prefix[i + durationSec] - prefix[i]) / durationSec;
      if (avg > bestWatts) {
        bestWatts = avg;
        bestStart = seg.startSec + i;
      }
    }
  }

  if (bestWatts < 0) return null;
  return {
    watts: Math.round(bestWatts * 10) / 10,
    startSec: bestStart,
    endSec: bestStart + durationSec,
  };
}

/**
 * Compute full CP curve across an activity set with provenance per duration band.
 */
export function computeCpCurve(
  activities: StreamActivityInput[],
  durations: readonly number[] = DEFAULT_CP_DURATIONS
): Record<string, ContinuousWindowHit | null> {
  const results: Record<string, ContinuousWindowHit | null> = {};
  for (const d of durations) {
    let winner: ContinuousWindowHit | null = null;
    for (const act of activities) {
      const hit = bestContinuousWindow(act.time, act.watts, d);
      if (hit && (!winner || hit.watts > winner.watts)) {
        winner = {
          durationSec: d,
          watts: hit.watts,
          startSec: hit.startSec,
          endSec: hit.endSec,
          activityId: act.id,
          activityDate: act.date,
          activityName: act.name,
        };
      }
    }
    results[String(d)] = winner;
  }
  return results;
}
