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
  Workout,
} from '../../src/types.ts';
import { computeTrainingLoadMetrics } from '../../src/utils/coachOpeningHook.ts';

export const FREE_DAILY_COACH_TURNS = 2;
export const PRO_DAILY_COACH_TURNS = 30;
export const MAX_COACH_CHAT_MESSAGES = 24;

export interface StoredCoachChatState {
  date: string; // YYYY-MM-DD
  turnsUsedToday: number;
  messages: CoachChatMessage[];
}

export function resolveCoachChatQuota(
  chatState: StoredCoachChatState | null | undefined,
  todayYmd: string,
  isPro: boolean
): CoachChatQuota {
  const limit = isPro ? PRO_DAILY_COACH_TURNS : FREE_DAILY_COACH_TURNS;
  const used =
    chatState && chatState.date === todayYmd && Number.isFinite(chatState.turnsUsedToday)
      ? Math.max(0, Math.floor(chatState.turnsUsedToday))
      : 0;
  return {
    used,
    limit,
    remaining: Math.max(0, limit - used),
    isPro,
    date: todayYmd,
  };
}

export function getActiveDayCoachMessages(
  chatState: StoredCoachChatState | null | undefined,
  todayYmd: string
): CoachChatMessage[] {
  if (!chatState || chatState.date !== todayYmd || !Array.isArray(chatState.messages)) {
    return [];
  }
  return chatState.messages;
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
  /牛肉面|拉面|米饭|炒饭|盖饭|面条|挂面|米粉|河粉|米线|馄饨|饺子|包子|馒头|油条|豆浆|吐司|面包|贝果|三明治|汉堡|鸡蛋|水煮蛋|卤蛋|煎蛋|茶叶蛋|鸡胸|牛肉|牛排|猪肉|猪排|鸡腿|鸭|鱼|三文鱼|虾|豆腐|沙拉|西兰花|青菜|蔬菜|燕麦|红薯|紫薯|玉米|土豆|南瓜|香蕉|苹果|蓝莓|草莓|橙子|葡萄|牛奶|酸奶|豆奶|拿铁|美式|咖啡|奶茶|蛋白粉|能量胶|能量棒|运动饮料|宝矿力|佳得乐|电解质|坚果|花生|杏仁|火锅|烤肉|麻辣烫|轻食|寿司|饭团|粥|皮蛋|瘦肉|鸡肉|外卖|盖浇/;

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
  return rawText
    .trim()
    .replace(MEAL_PREFIX_RE, '')
    .replace(
      /^(?:我)?(?:刚刚?|刚才|今天)?(?:早上|早饭|早餐|中午|午饭|午餐|晚上|晚饭|晚餐|练后|骑完|加餐|夜宵)?\s*(?:吃了|吃过|喝了|喝过|干了|炫了|来了一点|塞了|补了)\s*/i,
      ''
    )
    .replace(/^(?:i\s+)?(?:just\s+)?(?:ate|had|drank|finished|grabbed|logged|took)\s+/i, '')
    .trim() || rawText.trim();
}

export function buildDeterministicMealCoachReply(params: {
  meal: MealLogEntry;
  dashboard: DailyNutritionDashboard;
  tomorrowWorkoutTitle?: string | null;
  locale: 'zh' | 'en';
}): string {
  const { meal, dashboard, tomorrowWorkoutTitle, locale } = params;
  const isEn = locale === 'en';
  const rideKj = Math.round(dashboard.budget.trainingKj || 0);
  const remKcal = Math.round(dashboard.remaining.kcal);
  const remCarb = Math.round(dashboard.remaining.carbG);
  const remProtein = Math.round(dashboard.remaining.proteinG);

  if (isEn) {
    const rideClause =
      rideKj > 0
        ? `paired with today's ~${rideKj} kcal ride burn`
        : 'on today’s recovery-day budget';
    const balanceClause =
      remKcal >= 0
        ? `you still have ~${remKcal} kcal left (${Math.max(0, remCarb)}g carbs, ${Math.max(0, remProtein)}g protein remaining)`
        : `you are ~${Math.abs(remKcal)} kcal above today's target — keep later snacks light and focus on hydration`;
    const tomorrowClause = tomorrowWorkoutTitle
      ? ` With "${tomorrowWorkoutTitle}" coming up tomorrow, prioritize steady carbs at dinner so glycogen tops off.`
      : ' Keep the rest of the day balanced with lean protein and veggies.';
    return `Logged! This meal brings today to ${dashboard.consumed.kcal} / ${dashboard.budget.targetKcal} kcal (${rideClause}), so ${balanceClause}.${tomorrowClause}`;
  }

  const rideClause =
    rideKj > 0 ? `结合今天骑行消耗约 ${rideKj} kcal` : '按今日休息日预算';
  const balanceClause =
    remKcal >= 0
      ? `还余约 ${remKcal} kcal（建议再补约 ${Math.max(0, remCarb)}g 碳水、${Math.max(0, remProtein)}g 蛋白）`
      : `已略超今日目标约 ${Math.abs(remKcal)} kcal，后面多喝水、饮食清淡些就行`;
  const tomorrowClause = tomorrowWorkoutTitle
    ? `明天安排了「${tomorrowWorkoutTitle}」，晚餐记得留足好消化的主食碳水帮助糖原回补。`
    : '下一餐优先补足瘦蛋白和蔬菜，保持稳态恢复。';
  return `记好啦！这一餐已计入今日饮食，累计 ${dashboard.consumed.kcal} / ${dashboard.budget.targetKcal} kcal（${rideClause}），${balanceClause}。${tomorrowClause}`;
}

export function buildDeterministicCoachChatReply(params: {
  message: string;
  activities: ActivityRecord[];
  ftp: number;
  weightKg: number;
  todayYmd: string;
  dashboard: DailyNutritionDashboard | null;
  tomorrowWorkoutTitle?: string | null;
  candidateWorkout?: Workout | null;
  locale: 'zh' | 'en';
}): {
  intent: CoachChatMessage['intent'];
  reply: string;
  recommendedWorkout: Workout | null;
  recommendedTargetDate: string | null;
} {
  const { message, activities, ftp, weightKg, todayYmd, dashboard, tomorrowWorkoutTitle, candidateWorkout, locale } =
    params;
  const isEn = locale === 'en';
  const load = computeTrainingLoadMetrics(activities, todayYmd, ftp);
  const latest = [...activities].sort((a, b) => b.date.localeCompare(a.date))[0] || null;
  const lower = message.toLowerCase();

  const wantsReview = /复盘|掉功|表现|漂移|review|fade|breakdown|analyze/.test(lower);
  const wantsWorkout = /推荐|恢复课|明天|练什么|课表|workout|recommend|suggest|recovery ride|tomorrow/.test(lower);
  const wantsPlan = /本周|计划|安排|调整|week|plan|adjust|schedule/.test(lower);

  if (wantsReview && latest) {
    const durMin = Math.round((latest.movingSec || 0) / 60);
    const dec =
      typeof latest.decouplingPct === 'number' && Number.isFinite(latest.decouplingPct)
        ? Math.round(latest.decouplingPct * 10) / 10
        : null;
    const reply = isEn
      ? `[${latest.name}] covered ${durMin} min (${latest.distanceKm} km, NP ${Math.round(latest.npWatts || latest.avgWatts)}W, ${Math.round(latest.tss || 0)} TSS, ~${Math.round(latest.workKj || 0)} kcal). ${
          dec !== null
            ? dec <= 5
              ? `HR drift was only ${dec}%, showing solid aerobic durability.`
              : `HR drift reached ${dec}% late on — likely heat, low carbs, or fatigue; prioritize fluids and carbs today.`
            : 'No steady-state HR drift readout on this file, so focus on RPE and leg freshness.'
        } ${load.tsb <= -10 ? 'Keep tomorrow easy Z1–Z2 to absorb the load.' : 'You have room to resume steady aerobic or targeted work once legs feel snappy.'}`
      : `复盘「${latest.name}」：共 ${durMin} 分钟、${latest.distanceKm} km，NP ${Math.round(latest.npWatts || latest.avgWatts)}W，负荷 ${Math.round(latest.tss || 0)} TSS，消耗约 ${Math.round(latest.workKj || 0)} kcal。${
          dec !== null
            ? dec <= 5
              ? `后程心率漂移仅 ${dec}%，有氧底座很扎实。`
              : `心率漂移达到 ${dec}%，后程可能有点缺碳/补水不足或疲劳累积，今天注意电解质和快碳回补。`
            : '这场没有完整的稳态心率漂移数据，建议结合主观腿感判断恢复进度。'
        }${load.tsb <= -10 ? '当前疲劳偏高，明天优先安排轻松排酸。' : '腿感轻盈的话后天可以正常推进质量课。'}`;
    return {
      intent: 'ride_review',
      reply,
      recommendedWorkout: null,
      recommendedTargetDate: null,
    };
  }

  if (wantsWorkout) {
    const targetTomorrow = /明天|明日|tomorrow/.test(lower);
    const tomorrowMs = Date.parse(`${todayYmd}T00:00:00Z`) + 86_400_000;
    const targetDate = targetTomorrow ? new Date(tomorrowMs).toISOString().slice(0, 10) : todayYmd;
    const recName = candidateWorkout?.name || (isEn ? 'Easy Aerobic Spin' : '轻松恢复骑');
    const reply = isEn
      ? `Based on your current load (${load.hasEnoughLoadHistory ? `CTL ${load.ctl} / TSB ${load.tsb >= 0 ? `+${load.tsb}` : load.tsb}` : `7d ${load.tss7d} TSS`}), ${
          targetTomorrow ? 'tomorrow' : 'today'
        } fits a controlled session like "${recName}". Keep cadence smooth (85–95 rpm), stay honest on intensity, and avoid stacking back-to-back hard days.`
      : `结合你当前负荷（${load.hasEnoughLoadHistory ? `CTL ${load.ctl} · TSB ${load.tsb >= 0 ? `+${load.tsb}` : load.tsb}` : `近7天 ${load.tss7d} TSS`}），${
          targetTomorrow ? '明天' : '今天'
        }推荐这节「${recName}」。注意保持顺畅踏频（85–95rpm）、控住区间别硬顶，强度课之间尽量留足 48h 恢复窗口。`;
    return {
      intent: 'workout_recommend',
      reply,
      recommendedWorkout: candidateWorkout || null,
      recommendedTargetDate: targetDate,
    };
  }

  if (wantsPlan) {
    const reply = isEn
      ? `Right now you have ${load.tss7d} TSS across the last 7 days${load.hasEnoughLoadHistory ? ` (TSB ${load.tsb >= 0 ? `+${load.tsb}` : load.tsb})` : ''}${tomorrowWorkoutTitle ? ` with "${tomorrowWorkoutTitle}" queued next` : ''}. A reliable weekly frame is max 2 quality sessions spaced ≥48h apart, 1 longer Z2 endurance ride, and easy recovery spins in between — open Calendar & AI Coach anytime to lock in the full week.`
      : `你近 7 天累计 ${load.tss7d} TSS${load.hasEnoughLoadHistory ? `（TSB ${load.tsb >= 0 ? `+${load.tsb}` : load.tsb}）` : ''}${tomorrowWorkoutTitle ? `，接下来已排「${tomorrowWorkoutTitle}」` : ''}。建议本周保留最多 2 次质量刺激（间隔 ≥48h）、1 次周末长有氧，其余安排轻松恢复或全休；需要完整排入日历可以直接去「训练日历与 AI 教练」一键调整。`;
    return {
      intent: 'plan_adjust',
      reply,
      recommendedWorkout: null,
      recommendedTargetDate: null,
    };
  }

  const kcalLine = dashboard
    ? isEn
      ? ` Today’s nutrition sits at ${dashboard.consumed.kcal} / ${dashboard.budget.targetKcal} kcal.`
      : ` 今日饮食目前 ${dashboard.consumed.kcal} / ${dashboard.budget.targetKcal} kcal。`
    : '';
  return {
    intent: 'general_coach',
    reply: isEn
      ? `Got it! At FTP ${ftp}W (${(ftp / Math.max(40, weightKg)).toFixed(2)} W/kg)${
          load.hasEnoughLoadHistory ? ` and TSB ${load.tsb >= 0 ? `+${load.tsb}` : load.tsb}` : ''
        },${kcalLine} tell me what you ate in one sentence to log it automatically, or ask me to review your last ride or pick a workout.`
      : `收到！结合你当前 FTP ${ftp}W（${(ftp / Math.max(40, weightKg)).toFixed(2)} W/kg）${
          load.hasEnoughLoadHistory ? `、TSB ${load.tsb >= 0 ? `+${load.tsb}` : load.tsb}` : ''
        }${kcalLine}。你可以直接说一句吃了啥帮我自动记餐，也可以问我复盘最近骑行或推荐明天课表。`,
    recommendedWorkout: null,
    recommendedTargetDate: null,
  };
}
