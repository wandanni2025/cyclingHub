import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiClient } from '../services/apiClient';
import type {
  ActivityRecord,
  AthleteProfile,
  DailyNutritionDashboard,
  MealSlot,
  NutritionGoal,
} from '../types';
import { formatDuration } from '../types';

interface NutritionViewProps {
  profile: AthleteProfile;
  activities: ActivityRecord[];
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

export function NutritionView({ profile, activities }: NutritionViewProps) {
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

  // AI flexible coach
  const [aiQuestion, setAiQuestion] = useState('');
  const [aiAdvice, setAiAdvice] = useState('');
  const [askingAi, setAskingAi] = useState(false);

  const [error, setError] = useState<string | null>(null);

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
      const res = await apiClient.logNutritionMeal({
        date: selectedDate,
        slot,
        rawText: mealText.trim(),
        extraKj,
        extraMin,
      });
      setDashboard(res.dashboard);
      setMealText('');
    } catch (err: any) {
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

  const handleAskAi = async (customQ?: string) => {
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
      setAiAdvice(res.advice);
      setDashboard(res.dashboard);
      if (!customQ) setAiQuestion('');
    } catch (err: any) {
      setError(err.message);
    } finally {
      setAskingAi(false);
    }
  };

  const appendChip = (chip: string) => {
    setMealText((prev) => (prev.trim() ? `${prev.trim()}、${chip}` : chip));
  };

  const budget = dashboard?.budget;
  const consumed = dashboard?.consumed;
  const remaining = dashboard?.remaining;

  return (
    <div className="space-y-6">
      {/* Header + Date Selector */}
      <section className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <h1 className="font-editorial text-2xl sm:text-3xl font-bold text-[#111214]">每日营养与热量追踪</h1>
          <p className="text-xs text-[#5E626B] mt-1">
            结合当天真实骑行消耗（1 kJ ≈ 1 kcal）与体重 {profile.weightKg}kg，灵活管理吃了多少、还能吃多少
          </p>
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
          {/* Main 2-Column Split: Left Budget & Macros / Right AI Flexible Coach */}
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

              {/* Optional manual ride kJ input before syncing */}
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

            {/* Right: AI Flexible Nutrition Coach */}
            <div className="lg:col-span-5 bg-white border border-[#E5E4DF] rounded-2xl p-6 flex flex-col justify-between gap-4">
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h2 className="font-editorial text-lg font-semibold text-[#111214]">AI 灵活营养师</h2>
                    <p className="text-[11px] text-[#8C9099] mt-0.5">结合今日骑行消耗、减脂/备赛目标与已吃餐食动态给建议</p>
                  </div>
                  <button
                    type="button"
                    disabled={askingAi}
                    onClick={() => handleAskAi()}
                    className="px-3.5 py-1.5 rounded-xl bg-[#111214] hover:bg-[#2A2C30] text-white text-xs font-medium shrink-0 disabled:opacity-50"
                  >
                    {askingAi ? '分析中…' : '生成分析'}
                  </button>
                </div>

                {aiAdvice ? (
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
                  handleAskAi();
                }}
                className="flex gap-2 pt-2 border-t border-[#F1F0EB]"
              >
                <input
                  type="text"
                  value={aiQuestion}
                  onChange={(e) => setAiQuestion(e.target.value)}
                  placeholder="自由提问：如“今晚吃清汤火锅怎么点？”"
                  className="flex-1 px-3 py-2 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-xs text-[#111214] focus:outline-none focus:border-[#111214]"
                />
                <button
                  type="submit"
                  disabled={askingAi}
                  className="px-3.5 py-2 rounded-xl bg-[#D94E1F] hover:bg-[#BF4117] text-white text-xs font-medium shrink-0 disabled:opacity-50"
                >
                  问 AI
                </button>
              </form>
            </div>
          </section>

          {/* Meal Input & Today's Food Log */}
          <section className="bg-white border border-[#E5E4DF] rounded-2xl p-6 space-y-5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div>
                <h2 className="font-editorial text-lg font-semibold text-[#111214]">记录今天吃了什么</h2>
                <p className="text-xs text-[#8C9099] mt-0.5">直接用大白话写下餐食，AI 自动拆分热量、碳水、蛋白与脂肪</p>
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

            <form onSubmit={handleLogMeal} className="space-y-3">
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={mealText}
                  onChange={(e) => setMealText(e.target.value)}
                  placeholder="例如：两颗水煮蛋、一杯无糖拿铁、一碗米饭、150g瘦牛肉、骑行中2条能量胶"
                  className="flex-1 px-4 py-2.5 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-sm text-[#111214] placeholder-[#8C9099] focus:outline-none focus:border-[#111214]"
                />
                <button
                  type="submit"
                  disabled={loggingMeal || !mealText.trim()}
                  className="px-5 py-2.5 rounded-xl bg-[#111214] hover:bg-[#2A2C30] text-white text-xs font-medium shrink-0 disabled:opacity-45"
                >
                  {loggingMeal ? 'AI 估算记录中…' : 'AI 识别并记录'}
                </button>
              </div>

              <div className="flex items-center gap-1.5 flex-wrap text-[11px]">
                <span className="text-[#8C9099]">快捷点选：</span>
                {QUICK_FOOD_CHIPS.map((c) => (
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
                  {selectedDate} 还没有饮食记录，在上方输入吃了什么，几秒就能算出热量与碳蛋脂。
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
                              className="px-2.5 py-0.5 rounded-full bg-[#FAF9F6] border border-[#E5E4DF] text-[11px] text-[#5E626B] num-tabular"
                            >
                              {it.name} ({it.portion}) · {it.kcal} kcal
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
        </>
      ) : null}
    </div>
  );
}
