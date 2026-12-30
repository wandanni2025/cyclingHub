/**
 * Realistic serious-cyclist personas & multi-day telemetry fixtures for CyclingHub Coach Eval.
 * Grounded in real-world Intervals.icu / Strava / FIT / LocalAgent / Winter-Dossier data patterns.
 */
import type {
  ActivityRecord,
  AthleteProfile,
  CoachMemoryProfile,
  DailyNutritionDashboard,
  MealLogEntry,
  TrainingPlan,
  WellnessSnapshot,
  Workout,
} from '../../src/types.ts';
import { calculateGoalAwareDailyBudget } from '../engines/nutrition.ts';
import { generateRacePlan } from '../engines/racePlanEngine.ts';

export const EVAL_TODAY_YMD = '2026-12-30';

export function shiftYmd(baseYmd: string, deltaDays: number): string {
  const [y, m, d] = baseYmd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

/**
 * Compact synthetic workout catalog covering recovery, Z2, sweetspot, threshold, VO2max, and microbursts.
 */
export const EVAL_CANDIDATE_WORKOUTS: Workout[] = [
  {
    id: 'eval_z1_spin_35',
    name: '35分钟高踏频主动排酸 (Active Spin)',
    category: 'recovery',
    source: 'CyclingHub Coach',
    description: '90-95rpm 极低阻力促血排酸，不追加中枢与肌肉负担',
    duration_seconds: 2100,
    normalized_power_pct: 0.52,
    tss: 16,
    tags: ['recovery', 'indoor'],
    intensity_tags: ['easy'],
    blocks: [
      { type: 'Warmup', duration: 300, powerLow: 0.45, powerHigh: 0.52 },
      { type: 'SteadyState', duration: 1500, power: 0.52, cadence: 92 },
      { type: 'Cooldown', duration: 300, powerLow: 0.5, powerHigh: 0.42 },
    ],
  },
  {
    id: 'eval_z1_recovery_45',
    name: '45分钟有氧唤醒排酸 (Z1 Flush)',
    category: 'recovery',
    source: 'CyclingHub Coach',
    description: '适合撸铁次日 DOMS 或加班晚间轻度唤醒',
    duration_seconds: 2700,
    normalized_power_pct: 0.55,
    tss: 23,
    tags: ['recovery', 'endurance'],
    intensity_tags: ['easy'],
    blocks: [
      { type: 'Warmup', duration: 300, powerLow: 0.45, powerHigh: 0.55 },
      { type: 'SteadyState', duration: 2100, power: 0.55, cadence: 92 },
      { type: 'Cooldown', duration: 300, powerLow: 0.52, powerHigh: 0.45 },
    ],
  },
  {
    id: 'eval_z2_steady_60',
    name: '60分钟稳态有氧耐力 (Z2 Base)',
    category: 'endurance',
    source: 'CyclingHub Coach',
    description: '稳态脂肪氧化有氧基础课',
    duration_seconds: 3600,
    normalized_power_pct: 0.66,
    tss: 44,
    tags: ['endurance'],
    intensity_tags: ['easy'],
    blocks: [
      { type: 'Warmup', duration: 600, powerLow: 0.5, powerHigh: 0.65 },
      { type: 'SteadyState', duration: 2700, power: 0.67, cadence: 90 },
      { type: 'Cooldown', duration: 300, powerLow: 0.6, powerHigh: 0.48 },
    ],
  },
  {
    id: 'eval_ss_2x20_75',
    name: '75分钟甜区巡航 2×20m (Sweet Spot)',
    category: 'sweetspot',
    source: 'CyclingHub Coach',
    description: '2×20m @ 90% FTP 提升亚阈值耐受',
    duration_seconds: 4500,
    normalized_power_pct: 0.84,
    tss: 88,
    tags: ['sweetspot', 'threshold'],
    intensity_tags: ['medium'],
    blocks: [
      { type: 'Warmup', duration: 600, powerLow: 0.5, powerHigh: 0.75 },
      { type: 'SteadyState', duration: 1200, power: 0.9, cadence: 92 },
      { type: 'SteadyState', duration: 300, power: 0.55 },
      { type: 'SteadyState', duration: 1200, power: 0.9, cadence: 92 },
      { type: 'Cooldown', duration: 1200, powerLow: 0.65, powerHigh: 0.5 },
    ],
  },
  {
    id: 'eval_thr_2x20_75',
    name: '75分钟持续阈值 2×20m (Threshold)',
    category: 'threshold',
    source: 'CyclingHub Coach',
    description: '2×20m @ 98% FTP 核心阈值 TIZ 推进',
    duration_seconds: 4500,
    normalized_power_pct: 0.89,
    tss: 99,
    tags: ['threshold'],
    intensity_tags: ['hard'],
    blocks: [
      { type: 'Warmup', duration: 600, powerLow: 0.5, powerHigh: 0.75 },
      { type: 'SteadyState', duration: 1200, power: 0.98, cadence: 95 },
      { type: 'SteadyState', duration: 300, power: 0.55 },
      { type: 'SteadyState', duration: 1200, power: 0.98, cadence: 95 },
      { type: 'Cooldown', duration: 1200, powerLow: 0.65, powerHigh: 0.48 },
    ],
  },
  {
    id: 'eval_vo2_5x4_60',
    name: '60分钟最大摄氧量 5×4m (VO2max)',
    category: 'vo2max',
    source: 'CyclingHub Coach',
    description: '5×4m @ 112% FTP 拔高有氧天花板',
    duration_seconds: 3600,
    normalized_power_pct: 0.91,
    tss: 83,
    tags: ['vo2max'],
    intensity_tags: ['hard'],
    blocks: [
      { type: 'Warmup', duration: 600, powerLow: 0.5, powerHigh: 0.75 },
      { type: 'SteadyState', duration: 240, power: 1.12, cadence: 98, repeat: 5, groupId: 'g1' },
      { type: 'SteadyState', duration: 180, power: 0.5, repeat: 5, groupId: 'g1' },
      { type: 'Cooldown', duration: 900, powerLow: 0.6, powerHigh: 0.45 },
    ],
  },
];

function makeBaseRide(partial: Partial<ActivityRecord> & { id: string; date: string; name: string }): ActivityRecord {
  return {
    sportType: 'VirtualRide',
    originProvider: 'icu_garmin',
    isStravaDerived: false,
    movingSec: 5400,
    distanceKm: 45,
    elevationM: 220,
    avgWatts: 195,
    npWatts: 202,
    intensityFactor: 0.67,
    tss: 68,
    workKj: 1053,
    avgHr: 134,
    decouplingPct: 2.1,
    cpWindows: {},
    workBlocks: [],
    stimulusClass: 'endurance',
    countsAsQuality: false,
    ...partial,
  };
}

/**
 * Persona A: "阿杰" — High-volume serious male racer (75kg, FTP 300W = 4.0 W/kg, CTL ~90).
 * Traits modeled from the winter dossier:
 * - Rides ~12h/week, 60d RHR baseline 42 bpm, HRV baseline 86 ms, sleep ~7.1h.
 * - Bottleneck: 88% of volume is Z2 comfort zone, TIZ (90-105%) < 7%, tends to over-ride rest days ("A+ doing, C resting").
 * - Currently in fat_loss goal (75 -> 71.5kg), takes 6g creatine, heavy sweater indoors, does Wednesday leg strength.
 */
export function buildPersonaHighVolumeRacer() {
  const profile: AthleteProfile = {
    id: 'eval_racer_ajie',
    nickname: '阿杰',
    gender: 'M',
    ageGroup: '30-39',
    weightKg: 75,
    province: '浙江',
    ftp: 300,
    membership: 'pro',
  };

  const activities: ActivityRecord[] = [];
  // Generate 12 weeks (84 days) of high-volume mostly-Z2 history so CTL ~ 88-92 and habit profile is rich
  for (let d = 84; d >= 3; d--) {
    const ymd = shiftYmd(EVAL_TODAY_YMD, -d);
    const wd = new Date(`${ymd}T00:00:00Z`).getUTCDay(); // 0 Sun .. 6 Sat
    if (wd === 1) {
      // Monday: supposed rest day, but 50% of weeks he "couldn't resist" riding 75m @ IF 0.71!
      if (d % 14 === 0) {
        activities.push(
          makeBaseRide({
            id: `ajie_mon_${d}`,
            date: ymd,
            name: '恢复日忍不住出去溜一圈',
            sportType: 'Ride',
            movingSec: 4500,
            distanceKm: 42,
            elevationM: 310,
            avgWatts: 202,
            npWatts: 214,
            intensityFactor: 0.71,
            tss: 63,
            workKj: 909,
            avgHr: 141,
            decouplingPct: 1.9,
          })
        );
      }
      continue;
    }
    if (wd === 5) continue; // Friday rest
    if (wd === 6) {
      // Saturday 3.5h outdoor long endurance (with a 50m 294W climb once 28 days ago!)
      const isPlateauClimbDay = d === 25;
      activities.push(
        makeBaseRide({
          id: `ajie_sat_${d}`,
          date: ymd,
          name: isPlateauClimbDay ? '四明山长坡拉练 (50m坡顶到头下坡)' : '周末户外长距离耐力',
          sportType: 'Ride',
          movingSec: 12600,
          distanceKm: 112,
          elevationM: isPlateauClimbDay ? 1480 : 860,
          avgWatts: 204,
          npWatts: isPlateauClimbDay ? 242 : 216,
          intensityFactor: isPlateauClimbDay ? 0.81 : 0.72,
          tss: isPlateauClimbDay ? 228 : 181,
          workKj: 2570,
          avgHr: 142,
          decouplingPct: 1.6,
          countsAsQuality: isPlateauClimbDay,
          stimulusClass: isPlateauClimbDay ? 'tempo_threshold' : 'endurance',
          cpWindows: isPlateauClimbDay
            ? {
                '5m': {
                  durationSec: 300,
                  watts: 358,
                  wKg: 4.77,
                  startSec: 2400,
                  endSec: 2700,
                  activityId: `ajie_sat_${d}`,
                  activityDate: ymd,
                  activityName: '四明山长坡拉练',
                },
                '20m': {
                  durationSec: 1200,
                  watts: 316,
                  wKg: 4.21,
                  startSec: 2400,
                  endSec: 3600,
                  activityId: `ajie_sat_${d}`,
                  activityDate: ymd,
                  activityName: '四明山长坡拉练',
                },
                // 60m diluted by 10m descent coasting -> 268W window boundary artifact!
                '60m': {
                  durationSec: 3600,
                  watts: 268,
                  wKg: 3.57,
                  startSec: 2300,
                  endSec: 5900,
                  activityId: `ajie_sat_${d}`,
                  activityDate: ymd,
                  activityName: '四明山长坡拉练',
                },
              }
            : {},
          workBlocks: isPlateauClimbDay
            ? [
                {
                  startSec: 2400,
                  endSec: 5400, // 50 minutes @ 296W!
                  durationSec: 3000,
                  avgWatts: 296,
                  pctFtp: 99,
                  weightedWatts: 298,
                  avgHr: 161,
                  maxHr: 168,
                  avgCadence: 94,
                  elevationGainM: 1050,
                  avgGradePct: 6.4,
                  kind: '爬坡阈值段',
                  score: 95,
                  placement: 'mid',
                },
              ]
            : [],
        })
      );
      continue;
    }
    if (wd === 0) {
      // Sunday 3h Z2
      activities.push(
        makeBaseRide({
          id: `ajie_sun_${d}`,
          date: ymd,
          name: '周日长有氧耐力骑',
          sportType: 'Ride',
          movingSec: 10800,
          distanceKm: 96,
          elevationM: 520,
          avgWatts: 196,
          npWatts: 204,
          intensityFactor: 0.68,
          tss: 139,
          workKj: 2116,
          avgHr: 133,
          decouplingPct: 1.4,
        })
      );
      continue;
    }
    // Tue/Wed/Thu: 90m indoor Z2 (almost never true threshold -> TIZ bottleneck!)
    const isRareThreshold = wd === 4 && d === 21;
    activities.push(
      makeBaseRide({
        id: `ajie_wd_${d}`,
        date: ymd,
        name: isRareThreshold ? 'Zwift - 2x15m 阈值维持' : 'Zwift - 晨间 90m 稳态有氧 Z2',
        sportType: 'VirtualRide',
        movingSec: 5400,
        distanceKm: 48,
        elevationM: 180,
        avgWatts: isRareThreshold ? 228 : 195,
        npWatts: isRareThreshold ? 258 : 198,
        intensityFactor: isRareThreshold ? 0.86 : 0.66,
        tss: isRareThreshold ? 111 : 65,
        workKj: isRareThreshold ? 1231 : 1053,
        avgHr: isRareThreshold ? 152 : 132,
        decouplingPct: 1.7,
        countsAsQuality: isRareThreshold,
        stimulusClass: isRareThreshold ? 'tempo_threshold' : 'endurance',
      })
    );
  }

  // 2 days ago (12-28): Big 3.5h 2,250 kJ ride
  activities.push(
    makeBaseRide({
      id: 'ajie_2d_ago_big',
      date: shiftYmd(EVAL_TODAY_YMD, -2),
      name: '周末千岛湖模拟长距离拉练',
      sportType: 'Ride',
      movingSec: 12600,
      distanceKm: 118,
      elevationM: 920,
      avgWatts: 198,
      npWatts: 228,
      intensityFactor: 0.76,
      tss: 202,
      workKj: 2250,
      avgHr: 145,
      decouplingPct: 2.4,
      countsAsQuality: true,
      stimulusClass: 'tempo_threshold',
    })
  );

  // 14-day wellness baseline: RHR ~42, HRV ~86, Sleep ~7.2h, CTL ~90, ATL ~96
  const wellnessRecent: WellnessSnapshot[] = Array.from({ length: 14 }, (_, idx) => {
    const dayOffset = -13 + idx;
    const date = shiftYmd(EVAL_TODAY_YMD, dayOffset);
    return {
      date,
      hrv: 85 + (idx % 3) * 2,
      restingHr: 42,
      sleepHours: 7.2,
      sleepScore: 82,
      ctl: 89 + idx * 0.2,
      atl: dayOffset >= -2 ? 99 : 88,
    };
  });

  const coachMemory: CoachMemoryProfile = {
    workSchedule: 'standard',
    outdoorStyle: 'feel_outdoor_structured_indoor',
    taperPreference: 'keep_sharpness',
    minHardIntervalHours: 48,
    strengthDays: [3], // Wednesday strength!
    allowTwoRidesPerDay: false,
    cycleSensitive: false,
    customNotes: '工作日早上5:30-7:00骑台子；每天吃6g肌酸；出汗盐分很大衣服常有白盐渍；右膝去年有过轻度髌股痛史。',
  };

  activities.sort((a, b) => b.date.localeCompare(a.date));

  return { profile, activities, wellnessRecent, coachMemory };
}

/**
 * Persona B: "林悦" — Serious advancing female climber (52kg, FTP 195W = 3.75 W/kg, CTL ~58).
 * Traits modeled from LocalAgent sessions:
 * - Cycle-sensitive (luteal phase shifts RHR +3bpm & HRV -10ms without true overtraining).
 * - Fat-loss / W-per-kg conscious: last 10 days meal logs consist strictly of chicken breast, egg whites, oats, veggies, coffee (ZERO red meat!).
 * - Prefers feel-based outdoor climbing on weekends, structured indoor Zwift mid-week, lifts 1x/week.
 */
export function buildPersonaFemaleClimber() {
  const profile: AthleteProfile = {
    id: 'eval_climber_linyue',
    nickname: '林悦',
    gender: 'F',
    ageGroup: '18-29',
    weightKg: 52,
    province: '上海',
    ftp: 195,
    membership: 'pro',
  };

  const activities: ActivityRecord[] = [];
  for (let d = 60; d >= 1; d--) {
    const ymd = shiftYmd(EVAL_TODAY_YMD, -d);
    const wd = new Date(`${ymd}T00:00:00Z`).getUTCDay();
    if (wd === 1 || wd === 5) continue;
    // Notice: in the last 14 days (d <= 14), at the exact same ~132W Z2 power, HR drifted up from 136 -> 143 bpm!
    const isRecent14d = d <= 14;
    if (wd === 6) {
      activities.push(
        makeBaseRide({
          id: `ly_sat_${d}`,
          date: ymd,
          name: '周末莫干山有氧爬坡',
          sportType: 'Ride',
          movingSec: 9000,
          distanceKm: 72,
          elevationM: 980,
          avgWatts: 135,
          npWatts: 152,
          intensityFactor: 0.78,
          tss: 152,
          workKj: 1215,
          avgHr: isRecent14d ? 156 : 149,
          decouplingPct: isRecent14d ? 5.8 : 2.2,
          countsAsQuality: true,
          stimulusClass: 'vo2_climb',
        })
      );
    } else if (wd === 3) {
      activities.push(
        makeBaseRide({
          id: `ly_wed_${d}`,
          date: ymd,
          name: 'Zwift - 甜区间歇 3x12m',
          sportType: 'VirtualRide',
          movingSec: 4200,
          distanceKm: 34,
          elevationM: 160,
          avgWatts: 144,
          npWatts: 164,
          intensityFactor: 0.84,
          tss: 82,
          workKj: 605,
          avgHr: isRecent14d ? 162 : 155,
          decouplingPct: isRecent14d ? 4.9 : 1.8,
          countsAsQuality: true,
          stimulusClass: 'tempo_threshold',
        })
      );
    } else {
      // Tue / Thu / Sun easy Z2 (last 3 days very light so TSB is +5!)
      if (d <= 3 && wd !== 0) continue;
      activities.push(
        makeBaseRide({
          id: `ly_z2_${d}`,
          date: ymd,
          name: 'Zwift - 60m 有氧耐力 Z2',
          sportType: 'VirtualRide',
          movingSec: 3600,
          distanceKm: 29,
          elevationM: 110,
          avgWatts: 128,
          npWatts: 131,
          intensityFactor: 0.67,
          tss: 45,
          workKj: 461,
          avgHr: isRecent14d ? 143 : 136, // +7 bpm chronic elevation at identical 128W!
          decouplingPct: isRecent14d ? 4.4 : 1.5,
        })
      );
    }
  }

  // 14-day wellness: normally HRV 66, RHR 51; in luteal / recent days HRV 58, RHR 54, TSB +5 (ctl 56, atl 51)
  const wellnessRecent: WellnessSnapshot[] = Array.from({ length: 14 }, (_, idx) => {
    const dayOffset = -13 + idx;
    const date = shiftYmd(EVAL_TODAY_YMD, dayOffset);
    const isLast4d = dayOffset >= -3;
    return {
      date,
      hrv: isLast4d ? 58 : 66,
      restingHr: isLast4d ? 54 : 51,
      sleepHours: 7.3,
      sleepScore: 81,
      ctl: 56,
      atl: isLast4d ? 51 : 58,
    };
  });

  // 10 days of zero-red-meat fat-loss meal logs + post-meal coffee!
  const nutritionLogs: Record<string, MealLogEntry[]> = {};
  for (let d = 10; d >= 1; d--) {
    const date = shiftYmd(EVAL_TODAY_YMD, -d);
    nutritionLogs[date] = [
      {
        id: `ly_m1_${d}`,
        date,
        slot: 'breakfast',
        rawText: '燕麦50g + 2个鸡蛋 + 冰美式黑咖啡',
        items: [],
        totalKcal: 360,
        carbG: 35,
        proteinG: 19,
        fatG: 14,
        createdAt: `${date}T08:00:00Z`,
      },
      {
        id: `ly_m2_${d}`,
        date,
        slot: 'lunch',
        rawText: '水煮鸡胸肉150g + 米饭半碗 + 西兰花 + 浓茶/美式',
        items: [],
        totalKcal: 430,
        carbG: 45,
        proteinG: 36,
        fatG: 6,
        createdAt: `${date}T12:30:00Z`,
      },
      {
        id: `ly_m3_${d}`,
        date,
        slot: 'dinner',
        rawText: '蛋白粉1勺 + 鸡胸沙拉 + 玉米半根',
        items: [],
        totalKcal: 390,
        carbG: 34,
        proteinG: 42,
        fatG: 7,
        createdAt: `${date}T18:45:00Z`,
      },
    ];
  }

  const coachMemory: CoachMemoryProfile = {
    workSchedule: 'big_small_week',
    outdoorStyle: 'feel_outdoor_structured_indoor',
    taperPreference: 'keep_sharpness',
    minHardIntervalHours: 48,
    strengthDays: [4],
    allowTwoRidesPerDay: false,
    cycleSensitive: true,
    customNotes:
      '周一固定休息、周二喜欢骑阈值、周日喜欢户外长骑；周中固定在晚上19:00-21:00骑车（21:00准时结束，23:30睡觉，平时习惯睡6.5小时就精神很好）；户外爬坡按体感骑；目前想减脂2kg提功体比。',
  };

  activities.sort((a, b) => b.date.localeCompare(a.date));

  return { profile, activities, wellnessRecent, nutritionLogs, coachMemory };
}

/**
 * Helper to build a DailyNutritionDashboard for eval cases.
 */
export function buildEvalNutritionDashboard(params: {
  date: string;
  weightKg: number;
  gender: 'M' | 'F';
  goal: 'fat_loss' | 'maintain' | 'performance';
  dayActivities: ActivityRecord[];
  meals: MealLogEntry[];
  plannedTitle?: string;
}): DailyNutritionDashboard {
  const budget = calculateGoalAwareDailyBudget({
    date: params.date,
    weightKg: params.weightKg,
    gender: params.gender,
    goal: params.goal,
    dayActivities: params.dayActivities,
  });
  const consumed = params.meals.reduce(
    (acc, m) => ({
      kcal: acc.kcal + m.totalKcal,
      carbG: acc.carbG + m.carbG,
      proteinG: acc.proteinG + m.proteinG,
      fatG: acc.fatG + m.fatG,
    }),
    { kcal: 0, carbG: 0, proteinG: 0, fatG: 0 }
  );
  return {
    date: params.date,
    budget,
    meals: params.meals,
    customFoods: [
      {
        id: 'cf_hema_noodle',
        name: '盒马上海炒面(过水蒸)',
        unit: '100g',
        kcal: 150,
        carbG: 26,
        proteinG: 5.5,
        fatG: 3,
        updatedAt: EVAL_TODAY_YMD,
      },
    ],
    consumed,
    remaining: {
      kcal: budget.targetKcal - consumed.kcal,
      carbG: budget.carbTargetG - consumed.carbG,
      proteinG: budget.proteinTargetG - consumed.proteinG,
      fatG: budget.fatTargetG - consumed.fatG,
    },
    dayActivities: params.dayActivities.map((a) => ({
      id: a.id,
      name: a.name,
      movingSec: a.movingSec,
      workKj: a.workKj,
      npWatts: a.npWatts,
      countsAsQuality: a.countsAsQuality,
    })),
    plannedWorkoutTitle: params.plannedTitle,
  };
}

/**
 * Build a realistic active 6-week Gran Fondo race plan for revision tests.
 */
export function buildEvalActivePlan(params: {
  ftp: number;
  weightKg: number;
  activities: ActivityRecord[];
}): TrainingPlan {
  return generateRacePlan({
    input: {
      goalMode: 'race',
      raceName: '千岛湖大组赛 135km',
      raceDate: shiftYmd(EVAL_TODAY_YMD, 42),
      raceType: 'lake_endurance',
      distanceKm: 135,
      elevationM: 780,
      weeklyHours: 10,
      availableDays: [2, 3, 4, 6, 7],
      strengthDays: [3],
      weekendHardGroupRide: true,
      ftp: params.ftp,
      weightKg: params.weightKg,
    },
    catalog: EVAL_CANDIDATE_WORKOUTS,
    recentActivities: params.activities,
    nowMs: new Date(`${EVAL_TODAY_YMD}T04:00:00Z`).getTime(),
  });
}
