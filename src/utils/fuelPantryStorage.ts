/**
 * Lightweight Custom Fuel Pantry storage & sanitization layer (~2 KB).
 * Decoupled from the 1,100-line multi-gel knapsack solver (`multiGelPlanner.ts`) so the
 * Homepage first-screen bundle can hydrate pantry state without loading the solver.
 */
import type { CustomFuelProduct, CustomFuelProductKind } from '../types.ts';

export const FUEL_PANTRY_STORAGE_KEY = 'chub_fuel_pantry_v2';
export const FUEL_PANTRY_EVENT = 'chub:fuel-pantry-change';
export const MAX_SAFE_CAFFEINE_MG = 200;
export const MAX_PANTRY_ITEMS = 30;

export interface FuelQuickAddTemplate {
  id: string;
  chipLabelZh: string;
  chipLabelEn: string;
  localeOnly?: 'zh' | 'en';
  product: Omit<CustomFuelProduct, 'inStock'>;
}

export const FUEL_QUICK_ADD_TEMPLATES: ReadonlyArray<FuelQuickAddTemplate> = [
  {
    id: 'preset_win_dual_45',
    chipLabelZh: 'WIN 双效黑胶 (45g)',
    chipLabelEn: 'WIN Dual-Source Gel (45g)',
    localeOnly: 'zh',
    product: { id: 'preset_win_dual_45', name: 'WIN 双效黑胶', kind: 'high_carb_gel', carbG: 45, kcal: 180, sodiumMg: 40, caffeineMg: 0 },
  },
  {
    id: 'preset_win_caf_28',
    chipLabelZh: 'WIN 咖啡因胶 (28g/100mg)',
    chipLabelEn: 'WIN Caffeine Gel (28g/100mg)',
    localeOnly: 'zh',
    product: { id: 'preset_win_caf_28', name: 'WIN 咖啡因胶', kind: 'caffeine_gel', carbG: 28, kcal: 112, sodiumMg: 40, caffeineMg: 100 },
  },
  {
    id: 'preset_gelplan_40',
    chipLabelZh: '胶计划 (40g)',
    chipLabelEn: 'Plan Gio Gel (40g)',
    localeOnly: 'zh',
    product: { id: 'preset_gelplan_40', name: '胶计划能量胶', kind: 'high_carb_gel', carbG: 40, kcal: 160, sodiumMg: 61, caffeineMg: 0 },
  },
  {
    id: 'preset_carb_chew_42',
    chipLabelZh: '碳水软糖 (42g)',
    chipLabelEn: 'Carb Chews (42g)',
    localeOnly: 'zh',
    product: { id: 'preset_carb_chew_42', name: '碳水软糖', kind: 'solid_bar', carbG: 42, kcal: 168, sodiumMg: 50, caffeineMg: 0 },
  },
  {
    id: 'preset_iso_25',
    chipLabelZh: '25g 等渗胶',
    chipLabelEn: '25g Isotonic Gel',
    product: { id: 'preset_iso_25', name: '等渗胶', kind: 'isotonic_gel', carbG: 25, kcal: 100, sodiumMg: 110, caffeineMg: 0 },
  },
  {
    id: 'preset_gel_30',
    chipLabelZh: '30g 能量胶',
    chipLabelEn: '30g Energy Gel',
    localeOnly: 'en',
    product: { id: 'preset_gel_30', name: '能量胶', kind: 'isotonic_gel', carbG: 30, kcal: 120, sodiumMg: 100, caffeineMg: 0 },
  },
  {
    id: 'preset_hc_40',
    chipLabelZh: '40g 双源高碳胶',
    chipLabelEn: '40g High-Carb Gel',
    localeOnly: 'en',
    product: { id: 'preset_hc_40', name: '双源高碳胶', kind: 'high_carb_gel', carbG: 40, kcal: 160, sodiumMg: 50, caffeineMg: 0 },
  },
  {
    id: 'preset_caf_30_75',
    chipLabelZh: '咖啡因胶 (30g/75mg)',
    chipLabelEn: 'Caffeine Gel (30g/75mg)',
    localeOnly: 'en',
    product: { id: 'preset_caf_30_75', name: '咖啡因胶', kind: 'caffeine_gel', carbG: 30, kcal: 120, sodiumMg: 100, caffeineMg: 75 },
  },
  {
    id: 'preset_mix_40',
    chipLabelZh: '电解质碳水粉 (40g/壶)',
    chipLabelEn: 'Carb Drink Mix (40g)',
    product: { id: 'preset_mix_40', name: '电解质碳水粉', kind: 'drink_mix', carbG: 40, kcal: 160, sodiumMg: 300, caffeineMg: 0 },
  },
  {
    id: 'preset_solid_bar_35',
    chipLabelZh: '固态能量棒 (35g)',
    chipLabelEn: 'Energy Bar (35g)',
    product: { id: 'preset_solid_bar_35', name: '固态能量棒', kind: 'solid_bar', carbG: 35, kcal: 155, sodiumMg: 120, caffeineMg: 0 },
  },
];

const VALID_KINDS = new Set<CustomFuelProductKind>([
  'isotonic_gel',
  'high_carb_gel',
  'caffeine_gel',
  'drink_mix',
  'solid_bar',
]);

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/**
 * Standard default multi-gel candidate pool used ONLY when a rider/guest has not
 * configured any in-stock items in their personal supplement cabinet.
 * Does NOT overwrite or populate the user's real persisted pantry (`readFuelPantry`).
 */
export function getStandardDefaultMixPool(locale: 'zh' | 'en' = 'zh'): CustomFuelProduct[] {
  if (locale === 'en') {
    return [
      {
        id: 'std_iso_25',
        name: 'Isotonic Gel',
        kind: 'isotonic_gel',
        carbG: 25,
        kcal: 100,
        sodiumMg: 110,
        caffeineMg: 0,
        inStock: true,
      },
      {
        id: 'std_caf_25_75',
        name: 'Caffeine Gel',
        kind: 'caffeine_gel',
        carbG: 25,
        kcal: 100,
        sodiumMg: 80,
        caffeineMg: 75,
        inStock: true,
      },
      {
        id: 'std_mix_40',
        name: 'Electrolyte Carb Mix',
        kind: 'drink_mix',
        carbG: 40,
        kcal: 160,
        sodiumMg: 300,
        caffeineMg: 0,
        inStock: true,
      },
      {
        id: 'std_bar_35',
        name: 'Solid Energy Bar',
        kind: 'solid_bar',
        carbG: 35,
        kcal: 155,
        sodiumMg: 120,
        caffeineMg: 0,
        inStock: true,
      },
    ];
  }

  return [
    {
      id: 'std_iso_25',
      name: '等渗能量胶',
      kind: 'isotonic_gel',
      carbG: 25,
      kcal: 100,
      sodiumMg: 110,
      caffeineMg: 0,
      inStock: true,
    },
    {
      id: 'std_caf_25_75',
      name: '咖啡因能量胶',
      kind: 'caffeine_gel',
      carbG: 25,
      kcal: 100,
      sodiumMg: 80,
      caffeineMg: 75,
      inStock: true,
    },
    {
      id: 'std_mix_40',
      name: '电解质碳水粉',
      kind: 'drink_mix',
      carbG: 40,
      kcal: 160,
      sodiumMg: 300,
      caffeineMg: 0,
      inStock: true,
    },
    {
      id: 'std_bar_35',
      name: '固态能量棒',
      kind: 'solid_bar',
      carbG: 35,
      kcal: 155,
      sodiumMg: 120,
      caffeineMg: 0,
      inStock: true,
    },
  ];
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
  _locale: 'zh' | 'en' = 'zh',
  storage?: StorageLike | null
): CustomFuelProduct[] {
  try {
    const store =
      storage !== undefined
        ? storage
        : typeof window !== 'undefined' && typeof window.localStorage !== 'undefined'
          ? window.localStorage
          : null;
    if (!store) return [];
    const raw = store.getItem(FUEL_PANTRY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return sanitizeFuelPantry(parsed);
  } catch {
    return [];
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
