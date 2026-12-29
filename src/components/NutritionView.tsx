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
  onOpenPro: (trigger?: string) => void;
}

const GOALS: Array<{ id: NutritionGoal; label: string; hint: string }> = [
  { id: 'fat_loss', label: '科学减脂', hint: '休息/有氧 -350，质量/长骑自动收窄护功' },
  { id: 'maintain', label: '维持平衡', hint: '0 缺口 · 精准匹配日常 + 实测骑行 kJ' },
  { id: 'performance', label: '备赛充碳', hint: '+100~200 kcal 轻盈余 · 糖原与恢复优先' },
];

const MEAL_SLOTS: Array<{ id: MealSlot; label: string }> = [
  { id: 'breakfast', label: '早餐' },
  { id: 'lunch', label: '午餐' },
  { id: 'dinner', label: '晚餐' },
  { id: 'ride_fuel', label: '骑行补给' },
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

export function NutritionView({ profile, activities, onOpenPro }: NutritionViewProps) {
  const isPro = profile.membership === 'pro' || profile.membership === 'pro_race';

  const [selectedDate, setSelectedDate] = useState<string>(() => getTodayYmd());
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
    <div className="space-y-6">
      {/* Header + Date Selector */}
      <section className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <h1 className="font-editorial text-2xl sm:text-3xl font-bold text-[#111214]">每日营养与热量追踪</h1>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => setSelectedDate((d) => shiftDate(d, -1))}
            className="px-2.5 py-1.5 rounded-lg bg-white hover:bg-[#FAF9F6] border border-[#E5E4DF] text-xs text-[#111214]"
          >
            ←
          </button>
          <input
            type="date"
            value={selectedDate}
            onChange={(e) => e.target.value && setSelectedDate(e.target.value)}
            className="px-3 py-1.5 rounded-lg bg-white border border-[#E5E4DF] text-xs text-[#111214] num-tabular"
          />
          <button
            type="button"
            onClick={() => setSelectedDate((d) => shiftDate(d, 1))}
            className="px-2.5 py-1.5 rounded-lg bg-white hover:bg-[#FAF9F6] border border-[#E5E4DF] text-xs text-[#111214]"
          >
            →
          </button>
          {selectedDate !== getTodayYmd() && (
            <button
              type="button"
              onClick={() => setSelectedDate(getTodayYmd())}
              className="px-3 py-1.5 rounded-lg bg-[#111214] text-white text-xs font-medium"
            >
              回到今天
            </button>
          )}
        </div>
      </section>

      {/* Quick switch to recent synced ride days */}
      {recentRideDates.length > 0 && (
        <div className="flex items-center gap-2 flex-wrap text-[11px]">
          <span className="text-[#8C9099]">查看近期骑行日消耗：</span>
          {recentRideDates.map((r) => (
            <button
              key={r.date}
              type="button"
              onClick={() => setSelectedDate(r.date)}
              className={`px-2.5 py-1 rounded-full border transition-colors num-tabular ${
                selectedDate === r.date
                  ? 'bg-[#111214] border-[#111214] text-white'
                  : 'bg-white border-[#E5E4DF] text-[#5E626B] hover:border-[#B8B6AE]'
              }`}
            >
              {r.date} · {r.kj} kJ
            </button>
          ))}
        </div>
      )}

      {/* Goal Mode Selector */}
      <section className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {GOALS.map((g) => {
          const active = budget?.goal === g.id;
          return (
            <button
              key={g.id}
              type="button"
              onClick={() => handleGoalChange(g.id)}
              className={`text-left p-4 rounded-2xl border transition-all ${
                active
                  ? 'bg-white border-[#D94E1F] ring-1 ring-[#D94E1F]'
                  : 'bg-white border-[#E5E4DF] hover:border-[#B8B6AE]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-bold text-[#111214]">{g.label}</span>
                {active && (
                  <span className="px-2 py-0.5 rounded-full bg-[#D94E1F]/10 text-[#D94E1F] text-[10px] font-semibold">
                    当前目标
                  </span>
                )}
              </div>
              <p className="text-[11px] text-[#5E626B] mt-1">{g.hint}</p>
            </button>
          );
        })}
      </section>

      {error && (
        <div className="p-3.5 rounded-xl bg-[#FEF2F0] border border-[#F5C2B3] text-xs text-[#B42318]">{error}</div>
      )}

      {loading && !dashboard ? (
        <div className="py-16 text-center text-sm text-[#8C9099]">正在计算当日热量与营养预算…</div>
      ) : budget && consumed && remaining ? (
        <>
          {/* Main 2-Column Split: Left Budget & Macros / Right AI Flexible Coach (Pro) */}
          <section className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Left: Daily Balance + Macros */}
            <div className="lg:col-span-7 bg-white border border-[#E5E4DF] rounded-2xl p-6 space-y-5">
              <div className="flex items-start justify-between gap-4 flex-wrap pb-4 border-b border-[#F1F0EB]">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-[#8C9099]">今日还能吃（剩余热量）</span>
                    <span className="px-2 py-0.5 rounded-md bg-[#F6F6F3] border border-[#E5E4DF] text-[10px] text-[#5E626B]">
                      {budget.dayTypeLabel}
                    </span>
                  </div>
                  <div className="mt-1.5 flex items-baseline gap-2">
                    <span
                      className={`text-4xl font-bold num-tabular ${
                        remaining.kcal < 0 ? 'text-[#D94E1F]' : 'text-[#111214]'
                      }`}
                    >
                      {remaining.kcal >= 0 ? remaining.kcal.toLocaleString() : `+${Math.abs(remaining.kcal).toLocaleString()}`}
                    </span>
                    <span className="text-xs text-[#5E626B] font-medium">
                      {remaining.kcal >= 0 ? 'kcal 剩余' : 'kcal 超出预算'}
                    </span>
                  </div>
                </div>

                <div className="text-right text-xs space-y-1 num-tabular">
                  <div className="text-[#5E626B]">
                    今日目标 <strong className="text-[#111214]">{budget.targetKcal.toLocaleString()}</strong> kcal
                  </div>
                  <div className="text-[#8C9099]">
                    已摄入 <strong className="text-[#111214]">{consumed.kcal.toLocaleString()}</strong> kcal
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowExtraRide((v) => !v)}
                    className="text-[11px] text-[#D94E1F] hover:underline font-medium"
                  >
                    {showExtraRide ? '收起手动加骑行' : '+ 临时估算今日额外骑行 kJ'}
                  </button>
                </div>
              </div>

              {showExtraRide && (
                <div className="p-3.5 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] flex flex-wrap items-center gap-3 text-xs">
                  <label className="flex items-center gap-1.5 text-[#5E626B]">
                    预计骑行做功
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
                    分钟
                  </label>
                  <button
                    type="button"
                    onClick={() => loadDay(selectedDate, extraKj, extraMin)}
                    className="px-3 py-1.5 rounded-lg bg-[#111214] text-white font-medium"
                  >
                    重新计算预算
                  </button>
                </div>
              )}

              {/* Formula breakdown */}
              <div className="p-3.5 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] space-y-2 text-xs">
                <div className="flex items-center gap-2 flex-wrap num-tabular text-[#111214]">
                  <span>日常估算 {budget.nonTrainingMidKcal}</span>
                  <span className="text-[#8C9099]">+</span>
                  <span className="font-semibold">骑行消耗 {budget.trainingKj} kJ</span>
                  {budget.deltaKcal !== 0 && (
                    <>
                      <span className="text-[#8C9099]">{budget.deltaKcal < 0 ? '−' : '+'}</span>
                      <span className="text-[#D94E1F] font-semibold">
                        {budget.goalLabel} {Math.abs(budget.deltaKcal)}
                      </span>
                    </>
                  )}
                  <span className="text-[#8C9099]">=</span>
                  <span className="font-bold">{budget.targetKcal} kcal</span>
                </div>
                <div className="text-[11px] text-[#5E626B] leading-relaxed">
                  <strong>来源：</strong>
                  {budget.workSource} · {budget.deficitExplanation}
                </div>
                {dashboard.dayActivities.length > 0 && (
                  <div className="flex items-center gap-1.5 flex-wrap pt-1">
                    {dashboard.dayActivities.map((a) => (
                      <span
                        key={a.id}
                        className="px-2 py-0.5 rounded-md bg-white border border-[#E5E4DF] text-[10px] text-[#5E626B] num-tabular"
                      >
                        {a.name} · {formatDuration(a.movingSec)} · {a.workKj} kJ
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {/* 3 Macro Progress Bars */}
              <div className="space-y-3.5">
                {[
                  {
                    label: '碳水化合物',
                    sub: `${budget.carbGPerKg} g/kg`,
                    eaten: consumed.carbG,
                    target: budget.carbTargetG,
                    rem: remaining.carbG,
                    barColor: 'bg-[#D94E1F]',
                  },
                  {
                    label: '蛋白质',
                    sub: `${budget.proteinLowG}–${budget.proteinHighG} g 推荐`,
                    eaten: consumed.proteinG,
                    target: budget.proteinTargetG,
                    rem: remaining.proteinG,
                    barColor: 'bg-[#111214]',
                  },
                  {
                    label: '脂肪',
                    sub: `${budget.fatLowG}–${budget.fatHighG} g 推荐`,
                    eaten: consumed.fatG,
                    target: budget.fatTargetG,
                    rem: remaining.fatG,
                    barColor: 'bg-[#78716C]',
                  },
                ].map((m) => {
                  const pct = Math.min(100, Math.round((m.eaten / Math.max(1, m.target)) * 100));
                  return (
                    <div key={m.label} className="space-y-1.5">
                      <div className="flex items-baseline justify-between text-xs">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-[#111214]">{m.label}</span>
                          <span className="text-[11px] text-[#8C9099] num-tabular">{m.sub}</span>
                        </div>
                        <div className="num-tabular text-[#5E626B]">
                          <strong className="text-[#111214]">{m.eaten}</strong> / {m.target} g
                          <span className="ml-2 text-[11px] text-[#8C9099]">
                            ({m.rem >= 0 ? `余 ${m.rem}g` : `超 ${Math.abs(m.rem)}g`})
                          </span>
                        </div>
                      </div>
                      <div className="h-2 rounded-full bg-[#EFECE6] overflow-hidden">
                        <div className={`h-full rounded-full transition-all ${m.barColor}`} style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* On-bike carbohydrate fuelling callout */}
              <div className="p-3.5 rounded-xl bg-[#FFF9F7] border border-[#F5C2B3]/70 text-xs text-[#5E626B] leading-relaxed">
                <span className="font-semibold text-[#D94E1F]">训练中补碳建议：</span>
                {budget.rideFuelTip}
              </div>
            </div>

            {/* Right: AI Flexible Nutrition Coach (Pro) */}
            <div className="lg:col-span-5 bg-white border border-[#E5E4DF] rounded-2xl p-6 flex flex-col justify-between gap-4">
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="font-editorial text-lg font-semibold text-[#111214]">AI 灵活营养师</h2>
                      <span className="px-2 py-0.5 rounded-full bg-[#111214] text-white text-[10px] font-semibold tracking-wide">
                        PRO
                      </span>
                    </div>
                    <p className="text-[11px] text-[#8C9099] mt-0.5">
                      结合今日骑行消耗、减脂/备赛目标与已吃餐食动态给建议
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={askingAi}
                    onClick={() => handleAskAi()}
                    className={`px-3.5 py-1.5 rounded-xl text-white text-xs font-medium shrink-0 disabled:opacity-50 ${
                      isPro ? 'bg-[#111214] hover:bg-[#2A2C30]' : 'bg-[#D94E1F] hover:bg-[#BF4117]'
                    }`}
                  >
                    {askingAi ? '分析中…' : isPro ? '生成分析' : 'Pro 解锁'}
                  </button>
                </div>

                {!isPro ? (
                  <div className="p-4 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] space-y-3">
                    <p className="text-xs text-[#5E626B] leading-relaxed">
                      升级 Pro 后解锁 AI 灵活营养师：根据今日实测骑行 kJ、减脂/备赛缺口与已记餐食，实时给出下一顿中餐/外卖搭配与赛前充碳策略，同时支持复杂餐食 AI 自动拆解。
                    </p>
                    <button
                      type="button"
                      onClick={() => onOpenPro('nutrition_ai_card')}
                      className="px-4 py-2 rounded-xl bg-[#D94E1F] hover:bg-[#BF4117] text-white text-xs font-medium transition-colors"
                    >
                      升级 Pro 启用 AI 营养师 →
                    </button>
                  </div>
                ) : aiAdvice ? (
                  <div className="p-4 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-xs text-[#111214] leading-relaxed whitespace-pre-line">
                    {aiAdvice}
                  </div>
                ) : (
                  <div className="p-4 rounded-xl bg-[#FAF9F6] border border-dashed border-[#D0CEC7] text-xs text-[#5E626B] leading-relaxed">
                    记录几顿饭后点击「生成分析」，或直接下方提问——例如晚上聚餐怎么吃、明天有强度课今晚要不要加碳、减脂期饿了吃什么不掉功率。
                  </div>
                )}

                <div className="flex items-center gap-1.5 flex-wrap">
                  {QUICK_QUESTIONS.map((q) => (
                    <button
                      key={q}
                      type="button"
                      disabled={askingAi}
                      onClick={() => handleAskAi(q)}
                      className="px-2.5 py-1 rounded-full bg-[#FAF9F6] hover:bg-[#F1F0EB] border border-[#E5E4DF] text-[11px] text-[#5E626B] hover:text-[#111214] transition-colors"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleAskAi(undefined, 'nutrition_ai_form');
                }}
                className="flex gap-2 pt-2 border-t border-[#F1F0EB]"
              >
                <input
                  type="text"
                  value={aiQuestion}
                  onChange={(e) => setAiQuestion(e.target.value)}
                  placeholder={isPro ? '自由提问：如“今晚吃清汤火锅怎么点？”' : 'Pro 会员专属：解锁后可自由提问饮食搭配'}
                  className="flex-1 px-3 py-2 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-xs text-[#111214] focus:outline-none focus:border-[#111214]"
                />
                <button
                  type="submit"
                  disabled={askingAi}
                  className="px-3.5 py-2 rounded-xl bg-[#D94E1F] hover:bg-[#BF4117] text-white text-xs font-medium shrink-0 disabled:opacity-50"
                >
                  {isPro ? '问 AI' : '解锁 Pro'}
                </button>
              </form>
            </div>
          </section>

          {/* Meal Input, Custom Food Library & Today's Food Log */}
          <section className="bg-white border border-[#E5E4DF] rounded-2xl p-6 space-y-5">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div className="flex items-center gap-3 flex-wrap">
                <h2 className="font-editorial text-lg font-semibold text-[#111214]">记录今天吃了什么</h2>
                <button
                  type="button"
                  onClick={() => setShowCustomFoods((v) => !v)}
                  className={`px-3 py-1 rounded-full text-xs border transition-colors ${
                    showCustomFoods
                      ? 'bg-[#111214] border-[#111214] text-white font-medium'
                      : 'bg-[#FAF9F6] border-[#D0CEC7] text-[#111214] hover:border-[#111214]'
                  }`}
                >
                  我的自定义食物表 ({customFoods.length})
                </button>
              </div>

              <div className="flex items-center gap-1.5 flex-wrap">
                {MEAL_SLOTS.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => setSlot(s.id)}
                    className={`px-3 py-1 rounded-full text-xs border transition-colors ${
                      slot === s.id
                        ? 'bg-[#111214] border-[#111214] text-white font-medium'
                        : 'bg-[#FAF9F6] border-[#E5E4DF] text-[#5E626B] hover:border-[#B8B6AE]'
                    }`}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Expandable Custom Food Library Manager */}
            {showCustomFoods && (
              <div className="p-4 rounded-2xl bg-[#FAF9F6] border border-[#E5E4DF] space-y-4">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div>
                    <div className="text-xs font-semibold text-[#111214]">
                      自定义食物热量表（记录时最高优先级取值）
                    </div>
                    <div className="text-[11px] text-[#5E626B] mt-0.5">
                      保存你常吃的能量胶、米饭、蛋白粉或外卖热量；记录餐食时优先匹配本表，再处理其余食物。
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 flex-wrap text-[11px]">
                    <span className="text-[#8C9099]">常用模板：</span>
                    {CUSTOM_FOOD_PRESETS.map((p) => (
                      <button
                        key={p.name}
                        type="button"
                        onClick={() => handlePrefillFood(p)}
                        className="px-2 py-0.5 rounded-md bg-white hover:bg-[#F1F0EB] border border-[#E5E4DF] text-[#5E626B] hover:text-[#111214]"
                      >
                        {p.name}
                      </button>
                    ))}
                  </div>
                </div>

                <form onSubmit={handleSaveCustomFood} className="grid grid-cols-2 sm:grid-cols-7 gap-2 items-end text-xs">
                  <label className="col-span-2 sm:col-span-2 space-y-1">
                    <span className="block text-[10px] text-[#5E626B]">食物名称 *</span>
                    <input
                      type="text"
                      required
                      value={foodName}
                      onChange={(e) => setFoodName(e.target.value)}
                      placeholder="如：迈胜能量胶 / 米饭"
                      className="w-full px-2.5 py-1.5 rounded-lg bg-white border border-[#E5E4DF] text-[#111214] focus:outline-none focus:border-[#111214]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="block text-[10px] text-[#5E626B]">单位</span>
                    <input
                      type="text"
                      value={foodUnit}
                      onChange={(e) => setFoodUnit(e.target.value)}
                      placeholder="条 / 碗 / 100g"
                      className="w-full px-2.5 py-1.5 rounded-lg bg-white border border-[#E5E4DF] text-[#111214] focus:outline-none focus:border-[#111214]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="block text-[10px] text-[#5E626B]">热量 (kcal) *</span>
                    <input
                      type="number"
                      min={0}
                      max={3000}
                      required
                      value={foodKcal}
                      onChange={(e) => setFoodKcal(e.target.value)}
                      placeholder="100"
                      className="w-full px-2.5 py-1.5 rounded-lg bg-white border border-[#E5E4DF] text-[#111214] num-tabular focus:outline-none focus:border-[#111214]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="block text-[10px] text-[#5E626B]">碳水 (g)</span>
                    <input
                      type="number"
                      min={0}
                      max={500}
                      step="0.5"
                      value={foodCarb}
                      onChange={(e) => setFoodCarb(e.target.value)}
                      placeholder="25"
                      className="w-full px-2.5 py-1.5 rounded-lg bg-white border border-[#E5E4DF] text-[#111214] num-tabular focus:outline-none focus:border-[#111214]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="block text-[10px] text-[#5E626B]">蛋白 / 脂肪 (g)</span>
                    <div className="flex gap-1">
                      <input
                        type="number"
                        min={0}
                        max={200}
                        step="0.5"
                        value={foodProtein}
                        onChange={(e) => setFoodProtein(e.target.value)}
                        placeholder="蛋"
                        className="w-1/2 px-2 py-1.5 rounded-lg bg-white border border-[#E5E4DF] text-[#111214] num-tabular focus:outline-none focus:border-[#111214]"
                      />
                      <input
                        type="number"
                        min={0}
                        max={200}
                        step="0.5"
                        value={foodFat}
                        onChange={(e) => setFoodFat(e.target.value)}
                        placeholder="脂"
                        className="w-1/2 px-2 py-1.5 rounded-lg bg-white border border-[#E5E4DF] text-[#111214] num-tabular focus:outline-none focus:border-[#111214]"
                      />
                    </div>
                  </label>
                  <div className="flex gap-1.5">
                    <button
                      type="submit"
                      disabled={savingFood || !foodName.trim()}
                      className="flex-1 py-1.5 px-3 rounded-lg bg-[#111214] hover:bg-[#2A2C30] text-white font-medium disabled:opacity-40"
                    >
                      {editingFoodId ? '更新' : '保存'}
                    </button>
                    {editingFoodId && (
                      <button
                        type="button"
                        onClick={resetFoodForm}
                        className="px-2 py-1.5 rounded-lg bg-white border border-[#E5E4DF] text-[#5E626B]"
                      >
                        取消
                      </button>
                    )}
                  </div>
                </form>

                {customFoods.length > 0 ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 pt-1">
                    {customFoods.map((f) => (
                      <div
                        key={f.id}
                        className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-white border border-[#E5E4DF] text-xs"
                      >
                        <div className="min-w-0">
                          <div className="font-semibold text-[#111214] truncate">
                            {f.name}{' '}
                            <span className="font-normal text-[11px] text-[#8C9099]">/ {f.unit}</span>
                          </div>
                          <div className="text-[11px] text-[#5E626B] num-tabular mt-0.5">
                            {f.kcal} kcal · 碳 {f.carbG}g · 蛋 {f.proteinG}g · 脂 {f.fatG}g
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0 text-[11px]">
                          <button
                            type="button"
                            onClick={() => appendChip(formatCustomFoodChip(f))}
                            className="px-2 py-0.5 rounded-md bg-[#FAF9F6] hover:bg-[#F1F0EB] border border-[#E5E4DF] text-[#111214]"
                          >
                            +记
                          </button>
                          <button
                            type="button"
                            onClick={() => handleStartEditFood(f)}
                            className="text-[#5E626B] hover:text-[#111214]"
                          >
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
                ) : (
                  <div className="text-[11px] text-[#8C9099]">
                    暂无自定义食物，点上方「常用模板」或直接输入食物包装上的营养成分表保存即可。
                  </div>
                )}
              </div>
            )}

            <form onSubmit={handleLogMeal} className="space-y-3">
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={mealText}
                  onChange={(e) => setMealText(e.target.value)}
                  placeholder="例如：2条能量胶、1碗米饭、2个水煮蛋、150g鸡胸肉"
                  className="flex-1 px-4 py-2.5 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-sm text-[#111214] placeholder-[#8C9099] focus:outline-none focus:border-[#111214]"
                />
                <button
                  type="submit"
                  disabled={loggingMeal || !mealText.trim()}
                  className="px-5 py-2.5 rounded-xl bg-[#111214] hover:bg-[#2A2C30] text-white text-xs font-medium shrink-0 disabled:opacity-45"
                >
                  {loggingMeal ? '计算记录中…' : isPro ? '记录并计算' : '记录餐食'}
                </button>
              </div>

              <div className="flex items-center gap-1.5 flex-wrap text-[11px]">
                <span className="text-[#8C9099]">快捷点选：</span>
                {customFoods.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => appendChip(formatCustomFoodChip(f))}
                    className="px-2.5 py-1 rounded-full bg-[#FFF9F7] hover:bg-[#FDEEE9] border border-[#F5C2B3] text-[#111214] font-medium num-tabular"
                    title={`自定义食物：${f.kcal} kcal / ${f.unit}`}
                  >
                    + {formatCustomFoodChip(f)} · {f.kcal}kcal
                  </button>
                ))}
                {defaultQuickChips.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => appendChip(c)}
                    className="px-2.5 py-1 rounded-full bg-[#FAF9F6] hover:bg-[#F1F0EB] border border-[#E5E4DF] text-[#5E626B] hover:text-[#111214]"
                  >
                    + {c}
                  </button>
                ))}
              </div>
            </form>

            {/* Logged meals list */}
            <div className="pt-2 border-t border-[#F1F0EB]">
              {dashboard.meals.length === 0 ? (
                <div className="py-8 text-center text-xs text-[#8C9099]">
                  {selectedDate} 还没有饮食记录，在上方输入吃了什么即可自动计算热量与碳蛋脂。
                </div>
              ) : (
                <div className="divide-y divide-[#F1F0EB]">
                  {dashboard.meals.map((m) => (
                    <div key={m.id} className="py-4 space-y-2">
                      <div className="flex items-start justify-between gap-3 flex-wrap">
                        <div>
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="px-2 py-0.5 rounded-md bg-[#F6F6F3] border border-[#E5E4DF] text-[10px] font-medium text-[#111214]">
                              {SLOT_LABEL[m.slot]}
                            </span>
                            <span className="text-sm font-semibold text-[#111214]">{m.rawText}</span>
                          </div>
                          {m.aiNote && <div className="text-[11px] text-[#5E626B] mt-1">{m.aiNote}</div>}
                        </div>

                        <div className="flex items-center gap-3 text-xs num-tabular shrink-0">
                          <span className="font-bold text-[#111214]">{m.totalKcal} kcal</span>
                          <span className="text-[#5E626B]">
                            碳 {m.carbG}g · 蛋 {m.proteinG}g · 脂 {m.fatG}g
                          </span>
                          <button
                            type="button"
                            onClick={() => handleDeleteMeal(m.id)}
                            className="text-[11px] text-[#8C9099] hover:text-[#B42318]"
                          >
                            删除
                          </button>
                        </div>
                      </div>

                      {m.items.length > 0 && (
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {m.items.map((it, idx) => (
                            <span
                              key={idx}
                              className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full border text-[11px] num-tabular ${
                                it.source === 'custom'
                                  ? 'bg-[#FFF9F7] border-[#F5C2B3] text-[#111214]'
                                  : 'bg-[#FAF9F6] border-[#E5E4DF] text-[#5E626B]'
                              }`}
                            >
                              {it.source === 'custom' && (
                                <span className="text-[9px] font-semibold text-[#D94E1F]">自定义</span>
                              )}
                              <span>
                                {it.name} ({it.portion}) · {it.kcal} kcal
                              </span>
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>

          {/* Practical Tools Row: Reverse Gap-Fill Meals + Race 3-Day Gram Carb Load */}
          <section className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Reverse Gap-Fill Meals */}
            <div className="lg:col-span-7 bg-white border border-[#E5E4DF] rounded-2xl p-5 space-y-4">
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div>
                  <h3 className="font-editorial text-lg font-semibold text-[#111214]">
                    还差多少，怎么凑餐？（精确到熟重 / 生重）
                  </h3>
                  <p className="text-xs text-[#8C9099] mt-0.5">
                    按今日剩余碳蛋脂缺口自动倒推克重组合，优先调用你保存的自定义食物表
                  </p>
                </div>
                <button
                  type="button"
                  disabled={loadingGapFill}
                  onClick={handleLoadGapFill}
                  className="px-3.5 py-2 rounded-xl bg-[#111214] hover:bg-[#2A2C30] text-white text-xs font-medium shrink-0 disabled:opacity-50"
                >
                  {loadingGapFill ? '计算中…' : gapFill ? '重新倒推方案' : '一键倒推凑餐'}
                </button>
              </div>

              {gapFill ? (
                <div className="space-y-3">
                  <div className="text-xs font-medium text-[#111214] bg-[#FAF9F6] border border-[#E5E4DF] rounded-xl px-3.5 py-2.5 num-tabular">
                    {gapFill.headline}
                  </div>
                  {gapFill.options.map((opt, idx) => (
                    <div
                      key={idx}
                      className="p-3.5 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] space-y-2.5 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <span className="font-semibold text-[#111214]">{opt.title}</span>
                        <span className="px-2 py-0.5 rounded bg-white border border-[#E5E4DF] text-[10px] text-[#5E626B] num-tabular">
                          {opt.totalKcal} kcal · 碳 {opt.totalCarbG}g · 蛋 {opt.totalProteinG}g · 脂 {opt.totalFatG}g
                        </span>
                      </div>
                      <div className="space-y-1.5">
                        {opt.items.map((it, j) => (
                          <div
                            key={j}
                            className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-white border border-[#F1F0EB] num-tabular"
                          >
                            <span className="text-[#111214] font-medium">
                              {it.name}
                              <span className="text-[#D94E1F] font-semibold ml-1.5">{it.portionLabel}</span>
                              {it.fromCustom && (
                                <span className="ml-1.5 px-1.5 py-0.2 rounded bg-[#FFF4F0] text-[#D94E1F] text-[9px]">
                                  自定义表
                                </span>
                              )}
                            </span>
                            <span className="text-[11px] text-[#5E626B]">
                              {it.kcal} kcal · 碳 {it.carbG}g · 蛋 {it.proteinG}g
                            </span>
                          </div>
                        ))}
                      </div>
                      <div className="text-[11px] text-[#5E626B]">{opt.note}</div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="py-6 text-center text-xs text-[#8C9099] bg-[#FAF9F6] rounded-xl border border-dashed border-[#E5E4DF]">
                  记录完早午餐后点右上角「一键倒推凑餐」，直接告诉你晚餐熟米饭 + 生重红薯 / 鸡胸肉各吃多少克。
                </div>
              )}
            </div>

            {/* Race-Week 3-Day Gram-Level Carb Load & Gel Timing */}
            <div className="lg:col-span-5 bg-white border border-[#E5E4DF] rounded-2xl p-5 space-y-4">
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div>
                  <h3 className="font-editorial text-lg font-semibold text-[#111214]">
                    赛前 3 天克重充碳 & 补胶表
                  </h3>
                  <p className="text-xs text-[#8C9099] mt-0.5 num-tabular">
                    按你的体重 {profile.weightKg}kg 量化到每日碳蛋脂克重与赛中能量胶节点
                  </p>
                </div>
                <button
                  type="button"
                  disabled={loadingRaceCarb}
                  onClick={() => {
                    setShowRaceCarb(true);
                    handleLoadRaceCarb(raceDurMin, gelCarbG);
                  }}
                  className="px-3.5 py-2 rounded-xl bg-[#FAF9F6] hover:bg-[#F1F0EB] border border-[#E5E4DF] text-[#111214] text-xs font-medium shrink-0"
                >
                  {loadingRaceCarb ? '计算中…' : raceCarbPlan ? '刷新克重表' : '生成赛前克重表'}
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2.5 text-xs">
                <label className="space-y-1">
                  <span className="block text-[11px] text-[#5E626B]">预计完赛时长（分钟）</span>
                  <input
                    type="number"
                    min={30}
                    max={480}
                    step={15}
                    value={raceDurMin}
                    onChange={(e) => setRaceDurMin(Number(e.target.value) || 90)}
                    className="w-full px-3 py-1.5 rounded-lg bg-[#FAF9F6] border border-[#E5E4DF] text-[#111214] num-tabular"
                  />
                </label>
                <label className="space-y-1">
                  <span className="block text-[11px] text-[#5E626B]">单根能量胶碳水（g）</span>
                  <input
                    type="number"
                    min={20}
                    max={50}
                    step={5}
                    value={gelCarbG}
                    onChange={(e) => setGelCarbG(Number(e.target.value) || 30)}
                    className="w-full px-3 py-1.5 rounded-lg bg-[#FAF9F6] border border-[#E5E4DF] text-[#111214] num-tabular"
                  />
                </label>
              </div>

              {showRaceCarb && raceCarbPlan ? (
                <div className="space-y-3 text-xs">
                  <div className="divide-y divide-[#F1F0EB] border border-[#E5E4DF] rounded-xl overflow-hidden">
                    {raceCarbPlan.days.map((d, idx) => (
                      <div key={idx} className="p-2.5 bg-[#FAF9F6]/60 space-y-1">
                        <div className="flex items-center justify-between gap-2 num-tabular">
                          <span className="font-semibold text-[#111214]">{d.dayLabel}</span>
                          <span className="text-[#D94E1F] font-semibold">
                            碳 {d.carbG}g ({d.carbGPerKg}) · 蛋 {d.proteinG}g · 脂 {d.fatG}g
                          </span>
                        </div>
                        <div className="text-[11px] text-[#5E626B]">{d.focus}</div>
                      </div>
                    ))}
                  </div>

                  <div className="p-3 rounded-xl bg-[#FFF9F7] border border-[#F5C2B3] space-y-1.5">
                    <div className="font-semibold text-[#111214] num-tabular">
                      赛中补胶建议：共带 {raceCarbPlan.gelPlan.recommendedGels} 根（每小时约 {raceCarbPlan.gelPlan.carbPerHourG}g 碳水）
                    </div>
                    <ul className="space-y-1 text-[11px] text-[#3C3F46]">
                      {raceCarbPlan.gelPlan.schedule.map((line, i) => (
                        <li key={i}>• {line}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              ) : (
                <div className="py-5 text-center text-xs text-[#8C9099] bg-[#FAF9F6] rounded-xl border border-dashed border-[#E5E4DF]">
                  填入比赛预计时长和每根能量胶碳水克重，一键生成称重友好的赛前 3 天克重清单与补胶时间点。
                </div>
              )}
            </div>
          </section>
        </>
      ) : null}
    </div>
  );
}
