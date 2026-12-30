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
  const avgHr = typeof a.avgHr === 'number' && a.avgHr > 0 ? Math.round(a.avgHr) : null;
  const ef = avgHr && npW > 0 ? (npW / avgHr).toFixed(2) : null;
  const dec =
    typeof a.decouplingPct === 'number' && Number.isFinite(a.decouplingPct)
      ? Math.round(a.decouplingPct * 10) / 10
      : null;
  const blocks = Array.isArray(a.workBlocks) ? a.workBlocks.slice(0, 10) : [];
  const hasAnyBlockHr = blocks.some((b) => typeof b.avgHr === 'number' && b.avgHr > 0);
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
    `- ${a.date} "${a.name}" (${durMin}m, ${a.distanceKm}km, +${a.elevationM}m, Avg ${avgW}W / NP ${npW}W${vi ? ` VI ${vi}` : ''}, IF ${a.intensityFactor.toFixed(2)}, ${Math.round(a.tss || 0)} TSS, ${Math.round(a.workKj || 0)} kJ${avgHr ? `, Avg HR ${avgHr}bpm` : ''}${ef ? `, EF ${ef}` : ''})`,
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
  const recovery = computeRecoveryCapacityProfile(activities, todayYmd, ftp);
  const load = recovery.load;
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
          : '本场未记录心率数据，建议结合主观腿感判断恢复节奏。';
    const hrNoteEn =
      dec !== null
        ? dec <= 5
          ? `HR drift was only ${dec}%, showing solid aerobic durability.`
          : `HR drift reached ${dec}% late on — prioritize hydration, cooling, and carbs.`
        : latest.avgHr
          ? `Average HR was ${Math.round(latest.avgHr)} bpm (interval rides don’t use steady-state decoupling).`
          : 'No HR sensor data was recorded on this file, so pair power numbers with leg RPE.';

    const recNextZh =
      recovery.readinessZone === 'high_fatigue'
        ? `当前相对你的体能底盘（CTL ${load.ctl}）疲劳偏高（TSB ${load.tsb}），明天优先降量或轻松 Z1 排酸。`
        : recovery.z2EnduranceNextDaySafe
          ? `对照你 CTL ${load.ctl}（90天周均 ${recovery.avgWeeklyTss90d} TSS）的体能底盘，目前 TSB ${load.tsb >= 0 ? `+${load.tsb}` : load.tsb} 完全在可控范围；明天只要避开背靠背高强度间歇，安排常规 Z2 有氧完全没问题，骑中稳住心率并补足碳水即可。`
          : `目前负荷在可控范围（CTL ${load.ctl} · TSB ${load.tsb >= 0 ? `+${load.tsb}` : load.tsb}），明天适合轻松 Z1–Z2 过渡，强度课留 48h 间隔。`;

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
    const targetTomorrow = /明天|明日|tomorrow/.test(lower);
    const tomorrowMs = Date.parse(`${todayYmd}T00:00:00Z`) + 86_400_000;
    const targetDate = targetTomorrow ? new Date(tomorrowMs).toISOString().slice(0, 10) : todayYmd;
    const recName = candidateWorkout?.name || (isEn ? 'Easy Aerobic Spin' : '轻松恢复骑');
    const reply = isEn
      ? `Based on your personal load capacity (${load.hasEnoughLoadHistory ? `CTL ${load.ctl} / TSB ${load.tsb >= 0 ? `+${load.tsb}` : load.tsb}` : `7d ${load.tss7d} TSS`}), ${
          targetTomorrow ? 'tomorrow' : 'today'
        } fits a controlled session like "${recName}". Keep cadence smooth (85–95 rpm), stay honest on intensity, and space hard sessions ≥48h apart.`
      : `结合你个人底盘负荷（${load.hasEnoughLoadHistory ? `CTL ${load.ctl} · TSB ${load.tsb >= 0 ? `+${load.tsb}` : load.tsb}` : `近7天 ${load.tss7d} TSS`}），${
          targetTomorrow ? '明天' : '今天'
        }推荐这节「${recName}」。注意保持顺畅踏频（85–95rpm）、控住区间别硬顶，高强度课之间尽量留足 48h 恢复窗口。`;
    return {
      intent: 'workout_recommend',
      reply,
      recommendedWorkout: candidateWorkout || null,
      recommendedTargetDate: targetDate,
    };
  }

  if (wantsPlan) {
    const reply = isEn
      ? `Right now you have ${load.tss7d} TSS across the last 7 days${load.hasEnoughLoadHistory ? ` (CTL ${load.ctl}, TSB ${load.tsb >= 0 ? `+${load.tsb}` : load.tsb})` : ''}${tomorrowWorkoutTitle ? ` with "${tomorrowWorkoutTitle}" queued next` : ''}. A reliable weekly frame is max 2 quality sessions spaced ≥48h apart, steady Z2 endurance matched to your ${recovery.avgWeeklyHours90d || 6}h/wk baseline, and easy recovery spins in between — open Calendar & AI Coach anytime to lock in the full week.`
      : `你近 7 天累计 ${load.tss7d} TSS${load.hasEnoughLoadHistory ? `（CTL ${load.ctl} · TSB ${load.tsb >= 0 ? `+${load.tsb}` : load.tsb}）` : ''}${tomorrowWorkoutTitle ? `，接下来已排「${tomorrowWorkoutTitle}」` : ''}。结合你平时 ${recovery.avgWeeklyHours90d || 6}h/周的训练底盘，建议本周保留最多 2 次质量刺激（间隔 ≥48h）+ 常规耐力长骑，其余轻松恢复或全休；需要排入日历可直接去「训练日历与 AI 教练」一键调整。`;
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
          load.hasEnoughLoadHistory ? `, CTL ${load.ctl} and TSB ${load.tsb >= 0 ? `+${load.tsb}` : load.tsb}` : ''
        },${kcalLine} tell me what you ate in one sentence to log it automatically, or ask me to review your last ride or pick a workout.`
      : `收到！结合你当前 FTP ${ftp}W（${(ftp / Math.max(40, weightKg)).toFixed(2)} W/kg）${
          load.hasEnoughLoadHistory ? `、CTL ${load.ctl} / TSB ${load.tsb >= 0 ? `+${load.tsb}` : load.tsb}` : ''
        }${kcalLine}。你可以直接说一句吃了啥帮我自动记餐，也可以问我复盘最近骑行或推荐明天课表。`,
    recommendedWorkout: null,
    recommendedTargetDate: null,
  };
}
