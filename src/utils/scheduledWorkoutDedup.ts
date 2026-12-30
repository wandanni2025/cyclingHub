/**
 * Pure idempotent deduplication helpers for scheduled workouts.
 * Shared across BFF persistence (`store.ts`, `server/index.ts`, `calendarOps.ts`)
 * and frontend modals (`WorkoutModal.tsx`, `ScheduleWorkoutDialog.tsx`).
 */
import type { ScheduledWorkoutItem, Workout } from '../types.ts';

export function normalizeScheduledTitle(raw?: string | null): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

export function getScheduledWorkoutCanonicalId(
  item: Pick<ScheduledWorkoutItem, 'workoutId' | 'workout'> | { workoutId?: string; workout?: Pick<Workout, 'id'> | null }
): string {
  const fromObj = typeof item.workout?.id === 'string' ? item.workout.id.trim() : '';
  const fromField = typeof item.workoutId === 'string' ? item.workoutId.trim() : '';
  return fromObj || fromField;
}

export function isSameScheduledWorkout(
  a: Pick<ScheduledWorkoutItem, 'date' | 'status' | 'workoutId' | 'title'> & {
    workout?: Pick<Workout, 'id' | 'name'> | null;
  },
  b: Pick<ScheduledWorkoutItem, 'date' | 'status' | 'workoutId' | 'title'> & {
    workout?: Pick<Workout, 'id' | 'name'> | null;
  }
): boolean {
  if (!a || !b) return false;
  if (a.date !== b.date) return false;
  if (a.status === 'skipped' || b.status === 'skipped') return false;

  const idA = getScheduledWorkoutCanonicalId(a);
  const idB = getScheduledWorkoutCanonicalId(b);
  if (idA && idB) {
    return idA === idB;
  }
  const titleA = normalizeScheduledTitle(a.title || a.workout?.name || '');
  const titleB = normalizeScheduledTitle(b.title || b.workout?.name || '');
  return Boolean(titleA && titleB && titleA === titleB);
}

export function findMatchingScheduledWorkoutIndex(
  items: ScheduledWorkoutItem[],
  candidate: Pick<ScheduledWorkoutItem, 'date' | 'status' | 'workoutId' | 'title'> & {
    workout?: Pick<Workout, 'id' | 'name'> | null;
  }
): number {
  if (!Array.isArray(items) || candidate.status === 'skipped') return -1;
  return items.findIndex((existing) => existing && isSameScheduledWorkout(existing, candidate));
}

export function findScheduledWorkoutOnDate(
  items: ScheduledWorkoutItem[] | undefined,
  dateYmd: string,
  workout: Pick<Workout, 'id' | 'name'>
): ScheduledWorkoutItem | null {
  if (!Array.isArray(items) || !dateYmd) return null;
  const idx = findMatchingScheduledWorkoutIndex(items, {
    date: dateYmd,
    status: 'planned',
    workoutId: workout.id,
    workout,
    title: workout.name,
  });
  return idx >= 0 ? items[idx] : null;
}

function scoreScheduledItem(item: ScheduledWorkoutItem): number {
  let score = 0;
  if (item.status === 'completed') score += 100;
  if (item.icuSyncedWorkoutId) score += 20;
  if (item.completedActivityId) score += 10;
  if (Array.isArray(item.workout?.blocks) && item.workout.blocks.length > 0) score += 4;
  if (item.notes && item.notes.trim()) score += 2;
  return score;
}

function pickNewerIso(a?: string, b?: string): string {
  if (!a) return b || new Date().toISOString();
  if (!b) return a;
  return a >= b ? a : b;
}

function pickOlderIso(a?: string, b?: string): string {
  if (!a) return b || new Date().toISOString();
  if (!b) return a;
  return a <= b ? a : b;
}

export function mergeScheduledWorkoutPair(
  existing: ScheduledWorkoutItem,
  incoming: Partial<ScheduledWorkoutItem> & Pick<ScheduledWorkoutItem, 'date'>,
  nowIso: string = new Date().toISOString()
): ScheduledWorkoutItem {
  const existingCompleted = existing.status === 'completed';
  const incomingCompleted = incoming.status === 'completed';
  const status: ScheduledWorkoutItem['status'] =
    existingCompleted || incomingCompleted
      ? 'completed'
      : existing.status || incoming.status || 'planned';

  const existingHasBlocks = Boolean(existing.workout && Array.isArray(existing.workout.blocks) && existing.workout.blocks.length > 0);
  const incomingHasBlocks = Boolean(incoming.workout && Array.isArray(incoming.workout.blocks) && incoming.workout.blocks.length > 0);
  const mergedWorkout =
    existingHasBlocks
      ? existing.workout
      : incomingHasBlocks
        ? incoming.workout!
        : existing.workout || incoming.workout!;

  const existingNote = typeof existing.notes === 'string' ? existing.notes.trim() : '';
  const incomingNote = typeof incoming.notes === 'string' ? incoming.notes.trim() : '';
  let mergedNotes = existing.notes;
  if (incomingNote) {
    if (!existingNote) {
      mergedNotes = incomingNote;
    } else if (existingNote !== incomingNote) {
      mergedNotes = existingNote.includes(incomingNote)
        ? existingNote
        : incomingNote.includes(existingNote)
          ? incomingNote
          : `${existingNote}；${incomingNote}`.slice(0, 240);
    }
  }

  const icuSyncedWorkoutId = existing.icuSyncedWorkoutId || incoming.icuSyncedWorkoutId || undefined;
  const lastSyncedAt = existing.icuSyncedWorkoutId
    ? existing.lastSyncedAt || incoming.lastSyncedAt
    : incoming.lastSyncedAt || existing.lastSyncedAt;

  return {
    ...existing,
    workoutId: getScheduledWorkoutCanonicalId(existing) || getScheduledWorkoutCanonicalId(incoming) || existing.workoutId,
    workout: mergedWorkout,
    title: existing.title || incoming.title || mergedWorkout?.name || '结构化训练',
    notes: mergedNotes,
    status,
    completedActivityId: existing.completedActivityId ?? incoming.completedActivityId,
    icuSyncedWorkoutId,
    lastSyncedAt,
    lastExportedFormat: existing.lastExportedFormat || incoming.lastExportedFormat,
    createdAt: pickOlderIso(existing.createdAt, incoming.createdAt),
    updatedAt: nowIso,
  };
}

export function dedupeScheduledWorkouts(items: ScheduledWorkoutItem[]): {
  items: ScheduledWorkoutItem[];
  removedCount: number;
} {
  if (!Array.isArray(items) || items.length <= 1) {
    return { items: Array.isArray(items) ? items : [], removedCount: 0 };
  }

  const result: ScheduledWorkoutItem[] = [];
  let removedCount = 0;

  for (const current of items) {
    if (!current || typeof current !== 'object' || !current.date) {
      removedCount++;
      continue;
    }
    if (current.status === 'skipped') {
      result.push(current);
      continue;
    }
    const matchIdx = findMatchingScheduledWorkoutIndex(result, current);
    if (matchIdx < 0) {
      result.push(current);
      continue;
    }

    removedCount++;
    const existing = result[matchIdx];
    const currentScore = scoreScheduledItem(current);
    const existingScore = scoreScheduledItem(existing);
    const [primary, secondary] =
      currentScore > existingScore ||
      (currentScore === existingScore && (current.updatedAt || '') > (existing.updatedAt || ''))
        ? [current, existing]
        : [existing, current];

    result[matchIdx] = mergeScheduledWorkoutPair(
      primary,
      secondary,
      pickNewerIso(primary.updatedAt, secondary.updatedAt)
    );
  }

  if (removedCount > 0) {
    result.sort((a, b) => a.date.localeCompare(b.date));
  }
  return { items: result, removedCount };
}
