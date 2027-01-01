/**
 * Coach Plugin: Meal Macro Parsing & Personalized Nutrition Advisor.
 */
import crypto from 'node:crypto';
import {
  DETERMINISTIC_NUTRITION_MODEL,
  filterLlmEligibleActivities,
  hasOnlyStravaActivities,
  sanitizeDashboardForLlm,
} from '../../services/stravaCompliance.ts';
import {
  callStepFunChat,
  DIM_EN_LABEL,
  DIM_EN_SHORT,
  EN_ONLY_GUARD,
  HUMAN_COACH_VOICE_CHARTER_EN,
  HUMAN_COACH_VOICE_CHARTER_ZH,
  formatCoachMemoryForPrompt,
  formatEnAuditSummary,
  formatEnCoachMemory,
  formatGpxProfileForPrompt,
  SLOT_EN,
  STIMULUS_EMPHASIS_EN_LABELS,
  STIMULUS_EN_LABEL,
  WEEKDAY_EN_LIST,
} from '../../services/stepfunGateway.ts';
import { readMealParseCache, writeMealParseCache } from '../../services/store.ts';
import { detectSaveComboIntent, fallbackParseChineseMeal } from '../../engines/nutrition.ts';
import {
  parseFeedbackStimulusEmphasis,
  STIMULUS_EMPHASIS_LABELS,
} from '../../engines/goalWorkoutComposer.ts';
import { sanitizeAiCustomWorkout } from '../../engines/racePlanEngine.ts';
import { buildLast30DaysAudit, formatAudit30dForPrompt } from '../../engines/trainingAudit.ts';
import { detectRideExecutionWins } from '../../../src/utils/rideWinsEngine.ts';
import type {
  ActivityRecord,
  AiCustomWorkoutSpec,
  CoachBrainState,
  CoachChatMessage,
  CoachMemoryOp,
  CoachMemoryProfile,
  CustomFoodItem,
  CustomFuelProduct,
  DailyNutritionDashboard,
  FoodItemEstimate,
  GpxSpecialtyRecommendation,
  HexagonReport,
  MealLogEntry,
  MealSlot,
  MicronutrientLogEntry,
  PlanChatMessage,
  PlanRevisionOp,
  PlanStimulusEmphasis,
  RacePlanInput,
  RaceType,
  ScheduledWorkoutItem,
  StrengthActivityRecord,
  TodayCoachRecommendation,
  TrainingAudit30d,
  TrainingPlan,
  WeekdayTrainingRule,
  WellnessSnapshot,
  Workout,
} from '../../../src/types.ts';
import { computeRecoveryCapacityProfile } from '../../../src/utils/coachOpeningHook.ts';
import { compileCoachContext } from '../brain/contextCompiler.ts';
import { extractDeterministicMemoryOps } from '../brain/memoryBus.ts';
import { buildFuelPantryPluginMemoryOps } from './index.ts';
import { sanitizeRideReviewText } from './rideReviewAndBriefPlugin.ts';
import {
  createFuelPantryToolRuntime,
  formatFuelPantryBriefLine,
  resolveEffectiveFuelPantry,
  type FuelPantryToolInvocation,
  type StepFunToolDef,
} from '../tools/fuelPantryTools.ts';
import {
  buildPersonalWeekHabitBlueprint,
  detectCalendarCourseExecutionQuery,
  didHaveQualityOnDate,
  evaluateDayIntensityEligibility,
  extractExplicitTodayPlannedMin,
  formatMultiDayBlockLoadGuardForPrompt,
  formatPersonalHabitBlueprintForPrompt,
  formatUpcoming14dCalendarForPrompt,
  isHighIntensityWorkout,
  isPureAerobicWorkout,
  sanitizeLlmCalendarOps,
  shiftYmdUtc,
  type LlmCalendarOp,
} from '../calendarOps.ts';
import { clampWorkoutsToTimeWindow } from '../brain/arbitration.ts';
import {
  buildMemoryOpsFromLlmActions,
  formatCustomFoodsForPrompt,
  sanitizeLlmDietaryAvoidances,
  sanitizeLlmMicronutrientLogs,
  sanitizeLlmReminderOps,
  sanitizeLlmSaveCustomFood,
  sanitizeLlmStrengthLog,
  type LlmMicronutrientLog,
  type LlmReminderOp,
  type LlmSaveCustomFood,
  type LlmStrengthLog,
} from '../llmActions.ts';
import {
  detectMealLogIntent,
  formatLatestRideDetailForPrompt,
  formatRecoveryCapacityForPrompt,
  inferMealSlotFromText,
  sanitizeMealItems,
  stripMealCommandWrapper,
} from '../../engines/coachChat.ts';

export function fallbackParseEnglishMeal(rawText: string): FoodItemEstimate[] {
  const dict: Array<{ re: RegExp; name: string; portion: string; kcal: number; carbG: number; proteinG: number; fatG: number }> = [
    { re: /\bgels?\b/i, name: 'Energy Gel', portion: '1 packet', kcal: 100, carbG: 25, proteinG: 0, fatG: 0 },
    { re: /sports?\s*drink|electrolyte|mix|gatorade|skrach|maurten/i, name: 'Sports Carb Drink', portion: '1 bottle', kcal: 140, carbG: 35, proteinG: 0, fatG: 0 },
    { re: /bananas?/i, name: 'Banana', portion: '1 medium', kcal: 105, carbG: 27, proteinG: 1, fatG: 0 },
    { re: /eggs?/i, name: 'Egg', portion: '1 large', kcal: 78, carbG: 1, proteinG: 6, fatG: 5 },
    { re: /oatmeal|oats|porridge/i, name: 'Oatmeal', portion: '1 bowl', kcal: 220, carbG: 38, proteinG: 8, fatG: 4 },
    { re: /\brice\b/i, name: 'Cooked Rice', portion: '1 bowl', kcal: 230, carbG: 50, proteinG: 4, fatG: 1 },
    { re: /chicken(\s*breast)?/i, name: 'Chicken Breast', portion: '150g', kcal: 185, carbG: 0, proteinG: 35, fatG: 4 },
    { re: /salmon|tuna|shrimp|fish/i, name: 'Fish / Seafood', portion: '150g', kcal: 210, carbG: 0, proteinG: 30, fatG: 9 },
    { re: /beef|steak/i, name: 'Lean Beef', portion: '150g', kcal: 240, carbG: 0, proteinG: 32, fatG: 11 },
    { re: /pasta|spaghetti|noodles?|ramen/i, name: 'Pasta / Noodles', portion: '1 bowl', kcal: 380, carbG: 68, proteinG: 12, fatG: 6 },
    { re: /bagel|toast|bread|muffin/i, name: 'Bagel / Toast', portion: '1 serving', kcal: 240, carbG: 46, proteinG: 8, fatG: 3 },
    { re: /sweet\s*potato|potato/i, name: 'Potato', portion: '1 medium', kcal: 160, carbG: 37, proteinG: 3, fatG: 0 },
    { re: /protein\s*shake|whey|scoop/i, name: 'Whey Protein', portion: '1 scoop', kcal: 120, carbG: 3, proteinG: 24, fatG: 1 },
    { re: /yogurt|milk|latte/i, name: 'Milk / Yogurt / Latte', portion: '1 cup', kcal: 145, carbG: 12, proteinG: 9, fatG: 6 },
    { re: /coffee|americano|espresso/i, name: 'Black Coffee', portion: '1 cup', kcal: 10, carbG: 1, proteinG: 0, fatG: 0 },
    { re: /avocado/i, name: 'Avocado', portion: '1/2 fruit', kcal: 120, carbG: 6, proteinG: 1, fatG: 11 },
    { re: /salad|veggies?|vegetables?|broccoli|greens/i, name: 'Mixed Vegetables', portion: '1 serving', kcal: 65, carbG: 9, proteinG: 3, fatG: 2 },
  ];
  const clauses = rawText
    .split(/[,;\n+]+|\band\b/i)
    .map((s) => s.trim())
    .filter(Boolean);
  const out: FoodItemEstimate[] = [];
  for (const cl of clauses) {
    const qtyM = cl.match(/(\d+(?:\.\d+)?)\s*(?:x|×|\s|$)/);
    const mult = qtyM ? Math.min(10, Math.max(0.25, parseFloat(qtyM[1]))) : /half/i.test(cl) ? 0.5 : 1;
    const hit = dict.find((d) => d.re.test(cl));
    if (hit) {
      out.push({
        name: hit.name,
        portion: mult !== 1 ? `${mult} × ${hit.portion}` : hit.portion,
        kcal: Math.round(hit.kcal * mult),
        carbG: Math.round(hit.carbG * mult),
        proteinG: Math.round(hit.proteinG * mult),
        fatG: Math.round(hit.fatG * mult),
        source: 'fallback',
      });
    }
  }
  if (out.length === 0) {
    out.push({
      name: rawText.trim().slice(0, 24) || 'Meal',
      portion: '1 serving',
      kcal: 350,
      carbG: 42,
      proteinG: 18,
      fatG: 11,
      source: 'fallback',
    });
  }
  return out;
}


export const SLOT_ZH: Record<MealSlot, string> = {
  breakfast: '早餐',
  lunch: '午餐',
  dinner: '晚餐',
  ride_fuel: '骑行中补给',
  snack: '加餐/夜宵',
};

export interface ParseMealAiResult {
  items: FoodItemEstimate[];
  aiNote: string;
  micronutrients: LlmMicronutrientLog[];
  saveCustomFood: LlmSaveCustomFood | null;
  live: boolean;
  cached?: boolean;
}

export interface ParseMealAiOptions {
  skipCache?: boolean;
  /** When false, serves memory/SQLite cache if hit, otherwise degrades to deterministic per-100g fallback without hitting LLM. */
  allowLiveLlm?: boolean;
  llmCaller?: typeof callStepFunChat;
}

const MAX_MEAL_PARSE_CACHE_ENTRIES = 5000;
const MEAL_PARSE_CACHE_VERSION = 'v1';
const mealParseMemoryCache = new Map<string, Omit<ParseMealAiResult, 'cached'>>();
const inflightMealParses = new Map<string, Promise<ParseMealAiResult>>();

export function resetMealParseMemoryCache(): void {
  mealParseMemoryCache.clear();
  inflightMealParses.clear();
}

export function normalizeMealCacheText(rawText: string): string {
  return String(rawText || '')
    .trim()
    .toLowerCase()
    .replace(/[，,、;；。]+/g, '、')
    .replace(/\s+/g, ' ')
    .replace(/(\d)\s*克/g, '$1g')
    .replace(/(\d)\s*毫升/g, '$1ml')
    .replace(/(\d)\s+(g|ml|kg|千克|公斤|斤|两)(?![a-zA-Z])/gi, '$1$2')
    .replace(/([\u4e00-\u9fa5])\s+(\d)/g, '$1$2')
    .replace(/(\d)\s+([\u4e00-\u9fa5])/g, '$1$2')
    .replace(/^、+|、+$/g, '')
    .trim();
}

export function computeMealParseCacheKey(rawText: string, locale: 'zh' | 'en'): string {
  const normalized = normalizeMealCacheText(rawText);
  return crypto
    .createHash('sha1')
    .update(`${MEAL_PARSE_CACHE_VERSION}|${normalized}|${locale}`)
    .digest('hex');
}

function getMealFromMemoryCache(key: string): Omit<ParseMealAiResult, 'cached'> | null {
  const hit = mealParseMemoryCache.get(key);
  if (!hit) return null;
  mealParseMemoryCache.delete(key);
  mealParseMemoryCache.set(key, hit);
  return hit;
}

function setMealMemoryCache(key: string, value: Omit<ParseMealAiResult, 'cached'>): void {
  if (mealParseMemoryCache.has(key)) mealParseMemoryCache.delete(key);
  mealParseMemoryCache.set(key, value);
  while (mealParseMemoryCache.size > MAX_MEAL_PARSE_CACHE_ENTRIES) {
    const oldest = mealParseMemoryCache.keys().next().value;
    if (!oldest) break;
    mealParseMemoryCache.delete(oldest);
  }
}

function hasCustomFoodOverlapForCache(rawText: string, customFoods?: CustomFoodItem[]): boolean {
  if (!customFoods || customFoods.length === 0) return false;
  const lower = rawText.toLowerCase();
  if (/同上|同款|同样|老样子|平时|常吃|自定义|那包|那个|这套/.test(lower)) return true;
  for (const cf of customFoods) {
    const name = String(cf?.name || '').trim().toLowerCase();
    if (!name) continue;
    if (lower.includes(name)) return true;
    // Guard against fuzzy short-name overlap (e.g. saved "迈胜能量胶", typed "迈胜胶")
    const prefix = name.slice(0, 2);
    if (prefix.length >= 2 && lower.includes(prefix)) return true;
  }
  return false;
}

/**
 * Parse free-form meal description into structured food items, macros, tracked micronutrients,
 * and optional save-as-custom-food/combo action using StepFun AI + double-layer LRU/SQLite cache,
 * with a deterministic per-100g Chinese/English fallback.
 */
export async function parseMealWithAi(
  rawText: string,
  slot: MealSlot,
  locale: 'zh' | 'en' = 'zh',
  customFoods?: CustomFoodItem[],
  opts?: ParseMealAiOptions
): Promise<ParseMealAiResult> {
  const isEn = locale === 'en';
  const trimmed = String(rawText || '').trim();
  const wantsSave = detectSaveComboIntent(trimmed).wantsSave;
  const hasCustomOverlap = hasCustomFoodOverlapForCache(trimmed, customFoods);
  const canUseCache = Boolean(trimmed) && !opts?.skipCache && !wantsSave && !hasCustomOverlap;
  const cacheKey = canUseCache ? computeMealParseCacheKey(trimmed, locale) : null;

  if (cacheKey) {
    const memHit = getMealFromMemoryCache(cacheKey);
    if (memHit) {
      return { ...memHit, items: memHit.items.map((x) => ({ ...x })), cached: true };
    }
    const sqliteRaw = readMealParseCache(cacheKey);
    if (sqliteRaw) {
      try {
        const parsed = JSON.parse(sqliteRaw) as Omit<ParseMealAiResult, 'cached'>;
        if (parsed && parsed.live && (Array.isArray(parsed.items) && parsed.items.length > 0 || (Array.isArray(parsed.micronutrients) && parsed.micronutrients.length > 0))) {
          setMealMemoryCache(cacheKey, parsed);
          return { ...parsed, items: parsed.items.map((x) => ({ ...x })), cached: true };
        }
      } catch {
        // ignore corrupted cache row and recompute
      }
    }
  }

  const buildFallback = (): ParseMealAiResult => {
    if (isEn) {
      return {
        items: fallbackParseEnglishMeal(trimmed),
        aiNote: 'Estimated using standard cycling nutrition references',
        micronutrients: [],
        saveCustomFood: null,
        live: false,
        cached: false,
      };
    }
    return {
      items: fallbackParseChineseMeal(trimmed),
      aiNote: '已按常见中餐与百克食物成分标准估算',
      micronutrients: [],
      saveCustomFood: null,
      live: false,
      cached: false,
    };
  };

  if (opts?.allowLiveLlm === false) {
    return buildFallback();
  }

  const runLiveParse = async (): Promise<ParseMealAiResult> => {
    const customFoodsPrompt = canUseCache ? '' : formatCustomFoodsForPrompt(customFoods, locale);
    const caller = opts?.llmCaller || callStepFunChat;
    const res = await caller({
      system: isEn
        ? `You are a sports nutrition estimator for cyclists. Output ONLY a strictly valid JSON object (no markdown fences, no extra prose).
Format: {"items":[{"name":"Food name","portion":"serving size","kcal":integer,"carbG":integer,"proteinG":integer,"fatG":integer}],"micronutrients":[{"key":"sodium|iron|magnesium|vitamin_d|creatine|caffeine","amountText":"e.g. 5g or 1 cap"}],"saveCustomFood":null|{"name":"Combo name","unit":"set","kcal":integer,"carbG":integer,"proteinG":integer,"fatG":integer,"linkedMicronutrients":[{"key":"iron","amountText":"1 cap"}]},"note":"One concise coaching note (max 14 words)"}.
Rules:
- When the rider specifies explicit weight or volume (e.g. "broccoli 50g", "spinach 200g", "pork 200g", "egg fried rice 206g", "rice 170g", "milk 250ml"), STRICTLY calculate using standard per-100g/100ml food composition values (cooked/edible weight unless stated raw) multiplied by grams/100. NEVER return a generic "1 serving" default when grams/ml are given!
- Put zero-calorie tracked micronutrients (sodium/electrolytes, iron, magnesium, vitamin_d/calcium, creatine, caffeine) in "micronutrients" (only those 6 keys) rather than "items"; caloric foods/supplements (e.g. fish oil ~20kcal/2g fat, meals, gels) go in "items". "items" may be [] if only zero-calorie micronutrients were taken.
- Set "saveCustomFood" ONLY if the rider asks to save/store/bundle this meal or supplement stack into their food library / combo / preset (any wording); otherwise null.
${EN_ONLY_GUARD}`
        : `你是精准的中国运动营养估算师（熟悉中餐、外卖、便利店、补剂及骑行运动补给）。只输出严格合法的 JSON 对象，不要输出任何额外解释或 markdown 代码块。
格式：{"items":[{"name":"食物名","portion":"份量","kcal":整数,"carbG":整数,"proteinG":整数,"fatG":整数}],"micronutrients":[{"key":"sodium|iron|magnesium|vitamin_d|creatine|caffeine","amountText":"如1粒/5g/200mg"}],"saveCustomFood":null|{"name":"简洁套餐名","unit":"份","kcal":整数,"carbG":整数,"proteinG":整数,"fatG":整数,"linkedMicronutrients":[{"key":"iron","amountText":"1粒"}]},"note":"一句不超过22字的简短饮食评价"}。
规则：
1. 【克重/毫升精确换算】当用户输入明确克重或容量（如"西蓝花50g"、"菠菜200g"、"猪肉200g"、"蛋炒饭 206g"、"米饭170g"、"燕麦200g"、"纯牛奶250ml"）时，必须严格按《中国食物成分表》（熟重/常见可食部每100g或100ml热量与碳水/蛋白/脂肪）精确乘以 克重÷100 计算，绝不拍脑袋给笼统的一份热量！（例：西蓝花50g≈17kcal，菠菜200g≈48kcal，纯牛奶250ml≈163kcal，熟米饭170g≈197kcal，蛋炒饭206g≈360kcal）。仅当未给克重时才按中国常见自然份量估算（如1碗熟米饭≈230kcal/50g碳水，1条能量胶≈100kcal/25g碳水，1个水煮蛋≈78kcal/6g蛋白，2粒鱼油≈20kcal/2g脂肪）。
2. 6项可追踪微量元素（sodium钠/电解质、iron铁、magnesium镁、vitamin_d维D/D3/钙、creatine肌酸、caffeine咖啡因）写入 micronutrients（仅限这6个key）；零热量纯补剂放 micronutrients 不放 items，含热量食物/鱼油放 items。若全是零热量补剂，items 可为 []。
3. 仅当用户表达了想把这顿饭/补剂搭配存进食物库、保存为套餐/固定搭配/常用组合（不限措辞）时填写 saveCustomFood（连同关联的 linkedMicronutrients），否则填 null。`,
      user: [
        isEn ? `Meal slot: ${SLOT_EN[slot]}` : `餐次：${SLOT_ZH[slot]}`,
        customFoodsPrompt,
        isEn ? `Entry: ${trimmed}` : `用户记录：${trimmed}`,
      ]
        .filter(Boolean)
        .join('\n'),
      maxTokens: 2800,
      timeoutMs: 24000,
    });

    if (res.live && res.text) {
      try {
        const cleaned = res.text.replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
        const firstBrace = cleaned.indexOf('{');
        const lastBrace = cleaned.lastIndexOf('}');
        if (firstBrace >= 0 && lastBrace > firstBrace) {
          const parsed = JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
          const items: FoodItemEstimate[] = Array.isArray(parsed.items)
            ? parsed.items
                .map((x: any) => ({
                  name: String(x.name || (isEn ? 'Food item' : '食物')).slice(0, 32),
                  portion: String(x.portion || (isEn ? '1 serving' : '1份')).slice(0, 22),
                  kcal: Math.max(0, Math.round(Number(x.kcal) || 0)),
                  carbG: Math.max(0, Math.round(Number(x.carbG) || 0)),
                  proteinG: Math.max(0, Math.round(Number(x.proteinG) || 0)),
                  fatG: Math.max(0, Math.round(Number(x.fatG) || 0)),
                  source: 'ai' as const,
                }))
                .filter(
                  (x: FoodItemEstimate) =>
                    x.kcal > 0 || x.carbG > 0 || x.proteinG > 0 || x.fatG > 0
                )
            : [];
          const micronutrients = sanitizeLlmMicronutrientLogs(parsed.micronutrients, locale);
          const saveCustomFood = sanitizeLlmSaveCustomFood(parsed.saveCustomFood, locale);
          if (items.length > 0 || micronutrients.length > 0 || saveCustomFood) {
            const payload: Omit<ParseMealAiResult, 'cached'> = {
              items,
              aiNote: typeof parsed.note === 'string' ? parsed.note.trim().slice(0, 96) : '',
              micronutrients,
              saveCustomFood,
              live: true,
            };
            if (cacheKey && !saveCustomFood && (items.length > 0 || micronutrients.length > 0)) {
              setMealMemoryCache(cacheKey, payload);
              writeMealParseCache(cacheKey, JSON.stringify(payload), MAX_MEAL_PARSE_CACHE_ENTRIES);
            }
            return { ...payload, cached: false };
          }
        }
      } catch {
        // fall through to deterministic parser
      }
    }

    return buildFallback();
  };

  if (cacheKey) {
    const existing = inflightMealParses.get(cacheKey);
    if (existing) {
      const shared = await existing;
      return { ...shared, items: shared.items.map((x) => ({ ...x })), cached: true };
    }
    const task = runLiveParse().finally(() => {
      inflightMealParses.delete(cacheKey);
    });
    inflightMealParses.set(cacheKey, task);
    return task;
  }

  return runLiveParse();
}

/**
 * Flexible AI nutrition coach combining real-time clock window, whether today's ride is ALREADY completed
 * vs still planned, goal (fat_loss / maintain / performance), eaten macros, tomorrow's schedule, and user question.
 */
/**
 * Parses and cleanly strips the optional `<<<MEMORY_JSON>>>...` trailer emitted by AI Nutritionist
 * when the rider states a durable dietary preference, restriction, fueling quirk, or weight goal.
 */
export function parseAndStripNutritionMemoryTrailer(rawText: string): {
  text: string;
  memoryOps: CoachMemoryOp[];
} {
  const raw = String(rawText || '');
  const markerRe = /\n?\s*<<<\s*MEMORY_JSON\s*>>>\s*/i;
  const match = raw.match(markerRe);
  if (!match || match.index === undefined) {
    return { text: raw.trim(), memoryOps: [] };
  }
  const cleanText = raw.slice(0, match.index).trim();
  const tail = raw
    .slice(match.index + match[0].length)
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const memoryOps: CoachMemoryOp[] = [];
  if (tail) {
    try {
      const parsed = JSON.parse(tail);
      const list = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of list.slice(0, 3)) {
        if (!item || typeof item !== 'object') continue;
        const summaryZh = String((item as any).summaryZh || (item as any).summary || '').trim().slice(0, 120);
        const summaryEn = String((item as any).summaryEn || summaryZh).trim().slice(0, 120);
        if (summaryZh.length < 3) continue;
        const rawKey = String((item as any).key || '').trim().toLowerCase().replace(/[^a-z0-9_.-]/g, '');
        const safeKey =
          rawKey && (rawKey.startsWith('diet.') || rawKey.startsWith('goal.'))
            ? rawKey.slice(0, 48)
            : `diet.custom_${Math.abs(
                Array.from(summaryZh).reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) | 0, 7)
              ).toString(36)}`;
        const rawCat = String((item as any).category || '');
        const category: 'diet_micronutrient' | 'goal' = rawCat === 'goal' ? 'goal' : 'diet_micronutrient';
        memoryOps.push({
          op: 'upsert_fact',
          key: safeKey,
          category,
          summaryZh,
          summaryEn,
          confidence: 'confirmed',
          sourcePlugin: 'plugin:nutrition',
        });
      }
    } catch {
      // Malformed trailer JSON: still strip trailer cleanly so UI never sees raw JSON!
    }
  }
  return { text: cleanText, memoryOps };
}

export async function generateNutritionAiAdvice(params: {
  dashboard: DailyNutritionDashboard;
  weightKg: number;
  ftp: number;
  gender?: 'M' | 'F';
  question?: string;
  tomorrowWorkoutSummary?: string | null;
  coachMemory?: CoachMemoryProfile | null;
  coachBrain?: CoachBrainState | null;
  customFuelPantry?: CustomFuelProduct[] | null;
  activities?: ActivityRecord[];
  wellnessRecent?: WellnessSnapshot[];
  nutritionLogs?: Record<string, MealLogEntry[]>;
  micronutrientLogs?: Record<string, MicronutrientLogEntry[]>;
  locale?: 'zh' | 'en';
}): Promise<{
  text: string;
  model: string;
  live: boolean;
  memoryOps?: CoachMemoryOp[];
  updatedFuelPantry?: CustomFuelProduct[];
  toolCallsUsed?: string[];
}> {
  const {
    dashboard: rawDashboard,
    weightKg,
    ftp,
    gender,
    question,
    tomorrowWorkoutSummary,
    coachMemory,
    coachBrain,
    customFuelPantry,
    activities = [],
    wellnessRecent,
    nutritionLogs,
    micronutrientLogs,
    locale = 'zh',
  } = params;
  const isEn = locale === 'en';
  const pureStravaUser =
    hasOnlyStravaActivities(activities) ||
    (rawDashboard.dayActivities.length > 0 &&
      rawDashboard.dayActivities.every((a) => Boolean(a?.isStravaDerived)));
  const llmActivities = filterLlmEligibleActivities(activities);
  const dashboard = pureStravaUser ? rawDashboard : sanitizeDashboardForLlm(rawDashboard);
  const b = dashboard.budget;
  const safeW = Math.max(40, Math.min(120, Number(weightKg) || 60));

  const brainCtx = compileCoachContext({
    surface: 'nutrition_advice',
    todayYmd: dashboard.date,
    ftp,
    weightKg: safeW,
    gender,
    activities: pureStravaUser ? activities : llmActivities,
    wellnessRecent,
    nutritionLogs,
    micronutrientLogs,
    todayDashboard: dashboard,
    customFuelPantry,
    coachMemory,
    coachBrain,
    userText: `${question || ''} ${tomorrowWorkoutSummary || ''} ${dashboard.plannedWorkoutTitle || ''}`,
    todayPlannedTitle: dashboard.plannedWorkoutTitle || null,
    locale,
  });

  const effectivePantry = resolveEffectiveFuelPantry(
    customFuelPantry,
    brainCtx.brain.facts?.['diet.fuel_pantry']?.structuredValue?.items,
    locale
  );
  const pantryRuntime = createFuelPantryToolRuntime({
    pantry: effectivePantry,
    ftp,
    weightKg: safeW,
    locale,
    allowWrite: true,
    coachBrain: brainCtx.brain,
    legacyMemory: coachMemory,
    nutritionGoal: dashboard?.budget?.goal,
  });

  const nowChina = new Date(Date.now() + 8 * 3600_000);
  const todayYmd = nowChina.toISOString().slice(0, 10);
  const hhmm = nowChina.toISOString().slice(11, 16);
  const hour = nowChina.getUTCHours();
  const isToday = dashboard.date === todayYmd;
  const timePeriodZh =
    hour < 10
      ? '早晨/上午'
      : hour < 14
        ? '午间'
        : hour < 17
          ? '下午'
          : hour < 21
            ? '晚间晚餐时段'
            : '夜间临睡前时段';
  const timePeriodEn =
    hour < 10
      ? 'morning'
      : hour < 14
        ? 'midday'
        : hour < 17
          ? 'afternoon'
          : hour < 21
            ? 'evening / dinner'
            : 'late night / pre-sleep';

  const hasCompletedRide = dashboard.dayActivities.length > 0;
  // Comfortable single-meal ceiling scaled to rider body weight (e.g. 50kg -> ~550-750 kcal dinner, 70kg -> ~700-950 kcal)
  const dinnerComfortLow = Math.round((safeW * 11) / 50) * 50;
  const dinnerComfortHigh = Math.round((safeW * 15) / 50) * 50;
  const dinnerProteinG = Math.round(safeW * 0.7);
  const dinnerCarbG = Math.round(safeW * 1.6);

  if (isEn) {
    const rideStatusEn = hasCompletedRide
      ? `[TODAY'S RIDE ALREADY COMPLETED — DO NOT give pre-ride or on-bike g/h fuelling tips unless asked!] Completed ${dashboard.dayActivities
          .map(
            (a) =>
              `"${a.name}" ${Math.round(a.movingSec / 60)} min / ${a.workKj} kJ${
                a.npWatts ? ` / NP ${Math.round(a.npWatts)}W` : ''
              }${a.countsAsQuality ? ' (quality)' : ' (aerobic)'}`
          )
          .join('; ')}`
      : dashboard.plannedRideEstimate
        ? `[Planned ride still pending] "${dashboard.plannedRideEstimate.title}" (~${dashboard.plannedRideEstimate.durationMin} min / ~${dashboard.plannedRideEstimate.kj} kJ, ${dashboard.plannedRideEstimate.included ? 'included in budget' : 'not yet added to budget'})`
        : dashboard.plannedWorkoutTitle || b.trainingKj > 0
          ? `[Planned ride pending] ${dashboard.plannedWorkoutTitle || 'Scheduled session'} (~${b.trainingKj} kJ)`
          : '[Rest / Recovery Day — no riding burn]';
    const mealLinesEn =
      dashboard.meals.length > 0
        ? dashboard.meals
            .map(
              (m) =>
                `- ${SLOT_EN[m.slot]}: ${m.rawText} (${m.totalKcal} kcal | C ${m.carbG}g P ${m.proteinG}g F ${m.fatG}g)`
            )
            .join('\n')
        : 'No meals logged yet';
    const customFoodNamesEn = (dashboard.customFoods || [])
      .slice(0, 8)
      .map((f) => `${f.name} (${f.kcal}kcal/${f.unit})`)
      .join(', ');
    const goalEn = b.goal === 'fat_loss' ? 'Fat Loss' : b.goal === 'performance' ? 'Performance / Fueling' : 'Maintenance';

    const resEn = pureStravaUser
      ? { text: '', model: DETERMINISTIC_NUTRITION_MODEL, live: false }
      : await callStepFunChat({
      system: [
        'You are the rider’s gentle, practical personal sports nutritionist & cycling caretaker: attentive, warm, zero lecturing, familiar with everyday meals and endurance fuelling.',
        'Hard rules:',
        '1. Do NOT parrot back the dashboard target/consumed/remaining numbers verbatim.',
        '2. If today’s ride is ALREADY COMPLETED, never suggest pre-ride meals or on-bike g/h intake (unless the athlete asks to review it).',
        '3. Strictly honor ALL user dietary restrictions, allergies, intolerances, eating-scene constraints, and body-comp goals listed in the Coach Brain brief — NEVER recommend allergens or disliked foods!',
        `4. Respect time of day and digestion: in the evening with a large apparent deficit (>1000 kcal), assume earlier meals or gels were missed; recommend one comfortable recovery meal (~${dinnerComfortLow}–${dinnerComfortHigh} kcal), or a light 200–350 kcal snack after 21:30.`,
        `5. Keep your response to 60–110 words in 2–3 short paragraphs with concrete foods and portions. ${EN_ONLY_GUARD}`,
        ...(question?.trim()
          ? [
              '6. ONLY if the athlete’s current message expresses a DURABLE personal dietary preference, allergy/intolerance, fueling sensitivity, eating-lifestyle constraint, or weight goal (NOT a one-off meal question), append on a final new line: <<<MEMORY_JSON>>>{"key":"diet.custom_short_slug","category":"diet_micronutrient","summaryZh":"简短中文偏好","summaryEn":"Concise English preference"}. Otherwise omit the marker completely.',
            ]
          : []),
      ].join('\n'),
      user: [
        isToday ? `Time: ${dashboard.date} ${hhmm} (${timePeriodEn})` : `Date: ${dashboard.date}`,
        `Athlete: ${safeW}kg, FTP ${ftp}W | Goal: ${goalEn} (${b.deltaKcal >= 0 ? `+${b.deltaKcal}` : b.deltaKcal} kcal)`,
        brainCtx.promptBriefEn,
        `Ride status: ${rideStatusEn}`,
        tomorrowWorkoutSummary ? `Tomorrow: ${tomorrowWorkoutSummary}` : 'Tomorrow: No hard session scheduled',
        `Logged meals:\n${mealLinesEn}`,
        customFoodNamesEn ? `Saved staple foods: ${customFoodNamesEn}` : '',
        question?.trim()
          ? `Athlete question: ${question.trim()}`
          : 'Give the single most practical assessment and exact next meal suggestion.',
      ]
        .filter(Boolean)
        .join('\n'),
      maxTokens: 1600,
      timeoutMs: 18000,
      reasoningEffort: 'low',
      tools: pantryRuntime.tools,
      onToolCall: pantryRuntime.execute,
    });
    if (resEn.live && resEn.text) {
      const parsedEn = parseAndStripNutritionMemoryTrailer(resEn.text);
      const mergedOps = [
        ...(parsedEn.memoryOps || []),
        ...(pantryRuntime.wasMutated() ? buildFuelPantryPluginMemoryOps(pantryRuntime.getPantry()) : []),
      ];
      return {
        text: sanitizeRideReviewText(parsedEn.text),
        model: resEn.model,
        live: true,
        ...(mergedOps.length > 0 ? { memoryOps: mergedOps } : {}),
        ...(pantryRuntime.wasMutated() ? { updatedFuelPantry: pantryRuntime.getPantry() } : {}),
        ...(resEn.toolCallsUsed?.length ? { toolCallsUsed: resEn.toolCallsUsed } : {}),
      };
    }

    const remKcal = dashboard.remaining.kcal;
    const isEvening = isToday && hour >= 18;
    const isLateNight = isToday && hour >= 21;
    if (hasCompletedRide) {
      const rideLabel =
        dashboard.dayActivities.length === 1
          ? `"${dashboard.dayActivities[0].name}" (${b.trainingKj} kJ)`
          : `${dashboard.dayActivities.length} rides (${b.trainingKj} kJ total)`;
      if (isLateNight) {
        return {
          text: `${rideLabel} is done. Since it's late, skip trying to cram leftover calories before bed — heavy food will hurt sleep and HRV.\nIf genuinely hungry, have a cup of milk or Greek yogurt (~15g protein) with half a banana, then refuel carbs normally at breakfast.`,
          model: 'rule-nutrition-fallback',
          live: false,
        };
      }
      if (isEvening && remKcal > 1000) {
        return {
          text: `${rideLabel} is done. The large remaining number likely reflects unlogged earlier meals or gels — don't force an oversized dinner.\nAim for a comfortable recovery plate (~${dinnerComfortLow}–${dinnerComfortHigh} kcal): a bowl of rice or pasta (~${dinnerCarbG}g carbs), 150g lean fish/chicken/beef (~${dinnerProteinG}g protein), and cooked greens.`,
          model: 'rule-nutrition-fallback',
          live: false,
        };
      }
      if (remKcal < -150) {
        return {
          text: `${rideLabel} is done and your glycogen refuel is well covered (${Math.abs(remKcal)} kcal over target is fine after training). Stick to water, keep dinner light on oil and salt, and sleep well.`,
          model: 'rule-nutrition-fallback',
          live: false,
        };
      }
      return {
        text: `${rideLabel} is done — focus the next meal on glycogen and muscle repair: ~${Math.max(45, Math.min(100, dashboard.remaining.carbG))}g easy-digesting carbs (rice, pasta, or potato), ~${Math.max(25, Math.min(42, dashboard.remaining.proteinG))}g lean protein (150g chicken/fish/lean beef), and vegetables with light oil.`,
        model: 'rule-nutrition-fallback',
        live: false,
      };
    }
    if (remKcal < -150) {
      return {
        text: `Intake is slightly above target (${Math.abs(remKcal)} kcal). No stress on a single day — keep the rest of the evening to water or light veggies and resume your usual rhythm tomorrow.`,
        model: 'rule-nutrition-fallback',
        live: false,
      };
    }
    if (isEvening && remKcal > 1000) {
      return {
        text: `Rather than forcing a huge late meal, aim for a calm ~${dinnerComfortLow}–${dinnerComfortHigh} kcal dinner (grains/rice, 150g lean protein, and two fists of greens) so digestion and sleep stay light.`,
        model: 'rule-nutrition-fallback',
        live: false,
      };
    }
    return {
      text: `Prioritize ~${Math.max(25, Math.min(42, dashboard.remaining.proteinG))}g lean protein (150g chicken, shrimp, or lean beef) plus ~${Math.max(40, Math.min(85, dashboard.remaining.carbG))}g clean carbs and vegetables.${dashboard.plannedWorkoutTitle ? ` Leave 1.5–2h before "${dashboard.plannedWorkoutTitle}" and keep pre-ride fat/fiber low.` : ''}`,
      model: 'rule-nutrition-fallback',
      live: false,
    };
  }

  const rideStatusLine = hasCompletedRide
    ? `【今日骑行已完成（绝对禁止再讲今天课前吃什么或骑行中每小时补多少碳水！）】已完成 ${dashboard.dayActivities
        .map(
          (a) =>
            `「${a.name}」${Math.round(a.movingSec / 60)}分钟 / 做功 ${a.workKj} kJ${
              a.npWatts ? ` / NP ${Math.round(a.npWatts)}W` : ''
            }${a.countsAsQuality ? '（高强度质量刺激）' : '（有氧耐力）'}`
        )
        .join('；')}`
    : dashboard.plannedRideEstimate
      ? `【今日尚有待执行骑行（暂未骑完，${
          dashboard.plannedRideEstimate.included
            ? '车手已手动开启待骑预演计入预算'
            : '当前热量预算仅按日常基础计算、暂未预支骑行消耗，骑完同步后自动叠加'
        }）】「${dashboard.plannedRideEstimate.title}」（约 ${dashboard.plannedRideEstimate.durationMin} 分钟 / 预计 ${dashboard.plannedRideEstimate.kj} kJ）`
      : dashboard.plannedWorkoutTitle || b.trainingKj > 0
        ? `【今日尚有待执行骑行（暂未上传完赛记录）】${dashboard.plannedWorkoutTitle || b.workSource}（预计 ${b.trainingKj} kJ）`
        : '【今日休息恢复日（无骑行消耗）】';

  const mealLines =
    dashboard.meals.length > 0
      ? dashboard.meals
          .map(
            (m) =>
              `- ${SLOT_ZH[m.slot]}：${m.rawText}（${m.totalKcal} kcal｜碳${m.carbG}g 蛋${m.proteinG}g 脂${m.fatG}g）`
          )
          .join('\n')
      : '暂未录入餐食';

  const customFoodNames = (dashboard.customFoods || [])
    .slice(0, 8)
    .map((f) => `${f.name}(${f.kcal}kcal/${f.unit})`)
    .join('、');

  const systemPrompt = [
    '你是车手身边温和细腻、懂功率训练也懂一日三餐烟火气的贴身营养管家：柔和真诚、高鼓励感、贴合中国家常餐与外卖场景，绝不输出 Markdown 星号（**）。',
    '硬性禁令与专业营养法则（必须严格执行）：',
    '1. 【严禁复读面板数字】界面上方已展示目标热量、已吃热量、剩余热量和碳蛋脂余量，绝对不要写“今日已摄入 X kcal，距离目标还剩 Y kcal”这种抄面板的废话！',
    '2. 【严禁马后炮】当训练状态标注【今日骑行已完成】时，车手今天已经骑完下车了！绝对禁止再写“课前 2–3h 吃多少碳水”或“骑行中建议 60–90g/h”（除非用户主动追问晚课安排或复盘今天骑中补给）。',
    '3. 【遵守个人饮食禁忌、时间生物钟、晚课禁咖啡因与胃容量常识】必须最高优先级遵守下方【用户饮食禁忌、偏好与个性化营养诉求】与【主私教大脑】仲裁指令，严禁推荐车手忌口或过敏食材（如乳糖不耐忌纯牛奶、痛风忌老火汤内脏、外卖党给外卖可点菜品）；若车手是 19:00–21:00 晚课党，务必拆成「17:00 左右易消化碳水加餐 + 晚课严禁咖啡因胶/黑咖啡护睡眠 + 21:00 收工后按体重给低脂快吸收恢复餐」；若明早有阈值/VO2 质量课，今晚严禁完全断碳（必须垫够肝糖原）；若出现衣服白盐渍/高盐汗必给定量补钠(400–800mg/h)，半夜小腿发紧必给镁/深绿叶菜实操。',
    '4. 【只取已录入餐次，未记绝不等于没吃】很多车手只随手记一两顿甚至不记餐：点评时**只针对下方【已录餐食】里实际记了的那几顿做营养评估**；未录入的早/午/晚餐默认用户只是没记，绝不能把“未记餐产生的账面差值”说成“你全天饿肚子/严重热量亏空”！若已是晚间（17:30 后）且账面差值 > 1000 kcal，按车手体重给单餐舒适恢复餐（' +
      `${dinnerComfortLow}–${dinnerComfortHigh} kcal），别让人硬塞两千大卡撑胃。`,
    '5. 说话要有真人教练的温度与烟火气常识：外食点菜必须贴合真实菜系馆子（别在川菜馆推荐粤菜白切鸡，也别没人提喝酒却生硬说教“别喝酒”），热量额度宽裕时大方支持车手吃想吃的菜并给一句沥浮油/搭主食的轻松技巧；严禁使用“这顿就稳了/XX就稳了/直接拉满/拿捏/妥妥的/闭眼冲”等油腻口头禅与“硬压/硬踩/硬顶/硬塞/硬扛”等生硬词汇；回答控制在 110–210 字，最多分 2–3 个清晰短段，不提及任何模型名。',
    HUMAN_COACH_VOICE_CHARTER_ZH,
    ...(question?.trim()
      ? [
          '6. 【长期饮食偏好记录】仅当车手本次提问中明确表达了长期有效的饮食禁忌/过敏、口味偏好、补给肠胃耐受、就餐环境（如外卖/食堂/轻断食）或体重目标时（注意：一次性偶发提问如“今晚清汤火锅怎么点”不要记！），请在回复正文结束后另起一行输出：<<<MEMORY_JSON>>>{"key":"diet.custom_short_slug","category":"diet_micronutrient","summaryZh":"15-35字精炼记忆","summaryEn":"Concise English note"}；无长期偏好则绝不要输出该标记。',
        ]
      : []),
  ].join('\n');

  const userPrompt = [
    isToday
      ? `当前北京时间：${dashboard.date} ${hhmm}（${timePeriodZh}）`
      : `查看日期：${dashboard.date}`,
    `车手参数：体重 ${safeW}kg，FTP ${ftp}W｜营养目标：${b.goalLabel}（${b.deltaKcal >= 0 ? `+${b.deltaKcal}` : b.deltaKcal} kcal）`,
    brainCtx.promptBriefZh,
    `今日训练状态：${rideStatusLine}`,
    tomorrowWorkoutSummary
      ? `明日排课：${tomorrowWorkoutSummary}`
      : '明日排课：暂无高强度排课（常规恢复/自由安排）',
    `账面汇总（仅供参考，切勿原样复读）：目标 ${b.targetKcal} kcal（碳${b.carbTargetG}g[${b.carbGPerKg}g/kg]/蛋${b.proteinTargetG}g[${b.proteinGPerKg ?? (b.proteinTargetG / safeW).toFixed(1)}g/kg]/脂${b.fatTargetG}g[${b.fatGPerKg ?? (b.fatTargetG / safeW).toFixed(1)}g/kg]${b.macroStrategyZh ? `｜${b.macroStrategyZh}` : ''}），已录入 ${dashboard.consumed.kcal} kcal（碳${dashboard.consumed.carbG}g/蛋${dashboard.consumed.proteinG}g/脂${dashboard.consumed.fatG}g），账面差值 ${dashboard.remaining.kcal} kcal（碳${dashboard.remaining.carbG}g/蛋${dashboard.remaining.proteinG}g）`,
    `已录餐食：\n${mealLines}`,
    customFoodNames ? `车手常备食物表：${customFoodNames}` : '',
    question?.trim()
      ? `车手提问：${question.trim()}\n请直接回答车手全部问题（含生物钟分餐/禁咖啡因/微量元素电解质等），给出贴合其体重的具体食物与份量。`
      : '请直接给出当下最实用的饮食诊断与下一餐具体吃法（直接说重点和菜品份量，不要复读账面数字，不要讲已过时段的废话）。',
  ]
    .filter(Boolean)
    .join('\n');

  const res = pureStravaUser
    ? { text: '', model: DETERMINISTIC_NUTRITION_MODEL, live: false }
    : await callStepFunChat({
    system: systemPrompt,
    user: userPrompt,
    maxTokens: 2400,
    timeoutMs: 24000,
    reasoningEffort: 'low',
    tools: pantryRuntime.tools,
    onToolCall: pantryRuntime.execute,
  });

  if (res.live && res.text) {
    const parsedZh = parseAndStripNutritionMemoryTrailer(res.text);
    const mergedOps = [
      ...(parsedZh.memoryOps || []),
      ...(pantryRuntime.wasMutated() ? buildFuelPantryPluginMemoryOps(pantryRuntime.getPantry()) : []),
    ];
    return {
      text: sanitizeRideReviewText(parsedZh.text),
      model: res.model,
      live: true,
      ...(mergedOps.length > 0 ? { memoryOps: mergedOps } : {}),
      ...(pantryRuntime.wasMutated() ? { updatedFuelPantry: pantryRuntime.getPantry() } : {}),
      ...(res.toolCallsUsed?.length ? { toolCallsUsed: res.toolCallsUsed } : {}),
    };
  }

  // Context-aware deterministic fallback (respects completed ride + evening clock + stomach comfort)
  const remKcal = dashboard.remaining.kcal;
  const isEvening = isToday && hour >= 18;
  const isLateNight = isToday && hour >= 21;

  if (hasCompletedRide) {
    const rideSummary =
      dashboard.dayActivities.length === 1
        ? `「${dashboard.dayActivities[0].name}」（${b.trainingKj} kJ）`
        : `今日 ${dashboard.dayActivities.length} 场骑行（共 ${b.trainingKj} kJ）`;
    if (isLateNight) {
      return {
        text: `${rideSummary}已完成。现在已到夜间临睡前，即便账面还有较大余量（若白天正餐或骑中胶/饮料没录全可忽略），也别在睡前勉强补一顿大餐以免拖累睡眠与 HRV。\n若确实饿，喝一杯温牛奶/无糖酸奶（约 15g 蛋白）配半根香蕉即可；明早起床正常吃够碳水与鸡蛋${tomorrowWorkoutSummary ? `，为明日${tomorrowWorkoutSummary}备好糖原` : ''}。`,
        model: 'rule-nutrition-fallback',
        live: false,
      };
    }
    if (isEvening && remKcal > 1000) {
      return {
        text: `${rideSummary}已完成。今晚账面缺口较大，大概率白天正餐或骑中补给没记全；哪怕真吃得少，晚餐也别勉强把全天缺口全吃下去撑胃。\n今晚吃一顿舒服的骑后恢复餐即可（约 ${dinnerComfortLow}–${dinnerComfortHigh} kcal）：1 碗米饭或面条（约 ${dinnerCarbG}g 碳水）+ 150g 清蒸鱼虾/鸡胸/瘦牛肉（约 ${dinnerProteinG}g 蛋白）+ 清炒绿叶菜${tomorrowWorkoutSummary ? `；明日有${tomorrowWorkoutSummary}，明早课前记得先垫 30–50g 快碳` : '，吃完早点休息排酸'}。`,
        model: 'rule-nutrition-fallback',
        live: false,
      };
    }
    if (remKcal < -150) {
      return {
        text: `${rideSummary}已完成，今日能量回填很充分（略超预算 ${Math.abs(remKcal)} kcal 刚好可用于肌糖原超量恢复，完全不必焦虑）。今晚少油少盐、多喝水早睡，明天在非训练餐稍微清爽一点就能自然平衡。`,
        model: 'rule-nutrition-fallback',
        live: false,
      };
    }
    return {
      text: `${rideSummary}已完成，接下来这顿重点做骑后糖原与肌肉修复：主食安排约 ${Math.max(45, Math.min(100, dashboard.remaining.carbG))}g 易消化碳水（1 碗米饭/杂粮面/红薯）+ 约 ${Math.max(25, Math.min(42, dashboard.remaining.proteinG))}g 低脂蛋白（150g 鱼虾/瘦肉/鸡胸）+ 一盘时蔬，少重油以免延缓胃排空。`,
      model: 'rule-nutrition-fallback',
      live: false,
    };
  }

  if (remKcal < -150) {
    return {
      text: `今天摄入已略超目标 ${Math.abs(remKcal)} kcal，单日小波动无需焦虑：接下来只喝水或清汤蔬菜，避免高油零食，明天正常按节奏吃即可稳住体重。`,
      model: 'rule-nutrition-fallback',
      live: false,
    };
  }
  if (isEvening && remKcal > 1000) {
    return {
      text: `晚间账面余量还比较多（若有未记录的白天餐食可先补录），晚餐不必强凑账面总额，按 ${dinnerComfortLow}–${dinnerComfortHigh} kcal 吃一顿清爽正餐即可：小碗杂粮饭/面 + 150g 鱼虾或瘦肉 + 两拳绿叶菜，保证睡眠轻松。`,
      model: 'rule-nutrition-fallback',
      live: false,
    };
  }
  return {
    text: `下一顿优先把蛋白质吃够（约 ${Math.max(25, Math.min(42, dashboard.remaining.proteinG))}g，如 150g 瘦牛肉/虾仁/去皮鸡腿）+ 约 ${Math.max(40, Math.min(85, dashboard.remaining.carbG))}g 干净主食碳水 + 充足蔬菜${dashboard.plannedWorkoutTitle ? `；若今天还要骑「${dashboard.plannedWorkoutTitle}」，课前 1.5–2h 留出消化时间并避免高油高纤维` : ''}。`,
    model: 'rule-nutrition-fallback',
    live: false,
  };
}

