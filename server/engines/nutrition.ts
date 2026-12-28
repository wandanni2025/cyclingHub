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
  NutritionGoal,
  PlanDayItem,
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
}): DailyNutritionBudget {
  const weightKg = Math.max(40, Math.min(120, params.weightKg || 60));
  const gender = params.gender ?? 'F';

  // Priority 1: actual completed rides on this date; Priority 2: planned workout; Priority 3: rest
  let movingSec = 0;
  let totalKj = 0;
  let isQuality = false;
  let workSource = '当日休息恢复日';

  if (params.dayActivities.length > 0) {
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
    workSource = workSource === '当日休息恢复日' ? '手动补充骑行消耗' : `${workSource} + 手动补充`;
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

  // On-bike carbohydrate fuelling
  const hours = movingSec / 3600;
  let rideFuelCarbLowG = 0;
  let rideFuelCarbHighG = 0;
  let rideFuelTip = '休息日无需骑行中补碳，三餐均衡分配碳水与高蛋白即可。';

  if (basePlan.dayType === 'quality' || basePlan.dayType === 'long' || movingSec >= 5400) {
    rideFuelCarbLowG = round5(hours * 60);
    rideFuelCarbHighG = round5(hours * 90);
    rideFuelTip =
      params.goal === 'fat_loss'
        ? `骑行中仍建议 60–75 g/h（全程约 ${rideFuelCarbLowG}–${round5(hours * 75)}g，计入全天总碳水）——减脂期要“骑中补足、骑外控口”，避免低血糖掉功率。`
        : `骑行中建议 60–90 g/h（全程约 ${rideFuelCarbLowG}–${rideFuelCarbHighG}g，计入全天总碳水）；课前 2–3h 吃 60–80g 碳水，课后 1h 内补 60–80g 碳水 + 20–30g 蛋白。`;
  } else if (movingSec > 0) {
    rideFuelCarbLowG = round5(hours * 30);
    rideFuelCarbHighG = round5(hours * 45);
    rideFuelTip =
      movingSec <= 3600
        ? '1 小时以内轻松有氧骑行喝水/电解质即可，无需额外高碳补给，骑完正常正餐。'
        : `轻松有氧约 ${formatDurationZh(movingSec)}，骑行中可按 30–45 g/h（约 ${rideFuelCarbLowG}–${rideFuelCarbHighG}g）轻补给，计入全天碳水。`;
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
