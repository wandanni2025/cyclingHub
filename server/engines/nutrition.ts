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
 * Deterministic fallback Chinese food dictionary when LLM is unavailable or slow.
 */
const COMMON_FOODS: Array<{ pattern: RegExp; name: string; kcal: number; carb: number; protein: number; fat: number; unit: string }> = [
  { pattern: /能量胶|gel/i, name: '运动能量胶', kcal: 100, carb: 25, protein: 0, fat: 0, unit: '条' },
  { pattern: /运动饮料|电解质水|宝矿力|佳得乐|碳水粉/i, name: '运动碳水饮料', kcal: 140, carb: 35, protein: 0, fat: 0, unit: '瓶' },
  { pattern: /香蕉/i, name: '香蕉', kcal: 105, carb: 27, protein: 1, fat: 0, unit: '根' },
  { pattern: /水煮蛋|鸡蛋|荷包蛋|煎蛋/i, name: '鸡蛋', kcal: 78, carb: 1, protein: 6.5, fat: 5.5, unit: '个' },
  { pattern: /米饭|白饭|杂粮饭/i, name: '米饭', kcal: 230, carb: 50, protein: 4.5, fat: 0.5, unit: '碗' },
  { pattern: /鸡胸|鸡肉/i, name: '鸡胸肉', kcal: 165, carb: 0, protein: 31, fat: 3.5, unit: '份(150g)' },
  { pattern: /牛肉|牛排/i, name: '瘦牛肉', kcal: 220, carb: 0, protein: 30, fat: 10, unit: '份(150g)' },
  { pattern: /三文鱼|鱼肉|虾/i, name: '鱼虾蛋白', kcal: 180, carb: 0, protein: 26, fat: 8, unit: '份(150g)' },
  { pattern: /拿铁|牛奶|酸奶/i, name: '拿铁/牛奶', kcal: 150, carb: 12, protein: 8, fat: 8, unit: '杯' },
  { pattern: /美式|黑咖啡/i, name: '黑咖啡/美式', kcal: 10, carb: 1, protein: 0, fat: 0, unit: '杯' },
  { pattern: /全麦|吐司|面包|贝果|馒头|包子/i, name: '主食面点', kcal: 240, carb: 46, protein: 8, fat: 3, unit: '份' },
  { pattern: /面条|意面|拌面|米粉|拉面/i, name: '面食/米粉', kcal: 380, carb: 68, protein: 12, fat: 6, unit: '碗' },
  { pattern: /燕麦/i, name: '燕麦片', kcal: 190, carb: 33, protein: 6.5, fat: 3.5, unit: '份(50g)' },
  { pattern: /红薯|紫薯|玉米|土豆/i, name: '薯类/玉米', kcal: 160, carb: 37, protein: 3, fat: 0.5, unit: '份' },
  { pattern: /蛋白粉|乳清/i, name: '乳清蛋白粉', kcal: 120, carb: 3, protein: 24, fat: 1.5, unit: '勺' },
  { pattern: /蔬菜|沙拉|青菜|西兰花/i, name: '绿叶蔬菜', kcal: 65, carb: 9, protein: 3, fat: 2, unit: '份' },
  { pattern: /饼干|曲奇|苏打饼|威化/i, name: '饼干', kcal: 460, carb: 66, protein: 8, fat: 18, unit: '100g' },
];

function extractCountNear(text: string): number {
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
  const numMatch = text.match(/(\d+(?:\.\d+)?)\s*(?:个|颗|碗|根|条|瓶|杯|片|块|份|勺|只|包|袋)?/);
  if (numMatch) {
    const n = parseFloat(numMatch[1]);
    if (n > 0 && n <= 20) return n;
    if (n >= 50 && n <= 600) return Math.round((n / 150) * 10) / 10; // grams approx
  }
  for (const [k, v] of Object.entries(cnMap)) {
    if (text.includes(k)) return v;
  }
  return 1;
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
  const chunks = rawText
    .split(/[,，、;；\n+＋和与]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const items: FoodItemEstimate[] = [];

  for (const chunk of chunks) {
    const hit = COMMON_FOODS.find((f) => f.pattern.test(chunk));
    if (hit) {
      const gramMatch = hit.unit === '100g' ? chunk.match(/(\d+(?:\.\d+)?)\s*(?:g|克)/i) : null;
      const qty = gramMatch ? Math.max(0.05, parseFloat(gramMatch[1]) / 100) : extractCountNear(chunk);
      const portion = gramMatch ? `${Math.round(parseFloat(gramMatch[1]))}g` : `${qty}${hit.unit}`;
      items.push({
        name: hit.name,
        portion,
        kcal: Math.round(hit.kcal * qty),
        carbG: Math.round(hit.carb * qty),
        proteinG: Math.round(hit.protein * qty),
        fatG: Math.round(hit.fat * qty),
        source: 'builtin',
      });
    } else if (chunk.length >= 2) {
      items.push({
        name: chunk.slice(0, 18),
        portion: '1份（估算）',
        kcal: 220,
        carbG: 28,
        proteinG: 10,
        fatG: 7,
        source: 'builtin',
      });
    }
  }

  if (items.length === 0) {
    items.push({
      name: rawText.trim().slice(0, 20) || '自定义餐食',
      portion: '1份（估算）',
      kcal: 300,
      carbG: 38,
      proteinG: 14,
      fatG: 10,
      source: 'builtin',
    });
  }
  return items;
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
