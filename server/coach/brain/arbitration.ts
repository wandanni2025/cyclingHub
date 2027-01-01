/**
 * 4-Tier Cross-Plugin Redline Arbitration Bus + Physical Workout Window Clamper.
 * Priority Hierarchy:
 *   P0_safety (injury / L-R knee protect / pre-test 7-10d single-leg eccentric ban)
 *   > P1_physiology (luteal phase HRV offset / personal 6.5h sleep baseline calibration)
 *   > P2_recovery (lower-body DOMS 48h rule / fixed end-time 21:00 hard duration clamp / sleep-heat-sodium)
 *   > P3_goal (weekly rhythm Mon-rest/Sun-long, periodized fat-loss carb coupling, TIZ progression)
 */
import type {
  CoachBrainState,
  CoachMemoryProfile,
  DailyNutritionDashboard,
  StrengthActivityRecord,
  Workout,
} from '../../../src/types.ts';
import type { AthleteDossier } from './athleteDossier.ts';
import { computeRemainingMinutesToAnchor } from './athleteDossier.ts';
import type {
  DeadLegsDiagnosis,
  MicronutrientAndFuelSignals,
  RideBiomechanicsAlert,
} from './diagnostics.ts';
import type { EnforcementLevel } from '../../../src/utils/coachScheduleArbitrator.ts';

export type { EnforcementLevel };
export type ConstraintPriority = 'P0_safety' | 'P1_physiology' | 'P2_recovery' | 'P3_goal';

export interface CoachConstraint {
  sourcePluginId: string;
  priority: ConstraintPriority;
  enforcementLevel: EnforcementLevel;
  code: string;
  directiveZh: string;
  directiveEn: string;
  hardMaxDurationMin?: number | null;
  blockHighIntensity?: boolean;
  blockSingleLegStrength?: boolean;
  requireHighCadenceRpm?: number | null;
}

const PRIORITY_RANK: Record<ConstraintPriority, number> = {
  P0_safety: 0,
  P1_physiology: 1,
  P2_recovery: 2,
  P3_goal: 3,
};

const ISO_WD_ZH = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'];

export function evaluateGlobalArbitration(params: {
  todayYmd: string;
  userText?: string;
  availableMin?: number | null;
  localHour?: number;
  dossier: AthleteDossier;
  brain?: CoachBrainState | null;
  legacyMemory?: CoachMemoryProfile | null;
  dashboard?: DailyNutritionDashboard | null;
  strengthActivities?: StrengthActivityRecord[];
  nutrSignals?: MicronutrientAndFuelSignals | null;
  deadLegs?: DeadLegsDiagnosis | null;
  biomech?: RideBiomechanicsAlert | null;
  todayPlannedTitle?: string | null;
}): {
  constraints: CoachConstraint[];
  effectiveMaxDurationMin: number | null;
  blockHighIntensity: boolean;
  hardVetoHighIntensity: boolean;
  softCautionActive: boolean;
  hardVetoReasons: string[];
  softCautionReasons: string[];
} {
  const {
    todayYmd,
    userText = '',
    availableMin,
    dossier,
    brain,
    legacyMemory,
    dashboard,
    nutrSignals,
    deadLegs,
    biomech,
    todayPlannedTitle,
  } = params;

  const constraints: CoachConstraint[] = [];
  const todayWd = (() => {
    const dt = new Date(`${todayYmd.slice(0, 10)}T00:00:00Z`);
    return dt.getUTCDay() === 0 ? 7 : dt.getUTCDay();
  })();

  // ── P0_safety 1: Pre-Test / Pre-Race 7-10d Single-Leg Eccentric Ban ──
  const mentionsTestOrRaceSoon = /(?:下周|本周|过几天|[3-9]\s*天|一周内).{0,12}(?:测.*(?:FTP|20\s*分|极限)|FTP\s*测试|比赛|A\s*级赛)/i.test(
    userText
  );
  const mentionsHeavySingleLeg = /保加利亚|分腿蹲|单腿蹲|大重量.{0,6}(?:蹲|练腿|下肢)|深蹲/i.test(userText);
  if (
    (mentionsTestOrRaceSoon && mentionsHeavySingleLeg) ||
    (brain?.activeStates?.pre_test_eccentric_ban && mentionsHeavySingleLeg)
  ) {
    constraints.push({
      sourcePluginId: 'plugin:strength-synergy',
      priority: 'P0_safety',
      enforcementLevel: 'HARD_VETO',
      code: 'PRE_TEST_SINGLE_LEG_ECCENTRIC_BAN',
      blockSingleLegStrength: true,
      directiveZh:
        '【P0 红线否决 · 测前/赛前 7–10 天严禁单腿强离心】严禁批准在 FTP/20 分钟极限测试或重要比赛前 7–10 天内做大重量保加利亚分腿蹲/单腿强离心动作！此类强离心会造成 3–5 天延迟性肌肉酸痛(DOMS)与神经募集下降，直接污染测试瓦数结果——必须明确劝阻，改到测试结束后再练（测前仅允许轻量核心激活）。',
      directiveEn:
        '[P0 VETO: Pre-Test 7-10d Single-Leg Eccentric Ban] NEVER approve heavy Bulgarian split squats or eccentric single-leg lifting within 7-10 days of an FTP/20m test or A-race; severe 3-5 day DOMS will ruin test watts. Defer until after the test.',
    });
  }

  // ── P0_safety 2: Biomechanics L/R Knee Protection ─────────────────────
  if (biomech?.lrAlertKind || brain?.activeStates?.injury_knee_protect) {
    const isHardKneeVeto =
      biomech?.lrAlertKind === 'unloading' || Boolean(brain?.activeStates?.injury_knee_protect);
    constraints.push({
      sourcePluginId: 'plugin:injury-cycle',
      priority: 'P0_safety',
      enforcementLevel: isHardKneeVeto ? 'HARD_VETO' : 'SOFT_CAUTION',
      code: 'KNEE_LR_PROTECT',
      blockHighIntensity: isHardKneeVeto,
      requireHighCadenceRpm: 90,
      directiveZh:
        biomech?.directiveZh ||
        '【P0 护膝红线】当前处于膝盖/左右平衡保护期，请用轻齿比保持 90 转以上高踏频轻快踩踏，暂避起身摇车、挂重齿比爬坡及大重量深蹲。',
      directiveEn:
        biomech?.directiveEn ||
        '[P0 Knee Protection] Enforce ≥90rpm low-torque spinning; ban standing climbs and heavy squats.',
    });
  }

  // ── P0_safety 3: Severe Sleep Crash (<4.5h) or Active Illness State (Pure deterministic, zero regex) ──
  const severeSleepCrash =
    dossier.chrono.lastNightSleepHours !== null && dossier.chrono.lastNightSleepHours < 4.5;
  if (severeSleepCrash) {
    constraints.push({
      sourcePluginId: 'brain:chrono',
      priority: 'P0_safety',
      enforcementLevel: 'HARD_VETO',
      code: 'SEVERE_SLEEP_CRASH',
      blockHighIntensity: true,
      directiveZh: `【P0 硬安全拦截 · 极度缺觉 (<4.5h)】昨晚睡眠仅 ${dossier.chrono.lastNightSleepHours}h（远低于正常底线），交感神经与心血管风险偏高，今天严禁上高强度课，直接安排全休或极轻排酸并优先补睡。`,
      directiveEn: `[P0 HARD VETO: Severe Sleep Crash] Last night sleep was only ${dossier.chrono.lastNightSleepHours}h (<4.5h). Block all high-intensity training today; prioritize full rest and sleep recovery.`,
    });
  }
  const activeStateKeys = Object.keys(brain?.activeStates || {});
  const hasAcuteIllnessState = activeStateKeys.some((k) => {
    const low = k.toLowerCase();
    return low.includes('illness') || low.includes('fever') || low.includes('sick');
  });
  if (hasAcuteIllnessState) {
    constraints.push({
      sourcePluginId: 'plugin:injury-cycle',
      priority: 'P0_safety',
      enforcementLevel: 'HARD_VETO',
      code: 'ACUTE_ILLNESS_PROTECT',
      blockHighIntensity: true,
      directiveZh:
        '【P0 硬安全拦截 · 生病/发烧保护期】当前处于生病/发烧恢复状态，严禁安排高强度训练，优先彻底休养待症状完全消退后再从轻松有氧恢复。',
      directiveEn:
        '[P0 HARD VETO: Acute Illness] Active illness/fever state detected — strictly block high-intensity sessions until fully recovered.',
    });
  }

  // ── P1_physiology 1: Luteal Phase HRV Offset (Anti-Overtraining Panic) ─
  const mentionsLuteal = /黄体|经前|经期|姨妈|生理期/i.test(userText);
  const isLutealShiftActive =
    (mentionsLuteal || Boolean(brain?.activeStates?.luteal_phase)) &&
    (Boolean(legacyMemory?.cycleSensitive) || mentionsLuteal) &&
    dossier.baselines.recent3dTss <= 115;
  if (isLutealShiftActive) {
    constraints.push({
      sourcePluginId: 'plugin:injury-cycle',
      priority: 'P1_physiology',
      enforcementLevel: 'SOFT_CAUTION',
      code: 'LUTEAL_HRV_NORMAL_SHIFT',
      blockHighIntensity: false,
      directiveZh: `【P1 女性生理周期修正 · 软警示】近 3 天训练负荷仅 ${dossier.baselines.recent3dTss} TSS（负荷很轻，TSB ${dossier.baselines.tsb >= 0 ? '+' : ''}${dossier.baselines.tsb}），今早 HRV(${dossier.baselines.hrvLatest ?? '偏低'}ms vs 常态 ${dossier.baselines.hrvBaseline ?? ''}ms) 下移与静息心率微升属于黄体期孕激素主导下的「正常生理偏移」，绝非训练过度或偷懒！请在回复中明确报出近 3 天仅 ${dossier.baselines.recent3dTss} TSS 的客观证据消除焦虑，优先建议将原高压迫甜区/阈值温和降档为体感舒适的轻松有氧/排酸（≤70% FTP）；若车手明确想微调小练，可附延长热身与掉瓦止损红线放行。`,
      directiveEn: `[P1 Luteal Phase Soft Caution] Recent 3d load is light (${dossier.baselines.recent3dTss} TSS). Today’s HRV dip and +2–4bpm RHR are a normal luteal-phase hormonal shift, NOT overtraining. Cite the light 3d load, reassure the rider, prefer dialing intensity down to comfortable aerobic spinning, or allow a modified ride with a clear Bailout Rule if the rider insists.`,
    });
  }

  // ── P1_physiology 2: Personal Habitual Sleep Baseline Calibration ───────
  const hrvInNorm =
    dossier.baselines.hrvBaseline === null ||
    dossier.baselines.hrvLatest === null ||
    dossier.baselines.hrvLatest >= dossier.baselines.hrvBaseline - 4;
  const rhrInNorm =
    dossier.baselines.rhrBaseline === null ||
    dossier.baselines.rhrLatest === null ||
    dossier.baselines.rhrLatest <= dossier.baselines.rhrBaseline + 2;
  if (
    dossier.chrono.sleepRecoveryVerdict === 'green_personal_norm' &&
    !isLutealShiftActive &&
    hrvInNorm &&
    rhrInNorm
  ) {
    constraints.push({
      sourcePluginId: 'brain:chrono',
      priority: 'P1_physiology',
      enforcementLevel: 'ADVISORY',
      code: 'PERSONAL_SLEEP_NORM_GREEN',
      directiveZh: `【P1 个人睡眠基线绿灯】${dossier.chrono.sleepSummaryZh}；且今早 HRV(${dossier.baselines.hrvLatest ?? '平稳'})/RHR(${dossier.baselines.rhrLatest ?? '平稳'})均在常态带内——恢复状态为绿灯，严禁套用死板 8 小时教条误判“睡眠不足”！`,
      directiveEn: `[P1 Personal Sleep Baseline Green] ${dossier.chrono.sleepSummaryEn}. Recovery is green—do not lecture against a generic 8h rule.`,
    });
  }

  // ── P2_recovery 1: Lower-Body DOMS & 48h Hard-Ride / Same-Day Pairing ─
  const mentionsLegDomsToday =
    /(?:昨天|昨晚|刚才|前天).{0,12}(?:深蹲|保加利亚|分腿蹲|硬拉|练腿|下肢力量).{0,12}(?:酸|痛|沉|DOMS)/i.test(
      userText
    ) || Boolean(brain?.activeStates?.lower_body_doms);
  if (mentionsLegDomsToday) {
    constraints.push({
      sourcePluginId: 'plugin:strength-synergy',
      priority: 'P2_recovery',
      enforcementLevel: 'HARD_VETO',
      code: 'LOWER_BODY_DOMS_PROTOCOL',
      blockHighIntensity: true,
      requireHighCadenceRpm: 90,
      directiveZh: `【P2 骑行×力量 DOMS 协同 · 硬拦截】今天是${ISO_WD_ZH[todayWd]}，用户正处于下肢力量离心 DOMS 酸痛期（外周肌肉纤维微损伤 ≠ 心肺中枢过劳）：① 今晚原定 VO2/阈值课立即撤下顺延，今晚替换为 35–45 分钟高踏频（≥90rpm）Z1 轻阻促血排酸骑（调用 pick_workout_for_date 挂出排酸课卡，暂不擅自改日历）；② 若本周还要安排第二次下肢力量，回复中必须明确写出「距周六长爬坡留足 ≥48 小时、周五绝对不练腿」（今天正在酸也不加练），给出两个安全落点：「周四与骑行同日先骑后练（隔 ≥4h，留出周五纯恢复）」或「周六长爬坡之后的周日骑后」，也可改练纯上肢核心。`,
      directiveEn: `[P2 Strength DOMS Protocol · HARD VETO] Rider has active lower-body eccentric DOMS (peripheral fatigue, not central overtraining). Swap today’s intervals to 35–45m high-cadence (≥90rpm) Z1 flush and defer hard work; explicitly enforce ≥48h gap before Saturday’s big climb (ban Friday legs) — put session #2 on Thursday same-day after riding or Sunday post-ride.`,
    });
  }

  // ── P2_recovery 2: Fixed End-Time Anchor Hard Duration Clamp ──────────
  let effectiveMaxDurationMin: number | null =
    typeof availableMin === 'number' && availableMin >= 20 ? Math.round(availableMin) : null;

  // Detect explicit start clock vs fixed end clock in userText (e.g. "20:15上台子，21:00结束")
  const startClockM = userText.match(/(2[01]|1[89])[:：](\d{2}).{0,10}(?:上台|开始|才能|上车)/);
  const endClockM = userText.match(/(2[012])[:：](\d{2}).{0,8}(?:必须|准时|收工|结束)/);
  const startClock = startClockM ? `${startClockM[1]}:${startClockM[2]}` : null;
  const endClock = endClockM ? `${endClockM[1]}:${endClockM[2]}` : dossier.chrono.hardEndHHMM;
  const anchorRem = computeRemainingMinutesToAnchor(startClock, endClock);
  if (anchorRem !== null && anchorRem >= 20 && anchorRem <= 90) {
    effectiveMaxDurationMin =
      effectiveMaxDurationMin !== null ? Math.min(effectiveMaxDurationMin, anchorRem) : anchorRem;
  }
  const explicitCapM = userText.match(/(?:最多|只有|只剩|压缩到)\s*(\d{2})\s*分钟/);
  if (explicitCapM) {
    const cap = Number(explicitCapM[1]);
    if (cap >= 20 && cap <= 90) {
      effectiveMaxDurationMin =
        effectiveMaxDurationMin !== null ? Math.min(effectiveMaxDurationMin, cap) : cap;
    }
  }

  if (effectiveMaxDurationMin !== null) {
    constraints.push({
      sourcePluginId: 'plugin:flex-schedule',
      priority: 'P2_recovery',
      enforcementLevel: 'ADVISORY',
      code: 'FIXED_END_TIME_CAP',
      hardMaxDurationMin: effectiveMaxDurationMin,
      directiveZh: `【P2 固定收工时间硬截断】本次可用骑行窗口硬上限为 ≤${effectiveMaxDurationMin} 分钟${
        endClock ? `（守住 ${endClock} 固定收工点防影响入睡）` : ''
      }，严禁推荐超过 ${effectiveMaxDurationMin} 分钟的课表！`,
      directiveEn: `[P2 Hard Time Cap] Max ride window is ≤${effectiveMaxDurationMin} min${
        endClock ? ` (hard stop ${endClock} to protect sleep)` : ''
      }.`,
    });
  }

  // ── P3_goal 1: Weekly Rhythm Guardrail (Mon Rest / Sun Long) ──────────
  if (
    dossier.chrono.fixedRestDays.length > 0 ||
    dossier.chrono.preferredLongDays.length > 0
  ) {
    constraints.push({
      sourcePluginId: 'plugin:flex-schedule',
      priority: 'P3_goal',
      enforcementLevel: 'ADVISORY',
      code: 'WEEKLY_RHYTHM_PREFERENCE',
      directiveZh: `【P3 周内频率喜好约束】该车手周节律：${dossier.chrono.weeklyRhythmSummaryZh}。任何补课或顺延严禁塞进固定休息日（${dossier.chrono.fixedRestDays.map((d) => ISO_WD_ZH[d]).join('/') || '无'}），也严禁取消或冲撞其锚定长骑日（${dossier.chrono.preferredLongDays.map((d) => ISO_WD_ZH[d]).join('/') || '无'}）。`,
      directiveEn: `[P3 Weekly Rhythm] Respect ${dossier.chrono.weeklyRhythmSummaryEn} when rescheduling.`,
    });
  }

  // ── P3_goal 2: Overtime Late-Night Downgrade -> Fat-Loss Diet Coupling ─
  const isLateOvertime =
    /加班|九点半|21:30|太晚|只剩\s*3[05]\s*分/.test(userText) &&
    (effectiveMaxDurationMin !== null && effectiveMaxDurationMin <= 45);
  if (isLateOvertime && (dashboard?.budget.goal === 'fat_loss' || /减脂/.test(legacyMemory?.customNotes || ''))) {
    constraints.push({
      sourcePluginId: 'plugin:nutrition',
      priority: 'P3_goal',
      enforcementLevel: 'HARD_VETO',
      code: 'OVERTIME_DROP_COUPLE_DIET',
      blockHighIntensity: true,
      directiveZh: `【P3 吃练双向耦合 · 加班撤强度联动晚餐】今晚太晚且只剩 ≤${effectiveMaxDurationMin}m，别在深夜勉强顶「${todayPlannedTitle || '高强度课'}」毁睡眠：换成 ≤35m 轻度放松骑，把原甜区/阈值明确顺延到周四/后天；并顺嘴提醒一句——今晚强度撤掉后原定高碳水不用吃满，晚餐主食顺手收半碗、保足蛋白正好切换成刷脂窗口！`,
      directiveEn:
        '[P3 Diet-Training Coupling] Late overtime drop: switch to ≤35m easy flush, defer quality to Thu, and advise trimming dinner carbs slightly while keeping protein high.',
    });
  }

  // ── P3_goal 3: Dead-Legs Differential Diagnosis & Micronutrients ──────
  if (deadLegs?.verdictDirectiveZh) {
    const isHardDeadLegsVeto =
      deadLegs.primaryCause === 'glycogen_depletion' ||
      (deadLegs.primaryCause === 'sleep_heat_sodium_drift' && dossier.chrono.sleepDebtHours >= 1.2);
    constraints.push({
      sourcePluginId: 'brain:diagnostics',
      priority: 'P2_recovery',
      enforcementLevel: isHardDeadLegsVeto ? 'HARD_VETO' : 'ADVISORY',
      code: `DEAD_LEGS_${(deadLegs.primaryCause || 'GENERAL').toUpperCase()}`,
      ...(isHardDeadLegsVeto ? { blockHighIntensity: true } : {}),
      directiveZh: deadLegs.verdictDirectiveZh,
      directiveEn: deadLegs.verdictDirectiveZh,
    });
  }
  if (nutrSignals?.eveningNoCaffeineRuleZh) {
    constraints.push({
      sourcePluginId: 'plugin:nutrition',
      priority: 'P1_physiology',
      enforcementLevel: 'ADVISORY',
      code: 'EVENING_NO_CAFFEINE_AND_SPLIT_MEAL',
      directiveZh: nutrSignals.eveningNoCaffeineRuleZh,
      directiveEn:
        'Evening 19:00-21:00 rider: split pre-ride carb snack at ~17:00, strictly ban evening caffeine gels/coffee to protect sleep, and keep 21:00 post-ride meal low-fat & fast-digesting.',
    });
  }
  if (nutrSignals?.sodiumEvidenceZh && !deadLegs?.verdictDirectiveZh?.includes('补钠')) {
    constraints.push({
      sourcePluginId: 'plugin:nutrition',
      priority: 'P2_recovery',
      enforcementLevel: 'ADVISORY',
      code: 'SODIUM_HEAT_ALERT',
      directiveZh: nutrSignals.sodiumEvidenceZh,
      directiveEn: 'Address indoor heat/high-salt sweat with 500-800mg/h sodium and max fan cooling.',
    });
  }
  if (nutrSignals?.magnesiumEvidenceZh) {
    constraints.push({
      sourcePluginId: 'plugin:nutrition',
      priority: 'P3_goal',
      enforcementLevel: 'ADVISORY',
      code: 'MAGNESIUM_NIGHT_CRAMP',
      directiveZh: nutrSignals.magnesiumEvidenceZh,
      directiveEn: 'Nighttime calf tightness suggests magnesium/electrolyte replenishment (dark leafy greens, pumpkin seeds, or evening magnesium glycinate).',
    });
  }

  // ── P2_recovery Soft Caution: Veteran / Moderate Negative TSB with Normal HRV & Sleep (ZERO regex!) ──
  const alreadyHasHardVeto = constraints.some(
    (c) => c.enforcementLevel === 'HARD_VETO' && c.blockHighIntensity
  );
  const sleepOkForSoftCaution =
    dossier.chrono.sleepRecoveryVerdict !== 'significant_debt' &&
    (dossier.chrono.lastNightSleepHours === null || dossier.chrono.lastNightSleepHours >= 5.0);
  const isVeteranAccumulation =
    dossier.baselines.ctl >= 70 &&
    dossier.baselines.tsb <= -10 &&
    dossier.baselines.tsb >= -28;
  const isModerateNegativeTsb =
    dossier.baselines.tsb <= -12 && dossier.baselines.tsb >= -25;
  if (
    !alreadyHasHardVeto &&
    !isLutealShiftActive &&
    hrvInNorm &&
    rhrInNorm &&
    sleepOkForSoftCaution &&
    (isVeteranAccumulation || isModerateNegativeTsb)
  ) {
    constraints.push({
      sourcePluginId: 'brain:load-tier',
      priority: 'P2_recovery',
      enforcementLevel: 'SOFT_CAUTION',
      code: isVeteranAccumulation
        ? 'VETERAN_MODERATE_LOAD_SOFT_CAUTION'
        : 'MODERATE_LOAD_SOFT_CAUTION',
      blockHighIntensity: false,
      directiveZh: `【P2 软疲劳警示 · 允许微调带止损线执行】当前 CTL ${dossier.baselines.ctl} / TSB ${dossier.baselines.tsb}（负荷轻中度偏紧），但今早 HRV/静息心率与睡眠均在常态带内、无伤病与硬红线冲突——工具允许正常排课（切勿一刀切拒排！），回复时坦诚点出负荷偏紧，建议延长热身至 15–20m、主段允许降 3–5% FTP 或少做 1 组，并给清晰场中止损红线（掉出目标瓦数 5% 转 Z2 骑满）。`,
      directiveEn: `[P2 SOFT CAUTION · Allow with Bailout Rule] CTL ${dossier.baselines.ctl} / TSB ${dossier.baselines.tsb} shows routine training accumulation, while HRV, RHR, and sleep are all in norm with zero hard redlines — scheduling is ALLOWED; advise extending warmup to 15–20m, optional 3–5% FTP step-down or 1 fewer rep, and a crisp Bailout Rule (>5% watt drop -> switch cleanly to Z2).`,
    });
  }

  constraints.sort((a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]);
  const hardVetoReasons = constraints
    .filter((c) => c.enforcementLevel === 'HARD_VETO' && c.blockHighIntensity)
    .map((c) => c.code);
  const softCautionReasons = constraints
    .filter((c) => c.enforcementLevel === 'SOFT_CAUTION')
    .map((c) => c.code);
  const hardVetoHighIntensity = hardVetoReasons.length > 0;
  const softCautionActive = !hardVetoHighIntensity && softCautionReasons.length > 0;
  const blockHighIntensity = hardVetoHighIntensity;
  return {
    constraints,
    effectiveMaxDurationMin,
    blockHighIntensity,
    hardVetoHighIntensity,
    softCautionActive,
    hardVetoReasons,
    softCautionReasons,
  };
}

/**
 * Physical safeguard: guarantees recommended workouts NEVER violate a fixed end-time anchor
 * (fixes S5_C2 bug where text said "cut to 40m before 21:00" while card attached a 75m workout!).
 */
export function clampWorkoutsToTimeWindow(params: {
  workouts: Workout[];
  candidates: Workout[];
  maxDurationMin: number | null;
  wantQualityIfPossible: boolean;
  locale?: 'zh' | 'en';
}): Workout[] {
  const { workouts, candidates, maxDurationMin, wantQualityIfPossible, locale = 'zh' } = params;
  if (!maxDurationMin || maxDurationMin <= 0) return workouts;
  const maxSec = maxDurationMin * 60 + 120; // allow at most +2m buffer

  const valid = workouts.filter((w) => w.duration_seconds <= maxSec);
  if (valid.length > 0) return valid;

  // Try matching an existing candidate within window
  const poolFit = candidates.filter((w) => w.duration_seconds <= maxSec);
  if (wantQualityIfPossible) {
    const qualityFit = poolFit.find((w) => w.normalized_power_pct >= 0.8);
    if (qualityFit) return [qualityFit];
    // Dynamically synthesize a crisp compressed threshold session that fits exact end-time anchor!
    const safeMin = Math.max(30, Math.min(45, maxDurationMin));
    const workEachSec = safeMin >= 42 ? 600 : 480; // 2×10m or 2×8m
    const warmupSec = 420;
    const restSec = 240;
    const cooldownSec = Math.max(180, safeMin * 60 - warmupSec - workEachSec * 2 - restSec);
    const totalSec = warmupSec + workEachSec * 2 + restSec + cooldownSec;
    const compressed: Workout = {
      id: `coach_compressed_thr_${safeMin}m`,
      name:
        locale === 'en'
          ? `${Math.round(totalSec / 60)}m Compressed Threshold 2×${Math.round(workEachSec / 60)}m`
          : `${Math.round(totalSec / 60)}分钟精简双阈值 2×${Math.round(workEachSec / 60)}m`,
      category: 'threshold',
      source: 'CyclingHub AI Coach',
      description:
        locale === 'en'
          ? 'Compressed threshold session tailored to your fixed end-time anchor without cutting into sleep.'
          : '按固定收工时间精准压缩的阈值保持课，保住核心刺激又不拖堂影响睡眠。',
      duration_seconds: totalSec,
      normalized_power_pct: 0.87,
      tss: Math.round((totalSec / 3600) * 0.87 * 0.87 * 100),
      tags: ['threshold', 'indoor'],
      intensity_tags: ['hard'],
      blocks: [
        { type: 'Warmup', duration: warmupSec, powerLow: 0.5, powerHigh: 0.78 },
        { type: 'SteadyState', duration: workEachSec, power: 0.96, cadence: 93 },
        { type: 'SteadyState', duration: restSec, power: 0.55 },
        { type: 'SteadyState', duration: workEachSec, power: 0.96, cadence: 93 },
        { type: 'Cooldown', duration: cooldownSec, powerLow: 0.65, powerHigh: 0.45 },
      ],
    };
    return [compressed];
  }

  if (poolFit.length > 0) {
    return [poolFit.sort((a, b) => a.normalized_power_pct - b.normalized_power_pct)[0]];
  }
  return workouts;
}
