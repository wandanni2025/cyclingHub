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
  shortZh: string;
  en: string;
  minPctFtp: number;
}> = [
  { key: '1200', zh: '20 分钟', shortZh: '20m', en: '20m', minPctFtp: 0.78 },
  { key: '300', zh: '5 分钟', shortZh: '5m', en: '5m', minPctFtp: 0.9 },
  { key: '3600', zh: '60 分钟', shortZh: '60m', en: '60m', minPctFtp: 0.7 },
  { key: '60', zh: '1 分钟', shortZh: '1m', en: '1m', minPctFtp: 1.15 },
  { key: '5', zh: '5 秒冲刺', shortZh: '5s', en: '5s', minPctFtp: 1.75 },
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
          badgeZh: `近90天${winSpec.shortZh}新高 ${curW}W`,
          badgeEn: `90d ${winSpec.en} Best ${curW}W`,
          praiseZh: `这场 ${winSpec.zh}持续功率轰到 ${curW}W（比近 90 天原纪录再涨 +${delta}W），这是实打实的硬实力突破！`,
          praiseEn: `Hit a new 90-day ${winSpec.en} best of ${curW}W (+${delta}W over your prior peak) — real fitness gain in the bank!`,
          openingClauseZh: `${winSpec.zh}轰出 ${curW}W 刷新你近 90 天新高（+${delta}W），这波涨功太漂亮了`,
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
          badgeZh: `同瓦心率 −${hrDrop}bpm`,
          badgeEn: `−${hrDrop}bpm @ ~${w}W`,
          praiseZh: `同样 ~${w}W 有氧输出，这场均心率（${Math.round(act.avgHr)}bpm）比你近 90 天同功率常态低了 ${hrDrop} bpm，有氧底座正在肉眼可见变厚！`,
          praiseEn: `At ~${w}W aerobic output, your HR (${Math.round(act.avgHr)} bpm) ran ${hrDrop} bpm lower than your 90-day norm — clear proof your aerobic engine is deepening!`,
          openingClauseZh: `同样 ~${w}W 功率下心率比近期常态降了 ${hrDrop} bpm，有氧底子明显变厚了`,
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
          ? `后组反超 ${firstW}→${lastW}W`
          : `${qualityBlocks.length}组间歇零掉瓦`,
        badgeEn: isNegSplit
          ? `Negative Split ${firstW}→${lastW}W`
          : `${qualityBlocks.length} Blocks Zero Fade`,
        praiseZh: isNegSplit
          ? `${qualityBlocks.length} 组主课从首组 ${firstW}W 一路顶到末组 ${lastW}W 不降反升，前半程沉得住气、后半程顶得住功率，执行含金量极高！`
          : `${qualityBlocks.length} 组高质量做功从头顶到尾几乎零掉瓦（末组稳稳锁在 ${lastW}W），每一分钟有效刺激都吃满了！`,
        praiseEn: isNegSplit
          ? `Negative-split your ${qualityBlocks.length} key blocks from ${firstW}W up to ${lastW}W — disciplined early pacing and gritty late execution!`
          : `Held all ${qualityBlocks.length} quality blocks with virtually zero power fade (finishing at ${lastW}W) — high-value stimulus banked!`,
        openingClauseZh: isNegSplit
          ? `${qualityBlocks.length} 组间歇从 ${firstW}W 越踩越稳顶到 ${lastW}W，配速与韧性太漂亮了`
          : `${qualityBlocks.length} 组间歇全程零掉瓦（末组稳在 ${lastW}W），执行含金量拉满`,
        openingClauseEn: isNegSplit
          ? `negative-split ${qualityBlocks.length} intervals from ${firstW}W to ${lastW}W`
          : `nailed all ${qualityBlocks.length} quality blocks with zero power fade (${lastW}W last set)`,
      });
    }
  }

  // 4. Textbook Steady Z2 Pacing Discipline (Low VI + Low HR Drift)
  const dec =
    typeof act.decouplingPct === 'number' && Number.isFinite(act.decouplingPct)
      ? Math.round(act.decouplingPct * 10) / 10
      : null;
  const vi =
    act.avgWatts > 20 && act.npWatts > 20
      ? Math.round((act.npWatts / act.avgWatts) * 100) / 100
      : null;
  if (
    !act.countsAsQuality &&
    act.movingSec >= 2400 &&
    ((dec !== null && dec >= -3 && dec <= 3.5) ||
      (vi !== null && vi <= 1.04 && act.intensityFactor >= 0.55 && act.intensityFactor <= 0.77))
  ) {
    const hasLowDec = dec !== null && dec >= -3 && dec <= 3.5;
    const hasTightVi = vi !== null && vi <= 1.04;
    wins.push({
      id: 'z2_discipline',
      tone: 'emerald',
      badgeZh: hasLowDec
        ? `有氧极稳 · 漂移 ${dec}%`
        : `控功定力 VI ${vi?.toFixed(2)}`,
      badgeEn: hasLowDec
        ? `Steady Base · Drift ${dec}%`
        : `Steady Pacing VI ${vi?.toFixed(2)}`,
      praiseZh:
        hasLowDec && hasTightVi
          ? `有氧课最难的就是克制住不乱冲——全程 VI 锁在 ${vi!.toFixed(2)}、心率漂移仅 ${dec}%，这种稳态定力是攒耐力最聪明也最难得的骑法。`
          : hasLowDec
            ? `后半程功率心率漂移仅 ${dec}%，说明这档有氧强度在你脚下非常从容、耐力底盘相当扎实。`
            : `全程功率波动极小（VI ${vi!.toFixed(2)}），没有无谓拉扯浪费糖原，把有氧课骑出了教科书水准。`,
      praiseEn:
        hasLowDec && hasTightVi
          ? `Holding back ego surges on endurance rides is a skill — VI ${vi!.toFixed(2)} with just ${dec}% HR drift is textbook aerobic discipline.`
          : hasLowDec
            ? `HR drift stayed rock-solid at ${dec}%, showing strong aerobic durability throughout.`
            : `Locked in smooth, disciplined power (VI ${vi!.toFixed(2)}) without burning unnecessary matches.`,
      openingClauseZh: hasLowDec
        ? `全程心率漂移仅 ${dec}%${hasTightVi ? `（VI ${vi!.toFixed(2)}）` : ''}，控功定力非常漂亮`
        : `全程功率稳稳锁住（VI ${vi!.toFixed(2)}），有氧定力非常漂亮`,
      openingClauseEn: hasLowDec
        ? `HR drift stayed rock-solid at ${dec}%${hasTightVi ? ` (VI ${vi!.toFixed(2)})` : ''} — textbook pacing discipline`
        : `pacing stayed disciplined at VI ${vi!.toFixed(2)} throughout`,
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
        badgeZh: `后程顶住 ${mins}m@${pct}%`,
        badgeEn: `Late Hold ${mins}m @ ${pct}%`,
        praiseZh: `消耗一大半体力后，后半程依然能稳稳拉出 ${mins} 分钟 ${w}W（${pct}% FTP），抗疲劳续航相当扎实！`,
        praiseEn: `Deep into the ride you still held ${mins}m at ${w}W (${pct}% FTP) — serious late-ride durability!`,
        openingClauseZh: `骑到后程还能稳稳顶住 ${mins} 分钟 ${w}W（${pct}% FTP），抗衰减韧性真不错`,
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
        badgeZh: `近90天最大做功 ${kj}kJ`,
        badgeEn: `90d Top Work ${kj} kJ`,
        praiseZh: `单场实打实轰出 ${kj.toLocaleString()} kJ，刷新你近 90 天单次做功总量上限，耐力容量又往上扩了一圈！`,
        praiseEn: `Banked ${kj.toLocaleString()} kJ — your biggest single-ride work output in 90 days!`,
        openingClauseZh: `单场轰出 ${kj.toLocaleString()} kJ 刷新近 90 天最大做功量，耐力上限又涨了一截`,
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
      badgeZh: `${tss} TSS 腿感仍轻快`,
      badgeEn: `Fresh Legs @ ${tss} TSS`,
      praiseZh: `拿下 ${tss} TSS 体感依然觉得轻松，说明这档负荷已经被你的体能底盘彻底吃透了！`,
      praiseEn: `Finishing ${tss} TSS with fresh legs shows your fitness base is absorbing this load effortlessly!`,
      openingClauseZh: `拿下 ${tss} TSS 腿感还这么轻松，说明底盘吸收得特别好`,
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
