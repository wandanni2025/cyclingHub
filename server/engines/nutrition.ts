/**
 * Daily cycling energy, macro, ride fuelling & Intervals.icu NOTE generator.
 * Faithfully implements cycling-coach-icu/references/nutrition-planning.md:
 * - training kJ = avgWatts * movingSeconds / 1000 (1 kJ ≈ 1 kcal)
 * - Long-ride rule: rides >= 3h NEVER use the 2h tier (2600-2900 kcal); always follow formula.
 * - Protein 1.6-2.0 g/kg, Fat 1.0-1.4 g/kg (up to 2.0 g/kg on long-ride days), remainder to carbs.
 * - Never writes or touches WORKOUT events; outputs NOTE payload strictly.
 */
import type { DayType, NutritionDayPlan } from '../../src/types.ts';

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
