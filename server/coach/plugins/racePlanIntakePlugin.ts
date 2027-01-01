/**
 * Coach Plugin: Conversational Race/Block Plan Intake & Diagnosis.
 */
import {
  DETERMINISTIC_POWER_MODEL,
  filterLlmEligibleActivities,
  hasAnyStravaActivity,
  hasOnlyStravaActivities,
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
  WEEKDAY_ZH_LIST,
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
import { sanitizeRideReviewText } from './rideReviewAndBriefPlugin.ts';
import {
  extractExplicitWeekdayDurationRule,
  parseChineseWeekdayMentions,
} from './racePlanRevisePlugin.ts';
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

/**
 * Multi-turn conversational intake for AI Race Training Plan generation.
 * Understands rider goals, schedule constraints, travel/injury notes, indoor/outdoor habits,
 * and returns both a coaching response AND structured parameter updates for the plan builder.
 */
export async function chatForRacePlanIntake(params: {
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  currentInput: Partial<RacePlanInput>;
  ftp: number;
  weightKg: number;
  gender?: 'M' | 'F';
  recentActivities: ActivityRecord[];
  wellnessRecent?: WellnessSnapshot[];
  strengthActivities?: StrengthActivityRecord[];
  activePlan?: TrainingPlan | null;
  coachMemory?: CoachMemoryProfile | null;
  coachBrain?: CoachBrainState | null;
  customFuelPantry?: CustomFuelProduct[] | null;
  audit?: TrainingAudit30d;
  gpxRecommendations?: GpxSpecialtyRecommendation[];
  locale?: 'zh' | 'en';
}): Promise<{
  reply: string;
  extractedPatch: Partial<RacePlanInput>;
  patchSummary: string[];
  suggestedReplies: string[];
  stage: 'diagnose_and_align' | 'blueprint_ready';
  readyToGenerate: boolean;
  recommendGpxUpload?: boolean;
}> {
  const isEn = params.locale === 'en';
  const todayChina = new Date(Date.now() + 8 * 3600_000);
  const todayYmd = todayChina.toISOString().slice(0, 10);
  const weekdayZh = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][todayChina.getUTCDay()];
  const weekdayEn = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][todayChina.getUTCDay()];

  // HARD COMPLIANCE LOCK: Pure Strava API activities MUST NEVER enter external LLM prompts.
  const pureStravaUser = hasOnlyStravaActivities(params.recentActivities);
  const llmActivities = filterLlmEligibleActivities(params.recentActivities);
  const hasMixedStrava = !pureStravaUser && hasAnyStravaActivity(params.recentActivities);

  const userTurnsAll = params.messages.filter((m) => m.role === 'user');
  const latestUserForBrain = userTurnsAll[userTurnsAll.length - 1]?.content || '';
  const brainCtx = compileCoachContext({
    surface: 'plan_intake',
    todayYmd,
    ftp: params.ftp,
    weightKg: params.weightKg,
    gender: params.gender,
    activities: pureStravaUser ? params.recentActivities : llmActivities,
    wellnessRecent: params.wellnessRecent,
    strengthActivities: params.strengthActivities,
    customFuelPantry: params.customFuelPantry,
    coachMemory: params.coachMemory,
    coachBrain: params.coachBrain,
    userText: latestUserForBrain,
    locale: isEn ? 'en' : 'zh',
  });
  const intakePantryRuntime = createFuelPantryToolRuntime({
    pantry: resolveEffectiveFuelPantry(
      params.customFuelPantry,
      brainCtx.brain.facts?.['diet.fuel_pantry']?.structuredValue?.items,
      isEn ? 'en' : 'zh'
    ),
    ftp: params.ftp,
    weightKg: params.weightKg,
    locale: isEn ? 'en' : 'zh',
    allowWrite: false,
    coachBrain: brainCtx.brain,
    legacyMemory: params.coachMemory,
  });

  const gpx = params.currentInput.gpxProfile || null;
  const audit90 = params.audit || buildLast30DaysAudit(params.recentActivities, params.ftp, params.weightKg);
  const llmAudit = pureStravaUser
    ? null
    : hasMixedStrava
      ? buildLast30DaysAudit(llmActivities, params.ftp, params.weightKg)
      : audit90;
  const auditPromptText = llmAudit
    ? isEn
      ? formatEnAuditSummary(llmAudit)
      : formatAudit30dForPrompt(llmAudit)
    : '';
  const gpxPromptText = formatGpxProfileForPrompt(gpx, isEn ? 'en' : 'zh');
  const gpxRecText =
    params.gpxRecommendations && params.gpxRecommendations.length > 0
      ? [
          isEn
            ? '[Matched GPX Specialty Workouts (reference in blueprint)]'
            : '【系统已为该 GPX 路书匹配好的专项候选课程（策略确认后在课程概括中优先点名推荐）】',
          ...params.gpxRecommendations.map((r, i) =>
            isEn
              ? `  ${i + 1}. "${r.workout.name}" (${Math.round(r.workout.duration_seconds / 60)}m, NP ${Math.round(r.workout.normalized_power_pct * 100)}% FTP)`
              : `  ${i + 1}. [${r.badge}]「${r.workout.name}」（${Math.round(r.workout.duration_seconds / 60)}m，NP ${Math.round(
                  r.workout.normalized_power_pct * 100
                )}%FTP）— ${r.reason}`
          ),
        ].join('\n')
      : '';

  const userTurns = params.messages.filter((m) => m.role === 'user');
  const latestUser = userTurns[userTurns.length - 1]?.content || '';
  const explicitlyAbandonRace =
    /不比赛|放弃路书|取消比赛|不跑这场|改回纯短板|改成个人提升|no race|skip race|cancel race|drop gpx/i.test(
      latestUser
    );
  const explicitNoRace =
    /没有比赛|没比赛|无比赛|暂无比赛|近期没赛事|不参加比赛|不跑比赛|no upcoming race|no event/i.test(
      latestUser
    );
  const isPureInitialRoadbookAsk =
    Boolean(gpx) &&
    userTurns.length <= 1 &&
    !/冲站台|冲成绩|PB|稳健完赛|控瓦|每周\s*\d|月\s*\d+日|周[一二三四五六日天]|工作日|课程概括|podium|pacing|\b\d+\s*h\/?w|\bhours?\b/i.test(
      latestUser
    );

  const historyLines = params.messages
    .slice(-10)
    .map((m) =>
      isEn
        ? `${m.role === 'user' ? 'Athlete' : 'Coach'}: ${m.content.trim()}`
        : `${m.role === 'user' ? '车手' : 'AI教练'}：${m.content.trim()}`
    )
    .join('\n');

  const systemPrompt = isEn
    ? [
        'You are a gentle, perceptive, senior power-based personal cycling coach supporting 3 clear training modes:',
        '1. goalMode="weekly_free" (1-week flexible schedule): when the athlete just wants this week planned without a multi-week commitment. Extract weeklyFocus (balanced|endurance|climbing|threshold|recovery), hours & available days, give a crisp 7-day summary, and set stage="blueprint_ready", readyToGenerate=true.',
        '2. goalMode="improvement" (4–8 week limiter focus): focus on durationWeeks (4–8) and targetLimiter tied to the 90d profile; set readyToGenerate=true.',
        '3. goalMode="race" (segment PR / event prep):',
        '   - If hasGpx=false: gently recommend uploading the route .GPX file (for climb gradients, pacing, and 1:1 simulation) and set recommendGpxUpload=true; still set readyToGenerate=true if basic distance/elevation are clear.',
        '   - If hasGpx=true: on turn 1 use stage="diagnose_and_align", readyToGenerate=false to break down the key climbs, link to 90d strengths/limiters, and align aggressive PB vs steady pacing. Once aligned, use stage="blueprint_ready", readyToGenerate=true.',
        'Keep GPX active (goalMode="race") unless explicitly dropped. Cap hard quality at 2/week (allow back-to-back weekend block only when requested or habitual). Never fabricate metrics.',
        HUMAN_COACH_VOICE_CHARTER_EN,
        `Output ONLY strictly valid JSON (no markdown fences): {"stage":"diagnose_and_align | blueprint_ready","reply":"Concise English reply (70-140 words)","suggestedReplies":["2-3 short English quick replies"],"recommendGpxUpload":true|false,"extractedPatch":{"goalMode":"weekly_free|improvement|race","weeklyFocus":"balanced|endurance|climbing|threshold|recovery","targetLimiter":"sprint|anaerobic|vo2max|threshold|durability|climbing","durationWeeks":1..16,"raceName":"string","raceDate":"YYYY-MM-DD","raceType":"climb|gran_fondo|lake_endurance|criterium","distanceKm":number,"elevationM":number,"weeklyHours":3..25,"availableDays":[1..7],"strengthDays":[1..7],"weekendHardRide":boolean,"allowBackToBack":boolean,"coachNotes":"constraints only"},"patchSummary":["short English update labels"],"readyToGenerate":true|false}. ${EN_ONLY_GUARD}`,
      ].join('\n')
    : [
    '你是车手身边温和细腻、专业有松弛感的贴身功率骑行主教练，支持三种清晰、无负担的训练规划流派：',
    '1. 【goalMode="weekly_free" · 自由训练派（只排这一周 7 天）】：当车手只想安排这一周/本周的训练、不想绑长期周期时，保持轻松自由！直接提取本周可练星期、总时长和偏好（`weeklyFocus`: balanced|endurance|climbing|threshold|recovery），立即输出简明本周安排概括并将 `stage="blueprint_ready", readyToGenerate=true`（绝不追问比赛日期！）。',
    '2. 【goalMode="improvement" · 长期主义短板提升（4–8 周）】：当车手想系统补强某项能力短板时，聚焦 `durationWeeks`（4/6/8 周）与 `targetLimiter`，结合 90 天六维评估给出简洁阶段规划，`readyToGenerate=true`。',
    '3. 【goalMode="race" · 刷赛段 PR / 赛事备赛】：',
    '   - 若车手尚未上传 GPX（hasGpx=false）：在给出针对性策略的同时，**必须温和推荐车手上传该赛段或比赛的 `.GPX` 路书文件**（说明上传后可自动拆解坡度、预计爬升耗时与低踏频需求，匹配更精准的专项课与 1:1 模拟），并将 `recommendGpxUpload=true`；若车手已说明基本距离/爬升或想直接排，也可将 `readyToGenerate=true` 不强行卡住。',
    '   - 若车手刚上传 GPX（hasGpx=true）：先在步骤 1（`stage="diagnose_and_align", readyToGenerate=false`）拆解路书关键坡段/耗时 + 结合 90 天短板诊断 + 确认冲 PB 还是稳健完赛策略；车手确认策略后进入步骤 2（`stage="blueprint_ready", readyToGenerate=true`）给出阶段课程概括。',
    '硬性禁令与训练学底线：',
    '- 只要已上传 GPX（hasGpx=true），除非车手明确说“不跑这场/改自由排本周”，否则必须保持 `goalMode="race"`！',
    '- 不同目标必须有明确差异化训练抓手：长爬坡重低踏频坐姿阈值与爬坡耐力、绕圈赛重 30/15s 与 40/20s 出弯拉扯（绝不建议 3h 慢骑）、格兰芬多/环湖重低漂移耐力与后程抗衰减；减量保锋周严控赛前最后 72h（D-2 休补碳、D-1 仅 40m 开腿）。',
    '- **优先读取并尊重车手近 90 天骑行作息与时长分布偏好**（见下方【近 90 天个人骑行作息与时长分布偏好】）：若车手平时是“周中主力型”（如周中骑得多、周末只轻骑 1h）或“周末双日长骑型”（如周中每次 2h、周末两天合计 7–10h），在车手未主动要求改时间前，默认沿用其 90 天真实可骑日与周时长习惯，并在回复中自然点明已贴合其日常周中/周末节奏！',
    '- **严格服从下方【主私教大脑】画像诊断与全局纠错防误判规则**：若检测到“窗口边界污染防误判”（例如 50m 爬坡已稳在 99% FTP、仅因下坡溜车拉低 60m 均值），严禁把 60m 均值说成“耐力/续航短板”！在备赛切脉回复中务必报出车手近 90 天周均时长底盘、给出具体到周几的「单周节奏样板（如周二主强度、周三有氧+力量或先骑后练、周四高踏频排酸避开 DOMS、周六大组拉扯专项、周日车队户外按体感弹性替换不叠加）」以及距离比赛剩余周数的阶段推进安排！',
    '- 背靠背双日训练属于软策略：车手主动提出“周末连练两天 / 背靠背 / 只有六日能骑”或近 90 天本身就是周末双日长骑型时，支持双日负荷块并说明「Day1 主课 + Day2 疲劳态续航 + 随后留恢复日」；严禁连续 3 天高负荷。',
    '- `coachNotes` 只记录车手明确的策略或约束，绝不照抄提问句；严禁编造数据；回复温和有人情味、像资深主教练面对面和队员商量计划（120–240字）。',
    HUMAN_COACH_VOICE_CHARTER_ZH,
    '严格只输出合法 JSON 对象（不要 markdown 代码块）：',
    '{',
    '  "stage": "diagnose_and_align | blueprint_ready",',
    '  "reply": "清晰、克制、无废话的中文教练回复",',
    '  "suggestedReplies": ["2-3个简短可直接点击的中文快捷回复（10-22字）"],',
    '  "recommendGpxUpload": true或false（仅在刷赛段/备赛且当前尚未上传GPX时设为true）,',
    '  "extractedPatch": {',
    '    "goalMode": "weekly_free | improvement | race（可选）",',
    '    "weeklyFocus": "balanced | endurance | climbing | threshold | recovery（weekly_free可选）",',
    '    "targetLimiter": "sprint | anaerobic | vo2max | threshold | durability | climbing（可选）",',
    '    "durationWeeks": 1或4到8的整数（weekly_free为1，improvement为4-8）,',
    '    "raceName": "名称（可选）",',
    '    "raceDate": "YYYY-MM-DD（可选）",',
    '    "raceType": "climb | gran_fondo | lake_endurance | criterium（可选）",',
    '    "distanceKm": 数字（可选）,',
    '    "elevationM": 数字（可选）,',
    '    "weeklyHours": 数字 3-25（可选）,',
    '    "availableDays": [1到7整数数组，可选],',
    '    "strengthDays": [1到7整数数组，可选],',
    '    "weekendHardRide": true或false（可选）,',
    '    "allowBackToBack": true或false（仅当车手明确要周末背靠背连练或明确拒绝背靠背时设置）,',
    '    "coachNotes": "仅记录策略/时间/伤病约束"',
    '  },',
    '  "patchSummary": ["简短列出本轮更新的参数，无则 []"],',
    '  "readyToGenerate": true或false',
    '}',
  ].join('\n');

  const memoryPromptText = isEn
    ? formatEnCoachMemory(params.coachMemory)
    : formatCoachMemoryForPrompt(params.coachMemory);

  const userPrompt = [
    isEn ? `Today: ${todayYmd} (${weekdayEn})` : `今天日期：${todayYmd}（${weekdayZh}）`,
    isEn
      ? `Athlete: FTP ${params.ftp}W, weight ${params.weightKg}kg (${(params.ftp / Math.max(40, params.weightKg)).toFixed(2)} W/kg)`
      : `车手基础：FTP ${params.ftp}W，体重 ${params.weightKg}kg（${(params.ftp / Math.max(40, params.weightKg)).toFixed(2)} W/kg）`,
    isEn ? brainCtx.promptBriefEn : brainCtx.promptBriefZh,
    auditPromptText,
    gpxPromptText,
    gpxRecText,
    memoryPromptText,
    `${isEn ? 'Current draft' : '当前表单草稿'}：${JSON.stringify({
      goalMode: gpx && !explicitlyAbandonRace ? 'race' : params.currentInput.goalMode || 'race',
      targetLimiter: params.currentInput.targetLimiter,
      durationWeeks: params.currentInput.durationWeeks,
      raceName: params.currentInput.raceName,
      raceDate: params.currentInput.raceDate,
      raceType: params.currentInput.raceType,
      distanceKm: params.currentInput.distanceKm,
      elevationM: params.currentInput.elevationM,
      weeklyHours: params.currentInput.weeklyHours,
      availableDays: params.currentInput.availableDays,
      strengthDays: params.currentInput.strengthDays,
      weekendHardRide: params.currentInput.weekendHardRide,
      coachNotes: params.currentInput.coachNotes,
      hasGpx: Boolean(gpx),
    })}`,
    isPureInitialRoadbookAsk
      ? isEn
        ? '[Hint] Athlete just uploaded a GPX file — start with Stage 1 (diagnose_and_align): break down terrain, connect to 90d limiters, and confirm pacing strategy.'
        : '【本轮提示】车手刚上传路书要求解读，请先执行步骤 1（diagnose_and_align）：深度解读路书地形 + 结合 90 天短板诚实诊断相关性 + 沟通参赛策略（不要急着跳过沟通直接生成）。'
      : '',
    params.activePlan
      ? isEn
        ? `Existing plan: ${params.activePlan.input.raceName} (${params.activePlan.totalWeeks}w)`
        : `当前已有计划：${params.activePlan.input.raceName}（${params.activePlan.totalWeeks}周）`
      : '',
    `${isEn ? 'Conversation' : '对话记录'}：\n${historyLines}`,
  ]
    .filter(Boolean)
    .join('\n');

  const res = pureStravaUser
    ? { text: '', model: DETERMINISTIC_POWER_MODEL, live: false }
    : await callStepFunChat({
        system: systemPrompt,
        user: userPrompt,
        maxTokens: 3200,
        timeoutMs: 28000,
        reasoningEffort: 'low',
        tools: intakePantryRuntime.tools,
        onToolCall: intakePantryRuntime.execute,
      });

  const validTypes: RaceType[] = ['climb', 'gran_fondo', 'lake_endurance', 'criterium'];
  const validLimiters = ['sprint', 'anaerobic', 'vo2max', 'threshold', 'durability', 'climbing'] as const;
  const chatStimulus = parseFeedbackStimulusEmphasis(latestUser);
  const chatWeekdayRule = extractExplicitWeekdayDurationRule(latestUser, 165);
  const chatWdCapM = latestUser.match(
    /(?:工作日|周中)[^，。；\n]{0,18}?(?:不超过|最多|以内|上限|压缩到?|控制在|<=|≤)\s*(\d{2,3})\s*(?:m|min|分钟)/i
  );
  const chatWdCapHrM = latestUser.match(
    /(?:工作日|周中)[^，。；\n]{0,18}?(?:不超过|最多|以内|上限|压缩到?|控制在|<=|≤)\s*(\d+(?:\.\d+)?)\s*(?:h|小时)/i
  );
  const chatWdCapMin = chatWdCapM
    ? Number(chatWdCapM[1])
    : chatWdCapHrM
      ? Math.round(Number(chatWdCapHrM[1]) * 60)
      : null;

  const enrichIntakePatch = (patch: Partial<RacePlanInput>) => {
    const hp = audit90.habitProfile;
    if (hp && userTurns.length <= 1) {
      const userMentionedDays = parseChineseWeekdayMentions(latestUser).length >= 2;
      const userMentionedHours = /\d+(?:\.\d+)?\s*(?:个?小时|h\b)/i.test(latestUser);
      if (!userMentionedDays && !patch.availableDays && hp.inferredAvailableDays.length >= 2) {
        patch.availableDays = hp.inferredAvailableDays;
      }
      if (!userMentionedHours && !patch.weeklyHours && hp.typicalWeeklyHours >= 3.5) {
        patch.weeklyHours = hp.typicalWeeklyHours;
      }
    }
    if (explicitlyAbandonRace) {
      patch.gpxProfile = null;
      if (/这周|本周|这一周|只排一周|排一周|自由|随便排/.test(latestUser)) {
        patch.goalMode = 'weekly_free';
        patch.durationWeeks = 1;
      } else if (!patch.goalMode || patch.goalMode === 'race') {
        patch.goalMode = 'improvement';
      }
    } else if (!gpx && explicitNoRace && (!patch.goalMode || patch.goalMode === 'race')) {
      patch.goalMode = /这周|本周|这一周|只排一周|排一周|自由|随便排/.test(latestUser)
        ? 'weekly_free'
        : 'improvement';
    } else if (!gpx && params.currentInput.goalMode === 'improvement' && patch.goalMode === 'race') {
      const stripped = latestUser.replace(/(?:没有|没|无|不|暂无)[^，。；\n]{0,6}?(?:比赛|赛事)/g, '');
      if (!/比赛|赛事|参赛|备赛|赛段|刷坡|路书|gpx|\bpr\b/i.test(stripped)) {
        patch.goalMode = 'improvement';
      }
    }
    const effectiveMode = patch.goalMode || params.currentInput.goalMode;
    if (effectiveMode === 'improvement' && (!patch.durationWeeks || patch.durationWeeks < 2)) {
      const wkM = latestUser.match(/([2-9]|1[0-6])\s*(?:个)?周/);
      if (wkM) {
        patch.durationWeeks = Number(wkM[1]);
      }
    }
    if (chatStimulus?.isGlobal && !patch.stimulusEmphasis) {
      patch.stimulusEmphasis = chatStimulus.emphasis;
    }
    if (
      chatWeekdayRule &&
      chatWeekdayRule.isRecurring &&
      !chatWeekdayRule.removeOverride &&
      chatWeekdayRule.durationMin >= 25
    ) {
      patch.weekdayOverrides = {
        ...(params.currentInput.weekdayOverrides || {}),
        ...(patch.weekdayOverrides || {}),
        [chatWeekdayRule.weekday]: {
          durationMin: chatWeekdayRule.durationMin,
          focus: chatWeekdayRule.focus,
          progressiveDuration: chatWeekdayRule.progressiveDuration,
          label: `${WEEKDAY_ZH_LIST[chatWeekdayRule.weekday]}定制 ${
            chatWeekdayRule.durationMin >= 120 && chatWeekdayRule.durationMin % 60 === 0
              ? `${chatWeekdayRule.durationMin / 60}h`
              : `${chatWeekdayRule.durationMin}m`
          }`,
        },
      };
      if (patch.availableDays && !patch.availableDays.includes(chatWeekdayRule.weekday)) {
        patch.availableDays = [...patch.availableDays, chatWeekdayRule.weekday].sort((a, b) => a - b);
      }
    }
    if (chatWdCapMin && chatWdCapMin >= 30 && chatWdCapMin <= 120) {
      const capClause = `工作日单次 ≤${chatWdCapMin}m`;
      if (!patch.coachNotes) {
        patch.coachNotes = capClause;
      } else if (!/(?:工作日|周中).*\d+/.test(patch.coachNotes)) {
        patch.coachNotes = `${patch.coachNotes}；${capClause}`.slice(0, 260);
      }
    }
    // Deterministic strength day & weekend group ride extraction so structured patches never drop!
    const detMem = extractDeterministicMemoryOps({
      userMessage: latestUser,
      todayYmd,
      existingStrengthDays: patch.strengthDays || params.currentInput.strengthDays,
      sourcePlugin: 'plugin:plan-intake',
    });
    if (detMem.legacyPatch.strengthDays?.length && !patch.strengthDays?.length) {
      patch.strengthDays = detMem.legacyPatch.strengthDays;
    }
    if (/周[六日天].{0,10}(?:团练|车队|拉练|户外)/i.test(latestUser) && patch.weekendHardRide === undefined) {
      patch.weekendHardRide = true;
    }
    return patch;
  };

  if (res.live && res.text) {
    try {
      const cleaned = res.text.replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
      const firstBrace = cleaned.indexOf('{');
      const lastBrace = cleaned.lastIndexOf('}');
      if (firstBrace >= 0 && lastBrace > firstBrace) {
        const parsed = JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
        const rawPatch = parsed.extractedPatch && typeof parsed.extractedPatch === 'object' ? parsed.extractedPatch : {};
        const patch: Partial<RacePlanInput> = {};
        if (
          rawPatch.goalMode === 'race' ||
          rawPatch.goalMode === 'improvement' ||
          rawPatch.goalMode === 'weekly_free'
        ) {
          if (!(gpx && !explicitlyAbandonRace && rawPatch.goalMode !== 'race')) {
            patch.goalMode = rawPatch.goalMode;
          }
        }
        const validWeeklyFocuses = ['balanced', 'endurance', 'climbing', 'threshold', 'recovery'] as const;
        if ((validWeeklyFocuses as readonly string[]).includes(rawPatch.weeklyFocus)) {
          patch.weeklyFocus = rawPatch.weeklyFocus;
        }
        if ((validLimiters as readonly string[]).includes(rawPatch.targetLimiter)) {
          patch.targetLimiter = rawPatch.targetLimiter;
        }
        if (typeof rawPatch.durationWeeks === 'number' && rawPatch.durationWeeks >= 1 && rawPatch.durationWeeks <= 16) {
          patch.durationWeeks = Math.round(rawPatch.durationWeeks);
        }
        if (typeof rawPatch.raceName === 'string' && rawPatch.raceName.trim()) {
          if (!gpx || rawPatch.raceName.trim() !== params.currentInput.raceName) {
            patch.raceName = rawPatch.raceName.trim().slice(0, 44);
          }
        }
        if (typeof rawPatch.raceDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rawPatch.raceDate.trim())) {
          let candidateDate = rawPatch.raceDate.trim();
          // Guard against December -> January/February year-rollover mistakes by LLMs (e.g. outputting 2026-02-09 on 2026-12-29)
          if (candidateDate <= todayYmd) {
            const [yStr, mStr, dStr] = candidateDate.split('-');
            const rolled = `${Number(yStr) + 1}-${mStr}-${dStr}`;
            const diffDays = Math.round((Date.parse(rolled) - Date.parse(todayYmd)) / 86400000);
            if (diffDays >= 7 && diffDays <= 365) {
              candidateDate = rolled;
            } else {
              candidateDate = '';
            }
          }
          if (candidateDate) {
            patch.raceDate = candidateDate;
          }
        }
        if (validTypes.includes(rawPatch.raceType)) {
          patch.raceType = rawPatch.raceType;
        }
        if (typeof rawPatch.distanceKm === 'number' && rawPatch.distanceKm >= 5 && rawPatch.distanceKm <= 600) {
          patch.distanceKm = Math.round(rawPatch.distanceKm);
        }
        if (typeof rawPatch.elevationM === 'number' && rawPatch.elevationM >= 0 && rawPatch.elevationM <= 10000) {
          patch.elevationM = Math.round(rawPatch.elevationM);
        }
        if (typeof rawPatch.weeklyHours === 'number' && rawPatch.weeklyHours >= 3 && rawPatch.weeklyHours <= 25) {
          patch.weeklyHours = Math.round(rawPatch.weeklyHours * 2) / 2;
        }
        if (Array.isArray(rawPatch.availableDays)) {
          const days = Array.from(
            new Set(rawPatch.availableDays.map(Number).filter((d: number) => Number.isInteger(d) && d >= 1 && d <= 7))
          ).sort((a, b) => a - b) as number[];
          if (days.length >= 2) patch.availableDays = days;
        }
        if (Array.isArray(rawPatch.strengthDays)) {
          patch.strengthDays = Array.from(
            new Set(rawPatch.strengthDays.map(Number).filter((d: number) => Number.isInteger(d) && d >= 1 && d <= 7))
          ).sort((a, b) => a - b) as number[];
        }
        if (typeof rawPatch.weekendHardRide === 'boolean') {
          patch.weekendHardRide = rawPatch.weekendHardRide;
        }
        if (typeof rawPatch.allowBackToBack === 'boolean') {
          patch.allowBackToBack = rawPatch.allowBackToBack;
        }
        if (
          typeof rawPatch.coachNotes === 'string' &&
          rawPatch.coachNotes.trim() &&
          !/^结合我(?:刚)?上传的/.test(rawPatch.coachNotes.trim())
        ) {
          patch.coachNotes = rawPatch.coachNotes.trim().slice(0, 260);
        }

        const stage: 'diagnose_and_align' | 'blueprint_ready' =
          parsed.stage === 'blueprint_ready' || (!isPureInitialRoadbookAsk && Boolean(parsed.readyToGenerate))
            ? 'blueprint_ready'
            : 'diagnose_and_align';
        const readyToGenerate = stage === 'blueprint_ready';

        const patchSummary = Array.isArray(parsed.patchSummary)
          ? parsed.patchSummary
              .map((x: any) => String(x).trim())
              .filter((s: string) => Boolean(s) && !(gpx && !explicitlyAbandonRace && /个人短板提升模式/.test(s)))
              .slice(0, 6)
          : [];
        const suggestedReplies = Array.isArray(parsed.suggestedReplies)
          ? parsed.suggestedReplies.map((x: any) => String(x).trim()).filter(Boolean).slice(0, 3)
          : [];
        const reply =
          typeof parsed.reply === 'string' && parsed.reply.trim()
            ? sanitizeRideReviewText(parsed.reply.trim())
            : isEn
              ? 'Got your route and 90-day profile. Tell me your target pacing and weekly hours and I will outline the plan.'
              : '已读取你的路书与近 90 天训练数据，请告诉我这场的目标定位和每周可用时长，我先为你整理课程概括。';

        const effectiveGoalAfterPatch =
          enrichIntakePatch(patch).goalMode || params.currentInput.goalMode || 'weekly_free';
        const wantsGpxPrompt =
          !gpx &&
          !explicitlyAbandonRace &&
          (Boolean(parsed.recommendGpxUpload) ||
            effectiveGoalAfterPatch === 'race' ||
            /刷赛段|刷段|刷坡|赛段|PR|比赛|备赛|格兰芬多|爬坡赛|计时赛|ITT|segment|race|event|gran\s*fondo|climb/i.test(
              latestUser
            ));

        return {
          reply,
          extractedPatch: patch,
          patchSummary,
          suggestedReplies,
          stage,
          readyToGenerate,
          recommendGpxUpload: wantsGpxPrompt,
        };
      }
    } catch {
      // fall through to rich deterministic roadbook & strategy coach fallback below
    }
  }

  // Rich deterministic fallback: NEVER discards GPX into improvement mode and ALWAYS genuinely analyzes GPX + 90d ability!
  const patch: Partial<RacePlanInput> = {};
  const summary: string[] = [];
  const ab = audit90.abilityProfile;
  const w90 = audit90.window90d;

  const hMatch = latestUser.match(/(?:每周\D{0,4}|weekly\D{0,4}|~)?(\d+(?:\.\d+)?)\s*(?:小时|h\/?w|hrs?|hours?|h\b)/i);
  if (hMatch) {
    patch.weeklyHours = Math.max(3, Math.min(25, parseFloat(hMatch[1])));
    summary.push(isEn ? `${patch.weeklyHours} h/wk` : `每周 ${patch.weeklyHours}h`);
  }
  const kmMatch = !gpx ? latestUser.match(/(\d{2,3})\s*(?:km|公里)/i) : null;
  if (kmMatch) {
    patch.distanceKm = parseInt(kmMatch[1], 10);
    summary.push(isEn ? `${patch.distanceKm} km` : `距离 ${patch.distanceKm}km`);
  }
  const elevMatch = !gpx ? latestUser.match(/(?:爬升|elev(?:ation)?|\+)\D{0,3}(\d{2,4})\s*(?:m|米)?/i) : null;
  if (elevMatch) {
    patch.elevationM = parseInt(elevMatch[1], 10);
    summary.push(isEn ? `+${patch.elevationM} m` : `爬升 ${patch.elevationM}m`);
  }
  if (/无团练|不团练|自己练|单刷|no group ride|solo/i.test(latestUser)) {
    patch.weekendHardRide = false;
    summary.push(isEn ? 'Solo weekends' : '关闭周末团练替换');
  } else if (/团练|车队拉练|跟大集团|group ride/i.test(latestUser)) {
    patch.weekendHardRide = true;
    summary.push(isEn ? 'Weekend group ride replace' : '开启周末团练自动替换');
  }

  if (isEn) {
    const avgWkH = w90?.avgWeeklyHours ?? audit90.avgWeeklyHours;
    if (gpx && !explicitlyAbandonRace) {
      const keyClimb = gpx.climbs.length > 0 ? [...gpx.climbs].sort((a, b) => b.gainM - a.gainM)[0] : null;
      const estTimeText = `${Math.floor(gpx.estimatedFinishMin / 60)}h ${gpx.estimatedFinishMin % 60}m`;
      const hasStrategy = userTurns.length >= 2 || /pb|pr|podium|steady|pace|hours|h\/w|60/i.test(latestUser);
      if (!hasStrategy) {
        return {
          reply: `Route Breakdown: "${gpx.routeName}" is ${gpx.distanceKm} km / +${gpx.elevationGainM} m (est. ${estTimeText}, ~${gpx.estimatedWorkKj} kJ)${keyClimb ? `, with the decisive climb at km ${keyClimb.startKm} (${keyClimb.lengthKm}km @ ${keyClimb.avgGradePct}%, est. ${keyClimb.estMinutes} min)` : ''}. Your 90d baseline averages ${avgWkH} h/wk${ab ? ` (strength: ${DIM_EN_SHORT[ab.strength.key] || ab.strength.key}, #1 limiter: ${DIM_EN_SHORT[ab.limiter.key] || ab.limiter.key})` : ''}. Before I draft the blueprint: are you targeting an aggressive PB or steady pacing, and how many hours/week can you ride?`,
          extractedPatch: { goalMode: 'race' },
          patchSummary: [],
          suggestedReplies: [
            'Target PB — prioritize decisive climb specificity, 8–10 h/wk',
            'Steady pacing — endurance durability, ≤60 min weekdays',
            'Go ahead and outline the phase blueprint',
          ],
          stage: 'diagnose_and_align',
          readyToGenerate: false,
          recommendGpxUpload: false,
        };
      }
      const isAgg = /pb|pr|podium|attack|aggressive/i.test(latestUser);
      patch.goalMode = 'race';
      patch.coachNotes = isAgg ? 'Aggressive PB / climb-specific focus' : 'Steady pacing & durability focus';
      return {
        reply: `Blueprint ready for "${gpx.routeName}" (${patch.coachNotes}): Base phase builds aerobic capacity and Sweet Spot TiZ; Build phase runs 2 spaced quality sessions/wk targeting key climb demands without stacking; Peak/Taper adds route simulation and drops volume in the final 7 days while keeping short openers. Click Generate whenever you're ready.`,
        extractedPatch: patch,
        patchSummary: [patch.coachNotes],
        suggestedReplies: [
          'Cap weekday rides at 60 minutes',
          'Set weekly volume to 8 hours',
        ],
        stage: 'blueprint_ready',
        readyToGenerate: true,
        recommendGpxUpload: false,
      };
    }

    const enRaceWords = !explicitlyAbandonRace && /segment|pr\b|race|event|gran\s*fondo|climb\s*race|crit|itt|time\s*trial/i.test(latestUser);
    const enImpWords = /limiter|improv|long[- ]term|weakness/i.test(latestUser) || (/[4-8]\s*w(?:eeks?)?/i.test(latestUser) && !enRaceWords);
    const enWeekly = (/this week|one week|1 week|7 days|flexible|free/i.test(latestUser) && !enRaceWords && !enImpWords) || (params.currentInput.goalMode === 'weekly_free' && !enRaceWords && !enImpWords);
    if (enWeekly) {
      patch.goalMode = 'weekly_free';
      patch.durationWeeks = 1;
      patch.weeklyFocus = /recover|easy|tired/i.test(latestUser)
        ? 'recovery'
        : /climb/i.test(latestUser)
          ? 'climbing'
          : /threshold|ftp/i.test(latestUser)
            ? 'threshold'
            : /endurance|long/i.test(latestUser)
              ? 'endurance'
              : 'balanced';
      patch.raceName = `This Week — ${patch.weeklyFocus}`;
      return {
        reply: `All set for a flexible 7-day plan tuned to your recent ${avgWkH} h/wk baseline, keeping at least 48h between hard efforts. Click Generate to build your week — you can adjust any single day afterward.`,
        extractedPatch: patch,
        patchSummary: [...summary, 'Flexible 1-week plan'],
        suggestedReplies: ['Cap weekday sessions at 60 min', 'Make it an easy recovery week'],
        stage: 'blueprint_ready',
        readyToGenerate: true,
        recommendGpxUpload: false,
      };
    }
    if (!enRaceWords || enImpWords) {
      patch.goalMode = 'improvement';
      const wkM = latestUser.match(/([4-8])\s*w(?:eeks?)?/i);
      patch.durationWeeks = wkM ? parseInt(wkM[1], 10) : Math.min(8, Math.max(4, params.currentInput.durationWeeks || 6));
      if (/sprint/i.test(latestUser)) patch.targetLimiter = 'sprint';
      else if (/anaerobic/i.test(latestUser)) patch.targetLimiter = 'anaerobic';
      else if (/vo2/i.test(latestUser)) patch.targetLimiter = 'vo2max';
      else if (/threshold|ftp|sweet/i.test(latestUser)) patch.targetLimiter = 'threshold';
      else if (/climb/i.test(latestUser)) patch.targetLimiter = 'climbing';
      else if (/durab|endur/i.test(latestUser)) patch.targetLimiter = 'durability';
      else patch.targetLimiter = params.currentInput.targetLimiter || ab?.limiter.key || 'threshold';
      return {
        reply: `Locked in a ${patch.durationWeeks}-week ${DIM_EN_SHORT[patch.targetLimiter] || 'Threshold'} limiter block anchored to your ${avgWkH} h/wk base: 2 quality stimuli per week + 1 steady endurance ride, tapering in the final week for a clean re-test.`,
        extractedPatch: patch,
        patchSummary: [...summary, `${patch.durationWeeks}-week limiter focus`],
        suggestedReplies: ['Switch to 4 weeks, ≤60 min weekdays', 'Set volume to 8 h/wk with a long weekend ride'],
        stage: 'blueprint_ready',
        readyToGenerate: true,
        recommendGpxUpload: false,
      };
    }
    patch.goalMode = 'race';
    if (/climb|hill/i.test(latestUser)) patch.raceType = 'climb';
    else if (/fondo/i.test(latestUser)) patch.raceType = 'gran_fondo';
    else if (/crit/i.test(latestUser)) patch.raceType = 'criterium';
    else if (/flat|lake|itt|time\s*trial/i.test(latestUser)) patch.raceType = 'lake_endurance';
    return {
      reply: `Switched to Event / Segment PR mode. Upload a .GPX route file so I can break down every climb gradient, pacing target, and low-cadence demand for your ${params.ftp}W / ${params.weightKg}kg profile — or share approximate distance/elevation and click Generate.`,
      extractedPatch: patch,
      patchSummary: [...summary, 'Event / Segment PR mode'],
      suggestedReplies: ['12km climb, +750m, PB in 4 weeks', 'Weekday cap 60 min, long weekend ride'],
      stage: 'blueprint_ready',
      readyToGenerate: true,
      recommendGpxUpload: true,
    };
  }

  // GPX Roadbook-Aware Fallback (Stage 1: Diagnose & Align Strategy -> Stage 2: Course Blueprint)
  if (gpx && !explicitlyAbandonRace) {
    const isItt = /(?:^|[^a-z])i?tt(?:[^a-z]|$)|计时赛|个人计时|单飞计时/i.test(gpx.routeName);
    const keyClimb = gpx.climbs.length > 0 ? [...gpx.climbs].sort((a, b) => b.gainM - a.gainM)[0] : null;
    const estH = Math.floor(gpx.estimatedFinishMin / 60);
    const estM = gpx.estimatedFinishMin % 60;
    const estTimeText = estH > 0 ? `${estH}h ${estM}m` : `${estM} 分钟`;
    const avgWkH = w90?.avgWeeklyHours ?? audit90.avgWeeklyHours;
    const hasStrategyAnswer =
      userTurns.length >= 2 ||
      /冲站台|冲成绩|PB|稳健完赛|激进|控瓦|课程概括|每周\s*\d|工作日/i.test(latestUser);

    if (!hasStrategyAnswer) {
      const terrainLine = isItt
        ? `「${gpx.routeName}」是一场 ${gpx.distanceKm} km / ↗${gpx.elevationGainM} m 的个人计时赛（ITT，预计完赛约 ${estTimeText}、~${gpx.estimatedWorkKj} kJ）。全程单飞无跟风，胜负完全取决于可持续阈值稳态（TTE）、气动姿势下的功率保留率与均匀负分段控瓦。`
        : keyClimb
          ? `「${gpx.routeName}」全长 ${gpx.distanceKm} km / ↗${gpx.elevationGainM} m（预计完赛约 ${estTimeText}、~${gpx.estimatedWorkKj} kJ），识别到 ${gpx.climbs.length} 段核心爬坡，决胜坡位于 km ${keyClimb.startKm}（${keyClimb.lengthKm}km @ ${keyClimb.avgGradePct}%，按你 ${params.ftp}W/${params.weightKg}kg 约需 ${keyClimb.estMinutes} 分钟 @ ${Math.round(keyClimb.targetPctFtp * 100)}%FTP）。`
          : `「${gpx.routeName}」全长 ${gpx.distanceKm} km / ↗${gpx.elevationGainM} m（${gpx.terrainArchetype}，预计完赛约 ${estTimeText}、~${gpx.estimatedWorkKj} kJ），全程无超长高山坡，核心在于稳定高巡航与后程抗衰减。`;

      const limRelLine = ab
        ? isItt && (ab.limiter.key === 'sprint' || ab.limiter.key === 'anaerobic')
          ? `你近 90 天周均 ${avgWkH}h，优势在「${ab.strength.shortLabel}」（Top ${Math.max(1, Math.round(100 - ab.strength.percentile))}%）；虽然第一短板是「${ab.limiter.shortLabel}」，但在单飞 ITT 中冲刺权重极低，真正决定你名次的是 20–60 分钟稳态阈值与气动姿势输出。`
          : `你近 90 天周均 ${avgWkH}h，优势在「${ab.strength.shortLabel}」，第一短板为「${ab.limiter.label}」。针对这条路书，建议在夯实赛道专项输出的同时适度补强短板，避免中后程掉速。`
        : `按你当前 ${params.ftp}W（${(params.ftp / Math.max(40, params.weightKg)).toFixed(2)} W/kg）基准，完全有能力打磨出高质量的赛段配速。`;

      const askLine = isItt
        ? `在出课程概括前，先和你对齐两件事：\n1) 目标策略：这场 ITT 你想冲站台/刷 PB（激进压榨 95–102% FTP 巡航），还是稳健控瓦安全完赛？\n2) 备赛条件：比赛具体哪天、每周能练几小时？有没有 TT 休息把/低趴气动姿势需要专项适应？`
        : `在出课程概括前，先和你确认两件事：\n1) 目标策略：这场你想冲成绩/刷 PB，还是按稳健控瓦配速完赛？\n2) 时间安排：比赛日期、每周可练几小时？工作日单次时长有没有上限（比如最多 60 分钟）？`;

      return {
        reply: `【路书地形拆解】\n${terrainLine}\n\n【结合近 90 天能力诊断】\n${limRelLine}\n\n【先确认你的参赛策略】\n${askLine}`,
        extractedPatch: { goalMode: 'race' },
        patchSummary: [],
        suggestedReplies: isItt
          ? [
              '冲成绩/刷 PB：主攻阈值稳态与气动姿势，每周练 8–10h',
              '稳健控瓦完赛：保后程不掉瓦，工作日单次 ≤60 分钟',
              '直接按冲 PB 策略给我出课程概括',
            ]
          : [
              '冲成绩/刷 PB：重点攻决胜坡专项，每周练 8–10h',
              '稳健完赛优先：重有氧耐力与补碳，工作日 ≤60 分钟',
              '直接按这个路书给我出阶段课程概括',
            ],
        stage: 'diagnose_and_align',
        readyToGenerate: false,
        recommendGpxUpload: false,
      };
    }

    // Stage 2 GPX Blueprint Fallback
    const isAggressive = /冲|PB|站台|激进|突破/.test(latestUser);
    const strategyTag = isAggressive ? '冲成绩 / PB 专项强化策略' : '稳健控瓦 / 抗衰减完赛策略';
    patch.goalMode = 'race';
    patch.coachNotes = `${strategyTag}${/60|一小时|1小时/.test(latestUser) ? '；工作日单次 ≤60m' : ''}${
      /TT|气动|休息把/.test(latestUser) ? '；加入气动/休息把姿势适应' : ''
    }`;
    summary.push(strategyTag);
    const topRecNames = (params.gpxRecommendations || [])
      .slice(0, 3)
      .map((r) => `「${r.workout.name}」(${r.badge})`)
      .join('、');

    return {
      reply: `【策略已对齐】${gpx.routeName} — ${strategyTag}。\n\n【阶段与课程概括】\n• 基础容量期：稳住有氧底盘 + 甜区 Time-in-Zone 延展，打牢持续做功底座；\n• 专项强化期：每周 2 次高质量专项（${
        isItt
          ? '稳态阈值 2×20m / 3×15m + 气动姿势 Over-Under 控瓦'
          : '决胜坡阈值/低踏频扭矩 + 陡坡防拉爆间歇'
      }），严守两质量刺激不叠加；\n• 赛前模拟与减量：排入 ${
        topRecNames || 'GPX 1:1 全程赛道模拟课'
      } 实战演练配速与补碳，赛前 7 天降量保锋。\n\n如果这份课程概括方向没问题，直接点击下方按钮生成完整逐日课表；还想调整每周时长或重点随时告诉我。`,
      extractedPatch: patch,
      patchSummary: summary,
      suggestedReplies: [
        '周中工作日压缩到 60 分钟以内',
        '帮我把每周训练量定在 8 小时并更新概括',
      ],
      stage: 'blueprint_ready',
      readyToGenerate: true,
      recommendGpxUpload: false,
    };
  }

  // Non-GPX Fallback: 1) Weekly Free (1 week), 2) Personal Limiter (4-8 weeks), 3) Segment PR / Race (proactively recommend GPX!)
  const explicitRaceWords =
    !explicitlyAbandonRace &&
    /刷赛段|刷段|刷坡|赛段|PR|破纪录|比赛|备赛|大组赛|公路赛|赛事|格兰芬多|fondo|爬坡赛|绕圈|计时赛|itt/i.test(latestUser);
  const explicitImprovementWords =
    /个人提升|不比赛|纯短板|短板|长期主义/i.test(latestUser) ||
    (/[4-8]\s*周/.test(latestUser) && !explicitRaceWords);
  const mentionsWeeklyFree =
    (/这周|本周|这一周|只排一周|排一周|自由训练|随便排|先排7天/.test(latestUser) &&
      !explicitRaceWords &&
      !explicitImprovementWords) ||
    (params.currentInput.goalMode === 'weekly_free' &&
      !explicitRaceWords &&
      !explicitImprovementWords);
  const mentionsSegmentOrRace =
    !explicitlyAbandonRace &&
    (explicitRaceWords || (params.currentInput.goalMode === 'race' && !explicitImprovementWords));

  const parsedDays = parseChineseWeekdayMentions(latestUser);
  if (parsedDays.length >= 2) {
    patch.availableDays = parsedDays.sort((a, b) => a - b);
    summary.push(`可骑日 ${patch.availableDays.map((d) => WEEKDAY_ZH_LIST[d]).join('/')}`);
  }
  enrichIntakePatch(patch);

  if (mentionsWeeklyFree) {
    patch.goalMode = 'weekly_free';
    patch.durationWeeks = 1;
    if (/恢复|排酸|累|轻松/.test(latestUser)) {
      patch.weeklyFocus = 'recovery';
      patch.raceName = '本周主动恢复排酸';
    } else if (/爬坡|长坡|低踏频/.test(latestUser)) {
      patch.weeklyFocus = 'climbing';
      patch.raceName = '本周爬坡专项训练';
    } else if (/阈值|甜区|FTP/i.test(latestUser)) {
      patch.weeklyFocus = 'threshold';
      patch.raceName = '本周阈值推进训练';
    } else if (/有氧|耐力|长骑/.test(latestUser)) {
      patch.weeklyFocus = 'endurance';
      patch.raceName = '本周稳态有氧训练';
    } else {
      patch.weeklyFocus = 'balanced';
      patch.raceName = '本周自由训练安排';
    }
    summary.push('本周自由排课（1周）');

    return {
      reply: `没问题，我们就只排**这一周（7天）**，灵活无负担！已结合你近期状态（近 90 天周均 ${
        w90?.avgWeeklyHours ?? audit90.avgWeeklyHours
      }h）对齐好本周侧重点${summary.length ? `（${summary.join(' · ')}）` : ''}，质量课之间会自动留足 ≥48h 恢复。直接点击下方按钮就能生成本周课表。`,
      extractedPatch: patch,
      patchSummary: summary,
      suggestedReplies: [
        '周中单次控制在 60 分钟以内',
        '这周偏累，改成轻松有氧恢复为主',
      ],
      stage: 'blueprint_ready',
      readyToGenerate: true,
      recommendGpxUpload: false,
    };
  }

  if (!mentionsSegmentOrRace || (explicitImprovementWords && !explicitRaceWords)) {
    patch.goalMode = 'improvement';
    const wkM = latestUser.match(/([4-8])\s*周/);
    patch.durationWeeks = wkM ? parseInt(wkM[1], 10) : Math.min(8, Math.max(4, params.currentInput.durationWeeks || 6));
    if (/冲刺/.test(latestUser)) patch.targetLimiter = 'sprint';
    else if (/无氧/.test(latestUser)) patch.targetLimiter = 'anaerobic';
    else if (/vo2|摄氧/i.test(latestUser)) patch.targetLimiter = 'vo2max';
    else if (/阈值|甜区|ftp/i.test(latestUser)) patch.targetLimiter = 'threshold';
    else if (/爬坡/.test(latestUser)) patch.targetLimiter = 'climbing';
    else if (/耐久|衰减|长距离/.test(latestUser)) patch.targetLimiter = 'durability';
    else patch.targetLimiter = params.currentInput.targetLimiter || audit90.abilityProfile?.limiter.key || 'threshold';
    summary.push(`${patch.durationWeeks} 周短板提升`);

    return {
      reply: `咱们接下来 **${patch.durationWeeks} 周** 就专注把你的短板往上顶一顶（结合你近 90 天周均 ${
        w90?.avgWeeklyHours ?? audit90.avgWeeklyHours
      }h 的底子${ab ? `，优先补强「${ab.limiter.shortLabel}」` : ''}）。每周留 2 次间隔开的重点课 + 1 次舒服的耐力长骑，最后一周稍微收点量做复测验收。可以直接点下方生成课表，或者跟我说说哪几天方便骑。`,
      extractedPatch: patch,
      patchSummary: summary,
      suggestedReplies: [
        '改成 4 周紧凑突破，工作日 ≤60 分钟',
        '每周练 8 小时，周末保留一次长骑',
      ],
      stage: 'blueprint_ready',
      readyToGenerate: true,
      recommendGpxUpload: false,
    };
  }

  // Segment PR / Race mode without GPX -> align archetype AND proactively recommend uploading GPX!
  patch.goalMode = 'race';
  if (/爬坡|长坡|爬山|刷坡|刷段|赛段|PR/i.test(latestUser)) {
    patch.raceType = 'climb';
    summary.push('爬坡赛段 / PR 模式');
  } else if (/格兰芬多|fondo|百公里/i.test(latestUser)) {
    patch.raceType = 'gran_fondo';
    summary.push('格兰芬多模式');
  } else if (/环湖|平路|耐力|itt|计时/i.test(latestUser)) {
    patch.raceType = 'lake_endurance';
    summary.push('巡航 / ITT 模式');
  } else if (/绕圈|平路冲刺|拉扯/i.test(latestUser)) {
    patch.raceType = 'criterium';
    summary.push('起伏绕圈模式');
  }

  return {
    reply: `已切到**刷赛段 / 赛事备赛模式**${summary.length ? `（${summary.join('、')}）` : ''}。\n\n💡 **推荐上传该赛段或比赛的 \`.GPX\` 路书文件**：上传后我能直接拆解每段坡度、按你当前 ${params.ftp}W/${params.weightKg}kg 测算真实爬升耗时与低踏频需求，匹配更精准的专项课和 1:1 全程模拟。如果手头暂时没有 GPX，也可以直接告诉我大致距离爬升或点击下方生成。`,
    extractedPatch: patch,
    patchSummary: summary,
    suggestedReplies: [
      '赛段约 12km 爬升 750m，想在 4 周内刷 PB',
      '工作日单次 ≤60 分钟，周末可以长距离拉练',
    ],
    stage: 'blueprint_ready',
    readyToGenerate: true,
    recommendGpxUpload: true,
  };
}

