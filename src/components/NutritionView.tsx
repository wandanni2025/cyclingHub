import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiClient } from '../services/apiClient';
import { analytics } from '../services/analytics';
import { offlineCache } from '../services/offlineCache';
import { lazyWithRetry } from '../utils/lazyWithRetry';
import { DAY_TYPE_LABELS_I18N, NUTRITION_GOAL_LABELS_I18N, useI18n } from '../i18n';
import type {
  CoachBrainState,
  CustomDailySupplement,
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
  Workout,
} from '../types';
import { formatDuration } from '../types';
import type { CalendarFuelTarget } from './GelPantryPlannerCard';
import { DailySupplementCabinetCard } from './DailySupplementCabinetCard';
import {
  buildCustomFoodPayloadFromItem,
  normalizeFoodNameKey,
} from '../utils/customFoodFromMealItem';
import { writeFuelPantry } from '../utils/fuelPantryStorage';
import { BUILTIN_MICRONUTRIENT_KEY_SET, getSupplementDisplayMeta } from '../utils/dailySupplements';
import { useFuelPantry } from '../hooks/useFuelPantry';

const GelPantryPlannerCard = lazyWithRetry(() =>
  import('./GelPantryPlannerCard').then((m) => ({ default: m.GelPantryPlannerCard }))
);

export type NutritionSubtab = 'daily' | 'cabinet';

interface NutritionViewProps {
  profile: {
    id: string;
    ftp: number;
    weightKg: number;
    gender: 'M' | 'F';
    membership?: string;
  };
  coachBrain?: CoachBrainState;
  initialDate?: string;
  initialGoal?: NutritionGoal;
  initialCustomDeficit?: number | null;
  initialDynamicProtect?: boolean;
  serverPantry?: CustomFuelProduct[];
  serverDailySupplements?: CustomDailySupplement[];
  initialTargetWorkout?: Workout | null;
  calendarWorkouts?: CalendarFuelTarget[];
  focusGelPlannerNonce?: number;
  refreshKey?: number;
  onClearTargetWorkout?: () => void;
  onOpenCalendar?: () => void;
  onOpenLibrary?: () => void;
  onPantrySynced?: (items: CustomFuelProduct[]) => void;
  onDailySupplementsSynced?: (items: CustomDailySupplement[]) => void;
  onBrainUpdated?: (brain: CoachBrainState) => void;
  onOpenPro: (trigger?: string) => void;
}

const GOAL_META: Array<{ id: NutritionGoal; shortDeltaZh: string; shortDeltaEn: string }> = [
  { id: 'fat_loss', shortDeltaZh: '-350', shortDeltaEn: '-350' },
  { id: 'maintain', shortDeltaZh: '0', shortDeltaEn: '0' },
  { id: 'performance', shortDeltaZh: '+150', shortDeltaEn: '+150' },
];

const MEAL_SLOT_IDS: MealSlot[] = ['breakfast', 'lunch', 'dinner', 'ride_fuel', 'snack'];

const SLOT_SHORT_LABELS: Record<'zh' | 'en', Record<MealSlot, string>> = {
  zh: { breakfast: '早餐', lunch: '午餐', dinner: '晚餐', ride_fuel: '补给', snack: '加餐' },
  en: { breakfast: 'Breakfast', lunch: 'Lunch', dinner: 'Dinner', ride_fuel: 'Fuel', snack: 'Snack' },
};

const SLOT_FULL_LABELS: Record<'zh' | 'en', Record<MealSlot, string>> = {
  zh: { breakfast: '早餐', lunch: '午餐', dinner: '晚餐', ride_fuel: '骑行补给', snack: '加餐' },
  en: { breakfast: 'Breakfast', lunch: 'Lunch', dinner: 'Dinner', ride_fuel: 'On-bike Fuel', snack: 'Snack' },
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
  const totalKj = dayActivities.reduce((s, a) => s + (a.workKj || 0), 0);
  const totalRideMin = Math.round(dayActivities.reduce((s, a) => s + (a.movingSec || 0), 0) / 60);
  const hasQualityRide = dayActivities.some((a) => a.countsAsQuality);
  const qs: string[] = [];

  if (dayActivities.length > 0 && totalKj > 0) {
    qs.push(
      isEn
        ? hasQualityRide
          ? `Finished ${totalKj} kJ quality ride — best recovery meal now?`
          : `Rode ${totalKj} kJ today — how should I fuel my next meal?`
        : hasQualityRide
          ? `刚骑完 ${totalKj} kJ 质量课，下顿碳水和蛋白怎么配？`
          : `刚骑完 ${totalKj} kJ，下顿怎么吃既恢复又不囤脂？`
    );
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

  if (totalRideMin >= 55 && !hasSodium) {
    qs.push(
      isEn
        ? `Rode ${totalRideMin}m without logging sodium — how much electrolyte?`
        : `今天骑了 ${totalRideMin}m 没记补钠，水壶补多少电解质合适？`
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
        ? `Check my macros so far — what’s missing?`
        : `看下我今天已吃的碳蛋脂，哪里最需要补？`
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

function formatGapOptionTitle(opt: NutritionGapSuggestionOption, idx: number, isEn: boolean): string {
  if (!isEn || !hasCjk(opt.title)) return opt.title;
  const letter = String.fromCharCode(65 + idx);
  if (opt.tag === '自定义轻补') return `Option ${letter} · Light Snack (Saved Foods)`;
  if (opt.tag === '睡前轻补' || /睡前/.test(opt.title)) {
    return /补碳/.test(opt.title)
      ? `Option ${letter} · Light Pre-Sleep Carbs`
      : `Option ${letter} · Light Bedtime Protein`;
  }
  if (opt.tag === '自定义表优先' || /自定义/.test(opt.title)) return `Option ${letter} · From Your Saved Foods`;
  if (opt.tag === '精准克重' || /称重/.test(opt.title)) return `Option ${letter} · Calibrated Weighed Meal`;
  if (opt.tag === '低脂好消化' || /轻食快补/.test(opt.title)) return `Option ${letter} · Light Snack`;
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

export function NutritionView({
  profile,
  coachBrain,
  initialDate,
  initialGoal,
  initialCustomDeficit,
  initialDynamicProtect,
  serverPantry,
  serverDailySupplements,
  initialTargetWorkout,
  calendarWorkouts = [],
  focusGelPlannerNonce = 0,
  refreshKey = 0,
  onClearTargetWorkout,
  onOpenCalendar,
  onOpenLibrary,
  onPantrySynced,
  onDailySupplementsSynced,
  onBrainUpdated,
  onOpenPro,
}: NutritionViewProps) {
  const { locale, isEn, pick } = useI18n();
  const isPro = profile.membership === 'pro' || profile.membership === 'pro_race';
  const slotShort = SLOT_SHORT_LABELS[locale];
  const slotFull = SLOT_FULL_LABELS[locale];
  const customFoodPresets = isEn ? CUSTOM_FOOD_PRESETS_EN : CUSTOM_FOOD_PRESETS_ZH;
  const quickFoodChips = isEn ? QUICK_FOOD_CHIPS_EN : QUICK_FOOD_CHIPS_ZH;

  // Top-level two-view switch: Daily Fueling vs Supplement Cabinet
  const [subtab, setSubtab] = useState<NutritionSubtab>(() =>
    focusGelPlannerNonce > 0 ? 'cabinet' : 'daily'
  );
  const [dailyJumpTargetWorkout, setDailyJumpTargetWorkout] = useState<Workout | null>(null);
  const [dailyFocusNonce, setDailyFocusNonce] = useState(0);
  const lastFocusNonceRef = useRef(focusGelPlannerNonce);
  useEffect(() => {
    if (focusGelPlannerNonce > 0 && focusGelPlannerNonce !== lastFocusNonceRef.current) {
      lastFocusNonceRef.current = focusGelPlannerNonce;
      setSubtab('cabinet');
      if (typeof window !== 'undefined') {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    }
  }, [focusGelPlannerNonce]);

  const switchSubtab = useCallback((next: NutritionSubtab, trigger: string) => {
    setSubtab((prev) => {
      if (prev !== next) {
        analytics.track('nutrition_subtab_switch', { subtab: next, trigger });
      }
      return next;
    });
    if (next === 'cabinet' && typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, []);

  // Reactive on-bike fuel pantry count for top-tab badge
  const { pantry } = useFuelPantry({
    authenticated: true,
    serverPantry,
    locale,
    onServerSynced: onPantrySynced,
    onBrainSynced: onBrainUpdated,
  });
  const activeFuelCount = useMemo(() => pantry.filter((p) => p.inStock).length, [pantry]);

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

  // Daily supplements cabinet state
  const [savingSupplements, setSavingSupplements] = useState(false);
  const [togglingMicroKey, setTogglingMicroKey] = useState<string | null>(null);
  const [copyingYesterdayMicro, setCopyingYesterdayMicro] = useState(false);

  const dailySupplements = useMemo<CustomDailySupplement[]>(() => {
    if (Array.isArray(dashboard?.customDailySupplements)) {
      return dashboard.customDailySupplements;
    }
    if (Array.isArray(serverDailySupplements)) {
      return serverDailySupplements;
    }
    return [];
  }, [dashboard?.customDailySupplements, serverDailySupplements]);

  const activeDailySupplements = useMemo(
    () => dailySupplements.filter((s) => s.active),
    [dailySupplements]
  );

  const activeCabinetCount = activeFuelCount + activeDailySupplements.length;

  // Meal input
  const [slot, setSlot] = useState<MealSlot>('lunch');
  const [mealText, setMealText] = useState('');
  const [loggingMeal, setLoggingMeal] = useState(false);

  // Custom Food Modal / Bottom Sheet state
  const [showCustomFoodsModal, setShowCustomFoodsModal] = useState(false);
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
  const [presetFlash, setPresetFlash] = useState(false);
  const customFoodFormRef = useRef<HTMLFormElement>(null);
  const presetFlashTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (presetFlashTimerRef.current !== null) {
        window.clearTimeout(presetFlashTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!showCustomFoodsModal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowCustomFoodsModal(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showCustomFoodsModal]);

  // AI flexible coach (Pro) + dietary preferences
  const [aiQuestion, setAiQuestion] = useState('');
  const [aiAdvice, setAiAdvice] = useState('');
  const [aiSavedMemories, setAiSavedMemories] = useState<string[]>([]);
  const [askingAi, setAskingAi] = useState(false);
  const [addingNutrPref, setAddingNutrPref] = useState(false);
  const [nutrPrefDraft, setNutrPrefDraft] = useState('');
  const [savingNutrPref, setSavingNutrPref] = useState(false);

  // Reverse macro gap-filler
  const [gapFill, setGapFill] = useState<NutritionGapFillPlan | null>(null);
  const [loadingGapFill, setLoadingGapFill] = useState(false);
  const gapFillSyncKeyRef = useRef<string>('');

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
        analytics.track('nutrition_gap_fill', { ok: true, optionCount: res.plan.options.length });
      }
      gapFillSyncKeyRef.current = currentGapSyncKey;
      setGapFill(res.plan);
    } catch (err: any) {
      if (!silent) {
        analytics.track('nutrition_gap_fill', { ok: false });
        setError(err?.message || pick('倒推凑餐失败', 'Failed to generate meal gap suggestions'));
      }
    } finally {
      setLoadingGapFill(false);
    }
  }, [selectedDate, extraKj, effectiveExtraMin, includePlanned, currentGapSyncKey, pick]);

  useEffect(() => {
    if (!gapFill || !currentGapSyncKey || gapFillSyncKeyRef.current === currentGapSyncKey) return;
    void handleLoadGapFill(true);
  }, [gapFill, currentGapSyncKey, handleLoadGapFill]);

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

  const handleSaveDailySupplements = async (next: CustomDailySupplement[]) => {
    setSavingSupplements(true);
    setError(null);
    setDashboard((prev) => (prev ? { ...prev, customDailySupplements: next } : prev));
    try {
      const res = await apiClient.saveDailySupplements({
        items: next,
        date: selectedDate,
        extraKj,
        extraMin: effectiveExtraMin,
        includePlanned,
      });
      setDashboard(res.dashboard);
      onDailySupplementsSynced?.(res.customDailySupplements);
      if (res.coachBrain) onBrainUpdated?.(res.coachBrain);
    } catch (err: any) {
      setError(err?.message || pick('保存日常补剂柜失败', 'Failed to save daily supplements'));
      void loadDay(selectedDate, extraKj, effectiveExtraMin, includePlanned);
    } finally {
      setSavingSupplements(false);
    }
  };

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
      patch.customDeficitKcal !== undefined ? patch.customDeficitKcal : optCustomDeficit;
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

  const handleToggleDailySupplement = async (supp: CustomDailySupplement) => {
    if (togglingMicroKey) return;
    setTogglingMicroKey(supp.id);
    setError(null);
    try {
      const res = await apiClient.toggleNutritionMicronutrient({
        date: selectedDate,
        key: supp.id,
        label: supp.name,
        amountText: supp.dose,
        extraKj,
        extraMin: effectiveExtraMin,
        includePlanned,
      });
      analytics.track('nutrition_daily_supplement_toggle', {
        key: supp.id,
        added: Boolean(res.added),
        isCustom: !BUILTIN_MICRONUTRIENT_KEY_SET.has(supp.id),
        date: selectedDate,
      });
      setDashboard(res.dashboard);
      if (res.coachBrain) onBrainUpdated?.(res.coachBrain);
    } catch (err: any) {
      setError(err?.message || pick('补剂打卡失败', 'Failed to update supplement check-in'));
    } finally {
      setTogglingMicroKey(null);
    }
  };

  const handleCopyYesterdaySupplements = async () => {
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
    setPresetFlash(true);
    if (presetFlashTimerRef.current !== null) {
      window.clearTimeout(presetFlashTimerRef.current);
    }
    presetFlashTimerRef.current = window.setTimeout(() => {
      setPresetFlash(false);
      presetFlashTimerRef.current = null;
    }, 650);
    window.requestAnimationFrame(() => {
      customFoodFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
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
    setShowCustomFoodsModal(true);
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
  const pantryQuickChips = useMemo(() => {
    const customNames = new Set(customFoods.map((f) => f.name.trim().toLowerCase()));
    return pantry
      .filter((p) => p.inStock && p.name.trim() && !customNames.has(p.name.trim().toLowerCase()))
      .map((p) => {
        const unit =
          p.kind === 'drink_mix'
            ? isEn ? 'scoop' : '份'
            : isEn ? (p.kind === 'solid_bar' ? 'bar' : 'gel') : '根';
        return {
          id: p.id,
          text: isEn ? `1 ${unit} ${p.name.trim()}` : `1${unit}${p.name.trim()}`,
          carbG: p.carbG,
        };
      });
  }, [pantry, customFoods, isEn]);
  const defaultQuickChips = useMemo(() => {
    const customNames = new Set(customFoods.map((f) => f.name.trim().toLowerCase()));
    const hasPantryFuel = pantryQuickChips.length > 0;
    return quickFoodChips.filter((chip) => {
      const lower = chip.toLowerCase();
      // Generic gel / sports-drink presets are redundant once the rider's own pantry is shown
      if (hasPantryFuel && /能量胶|energy gel|运动饮料|sports drink/i.test(chip)) return false;
      return !Array.from(customNames).some((cn) => lower.includes(cn));
    });
  }, [customFoods, quickFoodChips, pantryQuickChips]);

  const budget = dashboard?.budget;
  const consumed = dashboard?.consumed;
  const remaining = dashboard?.remaining;
  const netDeficit7d = dashboard?.weeklyPayoff?.netDeficitBankedKcal7d ?? 0;

  return (
    <div className="space-y-4 sm:space-y-5">
      {/* Top-Level Segmented Navigation: Daily Fueling | Supplement Cabinet (+ Date Picker ONLY on Daily) */}
      <section className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div
          role="tablist"
          aria-label={pick('营养模块视图', 'Nutrition views')}
          className="segmented-track grid grid-cols-2 sm:inline-grid p-[3px] rounded-[11px] gap-0.5 w-full sm:w-auto"
        >
          <button
            type="button"
            role="tab"
            aria-selected={subtab === 'daily'}
            onClick={() => switchSubtab('daily', 'top_tab')}
            className={`h-9 sm:h-8.5 px-5 rounded-[8px] text-xs transition-all flex items-center justify-center ${
              subtab === 'daily' ? 'segmented-btn-active' : 'text-[#71717A] hover:text-[#18181B]'
            }`}
          >
            {pick('今日饮食', 'Daily Fueling')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subtab === 'cabinet'}
            onClick={() => switchSubtab('cabinet', 'top_tab')}
            className={`h-9 sm:h-8.5 px-5 rounded-[8px] text-xs transition-all flex items-center justify-center gap-1.5 num-tabular ${
              subtab === 'cabinet' ? 'segmented-btn-active' : 'text-[#71717A] hover:text-[#18181B]'
            }`}
          >
            <span>{pick('补剂柜', 'Cabinet')}</span>
            {activeCabinetCount > 0 ? (
              <span
                className={`px-1.5 py-0.5 rounded-full text-[10px] leading-none font-semibold ${
                  subtab === 'cabinet'
                    ? 'bg-[#FFF4F0] text-[#D94E1F]'
                    : 'bg-[#E4E4DF] text-[#52525B]'
                }`}
              >
                {activeCabinetCount}
              </span>
            ) : subtab !== 'cabinet' ? (
              <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] shrink-0" aria-hidden="true" />
            ) : null}
          </button>
        </div>

        {subtab === 'daily' && (
          <div className="flex items-center justify-between sm:justify-end gap-2">
            <div className="inline-flex items-center gap-0.5 bg-white rounded-[9px] px-1 h-8.5">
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
        )}
      </section>

      {error && (
        <div className="px-4 py-3 rounded-[14px] bg-[#FEF2F0] text-xs text-[#B42318]">{error}</div>
      )}

      {subtab === 'cabinet' ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          <div className="lg:col-span-7">
            <Suspense
              fallback={
                <div className="skeleton-surface bg-white rounded-[20px] p-6 space-y-3" aria-busy="true">
                  <div className="skeleton-block h-5 w-28" />
                  <div className="skeleton-block h-20 w-full rounded-xl" />
                </div>
              }
            >
              <GelPantryPlannerCard
                authenticated
                ftp={profile.ftp}
                weightKg={profile.weightKg}
                coachBrainUpdatedAt={coachBrain?.updatedAt}
                selectedDate={selectedDate}
                extraKj={extraKj}
                extraMin={effectiveExtraMin}
                includePlanned={includePlanned}
                serverPantry={serverPantry}
                initialTargetWorkout={dailyJumpTargetWorkout ?? initialTargetWorkout}
                calendarWorkouts={calendarWorkouts}
                focusNonce={focusGelPlannerNonce + dailyFocusNonce}
                onClearTargetWorkout={() => {
                  setDailyJumpTargetWorkout(null);
                  onClearTargetWorkout?.();
                }}
                onOpenCalendar={onOpenCalendar}
                onOpenLibrary={onOpenLibrary}
                onPantrySynced={onPantrySynced}
                onBrainUpdated={onBrainUpdated}
                onMealLogged={(nextDashboard) => setDashboard(nextDashboard)}
              />
            </Suspense>
          </div>
          <div className="lg:col-span-5">
            <DailySupplementCabinetCard
              authenticated
              supplements={dailySupplements}
              saving={savingSupplements}
              onSaveList={handleSaveDailySupplements}
            />
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          {/* Goal Switcher + Ultra-Compact Dynamic Deficit Row */}
          <div className="flex flex-col gap-2.5">
            <div className="segmented-track grid grid-cols-3 sm:inline-grid p-[3px] rounded-[10px] gap-0.5 w-full sm:w-auto sm:self-start">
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
                    <span
                      className={`hidden md:inline text-[10px] num-tabular ${
                        active ? 'text-[#71717A]' : 'text-[#A1A1AA]'
                      }`}
                    >
                      {isEn ? g.shortDeltaEn : g.shortDeltaZh}
                    </span>
                  </button>
                );
              })}
            </div>

            {selectedGoal === 'fat_loss' && (
              <div className="rounded-2xl bg-white px-4 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
                <label className="inline-flex items-center gap-2 cursor-pointer select-none">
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
                    {pick('动态缺口保护质量课', 'Protect quality days')}
                  </span>
                </label>

                <div className="flex items-center gap-1 flex-wrap text-[11px] num-tabular">
                  {[
                    { val: -250, label: '-250' },
                    { val: null, label: '-350' },
                    { val: -450, label: '-450' },
                    { val: -550, label: '-550' },
                  ].map((opt) => {
                    const active = optCustomDeficit === opt.val;
                    return (
                      <button
                        key={opt.label}
                        type="button"
                        onClick={() => handleFatLossSettingChange({ customDeficitKcal: opt.val })}
                        className={`px-2.5 py-1 rounded-lg transition-colors ${
                          active ? 'chip-selected' : 'chip-selectable'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {loading && !dashboard ? (
            <div className="skeleton-surface grid grid-cols-1 lg:grid-cols-12 gap-5" aria-busy="true" inert aria-hidden="true">
              <div className="lg:col-span-7 bg-white rounded-[20px] p-5 sm:p-7 space-y-5">
                <div className="skeleton-block h-10 w-44" />
                <div className="grid grid-cols-3 gap-2.5">
                  <div className="skeleton-block h-16 rounded-2xl" />
                  <div className="skeleton-block h-16 rounded-2xl" />
                  <div className="skeleton-block h-16 rounded-2xl" />
                </div>
                <div className="skeleton-block h-20 w-full rounded-2xl" />
              </div>
              <div className="lg:col-span-5 bg-white rounded-[20px] p-5 space-y-4">
                <div className="skeleton-block h-6 w-32" />
                <div className="skeleton-block h-28 w-full rounded-2xl" />
              </div>
            </div>
          ) : budget && consumed && remaining && dashboard ? (
            <section className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
              {/* Left Primary Column: Calorie HUD + Macros + Cabinet-Driven Supplements + 1-Line Meal Logger */}
              <div className="lg:col-span-7 bg-white rounded-[20px] p-5 sm:p-7 space-y-5">
                {/* Calorie Balance HUD */}
                <div className="space-y-3 pb-4 border-b border-[#F2F2EE]">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 text-xs text-[#A1A1AA] flex-wrap">
                        <span>
                          {remaining.kcal >= 0
                            ? pick('剩余可摄入', 'Remaining')
                            : pick('超出预算', 'Over')}
                        </span>
                        <span>·</span>
                        <span>{formatDayTypeLabel(budget, locale)}</span>
                      </div>
                      <div className="mt-1.5 flex items-baseline gap-1.5">
                        <span
                          className={`font-display text-4xl sm:text-[42px] font-bold num-tabular tracking-tight leading-none ${
                            remaining.kcal < 0 ? 'text-[#D94E1F]' : 'text-[#18181B]'
                          }`}
                        >
                          {remaining.kcal >= 0
                            ? remaining.kcal.toLocaleString()
                            : `+${Math.abs(remaining.kcal).toLocaleString()}`}
                        </span>
                        <span className="text-xs text-[#A1A1AA] num-tabular">kcal</span>
                      </div>
                      <div className="mt-2 text-xs text-[#A1A1AA] num-tabular">
                        {pick('日常', 'Base')} {budget.nonTrainingMidKcal} +{' '}
                        {dashboard.dayActivities.length > 0
                          ? pick('已骑', 'Ride')
                          : includePlanned
                            ? pick('课表', 'Plan')
                            : pick('已骑', 'Ride')}{' '}
                        {budget.trainingKj}
                        {budget.deltaKcal !== 0
                          ? ` ${budget.deltaKcal < 0 ? '−' : '+'} ${Math.abs(budget.deltaKcal)}`
                          : ''}{' '}
                        = <strong className="text-[#52525B] font-medium">{budget.targetKcal}</strong>
                      </div>
                    </div>

                    <div className="text-right text-xs space-y-2 num-tabular shrink-0">
                      {netDeficit7d < 0 && (
                        <div className="inline-flex items-center px-2.5 py-1 rounded-lg bg-[#F7F7F5] text-[11px] font-medium text-[#18181B] num-tabular whitespace-nowrap">
                          {pick(
                            `近 7 天累计缺口 −${Math.abs(netDeficit7d).toLocaleString()} kcal`,
                            `7d deficit −${Math.abs(netDeficit7d).toLocaleString()} kcal`
                          )}
                        </div>
                      )}
                      <div className="text-[#71717A]">
                        {pick('已吃', 'Logged')}{' '}
                        <strong className="text-[#18181B] text-sm">
                          {consumed.kcal.toLocaleString()}
                        </strong>
                        <span className="text-[#A1A1AA]"> / {budget.targetKcal.toLocaleString()}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          analytics.track('nutrition_extra_ride_toggle', { open: !showExtraRide });
                          setShowExtraRide((v) => !v);
                        }}
                        className="text-[11px] text-[#71717A] hover:text-[#18181B] transition-colors"
                      >
                        {showExtraRide
                          ? pick('收起预估', 'Hide kJ')
                          : pick('+ 预估 kJ', '+ Est. kJ')}
                      </button>
                    </div>
                  </div>

                  {showExtraRide && (
                    <div className="p-3 rounded-2xl bg-[#F7F7F5] flex flex-wrap items-center gap-2.5 text-xs">
                      <label className="flex items-center gap-1.5 text-[#71717A]">
                        {pick('做功', 'Work')}
                        <input
                          type="number"
                          min={0}
                          max={6000}
                          step={50}
                          value={extraKj}
                          onChange={(e) => setExtraKj(Math.max(0, Number(e.target.value) || 0))}
                          className="w-20 h-8.5 px-2.5 rounded-lg bg-white text-[#18181B] num-tabular focus:outline-none focus:ring-1 focus:ring-[#18181B]/25"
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
                          className="w-16 h-8.5 px-2.5 rounded-lg bg-white text-[#18181B] num-tabular focus:outline-none focus:ring-1 focus:ring-[#18181B]/25"
                        />
                        m
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          analytics.track('nutrition_extra_ride_recalc', { extraKj, extraMin });
                          void loadDay(selectedDate, extraKj, extraMin, includePlanned);
                        }}
                        className="btn-primary h-8.5 px-3.5 rounded-lg font-medium"
                      >
                        {pick('重算', 'Recalc')}
                      </button>
                    </div>
                  )}

                  {dashboard.dayActivities.length === 0 && dashboard.plannedRideEstimate && (
                    <div className="px-3 py-2 rounded-xl bg-[#F7F7F5] flex items-center justify-between gap-2 text-xs">
                      <span className="text-[#52525B] min-w-0 truncate num-tabular">
                        {dashboard.plannedRideEstimate.title} · {dashboard.plannedRideEstimate.kj} kJ
                      </span>
                      <div className="flex items-center gap-3 shrink-0">
                        <button
                          type="button"
                          onClick={handleToggleIncludePlanned}
                          className="text-[11px] font-medium text-[#71717A] hover:text-[#18181B] transition-colors shrink-0"
                        >
                          {dashboard.plannedRideEstimate.included
                            ? pick('按休息日', 'Rest day')
                            : pick('按课表算', 'Use plan')}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const titleNorm = dashboard.plannedRideEstimate!.title.trim().toLowerCase();
                            const matched =
                              calendarWorkouts.find((c) => c.date === selectedDate) ||
                              calendarWorkouts.find(
                                (c) => (c.workout.name || '').trim().toLowerCase() === titleNorm
                              );
                            setDailyJumpTargetWorkout(matched?.workout || null);
                            setDailyFocusNonce((n) => n + 1);
                            switchSubtab('cabinet', 'daily_planned_ride_fuel_link');
                          }}
                          className="text-[11px] font-medium text-[#D94E1F] hover:opacity-80 transition-opacity shrink-0"
                        >
                          {pick('查看车上排胶 →', 'Fuel Plan →')}
                        </button>
                      </div>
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
                </div>

                {/* Borderless 3-Column Macro Strip */}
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
                          <span className="text-[10.5px] text-[#A1A1AA] whitespace-nowrap">
                            {m.perKg.toFixed(1)} g/kg
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Cabinet-Driven Today's Supplements Check-in Strip (Zero Hardcoded Pills!) */}
                {(() => {
                  const loggedByKey = new Map(
                    (dashboard.micronutrients || []).map((e) => [e.key, e])
                  );
                  if (activeDailySupplements.length === 0) {
                    return (
                      <div className="pt-4 border-t border-[#F2F2EE] flex items-center justify-between gap-3 text-xs">
                        <span className="font-medium text-[#18181B]">
                          {pick('日常补剂', 'Daily Supplements')}
                          {activeFuelCount > 0 && (
                            <span className="ml-2 font-normal text-[11px] text-[#A1A1AA]">
                              {pick(
                                `骑行补给 ${activeFuelCount} 款已放进下方快捷记录`,
                                `${activeFuelCount} on-bike fuels in quick-log below`
                              )}
                            </span>
                          )}
                        </span>
                        <button
                          type="button"
                          onClick={() => switchSubtab('cabinet', 'empty_daily_strip')}
                          className="text-xs font-medium text-[#D94E1F] hover:opacity-80 transition-opacity shrink-0"
                        >
                          {pick('去补剂柜添加 →', 'Add in Cabinet →')}
                        </button>
                      </div>
                    );
                  }
                  const checkedCount = activeDailySupplements.filter((s) =>
                    loggedByKey.has(s.id)
                  ).length;
                  const activeIdSet = new Set(activeDailySupplements.map((s) => s.id));
                  const yestKeys = (dashboard.yesterdayMicronutrientKeys || []).filter((k) =>
                    activeIdSet.has(k)
                  );
                  const canCopyYesterday =
                    yestKeys.length > 0 && yestKeys.some((k) => !loggedByKey.has(k));

                  return (
                    <div className="pt-4 border-t border-[#F2F2EE] space-y-2.5">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-2 num-tabular">
                          <span className="font-medium text-[#18181B]">
                            {pick('今日补剂', 'Today’s Stack')}
                          </span>
                          <span className="text-[11px] text-[#A1A1AA]">
                            {pick(
                              `已打卡 ${checkedCount} / ${activeDailySupplements.length}`,
                              `${checkedCount} / ${activeDailySupplements.length}`
                            )}
                          </span>
                        </div>
                        <div className="flex items-center gap-3 shrink-0">
                          {canCopyYesterday && (
                            <button
                              type="button"
                              disabled={copyingYesterdayMicro}
                              onClick={handleCopyYesterdaySupplements}
                              className="text-[11px] font-medium text-[#71717A] hover:text-[#18181B] transition-colors disabled:opacity-45"
                            >
                              {copyingYesterdayMicro
                                ? pick('复刻中…', 'Copying…')
                                : pick('复刻昨日', 'Copy yesterday')}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => switchSubtab('cabinet', 'daily_manage_link')}
                            className="text-[11px] font-medium text-[#71717A] hover:text-[#18181B] transition-colors"
                          >
                            {pick('补剂柜 →', 'Cabinet →')}
                          </button>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 flex-wrap">
                        {activeDailySupplements.map((supp) => {
                          const logged = loggedByKey.get(supp.id);
                          const busy = togglingMicroKey === supp.id;
                          return (
                            <button
                              key={supp.id}
                              type="button"
                              aria-pressed={Boolean(logged)}
                              disabled={busy}
                              onClick={() => void handleToggleDailySupplement(supp)}
                              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs transition-colors min-h-[34px] disabled:opacity-50 ${
                                logged ? 'chip-selected' : 'chip-selectable'
                              }`}
                            >
                              {logged && <span className="text-[10.5px] leading-none">✓</span>}
                              <span>{supp.name}</span>
                              <span
                                className={`text-[10.5px] num-tabular ${
                                  logged ? 'text-[#52525B]' : 'text-[#A1A1AA]'
                                }`}
                              >
                                {logged?.amountText || supp.dose}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })()}

                {/* Instant Meal Logger */}
                <div className="pt-4 border-t border-[#F2F2EE] space-y-3.5">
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
                          className={`px-3 py-1.5 rounded-lg text-xs shrink-0 ${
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
                          open: !showCustomFoodsModal,
                          count: customFoods.length,
                        });
                        setShowCustomFoodsModal(true);
                      }}
                      className="text-xs text-[#71717A] hover:text-[#18181B] shrink-0 num-tabular"
                    >
                      {pick(`食物表 (${customFoods.length})`, `Foods (${customFoods.length})`)}
                    </button>
                  </div>

                  <form onSubmit={handleLogMeal} className="space-y-2.5">
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={mealText}
                        onChange={(e) => setMealText(e.target.value)}
                        placeholder={pick(
                          `记录${slotFull[slot]}：如 1碗米饭、150g鸡胸肉…`,
                          `Log ${slotFull[slot].toLowerCase()}: e.g. 1 bowl rice…`
                        )}
                        className="field flex-1 min-w-0 h-11 px-3.5 rounded-[10px] text-sm"
                      />
                      <button
                        type="submit"
                        disabled={loggingMeal || !mealText.trim()}
                        className="btn-primary h-11 px-5 rounded-[10px] text-xs font-medium shrink-0 disabled:opacity-45"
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
                          className="chip-selectable px-3 py-1.5 rounded-lg text-[#18181B] font-medium num-tabular shrink-0"
                        >
                          + {formatCustomFoodChip(f, isEn)}
                        </button>
                      ))}
                      {pantryQuickChips.map((c) => (
                        <button
                          key={`pantry_${c.id}`}
                          type="button"
                          onClick={() => appendChip(c.text, 'custom')}
                          title={pick(`补剂柜 · 每份 ${c.carbG}g 碳水`, `Cabinet · ${c.carbG}g carbs each`)}
                          className="chip-selectable px-3 py-1.5 rounded-lg text-[#18181B] font-medium num-tabular shrink-0"
                        >
                          + {c.text}
                          <span className="ml-1 text-[10.5px] text-[#A1A1AA] font-normal">{c.carbG}g</span>
                        </button>
                      ))}
                      {defaultQuickChips.map((c) => (
                        <button
                          key={c}
                          type="button"
                          onClick={() => appendChip(c, 'preset')}
                          className="chip-selectable px-3 py-1.5 rounded-lg shrink-0"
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
                      <div key={m.id} className="py-3 space-y-1.5">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-[11px] font-medium text-[#A1A1AA]">
                                {slotFull[m.slot]}
                              </span>
                              <span className="text-sm font-medium text-[#18181B]">
                                {m.rawText}
                              </span>
                            </div>
                            {m.aiNote && (
                              <div className="text-xs text-[#71717A] mt-0.5">{m.aiNote}</div>
                            )}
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
                                    <span className="text-[#15803D] font-medium">
                                      {pick('✓ 已入库', '✓ Saved')}
                                    </span>
                                  ) : (
                                    <button
                                      type="button"
                                      disabled={Boolean(quickSavingFoodKey)}
                                      onClick={() => void handleQuickSaveMealItem(it, m.id)}
                                      className="text-[#D94E1F] hover:opacity-80 font-medium transition-opacity disabled:opacity-50"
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
              </div>

              {/* Right Secondary Column: Gap-Filler + AI Dietitian Pro */}
              <div className="lg:col-span-5 space-y-5">
                {/* 1. Reverse Gram Gap-Filler */}
                <div className="bg-white rounded-[20px] p-5 sm:p-6 space-y-3.5">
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
                    <div className="space-y-3">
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
                <div className="bg-white rounded-[20px] p-5 sm:p-6 space-y-3.5">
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
                          ? pick('点评今日', 'Review')
                          : pick('Pro 解锁', 'Unlock Pro')}
                    </button>
                  </div>

                  {/* Dietary Preference Chips */}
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
                            <span className="truncate max-w-[200px]">{label}</span>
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
                          placeholder={pick('乳糖不耐受 / 不吃海鲜 / 目标 62kg', 'Lactose-free / No shellfish / Goal 62kg')}
                          className="field flex-1 min-w-0 h-9 px-3 rounded-[9px] text-xs"
                          autoFocus
                        />
                        <button
                          type="submit"
                          disabled={savingNutrPref || !nutrPrefDraft.trim()}
                          className="btn-primary h-9 px-3.5 rounded-[9px] text-xs font-medium shrink-0 disabled:opacity-45"
                        >
                          {savingNutrPref ? pick('保存中…', 'Saving…') : pick('保存', 'Save')}
                        </button>
                      </form>
                    )}
                  </div>

                  {aiAdvice && (
                    <div className="p-3.5 rounded-2xl bg-[#F7F7F5] space-y-2">
                      <div className="text-[13px] text-[#3F3F46] leading-relaxed whitespace-pre-line">
                        {aiAdvice}
                      </div>
                      {aiSavedMemories.length > 0 && (
                        <div className="pt-2 border-t border-[#EAEAE5] text-[11px] text-[#15803D] leading-snug">
                          {pick('✓ 已记住：', '✓ Saved: ')}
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
                          ? pick('外卖怎么点 / 下顿吃什么…', 'Takeout or next-meal ideas…')
                          : pick('升级 Pro 咨询随餐方案', 'Upgrade to Pro to ask')
                      }
                      className="field flex-1 min-w-0 h-10 px-3.5 rounded-[10px] text-xs"
                    />
                    <button
                      type="submit"
                      disabled={askingAi}
                      className="btn-surface h-10 px-4 rounded-[10px] text-xs font-medium shrink-0 disabled:opacity-50"
                    >
                      {isPro ? pick('咨询', 'Ask') : pick('解锁', 'Unlock')}
                    </button>
                  </form>
                </div>
              </div>
            </section>
          ) : null}
        </div>
      )}

      {/* Custom Foods Modal / Bottom Sheet */}
      {showCustomFoodsModal && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setShowCustomFoodsModal(false)}
        >
          <div className="absolute inset-0 bg-[#18181B]/35 backdrop-blur-[3px]" />
          <div
            role="dialog"
            aria-modal="true"
            aria-label={pick('自定义食物表', 'Custom Foods')}
            className="relative w-full max-w-lg max-h-[85dvh] bg-white rounded-t-[20px] sm:rounded-[20px] shadow-2xl overflow-hidden flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 pt-5 pb-3.5 border-b border-[#F2F2EE] flex items-center justify-between gap-3">
              <h2 className="text-base font-semibold text-[#18181B]">
                {pick('自定义食物表', 'Custom Foods')}
                <span className="ml-2 text-xs font-normal text-[#A1A1AA] num-tabular">
                  {customFoods.length}
                </span>
              </h2>
              <button
                type="button"
                onClick={() => setShowCustomFoodsModal(false)}
                aria-label={pick('关闭', 'Close')}
                className="w-8 h-8 flex items-center justify-center rounded-lg hover:bg-[#F5F5F2] text-[#A1A1AA] hover:text-[#18181B]"
              >
                ✕
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-5 py-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-4">
              <div className="flex items-center gap-1.5 flex-wrap">
                {customFoodPresets.map((p) => {
                  const isActivePreset =
                    editingFoodId === null && foodName.trim() === p.name.trim();
                  return (
                    <button
                      key={p.name}
                      type="button"
                      aria-pressed={isActivePreset}
                      onClick={() => handlePrefillFood(p)}
                      className={`px-2.5 py-1 rounded-lg text-xs transition-colors ${
                        isActivePreset
                          ? 'bg-[#18181B] text-white font-medium'
                          : 'chip-selectable'
                      }`}
                    >
                      {isActivePreset ? '✓ ' : '+ '}
                      {p.name}
                    </button>
                  );
                })}
              </div>

              <form
                ref={customFoodFormRef}
                onSubmit={handleSaveCustomFood}
                className={`p-3.5 rounded-2xl space-y-2.5 text-xs transition-all duration-300 ${
                  presetFlash
                    ? 'bg-[#FFF5F0] ring-2 ring-[#D94E1F]/45'
                    : 'bg-[#F7F7F5] ring-0 ring-transparent'
                }`}
              >
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    required
                    value={foodName}
                    onChange={(e) => setFoodName(e.target.value)}
                    placeholder={pick('名称（如 迈胜胶）', 'Name')}
                    className="h-9 px-3 rounded-lg bg-white text-[#18181B] focus:outline-none focus:ring-1 focus:ring-[#18181B]/25"
                  />
                  <input
                    type="text"
                    value={foodUnit}
                    onChange={(e) => setFoodUnit(e.target.value)}
                    placeholder={pick('单位（条/碗）', 'Unit')}
                    className="h-9 px-3 rounded-lg bg-white text-[#18181B] focus:outline-none focus:ring-1 focus:ring-[#18181B]/25"
                  />
                </div>
                <div className="grid grid-cols-4 gap-2">
                  <input
                    type="number"
                    min={0}
                    max={3000}
                    required
                    value={foodKcal}
                    onChange={(e) => setFoodKcal(e.target.value)}
                    placeholder="kcal *"
                    className="h-9 px-2.5 rounded-lg bg-white text-[#18181B] num-tabular focus:outline-none focus:ring-1 focus:ring-[#18181B]/25"
                  />
                  <input
                    type="number"
                    min={0}
                    max={500}
                    step="0.5"
                    value={foodCarb}
                    onChange={(e) => setFoodCarb(e.target.value)}
                    placeholder={pick('碳 g', 'C g')}
                    className="h-9 px-2.5 rounded-lg bg-white text-[#18181B] num-tabular focus:outline-none focus:ring-1 focus:ring-[#18181B]/25"
                  />
                  <input
                    type="number"
                    min={0}
                    max={200}
                    step="0.5"
                    value={foodProtein}
                    onChange={(e) => setFoodProtein(e.target.value)}
                    placeholder={pick('蛋 g', 'P g')}
                    className="h-9 px-2.5 rounded-lg bg-white text-[#18181B] num-tabular focus:outline-none focus:ring-1 focus:ring-[#18181B]/25"
                  />
                  <input
                    type="number"
                    min={0}
                    max={200}
                    step="0.5"
                    value={foodFat}
                    onChange={(e) => setFoodFat(e.target.value)}
                    placeholder={pick('脂 g', 'F g')}
                    className="h-9 px-2.5 rounded-lg bg-white text-[#18181B] num-tabular focus:outline-none focus:ring-1 focus:ring-[#18181B]/25"
                  />
                </div>

                {dailySupplements.some((s) => BUILTIN_MICRONUTRIENT_KEY_SET.has(s.id)) && (
                  <div className="flex items-center gap-1.5 flex-wrap text-[11px]">
                    <span className="text-[#71717A] shrink-0">
                      {pick('关联补剂', 'Link')}
                    </span>
                    {dailySupplements
                      .filter((s) => BUILTIN_MICRONUTRIENT_KEY_SET.has(s.id))
                      .map((supp) => {
                        const active = foodLinkedMicros.includes(supp.id);
                        return (
                          <button
                            key={supp.id}
                            type="button"
                            onClick={() =>
                              setFoodLinkedMicros((prev) =>
                                prev.includes(supp.id)
                                  ? prev.filter((k) => k !== supp.id)
                                  : [...prev, supp.id]
                              )
                            }
                            className={`px-2 py-0.5 rounded-md transition-colors ${
                              active
                                ? 'bg-[#18181B] text-white font-medium'
                                : 'bg-white text-[#71717A] hover:text-[#18181B]'
                            }`}
                          >
                            {active ? '✓ ' : '+ '}
                            {supp.name}
                          </button>
                        );
                      })}
                  </div>
                )}

                <div className="flex items-center justify-end gap-2 pt-1">
                  {editingFoodId && (
                    <button
                      type="button"
                      onClick={resetFoodForm}
                      className="btn-surface h-8.5 px-3 rounded-lg"
                    >
                      {pick('取消', 'Cancel')}
                    </button>
                  )}
                  <button
                    type="submit"
                    disabled={savingFood || !foodName.trim()}
                    className="btn-primary h-8.5 px-4 rounded-lg font-medium disabled:opacity-45"
                  >
                    {editingFoodId ? pick('更新', 'Update') : pick('保存', 'Save')}
                  </button>
                </div>
              </form>

              {customFoods.length > 0 && (
                <div className="divide-y divide-[#F2F2EE]">
                  {customFoods.map((f) => (
                    <div
                      key={f.id}
                      className="py-2.5 flex items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0 truncate num-tabular">
                        <strong className="text-[#18181B]">{f.name}</strong>
                        <span className="text-[#A1A1AA] text-[11px]">
                          {' '}
                          /{f.unit} · {f.kcal} kcal
                        </span>
                        {f.linkedMicronutrients && f.linkedMicronutrients.length > 0 && (
                          <span className="ml-1.5 text-[10.5px] text-[#15803D] font-medium">
                            ·{' '}
                            {f.linkedMicronutrients
                              .map((lm) => getSupplementDisplayMeta(lm.key, locale, dailySupplements).name)
                              .join('/')}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2.5 shrink-0 text-[11px]">
                        <button
                          type="button"
                          onClick={() => {
                            appendChip(formatCustomFoodChip(f, isEn), 'custom');
                            setShowCustomFoodsModal(false);
                          }}
                          className="font-medium text-[#D94E1F] hover:opacity-80"
                        >
                          {pick('+记', '+Add')}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleStartEditFood(f)}
                          className="text-[#71717A] hover:text-[#18181B]"
                        >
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
          </div>
        </div>
      )}
    </div>
  );
}
