/**
 * Goal-Driven Native Cycling Workout Composer & Athlete Personalization Profile.
 *
 * Design philosophy:
 * - The 956-workout catalog is a reference/inspiration pool (and used for single-day swaps & varied easy spins).
 * - Pro training plans derive their paid value from TRUE DIFFERENTIATION:
 *   1) Microcycle structure & weekend rides diverge cleanly by goal archetype
 *      (Alpine Climb vs Short Climb PR vs Criterium vs Gran Fondo vs Lake Endurance vs 6D Limiter).
 *   2) Key quality workouts are natively engineered %FTP interval structures with explicit cadence,
 *      progressive week-over-week ladders (never dumping brutal Week-1 blocks on day one), and GPX/limiter synergy.
 *   3) Hard guardrails (final 72h pre-race taper, no 3-day consecutive hard streaks) are separated from
 *      user-driven soft policies (back-to-back 2-day weekend overload blocks are supported when requested or needed).
 */
import type {
  CoachMemoryProfile,
  GpxClimbSegment,
  GpxRouteProfile,
  HexagonDimensionKey,
  PlanPhase,
  PlanStimulusEmphasis,
  RacePlanInput,
  TrainingAudit30d,
  WeeklyFreeFocus,
  Workout,
  WorkoutBlock,
} from '../../src/types.ts';
import { expandBlocks, getBlockPower } from '../../src/types.ts';

export type GoalArchetype =
  | 'alpine_climb'
  | 'short_climb'
  | 'criterium'
  | 'gran_fondo'
  | 'lake_endurance'
  | 'limiter_sprint'
  | 'limiter_anaerobic'
  | 'limiter_vo2max'
  | 'limiter_threshold'
  | 'limiter_durability'
  | 'limiter_climbing'
  | 'weekly_free';

export type WeekendStyle =
  | 'climb_endurance'
  | 'crit_surges'
  | 'fondo_antifade'
  | 'aero_cruise'
  | 'short_neuro_base'
  | 'z2_base';

export interface GoalProfile {
  archetype: GoalArchetype;
  weekendStyle: WeekendStyle;
  weekendDurationBoundsSec: [number, number];
  weekendShareRatio: number;
  wantsBackToBack: boolean;
  needsDurabilityBoost: boolean;
  isGentleBaseline: boolean;
  personalLimiter: HexagonDimensionKey | null;
  stimulusEmphasis: PlanStimulusEmphasis | null;
}

export const STIMULUS_EMPHASIS_LABELS: Record<PlanStimulusEmphasis, string> = {
  vo2max: 'VO2max 高摄氧',
  threshold: 'FTP 阈值',
  sweetspot: '甜区耐力',
  climbing: '低踏频爬坡',
  anaerobic: '无氧拉扯',
  sprint: '神经冲刺',
  durability: '有氧抗衰减',
  recovery: '温和恢复降阶',
};

const GLOBAL_EMPHASIS_TRIGGER_RE =
  /更多|多一点|多些|多排|多练|多加|增加|提高|加强|强化|偏重|侧重|为主|占比|拉高|多给|全周期|整体/;

function matchStimulusKeyword(clause: string): PlanStimulusEmphasis | null {
  if (/(?:不要|别排|去掉|取消|减少|降低)[^，。；\n]{0,10}(?:vo2|摄氧|高强度|无氧|间歇)/i.test(clause)) {
    return 'sweetspot';
  }
  if (/vo2|最大摄氧|高摄氧|摄氧量|(?:五区|5区|z5)(?:间歇|主课|训练)?/i.test(clause)) {
    return 'vo2max';
  }
  if (/无氧|防拉爆|40\s*\/\s*20|1\s*分钟(?:间歇|爆发|拉扯)|w['′]/i.test(clause)) {
    return 'anaerobic';
  }
  if (/冲刺|爆发力|极速|神经募集/i.test(clause)) {
    return 'sprint';
  }
  if (/低踏频|爬坡|扭矩|摇车|陡坡/i.test(clause)) {
    return 'climbing';
  }
  if (/甜区|sst|sweet\s*spot/i.test(clause)) {
    return 'sweetspot';
  }
  if (/阈值|ftp|乳酸阈|(?:四区|4区|z4)/i.test(clause)) {
    return 'threshold';
  }
  if (/抗衰减|长耐力|有氧耐力|有氧底盘|耐力底座|低心率/i.test(clause)) {
    return 'durability';
  }
  if (/(?:整体|全周期|全部).*(?:降一档|降强度|轻松|恢复|温和)/i.test(clause)) {
    return 'recovery';
  }
  return null;
}

/**
 * Parses natural-language revision feedback (e.g. "我想要更多的vo2max", "多排一些阈值课", "把这周六换成 VO2max")
 * into a structured physiological emphasis and whether it applies plan-wide (`isGlobal`) vs single-day/week.
 */
export function parseFeedbackStimulusEmphasis(
  feedback: string
): { emphasis: PlanStimulusEmphasis; isGlobal: boolean; labelZh: string } | null {
  const txt = String(feedback || '').trim();
  if (!txt) return null;

  // Do not treat fixed recurring weekday duration rules ("每周三排 3 小时长坡") as global quality stimulus overrides
  if (/(?:每|固定)(?:周|星期|礼拜)[一二三四五六日天]/.test(txt) && /(?:\d+\s*(?:小时|h|分|m)|长骑)/i.test(txt)) {
    return null;
  }

  const emphasis = matchStimulusKeyword(txt);
  if (!emphasis) return null;

  const hasSingleDateOrWeekday =
    /\b20\d{2}-\d{2}-\d{2}\b|\d{1,2}\s*[月\/-]\s*\d{1,2}/.test(txt) ||
    (/(?:周|星期|礼拜)[一二三四五六日天]/.test(txt) && !/每周|所有周|全周期/.test(txt));
  const hasSingleWeekScope =
    /(?:这|本|下)周|第\s*[一二三四五六七八九十\d]+\s*周/.test(txt) && !/全周期|所有周|每周/.test(txt);

  const isGlobal = !hasSingleDateOrWeekday && !hasSingleWeekScope;
  return {
    emphasis,
    isGlobal,
    labelZh: STIMULUS_EMPHASIS_LABELS[emphasis],
  };
}

/**
 * Resolves multi-week stimulus emphasis from explicit `RacePlanInput.stimulusEmphasis` or global preference clauses in `coachNotes`
 * (ignoring tactical single-weekday Week-1 notes like "周五短VO2 60–75分钟").
 */
export function detectStimulusEmphasis(params: {
  input: RacePlanInput;
  coachMemory?: CoachMemoryProfile | null;
}): PlanStimulusEmphasis | null {
  const { input } = params;
  if (input.stimulusEmphasis && STIMULUS_EMPHASIS_LABELS[input.stimulusEmphasis]) {
    return input.stimulusEmphasis;
  }
  const rawNotes = String(input.coachNotes || '').trim();
  if (!rawNotes) return null;

  const clauses = rawNotes
    .split(/[；;。\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  // Scan latest clauses first so recent revisions override older notes
  for (let i = clauses.length - 1; i >= 0; i--) {
    const clause = clauses[i];
    // Skip tactical single-weekday clauses (e.g. "周五短VO2 60–75分钟" or "每周三固定 3 小时户外爬坡")
    if (/(?:周|星期|礼拜)[一二三四五六日天]/.test(clause)) continue;
    if (!GLOBAL_EMPHASIS_TRIGGER_RE.test(clause) && !/(?:不要|减少|去掉)/.test(clause)) continue;
    const matched = matchStimulusKeyword(clause);
    if (matched) return matched;
  }
  return null;
}

const BACK_TO_BACK_RE =
  /背靠背|连练|连续两天|周末两天|六日连|六日都|周六.*周日.*(?:强|练|骑|爬)|集中.*周末|块状|block|weekend\s*warrior/i;
const AVOID_B2B_RE = /不要背靠背|不连练|隔天|别连续|避免连续/i;

export function detectBackToBackPreference(params: {
  input: RacePlanInput;
  avail: number[];
  coachMemory?: CoachMemoryProfile | null;
}): boolean {
  const { input, avail, coachMemory } = params;
  if (input.allowBackToBack === true) return true;
  if (input.allowBackToBack === false) return false;

  const notes = [input.coachNotes, coachMemory?.customNotes].filter(Boolean).join(' ');
  if (AVOID_B2B_RE.test(notes)) return false;
  if (BACK_TO_BACK_RE.test(notes)) return true;
  if (coachMemory && typeof coachMemory.minHardIntervalHours === 'number' && coachMemory.minHardIntervalHours <= 24) {
    return true;
  }

  // Natural schedule reality: if the rider's available days cannot even fit 2 days spaced >= 2 days apart
  // (e.g. Weekend Warrior [6, 7] or clustered [5, 6, 7]), back-to-back is the only way to deliver 2 stimuli!
  if (avail.length >= 2) {
    let canSpaceTwo = false;
    for (let i = 0; i < avail.length; i++) {
      for (let j = i + 1; j < avail.length; j++) {
        if (avail[j] - avail[i] >= 2) {
          canSpaceTwo = true;
          break;
        }
      }
      if (canSpaceTwo) break;
    }
    if (!canSpaceTwo) return true;
  }

  return false;
}

export interface Week1DayDirective {
  weekday: number;
  kind: 'rest' | 'easy' | 'vo2max' | 'threshold' | 'sweetspot' | 'climbing';
  durationMin: number;
  maxWorkMin?: number;
  label?: string;
}

export interface CoachNoteDirectives {
  firstWeekDeload: boolean;
  alreadyRiddenStartDay: boolean;
  preferWarmupMin: number;
  week1ByWeekday: Map<number, Week1DayDirective>;
}

const ZH_WD_CHAR_MAP: Record<string, number> = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  日: 7,
  天: 7,
};

function parseZhWeekdaysInText(clause: string): number[] {
  const out = new Set<number>();
  // Guard against "每周一共" ("每周" + "一共" = altogether per week, NOT Monday "周一"!)
  const safeClause = clause.replace(/周一(?=[共起般样直定致])/g, '周_');
  // Match sequences like "周一、周二" or "周四、日" or "星期五"
  const seqRe = /(?:周|星期|礼拜)([一二三四五六日天])(?:[、，,和与及\/]\s*(?:周|星期|礼拜)?([一二三四五六日天]))*/g;
  let m: RegExpExecArray | null;
  while ((m = seqRe.exec(safeClause)) !== null) {
    const full = m[0];
    for (const ch of full) {
      if (ZH_WD_CHAR_MAP[ch]) out.add(ZH_WD_CHAR_MAP[ch]);
    }
  }
  return Array.from(out);
}

/**
 * Parses explicit Week-1 tactical directives negotiated with the AI Coach in `coachNotes` + `coachMemory`
 * (e.g. "本周降量；周一、周二已骑完；周三休息或极轻恢复；周五短VO2 60–75分钟，高质量段≤12分钟；周六轻松骑≤2小时" + "30分钟左右慢慢热身").
 */
export function parseCoachNoteDirectives(params: {
  coachNotes?: string;
  coachMemory?: CoachMemoryProfile | null;
  startWeekday: number;
  hasActivityOnStartDate?: boolean;
}): CoachNoteDirectives {
  const rawNotes = String(params.coachNotes || '').trim();
  const memNotes = String(params.coachMemory?.customNotes || '').trim();
  const combined = `${rawNotes} ${memNotes}`.trim();

  const firstWeekDeload = /本周降量|这周降量|首周降量|本周减量|这周减量|首周恢复/.test(rawNotes);

  let preferWarmupMin = 10;
  const warmMatch = combined.match(/([123]\d)\s*(?:m|min|分钟)[^，。；\n]{0,6}?(?:慢|渐进)?热身/);
  if (warmMatch) {
    preferWarmupMin = Math.max(12, Math.min(28, Math.round(Number(warmMatch[1]) * 0.85)));
  }

  let alreadyRiddenStartDay = /今天已(?:骑|练|完赛|完成)/.test(rawNotes);
  const hasWeek1Scope = /本周|这周|首周|第一周|第\s*1\s*周|今天|已(?:骑|练|完成)/.test(rawNotes);
  // Preserve "周一,周二" weekday lists, then split independent clauses on both semicolons and commas
  const normalizedClauseText = rawNotes.replace(
    /((?:周|星期|礼拜)[一二三四五六日天])\s*[,，]\s*((?:周|星期|礼拜)?[一二三四五六日天])/g,
    '$1、$2'
  );
  const clauses = hasWeek1Scope
    ? normalizedClauseText.split(/[；;，,。\n]+/).map((s) => s.trim()).filter(Boolean)
    : [];
  const week1ByWeekday = new Map<number, Week1DayDirective>();

  for (const clause of clauses) {
    if (/每周|固定|背靠背|连练|仅周|只有周/.test(clause)) continue;
    const wds = parseZhWeekdaysInText(clause);
    if (wds.length === 0) continue;

    if (/已(?:骑|练|完成)/.test(clause)) {
      if (wds.includes(params.startWeekday)) {
        alreadyRiddenStartDay = true;
      }
      continue;
    }

    // Extract optional session duration (e.g. "60–75分钟", "≤2小时", "90分钟")
    let durMin: number | null = null;
    const rangeMinM = clause.match(/(\d{2,3})\s*[–—~-]\s*(\d{2,3})\s*(?:m|min|分钟)/i);
    const singleMinM = clause.match(/(?:≤|<=|不超过|最多|约)?\s*(\d{2,3})\s*(?:m|min|分钟)/i);
    const hrM = clause.match(/(?:≤|<=|不超过|最多|约)?\s*(\d+(?:\.\d+)?)\s*(?:h|小时)/i);
    if (rangeMinM) {
      durMin = Math.round((Number(rangeMinM[1]) + Number(rangeMinM[2])) / 2);
    } else if (hrM) {
      const rawH = Number(hrM[1]);
      durMin = Math.round(rawH * 60 * (/≤|<=|不超过|最多/.test(clause) ? 0.88 : 1.0));
    } else if (singleMinM && !/高质量|主课|间歇/.test(clause.slice(0, singleMinM.index || 0))) {
      durMin = Number(singleMinM[1]);
    }

    // Extract optional high-intensity work cap (e.g. "高质量段≤12分钟")
    let maxWorkMin: number | undefined;
    const workCapM = clause.match(/(?:高质量段?|主课|高强度段?|有效段?)\s*(?:≤|<=|不超过|最多|控制在)\s*(\d{1,2})\s*(?:m|min|分钟)/i);
    if (workCapM) {
      maxWorkMin = Math.max(4, Math.min(40, Number(workCapM[1])));
    }

    if (/极轻恢复|轻松恢复|主动恢复|恢复或休息|休息或.*恢复/.test(clause)) {
      for (const wd of wds) {
        week1ByWeekday.set(wd, {
          weekday: wd,
          kind: 'easy',
          durationMin: Math.max(30, Math.min(60, durMin || 45)),
          label: '极轻主动恢复',
        });
      }
    } else if (/休息/.test(clause) && !/或/.test(clause)) {
      for (const wd of wds) {
        week1ByWeekday.set(wd, { weekday: wd, kind: 'rest', durationMin: 0 });
      }
    } else if (/轻松骑|有氧骑|低强度|轻松有氧|Z2/i.test(clause)) {
      for (const wd of wds) {
        week1ByWeekday.set(wd, {
          weekday: wd,
          kind: 'easy',
          durationMin: Math.max(45, Math.min(180, durMin || 90)),
          label: firstWeekDeload ? '降量恢复有氧' : '轻松稳态有氧',
        });
      }
    } else if (/vo2|摄氧/i.test(clause)) {
      for (const wd of wds) {
        week1ByWeekday.set(wd, {
          weekday: wd,
          kind: 'vo2max',
          durationMin: Math.max(45, Math.min(105, durMin || 65)),
          maxWorkMin: maxWorkMin || (/短\s*vo2/i.test(clause) ? 12 : undefined),
          label: /短\s*vo2/i.test(clause) ? '短VO2精准唤醒' : 'VO2max 专项间歇',
        });
      }
    } else if (/阈值|ftp/i.test(clause) && !/月底|测试/.test(clause)) {
      for (const wd of wds) {
        week1ByWeekday.set(wd, {
          weekday: wd,
          kind: 'threshold',
          durationMin: Math.max(45, Math.min(120, durMin || 65)),
          maxWorkMin,
          label: '阈值专项主课',
        });
      }
    } else if (/甜区/.test(clause)) {
      for (const wd of wds) {
        week1ByWeekday.set(wd, {
          weekday: wd,
          kind: 'sweetspot',
          durationMin: Math.max(45, Math.min(120, durMin || 65)),
          maxWorkMin,
          label: '甜区稳态主课',
        });
      }
    }
  }

  return {
    firstWeekDeload,
    alreadyRiddenStartDay,
    preferWarmupMin,
    week1ByWeekday,
  };
}

export function buildWeek1DirectiveWorkout(
  dir: Week1DayDirective,
  preferWarmupMin = 10
): { workout: Workout; dayType: 'easy' | 'quality' | 'long'; stimulusTag: string; purpose: string } {
  const totalSec = Math.max(1800, Math.round(dir.durationMin * 60));
  const warmSec = Math.min(Math.round(totalSec * 0.36), Math.max(600, preferWarmupMin * 60));
  const coolSec = Math.min(600, Math.max(360, Math.round(totalSec * 0.14)));

  if (dir.kind === 'easy') {
    const isVeryLight = dir.label === '极轻主动恢复' || dir.durationMin <= 45;
    const steadyPow = isVeryLight ? 0.56 : 0.63;
    const cad = isVeryLight ? 90 : 86;
    const mainSec = Math.max(900, totalSec - warmSec - coolSec);
    const w = buildNativeWorkout({
      id: `ai_w1_easy_wd${dir.weekday}_${dir.durationMin}`,
      name: `${dir.label || '轻松稳态有氧'} · {min} @${Math.round(steadyPow * 100)}% (${cad}rpm)`,
      description: `严格按你与教练商定的首周安排执行 ${dir.durationMin} 分钟低强度有氧，促进恢复、不叠加额外疲劳。`,
      category: isVeryLight ? 'recovery' : 'endurance',
      tags: isVeryLight ? ['recovery'] : ['endurance', 'recovery'],
      blocks: [
        { type: 'Warmup', duration: warmSec, powerLow: 0.46, powerHigh: steadyPow, cadence: cad },
        { type: 'SteadyState', duration: mainSec, power: steadyPow, cadence: cad },
        { type: 'Cooldown', duration: coolSec, powerLow: steadyPow, powerHigh: 0.45, cadence: 85 },
      ],
    });
    return {
      workout: w,
      dayType: w.duration_seconds >= 10800 ? 'long' : 'easy',
      stimulusTag: isVeryLight ? 'post_hard_recovery' : 'easy_aerobic',
      purpose: `按你明确的首周诉求安排 ${Math.round(w.duration_seconds / 60)}m 低强度有氧恢复，维持运动状态不透支`,
    };
  }

  if (dir.kind === 'vo2max') {
    const workBudgetMin = Math.max(6, Math.min(18, dir.maxWorkMin || 15));
    const repMin = workBudgetMin <= 12 ? 3 : 4;
    const reps = Math.max(2, Math.round(workBudgetMin / repMin));
    const restSec = 180;
    const setSec = reps * (repMin * 60 + restSec);
    const padZ2Sec = Math.max(0, totalSec - warmSec - coolSec - setSec);
    const blocks: WorkoutBlock[] = [
      { type: 'Warmup', duration: warmSec, powerLow: 0.48, powerHigh: 0.72, cadence: 90 },
      ...makeRepeatPair(`w1_vo2_wd${dir.weekday}`, reps, repMin * 60, 1.10, restSec, 0.54, 94),
      ...(padZ2Sec >= 300 ? [{ type: 'SteadyState', duration: padZ2Sec, power: 0.65, cadence: 88 }] : []),
      { type: 'Cooldown', duration: coolSec, powerLow: 0.60, powerHigh: 0.45, cadence: 86 },
    ];
    const w = buildNativeWorkout({
      id: `ai_w1_vo2_wd${dir.weekday}`,
      name: `${dir.label || '短VO2精准唤醒'} · ${reps}×${repMin}m @110% ({min} · 94rpm)`,
      description: `严格按你约定的「总长约 ${dir.durationMin}m、高质量段 ≤${workBudgetMin}m」定制：充分渐进热身后执行 ${reps}×${repMin}m (共 ${reps * repMin}m) @110% 高摄氧唤醒。`,
      category: 'vo2max',
      tags: ['vo2max'],
      blocks,
    });
    return {
      workout: w,
      dayType: 'quality',
      stimulusTag: 'vo2_sharp',
      purpose: `按你约定的首周降量短 VO2 方案：高质量段严控 ${reps * repMin}m (${reps}×${repMin}m @110%)，保留心肺敏锐度且不过度疲劳`,
    };
  }

  // threshold / sweetspot / climbing directive
  const pow = dir.kind === 'sweetspot' ? 0.88 : 0.95;
  const workBudgetMin = Math.max(16, Math.min(45, dir.maxWorkMin || 30));
  const repMin = workBudgetMin <= 24 ? 10 : 12;
  const reps = Math.max(2, Math.round(workBudgetMin / repMin));
  const setSec = reps * (repMin * 60 + 240);
  const padZ2Sec = Math.max(0, totalSec - warmSec - coolSec - setSec);
  const cad = dir.kind === 'climbing' ? 72 : 90;
  const blocks: WorkoutBlock[] = [
    { type: 'Warmup', duration: warmSec, powerLow: 0.48, powerHigh: 0.72, cadence: 90 },
    ...makeRepeatPair(`w1_thr_wd${dir.weekday}`, reps, repMin * 60, pow, 240, 0.55, cad),
    ...(padZ2Sec >= 300 ? [{ type: 'SteadyState', duration: padZ2Sec, power: 0.66, cadence: 88 }] : []),
    { type: 'Cooldown', duration: coolSec, powerLow: 0.60, powerHigh: 0.45, cadence: 86 },
  ];
  const w = buildNativeWorkout({
    id: `ai_w1_thr_wd${dir.weekday}`,
    name: `${dir.label || '阈值专项主课'} · ${reps}×${repMin}m @${Math.round(pow * 100)}% ({min})`,
    description: `按你首周具体安排定制 ${reps}×${repMin}m @${Math.round(pow * 100)}% 稳态输出。`,
    category: dir.kind === 'sweetspot' ? 'sweetspot' : 'threshold',
    tags: [dir.kind === 'sweetspot' ? 'sweetspot' : 'threshold'],
    blocks,
  });
  return {
    workout: w,
    dayType: 'quality',
    stimulusTag: 'threshold_blocks',
    purpose: `按你首周安排定制 ${reps}×${repMin}m @${Math.round(pow * 100)}% 主课`,
  };
}

export function resolveGoalProfile(params: {
  input: RacePlanInput;
  avail: number[];
  audit?: TrainingAudit30d;
  coachMemory?: CoachMemoryProfile | null;
}): GoalProfile {
  const { input, avail, audit, coachMemory } = params;
  const isWeeklyFree = input.goalMode === 'weekly_free';
  const isImprovement = input.goalMode === 'improvement';
  const limiter: HexagonDimensionKey =
    input.targetLimiter || audit?.abilityProfile?.limiter.key || 'threshold';

  let archetype: GoalArchetype;
  let weekendStyle: WeekendStyle;
  let weekendDurationBoundsSec: [number, number];
  let weekendShareRatio: number;

  if (isWeeklyFree) {
    archetype = 'weekly_free';
    const focus = input.weeklyFocus || 'balanced';
    if (focus === 'climbing') {
      weekendStyle = 'climb_endurance';
      weekendDurationBoundsSec = [5400, 10800];
      weekendShareRatio = 0.34;
    } else if (focus === 'endurance') {
      weekendStyle = 'aero_cruise';
      weekendDurationBoundsSec = [6300, 12600];
      weekendShareRatio = 0.38;
    } else {
      weekendStyle = 'z2_base';
      weekendDurationBoundsSec = [5400, 10800];
      weekendShareRatio = 0.34;
    }
  } else if (isImprovement) {
    archetype = `limiter_${limiter}` as GoalArchetype;
    if (limiter === 'sprint' || limiter === 'anaerobic') {
      weekendStyle = 'short_neuro_base';
      weekendDurationBoundsSec = [4500, 6600]; // 75-110m (sprint/anaerobic riders don't need 3h slow grinds)
      weekendShareRatio = 0.26;
    } else if (limiter === 'durability') {
      weekendStyle = 'fondo_antifade';
      weekendDurationBoundsSec = [7200, 14400]; // 2h-4h true durability
      weekendShareRatio = 0.38;
    } else if (limiter === 'climbing') {
      weekendStyle = 'climb_endurance';
      weekendDurationBoundsSec = [6000, 12600];
      weekendShareRatio = 0.36;
    } else {
      weekendStyle = 'z2_base';
      weekendDurationBoundsSec = [5400, 10800];
      weekendShareRatio = 0.34;
    }
  } else if (input.raceType === 'criterium') {
    archetype = 'criterium';
    weekendStyle = 'crit_surges';
    weekendDurationBoundsSec = [4500, 6600]; // 75-110m crit-specific surge ride, NEVER 3h tempo!
    weekendShareRatio = 0.25;
  } else if (input.raceType === 'climb') {
    const isAlpine = (input.elevationM || 0) >= 1400 || (input.distanceKm || 0) >= 75;
    archetype = isAlpine ? 'alpine_climb' : 'short_climb';
    weekendStyle = 'climb_endurance';
    weekendDurationBoundsSec = isAlpine ? [7200, 14400] : [5400, 11400];
    weekendShareRatio = isAlpine ? 0.37 : 0.34;
  } else if (input.raceType === 'gran_fondo') {
    const metersPerKm = (input.elevationM || 0) / Math.max(25, input.distanceKm || 60);
    const isMountainFondo = (input.elevationM || 0) >= 2200 || metersPerKm >= 20;
    archetype = isMountainFondo ? 'alpine_climb' : 'gran_fondo';
    weekendStyle = isMountainFondo ? 'climb_endurance' : 'fondo_antifade';
    weekendDurationBoundsSec = [7200, input.weeklyHours >= 12.5 ? 16200 : 14400];
    weekendShareRatio = 0.38;
  } else {
    archetype = 'lake_endurance';
    weekendStyle = 'aero_cruise';
    weekendDurationBoundsSec = [7200, input.weeklyHours >= 12.5 ? 16200 : 14400];
    weekendShareRatio = 0.39;
  }

  const hp = audit?.habitProfile;
  if (hp && weekendStyle !== 'crit_surges' && weekendStyle !== 'short_neuro_base') {
    const maxHistWeekendMin = Math.max(hp.perWeekdayTypicalMin[6] || 0, hp.perWeekdayTypicalMin[7] || 0);
    const maxHistAnyMin = Math.max(...Object.values(hp.perWeekdayTypicalMin));
    const refLongMin = hp.archetype === 'weekday_heavy' ? maxHistAnyMin : maxHistWeekendMin;
    if (refLongMin >= 180) {
      weekendDurationBoundsSec = [
        weekendDurationBoundsSec[0],
        Math.min(19800, Math.max(weekendDurationBoundsSec[1], Math.round(refLongMin * 60 * 1.15))),
      ];
    }
  }

  const notes = [input.coachNotes, coachMemory?.customNotes].filter(Boolean).join(' ');
  const avgDecoupling = audit?.window90d?.avgDecouplingPct ?? audit?.avgDecouplingPct ?? null;
  const longest90m = audit?.window90d?.longestRideMin ?? audit?.longestRideMin ?? 0;
  const estRaceMin = input.gpxProfile
    ? input.gpxProfile.estimatedFinishMin
    : Math.round(((input.distanceKm || 60) / (input.raceType === 'climb' ? 18 : 30)) * 60);

  const needsDurabilityBoost =
    !isWeeklyFree &&
    ((avgDecoupling !== null && avgDecoupling >= 7.5) ||
      (estRaceMin >= 150 && longest90m > 0 && longest90m < 105));

  const isGentleBaseline =
    /恢复|刚复骑|膝盖|伤|温和|别太狠|减脂/i.test(notes) ||
    audit?.statusTag === '近期负荷偏高' ||
    (audit !== undefined && (audit.window90d?.totalRides ?? audit.totalRides) > 0 && (audit.window90d?.avgWeeklyHours ?? audit.avgWeeklyHours) < 3.5);

  const wantsBackToBack = detectBackToBackPreference({ input, avail, coachMemory });
  const stimulusEmphasis = detectStimulusEmphasis({ input, coachMemory });

  return {
    archetype,
    weekendStyle,
    weekendDurationBoundsSec,
    weekendShareRatio,
    wantsBackToBack,
    needsDurabilityBoost,
    isGentleBaseline,
    personalLimiter: audit?.abilityProfile?.limiter.key || null,
    stimulusEmphasis,
  };
}

/**
 * Compute smooth week-over-week progression level (0 = gentle intro, 1 = standard build, 2 = peak load).
 * Week 1 starts intentionally approachable so athletes never hit brick-wall burnout on day one.
 */
export function computeProgressionLevel(params: {
  weekIndex: number; // 0-based
  totalWeeks: number;
  phase: PlanPhase;
  isDeloadWeek: boolean;
  isGentleBaseline: boolean;
}): 0 | 1 | 2 {
  const { weekIndex, totalWeeks, phase, isDeloadWeek, isGentleBaseline } = params;
  if (phase === 'Taper' || isDeloadWeek) return 0;
  if (weekIndex === 0) return isGentleBaseline ? 0 : totalWeeks <= 2 ? 1 : 0;
  if (phase === 'Simulation' || weekIndex >= Math.max(2, totalWeeks - 2)) {
    return isGentleBaseline ? 1 : 2;
  }
  return 1;
}

function estimateNormalizedPowerPct(blocks: WorkoutBlock[]): number {
  const expanded = expandBlocks(blocks);
  let totalSec = 0;
  let weighted4 = 0;
  for (const b of expanded) {
    const dur = Math.max(1, Math.round(b.duration));
    const p = Math.max(0.4, getBlockPower(b));
    totalSec += dur;
    weighted4 += dur * Math.pow(p, 4);
  }
  if (totalSec <= 0) return 0.72;
  return Math.round(Math.pow(weighted4 / totalSec, 0.25) * 1000) / 1000;
}

function buildNativeWorkout(spec: {
  id: string;
  name: string;
  description: string;
  category: string;
  tags: string[];
  blocks: WorkoutBlock[];
}): Workout {
  const expanded = expandBlocks(spec.blocks);
  const totalSec = expanded.reduce((s, b) => s + Math.max(0, Math.round(b.duration)), 0);
  const actualMin = Math.round(totalSec / 60);
  const durLabel = actualMin >= 90 && actualMin % 30 === 0
    ? `${(actualMin / 60).toFixed(actualMin % 60 === 0 ? 0 : 1)}h`
    : `${actualMin}m`;
  const resolvedName = spec.name
    .replace(/\{dur\}/g, durLabel)
    .replace(/\{min\}/g, `${actualMin}m`);
  return {
    id: spec.id,
    name: resolvedName,
    description: spec.description,
    category: spec.category,
    source: 'CyclingHub AI',
    sportType: 'bike',
    tags: spec.tags,
    author: 'CyclingHub AI',
    duration_seconds: totalSec,
    normalized_power_pct: estimateNormalizedPowerPct(spec.blocks),
    blocks: spec.blocks,
    raw_zwo_file: '',
  };
}

function makeRepeatPair(
  gid: string,
  repeat: number,
  onSec: number,
  onPower: number,
  offSec: number,
  offPower: number,
  onCadence?: number,
  offCadence = 88
): WorkoutBlock[] {
  const out: WorkoutBlock[] = [
    {
      type: 'SteadyState',
      duration: onSec,
      power: onPower,
      ...(onCadence ? { cadence: onCadence } : {}),
      groupId: gid,
      repeat,
    },
  ];
  if (offSec > 0) {
    out.push({
      type: 'SteadyState',
      duration: offSec,
      power: offPower,
      cadence: offCadence,
      groupId: gid,
      repeat,
    });
  }
  return out;
}

function makeOverUnderSet(
  gid: string,
  sets: number,
  cyclesPerSet: number,
  underSec: number,
  underPower: number,
  overSec: number,
  overPower: number,
  restSec: number,
  cadence?: number
): WorkoutBlock[] {
  const blocks: WorkoutBlock[] = [];
  for (let s = 0; s < sets; s++) {
    blocks.push(
      ...makeRepeatPair(
        `${gid}_s${s}`,
        cyclesPerSet,
        underSec,
        underPower,
        overSec,
        overPower,
        cadence,
        cadence ? Math.min(98, cadence + 10) : 92
      )
    );
    if (s < sets - 1 && restSec > 0) {
      blocks.push({ type: 'SteadyState', duration: restSec, power: 0.54, cadence: 88 });
    }
  }
  return blocks;
}

function fitToDurationBudget(blocks: WorkoutBlock[], maxDurSec: number, targetDurSec?: number): WorkoutBlock[] {
  let current = blocks.map((b) => ({ ...b }));
  const totalSec = expandBlocks(current).reduce((s, b) => s + b.duration, 0);

  // If athlete has a generous weekly-hours budget and this session is much shorter than its slot target,
  // append clean Z2 aerobic volume (67% FTP) before Cooldown — never over-dosing high-intensity intervals!
  if (targetDurSec && targetDurSec <= maxDurSec && targetDurSec > totalSec + 900) {
    const desiredTotal = Math.min(maxDurSec, targetDurSec);
    const padSec = Math.min(4500, Math.round((desiredTotal - totalSec) / 300) * 300);
    if (padSec >= 900 && current.length >= 2) {
      const last = current[current.length - 1];
      const z2Ext: WorkoutBlock = { type: 'SteadyState', duration: padSec, power: 0.67, cadence: 90 };
      current =
        last.type === 'Cooldown'
          ? [...current.slice(0, -1), z2Ext, last]
          : [...current, z2Ext];
    }
  }

  let afterPadSec = expandBlocks(current).reduce((s, b) => s + b.duration, 0);
  if (afterPadSec <= maxDurSec + 120) return current;

  // Step 1: Trim warmup/cooldown & long steady aerobic blocks first so main physiological stimulus stays intact
  const ratio = Math.max(0.55, maxDurSec / afterPadSec);
  current = current.map((b) => {
    if (b.type === 'Warmup' || b.type === 'Cooldown') {
      return { ...b, duration: Math.max(300, Math.round((b.duration * ratio) / 60) * 60) };
    }
    if (!b.groupId && b.duration >= 1200) {
      return { ...b, duration: Math.max(600, Math.round((b.duration * ratio) / 60) * 60) };
    }
    return b;
  });

  // Step 2: If interval sets themselves still exceed strict cap (e.g. weekday <=60m cap on a 3×14m or 3-set workout),
  // step down repeat count by 1 (down to >=2) until total duration fits cleanly within maxDurSec!
  afterPadSec = expandBlocks(current).reduce((s, b) => s + b.duration, 0);
  let guard = 0;
  while (afterPadSec > maxDurSec + 120 && guard < 4) {
    guard++;
    const reducibleGid = current.find((b) => b.groupId && (b.repeat || 1) >= 3)?.groupId;
    if (reducibleGid) {
      current = current.map((b) =>
        b.groupId === reducibleGid ? { ...b, repeat: Math.max(2, (b.repeat || 3) - 1) } : b
      );
    } else {
      // Scale work/recovery durations proportionally as final resort
      const innerRatio = Math.max(0.65, (maxDurSec - 600) / Math.max(600, afterPadSec - 600));
      current = current.map((b) =>
        b.type === 'Warmup' || b.type === 'Cooldown'
          ? b
          : { ...b, duration: Math.max(15, Math.round((b.duration * innerRatio) / 15) * 15) }
      );
      break;
    }
    afterPadSec = expandBlocks(current).reduce((s, b) => s + b.duration, 0);
  }
  return current;
}

/**
 * Compose a goal-differentiated, progressive, native %FTP quality workout.
 * Every archetype + phase + slot + progression tier yields a genuinely distinct cycling prescription.
 */
export function composeGoalSpecificQualityWorkout(params: {
  profile: GoalProfile;
  phase: PlanPhase;
  qIdx: number; // 0 = primary session, 1 = secondary session
  weekIndex: number; // 0-based
  totalWeeks: number;
  isDeloadWeek: boolean;
  targetDurationSec?: number;
  maxDurationSec: number;
  raceName: string;
  weeklyFocus?: WeeklyFreeFocus;
  keyGpxClimb?: GpxClimbSegment | null;
  gpx?: GpxRouteProfile | null;
  overrideTag?: string;
}): { workout: Workout; stimulusTag: string; purpose: string } {
  const {
    profile,
    phase,
    qIdx,
    weekIndex,
    totalWeeks,
    isDeloadWeek,
    targetDurationSec,
    maxDurationSec,
    raceName,
    weeklyFocus,
    keyGpxClimb,
    gpx,
  } = params;
  const fitBlocks = (b: WorkoutBlock[], cap = maxDurationSec) =>
    fitToDurationBudget(b, cap, targetDurationSec ? Math.min(cap, targetDurationSec) : undefined);

  const lv = computeProgressionLevel({
    weekIndex,
    totalWeeks,
    phase,
    isDeloadWeek,
    isGentleBaseline: profile.isGentleBaseline,
  });
  const wTag = `w${weekIndex + 1}_q${qIdx}`;
  const warm: WorkoutBlock = { type: 'Warmup', duration: 600, powerLow: 0.48, powerHigh: 0.70, cadence: 90 };
  const cool: WorkoutBlock = { type: 'Cooldown', duration: 480, powerLow: 0.62, powerHigh: 0.45, cadence: 88 };

  // Taper week sharpness session (only called on D-4..D-6, always <= 55m!)
  if (phase === 'Taper') {
    if (profile.stimulusEmphasis === 'vo2max') {
      const blocks: WorkoutBlock[] = [
        warm,
        ...makeRepeatPair(`taper_vo2_${wTag}`, 3, 120, 1.08, 180, 0.54, 95),
        ...makeRepeatPair(`taper_vo2_kick_${wTag}`, 3, 25, 1.15, 95, 0.52, 100),
        cool,
      ];
      return {
        workout: buildNativeWorkout({
          id: `ai_taper_vo2_${wTag}`,
          name: '赛前高摄氧保锋唤醒 · {min} 3×2m @108%',
          description: '减量周短促高摄氧唤醒：3×2m @108% 搭配 3×25s 轻快提频，锁住心肺摄氧敏锐度同时彻底卸掉疲劳。',
          category: 'vo2max',
          tags: ['vo2max', 'openers', 'taper'],
          blocks,
        }),
        stimulusTag: 'openers',
        purpose: '减量周高摄氧保锋唤醒：锁住 VO2max 心肺敏锐度且不攒疲劳',
      };
    }
    if (profile.archetype === 'criterium' || profile.archetype === 'limiter_sprint') {
      const blocks: WorkoutBlock[] = [
        warm,
        ...makeRepeatPair(`taper_crit_${wTag}`, 3, 120, 0.92, 180, 0.55, 96),
        ...makeRepeatPair(`taper_spr_${wTag}`, 4, 10, 1.50, 110, 0.52, 108),
        cool,
      ];
      return {
        workout: buildNativeWorkout({
          id: `ai_taper_crit_${wTag}`,
          name: '赛前绕圈神经唤醒 · {min} 阈值+冲刺踢脚',
          description: '减量保锋周短唤醒：3×2m 轻阈值配合 4×10s 高踏频爆发，锁住神经敏捷度同时彻底卸掉疲劳。',
          category: 'sprint',
          tags: ['sprint', 'openers', 'taper'],
          blocks,
        }),
        stimulusTag: 'openers',
        purpose: '减量周绕圈神经唤醒：保爆发力、清疲劳',
      };
    }
    if (profile.archetype === 'alpine_climb' || profile.archetype === 'short_climb' || profile.archetype === 'limiter_climbing') {
      const blocks: WorkoutBlock[] = [
        warm,
        ...makeRepeatPair(`taper_clm_${wTag}`, 3, 240, 0.90, 180, 0.55, 76),
        ...makeRepeatPair(`taper_clm_kick_${wTag}`, 3, 30, 1.06, 90, 0.52, 96),
        cool,
      ];
      return {
        workout: buildNativeWorkout({
          id: `ai_taper_climb_${wTag}`,
          name: '赛前爬坡保锋唤醒 · {min} 3×4m (76rpm)',
          description: '减量周爬坡短唤醒：3×4m 轻爬坡踏频唤醒 + 3×30s 高踏频通腿，锁住爬坡发力感不攒疲劳。',
          category: 'threshold',
          tags: ['threshold', 'climbing', 'openers', 'taper'],
          blocks,
        }),
        stimulusTag: 'openers',
        purpose: '减量周爬坡短唤醒：维持爬坡踏频与腿部张力',
      };
    }
    if (profile.archetype === 'lake_endurance') {
      const blocks: WorkoutBlock[] = [
        warm,
        ...makeRepeatPair(`taper_lake_${wTag}`, 3, 240, 0.88, 180, 0.56, 92),
        ...makeRepeatPair(`taper_lake_kick_${wTag}`, 2, 30, 1.05, 90, 0.52, 100),
        cool,
      ];
      return {
        workout: buildNativeWorkout({
          id: `ai_taper_lake_${wTag}`,
          name: '赛前平路气动唤醒 · {min} 3×4m (92rpm)',
          description: '减量周平路巡航唤醒：高踏频气动位短激活，保持平路均速节奏感与轻松呼吸。',
          category: 'tempo',
          tags: ['tempo', 'endurance', 'openers', 'taper'],
          blocks,
        }),
        stimulusTag: 'openers',
        purpose: '减量周平路巡航唤醒：维持气动踏频与有氧张力',
      };
    }
    const blocks: WorkoutBlock[] = [
      warm,
      ...makeRepeatPair(`taper_open_${wTag}`, 3, 240, 0.90, 180, 0.55, 90),
      ...makeRepeatPair(`taper_kick_${wTag}`, 3, 30, 1.08, 90, 0.52, 98),
      cool,
    ];
    return {
      workout: buildNativeWorkout({
        id: `ai_taper_sharp_${wTag}`,
        name: '减量保锋唤醒 · {min} 3×4m 节奏阈值',
        description: '减量周唯一短激活主课：3×4m 轻阈值 + 3×30s 高踏频唤醒，维持心肺与肌张力而不积累疲劳。',
        category: 'threshold',
        tags: ['threshold', 'openers', 'taper'],
        blocks,
      }),
      stimulusTag: 'openers',
      purpose: '减量周短保锋唤醒：维持踩踏状态与心肺张力',
    };
  }

  // GPX key climb specialty override during Specificity/Simulation (shifted to qIdx=1 when user explicitly prioritized a non-climbing stimulus like VO2max!)
  const gpxClimbSlotIdx =
    profile.stimulusEmphasis && profile.stimulusEmphasis !== 'climbing' && profile.stimulusEmphasis !== 'threshold'
      ? 1
      : 0;
  if (
    gpx &&
    keyGpxClimb &&
    keyGpxClimb.estMinutes >= 12 &&
    (phase === 'Specificity' || phase === 'Simulation') &&
    qIdx === gpxClimbSlotIdx
  ) {
    const lowCad = gpx.lowCadenceTorqueNeeded ? 70 : 78;
    const targetP = Math.max(0.84, Math.min(0.95, keyGpxClimb.targetPctFtp));
    const reps = keyGpxClimb.estMinutes >= 28 ? 2 : lv >= 2 ? 4 : 3;
    const segMin = Math.min(24, Math.max(10, Math.round(keyGpxClimb.estMinutes * (keyGpxClimb.estMinutes >= 28 ? 0.55 : 0.75))));
    const blocks = fitBlocks(
      [
        warm,
        ...makeRepeatPair(`gpx_climb_${wTag}`, reps, segMin * 60, targetP, 300, 0.55, lowCad),
        cool,
      ],
      maxDurationSec
    );
    return {
      workout: buildNativeWorkout({
        id: `ai_gpx_climb_${wTag}`,
        name: `路书决胜坡专项 · ${reps}×${segMin}m @${Math.round(targetP * 100)}% (${lowCad}rpm)`,
        description: `直击路书 km ${keyGpxClimb.startKm} 核心爬坡（${keyGpxClimb.lengthKm}km @ ${keyGpxClimb.avgGradePct}%），按目标瓦数与 ${lowCad}rpm 模拟爬坡发力节奏。`,
        category: 'threshold',
        tags: ['threshold', 'climbing', 'gpx'],
        blocks,
      }),
      stimulusTag: 'gpx_key_climb',
      purpose: `路书决胜坡专项（km ${keyGpxClimb.startKm}，${keyGpxClimb.lengthKm}km @ ${keyGpxClimb.avgGradePct}%）`,
    };
  }

  // ── 0. USER-REQUESTED MULTI-WEEK STIMULUS EMPHASIS OVERRIDE ──
  // Guarantees visible, week-over-week progressive workouts whenever the rider requests more of a specific stimulus (e.g. "我想要更多的vo2max")!
  if (profile.stimulusEmphasis === 'vo2max') {
    const isClimbGoal =
      profile.archetype === 'alpine_climb' ||
      profile.archetype === 'short_climb' ||
      profile.archetype === 'limiter_climbing';
    const onCad = isClimbGoal ? 86 : 95;
    const terrainPrefix = isClimbGoal ? '爬坡 ' : '';

    if (qIdx === 0) {
      if (isDeloadWeek) {
        const blocks = fitBlocks(
          [warm, ...makeRepeatPair(`emph_vo2_deload_${wTag}`, 4, 150, 1.10, 180, 0.53, onCad), cool],
          maxDurationSec
        );
        return {
          workout: buildNativeWorkout({
            id: `ai_emph_vo2_deload_${wTag}`,
            name: `减载敏锐 VO2max 唤醒 · 4×2.5m @110% (${onCad}rpm)`,
            description: '减载吸收周保留 10 分钟高质量高摄氧刺激，维持心博量与神经募集同时卸除累积疲劳。',
            category: 'vo2max',
            tags: ['vo2max', ...(isClimbGoal ? ['climbing'] : [])],
            blocks,
          }),
          stimulusTag: 'vo2_sharp',
          purpose: '减载周短 VO2max 保锋：维持高摄氧刺激且不堆积疲劳',
        };
      }
      if (phase === 'Capacity') {
        if (weekIndex === 0) {
          const sets = profile.isGentleBaseline ? 2 : 3;
          const blocks = fitBlocks(
            [warm, ...makeOverUnderSet(`emph_vo2_w1_${wTag}`, sets, 8, 30, 1.18, 15, 0.54, 240, onCad + 4), cool],
            maxDurationSec
          );
          return {
            workout: buildNativeWorkout({
              id: `ai_emph_vo2_cap1_${wTag}`,
              name: `${terrainPrefix}Rønnestad 30/15s 高摄氧建量 · ${sets}×8 组 @118%`,
              description: `按你提高 VO2max 占比的目标定制首周切入课：30s/15s 微间歇快速推升摄氧率并控制肌肉酸痛。`,
              category: 'vo2max',
              tags: ['vo2max', 'interval', ...(isClimbGoal ? ['climbing'] : [])],
              blocks,
            }),
            stimulusTag: 'ronnestad_30_15',
            purpose: '首周高摄氧微间歇建量：安全高效拉高 ≥90% VO2max 停留时间',
          };
        }
        const reps = 4;
        const onSec = 210 + (weekIndex % 2) * 30; // 3.5m -> 4m
        const onMinLabel = onSec % 60 === 0 ? `${onSec / 60}m` : `${(onSec / 60).toFixed(1)}m`;
        const blocks = fitBlocks(
          [warm, ...makeRepeatPair(`emph_vo2_cap_${wTag}`, reps, onSec, 1.10, 210, 0.53, onCad), cool],
          maxDurationSec
        );
        return {
          workout: buildNativeWorkout({
            id: `ai_emph_vo2_cap_${wTag}`,
            name: `${terrainPrefix}VO2max 天花板推进 · ${reps}×${onMinLabel} @110% (${onCad}rpm)`,
            description: `面向「${raceName}」定制高摄氧进阶课：稳步延长单组高摄氧输出时间，抬高有氧引擎上限。`,
            category: 'vo2max',
            tags: ['vo2max', ...(isClimbGoal ? ['climbing'] : [])],
            blocks,
          }),
          stimulusTag: 'vo2_classic',
          purpose: '基础期 VO2max 容量推进：稳步抬升 4–5 分钟最大摄氧功率',
        };
      }
      if (phase === 'Specificity') {
        const useLong45 = weekIndex % 2 === 0;
        const reps = useLong45 ? 4 : 5;
        const onSec = useLong45 ? 270 : 240; // 4×4.5m (18m TiZ) vs 5×4m (20m TiZ)
        const onMinLabel = useLong45 ? '4.5m' : '4m';
        const pow = useLong45 ? 1.12 : 1.11;
        const blocks = fitBlocks(
          [warm, ...makeRepeatPair(`emph_vo2_spec_${wTag}`, reps, onSec, pow, 240, 0.52, onCad), cool],
          maxDurationSec
        );
        return {
          workout: buildNativeWorkout({
            id: `ai_emph_vo2_spec_${wTag}`,
            name: `${isClimbGoal ? '高山陡坡 ' : '专项强化 '}VO2max 破顶 · ${reps}×${onMinLabel} @${Math.round(pow * 100)}% (${onCad}rpm)`,
            description: `强化期核心 VO2max 攻坚：累计 ${Math.round((reps * onSec) / 60)} 分钟 Z5 高摄氧做功，直接突破心博量与有氧功重比瓶颈。`,
            category: 'vo2max',
            tags: ['vo2max', ...(isClimbGoal ? ['climbing'] : [])],
            blocks,
          }),
          stimulusTag: 'steep_vo2',
          purpose: `强化期 VO2max 核心攻坚：累计 ${Math.round((reps * onSec) / 60)}m Z5 突破最大摄氧天花板`,
        };
      }
      // Simulation phase qIdx === 0: race-specific VO2max attack + sub-threshold hold
      const reps = lv >= 2 ? 4 : 3;
      const blocks = fitBlocks(
        [warm, ...makeRepeatPair(`emph_vo2_sim_${wTag}`, reps, 180, 1.12, 180, 0.88, onCad + 2, onCad - 4), cool],
        maxDurationSec
      );
      return {
        workout: buildNativeWorkout({
          id: `ai_emph_vo2_sim_${wTag}`,
          name: `${isClimbGoal ? '决胜陡坡 ' : '实战筛选 '}VO2max 突击+锁瓦 · ${reps}×(3m@112%+3m@88%)`,
          description: `模拟「${raceName}」关键陡坡/筛选段 3 分钟高摄氧突击后不溜车、直接咬住 88% 巡航清酸的实战节奏。`,
          category: 'vo2max',
          tags: ['vo2max', 'threshold', ...(isClimbGoal ? ['climbing'] : [])],
          blocks,
        }),
        stimulusTag: 'vo2_sharp',
        purpose: '赛前模拟高摄氧突击衔接甜区清酸：把 VO2max 转化为实战决胜能力',
      };
    }

    // Secondary quality slot (qIdx === 1) when VO2max emphasis is active:
    // Pair classic intervals on Q1 with high-density 30/15s or 40/20s VO2 shuttles in Capacity & Specificity,
    // while letting Simulation Q2 retain event-specific climb/threshold durability!
    if (phase === 'Capacity' || phase === 'Specificity') {
      const isSpec = phase === 'Specificity';
      const sets = lv === 0 ? 2 : 3;
      const blocks = isSpec
        ? fitBlocks(
            [warm, ...makeOverUnderSet(`emph_vo2_q2_${wTag}`, sets, 10, 30, 1.18, 15, 0.55, 270, onCad + 4), cool],
            maxDurationSec
          )
        : fitBlocks(
            [warm, ...makeOverUnderSet(`emph_vo2_q2_${wTag}`, sets, 6, 40, 1.16, 20, 0.54, 270, onCad + 4), cool],
            maxDurationSec
          );
      return {
        workout: buildNativeWorkout({
          id: `ai_emph_vo2_q2_${wTag}`,
          name: isSpec
            ? `Rønnestad 30/15s 高摄氧累积 · ${sets}×10 组 @118%`
            : `高摄氧变速穿梭 40/20s · ${sets}×6 组 @116%`,
          description: '与本周长间歇 VO2max 形成高低踏频互补，用微间歇拉满高摄氧区停留时长并降低下肢局部疲劳。',
          category: 'vo2max',
          tags: ['vo2max', 'interval'],
          blocks,
        }),
        stimulusTag: 'ronnestad_30_15',
        purpose: '第二质量课高摄氧微间歇互补：扩大每周有效 VO2max 刺激容量',
      };
    }
  }

  if (profile.stimulusEmphasis === 'recovery') {
    const reps = 2;
    const mins = qIdx === 0 ? 14 : 12;
    const blocks = fitBlocks(
      [warm, ...makeRepeatPair(`emph_rec_${wTag}`, reps, mins * 60, 0.78, 240, 0.56, 88), cool],
      Math.min(maxDurationSec, 4200)
    );
    return {
      workout: buildNativeWorkout({
        id: `ai_emph_gentle_${wTag}`,
        name: `温和有氧节奏维持 · ${reps}×${mins}m @78%`,
        description: '按你降强度恢复的诉求，将高强度间歇下调为可控 Z2/Z3 有氧节奏，维持运动状态同时加速超量恢复。',
        category: 'tempo',
        tags: ['tempo', 'endurance'],
        blocks,
      }),
      stimulusTag: 'tempo',
      purpose: '温和有氧节奏：降阶替代高强度间歇，降低中枢与肌肉疲劳',
    };
  }

  if (profile.stimulusEmphasis === 'sweetspot' && (qIdx === 0 || phase === 'Capacity')) {
    const reps = isDeloadWeek ? 2 : lv >= 2 ? 2 : 3;
    const mins = isDeloadWeek ? 12 : lv === 0 ? 12 : lv === 1 ? 15 : 22;
    const pow = qIdx === 0 ? 0.89 : 0.86;
    const blocks = fitBlocks(
      [warm, ...makeRepeatPair(`emph_ss_${wTag}`, reps, mins * 60, pow, 240, 0.56, 88), cool],
      maxDurationSec
    );
    return {
      workout: buildNativeWorkout({
        id: `ai_emph_ss_${wTag}`,
        name: `甜区续航阶梯强化 · ${reps}×${mins}m @${Math.round(pow * 100)}%`,
        description: `按你强化甜区耐力的偏好递进延展 ${reps * mins} 分钟高效甜区做功，兼顾高性价比有氧收益与快速恢复。`,
        category: 'sweetspot',
        tags: ['sweetspot', 'endurance'],
        blocks,
      }),
      stimulusTag: 'sweetspot',
      purpose: `甜区阶梯强化：高效累积 ${reps * mins}m 亚阈值有氧做功`,
    };
  }

  // Determine effective archetype (handling explicit stimulus emphasis, weekly_free focus & 90d personal limiter synergy)
  let effArchetype = profile.archetype;
  if (profile.stimulusEmphasis && (qIdx === 0 || phase !== 'Simulation')) {
    if (profile.stimulusEmphasis === 'threshold') effArchetype = 'limiter_threshold';
    else if (profile.stimulusEmphasis === 'climbing') effArchetype = 'alpine_climb';
    else if (profile.stimulusEmphasis === 'anaerobic') effArchetype = 'limiter_anaerobic';
    else if (profile.stimulusEmphasis === 'sprint') effArchetype = 'limiter_sprint';
    else if (profile.stimulusEmphasis === 'durability') effArchetype = 'limiter_durability';
  } else if (effArchetype === 'weekly_free') {
    if (weeklyFocus === 'climbing') effArchetype = 'alpine_climb';
    else if (weeklyFocus === 'threshold') effArchetype = 'limiter_threshold';
    else if (weeklyFocus === 'endurance') effArchetype = 'lake_endurance';
    else effArchetype = profile.personalLimiter ? (`limiter_${profile.personalLimiter}` as GoalArchetype) : 'gran_fondo';
  } else if (
    !effArchetype.startsWith('limiter_') &&
    phase === 'Capacity' &&
    qIdx === 1 &&
    profile.personalLimiter &&
    profile.personalLimiter !== 'sprint'
  ) {
    // Personalize Q2 in Capacity phase toward athlete's real 90-day limiter (so two riders on the same race get tailored plans!)
    effArchetype = `limiter_${profile.personalLimiter}` as GoalArchetype;
  }

  // ── 1. ALPINE CLIMB / SHORT CLIMB / CLIMBING LIMITER ─────
  if (effArchetype === 'alpine_climb' || effArchetype === 'short_climb' || effArchetype === 'limiter_climbing') {
    const isAlpine = effArchetype === 'alpine_climb';
    if (phase === 'Capacity') {
      if (qIdx === 0) {
        const reps = lv === 0 ? 3 : lv === 1 ? 3 : 4;
        const mins = lv === 0 ? 10 : lv === 1 ? 14 : 15;
        const pow = lv === 0 ? 0.85 : 0.88;
        const cad = isAlpine ? 68 : 72;
        const blocks = fitBlocks(
          [warm, ...makeRepeatPair(`clm_ss_${wTag}`, reps, mins * 60, pow, 240, 0.55, cad), cool],
          maxDurationSec
        );
        return {
          workout: buildNativeWorkout({
            id: `ai_climb_torque_${wTag}`,
            name: `坐姿低踏频爬坡甜区 · ${reps}×${mins}m @${Math.round(pow * 100)}% (${cad}rpm)`,
            description: `面向「${raceName}」长坡肌力底座：刻意压低踏频至 ${cad}rpm 练坐姿圆周发力与扭矩耐力。`,
            category: 'sweetspot',
            tags: ['sweetspot', 'climbing'],
            blocks,
          }),
          stimulusTag: 'low_cad_climb_ss',
          purpose: '低踏频坐姿爬坡甜区：强化爬坡扭矩耐力与稳态输出',
        };
      } else {
        const reps = lv === 0 ? 2 : lv === 1 ? 3 : 3;
        const mins = lv === 0 ? 14 : lv === 1 ? 14 : 18;
        const pow = lv === 0 ? 0.89 : 0.92;
        const blocks = fitBlocks(
          [warm, ...makeRepeatPair(`clm_thr_${wTag}`, reps, mins * 60, pow, 300, 0.55, 78), cool],
          maxDurationSec
        );
        return {
          workout: buildNativeWorkout({
            id: `ai_climb_thr_${wTag}`,
            name: `持续长坡阈值 · ${reps}×${mins}m @${Math.round(pow * 100)}% (78rpm)`,
            description: `拉长持续爬坡阈值时间，打磨中后段控心率与稳定功重比输出。`,
            category: 'threshold',
            tags: ['threshold', 'climbing'],
            blocks,
          }),
          stimulusTag: 'threshold_climb',
          purpose: '持续长坡阈值：延长高功重比持续输出时间',
        };
      }
    }
    if (phase === 'Specificity') {
      if (qIdx === 0) {
        const sets = lv === 0 ? 2 : 3;
        const cycles = lv === 2 ? 4 : 3; // 3×(3×4m)=36m or 3×(4×4m)=48m
        const blocks = fitBlocks(
          [warm, ...makeOverUnderSet(`clm_ou_${wTag}`, sets, cycles, 180, 0.88, 60, 1.03, 300, 74), cool],
          maxDurationSec
        );
        return {
          workout: buildNativeWorkout({
            id: `ai_climb_ou_${wTag}`,
            name: `陡坡变速 Over-Under · ${sets}×${cycles * 4}m (88%/103%)`,
            description: '模拟山路发卡弯陡坡突击（103% 摇车/提瓦）与缓坡坐踩回血（88% 清酸），强化乳酸穿梭。',
            category: 'threshold',
            tags: ['threshold', 'climbing', 'over-under'],
            blocks,
          }),
          stimulusTag: 'grade_over_under',
          purpose: '陡坡变速 Over-Under：应对坡度突变与乳酸快速清除',
        };
      } else {
        const reps = lv === 0 ? 4 : lv === 1 ? 5 : 5;
        const mins = lv === 2 ? 5 : 4;
        const pow = lv === 0 ? 1.08 : 1.12;
        const blocks = fitBlocks(
          [warm, ...makeRepeatPair(`clm_vo2_${wTag}`, reps, mins * 60, pow, 240, 0.52, 86), cool],
          maxDurationSec
        );
        return {
          workout: buildNativeWorkout({
            id: `ai_climb_vo2_${wTag}`,
            name: `高山爬坡 VO2max 破顶 · ${reps}×${mins}m @${Math.round(pow * 100)}%`,
            description: '直接抬高 4–5 分钟最大有氧功重比天花板，为高海拔与陡坡路段留足余量。',
            category: 'vo2max',
            tags: ['vo2max', 'climbing'],
            blocks,
          }),
          stimulusTag: 'steep_vo2',
          purpose: '陡坡 VO2max 攻坚：抬高爬坡最大有氧功重比天花板',
        };
      }
    }
    // Simulation
    if (qIdx === 0) {
      const preZ2 = isAlpine ? 1800 : 1200;
      const reps = 2;
      const mins = lv >= 2 ? 20 : 16;
      const blocks = fitToDurationBudget(
        [
          warm,
          { type: 'SteadyState', duration: preZ2, power: 0.70, cadence: 86 },
          ...makeRepeatPair(`clm_sim_${wTag}`, reps, mins * 60, 0.91, 300, 0.55, 72),
          cool,
        ],
        maxDurationSec
      );
      return {
        workout: buildNativeWorkout({
          id: `ai_climb_fatigue_${wTag}`,
          name: `疲劳态长坡阈值 · ${Math.round(preZ2 / 60)}m 预消耗 + ${reps}×${mins}m @91%`,
          description: `先用 ${Math.round(preZ2 / 60)}m 有氧消耗模拟前段进山，再进入 ${reps}×${mins}m 低踏频阈值，专练高爬升后程不掉瓦。`,
          category: 'threshold',
          tags: ['threshold', 'climbing', 'durability'],
          blocks,
        }),
        stimulusTag: 'climb_sim',
        purpose: '疲劳态长坡模拟：练稳前段消耗后的决胜爬坡输出',
      };
    } else {
      const reps = lv >= 2 ? 5 : 4;
      const blocks = fitBlocks(
        [warm, ...makeRepeatPair(`clm_crest_${wTag}`, reps, 180, 1.06, 180, 0.86, 88, 82), cool],
        maxDurationSec
      );
      return {
        workout: buildNativeWorkout({
          id: `ai_climb_crest_${wTag}`,
          name: `坡顶进攻与稳态回血 · ${reps}×(3m@106% + 3m@86%)`,
          description: '模拟陡坡顶加速甩开对手后直接衔接甜区巡航，不靠放空腿回血。',
          category: 'vo2max',
          tags: ['vo2max', 'threshold', 'climbing'],
          blocks,
        }),
        stimulusTag: 'vo2_sharp',
        purpose: '坡顶进攻与清酸保持：强化坡顶变速衔接能力',
      };
    }
  }

  // ── 2. CRITERIUM (绕圈 / 高频出弯拉扯) ───────────────────
  if (effArchetype === 'criterium') {
    if (phase === 'Capacity') {
      if (qIdx === 0) {
        const sets = lv === 0 ? 2 : 3;
        const blocks = fitBlocks(
          [warm, ...makeOverUnderSet(`crit_3015_${wTag}`, sets, 8, 30, 1.20, 15, 0.55, 300, 100), cool],
          Math.min(maxDurationSec, 5400)
        );
        return {
          workout: buildNativeWorkout({
            id: `ai_crit_3015_${wTag}`,
            name: `绕圈出弯 30/15s 微间歇 · ${sets}×8 组 @120%`,
            description: '精准复刻城市绕圈高频过弯出弯的 30 秒高瓦提速与 15 秒滑行回血节奏。',
            category: 'vo2max',
            tags: ['vo2max', 'anaerobic', 'criterium'],
            blocks,
          }),
          stimulusTag: 'microburst',
          purpose: '绕圈 30/15s 出弯微间歇：强化反复加速与快速回血',
        };
      } else {
        const sets = lv === 0 ? 2 : 3;
        const blocks = fitBlocks(
          [warm, ...makeOverUnderSet(`crit_kick_${wTag}`, sets, 4, 165, 0.88, 15, 1.35, 240, 94), cool],
          Math.min(maxDurationSec, 5400)
        );
        return {
          workout: buildNativeWorkout({
            id: `ai_crit_kick_${wTag}`,
            name: `集团高速巡航 + 出弯踢脚 · ${sets}×12m (88%+15s@135%)`,
            description: '在高速甜区集团底速中每隔 3 分钟模拟一次 15 秒出弯猛踩，打牢绕圈跟车底盘。',
            category: 'sweetspot',
            tags: ['sweetspot', 'anaerobic', 'criterium'],
            blocks,
          }),
          stimulusTag: 'crit_base_kicks',
          purpose: '高速集团底盘 + 出弯踢脚：降低跟车拉扯消耗',
        };
      }
    }
    if (phase === 'Specificity') {
      if (qIdx === 0) {
        const sets = lv === 0 ? 2 : 3;
        const blocks = fitBlocks(
          [warm, ...makeOverUnderSet(`crit_4020_${wTag}`, sets, 6, 40, 1.24, 20, 0.54, 300, 102), cool],
          Math.min(maxDurationSec, 5400)
        );
        return {
          workout: buildNativeWorkout({
            id: `ai_crit_4020_${wTag}`,
            name: `绕圈拉扯 40/20s 无氧产能 · ${sets}×6 组 @124%`,
            description: '高密度 40s 无氧输出 / 20s 极短恢复，专治绕圈赛中段反复突击拉扯掉队。',
            category: 'anaerobic',
            tags: ['anaerobic', 'vo2max', 'criterium'],
            blocks,
          }),
          stimulusTag: 'anaerobic',
          purpose: '绕圈 40/20s 无氧产能：提升连续拉扯抗爆能力',
        };
      } else {
        const reps = lv === 0 ? 5 : lv === 1 ? 6 : 8;
        const blocks = fitBlocks(
          [warm, ...makeRepeatPair(`crit_1m_${wTag}`, reps, 60, 1.32, 180, 0.54, 102), cool],
          Math.min(maxDurationSec, 5400)
        );
        return {
          workout: buildNativeWorkout({
            id: `ai_crit_1m_${wTag}`,
            name: `集团突围 1m 无氧重复 · ${reps}×1m @132%`,
            description: '拉高 W′ 无氧储备与高乳酸耐受，确保面对 1 分钟强力进攻能果断贴轮。',
            category: 'anaerobic',
            tags: ['anaerobic', 'criterium'],
            blocks,
          }),
          stimulusTag: 'anaerobic_1m',
          purpose: '1m 突围无氧重复：扩大无氧做功储备 W′',
        };
      }
    }
    // Simulation
    if (qIdx === 0) {
      const sets = lv >= 2 ? 4 : 3;
      const blocks: WorkoutBlock[] = [warm];
      for (let s = 0; s < sets; s++) {
        blocks.push({ type: 'SteadyState', duration: 240, power: 0.94, cadence: 94 });
        blocks.push({ type: 'SteadyState', duration: 30, power: 1.38, cadence: 105 });
        blocks.push({ type: 'SteadyState', duration: 120, power: 0.88, cadence: 92 });
        blocks.push({ type: 'SteadyState', duration: 15, power: 1.60, cadence: 112 });
        if (s < sets - 1) blocks.push({ type: 'SteadyState', duration: 240, power: 0.54, cadence: 88 });
      }
      blocks.push(cool);
      return {
        workout: buildNativeWorkout({
          id: `ai_crit_sim_${wTag}`,
          name: `绕圈实战模拟 · ${sets} 轮阈值+突击+冲刺`,
          description: '完整串起绕圈主集团高速巡航（94%）、弯道突击（138%）、稳态跟车（88%）与抢线冲刺（160%）。',
          category: 'anaerobic',
          tags: ['anaerobic', 'sprint', 'criterium'],
          blocks: fitBlocks(blocks, Math.min(maxDurationSec, 5400)),
        }),
        stimulusTag: 'crit_sim',
        purpose: '绕圈实战模拟：整合巡航、突击与终点爆发',
      };
    } else {
      const reps = lv >= 2 ? 6 : 5;
      const blocks = fitBlocks(
        [warm, ...makeRepeatPair(`crit_leadout_${wTag}`, reps, 120, 0.94, 15, 1.65, 96, 112), { type: 'SteadyState', duration: 300, power: 0.54 }, cool],
        Math.min(maxDurationSec, 5400)
      );
      return {
        workout: buildNativeWorkout({
          id: `ai_crit_finish_${wTag}`,
          name: `高速带冲 + 终点 15s 冲刺 · ${reps} 组`,
          description: '在 2 分钟 94% FTP 末圈带冲后立刻全开 15 秒冲刺，强化疲劳态终点终结力。',
          category: 'sprint',
          tags: ['sprint', 'anaerobic', 'criterium'],
          blocks,
        }),
        stimulusTag: 'sprint',
        purpose: '高速带冲终点冲刺：练稳末圈卡位后全开爆发',
      };
    }
  }

  // ── 3. LAKE ENDURANCE (环湖平路长耐力) ───────────────────
  if (effArchetype === 'lake_endurance') {
    if (phase === 'Capacity') {
      if (qIdx === 0) {
        const reps = 2;
        const mins = lv === 0 ? 18 : lv === 1 ? 24 : 28;
        const pow = lv === 0 ? 0.78 : 0.81;
        const blocks = fitToDurationBudget(
          [warm, ...makeRepeatPair(`lake_tempo_${wTag}`, reps, mins * 60, pow, 240, 0.56, 90), cool],
          maxDurationSec
        );
        return {
          workout: buildNativeWorkout({
            id: `ai_lake_tempo_${wTag}`,
            name: `气动坐姿有氧节奏巡航 · ${reps}×${mins}m @${Math.round(pow * 100)}%`,
            description: '保持下把位/气动抓握与稳定 90rpm 踏频，拉高长距离平路有氧经济性并压低心率漂移。',
            category: 'tempo',
            tags: ['tempo', 'endurance'],
            blocks,
          }),
          stimulusTag: 'tempo',
          purpose: '平路气动有氧节奏：提升长距巡航经济性',
        };
      } else {
        const reps = lv === 0 ? 3 : 2;
        const mins = lv === 0 ? 10 : lv === 1 ? 18 : 22;
        const blocks = fitToDurationBudget(
          [warm, ...makeRepeatPair(`lake_ss_${wTag}`, reps, mins * 60, 0.86, 240, 0.56, 90), cool],
          maxDurationSec
        );
        return {
          workout: buildNativeWorkout({
            id: `ai_lake_ss_${wTag}`,
            name: `环湖甜区续航延展 · ${reps}×${mins}m @86%`,
            description: '稳态甜区巡航，抬高百公里均速同时保持可控代谢消耗。',
            category: 'sweetspot',
            tags: ['sweetspot', 'endurance'],
            blocks,
          }),
          stimulusTag: 'sweetspot',
          purpose: '甜区续航延展：提高长距离平路巡航均速',
        };
      }
    }
    if (phase === 'Specificity') {
      if (qIdx === 0) {
        const reps = 2;
        const mins = lv === 0 ? 15 : lv === 1 ? 18 : 20;
        const pow = lv === 0 ? 0.91 : 0.94;
        const blocks = fitToDurationBudget(
          [warm, ...makeRepeatPair(`lake_tt_${wTag}`, reps, mins * 60, pow, 300, 0.55, 92), cool],
          maxDurationSec
        );
        return {
          workout: buildNativeWorkout({
            id: `ai_lake_tt_${wTag}`,
            name: `平路巡航 TT 阈值 · ${reps}×${mins}m @${Math.round(pow * 100)}%`,
            description: '均匀无波动的平路计时赛阈值段，打磨迎风独骑的功率控制感。',
            category: 'threshold',
            tags: ['threshold', 'tt'],
            blocks,
          }),
          stimulusTag: 'threshold',
          purpose: '平路 TT 稳态阈值：巩固高速巡航功率上限',
        };
      } else {
        const sets = lv === 0 ? 2 : 3;
        const blocks = fitToDurationBudget(
          [warm, ...makeOverUnderSet(`lake_echelon_${wTag}`, sets, 4, 60, 1.03, 120, 0.82, 300, 94), cool],
          maxDurationSec
        );
        return {
          workout: buildNativeWorkout({
            id: `ai_lake_echelon_${wTag}`,
            name: `侧风编队轮换领骑 · ${sets}×12m (1m@103%/2m@82%)`,
            description: '模拟环湖逆风/横风火车轮换：1 分钟顶风领骑（103%）接 2 分钟跟风稳态（82%）。',
            category: 'threshold',
            tags: ['threshold', 'over-under', 'endurance'],
            blocks,
          }),
          stimulusTag: 'over_under',
          purpose: '侧风编队轮换领骑：适应平路跟车与顶风切换',
        };
      }
    }
    // Simulation
    if (qIdx === 0) {
      const blocks = fitToDurationBudget(
        [
          warm,
          { type: 'SteadyState', duration: 2100, power: 0.70, cadence: 90 },
          ...makeRepeatPair(`lake_sim_${wTag}`, 2, 900, 0.86, 240, 0.58, 90),
          cool,
        ],
        maxDurationSec
      );
      return {
        workout: buildNativeWorkout({
          id: `ai_lake_antifade_${wTag}`,
          name: '环湖后程抗衰减巡航 · 35m Z2 + 2×15m @86%',
          description: '在预消耗后维持 86% 稳定巡航，专练 100km 后半程均速不跳水。',
          category: 'sweetspot',
          tags: ['sweetspot', 'endurance'],
          blocks,
        }),
        stimulusTag: 'tt_sim',
        purpose: '环湖后程抗衰减：演练长距离后半程稳态巡航',
      };
    } else {
      const blocks = fitToDurationBudget(
        [warm, ...makeRepeatPair(`lake_hold_${wTag}`, 3, 600, 0.90, 240, 0.56, 90), cool],
        maxDurationSec
      );
      return {
        workout: buildNativeWorkout({
          id: `ai_lake_hold_${wTag}`,
          name: '稳态巡航节奏巩固 · 3×10m @90%',
          description: '可控负荷巩固高巡航效率，为周末百公里拉练保留双腿新鲜度。',
          category: 'threshold',
          tags: ['threshold', 'tempo'],
          blocks,
        }),
        stimulusTag: 'threshold',
        purpose: '稳态巡航巩固：维持高速巡航感觉与踏频节奏',
      };
    }
  }

  // ── 4. GRAN FONDO (格兰芬多混合耐力) ─────────────────────
  if (effArchetype === 'gran_fondo') {
    if (phase === 'Capacity') {
      if (qIdx === 0) {
        const reps = lv === 0 ? 3 : lv === 1 ? 3 : 2;
        const mins = lv === 0 ? 11 : lv === 1 ? 14 : 24;
        const blocks = fitToDurationBudget(
          [warm, ...makeRepeatPair(`gf_ss_${wTag}`, reps, mins * 60, 0.86, 240, 0.56, 88), cool],
          maxDurationSec
        );
        return {
          workout: buildNativeWorkout({
            id: `ai_gf_ss_${wTag}`,
            name: `格兰芬多甜区耐力 · ${reps}×${mins}m @86%`,
            description: '延长有氧阈值有效做功时间，同步练习大集团稳态节奏与定时喝水补碳。',
            category: 'sweetspot',
            tags: ['sweetspot', 'endurance'],
            blocks,
          }),
          stimulusTag: 'sweetspot',
          purpose: '格兰芬多甜区打底：抬升 100km+ 巡航底盘',
        };
      } else {
        const sets = lv === 0 ? 2 : 3;
        const blocks = fitToDurationBudget(
          [warm, ...makeOverUnderSet(`gf_rolling_${wTag}`, sets, 3, 240, 0.78, 60, 0.96, 240, 86), cool],
          maxDurationSec
        );
        return {
          workout: buildNativeWorkout({
            id: `ai_gf_rolling_${wTag}`,
            name: `丘陵起伏节奏巡航 · ${sets}×15m (78%+坡顶96%)`,
            description: '模拟格兰芬多连续起伏丘陵：稳态节奏穿插 1 分钟短坡发力，练会控心率不乱节奏。',
            category: 'tempo',
            tags: ['tempo', 'climbing'],
            blocks,
          }),
          stimulusTag: 'tempo',
          purpose: '丘陵起伏节奏：适应长距离多坡变速巡航',
        };
      }
    }
    if (phase === 'Specificity') {
      if (qIdx === 0) {
        const sets = lv === 0 ? 2 : 3;
        const blocks = fitToDurationBudget(
          [warm, ...makeOverUnderSet(`gf_ou_${wTag}`, sets, 3, 180, 0.88, 60, 1.04, 300, 86), cool],
          maxDurationSec
        );
        return {
          workout: buildNativeWorkout({
            id: `ai_gf_ou_${wTag}`,
            name: `集团筛选坡 Over-Under · ${sets}×12m (88%/104%)`,
            description: '模拟格兰芬多关键爬坡集团提速筛选，高瓦后在甜区快速清酸跟住第一集团。',
            category: 'threshold',
            tags: ['threshold', 'over-under'],
            blocks,
          }),
          stimulusTag: 'over_under',
          purpose: '集团筛选 Over-Under：应对起伏提速不掉集团',
        };
      } else {
        const reps = lv === 0 ? 4 : lv === 1 ? 5 : 6;
        const blocks = fitToDurationBudget(
          [warm, ...makeRepeatPair(`gf_vo2_${wTag}`, reps, 180, 1.12, 180, 0.52, 92), cool],
          maxDurationSec
        );
        return {
          workout: buildNativeWorkout({
            id: `ai_gf_vo2_${wTag}`,
            name: `丘陵防拉爆 VO2 · ${reps}×3m @112%`,
            description: '强化 3 分钟关键陡坡顶高摄氧输出，确保短陡坡不被集团拉断。',
            category: 'vo2max',
            tags: ['vo2max'],
            blocks,
          }),
          stimulusTag: 'vo2',
          purpose: '丘陵陡坡 VO2：守住关键筛选坡不掉队',
        };
      }
    }
    // Simulation
    if (qIdx === 0) {
      const blocks = fitToDurationBudget(
        [
          warm,
          { type: 'SteadyState', duration: 1800, power: 0.72, cadence: 88 },
          ...makeRepeatPair(`gf_sim_${wTag}`, 2, 1080, 0.88, 240, 0.58, 86),
          cool,
        ],
        maxDurationSec
      );
      return {
        workout: buildNativeWorkout({
          id: `ai_gf_antifade_${wTag}`,
          name: '格兰芬多后程抗衰减 · 30m Z2 + 2×18m @88%',
          description: '模拟 80km 后疲惫双腿仍能咬住关键爬坡甜区输出，同步检验每小时 60–90g 碳水吸收。',
          category: 'sweetspot',
          tags: ['sweetspot', 'durability'],
          blocks,
        }),
        stimulusTag: 'fondo_sim',
        purpose: '格兰芬多后程抗衰减：演练疲劳态爬坡与补碳',
      };
    } else {
      const blocks = fitToDurationBudget(
        [warm, ...makeRepeatPair(`gf_thr_${wTag}`, 2, 900, 0.93, 300, 0.55, 88), cool],
        maxDurationSec
      );
      return {
        workout: buildNativeWorkout({
          id: `ai_gf_thr_${wTag}`,
          name: '赛前阈值续航巩固 · 2×15m @93%',
          description: '稳态阈值维持巡航功率感，为比赛前段打稳节奏锚点。',
          category: 'threshold',
          tags: ['threshold'],
          blocks,
        }),
        stimulusTag: 'threshold',
        purpose: '稳态阈值维持：锁住巡航功率与心率体感',
      };
    }
  }

  // ── 5. 6-DIMENSION LIMITER IMPROVEMENT MODES ─────────────
  if (effArchetype === 'limiter_sprint') {
    if (qIdx === 0) {
      const reps = lv === 0 ? 6 : lv === 1 ? 8 : 10;
      const blocks = fitBlocks(
        [warm, ...makeRepeatPair(`lim_spr_${wTag}`, reps, 12, 1.75, 240, 0.52, 112), cool],
        Math.min(maxDurationSec, 5400)
      );
      return {
        workout: buildNativeWorkout({
          id: `ai_lim_sprint_${wTag}`,
          name: `冲刺峰值神经爆发 · ${reps}×12s 全力冲刺`,
          description: '充分组间恢复（4m）保障每次 12 秒冲刺都能打出接近 100% 神经峰值扭矩与 110+rpm 踏频。',
          category: 'sprint',
          tags: ['sprint'],
          blocks,
        }),
        stimulusTag: 'max_sprint',
        purpose: '峰值神经冲刺：抬高 5s–15s 爆发上限',
      };
    } else {
      const reps = lv === 0 ? 4 : 5;
      const blocks = fitBlocks(
        [warm, ...makeRepeatPair(`lim_spr2_${wTag}`, reps, 180, 0.90, 15, 1.65, 94, 110), { type: 'SteadyState', duration: 240, power: 0.54 }, cool],
        Math.min(maxDurationSec, 5400)
      );
      return {
        workout: buildNativeWorkout({
          id: `ai_lim_sprint_lead_${wTag}`,
          name: `高速巡航后末端开火 · ${reps}×(3m@90% + 15s冲刺)`,
          description: '提升高心率带冲状态下的最后 15 秒冲刺保留率。',
          category: 'sprint',
          tags: ['sprint', 'threshold'],
          blocks,
        }),
        stimulusTag: 'race_finish',
        purpose: '疲劳态末端开火：把冲刺峰值转化为实战终结力',
      };
    }
  }

  if (effArchetype === 'limiter_anaerobic') {
    if (qIdx === 0) {
      const reps = lv === 0 ? 5 : lv === 1 ? 7 : 8;
      const sec = lv >= 2 ? 60 : 45;
      const blocks = fitBlocks(
        [warm, ...makeRepeatPair(`lim_ana_${wTag}`, reps, sec, 1.35, 210, 0.52, 100), cool],
        Math.min(maxDurationSec, 5400)
      );
      return {
        workout: buildNativeWorkout({
          id: `ai_lim_anaerobic_${wTag}`,
          name: `W′ 无氧容量攻坚 · ${reps}×${sec}s @135%`,
          description: '针对 1 分钟短板直接刺激无氧糖酵解产能与高乳酸耐受。',
          category: 'anaerobic',
          tags: ['anaerobic'],
          blocks,
        }),
        stimulusTag: 'anaerobic_1m',
        purpose: '1m 无氧容量攻坚：扩大无氧储备 W′ 与清酸能力',
      };
    } else {
      const sets = lv === 0 ? 2 : 3;
      const blocks = fitBlocks(
        [warm, ...makeOverUnderSet(`lim_ana2_${wTag}`, sets, 6, 30, 1.25, 30, 0.56, 300, 100), cool],
        Math.min(maxDurationSec, 5400)
      );
      return {
        workout: buildNativeWorkout({
          id: `ai_lim_anaerobic_rep_${wTag}`,
          name: `重复拉扯清酸 30/30s · ${sets}×6 组 @125%`,
          description: '强化无氧爆发后快速有氧回血的能力。',
          category: 'anaerobic',
          tags: ['anaerobic', 'vo2max'],
          blocks,
        }),
        stimulusTag: 'microburst_30_15',
        purpose: '30/30s 重复拉扯：强化无氧—有氧快速切换',
      };
    }
  }

  if (effArchetype === 'limiter_vo2max') {
    if (qIdx === 0) {
      const reps = lv === 0 ? 4 : lv === 1 ? 5 : 5;
      const mins = lv === 0 ? 3 : lv === 1 ? 4 : 5;
      const pow = lv === 0 ? 1.10 : 1.14;
      const blocks = fitToDurationBudget(
        [warm, ...makeRepeatPair(`lim_vo2_${wTag}`, reps, mins * 60, pow, 240, 0.52, 95), cool],
        maxDurationSec
      );
      return {
        workout: buildNativeWorkout({
          id: `ai_lim_vo2_${wTag}`,
          name: `VO2max 天花板突破 · ${reps}×${mins}m @${Math.round(pow * 100)}%`,
          description: '针对 5 分钟最大摄氧短板设计的阶梯攻坚课，拉长 ≥90% VO2max 有效停留时间。',
          category: 'vo2max',
          tags: ['vo2max'],
          blocks,
        }),
        stimulusTag: 'vo2_classic',
        purpose: '经典 VO2max 攻坚：直接抬升 5m 最大摄氧上限',
      };
    } else {
      const sets = lv === 0 ? 2 : 3;
      const blocks = fitToDurationBudget(
        [warm, ...makeOverUnderSet(`lim_ronn_${wTag}`, sets, 10, 30, 1.18, 15, 0.55, 300, 96), cool],
        maxDurationSec
      );
      return {
        workout: buildNativeWorkout({
          id: `ai_lim_ronnestad_${wTag}`,
          name: `Rønnestad 30/15s 高摄氧累积 · ${sets}×10 组`,
          description: '用 30/15s 高效把心率推入最大摄氧区并降低外周肌肉烧灼感，和经典长间歇形成互补。',
          category: 'vo2max',
          tags: ['vo2max', 'interval'],
          blocks,
        }),
        stimulusTag: 'ronnestad_30_15',
        purpose: '30/15s 高摄氧微间歇：高效累积最大摄氧时长',
      };
    }
  }

  if (effArchetype === 'limiter_durability') {
    if (qIdx === 0) {
      const preMin = lv === 0 ? 25 : lv === 1 ? 35 : 40;
      const reps = 2;
      const segMin = lv === 0 ? 12 : 15;
      const blocks = fitToDurationBudget(
        [
          warm,
          { type: 'SteadyState', duration: preMin * 60, power: 0.70, cadence: 90 },
          ...makeRepeatPair(`lim_dur_${wTag}`, reps, segMin * 60, 0.85, 240, 0.58, 88),
          cool,
        ],
        maxDurationSec
      );
      return {
        workout: buildNativeWorkout({
          id: `ai_lim_durability_${wTag}`,
          name: `疲劳后程抗衰减甜区 · ${preMin}m Z2 + ${reps}×${segMin}m @85%`,
          description: '专治长距离后半程掉瓦与心率漂移：先建立有氧消耗底盘，再执行高效率末段甜区。',
          category: 'sweetspot',
          tags: ['sweetspot', 'endurance', 'durability'],
          blocks,
        }),
        stimulusTag: 'late_sweetspot',
        purpose: '疲劳后末段甜区：压低心率解耦、拉平后程衰减',
      };
    } else {
      const reps = 2;
      const mins = lv === 0 ? 18 : lv === 1 ? 22 : 26;
      const blocks = fitToDurationBudget(
        [warm, ...makeRepeatPair(`lim_dur2_${wTag}`, reps, mins * 60, 0.80, 240, 0.58, 90), cool],
        maxDurationSec
      );
      return {
        workout: buildNativeWorkout({
          id: `ai_lim_aerobic_eff_${wTag}`,
          name: `长时有氧效率巡航 · ${reps}×${mins}m @80%`,
          description: '提升脂肪氧化比例与线粒体密度，省下宝贵肌糖原应对后程发力。',
          category: 'tempo',
          tags: ['tempo', 'endurance'],
          blocks,
        }),
        stimulusTag: 'aerobic_tempo',
        purpose: '有氧效率巡航：提升糖脂混合供能与抗衰减',
      };
    }
  }

  // Default: limiter_threshold (FTP breakthrough ladder)
  if (qIdx === 0) {
    const reps = lv === 0 ? 3 : lv === 1 ? 3 : 2;
    const mins = lv === 0 ? 10 : lv === 1 ? 14 : 20;
    const pow = lv === 0 ? 0.90 : lv === 1 ? 0.94 : 0.97;
    const blocks = fitToDurationBudget(
      [warm, ...makeRepeatPair(`lim_ftp_${wTag}`, reps, mins * 60, pow, 300, 0.55, 90), cool],
      maxDurationSec
    );
    return {
      workout: buildNativeWorkout({
        id: `ai_lim_threshold_${wTag}`,
        name: `FTP 阈值阶梯突破 · ${reps}×${mins}m @${Math.round(pow * 100)}%`,
        description: '按周线性延展阈值 Time-in-Zone，直接推高 CP20–CP60 可持续功能阈值功率。',
        category: 'threshold',
        tags: ['threshold'],
        blocks,
      }),
      stimulusTag: 'threshold_blocks',
      purpose: 'FTP 阈值阶梯突破：稳步推高可持续阈值功率',
    };
  } else {
    const sets = lv === 0 ? 2 : 3;
    const blocks = fitToDurationBudget(
      [warm, ...makeOverUnderSet(`lim_ftp_ou_${wTag}`, sets, 3, 180, 0.90, 60, 1.04, 300, 90), cool],
      maxDurationSec
    );
    return {
      workout: buildNativeWorkout({
        id: `ai_lim_ou_${wTag}`,
        name: `乳酸穿梭 Over-Under · ${sets}×12m (90%/104%)`,
        description: '在略高于阈值处制造可控乳酸并在 90% 主动清除，显著拓宽 FTP 上升空间。',
        category: 'threshold',
        tags: ['threshold', 'sweetspot', 'over-under'],
        blocks,
      }),
      stimulusTag: 'over_under',
      purpose: 'Over-Under 乳酸穿梭：提升阈值上下抗疲劳能力',
    };
  }
}

/**
 * Compose a goal-differentiated weekend / anchor endurance workout.
 * Ensures Criterium riders NEVER get a 3h flat cruise, Climb riders get low-cadence mountain endurance,
 * Lake Endurance riders get low-decoupling aero cruise, and Back-to-Back Day 2 rides are physiologically smart.
 */
export function composeGoalSpecificWeekendWorkout(params: {
  profile: GoalProfile;
  phase: PlanPhase;
  weekIndex: number;
  totalWeeks: number;
  isDeloadWeek: boolean;
  targetDurationSec: number;
  raceName: string;
  isBackToBackDay2?: boolean;
  weekendHardRide?: boolean;
}): { workout: Workout; stimulusTag: string; purpose: string } {
  const {
    profile,
    phase,
    weekIndex,
    totalWeeks,
    isDeloadWeek,
    targetDurationSec,
    raceName,
    isBackToBackDay2 = false,
    weekendHardRide = false,
  } = params;

  const [minB, maxB] = profile.weekendDurationBoundsSec;
  const clampedSec = Math.max(minB, Math.min(maxB, Math.round(targetDurationSec / 600) * 600));
  const totalMin = Math.round(clampedSec / 60);
  const wTag = `w${weekIndex + 1}`;
  const warm: WorkoutBlock = { type: 'Warmup', duration: 600, powerLow: 0.48, powerHigh: 0.66, cadence: 88 };
  const cool: WorkoutBlock = { type: 'Cooldown', duration: 600, powerLow: 0.64, powerHigh: 0.46, cadence: 88 };
  const bodySec = Math.max(2400, clampedSec - 1200);
  const durLabel = clampedSec >= 3600 ? `${(clampedSec / 3600).toFixed(1)}h` : `${totalMin}m`;

  // Day 2 of a deliberate 2-day Back-to-Back Overload Block: controlled fatigued-state endurance
  if (isBackToBackDay2) {
    const mainZ2 = Math.max(1800, bodySec - 1200);
    const lateBlockSec = Math.min(1200, bodySec - mainZ2);
    const blocks: WorkoutBlock[] = [
      warm,
      { type: 'SteadyState', duration: mainZ2, power: 0.67, cadence: 88 },
      ...(lateBlockSec >= 600
        ? [{ type: 'SteadyState', duration: lateBlockSec, power: 0.76, cadence: 86 }]
        : []),
      cool,
    ];
    return {
      workout: buildNativeWorkout({
        id: `ai_b2b_day2_${wTag}`,
        name: `背靠背次日 · ${durLabel} 疲劳态稳态续航`,
        description: `承接前一日高强度消耗，在半疲劳态下以 67%–76% 稳住有氧节奏与每小时补碳，专练多日/长程抗衰减。`,
        category: 'endurance',
        tags: ['endurance', 'durability', 'back-to-back'],
        blocks,
      }),
      stimulusTag: 'back_to_back_endurance',
      purpose: '背靠背负荷块次日：疲劳态有氧续航与糖原效率训练（次日请安排完全恢复）',
    };
  }

  // 1. Criterium weekend ride: crisp 75-110m high-speed surge & sprint endurance
  if (profile.weekendStyle === 'crit_surges') {
    const sets = totalMin >= 95 ? 3 : 2;
    const baseAfter = Math.max(600, bodySec - sets * 420 - 600);
    const blocks: WorkoutBlock[] = [
      warm,
      { type: 'SteadyState', duration: Math.round(baseAfter * 0.55), power: 0.70, cadence: 92 },
      ...makeOverUnderSet(`wknd_crit_${wTag}`, sets, 5, 40, 1.18, 20, 0.58, 180, 100),
      { type: 'SteadyState', duration: Math.round(baseAfter * 0.45), power: 0.68, cadence: 92 },
      ...makeRepeatPair(`wknd_crit_fin_${wTag}`, 3, 15, 1.55, 105, 0.54, 110),
      cool,
    ];
    return {
      workout: buildNativeWorkout({
        id: `ai_wknd_crit_${wTag}`,
        name: `绕圈变速拉练 · {min} 集团拉扯+末段冲刺`,
        description: '契合绕圈赛高频拉扯特性：不盲目堆 3 小时慢骑，而是将有限周末时间投入 40/20s 加速与末端冲刺。',
        category: 'anaerobic',
        tags: ['anaerobic', 'criterium', 'sprint'],
        blocks,
      }),
      stimulusTag: weekendHardRide ? 'weekend_hard' : 'crit_weekend',
      purpose: '周末绕圈专项拉练：高速变速跟车与末段冲刺耐力',
    };
  }

  // 2. Sprint / Anaerobic limiter weekend ride: 75-110m Z2 + crisp neuromuscular kicks
  if (profile.weekendStyle === 'short_neuro_base') {
    const z2Main = Math.max(1800, bodySec - 720);
    const blocks: WorkoutBlock[] = [
      warm,
      { type: 'SteadyState', duration: z2Main, power: 0.68, cadence: 92 },
      ...makeRepeatPair(`wknd_neuro_${wTag}`, 4, 10, 1.55, 170, 0.54, 110),
      cool,
    ];
    return {
      workout: buildNativeWorkout({
        id: `ai_wknd_neuro_${wTag}`,
        name: `有氧底盘 + 末端神经冲刺 · {min}`,
        description: '保住有氧恢复能力同时避免超长慢骑拖慢快肌纤维神经募集，末段穿插 4×10s 高踏频爆发。',
        category: 'endurance',
        tags: ['endurance', 'sprint'],
        blocks,
      }),
      stimulusTag: 'long_endurance',
      purpose: '冲刺/无氧专项周末课：轻量有氧底座 + 末端神经唤醒',
    };
  }

  // 3. Alpine / Short Climb weekend ride: sustained low-cadence mountain climb blocks
  if (profile.weekendStyle === 'climb_endurance') {
    const lv = computeProgressionLevel({ weekIndex, totalWeeks, phase, isDeloadWeek, isGentleBaseline: profile.isGentleBaseline });
    const climbReps = clampedSec >= 10200 ? 3 : 2;
    const climbMin = lv === 0 ? 15 : lv === 1 ? 20 : 25;
    const climbPow = weekendHardRide || phase === 'Simulation' ? 0.84 : 0.78;
    const climbTotalSec = climbReps * (climbMin * 60 + 300);
    const z2Pad = Math.max(1200, bodySec - climbTotalSec);
    const z2First = Math.round((z2Pad * 0.6) / 60) * 60;
    const z2Last = Math.max(600, z2Pad - z2First);
    const blocks: WorkoutBlock[] = [
      warm,
      { type: 'SteadyState', duration: z2First, power: 0.67, cadence: 86 },
      ...makeRepeatPair(`wknd_clm_${wTag}`, climbReps, climbMin * 60, climbPow, 300, 0.58, 70, 88),
      { type: 'SteadyState', duration: z2Last, power: 0.65, cadence: 86 },
      cool,
    ];
    return {
      workout: buildNativeWorkout({
        id: `ai_wknd_climb_${wTag}`,
        name: `长坡爬升耐力 · ${durLabel} 含 ${climbReps}×${climbMin}m 低踏频坡段`,
        description: `面向「${raceName}」定制周末爬坡主课：${climbReps} 段 ${climbMin}m @${Math.round(climbPow * 100)}% (70rpm) 坐姿爬坡嵌入长有氧，兼练爬坡续航与每小时补碳。`,
        category: weekendHardRide ? 'tempo' : 'endurance',
        tags: ['endurance', 'climbing', 'tempo'],
        blocks,
      }),
      stimulusTag: weekendHardRide ? 'weekend_hard' : 'long_endurance',
      purpose: `周末长坡爬升耐力：模拟连续爬升节奏、低踏频续航与定时补碳`,
    };
  }

  // 4. Gran Fondo / Durability weekend ride: long Z2 + late fatigued sweetspot/tempo anti-fade
  if (profile.weekendStyle === 'fondo_antifade') {
    const lateReps = 2;
    const lateMin = phase === 'Simulation' ? 18 : 14;
    const latePow = weekendHardRide || phase === 'Simulation' ? 0.84 : 0.79;
    const lateTotal = lateReps * (lateMin * 60 + 240);
    const preZ2 = Math.max(2400, bodySec - lateTotal);
    const blocks: WorkoutBlock[] = [
      warm,
      { type: 'SteadyState', duration: preZ2, power: 0.68, cadence: 88 },
      ...makeRepeatPair(`wknd_gf_${wTag}`, lateReps, lateMin * 60, latePow, 240, 0.58, 86),
      cool,
    ];
    return {
      workout: buildNativeWorkout({
        id: `ai_wknd_fondo_${wTag}`,
        name: `长距抗衰减耐力 · ${durLabel} Z2 + 后程 ${lateReps}×${lateMin}m`,
        description: `前 ${Math.round(preZ2 / 60)}m 稳住有氧 Z2 并每小时补碳 60–90g，在真实疲劳态下完成末段 ${lateReps}×${lateMin}m @${Math.round(latePow * 100)}% 抗衰减输出。`,
        category: 'endurance',
        tags: ['endurance', 'durability', 'tempo'],
        blocks,
      }),
      stimulusTag: weekendHardRide ? 'weekend_hard' : 'long_endurance',
      purpose: '长距离后程抗衰减：压低心率漂移并演练后半程发力',
    };
  }

  // 5. Lake Endurance aero cruise OR standard Z2 base
  const isAero = profile.weekendStyle === 'aero_cruise';
  const lateTempoSec = phase === 'Simulation' || weekendHardRide ? 1800 : isAero ? 1200 : 0;
  const steadyZ2Sec = Math.max(2400, bodySec - lateTempoSec);
  const blocks: WorkoutBlock[] = [
    warm,
    { type: 'SteadyState', duration: steadyZ2Sec, power: 0.68, cadence: 90 },
    ...(lateTempoSec > 0
      ? [{ type: 'SteadyState', duration: lateTempoSec, power: isAero ? 0.80 : 0.78, cadence: 90 }]
      : []),
    cool,
  ];
  return {
    workout: buildNativeWorkout({
      id: `ai_wknd_${isAero ? 'aero' : 'z2'}_${wTag}`,
      name: isAero
        ? `环湖低漂移有氧巡航 · ${durLabel} 稳态 Z2${lateTempoSec > 0 ? '+末段节奏' : ''}`
        : `稳态有氧基础长骑 · ${durLabel} Z2 巡航`,
      description: isAero
        ? '专注长时间平路气动抓握与极低心率漂移（Decoupling <5%），同步测试每小时 60–90g 碳水补给。'
        : '稳态 Z2 有氧打底，提升线粒体密度与脂肪供能效率，不过度透支双腿。',
      category: 'endurance',
      tags: ['endurance', 'durability'],
      blocks,
    }),
    stimulusTag: weekendHardRide ? 'weekend_hard' : 'long_endurance',
    purpose: isAero ? '环湖低漂移有氧巡航与胃肠补碳演练' : '稳态有氧长骑打底与抗衰减建设',
  };
}
