import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiClient } from '../services/apiClient';
import { analytics } from '../services/analytics';
import type {
  ActivityRecord,
  AthleteProfile,
  CustomFoodItem,
  DailyNutritionDashboard,
  MealSlot,
  NutritionGapFillPlan,
  NutritionGoal,
  RaceCarbLoadPlan,
} from '../types';
import { formatDuration } from '../types';

interface NutritionViewProps {
  profile: AthleteProfile;
  activities: ActivityRecord[];
  initialDate?: string;
  onOpenPro: (trigger?: string) => void;
}

const GOALS: Array<{ id: NutritionGoal; label: string; shortDelta: string }> = [
  { id: 'fat_loss', label: '科学减脂', shortDelta: '-350 kcal' },
  { id: 'maintain', label: '维持平衡', shortDelta: '0 缺口' },
  { id: 'performance', label: '备赛充碳', shortDelta: '+150 kcal' },
];

const MEAL_SLOTS: Array<{ id: MealSlot; label: string }> = [
  { id: 'breakfast', label: '早餐' },
  { id: 'lunch', label: '午餐' },
  { id: 'dinner', label: '晚餐' },
  { id: 'ride_fuel', label: '补给' },
  { id: 'snack', label: '加餐' },
];

const SLOT_LABEL: Record<MealSlot, string> = {
  breakfast: '早餐',
  lunch: '午餐',
  dinner: '晚餐',
  ride_fuel: '骑行补给',
  snack: '加餐',
};

const QUICK_FOOD_CHIPS = [
  '1条能量胶',
  '1瓶运动饮料',
  '1根香蕉',
  '2个水煮蛋',
  '1碗米饭',
  '150g鸡胸肉',
  '1杯无糖拿铁',
];

const CUSTOM_FOOD_PRESETS: Array<Omit<CustomFoodItem, 'id' | 'updatedAt'>> = [
  { name: '能量胶', unit: '条', kcal: 100, carbG: 25, proteinG: 0, fatG: 0 },
  { name: '米饭', unit: '碗', kcal: 230, carbG: 50, proteinG: 4.5, fatG: 0.5 },
  { name: '运动饮料', unit: '瓶', kcal: 140, carbG: 35, proteinG: 0, fatG: 0 },
  { name: '乳清蛋白粉', unit: '勺', kcal: 120, carbG: 3, proteinG: 24, fatG: 1.5 },
  { name: '鸡胸肉', unit: '100g', kcal: 133, carbG: 0, proteinG: 24, fatG: 3 },
  { name: '水煮蛋', unit: '个', kcal: 78, carbG: 1, proteinG: 6.5, fatG: 5.5 },
];

const QUICK_QUESTIONS = [
  '结合我今天已经吃的，下一顿怎么吃最合适？',
  '减脂期怎么控制缺口才不会掉 FTP？',
  '今天这趟骑行中应该怎么分配补碳？',
];

function getTodayYmd(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function shiftDate(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, (d || 1) + deltaDays);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

function formatCustomFoodChip(f: CustomFoodItem): string {
  return /^\d/.test(f.unit.trim()) ? `${f.unit.trim()}${f.name}` : `1${f.unit.trim()}${f.name}`;
}

export function NutritionView({ profile, activities, initialDate, onOpenPro }: NutritionViewProps) {
  const isPro = profile.membership === 'pro' || profile.membership === 'pro_race';

  const [selectedDate, setSelectedDate] = useState<string>(() => initialDate || getTodayYmd());
  useEffect(() => {
    if (initialDate && /^\d{4}-\d{2}-\d{2}$/.test(initialDate)) {
      setSelectedDate(initialDate);
    }
  }, [initialDate]);
  const [dashboard, setDashboard] = useState<DailyNutritionDashboard | null>(null);
  const [loading, setLoading] = useState(true);

  // Optional planned extra ride kJ for today (before syncing)
  const [showExtraRide, setShowExtraRide] = useState(false);
  const [extraKj, setExtraKj] = useState(0);
  const [extraMin, setExtraMin] = useState(60);

  // Meal input
  const [slot, setSlot] = useState<MealSlot>('lunch');
  const [mealText, setMealText] = useState('');
  const [loggingMeal, setLoggingMeal] = useState(false);

  // Custom Food Table state
  const [showCustomFoods, setShowCustomFoods] = useState(false);
  const [editingFoodId, setEditingFoodId] = useState<string | null>(null);
  const [foodName, setFoodName] = useState('');
  const [foodUnit, setFoodUnit] = useState('条');
  const [foodKcal, setFoodKcal] = useState('');
  const [foodCarb, setFoodCarb] = useState('');
  const [foodProtein, setFoodProtein] = useState('');
  const [foodFat, setFoodFat] = useState('');
  const [savingFood, setSavingFood] = useState(false);

  // AI flexible coach (Pro)
  const [aiQuestion, setAiQuestion] = useState('');
  const [aiAdvice, setAiAdvice] = useState('');
  const [askingAi, setAskingAi] = useState(false);

  // Reverse macro gap-filler & Race 3-day gram-level carb load card
  const [gapFill, setGapFill] = useState<NutritionGapFillPlan | null>(null);
  const [loadingGapFill, setLoadingGapFill] = useState(false);
  const [showRaceCarb, setShowRaceCarb] = useState(false);
  const [raceDurMin, setRaceDurMin] = useState(90);
  const [gelCarbG, setGelCarbG] = useState(30);
  const [raceCarbPlan, setRaceCarbPlan] = useState<RaceCarbLoadPlan | null>(null);
  const [loadingRaceCarb, setLoadingRaceCarb] = useState(false);

  const [error, setError] = useState<string | null>(null);

  const handleLoadGapFill = async () => {
    setLoadingGapFill(true);
    setError(null);
    try {
      const res = await apiClient.getNutritionGapFill({
        date: selectedDate,
        extraKj,
        extraMin,
      });
      analytics.track('nutrition_gap_fill', {
        ok: true,
        optionCount: res.plan.options.length,
      });
      setGapFill(res.plan);
    } catch (err: any) {
      analytics.track('nutrition_gap_fill', { ok: false });
      setError(err?.message || '倒推凑餐失败');
    } finally {
      setLoadingGapFill(false);
    }
  };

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
      setError(err?.message || '生成赛前充碳表失败');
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

  const loadDay = useCallback(
    async (dateStr: string, kj = extraKj, mins = extraMin) => {
      setLoading(true);
      setError(null);
      try {
        const res = await apiClient.getNutritionDay(dateStr, kj, mins);
        setDashboard(res.dashboard);
      } catch (e: any) {
        setError(e.message);
      } finally {
        setLoading(false);
      }
    },
    [extraKj, extraMin]
  );

  useEffect(() => {
    loadDay(selectedDate, extraKj, extraMin);
    setAiAdvice('');
  }, [selectedDate, profile.weightKg, profile.ftp, profile.gender]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleGoalChange = async (goal: NutritionGoal) => {
    setError(null);
    analytics.track('nutrition_goal_change', { goal });
    try {
      const res = await apiClient.updateNutritionGoal({
        goal,
        customDeficitKcal: null,
        date: selectedDate,
        extraKj,
        extraMin,
      });
      setDashboard(res.dashboard);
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
        extraMin,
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
    try {
      const res = await apiClient.deleteNutritionMeal({
        date: selectedDate,
        mealId,
        extraKj,
        extraMin,
      });
      setDashboard(res.dashboard);
    } catch (err: any) {
      setError(err.message);
    }
  };

  const resetFoodForm = () => {
    setEditingFoodId(null);
    setFoodName('');
    setFoodUnit('份');
    setFoodKcal('');
    setFoodCarb('');
    setFoodProtein('');
    setFoodFat('');
  };

  const handlePrefillFood = (preset: Omit<CustomFoodItem, 'id' | 'updatedAt'>) => {
    setEditingFoodId(null);
    setFoodName(preset.name);
    setFoodUnit(preset.unit);
    setFoodKcal(String(preset.kcal));
    setFoodCarb(String(preset.carbG));
    setFoodProtein(String(preset.proteinG));
    setFoodFat(String(preset.fatG));
  };

  const handleStartEditFood = (item: CustomFoodItem) => {
    setEditingFoodId(item.id);
    setFoodName(item.name);
    setFoodUnit(item.unit);
    setFoodKcal(String(item.kcal));
    setFoodCarb(String(item.carbG));
    setFoodProtein(String(item.proteinG));
    setFoodFat(String(item.fatG));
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
        unit: foodUnit.trim() || '份',
        kcal: Number(foodKcal) || 0,
        carbG: Number(foodCarb) || 0,
        proteinG: Number(foodProtein) || 0,
        fatG: Number(foodFat) || 0,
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
    try {
      const res = await apiClient.deleteCustomFood(foodId);
      setDashboard((prev) => (prev ? { ...prev, customFoods: res.customFoods } : prev));
      if (editingFoodId === foodId) resetFoodForm();
    } catch (err: any) {
      setError(err.message);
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
        extraMin,
      });
      analytics.track('nutrition_ai_advice', { isQuickQuestion: Boolean(customQ), isPro: true, ok: true });
      setAiAdvice(res.advice);
      setDashboard(res.dashboard);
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

  const appendChip = (chip: string) => {
    setMealText((prev) => (prev.trim() ? `${prev.trim()}、${chip}` : chip));
  };

  const customFoods = dashboard?.customFoods || [];
  const defaultQuickChips = useMemo(() => {
    const customNames = new Set(customFoods.map((f) => f.name.trim().toLowerCase()));
    return QUICK_FOOD_CHIPS.filter((chip) => {
      const lower = chip.toLowerCase();
      return !Array.from(customNames).some((cn) => lower.includes(cn));
    });
  }, [customFoods]);

  const budget = dashboard?.budget;
  const consumed = dashboard?.consumed;
  const remaining = dashboard?.remaining;

  return (
    <div className="space-y-4 sm:space-y-5">
      {/* Compact Top Control Bar: Goal Segmented Switcher + Date Nav */}
      <section className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div className="inline-grid grid-cols-3 p-1 rounded-xl bg-white border border-[#E5E4DF] gap-1">
          {GOALS.map((g) => {
            const active = (budget?.goal || 'maintain') === g.id;
            return (
              <button
                key={g.id}
                type="button"
                onClick={() => handleGoalChange(g.id)}
                className={`px-3 py-1.5 rounded-lg text-xs transition-colors flex items-center justify-center gap-1.5 ${
                  active
                    ? 'bg-[#111214] text-white font-semibold'
                    : 'text-[#5E626B] hover:text-[#111214]'
                }`}
              >
                <span>{g.label}</span>
                <span className={`hidden md:inline text-[10px] num-tabular ${active ? 'text-white/75' : 'text-[#8C9099]'}`}>
                  {g.shortDelta}
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center justify-between sm:justify-end gap-1.5">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setSelectedDate((d) => shiftDate(d, -1))}
              aria-label="前一天"
              className="w-8 h-8 rounded-lg bg-white hover:bg-[#FAF9F6] border border-[#E5E4DF] text-xs text-[#111214]"
            >
              ←
            </button>
            <input
              type="date"
              value={selectedDate}
              onChange={(e) => e.target.value && setSelectedDate(e.target.value)}
              className="px-2.5 h-8 rounded-lg bg-white border border-[#E5E4DF] text-xs text-[#111214] num-tabular"
            />
            <button
              type="button"
              onClick={() => setSelectedDate((d) => shiftDate(d, 1))}
              aria-label="后一天"
              className="w-8 h-8 rounded-lg bg-white hover:bg-[#FAF9F6] border border-[#E5E4DF] text-xs text-[#111214]"
            >
              →
            </button>
          </div>
          {selectedDate !== getTodayYmd() && (
            <button
              type="button"
              onClick={() => setSelectedDate(getTodayYmd())}
              className="px-2.5 h-8 rounded-lg bg-[#111214] text-white text-xs font-medium shrink-0"
            >
              今天
            </button>
          )}
        </div>
      </section>

      {/* Recent Ride Days Quick Chips */}
      {recentRideDates.length > 0 && (
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar text-[11px]">
          {recentRideDates.map((r) => (
            <button
              key={r.date}
              type="button"
              onClick={() => setSelectedDate(r.date)}
              className={`px-2.5 py-1 rounded-full border shrink-0 transition-colors num-tabular ${
                selectedDate === r.date
                  ? 'bg-[#111214] border-[#111214] text-white'
                  : 'bg-white border-[#E5E4DF] text-[#5E626B] hover:border-[#B8B6AE]'
              }`}
            >
              ⚡ {r.date.slice(5)} · {r.kj} kJ
            </button>
          ))}
        </div>
      )}

      {error && (
        <div className="p-3 rounded-xl bg-[#FEF2F0] border border-[#F5C2B3] text-xs text-[#B42318]">{error}</div>
      )}

      {loading && !dashboard ? (
        <div className="py-16 text-center text-sm text-[#8C9099]">正在计算热量预算…</div>
      ) : budget && consumed && remaining && dashboard ? (
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-5 items-start">
          {/* Left Primary Column: Screen-1 Calorie HUD + 3-Col Macros + Instant Meal Logger */}
          <div className="lg:col-span-7 bg-white border border-[#E5E4DF] rounded-2xl p-4 sm:p-6 space-y-4">
            {/* Calorie Balance HUD */}
            <div className="flex items-start justify-between gap-3 pb-3.5 border-b border-[#F1F0EB]">
              <div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-[11px] font-medium text-[#8C9099]">
                    {remaining.kcal >= 0 ? '剩余可摄入' : '超出预算'}
                  </span>
                  <span className="px-1.5 py-0.5 rounded bg-[#F6F6F3] border border-[#E5E4DF] text-[10px] text-[#5E626B]">
                    {budget.dayTypeLabel}
                  </span>
                </div>
                <div className="mt-1 flex items-baseline gap-1.5">
                  <span
                    className={`text-3xl sm:text-4xl font-bold num-tabular tracking-tight ${
                      remaining.kcal < 0 ? 'text-[#D94E1F]' : 'text-[#111214]'
                    }`}
                  >
                    {remaining.kcal >= 0 ? remaining.kcal.toLocaleString() : `+${Math.abs(remaining.kcal).toLocaleString()}`}
                  </span>
                  <span className="text-xs text-[#8C9099] num-tabular">kcal</span>
                </div>
                <div className="mt-1 text-[11px] text-[#8C9099] num-tabular">
                  日常 {budget.nonTrainingMidKcal} + 骑行 {budget.trainingKj}kJ
                  {budget.deltaKcal !== 0 ? ` ${budget.deltaKcal < 0 ? '−' : '+'} ${Math.abs(budget.deltaKcal)}` : ''} = 目标{' '}
                  <strong className="text-[#5E626B]">{budget.targetKcal}</strong>
                </div>
              </div>

              <div className="text-right text-xs space-y-1 num-tabular shrink-0">
                <div className="text-[#5E626B]">
                  已吃 <strong className="text-[#111214] text-sm">{consumed.kcal.toLocaleString()}</strong>
                  <span className="text-[#8C9099]"> / {budget.targetKcal.toLocaleString()}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowExtraRide((v) => !v)}
                  className="inline-flex items-center px-2 py-0.5 rounded-md bg-[#FAF9F6] hover:bg-[#F1F0EB] border border-[#E5E4DF] text-[11px] text-[#D94E1F] font-medium"
                >
                  {showExtraRide ? '收起预估' : '+ 预估骑行 kJ'}
                </button>
              </div>
            </div>

            {showExtraRide && (
              <div className="p-3 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] flex flex-wrap items-center gap-2.5 text-xs">
                <label className="flex items-center gap-1.5 text-[#5E626B]">
                  做功
                  <input
                    type="number"
                    min={0}
                    max={6000}
                    step={50}
                    value={extraKj}
                    onChange={(e) => setExtraKj(Math.max(0, Number(e.target.value) || 0))}
                    className="w-20 px-2 py-1 rounded-lg bg-white border border-[#E5E4DF] text-[#111214] num-tabular"
                  />
                  kJ
                </label>
                <label className="flex items-center gap-1.5 text-[#5E626B]">
                  时长
                  <input
                    type="number"
                    min={15}
                    max={600}
                    step={15}
                    value={extraMin}
                    onChange={(e) => setExtraMin(Math.max(15, Number(e.target.value) || 60))}
                    className="w-16 px-2 py-1 rounded-lg bg-white border border-[#E5E4DF] text-[#111214] num-tabular"
                  />
                  m
                </label>
                <button
                  type="button"
                  onClick={() => loadDay(selectedDate, extraKj, extraMin)}
                  className="px-3 py-1 rounded-lg bg-[#111214] text-white font-medium"
                >
                  重算
                </button>
              </div>
            )}

            {dashboard.dayActivities.length > 0 && (
              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                {dashboard.dayActivities.map((a) => (
                  <span
                    key={a.id}
                    className="px-2.5 py-1 rounded-lg bg-[#FAF9F6] border border-[#E5E4DF] text-[11px] text-[#5E626B] num-tabular shrink-0"
                  >
                    {a.name} · {formatDuration(a.movingSec)} · <strong className="text-[#111214]">{a.workKj} kJ</strong>
                  </span>
                ))}
              </div>
            )}

            {/* Compact 3-Column Macro Telemetry Strip */}
            <div className="grid grid-cols-3 gap-2 sm:gap-3">
              {[
                {
                  label: '碳水',
                  eaten: consumed.carbG,
                  target: budget.carbTargetG,
                  rem: remaining.carbG,
                  barColor: 'bg-[#D94E1F]',
                },
                {
                  label: '蛋白质',
                  eaten: consumed.proteinG,
                  target: budget.proteinTargetG,
                  rem: remaining.proteinG,
                  barColor: 'bg-[#111214]',
                },
                {
                  label: '脂肪',
                  eaten: consumed.fatG,
                  target: budget.fatTargetG,
                  rem: remaining.fatG,
                  barColor: 'bg-[#78716C]',
                },
              ].map((m) => {
                const pct = Math.min(100, Math.round((m.eaten / Math.max(1, m.target)) * 100));
                return (
                  <div key={m.label} className="p-2.5 rounded-xl bg-[#FAF9F6] border border-[#EFECE6] space-y-1.5">
                    <div className="flex items-center justify-between gap-1 text-[11px]">
                      <span className="font-semibold text-[#111214]">{m.label}</span>
                      <span className="text-[10px] text-[#8C9099] num-tabular">
                        {m.rem >= 0 ? `余${m.rem}g` : `超${Math.abs(m.rem)}g`}
                      </span>
                    </div>
                    <div className="h-1.5 rounded-full bg-[#E5E4DF] overflow-hidden">
                      <div className={`h-full rounded-full transition-all ${m.barColor}`} style={{ width: `${pct}%` }} />
                    </div>
                    <div className="text-[11px] num-tabular text-[#5E626B]">
                      <strong className="text-[#111214]">{m.eaten}</strong>/{m.target}g
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Instant Meal Logger — Elevated to Screen 1 */}
            <div className="pt-3 border-t border-[#F1F0EB] space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
                  {MEAL_SLOTS.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => setSlot(s.id)}
                      className={`px-2.5 py-1 rounded-full text-xs border shrink-0 transition-colors ${
                        slot === s.id
                          ? 'bg-[#111214] border-[#111214] text-white font-medium'
                          : 'bg-[#FAF9F6] border-[#E5E4DF] text-[#5E626B] hover:border-[#B8B6AE]'
                      }`}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={() => setShowCustomFoods((v) => !v)}
                  className={`px-2.5 py-1 rounded-full text-[11px] border shrink-0 transition-colors num-tabular ${
                    showCustomFoods
                      ? 'bg-[#111214] border-[#111214] text-white font-medium'
                      : 'bg-[#FAF9F6] border-[#D0CEC7] text-[#111214] hover:border-[#111214]'
                  }`}
                >
                  食物表 ({customFoods.length})
                </button>
              </div>

              {/* Expandable Custom Food Table */}
              {showCustomFoods && (
                <div className="p-3.5 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] space-y-3">
                  <div className="flex items-center justify-between gap-2 flex-wrap text-[11px]">
                    <span className="font-semibold text-[#111214]">自定义食物（优先匹配）</span>
                    <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
                      {CUSTOM_FOOD_PRESETS.map((p) => (
                        <button
                          key={p.name}
                          type="button"
                          onClick={() => handlePrefillFood(p)}
                          className="px-2 py-0.5 rounded bg-white hover:bg-[#F1F0EB] border border-[#E5E4DF] text-[#5E626B] shrink-0"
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
                      placeholder="名称（如迈胜胶）"
                      className="col-span-2 px-2.5 py-1.5 rounded-lg bg-white border border-[#E5E4DF] text-[#111214] focus:outline-none focus:border-[#111214]"
                    />
                    <input
                      type="text"
                      value={foodUnit}
                      onChange={(e) => setFoodUnit(e.target.value)}
                      placeholder="单位(条/碗)"
                      className="px-2.5 py-1.5 rounded-lg bg-white border border-[#E5E4DF] text-[#111214] focus:outline-none focus:border-[#111214]"
                    />
                    <input
                      type="number"
                      min={0}
                      max={3000}
                      required
                      value={foodKcal}
                      onChange={(e) => setFoodKcal(e.target.value)}
                      placeholder="kcal *"
                      className="px-2.5 py-1.5 rounded-lg bg-white border border-[#E5E4DF] text-[#111214] num-tabular focus:outline-none focus:border-[#111214]"
                    />
                    <input
                      type="number"
                      min={0}
                      max={500}
                      step="0.5"
                      value={foodCarb}
                      onChange={(e) => setFoodCarb(e.target.value)}
                      placeholder="碳水 g"
                      className="px-2.5 py-1.5 rounded-lg bg-white border border-[#E5E4DF] text-[#111214] num-tabular focus:outline-none focus:border-[#111214]"
                    />
                    <div className="flex gap-1">
                      <input
                        type="number"
                        min={0}
                        max={200}
                        step="0.5"
                        value={foodProtein}
                        onChange={(e) => setFoodProtein(e.target.value)}
                        placeholder="蛋g"
                        className="w-1/2 px-1.5 py-1.5 rounded-lg bg-white border border-[#E5E4DF] text-[#111214] num-tabular focus:outline-none focus:border-[#111214]"
                      />
                      <input
                        type="number"
                        min={0}
                        max={200}
                        step="0.5"
                        value={foodFat}
                        onChange={(e) => setFoodFat(e.target.value)}
                        placeholder="脂g"
                        className="w-1/2 px-1.5 py-1.5 rounded-lg bg-white border border-[#E5E4DF] text-[#111214] num-tabular focus:outline-none focus:border-[#111214]"
                      />
                    </div>
                    <div className="flex gap-1">
                      <button
                        type="submit"
                        disabled={savingFood || !foodName.trim()}
                        className="flex-1 py-1.5 px-2.5 rounded-lg bg-[#111214] text-white font-medium disabled:opacity-40"
                      >
                        {editingFoodId ? '更新' : '保存'}
                      </button>
                      {editingFoodId && (
                        <button
                          type="button"
                          onClick={resetFoodForm}
                          className="px-2 py-1.5 rounded-lg bg-white border border-[#E5E4DF] text-[#5E626B]"
                        >
                          ×
                        </button>
                      )}
                    </div>
                  </form>

                  {customFoods.length > 0 && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                      {customFoods.map((f) => (
                        <div
                          key={f.id}
                          className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-white border border-[#E5E4DF] text-xs"
                        >
                          <div className="min-w-0 truncate num-tabular">
                            <strong className="text-[#111214]">{f.name}</strong>
                            <span className="text-[#8C9099] text-[11px]"> /{f.unit} · {f.kcal}kcal</span>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0 text-[11px]">
                            <button
                              type="button"
                              onClick={() => appendChip(formatCustomFoodChip(f))}
                              className="px-1.5 py-0.5 rounded bg-[#FAF9F6] border border-[#E5E4DF] text-[#111214]"
                            >
                              +记
                            </button>
                            <button type="button" onClick={() => handleStartEditFood(f)} className="text-[#5E626B]">
                              改
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteCustomFood(f.id)}
                              className="text-[#8C9099] hover:text-[#B42318]"
                            >
                              删
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Single-Row Meal Input + Quick Tap Chips */}
              <form onSubmit={handleLogMeal} className="space-y-2.5">
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={mealText}
                    onChange={(e) => setMealText(e.target.value)}
                    placeholder={`记录${SLOT_LABEL[slot]}：如 1碗米饭、150g鸡胸肉…`}
                    className="flex-1 min-w-0 px-3.5 py-2.5 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-sm text-[#111214] placeholder-[#8C9099] focus:outline-none focus:bg-white focus:border-[#111214]"
                  />
                  <button
                    type="submit"
                    disabled={loggingMeal || !mealText.trim()}
                    className="px-4 py-2.5 rounded-xl bg-[#D94E1F] hover:bg-[#BF4117] text-white text-xs font-semibold shrink-0 disabled:opacity-45"
                  >
                    {loggingMeal ? '记录中…' : '记录'}
                  </button>
                </div>

                <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar text-[11px] pb-0.5">
                  {customFoods.map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => appendChip(formatCustomFoodChip(f))}
                      className="px-2.5 py-1 rounded-full bg-[#FFF9F7] hover:bg-[#FDEEE9] border border-[#F5C2B3] text-[#111214] font-medium num-tabular shrink-0"
                    >
                      + {formatCustomFoodChip(f)}
                    </button>
                  ))}
                  {defaultQuickChips.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => appendChip(c)}
                      className="px-2.5 py-1 rounded-full bg-[#FAF9F6] hover:bg-[#F1F0EB] border border-[#E5E4DF] text-[#5E626B] hover:text-[#111214] shrink-0"
                    >
                      + {c}
                    </button>
                  ))}
                </div>
              </form>
            </div>

            {/* Logged Meals List (shown cleanly when non-empty) */}
            {dashboard.meals.length > 0 && (
              <div className="divide-y divide-[#F1F0EB] pt-1 border-t border-[#F1F0EB]">
                {dashboard.meals.map((m) => (
                  <div key={m.id} className="py-3 space-y-1.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="px-1.5 py-0.5 rounded bg-[#F6F6F3] border border-[#E5E4DF] text-[10px] font-medium text-[#111214]">
                            {SLOT_LABEL[m.slot]}
                          </span>
                          <span className="text-xs sm:text-sm font-semibold text-[#111214]">{m.rawText}</span>
                        </div>
                        {m.aiNote && <div className="text-[11px] text-[#5E626B] mt-0.5">{m.aiNote}</div>}
                      </div>

                      <div className="flex items-center gap-2 text-xs num-tabular shrink-0">
                        <span className="font-bold text-[#111214]">{m.totalKcal} kcal</span>
                        <span className="hidden sm:inline text-[#5E626B]">
                          碳{m.carbG} · 蛋{m.proteinG} · 脂{m.fatG}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleDeleteMeal(m.id)}
                          className="text-[11px] text-[#8C9099] hover:text-[#B42318]"
                        >
                          删
                        </button>
                      </div>
                    </div>

                    {m.items.length > 0 && (
                      <div className="flex items-center gap-1 flex-wrap">
                        {m.items.map((it, idx) => (
                          <span
                            key={idx}
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] num-tabular ${
                              it.source === 'custom'
                                ? 'bg-[#FFF9F7] border-[#F5C2B3] text-[#111214]'
                                : 'bg-[#FAF9F6] border-[#E5E4DF] text-[#5E626B]'
                            }`}
                          >
                            {it.name}({it.portion}) · {it.kcal}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {/* Quiet Ride Fuelling Line */}
            {(budget.trainingKj > 0 || showExtraRide) && (
              <div className="px-3 py-2 rounded-xl bg-[#FFF9F7] border border-[#F5C2B3]/70 text-[11px] text-[#5E626B]">
                <strong className="text-[#D94E1F]">骑行补碳：</strong>
                {budget.rideFuelTip}
              </div>
            )}
          </div>

          {/* Right Secondary Column: Gap-Filler + AI Dietitian + Race Carb Table */}
          <div className="lg:col-span-5 space-y-4">
            {/* 1. Reverse Gram Gap-Filler */}
            <div className="bg-white border border-[#E5E4DF] rounded-2xl p-4 sm:p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-[#111214]">缺口克重凑餐</h3>
                  <p className="text-[11px] text-[#8C9099]">按今日剩余碳蛋脂倒推熟重 / 生重</p>
                </div>
                <button
                  type="button"
                  disabled={loadingGapFill}
                  onClick={handleLoadGapFill}
                  className="px-3 py-1.5 rounded-xl bg-[#111214] hover:bg-[#2A2C30] text-white text-xs font-medium shrink-0 disabled:opacity-50"
                >
                  {loadingGapFill ? '计算中…' : gapFill ? '重新凑餐' : '一键凑餐'}
                </button>
              </div>

              {gapFill && (
                <div className="space-y-2.5 pt-1">
                  <div className="text-xs font-medium text-[#111214] bg-[#FAF9F6] border border-[#E5E4DF] rounded-xl px-3 py-2 num-tabular">
                    {gapFill.headline}
                  </div>
                  {gapFill.options.map((opt, idx) => (
                    <div
                      key={idx}
                      className="p-3 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] space-y-2 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <span className="font-semibold text-[#111214]">{opt.title}</span>
                        <span className="text-[10px] text-[#5E626B] num-tabular">
                          {opt.totalKcal}kcal · 碳{opt.totalCarbG}g · 蛋{opt.totalProteinG}g
                        </span>
                      </div>
                      <div className="space-y-1">
                        {opt.items.map((it, j) => (
                          <div
                            key={j}
                            className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-white border border-[#F1F0EB] num-tabular"
                          >
                            <span className="text-[#111214] font-medium">
                              {it.name}
                              <span className="text-[#D94E1F] font-semibold ml-1">{it.portionLabel}</span>
                            </span>
                            <span className="text-[11px] text-[#5E626B]">{it.kcal} kcal</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* 2. AI Flexible Nutrition Coach (Pro) — Zero Upsell Wall */}
            <div className="bg-white border border-[#E5E4DF] rounded-2xl p-4 sm:p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h2 className="text-sm font-bold text-[#111214]">AI 灵活营养师</h2>
                  <span className="px-1.5 py-0.5 rounded bg-[#111214] text-white text-[10px] font-semibold">
                    PRO
                  </span>
                </div>
                <button
                  type="button"
                  disabled={askingAi}
                  onClick={() => handleAskAi()}
                  className={`px-3 py-1.5 rounded-xl text-white text-xs font-medium shrink-0 disabled:opacity-50 ${
                    isPro ? 'bg-[#111214] hover:bg-[#2A2C30]' : 'bg-[#D94E1F] hover:bg-[#BF4117]'
                  }`}
                >
                  {askingAi ? '分析中…' : isPro ? '点评今日饮食' : 'Pro 解锁'}
                </button>
              </div>

              {aiAdvice && (
                <div className="p-3.5 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-xs text-[#111214] leading-relaxed whitespace-pre-line">
                  {aiAdvice}
                </div>
              )}

              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                {QUICK_QUESTIONS.map((q) => (
                  <button
                    key={q}
                    type="button"
                    disabled={askingAi}
                    onClick={() => handleAskAi(q)}
                    className="px-2.5 py-1 rounded-full bg-[#FAF9F6] hover:bg-[#F1F0EB] border border-[#E5E4DF] text-[11px] text-[#5E626B] hover:text-[#111214] shrink-0 transition-colors"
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
                  placeholder={isPro ? '如：今晚吃清汤火锅怎么点？' : '提问下一顿外卖 / 聚餐搭配（Pro）'}
                  className="flex-1 min-w-0 px-3 py-2 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-xs text-[#111214] focus:outline-none focus:border-[#111214]"
                />
                <button
                  type="submit"
                  disabled={askingAi}
                  className="px-3.5 py-2 rounded-xl bg-[#D94E1F] hover:bg-[#BF4117] text-white text-xs font-medium shrink-0 disabled:opacity-50"
                >
                  {isPro ? '问 AI' : '解锁'}
                </button>
              </form>
            </div>

            {/* 3. Race-Week 3-Day Carb & Gel Calculator */}
            <div className="bg-white border border-[#E5E4DF] rounded-2xl p-4 sm:p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-[#111214]">赛前 3 天充碳 & 补胶表</h3>
                  <p className="text-[11px] text-[#8C9099] num-tabular">按 {profile.weightKg}kg 量化克重与补胶节点</p>
                </div>
                <button
                  type="button"
                  disabled={loadingRaceCarb}
                  onClick={() => {
                    setShowRaceCarb(true);
                    handleLoadRaceCarb(raceDurMin, gelCarbG);
                  }}
                  className="px-3 py-1.5 rounded-xl bg-[#FAF9F6] hover:bg-[#F1F0EB] border border-[#E5E4DF] text-[#111214] text-xs font-medium shrink-0"
                >
                  {loadingRaceCarb ? '计算中…' : raceCarbPlan ? '刷新' : '生成克重表'}
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2 text-xs">
                <label className="flex items-center justify-between gap-1.5 px-2.5 py-1.5 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF]">
                  <span className="text-[11px] text-[#5E626B]">完赛(分)</span>
                  <input
                    type="number"
                    min={30}
                    max={480}
                    step={15}
                    value={raceDurMin}
                    onChange={(e) => setRaceDurMin(Number(e.target.value) || 90)}
                    className="w-14 text-right bg-transparent font-semibold text-[#111214] num-tabular focus:outline-none"
                  />
                </label>
                <label className="flex items-center justify-between gap-1.5 px-2.5 py-1.5 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF]">
                  <span className="text-[11px] text-[#5E626B]">单胶碳(g)</span>
                  <input
                    type="number"
                    min={20}
                    max={50}
                    step={5}
                    value={gelCarbG}
                    onChange={(e) => setGelCarbG(Number(e.target.value) || 30)}
                    className="w-12 text-right bg-transparent font-semibold text-[#111214] num-tabular focus:outline-none"
                  />
                </label>
              </div>

              {showRaceCarb && raceCarbPlan && (
                <div className="space-y-2.5 text-xs pt-1">
                  <div className="divide-y divide-[#F1F0EB] border border-[#E5E4DF] rounded-xl overflow-hidden">
                    {raceCarbPlan.days.map((d, idx) => (
                      <div key={idx} className="p-2.5 bg-[#FAF9F6]/60 space-y-0.5">
                        <div className="flex items-center justify-between gap-2 num-tabular">
                          <span className="font-semibold text-[#111214]">{d.dayLabel}</span>
                          <span className="text-[#D94E1F] font-semibold">
                            碳 {d.carbG}g · 蛋 {d.proteinG}g · 脂 {d.fatG}g
                          </span>
                        </div>
                        <div className="text-[11px] text-[#5E626B]">{d.focus}</div>
                      </div>
                    ))}
                  </div>

                  <div className="p-3 rounded-xl bg-[#FFF9F7] border border-[#F5C2B3] space-y-1">
                    <div className="font-semibold text-[#111214] num-tabular">
                      赛中带 {raceCarbPlan.gelPlan.recommendedGels} 根胶（~{raceCarbPlan.gelPlan.carbPerHourG}g/h）
                    </div>
                    <ul className="space-y-0.5 text-[11px] text-[#3C3F46]">
                      {raceCarbPlan.gelPlan.schedule.map((line, i) => (
                        <li key={i}>• {line}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}
            </div>
          </div>
        </section>
      ) : null}
    </div>
  );
}
