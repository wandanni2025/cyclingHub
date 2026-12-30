import { useState, useMemo, useEffect } from 'react';
import { Workout, formatDuration, getIntensityLevel, expandBlocks } from '../types';
import { useI18n, localizeWorkoutName, localizeWorkoutDescription } from '../i18n';
import { WorkoutBarChart, ZoneDistribution } from './WorkoutBarChart';
import { BlockList } from './BlockList';
import { syncToIntervals } from '../services/intervalsSync';
import { hydrateWorkoutDetail } from '../services/workoutCatalog';
import { apiClient } from '../services/apiClient';
import { analytics } from '../services/analytics';
import {
  buildCheatCardSummary,
  downloadWorkoutFit,
  downloadWorkoutZwo,
} from '../services/workoutExport';

function toLocalDateString(d: Date): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

interface WorkoutModalProps {
  workout: Workout;
  ftp: number;
  defaultDate?: string;
  authenticated?: boolean;
  icuConnected?: boolean;
  onClose: () => void;
  isFavorite: boolean;
  onToggleFavorite: (id: string) => void;
  onCopyAndEdit?: (workout: Workout) => void;
  onGoConnect?: () => void;
  onGoCalendar?: () => void;
  onRequireAuth?: () => void;
  onScheduled?: () => void;
}

export function WorkoutModal({
  workout,
  ftp,
  defaultDate,
  authenticated = false,
  icuConnected = false,
  onClose,
  isFavorite,
  onToggleFavorite,
  onCopyAndEdit,
  onGoCalendar,
  onRequireAuth,
  onScheduled,
}: WorkoutModalProps) {
  const { locale, isEn, pick } = useI18n();
  const [hydrated, setHydrated] = useState<Workout>(workout);
  const [loadingDetail, setLoadingDetail] = useState(workout.blocks.length === 0);
  const [scheduling, setScheduling] = useState(false);
  const [syncDate, setSyncDate] = useState(defaultDate || toLocalDateString(new Date()));
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error'; showCalendarCta?: boolean } | null>(null);

  useEffect(() => {
    if (defaultDate) setSyncDate(defaultDate);
  }, [defaultDate]);

  useEffect(() => {
    let active = true;
    setHydrated(workout);
    if (workout.blocks.length === 0) {
      setLoadingDetail(true);
      hydrateWorkoutDetail(workout)
        .then((full) => {
          if (active) setHydrated(full);
        })
        .finally(() => {
          if (active) setLoadingDetail(false);
        });
    } else {
      setLoadingDetail(false);
    }
    return () => {
      active = false;
    };
  }, [workout]);

  const expandedBlocks = useMemo(() => expandBlocks(hydrated.blocks), [hydrated.blocks]);
  const intensity = getIntensityLevel(hydrated.normalized_power_pct);
  const npWatts = Math.round(hydrated.normalized_power_pct * ftp);

  // One unified button: schedules to CyclingHub calendar AND auto-syncs to Intervals.icu when connected
  const handleScheduleToCalendar = async () => {
    if (!authenticated) {
      onRequireAuth?.();
      return;
    }
    setScheduling(true);
    setToast(null);
    try {
      await apiClient.scheduleCalendarItem({
        date: syncDate,
        source: hydrated.source === 'custom' ? 'custom' : 'library',
        workout: hydrated,
        workoutId: hydrated.id,
        title: hydrated.name,
      });
      analytics.track('calendar_schedule_workout', {
        workoutId: hydrated.id,
        date: syncDate,
        surface: 'workout_modal',
      });
      onScheduled?.();

      if (icuConnected) {
        try {
          const res = await syncToIntervals(hydrated, ftp, syncDate, true);
          analytics.track('workout_icu_sync', {
            workoutId: hydrated.id,
            date: syncDate,
            ok: true,
            allPctFtp: Boolean(res.verification.allStepsUsePctFtp),
            surface: 'workout_modal_auto',
          });
          setToast({
            message: pick(
              `已排入日历并自动同步至 Intervals.icu（${syncDate}）`,
              `Scheduled & synced to Intervals.icu (${syncDate})`
            ),
            type: 'success',
            showCalendarCta: true,
          });
        } catch (icuErr: any) {
          analytics.track('workout_icu_sync', {
            workoutId: hydrated.id,
            date: syncDate,
            ok: false,
            surface: 'workout_modal_auto',
          });
          setToast({
            message: pick(
              `已排入日历（${syncDate}），Intervals.icu 同步失败：${icuErr?.message || '请稍后重试'}`,
              `Scheduled (${syncDate}), but Intervals.icu sync failed: ${icuErr?.message || 'Please try again'}`
            ),
            type: 'error',
            showCalendarCta: true,
          });
        }
      } else {
        setToast({
          message: pick(`已排入训练日历（${syncDate}）`, `Scheduled on calendar (${syncDate})`),
          type: 'success',
          showCalendarCta: true,
        });
      }
    } catch (err: any) {
      setToast({
        message: pick(
          `排课失败：${err?.message || '请稍后重试'}`,
          `Failed to schedule: ${err?.message || 'Please try again'}`
        ),
        type: 'error',
      });
    } finally {
      setScheduling(false);
    }
  };

  const handleExportFit = () => {
    try {
      downloadWorkoutFit(hydrated, ftp, {
        powerMode: 'pct_ftp',
        foldRepeats: true,
        splitRamps: true,
      });
      analytics.track('workout_export_fit', { workoutId: hydrated.id, surface: 'workout_modal' });
      setToast({ message: pick('已导出 .FIT 课表文件', 'Exported .FIT workout'), type: 'success' });
    } catch (err: any) {
      setToast({
        message: pick(
          `导出 .FIT 失败：${err?.message || '请重试'}`,
          `.FIT export failed: ${err?.message || 'Please try again'}`
        ),
        type: 'error',
      });
    }
  };

  const handleExportZwo = () => {
    downloadWorkoutZwo(hydrated);
    analytics.track('workout_export_zwo', { workoutId: hydrated.id, surface: 'workout_modal' });
    setToast({ message: pick('已导出 .ZWO 课表文件', 'Exported .ZWO workout'), type: 'success' });
  };

  const handleCopyCheat = async () => {
    const summary = buildCheatCardSummary(hydrated, ftp, locale);
    try {
      await navigator.clipboard.writeText(summary.plainText);
      analytics.track('workout_cheat_copy', { workoutId: hydrated.id, surface: 'workout_modal' });
      setToast({ message: pick('已复制课表速记', 'Cheat card copied'), type: 'success' });
    } catch {
      setToast({ message: summary.oneLiner, type: 'success' });
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={onClose}>
      <div className="absolute inset-0 bg-[#18181B]/35 backdrop-blur-[3px]" />

      <div
        className="relative w-full max-w-2xl max-h-[90dvh] sm:max-h-[90vh] bg-white rounded-t-[20px] sm:rounded-[20px] shadow-2xl overflow-hidden flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 sm:px-7 pt-5 sm:pt-6 pb-4 border-b border-[#F2F2EE]">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-lg sm:text-xl font-semibold text-[#18181B] truncate tracking-tight">
                {localizeWorkoutName(hydrated.name, locale)}
              </h2>
              <div className="flex items-center gap-2.5 mt-1.5 text-xs text-[#71717A] flex-wrap num-tabular">
                <span>{formatDuration(hydrated.duration_seconds, locale)}</span>
                <span>·</span>
                <span className="capitalize">
                  {isEn
                    ? intensity === 'easy'
                      ? 'Easy'
                      : intensity === 'medium'
                        ? 'Moderate'
                        : 'Hard'
                    : intensity}
                </span>
                <span>·</span>
                <span>
                  NP <strong className="text-[#18181B]">{Math.round(hydrated.normalized_power_pct * 100)}%</strong> ({npWatts}W)
                </span>
                <span>·</span>
                <span>
                  {pick(
                    `${expandedBlocks.length} 段`,
                    `${expandedBlocks.length} ${expandedBlocks.length === 1 ? 'block' : 'blocks'}`
                  )}
                </span>
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                onClick={() => onToggleFavorite(hydrated.id)}
                className={`w-8 h-8 flex items-center justify-center rounded-lg transition-colors ${
                  isFavorite
                    ? 'text-[#D94E1F] bg-[#F7F7F5]'
                    : 'text-[#A1A1AA] hover:text-[#18181B] hover:bg-[#F5F5F2]'
                }`}
                title={isFavorite ? pick('取消收藏', 'Remove from favorites') : pick('收藏', 'Favorite')}
              >
                ★
              </button>
              <button
                onClick={onClose}
                className="w-8 h-8 flex items-center justify-center rounded-lg hover:bg-[#F5F5F2] text-[#A1A1AA] hover:text-[#18181B] transition-colors"
                aria-label={pick('关闭', 'Close')}
              >
                ✕
              </button>
            </div>
          </div>

          {hydrated.description && (
            <p className="mt-3 text-[13px] text-[#71717A] leading-relaxed">
              {localizeWorkoutDescription(hydrated.description, locale)}
            </p>
          )}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 sm:px-7 py-5 space-y-5">
          <WorkoutBarChart workout={hydrated} ftp={ftp} showDuration />

          {loadingDetail ? (
            <div className="py-6 text-center text-xs text-[#A1A1AA]">
              {pick('正在加载完整功率段详情…', 'Loading workout blocks…')}
            </div>
          ) : (
            <>
              <ZoneDistribution workout={hydrated} ftp={ftp} />
              <BlockList workout={hydrated} ftp={ftp} />
            </>
          )}

          {toast && (
            <div
              className={`px-4 py-3 rounded-xl text-xs flex items-center justify-between gap-2 ${
                toast.type === 'success'
                  ? 'bg-[#F7F7F5] text-[#18181B]'
                  : 'bg-[#FEF2F0] text-[#B42318]'
              }`}
            >
              <span>{toast.message}</span>
              {toast.showCalendarCta && onGoCalendar && (
                <button
                  type="button"
                  onClick={() => {
                    analytics.track('workout_modal_go_calendar', { workoutId: hydrated.id });
                    onClose();
                    onGoCalendar();
                  }}
                  className="text-xs font-medium text-[#D94E1F] hover:underline shrink-0"
                >
                  {pick('看日历 →', 'View Calendar →')}
                </button>
              )}
            </div>
          )}
        </div>

        {/* Footer — 1 unified Schedule CTA (auto-syncs ICU when connected) + clean exports */}
        <div className="px-5 sm:px-7 pt-3.5 pb-[max(1rem,env(safe-area-inset-bottom))] sm:py-4 border-t border-[#F2F2EE] bg-[#FAFAFA] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              type="button"
              disabled={loadingDetail}
              onClick={handleExportFit}
              className="btn-surface h-8.5 px-3 text-xs font-medium rounded-[9px] disabled:opacity-50"
            >
              {pick('导出 .FIT', 'Export .FIT')}
            </button>
            <button
              type="button"
              disabled={loadingDetail}
              onClick={handleExportZwo}
              className="btn-surface h-8.5 px-3 text-xs font-medium rounded-[9px] disabled:opacity-50"
            >
              {pick('导出 .ZWO', 'Export .ZWO')}
            </button>
            <button
              type="button"
              disabled={loadingDetail}
              onClick={handleCopyCheat}
              className="h-8.5 px-2.5 text-xs text-[#71717A] hover:text-[#18181B] transition-colors disabled:opacity-50"
            >
              {pick('复制速记', 'Cheat Card')}
            </button>
            {onCopyAndEdit && (
              <button
                type="button"
                disabled={loadingDetail}
                onClick={() => onCopyAndEdit(hydrated)}
                className="h-8.5 px-2.5 text-xs text-[#71717A] hover:text-[#18181B] transition-colors disabled:opacity-50"
              >
                {hydrated.source === 'custom'
                  ? pick('编辑', 'Edit')
                  : pick('创建副本编辑', 'Duplicate & Edit')}
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <input
              type="date"
              value={syncDate}
              onChange={(e) => {
                if (e.target.value) {
                  analytics.track('workout_schedule_date_change', {
                    workoutId: hydrated.id,
                    date: e.target.value,
                  });
                }
                setSyncDate(e.target.value);
              }}
              className="field h-8.5 px-2.5 text-xs rounded-[9px] num-tabular"
            />
            <button
              type="button"
              disabled={loadingDetail || scheduling}
              onClick={handleScheduleToCalendar}
              className="btn-primary flex-1 sm:flex-none h-8.5 px-4 text-xs font-medium rounded-[9px] disabled:opacity-50"
            >
              {scheduling ? pick('同步中…', 'Syncing…') : pick('排入日历', 'Schedule')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
