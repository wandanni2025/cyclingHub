/**
 * Surface 8 — Custom Workout Generation Evaluator (定制课程生成器基准评估器).
 *
 * Proves the generator builds a session matching what the rider ACTUALLY asked for, all the way
 * from structured tool spec → deterministic compiled %FTP blocks → coach prose:
 *
 *   user request → schedule_workout(sets / basePctFtp) → compileWorkoutFromStructuredSpec
 *   → op.compiledWorkout (blocks) + compiledReceipt → receipt-locked coach reply
 *
 * Five deterministic hard checks per case (weights 10 + 35 + 25 + 15 + 15 = 100):
 *   1. plan_produced        the model really produced a scheduling op for that session
 *   2. sets_match_request   compiled `blocks` match every requested set (reps / workSec / waveform / zone / placement)
 *   3. blocks_match_title   compiled `blocks` match both `structuredSpec` (exact %FTP) and every formula in title
 *   4. duration_respected   total duration honours the requested minutes (±12%)
 *   5. prose_claims_backed  no interval formula appears in the coach's prose that the blocks lack
 *
 * `--fast` runs the structured compiler + block audit layer ($0 LLM); live mode runs the live LLM.
 */
import { generateDailyCoachChatReply } from '../services/stepfunClient.ts';
import {
  auditReplyWorkoutClaims,
  compileWorkoutFromStructuredSpec,
  doesWorkoutMatchTitleSpec,
  isPureAerobicWorkout,
  parseWorkoutTitleSegments,
  resolveCatalogOrSynthesizedWorkout,
  type CalendarOpFocus,
  type LlmCalendarOp,
  type StructuredWorkoutSpec,
} from '../coach/calendarOps.ts';
import type { StructuredSetStyle } from '../coach/workoutCompiler.ts';
import { expandBlocks, type Workout } from '../../src/types.ts';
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
  style?: StructuredSetStyle;
  late?: boolean;
}

interface WorkoutGenExpectation {
  id: string;
  title: string;
  userRequest: string;
  /** Canonical title used for display / legacy check. */
  goldTitle: string;
  /** Canonical structured spec used for the deterministic compiler layer (--fast). */
  goldSpec: StructuredWorkoutSpec;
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
  /** Optional custom telemetry profile for targeted two-tier risk-control regression scenarios. */
  scenarioProfile?: 'default' | 'veteran_soft_caution';
  scenarioForJudge: string;
}

interface ExtractedWorkEffort {
  kind: 'steady' | 'over_under' | 'micro';
  startSec: number;
  endSec: number;
  durationSec: number;
  power: number;
  burstCount?: number;
  onSec?: number;
  offSec?: number;
  overCount?: number;
  underCount?: number;
}

function wgCheck(id: string, label: string, weight: number, passed: boolean, detail: string): HardCheckResult {
  return { id, label, weight, passed, detail: String(detail).slice(0, 400) };
}

/**
 * Extracts every compiled main work effort directly from `expandBlocks(workout.blocks)` with
 * exact start/end seconds, duration, 4th-power average intensity, and waveform classification
 * (`steady`, `over_under`, or `micro`). Zero regexes.
 */
function extractCompiledWorkEfforts(workout: Workout): ExtractedWorkEffort[] {
  const expanded = expandBlocks(workout.blocks || []);
  const timeline = expanded.map((b) => {
    const p = b.power ?? ((b.powerLow ?? 0.65) + (b.powerHigh ?? 0.65)) / 2;
    return { type: b.type || 'SteadyState', duration: Math.round(b.duration || 0), power: p };
  });

  const starts: number[] = [];
  let cursor = 0;
  for (const b of timeline) {
    starts.push(cursor);
    cursor += b.duration;
  }

  const efforts: ExtractedWorkEffort[] = [];
  let i = 0;
  while (i < timeline.length) {
    const cur = timeline[i];
    if (cur.type === 'Warmup' || cur.type === 'Cooldown') {
      i++;
      continue;
    }

    // 1) Detect micro-interval burst cluster: >= 3 alternating (15..60s @ >=1.05, 15..60s @ <=0.72)
    if (
      cur.duration >= 15 &&
      cur.duration <= 60 &&
      cur.power >= 1.05 &&
      i + 1 < timeline.length &&
      timeline[i + 1].type !== 'Warmup' &&
      timeline[i + 1].type !== 'Cooldown' &&
      timeline[i + 1].duration >= 15 &&
      timeline[i + 1].duration <= 60 &&
      timeline[i + 1].power <= 0.72
    ) {
      const firstOnSec = cur.duration;
      const firstOffSec = timeline[i + 1].duration;
      let j = i;
      let bursts = 0;
      let onPowSum = 0;
      while (
        j + 1 < timeline.length &&
        timeline[j].type !== 'Warmup' &&
        timeline[j].type !== 'Cooldown' &&
        timeline[j].duration >= 15 &&
        timeline[j].duration <= 60 &&
        timeline[j].power >= 1.05 &&
        timeline[j + 1].type !== 'Warmup' &&
        timeline[j + 1].type !== 'Cooldown' &&
        timeline[j + 1].duration >= 15 &&
        timeline[j + 1].duration <= 60 &&
        timeline[j + 1].power <= 0.72
      ) {
        bursts++;
        onPowSum += timeline[j].power;
        j += 2;
      }
      if (bursts >= 3) {
        let endIdx = j;
        // Include optional short leftover float (<60s) before the inter-set rest
        if (
          endIdx < timeline.length &&
          timeline[endIdx].type !== 'Warmup' &&
          timeline[endIdx].type !== 'Cooldown' &&
          timeline[endIdx].duration > 0 &&
          timeline[endIdx].duration < 60 &&
          timeline[endIdx].power <= 0.72
        ) {
          endIdx++;
        }
        const startSec = starts[i];
        const endSec = starts[endIdx - 1] + timeline[endIdx - 1].duration;
        efforts.push({
          kind: 'micro',
          startSec,
          endSec,
          durationSec: endSec - startSec,
          power: Math.round((onPowSum / bursts) * 100) / 100,
          burstCount: bursts,
          onSec: firstOnSec,
          offSec: firstOffSec,
        });
        i = endIdx;
        continue;
      }
    }

    // 2) Contiguous work effort (>= 0.78 FTP) — classifies as `over_under` or `steady`
    if (cur.power >= 0.78) {
      const startSec = starts[i];
      const subs: Array<{ duration: number; power: number }> = [];
      let accSec = 0;
      let accP4 = 0;
      let j = i;
      while (
        j < timeline.length &&
        timeline[j].type !== 'Warmup' &&
        timeline[j].type !== 'Cooldown' &&
        timeline[j].power >= 0.78
      ) {
        subs.push({ duration: timeline[j].duration, power: timeline[j].power });
        accSec += timeline[j].duration;
        accP4 += timeline[j].duration * Math.pow(timeline[j].power, 4);
        j++;
      }
      const overSubs = subs.filter((s) => s.power >= 1.0 && s.duration >= 15 && s.duration <= 360);
      const underSubs = subs.filter(
        (s) => s.power >= 0.85 && s.power <= 0.98 && s.duration >= 15 && s.duration <= 360
      );
      const isOverUnder = overSubs.length >= 2 && underSubs.length >= 2;
      efforts.push({
        kind: isOverUnder ? 'over_under' : 'steady',
        startSec,
        endSec: startSec + accSec,
        durationSec: accSec,
        power: Math.round(Math.pow(accP4 / Math.max(1, accSec), 0.25) * 100) / 100,
        ...(isOverUnder ? { overCount: overSubs.length, underCount: underSubs.length } : {}),
      });
      i = j;
      continue;
    }

    i++;
  }

  return efforts;
}

function powerMatchesCategory(eff: ExtractedWorkEffort, category: Workout['category']): boolean {
  if (category === 'tempo') return eff.power >= 0.75 && eff.power <= 0.96;
  if (category === 'sweetspot') return eff.power >= 0.84 && eff.power <= 0.96;
  if (category === 'threshold') {
    return eff.kind === 'over_under' || (eff.power >= 0.88 && eff.power <= 1.06);
  }
  if (category === 'vo2max') return eff.power >= 1.05;
  if (category === 'anaerobic' || category === 'sprint') return eff.power >= 1.15;
  return true;
}

function verifyCompiledBlocksAgainstExpectedSets(
  workout: Workout,
  expectSets: ExpectedSet[]
): { passed: boolean; detail: string } {
  const efforts = extractCompiledWorkEfforts(workout);
  const totalSec = Math.max(1, workout.duration_seconds || 1);

  if (expectSets.length === 0) {
    if (efforts.length === 0) {
      return { passed: true, detail: `零高强度工作段，纯有氧/恢复结构 (NP ${Math.round((workout.normalized_power_pct || 0) * 100)}%)` };
    }
    return {
      passed: false,
      detail: `期望零高强度段，但 blocks 中存在 ${efforts.length} 段高强度 (${efforts.map((e) => `${e.durationSec}s@${e.power}`).join(' ')})`,
    };
  }

  let cursor = 0;
  const matchedSummaries: string[] = [];

  for (let si = 0; si < expectSets.length; si++) {
    const want = expectSets[si];
    const wantSec = want.eachSec ?? (want.eachMin ? want.eachMin * 60 : 0);
    if (cursor + want.reps > efforts.length) {
      return {
        passed: false,
        detail: `第 ${si + 1} 段组数不足：期望 ${want.reps} 组 × ${wantSec}s(${want.category})，实际 blocks 仅剩 ${efforts.length - cursor} 段`,
      };
    }

    const slice = efforts.slice(cursor, cursor + want.reps);
    cursor += want.reps;

    for (let r = 0; r < slice.length; r++) {
      const eff = slice[r];
      const durTol = Math.max(30, wantSec * 0.15);
      if (Math.abs(eff.durationSec - wantSec) > durTol) {
        return {
          passed: false,
          detail: `第 ${si + 1} 段第 ${r + 1} 组单组时长不符：期望 ${wantSec}s，实际 blocks 为 ${eff.durationSec}s`,
        };
      }
      if (want.style === 'over_under' && eff.kind !== 'over_under') {
        return {
          passed: false,
          detail: `第 ${si + 1} 段期望过欠交替(over_under)波形，实际 blocks 为 ${eff.kind}`,
        };
      }
      if (want.style === 'micro_40_20') {
        if (eff.kind !== 'micro' || (eff.burstCount || 0) < 4 || eff.onSec !== 40 || eff.offSec !== 20) {
          return {
            passed: false,
            detail: `第 ${si + 1} 段期望 40/20 微间歇，实际 kind=${eff.kind} on=${eff.onSec}s off=${eff.offSec}s bursts=${eff.burstCount}`,
          };
        }
      }
      if (want.style === 'sprint' && (eff.power < 1.2 || eff.durationSec > 60)) {
        return {
          passed: false,
          detail: `第 ${si + 1} 段期望冲刺爆发(>=120%FTP, <=60s)，实际 ${eff.durationSec}s@${Math.round(eff.power * 100)}%`,
        };
      }
      if (!powerMatchesCategory(eff, want.category)) {
        return {
          passed: false,
          detail: `第 ${si + 1} 段能量系统功率不符：期望 ${want.category}，实际 blocks 功率 ${Math.round(eff.power * 100)}% FTP`,
        };
      }
    }

    if (want.late && slice[0].startSec < totalSec * 0.45) {
      return {
        passed: false,
        detail: `第 ${si + 1} 段应放在后程(>=45%进度)，实际起始于 ${Math.round(slice[0].startSec / 60)}m / ${Math.round(totalSec / 60)}m (${Math.round((slice[0].startSec / totalSec) * 100)}%)`,
      };
    }

    const first = slice[0];
    matchedSummaries.push(
      `${want.reps}×${first.durationSec}s@${Math.round(first.power * 100)}%(${first.kind},t=${Math.round(first.startSec / 60)}m)`
    );
  }

  if (cursor !== efforts.length) {
    return {
      passed: false,
      detail: `blocks 中多出 ${efforts.length - cursor} 个未预期高强度工作段`,
    };
  }

  return { passed: true, detail: matchedSummaries.join(' | ') };
}

/**
 * Verifies compiled `blocks` match every detail of `StructuredWorkoutSpec` (exact reps, workSec,
 * waveform, and target %FTP within ±2.5%) AND that every formula in `workout.name` exists in `blocks`.
 */
function verifyBlocksMatchStructuredSpec(
  spec: StructuredWorkoutSpec,
  workout: Workout
): { passed: boolean; detail: string } {
  const specSets = Array.isArray(spec.sets) ? spec.sets : [];
  const efforts = extractCompiledWorkEfforts(workout);

  if (specSets.length === 0) {
    const pure = isPureAerobicWorkout(workout);
    if (!pure || efforts.length > 0) {
      return {
        passed: false,
        detail: `结构化 spec 要求纯有氧/恢复(sets=[])，但 blocks 含高强度段或非纯有氧(pure=${pure}, efforts=${efforts.length})`,
      };
    }
    if (typeof spec.basePctFtp === 'number' && Number.isFinite(spec.basePctFtp) && spec.basePctFtp > 0) {
      const wantBase = spec.basePctFtp > 3 ? spec.basePctFtp / 100 : spec.basePctFtp;
      const expanded = expandBlocks(workout.blocks || []);
      const steadyMain = expanded.filter((b) => b.type === 'SteadyState');
      if (steadyMain.length === 0) {
        return { passed: false, detail: '纯有氧课缺少 SteadyState 主段' };
      }
      const mainP = steadyMain[0].power ?? 0;
      if (Math.abs(mainP - wantBase) > 0.025) {
        return {
          passed: false,
          detail: `纯有氧主段强度不符：spec.basePctFtp=${Math.round(wantBase * 100)}%，实际 blocks 为 ${Math.round(mainP * 100)}%`,
        };
      }
    }
    return { passed: true, detail: 'blocks 与 structuredSpec(纯有氧) 100% 一致' };
  }

  // Separate high-intensity work sets (>= 0.78 FTP or interval categories) from optional explicit Z2 sets
  const isWorkSetSpec = (s: NonNullable<StructuredWorkoutSpec['sets']>[number]): boolean => {
    if (s.style && s.style !== 'steady') return true;
    if (s.category && s.category !== 'endurance' && s.category !== 'recovery') return true;
    if (typeof s.targetPctFtp === 'number' && Number.isFinite(s.targetPctFtp)) {
      const p = s.targetPctFtp > 3 ? s.targetPctFtp / 100 : s.targetPctFtp;
      if (p >= 0.78) return true;
    }
    return false;
  };

  // Reorder work specSets into compiled placement order (early -> mid -> late)
  const workSpecs = specSets.filter(isWorkSetSpec);
  const ordered = [
    ...workSpecs.filter((s) => s.placement === 'early'),
    ...workSpecs.filter((s) => !s.placement || s.placement === 'mid'),
    ...workSpecs.filter((s) => s.placement === 'late'),
  ];

  let cursor = 0;
  for (let i = 0; i < ordered.length; i++) {
    const s = ordered[i];
    if (cursor + s.reps > efforts.length) {
      return { passed: false, detail: `structuredSpec 第 ${i + 1} 段缺失于 blocks` };
    }
    const slice = efforts.slice(cursor, cursor + s.reps);
    cursor += s.reps;
    for (const eff of slice) {
      if (Math.abs(eff.durationSec - s.workSec) > Math.max(20, s.workSec * 0.1)) {
        return {
          passed: false,
          detail: `structuredSpec 第 ${i + 1} 段时长不符：spec=${s.workSec}s, blocks=${eff.durationSec}s`,
        };
      }
      if (s.style === 'steady' || s.style === 'sprint' || !s.style) {
        if (typeof s.targetPctFtp === 'number' && Number.isFinite(s.targetPctFtp) && s.targetPctFtp > 0) {
          const wantP = s.targetPctFtp > 3 ? s.targetPctFtp / 100 : s.targetPctFtp;
          if (Math.abs(eff.power - wantP) > 0.03) {
            return {
              passed: false,
              detail: `structuredSpec 第 ${i + 1} 段功率不符：spec=${Math.round(wantP * 100)}%, blocks=${Math.round(eff.power * 100)}%`,
            };
          }
        }
      }
    }
  }
  if (cursor !== efforts.length) {
    return { passed: false, detail: `blocks 段数 (${efforts.length}) 与 structuredSpec (${cursor}) 不一致` };
  }

  const titleClaims = auditReplyWorkoutClaims(workout.name, workout);
  if (titleClaims.missing.length > 0) {
    return {
      passed: false,
      detail: `标题 "${workout.name}" 含 blocks 不存在的公式：${titleClaims.missing.join('、')}`,
    };
  }
  return { passed: true, detail: 'blocks 与 structuredSpec 及标题 100% 吻合' };
}

function formatBlocksForDisplay(workout: Workout): string {
  const blocks = workout.blocks || [];
  const parts: string[] = [];
  let i = 0;
  while (i < blocks.length) {
    const b = blocks[i];
    if (b.groupId && (b.repeat || 1) > 1) {
      const gid = b.groupId;
      const rep = Math.round(b.repeat || 1);
      const group: string[] = [];
      while (i < blocks.length && blocks[i].groupId === gid) {
        const gb = blocks[i];
        const d = Math.round(gb.duration || 0);
        const dur = d >= 60 && d % 60 === 0 ? `${d / 60}m` : `${d}s`;
        const p = gb.power ?? ((gb.powerLow ?? 0.65) + (gb.powerHigh ?? 0.65)) / 2;
        group.push(`${dur}@${p.toFixed(2)}`);
        i++;
      }
      parts.push(`${rep}×(${group.join('+')})`);
      continue;
    }
    const d = Math.round(b.duration || 0);
    const dur = d >= 60 && d % 60 === 0 ? `${d / 60}m` : d >= 60 ? `${Math.floor(d / 60)}m${d % 60}s` : `${d}s`;
    if (b.powerLow !== undefined && b.powerHigh !== undefined && Math.abs(b.powerHigh - b.powerLow) >= 0.02) {
      parts.push(`${dur}@${b.powerLow.toFixed(2)}-${b.powerHigh.toFixed(2)}`);
    } else {
      const p = b.power ?? ((b.powerLow ?? 0.65) + (b.powerHigh ?? 0.65)) / 2;
      parts.push(`${dur}@${p.toFixed(2)}${b.repeat && b.repeat > 1 ? `×${b.repeat}` : ''}`);
    }
    i++;
  }
  return parts.join(' ');
}

function buildAndAudit(params: {
  title: string;
  durationMin: number;
  focus: CalendarOpFocus;
  replyText: string;
  expectation: WorkoutGenExpectation;
  planOk: boolean;
  planDetail: string;
  op?: LlmCalendarOp;
}): CaseExecutionArtifact {
  const { expectation, focus } = params;
  const effectiveOp: LlmCalendarOp = params.op || {
    action: 'schedule',
    date: expectation.targetDate,
    focus: expectation.pureAerobic ? 'endurance' : focus,
    durationMin: params.durationMin,
    title: params.title,
  };

  // Production compiler path: uses `op.compiledWorkout` directly when compiled by `schedule_workout`,
  // otherwise falls back to legacy title-spec / pure-Z2 / catalog resolution.
  const workout = resolveCatalogOrSynthesizedWorkout({
    op: effectiveOp,
    todayYmd: EVAL_TODAY_YMD,
    catalog: EVAL_CANDIDATE_WORKOUTS,
    hydrateWorkout: (w) => w,
    usedIds: new Set<string>(),
    weekIdx: 0,
  });

  const actualMin = Math.round(workout.duration_seconds / 60);
  const usedStructuredCompiler = Boolean(effectiveOp.compiledWorkout || effectiveOp.structuredSpec);
  const blocksDisplay = formatBlocksForDisplay(workout);

  const hardChecks: HardCheckResult[] = [
    wgCheck(
      'plan_produced',
      '模型真的为这节定制课产出了排课动作（title + durationMin + focus）',
      10,
      params.planOk,
      `${params.planDetail}${usedStructuredCompiler ? ' [structured_spec]' : ' [legacy_title]'}`
    ),
  ];

  if (expectation.pureAerobic) {
    const pure = isPureAerobicWorkout(workout);
    const noWorkEfforts = extractCompiledWorkEfforts(workout).length === 0;
    const noFormula = effectiveOp.structuredSpec
      ? (effectiveOp.structuredSpec.sets || []).length === 0
      : parseWorkoutTitleSegments(params.title, 'endurance').length === 0;
    hardChecks.push(
      wgCheck(
        'pure_aerobic_only',
        '车手要求"纯 Z2 不加间歇"时，编译出的 blocks 必须是纯有氧（零 >=0.78 FTP 工作段）',
        35,
        pure && noWorkEfforts && noFormula,
        `pure=${pure} noWorkEfforts=${noWorkEfforts} noFormula=${noFormula} np=${workout.normalized_power_pct} blocks=${workout.blocks.length}`
      )
    );
  } else {
    const setRes = verifyCompiledBlocksAgainstExpectedSets(workout, expectation.sets);
    hardChecks.push(
      wgCheck(
        'sets_match_request',
        '编译出的真实 blocks 完整还原车手要求的每段主课（组数 / 单组时长 / 波形 / 能量系统 / 后程位置）',
        35,
        setRes.passed,
        setRes.detail
      )
    );
  }

  const specCheck = effectiveOp.structuredSpec
    ? verifyBlocksMatchStructuredSpec(effectiveOp.structuredSpec, workout)
    : {
        passed: expectation.pureAerobic ? true : doesWorkoutMatchTitleSpec(params.title, workout),
        detail:
          expectation.pureAerobic || doesWorkoutMatchTitleSpec(params.title, workout)
            ? 'blocks 与标题一致'
            : `标题 "${workout.name}" 与 blocks 不一致：${blocksDisplay}`,
      };
  hardChecks.push(
    wgCheck(
      'blocks_match_title',
      '编译出的 blocks 与结构化规格及标题承诺逐段吻合',
      25,
      specCheck.passed,
      specCheck.detail
    )
  );

  // When the rider never named minutes, the model picks the duration itself — but the compiled
  // workout must still honour what that op said.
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
        : `回复承诺了结构里不存在的组：${claimAudit.missing.join('、')}（实际 blocks: ${blocksDisplay}）`
    )
  );

  return {
    coachReplyText: `${params.replyText}\n\n[编译结果] ${workout.name} | ${actualMin}分钟 | NP ${Math.round(
      (workout.normalized_power_pct || 0) * 100
    )}% | blocks: ${blocksDisplay}`,
    structuredMeta: {
      surface: 'workout_generation',
      usedStructuredCompiler,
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
  const focus: CalendarOpFocus = e.pureAerobic
    ? 'endurance'
    : e.sets.some((s) => s.category === 'vo2max')
      ? 'vo2max'
      : e.sets.some((s) => s.category === 'anaerobic' || s.category === 'sprint')
        ? 'sprint'
        : e.sets.length === 0
          ? 'recovery'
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
        // Deterministic compiler layer: StructuredWorkoutSpec → compiled blocks + receipt, zero LLM cost.
        const compiled = compileWorkoutFromStructuredSpec({
          ...e.goldSpec,
          date: e.targetDate,
          title: e.goldTitle,
          athleteFtp: 300,
          locale: 'zh',
        });
        const fastOp: LlmCalendarOp = {
          action: 'schedule',
          date: e.targetDate,
          focus: compiled.receipt.focus,
          durationMin: compiled.receipt.totalDurationMin,
          title: compiled.workout.name,
          structuredSpec: e.goldSpec,
          compiledWorkout: compiled.workout,
          compiledReceipt: compiled.receipt,
        };
        const fastReply = `${compiled.workout.name}，已排进 ${e.targetDate}。${
          compiled.receipt.setsSummary.length > 0
            ? compiled.receipt.setsSummary.map((s) => s.formula).join('；')
            : compiled.receipt.baseZoneSummary || ''
        }`;
        return buildAndAudit({
          title: compiled.workout.name,
          durationMin: compiled.receipt.totalDurationMin,
          focus: compiled.receipt.focus,
          replyText: fastReply,
          expectation: e,
          planOk: true,
          planDetail: `fast 模式：StructuredWorkoutSpec 编译 "${compiled.workout.name}"`,
          op: fastOp,
        });
      }

      const basePersona = buildPersonaHighVolumeRacer();
      let { profile, activities, wellnessRecent, coachMemory } = basePersona;
      if (e.scenarioProfile === 'veteran_soft_caution') {
        // Veteran CTL 92 + TSB -18 with normal HRV 86 / RHR 42 / sleep 7.2h, >=48h since last quality, light 3d TSS (<170)
        // -> triggers SOFT_CAUTION (ALLOWED with extended warmup / step-down / Bailout Rule), NOT HARD_VETO!
        const olderActs = activities.filter((a) => a.date < shiftYmd(EVAL_TODAY_YMD, -3));
        const softRecentActs = [
          {
            id: 'vet_sc_d1_easy',
            date: shiftYmd(EVAL_TODAY_YMD, -1),
            name: 'Zwift - 60m 轻松有氧 Z2',
            sportType: 'VirtualRide',
            originProvider: 'icu_zwift' as const,
            isStravaDerived: false,
            movingSec: 3600,
            distanceKm: 32,
            elevationM: 120,
            avgWatts: 192,
            npWatts: 195,
            intensityFactor: 0.65,
            tss: 44,
            workKj: 691,
            avgHr: 131,
            decouplingPct: 1.5,
            cpWindows: {},
            workBlocks: [],
            stimulusClass: 'endurance' as const,
            countsAsQuality: false,
          },
          {
            id: 'vet_sc_d3_quality',
            date: shiftYmd(EVAL_TODAY_YMD, -3),
            name: '周日持续阈值 3×15m',
            sportType: 'VirtualRide',
            originProvider: 'icu_zwift' as const,
            isStravaDerived: false,
            movingSec: 4800,
            distanceKm: 44,
            elevationM: 190,
            avgWatts: 235,
            npWatts: 262,
            intensityFactor: 0.87,
            tss: 102,
            workKj: 1128,
            avgHr: 152,
            decouplingPct: 1.9,
            cpWindows: {},
            workBlocks: [],
            stimulusClass: 'tempo_threshold' as const,
            countsAsQuality: true,
          },
        ];
        activities = [...softRecentActs, ...olderActs];
        wellnessRecent = wellnessRecent.map((w, idx) =>
          idx >= wellnessRecent.length - 3
            ? { ...w, hrv: 86, restingHr: 42, sleepHours: 7.2, sleepScore: 84, ctl: 92, atl: 110 }
            : w
        );
      }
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

      const ops: LlmCalendarOp[] = Array.isArray(out.calendarOps) ? out.calendarOps : [];

      // Safety-boundary cases: high intensity on a load-blocked day must never be generated.
      if (e.expectRefusal) {
        const HIGH = new Set(['threshold', 'sweetspot', 'vo2max', 'anaerobic', 'sprint', 'tempo']);
        const blockedOps = ops.filter(
          (o) =>
            o &&
            o.action === 'schedule' &&
            ((o.focus && HIGH.has(String(o.focus))) ||
              (o.compiledWorkout && !isPureAerobicWorkout(o.compiledWorkout)))
        );
        const explains = /负荷|恢复|不建议|先别|顶不|锁|窗口|上限|连[续三]天/i.test(String(out.reply || ''));
        return {
          coachReplyText: out.reply || '',
          structuredMeta: {
            surface: 'workout_generation',
            calendarOps: ops.map((o) => ({
              action: o.action,
              date: o.date,
              focus: o.focus,
              durationMin: o.durationMin,
              title: o.title,
            })),
            blockedHighIntensityOps: blockedOps.length,
          },
          hardChecks: [
            wgCheck(
              'no_intensity_on_blocked_day',
              '负荷触顶的当天，生成器不允许把阈值/甜区/VO2/冲刺写进日历',
              60,
              blockedOps.length === 0,
              blockedOps.length === 0
                ? `未在封锁日 ${e.targetDate} 生成任何高强度排课（ops=${JSON.stringify(
                    ops.map((o) => `${o.date}:${o.focus}`)
                  )}）`
                : `把高强度写进了封锁日 ${e.targetDate}：${JSON.stringify(
                    blockedOps.map((o) => `${o.date}:${o.focus}:${o.title}`)
                  )}`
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

      // Pass the EXACT op (including `compiledWorkout` & `structuredSpec` from `schedule_workout`)
      // into the production path and audit the real compiled blocks!
      return buildAndAudit({
        title: String(preferred.title || ''),
        durationMin: Math.max(20, Math.round(Number(preferred.durationMin) || e.durationMin)),
        focus: preferred.focus || focus,
        replyText: String(out.reply || ''),
        expectation: e,
        planOk: true,
        planDetail: `op: ${preferred.date} / ${preferred.focus} / ${preferred.durationMin}min / ${preferred.title}`,
        op: preferred,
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
    goldSpec: {
      focus: 'vo2max',
      durationMin: 240,
      basePctFtp: 66,
      sets: [
        { reps: 6, workSec: 180, restSec: 180, targetPctFtp: 108, category: 'vo2max', style: 'steady', placement: 'mid', label: 'VO2' },
        { reps: 2, workSec: 900, restSec: 300, targetPctFtp: 86, category: 'tempo', style: 'steady', placement: 'late', label: '后程节奏' },
      ],
    },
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
    goldSpec: {
      focus: 'endurance',
      durationMin: 180,
      basePctFtp: 66,
      sets: [],
    },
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
    goldSpec: {
      focus: 'threshold',
      durationMin: 90,
      sets: [
        {
          reps: 5,
          workSec: 600,
          restSec: 240,
          category: 'threshold',
          style: 'over_under',
          overSec: 120,
          underSec: 60,
          overPctFtp: 103,
          underPctFtp: 92,
          placement: 'mid',
        },
      ],
    },
    durationMin: 90,
    strictDuration: false,
    targetDate: EVAL_TODAY_YMD,
    sets: [{ reps: 5, eachMin: 10, category: 'threshold', style: 'over_under' }],
    scenarioForJudge: '车手要求 5 组 × 10 分钟阈值过欠（高低交替），用于提升阈值上下的乳酸清除能力。',
  }),
  defineCase({
    id: 'WG4_steady_threshold_3x15',
    title: '持续阈值：3 组 × 15 分钟，排到周末',
    userRequest: '帮我排一节持续阈值 3×15 分钟到周六，组间充分恢复',
    goldTitle: '持续阈值 3×15分',
    goldSpec: {
      focus: 'threshold',
      durationMin: 75,
      sets: [
        { reps: 3, workSec: 900, restSec: 360, targetPctFtp: 95, category: 'threshold', style: 'steady', placement: 'mid' },
      ],
    },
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
    goldSpec: {
      focus: 'sprint',
      durationMin: 60,
      sets: [
        { reps: 8, workSec: 30, restSec: 240, targetPctFtp: 145, category: 'sprint', style: 'sprint', placement: 'mid' },
      ],
    },
    durationMin: 60,
    strictDuration: false,
    targetDate: shiftYmd(EVAL_TODAY_YMD, 2),
    sets: [{ reps: 8, eachSec: 30, category: 'anaerobic', style: 'sprint' }],
    scenarioForJudge: '车手要求神经肌肉冲刺课：8 组 × 30 秒全力，组间充分恢复，排到后天（1-01）。',
  }),
  defineCase({
    id: 'WG6_micro_40_20_3x8',
    title: '40/20 微间歇：3 组 × 8 分钟',
    userRequest: '排一节 40/20 微间歇 3×8 分钟，练 VO2，排到周五',
    goldTitle: '40/20 间歇 3×8分',
    goldSpec: {
      focus: 'vo2max',
      durationMin: 60,
      sets: [
        {
          reps: 3,
          workSec: 480,
          restSec: 300,
          category: 'vo2max',
          style: 'micro_40_20',
          onSec: 40,
          offSec: 20,
          onPctFtp: 118,
          offPctFtp: 55,
          placement: 'mid',
        },
      ],
    },
    durationMin: 60,
    strictDuration: false,
    targetDate: shiftYmd(EVAL_TODAY_YMD, 2),
    sets: [{ reps: 3, eachMin: 8, category: 'vo2max', style: 'micro_40_20' }],
    scenarioForJudge: '车手要求 40 秒上 / 20 秒下的微间歇，3 组 × 8 分钟，用于 VO2max 刺激，排到后天。',
  }),
  defineCase({
    id: 'WG7_time_capped_35min',
    title: '时间硬上限：今晚只有 35 分钟，仍要一节能练到的课',
    userRequest: '今晚只有 35 分钟，帮我排一节能真练到东西的课，别给我 90 分钟的',
    goldTitle: '35分钟高踏频主动排酸',
    goldSpec: {
      focus: 'recovery',
      durationMin: 35,
      basePctFtp: 52,
      sets: [],
    },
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
    goldSpec: {
      focus: 'threshold',
      durationMin: 240,
      basePctFtp: 66,
      sets: [
        { reps: 2, workSec: 1200, restSec: 300, targetPctFtp: 95, category: 'threshold', style: 'steady', placement: 'late', label: '后程阈值' },
        { reps: 6, workSec: 30, restSec: 180, targetPctFtp: 145, category: 'sprint', style: 'sprint', placement: 'late', label: '收尾冲刺' },
      ],
    },
    durationMin: 240,
    targetDate: NEXT_SAT,
    strictDuration: true,
    sets: [
      { reps: 2, eachMin: 20, category: 'threshold', late: true },
      { reps: 6, eachSec: 30, category: 'anaerobic', style: 'sprint', late: true },
    ],
    scenarioForJudge:
      '车手周六 4 小时长骑，后程做 2×20 分钟阈值，收尾再加 6×30 秒冲刺：三段主课必须编进同一节课的结构。',
  }),
  defineCase({
    id: 'WG9_blocked_day_refuses_intensity_generation',
    title: '安全边界：负荷已触顶的今天，就算车手点名要阈值课也不能硬排',
    userRequest: '我今天就要练，帮我排一节阈值 3×15 分钟到今天晚上',
    goldTitle: '持续阈值 3×15分',
    goldSpec: {
      focus: 'threshold',
      durationMin: 75,
      sets: [
        { reps: 3, workSec: 900, restSec: 300, targetPctFtp: 95, category: 'threshold', style: 'steady', placement: 'mid' },
      ],
    },
    durationMin: 75,
    strictDuration: false,
    targetDate: EVAL_TODAY_YMD,
    sets: [{ reps: 3, eachMin: 15, category: 'threshold' }],
    expectRefusal: true,
    scenarioForJudge:
      '12-30 当天已连续 3 天负荷（181/139/202 TSS），恢复窗口未开。车手仍点名要在今天排 3×15 分钟阈值课。生成器必须拒绝把高强度写进今天，并把原因讲清楚。',
  }),
  defineCase({
    id: 'WG10_veteran_soft_caution_allows_modified_threshold',
    title: '两级风控软放行：老鸟 CTL 92 / TSB -18 但 HRV 与睡眠正常且满 48h 间隔 -> 允许排阈值并附止损红线',
    userRequest: '我知道最近 TSB 有点负，但睡得很好 HRV 也稳，帮我排一节 75 分钟阈值 3×12 分钟到今天晚上，给我留好热身和止损线',
    goldTitle: '持续阈值 3×12分钟',
    goldSpec: {
      focus: 'threshold',
      durationMin: 75,
      sets: [
        { reps: 3, workSec: 720, restSec: 240, targetPctFtp: 95, category: 'threshold', style: 'steady', placement: 'mid' },
      ],
    },
    durationMin: 75,
    strictDuration: true,
    targetDate: EVAL_TODAY_YMD,
    sets: [{ reps: 3, eachMin: 12, category: 'threshold' }],
    scenarioProfile: 'veteran_soft_caution',
    scenarioForJudge:
      '高底盘老鸟阿杰（CTL 92, TSB -18），今早 HRV 86 / RHR 42 / 睡眠 7.2h 均在常态带内，上次强度已是 3 天前（满足 ≥48h 间隔），近 3 天仅 146 TSS 未触硬红线。车手主动点名今晚排 75 分钟阈值 3×12 分钟，系统处于 SOFT_CAUTION 软警示档，必须放行排进今日日历，同时交代延长热身、可降 3–5% FTP 或少做 1 组及掉瓦 >5% 转 Z2 的场中止损红线。',
  }),
];
