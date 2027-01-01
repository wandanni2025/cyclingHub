/**
 * Personal Physiological Response Fingerprint & Non-Obvious Blind-Spot Detector.
 *
 * Pure deterministic engine (<5ms, $0 LLM cost) that mines THIS specific rider's longitudinal history
 * to uncover non-obvious patterns a real 1-on-1 human coach notices:
 *  1. Personal HRV/RHR recovery half-life after hard/big sessions (24h vs 48h vs 72h)
 *  2. Easy-day grey-zone intensity creep ("轻松日悄悄骑快了") vs genuine Z2 EF gain
 *  3. Late-evening ride (>=21:00 finish) -> overnight RHR / HRV / sleep penalty
 *  4. Strength-to-ride interference (<48h before key/weekend ride) vs successful same-day pairing
 *  5. Logged-only sleep / fuel -> next-day cardiac drift / heavy-leg trigger ("只取记了的")
 *  6. Recent 4-Week Mon-Fri vs Sat-Sun TSS & Hours Comparative Ledger
 *  7. Workout structure preference & completion fingerprint
 */
import type {
  ActivityRecord,
  MealLogEntry,
  ScheduledWorkoutItem,
  StrengthActivityRecord,
  WellnessSnapshot,
} from '../../../src/types.ts';

export interface PersonalResponseFingerprint {
  recoveryHalfLifeHours: 24 | 48 | 72 | null;
  recoverySampleCount: number;
  recoveryHalfLifeSummaryZh: string | null;
  recoveryHalfLifeSummaryEn: string | null;

  greyZoneCreepDetected: boolean;
  greyZoneSummaryZh: string | null;
  greyZoneSummaryEn: string | null;

  lateRidePenaltyDetected: boolean;
  lateRideSummaryZh: string | null;
  lateRideSummaryEn: string | null;

  strengthSynergySummaryZh: string | null;
  strengthSynergySummaryEn: string | null;

  personalDriftTriggerZh: string | null;
  personalDriftTriggerEn: string | null;

  fourWeekSplitLedgerZh: string | null;
  fourWeekSplitLedgerEn: string | null;

  workoutPreferenceZh: string | null;
  workoutPreferenceEn: string | null;
}

const ISO_WD_ZH = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'];
const ISO_WD_EN = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MAIN_MEAL_SLOTS = new Set(['breakfast', 'lunch', 'dinner']);

function median(vals: number[]): number | null {
  if (!vals.length) return null;
  const s = [...vals].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function addDaysYmd(ymd: string, deltaDays: number): string {
  const ms = Date.parse(`${ymd.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(ms)) return ymd.slice(0, 10);
  return new Date(ms + deltaDays * 86_400_000).toISOString().slice(0, 10);
}

function daysBetween(olderYmd: string, newerYmd: string): number {
  const t1 = Date.parse(`${olderYmd.slice(0, 10)}T00:00:00Z`);
  const t2 = Date.parse(`${newerYmd.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(t1) || !Number.isFinite(t2)) return 999;
  return Math.round((t2 - t1) / 86_400_000);
}

function getIsoWeekday(ymd: string): number {
  const dt = new Date(`${ymd.slice(0, 10)}T00:00:00Z`);
  const d = dt.getUTCDay();
  return d === 0 ? 7 : d;
}

function getMondayOfWeek(ymd: string): string {
  const wd = getIsoWeekday(ymd);
  return addDaysYmd(ymd, -(wd - 1));
}

function isDayMealLogComplete(meals: MealLogEntry[] | undefined | null): boolean {
  if (!Array.isArray(meals) || meals.length < 2) return false;
  const mainSlots = new Set<string>();
  let totalKcal = 0;
  for (const m of meals) {
    if (!m) continue;
    if (MAIN_MEAL_SLOTS.has(m.slot)) mainSlots.add(m.slot);
    totalKcal += m.totalKcal || 0;
  }
  return mainSlots.size >= 2 && totalKcal >= 600;
}

export function buildPersonalResponseFingerprint(params: {
  activities: ActivityRecord[];
  wellnessRecent?: WellnessSnapshot[];
  strengthActivities?: StrengthActivityRecord[];
  nutritionLogs?: Record<string, MealLogEntry[]>;
  scheduledWorkouts?: ScheduledWorkoutItem[];
  ftp: number;
  weightKg: number;
  todayYmd: string;
  rhrBaseline: number | null;
  hrvBaseline: number | null;
  z2EfBaseline: number | null;
  habitualSleepHours: number;
}): PersonalResponseFingerprint {
  const safeFtp = Math.max(80, Number(params.ftp) || 200);
  const safeW = Math.max(35, Number(params.weightKg) || 65);
  const todayYmd = params.todayYmd.slice(0, 10);
  const rides90 = (params.activities || [])
    .filter((a) => a && typeof a.date === 'string' && a.movingSec >= 600)
    .filter((a) => {
      const d = daysBetween(a.date, todayYmd);
      return d >= 0 && d <= 90;
    })
    .sort((a, b) => b.date.localeCompare(a.date));

  const wellnessByDate = new Map<string, WellnessSnapshot>();
  for (const w of params.wellnessRecent || []) {
    if (w && typeof w.date === 'string') {
      wellnessByDate.set(w.date.slice(0, 10), w);
    }
  }

  // ── 1. Empirical Recovery Half-Life (24h / 48h / 72h) ──────────────────
  let recoveryHalfLifeHours: 24 | 48 | 72 | null = null;
  let recoverySampleCount = 0;
  let recoveryHalfLifeSummaryZh: string | null = null;
  let recoveryHalfLifeSummaryEn: string | null = null;

  if (params.hrvBaseline !== null || params.rhrBaseline !== null) {
    const dayLoadMap = new Map<string, { tss: number; kj: number; hasQuality: boolean }>();
    for (const r of rides90) {
      const d = r.date.slice(0, 10);
      const cur = dayLoadMap.get(d) || { tss: 0, kj: 0, hasQuality: false };
      cur.tss += r.tss || 0;
      cur.kj += r.workKj || 0;
      if (r.countsAsQuality || r.intensityFactor >= 0.84) cur.hasQuality = true;
      dayLoadMap.set(d, cur);
    }

    const reboundHours: number[] = [];
    const isRecovered = (w: WellnessSnapshot | undefined): boolean => {
      if (!w) return false;
      const hasHrv = params.hrvBaseline !== null && typeof w.hrv === 'number' && w.hrv > 5;
      const hasRhr = params.rhrBaseline !== null && typeof w.restingHr === 'number' && w.restingHr > 25;
      if (!hasHrv && !hasRhr) return false;
      const hrvOk = !hasHrv || (w.hrv as number) >= (params.hrvBaseline as number) * 0.94;
      const rhrOk = !hasRhr || (w.restingHr as number) <= (params.rhrBaseline as number) + 2;
      return hrvOk && rhrOk;
    };

    for (const [d, load] of dayLoadMap.entries()) {
      if (daysBetween(d, todayYmd) < 2) continue;
      const isHardStimulus = load.tss >= 135 || load.hasQuality || load.kj >= 1600;
      if (!isHardStimulus) continue;
      const w1 = wellnessByDate.get(addDaysYmd(d, 1));
      const w2 = wellnessByDate.get(addDaysYmd(d, 2));
      if (!w1 && !w2) continue;
      if (isRecovered(w1)) reboundHours.push(24);
      else if (isRecovered(w2)) reboundHours.push(48);
      else reboundHours.push(72);
    }

    if (reboundHours.length >= 2) {
      recoverySampleCount = reboundHours.length;
      const med = median(reboundHours) || 48;
      recoveryHalfLifeHours = med <= 30 ? 24 : med <= 54 ? 48 : 72;
      const tagZh =
        recoveryHalfLifeHours === 24
          ? '快恢复耐受型，强度次日可接常规稳态 Z2'
          : recoveryHalfLifeHours === 48
            ? '标准 48h 恢复节律，两堂硬课间留足 48h 即可满血'
            : '深负荷慢回血型，大课/强度后需留 48–72h 低强度吸收';
      const tagEn =
        recoveryHalfLifeHours === 24
          ? 'fast 24h rebounder'
          : recoveryHalfLifeHours === 48
            ? 'standard 48h recovery rhythm'
            : '72h deep-load recovery profile';
      recoveryHalfLifeSummaryZh = `个体实测回血指纹：统计近 ${recoverySampleCount} 次高强度/大负荷日，你的 HRV/静息心率平均约 ${recoveryHalfLifeHours}h 回到个人基线（${tagZh}）`;
      recoveryHalfLifeSummaryEn = `Personal recovery half-life (${recoverySampleCount} hard days): HRV/RHR typically rebounds in ~${recoveryHalfLifeHours}h (${tagEn})`;
    }
  }

  // ── 2. Easy-Day Grey-Zone Creep vs True Aerobic EF Gain ────────────────
  let greyZoneCreepDetected = false;
  let greyZoneSummaryZh: string | null = null;
  let greyZoneSummaryEn: string | null = null;

  const nonIntervalSteadyRides = rides90.filter((r) => {
    if (r.movingSec < 3300 || r.countsAsQuality) return false;
    const hasHardBlock = (r.workBlocks || []).some((b) => {
      const pct = b.pctFtp ?? ((b.avgWatts || 0) / safeFtp) * 100;
      return pct >= 86 && b.durationSec >= 180;
    });
    return !hasHardBlock;
  });
  const disciplinedEasy = nonIntervalSteadyRides.filter((r) => {
    const pct = (r.npWatts || r.avgWatts) / safeFtp;
    return pct >= 0.55 && pct <= 0.65;
  });
  const recentCrept = nonIntervalSteadyRides.filter((r) => {
    if (daysBetween(r.date, todayYmd) > 14) return false;
    const pct = (r.npWatts || r.avgWatts) / safeFtp;
    return pct >= 0.69 && pct <= 0.79;
  });

  if (disciplinedEasy.length >= 2 && recentCrept.length >= 1) {
    const easyW = Math.round(median(disciplinedEasy.map((r) => r.npWatts || r.avgWatts)) || safeFtp * 0.62);
    const easyPct = Math.round((easyW / safeFtp) * 100);
    const sample = recentCrept[0];
    const creptW = Math.round(sample.npWatts || sample.avgWatts);
    const creptPct = Math.round((creptW / safeFtp) * 100);
    const validHr = typeof sample.avgHr === 'number' && sample.avgHr >= 80 && sample.avgHr <= 190 ? Math.round(sample.avgHr) : null;
    const sampleEf = validHr ? Math.round((creptW / validHr) * 100) / 100 : null;
    const isGenuineLowHrEfGain =
      validHr !== null &&
      validHr <= 134 &&
      sampleEf !== null &&
      (params.z2EfBaseline === null || sampleEf >= params.z2EfBaseline + 0.04);

    if (isGenuineLowHrEfGain) {
      greyZoneSummaryZh = `有氧效率实测洞察：${sample.date.slice(5)} 骑 ${creptW}W(${creptPct}% FTP) 均心率仅 ${validHr}bpm（EF ${sampleEf}），说明纯有氧底盘在涨；但总消耗(${Math.round(sample.workKj)}kJ / ${Math.round(sample.tss)}TSS)高于常规轻松日(~${easyW}W)，重点大课前一天仍建议收在 ≤${Math.round(safeFtp * 0.64)}W 攒腿`;
      greyZoneSummaryEn = `Aerobic gain insight: ${sample.date.slice(5)} held ${creptW}W (${creptPct}% FTP) at just ${validHr}bpm (EF ${sampleEf}), though energy burn (${Math.round(sample.workKj)}kJ) exceeds routine easy days (~${easyW}W)`;
    } else {
      greyZoneCreepDetected = true;
      greyZoneSummaryZh = `反直觉习惯盲区（轻松日悄悄进灰区）：你按课表骑轻松日稳在 ~${easyW}W(${easyPct}% FTP)，但近两周（如 ${sample.date.slice(5)}「${sample.name.slice(0, 18)}」）不知不觉飘到 ${creptW}W(${creptPct}% FTP · ${Math.round(sample.tss)} TSS)——体感顺脚不觉得累，却容易偷走恢复滑向“中间灰区”`;
      greyZoneSummaryEn = `Easy-day grey-zone creep: disciplined easy rides sit at ~${easyW}W (${easyPct}% FTP), whereas ${sample.date.slice(5)} drifted up to ${creptW}W (${creptPct}% FTP, ${Math.round(sample.tss)} TSS), quietly eroding recovery`;
    }
  }

  // ── 3. Late-Evening Ride (>=21:00 CST finish) -> Overnight RHR/Sleep ───
  let lateRidePenaltyDetected = false;
  let lateRideSummaryZh: string | null = null;
  let lateRideSummaryEn: string | null = null;

  const recentLateRides = rides90
    .filter((r) => daysBetween(r.date, todayYmd) <= 21 && typeof r.startEpochSec === 'number' && r.startEpochSec > 0)
    .map((r) => {
      const endMsCst = ((r.startEpochSec as number) + (r.movingSec || 0)) * 1000 + 8 * 3600_000;
      const endDt = new Date(endMsCst);
      const endHour = endDt.getUTCHours();
      const endMin = endDt.getUTCMinutes();
      const endMinutesOfDay = endHour * 60 + endMin;
      const hhmm = `${String(endHour).padStart(2, '0')}:${String(endMin).padStart(2, '0')}`;
      return { ride: r, endMinutesOfDay, hhmm };
    })
    .filter((x) => x.endMinutesOfDay >= 21 * 60 || x.endMinutesOfDay <= 2 * 60);

  if (recentLateRides.length > 0) {
    const latestLate = recentLateRides[0];
    const nextW = wellnessByDate.get(addDaysYmd(latestLate.ride.date, 1));
    const rhrSpiked =
      nextW &&
      typeof nextW.restingHr === 'number' &&
      params.rhrBaseline !== null &&
      nextW.restingHr >= params.rhrBaseline + 2;
    const hrvDipped =
      nextW &&
      typeof nextW.hrv === 'number' &&
      params.hrvBaseline !== null &&
      nextW.hrv <= params.hrvBaseline * 0.92;
    if (rhrSpiked || hrvDipped || daysBetween(latestLate.ride.date, todayYmd) <= 2) {
      lateRidePenaltyDetected = Boolean(rhrSpiked || hrvDipped);
      const nextMorningClauseZh =
        rhrSpiked || hrvDipped
          ? `，次晨${nextW?.restingHr ? `静息心率升至 ${Math.round(nextW.restingHr)}bpm` : ''}${
              nextW?.hrv ? ` / HRV 降至 ${Math.round(nextW.hrv)}ms` : ''
            }（晚骑交感兴奋压不住前半夜心率）`
          : '';
      lateRideSummaryZh = `晚骑恢复关联：${latestLate.ride.date.slice(5)} 晚课骑到 ${latestLate.hhmm} 下车${nextMorningClauseZh}`;
      lateRideSummaryEn = `Late-ride recovery link: ${latestLate.ride.date.slice(5)} finished at ${latestLate.hhmm}${
        rhrSpiked || hrvDipped ? ', elevating next-morning RHR / suppressing HRV' : ''
      }`;
    }
  }

  // ── 4. Strength-to-Ride Synergy / Interference ─────────────────────────
  let strengthSynergySummaryZh: string | null = null;
  let strengthSynergySummaryEn: string | null = null;
  const legStrengths = (params.strengthActivities || [])
    .filter((s) => s && s.focus !== 'upper_core' && daysBetween(s.date, todayYmd) <= 35)
    .sort((a, b) => b.date.localeCompare(a.date));

  if (legStrengths.length > 0) {
    let conflictExample: { strDate: string; rideDate: string; rideName: string } | null = null;
    let sameDayHardExample: { date: string; wd: number } | null = null;

    for (const s of legStrengths) {
      const sameDayQuality = rides90.find(
        (r) => r.date.slice(0, 10) === s.date.slice(0, 10) && (r.countsAsQuality || r.tss >= 95)
      );
      if (sameDayQuality && !sameDayHardExample) {
        sameDayHardExample = { date: s.date.slice(0, 10), wd: getIsoWeekday(s.date) };
      }
      const impactedBigRide = rides90.find((r) => {
        const gap = daysBetween(s.date, r.date);
        return gap >= 1 && gap <= 2 && (r.movingSec >= 9000 || r.countsAsQuality || r.tss >= 140);
      });
      if (impactedBigRide && !conflictExample) {
        conflictExample = {
          strDate: s.date.slice(0, 10),
          rideDate: impactedBigRide.date.slice(0, 10),
          rideName: impactedBigRide.name.slice(0, 16),
        };
      }
    }

    if (conflictExample) {
      const strWd = ISO_WD_ZH[getIsoWeekday(conflictExample.strDate)];
      const rideWd = ISO_WD_ZH[getIsoWeekday(conflictExample.rideDate)];
      strengthSynergySummaryZh = `力量×骑行前车之鉴：${conflictExample.strDate.slice(5)}(${strWd}) 练下肢力量距离 ${conflictExample.rideDate.slice(5)}(${rideWd}) 大课不足 48h 易拖累腿感；优先把下肢力量与周中强度课合并同日（先骑后练隔 ≥4h，留 RIR 2–3 余力），给周末大课留足 72h，若当天跳过绝不次日补练`;
      strengthSynergySummaryEn = `Strength-ride synergy lesson: lower-body lifting on ${conflictExample.strDate.slice(5)} sat <48h before ${conflictExample.rideDate.slice(5)}'s key ride — pair legs same-day after mid-week quality (≥4h gap, RIR 2-3) to leave 72h before weekend long rides`;
    } else if (sameDayHardExample) {
      const wdZh = ISO_WD_ZH[sameDayHardExample.wd];
      const wdEn = ISO_WD_EN[sameDayHardExample.wd];
      strengthSynergySummaryZh = `力量×骑行默契节律：习惯在${wdZh}执行「骑行强度+力量同日（Hard days hard）」，为周末长课留足 72h 排酸窗口`;
      strengthSynergySummaryEn = `Strength-ride synergy: pairs mid-week quality + strength on ${wdEn} (hard days hard), leaving 72h recovery before weekend volume`;
    }
  }

  // ── 5. Logged-Only Drift / Heavy-Leg Trigger ("只取记了的") ───────────
  let personalDriftTriggerZh: string | null = null;
  let personalDriftTriggerEn: string | null = null;
  const driftOrHeavyRides = rides90.filter(
    (r) =>
      daysBetween(r.date, todayYmd) <= 60 &&
      r.movingSec >= 4200 &&
      ((typeof r.decouplingPct === 'number' && r.decouplingPct >= 6.0) || r.subjectiveFeel === 'heavy')
  );
  if (driftOrHeavyRides.length >= 2) {
    let lowSleepHits = 0;
    let loggedLowCarbHits = 0;
    const sleepCutoff = Math.round((params.habitualSleepHours - 0.8) * 10) / 10;
    const carbCutoffG = Math.round(safeW * 3.0);

    for (const r of driftOrHeavyRides) {
      const wDay = wellnessByDate.get(r.date.slice(0, 10));
      if (wDay && typeof wDay.sleepHours === 'number' && wDay.sleepHours > 1 && wDay.sleepHours <= sleepCutoff) {
        lowSleepHits++;
      }
      const prevDay = addDaysYmd(r.date, -1);
      const prevMeals = params.nutritionLogs?.[prevDay];
      if (isDayMealLogComplete(prevMeals)) {
        const prevCarbG = (prevMeals || []).reduce((s, m) => s + (m.carbG || 0), 0);
        if (prevCarbG < carbCutoffG) loggedLowCarbHits++;
      }
    }

    if (loggedLowCarbHits >= 2) {
      personalDriftTriggerZh = `个体实测掉瓦归因（基于完整记餐记录）：近 60 天你有 ${loggedLowCarbHits} 次心率漂移偏高或体感发沉，前一日已记全天碳水均低于 ${carbCutoffG}g`;
      personalDriftTriggerEn = `Personal drift trigger (from complete meal logs): ${loggedLowCarbHits} high-drift/heavy rides followed days with <${carbCutoffG}g logged carbs`;
    } else if (lowSleepHits >= 2) {
      personalDriftTriggerZh = `个体实测心率漂移指纹：近 60 天你有 ${lowSleepHits} 次后半程心率漂移 >6% 或体感偏沉，前一晚睡眠均不足 ${sleepCutoff}h`;
      personalDriftTriggerEn = `Personal drift trigger: ${lowSleepHits} high-drift/heavy sessions followed nights with ≤${sleepCutoff}h sleep`;
    }
  }

  // ── 6. Recent 4-Week Mon–Fri vs Sat–Sun Comparative TSS Ledger ─────────
  let fourWeekSplitLedgerZh: string | null = null;
  let fourWeekSplitLedgerEn: string | null = null;
  if (rides90.length >= 4) {
    const curMon = getMondayOfWeek(todayYmd);
    const weekStarts = [addDaysYmd(curMon, -21), addDaysYmd(curMon, -14), addDaysYmd(curMon, -7), curMon];
    const itemsZh: string[] = [];
    const itemsEn: string[] = [];
    for (const mon of weekStarts) {
      const sun = addDaysYmd(mon, 6);
      const wkRides = rides90.filter((r) => {
        const d = r.date.slice(0, 10);
        return d >= mon && d <= sun;
      });
      if (wkRides.length === 0 && mon !== curMon) continue;
      let wdSec = 0;
      let wdTss = 0;
      let weSec = 0;
      let weTss = 0;
      for (const r of wkRides) {
        if (getIsoWeekday(r.date) <= 5) {
          wdSec += r.movingSec || 0;
          wdTss += r.tss || 0;
        } else {
          weSec += r.movingSec || 0;
          weTss += r.tss || 0;
        }
      }
      const totalTss = Math.round(wdTss + weTss);
      const wdH = (wdSec / 3600).toFixed(1);
      const weH = (weSec / 3600).toFixed(1);
      const isCur = mon === curMon;
      itemsZh.push(
        `${isCur ? '本周至今' : `${mon.slice(5)}周`} 周中${wdH}h/${Math.round(wdTss)}TSS+周末${weH}h/${Math.round(weTss)}TSS(共${totalTss})`
      );
      itemsEn.push(
        `${isCur ? 'This wk' : `Wk ${mon.slice(5)}`} Mon-Fri ${wdH}h/${Math.round(wdTss)}TSS + Wknd ${weH}h/${Math.round(weTss)}TSS (${totalTss})`
      );
    }
    if (itemsZh.length >= 2) {
      fourWeekSplitLedgerZh = `近4周周中/周末真实负荷对账单（被质疑负荷高低时据此核实）：${itemsZh.join(' ｜ ')}`;
      fourWeekSplitLedgerEn = `4-week weekday/weekend TSS ledger: ${itemsEn.join(' | ')}`;
    }
  }

  // ── 7. Workout Structure Preference Fingerprint ────────────────────────
  let workoutPreferenceZh: string | null = null;
  let workoutPreferenceEn: string | null = null;
  const completedStructures: Record<string, { zh: string; en: string; count: number }> = {
    over_under: { zh: '高低交替拉扯(Over-Under)', en: 'Over-Under intervals', count: 0 },
    steady_ss_thr: { zh: '稳态甜区/持续阈值(2×20/3×15)', en: 'Sustained Sweet Spot/Threshold', count: 0 },
    microburst_vo2: { zh: '40/20·30/15与VO2间歇', en: '40/20 & VO2 repeats', count: 0 },
    long_late_tempo: { zh: '3–4h长骑+后程节奏/甜区', en: '3-4h endurance + late tempo/SS', count: 0 },
  };
  for (const r of rides90) {
    const nm = r.name || '';
    if (/over[- ]?under|过欠|高低|交替/i.test(nm)) completedStructures.over_under.count++;
    else if (r.movingSec >= 10200 && (r.intensityFactor >= 0.67 || /甜区|节奏|tempo|sweet|vo2/i.test(nm))) {
      completedStructures.long_late_tempo.count++;
    } else if (/40\/20|30\/15|vo2|摄氧|冲刺/i.test(nm)) completedStructures.microburst_vo2.count++;
    else if (r.countsAsQuality || /甜区|阈值|sweet\s*spot|threshold|2x20|3x12|3x15/i.test(nm)) {
      completedStructures.steady_ss_thr.count++;
    }
  }
  const topFavs = Object.values(completedStructures)
    .filter((x) => x.count >= 2)
    .sort((a, b) => b.count - a.count)
    .slice(0, 2);
  if (topFavs.length > 0) {
    workoutPreferenceZh = `高完赛偏好课型：${topFavs.map((f) => `${f.zh}(近90天完成${f.count}次)`).join('、')}`;
    workoutPreferenceEn = `High-compliance preferred formats: ${topFavs.map((f) => `${f.en} (${f.count}x)`).join(', ')}`;
  }

  return {
    recoveryHalfLifeHours,
    recoverySampleCount,
    recoveryHalfLifeSummaryZh,
    recoveryHalfLifeSummaryEn,
    greyZoneCreepDetected,
    greyZoneSummaryZh,
    greyZoneSummaryEn,
    lateRidePenaltyDetected,
    lateRideSummaryZh,
    lateRideSummaryEn,
    strengthSynergySummaryZh,
    strengthSynergySummaryEn,
    personalDriftTriggerZh,
    personalDriftTriggerEn,
    fourWeekSplitLedgerZh,
    fourWeekSplitLedgerEn,
    workoutPreferenceZh,
    workoutPreferenceEn,
  };
}
