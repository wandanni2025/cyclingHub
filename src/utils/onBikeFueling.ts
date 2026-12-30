/**
 * Pure on-bike fueling & hydration prescription engine.
 * Calculates practical gel / drink-mix & bottle counts from workout duration,
 * intensity (%FTP IF), category, rider FTP, body weight, and preferred carb spec.
 * Zero React imports so it runs identically in browser UI and Node verification tests.
 */
import type { Workout } from '../types.ts';

export type FuelingGelSpec = '25g' | '30g' | 'drink_mix';

export type FuelingTier =
  | 'hydration_only'
  | 'short_hard'
  | 'mid'
  | 'long_aerobic'
  | 'long_endurance';

export interface OnBikeFuelingInput {
  workout: Pick<Workout, 'duration_seconds' | 'normalized_power_pct' | 'category'>;
  ftp?: number;
  weightKg?: number;
  gelSpec?: FuelingGelSpec;
  locale?: 'zh' | 'en';
}

export interface OnBikeFuelingPrescription {
  tier: FuelingTier;
  needsCarbs: boolean;
  /** True when workout cards in lists/calendars should display the compact fueling tag. */
  showOnCard: boolean;
  gelSpec: FuelingGelSpec;
  unitCarbG: number;
  estKj: number;
  hours: number;
  targetLowGPerHour: number;
  targetHighGPerHour: number;
  /** Actual count of gels (0 when gelSpec === 'drink_mix' or !needsCarbs). */
  recommendedGels: number;
  /** Actual count of drink-mix servings (0 when gelSpec !== 'drink_mix' or !needsCarbs). */
  drinkMixServings: number;
  recommendedUnits: number;
  totalCarbG: number;
  carbGPerHour: number;
  bottles: number;
  fluidMl: number;
  sodiumMg: number;
  /** Ultra-compact label for narrow calendar columns. */
  compactLabel: string;
  /** Concise single-line label for dashboard / coach / mobile / race-plan cards. */
  cardLabel: string;
  /** Full prescription summary inside WorkoutModal. */
  modalSummary: string;
}

export const FUELING_SPEC_STORAGE_KEY = 'chub_fueling_spec';
export const FUELING_SPEC_EVENT = 'chub:fueling-spec-change';
export const DEFAULT_FUELING_SPEC: FuelingGelSpec = '25g';
export const STANDARD_BOTTLE_ML = 500;

export const FUELING_SPEC_CARB_G: Record<FuelingGelSpec, number> = {
  '25g': 25,
  '30g': 30,
  drink_mix: 40,
};

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function isValidFuelingSpec(value: unknown): value is FuelingGelSpec {
  return value === '25g' || value === '30g' || value === 'drink_mix';
}

export function readFuelingSpec(storage?: StorageLike | null): FuelingGelSpec {
  try {
    const store =
      storage !== undefined
        ? storage
        : typeof window !== 'undefined' && typeof window.localStorage !== 'undefined'
          ? window.localStorage
          : null;
    if (!store) return DEFAULT_FUELING_SPEC;
    const raw = store.getItem(FUELING_SPEC_STORAGE_KEY);
    return isValidFuelingSpec(raw) ? raw : DEFAULT_FUELING_SPEC;
  } catch {
    return DEFAULT_FUELING_SPEC;
  }
}

export function writeFuelingSpec(spec: FuelingGelSpec, storage?: StorageLike | null): void {
  const safeSpec = isValidFuelingSpec(spec) ? spec : DEFAULT_FUELING_SPEC;
  try {
    const store =
      storage !== undefined
        ? storage
        : typeof window !== 'undefined' && typeof window.localStorage !== 'undefined'
          ? window.localStorage
          : null;
    store?.setItem(FUELING_SPEC_STORAGE_KEY, safeSpec);
  } catch {
    // ignore storage quota or private-mode errors
  }
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    try {
      window.dispatchEvent(new CustomEvent<FuelingGelSpec>(FUELING_SPEC_EVENT, { detail: safeSpec }));
    } catch {
      // ignore
    }
  }
}

function roundHalfBottle(val: number): number {
  return Math.round(val * 2) / 2;
}

function formatBottleCount(bottles: number): string {
  return Number.isInteger(bottles) ? String(bottles) : bottles.toFixed(1);
}

function isHighIntensityWorkout(ifPct: number, category: string): boolean {
  if (ifPct >= 0.85) return true;
  const cat = String(category || '').toLowerCase();
  return cat === 'threshold' || cat === 'vo2max' || cat === 'vo2' || cat === 'anaerobic';
}

export function calculateOnBikeFueling(input: OnBikeFuelingInput): OnBikeFuelingPrescription {
  const locale = input.locale === 'en' ? 'en' : 'zh';
  const gelSpec = isValidFuelingSpec(input.gelSpec) ? input.gelSpec : DEFAULT_FUELING_SPEC;
  const unitCarbG = FUELING_SPEC_CARB_G[gelSpec];

  const durationSec = Math.max(0, Number(input.workout.duration_seconds) || 0);
  if (durationSec <= 0) {
    return {
      tier: 'hydration_only',
      needsCarbs: false,
      showOnCard: false,
      gelSpec,
      unitCarbG,
      estKj: 0,
      hours: 0,
      targetLowGPerHour: 0,
      targetHighGPerHour: 0,
      recommendedGels: 0,
      drinkMixServings: 0,
      recommendedUnits: 0,
      totalCarbG: 0,
      carbGPerHour: 0,
      bottles: 0,
      fluidMl: 0,
      sodiumMg: 0,
      compactLabel: '',
      cardLabel: '',
      modalSummary: locale === 'en' ? '0 bottles' : '无需补给',
    };
  }

  const minutes = durationSec / 60;
  const hours = durationSec / 3600;
  const ifPct = Math.max(0.3, Math.min(1.5, Number(input.workout.normalized_power_pct) || 0.65));
  const safeFtp = Math.max(80, Math.min(600, Number(input.ftp) || 200));
  const safeWeight = Math.max(35, Math.min(130, Number(input.weightKg) || 65));
  const estKj = Math.round((durationSec * (ifPct * safeFtp)) / 1000);
  const highIntensity = isHighIntensityWorkout(ifPct, input.workout.category || '');

  // Hydration: standard 500ml bottle baseline scaled by intensity and rider mass.
  const baseMlPerHour = ifPct >= 0.88 ? 600 : ifPct >= 0.8 ? 550 : 500;
  const weightFactor = Math.max(0.85, Math.min(1.18, 0.85 + ((safeWeight - 45) / 50) * 0.3));
  const bottles =
    minutes < 75
      ? 1
      : Math.max(1, Math.min(8, roundHalfBottle((hours * baseMlPerHour * weightFactor) / STANDARD_BOTTLE_ML)));
  const fluidMl = Math.round(bottles * STANDARD_BOTTLE_ML);
  const sodiumMg = Math.max(0, Math.round((hours * 500) / 50) * 50);

  // Determine physiological fueling tier.
  let tier: FuelingTier = 'hydration_only';
  if (minutes >= 180) {
    tier = 'long_endurance';
  } else if (minutes >= 120) {
    tier = 'long_aerobic';
  } else if (minutes >= 75) {
    tier = 'mid';
  } else if (minutes >= 60 && highIntensity) {
    tier = 'short_hard';
  }

  const bottleText = formatBottleCount(bottles);

  if (tier === 'hydration_only') {
    const modalSummary =
      locale === 'en'
        ? `${bottleText} ${bottles === 1 ? 'bottle' : 'bottles'} electrolytes (${fluidMl}ml) · no gels needed`
        : `${bottleText} 壶电解质水（${fluidMl}ml）· 无需能量胶`;
    return {
      tier,
      needsCarbs: false,
      showOnCard: false,
      gelSpec,
      unitCarbG,
      estKj,
      hours,
      targetLowGPerHour: 0,
      targetHighGPerHour: 0,
      recommendedGels: 0,
      drinkMixServings: 0,
      recommendedUnits: 0,
      totalCarbG: 0,
      carbGPerHour: 0,
      bottles,
      fluidMl,
      sodiumMg,
      compactLabel: '',
      cardLabel: '',
      modalSummary,
    };
  }

  // GI-protective ceiling prevents low-wattage / lighter riders from overloading carbs.
  const energyCapGPerHour = Math.min(90, (estKj * 0.14) / hours);
  const strictCapTotalG = Math.min(90 * hours, estKj * 0.14);

  let targetLowGPerHour = 0;
  let targetHighGPerHour = 0;
  let recommendedUnits = 1;

  if (tier === 'short_hard') {
    targetLowGPerHour = Math.round(Math.min(30, energyCapGPerHour));
    targetHighGPerHour = Math.round(Math.min(45, energyCapGPerHour));
    const desiredTotalG = Math.min(35, Math.max(25, strictCapTotalG));
    recommendedUnits = Math.max(1, Math.min(2, Math.round(desiredTotalG / unitCarbG)));
    while (recommendedUnits > 1 && recommendedUnits * unitCarbG > strictCapTotalG) {
      recommendedUnits -= 1;
    }
  } else {
    let rawLow = 45;
    let rawHigh = 60;
    let rawMid = highIntensity ? 56 : 50;
    if (tier === 'long_aerobic') {
      rawLow = 60;
      rawHigh = 75;
      rawMid = highIntensity ? 72 : 66;
    } else if (tier === 'long_endurance') {
      rawLow = 60;
      rawHigh = 90;
      rawMid = highIntensity ? 82 : 74;
    }

    const tierMaxTotalG = Math.min(rawHigh * hours, strictCapTotalG);
    targetHighGPerHour = Math.max(20, Math.round(Math.min(rawHigh, energyCapGPerHour)));
    targetLowGPerHour = Math.max(
      20,
      Math.min(targetHighGPerHour, Math.round(Math.min(rawLow, energyCapGPerHour * 0.85)))
    );

    const desiredTotalG = Math.min(rawMid * hours, tierMaxTotalG);
    recommendedUnits = Math.max(1, Math.round(desiredTotalG / unitCarbG));
    while (recommendedUnits > 1 && recommendedUnits * unitCarbG > tierMaxTotalG) {
      recommendedUnits -= 1;
    }
  }

  const totalCarbG = recommendedUnits * unitCarbG;
  const carbGPerHour = Math.round(totalCarbG / hours);
  const recommendedGels = gelSpec === 'drink_mix' ? 0 : recommendedUnits;
  const drinkMixServings = gelSpec === 'drink_mix' ? recommendedUnits : 0;

  let compactLabel: string;
  let cardLabel: string;
  let modalSummary: string;

  if (locale === 'en') {
    const bottleWord = bottles === 1 ? 'bottle' : 'bottles';
    const unitWord =
      gelSpec === 'drink_mix'
        ? recommendedUnits === 1
          ? 'scoop'
          : 'scoops'
        : recommendedUnits === 1
          ? 'gel'
          : 'gels';
    const shortUnit = gelSpec === 'drink_mix' ? 'mix' : unitWord;
    compactLabel = `${recommendedUnits} ${shortUnit} + ${bottleText} btl (~${totalCarbG}g)`;
    cardLabel =
      gelSpec === 'drink_mix'
        ? `On-bike: ${recommendedUnits} mix ${unitWord} + ${bottleText} ${bottleWord} (~${totalCarbG}g carbs)`
        : `On-bike: ${recommendedUnits} ${unitWord} + ${bottleText} ${bottleWord} (~${totalCarbG}g carbs)`;
    const rateSuffix = tier === 'short_hard' ? '' : ` · ~${carbGPerHour}g/h`;
    modalSummary =
      gelSpec === 'drink_mix'
        ? `${recommendedUnits} mix ${unitWord} in ${bottleText} ${bottleWord} (~${totalCarbG}g carbs${rateSuffix})`
        : `${recommendedUnits} ${unitWord} + ${bottleText} ${bottleWord} (~${totalCarbG}g carbs${rateSuffix})`;
  } else {
    const rateSuffix = tier === 'short_hard' ? '' : ` · 约 ${carbGPerHour}g/h`;
    if (gelSpec === 'drink_mix') {
      compactLabel = `${recommendedUnits} 粉 + ${bottleText} 壶 (~${totalCarbG}g)`;
      cardLabel = `车上补给：${recommendedUnits} 份碳水粉 + ${bottleText} 壶水（~${totalCarbG}g 碳水）`;
      modalSummary = `${recommendedUnits} 份碳水粉溶入 ${bottleText} 壶水（~${totalCarbG}g 碳水${rateSuffix}）`;
    } else {
      compactLabel = `${recommendedUnits} 胶 + ${bottleText} 壶 (~${totalCarbG}g)`;
      cardLabel = `车上补给：${recommendedUnits} 根胶 + ${bottleText} 壶电解质（~${totalCarbG}g 碳水）`;
      modalSummary = `${recommendedUnits} 根胶 + ${bottleText} 壶电解质（~${totalCarbG}g 碳水${rateSuffix}）`;
    }
  }

  return {
    tier,
    needsCarbs: true,
    showOnCard: true,
    gelSpec,
    unitCarbG,
    estKj,
    hours,
    targetLowGPerHour,
    targetHighGPerHour,
    recommendedGels,
    drinkMixServings,
    recommendedUnits,
    totalCarbG,
    carbGPerHour,
    bottles,
    fluidMl,
    sodiumMg,
    compactLabel,
    cardLabel,
    modalSummary,
  };
}
