import { memo, useMemo } from 'react';
import { Workout, type CustomFuelProduct, formatDuration, getIntensityLevel } from '../types';
import { localizeWorkoutName, translateWorkoutCategory, useI18n } from '../i18n';
import { planMultiGelMix } from '../utils/multiGelPlanner';
import { WorkoutBarChart } from './WorkoutBarChart';

const CATEGORY_LABELS: Record<string, string> = {
  recovery: '恢复',
  endurance: '耐力',
  tempo: '节奏',
  sweetspot: '甜区',
  threshold: '阈值',
  vo2max: 'VO2max',
  anaerobic: '无氧',
  sprint: '冲刺',
  test: 'FTP测试',
  base: '基础',
  build: '进阶',
  specialty: '专项',
  polarized: '两极化',
  custom: '自定义',
};

interface WorkoutCardProps {
  workout: Workout;
  ftp: number;
  weightKg?: number;
  pantry?: CustomFuelProduct[];
  onSelect: (w: Workout) => void;
  isFavorite: boolean;
  onToggleFavorite: (id: string) => void;
  isCustom?: boolean;
  onDeleteCustom?: (id: string) => void;
}

export const WorkoutCard = memo(function WorkoutCard({
  workout,
  ftp,
  weightKg = 65,
  pantry,
  onSelect,
  isFavorite,
  onToggleFavorite,
  isCustom,
  onDeleteCustom,
}: WorkoutCardProps) {
  const { locale, isEn, pick } = useI18n();
  const intensity = getIntensityLevel(workout.normalized_power_pct);
  const npPct = Math.round(workout.normalized_power_pct * 100);
  const fuelBadge = useMemo(() => {
    if (!pantry || pantry.length === 0 || workout.duration_seconds < 3600) return null;
    const plan = planMultiGelMix({
      workout,
      pantry,
      ftp,
      weightKg,
      locale,
    });
    if (!plan.needsCarbs || plan.items.length === 0) return null;
    return plan.previewLabel;
  }, [workout, pantry, ftp, weightKg, locale]);

  const handleFavoriteClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    onToggleFavorite(workout.id);
  };

  return (
    <div
      onClick={() => onSelect(workout)}
      className="bg-white rounded-[18px] p-4 cursor-pointer hover:-translate-y-[1px] hover:shadow-[0_8px_24px_rgba(24,24,27,0.05)] active:scale-[0.995] transition-[transform,box-shadow] duration-150 ease-out group relative"
    >
      {/* Favorite button */}
      <button
        type="button"
        onClick={handleFavoriteClick}
        aria-label={isFavorite ? pick('取消收藏', 'Remove from favorites') : pick('收藏课表', 'Add to favorites')}
        className={`absolute top-3 right-3 z-10 w-8 h-8 flex items-center justify-center rounded-full transition-colors touch-manipulation ${
          isFavorite
            ? 'text-[#D94E1F] bg-[#FAF9F6]'
            : 'text-[#C2C0B8] hover:text-[#18181B] bg-white/85'
        }`}
        title={isFavorite ? pick('取消收藏', 'Remove from favorites') : pick('收藏', 'Favorite')}
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 24 24"
          fill={isFavorite ? 'currentColor' : 'none'}
          stroke="currentColor"
          strokeWidth={1.8}
          className="w-4 h-4"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M11.48 3.499a.562.562 0 011.04 0l2.125 5.111a.563.563 0 00.475.345l5.518.442c.499.04.701.663.321.988l-4.204 3.602a.563.563 0 00-.182.557l1.285 5.385a.562.562 0 01-.84.61l-4.725-2.885a.563.563 0 00-.586 0L6.982 20.54a.562.562 0 01-.84-.61l1.285-5.386a.562.562 0 00-.182-.557l-4.204-3.602a.563.563 0 01.321-.988l5.518-.442a.563.563 0 00.475-.345L11.48 3.5z"
          />
        </svg>
      </button>

      {/* Colorful Z1-Z7 bar chart thumbnail (explicitly preserved per user request) */}
      <div className="mb-3.5 h-[80px]">
        <WorkoutBarChart workout={workout} compact />
      </div>

      {/* Info */}
      <h3 className="text-sm font-semibold text-[#111214] truncate group-hover:text-[#D94E1F] transition-colors tracking-tight">
        {localizeWorkoutName(workout.name, locale)}
      </h3>

      <div className="flex items-center justify-between mt-2 text-xs text-[#5E626B] num-tabular">
        <span>{formatDuration(workout.duration_seconds, locale)}</span>
        <span className="inline-flex items-center gap-1.5 font-medium text-[#111214]">
          <span
            className={`inline-block w-1.5 h-1.5 rounded-full ${
              intensity === 'easy'
                ? 'bg-[#22C55E]'
                : intensity === 'medium'
                  ? 'bg-[#EAB308]'
                  : 'bg-[#D94E1F]'
            }`}
          />
          {npPct}% FTP
        </span>
      </div>

      <div className="flex items-center gap-1.5 mt-2.5 pt-2.5 border-t border-[#F2F2EE]">
        {isCustom && (
          <span className="px-2 py-0.5 bg-[#18181B] text-white text-[10px] rounded-md font-medium">
            {pick('自定义', 'Custom')}
          </span>
        )}
        <span className="px-2 py-0.5 bg-[#F4F4F0] text-[#71717A] text-[10px] rounded-md shrink-0">
          {isEn
            ? translateWorkoutCategory(workout.category, 'en')
            : CATEGORY_LABELS[workout.category] || workout.category}
        </span>
        {fuelBadge && !isCustom && (
          <span
            className="ml-auto text-[10.5px] text-[#71717A] num-tabular truncate"
            title={fuelBadge}
          >
            {fuelBadge}
          </span>
        )}
        {isCustom && onDeleteCustom && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              onDeleteCustom(workout.id);
            }}
            className="ml-auto px-1.5 py-0.5 text-[11px] text-[#8C9099] hover:text-[#D94E1F] transition-colors"
            title={pick('删除自定义课程', 'Delete custom workout')}
          >
            {pick('删除', 'Delete')}
          </button>
        )}
      </div>
    </div>
  );
});
