/**
 * LLM-first structured action sanitizers & translators for Daily AI Coach and AI Meal Parsing.
 *
 * Design principle:
 * - Natural-language intent & entity judgment (micronutrient intake, saving combos/custom foods,
 *   setting/canceling supplement reminders, dietary avoidances, strength sessions) is decided by
 *   the live LLM inside its structured JSON output — never limited to hardcoded regex enumerations.
 * - Deterministic TypeScript code strictly validates enums, numeric bounds, and string lengths,
 *   then translates validated LLM actions into domain records and Global Coach Brain memory ops.
 * - Regex detectors remain strictly as offline / `!live` fallbacks.
 */
import type {
  CoachMemoryOp,
  CustomFoodItem,
  CustomFoodLinkedMicro,
  MicronutrientKey,
  MicronutrientLogEntry,
  StrengthActivityRecord,
} from '../../src/types.ts';
import {
  MICRONUTRIENT_CATALOG,
  buildMicronutrientPluginMemoryOps,
} from './plugins/index.ts';

export const VALID_MICRO_KEYS = new Set<MicronutrientKey>([
  'sodium',
  'iron',
  'magnesium',
  'vitamin_d',
  'creatine',
  'caffeine',
]);

const VALID_MICRO_TIMINGS = new Set<MicronutrientLogEntry['timing']>([
  'morning',
  'pre_ride',
  'on_bike',
  'evening',
  'any',
]);

const VALID_REMINDER_TIMINGS = new Set<'any' | 'morning' | 'evening' | 'post_ride'>([
  'any',
  'morning',
  'evening',
  'post_ride',
]);

const VALID_STRENGTH_FOCUS = new Set<StrengthActivityRecord['focus']>([
  'lower_body',
  'full_body',
  'upper_core',
]);

const VALID_STRENGTH_FEEL = new Set<'easy' | 'normal' | 'sore'>([
  'easy',
  'normal',
  'sore',
]);

export interface LlmMicronutrientLog {
  key: MicronutrientKey;
  amountText: string;
  day: 'today' | 'yesterday';
  timing?: MicronutrientLogEntry['timing'];
}

export interface LlmSaveCustomFood {
  name: string;
  unit: string;
  kcal?: number;
  carbG?: number;
  proteinG?: number;
  fatG?: number;
  linkedMicronutrients: CustomFoodLinkedMicro[];
}

export interface LlmReminderOp {
  action: 'set' | 'cancel';
  key: MicronutrientKey;
  timing: 'any' | 'morning' | 'evening' | 'post_ride';
}

export interface LlmStrengthLog {
  focus: StrengthActivityRecord['focus'];
  durationMin: number;
  name: string;
  feel: 'easy' | 'normal' | 'sore';
  rpe: number;
  /** 'today', 'yesterday', or an exact recent YYYY-MM-DD date within the past 14 days. */
  day: string;
}

function shiftYmd(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.slice(0, 10).split('-').map(Number);
  const dt = new Date(Date.UTC(y || 2026, (m || 1) - 1, (d || 1) + deltaDays));
  return dt.toISOString().slice(0, 10);
}

function normalizeMicroKey(raw: unknown): MicronutrientKey | null {
  const k = String(raw || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (VALID_MICRO_KEYS.has(k as MicronutrientKey)) return k as MicronutrientKey;
  // Tolerate minor alias spelling from LLM (e.g. vit_d, vitamin_d3, vd, electrolyte)
  if (k === 'vit_d' || k === 'vitamin_d3' || k === 'vd' || k === 'vd3' || k === 'calcium') {
    return 'vitamin_d';
  }
  if (k === 'electrolyte' || k === 'electrolytes' || k === 'salt') return 'sodium';
  if (k === 'mg') return 'magnesium';
  if (k === 'fe') return 'iron';
  return null;
}

export function sanitizeLlmLinkedMicronutrients(raw: unknown): CustomFoodLinkedMicro[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<MicronutrientKey>();
  const out: CustomFoodLinkedMicro[] = [];
  for (const item of raw.slice(0, 6)) {
    const key =
      typeof item === 'string'
        ? normalizeMicroKey(item)
        : normalizeMicroKey((item as any)?.key);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const amt =
      typeof item === 'object' && item !== null
        ? String((item as any).amountText || (item as any).amount || '').trim().slice(0, 16)
        : '';
    out.push(amt ? { key, amountText: amt } : { key });
  }
  return out;
}

export function sanitizeLlmMicronutrientLogs(
  raw: unknown,
  locale: 'zh' | 'en' = 'zh'
): LlmMicronutrientLog[] {
  if (!Array.isArray(raw)) return [];
  const isEn = locale === 'en';
  const seen = new Set<MicronutrientKey>();
  const out: LlmMicronutrientLog[] = [];
  for (const item of raw.slice(0, 6)) {
    if (!item || typeof item !== 'object') continue;
    const key = normalizeMicroKey((item as any).key);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const cat = MICRONUTRIENT_CATALOG[key];
    const rawAmt = String((item as any).amountText || (item as any).amount || '')
      .trim()
      .slice(0, 16);
    const amountText = rawAmt || (isEn ? cat.defaultAmountEn : cat.defaultAmountZh);
    const day: 'today' | 'yesterday' =
      String((item as any).day || '').toLowerCase() === 'yesterday' ? 'yesterday' : 'today';
    const rawTiming = String((item as any).timing || '').trim().toLowerCase();
    const timing = VALID_MICRO_TIMINGS.has(rawTiming as MicronutrientLogEntry['timing'])
      ? (rawTiming as MicronutrientLogEntry['timing'])
      : undefined;
    out.push({ key, amountText, day, ...(timing ? { timing } : {}) });
  }
  return out;
}

export function sanitizeLlmSaveCustomFood(
  raw: unknown,
  locale: 'zh' | 'en' = 'zh'
): LlmSaveCustomFood | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const isEn = locale === 'en';
  const name = String(obj.name || '').trim().slice(0, 28);
  const unit = String(obj.unit || (isEn ? 'set' : '份')).trim().slice(0, 12) || (isEn ? 'set' : '份');
  const linkedMicronutrients = sanitizeLlmLinkedMicronutrients(obj.linkedMicronutrients);

  const parseOptNum = (v: unknown, max: number, round1 = false): number | undefined => {
    if (v === null || v === undefined || v === '') return undefined;
    const n = Number(v);
    if (!Number.isFinite(n)) return undefined;
    const clamped = Math.max(0, Math.min(max, n));
    return round1 ? Math.round(clamped * 10) / 10 : Math.round(clamped);
  };

  const kcal = parseOptNum(obj.kcal, 4000, false);
  const carbG = parseOptNum(obj.carbG, 500, true);
  const proteinG = parseOptNum(obj.proteinG, 300, true);
  const fatG = parseOptNum(obj.fatG, 250, true);

  // Must carry at least a name, a macro estimate, or linked micronutrients
  if (!name && linkedMicronutrients.length === 0 && kcal === undefined) return null;

  return {
    name,
    unit,
    ...(kcal !== undefined ? { kcal } : {}),
    ...(carbG !== undefined ? { carbG } : {}),
    ...(proteinG !== undefined ? { proteinG } : {}),
    ...(fatG !== undefined ? { fatG } : {}),
    linkedMicronutrients,
  };
}

export function sanitizeLlmReminderOps(raw: unknown): LlmReminderOp[] {
  if (!Array.isArray(raw)) return [];
  const byKey = new Map<MicronutrientKey, LlmReminderOp>();
  for (const item of raw.slice(0, 6)) {
    if (!item || typeof item !== 'object') continue;
    const key = normalizeMicroKey((item as any).key);
    if (!key) continue;
    const rawAction = String((item as any).action || '').trim().toLowerCase();
    const action: 'set' | 'cancel' | null =
      rawAction === 'set' || rawAction === 'enable' || rawAction === 'add'
        ? 'set'
        : rawAction === 'cancel' || rawAction === 'delete' || rawAction === 'remove' || rawAction === 'disable'
          ? 'cancel'
          : null;
    if (!action) continue;
    const rawTiming = String((item as any).timing || 'any').trim().toLowerCase();
    const timing: LlmReminderOp['timing'] = VALID_REMINDER_TIMINGS.has(rawTiming as any)
      ? (rawTiming as LlmReminderOp['timing'])
      : 'any';
    byKey.set(key, { action, key, timing });
  }
  return Array.from(byKey.values());
}

export function sanitizeLlmDietaryAvoidances(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw.slice(0, 6)) {
    if (typeof item !== 'string') continue;
    const clean = item
      .trim()
      .replace(/^(?:我不吃|不吃|不爱吃|忌口|避开|过敏|avoid|no)\s*/i, '')
      .replace(/[。！!，,；;]+$/g, '')
      .trim();
    if (!clean || clean.length > 14) continue;
    const norm = clean.toLowerCase();
    if (seen.has(norm)) continue;
    seen.add(norm);
    out.push(clean);
    if (out.length >= 4) break;
  }
  return out;
}

export function sanitizeLlmStrengthLog(
  raw: unknown,
  locale: 'zh' | 'en' = 'zh'
): LlmStrengthLog | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const isEn = locale === 'en';
  const rawFocus = String(obj.focus || 'lower_body').trim().toLowerCase();
  const focus: StrengthActivityRecord['focus'] = VALID_STRENGTH_FOCUS.has(rawFocus as any)
    ? (rawFocus as StrengthActivityRecord['focus'])
    : 'lower_body';
  const defaultMin = focus === 'upper_core' ? 25 : 35;
  const rawMin = Number(obj.durationMin);
  const durationMin = Number.isFinite(rawMin)
    ? Math.max(10, Math.min(120, Math.round(rawMin)))
    : defaultMin;
  const rawFeel = String(obj.feel || 'normal').trim().toLowerCase();
  const feel: 'easy' | 'normal' | 'sore' = VALID_STRENGTH_FEEL.has(rawFeel as any)
    ? (rawFeel as 'easy' | 'normal' | 'sore')
    : 'normal';
  const defaultRpe = feel === 'sore' ? 8.5 : feel === 'easy' ? 6 : 7.5;
  const rawRpe = Number(obj.rpe);
  const rpe = Number.isFinite(rawRpe)
    ? Math.max(1, Math.min(10, Math.round(rawRpe * 2) / 2))
    : defaultRpe;
  const defaultName =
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
  const name = String(obj.name || defaultName).trim().slice(0, 48) || defaultName;
  const rawDay = String(obj.day || '').trim();
  const rawDayLower = rawDay.toLowerCase();
  const day =
    rawDayLower === 'yesterday'
      ? 'yesterday'
      : /^\d{4}-\d{2}-\d{2}$/.test(rawDay.slice(0, 10))
        ? rawDay.slice(0, 10)
        : 'today';

  return { focus, durationMin, name, feel, rpe, day };
}

export function buildMicronutrientEntriesFromLlmLogs(params: {
  logs: LlmMicronutrientLog[];
  todayYmd: string;
  localHour?: number;
  message?: string;
  isEveningRider?: boolean;
  locale?: 'zh' | 'en';
  source?: 'chat' | 'tap';
}): {
  date: string;
  entries: MicronutrientLogEntry[];
  warningHint: string | null;
  memoryOps: CoachMemoryOp[];
} | null {
  if (!params.logs || params.logs.length === 0) return null;
  const isEn = params.locale === 'en';
  const source = params.source || 'chat';
  const nowIso = new Date().toISOString();
  const hour = typeof params.localHour === 'number' ? params.localHour : 12;
  const baseDate = params.logs.some((l) => l.day === 'yesterday')
    ? shiftYmd(params.todayYmd, -1)
    : params.todayYmd.slice(0, 10);

  const entries: MicronutrientLogEntry[] = params.logs.map((l) => {
    const cat = MICRONUTRIENT_CATALOG[l.key];
    const date = l.day === 'yesterday' ? shiftYmd(params.todayYmd, -1) : params.todayYmd.slice(0, 10);
    return {
      id: `micro_${l.key}_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      date,
      key: l.key,
      label: isEn ? cat.labelEn : cat.labelZh,
      amountText: l.amountText || (isEn ? cat.defaultAmountEn : cat.defaultAmountZh),
      timing: l.timing || (hour >= 20 ? 'evening' : cat.defaultTiming),
      source,
      createdAt: nowIso,
    };
  });

  // Safety checks stay deterministic on top of the LLM's structured entries
  const msg = String(params.message || '');
  let warningHint: string | null = null;
  const hasIron = entries.some((e) => e.key === 'iron');
  const hasCaff =
    entries.some((e) => e.key === 'caffeine') || /咖啡|美式|拿铁|浓茶|coffee|tea/i.test(msg);
  if (hasIron && hasCaff) {
    warningHint = isEn
      ? 'Tip: separate iron from coffee/tea by 1–2h (tannins block absorption) and pair with Vit C.'
      : '提醒：铁剂请与咖啡/浓茶错开 1–2 小时（单宁酸阻碍吸收），配维 C 吸收更好。';
  } else if (
    entries.some((e) => e.key === 'caffeine') &&
    (hour >= 15 || entries.some((e) => e.key === 'caffeine' && e.timing === 'evening') || params.isEveningRider)
  ) {
    warningHint = isEn
      ? 'Late caffeine alert: intake after 15:00 can blunt deep sleep & next-day HRV.'
      : '晚间咖啡因提醒：15:00 后摄入咖啡因易拖慢深睡并压低明早 HRV。';
  }

  const memoryOps = buildMicronutrientPluginMemoryOps({ entries, date: baseDate });
  return { date: baseDate, entries, warningHint, memoryOps };
}

const CANONICAL_AVOID_OVERLAP: Array<{ key: string; re: RegExp }> = [
  { key: 'diet.intolerance_lactose', re: /乳糖|牛奶|纯奶|奶制品|dairy|milk|lactose/i },
  { key: 'diet.intolerance_nuts', re: /坚果|花生|核桃|杏仁|nut|peanut/i },
  { key: 'diet.intolerance_seafood', re: /海鲜|鱼虾|虾蟹|贝类|水产|seafood|shellfish/i },
  { key: 'diet.intolerance_gluten', re: /麸质|小麦|gluten/i },
  { key: 'diet.pref_no_pork', re: /猪肉|pork/i },
  { key: 'diet.pref_no_red_meat', re: /牛肉|牛羊肉|红肉|beef|red meat/i },
  { key: 'diet.pref_no_seafood', re: /海鲜|鱼虾|鱼|虾|seafood|fish/i },
  { key: 'diet.pref_no_offal', re: /内脏|猪肝|鸭血|肝|offal|liver/i },
  { key: 'diet.pref_no_spicy', re: /辣|辣椒|spicy/i },
];

export function buildMemoryOpsFromLlmActions(params: {
  reminderOps: LlmReminderOp[];
  dietaryAvoidances: string[];
  existingOps?: CoachMemoryOp[];
  sourcePlugin?: string;
}): CoachMemoryOp[] {
  const src = params.sourcePlugin || 'brain:daily-chat';
  const ops: CoachMemoryOp[] = [];

  for (const r of params.reminderOps) {
    const factKey = `diet.reminder_${r.key}`;
    if (r.action === 'cancel') {
      ops.push({ op: 'delete_fact', key: factKey });
    } else {
      const cat = MICRONUTRIENT_CATALOG[r.key];
      const timingZh =
        r.timing === 'evening'
          ? '睡前'
          : r.timing === 'morning'
            ? '晨间'
            : r.timing === 'post_ride'
              ? '练后'
              : '每日';
      const timingEn =
        r.timing === 'evening'
          ? 'Evening'
          : r.timing === 'morning'
            ? 'Morning'
            : r.timing === 'post_ride'
              ? 'Post-ride'
              : 'Daily';
      ops.push({
        op: 'upsert_fact',
        key: factKey,
        category: 'diet_micronutrient',
        summaryZh: `${timingZh}提醒：${cat.labelZh} ${cat.defaultAmountZh}（未打卡时首页 1 秒提醒）`,
        summaryEn: `${timingEn} reminder: ${cat.labelEn} ${cat.defaultAmountEn} (1-tap nudge if unlogged)`,
        structuredValue: { microKey: r.key, timing: r.timing },
        confidence: 'confirmed',
        sourcePlugin: src,
      });
    }
  }

  const existingUpsertKeys = new Set(
    (params.existingOps || [])
      .filter((o): o is Extract<CoachMemoryOp, { op: 'upsert_fact' }> => o.op === 'upsert_fact')
      .map((o) => o.key)
  );

  for (const item of params.dietaryAvoidances) {
    const duplicatedByCanonical = CANONICAL_AVOID_OVERLAP.some(
      (c) => existingUpsertKeys.has(c.key) && c.re.test(item)
    );
    if (duplicatedByCanonical) continue;
    const keySuffix = Buffer.from(item, 'utf8').toString('hex').slice(0, 16);
    ops.push({
      op: 'upsert_fact',
      key: `diet.pref_avoid_${keySuffix}`,
      category: 'diet_micronutrient',
      summaryZh: `忌口/不吃${item}（配餐与推荐菜单自动避开）`,
      summaryEn: `Avoids ${item} (exclude from meal plans)`,
      structuredValue: { avoidFood: item },
      confidence: 'confirmed',
      sourcePlugin: src,
    });
  }

  return ops;
}

export function resolveStrengthLogDateYmd(day: string | undefined, todayYmd: string): string {
  const safeToday = todayYmd.slice(0, 10);
  const raw = String(day || '').trim();
  if (!raw || raw.toLowerCase() === 'today') return safeToday;
  if (raw.toLowerCase() === 'yesterday') return shiftYmd(safeToday, -1);
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const minYmd = shiftYmd(safeToday, -14);
    if (raw > safeToday) return safeToday;
    if (raw < minYmd) return minYmd;
    return raw;
  }
  return safeToday;
}

export function buildStrengthRecordFromLlmLog(params: {
  log: LlmStrengthLog;
  todayYmd: string;
  weightKg: number;
}): {
  record: StrengthActivityRecord;
  bonusKcal: number;
  bonusProteinG: number;
} {
  const { log, todayYmd, weightKg } = params;
  const date = resolveStrengthLogDateYmd(log.day, todayYmd);
  const safeW = Math.max(40, Math.min(120, weightKg || 65));
  const bonusKcal = log.focus === 'upper_core' ? 100 : 200;
  const bonusProteinG =
    log.focus === 'upper_core' ? Math.round(safeW * 0.1) : Math.round(safeW * 0.2);

  return {
    record: {
      id: `chat_str_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      date,
      durationMin: log.durationMin,
      name: log.name,
      focus: log.focus,
      rpe: log.rpe,
      feel: log.feel,
      source: 'chat',
    },
    bonusKcal,
    bonusProteinG,
  };
}

export function formatCustomFoodsForPrompt(
  customFoods: CustomFoodItem[] | undefined,
  locale: 'zh' | 'en' = 'zh'
): string {
  if (!customFoods || customFoods.length === 0) return '';
  const isEn = locale === 'en';
  const lines = customFoods.slice(0, 18).map((f) => {
    const micros =
      f.linkedMicronutrients && f.linkedMicronutrients.length > 0
        ? isEn
          ? `; linked micronutrients: ${f.linkedMicronutrients
              .map((m) => `${m.key}${m.amountText ? ` ${m.amountText}` : ''}`)
              .join(', ')}`
          : `；绑定微量元素: ${f.linkedMicronutrients
              .map((m) => `${m.key}${m.amountText ? ` ${m.amountText}` : ''}`)
              .join(', ')}`
        : '';
    return `- "${f.name}" (1${f.unit}: ${f.kcal}kcal, C${f.carbG}g P${f.proteinG}g F${f.fatG}g${micros})`;
  });
  return isEn
    ? `Saved Custom Foods / Combos (if the rider refers to one, reuse its exact macros & linked micronutrients):\n${lines.join('\n')}`
    : `用户已存自定义食物库/套餐（若车手提到其中某项或简称，优先按此热量和绑定微量元素记账）：\n${lines.join('\n')}`;
}
