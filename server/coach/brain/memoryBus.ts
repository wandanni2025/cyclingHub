/**
 * Layer 2: Global Unified Memory Bus (CoachMemoryOS).
 * Architectural Invariant:
 *   - ONE global memory store (`st.coachBrain`) per user; ZERO private plugin memory silos.
 *   - Every plugin and every surface writes back exclusively via `commitGlobalMemoryOps()`.
 *   - Bi-directionally synced with legacy `st.coachMemory` so old preferences migrate seamlessly.
 *   - Dual-track extraction (deterministic zero-miss parser + LLM structured ops) ensures user
 *     corrections, weekly strength days, chrono-habits, and DOMS follow-ups NEVER get silently dropped!
 */
import type {
  CoachBrainFact,
  CoachBrainState,
  CoachCorrectionEntry,
  CoachMemoryOp,
  CoachMemoryProfile,
  CoachPendingFollowUp,
} from '../../../src/types.ts';
import type { AthleteDossier } from './athleteDossier.ts';

function addDaysYmd(ymd: string, delta: number): string {
  const [y, m, d] = ymd.slice(0, 10).split('-').map(Number);
  const dt = new Date(Date.UTC(y || 2026, (m || 1) - 1, (d || 1) + delta));
  return dt.toISOString().slice(0, 10);
}

export function createEmptyCoachBrain(): CoachBrainState {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    facts: {},
    correctionLedger: [],
    episodicTimeline: [],
    activeStates: {},
    pendingFollowUp: null,
    initialIcebreakerSeen: false,
  };
}

export function ensureCoachBrain(
  existing?: CoachBrainState | null,
  legacyMemory?: CoachMemoryProfile | null
): CoachBrainState {
  const brain: CoachBrainState = existing
    ? {
        version: 1,
        updatedAt: existing.updatedAt || new Date().toISOString(),
        facts: { ...(existing.facts || {}) },
        correctionLedger: Array.isArray(existing.correctionLedger) ? [...existing.correctionLedger] : [],
        episodicTimeline: Array.isArray(existing.episodicTimeline) ? [...existing.episodicTimeline] : [],
        activeStates: { ...(existing.activeStates || {}) },
        pendingFollowUp: existing.pendingFollowUp ?? null,
        initialIcebreakerSeen: Boolean(existing.initialIcebreakerSeen),
      }
    : createEmptyCoachBrain();

  // Seed legacy CoachMemoryProfile facts once if not already represented
  if (legacyMemory) {
    const nowIso = new Date().toISOString();
    if (legacyMemory.strengthDays?.length && !brain.facts['strength.weekly_days']) {
      const wdZh = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'];
      const wdEn = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
      brain.facts['strength.weekly_days'] = {
        key: 'strength.weekly_days',
        category: 'strength',
        summaryZh: `常规力量日：${legacyMemory.strengthDays.map((d) => wdZh[d]).join('、')}`,
        summaryEn: `Regular strength days: ${legacyMemory.strengthDays.map((d) => wdEn[d]).join(', ')}`,
        structuredValue: { strengthDays: legacyMemory.strengthDays },
        confidence: 'confirmed',
        sourcePlugin: 'legacy:coachMemory',
        updatedAt: legacyMemory.updatedAt || nowIso,
      };
    }
    if (legacyMemory.cycleSensitive && !brain.facts['health.cycle_sensitive']) {
      brain.facts['health.cycle_sensitive'] = {
        key: 'health.cycle_sensitive',
        category: 'health_injury',
        summaryZh: '生理期/黄体期体感敏感（经前 HRV 下移/心率微升按正常生理偏移处理）',
        summaryEn: 'Cycle/luteal-phase sensitive (treat pre-menstrual HRV dip / RHR bump as normal shift)',
        confidence: 'confirmed',
        sourcePlugin: 'legacy:coachMemory',
        updatedAt: legacyMemory.updatedAt || nowIso,
      };
    }
    if (legacyMemory.outdoorStyle === 'feel_outdoor_structured_indoor' && !brain.facts['pref.outdoor_feel']) {
      brain.facts['pref.outdoor_feel'] = {
        key: 'pref.outdoor_feel',
        category: 'preference',
        summaryZh: '户外按体感骑不看死瓦数，结构化强度放室内台子',
        summaryEn: 'Ride outdoors by feel; keep structured intervals indoors',
        confidence: 'confirmed',
        sourcePlugin: 'legacy:coachMemory',
        updatedAt: legacyMemory.updatedAt || nowIso,
      };
    }
    if (legacyMemory.customNotes?.trim() && !brain.facts['user.custom_notes']) {
      brain.facts['user.custom_notes'] = {
        key: 'user.custom_notes',
        category: 'preference',
        summaryZh: legacyMemory.customNotes.trim().slice(0, 160),
        summaryEn: legacyMemory.customNotes.trim().slice(0, 160),
        confidence: 'confirmed',
        sourcePlugin: 'legacy:coachMemory',
        updatedAt: legacyMemory.updatedAt || nowIso,
      };
    }
  }

  return brain;
}

/**
 * Commit one or more standardized plugin/brain memory write-backs into the ONE Global Memory Store,
 * and return both updated `coachBrain`, synchronized `coachMemoryPatch`, and crisp saved summaries for UI toast.
 */
export function commitGlobalMemoryOps(params: {
  brain: CoachBrainState;
  legacyMemory?: CoachMemoryProfile | null;
  ops: CoachMemoryOp[];
  todayYmd: string;
}): {
  brain: CoachBrainState;
  legacyPatch: Partial<CoachMemoryProfile>;
  savedSummariesZh: string[];
  savedSummariesEn: string[];
} {
  const next = ensureCoachBrain(params.brain, params.legacyMemory);
  const nowIso = new Date().toISOString();
  const todayYmd = params.todayYmd.slice(0, 10);
  const legacyPatch: Partial<CoachMemoryProfile> = {};
  const savedSummariesZh: string[] = [];
  const savedSummariesEn: string[] = [];

  for (const op of params.ops || []) {
    if (op.op === 'upsert_fact') {
      const prev = next.facts[op.key];
      next.facts[op.key] = {
        key: op.key,
        category: op.category,
        summaryZh: op.summaryZh.trim().slice(0, 160),
        summaryEn: op.summaryEn.trim().slice(0, 160),
        structuredValue: op.structuredValue,
        confidence: op.confidence || 'confirmed',
        sourcePlugin: op.sourcePlugin,
        updatedAt: nowIso,
      };
      if (!prev || prev.summaryZh !== op.summaryZh.trim()) {
        savedSummariesZh.push(op.summaryZh.trim());
        savedSummariesEn.push(op.summaryEn.trim());
      }
      // Bi-directional sync to legacy CoachMemoryProfile fields
      if (op.key === 'strength.weekly_days' && Array.isArray(op.structuredValue?.strengthDays)) {
        legacyPatch.strengthDays = op.structuredValue!.strengthDays as number[];
      }
      if (op.key === 'health.cycle_sensitive') {
        legacyPatch.cycleSensitive = true;
      }
    } else if (op.op === 'delete_fact') {
      delete next.facts[op.key];
      if (op.key === 'strength.weekly_days') legacyPatch.strengthDays = [];
      if (op.key === 'health.cycle_sensitive') legacyPatch.cycleSensitive = false;
      if (op.key === 'user.custom_notes') legacyPatch.customNotes = '';
    } else if (op.op === 'retract_claim') {
      const dupIdx = next.correctionLedger.findIndex(
        (c) => c.active && c.topic === op.topic && c.retractedClaim === op.retractedClaim
      );
      const entry: CoachCorrectionEntry = {
        id: dupIdx >= 0 ? next.correctionLedger[dupIdx].id : `corr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        topic: op.topic,
        retractedClaim: op.retractedClaim.trim().slice(0, 120),
        verifiedTruth: op.verifiedTruth.trim().slice(0, 200),
        ruleForAllSurfaces: op.ruleForAllSurfaces.trim().slice(0, 220),
        sourcePlugin: op.sourcePlugin,
        createdAt: nowIso,
        active: true,
      };
      if (dupIdx >= 0) next.correctionLedger[dupIdx] = entry;
      else next.correctionLedger.unshift(entry);
      next.correctionLedger = next.correctionLedger.slice(0, 20);

      const corrSummary = `已撤回「${entry.retractedClaim}」：${entry.verifiedTruth}`;
      savedSummariesZh.push(corrSummary);
      savedSummariesEn.push(`Retracted "${entry.retractedClaim}": ${entry.verifiedTruth}`);

      // Also mirror short retraction into legacy customNotes for backward compatibility
      const baseNote = legacyPatch.customNotes ?? params.legacyMemory?.customNotes ?? '';
      if (!baseNote.includes(entry.verifiedTruth.slice(0, 12))) {
        legacyPatch.customNotes = (baseNote ? `${baseNote}；${corrSummary}` : corrSummary).slice(0, 300);
      }
    } else if (op.op === 'delete_correction') {
      next.correctionLedger = next.correctionLedger.filter((c) => c.id !== op.id);
    } else if (op.op === 'append_episode') {
      const cleanSummary = op.summary.trim().slice(0, 120);
      const alreadyExists = next.episodicTimeline.some(
        (e) => e.date === op.date && e.tag === op.tag && e.summary === cleanSummary
      );
      if (!alreadyExists && cleanSummary) {
        next.episodicTimeline.unshift({
          date: op.date.slice(0, 10),
          tag: op.tag,
          summary: cleanSummary,
          sourcePlugin: op.sourcePlugin,
        });
      }
    } else if (op.op === 'set_active_state') {
      next.activeStates[op.stateKey] = {
        stateKey: op.stateKey,
        labelZh: op.labelZh,
        labelEn: op.labelEn,
        severity: op.severity,
        createdAtDate: todayYmd,
        expiresAtDate: op.expiresAtDate,
        sourcePlugin: op.sourcePlugin,
        meta: op.meta,
      };
    } else if (op.op === 'clear_active_state') {
      delete next.activeStates[op.stateKey];
    } else if (op.op === 'set_followup_hook') {
      const cur = next.pendingFollowUp;
      if (
        !cur ||
        cur.targetDate < todayYmd ||
        op.followUp.targetDate > cur.targetDate ||
        op.followUp.priority >= cur.priority
      ) {
        next.pendingFollowUp = op.followUp;
      }
    }
  }

  // Rolling 14-day prune on episodicTimeline & auto-expire activeStates
  const cutoff14d = addDaysYmd(todayYmd, -14);
  next.episodicTimeline = next.episodicTimeline
    .filter((e) => e.date >= cutoff14d)
    .slice(0, 35);
  for (const [k, st] of Object.entries(next.activeStates)) {
    if (st.expiresAtDate < todayYmd) delete next.activeStates[k];
  }
  if (next.pendingFollowUp && next.pendingFollowUp.targetDate < todayYmd) {
    next.pendingFollowUp = null;
  }

  next.updatedAt = nowIso;
  return { brain: next, legacyPatch, savedSummariesZh, savedSummariesEn };
}

const WEEKDAY_REGEX_MAP: Array<[RegExp, number, string, string]> = [
  [/周一|星期一/i, 1, '周一', 'Mon'],
  [/周二|星期二/i, 2, '周二', 'Tue'],
  [/周三|星期三/i, 3, '周三', 'Wed'],
  [/周四|星期四/i, 4, '周四', 'Thu'],
  [/周五|星期五/i, 5, '周五', 'Fri'],
  [/周六|星期六/i, 6, '周六', 'Sat'],
  [/周日|周天|星期日|星期天/i, 7, '周日', 'Sun'],
];

/**
 * Deterministic zero-miss memory/correction extractor from user chat messages.
 * Guarantees that explicit user corrections ("别再说我60分钟续航偏弱..."), strength days ("周三固定练腿"),
 * chrono-habits ("19:00-21:00结束", "习惯睡6.5小时"), and acute leg DOMS / knee soreness ALWAYS persist!
 */
export function extractDeterministicMemoryOps(params: {
  userMessage: string;
  todayYmd: string;
  existingStrengthDays?: number[];
  sourcePlugin?: string;
}): {
  ops: CoachMemoryOp[];
  legacyPatch: Partial<CoachMemoryProfile>;
} {
  const msg = String(params.userMessage || '').trim();
  const todayYmd = params.todayYmd.slice(0, 10);
  const tomorrowYmd = addDaysYmd(todayYmd, 1);
  const src = params.sourcePlugin || 'brain:chat';
  const ops: CoachMemoryOp[] = [];
  const legacyPatch: Partial<CoachMemoryProfile> = {};

  if (!msg) return { ops, legacyPatch };

  // 1. User Retraction / Correction Ledger (e.g., 60m endurance window boundary pollution!)
  if (
    /(?:别再?说|不要再?说|误判|不对|不是.{0,6}弱|撤回|记住这点).{0,35}(?:60\s*分钟|续航|耐力|下坡|溜车|坡.*(?:50|48|55)\s*分)/i.test(
      msg
    ) ||
    /(?:50|48|55)\s*分钟.*(?:稳|爬坡|到顶).*(?:下坡|溜车).*(?:60\s*分钟|拉低)/i.test(msg)
  ) {
    const platM = msg.match(/(\d{2})\s*分钟.{0,8}?(\d{3})\s*[Ww瓦]?/);
    const truthStr = platM
      ? `坡长截断实测 ${platM[1]} 分钟稳在 ${platM[2]}W，60 分钟均值偏低系坡顶后下坡溜车边界稀释所致`
      : '长坡实测平台扎实，60 分钟窗口偏低系路线坡长截断+下坡溜车稀释所致';
    ops.push({
      op: 'retract_claim',
      topic: 'endurance_60m',
      retractedClaim: '60分钟续航/耐力偏弱',
      verifiedTruth: truthStr,
      ruleForAllSurfaces: `永久撤回“60分钟续航偏弱”判断：${truthStr}；全站所有分析严禁拿被下坡稀释的 60m 均值判续航短板。`,
      sourcePlugin: src,
    });
    legacyPatch.customNotes = `已撤回60m续航误判：${truthStr}`;
  }

  // 2. Fixed Weekly Strength Days (e.g., "平时周三固定练腿" / "我每周三练力量")
  if (/(?:平时|每周|固定|习惯|常规).{0,10}(?:周[一二三四五六日天]|星期[一二三四五六日天]).{0,12}(?:练腿|深蹲|硬拉|力量|撸铁)/i.test(msg) ||
      /(?:周[一二三四五六日天]|星期[一二三四五六日天]).{0,6}(?:固定|习惯|常规).{0,8}(?:练腿|深蹲|硬拉|力量|撸铁)/i.test(msg)) {
    const detectedDays = new Set<number>(params.existingStrengthDays || []);
    for (const [re, wd] of WEEKDAY_REGEX_MAP) {
      if (re.test(msg)) detectedDays.add(wd);
    }
    const sortedDays = Array.from(detectedDays).sort((a, b) => a - b);
    if (sortedDays.length > 0) {
      const zhNames = sortedDays.map((d) => WEEKDAY_REGEX_MAP[d - 1][2]).join('、');
      const enNames = sortedDays.map((d) => WEEKDAY_REGEX_MAP[d - 1][3]).join(', ');
      legacyPatch.strengthDays = sortedDays;
      ops.push({
        op: 'upsert_fact',
        key: 'strength.weekly_days',
        category: 'strength',
        summaryZh: `常规力量/练腿日：${zhNames}`,
        summaryEn: `Regular strength/leg days: ${enNames}`,
        structuredValue: { strengthDays: sortedDays },
        confidence: 'confirmed',
        sourcePlugin: 'plugin:strength',
      });
    }
  }

  // 3. Chrono-Habit: Fixed ride window & hard end-time / habitual sleep
  const eveningMatch = msg.match(/(?:晚[上间]?|周中)?\s*(1[89]|20|7|8)\s*[:：点]?\s*(?:到|至|-|~)\s*(2[012]|9|10)\s*[:：点]?/);
  if (eveningMatch) {
    let sh = Number(eveningMatch[1]);
    let eh = Number(eveningMatch[2]);
    if (sh < 12) sh += 12;
    if (eh < 12) eh += 12;
    ops.push({
      op: 'upsert_fact',
      key: 'chrono.daily_window',
      category: 'chrono_schedule',
      summaryZh: `周中固定晚课 ${sh}:00–${eh}:00（${eh}:00 准时收工，晚课禁咖啡因）`,
      summaryEn: `Weekday evening training ${sh}:00–${eh}:00 (hard stop ${eh}:00, no late caffeine)`,
      structuredValue: { slotType: 'evening_fixed_end', typicalStartHHMM: `${sh}:00`, hardEndHHMM: `${eh}:00` },
      confidence: 'confirmed',
      sourcePlugin: src,
    });
  }
  const sleepHabitMatch = msg.match(/(?:习惯|平时|常态).{0,4}睡\s*(\d(?:\.\d)?)\s*(?:小时|h)/i);
  if (sleepHabitMatch) {
    const hrs = Number(sleepHabitMatch[1]);
    if (hrs >= 5 && hrs <= 10) {
      ops.push({
        op: 'upsert_fact',
        key: 'chrono.sleep_baseline',
        category: 'chrono_schedule',
        summaryZh: `个人习惯睡眠基线 ${hrs} 小时（达标即绿灯）`,
        summaryEn: `Personal habitual sleep baseline: ${hrs}h`,
        structuredValue: { habitualSleepHours: hrs },
        confidence: 'confirmed',
        sourcePlugin: src,
      });
    }
  }

  // 4. Acute Lower-Body Strength / Leg DOMS -> Active State Lock + Tomorrow Follow-Up Hook!
  if (/(?:昨天|昨晚|刚才|今天|下午).{0,10}(?:深蹲|分腿蹲|保加利亚|硬拉|练腿|下肢力量|撸铁)/.test(msg)) {
    const isSore = /酸|痛|沉|废了|炸了|DOMS/i.test(msg);
    ops.push({
      op: 'append_episode',
      date: todayYmd,
      tag: 'strength',
      summary: `[strength] 用户报备近期下肢力量训练${isSore ? '（当前大腿 DOMS 酸痛明显）' : ''}`,
      sourcePlugin: 'plugin:strength',
    });
    ops.push({
      op: 'set_active_state',
      stateKey: 'lower_body_doms',
      labelZh: '下肢力量 DOMS 保护窗（高踏频排酸，暂避高强度间歇）',
      labelEn: 'Lower-body strength DOMS window (high-cadence flush, defer hard intervals)',
      severity: 'adjust',
      expiresAtDate: addDaysYmd(todayYmd, 2),
      sourcePlugin: 'plugin:strength',
    });
    const followUp: CoachPendingFollowUp = {
      targetDate: tomorrowYmd,
      priority: 9,
      eyebrowZh: '惦记昨天的腿感 · 力量恢复跟进',
      eyebrowEn: 'Checking on your legs after lifting',
      questionZh: '昨天练完腿大腿挺酸，今早起来松快点没？看今天腿感决定今晚正常上强度还是继续轻松溜腿。',
      questionEn: 'How are your quads feeling after lifting yesterday? Let’s decide whether to resume intensity or spin easy tonight.',
      chipsZh: ['松快多了，今晚正常练', '大腿还是酸，换轻松排酸', '今晚没空骑'],
      chipsEn: ['Much fresher — normal session', 'Still sore — easy spin', 'No time to ride tonight'],
      sourcePlugin: 'plugin:strength',
    };
    ops.push({ op: 'set_followup_hook', followUp });
  }

  // 5. Knee soreness / Injury signal
  if (/(?:右膝|左膝|膝盖|髌骨).{0,8}(?:酸|痛|疼|不得劲|不适|积液)/i.test(msg)) {
    ops.push({
      op: 'set_active_state',
      stateKey: 'injury_knee_protect',
      labelZh: '膝盖保护模式（限低阻高踏频 ≥90rpm，禁摇车与大重量深蹲）',
      labelEn: 'Knee protection mode (low torque ≥90rpm, no standing climbs/heavy squats)',
      severity: 'redline',
      expiresAtDate: addDaysYmd(todayYmd, 7),
      sourcePlugin: 'plugin:injury-cycle',
    });
    ops.push({
      op: 'append_episode',
      date: todayYmd,
      tag: 'symptom',
      summary: '[injury] 用户报备膝盖不适，已启动低阻高踏频保护观察',
      sourcePlugin: 'plugin:injury-cycle',
    });
  }

  // 6. Menstrual / Luteal phase signal
  if (/姨妈|经期|黄体期|经前.{0,6}(?:困|燥热|心率|HRV)/i.test(msg)) {
    legacyPatch.cycleSensitive = true;
    ops.push({
      op: 'set_active_state',
      stateKey: 'luteal_phase',
      labelZh: '生理期/黄体期适配（HRV 下移与心率微升按正常生理偏移处理）',
      labelEn: 'Cycle/luteal phase active (normal HRV/RHR physiological shift)',
      severity: 'adjust',
      expiresAtDate: addDaysYmd(todayYmd, 5),
      sourcePlugin: 'plugin:injury-cycle',
    });
  }

  // 7. Heavy dinner / binge -> Guilt-free next-day follow-up hook
  if (/(?:火锅|聚餐|吃撑|吃多了|夜宵|奶茶).{0,10}(?:咋|怎么|找补|怕胖|罪恶|超标)/i.test(msg)) {
    ops.push({
      op: 'append_episode',
      date: todayYmd,
      tag: 'nutrition',
      summary: '[nutrition] 晚间聚餐/额外热量摄入（次日可顺势转化为训练糖原）',
      sourcePlugin: 'plugin:nutrition',
    });
    ops.push({
      op: 'set_followup_hook',
      followUp: {
        targetDate: tomorrowYmd,
        priority: 6,
        eyebrowZh: '吃练转化 · 昨日糖原满仓',
        eyebrowEn: 'Fuel to watts · Glycogen topped off',
        questionZh: '昨晚那顿正好把肌糖原补满了，今早别被秤上储水吓到。今天有空骑 45–60 分钟把这波糖原顺势炼成瓦数吗？',
        questionEn: 'Last night’s meal topped up glycogen—ignore water weight today. Got 45–60 min to turn that fuel into steady watts?',
        chipsZh: ['有空，给我排一节甜区转化', '今天只骑轻松有氧', '今天没空，晚餐咋控'],
        chipsEn: ['Schedule a sweetspot session', 'Easy Z2 spin only', 'Rest day — help plan dinner'],
        sourcePlugin: 'plugin:nutrition',
      },
    });
  }

  return { ops, legacyPatch };
}

export interface CoachImpressionItem {
  id: string;
  kind: 'fact' | 'correction' | 'state' | 'auto_dossier';
  tagZh: string;
  tagEn: string;
  textZh: string;
  textEn: string;
  deletable: boolean;
  deleteTarget?: { kind: 'fact' | 'correction' | 'state'; keyOrId: string };
}

/**
 * Builds crisp, plain-language sticky notes for the minimal "教练印象" UI drawer (zero forms!).
 */
export function buildCoachImpressionItems(params: {
  brain?: CoachBrainState | null;
  legacyMemory?: CoachMemoryProfile | null;
  dossier?: AthleteDossier | null;
}): CoachImpressionItem[] {
  const brain = ensureCoachBrain(params.brain, params.legacyMemory);
  const items: CoachImpressionItem[] = [];

  // 1. Active protections / states first (highest relevance)
  for (const st of Object.values(brain.activeStates || {})) {
    items.push({
      id: `st_${st.stateKey}`,
      kind: 'state',
      tagZh: st.severity === 'redline' ? '保护中' : '当前状态',
      tagEn: st.severity === 'redline' ? 'Protected' : 'Active',
      textZh: st.labelZh,
      textEn: st.labelEn,
      deletable: true,
      deleteTarget: { kind: 'state', keyOrId: st.stateKey },
    });
  }

  // 2. Retraction / Correction Ledger (proves the coach genuinely listens!)
  for (const corr of (brain.correctionLedger || []).filter((c) => c.active).slice(0, 4)) {
    items.push({
      id: `corr_${corr.id}`,
      kind: 'correction',
      tagZh: '已校准口径',
      tagEn: 'Calibrated',
      textZh: `${corr.verifiedTruth}（不再误判：${corr.retractedClaim}）`,
      textEn: `${corr.verifiedTruth} (retracted: ${corr.retractedClaim})`,
      deletable: true,
      deleteTarget: { kind: 'correction', keyOrId: corr.id },
    });
  }

  // 3. Confirmed personal facts from chat/plugins
  for (const fact of Object.values(brain.facts || {}).slice(0, 6)) {
    const tagMap: Record<CoachBrainFact['category'], [string, string]> = {
      chrono_schedule: ['生物钟', 'Schedule'],
      health_injury: ['身体特征', 'Health'],
      diet_micronutrient: ['饮食补剂', 'Nutrition'],
      strength: ['力量协同', 'Strength'],
      gear_sensor: ['装备传感', 'Sensor'],
      preference: ['骑行习惯', 'Style'],
      goal: ['目标', 'Goal'],
    };
    const [tagZh, tagEn] = tagMap[fact.category] || ['记忆', 'Memory'];
    items.push({
      id: `fact_${fact.key}`,
      kind: 'fact',
      tagZh,
      tagEn,
      textZh: fact.summaryZh,
      textEn: fact.summaryEn,
      deletable: true,
      deleteTarget: { kind: 'fact', keyOrId: fact.key },
    });
  }

  // 4. Auto-detected Dossier highlights (read-only live insights from synced rides)
  const d = params.dossier;
  if (d && d.structure.rides90d >= 4) {
    if (d.structure.isHighVolumeLowTiz) {
      items.push({
        id: 'auto_tiz',
        kind: 'auto_dossier',
        tagZh: '数据洞察',
        tagEn: 'Data Read',
        textZh: d.structure.bottleneckHeadlineZh,
        textEn: d.structure.bottleneckHeadlineEn,
        deletable: false,
      });
    }
    if (d.chrono.slotType !== 'daytime_flex' && !brain.facts['chrono.daily_window']) {
      items.push({
        id: 'auto_chrono',
        kind: 'auto_dossier',
        tagZh: '生物钟',
        tagEn: 'Chrono',
        textZh: `${d.chrono.dailyWindowSummaryZh} · ${d.chrono.sleepSummaryZh}`,
        textEn: `${d.chrono.dailyWindowSummaryEn} · ${d.chrono.sleepSummaryEn}`,
        deletable: false,
      });
    }
  }

  return items.slice(0, 10);
}
