/**
 * Pure workout-to-activity completion matcher & reversible state reconciler.
 * Shared across BFF persistence (`store.ts`, `server/index.ts`, `overseasRelay.ts`),
 * `calendarEngine.ts`, and Dashboard slot resolution so frontend & backend never diverge.
 */
import type { ActivityRecord, ScheduledWorkoutItem, Workout } from '../types.ts';

const GENERIC_ASCII_TOKENS = new Set([
  'zwift',
  'intervals',
  'icu',
  'garmin',
  'wahoo',
  'coros',
  'strava',
  'ride',
  'virtual',
  'virtualride',
  'indoor',
  'outdoor',
  'trainer',
  'workout',
  'easy',
  'recovery',
  'active',
  'endurance',
  'tempo',
  'threshold',
  'sweetspot',
  'sweet',
  'spot',
  'vo2',
  'vo2max',
  'anaerobic',
  'sprint',
  'base',
  'build',
  'peak',
  'taper',
  'zone',
  'min',
  'mins',
  'hr',
  'hrs',
  'hour',
  'hours',
  'day',
  'week',
  'plan',
  'session',
  'cyclinghub',
]);

const GENERIC_CJK_TOKENS = new Set([
  '轻松',
  '恢复',
  '轻松恢复',
  '主动恢复',
  '排酸',
  '有氧',
  '基础',
  '耐力',
  '有氧耐力',
  '节奏',
  '甜区',
  '阈值',
  '高摄氧',
  '无氧',
  '冲刺',
  '间歇',
  '骑行',
  '户外',
  '室内',
  '训练',
  '课表',
  '计划',
  '功率',
  '动态',
  '调课',
  '动态调课',
  '替换',
  '复习',
  '热身',
  '冷身',
  '自由',
  '长骑',
  '短骑',
]);

export function estimateWorkoutLoadSimple(
  workout: Workout | undefined,
  ftp: number
): { durationSec: number; tss: number; kj: number } {
  if (!workout) return { durationSec: 0, tss: 0, kj: 0 };
  const safeFtp = Math.max(80, Math.min(600, ftp || 200));
  const durationSec = Math.max(0, Math.round(workout.duration_seconds || 0));
  const ifVal = Math.max(0.4, Math.min(1.3, Number(workout.normalized_power_pct) || 0.68));
  const tss = Math.round((durationSec * ifVal * ifVal) / 36);
  const avgWattsEst = safeFtp * ifVal * 0.92;
  const kj = Math.round((avgWattsEst * durationSec) / 1000);
  return { durationSec, tss, kj };
}

function stripPrefixes(raw: string): string {
  return raw
    .replace(/^(动态调课|调课|自定义|自建)[|｜:：\-\s]+/g, '')
    .replace(/^(zwift|intervals[._\-\s]*icu|mywhoosh|rouvy)[|｜:：\-_\s]+/gi, '')
    .trim();
}

function compactNormalize(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[\s·|｜\-_—:：/\\()（）[\]【】.,!?！？]+/g, '');
}

export function extractWorkoutCoreFragments(title?: string, workoutName?: string): {
  compactPhrases: string[];
  distinctiveTokens: string[];
} {
  const sources = Array.from(
    new Set(
      [title, workoutName]
        .map((s) => (typeof s === 'string' ? s.trim() : ''))
        .filter(Boolean)
    )
  );
  const compactPhrases = new Set<string>();
  const distinctiveTokens = new Set<string>();

  for (const src of sources) {
    const stripped = stripPrefixes(src);
    const fullCompact = compactNormalize(stripped);
    if (fullCompact.length >= 4) compactPhrases.add(fullCompact);

    // Also strip leading duration markers / generic labels to isolate the core suffix (e.g. "Aspen")
    const rawParts = stripped.split(/[\s·|｜\-_—:：/()（）[\]【】]+/).filter(Boolean);
    for (const part of rawParts) {
      const lower = part.toLowerCase();
      // Skip pure numbers or duration stamps like "45m", "60min", "2x20m", "90s", "1.5h"
      if (/^\d+(?:\.\d+)?(?:m|min|mins|s|sec|h|hr|hrs|w|km|tss|%)?$/i.test(lower)) continue;
      if (/^\d+[x×*]\d+(?:m|min|s|sec)?$/i.test(lower)) continue;
      if (/^z[1-7]$/i.test(lower)) continue;

      if (/[\u4e00-\u9fa5]/.test(lower)) {
        if (lower.length >= 2 && !GENERIC_CJK_TOKENS.has(lower)) {
          distinctiveTokens.add(lower);
        }
      } else if (/^[a-z0-9]+$/i.test(lower)) {
        if (lower.length >= 3 && !GENERIC_ASCII_TOKENS.has(lower)) {
          distinctiveTokens.add(lower);
        }
      } else if (lower.length >= 4) {
        const clean = compactNormalize(lower);
        if (clean.length >= 3 && !GENERIC_ASCII_TOKENS.has(clean)) {
          distinctiveTokens.add(clean);
        }
      }
    }
  }

  return {
    compactPhrases: Array.from(compactPhrases),
    distinctiveTokens: Array.from(distinctiveTokens),
  };
}

function matchesActivityName(
  activityName: string,
  title?: string,
  workoutName?: string
): boolean {
  if (!activityName) return false;
  const actLower = activityName.toLowerCase();
  const actCompact = compactNormalize(activityName);
  const { compactPhrases, distinctiveTokens } = extractWorkoutCoreFragments(title, workoutName);

  for (const phrase of compactPhrases) {
    if (phrase.length >= 4 && actCompact.includes(phrase)) return true;
  }
  for (const tok of distinctiveTokens) {
    if (actLower.includes(tok)) return true;
  }
  return false;
}

export function findBestActivityMatchForWorkout(params: {
  title?: string;
  workout?: Workout;
  dayActivities: ActivityRecord[];
  ftp: number;
  allowZeroDurationFallback?: boolean;
}): ActivityRecord | null {
  const { title, workout, dayActivities, ftp, allowZeroDurationFallback = false } = params;
  if (!dayActivities || dayActivities.length === 0) return null;

  const est = estimateWorkoutLoadSimple(workout, ftp);
  let best: ActivityRecord | null = null;
  let bestScore = -Infinity;

  for (const act of dayActivities) {
    if (!act || typeof act.id !== 'string') continue;
    const movingSec = Math.max(0, Number(act.movingSec || 0));
    const tss = Math.max(0, Number(act.tss || 0));

    const condName = movingSec >= 600 && matchesActivityName(act.name || '', title, workout?.name);
    const condDur = est.durationSec > 0 && movingSec >= est.durationSec * 0.55;
    const condTss = est.tss > 0 && tss >= est.tss * 0.55;
    const condZeroDurFallback = allowZeroDurationFallback && est.durationSec === 0;

    if (!condName && !condDur && !condTss && !condZeroDurFallback) continue;

    let score = 0;
    if (condName) score += 100;
    if (condDur) {
      const ratioDiff = Math.abs(movingSec - est.durationSec) / Math.max(60, est.durationSec);
      score += 40 - Math.min(40, ratioDiff * 40);
    }
    if (condTss) {
      const tssDiff = Math.abs(tss - est.tss) / Math.max(10, est.tss);
      score += 35 - Math.min(35, tssDiff * 35);
    }
    if (condZeroDurFallback && !condName) score += 1;

    if (
      score > bestScore ||
      (score === bestScore && movingSec > Number(best?.movingSec || 0))
    ) {
      bestScore = score;
      best = act;
    }
  }

  return best;
}

export interface ReconcileScheduledWorkoutsResult {
  reconciledCount: number;
  revertedCount: number;
  changed: boolean;
}

/**
 * Reconciles `state.scheduledWorkouts` against `state.activities` (idempotent & reversible):
 * - Marks `planned` items as `completed` + binds `completedActivityId` when a same-day ride matches.
 * - Reverts `completed` items that carry a deleted `completedActivityId` back to `planned`
 *   (or re-binds to another matching same-day ride if present).
 * - Never mutates `skipped` items or manually-completed items without `completedActivityId`.
 */
export function reconcileScheduledWorkoutsWithActivities(state: {
  activities?: ActivityRecord[];
  scheduledWorkouts?: ScheduledWorkoutItem[];
  profile?: { ftp?: number };
}): ReconcileScheduledWorkoutsResult {
  const scheduled = state.scheduledWorkouts;
  if (!Array.isArray(scheduled) || scheduled.length === 0) {
    return { reconciledCount: 0, revertedCount: 0, changed: false };
  }

  const acts = Array.isArray(state.activities) ? state.activities : [];
  const actsById = new Map<string, ActivityRecord>();
  const actsByDate = new Map<string, ActivityRecord[]>();
  for (const act of acts) {
    if (!act || typeof act.id !== 'string' || typeof act.date !== 'string') continue;
    actsById.set(act.id, act);
    const list = actsByDate.get(act.date) || [];
    list.push(act);
    actsByDate.set(act.date, list);
  }

  const ftp = Number(state.profile?.ftp) || 200;
  const nowIso = new Date().toISOString();
  let reconciledCount = 0;
  let revertedCount = 0;

  for (const item of scheduled) {
    if (!item || typeof item.date !== 'string') continue;
    const status = item.status || 'planned';
    if (status === 'skipped') continue;

    if (status === 'planned') {
      const best = findBestActivityMatchForWorkout({
        title: item.title,
        workout: item.workout,
        dayActivities: actsByDate.get(item.date) || [],
        ftp,
      });
      if (best) {
        item.status = 'completed';
        item.completedActivityId = best.id;
        item.updatedAt = nowIso;
        reconciledCount++;
      }
      continue;
    }

    // Reverse self-healing: completed items with a stale/deleted completedActivityId
    if (status === 'completed' && item.completedActivityId) {
      if (!actsById.has(item.completedActivityId)) {
        const replacement = findBestActivityMatchForWorkout({
          title: item.title,
          workout: item.workout,
          dayActivities: actsByDate.get(item.date) || [],
          ftp,
        });
        if (replacement) {
          item.completedActivityId = replacement.id;
          item.updatedAt = nowIso;
          reconciledCount++;
        } else {
          item.status = 'planned';
          item.completedActivityId = null;
          item.updatedAt = nowIso;
          revertedCount++;
        }
      }
    }
  }

  return {
    reconciledCount,
    revertedCount,
    changed: reconciledCount > 0 || revertedCount > 0,
  };
}
