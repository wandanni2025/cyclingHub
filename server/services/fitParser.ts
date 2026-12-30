/**
 * Real binary .fit activity parser (Garmin CN/Global, COROS, Wahoo, Zwift, 迈金/顽鹿, iGPSPORT, Bryton, 行者).
 * Extracts 1Hz streams and runs continuous-window CP + outdoor work-block analysis.
 * - Uses UTC+8 (or client-provided east timezone offset) so early-morning rides never shift to the previous calendar day.
 * - Computes deterministic SHA-256 file fingerprint (`fitSha256`) & `startEpochSec` for idempotent bulk .FIT/.ZIP dedup.
 * - Uploaded .fit files are tagged `originProvider: 'fit_upload'`, `isStravaDerived: false`,
 *   making them 100% compliant for the national empirical benchmark pool.
 */
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import FitParserModule from 'fit-file-parser';
import { computeCpCurve } from '../engines/cpWindows.ts';
import { analyzeOutdoorWorkBlocks, buildStreamSummary } from '../engines/outdoorBlocks.ts';
import type { ActivityRecord, Zone } from '../../src/types.ts';

const FitParser = (FitParserModule as any).default || FitParserModule;

export type FitSkipCode = 'fit_too_short' | 'fit_non_activity' | 'fit_non_cycling';

export class FitSkipError extends Error {
  code: FitSkipCode;

  constructor(code: FitSkipCode, message: string) {
    super(message);
    this.name = 'FitSkipError';
    this.code = code;
  }
}

const NON_CYCLING_SPORTS_RE =
  /^(running|walking|hiking|swimming|rowing|golf|tennis|soccer|basketball|alpine_skiing|cross_country_skiing|snowboarding|mountaineering|fitness_equipment_elliptical|transition)$/i;

const CYCLING_SUBSPORT_RE = /cycling|bike|biking|spin|virtual|indoor_cycling|road|mountain|gravel|track|commut/i;

const MAX_GUNZIP_BYTES = 35 * 1024 * 1024;

/** Transparently decompress `.fit.gz` buffers (magic bytes `0x1f 0x8b`). */
export function maybeGunzipFitBuffer(raw: Buffer): Buffer {
  if (raw.length >= 2 && raw[0] === 0x1f && raw[1] === 0x8b) {
    try {
      return zlib.gunzipSync(raw, { maxOutputLength: MAX_GUNZIP_BYTES });
    } catch (err: any) {
      throw new Error(`FIT 解析失败: GZIP 解压异常 (${err?.message || 'corrupt gzip'})`);
    }
  }
  return raw;
}

/**
 * Format a Date into YYYY-MM-DD in the user's local timezone (defaults to UTC+8 Beijing time).
 * Fixes the classic UTC bug where a 06:30 CST ride (22:30 UTC previous day) landed on yesterday.
 */
export function formatLocalYmd(dateObj: Date, tzOffsetEastMin = 480): string {
  const safeOffset = Number.isFinite(tzOffsetEastMin)
    ? Math.max(-720, Math.min(840, Math.round(tzOffsetEastMin)))
    : 480;
  const shifted = new Date(dateObj.getTime() + safeOffset * 60_000);
  return shifted.toISOString().slice(0, 10);
}

/**
 * Estimate aerobic Intensity Factor, TSS, and metabolic work (kJ) for rides recorded
 * without a power meter (heart-rate + GPS or GPS/speed only).
 */
export function estimateNoPowerLoad(params: {
  movingSec: number;
  avgHr: number | null;
  totalCalories?: number | null;
}): {
  intensityFactor: number;
  tss: number;
  workKj: number;
  stimulusClass: ActivityRecord['stimulusClass'];
} {
  const durSec = Math.max(0, Math.round(params.movingSec));
  const hours = durSec / 3600;
  const cal = Number(params.totalCalories || 0);

  if (params.avgHr && params.avgHr >= 75) {
    // Map [60..168 bpm] smoothly onto aerobic/threshold IF [0.48..0.98], capped at 1.05
    const ratio = (params.avgHr - 60) / (168 - 60);
    const hrIf = Math.max(0.48, Math.min(1.05, Math.round((0.48 + Math.max(0, ratio) * 0.5) * 100) / 100));
    const tss = Math.round(hours * hrIf * hrIf * 100);
    const workKj = cal > 15 ? Math.round(cal * 0.92) : Math.round(hours * 440 * hrIf);
    const stimulusClass: ActivityRecord['stimulusClass'] =
      hrIf < 0.62 ? 'recovery' : hrIf >= 0.88 ? 'tempo_threshold' : 'endurance';
    return { intensityFactor: hrIf, tss, workKj, stimulusClass };
  }

  const fallbackIf = 0.65;
  const tss = Math.round(hours * 42);
  const workKj = cal > 15 ? Math.round(cal * 0.9) : Math.round(hours * 350);
  return { intensityFactor: fallbackIf, tss, workKj, stimulusClass: 'endurance' };
}

export async function parseFitActivityBuffer(
  rawBuffer: Buffer,
  options?: { filename?: string; ftp?: number; tzOffsetEastMin?: number }
): Promise<ActivityRecord> {
  if (!Buffer.isBuffer(rawBuffer)) {
    throw new Error('FIT 解析失败: 输入数据不是有效的二进制缓冲区');
  }
  const safeFilename = String(options?.filename || 'upload.fit').trim() || 'upload.fit';
  const safeFtp = Math.max(80, Number(options?.ftp) || 200);
  const tzOffsetEastMin = options?.tzOffsetEastMin ?? 480;

  const buffer = maybeGunzipFitBuffer(rawBuffer);
  const fitSha256 = crypto.createHash('sha256').update(buffer).digest('hex');

  const parser = new FitParser({
    force: true,
    speedUnit: 'km/h',
    lengthUnit: 'km',
    elapsedRecordField: true,
    mode: 'list',
  });

  const parsed: any = await new Promise((resolve, reject) => {
    try {
      parser.parse(buffer, (error: any, data: any) => {
        if (error) reject(new Error(`FIT 解析失败: ${error?.message || error}`));
        else resolve(data);
      });
    } catch (syncErr: any) {
      reject(new Error(`FIT 解析失败: ${syncErr?.message || syncErr}`));
    }
  });

  const records: any[] = parsed?.records || [];
  const sessions: any[] = parsed?.sessions || [];
  const session = sessions[0] || {};

  const sportStr = String(session.sport || '').trim();
  const subSportStr = String(session.sub_sport || '').trim();
  if (sportStr && NON_CYCLING_SPORTS_RE.test(sportStr) && !CYCLING_SUBSPORT_RE.test(subSportStr)) {
    throw new FitSkipError('fit_non_cycling', `非骑行运动记录（${sportStr}），已自动跳过`);
  }

  if (records.length === 0) {
    throw new FitSkipError('fit_non_activity', '非骑行秒级活动文件（课表/路书/设备配置），已自动跳过');
  }

  if (records.length < 10) {
    throw new FitSkipError('fit_too_short', '骑行记录不足 10 秒（误触碎片），已自动跳过');
  }

  const t0 =
    records[0]?.timestamp instanceof Date
      ? records[0].timestamp.getTime() / 1000
      : Number(records[0]?.elapsed_time || 0);

  const time: number[] = [];
  const watts: number[] = [];
  const heartrate: Array<number | null> = [];
  const cadence: Array<number | null> = [];
  const altitude: Array<number | null> = [];
  const gradeSmooth: Array<number | null> = [];

  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    const sec =
      r.timestamp instanceof Date
        ? Math.round(r.timestamp.getTime() / 1000 - t0)
        : Math.round(Number(r.elapsed_time ?? i));
    if (time.length > 0 && sec <= time[time.length - 1]) continue;

    time.push(sec);
    watts.push(Math.max(0, Number(r.power ?? 0)));
    heartrate.push(r.heart_rate ? Number(r.heart_rate) : null);
    cadence.push(r.cadence ? Number(r.cadence) : null);
    altitude.push(r.altitude !== undefined ? Number(r.altitude) : null);
    gradeSmooth.push(r.grade !== undefined ? Number(r.grade) : null);
  }

  if (time.length < 10) {
    throw new FitSkipError('fit_too_short', '有效不重复秒级记录不足 10 秒（误触碎片），已自动跳过');
  }

  const hasPower = watts.some((w) => w > 10);

  const rawStartDate =
    session.start_time instanceof Date
      ? session.start_time
      : records[0]?.timestamp instanceof Date
        ? records[0].timestamp
        : new Date();
  const startDateObj = Number.isNaN(rawStartDate.getTime()) ? new Date() : rawStartDate;
  const dateYmd = formatLocalYmd(startDateObj, tzOffsetEastMin);
  const startEpochSec = Math.round(startDateObj.getTime() / 1000);
  const actId = `fit_${fitSha256.slice(0, 16)}`;
  const cleanName = safeFilename.replace(/\.fit(?:\.gz)?$/i, '') || `FIT 骑行记录 (${dateYmd})`;

  const validHrs = heartrate.filter((h): h is number => h !== null && h > 40 && h < 235);
  const avgHr = validHrs.length > 0 ? Math.round(validHrs.reduce((a, b) => a + b, 0) / validHrs.length) : null;
  const maxHr = validHrs.length > 0 ? Math.round(Math.max(...validHrs)) : null;
  const validCads = cadence.filter((c): c is number => c !== null && c >= 30 && c <= 160);
  const avgCadence =
    validCads.length > 0 ? Math.round(validCads.reduce((a, b) => a + b, 0) / validCads.length) : null;
  const rawFitLr = Number(session.left_right_balance);
  const avgLrBalance =
    Number.isFinite(rawFitLr) && rawFitLr >= 25 && rawFitLr <= 75
      ? Math.round(rawFitLr * 10) / 10
      : null;

  const distanceKm =
    session.total_distance !== undefined
      ? Math.round(Number(session.total_distance) * 10) / 10
      : Math.round(Number(records[records.length - 1]?.distance || 0) * 10) / 10;

  const { zoneSeconds: rawZones, streamPreview } = buildStreamSummary(
    { time, watts, heartrate, cadence, altitude, grade_smooth: gradeSmooth },
    safeFtp
  );

  if (!hasPower) {
    const timerSec = Number(session.total_timer_time || 0);
    const spanSec = Math.max(10, time[time.length - 1] - time[0] + 1);
    const movingSec = timerSec >= 10 ? Math.round(timerSec) : Math.min(spanSec, records.length * 5);
    const elevationM =
      session.total_ascent !== undefined ? Math.round(Number(session.total_ascent)) : 0;
    const est = estimateNoPowerLoad({
      movingSec,
      avgHr,
      totalCalories: session.total_calories !== undefined ? Number(session.total_calories) : null,
    });
    const emptyZones: Record<Zone, number> = { Z1: 0, Z2: 0, Z3: 0, Z4: 0, Z5: 0, Z6: 0, Z7: 0 };

    return {
      id: actId,
      name: cleanName,
      date: dateYmd,
      sportType: session.sub_sport === 'virtual_activity' ? 'VirtualRide' : 'Ride',
      originProvider: 'fit_upload',
      isStravaDerived: false,
      fitSha256,
      startEpochSec,
      movingSec,
      distanceKm,
      elevationM,
      avgWatts: 0,
      npWatts: 0,
      intensityFactor: est.intensityFactor,
      tss: est.tss,
      workKj: est.workKj,
      avgHr,
      decouplingPct: null,
      cpWindows: {},
      workBlocks: [],
      streamPreview,
      zoneSeconds: emptyZones,
      stimulusClass: est.stimulusClass,
      countsAsQuality: false,
      writebackStatus: 'idle',
    };
  }

  const cpWindows = computeCpCurve([{ id: actId, date: dateYmd, name: cleanName, time, watts }]);
  const outdoor = analyzeOutdoorWorkBlocks(
    { time, watts, heartrate, cadence, altitude, grade_smooth: gradeSmooth },
    { ftp: safeFtp }
  );

  const intensityFactor = Math.round((outdoor.npWatts / safeFtp) * 100) / 100;
  const tss = Math.round(((outdoor.rideDurationSec * outdoor.npWatts * intensityFactor) / (safeFtp * 3600)) * 100);
  const elevationM =
    session.total_ascent !== undefined
      ? Math.round(Number(session.total_ascent))
      : Math.round(outdoor.workBlocks.reduce((s, b) => s + (b.elevationGainM || 0), 0));

  return {
    id: actId,
    name: cleanName,
    date: dateYmd,
    sportType: session.sub_sport === 'virtual_activity' ? 'VirtualRide' : 'Ride',
    originProvider: 'fit_upload',
    isStravaDerived: false,
    fitSha256,
    startEpochSec,
    movingSec: outdoor.rideDurationSec,
    distanceKm,
    elevationM,
    avgWatts: outdoor.avgWatts,
    npWatts: outdoor.npWatts,
    intensityFactor,
    tss,
    workKj: outdoor.workKj,
    avgHr,
    maxHr,
    avgCadence,
    avgLrBalance,
    isTrainer: session.sub_sport === 'virtual_activity' || session.sub_sport === 'indoor_cycling',
    decouplingPct: outdoor.decouplingPct,
    cpWindows,
    workBlocks: outdoor.workBlocks,
    streamPreview,
    zoneSeconds: rawZones,
    stimulusClass: outdoor.stimulusClass,
    countsAsQuality: outdoor.countsAsQuality,
    writebackStatus: 'idle',
  };
}
