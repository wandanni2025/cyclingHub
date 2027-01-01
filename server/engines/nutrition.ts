/**
 * Daily cycling energy, macro, ride fuelling & Intervals.icu NOTE generator.
 * Faithfully implements cycling-coach-icu/references/nutrition-planning.md:
 * - training kJ = avgWatts * movingSeconds / 1000 (1 kJ ≈ 1 kcal)
 * - Long-ride rule: rides >= 3h NEVER use the 2h tier (2600-2900 kcal); always follow formula.
 * - Protein 1.6-2.0 g/kg, Fat 1.0-1.4 g/kg (up to 2.0 g/kg on long-ride days), remainder to carbs.
 * - Never writes or touches WORKOUT events; outputs NOTE payload strictly.
 */
import type {
  ActivityRecord,
  CustomFoodItem,
  DailyNutritionBudget,
  DayType,
  FoodItemEstimate,
  NutritionDayPlan,
  NutritionGapFillPlan,
  NutritionGapSuggestionOption,
  NutritionGoal,
  PlanDayItem,
  RaceCarbLoadDay,
  RaceCarbLoadPlan,
} from '../../src/types.ts';

function round50(val: number): number {
  return Math.round(val / 50) * 50;
}

function round5(val: number): number {
  return Math.round(val / 5) * 5;
}

export interface NutritionCalcInput {
  date: string;
  weightKg: number;
  gender?: 'M' | 'F';
  movingSec: number;
  avgWatts: number;
  isQuality?: boolean;
  workSourceLabel: string;
}

/**
 * Estimate non-training daily expenditure (scaled around 50kg -> 1700-1800 kcal baseline).
 */
function estimateNonTrainingKcal(weightKg: number, gender: 'M' | 'F' = 'F'): [number, number] {
  const safeW = Math.max(40, Math.min(120, weightKg || 60));
  const genderOffset = gender === 'M' ? 180 : 0;
  // 50kg female => 1700-1800 kcal; 65kg male => ~2150-2300 kcal
  const low = round50(1700 + (safeW - 50) * 18 + genderOffset);
  const high = low + 100;
  return [low, high];
}

function formatDurationZh(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.round((sec % 3600) / 60);
  if (h > 0 && m > 0) return `${h}小时${m}分`;
  if (h > 0) return `${h}小时`;
  return `${m}分钟`;
}

export function calculateDailyNutrition(input: NutritionCalcInput): NutritionDayPlan {
  const weightKg = Math.max(40, Math.min(120, input.weightKg || 60));
  const [nonLow, nonHigh] = estimateNonTrainingKcal(weightKg, input.gender ?? 'F');
  const movingSec = Math.max(0, input.movingSec);
  const avgWatts = Math.max(0, input.avgWatts);
  const trainingKj = Math.round((avgWatts * movingSec) / 1000);

  let dayType: DayType = 'rest';
  if (movingSec >= 10800) {
    dayType = 'long'; // >= 3 hours: MUST use formula, NEVER 2-hour tier
  } else if (movingSec > 0) {
    dayType = input.isQuality ? 'quality' : 'easy';
  }

  let totalLow: number;
  let totalHigh: number;
  const longRideRuleApplied = dayType === 'long';

  // Rest-day floor scales gently above non-training expenditure for recovery
  const restFloorLow = nonLow + 200;
  const restFloorHigh = nonHigh + 300;

  if (dayType === 'rest') {
    totalLow = restFloorLow;
    totalHigh = restFloorHigh;
  } else {
    totalLow = round50(nonLow + trainingKj);
    totalHigh = round50(nonHigh + trainingKj);

    if (dayType === 'easy') {
      // Short easy ride never drops below rest-day floor
      if (totalLow < restFloorLow) totalLow = restFloorLow;
      if (totalHigh < restFloorHigh) totalHigh = restFloorHigh;
    } else if (dayType === 'quality') {
      // ~2h quality sanity lower bound (50kg baseline 2600; scaled by weight)
      const qualityFloor = round50(nonLow + 900);
      if (movingSec >= 5400 && totalLow < qualityFloor) {
        totalLow = qualityFloor;
        totalHigh = Math.max(totalHigh, qualityFloor + 200);
      }
    }
    // dayType === 'long': strictly formula only, NO upper cap from 2h tier!
  }

  // Protein 1.6-2.0 g/kg every day
  const proteinLowG = round5(weightKg * 1.6);
  const proteinHighG = round5(weightKg * 2.0);

  // Fat 1.0-1.4 g/kg (never below 1.0 g/kg for hormonal health); long rides up to 2.0 g/kg
  const fatLowG = round5(weightKg * 1.0);
  const fatHighG = round5(weightKg * (dayType === 'long' ? 1.8 : 1.4));

  // Remainder to carbohydrate
  const carbLowRaw = (totalLow - proteinHighG * 4 - fatHighG * 9) / 4;
  const carbHighRaw = (totalHigh - proteinLowG * 4 - fatLowG * 9) / 4;
  const carbLowG = Math.max(round5(weightKg * 4.0), round5(carbLowRaw));
  const carbHighG = Math.max(carbLowG + 20, round5(carbHighRaw));

  const carbLowGPerKg = Math.round((carbLowG / weightKg) * 10) / 10;
  const carbHighGPerKg = Math.round((carbHighG / weightKg) * 10) / 10;

  const hours = movingSec / 3600;
  let fuellingSummary: string | null = null;
  if (dayType === 'quality' || dayType === 'long' || movingSec >= 5400) {
    const rideCarbLow = round5(hours * 60);
    const rideCarbHigh = round5(hours * 90);
    fuellingSummary = `骑行中每小时 60–90g，全程约 ${rideCarbLow}–${rideCarbHigh}g（计入全天碳水总量）；课前 2–3 小时 60–80g 碳水；课后 1 小时内 60–80g 碳水 + 20–30g 蛋白质。`;
  } else if (dayType === 'easy') {
    fuellingSummary = '轻松骑行 ≤90 分钟无需刻意高碳补给，课后正常正餐补充碳水与蛋白质即可。';
  }

  const dayTypeLabelZh: Record<DayType, string> = {
    rest: '休息恢复日',
    easy: `${formatDurationZh(movingSec)} 轻松有氧`,
    quality: `${formatDurationZh(movingSec)} 质量课`,
    long: `${formatDurationZh(movingSec)} 长骑（按实做功计算）`,
  };

  const icuNoteTitle = `营养｜${totalLow}–${totalHigh} kcal（${dayTypeLabelZh[dayType]}）`;
  const lines = [
    dayType === 'rest'
      ? `计算：休息恢复日（日常 ${nonLow}–${nonHigh} kcal + 恢复盈余，估算值）`
      : `计算：日常 ${nonLow}–${nonHigh} kcal + 训练约 ${trainingKj} kJ（${input.workSourceLabel}）`,
    `热量：${totalLow}–${totalHigh} kcal（估算）`,
    `碳水：${carbLowG}–${carbHighG}g（${carbLowGPerKg}–${carbHighGPerKg} g/kg）`,
    `蛋白质：${proteinLowG}–${proteinHighG}g（1.6–2.0 g/kg）`,
    `脂肪：${fatLowG}–${fatHighG}g`,
  ];
  if (fuellingSummary) {
    lines.push(`骑行补给：${fuellingSummary}`);
  }

  return {
    date: input.date,
    dayType,
    nonTrainingLowKcal: nonLow,
    nonTrainingHighKcal: nonHigh,
    trainingKj,
    workSource: input.workSourceLabel,
    totalLowKcal: totalLow,
    totalHighKcal: totalHigh,
    proteinLowG,
    proteinHighG,
    fatLowG,
    fatHighG,
    carbLowG,
    carbHighG,
    carbLowGPerKg,
    carbHighGPerKg,
    longRideRuleApplied,
    fuellingSummary,
    icuNoteTitle,
    icuNoteBody: lines.join('\n'),
  };
}

export function buildIcuNutritionNotePayload(plan: NutritionDayPlan) {
  return {
    category: 'NOTE' as const,
    start_date_local: `${plan.date}T00:00:00`,
    name: plan.icuNoteTitle,
    description: plan.icuNoteBody,
    color: '#10b981',
  };
}

const GOAL_LABELS: Record<NutritionGoal, string> = {
  fat_loss: '科学减脂',
  maintain: '维持平衡',
  performance: '备赛充碳 / 恢复优先',
};

/**
 * Compute goal-aware daily calorie & macro budget for the in-app Nutrition tracker.
 * - Realistic Mifflin-St Jeor BMR + step/sedentary NEAT (eliminates artificial rest-day inflation).
 * - Periodized Fuel-for-the-Work-Required fat loss (when `dynamicDeficitProtectQuality` is true, default):
 *   - Rest & Easy Z1/Z2 days carry the primary healthy fat-loss deficit (-350 kcal or user's custom deficit).
 *   - Quality (Threshold/VO2/Sprint) days auto-protect at 0 kcal deficit (full carb fuelling to preserve watts!).
 *   - Long rides (>=3h) cap deficit gently (-200~-250 kcal) while enforcing 60-90g/h on-bike carbs.
 *   - Strength days add metabolic/repair budget + 2.1-2.2 g/kg protein to protect FFM.
 *   - Rest days before an early hard morning workout soften deficit & pre-load liver glycogen (+45g carbs).
 * - When `dynamicDeficitProtectQuality === false`, honors user's fixed `customDeltaKcal` across all days.
 */
export function calculateGoalAwareDailyBudget(params: {
  date: string;
  weightKg: number;
  gender?: 'M' | 'F';
  goal: NutritionGoal;
  customDeltaKcal?: number | null;
  /** Default true: protects quality workout days at 0 deficit while concentrating fat loss on rest/easy days */
  dynamicDeficitProtectQuality?: boolean;
  /** Previous complete day steps for dynamic NEAT = 0.03 * steps + 60 */
  prevDaySteps?: number | null;
  /** Whether a lower-body/full-body strength session occurred today */
  hasStrengthToday?: boolean;
  strengthFocus?: 'lower_body' | 'upper_core' | 'full_body';
  /** Whether tomorrow has a hard/early quality session requiring overnight liver glycogen pre-load */
  tomorrowIsHardMorning?: boolean;
  dayActivities: ActivityRecord[];
  plannedDay?: PlanDayItem | null;
  extraRideKj?: number;
  extraRideMin?: number;
  extraIsQuality?: boolean;
  extraWorkLabel?: string;
}): DailyNutritionBudget {
  const weightKg = Math.max(40, Math.min(120, params.weightKg || 60));
  const gender = params.gender ?? 'F';
  const dynamicProtect = params.dynamicDeficitProtectQuality !== false;
  const hasCompletedRide = params.dayActivities.length > 0;

  // Priority 1: actual completed rides on this date; Priority 2: planned workout; Priority 3: rest
  let movingSec = 0;
  let totalKj = 0;
  let isQuality = false;
  let workSource = '当日休息恢复日';

  if (hasCompletedRide) {
    movingSec = params.dayActivities.reduce((s, a) => s + a.movingSec, 0);
    totalKj = params.dayActivities.reduce(
      (s, a) => s + (a.workKj || Math.round((a.avgWatts * a.movingSec) / 1000)),
      0
    );
    isQuality = params.dayActivities.some((a) => a.countsAsQuality || a.intensityFactor >= 0.85);
    workSource =
      params.dayActivities.length === 1
        ? `实测骑行「${params.dayActivities[0].name}」`
        : `当日 ${params.dayActivities.length} 场实测骑行合计`;
  } else if (params.plannedDay && params.plannedDay.dayType !== 'rest') {
    const w = params.plannedDay.workout;
    movingSec = w?.duration_seconds || (params.plannedDay.dayType === 'long' ? 10800 : 3600);
    totalKj = params.plannedDay.nutrition.trainingKj || 0;
    isQuality = params.plannedDay.dayType === 'quality';
    workSource = `计划课表「${params.plannedDay.title}」`;
  }

  if (params.extraRideKj && params.extraRideKj > 0) {
    totalKj += Math.round(params.extraRideKj);
    movingSec += Math.round((params.extraRideMin || 60) * 60);
    if (params.extraIsQuality) isQuality = true;
    const label = params.extraWorkLabel || '手动补充骑行消耗';
    workSource = workSource === '当日休息恢复日' ? label : `${workSource} + ${label}`;
  }

  const strengthBonusKcal = params.hasStrengthToday
    ? params.strengthFocus === 'upper_core'
      ? 130
      : 220
    : 0;
  if (strengthBonusKcal > 0) {
    workSource =
      workSource === '当日休息恢复日'
        ? `当日力量训练 (+${strengthBonusKcal} kcal)`
        : `${workSource} + 力量训练`;
  }

  // Realistic physiological BMR (Mifflin-St Jeor calibrated: 75kg M ≈ 1685, 50kg F ≈ 1210, 52kg F ≈ 1230)
  const bmr = gender === 'M' ? Math.round(10 * weightKg + 935) : Math.round(10 * weightKg + 710);
  const validSteps =
    typeof params.prevDaySteps === 'number' &&
    Number.isFinite(params.prevDaySteps) &&
    params.prevDaySteps >= 500
      ? Math.round(params.prevDaySteps)
      : null;
  // Step-based NEAT (0.03 * steps + 60) or realistic sedentary-office baseline (no inflated rest surplus!)
  const neatMid = validSteps !== null ? Math.round(0.03 * validSteps + 60) : gender === 'M' ? 315 : 290;
  const nonTrainingMid = round50(bmr + neatMid);
  const nonTrainingLow = nonTrainingMid - 50;
  const nonTrainingHigh = nonTrainingMid + 50;

  let dayType: DayType = 'rest';
  if (movingSec >= 10800) {
    dayType = 'long';
  } else if (movingSec > 0) {
    dayType = isQuality ? 'quality' : 'easy';
  }
  const longRideRuleApplied = dayType === 'long';

  const maintenanceMid = round50(nonTrainingMid + totalKj + strengthBonusKcal);
  const maintenanceLow = maintenanceMid - 50;
  const maintenanceHigh = maintenanceMid + 50;

  const hasCustomDelta =
    typeof params.customDeltaKcal === 'number' && Number.isFinite(params.customDeltaKcal);
  const customClamped = hasCustomDelta
    ? Math.max(-600, Math.min(500, Math.round((params.customDeltaKcal as number) / 50) * 50))
    : null;

  let deltaKcal = 0;
  let deficitExplanation = '维持期 0 缺口：精准匹配日常消耗 + 今日骑行做功，保障恢复与功率稳定。';

  if (params.goal === 'fat_loss') {
    const fatLossCustom =
      customClamped !== null ? Math.min(0, customClamped) : null;
    if (!dynamicProtect && fatLossCustom !== null) {
      deltaKcal = fatLossCustom;
      deficitExplanation = `已关闭质量课动态保护，全天固定执行自定义缺口 ${deltaKcal} kcal（注意质量日碳水补给防掉瓦）。`;
    } else {
      const baseDeficit = fatLossCustom !== null && fatLossCustom < 0 ? fatLossCustom : -350;
      if (dayType === 'quality') {
        // Fuel for the Work Required: 0 deficit on quality workout days!
        deltaKcal = 0;
        deficitExplanation =
          '质量课日 0 缺口：拉高碳水、适当控脂，保住间歇瓦数与肠胃吸收；减脂缺口留给休息日和轻松有氧日。';
      } else if (dayType === 'long') {
        deltaKcal = Math.max(-250, round50(baseDeficit * 0.65));
        deficitExplanation = `长骑保护（${deltaKcal} kcal）：≥3h 高碳低脂防晚间反噬，骑中按 60–90g/h 补碳。`;
      } else if (dayType === 'easy') {
        deltaKcal = baseDeficit;
        deficitExplanation = `轻松有氧刷脂日（${deltaKcal} kcal）：中低碳 + 高蛋白 + 适量健康脂肪，脂肪供能占比高且不伤阈值。`;
      } else if (params.tomorrowIsHardMorning) {
        deltaKcal = Math.max(-200, round50(baseDeficit + 150));
        deficitExplanation = `质量课前夜垫仓（${deltaKcal} kcal）：收窄缺口、晚餐垫 45–60g 碳水保肝糖原，脂肪略收。`;
      } else if (params.hasStrengthToday && params.strengthFocus !== 'upper_core') {
        deltaKcal = Math.max(-200, round50(baseDeficit + 150));
        deficitExplanation = `力量护肌日（${deltaKcal} kcal）：收窄缺口并顶格拉高蛋白，保护瘦体重不流失。`;
      } else {
        deltaKcal = baseDeficit;
        deficitExplanation = `休息日黄金刷脂窗（${deltaKcal} kcal）：低碳 + 高蛋白抗饿保肌 + 稳激素健康脂肪，主攻纯脂消耗。`;
      }
    }
  } else if (params.goal === 'performance') {
    deltaKcal = customClamped !== null ? customClamped : dayType === 'rest' ? 100 : 200;
    deficitExplanation = '备赛充碳期：保持轻度恢复盈余，优先补足肌糖原以支撑高强度间歇与连续拉练。';
  } else if (customClamped !== null) {
    deltaKcal = customClamped;
    deficitExplanation =
      deltaKcal < 0
        ? `已按自定义缺口 ${deltaKcal} kcal 计算。`
        : deltaKcal > 0
          ? `已按自定义盈余 +${deltaKcal} kcal 计算。`
          : '已按 0 缺口维持预算计算。';
  }

  // Safety floor: never drop below healthy physiological floor (min 1450 kcal; scales gently by weight)
  const safetyFloor = round50(Math.max(1450, weightKg * 21.5));
  const targetKcal = Math.max(safetyFloor, round50(maintenanceMid + deltaKcal));
  const targetLowKcal = Math.max(safetyFloor - 50, targetKcal - 75);
  const targetHighKcal = targetKcal + 75;

  // Day-type-periodized C/P/F macro allocation:
  // In fat_loss mode, ALL THREE macros shift with today's training demand:
  // - Rest day: lowest carbs + highest protein (2.05–2.25 g/kg for satiety & FFM) + higher healthy fat (0.90–1.00 g/kg for hormones/satiety)
  // - Easy Z1/Z2: moderate-low carbs + high protein (1.95–2.15) + moderate fat (0.80–0.90)
  // - Quality (Threshold/VO2): high carbs + lower fat (0.65–0.75 for glycogen budget & gastric comfort) + moderated protein (1.70–1.90 when 0-deficit high-carb spares protein; 1.90–2.10 if forced deficit)
  // - Long (>=3h): very high carbs + low-moderate fat (0.70–0.80) + 1.75–1.95 protein
  // - Lower/full-body strength day: +0.15 g/kg protein bump on top of that day's tier (capped <= 2.40 high)
  const hasLowerOrFullStrength = Boolean(
    params.hasStrengthToday && params.strengthFocus !== 'upper_core'
  );
  let proteinLowFactor = 1.6;
  let proteinHighFactor = 2.0;
  let fatLowFactor = 0.9;
  let fatHighFactor = 1.15;
  let minCarbFactor = 2.8;
  let macroStrategyZh = '均衡供能 · 蛋白稳底';
  let macroStrategyEn = 'Balanced macros · steady protein';

  if (params.goal === 'fat_loss') {
    if (dayType === 'quality') {
      const forcedDeficitOnQuality = !dynamicProtect && deltaKcal < -50;
      proteinLowFactor = forcedDeficitOnQuality ? 1.9 : 1.7;
      proteinHighFactor = forcedDeficitOnQuality ? 2.1 : 1.9;
      fatLowFactor = forcedDeficitOnQuality ? 0.7 : 0.65;
      fatHighFactor = forcedDeficitOnQuality ? 0.8 : 0.75;
      minCarbFactor = forcedDeficitOnQuality ? 3.5 : 4.5;
      macroStrategyZh = forcedDeficitOnQuality
        ? '质量日固定缺口 · 控脂保碳 · 高蛋白护肌'
        : '质量课高碳低脂 · 蛋白适量 · 喂满瓦数';
      macroStrategyEn = forcedDeficitOnQuality
        ? 'Quality w/ fixed deficit · low fat · high protein'
        : 'Quality day · high carbs · low fat · moderate protein';
    } else if (dayType === 'long') {
      proteinLowFactor = 1.75;
      proteinHighFactor = 1.95;
      fatLowFactor = 0.7;
      fatHighFactor = 0.8;
      minCarbFactor = 5.0;
      macroStrategyZh = '长骑高碳低脂 · 骑中稳补 · 温和缺口';
      macroStrategyEn = 'Long ride · very high carbs · low fat · mild deficit';
    } else if (dayType === 'easy') {
      proteinLowFactor = 1.95;
      proteinHighFactor = 2.15;
      fatLowFactor = 0.8;
      fatHighFactor = 0.9;
      minCarbFactor = 2.4;
      macroStrategyZh = '轻松有氧 · 中低碳 · 高蛋白 · 适中健康脂';
      macroStrategyEn = 'Easy Z1/Z2 · mod-low carbs · high protein · mod fat';
    } else if (params.tomorrowIsHardMorning) {
      proteinLowFactor = 1.95;
      proteinHighFactor = 2.15;
      fatLowFactor = 0.8;
      fatHighFactor = 0.9;
      minCarbFactor = 2.0;
      macroStrategyZh = '质量课前夜 · 晚餐垫碳 · 高蛋白 · 略收脂';
      macroStrategyEn = 'Pre-quality eve · carb top-up · high protein · trimmed fat';
    } else {
      proteinLowFactor = 2.05;
      proteinHighFactor = 2.25;
      fatLowFactor = 0.9;
      fatHighFactor = 1.0;
      minCarbFactor = 1.4;
      macroStrategyZh = '休息日 · 低碳 · 顶格高蛋白 · 稳激素健康脂';
      macroStrategyEn = 'Rest day · low carbs · max protein · healthy fat';
    }
  } else {
    // maintain / performance: gently trim fat on quality days to keep glycogen & digestion crisp
    if (dayType === 'quality') {
      proteinLowFactor = 1.65;
      proteinHighFactor = 1.95;
      fatLowFactor = 0.8;
      fatHighFactor = 1.0;
      minCarbFactor = 4.5;
      macroStrategyZh = '质量课高碳低脂 · 支撑间歇与恢复';
      macroStrategyEn = 'Quality day · high carbs · leaner fat';
    } else if (dayType === 'long') {
      proteinLowFactor = 1.65;
      proteinHighFactor = 1.95;
      fatLowFactor = 0.85;
      fatHighFactor = 1.1;
      minCarbFactor = 5.0;
      macroStrategyZh = '长骑高碳供能 · 充足蛋白修复';
      macroStrategyEn = 'Long ride · high carbs · steady protein';
    } else if (dayType === 'easy') {
      proteinLowFactor = 1.6;
      proteinHighFactor = 1.95;
      fatLowFactor = 0.9;
      fatHighFactor = 1.15;
      minCarbFactor = 3.0;
      macroStrategyZh = '有氧均衡配比 · 碳脂蛋白稳态';
      macroStrategyEn = 'Aerobic balance · steady C/P/F';
    } else {
      proteinLowFactor = 1.7;
      proteinHighFactor = 2.0;
      fatLowFactor = 0.95;
      fatHighFactor = 1.2;
      minCarbFactor = 2.5;
      macroStrategyZh = '休息恢复日 · 蛋白与健康脂优先';
      macroStrategyEn = 'Rest day · protein & healthy fat priority';
    }
  }

  if (hasLowerOrFullStrength) {
    proteinLowFactor = Math.min(2.2, proteinLowFactor + 0.15);
    proteinHighFactor = Math.min(2.4, proteinHighFactor + 0.15);
    macroStrategyZh = `${macroStrategyZh}（+力量蛋白加成）`;
    macroStrategyEn = `${macroStrategyEn} (+strength protein)`;
  } else if (params.hasStrengthToday) {
    proteinLowFactor = Math.min(2.15, proteinLowFactor + 0.08);
    proteinHighFactor = Math.min(2.35, proteinHighFactor + 0.08);
  }

  const proteinLowG = round5(weightKg * proteinLowFactor);
  const proteinHighG = round5(weightKg * proteinHighFactor);
  const proteinTargetG = round5(weightKg * ((proteinLowFactor + proteinHighFactor) / 2));

  const fatLowG = round5(weightKg * fatLowFactor);
  const fatHighG = round5(weightKg * fatHighFactor);
  const fatTargetG = round5(weightKg * ((fatLowFactor + fatHighFactor) / 2));

  // Carbs act as the periodized tidal throttle: lower on fat_loss rest days (~1.4-2.8 g/kg), surging on quality/long days (5.5-8.8 g/kg)
  const carbTargetG = Math.max(
    round5(weightKg * minCarbFactor),
    round5((targetKcal - proteinTargetG * 4 - fatTargetG * 9) / 4)
  );
  const carbLowG = Math.max(round5(weightKg * Math.max(1.2, minCarbFactor - 0.2)), carbTargetG - 20);
  const carbHighG = carbTargetG + 20;
  const carbGPerKg = Math.round((carbTargetG / weightKg) * 10) / 10;
  const proteinGPerKg = Math.round((proteinTargetG / weightKg) * 10) / 10;
  const fatGPerKg = Math.round((fatTargetG / weightKg) * 10) / 10;

  // On-bike carbohydrate fuelling (before ride) OR post-ride recovery tip (once ride is completed!)
  const hours = movingSec / 3600;
  let rideFuelCarbLowG = 0;
  let rideFuelCarbHighG = 0;
  let rideFuelTip =
    params.goal === 'fat_loss'
      ? '今日休息是黄金刷脂窗：蛋白吃够抗饿保肌、主食收一收；若明早有质量课则晚餐适当垫 45–60g 碳水保肝糖原。'
      : '休息日无需骑行中补碳，三餐均衡分配碳水与高蛋白即可。';

  if (dayType === 'quality' || dayType === 'long' || movingSec >= 5400) {
    rideFuelCarbLowG = round5(hours * 60);
    rideFuelCarbHighG = round5(hours * 90);
    if (hasCompletedRide) {
      rideFuelTip =
        params.goal === 'fat_loss' && dayType === 'quality'
          ? `已完成 ${formatDurationZh(movingSec)} 质量课（${totalKj} kJ）：今天是 0 缺口涨功日，正餐放心补足 70–100g 碳水 + 30–40g 蛋白回填肌糖原，减脂留给明天轻松/休息日。`
          : params.goal === 'fat_loss'
            ? `已完成 ${formatDurationZh(movingSec)} 骑行（${totalKj} kJ）：接下来正餐补足 60–90g 优质碳水 + 30–40g 蛋白（骑中胶/饮料一并计入），其余时段清爽控油稳守温和缺口。`
            : `已完成 ${formatDurationZh(movingSec)} 骑行（${totalKj} kJ）：接下来正餐优先补回 70–110g 易消化碳水 + 30–40g 优质蛋白加速糖原恢复。`;
    } else {
      rideFuelTip =
        params.goal === 'fat_loss' && dayType === 'quality'
          ? `质量课日不搞缺口：骑行中补足 60–75 g/h（约 ${rideFuelCarbLowG}–${round5(hours * 75)}g，计入全天总量），确保把高强度瓦数踩满。`
          : `骑行中建议 60–90 g/h（全程约 ${rideFuelCarbLowG}–${rideFuelCarbHighG}g，计入全天总碳水；≥3h 建议麦芽糊精:果糖双通道防胀气），同时按出汗补钠 400–800mg/h。`;
    }
  } else if (movingSec > 0) {
    rideFuelCarbLowG = round5(hours * 30);
    rideFuelCarbHighG = round5(hours * 45);
    if (hasCompletedRide) {
      rideFuelTip =
        params.goal === 'fat_loss'
          ? `已完成 ${formatDurationZh(movingSec)} 轻松有氧（${totalKj} kJ）：黄金燃脂日无需额外猛补快碳，按正餐吃够高蛋白与蔬菜即可稳拿缺口。`
          : `已完成 ${formatDurationZh(movingSec)} 轻松骑（${totalKj} kJ），无需额外加餐充碳，按日常正餐补齐优质蛋白与主食蔬菜即可。`;
    } else {
      rideFuelTip =
        movingSec <= 4500
          ? '≤75 分钟轻松有氧车上喝水/电解质即可（零糖最大化脂肪氧化），骑完正常高蛋白正餐。'
          : `轻松有氧约 ${formatDurationZh(movingSec)}，骑行中可按 30–45 g/h（约 ${rideFuelCarbLowG}–${rideFuelCarbHighG}g）轻补给，计入全天碳水。`;
    }
  }

  const dayTypeLabelMap: Record<DayType, string> = {
    rest: '休息恢复日',
    easy: `${formatDurationZh(movingSec)} 轻松有氧`,
    quality: `${formatDurationZh(movingSec)} 质量训练日`,
    long: `${formatDurationZh(movingSec)} 长距离骑行`,
  };

  return {
    date: params.date,
    goal: params.goal,
    goalLabel: GOAL_LABELS[params.goal],
    dayType,
    dayTypeLabel: dayTypeLabelMap[dayType],
    nonTrainingMidKcal: nonTrainingMid,
    nonTrainingLowKcal: nonTrainingLow,
    nonTrainingHighKcal: nonTrainingHigh,
    trainingKj: totalKj,
    movingSec,
    workSource,
    maintenanceLowKcal: maintenanceLow,
    maintenanceHighKcal: maintenanceHigh,
    deltaKcal,
    deficitExplanation,
    targetKcal,
    targetLowKcal,
    targetHighKcal,
    proteinTargetG,
    proteinLowG,
    proteinHighG,
    fatTargetG,
    fatLowG,
    fatHighG,
    carbTargetG,
    carbLowG,
    carbHighG,
    carbGPerKg,
    proteinGPerKg,
    fatGPerKg,
    macroStrategyZh,
    macroStrategyEn,
    rideFuelCarbLowG,
    rideFuelCarbHighG,
    rideFuelTip,
    longRideRuleApplied,
    dynamicDeficitProtectQuality: dynamicProtect,
    customDeficitKcal: customClamped,
    prevDayStepsUsed: validSteps,
  };
}

/**
 * Deterministic fallback Chinese food dictionary (per 100g/100ml Chinese Food Composition Table).
 * Specific multi-word dishes MUST appear before generic single-ingredient entries (e.g. 蛋炒饭 before 鸡蛋/米饭).
 */
interface BuiltinFoodDef {
  pattern: RegExp;
  name: string;
  per100g: { kcal: number; carb: number; protein: number; fat: number };
  defaultGrams: number;
  unit: string;
  measure?: 'g' | 'ml';
  /** Per-unit gram overrides for small natural counts (e.g. "5根青菜" ≈ 5 × 25g, not 5 bowls). */
  countUnitWeights?: Record<string, number>;
}

const COMMON_FOODS: BuiltinFoodDef[] = [
  // Sports nutrition & supplements
  { pattern: /能量胶|(?:\b|^)gel(?:\b|$)/i, name: '运动能量胶', per100g: { kcal: 250, carb: 62.5, protein: 0, fat: 0 }, defaultGrams: 40, unit: '条' },
  { pattern: /能量棒|蛋白棒/, name: '能量/蛋白棒', per100g: { kcal: 390, carb: 46, protein: 25, fat: 11 }, defaultGrams: 55, unit: '根' },
  { pattern: /运动饮料|电解质水|宝矿力|佳得乐|碳水粉|麦芽糊精/, name: '运动碳水饮料', per100g: { kcal: 28, carb: 7, protein: 0, fat: 0 }, defaultGrams: 500, unit: '瓶', measure: 'ml' },
  { pattern: /乳清蛋白粉|乳清蛋白|蛋白粉|酪蛋白|大豆蛋白|乳清/, name: '乳清蛋白粉', per100g: { kcal: 400, carb: 10, protein: 80, fat: 5 }, defaultGrams: 30, unit: '勺' },

  // Composite Chinese dishes & fast foods (must precede constituent ingredients)
  { pattern: /蛋炒饭|火腿炒饭|扬州炒饭|酱油炒饭|炒饭/, name: '蛋炒饭', per100g: { kcal: 175, carb: 25, protein: 5.2, fat: 6 }, defaultGrams: 280, unit: '碗' },
  { pattern: /番茄炒蛋|西红柿炒蛋|番茄炒鸡蛋|西红柿炒鸡蛋/, name: '番茄炒蛋', per100g: { kcal: 105, carb: 4.5, protein: 5.8, fat: 7.2 }, defaultGrams: 200, unit: '份' },
  { pattern: /盖浇饭|黄焖鸡米饭|黄焖鸡|煲仔饭|卤肉饭|咖喱饭/, name: '中式盖饭', per100g: { kcal: 155, carb: 20, protein: 7, fat: 5.2 }, defaultGrams: 380, unit: '份' },
  { pattern: /牛肉面|兰州拉面|牛肉粉|红烧牛肉面/, name: '牛肉面', per100g: { kcal: 110, carb: 15, protein: 5.5, fat: 3 }, defaultGrams: 450, unit: '碗' },
  { pattern: /夫妻肺片/, name: '夫妻肺片', per100g: { kcal: 185, carb: 3, protein: 16, fat: 12 }, defaultGrams: 150, unit: '份' },
  { pattern: /皮蛋瘦肉粥/, name: '皮蛋瘦肉粥', per100g: { kcal: 56, carb: 8.5, protein: 3, fat: 1 }, defaultGrams: 350, unit: '碗' },
  { pattern: /水饺|蒸饺|煎饺|饺子/, name: '饺子', per100g: { kcal: 215, carb: 28, protein: 8.5, fat: 7.5 }, defaultGrams: 25, unit: '个' },
  { pattern: /小馄饨|大馄饨|馄饨|云吞|抄手/, name: '馄饨', per100g: { kcal: 145, carb: 18, protein: 6.5, fat: 5.2 }, defaultGrams: 250, unit: '碗' },
  { pattern: /肉包|鲜肉包|酱肉包|叉烧包|小笼包/, name: '肉包', per100g: { kcal: 235, carb: 30, protein: 8, fat: 9 }, defaultGrams: 80, unit: '个' },
  { pattern: /菜包|素包|粉丝包|豆腐包|香菇青菜包|豆沙包/, name: '菜包/素包', per100g: { kcal: 195, carb: 36, protein: 5.5, fat: 3 }, defaultGrams: 80, unit: '个' },
  { pattern: /包子/, name: '包子', per100g: { kcal: 215, carb: 33, protein: 6.8, fat: 6 }, defaultGrams: 80, unit: '个' },
  { pattern: /肉夹馍/, name: '肉夹馍', per100g: { kcal: 260, carb: 32, protein: 11, fat: 10 }, defaultGrams: 160, unit: '个' },
  { pattern: /煎饼果子|手抓饼|煎饼|葱油饼/, name: '煎饼/手抓饼', per100g: { kcal: 265, carb: 36, protein: 7, fat: 10 }, defaultGrams: 150, unit: '份' },
  { pattern: /油条/, name: '油条', per100g: { kcal: 388, carb: 51, protein: 7, fat: 17.6 }, defaultGrams: 65, unit: '根' },
  { pattern: /烧饼|火烧/, name: '烧饼', per100g: { kcal: 310, carb: 52, protein: 8.5, fat: 7.5 }, defaultGrams: 90, unit: '个' },
  { pattern: /肠粉/, name: '肠粉', per100g: { kcal: 115, carb: 18, protein: 3.5, fat: 3 }, defaultGrams: 200, unit: '份' },
  { pattern: /寿司|饭团|紫菜包饭/, name: '寿司/饭团', per100g: { kcal: 155, carb: 29, protein: 4.5, fat: 2.2 }, defaultGrams: 120, unit: '个' },
  { pattern: /汤圆|元宵/, name: '汤圆', per100g: { kcal: 310, carb: 52, protein: 4.5, fat: 9.5 }, defaultGrams: 20, unit: '颗' },
  { pattern: /粽子/, name: '粽子', per100g: { kcal: 215, carb: 37, protein: 4.5, fat: 5.5 }, defaultGrams: 150, unit: '个' },
  { pattern: /螺蛳粉|酸辣粉|热干面|炸酱面/, name: '重味面粉', per100g: { kcal: 150, carb: 22, protein: 4.5, fat: 4.8 }, defaultGrams: 400, unit: '碗' },
  { pattern: /香菜面|方便面|泡面|火鸡面|干脆面/, name: '方便面', per100g: { kcal: 445, carb: 60, protein: 9.5, fat: 18.5 }, defaultGrams: 85, unit: '包' },
  { pattern: /汉堡/, name: '汉堡', per100g: { kcal: 255, carb: 28, protein: 12, fat: 10.5 }, defaultGrams: 180, unit: '个' },
  { pattern: /披萨/, name: '披萨', per100g: { kcal: 260, carb: 32, protein: 11, fat: 9.8 }, defaultGrams: 100, unit: '片' },
  { pattern: /凉皮/, name: '凉皮', per100g: { kcal: 125, carb: 22, protein: 3.5, fat: 2.5 }, defaultGrams: 300, unit: '碗' },

  // Dairy, beverages & soy drinks
  { pattern: /脱脂牛奶|脱脂奶/, name: '脱脂牛奶', per100g: { kcal: 35, carb: 4.9, protein: 3.4, fat: 0.2 }, defaultGrams: 250, unit: '杯', measure: 'ml' },
  { pattern: /低脂牛奶|低脂奶/, name: '低脂牛奶', per100g: { kcal: 47, carb: 4.8, protein: 3.3, fat: 1.5 }, defaultGrams: 250, unit: '杯', measure: 'ml' },
  { pattern: /无糖酸奶|希腊酸奶|脱脂酸奶/, name: '无糖/希腊酸奶', per100g: { kcal: 62, carb: 4.5, protein: 5.5, fat: 2.5 }, defaultGrams: 150, unit: '杯', measure: 'ml' },
  { pattern: /拿铁|卡布奇诺|澳白|奶咖/, name: '拿铁', per100g: { kcal: 48, carb: 3.8, protein: 2.5, fat: 2.5 }, defaultGrams: 300, unit: '杯', measure: 'ml' },
  { pattern: /纯牛奶|全脂牛奶|鲜牛奶|牛奶|纯奶/, name: '纯牛奶', per100g: { kcal: 65, carb: 4.8, protein: 3.2, fat: 3.6 }, defaultGrams: 250, unit: '盒', measure: 'ml' },
  { pattern: /酸奶/, name: '酸奶', per100g: { kcal: 78, carb: 10, protein: 3.2, fat: 2.8 }, defaultGrams: 150, unit: '杯', measure: 'ml' },
  { pattern: /烟熏芝士|芝士|奶酪/, name: '芝士/奶酪', per100g: { kcal: 325, carb: 2.5, protein: 22, fat: 25 }, defaultGrams: 25, unit: '片' },
  { pattern: /维他奶|豆奶/, name: '豆奶', per100g: { kcal: 54, carb: 7.5, protein: 2.5, fat: 1.6 }, defaultGrams: 250, unit: '盒', measure: 'ml' },
  { pattern: /无糖豆浆|纯豆浆/, name: '无糖豆浆', per100g: { kcal: 31, carb: 1.5, protein: 3, fat: 1.6 }, defaultGrams: 300, unit: '杯', measure: 'ml' },
  { pattern: /豆浆/, name: '豆浆', per100g: { kcal: 36, carb: 3, protein: 3, fat: 1.5 }, defaultGrams: 300, unit: '杯', measure: 'ml' },
  { pattern: /黑咖啡|美式|冰美式|浓缩|espresso/i, name: '黑咖啡/美式', per100g: { kcal: 3, carb: 0.3, protein: 0.1, fat: 0 }, defaultGrams: 300, unit: '杯', measure: 'ml' },
  { pattern: /奶茶/, name: '奶茶', per100g: { kcal: 75, carb: 12, protein: 1, fat: 2.5 }, defaultGrams: 400, unit: '杯', measure: 'ml' },
  { pattern: /可乐|雪碧|果汁|汽水|果茶|橙汁|苹果汁/, name: '含糖饮料/果汁', per100g: { kcal: 43, carb: 10.6, protein: 0.1, fat: 0 }, defaultGrams: 330, unit: '瓶', measure: 'ml' },
  { pattern: /椰子水/, name: '椰子水', per100g: { kcal: 20, carb: 4.5, protein: 0.2, fat: 0 }, defaultGrams: 330, unit: '瓶', measure: 'ml' },
  { pattern: /啤酒/, name: '啤酒', per100g: { kcal: 42, carb: 3.5, protein: 0.4, fat: 0 }, defaultGrams: 330, unit: '罐', measure: 'ml' },

  // Eggs & Soy products
  { pattern: /茶叶蛋|卤蛋|水煮蛋|煮蛋|鸡蛋|荷包蛋|煎蛋|鸭蛋/, name: '鸡蛋', per100g: { kcal: 144, carb: 1.8, protein: 12.8, fat: 10.2 }, defaultGrams: 54, unit: '个' },
  { pattern: /鹌鹑蛋/, name: '鹌鹑蛋', per100g: { kcal: 160, carb: 2, protein: 12.8, fat: 11 }, defaultGrams: 10, unit: '颗' },
  { pattern: /豆腐干|豆干|香干/, name: '豆干', per100g: { kcal: 140, carb: 4.5, protein: 16, fat: 6.5 }, defaultGrams: 100, unit: '份' },
  { pattern: /千张|豆皮|百叶豆腐|腐竹/, name: '豆皮/腐竹', per100g: { kcal: 250, carb: 10, protein: 24, fat: 12 }, defaultGrams: 80, unit: '份' },
  { pattern: /内酯豆腐|嫩豆腐|北豆腐|南豆腐|老豆腐|冻豆腐|日本豆腐|豆腐/, name: '豆腐', per100g: { kcal: 82, carb: 4, protein: 8.1, fat: 3.7 }, defaultGrams: 150, unit: '份' },
  { pattern: /素鸡|豆泡|油豆腐/, name: '素鸡/油豆腐', per100g: { kcal: 195, carb: 6, protein: 16, fat: 12 }, defaultGrams: 100, unit: '份' },
  { pattern: /毛豆/, name: '毛豆', per100g: { kcal: 131, carb: 10.5, protein: 13.1, fat: 5 }, defaultGrams: 100, unit: '份' },

  // Meat, poultry & seafood
  { pattern: /瘦猪肉|猪瘦肉|猪里脊|里脊肉|梅花肉瘦|瘦肉/, name: '瘦猪肉/里脊', per100g: { kcal: 143, carb: 1.5, protein: 20.3, fat: 6.2 }, defaultGrams: 150, unit: '份' },
  { pattern: /五花肉|扣肉|东坡肉|红烧肉/, name: '五花肉', per100g: { kcal: 395, carb: 1.5, protein: 14, fat: 37 }, defaultGrams: 120, unit: '份' },
  { pattern: /猪排骨|排骨|红烧排骨|糖醋排骨/, name: '猪排骨', per100g: { kcal: 278, carb: 2, protein: 18.3, fat: 22.3 }, defaultGrams: 150, unit: '份' },
  { pattern: /猪肉|炒肉|肉片|肉丝/, name: '猪肉', per100g: { kcal: 240, carb: 1.2, protein: 17.5, fat: 18 }, defaultGrams: 150, unit: '份' },
  { pattern: /猪肝|猪血|鸭血|牛肚|毛肚/, name: '内脏/血制品', per100g: { kcal: 115, carb: 2.5, protein: 16, fat: 4 }, defaultGrams: 120, unit: '份' },
  { pattern: /鸡胸肉|鸡胸|鸡丝/, name: '鸡胸肉', per100g: { kcal: 115, carb: 0, protein: 23, fat: 2.3 }, defaultGrams: 150, unit: '份' },
  { pattern: /白斩鸡|白切鸡|口水鸡|盐焗鸡/, name: '白斩鸡/鸡肉', per100g: { kcal: 175, carb: 0.5, protein: 20, fat: 10 }, defaultGrams: 150, unit: '份' },
  { pattern: /椒麻鸡腿|鸡腿肉|去皮鸡腿|琵琶腿|鸡腿|烤鸡|炸鸡/, name: '鸡腿肉', per100g: { kcal: 180, carb: 1, protein: 19, fat: 11 }, defaultGrams: 150, unit: '个' },
  { pattern: /鸡翅中|鸡翅/, name: '鸡翅', per100g: { kcal: 202, carb: 1.5, protein: 17.4, fat: 14 }, defaultGrams: 45, unit: '个' },
  { pattern: /鸡肉/, name: '鸡肉', per100g: { kcal: 150, carb: 0.5, protein: 21, fat: 6.8 }, defaultGrams: 150, unit: '份' },
  { pattern: /烤鸭|鸭胸|鸭肉|盐水鸭|卤鸭/, name: '鸭肉', per100g: { kcal: 220, carb: 0.5, protein: 16, fat: 17 }, defaultGrams: 150, unit: '份' },
  { pattern: /肥牛/, name: '肥牛', per100g: { kcal: 270, carb: 0.5, protein: 16, fat: 22.5 }, defaultGrams: 120, unit: '份' },
  { pattern: /瘦牛肉|牛腱|卤牛肉|牛肉干|牛排|牛肉/, name: '瘦牛肉', per100g: { kcal: 145, carb: 0.5, protein: 21, fat: 6.5 }, defaultGrams: 150, unit: '份' },
  { pattern: /羊肉|羊排|羊肉串/, name: '羊肉', per100g: { kcal: 203, carb: 0, protein: 19, fat: 14 }, defaultGrams: 150, unit: '份' },
  { pattern: /火腿|培根|午餐肉|香肠|腊肉|烤肠/, name: '加工肉/香肠', per100g: { kcal: 280, carb: 3, protein: 14, fat: 23.5 }, defaultGrams: 60, unit: '根' },
  { pattern: /三文鱼|鲑鱼/, name: '三文鱼', per100g: { kcal: 206, carb: 0, protein: 20.4, fat: 13.4 }, defaultGrams: 150, unit: '份' },
  { pattern: /金枪鱼|鳕鱼|龙利鱼|巴沙鱼|鲈鱼|鲫鱼|带鱼|黄鱼|鱼片|鱼肉|生鱼片/, name: '鱼肉', per100g: { kcal: 115, carb: 0.5, protein: 19, fat: 4 }, defaultGrams: 150, unit: '份' },
  { pattern: /虾仁|基围虾|大虾|对虾|白灼虾|虾/, name: '虾仁/虾', per100g: { kcal: 93, carb: 1, protein: 18.6, fat: 1.4 }, defaultGrams: 150, unit: '份' },
  { pattern: /鱿鱼|章鱼|生蚝|蛤蜊|扇贝|花甲|螃蟹|蟹|海鲜/, name: '贝类/海鲜', per100g: { kcal: 88, carb: 2.5, protein: 15, fat: 1.8 }, defaultGrams: 150, unit: '份' },

  // Staples & grains
  { pattern: /全麦面包|全麦吐司/, name: '全麦面包', per100g: { kcal: 245, carb: 43, protein: 9.5, fat: 3.5 }, defaultGrams: 60, unit: '片' },
  { pattern: /吐司|白面包|面包|贝果|法棍|欧包/, name: '面包/贝果', per100g: { kcal: 270, carb: 50, protein: 8.5, fat: 3.8 }, defaultGrams: 80, unit: '份' },
  { pattern: /馒头|花卷/, name: '馒头', per100g: { kcal: 223, carb: 47, protein: 7, fat: 1.1 }, defaultGrams: 100, unit: '个' },
  { pattern: /熟燕麦|燕麦粥|煮燕麦|麦片粥/, name: '熟燕麦粥', per100g: { kcal: 75, carb: 13, protein: 2.7, fat: 1.4 }, defaultGrams: 250, unit: '碗' },
  { pattern: /燕麦片|即食燕麦|生燕麦|燕麦|麦片/, name: '燕麦片', per100g: { kcal: 375, carb: 66, protein: 13, fat: 7 }, defaultGrams: 50, unit: '份' },
  { pattern: /白粥|大米粥|小米粥|稀饭|粥/, name: '粥/稀饭', per100g: { kcal: 46, carb: 9.8, protein: 1.1, fat: 0.2 }, defaultGrams: 300, unit: '碗' },
  { pattern: /糙米饭|杂粮饭|黑米饭|紫米饭|五谷饭|米饭|白饭/, name: '米饭', per100g: { kcal: 116, carb: 25.6, protein: 2.6, fat: 0.3 }, defaultGrams: 200, unit: '碗' },
  { pattern: /荞麦面|乌冬面|挂面|拉面|意面|意大利面|拌面|炒面|面条/, name: '面条', per100g: { kcal: 138, carb: 28, protein: 4.5, fat: 0.8 }, defaultGrams: 260, unit: '碗' },
  { pattern: /米粉|米线|河粉|红薯粉|粉丝/, name: '米粉/米线', per100g: { kcal: 115, carb: 25, protein: 2, fat: 0.4 }, defaultGrams: 280, unit: '碗' },
  { pattern: /蒸芋头|芋头/, name: '芋头', per100g: { kcal: 81, carb: 18.1, protein: 2.2, fat: 0.2 }, defaultGrams: 100, unit: '份', countUnitWeights: { 颗: 45, 个: 60, 块: 50 } },
  { pattern: /红薯|地瓜|白薯|紫薯/, name: '红薯/紫薯', per100g: { kcal: 99, carb: 23, protein: 1.6, fat: 0.2 }, defaultGrams: 160, unit: '根' },
  { pattern: /土豆|马铃薯/, name: '土豆', per100g: { kcal: 81, carb: 17.8, protein: 2.6, fat: 0.2 }, defaultGrams: 180, unit: '个' },
  { pattern: /玉米/, name: '玉米', per100g: { kcal: 106, carb: 22.8, protein: 4, fat: 1.2 }, defaultGrams: 150, unit: '根' },
  { pattern: /山药|铁棍山药/, name: '山药', per100g: { kcal: 57, carb: 12.4, protein: 1.9, fat: 0.2 }, defaultGrams: 150, unit: '份' },
  { pattern: /南瓜|贝贝南瓜/, name: '南瓜', per100g: { kcal: 38, carb: 8.8, protein: 1, fat: 0.1 }, defaultGrams: 150, unit: '份' },

  // Vegetables & mushrooms
  { pattern: /西蓝花|西兰花/, name: '西兰花', per100g: { kcal: 34, carb: 4.3, protein: 4.1, fat: 0.6 }, defaultGrams: 150, unit: '份', countUnitWeights: { 朵: 25, 根: 25 } },
  { pattern: /菠菜/, name: '菠菜', per100g: { kcal: 24, carb: 3.6, protein: 2.6, fat: 0.3 }, defaultGrams: 150, unit: '份', countUnitWeights: { 根: 25, 颗: 25, 棵: 30 } },
  { pattern: /生菜|油麦菜|茼蒿菜|茼蒿|空心菜|小白菜|大白菜|娃娃菜|白菜|芹菜|西芹|韭菜|芦笋|秋葵|青菜|油菜|菜心|芥蓝|花菜|菜花|包菜|卷心菜|圆白菜|紫甘蓝|绿叶菜|蔬菜|沙拉/, name: '绿叶蔬菜', per100g: { kcal: 22, carb: 3.6, protein: 1.8, fat: 0.3 }, defaultGrams: 150, unit: '份', countUnitWeights: { 根: 25, 颗: 25, 棵: 30, 片: 15 } },
  { pattern: /杏鲍菇|香菇|金针菇|平菇|木耳|口蘑|蘑菇|菌菇/, name: '菌菇', per100g: { kcal: 31, carb: 5.5, protein: 2.5, fat: 0.3 }, defaultGrams: 100, unit: '份', countUnitWeights: { 根: 50, 朵: 20, 个: 30 } },
  { pattern: /黄瓜|西葫芦|冬瓜|丝瓜|苦瓜/, name: '瓜类蔬菜', per100g: { kcal: 16, carb: 2.9, protein: 0.8, fat: 0.2 }, defaultGrams: 150, unit: '根' },
  { pattern: /小番茄|圣女果|番茄|西红柿/, name: '番茄/西红柿', per100g: { kcal: 19, carb: 3.9, protein: 0.9, fat: 0.2 }, defaultGrams: 150, unit: '个', countUnitWeights: { 颗: 15 } },
  { pattern: /胡萝卜|白萝卜|萝卜/, name: '萝卜', per100g: { kcal: 30, carb: 6.5, protein: 1, fat: 0.2 }, defaultGrams: 120, unit: '根' },
  { pattern: /茄子|青椒|彩椒|洋葱|豆芽|四季豆|荷兰豆|豇豆|豆角/, name: '家常蔬菜', per100g: { kcal: 28, carb: 5.2, protein: 1.4, fat: 0.2 }, defaultGrams: 150, unit: '份' },

  // Fruits
  { pattern: /牛油果|鳄梨/, name: '牛油果', per100g: { kcal: 160, carb: 8.5, protein: 2, fat: 14.7 }, defaultGrams: 75, unit: '个' },
  { pattern: /香蕉/, name: '香蕉', per100g: { kcal: 93, carb: 22.8, protein: 1.4, fat: 0.2 }, defaultGrams: 115, unit: '根' },
  { pattern: /苹果/, name: '苹果', per100g: { kcal: 53, carb: 13.7, protein: 0.3, fat: 0.2 }, defaultGrams: 180, unit: '个' },
  { pattern: /橙子|橘子|桔子|柚子|沃柑|砂糖橘/, name: '柑橘/橙子', per100g: { kcal: 47, carb: 11.8, protein: 0.9, fat: 0.2 }, defaultGrams: 150, unit: '个' },
  { pattern: /蓝莓|草莓|树莓/, name: '浆果/蓝莓', per100g: { kcal: 45, carb: 10.5, protein: 0.8, fat: 0.3 }, defaultGrams: 100, unit: '盒' },
  { pattern: /西瓜|哈密瓜|甜瓜/, name: '西瓜/甜瓜', per100g: { kcal: 31, carb: 7.5, protein: 0.6, fat: 0.1 }, defaultGrams: 200, unit: '份' },
  { pattern: /梨|桃|猕猴桃|奇异果|葡萄|提子|芒果|火龙果|车厘子|樱桃/, name: '水果', per100g: { kcal: 52, carb: 13, protein: 0.7, fat: 0.2 }, defaultGrams: 150, unit: '份' },

  // Nuts, fats & snacks
  { pattern: /花生|杏仁|巴旦木|核桃|腰果|开心果|夏威夷果|瓜子|混合坚果|坚果/, name: '坚果', per100g: { kcal: 590, carb: 18, protein: 20, fat: 50 }, defaultGrams: 25, unit: '份' },
  { pattern: /花生酱|芝麻酱/, name: '坚果酱', per100g: { kcal: 595, carb: 18, protein: 24, fat: 50 }, defaultGrams: 16, unit: '勺' },
  { pattern: /黑巧克力|巧克力/, name: '巧克力', per100g: { kcal: 545, carb: 52, protein: 6.5, fat: 33 }, defaultGrams: 25, unit: '块' },
  { pattern: /可颂|牛角包|蛋挞|蛋糕|甜甜圈|甜点|司康|麻薯/, name: '烘焙甜点', per100g: { kcal: 360, carb: 46, protein: 6.5, fat: 16.5 }, defaultGrams: 65, unit: '个' },
  { pattern: /冰淇淋|雪糕/, name: '冰淇淋', per100g: { kcal: 205, carb: 24, protein: 3.5, fat: 10.5 }, defaultGrams: 80, unit: '支' },
  { pattern: /薯片/, name: '薯片', per100g: { kcal: 535, carb: 53, protein: 6.5, fat: 33 }, defaultGrams: 40, unit: '袋' },
  { pattern: /饼干|曲奇|苏打饼|威化/, name: '饼干', per100g: { kcal: 460, carb: 66, protein: 8, fat: 18 }, defaultGrams: 50, unit: '份' },
];

const CN_NUM_MAP: Record<string, number> = {
  半: 0.5,
  一: 1,
  两: 2,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
};

function fmtPortionNum(n: number): string {
  const rounded = Math.round(n * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

function parseExplicitGramsOrMl(text: string): { amount: number; unit: 'g' | 'ml' } | null {
  // Handle Chinese fractional jin/liang like "半斤", "二两", "一斤"
  const cnJin = text.match(/(半|一|二|两|三|四|五)\s*斤/);
  if (cnJin) {
    const mult = CN_NUM_MAP[cnJin[1]] || 0;
    if (mult > 0) return { amount: mult * 500, unit: 'g' };
  }
  const cnLiang = text.match(/(半|一|二|三|四|五|六|七|八|九|十)\s*两(?!个|碗|杯|根|条|瓶|片|块|份|勺|只|包|袋|颗|棵)/);
  if (cnLiang) {
    const mult = CN_NUM_MAP[cnLiang[1]] || 0;
    if (mult > 0) return { amount: mult * 50, unit: 'g' };
  }

  const m = text.match(/(\d+(?:\.\d+)?)\s*(kg|千克|公斤|g|克|ml|毫升|l|升|斤|两)(?![a-zA-Z])/i);
  if (!m) return null;
  const rawVal = parseFloat(m[1]);
  if (!Number.isFinite(rawVal) || rawVal <= 0) return null;
  const rawUnit = m[2].toLowerCase();
  if (rawUnit === 'kg' || rawUnit === '千克' || rawUnit === '公斤') {
    const g = rawVal * 1000;
    return g <= 5000 ? { amount: g, unit: 'g' } : null;
  }
  if (rawUnit === 'l' || rawUnit === '升') {
    const ml = rawVal * 1000;
    return ml <= 5000 ? { amount: ml, unit: 'ml' } : null;
  }
  if (rawUnit === '斤') {
    const g = rawVal * 500;
    return g <= 5000 ? { amount: g, unit: 'g' } : null;
  }
  if (rawUnit === '两') {
    // Guard against phrases like "2两碗米饭" where 两 means 2? No, digit+两 before food is liang (50g)
    if (/[个碗杯根条瓶片块份勺只包袋颗棵]$/.test(text.slice(m.index! + m[0].length, m.index! + m[0].length + 1))) {
      return null;
    }
    const g = rawVal * 50;
    return g <= 2000 ? { amount: g, unit: 'g' } : null;
  }
  if (rawUnit === 'ml' || rawUnit === '毫升') {
    return rawVal <= 5000 ? { amount: rawVal, unit: 'ml' } : null;
  }
  return rawVal <= 5000 ? { amount: rawVal, unit: 'g' } : null;
}

function extractNaturalCount(text: string): { count: number; matchedUnit: string | null } {
  const numWithUnit = text.match(/(\d+(?:\.\d+)?)\s*(?:小|大|中)?\s*(个|颗|棵|朵|碗|根|条|瓶|盒|罐|杯|片|块|份|勺|只|包|袋|支)/);
  if (numWithUnit) {
    const n = parseFloat(numWithUnit[1]);
    if (Number.isFinite(n) && n > 0 && n <= 30) {
      return { count: n, matchedUnit: numWithUnit[2] };
    }
  }
  const bareNum = text.match(/(\d+(?:\.\d+)?)/);
  if (bareNum) {
    const n = parseFloat(bareNum[1]);
    if (Number.isFinite(n) && n > 0 && n <= 30) {
      return { count: n, matchedUnit: null };
    }
  }
  for (const [k, v] of Object.entries(CN_NUM_MAP)) {
    const re = new RegExp(`${k}\\s*(?:小|大|中)?\\s*(个|颗|棵|朵|碗|根|条|瓶|盒|罐|杯|片|块|份|勺|只|包|袋|支)`);
    const cm = text.match(re);
    if (cm) return { count: v, matchedUnit: cm[1] };
  }
  for (const [k, v] of Object.entries(CN_NUM_MAP)) {
    if (text.includes(k)) return { count: v, matchedUnit: null };
  }
  return { count: 1, matchedUnit: null };
}

function parseCustomFoodQuantity(clause: string, food: CustomFoodItem): { mult: number; portion: string } {
  // Handle base-weight / volume units like "100g", "100克", "50g", "100ml"
  const unitWeightMatch = food.unit.trim().match(/^(\d+(?:\.\d+)?)\s*(g|克|ml|毫升)$/i);
  if (unitWeightMatch) {
    const baseAmt = parseFloat(unitWeightMatch[1]);
    const unitKind = unitWeightMatch[2].toLowerCase();
    const isVol = unitKind === 'ml' || unitKind === '毫升';
    const clauseAmtMatch = clause.match(
      isVol ? /(\d+(?:\.\d+)?)\s*(?:ml|毫升)/i : /(\d+(?:\.\d+)?)\s*(?:g|克)/i
    );
    if (clauseAmtMatch && baseAmt > 0) {
      const actual = parseFloat(clauseAmtMatch[1]);
      if (actual > 0) {
        return {
          mult: actual / baseAmt,
          portion: `${actual}${isVol ? 'ml' : 'g'}`,
        };
      }
    }
  }

  // Strip the matched food name itself so digits inside food names don't confuse quantity parsing
  const stripped = clause.replace(new RegExp(food.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'ig'), ' ');
  const multMatch = stripped.match(/(?:[*×xX]\s*(\d+(?:\.\d+)?))|(\d+(?:\.\d+)?)/);
  let qty = 1;
  if (multMatch) {
    const raw = parseFloat(multMatch[1] || multMatch[2]);
    if (raw > 0 && raw <= 50) qty = raw;
  } else {
    const cnMap: Record<string, number> = {
      半: 0.5,
      一: 1,
      两: 2,
      二: 2,
      三: 3,
      四: 4,
      五: 5,
      六: 6,
      七: 7,
      八: 8,
      九: 9,
      十: 10,
    };
    for (const [k, v] of Object.entries(cnMap)) {
      if (stripped.includes(k)) {
        qty = v;
        break;
      }
    }
  }
  const qtyText = Number.isInteger(qty) ? String(qty) : String(Math.round(qty * 10) / 10);
  return { mult: qty, portion: `${qtyText}${food.unit}` };
}

/**
 * Detect whether a meal / supplement chat message asks to save this intake as a reusable
 * combo / preset in the user's Custom Food Library (e.g. "保存为套餐", "存成早间补剂套餐", "存入食物库").
 */
export function detectSaveComboIntent(rawText: string): {
  wantsSave: boolean;
  customName: string | null;
} {
  const msg = String(rawText || '').trim();
  if (!msg) return { wantsSave: false, customName: null };

  const saveRe =
    /(?:(?:保存|存|记|加入|添加|设)(?:为|成|到|进)?(?:我的)?(?:食物库|食物表|[^\s，,。；;]{0,14}(?:套餐|组合)|常用餐|常用补剂)|存(?:进|入|到)?食物库|save\s+(?:this\s+)?(?:as\s+|to\s+)?(?:a\s+)?(?:combo|preset|stack|my foods|food library))/i;
  if (!saveRe.test(msg)) return { wantsSave: false, customName: null };

  // Try to extract an explicit custom name like "保存为早间补剂套餐" / "存成「早间套餐」" / "保存为套餐叫早间补剂"
  const explicitPatterns = [
    /(?:保存为|存为|存成|设为|命名为?|叫做?|叫)\s*[「『"“']?([^\s，。！？,.!?、；;」』"”']{2,20})[」』"”']?/i,
    /save\s+(?:this\s+)?as\s+["']?([a-zA-Z0-9 _-]{2,24})["']?/i,
  ];
  const GENERIC_NAMES = new Set([
    '套餐',
    '组合',
    '食物库',
    '我的食物库',
    '食物表',
    '我的食物表',
    '常用',
    '常用餐',
    '常用补剂',
    '一个套餐',
    'combo',
    'preset',
    'a combo',
    'my foods',
    'food library',
  ]);
  for (const re of explicitPatterns) {
    const m = msg.match(re);
    const candidate = (m?.[1] || '').trim();
    if (candidate && !GENERIC_NAMES.has(candidate.toLowerCase())) {
      return { wantsSave: true, customName: candidate.slice(0, 28) };
    }
  }
  return { wantsSave: true, customName: null };
}

/**
 * Strip trailing save-as-combo instructions so meal parsers don't treat "保存为套餐" as a food item.
 */
export function stripSaveComboCommand(rawText: string): string {
  return String(rawText || '')
    .replace(
      /[\s，,。；;]*(?:并|并且|顺便|顺手|帮我|请)?(?:(?:保存|存|记|加入|添加|设)(?:为|成|到|进)?(?:我的)?(?:食物库|食物表|[^\s，,。；;]{0,12}(?:套餐|组合)|常用餐|常用补剂)|存(?:进|入|到)?食物库|save\s+(?:this\s+)?(?:as\s+|to\s+)?(?:a\s+)?(?:combo|preset|stack|my foods|food library)[\w\s-]{0,20})[\s，,。！!]*$/i,
      ''
    )
    .trim();
}

const MICRO_SHORT_LABEL_ZH: Record<string, string> = {
  sodium: '电解质',
  iron: '铁',
  magnesium: '镁',
  vitamin_d: '维D',
  creatine: '肌酸',
  caffeine: '咖啡因',
};

const MICRO_SHORT_LABEL_EN: Record<string, string> = {
  sodium: 'Sodium',
  iron: 'Iron',
  magnesium: 'Mg',
  vitamin_d: 'VitD',
  creatine: 'Creatine',
  caffeine: 'Caffeine',
};

/**
 * Build a concise, readable combo name using mid-dot `·` (never `+`, so meal chunk splitters never break it!).
 * e.g. items=[鱼油], micros=[iron, vitamin_d] -> "鱼油·铁·维D套餐"
 */
export function composeComboFoodName(
  items: FoodItemEstimate[],
  micros: Array<{ key: string; label?: string }>,
  locale: 'zh' | 'en' = 'zh'
): string {
  const parts: string[] = [];
  const seen = new Set<string>();
  const addPart = (raw: string) => {
    const clean = String(raw || '')
      .replace(/[（(][^）)]*[）)]/g, '')
      .replace(/\s+/g, '')
      .trim();
    if (!clean) return;
    const norm = clean.toLowerCase();
    if (seen.has(norm)) return;
    seen.add(norm);
    parts.push(clean);
  };

  for (const it of items) {
    // Skip generic micro entries that will be represented more concisely via micro short labels
    const lower = String(it.name || '').toLowerCase();
    const isRedundantMicro = micros.some((m) => {
      if (m.key === 'iron') return /铁|iron/.test(lower);
      if (m.key === 'vitamin_d') return /维\s*d|vd|d3|钙|vit.*d/.test(lower);
      if (m.key === 'magnesium') return /镁|magnesium/.test(lower);
      if (m.key === 'creatine') return /肌酸|creatine/.test(lower);
      if (m.key === 'sodium') return /电解质|盐丸|补钠|sodium/.test(lower);
      return false;
    });
    if (!isRedundantMicro) addPart(it.name);
  }
  for (const m of micros) {
    const lbl =
      locale === 'en'
        ? MICRO_SHORT_LABEL_EN[m.key] || m.label || m.key
        : MICRO_SHORT_LABEL_ZH[m.key] || m.label || m.key;
    addPart(lbl);
  }

  if (parts.length === 0) {
    return locale === 'en' ? 'Daily Stack' : '常用套餐';
  }
  const joined = parts.slice(0, 4).join('·');
  const suffix = locale === 'en' ? ' Stack' : '套餐';
  const full = joined.endsWith(suffix) ? joined : `${joined}${suffix}`;
  return full.slice(0, 28);
}

/**
 * Priority-match user's custom food library BEFORE built-in dictionary or LLM estimation.
 * Longer custom food names match first (e.g. "迈胜能量胶" beats "能量胶").
 * Also returns the matched CustomFoodItem records so callers can trigger `linkedMicronutrients`.
 */
export function matchCustomFoodsFromMealText(
  rawText: string,
  customFoods: CustomFoodItem[]
): {
  matchedItems: FoodItemEstimate[];
  unmatchedClauses: string[];
  matchedCustomFoods: CustomFoodItem[];
} {
  const hasPlusInFoodName = (customFoods || []).some((f) => f.name && /[+＋]/.test(f.name));
  const splitRe = hasPlusInFoodName ? /[,，、;；\n和与]+/ : /[,，、;；\n+＋和与]+/;
  const chunks = rawText
    .split(splitRe)
    .map((s) => s.trim())
    .filter(Boolean);

  if (!customFoods || customFoods.length === 0) {
    return { matchedItems: [], unmatchedClauses: chunks, matchedCustomFoods: [] };
  }

  const sortedFoods = [...customFoods]
    .filter((f) => f.name && f.name.trim().length > 0)
    .sort((a, b) => b.name.trim().length - a.name.trim().length);

  const matchedItems: FoodItemEstimate[] = [];
  const unmatchedClauses: string[] = [];
  const matchedCustomFoods: CustomFoodItem[] = [];

  for (const clause of chunks) {
    const lowerClause = clause.toLowerCase();
    const hit = sortedFoods.find((f) => lowerClause.includes(f.name.trim().toLowerCase()));
    if (hit) {
      const { mult, portion } = parseCustomFoodQuantity(clause, hit);
      matchedCustomFoods.push(hit);
      matchedItems.push({
        name: hit.name,
        portion,
        kcal: Math.max(0, Math.round(hit.kcal * mult)),
        carbG: Math.max(0, Math.round(hit.carbG * mult)),
        proteinG: Math.max(0, Math.round(hit.proteinG * mult)),
        fatG: Math.max(0, Math.round(hit.fatG * mult)),
        source: 'custom',
      });
    } else {
      unmatchedClauses.push(clause);
    }
  }

  return { matchedItems, unmatchedClauses, matchedCustomFoods };
}

export function fallbackParseChineseMeal(rawText: string): FoodItemEstimate[] {
  const chunks = String(rawText || '')
    .split(/[,，、;；。！？!?\n+＋和与]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const items: FoodItemEstimate[] = [];

  for (const chunk of chunks) {
    const hit = COMMON_FOODS.find((f) => f.pattern.test(chunk));
    const explicit = parseExplicitGramsOrMl(chunk);
    if (hit) {
      let grams: number;
      let portion: string;
      if (explicit) {
        grams = explicit.amount;
        portion = `${fmtPortionNum(explicit.amount)}${hit.measure === 'ml' && explicit.unit === 'g' ? 'ml' : explicit.unit}`;
      } else {
        const { count, matchedUnit } = extractNaturalCount(chunk);
        const unitWeight =
          matchedUnit && hit.countUnitWeights?.[matchedUnit]
            ? hit.countUnitWeights[matchedUnit]
            : hit.defaultGrams;
        grams = count * unitWeight;
        const displayUnit =
          matchedUnit && hit.countUnitWeights?.[matchedUnit] ? matchedUnit : hit.unit;
        portion = `${fmtPortionNum(count)}${displayUnit}`;
      }
      const scale = grams / 100;
      items.push({
        name: hit.name,
        portion,
        kcal: Math.round(hit.per100g.kcal * scale),
        carbG: Math.round(hit.per100g.carb * scale),
        proteinG: Math.round(hit.per100g.protein * scale),
        fatG: Math.round(hit.per100g.fat * scale),
        source: 'builtin',
      });
    } else if (chunk.length >= 2) {
      if (explicit) {
        const isDrink = explicit.unit === 'ml';
        const density = isDrink
          ? { kcal: 45, carb: 8, protein: 1, fat: 0.8 }
          : { kcal: 150, carb: 18, protein: 7, fat: 5 };
        const scale = explicit.amount / 100;
        items.push({
          name: chunk.slice(0, 18),
          portion: `${fmtPortionNum(explicit.amount)}${explicit.unit}`,
          kcal: Math.max(5, Math.round(density.kcal * scale)),
          carbG: Math.round(density.carb * scale),
          proteinG: Math.round(density.protein * scale),
          fatG: Math.round(density.fat * scale),
          source: 'builtin',
        });
      } else {
        items.push({
          name: chunk.slice(0, 18),
          portion: '1份（估算）',
          kcal: 180,
          carbG: 22,
          proteinG: 8,
          fatG: 6,
          source: 'builtin',
        });
      }
    }
  }

  if (items.length === 0) {
    items.push({
      name: String(rawText || '').trim().slice(0, 20) || '自定义餐食',
      portion: '1份（估算）',
      kcal: 180,
      carbG: 22,
      proteinG: 8,
      fatG: 6,
      source: 'builtin',
    });
  }
  return items;
}

const LEGACY_NON_INT_PORTION_RE = /^\d+\.\d+(?:杯|碗|份|份\(50g\)|个|根|条|瓶|盒|罐|片|块|勺|只|包|袋)$/;
const EXPLICIT_WEIGHT_HINT_RE = /\d+(?:\.\d+)?\s*(?:kg|千克|公斤|g|克|ml|毫升|l|升|斤|两)/i;

/**
 * Detects legacy meal entries polluted by the pre-fix 17-word regex fallback:
 * - hard 220 kcal / 28g carb / 10g protein fallback items (`source: 'builtin' | 'fallback'`)
 * - `/150` gram/ml bug (e.g. `牛奶250ml` -> `1.7杯 / 255 kcal`, `全麦面包100g` -> `0.7份`, `燕麦200g` -> `1.3份(50g)`, `米饭170g` -> `1.1碗`)
 * - leafy-green count bug (e.g. `5根青菜` -> `5份 / 325 kcal`)
 */
export function isLegacyDirtyFallbackMeal(entry: MealLogEntry): boolean {
  if (!entry || !entry.rawText || !Array.isArray(entry.items) || entry.items.length === 0) {
    return false;
  }
  const hasWeightInRaw = EXPLICIT_WEIGHT_HINT_RE.test(entry.rawText);
  return entry.items.some((it) => {
    const src = it?.source as string | undefined;
    if (src !== 'builtin' && src !== 'fallback') return false;
    if (it.kcal === 220 && it.carbG === 28 && it.proteinG === 10) return true;
    if (it.kcal === 255 && /牛奶|酸奶|拿铁/.test(it.name || '') && /250\s*(?:ml|毫升)/i.test(entry.rawText)) {
      return true;
    }
    if (hasWeightInRaw && LEGACY_NON_INT_PORTION_RE.test(String(it.portion || ''))) {
      return true;
    }
    if (
      it.name === '绿叶蔬菜' &&
      /根|颗|棵|朵/.test(entry.rawText) &&
      /份$/.test(String(it.portion || '')) &&
      it.kcal >= 130
    ) {
      return true;
    }
    return false;
  });
}

/**
 * Auto-heals legacy broken fallback meal records in-place using the upgraded per-100g parser.
 * Strictly idempotent: returns the number of entries actually modified.
 */
export function healLegacyFallbackNutritionLogs(
  nutritionLogs: Record<string, MealLogEntry[]> | undefined,
  customFoods?: CustomFoodItem[]
): number {
  if (!nutritionLogs || typeof nutritionLogs !== 'object') return 0;
  let healed = 0;
  for (const list of Object.values(nutritionLogs)) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      if (!isLegacyDirtyFallbackMeal(entry)) continue;
      // Preserve any custom/AI items if a meal mixed custom + legacy builtin items
      const allLegacySource = entry.items.every((it) => {
        const src = it?.source as string | undefined;
        return src === 'builtin' || src === 'fallback';
      });
      let nextItems: FoodItemEstimate[];
      if (allLegacySource || !customFoods?.length) {
        nextItems = fallbackParseChineseMeal(entry.rawText);
      } else {
        const matched = matchCustomFoodsFromMealText(entry.rawText, customFoods);
        const rest = matched.unmatchedClauses.length > 0
          ? fallbackParseChineseMeal(matched.unmatchedClauses.join('、'))
          : [];
        nextItems = [...matched.matchedItems, ...rest];
      }
      if (nextItems.length === 0) continue;
      const nextTotalKcal = Math.round(nextItems.reduce((s, i) => s + i.kcal, 0) * 10) / 10;
      const nextCarbG = Math.round(nextItems.reduce((s, i) => s + i.carbG, 0) * 10) / 10;
      const nextProteinG = Math.round(nextItems.reduce((s, i) => s + i.proteinG, 0) * 10) / 10;
      const nextFatG = Math.round(nextItems.reduce((s, i) => s + i.fatG, 0) * 10) / 10;
      const changed =
        JSON.stringify(entry.items) !== JSON.stringify(nextItems) ||
        entry.totalKcal !== nextTotalKcal ||
        entry.carbG !== nextCarbG ||
        entry.proteinG !== nextProteinG ||
        entry.fatG !== nextFatG;
      if (changed) {
        entry.items = nextItems;
        entry.totalKcal = nextTotalKcal;
        entry.carbG = nextCarbG;
        entry.proteinG = nextProteinG;
        entry.fatG = nextFatG;
        healed++;
      }
    }
  }
  return healed;
}

/**
 * Reverse-calculates practical Chinese meals (with cooked/raw gram weights!) to fill
 * today's remaining Calorie + Carb + Protein gap.
 * - Strictly anchored to `remaining.kcal` (never ignores remaining calories or overshoots protein via staple protein).
 * - Time-of-day aware: after 20:30 (or after dinner in the evening) switches to sleep-safe light snacks
 *   instead of recommending a 750g cooked dinner or "office snack" at bedtime!
 */
export function suggestGapFillMeals(params: {
  remaining: { kcal: number; carbG: number; proteinG: number; fatG: number };
  customFoods: CustomFoodItem[];
  goal: NutritionGoal;
  localHour?: number;
  localMinute?: number;
  isToday?: boolean;
  hasDinnerLogged?: boolean;
  tomorrowWorkoutTitle?: string;
}): NutritionGapFillPlan {
  const remCarb = Math.max(0, Math.round(params.remaining.carbG));
  const remProt = Math.max(0, Math.round(params.remaining.proteinG));
  const remFat = Math.max(0, Math.round(params.remaining.fatG));
  const remKcal = Math.max(0, Math.round(params.remaining.kcal));

  if (remKcal < 100) {
    return {
      remaining: { kcal: remKcal, carbG: remCarb, proteinG: remProt, fatG: remFat },
      headline:
        remKcal <= 0
          ? '今日热量预算已满，无需再补餐。'
          : `今日仅剩 ${remKcal} kcal，已基本达标，无需再加餐。`,
      options: [],
    };
  }

  const isToday = params.isToday !== false;
  const hasClock = typeof params.localHour === 'number' && Number.isFinite(params.localHour);
  const hourInt = hasClock ? Math.max(0, Math.min(23, Math.floor(params.localHour!))) : 12;
  const minInt =
    hasClock && typeof params.localMinute === 'number' && Number.isFinite(params.localMinute)
      ? Math.max(0, Math.min(59, Math.floor(params.localMinute)))
      : 0;
  const timeHour = hourInt + minInt / 60;
  const hourLabel = `${hourInt}:${String(minInt).padStart(2, '0')}`;
  const isLateNight =
    isToday &&
    hasClock &&
    (timeHour >= 20.5 || timeHour < 5 || (timeHour >= 19.5 && Boolean(params.hasDinnerLogged)));

  const options: NutritionGapSuggestionOption[] = [];

  // Helper to format custom food portion smoothly while respecting a strict calorie ceiling
  const scaleCustom = (food: CustomFoodItem, multRaw: number, maxKcal: number) => {
    const kcalCapMult = food.kcal > 0 ? Math.floor(((maxKcal * 1.05) / food.kcal) * 2) / 2 : 4;
    const bounded = Math.min(multRaw, Math.max(0.5, kcalCapMult));
    const mult = Math.max(0.5, Math.min(4, Math.round(bounded * 2) / 2));
    const unitWeight = food.unit.match(/^(\d+(?:\.\d+)?)\s*(g|克|ml|毫升)$/i);
    const portionLabel = unitWeight
      ? `${Math.round(parseFloat(unitWeight[1]) * mult)}${unitWeight[2]}`
      : `${mult}${food.unit}`;
    return {
      name: food.name,
      portionLabel,
      kcal: Math.round(food.kcal * mult),
      carbG: Math.round(food.carbG * mult),
      proteinG: Math.round(food.proteinG * mult),
      fatG: Math.round(food.fatG * mult),
      fromCustom: true,
    };
  };

  // ── Late-Night / Pre-Sleep Mode (>=20:30, <05:00, or post-dinner >=19:30) ──
  // Never recommend a 750g cooked dinner or "office snack" at bedtime!
  if (isLateNight) {
    const sleepCapKcal =
      params.goal === 'fat_loss' && !params.tomorrowWorkoutTitle
        ? 220
        : params.tomorrowWorkoutTitle
          ? 350
          : 280;
    const targetKcal = Math.min(remKcal, sleepCapKcal);

    // Optional light custom food match (low-fat, fits sleep-safe budget)
    if (params.customFoods.length > 0) {
      const lightCustoms = [...params.customFoods]
        .filter((f) => f.kcal >= 40 && f.kcal <= targetKcal * 1.1 && f.fatG <= 10)
        .sort((a, b) => b.proteinG + b.carbG * 0.4 - (a.proteinG + a.carbG * 0.4));
      if (lightCustoms.length > 0) {
        const items: NutritionGapSuggestionOption['items'] = [];
        let leftK = targetKcal;
        const first = lightCustoms[0];
        const firstScaled = scaleCustom(first, Math.min(2, leftK / Math.max(1, first.kcal)), leftK);
        if (firstScaled.kcal <= targetKcal * 1.08) {
          items.push(firstScaled);
          leftK = Math.max(0, leftK - firstScaled.kcal);
        }
        const second = lightCustoms.find((f) => f.id !== first.id && f.kcal * 0.5 <= leftK);
        if (second && leftK >= 70) {
          const secondScaled = scaleCustom(second, Math.min(1.5, leftK / Math.max(1, second.kcal)), leftK);
          if (secondScaled.kcal <= leftK * 1.1) {
            items.push(secondScaled);
          }
        }
        if (items.length > 0) {
          const totalKcal = items.reduce((s, x) => s + x.kcal, 0);
          const totalCarbG = items.reduce((s, x) => s + x.carbG, 0);
          const totalProteinG = items.reduce((s, x) => s + x.proteinG, 0);
          const totalFatG = items.reduce((s, x) => s + x.fatG, 0);
          options.push({
            title: '方案 A · 睡前轻补（你的常用食物）',
            tag: '自定义轻补',
            items,
            totalKcal,
            totalCarbG,
            totalProteinG,
            totalFatG,
            note: '控制睡前体积与脂肪，避免影响深睡与次日 HRV。',
          });
        }
      }
    }

    // Sleep-Safe Option 1: Slow-digesting protein + light fruit (strictly <= targetKcal)
    {
      const items: NutritionGapSuggestionOption['items'] = [];
      let leftK = targetKcal;
      if (remProt >= 22 && leftK >= 190) {
        items.push({
          name: '无蔗糖希腊酸奶 / 乳清蛋白（温水冲）',
          portionLabel: '1 份',
          kcal: 120,
          carbG: 6,
          proteinG: 20,
          fatG: 2,
        });
        leftK -= 120;
      } else if (leftK >= 100) {
        const ml = Math.min(250, Math.max(150, Math.round((Math.min(leftK * 0.65, 150) / 0.6) / 50) * 50));
        const kcal = Math.round(ml * 0.6);
        items.push({
          name: '无蔗糖希腊酸奶 / 温脱脂奶',
          portionLabel: `${ml}ml`,
          kcal,
          carbG: Math.round(ml * 0.05),
          proteinG: Math.round(ml * 0.06),
          fatG: Math.round(ml * 0.015),
        });
        leftK -= kcal;
      }

      if (leftK >= 85 && remCarb >= 18) {
        items.push({
          name: '香蕉 / 奇异果',
          portionLabel: '1 根 / 1 个',
          kcal: 95,
          carbG: 23,
          proteinG: 1,
          fatG: 0,
        });
        leftK -= 95;
      } else if (leftK >= 45 && remCarb >= 10) {
        items.push({
          name: '香蕉',
          portionLabel: '半根',
          kcal: 50,
          carbG: 12,
          proteinG: 1,
          fatG: 0,
        });
        leftK -= 50;
      }

      if (leftK >= 80 && remCarb >= 25 && params.tomorrowWorkoutTitle) {
        const oatsG = Math.min(30, Math.max(20, Math.round((leftK / 3.7) / 5) * 5));
        items.push({
          name: '即食燕麦（温奶冲泡）',
          portionLabel: `${oatsG}g`,
          kcal: Math.round(oatsG * 3.7),
          carbG: Math.round(oatsG * 0.65),
          proteinG: Math.round(oatsG * 0.13),
          fatG: Math.round(oatsG * 0.06),
        });
      }

      if (items.length > 0) {
        const totalKcal = items.reduce((s, x) => s + x.kcal, 0);
        const totalCarbG = items.reduce((s, x) => s + x.carbG, 0);
        const totalProteinG = items.reduce((s, x) => s + x.proteinG, 0);
        const totalFatG = items.reduce((s, x) => s + x.fatG, 0);
        const letter = String.fromCharCode(65 + options.length);
        options.push({
          title: `方案 ${letter} · 睡前轻补（高蛋白缓释，不撑胃）`,
          tag: '睡前轻补',
          items,
          totalKcal,
          totalCarbG,
          totalProteinG,
          totalFatG,
          note: '低脂好消化，睡前不饿可不吃。',
        });
      }
    }

    // Sleep-Safe Option 2: Light carb + warm skim milk (only if carb gap >= 20 and targetKcal >= 140)
    if (remCarb >= 20 && targetKcal >= 140) {
      const items: NutritionGapSuggestionOption['items'] = [];
      let leftK = targetKcal;
      const breadCount = leftK >= 280 && remCarb >= 50 ? 1.5 : 1;
      const breadKcal = Math.round(breadCount * 125);
      if (breadKcal <= leftK) {
        items.push({
          name: '低油吐司 / 小馒头',
          portionLabel: breadCount === 1.5 ? '1.5 片（约 75g）' : '1 片（约 50g）',
          kcal: breadKcal,
          carbG: Math.round(breadCount * 24),
          proteinG: Math.round(breadCount * 4),
          fatG: Math.round(breadCount * 1),
        });
        leftK -= breadKcal;
      }
      if (leftK >= 65) {
        const milkMl = Math.min(250, Math.max(150, Math.round((leftK / 0.36) / 50) * 50));
        items.push({
          name: '温脱脂奶 / 无糖豆浆',
          portionLabel: `${milkMl}ml`,
          kcal: Math.round(milkMl * 0.36),
          carbG: Math.round(milkMl * 0.045),
          proteinG: Math.round(milkMl * 0.035),
          fatG: Math.round(milkMl * 0.005),
        });
      }
      if (items.length > 0) {
        const totalKcal = items.reduce((s, x) => s + x.kcal, 0);
        const totalCarbG = items.reduce((s, x) => s + x.carbG, 0);
        const totalProteinG = items.reduce((s, x) => s + x.proteinG, 0);
        const totalFatG = items.reduce((s, x) => s + x.fatG, 0);
        const letter = String.fromCharCode(65 + options.length);
        options.push({
          title: `方案 ${letter} · 睡前微补碳（低脂易消化）`,
          tag: '睡前轻补',
          items,
          totalKcal,
          totalCarbG,
          totalProteinG,
          totalFatG,
          note: '胃排空快，适合明早有课垫一点糖原。',
        });
      }
    }

    const headline =
      remKcal > sleepCapKcal + 60
        ? params.hasDinnerLogged
          ? `剩余 ${remKcal} kcal（碳 ${remCarb}g · 蛋 ${remProt}g · 脂 ${remFat}g）· 已到 ${hourLabel} 且晚餐已记，临睡仅建议 ≤${targetKcal} kcal 轻补，其余顺延明日。`
          : `剩余 ${remKcal} kcal（碳 ${remCarb}g · 蛋 ${remProt}g · 脂 ${remFat}g）· 已到 ${hourLabel}，不建议睡前硬吃正餐（若晚餐未记请先补记）；仅建议 ≤${targetKcal} kcal 轻补。`
        : `剩余 ${remKcal} kcal（碳 ${remCarb}g · 蛋 ${remProt}g · 脂 ${remFat}g）· ${hourLabel} 睡前轻补方案（≤${targetKcal} kcal）。`;

    return {
      remaining: { kcal: remKcal, carbG: remCarb, proteinG: remProt, fatG: remFat },
      headline,
      options,
    };
  }

  // ── Daytime / Pre-Dinner Mode: Strictly aligned to `remKcal` (single meal <= 900 kcal) ──
  const singleMealCap = 900;
  const targetKcal = Math.min(remKcal, singleMealCap);
  const isSplitAcrossMeals = remKcal > singleMealCap + 80;

  // Option A: Custom Food Library Priority (strictly capped to targetKcal)
  if (params.customFoods.length > 0) {
    const carbSources = [...params.customFoods]
      .filter((f) => f.carbG >= 15 && f.kcal > 0)
      .sort((a, b) => b.carbG / Math.max(1, b.kcal) - a.carbG / Math.max(1, a.kcal));
    const protSources = [...params.customFoods]
      .filter((f) => f.proteinG >= 10 && f.kcal > 0)
      .sort((a, b) => b.proteinG / Math.max(1, b.kcal) - a.proteinG / Math.max(1, a.kcal));

    const items: NutritionGapSuggestionOption['items'] = [];
    let leftK = targetKcal;
    let leftC = remCarb;
    let leftP = remProt;

    if (leftP >= 12 && protSources.length > 0 && leftK >= 80) {
      const pf = protSources[0];
      const desiredMult = Math.min(3, Math.max(0.5, leftP / Math.max(1, pf.proteinG)));
      const scaled = scaleCustom(pf, desiredMult, Math.min(leftK, targetKcal * 0.5));
      if (scaled.kcal <= leftK * 1.08) {
        items.push(scaled);
        leftK = Math.max(0, leftK - scaled.kcal);
        leftC = Math.max(0, leftC - scaled.carbG);
        leftP = Math.max(0, leftP - scaled.proteinG);
      }
    }

    if (leftC >= 18 && carbSources.length > 0 && leftK >= 70) {
      const cf = carbSources.find((f) => !items.some((x) => x.name === f.name)) || carbSources[0];
      const desiredMult = Math.min(3.5, Math.max(0.5, leftC / Math.max(1, cf.carbG)));
      const scaled = scaleCustom(cf, desiredMult, leftK);
      if (scaled.kcal <= leftK * 1.1) {
        items.push(scaled);
        leftK = Math.max(0, leftK - scaled.kcal);
        leftC = Math.max(0, leftC - scaled.carbG);
      }
    }

    if (items.length > 0) {
      const totalKcal = items.reduce((s, x) => s + x.kcal, 0);
      const totalCarbG = items.reduce((s, x) => s + x.carbG, 0);
      const totalProteinG = items.reduce((s, x) => s + x.proteinG, 0);
      const totalFatG = items.reduce((s, x) => s + x.fatG, 0);
      options.push({
        title: '方案 A · 优先按你的自定义食物表凑餐',
        tag: '自定义表优先',
        items,
        totalKcal,
        totalCarbG,
        totalProteinG,
        totalFatG,
        note: `按你保存的常用食物精确反推，约补齐 ${totalKcal} kcal。`,
      });
    }
  }

  // Option B: Calibrated Weighed Meal (only when targetKcal >= 280; accounts for staple protein & exact remKcal!)
  if (targetKcal >= 280) {
    const items: NutritionGapSuggestionOption['items'] = [];
    // Reserve ~2.1g protein per 100 kcal of staple carbs so total protein lands RIGHT ON remProt
    const roughCarbKcal = Math.max(0, targetKcal - Math.min(targetKcal * 0.42, remProt * 5.6));
    const estStapleProt = Math.round((roughCarbKcal / 100) * 2.1);
    const needMeatP = Math.max(0, remProt - estStapleProt);
    let leftK = targetKcal;

    if (needMeatP >= 12) {
      const maxMeatByKcal = Math.floor((targetKcal * 0.52) / 1.32 / 10) * 10;
      const meatGrams = Math.min(240, maxMeatByKcal, Math.max(50, Math.round((needMeatP / 0.23) / 10) * 10));
      if (meatGrams >= 50) {
        const p = Math.round(meatGrams * 0.23);
        const f = Math.round(meatGrams * 0.035);
        const kcal = Math.round(meatGrams * 1.32);
        items.push({
          name: params.goal === 'fat_loss' ? '鸡胸肉 / 虾仁（熟重）' : '瘦牛肉 / 鸡胸肉（熟重）',
          portionLabel: `${meatGrams}g`,
          kcal,
          carbG: 0,
          proteinG: p,
          fatG: f,
        });
        leftK = Math.max(0, leftK - kcal);
      }
    } else if (needMeatP >= 6 && leftK >= 180) {
      items.push({
        name: '水煮鸡蛋（或内酯豆腐 150g）',
        portionLabel: '1 颗',
        kcal: 78,
        carbG: 1,
        proteinG: 6,
        fatG: 5,
      });
      leftK = Math.max(0, leftK - 78);
    }

    // Size staples strictly from the remaining calorie budget AND remaining carbs (whichever is tighter)
    const maxCarbFromKcal = Math.round(leftK / 4.35);
    const targetCarbG = remCarb > 0 ? Math.min(remCarb, maxCarbFromKcal) : Math.min(80, maxCarbFromKcal);

    if (targetCarbG >= 70 && leftK >= 300) {
      const riceG = Math.min(300, Math.max(100, Math.round(((targetCarbG * 0.52) / 0.26) / 10) * 10));
      const riceC = Math.round(riceG * 0.26);
      const riceKcal = Math.round(riceG * 1.16);
      items.push({
        name: '白米饭（熟重）',
        portionLabel: `${riceG}g`,
        kcal: riceKcal,
        carbG: riceC,
        proteinG: Math.round(riceG * 0.026),
        fatG: 0,
      });
      leftK = Math.max(0, leftK - riceKcal);

      const leftCarbByKcal = Math.round(leftK / 4.3);
      const leftC = Math.min(Math.max(0, targetCarbG - riceC), leftCarbByKcal);
      if (leftC >= 16) {
        const spRawG = Math.min(450, Math.max(80, Math.round((leftC / 0.2) / 10) * 10));
        const spKcal = Math.round(spRawG * 0.86);
        items.push({
          name: '红薯 / 紫薯（生重，蒸烤皆可）',
          portionLabel: `${spRawG}g 生重`,
          kcal: spKcal,
          carbG: Math.round(spRawG * 0.2),
          proteinG: Math.round(spRawG * 0.015),
          fatG: 0,
        });
        leftK = Math.max(0, leftK - spKcal);
      }
    } else if (targetCarbG >= 16 && leftK >= 80) {
      const riceG = Math.min(300, Math.max(70, Math.round((targetCarbG / 0.26) / 10) * 10));
      const riceKcal = Math.round(riceG * 1.16);
      items.push({
        name: '白米饭（熟重，可等价换算生重红薯 ×1.3）',
        portionLabel: `${riceG}g 熟重`,
        kcal: riceKcal,
        carbG: Math.round(riceG * 0.26),
        proteinG: Math.round(riceG * 0.026),
        fatG: 0,
      });
      leftK = Math.max(0, leftK - riceKcal);
    }

    // If fat budget still has meaningful room and remaining calories > 100, add measured nuts/avocado
    if (leftK >= 100 && remFat >= 10) {
      const nutG = Math.min(25, Math.max(15, Math.round((Math.min(leftK, remFat * 11) / 6.0) / 5) * 5));
      items.push({
        name: '原味坚果 / 巴旦木',
        portionLabel: `${nutG}g`,
        kcal: Math.round(nutG * 6.0),
        carbG: Math.round(nutG * 0.2),
        proteinG: Math.round(nutG * 0.2),
        fatG: Math.round(nutG * 0.5),
      });
    }

    const totalKcal = items.reduce((s, x) => s + x.kcal, 0);
    const totalCarbG = items.reduce((s, x) => s + x.carbG, 0);
    const totalProteinG = items.reduce((s, x) => s + x.proteinG, 0);
    const totalFatG = items.reduce((s, x) => s + x.fatG, 0);
    if (items.length > 0) {
      const letter = String.fromCharCode(65 + options.length);
      options.push({
        title: `方案 ${letter} · 称重正餐（对齐剩余热量）`,
        tag: '精准克重',
        items,
        totalKcal,
        totalCarbG,
        totalProteinG,
        totalFatG,
        note: '低油高饱腹，热量与蛋白严格贴合当前缺口。',
      });
    }
  }

  // Option C: Daytime Light Snack / Pre-Ride Fast Fuel (strictly scaled to min(targetKcal, 600))
  {
    const snackCap = Math.min(targetKcal, 600);
    const items: NutritionGapSuggestionOption['items'] = [];
    let leftK = snackCap;

    if (remProt >= 10 && leftK >= 100) {
      const ml = remProt >= 20 && leftK >= 260 ? 300 : 200;
      const kcal = Math.round(ml * 0.6);
      items.push({
        name: '无蔗糖希腊酸奶 / 脱脂奶',
        portionLabel: `${ml}ml`,
        kcal,
        carbG: Math.round(ml * 0.05),
        proteinG: Math.round(ml * 0.06),
        fatG: Math.round(ml * 0.015),
      });
      leftK = Math.max(0, leftK - kcal);
    }

    if (leftK >= 110 && remCarb >= 20) {
      const maxSlicesByKcal = Math.floor(leftK / 125);
      const maxSlicesByCarb = Math.max(1, Math.round(remCarb / 24));
      const breadSlices = Math.min(3, maxSlicesByKcal, maxSlicesByCarb);
      if (breadSlices >= 1) {
        items.push({
          name: '低油欧包 / 吐司 / 馒头',
          portionLabel: `${breadSlices} 份（约 ${breadSlices * 50}g）`,
          kcal: breadSlices * 125,
          carbG: breadSlices * 24,
          proteinG: breadSlices * 4,
          fatG: breadSlices * 1,
        });
        leftK = Math.max(0, leftK - breadSlices * 125);
      }
    }

    if (leftK >= 85 && remCarb >= 20) {
      items.push({
        name: '香蕉 / 芭乐',
        portionLabel: '1 根 / 1 个',
        kcal: 95,
        carbG: 23,
        proteinG: 1,
        fatG: 0,
      });
    }

    if (items.length > 0) {
      const totalKcal = items.reduce((s, x) => s + x.kcal, 0);
      const totalCarbG = items.reduce((s, x) => s + x.carbG, 0);
      const totalProteinG = items.reduce((s, x) => s + x.proteinG, 0);
      const totalFatG = items.reduce((s, x) => s + x.fatG, 0);
      const letter = String.fromCharCode(65 + options.length);
      options.push({
        title: `方案 ${letter} · 轻食快补（上班加餐 / 练前易消化）`,
        tag: '低脂好消化',
        items,
        totalKcal,
        totalCarbG,
        totalProteinG,
        totalFatG,
        note: '脂肪极低、胃排空快，适合加餐或骑前 1–2 小时。',
      });
    }
  }

  return {
    remaining: { kcal: remKcal, carbG: remCarb, proteinG: remProt, fatG: remFat },
    headline: isSplitAcrossMeals
      ? `今日剩余缺口：约 ${remKcal} kcal（碳水 ${remCarb}g · 蛋白 ${remProt}g · 脂肪 ${remFat}g）· 以下按单餐约 ${targetKcal} kcal 配比`
      : `今日剩余缺口：约 ${remKcal} kcal（碳水 ${remCarb}g · 蛋白 ${remProt}g · 脂肪 ${remFat}g）`,
    options,
  };
}

/**
 * Generates a race-week 3-day gram-level carbohydrate loading & ride gel timing card
 * based on body weight and expected race duration (honoring riders who weigh food by grams).
 */
export function buildRaceCarbLoadPlan(params: {
  weightKg: number;
  raceDurationMin: number;
  gelCarbEachG?: number;
}): RaceCarbLoadPlan {
  const w = Math.max(35, Math.min(130, Number(params.weightKg || 60)));
  const durMin = Math.max(30, Math.min(480, Math.round(params.raceDurationMin || 90)));
  const gelCarbEachG = Math.max(20, Math.min(50, Math.round(params.gelCarbEachG || 30)));
  const isLongRace = durMin >= 150;

  const mkDay = (dayLabel: string, timing: string, cPerKg: number, pPerKg: number, fPerKg: number, focus: string): RaceCarbLoadDay => {
    const carbG = round5(w * cPerKg);
    const proteinG = round5(w * pPerKg);
    const fatG = round5(w * fPerKg);
    const totalKcal = round50(carbG * 4 + proteinG * 4 + fatG * 9);
    return {
      dayLabel,
      timing,
      carbGPerKg: `${cPerKg.toFixed(1)} g/kg`,
      carbG,
      proteinG,
      fatG,
      totalKcal,
      focus,
    };
  };

  const days: RaceCarbLoadDay[] = [
    mkDay(
      '赛前 3 天 (D-3)',
      '正常收量日',
      isLongRace ? 5.5 : 4.5,
      1.8,
      1.0,
      '平稳进食，无需刻意暴吃高碳；减少高脂油炸与生冷粗纤维'
    ),
    mkDay(
      '赛前 2 天 (D-2)',
      '温和充碳启动',
      isLongRace ? 7.0 : 5.5,
      1.7,
      0.9,
      '主食略增量（白米饭/馒头/面条），低油低纤维减轻肠道负担'
    ),
    mkDay(
      '赛前 1 天 (D-1)',
      '糖原满仓日',
      isLongRace ? 8.5 : 6.8,
      1.6,
      0.8,
      '按克重精准补齐碳水并多喝电解质水（储水增重 0.5–1kg 属正常糖原信号）'
    ),
    mkDay(
      '比赛日早餐',
      '发枪前 2.5–3h（若仅剩 1h 则减半改为能量胶/白面包）',
      isLongRace ? 2.5 : 2.0,
      0.35,
      0.2,
      '易消化纯碳水为主（白米粥/馒头/吐司+蜂蜜），蛋白质留到赛后再补，避免胃部负担'
    ),
  ];

  // Ride fuelling gel timeline
  const carbPerHourG = durMin <= 75 ? 50 : durMin <= 150 ? 70 : 85;
  const effectiveHours = Math.max(0.5, (durMin - 15) / 60);
  const totalRideCarbG = durMin <= 65 ? round5(gelCarbEachG * 1.5) : round5(carbPerHourG * effectiveHours);
  const recommendedGels = Math.max(1, Math.min(8, Math.ceil(totalRideCarbG / gelCarbEachG)));

  const schedule: string[] = [];
  if (durMin <= 75) {
    schedule.push(`发枪前 10 分钟：半根或 1 根普通胶（提前垫糖，避免起步掉糖）`);
    schedule.push(`骑行第 25–30 分钟：第 2 根（如带咖啡因胶可放在此处，冲刺/主坡前 20m 起效）`);
  } else {
    const intervalMin = Math.max(25, Math.min(40, Math.round((durMin - 20) / recommendedGels)));
    for (let i = 0; i < recommendedGels; i++) {
      const atMin = Math.min(durMin - 15, (i + 1) * intervalMin);
      const isCaff = i === recommendedGels - 1 && recommendedGels >= 2;
      schedule.push(
        `第 ${atMin} 分钟：第 ${i + 1} 根能量胶（${gelCarbEachG}g 碳水${isCaff ? '，建议选咖啡因款用于后程主坡/拉扯' : ''}）+ 喝 2–3 口水`
      );
    }
  }

  return {
    weightKg: w,
    raceDurationMin: durMin,
    days,
    gelPlan: {
      carbPerHourG,
      totalRideCarbG,
      gelCarbEachG,
      recommendedGels,
      schedule,
    },
  };
}
