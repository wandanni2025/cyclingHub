/**
 * Workout-Structure-Aware LLM Multi-Gel Combination & Interval-Valley Fueling Timing Plugin.
 *
 * Key properties:
 * - Free for all visitors & authenticated riders (highest-leverage library acquisition surface).
 * - Dual-pool candidate resolution: uses rider's stocked cabinet when `inStockCount >= 1`,
 *   otherwise uses the Standard Default Multi-Gel Mix Pool (`usingDefaultPantry: true`).
 * - Double-layer persistent cache: in-memory LRU Map (max 3000) + SQLite `fueling_plan_cache` (max 3000)
 *   keyed by `sha1(blocksSignature + ftpBucket + weightBucket + pantrySignature + locale)` so
 *   popular library workouts serve in <3ms at 0 token cost after the first call.
 * - Zero LLM tokens for short low-intensity hydration-only rides.
 * - Strict physiological validation & fault-tolerant fallback to deterministic engine.
 */
import crypto from 'node:crypto';
import type {
  CoachBrainState,
  CoachMemoryProfile,
  CustomFuelProduct,
  NutritionGoal,
  WorkoutFuelingDietaryConstraints,
  WorkoutFuelingPackItem,
  WorkoutFuelingPlan,
  WorkoutFuelingTimelineStep,
} from '../../../src/types.ts';
import { MAX_SAFE_CAFFEINE_MG, sanitizeFuelPantry } from '../../../src/utils/fuelPantryStorage.ts';
import { calculateOnBikeFueling } from '../../../src/utils/onBikeFueling.ts';
import { getFuelUnitLabel, planMultiGelMix } from '../../../src/utils/multiGelPlanner.ts';
import {
  analyzeWorkoutStructure,
  buildAppliedConstraintLabels,
  buildLocalWorkoutFuelingPlan,
  extractFuelingDietaryConstraints,
  isMinuteInsideHardEffort,
  resolveEffectiveFuelingCandidates,
  snapMinuteToRecoveryValley,
  type AnalyzedWorkoutStructure,
  type FuelingWorkoutInput,
} from '../../../src/utils/workoutFuelingSchedule.ts';
import { callStepFunChat, EN_ONLY_GUARD } from '../../services/stepfunGateway.ts';
import { readFuelingPlanCache, writeFuelingPlanCache } from '../../services/store.ts';

export const NUTRITION_WORKOUT_FUELING_PLUGIN_ID = 'plugin:nutrition-workout-fueling';
export { extractFuelingDietaryConstraints };
export type { WorkoutFuelingDietaryConstraints };

const MAX_MEMORY_CACHE_ENTRIES = 3000;
const MISS_RATE_LIMIT_MAX = 20;
const MISS_RATE_LIMIT_WINDOW_MS = 60_000;
const CACHE_SCHEMA_VERSION = 'v3';

const memoryCache = new Map<string, WorkoutFuelingPlan>();
const inflightRequests = new Map<string, Promise<WorkoutFuelingPlan>>();
const missRateMap = new Map<string, number[]>();

export function resetFuelingPlanMemoryCache(): void {
  memoryCache.clear();
  inflightRequests.clear();
  missRateMap.clear();
}

function getFromMemoryCache(key: string): WorkoutFuelingPlan | null {
  const hit = memoryCache.get(key);
  if (!hit) return null;
  // Refresh LRU order
  memoryCache.delete(key);
  memoryCache.set(key, hit);
  return hit;
}

function setMemoryCache(key: string, plan: WorkoutFuelingPlan): void {
  if (memoryCache.has(key)) memoryCache.delete(key);
  memoryCache.set(key, plan);
  while (memoryCache.size > MAX_MEMORY_CACHE_ENTRIES) {
    const oldest = memoryCache.keys().next().value;
    if (!oldest) break;
    memoryCache.delete(oldest);
  }
}

function checkMissRateLimit(ip: string): boolean {
  const key = (ip || 'anon').slice(0, 64);
  const now = Date.now();
  const list = (missRateMap.get(key) || []).filter((ts) => now - ts < MISS_RATE_LIMIT_WINDOW_MS);
  if (list.length >= MISS_RATE_LIMIT_MAX) {
    missRateMap.set(key, list);
    return false;
  }
  list.push(now);
  missRateMap.set(key, list);
  if (missRateMap.size > 5000) {
    for (const [k, arr] of missRateMap.entries()) {
      const fresh = arr.filter((ts) => now - ts < MISS_RATE_LIMIT_WINDOW_MS);
      if (fresh.length === 0) missRateMap.delete(k);
      else missRateMap.set(k, fresh);
    }
  }
  return true;
}

export function bucketFtpWatts(ftp: number): number {
  const safe = Math.max(80, Math.min(600, Number(ftp) || 200));
  return Math.round(safe / 25) * 25;
}

export function bucketWeightKg(weightKg: number): number {
  const safe = Math.max(35, Math.min(130, Number(weightKg) || 65));
  return Math.round(safe / 5) * 5;
}

export function buildPantrySignature(
  pool: CustomFuelProduct[],
  usingDefaultPantry: boolean
): string {
  if (usingDefaultPantry) return 'DEFAULT_STD_POOL_V1';
  return pool
    .map((p) => `${p.kind}:${p.name.trim().toLowerCase()}:${p.carbG}:${p.sodiumMg}:${p.caffeineMg}`)
    .sort()
    .join('|');
}

export function computeFuelingPlanCacheKey(params: {
  workout: FuelingWorkoutInput;
  structure?: AnalyzedWorkoutStructure;
  ftp: number;
  weightKg: number;
  pool: CustomFuelProduct[];
  usingDefaultPantry: boolean;
  locale: 'zh' | 'en';
  dietaryConstraints?: WorkoutFuelingDietaryConstraints;
}): string {
  const structure = params.structure || analyzeWorkoutStructure(params.workout);
  const ftpBucket = bucketFtpWatts(params.ftp);
  const weightBucket = bucketWeightKg(params.weightKg);
  const pantrySignature = buildPantrySignature(params.pool, params.usingDefaultPantry);
  const parts = [
    CACHE_SCHEMA_VERSION,
    structure.blocksSignature,
    `ftp:${ftpBucket}`,
    `wt:${weightBucket}`,
    `pantry:${pantrySignature}`,
    `loc:${params.locale}`,
  ];
  const dcSig = params.dietaryConstraints?.signature;
  if (dcSig && dcSig !== 'none') {
    parts.push(`dc:${dcSig}`);
  }
  return crypto.createHash('sha1').update(parts.join('||')).digest('hex');
}

function formatBottleNum(bottles: number): string {
  return Number.isInteger(bottles) ? String(bottles) : bottles.toFixed(1);
}

function normalizeMatchName(raw: string): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[\s·\-_×x*()（）]+/g, '');
}

function matchCandidateProduct(
  rawName: string,
  rawKind: string | undefined,
  pool: CustomFuelProduct[]
): CustomFuelProduct | null {
  const target = normalizeMatchName(rawName);
  if (!target) return null;

  // 1) Exact / normalized match
  for (const p of pool) {
    if (normalizeMatchName(p.name) === target) return p;
  }
  // 2) Containment match (e.g. "25g 等渗能量胶" vs "等渗能量胶")
  for (const p of pool) {
    const pn = normalizeMatchName(p.name);
    if (pn && (target.includes(pn) || pn.includes(target))) return p;
  }
  // 3) Kind match fallback if unambiguous
  if (rawKind) {
    const byKind = pool.filter((p) => p.kind === rawKind);
    if (byKind.length === 1) return byKind[0];
  }
  // 4) Semantic keyword match against Chinese/English generic names
  if (rawKind === 'caffeine_gel' || /咖啡因|caff?/i.test(rawName)) {
    return pool.find((p) => p.kind === 'caffeine_gel' || p.caffeineMg > 0) || null;
  }
  if (/粉|壶|mix|drink/i.test(rawName)) {
    const mix = pool.find((p) => p.kind === 'drink_mix');
    if (mix) return mix;
  }
  if (/棒|bar|solid/i.test(rawName)) {
    const bar = pool.find((p) => p.kind === 'solid_bar');
    if (bar) return bar;
  }
  if (/高碳|beta|high.?carb/i.test(rawName)) {
    const hc = pool.find((p) => p.kind === 'high_carb_gel');
    if (hc) return hc;
  }
  if (/等渗|胶|iso|gel/i.test(rawName)) {
    const iso = pool.find((p) => p.kind === 'isotonic_gel') || pool.find((p) => p.kind === 'high_carb_gel');
    if (iso) return iso;
  }
  return null;
}

function parseMinuteFromLabel(label: string): number | null {
  const s = String(label || '').trim();
  if (!s) return null;
  if (/全程|all\s*ride|throughout/i.test(s)) return null;
  if (/开骑前|热身前|pre[-\s]*ride|before/i.test(s)) return 0;
  const m = s.match(/(\d+(?:\.\d+)?)/);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

function normalizeShortMinuteLabel(raw: string, isEn: boolean): string {
  const s = String(raw || '').trim();
  if (/全程|all\s*ride|throughout/i.test(s)) return isEn ? 'All ride' : '全程';
  if (/开骑前|热身前|pre[-\s]*ride|before/i.test(s)) {
    const m = s.match(/(\d+)/);
    return isEn ? `Pre-ride${m ? ` ${m[1]}'` : ''}` : `开骑前${m ? ` ${m[1]}'` : ''}`;
  }
  const m = s.match(/(\d+(?:\.\d+)?)/);
  if (m) return `${m[1]}'`;
  return s.slice(0, 12);
}

function extractFirstJsonObject(raw: string): Record<string, unknown> | null {
  let cleaned = String(raw || '').trim();
  cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

export interface LlmValidationParams {
  rawText: string;
  pool: CustomFuelProduct[];
  structure: AnalyzedWorkoutStructure;
  targetHighG?: number;
  maxSafeCarbG: number;
  bottles: number;
  fluidMl: number;
  baseSodiumMg: number;
  usingDefaultPantry: boolean;
  sourceLabel: string;
  locale: 'zh' | 'en';
  dietaryConstraints?: WorkoutFuelingDietaryConstraints;
  hasNonCaffeineOption?: boolean;
}

/**
 * Fault-tolerant parser & physiological validator for LLM JSON output.
 * Returns `null` on invalid JSON or unsafe output so caller falls back deterministically.
 */
export function parseAndValidateLlmFuelingJson(
  params: LlmValidationParams
): WorkoutFuelingPlan | null {
  const obj = extractFirstJsonObject(params.rawText);
  if (!obj) return null;

  const isEn = params.locale === 'en';
  const rawPack = Array.isArray(obj.packItems) ? obj.packItems : [];
  if (rawPack.length === 0) return null;

  // Match every LLM-selected product back to real candidate specs (zero hallucinated nutrition math)
  const disallowCaffeine =
    params.structure.isPureLowIntensityAerobic ||
    (Boolean(params.dietaryConstraints?.avoidCaffeine) && params.hasNonCaffeineOption !== false);
  const countsById = new Map<string, { product: CustomFuelProduct; count: number }>();
  for (const entry of rawPack.slice(0, 6)) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Record<string, unknown>;
    const rawName = String(item.name || '');
    const rawKind = typeof item.kind === 'string' ? item.kind : undefined;
    const qty = Math.max(0, Math.min(8, Math.round(Number(item.count) || 0)));
    if (qty <= 0) continue;
    // Reject hallucinated caffeine items immediately before fuzzy matching
    if (disallowCaffeine && (rawKind === 'caffeine_gel' || /咖啡因|caff?/i.test(rawName))) {
      return null;
    }
    const matched = matchCandidateProduct(rawName, rawKind, params.pool);
    if (!matched) continue;
    // Hard guard: no caffeine on pure Z1/Z2 low-intensity aerobic rides OR caffeine-sensitive riders when non-caf alternatives exist
    if (disallowCaffeine && (matched.kind === 'caffeine_gel' || matched.caffeineMg > 0)) {
      return null;
    }
    const existing = countsById.get(matched.id);
    if (existing) {
      existing.count = Math.min(8, existing.count + qty);
    } else {
      countsById.set(matched.id, { product: matched, count: qty });
    }
  }

  if (countsById.size === 0) return null;

  const packItems: WorkoutFuelingPackItem[] = [];
  let totalCarbG = 0;
  let totalSodiumMg = 0;
  let totalCaffeineMg = 0;

  const kindOrder: Record<CustomFuelProduct['kind'], number> = {
    drink_mix: 0,
    solid_bar: 1,
    isotonic_gel: 2,
    high_carb_gel: 3,
    caffeine_gel: 4,
  };
  const sortedEntries = Array.from(countsById.values()).sort(
    (a, b) => kindOrder[a.product.kind] - kindOrder[b.product.kind]
  );

  for (const { product, count } of sortedEntries) {
    const carbG = count * product.carbG;
    const sodiumMg = count * product.sodiumMg;
    const caffeineMg = count * product.caffeineMg;
    totalCarbG += carbG;
    totalSodiumMg += sodiumMg;
    totalCaffeineMg += caffeineMg;
    packItems.push({
      name: product.name,
      kind: product.kind,
      count,
      carbG,
      sodiumMg,
      caffeineMg,
    });
  }

  // Enforce strict physiological carb & caffeine ceilings
  if (totalCaffeineMg > MAX_SAFE_CAFFEINE_MG) return null;
  if (params.structure.isPureLowIntensityAerobic && totalCaffeineMg > 0) return null;
  if (
    params.dietaryConstraints?.avoidCaffeine &&
    params.hasNonCaffeineOption !== false &&
    totalCaffeineMg > 0
  ) {
    return null;
  }
  const maxCarbAllowed =
    params.structure.durationMin < 65
      ? Math.max(40, Math.min(params.maxSafeCarbG, 45))
      : Math.max(
          45,
          Math.min(
            params.maxSafeCarbG + 5,
            (params.targetHighG ?? params.maxSafeCarbG) + 8
          )
        );
  if (totalCarbG < 15 || totalCarbG > maxCarbAllowed) return null;

  // Validate and valley-snap timeline rows
  const rawTimeline = Array.isArray(obj.timeline) ? obj.timeline : [];
  const timeline: WorkoutFuelingTimelineStep[] = [];
  const usedMinutes: number[] = [];

  for (const rawRow of rawTimeline.slice(0, 6)) {
    if (!rawRow || typeof rawRow !== 'object') continue;
    const row = rawRow as Record<string, unknown>;
    const rawMinLabel = String(row.minuteLabel || '').trim();
    let minuteLabel = normalizeShortMinuteLabel(rawMinLabel, isEn);
    let phaseAnchor = String(row.phaseAnchor || '').trim().slice(0, 48);
    const itemText = String(row.itemText || '').trim().slice(0, 56);
    if (!minuteLabel || !itemText) continue;

    const isAllRide = /全程|all\s*ride|throughout/i.test(minuteLabel);
    // Reject dumping 2+ energy gels/bars at the exact same timestamp (must be staggered)
    if (!isAllRide && /(?:胶|gel|棒|bar).*[×x*]\s*[2-9]/i.test(itemText)) {
      return null;
    }

    const isCaf =
      Boolean(row.isCaffeine) ||
      /咖啡因|caff?/i.test(itemText) ||
      (totalCaffeineMg > 0 && /caf/i.test(phaseAnchor));
    if (disallowCaffeine && isCaf) {
      return null;
    }
    const parsedMin = parseMinuteFromLabel(minuteLabel);

    if (parsedMin !== null && !isAllRide) {
      // Snap any minute that mistakenly lands inside a >=90% FTP interval back to a real recovery valley!
      if (isMinuteInsideHardEffort(parsedMin, params.structure.segments, 0.9)) {
        const snapped = snapMinuteToRecoveryValley(parsedMin, params.structure, params.locale, {
          isCaffeine: isCaf,
          usedMinutes,
        });
        minuteLabel = snapped.minuteLabel;
        phaseAnchor = snapped.phaseAnchor;
        usedMinutes.push(snapped.minute);
      } else {
        usedMinutes.push(parsedMin);
      }
    }

    // Keep phaseAnchor consistent with pre-ride label (never say "warmup end" for pre-ride)
    if (/开骑前|pre[-\s]*ride/i.test(minuteLabel) && /热身末|warmup\s*end/i.test(phaseAnchor)) {
      phaseAnchor = isEn
        ? 'Pre-ride load (~20–30m ahead of main block)'
        : '开骑前预充（主间歇前约 20–30m 达峰）';
    }

    const rowCarb = Math.max(0, Math.min(200, Math.round(Number(row.carbG) || 0)));
    timeline.push({
      minuteLabel,
      phaseAnchor: phaseAnchor || (isAllRide ? (isEn ? 'Sip every 15 min' : '每 15 分钟小口补水') : isEn ? 'Recovery valley' : '组间恢复谷'),
      itemText,
      carbG: rowCarb,
      ...(isCaf ? { isCaffeine: true, caffeineMg: totalCaffeineMg > 0 ? Math.min(totalCaffeineMg, 100) : undefined } : {}),
    });
  }

  if (timeline.length === 0) return null;

  const btlRaw = Number(obj.bottles);
  const bottles =
    Number.isFinite(btlRaw) && btlRaw >= 0.5 && btlRaw <= 10
      ? Math.round(btlRaw * 2) / 2
      : params.bottles;
  const fluidMl = Math.round(bottles * 500);
  const btlText = formatBottleNum(bottles);

  // Ensure an all-ride bottle/drink-mix hydration row is always present
  const hasAllRideRow = timeline.some((r) => /全程|all\s*ride|throughout/i.test(r.minuteLabel));
  if (!hasAllRideRow && timeline.length < 6) {
    const mixItem = packItems.find((i) => i.kind === 'drink_mix');
    timeline.push({
      minuteLabel: isEn ? 'All ride' : '全程',
      phaseAnchor: isEn ? 'Sip every 15 min' : '每 15 分钟小口补水',
      itemText: mixItem
        ? isEn
          ? `${mixItem.name} ×${mixItem.count} (${btlText} ${bottles === 1 ? 'btl' : 'btls'})`
          : `${mixItem.name} ${mixItem.count}${getFuelUnitLabel('drink_mix', mixItem.count, params.locale)}（${btlText} 壶）`
        : isEn
          ? `${btlText} ${bottles === 1 ? 'btl' : 'btls'} water / electrolytes`
          : `${btlText} 壶水 / 电解质`,
      carbG: mixItem ? mixItem.carbG : 0,
    });
  }

  let rawRationale = String(obj.rationale || '').replace(/\s+/g, ' ').trim();
  // Keep any cited total carb number in rationale strictly consistent with real summed totalCarbG
  rawRationale = rawRationale.replace(
    /((?:总碳水|合计|共|total\s*carbs?)\s*(?:约|~|≈)?\s*)(\d{2,3})(\s*g)/gi,
    (full, prefix: string, numStr: string, unit: string) =>
      Math.abs(Number(numStr) - totalCarbG) > 5 ? `${prefix}${totalCarbG}${unit}` : full
  );
  const rationale =
    rawRationale.length >= 12
      ? rawRationale.slice(0, 120)
      : isEn
        ? `${totalCarbG}g carbs across ${btlText} bottles timed to recovery valleys.`
        : `结合课表功率结构配齐 ${totalCarbG}g 碳水与 ${btlText} 壶补水，摄入卡在恢复谷。`;

  const packPrefix = packItems
    .map((it) => {
      const unit = getFuelUnitLabel(it.kind, it.count, params.locale);
      return `${it.count} ${unit} ${it.name}`;
    })
    .join(' + ');
  const packSummary = isEn
    ? `${packPrefix} · ${totalCarbG}g carbs · ${btlText} ${bottles === 1 ? 'btl' : 'btls'}`
    : `${packPrefix} · ${totalCarbG}g 碳水 · ${btlText} 壶`;

  const appliedConstraints = buildAppliedConstraintLabels(params.dietaryConstraints, params.locale);
  const caffeineSafetyNote =
    params.dietaryConstraints?.avoidCaffeine && totalCaffeineMg > 0
      ? isEn
        ? 'Caffeine-sensitive: swap to caffeine-free gel'
        : '你有咖啡因敏感记录，建议补入无咖啡因胶替换'
      : totalCaffeineMg > 0
        ? isEn
          ? 'Swap to caffeine-free after 19:00'
          : '19:00 后训练可换无咖啡因胶'
        : null;

  return {
    needsCarbs: true,
    usingDefaultPantry: params.usingDefaultPantry,
    sourceLabel: params.sourceLabel,
    packItems,
    packSummary,
    totalCarbG,
    bottles,
    fluidMl,
    sodiumMg: totalSodiumMg > 0 ? totalSodiumMg : params.baseSodiumMg,
    caffeineMg: totalCaffeineMg,
    timeline: timeline.slice(0, 6),
    rationale,
    caffeineSafetyNote,
    ...(appliedConstraints.length > 0 ? { appliedConstraints } : {}),
    cached: false,
    live: true,
  };
}

function buildFuelingPrompt(params: {
  workout: FuelingWorkoutInput;
  structure: AnalyzedWorkoutStructure;
  ftpBucket: number;
  weightBucket: number;
  pool: CustomFuelProduct[];
  targetLowG: number;
  targetHighG: number;
  maxSafeCarbG: number;
  bottles: number;
  fluidMl: number;
  sodiumMg: number;
  baselineSummary: string;
  locale: 'zh' | 'en';
  dietaryConstraints?: WorkoutFuelingDietaryConstraints;
}): { system: string; user: string } {
  const isEn = params.locale === 'en';
  const poolText = params.pool
    .map(
      (p) =>
        `- ${p.name} (kind=${p.kind}, carb=${p.carbG}g, sodium=${p.sodiumMg}mg, caffeine=${p.caffeineMg}mg)`
    )
    .join('\n');

  const segmentText =
    params.structure.segments.length > 0
      ? isEn
        ? params.structure.compressedTimelineEn
        : params.structure.compressedTimelineZh
      : isEn
        ? `No block detail (${params.structure.durationMin}m avg IF ${Math.round(params.structure.ifPct * 100)}%)`
        : `无分段明细（总时长 ${params.structure.durationMin}m，平均 IF ${Math.round(params.structure.ifPct * 100)}%）`;

  if (isEn) {
    return {
      system: [
        'You are a pro cycling sports nutritionist generating a compact, hyper-specific on-bike fueling schedule.',
        EN_ONLY_GUARD,
        'Return STRICT JSON ONLY (no markdown prose outside JSON) with schema:',
        '{"packItems":[{"name":"exact name from pool","kind":"isotonic_gel|high_carb_gel|caffeine_gel|drink_mix|solid_bar","count":1}],"bottles":1.5,"timeline":[{"minuteLabel":"Pre-ride 10\'","phaseAnchor":"Pre-ride (~20-30m before #1)","itemText":"Caffeine Gel ×1","carbG":25,"isCaffeine":true}],"rationale":"20-45 words explaining the combo and timing anchor"}',
        'Hard rules:',
        '1. ONLY select items from the Candidate Pool verbatim (exact name & kind).',
        '2. Keep minuteLabel ultra-short ("Pre-ride 10\'", "25\'", "42\'", "All ride") — put phase descriptions strictly in phaseAnchor. Never label "Pre-ride" as "Warmup end".',
        '3. ONE gel/bar per timeline row (always ×1). Stagger multiple gels evenly across the ride (e.g. 25\', 55\') — NEVER dump ×2 gels at once.',
        '4. Stay close to the target carb midpoint and NEVER exceed GI ceiling or 200mg total caffeine.',
        '5. High-intensity workouts (threshold / VO2max / anaerobic / sprint / hill race sim): include 1 caffeine gel if in pool, timed 20–30 min BEFORE the main hard interval ("Pre-ride 10\'" if first interval starts within 20 min).',
        '6. Pure Z1/Z2 steady aerobic workouts: NEVER include caffeine gel (caffeine=0).',
        '7. Solid bars ONLY for rides >= 150m.',
        '8. EVERY gel/bar timing MUST land in warmup end or a Z1/Z2 recovery valley BETWEEN intervals — NEVER inside a >=90% FTP interval.',
        '9. Include one "All ride" hydration / drink-mix row ("Sip every 15 min"). Zero fluff.',
      ].join('\n'),
      user: [
        `Workout: ${params.workout.name} | category=${params.workout.category} | duration=${params.structure.durationMin}m | IF=${Math.round(params.structure.ifPct * 100)}%`,
        `Rider: FTP≈${params.ftpBucket}W | weight≈${params.weightBucket}kg`,
        `Blocks timeline: ${segmentText}`,
        `Physiological bounds: target ${params.targetLowG}–${params.targetHighG}g carbs (GI ceiling ${params.maxSafeCarbG}g), ~${params.bottles} bottles (${params.fluidMl}ml), ~${params.sodiumMg}mg sodium`,
        `Baseline mix: ${params.baselineSummary}`,
        `Candidate Pool:\n${poolText}`,
        `Pure low-intensity aerobic? ${params.structure.isPureLowIntensityAerobic ? 'YES (NO caffeine!)' : 'NO'}`,
        ...(params.dietaryConstraints && params.dietaryConstraints.notesEn.length > 0
          ? [
              `CoachBrain Rider Dietary Constraints (STRICT — weave key adaptation into rationale): ${params.dietaryConstraints.notesEn.join('; ')}`,
            ]
          : []),
      ].join('\n'),
    };
  }

  return {
    system: [
      '你是职业车队运动营养师，针对单节骑行课表的功率结构给出高信息量、可直接照着吃的「多胶组合与组间吃胶时机」JSON 处方。',
      '只输出严格 JSON（禁止输出多余解释文字或 Markdown 标题），格式如下：',
      '{"packItems":[{"name":"必须原样取自候选池的名称","kind":"isotonic_gel|high_carb_gel|caffeine_gel|drink_mix|solid_bar","count":1}],"bottles":1.5,"timeline":[{"minuteLabel":"开骑前 10\'","phaseAnchor":"开骑前预充（进第1组阈值前约20m达峰）","itemText":"咖啡因能量胶 ×1","carbG":25,"isCaffeine":true}],"rationale":"25-55字纯干货，点明为什么这么组合与卡点；含咖啡因顺带极简提一句晚间可换无咖啡因"}',
      '铁律：',
      '1. packItems 只能原样选用「候选补给池」里列出的单品，严禁编造池外品牌或规格。',
      '2. minuteLabel 必须极短（仅写如 "开骑前 10\'"、"25\'"、"42\'"、"全程"），阶段描述全部放进 phaseAnchor；严禁把 "开骑前 10\'" 写成 "热身末"。',
      '3. 每行时间点只能吃 1 根胶/棒（始终写 ×1），多根胶必须错峰分散排在不同恢复谷或稳态段（如 25\'、55\'），严禁一次性连吃 ×2 根！',
      '4. 总碳水优先贴近目标区间中值，严禁超过生理上限；<65m 短课最多 1 根胶（或 1 份碳水粉，合计 ≤45g）；总咖啡因绝不超过 200mg。',
      '5. 咖啡因智能介入：含高强度间歇（阈值/甜区后程/VO2max/无氧冲刺/爬坡赛模拟）且池内有咖啡因胶时，搭配 1 根咖啡因胶（超长高强最多不超 200mg），按血药 25–35 分钟达峰规律卡在核心主间歇开始前 20–30 分钟（热身短于 20 分钟时排「开骑前 10\'」）。',
      '6. 纯 Z1/Z2 稳态低强度有氧课严禁排咖啡因胶，只用等渗胶/碳水粉，且 phaseAnchor 只写稳态描述（如“Z2 稳态巡航中段”），勿提“第1组”或“恢复谷”。',
      '7. 固态能量棒仅限 >=150m 超长距离耐力课前半程使用。',
      '8. 所有胶/棒的摄入点必须精准卡在「热身末段」或「两组间歇之间的 Z1/Z2 恢复谷」，严禁排在 >=90% FTP 间歇正中间！phaseAnchor 必须写出真实阶段锚点（如“第1组阈值后 Z1 恢复谷”）。',
      '9. timeline 末尾固定附一行 minuteLabel="全程"、phaseAnchor="每 15 分钟小口补水" 的水壶/碳水粉补水行。严禁任何营销废话或操作说明书式提示。',
    ].join('\n'),
    user: [
      `课表：${params.workout.name} | 分类=${params.workout.category} | 时长=${params.structure.durationMin}m | IF=${Math.round(params.structure.ifPct * 100)}%`,
      `车手分桶：FTP≈${params.ftpBucket}W | 体重≈${params.weightBucket}kg`,
      `功率结构时间轴：${segmentText}`,
      `生理约束边界：目标总碳水 ${params.targetLowG}–${params.targetHighG}g（上限 ${params.maxSafeCarbG}g），约 ${params.bottles} 壶（${params.fluidMl}ml），基准钠约 ${params.sodiumMg}mg`,
      `本地参考组合：${params.baselineSummary}`,
      `候选补给池：\n${poolText}`,
      `是否纯 Z1/Z2 低强度有氧课：${params.structure.isPureLowIntensityAerobic ? '是（严禁咖啡因胶！）' : '否'}`,
      ...(params.dietaryConstraints && params.dietaryConstraints.notesZh.length > 0
        ? [
            `私教大脑个人饮食与体感约束（最高优先级遵守，并在 rationale 中简洁点出依据）：${params.dietaryConstraints.notesZh.join('；')}`,
          ]
        : []),
    ].join('\n'),
  };
}

export interface ResolveWorkoutFuelingParams {
  workout: FuelingWorkoutInput;
  ftp?: number;
  weightKg?: number;
  pantryItems?: CustomFuelProduct[];
  usingDefaultPantry?: boolean;
  locale?: 'zh' | 'en';
  clientIp?: string;
  /** Global CoachBrain state (read-only) for personal caffeine/GI/fructose/lactose/evening/fat-loss constraints */
  coachBrain?: CoachBrainState | null;
  legacyMemory?: CoachMemoryProfile | null;
  nutritionGoal?: NutritionGoal | null;
  dietaryConstraints?: WorkoutFuelingDietaryConstraints;
  /** Optional dependency injection for deterministic unit tests */
  llmCaller?: typeof callStepFunChat;
}

export async function resolveWorkoutFuelingPlan(
  params: ResolveWorkoutFuelingParams
): Promise<WorkoutFuelingPlan> {
  const locale = params.locale === 'en' ? 'en' : 'zh';
  const ftp = Math.max(80, Math.min(600, Number(params.ftp) || 200));
  const weightKg = Math.max(35, Math.min(130, Number(params.weightKg) || 65));
  const ftpBucket = bucketFtpWatts(ftp);
  const weightBucket = bucketWeightKg(weightKg);

  const dietaryConstraints =
    params.dietaryConstraints ||
    extractFuelingDietaryConstraints({
      coachBrain: params.coachBrain,
      legacyMemory: params.legacyMemory,
      nutritionGoal: params.nutritionGoal,
    });
  const appliedConstraints = buildAppliedConstraintLabels(dietaryConstraints, locale);

  const structure = analyzeWorkoutStructure(params.workout);
  const base = calculateOnBikeFueling({
    workout: params.workout,
    ftp: ftpBucket,
    weightKg: weightBucket,
    gelSpec: '25g',
    locale,
  });

  const cleanUserPantry = sanitizeFuelPantry(params.pantryItems || []);
  const { pool, usingDefaultPantry, sourceLabel, hasNonCaffeineOption } =
    resolveEffectiveFuelingCandidates({
      pantry: cleanUserPantry,
      usingDefaultPantry: params.usingDefaultPantry,
      locale,
      structure,
      dietaryConstraints,
    });

  const cacheKey = computeFuelingPlanCacheKey({
    workout: params.workout,
    structure,
    ftp: ftpBucket,
    weightKg: weightBucket,
    pool,
    usingDefaultPantry,
    locale,
    dietaryConstraints,
  });

  // 1) Short / easy hydration-only workouts -> 0 LLM tokens, instant return
  if (!base.needsCarbs || structure.durationSec <= 0) {
    const hydrationPlan = buildLocalWorkoutFuelingPlan({
      workout: params.workout,
      ftp: ftpBucket,
      weightKg: weightBucket,
      pantry: cleanUserPantry,
      usingDefaultPantry,
      locale,
      dietaryConstraints,
    });
    return { ...hydrationPlan, cached: false, live: false, cacheKey };
  }

  // 2) Layer-1 in-memory LRU cache (<0.1ms, never rate-limited)
  const memHit = getFromMemoryCache(cacheKey);
  if (memHit) {
    return {
      ...memHit,
      usingDefaultPantry,
      sourceLabel,
      ...(appliedConstraints.length > 0 ? { appliedConstraints } : {}),
      cached: true,
      cacheKey,
    };
  }

  // 3) Layer-2 SQLite persistent cache (<3ms, survives restarts, never rate-limited)
  const sqliteRaw = readFuelingPlanCache(cacheKey);
  if (sqliteRaw) {
    try {
      const parsed = JSON.parse(sqliteRaw) as WorkoutFuelingPlan;
      if (parsed && parsed.timeline?.length > 0 && Array.isArray(parsed.packItems)) {
        const hydratedHit: WorkoutFuelingPlan = {
          ...parsed,
          usingDefaultPantry,
          sourceLabel,
          ...(appliedConstraints.length > 0 ? { appliedConstraints } : {}),
          cached: true,
          cacheKey,
        };
        setMemoryCache(cacheKey, hydratedHit);
        return hydratedHit;
      }
    } catch {
      // ignore corrupted cache row and regenerate
    }
  }

  // 4) In-flight deduplication (10 concurrent clicks on cold cache = 1 LLM call)
  const inflight = inflightRequests.get(cacheKey);
  if (inflight) {
    const shared = await inflight;
    return { ...shared, cached: true, cacheKey };
  }

  // Deterministic baseline & fallback (always safe, block-aware, recovery-valley snapped)
  const localFallback = buildLocalWorkoutFuelingPlan({
    workout: params.workout,
    ftp: ftpBucket,
    weightKg: weightBucket,
    pantry: cleanUserPantry,
    usingDefaultPantry,
    locale,
    dietaryConstraints,
  });

  // Defensive Strava API compliance guard: never send any Strava-derived payload to external LLM.
  if ((params.workout as { isStravaDerived?: boolean })?.isStravaDerived === true) {
    return { ...localFallback, cached: false, live: false, cacheKey };
  }

  // 5) Mild IP rate limit strictly on cache misses so bots can't burn LLM quota
  if (!params.llmCaller && !checkMissRateLimit(params.clientIp || 'anon')) {
    return { ...localFallback, cached: false, live: false, cacheKey };
  }

  const work = (async (): Promise<WorkoutFuelingPlan> => {
    const mix = planMultiGelMix({
      workout: params.workout,
      pantry: pool,
      ftp: ftpBucket,
      weightKg: weightBucket,
      locale,
      avoidCaffeine: dietaryConstraints.avoidCaffeine,
      giSensitive: dietaryConstraints.giSensitive || dietaryConstraints.fructoseSensitive,
    });
    const hours = Math.max(0.5, structure.durationSec / 3600);
    const targetLowG = Math.max(20, Math.round(Math.min(mix.targetCarbG, base.targetLowGPerHour * hours)));
    const targetHighG =
      structure.durationMin < 65
        ? Math.min(40, Math.max(targetLowG, Math.round(mix.targetCarbG + 5)))
        : Math.max(
            targetLowG,
            Math.round(Math.min(mix.maxSafeCarbG, Math.max(mix.targetCarbG + 10, base.targetHighGPerHour * hours)))
          );

    const { system, user } = buildFuelingPrompt({
      workout: params.workout,
      structure,
      ftpBucket,
      weightBucket,
      pool,
      targetLowG,
      targetHighG,
      maxSafeCarbG: mix.maxSafeCarbG,
      bottles: mix.bottles,
      fluidMl: mix.fluidMl,
      sodiumMg: base.sodiumMg,
      baselineSummary: localFallback.packSummary,
      locale,
      dietaryConstraints,
    });

    const caller = params.llmCaller || callStepFunChat;
    const llmResp = await caller({
      system,
      user,
      maxTokens: 700,
      timeoutMs: 12000,
      reasoningEffort: 'low',
    });

    if (llmResp.live && llmResp.text) {
      const validated = parseAndValidateLlmFuelingJson({
        rawText: llmResp.text,
        pool,
        structure,
        targetHighG,
        maxSafeCarbG: mix.maxSafeCarbG,
        bottles: mix.bottles,
        fluidMl: mix.fluidMl,
        baseSodiumMg: base.sodiumMg,
        usingDefaultPantry,
        sourceLabel,
        locale,
        dietaryConstraints,
        hasNonCaffeineOption,
      });
      if (validated) {
        const persisted: WorkoutFuelingPlan = { ...validated, cached: false, live: true, cacheKey };
        setMemoryCache(cacheKey, persisted);
        writeFuelingPlanCache(cacheKey, JSON.stringify(persisted), MAX_MEMORY_CACHE_ENTRIES);
        return persisted;
      }
    }

    // Never cache fallback outputs so transient LLM issues self-heal on next request
    return { ...localFallback, cached: false, live: false, cacheKey };
  })();

  inflightRequests.set(cacheKey, work);
  try {
    return await work;
  } finally {
    inflightRequests.delete(cacheKey);
  }
}
