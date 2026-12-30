/**
 * Shared Pure Engine for:
 *   1. First-Sync 30-Second Coach Diagnosis & 1-Tap Takeover (`buildFirstSyncTakeoverDiagnosis`)
 *   2. Rolling 7-Day Effort & Fat-Loss Payoff + Emotional Value Engine (`buildWeeklyEffortPayoffSummary`)
 *
 * Zero LLM cost, <1ms deterministic execution, shared across client & server.
 */
import type {
  ActivityRecord,
  AthleteProfile,
  CoachBrainState,
  CoachOnboardingFocus,
  DailyNutritionBudget,
  MealLogEntry,
  MicronutrientLogEntry,
  NutritionGoal,
  StrengthActivityRecord,
  WeeklyEffortPayoffSummary,
} from '../types.ts';
import { diffDaysYmd } from './coachOpeningHook.ts';
import { detectRideExecutionWins } from './rideWinsEngine.ts';

function addDaysYmd(ymd: string, delta: number): string {
  const [y, m, d] = ymd.slice(0, 10).split('-').map(Number);
  const dt = new Date(Date.UTC(y || 2026, (m || 1) - 1, (d || 1) + delta));
  return dt.toISOString().slice(0, 10);
}

export interface FirstSyncTakeoverOption {
  id: CoachOnboardingFocus;
  labelZh: string;
  labelEn: string;
  subZh: string;
  subEn: string;
}

export interface FirstSyncTakeoverDiagnosis {
  eyebrowZh: string;
  eyebrowEn: string;
  diagnosisZh: string;
  diagnosisEn: string;
  wKg: number;
  rides90d: number;
  avgWeeklyHours90d: number;
  qualityPct90d: number;
  suggestedLossKg: number;
  options: [FirstSyncTakeoverOption, FirstSyncTakeoverOption, FirstSyncTakeoverOption];
}

/**
 * Builds the 30-second first-sync coach diagnosis & 1-tap takeover prompt right after a rider
 * connects Intervals.icu / Strava or uploads .FIT files for the first time.
 */
export function buildFirstSyncTakeoverDiagnosis(params: {
  activities: ActivityRecord[];
  profile: AthleteProfile;
  coachBrain?: CoachBrainState | null;
  todayYmd: string;
  isDemoData?: boolean;
}): FirstSyncTakeoverDiagnosis | null {
  const { activities, profile, coachBrain, todayYmd, isDemoData } = params;
  if (isDemoData) return null;
  const safeActs = (activities || []).filter((a) => a && a.originProvider !== 'demo_seed');
  if (safeActs.length === 0) return null;
  if (coachBrain?.onboardingTakeoverDone) return null;
  if (coachBrain?.initialIcebreakerSeen) return null;
  if (Object.keys(coachBrain?.facts || {}).length > 0) return null;

  const safeFtp = Math.max(80, profile.ftp || 200);
  const safeW = Math.max(40, profile.weightKg || 65);
  const wKg = Math.round((safeFtp / safeW) * 100) / 100;
  const suggestedLossKg = safeW >= 72 ? 3 : 2;

  const rides90 = safeActs.filter((a) => {
    const age = diffDaysYmd(todayYmd, (a.date || '').slice(0, 10));
    return age >= 0 && age < 90;
  });
  const pool = rides90.length > 0 ? rides90 : safeActs.slice(0, 20);
  const totalSec = pool.reduce((s, a) => s + Math.max(0, a.movingSec || 0), 0);

  // Compute real span weeks (min 2, max 12.857 for 90d) so recent joiners with 3 weeks of data aren't diluted by 13!
  const oldestDate = pool.reduce(
    (minD, a) => ((a.date || '9999') < minD ? a.date : minD),
    todayYmd
  );
  const spanDays = Math.min(90, Math.max(14, diffDaysYmd(todayYmd, oldestDate.slice(0, 10)) + 1));
  const avgWeeklyHours90d = Math.round(((totalSec / 3600) / (spanDays / 7)) * 10) / 10;

  let z4PlusSec = 0;
  let zonedTotalSec = 0;
  let qualityRideSec = 0;
  for (const a of pool) {
    if (a.zoneSeconds) {
      const zTot = Object.values(a.zoneSeconds).reduce((s, v) => s + (Number(v) || 0), 0);
      if (zTot >= 300) {
        zonedTotalSec += zTot;
        z4PlusSec +=
          (Number(a.zoneSeconds.Z4) || 0) +
          (Number(a.zoneSeconds.Z5) || 0) +
          (Number(a.zoneSeconds.Z6) || 0) +
          (Number(a.zoneSeconds.Z7) || 0);
      }
    }
    if (a.countsAsQuality || a.intensityFactor >= 0.85) {
      qualityRideSec += Math.max(0, a.movingSec || 0);
    }
  }
  const qualityPct90d =
    zonedTotalSec >= 3600
      ? Math.round((z4PlusSec / zonedTotalSec) * 100)
      : totalSec > 0
        ? Math.round((qualityRideSec / totalSec) * 100 * 0.45)
        : 0;

  let diagnosisZh: string;
  let diagnosisEn: string;

  if (pool.length >= 6 && avgWeeklyHours90d >= 4.5 && qualityPct90d <= 12) {
    diagnosisZh = `看完了你的数据：目前 ${wKg} W/kg（FTP ${safeFtp}W），近 ${spanDays >= 60 ? '90' : spanDays} 天周均 ${avgWeeklyHours90d} 小时有氧底子很厚，但阈值以上高强度训练只占 ${qualityPct90d}%。接下来 4 周你想主攻哪块？点一下直接帮你把目标和饮食设好：`;
    diagnosisEn = `I reviewed your rides: ${wKg} W/kg (FTP ${safeFtp}W) with a solid ${avgWeeklyHours90d}h/wk aerobic base, but only ${qualityPct90d}% above threshold. Pick your 4-week focus and I’ll configure your training & nutrition in one tap:`;
  } else if (pool.length >= 6 && qualityPct90d >= 30) {
    diagnosisZh = `看完了你的数据：目前 ${wKg} W/kg（FTP ${safeFtp}W），近期高强度占比达 ${qualityPct90d}%、冲劲很足，但缺少平稳有氧骑行把恢复和耐力托住。接下来 4 周你想主攻哪个方向？点一下直接帮你设好：`;
    diagnosisEn = `I reviewed your rides: ${wKg} W/kg (FTP ${safeFtp}W) with plenty of high-intensity punch (${qualityPct90d}%), but light on steady Z2 base to support recovery. Pick your 4-week focus to set everything up in one tap:`;
  } else if (pool.length < 5 || avgWeeklyHours90d < 3.5) {
    diagnosisZh = `看完了你同步的 ${safeActs.length} 场骑行：目前 ${wKg} W/kg（FTP ${safeFtp}W），先把每周规律训练与饮食节奏立住，功率体重比会涨得很快。接下来 4 周你想主攻哪块？点一下直接帮你设好：`;
    diagnosisEn = `Reviewed your ${safeActs.length} synced ride${safeActs.length === 1 ? '' : 's'}: currently ${wKg} W/kg (FTP ${safeFtp}W). Locking in weekly rhythm and fueling will move the needle fast — pick your 4-week focus:`;
  } else {
    diagnosisZh = `看完了你的数据：目前 ${wKg} W/kg（FTP ${safeFtp}W），近 ${spanDays >= 60 ? '90' : spanDays} 天周均 ${avgWeeklyHours90d} 小时耐力与强度结构挺均衡（阈值以上占 ${qualityPct90d}%）。接下来 4 周你想重点突破哪块？点一下直接帮你设好：`;
    diagnosisEn = `Reviewed your data: ${wKg} W/kg (FTP ${safeFtp}W) with a balanced ${avgWeeklyHours90d}h/wk rhythm (${qualityPct90d}% threshold+). Pick what you want to target over the next 4 weeks:`;
  }

  return {
    eyebrowZh: '初诊建议 · 一键设好目标',
    eyebrowEn: 'First Read · 1-Tap Goal Setup',
    diagnosisZh,
    diagnosisEn,
    wKg,
    rides90d: pool.length,
    avgWeeklyHours90d,
    qualityPct90d,
    suggestedLossKg,
    options: [
      {
        id: 'boost_ftp',
        labelZh: '主攻涨 FTP',
        labelEn: 'Boost FTP & Threshold',
        subZh: '吃够保恢复 · 补甜区阈值',
        subEn: 'Balanced calories · build threshold',
      },
      {
        id: 'watts_safe_fat_loss',
        labelZh: `保功率减 ${suggestedLossKg}kg`,
        labelEn: `Drop ${suggestedLossKg}kg, Keep Watts`,
        subZh: '休息日减脂 · 强度课吃饱',
        subEn: 'Rest-day deficit · fuel hard rides',
      },
      {
        id: 'race_prep',
        labelZh: '备战比赛 / 长途耐力',
        labelEn: 'Prep for a Race',
        subZh: '充碳保耐力 · 按周期排课',
        subEn: 'Endurance fueling & race plan',
      },
    ],
  };
}

/**
 * Rolling 7-day effort & fat-loss payoff engine + authentic coach emotional value.
 * Gives riders tangible proof that their daily meal/leg-feel/micronutrient check-ins and
 * disciplined rest-day deficits are compounding into real W/kg gains.
 */
export function buildWeeklyEffortPayoffSummary(params: {
  todayYmd: string;
  weightKg: number;
  ftp?: number;
  gender?: 'M' | 'F';
  goal: NutritionGoal;
  todayBudget?: DailyNutritionBudget | null;
  activities: ActivityRecord[];
  strengthActivities?: StrengthActivityRecord[];
  nutritionLogs?: Record<string, MealLogEntry[]>;
  micronutrientLogs?: Record<string, MicronutrientLogEntry[]>;
}): WeeklyEffortPayoffSummary {
  const {
    todayYmd,
    weightKg,
    ftp = 200,
    gender = 'F',
    goal,
    todayBudget,
    activities = [],
    strengthActivities = [],
    nutritionLogs = {},
    micronutrientLogs = {},
  } = params;

  const safeW = Math.max(40, Math.min(120, weightKg || 65));
  const bmr = gender === 'M' ? Math.round(10 * safeW + 935) : Math.round(10 * safeW + 710);
  const baseNonTrainingKcal = Math.round((bmr + (gender === 'M' ? 315 : 290)) / 50) * 50;

  const windowDates: string[] = [];
  for (let i = 6; i >= 0; i--) {
    windowDates.push(addDaysYmd(todayYmd, -i));
  }
  const dateSet = new Set(windowDates);

  const activeRecordDates = new Set<string>();
  let mealDays7d = 0;
  let fullLoggedMealDays7d = 0;
  let microDays7d = 0;
  let strengthDays7d = 0;
  let feelCheckinCount7d = 0;
  let rides7d = 0;
  let qualityRides7d = 0;
  let totalRideKj7d = 0;
  let netDeficitBankedKcal7d = 0;
  let smartRestraintDetected = false;

  const actsByDate = new Map<string, ActivityRecord[]>();
  const weekTrainingWinBadgesZh: string[] = [];
  const weekTrainingWinBadgesEn: string[] = [];
  let topWeekRidePraiseZh: string | null = null;
  let topWeekRidePraiseEn: string | null = null;

  for (const a of activities) {
    if (!a || !dateSet.has(a.date)) continue;
    rides7d++;
    const kj = a.workKj || Math.round(((a.avgWatts || 0) * (a.movingSec || 0)) / 1000);
    totalRideKj7d += kj;
    if (a.countsAsQuality || a.intensityFactor >= 0.85) qualityRides7d++;
    if (a.subjectiveFeel || typeof a.feel === 'number' || typeof a.rpe === 'number') {
      feelCheckinCount7d++;
      activeRecordDates.add(a.date);
    }
    const winRep = detectRideExecutionWins(a, activities, ftp);
    if (winRep.wins.length > 0) {
      if (!topWeekRidePraiseZh && winRep.topSpotlightZh) {
        topWeekRidePraiseZh = `「${a.name.slice(0, 18)}」${winRep.topSpotlightZh}`;
        topWeekRidePraiseEn = `"${a.name.slice(0, 20)}": ${winRep.topSpotlightEn}`;
      }
      for (const w of winRep.wins) {
        if (!weekTrainingWinBadgesZh.includes(w.badgeZh) && weekTrainingWinBadgesZh.length < 2) {
          weekTrainingWinBadgesZh.push(w.badgeZh);
          weekTrainingWinBadgesEn.push(w.badgeEn);
        }
      }
    }
    const list = actsByDate.get(a.date) || [];
    list.push(a);
    actsByDate.set(a.date, list);
  }

  const strengthByDate = new Map<string, StrengthActivityRecord[]>();
  for (const s of strengthActivities) {
    if (!s || !dateSet.has(s.date)) continue;
    activeRecordDates.add(s.date);
    const list = strengthByDate.get(s.date) || [];
    list.push(s);
    strengthByDate.set(s.date, list);
  }
  strengthDays7d = strengthByDate.size;

  // Detect smart restraint: logged 'heavy' on day D, then rested or rode easy (IF < 0.74) on day D+1
  for (let i = 0; i < windowDates.length - 1; i++) {
    const d = windowDates[i];
    const nextD = windowDates[i + 1];
    const dActs = actsByDate.get(d) || [];
    const hadHeavy = dActs.some(
      (a) => a.subjectiveFeel === 'heavy' || (typeof a.feel === 'number' && a.feel >= 4)
    );
    if (hadHeavy) {
      const nextActs = actsByDate.get(nextD) || [];
      const backedOff =
        nextActs.length === 0 ||
        nextActs.every((a) => !a.countsAsQuality && a.intensityFactor < 0.75);
      if (backedOff) {
        smartRestraintDetected = true;
        break;
      }
    }
  }

  for (const d of windowDates) {
    const meals = nutritionLogs[d] || [];
    if (meals.length > 0) {
      mealDays7d++;
      activeRecordDates.add(d);
      const consumedKcal = meals.reduce((sum, m) => sum + (Number(m.totalKcal) || 0), 0);
      // Only count realistic full/near-full logged days (>= 850 kcal; exclude a single morning coffee on today not finished yet)
      const isIncompleteToday = d === todayYmd && consumedKcal < 1100;
      if (consumedKcal >= 850 && !isIncompleteToday) {
        fullLoggedMealDays7d++;
        const dayActs = actsByDate.get(d) || [];
        const dayKj = dayActs.reduce(
          (sum, a) => sum + (a.workKj || Math.round(((a.avgWatts || 0) * (a.movingSec || 0)) / 1000)),
          0
        );
        const dayStr = strengthByDate.get(d) || [];
        const strBonus = dayStr.length > 0 ? (dayStr[0].focus === 'upper_core' ? 130 : 220) : 0;
        const maintKcal = baseNonTrainingKcal + dayKj + strBonus;
        // Clamp single-day accounted deficit to [-800, +350] so partial missed snacks don't exaggerate fat loss
        const dayDelta = Math.max(-800, Math.min(350, consumedKcal - maintKcal));
        if (dayDelta < 0) {
          netDeficitBankedKcal7d += dayDelta;
        }
      }
    }
    const micros = micronutrientLogs[d] || [];
    if (micros.length > 0) {
      microDays7d++;
      activeRecordDates.add(d);
    }
  }

  const activeRecordDays7d = activeRecordDates.size;
  const milestoneTargetDays = 5;
  const unlocked5d = activeRecordDays7d >= milestoneTargetDays;
  const estimatedPureFatG7d =
    netDeficitBankedKcal7d <= -150 ? Math.round(Math.abs(netDeficitBankedKcal7d) / 7.7) : 0;

  // Build crisp quantified headline
  const headlinePartsZh: string[] =
    activeRecordDays7d > 0
      ? [`近 7 天已打卡 ${activeRecordDays7d} 天`]
      : rides7d > 0
        ? [`近 7 天完成 ${rides7d} 场训练`]
        : [`近 7 天已打卡 0 天`];
  const headlinePartsEn: string[] =
    activeRecordDays7d > 0
      ? [`${activeRecordDays7d}/7d logged`]
      : rides7d > 0
        ? [`${rides7d} ride${rides7d === 1 ? '' : 's'} in 7d`]
        : [`0/7d logged`];

  if (goal === 'fat_loss' && estimatedPureFatG7d >= 25) {
    headlinePartsZh.push(
      `累计干净缺口 ${netDeficitBankedKcal7d.toLocaleString()} kcal（≈ ${estimatedPureFatG7d}g 纯脂）`
    );
    headlinePartsEn.push(
      `${netDeficitBankedKcal7d.toLocaleString()} kcal banked (~${estimatedPureFatG7d}g pure fat)`
    );
  } else if (totalRideKj7d > 0) {
    headlinePartsZh.push(`累计做功 ${totalRideKj7d.toLocaleString()} kJ`);
    headlinePartsEn.push(`${totalRideKj7d.toLocaleString()} kJ total`);
  }
  if (weekTrainingWinBadgesZh.length > 0) {
    headlinePartsZh.push(weekTrainingWinBadgesZh[0]);
    headlinePartsEn.push(weekTrainingWinBadgesEn[0]);
  } else if (qualityRides7d > 0 && goal === 'fat_loss') {
    headlinePartsZh.push(`${qualityRides7d} 节高强度课碳水吃够`);
    headlinePartsEn.push(`${qualityRides7d} quality session${qualityRides7d === 1 ? '' : 's'} fueled`);
  } else if (feelCheckinCount7d > 0) {
    headlinePartsZh.push(`${feelCheckinCount7d} 次腿感校准`);
    headlinePartsEn.push(`${feelCheckinCount7d} leg-feel check-in${feelCheckinCount7d === 1 ? '' : 's'}`);
  } else if (microDays7d > 0) {
    headlinePartsZh.push(`补剂打卡 ${microDays7d} 天`);
    headlinePartsEn.push(`${microDays7d}d micronutrients`);
  }

  // Build grounded, human coach emotional affirmation (zero cheesy clichés!)
  let coachAffirmationZh: string;
  let coachAffirmationEn: string;
  const isQualityZeroDeficitToday =
    goal === 'fat_loss' &&
    todayBudget?.dayType === 'quality' &&
    todayBudget.dynamicDeficitProtectQuality !== false;

  if (unlocked5d && goal === 'fat_loss' && estimatedPureFatG7d >= 40) {
    coachAffirmationZh = `这周你踏实记满了 ${activeRecordDays7d} 天吃练账——休息和有氧日已稳稳攒下约 ${estimatedPureFatG7d}g 纯脂缺口${
      qualityRides7d > 0 ? `，同时 ${qualityRides7d} 节质量课都没委屈瓦数` : ''
    }。别被每天早上的水分波动干扰，你正走在最稳的涨功重比路线上。`;
    coachAffirmationEn = `${activeRecordDays7d} days logged this week — you’ve quietly banked ~${estimatedPureFatG7d}g of pure fat loss on rest/easy days${
      qualityRides7d > 0 ? ` while fully fueling ${qualityRides7d} quality session${qualityRides7d === 1 ? '' : 's'}` : ''
    }. Ignore daily water noise; your W/kg trajectory is right on track.`;
  } else if (smartRestraintDetected) {
    coachAffirmationZh = `看到你如实打了「腿感偏沉」并及时收住了次日强度——能把重课踩完是体能，疲劳时敢踩刹车才是真正成熟的车手，这波恢复正在转化成实打实的超量补偿。`;
    coachAffirmationEn = `You logged heavy legs honestly and backed off the next day — hammering intervals takes fitness, but knowing when to brake is what actually builds higher watts.`;
  } else if (isQualityZeroDeficitToday && activeRecordDays7d >= 2) {
    coachAffirmationZh = `今天有高强度训练，已自动取消热量缺口，放心把碳水吃够去保住训练质量${
      estimatedPureFatG7d >= 30 ? `（前几天你已稳稳攒下约 ${estimatedPureFatG7d}g 纯脂缺口）` : ''
    }——今天吃进去的是肌糖原和功率表现，不是肥肉。`;
    coachAffirmationEn = `Today is a 0-deficit quality day — eat your carbs guilt-free to hit your watts${
      estimatedPureFatG7d >= 30 ? ` (you already banked ~${estimatedPureFatG7d}g fat loss earlier this week)` : ''
    }. Today’s carbs go straight to glycogen, not fat.`;
  } else if (unlocked5d) {
    coachAffirmationZh = `近 7 天你已经连续沉淀了 ${activeRecordDays7d} 天吃练与体感记录——没有白记的数据，你的恢复底盘和代谢节奏在我这里已经非常清晰，只管安心按节奏练。`;
    coachAffirmationEn = `${activeRecordDays7d} days of nutrition & leg-feel check-ins banked this week — none of it goes to waste. Your recovery and fueling baseline is crystal clear now.`;
  } else if (activeRecordDays7d >= 3) {
    const left = milestoneTargetDays - activeRecordDays7d;
    coachAffirmationZh = `本周已稳稳记下 ${activeRecordDays7d} 天${
      estimatedPureFatG7d >= 30 ? `（已攒约 ${estimatedPureFatG7d}g 纯脂缺口）` : ''
    }，再随手记 ${left} 天就能凑齐一整周吃练兑现账——不用克克计较，保持这个松弛节奏最能坚持。`;
    coachAffirmationEn = `${activeRecordDays7d}/5 days logged so far${
      estimatedPureFatG7d >= 30 ? ` (~${estimatedPureFatG7d}g fat deficit banked)` : ''
    } — ${left} more casual day${left === 1 ? '' : 's'} unlocks your full weekly payoff read. Consistency beats perfection.`;
  } else if (activeRecordDays7d >= 1) {
    const left = milestoneTargetDays - activeRecordDays7d;
    coachAffirmationZh = topWeekRidePraiseZh
      ? `${topWeekRidePraiseZh} 另外已记下第 ${activeRecordDays7d}/5 天吃练轨迹，再随手记 ${left} 天就能解锁整周吃练兑现账。`
      : `已记下第 ${activeRecordDays7d}/5 天吃练轨迹！不用追求每顿克重绝对精确，每天随手记一句饭或点一下腿感，再记 ${left} 天我给你算整周的吃练兑现账。`;
    coachAffirmationEn = topWeekRidePraiseEn
      ? `${topWeekRidePraiseEn} Plus day ${activeRecordDays7d}/5 logged — ${left} more day${left === 1 ? '' : 's'} unlocks your full weekly payoff read.`
      : `Day ${activeRecordDays7d}/5 logged! No need for gram-perfect macros — just drop one-line meals or 1-tap leg feel; ${left} more day${left === 1 ? '' : 's'} unlocks your weekly payoff summary.`;
  } else if (topWeekRidePraiseZh) {
    coachAffirmationZh = `${topWeekRidePraiseZh} 骑完顺手点一下腿感或说一句吃了啥，我还能帮你把恢复和碳水节奏盯得更准。`;
    coachAffirmationEn = `${topWeekRidePraiseEn} Tap your leg feel or drop post-ride meals in one line anytime so we lock in recovery too.`;
  } else {
    coachAffirmationZh = '';
    coachAffirmationEn = '';
  }

  return {
    activeRecordDays7d,
    milestoneTargetDays,
    unlocked5d,
    mealDays7d,
    fullLoggedMealDays7d,
    feelCheckinCount7d,
    microDays7d,
    strengthDays7d,
    rides7d,
    qualityRides7d,
    totalRideKj7d,
    netDeficitBankedKcal7d,
    estimatedPureFatG7d,
    smartRestraintDetected,
    headlineZh: headlinePartsZh.join(' · '),
    headlineEn: headlinePartsEn.join(' · '),
    coachAffirmationZh,
    coachAffirmationEn,
  };
}
