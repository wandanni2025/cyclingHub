import { memo } from 'react';
import { Workout, formatDuration, getIntensityLevel } from '../types';
import { WorkoutBarChart } from './WorkoutBarChart';

interface WorkoutCardProps {
  workout: Workout;
  ftp: number;
  onSelect: (w: Workout) => void;
  isFavorite: boolean;
  onToggleFavorite: (id: string) => void;
  isCustom?: boolean;
  onDeleteCustom?: (id: string) => void;
}

export const WorkoutCard = memo(function WorkoutCard({ workout, ftp: _ftp, onSelect, isFavorite, onToggleFavorite, isCustom, onDeleteCustom }: WorkoutCardProps) {
  const intensity = getIntensityLevel(workout.normalized_power_pct);
  const npPct = Math.round(workout.normalized_power_pct * 100);

  const intensityStyles = {
    easy: 'text-green-400',
    medium: 'text-yellow-400',
    hard: 'text-red-400',
  };

  const handleFavoriteClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    onToggleFavorite(workout.id);
  };

  return (
    <div
      onClick={() => onSelect(workout)}
      className="bg-gray-800/80 border border-gray-700/50 rounded-xl p-4 cursor-pointer hover:border-gray-600 hover:bg-gray-800 transition-all group relative"
    >
      {/* Favorite button */}
      <button
        onClick={handleFavoriteClick}
        className={`absolute top-3 right-3 z-10 w-8 h-8 flex items-center justify-center rounded-full transition-all ${
          isFavorite
            ? 'text-yellow-400 hover:text-yellow-300'
            : 'text-gray-600 hover:text-yellow-400'
        }`}
        title={isFavorite ? '取消收藏' : '收藏'}
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 24 24"
          fill={isFavorite ? 'currentColor' : 'none'}
          stroke="currentColor"
          strokeWidth={2}
          className="w-5 h-5"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M11.48 3.499a.562.562 0 011.04 0l2.125 5.111a.563.563 0 00.475.345l5.518.442c.499.04.701.663.321.988l-4.204 3.602a.563.563 0 00-.182.557l1.285 5.385a.562.562 0 01-.84.61l-4.725-2.885a.563.563 0 00-.586 0L6.982 20.54a.562.562 0 01-.84-.61l1.285-5.386a.562.562 0 00-.182-.557l-4.204-3.602a.563.563 0 01.321-.988l5.518-.442a.563.563 0 00.475-.345L11.48 3.5z"
          />
        </svg>
      </button>
      {/* Bar chart thumbnail */}
      <div className="mb-3 h-[80px]">
        <WorkoutBarChart workout={workout} compact />
      </div>

      {/* Info */}
      <h3 className="text-sm font-semibold text-white truncate group-hover:text-blue-400 transition-colors">
        {workout.name}
      </h3>

      <div className="flex items-center gap-3 mt-1.5 text-xs text-gray-400">
        <span className="inline-flex items-center gap-1">
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="currentColor" className="w-3.5 h-3.5"><path fillRule="evenodd" d="M8 1a.75.75 0 01.75.75v6.5a.75.75 0 01-1.5 0v-6.5A.75.75 0 018 1zM8 11a1 1 0 100 2 1 1 0 000-2z" clipRule="evenodd" /><path fillRule="evenodd" d="M8 15A7 7 0 108 1a7 7 0 000 14zm0-1.5a5.5 5.5 0 100-11 5.5 5.5 0 000 11z" clipRule="evenodd" /></svg>
          {formatDuration(workout.duration_seconds)}
        </span>
        <span className={intensityStyles[intensity]}>
          {intensity === 'easy' ? <span className="inline-block w-2 h-2 rounded-full bg-green-500" /> : intensity === 'medium' ? <span className="inline-block w-2 h-2 rounded-full bg-yellow-500" /> : <span className="inline-block w-2 h-2 rounded-full bg-red-500" />} {npPct}% FTP
        </span>
      </div>

      <div className="flex items-center gap-1.5 mt-2">
        {isCustom && (
          <span className="px-1.5 py-0.5 bg-blue-600/30 text-blue-300 text-[10px] rounded border border-blue-500/30">
            自定义
          </span>
        )}
        <span className="px-1.5 py-0.5 bg-gray-700/50 text-gray-400 text-[10px] rounded">
          {workout.category}
        </span>
        {isCustom && onDeleteCustom && (
          <button
            onClick={(e) => { e.stopPropagation(); onDeleteCustom(workout.id); }}
            className="ml-auto px-1.5 py-0.5 text-[10px] text-gray-500 hover:text-red-400 transition-colors"
            title="删除自定义课程"
          >
            删除
          </button>
        )}
      </div>
    </div>
  );
});