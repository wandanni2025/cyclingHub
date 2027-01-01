/**
 * Coach Plugin: Real-Time Daily Workout Prescription & Dynamic Adjustment.
 */
import {
  DETERMINISTIC_POWER_MODEL,
  filterLlmEligibleActivities,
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

/**
 * Daily On-Demand AI Coach ("今天练什么 / 动态调课"):
 * Reads past-30d audit, user's persistent Coach Memory, today's scheduled workout (if any),
 * and real-time life/body signals (sleep, HRV, leg soreness, period, tight time, outdoor ride),
 * then picks 1-2 matching workouts from the real 956-workout catalog with a 1-10 difficulty rating
 * and empathetic, guilt-free rationale.
 */
export async function generateTodayCoachDecision(params: {
  ftp: number;
  weightKg: number;
  gender?: 'M' | 'F';
  recentActivities: ActivityRecord[];
  wellnessRecent?: WellnessSnapshot[];
  strengthActivities?: StrengthActivityRecord[];
  scheduledWorkouts?: ScheduledWorkoutItem[];
  activePlan?: TrainingPlan | null;
  coachMemory?: CoachMemoryProfile | null;
  coachBrain?: CoachBrainState | null;
  customFuelPantry?: CustomFuelProduct[] | null;
  todayPlannedTitle?: string | null;
  todayPlannedPurpose?: string | null;
  quickTags: string[];
  userNote: string;
  availableMin?: number | null;
  candidates: Workout[];
  todayYmd?: string;
  locale?: 'zh' | 'en';
}): Promise<TodayCoachRecommendation> {
  const isEn = params.locale === 'en';
  const todayChina = new Date(Date.now() + 8 * 3600_000);
  const todayYmd = params.todayYmd || todayChina.toISOString().slice(0, 10);
  const weekdayZh = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][todayChina.getUTCDay()];
  const weekdayEn = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][todayChina.getUTCDay()];

  const pureStravaUser = hasOnlyStravaActivities(params.recentActivities);
  const llmActivities = filterLlmEligibleActivities(params.recentActivities);
  const contextActivities = pureStravaUser ? params.recentActivities : llmActivities;

  const signalStr = [...params.quickTags, params.userNote.trim()].filter(Boolean).join('；');
  const brainCtx = compileCoachContext({
    surface: 'today_adjust',
    todayYmd,
    ftp: params.ftp,
    weightKg: params.weightKg,
    gender: params.gender,
    activities: contextActivities,
    wellnessRecent: params.wellnessRecent,
    strengthActivities: params.strengthActivities,
    scheduledWorkouts: params.scheduledWorkouts,
    activePlan: params.activePlan,
    customFuelPantry: params.customFuelPantry,
    coachMemory: params.coachMemory,
    coachBrain: params.coachBrain,
    userText: signalStr,
    availableMin: params.availableMin,
    todayPlannedTitle: params.todayPlannedTitle,
    locale: isEn ? 'en' : 'zh',
  });
  const todayPantryRuntime = createFuelPantryToolRuntime({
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

  const audit30d = buildLast30DaysAudit(contextActivities, params.ftp, params.weightKg);
  const auditPrompt = isEn ? formatEnAuditSummary(audit30d) : formatAudit30dForPrompt(audit30d);
  const memoryPrompt = isEn
    ? formatEnCoachMemory(params.coachMemory)
    : formatCoachMemoryForPrompt(params.coachMemory);
  const wantsRecover =
    /睡不好|HRV|生理期|经期|黄体|腿酸|累|困|状态差|发烧|烫伤|休息|恢复|poor sleep|bad sleep|period|cycle|luteal|sore|tired|fatigue|exhaust|rest|recover|sick|low hrv/i.test(
      signalStr
    );
  const wantsOutdoor = /户外|爬坡|团练|外骑|outdoor|outside|group ride|climb/i.test(signalStr);
  const wantsHard =
    /状态极佳|状态很好|加量|刺激|冲|间歇|阈值|vo2|great|fresh|hard|push|interval|threshold/i.test(
      signalStr
    ) && !wantsRecover;

  const candidateLines = params.candidates
    .slice(0, 8)
    .map((w) =>
      isEn
        ? `- id="${w.id}" | name="${w.name}" | cat=${w.category} | dur=${Math.round(w.duration_seconds / 60)}m | IF=${Math.round(w.normalized_power_pct * 100)}% FTP`
        : `- id="${w.id}" | 名称="${w.name}" | 分类=${w.category} | 时长=${Math.round(w.duration_seconds / 60)}m | 强度=${Math.round(w.normalized_power_pct * 100)}%FTP | 标签=${w.tags.slice(0, 4).join(',')}`
    )
    .join('\n');

  const systemPrompt = isEn
    ? [
        'You are Coach C, the athlete’s gentle, perceptive, high-encouragement personal cycling coach & daily caretaker.',
        'Principles: 1) Prioritize the athlete’s exact time/feel/interval request; compose 1 bespoke native %FTP workout in customWorkouts when helpful, plus 0–1 reference pick. 2) Be empathetic and evidence-based: if sleep/HRV/soreness/cycle call for recovery, validate it as smart training, never laziness. 3) Rate difficulty 1–10 honestly.',
        HUMAN_COACH_VOICE_CHARTER_EN,
        `Output ONLY strictly valid JSON (no markdown fences): {"readinessLevel":"go|adjust|recover|outdoor_flex","readinessLabel":"2-3 word label","verdictTitle":"Crisp English headline","difficultyScore":1..10,"expectedLegFeel":"Short leg-feel cue","coachRationale":"60-110 word rationale citing 30d load and 1 actionable cue","outdoorTip":"1 outdoor pacing cue or null","customWorkouts":[{"name":"English name","description":"2-3 concise English coach sentences matching blocks","category":"recovery|endurance|tempo|sweetspot|threshold|vo2max|anaerobic|sprint","blocks":[{"type":"Warmup","durationMin":10,"powerLowPct":50,"powerHighPct":70},{"type":"IntervalsT","repeat":3,"onMin":10,"offMin":4,"onPowerPct":88,"offPowerPct":56,"cadence":75},{"type":"Cooldown","durationMin":8,"powerLowPct":60,"powerHighPct":45}]}],"selectedWorkoutIds":["optional reference id"]}. ${EN_ONLY_GUARD}`,
      ].join('\n')
    : [
    '你是车手身边温和细腻、接情绪很稳的贴身骑行私教，负责帮他做今日训练与恢复把关（不自称“CyclingHub AI私教”）。',
    '核心原则：',
    '1. 【用户需求第一，课表库只是编排参考】下面提供的课表库仅作结构参考，**绝不是只能从里面选**！只要车手提出了具体时长、功率、踏频、间歇结构或体感要求（或现有参考库不够贴合），优先直接原创编排 1 节专属 `customWorkouts` 原生 `%FTP` 课表（精准写出 Warmup / IntervalsT / SteadyState / Cooldown 分段、功率百分比与踏频），再附 0–1 节参考库备选即可。',
    '2. 严禁居高临下说教，严禁建议去看心理医生；若车手因生理期/睡眠差/腿酸/HRV低/加班需要减量或换轻松课，必须结合近30天真实数据明确肯定这是“科学恢复而不是偷懒”，消除内疚感。',
    '3. **严格服从下方【主私教大脑】的三维时间生物钟与 P0/P1/P2/P3 仲裁指令**：① 若判定【个人睡眠基线绿灯】（如习惯睡 6.5h 且 HRV/RHR 正常），绝不套用死板 8h 教条误判“睡眠不足”；② 若存在固定收工时间截断（如 20:15→21:00 只剩 45m），推荐/原创的每节课总时长都**必须严格 ≤ 该上限分钟数**，绝不让课表卡片时长和文案自相矛盾；③ 补课顺延严禁塞进固定休息日（如周一）或冲撞锚定长骑日（如周日）；④ 若处于女性黄体期且近 3 天 TSS 很轻，必须先明确安抚这是“正常生理偏移、非过度训练”，再温和降档到舒适有氧！',
    '4. 必须量化给出本次推荐课程的 1–10 分难度标尺（1=纯恢复荡腿，5=稳健有氧/甜区，8=高强度阈值/VO2，10=比赛极限）以及预期体感，让车手心中有数。',
    HUMAN_COACH_VOICE_CHARTER_ZH,
    '输出必须是严格合法 JSON（不带代码块）：',
    '{',
    '  "readinessLevel": "go | adjust | recover | outdoor_flex",',
    '  "readinessLabel": "4-6字状态短标签，如：科学恢复 / 建议降阶 / 户外弹性 / 状态在线",',
    '  "verdictTitle": "一句有力度的中文决策结论（14-28字）",',
    '  "difficultyScore": 1到10的整数,',
    '  "expectedLegFeel": "12-28字描述骑后预期体感，例如：轻盈微热，下车后比上车时更放松",',
    '  "coachRationale": "80-170字中文建议：先引用近30天真实负荷或近7天趋势，再解释今天为什么要这样练/调，并给1条可执行细节（如心率上限、踏频或补碳提示）",',
    '  "outdoorTip": "仅当车手提到户外/团练或偏好户外弹性时给1句户外执行边界（否则为null）",',
    '  "customWorkouts": [',
    '    {',
    '      "name": "中文直白课名（如：定制低踏频爬坡甜区｜3×10m @ 88%）",',
    '      "description": "清晰易懂的2-3句中文教练笔记：①今日训练定位（如是否力量同日）；②主课具体组数×时长 @%FTP (换算具体瓦数W) + 目标区间累计分钟数与训练作用；③实操建议（起步节奏/踏频、若力量同日建议先骑车隔4h以上再练力量且下肢留1-2次余力、骑后立刻补碳水与蛋白）",',
    '      "category": "recovery | endurance | tempo | sweetspot | threshold | vo2max | anaerobic | sprint",',
    '      "blocks": [',
    '        {"type": "Warmup", "durationMin": 10, "powerLowPct": 50, "powerHighPct": 70},',
    '        {"type": "IntervalsT", "repeat": 3, "onMin": 10, "offMin": 4, "onPowerPct": 88, "offPowerPct": 56, "cadence": 70, "text": "主段说明"},',
    '        {"type": "Cooldown", "durationMin": 8, "powerLowPct": 60, "powerHighPct": 45}',
    '      ]',
    '    }',
    '  ],',
    '  "selectedWorkoutIds": ["可选：从参考库挑0到1个真实id作为备选"]',
    '}',
  ].join('\n');

  const userPrompt = [
    isEn ? `Today: ${todayYmd} (${weekdayEn})` : `今天日期：${todayYmd}（${weekdayZh}）`,
    isEn
      ? `Athlete: FTP ${params.ftp}W, weight ${params.weightKg}kg (${(params.ftp / Math.max(40, params.weightKg)).toFixed(2)} W/kg)`
      : `车手基础：FTP ${params.ftp}W，体重 ${params.weightKg}kg（${(params.ftp / Math.max(40, params.weightKg)).toFixed(2)} W/kg）`,
    isEn ? brainCtx.promptBriefEn : brainCtx.promptBriefZh,
    auditPrompt,
    memoryPrompt,
    params.todayPlannedTitle
      ? isEn
        ? `Planned today: ${params.todayPlannedTitle}${params.todayPlannedPurpose ? ` (${params.todayPlannedPurpose})` : ''}`
        : `今日原计划：${params.todayPlannedTitle}${params.todayPlannedPurpose ? `（${params.todayPlannedPurpose}）` : ''}`
      : isEn
        ? 'Planned today: None'
        : '今日原计划：暂无已排定课表',
    isEn
      ? `Check-in tags: ${params.quickTags.length ? params.quickTags.join(', ') : 'None'}`
      : `车手今日实时状态标签：${params.quickTags.length ? params.quickTags.join('、') : '未点选'}`,
    isEn ? `Notes: ${params.userNote.trim() || 'None'}` : `车手补充说明：${params.userNote.trim() || '无'}`,
    params.availableMin
      ? isEn
        ? `Available time cap: ~${params.availableMin} min`
        : `今日可用时长上限：约 ${params.availableMin} 分钟`
      : '',
    isEn
      ? `Reference workouts (optional inspiration):\n${candidateLines}`
      : `参考课表库范例（仅作编排参考与可选备选，不必局限于此）：\n${candidateLines}`,
  ]
    .filter(Boolean)
    .join('\n');

  // HARD COMPLIANCE LOCK: Pure Strava API athletes run strictly on the deterministic local prescription engine.
  const res = pureStravaUser
    ? { text: '', model: DETERMINISTIC_POWER_MODEL, live: false }
    : await callStepFunChat({
        system: systemPrompt,
        user: userPrompt,
        maxTokens: 3200,
        timeoutMs: 28000,
        reasoningEffort: 'low',
        tools: todayPantryRuntime.tools,
        onToolCall: todayPantryRuntime.execute,
      });

  const byId = new Map(params.candidates.map((w) => [w.id, w]));

  if (res.live && res.text) {
    try {
      const cleaned = res.text.replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
      const first = cleaned.indexOf('{');
      const last = cleaned.lastIndexOf('}');
      if (first >= 0 && last > first) {
        const parsed = JSON.parse(cleaned.slice(first, last + 1));
        const explicitMinM = params.userNote.match(/(\d{2,3})\s*(?:分钟|分\b|m\b|min)/i);
        const desiredTodayMin = explicitMinM
          ? Math.max(25, Math.min(180, parseInt(explicitMinM[1], 10)))
          : params.availableMin && params.availableMin >= 25
            ? params.availableMin
            : undefined;
        const customCompiled: Workout[] = Array.isArray(parsed.customWorkouts)
          ? parsed.customWorkouts
              .slice(0, 2)
              .map((spec: AiCustomWorkoutSpec, idx: number) =>
                sanitizeAiCustomWorkout(spec, {
                  idPrefix: `ai_today_${todayYmd.replace(/-/g, '')}_${idx}`,
                  targetDurationMin: desiredTodayMin,
                })
              )
              .filter((w: Workout | null): w is Workout => Boolean(w))
          : [];
        const picked = Array.isArray(parsed.selectedWorkoutIds)
          ? parsed.selectedWorkoutIds
              .map((id: any) => byId.get(String(id)))
              .filter(Boolean) as Workout[]
          : [];
        const combined = [...customCompiled, ...picked].slice(0, 2);
        const clampedWorkouts = clampWorkoutsToTimeWindow({
          workouts: combined.length > 0 ? combined : params.candidates.slice(0, 2),
          candidates: params.candidates,
          maxDurationMin: brainCtx.effectiveMaxDurationMin,
          wantQualityIfPossible: !brainCtx.blockHighIntensity && !wantsRecover,
          locale: isEn ? 'en' : 'zh',
        });
        const validLevels = ['go', 'adjust', 'recover', 'outdoor_flex'] as const;
        const level = validLevels.includes(parsed.readinessLevel)
          ? parsed.readinessLevel
          : wantsRecover
          ? 'recover'
          : wantsOutdoor
          ? 'outdoor_flex'
          : 'adjust';
        const diff = Math.min(10, Math.max(1, Math.round(Number(parsed.difficultyScore) || (wantsRecover ? 3 : 6))));
        return {
          date: todayYmd,
          readinessLevel: level,
          readinessLabel: String(
            parsed.readinessLabel ||
              (isEn ? (wantsRecover ? 'Smart Recovery' : 'Adaptive') : wantsRecover ? '科学恢复' : '动态微调')
          ).slice(0, isEn ? 24 : 14),
          verdictTitle: sanitizeRideReviewText(
            String(
              parsed.verdictTitle ||
                (isEn ? 'Adjusted today’s session around your recent load' : '已结合近期负荷为你微调今日训练')
            )
          ).slice(0, isEn ? 80 : 48),
          difficultyScore: diff,
          expectedLegFeel: sanitizeRideReviewText(
            String(
              parsed.expectedLegFeel ||
                (isEn ? 'Controlled breathing and steady, manageable legs' : '呼吸平稳、腿部可控，不强撑掉频')
            )
          ).slice(0, isEn ? 80 : 48),
          coachRationale:
            sanitizeRideReviewText(String(parsed.coachRationale || '').trim()) ||
            (isEn
              ? `Based on your past 30 days (${audit30d.totalRides} rides, ${audit30d.avgWeeklyHours} h/wk), keep intensity aligned with today's readiness and recovery gap.`
              : audit30d.coachOpeningInsight),
          outdoorTip:
            typeof parsed.outdoorTip === 'string' && parsed.outdoorTip.trim()
              ? sanitizeRideReviewText(parsed.outdoorTip.trim())
              : null,
          plannedTitle: params.todayPlannedTitle || null,
          recommendedWorkouts: clampedWorkouts,
        };
      }
    } catch {
      // fall through to deterministic coach fallback
    }
  }

  if (wantsRecover) {
    const easyPicks = params.candidates.filter((w) => w.normalized_power_pct <= 0.72).slice(0, 2);
    return isEn
      ? {
          date: todayYmd,
          readinessLevel: 'recover',
          readinessLabel: 'Smart Recovery',
          verdictTitle: 'Swap to an easy Z1–Z2 spin — smart recovery beats digging a hole',
          difficultyScore: 3,
          expectedLegFeel: 'Light and loose; legs should feel fresher afterwards',
          coachRationale: `You logged ${audit30d.totalRides} rides (${audit30d.avgWeeklyHours} h/wk, ${audit30d.qualityCount} quality sessions) over the past 30 days. Pushing hard on poor sleep, sore legs, or cycle fatigue blunts adaptation; keeping today conversational in Z1–Z2 locks in the fitness you already earned.`,
          outdoorTip: wantsOutdoor ? 'If heading outside, pick a flat coffee spin and stay light on the gears over rises.' : null,
          plannedTitle: params.todayPlannedTitle || null,
          recommendedWorkouts: easyPicks.length > 0 ? easyPicks : params.candidates.slice(0, 2),
        }
      : {
          date: todayYmd,
          readinessLevel: 'recover',
          readinessLabel: '科学恢复',
          verdictTitle: '今天改做轻松有氧排酸，这是科学恢复不是偷懒',
          difficultyScore: 3,
          expectedLegFeel: '双腿轻盈微热，下车后反而比上车更松快',
          coachRationale: `你近 30 天已经扎扎实实骑了 ${audit30d.totalRides} 场（周均 ${audit30d.avgWeeklyHours}h，${audit30d.qualityCount} 次质量刺激），完全不用有心理负担。睡眠偏少、腿酸或生理期波动时勉强顶强度只会拖慢恢复，今天安心放慢到能边骑边聊天的 Z1–Z2 轻松转腿，前阵子练出来的底子才能真正在腿上长出来。`,
          outdoorTip: wantsOutdoor ? '如果出门骑车，建议选平路咖啡骑，遇到坡稳住轻齿比高踏频，不拉扯。' : null,
          plannedTitle: params.todayPlannedTitle || null,
          recommendedWorkouts: easyPicks.length > 0 ? easyPicks : params.candidates.slice(0, 2),
        };
  }

  if (wantsOutdoor) {
    const picks = params.candidates.slice(0, 2);
    return isEn
      ? {
          date: todayYmd,
          readinessLevel: 'outdoor_flex',
          readinessLabel: 'Outdoor Flex',
          verdictTitle: 'Ride by feel outdoors — pace climbs steadily without chasing rigid watts',
          difficultyScore: 6,
          expectedLegFeel: 'Steady pressure on climbs with fuel left for the finish',
          coachRationale: `Over the past 30 days you averaged ${audit30d.avgWeeklyHours} h/wk. Keep flats relaxed in Z2, settle into 88–98% FTP on main climbs, and take ~60 g/h carbs on longer rides. Swap in one of the indoor backups below if weather changes.`,
          outdoorTip: 'Warm up gently for the first 30 min and avoid surging out of the base of climbs.',
          plannedTitle: params.todayPlannedTitle || null,
          recommendedWorkouts: picks,
        }
      : {
          date: todayYmd,
          readinessLevel: 'outdoor_flex',
          readinessLabel: '户外弹性',
          verdictTitle: '户外按体感自由发挥，长坡控节奏不盲目追死瓦数',
          difficultyScore: 6,
          expectedLegFeel: '上坡有扎实发力感，后半程仍留有余力',
          coachRationale: `你近 30 天周均 ${audit30d.avgWeeklyHours}h（${audit30d.statusTag}）。户外骑行不必被死板 ERG 组数绑住：平路巡航保持 Z2 省体能，遇到主坡再按 88–98% FTP 体感稳步推进，并记得每小时补足 60g 碳水；如果临时改室内，可直接选用下方两节对应课表。`,
          outdoorTip: '前 30 分钟充分热身不猛拉；爬坡按体感稳定输出，避免前段起步过猛掏空无氧。',
          plannedTitle: params.todayPlannedTitle || null,
          recommendedWorkouts: picks,
        };
  }

  if (wantsHard) {
    const targetMin = Math.max(35, Math.min(120, params.availableMin || 60));
    let bespokeHard: Workout | null = null;
    if (/30\s*\/\s*15|微间歇|micro/i.test(signalStr)) {
      const sets = targetMin >= 55 ? 3 : 2;
      bespokeHard = sanitizeAiCustomWorkout(
        {
          name: isEn
            ? `High-Cadence 30/15s VO2max · ${sets}×10 @118%`
            : `高踏频 30/15s VO2max 微间歇 · ${sets}×10 组 @118%`,
          category: 'vo2max',
          blocks: [
            { type: 'Warmup', durationMin: 10, powerLowPct: 50, powerHighPct: 72, cadence: 92 },
            ...Array.from({ length: sets }, (_, idx) => [
              {
                type: 'IntervalsT' as const,
                repeat: 10,
                onSec: 30,
                offSec: 15,
                onPowerPct: 118,
                offPowerPct: 55,
                cadence: 96,
              },
              ...(idx < sets - 1
                ? [{ type: 'SteadyState' as const, durationMin: 4, powerPct: 54, cadence: 88 }]
                : []),
            ]).flat(),
            { type: 'Cooldown', durationMin: Math.max(6, targetMin - 10 - sets * 8 - (sets - 1) * 4), powerLowPct: 60, powerHighPct: 45 },
          ],
        },
        { idPrefix: `ai_today_bespoke_${todayYmd.replace(/-/g, '')}` }
      );
    }
    const hardPicks = params.candidates.filter((w) => w.normalized_power_pct >= 0.8).slice(0, 2);
    const recs = bespokeHard
      ? [bespokeHard, ...hardPicks].slice(0, 2)
      : hardPicks.length > 0
        ? hardPicks
        : params.candidates.slice(0, 2);
    return isEn
      ? {
          date: todayYmd,
          readinessLevel: 'go',
          readinessLabel: 'Green Light',
          verdictTitle: 'Good to go — ideal window for a quality Sweet Spot, Threshold, or VO2 session',
          difficultyScore: 8,
          expectedLegFeel: 'Deep burn late in the reps while holding crisp cadence',
          coachRationale: `With ${audit30d.totalRides} rides (${audit30d.avgWeeklyHours} h/wk, ${audit30d.qualityCount} quality sessions) in the past 30 days, your base supports a hard session today. Take a 15-min progressive warm-up, fuel carbs during work sets, and leave ${params.coachMemory?.minHardIntervalHours || 48}h before your next hard ride.`,
          outdoorTip: null,
          plannedTitle: params.todayPlannedTitle || null,
          recommendedWorkouts: recs,
        }
      : {
          date: todayYmd,
          readinessLevel: 'go',
          readinessLabel: '状态在线',
          verdictTitle: '状态在线！适合安排一节高质量甜区 / 阈值或 VO2 刺激',
          difficultyScore: 8,
          expectedLegFeel: '中后段大腿有明显酸胀感，但能咬住踏频稳步收官',
          coachRationale: `近 30 天共 ${audit30d.totalRides} 场（周均 ${audit30d.avgWeeklyHours}h，${audit30d.qualityCount} 次质量刺激），当前基础足以承接一次高质量课。建议做好 15 分钟渐进热身，并在课中补充碳水；练完确保接下来至少留出 ${params.coachMemory?.minHardIntervalHours || 48} 小时轻骑或休息间隔。`,
          outdoorTip: null,
          plannedTitle: params.todayPlannedTitle || null,
          recommendedWorkouts: recs,
        };
  }

  return isEn
    ? {
        date: todayYmd,
        readinessLevel: 'adjust',
        readinessLabel: 'Steady Build',
        verdictTitle: 'Stack consistent aerobic or Sweet Spot work without overreaching',
        difficultyScore: 5,
        expectedLegFeel: 'Controlled breathing, finishing with energy in reserve',
        coachRationale: `Based on your past 30 days (${audit30d.totalRides} rides, ${audit30d.avgWeeklyHours} h/wk), a smooth Sweet Spot or aerobic endurance session gives the best fitness-to-fatigue ratio today. Drop intensity 5% to pure Z2 if legs feel heavy after warm-up.`,
        outdoorTip: null,
        plannedTitle: params.todayPlannedTitle || null,
        recommendedWorkouts: params.candidates.slice(0, 2),
      }
    : {
        date: todayYmd,
        readinessLevel: 'adjust',
        readinessLabel: '稳健推进',
        verdictTitle: '用一节结构清晰的中等有氧 / 甜区课稳步积累',
        difficultyScore: 5,
        expectedLegFeel: '呼吸略深但可控，练完不会透支明天状态',
        coachRationale: `结合你近 30 天底盘（${audit30d.totalRides} 场 / 周均 ${audit30d.avgWeeklyHours}h / ${audit30d.statusTag}）与今天的可用时间，优先选一节节奏流畅、疲劳性价比高的课表稳住周训练量；如果上车热身 15 分钟后感觉腿特别沉，可随时降低 5% 强度转为纯 Z2。`,
        outdoorTip: null,
        plannedTitle: params.todayPlannedTitle || null,
        recommendedWorkouts: params.candidates.slice(0, 2),
      };
}

