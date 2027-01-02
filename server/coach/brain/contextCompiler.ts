/**
 * Layer 4: Unified Coach Context Compiler (`compileCoachContext`).
 * Eliminates the "7 blind men" prompt fragmentation across CyclingHub:
 * ALL 7 AI surfaces (Opening Hook, Daily Chat, Single-Ride Review, Nutrition Advisor,
 * Today Adjust, Race Plan Intake, Plan Revision) read from ONE compiled, conflict-free
 * serious-cyclist brief (~600–1200 tokens) combining:
 *   1. Living Athlete Dossier (real CTL/TSB, 90d TIZ, window-pollution filter, chronic HR shift)
 *   2. 3D Chrono-Habit Profile (weekly rhythm, 19-21h fixed end-time anchor, personal sleep norm)
 *   3. Global Unified Memory (Semantic Facts + Active Correction Ledger + 14d Episodic + Active States)
 *   4. 4-Tier Redline Arbitration Constraints (P0 safety > P1 physiology > P2 recovery > P3 goal)
 *   5. Signal-Triggered Sports-Science Knowledge Graph Nodes (Top 3-5)
 */
import type {
  ActivityRecord,
  CoachBrainState,
  CoachMemoryProfile,
  CrossSportActivityRecord,
  CustomFuelProduct,
  DailyNutritionDashboard,
  MealLogEntry,
  MicronutrientLogEntry,
  ScheduledWorkoutItem,
  StrengthActivityRecord,
  TrainingPlan,
  WellnessSnapshot,
} from '../../../src/types.ts';
import {
  buildPersonalWeekHabitBlueprint,
  type PersonalWeekHabitBlueprint,
} from '../../../src/utils/coachScheduleArbitrator.ts';
import {
  buildConsultativeAbProposalLoop,
  detectRecentFtpBreakthroughSignal,
  detectTomorrowKeySessionPreloadSignal,
  findCompletedAgreedWorkoutLoop,
  findYesterdayMissedWorkout,
  isConsultativeSingleDayAdjustQuery,
} from '../../../src/utils/coachingLoopMatcher.ts';
import {
  formatFuelPantryBriefLine,
  resolveEffectiveFuelPantry,
} from '../tools/fuelPantryTools.ts';
import { buildAthleteDossier, type AthleteDossier } from './athleteDossier.ts';
import { ensureCoachBrain } from './memoryBus.ts';
import {
  analyzeRideBiomechanics,
  diagnoseDeadLegs,
  scanNutritionAndMicronutrientSignals,
  type DeadLegsDiagnosis,
  type MicronutrientAndFuelSignals,
  type RideBiomechanicsAlert,
} from './diagnostics.ts';
import { evaluateGlobalArbitration, type CoachConstraint } from './arbitration.ts';
import { selectTriggeredKnowledgeNodes } from './knowledgeGraph.ts';
import {
  computeWeeklyTrainingBudget,
  formatWeeklyBudgetForPrompt,
  type WeeklyTrainingBudget,
} from './weeklyBudget.ts';

export type CoachSurfaceId =
  | 'opening_hook'
  | 'daily_chat'
  | 'ride_review'
  | 'nutrition_advice'
  | 'today_adjust'
  | 'plan_intake'
  | 'plan_revise';

export interface CompiledCoachContext {
  dossier: AthleteDossier;
  brain: CoachBrainState;
  weeklyBudget: WeeklyTrainingBudget;
  /** True when external ride load is omitted for Strava compliance and no non-Strava CTL/TSS exists (never tell LLM "0 TSS / empty"). */
  loadHistoryUnavailable: boolean;
  nutrSignals: MicronutrientAndFuelSignals;
  deadLegs: DeadLegsDiagnosis;
  biomech: RideBiomechanicsAlert | null;
  constraints: CoachConstraint[];
  effectiveMaxDurationMin: number | null;
  blockHighIntensity: boolean;
  hardVetoHighIntensity: boolean;
  softCautionActive: boolean;
  hardVetoReasons: string[];
  softCautionReasons: string[];
  triggeredKnowledge: string[];
  /** Compact, high-density prompt block ready to inject into ANY LLM surface */
  promptBriefZh: string;
  promptBriefEn: string;
}

export function compileCoachContext(params: {
  surface: CoachSurfaceId;
  todayYmd: string;
  ftp: number;
  weightKg: number;
  gender?: 'M' | 'F';
  activities: ActivityRecord[];
  crossSportActivities?: CrossSportActivityRecord[];
  wellnessRecent?: WellnessSnapshot[];
  strengthActivities?: StrengthActivityRecord[];
  nutritionLogs?: Record<string, MealLogEntry[]>;
  micronutrientLogs?: Record<string, MicronutrientLogEntry[]>;
  scheduledWorkouts?: ScheduledWorkoutItem[];
  activePlan?: TrainingPlan | null;
  blueprint?: PersonalWeekHabitBlueprint | null;
  isRestPeriod?: boolean;
  todayDashboard?: DailyNutritionDashboard | null;
  customFuelPantry?: CustomFuelProduct[] | null;
  coachMemory?: CoachMemoryProfile | null;
  coachBrain?: CoachBrainState | null;
  userText?: string;
  availableMin?: number | null;
  localHour?: number;
  todayPlannedTitle?: string | null;
  focusActivity?: ActivityRecord | null;
  /** True when activities were omitted due to Strava compliance isolation (never surface fake 0 TSS / empty weekly budget). */
  activityLoadOmittedForCompliance?: boolean;
  locale?: 'zh' | 'en';
}): CompiledCoachContext {
  const safeActivities = Array.isArray(params.activities) ? params.activities : [];
  const safeCrossSport = Array.isArray(params.crossSportActivities)
    ? params.crossSportActivities.filter(
        (c) => Boolean(c) && !c.isStravaDerived && c.source !== 'strava' && (c.durationMin || 0) >= 10
      )
    : [];
  const parseYmdMs = (ymd: string): number => Date.parse(`${String(ymd || '').slice(0, 10)}T00:00:00Z`);
  const todayMs = parseYmdMs(params.todayYmd);
  const crossRecent7d = safeCrossSport.filter((c) => {
    const ms = parseYmdMs(c.date);
    if (!Number.isFinite(ms) || !Number.isFinite(todayMs)) return false;
    const diff = Math.round((todayMs - ms) / 86_400_000);
    return diff >= 0 && diff < 7;
  });
  const crossRecent3d = crossRecent7d.filter((c) => {
    const diff = Math.round((todayMs - parseYmdMs(c.date)) / 86_400_000);
    return diff >= 0 && diff < 3;
  });
  const cross3dTss = crossRecent3d.reduce((s, c) => s + Math.round(c.tss || 0), 0);
  const cross7dTss = crossRecent7d.reduce((s, c) => s + Math.round(c.tss || 0), 0);
  const brain = ensureCoachBrain(params.coachBrain, params.coachMemory);
  const dossier = buildAthleteDossier({
    activities: safeActivities,
    wellnessRecent: params.wellnessRecent,
    strengthActivities: params.strengthActivities,
    nutritionLogs: params.nutritionLogs,
    scheduledWorkouts: params.scheduledWorkouts,
    ftp: params.ftp,
    weightKg: params.weightKg,
    todayYmd: params.todayYmd,
    coachMemory: params.coachMemory,
    coachBrain: brain,
  });

  const nutrSignals = scanNutritionAndMicronutrientSignals({
    todayYmd: params.todayYmd,
    weightKg: params.weightKg,
    gender: params.gender,
    activities: safeActivities,
    nutritionLogs: params.nutritionLogs,
    micronutrientLogs: params.micronutrientLogs,
    todayDashboard: params.todayDashboard,
    userMessage: params.userText,
    dossier,
  });

  const deadLegs = diagnoseDeadLegs({
    userMessage: params.userText || '',
    todayYmd: params.todayYmd,
    activities: safeActivities,
    strengthActivities: params.strengthActivities,
    dossier,
    nutrSignals,
    brain,
  });

  const biomech = params.focusActivity
    ? analyzeRideBiomechanics({
        activity: params.focusActivity,
        dossier,
        brain,
        legacyMemory: params.coachMemory,
      })
    : null;

  const {
    constraints,
    effectiveMaxDurationMin,
    blockHighIntensity,
    hardVetoHighIntensity,
    softCautionActive,
    hardVetoReasons,
    softCautionReasons,
  } = evaluateGlobalArbitration({
    todayYmd: params.todayYmd,
    userText: params.userText,
    availableMin: params.availableMin,
    localHour: params.localHour,
    dossier,
    brain,
    legacyMemory: params.coachMemory,
    dashboard: params.todayDashboard,
    strengthActivities: params.strengthActivities,
    nutrSignals,
    deadLegs,
    biomech,
    todayPlannedTitle: params.todayPlannedTitle,
  });

  const effectiveBlueprint =
    params.blueprint ||
    buildPersonalWeekHabitBlueprint({
      todayYmd: params.todayYmd,
      activities: safeActivities,
      strengthActivities: params.strengthActivities,
      coachBrain: brain,
      coachMemory: params.coachMemory,
    });

  const weeklyBudget = computeWeeklyTrainingBudget({
    todayYmd: params.todayYmd,
    activities: safeActivities,
    scheduledWorkouts: params.scheduledWorkouts,
    activePlan: params.activePlan,
    strengthActivities: params.strengthActivities,
    blueprint: effectiveBlueprint,
    ftp: params.ftp,
    ctl: dossier.baselines.ctl,
    isRestPeriod: params.isRestPeriod,
    usePlanTargetEvenIfUnapplied: params.surface === 'plan_revise',
  });
  const loadHistoryUnavailable =
    Boolean(params.activityLoadOmittedForCompliance) &&
    safeActivities.length === 0 &&
    dossier.baselines.ctl === 0 &&
    weeklyBudget.completedTss === 0;
  const includeWeeklyBudgetInPrompt =
    !loadHistoryUnavailable &&
    (params.surface === 'daily_chat' ||
      params.surface === 'today_adjust' ||
      params.surface === 'plan_revise');

  const isFatLossGoal =
    params.todayDashboard?.budget.goal === 'fat_loss' ||
    /减脂|减重|瘦|fat_loss/i.test(`${params.coachMemory?.customNotes || ''} ${params.userText || ''}`);

  const triggeredKnowledgeZh = selectTriggeredKnowledgeNodes(
    {
      surface: params.surface,
      userText: params.userText || '',
      dossier,
      nutrSignals,
      biomech,
      isFatLossGoal,
    },
    'zh',
    5
  );
  const triggeredKnowledgeEn = selectTriggeredKnowledgeNodes(
    {
      surface: params.surface,
      userText: params.userText || '',
      dossier,
      nutrSignals,
      biomech,
      isFatLossGoal,
    },
    'en',
    5
  );

  const z2LowW = Math.round(dossier.physiology.settingFtp * 0.63);
  const z2HighW = Math.round(dossier.physiology.settingFtp * 0.68);
  const latestWellness =
    Array.isArray(params.wellnessRecent) && params.wellnessRecent.length > 0
      ? [...params.wellnessRecent].sort((a, b) => a.date.localeCompare(b.date)).slice(-1)[0]
      : null;
  const extraPhysioZh: string[] = [];
  if (latestWellness?.menstrualPhase) extraPhysioZh.push(`生理期：${latestWellness.menstrualPhase}`);
  if (typeof latestWellness?.soreness === 'number') extraPhysioZh.push(`酸痛感 ${latestWellness.soreness}/5`);
  if (typeof latestWellness?.fatigue === 'number') extraPhysioZh.push(`主观疲劳 ${latestWellness.fatigue}/5`);

  const recoveryTierZhMap: Record<string, string> = {
    high_volume: '高容量耐受',
    trained: '稳定进阶',
    building: '基础积累',
  };
  const recoveryTierZh = recoveryTierZhMap[dossier.baselines.recoveryTier] || '常规耐受';
  const showShortWindowTss =
    dossier.baselines.recent7dTss > 0 || weeklyBudget.completedTss === 0;
  // Assemble compact, zero-conflict Chinese coach brief (Training & Physiology primary; Nutrition logged-only!)
  const zhLines: string[] = [
    `【体能与生理基线】`,
    loadHistoryUnavailable
      ? `- 功率与负荷：FTP ${dossier.physiology.settingFtp}W (${dossier.physiology.wKg} W/kg，常规 Z2 约 ${z2LowW}–${z2HighW}W)（注：当前对话未引入第三方同步的历史负荷明细，切勿把近期 TSS/CTL 当成 0 或对车手说“近期负荷是空的/本周进度 0 TSS/身体完全新鲜”；请结合 FTP、日历排课与车手体感评估，需要时直接简短问一句近两三天骑了多少）`
      : `- 功率与负荷：FTP ${dossier.physiology.settingFtp}W (${dossier.physiology.wKg} W/kg，常规 Z2 约 ${z2LowW}–${z2HighW}W) · CTL ${dossier.baselines.ctl} / ATL ${dossier.baselines.atl} / TSB ${dossier.baselines.tsb >= 0 ? '+' : ''}${dossier.baselines.tsb}（${recoveryTierZh}）${showShortWindowTss ? `· 近3天 ${dossier.baselines.recent3dTss} TSS / 近7天 ${dossier.baselines.recent7dTss} TSS` : ''}`,
    `- 睡眠与节律：${dossier.chrono.sleepSummaryZh}${dossier.chrono.weeklyRhythmSummaryZh !== '暂未固化固定周节律' ? ` ｜ ${dossier.chrono.weeklyRhythmSummaryZh}` : ''}${dossier.chrono.dailyWindowSummaryZh !== '训练时段弹性' ? ` ｜ ${dossier.chrono.dailyWindowSummaryZh}` : ''}`,
  ];
  if (dossier.structure.bottleneckHeadlineZh !== '有氧与强度结构整体均衡' || dossier.structure.isCantRestPersona) {
    zhLines.push(
      `- 90天结构诊断：${dossier.structure.bottleneckHeadlineZh}${dossier.structure.isCantRestPersona ? '；恢复日爱加戏' : ''}`
    );
  }
  if (dossier.baselines.wellnessTrajectoryZh) {
    zhLines.push(
      `- ${dossier.baselines.wellnessTrajectoryZh}${extraPhysioZh.length > 0 ? ` · ${extraPhysioZh.join(' · ')}` : ''}`
    );
  } else if (extraPhysioZh.length > 0) {
    zhLines.push(`- 主观体征：${extraPhysioZh.join(' · ')}`);
  }
  if (dossier.baselines.z2EfRecent !== null) {
    zhLines.push(
      `- 纯有氧效率系数 EF(NP/HR)：近期 ${dossier.baselines.z2EfRecent.toFixed(2)}${
        dossier.baselines.z2EfBaseline !== null
          ? `（前 2–8 周常态 ${dossier.baselines.z2EfBaseline.toFixed(2)}）`
          : ''
      }`
    );
  }
  const fp = dossier.responseFingerprint;
  if (fp.recoveryHalfLifeSummaryZh) zhLines.push(`- ${fp.recoveryHalfLifeSummaryZh}`);
  if (fp.greyZoneSummaryZh) zhLines.push(`- ${fp.greyZoneSummaryZh}`);
  if (fp.lateRideSummaryZh) zhLines.push(`- ${fp.lateRideSummaryZh}`);
  if (fp.strengthSynergySummaryZh) zhLines.push(`- ${fp.strengthSynergySummaryZh}`);
  if (fp.personalDriftTriggerZh) zhLines.push(`- ${fp.personalDriftTriggerZh}`);
  if (fp.fourWeekSplitLedgerZh) zhLines.push(`- ${fp.fourWeekSplitLedgerZh}`);
  if (fp.workoutPreferenceZh) zhLines.push(`- ${fp.workoutPreferenceZh}`);
  if (includeWeeklyBudgetInPrompt) {
    zhLines.push(formatWeeklyBudgetForPrompt(weeklyBudget, 'zh'));
  }

  if (safeCrossSport.length > 0) {
    const runs7d = crossRecent7d.filter((c) => c.sport === 'run');
    const swims7d = crossRecent7d.filter((c) => c.sport === 'swim');
    const others7d = crossRecent7d.filter((c) => c.sport === 'other_endurance');
    const run7dMin = runs7d.reduce((s, c) => s + (c.durationMin || 0), 0);
    const run7dKm = Math.round(runs7d.reduce((s, c) => s + (c.distanceKm || 0), 0) * 10) / 10;
    const run7dTss = runs7d.reduce((s, c) => s + Math.round(c.tss || 0), 0);
    const swim7dMin = swims7d.reduce((s, c) => s + (c.durationMin || 0), 0);
    const swim7dKm = Math.round(swims7d.reduce((s, c) => s + (c.distanceKm || 0), 0) * 100) / 100;
    const swim7dTss = swims7d.reduce((s, c) => s + Math.round(c.tss || 0), 0);
    const other7dTss = others7d.reduce((s, c) => s + Math.round(c.tss || 0), 0);
    const combined3dTss = dossier.baselines.recent3dTss + cross3dTss;
    const combined7dTss = dossier.baselines.recent7dTss + cross7dTss;
    const breakdownPartsZh: string[] = [];
    if (runs7d.length > 0) {
      breakdownPartsZh.push(
        `跑步 ${runs7d.length} 场（${run7dMin}m${run7dKm > 0 ? ` · ${run7dKm}km` : ''} · ${run7dTss} TSS）`
      );
    }
    if (swims7d.length > 0) {
      breakdownPartsZh.push(
        `游泳 ${swims7d.length} 场（${swim7dMin}m${swim7dKm > 0 ? ` · ${Math.round(swim7dKm * 1000)}m` : ''} · ${swim7dTss} TSS）`
      );
    }
    if (others7d.length > 0) {
      breakdownPartsZh.push(`其他有氧 ${others7d.length} 场（${other7dTss} TSS）`);
    }
    zhLines.push('【铁三 / 跨项训练负荷（游·骑·跑全身统筹）】');
    zhLines.push(
      `- 近7天跨项明细：${breakdownPartsZh.length > 0 ? breakdownPartsZh.join(' ｜ ') : '近7天暂无游/跑记录（历史已识别铁三跨项特征）'} · 骑+跨项合计：近3天 ${combined3dTss} TSS / 近7天 ${combined7dTss} TSS`
    );
    const latestCross5 = [...safeCrossSport]
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, 5);
    for (const c of latestCross5) {
      const sportTag = c.sport === 'run' ? '跑步' : c.sport === 'swim' ? '游泳' : '跨项';
      const distPart =
        c.distanceKm && c.distanceKm > 0
          ? c.sport === 'swim'
            ? ` · ${Math.round(c.distanceKm * 1000)}m`
            : ` · ${c.distanceKm}km`
          : '';
      zhLines.push(
        `- ${c.date} [${sportTag}]「${c.name}」${c.durationMin}m${distPart} · ${Math.round(c.tss)} TSS · ~${Math.round(c.estKcal)} kcal${c.isQuality ? '（质量/强度）' : ''}`
      );
    }
    zhLines.push(
      `- 铁三统筹准则：严禁只看骑行 TSS 误判运动员清闲或恢复过剩！跑步属高离心下肢冲击（长跑/间歇跑同日或次日排骑行优先 ≥90rpm 轻齿比顺畅踩踏或 Z2 有氧，避开低踏频大扭矩硬顶）；游泳以上肢/核心为主（计入全身心肺与糖原消耗，但不误锁下肢功率课）；同日两项（早游晚骑/骑跑砖式）须把跨项热量与碳水一并算足。`
    );
  }

  // Continuity Follow-Through: check if rider just completed a previously agreed workout loop!
  const completedLoop = findCompletedAgreedWorkoutLoop({
    brain,
    activities: safeActivities,
    todayYmd: params.todayYmd,
  });
  const yesterdayMissed =
    params.surface === 'daily_chat'
      ? findYesterdayMissedWorkout({
          todayYmd: params.todayYmd,
          activities: safeActivities,
          scheduledWorkouts: params.scheduledWorkouts,
          brain,
        })
      : null;
  const tomorrowPreload =
    params.surface === 'daily_chat'
      ? detectTomorrowKeySessionPreloadSignal({
          todayYmd: params.todayYmd,
          scheduledWorkouts: params.scheduledWorkouts,
          activePlan: params.activePlan,
          ftp: params.ftp,
        })
      : null;
  const ftpBreakthrough =
    params.surface === 'daily_chat'
      ? detectRecentFtpBreakthroughSignal({
          activities: safeActivities,
          currentFtp: params.ftp,
          todayYmd: params.todayYmd,
        })
      : null;

  if (completedLoop && params.surface === 'daily_chat') {
    const r = completedLoop.matchedRide;
    zhLines.push(
      `【待回访挂念验收（建立深度教练信任关键点）】：之前与车手敲定的 ${completedLoop.loop.targetDate.slice(5)}「${
        completedLoop.loop.workoutTitle || r.name
      }」已实测完成（${Math.round((r.movingSec || 0) / 60)}分钟 · NP ${Math.round(r.npWatts || r.avgWatts)}W · ${Math.round(r.tss || 0)} TSS）！若本轮聊训练或问候，请顺嘴第一句回访验收这堂约定课的执行成果并给足肯定。`
    );
  }
  if (yesterdayMissed) {
    zhLines.push(
      `【昨日排课未骑温和顺延提示】：昨天（${yesterdayMissed.date.slice(5)}）原定「${yesterdayMissed.title}」未骑行。若本轮聊到今天/本周安排，严禁说教或制造愧疚感，顺着车手节奏主动用 structuredCard.options 给出 A（顺延到本周合适空档日）与 B（直接跳过、平滑并入周末/后续容量）两个清爽方案供选择。`
    );
  }
  if (tomorrowPreload && (params.localHour === undefined || params.localHour >= 14)) {
    const loggedCarbG = params.todayDashboard?.consumed?.carbG ?? 0;
    const targetCarbG = params.todayDashboard?.budget?.carbTargetG ?? 0;
    const carbGapHint =
      loggedCarbG > 0 && targetCarbG > loggedCarbG
        ? `（今日已记碳水 ${loggedCarbG}g，距目标还差约 ${Math.round(targetCarbG - loggedCarbG)}g）`
        : '';
    zhLines.push(
      `【明日重课糖原预充与备料窗口】：明天（${tomorrowPreload.date.slice(5)}）已排重点大课「${tomorrowPreload.title}」（${tomorrowPreload.durationMin} 分钟 · 约 ${tomorrowPreload.estTss} TSS / ~${tomorrowPreload.estKj} kJ）${carbGapHint}。若本轮聊今日晚餐、恢复或明日准备，请顺手叮嘱今晚主食碳水预充并主动调 plan_on_bike_fueling 配好明天车上胶壶清单。`
    );
  }
  if (ftpBreakthrough) {
    zhLines.push(
      `【实测阈值晋级信号】：近期（${ftpBreakthrough.rideDate.slice(5)}）非第三方隔离实测 ${ftpBreakthrough.basis} 达到 ${ftpBreakthrough.rawWatts}W，推算 eFTP 约 ${ftpBreakthrough.suggestedFtp}W（高于当前设置 ${dossier.physiology.settingFtp}W +${ftpBreakthrough.deltaWatts}W）。若本轮聊体能、阈值或升级 FTP，拿实测数据肯定进步，车手同意即可调 update_athlete_metrics 直接更新 FTP。`
    );
  }
  const activeAbLoop = (brain.pendingLoops || []).find(
    (l) => l && l.kind === 'ab_proposal' && !l.resolvedAt && l.expiresAtDate >= params.todayYmd
  );
  if (activeAbLoop && activeAbLoop.optionA && activeAbLoop.optionB && params.surface === 'daily_chat') {
    zhLines.push(
      `【当前待车手拍板的调课 A/B 选项】：${activeAbLoop.optionA.labelZh} ｜ ${activeAbLoop.optionB.labelZh}（若车手回复 A 或 B，系统会自动执行对应日历变更，请直接干脆确认执行结果并交代明早观察指标）。`
    );
  }
  if (
    params.surface === 'daily_chat' &&
    params.todayPlannedTitle &&
    isConsultativeSingleDayAdjustQuery({
      userMessage: params.userText || '',
      hasTodayPlannedWorkout: Boolean(params.todayPlannedTitle),
    })
  ) {
    const previewRedline =
      dossier.baselines.consecutiveRhrRiseDays >= 2 ||
      (dossier.baselines.hrvDropPct !== null && dossier.baselines.hrvDropPct >= 10) ||
      dossier.baselines.tsb <= -18;
    const previewAb = buildConsultativeAbProposalLoop({
      todayYmd: params.todayYmd,
      todayPlannedTitle: params.todayPlannedTitle,
      isFatiguedOrRedline: previewRedline,
      hasUpcomingBigWeekendOrQuality: true,
    });
    zhLines.push(
      `【本轮主教练商量感协议（A/B 选择题，暂不擅自改日历）】：车手正在商量如何调整今日原定「${params.todayPlannedTitle}」。本轮请先摆出近几日 HRV/静息心率轨迹与近期 TSS 的真实数据依据，再严格对齐给出以下两个选项供车手拍板：① ${previewAb.optionA?.labelZh}；② ${previewAb.optionB?.labelZh}。提醒回复 A 或 B 即可一键更新日历，本轮 JSON 中 calendarOps 必须保持为空 []！`
    );
  }

  if (dossier.baselines.chronicHrShiftBpm !== null && dossier.baselines.chronicHrShiftBpm >= 4) {
    zhLines.push(
      `- 慢性同瓦心率监测：近14天 ${dossier.baselines.z2BaselineWatts}W 有氧心率 ${dossier.baselines.z2RecentHr}bpm（较常态 ${dossier.baselines.z2BaselineHr}bpm 持续偏高 +${dossier.baselines.chronicHrShiftBpm}bpm）`
    );
  }
  if (dossier.physiology.antiFalseEnduranceRuleZh) {
    zhLines.push(`- 🚨 ${dossier.physiology.antiFalseEnduranceRuleZh}`);
  }

  // Active Correction Ledger (highest epistemic authority!)
  const activeCorrections = (brain.correctionLedger || []).filter((c) => c.active);
  if (activeCorrections.length > 0) {
    zhLines.push('【全局纠错撤回账本（必须绝对遵守，严禁再犯）】');
    for (const c of activeCorrections.slice(0, 5)) {
      zhLines.push(`- ${c.ruleForAllSurfaces}`);
    }
  }

  // Active Temporary / Time-Bounded States (auto-expiring, NEVER misread as permanent rules!)
  const activeTempStates = Object.values(brain.activeStates || {}).filter(
    (s) => !s.expiresAtDate || s.expiresAtDate >= params.todayYmd
  );
  if (activeTempStates.length > 0) {
    zhLines.push('【当前短期/本周临时状态（到期自动解除，切勿当成永久死规矩）】');
    for (const s of activeTempStates.slice(0, 5)) {
      zhLines.push(`- ${s.labelZh}（有效期至 ${s.expiresAtDate}）`);
    }
  }

  // Recent 14d Cross-Plugin Episodic Timeline
  if (brain.episodicTimeline.length > 0) {
    zhLines.push('【近期跨插件情景记忆（近14天）】');
    for (const ep of brain.episodicTimeline.slice(0, 5)) {
      zhLines.push(`- ${ep.date}: ${ep.summary}`);
    }
  }

  // Global Facts: surface dietary/nutrition & goal preferences first (critical for nutrition & fueling safety!)
  const factEntries = Object.values(brain.facts || {});
  const dietaryAndGoalFacts = factEntries.filter(
    (f) =>
      f.key !== 'diet.fuel_pantry' &&
      (f.category === 'diet_micronutrient' || f.category === 'goal' || f.key.startsWith('diet.'))
  );
  const otherFacts = factEntries.filter(
    (f) => !(f.category === 'diet_micronutrient' || f.category === 'goal' || f.key.startsWith('diet.'))
  );
  const brainPantryItems = brain.facts?.['diet.fuel_pantry']?.structuredValue?.items;
  const effectivePantry = resolveEffectiveFuelPantry(
    params.customFuelPantry,
    brainPantryItems,
    params.locale === 'en' ? 'en' : 'zh'
  );
  if (otherFacts.length > 0) {
    zhLines.push(
      `【全局个人特征】：${otherFacts
        .slice(0, 6)
        .map((f) => f.summaryZh)
        .join('；')}`
    );
  }
  if (effectivePantry.length > 0) {
    const stockedPool = effectivePantry.filter((p) => p.inStock !== false);
    const displayPool = (stockedPool.length > 0 ? stockedPool : effectivePantry).slice(0, 6);
    const compactSpecs = displayPool
      .map((p) => {
        const parts: string[] = [];
        if (typeof p.carbG === 'number' && p.carbG > 0) parts.push(`${Math.round(p.carbG)}g碳`);
        if (typeof p.caffeineMg === 'number' && p.caffeineMg > 0) parts.push(`${Math.round(p.caffeineMg)}mg咖`);
        return parts.length > 0 ? `${p.name}(${parts.join('/')})` : p.name;
      })
      .join('、');
    zhLines.push(
      `【车上补给柜】：在用 ${compactSpecs}（记餐遇到同名胶/补剂直接按此规格算；算分时吃胶调 plan_on_bike_fueling 工具）`
    );
  }
  if (dietaryAndGoalFacts.length > 0) {
    zhLines.push(
      `【用户饮食禁忌、偏好与个性化营养诉求】：${dietaryAndGoalFacts
        .slice(0, 8)
        .map((f) => f.summaryZh)
        .join('；')}`
    );
  }

  // 4-Tier Arbitrated Constraints (P0 > P1 > P2 > P3): omit redundant green-sleep ADVISORY on daily_chat since sleep line already states it
  const promptConstraints =
    params.surface === 'daily_chat'
      ? constraints.filter((c) => c.code !== 'PERSONAL_SLEEP_NORM_GREEN')
      : constraints;
  if (promptConstraints.length > 0) {
    zhLines.push('【仲裁指令（HARD_VETO 硬拦截 / SOFT_CAUTION 软警示）】');
    for (const c of promptConstraints) {
      zhLines.push(`- (${c.priority} · ${c.enforcementLevel}) ${c.directiveZh}`);
    }
  }

  if (nutrSignals.ironEvidenceZh && !constraints.some((c) => c.code.includes('IRON'))) {
    zhLines.push(`- ${nutrSignals.ironEvidenceZh}`);
  }
  if (nutrSignals.glycogenEvidenceZh && !constraints.some((c) => c.code.includes('GLYCOGEN'))) {
    zhLines.push(`- ${nutrSignals.glycogenEvidenceZh}`);
  }
  if (nutrSignals.micronutrientSummary14dZh) {
    zhLines.push(`- ${nutrSignals.micronutrientSummary14dZh}`);
  }
  if (nutrSignals.creatineWaterNoteZh) {
    zhLines.push(`- ${nutrSignals.creatineWaterNoteZh}`);
  }

  // Only emit triggered science knowledge nodes when an actual physiological alert or non-trivial diagnostic fired
  if (triggeredKnowledgeZh.length > 0 && (params.surface !== 'daily_chat' || promptConstraints.length > 0)) {
    zhLines.push('【命中运动科学要点】');
    for (const k of triggeredKnowledgeZh) {
      zhLines.push(`- ${k}`);
    }
  }

  const enLines: string[] = [
    `[Coach Brain · Living Dossier & Live Baselines]`,
    loadHistoryUnavailable
      ? `- Fitness & Load: FTP ${dossier.physiology.settingFtp}W (${dossier.physiology.wKg} W/kg, typical Z2 ~${z2LowW}–${z2HighW}W) — note: external ride load history is omitted in chat; NEVER assume 0 TSS/CTL or tell the rider their recent load is empty or completely fresh; coach from FTP, calendar, and rider feel (ask briefly about recent rides if needed).`
      : `- Fitness & Load: FTP ${dossier.physiology.settingFtp}W (${dossier.physiology.wKg} W/kg) · True CTL ${dossier.baselines.ctl} / ATL ${dossier.baselines.atl} / TSB ${dossier.baselines.tsb >= 0 ? '+' : ''}${dossier.baselines.tsb} (${dossier.baselines.recoveryTier}) · 3d TSS ${dossier.baselines.recent3dTss} / 7d TSS ${dossier.baselines.recent7dTss}`,
    `- 90d Structure: ${dossier.structure.bottleneckHeadlineEn}`,
    `- 3D Chrono-Habits: ${dossier.chrono.weeklyRhythmSummaryEn} | ${dossier.chrono.dailyWindowSummaryEn} | ${dossier.chrono.sleepSummaryEn}`,
  ];
  if (dossier.baselines.wellnessTrajectoryEn) {
    enLines.push(`- ${dossier.baselines.wellnessTrajectoryEn}`);
  }
  if (dossier.baselines.z2EfRecent !== null) {
    enLines.push(
      `- Aerobic Efficiency (EF = NP/HR): recent ${dossier.baselines.z2EfRecent.toFixed(2)}${
        dossier.baselines.z2EfBaseline !== null ? ` (baseline ${dossier.baselines.z2EfBaseline.toFixed(2)})` : ''
      }`
    );
  }
  if (fp.recoveryHalfLifeSummaryEn) enLines.push(`- ${fp.recoveryHalfLifeSummaryEn}`);
  if (fp.greyZoneSummaryEn) enLines.push(`- ${fp.greyZoneSummaryEn}`);
  if (fp.lateRideSummaryEn) enLines.push(`- ${fp.lateRideSummaryEn}`);
  if (fp.strengthSynergySummaryEn) enLines.push(`- ${fp.strengthSynergySummaryEn}`);
  if (fp.personalDriftTriggerEn) enLines.push(`- ${fp.personalDriftTriggerEn}`);
  if (fp.fourWeekSplitLedgerEn) enLines.push(`- ${fp.fourWeekSplitLedgerEn}`);
  if (fp.workoutPreferenceEn) enLines.push(`- ${fp.workoutPreferenceEn}`);
  if (includeWeeklyBudgetInPrompt) {
    enLines.push(formatWeeklyBudgetForPrompt(weeklyBudget, 'en'));
  }
  if (safeCrossSport.length > 0) {
    const runs7d = crossRecent7d.filter((c) => c.sport === 'run');
    const swims7d = crossRecent7d.filter((c) => c.sport === 'swim');
    const combined3dTss = dossier.baselines.recent3dTss + cross3dTss;
    const combined7dTss = dossier.baselines.recent7dTss + cross7dTss;
    enLines.push('[Triathlon / Multi-Sport Systemic Load (Swim · Bike · Run)]');
    enLines.push(
      `- 7d cross-sport: Run ${runs7d.length}x (${runs7d.reduce((s, c) => s + c.durationMin, 0)}m, ${runs7d.reduce((s, c) => s + c.tss, 0)} TSS) | Swim ${swims7d.length}x (${swims7d.reduce((s, c) => s + c.durationMin, 0)}m, ${swims7d.reduce((s, c) => s + c.tss, 0)} TSS) · Combined Bike+Cross: 3d ${combined3dTss} TSS / 7d ${combined7dTss} TSS`
    );
    for (const c of [...safeCrossSport].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 5)) {
      const distPart =
        c.distanceKm && c.distanceKm > 0
          ? c.sport === 'swim'
            ? `, ${Math.round(c.distanceKm * 1000)}m`
            : `, ${c.distanceKm}km`
          : '';
      enLines.push(
        `- ${c.date} [${c.sport.toUpperCase()}] "${c.name}" (${c.durationMin}m${distPart}, ${Math.round(c.tss)} TSS, ~${Math.round(c.estKcal)} kcal${c.isQuality ? ', quality' : ''})`
      );
    }
    enLines.push(
      `- Triathlon rule: NEVER judge load from cycling TSS alone. Running carries heavy eccentric leg load (after hard/long runs, favor smooth >=90rpm cadence or Z2 spin and avoid low-cadence grinding); swimming adds central aerobic & glycogen load without blocking lower-body watts; account for combined swim/run kcal & carbs on double/brick days.`
    );
  }
  if (yesterdayMissed) {
    enLines.push(
      `[Missed Yesterday Session — Zero Guilt]: Yesterday's (${yesterdayMissed.date.slice(5)}) "${yesterdayMissed.title}" wasn't ridden. When discussing upcoming training, stay warm and relaxed — offer A/B structuredCard options to either slide it to an open day or absorb it cleanly into the week.`
    );
  }
  if (tomorrowPreload && (params.localHour === undefined || params.localHour >= 14)) {
    enLines.push(
      `[Tomorrow Key Session Glycogen & Fuel Prep]: Tomorrow (${tomorrowPreload.date.slice(5)}) has "${tomorrowPreload.title}" (${tomorrowPreload.durationMin}m, ~${tomorrowPreload.estTss} TSS / ~${tomorrowPreload.estKj} kJ). When discussing dinner or tomorrow's ride, align tonight's carb preload and call plan_on_bike_fueling to prep bottles/gels from the cabinet.`
    );
  }
  if (ftpBreakthrough) {
    enLines.push(
      `[FTP Breakthrough Signal]: Recent (${ftpBreakthrough.rideDate.slice(5)}) ${ftpBreakthrough.basis} effort hit ${ftpBreakthrough.rawWatts}W -> eFTP ~${ftpBreakthrough.suggestedFtp}W (+${ftpBreakthrough.deltaWatts}W over current ${dossier.physiology.settingFtp}W). Highlight this evidence when relevant and use update_athlete_metrics if the rider confirms updating FTP.`
    );
  }
  if (activeCorrections.length > 0) {
    enLines.push('[Active Retraction Ledger — strictly obey]');
    for (const c of activeCorrections.slice(0, 4)) {
      enLines.push(`- ${c.verifiedTruth} (retracted: ${c.retractedClaim})`);
    }
  }
  if (activeTempStates.length > 0) {
    enLines.push('[Active Temporary States — auto-expire after date, treat as short-term NOT permanent]');
    for (const s of activeTempStates.slice(0, 5)) {
      enLines.push(`- ${s.labelEn} (valid until ${s.expiresAtDate})`);
    }
  }
  if (effectivePantry.length > 0) {
    enLines.push(
      `[On-Bike Gel Pantry — use plan_on_bike_fueling / get_fuel_pantry tools for exact gel/bottle counts & <=200mg safe caffeine timing]: ${formatFuelPantryBriefLine(effectivePantry, 'en')}`
    );
  }
  if (dietaryAndGoalFacts.length > 0) {
    enLines.push(
      `[User Dietary Restrictions, Preferences & Nutrition Goals — strictly obey, NEVER suggest allergens/dislikes]: ${dietaryAndGoalFacts
        .slice(0, 8)
        .map((f) => f.summaryEn || f.summaryZh)
        .join('; ')}`
    );
  }
  if (otherFacts.length > 0) {
    enLines.push(
      `[Personal Profile Facts]: ${otherFacts
        .slice(0, 6)
        .map((f) => f.summaryEn || f.summaryZh)
        .join('; ')}`
    );
  }
  if (constraints.length > 0) {
    enLines.push('[Priority Arbitration Rules (HARD_VETO blocks; SOFT_CAUTION allows with Bailout Rule)]');
    for (const c of constraints) {
      enLines.push(`- (${c.priority} · ${c.enforcementLevel}) ${c.directiveEn}`);
    }
  }
  if (triggeredKnowledgeEn.length > 0) {
    enLines.push('[Triggered Science Nodes]');
    for (const k of triggeredKnowledgeEn) enLines.push(`- ${k}`);
  }

  return {
    dossier,
    brain,
    weeklyBudget,
    loadHistoryUnavailable,
    nutrSignals,
    deadLegs,
    biomech,
    constraints,
    effectiveMaxDurationMin,
    blockHighIntensity,
    hardVetoHighIntensity,
    softCautionActive,
    hardVetoReasons,
    softCautionReasons,
    triggeredKnowledge: params.locale === 'en' ? triggeredKnowledgeEn : triggeredKnowledgeZh,
    promptBriefZh: zhLines.join('\n'),
    promptBriefEn: enLines.join('\n'),
  };
}
