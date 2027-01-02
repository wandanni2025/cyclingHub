/**
 * Universal AI Coach Toolset for the Rider's Custom Gel / Fuel Pantry.
 * Can be attached to ANY LLM surface (Daily Coach Chat, Nutrition Advisor, Single-Ride Review,
 * Today Adjust, Race Plan Chat, Plan Revision, Race Coach Brief) via `callStepFunChat`.
 *
 * Tools:
 *   1. `get_fuel_pantry`       — inspect all stocked & backup gels/drink mixes/bars with exact specs
 *   2. `plan_on_bike_fueling`  — deterministic multi-gel mix + timeline + <=200mg caffeine planner
 *   3. `update_fuel_pantry`    — add/edit/toggle/remove items in the rider's pantry (write-enabled surfaces)
 */
import type {
  CoachBrainState,
  CoachChatFuelingCardData,
  CoachMemoryProfile,
  CustomFuelProduct,
  CustomFuelProductKind,
  NutritionGoal,
} from '../../../src/types.ts';
import {
  buildPresetTargetWorkout,
  MAX_SAFE_CAFFEINE_MG,
  sanitizeFuelPantry,
  sanitizeFuelProduct,
  type QuickMixIntensity,
} from '../../../src/utils/multiGelPlanner.ts';
import {
  buildLocalWorkoutFuelingPlan,
  extractFuelingDietaryConstraints,
} from '../../../src/utils/workoutFuelingSchedule.ts';

export interface StepFunToolDef {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export const TOOL_GET_FUEL_PANTRY: StepFunToolDef = {
  type: 'function',
  function: {
    name: 'get_fuel_pantry',
    description:
      'Read the rider’s saved on-bike Gel & Fuel Pantry (both active in-stock and backup gels, drink mixes, caffeine gels, and solid bars with exact carbG, kcal, sodiumMg, and caffeineMg).',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
};

export const TOOL_PLAN_ON_BIKE_FUELING: StepFunToolDef = {
  type: 'function',
  function: {
    name: 'plan_on_bike_fueling',
    description:
      'Calculate an exact, physiologically sound on-bike fueling pack list, chronological eating timeline (with pre-load caffeine timing on hard sessions & recovery-valley placement), g/h carb rate, fluid bottles, sodium total, and <=200mg safe caffeine schedule using the rider’s real Gel Pantry (or the standard default multi-gel mix pool when empty), CoachBrain dietary sensitivities, FTP, and weight for any workout, long ride, or race.',
    parameters: {
      type: 'object',
      properties: {
        durationMin: {
          type: 'number',
          description: 'Planned ride, workout, or race duration in minutes (30–480).',
        },
        intensity: {
          type: 'string',
          enum: ['endurance', 'sweetspot_threshold', 'vo2_sprint'],
          description:
            'Riding intensity tier: endurance (Z2/aerobic), sweetspot_threshold (tempo/SST/threshold/climbing), or vo2_sprint (VO2max/race surges). Defaults to endurance.',
        },
        workoutName: {
          type: 'string',
          description: 'Optional workout or race name for context.',
        },
        includeOutOfStock: {
          type: 'boolean',
          description:
            'If true, allow using out-of-stock pantry items as recommendations; default false (uses only active inStock items).',
        },
      },
      required: ['durationMin'],
    },
  },
};

export const TOOL_UPDATE_FUEL_PANTRY: StepFunToolDef = {
  type: 'function',
  function: {
    name: 'update_fuel_pantry',
    description:
      'Add, update, toggle inStock status, or delete a gel, drink mix, or energy bar in the rider’s persistent Gel Pantry when the rider explicitly asks to change what fuels they own or use.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['upsert', 'toggle', 'delete'],
          description: 'upsert = add or update product specs; toggle = switch inStock on/off; delete = remove product.',
        },
        name: {
          type: 'string',
          description: 'Product name (e.g. "迈胜等渗胶", "Maurten Caf 100", "SiS Beta 双源胶").',
        },
        kind: {
          type: 'string',
          enum: ['isotonic_gel', 'high_carb_gel', 'caffeine_gel', 'drink_mix', 'solid_bar'],
          description: 'Fuel category (required when adding a new product).',
        },
        carbG: {
          type: 'number',
          description: 'Carbohydrates per serving in grams (1–150).',
        },
        kcal: {
          type: 'number',
          description: 'Calories per serving; defaults to Math.round(carbG * 4) if omitted.',
        },
        sodiumMg: {
          type: 'number',
          description: 'Sodium per serving in mg (0–2000).',
        },
        caffeineMg: {
          type: 'number',
          description: 'Caffeine per serving in mg (0–400).',
        },
        inStock: {
          type: 'boolean',
          description: 'Whether this product is currently active / in-stock for auto-mixing.',
        },
      },
      required: ['action', 'name'],
    },
  },
};

export const FUEL_PANTRY_READ_TOOLS: StepFunToolDef[] = [
  TOOL_GET_FUEL_PANTRY,
  TOOL_PLAN_ON_BIKE_FUELING,
];

export const FUEL_PANTRY_ALL_TOOLS: StepFunToolDef[] = [
  TOOL_GET_FUEL_PANTRY,
  TOOL_PLAN_ON_BIKE_FUELING,
  TOOL_UPDATE_FUEL_PANTRY,
];

export interface FuelPantryToolInvocation {
  name: string;
  args: Record<string, unknown>;
}

export interface FuelPantryToolRuntime {
  tools: StepFunToolDef[];
  execute: (name: string, args: Record<string, unknown>) => Record<string, unknown>;
  getPantry: () => CustomFuelProduct[];
  wasMutated: () => boolean;
  getInvocations: () => FuelPantryToolInvocation[];
  getMutationSummaries: () => string[];
  getLastFuelingPlan: () => CoachChatFuelingCardData | null;
}

export function resolveEffectiveFuelPantry(
  customFuelPantry?: CustomFuelProduct[] | null,
  brainPantryItems?: unknown,
  _locale: 'zh' | 'en' = 'zh'
): CustomFuelProduct[] {
  if (Array.isArray(customFuelPantry)) {
    return sanitizeFuelPantry(customFuelPantry);
  }
  if (Array.isArray(brainPantryItems)) {
    return sanitizeFuelPantry(brainPantryItems);
  }
  return [];
}

export function formatFuelPantryBriefLine(
  pantry: CustomFuelProduct[],
  locale: 'zh' | 'en' = 'zh'
): string {
  const active = pantry.filter((p) => p.inStock);
  const backup = pantry.filter((p) => !p.inStock);
  const fmt = (p: CustomFuelProduct) => {
    const parts = [`${p.carbG}g${locale === 'en' ? ' C' : '碳'}`];
    if (p.sodiumMg > 0) parts.push(`${p.sodiumMg}mg${locale === 'en' ? ' Na' : '钠'}`);
    if (p.caffeineMg > 0) parts.push(`${p.caffeineMg}mg${locale === 'en' ? ' caf' : '咖啡因'}`);
    return `${p.name}(${parts.join('/')})`;
  };
  if (locale === 'en') {
    const activeText =
      active.length > 0 ? active.map(fmt).join(', ') : 'none selected';
    const backupText = backup.length > 0 ? ` | Backup: ${backup.map((p) => p.name).join(', ')}` : '';
    return `Active Gel Pantry (${active.length}/${pantry.length}): ${activeText}${backupText}`;
  }
  const activeText = active.length > 0 ? active.map(fmt).join('、') : '暂未勾选在用单品';
  const backupText = backup.length > 0 ? `；备用：${backup.map((p) => p.name).join('、')}` : '';
  return `在用补给柜(${active.length}/${pantry.length})：${activeText}${backupText}`;
}

export function createFuelPantryToolRuntime(params: {
  pantry: CustomFuelProduct[];
  ftp: number;
  weightKg: number;
  locale?: 'zh' | 'en';
  allowWrite?: boolean;
  coachBrain?: CoachBrainState | null;
  legacyMemory?: CoachMemoryProfile | null;
  nutritionGoal?: NutritionGoal | null;
}): FuelPantryToolRuntime {
  const locale = params.locale === 'en' ? 'en' : 'zh';
  const allowWrite = Boolean(params.allowWrite);
  let currentPantry = sanitizeFuelPantry(params.pantry);
  let mutated = false;
  const invocations: FuelPantryToolInvocation[] = [];
  const mutationSummaries: string[] = [];
  let lastFuelingPlan: CoachChatFuelingCardData | null = null;
  const dietaryConstraints = extractFuelingDietaryConstraints({
    coachBrain: params.coachBrain,
    legacyMemory: params.legacyMemory,
    nutritionGoal: params.nutritionGoal,
  });

  const execute = (name: string, args: Record<string, unknown>): Record<string, unknown> => {
    invocations.push({ name, args });

    if (name === 'get_fuel_pantry') {
      return {
        ok: true,
        activeCount: currentPantry.filter((p) => p.inStock).length,
        totalCount: currentPantry.length,
        maxSafeCaffeineMg: MAX_SAFE_CAFFEINE_MG,
        items: currentPantry,
      };
    }

    if (name === 'plan_on_bike_fueling') {
      const rawMin = Number(args.durationMin);
      const durationMin = Number.isFinite(rawMin)
        ? Math.max(20, Math.min(480, Math.round(rawMin)))
        : 90;
      const rawIntensity = String(args.intensity || 'endurance').trim();
      const intensity: QuickMixIntensity =
        rawIntensity === 'vo2_sprint' || rawIntensity === 'sweetspot_threshold'
          ? rawIntensity
          : 'endurance';
      const includeOutOfStock = Boolean(args.includeOutOfStock);
      const workout = buildPresetTargetWorkout(durationMin, intensity, locale);
      if (typeof args.workoutName === 'string' && args.workoutName.trim()) {
        workout.name = args.workoutName.trim().slice(0, 48);
      }
      const effectivePantry = includeOutOfStock
        ? currentPantry.map((p) => ({ ...p, inStock: true }))
        : currentPantry;
      const effectiveInStockCount = effectivePantry.filter((p) => p.inStock).length;
      const usingDefaultPantry = effectiveInStockCount === 0;

      // Shared nutrition plugin schedule engine: auto-falls back to the standard default multi-gel pool
      // when cabinet is empty, fronts caffeine on intensity rides, keeps pure Z1/Z2 caffeine-free,
      // and respects CoachBrain sensitivities (caffeine/GI/fructose/lactose/fat-loss).
      const schedule = buildLocalWorkoutFuelingPlan({
        workout,
        pantry: effectivePantry,
        usingDefaultPantry,
        ftp: params.ftp,
        weightKg: params.weightKg,
        locale,
        dietaryConstraints,
      });
      const hours = Math.max(0.5, durationMin / 60);
      const totalKcal = schedule.packItems.reduce((sum, it) => {
        const matched = effectivePantry.find(
          (p) => p.inStock && p.name === it.name && p.kind === it.kind
        );
        return sum + (matched ? matched.kcal * it.count : Math.round(it.carbG * 4));
      }, 0);

      const actualCarbGPerHour = schedule.needsCarbs ? Math.round(schedule.totalCarbG / hours) : 0;
      lastFuelingPlan = {
        workoutName: workout.name,
        durationMin,
        needsCarbs: schedule.needsCarbs,
        usingDefaultPantry: schedule.usingDefaultPantry,
        sourceLabel: schedule.sourceLabel,
        packItems: schedule.packItems,
        packSummary: schedule.packSummary,
        totalCarbG: schedule.totalCarbG,
        carbGPerHour: actualCarbGPerHour,
        totalKcal,
        bottles: schedule.bottles,
        fluidMl: schedule.fluidMl,
        sodiumMg: schedule.sodiumMg,
        caffeineMg: schedule.caffeineMg,
        timeline: schedule.timeline,
        rationale: schedule.rationale,
        caffeineSafetyNote: schedule.caffeineSafetyNote,
        ...(schedule.appliedConstraints?.length
          ? { appliedConstraints: schedule.appliedConstraints }
          : {}),
      };

      return {
        ok: true,
        workoutName: workout.name,
        durationMin,
        needsCarbs: schedule.needsCarbs,
        emptyPantry: usingDefaultPantry,
        usingDefaultPantry: schedule.usingDefaultPantry,
        sourceLabel: schedule.sourceLabel,
        targetCarbG: schedule.totalCarbG,
        totalCarbG: schedule.totalCarbG,
        actualCarbGPerHour,
        totalKcal,
        totalSodiumMg: schedule.sodiumMg,
        totalCaffeineMg: schedule.caffeineMg,
        bottles: schedule.bottles,
        fluidMl: schedule.fluidMl,
        packSummary: schedule.packSummary,
        timeline: schedule.timeline.map((s) => ({
          at: s.minuteLabel,
          item: s.itemText,
          note: s.phaseAnchor,
        })),
        rationale: schedule.rationale,
        caffeineSafetyNote: schedule.caffeineSafetyNote,
        ...(schedule.appliedConstraints?.length
          ? { appliedConstraints: schedule.appliedConstraints }
          : {}),
        cardHint:
          locale === 'en'
            ? 'The UI renders a full structured Fueling Timeline Card from this result — keep your reply to 1–2 crisp sentences with your core judgment (do NOT dump the whole timeline in prose).'
            : '界面会自动渲染分时补给时间轴卡片（含总碳水、g/h、壶数、钠、咖啡因与时间轴），回复正文只需 1–2 句精简核心判断，严禁再把整份补给清单长篇复述一遍！',
      };
    }

    if (name === 'update_fuel_pantry') {
      if (!allowWrite) {
        return { ok: false, error: 'Write access disabled on this surface.' };
      }
      const action = String(args.action || '').trim().toLowerCase();
      const rawName = String(args.name || '').trim().slice(0, 32);
      if (!rawName) {
        return { ok: false, error: 'Product name is required.' };
      }
      const normKey = rawName.toLowerCase();
      const findIdx = () =>
        currentPantry.findIndex(
          (p) =>
            p.name.trim().toLowerCase() === normKey ||
            p.name.trim().toLowerCase().includes(normKey) ||
            normKey.includes(p.name.trim().toLowerCase())
        );

      if (action === 'delete') {
        const idx = findIdx();
        if (idx < 0) return { ok: false, error: `Product "${rawName}" not found in pantry.` };
        const removed = currentPantry[idx];
        currentPantry = currentPantry.filter((_, i) => i !== idx);
        mutated = true;
        mutationSummaries.push(
          locale === 'en' ? `Removed ${removed.name} from pantry` : `已从补给柜删除「${removed.name}」`
        );
        return { ok: true, action: 'delete', removed: removed.name, totalCount: currentPantry.length };
      }

      if (action === 'toggle') {
        const idx = findIdx();
        if (idx < 0) return { ok: false, error: `Product "${rawName}" not found in pantry.` };
        const prev = currentPantry[idx];
        const nextInStock = typeof args.inStock === 'boolean' ? args.inStock : !prev.inStock;
        currentPantry = currentPantry.map((p, i) => (i === idx ? { ...p, inStock: nextInStock } : p));
        mutated = true;
        mutationSummaries.push(
          locale === 'en'
            ? `${nextInStock ? 'Enabled' : 'Disabled'} ${prev.name} in pantry`
            : `已在补给柜${nextInStock ? '启用' : '停用'}「${prev.name}」`
        );
        return { ok: true, action: 'toggle', item: currentPantry[idx] };
      }

      if (action === 'upsert') {
        const idx = findIdx();
        const existing = idx >= 0 ? currentPantry[idx] : null;
        const inferredKind: CustomFuelProductKind =
          (args.kind as CustomFuelProductKind) ||
          existing?.kind ||
          ((Number(args.caffeineMg) || 0) > 0
            ? 'caffeine_gel'
            : /粉|宝矿力|饮|mix|drink/i.test(rawName)
              ? 'drink_mix'
              : /棒|bar|饼|软糖|chew/i.test(rawName)
                ? 'solid_bar'
                : (Number(args.carbG) || 0) >= 38
                  ? 'high_carb_gel'
                  : 'isotonic_gel');
        const nextCarbG =
          args.carbG !== undefined ? Number(args.carbG) : existing ? existing.carbG : 25;
        const nextKcal =
          args.kcal !== undefined
            ? Number(args.kcal)
            : existing && args.carbG === undefined
              ? existing.kcal
              : Math.round(nextCarbG * 4);
        const sanitized = sanitizeFuelProduct({
          id: existing?.id,
          name: existing ? existing.name : rawName,
          kind: inferredKind,
          carbG: nextCarbG,
          kcal: nextKcal,
          sodiumMg: args.sodiumMg !== undefined ? Number(args.sodiumMg) : existing?.sodiumMg ?? 100,
          caffeineMg:
            args.caffeineMg !== undefined ? Number(args.caffeineMg) : existing?.caffeineMg ?? 0,
          inStock: typeof args.inStock === 'boolean' ? args.inStock : existing?.inStock ?? true,
        });
        if (!sanitized) return { ok: false, error: 'Invalid product parameters.' };
        if (idx >= 0) {
          currentPantry = currentPantry.map((p, i) => (i === idx ? sanitized : p));
        } else {
          currentPantry = sanitizeFuelPantry([...currentPantry, sanitized]);
        }
        mutated = true;
        mutationSummaries.push(
          locale === 'en'
            ? `Saved ${sanitized.name} (${sanitized.carbG}g carbs) to pantry`
            : `已保存「${sanitized.name}」(${sanitized.carbG}g碳)到补给柜`
        );
        return { ok: true, action: 'upsert', item: sanitized, totalCount: currentPantry.length };
      }

      return { ok: false, error: `Unsupported action "${action}".` };
    }

    return { ok: false, error: `Unknown tool "${name}".` };
  };

  return {
    tools: allowWrite ? FUEL_PANTRY_ALL_TOOLS : FUEL_PANTRY_READ_TOOLS,
    execute,
    getPantry: () => currentPantry,
    wasMutated: () => mutated,
    getInvocations: () => invocations,
    getMutationSummaries: () => mutationSummaries,
    getLastFuelingPlan: () => (lastFuelingPlan ? { ...lastFuelingPlan } : null),
  };
}
