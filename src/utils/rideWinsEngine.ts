/**
 * Ride Execution Wins & Training Emotional-Value Spotlight Engine.
 *
 * Pure deterministic TypeScript ($0 LLM cost, <0.5ms per ride) shared across
 * Dashboard Opening Hook, Recent Rides list, Single-Ride Modal, 7-Day Payoff,
 * and backend AI Coach prompts.
 *
 * Principle: Never give empty flattery ("Great job!"). Spot real, earned
 * physiological & execution wins from telemetry + 90-day history and amplify
 * WHY they matter so serious cyclists feel genuinely seen.
 */
import type { ActivityRecord } from '../types.ts';

export interface RideExecutionWin {
  id:
    | 'pr_90d'
    | 'ef_gain'
    | 'interval_grit'
    | 'late_hold'
    | 'z2_discipline'
    | 'biggest_work_90d'
    | 'fresh_absorption';
  tone: 'gold' | 'emerald';
  badgeZh: string;
  badgeEn: string;
  praiseZh: string;
  praiseEn: string;
  openingClauseZh: string;
  openingClauseEn: string;
}

export interface RideWinsReport {
  wins: RideExecutionWin[];
  topSpotlightZh: string | null;
  topSpotlightEn: string | null;
  openingClauseZh: string | null;
  openingClauseEn: string | null;
}

function parseYmdMs(ymd: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec((ymd || '').slice(0, 10));
  if (!m) return NaN;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function daysBetween(laterYmd: string, earlierYmd: string): number {
  const a = parseYmdMs(laterYmd);
  const b = parseYmdMs(earlierYmd);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 999;
  return Math.round((a - b) / 86_400_000);
}

const PR_WINDOWS: ReadonlyArray<{
  key: string;
  zh: string;
  badgeWindowZh: string;
  en: string;
  minPctFtp: number;
}> = [
  { key: '1200', zh: '20 分钟', badgeWindowZh: '20分钟', en: '20m', minPctFtp: 0.78 },
  { key: '300', zh: '5 分钟', badgeWindowZh: '5分钟', en: '5m', minPctFtp: 0.9 },
  { key: '3600', zh: '60 分钟', badgeWindowZh: '1小时', en: '60m', minPctFtp: 0.7 },
  { key: '60', zh: '1 分钟', badgeWindowZh: '1分钟', en: '1m', minPctFtp: 1.15 },
  { key: '5', zh: '5 秒冲刺', badgeWindowZh: '5秒冲刺', en: '5s', minPctFtp: 1.75 },
];

export function detectRideExecutionWins(
  act: ActivityRecord,
  allActivities: ActivityRecord[] = [],
  ftp = 200
): RideWinsReport {
  if (!act) {
    return {
      wins: [],
      topSpotlightZh: null,
      topSpotlightEn: null,
      openingClauseZh: null,
      openingClauseEn: null,
    };
  }

  const safeFtp = Math.max(80, ftp || 200);
  const actDate = (act.date || '').slice(0, 10);
  const prior90d = (allActivities || []).filter((other) => {
    if (!other || other.id === act.id || !other.date) return false;
    const oDate = other.date.slice(0, 10);
    if (oDate > actDate) return false;
    if (
      oDate === actDate &&
      act.startEpochSec &&
      other.startEpochSec &&
      other.startEpochSec > act.startEpochSec
    ) {
      return false;
    }
    const age = daysBetween(actDate, oDate);
    return age >= 0 && age <= 90;
  });

  const wins: RideExecutionWin[] = [];

  // 1. 90-Day Power Curve Breakthrough (20m / 5m / 60m / 1m / 5s)
  if (prior90d.length >= 3 && act.cpWindows) {
    for (const winSpec of PR_WINDOWS) {
      const curW = Math.round(Number(act.cpWindows[winSpec.key]?.watts || 0));
      if (curW < Math.round(safeFtp * winSpec.minPctFtp)) continue;
      let maxPriorW = 0;
      let priorWithWindow = 0;
      for (const p of prior90d) {
        const pw = Math.round(Number(p.cpWindows?.[winSpec.key]?.watts || 0));
        if (pw > 0) {
          priorWithWindow++;
          if (pw > maxPriorW) maxPriorW = pw;
        }
      }
      if (priorWithWindow >= 3 && curW >= maxPriorW + 2) {
        const delta = curW - maxPriorW;
        wins.push({
          id: 'pr_90d',
          tone: 'gold',
          badgeZh: `近90天${winSpec.badgeWindowZh}新高 ${curW}W`,
          badgeEn: `90d ${winSpec.en} Best ${curW}W`,
          praiseZh: `这场 ${winSpec.zh}持续功率达到 ${curW}W（比近 90 天原纪录再涨 +${delta}W），这是实打实的实力突破！`,
          praiseEn: `Hit a new 90-day ${winSpec.en} best of ${curW}W (+${delta}W over your prior peak) — real fitness gain in the bank!`,
          openingClauseZh: `${winSpec.zh}输出 ${curW}W 刷新你近 90 天新高（+${delta}W），这波进步很扎实`,
          openingClauseEn: `smashed a new 90-day ${winSpec.en} peak at ${curW}W (+${delta}W)`,
        });
        break; // Highlight the single most prestigious PR window cleanly
      }
    }
  }

  // 2. Aerobic Efficiency Breakthrough: Lower HR at Same Watts vs 90d Similar Aerobic Rides
  if (
    !act.countsAsQuality &&
    act.movingSec >= 2400 &&
    act.npWatts >= 85 &&
    act.avgHr &&
    act.avgHr >= 95 &&
    act.intensityFactor >= 0.54 &&
    act.intensityFactor <= 0.78
  ) {
    const peers = prior90d.filter(
      (p) =>
        !p.countsAsQuality &&
        p.movingSec >= 2100 &&
        p.npWatts > 0 &&
        Math.abs(p.npWatts - act.npWatts) <= 14 &&
        p.avgHr &&
        p.avgHr >= 95
    );
    if (peers.length >= 3) {
      const avgPeerHr =
        peers.reduce((s, p) => s + Number(p.avgHr || 0), 0) / peers.length;
      const hrDrop = Math.round(avgPeerHr - act.avgHr);
      if (hrDrop >= 3) {
        const w = Math.round(act.npWatts);
        wins.push({
          id: 'ef_gain',
          tone: 'emerald',
          badgeZh: `同功率心率低 ${hrDrop} 次`,
          badgeEn: `−${hrDrop} bpm @ ~${w}W`,
          praiseZh: `同样 ~${w}W 有氧功率，这场平均心率（${Math.round(act.avgHr)} 次/分）比你近 90 天同强度常态低了 ${hrDrop} 次，有氧耐力正在肉眼可见变强！`,
          praiseEn: `At ~${w}W aerobic output, your HR (${Math.round(act.avgHr)} bpm) ran ${hrDrop} bpm lower than your 90-day norm — clear proof your aerobic engine is deepening!`,
          openingClauseZh: `同样 ~${w}W 功率下心率比近期常态低了 ${hrDrop} 次/分，有氧底子明显更扎实了`,
          openingClauseEn: `heart rate ran ${hrDrop} bpm lower at ~${w}W than your recent norm — aerobic base is clearly growing`,
        });
      }
    }
  }

  // 3. Interval Grit: Negative Split or Zero-Fade Across Quality Work Blocks
  //    (Guard against praising knee-compensating cadence collapse!)
  const hasKneeOrCadenceRedline = (() => {
    if (typeof act.avgLrBalance === 'number' && (act.avgLrBalance < 45.5 || act.avgLrBalance > 54.5)) {
      return true;
    }
    const blks = act.workBlocks || [];
    if (blks.length >= 2) {
      const c0 = blks[0]?.avgCadence;
      const cLast = blks[blks.length - 1]?.avgCadence;
      if (typeof c0 === 'number' && typeof cLast === 'number' && c0 - cLast >= 11) {
        return true;
      }
    }
    return false;
  })();

  const qualityBlocks = (act.workBlocks || []).filter(
    (b) =>
      b &&
      b.durationSec >= 180 &&
      ((b.pctFtp ?? (b.avgWatts / safeFtp) * 100) >= 84 || b.avgWatts >= safeFtp * 0.84)
  );
  if (qualityBlocks.length >= 2 && !hasKneeOrCadenceRedline) {
    const firstB = qualityBlocks[0];
    const lastB = qualityBlocks[qualityBlocks.length - 1];
    const firstW = Math.round(firstB.avgWatts);
    const lastW = Math.round(lastB.avgWatts);
    if (firstW > 0 && lastW >= Math.round(firstW * 0.98)) {
      const isNegSplit = lastW >= firstW + 3;
      wins.push({
        id: 'interval_grit',
        tone: isNegSplit ? 'gold' : 'emerald',
        badgeZh: isNegSplit
          ? `${qualityBlocks.length}组间歇越踩越强`
          : `${qualityBlocks.length}组间歇全程稳住`,
        badgeEn: isNegSplit
          ? `Negative Split ${firstW}→${lastW}W`
          : `${qualityBlocks.length} Intervals Steady`,
        praiseZh: isNegSplit
          ? `${qualityBlocks.length} 组主课从第一组 ${firstW}W 一路稳步升到最后一组 ${lastW}W，前半程沉得住气、后半程发得出功率，配速节奏非常成熟！`
          : `${qualityBlocks.length} 组高强度间歇从头到尾功率都没掉（最后一组稳在 ${lastW}W），每一组训练效果都吃得很透！`,
        praiseEn: isNegSplit
          ? `Negative-split your ${qualityBlocks.length} key blocks from ${firstW}W up to ${lastW}W — disciplined early pacing and gritty late execution!`
          : `Held all ${qualityBlocks.length} quality blocks with virtually zero power fade (finishing at ${lastW}W) — high-value stimulus banked!`,
        openingClauseZh: isNegSplit
          ? `${qualityBlocks.length} 组间歇从 ${firstW}W 越踩越稳升到 ${lastW}W，配速与后程耐力很漂亮`
          : `${qualityBlocks.length} 组间歇全程稳稳拿下没掉功率（末组稳在 ${lastW}W），完成质量很高`,
        openingClauseEn: isNegSplit
          ? `negative-split ${qualityBlocks.length} intervals from ${firstW}W to ${lastW}W`
          : `nailed all ${qualityBlocks.length} quality blocks with zero power fade (${lastW}W last set)`,
      });
    }
  }

  // 4. Textbook Steady Z2 Pacing Discipline (Low HR Drift, or Outdoor Smooth Power)
  const dec =
    typeof act.decouplingPct === 'number' && Number.isFinite(act.decouplingPct)
      ? Math.round(act.decouplingPct * 10) / 10
      : null;
  const vi =
    act.avgWatts > 20 && act.npWatts > 20
      ? Math.round((act.npWatts / act.avgWatts) * 100) / 100
      : null;
  const isLikelyIndoorErg = /\b(zwift|trainerroad|mywhoosh|rouvy|erg)\b/i.test(act.name || '');
  const hasLowDec = dec !== null && dec >= -3 && dec <= 3.5;
  const hasOutdoorSmoothPacing =
    !isLikelyIndoorErg &&
    vi !== null &&
    vi <= 1.04 &&
    act.movingSec >= 4500 &&
    act.intensityFactor >= 0.55 &&
    act.intensityFactor <= 0.77;
  if (!act.countsAsQuality && act.movingSec >= 2700 && (hasLowDec || hasOutdoorSmoothPacing)) {
    const hasTightVi = vi !== null && vi <= 1.04;
    wins.push({
      id: 'z2_discipline',
      tone: 'emerald',
      badgeZh: hasLowDec ? '有氧心率很稳' : '全程配速很稳',
      badgeEn: hasLowDec ? 'Steady Aerobic HR' : 'Smooth Aerobic Pacing',
      praiseZh:
        hasLowDec && hasTightVi
          ? `有氧骑行最难的就是忍住不乱冲——这场全程功率平稳、后半程心率几乎没有漂移（仅 ${dec}%），是非常扎实的有氧耐力骑法。`
          : hasLowDec
            ? `骑到后半程心率漂移仅 ${dec}%，说明这档有氧强度对你来说很从容，耐力底子相当扎实。`
            : `户外长距离全程配速波动很小，没有忽快忽慢乱耗体力，有氧节奏控制得很成熟。`,
      praiseEn:
        hasLowDec && hasTightVi
          ? `Holding back surges on endurance rides is a skill — smooth power with just ${dec}% HR drift is textbook aerobic discipline.`
          : hasLowDec
            ? `HR drift stayed rock-solid at ${dec}%, showing strong aerobic durability throughout.`
            : `Kept smooth, steady endurance power without burning unnecessary matches.`,
      openingClauseZh: hasLowDec
        ? `全程心率非常平稳（漂移仅 ${dec}%），有氧节奏控制得很漂亮`
        : `全程配速平稳不乱冲，有氧节奏控制得很扎实`,
      openingClauseEn: hasLowDec
        ? `HR drift stayed rock-solid at ${dec}% — textbook aerobic pacing`
        : `endurance pacing stayed smooth and disciplined throughout`,
    });
  }

  // 5. Late-Ride Durability Hold (after >=75m riding, still hitting >=85% FTP block)
  if (
    act.movingSec >= 4500 &&
    !hasKneeOrCadenceRedline &&
    !wins.some((w) => w.id === 'interval_grit')
  ) {
    const lateStrong = (act.workBlocks || []).find(
      (b) =>
        b &&
        b.placement === 'late' &&
        b.durationSec >= 300 &&
        (b.pctFtp ?? (b.avgWatts / safeFtp) * 100) >= 85
    );
    if (lateStrong) {
      const mins = Math.round(lateStrong.durationSec / 60);
      const pct = Math.round(lateStrong.pctFtp ?? (lateStrong.avgWatts / safeFtp) * 100);
      const w = Math.round(lateStrong.avgWatts);
      wins.push({
        id: 'late_hold',
        tone: 'emerald',
        badgeZh: `后程${mins}分钟功率没掉`,
        badgeEn: `Strong Late ${mins}m Hold`,
        praiseZh: `骑到后半程消耗不少体力后，依然能稳稳维持 ${mins} 分钟 ${w}W（约 ${pct}% FTP）高输出，后程抗疲劳能力很扎实！`,
        praiseEn: `Deep into the ride you still held ${mins}m at ${w}W (${pct}% FTP) — serious late-ride durability!`,
        openingClauseZh: `骑到后半程还能稳稳维持 ${mins} 分钟 ${w}W 输出，后程耐力真不错`,
        openingClauseEn: `still held ${mins}m @ ${w}W (${pct}% FTP) late in the ride — strong durability`,
      });
    }
  }

  // 6. 90-Day Highest Single-Ride Work (kJ) Ceiling
  if (prior90d.length >= 4 && act.workKj >= 900) {
    const maxPriorKj = prior90d.reduce((m, p) => Math.max(m, Math.round(p.workKj || 0)), 0);
    if (maxPriorKj >= 500 && act.workKj >= Math.round(maxPriorKj * 1.03)) {
      const kj = Math.round(act.workKj);
      wins.push({
        id: 'biggest_work_90d',
        tone: 'gold',
        badgeZh: `近90天单场消耗新高`,
        badgeEn: `90d Highest Work (${kj} kJ)`,
        praiseZh: `单场总消耗达到 ${kj.toLocaleString()} 千焦，刷新你近 90 天单次训练量新高，长距离耐力上限又往上扩了一圈！`,
        praiseEn: `Banked ${kj.toLocaleString()} kJ — your biggest single-ride work output in 90 days!`,
        openingClauseZh: `单场消耗达 ${kj.toLocaleString()} 千焦刷新近 90 天新高，长距离耐力又涨了一截`,
        openingClauseEn: `put down ${kj.toLocaleString()} kJ — your biggest single-ride work output in 90 days`,
      });
    }
  }

  // 7. Fresh Subjective Leg Feel on a Meaningful Load Ride
  const isFreshFeel =
    act.subjectiveFeel === 'fresh' || (typeof act.feel === 'number' && act.feel <= 2);
  if (isFreshFeel && act.tss >= 55) {
    const tss = Math.round(act.tss);
    wins.push({
      id: 'fresh_absorption',
      tone: 'emerald',
      badgeZh: `骑完体感依然轻松`,
      badgeEn: `Fresh Legs After ${tss} TSS`,
      praiseZh: `完成 ${tss} TSS 训练量后双腿依然觉得轻松，说明这档运动量已经被你的身体稳稳吸收了！`,
      praiseEn: `Finishing ${tss} TSS with fresh legs shows your fitness base is absorbing this load effortlessly!`,
      openingClauseZh: `完成 ${tss} TSS 依然感觉这么轻松，说明身体吸收得特别好`,
      openingClauseEn: `knocked out ${tss} TSS with fresh legs — great load absorption`,
    });
  }

  const top = wins.slice(0, 3);
  return {
    wins: top,
    topSpotlightZh: top[0]?.praiseZh || null,
    topSpotlightEn: top[0]?.praiseEn || null,
    openingClauseZh: top[0]?.openingClauseZh || null,
    openingClauseEn: top[0]?.openingClauseEn || null,
  };
}
