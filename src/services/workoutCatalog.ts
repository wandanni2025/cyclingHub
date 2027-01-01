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

const CATALOG_NET_TS_KEY = 'chub_catalog_net_ts_v1';
const CATALOG_REVALIDATE_TTL_MS = 12 * 3600_000;

/**
 * Zero-network local cache lookup (memory + IndexedDB) so the Homepage can
 * hydrate previously cached workouts in <10ms without firing any HTTP requests.
 */
export async function readCachedCatalogIndexOnly(): Promise<Workout[] | null> {
  if (cachedIndex && cachedIndex.length > 0) return cachedIndex;
  const idbCached = await offlineCache.readCatalogWorkouts().catch(() => null);
  if (idbCached && idbCached.length > 0) {
    cachedIndex = idbCached;
    return idbCached;
  }
  return null;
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
    try {
      localStorage.setItem(CATALOG_NET_TS_KEY, String(Date.now()));
    } catch {
      // ignore storage errors
    }
    return mapped;
  };

  const idbCached = await offlineCache.readCatalogWorkouts().catch(() => null);
  if (idbCached && idbCached.length > 0) {
    cachedIndex = idbCached;
    let lastNetAt = 0;
    try {
      lastNetAt = Number(localStorage.getItem(CATALOG_NET_TS_KEY) || 0);
    } catch {
      lastNetAt = 0;
    }
    if (!lastNetAt || Date.now() - lastNetAt > CATALOG_REVALIDATE_TTL_MS) {
      // Defer background catalog revalidation so it never competes with first-screen APIs
      window.setTimeout(() => {
        void fetchNetwork().catch(() => {});
      }, 10_000);
    }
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
