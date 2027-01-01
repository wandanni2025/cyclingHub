/**
 * Silent Specialist Plugin Registry & Standardized Global Memory Write-Back Helpers.
 * Architectural invariant: Plugins own ZERO private memory. Every insight/state produced by
 * nutrition, strength, ride-review, or flex-schedule flows back into `st.coachBrain` via `CoachMemoryOp[]`.
 */
import type {
  ActivityRecord,
  CoachMemoryOp,
  CustomFuelProduct,
  DailyNutritionDashboard,
  MealLogEntry,
  MicronutrientKey,
  MicronutrientLogEntry,
  StrengthActivityRecord,
} from '../../../src/types.ts';
import { sanitizeFuelPantry } from '../../../src/utils/multiGelPlanner.ts';
import { formatFuelPantryBriefLine } from '../tools/fuelPantryTools.ts';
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
        eyebrowZh: '惦记昨天的恢复 · 力量训练跟进',
        eyebrowEn: 'Checking on your legs after lifting',
        questionZh: `昨天刚练完「${latest.name}」(${latest.durationMin}m)，今早起来大腿松快点没？看今天恢复情况决定正常上强度还是换高踏频轻松骑。`,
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

export const MICRONUTRIENT_CATALOG: Record<
  MicronutrientKey,
  { labelZh: string; labelEn: string; defaultAmountZh: string; defaultAmountEn: string; defaultTiming: MicronutrientLogEntry['timing'] }
> = {
  sodium: { labelZh: '钠/电解质', labelEn: 'Sodium / Electrolytes', defaultAmountZh: '500mg', defaultAmountEn: '500mg', defaultTiming: 'on_bike' },
  iron: { labelZh: '铁', labelEn: 'Iron', defaultAmountZh: '1份', defaultAmountEn: '1 dose', defaultTiming: 'morning' },
  magnesium: { labelZh: '镁', labelEn: 'Magnesium', defaultAmountZh: '200mg', defaultAmountEn: '200mg', defaultTiming: 'evening' },
  vitamin_d: { labelZh: '维D/钙', labelEn: 'Vit D / Ca', defaultAmountZh: '2000IU', defaultAmountEn: '2000IU', defaultTiming: 'morning' },
  creatine: { labelZh: '肌酸', labelEn: 'Creatine', defaultAmountZh: '5g', defaultAmountEn: '5g', defaultTiming: 'morning' },
  caffeine: { labelZh: '咖啡因', labelEn: 'Caffeine', defaultAmountZh: '100mg', defaultAmountEn: '100mg', defaultTiming: 'pre_ride' },
};

const MICRO_INTAKE_VERB_RE =
  /(?:吃了|喝了|服了|补了|嗑了|冲了|吞了|摄入|打卡|刚吃|刚喝|睡前吃|练前喝|骑中补|加了|带了|took|had|drank|supplemented|logged)/i;
const MICRO_PURE_Q_RE =
  /^(?:今天|晚上|平时|减脂期|骑车)?\s*(?:要|需要|适合|能|可以|怎么|要不要|该不该).*(?:吃|喝|补|服).*(?:肌酸|镁|铁|维\s*d|钠|盐丸|电解质|咖啡因)|^(?:should i|do i need|how much|can i take)/i;

const MICRO_PATTERNS: Array<{
  key: MicronutrientKey;
  re: RegExp;
  exactUnitRe: RegExp;
  amountRe: RegExp;
}> = [
  {
    key: 'sodium',
    re: /盐丸|电解质|补钠|淡盐水|宝矿力|钠\s*\d+|electrolyte|salt\s*tab|sodium/i,
    exactUnitRe: /(\d{3,4}\s*mg)/i,
    amountRe: /(\d+(?:\.\d+)?\s*(?:粒|颗|袋|包|瓶|勺|tabs?|packs?))/i,
  },
  {
    key: 'iron',
    re: /补铁|铁剂|铁片|螯合铁|血红素铁|铁蛋白|铁\s*(?:\d+|[一二两三四五半])\s*(?:粒|颗|片|支|mg)|iron\s*(?:tab|pill|supp|bisglycinate)?/i,
    exactUnitRe: /(\d{1,3}\s*mg)/i,
    amountRe: /((?:\d+|[一二两三四五半])\s*(?:粒|颗|片|支|caps?|tabs?))/i,
  },
  {
    key: 'magnesium',
    re: /甘氨酸镁|柠檬酸镁|补镁|镁片|镁胶囊|镁\s*(?:\d+|[一二两三四五半])\s*(?:粒|颗|片|mg)?|magnesium/i,
    exactUnitRe: /(\d{2,4}\s*mg)/i,
    amountRe: /((?:\d+|[一二两三四五半])\s*(?:粒|颗|片|caps?|tabs?))/i,
  },
  {
    key: 'vitamin_d',
    re: /维\s*d\s*3?|维生素\s*d\s*3?|vd\s*3?|钙片|补钙|(?:^|[\s,，、+＋吃补服喝])d3(?=$|[\s\d一二两三四五半粒颗片,，、+＋])|vit(?:amin)?\s*d\s*3?|calcium/i,
    exactUnitRe: /(\d{3,5}\s*iu|\d{2,4}\s*(?:mg|mcg|ug))/i,
    amountRe: /((?:\d+|[一二两三四五半])\s*(?:粒|颗|片))/i,
  },
  {
    key: 'creatine',
    re: /肌酸|creatine/i,
    exactUnitRe: /(\d(?:\.\d)?\s*g)/i,
    amountRe: /((?:\d+|[一二两三四五半])\s*(?:勺|克|scoop))/i,
  },
  {
    key: 'caffeine',
    re: /咖啡因|咖啡因胶|氮泵|浓缩咖啡|黑咖啡|caffeine/i,
    exactUnitRe: /(\d{2,3}\s*mg)/i,
    amountRe: /(\d+\s*(?:条|粒|杯|shot))/i,
  },
];

export function detectAndParseMicronutrientLog(params: {
  message: string;
  todayYmd: string;
  localHour?: number;
  isEveningRider?: boolean;
  locale?: 'zh' | 'en';
}): {
  date: string;
  entries: MicronutrientLogEntry[];
  warningHint: string | null;
  memoryOps: CoachMemoryOp[];
} | null {
  const msg = String(params.message || '').trim();
  if (!msg || msg.length > 260) return null;
  // Pure reminder setup / cancel requests (e.g. "每天提醒我吃肌酸", "不用提醒我吃肌酸了") must NOT auto-log intake today!
  const isReminderRequest =
    /(?:每天|每日|定时|记得|帮我|请)?提醒我|(?:别|不要|不用|取消)(?:再)?提醒|remind me to|stop reminding/i.test(
      msg
    );
  const hasExplicitPastIntake =
    /(?:刚|刚才|刚刚|已经|今天|刚才|昨晚|昨天)(?:吃了|喝了|补了|服了|吞了|冲了|泡了)|just took|already took/i.test(
      msg
    );
  if (isReminderRequest && !hasExplicitPastIntake) return null;
  if (MICRO_PURE_Q_RE.test(msg) && !MICRO_INTAKE_VERB_RE.test(msg)) return null;
  if (!MICRO_INTAKE_VERB_RE.test(msg)) return null;

  const isEn = params.locale === 'en';
  const date =
    /昨天|昨晚|yesterday/i.test(msg)
      ? addDaysYmd(params.todayYmd, -1)
      : params.todayYmd.slice(0, 10);

  const nowIso = new Date().toISOString();
  const hour = typeof params.localHour === 'number' ? params.localHour : 12;
  const inferredTiming: MicronutrientLogEntry['timing'] =
    /睡前|晚上|晚餐|晚课后|bedtime|evening|night/i.test(msg) || hour >= 20
      ? 'evening'
      : /骑中|台上|台子|壶里|水壶|on[- ]?bike|during/i.test(msg)
        ? 'on_bike'
        : /骑前|练前|赛前|pre[- ]?ride/i.test(msg)
          ? 'pre_ride'
          : 'morning';

  const normalizeCnAmt = (raw: string): string =>
    raw
      .replace(/\s+/g, '')
      .replace(/^一/, '1')
      .replace(/^[二两]/, '2')
      .replace(/^三/, '3')
      .replace(/^四/, '4')
      .replace(/^五/, '5');

  const entries: MicronutrientLogEntry[] = [];
  for (const spec of MICRO_PATTERNS) {
    // Do not auto-log generic coffee in meal sentences as a standalone caffeine supplement unless user says 咖啡因/氮泵 or explicit supplement phrasing
    if (spec.key === 'caffeine' && !/咖啡因|氮泵|caffeine/i.test(msg)) continue;
    const matchObj = spec.re.exec(msg);
    if (!matchObj) continue;
    const cat = MICRONUTRIENT_CATALOG[spec.key];
    // Search AFTER the matched keyword first so earlier items (e.g. "鱼油2粒 铁1粒 d3一粒") never steal another item's count!
    const startIdx = matchObj.index;
    const afterStr = msg.slice(startIdx, Math.min(msg.length, startIdx + matchObj[0].length + 14));
    const beforeStr = msg.slice(Math.max(0, startIdx - 10), startIdx + matchObj[0].length);
    const exactUnitM = afterStr.match(spec.exactUnitRe) || beforeStr.match(spec.exactUnitRe);
    const amtM = exactUnitM || afterStr.match(spec.amountRe) || beforeStr.match(spec.amountRe);
    const amountText = amtM
      ? normalizeCnAmt(amtM[1])
      : isEn
        ? cat.defaultAmountEn
        : cat.defaultAmountZh;
    entries.push({
      id: `micro_${spec.key}_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      date,
      key: spec.key,
      label: isEn ? cat.labelEn : cat.labelZh,
      amountText,
      timing: inferredTiming || cat.defaultTiming,
      source: 'chat',
      createdAt: nowIso,
    });
  }

  if (entries.length === 0) return null;

  let warningHint: string | null = null;
  const hasIron = entries.some((e) => e.key === 'iron');
  const hasCaff = entries.some((e) => e.key === 'caffeine') || /咖啡|美式|拿铁|浓茶|coffee|tea/i.test(msg);
  if (hasIron && hasCaff) {
    warningHint = isEn
      ? 'Tip: separate iron from coffee/tea by 1–2h (tannins block absorption) and pair with Vit C.'
      : '提醒：铁剂请与咖啡/浓茶错开 1–2 小时（单宁酸阻碍吸收），配维 C 吸收更好。';
  } else if (
    entries.some((e) => e.key === 'caffeine') &&
    (hour >= 15 || inferredTiming === 'evening' || params.isEveningRider)
  ) {
    warningHint = isEn
      ? 'Late caffeine alert: intake after 15:00 can blunt deep sleep & next-day HRV.'
      : '晚间咖啡因提醒：15:00 后摄入咖啡因易拖慢深睡并压低明早 HRV。';
  }

  const memoryOps = buildMicronutrientPluginMemoryOps({ entries, date });
  return { date, entries, warningHint, memoryOps };
}

export function buildMicronutrientPluginMemoryOps(params: {
  entries: MicronutrientLogEntry[];
  date: string;
}): CoachMemoryOp[] {
  const ops: CoachMemoryOp[] = [];
  for (const e of params.entries) {
    if (e.key === 'creatine') {
      ops.push({
        op: 'upsert_fact',
        key: 'diet.creatine_user',
        category: 'diet_micronutrient',
        summaryZh: '正在服用肌酸（减脂期体重微涨 0.8–1.5kg 属肌细胞储水正常现象，不误判减脂失败）',
        summaryEn: 'Takes creatine (0.8–1.5kg scale bump is normal intracellular water, not fat gain)',
        confidence: 'confirmed',
        sourcePlugin: 'plugin:nutrition',
      });
    }
    if (e.key === 'iron') {
      ops.push({
        op: 'append_episode',
        date: params.date,
        tag: 'nutrition',
        summary: `[micronutrient] 已补充铁剂 (${e.amountText})`,
        sourcePlugin: 'plugin:nutrition',
      });
    }
  }
  return ops;
}

export type SubjectiveLegFeel = 'fresh' | 'normal' | 'heavy';

/**
 * Plugin: Subjective Feel / RPE Check-in -> writes 1-tap post-ride leg feel directly
 * into the Global Coach Brain (`st.coachBrain`), flags same-watts-heavy fatigue,
 * and returns an instant zero-cost coach echo.
 */
export function buildSubjectiveFeelPluginMemoryOps(params: {
  activity: ActivityRecord;
  subjectiveFeel?: SubjectiveLegFeel | null;
  rpe?: number | null;
  existingRpe?: number | null;
  todayYmd: string;
}): {
  feelNum: number | null;
  rpeNum: number | null;
  ops: CoachMemoryOp[];
  coachingEchoZh: string;
  coachingEchoEn: string;
} {
  const { activity, todayYmd } = params;
  const effectiveFeel: SubjectiveLegFeel | null = params.subjectiveFeel ?? null;
  const feelNum: number | null =
    effectiveFeel === 'fresh'
      ? 1
      : effectiveFeel === 'heavy'
        ? 5
        : effectiveFeel === 'normal'
          ? 3
          : null;

  // Strictly preserve any explicit or existing RPE; only fall back to default 4/6/8 when NO rpe exists yet.
  let rpeNum: number | null = null;
  if (typeof params.rpe === 'number' && Number.isFinite(params.rpe)) {
    rpeNum = Math.max(1, Math.min(10, Math.round(params.rpe)));
  } else if (typeof params.existingRpe === 'number' && Number.isFinite(params.existingRpe)) {
    rpeNum = Math.max(1, Math.min(10, Math.round(params.existingRpe)));
  } else if (effectiveFeel) {
    rpeNum = effectiveFeel === 'fresh' ? 4 : effectiveFeel === 'heavy' ? 8 : 6;
  }

  const labelZh = effectiveFeel === 'fresh' ? '轻松' : effectiveFeel === 'heavy' ? '偏累' : '刚好';
  const npPart = activity.npWatts > 0 ? ` · NP ${Math.round(activity.npWatts)}W · IF ${activity.intensityFactor.toFixed(2)}` : '';
  const rpePart = rpeNum !== null ? `RPE ${rpeNum}` : '';
  const episodeSummary = effectiveFeel
    ? `[feel] 「${activity.name}」骑后体感${labelZh}（${[rpePart, npPart.replace(/^ · /, '')].filter(Boolean).join(' · ')}）`
    : `[feel] 「${activity.name}」骑后记录 ${rpePart}${npPart}`;

  const ops: CoachMemoryOp[] = [
    {
      op: 'append_episode',
      date: activity.date || todayYmd,
      tag: 'ride',
      summary: episodeSummary,
      sourcePlugin: 'plugin:subjective-feel',
      episodeKey: `feel:${activity.id}`,
      activityId: activity.id,
    },
  ];

  if (!effectiveFeel) {
    return {
      feelNum,
      rpeNum,
      ops,
      coachingEchoZh: rpeNum !== null ? `已记下这场 RPE ${rpeNum}。` : '已更新记录。',
      coachingEchoEn: rpeNum !== null ? `Saved RPE ${rpeNum} for this ride.` : 'Check-in updated.',
    };
  }

  const diffDays = Math.round(
    (Date.parse(`${todayYmd.slice(0, 10)}T00:00:00Z`) - Date.parse(`${(activity.date || todayYmd).slice(0, 10)}T00:00:00Z`)) /
      86_400_000
  );
  const isRecentRide = diffDays >= -1 && diffDays <= 2;
  const isAerobicHeavy =
    effectiveFeel === 'heavy' && !activity.countsAsQuality && activity.intensityFactor < 0.78;

  let coachingEchoZh = `已记下这场体感刚好（RPE ${rpeNum}），后续会结合你的功率与体感变化帮你调整训练强度。`;
  let coachingEchoEn = `Got it — solid feel (RPE ${rpeNum}) saved to help calibrate your upcoming workouts.`;

  if (effectiveFeel === 'heavy') {
    if (isRecentRide) {
      ops.push({
        op: 'set_active_state',
        stateKey: 'subjective_heavy_legs',
        labelZh: isAerobicHeavy
          ? `低强度骑行体感偏累（${activity.date.slice(5)} ${activity.name} · RPE ${rpeNum}）：先补足碳水早点休息，48 小时内暂缓高强度`
          : `上场骑行体感偏累（${activity.date.slice(5)} RPE ${rpeNum}）：次日优先安排轻松恢复或休息`,
        labelEn: isAerobicHeavy
          ? `Heavy legs on an aerobic ride (${activity.date.slice(5)} RPE ${rpeNum}) — prioritize sleep, carbs & easy spin`
          : `Heavy post-ride leg feel (${activity.date.slice(5)} RPE ${rpeNum}) — keep tomorrow easy`,
        severity: isAerobicHeavy ? 'adjust' : 'info',
        expiresAtDate: addDaysYmd(todayYmd, isAerobicHeavy ? 2 : 1),
        sourcePlugin: 'plugin:subjective-feel',
      });
      ops.push({
        op: 'set_followup_hook',
        followUp: {
          targetDate: addDaysYmd(todayYmd, 1),
          priority: isAerobicHeavy ? 8 : 7,
          eyebrowZh: '昨日骑完偏累 · 今日恢复跟进',
          eyebrowEn: 'Heavy legs check-in',
          questionZh: isAerobicHeavy
            ? `昨天那场「${activity.name}」平时不算累的功率踩着却比较吃力，今早起来缓过来点没？看今天状态决定今晚正常练还是再轻松恢复一天。`
            : `昨天「${activity.name}」骑完觉得偏累（RPE ${rpeNum}），今早缓过来没？`,
          questionEn: isAerobicHeavy
            ? `Your legs felt heavy at aerobic watts on "${activity.name}" yesterday. Feeling fresher this morning, or should we keep today easy?`
            : `Legs felt heavy (RPE ${rpeNum}) after "${activity.name}" yesterday — how are they feeling today?`,
          chipsZh: ['松快多了，今天正常练', '还是有点累，换轻松恢复', '今天先休一天'],
          chipsEn: ['Much fresher — train normally', 'Still heavy — easy spin', 'Taking a rest day'],
          sourcePlugin: 'plugin:subjective-feel',
        },
      });
    }
    coachingEchoZh = isAerobicHeavy
      ? `已记下！平时不算累的功率踩着却觉得吃力（RPE ${rpeNum}），多半是没休息透或碳水没吃够，明天优先安排轻松恢复并早睡补碳。`
      : `已记下这场体感偏累（RPE ${rpeNum}），明天优先安排恢复、不再叠加高强度。`;
    coachingEchoEn = isAerobicHeavy
      ? `Saved — heavy legs on an aerobic ride (RPE ${rpeNum}) often mean hidden fatigue or low glycogen. Tomorrow will favor easy recovery & carbs.`
      : `Saved — heavy legs (RPE ${rpeNum}) noted so tomorrow prioritizes recovery.`;
  } else if (effectiveFeel === 'fresh') {
    if (isRecentRide) {
      ops.push({ op: 'clear_active_state', stateKey: 'subjective_heavy_legs' });
    }
    coachingEchoZh = `已记下！状态轻松（RPE ${rpeNum}）说明这场运动量吸收得很好，接下来可以按计划推进下一节重点课。`;
    coachingEchoEn = `Saved — fresh legs (RPE ${rpeNum}) show strong recovery, ready for your next key workout.`;
  }

  return { feelNum, rpeNum, ops, coachingEchoZh, coachingEchoEn };
}

export {
  NUTRITION_WORKOUT_FUELING_PLUGIN_ID,
  computeFuelingPlanCacheKey,
  extractFuelingDietaryConstraints,
  parseAndValidateLlmFuelingJson,
  resetFuelingPlanMemoryCache,
  resolveWorkoutFuelingPlan,
  type ResolveWorkoutFuelingParams,
  type WorkoutFuelingDietaryConstraints,
} from './workoutFuelingPlugin.ts';

/**
 * Registered silent specialist plugins integrated with the global `st.coachBrain` bus.
 * Architectural invariant: Plugins own ZERO private memory.
 */
export const COACH_PLUGIN_REGISTRY = [
  { id: 'plugin:nutrition', domain: 'nutrition', mode: 'read-write-global-brain' },
  {
    id: 'plugin:nutrition-workout-fueling',
    domain: 'nutrition',
    mode: 'read-global-brain-dietary-constraints',
  },
  { id: 'plugin:fuel-pantry', domain: 'nutrition', mode: 'read-write-global-brain' },
  { id: 'plugin:ride-review', domain: 'ride', mode: 'read-write-global-brain' },
  { id: 'plugin:strength', domain: 'strength', mode: 'read-write-global-brain' },
  { id: 'plugin:subjective-feel', domain: 'recovery', mode: 'read-write-global-brain' },
] as const;

/**
 * Plugin: Gel / Fuel Pantry -> persists the rider's exact on-bike fueling inventory
 * into the ONE Global Coach Brain (`diet.fuel_pantry`) so every AI surface and tool call
 * knows their exact gels, drink mixes, carb grams, sodium, and caffeine specs.
 */
export function buildFuelPantryPluginMemoryOps(pantry: CustomFuelProduct[]): CoachMemoryOp[] {
  const clean = sanitizeFuelPantry(pantry);
  const activeCount = clean.filter((p) => p.inStock).length;
  return [
    {
      op: 'upsert_fact',
      key: 'diet.fuel_pantry',
      category: 'diet_micronutrient',
      summaryZh: formatFuelPantryBriefLine(clean, 'zh'),
      summaryEn: formatFuelPantryBriefLine(clean, 'en'),
      structuredValue: {
        activeCount,
        totalCount: clean.length,
        items: clean,
      },
      confidence: 'confirmed',
      sourcePlugin: 'plugin:fuel-pantry',
    },
  ];
}
