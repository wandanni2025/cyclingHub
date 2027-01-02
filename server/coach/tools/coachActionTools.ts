/**
 * Universal Daily Coach Action Tools (Function Calling).
 *
 * Moves side-effect recording actions out of the bloated final JSON prompt into crisp,
 * schema-enforced Function Calling tools with deterministic arithmetic receipts:
 *   1. `log_meal_entry`             — log a meal or amend the just-logged meal in-place (returns exact kcal/macro totals)
 *   2. `log_strength_session`       — record a completed strength / core session
 *   3. `log_micronutrients`         — record taken micronutrients (sodium, iron, magnesium, vitamin_d, creatine, caffeine)
 *   4. `save_custom_food_combo`     — save a meal or supplement stack into the rider's Food Library
 *   5. `manage_supplement_reminder` — set or cancel daily/morning/evening/post-ride supplement reminders
 *
 * Design invariants:
 * - Zero database writes inside tools: tools strictly sanitize, compute deterministic receipts,
 *   and collect standardized proposals so `coachChatRoutes.ts` persists uniformly, links CoachBrain
 *   memory, and preserves 1-click Undo.
 * - Zero regexes: all validation uses typed JSON Schema enums, Sets, and pure sanitizers.
 * - 100% backward-compatible with legacy JSON fields via `mergeCoachActionOutputs` (tool-first + dedup).
 */
import type {
  CoachChatProfileUpdateReceipt,
  CoachChatProfileUpdateSnapshot,
  CrossSportKind,
  FoodItemEstimate,
  MealSlot,
  MicronutrientKey,
  NutritionGoal,
} from '../../../src/types.ts';
import { estimateCrossSportLoadAndKcal } from '../../services/overseasRelay.ts';
import { sanitizeMealItems } from '../../engines/coachChat.ts';
import {
  resolveStrengthLogDateYmd,
  sanitizeLlmMicronutrientLogs,
  sanitizeLlmReminderOps,
  sanitizeLlmSaveCustomFood,
  sanitizeLlmStrengthLog,
  type LlmMicronutrientLog,
  type LlmReminderOp,
  type LlmSaveCustomFood,
  type LlmStrengthLog,
} from '../llmActions.ts';
import type { StepFunToolDef } from './fuelPantryTools.ts';

const VALID_MEAL_SLOTS = new Set<MealSlot>([
  'breakfast',
  'lunch',
  'dinner',
  'ride_fuel',
  'snack',
]);

const VALID_NUTRITION_GOALS = new Set<NutritionGoal>([
  'fat_loss',
  'maintain',
  'performance',
]);

const VALID_CROSS_SPORTS = new Set<CrossSportKind>([
  'run',
  'swim',
  'other_endurance',
]);

export interface LlmCrossSportLog {
  sport: CrossSportKind;
  durationMin: number;
  distanceKm: number | null;
  tss: number;
  estKcal: number;
  rpe: number | null;
  isQuality: boolean;
  name: string;
  day: string;
  date: string;
}

const GOAL_LABEL_ZH: Record<NutritionGoal, string> = {
  fat_loss: '减脂',
  maintain: '维持',
  performance: '强化/增碳',
};

const GOAL_LABEL_EN: Record<NutritionGoal, string> = {
  fat_loss: 'Fat Loss',
  maintain: 'Maintain',
  performance: 'Performance',
};

export interface CoachActionMealProposal {
  slot: MealSlot;
  rawText: string;
  items: FoodItemEstimate[];
  note: string;
}

export interface CoachActionToolInvocation {
  name: string;
  args: Record<string, unknown>;
}

export interface CoachActionToolRuntime {
  tools: StepFunToolDef[];
  execute: (name: string, args: Record<string, unknown>) => Record<string, unknown>;
  getMealLog: () => CoachActionMealProposal | null;
  getAmendLastMeal: () => boolean;
  getStrengthLog: () => LlmStrengthLog | null;
  getCrossSportLog: () => LlmCrossSportLog | null;
  getMicronutrientLogs: () => LlmMicronutrientLog[];
  getSaveCustomFood: () => LlmSaveCustomFood | null;
  getReminderOps: () => LlmReminderOp[];
  getProfileUpdateProposal: () => CoachChatProfileUpdateReceipt | null;
  getInvocations: () => CoachActionToolInvocation[];
}

export const TOOL_LOG_MEAL_ENTRY: StepFunToolDef = {
  type: 'function',
  function: {
    name: 'log_meal_entry',
    description:
      'Record caloric food, drinks, or caloric supplements (e.g. meals, shakes, energy gels, fish oil ~20 kcal) that the rider ALREADY ate/drank, OR amend a meal just logged in Recent chat in-place (`amendLastMeal: true`). Returns deterministic summed totals (totalKcal, totalCarbG, totalProteinG, totalFatG) so you never need mental addition. NEVER call this tool when the rider is asking what/how to eat (e.g. post-ride recovery meal carb:protein ratio, dinner ideas, pre-ride meal suggestions) or for hypothetical example menus that YOU are recommending to the rider! Also do NOT call for reminder requests, zero-kcal micronutrients, or accidental duplicate resends of an already-logged meal unless the rider explicitly says they had another/more. When the rider logs an energy gel, drink mix, or bar that matches an item in their Fuel Pantry (【车上补给柜】), ALWAYS use that pantry item’s exact carb grams (and kcal ≈ carbG×4) rather than generic 22g estimates. When amending a just-logged meal (e.g. correcting carb grams, weight, or portion), pass `amendLastMeal: true` with the COMPLETE revised `items` list (unchanged items + updated item). When referencing a Saved Custom Food / Combo or an earlier logged meal ("same as lunch + 20g cookies"), copy its exact macros into `items` (and call `log_micronutrients` for linked micronutrients).',
    parameters: {
      type: 'object',
      properties: {
        alreadyConsumedByRider: {
          type: 'boolean',
          description:
            'Must be true ONLY when the rider explicitly reported food/drink they ALREADY ate or drank (or is amending an already-logged meal). If the food items are your own recommendation or a hypothetical meal plan ("how/what should I eat"), set false and do NOT call this tool.',
        },
        slot: {
          type: 'string',
          enum: ['breakfast', 'lunch', 'dinner', 'ride_fuel', 'snack'],
          description: 'Meal slot matching what the rider ate or the turn default slot.',
        },
        rawText: {
          type: 'string',
          description: 'Concise food description in the rider’s wording (<=140 chars).',
        },
        items: {
          type: 'array',
          description: 'Caloric food items with estimated portion and macros.',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', description: 'Food item name (<=32 chars).' },
              portion: { type: 'string', description: 'Portion size (e.g. "1 bowl", "150g", "1 pack").' },
              kcal: { type: 'number', description: 'Calories in kcal (0–4000).' },
              carbG: { type: 'number', description: 'Carbohydrates in grams (0–500).' },
              proteinG: { type: 'number', description: 'Protein in grams (0–300).' },
              fatG: { type: 'number', description: 'Fat in grams (0–250).' },
            },
            required: ['name', 'portion', 'kcal', 'carbG', 'proteinG', 'fatG'],
          },
        },
        note: {
          type: 'string',
          description: 'Optional brief nutrition note (<=14 Chinese chars / <=10 English words).',
        },
        amendLastMeal: {
          type: 'boolean',
          description:
            'Set true ONLY when correcting or clarifying the portion/weight/macros of a meal just logged earlier in Recent chat so it updates in-place without inserting a duplicate.',
        },
      },
      required: ['slot', 'rawText', 'items'],
    },
  },
};

export const TOOL_LOG_STRENGTH_SESSION: StepFunToolDef = {
  type: 'function',
  function: {
    name: 'log_strength_session',
    description:
      'Record a strength, gym, or core workout that the rider ALREADY completed. Do NOT call for planned future strength sessions or questions. Returns the sanitized session plus estimated daily calorie and protein recovery bonus.',
    parameters: {
      type: 'object',
      properties: {
        focus: {
          type: 'string',
          enum: ['lower_body', 'full_body', 'upper_core'],
          description: 'Primary muscle focus: lower_body, full_body, or upper_core.',
        },
        durationMin: {
          type: 'number',
          description: 'Completed workout duration in minutes (10–120).',
        },
        name: {
          type: 'string',
          description: 'Concise workout title (e.g. "下肢力量 · 深蹲分腿蹲" or "Lower-Body Strength").',
        },
        feel: {
          type: 'string',
          enum: ['easy', 'normal', 'sore'],
          description: 'Post-session leg/body feel: easy, normal, or sore.',
        },
        rpe: {
          type: 'number',
          description: 'Session RPE on a 1–10 scale (e.g. 6, 7.5, 8.5).',
        },
        day: {
          type: 'string',
          description:
            'Completion date: "today" (default), "yesterday", or an exact recent date "YYYY-MM-DD" within the past 14 days (e.g. for "前天" / two days ago / a specific past weekday).',
        },
      },
      required: ['focus', 'durationMin', 'name', 'feel', 'rpe'],
    },
  },
};

export const TOOL_LOG_MICRONUTRIENTS: StepFunToolDef = {
  type: 'function',
  function: {
    name: 'log_micronutrients',
    description:
      'Record tracked micronutrients/supplements that the rider ALREADY took (`sodium`, `iron`, `magnesium`, `vitamin_d`, `creatine`, `caffeine`). Zero-kcal pure supplements belong here, not in `log_meal_entry`. Do NOT call when the rider is only asking a question or setting/canceling a reminder. Set `day: "yesterday"` if taken yesterday/last night.',
    parameters: {
      type: 'object',
      properties: {
        entries: {
          type: 'array',
          description: 'List of micronutrient entries already taken.',
          items: {
            type: 'object',
            properties: {
              key: {
                type: 'string',
                enum: ['sodium', 'iron', 'magnesium', 'vitamin_d', 'creatine', 'caffeine'],
                description: 'Tracked micronutrient key.',
              },
              amountText: {
                type: 'string',
                description: 'Taken dose/amount text (e.g. "1粒", "500mg", "5g", "1 cap").',
              },
              day: {
                type: 'string',
                enum: ['today', 'yesterday'],
                description: 'Date taken: today (default) or yesterday.',
              },
            },
            required: ['key', 'amountText'],
          },
        },
      },
      required: ['entries'],
    },
  },
};

export const TOOL_SAVE_CUSTOM_FOOD_COMBO: StepFunToolDef = {
  type: 'function',
  function: {
    name: 'save_custom_food_combo',
    description:
      'Save the current meal/supplement stack OR a recently logged meal/stack from Recent chat into the rider’s reusable Food Library / Saved Combos whenever they express any intent to save, preset, or bundle it for future reuse.',
    parameters: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: 'Clean reusable food or combo name (<=28 chars, e.g. "早间固定搭配", "Morning Stack").',
        },
        unit: {
          type: 'string',
          description: 'Serving unit (<=12 chars, e.g. "份", "套", "set", "pack").',
        },
        kcal: { type: 'number', description: 'Calories per serving in kcal (0–4000).' },
        carbG: { type: 'number', description: 'Carbohydrates per serving in grams (0–500).' },
        proteinG: { type: 'number', description: 'Protein per serving in grams (0–300).' },
        fatG: { type: 'number', description: 'Fat per serving in grams (0–250).' },
        linkedMicronutrients: {
          type: 'array',
          description: 'Optional tracked micronutrients automatically checked off whenever this combo is logged.',
          items: {
            type: 'object',
            properties: {
              key: {
                type: 'string',
                enum: ['sodium', 'iron', 'magnesium', 'vitamin_d', 'creatine', 'caffeine'],
              },
              amountText: { type: 'string' },
            },
            required: ['key'],
          },
        },
      },
      required: ['name', 'unit', 'kcal', 'carbG', 'proteinG', 'fatG'],
    },
  },
};

export const TOOL_MANAGE_SUPPLEMENT_REMINDER: StepFunToolDef = {
  type: 'function',
  function: {
    name: 'manage_supplement_reminder',
    description:
      'Enable (`set`) or disable (`cancel`) recurring supplement reminders for any of the 6 tracked micronutrients (`sodium`, `iron`, `magnesium`, `vitamin_d`, `creatine`, `caffeine`) at `any`, `morning`, `evening`, or `post_ride` timing whenever the rider asks to start or stop reminders.',
    parameters: {
      type: 'object',
      properties: {
        ops: {
          type: 'array',
          description: 'Reminder enable/cancel operations.',
          items: {
            type: 'object',
            properties: {
              action: {
                type: 'string',
                enum: ['set', 'cancel'],
                description: 'set = turn on reminder; cancel = turn off reminder.',
              },
              key: {
                type: 'string',
                enum: ['sodium', 'iron', 'magnesium', 'vitamin_d', 'creatine', 'caffeine'],
                description: 'Tracked micronutrient key.',
              },
              timing: {
                type: 'string',
                enum: ['any', 'morning', 'evening', 'post_ride'],
                description: 'Reminder timing window.',
              },
            },
            required: ['action', 'key', 'timing'],
          },
        },
      },
      required: ['ops'],
    },
  },
};

export const TOOL_UPDATE_ATHLETE_METRICS: StepFunToolDef = {
  type: 'function',
  function: {
    name: 'update_athlete_metrics',
    description:
      'Update the rider’s saved FTP (watts), body weight (kg), nutrition goal (`fat_loss` / `maintain` / `performance`), or custom daily calorie deficit when the rider explicitly states a new value or asks to switch goals (e.g. "FTP 涨到 225W", "体重降到 48.5kg", "下周切回维持热量"). Do NOT call for hypothetical questions or estimates — only explicit updates. Returns an exact before/after receipt so the UI renders an undoable receipt card.',
    parameters: {
      type: 'object',
      properties: {
        ftp: {
          type: 'number',
          description: 'New FTP in watts (80–600). Omit if unchanged.',
        },
        weightKg: {
          type: 'number',
          description: 'New body weight in kg (35–160). Omit if unchanged.',
        },
        nutritionGoal: {
          type: 'string',
          enum: ['fat_loss', 'maintain', 'performance'],
          description: 'New nutrition goal. Omit if unchanged.',
        },
        customDeficitKcal: {
          type: ['number', 'null'],
          description:
            'Optional custom daily kcal delta (e.g. -350 for fat loss, or null to reset to default). Omit if unchanged.',
        },
      },
      additionalProperties: false,
    },
  },
};

export const TOOL_LOG_CROSS_SPORT_SESSION: StepFunToolDef = {
  type: 'function',
  function: {
    name: 'log_cross_sport_session',
    description:
      'Record a completed triathlon / cross-sport endurance session (running, swimming, rowing, ski, hike) that the athlete ALREADY did today, yesterday, or on a specific date when not yet synced from Intervals.icu. Updates systemic training load, lower-limb eccentric run recovery guards, and daily calorie & carb targets automatically.',
    parameters: {
      type: 'object',
      properties: {
        sport: {
          type: 'string',
          enum: ['run', 'swim', 'other_endurance'],
          description: 'Cross-sport discipline: run (road/trail/treadmill/track), swim (pool/open-water), or other_endurance.',
        },
        durationMin: {
          type: 'number',
          description: 'Completed moving duration in minutes (10–600).',
        },
        distanceKm: {
          type: 'number',
          description: 'Optional completed distance in km (e.g. 10 for 10km run, 2.0 for 2000m swim).',
        },
        tss: {
          type: 'number',
          description: 'Optional explicit TSS / training load if stated by the athlete (8–500).',
        },
        rpe: {
          type: 'number',
          description: 'Optional session RPE 1–10.',
        },
        isQuality: {
          type: 'boolean',
          description: 'True when the session included threshold/tempo/track intervals or brick race pace.',
        },
        name: {
          type: 'string',
          description: 'Concise session title (<=48 chars), e.g. "晨跑 10km" or "泳池有氧 2000m".',
        },
        day: {
          type: 'string',
          description: '"today", "yesterday", or exact "YYYY-MM-DD".',
        },
      },
      required: ['sport', 'durationMin'],
      additionalProperties: false,
    },
  },
};

export const COACH_ACTION_TOOLS: StepFunToolDef[] = [
  TOOL_LOG_MEAL_ENTRY,
  TOOL_LOG_STRENGTH_SESSION,
  TOOL_LOG_CROSS_SPORT_SESSION,
  TOOL_LOG_MICRONUTRIENTS,
  TOOL_SAVE_CUSTOM_FOOD_COMBO,
  TOOL_MANAGE_SUPPLEMENT_REMINDER,
  TOOL_UPDATE_ATHLETE_METRICS,
];

function mealItemDedupKey(item: FoodItemEstimate): string {
  return `${item.name.trim().toLowerCase()}|${item.portion.trim().toLowerCase()}|${item.kcal}|${item.carbG}|${item.proteinG}|${item.fatG}`;
}

export function createCoachActionToolRuntime(params: {
  defaultSlot: MealSlot;
  defaultRawText?: string;
  weightKg?: number;
  todayYmd?: string;
  currentMetrics?: CoachChatProfileUpdateSnapshot;
  locale?: 'zh' | 'en';
}): CoachActionToolRuntime {
  const locale = params.locale === 'en' ? 'en' : 'zh';
  const isEn = locale === 'en';
  const defaultSlot = VALID_MEAL_SLOTS.has(params.defaultSlot) ? params.defaultSlot : 'snack';
  const defaultRawText = String(params.defaultRawText || '').trim().slice(0, 140);
  const safeWeightKg = Math.max(40, Math.min(120, Number(params.weightKg) || 65));
  const rawToday = typeof params.todayYmd === 'string' ? params.todayYmd.trim().slice(0, 10) : '';
  const safeTodayYmd =
    rawToday.length === 10 &&
    rawToday[4] === '-' &&
    rawToday[7] === '-' &&
    Number.isFinite(Date.parse(`${rawToday}T00:00:00Z`))
      ? rawToday
      : new Date().toISOString().slice(0, 10);

  let mealProposal: CoachActionMealProposal | null = null;
  let amendLastMealFlag = false;
  let strengthProposal: LlmStrengthLog | null = null;
  let crossSportProposal: LlmCrossSportLog | null = null;
  const microByKey = new Map<MicronutrientKey, LlmMicronutrientLog>();
  let saveCustomFoodProposal: LlmSaveCustomFood | null = null;
  const reminderByKey = new Map<MicronutrientKey, LlmReminderOp>();
  let profileUpdateProposal: CoachChatProfileUpdateReceipt | null = null;
  const invocations: CoachActionToolInvocation[] = [];
  const baselineMetrics: CoachChatProfileUpdateSnapshot = params.currentMetrics || {
    ftp: 200,
    weightKg: safeWeightKg,
    nutritionGoal: 'maintain',
    customDeficitKcal: null,
  };

  const execute = (name: string, args: Record<string, unknown>): Record<string, unknown> => {
    invocations.push({ name, args });

    if (name === 'log_meal_entry') {
      if (args.alreadyConsumedByRider === false) {
        return {
          ok: false,
          logged: false,
          error: isEn
            ? 'Do not log hypothetical or recommended meals — only call log_meal_entry when the rider reports food/drink they already consumed.'
            : '未实际进食的推荐食谱不可入账——仅当车手明确汇报已吃/已喝时才可记录。',
        };
      }
      const items = sanitizeMealItems(args.items, locale, 'ai');
      if (items.length === 0) {
        return {
          ok: false,
          error: isEn
            ? 'At least one food item with positive kcal or macros is required.'
            : '请至少提供一项含有效热量或宏量营养素的食物。',
        };
      }
      const rawSlot = String(args.slot || '').trim() as MealSlot;
      const slot: MealSlot = VALID_MEAL_SLOTS.has(rawSlot) ? rawSlot : defaultSlot;
      const fallbackRaw = items.map((it) => it.name).join(isEn ? ', ' : '、') || defaultRawText;
      const rawText = String(args.rawText || fallbackRaw).trim().slice(0, 140) || fallbackRaw;
      const note = typeof args.note === 'string' ? args.note.trim().slice(0, 96) : '';
      const amendLastMeal = args.amendLastMeal === true;

      if (amendLastMeal) {
        amendLastMealFlag = true;
        mealProposal = { slot, rawText, items, note };
      } else if (mealProposal && mealProposal.slot === slot && !amendLastMealFlag) {
        const seen = new Set(mealProposal.items.map(mealItemDedupKey));
        const mergedItems = [...mealProposal.items];
        for (const it of items) {
          const k = mealItemDedupKey(it);
          if (!seen.has(k)) {
            seen.add(k);
            mergedItems.push(it);
          }
        }
        const combinedRaw = mealProposal.rawText.includes(rawText)
          ? mealProposal.rawText
          : `${mealProposal.rawText}${isEn ? ', ' : '、'}${rawText}`.slice(0, 140);
        mealProposal = {
          slot,
          rawText: combinedRaw,
          items: mergedItems.slice(0, 12),
          note: note || mealProposal.note,
        };
      } else {
        mealProposal = { slot, rawText, items, note };
      }

      const activeItems = mealProposal.items;
      const totalKcal = activeItems.reduce((sum, i) => sum + i.kcal, 0);
      const totalCarbG = activeItems.reduce((sum, i) => sum + i.carbG, 0);
      const totalProteinG = activeItems.reduce((sum, i) => sum + i.proteinG, 0);
      const totalFatG = activeItems.reduce((sum, i) => sum + i.fatG, 0);

      return {
        ok: true,
        action: amendLastMealFlag ? 'amend_last_meal' : 'log_meal_entry',
        slot: mealProposal.slot,
        rawText: mealProposal.rawText,
        amendLastMeal: amendLastMealFlag,
        itemCount: activeItems.length,
        totalKcal,
        totalCarbG,
        totalProteinG,
        totalFatG,
        items: activeItems,
        note: mealProposal.note,
        receiptNote: isEn
          ? 'Meal queued with exact summed totals — cite totalKcal/totalCarbG/totalProteinG/totalFatG directly without mental addition.'
          : '餐食已收集并算好精确总计 —— 回复时直接引用以上 totalKcal 与碳蛋脂克数，无需自行心算。',
      };
    }

    if (name === 'log_strength_session') {
      const sanitized = sanitizeLlmStrengthLog(args, locale);
      if (!sanitized) {
        return {
          ok: false,
          error: isEn ? 'Invalid strength session parameters.' : '力量训练参数无效。',
        };
      }
      strengthProposal = sanitized;
      const resolvedDate = resolveStrengthLogDateYmd(sanitized.day, safeTodayYmd);
      const estimatedBonusKcal = sanitized.focus === 'upper_core' ? 100 : 200;
      const estimatedBonusProteinG =
        sanitized.focus === 'upper_core'
          ? Math.round(safeWeightKg * 0.1)
          : Math.round(safeWeightKg * 0.2);
      return {
        ok: true,
        action: 'log_strength_session',
        date: resolvedDate,
        session: sanitized,
        estimatedBonusKcal,
        estimatedBonusProteinG,
      };
    }

    if (name === 'log_cross_sport_session') {
      const rawSport = String(args.sport || '').trim().toLowerCase() as CrossSportKind;
      if (!VALID_CROSS_SPORTS.has(rawSport)) {
        return {
          ok: false,
          error: isEn
            ? 'sport must be one of: run, swim, other_endurance.'
            : 'sport 必须为 run、swim 或 other_endurance。',
        };
      }
      const rawMin = Number(args.durationMin);
      if (!Number.isFinite(rawMin) || rawMin < 10 || rawMin > 600) {
        return {
          ok: false,
          error: isEn
            ? 'durationMin must be between 10 and 600 minutes.'
            : '跨项训练时长需在 10–600 分钟之间。',
        };
      }
      const durationMin = Math.round(rawMin);
      const rawDist = args.distanceKm !== undefined && args.distanceKm !== null ? Number(args.distanceKm) : NaN;
      const distanceKm =
        Number.isFinite(rawDist) && rawDist > 0 && rawDist <= 250
          ? Math.round(rawDist * 100) / 100
          : null;
      const rawTss = args.tss !== undefined && args.tss !== null ? Number(args.tss) : NaN;
      const explicitTss =
        Number.isFinite(rawTss) && rawTss >= 5 && rawTss <= 600 ? Math.round(rawTss) : null;
      const rawRpe = args.rpe !== undefined && args.rpe !== null ? Number(args.rpe) : NaN;
      const rpe =
        Number.isFinite(rawRpe) && rawRpe >= 1 && rawRpe <= 10
          ? Math.round(rawRpe * 2) / 2
          : null;
      const defaultName =
        rawSport === 'run'
          ? isEn
            ? distanceKm
              ? `Run ${distanceKm}km`
              : 'Running'
            : distanceKm
              ? `跑步 ${distanceKm}km`
              : '跑步训练'
          : rawSport === 'swim'
            ? isEn
              ? distanceKm
                ? `Swim ${Math.round(distanceKm * 1000)}m`
                : 'Swimming'
              : distanceKm
                ? `游泳 ${Math.round(distanceKm * 1000)}m`
                : '游泳训练'
            : isEn
              ? 'Cross-Training'
              : '跨项有氧';
      const sessionName = String(args.name || defaultName).trim().slice(0, 48) || defaultName;
      const rawDay = String(args.day || 'today').trim();
      const lowerDay = rawDay.toLowerCase();
      const candidateYmd = rawDay.slice(0, 10);
      const isValidYmd =
        candidateYmd.length === 10 &&
        candidateYmd[4] === '-' &&
        candidateYmd[7] === '-' &&
        Number.isFinite(Date.parse(`${candidateYmd}T00:00:00Z`));
      const dayToken = lowerDay === 'yesterday' ? 'yesterday' : isValidYmd ? candidateYmd : 'today';
      const resolvedDate = resolveStrengthLogDateYmd(dayToken, safeTodayYmd);
      const est = estimateCrossSportLoadAndKcal({
        sport: rawSport,
        durationMin,
        distanceKm,
        rawTss: explicitTss,
        rpe,
        weightKg: safeWeightKg,
        name: sessionName,
      });
      const isQuality = args.isQuality === true ? true : args.isQuality === false ? false : est.isQuality;
      crossSportProposal = {
        sport: rawSport,
        durationMin,
        distanceKm,
        tss: est.tss,
        estKcal: est.estKcal,
        rpe,
        isQuality,
        name: sessionName,
        day: dayToken,
        date: resolvedDate,
      };
      return {
        ok: true,
        action: 'log_cross_sport_session',
        date: resolvedDate,
        session: crossSportProposal,
        receiptNote: isEn
          ? `Logged ${sessionName} (${durationMin}m, ~${est.tss} TSS, ~${est.estKcal} kcal) — UI renders an undoable receipt card and adds calories to daily nutrition.`
          : `已记录跨项训练「${sessionName}」（${durationMin} 分钟 · 约 ${est.tss} TSS · 约 ${est.estKcal} kcal），界面会显示可撤销回执卡并自动计入当日热量与碳水预算。`,
      };
    }

    if (name === 'log_micronutrients') {
      const sanitized = sanitizeLlmMicronutrientLogs(args.entries, locale);
      if (sanitized.length === 0) {
        return {
          ok: false,
          error: isEn
            ? 'At least one valid micronutrient entry is required (sodium, iron, magnesium, vitamin_d, creatine, caffeine).'
            : '请至少提供一项有效的微量元素记录（sodium/iron/magnesium/vitamin_d/creatine/caffeine）。',
        };
      }
      for (const entry of sanitized) {
        microByKey.set(entry.key, entry);
      }
      const allEntries = Array.from(microByKey.values());
      return {
        ok: true,
        action: 'log_micronutrients',
        count: allEntries.length,
        entries: allEntries,
      };
    }

    if (name === 'save_custom_food_combo') {
      const sanitized = sanitizeLlmSaveCustomFood(args, locale);
      if (!sanitized) {
        return {
          ok: false,
          error: isEn
            ? 'Provide a valid combo name with macros or linked micronutrients.'
            : '请提供有效的常用食物/套餐名称及热量或绑定微量元素。',
        };
      }
      saveCustomFoodProposal = sanitized;
      return {
        ok: true,
        action: 'save_custom_food_combo',
        saved: sanitized,
      };
    }

    if (name === 'manage_supplement_reminder') {
      const sanitized = sanitizeLlmReminderOps(args.ops);
      if (sanitized.length === 0) {
        return {
          ok: false,
          error: isEn
            ? 'Provide at least one valid reminder operation (action: set|cancel, valid micronutrient key).'
            : '请提供至少一条有效的补剂提醒开关指令（set/cancel 与有效补剂键名）。',
        };
      }
      for (const op of sanitized) {
        reminderByKey.set(op.key, op);
      }
      const allOps = Array.from(reminderByKey.values());
      return {
        ok: true,
        action: 'manage_supplement_reminder',
        count: allOps.length,
        ops: allOps,
      };
    }

    if (name === 'update_athlete_metrics') {
      const before = profileUpdateProposal ? profileUpdateProposal.before : { ...baselineMetrics };
      const after = profileUpdateProposal ? { ...profileUpdateProposal.after } : { ...baselineMetrics };
      let changedAny = false;

      if (args.ftp !== undefined && args.ftp !== null) {
        const nextFtp = Math.round(Number(args.ftp));
        if (!Number.isFinite(nextFtp) || nextFtp < 80 || nextFtp > 600) {
          return {
            ok: false,
            error: isEn ? 'FTP must be between 80 and 600 W.' : 'FTP 需在 80–600W 之间。',
          };
        }
        if (nextFtp !== after.ftp) {
          after.ftp = nextFtp;
          changedAny = true;
        }
      }

      if (args.weightKg !== undefined && args.weightKg !== null) {
        const nextWeight = Math.round(Number(args.weightKg) * 10) / 10;
        if (!Number.isFinite(nextWeight) || nextWeight < 35 || nextWeight > 160) {
          return {
            ok: false,
            error: isEn ? 'Weight must be between 35 and 160 kg.' : '体重需在 35–160kg 之间。',
          };
        }
        if (Math.abs(nextWeight - after.weightKg) >= 0.05) {
          after.weightKg = nextWeight;
          changedAny = true;
        }
      }

      if (typeof args.nutritionGoal === 'string' && args.nutritionGoal.trim()) {
        const rawGoal = args.nutritionGoal.trim() as NutritionGoal;
        if (!VALID_NUTRITION_GOALS.has(rawGoal)) {
          return {
            ok: false,
            error: isEn
              ? 'nutritionGoal must be fat_loss, maintain, or performance.'
              : 'nutritionGoal 必须是 fat_loss / maintain / performance。',
          };
        }
        if (rawGoal !== after.nutritionGoal) {
          after.nutritionGoal = rawGoal;
          if (rawGoal !== 'fat_loss' && args.customDeficitKcal === undefined) {
            after.customDeficitKcal = null;
          }
          changedAny = true;
        }
      }

      if (args.customDeficitKcal !== undefined) {
        if (args.customDeficitKcal === null) {
          if (after.customDeficitKcal !== null) {
            after.customDeficitKcal = null;
            changedAny = true;
          }
        } else {
          const parsedDef = Number(args.customDeficitKcal);
          if (!Number.isFinite(parsedDef) || parsedDef < -800 || parsedDef > 600) {
            return {
              ok: false,
              error: isEn
                ? 'customDeficitKcal must be between -800 and 600.'
                : '自定义热量缺口需在 -800 至 +600 kcal 之间。',
            };
          }
          const normalized =
            after.nutritionGoal === 'fat_loss' && parsedDef > 0
              ? -Math.min(600, Math.round(parsedDef / 50) * 50)
              : Math.round(parsedDef / 50) * 50;
          if (normalized !== after.customDeficitKcal) {
            after.customDeficitKcal = normalized;
            changedAny = true;
          }
        }
      }

      const changes: CoachChatProfileUpdateReceipt['changes'] = [];
      if (after.ftp !== before.ftp) {
        changes.push({
          field: 'ftp',
          labelZh: 'FTP',
          labelEn: 'FTP',
          fromText: `${before.ftp}W`,
          toText: `${after.ftp}W`,
        });
      }
      if (Math.abs(after.weightKg - before.weightKg) >= 0.05) {
        changes.push({
          field: 'weightKg',
          labelZh: '体重',
          labelEn: 'Weight',
          fromText: `${before.weightKg}kg`,
          toText: `${after.weightKg}kg`,
        });
      }
      if (after.nutritionGoal !== before.nutritionGoal) {
        changes.push({
          field: 'nutritionGoal',
          labelZh: '营养目标',
          labelEn: 'Nutrition Goal',
          fromText: isEn ? GOAL_LABEL_EN[before.nutritionGoal] : GOAL_LABEL_ZH[before.nutritionGoal],
          toText: isEn ? GOAL_LABEL_EN[after.nutritionGoal] : GOAL_LABEL_ZH[after.nutritionGoal],
        });
      }
      if (after.customDeficitKcal !== before.customDeficitKcal) {
        changes.push({
          field: 'customDeficitKcal',
          labelZh: '热量调整',
          labelEn: 'Calorie Delta',
          fromText: before.customDeficitKcal === null ? (isEn ? 'Default' : '默认') : `${before.customDeficitKcal} kcal`,
          toText: after.customDeficitKcal === null ? (isEn ? 'Default' : '默认') : `${after.customDeficitKcal} kcal`,
        });
      }

      if (changes.length === 0 && !changedAny) {
        return {
          ok: true,
          action: 'update_athlete_metrics',
          changed: false,
          current: before,
          note: isEn ? 'Values already match current profile.' : '当前数值已是最新，无需重复修改。',
        };
      }

      profileUpdateProposal = { before, after, changes };
      return {
        ok: true,
        action: 'update_athlete_metrics',
        changed: true,
        before,
        after,
        changes,
        receiptNote: isEn
          ? 'Profile & goal update queued — UI shows an undoable receipt card and refreshes KPIs immediately.'
          : '档案/目标更新已入队，界面会显示可撤销回执卡并即时刷新首页与营养仪表盘。',
      };
    }

    return { ok: false, error: `Unknown coach action tool: ${name}` };
  };

  return {
    tools: COACH_ACTION_TOOLS,
    execute,
    getMealLog: () =>
      mealProposal
        ? {
            ...mealProposal,
            items: mealProposal.items.map((i) => ({ ...i })),
          }
        : null,
    getAmendLastMeal: () => amendLastMealFlag,
    getStrengthLog: () => (strengthProposal ? { ...strengthProposal } : null),
    getCrossSportLog: () => (crossSportProposal ? { ...crossSportProposal } : null),
    getMicronutrientLogs: () => Array.from(microByKey.values()).map((e) => ({ ...e })),
    getSaveCustomFood: () =>
      saveCustomFoodProposal
        ? {
            ...saveCustomFoodProposal,
            linkedMicronutrients: saveCustomFoodProposal.linkedMicronutrients.map((m) => ({ ...m })),
          }
        : null,
    getReminderOps: () => Array.from(reminderByKey.values()).map((o) => ({ ...o })),
    getProfileUpdateProposal: () =>
      profileUpdateProposal
        ? {
            before: { ...profileUpdateProposal.before },
            after: { ...profileUpdateProposal.after },
            changes: profileUpdateProposal.changes.map((c) => ({ ...c })),
          }
        : null,
    getInvocations: () => invocations.slice(),
  };
}

/**
 * Tool-first backward-compatible merger:
 * Prefers actions submitted via Function Calling tools, seamlessly falling back to legacy
 * final-JSON fields when the model omits a tool call, and automatically deduplicating
 * whenever the model emits both.
 */
export function mergeCoachActionOutputs(params: {
  runtime: CoachActionToolRuntime;
  jsonMealLog: CoachActionMealProposal | null;
  jsonAmendLastMeal: boolean;
  jsonStrengthLog: LlmStrengthLog | null;
  jsonMicronutrientLogs: LlmMicronutrientLog[];
  jsonSaveCustomFood: LlmSaveCustomFood | null;
  jsonReminderOps: LlmReminderOp[];
}): {
  mealLog: CoachActionMealProposal | null;
  amendLastMeal: boolean;
  strengthLog: LlmStrengthLog | null;
  micronutrientLogs: LlmMicronutrientLog[];
  saveCustomFood: LlmSaveCustomFood | null;
  reminderOps: LlmReminderOp[];
} {
  const toolMeal = params.runtime.getMealLog();
  const mealLog =
    toolMeal && toolMeal.items.length > 0
      ? toolMeal
      : params.jsonMealLog && params.jsonMealLog.items.length > 0
        ? params.jsonMealLog
        : null;
  const amendLastMeal = Boolean(params.runtime.getAmendLastMeal() || params.jsonAmendLastMeal);

  const strengthLog = params.runtime.getStrengthLog() || params.jsonStrengthLog || null;

  const microMap = new Map<MicronutrientKey, LlmMicronutrientLog>();
  for (const entry of params.runtime.getMicronutrientLogs()) {
    microMap.set(entry.key, entry);
  }
  for (const entry of params.jsonMicronutrientLogs || []) {
    if (!microMap.has(entry.key)) {
      microMap.set(entry.key, entry);
    }
  }
  const micronutrientLogs = Array.from(microMap.values());

  const saveCustomFood = params.runtime.getSaveCustomFood() || params.jsonSaveCustomFood || null;

  const reminderMap = new Map<MicronutrientKey, LlmReminderOp>();
  for (const op of params.runtime.getReminderOps()) {
    reminderMap.set(op.key, op);
  }
  for (const op of params.jsonReminderOps || []) {
    if (!reminderMap.has(op.key)) {
      reminderMap.set(op.key, op);
    }
  }
  const reminderOps = Array.from(reminderMap.values());

  return {
    mealLog,
    amendLastMeal,
    strengthLog,
    micronutrientLogs,
    saveCustomFood,
    reminderOps,
  };
}
