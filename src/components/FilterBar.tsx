import { memo, useState } from 'react';
import { DurationFilter, IntensityLevel, SortMode, TagFilter } from '../hooks/useFilters';
import { useI18n } from '../i18n';
import { analytics } from '../services/analytics';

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

const DURATION_OPTIONS: { key: DurationFilter; label: string; mobileSubZh: string; mobileSubEn: string }[] = [
  { key: 'short', label: '<60m', mobileSubZh: '短时高效', mobileSubEn: 'Quick hit' },
  { key: 'medium', label: '60–90m', mobileSubZh: '主力时长', mobileSubEn: 'Core session' },
  { key: 'long', label: '90–120m', mobileSubZh: '耐力进阶', mobileSubEn: 'Endurance build' },
  { key: 'extralong', label: '120m+', mobileSubZh: '长程有氧', mobileSubEn: 'Long aerobic' },
];

const INTENSITY_OPTIONS: { key: IntensityLevel; zh: string; en: string; dot: string }[] = [
  { key: 'easy', zh: '轻松', en: 'Easy', dot: 'bg-[#22C55E]' },
  { key: 'medium', zh: '中等', en: 'Moderate', dot: 'bg-[#EAB308]' },
  { key: 'hard', zh: '高强', en: 'Hard', dot: 'bg-[#D94E1F]' },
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
  const { isEn, pick } = useI18n();
  const hasRange = intensityRange[0] !== null || intensityRange[1] !== null;
  const [showAdvanced, setShowAdvanced] = useState(hasRange);
  const [showAllMobileTags, setShowAllMobileTags] = useState(false);
  const [mobileCollapsed, setMobileCollapsed] = useState<boolean>(() => {
    try {
      return sessionStorage.getItem('chub_mobile_filter_collapsed') === '1';
    } catch {
      return false;
    }
  });

  const toggleMobileCollapsed = (next?: boolean) => {
    setMobileCollapsed((prev) => {
      const val = typeof next === 'boolean' ? next : !prev;
      analytics.track('library_filter_collapse_toggle', { collapsed: val });
      try {
        sessionStorage.setItem('chub_mobile_filter_collapsed', val ? '1' : '0');
      } catch {
        // ignore storage quota errors
      }
      return val;
    });
  };

  const activeFilterCount =
    selectedDurations.size +
    selectedIntensities.size +
    selectedTags.size +
    (showFavoritesOnly ? 1 : 0) +
    (hasRange ? 1 : 0);

  const activeSummaryTokens: string[] = [];
  if (showFavoritesOnly) activeSummaryTokens.push(pick('★收藏', '★Saved'));
  for (const opt of DURATION_OPTIONS) {
    if (selectedDurations.has(opt.key)) activeSummaryTokens.push(opt.label);
  }
  for (const opt of INTENSITY_OPTIONS) {
    if (selectedIntensities.has(opt.key)) activeSummaryTokens.push(isEn ? opt.en : opt.zh);
  }
  for (const t of selectedTags) {
    activeSummaryTokens.push(tagDisplayLabels[t] || t);
  }
  if (hasRange) {
    const lo = intensityRange[0] !== null ? Math.round(intensityRange[0] * 100) : 0;
    const hi = intensityRange[1] !== null ? `${Math.round(intensityRange[1] * 100)}%` : '+';
    activeSummaryTokens.push(`${lo}–${hi}`);
  }

  const handleResetAll = () => {
    analytics.track('library_filter_reset', { clearedCount: activeFilterCount });
    selectedDurations.forEach((d) => onToggleDuration(d));
    selectedIntensities.forEach((i) => onToggleIntensity(i));
    selectedTags.forEach((t) => onToggleTag(t));
    if (showFavoritesOnly) onSetShowFavoritesOnly(false);
    if (intensityRange[0] !== null) onSetIntensityMin(null);
    if (intensityRange[1] !== null) onSetIntensityMax(null);
  };

  const pillCls = (active: boolean) =>
    active
      ? 'bg-white border-[#6E727B] text-[#111214] font-semibold shadow-[0_0_0_2px_rgba(17,18,20,0.06)]'
      : 'bg-[#FAF9F6] sm:bg-white border-[#E5E4DF] text-[#5E626B] hover:border-[#BDBAB0] hover:text-[#111214] active:bg-[#F1F0EB]';

  const hiddenMobileTagCount = Math.max(0, allTagKeys.length - MOBILE_PRIMARY_TAG_LIMIT);

  return (
    <div className="bg-white border border-[#E5E4DF] rounded-2xl p-2.5 sm:p-4">
      {/* Mobile Collapsible Header Bar (always visible on < sm, hidden on desktop) */}
      <div className="flex sm:hidden items-center justify-between gap-2">
        <button
          type="button"
          aria-expanded={!mobileCollapsed}
          onClick={() => toggleMobileCollapsed()}
          className="flex-1 min-w-0 min-h-10 px-1.5 flex items-center gap-2 text-left touch-manipulation select-none"
        >
          <svg
            viewBox="0 0 20 20"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            aria-hidden="true"
            className="w-4 h-4 text-[#111214] shrink-0"
          >
            <path d="M3 5h14M6 10h8M8.5 15h3" strokeLinecap="round" />
          </svg>
          {activeFilterCount > 0 ? (
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="px-2 py-0.5 rounded-full bg-[#FFF0EA] border border-[#F1C9B9] text-[#BF3E13] text-[11px] font-semibold num-tabular shrink-0">
                {pick(`已选 ${activeFilterCount}`, `${activeFilterCount} active`)}
              </span>
              <span className="text-xs text-[#111214] font-medium truncate">
                {activeSummaryTokens.slice(0, 3).join(' · ')}
                {activeSummaryTokens.length > 3 ? ` +${activeSummaryTokens.length - 3}` : ''}
              </span>
              <span className="text-[11px] text-[#8C9099] num-tabular shrink-0">
                (
                {mobileCollapsed
                  ? pick(`${totalFiltered}节`, `${totalFiltered}`)
                  : pick(`${totalFiltered}/${totalAll}节`, `${totalFiltered}/${totalAll}`)}
                )
              </span>
            </div>
          ) : (
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="text-xs font-semibold text-[#111214] shrink-0">
                {pick('筛选课表', 'Filter workouts')}
              </span>
              <span className="text-[11px] text-[#8C9099] num-tabular truncate">
                {mobileCollapsed
                  ? pick(
                      `时长 / 强度 / 标签 · 共 ${totalFiltered} 节`,
                      `Duration / Intensity / Tags · ${totalFiltered}`
                    )
                  : pick(`共 ${totalFiltered} 节`, `${totalFiltered} workouts`)}
              </span>
            </div>
          )}
        </button>

        <div className="flex items-center gap-1.5 shrink-0">
          {activeFilterCount > 0 && (
            <button
              type="button"
              onClick={handleResetAll}
              className="min-h-9 px-2.5 py-1 rounded-xl bg-[#FEF2F0] border border-[#F5C2B3] text-[#D94E1F] text-xs font-medium touch-manipulation active:scale-[0.98]"
            >
              {pick('清空', 'Clear')}
            </button>
          )}
          <button
            type="button"
            aria-expanded={!mobileCollapsed}
            onClick={() => toggleMobileCollapsed()}
            className="min-h-9 px-3 py-1 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-xs font-medium text-[#111214] inline-flex items-center gap-1 touch-manipulation active:bg-[#F1F0EB]"
          >
            <span>{mobileCollapsed ? pick('展开', 'Expand') : pick('收起', 'Collapse')}</span>
            <svg
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              aria-hidden="true"
              className={`w-3.5 h-3.5 text-[#5E626B] transition-transform ${
                mobileCollapsed ? '' : 'rotate-180'
              }`}
            >
              <path d="M4 6l4 4 4-4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        </div>
      </div>

      {/* Collapsible Filter Body on Mobile, Always Visible on Desktop (sm+) */}
      <div
        className={`${
          mobileCollapsed ? 'hidden sm:block' : 'block pt-2.5 mt-2 border-t border-[#F1F0EB]'
        } sm:pt-0 sm:mt-0 sm:border-t-0 space-y-3`}
      >
      {/* Row 1: Dedicated Full-Width Duration Grid on Mobile (>=44px touch targets, 0 horizontal scroll) + Intensity & Favorites */}
      <div className="space-y-2.5 sm:space-y-0 sm:flex sm:flex-wrap sm:items-center sm:justify-between sm:gap-2.5">
        <div className="space-y-2 sm:space-y-0 sm:flex sm:flex-wrap sm:items-center sm:gap-2">
          {/* Duration Tags: 4 equal full-width touch tiles on mobile, compact pills on sm+ */}
          <div className="space-y-1.5 sm:space-y-0">
            <div className="flex items-center justify-between sm:hidden px-0.5">
              <span className="text-[11px] font-medium text-[#5E626B]">
                {pick('时长区间（可多选）', 'Duration (multi-select)')}
              </span>
              {selectedDurations.size > 0 && (
                <button
                  type="button"
                  onClick={() => selectedDurations.forEach((d) => onToggleDuration(d))}
                  className="text-[11px] text-[#D94E1F] font-medium px-1.5 py-0.5 -mr-1.5 touch-manipulation"
                >
                  {pick('清除时长', 'Clear')}
                </button>
              )}
            </div>
            <div
              role="group"
              aria-label={pick('按课表时长筛选', 'Filter by workout duration')}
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
            aria-label={pick('按训练强度与收藏筛选', 'Filter by intensity and favorites')}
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
                  <span>{isEn ? opt.en : opt.zh}</span>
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
              <span>{pick('收藏', 'Saved')}</span>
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
              {pick(`重置 (${activeFilterCount})`, `Reset (${activeFilterCount})`)}
            </button>
          )}
          <select
            aria-label={pick('排序方式', 'Sort workouts')}
            value={sortMode}
            onChange={(e) => onSetSortMode(e.target.value as SortMode)}
            className="min-h-9 pl-3 pr-8.5 py-1.5 text-xs rounded-lg bg-[#FAF9F6] border border-[#E5E4DF] text-[#111214] focus:outline-none focus:border-[#111214]"
          >
            <option value="default">{pick(`推荐 (${totalFiltered})`, `Recommended (${totalFiltered})`)}</option>
            <option value="intensity">{pick('强度 ↓', 'Intensity ↓')}</option>
            <option value="duration">{pick('时长 ↑', 'Duration ↑')}</option>
            <option value="favorite">{pick('收藏 ↓', 'Favorites ↓')}</option>
          </select>
          <button
            type="button"
            aria-expanded={showAdvanced}
            onClick={() => {
              analytics.track('library_filter_advanced_toggle', { open: !showAdvanced, surface: 'desktop' });
              setShowAdvanced((v) => !v);
            }}
            title={pick('按 %FTP 范围过滤', 'Filter by %FTP range')}
            className={`min-h-9 px-2.5 py-1.5 text-xs rounded-lg border num-tabular transition-all ${
              showAdvanced || hasRange
                ? 'chip-selected'
                : 'bg-[#FAF9F6] border-[#E5E4DF] text-[#5E626B] hover:text-[#111214]'
            }`}
          >
            %FTP
          </button>
        </div>
      </div>

      {/* Row 2: Training Stimulus Tags (wrapped multi-row with >=38px touch height on mobile, zero awkward horizontal squinting) */}
      <div role="group" aria-label={pick('按训练类型标签筛选', 'Filter by training tags')} className="flex flex-wrap items-center gap-2 sm:gap-1.5">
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
              <span className={`ml-1.5 text-[11px] num-tabular ${active ? 'text-[#5E626B]' : 'text-[#8C9099]'}`}>
                {count}
              </span>
            </button>
          );
        })}

        {hiddenMobileTagCount > 0 && (
          <button
            type="button"
            aria-expanded={showAllMobileTags}
            onClick={() => {
              analytics.track('library_filter_more_tags_toggle', { expanded: !showAllMobileTags });
              setShowAllMobileTags((v) => !v);
            }}
            className="sm:hidden min-h-9 px-3.5 py-1.5 text-xs rounded-full border border-dashed border-[#D0CEC7] bg-white text-[#111214] font-medium touch-manipulation active:bg-[#FAF9F6]"
          >
            {showAllMobileTags
              ? pick('收起标签', 'Less tags')
              : pick(`更多标签 +${hiddenMobileTagCount}`, `More +${hiddenMobileTagCount}`)}
          </button>
        )}
      </div>

      {/* Row 3 (Mobile-only Bottom Action Bar): Sort + %FTP + Thumb-Friendly Collapse CTA */}
      <div className="flex sm:hidden items-center justify-between gap-2 pt-2.5 border-t border-[#F1F0EB]">
        <div className="flex items-center gap-1.5 min-w-0">
          <select
            aria-label={pick('排序方式', 'Sort workouts')}
            value={sortMode}
            onChange={(e) => onSetSortMode(e.target.value as SortMode)}
            className="min-h-10 pl-3 pr-8.5 py-1.5 text-xs rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-[#111214] focus:outline-none focus:border-[#111214] touch-manipulation"
          >
            <option value="default">{pick('推荐排序', 'Recommended')}</option>
            <option value="intensity">{pick('按强度 ↓', 'Intensity ↓')}</option>
            <option value="duration">{pick('按时长 ↑', 'Duration ↑')}</option>
            <option value="favorite">{pick('按收藏 ↓', 'Favorites ↓')}</option>
          </select>
          <button
            type="button"
            aria-expanded={showAdvanced}
            onClick={() => {
              analytics.track('library_filter_advanced_toggle', { open: !showAdvanced, surface: 'mobile' });
              setShowAdvanced((v) => !v);
            }}
            className={`min-h-10 px-3 py-1.5 text-xs rounded-xl border num-tabular transition-all touch-manipulation shrink-0 ${
              showAdvanced || hasRange
                ? 'chip-selected'
                : 'bg-[#FAF9F6] border-[#E5E4DF] text-[#5E626B]'
            }`}
          >
            %FTP
          </button>
        </div>

        <button
          type="button"
          onClick={() => toggleMobileCollapsed(true)}
          className="btn-primary min-h-10 px-3.5 py-1.5 rounded-xl text-xs font-semibold num-tabular shrink-0 inline-flex items-center gap-1 touch-manipulation"
        >
          <span>{pick(`查看 ${totalFiltered} 节`, `View ${totalFiltered}`)}</span>
          <svg
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            aria-hidden="true"
            className="w-3.5 h-3.5 rotate-180"
          >
            <path d="M4 6l4 4 4-4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </div>

      {/* Optional On-Demand %FTP Range Disclosure */}
      {showAdvanced && (
        <div className="flex items-center justify-between gap-2 flex-wrap pt-2.5 border-t border-[#F1F0EB] text-xs">
          <div className="flex items-center gap-2">
            <span className="text-xs text-[#5E626B]">{pick('NP 强度区间', 'NP range')}</span>
            <input
              type="number"
              inputMode="numeric"
              step="5"
              min="0"
              max="300"
              aria-label={pick('最低 %FTP', 'Min %FTP')}
              placeholder={pick('最低', 'Min')}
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
              aria-label={pick('最高 %FTP', 'Max %FTP')}
              placeholder={pick('最高', 'Max')}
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
              {pick('重置区间', 'Reset range')}
            </button>
          )}
        </div>
      )}
      </div>
    </div>
  );
});
