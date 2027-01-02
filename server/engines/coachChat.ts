/**
 * Pure deterministic helpers for the Daily AI Coach conversation & 1-sentence meal auto-logger.
 * Zero HTTP / filesystem dependency so everything is cleanly unit-tested in verifyEngines.ts.
 */
import type {
  ActivityRecord,
  CoachChatMessage,
  CoachChatQuota,
  DailyNutritionDashboard,
  FoodItemEstimate,
  MealLogEntry,
  MealSlot,
  WellnessSnapshot,
  Workout,
} from '../../src/types.ts';
import {
  computeRecoveryCapacityProfile,
  type RecoveryCapacityProfile,
} from '../../src/utils/coachOpeningHook.ts';

export const FREE_DAILY_COACH_TURNS = 3;
export const HONEYMOON_TOTAL_FREE_TURNS = 8;
export const POST_HONEYMOON_DAILY_FREE_TURNS = 1;
export const PRO_DAILY_COACH_TURNS = 30;
export const MAX_COACH_CHAT_MESSAGES = 64;

export interface StoredCoachChatState {
  date: string; // YYYY-MM-DD
  turnsUsedToday: number;
  totalTurnsUsed?: number;
  messages: CoachChatMessage[];
  historyByDate?: Record<string, CoachChatMessage[]>;
}

export function countPriorDaysCoachTurns(
  chatState: StoredCoachChatState | null | undefined,
  todayYmd: string
): number {
  if (!chatState) return 0;
  const usedToday =
    chatState.date === todayYmd && Number.isFinite(chatState.turnsUsedToday)
      ? Math.max(0, Math.floor(chatState.turnsUsedToday))
      : 0;
  if (typeof chatState.totalTurnsUsed === 'number' && Number.isFinite(chatState.totalTurnsUsed)) {
    return Math.max(0, Math.floor(chatState.totalTurnsUsed) - usedToday);
  }
  let prior = 0;
  if (chatState.historyByDate) {
    for (const [d, msgs] of Object.entries(chatState.historyByDate)) {
      if (d !== todayYmd && Array.isArray(msgs)) {
        for (const m of msgs) {
          if (m && m.role === 'user') prior++;
        }
      }
    }
  }
  if (
    prior === 0 &&
    chatState.date &&
    chatState.date !== todayYmd &&
    Number.isFinite(chatState.turnsUsedToday)
  ) {
    prior = Math.max(0, Math.floor(chatState.turnsUsedToday));
  }
  return prior;
}

export function resolveCoachChatQuota(
  chatState: StoredCoachChatState | null | undefined,
  todayYmd: string,
  isPro: boolean
): CoachChatQuota {
  const used =
    chatState && chatState.date === todayYmd && Number.isFinite(chatState.turnsUsedToday)
      ? Math.max(0, Math.floor(chatState.turnsUsedToday))
      : 0;
  if (isPro) {
    return {
      used,
      limit: PRO_DAILY_COACH_TURNS,
      remaining: Math.max(0, PRO_DAILY_COACH_TURNS - used),
      isPro: true,
      date: todayYmd,
    };
  }
  const priorDaysTurns = countPriorDaysCoachTurns(chatState, todayYmd);
  const inHoneymoon = priorDaysTurns < HONEYMOON_TOTAL_FREE_TURNS;
  const limit = inHoneymoon ? FREE_DAILY_COACH_TURNS : POST_HONEYMOON_DAILY_FREE_TURNS;
  const honeymoonRemaining = Math.max(0, HONEYMOON_TOTAL_FREE_TURNS - (priorDaysTurns + used));
  return {
    used,
    limit,
    remaining: Math.max(0, limit - used),
    isPro: false,
    date: todayYmd,
    honeymoonRemaining,
  };
}

export function getActiveDayCoachMessages(
  chatState: StoredCoachChatState | null | undefined,
  todayYmd: string
): CoachChatMessage[] {
  if (!chatState) return [];
  if (chatState.date === todayYmd && Array.isArray(chatState.messages)) {
    return chatState.messages;
  }
  const archived = chatState.historyByDate?.[todayYmd];
  if (Array.isArray(archived)) {
    return archived;
  }
  return [];
}

/**
 * Infers meal slot from explicit keywords first, else local China/day hour.
 */
export function inferMealSlotFromText(text: string, localHour = 12): MealSlot {
  const s = text.trim();
  if (/早[餐饭上]|morning|breakfast|oatmeal/i.test(s)) return 'breakfast';
  if (/午[餐饭]|中午|lunch|midday/i.test(s)) return 'lunch';
  if (/晚[餐饭上]|dinner|supper|evening meal/i.test(s)) return 'dinner';
  if (/骑行中|途中|补给瓶|能量胶|补水|during ride|on-bike|on the bike|\bgels?\b/i.test(s)) {
    return 'ride_fuel';
  }
  if (/练后|骑完|加餐|夜宵|零食|下午茶|post[- ]?ride|recovery shake|snack/i.test(s)) {
    return 'snack';
  }
  if (localHour < 10) return 'breakfast';
  if (localHour < 14) return 'lunch';
  if (localHour < 17) return 'snack';
  if (localHour < 21) return 'dinner';
  return 'snack';
}

const QUESTION_ONLY_MEAL_RE =
  /吃什么|吃啥|怎么吃|怎么补|补多少|热量缺口.*吗|应该吃|推荐.*餐|what should i eat|what to eat|how should i fuel|how many carbs|how much (?:protein|carbs|kcal|calories)/i;

const MEAL_ACTION_ZH_RE =
  /(?:刚刚?|刚才|今天|早上|中午|晚上|早餐|早饭|午餐|午饭|晚餐|晚饭|练后|骑完|加餐|夜宵|下午)?\s*(?:吃了|吃过|吃了个|吃了一|喝了|喝过|干了|炫了|来了一|吃了点|塞了|吞了|补充了|补了)/;

const MEAL_PREFIX_RE =
  /^(?:早餐|早饭|午餐|午饭|晚餐|晚饭|练后|骑完|加餐|夜宵|补给|breakfast|lunch|dinner|post[- ]?ride|snack|fuel(?:ing)?)\s*[:：\-]/i;

const MEAL_ACTION_EN_RE =
  /\b(?:i\s+)?(?:just\s+)?(?:ate|had|drank|finished|grabbed|logged|took)\b|\b(?:post[- ]?ride|breakfast|lunch|dinner|snack)\s*[:\-]/i;

const FOOD_KEYWORD_ZH_RE =
  /牛肉面|拉面|米饭|炒饭|盖饭|面条|挂面|米粉|河粉|米线|馄饨|饺子|包子|馒头|油条|豆浆|吐司|面包|贝果|三明治|汉堡|鸡蛋|水煮蛋|卤蛋|煎蛋|茶叶蛋|鸡胸|牛肉|牛排|猪肉|猪排|鸡腿|鸭|鱼|三文鱼|虾|豆腐|沙拉|西兰花|青菜|蔬菜|燕麦|红薯|紫薯|玉米|土豆|南瓜|香蕉|苹果|蓝莓|草莓|橙子|葡萄|牛奶|酸奶|豆奶|拿铁|美式|咖啡|奶茶|蛋白粉|能量胶|能量棒|运动饮料|宝矿力|佳得乐|电解质|坚果|花生|杏仁|火锅|烤肉|麻辣烫|轻食|寿司|饭团|粥|皮蛋|瘦肉|鸡肉|外卖|盖浇|饼干|曲奇|苏打饼|威化|蛋糕|巧克力|零食/;

const FOOD_KEYWORD_EN_RE =
  /\b(?:eggs?|toast|bread|bagel|muffin|croissant|latte|coffee|americano|cappuccino|milk|yogurt|smoothie|shake|whey|protein|banana|apple|berries|oatmeal|oats|porridge|rice|pasta|spaghetti|noodles?|ramen|pho|burrito|taco|wrap|sandwich|burger|pizza|salad|chicken|beef|steak|salmon|tuna|fish|shrimp|tofu|pork|turkey|avocado|potato|sweet potato|broccoli|veggies?|vegetables?|gel|gatorade|skrach|maurten|electrolyte|sports?\s*drink|energy\s*bar|nuts?|almonds?|peanut\s*butter)\b/i;

/**
 * Deterministic detector for whether a user's message describes food they actually ate/drank.
 * Strictly excludes pure advice questions like "晚上吃什么？" or "what should I eat?".
 */
export function detectMealLogIntent(rawText: string): boolean {
  const s = rawText.trim();
  if (!s || s.length < 2) return false;
  // Pure coaching requests never trigger meal logging
  if (/(?:复盘|分析).*(?:骑行|表现|掉功)|推荐.*(?:课表|恢复课|训练)|调整.*计划/.test(s) && !MEAL_ACTION_ZH_RE.test(s)) {
    return false;
  }
  const hasFood = FOOD_KEYWORD_ZH_RE.test(s) || FOOD_KEYWORD_EN_RE.test(s);
  const hasMealPrefix = MEAL_PREFIX_RE.test(s);
  const hasAction = MEAL_ACTION_ZH_RE.test(s) || MEAL_ACTION_EN_RE.test(s);
  const looksLikeQuestionOnly =
    QUESTION_ONLY_MEAL_RE.test(s) && !hasAction && !hasMealPrefix;

  if (looksLikeQuestionOnly) return false;
  if (hasMealPrefix && hasFood) return true;
  if (hasAction && hasFood) return true;
  // Short comma-separated meal list like "牛肉面, 卤蛋, 冰美式" or "2 eggs, toast, banana"
  if (hasFood && /[,，、+＋]/.test(s) && !/[?？]$/.test(s)) return true;
  return false;
}

export interface ReferencedMealResolution {
  matched: boolean;
  referencedLabel: 'lunch' | 'breakfast' | 'dinner' | 'yesterday' | null;
  referencedMeal: MealLogEntry | null;
  extraText: string;
}

const SAME_AS_LUNCH_RE =
  /(?:和|跟|同|按|吃(?:了|的)?(?:和|跟)?|也吃(?:了)?)(?:中午|午饭|午餐)(?:一样|同样|同款|那顿|那份)|(?:中午|午饭|午餐)(?:一样|同样|同款)(?:的)?(?:饭|餐|东西)?|\bsame\s+as\s+lunch\b/i;
const SAME_AS_BREAKFAST_RE =
  /(?:和|跟|同|按|吃(?:了|的)?(?:和|跟)?|也吃(?:了)?)(?:早上|早饭|早餐)(?:一样|同样|同款|那顿|那份)|(?:早上|早饭|早餐)(?:一样|同样|同款)(?:的)?(?:饭|餐|东西)?|\bsame\s+as\s+breakfast\b/i;
const SAME_AS_YESTERDAY_RE =
  /(?:和|跟|同|按|吃(?:了|的)?(?:和|跟)?|也吃(?:了)?)(?:昨天|昨晚)(?:晚上|晚饭|晚餐|中午|午饭|午餐|早饭|早餐)?(?:一样|同样|同款|那顿|那份)|\bsame\s+as\s+yesterday(?:'s\s+(?:dinner|lunch|breakfast))?\b/i;

/**
 * Resolves relative meal references like "晚上也吃了中午同样的饭 外加20g饼干" or "same as lunch plus 20g cookies"
 * against today's / yesterday's persisted meal logs so calories are accurately cloned instead of dropped.
 */
export function resolveMealReferenceFromLogs(params: {
  userMessage: string;
  todayMeals: MealLogEntry[];
  yesterdayMeals?: MealLogEntry[];
}): ReferencedMealResolution {
  const s = String(params.userMessage || '').trim();
  if (!s) return { matched: false, referencedLabel: null, referencedMeal: null, extraText: '' };

  let referencedLabel: ReferencedMealResolution['referencedLabel'] = null;
  let referencedMeal: MealLogEntry | null = null;
  const todayMeals = Array.isArray(params.todayMeals) ? params.todayMeals : [];
  const yesterdayMeals = Array.isArray(params.yesterdayMeals) ? params.yesterdayMeals : [];

  if (SAME_AS_LUNCH_RE.test(s)) {
    referencedLabel = 'lunch';
    referencedMeal =
      todayMeals.find((m) => m.slot === 'lunch' && m.totalKcal > 0) ||
      todayMeals.find((m) => m.slot !== 'dinner' && m.totalKcal >= 200) ||
      null;
  } else if (SAME_AS_BREAKFAST_RE.test(s)) {
    referencedLabel = 'breakfast';
    referencedMeal = todayMeals.find((m) => m.slot === 'breakfast' && m.totalKcal > 0) || null;
  } else if (SAME_AS_YESTERDAY_RE.test(s)) {
    referencedLabel = 'yesterday';
    const wantSlot: MealSlot | null = /晚[餐饭上]|dinner/i.test(s)
      ? 'dinner'
      : /午[餐饭]|中午|lunch/i.test(s)
        ? 'lunch'
        : /早[餐饭上]|breakfast/i.test(s)
          ? 'breakfast'
          : null;
    referencedMeal =
      (wantSlot ? yesterdayMeals.find((m) => m.slot === wantSlot && m.totalKcal > 0) : null) ||
      yesterdayMeals.find((m) => m.totalKcal > 0) ||
      null;
  } else {
    return { matched: false, referencedLabel: null, referencedMeal: null, extraText: '' };
  }

  // Extract explicit extra food appended after the reference (e.g. "外加20g饼干", "另外吃了1根香蕉", "plus 20g cookies")
  let extraText = '';
  const extraMatch = s.match(
    /(?:外加|另加|另外(?:加了?|吃了?|喝了?)?|还(?:吃了?|喝了?|加了?)|再(?:加了?|吃了?|喝了?)|多(?:吃了?|喝了?)|顺便(?:吃了?|喝了?)|[+＋]|(?:,\s*|\s+)(?:plus|with|and\s+(?:also\s+)?(?:ate|had)?))\s*(.+)$/i
  );
  if (extraMatch?.[1]) {
    extraText = extraMatch[1].replace(/[。！!？?]+$/, '').trim();
  }

  return {
    matched: true,
    referencedLabel,
    referencedMeal,
    extraText,
  };
}

/**
 * Detects when the rider explicitly states an ADDITIONAL / SECOND portion
 * (e.g. "我又吃了一个红薯", "再加一个鸡蛋", "another sweet potato") — must NEVER be blocked as duplicate.
 */
export function isExplicitAdditiveIntake(userMessage: string): boolean {
  const s = String(userMessage || '').trim();
  if (!s) return false;
  return /(?:又|再|多|另外?|外加|追加|补)\s*(?:吃|喝|来|加|补|记)|第\s*[二三四234]\s*(?:个|份|碗|杯|根|顿|块|片)|加餐|another\b|one\s+more\b|a\s+second\b|second\s+helping\b|extra\b|additional\b|had\s+more\b|ate\s+more\b/i.test(
    s
  );
}

/**
 * Detects when the coach reply explicitly states an item was ALREADY logged and does not need
 * to be logged again ("不用重复记", "不要重复记", "刚才已经记过了", "already logged").
 * Enforces strict speech-action consistency: if the reply refuses duplicate logging, the server
 * MUST NOT insert a duplicate entry or attach a green "Logged" receipt badge!
 */
export function detectDuplicateActionRefusal(replyText: string): boolean {
  const s = String(replyText || '').trim();
  if (!s) return false;
  return /(?:不用|无需|不必|不要|别|不)\s*(?:再|重复)\s*(?:记|记录|入账|算|添加|打卡)|(?:刚才|之前|前面|早些时候)\s*(?:已经|已)\s*(?:帮你?|为你?)?(?:记|记录|入账|算过|记上|记好|记到)|(?:已经|已)\s*(?:记过|记录过|入账过)|already\s+(?:logged|recorded|counted|in\s+your\s+(?:breakfast|lunch|dinner|snack|meal|today['’]?s)?\s*log)|no\s+need\s+to\s+(?:log|record)\s+(?:it\s+)?(?:again|twice)|don['’]?t\s+need\s+to\s+(?:log|record)\s+(?:it\s+)?(?:again|twice)|won['’]?t\s+(?:log|record|count)\s+(?:it\s+)?twice|skipping\s+duplicate/i.test(
    s
  );
}

function normalizeFoodDedupToken(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/[\s,，。！!？?、；;：:·()（）【】[\]"'“”‘’~～]+/g, '')
    .replace(/^(?:今天|刚刚?|刚才)?(?:早上|早餐|早饭|上午|中午|午餐|午饭|下午|晚上|晚餐|晚饭|夜宵|练后|骑完|加餐)/, '')
    .replace(/^(?:我)?(?:吃了|喝了|炫了|干了|摄入了|补充了|来了一?[个份碗杯根块片盘勺]?|吃|喝)/, '')
    .replace(/^(?:一|1|一个|一份|一碗|一杯|一根|一块|一片|1个|1份|1碗|1杯|1根)/, '')
    .replace(/^(?:水煮|清蒸|蒸|煮|烤|煎|炒)/, '')
    .trim();
}

/**
 * Determines whether a candidate meal auto-log should be suppressed because it is a duplicate retry
 * or because the coach reply explicitly refused duplicate logging ("已经记好了，不用重复记").
 */
export function shouldSkipDuplicateMealLog(params: {
  userMessage: string;
  replyText: string;
  mealSlot: MealSlot;
  rawFoodText: string;
  candidateItems: FoodItemEstimate[];
  existingDayMeals: MealLogEntry[];
  recentChatMessages?: CoachChatMessage[];
  nowMs?: number;
}): boolean {
  const {
    userMessage,
    replyText,
    mealSlot,
    rawFoodText,
    candidateItems,
    existingDayMeals,
    recentChatMessages = [],
    nowMs = Date.now(),
  } = params;

  // Never block when rider explicitly says they ate ANOTHER / MORE
  if (isExplicitAdditiveIntake(userMessage)) {
    return false;
  }

  // Rule 1 (Speech-Action Consistency): If coach reply explicitly says "不用重复记 / 不要重复记 / 已经记过了",
  // NEVER write a meal entry even if the LLM accidentally populated `mealLog`!
  if (detectDuplicateActionRefusal(replyText)) {
    return true;
  }

  const curRawKey = normalizeFoodDedupToken(rawFoodText || userMessage);
  const curItemsKey = candidateItems
    .map((it) => normalizeFoodDedupToken(it.name))
    .filter(Boolean)
    .sort()
    .join('+');

  // Rule 2: Same-slot recent retry within 10 minutes (catches mobile retry where LLM parsed "红薯" vs "蒸红薯")
  for (const prevMeal of existingDayMeals || []) {
    if (!prevMeal || prevMeal.slot !== mealSlot) continue;
    const prevCreatedMs = Date.parse(prevMeal.createdAt || '') || 0;
    const ageMs = nowMs - prevCreatedMs;
    const prevRawKey = normalizeFoodDedupToken(prevMeal.rawText || '');
    const prevItemsKey = (prevMeal.items || [])
      .map((it) => normalizeFoodDedupToken(it.name))
      .filter(Boolean)
      .sort()
      .join('+');

    const sameFoodToken =
      (Boolean(curRawKey) && Boolean(prevRawKey) && curRawKey === prevRawKey) ||
      (Boolean(curItemsKey) && Boolean(prevItemsKey) && curItemsKey === prevItemsKey);

    if (sameFoodToken && ageMs >= 0 && ageMs <= 10 * 60_000) {
      return true;
    }
  }

  // Rule 3: Exact same user message already logged an un-undone meal in the same slot earlier today
  const normUserMsg = String(userMessage || '').replace(/\s+/g, '').toLowerCase();
  if (normUserMsg.length >= 3 && existingDayMeals.some((m) => m && m.slot === mealSlot)) {
    for (let i = 0; i < recentChatMessages.length - 1; i++) {
      const uMsg = recentChatMessages[i];
      const aMsg = recentChatMessages[i + 1];
      if (
        uMsg?.role === 'user' &&
        String(uMsg.content || '').replace(/\s+/g, '').toLowerCase() === normUserMsg &&
        aMsg?.role === 'assistant' &&
        aMsg.loggedMeal &&
        !aMsg.loggedMeal.undone &&
        aMsg.loggedMeal.slot === mealSlot &&
        existingDayMeals.some((m) => m.id === aMsg.loggedMeal?.mealId)
      ) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Detects when an LLM reply falsely claims a meal has been logged while returning empty/null `mealLog`.
 */
export function detectFalseMealLogClaim(replyText: string): boolean {
  const s = String(replyText || '').trim();
  if (!s) return false;
  if (detectDuplicateActionRefusal(s)) {
    return false;
  }
  return /(?:已(?:帮你?|为你?|经)?(?:按.{0,10})?(?:记录|记入|记上|记好|记到|补记)|(?:logged|recorded)\s+(?:your\s+)?(?:breakfast|lunch|dinner|meal|snack|it))/i.test(
    s
  );
}

/**
 * Finds the most recent un-undone logged meal in the last `maxLookbackMessages` of today's chat
 * that still exists in `dayMeals` (so a follow-up correction like "win黑胶是45g碳水的" can amend it in-place).
 */
export function findRecentAmendableMealFromHistory(
  history: CoachChatMessage[],
  dayMeals: MealLogEntry[],
  maxLookbackMessages = 4
): { message: CoachChatMessage; meal: MealLogEntry } | null {
  if (!Array.isArray(history) || history.length === 0 || !Array.isArray(dayMeals) || dayMeals.length === 0) {
    return null;
  }
  const recentSlice = history.slice(-Math.max(1, maxLookbackMessages));
  for (let i = recentSlice.length - 1; i >= 0; i--) {
    const m = recentSlice[i];
    if (m?.role !== 'assistant' || !m.loggedMeal || m.loggedMeal.undone) continue;
    const matched = dayMeals.find((entry) => entry && entry.id === m.loggedMeal?.mealId);
    if (matched) {
      return { message: m, meal: matched };
    }
  }
  return null;
}

export interface ExtractedReplyMealTotals {
  kcal: number | null;
  carbG: number | null;
  proteinG: number | null;
  fatG: number | null;
}

export interface MealAmendmentDetection {
  isCorrectionMessage: boolean;
  referencesTargetItem: boolean;
  extractedReplyTotals: ExtractedReplyMealTotals | null;
}

function normalizeMealItemMatchStr(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/[\s,，。！!？?、；;：:·()（）【】[\]"'“”‘’~～\-_/]+/g, '');
}

function mealItemMatchesText(itemName: string, userMessage: string): boolean {
  const normItem = normalizeMealItemMatchStr(itemName);
  const normMsg = normalizeMealItemMatchStr(userMessage);
  if (!normItem || !normMsg) return false;
  if (normMsg.includes(normItem) || normItem.includes(normMsg)) return true;
  // Extract meaningful tokens (ASCII brand words >=2 chars or CJK substrings >=2 chars)
  const asciiTokens = normItem.match(/[a-z0-9]{2,}/g) || [];
  if (asciiTokens.some((tok) => normMsg.includes(tok))) return true;
  const cjk = normItem.replace(/[^一-龥]/g, '');
  if (cjk.length >= 2) {
    for (let i = 0; i <= cjk.length - 2; i++) {
      const bi = cjk.slice(i, i + 2);
      if (normMsg.includes(bi)) return true;
    }
  }
  return false;
}

/**
 * Extracts revised meal totals (kcal / carbG / proteinG / fatG) stated in a coach reply
 * such as "按每根约 180 kcal 修正：这顿合计约 1010 kcal、碳水 165g".
 */
export function extractRevisedMealTotalsFromReply(
  replyText: string,
  prevMeal?: Pick<MealLogEntry, 'totalKcal' | 'carbG' | 'proteinG' | 'fatG'> | null
): ExtractedReplyMealTotals | null {
  const s = String(replyText || '').trim();
  if (!s) return null;

  // Prefer the sentence/clause carrying correction or total cues ("修正/更新/调整/重算/合计/总共/共/revised/total")
  const totalKcalMatches = Array.from(
    s.matchAll(
      /(?:修正(?:后|为)?|更正(?:后|为)?|调整(?:后|为)?|更新(?:后|为)?|重算(?:后|为)?|这顿|本顿|整顿|合计|总计|总共|一共|共|revised|updated|total)[^\n。！？!?;；]{0,24}?(?:约|大概|大约|在|为|~|≈)?\s*(\d{2,4})\s*(?:kcal|千卡|大卡|cal\b)/gi
    )
  );
  let kcal: number | null = null;
  let totalClauseStart = 0;
  if (totalKcalMatches.length > 0) {
    const last = totalKcalMatches[totalKcalMatches.length - 1];
    const parsed = Number(last[1]);
    if (Number.isFinite(parsed) && parsed >= 30 && parsed <= 4500) {
      kcal = Math.round(parsed);
      totalClauseStart = Math.max(0, (last.index ?? 0) - 8);
    }
  }
  if (kcal === null) return null;

  // Scan macros preferentially from the clause where the revised total was stated (so we don't pick up per-unit "每根 45g 碳水")
  const macroScope = s.slice(totalClauseStart);
  const pickMacro = (re: RegExp): number | null => {
    const m = macroScope.match(re);
    if (!m) return null;
    const v = Number(m[1]);
    return Number.isFinite(v) && v >= 0 && v <= 600 ? Math.round(v) : null;
  };

  const carbG = pickMacro(/(?:碳水(?:化合物)?|碳|carbs?)\s*(?:约|大概|大约|为|合计|共|~|≈)?\s*(\d{1,3})\s*(?:g|克)/i);
  const proteinG = pickMacro(/(?:蛋白(?:质)?|protein)\s*(?:约|大概|大约|为|合计|共|~|≈)?\s*(\d{1,3})\s*(?:g|克)/i);
  const fatG = pickMacro(/(?:脂肪|fat)\s*(?:约|大概|大约|为|合计|共|~|≈)?\s*(\d{1,3})\s*(?:g|克)/i);

  if (
    prevMeal &&
    kcal === prevMeal.totalKcal &&
    (carbG === null || carbG === prevMeal.carbG) &&
    (proteinG === null || proteinG === prevMeal.proteinG) &&
    (fatG === null || fatG === prevMeal.fatG)
  ) {
    return null;
  }

  return { kcal, carbG, proteinG, fatG };
}

/**
 * Deterministic detector for follow-up meal specification/weight/carb/portion corrections
 * right after a meal was logged (e.g. "win黑胶是45g碳水的", "米饭只吃了半碗不是300g", "那个烤肠是150g的").
 */
export function detectMealAmendmentFallback(params: {
  userMessage: string;
  replyText?: string;
  targetMeal: MealLogEntry;
}): MealAmendmentDetection {
  const s = String(params.userMessage || '').trim();
  const targetMeal = params.targetMeal;
  if (!s || !targetMeal) {
    return { isCorrectionMessage: false, referencesTargetItem: false, extractedReplyTotals: null };
  }

  const referencesTargetItem =
    (targetMeal.items || []).some((it) => mealItemMatchesText(it.name, s)) ||
    mealItemMatchesText(targetMeal.rawText || '', s);

  const hasExplicitCorrectionCue =
    /(?:其实是?|实际是?|不是.{1,14}是|算错了?|算少了?|算多了?|记错了?|记少了?|记多了?|修正|更正|改成|改为|改一下|只吃了?|没吃完|少吃了?|每(?:根|袋|包|条|份|瓶|勺|个|颗|片|碗|杯).{0,10}\d|actually\s+(?:it['’]?s|was|had|is)|each\s+(?:gel|pack|bar|scoop|serving)\s+(?:is|has)\s+\d+|only\s+ate\s+half|not\s+\d+\s*g|change\s+(?:it\s+)?to|should\s+be\s+\d+)/i.test(
      s
    );

  // Short declarative spec like "win黑胶是45g碳水的" / "烤肠是150g的" / "面是二两的"
  const hasSpecDeclCue =
    s.length <= 60 &&
    /(?:是|为|有|含|标称|包装写)\s*(?:每(?:根|袋|包|条|份|个|碗))?\s*\d+(?:\.\d+)?\s*(?:g|克|ml|毫升|kcal|千卡|大卡|卡|两|斤|碗|根|份|个)/i.test(
      s
    );

  const isPureAdditiveNewIntake =
    isExplicitAdditiveIntake(s) && !hasExplicitCorrectionCue && !referencesTargetItem;

  const isNonNutritionTopic =
    /(?:FTP|心率|课表|明天.{0,6}骑|日历|训练计划|睡眠|HRV)/i.test(s) &&
    !referencesTargetItem &&
    !/(?:碳水|蛋白|脂肪|热量|大卡|kcal|克|g\b)/i.test(s);

  const isCorrectionMessage = Boolean(
    !isPureAdditiveNewIntake &&
      !isNonNutritionTopic &&
      (hasExplicitCorrectionCue || hasSpecDeclCue)
  );

  const extractedReplyTotals = params.replyText
    ? extractRevisedMealTotalsFromReply(params.replyText, targetMeal)
    : null;

  return {
    isCorrectionMessage,
    referencesTargetItem,
    extractedReplyTotals,
  };
}

/**
 * Merges LLM-provided amended items with the previous meal's items so that if the LLM only emitted
 * the single corrected item (e.g. only `win黑胶`) without repeating unchanged items (e.g. `三两猪肝面`),
 * unchanged items are preserved unless the user explicitly said they didn't eat / removed them.
 */
export function mergeAmendedMealItems(
  prevItems: FoodItemEstimate[],
  incomingItems: FoodItemEstimate[],
  userMessage: string
): FoodItemEstimate[] {
  if (!Array.isArray(incomingItems) || incomingItems.length === 0) return prevItems || [];
  if (!Array.isArray(prevItems) || prevItems.length === 0) return incomingItems;

  const userExplicitlyRemoved =
    /没吃|去掉|删掉|取消|不要|没喝|其实没|didn['’]?t\s+eat|remove\b|skip(?:ped)?\b/i.test(
      userMessage
    );
  if (userExplicitlyRemoved || incomingItems.length >= prevItems.length) {
    return incomingItems;
  }

  // Check if incomingItems is a subset updating specific existing items
  const matchedPrevIndices = new Set<number>();
  let allIncomingMatchedPrev = true;
  for (const inc of incomingItems) {
    const idx = prevItems.findIndex(
      (p, i) => !matchedPrevIndices.has(i) && mealItemMatchesText(p.name, inc.name)
    );
    if (idx >= 0) {
      matchedPrevIndices.add(idx);
    } else {
      allIncomingMatchedPrev = false;
    }
  }

  if (!allIncomingMatchedPrev) {
    return incomingItems;
  }

  const out: FoodItemEstimate[] = [];
  let incomingCursor = 0;
  for (let i = 0; i < prevItems.length; i++) {
    if (matchedPrevIndices.has(i)) {
      const replacement =
        incomingItems.find((inc) => mealItemMatchesText(prevItems[i].name, inc.name)) ||
        incomingItems[incomingCursor++];
      out.push(replacement);
    } else {
      out.push({ ...prevItems[i] });
    }
  }
  return out;
}

/**
 * Reconciles an existing meal's items with revised totals stated in the coach's reply
 * (e.g. "修正：这顿合计约 1010 kcal、碳水 165g") so the persisted nutrition ledger stays
 * 100% arithmetically consistent with what the coach just told the rider.
 */
export function reconcileAmendedMealWithReplyTotals(params: {
  targetMeal: MealLogEntry;
  userMessage: string;
  extractedTotals: ExtractedReplyMealTotals;
}): FoodItemEstimate[] | null {
  const { targetMeal, userMessage, extractedTotals } = params;
  if (extractedTotals.kcal === null || extractedTotals.kcal <= 0) return null;

  const baseItems: FoodItemEstimate[] =
    Array.isArray(targetMeal.items) && targetMeal.items.length > 0
      ? targetMeal.items.map((it) => ({ ...it }))
      : [
          {
            name: String(targetMeal.rawText || '餐食').slice(0, 28),
            portion: '1份',
            kcal: targetMeal.totalKcal,
            carbG: targetMeal.carbG,
            proteinG: targetMeal.proteinG,
            fatG: targetMeal.fatG,
            source: 'ai',
          },
        ];

  const prevKcal = baseItems.reduce((s, i) => s + (i.kcal || 0), 0);
  const prevCarb = baseItems.reduce((s, i) => s + (i.carbG || 0), 0);
  const prevProtein = baseItems.reduce((s, i) => s + (i.proteinG || 0), 0);
  const prevFat = baseItems.reduce((s, i) => s + (i.fatG || 0), 0);

  const deltaKcal = extractedTotals.kcal - prevKcal;
  const deltaCarb = extractedTotals.carbG !== null ? extractedTotals.carbG - prevCarb : 0;
  const deltaProtein =
    extractedTotals.proteinG !== null ? extractedTotals.proteinG - prevProtein : 0;
  const deltaFat = extractedTotals.fatG !== null ? extractedTotals.fatG - prevFat : 0;

  let targetIdx = baseItems.findIndex((it) => mealItemMatchesText(it.name, userMessage));
  if (targetIdx < 0 && baseItems.length === 1) {
    targetIdx = 0;
  }

  if (targetIdx >= 0) {
    const t = baseItems[targetIdx];
    const nextKcal = Math.max(0, t.kcal + deltaKcal);
    const nextCarb = Math.max(0, t.carbG + deltaCarb);
    const nextProtein = Math.max(0, t.proteinG + deltaProtein);
    const nextFat = Math.max(0, t.fatG + deltaFat);
    // Only apply to single item if it can absorb the delta cleanly without going negative
    if (
      t.kcal + deltaKcal >= 0 &&
      t.carbG + deltaCarb >= 0 &&
      t.proteinG + deltaProtein >= 0 &&
      t.fatG + deltaFat >= 0
    ) {
      baseItems[targetIdx] = {
        ...t,
        kcal: Math.round(nextKcal),
        carbG: Math.round(nextCarb),
        proteinG: Math.round(nextProtein),
        fatG: Math.round(nextFat),
      };
      return baseItems;
    }
  }

  // Fallback: scale items proportionally to match the new total kcal / macros
  const ratio = prevKcal > 0 ? extractedTotals.kcal / prevKcal : 1;
  const scaled = baseItems.map((it) => ({
    ...it,
    kcal: Math.max(0, Math.round(it.kcal * ratio)),
    carbG:
      extractedTotals.carbG !== null && prevCarb > 0
        ? Math.max(0, Math.round((it.carbG / prevCarb) * extractedTotals.carbG))
        : Math.max(0, Math.round(it.carbG * ratio)),
    proteinG:
      extractedTotals.proteinG !== null && prevProtein > 0
        ? Math.max(0, Math.round((it.proteinG / prevProtein) * extractedTotals.proteinG))
        : it.proteinG,
    fatG:
      extractedTotals.fatG !== null && prevFat > 0
        ? Math.max(0, Math.round((it.fatG / prevFat) * extractedTotals.fatG))
        : it.fatG,
  }));
  // Fix rounding remainder on the largest item so totals match exactly
  const diffKcal = extractedTotals.kcal - scaled.reduce((s, i) => s + i.kcal, 0);
  if (scaled.length > 0 && diffKcal !== 0) {
    scaled[0].kcal = Math.max(0, scaled[0].kcal + diffKcal);
  }
  if (extractedTotals.carbG !== null && scaled.length > 0) {
    const diffCarb = extractedTotals.carbG - scaled.reduce((s, i) => s + i.carbG, 0);
    if (diffCarb !== 0) scaled[0].carbG = Math.max(0, scaled[0].carbG + diffCarb);
  }
  return scaled;
}

/**
 * Extracts at most ONE clean emoji grapheme for Feishu-style coach message reactions,
 * rejecting any plain letters, digits, CJK characters, or multi-emoji strings.
 */
export function sanitizeCoachReactionEmoji(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 16) return null;

  const SegmenterCtor = (Intl as unknown as { Segmenter?: typeof Intl.Segmenter }).Segmenter;
  const graphemes: string[] = SegmenterCtor
    ? Array.from(new SegmenterCtor('zh', { granularity: 'grapheme' }).segment(trimmed), (s) => s.segment)
    : Array.from(trimmed);

  for (const g of graphemes) {
    const clean = g.trim();
    if (!clean) continue;
    // Must contain an Extended_Pictographic codepoint and zero ASCII/CJK letters or digits
    if (
      /\p{Extended_Pictographic}/u.test(clean) &&
      !/[A-Za-z0-9\u4e00-\u9fa5]/.test(clean) &&
      clean.length <= 12
    ) {
      return clean;
    }
  }
  return null;
}

/**
 * Tasteful deterministic fallback for Feishu-style coach emoji reactions when LLM is offline
 * or omitted `userReaction` on an unmistakable emotional / logging turn.
 */
const COMMON_CN_SURNAMES = new Set(
  Array.from(
    '王李张刘陈杨黄赵吴周徐孙马朱胡郭何高林罗郑梁谢宋唐许韩冯邓曹彭曾肖田董袁潘于蒋蔡余杜叶程苏魏吕丁任沈姚卢姜崔钟谭陆汪范金石廖贾夏韦付方白邹孟熊秦邱江尹薛闫段雷侯龙史陶黎贺顾毛郝龚邵万钱严覃武戴莫孔向汤'
  )
);
const CN_HANDLE_SUFFIXES = new Set(
  Array.from('者侠客王神仙哥姐弟妹叔爷仔迷控狂狗猫兔熊猪鱼鸟龙虎狼派党团队人生师匠号君酱总')
);

/**
 * Derives a warm, natural short call-name (nickname / given name) instead of stiff full names:
 * - Strips generic placeholders ("骑行者") and parenthetical tags ("（减肥版）")
 * - "实心 兜兜（减肥版）" / "实心兜兜" -> "兜兜"
 * - "陈方波" -> "方波" (3-char Chinese full name -> 2-char given name)
 * - "春阳 刘" -> "春阳", "david qin" -> "David", "阿才才66" -> "阿才才", "lemon97722" -> "Lemon"
 */
export function formatCoachCallName(
  rawNickname?: string | null,
  fallbackName?: string | null
): string | null {
  const isGeneric = (s: string) =>
    !s || /^(?:骑行者|Intervals\s*骑友|Strava\s*骑友|Rider|Athlete|骑友\d*)$/i.test(s);
  const pick = (candidate?: string | null): string => {
    let clean = String(candidate || '').trim();
    if (isGeneric(clean)) return '';
    clean = clean
      .replace(/[（(][^）)]*[）)]/g, '')
      .replace(/[【\[][^】\]]*[】\]]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (isGeneric(clean) || clean.includes('@') || /^\d+$/.test(clean)) return '';

    // Strip trailing 2+ digits on handles ("阿才才66" -> "阿才才", "lemon97722" -> "lemon")
    const strippedDigits = clean.replace(/^([A-Za-z\u4e00-\u9fa5]{2,})\d{2,}$/, '$1');
    if (strippedDigits) clean = strippedDigits;

    // Multi-word Latin ("david qin" -> "David")
    if (/^[A-Za-z][A-Za-z0-9_-]*\s+[A-Za-z]/.test(clean)) {
      const first = clean.split(' ')[0];
      return first === first.toLowerCase() ? first[0].toUpperCase() + first.slice(1) : first;
    }

    // Space-separated CJK tokens
    const parts = clean.split(' ');
    if (parts.length >= 2) {
      const first = parts[0];
      const last = parts[parts.length - 1];
      // "春阳 刘" (given name + 1-char surname) -> "春阳"
      if (parts.length === 2 && first.length >= 2 && last.length === 1 && /[\u4e00-\u9fa5]/.test(first)) {
        return first;
      }
      // "实心 兜兜" / "破风 小王" -> affectionate core nickname ("兜兜" / "小王")
      if (/^[\u4e00-\u9fa5]{2,3}$/.test(last)) {
        return last;
      }
    }

    // Single-token pure Chinese name / handle
    if (/^[\u4e00-\u9fa5]+$/.test(clean)) {
      const len = clean.length;
      // Reduplicated affectionate ending ("实心兜兜" -> "兜兜")
      if (len >= 3 && clean[len - 2] === clean[len - 1] && !/^[阿小老大]/.test(clean)) {
        return clean.slice(-2);
      }
      // 4-char compound Chinese surname + 2-char given name ("欧阳明轩" -> "明轩")
      if (
        len === 4 &&
        /^(?:欧阳|上官|司马|东方|诸葛|皇甫|公孙|慕容|长孙|宇文|司徒|司空|令狐|轩辕|夏侯|尉迟)/.test(clean)
      ) {
        return clean.slice(2);
      }
      // 3-char standard Chinese full name ("陈方波" -> "方波"), preserving "阿才才"/"小石头"/"破风者"
      if (
        len === 3 &&
        !/^[阿小老大]/.test(clean[0]) &&
        COMMON_CN_SURNAMES.has(clean[0]) &&
        !CN_HANDLE_SUFFIXES.has(clean[2])
      ) {
        return clean.slice(1);
      }
      return clean.slice(0, 10);
    }

    // All-lowercase single Latin word ("lemon" -> "Lemon", "qingsong" -> "Qingsong")
    if (/^[a-z]{2,16}$/.test(clean)) {
      return clean[0].toUpperCase() + clean.slice(1);
    }

    return clean.slice(0, 14);
  };
  return pick(rawNickname) || pick(fallbackName) || null;
}

export function inferDeterministicCoachReaction(params: {
  userMessage: string;
  hasLoggedMeal?: boolean;
  hasLoggedStrength?: boolean;
  hasLoggedMicro?: boolean;
  hasScheduledCalendar?: boolean;
  isDuplicateRetry?: boolean;
}): string | null {
  const {
    userMessage,
    hasLoggedMeal = false,
    hasLoggedStrength = false,
    hasLoggedMicro = false,
    hasScheduledCalendar = false,
    isDuplicateRetry = false,
  } = params;
  if (isDuplicateRetry) return null;
  const s = String(userMessage || '').trim();
  if (!s) return null;

  // 0. Warm greetings & gratitude (human touch, never corporate salute)
  if (/^(?:早|早安|早上好|morning|good\s*morning)[呀啊哈啦呢~～。！!\s]*(?:教练|私教|coach)?[呀啊哈啦~～。！!\s]*$/i.test(s)) {
    return '☀️';
  }
  if (/^(?:你好|您好|嗨|哈喽|在吗|下午好|晚上好|hi|hello|hey|good\s*(?:afternoon|evening))[呀啊哈啦~～。！!\s]*(?:教练|私教|coach)?[呀啊哈啦~～。！!\s]*$/i.test(s)) {
    return '👋';
  }
  if (/^(?:晚安|睡了|先睡了|good\s*night)[呀啊哈啦~～。！!\s]*(?:教练|私教|coach)?[呀啊哈啦~～。！!\s]*$/i.test(s)) {
    return '🌙';
  }
  if (/^(?:谢谢|多谢|感谢|辛苦了?|thanks?|thank\s*you)[呀啊哈啦~～。！!\s]*(?:教练|私教|coach)?[呀啊哈啦~～。！!\s]*$/i.test(s)) {
    return '😊';
  }

  // 1. Empathy / fatigue / soreness / poor sleep / overtime / injury
  if (
    /太累|好累|累死|骑不动|骑崩|(?<!没|没有|零|不|未)掉瓦|没睡好|失眠|加班|没时间|腿酸|酸痛|膝盖|不舒服|生理期|感冒|发烧|不想骑|偷懒|exhaust|tired|sore|cramp|hurt|overtime|poor sleep|bonk/i.test(
      s
    )
  ) {
    return '🫂';
  }

  // 2. Food cravings & dining out ("想吃腰花", "想吃川菜/火锅/烤肉/奶茶/蛋糕")
  if (
    /(?:想吃|想喝|好馋|嘴馋|去吃|今晚吃|聚餐|火锅|川菜|腰花|烧烤|烤肉|奶茶|甜品|蛋糕|冰淇淋|炸鸡|汉堡|craving|wanna eat|want to eat|hotpot|bbq)/i.test(
      s
    ) &&
    !hasLoggedMeal
  ) {
    return /川菜|火锅|辣|腰花|水煮|毛血旺|spicy|chili|hotpot/i.test(s) ? '😋' : '😋';
  }

  // 3. Specific food-emoji delight on logged meals
  if (hasLoggedMeal) {
    if (/红薯|地瓜|sweet\s*potato/i.test(s)) return '🍠';
    if (/咖啡|美式|拿铁|coffee|latte|americano|espresso/i.test(s)) return '☕';
    if (/香蕉|banana/i.test(s)) return '🍌';
    if (/面|粉|noodle|ramen|pasta/i.test(s)) return '🍜';
    if (/鸡蛋|卤蛋|水煮蛋|\beggs?\b/i.test(s)) return '🥚';
    if (/牛奶|酸奶|奶昔|milk|yogurt|shake/i.test(s)) return '🥛';
    return '👌';
  }

  // 4. Strength or supplement logs
  if (hasLoggedStrength) return '💪';
  if (hasLoggedMicro) return '👌';

  // 5. Riding breakthroughs / completed hard workouts
  if (
    /(?:顶完|骑完|刷了|破了|新高|PB|PR|没掉|稳住|拿下|干完|finished|crushed|nailed|new pr|new pb)/i.test(
      s
    )
  ) {
    return '🔥';
  }

  // 6. Calendar arrangement or plan commitment / acknowledgement
  if (hasScheduledCalendar || /^(?:好的|好嘞|行|收到|明白|没问题|按这个来|冲|ok|okay|sounds good|got it)[！!~～。.]*$/i.test(s)) {
    return '🫡';
  }

  return null;
}

export function sanitizeMealItems(
  rawItems: unknown,
  locale: 'zh' | 'en',
  defaultSource: FoodItemEstimate['source'] = 'ai'
): FoodItemEstimate[] {
  if (!Array.isArray(rawItems)) return [];
  const isEn = locale === 'en';
  return rawItems
    .slice(0, 12)
    .map((x: any) => ({
      name: String(x?.name || (isEn ? 'Food item' : '食物')).trim().slice(0, 32),
      portion: String(x?.portion || (isEn ? '1 serving' : '1份')).trim().slice(0, 24),
      kcal: Math.min(4000, Math.max(0, Math.round(Number(x?.kcal) || 0))),
      carbG: Math.min(500, Math.max(0, Math.round(Number(x?.carbG) || 0))),
      proteinG: Math.min(300, Math.max(0, Math.round(Number(x?.proteinG) || 0))),
      fatG: Math.min(250, Math.max(0, Math.round(Number(x?.fatG) || 0))),
      source:
        x?.source === 'custom' || x?.source === 'builtin' || x?.source === 'ai'
          ? x.source
          : defaultSource,
    }))
    .filter((i) => i.kcal > 0 || i.carbG > 0 || i.proteinG > 0 || i.fatG > 0);
}

export function stripMealCommandWrapper(rawText: string): string {
  const stripped = rawText
    .trim()
    .replace(MEAL_PREFIX_RE, '')
    .replace(
      /^(?:我)?(?:刚刚?|刚才|今天)?(?:早上|早饭|早餐|中午|午饭|午餐|晚上|晚饭|晚餐|练后|骑完|加餐|夜宵)?\s*(?:吃了|吃过|喝了|喝过|干了|炫了|来了一点|塞了|补了)\s*/i,
      ''
    )
    .replace(/^(?:i\s+)?(?:just\s+)?(?:ate|had|drank|finished|grabbed|logged|took)\s+/i, '')
    .replace(
      /[\s，,。；;]*(?:并|并且|顺便|顺手|帮我|请)?(?:(?:保存|存|记|加入|添加|设)(?:为|成|到|进)?(?:我的)?(?:食物库|食物表|[^\s，,。；;]{0,12}(?:套餐|组合)|常用餐|常用补剂)|存(?:进|入|到)?食物库|save\s+(?:this\s+)?(?:as\s+|to\s+)?(?:a\s+)?(?:combo|preset|stack|my foods|food library)[\w\s-]{0,20})[\s，,。！!]*$/i,
      ''
    )
    .trim();
  return stripped || rawText.trim();
}

export function buildDeterministicMealCoachReply(params: {
  meal: MealLogEntry;
  dashboard: DailyNutritionDashboard;
  tomorrowWorkoutTitle?: string | null;
  locale: 'zh' | 'en';
}): string {
  const { dashboard, tomorrowWorkoutTitle, locale } = params;
  const isEn = locale === 'en';
  const rideKj = Math.round(dashboard.budget.trainingKj || 0);
  const remKcal = Math.round(dashboard.remaining.kcal);
  const remCarb = Math.round(dashboard.remaining.carbG);
  const remProtein = Math.round(dashboard.remaining.proteinG);

  if (isEn) {
    const rideTag = rideKj > 0 ? ` (${rideKj} kcal ridden)` : '';
    if (remKcal < 0) {
      return `Logged${rideTag} — ~${Math.abs(remKcal)} kcal over target today, keep the rest light and hydrate.`;
    }
    const tom = tomorrowWorkoutTitle ? ` Keep dinner carbs steady for "${tomorrowWorkoutTitle}".` : '';
    return `Logged${rideTag} — ~${remKcal} kcal left today (C ${Math.max(0, remCarb)}g · P ${Math.max(0, remProtein)}g).${tom}`;
  }

  const rideTag = rideKj > 0 ? `（含今天骑车消耗的 ${rideKj} kcal）` : '';
  if (remKcal < 0) {
    return `帮你记上啦${rideTag}，今天稍微多吃了约 ${Math.abs(remKcal)} kcal，不用有负担，晚点多喝水、吃清淡点就行。`;
  }
  const tom = tomorrowWorkoutTitle ? `明天还有「${tomorrowWorkoutTitle}」，晚饭主食记得吃踏实点。` : '';
  return `帮你记上啦${rideTag}，今天还剩约 ${remKcal} kcal 额度（碳水 ${Math.max(0, remCarb)}g · 蛋白 ${Math.max(0, remProtein)}g）。${tom}`;
}

/**
 * Summarizes latest Intervals.icu wellness (HRV, resting HR, sleep) against this rider's own 14-day baseline.
 */
export function summarizeWellnessForPrompt(
  wellnessRecent: WellnessSnapshot[] | null | undefined,
  locale: 'zh' | 'en'
): string {
  if (!Array.isArray(wellnessRecent) || wellnessRecent.length === 0) return '';
  const sorted = [...wellnessRecent]
    .filter((w) => w && typeof w.date === 'string')
    .sort((a, b) => a.date.localeCompare(b.date));
  const latest = sorted[sorted.length - 1];
  if (!latest) return '';

  const avgOf = (vals: number[]): number | null =>
    vals.length >= 2 ? Math.round((vals.reduce((s, v) => s + v, 0) / vals.length) * 10) / 10 : null;

  const hrvVals = sorted.map((w) => w.hrv).filter((v): v is number => typeof v === 'number' && v > 0);
  const rhrVals = sorted.map((w) => w.restingHr).filter((v): v is number => typeof v === 'number' && v > 0);
  const sleepVals = sorted.map((w) => w.sleepHours).filter((v): v is number => typeof v === 'number' && v > 0);

  const parts: string[] = [];
  if (typeof latest.hrv === 'number' && latest.hrv > 0) {
    const base = avgOf(hrvVals);
    const deltaPct = base ? Math.round(((latest.hrv - base) / base) * 100) : null;
    parts.push(
      locale === 'en'
        ? `HRV ${latest.hrv}ms${base ? ` (14d avg ${base}ms, ${deltaPct! >= 0 ? `+${deltaPct}%` : `${deltaPct}%`})` : ''}`
        : `HRV ${latest.hrv}ms${base ? `（14天均值 ${base}ms，${deltaPct! >= 0 ? `+${deltaPct}%` : `${deltaPct}%`}）` : ''}`
    );
  }
  if (typeof latest.restingHr === 'number' && latest.restingHr > 0) {
    const base = avgOf(rhrVals);
    parts.push(
      locale === 'en'
        ? `RHR ${latest.restingHr}bpm${base ? ` (14d avg ${Math.round(base)}bpm)` : ''}`
        : `静息心率 ${latest.restingHr}bpm${base ? `（14天均值 ${Math.round(base)}bpm）` : ''}`
    );
  }
  if (typeof latest.sleepHours === 'number' && latest.sleepHours > 0) {
    const base = avgOf(sleepVals);
    parts.push(
      locale === 'en'
        ? `Sleep ${latest.sleepHours}h${base ? ` (14d avg ${base}h)` : ''}`
        : `睡眠 ${latest.sleepHours}h${base ? `（14天均值 ${base}h）` : ''}`
    );
  }
  if (parts.length === 0) return '';
  return locale === 'en'
    ? `- Objective wellness (${latest.date}): ${parts.join(', ')}`
    : `- 客观恢复体征（${latest.date}）：${parts.join('，')}`;
}

/**
 * Formats THIS rider's personal 90-day recovery capacity & load calibration for LLM prompts
 * so advice never treats a high-CTL endurance athlete like a beginner.
 */
export function formatRecoveryCapacityForPrompt(
  recovery: RecoveryCapacityProfile,
  wellnessRecent: WellnessSnapshot[] | null | undefined,
  locale: 'zh' | 'en'
): string {
  const { load } = recovery;
  const isEn = locale === 'en';
  const tierLabel = isEn
    ? {
        high: 'High chronic fitness & endurance recovery capacity',
        moderate: 'Moderate chronic fitness & recovery capacity',
        building: 'Base-building / lower chronic volume',
        limited_history: 'Limited ride history (<5 active days)',
      }[recovery.recoveryTier]
    : {
        high: '高底盘耐力车手（强恢复承受力）',
        moderate: '中阶规律训练车手（中等恢复承受力）',
        building: '基础建构期（较低慢性负荷底盘）',
        limited_history: '同步历史尚少（不足 5 个训练日）',
      }[recovery.recoveryTier];

  const zoneLabel = isEn
    ? {
        fresh: 'Fresh (TSB/CTL >= +10%)',
        neutral: 'Normal / Balanced (-10% to +10% of CTL — NOT fatigued)',
        optimal_load: 'Optimal Productive Training Zone (-10% to -30% of CTL — normal working fatigue, NOT overreached)',
        high_fatigue: 'High Relative Fatigue (overloaded vs personal baseline — prioritize recovery)',
        unknown: 'Insufficient history for TSB calibration',
      }[recovery.readinessZone]
    : {
        fresh: '轻盈状态（TSB/CTL ≥ +10%）',
        neutral: '正常平衡区（TSB 占 CTL -10%~+10% —— 并非过度疲劳！）',
        optimal_load: '高效训练负荷区（TSB 占 CTL -10%~-30% —— 正常可控训练疲劳，绝非过度训练！）',
        high_fatigue: '相对自身底盘疲劳偏高（需优先降量恢复）',
        unknown: '历史数据不足，结合主观体感判断',
      }[recovery.readinessZone];

  const lines: string[] = [
    isEn ? '[Personal Recovery Capacity & Relative Load Calibration]' : '【个人恢复水平与相对负荷校准（核心依据）】',
    isEn
      ? `- Athlete recovery tier: ${tierLabel}`
      : `- 车手恢复承受层级：${tierLabel}`,
    isEn
      ? `- Current load: CTL ${load.ctl}, ATL ${load.atl}, TSB ${load.tsb >= 0 ? `+${load.tsb}` : load.tsb}${
          load.formPct !== null ? ` (Form% ${load.formPct >= 0 ? `+${load.formPct}` : load.formPct}% of CTL)` : ''
        }${load.acwr !== null ? `, ACWR ${load.acwr}` : ''} -> ${zoneLabel}`
      : `- 当前负荷校准：CTL ${load.ctl}、ATL ${load.atl}、TSB ${load.tsb >= 0 ? `+${load.tsb}` : load.tsb}${
          load.formPct !== null ? `（占 CTL 底盘 ${load.formPct >= 0 ? `+${load.formPct}` : load.formPct}%）` : ''
        }${load.acwr !== null ? `，急慢性负荷比 ACWR ${load.acwr}` : ''} → ${zoneLabel}`,
  ];

  if (recovery.activeDays90d >= 5) {
    const ratio3dText =
      recovery.tss3dRatio !== null
        ? isEn
          ? ` (${Math.round(recovery.tss3dRatio * 100)}% of their own normal 3-day TSS)`
          : `（仅为其平时 3 天均值的 ${Math.round(recovery.tss3dRatio * 100)}%）`
        : '';
    const ratio7dText =
      recovery.tss7dRatio !== null
        ? isEn
          ? ` (${Math.round(recovery.tss7dRatio * 100)}% of their 90d weekly avg)`
          : `（占个人 90 天周均的 ${Math.round(recovery.tss7dRatio * 100)}%）`
        : '';
    lines.push(
      isEn
        ? `- 90d personal baseline: avg ${recovery.avgWeeklyHours90d} h/wk, ${recovery.avgWeeklyTss90d} TSS/wk, habitual long ride ~${recovery.p75LongRideMin90d}m (longest ${recovery.longestRideMin90d}m)`
        : `- 90天个人常规底盘：周均 ${recovery.avgWeeklyHours90d}h / ${recovery.avgWeeklyTss90d} TSS，常规长骑 ~${recovery.p75LongRideMin90d} 分钟（最长 ${recovery.longestRideMin90d} 分钟）`,
      isEn
        ? `- Recent acute load vs personal norm: yesterday ${load.yesterdayTss} TSS, 3d ${load.tss3d} TSS${ratio3dText}, 7d ${load.tss7d} TSS${ratio7dText}`
        : `- 近期负荷相对个人常态：昨天 ${load.yesterdayTss} TSS，近 3 天 ${load.tss3d} TSS${ratio3dText}，近 7 天 ${load.tss7d} TSS${ratio7dText}`
    );
    if (recovery.personalTsbP15 !== null) {
      lines.push(
        isEn
          ? `- Personal 90d working TSB envelope: routinely trains down to TSB ${recovery.personalTsbP15} (90d low ${recovery.personalTsbMin})`
          : `- 个人 90 天习惯负荷深度：常规承受 TSB 下探至 ${recovery.personalTsbP15}（90天最低 ${recovery.personalTsbMin}）`
      );
    }
    if (recovery.postQualityEnduranceCount90d > 0) {
      lines.push(
        isEn
          ? `- Empirical next-day endurance tolerance: in the last 90d, followed a hard/quality ride with a next-day ride ${recovery.postQualityEnduranceCount90d} times (avg ${recovery.postQualityEnduranceAvgMin90d}m, max ${recovery.postQualityEnduranceMaxMin90d}m)`
          : `- 实证次日耐力吸收记录：近 90 天内，高质量/高负荷次日紧接有氧骑行共 ${recovery.postQualityEnduranceCount90d} 次（均长 ${recovery.postQualityEnduranceAvgMin90d} 分钟，最长 ${recovery.postQualityEnduranceMaxMin90d} 分钟）`
      );
    }
    if (recovery.avgSteadyDecoupling90d !== null) {
      lines.push(
        isEn
          ? `- 90d steady long-ride aerobic decoupling avg: ${recovery.avgSteadyDecoupling90d}%`
          : `- 90天稳态长骑平均解耦率：${recovery.avgSteadyDecoupling90d}%`
      );
    }
    lines.push(
      isEn
        ? `- Next-day planned Z2 aerobic endurance verdict: ${
            recovery.z2EnduranceNextDaySafe
              ? 'SAFE to keep planned Z2 aerobic duration if strictly capped in Z2 (avoid high-intensity Z4/Z5 stacking, fuel 60-80g/h, shorten only if legs feel heavy or HR drifts up)'
              : 'CAUTION — relative fatigue is elevated vs personal baseline; reduce duration or spin Z1'
          }`
        : `- 次日计划有氧长骑评估：${
            recovery.z2EnduranceNextDaySafe
              ? '按其体能底盘，明天若为低强度 Z2 有氧课完全可以按原时长执行（关键是严控强度不顶 Z4/Z5、补足碳水；仅当起步腿沉或心率偏高时再缩时长）——不要无故把常规 2.5–3h 有氧砍半！'
              : '当前相对其个人底盘疲劳偏高，建议缩短时长或改为 Z1 轻松排酸'
          }`
    );
  }

  const wellnessLine = summarizeWellnessForPrompt(wellnessRecent, locale);
  if (wellnessLine) lines.push(wellnessLine);

  return lines.join('\n');
}

/**
 * Formats the latest ride with ALL detected work blocks (up to 10) and full HR / EF / zone context
 * so the coach never truncates interval blocks or falsely claims HR is missing.
 */
export function formatLatestRideDetailForPrompt(
  a: ActivityRecord,
  ftp: number,
  locale: 'zh' | 'en'
): string {
  const isEn = locale === 'en';
  const durMin = Math.round((a.movingSec || 0) / 60);
  const avgW = Math.round(a.avgWatts || 0);
  const npW = Math.round(a.npWatts || avgW);
  const vi = avgW > 0 && npW > 0 ? (npW / avgW).toFixed(2) : null;
  const rawHr = typeof a.avgHr === 'number' && a.avgHr > 0 ? Math.round(a.avgHr) : null;
  const hrSensorDropout = rawHr !== null && rawHr < 75;
  const avgHr = rawHr !== null && rawHr >= 75 && rawHr <= 225 ? rawHr : null;
  const ef = avgHr && npW > 0 ? (npW / avgHr).toFixed(2) : null;
  const dec =
    !hrSensorDropout && typeof a.decouplingPct === 'number' && Number.isFinite(a.decouplingPct)
      ? Math.round(a.decouplingPct * 10) / 10
      : null;
  const blocks = Array.isArray(a.workBlocks) ? a.workBlocks.slice(0, 10) : [];
  const hasAnyBlockHr = blocks.some((b) => typeof b.avgHr === 'number' && b.avgHr >= 75);
  const hasAnyHr = Boolean(avgHr || hasAnyBlockHr);

  const zoneLine =
    a.zoneSeconds && typeof a.zoneSeconds === 'object'
      ? Object.entries(a.zoneSeconds)
          .filter(([, sec]) => Number(sec) >= 60)
          .map(([z, sec]) => `${z} ${Math.round(Number(sec) / 60)}m`)
          .join(' / ')
      : '';

  const blockLines =
    blocks.length > 0
      ? blocks
          .map((b, idx) => {
            const min = Math.max(1, Math.round((b.durationSec || 0) / 60));
            const w = Math.round(b.avgWatts || 0);
            const pct = Math.round(b.pctFtp ?? (ftp > 0 ? (w / ftp) * 100 : 0));
            const hrPart = b.avgHr
              ? `, HR ${Math.round(b.avgHr)}${b.maxHr ? `/${Math.round(b.maxHr)}` : ''}bpm`
              : '';
            const cadPart = b.avgCadence ? `, ${Math.round(b.avgCadence)}rpm` : '';
            const place = isEn
              ? b.placement === 'fresh'
                ? 'early'
                : b.placement === 'mid'
                  ? 'mid'
                  : 'late'
              : b.placement === 'fresh'
                ? '前程'
                : b.placement === 'mid'
                  ? '中程'
                  : '后程';
            return `  #${idx + 1} [${place}] ${min}m @ ${w}W (${pct}%FTP${hrPart}${cadPart})`;
          })
          .join('\n')
      : '';

  const totalBlockMin = Math.round(blocks.reduce((s, b) => s + (b.durationSec || 0), 0) / 60);

  const lines = [
    isEn ? `[Latest Ride Full Breakdown]` : `【最近一场骑行完整拆解】`,
    `- ${a.date} "${a.name}" (${durMin}m, ${a.distanceKm}km, +${a.elevationM}m, Avg ${avgW}W / NP ${npW}W${vi ? ` VI ${vi}` : ''}, IF ${a.intensityFactor.toFixed(2)}, ${Math.round(a.tss || 0)} TSS, ${Math.round(a.workKj || 0)} kJ${
      avgHr
        ? `, Avg HR ${avgHr}bpm`
        : hrSensorDropout
          ? isEn
            ? `, HR sensor dropout (${rawHr}bpm — ignore HR)`
            : `，心率传感器断连异常(${rawHr}bpm，不做心率判断)`
          : ''
    }${ef ? `, EF ${ef}` : ''})`,
    dec !== null
      ? isEn
        ? `- Steady-state Pw:Hr decoupling: ${dec}%`
        : `- 稳态功率心率解耦：${dec}%`
      : hasAnyHr
        ? isEn
          ? '- Steady-state Pw:Hr decoupling: N/A (interval/variable workout — evaluate cardiac drift from block-by-block HR & EF trends above)'
          : '- 稳态解耦未单独计算（间歇/变速课不适用整场稳态解耦；本场已有完整心率记录，请直接对比各做功块心率与功率变化来评估漂移趋势）'
        : isEn
          ? '- Heart rate: not recorded in this ride file'
          : '- 心率：本场活动文件确实未记录心率传感器数据',
  ];
  if (zoneLine) lines.push(`- ${isEn ? 'Power zones' : '功率区间分布'}: ${zoneLine}`);
  if (blockLines) {
    lines.push(
      isEn
        ? `- All ${blocks.length} detected work blocks (total ${totalBlockMin}m):\n${blockLines}`
        : `- 全部 ${blocks.length} 组做功块（累计 ${totalBlockMin} 分钟）：\n${blockLines}`
    );
  }
  return lines.join('\n');
}

export function buildDeterministicCoachChatReply(params: {
  message: string;
  activities: ActivityRecord[];
  ftp: number;
  weightKg: number;
  todayYmd: string;
  dashboard: DailyNutritionDashboard | null;
  todayPlannedTitle?: string | null;
  todayPlannedWorkout?: Workout | null;
  todayPlannedSummary?: string | null;
  tomorrowWorkoutTitle?: string | null;
  tomorrowWorkoutObj?: Workout | null;
  tomorrowWorkoutSummary?: string | null;
  hadQualityPrevDayForTarget?: boolean;
  targetHabitDurationMin?: number;
  candidateWorkout?: Workout | null;
  locale: 'zh' | 'en';
}): {
  intent: CoachChatMessage['intent'];
  reply: string;
  recommendedWorkout: Workout | null;
  recommendedTargetDate: string | null;
} {
  const {
    message,
    activities,
    ftp,
    weightKg,
    todayYmd,
    dashboard,
    todayPlannedTitle,
    todayPlannedWorkout,
    tomorrowWorkoutTitle,
    tomorrowWorkoutObj,
    hadQualityPrevDayForTarget = false,
    targetHabitDurationMin,
    candidateWorkout,
    locale,
  } = params;
  const isEn = locale === 'en';
  const safeFtp = Math.max(80, Math.round(ftp || 200));
  const recovery = computeRecoveryCapacityProfile(activities, todayYmd, safeFtp);
  const load = recovery.load;
  const latest = [...activities].sort((a, b) => b.date.localeCompare(a.date))[0] || null;
  const lower = message.toLowerCase();

  const targetTomorrow = /明天|明日|明早|明晚|tomorrow/.test(lower);
  const tomorrowMs = Date.parse(`${todayYmd}T00:00:00Z`) + 86_400_000;
  const tomorrowYmd = new Date(tomorrowMs).toISOString().slice(0, 10);
  const targetDate = targetTomorrow ? tomorrowYmd : todayYmd;

  const wantsReplacement =
    /推荐|换.{0,6}课|改.{0,6}课|重排|换掉|替代|骑什么|练什么|排一节|加一节|recommend|suggest|swap|replace|what should i ride/.test(
      lower
    );
  const asksCourseExecution =
    !wantsReplacement &&
    /(?:明天|明日|明早|今天|今日|今晚|日历).{0,10}(?:的|里|那节|这节)?(?:课程|课表|课|训练|有氧|长骑|耐力|阈值|间歇)?.{0,10}(?:注意|留意|怎么骑|怎么配|怎么执行|要点|细节|重点|讲究|补给|配速|功率|心率|看什么|骑法)|(?:课程|这节课|那节课).{0,8}(?:注意|怎么骑|要点|重点)|(?:what to watch|precaution|tips|how to ride|notes for)/.test(
      lower
    );

  const wantsReview = /复盘|掉功|表现|漂移|review|fade|breakdown|analyze/.test(lower);
  const wantsWorkout =
    asksCourseExecution ||
    wantsReplacement ||
    /恢复课|明天|课表|workout|recovery ride|tomorrow/.test(lower);
  const wantsPlan = /本周|下周|计划|安排|调整|week|plan|adjust|schedule/.test(lower);

  // Priority 1: Rider is asking about precautions / execution of an EXISTING scheduled calendar course!
  const plannedTitleOnTarget = targetTomorrow ? tomorrowWorkoutTitle : todayPlannedTitle;
  const plannedObjOnTarget = targetTomorrow ? tomorrowWorkoutObj : todayPlannedWorkout;
  if (asksCourseExecution && plannedTitleOnTarget) {
    const durMin = plannedObjOnTarget?.duration_seconds
      ? Math.round(plannedObjOnTarget.duration_seconds / 60)
      : targetHabitDurationMin || 90;
    const npPct = plannedObjOnTarget?.normalized_power_pct || 0.66;
    const ifPct = Math.round(npPct * 100);
    const plannedIsHighIntensity =
      ifPct >= 79 ||
      (plannedObjOnTarget?.category &&
        ['sweetspot', 'threshold', 'vo2max', 'anaerobic', 'sprint'].includes(
          String(plannedObjOnTarget.category).toLowerCase()
        )) ||
      /甜区|阈值|间歇|冲刺|过欠|vo2|sweet\s*spot|threshold|over[- ]?under/i.test(
        plannedTitleOnTarget
      );

    // Sub-case B: Back-to-back high-intensity conflict right after today's threshold/quality session!
    if (hadQualityPrevDayForTarget && plannedIsHighIntensity) {
      const safeDur = targetHabitDurationMin || durMin;
      const z2LoW = Math.round(safeFtp * 0.62);
      const z2HiW = Math.round(safeFtp * 0.68);
      const reply = isEn
        ? `Your calendar has "${plannedTitleOnTarget}" (${durMin}m, IF ${ifPct}%) scheduled for ${
            targetTomorrow ? 'tomorrow' : 'today'
          }, which stacks back-to-back intensity right after your threshold session (<48h recovery). Keep your habitual ~${safeDur}m ride window, but switch it to steady low-Z2 aerobic endurance (${z2LoW}–${z2HiW}W) and fuel 60g carbs/hr if ≥90m.`
        : `看了一下你${targetTomorrow ? '明天' : '今天'}日历里排的是「${plannedTitleOnTarget}」（${durMin}分钟 · 强度 ${ifPct}%），但你刚完成高强度阈值课，连续两天上强度身体很难消化。建议保留你平时约 ${safeDur} 分钟的骑行习惯时长，把明天改成低强度稳态有氧（全程压在 ${z2LoW}–${z2HiW}W），既不掉有氧容量又能留足 48 小时恢复窗口。`;
      return {
        intent: 'plan_adjust',
        reply,
        recommendedWorkout: candidateWorkout || null,
        recommendedTargetDate: candidateWorkout ? targetDate : null,
      };
    }

    // Sub-case A: Scheduled calendar workout is safe -> coach THAT exact scheduled course with concrete Watts & fueling!
    const z2LoW = Math.round(safeFtp * Math.max(0.56, npPct - 0.04));
    const z2HiW = Math.round(safeFtp * Math.min(0.73, npPct + 0.03));
    const workLoW = Math.round(safeFtp * Math.max(0.86, npPct + 0.06));
    const workHiW = Math.round(safeFtp * Math.min(1.05, npPct + 0.14));
    const carbCueZh =
      durMin >= 95
        ? `全程 ${durMin} 分钟记得每小时稳定补 60–80g 碳水和电解质水，别等饿了再吃。`
        : '骑前备好电解质水，结束后 30 分钟内及时补碳水与蛋白质。';
    const carbCueEn =
      durMin >= 95
        ? `Across ${durMin} min, take 60–80g carbs/hr with electrolytes right from the first 30 min.`
        : 'Sip electrolytes throughout and top up carbs + protein within 30 min post-ride.';

    const reply = plannedIsHighIntensity
      ? isEn
        ? `For ${targetTomorrow ? 'tomorrow’s' : 'today’s'} scheduled "${plannedTitleOnTarget}" (${durMin}m, IF ${ifPct}%): ease into the first set around ${workLoW}–${workHiW}W at 88–95 rpm without surging early, keep recovery valleys genuinely easy (~${Math.round(safeFtp * 0.55)}W), and ${carbCueEn}`
        : `${targetTomorrow ? '明天' : '今天'}日历已排的「${plannedTitleOnTarget}」（${durMin}分钟 · 强度 ${ifPct}%）执行重点：第一组先稳在目标区间下沿（约 ${workLoW}–${workHiW}W，踏频 88–95rpm）别起脚过猛，组间恢复彻底放到 ${Math.round(safeFtp * 0.55)}W 左右顺腿；${carbCueZh}`
      : isEn
        ? `For ${targetTomorrow ? 'tomorrow’s' : 'today’s'} scheduled "${plannedTitleOnTarget}" (${durMin}m, IF ${ifPct}%): ${
            hadQualityPrevDayForTarget
              ? `coming off today’s threshold ride, cap power strictly at ${z2LoW}–${z2HiW}W (never drift into Z3) and check HR/leg feel in the first 20 min`
              : `hold steady aerobic power at ${z2LoW}–${z2HiW}W with smooth 88–92 rpm cadence and minimal surging`
          }. ${carbCueEn}`
        : `${targetTomorrow ? '明天' : '今天'}日历已排的「${plannedTitleOnTarget}」（${durMin}分钟 · 强度 ${ifPct}%）执行重点：${
            hadQualityPrevDayForTarget
              ? `今天刚骑完高强度阈值课，明天全程严控在 ${z2LoW}–${z2HiW}W 低强度有氧区内（爬坡或顶风也别越界蹭进甜区），先看前 20 分钟心率与踩踏顺畅度，若体感偏沉可灵活收短`
              : `全程稳在 ${z2LoW}–${z2HiW}W 有氧区间、踏频保持 88–92rpm 平稳巡航`
          }。${carbCueZh}`;

    return {
      intent: 'general_coach',
      reply,
      recommendedWorkout: null,
      recommendedTargetDate: null,
    };
  }

  if (wantsReview && latest) {
    const durMin = Math.round((latest.movingSec || 0) / 60);
    const dec =
      typeof latest.decouplingPct === 'number' && Number.isFinite(latest.decouplingPct)
        ? Math.round(latest.decouplingPct * 10) / 10
        : null;
    const blocks = Array.isArray(latest.workBlocks) ? latest.workBlocks : [];
    const totalBlockMin = Math.round(blocks.reduce((s, b) => s + (b.durationSec || 0), 0) / 60);
    const blockPhraseZh =
      blocks.length >= 2
        ? `共完成 ${blocks.length} 组做功块（累计 ${totalBlockMin} 分钟）`
        : '';
    const blockPhraseEn =
      blocks.length >= 2
        ? `across ${blocks.length} work blocks (${totalBlockMin} min total work)`
        : '';

    const hrNoteZh =
      dec !== null
        ? dec <= 5
          ? `后程心率漂移仅 ${dec}%，有氧底座很扎实。`
          : `心率漂移达到 ${dec}%，后程注意补水电解质与碳水补给。`
        : latest.avgHr
          ? `全程均心率 ${Math.round(latest.avgHr)} bpm（间歇课不单独计整场稳态解耦）。`
          : '本场未记录心率数据，建议结合主观体感判断恢复节奏。';
    const hrNoteEn =
      dec !== null
        ? dec <= 5
          ? `HR drift was only ${dec}%, showing solid aerobic durability.`
          : `HR drift reached ${dec}% late on — prioritize hydration, cooling, and carbs.`
        : latest.avgHr
          ? `Average HR was ${Math.round(latest.avgHr)} bpm (interval rides don’t use steady-state decoupling).`
          : 'No HR sensor data was recorded on this file, so pair power numbers with subjective feel.';

    const recNextZh =
      recovery.readinessZone === 'high_fatigue'
        ? `当前相对你的体能底盘（CTL ${load.ctl}）疲劳偏高（TSB ${load.tsb}），明天优先降量或轻松 Z1 排酸。`
        : recovery.z2EnduranceNextDaySafe
          ? `对照你 CTL ${load.ctl}（近 90 天周均 ${recovery.avgWeeklyTss90d} TSS）的体能底盘，目前 TSB ${load.tsb >= 0 ? `+${load.tsb}` : load.tsb} 完全在可控范围；明天只要避开背靠背高强度间歇，按平时习惯时长安排稳态 Z2 有氧完全没问题，骑中稳住心率并补足碳水即可。`
          : `目前负荷在可控范围（CTL ${load.ctl} · TSB ${load.tsb >= 0 ? `+${load.tsb}` : load.tsb}），明天适合轻松 Z1–Z2 过渡，高强度课之间留足 48 小时恢复窗口。`;

    const recNextEn =
      recovery.readinessZone === 'high_fatigue'
        ? `Relative to your fitness base (CTL ${load.ctl}), fatigue is elevated (TSB ${load.tsb}) — keep tomorrow short or easy Z1.`
        : recovery.z2EnduranceNextDaySafe
          ? `Relative to your CTL ${load.ctl} (${recovery.avgWeeklyTss90d} TSS/wk 90d avg), TSB ${load.tsb >= 0 ? `+${load.tsb}` : load.tsb} is well within your normal capacity — avoid stacking another hard Z4/Z5 session, while steady Z2 endurance tomorrow is completely fine as long as you cap intensity and fuel well.`
          : `Load looks manageable (CTL ${load.ctl}, TSB ${load.tsb >= 0 ? `+${load.tsb}` : load.tsb}) — keep tomorrow easy Z1–Z2 and give hard intervals ~48h spacing.`;

    const reply = isEn
      ? `[${latest.name}] covered ${durMin} min ${blockPhraseEn} (NP ${Math.round(latest.npWatts || latest.avgWatts)}W, ${Math.round(latest.tss || 0)} TSS, ~${Math.round(latest.workKj || 0)} kcal). ${hrNoteEn} ${recNextEn}`
      : `复盘「${latest.name}」：共 ${durMin} 分钟${blockPhraseZh ? `、${blockPhraseZh}` : ''}，NP ${Math.round(latest.npWatts || latest.avgWatts)}W，负荷 ${Math.round(latest.tss || 0)} TSS，消耗约 ${Math.round(latest.workKj || 0)} kcal。${hrNoteZh}${recNextZh}`;
    return {
      intent: 'ride_review',
      reply,
      recommendedWorkout: null,
      recommendedTargetDate: null,
    };
  }

  if (wantsWorkout) {
    const recName = candidateWorkout?.name || (isEn ? 'Steady Z2 Aerobic Endurance' : '低强度稳态有氧耐力');
    const recMin = candidateWorkout?.duration_seconds
      ? Math.round(candidateWorkout.duration_seconds / 60)
      : targetHabitDurationMin || 60;
    const z2LoW = Math.round(safeFtp * 0.63);
    const z2HiW = Math.round(safeFtp * 0.68);
    const emptyCalPrefixZh =
      asksCourseExecution && !plannedTitleOnTarget
        ? `看了一下你${targetTomorrow ? '明天' : '今天'}日历里暂时还没排课；`
        : '';
    const emptyCalPrefixEn =
      asksCourseExecution && !plannedTitleOnTarget
        ? `Your calendar doesn’t have a workout scheduled for ${targetTomorrow ? 'tomorrow' : 'today'} yet — `
        : '';

    const reply = hadQualityPrevDayForTarget
      ? isEn
        ? `${emptyCalPrefixEn}since you just did a hard threshold session, let’s give your legs a full 48h breather from high intensity. Matching your usual ~${recMin}m ride window, "${recName}" fits ${
            targetTomorrow ? 'tomorrow' : 'today'
          } well — keep it relaxed in low Z2 (${z2LoW}–${z2HiW}W, 88–92 rpm), and sip ~60–80g carbs/hr if you’re out over 90 min.`
        : `${emptyCalPrefixZh}刚顶完高强度课，先给双腿留够 48 小时缓口气，别连着上甜区或阈值了；顺着你平时骑 ${recMin} 分钟左右的习惯，${
            targetTomorrow ? '明天' : '今天'
          }骑这节「${recName}」最舒服。全程收在 ${z2LoW}–${z2HiW}W 低强度有氧区（踏频 88–92rpm）放松巡航，超过 90 分钟记得每小时补 60–80g 碳水。`
      : isEn
        ? `${emptyCalPrefixEn}looking at your recent load (${load.hasEnoughLoadHistory ? `CTL ${load.ctl} / TSB ${load.tsb >= 0 ? `+${load.tsb}` : load.tsb}` : `7d ${load.tss7d} TSS`}) and usual ~${recMin}m rhythm, "${recName}" is a great fit for ${
            targetTomorrow ? 'tomorrow' : 'today'
          }. Keep cadence smooth (85–95 rpm) without surging early, and leave ~48h between hard sessions.`
        : `${emptyCalPrefixZh}看你最近的状态（${load.hasEnoughLoadHistory ? `CTL ${load.ctl} · TSB ${load.tsb >= 0 ? `+${load.tsb}` : load.tsb}` : `近7天 ${load.tss7d} TSS`}）和平时骑 ${recMin} 分钟左右的习惯，${
            targetTomorrow ? '明天' : '今天'
          }骑这节「${recName}」挺合适。上车把踏频顺在 85–95rpm、前段别起脚太猛，两堂强度课之间留够 48 小时缓一缓就行。`;
    return {
      intent: 'workout_recommend',
      reply,
      recommendedWorkout: candidateWorkout || null,
      recommendedTargetDate: targetDate,
    };
  }

  if (wantsPlan) {
    const reply = isEn
      ? `Right now you have ${load.tss7d} TSS across the last 7 days${load.hasEnoughLoadHistory ? ` (CTL ${load.ctl}, TSB ${load.tsb >= 0 ? `+${load.tsb}` : load.tsb})` : ''}${tomorrowWorkoutTitle ? ` with "${tomorrowWorkoutTitle}" queued next` : ''}. A reliable weekly frame is max 2 quality sessions spaced ≥48h apart, steady Z2 endurance matched to your ${recovery.avgWeeklyHours90d || 6}h/wk baseline, and easy recovery spins in between — tell me anytime to arrange next week directly into your Calendar.`
      : `你近 7 天累计 ${load.tss7d} TSS${load.hasEnoughLoadHistory ? `（CTL ${load.ctl} · TSB ${load.tsb >= 0 ? `+${load.tsb}` : load.tsb}）` : ''}${tomorrowWorkoutTitle ? `，接下来已排「${tomorrowWorkoutTitle}」` : ''}。结合你平时 ${recovery.avgWeeklyHours90d || 6}h/周的训练底盘，建议每周保留最多 2 次重点强度课（间隔 ≥48h）+ 贴合日常时长的稳态有氧与长骑；直接跟我说“帮我安排下周的课”就能一键排进日历。`;
    return {
      intent: 'plan_adjust',
      reply,
      recommendedWorkout: null,
      recommendedTargetDate: null,
    };
  }

  const hasLoggedMealsToday = Boolean(dashboard && Array.isArray(dashboard.meals) && dashboard.meals.length > 0);
  const kcalLine = hasLoggedMealsToday && dashboard
    ? isEn
      ? ` Logged meals today: ${dashboard.consumed.kcal} kcal.`
      : ` 今天已记餐食合计 ${dashboard.consumed.kcal} kcal。`
    : '';
  return {
    intent: 'general_coach',
    reply: isEn
      ? `I’m right here with your latest numbers (FTP ${safeFtp}W, ${(safeFtp / Math.max(40, weightKg)).toFixed(2)} W/kg${
          load.hasEnoughLoadHistory ? `, CTL ${load.ctl}, TSB ${load.tsb >= 0 ? `+${load.tsb}` : load.tsb}` : ''
        }).${kcalLine} Tell me casually what you ate to log it, or ask me how to adjust today’s or tomorrow’s ride.`
      : `我在呢，你目前的底子是 FTP ${safeFtp}W（${(safeFtp / Math.max(40, weightKg)).toFixed(2)} W/kg${
          load.hasEnoughLoadHistory ? `，CTL ${load.ctl} · TSB ${load.tsb >= 0 ? `+${load.tsb}` : load.tsb}` : ''
        }）。${kcalLine ? kcalLine.trim() : ''}不管是随口记顿刚吃的饭、想商量今晚吃什么，还是想调整接下来两天的课表，直接跟我聊就行。`,
    recommendedWorkout: null,
    recommendedTargetDate: null,
  };
}
