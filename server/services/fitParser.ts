/**
 * Real binary .fit activity parser (Garmin CN/Global, COROS, Wahoo, Zwift, 迈金/顽鹿, iGPSPORT, Bryton, 行者).
 * Extracts 1Hz streams and runs continuous-window CP + outdoor work-block analysis.
 * - Uses UTC+8 (or client-provided east timezone offset) so early-morning rides never shift to the previous calendar day.
 * - Computes deterministic SHA-256 file fingerprint (`fitSha256`) & `startEpochSec` for idempotent bulk .FIT/.ZIP dedup.
 * - Uploaded .fit files are tagged `originProvider: 'fit_upload'`, `isStravaDerived: false`,
 *   making them 100% compliant for the national empirical benchmark pool.
 */
import crypto from 'node:crypto';
import FitParserModule from 'fit-file-parser';
import { computeCpCurve } from '../engines/cpWindows.ts';
import { analyzeOutdoorWorkBlocks, buildStreamSummary } from '../engines/outdoorBlocks.ts';
import type { ActivityRecord } from '../../src/types.ts';

const FitParser = (FitParserModule as any).default || FitParserModule;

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

export async function parseFitActivityBuffer(
  buffer: Buffer,
  options?: { filename?: string; ftp?: number; tzOffsetEastMin?: number }
): Promise<ActivityRecord> {
  const safeFilename = String(options?.filename || 'upload.fit').trim() || 'upload.fit';
  const safeFtp = Math.max(80, Number(options?.ftp) || 200);
  const tzOffsetEastMin = options?.tzOffsetEastMin ?? 480;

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

  if (records.length < 10) {
    throw new Error('FIT 文件中有效秒级记录不足（需至少 10 秒）');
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

  const hasPower = watts.some((w) => w > 10);
  if (!hasPower) {
    throw new Error('该 FIT 文件不包含有效功率数据（watts），无法进行功率与六边形分析');
  }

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
  const cleanName = safeFilename.replace(/\.fit$/i, '') || `FIT 骑行记录 (${dateYmd})`;

  const cpWindows = computeCpCurve([{ id: actId, date: dateYmd, name: cleanName, time, watts }]);
  const outdoor = analyzeOutdoorWorkBlocks(
    { time, watts, heartrate, cadence, altitude, grade_smooth: gradeSmooth },
    { ftp: safeFtp }
  );
  const { zoneSeconds, streamPreview } = buildStreamSummary(
    { time, watts, heartrate, cadence, altitude, grade_smooth: gradeSmooth },
    safeFtp
  );

  const intensityFactor = Math.round((outdoor.npWatts / safeFtp) * 100) / 100;
  const tss = Math.round(((outdoor.rideDurationSec * outdoor.npWatts * intensityFactor) / (safeFtp * 3600)) * 100);
  const distanceKm =
    session.total_distance !== undefined
      ? Math.round(Number(session.total_distance) * 10) / 10
      : Math.round((Number(records[records.length - 1]?.distance || 0)) * 10) / 10;
  const elevationM =
    session.total_ascent !== undefined
      ? Math.round(Number(session.total_ascent))
      : Math.round(outdoor.workBlocks.reduce((s, b) => s + (b.elevationGainM || 0), 0));

  const validHrs = heartrate.filter((h): h is number => h !== null && h > 40);
  const avgHr = validHrs.length > 0 ? Math.round(validHrs.reduce((a, b) => a + b, 0) / validHrs.length) : null;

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
    decouplingPct: outdoor.decouplingPct,
    cpWindows,
    workBlocks: outdoor.workBlocks,
    streamPreview,
    zoneSeconds,
    stimulusClass: outdoor.stimulusClass,
    countsAsQuality: outdoor.countsAsQuality,
    writebackStatus: 'idle',
  };
}
