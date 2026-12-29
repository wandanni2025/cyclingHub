/**
 * Native Intervals.icu workout_doc (%ftp) + Block-by-Block DSL builder & post-write verification.
 * Faithfully mirrors cycling-coach-icu/references/intervals-sync.md & mvilanova/intervals-mcp-server:
 * - Emits BOTH native `workout_doc` JSON steps (power.units = "%ftp", never .erg absolute watts)
 *   AND the exact Intervals.icu block-by-block text DSL inside `event.description` (`Warmup`,
 *   `3x`, `- 15m 95% ftp 85rpm`, `ramp 50%-70% ftp`, `Cooldown`), which Intervals.icu parses into
 *   full visual charts, `zoneTimes`, and structured `%FTP` blocks synced onward to Zwift/Garmin/COROS/Wahoo.
 */
import { expandBlocks, getBlockPower, type Workout, type WorkoutBlock } from '../../src/types.ts';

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
  warmup?: boolean;
  cooldown?: boolean;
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
  if (block.type === 'Warmup') step.warmup = true;
  if (block.type === 'Cooldown') step.cooldown = true;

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
      if (motif.some((s) => s.reps || s.warmup || s.cooldown)) continue;
      const sig = motif.map(stepSignature).join('|');
      let reps = 1;
      while (i + (reps + 1) * patLen <= steps.length) {
        const nextSlice = steps.slice(i + reps * patLen, i + (reps + 1) * patLen);
        if (nextSlice.some((s) => s.reps || s.warmup || s.cooldown)) break;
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

function formatIcuDuration(sec: number): string {
  let rem = Math.max(1, Math.round(sec));
  let out = '';
  if (rem >= 3600) {
    out += `${Math.floor(rem / 3600)}h`;
    rem %= 3600;
  }
  if (rem >= 60) {
    out += `${Math.floor(rem / 60)}m`;
    rem %= 60;
  }
  if (rem > 0) {
    out += `${rem}s`;
  }
  return out;
}

function formatPowerDsl(p?: IcuPowerTarget): string {
  if (!p) return '';
  if (p.start !== undefined && p.end !== undefined) {
    return `${Math.round(p.start)}%-${Math.round(p.end)}% ftp`;
  }
  if (p.value !== undefined) {
    return `${Math.round(p.value)}% ftp`;
  }
  return '';
}

function formatCadenceDsl(c?: IcuCadenceTarget): string {
  if (!c) return '';
  if (c.start !== undefined && c.end !== undefined) {
    return `${Math.round(c.start)}-${Math.round(c.end)}rpm`;
  }
  if (c.value !== undefined) {
    return `${Math.round(c.value)}rpm`;
  }
  return '';
}

function formatStepLine(step: IcuWorkoutStep): string {
  const parts: string[] = ['-'];
  if (step.duration) parts.push(formatIcuDuration(step.duration));
  if (step.freeride) {
    parts.push('freeride');
  } else {
    if (step.ramp) parts.push('ramp');
    const pStr = formatPowerDsl(step.power);
    if (pStr) parts.push(pStr);
  }
  const cStr = formatCadenceDsl(step.cadence);
  if (cStr) parts.push(cStr);
  return parts.join(' ');
}

/**
 * Serialize structured steps into Intervals.icu's native block-by-block workout DSL
 * (identical to `intervals-mcp-server` WorkoutDoc.__str__), ensuring Intervals.icu parses
 * visual power charts, zoneTimes, and structured Zwift/Garmin/COROS/Wahoo workout blocks.
 */
export function renderIcuWorkoutDescriptionDsl(intro: string, steps: IcuWorkoutStep[]): string {
  const sections: string[] = [];
  if (intro.trim()) {
    sections.push(intro.trim());
  }

  let currentGroup: string[] = [];
  const flushGroup = () => {
    if (currentGroup.length > 0) {
      sections.push(currentGroup.join('\n'));
      currentGroup = [];
    }
  };

  for (const step of steps) {
    if (step.reps && step.steps && step.steps.length > 0) {
      flushGroup();
      const lines = [`${step.reps}x`, ...step.steps.map((sub) => formatStepLine(sub))];
      sections.push(lines.join('\n'));
    } else if (step.warmup) {
      flushGroup();
      sections.push(`Warmup\n${formatStepLine(step)}`);
    } else if (step.cooldown) {
      flushGroup();
      sections.push(`Cooldown\n${formatStepLine(step)}`);
    } else {
      currentGroup.push(formatStepLine(step));
    }
  }
  flushGroup();

  return sections.join('\n\n');
}

/**
 * Build native Intervals.icu WORKOUT event payload using BOTH block-by-block DSL `description`
 * AND structured `%ftp` `workout_doc` steps & nested reps.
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
  const intro = (workout.description || `${workout.name} · CyclingHub 原生 %FTP 结构化课表`).trim();
  const fullDslDescription = renderIcuWorkoutDescriptionDsl(intro, steps);

  return {
    category: 'WORKOUT',
    start_date_local: `${dateYmd}T00:00:00`,
    type: 'Ride',
    name: workout.name,
    description: fullDslDescription,
    moving_time: totalSec,
    workout_doc: {
      description: intro,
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

// ── Reverse Parser: Intervals.icu Planned Event -> CyclingHub Workout ──

export interface ParsedIcuPlannedEvent {
  icuEventId: string;
  date: string; // YYYY-MM-DD
  title: string;
  notes?: string;
  category: 'WORKOUT' | 'RACE_A' | 'RACE_B' | 'RACE_C';
  workout: Workout;
}

const CYCLING_EVENT_TYPE_RE =
  /^(ride|virtualride|mountainbikeride|gravelride|ebikeride|velomobile|handcycle|cycling|bike)$/i;

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function clampNum(min: number, max: number, v: number): number {
  return Math.max(min, Math.min(max, v));
}

function parseIcuPowerTargetToPct(
  power: any,
  isRampFlag: boolean,
  docFtp: number,
  fallbackPct = 0.65
): { low: number; high: number; isRamp: boolean } {
  if (!power || typeof power !== 'object') {
    return { low: fallbackPct, high: fallbackPct, isRamp: false };
  }
  const units = String(power.units || '%ftp').toLowerCase();
  const toPct = (raw: unknown): number | null => {
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return null;
    if (units === 'w' || units === 'watts') {
      return clampNum(0.25, 2.5, n / docFtp);
    }
    if (units.includes('zone')) {
      const zoneCenters = [0.5, 0.5, 0.65, 0.83, 0.98, 1.13, 1.35, 1.65];
      return zoneCenters[clampNum(1, 7, Math.round(n))] || 0.68;
    }
    return clampNum(0.25, 2.5, n > 3.5 ? n / 100 : n);
  };

  const pStart = toPct(power.start);
  const pEnd = toPct(power.end);
  const pVal = toPct(power.value);

  if (pStart !== null && pEnd !== null) {
    const isRamp = isRampFlag || Math.abs(pEnd - pStart) >= 0.02;
    return { low: round3(pStart), high: round3(pEnd), isRamp };
  }
  if (pVal !== null) {
    return { low: round3(pVal), high: round3(pVal), isRamp: false };
  }
  if (pStart !== null) {
    return { low: round3(pStart), high: round3(pStart), isRamp: false };
  }
  return { low: fallbackPct, high: fallbackPct, isRamp: false };
}

function convertSingleIcuStepToBlock(step: any, docFtp: number): WorkoutBlock | null {
  const duration = Math.round(Number(step?.duration) || 0);
  if (duration <= 0) return null;

  if (step.freeride) {
    return { type: 'FreeRide', duration, power: 0.65 };
  }

  const { low, high, isRamp } = parseIcuPowerTargetToPct(step.power, Boolean(step.ramp), docFtp, 0.65);
  let type = 'SteadyState';
  if (step.warmup) type = 'Warmup';
  else if (step.cooldown) type = 'Cooldown';
  else if (isRamp) type = high >= low ? 'Warmup' : 'Cooldown';

  const block: WorkoutBlock =
    isRamp || step.warmup || step.cooldown
      ? { type, duration, powerLow: low, powerHigh: high }
      : { type: 'SteadyState', duration, power: low };

  const cad = step.cadence;
  if (cad && typeof cad === 'object') {
    const cStart = Math.round(Number(cad.start) || 0);
    const cEnd = Math.round(Number(cad.end) || 0);
    const cVal = Math.round(Number(cad.value) || 0);
    if (cStart > 0 && cEnd > 0 && cStart !== cEnd) {
      block.cadenceLow = cStart;
      block.cadenceHigh = cEnd;
    } else if (cVal > 0) {
      block.cadence = cVal;
    } else if (cStart > 0) {
      block.cadence = cStart;
    }
  }
  return block;
}

function convertIcuStepsToBlocks(steps: any[], docFtp: number): WorkoutBlock[] {
  const out: WorkoutBlock[] = [];
  let groupSeq = 0;

  const walk = (list: any[], allowGroupTag: boolean) => {
    for (const s of list || []) {
      if (!s || typeof s !== 'object') continue;
      const reps = Math.max(1, Math.min(40, Math.round(Number(s.reps) || 1)));
      if (Array.isArray(s.steps) && s.steps.length > 0) {
        const hasNestedGroup = s.steps.some((sub: any) => Array.isArray(sub?.steps) && sub.steps.length > 0);
        if (allowGroupTag && reps > 1 && !hasNestedGroup) {
          const gid = `icu_grp_${++groupSeq}`;
          for (const sub of s.steps) {
            const b = convertSingleIcuStepToBlock(sub, docFtp);
            if (b) out.push({ ...b, groupId: gid, repeat: reps });
          }
        } else {
          for (let r = 0; r < reps; r++) {
            walk(s.steps, false);
          }
        }
      } else {
        const b = convertSingleIcuStepToBlock(s, docFtp);
        if (b) {
          out.push(reps > 1 ? { ...b, repeat: reps } : b);
        }
      }
    }
  };

  walk(steps, true);
  return out;
}

function parseDslLinesFallback(description: string, docFtp: number): WorkoutBlock[] {
  const lines = description.split(/\r?\n/);
  const blocks: WorkoutBlock[] = [];
  let sectionMode: 'normal' | 'warmup' | 'cooldown' = 'normal';
  let pendingReps = 1;
  let currentGroup: WorkoutBlock[] = [];
  let groupCounter = 0;

  const flushGroup = () => {
    if (currentGroup.length === 0) return;
    if (pendingReps > 1) {
      const gid = `dsl_grp_${++groupCounter}`;
      for (const b of currentGroup) {
        blocks.push({ ...b, groupId: gid, repeat: pendingReps });
      }
    } else {
      blocks.push(...currentGroup);
    }
    currentGroup = [];
    pendingReps = 1;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      flushGroup();
      sectionMode = 'normal';
      continue;
    }
    if (/^warmup$/i.test(line)) {
      flushGroup();
      sectionMode = 'warmup';
      continue;
    }
    if (/^cooldown$/i.test(line)) {
      flushGroup();
      sectionMode = 'cooldown';
      continue;
    }
    const repMatch = line.match(/^(\d{1,2})\s*x$/i);
    if (repMatch) {
      flushGroup();
      pendingReps = clampNum(1, 40, Number(repMatch[1]) || 1);
      sectionMode = 'normal';
      continue;
    }
    if (!line.startsWith('-')) continue;

    const durMatch = line.match(/^-\s*(?:(\d+)h)?\s*(?:(\d+)m(?!s))?\s*(?:(\d+)s)?/i);
    if (!durMatch) continue;
    const h = Number(durMatch[1] || 0);
    const m = Number(durMatch[2] || 0);
    const s = Number(durMatch[3] || 0);
    const duration = h * 3600 + m * 60 + s;
    if (duration <= 0) continue;

    if (/\bfreeride\b/i.test(line)) {
      const b: WorkoutBlock = { type: 'FreeRide', duration, power: 0.65 };
      if (pendingReps > 1) currentGroup.push(b);
      else blocks.push(b);
      continue;
    }

    let low = 0.65;
    let high = 0.65;
    const pctMatch = line.match(/(\d+(?:\.\d+)?)\s*%?(?:\s*-\s*(\d+(?:\.\d+)?)\s*%)?\s*(?:%\s*ftp|ftp|%)/i);
    const wattMatch = !pctMatch ? line.match(/(\d{2,4})(?:\s*-\s*(\d{2,4}))?\s*w\b/i) : null;
    if (pctMatch) {
      low = clampNum(0.25, 2.5, Number(pctMatch[1]) / 100);
      high = pctMatch[2] ? clampNum(0.25, 2.5, Number(pctMatch[2]) / 100) : low;
    } else if (wattMatch) {
      low = clampNum(0.25, 2.5, Number(wattMatch[1]) / docFtp);
      high = wattMatch[2] ? clampNum(0.25, 2.5, Number(wattMatch[2]) / docFtp) : low;
    }

    const isRamp = /\bramp\b/i.test(line) || Math.abs(high - low) >= 0.02;
    const cadMatch = line.match(/(\d{2,3})(?:\s*-\s*(\d{2,3}))?\s*rpm\b/i);
    const type =
      sectionMode === 'warmup'
        ? 'Warmup'
        : sectionMode === 'cooldown'
          ? 'Cooldown'
          : isRamp
            ? high >= low
              ? 'Warmup'
              : 'Cooldown'
            : 'SteadyState';

    const blk: WorkoutBlock =
      isRamp || type === 'Warmup' || type === 'Cooldown'
        ? { type, duration, powerLow: round3(low), powerHigh: round3(high) }
        : { type: 'SteadyState', duration, power: round3(low) };

    if (cadMatch) {
      if (cadMatch[2]) {
        blk.cadenceLow = Number(cadMatch[1]);
        blk.cadenceHigh = Number(cadMatch[2]);
      } else {
        blk.cadence = Number(cadMatch[1]);
      }
    }

    if (pendingReps > 1) currentGroup.push(blk);
    else blocks.push(blk);
  }
  flushGroup();
  return blocks;
}

function classifyWorkoutByNpAndPeak(npPct: number, peakPct: number, isRace: boolean): {
  category: string;
  tags: string[];
} {
  if (isRace) return { category: 'threshold', tags: ['threshold', 'race', 'icu'] };
  if (npPct < 0.62 && peakPct < 0.78) return { category: 'recovery', tags: ['recovery', 'icu'] };
  if (peakPct >= 1.22) return { category: 'anaerobic', tags: ['anaerobic', 'vo2max', 'icu'] };
  if (peakPct >= 1.06 || npPct >= 0.95) return { category: 'vo2max', tags: ['vo2max', 'icu'] };
  if (peakPct >= 0.95 || npPct >= 0.87) return { category: 'threshold', tags: ['threshold', 'icu'] };
  if (peakPct >= 0.85 || npPct >= 0.78) return { category: 'sweetspot', tags: ['sweetspot', 'icu'] };
  return { category: 'endurance', tags: ['endurance', 'icu'] };
}

/**
 * Converts a raw Intervals.icu `/athlete/{id}/events` item (`WORKOUT` or `RACE_A/B/C`)
 * into a structured CyclingHub `Workout` with Z1-Z7 blocks, accurate NP%, and clean notes.
 */
export function parseIcuCalendarEventToWorkout(
  ev: any,
  athleteFtp: number
): ParsedIcuPlannedEvent | null {
  if (!ev || typeof ev !== 'object') return null;
  const category = String(ev.category || '').toUpperCase();
  if (
    category !== 'WORKOUT' &&
    category !== 'RACE_A' &&
    category !== 'RACE_B' &&
    category !== 'RACE_C'
  ) {
    return null;
  }

  const rawName = String(ev.name || '').trim();
  if (rawName.startsWith('营养｜')) return null;

  const rawType = String(ev.type || '').trim();
  if (rawType && !CYCLING_EVENT_TYPE_RE.test(rawType)) {
    return null;
  }

  const date = String(ev.start_date_local || ev.start_date || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;

  const icuEventId = String(ev.id ?? '').trim();
  if (!icuEventId) return null;

  const isRace = category.startsWith('RACE_');
  const safeFtp = Math.max(80, Math.min(600, Number(ev.workout_doc?.ftp || athleteFtp || 200)));
  const rawDesc = String(ev.description || ev.workout_doc?.description || '').trim();

  let blocks: WorkoutBlock[] = [];
  if (Array.isArray(ev.workout_doc?.steps) && ev.workout_doc.steps.length > 0) {
    blocks = convertIcuStepsToBlocks(ev.workout_doc.steps, safeFtp);
  }
  if (blocks.length === 0 && rawDesc) {
    blocks = parseDslLinesFallback(rawDesc, safeFtp);
  }

  if (blocks.length === 0) {
    let totalSec = Math.round(Number(ev.moving_time || ev.workout_doc?.duration || 0));
    const tssHint = Number(ev.icu_training_load || 0);
    if (!isRace && totalSec <= 0 && tssHint <= 0) {
      return null;
    }
    if (totalSec <= 0) {
      totalSec = isRace ? 7200 : Math.max(1800, Math.round((tssHint / 55) * 3600));
    }

    let ifEst = isRace ? 0.86 : 0.68;
    const rawInt = Number(ev.icu_intensity || 0);
    if (Number.isFinite(rawInt) && rawInt > 0) {
      ifEst = clampNum(0.45, 1.2, rawInt > 3.5 ? rawInt / 100 : rawInt);
    } else if (tssHint > 0 && totalSec > 0) {
      ifEst = clampNum(0.45, 1.15, Math.sqrt((tssHint * 36) / totalSec));
    }

    const warmSec = Math.max(300, Math.round(totalSec * 0.12));
    const coolSec = Math.max(300, Math.round(totalSec * 0.12));
    const mainSec = Math.max(300, totalSec - warmSec - coolSec);
    blocks = [
      { type: 'Warmup', duration: warmSec, powerLow: 0.5, powerHigh: round3(ifEst) },
      { type: 'SteadyState', duration: mainSec, power: round3(ifEst) },
      { type: 'Cooldown', duration: coolSec, powerLow: round3(ifEst), powerHigh: 0.48 },
    ];
  }

  const expanded = expandBlocks(blocks);
  const totalDuration = expanded.reduce((s, b) => s + Math.max(0, Math.round(b.duration || 0)), 0);
  if (totalDuration <= 0) return null;

  let fourthSum = 0;
  let peakPct = 0.5;
  for (const b of expanded) {
    const dur = Math.max(0, b.duration || 0);
    const p = clampNum(0.25, 2.5, getBlockPower(b) || 0.6);
    if (dur >= 15 && p > peakPct) peakPct = p;
    fourthSum += dur * Math.pow(p, 4);
  }
  const npPct = round3(clampNum(0.4, 1.35, Math.pow(fourthSum / totalDuration, 0.25)));
  const { category: wCat, tags } = classifyWorkoutByNpAndPeak(npPct, peakPct, isRace);

  const cleanIntroLines = rawDesc
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('-') && !/^(warmup|cooldown|\d+x)$/i.test(l));
  const summaryNote = cleanIntroLines.slice(0, 2).join(' ').slice(0, 220);

  const displayTitle = isRace
    ? `${category === 'RACE_A' ? 'A级赛事' : '目标赛事'}｜${rawName || '比赛日'}`
    : rawName || 'ICU 结构化课表';

  const workout: Workout = {
    id: `icu_evt_${icuEventId}`,
    name: displayTitle,
    description: summaryNote || '来自 Intervals.icu 训练日历同步的计划课表',
    category: wCat,
    source: 'icu_calendar',
    sportType: 'bike',
    tags,
    author: 'Intervals.icu',
    duration_seconds: totalDuration,
    normalized_power_pct: npPct,
    blocks,
    raw_zwo_file: '',
  };

  return {
    icuEventId,
    date,
    title: displayTitle.slice(0, 80),
    notes: summaryNote || undefined,
    category: category as ParsedIcuPlannedEvent['category'],
    workout,
  };
}
