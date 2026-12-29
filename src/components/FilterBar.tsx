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

const DURATION_OPTIONS: { key: DurationFilter; label: string; mobileSub: string }[] = [
  { key: 'short', label: '<60m', mobileSub: '短时高效' },
  { key: 'medium', label: '60–90m', mobileSub: '主力时长' },
  { key: 'long', label: '90–120m', mobileSub: '耐力进阶' },
  { key: 'extralong', label: '120m+', mobileSub: '长程有氧' },
];

const INTENSITY_OPTIONS: { key: IntensityLevel; label: string; dot: string }[] = [
  { key: 'easy', label: '轻松', dot: 'bg-[#22C55E]' },
  { key: 'medium', label: '中等', dot: 'bg-[#EAB308]' },
  { key: 'hard', label: '高强', dot: 'bg-[#D94E1F]' },
];

const MOBILE_PRIMARY_TAG_LIMIT = 8;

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
  const hasRange = intensityRange[0] !== null || intensityRange[1] !== null;
  const [showAdvanced, setShowAdvanced] = useState(hasRange);
  const [showAllMobileTags, setShowAllMobileTags] = useState(false);

  const activeFilterCount =
    selectedDurations.size +
    selectedIntensities.size +
    selectedTags.size +
    (showFavoritesOnly ? 1 : 0) +
    (hasRange ? 1 : 0);

  const handleResetAll = () => {
    selectedDurations.forEach((d) => onToggleDuration(d));
    selectedIntensities.forEach((i) => onToggleIntensity(i));
    selectedTags.forEach((t) => onToggleTag(t));
    if (showFavoritesOnly) onSetShowFavoritesOnly(false);
    if (intensityRange[0] !== null) onSetIntensityMin(null);
    if (intensityRange[1] !== null) onSetIntensityMax(null);
  };

  const pillCls = (active: boolean) =>
    active
      ? 'bg-[#111214] border-[#111214] text-white font-medium shadow-2xs'
      : 'bg-[#FAF9F6] sm:bg-white border-[#E5E4DF] text-[#5E626B] hover:border-[#BDBAB0] hover:text-[#111214] active:bg-[#F1F0EB]';

  const hiddenMobileTagCount = Math.max(0, allTagKeys.length - MOBILE_PRIMARY_TAG_LIMIT);

  return (
    <div className="bg-white border border-[#E5E4DF] rounded-2xl p-3.5 sm:p-4 space-y-3">
      {/* Row 1: Dedicated Full-Width Duration Grid on Mobile (>=44px touch targets, 0 horizontal scroll) + Intensity & Favorites */}
      <div className="space-y-2.5 sm:space-y-0 sm:flex sm:flex-wrap sm:items-center sm:justify-between sm:gap-2.5">
        <div className="space-y-2 sm:space-y-0 sm:flex sm:flex-wrap sm:items-center sm:gap-2">
          {/* Duration Tags: 4 equal full-width touch tiles on mobile, compact pills on sm+ */}
          <div className="space-y-1.5 sm:space-y-0">
            <div className="flex items-center justify-between sm:hidden px-0.5">
              <span className="text-[11px] font-medium text-[#5E626B]">时长区间（可多选）</span>
              {selectedDurations.size > 0 && (
                <button
                  type="button"
                  onClick={() => selectedDurations.forEach((d) => onToggleDuration(d))}
                  className="text-[11px] text-[#D94E1F] font-medium px-1.5 py-0.5 -mr-1.5 touch-manipulation"
                >
                  清除时长
                </button>
              )}
            </div>
            <div
              role="group"
              aria-label="按课表时长筛选"
              className="grid grid-cols-4 gap-2 sm:flex sm:items-center sm:gap-1.5"
            >
              {DURATION_OPTIONS.map((opt) => {
                const active = selectedDurations.has(opt.key);
                const bucketCount = counts.duration[opt.key] ?? 0;
                return (
                  <button
                    key={opt.key}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onToggleDuration(opt.key)}
                    className={`min-h-12 sm:min-h-9 px-2 sm:px-3.5 py-1.5 sm:py-1 rounded-xl sm:rounded-full border transition-all touch-manipulation select-none active:scale-[0.98] flex flex-col sm:flex-row items-center justify-center sm:gap-1.5 num-tabular ${pillCls(
                      active
                    )}`}
                  >
                    <span className="text-[13px] sm:text-xs font-semibold sm:font-medium leading-tight">
                      {opt.label}
                    </span>
                    <span
                      className={`text-[10px] leading-tight mt-0.5 sm:mt-0 ${
                        active ? 'text-white/75' : 'text-[#8C9099]'
                      }`}
                    >
                      {bucketCount}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <span className="hidden sm:inline-block w-[1px] h-4 bg-[#E5E4DF] mx-0.5 shrink-0" aria-hidden="true" />

          {/* Intensity + Favorites: 4 equal full-width touch buttons on mobile (>=40px), inline pills on sm+ */}
          <div
            role="group"
            aria-label="按训练强度与收藏筛选"
            className="grid grid-cols-4 gap-2 sm:flex sm:items-center sm:gap-1.5"
          >
            {INTENSITY_OPTIONS.map((opt) => {
              const active = selectedIntensities.has(opt.key);
              return (
                <button
                  key={opt.key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onToggleIntensity(opt.key)}
                  className={`min-h-10 sm:min-h-9 px-2 sm:px-3.5 py-1.5 sm:py-1 text-xs rounded-xl sm:rounded-full border transition-all touch-manipulation select-none active:scale-[0.98] inline-flex items-center justify-center gap-1.5 ${pillCls(
                    active
                  )}`}
                >
                  <span className={`w-2 h-2 sm:w-1.5 sm:h-1.5 rounded-full shrink-0 ${opt.dot}`} aria-hidden="true" />
                  <span>{opt.label}</span>
                </button>
              );
            })}

            <button
              type="button"
              aria-pressed={showFavoritesOnly}
              onClick={() => onSetShowFavoritesOnly(!showFavoritesOnly)}
              className={`min-h-10 sm:min-h-9 px-2 sm:px-3.5 py-1.5 sm:py-1 text-xs rounded-xl sm:rounded-full border transition-all touch-manipulation select-none active:scale-[0.98] inline-flex items-center justify-center gap-1 ${
                showFavoritesOnly
                  ? 'bg-[#D94E1F] border-[#D94E1F] text-white font-medium shadow-2xs'
                  : 'bg-[#FAF9F6] sm:bg-white border-[#E5E4DF] text-[#5E626B] hover:border-[#BDBAB0] active:bg-[#F1F0EB]'
              }`}
            >
              <span aria-hidden="true">★</span>
              <span>收藏</span>
            </button>
          </div>
        </div>

        {/* Desktop right-aligned Sort + %FTP controls */}
        <div className="hidden sm:flex items-center gap-1.5 shrink-0">
          {activeFilterCount > 0 && (
            <button
              type="button"
              onClick={handleResetAll}
              className="min-h-9 px-3 py-1 text-xs rounded-lg bg-[#FEF2F0] hover:bg-[#FDE6E2] border border-[#F5C2B3] text-[#D94E1F] font-medium transition-colors"
            >
              重置 ({activeFilterCount})
            </button>
          )}
          <select
            aria-label="排序方式"
            value={sortMode}
            onChange={(e) => onSetSortMode(e.target.value as SortMode)}
            className="min-h-9 px-2.5 py-1.5 text-xs rounded-lg bg-[#FAF9F6] border border-[#E5E4DF] text-[#111214] focus:outline-none focus:border-[#111214]"
          >
            <option value="default">推荐 ({totalFiltered})</option>
            <option value="intensity">强度 ↓</option>
            <option value="duration">时长 ↑</option>
            <option value="favorite">收藏 ↓</option>
          </select>
          <button
            type="button"
            aria-expanded={showAdvanced}
            onClick={() => setShowAdvanced((v) => !v)}
            title="按 %FTP 范围过滤"
            className={`min-h-9 px-2.5 py-1.5 text-xs rounded-lg border num-tabular transition-colors ${
              showAdvanced || hasRange
                ? 'bg-[#111214] border-[#111214] text-white font-medium'
                : 'bg-[#FAF9F6] border-[#E5E4DF] text-[#5E626B] hover:text-[#111214]'
            }`}
          >
            %FTP
          </button>
        </div>
      </div>

      {/* Row 2: Training Stimulus Tags (wrapped multi-row with >=38px touch height on mobile, zero awkward horizontal squinting) */}
      <div role="group" aria-label="按训练类型标签筛选" className="flex flex-wrap items-center gap-2 sm:gap-1.5">
        {allTagKeys.map((key, idx) => {
          const active = selectedTags.has(key);
          const count = counts.tags[key] || 0;
          const label = tagDisplayLabels[key] || key.charAt(0).toUpperCase() + key.slice(1);
          const hiddenOnMobile = !showAllMobileTags && idx >= MOBILE_PRIMARY_TAG_LIMIT && !active;
          return (
            <button
              key={key}
              type="button"
              aria-pressed={active}
              onClick={() => onToggleTag(key)}
              className={`${
                hiddenOnMobile ? 'hidden sm:inline-flex' : 'inline-flex'
              } min-h-9 sm:min-h-8 px-3.5 sm:px-3 py-1.5 sm:py-1 text-xs rounded-full border transition-all touch-manipulation select-none active:scale-[0.98] items-center justify-center ${pillCls(
                active
              )}`}
            >
              <span>{label}</span>
              <span className={`ml-1.5 text-[11px] num-tabular ${active ? 'text-white/75' : 'text-[#8C9099]'}`}>
                {count}
              </span>
            </button>
          );
        })}

        {hiddenMobileTagCount > 0 && (
          <button
            type="button"
            aria-expanded={showAllMobileTags}
            onClick={() => setShowAllMobileTags((v) => !v)}
            className="sm:hidden min-h-9 px-3.5 py-1.5 text-xs rounded-full border border-dashed border-[#D0CEC7] bg-white text-[#111214] font-medium touch-manipulation active:bg-[#FAF9F6]"
          >
            {showAllMobileTags ? '收起标签' : `更多标签 +${hiddenMobileTagCount}`}
          </button>
        )}
      </div>

      {/* Row 3 (Mobile-only Toolbar): Result Count + 1-Tap Reset + Large Sort & %FTP Controls */}
      <div className="flex sm:hidden items-center justify-between gap-2 pt-2.5 border-t border-[#F1F0EB]">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-xs text-[#5E626B] num-tabular truncate">
            {activeFilterCount > 0 ? (
              <>
                筛出 <strong className="text-[#111214] font-semibold">{totalFiltered}</strong>/{totalAll} 节
              </>
            ) : (
              <>
                共 <strong className="text-[#111214] font-semibold">{totalFiltered}</strong> 节课表
              </>
            )}
          </span>
          {activeFilterCount > 0 && (
            <button
              type="button"
              onClick={handleResetAll}
              className="min-h-9 px-3 py-1.5 rounded-xl bg-[#FEF2F0] border border-[#F5C2B3] text-[#D94E1F] text-xs font-medium shrink-0 touch-manipulation active:scale-[0.98]"
            >
              清空 ({activeFilterCount})
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <select
            aria-label="排序方式"
            value={sortMode}
            onChange={(e) => onSetSortMode(e.target.value as SortMode)}
            className="min-h-10 px-2.5 py-1.5 text-xs rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-[#111214] focus:outline-none focus:border-[#111214] touch-manipulation"
          >
            <option value="default">推荐排序</option>
            <option value="intensity">按强度 ↓</option>
            <option value="duration">按时长 ↑</option>
            <option value="favorite">按收藏 ↓</option>
          </select>
          <button
            type="button"
            aria-expanded={showAdvanced}
            onClick={() => setShowAdvanced((v) => !v)}
            className={`min-h-10 px-3 py-1.5 text-xs rounded-xl border num-tabular transition-colors touch-manipulation ${
              showAdvanced || hasRange
                ? 'bg-[#111214] border-[#111214] text-white font-medium'
                : 'bg-[#FAF9F6] border-[#E5E4DF] text-[#5E626B]'
            }`}
          >
            %FTP
          </button>
        </div>
      </div>

      {/* Optional On-Demand %FTP Range Disclosure */}
      {showAdvanced && (
        <div className="flex items-center justify-between gap-2 flex-wrap pt-2.5 border-t border-[#F1F0EB] text-xs">
          <div className="flex items-center gap-2">
            <span className="text-xs text-[#5E626B]">NP 强度区间</span>
            <input
              type="number"
              inputMode="numeric"
              step="5"
              min="0"
              max="300"
              aria-label="最低 %FTP"
              placeholder="最低"
              value={intensityRange[0] === null ? '' : Math.round(intensityRange[0] * 100)}
              onChange={(e) => {
                const v = e.target.value;
                onSetIntensityMin(v === '' ? null : parseFloat(v) / 100);
              }}
              className="w-20 min-h-10 sm:min-h-8 px-2.5 py-1.5 text-base sm:text-xs bg-[#FAF9F6] border border-[#E5E4DF] rounded-xl sm:rounded-lg text-[#111214] placeholder-[#8C9099] focus:outline-none focus:border-[#111214] num-tabular"
            />
            <span className="text-[#8C9099]">–</span>
            <input
              type="number"
              inputMode="numeric"
              step="5"
              min="0"
              max="300"
              aria-label="最高 %FTP"
              placeholder="最高"
              value={intensityRange[1] === null ? '' : Math.round(intensityRange[1] * 100)}
              onChange={(e) => {
                const v = e.target.value;
                onSetIntensityMax(v === '' ? null : parseFloat(v) / 100);
              }}
              className="w-20 min-h-10 sm:min-h-8 px-2.5 py-1.5 text-base sm:text-xs bg-[#FAF9F6] border border-[#E5E4DF] rounded-xl sm:rounded-lg text-[#111214] placeholder-[#8C9099] focus:outline-none focus:border-[#111214] num-tabular"
            />
            <span className="text-xs text-[#8C9099]">% FTP</span>
          </div>
          {hasRange && (
            <button
              type="button"
              onClick={() => {
                onSetIntensityMin(null);
                onSetIntensityMax(null);
              }}
              className="min-h-9 px-3 py-1.5 rounded-lg text-xs text-[#D94E1F] font-medium touch-manipulation"
            >
              重置区间
            </button>
          )}
        </div>
      )}
    </div>
  );
});
