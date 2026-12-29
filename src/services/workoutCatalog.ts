import { Workout, WorkoutBlock, previewBarsToBlocks } from '../types';

interface IndexedWorkoutRaw {
  id: string;
  name: string;
  description: string;
  category: string;
  source: string;
  sportType: string;
  tags: string[];
  intensity_tags?: string[];
  author: string;
  duration_seconds: number;
  normalized_power_pct: number;
  chunk: string;
  preview_bars: [number, number, number, number][];
}

interface ChunkDetailEntry {
  description: string;
  blocks: WorkoutBlock[];
}

let cachedIndex: Workout[] | null = null;
const chunkCache = new Map<string, Record<string, ChunkDetailEntry>>();

/**
 * Load lightweight catalog index (~83KB gzipped) instead of 3.24MB monolithic JSON.
 */
export async function loadWorkoutCatalogIndex(): Promise<Workout[]> {
  if (cachedIndex) return cachedIndex;
  const resp = await fetch('/data/workouts-index.json');
  if (!resp.ok) {
    throw new Error(`加载课表索引失败 (${resp.status})`);
  }
  const rawList: IndexedWorkoutRaw[] = await resp.json();
  cachedIndex = rawList.map((item) => ({
    id: item.id,
    name: item.name,
    description: item.description,
    category: item.category,
    source: item.source,
    sportType: item.sportType,
    tags: item.tags,
    intensity_tags: item.intensity_tags,
    author: item.author,
    duration_seconds: item.duration_seconds,
    normalized_power_pct: item.normalized_power_pct,
    blocks: [],
    raw_zwo_file: '',
    chunk: item.chunk,
    preview_bars: item.preview_bars,
  }));
  return cachedIndex;
}

/**
 * Resolve full blocks & full description for a workout on demand.
 */
export async function hydrateWorkoutDetail(workout: Workout): Promise<Workout> {
  if (workout.blocks && workout.blocks.length > 0) return workout;
  if (!workout.chunk) {
    if (workout.preview_bars && workout.preview_bars.length > 0) {
      return { ...workout, blocks: previewBarsToBlocks(workout.preview_bars) };
    }
    return workout;
  }

  let chunkData = chunkCache.get(workout.chunk);
  if (!chunkData) {
    const resp = await fetch(`/data/chunks/${workout.chunk}.json`);
    if (!resp.ok) {
      throw new Error(`加载课表详情分片失败 (${resp.status})`);
    }
    chunkData = await resp.json();
    chunkCache.set(workout.chunk, chunkData!);
  }

  const detail = chunkData?.[workout.id];
  if (!detail) {
    return workout.preview_bars
      ? { ...workout, blocks: previewBarsToBlocks(workout.preview_bars) }
      : workout;
  }

  return {
    ...workout,
    description: workout.hasCoachNote
      ? workout.description
      : detail.description || workout.description,
    blocks: detail.blocks,
  };
}
