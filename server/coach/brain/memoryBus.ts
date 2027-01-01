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
  CoachEpisodicEntry,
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

/**
 * Computes Sunday of the current ISO week for temporary "this week" constraints
 * (if today is already Sunday, extends 3 days so a Sunday temporary lock doesn't expire at midnight).
 */
export function endOfCurrentIsoWeekYmd(todayYmd: string): string {
  const [y, m, d] = todayYmd.slice(0, 10).split('-').map(Number);
  const dt = new Date(Date.UTC(y || 2026, (m || 1) - 1, d || 1));
  const utcd = dt.getUTCDay();
  const isoWd = utcd === 0 ? 7 : utcd; // Mon=1 .. Sun=7
  const delta = isoWd === 7 ? 3 : 7 - isoWd;
  return addDaysYmd(todayYmd, delta);
}

function shortNoteSlug(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

const PERMANENT_INTENT_RE =
  /以后一直|永远|长期|从来不|一贯|平时固定|每周固定|常年|always|forever|permanently|every\s+week/i;
const CALENDAR_FREEZE_NOTE_RE =
  /(?:不希望|不要|别|不用|不擅自).{0,10}(?:改|动|碰|排|调整|修改).{0,12}(?:训练)?(?:课|计划|日历)|(?:课表|课程|训练日历).{0,8}(?:别动|不动|不改|别改|按原计划|保留)|don'?t\s+(?:change|touch|modify|edit)\s+my\s+(?:workouts?|calendar|plan|courses?)/i;
const TEMPORARY_TIME_RE =
  /这周|本周|这一周|这几天|这两天|最近几天|近期|今天|今晚|明天|后天|周末|出差|旅游|度假|感冒|发烧|咳嗽|拉肚子|肠胃炎|失眠|熬夜|this\s+week|these\s+days|next\s+few\s+days|today|tonight|tomorrow|this\s+weekend|business\s+trip|travel(?:ing)?|sick|cold|flu/i;

function inferFactCategoryFromNote(
  text: string,
  forced?: CoachBrainFact['category']
): CoachBrainFact['category'] {
  const valid = new Set<CoachBrainFact['category']>([
    'chrono_schedule',
    'health_injury',
    'diet_micronutrient',
    'strength',
    'gear_sensor',
    'preference',
    'goal',
  ]);
  if (forced && valid.has(forced)) return forced;
  if (/深蹲|练腿|力量|硬拉|撸铁|核心|squat|lift|strength/i.test(text)) return 'strength';
  if (/点|小时|睡|周一|周二|周三|周四|周五|周六|周日|晚课|早起|sleep|pm|am/i.test(text)) {
    return 'chrono_schedule';
  }
  if (/膝|腰|伤|痛|生理期|黄体|经期|出汗|盐|过敏|knee|injury|cycle/i.test(text)) {
    return 'health_injury';
  }
  if (/减脂|肌酸|吃素|牛肉|红肉|咖啡|饮食|忌口|乳糖|外卖|食堂|能量胶|diet|creatine|iron|lactose|vegan/i.test(text)) {
    return 'diet_micronutrient';
  }
  if (/功率计|心率带|骑行台|风扇|码表|power\s*meter|trainer|hr\s*strap/i.test(text)) {
    return 'gear_sensor';
  }
  return 'preference';
}

/**
 * Classifies a coach/user memory note into EITHER:
 *   1. Time-bounded temporary `set_active_state` (with auto-expiry `expiresAtDate`, e.g. end of current week)
 *      for "don't touch my courses / this week / next few days / sick / traveling"; OR
 *   2. Durable `upsert_fact` in `coachBrain.facts` for genuine long-term habits.
 * Both appear immediately in `教练印象` with a 1-tap `×` delete button!
 */
export function buildMemoryOpFromCoachNote(params: {
  note: string;
  userMessage?: string;
  todayYmd: string;
  sourcePlugin?: string;
  forcedCategory?: CoachBrainFact['category'];
}): CoachMemoryOp | null {
  const cleanNote = String(params.note || '').trim().slice(0, 140);
  if (cleanNote.length < 2) return null;
  const combined = `${params.userMessage || ''} ${cleanNote}`;
  const todayYmd = params.todayYmd.slice(0, 10);
  const src = params.sourcePlugin || 'brain:daily-chat';
  const explicitlyPermanent = PERMANENT_INTENT_RE.test(combined);

  // 1. Calendar freeze ("我不希望你改我的课程" / "这周课表别动") -> defaults to this-week temporary state!
  if (!explicitlyPermanent && CALENDAR_FREEZE_NOTE_RE.test(combined)) {
    const expiresAtDate = /今天|今晚|today/i.test(combined)
      ? todayYmd
      : /明天|tomorrow/i.test(combined)
        ? addDaysYmd(todayYmd, 1)
        : endOfCurrentIsoWeekYmd(todayYmd);
    return {
      op: 'set_active_state',
      stateKey: 'calendar_freeze',
      labelZh: '本周课表按原计划保留，不自动改课',
      labelEn: 'Keep this week’s planned workouts untouched',
      severity: 'caution',
      expiresAtDate,
      sourcePlugin: src,
    };
  }

  // 2. Other short-term / situational constraints ("这周出差" / "这两天感冒") -> temporary activeState!
  if (!explicitlyPermanent && TEMPORARY_TIME_RE.test(combined)) {
    const expiresAtDate = /今天|今晚|today|tonight/i.test(combined)
      ? todayYmd
      : /明天|tomorrow/i.test(combined)
        ? addDaysYmd(todayYmd, 1)
        : /这周|本周|这一周|周末|this\s+week|this\s+weekend/i.test(combined)
          ? endOfCurrentIsoWeekYmd(todayYmd)
          : addDaysYmd(todayYmd, 4);
    return {
      op: 'set_active_state',
      stateKey: `temp_note_${shortNoteSlug(cleanNote)}`,
      labelZh: cleanNote,
      labelEn: cleanNote,
      severity: 'caution',
      expiresAtDate,
      sourcePlugin: src,
    };
  }

  // 3. Genuine durable habit / preference -> visible deletable fact in `教练印象`
  const category = inferFactCategoryFromNote(combined, params.forcedCategory);
  const keyPrefix = category === 'diet_micronutrient' ? 'diet.note_' : 'user.note_';
  return {
    op: 'upsert_fact',
    key: `${keyPrefix}${shortNoteSlug(cleanNote)}`,
    category,
    summaryZh: cleanNote,
    summaryEn: cleanNote,
    confidence: 'confirmed',
    sourcePlugin: src,
  };
}

function isFeelEpisodicEntry(e: Pick<CoachEpisodicEntry, 'sourcePlugin' | 'summary'>): boolean {
  return e.sourcePlugin === 'plugin:subjective-feel' || /^\[feel\]/.test(String(e.summary || '').trim());
}

/**
 * Computes a stable dedup key for subjective-feel episodes (idempotent per activity).
 * Falls back to `(date + 「ride name」)` for legacy rows written before `activityId` / `episodeKey`.
 */
export function extractFeelEpisodeKey(entry: Pick<CoachEpisodicEntry, 'date' | 'summary' | 'sourcePlugin' | 'episodeKey' | 'activityId'>): string | null {
  if (!isFeelEpisodicEntry(entry)) return null;
  if (entry.episodeKey && entry.episodeKey.trim()) return entry.episodeKey.trim();
  if (entry.activityId && entry.activityId.trim()) return `feel:${entry.activityId.trim()}`;
  const datePart = String(entry.date || '').slice(0, 10);
  const summary = String(entry.summary || '').trim();
  const titleMatch = summary.match(/「([^」]+)」/);
  if (titleMatch && titleMatch[1].trim()) {
    return `feel_legacy:${datePart}|${titleMatch[1].trim()}`;
  }
  return `feel_legacy:${datePart}|${summary}`;
}

function normalizeNoteClause(s: string): string {
  return s.replace(/[\s，,。；;：:！？!?、（）()「」""''·\-_/]/g, '').toLowerCase();
}

function charBigrams(s: string): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2));
  return out;
}

function charSet(s: string): Set<string> {
  return new Set(Array.from(s));
}

function commonPrefixLen(a: string, b: string): number {
  const max = Math.min(a.length, b.length);
  let i = 0;
  while (i < max && a[i] === b[i]) i++;
  return i;
}

function commonSuffixLen(a: string, b: string): number {
  const max = Math.min(a.length, b.length);
  let i = 0;
  while (i < max && a[a.length - 1 - i] === b[b.length - 1 - i]) i++;
  return i;
}

function extractNoteGuardSignature(s: string): string {
  const digits = (s.match(/\d+(?:\.\d+)?/g) || []).join(',');
  const weekdays = (s.match(/周[一二三四五六日天]|星期[一二三四五六日天]/g) || []).sort().join(',');
  const slots = (s.match(/早餐|午餐|晚餐|早上|中午|晚上|晨练|晚课/g) || []).sort().join(',');
  return `${digits}|${weekdays}|${slots}`;
}

function areNoteClausesNearDuplicate(aRaw: string, bRaw: string): boolean {
  const a = normalizeNoteClause(aRaw);
  const b = normalizeNoteClause(bRaw);
  if (!a || !b) return false;
  if (a === b) return true;

  // Never collapse distinct weekdays, numeric targets, or meal/time slots
  if (extractNoteGuardSignature(aRaw) !== extractNoteGuardSignature(bRaw)) return false;

  const shorter = a.length <= b.length ? a : b;
  const longer = a.length <= b.length ? b : a;
  if (shorter.length >= 4 && longer.includes(shorter)) return true;

  // Same meaningful prefix (>=3) AND same meaningful suffix (>=3) with high shared char ratio
  // e.g. "休息期希望减少骑行总量，保留短强度" vs "休息期偏好降低骑行时长和频次，保留短强度"
  const pref = commonPrefixLen(a, b);
  const suff = commonSuffixLen(a, b);
  const ca = charSet(a);
  const cb = charSet(b);
  let interChars = 0;
  for (const ch of ca) if (cb.has(ch)) interChars++;
  const shorterContain = interChars / Math.max(1, Math.min(ca.size, cb.size));
  if (pref >= 3 && suff >= 3 && shorterContain >= 0.55) return true;

  // High bigram Jaccard similarity for near-identical phrasing
  if (shorter.length >= 6) {
    const ba = charBigrams(a);
    const bb = charBigrams(b);
    let inter = 0;
    for (const bg of ba) if (bb.has(bg)) inter++;
    const union = ba.size + bb.size - inter;
    if (union > 0 && inter / union >= 0.65) return true;
  }
  return false;
}

/**
 * Deduplicates `;`- or newline-separated clauses in `customNotes` / `user.custom_notes`,
 * preserving the newer/more specific clause when two clauses are exact or near duplicates.
 */
export function dedupeCustomNoteClauses(raw: string): {
  text: string;
  changed: boolean;
  removedCount: number;
} {
  const input = String(raw || '').trim();
  if (!input) return { text: '', changed: false, removedCount: 0 };
  const parts = input
    .split(/[；;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length <= 1) {
    return { text: parts[0] || '', changed: parts.length === 0 ? Boolean(raw) : input !== parts[0], removedCount: 0 };
  }
  const kept: string[] = [];
  let removedCount = 0;
  for (const candidate of parts) {
    const dupIdx = kept.findIndex((existing) => areNoteClausesNearDuplicate(existing, candidate));
    if (dupIdx >= 0) {
      removedCount++;
      // Keep the later / more specific clause (or longer if equal freshness)
      const prevNormLen = normalizeNoteClause(kept[dupIdx]).length;
      const candNormLen = normalizeNoteClause(candidate).length;
      if (candNormLen >= prevNormLen - 2) {
        kept[dupIdx] = candidate;
      }
    } else {
      kept.push(candidate);
    }
  }
  const text = kept.join('；');
  return {
    text,
    changed: removedCount > 0 || text !== input,
    removedCount,
  };
}

/**
 * Idempotent boot/migration healer for `coachBrain.episodicTimeline` duplicate `[feel]` entries
 * and near-duplicate clauses inside `coachMemory.customNotes` / `coachBrain.facts['user.custom_notes']`.
 */
export function healCoachBrainAndMemory(
  brain?: CoachBrainState | null,
  legacyMemory?: CoachMemoryProfile | null,
  todayHintYmd?: string
): {
  changed: boolean;
  removedEpisodes: number;
  cleanedNotesCount: number;
  brain?: CoachBrainState;
  legacyMemory?: CoachMemoryProfile;
} {
  let changed = false;
  let removedEpisodes = 0;
  let cleanedNotesCount = 0;
  let nextBrain = brain;
  let nextMemory = legacyMemory;

  if (brain && Array.isArray(brain.episodicTimeline) && brain.episodicTimeline.length > 0) {
    const seenKeys = new Set<string>();
    const dedupedEpisodes: CoachEpisodicEntry[] = [];
    // `episodicTimeline` is newest-first (`unshift`), so keep the FIRST entry per key.
    for (const entry of brain.episodicTimeline) {
      if (!entry || typeof entry !== 'object') {
        removedEpisodes++;
        continue;
      }
      const key =
        extractFeelEpisodeKey(entry) ||
        (entry.episodeKey && entry.episodeKey.trim() ? entry.episodeKey.trim() : null);
      if (key) {
        if (seenKeys.has(key)) {
          removedEpisodes++;
          continue;
        }
        seenKeys.add(key);
      }
      dedupedEpisodes.push(entry);
    }
    if (removedEpisodes > 0) {
      nextBrain = {
        ...brain,
        episodicTimeline: dedupedEpisodes,
        updatedAt: new Date().toISOString(),
      };
      changed = true;
    }
  }

  let survivingMemoryClause: string | null = null;
  if (legacyMemory && typeof legacyMemory.customNotes === 'string' && legacyMemory.customNotes.trim()) {
    const cleaned = dedupeCustomNoteClauses(legacyMemory.customNotes);
    survivingMemoryClause = cleaned.text;
    if (cleaned.changed) {
      nextMemory = {
        ...legacyMemory,
        customNotes: cleaned.text,
      };
      cleanedNotesCount += Math.max(1, cleaned.removedCount);
      changed = true;
    }
  }

  if (nextBrain?.facts?.['user.custom_notes']) {
    const fact = nextBrain.facts['user.custom_notes'];
    const cleanedZh = dedupeCustomNoteClauses(fact.summaryZh || '');
    const cleanedEn = dedupeCustomNoteClauses(fact.summaryEn || '');
    let finalZh = cleanedZh.text;
    let finalEn = cleanedEn.text;
    let factChanged = cleanedZh.changed || cleanedEn.changed;

    // Also align single older `user.custom_notes` fact when `coachMemory.customNotes` was updated to a refined near-duplicate
    if (
      survivingMemoryClause &&
      survivingMemoryClause.split('；').length === 1 &&
      finalZh.split('；').length === 1 &&
      finalZh !== survivingMemoryClause &&
      areNoteClausesNearDuplicate(finalZh, survivingMemoryClause) &&
      normalizeNoteClause(survivingMemoryClause).length >= normalizeNoteClause(finalZh).length
    ) {
      finalZh = survivingMemoryClause;
      finalEn = survivingMemoryClause;
      factChanged = true;
    }

    if (factChanged) {
      nextBrain = {
        ...nextBrain,
        facts: {
          ...nextBrain.facts,
          'user.custom_notes': {
            ...fact,
            summaryZh: finalZh.slice(0, 160),
            summaryEn: finalEn.slice(0, 160),
            updatedAt: new Date().toISOString(),
          },
        },
        updatedAt: new Date().toISOString(),
      };
      cleanedNotesCount += Math.max(1, cleanedZh.removedCount + cleanedEn.removedCount);
      changed = true;
    }
  }

  void todayHintYmd;
  return {
    changed,
    removedEpisodes,
    cleanedNotesCount,
    ...(nextBrain ? { brain: nextBrain } : {}),
    ...(nextMemory ? { legacyMemory: nextMemory } : {}),
  };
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
    pendingLoops: [],
    initialIcebreakerSeen: false,
    onboardingTakeoverDone: false,
  };
}

export function ensureCoachBrain(
  existing?: CoachBrainState | null,
  legacyMemory?: CoachMemoryProfile | null,
  todayHintYmd?: string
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
        pendingLoops: Array.isArray(existing.pendingLoops) ? [...existing.pendingLoops] : [],
        initialIcebreakerSeen: Boolean(existing.initialIcebreakerSeen),
        onboardingTakeoverDone: Boolean(existing.onboardingTakeoverDone),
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
    if (legacyMemory.customNotes?.trim()) {
      const refYmd = (legacyMemory.updatedAt || nowIso).slice(0, 10);
      const effectiveToday =
        todayHintYmd?.slice(0, 10) ||
        new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
      const segments = legacyMemory.customNotes
        .split(/[；;\n]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const durableSegments: string[] = [];
      for (const seg of segments) {
        if (!PERMANENT_INTENT_RE.test(seg) && CALENDAR_FREEZE_NOTE_RE.test(seg)) {
          const exp = endOfCurrentIsoWeekYmd(refYmd);
          if (exp >= effectiveToday && !brain.activeStates['calendar_freeze']) {
            brain.activeStates['calendar_freeze'] = {
              stateKey: 'calendar_freeze',
              labelZh: '本周课表按原计划保留，不自动改课',
              labelEn: 'Keep this week’s planned workouts untouched',
              severity: 'caution',
              createdAtDate: refYmd,
              expiresAtDate: exp,
              sourcePlugin: 'legacy:coachMemory',
            };
          }
        } else if (!PERMANENT_INTENT_RE.test(seg) && TEMPORARY_TIME_RE.test(seg)) {
          const exp = /这周|本周|这一周|周末/i.test(seg)
            ? endOfCurrentIsoWeekYmd(refYmd)
            : addDaysYmd(refYmd, 4);
          const sk = `temp_note_${shortNoteSlug(seg)}`;
          if (exp >= effectiveToday && !brain.activeStates[sk]) {
            brain.activeStates[sk] = {
              stateKey: sk,
              labelZh: seg.slice(0, 140),
              labelEn: seg.slice(0, 140),
              severity: 'caution',
              createdAtDate: refYmd,
              expiresAtDate: exp,
              sourcePlugin: 'legacy:coachMemory',
            };
          }
        } else {
          durableSegments.push(seg);
        }
      }
      if (durableSegments.length > 0 && !brain.facts['user.custom_notes']) {
        const joined = durableSegments.join('；').slice(0, 160);
        brain.facts['user.custom_notes'] = {
          key: 'user.custom_notes',
          category: 'preference',
          summaryZh: joined,
          summaryEn: joined,
          confidence: 'confirmed',
          sourcePlugin: 'legacy:coachMemory',
          updatedAt: legacyMemory.updatedAt || nowIso,
        };
      }
    }
  }

  const pruneToday =
    todayHintYmd?.slice(0, 10) ||
    new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  for (const [k, st] of Object.entries(brain.activeStates)) {
    if (st.expiresAtDate < pruneToday) delete brain.activeStates[k];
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
      if (op.key === 'user.custom_notes' || op.key.startsWith('user.note_')) {
        legacyPatch.customNotes = '';
      }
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
      if (cleanSummary) {
        const cleanDate = op.date.slice(0, 10);
        const newEntry: CoachEpisodicEntry = {
          date: cleanDate,
          tag: op.tag,
          summary: cleanSummary,
          sourcePlugin: op.sourcePlugin,
          ...(op.episodeKey ? { episodeKey: op.episodeKey } : {}),
          ...(op.activityId ? { activityId: op.activityId } : {}),
        };
        const feelKey = extractFeelEpisodeKey(newEntry);
        const explicitKey = op.episodeKey?.trim() || null;
        if (feelKey || explicitKey) {
          const targetKey = explicitKey || feelKey!;
          const legacyTitleMatch = cleanSummary.match(/「([^」]+)」/);
          const legacyKey =
            isFeelEpisodicEntry(newEntry) && legacyTitleMatch?.[1]?.trim()
              ? `feel_legacy:${cleanDate}|${legacyTitleMatch[1].trim()}`
              : null;
          // In-place idempotent replacement: drop any previous matching entry & put the latest at index 0
          next.episodicTimeline = next.episodicTimeline.filter((e) => {
            if (!e) return false;
            if (explicitKey && e.episodeKey === explicitKey) return false;
            if (op.activityId && e.activityId === op.activityId && isFeelEpisodicEntry(e)) return false;
            const existingKey = extractFeelEpisodeKey(e);
            if (existingKey && (existingKey === targetKey || (legacyKey && existingKey === legacyKey))) {
              return false;
            }
            return true;
          });
          next.episodicTimeline.unshift(newEntry);
        } else {
          const alreadyExists = next.episodicTimeline.some(
            (e) => e.date === cleanDate && e.tag === op.tag && e.summary === cleanSummary
          );
          if (!alreadyExists) {
            next.episodicTimeline.unshift(newEntry);
          }
        }
      }
    } else if (op.op === 'set_active_state') {
      const prevSt = next.activeStates[op.stateKey];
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
      if (
        !prevSt ||
        prevSt.labelZh !== op.labelZh ||
        prevSt.expiresAtDate !== op.expiresAtDate
      ) {
        savedSummariesZh.push(`${op.labelZh}（至 ${op.expiresAtDate.slice(5)} 自动解除）`);
        savedSummariesEn.push(`${op.labelEn} (until ${op.expiresAtDate.slice(5)})`);
      }
    } else if (op.op === 'clear_active_state') {
      delete next.activeStates[op.stateKey];
      if (
        (op.stateKey === 'calendar_freeze' || op.stateKey.startsWith('temp_note_')) &&
        params.legacyMemory?.customNotes
      ) {
        const cleaned = params.legacyMemory.customNotes
          .split(/[；;\n]+/)
          .map((s) => s.trim())
          .filter(
            (s) =>
              Boolean(s) &&
              !(op.stateKey === 'calendar_freeze' && CALENDAR_FREEZE_NOTE_RE.test(s)) &&
              !(op.stateKey.startsWith('temp_note_') && TEMPORARY_TIME_RE.test(s))
          )
          .join('；');
        if (cleaned !== params.legacyMemory.customNotes) {
          legacyPatch.customNotes = cleaned;
        }
      }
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
    } else if (op.op === 'upsert_pending_loop') {
      const curLoops = Array.isArray(next.pendingLoops) ? [...next.pendingLoops] : [];
      const filtered = curLoops.filter(
        (l) =>
          l &&
          l.id !== op.loop.id &&
          !(l.kind === op.loop.kind && l.targetDate === op.loop.targetDate && !l.resolvedAt)
      );
      filtered.push(op.loop);
      next.pendingLoops = filtered.slice(-10);
    } else if (op.op === 'resolve_pending_loop') {
      if (Array.isArray(next.pendingLoops)) {
        next.pendingLoops = next.pendingLoops.map((l) =>
          l && l.id === op.id
            ? {
                ...l,
                resolvedAt: nowIso,
                ...(op.followedUpRideId ? { followedUpRideId: op.followedUpRideId } : {}),
              }
            : l
        );
      }
    }
  }

  // Rolling 14-day prune on episodicTimeline & auto-expire activeStates / pendingLoops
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
  if (Array.isArray(next.pendingLoops)) {
    next.pendingLoops = next.pendingLoops
      .filter((l) => l && l.expiresAtDate >= addDaysYmd(todayYmd, -2))
      .slice(-10);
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
 * Deterministic zero-miss dietary, allergy, fueling-gut, and body-comp goal extractor.
 * Writes strictly into the ONE Global Memory Store (`st.coachBrain`) under stable `diet.*` / `goal.*` keys
 * so both AI Nutritionist and Dashboard AI Coach honor user dietary needs permanently.
 */
export function extractDeterministicNutritionMemoryOps(params: {
  userMessage: string;
  sourcePlugin?: string;
}): CoachMemoryOp[] {
  const msg = String(params.userMessage || '').trim();
  if (!msg) return [];
  const src = params.sourcePlugin || 'plugin:nutrition';
  const ops: CoachMemoryOp[] = [];
  const isPureHypotheticalQ =
    /^(?:减脂期|平时|今天|今晚|晚上)?\s*(?:能不能|可以|要不要|适合|该不该|是不是).{0,20}(?:吗|行吗|好吗|\?|？)\s*$/.test(
      msg
    );

  // 1. Allergies & Intolerances (distinct sub-keys so multiple intolerances coexist cleanly)
  if (/乳糖不耐|喝牛奶.{0,4}(?:拉肚|腹泻|胀气|不舒服)|牛奶过敏|lactose\s*intoleran|dairy[- ]?free/i.test(msg)) {
    ops.push({
      op: 'upsert_fact',
      key: 'diet.intolerance_lactose',
      category: 'diet_micronutrient',
      summaryZh: '乳糖不耐受（忌纯牛奶，改用无乳糖奶/无糖豆浆/舒化奶/分离乳清）',
      summaryEn: 'Lactose intolerant (avoid regular milk; use lactose-free milk, soy milk, or whey isolate)',
      confidence: 'confirmed',
      sourcePlugin: src,
    });
  }
  if (/(?:坚果|花生|核桃|杏仁).{0,4}过敏|nut\s*allerg|peanut\s*allerg/i.test(msg)) {
    ops.push({
      op: 'upsert_fact',
      key: 'diet.intolerance_nuts',
      category: 'diet_micronutrient',
      summaryZh: '坚果/花生过敏（严禁推荐坚果与花生酱类加餐）',
      summaryEn: 'Nut/peanut allergy (never recommend nuts or peanut butter)',
      confidence: 'confirmed',
      sourcePlugin: src,
    });
  }
  if (/(?:海鲜|鱼虾|虾蟹|贝类|水产).{0,4}过敏|seafood\s*allerg|shellfish\s*allerg/i.test(msg)) {
    ops.push({
      op: 'upsert_fact',
      key: 'diet.intolerance_seafood',
      category: 'diet_micronutrient',
      summaryZh: '海鲜/虾蟹过敏（蛋白来源严禁推荐海鲜水产）',
      summaryEn: 'Seafood/shellfish allergy (never suggest fish or shellfish)',
      confidence: 'confirmed',
      sourcePlugin: src,
    });
  }
  if (/麸质.{0,4}(?:不耐|过敏)|无麸质|gluten[- ]?free|celiac/i.test(msg)) {
    ops.push({
      op: 'upsert_fact',
      key: 'diet.intolerance_gluten',
      category: 'diet_micronutrient',
      summaryZh: '麸质不耐受（主食优先米饭/米粉/土豆/燕麦，避开小麦面食）',
      summaryEn: 'Gluten intolerant (prefer rice, potatoes, rice noodles; avoid wheat)',
      confidence: 'confirmed',
      sourcePlugin: src,
    });
  }
  if (/痛风|高尿酸|尿酸偏?高|gout|high uric/i.test(msg)) {
    ops.push({
      op: 'upsert_fact',
      key: 'diet.intolerance_uric_acid',
      category: 'diet_micronutrient',
      summaryZh: '高尿酸/痛风体质（忌内脏/老火汤/海鲜浓汤，蛋白优选蛋奶/去皮禽肉，足量饮水）',
      summaryEn: 'High uric acid / gout (avoid organ meats, rich broths, shellfish; prefer eggs, dairy, lean poultry & hydrate)',
      confidence: 'confirmed',
      sourcePlugin: src,
    });
  }

  // 2. Durable Dietary Restrictions & Dislikes
  if (/蛋奶素|全素|纯素|吃素|素食主义|vegetarian|vegan/i.test(msg) && !isPureHypotheticalQ) {
    const isVegan = /全素|纯素|vegan/i.test(msg);
    ops.push({
      op: 'upsert_fact',
      key: 'diet.pref_vegetarian',
      category: 'diet_micronutrient',
      summaryZh: isVegan
        ? '纯素食（蛋白依赖豆制品/豆类/植物蛋白粉，重点留意铁/B12/维D）'
        : '素食/蛋奶素（蛋白依赖鸡蛋/乳制品/豆制品，重点留意补铁）',
      summaryEn: isVegan
        ? 'Vegan diet (tofu, legumes, plant protein; watch iron/B12/Vit D)'
        : 'Vegetarian diet (eggs, dairy, soy protein; monitor iron intake)',
      confidence: 'confirmed',
      sourcePlugin: src,
    });
  }
  if (/(?:不吃|忌|戒)猪肉|清真|halal|no pork/i.test(msg)) {
    ops.push({
      op: 'upsert_fact',
      key: 'diet.pref_no_pork',
      category: 'diet_micronutrient',
      summaryZh: '不吃猪肉/清真饮食（蛋白优选牛肉/鸡肉/鱼虾/蛋豆）',
      summaryEn: 'No pork / Halal (use beef, poultry, fish, eggs, tofu)',
      confidence: 'confirmed',
      sourcePlugin: src,
    });
  }
  if (/(?:不吃|不爱吃|忌口)(?:牛肉|牛羊肉|红肉)|no red meat|no beef/i.test(msg)) {
    ops.push({
      op: 'upsert_fact',
      key: 'diet.pref_no_red_meat',
      category: 'diet_micronutrient',
      summaryZh: '不吃牛肉/红肉（蛋白改禽肉/鱼虾/蛋豆，并留意补铁方案）',
      summaryEn: 'No beef/red meat (use poultry, fish, eggs, tofu; monitor iron)',
      confidence: 'confirmed',
      sourcePlugin: src,
    });
  }
  if (/(?:不吃|不爱吃|忌口)(?:海鲜|鱼虾|鱼|虾)|no seafood|no fish/i.test(msg) && !ops.some((o) => o.op === 'upsert_fact' && o.key === 'diet.intolerance_seafood')) {
    ops.push({
      op: 'upsert_fact',
      key: 'diet.pref_no_seafood',
      category: 'diet_micronutrient',
      summaryZh: '不吃海鲜/鱼虾（蛋白避开水产类）',
      summaryEn: 'Dislikes seafood/fish (avoid fish & shellfish)',
      confidence: 'confirmed',
      sourcePlugin: src,
    });
  }
  if (/(?:不吃|不爱吃|接受不了)(?:内脏|动物内脏|猪肝|鸭血|肝)/i.test(msg)) {
    ops.push({
      op: 'upsert_fact',
      key: 'diet.pref_no_offal',
      category: 'diet_micronutrient',
      summaryZh: '不吃内脏/猪肝鸭血（补铁改用瘦牛肉/铁剂+维C）',
      summaryEn: 'No organ meats/liver (use lean beef or iron + Vit C instead)',
      confidence: 'confirmed',
      sourcePlugin: src,
    });
  }
  if (/(?:不能吃辣|不吃辣|忌辣|清淡口|肠胃怕辣)|no spicy/i.test(msg)) {
    ops.push({
      op: 'upsert_fact',
      key: 'diet.pref_no_spicy',
      category: 'diet_micronutrient',
      summaryZh: '饮食偏清淡不吃辣',
      summaryEn: 'Prefers mild/non-spicy meals',
      confidence: 'confirmed',
      sourcePlugin: src,
    });
  }

  // General culinary dislike / avoidance (e.g. 不吃香菜 / 不爱吃蘑菇 / 忌口葱姜蒜 / 讨厌芹菜)
  if (!isPureHypotheticalQ) {
    const AVOID_STOP_RE =
      /^(?:早餐|早饭|午餐|午饭|晚餐|晚饭|夜宵|宵夜|正餐|加餐|碳水|主食|蛋白|蛋白质|脂肪|油|糖|甜|咸|辣|猪肉|牛肉|牛羊肉|红肉|海鲜|鱼虾|鱼|虾|内脏|动物内脏|猪肝|鸭血|肝|奶|牛奶|纯牛奶|乳制品|能量胶|胶|补剂|太多|太少|太油|太晚|太饱|太甜|不下|了|完|光|饱|动|起|掉|够|得|东西|东西了|什么|啥|这个|那个)$/;
    const avoidMatches = msg.matchAll(
      /(?:我不吃|不吃|不爱吃|讨厌吃|忌口|吃不了)([^\s，。！？,.!?；;：:（）()「」""''的了吗呢吧啊呀]{1,8})/g
    );
    const capturedAvoids: string[] = [];
    for (const m of avoidMatches) {
      const rawItem = (m[1] || '').trim().replace(/(?:等|之类|这种|这类|和|跟|或)$/, '');
      if (!rawItem || rawItem.length > 8) continue;
      if (AVOID_STOP_RE.test(rawItem)) continue;
      if (/^(?:超过|少于|多于|大于|小于|\d)/.test(rawItem)) continue;
      if (/^(?:牛肉|猪肉|海鲜|鱼虾|内脏|乳糖|牛奶|能量胶|早餐|早饭|晚饭|夜宵|辣)/.test(rawItem)) continue;
      if (!capturedAvoids.includes(rawItem)) capturedAvoids.push(rawItem);
    }
    if (capturedAvoids.length > 0) {
      for (const item of capturedAvoids.slice(0, 3)) {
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
    }
  }

  // 3. Cycling Gut & On-Bike Fuelling Tolerance
  if (
    /(?:能量胶|吃胶|喝胶|补胶).{0,10}(?:胃胀|反酸|恶心|拉肚|不舒服|太甜|喝不下|吐)|(?:不爱吃|讨厌|吃不了)能量胶|gels? upset my stomach|hate energy gels/i.test(
      msg
    )
  ) {
    ops.push({
      op: 'upsert_fact',
      key: 'diet.gut_fueling',
      category: 'diet_micronutrient',
      summaryZh: '吃能量胶易肠胃不适/嫌腻（骑中补碳优先低渗运动饮料、果泥、软糖或饭团/香蕉）',
      summaryEn: 'Sensitive to energy gels (prefer isotonic drink mix, chews, puree, or real-food carbs)',
      confidence: 'confirmed',
      sourcePlugin: src,
    });
  }

  // 4. Salty Sweater / Electrolyte Need
  if (/白盐渍|盐渍|汗特别咸|出汗很咸|高盐汗|salty sweater|salt stains/i.test(msg)) {
    ops.push({
      op: 'upsert_fact',
      key: 'diet.sweat_sodium',
      category: 'diet_micronutrient',
      summaryZh: '高盐汗体质（≥60m 或室内台子骑行需重点补钠 500–800mg/h）',
      summaryEn: 'Salty sweater (prioritize 500–800 mg/h sodium on ≥60m or indoor rides)',
      confidence: 'confirmed',
      sourcePlugin: src,
    });
  }

  // 4b. In-App Daily Supplement Smart Reminders (e.g. "每天提醒我吃肌酸", "睡前提醒我吃镁", "不用提醒我吃肌酸了")
  {
    const isCancelReminder =
      /(?:不用|不要|别再?|取消|关闭|停掉|停止).{0,6}(?:提醒|微提醒)|stop reminding|turn off.{0,12}reminder/i.test(
        msg
      );
    const isSetReminder =
      !isCancelReminder &&
      (/(?:每天|每日|定时|帮我|请|以后|记得)?提醒我|设为?提醒|开启.{0,6}提醒|remind me (?:daily |every day )?to/i.test(
        msg
      ));
    if (isCancelReminder || isSetReminder) {
      const REMINDER_SPECS: ReadonlyArray<{
        key: 'creatine' | 'vitamin_d' | 'magnesium' | 'iron' | 'sodium' | 'caffeine';
        re: RegExp;
        labelZh: string;
        labelEn: string;
        amt: string;
      }> = [
        { key: 'creatine', re: /肌酸|creatine/i, labelZh: '肌酸', labelEn: 'Creatine', amt: '5g' },
        { key: 'vitamin_d', re: /维\s*d\s*3?|维生素\s*d|vd\s*3?|钙片|补钙|vit(?:amin)?\s*d/i, labelZh: '维D/钙', labelEn: 'Vit D / Ca', amt: '2000IU' },
        { key: 'magnesium', re: /甘氨酸镁|柠檬酸镁|补镁|镁片|镁胶囊|吃镁|magnesium/i, labelZh: '镁', labelEn: 'Magnesium', amt: '200mg' },
        { key: 'iron', re: /补铁|铁剂|铁片|吃铁|iron/i, labelZh: '铁', labelEn: 'Iron', amt: '1份' },
        { key: 'sodium', re: /电解质|盐丸|补钠|sodium|electrolyte/i, labelZh: '钠/电解质', labelEn: 'Sodium', amt: '500mg' },
        { key: 'caffeine', re: /咖啡因|caffeine/i, labelZh: '咖啡因', labelEn: 'Caffeine', amt: '100mg' },
      ];
      const timing: 'any' | 'morning' | 'evening' | 'post_ride' =
        /睡前|晚上|晚间|bedtime|evening|night/i.test(msg)
          ? 'evening'
          : /早上|早晨|早餐|早起|morning|breakfast/i.test(msg)
            ? 'morning'
            : /骑完|练后|骑后|post[- ]?ride/i.test(msg)
              ? 'post_ride'
              : 'any';
      const timingZh =
        timing === 'evening'
          ? '睡前'
          : timing === 'morning'
            ? '晨间'
            : timing === 'post_ride'
              ? '练后'
              : '每日';
      const timingEn =
        timing === 'evening'
          ? 'Evening'
          : timing === 'morning'
            ? 'Morning'
            : timing === 'post_ride'
              ? 'Post-ride'
              : 'Daily';

      for (const spec of REMINDER_SPECS) {
        if (!spec.re.test(msg)) continue;
        const factKey = `diet.reminder_${spec.key}`;
        if (isCancelReminder) {
          ops.push({ op: 'delete_fact', key: factKey });
        } else {
          ops.push({
            op: 'upsert_fact',
            key: factKey,
            category: 'diet_micronutrient',
            summaryZh: `${timingZh}提醒：${spec.labelZh} ${spec.amt}（未打卡时首页 1 秒提醒）`,
            summaryEn: `${timingEn} reminder: ${spec.labelEn} ${spec.amt} (1-tap nudge if unlogged)`,
            structuredValue: { microKey: spec.key, timing },
            confidence: 'confirmed',
            sourcePlugin: src,
          });
        }
      }
    }
  }

  // 5. Caffeine Sensitivity
  if (/(?:咖啡因敏感|喝咖啡.{0,6}(?:睡不着|失眠|心慌|手抖)|下午.{0,6}咖啡.{0,6}睡不着)|caffeine sensitive/i.test(msg)) {
    ops.push({
      op: 'upsert_fact',
      key: 'diet.caffeine_sensitive',
      category: 'diet_micronutrient',
      summaryZh: '咖啡因敏感（下午 14:00 后及晚课严禁咖啡因胶、咖啡与浓茶）',
      summaryEn: 'Caffeine sensitive (no caffeine gels, coffee, or strong tea after 2pm)',
      confidence: 'confirmed',
      sourcePlugin: src,
    });
  }

  // 6. Eating Scene / Lifestyle Constraints
  if (/(?:平时|基本|主要|经常|天天).{0,6}(?:外卖|点外卖)|没条件自己?做饭|不会做饭|mostly takeout/i.test(msg)) {
    ops.push({
      op: 'upsert_fact',
      key: 'diet.lifestyle_takeout',
      category: 'diet_micronutrient',
      summaryZh: '日常以外卖/外食为主（建议需优先给好买易点的外卖菜品与避油技巧）',
      summaryEn: 'Mostly eats takeout/dining out (give practical takeout ordering swaps)',
      confidence: 'confirmed',
      sourcePlugin: src,
    });
  } else if (/(?:平时|工作日|中午|主要).{0,6}(?:食堂|单位饭堂|学校食堂)|office canteen/i.test(msg)) {
    ops.push({
      op: 'upsert_fact',
      key: 'diet.lifestyle_canteen',
      category: 'diet_micronutrient',
      summaryZh: '工作日以食堂就餐为主（建议贴合食堂打菜控油配比）',
      summaryEn: 'Eats mainly at workplace/school canteen',
      confidence: 'confirmed',
      sourcePlugin: src,
    });
  }
  if (/16\s*[+＋:/]\s*8|轻断食|平时不吃早[餐饭]|intermittent fasting|skip breakfast/i.test(msg) && !isPureHypotheticalQ) {
    ops.push({
      op: 'upsert_fact',
      key: 'diet.lifestyle_if',
      category: 'diet_micronutrient',
      summaryZh: '日常习惯轻断食/不吃早餐（注意有晨间质量课时务必打破断食垫碳）',
      summaryEn: 'Practices IF / skips breakfast (must still pre-fuel morning quality workouts)',
      confidence: 'confirmed',
      sourcePlugin: src,
    });
  }

  // 7. Explicit Weight / Body-Comp Target (kg or 斤)
  const kgTargetM = msg.match(
    /(?:想(?:减|瘦|降|控制)到|目标体重(?:是|定在|想)?|降到|减到|瘦到|target\s*weight(?:\s*is)?)\s*(\d{2,3}(?:\.\d)?)\s*(kg|公斤|千克|斤)?/i
  );
  if (kgTargetM && !isPureHypotheticalQ) {
    const rawNum = Number(kgTargetM[1]);
    const unit = (kgTargetM[2] || 'kg').toLowerCase();
    const targetKg = unit === '斤' ? Math.round((rawNum / 2) * 10) / 10 : Math.round(rawNum * 10) / 10;
    if (targetKg >= 38 && targetKg <= 120) {
      ops.push({
        op: 'upsert_fact',
        key: 'goal.weight_target',
        category: 'goal',
        summaryZh: `体重管理目标：${targetKg} kg（优先保 FTP 瓦数、靠休息/轻松日渐进掉脂）`,
        summaryEn: `Weight target: ${targetKg} kg (preserve FTP watts; drop fat on rest/easy days)`,
        structuredValue: { targetWeightKg: targetKg },
        confidence: 'confirmed',
        sourcePlugin: src,
      });
    }
  }

  return ops;
}

/**
 * Deterministic zero-miss memory/correction extractor from user chat messages.
 * Guarantees that explicit user corrections ("别再说我60分钟续航偏弱..."), strength days ("周三固定练腿"),
 * chrono-habits ("19:00-21:00结束", "习惯睡6.5小时"), dietary preferences, and acute leg DOMS / knee soreness ALWAYS persist!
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

  // 0. Dietary preferences, intolerances, fueling tolerance & weight goals (Global!)
  ops.push(...extractDeterministicNutritionMemoryOps({ userMessage: msg, sourcePlugin: src }));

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
      eyebrowZh: '惦记昨天的恢复 · 力量训练跟进',
      eyebrowEn: 'Checking on your legs after lifting',
      questionZh: '昨天练完腿大腿挺酸，今早起来松快点没？看今天恢复情况决定今晚正常上强度还是继续轻松骑。',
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
        eyebrowZh: '昨日多吃一顿 · 今天正好转化',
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
