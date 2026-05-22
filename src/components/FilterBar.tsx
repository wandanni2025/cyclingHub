import { memo } from 'react';
import { DurationFilter, IntensityLevel, SortMode, TagFilter } from '../hooks/useFilters';

interface FilterBarProps {
  selectedDurations: Set<DurationFilter>;
  selectedIntensities: Set<IntensityLevel>;
  selectedTags: Set<TagFilter>;
  intensityRange: [number | null, number | null];
  sortMode: SortMode;
  showFavoritesOnly: boolean;
  allTagKeys: string[];
  tagDisplayLabels: Record<string, string>;
  counts: { duration: Record<string, number>; intensity: Record<string, number>; tags: Record<string, number> };
  totalFiltered: number;
  totalAll: number;
  onToggleDuration: (d: DurationFilter) => void;
  onToggleIntensity: (i: IntensityLevel) => void;
  onToggleTag: (t: TagFilter) => void;
  onSetIntensityMin: (v: number | null) => void;
  onSetIntensityMax: (v: number | null) => void;
  onSetSortMode: (m: SortMode) => void;
  onSetShowFavoritesOnly: (v: boolean) => void;
}

const DURATION_OPTIONS: { key: DurationFilter; label: string }[] = [
  { key: 'short', label: '< 60m' },
  { key: 'medium', label: '60-90m' },
  { key: 'long', label: '90-120m' },
  { key: 'extralong', label: '120m+' },
];

const INTENSITY_OPTIONS: { key: IntensityLevel; label: string; color: string }[] = [
  { key: 'easy', label: 'Easy (60-70%)', color: 'text-green-400 border-green-700 bg-green-900/30' },
  { key: 'medium', label: 'Medium (70-85%)', color: 'text-yellow-400 border-yellow-700 bg-yellow-900/30' },
  { key: 'hard', label: 'Hard (>85%)', color: 'text-red-400 border-red-700 bg-red-900/30' },
];

export const FilterBar = memo(function FilterBar({
  selectedDurations,
  selectedIntensities,
  selectedTags,
  intensityRange,
  sortMode,
  showFavoritesOnly,
  allTagKeys,
  tagDisplayLabels,
  counts,
  totalFiltered,
  totalAll,
  onToggleDuration,
  onToggleIntensity,
  onToggleTag,
  onSetIntensityMin,
  onSetIntensityMax,
  onSetSortMode,
  onSetShowFavoritesOnly,
}: FilterBarProps) {
  return (
    <div className="space-y-3">
      {/* Favorites filter */}
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-xs text-gray-500 font-medium w-8 shrink-0">收藏</span>
        <button
          onClick={() => onSetShowFavoritesOnly(!showFavoritesOnly)}
          className={`px-3 py-1 text-xs rounded-full border transition-colors flex items-center gap-1.5 ${
            showFavoritesOnly
              ? 'bg-yellow-600/30 border-yellow-500 text-yellow-300'
              : 'bg-gray-800/50 border-gray-700 text-gray-400 hover:border-gray-500'
          }`}
        >
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-3 h-3">
            <path fillRule="evenodd" d="M10.868 2.884c-.321-.772-1.415-.772-1.736 0l-1.83 4.401-4.753.381c-.833.067-1.171 1.107-.536 1.651l3.62 3.102-1.106 4.637c-.194.813.691 1.456 1.405 1.02L10 15.591l4.069 2.485c.713.436 1.598-.207 1.404-1.02l-1.106-4.637 3.62-3.102c.635-.544.297-1.584-.536-1.65l-4.752-.382-1.831-4.401z" clipRule="evenodd" />
          </svg>
          {showFavoritesOnly ? '仅收藏' : '收藏'}
        </button>
      </div>

      {/* Duration filters */}
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-xs text-gray-500 font-medium w-8 shrink-0">时长</span>
        {DURATION_OPTIONS.map(opt => {
          const active = selectedDurations.has(opt.key);
          return (
            <button
              key={opt.key}
              onClick={() => onToggleDuration(opt.key)}
              className={`px-3 py-1 text-xs rounded-full border transition-colors ${
                active
                  ? 'bg-blue-600/30 border-blue-500 text-blue-300'
                  : 'bg-gray-800/50 border-gray-700 text-gray-400 hover:border-gray-500'
              }`}
            >
              {opt.label}
              <span className="ml-1 text-gray-500">{counts.duration[opt.key]}</span>
            </button>
          );
        })}
      </div>

      {/* Intensity filters */}
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-xs text-gray-500 font-medium w-8 shrink-0">强度</span>
        {INTENSITY_OPTIONS.map(opt => {
          const active = selectedIntensities.has(opt.key);
          return (
            <button
              key={opt.key}
              onClick={() => onToggleIntensity(opt.key)}
              className={`px-3 py-1 text-xs rounded-full border transition-colors ${
                active
                  ? opt.color
                  : 'bg-gray-800/50 border-gray-700 text-gray-400 hover:border-gray-500'
              }`}
            >
              {opt.label}
              <span className="ml-1 opacity-60">{counts.intensity[opt.key]}</span>
            </button>
          );
        })}
      </div>

      {/* Tag filters */}
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-xs text-gray-500 font-medium w-8 shrink-0">标签</span>
        {allTagKeys.map(key => {
          const active = selectedTags.has(key);
          const count = counts.tags[key] || 0;
          const label = tagDisplayLabels[key] || key.charAt(0).toUpperCase() + key.slice(1);
          return (
            <button
              key={key}
              onClick={() => onToggleTag(key)}
              className={`px-3 py-1 text-xs rounded-full border transition-colors ${
                active
                  ? 'bg-purple-600/30 border-purple-500 text-purple-300'
                  : 'bg-gray-800/50 border-gray-700 text-gray-400 hover:border-gray-500'
              }`}
            >
              {label}
              <span className="ml-1 text-gray-500">{count}</span>
            </button>
          );
        })}
      </div>

      {/* Intensity range input */}
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-xs text-gray-500 font-medium w-8 shrink-0">范围</span>
        <div className="flex items-center gap-1.5">
          <input
            type="number"
            step="5"
            min="0"
            max="300"
            placeholder="最低%"
            value={intensityRange[0] === null ? '' : Math.round(intensityRange[0] * 100)}
            onChange={e => {
              const v = e.target.value;
              onSetIntensityMin(v === '' ? null : parseFloat(v) / 100);
            }}
            className="w-16 px-2 py-1 text-xs bg-gray-800/60 border border-gray-700 rounded text-gray-300 placeholder-gray-600 focus:outline-none focus:border-blue-500 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
          />
          <span className="text-xs text-gray-500">-</span>
          <input
            type="number"
            step="5"
            min="0"
            max="300"
            placeholder="最高%"
            value={intensityRange[1] === null ? '' : Math.round(intensityRange[1] * 100)}
            onChange={e => {
              const v = e.target.value;
              onSetIntensityMax(v === '' ? null : parseFloat(v) / 100);
            }}
            className="w-16 px-2 py-1 text-xs bg-gray-800/60 border border-gray-700 rounded text-gray-300 placeholder-gray-600 focus:outline-none focus:border-blue-500 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
          />
          <span className="text-xs text-gray-500">%FTP</span>
        </div>
      </div>

      {/* Sort & count */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="text-xs text-gray-500">排序</span>
          {(['default', 'intensity', 'duration', 'favorite'] as SortMode[]).map(mode => (
            <button
              key={mode}
              onClick={() => onSetSortMode(mode)}
              className={`px-2 py-0.5 text-xs rounded transition-colors ${
                sortMode === mode
                  ? 'bg-gray-700 text-white'
                  : 'text-gray-500 hover:text-gray-300'
              }`}
            >
              {mode === 'default' ? '默认' : mode === 'intensity' ? '强度↓' : mode === 'duration' ? '时长↑' : '收藏↓'}
            </button>
          ))}
        </div>
        <span className="text-xs text-gray-500">
          显示 {totalFiltered} / {totalAll}
        </span>
      </div>
    </div>
  );
});