import { useState, useMemo } from 'react';
import { Workout, formatDuration, getIntensityLevel, expandBlocks } from '../types';
import { WorkoutBarChart, ZoneDistribution } from './WorkoutBarChart';
import { BlockList } from './BlockList';
import { syncToIntervals } from '../services/intervalsSync';

function toLocalDateString(d: Date): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

interface WorkoutModalProps {
  workout: Workout;
  ftp: number;
  onClose: () => void;
  isFavorite: boolean;
  onToggleFavorite: (id: string) => void;
  onCopyAndEdit?: (workout: Workout) => void;
}

export function WorkoutModal({ workout, ftp, onClose, isFavorite, onToggleFavorite, onCopyAndEdit }: WorkoutModalProps) {
  const expandedBlocks = useMemo(() => expandBlocks(workout.blocks), [workout.blocks]);
  const [syncing, setSyncing] = useState(false);
  const [syncDate, setSyncDate] = useState(toLocalDateString(new Date()));
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);

  const intensity = getIntensityLevel(workout.normalized_power_pct);
  const intensityLabel = intensity === 'easy' ? <><span className="inline-block w-2 h-2 rounded-full bg-green-500 mr-1" />Easy</> : intensity === 'medium' ? <><span className="inline-block w-2 h-2 rounded-full bg-yellow-500 mr-1" />Medium</> : <><span className="inline-block w-2 h-2 rounded-full bg-red-500 mr-1" />Hard</>;
  const npWatts = Math.round(workout.normalized_power_pct * ftp);

  const handleSync = async (date: string) => {
    // Check if auth is configured (either OAuth token or API key)
    const accessToken = localStorage.getItem('intervals_icu_access_token');
    const apiKey = localStorage.getItem('intervals_icu_api_key');
    if (!accessToken && !apiKey) {
      setToast({ message: '请先连接 Intervals.icu 账户或输入 API Key', type: 'error' });
      return;
    }

    setSyncing(true);
    setToast(null);
    try {
      await syncToIntervals(workout, ftp, date);
      setToast({ message: `"${workout.name}" 已同步到 Intervals.icu (${date})`, type: 'success' });
    } catch (err: any) {
      setToast({ message: `同步失败: ${err.message}`, type: 'error' });
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" onClick={onClose}>
      {/* Backdrop */}
      <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" />

      {/* Modal */}
      <div
        className="relative w-full max-w-2xl max-h-[90vh] bg-gray-900 border border-gray-700 rounded-xl shadow-2xl overflow-hidden flex flex-col"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-6 pt-5 pb-4 border-b border-gray-800">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <h2 className="text-xl font-bold text-white truncate">{workout.name}</h2>
              <div className="flex items-center gap-3 mt-1 text-sm text-gray-400">
                <span className="inline-flex items-center gap-1">
                  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="currentColor" className="w-3.5 h-3.5"><path fillRule="evenodd" d="M8 1a.75.75 0 01.75.75v6.5a.75.75 0 01-1.5 0v-6.5A.75.75 0 018 1zM8 11a1 1 0 100 2 1 1 0 000-2z" clipRule="evenodd" /><path fillRule="evenodd" d="M8 15A7 7 0 108 1a7 7 0 000 14zm0-1.5a5.5 5.5 0 100-11 5.5 5.5 0 000 11z" clipRule="evenodd" /></svg>
                  {formatDuration(workout.duration_seconds)}
                </span>
                <span>{intensityLabel}</span>
                <span>NP: {Math.round(workout.normalized_power_pct * 100)}% ({npWatts}W)</span>
              </div>
            </div>
            <div className="flex items-center gap-5 shrink-0">
              <button
                onClick={() => onToggleFavorite(workout.id)}
                className={`w-8 h-8 flex items-center justify-center rounded-lg transition-colors ${
                  isFavorite
                    ? 'text-yellow-400 hover:text-yellow-300 hover:bg-gray-700'
                    : 'text-gray-400 hover:text-yellow-400 hover:bg-gray-700'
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
              <button
                onClick={onClose}
                className="w-8 h-8 flex items-center justify-center rounded-lg hover:bg-gray-700 text-gray-400 hover:text-white transition-colors"
              >
                <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="w-5 h-5">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
          </div>

          {workout.description && (
            <p className="mt-3 text-sm text-gray-400 leading-relaxed">{workout.description}</p>
          )}

          <div className="flex items-center gap-2 mt-3">
            <span className="px-2 py-0.5 bg-gray-800 text-gray-400 text-xs rounded">{workout.category}</span>
          </div>
        </div>

        {/* Body - scrollable */}
        <div className="flex-1 overflow-y-auto px-6 py-4 space-y-5">
          {/* Bar chart */}
          <div>
            <h4 className="text-sm font-semibold text-gray-300 mb-2">训练概览</h4>
            <WorkoutBarChart workout={workout} ftp={ftp} showDuration />
          </div>

          {/* Zone distribution */}
          <ZoneDistribution workout={workout} ftp={ftp} />

          {/* Block details */}
          <BlockList workout={workout} ftp={ftp} />
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-gray-800 flex items-center justify-between">
          <div className="text-xs text-gray-500">
            {expandedBlocks.length} 段 · {workout.source}
          </div>
          <div className="flex items-center gap-2">
            {onCopyAndEdit && (
              <button
                onClick={() => onCopyAndEdit(workout)}
                className="px-3 py-2 bg-purple-600 hover:bg-purple-500 text-white text-sm font-medium rounded-lg transition-colors flex items-center gap-1.5"
              >
                <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-4 h-4">
                  <path d="M7 3.5A1.5 1.5 0 018.5 2h3.879a1.5 1.5 0 011.06.44l3.122 3.12A1.5 1.5 0 0117 6.622V12.5a1.5 1.5 0 01-1.5 1.5h-1v-3.379a3 3 0 00-.879-2.121L10.5 5.379A3 3 0 008.379 4.5H7v-1z" />
                  <path d="M4.5 6A1.5 1.5 0 003 7.5v9A1.5 1.5 0 004.5 18h7a1.5 1.5 0 001.5-1.5v-5.879a1.5 1.5 0 00-.44-1.06L9.44 6.439A1.5 1.5 0 008.378 6H4.5z" />
                </svg>
                复制并编辑
              </button>
            )}
            {showDatePicker && (
              <div className="flex items-center gap-2">
                <input
                  type="date"
                  value={syncDate}
                  onChange={e => setSyncDate(e.target.value)}
                  className="px-2 py-1.5 bg-gray-800 border border-gray-600 text-white text-sm rounded-lg focus:outline-none focus:border-blue-500"
                />
                <button
                  onClick={() => handleSync(syncDate)}
                  disabled={syncing}
                  className="px-3 py-2 bg-green-600 hover:bg-green-500 disabled:bg-gray-600 disabled:cursor-not-allowed text-white text-sm font-medium rounded-lg transition-colors"
                >
                  {syncing ? '同步中...' : '确认同步'}
                </button>
              </div>
            )}
            <button
              onClick={() => { setShowDatePicker(false); handleSync(toLocalDateString(new Date())); }}
              disabled={syncing}
              className="px-3 py-2 bg-blue-600 hover:bg-blue-500 disabled:bg-gray-600 disabled:cursor-not-allowed text-white text-sm font-medium rounded-lg transition-colors flex items-center gap-1.5"
            >
              {syncing ? (
                <>
                  <span className="inline-block w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  同步中...
                </>
              ) : (
                <>同步到今天</>
              )}
            </button>
            <button
              onClick={() => setShowDatePicker(prev => !prev)}
              disabled={syncing}
              className="px-3 py-2 bg-gray-700 hover:bg-gray-600 disabled:bg-gray-600 disabled:cursor-not-allowed text-white text-sm font-medium rounded-lg transition-colors flex items-center gap-1.5"
            >
              选择日期同步
            </button>
          </div>
        </div>

        {/* Toast */}
        {toast && (
          <div
            className={`absolute bottom-20 left-1/2 -translate-x-1/2 px-4 py-2 rounded-lg text-sm font-medium shadow-lg transition-all ${
              toast.type === 'success'
                ? 'bg-green-900/90 text-green-200 border border-green-700'
                : 'bg-red-900/90 text-red-200 border border-red-700'
            }`}
            onClick={() => setToast(null)}
          >
            {toast.message}
          </div>
        )}
      </div>
    </div>
  );
}