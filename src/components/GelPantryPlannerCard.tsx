import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  CustomFuelProduct,
  CustomFuelProductKind,
  DailyNutritionDashboard,
  Workout,
} from '../types';
import { formatDuration } from '../types';
import { localizeWorkoutName, useI18n } from '../i18n';
import { analytics } from '../services/analytics';
import { apiClient } from '../services/apiClient';
import { useFuelPantry } from '../hooks/useFuelPantry';
import {
  buildMultiGelMealLogPayload,
  buildPresetTargetWorkout,
  formatPresetDuration,
  getFuelKindLabel,
  getFuelUnitLabel,
  planMultiGelMix,
  QUICK_DURATION_OPTIONS,
  type QuickMixIntensity,
} from '../utils/multiGelPlanner';

interface GelPantryPlannerCardProps {
  authenticated: boolean;
  ftp: number;
  weightKg: number;
  selectedDate?: string;
  extraKj?: number;
  extraMin?: number;
  includePlanned?: boolean;
  serverPantry?: CustomFuelProduct[];
  initialTargetWorkout?: Workout | null;
  todayPlannedWorkout?: Pick<Workout, 'id' | 'name' | 'duration_seconds' | 'normalized_power_pct' | 'category'> | null;
  focusNonce?: number;
  onClearTargetWorkout?: () => void;
  onPantrySynced?: (items: CustomFuelProduct[]) => void;
  onMealLogged?: (dashboard: DailyNutritionDashboard) => void;
  onRequireAuth?: () => void;
}

const FUEL_KIND_OPTIONS: CustomFuelProductKind[] = [
  'isotonic_gel',
  'high_carb_gel',
  'caffeine_gel',
  'drink_mix',
  'solid_bar',
];

const INTENSITY_OPTIONS: Array<{ id: QuickMixIntensity; labelZh: string; labelEn: string }> = [
  { id: 'endurance', labelZh: '有氧耐力', labelEn: 'Endurance' },
  { id: 'sweetspot_threshold', labelZh: '甜区阈值', labelEn: 'SST / Threshold' },
  { id: 'vo2_sprint', labelZh: 'VO2max冲刺', labelEn: 'VO2max / Sprint' },
];

export function GelPantryPlannerCard({
  authenticated,
  ftp,
  weightKg,
  selectedDate,
  extraKj = 0,
  extraMin = 0,
  includePlanned = false,
  serverPantry,
  initialTargetWorkout,
  todayPlannedWorkout,
  focusNonce = 0,
  onClearTargetWorkout,
  onPantrySynced,
  onMealLogged,
  onRequireAuth,
}: GelPantryPlannerCardProps) {
  const { locale, isEn, pick } = useI18n();
  const cardRef = useRef<HTMLElement>(null);
  const { pantry, toggleInStock, saveProduct, deleteProduct, resetDefaults } = useFuelPantry({
    authenticated,
    serverPantry,
    locale,
    onServerSynced: onPantrySynced,
  });

  // Target selection state: explicit workout from WorkoutModal > today's planned workout > quick preset
  const [customWorkout, setCustomWorkout] = useState<Workout | null>(initialTargetWorkout || null);
  const [useTodayPlanned, setUseTodayPlanned] = useState<boolean>(
    !initialTargetWorkout && Boolean(todayPlannedWorkout)
  );
  const [durationMin, setDurationMin] = useState<number>(120);
  const [intensity, setIntensity] = useState<QuickMixIntensity>('sweetspot_threshold');
  const [highlighted, setHighlighted] = useState(false);

  // Pantry editor state
  const [showManage, setShowManage] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');
  const [draftKind, setDraftKind] = useState<CustomFuelProductKind>('isotonic_gel');
  const [draftCarbG, setDraftCarbG] = useState('25');
  const [draftKcal, setDraftKcal] = useState('100');
  const [kcalManual, setKcalManual] = useState(false);
  const [draftSodium, setDraftSodium] = useState('100');
  const [draftCaffeine, setDraftCaffeine] = useState('0');

  // Meal log state
  const [logging, setLogging] = useState(false);
  const [logStatus, setLogStatus] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    if (initialTargetWorkout) {
      setCustomWorkout(initialTargetWorkout);
      setUseTodayPlanned(false);
      setLogStatus(null);
    }
  }, [initialTargetWorkout]);

  useEffect(() => {
    if (!focusNonce || !cardRef.current) return;
    setHighlighted(true);
    cardRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
    const reScroll = window.setTimeout(() => {
      cardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 320);
    const timer = window.setTimeout(() => setHighlighted(false), 2400);
    return () => {
      window.clearTimeout(reScroll);
      window.clearTimeout(timer);
    };
  }, [focusNonce]);

  const activeTarget = useMemo(() => {
    if (customWorkout) return customWorkout;
    if (useTodayPlanned && todayPlannedWorkout) return todayPlannedWorkout;
    return buildPresetTargetWorkout(durationMin, intensity, locale);
  }, [customWorkout, useTodayPlanned, todayPlannedWorkout, durationMin, intensity, locale]);

  const mixPlan = useMemo(
    () =>
      planMultiGelMix({
        workout: activeTarget,
        pantry,
        ftp,
        weightKg,
        locale,
      }),
    [activeTarget, pantry, ftp, weightKg, locale]
  );

  const inStockCount = useMemo(() => pantry.filter((p) => p.inStock).length, [pantry]);

  const resetForm = () => {
    setEditingId(null);
    setDraftName('');
    setDraftKind('isotonic_gel');
    setDraftCarbG('25');
    setDraftKcal('100');
    setKcalManual(false);
    setDraftSodium('100');
    setDraftCaffeine('0');
    setShowForm(false);
  };

  const openEditForm = (item: CustomFuelProduct) => {
    setEditingId(item.id);
    setDraftName(item.name);
    setDraftKind(item.kind);
    setDraftCarbG(String(item.carbG));
    setDraftKcal(String(item.kcal));
    setKcalManual(item.kcal !== Math.round(item.carbG * 4));
    setDraftSodium(String(item.sodiumMg));
    setDraftCaffeine(String(item.caffeineMg));
    setShowForm(true);
  };

  const handleCarbChange = (val: string) => {
    setDraftCarbG(val);
    if (!kcalManual) {
      const n = Math.max(0, Number(val) || 0);
      setDraftKcal(String(Math.round(n * 4)));
    }
  };

  const handleKindChange = (nextKind: CustomFuelProductKind) => {
    setDraftKind(nextKind);
    if (nextKind === 'caffeine_gel' && (Number(draftCaffeine) || 0) === 0) {
      setDraftCaffeine('75');
    } else if (nextKind !== 'caffeine_gel' && !editingId && (draftCaffeine === '75' || draftCaffeine === '100')) {
      setDraftCaffeine('0');
    }
    if (nextKind === 'drink_mix' && !editingId && draftSodium === '100') {
      setDraftSodium('300');
    }
  };

  const handleToggleProduct = (item: CustomFuelProduct) => {
    const toggled = toggleInStock(item.id);
    if (toggled) {
      setLogStatus(null);
      analytics.track('nutrition_gel_pantry_toggle', {
        kind: toggled.kind,
        inStock: toggled.inStock,
      });
    }
  };

  const handleSaveForm = (e: React.FormEvent) => {
    e.preventDefault();
    if (!draftName.trim()) return;
    const carbG = Math.max(1, Math.min(150, Math.round(Number(draftCarbG) || 25)));
    const kcal = Math.max(1, Math.min(900, Math.round(Number(draftKcal) || carbG * 4)));
    const sodiumMg = Math.max(0, Math.min(2000, Math.round(Number(draftSodium) || 0)));
    const caffeineMg = Math.max(0, Math.min(400, Math.round(Number(draftCaffeine) || 0)));
    saveProduct({
      id: editingId || undefined,
      name: draftName.trim(),
      kind: draftKind,
      carbG,
      kcal,
      sodiumMg,
      caffeineMg,
      inStock: editingId ? pantry.find((p) => p.id === editingId)?.inStock ?? true : true,
    });
    analytics.track('nutrition_gel_pantry_save', {
      kind: draftKind,
      carbG,
      hasCaffeine: caffeineMg > 0,
    });
    setLogStatus(null);
    resetForm();
  };

  const handleDeleteProduct = (item: CustomFuelProduct) => {
    deleteProduct(item.id);
    analytics.track('nutrition_gel_pantry_delete', { kind: item.kind });
    if (editingId === item.id) resetForm();
    setLogStatus(null);
  };

  const handleSelectDuration = (min: number) => {
    setCustomWorkout(null);
    setUseTodayPlanned(false);
    setDurationMin(min);
    setLogStatus(null);
    analytics.track('nutrition_gel_mix_target_change', {
      mode: 'preset',
      durationMin: min,
      intensity,
    });
  };

  const handleSelectIntensity = (next: QuickMixIntensity) => {
    setCustomWorkout(null);
    setUseTodayPlanned(false);
    setIntensity(next);
    setLogStatus(null);
    analytics.track('nutrition_gel_mix_target_change', {
      mode: 'preset',
      durationMin,
      intensity: next,
    });
  };

  const handleLogMixToMeals = async () => {
    if (!mixPlan.needsCarbs || mixPlan.items.length === 0) return;
    if (!authenticated) {
      onRequireAuth?.();
      return;
    }
    const todayYmd =
      selectedDate ||
      `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}-${String(
        new Date().getDate()
      ).padStart(2, '0')}`;
    const targetName = customWorkout
      ? localizeWorkoutName(customWorkout.name, locale)
      : useTodayPlanned && todayPlannedWorkout
        ? localizeWorkoutName(todayPlannedWorkout.name, locale)
        : activeTarget.name;
    const payload = buildMultiGelMealLogPayload(mixPlan, targetName, locale);
    setLogging(true);
    setLogStatus(null);
    try {
      const res = await apiClient.logNutritionMeal({
        date: todayYmd,
        slot: payload.slot,
        rawText: payload.rawText,
        structuredItems: payload.structuredItems,
        aiNote: payload.aiNote,
        extraKj,
        extraMin,
        includePlanned,
      });
      analytics.track('nutrition_gel_mix_log_meal', {
        totalCarbG: mixPlan.totalCarbG,
        kcal: mixPlan.totalKcal,
      });
      onMealLogged?.(res.dashboard);
      setLogStatus({
        tone: 'ok',
        text: pick(
          `已记入 ${todayYmd} 补给（+${mixPlan.totalKcal} kcal · ${mixPlan.totalCarbG}g 碳水）`,
          `Logged to ${todayYmd} (+${mixPlan.totalKcal} kcal · ${mixPlan.totalCarbG}g carbs)`
        ),
      });
    } catch (err: any) {
      setLogStatus({
        tone: 'err',
        text: err?.message || pick('记入失败，请稍后重试', 'Failed to log fueling mix'),
      });
    } finally {
      setLogging(false);
    }
  };

  return (
    <section
      id="gel-pantry-planner"
      ref={cardRef}
      className={`bg-white rounded-[20px] p-5 sm:p-7 space-y-5 transition-shadow duration-500 ${
        highlighted ? 'ring-2 ring-[#D94E1F]' : ''
      }`}
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5">
          <h2 className="text-base font-semibold text-[#18181B] tracking-tight">
            {pick('我的能量胶 / 补给柜', 'Gel Pantry & Mix')}
          </h2>
          <span className="text-[11px] font-medium px-2 py-0.5 rounded-md bg-[#F7F7F5] text-[#52525B] num-tabular">
            {pick(`${inStockCount} 款在用`, `${inStockCount} active`)}
          </span>
        </div>

        <div className="flex items-center gap-3 text-xs">
          <button
            type="button"
            onClick={() => {
              if (showForm && !editingId) {
                resetForm();
              } else {
                setEditingId(null);
                setDraftName('');
                setDraftKind('isotonic_gel');
                setDraftCarbG('25');
                setDraftKcal('100');
                setKcalManual(false);
                setDraftSodium('100');
                setDraftCaffeine('0');
                setShowForm(true);
              }
            }}
            className="font-medium text-[#D94E1F] hover:opacity-80 transition-opacity"
          >
            {showForm && !editingId ? pick('收起', 'Close') : pick('+ 新增补给', '+ Add item')}
          </button>
          <button
            type="button"
            onClick={() => setShowManage((v) => !v)}
            className="text-[#71717A] hover:text-[#18181B] transition-colors"
          >
            {showManage ? pick('完成', 'Done') : pick('管理', 'Manage')}
          </button>
        </div>
      </div>

      {/* Pantry Chip Selector */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          {pantry.map((item) => (
            <div key={item.id} className="inline-flex items-center">
              <button
                type="button"
                aria-pressed={item.inStock}
                onClick={() => handleToggleProduct(item)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs transition-colors num-tabular ${
                  showManage ? 'rounded-l-lg' : 'rounded-lg'
                } ${
                  item.inStock
                    ? 'bg-[#18181B] text-white font-medium'
                    : 'bg-[#F7F7F5] text-[#52525B] hover:bg-[#ECECE7] hover:text-[#18181B]'
                }`}
              >
                <span className="text-[11px] leading-none">{item.inStock ? '✓' : '+'}</span>
                <span>{item.name}</span>
                <span className={item.inStock ? 'text-white/70 text-[11px]' : 'text-[#A1A1AA] text-[11px]'}>
                  {item.carbG}g
                </span>
                {item.caffeineMg > 0 && (
                  <span
                    className={`text-[10.5px] font-medium px-1.5 py-0.2 rounded ${
                      item.inStock
                        ? 'bg-[#D94E1F] text-white'
                        : 'bg-[#FFF0EA] text-[#D94E1F]'
                    }`}
                  >
                    {item.caffeineMg}mg
                  </span>
                )}
              </button>
              {showManage && (
                <div className="inline-flex items-center bg-[#F7F7F5] rounded-r-lg px-1.5 h-[30px] gap-1.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => openEditForm(item)}
                    className="text-[#52525B] hover:text-[#18181B]"
                  >
                    {pick('改', 'Edit')}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteProduct(item)}
                    className="text-[#A1A1AA] hover:text-[#D94E1F]"
                  >
                    {pick('删', 'Del')}
                  </button>
                </div>
              )}
            </div>
          ))}
          {showManage && (
            <button
              type="button"
              onClick={() => {
                resetDefaults();
                setLogStatus(null);
              }}
              className="px-2.5 py-1.5 rounded-lg text-[11px] text-[#71717A] hover:text-[#18181B] bg-[#F7F7F5]"
            >
              {pick('恢复默认', 'Reset defaults')}
            </button>
          )}
        </div>

        {/* Add / Edit Custom Fuel Form */}
        {showForm && (
          <form onSubmit={handleSaveForm} className="p-4 rounded-2xl bg-[#F7F7F5] space-y-3 text-xs">
            <div className="grid grid-cols-2 sm:grid-cols-6 gap-2.5">
              <label className="col-span-2 space-y-1">
                <span className="text-[11px] text-[#71717A]">{pick('名称', 'Name')}</span>
                <input
                  type="text"
                  required
                  value={draftName}
                  onChange={(e) => setDraftName(e.target.value)}
                  placeholder={pick('如 迈胜等渗胶 / 糖盐壶', 'e.g. Maurten Gel 100')}
                  className="w-full h-9 px-3 rounded-[9px] bg-white text-[#18181B] focus:outline-none focus:ring-1 focus:ring-[#18181B]/25"
                />
              </label>

              <label className="col-span-2 sm:col-span-2 space-y-1">
                <span className="text-[11px] text-[#71717A]">{pick('类型', 'Type')}</span>
                <select
                  value={draftKind}
                  onChange={(e) => handleKindChange(e.target.value as CustomFuelProductKind)}
                  className="w-full h-9 px-2.5 rounded-[9px] bg-white text-[#18181B] focus:outline-none focus:ring-1 focus:ring-[#18181B]/25"
                >
                  {FUEL_KIND_OPTIONS.map((k) => (
                    <option key={k} value={k}>
                      {getFuelKindLabel(k, locale)}
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1">
                <span className="text-[11px] text-[#71717A]">{pick('碳水 g', 'Carbs g')}</span>
                <input
                  type="number"
                  min={1}
                  max={150}
                  required
                  value={draftCarbG}
                  onChange={(e) => handleCarbChange(e.target.value)}
                  className="w-full h-9 px-2.5 rounded-[9px] bg-white text-[#18181B] num-tabular focus:outline-none focus:ring-1 focus:ring-[#18181B]/25"
                />
              </label>

              <label className="space-y-1">
                <span className="text-[11px] text-[#71717A]">{pick('热量 kcal', 'kcal')}</span>
                <input
                  type="number"
                  min={1}
                  max={900}
                  value={draftKcal}
                  onChange={(e) => {
                    setKcalManual(true);
                    setDraftKcal(e.target.value);
                  }}
                  className="w-full h-9 px-2.5 rounded-[9px] bg-white text-[#18181B] num-tabular focus:outline-none focus:ring-1 focus:ring-[#18181B]/25"
                />
              </label>
            </div>

            <div className="flex flex-wrap items-end justify-between gap-2.5">
              <div className="flex items-end gap-2.5">
                <label className="space-y-1 w-24">
                  <span className="text-[11px] text-[#71717A]">{pick('钠 mg', 'Sodium mg')}</span>
                  <input
                    type="number"
                    min={0}
                    max={2000}
                    value={draftSodium}
                    onChange={(e) => setDraftSodium(e.target.value)}
                    className="w-full h-9 px-2.5 rounded-[9px] bg-white text-[#18181B] num-tabular focus:outline-none focus:ring-1 focus:ring-[#18181B]/25"
                  />
                </label>
                <label className="space-y-1 w-28">
                  <span className="text-[11px] text-[#71717A]">{pick('咖啡因 mg', 'Caffeine mg')}</span>
                  <input
                    type="number"
                    min={0}
                    max={400}
                    value={draftCaffeine}
                    onChange={(e) => setDraftCaffeine(e.target.value)}
                    className="w-full h-9 px-2.5 rounded-[9px] bg-white text-[#18181B] num-tabular focus:outline-none focus:ring-1 focus:ring-[#18181B]/25"
                  />
                </label>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={resetForm}
                  className="btn-surface h-9 px-3.5 rounded-[9px]"
                >
                  {pick('取消', 'Cancel')}
                </button>
                <button
                  type="submit"
                  disabled={!draftName.trim()}
                  className="btn-primary h-9 px-4 rounded-[9px] font-medium disabled:opacity-45"
                >
                  {editingId ? pick('更新', 'Update') : pick('保存', 'Save')}
                </button>
              </div>
            </div>
          </form>
        )}
      </div>

      {/* Target Workout Selector */}
      <div className="pt-4 border-t border-[#F2F2EE] flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        {customWorkout ? (
          <div className="flex items-center gap-2 flex-wrap text-xs">
            <span className="w-2 h-2 rounded-full bg-[#D94E1F] shrink-0" />
            <span className="font-medium text-[#18181B]">
              {localizeWorkoutName(customWorkout.name, locale)}
            </span>
            <span className="text-[#71717A] num-tabular">
              {formatDuration(customWorkout.duration_seconds, locale)} · NP {Math.round(customWorkout.normalized_power_pct * 100)}%
            </span>
            <button
              type="button"
              onClick={() => {
                setCustomWorkout(null);
                onClearTargetWorkout?.();
                setLogStatus(null);
                analytics.track('nutrition_gel_mix_target_change', {
                  mode: 'clear_workout',
                  durationMin,
                  intensity,
                });
              }}
              className="text-[11px] text-[#71717A] hover:text-[#18181B] ml-1"
            >
              {pick('× 切回自选', '× Switch preset')}
            </button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            {todayPlannedWorkout && (
              <button
                type="button"
                onClick={() => {
                  setUseTodayPlanned(true);
                  setLogStatus(null);
                  analytics.track('nutrition_gel_mix_target_change', {
                    mode: 'today_planned',
                    workoutId: todayPlannedWorkout.id,
                  });
                }}
                className={`px-2.5 py-1 rounded-lg text-xs transition-colors truncate max-w-[210px] ${
                  useTodayPlanned ? 'bg-[#18181B] text-white font-medium' : 'bg-[#F7F7F5] text-[#52525B] hover:text-[#18181B]'
                }`}
              >
                {pick('今日课表：', 'Today: ')}
                {localizeWorkoutName(todayPlannedWorkout.name, locale)}
              </button>
            )}

            <div className="inline-flex items-center p-0.5 rounded-lg bg-[#F7F7F5] gap-0.5">
              {QUICK_DURATION_OPTIONS.map((min) => {
                const active = !useTodayPlanned && durationMin === min;
                return (
                  <button
                    key={min}
                    type="button"
                    onClick={() => handleSelectDuration(min)}
                    className={`px-2.5 py-1 rounded-md text-xs num-tabular transition-colors ${
                      active ? 'bg-white text-[#18181B] font-semibold shadow-xs' : 'text-[#71717A] hover:text-[#18181B]'
                    }`}
                  >
                    {formatPresetDuration(min, locale)}
                  </button>
                );
              })}
            </div>

            <div className="inline-flex items-center p-0.5 rounded-lg bg-[#F7F7F5] gap-0.5">
              {INTENSITY_OPTIONS.map((opt) => {
                const active = !useTodayPlanned && intensity === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => handleSelectIntensity(opt.id)}
                    className={`px-2.5 py-1 rounded-md text-xs transition-colors ${
                      active ? 'bg-white text-[#18181B] font-semibold shadow-xs' : 'text-[#71717A] hover:text-[#18181B]'
                    }`}
                  >
                    {isEn ? opt.labelEn : opt.labelZh}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="text-[11px] text-[#71717A] num-tabular shrink-0">
          {mixPlan.needsCarbs
            ? pick(
                `目标 ~${mixPlan.targetCarbG}g 碳水 · ${mixPlan.bottles} 壶 / ${mixPlan.fluidMl}ml`,
                `Target ~${mixPlan.targetCarbG}g carbs · ${mixPlan.bottles} btl / ${mixPlan.fluidMl}ml`
              )
            : pick(
                `${mixPlan.bottles} 壶 / ${mixPlan.fluidMl}ml`,
                `${mixPlan.bottles} btl / ${mixPlan.fluidMl}ml`
              )}
        </div>
      </div>

      {/* Pack List + Timeline Output */}
      <div className="rounded-2xl bg-[#F7F7F5] p-4 sm:p-5 space-y-4">
        {!mixPlan.needsCarbs ? (
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <span className="font-medium text-[#18181B]">{mixPlan.packSummary}</span>
            <span className="text-xs text-[#71717A]">{mixPlan.rationale[0]}</span>
          </div>
        ) : mixPlan.emptyPantry ? (
          <div className="text-xs text-[#71717A] py-2">
            {pick('暂未勾选在用补给', 'No in-stock items selected')}
          </div>
        ) : (
          <>
            {/* Hero Pack List */}
            <div className="space-y-2">
              <div className="text-sm sm:text-[15px] font-semibold text-[#18181B] leading-snug num-tabular">
                {mixPlan.packSummary}
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#52525B] num-tabular">
                <span>
                  {pick('共', 'Total')}{' '}
                  <strong className="text-[#18181B] font-semibold">{mixPlan.totalCarbG}g</strong>{' '}
                  {pick('碳水', 'carbs')}
                </span>
                <span className="text-[#D4D4D8]">·</span>
                <span>~{mixPlan.actualCarbGPerHour} g/h</span>
                <span className="text-[#D4D4D8]">·</span>
                <span>{mixPlan.totalKcal} kcal</span>
                <span className="text-[#D4D4D8]">·</span>
                <span>
                  {pick('钠', 'Na')} {mixPlan.totalSodiumMg}mg
                </span>
                {mixPlan.totalCaffeineMg > 0 && (
                  <>
                    <span className="text-[#D4D4D8]">·</span>
                    <span className="text-[#D94E1F] font-medium">
                      {pick('咖啡因', 'Caf')} {mixPlan.totalCaffeineMg}mg
                    </span>
                  </>
                )}
              </div>
            </div>

            {/* Chronological Fueling Timeline */}
            {mixPlan.timeline.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                {mixPlan.timeline.map((step) => {
                  const isCaf = step.role === 'caffeine_boost';
                  const isMix = step.role === 'drink_mix';
                  return (
                    <div
                      key={step.id}
                      className={`px-3 py-2.5 rounded-xl bg-white flex items-start gap-2.5 text-xs ${
                        isCaf ? 'ring-1 ring-[#F3DFD6]' : ''
                      }`}
                    >
                      <span
                        className={`mt-0.5 px-1.5 py-0.5 rounded text-[11px] font-semibold num-tabular shrink-0 ${
                          isCaf
                            ? 'bg-[#D94E1F] text-white'
                            : isMix
                              ? 'bg-[#18181B] text-white'
                              : 'bg-[#F4F4F0] text-[#18181B]'
                        }`}
                      >
                        {step.timingLabel}
                      </span>
                      <div className="min-w-0 space-y-0.5">
                        <div className="font-medium text-[#18181B] truncate">
                          {step.product.name}
                          {step.role === 'drink_mix'
                            ? ''
                            : ` · ${step.product.carbG}g`}
                        </div>
                        <div className="text-[11px] text-[#71717A] leading-snug">{step.note}</div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Physiological Rationale + Caffeine Safety Note */}
            {(mixPlan.rationale.length > 0 || mixPlan.caffeineSafetyNote) && (
              <div className="space-y-2 pt-1">
                {mixPlan.rationale.length > 0 && (
                  <ul className="space-y-1 text-[11px] text-[#71717A] leading-relaxed num-tabular">
                    {mixPlan.rationale.map((line, idx) => (
                      <li key={idx}>• {line}</li>
                    ))}
                  </ul>
                )}
                {mixPlan.caffeineSafetyNote && (
                  <div className="px-3 py-2 rounded-xl bg-[#FFF8F5] ring-1 ring-[#F3DFD6] text-[11px] font-medium text-[#D94E1F] num-tabular">
                    {mixPlan.caffeineSafetyNote}
                  </div>
                )}
              </div>
            )}

            {/* Bottom Action: 1-tap log into today's nutrition ledger */}
            <div className="pt-2 border-t border-[#EAEAE4] flex flex-wrap items-center justify-between gap-2.5">
              <div className="text-xs">
                {logStatus ? (
                  <span className={logStatus.tone === 'ok' ? 'text-[#15803D] font-medium' : 'text-[#B42318]'}>
                    {logStatus.text}
                  </span>
                ) : (
                  <span className="text-[#71717A] num-tabular">
                    {mixPlan.items
                      .map((it) => `${it.count}${getFuelUnitLabel(it.product.kind, it.count, locale)} ${it.product.name}`)
                      .join(' · ')}
                  </span>
                )}
              </div>

              <button
                type="button"
                disabled={logging || mixPlan.items.length === 0}
                onClick={handleLogMixToMeals}
                className="btn-primary h-9 px-4 rounded-[10px] text-xs font-medium shrink-0 disabled:opacity-50"
              >
                {logging
                  ? pick('记入中…', 'Logging…')
                  : pick('+ 一键记入今日饮食账本', '+ Log to Today’s Nutrition')}
              </button>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
