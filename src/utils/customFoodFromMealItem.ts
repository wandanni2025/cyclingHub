import type { FoodItemEstimate } from '../types';

export interface QuickCustomFoodPayload {
  name: string;
  unit: string;
  kcal: number;
  carbG: number;
  proteinG: number;
  fatG: number;
}

export function normalizeFoodNameKey(name: string): string {
  return String(name || '').trim().toLowerCase();
}

function roundMacro(n: number): number {
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n * 10) / 10;
}

/**
 * Convert an AI-parsed MealLog item (e.g. "纯牛奶 (1瓶 / 250ml)", "核桃葡萄面包 (100g)", "水煮蛋 (2个)")
 * into a reusable CustomFoodItem payload that works seamlessly with `parseCustomFoodQuantity`:
 * - Weight/volume portions (`250ml`, `100g`, `约250g`, `1瓶(250ml)`) keep the exact base unit (`250ml`, `100g`)
 *   so future entries like `50g核桃葡萄面包` or `500ml牛奶` scale proportionally automatically!
 * - Multi-count discrete portions (`2个`, `3片`, `半根`) normalize to per-1-unit (`个`, `片`, `根`).
 */
export function buildCustomFoodPayloadFromItem(item: FoodItemEstimate): QuickCustomFoodPayload {
  const cleanName = String(item.name || '').trim().slice(0, 28) || '自定义食物';
  const rawPortion = String(item.portion || '').trim();
  const baseKcal = Math.max(0, Number(item.kcal) || 0);
  const baseCarb = Math.max(0, Number(item.carbG) || 0);
  const baseProtein = Math.max(0, Number(item.proteinG) || 0);
  const baseFat = Math.max(0, Number(item.fatG) || 0);

  // 1. Prefer explicit weight or volume inside portion (e.g. "250ml", "约100g", "1瓶（250ml）")
  const weightVolMatch = rawPortion.match(/(\d+(?:\.\d+)?)\s*(ml|毫升|g|克)/i);
  if (weightVolMatch) {
    const amt = parseFloat(weightVolMatch[1]);
    if (Number.isFinite(amt) && amt > 0) {
      const amtStr = Number.isInteger(amt) ? String(amt) : String(Math.round(amt * 10) / 10);
      const kind = /ml|毫升/i.test(weightVolMatch[2]) ? 'ml' : 'g';
      return {
        name: cleanName,
        unit: `${amtStr}${kind}`.slice(0, 12),
        kcal: Math.round(baseKcal),
        carbG: roundMacro(baseCarb),
        proteinG: roundMacro(baseProtein),
        fatG: roundMacro(baseFat),
      };
    }
  }

  // 2. Discrete numeric count + unit (e.g. "2个", "1碗", "3片", "1.5勺", "2 slices")
  const countUnitMatch = rawPortion.match(
    /^(?:约\s*)?(\d+(?:\.\d+)?)\s*([^\d\s（）()，,、.]{1,10})/
  );
  if (countUnitMatch) {
    const qty = parseFloat(countUnitMatch[1]);
    const unit = countUnitMatch[2].trim().slice(0, 12);
    if (Number.isFinite(qty) && qty > 0 && unit) {
      const divisor = qty >= 0.25 && qty <= 20 ? qty : 1;
      return {
        name: cleanName,
        unit,
        kcal: Math.round(baseKcal / divisor),
        carbG: roundMacro(baseCarb / divisor),
        proteinG: roundMacro(baseProtein / divisor),
        fatG: roundMacro(baseFat / divisor),
      };
    }
  }

  // 3. Chinese numeral count + unit (e.g. "半根", "两个", "一碗")
  const cnCountMatch = rawPortion.match(/^(?:约\s*)?([半一两二三四五六七八九十])\s*([^\d\s（）()，,、.]{1,8})/);
  if (cnCountMatch) {
    const cnMap: Record<string, number> = {
      半: 0.5,
      一: 1,
      两: 2,
      二: 2,
      三: 3,
      四: 4,
      五: 5,
      六: 6,
      七: 7,
      八: 8,
      九: 9,
      十: 10,
    };
    const qty = cnMap[cnCountMatch[1]] || 1;
    const unit = cnCountMatch[2].trim().slice(0, 12) || '份';
    return {
      name: cleanName,
      unit,
      kcal: Math.round(baseKcal / qty),
      carbG: roundMacro(baseCarb / qty),
      proteinG: roundMacro(baseProtein / qty),
      fatG: roundMacro(baseFat / qty),
    };
  }

  // 4. Fallback: keep clean short portion text if valid, otherwise "份"
  const fallbackUnit =
    rawPortion && rawPortion.length <= 8 && !/[（）()，,、]/.test(rawPortion) ? rawPortion : '份';
  return {
    name: cleanName,
    unit: fallbackUnit.slice(0, 12),
    kcal: Math.round(baseKcal),
    carbG: roundMacro(baseCarb),
    proteinG: roundMacro(baseProtein),
    fatG: roundMacro(baseFat),
  };
}
