/**
 * Native Intervals.icu workout_doc builder & post-write verification.
 * Faithfully enforces cycling-coach-icu/references/intervals-sync.md:
 * - Always emit native workout_doc steps with power.units = "%ftp" (never .erg absolute watts).
 * - Preserve ramp, cadence, and nested reps so downstream Zwift/Garmin/COROS/Wahoo devices
 *   apply their own FTP cleanly without wattage drift.
 */
import type { Workout, WorkoutBlock } from '../../src/types.ts';

export interface IcuPowerTarget {
  value?: number;
  start?: number;
  end?: number;
  units: '%ftp';
}

export interface IcuCadenceTarget {
  value?: number;
  start?: number;
  end?: number;
  units: 'cadence';
}

export interface IcuWorkoutStep {
  duration?: number;
  ramp?: boolean;
  freeride?: boolean;
  power?: IcuPowerTarget;
  cadence?: IcuCadenceTarget;
  text?: string;
  reps?: number;
  steps?: IcuWorkoutStep[];
}

export interface IcuWorkoutEventPayload {
  category: 'WORKOUT';
  start_date_local: string;
  type: 'Ride';
  name: string;
  description: string;
  moving_time: number;
  workout_doc: {
    description: string;
    duration: number;
    steps: IcuWorkoutStep[];
  };
}

function blockToIcuStep(block: WorkoutBlock): IcuWorkoutStep | null {
  const duration = Math.round(Number(block.duration) || 0);
  if (duration <= 0) return null;

  if (block.type === 'FreeRide') {
    return { duration, freeride: true, text: 'FreeRide' };
  }

  const pLow = block.powerLow ?? block.power ?? 0.55;
  const pHigh = block.powerHigh ?? block.power ?? pLow;
  const pctLow = Math.max(25, Math.min(250, Math.round(pLow * 100)));
  const pctHigh = Math.max(25, Math.min(250, Math.round(pHigh * 100)));
  const isRamp = Math.abs(pctHigh - pctLow) >= 2;

  const step: IcuWorkoutStep = { duration };
  if (isRamp) {
    step.ramp = true;
    step.power = { start: pctLow, end: pctHigh, units: '%ftp' };
    step.text = `${pctLow}%-${pctHigh}% FTP`;
  } else {
    step.power = { value: pctLow, units: '%ftp' };
    step.text = `${pctLow}% FTP`;
  }

  if (block.cadenceLow && block.cadenceHigh && block.cadenceLow !== block.cadenceHigh) {
    step.cadence = { start: Math.round(block.cadenceLow), end: Math.round(block.cadenceHigh), units: 'cadence' };
  } else if (block.cadence && block.cadence > 0) {
    step.cadence = { value: Math.round(block.cadence), units: 'cadence' };
  }

  return step;
}

function stepSignature(step: IcuWorkoutStep): string {
  return JSON.stringify({
    d: step.duration,
    r: step.ramp,
    f: step.freeride,
    p: step.power,
    c: step.cadence,
  });
}

/**
 * Compress consecutive repeating 2-step or 3-step patterns (common in flattened .zwo files)
 * into clean nested `{ reps, steps }` blocks for Intervals.icu / Zwift display.
 */
function compressRepeatingPatterns(steps: IcuWorkoutStep[]): IcuWorkoutStep[] {
  const out: IcuWorkoutStep[] = [];
  let i = 0;
  while (i < steps.length) {
    if (steps[i].reps) {
      out.push(steps[i]);
      i++;
      continue;
    }
    let matched = false;
    for (const patLen of [2, 3]) {
      if (i + patLen * 2 > steps.length) continue;
      const motif = steps.slice(i, i + patLen);
      if (motif.some((s) => s.reps)) continue;
      const sig = motif.map(stepSignature).join('|');
      let reps = 1;
      while (i + (reps + 1) * patLen <= steps.length) {
        const nextSlice = steps.slice(i + reps * patLen, i + (reps + 1) * patLen);
        if (nextSlice.some((s) => s.reps)) break;
        if (nextSlice.map(stepSignature).join('|') === sig) {
          reps++;
        } else {
          break;
        }
      }
      if (reps >= 2) {
        out.push({ reps, steps: motif });
        i += reps * patLen;
        matched = true;
        break;
      }
    }
    if (!matched) {
      out.push(steps[i]);
      i++;
    }
  }
  return out;
}

export function sumIcuStepsDuration(steps: IcuWorkoutStep[]): number {
  let total = 0;
  for (const s of steps) {
    if (s.reps && s.steps) {
      total += s.reps * sumIcuStepsDuration(s.steps);
    } else {
      total += s.duration || 0;
    }
  }
  return total;
}

/**
 * Build native Intervals.icu WORKOUT event payload using %ftp steps & nested reps.
 */
export function buildIcuWorkoutPayload(workout: Workout, dateYmd: string): IcuWorkoutEventPayload {
  const rawSteps: IcuWorkoutStep[] = [];
  const blocks = workout.blocks || [];
  let i = 0;

  while (i < blocks.length) {
    const b = blocks[i];
    if (b.groupId) {
      const gid = b.groupId;
      const reps = b.repeat && b.repeat > 1 ? Math.round(b.repeat) : 1;
      const groupSteps: IcuWorkoutStep[] = [];
      while (i < blocks.length && blocks[i].groupId === gid) {
        const s = blockToIcuStep(blocks[i]);
        if (s) groupSteps.push(s);
        i++;
      }
      if (groupSteps.length > 0) {
        if (reps > 1) rawSteps.push({ reps, steps: groupSteps });
        else rawSteps.push(...groupSteps);
      }
    } else if (b.repeat && b.repeat > 1) {
      const s = blockToIcuStep(b);
      if (s) rawSteps.push({ reps: Math.round(b.repeat), steps: [s] });
      i++;
    } else {
      const s = blockToIcuStep(b);
      if (s) rawSteps.push(s);
      i++;
    }
  }

  const steps = compressRepeatingPatterns(rawSteps);
  const totalSec = sumIcuStepsDuration(steps);
  const desc = (workout.description || `${workout.name} · CyclingHub 原生 %FTP 结构化课表`).trim();

  return {
    category: 'WORKOUT',
    start_date_local: `${dateYmd}T00:00:00`,
    type: 'Ride',
    name: workout.name,
    description: desc,
    moving_time: totalSec,
    workout_doc: {
      description: desc,
      duration: totalSec,
      steps,
    },
  };
}

export interface IcuReadbackVerification {
  ok: boolean;
  eventCountOnDate: number;
  movingTimeMatches: boolean;
  allStepsUsePctFtp: boolean;
  zoneTimesPopulated: boolean;
  warnings: string[];
}

function checkAllStepsPctFtp(steps: any[]): boolean {
  for (const s of steps || []) {
    if (Array.isArray(s.steps)) {
      if (!checkAllStepsPctFtp(s.steps)) return false;
    } else if (s.power && s.power.units !== '%ftp') {
      return false;
    }
  }
  return true;
}

/**
 * Post-write verification against focused GET /events response.
 * Mirrors intervals-sync.md step 5 & 6 (never claims visual graph rendered without zoneTimes).
 */
export function verifyIcuWorkoutReadback(
  eventsOnDate: any[],
  expectedName: string,
  expectedDurationSec: number
): IcuReadbackVerification {
  const workouts = (eventsOnDate || []).filter((e) => e.category === 'WORKOUT');
  const target = workouts.find((e) => e.name === expectedName) || workouts[0];
  const warnings: string[] = [];

  if (!target) {
    return {
      ok: false,
      eventCountOnDate: workouts.length,
      movingTimeMatches: false,
      allStepsUsePctFtp: false,
      zoneTimesPopulated: false,
      warnings: ['回读未在目标日期找到对应的 WORKOUT 事件'],
    };
  }

  if (workouts.length > 1) {
    warnings.push(`该日期存在 ${workouts.length} 条 WORKOUT，请检查是否有重复竞争课表`);
  }

  const actualTime = Number(target.moving_time ?? target.workout_doc?.duration ?? 0);
  const movingTimeMatches = Math.abs(actualTime - expectedDurationSec) <= 10;
  if (!movingTimeMatches) {
    warnings.push(`时长偏差：预期 ${expectedDurationSec}s，回读 ${actualTime}s`);
  }

  const steps = target.workout_doc?.steps || [];
  const allStepsUsePctFtp = steps.length > 0 && checkAllStepsPctFtp(steps);
  if (!allStepsUsePctFtp) {
    warnings.push('回读 steps 未完整保留 %ftp 单位，请检查 Intervals.icu 解析状态');
  }

  const zoneTimesPopulated = Array.isArray(target.workout_doc?.zoneTimes) && target.workout_doc.zoneTimes.length > 0;
  if (!zoneTimesPopulated) {
    warnings.push('已写入原生 workout_doc，但服务端 zoneTimes 尚未返回——请在 Intervals.icu 页面刷新确认功率图渲染');
  }

  return {
    ok: movingTimeMatches && allStepsUsePctFtp,
    eventCountOnDate: workouts.length,
    movingTimeMatches,
    allStepsUsePctFtp,
    zoneTimesPopulated,
    warnings,
  };
}
