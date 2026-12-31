/**
 * Pure multi-gel / drink-mix / solid-bar fueling planner engine.
 * Zero React imports so it runs identically in browser UI, server validation, and Node verification tests.
 */
import type {
  CustomFuelProduct,
  CustomFuelProductKind,
  FoodItemEstimate,
  Workout,
} from '../types.ts';
import { expandBlocks, getBlockPower } from '../types.ts';
import { calculateOnBikeFueling } from './onBikeFueling.ts';

export const FUEL_PANTRY_STORAGE_KEY = 'chub_fuel_pantry_v1';
export const FUEL_PANTRY_EVENT = 'chub:fuel-pantry-change';
export const MAX_SAFE_CAFFEINE_MG = 200;
export const MAX_PANTRY_ITEMS = 30;

export type QuickMixIntensity = 'endurance' | 'sweetspot_threshold' | 'vo2_sprint';

export const QUICK_DURATION_OPTIONS = [60, 90, 120, 180, 240] as const;

const VALID_KINDS = new Set<CustomFuelProductKind>([
  'isotonic_gel',
  'high_carb_gel',
  'caffeine_gel',
  'drink_mix',
  'solid_bar',
]);

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function getDefaultFuelPantry(locale: 'zh' | 'en' = 'zh'): CustomFuelProduct[] {
  if (locale === 'en') {
    return [
      {
        id: 'preset_iso_25',
        name: 'Isotonic Gel',
        kind: 'isotonic_gel',
        carbG: 25,
        kcal: 100,
        sodiumMg: 110,
        caffeineMg: 0,
        inStock: true,
      },
      {
        id: 'preset_caf_30_75',
        name: 'Caffeine Gel',
        kind: 'caffeine_gel',
        carbG: 30,
        kcal: 120,
        sodiumMg: 100,
        caffeineMg: 75,
        inStock: true,
      },
      {
        id: 'preset_mix_40',
        name: 'Electrolyte Mix',
        kind: 'drink_mix',
        carbG: 40,
        kcal: 160,
        sodiumMg: 300,
        caffeineMg: 0,
        inStock: true,
      },
      {
        id: 'preset_hc_40',
        name: 'SiS Beta Gel',
        kind: 'high_carb_gel',
        carbG: 40,
        kcal: 160,
        sodiumMg: 50,
        caffeineMg: 0,
        inStock: false,
      },
      {
        id: 'preset_maurten_caf100',
        name: 'Maurten Caf 100',
        kind: 'caffeine_gel',
        carbG: 25,
        kcal: 100,
        sodiumMg: 55,
        caffeineMg: 100,
        inStock: false,
      },
      {
        id: 'preset_solid_bar_35',
        name: 'Energy Bar',
        kind: 'solid_bar',
        carbG: 35,
        kcal: 155,
        sodiumMg: 120,
        caffeineMg: 0,
        inStock: false,
      },
    ];
  }

  return [
    {
      id: 'preset_iso_25',
      name: '等渗胶',
      kind: 'isotonic_gel',
      carbG: 25,
      kcal: 100,
      sodiumMg: 110,
      caffeineMg: 0,
      inStock: true,
    },
    {
      id: 'preset_caf_30_75',
      name: '咖啡因胶',
      kind: 'caffeine_gel',
      carbG: 30,
      kcal: 120,
      sodiumMg: 100,
      caffeineMg: 75,
      inStock: true,
    },
    {
      id: 'preset_mix_40',
      name: '电解质碳水粉',
      kind: 'drink_mix',
      carbG: 40,
      kcal: 160,
      sodiumMg: 300,
      caffeineMg: 0,
      inStock: true,
    },
    {
      id: 'preset_hc_40',
      name: 'SiS Beta 双源胶',
      kind: 'high_carb_gel',
      carbG: 40,
      kcal: 160,
      sodiumMg: 50,
      caffeineMg: 0,
      inStock: false,
    },
    {
      id: 'preset_maurten_caf100',
      name: 'Maurten Caf 100',
      kind: 'caffeine_gel',
      carbG: 25,
      kcal: 100,
      sodiumMg: 55,
      caffeineMg: 100,
      inStock: false,
    },
    {
      id: 'preset_solid_bar_35',
      name: '固态能量棒',
      kind: 'solid_bar',
      carbG: 35,
      kcal: 155,
      sodiumMg: 120,
      caffeineMg: 0,
      inStock: false,
    },
  ];
}

const LEGACY_PRESET_NAME_MAP: Record<string, Record<string, string>> = {
  preset_iso_25: { '25g 等渗胶': '等渗胶', 'Isotonic Gel 25g': 'Isotonic Gel' },
  preset_caf_30_75: { '30g 咖啡因胶 (75mg)': '咖啡因胶', 'Caffeine Gel 30g': 'Caffeine Gel' },
  preset_mix_40: { '40g 电解质碳水粉': '电解质碳水粉', 'Electrolyte Carb Mix 40g': 'Electrolyte Mix' },
  preset_hc_40: { 'SiS Beta Fuel Gel 40g': 'SiS Beta Gel' },
  preset_solid_bar_35: { 'Solid Energy Bar 35g': 'Energy Bar' },
};

export function hasRedundantSpecInName(name: string, carbG: number, caffeineMg: number): {
  hideCarb: boolean;
  hideCaf: boolean;
} {
  const lower = String(name || '').toLowerCase();
  const hideCarb = new RegExp(`(?:^|[^0-9])${carbG}\\s*g(?:$|[^a-z])`, 'i').test(lower);
  const hideCaf =
    caffeineMg > 0 &&
    (new RegExp(`(?:^|[^0-9])${caffeineMg}\\s*mg`, 'i').test(lower) ||
      new RegExp(`caf\\s*${caffeineMg}(?:$|[^0-9])`, 'i').test(lower));
  return { hideCarb, hideCaf };
}

export function sanitizeFuelProduct(raw: unknown): CustomFuelProduct | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const rawId = String(obj.id || '').trim().slice(0, 64);
  const id =
    rawId && /^[a-zA-Z0-9_-]+$/.test(rawId)
      ? rawId
      : `fuel_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const rawName = String(obj.name || '').trim().slice(0, 32);
  const name = LEGACY_PRESET_NAME_MAP[id]?.[rawName] || rawName;
  if (!name) return null;

  const rawKind = String(obj.kind || 'isotonic_gel') as CustomFuelProductKind;
  const kind: CustomFuelProductKind = VALID_KINDS.has(rawKind) ? rawKind : 'isotonic_gel';

  const carbG = Math.max(1, Math.min(150, Math.round(Number(obj.carbG) || 0)));
  const rawKcal = Number(obj.kcal);
  const kcal =
    Number.isFinite(rawKcal) && rawKcal > 0
      ? Math.max(1, Math.min(900, Math.round(rawKcal)))
      : Math.round(carbG * 4);
  const sodiumMg = Math.max(0, Math.min(2000, Math.round(Number(obj.sodiumMg) || 0)));
  const caffeineMg = Math.max(0, Math.min(400, Math.round(Number(obj.caffeineMg) || 0)));

  return {
    id,
    name,
    kind,
    carbG,
    kcal,
    sodiumMg,
    caffeineMg,
    inStock: Boolean(obj.inStock),
  };
}

export function sanitizeFuelPantry(raw: unknown): CustomFuelProduct[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: CustomFuelProduct[] = [];
  for (const entry of raw) {
    if (out.length >= MAX_PANTRY_ITEMS) break;
    const item = sanitizeFuelProduct(entry);
    if (!item || seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

export function readFuelPantry(
  locale: 'zh' | 'en' = 'zh',
  storage?: StorageLike | null
): CustomFuelProduct[] {
  try {
    const store =
      storage !== undefined
        ? storage
        : typeof window !== 'undefined' && typeof window.localStorage !== 'undefined'
          ? window.localStorage
          : null;
    if (!store) return getDefaultFuelPantry(locale);
    const raw = store.getItem(FUEL_PANTRY_STORAGE_KEY);
    if (!raw) return getDefaultFuelPantry(locale);
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return getDefaultFuelPantry(locale);
    return sanitizeFuelPantry(parsed);
  } catch {
    return getDefaultFuelPantry(locale);
  }
}

export function writeFuelPantry(
  items: CustomFuelProduct[],
  storage?: StorageLike | null
): void {
  const clean = sanitizeFuelPantry(items);
  try {
    const store =
      storage !== undefined
        ? storage
        : typeof window !== 'undefined' && typeof window.localStorage !== 'undefined'
          ? window.localStorage
          : null;
    store?.setItem(FUEL_PANTRY_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // ignore private-mode or quota errors
  }
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    try {
      window.dispatchEvent(new CustomEvent<CustomFuelProduct[]>(FUEL_PANTRY_EVENT, { detail: clean }));
    } catch {
      // ignore
    }
  }
}

export function getFuelKindLabel(kind: CustomFuelProductKind, locale: 'zh' | 'en' = 'zh'): string {
  if (locale === 'en') {
    switch (kind) {
      case 'isotonic_gel':
        return 'Isotonic Gel';
      case 'high_carb_gel':
        return 'High-Carb Gel';
      case 'caffeine_gel':
        return 'Caffeine Gel';
      case 'drink_mix':
        return 'Drink Mix';
      case 'solid_bar':
        return 'Solid Bar';
    }
  }
  switch (kind) {
    case 'isotonic_gel':
      return '等渗胶';
    case 'high_carb_gel':
      return '高碳双源胶';
    case 'caffeine_gel':
      return '咖啡因胶';
    case 'drink_mix':
      return '碳水粉';
    case 'solid_bar':
      return '固态能量棒';
  }
}

export function getFuelUnitLabel(
  kind: CustomFuelProductKind,
  count: number,
  locale: 'zh' | 'en' = 'zh'
): string {
  if (locale === 'en') {
    switch (kind) {
      case 'drink_mix':
        return count === 1 ? 'scoop' : 'scoops';
      case 'solid_bar':
        return count === 1 ? 'bar' : 'bars';
      default:
        return count === 1 ? 'gel' : 'gels';
    }
  }
  switch (kind) {
    case 'drink_mix':
      return '份';
    case 'solid_bar':
      return '根';
    default:
      return '根';
  }
}

export function formatPresetDuration(durationMin: number, locale: 'zh' | 'en' = 'zh'): string {
  if (durationMin >= 120 && durationMin % 60 === 0) return `${durationMin / 60}h`;
  return locale === 'en' ? `${durationMin}m` : `${durationMin}m`;
}

export function buildPresetTargetWorkout(
  durationMin: number,
  intensity: QuickMixIntensity,
  locale: 'zh' | 'en' = 'zh'
): Pick<Workout, 'id' | 'name' | 'duration_seconds' | 'normalized_power_pct' | 'category' | 'blocks'> {
  const safeMin = Math.max(30, Math.min(480, Math.round(durationMin)));
  const durLabel = formatPresetDuration(safeMin, locale);
  if (intensity === 'vo2_sprint') {
    return {
      id: `preset_${safeMin}_vo2`,
      name: locale === 'en' ? `${durLabel} VO2max / Sprint` : `${durLabel} VO2max 冲刺`,
      duration_seconds: safeMin * 60,
      normalized_power_pct: 0.96,
      category: 'vo2max',
      blocks: [],
    };
  }
  if (intensity === 'sweetspot_threshold') {
    return {
      id: `preset_${safeMin}_sst`,
      name: locale === 'en' ? `${durLabel} Sweet Spot / Threshold` : `${durLabel} 甜区阈值`,
      duration_seconds: safeMin * 60,
      normalized_power_pct: 0.88,
      category: 'threshold',
      blocks: [],
    };
  }
  return {
    id: `preset_${safeMin}_end`,
    name: locale === 'en' ? `${durLabel} Aerobic Endurance` : `${durLabel} 有氧耐力`,
    duration_seconds: safeMin * 60,
    normalized_power_pct: 0.68,
    category: 'endurance',
    blocks: [],
  };
}

export interface MultiGelPlanInput {
  workout: Pick<Workout, 'id' | 'name' | 'duration_seconds' | 'normalized_power_pct' | 'category'> & {
    blocks?: Workout['blocks'];
  };
  pantry: CustomFuelProduct[];
  ftp?: number;
  weightKg?: number;
  locale?: 'zh' | 'en';
}

export interface MultiGelPackItem {
  product: CustomFuelProduct;
  count: number;
  totalCarbG: number;
  totalKcal: number;
  totalSodiumMg: number;
  totalCaffeineMg: number;
}

export interface MultiGelTimelineStep {
  id: string;
  minute: number | null; // null = sip throughout ride
  timingLabel: string;
  product: CustomFuelProduct;
  count?: number;
  role: 'drink_mix' | 'solid_base' | 'caffeine_boost' | 'carb_fill';
  note: string;
}

export interface MultiGelMixPlan {
  needsCarbs: boolean;
  emptyPantry: boolean;
  inStockCount: number;
  durationMin: number;
  isHighIntensity: boolean;
  isSweetSpotOrAbove: boolean;
  targetCarbG: number;
  maxSafeCarbG: number;
  targetLowGPerHour: number;
  targetHighGPerHour: number;
  targetSodiumMg: number;
  bottles: number;
  fluidMl: number;
  estKj: number;
  items: MultiGelPackItem[];
  totalCarbG: number;
  totalKcal: number;
  totalSodiumMg: number;
  totalCaffeineMg: number;
  actualCarbGPerHour: number;
  timeline: MultiGelTimelineStep[];
  packSummary: string;
  previewLabel: string;
  rationale: string[];
  caffeineSafetyNote: string | null;
  caffeineBlockedByCap: boolean;
}

function isHighIntensity(ifPct: number, category: string): boolean {
  if (ifPct >= 0.85) return true;
  const cat = String(category || '').toLowerCase();
  return cat === 'threshold' || cat === 'vo2max' || cat === 'vo2' || cat === 'anaerobic';
}

function isSweetSpotOrHigher(ifPct: number, category: string): boolean {
  if (ifPct >= 0.80) return true;
  const cat = String(category || '').toLowerCase();
  return cat === 'sweetspot' || cat === 'sweet_spot' || cat === 'tempo' || isHighIntensity(ifPct, cat);
}

/**
 * Finds the minute offset of the first sustained hard work interval (if blocks exist),
 * so caffeine gel is timed 25–30 minutes ahead of peak demand.
 */
export function detectMainIntervalOffsetMin(
  workout: { duration_seconds: number; blocks?: Workout['blocks'] }
): number | null {
  const blocks = workout.blocks;
  if (!Array.isArray(blocks) || blocks.length === 0) return null;
  const expanded = expandBlocks(blocks);
  let elapsedSec = 0;
  for (const b of expanded) {
    const dur = Math.max(0, Number(b.duration) || 0);
    const p = getBlockPower(b);
    if (dur >= 60 && p >= 0.83) {
      return Math.round(elapsedSec / 60);
    }
    elapsedSec += dur;
  }
  return null;
}

function formatBottleCount(bottles: number): string {
  return Number.isInteger(bottles) ? String(bottles) : bottles.toFixed(1);
}

function shortProductTag(product: CustomFuelProduct, locale: 'zh' | 'en'): string {
  switch (product.kind) {
    case 'drink_mix':
      return locale === 'en' ? 'mix' : '粉';
    case 'solid_bar':
      return locale === 'en' ? 'bar' : '棒';
    case 'caffeine_gel':
      return locale === 'en' ? 'caf gel' : '咖啡因胶';
    case 'high_carb_gel':
      return locale === 'en' ? 'high-carb' : '高碳胶';
    default:
      return locale === 'en' ? 'iso gel' : '等渗胶';
  }
}

function solveBestGelCombo(
  pool: CustomFuelProduct[],
  targetG: number,
  maxCapG: number,
  preferHighCarb: boolean
): Map<string, number> {
  const counts = new Map<string, number>();
  if (pool.length === 0 || targetG <= 0) return counts;

  // Deduplicate by keeping distinct options ordered by preference
  const ordered = [...pool].sort((a, b) => {
    if (preferHighCarb) {
      const ra = a.kind === 'high_carb_gel' ? 0 : 1;
      const rb = b.kind === 'high_carb_gel' ? 0 : 1;
      if (ra !== rb) return ra - rb;
    } else {
      const ra = a.kind === 'isotonic_gel' ? 0 : 1;
      const rb = b.kind === 'isotonic_gel' ? 0 : 1;
      if (ra !== rb) return ra - rb;
    }
    return b.carbG - a.carbG;
  });

  // Bound search cleanly to at most 3 distinct gel types and modest counts
  const candidates = ordered.slice(0, 3);
  const effectiveCeiling = Math.max(targetG, maxCapG + 8);
  const maxEach = candidates.map((p) => Math.max(0, Math.min(10, Math.ceil((effectiveCeiling + p.carbG) / p.carbG))));

  let bestScore = Infinity;
  let bestVec: number[] = candidates.map(() => 0);

  const cur = new Array<number>(candidates.length).fill(0);
  const dfs = (idx: number, sumCarb: number, totalUnits: number) => {
    if (idx === candidates.length) {
      if (sumCarb > effectiveCeiling + 12 && totalUnits > 1) return;
      const diff = sumCarb - targetG;
      // Slightly penalize overshooting above target, strongly penalize exceeding GI cap
      let score = diff >= 0 ? diff * 1.15 : Math.abs(diff) * 1.0;
      if (sumCarb > maxCapG + 12) score += (sumCarb - maxCapG) * 3;
      // Tiny penalty per extra packet so fewer wrappers win ties
      score += totalUnits * 0.4;
      // Prefer dual-source high-carb gels when high demand
      if (preferHighCarb) {
        const usedHc = candidates.some((c, i) => c.kind === 'high_carb_gel' && cur[i] > 0);
        if (usedHc) score -= 2.5;
      }
      // Slight preference for using isotonic variety when pairing alongside high-carb & target is >= 50g
      if (targetG >= 50 && candidates.length >= 2) {
        const distinctUsed = cur.filter((x) => x > 0).length;
        if (distinctUsed >= 2) score -= 1.2;
      }
      if (score < bestScore) {
        bestScore = score;
        bestVec = [...cur];
      }
      return;
    }
    const prod = candidates[idx];
    const limit = maxEach[idx];
    for (let c = 0; c <= limit; c++) {
      const nextSum = sumCarb + c * prod.carbG;
      if (c > 0 && nextSum > effectiveCeiling + prod.carbG) break;
      cur[idx] = c;
      dfs(idx + 1, nextSum, totalUnits + c);
    }
    cur[idx] = 0;
  };

  dfs(0, 0, 0);

  for (let i = 0; i < candidates.length; i++) {
    if (bestVec[i] > 0) counts.set(candidates[i].id, bestVec[i]);
  }
  return counts;
}

export function planMultiGelMix(input: MultiGelPlanInput): MultiGelMixPlan {
  const locale = input.locale === 'en' ? 'en' : 'zh';
  const durationSec = Math.max(0, Number(input.workout.duration_seconds) || 0);
  const durationMin = Math.round(durationSec / 60);
  const ifPct = Math.max(0.3, Math.min(1.5, Number(input.workout.normalized_power_pct) || 0.65));
  const highIntensity = isHighIntensity(ifPct, input.workout.category || '');
  const sweetSpotOrAbove = isSweetSpotOrHigher(ifPct, input.workout.category || '');

  const base = calculateOnBikeFueling({
    workout: input.workout,
    ftp: input.ftp,
    weightKg: input.weightKg,
    gelSpec: '25g',
    locale,
  });

  const activeProducts = sanitizeFuelPantry(input.pantry).filter((p) => p.inStock);

  if (!base.needsCarbs || durationSec <= 0) {
    const bottleText = formatBottleCount(base.bottles);
    const summary =
      base.bottles > 0
        ? locale === 'en'
          ? `${bottleText} ${base.bottles === 1 ? 'bottle' : 'bottles'} electrolytes (${base.fluidMl}ml)`
          : `${bottleText} 壶电解质水（${base.fluidMl}ml）`
        : locale === 'en'
          ? 'No fueling required'
          : '无需补给';
    return {
      needsCarbs: false,
      emptyPantry: activeProducts.length === 0,
      inStockCount: activeProducts.length,
      durationMin,
      isHighIntensity: highIntensity,
      isSweetSpotOrAbove: sweetSpotOrAbove,
      targetCarbG: 0,
      maxSafeCarbG: 0,
      targetLowGPerHour: 0,
      targetHighGPerHour: 0,
      targetSodiumMg: base.sodiumMg,
      bottles: base.bottles,
      fluidMl: base.fluidMl,
      estKj: base.estKj,
      items: [],
      totalCarbG: 0,
      totalKcal: 0,
      totalSodiumMg: 0,
      totalCaffeineMg: 0,
      actualCarbGPerHour: 0,
      timeline: [],
      packSummary: summary,
      previewLabel: summary,
      rationale: [
        locale === 'en'
          ? 'Under 75 min easy riding relies on muscle glycogen — electrolytes & water are sufficient.'
          : '75 分钟内低强度有氧依赖现有肌糖原，补水与电解质即可。',
      ],
      caffeineSafetyNote: null,
      caffeineBlockedByCap: false,
    };
  }

  // Exact physiological target carbs (aligned with calculateOnBikeFueling ceilings)
  const hours = durationSec / 3600;
  const strictCapTotalG = Math.min(90 * hours, base.estKj * 0.14);
  let targetCarbG = 0;
  if (base.tier === 'short_hard') {
    targetCarbG = Math.round(Math.min(35, Math.max(25, strictCapTotalG)));
  } else {
    let rawMid = highIntensity ? 56 : 50;
    let rawHigh = 60;
    if (base.tier === 'long_aerobic') {
      rawHigh = 75;
      rawMid = highIntensity ? 72 : 66;
    } else if (base.tier === 'long_endurance') {
      rawHigh = 90;
      rawMid = highIntensity ? 82 : 74;
    }
    const tierMaxTotalG = Math.min(rawHigh * hours, strictCapTotalG);
    targetCarbG = Math.max(20, Math.round(Math.min(rawMid * hours, tierMaxTotalG)));
  }
  const maxSafeCarbG = Math.max(targetCarbG, Math.round(strictCapTotalG));

  if (activeProducts.length === 0) {
    return {
      needsCarbs: true,
      emptyPantry: true,
      inStockCount: 0,
      durationMin,
      isHighIntensity: highIntensity,
      isSweetSpotOrAbove: sweetSpotOrAbove,
      targetCarbG,
      maxSafeCarbG,
      targetLowGPerHour: base.targetLowGPerHour,
      targetHighGPerHour: base.targetHighGPerHour,
      targetSodiumMg: base.sodiumMg,
      bottles: base.bottles,
      fluidMl: base.fluidMl,
      estKj: base.estKj,
      items: [],
      totalCarbG: 0,
      totalKcal: 0,
      totalSodiumMg: 0,
      totalCaffeineMg: 0,
      actualCarbGPerHour: 0,
      timeline: [],
      packSummary: locale === 'en' ? 'Select in-stock items above' : '请在上方勾选手头在用补给',
      previewLabel: '',
      rationale: [],
      caffeineSafetyNote: null,
      caffeineBlockedByCap: false,
    };
  }

  // Group stocked products
  const drinkMixes = activeProducts.filter((p) => p.kind === 'drink_mix').sort((a, b) => a.carbG - b.carbG);
  const solidBars = activeProducts.filter((p) => p.kind === 'solid_bar').sort((a, b) => a.carbG - b.carbG);
  const caffeineGels = activeProducts.filter((p) => p.kind === 'caffeine_gel').sort((a, b) => a.carbG - b.carbG);
  const highCarbGels = activeProducts.filter((p) => p.kind === 'high_carb_gel').sort((a, b) => b.carbG - a.carbG);
  const isotonicGels = activeProducts.filter((p) => p.kind === 'isotonic_gel').sort((a, b) => a.carbG - b.carbG);

  const regularGels = [...highCarbGels, ...isotonicGels];
  const nonCafAlternatives = drinkMixes.length + solidBars.length + regularGels.length;

  const alloc = new Map<string, number>();
  const addQty = (prod: CustomFuelProduct, qty: number) => {
    if (qty <= 0) return;
    alloc.set(prod.id, (alloc.get(prod.id) || 0) + qty);
  };
  let remainingG = targetCarbG;
  let runningCaffeineMg = 0;
  let caffeineBlockedByCap = false;
  const rationale: string[] = [];

  // 1) Drink mix base (liquid carbs + sodium, prevents palate fatigue from eating gels only)
  if (drinkMixes.length > 0) {
    const mix = drinkMixes[0];
    const hasOtherFuel = solidBars.length > 0 || regularGels.length > 0 || caffeineGels.length > 0;
    const bottleSlots = Math.max(1, Math.floor(base.bottles + 0.25));

    if (!hasOtherFuel) {
      // Single-type fallback: use drink mix cleanly to hit target
      const qty = Math.max(1, Math.min(Math.max(bottleSlots, Math.ceil(targetCarbG / mix.carbG)), Math.round(targetCarbG / mix.carbG) || 1));
      addQty(mix, qty);
      remainingG -= qty * mix.carbG;
      rationale.push(
        locale === 'en'
          ? `Liquid-only plan: ${qty} ${getFuelUnitLabel('drink_mix', qty, locale)} across ${formatBottleCount(base.bottles)} bottles (${qty * mix.carbG}g carbs).`
          : `单品碳水粉方案：${qty} 份溶入 ${formatBottleCount(base.bottles)} 壶水（${qty * mix.carbG}g 碳水）。`
      );
    } else if (targetCarbG >= mix.carbG * 0.85 || (regularGels.length === 0 && caffeineGels.length === 0)) {
      // Target ~33%–48% of ride carbs via bottle mix, leaving room for caffeine/gels
      const shareTarget = targetCarbG * 0.44;
      let mixCount = Math.max(1, Math.round(shareTarget / mix.carbG));
      mixCount = Math.min(mixCount, bottleSlots);
      // Avoid crowding out gels/caffeine on short/mid rides
      const willReserveCaf =
        caffeineGels.length > 0 && (sweetSpotOrAbove || durationMin >= 90) && caffeineGels[0].caffeineMg <= MAX_SAFE_CAFFEINE_MG;
      const reserveG = willReserveCaf ? caffeineGels[0].carbG : regularGels.length > 0 ? regularGels[0].carbG : 0;
      while (mixCount > 1 && mixCount * mix.carbG > targetCarbG - reserveG) {
        mixCount -= 1;
      }
      if (mixCount * mix.carbG <= maxSafeCarbG + 10) {
        addQty(mix, mixCount);
        remainingG -= mixCount * mix.carbG;
        const pctShare = Math.round(((mixCount * mix.carbG) / Math.max(1, targetCarbG)) * 100);
        rationale.push(
          locale === 'en'
            ? `Drink mix carries ~${pctShare}% liquid carbs + ${mixCount * mix.sodiumMg}mg sodium to cut gel palate fatigue.`
            : `碳水粉承担约 ${pctShare}% 液态碳水及 ${mixCount * mix.sodiumMg}mg 钠，避免全程干吃胶腻嗓子。`
        );
      }
    }
  }

  // 2) Long-ride (>= 150 min) solid bar base in the first 45–60 min
  if (durationMin >= 150 && solidBars.length > 0 && remainingG >= solidBars[0].carbG - 8) {
    const bar = solidBars[0];
    addQty(bar, 1);
    remainingG -= bar.carbG;
    rationale.push(
      locale === 'en'
        ? `Ride is ≥150m: 1 solid bar early (35–55m) keeps stomach settled before late-ride gels.`
        : `骑行 ≥150 分钟：前半程先用 1 根固态能量棒垫底，后程再切液态胶更好吸收。`
    );
  }

  // 3) Caffeine gel strategic slot & <= 200mg strict safety cap
  const wantsCaffeine = caffeineGels.length > 0 && (sweetSpotOrAbove || durationMin >= 90);
  if (wantsCaffeine) {
    const safeCafPool = caffeineGels.filter((g) => g.caffeineMg <= MAX_SAFE_CAFFEINE_MG);
    if (safeCafPool.length === 0) {
      caffeineBlockedByCap = true;
    } else {
      // Pick best fit caffeine gel (prefer moderate caffeine <= 100mg when ride < 150m)
      const chosenCaf =
        safeCafPool.find((g) => g.caffeineMg > 0 && g.caffeineMg <= 100) ||
        safeCafPool[0];
      const maxCafCountBySafety =
        chosenCaf.caffeineMg > 0
          ? Math.max(0, Math.floor(MAX_SAFE_CAFFEINE_MG / chosenCaf.caffeineMg))
          : 2;
      const desiredCafCount =
        durationMin >= 180 && remainingG >= chosenCaf.carbG * 2 - 6 ? Math.min(2, maxCafCountBySafety) : Math.min(1, maxCafCountBySafety);

      // Don't double-up on caffeine if rider still has plenty of non-caffeine options and ride < 180m
      let placedCaf = 0;
      for (let i = 0; i < desiredCafCount; i++) {
        if (runningCaffeineMg + chosenCaf.caffeineMg > MAX_SAFE_CAFFEINE_MG) break;
        if (placedCaf > 0 && remainingG < chosenCaf.carbG * 0.9 && nonCafAlternatives > 0) break;
        if (remainingG >= chosenCaf.carbG * 0.45 || (nonCafAlternatives === 0 && placedCaf === 0)) {
          addQty(chosenCaf, 1);
          remainingG -= chosenCaf.carbG;
          runningCaffeineMg += chosenCaf.caffeineMg;
          placedCaf += 1;
        }
      }
      if (placedCaf > 0) {
        const intervalMin = detectMainIntervalOffsetMin(input.workout);
        rationale.push(
          intervalMin !== null && intervalMin >= 25
            ? locale === 'en'
              ? `Caffeine gel timed ~27m before your main effort (~${intervalMin}') for peak neural focus.`
              : `咖啡因胶卡在主间歇（约 ${intervalMin}'）前 27 分钟起效，提神不浪费。`
            : locale === 'en'
              ? `Caffeine gel placed in the back third / pre-surge window (${runningCaffeineMg}mg ≤ ${MAX_SAFE_CAFFEINE_MG}mg cap).`
              : `咖啡因胶卡在后程发力段（合计 ${runningCaffeineMg}mg，≤${MAX_SAFE_CAFFEINE_MG}mg 安全上限）。`
        );
      }
    }
  }

  // 4) Fill remaining carb gap with high_carb_gel (priority for high g/h or high intensity) & isotonic_gel
  const targetGph = targetCarbG / Math.max(0.5, hours);
  const preferHighCarb = highCarbGels.length > 0 && (highIntensity || targetGph >= 60);
  if (remainingG > 6 && regularGels.length > 0) {
    const gelCombo = solveBestGelCombo(regularGels, remainingG, maxSafeCarbG - (targetCarbG - remainingG), preferHighCarb);
    for (const [id, qty] of gelCombo.entries()) {
      const prod = regularGels.find((g) => g.id === id);
      if (prod && qty > 0) {
        addQty(prod, qty);
        remainingG -= prod.carbG * qty;
      }
    }
    if (preferHighCarb && Array.from(gelCombo.keys()).some((id) => highCarbGels.some((h) => h.id === id))) {
      rationale.push(
        locale === 'en'
          ? `Target is ~${Math.round(targetGph)} g/h: dual-source high-carb gel prioritized for smoother GI absorption.`
          : `目标约 ${Math.round(targetGph)}g/h：优先双源高碳胶，减轻大克数补糖肠胃负担。`
      );
    }
  }

  // 5) Fallback when only drink_mix / solid_bar / caffeine_gel remain and gap is still large
  if (remainingG >= 18) {
    if (drinkMixes.length > 0) {
      const mix = drinkMixes[0];
      const extraMixCap = Math.max(0, Math.ceil(base.bottles) + 1 - (alloc.get(mix.id) || 0));
      let addedExtra = 0;
      while (remainingG >= mix.carbG * 0.65 && addedExtra < extraMixCap) {
        addQty(mix, 1);
        remainingG -= mix.carbG;
        addedExtra += 1;
      }
    }
    if (remainingG >= 22 && solidBars.length > 0 && durationMin >= 120) {
      const bar = solidBars[0];
      if ((alloc.get(bar.id) || 0) < 2) {
        addQty(bar, 1);
        remainingG -= bar.carbG;
      }
    }
    // Single-caffeine-gel-only pantry fallback (never exceeding 200mg!)
    if (remainingG >= 18 && caffeineGels.length > 0 && regularGels.length === 0 && drinkMixes.length === 0 && solidBars.length === 0) {
      const caf = caffeineGels.find((g) => g.caffeineMg <= MAX_SAFE_CAFFEINE_MG);
      if (caf) {
        while (
          remainingG >= caf.carbG * 0.65 &&
          runningCaffeineMg + caf.caffeineMg <= MAX_SAFE_CAFFEINE_MG
        ) {
          addQty(caf, 1);
          remainingG -= caf.carbG;
          runningCaffeineMg += caf.caffeineMg;
        }
      }
    }
  }

  // Guarantee non-empty pack list if at least one safe product is stocked
  if (alloc.size === 0) {
    const safeFallback =
      isotonicGels[0] ||
      highCarbGels[0] ||
      drinkMixes[0] ||
      solidBars[0] ||
      caffeineGels.find((g) => g.caffeineMg <= MAX_SAFE_CAFFEINE_MG);
    if (safeFallback) {
      addQty(safeFallback, 1);
      runningCaffeineMg += safeFallback.caffeineMg;
    } else if (caffeineGels.length > 0) {
      caffeineBlockedByCap = true;
    }
  }

  // Construct pack items ordered logically: drink_mix -> solid_bar -> isotonic -> high_carb -> caffeine
  const kindOrder: Record<CustomFuelProductKind, number> = {
    drink_mix: 0,
    solid_bar: 1,
    isotonic_gel: 2,
    high_carb_gel: 3,
    caffeine_gel: 4,
  };
  const items: MultiGelPackItem[] = [];
  for (const [id, count] of alloc.entries()) {
    const product = activeProducts.find((p) => p.id === id);
    if (!product || count <= 0) continue;
    items.push({
      product,
      count,
      totalCarbG: count * product.carbG,
      totalKcal: count * product.kcal,
      totalSodiumMg: count * product.sodiumMg,
      totalCaffeineMg: count * product.caffeineMg,
    });
  }
  items.sort((a, b) => kindOrder[a.product.kind] - kindOrder[b.product.kind]);

  const totalCarbG = items.reduce((s, it) => s + it.totalCarbG, 0);
  const totalKcal = items.reduce((s, it) => s + it.totalKcal, 0);
  const totalSodiumMg = items.reduce((s, it) => s + it.totalSodiumMg, 0);
  const totalCaffeineMg = items.reduce((s, it) => s + it.totalCaffeineMg, 0);
  const actualCarbGPerHour = hours > 0 ? Math.round(totalCarbG / hours) : 0;

  // Build chronological timeline
  const timeline: MultiGelTimelineStep[] = [];
  const mainIntervalMin = detectMainIntervalOffsetMin(input.workout);
  const eatWindowStart = Math.min(25, Math.max(15, Math.round(durationMin * 0.22)));
  const eatWindowEnd = Math.max(eatWindowStart + 10, durationMin - Math.min(25, Math.max(15, Math.round(durationMin * 0.18))));
  const reservedMinutes: number[] = [];

  for (const it of items) {
    if (it.product.kind === 'drink_mix') {
      timeline.push({
        id: `tl_mix_${it.product.id}`,
        minute: null,
        timingLabel: locale === 'en' ? 'All ride' : '全程',
        product: it.product,
        count: it.count,
        role: 'drink_mix',
        note:
          locale === 'en'
            ? `In ${formatBottleCount(base.bottles)} ${base.bottles === 1 ? 'btl' : 'btls'}`
            : `溶入 ${formatBottleCount(base.bottles)} 壶`,
      });
    }
  }

  for (const it of items) {
    if (it.product.kind === 'solid_bar') {
      for (let i = 0; i < it.count; i++) {
        const at = i === 0 ? Math.min(45, Math.max(30, Math.round(durationMin * 0.22))) : Math.min(90, eatWindowEnd);
        reservedMinutes.push(at);
        timeline.push({
          id: `tl_bar_${it.product.id}_${i}`,
          minute: at,
          timingLabel: `${at}'`,
          product: it.product,
          role: 'solid_base',
          note: locale === 'en' ? 'Early base' : '前半程垫底',
        });
      }
    }
  }

  for (const it of items) {
    if (it.product.kind === 'caffeine_gel') {
      for (let i = 0; i < it.count; i++) {
        let at: number;
        if (it.count === 1) {
          if (mainIntervalMin !== null && mainIntervalMin >= 35 && mainIntervalMin - 27 >= 15) {
            at = Math.min(eatWindowEnd, Math.max(20, mainIntervalMin - 27));
          } else if (highIntensity) {
            at = Math.min(eatWindowEnd, Math.max(20, Math.round(durationMin * 0.48)));
          } else {
            at = Math.min(eatWindowEnd, Math.max(25, Math.round(durationMin * 0.66)));
          }
        } else {
          // 2 caffeine gels on >=180m ride: ~45% and ~76%
          at = Math.round(durationMin * (i === 0 ? 0.45 : 0.76));
          at = Math.min(eatWindowEnd, Math.max(eatWindowStart, at));
        }
        while (reservedMinutes.some((m) => Math.abs(m - at) < 10) && at + 10 <= eatWindowEnd) {
          at += 10;
        }
        reservedMinutes.push(at);
        timeline.push({
          id: `tl_caf_${it.product.id}_${i}`,
          minute: at,
          timingLabel: `${at}'`,
          product: it.product,
          role: 'caffeine_boost',
          note:
            mainIntervalMin !== null && mainIntervalMin >= 35
              ? locale === 'en'
                ? 'Pre-effort'
                : '主间歇前'
              : locale === 'en'
                ? 'Late focus'
                : '后程发力',
        });
      }
    }
  }

  // Remaining gels spaced evenly while avoiding tight collisions with reserved slots
  const fillGels: CustomFuelProduct[] = [];
  for (const it of items) {
    if (it.product.kind === 'isotonic_gel' || it.product.kind === 'high_carb_gel') {
      for (let i = 0; i < it.count; i++) {
        fillGels.push(it.product);
      }
    }
  }
  if (fillGels.length > 0) {
    const span = Math.max(15, eatWindowEnd - eatWindowStart);
    const step = fillGels.length === 1 ? 0 : span / fillGels.length;
    fillGels.forEach((prod, idx) => {
      let at =
        fillGels.length === 1
          ? Math.round((eatWindowStart + eatWindowEnd) / 2)
          : Math.round(eatWindowStart + step * idx);
      // Nudge away from reserved timestamps cleanly
      if (reservedMinutes.some((m) => Math.abs(m - at) < 10)) {
        const earlier = at - 12;
        const later = at + 12;
        if (earlier >= 15 && !reservedMinutes.some((m) => Math.abs(m - earlier) < 10)) {
          at = earlier;
        } else if (later <= durationMin - 10 && !reservedMinutes.some((m) => Math.abs(m - later) < 10)) {
          at = later;
        }
      }
      at = Math.max(15, Math.min(Math.max(15, durationMin - 10), Math.round(at / 5) * 5));
      reservedMinutes.push(at);
      timeline.push({
        id: `tl_fill_${prod.id}_${idx}`,
        minute: at,
        timingLabel: `${at}'`,
        product: prod,
        role: 'carb_fill',
        note: `${prod.carbG}g`,
      });
    });
  }

  timeline.sort((a, b) => {
    if (a.minute === null && b.minute === null) return 0;
    if (a.minute === null) return -1;
    if (b.minute === null) return 1;
    return a.minute - b.minute;
  });

  const packSummary = items
    .map((it) => {
      const unit = getFuelUnitLabel(it.product.kind, it.count, locale);
      return `${it.count} ${unit} ${it.product.name}`;
    })
    .join(' + ');

  const previewLabel = items
    .map((it) =>
      locale === 'en'
        ? `${it.count} ${shortProductTag(it.product, locale)}`
        : `${it.count} ${it.product.kind === 'drink_mix' ? '壶' : '根'}${shortProductTag(it.product, locale)}`
    )
    .join(' + ');

  let caffeineSafetyNote: string | null = null;
  if (totalCaffeineMg > 0) {
    caffeineSafetyNote =
      locale === 'en'
        ? 'Swap to caffeine-free after 19:00'
        : '19:00 后训练建议换无咖啡因款';
  } else if (caffeineBlockedByCap) {
    caffeineSafetyNote =
      locale === 'en'
        ? `Skipped caffeine gel >${MAX_SAFE_CAFFEINE_MG}mg cap`
        : `单份咖啡因超 ${MAX_SAFE_CAFFEINE_MG}mg 上限已跳过`;
  }

  return {
    needsCarbs: true,
    emptyPantry: false,
    inStockCount: activeProducts.length,
    durationMin,
    isHighIntensity: highIntensity,
    isSweetSpotOrAbove: sweetSpotOrAbove,
    targetCarbG,
    maxSafeCarbG,
    targetLowGPerHour: base.targetLowGPerHour,
    targetHighGPerHour: base.targetHighGPerHour,
    targetSodiumMg: base.sodiumMg,
    bottles: base.bottles,
    fluidMl: base.fluidMl,
    estKj: base.estKj,
    items,
    totalCarbG,
    totalKcal,
    totalSodiumMg,
    totalCaffeineMg,
    actualCarbGPerHour,
    timeline,
    packSummary,
    previewLabel,
    rationale,
    caffeineSafetyNote,
    caffeineBlockedByCap,
  };
}

export interface MultiGelMealLogPayload {
  rawText: string;
  slot: 'ride_fuel';
  structuredItems: FoodItemEstimate[];
  aiNote: string;
}

export function buildMultiGelMealLogPayload(
  plan: MultiGelMixPlan,
  workoutName?: string,
  locale: 'zh' | 'en' = 'zh'
): MultiGelMealLogPayload {
  const structuredItems: FoodItemEstimate[] = plan.items.map((it) => ({
    name: it.product.name,
    portion: `${it.count}${getFuelUnitLabel(it.product.kind, it.count, locale)}`,
    kcal: it.totalKcal,
    carbG: it.totalCarbG,
    proteinG: 0,
    fatG: 0,
    source: 'custom',
  }));
  const cleanTitle = String(workoutName || '').trim();
  const rawText = cleanTitle
    ? locale === 'en'
      ? `On-bike mix (${cleanTitle}): ${plan.previewLabel}`
      : `车上补给（${cleanTitle}）：${plan.previewLabel}`
    : locale === 'en'
      ? `On-bike mix: ${plan.previewLabel}`
      : `车上补给：${plan.previewLabel}`;
  const noteParts: string[] = [];
  if (plan.totalSodiumMg > 0) {
    noteParts.push(locale === 'en' ? `Sodium ${plan.totalSodiumMg}mg` : `含钠 ${plan.totalSodiumMg}mg`);
  }
  if (plan.totalCaffeineMg > 0) {
    noteParts.push(locale === 'en' ? `Caffeine ${plan.totalCaffeineMg}mg` : `咖啡因 ${plan.totalCaffeineMg}mg`);
  }
  const aiNote =
    noteParts.length > 0
      ? locale === 'en'
        ? `Gel Mix · ${noteParts.join(' · ')}`
        : `多胶混搭直记 · ${noteParts.join(' · ')}`
      : locale === 'en'
        ? 'Logged from Gel Pantry Mix'
        : '多胶混搭方案直记';
  return { rawText, slot: 'ride_fuel', structuredItems, aiNote };
}
