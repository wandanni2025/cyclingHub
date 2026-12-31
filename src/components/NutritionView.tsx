import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiClient } from '../services/apiClient';
import { analytics } from '../services/analytics';
import { offlineCache } from '../services/offlineCache';
import { DAY_TYPE_LABELS_I18N, NUTRITION_GOAL_LABELS_I18N, useI18n } from '../i18n';
import type {
  ActivityRecord,
  AthleteProfile,
  CoachBrainState,
  CustomFoodItem,
  CustomFuelProduct,
  DailyNutritionBudget,
  DailyNutritionDashboard,
  FoodItemEstimate,
  MealSlot,
  MicronutrientKey,
  NutritionGapFillPlan,
  NutritionGapSuggestionOption,
  NutritionGoal,
  RaceCarbLoadDay,
  RaceCarbLoadPlan,
  Workout,
} from '../types';
import { formatDuration } from '../types';
import { GelPantryPlannerCard, type CalendarFuelTarget } from './GelPantryPlannerCard';
import {
  buildCustomFoodPayloadFromItem,
  normalizeFoodNameKey,
} from '../utils/customFoodFromMealItem';
import { writeFuelPantry } from '../utils/multiGelPlanner';
import {
  buildPendingSupplementReminders,
  getMicroReminderMeta,
  getReminderFactKey,
  ROUTINE_REMINDER_KEYS,
} from '../utils/supplementReminders';

interface NutritionViewProps {
  profile: AthleteProfile;
  activities: ActivityRecord[];
  coachBrain?: CoachBrainState;
  initialDate?: string;
  initialGoal?: NutritionGoal;
  initialCustomDeficit?: number | null;
  initialDynamicProtect?: boolean;
  serverPantry?: CustomFuelProduct[];
  initialTargetWorkout?: Workout | null;
  calendarWorkouts?: CalendarFuelTarget[];
  focusGelPlannerNonce?: number;
  refreshKey?: number;
  onClearTargetWorkout?: () => void;
  onOpenCalendar?: () => void;
  onOpenLibrary?: () => void;
  onPantrySynced?: (items: CustomFuelProduct[]) => void;
  onBrainUpdated?: (brain: CoachBrainState) => void;
  onOpenPro: (trigger?: string) => void;
}

const GOAL_META: Array<{ id: NutritionGoal; shortDeltaZh: string; shortDeltaEn: string }> = [
  { id: 'fat_loss', shortDeltaZh: '-350 kcal', shortDeltaEn: '-350 kcal' },
  { id: 'maintain', shortDeltaZh: '0 缺口', shortDeltaEn: '0 deficit' },
  { id: 'performance', shortDeltaZh: '+150 kcal', shortDeltaEn: '+150 kcal' },
];

const MEAL_SLOT_IDS: MealSlot[] = ['breakfast', 'lunch', 'dinner', 'ride_fuel', 'snack'];

const MICRONUTRIENT_PILLS: Array<{
  key: MicronutrientKey;
  labelZh: string;
  labelEn: string;
  defaultAmtZh: string;
  defaultAmtEn: string;
  tipZh: string;
  tipEn: string;
}> = [
  { key: 'sodium', labelZh: '钠/电解质', labelEn: 'Sodium', defaultAmtZh: '500mg', defaultAmtEn: '500mg', tipZh: '防台子/长骑掉钠与心率漂移', tipEn: 'Prevents sweat-sodium drift & cramps' },
  { key: 'iron', labelZh: '铁', labelEn: 'Iron', defaultAmtZh: '1份', defaultAmtEn: '1 dose', tipZh: '保携氧能力（错开咖啡浓茶1-2h）', tipEn: 'Oxygen transport (separate from coffee/tea)' },
  { key: 'magnesium', labelZh: '镁', labelEn: 'Magnesium', defaultAmtZh: '200mg', defaultAmtEn: '200mg', tipZh: '夜间放松防抽筋、稳深睡 HRV', tipEn: 'Muscle relaxation, sleep & HRV' },
  { key: 'vitamin_d', labelZh: '维D/钙', labelEn: 'Vit D/Ca', defaultAmtZh: '2000IU', defaultAmtEn: '2000IU', tipZh: '室内骑行党护骨密度与免疫', tipEn: 'Bone density & immunity for cyclists' },
  { key: 'creatine', labelZh: '肌酸', labelEn: 'Creatine', defaultAmtZh: '5g', defaultAmtEn: '5g', tipZh: '力量/冲刺协同（储水0.8-1.5kg正常）', tipEn: 'Strength/sprint synergy (+0.8-1.5kg water normal)' },
  { key: 'caffeine', labelZh: '咖啡因', labelEn: 'Caffeine', defaultAmtZh: '100mg', defaultAmtEn: '100mg', tipZh: '晨练提神（晚课党15点后慎用）', tipEn: 'AM boost (avoid after 3pm for evening rides)' },
];

const SLOT_SHORT_LABELS: Record<'zh' | 'en', Record<MealSlot, string>> = {
  zh: {
    breakfast: '早餐',
    lunch: '午餐',
    dinner: '晚餐',
    ride_fuel: '补给',
    snack: '加餐',
  },
  en: {
    breakfast: 'Breakfast',
    lunch: 'Lunch',
    dinner: 'Dinner',
    ride_fuel: 'Fuel',
    snack: 'Snack',
  },
};

const SLOT_FULL_LABELS: Record<'zh' | 'en', Record<MealSlot, string>> = {
  zh: {
    breakfast: '早餐',
    lunch: '午餐',
    dinner: '晚餐',
    ride_fuel: '骑行补给',
    snack: '加餐',
  },
  en: {
    breakfast: 'Breakfast',
    lunch: 'Lunch',
    dinner: 'Dinner',
    ride_fuel: 'On-bike Fuel',
    snack: 'Snack',
  },
};

const QUICK_FOOD_CHIPS_ZH = [
  '1条能量胶',
  '1瓶运动饮料',
  '1根香蕉',
  '2个水煮蛋',
  '1碗米饭',
  '150g鸡胸肉',
  '1杯无糖拿铁',
];

const QUICK_FOOD_CHIPS_EN = [
  '1 energy gel',
  '1 sports drink',
  '1 banana',
  '2 boiled eggs',
  '1 bowl rice',
  '150g chicken breast',
  '1 unsweetened latte',
];

const CUSTOM_FOOD_PRESETS_ZH: Array<Omit<CustomFoodItem, 'id' | 'updatedAt'>> = [
  { name: '能量胶', unit: '条', kcal: 100, carbG: 25, proteinG: 0, fatG: 0 },
  { name: '米饭', unit: '碗', kcal: 230, carbG: 50, proteinG: 4.5, fatG: 0.5 },
  { name: '运动饮料', unit: '瓶', kcal: 140, carbG: 35, proteinG: 0, fatG: 0 },
  { name: '乳清蛋白粉', unit: '勺', kcal: 120, carbG: 3, proteinG: 24, fatG: 1.5 },
  { name: '鸡胸肉', unit: '100g', kcal: 133, carbG: 0, proteinG: 24, fatG: 3 },
  { name: '水煮蛋', unit: '个', kcal: 78, carbG: 1, proteinG: 6.5, fatG: 5.5 },
];

const CUSTOM_FOOD_PRESETS_EN: Array<Omit<CustomFoodItem, 'id' | 'updatedAt'>> = [
  { name: 'Energy Gel', unit: 'gel', kcal: 100, carbG: 25, proteinG: 0, fatG: 0 },
  { name: 'White Rice', unit: 'bowl', kcal: 230, carbG: 50, proteinG: 4.5, fatG: 0.5 },
  { name: 'Sports Drink', unit: 'bottle', kcal: 140, carbG: 35, proteinG: 0, fatG: 0 },
  { name: 'Whey Protein', unit: 'scoop', kcal: 120, carbG: 3, proteinG: 24, fatG: 1.5 },
  { name: 'Chicken Breast', unit: '100g', kcal: 133, carbG: 0, proteinG: 24, fatG: 3 },
  { name: 'Boiled Egg', unit: 'egg', kcal: 78, carbG: 1, proteinG: 6.5, fatG: 5.5 },
];

function shortenLabel(raw: string, maxLen: number): string {
  const clean = String(raw || '')
    .replace(/^Zwift\s*-\s*(?:Intervals\.?\s*icu:\s*)?/i, '')
    .trim();
  return clean.length > maxLen ? `${clean.slice(0, maxLen)}…` : clean;
}

function buildPersonalizedNutritionQuestions(
  dashboard: DailyNutritionDashboard,
  isEn: boolean
): string[] {
  const { budget, remaining, consumed, meals, dayActivities } = dashboard;
  const microList = dashboard.micronutrients || [];
  const hasSodium = microList.some((m) => m.key === 'sodium');
  const hasIron = microList.some((m) => m.key === 'iron');
  const totalKj = dayActivities.reduce((s, a) => s + (a.workKj || 0), 0);
  const totalRideMin = Math.round(dayActivities.reduce((s, a) => s + (a.movingSec || 0), 0) / 60);
  const hasQualityRide = dayActivities.some((a) => a.countsAsQuality);
  const qs: string[] = [];

  // Q1: Anchored to today's actual ride / planned ride / strength / rest state
  if (dayActivities.length > 0 && totalKj > 0) {
    if (isEn) {
      qs.push(
        hasQualityRide
          ? `Finished ${totalKj} kJ quality ride — best recovery meal now?`
          : `Rode ${totalKj} kJ today — how should I fuel my next meal?`
      );
    } else {
      qs.push(
        hasQualityRide
          ? `刚骑完 ${totalKj} kJ 质量课，下顿碳水和蛋白怎么配？`
          : `刚骑完 ${totalKj} kJ，下顿怎么吃既恢复又不囤脂？`
      );
    }
  } else if (dashboard.plannedWorkoutTitle) {
    const title = shortenLabel(dashboard.plannedWorkoutTitle, isEn ? 20 : 12);
    qs.push(
      isEn
        ? `Before "${title}", how should I split pre-ride & on-bike carbs?`
        : `待会骑「${title}」，课前和骑中碳水怎么分？`
    );
  } else if (dashboard.todayStrengthName) {
    const remP = Math.max(0, remaining.proteinG);
    qs.push(
      isEn
        ? `Lifted today (${remP}g protein left) — best meals to hit it?`
        : `今天练了力量（蛋白还差 ${remP}g），下顿怎么补够？`
    );
  } else {
    qs.push(
      budget.goal === 'fat_loss'
        ? isEn
          ? `Rest day (${budget.targetKcal} kcal) — what’s a filling low-cal dinner?`
          : `今天休息日（目标 ${budget.targetKcal} kcal），晚餐怎么吃稳住缺口？`
        : isEn
          ? `Rest day (${Math.max(0, remaining.kcal)} kcal left) — balanced next meal?`
          : `今天休息日还剩 ${Math.max(0, remaining.kcal)} kcal，下顿怎么吃最舒服？`
    );
  }

  // Q2: Anchored to tomorrow's real calendar workout OR today's actual macro/calorie gap
  if (remaining.kcal < -150) {
    qs.push(
      isEn
        ? `Over by ${Math.abs(remaining.kcal)} kcal today — how to balance cleanly?`
        : `今天略超 ${Math.abs(remaining.kcal)} kcal，后面怎么稳住？`
    );
  } else if (dashboard.tomorrowWorkoutTitle) {
    const tmr = shortenLabel(dashboard.tomorrowWorkoutTitle, isEn ? 20 : 11);
    qs.push(
      isEn
        ? `Tomorrow is "${tmr}" — how much extra carbs tonight?`
        : `明天有「${tmr}」，今晚主食要垫多少碳水？`
    );
  } else if (budget.goal === 'fat_loss' && budget.deltaKcal === 0) {
    qs.push(
      isEn
        ? `0-deficit quality day — how to hit ${budget.carbTargetG}g carbs comfortably?`
        : `今天质量课 0 缺口，${budget.carbTargetG}g 碳水怎么吃不撑胃？`
    );
  } else if (meals.length > 0 && remaining.proteinG >= 35) {
    qs.push(
      isEn
        ? `Still need ${remaining.proteinG}g protein & ${Math.max(0, remaining.carbG)}g carbs — quick ideas?`
        : `还差 ${remaining.proteinG}g 蛋白、${Math.max(0, remaining.carbG)}g 碳水，怎么凑最省事？`
    );
  } else {
    qs.push(
      isEn
        ? `${Math.max(0, remaining.kcal)} kcal left — easy takeout / home meal pick?`
        : `还剩 ${Math.max(0, remaining.kcal)} kcal，外卖或家常菜怎么点？`
    );
  }

  // Q3: Anchored to real micronutrient / intake signal
  if (totalRideMin >= 55 && !hasSodium) {
    qs.push(
      isEn
        ? `Rode ${totalRideMin}m without logging sodium — how much electrolyte next time?`
        : `今天骑了 ${totalRideMin}m 没记补钠，水壶补多少电解质合适？`
    );
  } else if (meals.length > 0 && !hasIron && !dashboard.inferredIronFromMeals) {
    qs.push(
      isEn
        ? `Today’s meals are light on red meat — easy ways to cover iron & Mg?`
        : `今天餐食偏清淡无红肉，怎么搭配补铁和镁？`
    );
  } else if (consumed.kcal === 0) {
    qs.push(
      isEn
        ? `Split my ${budget.targetKcal} kcal target into 3 simple meals`
        : `还没记餐，按今日 ${budget.targetKcal} kcal 帮我拆三餐`
    );
  } else {
    qs.push(
      isEn
        ? `Check my macros & micronutrients so far — what’s missing?`
        : `看下我今天已吃的碳蛋脂和微量元素，哪里最需要补？`
    );
  }

  return qs.slice(0, 3);
}

function getTodayYmd(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function shiftDate(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, (d || 1) + deltaDays);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

function formatCustomFoodChip(f: CustomFoodItem, isEn: boolean): string {
  const u = f.unit.trim();
  if (isEn) {
    return /^\d/.test(u) ? `${u} ${f.name}` : `1 ${u} ${f.name}`;
  }
  return /^\d/.test(u) ? `${u}${f.name}` : `1${u}${f.name}`;
}

function hasCjk(s: string | undefined | null): boolean {
  return Boolean(s && /[\u4e00-\u9fa5]/.test(s));
}

function formatDayTypeLabel(budget: DailyNutritionBudget, locale: 'zh' | 'en'): string {
  if (locale === 'zh' || !hasCjk(budget.dayTypeLabel)) return budget.dayTypeLabel;
  const base = DAY_TYPE_LABELS_I18N[budget.dayType]?.en || 'Training Day';
  if (budget.dayType === 'rest' || budget.movingSec <= 0) return base;
  return `${formatDuration(budget.movingSec, 'en')} ${base}`;
}

function formatRideFuelTip(
  budget: DailyNutritionBudget,
  hasCompletedRide: boolean,
  isEn: boolean
): string {
  if (!isEn || !hasCjk(budget.rideFuelTip)) return budget.rideFuelTip;
  const hours = budget.movingSec / 3600;
  if (budget.dayType === 'rest' && budget.movingSec <= 0 && budget.trainingKj <= 0) {
    return 'No on-the-bike fueling needed on a rest day. Split carbs and protein evenly across your meals.';
  }
  if (budget.dayType === 'quality' || budget.dayType === 'long' || budget.movingSec >= 5400) {
    if (hasCompletedRide) {
      return budget.goal === 'fat_loss'
        ? `Completed ${formatDuration(budget.movingSec, 'en')} (${budget.trainingKj} kJ). Refuel your next meal with 60–90g quality carbs + 30–40g protein (log any gels/drinks too), then keep other meals lean to hold your deficit.`
        : `Completed ${formatDuration(budget.movingSec, 'en')} (${budget.trainingKj} kJ). Prioritize 70–110g easy-to-digest carbs + 30–40g protein in your next meal to replenish glycogen (remember to log on-bike gels/drinks).`;
    }
    const fatLossHigh = Math.max(budget.rideFuelCarbLowG, Math.round((hours * 75) / 5) * 5);
    return budget.goal === 'fat_loss'
      ? `Target 60–75 g/hr on the bike (~${budget.rideFuelCarbLowG}–${fatLossHigh}g total, included in daily carbs). Fuel the work, trim outside the ride to protect power.`
      : `Target 60–90 g/hr on the bike (~${budget.rideFuelCarbLowG}–${budget.rideFuelCarbHighG}g total, included in daily carbs). Eat 60–80g carbs 2–3h pre-ride, and 60–80g carbs + 20–30g protein within 1h post-ride.`;
  }
  if (budget.movingSec > 0) {
    if (hasCompletedRide) {
      return `Completed ${formatDuration(budget.movingSec, 'en')} easy ride (${budget.trainingKj} kJ). No extra carb loading needed — eat a normal balanced meal with protein, carbs, and greens.`;
    }
    if (budget.movingSec <= 3600) {
      return 'Water and electrolytes are plenty for easy rides ≤60 min. Eat a balanced meal afterward.';
    }
    return `For ~${formatDuration(budget.movingSec, 'en')} of easy endurance, aim for 30–45 g/hr (~${budget.rideFuelCarbLowG}–${budget.rideFuelCarbHighG}g total), included in your daily carb target.`;
  }
  return budget.rideFuelTip;
}

function formatGapOptionTitle(opt: NutritionGapSuggestionOption, idx: number, isEn: boolean): string {
  if (!isEn || !hasCjk(opt.title)) return opt.title;
  const letter = String.fromCharCode(65 + idx);
  if (opt.tag === '自定义轻补') {
    return `Option ${letter} · Light Bedtime Snack (Your Custom Foods)`;
  }
  if (opt.tag === '睡前轻补' || /睡前/.test(opt.title)) {
    return /补碳/.test(opt.title)
      ? `Option ${letter} · Light Pre-Sleep Carbs (Easy to Digest)`
      : `Option ${letter} · Light Bedtime Protein (Sleep-Safe)`;
  }
  if (opt.tag === '自定义表优先' || /自定义/.test(opt.title)) {
    return `Option ${letter} · From Your Custom Foods`;
  }
  if (opt.tag === '精准克重' || /称重/.test(opt.title)) {
    return `Option ${letter} · Calibrated Weighed Meal`;
  }
  if (opt.tag === '低脂好消化' || /轻食快补/.test(opt.title)) {
    return `Option ${letter} · Light Snack (Work / Pre-Ride)`;
  }
  return `Option ${letter}`;
}

function formatGapItemName(name: string, isEn: boolean): string {
  if (!isEn || !hasCjk(name)) return name;
  const exact: Record<string, string> = {
    '鸡胸肉 / 虾仁（熟重）': 'Chicken breast / shrimp (cooked)',
    '瘦牛肉 / 鸡胸肉（熟重）': 'Lean beef / chicken breast (cooked)',
    '水煮鸡蛋（或内酯豆腐 150g）': 'Boiled eggs (or 150g soft tofu)',
    '白米饭（熟重）': 'White rice (cooked)',
    '红薯 / 紫薯（生重，蒸烤皆可）': 'Sweet potato (raw weight)',
    '白米饭（熟重，可等价换算生重红薯 ×1.3）': 'White rice (cooked, or 1.3× raw sweet potato)',
    '低油欧包 / 吐司 / 馒头': 'Lean bread / toast / roll',
    '低油吐司 / 小馒头': 'Lean toast / small bun',
    '无蔗糖希腊酸奶 / 脱脂奶': 'Plain Greek yogurt / skim milk',
    '无蔗糖希腊酸奶 / 温脱脂奶': 'Plain Greek yogurt / warm skim milk',
    '无蔗糖希腊酸奶 / 乳清蛋白（温水冲）': 'Plain Greek yogurt / whey shake',
    '温脱脂奶 / 无糖豆浆': 'Warm skim milk / unsweetened soy milk',
    '即食燕麦（温奶冲泡）': 'Instant oats',
    '香蕉 / 芭乐': 'Banana / guava',
    '香蕉 / 奇异果': 'Banana / kiwi',
    '香蕉': 'Banana',
    '原味坚果 / 巴旦木': 'Plain almonds / nuts',
  };
  return exact[name] || name;
}

function formatGapPortion(portion: string, isEn: boolean): string {
  if (!isEn || !hasCjk(portion)) return portion;
  return portion
    .replace(/(\d+(?:\.\d+)?)\s*份（约\s*(\d+g)）/g, '$1 srv (~$2)')
    .replace(/(\d+(?:–|-)\d+)\s*颗/g, '$1 eggs')
    .replace(/1\s*根\s*\/\s*1\s*个/g, '1 piece')
    .replace(/生重/g, 'raw')
    .replace(/熟重/g, 'cooked')
    .replace(/条/g, ' gel')
    .replace(/碗/g, ' bowl')
    .replace(/瓶/g, ' bottle')
    .replace(/勺/g, ' scoop')
    .replace(/个/g, ' pc')
    .replace(/份/g, ' srv')
    .trim();
}

function formatRaceCarbDay(d: RaceCarbLoadDay, isEn: boolean): { label: string; focus: string } {
  if (!isEn) return { label: d.dayLabel, focus: d.focus };
  let label = d.dayLabel;
  let focus = d.focus;
  if (/赛前 3 天/.test(label)) {
    label = '3 Days Out (D-3)';
    if (hasCjk(focus)) focus = 'Normal tapering intake. Trim heavy oils, fried foods, and raw roughage.';
  } else if (/赛前 2 天/.test(label)) {
    label = '2 Days Out (D-2)';
    if (hasCjk(focus)) focus = 'Begin moderate carb loading (rice, pasta, toast). Keep fat and fiber low.';
  } else if (/赛前 1 天/.test(label)) {
    label = '1 Day Out (D-1)';
    if (hasCjk(focus)) focus = 'Top off glycogen stores with measured carbs + electrolytes (+0.5–1 kg water weight is normal).';
  } else if (/比赛日早餐/.test(label)) {
    label = 'Race Morning Breakfast';
    if (hasCjk(focus)) focus = 'Simple, easy-to-digest carbs (porridge, toast + honey). Save protein for post-race.';
  }
  return { label, focus };
}

function formatGelScheduleLine(line: string, isEn: boolean): string {
  if (!isEn || !hasCjk(line)) return line;
  if (/发枪前 10 分钟/.test(line)) {
    return '10 min pre-start: 0.5–1 regular gel to top off blood glucose';
  }
  if (/骑行第 25–30 分钟/.test(line)) {
    return '25–30 min: 2nd gel (use caffeinated here if planned, ~20m ahead of the key climb/finish)';
  }
  const match = line.match(/第\s*(\d+)\s*分钟：第\s*(\d+)\s*根能量胶（(\d+)g 碳水([^）]*)）/);
  if (match) {
    const [, atMin, idx, carbG, extra] = match;
    const isCaff = /咖啡因/.test(extra);
    return `Min ${atMin}: Gel #${idx} (${carbG}g carbs${isCaff ? ', caffeinated option for late climbs/surges' : ''}) + 2–3 sips of water`;
  }
  return line;
}

export function NutritionView({
  profile,
  activities,
  coachBrain,
  initialDate,
  initialGoal,
  initialCustomDeficit,
  initialDynamicProtect,
  serverPantry,
  initialTargetWorkout,
  calendarWorkouts = [],
  focusGelPlannerNonce = 0,
  refreshKey = 0,
  onClearTargetWorkout,
  onOpenCalendar,
  onOpenLibrary,
  onPantrySynced,
  onBrainUpdated,
  onOpenPro,
}: NutritionViewProps) {
  const { locale, isEn, pick } = useI18n();
  const isPro = profile.membership === 'pro' || profile.membership === 'pro_race';
  const slotShort = SLOT_SHORT_LABELS[locale];
  const slotFull = SLOT_FULL_LABELS[locale];
  const customFoodPresets = isEn ? CUSTOM_FOOD_PRESETS_EN : CUSTOM_FOOD_PRESETS_ZH;
  const quickFoodChips = isEn ? QUICK_FOOD_CHIPS_EN : QUICK_FOOD_CHIPS_ZH;

  const goalCacheKey = `chub_nutr_goal_${profile.id}`;
  const [selectedGoal, setSelectedGoal] = useState<NutritionGoal>(() => {
    if (initialGoal) return initialGoal;
    try {
      const cached = window.localStorage?.getItem(goalCacheKey);
      if (cached === 'fat_loss' || cached === 'maintain' || cached === 'performance') return cached;
    } catch {
      // ignore storage errors
    }
    return 'maintain';
  });
  const [optProtectQuality, setOptProtectQuality] = useState<boolean>(
    initialDynamicProtect !== false
  );
  const [optCustomDeficit, setOptCustomDeficit] = useState<number | null>(
    initialCustomDeficit ?? null
  );

  useEffect(() => {
    if (initialGoal) setSelectedGoal(initialGoal);
  }, [initialGoal]);
  useEffect(() => {
    if (initialDynamicProtect !== undefined) setOptProtectQuality(initialDynamicProtect);
  }, [initialDynamicProtect]);
  useEffect(() => {
    if (initialCustomDeficit !== undefined) setOptCustomDeficit(initialCustomDeficit);
  }, [initialCustomDeficit]);

  const [selectedDate, setSelectedDate] = useState<string>(() => initialDate || getTodayYmd());
  useEffect(() => {
    if (initialDate && /^\d{4}-\d{2}-\d{2}$/.test(initialDate)) {
      setSelectedDate(initialDate);
    }
  }, [initialDate]);
  // Include planned/scheduled workout by default on today & future dates (so macros adapt BEFORE riding!)
  const [includePlanned, setIncludePlanned] = useState(() => (initialDate || getTodayYmd()) >= getTodayYmd());
  const [dashboard, setDashboard] = useState<DailyNutritionDashboard | null>(() => {
    const initDay = initialDate || getTodayYmd();
    return offlineCache.readNutritionSync(profile.id, initDay, initDay >= getTodayYmd())?.dashboard || null;
  });
  const [loading, setLoading] = useState<boolean>(() => {
    const initDay = initialDate || getTodayYmd();
    return !offlineCache.readNutritionSync(profile.id, initDay, initDay >= getTodayYmd());
  });
  const [showExtraRide, setShowExtraRide] = useState(false);
  const [extraKj, setExtraKj] = useState(0);
  const [extraMin, setExtraMin] = useState(60);
  const effectiveExtraMin = extraKj > 0 ? extraMin : 0;

  // Meal input
  const [slot, setSlot] = useState<MealSlot>('lunch');
  const [mealText, setMealText] = useState('');
  const [loggingMeal, setLoggingMeal] = useState(false);
  const [togglingMicroKey, setTogglingMicroKey] = useState<MicronutrientKey | null>(null);
  const [copyingYesterdayMicro, setCopyingYesterdayMicro] = useState(false);
  const [showMicroReminderConfig, setShowMicroReminderConfig] = useState(false);
  const [togglingReminderKey, setTogglingReminderKey] = useState<MicronutrientKey | null>(null);

  // Custom Food Table state
  const [showCustomFoods, setShowCustomFoods] = useState(false);
  const [editingFoodId, setEditingFoodId] = useState<string | null>(null);
  const [foodName, setFoodName] = useState('');
  const [foodUnit, setFoodUnit] = useState(() => (isEn ? 'gel' : '条'));
  const [foodKcal, setFoodKcal] = useState('');
  const [foodCarb, setFoodCarb] = useState('');
  const [foodProtein, setFoodProtein] = useState('');
  const [foodFat, setFoodFat] = useState('');
  const [foodLinkedMicros, setFoodLinkedMicros] = useState<MicronutrientKey[]>([]);
  const [savingFood, setSavingFood] = useState(false);
  const [quickSavingFoodKey, setQuickSavingFoodKey] = useState<string | null>(null);

  // AI flexible coach (Pro) + Global dietary preference chips
  const [aiQuestion, setAiQuestion] = useState('');
  const [aiAdvice, setAiAdvice] = useState('');
  const [aiSavedMemories, setAiSavedMemories] = useState<string[]>([]);
  const [askingAi, setAskingAi] = useState(false);
  const [addingNutrPref, setAddingNutrPref] = useState(false);
  const [nutrPrefDraft, setNutrPrefDraft] = useState('');
  const [savingNutrPref, setSavingNutrPref] = useState(false);

  // Reverse macro gap-filler & Race 3-day gram-level carb load card
  const [gapFill, setGapFill] = useState<NutritionGapFillPlan | null>(null);
  const [loadingGapFill, setLoadingGapFill] = useState(false);
  const gapFillSyncKeyRef = useRef<string>('');
  const [showRaceCarb, setShowRaceCarb] = useState(false);
  const [raceDurMin, setRaceDurMin] = useState(90);
  const [gelCarbG, setGelCarbG] = useState(30);
  const [raceCarbPlan, setRaceCarbPlan] = useState<RaceCarbLoadPlan | null>(null);
  const [loadingRaceCarb, setLoadingRaceCarb] = useState(false);

  const [error, setError] = useState<string | null>(null);

  const currentGapSyncKey = dashboard
    ? `${selectedDate}|${dashboard.remaining.kcal}|${dashboard.remaining.carbG}|${dashboard.remaining.proteinG}|${dashboard.meals.length}|${dashboard.budget.goal}|${extraKj}|${effectiveExtraMin}|${includePlanned ? 1 : 0}`
    : '';

  const handleLoadGapFill = useCallback(async (silent = false) => {
    setLoadingGapFill(true);
    if (!silent) setError(null);
    const now = new Date();
    try {
      const res = await apiClient.getNutritionGapFill({
        date: selectedDate,
        extraKj,
        extraMin: effectiveExtraMin,
        includePlanned,
        localHour: now.getHours(),
        localMinute: now.getMinutes(),
      });
      if (!silent) {
        analytics.track('nutrition_gap_fill', {
          ok: true,
          optionCount: res.plan.options.length,
        });
      }
      gapFillSyncKeyRef.current = currentGapSyncKey;
      setGapFill(res.plan);
    } catch (err: any) {
      if (!silent) {
        analytics.track('nutrition_gap_fill', { ok: false });
        setError(
          err?.message ||
            pick('倒推凑餐失败', 'Failed to generate meal gap suggestions')
        );
      }
    } finally {
      setLoadingGapFill(false);
    }
  }, [selectedDate, extraKj, effectiveExtraMin, includePlanned, currentGapSyncKey, pick]);

  // Keep an open Gap-Filler card live-synced whenever remaining calories, meals, goal, or date change
  useEffect(() => {
    if (!gapFill || !currentGapSyncKey || gapFillSyncKeyRef.current === currentGapSyncKey) return;
    void handleLoadGapFill(true);
  }, [gapFill, currentGapSyncKey, handleLoadGapFill]);

  const handleLoadRaceCarb = async (dur = raceDurMin, gel = gelCarbG) => {
    setLoadingRaceCarb(true);
    setError(null);
    try {
      const res = await apiClient.getRaceCarbLoadPlan(dur, gel);
      analytics.track('nutrition_race_carb', {
        durationMin: dur,
        gelCarbG: gel,
        ok: true,
      });
      setRaceCarbPlan(res.plan);
    } catch (err: any) {
      analytics.track('nutrition_race_carb', { durationMin: dur, gelCarbG: gel, ok: false });
      setError(
        err?.message ||
          pick('生成赛前充碳表失败', 'Failed to generate race carb-loading plan')
      );
    } finally {
      setLoadingRaceCarb(false);
    }
  };

  const recentRideDates = useMemo(() => {
    const seen = new Set<string>();
    const list: Array<{ date: string; name: string; kj: number }> = [];
    for (const a of activities) {
      if (a.workKj > 0 && !seen.has(a.date)) {
        seen.add(a.date);
        list.push({ date: a.date, name: a.name, kj: a.workKj });
        if (list.length >= 3) break;
      }
    }
    return list;
  }, [activities]);

  useEffect(() => {
    if (dashboard && extraKj === 0 && dashboard.date) {
      offlineCache.saveNutrition(profile.id, dashboard.date, includePlanned, dashboard);
    }
  }, [dashboard, extraKj, includePlanned, profile.id]);

  const loadDay = useCallback(
    async (dateStr: string, kj = extraKj, mins = extraMin, incPlanned = includePlanned) => {
      const cached =
        kj === 0 ? offlineCache.readNutritionSync(profile.id, dateStr, incPlanned)?.dashboard || null : null;
      if (cached) {
        setDashboard((prev) => (prev && prev.date === dateStr ? prev : cached));
        setLoading(false);
      } else {
        setLoading(true);
      }
      setError(null);
      try {
        const res = await apiClient.getNutritionDay(dateStr, kj, kj > 0 ? mins : 0, incPlanned);
        setDashboard(res.dashboard);
        setSelectedGoal(res.dashboard.budget.goal);
        setOptProtectQuality(res.dashboard.budget.dynamicDeficitProtectQuality !== false);
        setOptCustomDeficit(res.dashboard.budget.customDeficitKcal ?? null);
        if (kj === 0) {
          offlineCache.saveNutrition(profile.id, dateStr, incPlanned, res.dashboard);
        }
        try {
          window.localStorage?.setItem(goalCacheKey, res.dashboard.budget.goal);
        } catch {
          // ignore
        }
      } catch (e: any) {
        if (!cached) {
          setError(e.message);
        }
      } finally {
        setLoading(false);
      }
    },
    [extraKj, extraMin, includePlanned, profile.id, goalCacheKey]
  );

  useEffect(() => {
    const defaultIncludePlanned = selectedDate >= getTodayYmd();
    setIncludePlanned(defaultIncludePlanned);
    loadDay(selectedDate, extraKj, extraMin, defaultIncludePlanned);
    setAiAdvice('');
    setAiSavedMemories([]);
  }, [selectedDate, profile.weightKg, profile.ftp, profile.gender]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (refreshKey > 0) {
      loadDay(selectedDate, extraKj, extraMin, includePlanned);
    }
  }, [refreshKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleToggleIncludePlanned = () => {
    const next = !includePlanned;
    analytics.track('nutrition_planned_preview_toggle', { includePlanned: next });
    setIncludePlanned(next);
    void loadDay(selectedDate, extraKj, extraMin, next);
  };

  const handleGoalChange = async (goal: NutritionGoal) => {
    setError(null);
    setSelectedGoal(goal);
    try {
      window.localStorage?.setItem(goalCacheKey, goal);
    } catch {
      // ignore
    }
    analytics.track('nutrition_goal_change', { goal });
    try {
      const res = await apiClient.updateNutritionGoal({
        goal,
        customDeficitKcal: goal === 'fat_loss' ? optCustomDeficit : null,
        dynamicDeficitProtectQuality: optProtectQuality,
        date: selectedDate,
        extraKj,
        extraMin: effectiveExtraMin,
        includePlanned,
      });
      setDashboard(res.dashboard);
      setSelectedGoal(res.dashboard.budget.goal);
      setOptProtectQuality(res.dashboard.budget.dynamicDeficitProtectQuality !== false);
      setOptCustomDeficit(res.dashboard.budget.customDeficitKcal ?? null);
    } catch (e: any) {
      setError(e.message);
    }
  };

  const handleFatLossSettingChange = async (patch: {
    dynamicDeficitProtectQuality?: boolean;
    customDeficitKcal?: number | null;
  }) => {
    setError(null);
    const nextProtect =
      patch.dynamicDeficitProtectQuality !== undefined
        ? patch.dynamicDeficitProtectQuality
        : optProtectQuality;
    const nextCustom =
      patch.customDeficitKcal !== undefined
        ? patch.customDeficitKcal
        : optCustomDeficit;
    setOptProtectQuality(nextProtect);
    setOptCustomDeficit(nextCustom);
    analytics.track('nutrition_fatloss_setting_change', {
      dynamicProtect: nextProtect,
      customDeficit: nextCustom ?? -350,
    });
    try {
      const res = await apiClient.updateNutritionGoal({
        goal: 'fat_loss',
        customDeficitKcal: nextCustom,
        dynamicDeficitProtectQuality: nextProtect,
        date: selectedDate,
        extraKj,
        extraMin: effectiveExtraMin,
        includePlanned,
      });
      setDashboard(res.dashboard);
      setOptProtectQuality(res.dashboard.budget.dynamicDeficitProtectQuality !== false);
      setOptCustomDeficit(res.dashboard.budget.customDeficitKcal ?? null);
    } catch (e: any) {
      setError(e.message);
    }
  };

  const handleLogMeal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mealText.trim()) return;
    setLoggingMeal(true);
    setError(null);
    try {
      const rawLen = mealText.trim().length;
      const res = await apiClient.logNutritionMeal({
        date: selectedDate,
        slot,
        rawText: mealText.trim(),
        extraKj,
        extraMin: effectiveExtraMin,
        includePlanned,
      });
      analytics.track('nutrition_meal_log', {
        slot,
        charLen: rawLen,
        totalKcal: res.meal.totalKcal,
        itemCount: res.meal.items.length,
        customMatched: res.meal.items.filter((i) => i.source === 'custom').length,
        ok: true,
      });
      setDashboard(res.dashboard);
      setMealText('');
    } catch (err: any) {
      analytics.track('nutrition_meal_log', { slot, ok: false });
      setError(err.message);
    } finally {
      setLoggingMeal(false);
    }
  };

  const handleDeleteMeal = async (mealId: string) => {
    analytics.track('nutrition_meal_delete', { date: selectedDate });
    try {
      const res = await apiClient.deleteNutritionMeal({
        date: selectedDate,
        mealId,
        extraKj,
        extraMin: effectiveExtraMin,
        includePlanned,
      });
      setDashboard(res.dashboard);
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleToggleMicronutrient = async (key: MicronutrientKey) => {
    if (togglingMicroKey) return;
    analytics.track('nutrition_micronutrient_toggle', { key, date: selectedDate });
    setTogglingMicroKey(key);
    setError(null);
    try {
      const res = await apiClient.toggleNutritionMicronutrient({
        date: selectedDate,
        key,
        extraKj,
        extraMin: effectiveExtraMin,
        includePlanned,
      });
      setDashboard(res.dashboard);
      if (res.coachBrain) onBrainUpdated?.(res.coachBrain);
    } catch (err: any) {
      setError(err?.message || pick('微量元素打卡失败', 'Failed to update micronutrient log'));
    } finally {
      setTogglingMicroKey(null);
    }
  };

  const handleToggleDailyReminder = async (key: MicronutrientKey, currentlyEnabled: boolean) => {
    if (togglingReminderKey) return;
    setTogglingReminderKey(key);
    setError(null);
    try {
      const factKey = getReminderFactKey(key);
      if (currentlyEnabled) {
        const res = await apiClient.deleteCoachBrainItem({ kind: 'fact', keyOrId: factKey });
        if (res.coachBrain) onBrainUpdated?.(res.coachBrain);
        analytics.track('nutrition_micronutrient_reminder_toggle', { key, enabled: false });
      } else {
        const meta = getMicroReminderMeta(key);
        const res = await apiClient.addCoachBrainItem(meta.promptZh, 'diet_micronutrient');
        if (res.coachBrain) onBrainUpdated?.(res.coachBrain);
        analytics.track('nutrition_micronutrient_reminder_toggle', { key, enabled: true });
      }
      await loadDay(selectedDate, extraKj, effectiveExtraMin, includePlanned);
    } catch (err: any) {
      setError(err?.message || pick('更新补剂提醒失败', 'Failed to update supplement reminder'));
    } finally {
      setTogglingReminderKey(null);
    }
  };

  const handleCopyYesterdayMicronutrients = async () => {
    if (copyingYesterdayMicro) return;
    analytics.track('nutrition_micronutrient_copy_yesterday', { date: selectedDate });
    setCopyingYesterdayMicro(true);
    setError(null);
    try {
      const res = await apiClient.copyYesterdayMicronutrients({
        date: selectedDate,
        extraKj,
        extraMin: effectiveExtraMin,
        includePlanned,
      });
      setDashboard(res.dashboard);
    } catch (err: any) {
      setError(err?.message || pick('复刻昨日补剂失败', 'Failed to copy yesterday’s stack'));
    } finally {
      setCopyingYesterdayMicro(false);
    }
  };

  const resetFoodForm = () => {
    setEditingFoodId(null);
    setFoodName('');
    setFoodUnit(isEn ? 'serving' : '份');
    setFoodKcal('');
    setFoodCarb('');
    setFoodProtein('');
    setFoodFat('');
    setFoodLinkedMicros([]);
  };

  const handlePrefillFood = (preset: Omit<CustomFoodItem, 'id' | 'updatedAt'>) => {
    analytics.track('nutrition_custom_food_preset', { presetName: preset.name });
    setEditingFoodId(null);
    setFoodName(preset.name);
    setFoodUnit(preset.unit);
    setFoodKcal(String(preset.kcal));
    setFoodCarb(String(preset.carbG));
    setFoodProtein(String(preset.proteinG));
    setFoodFat(String(preset.fatG));
    setFoodLinkedMicros((preset.linkedMicronutrients || []).map((m) => m.key));
  };

  const handleStartEditFood = (item: CustomFoodItem) => {
    setEditingFoodId(item.id);
    setFoodName(item.name);
    setFoodUnit(item.unit);
    setFoodKcal(String(item.kcal));
    setFoodCarb(String(item.carbG));
    setFoodProtein(String(item.proteinG));
    setFoodFat(String(item.fatG));
    setFoodLinkedMicros((item.linkedMicronutrients || []).map((m) => m.key));
    setShowCustomFoods(true);
  };

  const handleSaveCustomFood = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!foodName.trim()) return;
    setSavingFood(true);
    setError(null);
    try {
      const res = await apiClient.saveCustomFood({
        id: editingFoodId || undefined,
        name: foodName.trim(),
        unit: foodUnit.trim() || (isEn ? 'serving' : '份'),
        kcal: Number(foodKcal) || 0,
        carbG: Number(foodCarb) || 0,
        proteinG: Number(foodProtein) || 0,
        fatG: Number(foodFat) || 0,
        linkedMicronutrients: foodLinkedMicros.map((k) => ({ key: k })),
      });
      analytics.track('nutrition_custom_food_save', {
        isEdit: Boolean(editingFoodId),
        kcal: Number(foodKcal) || 0,
      });
      setDashboard((prev) => (prev ? { ...prev, customFoods: res.customFoods } : prev));
      resetFoodForm();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSavingFood(false);
    }
  };

  const handleDeleteCustomFood = async (foodId: string) => {
    analytics.track('nutrition_custom_food_delete');
    try {
      const res = await apiClient.deleteCustomFood(foodId);
      setDashboard((prev) => (prev ? { ...prev, customFoods: res.customFoods } : prev));
      if (editingFoodId === foodId) resetFoodForm();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleQuickSaveMealItem = async (item: FoodItemEstimate, mealId: string) => {
    const payload = buildCustomFoodPayloadFromItem(item);
    const key = `${mealId}:${normalizeFoodNameKey(payload.name)}`;
    if (quickSavingFoodKey) return;
    setQuickSavingFoodKey(key);
    setError(null);
    try {
      const res = await apiClient.saveCustomFood(payload);
      analytics.track('nutrition_custom_food_quick_save', {
        surface: 'nutrition_meal_log',
        kcal: payload.kcal,
        unit: payload.unit,
      });
      setDashboard((prev) => (prev ? { ...prev, customFoods: res.customFoods } : prev));
    } catch (err: any) {
      setError(err?.message || pick('加入食物库失败', 'Failed to save to Food Library'));
    } finally {
      setQuickSavingFoodKey(null);
    }
  };

  const handleAskAi = async (customQ?: string, triggerSource = 'nutrition_ai_btn') => {
    if (!isPro) {
      analytics.track('nutrition_ai_advice', { isQuickQuestion: Boolean(customQ), isPro: false, ok: false });
      onOpenPro(triggerSource);
      return;
    }
    const q = (customQ ?? aiQuestion).trim();
    setAskingAi(true);
    setError(null);
    try {
      const res = await apiClient.getNutritionAiAdvice({
        date: selectedDate,
        question: q || undefined,
        extraKj,
        extraMin: effectiveExtraMin,
        includePlanned,
      });
      analytics.track('nutrition_ai_advice', { isQuickQuestion: Boolean(customQ), isPro: true, ok: true });
      setAiAdvice(res.advice);
      setAiSavedMemories(res.memorySavedSummaries || []);
      setDashboard(res.dashboard);
      if (Array.isArray(res.customFuelPantry)) {
        writeFuelPantry(res.customFuelPantry);
        onPantrySynced?.(res.customFuelPantry);
      }
      if (res.coachBrain) {
        onBrainUpdated?.(res.coachBrain);
      }
      if (!customQ) setAiQuestion('');
    } catch (err: any) {
      analytics.track('nutrition_ai_advice', { isQuickQuestion: Boolean(customQ), isPro: true, ok: false });
      if (/Pro/i.test(err.message)) {
        onOpenPro('nutrition_ai_btn');
      } else {
        setError(err.message);
      }
    } finally {
      setAskingAi(false);
    }
  };

  const handleAddNutrPref = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = nutrPrefDraft.trim();
    if (!clean || savingNutrPref) return;
    setSavingNutrPref(true);
    setError(null);
    try {
      await apiClient.addCoachBrainItem(clean, 'diet_micronutrient');
      analytics.track('nutrition_preference_add', { charLen: clean.length });
      setNutrPrefDraft('');
      setAddingNutrPref(false);
      await loadDay(selectedDate, extraKj, extraMin, includePlanned);
    } catch (err: any) {
      setError(err?.message || pick('保存饮食偏好失败', 'Failed to save dietary preference'));
    } finally {
      setSavingNutrPref(false);
    }
  };

  const handleDeleteNutrPref = async (key: string) => {
    try {
      await apiClient.deleteCoachBrainItem({ kind: 'fact', keyOrId: key });
      analytics.track('nutrition_preference_delete', { key });
      setDashboard((prev) =>
        prev
          ? {
              ...prev,
              nutritionPreferences: (prev.nutritionPreferences || []).filter((p) => p.key !== key),
            }
          : prev
      );
    } catch (err: any) {
      setError(err?.message || pick('删除饮食偏好失败', 'Failed to remove dietary preference'));
    }
  };

  const appendChip = (chip: string, source: 'custom' | 'preset' = 'preset') => {
    analytics.track('nutrition_quick_chip_click', { source, slot });
    const sep = isEn ? ', ' : '、';
    setMealText((prev) => (prev.trim() ? `${prev.trim()}${sep}${chip}` : chip));
  };

  const customFoods = dashboard?.customFoods || [];
  const defaultQuickChips = useMemo(() => {
    const customNames = new Set(customFoods.map((f) => f.name.trim().toLowerCase()));
    return quickFoodChips.filter((chip) => {
      const lower = chip.toLowerCase();
      return !Array.from(customNames).some((cn) => lower.includes(cn));
    });
  }, [customFoods, quickFoodChips]);

  const budget = dashboard?.budget;
  const consumed = dashboard?.consumed;
  const remaining = dashboard?.remaining;

  return (
    <div className="space-y-6">
      {/* Compact Top Control Bar: Goal Segmented Switcher + Date Nav */}
      <section className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="segmented-track inline-grid grid-cols-3 p-[3px] rounded-[10px] gap-0.5">
          {GOAL_META.map((g) => {
            const active = selectedGoal === g.id;
            return (
              <button
                key={g.id}
                type="button"
                onClick={() => handleGoalChange(g.id)}
                className={`px-3.5 py-1.5 rounded-[8px] text-xs transition-all flex items-center justify-center gap-1.5 ${
                  active ? 'segmented-btn-active' : 'text-[#71717A] hover:text-[#18181B]'
                }`}
              >
                <span>
                  {isEn
                    ? NUTRITION_GOAL_LABELS_I18N[g.id].en
                    : g.id === 'fat_loss'
                      ? '科学减脂'
                      : g.id === 'maintain'
                        ? '维持平衡'
                        : '备赛充碳'}
                </span>
                <span className={`hidden md:inline text-[10px] num-tabular ${active ? 'text-[#71717A]' : 'text-[#A1A1AA]'}`}>
                  {isEn ? g.shortDeltaEn : g.shortDeltaZh}
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center justify-between sm:justify-end gap-2">
          <div className="inline-flex items-center gap-1 bg-white rounded-[9px] px-1.5 h-8.5">
            <button
              type="button"
              onClick={() => {
                analytics.track('nutrition_date_change', { via: 'prev' });
                setSelectedDate((d) => shiftDate(d, -1));
              }}
              aria-label={pick('前一天', 'Previous day')}
              className="w-7 h-7 rounded-md hover:bg-[#F5F5F2] text-xs text-[#71717A] hover:text-[#18181B]"
            >
              ‹
            </button>
            <input
              type="date"
              value={selectedDate}
              onChange={(e) => {
                if (e.target.value) {
                  analytics.track('nutrition_date_change', { via: 'picker', date: e.target.value });
                  setSelectedDate(e.target.value);
                }
              }}
              className="px-1.5 h-7 bg-transparent text-xs text-[#18181B] num-tabular focus:outline-none"
            />
            <button
              type="button"
              onClick={() => {
                analytics.track('nutrition_date_change', { via: 'next' });
                setSelectedDate((d) => shiftDate(d, 1));
              }}
              aria-label={pick('后一天', 'Next day')}
              className="w-7 h-7 rounded-md hover:bg-[#F5F5F2] text-xs text-[#71717A] hover:text-[#18181B]"
            >
              ›
            </button>
          </div>
          {selectedDate !== getTodayYmd() && (
            <button
              type="button"
              onClick={() => {
                analytics.track('nutrition_date_change', { via: 'today' });
                setSelectedDate(getTodayYmd());
              }}
              className="btn-surface px-3 h-8.5 rounded-[9px] text-xs font-medium shrink-0"
            >
              {pick('今天', 'Today')}
            </button>
          )}
        </div>
      </section>

      {/* Periodized Fat-Loss Controls: Dynamic Quality-Day Protection Toggle + Optional Deficit Size */}
      {selectedGoal === 'fat_loss' && (
        <section className="rounded-2xl bg-white px-4 py-3 sm:px-5 sm:py-3.5 flex flex-col gap-2.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="inline-flex items-center gap-2.5 cursor-pointer select-none">
              <button
                type="button"
                role="switch"
                aria-checked={optProtectQuality}
                onClick={() =>
                  handleFatLossSettingChange({
                    dynamicDeficitProtectQuality: !optProtectQuality,
                  })
                }
                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                  optProtectQuality ? 'bg-[#18181B]' : 'bg-[#D4D4D8]'
                }`}
              >
                <span
                  className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                    optProtectQuality ? 'translate-x-[18px]' : 'translate-x-[3px]'
                  }`}
                />
              </button>
              <span className="text-xs font-medium text-[#18181B]">
                {pick('动态热量缺口调整（保证质量课）', 'Dynamic Deficit (Protect Quality Days)')}
              </span>
            </label>

            <div className="flex items-center gap-1.5 flex-wrap text-[11px]">
              <span className="text-[#8A8A93]">{pick('缺口幅度', 'Deficit')}</span>
              {[
                { val: null, labelZh: '标准 -350', labelEn: 'Std -350' },
                { val: -250, labelZh: '-250', labelEn: '-250' },
                { val: -450, labelZh: '-450', labelEn: '-450' },
                { val: -550, labelZh: '-550', labelEn: '-550' },
              ].map((opt) => {
                const active = optCustomDeficit === opt.val;
                return (
                  <button
                    key={String(opt.val)}
                    type="button"
                    onClick={() => handleFatLossSettingChange({ customDeficitKcal: opt.val })}
                    className={`px-2.5 py-1 rounded-lg num-tabular transition-colors ${
                      active ? 'chip-selected' : 'chip-selectable'
                    }`}
                  >
                    {isEn ? opt.labelEn : opt.labelZh}
                  </button>
                );
              })}
            </div>
          </div>

          <p className="text-[11px] text-[#71717A] leading-relaxed">
            {optProtectQuality
              ? pick(
                  '已开启：休息与轻松 Z1/Z2 日执行缺口，自动切换「低碳 + 高蛋白 + 稳激素脂肪」；阈值 / VO2 质量课日自动切 0 缺口并拉高碳水、下调脂肪，护住瓦数与吸收。',
                  'On: Rest & easy Z1/Z2 days run the deficit with low carbs, higher protein & healthy fats; Threshold/VO2 quality days switch to 0 deficit with high carbs & leaner fat to fuel watts.'
                )
              : pick(
                  '已关闭：将严格按你选定的固定热量缺口执行所有训练日（包括质量课日），三大营养素仍会随课程强度调整。',
                  'Off: Your selected fixed calorie deficit applies across every day (including quality sessions), while C/P/F ratios still adapt to workout intensity.'
                )}
          </p>
        </section>
      )}

      {/* 7-Day Eat-Train Payoff & Coach Emotional Affirmation Card */}
      {dashboard?.weeklyPayoff && dashboard.weeklyPayoff.activeRecordDays7d >= 1 && (() => {
        const p = dashboard.weeklyPayoff;
        const affirm = isEn ? p.coachAffirmationEn : p.coachAffirmationZh;
        if (!affirm) return null;
        return (
          <section className="rounded-2xl bg-white px-4 py-3.5 sm:px-5 space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 flex-wrap">
                <span
                  className={`px-2 py-0.5 rounded-md text-[11px] font-semibold num-tabular ${
                    p.unlocked5d
                      ? 'bg-[#EEFDF3] text-[#15803D]'
                      : 'bg-[#F4F4F0] text-[#52525B]'
                  }`}
                >
                  {p.unlocked5d
                    ? pick('✓ 本周已记满 5 天', '✓ 5 Days Logged')
                    : pick(`本周记录 ${p.activeRecordDays7d}/5 天`, `${p.activeRecordDays7d}/5 days logged`)}
                </span>
                <span className="font-medium text-[#18181B] num-tabular">
                  {isEn ? p.headlineEn : p.headlineZh}
                </span>
              </div>
              <div className="inline-flex items-center gap-1" aria-hidden="true">
                {[1, 2, 3, 4, 5].map((step) => (
                  <span
                    key={step}
                    className={`w-1.5 h-1.5 rounded-full ${
                      step <= p.activeRecordDays7d
                        ? p.unlocked5d
                          ? 'bg-[#15803D]'
                          : 'bg-[#18181B]'
                        : 'bg-[#E4E4E7]'
                    }`}
                  />
                ))}
              </div>
            </div>
            <p className="text-xs text-[#52525B] leading-relaxed">{affirm}</p>
          </section>
        );
      })()}

      {/* Recent Ride Days Quick Chips */}
      {recentRideDates.length > 0 && (
        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar text-xs">
          {recentRideDates.map((r) => (
            <button
              key={r.date}
              type="button"
              onClick={() => {
                analytics.track('nutrition_date_change', { via: 'ride_chip', date: r.date, kj: r.kj });
                setSelectedDate(r.date);
              }}
              className={`px-3 py-1 rounded-lg shrink-0 num-tabular ${
                selectedDate === r.date ? 'chip-selected' : 'chip-selectable'
              }`}
            >
              {r.date.slice(5)} · {r.kj} kJ
            </button>
          ))}
        </div>
      )}

      {error && (
        <div className="px-4 py-3 rounded-[14px] bg-[#FEF2F0] text-xs text-[#B42318]">{error}</div>
      )}

      {loading && !dashboard ? (
        <div className="skeleton-surface grid grid-cols-1 lg:grid-cols-12 gap-6" aria-busy="true" inert aria-hidden="true">
          <div className="lg:col-span-7 bg-white rounded-[20px] p-6 sm:p-8 space-y-5">
            <div className="skeleton-block h-10 w-44" />
            <div className="grid grid-cols-3 gap-3">
              <div className="skeleton-block h-16 rounded-2xl" />
              <div className="skeleton-block h-16 rounded-2xl" />
              <div className="skeleton-block h-16 rounded-2xl" />
            </div>
            <div className="skeleton-block h-24 w-full rounded-2xl" />
          </div>
          <div className="lg:col-span-5 bg-white rounded-[20px] p-6 space-y-4">
            <div className="skeleton-block h-6 w-32" />
            <div className="skeleton-block h-36 w-full rounded-2xl" />
          </div>
        </div>
      ) : budget && consumed && remaining && dashboard ? (
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left Primary Column: Borderless Calorie HUD + 3-Col Macros + Instant Meal Logger */}
          <div className="lg:col-span-7 bg-white rounded-[20px] p-6 sm:p-8 space-y-6">
            {/* Calorie Balance HUD */}
            <div className="flex items-start justify-between gap-4 pb-5 border-b border-[#F2F2EE]">
              <div>
                <div className="flex items-center gap-2 text-xs text-[#A1A1AA]">
                  <span>
                    {remaining.kcal >= 0
                      ? pick('剩余可摄入', 'Remaining Today')
                      : pick('超出预算', 'Over Target')}
                  </span>
                  <span>·</span>
                  <span>{formatDayTypeLabel(budget, locale)}</span>
                </div>
                <div className="mt-2 flex items-baseline gap-1.5">
                  <span
                    className={`text-3xl sm:text-4xl font-bold num-tabular tracking-tight ${
                      remaining.kcal < 0 ? 'text-[#D94E1F]' : 'text-[#18181B]'
                    }`}
                  >
                    {remaining.kcal >= 0 ? remaining.kcal.toLocaleString() : `+${Math.abs(remaining.kcal).toLocaleString()}`}
                  </span>
                  <span className="text-xs text-[#A1A1AA] num-tabular">kcal</span>
                </div>
                <div className="mt-2 text-xs text-[#A1A1AA] num-tabular">
                  {pick('日常', 'Base')} {budget.nonTrainingMidKcal} +{' '}
                  {dashboard.dayActivities.length > 0
                    ? pick('已骑', 'Ridden')
                    : includePlanned
                      ? pick('今日课表', 'Planned')
                      : pick('已骑', 'Ridden')}{' '}
                  {budget.trainingKj} kJ
                  {budget.deltaKcal !== 0 ? ` ${budget.deltaKcal < 0 ? '−' : '+'} ${Math.abs(budget.deltaKcal)}` : ''} ={' '}
                  {pick('目标', 'Target')}{' '}
                  <strong className="text-[#52525B] font-medium">{budget.targetKcal}</strong>
                </div>
                {budget.goal === 'fat_loss' && (budget.deficitExplanation || budget.macroStrategyEn) && (
                  <p className="mt-1.5 text-[11px] text-[#71717A] leading-relaxed">
                    {isEn ? budget.macroStrategyEn : budget.deficitExplanation}
                  </p>
                )}
              </div>

              <div className="text-right text-xs space-y-2 num-tabular shrink-0">
                <div className="text-[#71717A]">
                  {pick('已吃', 'Logged')}{' '}
                  <strong className="text-[#18181B] text-sm">{consumed.kcal.toLocaleString()}</strong>
                  <span className="text-[#A1A1AA]"> / {budget.targetKcal.toLocaleString()}</span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    analytics.track('nutrition_extra_ride_toggle', { open: !showExtraRide });
                    setShowExtraRide((v) => !v);
                  }}
                  className="text-xs text-[#71717A] hover:text-[#18181B] transition-colors"
                >
                  {showExtraRide
                    ? pick('收起预估', 'Hide estimate')
                    : pick('+ 预估骑行 kJ', '+ Est. ride kJ')}
                </button>
              </div>
            </div>

            {showExtraRide && (
              <div className="p-3.5 rounded-2xl bg-[#F7F7F5] flex flex-wrap items-center gap-3 text-xs">
                <label className="flex items-center gap-1.5 text-[#71717A]">
                  {pick('做功', 'Work')}
                  <input
                    type="number"
                    min={0}
                    max={6000}
                    step={50}
                    value={extraKj}
                    onChange={(e) => setExtraKj(Math.max(0, Number(e.target.value) || 0))}
                    className="w-20 px-2.5 py-1.5 rounded-lg bg-white text-[#18181B] num-tabular focus:outline-none focus:ring-1 focus:ring-[#18181B]/25"
                  />
                  kJ
                </label>
                <label className="flex items-center gap-1.5 text-[#71717A]">
                  {pick('时长', 'Dur')}
                  <input
                    type="number"
                    min={15}
                    max={600}
                    step={15}
                    value={extraMin}
                    onChange={(e) => setExtraMin(Math.max(15, Number(e.target.value) || 60))}
                    className="w-16 px-2.5 py-1.5 rounded-lg bg-white text-[#18181B] num-tabular focus:outline-none focus:ring-1 focus:ring-[#18181B]/25"
                  />
                  m
                </label>
                <button
                  type="button"
                  onClick={() => {
                    analytics.track('nutrition_extra_ride_recalc', { extraKj, extraMin });
                    void loadDay(selectedDate, extraKj, extraMin, includePlanned);
                  }}
                  className="btn-primary px-3.5 py-1.5 rounded-lg font-medium"
                >
                  {pick('重算', 'Recalc')}
                </button>
              </div>
            )}

            {dashboard.dayActivities.length === 0 && dashboard.plannedRideEstimate && (
              <div className="px-3.5 py-2.5 rounded-2xl bg-[#F7F7F5] flex items-center justify-between gap-3 text-xs">
                <span className="text-[#52525B] min-w-0 truncate">
                  {dashboard.plannedRideEstimate.included
                    ? dashboard.plannedRideEstimate.isQuality
                      ? pick(
                          `已按质量课「${dashboard.plannedRideEstimate.title}」（+${dashboard.plannedRideEstimate.kj} kJ）自动配高碳低脂预算`,
                          `Aligned to quality session "${dashboard.plannedRideEstimate.title}" (+${dashboard.plannedRideEstimate.kj} kJ · high-carb, lower-fat)`
                        )
                      : pick(
                          `已按课表「${dashboard.plannedRideEstimate.title}」（+${dashboard.plannedRideEstimate.kj} kJ）配比碳/蛋/脂`,
                          `Aligned to planned "${dashboard.plannedRideEstimate.title}" (+${dashboard.plannedRideEstimate.kj} kJ)`
                        )
                    : pick(
                        `已切回休息日基准（跳过「${dashboard.plannedRideEstimate.title}」约 ${dashboard.plannedRideEstimate.kj} kJ）`,
                        `Using rest-day baseline (excluding "${dashboard.plannedRideEstimate.title}" ~${dashboard.plannedRideEstimate.kj} kJ)`
                      )}
                </span>
                <button
                  type="button"
                  onClick={handleToggleIncludePlanned}
                  className="text-[11px] font-medium text-[#D94E1F] hover:opacity-80 shrink-0"
                >
                  {dashboard.plannedRideEstimate.included
                    ? pick('按休息日看', 'Rest baseline')
                    : pick('按课表算', 'Use planned')}
                </button>
              </div>
            )}

            {dashboard.dayActivities.length > 0 && (
              <div className="space-y-1 text-xs text-[#71717A] num-tabular">
                {dashboard.dayActivities.map((a) => (
                  <div key={a.id} className="flex items-center justify-between gap-2 min-w-0">
                    <span className="truncate min-w-0">{a.name}</span>
                    <span className="shrink-0 whitespace-nowrap">
                      {formatDuration(a.movingSec, locale)} ·{' '}
                      <strong className="text-[#18181B] font-medium">{a.workKj} kJ</strong>
                    </span>
                  </div>
                ))}
              </div>
            )}

            {/* Borderless 3-Column Macro Telemetry Strip */}
            <div className="grid grid-cols-3 gap-2 sm:gap-3">
              {(() => {
                const safeWeight = Math.max(40, profile.weightKg || 60);
                return [
                  {
                    key: 'carbs',
                    label: pick('碳水', 'Carbs'),
                    eaten: consumed.carbG,
                    target: budget.carbTargetG,
                    rem: remaining.carbG,
                    perKg: budget.carbGPerKg ?? Math.round((budget.carbTargetG / safeWeight) * 10) / 10,
                    barColor: 'bg-[#D94E1F]',
                  },
                  {
                    key: 'protein',
                    label: pick('蛋白质', 'Protein'),
                    eaten: consumed.proteinG,
                    target: budget.proteinTargetG,
                    rem: remaining.proteinG,
                    perKg: budget.proteinGPerKg ?? Math.round((budget.proteinTargetG / safeWeight) * 10) / 10,
                    barColor: 'bg-[#52555E]',
                  },
                  {
                    key: 'fat',
                    label: pick('脂肪', 'Fat'),
                    eaten: consumed.fatG,
                    target: budget.fatTargetG,
                    rem: remaining.fatG,
                    perKg: budget.fatGPerKg ?? Math.round((budget.fatTargetG / safeWeight) * 10) / 10,
                    barColor: 'bg-[#B8B8B2]',
                  },
                ];
              })().map((m) => {
                const pct = Math.min(100, Math.round((m.eaten / Math.max(1, m.target)) * 100));
                return (
                  <div key={m.key} className="p-2.5 sm:p-3.5 rounded-2xl bg-[#F7F7F5] space-y-1.5 sm:space-y-2 min-w-0">
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-0.5 sm:gap-1 text-xs">
                      <span className="font-medium text-[#18181B] whitespace-nowrap">{m.label}</span>
                      <span className="text-[10.5px] sm:text-[11px] text-[#A1A1AA] num-tabular whitespace-nowrap">
                        {m.rem >= 0
                          ? pick(`余 ${m.rem}g`, `${m.rem}g left`)
                          : pick(`超 ${Math.abs(m.rem)}g`, `${Math.abs(m.rem)}g over`)}
                      </span>
                    </div>
                    <div className="h-1 rounded-full bg-[#E5E5E0] overflow-hidden">
                      <div className={`h-full rounded-full transition-all ${m.barColor}`} style={{ width: `${pct}%` }} />
                    </div>
                    <div className="flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-0.5 sm:gap-1 text-[11px] sm:text-xs num-tabular text-[#71717A]">
                      <span className="whitespace-nowrap">
                        <strong className="text-[#18181B]">{m.eaten}</strong> / {m.target}g
                      </span>
                      <span className="text-[10.5px] text-[#A1A1AA] whitespace-nowrap">{m.perKg.toFixed(1)} g/kg</span>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* 6-Item Cycling Micronutrient & Supplement 1-Tap Strip (Zero Forms!) */}
            {(() => {
              const loggedList = dashboard.micronutrients || [];
              const loggedByKey = new Map(loggedList.map((e) => [e.key, e]));
              const yestKeys = dashboard.yesterdayMicronutrientKeys || [];
              const canCopyYesterday =
                yestKeys.length > 0 && yestKeys.some((k) => !loggedByKey.has(k));
              const activeReminderSet = new Set<MicronutrientKey>(
                dashboard.activeReminderKeys || []
              );
              for (const k of Object.keys(coachBrain?.facts || {})) {
                if (k.startsWith('diet.reminder_')) {
                  activeReminderSet.add(k.slice('diet.reminder_'.length) as MicronutrientKey);
                }
              }
              const pendingReminderMap = new Map(
                (selectedDate === getTodayYmd()
                  ? buildPendingSupplementReminders({
                      coachBrain,
                      nutritionToday: dashboard,
                      activities,
                      todayYmd: selectedDate,
                    })
                  : []
                ).map((item) => [item.key, item])
              );
              const activeRoutineCount = ROUTINE_REMINDER_KEYS.filter((k) =>
                activeReminderSet.has(k)
              ).length;
              const actualRideMin = Math.round(
                (dashboard.dayActivities || []).reduce((s, a) => s + (a.movingSec || 0), 0) / 60
              );
              const actualRideKj = Math.round(
                (dashboard.dayActivities || []).reduce((s, a) => s + (a.workKj || 0), 0)
              );
              const plannedRideMin = dashboard.plannedRideEstimate?.included
                ? Math.round(dashboard.plannedRideEstimate.durationMin || 0)
                : 0;
              const plannedRideKj = dashboard.plannedRideEstimate?.included
                ? Math.round(dashboard.plannedRideEstimate.kj || 0)
                : 0;
              const dayRideMin = actualRideMin + plannedRideMin + Math.round(effectiveExtraMin || 0);
              const dayRideKj = actualRideKj + plannedRideKj + Math.round(extraKj || 0);
              const prioritizeSodium =
                (dayRideMin >= 55 || dayRideKj >= 500) && !loggedByKey.has('sodium');
              const hasStrengthDay = Boolean(dashboard.todayStrengthName);
              const isStrengthPriority = (key: MicronutrientKey) =>
                hasStrengthDay && (key === 'creatine' || key === 'magnesium') && !loggedByKey.has(key);
              const orderedMicroPills = [...MICRONUTRIENT_PILLS].sort((a, b) => {
                const rank = (k: MicronutrientKey) => {
                  if (prioritizeSodium && k === 'sodium') return 0;
                  if (isStrengthPriority(k)) return k === 'creatine' ? 1 : 2;
                  return 3;
                };
                return rank(a.key) - rank(b.key);
              });
              const sodiumSceneTag =
                dayRideMin >= 55 && dayRideKj >= 500
                  ? `${dayRideMin}m · ${dayRideKj}kJ`
                  : dayRideMin >= 55
                    ? `${dayRideMin}m`
                    : `${dayRideKj}kJ`;
              return (
                <div className="pt-4 border-t border-[#F2F2EE] space-y-2.5">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-[#18181B]">
                        {pick('骑行微量元素', 'Cycling Micronutrients')}
                      </span>
                      <span className="text-[11px] text-[#A1A1AA] num-tabular">
                        {loggedList.length}/6
                      </span>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <button
                        type="button"
                        onClick={() => setShowMicroReminderConfig((v) => !v)}
                        className={`text-[11px] font-medium transition-colors ${
                          showMicroReminderConfig || activeRoutineCount > 0
                            ? 'text-[#D94E1F] hover:opacity-80'
                            : 'text-[#71717A] hover:text-[#18181B]'
                        }`}
                      >
                        {showMicroReminderConfig
                          ? pick('收起提醒', 'Done')
                          : activeRoutineCount > 0
                            ? pick(`每日提醒 · ${activeRoutineCount}`, `Reminders · ${activeRoutineCount}`)
                            : pick('每日提醒', 'Reminders')}
                      </button>
                      {canCopyYesterday && (
                        <button
                          type="button"
                          disabled={copyingYesterdayMicro}
                          onClick={handleCopyYesterdayMicronutrients}
                          className="text-[11px] font-medium text-[#71717A] hover:text-[#18181B] transition-colors disabled:opacity-45"
                        >
                          {copyingYesterdayMicro
                            ? pick('复刻中…', 'Copying…')
                            : pick('复刻昨日补剂', 'Copy yesterday')}
                        </button>
                      )}
                    </div>
                  </div>

                  {showMicroReminderConfig && (
                    <div className="rounded-xl bg-[#F7F7F5] px-3 py-2.5">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {ROUTINE_REMINDER_KEYS.map((rKey) => {
                          const meta = getMicroReminderMeta(rKey);
                          const enabled = activeReminderSet.has(rKey);
                          const busy = togglingReminderKey === rKey;
                          return (
                            <button
                              key={rKey}
                              type="button"
                              disabled={Boolean(togglingReminderKey)}
                              onClick={() => void handleToggleDailyReminder(rKey, enabled)}
                              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors disabled:opacity-50 ${
                                enabled
                                  ? 'bg-[#18181B] text-white'
                                  : 'bg-white text-[#52525B] hover:text-[#18181B]'
                              }`}
                            >
                              <span>{busy ? '…' : enabled ? '✓' : '+'}</span>
                              <span>{isEn ? meta.labelEn : meta.labelZh}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <div className="flex items-center gap-1.5 flex-wrap">
                    {orderedMicroPills.map((pill) => {
                      const logged = loggedByKey.get(pill.key);
                      const pendingNudge = !logged ? pendingReminderMap.get(pill.key) : undefined;
                      const isSodiumScene = pill.key === 'sodium' && prioritizeSodium;
                      const isStrengthScene = isStrengthPriority(pill.key);
                      const isScenePriority = isSodiumScene || isStrengthScene;
                      const isIronMealInferred =
                        pill.key === 'iron' && !logged && Boolean(dashboard.inferredIronFromMeals);
                      const busy = togglingMicroKey === pill.key;
                      return (
                        <button
                          key={pill.key}
                          type="button"
                          disabled={busy}
                          title={
                            pendingNudge
                              ? `${isEn ? pendingNudge.reasonEn : pendingNudge.reasonZh} · ${isEn ? pill.tipEn : pill.tipZh}`
                              : isEn
                                ? pill.tipEn
                                : pill.tipZh
                          }
                          onClick={() => handleToggleMicronutrient(pill.key)}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs transition-colors disabled:opacity-50 ${
                            logged
                              ? 'chip-selected'
                              : isIronMealInferred
                                ? 'bg-[#EEFDF3] text-[#15803D] hover:bg-[#DCFCE7]'
                                : isScenePriority
                                  ? 'bg-[#FFF8F5] text-[#18181B] ring-1 ring-[#F3DFD6] hover:bg-[#FCEEE7]'
                                  : 'chip-selectable'
                          }`}
                        >
                          {logged ? (
                            <span className="text-[10.5px] leading-none">✓</span>
                          ) : isIronMealInferred ? (
                            <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E]" />
                          ) : isScenePriority || pendingNudge ? (
                            <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F]" />
                          ) : null}
                          <span>{isEn ? pill.labelEn : pill.labelZh}</span>
                          <span
                            className={`text-[10.5px] num-tabular ${
                              logged
                                ? 'text-[#52525B]'
                                : isIronMealInferred
                                  ? 'text-[#15803D]/80'
                                  : isScenePriority
                                    ? 'text-[#D94E1F] font-medium'
                                    : 'text-[#A1A1AA]'
                            }`}
                          >
                            {logged
                              ? logged.amountText
                              : isIronMealInferred
                                ? pick('餐食已含', 'in meals')
                                : isSodiumScene
                                  ? sodiumSceneTag
                                  : isStrengthScene
                                    ? pick('力量日', 'Strength')
                                    : isEn
                                      ? pill.defaultAmtEn
                                      : pill.defaultAmtZh}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {dashboard.micronutrientHint && !isEn && (
                    <p className="text-[11px] text-[#71717A] leading-relaxed">
                      {dashboard.micronutrientHint}
                    </p>
                  )}
                </div>
              );
            })()}

            {/* Instant Meal Logger */}
            <div className="pt-5 border-t border-[#F2F2EE] space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                  {MEAL_SLOT_IDS.map((id) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => {
                        if (slot !== id) analytics.track('nutrition_slot_switch', { slot: id });
                        setSlot(id);
                      }}
                      className={`px-3 py-1 rounded-lg text-xs shrink-0 ${
                        slot === id ? 'chip-selected' : 'chip-selectable'
                      }`}
                    >
                      {slotShort[id]}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={() => {
                    analytics.track('nutrition_custom_food_panel_toggle', {
                      open: !showCustomFoods,
                      count: customFoods.length,
                    });
                    setShowCustomFoods((v) => !v);
                  }}
                  className="text-xs text-[#71717A] hover:text-[#18181B] shrink-0 num-tabular"
                >
                  {pick(`食物表 (${customFoods.length})`, `Foods (${customFoods.length})`)}
                </button>
              </div>

              {/* Expandable Custom Food Table */}
              {showCustomFoods && (
                <div className="p-4 rounded-2xl bg-[#F7F7F5] space-y-3">
                  <div className="flex items-center justify-between gap-2 flex-wrap text-xs">
                    <span className="font-medium text-[#18181B]">{pick('自定义食物', 'Custom Foods')}</span>
                    <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                      {customFoodPresets.map((p) => (
                        <button
                          key={p.name}
                          type="button"
                          onClick={() => handlePrefillFood(p)}
                          className="px-2 py-0.5 rounded-md bg-white hover:bg-[#EAEAE4] text-[11px] text-[#71717A] shrink-0"
                        >
                          +{p.name}
                        </button>
                      ))}
                    </div>
                  </div>

                  <form onSubmit={handleSaveCustomFood} className="grid grid-cols-2 sm:grid-cols-7 gap-2 items-end text-xs">
                    <input
                      type="text"
                      required
                      value={foodName}
                      onChange={(e) => setFoodName(e.target.value)}
                      placeholder={pick('名称（如迈胜胶）', 'Name (e.g. Maurten Gel)')}
                      className="col-span-2 px-3 py-2 rounded-lg bg-white text-[#18181B] focus:outline-none focus:ring-1 focus:ring-[#18181B]/25"
                    />
                    <input
                      type="text"
                      value={foodUnit}
                      onChange={(e) => setFoodUnit(e.target.value)}
                      placeholder={pick('单位(条/碗)', 'Unit (gel/bowl)')}
                      className="px-2.5 py-2 rounded-lg bg-white text-[#18181B] focus:outline-none focus:ring-1 focus:ring-[#18181B]/25"
                    />
                    <input
                      type="number"
                      min={0}
                      max={3000}
                      required
                      value={foodKcal}
                      onChange={(e) => setFoodKcal(e.target.value)}
                      placeholder="kcal *"
                      className="px-2.5 py-2 rounded-lg bg-white text-[#18181B] num-tabular focus:outline-none focus:ring-1 focus:ring-[#18181B]/25"
                    />
                    <input
                      type="number"
                      min={0}
                      max={500}
                      step="0.5"
                      value={foodCarb}
                      onChange={(e) => setFoodCarb(e.target.value)}
                      placeholder={pick('碳水 g', 'Carbs g')}
                      className="px-2.5 py-2 rounded-lg bg-white text-[#18181B] num-tabular focus:outline-none focus:ring-1 focus:ring-[#18181B]/25"
                    />
                    <div className="flex gap-1">
                      <input
                        type="number"
                        min={0}
                        max={200}
                        step="0.5"
                        value={foodProtein}
                        onChange={(e) => setFoodProtein(e.target.value)}
                        placeholder={pick('蛋g', 'P (g)')}
                        className="w-1/2 px-1.5 py-2 rounded-lg bg-white text-[#18181B] num-tabular focus:outline-none focus:ring-1 focus:ring-[#18181B]/25"
                      />
                      <input
                        type="number"
                        min={0}
                        max={200}
                        step="0.5"
                        value={foodFat}
                        onChange={(e) => setFoodFat(e.target.value)}
                        placeholder={pick('脂g', 'F (g)')}
                        className="w-1/2 px-1.5 py-2 rounded-lg bg-white text-[#18181B] num-tabular focus:outline-none focus:ring-1 focus:ring-[#18181B]/25"
                      />
                    </div>
                    <div className="flex gap-1">
                      <button
                        type="submit"
                        disabled={savingFood || !foodName.trim()}
                        className="btn-primary flex-1 py-2 px-2.5 rounded-lg font-medium disabled:opacity-40"
                      >
                        {editingFoodId ? pick('更新', 'Update') : pick('保存', 'Save')}
                      </button>
                      {editingFoodId && (
                        <button
                          type="button"
                          onClick={resetFoodForm}
                          aria-label={pick('取消编辑', 'Cancel edit')}
                          className="btn-surface px-2 py-2 rounded-lg"
                        >
                          ×
                        </button>
                      )}
                    </div>
                  </form>

                  <div className="flex items-center gap-1.5 flex-wrap text-[11px]">
                    <span className="text-[#71717A] shrink-0">
                      {pick('关联微量元素：', 'Link micronutrients:')}
                    </span>
                    {MICRONUTRIENT_PILLS.map((pill) => {
                      const active = foodLinkedMicros.includes(pill.key);
                      return (
                        <button
                          key={pill.key}
                          type="button"
                          onClick={() =>
                            setFoodLinkedMicros((prev) =>
                              prev.includes(pill.key)
                                ? prev.filter((k) => k !== pill.key)
                                : [...prev, pill.key]
                            )
                          }
                          className={`px-2 py-0.5 rounded-md transition-colors ${
                            active
                              ? 'bg-[#18181B] text-white font-medium'
                              : 'bg-white text-[#71717A] hover:text-[#18181B]'
                          }`}
                        >
                          {active ? '✓ ' : '+ '}
                          {isEn ? pill.labelEn : pill.labelZh}
                        </button>
                      );
                    })}
                  </div>

                  {customFoods.length > 0 && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {customFoods.map((f) => (
                        <div
                          key={f.id}
                          className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-white text-xs"
                        >
                          <div className="min-w-0 truncate num-tabular">
                            <strong className="text-[#18181B]">{f.name}</strong>
                            <span className="text-[#A1A1AA] text-[11px]"> /{f.unit} · {f.kcal}kcal</span>
                            {f.linkedMicronutrients && f.linkedMicronutrients.length > 0 && (
                              <span className="ml-1.5 text-[10.5px] text-[#15803D] font-medium">
                                · {pick('绑', '+')}
                                {f.linkedMicronutrients
                                  .map((lm) =>
                                    isEn
                                      ? getMicroReminderMeta(lm.key).labelEn
                                      : getMicroReminderMeta(lm.key).labelZh
                                  )
                                  .join('/')}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-2 shrink-0 text-[11px]">
                            <button
                              type="button"
                              onClick={() => appendChip(formatCustomFoodChip(f, isEn), 'custom')}
                              className="font-medium text-[#18181B] hover:text-[#D94E1F]"
                            >
                              {pick('+记', '+Add')}
                            </button>
                            <button type="button" onClick={() => handleStartEditFood(f)} className="text-[#71717A]">
                              {pick('改', 'Edit')}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteCustomFood(f.id)}
                              className="text-[#A1A1AA] hover:text-[#D94E1F]"
                            >
                              {pick('删', 'Del')}
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Single-Row Meal Input + Quick Tap Chips */}
              <form onSubmit={handleLogMeal} className="space-y-3">
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={mealText}
                    onChange={(e) => setMealText(e.target.value)}
                    placeholder={pick(
                      `记录${slotFull[slot]}：如 1碗米饭、150g鸡胸肉…`,
                      `Log ${slotFull[slot].toLowerCase()}: e.g. 1 bowl rice, 150g chicken…`
                    )}
                    className="field flex-1 min-w-0 h-10 px-4 rounded-[10px] text-sm"
                  />
                  <button
                    type="submit"
                    disabled={loggingMeal || !mealText.trim()}
                    className="btn-primary h-10 px-5 rounded-[10px] text-xs font-medium shrink-0 disabled:opacity-45"
                  >
                    {loggingMeal ? pick('记录中…', 'Logging…') : pick('记录', 'Log')}
                  </button>
                </div>

                <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar text-xs">
                  {customFoods.map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => appendChip(formatCustomFoodChip(f, isEn), 'custom')}
                      className="chip-selectable px-3 py-1 rounded-lg text-[#18181B] font-medium num-tabular shrink-0"
                    >
                      + {formatCustomFoodChip(f, isEn)}
                    </button>
                  ))}
                  {defaultQuickChips.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => appendChip(c, 'preset')}
                      className="chip-selectable px-3 py-1 rounded-lg shrink-0"
                    >
                      + {c}
                    </button>
                  ))}
                </div>
              </form>
            </div>

            {/* Logged Meals List */}
            {dashboard.meals.length > 0 && (
              <div className="divide-y divide-[#F2F2EE] pt-2 border-t border-[#F2F2EE]">
                {dashboard.meals.map((m) => (
                  <div key={m.id} className="py-3.5 space-y-1.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-[11px] font-medium text-[#A1A1AA]">{slotFull[m.slot]}</span>
                          <span className="text-sm font-medium text-[#18181B]">{m.rawText}</span>
                        </div>
                        {m.aiNote && <div className="text-xs text-[#71717A] mt-0.5">{m.aiNote}</div>}
                      </div>

                      <div className="flex items-center gap-2.5 text-xs num-tabular shrink-0">
                        <span className="font-semibold text-[#18181B]">{m.totalKcal} kcal</span>
                        <span className="hidden sm:inline text-[#A1A1AA]">
                          {isEn
                            ? `C ${m.carbG} · P ${m.proteinG} · F ${m.fatG}`
                            : `碳${m.carbG} · 蛋${m.proteinG} · 脂${m.fatG}`}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleDeleteMeal(m.id)}
                          aria-label={pick('删除此条记录', 'Delete meal log')}
                          className="text-[#A1A1AA] hover:text-[#D94E1F]"
                        >
                          {pick('删', 'Del')}
                        </button>
                      </div>
                    </div>

                    {m.items.length > 0 && (
                      <div className="flex items-center gap-1.5 flex-wrap text-[11px] text-[#71717A] num-tabular">
                        {m.items.map((it, idx) => {
                          const payload = buildCustomFoodPayloadFromItem(it);
                          const nameKey = normalizeFoodNameKey(payload.name);
                          const alreadySaved =
                            it.source === 'custom' ||
                            customFoods.some((f) => normalizeFoodNameKey(f.name) === nameKey);
                          const busy = quickSavingFoodKey === `${m.id}:${nameKey}`;
                          return (
                            <span
                              key={idx}
                              className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-[#F7F7F5]"
                            >
                              <span>
                                {it.name}({it.portion}) {it.kcal}
                              </span>
                              {alreadySaved ? (
                                <span
                                  className="text-[#15803D] font-medium"
                                  title={pick('已在自定义食物库中', 'Already in your Food Library')}
                                >
                                  {pick('✓ 已入库', '✓ Saved')}
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  disabled={Boolean(quickSavingFoodKey)}
                                  onClick={() => void handleQuickSaveMealItem(it, m.id)}
                                  className="text-[#D94E1F] hover:opacity-80 font-medium transition-opacity disabled:opacity-50"
                                  title={pick(
                                    `存入食物库（${payload.name} / ${payload.unit} · ${payload.kcal} kcal）`,
                                    `Save to Food Library (${payload.name} / ${payload.unit} · ${payload.kcal} kcal)`
                                  )}
                                >
                                  {busy ? '…' : pick('+ 存食物库', '+ Save')}
                                </button>
                              )}
                            </span>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {/* Quiet Ride Fuelling / Post-Ride Recovery Line */}
            {(budget.trainingKj > 0 || showExtraRide) && (
              <div className="pt-4 border-t border-[#F2F2EE] text-xs text-[#71717A] leading-relaxed">
                <strong className="text-[#18181B] font-medium">
                  {dashboard.dayActivities.length > 0
                    ? pick('骑后恢复：', 'Post-ride Recovery: ')
                    : pick('骑行补碳：', 'On-bike Fueling: ')}
                </strong>
                {formatRideFuelTip(budget, dashboard.dayActivities.length > 0, isEn)}
              </div>
            )}
          </div>

          {/* Right Secondary Column: Gap-Filler + AI Dietitian + Race Carb Table */}
          <div className="lg:col-span-5 space-y-6">
            {/* 1. Reverse Gram Gap-Filler */}
            <div className="bg-white rounded-[20px] p-6 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-[#18181B]">
                  {pick('缺口克重凑餐', 'Macro Gap Filler')}
                </h3>
                <button
                  type="button"
                  disabled={loadingGapFill}
                  onClick={() => void handleLoadGapFill(false)}
                  className="btn-surface h-8.5 px-3.5 rounded-[9px] text-xs font-medium shrink-0 disabled:opacity-50"
                >
                  {loadingGapFill
                    ? pick('计算中…', 'Calculating…')
                    : gapFill
                      ? pick('重新凑餐', 'Refresh')
                      : pick('一键凑餐', 'Fill Gaps')}
                </button>
              </div>

              {gapFill && (
                <div className="space-y-3 pt-1">
                  <div className="text-xs text-[#52525B] bg-[#F7F7F5] rounded-xl px-3.5 py-2.5 num-tabular">
                    {isEn && hasCjk(gapFill.headline)
                      ? `Remaining today: ~${gapFill.remaining.kcal} kcal (Carbs ${gapFill.remaining.carbG}g · Protein ${gapFill.remaining.proteinG}g · Fat ${gapFill.remaining.fatG}g)`
                      : gapFill.headline}
                  </div>
                  {gapFill.options.map((opt, idx) => (
                    <div
                      key={idx}
                      className="p-3.5 rounded-2xl bg-[#F7F7F5] space-y-2 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <span className="font-semibold text-[#18181B]">
                          {formatGapOptionTitle(opt, idx, isEn)}
                        </span>
                        <span className="text-[11px] text-[#71717A] num-tabular">
                          {isEn
                            ? `${opt.totalKcal} kcal · C ${opt.totalCarbG}g · P ${opt.totalProteinG}g`
                            : `${opt.totalKcal}kcal · 碳${opt.totalCarbG}g · 蛋${opt.totalProteinG}g`}
                        </span>
                      </div>
                      <div className="divide-y divide-[#ECECE7]">
                        {opt.items.map((it, j) => (
                          <div
                            key={j}
                            className="flex items-center justify-between gap-2 py-1.5 num-tabular"
                          >
                            <span className="text-[#18181B]">
                              {formatGapItemName(it.name, isEn)}
                              <span className="text-[#D94E1F] font-medium ml-1.5">
                                {formatGapPortion(it.portionLabel, isEn)}
                              </span>
                            </span>
                            <span className="text-[11px] text-[#71717A]">{it.kcal} kcal</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* 2. AI Flexible Nutrition Coach */}
            <div className="bg-white rounded-[20px] p-6 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-baseline gap-2">
                  <h2 className="text-sm font-semibold text-[#18181B]">
                    {pick('随餐营养顾问', 'Nutrition Coach')}
                  </h2>
                  <span className="text-[11px] text-[#A1A1AA]">Pro</span>
                </div>
                <button
                  type="button"
                  disabled={askingAi}
                  onClick={() => handleAskAi()}
                  className={`${isPro ? 'btn-surface' : 'btn-primary'} h-8.5 px-3.5 rounded-[9px] text-xs font-medium shrink-0 disabled:opacity-50`}
                >
                  {askingAi
                    ? pick('分析中…', 'Analyzing…')
                    : isPro
                      ? pick('点评今日饮食', 'Review Today')
                      : pick('Pro 解锁', 'Unlock Pro')}
                </button>
              </div>

              {/* Saved Dietary Preferences / Intolerances / Goals (Synced with Global Coach Brain) */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {(dashboard.nutritionPreferences || []).map((pref) => {
                    const label = isEn ? pref.summaryEn : pref.summaryZh;
                    return (
                      <span
                        key={pref.key}
                        title={label}
                        className="inline-flex items-center gap-1 max-w-full px-2.5 py-1 rounded-lg bg-[#F7F7F5] text-[11px] text-[#52525B]"
                      >
                        <span className="truncate max-w-[210px]">{label}</span>
                        <button
                          type="button"
                          onClick={() => handleDeleteNutrPref(pref.key)}
                          aria-label={pick('移除该饮食偏好', 'Remove preference')}
                          className="text-[#A1A1AA] hover:text-[#D94E1F] leading-none shrink-0 ml-0.5"
                        >
                          ×
                        </button>
                      </span>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => setAddingNutrPref((v) => !v)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-dashed border-[#D4D4D8] text-[11px] text-[#71717A] hover:text-[#18181B] hover:border-[#A1A1AA] transition-colors"
                  >
                    {addingNutrPref ? pick('取消', 'Cancel') : pick('+ 饮食偏好', '+ Diet pref')}
                  </button>
                </div>

                {addingNutrPref && (
                  <form onSubmit={handleAddNutrPref} className="flex gap-2">
                    <input
                      type="text"
                      value={nutrPrefDraft}
                      onChange={(e) => setNutrPrefDraft(e.target.value)}
                      placeholder={pick(
                        '如：乳糖不耐受 / 不吃海鲜 / 吃胶易胃胀 / 目标 62kg',
                        'e.g. Lactose-free / No shellfish / Gels upset stomach / Goal 62kg'
                      )}
                      className="field flex-1 min-w-0 h-8.5 px-3 rounded-[9px] text-xs"
                      autoFocus
                    />
                    <button
                      type="submit"
                      disabled={savingNutrPref || !nutrPrefDraft.trim()}
                      className="btn-primary h-8.5 px-3.5 rounded-[9px] text-xs font-medium shrink-0 disabled:opacity-45"
                    >
                      {savingNutrPref ? pick('保存中…', 'Saving…') : pick('记住', 'Save')}
                    </button>
                  </form>
                )}
              </div>

              {aiAdvice && (
                <div className="p-4 rounded-2xl bg-[#F7F7F5] space-y-2.5">
                  <div className="text-[13px] text-[#3F3F46] leading-relaxed whitespace-pre-line">
                    {aiAdvice}
                  </div>
                  {aiSavedMemories.length > 0 && (
                    <div className="pt-2 border-t border-[#EAEAE5] text-[11px] text-[#15803D] leading-snug">
                      {pick('✓ 已记住你的饮食偏好：', '✓ Saved to your nutrition profile: ')}
                      {aiSavedMemories.join(' · ')}
                    </div>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-1.5">
                {buildPersonalizedNutritionQuestions(dashboard, isEn).map((q) => (
                  <button
                    key={q}
                    type="button"
                    disabled={askingAi}
                    onClick={() => handleAskAi(q)}
                    className="chip-selectable px-3 py-1.5 rounded-lg text-xs text-left leading-snug"
                  >
                    {q}
                  </button>
                ))}
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleAskAi(undefined, 'nutrition_ai_form');
                }}
                className="flex gap-2"
              >
                <input
                  type="text"
                  value={aiQuestion}
                  onChange={(e) => setAiQuestion(e.target.value)}
                  placeholder={
                    isPro
                      ? pick('如：我乳糖不耐受/常点外卖，今晚吃啥？', 'e.g. Lactose-free takeout dinner ideas tonight?')
                      : pick('输入忌口或外卖场景做精细化饮食调整（Pro）', 'Tailor meals to your diet preferences & lifestyle (Pro)')
                  }
                  className="field flex-1 min-w-0 h-9 px-3.5 rounded-[10px] text-xs"
                />
                <button
                  type="submit"
                  disabled={askingAi}
                  className="btn-surface h-9 px-4 rounded-[10px] text-xs font-medium shrink-0 disabled:opacity-50"
                >
                  {isPro ? pick('咨询', 'Ask') : pick('解锁', 'Unlock')}
                </button>
              </form>
            </div>

            {/* 3. Race-Week 3-Day Carb & Gel Calculator */}
            <div className="bg-white rounded-[20px] p-6 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-[#18181B]">
                  {pick('赛前 3 天充碳 & 补胶表', '3-Day Carb Loading & Gel Plan')}
                </h3>
                <button
                  type="button"
                  disabled={loadingRaceCarb}
                  onClick={() => {
                    setShowRaceCarb(true);
                    handleLoadRaceCarb(raceDurMin, gelCarbG);
                  }}
                  className="btn-surface h-8.5 px-3.5 rounded-[9px] text-xs font-medium shrink-0"
                >
                  {loadingRaceCarb
                    ? pick('计算中…', 'Calculating…')
                    : raceCarbPlan
                      ? pick('刷新', 'Refresh')
                      : pick('生成克重表', 'Generate')}
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2.5 text-xs">
                <label className="flex items-center justify-between gap-1.5 px-3.5 h-9 rounded-[10px] bg-[#F5F5F2]">
                  <span className="text-[#71717A]">{pick('完赛(分)', 'Est. Time (min)')}</span>
                  <input
                    type="number"
                    min={30}
                    max={480}
                    step={15}
                    value={raceDurMin}
                    onChange={(e) => setRaceDurMin(Number(e.target.value) || 90)}
                    className="w-14 text-right bg-transparent font-semibold text-[#18181B] num-tabular focus:outline-none"
                  />
                </label>
                <label className="flex items-center justify-between gap-1.5 px-3.5 h-9 rounded-[10px] bg-[#F5F5F2]">
                  <span className="text-[#71717A]">{pick('单胶碳(g)', 'Gel Carbs (g)')}</span>
                  <input
                    type="number"
                    min={20}
                    max={50}
                    step={5}
                    value={gelCarbG}
                    onChange={(e) => setGelCarbG(Number(e.target.value) || 30)}
                    className="w-12 text-right bg-transparent font-semibold text-[#18181B] num-tabular focus:outline-none"
                  />
                </label>
              </div>

              {showRaceCarb && raceCarbPlan && (
                <div className="space-y-3 text-xs pt-2 border-t border-[#F2F2EE]">
                  <div className="divide-y divide-[#F2F2EE]">
                    {raceCarbPlan.days.map((d, idx) => {
                      const localized = formatRaceCarbDay(d, isEn);
                      return (
                        <div key={idx} className="py-2.5 space-y-0.5">
                          <div className="flex items-center justify-between gap-2 num-tabular">
                            <span className="font-semibold text-[#18181B]">{localized.label}</span>
                            <span className="text-[#52525B] font-medium">
                              {isEn
                                ? `Carbs ${d.carbG}g · Protein ${d.proteinG}g · Fat ${d.fatG}g`
                                : `碳 ${d.carbG}g · 蛋 ${d.proteinG}g · 脂 ${d.fatG}g`}
                            </span>
                          </div>
                          <div className="text-[11px] text-[#A1A1AA]">{localized.focus}</div>
                        </div>
                      );
                    })}
                  </div>

                  <div className="p-3.5 rounded-2xl bg-[#F7F7F5] space-y-1.5">
                    <div className="font-semibold text-[#18181B] num-tabular">
                      {pick(
                        `赛中带 ${raceCarbPlan.gelPlan.recommendedGels} 根胶（~${raceCarbPlan.gelPlan.carbPerHourG}g/h）`,
                        `Pack ${raceCarbPlan.gelPlan.recommendedGels} gel${
                          raceCarbPlan.gelPlan.recommendedGels === 1 ? '' : 's'
                        } (~${raceCarbPlan.gelPlan.carbPerHourG} g/hr)`
                      )}
                    </div>
                    <ul className="space-y-1 text-[11px] text-[#71717A]">
                      {raceCarbPlan.gelPlan.schedule.map((line, i) => (
                        <li key={i}>• {formatGelScheduleLine(line, isEn)}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}
            </div>
          </div>
        </section>
      ) : null}

      <GelPantryPlannerCard
        authenticated
        ftp={profile.ftp}
        weightKg={profile.weightKg}
        selectedDate={selectedDate}
        extraKj={extraKj}
        extraMin={effectiveExtraMin}
        includePlanned={includePlanned}
        serverPantry={serverPantry}
        initialTargetWorkout={initialTargetWorkout}
        calendarWorkouts={calendarWorkouts}
        focusNonce={focusGelPlannerNonce}
        onClearTargetWorkout={onClearTargetWorkout}
        onOpenCalendar={onOpenCalendar}
        onOpenLibrary={onOpenLibrary}
        onPantrySynced={onPantrySynced}
        onBrainUpdated={onBrainUpdated}
        onMealLogged={(nextDashboard) => setDashboard(nextDashboard)}
      />
    </div>
  );
}
