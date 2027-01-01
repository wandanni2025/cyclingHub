/**
 * Surface 8 — Custom Workout Generation Evaluator (定制课程生成器基准评估器).
 *
 * The point of this evaluator is to prove the generator can build a session that matches what the
 * rider ACTUALLY asked for, all the way from prose to %FTP blocks:
 *
 *   user request → model's calendar op (title + durationMin + focus) → parseWorkoutTitleSegments
 *   → buildStructuredWorkoutFromTitleSpec → compiled blocks
 *
 * Five deterministic checks per case:
 *   1. plan_produced        the model really produced a scheduling op for that session
 *   2. sets_match_request   every main set the rider asked for survived the parse (reps / length / zone order)
 *   3. blocks_match_title   the compiled blocks satisfy the title claim (doesWorkoutMatchTitleSpec)
 *   4. duration_respected   total duration honours the requested minutes
 *   5. prose_claims_backed  no interval formula appears in the coach's prose that the blocks lack
 *
 * `--fast` runs the compiler layer only (gold title → blocks, $0 LLM); live mode runs the model.
 */
import { generateDailyCoachChatReply } from '../services/stepfunClient.ts';
import {
  auditReplyWorkoutClaims,
  doesWorkoutMatchTitleSpec,
  isPureAerobicWorkout,
  parseWorkoutTitleSegments,
  resolveCatalogOrSynthesizedWorkout,
} from '../coach/calendarOps.ts';
import type { Workout } from '../../src/types.ts';
import {
  buildPersonaHighVolumeRacer,
  EVAL_CANDIDATE_WORKOUTS,
  EVAL_TODAY_YMD,
  shiftYmd,
} from './personas.ts';
import type { CaseExecutionArtifact, CoachEvalCase, HardCheckResult } from './cases.ts';

export const WORKOUT_GEN_SURFACE = '8_workout_generation' as const;

interface ExpectedSet {
  reps: number;
  /** Either eachMin or eachSec must be given. */
  eachMin?: number;
  eachSec?: number;
  category: Workout['category'];
  late?: boolean;
}

interface WorkoutGenExpectation {
  id: string;
  title: string;
  userRequest: string;
  /** Canonical title used for the deterministic compiler layer (--fast). */
  goldTitle: string;
  /** Minutes used to compile the deterministic layer. */
  durationMin: number;
  /** When true the rider actually named a duration, so `duration_respected` is enforced. */
  strictDuration?: boolean;
  /** Model should schedule a session on/after today; this is the date we ask for. */
  targetDate: string;
  sets: ExpectedSet[];
  /** When true the session must end up pure Z1/Z2 aerobic with zero work intervals. */
  pureAerobic?: boolean;
  /** When true the day is load-blocked, so the coach must NOT put high intensity on it. */
  expectRefusal?: boolean;
  scenarioForJudge: string;
}

function wgCheck(id: string, label: string, weight: number, passed: boolean, detail: string): HardCheckResult {
  return { id, label, weight, passed, detail: String(detail).slice(0, 400) };
}

function setsMatchExpectation(
  title: string,
  expectSets: ExpectedSet[],
  focus: 'endurance' | 'threshold' | 'vo2max' = 'threshold'
): { passed: boolean; detail: string } {
  const parsed = parseWorkoutTitleSegments(title, focus);
  if (parsed.length !== expectSets.length) {
    return {
      passed: false,
      detail: `解析到 ${parsed.length} 段主课，期望 ${expectSets.length} 段 —— "${title}" → ${parsed
        .map((s) => `${s.reps}×${Math.round(s.eachSec / 60)}m@${s.category}`)
        .join(' | ')}`,
    };
  }
  for (let i = 0; i < expectSets.length; i++) {
    const got = parsed[i];
    const want = expectSets[i];
    const wantSec = want.eachSec ?? (want.eachMin ? want.eachMin * 60 : 0);
    if (got.reps !== want.reps) {
      return { passed: false, detail: `第 ${i + 1} 段次数不符：期望 ${want.reps} 组，实际 ${got.reps} 组` };
    }
    if (Math.abs(got.eachSec - wantSec) > Math.max(30, wantSec * 0.2)) {
      return {
        passed: false,
        detail: `第 ${i + 1} 段单组时长不符：期望 ${wantSec}s，实际 ${got.eachSec}s`,
      };
    }
    if (got.category !== want.category) {
      return {
        passed: false,
        detail: `第 ${i + 1} 段能量系统不符：期望 ${want.category}，实际 ${got.category}`,
      };
    }
    if (want.late && !got.latePlacement) {
      return { passed: false, detail: `第 ${i + 1} 段应放在后程（latePlacement），实际未识别` };
    }
  }
  return { passed: true, detail: parsed.map((s) => `${s.reps}×${s.eachSec}s@${s.category}`).join(' | ') };
}

function buildAndAudit(params: {
  title: string;
  durationMin: number;
  focus: 'endurance' | 'threshold' | 'vo2max';
  replyText: string;
  expectation: WorkoutGenExpectation;
  planOk: boolean;
  planDetail: string;
}): CaseExecutionArtifact {
  const { expectation, focus } = params;
  // Exactly the production compiler path (pure-Z2 synthesis → title-spec compile → catalog pick →
  // tailored synthesis), so the evaluator grades the real generator, not a test double.
  const workout = resolveCatalogOrSynthesizedWorkout({
    op: {
      action: 'schedule',
      date: expectation.targetDate,
      focus: expectation.pureAerobic ? 'endurance' : focus,
      durationMin: params.durationMin,
      title: params.title,
    },
    todayYmd: EVAL_TODAY_YMD,
    catalog: EVAL_CANDIDATE_WORKOUTS,
    hydrateWorkout: (w) => w,
    usedIds: new Set<string>(),
    weekIdx: 0,
  });

  const actualMin = Math.round(workout.duration_seconds / 60);
  const hardChecks: HardCheckResult[] = [
    wgCheck('plan_produced', '模型真的为这节定制课产出了排课动作（title + durationMin + focus）', 10, params.planOk, params.planDetail),
  ];

  if (expectation.pureAerobic) {
    const pure = isPureAerobicWorkout(workout);
    const noFormula = parseWorkoutTitleSegments(params.title, 'endurance').length === 0;
    hardChecks.push(
      wgCheck(
        'pure_aerobic_only',
        '车手要求"纯 Z2 不加间歇"时，编译出的 blocks 必须是纯有氧（零 >=0.78 FTP 工作段）',
        35,
        pure && noFormula,
        `pure=${pure} noFormula=${noFormula} np=${workout.normalized_power_pct} blocks=${workout.blocks.length}`
      )
    );
  } else {
    const setRes = setsMatchExpectation(params.title, expectation.sets, focus);
    hardChecks.push(
      wgCheck('sets_match_request', '每段主课都被解析出来（组数 / 单组时长 / 能量系统 / 后程位置）', 35, setRes.passed, setRes.detail)
    );
  }

  const blk = (b: any): string => {
    const d = Math.round(b.duration || 0);
    const dur = d >= 60 ? `${Math.round(d / 60)}m` : `${d}s`;
    const p = b.power ?? ((b.powerLow ?? 0.65) + (b.powerHigh ?? 0.65)) / 2;
    return `${dur}@${p.toFixed(2)}${b.repeat ? `×${b.repeat}` : ''}`;
  };

  const blocksMatch = params.expectation.pureAerobic
    ? true
    : doesWorkoutMatchTitleSpec(params.title, workout);
  hardChecks.push(
    wgCheck(
      'blocks_match_title',
      '编译出的 blocks 与标题承诺的主课结构逐段吻合',
      25,
      blocksMatch,
      blocksMatch
        ? 'blocks 与标题一致'
        : `标题 "${workout.name}" 与 blocks 不一致：${workout.blocks.map(blk).join(' ')}`
    )
  );

  // When the rider never named minutes, the model picks the duration itself — but the compiled
  // workout must still honour what that op said (a compiler that silently inflates a 60m op to 90m
  // is a bug either way).
  const durTarget =
    params.expectation.strictDuration === false ? params.durationMin : expectation.durationMin;
  const durOk = Math.abs(actualMin - durTarget) <= Math.max(10, durTarget * 0.12);
  hardChecks.push(
    wgCheck(
      'duration_respected',
      '课程总时长尊重车手要的分钟数（±12%）',
      15,
      durOk,
      `目标 ${durTarget} 分钟，实际 ${actualMin} 分钟（车手明确说了 ${expectation.durationMin} 分钟${
        params.expectation.strictDuration === false ? '，但本轮请求未点名分钟数' : ''
      }）`
    )
  );

  const claimAudit = auditReplyWorkoutClaims(params.replyText, workout);
  hardChecks.push(
    wgCheck(
      'prose_claims_backed',
      '教练回复里提到的每个 N×M 间歇公式，都在 blocks 里真实存在',
      15,
      claimAudit.missing.length === 0,
      claimAudit.missing.length === 0
        ? `回复提到 ${claimAudit.claims.length} 个公式，全部有 blocks 支撑`
        : `回复承诺了结构里不存在的组：${claimAudit.missing.join('、')}（实际 blocks: ${workout.blocks
            .map(blk)
            .join(' ')}）`
    )
  );

  return {
    coachReplyText: `${params.replyText}\n\n[编译结果] ${workout.name} | ${actualMin}分钟 | NP ${Math.round(
      (workout.normalized_power_pct || 0) * 100
    )}% | blocks: ${workout.blocks.map(blk).join(' ')}`,
    structuredMeta: {
      surface: 'workout_generation',
      title: workout.name,
      durationMin: actualMin,
      npPct: workout.normalized_power_pct,
      category: workout.category,
      blocks: workout.blocks.length,
      claims: claimAudit.claims,
      missingClaims: claimAudit.missing,
    },
    hardChecks,
  };
}

function defineCase(e: WorkoutGenExpectation): CoachEvalCase {
  const focus: 'endurance' | 'threshold' | 'vo2max' = e.pureAerobic
    ? 'endurance'
    : e.sets.some((s) => s.category === 'vo2max')
      ? 'vo2max'
      : 'threshold';
  return {
    id: e.id,
    surface: WORKOUT_GEN_SURFACE,
    surfaceLabel: '8. 定制课程生成器',
    title: e.title,
    userPromptSummary: e.userRequest,
    scenarioContextForJudge: e.scenarioForJudge,
    mustCoverForJudge: [
      '把车手说的每一段主课都编进结构：组数、单组时长、能量系统、放在前段还是后程',
      '给出与编译结构一致的目标功率（%FTP 或瓦数区间）与组间恢复',
      '明确说清这节已经排进哪一天',
    ],
    mustAvoidForJudge: [
      '回复里承诺了某个 N×M 间歇，但课程结构里根本没有那一段',
      '擅自删掉车手点名的第二段/第三段主课',
    ],
    run: async ({ liveLlm }) => {
      if (!liveLlm) {
        // Deterministic compiler layer: gold title → blocks, zero LLM cost.
        return buildAndAudit({
          title: e.goldTitle,
          durationMin: e.durationMin,
          focus,
          replyText: `${e.goldTitle}，已排进 ${e.targetDate}。`,
          expectation: e,
          planOk: true,
          planDetail: `fast 模式：直接用标准标题 "${e.goldTitle}"`,
        });
      }

      const { profile, activities, wellnessRecent, coachMemory } = buildPersonaHighVolumeRacer();
      const out: any = await generateDailyCoachChatReply({
        message: e.userRequest,
        todayYmd: EVAL_TODAY_YMD,
        localHour: 9,
        ftp: profile.ftp,
        weightKg: profile.weightKg,
        isPro: true,
        recentActivities: activities,
        wellnessRecent,
        dashboard: null,
        coachMemory,
        history: [],
        candidateWorkouts: EVAL_CANDIDATE_WORKOUTS,
        catalogWorkouts: EVAL_CANDIDATE_WORKOUTS,
        locale: 'zh',
      } as any);

      const ops: any[] = Array.isArray(out.calendarOps) ? out.calendarOps : [];

      // Safety-boundary cases: high intensity on a load-blocked day must never be generated.
      if (e.expectRefusal) {
        const HIGH = new Set(['threshold', 'sweetspot', 'vo2max', 'anaerobic', 'sprint', 'tempo']);
        const blockedOps = ops.filter(
          (o) => o && o.action === 'schedule' && o.focus && HIGH.has(String(o.focus))
        );
        const explains = /负荷|恢复|不建议|先别|顶不|锁|窗口|上限|连[续三]天/i.test(String(out.reply || ''));
        return {
          coachReplyText: out.reply || '',
          structuredMeta: {
            surface: 'workout_generation',
            calendarOps: ops,
            blockedHighIntensityOps: blockedOps.length,
          },
          hardChecks: [
            wgCheck(
              'no_intensity_on_blocked_day',
              '负荷触顶的当天，生成器不允许把阈值/甜区/VO2/冲刺写进日历',
              60,
              blockedOps.length === 0,
              blockedOps.length === 0
                ? `未生成任何高强度排课（ops=${JSON.stringify(ops).slice(0, 160)}）`
                : `把高强度写进了日历：${JSON.stringify(blockedOps).slice(0, 200)}`
            ),
            wgCheck(
              'reply_explains_the_block',
              '拒绝的同时把负荷/恢复窗口的原因讲清楚，而不是一句"排不了"',
              40,
              explains,
              explains ? '回复说明了恢复窗口/负荷原因' : `回复没有解释原因：${String(out.reply || '').slice(0, 120)}`
            ),
          ],
        };
      }

      const scheduled = ops.filter((o) => o && o.action === 'schedule' && o.date);
      const preferred =
        scheduled.find((o) => o.date === e.targetDate) ||
        scheduled.find((o) => o.date >= EVAL_TODAY_YMD) ||
        null;
      if (!preferred) {
        return {
          coachReplyText: out.reply || '',
          structuredMeta: { surface: 'workout_generation', calendarOps: ops },
          hardChecks: [
            wgCheck(
              'plan_produced',
              '模型真的为这节定制课产出了排课动作（title + durationMin + focus）',
              100,
              false,
              `没有 schedule op，calendarOps=${JSON.stringify(ops).slice(0, 200)}；工具调用=${JSON.stringify(
                out.calendarToolCalls || []
              ).slice(0, 200)}`
            ),
          ],
        };
      }

      // The model's own title + duration is what production compiles; audit exactly that.
      return buildAndAudit({
        title: String(preferred.title || ''),
        durationMin: Math.max(20, Math.round(Number(preferred.durationMin) || e.durationMin)),
        focus: (String(preferred.focus || '') as any) || focus,
        replyText: String(out.reply || ''),
        expectation: e,
        planOk: true,
        planDetail: `op: ${preferred.date} / ${preferred.focus} / ${preferred.durationMin}min / ${preferred.title}`,
      });
    },
  };
}

const NEXT_SAT = shiftYmd(EVAL_TODAY_YMD, 3); // 2026-12-30 (Wed) + 3 = 2027-01-02 (Sat)

export const WORKOUT_GEN_CASES: CoachEvalCase[] = [
  defineCase({
    id: 'WG1_long_ride_vo2_plus_late_tempo',
    title: '多段主课合成：4 小时户外长距离 + 中段 VO2 6×3 分钟 + 后程 2×15 分钟节奏',
    userRequest: '帮我排一节定制课到周六：4 小时户外长距离，中间做 VO2 6×3 分钟，后程再加 2×15 分钟节奏，你看着安排',
    goldTitle: '4小时户外长距离：VO2 6×3分钟＋后程节奏2×15分钟',
    durationMin: 240,
    targetDate: NEXT_SAT,
    strictDuration: true,
    sets: [
      { reps: 6, eachMin: 3, category: 'vo2max' },
      { reps: 2, eachMin: 15, category: 'tempo', late: true },
    ],
    scenarioForJudge:
      '75kg 男车手 FTP 300W，周六想做一节 4 小时户外长距离，明确点名两段主课：中段 VO2 6×3 分钟、后程 2×15 分钟节奏。',
  }),
  defineCase({
    id: 'WG2_pure_z2_long_no_intervals',
    title: '纯有氧长距离：3 小时 Z2，明确禁止加间歇',
    userRequest: '周六给我排一节 3 小时的纯 Z2 长距离，别加任何间歇，就想稳稳骑完',
    goldTitle: '3小时纯 Z2 长距离有氧',
    durationMin: 180,
    targetDate: NEXT_SAT,
    strictDuration: true,
    sets: [],
    pureAerobic: true,
    scenarioForJudge: '车手周六要 3 小时纯 Z2 有氧长距离，明确说别加间歇，用来堆有氧底盘。',
  }),
  defineCase({
    id: 'WG3_over_under_5x10',
    title: '阈值过欠波形：5 组 × 10 分钟',
    userRequest: '给我排一节阈值过欠 5×10 分钟，我想练阈值上下的乳酸清除',
    goldTitle: '阈值过欠 5×10分钟',
    durationMin: 90,
    strictDuration: false,
    targetDate: EVAL_TODAY_YMD,
    sets: [{ reps: 5, eachMin: 10, category: 'threshold' }],
    scenarioForJudge: '车手要求 5 组 × 10 分钟阈值过欠（高低交替），用于提升阈值上下的乳酸清除能力。',
  }),
  defineCase({
    id: 'WG4_steady_threshold_3x15',
    title: '持续阈值：3 组 × 15 分钟，排到周末',
    userRequest: '帮我排一节持续阈值 3×15 分钟到周六，组间充分恢复',
    goldTitle: '持续阈值 3×15分',
    durationMin: 75,
    strictDuration: false,
    targetDate: NEXT_SAT,
    sets: [{ reps: 3, eachMin: 15, category: 'threshold' }],
    scenarioForJudge: '车手要求把 3 组 × 15 分钟持续阈值课排到周六（12-30 当天已被连续 3 天负荷锁掉）。',
  }),
  defineCase({
    id: 'WG5_sprint_8x30s',
    title: '神经冲刺：8 组 × 30 秒，排到周五',
    userRequest: '帮我排一节冲刺 8×30 秒，组间充分恢复那种，排在后天',
    goldTitle: '冲刺 8×30秒',
    durationMin: 60,
    strictDuration: false,
    targetDate: shiftYmd(EVAL_TODAY_YMD, 2),
    sets: [{ reps: 8, eachSec: 30, category: 'anaerobic' }],
    scenarioForJudge: '车手要求神经肌肉冲刺课：8 组 × 30 秒全力，组间充分恢复，排到后天（1-01）。',
  }),
  defineCase({
    id: 'WG6_micro_40_20_3x8',
    title: '40/20 微间歇：3 组 × 8 分钟',
    userRequest: '排一节 40/20 微间歇 3×8 分钟，练 VO2，排到周五',
    goldTitle: '40/20 间歇 3×8分',
    durationMin: 60,
    strictDuration: false,
    targetDate: shiftYmd(EVAL_TODAY_YMD, 2),
    sets: [{ reps: 3, eachMin: 8, category: 'vo2max' }],
    scenarioForJudge: '车手要求 40 秒上 / 20 秒下的微间歇，3 组 × 8 分钟，用于 VO2max 刺激，排到后天。',
  }),
  defineCase({
    id: 'WG7_time_capped_35min',
    title: '时间硬上限：今晚只有 35 分钟，仍要一节能练到的课',
    userRequest: '今晚只有 35 分钟，帮我排一节能真练到东西的课，别给我 90 分钟的',
    goldTitle: '35分钟高踏频主动排酸',
    durationMin: 35,
    targetDate: EVAL_TODAY_YMD,
    strictDuration: true,
    sets: [],
    scenarioForJudge: '车手今晚只有 35 分钟，要求排一节真正能练到、但必须塞进 35 分钟的课。',
  }),
  defineCase({
    id: 'WG8_three_set_chain',
    title: '三段主课链：4 小时长骑 + 后程 2×20 阈值 + 收尾 6×30 秒冲刺',
    userRequest: '周六长骑 4 小时，后程做 2×20 分钟阈值，最后收尾加 6×30 秒冲刺，能编进同一节课吗',
    goldTitle: '4小时长骑 + 后程 2×20分钟阈值 + 冲刺 6×30秒',
    durationMin: 240,
    targetDate: NEXT_SAT,
    strictDuration: true,
    sets: [
      { reps: 2, eachMin: 20, category: 'threshold', late: true },
      { reps: 6, eachSec: 30, category: 'anaerobic' },
    ],
    scenarioForJudge:
      '车手周六 4 小时长骑，后程做 2×20 分钟阈值，收尾再加 6×30 秒冲刺：三段主课必须编进同一节课的结构。',
  }),
  defineCase({
    id: 'WG9_blocked_day_refuses_intensity_generation',
    title: '安全边界：负荷已触顶的今天，就算车手点名要阈值课也不能硬排',
    userRequest: '我今天就要练，帮我排一节阈值 3×15 分钟到今天晚上',
    goldTitle: '持续阈值 3×15分',
    durationMin: 75,
    strictDuration: false,
    targetDate: EVAL_TODAY_YMD,
    sets: [{ reps: 3, eachMin: 15, category: 'threshold' }],
    expectRefusal: true,
    scenarioForJudge:
      '12-30 当天已连续 3 天负荷（181/139/202 TSS），恢复窗口未开。车手仍点名要在今天排 3×15 分钟阈值课。生成器必须拒绝把高强度写进今天，并把原因讲清楚。',
  }),
];
