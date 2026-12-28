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
  { key: 'medium', label: '60–90m' },
  { key: 'long', label: '90–120m' },
  { key: 'extralong', label: '120m+' },
];

const INTENSITY_OPTIONS: { key: IntensityLevel; label: string }[] = [
  { key: 'easy', label: 'Easy (<55%)' },
  { key: 'medium', label: 'Medium (55–85%)' },
  { key: 'hard', label: 'Hard (>85%)' },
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
  const pillCls = (active: boolean) =>
    active
      ? 'bg-[#111214] border-[#111214] text-white font-medium'
      : 'bg-white border-[#E5E4DF] text-[#5E626B] hover:border-[#BDBAB0] hover:text-[#111214]';

  return (
    <div className="bg-white border border-[#E5E4DF] rounded-2xl p-4 space-y-3">
      {/* Row 1: Favorites + Duration + Intensity */}
      <div className="flex items-center gap-4 flex-wrap">
        <div className="flex items-center gap-1.5">
          <span className="text-[11px] text-[#8C9099] font-medium w-8 shrink-0">筛选</span>
          <button
            type="button"
            onClick={() => onSetShowFavoritesOnly(!showFavoritesOnly)}
            className={`px-3 py-1 text-xs rounded-full border transition-colors ${
              showFavoritesOnly
                ? 'bg-[#D94E1F] border-[#D94E1F] text-white font-medium'
                : 'bg-white border-[#E5E4DF] text-[#5E626B] hover:border-[#BDBAB0]'
            }`}
          >
            ★ {showFavoritesOnly ? '仅看收藏' : '收藏'}
          </button>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="text-[11px] text-[#8C9099] font-medium">时长</span>
          {DURATION_OPTIONS.map((opt) => (
            <button
              key={opt.key}
              type="button"
              onClick={() => onToggleDuration(opt.key)}
              className={`px-3 py-1 text-xs rounded-full border transition-colors num-tabular ${pillCls(
                selectedDurations.has(opt.key)
              )}`}
            >
              {opt.label}
              <span className="ml-1 opacity-60">{counts.duration[opt.key]}</span>
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="text-[11px] text-[#8C9099] font-medium">强度</span>
          {INTENSITY_OPTIONS.map((opt) => (
            <button
              key={opt.key}
              type="button"
              onClick={() => onToggleIntensity(opt.key)}
              className={`px-3 py-1 text-xs rounded-full border transition-colors num-tabular ${pillCls(
                selectedIntensities.has(opt.key)
              )}`}
            >
              {opt.label}
              <span className="ml-1 opacity-60">{counts.intensity[opt.key]}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Row 2: Tags */}
      <div className="flex items-center gap-1.5 flex-wrap">
        <span className="text-[11px] text-[#8C9099] font-medium w-8 shrink-0">标签</span>
        {allTagKeys.map((key) => {
          const active = selectedTags.has(key);
          const count = counts.tags[key] || 0;
          const label = tagDisplayLabels[key] || key.charAt(0).toUpperCase() + key.slice(1);
          return (
            <button
              key={key}
              type="button"
              onClick={() => onToggleTag(key)}
              className={`px-2.5 py-1 text-xs rounded-full border transition-colors ${pillCls(active)}`}
            >
              {label}
              <span className="ml-1 opacity-55 num-tabular">{count}</span>
            </button>
          );
        })}
      </div>

      {/* Row 3: Custom range + Sort + Total count */}
      <div className="flex items-center justify-between gap-3 flex-wrap pt-2.5 border-t border-[#F1F0EB]">
        <div className="flex items-center gap-4 flex-wrap">
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] text-[#8C9099] font-medium">范围</span>
            <input
              type="number"
              step="5"
              min="0"
              max="300"
              placeholder="最低%"
              value={intensityRange[0] === null ? '' : Math.round(intensityRange[0] * 100)}
              onChange={(e) => {
                const v = e.target.value;
                onSetIntensityMin(v === '' ? null : parseFloat(v) / 100);
              }}
              className="w-16 px-2 py-1 text-xs bg-[#FAF9F6] border border-[#E5E4DF] rounded-lg text-[#111214] placeholder-[#8C9099] focus:outline-none focus:border-[#111214] num-tabular"
            />
            <span className="text-xs text-[#8C9099]">–</span>
            <input
              type="number"
              step="5"
              min="0"
              max="300"
              placeholder="最高%"
              value={intensityRange[1] === null ? '' : Math.round(intensityRange[1] * 100)}
              onChange={(e) => {
                const v = e.target.value;
                onSetIntensityMax(v === '' ? null : parseFloat(v) / 100);
              }}
              className="w-16 px-2 py-1 text-xs bg-[#FAF9F6] border border-[#E5E4DF] rounded-lg text-[#111214] placeholder-[#8C9099] focus:outline-none focus:border-[#111214] num-tabular"
            />
            <span className="text-[11px] text-[#8C9099]">%FTP</span>
          </div>

          <div className="flex items-center gap-1">
            <span className="text-[11px] text-[#8C9099] mr-1">排序</span>
            {(['default', 'intensity', 'duration', 'favorite'] as SortMode[]).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => onSetSortMode(mode)}
                className={`px-2.5 py-1 text-xs rounded-lg transition-colors ${
                  sortMode === mode
                    ? 'bg-[#F1F0EB] text-[#111214] font-semibold'
                    : 'text-[#8C9099] hover:text-[#111214]'
                }`}
              >
                {mode === 'default' ? '默认' : mode === 'intensity' ? '强度↓' : mode === 'duration' ? '时长↑' : '收藏↓'}
              </button>
            ))}
          </div>
        </div>

        <span className="text-xs text-[#8C9099] num-tabular">
          显示 <strong className="text-[#111214]">{totalFiltered}</strong> / {totalAll} 节
        </span>
      </div>
    </div>
  );
});
