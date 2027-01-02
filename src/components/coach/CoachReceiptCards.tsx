import { useEffect, useMemo, useState } from 'react';
import { apiClient } from '../../services/apiClient';
import { analytics } from '../../services/analytics';
import { useI18n, localizeWorkoutName } from '../../i18n';
import {
  buildCustomFoodPayloadFromItem,
  normalizeFoodNameKey,
} from '../../utils/customFoodFromMealItem';
import { getMicroReminderMeta } from '../../utils/supplementReminders';
import { useFuelingSpec } from '../../hooks/useFuelingSpec';
import { calculateOnBikeFueling } from '../../utils/onBikeFueling';
import { WorkoutBarChart } from '../WorkoutBarChart';
import { WeekPlanCard } from './CoachStructuredCards';
import {
  formatDuration,
  type CoachChatLoggedCrossSport,
  type CoachChatLoggedMeal,
  type CoachChatLoggedMicronutrients,
  type CoachChatLoggedStrength,
  type CoachChatMessage,
  type CoachChatQuota,
  type CoachChatSavedCustomFood,
  type CoachChatScheduledCalendar,
  type CoachChatWeekPlanCardData,
  type CustomFoodLinkedMicro,
  type DailyNutritionDashboard,
  type FoodItemEstimate,
  type Workout,
} from '../../types';

interface MealReceiptCardProps {
  messageId: string;
  meal: CoachChatLoggedMeal;
  savedCustomFood?: CoachChatSavedCustomFood | null;
  linkedMicronutrients?: CustomFoodLinkedMicro[];
  isPro: boolean;
  nutritionToday: DailyNutritionDashboard | null;
  onGoNutrition?: () => void;
  onNutritionUpdated?: (dashboard: DailyNutritionDashboard) => void;
  onSessionUpdated: (messages: CoachChatMessage[], quota: CoachChatQuota) => void;
  onError: (msg: string | null) => void;
}

export function MealReceiptCard({
  messageId,
  meal,
  savedCustomFood,
  linkedMicronutrients,
  isPro,
  nutritionToday,
  onGoNutrition,
  onNutritionUpdated,
  onSessionUpdated,
  onError,
}: MealReceiptCardProps) {
  const { isEn, pick } = useI18n();
  const [undoing, setUndoing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [savingFoodKey, setSavingFoodKey] = useState<string | null>(null);
  const [savedFoodKeys, setSavedFoodKeys] = useState<Record<string, boolean>>({});

  const existingCustomFoodKeys = useMemo(() => {
    const set = new Set<string>();
    for (const f of nutritionToday?.customFoods || []) {
      const k = normalizeFoodNameKey(f.name);
      if (k) set.add(k);
    }
    for (const [k, v] of Object.entries(savedFoodKeys)) {
      if (v) set.add(k);
    }
    return set;
  }, [nutritionToday?.customFoods, savedFoodKeys]);

  const mealItems = useMemo<FoodItemEstimate[]>(() => {
    if (meal.items && meal.items.length > 0) return meal.items;
    const fromDash = nutritionToday?.meals?.find((m) => m.id === meal.mealId)?.items;
    if (fromDash && fromDash.length > 0) return fromDash;
    const fallbackName = String(meal.rawText || '').trim().slice(0, 24);
    if (!fallbackName) return [];
    return [
      {
        name: fallbackName,
        portion: isEn ? '1 serving' : '1份',
        kcal: meal.totalKcal,
        carbG: meal.carbG,
        proteinG: meal.proteinG,
        fatG: meal.fatG,
      },
    ];
  }, [isEn, meal, nutritionToday?.meals]);

  const autoSavedCombo = meal.savedCustomFood || savedCustomFood || null;
  const comboMicroLabel = autoSavedCombo?.linkedMicronutrients?.length
    ? autoSavedCombo.linkedMicronutrients
        .map((m) =>
          isEn ? getMicroReminderMeta(m.key).labelEn : getMicroReminderMeta(m.key).labelZh
        )
        .join('/')
    : '';

  const unsavedItems = mealItems.filter(
    (it) =>
      !existingCustomFoodKeys.has(normalizeFoodNameKey(buildCustomFoodPayloadFromItem(it).name))
  );
  const allSaved = Boolean(autoSavedCombo) || (mealItems.length > 0 && unsavedItems.length === 0);
  const isSingleItem = mealItems.length === 1;
  const isSavingSingle =
    isSingleItem &&
    savingFoodKey === normalizeFoodNameKey(buildCustomFoodPayloadFromItem(mealItems[0]).name);

  const handleQuickSaveFoodItem = async (
    item: FoodItemEstimate,
    bindMicros?: CustomFoodLinkedMicro[]
  ) => {
    const payload = buildCustomFoodPayloadFromItem(item);
    const nameKey = normalizeFoodNameKey(payload.name);
    if (savingFoodKey) return;
    setSavingFoodKey(nameKey);
    onError(null);
    try {
      const res = await apiClient.saveCustomFood({
        ...payload,
        ...(bindMicros?.length ? { linkedMicronutrients: bindMicros } : {}),
      });
      analytics.track('nutrition_custom_food_quick_save', {
        surface: 'coach_chat',
        kcal: payload.kcal,
        unit: payload.unit,
        linkedMicroCount: bindMicros?.length || 0,
      });
      setSavedFoodKeys((prev) => ({ ...prev, [nameKey]: true }));
      if (nutritionToday) {
        onNutritionUpdated?.({ ...nutritionToday, customFoods: res.customFoods });
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : undefined;
      onError(message || pick('加入食物库失败', 'Failed to save to Food Library'));
    } finally {
      setSavingFoodKey(null);
    }
  };

  const handleQuickSaveAll = async () => {
    if (unsavedItems.length === 0 || savingFoodKey) return;
    setSavingFoodKey('__all__');
    onError(null);
    try {
      let latestFoods = nutritionToday?.customFoods || [];
      const newlySaved: Record<string, boolean> = {};
      for (const it of unsavedItems) {
        const payload = buildCustomFoodPayloadFromItem(it);
        const res = await apiClient.saveCustomFood(payload);
        latestFoods = res.customFoods;
        newlySaved[normalizeFoodNameKey(payload.name)] = true;
      }
      analytics.track('nutrition_custom_food_quick_save', {
        surface: 'coach_chat',
        batchCount: unsavedItems.length,
      });
      setSavedFoodKeys((prev) => ({ ...prev, ...newlySaved }));
      if (nutritionToday) {
        onNutritionUpdated?.({ ...nutritionToday, customFoods: latestFoods });
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : undefined;
      onError(message || pick('加入食物库失败', 'Failed to save to Food Library'));
    } finally {
      setSavingFoodKey(null);
    }
  };

  const handleUndo = async () => {
    setUndoing(true);
    onError(null);
    try {
      const res = await apiClient.undoCoachChatMeal({
        messageId,
        mealId: meal.mealId,
        date: meal.date,
      });
      analytics.track('coach_chat_nutrition_autolog', {
        slot: meal.slot,
        totalKcal: meal.totalKcal,
        isPro,
        action: 'undo',
      });
      onSessionUpdated(res.messages, res.quota);
      if (res.nutritionDashboard) {
        onNutritionUpdated?.(res.nutritionDashboard);
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : undefined;
      onError(message || pick('撤销失败，请前往营养页删除', 'Could not undo — please delete in Nutrition.'));
    } finally {
      setUndoing(false);
    }
  };

  return (
    <div className="rounded-xl bg-white px-3 py-2 space-y-2 text-xs">
      {meal.undone ? (
        <span className="text-[#A1A1AA]">
          {meal.amended
            ? pick('已回滚本次修正', 'Meal update reverted')
            : pick('已撤销该餐记录', 'Meal entry undone')}
        </span>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0 flex-wrap num-tabular">
              <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E] shrink-0" />
              <span className="font-medium text-[#18181B]">
                {meal.amended
                  ? isEn
                    ? `Updated · ~${meal.totalKcal} kcal · C ${meal.carbG}g · P ${meal.proteinG}g`
                    : `已修正今日饮食 · ~${meal.totalKcal} kcal · 碳水 ${meal.carbG}g · 蛋白 ${meal.proteinG}g`
                  : isEn
                    ? `Logged · ~${meal.totalKcal} kcal · C ${meal.carbG}g · P ${meal.proteinG}g`
                    : `已自动记入今日营养 · ~${meal.totalKcal} kcal · 碳水 ${meal.carbG}g · 蛋白 ${meal.proteinG}g`}
              </span>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              {mealItems.length > 0 &&
                (autoSavedCombo ? (
                  <span
                    className="text-[#15803D] font-medium"
                    title={
                      comboMicroLabel
                        ? pick(
                            `已自动存入食物库「${autoSavedCombo.name}」，下次记录自动联动打卡：${comboMicroLabel}`,
                            `Saved "${autoSavedCombo.name}" to Food Library (auto-logs: ${comboMicroLabel})`
                          )
                        : pick(
                            `已自动存入食物库「${autoSavedCombo.name}」`,
                            `Saved "${autoSavedCombo.name}" to Food Library`
                          )
                    }
                  >
                    {comboMicroLabel
                      ? pick(
                          `✓ 已存「${autoSavedCombo.name}」· 绑${comboMicroLabel}`,
                          `✓ Saved "${autoSavedCombo.name}" · +${comboMicroLabel}`
                        )
                      : pick(`✓ 已存「${autoSavedCombo.name}」`, `✓ Saved "${autoSavedCombo.name}"`)}
                  </span>
                ) : allSaved ? (
                  <span className="text-[#15803D] font-medium">
                    {pick('✓ 已存食物库', '✓ Saved')}
                  </span>
                ) : (
                  <button
                    type="button"
                    disabled={Boolean(savingFoodKey)}
                    onClick={() => {
                      if (isSingleItem) {
                        void handleQuickSaveFoodItem(mealItems[0], linkedMicronutrients);
                      } else {
                        setExpanded((v) => !v);
                      }
                    }}
                    className="text-[#D94E1F] hover:opacity-80 font-medium transition-opacity disabled:opacity-50"
                    title={pick(
                      '存入我的自定义食物库，下次输入自动精准匹配并可一键记餐',
                      'Save to your Custom Food Library for exact future auto-matching'
                    )}
                  >
                    {isSavingSingle
                      ? pick('存入中…', 'Saving…')
                      : expanded
                        ? pick('收起', 'Hide')
                        : pick('+ 存食物库', '+ Save Food')}
                  </button>
                ))}
              {onGoNutrition && (
                <button
                  type="button"
                  onClick={onGoNutrition}
                  className="text-[#18181B] hover:text-[#D94E1F] font-medium transition-colors"
                >
                  {pick('营养 →', 'Nutrition →')}
                </button>
              )}
              <button
                type="button"
                disabled={undoing}
                onClick={handleUndo}
                className="text-[#71717A] hover:text-[#B42318] transition-colors disabled:opacity-50"
              >
                {undoing ? pick('撤销中…', 'Undoing…') : pick('撤销', 'Undo')}
              </button>
            </div>
          </div>

          {!isSingleItem && expanded && (
            <div className="pt-2 border-t border-[#F2F2EE] flex flex-wrap items-center gap-1.5">
              {mealItems.map((it, idx) => {
                const payload = buildCustomFoodPayloadFromItem(it);
                const nameKey = normalizeFoodNameKey(payload.name);
                const alreadySaved = existingCustomFoodKeys.has(nameKey);
                const itemBusy = savingFoodKey === nameKey || savingFoodKey === '__all__';
                return alreadySaved ? (
                  <span
                    key={`${nameKey}_${idx}`}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#EEFDF3] text-[#15803D] text-[11px] font-medium num-tabular"
                  >
                    <span>✓ {payload.name}</span>
                    <span className="text-[#15803D]/75">/{payload.unit}</span>
                  </span>
                ) : (
                  <button
                    key={`${nameKey}_${idx}`}
                    type="button"
                    disabled={Boolean(savingFoodKey)}
                    onClick={() => void handleQuickSaveFoodItem(it)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#F7F7F5] hover:bg-[#EFEFEA] text-[#18181B] text-[11px] transition-colors num-tabular disabled:opacity-50"
                  >
                    <span className="text-[#D94E1F] font-semibold">{itemBusy ? '…' : '+'}</span>
                    <span className="font-medium">{payload.name}</span>
                    <span className="text-[#71717A]">
                      /{payload.unit} · {payload.kcal}kcal
                    </span>
                  </button>
                );
              })}
              {unsavedItems.length > 1 && (
                <button
                  type="button"
                  disabled={Boolean(savingFoodKey)}
                  onClick={() => void handleQuickSaveAll()}
                  className="px-2.5 py-1 rounded-lg text-[11px] font-medium text-[#D94E1F] hover:bg-[#FFF6F2] transition-colors disabled:opacity-50"
                >
                  {savingFoodKey === '__all__'
                    ? pick('存入中…', 'Saving…')
                    : pick('全部存入', 'Save all')}
                </button>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

interface StrengthReceiptCardProps {
  messageId: string;
  strength: CoachChatLoggedStrength;
  todayYmd: string;
  onGoCalendar?: (focusDate?: string) => void;
  onCalendarChanged?: () => void;
  onNutritionUpdated?: (dashboard: DailyNutritionDashboard) => void;
  onSessionUpdated: (messages: CoachChatMessage[], quota: CoachChatQuota) => void;
  onError: (msg: string | null) => void;
}

export function StrengthReceiptCard({
  messageId,
  strength,
  todayYmd,
  onGoCalendar,
  onCalendarChanged,
  onNutritionUpdated,
  onSessionUpdated,
  onError,
}: StrengthReceiptCardProps) {
  const { isEn, pick } = useI18n();
  const [undoing, setUndoing] = useState(false);

  const handleUndo = async () => {
    setUndoing(true);
    onError(null);
    try {
      const res = await apiClient.undoCoachChatStrength({
        messageId,
        strengthId: strength.strengthId,
        date: strength.date,
      });
      analytics.track('coach_chat_strength_autolog', { action: 'undo' });
      onSessionUpdated(res.messages, res.quota);
      if (res.nutritionDashboard) {
        onNutritionUpdated?.(res.nutritionDashboard);
      }
      onCalendarChanged?.();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : undefined;
      onError(message || pick('撤销失败，请前往日历删除', 'Could not undo — please delete in Calendar.'));
    } finally {
      setUndoing(false);
    }
  };

  return (
    <div className="rounded-xl bg-white px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
      {strength.undone ? (
        <span className="text-[#A1A1AA]">
          {pick('已撤销该力量记录', 'Strength entry undone')}
        </span>
      ) : (
        <>
          <div className="flex items-center gap-2 min-w-0 flex-wrap num-tabular">
            <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] shrink-0" />
            <span className="font-medium text-[#18181B]">
              {isEn
                ? `Logged ${strength.date === todayYmd ? 'today' : strength.date.slice(5)} · ${strength.name} (${strength.durationMin}m) · +${strength.bonusProteinG}g P`
                : `已记入${strength.date === todayYmd ? '今日' : strength.date.slice(5)}力量 · ${strength.name} ${strength.durationMin}m · 蛋白+${strength.bonusProteinG}g / 热量+${strength.bonusKcal} kcal`}
            </span>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            {onGoCalendar && (
              <button
                type="button"
                onClick={() => onGoCalendar(strength.date)}
                className="text-[#18181B] hover:text-[#D94E1F] font-medium transition-colors"
              >
                {pick('日历 →', 'Calendar →')}
              </button>
            )}
            <button
              type="button"
              disabled={undoing}
              onClick={handleUndo}
              className="text-[#71717A] hover:text-[#B42318] transition-colors disabled:opacity-50"
            >
              {undoing ? pick('撤销中…', 'Undoing…') : pick('撤销', 'Undo')}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

interface CrossSportReceiptCardProps {
  messageId: string;
  crossSport: CoachChatLoggedCrossSport;
  todayYmd: string;
  onGoNutrition?: () => void;
  onNutritionUpdated?: (dashboard: DailyNutritionDashboard) => void;
  onCrossSportActivitiesUpdated?: (items: import('../../types').CrossSportActivityRecord[]) => void;
  onSessionUpdated: (messages: CoachChatMessage[], quota: CoachChatQuota) => void;
  onError: (msg: string | null) => void;
}

export function CrossSportReceiptCard({
  messageId,
  crossSport,
  todayYmd,
  onGoNutrition,
  onNutritionUpdated,
  onCrossSportActivitiesUpdated,
  onSessionUpdated,
  onError,
}: CrossSportReceiptCardProps) {
  const { isEn, pick } = useI18n();
  const [undoing, setUndoing] = useState(false);

  const handleUndo = async () => {
    setUndoing(true);
    onError(null);
    try {
      const res = await apiClient.undoCoachChatCrossSport({
        messageId,
        crossId: crossSport.crossId,
        date: todayYmd,
      });
      analytics.track('coach_chat_cross_sport_autolog', {
        sport: crossSport.sport,
        durationMin: crossSport.durationMin,
        action: 'undo',
      });
      onSessionUpdated(res.messages, res.quota);
      if (res.nutritionDashboard) {
        onNutritionUpdated?.(res.nutritionDashboard);
      }
      if (res.crossSportActivities) {
        onCrossSportActivitiesUpdated?.(res.crossSportActivities);
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : undefined;
      onError(message || pick('撤销失败，请稍后重试', 'Could not undo — please try again.'));
    } finally {
      setUndoing(false);
    }
  };

  const sportLabelZh =
    crossSport.sport === 'run' ? '跑步' : crossSport.sport === 'swim' ? '游泳' : '跨项有氧';
  const sportLabelEn =
    crossSport.sport === 'run' ? 'Run' : crossSport.sport === 'swim' ? 'Swim' : 'Cross-training';
  const distTag =
    crossSport.distanceKm && crossSport.distanceKm > 0
      ? crossSport.sport === 'swim'
        ? ` · ${Math.round(crossSport.distanceKm * 1000)}m`
        : ` · ${crossSport.distanceKm}km`
      : '';

  return (
    <div className="rounded-xl bg-white px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
      {crossSport.undone ? (
        <span className="text-[#A1A1AA]">
          {pick('已撤销该跨项训练记录', 'Cross-sport entry undone')}
        </span>
      ) : (
        <>
          <div className="flex items-center gap-2 min-w-0 flex-wrap num-tabular">
            <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] shrink-0" />
            <span className="font-medium text-[#18181B]">
              {isEn
                ? `Logged ${crossSport.date === todayYmd ? 'today' : crossSport.date.slice(5)} ${sportLabelEn} · ${crossSport.name} (${crossSport.durationMin}m${distTag}) · ~${crossSport.tss} TSS · +${crossSport.estKcal} kcal`
                : `已记入${crossSport.date === todayYmd ? '今日' : crossSport.date.slice(5)}${sportLabelZh} · ${crossSport.name} ${crossSport.durationMin}m${distTag} · ~${crossSport.tss} TSS · 热量+${crossSport.estKcal} kcal`}
            </span>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            {onGoNutrition && (
              <button
                type="button"
                onClick={onGoNutrition}
                className="text-[#18181B] hover:text-[#D94E1F] font-medium transition-colors"
              >
                {pick('营养 →', 'Nutrition →')}
              </button>
            )}
            <button
              type="button"
              disabled={undoing}
              onClick={handleUndo}
              className="text-[#71717A] hover:text-[#B42318] transition-colors disabled:opacity-50"
            >
              {undoing ? pick('撤销中…', 'Undoing…') : pick('撤销', 'Undo')}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

interface MicronutrientReceiptCardProps {
  messageId: string;
  micro: CoachChatLoggedMicronutrients;
  onGoNutrition?: () => void;
  onNutritionUpdated?: (dashboard: DailyNutritionDashboard) => void;
  onSessionUpdated: (messages: CoachChatMessage[], quota: CoachChatQuota) => void;
  onError: (msg: string | null) => void;
}

export function MicronutrientReceiptCard({
  messageId,
  micro,
  onGoNutrition,
  onNutritionUpdated,
  onSessionUpdated,
  onError,
}: MicronutrientReceiptCardProps) {
  const { isEn, pick } = useI18n();
  const [undoing, setUndoing] = useState(false);

  const handleUndo = async () => {
    setUndoing(true);
    onError(null);
    try {
      const res = await apiClient.undoCoachChatMicronutrients({
        messageId,
        ids: micro.entries.map((e) => e.id),
        date: micro.date,
      });
      analytics.track('coach_chat_micronutrient_autolog', {
        count: micro.entries.length,
        action: 'undo',
      });
      onSessionUpdated(res.messages, res.quota);
      if (res.nutritionDashboard) {
        onNutritionUpdated?.(res.nutritionDashboard);
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : undefined;
      onError(
        message || pick('撤销失败，请前往营养页取消打卡', 'Could not undo — please untick in Nutrition.')
      );
    } finally {
      setUndoing(false);
    }
  };

  return (
    <div className="rounded-xl bg-white px-3 py-2 space-y-1 text-xs">
      {micro.undone ? (
        <span className="text-[#A1A1AA]">
          {pick('已撤销该补剂记录', 'Micronutrient log undone')}
        </span>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0 flex-wrap num-tabular">
              <span className="w-1.5 h-1.5 rounded-full bg-[#18181B] shrink-0" />
              <span className="font-medium text-[#18181B]">
                {isEn ? 'Logged supplements · ' : '已记入今日微量元素 · '}
                {micro.entries.map((e) => `${e.label} ${e.amountText}`).join(' · ')}
              </span>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              {onGoNutrition && (
                <button
                  type="button"
                  onClick={onGoNutrition}
                  className="text-[#18181B] hover:text-[#D94E1F] font-medium transition-colors"
                >
                  {pick('营养 →', 'Nutrition →')}
                </button>
              )}
              <button
                type="button"
                disabled={undoing}
                onClick={handleUndo}
                className="text-[#71717A] hover:text-[#B42318] transition-colors disabled:opacity-50"
              >
                {undoing ? pick('撤销中…', 'Undoing…') : pick('撤销', 'Undo')}
              </button>
            </div>
          </div>
          {micro.warningHint && (
            <div className="text-[11px] text-[#C2410C] leading-snug pl-3.5">
              {micro.warningHint}
            </div>
          )}
        </>
      )}
    </div>
  );
}

interface InlineWorkoutCardProps {
  workout: Workout;
  targetDate?: string | null;
  todayYmd: string;
  ftp: number;
  weightKg?: number;
  icuConnected: boolean;
  defaultCollapsed?: boolean;
  onGoCalendar?: (focusDate?: string) => void;
  onCalendarChanged?: () => void;
  onSelectWorkout?: (w: Workout, defaultDate?: string) => void;
  onError: (msg: string | null) => void;
}

export function InlineWorkoutCard({
  workout,
  targetDate,
  todayYmd,
  ftp,
  weightKg = 65,
  icuConnected,
  defaultCollapsed = false,
  onGoCalendar,
  onCalendarChanged,
  onSelectWorkout,
  onError,
}: InlineWorkoutCardProps) {
  const { locale, isEn, pick } = useI18n();
  const [gelSpec] = useFuelingSpec();
  const [collapsed, setCollapsed] = useState(defaultCollapsed);
  const [scheduling, setScheduling] = useState(false);
  const [scheduledNotice, setScheduledNotice] = useState<string | null>(null);

  useEffect(() => {
    setCollapsed(defaultCollapsed);
  }, [defaultCollapsed]);
  const fueling = useMemo(
    () =>
      calculateOnBikeFueling({
        workout,
        ftp,
        weightKg,
        gelSpec,
        locale,
      }),
    [workout, ftp, weightKg, gelSpec, locale]
  );

  const handleScheduleInline = async () => {
    const dateYmd = targetDate || todayYmd;
    setScheduling(true);
    onError(null);
    try {
      const schedRes = await apiClient.scheduleCalendarItem({
        date: dateYmd,
        source: 'today_coach',
        workout,
        workoutId: workout.id,
        title: workout.name,
        notes: pick('来自首页私教对话推荐', 'Suggested by Daily Coach'),
      });
      const existingEventId = schedRes.existingEventId || schedRes.item?.icuSyncedWorkoutId || undefined;
      analytics.track('calendar_schedule_workout', {
        workoutId: workout.id,
        date: dateYmd,
        surface: 'dashboard_coach_chat',
        deduplicated: Boolean(schedRes.deduplicated),
      });
      if (icuConnected) {
        try {
          const { syncToIntervals } = await import('../../services/intervalsSync');
          await syncToIntervals(workout, ftp, dateYmd, true, existingEventId);
          setScheduledNotice(pick('已排入并同步 ICU ✓', 'Added & synced to ICU ✓'));
        } catch {
          setScheduledNotice(pick('已排入日历（ICU 同步失败）', 'Added (ICU sync failed)'));
        }
      } else {
        setScheduledNotice(
          schedRes.deduplicated
            ? pick('✓ 当日已排入', '✓ Already scheduled')
            : isEn
              ? `Added to ${dateYmd.slice(5)} ✓`
              : `已排入 ${dateYmd.slice(5)} 日历 ✓`
        );
      }
      onCalendarChanged?.();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : undefined;
      onError(message || pick('排入日历失败', 'Failed to schedule workout.'));
    } finally {
      setScheduling(false);
    }
  };

  if (collapsed) {
    return (
      <div className="rounded-xl bg-white px-3 py-2 flex items-center justify-between gap-2 text-xs">
        <button
          type="button"
          onClick={() =>
            onSelectWorkout ? onSelectWorkout(workout, targetDate || todayYmd) : setCollapsed(false)
          }
          className="group flex items-center gap-2 min-w-0 text-left"
        >
          <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] shrink-0" />
          <span className="font-medium text-[#18181B] group-hover:text-[#D94E1F] transition-colors truncate">
            {localizeWorkoutName(workout.name, locale)}
          </span>
          <span className="text-[11px] text-[#71717A] num-tabular shrink-0">
            {formatDuration(workout.duration_seconds, locale)} ·{' '}
            {Math.round(workout.normalized_power_pct * 100)}%
          </span>
        </button>
        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => setCollapsed(false)}
            className="text-[#52525B] hover:text-[#18181B] font-medium transition-colors"
          >
            {pick('展开', 'Expand')}
          </button>
          {onSelectWorkout && (
            <button
              type="button"
              onClick={() => onSelectWorkout(workout, targetDate || todayYmd)}
              className="text-[#D94E1F] hover:opacity-80 font-medium transition-opacity"
            >
              {pick('详情', 'Details')}
            </button>
          )}
        </div>
      </div>
    );
  }

  const openDetailModal = () => {
    onSelectWorkout?.(workout, targetDate || todayYmd);
  };

  return (
    <div
      role={onSelectWorkout ? 'button' : undefined}
      tabIndex={onSelectWorkout ? 0 : undefined}
      onClick={onSelectWorkout ? openDetailModal : undefined}
      onKeyDown={
        onSelectWorkout
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                openDetailModal();
              }
            }
          : undefined
      }
      className={`group rounded-xl bg-white p-3.5 space-y-2.5 transition-colors ${
        onSelectWorkout ? 'cursor-pointer hover:bg-[#FCFBF9]' : ''
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="text-[13px] font-semibold text-[#18181B] group-hover:text-[#D94E1F] transition-colors leading-snug">
          {localizeWorkoutName(workout.name, locale)}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <span className="text-[11px] text-[#71717A] num-tabular">
            {formatDuration(workout.duration_seconds, locale)} ·{' '}
            {Math.round(workout.normalized_power_pct * 100)}%
          </span>
          {defaultCollapsed && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setCollapsed(true);
              }}
              className="text-[11px] text-[#71717A] hover:text-[#18181B]"
            >
              {pick('收起', 'Hide')}
            </button>
          )}
        </div>
      </div>
      <WorkoutBarChart workout={workout} compact height={52} ftp={ftp} />
      {fueling.showOnCard && (
        <div className="inline-flex items-center gap-1.5 rounded-lg bg-[#F7F7F5] px-2.5 py-1 text-[11px] font-medium text-[#52525B] num-tabular">
          <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] shrink-0" />
          <span>{fueling.cardLabel}</span>
        </div>
      )}
      <div className="flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          disabled={scheduling}
          onClick={handleScheduleInline}
          className="btn-surface flex-1 py-1.5 px-3 rounded-[9px] text-xs font-medium disabled:opacity-50"
        >
          {(() => {
            if (scheduling) return pick('排入中…', 'Scheduling…');
            if (scheduledNotice) return scheduledNotice;
            if (!targetDate || targetDate <= todayYmd) {
              return pick('排入今日日历', 'Add to Today');
            }
            const [y, m, d] = todayYmd.slice(0, 10).split('-').map(Number);
            const tomorrowYmd = new Date(Date.UTC(y || 2026, (m || 1) - 1, (d || 1) + 1))
              .toISOString()
              .slice(0, 10);
            if (targetDate === tomorrowYmd) {
              return pick('排入明日日历', 'Add to Tomorrow');
            }
            return isEn
              ? `Add to ${formatScheduleDateLabel(targetDate, true)}`
              : `排入 ${formatScheduleDateLabel(targetDate, false)} 日历`;
          })()}
        </button>
        {scheduledNotice && onGoCalendar ? (
          <button
            type="button"
            onClick={() => onGoCalendar(targetDate || todayYmd)}
            className="px-2.5 py-1.5 text-xs text-[#71717A] hover:text-[#18181B] shrink-0"
          >
            {pick('看日历 →', 'Calendar →')}
          </button>
        ) : onSelectWorkout ? (
          <button
            type="button"
            onClick={openDetailModal}
            className="px-2.5 py-1.5 text-xs font-medium text-[#52525B] hover:text-[#D94E1F] transition-colors shrink-0"
          >
            {pick('详情 →', 'Details →')}
          </button>
        ) : null}
      </div>
    </div>
  );
}

const WEEKDAY_SHORT_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const WEEKDAY_SHORT_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function formatScheduleDateLabel(ymd: string, isEn: boolean): string {
  const [y, m, d] = ymd.slice(0, 10).split('-').map(Number);
  const dow = new Date(Date.UTC(y || 2026, (m || 1) - 1, d || 1)).getUTCDay();
  const wd = isEn ? WEEKDAY_SHORT_EN[dow] : WEEKDAY_SHORT_ZH[dow];
  return `${wd} ${ymd.slice(5)}`;
}

interface CalendarScheduleReceiptCardProps {
  messageId: string;
  scheduled: CoachChatScheduledCalendar;
  weekPlan?: CoachChatWeekPlanCardData | null;
  todayYmd: string;
  ftp: number;
  icuConnected: boolean;
  onGoCalendar?: (focusDate?: string) => void;
  onCalendarChanged?: () => void;
  onSelectWorkout?: (w: Workout, defaultDate?: string) => void;
  onNutritionUpdated?: (dashboard: DailyNutritionDashboard) => void;
  onSessionUpdated: (messages: CoachChatMessage[], quota: CoachChatQuota) => void;
  onError: (msg: string | null) => void;
}

export function CalendarScheduleReceiptCard({
  messageId,
  scheduled,
  weekPlan,
  todayYmd,
  ftp,
  icuConnected,
  onGoCalendar,
  onCalendarChanged,
  onSelectWorkout,
  onNutritionUpdated,
  onSessionUpdated,
  onError,
}: CalendarScheduleReceiptCardProps) {
  const { locale, isEn, pick } = useI18n();
  const [undoing, setUndoing] = useState(false);
  const [syncingIcu, setSyncingIcu] = useState(false);
  const [icuSyncedDone, setIcuSyncedDone] = useState(false);

  const added = scheduled.addedItems || [];
  const cleared = scheduled.clearedDates || [];
  const firstFocusDate = added[0]?.date || cleared[0] || todayYmd;

  const handleUndo = async () => {
    setUndoing(true);
    onError(null);
    try {
      const res = await apiClient.undoCoachChatCalendar({
        messageId,
        date: todayYmd,
      });
      analytics.track('coach_chat_calendar_autolog', {
        addedCount: added.length,
        clearedCount: cleared.length,
        action: 'undo',
      });
      onSessionUpdated(res.messages, res.quota);
      if (res.nutritionDashboard) {
        onNutritionUpdated?.(res.nutritionDashboard);
      }
      onCalendarChanged?.();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : undefined;
      onError(message || pick('撤销排课失败，请前往日历调整', 'Could not undo — please adjust in Calendar.'));
    } finally {
      setUndoing(false);
    }
  };

  const handleBatchSyncIcu = async () => {
    if (syncingIcu || added.length === 0) return;
    setSyncingIcu(true);
    onError(null);
    try {
      const { syncToIntervals } = await import('../../services/intervalsSync');
      for (const item of added) {
        await syncToIntervals(item.workout, ftp, item.date, true);
      }
      setIcuSyncedDone(true);
      analytics.track('coach_chat_calendar_sync_icu', { count: added.length });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : undefined;
      onError(message || pick('同步至 Intervals.icu 失败', 'Failed to sync to Intervals.icu.'));
    } finally {
      setSyncingIcu(false);
    }
  };

  const summaryText =
    added.length > 1
      ? isEn
        ? `Added ${added.length} workouts to Calendar (${added[0].date.slice(5)} – ${added[added.length - 1].date.slice(5)})`
        : `已排入训练日历 · 共 ${added.length} 节课（${added[0].date.slice(5)} 至 ${added[added.length - 1].date.slice(5)}）`
      : added.length === 1
        ? isEn
          ? `Scheduled ${formatScheduleDateLabel(added[0].date, true)} · ${localizeWorkoutName(added[0].title, locale)} (${added[0].durationMin}m)`
          : `已排入 ${formatScheduleDateLabel(added[0].date, false)} 日历 · ${localizeWorkoutName(added[0].title, locale)}（${added[0].durationMin}m）`
        : isEn
          ? `Cleared scheduled ride (${cleared.map((d) => d.slice(5)).join(', ')})`
          : `已从日历移除排课（${cleared.map((d) => d.slice(5)).join('、')}）`;

  if (weekPlan && added.length >= 2 && !scheduled.undone) {
    return (
      <div className="space-y-1.5">
        <WeekPlanCard
          weekPlan={weekPlan}
          todayYmd={todayYmd}
          icuConnected={icuConnected}
          onSelectWorkout={onSelectWorkout}
          onSyncIcu={() => void handleBatchSyncIcu()}
          syncingIcu={syncingIcu}
          icuSyncedDone={icuSyncedDone}
          onUndo={() => void handleUndo()}
          undoing={undoing}
          undone={Boolean(scheduled.undone)}
        />
        {onGoCalendar && (
          <div className="flex justify-end pr-1">
            <button
              type="button"
              onClick={() => onGoCalendar(firstFocusDate)}
              className="text-[11px] font-medium text-[#D94E1F] hover:opacity-80 transition-opacity"
            >
              {pick('看日历 →', 'Calendar →')}
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="rounded-xl bg-white px-3 py-2.5 space-y-2 text-xs">
      {scheduled.undone ? (
        <span className="text-[#A1A1AA]">
          {pick('已撤销本次日历排课', 'Calendar update undone')}
        </span>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0 flex-wrap num-tabular">
              <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E] shrink-0" />
              <span className="font-medium text-[#18181B]">{summaryText}</span>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              {icuConnected &&
                added.length > 0 &&
                (icuSyncedDone ? (
                  <span className="text-[#15803D] font-medium">
                    {pick('✓ 已同步 ICU', '✓ Synced ICU')}
                  </span>
                ) : (
                  <button
                    type="button"
                    disabled={syncingIcu}
                    onClick={handleBatchSyncIcu}
                    className="text-[#52525B] hover:text-[#18181B] font-medium transition-colors disabled:opacity-50"
                  >
                    {syncingIcu ? pick('同步中…', 'Syncing…') : pick('同步 ICU', 'Sync ICU')}
                  </button>
                ))}
              {onGoCalendar && (
                <button
                  type="button"
                  onClick={() => onGoCalendar(firstFocusDate)}
                  className="text-[#D94E1F] hover:opacity-80 font-medium transition-opacity"
                >
                  {pick('看日历 →', 'Calendar →')}
                </button>
              )}
              <button
                type="button"
                disabled={undoing}
                onClick={handleUndo}
                className="text-[#71717A] hover:text-[#B42318] transition-colors disabled:opacity-50"
              >
                {undoing ? pick('撤销中…', 'Undoing…') : pick('撤销', 'Undo')}
              </button>
            </div>
          </div>

          {added.length > 0 && (
            <div className="max-h-[196px] overflow-y-auto divide-y divide-[#F5F5F2] border-t border-[#F2F2EE] pt-1">
              {added.map((entry) => (
                <button
                  key={entry.itemId}
                  type="button"
                  onClick={() => onSelectWorkout?.(entry.workout, entry.date)}
                  className="w-full py-1.5 px-1 rounded-md hover:bg-[#F7F7F5] flex items-center justify-between gap-2 text-left transition-colors"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-[11px] text-[#71717A] num-tabular shrink-0">
                      {formatScheduleDateLabel(entry.date, isEn)}
                    </span>
                    <span className="text-[12px] font-medium text-[#18181B] truncate">
                      {localizeWorkoutName(entry.title, locale)}
                    </span>
                  </div>
                  <span className="text-[11px] text-[#71717A] num-tabular shrink-0">
                    {formatDuration(entry.durationMin * 60, locale)} · {entry.npPct}%
                  </span>
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
