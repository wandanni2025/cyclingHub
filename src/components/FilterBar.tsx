import { memo, useState } from 'react';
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
  { key: 'short', label: '<60m' },
  { key: 'medium', label: '60–90m' },
  { key: 'long', label: '90–120m' },
  { key: 'extralong', label: '120m+' },
];

const INTENSITY_OPTIONS: { key: IntensityLevel; label: string; dot: string }[] = [
  { key: 'easy', label: '轻松', dot: 'bg-[#22C55E]' },
  { key: 'medium', label: '中等', dot: 'bg-[#EAB308]' },
  { key: 'hard', label: '高强', dot: 'bg-[#D94E1F]' },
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
  onToggleDuration,
  onToggleIntensity,
  onToggleTag,
  onSetIntensityMin,
  onSetIntensityMax,
  onSetSortMode,
  onSetShowFavoritesOnly,
}: FilterBarProps) {
  const hasRange = intensityRange[0] !== null || intensityRange[1] !== null;
  const [showAdvanced, setShowAdvanced] = useState(hasRange);

  const pillCls = (active: boolean) =>
    active
      ? 'bg-[#111214] border-[#111214] text-white font-medium'
      : 'bg-white border-[#E5E4DF] text-[#5E626B] hover:border-[#BDBAB0] hover:text-[#111214]';

  return (
    <div className="bg-white border border-[#E5E4DF] rounded-2xl p-3 sm:p-3.5 space-y-2">
      {/* Row 1: Favorites + Duration + Intensity + Sort/Count (single horizontal scroll strip on mobile) */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar min-w-0 flex-1">
          <button
            type="button"
            onClick={() => onSetShowFavoritesOnly(!showFavoritesOnly)}
            className={`px-2.5 py-1 text-xs rounded-full border transition-colors shrink-0 ${
              showFavoritesOnly
                ? 'bg-[#D94E1F] border-[#D94E1F] text-white font-medium'
                : 'bg-white border-[#E5E4DF] text-[#5E626B] hover:border-[#BDBAB0]'
            }`}
          >
            ★ 收藏
          </button>

          <span className="w-[1px] h-3.5 bg-[#E5E4DF] shrink-0" />

          {DURATION_OPTIONS.map((opt) => (
            <button
              key={opt.key}
              type="button"
              onClick={() => onToggleDuration(opt.key)}
              className={`px-2.5 py-1 text-xs rounded-full border transition-colors num-tabular shrink-0 ${pillCls(
                selectedDurations.has(opt.key)
              )}`}
            >
              {opt.label}
            </button>
          ))}

          <span className="w-[1px] h-3.5 bg-[#E5E4DF] shrink-0" />

          {INTENSITY_OPTIONS.map((opt) => {
            const active = selectedIntensities.has(opt.key);
            return (
              <button
                key={opt.key}
                type="button"
                onClick={() => onToggleIntensity(opt.key)}
                className={`px-2.5 py-1 text-xs rounded-full border transition-colors inline-flex items-center gap-1.5 shrink-0 ${pillCls(
                  active
                )}`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${opt.dot}`} />
                {opt.label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <select
            aria-label="排序方式"
            value={sortMode}
            onChange={(e) => onSetSortMode(e.target.value as SortMode)}
            className="px-2 py-1 text-xs rounded-lg bg-[#FAF9F6] border border-[#E5E4DF] text-[#111214] focus:outline-none focus:border-[#111214]"
          >
            <option value="default">推荐 ({totalFiltered})</option>
            <option value="intensity">强度 ↓</option>
            <option value="duration">时长 ↑</option>
            <option value="favorite">收藏 ↓</option>
          </select>
          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            title="按 %FTP 范围过滤"
            className={`px-2 py-1 text-[11px] rounded-lg border num-tabular transition-colors ${
              showAdvanced || hasRange
                ? 'bg-[#111214] border-[#111214] text-white font-medium'
                : 'bg-[#FAF9F6] border-[#E5E4DF] text-[#5E626B]'
            }`}
          >
            %FTP
          </button>
        </div>
      </div>

      {/* Row 2: Training Stimulus Tags (single horizontal swipe strip on mobile, wraps on desktop) */}
      <div className="flex items-center gap-1.5 overflow-x-auto sm:flex-wrap no-scrollbar">
        {allTagKeys.map((key) => {
          const active = selectedTags.has(key);
          const count = counts.tags[key] || 0;
          const label = tagDisplayLabels[key] || key.charAt(0).toUpperCase() + key.slice(1);
          return (
            <button
              key={key}
              type="button"
              onClick={() => onToggleTag(key)}
              className={`px-2.5 py-1 text-xs rounded-full border transition-colors shrink-0 ${pillCls(active)}`}
            >
              {label}
              <span className="ml-1 opacity-55 num-tabular">{count}</span>
            </button>
          );
        })}
      </div>

      {/* Optional On-Demand %FTP Range Disclosure */}
      {showAdvanced && (
        <div className="flex items-center justify-between gap-2 pt-2 border-t border-[#F1F0EB] text-xs">
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] text-[#8C9099]">NP 强度区间</span>
            <input
              type="number"
              step="5"
              min="0"
              max="300"
              placeholder="最低"
              value={intensityRange[0] === null ? '' : Math.round(intensityRange[0] * 100)}
              onChange={(e) => {
                const v = e.target.value;
                onSetIntensityMin(v === '' ? null : parseFloat(v) / 100);
              }}
              className="w-16 px-2 py-1 text-xs bg-[#FAF9F6] border border-[#E5E4DF] rounded-lg text-[#111214] placeholder-[#8C9099] focus:outline-none focus:border-[#111214] num-tabular"
            />
            <span className="text-[#8C9099]">–</span>
            <input
              type="number"
              step="5"
              min="0"
              max="300"
              placeholder="最高"
              value={intensityRange[1] === null ? '' : Math.round(intensityRange[1] * 100)}
              onChange={(e) => {
                const v = e.target.value;
                onSetIntensityMax(v === '' ? null : parseFloat(v) / 100);
              }}
              className="w-16 px-2 py-1 text-xs bg-[#FAF9F6] border border-[#E5E4DF] rounded-lg text-[#111214] placeholder-[#8C9099] focus:outline-none focus:border-[#111214] num-tabular"
            />
            <span className="text-[11px] text-[#8C9099]">% FTP</span>
          </div>
          {hasRange && (
            <button
              type="button"
              onClick={() => {
                onSetIntensityMin(null);
                onSetIntensityMax(null);
              }}
              className="text-[11px] text-[#D94E1F] font-medium"
            >
              重置
            </button>
          )}
        </div>
      )}
    </div>
  );
});
