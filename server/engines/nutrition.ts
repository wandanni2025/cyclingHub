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
 * - Automatically pairs real completed rides (or planned workout) on `date`.
 * - For `fat_loss`: applies larger safe deficit on rest/easy days (-350 kcal) and narrows
 *   deficit on quality/long rides (-150~200 kcal) so riders NEVER bonk or lose power,
 *   while bumping protein to 2.0-2.2 g/kg and keeping fat >= 0.9 g/kg for hormonal health.
 */
export function calculateGoalAwareDailyBudget(params: {
  date: string;
  weightKg: number;
  gender?: 'M' | 'F';
  goal: NutritionGoal;
  customDeltaKcal?: number | null;
  dayActivities: ActivityRecord[];
  plannedDay?: PlanDayItem | null;
  extraRideKj?: number;
  extraRideMin?: number;
  extraIsQuality?: boolean;
  extraWorkLabel?: string;
}): DailyNutritionBudget {
  const weightKg = Math.max(40, Math.min(120, params.weightKg || 60));
  const gender = params.gender ?? 'F';
  const hasCompletedRide = params.dayActivities.length > 0;

  // Priority 1: actual completed rides on this date; Priority 2: planned workout; Priority 3: rest
  let movingSec = 0;
  let totalKj = 0;
  let isQuality = false;
  let workSource = '当日休息恢复日';

  if (hasCompletedRide) {
    movingSec = params.dayActivities.reduce((s, a) => s + a.movingSec, 0);
    totalKj = params.dayActivities.reduce((s, a) => s + (a.workKj || Math.round((a.avgWatts * a.movingSec) / 1000)), 0);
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

  const avgWatts = movingSec > 0 ? Math.round((totalKj * 1000) / movingSec) : 0;
  const basePlan = calculateDailyNutrition({
    date: params.date,
    weightKg,
    gender,
    movingSec,
    avgWatts,
    isQuality,
    workSourceLabel: workSource,
  });

  const maintenanceMid = round50((basePlan.totalLowKcal + basePlan.totalHighKcal) / 2);
  let deltaKcal = 0;
  let deficitExplanation = '维持期 0 缺口：精准匹配日常消耗 + 今日骑行做功，保障恢复与功率稳定。';

  if (params.goal === 'fat_loss') {
    if (basePlan.dayType === 'long') {
      deltaKcal = -150;
      deficitExplanation = '减脂期·长骑保护：≥3h 长骑仅保留 -150 kcal 轻微缺口，骑行中正常补碳防拉爆，避免次日代谢补偿。';
    } else if (basePlan.dayType === 'quality') {
      deltaKcal = -200;
      deficitExplanation = '减脂期·质量日护功：缺口收窄至 -200 kcal，确保课前/课中碳水到位、不掉阈值功率。';
    } else if (basePlan.dayType === 'easy') {
      deltaKcal = -350;
      deficitExplanation = '减脂期·轻松有氧日：制造约 -350 kcal 黄金燃脂缺口，同时拉高蛋白防止掉肌。';
    } else {
      deltaKcal = -350;
      deficitExplanation = '减脂期·休息日：温和 -350 kcal 缺口（严守安全热量底线与脂肪下限，不伤内分泌）。';
    }
  } else if (params.goal === 'performance') {
    deltaKcal = basePlan.dayType === 'rest' ? 100 : 200;
    deficitExplanation = '备赛充碳期：保持 +100~200 kcal 轻度恢复盈余，优先补足肌糖原以支撑高强度间歇。';
  }

  if (typeof params.customDeltaKcal === 'number' && Number.isFinite(params.customDeltaKcal)) {
    deltaKcal = Math.max(-600, Math.min(500, Math.round(params.customDeltaKcal / 50) * 50));
    deficitExplanation =
      deltaKcal < 0
        ? `已按自定义缺口 ${deltaKcal} kcal 计算（建议单日缺口不超过 500 kcal，长骑日谨慎控碳）。`
        : deltaKcal > 0
          ? `已按自定义盈余 +${deltaKcal} kcal 计算，助力恢复与充碳。`
          : '已按 0 缺口维持预算计算。';
  }

  // Safety floor: never drop below healthy physiological floor (~27 kcal/kg, min 1450 kcal)
  const safetyFloor = round50(Math.max(1450, weightKg * 27));
  const targetKcal = Math.max(safetyFloor, round50(maintenanceMid + deltaKcal));
  const targetLowKcal = Math.max(safetyFloor - 50, targetKcal - 75);
  const targetHighKcal = targetKcal + 75;

  // Protein: higher on fat_loss (1.9-2.2 g/kg) to spare lean mass; 1.6-2.0 g/kg otherwise
  const proteinLowG = round5(weightKg * (params.goal === 'fat_loss' ? 1.9 : 1.6));
  const proteinHighG = round5(weightKg * (params.goal === 'fat_loss' ? 2.2 : 2.0));
  const proteinTargetG = round5((proteinLowG + proteinHighG) / 2);

  // Fat: never below 0.9 g/kg even in fat_loss (hormone/cycle protection)
  const fatLowG = round5(weightKg * (params.goal === 'fat_loss' ? 0.9 : 1.0));
  const fatHighG = round5(weightKg * (params.goal === 'fat_loss' ? 1.1 : basePlan.dayType === 'long' ? 1.7 : 1.3));
  const fatTargetG = round5((fatLowG + fatHighG) / 2);

  // Carbs take remaining calories
  const carbTargetG = Math.max(
    round5(weightKg * 2.5),
    round5((targetKcal - proteinTargetG * 4 - fatTargetG * 9) / 4)
  );
  const carbLowG = Math.max(round5(weightKg * 2.2), carbTargetG - 20);
  const carbHighG = carbTargetG + 20;
  const carbGPerKg = Math.round((carbTargetG / weightKg) * 10) / 10;

  // On-bike carbohydrate fuelling (before ride) OR post-ride recovery tip (once ride is completed!)
  const hours = movingSec / 3600;
  let rideFuelCarbLowG = 0;
  let rideFuelCarbHighG = 0;
  let rideFuelTip = '休息日无需骑行中补碳，三餐均衡分配碳水与高蛋白即可。';

  if (basePlan.dayType === 'quality' || basePlan.dayType === 'long' || movingSec >= 5400) {
    rideFuelCarbLowG = round5(hours * 60);
    rideFuelCarbHighG = round5(hours * 90);
    if (hasCompletedRide) {
      rideFuelTip =
        params.goal === 'fat_loss'
          ? `已完成 ${formatDurationZh(movingSec)} 骑行（${basePlan.trainingKj} kJ）：接下来正餐补足 60–90g 优质碳水 + 30–40g 蛋白回填肌糖原（骑中吃过的胶/运动饮料记得一并记入），其余时段清爽控油即可稳守缺口。`
          : `已完成 ${formatDurationZh(movingSec)} 骑行（${basePlan.trainingKj} kJ）：接下来正餐优先补回 70–110g 易消化碳水 + 30–40g 优质蛋白加速糖原恢复（骑中吃过的能量胶/饮料记得一并记入）。`;
    } else {
      rideFuelTip =
        params.goal === 'fat_loss'
          ? `骑行中仍建议 60–75 g/h（全程约 ${rideFuelCarbLowG}–${round5(hours * 75)}g，计入全天总碳水）——减脂期要“骑中补足、骑外控口”，避免低血糖掉功率。`
          : `骑行中建议 60–90 g/h（全程约 ${rideFuelCarbLowG}–${rideFuelCarbHighG}g，计入全天总碳水）；课前 2–3h 吃 60–80g 碳水，课后 1h 内补 60–80g 碳水 + 20–30g 蛋白。`;
    }
  } else if (movingSec > 0) {
    rideFuelCarbLowG = round5(hours * 30);
    rideFuelCarbHighG = round5(hours * 45);
    if (hasCompletedRide) {
      rideFuelTip = `已完成 ${formatDurationZh(movingSec)} 轻松骑（${basePlan.trainingKj} kJ），无需额外加餐充碳，按日常正餐补齐优质蛋白与主食蔬菜即可。`;
    } else {
      rideFuelTip =
        movingSec <= 3600
          ? '1 小时以内轻松有氧骑行喝水/电解质即可，无需额外高碳补给，骑完正常正餐。'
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
    dayType: basePlan.dayType,
    dayTypeLabel: dayTypeLabelMap[basePlan.dayType],
    nonTrainingMidKcal: round50((basePlan.nonTrainingLowKcal + basePlan.nonTrainingHighKcal) / 2),
    nonTrainingLowKcal: basePlan.nonTrainingLowKcal,
    nonTrainingHighKcal: basePlan.nonTrainingHighKcal,
    trainingKj: basePlan.trainingKj,
    movingSec,
    workSource,
    maintenanceLowKcal: basePlan.totalLowKcal,
    maintenanceHighKcal: basePlan.totalHighKcal,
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
    rideFuelCarbLowG,
    rideFuelCarbHighG,
    rideFuelTip,
    longRideRuleApplied: basePlan.longRideRuleApplied,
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
 * Priority-match user's custom food library BEFORE built-in dictionary or LLM estimation.
 * Longer custom food names match first (e.g. "迈胜能量胶" beats "能量胶").
 */
export function matchCustomFoodsFromMealText(
  rawText: string,
  customFoods: CustomFoodItem[]
): { matchedItems: FoodItemEstimate[]; unmatchedClauses: string[] } {
  const chunks = rawText
    .split(/[,，、;；\n+＋和与]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  if (!customFoods || customFoods.length === 0) {
    return { matchedItems: [], unmatchedClauses: chunks };
  }

  const sortedFoods = [...customFoods]
    .filter((f) => f.name && f.name.trim().length > 0)
    .sort((a, b) => b.name.trim().length - a.name.trim().length);

  const matchedItems: FoodItemEstimate[] = [];
  const unmatchedClauses: string[] = [];

  for (const clause of chunks) {
    const lowerClause = clause.toLowerCase();
    const hit = sortedFoods.find((f) => lowerClause.includes(f.name.trim().toLowerCase()));
    if (hit) {
      const { mult, portion } = parseCustomFoodQuantity(clause, hit);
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

  return { matchedItems, unmatchedClauses };
}

export function fallbackParseChineseMeal(rawText: string): FoodItemEstimate[] {
  const chunks = rawText
    .split(/[,，、;；\n+＋和与]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const items: FoodItemEstimate[] = [];

  for (const chunk of chunks) {
    const hit = COMMON_FOODS.find((f) => f.pattern.test(chunk));
    const qty = extractCountNear(chunk);
    if (hit) {
      items.push({
        name: hit.name,
        portion: `${qty}${hit.unit}`,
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
 * today's remaining Carb + Protein + Calorie gap, prioritizing the user's own Custom Food Library.
 */
export function suggestGapFillMeals(params: {
  remaining: { kcal: number; carbG: number; proteinG: number; fatG: number };
  customFoods: CustomFoodItem[];
  goal: NutritionGoal;
}): NutritionGapFillPlan {
  const remCarb = Math.max(0, Math.round(params.remaining.carbG));
  const remProt = Math.max(0, Math.round(params.remaining.proteinG));
  const remFat = Math.max(0, Math.round(params.remaining.fatG));
  const remKcal = Math.max(0, Math.round(params.remaining.kcal));

  if (remKcal < 100 && remCarb < 18 && remProt < 12) {
    return {
      remaining: { kcal: remKcal, carbG: remCarb, proteinG: remProt, fatG: remFat },
      headline: '今日热量与碳蛋脂基本已达标，无需再刻意加餐；如果略饿，一杯无糖酸奶或半根香蕉即可。',
      options: [],
    };
  }

  const options: NutritionGapSuggestionOption[] = [];

  // Helper to format custom food portion smoothly
  const scaleCustom = (food: CustomFoodItem, multRaw: number) => {
    const mult = Math.max(0.5, Math.min(4, Math.round(multRaw * 2) / 2));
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

  // Option A: Custom Food Library Priority (if user saved custom foods with carb/protein)
  if (params.customFoods.length > 0) {
    const carbSources = [...params.customFoods]
      .filter((f) => f.carbG >= 15)
      .sort((a, b) => b.carbG / Math.max(1, b.kcal) - a.carbG / Math.max(1, a.kcal));
    const protSources = [...params.customFoods]
      .filter((f) => f.proteinG >= 10)
      .sort((a, b) => b.proteinG / Math.max(1, b.kcal) - a.proteinG / Math.max(1, a.kcal));

    const items: NutritionGapSuggestionOption['items'] = [];
    let leftC = remCarb;
    let leftP = remProt;

    if (leftP >= 12 && protSources.length > 0) {
      const pf = protSources[0];
      const m = Math.min(3, Math.max(0.5, leftP / Math.max(1, pf.proteinG)));
      const scaled = scaleCustom(pf, m);
      items.push(scaled);
      leftC = Math.max(0, leftC - scaled.carbG);
      leftP = Math.max(0, leftP - scaled.proteinG);
    }

    if (leftC >= 18 && carbSources.length > 0) {
      const cf = carbSources.find((f) => !items.some((x) => x.name === f.name)) || carbSources[0];
      const m = Math.min(3.5, Math.max(0.5, leftC / Math.max(1, cf.carbG)));
      const scaled = scaleCustom(cf, m);
      items.push(scaled);
      leftC = Math.max(0, leftC - scaled.carbG);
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
        note: `按你保存的常用食物精确反推，补齐后还剩约 ${Math.max(0, remCarb - totalCarbG)}g 碳水 / ${Math.max(0, remProt - totalProteinG)}g 蛋白。`,
      });
    }
  }

  // Option B: Classic Clean Chinese Rider Dinner (Cooked Rice + Raw Sweet Potato + Lean Protein)
  {
    const items: NutritionGapSuggestionOption['items'] = [];
    let needC = remCarb;
    let needP = remProt;

    // Protein first (100g cooked chicken breast / lean beef ≈ 24g P, 130 kcal, 3g F)
    if (needP >= 14) {
      const meatGrams = Math.min(220, Math.max(60, Math.round((needP / 0.23) / 10) * 10));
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
      needP = Math.max(0, needP - p);
    } else if (needP >= 7) {
      items.push({
        name: '水煮鸡蛋（或内酯豆腐 150g）',
        portionLabel: '1–2 颗',
        kcal: 110,
        carbG: 2,
        proteinG: 10,
        fatG: 7,
      });
    }

    // Carbs split neatly between cooked rice (26g C / 100g cooked) and raw sweet potato (20g C / 100g raw)
    if (needC >= 65) {
      const riceG = Math.min(220, Math.max(100, Math.round(((needC * 0.55) / 0.26) / 10) * 10));
      const riceC = Math.round(riceG * 0.26);
      items.push({
        name: '白米饭（熟重）',
        portionLabel: `${riceG}g`,
        kcal: Math.round(riceG * 1.16),
        carbG: riceC,
        proteinG: Math.round(riceG * 0.026),
        fatG: 0,
      });
      const leftC = Math.max(20, needC - riceC);
      const spRawG = Math.min(350, Math.max(80, Math.round((leftC / 0.2) / 10) * 10));
      items.push({
        name: '红薯 / 紫薯（生重，蒸烤皆可）',
        portionLabel: `${spRawG}g 生重`,
        kcal: Math.round(spRawG * 0.86),
        carbG: Math.round(spRawG * 0.2),
        proteinG: Math.round(spRawG * 0.015),
        fatG: 0,
      });
    } else if (needC >= 18) {
      const riceG = Math.min(250, Math.max(70, Math.round((needC / 0.26) / 10) * 10));
      items.push({
        name: '白米饭（熟重，可等价换算生重红薯 ×1.3）',
        portionLabel: `${riceG}g 熟重`,
        kcal: Math.round(riceG * 1.16),
        carbG: Math.round(riceG * 0.26),
        proteinG: Math.round(riceG * 0.026),
        fatG: 0,
      });
    }

    const totalKcal = items.reduce((s, x) => s + x.kcal, 0);
    const totalCarbG = items.reduce((s, x) => s + x.carbG, 0);
    const totalProteinG = items.reduce((s, x) => s + x.proteinG, 0);
    const totalFatG = items.reduce((s, x) => s + x.fatG, 0);
    if (items.length > 0) {
      options.push({
        title: options.length > 0 ? '方案 B · 称重友好（米饭 + 生重红薯 + 瘦肉）' : '方案 A · 称重友好（米饭 + 生重红薯 + 瘦肉）',
        tag: '精准克重',
        items,
        totalKcal,
        totalCarbG,
        totalProteinG,
        totalFatG,
        note: '低油高饱腹，不靠高脂凑热量，适合训练日补足肌糖原或减脂期防下午/晚间饥饿。',
      });
    }
  }

  // Option C: Quick Snack / Pre-Sleep Light Option (Low-fat Yogurt + Banana / Bread)
  {
    const items: NutritionGapSuggestionOption['items'] = [];
    if (remCarb >= 25) {
      const breadSlices = Math.min(3, Math.max(1, Math.round(remCarb / 24)));
      items.push({
        name: '低油欧包 / 吐司 / 馒头',
        portionLabel: `${breadSlices} 份（约 ${breadSlices * 50}g）`,
        kcal: breadSlices * 125,
        carbG: breadSlices * 24,
        proteinG: breadSlices * 4,
        fatG: breadSlices * 1,
      });
    }
    if (remProt >= 10) {
      items.push({
        name: '无蔗糖希腊酸奶 / 脱脂奶',
        portionLabel: '200ml',
        kcal: 120,
        carbG: 10,
        proteinG: 12,
        fatG: 3,
      });
    } else if (remCarb >= 20) {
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
      options.push({
        title: options.length === 2 ? '方案 C · 轻食快补（适合上班加餐 / 睡前不撑胃）' : '方案 B · 轻食快补（适合上班加餐 / 睡前不撑胃）',
        tag: '低脂好消化',
        items,
        totalKcal,
        totalCarbG,
        totalProteinG,
        totalFatG,
        note: '脂肪极低、胃排空快，适合骑前 1–2 小时或明早有强度课的晚间轻补碳。',
      });
    }
  }

  return {
    remaining: { kcal: remKcal, carbG: remCarb, proteinG: remProt, fatG: remFat },
    headline: `今日剩余缺口：约 ${remKcal} kcal（碳水 ${remCarb}g · 蛋白 ${remProt}g · 脂肪 ${remFat}g）`,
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
