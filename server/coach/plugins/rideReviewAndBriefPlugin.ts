/**
 * Coach Plugin: Single-Ride Review, Race Plan Brief, Hexagon Advice & Strava One-Liner.
 */
import {
  buildDeterministicRideSummaryOneLiner,
  DETERMINISTIC_POWER_MODEL,
  filterLlmEligibleActivities,
  isStravaDerivedActivity,
  type DeterministicRideSummaryInput,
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
import { fallbackParseChineseMeal } from '../../engines/nutrition.ts';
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
import {
  createFuelPantryToolRuntime,
  formatFuelPantryBriefLine,
  resolveEffectiveFuelPantry,
  type FuelPantryToolInvocation,
  type StepFunToolDef,
} from '../tools/fuelPantryTools.ts';
import {
  buildPersonalWeekHabitBlueprint,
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

export async function generateRaceCoachBrief(
  plan: TrainingPlan,
  audit30d?: TrainingAudit30d,
  locale: 'zh' | 'en' = 'zh',
  customFuelPantry?: CustomFuelProduct[] | null,
  options?: { deterministicOnly?: boolean }
): Promise<{ text: string; model: string; live: boolean; toolCallsUsed?: string[] }> {
  const isEn = locale === 'en';
  const deterministicOnly = Boolean(options?.deterministicOnly);
  const effectivePantry = resolveEffectiveFuelPantry(customFuelPantry, null, locale);
  const pantryRuntime = createFuelPantryToolRuntime({
    pantry: effectivePantry,
    ftp: plan.input.ftp,
    weightKg: plan.input.weightKg,
    locale,
    allowWrite: false,
  });
  const pantryLine =
    effectivePantry.length > 0 ? formatFuelPantryBriefLine(effectivePantry, locale) : '';
  const phaseSummary = plan.phases
    .map((p) => (isEn ? `${p.phase} (${p.weeks}w)` : `${p.label}(${p.weeks}周)：${p.focus}`))
    .join(isEn ? ', ' : '；');
  const longDays = plan.days.filter((d) => d.nutrition.longRideRuleApplied).length;
  const matchedLibraryNames = plan.days
    .filter((d) => d.workout && d.workout.source !== 'CyclingHub AI')
    .slice(0, 6)
    .map((d) => `${d.date} "${d.workout!.name}" (${Math.round(d.workout!.duration_seconds / 60)}m)`)
    .join(isEn ? ', ' : '、');
  const isWeeklyFree = plan.input.goalMode === 'weekly_free';
  const isImp = plan.input.goalMode === 'improvement';
  const gpxText = formatGpxProfileForPrompt(plan.input.gpxProfile, locale);

  if (isEn) {
    if (isWeeklyFree) {
      const resFreeEn = deterministicOnly
        ? { text: '', model: DETERMINISTIC_POWER_MODEL, live: false }
        : await callStepFunChat({
        system: `You are CyclingHub's cycling coach. The rider chose a flexible 1-week plan (7 days, no race pressure). Write 2–3 warm, grounded English sentences (50–85 words) covering intensity balance, endurance/recovery spacing, and hydration/fuelling.\n${HUMAN_COACH_VOICE_CHARTER_EN}\n${EN_ONLY_GUARD}`,
        user: [
          `Weekly theme: ${plan.input.raceName} (${plan.input.weeklyHours}h, focus: ${plan.input.weeklyFocus || 'balanced'})`,
          `Athlete: FTP ${plan.input.ftp}W, weight ${plan.input.weightKg}kg`,
          formatEnAuditSummary(audit30d),
          plan.input.coachNotes ? `Athlete notes: ${plan.input.coachNotes}` : '',
          matchedLibraryNames ? `Core workouts: ${matchedLibraryNames}` : '',
          pantryLine,
        ]
          .filter(Boolean)
          .join('\n'),
        tools: pantryRuntime.tools,
        onToolCall: pantryRuntime.execute,
      });
      if (resFreeEn.live && resFreeEn.text) return resFreeEn;
      return {
        text: `This 7-day flexible block schedules ${plan.days.filter((d) => d.workout && d.dayType !== 'rest').length} rides (~${plan.input.weeklyHours}h) with at least 48h separating quality sessions to protect freshness. Swap any day to recovery or rest whenever fatigue or schedule demands shift.`,
        model: 'rule-coach-fallback',
        live: false,
      };
    }

    const userPromptEn = [
      isImp
        ? `Mode: Limiter Improvement | Focus: ${plan.input.raceName} (target: ${DIM_EN_SHORT[plan.input.targetLimiter || 'threshold'] || 'Threshold'}, ${plan.totalWeeks} weeks, re-test ${plan.input.raceDate}).`
        : `Mode: Event / Segment Prep | Goal: ${plan.input.raceName} (${plan.input.raceDate}), ${plan.input.distanceKm} km, +${plan.input.elevationM} m.`,
      `Athlete: FTP ${plan.input.ftp}W, weight ${plan.input.weightKg}kg (${(plan.input.ftp / plan.input.weightKg).toFixed(2)} W/kg), ${plan.input.weeklyHours} h/wk, weekend group ride: ${plan.input.weekendHardRide ? 'Yes (replace, never stack)' : 'No'}.`,
      formatEnAuditSummary(audit30d),
      gpxText,
      `Phases (${plan.totalWeeks}w): ${phaseSummary}.`,
      plan.input.coachNotes ? `Athlete constraints: ${plan.input.coachNotes}` : '',
      matchedLibraryNames ? `Key workouts scheduled: ${matchedLibraryNames}.` : '',
      `Long rides (>=3h fuelling rule): ${longDays} days.`,
      pantryLine,
      'Give 3 concise English bullet points (130–190 words total): 1) Key periodization priorities referencing 90d baseline, limiters, and GPX climbs if present; 2) Hard/easy recovery discipline (max 2 quality sessions, replace rather than stack group rides); 3) Fuelling (kJ-based, 60–90 g/h carbs on long rides) and taper execution. Do not fabricate metrics.',
    ]
      .filter(Boolean)
      .join('\n');

    const resEn = deterministicOnly
      ? { text: '', model: DETERMINISTIC_POWER_MODEL, live: false }
      : await callStepFunChat({
      system: `You are a senior CyclingHub power-based cycling coach following Coggan / Intervals.icu methodology: continuous power windows, max two quality sessions per week (replace rather than stack), and kJ-matched carbohydrate fuelling.\n${HUMAN_COACH_VOICE_CHARTER_EN}\n${EN_ONLY_GUARD}`,
      user: userPromptEn,
      tools: pantryRuntime.tools,
      onToolCall: pantryRuntime.execute,
    });
    if (resEn.live && resEn.text) return resEn;
    return {
      text: `1) Periodization Focus: Build toward ${plan.input.raceName} (${plan.input.distanceKm}km / +${plan.input.elevationM}m) across ${plan.phases.map((p) => p.phase).join(' → ')}, sharpening sustainable threshold power and late-ride durability.\n2) Load Discipline: Cap quality sessions at 2 per week. If an outdoor group ride delivers a hard effort, swap out a mid-week interval rather than stacking fatigue.\n3) Fuelling & Taper: On 3h+ endurance rides, match real kJ output and practice 60–90 g/h carb intake; cut volume in the final 7 days while keeping short openers for sharpness.`,
      model: 'rule-coach-fallback',
      live: false,
    };
  }

  if (isWeeklyFree) {
    const resFree = deterministicOnly
      ? { text: '', model: DETERMINISTIC_POWER_MODEL, live: false }
      : await callStepFunChat({
      system: `你是 CyclingHub 骑行私教。车手选择了【本周自由排课】（只排 1 周 7 天灵活训练，无长期备赛负担）。请用 2–3 句温和清爽的中文（90–140 字）像熟识的教练一样聊聊这周的强度节奏、长骑与休息日怎么配合，以及顺嘴提醒补水补碳。\n${HUMAN_COACH_VOICE_CHARTER_ZH}`,
      user: [
        `本周主题：${plan.input.raceName}（每周 ${plan.input.weeklyHours}h，侧重 ${plan.input.weeklyFocus || 'balanced'}）`,
        `车手参数：FTP ${plan.input.ftp}W，体重 ${plan.input.weightKg}kg`,
        audit30d ? formatAudit30dForPrompt(audit30d) : '',
        plan.input.coachNotes ? `车手诉求：${plan.input.coachNotes}` : '',
        matchedLibraryNames ? `本周核心课表：${matchedLibraryNames}` : '',
        pantryLine,
      ]
        .filter(Boolean)
        .join('\n'),
      tools: pantryRuntime.tools,
      onToolCall: pantryRuntime.execute,
    });
    if (resFree.live && resFree.text) return { ...resFree, text: sanitizeRideReviewText(resFree.text) };
    return {
      text: `这周咱们不背比赛包袱，轻松按你的节奏排了 ${plan.days.filter((d) => d.workout && d.dayType !== 'rest').length} 节课（共约 ${plan.input.weeklyHours}h）：两节重点课中间都留够了两天缓口气的时间，不会连着把腿掏空；要是周中哪天临时加班或者觉得累，随时点一下单日「降阶恢复 / 改休息」，或者直接跟我说一声就行。`,
      model: 'rule-coach-fallback',
      live: false,
    };
  }

  const userPrompt = [
    isImp
      ? `训练模式：个人能力与短板定向提升｜目标主题：${plan.input.raceName}（专项维度：${plan.input.targetLimiter || 'threshold'}，共 ${plan.totalWeeks} 周，复测日 ${plan.input.raceDate}）。`
      : `训练模式：赛事/路线备赛｜目标：${plan.input.raceName}（${plan.input.raceDate}），距离 ${plan.input.distanceKm} km，爬升 ${plan.input.elevationM} m。`,
    `车手基础：FTP ${plan.input.ftp}W，体重 ${plan.input.weightKg}kg（${(plan.input.ftp / plan.input.weightKg).toFixed(2)} W/kg），每周可用 ${plan.input.weeklyHours} 小时，周末高强度团练：${plan.input.weekendHardRide ? '是（替换不叠加）' : '否'}。`,
    audit30d ? formatAudit30dForPrompt(audit30d) : '',
    gpxText,
    `周期划分（共 ${plan.totalWeeks} 周）：${phaseSummary}。`,
    plan.input.coachNotes ? `用户在对话中明确的个人诉求与约束：${plan.input.coachNotes}` : '',
    matchedLibraryNames ? `已优先从 CyclingHub 950+ 精选课表库匹配的代表课表：${matchedLibraryNames}。` : '',
    `包含 ≥3h 长骑营养日：${longDays} 天。`,
    pantryLine,
    plan.dynamicAdjustmentAlert ? `近期动态调课提醒：${plan.dynamicAdjustmentAlert.suggestedAction}` : '',
    '请先结合用户【近 90 天训练量趋势、六维强弱项短板】以及（若有）【GPX 路书各爬坡分段的坡度与预计耗时】，用 3 条简明中文要点（总共 210–290 字）给出：1) 基于近 90 天底盘与短板/GPX 地形的核心周期发力点（优先点名上面已匹配出的具体课程名称，若有 GPX 路书请明确点出关键坡段里程与应对策略）；2) 周末长骑/团练与周中质量课的恢复平衡纪律（最多两次质量刺激不叠加）；3) 营养补碳与减量/复测周执行要点。语气专业克制，不要编造未提供的数据。',
  ]
    .filter(Boolean)
    .join('\n');

  const res = deterministicOnly
    ? { text: '', model: DETERMINISTIC_POWER_MODEL, live: false }
    : await callStepFunChat({
    system: `你是 CyclingHub 资深功率训练学骑行主教练，遵循连续时间窗分析、两质量刺激不叠加、长骑按实做功 kJ 补给原则。像带自己队员一样真诚温和、条理清晰、直接可执行。\n${HUMAN_COACH_VOICE_CHARTER_ZH}`,
    user: userPrompt,
    tools: pantryRuntime.tools,
    onToolCall: pantryRuntime.execute,
  });

  if (res.live && res.text) return { ...res, text: sanitizeRideReviewText(res.text) };

  // Deterministic high-quality fallback
  return {
    text: `1) 核心发力点：${plan.input.raceName}（${plan.input.distanceKm}km / ${plan.input.elevationM}m）优先围绕 ${plan.phases.map((p) => p.label).join('→')} 递进，重点打磨可持续阈值与后程抗衰减。\n2) 负荷纪律：每周严格保持最多 2 次质量刺激，若周末外骑/团练出现明显高强度做功块，请直接替换而非叠加周中质量课。\n3) 补给与减量：≥3 小时耐力日按实做功 kJ 补足热量，训练中提前适应 60–90g/h 碳水；赛前 7 天减量保锋，保留短激活即可。`,
    model: 'rule-coach-fallback',
    live: false,
  };
}

export async function generateHexagonCoachAdvice(
  report: HexagonReport,
  locale: 'zh' | 'en' = 'zh',
  options?: { deterministicOnly?: boolean }
): Promise<{ text: string; model: string; live: boolean; deterministicOnly?: boolean }> {
  const deterministicOnly = Boolean(options?.deterministicOnly);
  if (locale === 'en') {
    const dimLinesEn = report.dimensions
      .map((d) => `${DIM_EN_SHORT[d.key] || d.key}: ${d.rawValue}${d.rawUnit} (P${d.percentile})`)
      .join('; ');
    const strengthEn = DIM_EN_LABEL[report.strength.key] || report.strength.key;
    const limiterEn = DIM_EN_LABEL[report.limiter.key] || report.limiter.key;
    const resEn = deterministicOnly
      ? { text: '', model: DETERMINISTIC_POWER_MODEL, live: false }
      : await callStepFunChat({
          system: `You are a CyclingHub power-based cycling coach. Write a crisp 60–95 word English diagnosis covering the rider's top strength and a 4-week actionable plan to raise their #1 limiter. Never fabricate metrics. ${EN_ONLY_GUARD}`,
          user: `Archetype: ${report.riderTypeEn || 'All-Rounder'} (overall P${report.overallPercentile}). Axes: ${dimLinesEn}. Strength: ${strengthEn}; #1 Limiter: ${limiterEn}.`,
        });
    if (resEn.live && resEn.text) return resEn;
    return {
      text: `Your ${strengthEn} stands out (P${report.strength.percentile}), defining your ${report.riderTypeEn || 'All-Rounder'} profile. Your #1 limiter right now is ${limiterEn} (P${report.limiter.percentile}). Over the next 4 weeks, schedule 1 targeted session per week from the recommended workouts below alongside 1 steady endurance ride to build your aerobic floor.`,
      model: deterministicOnly ? DETERMINISTIC_POWER_MODEL : 'rule-coach-fallback',
      live: false,
      ...(deterministicOnly ? { deterministicOnly: true } : {}),
    };
  }

  const dimLines = report.dimensions
    .map((d) => `${d.shortLabel}: ${d.rawValue}${d.rawUnit} (超越 ${d.percentile}%)`)
    .join('；');

  const res = deterministicOnly
    ? { text: '', model: DETERMINISTIC_POWER_MODEL, live: false }
    : await callStepFunChat({
        system: `你是 CyclingHub 功率训练学主教练。基于给定 6 维能力结果给出 100–140 字温和有力量、带人情味的中文诊断与未来 4 周训练优先级建议，严禁编造数据。\n${HUMAN_COACH_VOICE_CHARTER_ZH}`,
        user: `骑手画像：${report.riderType}（综合超越 ${report.cohortLabel} ${report.overallPercentile}%）。六维：${dimLines}。优势项：${report.strength.label}；第一短板：${report.limiter.label}。请先真心肯定他的看家优势，再用两句自然好懂的话聊聊接下来 4 周怎么把短板慢慢顶上来。`,
      });

  if (res.live && res.text) return { ...res, text: sanitizeRideReviewText(res.text) };

  return {
    text: `你的「${report.strength.label}」底子很亮眼（超过同组 ${report.strength.percentile}% 的车手），很有「${report.riderType}」的味道；眼下最值得花心思补一把的是「${report.limiter.label}」（${report.limiter.percentile}%）。接下来 4 周不用贪多，每周挑 1 节下面对应的专项课认真吃透，再搭 1 节舒服的长有氧把底盘护住就够了。`,
    model: deterministicOnly ? DETERMINISTIC_POWER_MODEL : 'rule-coach-fallback',
    live: false,
    ...(deterministicOnly ? { deterministicOnly: true } : {}),
  };
}

/**
 * 100% deterministic local physiological/power rule engine for Strava description writebacks.
 * Strictly performs ZERO external LLM calls to comply with the Strava API Agreement.
 */
export async function generateRiduckOneLiner(
  summary: DeterministicRideSummaryInput,
  locale: 'zh' | 'en' = 'zh'
): Promise<{ text: string; model: string; live: boolean; deterministicOnly: true }> {
  return buildDeterministicRideSummaryOneLiner(summary, locale);
}


export const CURRENT_AI_REVIEW_VERSION = 3;

export function sanitizeRideReviewText(raw: string): string {
  return String(raw || '')
    // Normalize double-escaped literal newline/tab sequences occasionally emitted inside LLM JSON strings
    .replace(/\\r\\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\\t/g, ' ')
    .replace(/\r\n/g, '\n')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/__([^_\n]+)__/g, '$1')
    .replace(/^\s*#{1,4}\s*/gm, '')
    .replace(/^\s*\d+[.)、]\s*/gm, '')
    // Strip greasy LLM filler endings like "，川菜这顿就稳了。" / "，这顿就稳了！" / "，恢复就稳了。" / "，妥妥的。" while keeping "心率稳住了" intact
    .replace(
      /[，,；;]\s*[^，,。！？!?；;\n]{0,8}?(?:这顿|这餐|今天|今晚|明天|这周|下周|状态|恢复|营养|饮食|补给|训练|课表|节奏)就稳了(?=[。！？!?\n]|$)/g,
      ''
    )
    .replace(/(?:这顿|这餐)就稳了[。！？!?]?/g, '')
    .replace(/[，,；;]?\s*(?:状态|体验|效果|恢复|收益)?直接拉满(?=[。！？!?\n]|$)/g, '')
    .replace(/[，,；;]\s*(?:妥妥的|轻松拿捏|直接拿捏|闭眼冲|闭眼入)(?=[。！？!?\n]|$)/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Pure deterministic physiological single-ride execution report (ZERO external LLM calls).
 * Used unconditionally for all `isStravaDerived === true` rides to guarantee 100% Strava
 * API Agreement compliance, and also serves as the offline fallback for non-Strava rides.
 */
export function buildDeterministicSingleRideReview(params: {
  activity: ActivityRecord;
  ftp: number;
  weightKg: number;
  isIndoorTrainer: boolean;
  isHistorical: boolean;
  isSteadyEndurance: boolean;
  recoveryReadinessZone?: string | null;
  locale: 'zh' | 'en';
}): string {
  const { activity: a, ftp, weightKg, isIndoorTrainer, isHistorical, isSteadyEndurance, locale } = params;
  const isEn = locale === 'en';
  const safeFtp = Math.max(80, Number(ftp) || 200);
  const safeW = Math.max(40, Number(weightKg) || 60);
  const avgWatts = Number(a.avgWatts || 0);
  const npWatts = Number(a.npWatts || 0);
  const durMin = Math.max(0, Math.round(Number(a.movingSec || 0) / 60));
  const workKj = Math.max(0, Math.round(Number(a.workKj || 0)));
  const intensityFactor = Number(a.intensityFactor || (npWatts > 0 ? npWatts / safeFtp : 0));
  const tss = Math.round(Number(a.tss || 0));
  const avgHr = a.avgHr ? Math.round(Number(a.avgHr)) : null;
  const vi = avgWatts > 0 && npWatts > 0 ? (npWatts / avgWatts).toFixed(2) : null;
  const ef = avgHr && avgHr > 60 && npWatts > 0 ? (npWatts / avgHr).toFixed(2) : null;
  const npWkg = npWatts > 0 ? (npWatts / safeW).toFixed(2) : null;
  const workBlocks = Array.isArray(a.workBlocks) ? a.workBlocks : [];
  const topBlock =
    workBlocks.length > 0
      ? workBlocks.reduce((best, b) => (b.durationSec > best.durationSec ? b : best), workBlocks[0])
      : null;

  const peakParts: string[] = [];
  for (const [sec, label] of [
    ['5', '5s'],
    ['60', '1m'],
    ['300', '5m'],
    ['1200', '20m'],
    ['3600', '60m'],
  ] as const) {
    const hit = a.cpWindows?.[sec];
    if (hit && hit.watts > 0) {
      peakParts.push(`${label} ${Math.round(hit.watts)}W (${(hit.watts / safeW).toFixed(2)} W/kg)`);
    }
  }

  const totalZoneSec =
    a.zoneSeconds && typeof a.zoneSeconds === 'object'
      ? Object.values(a.zoneSeconds).reduce((s, v) => s + Math.max(0, Number(v) || 0), 0)
      : 0;
  const zoneParts =
    totalZoneSec >= 60 && a.zoneSeconds
      ? Object.entries(a.zoneSeconds)
          .filter(([, sec]) => Number(sec) >= 60)
          .sort((x, y) => Number(y[1]) - Number(x[1]))
          .slice(0, 3)
          .map(([z, sec]) => {
            const pct = Math.round((Number(sec) / totalZoneSec) * 100);
            return `${z} ${Math.round(Number(sec) / 60)}m (${pct}%)`;
          })
      : [];

  if (isEn) {
    const verdict =
      npWatts > 0
        ? a.countsAsQuality
          ? `Quality session executed at NP ${Math.round(npWatts)}W${npWkg ? ` (${npWkg} W/kg)` : ''}, IF ${intensityFactor.toFixed(2)}, ${tss} TSS across ${durMin}m (${workKj} kJ) with ${workBlocks.length} key work block${workBlocks.length === 1 ? '' : 's'}.`
          : `Clean ${durMin}m aerobic ride at NP ${Math.round(npWatts)}W${npWkg ? ` (${npWkg} W/kg)` : ''}, IF ${intensityFactor.toFixed(2)}, ${tss} TSS (${workKj} kJ).`
        : `${durMin}m ${isIndoorTrainer ? 'indoor' : 'outdoor'} session (${a.distanceKm} km${!isIndoorTrainer ? `, +${a.elevationM}m` : ''}${avgHr ? `, Avg HR ${avgHr} bpm` : ''}).`;

    const signalBits: string[] = [];
    if (a.decouplingPct !== null && a.decouplingPct !== undefined) {
      const dec = Number(a.decouplingPct);
      signalBits.push(
        Math.abs(dec) <= 5
          ? `Pw:Hr decoupling ${dec}% (strong aerobic stability)`
          : `Pw:Hr decoupling ${dec}% (late drift — fuel fluids and carbs earlier)`
      );
    }
    if (vi) {
      signalBits.push(
        Number(vi) <= 1.05
          ? `VI ${vi} (steady pacing)`
          : Number(vi) > 1.12
            ? `VI ${vi} (punchy surging, elevated glycogen demand)`
            : `VI ${vi}`
      );
    }
    if (ef) signalBits.push(`EF ${ef}`);
    if (topBlock) {
      signalBits.push(
        `Top block ${Math.max(1, Math.round(topBlock.durationSec / 60))}m @ ${Math.round(topBlock.avgWatts)}W (${Math.round(topBlock.pctFtp || (topBlock.avgWatts / safeFtp) * 100)}% FTP)`
      );
    }
    const read =
      signalBits.length > 0 ? `${signalBits.join(' · ')}.` : 'Even, controlled output throughout the session.';

    const distBits: string[] = [];
    if (zoneParts.length > 0) distBits.push(`Zones ${zoneParts.join(', ')}`);
    if (peakParts.length > 0) distBits.push(`Peaks ${peakParts.slice(0, 3).join(', ')}`);

    const next = isHistorical
      ? !avgHr && isSteadyEndurance
        ? `Solid base entry — pairing a HR strap on future ${durMin}m Z2 rides enables aerobic drift tracking.`
        : 'Consistent execution recorded; use these peak windows and zone splits to pace your next similar block.'
      : a.countsAsQuality && params.recoveryReadinessZone === 'high_fatigue'
        ? `Fatigue is elevated relative to CTL — keep tomorrow easy Z1 or rest, and refuel ~${workKj} kJ.`
        : a.countsAsQuality
          ? `Space the next Z4/Z5 day at least 48h out; steady Z2 tomorrow is fine if legs feel light, and refuel ~${workKj} kJ.`
          : `Low recovery cost relative to your base — replenish ~${workKj} kJ normally and proceed with quality or endurance work tomorrow.`;

    return [
      `Verdict: ${verdict}`,
      `Key read: ${read}`,
      ...(distBits.length > 0 ? [`Zones & peaks: ${distBits.join(' | ')}.`] : []),
      `Next: ${next}`,
    ].join('\n');
  }

  const verdictZh =
    npWatts > 0
      ? a.countsAsQuality
        ? `高质量刺激完成：NP ${Math.round(npWatts)}W${npWkg ? `（${npWkg} W/kg）` : ''}、IF ${intensityFactor.toFixed(2)}、${tss} TSS，时长 ${durMin} 分钟（${workKj} kJ），识别 ${workBlocks.length} 段核心做功块。`
        : `稳健有氧完成：${durMin} 分钟，NP ${Math.round(npWatts)}W${npWkg ? `（${npWkg} W/kg）` : ''}、IF ${intensityFactor.toFixed(2)}、${tss} TSS（${workKj} kJ）。`
      : `${durMin} 分钟${isIndoorTrainer ? '室内' : '室外'}骑行（${a.distanceKm} km${!isIndoorTrainer ? `，爬升 +${a.elevationM}m` : ''}${avgHr ? `，均心率 ${avgHr} bpm` : ''}）。`;

  const readBitsZh: string[] = [];
  if (a.decouplingPct !== null && a.decouplingPct !== undefined) {
    const dec = Number(a.decouplingPct);
    readBitsZh.push(
      Math.abs(dec) <= 5
        ? `功率心率解耦 ${dec}%（有氧稳定性良好）`
        : `功率心率解耦 ${dec}%（后程有漂移，下次早补水盐与碳水）`
    );
  }
  if (vi) {
    readBitsZh.push(
      Number(vi) <= 1.05
        ? `VI ${vi}（输出均匀）`
        : Number(vi) > 1.12
          ? `VI ${vi}（变速拉扯较多，糖原消耗偏高）`
          : `VI ${vi}`
    );
  }
  if (ef) readBitsZh.push(`EF ${ef}`);
  if (topBlock) {
    readBitsZh.push(
      `最长做功块 ${Math.max(1, Math.round(topBlock.durationSec / 60))}m @ ${Math.round(topBlock.avgWatts)}W（${Math.round(topBlock.pctFtp || (topBlock.avgWatts / safeFtp) * 100)}% FTP）`
    );
  }
  const readZh = readBitsZh.length > 0 ? `${readBitsZh.join(' · ')}。` : '整场输出平稳，执行到位。';

  const distBitsZh: string[] = [];
  if (zoneParts.length > 0) distBitsZh.push(`区间 ${zoneParts.join('、')}`);
  if (peakParts.length > 0) distBitsZh.push(`峰值 ${peakParts.slice(0, 3).join('、')}`);

  const nextZh = isHistorical
    ? !avgHr && isSteadyEndurance
      ? `有氧底盘记录完整；后续同类 ${durMin} 分钟 Z2 建议佩戴心率带以追踪解耦变化。`
      : '执行稳定，可参考本场区间占比与峰值窗口校准下次同类训练配速。'
    : a.countsAsQuality && params.recoveryReadinessZone === 'high_fatigue'
      ? `当前相对底盘疲劳偏高，明天建议轻松 Z1 或全休，并及时补足约 ${workKj} kcal 碳水与蛋白。`
      : a.countsAsQuality
        ? `48h 内避免叠加第二场 Z4/Z5，明天按体感接轻松 Z2 有氧，今日补足约 ${workKj} kcal 碳水。`
        : `相对底盘恢复代价较低，正常补充约 ${workKj} kcal 消耗，明天可按计划推进质量课或有氧。`;

  return [
    `定调：${verdictZh}`,
    `观察：${readZh}`,
    ...(distBitsZh.length > 0 ? [`分布与峰值：${distBitsZh.join(' ｜ ')}。`] : []),
    `衔接：${nextZh}`,
  ].join('\n');
}

/**
 * Single-ride concise coaching review:
 * - Hard Strava API compliance lock: when `activity.isStravaDerived === true`, NEVER sends ANY
 *   activity byte to an external LLM; returns the deterministic mathematical report immediately.
 * - For non-Strava activities (Intervals.icu / .FIT / dual-bound merged), filters out any
 *   `isStravaDerived === true` sibling rides before compiling LLM context.
 * - Strictly sends only aggregated summary metrics & work-blocks (NEVER raw 1Hz streams).
 */
export async function generateSingleRideAiReview(params: {
  activity: ActivityRecord;
  ftp: number;
  weightKg: number;
  gender?: 'M' | 'F';
  recent7dTss?: number;
  allActivities?: ActivityRecord[];
  wellnessRecent?: WellnessSnapshot[];
  coachMemory?: CoachMemoryProfile | null;
  coachBrain?: CoachBrainState | null;
  customFuelPantry?: CustomFuelProduct[] | null;
  sameDayCalendarSummary?: string | null;
  nextDayCalendarSummary?: string | null;
  todayYmd?: string;
  locale?: 'zh' | 'en';
}): Promise<{ text: string; model: string; live: boolean; deterministicOnly?: boolean; toolCallsUsed?: string[] }> {
  const {
    activity: a,
    ftp,
    weightKg,
    gender,
    recent7dTss,
    allActivities,
    wellnessRecent,
    coachMemory,
    coachBrain,
    customFuelPantry,
    sameDayCalendarSummary,
    nextDayCalendarSummary,
    locale = 'zh',
  } = params;
  const isEn = locale === 'en';
  const todayYmd = params.todayYmd || new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  const safeFtp = Math.max(80, Number(ftp) || 200);
  const safeW = Math.max(40, Number(weightKg) || 60);
  const isIndoorTrainer =
    a.sportType === 'VirtualRide' ||
    /zwift|rouvy|mywhoosh|bkool|onelap|tacx|wahoo|trainer|骑行台|室内|迈金|顽鹿/i.test(a.name || '');
  const intensityFactorInit = Number(a.intensityFactor || (a.npWatts > 0 ? a.npWatts / safeFtp : 0));
  const isSteadyEnduranceInit = !a.countsAsQuality && intensityFactorInit > 0 && intensityFactorInit < 0.78;
  const ageDaysInit = (() => {
    const t1 = Date.parse(`${todayYmd}T00:00:00Z`);
    const t2 = Date.parse(`${(a.date || '').slice(0, 10)}T00:00:00Z`);
    return Number.isFinite(t1) && Number.isFinite(t2) ? Math.round((t1 - t2) / 86_400_000) : 0;
  })();

  // HARD COMPLIANCE LOCK: Pure Strava API activities MUST NEVER touch any external LLM.
  if (isStravaDerivedActivity(a)) {
    const localRecovery =
      allActivities && allActivities.length > 0
        ? computeRecoveryCapacityProfile(allActivities, todayYmd, safeFtp)
        : null;
    return {
      text: buildDeterministicSingleRideReview({
        activity: a,
        ftp: safeFtp,
        weightKg: safeW,
        isIndoorTrainer,
        isHistorical: ageDaysInit >= 3,
        isSteadyEndurance: isSteadyEnduranceInit,
        recoveryReadinessZone: localRecovery?.readinessZone || null,
        locale,
      }),
      model: DETERMINISTIC_POWER_MODEL,
      live: false,
      deterministicOnly: true,
    };
  }

  // Strip any pure Strava sibling activities before compiling context for LLM prompt
  const llmAllActivities = filterLlmEligibleActivities(allActivities);
  const contextActivities = llmAllActivities.length > 0 ? llmAllActivities : [a];
  const brainCtx = compileCoachContext({
    surface: 'ride_review',
    todayYmd,
    ftp: safeFtp,
    weightKg: safeW,
    gender,
    activities: contextActivities,
    wellnessRecent,
    customFuelPantry,
    coachMemory,
    coachBrain,
    focusActivity: a,
    locale,
  });
  const pantryRuntime = createFuelPantryToolRuntime({
    pantry: resolveEffectiveFuelPantry(
      customFuelPantry,
      brainCtx.brain.facts?.['diet.fuel_pantry']?.structuredValue?.items,
      locale
    ),
    ftp: safeFtp,
    weightKg: safeW,
    locale,
    allowWrite: false,
    coachBrain: brainCtx.brain,
    legacyMemory: coachMemory,
  });
  const avgWatts = Number(a.avgWatts || 0);
  const npWatts = Number(a.npWatts || 0);
  const movingSec = Math.max(0, Number(a.movingSec || 0));
  const durMin = Math.round(movingSec / 60);
  const distanceKm = Number(a.distanceKm || 0);
  const elevationM = Number(a.elevationM || 0);
  const workKj = Number(a.workKj || 0);
  const intensityFactor = Number(a.intensityFactor || (npWatts > 0 ? npWatts / safeFtp : 0));
  const tss = Number(a.tss || 0);
  const avgHr = a.avgHr ? Number(a.avgHr) : null;
  const workBlocks = Array.isArray(a.workBlocks) ? a.workBlocks.slice(0, 10) : [];

  const isSteadyEndurance = isSteadyEnduranceInit;
  const ageDays = ageDaysInit;
  const isHistorical = ageDays >= 3;

  const rawRecovery =
    contextActivities.length > 0
      ? computeRecoveryCapacityProfile(contextActivities, todayYmd, safeFtp)
      : null;
  const recovery = rawRecovery
    ? {
        ...rawRecovery,
        load: {
          ...rawRecovery.load,
          ctl: brainCtx.dossier.baselines.ctl,
          atl: brainCtx.dossier.baselines.atl,
          tsb: brainCtx.dossier.baselines.tsb,
          formPct:
            brainCtx.dossier.baselines.ctl >= 5
              ? Math.round((brainCtx.dossier.baselines.tsb / brainCtx.dossier.baselines.ctl) * 100)
              : rawRecovery.load.formPct,
          acwr:
            brainCtx.dossier.baselines.ctl >= 5
              ? Math.round((brainCtx.dossier.baselines.atl / brainCtx.dossier.baselines.ctl) * 100) / 100
              : rawRecovery.load.acwr,
        },
      }
    : null;
  const recoveryContext = recovery
    ? formatRecoveryCapacityForPrompt(recovery, wellnessRecent, locale)
    : recent7dTss
      ? isEn
        ? `7d TSS: ~${recent7dTss}`
        : `近7天累计 TSS 约 ${recent7dTss}`
      : '';

  const vi = avgWatts > 0 && npWatts > 0 ? (npWatts / avgWatts).toFixed(2) : null;
  const ef = avgHr && avgHr > 60 && npWatts > 0 ? (npWatts / avgHr).toFixed(2) : null;
  const rideWins = detectRideExecutionWins(a, contextActivities, safeFtp);
  const winsPromptEn =
    rideWins.wins.length > 0
      ? `EARNED EXECUTION WINS TO AMPLIFY (celebrate the top win specifically in Verdict!): ${rideWins.wins
          .map((w) => `${w.badgeEn} — ${w.praiseEn}`)
          .join(' | ')}`
      : '';
  const winsPromptZh =
    rideWins.wins.length > 0
      ? `本场实测高光（定调或观察行必须拿着数字重点放大肯定，给足情绪价值！）：${rideWins.wins
          .map((w) => `【${w.badgeZh}】${w.praiseZh}`)
          .join('；')}`
      : '';

  const blockLines =
    workBlocks.length > 0
      ? workBlocks
          .map(
            (b, i) =>
              `${i + 1}. [${
                isEn
                  ? b?.placement === 'fresh'
                    ? 'Early'
                    : b?.placement === 'mid'
                      ? 'Mid'
                      : 'Late'
                  : b?.placement === 'fresh'
                    ? '前程'
                    : b?.placement === 'mid'
                      ? '中程'
                      : '后程'
              }] ${Math.max(1, Math.round(Number(b?.durationSec || 0) / 60))}m @ ${Math.round(Number(b?.avgWatts || 0))}W (${Math.round(Number(b?.pctFtp || 0))}%FTP${b?.avgHr ? `, HR ${Math.round(Number(b.avgHr))}` : ''}${b?.avgCadence ? `, ${Math.round(Number(b.avgCadence))}rpm` : ''}${!isIndoorTrainer && b?.elevationGainM && Number(b.elevationGainM) >= 15 ? `, +${Math.round(Number(b.elevationGainM))}m` : ''})`
          )
          .join('\n')
      : '';

  const zoneSummary =
    a.zoneSeconds && typeof a.zoneSeconds === 'object'
      ? Object.entries(a.zoneSeconds)
          .filter(([, sec]) => Number(sec) >= 60)
          .map(([z, sec]) => `${z} ${Math.round(Number(sec) / 60)}m`)
          .join(' · ')
      : '';

  const contextFlagsEn = [
    isIndoorTrainer
      ? '- Ride environment: INDOOR TRAINER (Zwift/virtual). Ignore virtual elevation completely — never mention climbing stimulus!'
      : `- Ride environment: Outdoor (${distanceKm} km, +${elevationM} m).`,
    isSteadyEndurance
      ? '- Session intent: Intentional steady Z1–Z2 aerobic ride. Judge it as an aerobic ride; NEVER lecture why it lacked sprints, VO2max, or threshold!'
      : '',
    isHistorical
      ? `- Timing: Historical ride (${ageDays} days ago, today is ${todayYmd}). Frame "Next:" as training takeaway or what to keep/adjust next time — NEVER say "rest tomorrow" or "eat within 2 hours"!`
      : `- Timing: Recent ride (${ageDays <= 0 ? 'today' : `${ageDays}d ago`}). Calibrate recovery strictly to THIS rider’s fitness/CTL & Form% (never prescribe 24–48h rest for an easy Z2 ride!).`,
  ]
    .filter(Boolean)
    .join('\n');

  const contextFlagsZh = [
    isIndoorTrainer
      ? '- 环境：室内骑行台 / Zwift 虚拟路线。严禁点评虚拟爬升高度或“不构成爬坡刺激”！'
      : `- 环境：室外骑行（${distanceKm} km，爬升 +${elevationM} m）。`,
    isSteadyEndurance
      ? '- 课表性质：这是一节明确的有氧耐力 / 恢复课。按有氧课的标准点评即可，严禁废话“未练到阈值/VO2/冲刺”！'
      : '',
    isHistorical
      ? `- 时间背景：这是 ${ageDays} 天前的历史记录（今天是 ${todayYmd}）。第 3 条给“这场的底盘贡献 / 下次同类课怎么优化”，严禁说“明天休息”或“两小时内进食”！`
      : `- 时间背景：近期刚完成（${ageDays <= 0 ? '今天' : `${ageDays}天前`}）。恢复建议必须严格匹配该车手自身 CTL / 恢复底盘：轻松 Z2 课绝不要机械建议休 24–48h！`,
  ]
    .filter(Boolean)
    .join('\n');

  if (isEn) {
    const resEn = await callStepFunChat({
      system: [
        'You are a sharp, warm human cycling coach who knows the athlete well. Zero fluff, zero textbook lecturing, zero defensive disclaimers about missing sensors.',
        HUMAN_COACH_VOICE_CHARTER_EN,
        'Format strictly as 3 short plain-text lines (55–90 words total, NO markdown ** or #, NO numbered prefixes):',
        'Verdict: <1 warm, proud, data-specific sentence amplifying what the rider genuinely executed well or broke through relative to their fitness>',
        'Key read: <1 crisp sentence on the single most useful execution signal (power hold, VI, HR drift if present, or blocks — never complain about missing RPE/splits)>',
        'Next: <1 crisp, fitness-calibrated takeaway or next-step cue>',
        EN_ONLY_GUARD,
      ].join('\n'),
      user: [
        `Ride: "${a.name || 'Ride'}" (${a.date || ''})`,
        contextFlagsEn,
        sameDayCalendarSummary ? `Calendar on this ride date: ${sameDayCalendarSummary}` : '',
        nextDayCalendarSummary ? `Next day calendar: ${nextDayCalendarSummary}` : '',
        `Athlete: FTP ${safeFtp}W, ${safeW}kg (${(safeFtp / safeW).toFixed(2)} W/kg)`,
        recoveryContext,
        winsPromptEn,
        brainCtx.biomech?.directiveEn ? `CRITICAL BIOMECHANICS ALERT: ${brainCtx.biomech.directiveEn}` : '',
        brainCtx.promptBriefEn,
        `Core: ${durMin}m, ${workKj} kJ${!isIndoorTrainer ? `, ${distanceKm}km, +${elevationM}m` : ''}`,
        npWatts > 0
          ? `Power: Avg ${Math.round(avgWatts)}W / NP ${Math.round(npWatts)}W${vi ? ` (VI ${vi})` : ''}, IF ${intensityFactor.toFixed(2)}, TSS ${Math.round(tss)}${avgHr ? `, Avg HR ${avgHr}bpm` : ''}${a.avgCadence ? `, Avg Cadence ${Math.round(a.avgCadence)}rpm` : ''}${typeof a.avgLrBalance === 'number' ? `, L/R Balance ${a.avgLrBalance}%` : ''}${ef ? `, EF ${ef}` : ''}${a.decouplingPct !== null && a.decouplingPct !== undefined ? `, Pw:Hr decoupling ${a.decouplingPct}%` : ''}`
          : `No power meter${avgHr ? `, Avg HR ${avgHr}bpm` : ''}`,
        zoneSummary ? `Zones: ${zoneSummary}` : '',
        a.subjectiveFeel || typeof a.rpe === 'number'
          ? `Rider subjective check-in: ${a.subjectiveFeel === 'fresh' ? 'Legs Fresh' : a.subjectiveFeel === 'heavy' ? 'Legs Heavy' : a.subjectiveFeel === 'normal' ? 'Legs Solid' : ''}${typeof a.rpe === 'number' ? ` (RPE ${a.rpe}/10)` : ''}`.trim()
          : '',
        blockLines ? `Work blocks:\n${blockLines}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
      maxTokens: 1600,
      timeoutMs: 22000,
      reasoningEffort: 'low',
      tools: pantryRuntime.tools,
      onToolCall: pantryRuntime.execute,
    });
    if (resEn.live && resEn.text) {
      return { ...resEn, text: sanitizeRideReviewText(resEn.text) };
    }

    const verdictEn = a.countsAsQuality
      ? `Solid quality session (${Math.round(tss)} TSS, IF ${intensityFactor.toFixed(2)}) with ${workBlocks.length} key work blocks.`
      : `Clean ${durMin}m aerobic base ride (${workKj} kJ, IF ${intensityFactor.toFixed(2)}), right on target for building durability.`;
    const readEn =
      a.decouplingPct !== null && a.decouplingPct !== undefined
        ? Math.abs(Number(a.decouplingPct)) <= 5
          ? `Pw:Hr decoupling stayed at ${a.decouplingPct}% — smooth pacing and strong aerobic stability.`
          : `Pw:Hr decoupling reached ${a.decouplingPct}% late on; start fuelling carbs and fluids earlier next time.`
        : vi && Number(vi) <= 1.05
          ? `VI ${vi} shows rock-steady power control throughout.`
          : vi && Number(vi) > 1.12
            ? `VI ${vi} reflects punchy surging — higher glycogen cost than average watts imply.`
            : `Even, controlled pacing throughout the session.`;
    const nextEn = isHistorical
      ? !avgHr && isSteadyEndurance
        ? `Good aerobic bank — wearing a HR strap on future ${durMin}m Z2 rides will let us track aerobic drift over time.`
        : `Good block in the bank; carry this execution consistency into your next similar session.`
      : a.countsAsQuality && recovery?.readinessZone === 'high_fatigue'
        ? `Fatigue is elevated vs your CTL — keep tomorrow easy Z1 or rest, and refuel ~${workKj} kJ.`
        : a.countsAsQuality
          ? `Avoid stacking another Z4/Z5 day within 48h; steady Z2 tomorrow is fine if legs feel light, and refuel ~${workKj} kJ.`
          : `Low recovery cost for your base — eat normally around the ~${workKj} kJ burn and you’re ready for quality work or steady miles tomorrow.`;
    return {
      text: `Verdict: ${verdictEn}\nKey read: ${readEn}\nNext: ${nextEn}`,
      model: 'rule-coach-fallback',
      live: false,
    };
  }

  const userPrompt = [
    `骑行名称：「${a.name || '骑行记录'}」（日期 ${a.date || ''}）`,
    contextFlagsZh,
    sameDayCalendarSummary ? `当天日历安排：${sameDayCalendarSummary}` : '',
    nextDayCalendarSummary ? `次日日历安排：${nextDayCalendarSummary}` : '次日日历安排：暂无排课',
    `车手参数：FTP ${safeFtp}W，体重 ${safeW}kg（${(safeFtp / safeW).toFixed(2)} W/kg）`,
    recoveryContext,
    winsPromptZh,
    brainCtx.biomech?.directiveZh ? `🚨【最高优先级生物力学与护膝预警（必须在观察与衔接行点破！）】：${brainCtx.biomech.directiveZh}` : '',
    brainCtx.promptBriefZh,
    `核心指标：${durMin} 分钟，做功 ${workKj} kJ${!isIndoorTrainer ? `，${distanceKm} km，爬升 +${elevationM} m` : ''}`,
    npWatts > 0
      ? `功率与负荷：均功 ${Math.round(avgWatts)}W / NP ${Math.round(npWatts)}W${vi ? ` (VI ${vi})` : ''}，IF ${intensityFactor.toFixed(2)}，TSS ${Math.round(tss)}${avgHr ? `，均心率 ${avgHr}bpm` : ''}${a.avgCadence ? `，均踏频 ${Math.round(a.avgCadence)}rpm` : ''}${typeof a.avgLrBalance === 'number' ? `，左右平衡 ${a.avgLrBalance}%` : ''}${ef ? `，EF ${ef}` : ''}${a.decouplingPct !== null && a.decouplingPct !== undefined ? `，解耦 ${a.decouplingPct}%` : ''}`
      : `无功率计${avgHr ? `，均心率 ${avgHr}bpm` : ''}`,
    zoneSummary ? `区间分布：${zoneSummary}` : '',
    a.subjectiveFeel || typeof a.rpe === 'number'
      ? `车手主观体感打卡：${a.subjectiveFeel === 'fresh' ? '体感轻松' : a.subjectiveFeel === 'heavy' ? '体感偏累' : a.subjectiveFeel === 'normal' ? '体感刚好' : ''}${typeof a.rpe === 'number' ? `（RPE ${a.rpe}/10）` : ''}`
      : '',
    blockLines ? `做功块（全部）：\n${blockLines}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const res = await callStepFunChat({
    system: [
      '你是懂车手、说自然大白话的真人骑行教练。绝不写啰嗦八股文，绝不输出 Markdown 星号（**）或标题符（#），绝不抱怨“缺少体感/踏频/左右平衡数据”，绝不对着有氧 Z2 课说教“没练到冲刺/阈值”，绝不对室内骑行台点评虚拟爬升。',
      '【语言与事实 3 条硬标准（必须全部做到）】：',
      '1. 【说人话，整段禁出现“硬”字】：除动作名“硬拉”外，整段文字禁止出现任何“硬”字（如硬压/硬踩/硬顶/硬熬/硬扛/硬排/硬撑），也禁用“后程一沉”“踩变形”“阈值密度”等生造词！用骑友一听就懂的大白话，如“后程腿酸、转速往下掉时，退一两挡把踏频拉回 90 转左右，别挂重齿比死蹬”。',
      '2. 【提历史趋势必带时间范围】：只要提到“阈值偏少”“有氧底盘厚”等历史结论，必须明确写出时间范围（如“近 90 天阈值时间只占 2%”），绝不无头无尾丢一句“阈值不足”！',
      '3. 【严格结合当天与次日日历】：若提供了【当天日历安排】，定调行对照当天排课评价完成度（未提供则不要提“自由骑”）；衔接行严格对照【次日日历安排】给建议（次日有排课就评那节课，暂无排课就如实建议，绝不凭空编造明天课表）。',
      '4. 【放大高光，给足真凭实据的情绪价值】：不要当冷冰冰的挑刺机器！只要上方识别出【本场实测高光】（如刷新近 90 天功率新高、间歇零掉瓦/后组反超、有氧稳态控功定力强、同瓦心率更低、后程顶住），必须在“定调”或“观察”中拿着具体数字大声肯定车手做得漂亮的地方，让车手感受到汗水没白流。',
      HUMAN_COACH_VOICE_CHARTER_ZH,
      '如果下方出现【生物力学与护膝预警】，绝不能只夸瓦数稳住，必须在肯定意志力后，在“观察”行精准点破踏频与左右平衡隐患，并在“衔接”行给出通俗的退挡提踏频护膝建议。',
      '严格只输出 3 行纯文本，总字数严格控制在 **90–140 个中文字符（绝不超过 150 字）**：',
      '定调：<1 简短句>',
      '观察：<1 简短句>',
      '衔接：<1 简短句>',
    ].join('\n'),
    user: userPrompt,
    maxTokens: 1600,
    timeoutMs: 22000,
    reasoningEffort: 'low',
    tools: pantryRuntime.tools,
    onToolCall: pantryRuntime.execute,
  });

  if (res.live && res.text) {
    return { ...res, text: sanitizeRideReviewText(res.text) };
  }

  const verdictZh = a.countsAsQuality
    ? `扎实的质量课（${Math.round(tss)} TSS、IF ${intensityFactor.toFixed(2)}），完成了 ${workBlocks.length} 组有效高强度做功。`
    : `很干净的一节 ${durMin} 分钟有氧底座课（${workKj} kJ、IF ${intensityFactor.toFixed(2)}），稳稳攒了耐力银行。`;
  const readZh =
    a.decouplingPct !== null && a.decouplingPct !== undefined
      ? Math.abs(Number(a.decouplingPct)) <= 5
        ? `后半程功率心率解耦仅 ${a.decouplingPct}%，配速和有氧抗衰减都很稳。`
        : `后半程解耦到 ${a.decouplingPct}%，下次长骑早点补水电解质与碳水（60–75g/h）。`
      : vi && Number(vi) <= 1.05
        ? `整场功率踩得非常均匀（VI ${vi}），脚下节奏收放得很稳。`
        : vi && Number(vi) > 1.12
          ? `VI ${vi} 变速拉扯较多，实际糖原消耗比均功看起来更高。`
          : `整场输出平稳，执行到位。`;
  const nextZh = isHistorical
    ? !avgHr && isSteadyEndurance
      ? `有氧底盘积累很稳；下次同类 ${durMin} 分钟 Z2 顺手戴心率带，就能一起盯解耦变化。`
      : `这场节奏控制得很好，后续同类课保持这个执行精度即可。`
    : a.countsAsQuality && recovery?.readinessZone === 'high_fatigue'
      ? `当前相对你底盘疲劳偏高，明天轻松 Z1 或全休，记得补足约 ${workKj} kcal 碳水与蛋白。`
      : a.countsAsQuality
        ? `48h 内不叠加第二场 Z4/Z5，明天按状态接 Z2 有氧没问题，今天补足约 ${workKj} kcal 碳水。`
        : `对你底盘来说恢复代价很低，正常吃够 ~${workKj} kcal 消耗，明天可直接上质量课或继续有氧。`;

  return {
    text: `定调：${verdictZh}\n观察：${readZh}\n衔接：${nextZh}`,
    model: 'rule-coach-fallback',
    live: false,
  };
}

