import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  CoachBrainState,
  CustomFuelProduct,
  CustomFuelProductKind,
  DailyNutritionDashboard,
  Workout,
  WorkoutFuelingPlan,
} from '../types';
import { formatDuration } from '../types';
import { localizeWorkoutName, useI18n } from '../i18n';
import { analytics } from '../services/analytics';
import { apiClient } from '../services/apiClient';
import { useFuelPantry } from '../hooks/useFuelPantry';
import {
  FUEL_QUICK_ADD_TEMPLATES,
  type FuelQuickAddTemplate,
} from '../utils/fuelPantryStorage';
import {
  buildPresetTargetWorkout,
  getFuelKindLabel,
  getFuelUnitLabel,
  hasRedundantSpecInName,
  planMultiGelMix,
  type QuickMixIntensity,
} from '../utils/multiGelPlanner';
import { buildLocalWorkoutFuelingPlan } from '../utils/workoutFuelingSchedule';

export interface CalendarFuelTarget {
  id: string;
  date: string; // YYYY-MM-DD
  workout: Workout;
}

interface GelPantryPlannerCardProps {
  authenticated: boolean;
  ftp: number;
  weightKg: number;
  coachBrainUpdatedAt?: string;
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

const SCENARIO_PRESETS: ReadonlyArray<{
  id: string;
  durationMin: number;
  intensity: QuickMixIntensity;
  labelZh: string;
  labelEn: string;
  blocks: Workout['blocks'];
}> = [
  {
    id: 'sc_60_thr',
    durationMin: 60,
    intensity: 'sweetspot_threshold',
    labelZh: '60m 阈值课',
    labelEn: '60m Threshold',
    blocks: [
      { type: 'Warmup', duration: 600, powerLow: 0.45, powerHigh: 0.65 },
      { type: 'SteadyState', duration: 600, power: 0.95 },
      { type: 'SteadyState', duration: 300, power: 0.5 },
      { type: 'SteadyState', duration: 600, power: 0.95 },
      { type: 'SteadyState', duration: 300, power: 0.5 },
      { type: 'SteadyState', duration: 600, power: 0.95 },
      { type: 'Cooldown', duration: 600, powerLow: 0.6, powerHigh: 0.4 },
    ],
  },
  {
    id: 'sc_90_sst',
    durationMin: 90,
    intensity: 'sweetspot_threshold',
    labelZh: '90m 甜区课',
    labelEn: '90m Sweet Spot',
    blocks: [
      { type: 'Warmup', duration: 600, powerLow: 0.45, powerHigh: 0.68 },
      { type: 'SteadyState', duration: 1200, power: 0.89 },
      { type: 'SteadyState', duration: 300, power: 0.55 },
      { type: 'SteadyState', duration: 1200, power: 0.89 },
      { type: 'SteadyState', duration: 300, power: 0.55 },
      { type: 'SteadyState', duration: 1200, power: 0.89 },
      { type: 'Cooldown', duration: 600, powerLow: 0.6, powerHigh: 0.4 },
    ],
  },
  {
    id: 'sc_150_end',
    durationMin: 150,
    intensity: 'endurance',
    labelZh: '2.5h 耐力骑',
    labelEn: '2.5h Endurance',
    blocks: [
      { type: 'Warmup', duration: 600, powerLow: 0.45, powerHigh: 0.62 },
      { type: 'SteadyState', duration: 7800, power: 0.68 },
      { type: 'Cooldown', duration: 600, powerLow: 0.62, powerHigh: 0.42 },
    ],
  },
  {
    id: 'sc_240_end',
    durationMin: 240,
    intensity: 'endurance',
    labelZh: '4h 长距离拉练',
    labelEn: '4h Long Ride',
    blocks: [
      { type: 'Warmup', duration: 600, powerLow: 0.45, powerHigh: 0.62 },
      { type: 'SteadyState', duration: 13200, power: 0.68 },
      { type: 'Cooldown', duration: 600, powerLow: 0.62, powerHigh: 0.42 },
    ],
  },
];

function formatCalendarChipDate(ymd: string, todayYmd: string, isEn: boolean): string {
  if (ymd === todayYmd) return isEn ? 'Today' : '今日';
  return ymd.slice(5).replace('-', '/');
}

export function GelPantryPlannerCard({
  authenticated,
  ftp,
  weightKg,
  coachBrainUpdatedAt,
  selectedDate,
  extraKj = 0,
  extraMin = 0,
  includePlanned = false,
  serverPantry,
  initialTargetWorkout,
  calendarWorkouts = [],
  focusNonce = 0,
  onClearTargetWorkout,
  onPantrySynced,
  onBrainUpdated,
  onMealLogged,
  onRequireAuth,
}: GelPantryPlannerCardProps) {
  const { locale, isEn, pick } = useI18n();
  const cardRef = useRef<HTMLElement>(null);
  const { pantry, toggleInStock, saveProduct, deleteProduct } = useFuelPantry({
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
  const [selectedScenarioId, setSelectedScenarioId] = useState<string>(
    calendarWorkouts.length > 0 ? '' : 'sc_90_sst'
  );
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
  const [enhancedPlan, setEnhancedPlan] = useState<{ reqKey: string; plan: WorkoutFuelingPlan } | null>(null);

  useEffect(() => {
    if (initialTargetWorkout) {
      setCustomWorkout(initialTargetWorkout);
      setLogStatus(null);
    }
  }, [initialTargetWorkout]);

  useEffect(() => {
    if (!focusNonce || !cardRef.current) return;
    setHighlighted(true);
    const timer = window.setTimeout(() => setHighlighted(false), 1600);
    return () => window.clearTimeout(timer);
  }, [focusNonce]);

  const inStockCount = useMemo(() => pantry.filter((p) => p.inStock).length, [pantry]);

  const existingIds = useMemo(() => new Set(pantry.map((p) => p.id)), [pantry]);
  const existingNames = useMemo(
    () => new Set(pantry.map((p) => p.name.trim().toLowerCase())),
    [pantry]
  );
  const availableTemplates = useMemo(
    () =>
      FUEL_QUICK_ADD_TEMPLATES.filter(
        (t) =>
          (!t.localeOnly || t.localeOnly === locale) &&
          !existingIds.has(t.id) &&
          !existingNames.has(t.product.name.trim().toLowerCase())
      ),
    [existingIds, existingNames, locale]
  );

  const activeCalendarEntry = useMemo<CalendarFuelTarget | null>(() => {
    if (selectedScenarioId) return null;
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
  }, [calendarWorkouts, selectedCalId, selectedDate, selectedScenarioId]);

  const activeTarget = useMemo(() => {
    if (customWorkout) return customWorkout;
    if (activeCalendarEntry) return activeCalendarEntry.workout;
    const sc =
      SCENARIO_PRESETS.find((s) => s.id === selectedScenarioId) || SCENARIO_PRESETS[0];
    return {
      ...buildPresetTargetWorkout(sc.durationMin, sc.intensity, locale),
      blocks: sc.blocks,
    };
  }, [customWorkout, activeCalendarEntry, selectedScenarioId, locale]);

  const inStockItems = useMemo(() => pantry.filter((p) => p.inStock), [pantry]);
  const usingDefaultPantry = inStockItems.length === 0;

  const mixPlan = useMemo(
    () =>
      planMultiGelMix({
        workout: activeTarget,
        pantry: inStockItems,
        ftp,
        weightKg,
        locale,
      }),
    [activeTarget, inStockItems, ftp, weightKg, locale]
  );

  const localFuelingPlan = useMemo(
    () =>
      buildLocalWorkoutFuelingPlan({
        workout: activeTarget,
        pantry: inStockItems,
        usingDefaultPantry,
        ftp,
        weightKg,
        locale,
      }),
    [activeTarget, inStockItems, usingDefaultPantry, ftp, weightKg, locale]
  );

  const enhancedReqKey = useMemo(() => {
    const pantrySig = usingDefaultPantry
      ? 'DEFAULT'
      : inStockItems
          .map((p) => `${p.id}:${p.name}:${p.kind}:${p.carbG}:${p.sodiumMg}:${p.caffeineMg}`)
          .sort()
          .join('|');
    return `${activeTarget.id}|${activeTarget.duration_seconds}|${Math.round(activeTarget.normalized_power_pct * 100)}|${activeTarget.blocks?.length || 0}|${Math.round(ftp / 25) * 25}|${Math.round(weightKg / 5) * 5}|${pantrySig}|${locale}|${coachBrainUpdatedAt || ''}`;
  }, [
    activeTarget.id,
    activeTarget.duration_seconds,
    activeTarget.normalized_power_pct,
    activeTarget.blocks,
    ftp,
    weightKg,
    usingDefaultPantry,
    inStockItems,
    locale,
    coachBrainUpdatedAt,
  ]);

  useEffect(() => {
    if (!mixPlan.needsCarbs || (activeTarget.duration_seconds || 0) <= 0) return;
    const controller = new AbortController();
    let active = true;
    const keySnapshot = enhancedReqKey;
    apiClient
      .getWorkoutFuelingPlan(
        {
          workout: {
            id: activeTarget.id,
            name: activeTarget.name,
            category: activeTarget.category,
            duration_seconds: activeTarget.duration_seconds,
            normalized_power_pct: activeTarget.normalized_power_pct,
            blocks: activeTarget.blocks || [],
          },
          ftp,
          weightKg,
          pantryItems: inStockItems,
          usingDefaultPantry,
        },
        { signal: controller.signal }
      )
      .then((res) => {
        if (!active || !res?.plan) return;
        setEnhancedPlan({ reqKey: keySnapshot, plan: res.plan });
      })
      .catch(() => {
        // Keep instant 0ms local plan on abort/network error
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [
    mixPlan.needsCarbs,
    enhancedReqKey,
    activeTarget.id,
    activeTarget.name,
    activeTarget.category,
    activeTarget.duration_seconds,
    activeTarget.normalized_power_pct,
    activeTarget.blocks,
    ftp,
    weightKg,
    inStockItems,
    usingDefaultPantry,
  ]);

  const activePlan =
    enhancedPlan && enhancedPlan.reqKey === enhancedReqKey ? enhancedPlan.plan : localFuelingPlan;

  const displayFuel = useMemo(() => {
    const estKcal = activePlan.packItems.reduce((sum, it) => {
      const matched = inStockItems.find(
        (p) => p.name === it.name && p.kind === it.kind
      );
      return sum + (matched ? matched.kcal * it.count : Math.round(it.carbG * 4));
    }, 0);
    const hours = Math.max(0.5, (activeTarget.duration_seconds || 3600) / 3600);
    return {
      packSummary: activePlan.packSummary,
      totalCarbG: activePlan.totalCarbG,
      totalKcal: estKcal,
      totalSodiumMg: activePlan.sodiumMg,
      totalCaffeineMg: activePlan.caffeineMg,
      bottles: activePlan.bottles,
      fluidMl: activePlan.fluidMl,
      actualCarbGPerHour: Math.round(activePlan.totalCarbG / hours),
    };
  }, [activePlan, inStockItems, activeTarget.duration_seconds]);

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

  const handleQuickAddTemplate = (tpl: FuelQuickAddTemplate) => {
    const prod = tpl.product;
    saveProduct({
      id: prod.id,
      name: isEn ? tpl.chipLabelEn.replace(/\s*\(.*?\)/g, '') : prod.name,
      kind: prod.kind,
      carbG: prod.carbG,
      kcal: prod.kcal,
      sodiumMg: prod.sodiumMg,
      caffeineMg: prod.caffeineMg,
      inStock: true,
    });
    analytics.track('nutrition_gel_pantry_save', {
      kind: prod.kind,
      carbG: prod.carbG,
      hasCaffeine: prod.caffeineMg > 0,
      quickAdd: true,
      templateId: tpl.id,
    });
    setLogStatus(null);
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
    if (!mixPlan.needsCarbs || activePlan.packItems.length === 0) return;
    if (!authenticated) {
      onRequireAuth?.();
      return;
    }
    const logDate = selectedDate || activeCalendarEntry?.date || todayYmd;
    const targetName = localizeWorkoutName(activeTarget.name, locale);
    const payload = {
      slot: 'ride_fuel' as const,
      rawText: isEn
        ? `On-bike mix (${targetName}): ${activePlan.packSummary}`
        : `车上补给（${targetName}）：${activePlan.packSummary}`,
      structuredItems: activePlan.packItems.map((it) => {
        const matched = inStockItems.find(
          (p) => p.name === it.name && p.kind === it.kind
        );
        return {
          name: it.name,
          portion: `${it.count}${getFuelUnitLabel(it.kind, it.count, locale)}`,
          kcal: matched ? matched.kcal * it.count : Math.round(it.carbG * 4),
          carbG: it.carbG,
          proteinG: 0,
          fatG: 0,
          source: 'custom' as const,
        };
      }),
      aiNote: [
        displayFuel.totalSodiumMg > 0
          ? isEn
            ? `Sodium ${displayFuel.totalSodiumMg}mg`
            : `含钠 ${displayFuel.totalSodiumMg}mg`
          : '',
        displayFuel.totalCaffeineMg > 0
          ? isEn
            ? `Caffeine ${displayFuel.totalCaffeineMg}mg`
            : `咖啡因 ${displayFuel.totalCaffeineMg}mg`
          : '',
      ]
        .filter(Boolean)
        .join(' · '),
    };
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
        totalCarbG: displayFuel.totalCarbG,
        kcal: displayFuel.totalKcal,
      });
      onMealLogged?.(res.dashboard);
      setLogStatus({
        tone: 'ok',
        text: pick(
          `✓ 已记入 ${logDate}（+${displayFuel.totalKcal} kcal · ${displayFuel.totalCarbG}g 碳水）`,
          `✓ Logged to ${logDate} (+${displayFuel.totalKcal} kcal · ${displayFuel.totalCarbG}g carbs)`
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
      className={`bg-white rounded-[20px] p-5 sm:p-6 space-y-4 transition-shadow duration-500 ${
        highlighted ? 'ring-1 ring-[#D94E1F]/35' : ''
      }`}
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold text-[#18181B]">
            {pick('车上补给', 'On-Bike Fuel')}
          </h2>
          {pantry.length > 0 && (
            <span className="text-[11px] text-[#A1A1AA] num-tabular">
              {inStockCount}/{pantry.length}
            </span>
          )}
        </div>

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
          className="text-xs font-medium text-[#71717A] hover:text-[#18181B] transition-colors shrink-0"
        >
          {showForm && !editingId
            ? pick('收起', 'Close')
            : pick('+ 自定义能量胶/饮品', '+ Custom Fuel')}
        </button>
      </div>

      {/* Quick-add Templates */}
      {availableTemplates.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {availableTemplates.map((tpl) => (
            <button
              key={tpl.id}
              type="button"
              onClick={() => handleQuickAddTemplate(tpl)}
              className="chip-selectable px-2.5 py-1.5 rounded-lg text-xs transition-colors min-h-[34px] num-tabular"
            >
              + {isEn ? tpl.chipLabelEn : tpl.chipLabelZh}
            </button>
          ))}
        </div>
      )}

      {/* Inline Add / Edit Form */}
      {showForm && (
        <form onSubmit={handleSaveForm} className="p-3.5 rounded-2xl bg-[#F7F7F5] space-y-2.5 text-xs">
          <div className="grid grid-cols-2 sm:grid-cols-6 gap-2">
            <input
              type="text"
              required
              value={draftName}
              onChange={(e) => setDraftName(e.target.value)}
              placeholder={pick('品牌/名称（如 WIN 双效黑胶）', 'Brand / Name (e.g. SiS Beta)')}
              className="col-span-2 h-9 px-3 rounded-[9px] bg-white text-[#18181B] placeholder-[#A1A1AA] focus:outline-none focus:ring-1 focus:ring-[#18181B]/25"
            />
            <select
              value={draftKind}
              onChange={(e) => handleKindChange(e.target.value as CustomFuelProductKind)}
              className="col-span-2 h-9 px-2.5 rounded-[9px] bg-white text-[#18181B] focus:outline-none focus:ring-1 focus:ring-[#18181B]/25"
            >
              {FUEL_KIND_OPTIONS.map((k) => (
                <option key={k} value={k}>
                  {getFuelKindLabel(k, locale)}
                </option>
              ))}
            </select>
            <label className="relative block">
              <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[11px] text-[#A1A1AA]">
                {pick('碳水', 'Carbs')}
              </span>
              <input
                type="number"
                min={1}
                max={150}
                required
                value={draftCarbG}
                onChange={(e) => handleCarbChange(e.target.value)}
                aria-label={pick('每份碳水（g）', 'Carbs per serving (g)')}
                className="w-full h-9 pl-10 pr-6 rounded-[9px] bg-white text-[#18181B] num-tabular focus:outline-none focus:ring-1 focus:ring-[#18181B]/25"
              />
              <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[11px] text-[#A1A1AA]">
                g
              </span>
            </label>
            <label className="relative block">
              <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[11px] text-[#A1A1AA]">
                {pick('热量', 'Energy')}
              </span>
              <input
                type="number"
                min={1}
                max={900}
                value={draftKcal}
                onChange={(e) => {
                  setKcalManual(true);
                  setDraftKcal(e.target.value);
                }}
                aria-label={pick('每份热量（kcal）', 'Energy per serving (kcal)')}
                className="w-full h-9 pl-10 pr-9 rounded-[9px] bg-white text-[#18181B] num-tabular focus:outline-none focus:ring-1 focus:ring-[#18181B]/25"
              />
              <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[11px] text-[#A1A1AA]">
                kcal
              </span>
            </label>
          </div>
          <div className="text-[11px] text-[#A1A1AA] -mt-1">
            {pick('以上均为每根 / 每份的含量', 'All values are per gel / serving')}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 flex-wrap">
              <label className="flex items-center gap-1.5 text-[#71717A]">
                <span>{pick('钠', 'Na')}</span>
                <input
                  type="number"
                  min={0}
                  max={2000}
                  value={draftSodium}
                  onChange={(e) => setDraftSodium(e.target.value)}
                  className="w-16 h-8.5 px-2 rounded-lg bg-white text-[#18181B] num-tabular focus:outline-none focus:ring-1 focus:ring-[#18181B]/25"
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
                  className="w-16 h-8.5 px-2 rounded-lg bg-white text-[#18181B] num-tabular focus:outline-none focus:ring-1 focus:ring-[#18181B]/25"
                />
                <span>mg</span>
              </label>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={resetForm}
                className="btn-surface h-8.5 px-3 rounded-lg"
              >
                {pick('取消', 'Cancel')}
              </button>
              <button
                type="submit"
                disabled={!draftName.trim()}
                className="btn-primary h-8.5 px-3.5 rounded-lg font-medium disabled:opacity-45"
              >
                {editingId ? pick('更新', 'Update') : pick('入柜', 'Add')}
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Stocked Items List */}
      {pantry.length > 0 && (
        <div className="divide-y divide-[#F2F2EE]">
          {pantry.map((item) => {
            const { hideCarb, hideCaf } = hasRedundantSpecInName(
              item.name,
              item.carbG,
              item.caffeineMg
            );
            return (
              <div
                key={item.id}
                className="py-2.5 flex items-center justify-between gap-2 text-xs num-tabular"
              >
                <button
                  type="button"
                  aria-pressed={item.inStock}
                  onClick={() => handleToggleProduct(item)}
                  className="flex items-center gap-2.5 min-w-0 flex-1 text-left py-0.5"
                >
                  <span
                    className={`w-5 h-5 rounded-md flex items-center justify-center shrink-0 text-[11px] font-semibold transition-colors ${
                      item.inStock
                        ? 'bg-[#18181B] text-white'
                        : 'bg-[#EFEFED] text-transparent'
                    }`}
                  >
                    ✓
                  </span>
                  <span
                    className={`font-medium truncate ${
                      item.inStock ? 'text-[#18181B]' : 'text-[#A1A1AA]'
                    }`}
                  >
                    {item.name}
                  </span>
                  <span className="text-[11px] text-[#71717A] shrink-0">
                    {!hideCarb && `${item.carbG}g`}
                    {item.sodiumMg > 0 && item.kind === 'drink_mix' ? ` · ${item.sodiumMg}mg` : ''}
                    {item.caffeineMg > 0 && !hideCaf && (
                      <span className="text-[#D94E1F]"> · {item.caffeineMg}mg</span>
                    )}
                  </span>
                </button>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => openEditForm(item)}
                    aria-label={pick(`修改 ${item.name}`, `Edit ${item.name}`)}
                    className="w-7 h-7 flex items-center justify-center rounded-md text-[#A1A1AA] hover:text-[#18181B] hover:bg-[#F4F4F0] transition-colors"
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
                    className="w-7 h-7 flex items-center justify-center rounded-md text-[#A1A1AA] hover:text-[#D94E1F] hover:bg-[#FEF2F0] transition-colors leading-none"
                  >
                    ×
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Multi-Gel Mix Planner — ALWAYS active (uses default standard multi-gel pool when cabinet is empty) */}
      <div className={`${pantry.length > 0 ? 'pt-4 border-t border-[#F2F2EE]' : 'pt-2'} space-y-3`}>
          {/* Workout / Scenario Target Selector */}
          {customWorkout ? (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 min-w-0 flex-wrap">
                <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] shrink-0" />
                <span className="font-semibold text-[#18181B] truncate">
                  {localizeWorkoutName(customWorkout.name, locale)}
                </span>
                <span className="text-[#71717A] num-tabular shrink-0">
                  {formatDuration(customWorkout.duration_seconds, locale)} · NP{' '}
                  {Math.round(customWorkout.normalized_power_pct * 100)}%
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setCustomWorkout(null);
                  setSelectedScenarioId(calendarWorkouts.length > 0 ? '' : 'sc_90_sst');
                  onClearTargetWorkout?.();
                  setLogStatus(null);
                  analytics.track('nutrition_gel_mix_target_change', {
                    mode: 'clear_workout',
                  });
                }}
                className="text-[11px] text-[#71717A] hover:text-[#18181B] shrink-0"
              >
                {pick('× 切换场景', '× Switch')}
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              {calendarWorkouts.length > 0 && (
                <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                  {calendarWorkouts.map((item) => {
                    const active = activeCalendarEntry?.id === item.id;
                    const dateTag = formatCalendarChipDate(item.date, todayYmd, isEn);
                    return (
                      <button
                        key={item.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => {
                          setSelectedScenarioId('');
                          setSelectedCalId(item.id);
                          setLogStatus(null);
                          analytics.track('nutrition_gel_mix_target_change', {
                            mode: 'calendar_planned',
                            workoutId: item.workout.id,
                            date: item.date,
                          });
                        }}
                        className={`px-2.5 py-1.5 rounded-lg text-xs transition-colors shrink-0 max-w-[220px] truncate num-tabular ${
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

              <div className="flex flex-wrap items-center gap-1.5">
                {SCENARIO_PRESETS.map((sc) => {
                  const active = !activeCalendarEntry && selectedScenarioId === sc.id;
                  return (
                    <button
                      key={sc.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        setSelectedScenarioId(sc.id);
                        setLogStatus(null);
                        analytics.track('nutrition_gel_mix_target_change', {
                          mode: 'scenario_preset',
                          durationMin: sc.durationMin,
                          intensity: sc.intensity,
                        });
                      }}
                      className={`px-2.5 py-1.5 rounded-lg text-xs transition-colors num-tabular ${
                        active ? 'chip-selected' : 'chip-selectable'
                      }`}
                    >
                      {isEn ? sc.labelEn : sc.labelZh}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Plan Output Panel */}
          <div className="rounded-2xl bg-[#F7F7F5] p-4 space-y-2.5">
            {!mixPlan.needsCarbs ? (
              <div className="text-xs font-medium text-[#18181B] num-tabular">
                {mixPlan.packSummary}
              </div>
            ) : (
              <>
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[11px] font-medium text-[#71717A]">
                      {activePlan.sourceLabel}
                    </span>
                    {activePlan.appliedConstraints?.map((label) => (
                      <span
                        key={label}
                        className="px-1.5 py-0.5 rounded bg-[#EEF6F0] text-[#15803D] text-[10.5px] font-medium"
                      >
                        {label}
                      </span>
                    ))}
                  </div>
                  <div className="text-sm font-semibold text-[#18181B] num-tabular">
                    {displayFuel.packSummary}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-[#71717A] num-tabular">
                    <span>
                      <strong className="text-[#18181B] font-medium">{displayFuel.totalCarbG}g</strong>{' '}
                      {pick('碳水', 'carbs')}
                    </span>
                    <span>·</span>
                    <span>~{displayFuel.actualCarbGPerHour} g/h</span>
                    <span>·</span>
                    <span>{displayFuel.totalKcal} kcal</span>
                    <span>·</span>
                    <span>
                      {pick('钠', 'Na')} {displayFuel.totalSodiumMg}mg
                    </span>
                    {displayFuel.totalCaffeineMg > 0 && (
                      <>
                        <span>·</span>
                        <span className="text-[#D94E1F]">
                          {pick('咖啡因', 'Caf')} {displayFuel.totalCaffeineMg}mg
                        </span>
                      </>
                    )}
                    <span>·</span>
                    <span>
                      {displayFuel.bottles} {pick('壶', 'btl')} / {displayFuel.fluidMl}ml
                    </span>
                  </div>
                </div>

                {activePlan.timeline.length > 0 && (
                  <div className="space-y-2">
                    <div className="divide-y divide-[#ECECE7]">
                      {activePlan.timeline.map((step, idx) => {
                        const isCaf = Boolean(step.isCaffeine);
                        return (
                          <div
                            key={`${step.minuteLabel}_${idx}`}
                            className="flex items-start sm:items-baseline justify-between gap-2.5 py-1.5 text-xs num-tabular"
                          >
                            <div className="flex flex-col sm:flex-row sm:items-baseline sm:gap-2.5 min-w-0 flex-1">
                              <span
                                className={`sm:w-[4.75rem] shrink-0 font-semibold ${
                                  isCaf ? 'text-[#D94E1F]' : 'text-[#52525B]'
                                }`}
                              >
                                {step.minuteLabel}
                              </span>
                              <span className="text-[#71717A] min-w-0 leading-snug">
                                {step.phaseAnchor}
                              </span>
                            </div>
                            <span
                              className={`font-medium text-right shrink-0 ${
                                isCaf ? 'text-[#D94E1F]' : 'text-[#18181B]'
                              }`}
                            >
                              {step.itemText}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                    {activePlan.rationale && (
                      <p className="text-[11px] text-[#52525B] leading-relaxed">
                        {activePlan.rationale}
                      </p>
                    )}
                  </div>
                )}

                <div className="pt-2.5 border-t border-[#ECECE7] flex flex-wrap items-center justify-between gap-2.5">
                  <div className="text-[11px] num-tabular">
                    {logStatus ? (
                      <span
                        className={
                          logStatus.tone === 'ok'
                            ? 'text-[#15803D] font-medium'
                            : 'text-[#B42318]'
                        }
                      >
                        {logStatus.text}
                      </span>
                    ) : activePlan.caffeineSafetyNote ? (
                      <span
                        className={
                          activePlan.caffeineMg > 0 || activePlan.appliedConstraints?.length
                            ? 'text-[#71717A]'
                            : 'text-[#D94E1F]'
                        }
                      >
                        {activePlan.caffeineSafetyNote}
                      </span>
                    ) : null}
                  </div>

                  <button
                    type="button"
                    disabled={logging || activePlan.packItems.length === 0}
                    onClick={handleLogMixToMeals}
                    className="bg-white hover:bg-[#EAEAE4] text-[#18181B] h-8.5 px-3.5 rounded-[9px] text-xs font-medium transition-colors shrink-0 disabled:opacity-50"
                  >
                    {logging
                      ? pick('记入中…', 'Logging…')
                      : pick('+ 记入今日饮食', '+ Log to Today')}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
    </section>
  );
}
