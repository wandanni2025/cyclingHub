/**
 * Layer 1: Living Athlete Dossier & 3-Dimensional Chrono-Habit Profile Engine.
 * - Pure deterministic computation (<10ms, $0 LLM cost).
 * - Filters power-duration window boundary pollution (e.g., 50m climb plateau vs 60m coasting dilution).
 * - Computes 90d TIZ bottleneck, execution persona ("A+ doing, C resting"), 60d physiological baselines,
 *   chronic HR-at-same-power shift, and 3D Chrono-Habit Profile (weekly rhythm, fixed end-time anchor, personal sleep baseline).
 */
import type {
  ActivityRecord,
  CoachBrainState,
  CoachMemoryProfile,
  MealLogEntry,
  ScheduledWorkoutItem,
  StrengthActivityRecord,
  WellnessSnapshot,
} from '../../../src/types.ts';
import { buildRiderHabitProfile } from '../../engines/trainingAudit.ts';
import { computeRecoveryCapacityProfile } from '../../../src/utils/coachOpeningHook.ts';
import {
  buildPersonalResponseFingerprint,
  type PersonalResponseFingerprint,
} from './personalResponseModel.ts';

export interface ChronoHabitProfile {
  /** Dimension 1: Weekly frequency & stimulus rhythm */
  fixedRestDays: number[]; // ISO 1=Mon .. 7=Sun
  preferredQualityDays: number[];
  preferredLongDays: number[];
  weeklyRhythmSummaryZh: string;
  weeklyRhythmSummaryEn: string;

  /** Dimension 2: Daily start & fixed end-time anchor (drives meal timing & hard duration clamp) */
  slotType: 'early_morning' | 'evening_fixed_end' | 'daytime_flex';
  typicalStartHHMM: string | null;
  hardEndHHMM: string | null;
  typicalBedtimeHHMM: string | null;
  dailyWindowSummaryZh: string;
  dailyWindowSummaryEn: string;

  /** Dimension 3: Personal habitual sleep baseline (replaces rigid 8h dogma) */
  habitualSleepHours: number;
  lastNightSleepHours: number | null;
  sleepDebtHours: number;
  sleepRecoveryVerdict: 'green_personal_norm' | 'mild_debt' | 'significant_debt' | 'unknown';
  sleepSummaryZh: string;
  sleepSummaryEn: string;
}

export interface AthleteDossier {
  computedAt: string;
  physiology: {
    settingFtp: number;
    weightKg: number;
    wKg: number;
    windowPollutionDetected: boolean;
    trueSustainedPlateau: { durationMin: number; watts: number; pctFtp: number; rideName: string } | null;
    cp60Watts: number | null;
    cp20Watts: number | null;
    antiFalseEnduranceRuleZh: string | null;
  };
  structure: {
    rides90d: number;
    weeklyHours90d: number;
    qualityRides90d: number;
    estimatedTizPct90d: number | null;
    isHighVolumeLowTiz: boolean;
    restDayOverExecCount90d: number;
    isCantRestPersona: boolean;
    bottleneckHeadlineZh: string;
    bottleneckHeadlineEn: string;
    medianDecouplingPct: number | null;
  };
  baselines: {
    ctl: number;
    atl: number;
    tsb: number;
    recoveryTier: 'building' | 'trained' | 'high_volume';
    rhrBaseline: number | null;
    rhrLatest: number | null;
    hrvBaseline: number | null;
    hrvLatest: number | null;
    hrvDropPct: number | null;
    /** Multi-day longitudinal wellness trajectory (e.g. RHR 44->45->48->50 / HRV 51->43) */
    consecutiveRhrRiseDays: number;
    wellnessTrajectoryZh: string | null;
    wellnessTrajectoryEn: string | null;
    /** Chronic aerobic HR-at-same-power shift & Aerobic Efficiency (EF = NP/HR) trend */
    z2BaselineWatts: number | null;
    z2BaselineHr: number | null;
    z2RecentHr: number | null;
    chronicHrShiftBpm: number | null;
    z2EfBaseline: number | null;
    z2EfRecent: number | null;
    recent3dTss: number;
    recent7dTss: number;
  };
  biomechanics: {
    naturalThresholdCadence: number | null;
    lrBalanceBaseline: number | null;
    lrBalanceLatest: number | null;
    hasKneeHistory: boolean;
    hasHighSaltSweat: boolean;
    usesCreatine: boolean;
  };
  chrono: ChronoHabitProfile;
  responseFingerprint: PersonalResponseFingerprint;
}

const ISO_WD_ZH = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'];
const ISO_WD_EN = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function medianNum(vals: number[]): number | null {
  if (!vals.length) return null;
  const s = [...vals].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : Math.round(((s[mid - 1] + s[mid]) / 2) * 10) / 10;
}

function daysBetween(olderYmd: string, newerYmd: string): number {
  const t1 = Date.parse(`${olderYmd.slice(0, 10)}T00:00:00Z`);
  const t2 = Date.parse(`${newerYmd.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(t1) || !Number.isFinite(t2)) return 999;
  return Math.round((t2 - t1) / 86_400_000);
}

function parseWeekdayListFromText(text: string, keywordRegex: RegExp): number[] {
  const found: number[] = [];
  const map: Array<[RegExp, number]> = [
    [/周一|星期一|礼拜一/g, 1],
    [/周二|星期二|礼拜二/g, 2],
    [/周三|星期三|礼拜三/g, 3],
    [/周四|星期四|礼拜四/g, 4],
    [/周五|星期五|礼拜五/g, 5],
    [/周六|星期六|礼拜六/g, 6],
    [/周日|周天|星期日|星期天/g, 7],
  ];
  const clauses = text.split(/[，,。；;、\n]/);
  for (const clause of clauses) {
    if (!keywordRegex.test(clause)) continue;
    for (const [re, wd] of map) {
      if (re.test(clause) && !found.includes(wd)) found.push(wd);
    }
  }
  return found.sort((a, b) => a - b);
}

export function parseTimeToMinutes(hhmm: string): number | null {
  const m = hhmm.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

/**
 * Compute remaining minutes between a start clock (e.g. "20:15") and a fixed end anchor (e.g. "21:00").
 */
export function computeRemainingMinutesToAnchor(
  startHHMM: string | null | undefined,
  hardEndHHMM: string | null | undefined
): number | null {
  if (!startHHMM || !hardEndHHMM) return null;
  const s = parseTimeToMinutes(startHHMM);
  const e = parseTimeToMinutes(hardEndHHMM);
  if (s === null || e === null || e <= s) return null;
  return e - s;
}

export function buildAthleteDossier(params: {
  activities: ActivityRecord[];
  wellnessRecent?: WellnessSnapshot[];
  strengthActivities?: StrengthActivityRecord[];
  nutritionLogs?: Record<string, MealLogEntry[]>;
  scheduledWorkouts?: ScheduledWorkoutItem[];
  ftp: number;
  weightKg: number;
  todayYmd: string;
  coachMemory?: CoachMemoryProfile | null;
  coachBrain?: CoachBrainState | null;
}): AthleteDossier {
  const safeFtp = Math.max(80, Number(params.ftp) || 200);
  const safeW = Math.max(35, Number(params.weightKg) || 65);
  const todayYmd = params.todayYmd.slice(0, 10);
  const acts = [...(params.activities || [])].sort((a, b) => b.date.localeCompare(a.date));
  const rides90 = acts.filter((a) => {
    const d = daysBetween(a.date, todayYmd);
    return d >= 0 && d <= 90 && a.movingSec >= 600;
  });

  // Concatenate all human notes & confirmed brain facts for chrono/body signal parsing
  const factNotes = params.coachBrain
    ? Object.values(params.coachBrain.facts || {})
        .map((f) => `${f.summaryZh} ${f.summaryEn}`)
        .join('；')
    : '';
  const allNotes = `${params.coachMemory?.customNotes || ''}；${factNotes}`;

  // ── 1. Physiology & Long-Window Boundary Pollution Detection ──────────
  let best20 = 0;
  let best60 = 0;
  let bestPlateau: AthleteDossier['physiology']['trueSustainedPlateau'] = null;
  for (const r of rides90) {
    const w20 = r.cpWindows?.['20m']?.watts || 0;
    const w60 = r.cpWindows?.['60m']?.watts || 0;
    if (w20 > best20) best20 = w20;
    if (w60 > best60) best60 = w60;
    for (const blk of r.workBlocks || []) {
      const durMin = Math.round(blk.durationSec / 60);
      if (durMin >= 35 && durMin <= 58 && blk.avgWatts >= safeFtp * 0.92) {
        if (!bestPlateau || blk.avgWatts * durMin > bestPlateau.watts * bestPlateau.durationMin) {
          bestPlateau = {
            durationMin: durMin,
            watts: Math.round(blk.avgWatts),
            pctFtp: Math.round((blk.avgWatts / safeFtp) * 100),
            rideName: r.name,
          };
        }
      }
    }
  }
  const hasCorrectionFor60m = Boolean(
    params.coachBrain?.correctionLedger?.some((c) => c.active && c.topic === 'endurance_60m')
  );
  const windowPollutionDetected =
    hasCorrectionFor60m ||
    Boolean(
      bestPlateau &&
        best60 > 0 &&
        best60 < bestPlateau.watts * 0.92
    );
  const antiFalseEnduranceRuleZh = windowPollutionDetected
    ? bestPlateau
      ? `长窗去伪警报：实测连续 ${bestPlateau.durationMin} 分钟稳住 ${bestPlateau.watts}W（${bestPlateau.pctFtp}% FTP，来自「${bestPlateau.rideName}」），60m 窗口 ${best60}W 仅因路线坡长截断+下坡溜车稀释所致——续航完全扎实，严禁误判为「60 分钟持续输出/耐力短板」！`
      : '用户已纠错撤回：60 分钟窗口低值系路线坡长截断与下坡溜车边界污染所致，严禁诊断为 60 分钟续航短板！'
    : null;

  // ── 2. Structure & TIZ Bottleneck + "Can't Rest" Persona ────────────
  const totalSec90 = rides90.reduce((s, r) => s + r.movingSec, 0);
  const spanDays = rides90.length >= 2 ? Math.max(21, Math.min(90, daysBetween(rides90[rides90.length - 1].date, todayYmd) + 1)) : 28;
  const activeWeeks = Math.max(3, spanDays / 7);
  const weeklyHours90d = Math.round((totalSec90 / 3600 / activeWeeks) * 10) / 10;
  const qualityRides90d = rides90.filter((r) => r.countsAsQuality || r.intensityFactor >= 0.85).length;

  // Estimate effective TIZ (90–105% FTP) from zoneSeconds or workBlocks or IF proxy
  let tizSec = 0;
  let hasExplicitZones = false;
  for (const r of rides90) {
    if (r.zoneSeconds && (r.zoneSeconds.Z4 > 0 || r.zoneSeconds.Z2 > 0)) {
      hasExplicitZones = true;
      tizSec += (r.zoneSeconds.Z4 || 0) + (r.zoneSeconds.Z5 || 0) * 0.5;
    } else if ((r.workBlocks || []).length > 0) {
      for (const b of r.workBlocks) {
        const pct = b.pctFtp ?? Math.round((b.avgWatts / safeFtp) * 100);
        if (pct >= 88 && pct <= 110) tizSec += b.durationSec;
      }
    } else if (r.countsAsQuality || r.intensityFactor >= 0.85) {
      // Conservative estimate: ~38% of a quality ride's moving time is true TIZ
      tizSec += r.movingSec * 0.38;
    }
  }
  const estimatedTizPct90d =
    totalSec90 > 0 ? Math.round((tizSec / totalSec90) * 1000) / 10 : null;
  const isHighVolumeLowTiz =
    rides90.length >= 10 &&
    weeklyHours90d >= 8.0 &&
    estimatedTizPct90d !== null &&
    estimatedTizPct90d < 10.5;

  // Detect "A+ doing, C resting" persona: rides on typical low-frequency days (like Mon) at IF >= 0.68 for >= 60m
  const habit90 = buildRiderHabitProfile(rides90);
  const lowFreqWeekdays = new Set<number>();
  if (habit90) {
    for (let wd = 1; wd <= 7; wd++) {
      if ((habit90.perWeekdayFrequency[wd] || 0) <= 0.35) lowFreqWeekdays.add(wd);
    }
  }
  let restDayOverExecCount90d = 0;
  for (const r of rides90) {
    const dt = new Date(`${r.date}T00:00:00Z`);
    const wd = dt.getUTCDay() === 0 ? 7 : dt.getUTCDay();
    if (
      (lowFreqWeekdays.has(wd) || /恢复日|休息日|忍不住/i.test(r.name)) &&
      r.movingSec >= 3600 &&
      r.intensityFactor >= 0.68
    ) {
      restDayOverExecCount90d++;
    }
  }
  const isCantRestPersona = restDayOverExecCount90d >= 2;

  const validDecs = rides90
    .filter((r) => r.movingSec >= 4800 && typeof r.decouplingPct === 'number' && Number.isFinite(r.decouplingPct))
    .map((r) => r.decouplingPct as number);
  const medianDecouplingPct = medianNum(validDecs);

  let bottleneckHeadlineZh = '有氧与强度结构整体均衡';
  let bottleneckHeadlineEn = 'Balanced aerobic base and intensity mix';
  if (isHighVolumeLowTiz) {
    bottleneckHeadlineZh = `近 90 天有氧底盘很厚（周均 ${weeklyHours90d}h${medianDecouplingPct !== null ? `，长骑解耦仅 ${medianDecouplingPct}%` : ''}），但近 90 天有效阈值时间只占约 ${estimatedTizPct90d}%，九成都在轻松有氧区溜达——卡平台不是练得少，是近 90 天阈值时间偏少`;
    bottleneckHeadlineEn = `Strong 90d aerobic base (${weeklyHours90d}h/wk${medianDecouplingPct !== null ? `, ${medianDecouplingPct}% decoupling` : ''}), but effective 90d threshold time (TIZ) is only ~${estimatedTizPct90d}% — volume is high while threshold time is the true limiter`;
  } else if (rides90.length >= 6 && weeklyHours90d < 4.5) {
    bottleneckHeadlineZh = `近90天周均仅 ${weeklyHours90d}h，有氧底盘偏薄，优先稳定周频次与 Z2 容量`;
    bottleneckHeadlineEn = `Low 90d volume (${weeklyHours90d}h/wk) — prioritize consistent Z2 frequency before piling on intervals`;
  }

  // ── 3. Personal Physiological Baselines & Chronic HR-at-Same-Power ──
  const sortedW = [...(params.wellnessRecent || [])].sort((a, b) => a.date.localeCompare(b.date));
  const latestW = sortedW[sortedW.length - 1] || null;
  const rhrVals = sortedW.map((w) => w.restingHr).filter((v): v is number => typeof v === 'number' && v > 25);
  const hrvVals = sortedW.map((w) => w.hrv).filter((v): v is number => typeof v === 'number' && v > 5);
  const sleepVals = sortedW.map((w) => w.sleepHours).filter((v): v is number => typeof v === 'number' && v > 2);

  // Exclude today's potential anomaly from baseline when >= 5 samples exist
  const baseRhrPool = rhrVals.length >= 5 ? rhrVals.slice(0, -1) : rhrVals;
  const baseHrvPool = hrvVals.length >= 5 ? hrvVals.slice(0, -1) : hrvVals;
  const baseSleepPool = sleepVals.length >= 5 ? sleepVals.slice(0, -1) : sleepVals;

  const rhrBaseline = medianNum(baseRhrPool);
  const hrvBaseline = medianNum(baseHrvPool);
  const rhrLatest = latestW?.restingHr ?? null;
  const hrvLatest = latestW?.hrv ?? null;
  const hrvDropPct =
    hrvBaseline && hrvLatest ? Math.round(((hrvBaseline - hrvLatest) / hrvBaseline) * 100) : null;

  // Longitudinal 4-day RHR / HRV trajectory (mirrors Gemini's multi-day trend eye in 8c57ef7a)
  const recentW4 = sortedW.filter((w) => daysBetween(w.date, todayYmd) <= 6).slice(-4);
  const recentRhrs = recentW4
    .map((w) => (typeof w.restingHr === 'number' && w.restingHr > 25 ? Math.round(w.restingHr) : null))
    .filter((v): v is number => v !== null);
  const recentHrvs = recentW4
    .map((w) => (typeof w.hrv === 'number' && w.hrv > 5 ? Math.round(w.hrv) : null))
    .filter((v): v is number => v !== null);
  let consecutiveRhrRiseDays = 0;
  for (let i = recentRhrs.length - 1; i >= 1; i--) {
    if (recentRhrs[i] > recentRhrs[i - 1]) consecutiveRhrRiseDays++;
    else break;
  }
  const trajPartsZh: string[] = [];
  const trajPartsEn: string[] = [];
  if (recentHrvs.length >= 2) {
    trajPartsZh.push(`HRV ${recentHrvs.join('→')}ms${hrvBaseline ? `（常态 ${Math.round(hrvBaseline)}ms）` : ''}`);
    trajPartsEn.push(`HRV ${recentHrvs.join('->')}ms${hrvBaseline ? ` (norm ${Math.round(hrvBaseline)}ms)` : ''}`);
  }
  if (recentRhrs.length >= 2) {
    trajPartsZh.push(
      `静息心率 ${recentRhrs.join('→')}bpm${rhrBaseline ? `（常态 ${Math.round(rhrBaseline)}bpm）` : ''}${
        consecutiveRhrRiseDays >= 2 ? `（连续 ${consecutiveRhrRiseDays} 天抬升）` : ''
      }`
    );
    trajPartsEn.push(
      `RHR ${recentRhrs.join('->')}bpm${rhrBaseline ? ` (norm ${Math.round(rhrBaseline)}bpm)` : ''}${
        consecutiveRhrRiseDays >= 2 ? ` (${consecutiveRhrRiseDays}d consecutive rise)` : ''
      }`
    );
  }
  const wellnessTrajectoryZh = trajPartsZh.length > 0 ? `近几日恢复轨迹：${trajPartsZh.join(' · ')}` : null;
  const wellnessTrajectoryEn = trajPartsEn.length > 0 ? `Recent wellness trend: ${trajPartsEn.join(' | ')}` : null;

  const recCap = computeRecoveryCapacityProfile(acts, todayYmd, safeFtp, params.wellnessRecent);
  // Prefer true ICU wellness CTL/ATL when available (fixes truncated-history CTL 66 vs real 90 and TSB +5 vs -5!)
  const ctl =
    typeof latestW?.ctl === 'number' && latestW.ctl > 0
      ? Math.round(latestW.ctl)
      : Math.round(recCap.load.ctl || 0);
  const atl =
    typeof latestW?.atl === 'number' && latestW.atl > 0
      ? Math.round(latestW.atl)
      : Math.round(recCap.load.atl || 0);
  const tsb = Math.round(ctl - atl);
  const recoveryTier: AthleteDossier['baselines']['recoveryTier'] =
    ctl >= 60 ? 'high_volume' : ctl >= 35 ? 'trained' : 'building';

  // Chronic HR-at-same-power & Aerobic Efficiency (EF = NP / AvgHR) detector
  const z2Rides = rides90.filter(
    (r) =>
      r.movingSec >= 2400 &&
      r.avgWatts >= safeFtp * 0.58 &&
      r.avgWatts <= safeFtp * 0.76 &&
      typeof r.avgHr === 'number' &&
      r.avgHr >= 95 &&
      r.avgHr <= 190
  );
  const z2Recent = z2Rides.filter((r) => daysBetween(r.date, todayYmd) <= 14);
  const z2Base = z2Rides.filter((r) => {
    const d = daysBetween(r.date, todayYmd);
    return d > 14 && d <= 65;
  });
  let z2BaselineWatts: number | null = null;
  let z2BaselineHr: number | null = null;
  let z2RecentHr: number | null = null;
  let chronicHrShiftBpm: number | null = null;
  const z2EfRecent =
    z2Recent.length >= 1
      ? medianNum(
          z2Recent.map((r) => Math.round(((r.npWatts || r.avgWatts) / (r.avgHr as number)) * 100) / 100)
        )
      : null;
  const z2EfBaseline =
    z2Base.length >= 2
      ? medianNum(
          z2Base.map((r) => Math.round(((r.npWatts || r.avgWatts) / (r.avgHr as number)) * 100) / 100)
        )
      : null;
  if (z2Recent.length >= 2 && z2Base.length >= 2) {
    const baseW = medianNum(z2Base.map((r) => r.avgWatts));
    const recW = medianNum(z2Recent.map((r) => r.avgWatts));
    if (baseW && recW && Math.abs(recW - baseW) / baseW <= 0.1) {
      z2BaselineWatts = Math.round(baseW);
      z2BaselineHr = medianNum(z2Base.map((r) => r.avgHr as number));
      z2RecentHr = medianNum(z2Recent.map((r) => r.avgHr as number));
      if (z2BaselineHr !== null && z2RecentHr !== null) {
        chronicHrShiftBpm = Math.round((z2RecentHr - z2BaselineHr) * 10) / 10;
      }
    }
  }

  // ── 4. Biomechanics & Personal Body Signals ─────────────────────────
  const thrCads: number[] = [];
  const lrVals: number[] = [];
  for (const r of rides90) {
    if (typeof r.avgLrBalance === 'number' && r.avgLrBalance >= 30 && r.avgLrBalance <= 70) {
      lrVals.push(r.avgLrBalance);
    }
    for (const b of r.workBlocks || []) {
      if (typeof b.avgCadence === 'number' && b.avgCadence >= 60 && (b.pctFtp || 0) >= 88) {
        thrCads.push(b.avgCadence);
      }
    }
  }
  const naturalThresholdCadence = medianNum(thrCads);
  const lrBalanceLatest = lrVals.length > 0 ? lrVals[0] : null;
  const lrBalanceBaseline = lrVals.length >= 3 ? medianNum(lrVals.slice(1)) : lrVals.length > 0 ? 50.0 : null;
  const hasKneeHistory = /膝|髌股|骨髓水肿|半月板|knee|pfp/i.test(allNotes);
  const hasHighSaltSweat = /盐渍|盐分.{0,4}大|出汗.{0,4}(?:大|咸|多)|高盐汗|salty sweat/i.test(allNotes);
  const usesCreatine = /肌酸|creatine/i.test(allNotes);

  // ── 5. 3-Dimensional Chrono-Habit Profile ───────────────────────────
  // Dim 1: Weekly frequency & stimulus rhythm
  const explicitRestDays = parseWeekdayListFromText(allNotes, /休息|全休|不骑|rest/i);
  const explicitQualityDays = parseWeekdayListFromText(allNotes, /阈值|强度|甜区|间歇|VO2|threshold|quality/i);
  const explicitLongDays = parseWeekdayListFromText(allNotes, /长骑|长距离|拉练|户外爬坡|long/i);

  const inferredRestDays: number[] = [];
  const inferredQualityDays: number[] = [];
  const inferredLongDays: number[] = [];
  if (habit90) {
    // Count empirical quality rides per weekday across 90d
    const qualByWd: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0 };
    const ridesByWd: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0 };
    for (const r of rides90) {
      const dt = new Date(`${r.date.slice(0, 10)}T00:00:00Z`);
      const wd = dt.getUTCDay() === 0 ? 7 : dt.getUTCDay();
      ridesByWd[wd]++;
      if (r.countsAsQuality || r.intensityFactor >= 0.83) qualByWd[wd]++;
    }
    for (let wd = 1; wd <= 7; wd++) {
      const freq = habit90.perWeekdayFrequency[wd] || 0;
      const typMin = habit90.perWeekdayTypicalMin[wd] || 0;
      if (freq < 0.25) inferredRestDays.push(wd);
      if (freq >= 0.38 && typMin >= 145) inferredLongDays.push(wd);
      if (ridesByWd[wd] >= 2 && qualByWd[wd] / ridesByWd[wd] >= 0.45 && freq >= 0.34) {
        inferredQualityDays.push(wd);
      }
    }
    if (inferredLongDays.length === 0 && habit90.primaryLongDayWeekday) {
      inferredLongDays.push(habit90.primaryLongDayWeekday);
    }
  }
  const fixedRestDays = explicitRestDays.length > 0 ? explicitRestDays : inferredRestDays;
  const preferredQualityDays =
    explicitQualityDays.length > 0 ? explicitQualityDays : inferredQualityDays;
  const preferredLongDays =
    explicitLongDays.length > 0 ? explicitLongDays : inferredLongDays;

  const rhythmPartsZh: string[] = [];
  const rhythmPartsEn: string[] = [];
  if (fixedRestDays.length > 0) {
    rhythmPartsZh.push(`${fixedRestDays.map((d) => ISO_WD_ZH[d]).join('/')}习惯休息`);
    rhythmPartsEn.push(`Rest on ${fixedRestDays.map((d) => ISO_WD_EN[d]).join('/')}`);
  }
  if (habit90) {
    const activeDayTagsZh: string[] = [];
    const activeDayTagsEn: string[] = [];
    for (let wd = 1; wd <= 7; wd++) {
      if (fixedRestDays.includes(wd)) continue;
      if ((habit90.perWeekdayFrequency[wd] || 0) >= 0.35 && (habit90.perWeekdayTypicalMin[wd] || 0) >= 35) {
        const mins = habit90.perWeekdayTypicalMin[wd];
        const durTag = mins >= 120 && mins % 30 === 0 ? `${mins / 60}h` : `${mins}m`;
        activeDayTagsZh.push(`${ISO_WD_ZH[wd]}~${durTag}`);
        activeDayTagsEn.push(`${ISO_WD_EN[wd]}~${durTag}`);
      }
    }
    if (activeDayTagsZh.length > 0) {
      rhythmPartsZh.push(`常骑时长(${activeDayTagsZh.join('、')})`);
      rhythmPartsEn.push(`Typical durations(${activeDayTagsEn.join(', ')})`);
    }
  }
  if (preferredQualityDays.length > 0) {
    rhythmPartsZh.push(`${preferredQualityDays.map((d) => ISO_WD_ZH[d]).join('/')}常排强度/阈值`);
    rhythmPartsEn.push(`Quality on ${preferredQualityDays.map((d) => ISO_WD_EN[d]).join('/')}`);
  }
  if (preferredLongDays.length > 0) {
    rhythmPartsZh.push(`${preferredLongDays.map((d) => ISO_WD_ZH[d]).join('/')}习惯长骑`);
    rhythmPartsEn.push(`Long ride on ${preferredLongDays.map((d) => ISO_WD_EN[d]).join('/')}`);
  }

  // Dim 2: Daily start & fixed end-time anchor
  let slotType: ChronoHabitProfile['slotType'] = 'daytime_flex';
  let typicalStartHHMM: string | null = null;
  let hardEndHHMM: string | null = null;
  let typicalBedtimeHHMM: string | null = null;

  const eveningRange = allNotes.match(/(?:晚[上间]?|周中)?\s*(1[89]|20|7|8)[:：点]?(\d{2})?\s*[-–~到至]\s*(2[012]|9|10)[:：点]?(\d{2})?/);
  const earlyRange = allNotes.match(/(?:早[上晨起]?|晨练|工作日)?\s*(0?[56])[:：点](\d{2})?\s*[-–~到至]\s*(0?[678])[:：点](\d{2})?/);
  const bedtimeMatch = allNotes.match(/(2[123]|1[01])[:：点](30|00|半)?\s*(?:睡觉|入睡|睡)/);

  if (bedtimeMatch) {
    let bh = Number(bedtimeMatch[1]);
    if (bh <= 12) bh += 12;
    const bm = bedtimeMatch[2] === '半' ? '30' : bedtimeMatch[2] || '00';
    typicalBedtimeHHMM = `${String(bh).padStart(2, '0')}:${bm}`;
  }
  if (eveningRange && /晚|19|20|21|9点/.test(eveningRange[0])) {
    let sh = Number(eveningRange[1]);
    let eh = Number(eveningRange[3]);
    if (sh < 12) sh += 12;
    if (eh < 12) eh += 12;
    typicalStartHHMM = `${String(sh).padStart(2, '0')}:${eveningRange[2] || '00'}`;
    hardEndHHMM = `${String(eh).padStart(2, '0')}:${eveningRange[4] || '00'}`;
    slotType = 'evening_fixed_end';
  } else if (earlyRange) {
    const sh = Number(earlyRange[1]);
    const eh = Number(earlyRange[3]);
    typicalStartHHMM = `${String(sh).padStart(2, '0')}:${earlyRange[2] || '00'}`;
    hardEndHHMM = `${String(eh).padStart(2, '0')}:${earlyRange[4] || '00'}`;
    slotType = 'early_morning';
  } else {
    // Fallback: infer from startEpochSec of weekday rides (UTC+8)
    const wdStartHours: number[] = [];
    for (const r of rides90) {
      if (!r.startEpochSec) continue;
      const cn = new Date((r.startEpochSec + 8 * 3600) * 1000);
      const wd = cn.getUTCDay();
      if (wd >= 1 && wd <= 5) wdStartHours.push(cn.getUTCHours());
    }
    const medH = medianNum(wdStartHours);
    if (medH !== null && medH <= 7) {
      slotType = 'early_morning';
      typicalStartHHMM = `${String(Math.floor(medH)).padStart(2, '0')}:30`;
      hardEndHHMM = '07:30';
    } else if (medH !== null && medH >= 18) {
      slotType = 'evening_fixed_end';
      typicalStartHHMM = `${String(Math.floor(medH)).padStart(2, '0')}:00`;
      hardEndHHMM = `${String(Math.min(22, Math.floor(medH) + 2)).padStart(2, '0')}:00`;
    }
  }

  const dailyWindowSummaryZh =
    slotType === 'evening_fixed_end'
      ? `周中固定晚课 ${typicalStartHHMM || '19:00'}–${hardEndHHMM || '21:00'}（${hardEndHHMM || '21:00'}硬收工${typicalBedtimeHHMM ? `，${typicalBedtimeHHMM}入睡` : ''}）`
      : slotType === 'early_morning'
        ? `工作日晨练窗口 ${typicalStartHHMM || '05:30'}–${hardEndHHMM || '07:00'}（到点硬收工）`
        : '训练时段弹性';
  const dailyWindowSummaryEn =
    slotType === 'evening_fixed_end'
      ? `Weekday evening rider ${typicalStartHHMM || '19:00'}–${hardEndHHMM || '21:00'} (hard stop ${hardEndHHMM || '21:00'}${typicalBedtimeHHMM ? `, bed ${typicalBedtimeHHMM}` : ''})`
      : slotType === 'early_morning'
        ? `Early-morning rider ${typicalStartHHMM || '05:30'}–${hardEndHHMM || '07:00'}`
        : 'Flexible daily ride window';

  // Dim 3: Personal habitual sleep baseline
  const explicitSleepMatch = allNotes.match(/(?:习惯|常态|平时).{0,4}睡\s*(\d(?:\.\d)?)\s*(?:小时|h)/i);
  const explicitSleep = explicitSleepMatch ? Number(explicitSleepMatch[1]) : null;
  const medianWellnessSleep = medianNum(baseSleepPool);
  const habitualSleepHours =
    explicitSleep && explicitSleep >= 5 && explicitSleep <= 10
      ? explicitSleep
      : medianWellnessSleep ?? 7.2;
  const lastNightSleepHours = latestW?.sleepHours ?? null;
  const sleepDebtHours =
    lastNightSleepHours !== null
      ? Math.max(0, Math.round((habitualSleepHours - lastNightSleepHours) * 10) / 10)
      : 0;
  const sleepRecoveryVerdict: ChronoHabitProfile['sleepRecoveryVerdict'] =
    lastNightSleepHours === null
      ? 'unknown'
      : sleepDebtHours <= 0.35
        ? 'green_personal_norm'
        : sleepDebtHours <= 1.1
          ? 'mild_debt'
          : 'significant_debt';

  // hrvDropPct = (baseline - latest) / baseline * 100, so POSITIVE means HRV dropped below norm!
  const hasHrvDip = hrvDropPct !== null && hrvDropPct >= 6;
  const sleepSummaryZh =
    lastNightSleepHours !== null
      ? sleepRecoveryVerdict === 'green_personal_norm'
        ? hasHrvDip
          ? `个人常态睡眠基线 ${habitualSleepHours}h，昨晚 ${lastNightSleepHours}h 睡眠达标，但今早 HRV(${hrvLatest}ms) 较常态(${hrvBaseline}ms) 偏低 ${hrvDropPct}%`
          : `个人常态睡眠基线 ${habitualSleepHours}h，昨晚 ${lastNightSleepHours}h 达标（恢复绿灯）`
        : `个人常态睡眠基线 ${habitualSleepHours}h，昨晚仅 ${lastNightSleepHours}h（欠账 ${sleepDebtHours}h）`
      : `个人习惯睡眠基线约 ${habitualSleepHours}h`;
  const sleepSummaryEn =
    lastNightSleepHours !== null
      ? sleepRecoveryVerdict === 'green_personal_norm'
        ? `Personal sleep norm ${habitualSleepHours}h; last night ${lastNightSleepHours}h meets personal baseline (green)`
        : `Personal sleep norm ${habitualSleepHours}h; last night ${lastNightSleepHours}h (${sleepDebtHours}h sleep debt)`
      : `Personal sleep baseline ~${habitualSleepHours}h`;

  const responseFingerprint = buildPersonalResponseFingerprint({
    activities: acts,
    wellnessRecent: params.wellnessRecent,
    strengthActivities: params.strengthActivities,
    nutritionLogs: params.nutritionLogs,
    scheduledWorkouts: params.scheduledWorkouts,
    ftp: safeFtp,
    weightKg: safeW,
    todayYmd,
    rhrBaseline,
    hrvBaseline,
    z2EfBaseline,
    habitualSleepHours,
  });

  return {
    computedAt: new Date().toISOString(),
    physiology: {
      settingFtp: safeFtp,
      weightKg: safeW,
      wKg: Math.round((safeFtp / safeW) * 100) / 100,
      windowPollutionDetected,
      trueSustainedPlateau: bestPlateau,
      cp60Watts: best60 > 0 ? best60 : null,
      cp20Watts: best20 > 0 ? best20 : null,
      antiFalseEnduranceRuleZh,
    },
    structure: {
      rides90d: rides90.length,
      weeklyHours90d,
      qualityRides90d,
      estimatedTizPct90d: hasExplicitZones || tizSec > 0 ? estimatedTizPct90d : null,
      isHighVolumeLowTiz,
      restDayOverExecCount90d,
      isCantRestPersona,
      bottleneckHeadlineZh,
      bottleneckHeadlineEn,
      medianDecouplingPct,
    },
    baselines: {
      ctl,
      atl,
      tsb,
      recoveryTier,
      rhrBaseline,
      rhrLatest,
      hrvBaseline,
      hrvLatest,
      hrvDropPct,
      consecutiveRhrRiseDays,
      wellnessTrajectoryZh,
      wellnessTrajectoryEn,
      z2BaselineWatts,
      z2BaselineHr,
      z2RecentHr,
      chronicHrShiftBpm,
      z2EfBaseline,
      z2EfRecent,
      recent3dTss: Math.round(recCap.load.tss3d || 0),
      recent7dTss: Math.round(recCap.load.tss7d || 0),
    },
    biomechanics: {
      naturalThresholdCadence,
      lrBalanceBaseline,
      lrBalanceLatest,
      hasKneeHistory,
      hasHighSaltSweat,
      usesCreatine,
    },
    chrono: {
      fixedRestDays,
      preferredQualityDays,
      preferredLongDays,
      weeklyRhythmSummaryZh: rhythmPartsZh.join(' · ') || '暂未固化固定周节律',
      weeklyRhythmSummaryEn: rhythmPartsEn.join(' · ') || 'Flexible weekly rhythm',
      slotType,
      typicalStartHHMM,
      hardEndHHMM,
      typicalBedtimeHHMM,
      dailyWindowSummaryZh,
      dailyWindowSummaryEn,
      habitualSleepHours,
      lastNightSleepHours,
      sleepDebtHours,
      sleepRecoveryVerdict,
      sleepSummaryZh,
      sleepSummaryEn,
    },
    responseFingerprint,
  };
}
