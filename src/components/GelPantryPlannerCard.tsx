import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  CoachBrainState,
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
  getFuelKindLabel,
  hasRedundantSpecInName,
  planMultiGelMix,
} from '../utils/multiGelPlanner';

export interface CalendarFuelTarget {
  id: string;
  date: string; // YYYY-MM-DD
  workout: Workout;
}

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
  calendarWorkouts?: CalendarFuelTarget[];
  focusNonce?: number;
  onClearTargetWorkout?: () => void;
  onOpenCalendar?: () => void;
  onOpenLibrary?: () => void;
  onPantrySynced?: (items: CustomFuelProduct[]) => void;
  onBrainUpdated?: (brain: CoachBrainState) => void;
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

function formatCalendarChipDate(ymd: string, todayYmd: string, isEn: boolean): string {
  if (ymd === todayYmd) return isEn ? 'Today' : '今日';
  return ymd.slice(5).replace('-', '/');
}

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
  calendarWorkouts = [],
  focusNonce = 0,
  onClearTargetWorkout,
  onOpenCalendar,
  onOpenLibrary,
  onPantrySynced,
  onBrainUpdated,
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
    onBrainSynced: onBrainUpdated,
  });

  const todayYmd = useMemo(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
      now.getDate()
    ).padStart(2, '0')}`;
  }, []);

  const [customWorkout, setCustomWorkout] = useState<Workout | null>(initialTargetWorkout || null);
  const [selectedCalId, setSelectedCalId] = useState<string | null>(null);
  const [highlighted, setHighlighted] = useState(false);

  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');
  const [draftKind, setDraftKind] = useState<CustomFuelProductKind>('isotonic_gel');
  const [draftCarbG, setDraftCarbG] = useState('25');
  const [draftKcal, setDraftKcal] = useState('100');
  const [kcalManual, setKcalManual] = useState(false);
  const [draftSodium, setDraftSodium] = useState('100');
  const [draftCaffeine, setDraftCaffeine] = useState('0');

  const [logging, setLogging] = useState(false);
  const [logStatus, setLogStatus] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    if (initialTargetWorkout) {
      setCustomWorkout(initialTargetWorkout);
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
    const timer = window.setTimeout(() => setHighlighted(false), 2000);
    return () => {
      window.clearTimeout(reScroll);
      window.clearTimeout(timer);
    };
  }, [focusNonce]);

  const activeCalendarEntry = useMemo<CalendarFuelTarget | null>(() => {
    if (calendarWorkouts.length === 0) return null;
    if (selectedCalId) {
      const hit = calendarWorkouts.find((c) => c.id === selectedCalId);
      if (hit) return hit;
    }
    if (selectedDate) {
      const onDate = calendarWorkouts.find((c) => c.date === selectedDate);
      if (onDate) return onDate;
    }
    return calendarWorkouts[0];
  }, [calendarWorkouts, selectedCalId, selectedDate]);

  const activeTarget = useMemo(() => {
    if (customWorkout) return customWorkout;
    return activeCalendarEntry?.workout || null;
  }, [customWorkout, activeCalendarEntry]);

  const mixPlan = useMemo(
    () =>
      activeTarget
        ? planMultiGelMix({
            workout: activeTarget,
            pantry,
            ftp,
            weightKg,
            locale,
          })
        : null,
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

  const handleLogMixToMeals = async () => {
    if (!mixPlan || !activeTarget || !mixPlan.needsCarbs || mixPlan.items.length === 0) return;
    if (!authenticated) {
      onRequireAuth?.();
      return;
    }
    const logDate = selectedDate || activeCalendarEntry?.date || todayYmd;
    const targetName = localizeWorkoutName(activeTarget.name, locale);
    const payload = buildMultiGelMealLogPayload(mixPlan, targetName, locale);
    setLogging(true);
    setLogStatus(null);
    try {
      const res = await apiClient.logNutritionMeal({
        date: logDate,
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
          `✓ 已记入 ${logDate}（+${mixPlan.totalKcal} kcal · ${mixPlan.totalCarbG}g 碳水）`,
          `✓ Logged to ${logDate} (+${mixPlan.totalKcal} kcal · ${mixPlan.totalCarbG}g carbs)`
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
      className={`bg-white rounded-[20px] p-5 sm:p-6 space-y-3 transition-shadow duration-500 ${
        highlighted ? 'ring-1 ring-[#D4D4CE]' : ''
      }`}
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold text-[#18181B]">
            {pick('能量胶 / 补给柜', 'Gel Pantry & Mix')}
          </h2>
          <span className="text-[11px] text-[#A1A1AA] num-tabular">
            {inStockCount}/{pantry.length}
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
            className="text-[#71717A] hover:text-[#18181B] transition-colors"
          >
            {showForm && !editingId ? pick('收起', 'Close') : pick('+ 新增补给', '+ Add')}
          </button>
          <button
            type="button"
            onClick={() => {
              resetDefaults();
              setLogStatus(null);
            }}
            className="text-[#A1A1AA] hover:text-[#18181B] transition-colors"
          >
            {pick('重置预设', 'Reset')}
          </button>
        </div>
      </div>

      {/* Pantry Chips: direct 1-tap toggle, edit & delete on every item (including defaults) */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {pantry.map((item) => {
            const { hideCarb, hideCaf } = hasRedundantSpecInName(
              item.name,
              item.carbG,
              item.caffeineMg
            );
            const isEditingThis = showForm && editingId === item.id;
            return (
              <div
                key={item.id}
                className={`inline-flex items-center rounded-lg text-xs transition-colors num-tabular ${
                  item.inStock ? 'chip-selected' : 'chip-selectable'
                } ${isEditingThis ? 'ring-1 ring-[#18181B]/25' : ''}`}
              >
                <button
                  type="button"
                  aria-pressed={item.inStock}
                  onClick={() => handleToggleProduct(item)}
                  className="inline-flex items-center gap-1.5 pl-2.5 pr-1.5 py-1.5"
                >
                  {item.inStock && <span className="text-[10.5px] leading-none">✓</span>}
                  <span>{item.name}</span>
                  {!hideCarb && (
                    <span
                      className={`text-[10.5px] font-normal ${
                        item.inStock ? 'text-[#52525B]' : 'text-[#A1A1AA]'
                      }`}
                    >
                      {item.carbG}g
                    </span>
                  )}
                  {item.caffeineMg > 0 && !hideCaf && (
                    <span className="text-[10.5px] font-normal text-[#D94E1F]">
                      {item.caffeineMg}mg
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => openEditForm(item)}
                  aria-label={pick(`修改 ${item.name}`, `Edit ${item.name}`)}
                  title={pick('修改', 'Edit')}
                  className="px-1 py-1.5 text-[#A1A1AA] hover:text-[#18181B] transition-colors"
                >
                  <svg
                    viewBox="0 0 16 16"
                    className="w-3 h-3"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M11.3 2.5a1.5 1.5 0 0 1 2.2 2.2L5.4 12.8l-3 .8.8-3 8.1-8.1Z" />
                  </svg>
                </button>
                <button
                  type="button"
                  onClick={() => handleDeleteProduct(item)}
                  aria-label={pick(`删除 ${item.name}`, `Delete ${item.name}`)}
                  title={pick('删除', 'Delete')}
                  className="pl-0.5 pr-2 py-1.5 text-[#A1A1AA] hover:text-[#D94E1F] leading-none transition-colors"
                >
                  ×
                </button>
              </div>
            );
          })}
        </div>

        {/* Inline Add / Edit Form */}
        {showForm && (
          <form onSubmit={handleSaveForm} className="p-3.5 rounded-2xl bg-[#F7F7F5] space-y-2.5 text-xs">
            <div className="grid grid-cols-2 sm:grid-cols-6 gap-2">
              <input
                type="text"
                required
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
                placeholder={pick('名称（如 迈胜等渗胶）', 'Name (e.g. Maurten Gel)')}
                className="col-span-2 h-8.5 px-3 rounded-[9px] bg-white text-[#18181B] focus:outline-none focus:ring-1 focus:ring-[#18181B]/25"
              />
              <select
                value={draftKind}
                onChange={(e) => handleKindChange(e.target.value as CustomFuelProductKind)}
                className="col-span-2 h-8.5 px-2.5 rounded-[9px] bg-white text-[#18181B] focus:outline-none focus:ring-1 focus:ring-[#18181B]/25"
              >
                {FUEL_KIND_OPTIONS.map((k) => (
                  <option key={k} value={k}>
                    {getFuelKindLabel(k, locale)}
                  </option>
                ))}
              </select>
              <input
                type="number"
                min={1}
                max={150}
                required
                value={draftCarbG}
                onChange={(e) => handleCarbChange(e.target.value)}
                placeholder={pick('碳水 g', 'Carbs g')}
                aria-label={pick('碳水 g', 'Carbs g')}
                className="h-8.5 px-2.5 rounded-[9px] bg-white text-[#18181B] num-tabular focus:outline-none focus:ring-1 focus:ring-[#18181B]/25"
              />
              <input
                type="number"
                min={1}
                max={900}
                value={draftKcal}
                onChange={(e) => {
                  setKcalManual(true);
                  setDraftKcal(e.target.value);
                }}
                placeholder="kcal"
                aria-label="kcal"
                className="h-8.5 px-2.5 rounded-[9px] bg-white text-[#18181B] num-tabular focus:outline-none focus:ring-1 focus:ring-[#18181B]/25"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <label className="flex items-center gap-1.5 text-[#71717A]">
                  <span>{pick('钠', 'Na')}</span>
                  <input
                    type="number"
                    min={0}
                    max={2000}
                    value={draftSodium}
                    onChange={(e) => setDraftSodium(e.target.value)}
                    className="w-16 h-8 px-2 rounded-lg bg-white text-[#18181B] num-tabular focus:outline-none focus:ring-1 focus:ring-[#18181B]/25"
                  />
                  <span>mg</span>
                </label>
                <label className="flex items-center gap-1.5 text-[#71717A]">
                  <span>{pick('咖啡因', 'Caf')}</span>
                  <input
                    type="number"
                    min={0}
                    max={400}
                    value={draftCaffeine}
                    onChange={(e) => setDraftCaffeine(e.target.value)}
                    className="w-16 h-8 px-2 rounded-lg bg-white text-[#18181B] num-tabular focus:outline-none focus:ring-1 focus:ring-[#18181B]/25"
                  />
                  <span>mg</span>
                </label>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={resetForm}
                  className="btn-surface h-8 px-3 rounded-lg"
                >
                  {pick('取消', 'Cancel')}
                </button>
                <button
                  type="submit"
                  disabled={!draftName.trim()}
                  className="btn-primary h-8 px-3.5 rounded-lg font-medium disabled:opacity-45"
                >
                  {editingId ? pick('更新', 'Update') : pick('保存', 'Save')}
                </button>
              </div>
            </div>
          </form>
        )}
      </div>

      {/* Calendar / Library Workout Target Selector */}
      {(customWorkout || calendarWorkouts.length > 0) && (
        <div className="pt-3 border-t border-[#F2F2EE] flex flex-wrap items-center justify-between gap-2">
          {customWorkout ? (
            <div className="flex items-center gap-2 flex-wrap text-xs">
              <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] shrink-0" />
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
                  });
                }}
                className="text-[11px] text-[#71717A] hover:text-[#18181B]"
              >
                {calendarWorkouts.length > 0
                  ? pick('× 切回日历课表', '× Calendar')
                  : pick('× 清除', '× Clear')}
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-1.5">
              {calendarWorkouts.map((item) => {
                const active = activeCalendarEntry?.id === item.id;
                const dateTag = formatCalendarChipDate(item.date, todayYmd, isEn);
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      setSelectedCalId(item.id);
                      setLogStatus(null);
                      analytics.track('nutrition_gel_mix_target_change', {
                        mode: 'calendar_planned',
                        workoutId: item.workout.id,
                        date: item.date,
                      });
                    }}
                    className={`px-2.5 py-1.5 rounded-lg text-xs transition-colors truncate max-w-[240px] num-tabular ${
                      active ? 'chip-selected' : 'chip-selectable'
                    }`}
                  >
                    {dateTag}
                    {isEn ? ': ' : '：'}
                    {localizeWorkoutName(item.workout.name, locale)}
                  </button>
                );
              })}
            </div>
          )}

          {mixPlan && (
            <span className="text-[11px] text-[#A1A1AA] num-tabular shrink-0">
              {mixPlan.needsCarbs
                ? pick(
                    `目标 ~${mixPlan.targetCarbG}g · ${mixPlan.bottles} 壶`,
                    `Target ~${mixPlan.targetCarbG}g · ${mixPlan.bottles} btl`
                  )
                : pick(`${mixPlan.bottles} 壶`, `${mixPlan.bottles} btl`)}
            </span>
          )}
        </div>
      )}

      {/* Flat Output Panel */}
      <div className="rounded-2xl bg-[#F7F7F5] p-4 space-y-2.5">
        {!mixPlan ? (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="text-xs text-[#52525B]">
              {pick('日历暂无待骑课表', 'No workouts scheduled on your calendar')}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {onOpenLibrary && (
                <button
                  type="button"
                  onClick={() => {
                    analytics.track('nutrition_gel_go_library', { authenticated });
                    onOpenLibrary();
                  }}
                  className="bg-white hover:bg-[#EAEAE4] text-[#18181B] h-8 px-3 rounded-[9px] text-xs font-medium transition-colors"
                >
                  {pick('去课表库选课', 'Browse Library')}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  analytics.track('nutrition_gel_go_calendar', { authenticated });
                  onOpenCalendar?.();
                }}
                className="btn-primary h-8 px-3.5 rounded-[9px] text-xs font-medium"
              >
                {pick('前往日历排课 →', 'Schedule on Calendar →')}
              </button>
            </div>
          </div>
        ) : !mixPlan.needsCarbs ? (
          <div className="text-xs font-medium text-[#18181B] num-tabular">{mixPlan.packSummary}</div>
        ) : mixPlan.emptyPantry ? (
          <div className="text-xs text-[#71717A]">
            {pick('暂未勾选在用补给', 'No active items')}
          </div>
        ) : (
          <>
            <div className="space-y-1">
              <div className="text-sm font-semibold text-[#18181B] num-tabular">
                {mixPlan.packSummary}
              </div>
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-[#71717A] num-tabular">
                <span>
                  <strong className="text-[#18181B] font-medium">{mixPlan.totalCarbG}g</strong>{' '}
                  {pick('碳水', 'carbs')}
                </span>
                <span>·</span>
                <span>~{mixPlan.actualCarbGPerHour} g/h</span>
                <span>·</span>
                <span>{mixPlan.totalKcal} kcal</span>
                <span>·</span>
                <span>
                  {pick('钠', 'Na')} {mixPlan.totalSodiumMg}mg
                </span>
                {mixPlan.totalCaffeineMg > 0 && (
                  <>
                    <span>·</span>
                    <span className="text-[#D94E1F]">
                      {pick('咖啡因', 'Caf')} {mixPlan.totalCaffeineMg}mg
                    </span>
                  </>
                )}
                <span>·</span>
                <span>
                  {mixPlan.bottles} {pick('壶', 'btl')} / {mixPlan.fluidMl}ml
                </span>
              </div>
            </div>

            {mixPlan.timeline.length > 0 && (
              <div className="divide-y divide-[#ECECE7]">
                {mixPlan.timeline.map((step) => {
                  const isCaf = step.role === 'caffeine_boost';
                  const stepName =
                    step.role === 'drink_mix' && (step.count || 1) > 1
                      ? `${step.product.name} ×${step.count}`
                      : step.product.name;
                  return (
                    <div
                      key={step.id}
                      className="flex items-center justify-between gap-3 py-1.5 text-xs num-tabular"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span
                          className={`w-10 shrink-0 font-medium ${
                            isCaf ? 'text-[#D94E1F]' : 'text-[#71717A]'
                          }`}
                        >
                          {step.timingLabel}
                        </span>
                        <span className="text-[#18181B] font-medium truncate">{stepName}</span>
                      </div>
                      <span
                        className={`text-[11px] shrink-0 ${
                          isCaf ? 'text-[#D94E1F]' : 'text-[#71717A]'
                        }`}
                      >
                        {step.note}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="pt-2.5 border-t border-[#ECECE7] flex flex-wrap items-center justify-between gap-2.5">
              <div className="text-[11px] num-tabular">
                {logStatus ? (
                  <span className={logStatus.tone === 'ok' ? 'text-[#15803D] font-medium' : 'text-[#B42318]'}>
                    {logStatus.text}
                  </span>
                ) : mixPlan.caffeineSafetyNote ? (
                  <span className={mixPlan.caffeineBlockedByCap ? 'text-[#D94E1F]' : 'text-[#A1A1AA]'}>
                    {mixPlan.caffeineSafetyNote}
                  </span>
                ) : null}
              </div>

              <button
                type="button"
                disabled={logging || mixPlan.items.length === 0}
                onClick={handleLogMixToMeals}
                className="bg-white hover:bg-[#EAEAE4] text-[#18181B] h-8 px-3.5 rounded-[9px] text-xs font-medium transition-colors shrink-0 disabled:opacity-50"
              >
                {logging
                  ? pick('记入中…', 'Logging…')
                  : pick('+ 记入今日饮食账本', '+ Log to Nutrition')}
              </button>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
