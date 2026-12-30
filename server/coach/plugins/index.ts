/**
 * Silent Specialist Plugin Registry & Standardized Global Memory Write-Back Helpers.
 * Architectural invariant: Plugins own ZERO private memory. Every insight/state produced by
 * nutrition, strength, ride-review, or flex-schedule flows back into `st.coachBrain` via `CoachMemoryOp[]`.
 */
import type {
  ActivityRecord,
  CoachMemoryOp,
  DailyNutritionDashboard,
  MealLogEntry,
  StrengthActivityRecord,
} from '../../../src/types.ts';
import type { AthleteDossier } from '../brain/athleteDossier.ts';
import {
  analyzeRideBiomechanics,
  scanNutritionAndMicronutrientSignals,
} from '../brain/diagnostics.ts';

function addDaysYmd(ymd: string, delta: number): string {
  const [y, m, d] = ymd.slice(0, 10).split('-').map(Number);
  const dt = new Date(Date.UTC(y || 2026, (m || 1) - 1, (d || 1) + delta));
  return dt.toISOString().slice(0, 10);
}

/**
 * Plugin: Nutrition -> scans multi-day meal logs & emits global memory write-backs
 * (e.g. 10-day zero-red-meat iron watch, post-big-ride glycogen depletion episode).
 */
export function buildNutritionPluginMemoryOps(params: {
  todayYmd: string;
  weightKg: number;
  gender?: 'M' | 'F';
  activities: ActivityRecord[];
  nutritionLogs?: Record<string, MealLogEntry[]>;
  todayDashboard?: DailyNutritionDashboard | null;
  dossier: AthleteDossier;
}): CoachMemoryOp[] {
  const ops: CoachMemoryOp[] = [];
  const signals = scanNutritionAndMicronutrientSignals(params);

  if (signals.ironDeficiencyWatch) {
    ops.push({
      op: 'upsert_fact',
      key: 'diet.zero_red_meat_iron_watch',
      category: 'diet_micronutrient',
      summaryZh: '近期减脂三餐偏清一色鸡胸/蛋奶、几乎无红肉，叠加同瓦心率偏高，需重点留意补铁/铁蛋白',
      summaryEn: 'Recent lean-cut meals lack red meat alongside elevated HR-at-watts — monitor iron/ferritin',
      confidence: 'inferred',
      sourcePlugin: 'plugin:nutrition',
    });
    ops.push({
      op: 'set_active_state',
      stateKey: 'micronutrient_iron_watch',
      labelZh: '隐性缺铁观察（建议每周补 2–3 次瘦牛肉/鸭血/猪肝，错开咖啡浓茶）',
      labelEn: 'Iron/ferritin watch (add 2-3x/wk lean beef/liver, separate from coffee/tea)',
      severity: 'adjust',
      expiresAtDate: addDaysYmd(params.todayYmd, 7),
      sourcePlugin: 'plugin:nutrition',
    });
  }
  if (signals.glycogenDepletionLikely && signals.glycogenEvidenceZh) {
    ops.push({
      op: 'append_episode',
      date: params.todayYmd,
      tag: 'nutrition',
      summary: `[nutrition] ${signals.glycogenEvidenceZh.slice(0, 100)}`,
      sourcePlugin: 'plugin:nutrition',
    });
  }
  return ops;
}

/**
 * Plugin: Ride Review -> checks biomechanics (cadence collapse & L/R knee unloading)
 * and emits global memory write-backs + next-day knee check-in hook.
 */
export function buildRideReviewPluginMemoryOps(params: {
  activity: ActivityRecord;
  todayYmd: string;
  dossier: AthleteDossier;
}): CoachMemoryOp[] {
  const ops: CoachMemoryOp[] = [];
  const bio = analyzeRideBiomechanics({
    activity: params.activity,
    dossier: params.dossier,
  });
  if (bio.lrAlertKind && bio.lrBalancePct !== null) {
    ops.push({
      op: 'append_episode',
      date: params.activity.date,
      tag: 'ride',
      summary: `[ride-review] 骑行「${params.activity.name}」L/R 平衡 ${bio.lrBalancePct}%（${
        bio.lrAlertKind === 'unloading' ? '右腿明显卸载' : '代偿超载预警'
      }）`,
      sourcePlugin: 'plugin:ride-review',
    });
    ops.push({
      op: 'set_active_state',
      stateKey: 'injury_knee_protect',
      labelZh: `左右平衡异常保护（L/R ${bio.lrBalancePct}% · 建议 ≥90rpm 低阻观察）`,
      labelEn: `L/R imbalance guard (${bio.lrBalancePct}% — spin ≥90rpm low torque)`,
      severity: 'redline',
      expiresAtDate: addDaysYmd(params.todayYmd, 4),
      sourcePlugin: 'plugin:ride-review',
    });
    ops.push({
      op: 'set_followup_hook',
      followUp: {
        targetDate: addDaysYmd(params.todayYmd, 1),
        priority: 10,
        eyebrowZh: '左右平衡预警 · 护膝跟进',
        eyebrowEn: 'L/R Balance Alert · Knee Check',
        questionZh: `昨天那场右腿左右平衡掉到了 ${bio.lrBalancePct}%（平时约 50%），今早起床下楼膝盖或大腿有没有任何不适？`,
        questionEn: `Your L/R balance shifted to ${bio.lrBalancePct}% yesterday (norm ~50%). Any knee or quad discomfort walking downstairs today?`,
        chipsZh: ['膝盖没感，正常练', '确实有点微酸，先保护两天', '昨天传感器歪了没事'],
        chipsEn: ['Knee feels fine', 'Slightly sore — protect 2 days', 'Sensor glitch, all good'],
        sourcePlugin: 'plugin:ride-review',
      },
    });
  }
  return ops;
}

/**
 * Plugin: Strength -> turns synced ICU/Strava/manual/chat strength sessions into global DOMS awareness.
 */
export function buildStrengthSyncPluginMemoryOps(params: {
  strengthActivities: StrengthActivityRecord[];
  todayYmd: string;
}): CoachMemoryOp[] {
  const ops: CoachMemoryOp[] = [];
  const latest = params.strengthActivities?.[0];
  if (!latest) return ops;
  const diffDays = Math.round(
    (Date.parse(`${params.todayYmd}T00:00:00Z`) - Date.parse(`${latest.date}T00:00:00Z`)) / 86_400_000
  );
  if (latest.focus === 'upper_core') {
    if (diffDays >= 0 && diffDays <= 1) {
      ops.push({
        op: 'append_episode',
        date: latest.date,
        tag: 'strength',
        summary: `[strength] 完成核心/上肢力量「${latest.name}」(${latest.durationMin}m，不影响下肢骑行)`,
        sourcePlugin: 'plugin:strength',
      });
    }
    return ops;
  }
  if (diffDays >= 0 && diffDays <= 1) {
    ops.push({
      op: 'append_episode',
      date: latest.date,
      tag: 'strength',
      summary: `[strength] 完成下肢/全身力量课「${latest.name}」(${latest.durationMin}m${latest.feel === 'sore' ? ' · 腿酸' : ''})`,
      sourcePlugin: 'plugin:strength',
    });
    ops.push({
      op: 'set_active_state',
      stateKey: 'lower_body_doms',
      labelZh: `近期下肢力量 DOMS 保护（${latest.date.slice(5)} ${latest.name}）`,
      labelEn: `Recent lower-body strength DOMS window (${latest.date.slice(5)})`,
      severity: 'adjust',
      expiresAtDate: addDaysYmd(latest.date, 2),
      sourcePlugin: 'plugin:strength',
    });
    ops.push({
      op: 'set_followup_hook',
      followUp: {
        targetDate: addDaysYmd(latest.date, 1),
        priority: 9,
        eyebrowZh: '惦记昨天的腿感 · 力量恢复跟进',
        eyebrowEn: 'Checking on your legs after lifting',
        questionZh: `昨天刚练完「${latest.name}」(${latest.durationMin}m)，今早起来大腿松快点没？看腿感决定今天正常上强度还是换高踏频轻松溜腿。`,
        questionEn: `How are your legs feeling after yesterday’s "${latest.name}" (${latest.durationMin}m)? Let’s decide whether to train normally or spin easy today.`,
        chipsZh: ['腿还行，今天正常练', '大腿有点酸，换轻松排酸', '今天没空骑'],
        chipsEn: ['Legs feel fine — train normally', 'A bit sore — easy spin', 'No time to ride today'],
        sourcePlugin: 'plugin:strength',
      },
    });
  }
  return ops;
}

const STRENGTH_ACTION_PAST_RE =
  /(?:刚[刚才是]?|今天|今日|上午|中午|下午|晚上|昨晚|昨天|前天|刚刚|刚才|去健身房|在健身房|在家).{0,16}(?:练了|做了|撸了|蹲了|举了|拉了|练完|做完|打卡|加练了)|(?:练了|做了|练完|做完|撸了|打卡).{0,12}(?:深蹲|分腿蹲|保加利亚|硬拉|练腿|下肢力量|力量训练|核心|平板|上肢|撸铁|臀推|腿举|哑铃|杠铃|壶铃)|(?:did|finished|logged|completed|just did)\s+(?:\d+\s*(?:m|min|mins|minutes|h|hr)\s+)?(?:of\s+)?(?:squats?|deadlifts?|legs?|strength|lifting|weights?|core|gym)/i;

const STRENGTH_PURE_QUESTION_RE =
  /^(?:今天|明天|这周|本周|下周)?\s*(?:能|可以|适合|要不要|怎么|放哪天|建议|帮我).*(?:练腿|力量|深蹲|分腿蹲|硬拉|核心|撸铁)|^(?:can i|should i|when should|how to).*(?:lift|squat|strength|leg)/i;

const LOWER_BODY_RE = /深蹲|分腿蹲|保加利亚|硬拉|练腿|臀推|腿举|箭步蹲|下肢|腿部|squat|deadlift|lunge|leg\s*day|lower\s*body/i;
const UPPER_CORE_RE = /核心|腹肌|平板|侧桥|死虫|上肢|俯卧撑|引体|卧推|划船|肩|背|手臂|core|plank|upper\s*body|pull[- ]?up|push[- ]?up/i;
const FULL_BODY_RE = /全身|综合|壶铃|循环|crossfit|full\s*body|kettlebell/i;

export function detectAndParseStrengthLog(params: {
  message: string;
  todayYmd: string;
  weightKg: number;
  locale?: 'zh' | 'en';
}): {
  record: StrengthActivityRecord;
  bonusKcal: number;
  bonusProteinG: number;
} | null {
  const msg = String(params.message || '').trim();
  if (!msg || msg.length > 260) return null;
  if (STRENGTH_PURE_QUESTION_RE.test(msg) && !/(?:刚|昨天|昨晚|前天|上午|下午|中午).{0,8}(?:练了|做了|练完|撸了)/.test(msg)) {
    return null;
  }
  const hasStrengthWord =
    LOWER_BODY_RE.test(msg) ||
    UPPER_CORE_RE.test(msg) ||
    FULL_BODY_RE.test(msg) ||
    /力量|撸铁|健身房|杠铃|哑铃|strength|lifting|weights|gym/i.test(msg);
  if (!hasStrengthWord || !STRENGTH_ACTION_PAST_RE.test(msg)) return null;

  const isEn = params.locale === 'en';
  const date =
    /前天|2 days ago/i.test(msg)
      ? addDaysYmd(params.todayYmd, -2)
      : /昨天|昨晚|yesterday/i.test(msg)
        ? addDaysYmd(params.todayYmd, -1)
        : params.todayYmd.slice(0, 10);

  let focus: StrengthActivityRecord['focus'] = 'full_body';
  if (LOWER_BODY_RE.test(msg) && !UPPER_CORE_RE.test(msg)) {
    focus = 'lower_body';
  } else if (LOWER_BODY_RE.test(msg) && UPPER_CORE_RE.test(msg)) {
    focus = 'full_body';
  } else if (UPPER_CORE_RE.test(msg) && !FULL_BODY_RE.test(msg)) {
    focus = 'upper_core';
  } else if (/练腿|下肢/.test(msg)) {
    focus = 'lower_body';
  }

  let durationMin = focus === 'upper_core' ? 25 : focus === 'lower_body' ? 35 : 40;
  const minM = msg.match(/(\d{2,3})\s*(?:分钟|分\b|m\b|min)/i);
  const hrM = msg.match(/(\d(?:\.\d)?)\s*(?:个?小时|h\b|hr)/i);
  if (minM) {
    durationMin = Math.max(10, Math.min(120, Math.round(Number(minM[1]))));
  } else if (hrM) {
    durationMin = Math.max(15, Math.min(120, Math.round(Number(hrM[1]) * 60)));
  } else if (/半小时|half\s*hour/i.test(msg)) {
    durationMin = 30;
  }

  const rpeM = msg.match(/rpe\s*[:：]?\s*(\d(?:\.\d)?)/i);
  const rpe = rpeM ? Math.max(1, Math.min(10, Number(rpeM[1]))) : null;

  const feel: StrengthActivityRecord['feel'] = /酸|痛|废|炸|力竭|很重|sore|exhaust|heavy/i.test(msg)
    ? 'sore'
    : /轻松|激活|热身|轻度|easy|light|activation/i.test(msg)
      ? 'easy'
      : 'normal';

  const moves: string[] = [];
  if (/深蹲|squat/i.test(msg)) moves.push(isEn ? 'Squats' : '深蹲');
  if (/保加利亚|分腿蹲|lunge/i.test(msg)) moves.push(isEn ? 'Split Squats' : '分腿蹲');
  if (/硬拉|deadlift/i.test(msg)) moves.push(isEn ? 'Deadlifts' : '硬拉');
  if (/核心|平板|腹|core|plank/i.test(msg)) moves.push(isEn ? 'Core' : '核心');
  if (/上肢|俯卧撑|引体|卧推|划船|upper/i.test(msg)) moves.push(isEn ? 'Upper' : '上肢');

  const baseName =
    focus === 'lower_body'
      ? isEn
        ? 'Lower-Body Strength'
        : '下肢力量'
      : focus === 'upper_core'
        ? isEn
          ? 'Core & Upper Strength'
          : '核心/上肢力量'
        : isEn
          ? 'Full-Body Strength'
          : '全身力量';
  const name = moves.length > 0 ? `${baseName} · ${moves.slice(0, 2).join('/')}` : baseName;

  const safeW = Math.max(40, Math.min(120, params.weightKg || 65));
  const bonusKcal = focus === 'upper_core' ? 100 : 200;
  const bonusProteinG = focus === 'upper_core' ? Math.round(safeW * 0.1) : Math.round(safeW * 0.2);

  return {
    record: {
      id: `chat_str_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      date,
      durationMin,
      name,
      focus,
      rpe,
      feel,
      source: 'chat',
    },
    bonusKcal,
    bonusProteinG,
  };
}
