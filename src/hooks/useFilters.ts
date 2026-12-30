import { useState, useMemo, useCallback } from 'react';
import { Workout, IntensityLevel as IntLevel, getIntensityLevel } from '../types';
import { useI18n, TAG_LABELS_I18N } from '../i18n';

export type DurationFilter = 'short' | 'medium' | 'long' | 'extralong';
export type SortMode = 'default' | 'intensity' | 'duration' | 'favorite';
export type IntensityLevel = IntLevel;
export type TagFilter = string;

const DURATION_RANGES: Record<DurationFilter, [number, number]> = {
  short: [0, 3600],
  medium: [3600, 5400],
  long: [5400, 7200],
  extralong: [7200, Infinity],
};

const DURATION_LABELS: Record<DurationFilter, string> = {
  short: '< 60m',
  medium: '60-90m',
  long: '90-120m',
  extralong: '120m+',
};

const INTENSITY_RANGES: Record<IntensityLevel, [number, number]> = {
  easy: [0.0, 0.55],
  medium: [0.55, 0.85],
  hard: [0.85, Infinity],
};

const INTENSITY_LABELS: Record<IntensityLevel, string> = {
  easy: 'Easy',
  medium: 'Medium',
  hard: 'Hard',
};

export const TAG_OPTIONS: { key: string; label: string }[] = [
  { key: 'interval', label: '间歇' },
  { key: 'endurance', label: '耐力' },
  { key: 'threshold', label: '阈值' },
  { key: 'sweetspot', label: '甜区' },
  { key: 'vo2max', label: 'VO2max' },
  { key: 'tempo', label: '节奏' },
  { key: 'anaerobic', label: '无氧' },
  { key: 'recovery', label: '恢复' },
  { key: 'sprint', label: '冲刺' },
  { key: 'test', label: '测试' },
  { key: 'custom', label: '自定义' },
];

// Dynamic tag extraction helper — excludes trainerroad-related tags from filter buttons
function extractAllTagKeys(workouts: Workout[]): string[] {
  const tagSet = new Set<string>();
  for (const w of workouts) {
    for (const t of w.tags) {
      if (!t.toLowerCase().includes('trainerroad')) tagSet.add(t);
    }
    if (w.category && !w.category.toLowerCase().includes('trainerroad')) {
      tagSet.add(w.category);
    }
  }
  return Array.from(tagSet);
}

export const TAG_DISPLAY_LABELS: Record<string, string> = {
  interval: '间歇',
  endurance: '耐力',
  threshold: '阈值',
  sweetspot: '甜区',
  vo2max: 'VO2max',
  tempo: '节奏',
  anaerobic: '无氧',
  recovery: '恢复',
  sprint: '冲刺',
  test: '测试',
  base: '基础',
  build: '进阶',
  specialty: '专项',
  polarized: '两极化',
  training_plan: '训练计划',
  'training-plan': '训练计划',
  '爬坡': '爬坡',
  '专项': '专项',
  '低踏频': '低踏频',
  '比赛模拟': '比赛模拟',
  'over-under': 'Over-Under',
  '重复': '重复间歇',
  sufferfest: 'Sufferfest',
  zwift: 'Zwift',
  general: '综合',
  custom: '自定义',
};

export function useFilters(workouts: Workout[]) {
  const { locale: activeLocale } = useI18n();
  const localizedTagLabels = TAG_LABELS_I18N[activeLocale];
  const [selectedDurations, setSelectedDurations] = useState<Set<DurationFilter>>(new Set());
  const [selectedIntensities, setSelectedIntensities] = useState<Set<IntensityLevel>>(new Set());
  const [selectedTags, setSelectedTags] = useState<Set<TagFilter>>(new Set());
  const [intensityRange, setIntensityRange] = useState<[number | null, number | null]>([null, null]);
  const [sortMode, setSortMode] = useState<SortMode>('default');
  const [showFavoritesOnly, setShowFavoritesOnly] = useState(false);

  // Dynamically extract all tag keys from workout data (tags + category)
  const allTagKeys = useMemo(() => {
    const keys = extractAllTagKeys(workouts);
    // Count occurrences for sorting
    const tagCounts: Record<string, number> = {};
    for (const w of workouts) {
      for (const t of w.tags) tagCounts[t] = (tagCounts[t] || 0) + 1;
      if (w.category) tagCounts[w.category] = (tagCounts[w.category] || 0) + 1;
    }
    return keys.sort((a, b) => (tagCounts[b] || 0) - (tagCounts[a] || 0));
  }, [workouts]);

  const toggleDuration = useCallback((d: DurationFilter) => {
    setSelectedDurations(prev => {
      const next = new Set(prev);
      if (next.has(d)) next.delete(d); else next.add(d);
      return next;
    });
  }, []);

  const toggleIntensity = useCallback((i: IntensityLevel) => {
    setSelectedIntensities(prev => {
      const next = new Set(prev);
      if (next.has(i)) next.delete(i); else next.add(i);
      return next;
    });
  }, []);

  const toggleTag = useCallback((t: TagFilter) => {
    setSelectedTags(prev => {
      const next = new Set(prev);
      if (next.has(t)) next.delete(t); else next.add(t);
      return next;
    });
  }, []);

  const setIntensityMin = useCallback((v: number | null) => {
    setIntensityRange(prev => [v, prev[1]]);
  }, []);

  const setIntensityMax = useCallback((v: number | null) => {
    setIntensityRange(prev => [prev[0], v]);
  }, []);

  const filtered = useMemo(() => {
    const hasDuration = selectedDurations.size > 0;
    const hasIntensity = selectedIntensities.size > 0;
    const hasTags = selectedTags.size > 0;
    const [minInt, maxInt] = intensityRange;
    const hasMinInt = minInt !== null;
    const hasMaxInt = maxInt !== null;

    // Single-pass filter for all conditions + remove invalid zero-block workouts (allow lazy-indexed workouts with preview_bars)
    let result = workouts.filter(w => {
      if (w.blocks.length > 0 && w.blocks.some(block => block.duration === 0 || (block.type !== 'FreeRide' && ((block.power !== undefined && block.power === 0) || (block.powerLow !== undefined && block.powerLow === 0) || (block.powerHigh !== undefined && block.powerHigh === 0))))) {
        return false;
      }
      if (hasDuration && !selectedDurations.has(getDurationFilter(w.duration_seconds))) return false;
      if (hasIntensity && !selectedIntensities.has(getIntensityLevel(w.normalized_power_pct))) return false;
      if (hasTags && !(w.tags.some(t => selectedTags.has(t)) || selectedTags.has(w.category))) return false;
      if (hasMinInt && w.normalized_power_pct < minInt!) return false;
      if (hasMaxInt && w.normalized_power_pct > maxInt!) return false;
      if (showFavoritesOnly && !w.favoriteAt) return false;
      return true;
    });

    if (sortMode === 'intensity') {
      result = result.sort((a, b) => b.normalized_power_pct - a.normalized_power_pct);
    } else if (sortMode === 'duration') {
      result = result.sort((a, b) => a.duration_seconds - b.duration_seconds);
    } else if (sortMode === 'favorite') {
      result = result.sort((a, b) => {
        if (a.favoriteAt && !b.favoriteAt) return -1;
        if (!a.favoriteAt && b.favoriteAt) return 1;
        if (a.favoriteAt && b.favoriteAt) return b.favoriteAt.localeCompare(a.favoriteAt);
        return 0;
      });
    }

    return result;
  }, [workouts, selectedDurations, selectedIntensities, selectedTags, intensityRange, sortMode, showFavoritesOnly]);

  const counts = useMemo(() => {
    const dc: Record<string, number> = {};
    const ic: Record<string, number> = {};
    const tc: Record<string, number> = {};
    for (const d of Object.keys(DURATION_RANGES) as DurationFilter[]) dc[d] = 0;
    for (const i of Object.keys(INTENSITY_RANGES) as IntensityLevel[]) ic[i] = 0;
    for (const t of allTagKeys) tc[t] = 0;

    for (const w of workouts) {
      dc[getDurationFilter(w.duration_seconds)]++;
      ic[getIntensityLevel(w.normalized_power_pct)]++;
      for (const tag of w.tags) {
        if (tag in tc) tc[tag]++;
      }
      if (w.category && w.category in tc) tc[w.category]++;
    }
    return { duration: dc, intensity: ic, tags: tc };
  }, [workouts, allTagKeys]);

  return {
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
    DURATION_LABELS,
    INTENSITY_LABELS,
    TAG_DISPLAY_LABELS: localizedTagLabels,
  };
}

function getDurationFilter(seconds: number): DurationFilter {
  if (seconds < 3600) return 'short';
  if (seconds < 5400) return 'medium';
  if (seconds < 7200) return 'long';
  return 'extralong';
}