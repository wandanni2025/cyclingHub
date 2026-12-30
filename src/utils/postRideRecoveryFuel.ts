/**
 * Zero-latency deterministic post-ride recovery meal prescription engine.
 * Translates a completed ride's real (or duration/HR-estimated) work kJ, rider weight,
 * nutrition goal, and tomorrow's calendar demand into a plain-language next-meal rule
 * plus a contextual 1-tap follow-up prompt for Daily Coach chat.
 * Pure TypeScript (zero React / Node imports) so it runs identically in browser UI and Node tests.
 */
import type {
  ActivityRecord,
  NutritionGoal,
  ScheduledWorkoutItem,
  TrainingPlan,
} from '../types.ts';
import { formatDuration } from '../types.ts';
import { isQualityTargetWorkout, shiftYmdUtc } from './fatigueDowngrade.ts';

export type TomorrowRideDemand = 'quality' | 'long' | 'easy' | 'none';

export interface PostRideRecoveryFuelInput {
  ride: Pick<
    ActivityRecord,
    | 'id'
    | 'name'
    | 'date'
    | 'movingSec'
    | 'workKj'
    | 'avgWatts'
    | 'avgHr'
    | 'tss'
    | 'intensityFactor'
    | 'countsAsQuality'
    | 'distanceKm'
  >;
  weightKg: number;
  ftp?: number;
  goal: NutritionGoal;
  scheduledWorkouts?: ScheduledWorkoutItem[];
  activePlan?: TrainingPlan | null;
  todayYmd: string;
  daysSinceRide?: number;
  locale?: 'zh' | 'en';
}

export interface PostRideRecoveryFuelPrescription {
  activityId: string;
  workKj: number;
  energyEstimated: boolean;
  goal: NutritionGoal;
  tomorrowRideType: TomorrowRideDemand;
  hasTomorrowQuality: boolean;
  tomorrowWorkoutTitle: string | null;
  carbG: number;
  proteinG: number;
  cookedRiceBowls: number;
  needsElectrolytes: boolean;
  fluidMl: number;
  showFatLossProtectNote: boolean;
  prescriptionLine: string;
  fatLossProtectNote: string | null;
  askButtonLabel: string;
  askPrompt: string;
}

/** Standard home cooked white rice bowl (~150g cooked ≈ 40g carbohydrates). */
const COOKED_RICE_BOWL_CARB_G = 40;
const FAT_LOSS_PROTECT_KJ_THRESHOLD = 700;

function isValidGoal(value: unknown): value is NutritionGoal {
  return value === 'fat_loss' || value === 'maintain' || value === 'performance';
}

export function resolvePostRideNutritionGoal(
  nutritionTodayGoal: NutritionGoal | null | undefined,
  userId?: string | null
): NutritionGoal {
  if (isValidGoal(nutritionTodayGoal)) return nutritionTodayGoal;
  const cleanUser = String(userId || '').trim();
  if (cleanUser && typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
    try {
      const cached = window.localStorage.getItem(`chub_nutr_goal_${cleanUser}`);
      if (isValidGoal(cached)) return cached;
    } catch {
      // ignore storage errors
    }
  }
  return 'maintain';
}

function round5(val: number): number {
  return Math.round(val / 5) * 5;
}

function formatBowls(val: number): string {
  return Number.isInteger(val) ? String(val) : val.toFixed(1);
}

function resolveRideWorkKj(
  ride: PostRideRecoveryFuelInput['ride'],
  weightKg: number
): { workKj: number; energyEstimated: boolean } {
  if (typeof ride.workKj === 'number' && Number.isFinite(ride.workKj) && ride.workKj > 0) {
    return { workKj: Math.round(ride.workKj), energyEstimated: false };
  }
  const movingSec = Math.max(0, Number(ride.movingSec) || 0);
  if (
    typeof ride.avgWatts === 'number' &&
    Number.isFinite(ride.avgWatts) &&
    ride.avgWatts > 0 &&
    movingSec > 0
  ) {
    return { workKj: Math.round((ride.avgWatts * movingSec) / 1000), energyEstimated: false };
  }
  if (movingSec <= 0) {
    return { workKj: 0, energyEstimated: false };
  }

  // No-power fallback: estimate cycling energy (~1 kcal ≈ 1 kJ mechanical work) from duration & HR.
  const hours = movingSec / 3600;
  const weightFactor = Math.max(0.75, Math.min(1.35, weightKg / 65));
  const avgHr = typeof ride.avgHr === 'number' && Number.isFinite(ride.avgHr) ? ride.avgHr : 0;

  let kcalPerHour: number;
  if (avgHr >= 160) kcalPerHour = 600;
  else if (avgHr >= 145) kcalPerHour = 510;
  else if (avgHr >= 130) kcalPerHour = 420;
  else if (avgHr >= 115) kcalPerHour = 350;
  else if (avgHr > 0) kcalPerHour = 290;
  else if (ride.countsAsQuality || (Number(ride.intensityFactor) || 0) >= 0.85) kcalPerHour = 540;
  else kcalPerHour = 390;

  return {
    workKj: Math.max(50, Math.round(hours * kcalPerHour * weightFactor)),
    energyEstimated: true,
  };
}

function inspectTomorrowDemand(params: {
  todayYmd: string;
  scheduledWorkouts?: ScheduledWorkoutItem[];
  activePlan?: TrainingPlan | null;
  ftp?: number;
}): { tomorrowRideType: TomorrowRideDemand; tomorrowWorkoutTitle: string | null } {
  const tomorrowYmd = shiftYmdUtc(params.todayYmd, 1);
  const scheduled = Array.isArray(params.scheduledWorkouts) ? params.scheduledWorkouts : [];
  let hasPlanOverride = false;
  let bestType: TomorrowRideDemand = 'none';
  let bestTitle: string | null = null;

  const promote = (nextType: TomorrowRideDemand, title: string) => {
    const rank: Record<TomorrowRideDemand, number> = {
      none: 0,
      easy: 1,
      long: 2,
      quality: 3,
    };
    if (rank[nextType] > rank[bestType]) {
      bestType = nextType;
      bestTitle = title;
    }
  };

  const classifyWorkoutDemand = (
    w: ScheduledWorkoutItem['workout'] | undefined,
    dayType?: string
  ): TomorrowRideDemand => {
    if (!w) return dayType === 'quality' ? 'quality' : dayType === 'long' ? 'long' : 'none';
    const cat = String(w.category || '').trim().toLowerCase();
    const npPct = Number(w.normalized_power_pct) || 0;
    const isExplicitQuality =
      dayType === 'quality' ||
      cat === 'sweetspot' ||
      cat === 'sweet_spot' ||
      cat === 'sweet-spot' ||
      cat === 'threshold' ||
      cat === 'vo2max' ||
      cat === 'vo2' ||
      cat === 'anaerobic' ||
      cat === 'sprint' ||
      npPct >= 0.8;
    if (isExplicitQuality) return 'quality';
    if (dayType === 'long' || (w.duration_seconds || 0) >= 7200) return 'long';
    if (isQualityTargetWorkout(w, params.ftp)) return 'quality';
    return 'easy';
  };

  for (const item of scheduled) {
    if (!item || item.date !== tomorrowYmd) continue;
    if (item.source === 'plan_override') hasPlanOverride = true;
    if (item.status === 'skipped' || item.status === 'completed') continue;
    const w = item.workout;
    const title = item.title || w?.name || '';
    const demand = classifyWorkoutDemand(w);
    if (demand !== 'none') promote(demand, title);
  }

  if (
    !hasPlanOverride &&
    params.activePlan &&
    params.activePlan.appliedToCalendar === true &&
    Array.isArray(params.activePlan.days)
  ) {
    for (const day of params.activePlan.days) {
      if (!day || day.date !== tomorrowYmd || day.dayType === 'rest') continue;
      if (day.replacedByActivityId) continue;
      const w = day.workout;
      const title = day.title || w?.name || '';
      const demand = classifyWorkoutDemand(w, day.dayType);
      if (demand !== 'none') promote(demand, title);
    }
  }

  return { tomorrowRideType: bestType, tomorrowWorkoutTitle: bestTitle };
}

export function calculatePostRideRecoveryFuel(
  input: PostRideRecoveryFuelInput
): PostRideRecoveryFuelPrescription | null {
  const locale = input.locale === 'en' ? 'en' : 'zh';
  const isEn = locale === 'en';
  const goal: NutritionGoal = isValidGoal(input.goal) ? input.goal : 'maintain';
  const safeWeight = Math.max(40, Math.min(120, Number(input.weightKg) || 65));
  const { workKj, energyEstimated } = resolveRideWorkKj(input.ride, safeWeight);

  if (workKj <= 0) return null;

  const movingSec = Math.max(0, Number(input.ride.movingSec) || 0);
  const hours = movingSec > 0 ? movingSec / 3600 : workKj / 500;
  const daysSinceRide = typeof input.daysSinceRide === 'number' ? input.daysSinceRide : 0;

  const { tomorrowRideType, tomorrowWorkoutTitle } = inspectTomorrowDemand({
    todayYmd: input.todayYmd,
    scheduledWorkouts: input.scheduledWorkouts,
    activePlan: input.activePlan,
    ftp: input.ftp,
  });
  const hasTomorrowQuality = tomorrowRideType === 'quality' || tomorrowRideType === 'long';
  const highBurn = workKj >= FAT_LOSS_PROTECT_KJ_THRESHOLD;
  const showFatLossProtectNote = goal === 'fat_loss' && (highBurn || hasTomorrowQuality);

  // Single post-ride recovery meal carb target (g/kg body weight).
  let carbPerKg = 0.65;
  if (workKj >= 1500 || hours >= 2.5) carbPerKg = 1.2;
  else if (workKj >= 900 || hours >= 1.5) carbPerKg = 1.0;
  else if (workKj >= 500) carbPerKg = 0.85;

  if (hasTomorrowQuality) carbPerKg += 0.2;

  if (goal === 'performance') {
    carbPerKg += 0.15;
  } else if (goal === 'fat_loss' && !showFatLossProtectNote) {
    // Only trim carbs slightly after light rides when tomorrow isn't hard/long.
    carbPerKg -= 0.15;
  }

  const carbG = Math.max(25, Math.min(140, round5(safeWeight * carbPerKg)));
  const cookedRiceBowls = Math.max(0.5, Math.round((carbG / COOKED_RICE_BOWL_CARB_G) * 2) / 2);

  // Recovery meal protein: slightly higher in fat_loss for lean-mass preservation & satiety.
  const proteinPerKg = goal === 'fat_loss' ? 0.42 : 0.38;
  const proteinG = Math.max(20, Math.min(45, round5(safeWeight * proteinPerKg)));

  // Hydration & electrolytes for longer or higher-output sweaty rides.
  const needsElectrolytes =
    hours >= 1.25 || workKj >= 800 || (Number(input.ride.distanceKm) || 0) >= 40;
  const fluidMl = needsElectrolytes
    ? Math.min(1200, Math.max(500, Math.round((hours * 500) / 100) * 100))
    : 0;

  const bowlsText = formatBowls(cookedRiceBowls);
  const isHistoricalRide = daysSinceRide >= 1;

  const prescriptionLine = isEn
    ? `${isHistoricalRide ? 'Post-ride meal ref: ' : 'Recovery meal: '}~${bowlsText} ${
        cookedRiceBowls === 1 ? 'bowl' : 'bowls'
      } cooked rice (~${carbG}g carbs) + ${proteinG}g lean meat/eggs protein${
        needsElectrolytes ? ` + ${fluidMl}ml electrolytes` : ''
      }`
    : `${isHistoricalRide ? '练后恢复餐参考：' : '下顿恢复餐：'}约 ${bowlsText} 碗熟米饭（~${carbG}g 碳水）+ ${proteinG}g 瘦肉/鸡蛋蛋白${
        needsElectrolytes ? `，再补 ${fluidMl}ml 电解质水` : ''
      }`;

  let fatLossProtectNote: string | null = null;
  if (showFatLossProtectNote) {
    const tomorrowKindZh = tomorrowRideType === 'long' ? '长骑' : '强度课';
    const tomorrowKindEn = tomorrowRideType === 'long' ? 'long ride' : 'quality session';
    if (isEn) {
      if (highBurn && hasTomorrowQuality) {
        fatLossProtectNote = `Don’t skip these carbs on a cut: ${workKj} kJ spent and a ${tomorrowKindEn} tomorrow — refill glycogen now so watts don’t drop; keep the deficit in non-training hours.`;
      } else if (highBurn) {
        fatLossProtectNote = `Don’t skip these carbs on a cut: ${workKj} kJ spent — refill glycogen now so watts don’t drop; keep the deficit in non-training hours.`;
      } else {
        fatLossProtectNote = `Don’t skip these carbs on a cut: ${tomorrowKindEn} tomorrow — refill glycogen now so watts don’t drop; keep the deficit in non-training hours.`;
      }
    } else if (highBurn && hasTomorrowQuality) {
      fatLossProtectNote = `减脂也别省这顿主食：本场消耗 ${workKj} kJ 且明日有${tomorrowKindZh}，练后窗口优先回填肌糖原防明天掉瓦，缺口留到非训练时段控油糖。`;
    } else if (highBurn) {
      fatLossProtectNote = `减脂也别省这顿主食：本场消耗 ${workKj} kJ，练后窗口优先回填肌糖原防明天掉瓦，缺口留到非训练时段控油糖。`;
    } else {
      fatLossProtectNote = `减脂也别省这顿主食：明日有${tomorrowKindZh}，练后窗口优先回填肌糖原防明天掉瓦，缺口留到非训练时段控油糖。`;
    }
  }

  const askButtonLabel = isEn
    ? isHistoricalRide
      ? 'Takeout / canteen ideas?'
      : 'Delivery / canteen ideas?'
    : isHistoricalRide
      ? '练后外卖 / 食堂怎么点？'
      : '这顿吃外卖 / 食堂怎么点？';

  const rideTitle = (input.ride.name || (isEn ? 'Recent Ride' : '骑行')).slice(0, 28);
  const durLabel = movingSec > 0 ? formatDuration(movingSec, locale) : '';
  const energyLabelZh = energyEstimated ? `约 ${workKj} kJ（无功率按时长心率估算）` : `${workKj} kJ`;
  const energyLabelEn = energyEstimated ? `~${workKj} kJ (est. from duration/HR)` : `${workKj} kJ`;
  const goalLabelZh =
    goal === 'fat_loss' ? '科学减脂' : goal === 'performance' ? '备赛充碳' : '维持平衡';
  const goalLabelEn =
    goal === 'fat_loss' ? 'fat loss' : goal === 'performance' ? 'performance' : 'maintenance';

  const tomorrowCtxZh = hasTomorrowQuality
    ? `，明天有${tomorrowRideType === 'long' ? '长骑' : '强度课'}${
        tomorrowWorkoutTitle ? `「${tomorrowWorkoutTitle}」` : ''
      }`
    : '';
  const tomorrowCtxEn = hasTomorrowQuality
    ? `, ${tomorrowRideType === 'long' ? 'long ride' : 'quality session'}${
        tomorrowWorkoutTitle ? ` "${tomorrowWorkoutTitle}"` : ''
      } tomorrow`
    : '';

  const askPrompt = isEn
    ? `Just finished "${rideTitle}" (${energyLabelEn}${durLabel ? `, ${durLabel}` : ''}), goal: ${goalLabelEn}${tomorrowCtxEn}. Recovery meal target: ~${carbG}g carbs (~${bowlsText} bowls cooked rice) + ${proteinG}g protein${
        needsElectrolytes ? ` + ${fluidMl}ml electrolytes` : ''
      }. Suggest 2–3 practical takeout or canteen meal combos.`
    : `刚骑完「${rideTitle}」（${energyLabelZh}${durLabel ? `，${durLabel}` : ''}），当前目标「${goalLabelZh}」${tomorrowCtxZh}。这顿恢复餐目标约 ${carbG}g 碳水（约 ${bowlsText} 碗熟米饭）+ ${proteinG}g 蛋白${
        needsElectrolytes ? ` + ${fluidMl}ml 电解质水` : ''
      }，如果我吃外卖或食堂，给我 2-3 个好点的具体搭配方案。`;

  return {
    activityId: input.ride.id,
    workKj,
    energyEstimated,
    goal,
    tomorrowRideType,
    hasTomorrowQuality,
    tomorrowWorkoutTitle,
    carbG,
    proteinG,
    cookedRiceBowls,
    needsElectrolytes,
    fluidMl,
    showFatLossProtectNote,
    prescriptionLine,
    fatLossProtectNote,
    askButtonLabel,
    askPrompt,
  };
}
