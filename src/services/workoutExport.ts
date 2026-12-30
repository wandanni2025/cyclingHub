import { Workout, WorkoutBlock, Zone, expandBlocks, formatDuration, getBlockPower, getZone, previewBarsToBlocks } from '../types';
import { getCurrentLocale, type Locale } from '../i18n';

export type FitPowerMode = 'pct_ftp' | 'watts';

export interface FitExportOptions {
  /** Default 'pct_ftp' (0..999 integer %FTP in Garmin FIT spec; 'watts' uses watts + 1000) */
  powerMode?: FitPowerMode;
  /** Fold repeat groups via native FIT duration_type=6 (repeat_until_steps_cmplt) to stay under head-unit step limits */
  foldRepeats?: boolean;
  /** Split long warmup/cooldown ramps into 3 staircase steps for head units without ramp interpolation */
  splitRamps?: boolean;
  /** Force pure ASCII workout name for legacy devices that cannot render UTF-8 */
  asciiNameOnly?: boolean;
  /** Power target tolerance band around steady targets (default 0.03 = ±3% FTP) */
  bandPct?: number;
}

export interface FitExportInspection {
  rawStepCount: number;
  encodedStepCount: number;
  repeatGroupCount: number;
  hasCadence: boolean;
  powerMode: FitPowerMode;
  sampleLabel: string;
  truncated: boolean;
}

export interface CheatCardRow {
  label: string;
  durationSec: number;
  pctLow: number;
  pctHigh: number;
  wattsLow: number;
  wattsHigh: number;
  isRamp: boolean;
  isFreeRide: boolean;
  cadenceLabel?: string;
  zone: Zone;
}

export type CheatCardSegment =
  | { kind: 'single'; row: CheatCardRow }
  | { kind: 'repeat'; repeat: number; totalDurationSec: number; rows: CheatCardRow[] };

export interface CheatCardSummary {
  title: string;
  ftp: number;
  durationSec: number;
  npPct: number;
  npWatts: number;
  estimatedTss: number;
  oneLiner: string;
  segments: CheatCardSegment[];
  plainText: string;
}

/**
 * Generate authentic Zwift Workout Editor `.zwo` XML (always percentage of FTP) for import
 * into Zwift (`Documents/Zwift/Workouts/<ZwiftID>/`), Onelap, MyWhoosh, Rouvy, or Intervals.icu:
 * - Starts directly with `<workout_file>` (matching Zwift's native Workout Editor output, avoiding
 *   `standalone="yes"` XML declarations that trip up strict 3rd-party `.zwo` importers).
 * - Preserves 2-step steady on/off repeat loops as native `<IntervalsT Repeat="..." OnDuration="..." .../>`
 *   so Zwift HUD renders interval counters, star gates, and resting cadence.
 * - Uses `<Warmup>` only on the opening ramp, `<Cooldown>` only on the closing ramp, and `<Ramp>`
 *   on any intermediate ramps.
 */
export function buildZwoXml(workout: Workout): string {
  const escapeXml = (s: string) =>
    s
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');

  const sourceBlocks =
    Array.isArray(workout.blocks) && workout.blocks.length > 0
      ? workout.blocks
      : Array.isArray(workout.preview_bars) && workout.preview_bars.length > 0
        ? previewBarsToBlocks(workout.preview_bars)
        : [];

  const nodes = groupWorkoutBlocks(sourceBlocks, true);

  const isSteadyBlock = (b: WorkoutBlock): boolean => {
    if (b.type === 'FreeRide') return false;
    const lo = b.powerLow ?? b.power ?? 0.55;
    const hi = b.powerHigh ?? b.power ?? lo;
    return Math.abs(hi - lo) <= 0.005;
  };

  // Flatten nodes except 2-step steady repeat groups (which emit native Zwift <IntervalsT />)
  type ZwoStep =
    | { kind: 'block'; block: WorkoutBlock }
    | { kind: 'intervalsT'; repeat: number; on: WorkoutBlock; off: WorkoutBlock };

  const zwoSteps: ZwoStep[] = [];
  for (const node of nodes) {
    if (node.kind === 'single') {
      if (node.block.duration > 0) zwoSteps.push({ kind: 'block', block: node.block });
    } else if (
      node.repeat >= 2 &&
      node.blocks.length === 2 &&
      node.blocks[0].duration > 0 &&
      node.blocks[1].duration > 0 &&
      isSteadyBlock(node.blocks[0]) &&
      isSteadyBlock(node.blocks[1])
    ) {
      zwoSteps.push({
        kind: 'intervalsT',
        repeat: node.repeat,
        on: node.blocks[0],
        off: node.blocks[1],
      });
    } else {
      for (let r = 0; r < node.repeat; r++) {
        for (const b of node.blocks) {
          if (b.duration > 0) zwoSteps.push({ kind: 'block', block: b });
        }
      }
    }
  }

  const lines: string[] = [];
  zwoSteps.forEach((step, idx) => {
    if (step.kind === 'intervalsT') {
      const onPow = step.on.power ?? step.on.powerLow ?? 0.9;
      const offPow = step.off.power ?? step.off.powerLow ?? 0.55;
      const attrs: string[] = [
        `Repeat="${Math.round(step.repeat)}"`,
        `OnDuration="${Math.round(step.on.duration)}"`,
        `OffDuration="${Math.round(step.off.duration)}"`,
        `OnPower="${onPow.toFixed(4)}"`,
        `OffPower="${offPow.toFixed(4)}"`,
      ];
      if (step.on.cadence && step.on.cadence > 0) {
        attrs.push(`Cadence="${Math.round(step.on.cadence)}"`);
      }
      if (step.off.cadence && step.off.cadence > 0) {
        attrs.push(`CadenceResting="${Math.round(step.off.cadence)}"`);
      }
      const cue = step.on.text?.trim();
      if (cue) {
        lines.push(
          `        <IntervalsT ${attrs.join(' ')}>\n            <textevent timeoffset="0" message="${escapeXml(cue)}" />\n        </IntervalsT>`
        );
      } else {
        lines.push(`        <IntervalsT ${attrs.join(' ')} />`);
      }
      return;
    }

    const block = step.block;
    if (block.type === 'FreeRide') {
      lines.push(`        <FreeRide Duration="${Math.round(block.duration)}" FlatRoad="1" />`);
      return;
    }
    const powerLow = block.powerLow ?? block.power ?? 0.5;
    const powerHigh = block.powerHigh ?? block.power ?? powerLow;
    const isRamp = Math.abs(powerHigh - powerLow) > 0.005;
    let tag = 'SteadyState';
    if (isRamp) {
      if (idx === 0 && (block.type === 'Warmup' || powerHigh > powerLow)) {
        tag = 'Warmup';
      } else if (idx === zwoSteps.length - 1 && (block.type === 'Cooldown' || powerHigh < powerLow)) {
        tag = 'Cooldown';
      } else {
        tag = 'Ramp';
      }
    }
    const attrs: string[] = [`Duration="${Math.round(block.duration)}"`];
    if (isRamp) {
      attrs.push(`PowerLow="${powerLow.toFixed(4)}"`);
      attrs.push(`PowerHigh="${powerHigh.toFixed(4)}"`);
    } else {
      attrs.push(`Power="${powerLow.toFixed(4)}"`);
    }
    if (block.cadence && block.cadence > 0) {
      attrs.push(`Cadence="${Math.round(block.cadence)}"`);
    }
    if (block.text && block.text.trim()) {
      lines.push(
        `        <${tag} ${attrs.join(' ')}>\n            <textevent timeoffset="0" message="${escapeXml(
          block.text.trim()
        )}" />\n        </${tag}>`
      );
    } else {
      lines.push(`        <${tag} ${attrs.join(' ')} />`);
    }
  });

  const tagItems = Array.from(
    new Set((workout.tags || []).map((t) => String(t).trim()).filter(Boolean))
  ).slice(0, 6);
  const tagsSection =
    tagItems.length > 0
      ? `    <tags>\n${tagItems
          .map((t) => `        <tag name="${escapeXml(t.toUpperCase())}" />`)
          .join('\n')}\n    </tags>\n`
      : '    <tags />\n';

  return `<workout_file>
    <author>${escapeXml(workout.author || 'CyclingHub')}</author>
    <name>${escapeXml(workout.name || 'CyclingHub Workout')}</name>
    <description>${escapeXml(workout.description || '')}</description>
    <sportType>bike</sportType>
${tagsSection}    <workout>
${lines.join('\n')}
    </workout>
</workout_file>
`;
}

export function encodeZwoBytes(workout: Workout): Uint8Array {
  return new TextEncoder().encode(buildZwoXml(workout));
}

/**
 * Generate standard .MRC file (%FTP relative) for GoldenCheetah / Rouvy / MyWhoosh / TrainerDay.
 */
export function buildMrcText(workout: Workout): string {
  const blocks = expandBlocks(workout.blocks).filter((b) => b.duration > 0);
  const points: string[] = [];
  let cursorMin = 0;
  for (const b of blocks) {
    const durMin = b.duration / 60;
    const pLow = Math.round((b.powerLow ?? b.power ?? 0.55) * 100);
    const pHigh = Math.round((b.powerHigh ?? b.power ?? (b.powerLow ?? 0.55)) * 100);
    points.push(`${cursorMin.toFixed(2)}\t${pLow}`);
    cursorMin += durMin;
    points.push(`${cursorMin.toFixed(2)}\t${pHigh}`);
  }
  const cleanName = (workout.name || 'CyclingHub Workout').replace(/[\r\n]+/g, ' ');
  const cleanDesc = (workout.description || 'Exported by CyclingHub').replace(/[\r\n]+/g, ' ').slice(0, 200);
  return `[COURSE HEADER]
VERSION = 2
UNITS = ENGLISH
DESCRIPTION = ${cleanDesc}
FILE NAME = ${cleanName}.mrc
MINUTES PERCENT
[END COURSE HEADER]
[COURSE DATA]
${points.join('\n')}
[END COURSE DATA]
`;
}

/**
 * Generate standard .ERG file (absolute watts at current FTP) for legacy indoor apps.
 */
export function buildErgText(workout: Workout, ftp: number): string {
  const safeFtp = Math.max(80, Math.min(600, Math.round(ftp || 200)));
  const blocks = expandBlocks(workout.blocks).filter((b) => b.duration > 0);
  const points: string[] = [];
  let cursorMin = 0;
  for (const b of blocks) {
    const durMin = b.duration / 60;
    const wLow = Math.round((b.powerLow ?? b.power ?? 0.55) * safeFtp);
    const wHigh = Math.round((b.powerHigh ?? b.power ?? (b.powerLow ?? 0.55)) * safeFtp);
    points.push(`${cursorMin.toFixed(2)}\t${wLow}`);
    cursorMin += durMin;
    points.push(`${cursorMin.toFixed(2)}\t${wHigh}`);
  }
  const cleanName = (workout.name || 'CyclingHub Workout').replace(/[\r\n]+/g, ' ');
  const cleanDesc = (workout.description || 'Exported by CyclingHub').replace(/[\r\n]+/g, ' ').slice(0, 200);
  return `[COURSE HEADER]
VERSION = 2
UNITS = ENGLISH
DESCRIPTION = ${cleanDesc}
FILE NAME = ${cleanName}.erg
FTP = ${safeFtp}
MINUTES WATTS
[END COURSE HEADER]
[COURSE DATA]
${points.join('\n')}
[END COURSE DATA]
`;
}

// ── Shared Segment Grouper (preserves groupId / repeat + auto-compresses flattened motifs) ──

type GroupedNode =
  | { kind: 'single'; block: WorkoutBlock }
  | { kind: 'repeat'; repeat: number; blocks: WorkoutBlock[] };

function blockSig(b: WorkoutBlock): string {
  const pLow = Math.round((b.powerLow ?? b.power ?? 0) * 1000);
  const pHigh = Math.round((b.powerHigh ?? b.power ?? b.powerLow ?? 0) * 1000);
  return `${b.type}|${Math.round(b.duration)}|${pLow}|${pHigh}|${b.cadence || 0}|${b.cadenceLow || 0}|${b.cadenceHigh || 0}`;
}

function groupWorkoutBlocks(rawBlocks: WorkoutBlock[], compressMotifs = true): GroupedNode[] {
  const valid = rawBlocks.filter((b) => b && b.duration > 0);
  const explicit: GroupedNode[] = [];
  let i = 0;
  while (i < valid.length) {
    const cur = valid[i];
    if (cur.groupId) {
      const gid = cur.groupId;
      const repeat = cur.repeat && cur.repeat > 1 ? Math.round(cur.repeat) : 1;
      const grp: WorkoutBlock[] = [];
      while (i < valid.length && valid[i].groupId === gid) {
        const { repeat: _r, groupId: _g, ...rest } = valid[i];
        grp.push(rest);
        i++;
      }
      if (repeat > 1) explicit.push({ kind: 'repeat', repeat, blocks: grp });
      else grp.forEach((b) => explicit.push({ kind: 'single', block: b }));
    } else if (cur.repeat && cur.repeat > 1) {
      const { repeat: _r, groupId: _g, ...rest } = cur;
      explicit.push({ kind: 'repeat', repeat: Math.round(cur.repeat), blocks: [rest] });
      i++;
    } else {
      const { repeat: _r, groupId: _g, ...rest } = cur;
      explicit.push({ kind: 'single', block: rest });
      i++;
    }
  }

  if (!compressMotifs) return explicit;

  // Compress consecutive repeating 2-step or 3-step patterns common in flattened .zwo workouts
  const out: GroupedNode[] = [];
  let idx = 0;
  while (idx < explicit.length) {
    if (explicit[idx].kind === 'repeat') {
      out.push(explicit[idx]);
      idx++;
      continue;
    }
    let matched = false;
    for (const patLen of [2, 3]) {
      if (idx + patLen * 2 > explicit.length) continue;
      const slice = explicit.slice(idx, idx + patLen);
      if (slice.some((n) => n.kind !== 'single' || n.block.type === 'Warmup' || n.block.type === 'Cooldown')) {
        continue;
      }
      const motifBlocks = slice.map((n) => (n as { kind: 'single'; block: WorkoutBlock }).block);
      const sig = motifBlocks.map(blockSig).join('::');
      let reps = 1;
      while (idx + (reps + 1) * patLen <= explicit.length) {
        const nextSlice = explicit.slice(idx + reps * patLen, idx + (reps + 1) * patLen);
        if (nextSlice.some((n) => n.kind !== 'single')) break;
        const nextSig = nextSlice
          .map((n) => blockSig((n as { kind: 'single'; block: WorkoutBlock }).block))
          .join('::');
        if (nextSig !== sig) break;
        reps++;
      }
      if (reps >= 2) {
        out.push({ kind: 'repeat', repeat: reps, blocks: motifBlocks });
        idx += reps * patLen;
        matched = true;
        break;
      }
    }
    if (!matched) {
      out.push(explicit[idx]);
      idx++;
    }
  }
  return out;
}

function splitRampBlockIfNeeded(block: WorkoutBlock, splitRamps: boolean): WorkoutBlock[] {
  if (!splitRamps || block.type === 'FreeRide') return [block];
  const pLow = block.powerLow ?? block.power ?? 0.55;
  const pHigh = block.powerHigh ?? block.power ?? pLow;
  const isRamp = Math.abs(pHigh - pLow) >= 0.08 && block.duration >= 180;
  if (!isRamp) return [block];

  const pieces = block.duration >= 480 ? 3 : 2;
  const eachSec = Math.max(30, Math.round(block.duration / pieces));
  const out: WorkoutBlock[] = [];
  for (let k = 0; k < pieces; k++) {
    const frac = (k + 0.5) / pieces;
    const midP = pLow + (pHigh - pLow) * frac;
    const dur = k === pieces - 1 ? Math.max(30, Math.round(block.duration - eachSec * (pieces - 1))) : eachSec;
    out.push({
      ...block,
      duration: dur,
      power: midP,
      powerLow: undefined,
      powerHigh: undefined,
    });
  }
  return out;
}

// ── Garmin / COROS / Magene / iGPSPORT Binary FIT Workout V2 Encoder ─────────

const FIT_CRC_TABLE = [
  0x0000, 0xcc01, 0xd801, 0x1400, 0xf001, 0x3c00, 0x2800, 0xe401,
  0xa001, 0x6c00, 0x7800, 0xb401, 0x5000, 0x9c01, 0x8801, 0x4400,
];

function fitCrc16(bytes: Uint8Array): number {
  let crc = 0;
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i];
    let tmp = FIT_CRC_TABLE[crc & 0xf];
    crc = (crc >> 4) & 0x0fff;
    crc = crc ^ tmp ^ FIT_CRC_TABLE[byte & 0xf];
    tmp = FIT_CRC_TABLE[crc & 0xf];
    crc = (crc >> 4) & 0x0fff;
    crc = crc ^ tmp ^ FIT_CRC_TABLE[(byte >> 4) & 0xf];
  }
  return crc;
}

function writeFixedString(str: string, byteLen: number, asciiOnly: boolean): number[] {
  const out = new Array<number>(byteLen).fill(0);
  const cleaned = asciiOnly
    ? str.replace(/[^\x20-\x7e]/g, ' ').replace(/\s+/g, ' ').trim() || 'CyclingHub'
    : str.replace(/[\r\n\t]+/g, ' ').trim() || 'CyclingHub';
  const enc = new TextEncoder().encode(cleaned);
  // Keep final byte as 0x00 null terminator and avoid splitting multi-byte UTF-8 chars
  const maxContent = Math.max(1, byteLen - 1);
  let limit = Math.min(enc.length, maxContent);
  if (!asciiOnly && limit < enc.length) {
    // Walk back while pointing at a UTF-8 continuation byte (10xxxxxx)
    while (limit > 0 && (enc[limit] & 0xc0) === 0x80) {
      limit--;
    }
  }
  for (let i = 0; i < limit; i++) out[i] = enc[i];
  return out;
}

function pushU16(arr: number[], v: number) {
  arr.push(v & 0xff, (v >> 8) & 0xff);
}
function pushU32(arr: number[], v: number) {
  arr.push(v & 0xff, (v >> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
}

function hashSerialU32(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const u = (h >>> 0) || 1;
  return u;
}

interface EncodedFitStep {
  messageIndex: number;
  name: string;
  durationType: number; // 0 = time, 6 = repeat_until_steps_cmplt
  durationValue: number; // ms for time; target message_index for repeat
  targetType: number; // 4 = power, 2 = open
  targetValue: number; // 0 = custom range; repeatCount for repeat
  customLow: number; // 0..999 = %FTP; 1000+W = absolute watts
  customHigh: number;
  intensity: number; // 0=active, 1=rest, 2=warmup, 3=cooldown, 4=recovery, 0xff=invalid (for repeat)
  secTargetType: number; // 3=cadence, 0xff=none
  secTargetValue: number; // 0 or 0xffffffff
  secCustomLow: number; // rpm or 0xffffffff
  secCustomHigh: number; // rpm or 0xffffffff
}

function stepLabelForBlock(block: WorkoutBlock, avgPct: number): string {
  if (block.type === 'FreeRide') return 'FreeRide';
  if (block.type === 'Warmup') return 'Warmup';
  if (block.type === 'Cooldown') return 'Cooldown';
  if (avgPct < 0.56) return 'Recovery';
  if (avgPct < 0.76) return 'Endurance';
  if (avgPct < 0.88) return 'Tempo';
  if (avgPct < 0.95) return 'SweetSpot';
  if (avgPct < 1.06) return 'Threshold';
  if (avgPct < 1.22) return 'VO2max';
  return 'Anaerobic';
}

function compileFitSteps(
  workout: Workout,
  ftp: number,
  opts?: FitExportOptions
): {
  steps: EncodedFitStep[];
  rawStepCount: number;
  repeatGroupCount: number;
  hasCadence: boolean;
  truncated: boolean;
} {
  const powerMode: FitPowerMode = opts?.powerMode ?? 'pct_ftp';
  const foldRepeats = opts?.foldRepeats ?? true;
  const splitRamps = opts?.splitRamps ?? true;
  const bandPct = opts?.bandPct ?? 0.03;
  const safeFtp = Math.max(80, Math.min(600, Math.round(ftp || 200)));

  const rawExpanded = expandBlocks(workout.blocks).filter((b) => b.duration > 0);
  const nodes: GroupedNode[] = foldRepeats
    ? groupWorkoutBlocks(workout.blocks, true)
    : rawExpanded.map((b) => ({ kind: 'single', block: b }));

  const MAX_STEPS = 200;
  const steps: EncodedFitStep[] = [];
  let repeatGroupCount = 0;
  let hasCadence = false;
  let truncated = false;

  const pushBlock = (rawBlock: WorkoutBlock) => {
    const pieces = splitRampBlockIfNeeded(rawBlock, splitRamps);
    for (const step of pieces) {
      if (steps.length >= MAX_STEPS) {
        truncated = true;
        return;
      }
      const isFree = step.type === 'FreeRide';
      const pLow = step.powerLow ?? step.power ?? 0.55;
      const pHigh = step.powerHigh ?? step.power ?? pLow;
      const minPct = Math.min(pLow, pHigh);
      const maxPct = Math.max(pLow, pHigh);
      const avgPct = (minPct + maxPct) / 2;
      const isRamp = Math.abs(pHigh - pLow) > 0.01;

      let customLow = 0;
      let customHigh = 0;
      if (!isFree) {
        const lowFrac = Math.max(0.25, isRamp ? minPct : minPct - bandPct);
        const highFrac = Math.min(3.5, Math.max(lowFrac + 0.04, isRamp ? maxPct : maxPct + bandPct));
        if (powerMode === 'pct_ftp') {
          // Garmin FIT spec: custom power target < 1000 is direct integer %FTP (e.g. 95 = 95% FTP)
          customLow = Math.max(25, Math.min(990, Math.round(lowFrac * 100)));
          customHigh = Math.max(customLow + 2, Math.min(999, Math.round(highFrac * 100)));
        } else {
          // Garmin FIT spec: custom power target >= 1000 is watts + 1000 (e.g. 1200 = 200W)
          const lowW = Math.max(20, Math.round(lowFrac * safeFtp));
          const highW = Math.max(lowW + 8, Math.round(highFrac * safeFtp));
          customLow = lowW + 1000;
          customHigh = highW + 1000;
        }
      }

      let intensity = 0; // active
      if (step.type === 'Warmup') intensity = 2;
      else if (step.type === 'Cooldown') intensity = 3;
      else if (maxPct < 0.6) intensity = 1; // rest

      let secTargetType = 0xff;
      let secTargetValue = 0xffffffff;
      let secCustomLow = 0xffffffff;
      let secCustomHigh = 0xffffffff;
      if (step.cadenceLow && step.cadenceHigh && step.cadenceHigh >= step.cadenceLow) {
        hasCadence = true;
        secTargetType = 3; // cadence
        secTargetValue = 0; // custom
        secCustomLow = Math.max(40, Math.min(160, Math.round(step.cadenceLow)));
        secCustomHigh = Math.max(secCustomLow + 2, Math.min(170, Math.round(step.cadenceHigh)));
      } else if (step.cadence && step.cadence > 0) {
        hasCadence = true;
        const c = Math.max(45, Math.min(150, Math.round(step.cadence)));
        secTargetType = 3; // cadence
        secTargetValue = 0; // custom
        secCustomLow = Math.max(40, c - 5);
        secCustomHigh = Math.min(170, c + 5);
      }

      steps.push({
        messageIndex: steps.length,
        name: stepLabelForBlock(step, avgPct),
        durationType: 0, // time
        durationValue: Math.max(1000, Math.round(step.duration * 1000)),
        targetType: isFree ? 2 : 4, // open | power
        targetValue: 0, // custom range
        customLow,
        customHigh,
        intensity,
        secTargetType,
        secTargetValue,
        secCustomLow,
        secCustomHigh,
      });
    }
  };

  for (const node of nodes) {
    if (steps.length >= MAX_STEPS) {
      truncated = true;
      break;
    }
    if (node.kind === 'single') {
      pushBlock(node.block);
    } else {
      const startIndex = steps.length;
      for (const b of node.blocks) pushBlock(b);
      if (steps.length > startIndex && steps.length < MAX_STEPS) {
        repeatGroupCount++;
        steps.push({
          messageIndex: steps.length,
          name: `Repeat x${node.repeat}`,
          durationType: 6, // repeat_until_steps_cmplt
          durationValue: startIndex,
          targetType: 2, // open
          targetValue: Math.max(2, Math.min(99, node.repeat)),
          customLow: 0,
          customHigh: 0,
          intensity: 0xff, // invalid enum on repeat control marker
          secTargetType: 0xff,
          secTargetValue: 0xffffffff,
          secCustomLow: 0xffffffff,
          secCustomHigh: 0xffffffff,
        });
      }
    }
  }

  return {
    steps,
    rawStepCount: rawExpanded.length,
    repeatGroupCount,
    hasCadence,
    truncated,
  };
}

/**
 * Inspect how a workout will be encoded into FIT V2 without generating downloads.
 */
export function inspectFitWorkoutPlan(
  workout: Workout,
  ftp: number,
  options?: FitExportOptions,
  locale?: Locale
): FitExportInspection {
  const loc: Locale = locale ?? getCurrentLocale();
  const powerMode: FitPowerMode = options?.powerMode ?? 'pct_ftp';
  const compiled = compileFitSteps(workout, ftp, options);
  const workStep =
    compiled.steps.find((s) => s.durationType === 0 && s.targetType === 4 && s.intensity === 0) ||
    compiled.steps.find((s) => s.durationType === 0 && s.targetType === 4);

  let sampleLabel = loc === 'en' ? 'No power target' : '无功率目标';
  if (workStep) {
    if (powerMode === 'pct_ftp') {
      sampleLabel = `${workStep.customLow}–${workStep.customHigh}% FTP`;
    } else {
      sampleLabel = `${workStep.customLow - 1000}–${workStep.customHigh - 1000}W`;
    }
  }

  return {
    rawStepCount: compiled.rawStepCount,
    encodedStepCount: compiled.steps.length,
    repeatGroupCount: compiled.repeatGroupCount,
    hasCadence: compiled.hasCadence,
    powerMode,
    sampleLabel,
    truncated: compiled.truncated,
  };
}

/**
 * Build a spec-compliant FIT V2 Workout binary file (file_type=5, sport=2 cycling).
 * - Supports %FTP adaptive targets (0..999 integer %FTP, default) OR absolute watts (watts + 1000).
 * - Preserves repeat loops via `duration_type = 6 (repeat_until_steps_cmplt)`.
 * - Encodes cadence secondary targets (`secondary_target_type = 3`) when present.
 * - Supports UTF-8 (or ASCII-safe fallback) workout names & step names.
 */
export function buildFitWorkoutBytes(
  workout: Workout,
  ftp: number,
  options?: FitExportOptions
): Uint8Array {
  const asciiNameOnly = options?.asciiNameOnly ?? false;
  const { steps } = compileFitSteps(workout, ftp, options);
  const data: number[] = [];

  // 1) Definition + Data for file_id (global msg 0, local 0)
  // fields: type(0,enum,1), manufacturer(1,u16,2), product(2,u16,2), serial_number(3,u32z,4), time_created(4,u32,4)
  data.push(0x40, 0x00, 0x00, 0x00, 0x00, 0x05);
  data.push(
    0, 1, 0x00,
    1, 2, 0x84,
    2, 2, 0x84,
    3, 4, 0x8c,
    4, 4, 0x86
  );
  const fitEpoch = Math.max(0, Math.floor(Date.now() / 1000) - 631065600);
  data.push(0x00, 5); // file_type = workout (5)
  pushU16(data, 1); // manufacturer = garmin (1)
  pushU16(data, 65534); // product = connect
  pushU32(data, hashSerialU32(`${workout.id}:${workout.name}`));
  pushU32(data, fitEpoch);

  // 2) Definition + Data for workout (global msg 26, local 1)
  // fields: sport(4,enum,1), capabilities(5,u32z,4), num_valid_steps(6,u16,2), wkt_name(8,string,48)
  data.push(0x41, 0x00, 0x00, 26, 0x00, 0x04);
  data.push(
    4, 1, 0x00,
    5, 4, 0x8c,
    6, 2, 0x84,
    8, 48, 0x07
  );
  data.push(0x01, 2); // sport = cycling (2)
  pushU32(data, 32); // capabilities = tcx (0x20)
  pushU16(data, steps.length);
  data.push(...writeFixedString(workout.name || 'CyclingHub', 48, asciiNameOnly));

  // 3) Definition for workout_step (global msg 27, local 2)
  // 13 fields including wkt_step_name(0) and secondary cadence target fields(19-22)
  data.push(0x42, 0x00, 0x00, 27, 0x00, 0x0d);
  data.push(
    254, 2, 0x84, // message_index
    0, 24, 0x07,  // wkt_step_name
    1, 1, 0x00,   // duration_type
    2, 4, 0x86,   // duration_value
    3, 1, 0x00,   // target_type
    4, 4, 0x86,   // target_value
    5, 4, 0x86,   // custom_target_value_low
    6, 4, 0x86,   // custom_target_value_high
    7, 1, 0x00,   // intensity
    19, 1, 0x00,  // secondary_target_type
    20, 4, 0x86,  // secondary_target_value
    21, 4, 0x86,  // secondary_custom_target_value_low
    22, 4, 0x86   // secondary_custom_target_value_high
  );

  for (const s of steps) {
    data.push(0x02);
    pushU16(data, s.messageIndex);
    data.push(...writeFixedString(s.name, 24, true));
    data.push(s.durationType & 0xff);
    pushU32(data, s.durationValue);
    data.push(s.targetType & 0xff);
    pushU32(data, s.targetValue);
    pushU32(data, s.customLow);
    pushU32(data, s.customHigh);
    data.push(s.intensity & 0xff);
    data.push(s.secTargetType & 0xff);
    pushU32(data, s.secTargetValue);
    pushU32(data, s.secCustomLow);
    pushU32(data, s.secCustomHigh);
  }

  // FIT 14-byte header (Protocol 2.0, Profile 21.141)
  const dataBytes = new Uint8Array(data);
  const header = new Uint8Array(14);
  header[0] = 14;
  header[1] = 0x20;
  header[2] = 0x7d; // profile version LSB (2141 = 0x085d -> 21.41)
  header[3] = 0x08;
  header[4] = dataBytes.length & 0xff;
  header[5] = (dataBytes.length >> 8) & 0xff;
  header[6] = (dataBytes.length >>> 16) & 0xff;
  header[7] = (dataBytes.length >>> 24) & 0xff;
  header[8] = 0x2e; // '.'
  header[9] = 0x46; // 'F'
  header[10] = 0x49; // 'I'
  header[11] = 0x54; // 'T'
  const headerCrc = fitCrc16(header.subarray(0, 12));
  header[12] = headerCrc & 0xff;
  header[13] = (headerCrc >> 8) & 0xff;

  const full = new Uint8Array(header.length + dataBytes.length + 2);
  full.set(header, 0);
  full.set(dataBytes, header.length);
  const totalCrc = fitCrc16(full.subarray(0, header.length + dataBytes.length));
  full[full.length - 2] = totalCrc & 0xff;
  full[full.length - 1] = (totalCrc >> 8) & 0xff;
  return full;
}

// ── Cheat Card Builder (zero-friction fallback for non-ICU bike computers) ──

function blockToCheatRow(block: WorkoutBlock, ftp: number, locale: Locale = 'zh'): CheatCardRow {
  const isEn = locale === 'en';
  const safeFtp = Math.max(80, Math.min(600, Math.round(ftp || 200)));
  const isFreeRide = block.type === 'FreeRide';
  const pLow = block.powerLow ?? block.power ?? 0.55;
  const pHigh = block.powerHigh ?? block.power ?? pLow;
  const isRamp = !isFreeRide && Math.abs(pHigh - pLow) > 0.01;
  const avgP = getBlockPower(block);
  // Preserve ramp direction (e.g., Warmup 50→70% vs Cooldown 70→50%)
  const pctLow = isFreeRide ? 0 : Math.round(pLow * 100);
  const pctHigh = isFreeRide ? 0 : Math.round(pHigh * 100);
  const wattsLow = isFreeRide
    ? 0
    : Math.round((isRamp ? pLow : Math.max(0.25, pLow - 0.03)) * safeFtp);
  const wattsHigh = isFreeRide
    ? 0
    : Math.round((isRamp ? pHigh : pLow + 0.03) * safeFtp);

  let label = isEn ? 'Steady Ride' : '稳态骑行';
  if (isFreeRide) label = isEn ? 'Free Ride' : '自由骑行';
  else if (block.type === 'Warmup') label = isEn ? 'Warmup' : '渐进热身';
  else if (block.type === 'Cooldown') label = isEn ? 'Cooldown' : '放松冷身';
  else if (avgP < 0.56) label = isEn ? 'Recovery' : '排酸恢复';
  else if (avgP < 0.76) label = isEn ? 'Z2 Endurance' : 'Z2 耐力';
  else if (avgP < 0.88) label = isEn ? 'Z3 Tempo' : 'Z3 节奏';
  else if (avgP < 0.95) label = isEn ? 'Sweet Spot' : '甜区 SweetSpot';
  else if (avgP < 1.06) label = isEn ? 'Threshold' : '阈值 Threshold';
  else if (avgP < 1.22) label = isEn ? 'VO2max Intervals' : 'VO2max 间歇';
  else label = isEn ? 'Anaerobic / Sprint' : '无氧冲刺';

  const cadenceLabel =
    block.cadenceLow && block.cadenceHigh
      ? `${Math.round(block.cadenceLow)}–${Math.round(block.cadenceHigh)} rpm`
      : block.cadence && block.cadence > 0
        ? `${Math.round(block.cadence)} rpm`
        : undefined;

  return {
    label,
    durationSec: Math.round(block.duration),
    pctLow,
    pctHigh,
    wattsLow,
    wattsHigh,
    isRamp,
    isFreeRide,
    cadenceLabel,
    zone: getZone(avgP),
  };
}

export function buildCheatCardSummary(
  workout: Workout,
  ftp: number,
  locale?: Locale
): CheatCardSummary {
  const loc: Locale = locale ?? getCurrentLocale();
  const isEn = loc === 'en';
  const safeFtp = Math.max(80, Math.min(600, Math.round(ftp || 200)));
  const nodes = groupWorkoutBlocks(workout.blocks, true);
  const segments: CheatCardSegment[] = nodes.map((n) => {
    if (n.kind === 'single') {
      return { kind: 'single', row: blockToCheatRow(n.block, safeFtp, loc) };
    }
    const rows = n.blocks.map((b) => blockToCheatRow(b, safeFtp, loc));
    const totalDurationSec = rows.reduce((s, r) => s + r.durationSec, 0) * n.repeat;
    return { kind: 'repeat', repeat: n.repeat, totalDurationSec, rows };
  });

  const formatRowShort = (r: CheatCardRow) => {
    const dur = formatDuration(r.durationSec, loc);
    if (r.isFreeRide) return isEn ? `${dur} Free Ride` : `${dur} 自由骑`;
    if (r.isRamp) return `${dur} ${r.pctLow}→${r.pctHigh}%`;
    return `${dur} ${r.pctLow}%`;
  };

  const parts = segments.map((seg) => {
    if (seg.kind === 'single') {
      const prefix =
        seg.row.label === '渐进热身' || seg.row.label === 'Warmup'
          ? isEn
            ? 'Warmup '
            : '热身 '
          : seg.row.label === '放松冷身' || seg.row.label === 'Cooldown'
            ? isEn
              ? 'Cooldown '
              : '冷身 '
            : '';
      return `${prefix}${formatRowShort(seg.row)}`;
    }
    return `${seg.repeat}×(${seg.rows.map(formatRowShort).join(' / ')})`;
  });

  const npPct = Math.round((workout.normalized_power_pct || 0.7) * 100);
  const npWatts = Math.round((workout.normalized_power_pct || 0.7) * safeFtp);
  const durationSec = workout.duration_seconds || expandBlocks(workout.blocks).reduce((s, b) => s + b.duration, 0);
  const ifVal = workout.normalized_power_pct || 0.7;
  const estimatedTss = Math.round((durationSec * ifVal * ifVal) / 36);
  const oneLiner = parts.join(' · ');

  const freeRideLabel = isEn ? 'Free Ride' : '自由骑';
  const textLines: string[] = isEn
    ? [
        `[${workout.name} | FTP ${safeFtp}W]`,
        `Duration ${formatDuration(durationSec, loc)} · NP ${npPct}% (${npWatts}W) · ~${estimatedTss} TSS`,
        `Cheat Card: ${oneLiner}`,
        '---',
      ]
    : [
        `【${workout.name}｜FTP ${safeFtp}W】`,
        `总时长 ${formatDuration(durationSec, loc)} · NP ${npPct}% (${npWatts}W) · 约 ${estimatedTss} TSS`,
        `速记：${oneLiner}`,
        '---',
      ];
  segments.forEach((seg, idx) => {
    if (seg.kind === 'single') {
      const r = seg.row;
      const pTxt = r.isFreeRide
        ? freeRideLabel
        : r.isRamp
          ? `${r.pctLow}→${r.pctHigh}% (${r.wattsLow}→${r.wattsHigh}W)`
          : `${r.pctLow}% (${r.wattsLow}–${r.wattsHigh}W)`;
      textLines.push(`${idx + 1}. ${r.label} ${formatDuration(r.durationSec, loc)} @ ${pTxt}${r.cadenceLabel ? ` · ${r.cadenceLabel}` : ''}`);
    } else {
      textLines.push(
        isEn
          ? `${idx + 1}. Repeat ×${seg.repeat} (${formatDuration(seg.totalDurationSec, loc)} total):`
          : `${idx + 1}. 循环 ×${seg.repeat} 组（共 ${formatDuration(seg.totalDurationSec, loc)}）：`
      );
      seg.rows.forEach((r) => {
        const pTxt = r.isFreeRide
          ? freeRideLabel
          : r.isRamp
            ? `${r.pctLow}→${r.pctHigh}% (${r.wattsLow}→${r.wattsHigh}W)`
            : `${r.pctLow}% (${r.wattsLow}–${r.wattsHigh}W)`;
        textLines.push(`   - ${r.label} ${formatDuration(r.durationSec, loc)} @ ${pTxt}${r.cadenceLabel ? ` · ${r.cadenceLabel}` : ''}`);
      });
    }
  });

  return {
    title: workout.name,
    ftp: safeFtp,
    durationSec,
    npPct,
    npWatts,
    estimatedTss,
    oneLiner,
    segments,
    plainText: textLines.join('\n'),
  };
}

// ── File Download & Mobile Web Share API ──────────────────────────

export function sanitizeExportFilename(name: string): string {
  return (name || 'CyclingHub_Workout')
    .replace(/[^\w\u4e00-\u9fa5-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60) || 'CyclingHub_Workout';
}

export function triggerDownload(content: BlobPart, filename: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function canUseNativeFileShare(): boolean {
  if (typeof navigator === 'undefined' || typeof File === 'undefined') return false;
  if (typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function') return false;
  try {
    const probe = new File([new Uint8Array([1, 2, 3])], 'probe.fit', { type: 'application/octet-stream' });
    return navigator.canShare({ files: [probe] });
  } catch {
    return false;
  }
}

export async function shareOrDownloadWorkoutFile(
  content: BlobPart,
  filename: string,
  mime: string,
  preferShare = true
): Promise<'share' | 'download' | 'cancelled'> {
  if (preferShare && typeof navigator !== 'undefined' && typeof File !== 'undefined' && typeof navigator.share === 'function') {
    try {
      const file = new File([content], filename, { type: mime });
      if (typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] })) {
        await navigator.share({
          files: [file],
          title: filename,
          text:
            getCurrentLocale() === 'en'
              ? 'CyclingHub structured power workout'
              : 'CyclingHub 结构化功率课表文件',
        });
        return 'share';
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') return 'cancelled';
      // Fall through to direct browser download on unsupported WebView / desktop
    }
  }
  triggerDownload(content, filename, mime);
  return 'download';
}

/**
 * NOTE: Always download `.zwo`, `.mrc`, and `.erg` as raw UTF-8 `Uint8Array` bytes with
 * `application/octet-stream`! Passing `application/xml` or `text/plain` causes Safari, iOS,
 * macOS LaunchServices, and Chromium MIME mapping to rewrite `.zwo` -> `.zwo.xml` / `.xml`
 * and `.mrc`/`.erg` -> `.txt`, breaking Zwift / Onelap / MyWhoosh file discovery.
 */
export function downloadWorkoutZwo(workout: Workout) {
  const bytes = encodeZwoBytes(workout);
  triggerDownload(
    bytes.buffer as ArrayBuffer,
    `${sanitizeExportFilename(workout.name)}.zwo`,
    'application/octet-stream'
  );
}

export function downloadWorkoutMrc(workout: Workout) {
  const bytes = new TextEncoder().encode(buildMrcText(workout));
  triggerDownload(
    bytes.buffer as ArrayBuffer,
    `${sanitizeExportFilename(workout.name)}.mrc`,
    'application/octet-stream'
  );
}

export function downloadWorkoutErg(workout: Workout, ftp: number) {
  const bytes = new TextEncoder().encode(buildErgText(workout, ftp));
  triggerDownload(
    bytes.buffer as ArrayBuffer,
    `${sanitizeExportFilename(workout.name)}.erg`,
    'application/octet-stream'
  );
}

export function downloadWorkoutFit(workout: Workout, ftp: number, options?: FitExportOptions) {
  const bytes = buildFitWorkoutBytes(workout, ftp, options);
  triggerDownload(bytes.buffer as ArrayBuffer, `${sanitizeExportFilename(workout.name)}.fit`, 'application/octet-stream');
}

export async function shareWorkoutFit(
  workout: Workout,
  ftp: number,
  options?: FitExportOptions,
  preferShare = true
): Promise<'share' | 'download' | 'cancelled'> {
  const bytes = buildFitWorkoutBytes(workout, ftp, options);
  return shareOrDownloadWorkoutFile(
    bytes.buffer as ArrayBuffer,
    `${sanitizeExportFilename(workout.name)}.fit`,
    'application/octet-stream',
    preferShare
  );
}
