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
  CustomFuelProduct,
  DailyNutritionDashboard,
  MealLogEntry,
  MicronutrientLogEntry,
  StrengthActivityRecord,
  WellnessSnapshot,
} from '../../../src/types.ts';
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
  nutrSignals: MicronutrientAndFuelSignals;
  deadLegs: DeadLegsDiagnosis;
  biomech: RideBiomechanicsAlert | null;
  constraints: CoachConstraint[];
  effectiveMaxDurationMin: number | null;
  blockHighIntensity: boolean;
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
  wellnessRecent?: WellnessSnapshot[];
  strengthActivities?: StrengthActivityRecord[];
  nutritionLogs?: Record<string, MealLogEntry[]>;
  micronutrientLogs?: Record<string, MicronutrientLogEntry[]>;
  todayDashboard?: DailyNutritionDashboard | null;
  customFuelPantry?: CustomFuelProduct[] | null;
  coachMemory?: CoachMemoryProfile | null;
  coachBrain?: CoachBrainState | null;
  userText?: string;
  availableMin?: number | null;
  localHour?: number;
  todayPlannedTitle?: string | null;
  focusActivity?: ActivityRecord | null;
  locale?: 'zh' | 'en';
}): CompiledCoachContext {
  const safeActivities = Array.isArray(params.activities) ? params.activities : [];
  const brain = ensureCoachBrain(params.coachBrain, params.coachMemory);
  const dossier = buildAthleteDossier({
    activities: safeActivities,
    wellnessRecent: params.wellnessRecent,
    strengthActivities: params.strengthActivities,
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

  const { constraints, effectiveMaxDurationMin, blockHighIntensity } = evaluateGlobalArbitration({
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

  // Assemble compact, zero-conflict Chinese coach brief
  const zhLines: string[] = [
    `【主私教大脑 · 活体画像与实时基线】`,
    `- 体能与真实负荷：FTP ${dossier.physiology.settingFtp}W (${dossier.physiology.wKg} W/kg) · 真实 CTL ${dossier.baselines.ctl} / ATL ${dossier.baselines.atl} / TSB ${dossier.baselines.tsb >= 0 ? '+' : ''}${dossier.baselines.tsb}（恢复分档：${dossier.baselines.recoveryTier}）· 近3天 ${dossier.baselines.recent3dTss} TSS`,
    `- 90天结构诊断：${dossier.structure.bottleneckHeadlineZh}${dossier.structure.isCantRestPersona ? '；执行脾气：恢复日爱加戏（能练不会停）' : ''}`,
    `- 三维时间生物钟：① 周节律：${dossier.chrono.weeklyRhythmSummaryZh}；② 时段锚点：${dossier.chrono.dailyWindowSummaryZh}；③ 睡眠标尺：${dossier.chrono.sleepSummaryZh}`,
  ];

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
  if (effectivePantry.length > 0) {
    zhLines.push(
      `【车上补给柜（已接入 get_fuel_pantry / plan_on_bike_fueling 工具，涉及具体骑行/比赛/长课吃胶补水时请优先调工具精确排布，严禁凭空编造根数或突破 200mg 咖啡因上限）】：${formatFuelPantryBriefLine(effectivePantry, 'zh')}`
    );
  }
  if (dietaryAndGoalFacts.length > 0) {
    zhLines.push(
      `【用户饮食禁忌、偏好与个性化营养诉求（必须严格遵守，严禁推荐忌口/过敏食材）】：${dietaryAndGoalFacts
        .slice(0, 8)
        .map((f) => f.summaryZh)
        .join('；')}`
    );
  }
  if (otherFacts.length > 0) {
    zhLines.push(
      `【全局个人特征】：${otherFacts
        .slice(0, 6)
        .map((f) => f.summaryZh)
        .join('；')}`
    );
  }

  // 4-Tier Arbitrated Constraints (P0 > P1 > P2 > P3)
  if (constraints.length > 0) {
    zhLines.push('【最高优先级仲裁指令与诊断结论（严格照此决策，禁止违背或自相矛盾）】');
    for (const c of constraints) {
      zhLines.push(`- (${c.priority}) ${c.directiveZh}`);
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

  if (triggeredKnowledgeZh.length > 0) {
    zhLines.push('【命中骑行运动科学图谱节点】');
    for (const k of triggeredKnowledgeZh) {
      zhLines.push(`- ${k}`);
    }
  }

  const enLines: string[] = [
    `[Coach Brain · Living Dossier & Live Baselines]`,
    `- Fitness & Load: FTP ${dossier.physiology.settingFtp}W (${dossier.physiology.wKg} W/kg) · True CTL ${dossier.baselines.ctl} / ATL ${dossier.baselines.atl} / TSB ${dossier.baselines.tsb >= 0 ? '+' : ''}${dossier.baselines.tsb} (${dossier.baselines.recoveryTier}) · 3d TSS ${dossier.baselines.recent3dTss}`,
    `- 90d Structure: ${dossier.structure.bottleneckHeadlineEn}`,
    `- 3D Chrono-Habits: ${dossier.chrono.weeklyRhythmSummaryEn} | ${dossier.chrono.dailyWindowSummaryEn} | ${dossier.chrono.sleepSummaryEn}`,
  ];
  if (activeCorrections.length > 0) {
    enLines.push('[Active Retraction Ledger — strictly obey]');
    for (const c of activeCorrections.slice(0, 4)) {
      enLines.push(`- ${c.verifiedTruth} (retracted: ${c.retractedClaim})`);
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
    enLines.push('[Priority Arbitration Rules]');
    for (const c of constraints) {
      enLines.push(`- (${c.priority}) ${c.directiveEn}`);
    }
  }
  if (triggeredKnowledgeEn.length > 0) {
    enLines.push('[Triggered Science Nodes]');
    for (const k of triggeredKnowledgeEn) enLines.push(`- ${k}`);
  }

  return {
    dossier,
    brain,
    nutrSignals,
    deadLegs,
    biomech,
    constraints,
    effectiveMaxDurationMin,
    blockHighIntensity,
    triggeredKnowledge: params.locale === 'en' ? triggeredKnowledgeEn : triggeredKnowledgeZh,
    promptBriefZh: zhLines.join('\n'),
    promptBriefEn: enLines.join('\n'),
  };
}
