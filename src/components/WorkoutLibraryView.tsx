import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import type { CustomFuelProduct, Workout } from '../types';
import { useFilters } from '../hooks/useFilters';
import { analytics } from '../services/analytics';
import { localizeWorkoutName, useI18n } from '../i18n';
import { FilterBar } from './FilterBar';
import { WorkoutCard } from './WorkoutCard';

const LIBRARY_INITIAL_BATCH = 28;
const LIBRARY_BATCH_STEP = 28;
const SKELETON_BAR_PATTERNS: number[][] = [
  [36, 48, 66, 82, 66, 84, 66, 86, 45, 32],
  [34, 54, 56, 56, 58, 56, 58, 54, 44, 30],
  [32, 46, 92, 40, 92, 40, 94, 40, 90, 32],
  [35, 52, 74, 76, 48, 76, 78, 46, 74, 32],
];

function WorkoutLibrarySkeleton() {
  return (
    <div
      className="skeleton-surface grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3.5"
      aria-busy="true"
      inert
      aria-hidden="true"
    >
      {Array.from({ length: 12 }, (_, cardIdx) => {
        const heights = SKELETON_BAR_PATTERNS[cardIdx % SKELETON_BAR_PATTERNS.length];
        return (
          <div key={cardIdx} className="bg-white rounded-[18px] p-4 space-y-3">
            <div className="h-[80px] flex items-end gap-1 pt-2 px-0.5">
              {heights.map((h, barIdx) => (
                <div
                  key={barIdx}
                  className="skeleton-block flex-1 rounded-t-[3px] rounded-b-[1px]"
                  style={{ height: `${h}%` }}
                />
              ))}
            </div>
            <div className="skeleton-block h-4 w-3/4" />
            <div className="flex items-center justify-between pt-0.5">
              <div className="skeleton-block h-3.5 w-14" />
              <div className="skeleton-block h-3.5 w-16" />
            </div>
            <div className="pt-2.5 border-t border-[#F2F2EE]">
              <div className="skeleton-block h-4 w-12 rounded-md" />
            </div>
          </div>
        );
      })}
    </div>
  );
}

export interface WorkoutLibraryViewProps {
  active: boolean;
  workouts: Workout[];
  catalogLoading: boolean;
  activeFtp: number;
  weightKg: number;
  sharedFuelPantry: CustomFuelProduct[];
  activeFuelPantryCount: number;
  isAuthenticated: boolean;
  jumpTagsRequest: { tags: string[]; nonce: number } | null;
  isFavorite: (id: string) => boolean;
  onToggleFavorite: (id: string) => void;
  onDeleteCustom: (id: string) => void;
  onSelectWorkout: (w: Workout) => void;
  onPreloadGelPantry: () => void;
  onOpenGelPantry: () => void;
  onPreloadCustomForm: () => void;
  onOpenCustomForm: () => void;
}

export function WorkoutLibraryView({
  active,
  workouts,
  catalogLoading,
  activeFtp,
  weightKg,
  sharedFuelPantry,
  activeFuelPantryCount,
  isAuthenticated,
  jumpTagsRequest,
  isFavorite,
  onToggleFavorite,
  onDeleteCustom,
  onSelectWorkout,
  onPreloadGelPantry,
  onOpenGelPantry,
  onPreloadCustomForm,
  onOpenCustomForm,
}: WorkoutLibraryViewProps) {
  const { pick } = useI18n();
  const [search, setSearch] = useState('');
  const [visibleLibraryCount, setVisibleLibraryCount] = useState(LIBRARY_INITIAL_BATCH);
  const [libraryStatusText, setLibraryStatusText] = useState('');
  const libraryLoadMoreRef = useRef<HTMLDivElement>(null);
  const lastSearchTrackedRef = useRef('');
  const handledJumpNonceRef = useRef(0);

  const searchedWorkouts = useMemo(() => {
    if (!search.trim()) return workouts;
    const q = search.toLowerCase();
    return workouts.filter(
      (w) =>
        w.name.toLowerCase().includes(q) ||
        localizeWorkoutName(w.name, 'en').toLowerCase().includes(q) ||
        w.description?.toLowerCase().includes(q) ||
        w.category.toLowerCase().includes(q) ||
        w.tags.some((t) => t.toLowerCase().includes(q))
    );
  }, [workouts, search]);

  const {
    filtered,
    counts,
    selectedDurations,
    selectedIntensities,
    selectedTags,
    intensityRange,
    sortMode,
    showFavoritesOnly,
    allTagKeys,
    toggleDuration,
    toggleIntensity,
    toggleTag,
    setIntensityMin,
    setIntensityMax,
    setSortMode,
    setShowFavoritesOnly,
    TAG_DISPLAY_LABELS,
  } = useFilters(searchedWorkouts);

  useEffect(() => {
    if (!jumpTagsRequest || jumpTagsRequest.nonce === handledJumpNonceRef.current) return;
    handledJumpNonceRef.current = jumpTagsRequest.nonce;
    for (const existing of Array.from(selectedTags)) {
      toggleTag(existing);
    }
    for (const t of jumpTagsRequest.tags.slice(0, 2)) {
      toggleTag(t);
    }
  }, [jumpTagsRequest, selectedTags, toggleTag]);

  const deferredFiltered = useDeferredValue(filtered);
  const isLibraryFiltering = deferredFiltered !== filtered;
  const visibleLibraryItems = useMemo(
    () => deferredFiltered.slice(0, visibleLibraryCount),
    [deferredFiltered, visibleLibraryCount]
  );
  const hasMoreLibraryItems = visibleLibraryCount < deferredFiltered.length;

  useEffect(() => {
    setVisibleLibraryCount(LIBRARY_INITIAL_BATCH);
  }, [
    search,
    selectedDurations,
    selectedIntensities,
    selectedTags,
    intensityRange,
    sortMode,
    showFavoritesOnly,
  ]);

  useEffect(() => {
    if (!active) return;
    if (catalogLoading && workouts.length === 0) {
      const t = window.setTimeout(
        () => setLibraryStatusText(pick('正在加载课表库…', 'Loading workout library…')),
        80
      );
      return () => window.clearTimeout(t);
    }
    setLibraryStatusText('');
  }, [active, catalogLoading, workouts.length, pick]);

  useEffect(() => {
    if (!active || !hasMoreLibraryItems) return;
    const node = libraryLoadMoreRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisibleLibraryCount((prev) =>
            Math.min(deferredFiltered.length, prev + LIBRARY_BATCH_STEP)
          );
        }
      },
      { rootMargin: '900px 0px' }
    );
    io.observe(node);
    return () => io.disconnect();
  }, [active, hasMoreLibraryItems, deferredFiltered.length]);

  useEffect(() => {
    const q = search.trim();
    if (!q || q === lastSearchTrackedRef.current) return;
    const timer = window.setTimeout(() => {
      lastSearchTrackedRef.current = q;
      analytics.track('library_search', {
        query: q.slice(0, 40),
        queryLen: q.length,
        resultCount: searchedWorkouts.length,
      });
    }, 600);
    return () => window.clearTimeout(timer);
  }, [search, searchedWorkouts.length]);

  return (
    <div className="space-y-3.5">
      <div className="flex items-center gap-2">
        <div className="relative flex-1 max-w-lg">
          <svg
            viewBox="0 0 20 20"
            className="w-4 h-4 text-[#8C9099] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            aria-hidden="true"
          >
            <circle cx="9" cy="9" r="5.5" />
            <path d="M13.2 13.2L16.5 16.5" strokeLinecap="round" />
          </svg>
          <input
            type="search"
            placeholder={pick(
              '搜索课表、甜区、阈值、VO2max…',
              'Search workouts, Sweet Spot, Threshold, VO2max…'
            )}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full pl-9 pr-3.5 py-2 bg-white rounded-xl text-xs sm:text-sm text-[#18181B] placeholder-[#A1A1AA] focus:outline-none focus:ring-1 focus:ring-[#18181B]/25"
          />
        </div>
        <button
          type="button"
          onPointerEnter={onPreloadGelPantry}
          onClick={() => {
            analytics.track('library_gel_pantry_click', {
              activeCount: activeFuelPantryCount,
              authenticated: isAuthenticated,
            });
            onOpenGelPantry();
          }}
          className="btn-surface px-3.5 py-2 text-xs font-medium rounded-xl shrink-0 num-tabular"
        >
          {pick(
            activeFuelPantryCount > 0 ? `补剂柜 · ${activeFuelPantryCount}` : '补剂柜',
            activeFuelPantryCount > 0 ? `Cabinet · ${activeFuelPantryCount}` : 'Cabinet'
          )}
        </button>
        <button
          type="button"
          onPointerEnter={onPreloadCustomForm}
          onClick={onOpenCustomForm}
          className="btn-surface px-3.5 py-2 text-xs font-semibold rounded-xl shrink-0"
        >
          {pick('+ 自建', '+ New')}
        </button>
      </div>

      <FilterBar
        selectedDurations={selectedDurations}
        selectedIntensities={selectedIntensities}
        selectedTags={selectedTags}
        intensityRange={intensityRange}
        sortMode={sortMode}
        showFavoritesOnly={showFavoritesOnly}
        allTagKeys={allTagKeys}
        tagDisplayLabels={TAG_DISPLAY_LABELS}
        counts={counts}
        totalFiltered={filtered.length}
        totalAll={searchedWorkouts.length}
        onToggleDuration={(d) => {
          analytics.track('library_filter', { filterType: 'duration', value: d });
          toggleDuration(d);
        }}
        onToggleIntensity={(i) => {
          analytics.track('library_filter', { filterType: 'intensity', value: i });
          toggleIntensity(i);
        }}
        onToggleTag={(t) => {
          analytics.track('library_filter', { filterType: 'tag', value: t });
          toggleTag(t);
        }}
        onSetIntensityMin={(v) => {
          if (v !== null) {
            analytics.track('library_filter', {
              filterType: 'range',
              value: `min:${Math.round(v * 100)}`,
            });
          }
          setIntensityMin(v);
        }}
        onSetIntensityMax={(v) => {
          if (v !== null) {
            analytics.track('library_filter', {
              filterType: 'range',
              value: `max:${Math.round(v * 100)}`,
            });
          }
          setIntensityMax(v);
        }}
        onSetSortMode={(m) => {
          analytics.track('library_filter', { filterType: 'sort', value: m });
          setSortMode(m);
        }}
        onSetShowFavoritesOnly={(v) => {
          analytics.track('library_filter', { filterType: 'favorites', value: String(v) });
          setShowFavoritesOnly(v);
        }}
      />

      <p role="status" className="sr-only-live">
        {libraryStatusText}
      </p>

      {catalogLoading && workouts.length === 0 ? (
        <WorkoutLibrarySkeleton />
      ) : deferredFiltered.length === 0 ? (
        <div className="bg-white rounded-[20px] text-center py-16 text-[#8C9099] text-sm">
          {pick(
            '没有匹配的训练课程，请调整筛选条件',
            'No matching workouts. Try adjusting your filters.'
          )}
        </div>
      ) : (
        <>
          <div
            className={`grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3.5 transition-opacity duration-150 ${
              isLibraryFiltering ? 'opacity-70' : 'opacity-100'
            }`}
          >
            {visibleLibraryItems.map((w, idx) => (
              <div key={w.id} className={idx >= 12 ? 'workout-card-deferred' : undefined}>
                <WorkoutCard
                  workout={w}
                  ftp={activeFtp}
                  weightKg={weightKg}
                  pantry={sharedFuelPantry}
                  onSelect={onSelectWorkout}
                  isFavorite={isFavorite(w.id)}
                  onToggleFavorite={onToggleFavorite}
                  isCustom={w.source === 'custom'}
                  onDeleteCustom={onDeleteCustom}
                />
              </div>
            ))}
          </div>

          {hasMoreLibraryItems && (
            <div ref={libraryLoadMoreRef} className="py-4 flex justify-center">
              <button
                type="button"
                onClick={() => {
                  analytics.track('library_load_more', {
                    shown: visibleLibraryItems.length,
                    total: deferredFiltered.length,
                  });
                  setVisibleLibraryCount((prev) =>
                    Math.min(deferredFiltered.length, prev + LIBRARY_BATCH_STEP * 2)
                  );
                }}
                className="btn-surface px-4 py-2 rounded-xl text-xs font-medium text-[#71717A] num-tabular"
              >
                {pick(
                  `已展示 ${visibleLibraryItems.length} / ${deferredFiltered.length} 节 · 继续加载`,
                  `Showing ${visibleLibraryItems.length} of ${deferredFiltered.length} · Load more`
                )}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
