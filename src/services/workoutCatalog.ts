import { Workout, WorkoutBlock, previewBarsToBlocks } from '../types';
import { offlineCache } from './offlineCache';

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

function mapRawCatalogList(rawList: IndexedWorkoutRaw[]): Workout[] {
  return rawList.map((item) => ({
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
}

/**
 * Load lightweight catalog index (~83KB gzipped) with IndexedDB Stale-While-Revalidate fallback.
 */
export async function loadWorkoutCatalogIndex(): Promise<Workout[]> {
  if (cachedIndex) return cachedIndex;

  const fetchNetwork = async (): Promise<Workout[]> => {
    const resp = await fetch('/data/workouts-index.json');
    if (!resp.ok) {
      throw new Error(`加载课表索引失败 (${resp.status})`);
    }
    const rawList: IndexedWorkoutRaw[] = await resp.json();
    const mapped = mapRawCatalogList(rawList);
    cachedIndex = mapped;
    offlineCache.saveCatalogWorkouts(mapped);
    return mapped;
  };

  const idbCached = await offlineCache.readCatalogWorkouts().catch(() => null);
  if (idbCached && idbCached.length > 0) {
    cachedIndex = idbCached;
    // Refresh silently in background so catalog updates still propagate
    void fetchNetwork().catch(() => {});
    return idbCached;
  }

  return fetchNetwork();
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
