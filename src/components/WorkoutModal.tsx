import { useState, useMemo, useEffect, useRef } from 'react';
import {
  Workout,
  ScheduledWorkoutItem,
  type CustomFuelProduct,
  formatDuration,
  getIntensityLevel,
  expandBlocks,
} from '../types';
import { findScheduledWorkoutOnDate } from '../utils/scheduledWorkoutDedup';
import { useI18n, localizeWorkoutName, localizeWorkoutDescription } from '../i18n';
import { useFuelingSpec } from '../hooks/useFuelingSpec';
import { useFuelPantry } from '../hooks/useFuelPantry';
import { calculateOnBikeFueling, type FuelingGelSpec } from '../utils/onBikeFueling';
import { planMultiGelMix } from '../utils/multiGelPlanner';
import { WorkoutBarChart, ZoneDistribution } from './WorkoutBarChart';
import { BlockList } from './BlockList';
import { syncToIntervals } from '../services/intervalsSync';
import { hydrateWorkoutDetail } from '../services/workoutCatalog';
import { apiClient } from '../services/apiClient';
import { analytics } from '../services/analytics';
import {
  buildCheatCardSummary,
  downloadWorkoutErg,
  downloadWorkoutFit,
  downloadWorkoutMrc,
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
  weightKg?: number;
  defaultDate?: string;
  authenticated?: boolean;
  icuConnected?: boolean;
  scheduledWorkouts?: ScheduledWorkoutItem[];
  customFuelPantry?: CustomFuelProduct[];
  onClose: () => void;
  isFavorite: boolean;
  onToggleFavorite: (id: string) => void;
  onCopyAndEdit?: (workout: Workout) => void;
  onGoConnect?: () => void;
  onGoCalendar?: () => void;
  onCustomizeGelMix?: (workout: Workout) => void;
  onRequireAuth?: () => void;
  onScheduled?: () => void;
}

export function WorkoutModal({
  workout,
  ftp,
  weightKg = 65,
  defaultDate,
  authenticated = false,
  icuConnected = false,
  scheduledWorkouts = [],
  customFuelPantry,
  onClose,
  isFavorite,
  onToggleFavorite,
  onCopyAndEdit,
  onGoCalendar,
  onCustomizeGelMix,
  onRequireAuth,
  onScheduled,
}: WorkoutModalProps) {
  const { locale, isEn, pick } = useI18n();
  const [gelSpec, setGelSpec] = useFuelingSpec();
  const { pantry } = useFuelPantry({
    authenticated,
    serverPantry: customFuelPantry,
    locale,
  });
  const [hydrated, setHydrated] = useState<Workout>(workout);
  const [loadingDetail, setLoadingDetail] = useState(workout.blocks.length === 0);
  const [scheduling, setScheduling] = useState(false);
  const [syncDate, setSyncDate] = useState(defaultDate || toLocalDateString(new Date()));
  const [locallyScheduledDates, setLocallyScheduledDates] = useState<string[]>([]);
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error'; showCalendarCta?: boolean } | null>(null);
  const trackedFuelingViewRef = useRef<string | null>(null);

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
  const fueling = useMemo(
    () =>
      calculateOnBikeFueling({
        workout: hydrated,
        ftp,
        weightKg,
        gelSpec,
        locale,
      }),
    [hydrated, ftp, weightKg, gelSpec, locale]
  );
  const mixPreview = useMemo(
    () =>
      planMultiGelMix({
        workout: hydrated,
        pantry,
        ftp,
        weightKg,
        locale,
      }),
    [hydrated, pantry, ftp, weightKg, locale]
  );

  useEffect(() => {
    if (loadingDetail || !fueling.needsCarbs) return;
    if (trackedFuelingViewRef.current === hydrated.id) return;
    trackedFuelingViewRef.current = hydrated.id;
    analytics.track('workout_fueling_prescription_view', {
      workoutId: hydrated.id,
      recommendedGels: fueling.recommendedGels,
      totalCarbG: fueling.totalCarbG,
      bottles: fueling.bottles,
    });
  }, [loadingDetail, fueling.needsCarbs, fueling.recommendedGels, fueling.totalCarbG, fueling.bottles, hydrated.id]);

  const handleFuelingSpecChange = (spec: FuelingGelSpec) => {
    if (spec === gelSpec) return;
    setGelSpec(spec);
    analytics.track('workout_fueling_spec_switch', {
      spec,
      workoutId: hydrated.id,
      durationSec: hydrated.duration_seconds,
    });
  };

  const existingScheduledOnDate = useMemo(
    () => findScheduledWorkoutOnDate(scheduledWorkouts, syncDate, hydrated),
    [scheduledWorkouts, syncDate, hydrated]
  );
  const isAlreadyScheduled = Boolean(existingScheduledOnDate) || locallyScheduledDates.includes(syncDate);

  // One unified button: schedules to CyclingHub calendar AND auto-syncs to Intervals.icu when connected
  const handleScheduleToCalendar = async () => {
    if (!authenticated) {
      onRequireAuth?.();
      return;
    }
    setScheduling(true);
    setToast(null);
    try {
      const schedRes = await apiClient.scheduleCalendarItem({
        date: syncDate,
        source: hydrated.source === 'custom' ? 'custom' : 'library',
        workout: hydrated,
        workoutId: hydrated.id,
        title: hydrated.name,
      });
      const existingEventId =
        schedRes.existingEventId ||
        schedRes.item?.icuSyncedWorkoutId ||
        existingScheduledOnDate?.icuSyncedWorkoutId ||
        undefined;
      setLocallyScheduledDates((prev) => (prev.includes(syncDate) ? prev : [...prev, syncDate]));
      analytics.track('calendar_schedule_workout', {
        workoutId: hydrated.id,
        date: syncDate,
        surface: 'workout_modal',
        deduplicated: Boolean(schedRes.deduplicated),
      });
      onScheduled?.();

      if (icuConnected) {
        try {
          const res = await syncToIntervals(hydrated, ftp, syncDate, true, existingEventId);
          analytics.track('workout_icu_sync', {
            workoutId: hydrated.id,
            date: syncDate,
            ok: true,
            allPctFtp: Boolean(res.verification.allStepsUsePctFtp),
            surface: 'workout_modal_auto',
          });
          setToast({
            message: schedRes.deduplicated
              ? pick(
                  `当日已排入，已同步更新 Intervals.icu（${syncDate}）`,
                  `Already scheduled — updated Intervals.icu (${syncDate})`
                )
              : pick(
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
          message: schedRes.deduplicated
            ? pick(`当日已排入，未重复创建（${syncDate}）`, `Already scheduled (${syncDate})`)
            : pick(`已排入训练日历（${syncDate}）`, `Scheduled on calendar (${syncDate})`),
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

  const handleExportMrc = () => {
    downloadWorkoutMrc(hydrated);
    analytics.track('workout_export_mrc', { workoutId: hydrated.id, surface: 'workout_modal' });
    setToast({ message: pick('已导出 .MRC 课表文件（%FTP）', 'Exported .MRC workout (%FTP)'), type: 'success' });
  };

  const handleExportErg = () => {
    downloadWorkoutErg(hydrated, ftp);
    analytics.track('workout_export_erg', { workoutId: hydrated.id, surface: 'workout_modal' });
    setToast({ message: pick(`已导出 .ERG 课表文件（FTP ${ftp}W）`, `Exported .ERG workout (${ftp}W FTP)`), type: 'success' });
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
        role="dialog"
        aria-modal="true"
        aria-label={localizeWorkoutName(hydrated.name, locale)}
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
                <span>
                  {isEn
                    ? intensity === 'easy'
                      ? 'Easy'
                      : intensity === 'medium'
                        ? 'Moderate'
                        : 'Hard'
                    : intensity === 'easy'
                      ? '轻松'
                      : intensity === 'medium'
                        ? '中等'
                        : '高强'}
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
          {hydrated.duration_seconds > 0 && (
            <div className="rounded-xl bg-[#F7F7F5] px-3.5 py-2.5 space-y-2 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0 flex-wrap num-tabular">
                  <span
                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                      fueling.needsCarbs ? 'bg-[#D94E1F]' : 'bg-[#71717A]'
                    }`}
                  />
                  <span className="text-[#71717A] shrink-0">{pick('车上补给', 'On-bike')}</span>
                  {fueling.needsCarbs && mixPreview.inStockCount >= 1 && mixPreview.items.length > 0 ? (
                    <span className="font-medium text-[#18181B]">
                      {mixPreview.packSummary}
                      <span className="text-[#71717A] font-normal">
                        {' '}
                        · {mixPreview.totalCarbG}g · {mixPreview.bottles} {pick('壶', 'btl')}
                      </span>
                    </span>
                  ) : (
                    <span className="font-medium text-[#18181B]">{fueling.modalSummary}</span>
                  )}
                </div>

                {fueling.needsCarbs && mixPreview.inStockCount === 0 && (
                  <div
                    className="segmented-track inline-flex items-center rounded-lg p-0.5 gap-0.5 shrink-0"
                    role="group"
                    aria-label={pick('补给规格', 'Fueling spec')}
                  >
                    {(
                      [
                        { key: '25g', labelZh: '25g胶', labelEn: '25g', titleZh: '每根能量胶约 25g 碳水', titleEn: '25g carbs per gel' },
                        { key: '30g', labelZh: '30g胶', labelEn: '30g', titleZh: '每根能量胶约 30g 碳水', titleEn: '30g carbs per gel' },
                        { key: 'drink_mix', labelZh: '碳水粉', labelEn: 'Mix', titleZh: '每份运动饮粉约 40g 碳水', titleEn: '40g carbs per drink-mix scoop' },
                      ] as const
                    ).map((opt) => {
                      const active = gelSpec === opt.key;
                      return (
                        <button
                          key={opt.key}
                          type="button"
                          aria-pressed={active}
                          title={isEn ? opt.titleEn : opt.titleZh}
                          onClick={() => handleFuelingSpecChange(opt.key)}
                          className={`px-2 py-1 rounded-md text-[11px] transition-colors num-tabular ${
                            active
                              ? 'segmented-btn-active'
                              : 'text-[#71717A] hover:text-[#18181B]'
                          }`}
                        >
                          {isEn ? opt.labelEn : opt.labelZh}
                        </button>
                      );
                    })}
                  </div>
                )}

                {!fueling.needsCarbs && onCustomizeGelMix && (
                  <button
                    type="button"
                    onClick={() => {
                      analytics.track('workout_to_nutrition_gel_click', {
                        workoutId: hydrated.id,
                        durationSec: hydrated.duration_seconds,
                        totalCarbG: 0,
                      });
                      onClose();
                      onCustomizeGelMix(hydrated);
                    }}
                    className="text-[11px] font-medium text-[#71717A] hover:text-[#D94E1F] transition-colors shrink-0"
                  >
                    {pick('补给柜 →', 'Gel Pantry →')}
                  </button>
                )}
              </div>

              {fueling.needsCarbs && (
                <div className="pt-2 border-t border-[#ECECE7] flex flex-wrap items-center justify-between gap-2">
                  {mixPreview.timeline.length > 0 ? (
                    <span className="text-[11px] text-[#71717A] num-tabular truncate min-w-0">
                      {mixPreview.timeline
                        .slice(0, 4)
                        .map((s) => `${s.timingLabel} ${s.product.name}`)
                        .join(' · ')}
                      {mixPreview.timeline.length > 4 ? ' …' : ''}
                    </span>
                  ) : (
                    <span />
                  )}
                  {onCustomizeGelMix && (
                    <button
                      type="button"
                      onClick={() => {
                        analytics.track('workout_to_nutrition_gel_click', {
                          workoutId: hydrated.id,
                          durationSec: hydrated.duration_seconds,
                          totalCarbG: mixPreview.totalCarbG,
                        });
                        onClose();
                        onCustomizeGelMix(hydrated);
                      }}
                      className="text-[11px] font-medium text-[#D94E1F] hover:opacity-80 transition-opacity shrink-0"
                    >
                      {pick('定制多胶混搭 →', 'Customize Mix →')}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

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
              title={pick('导出 Garmin / 高驰 / Wahoo 码表 .FIT 文件', 'Export .FIT for Garmin / COROS / Wahoo')}
              className="btn-surface h-8.5 px-2.5 text-xs font-medium rounded-[9px] disabled:opacity-50"
            >
              {pick('导出 .FIT', '.FIT')}
            </button>
            <button
              type="button"
              disabled={loadingDetail}
              onClick={handleExportZwo}
              title={pick('导出 Zwift / 顽鹿 .ZWO 文件', 'Export .ZWO for Zwift / Onelap')}
              className="btn-surface h-8.5 px-2.5 text-xs font-medium rounded-[9px] disabled:opacity-50"
            >
              {pick('导出 .ZWO', '.ZWO')}
            </button>
            <button
              type="button"
              disabled={loadingDetail}
              onClick={handleExportMrc}
              title={pick('导出 MyWhoosh / Rouvy / GoldenCheetah 相对强度 .MRC 文件', 'Export .MRC (%FTP) for MyWhoosh / Rouvy / GoldenCheetah')}
              className="btn-surface h-8.5 px-2.5 text-xs font-medium rounded-[9px] disabled:opacity-50"
            >
              .MRC
            </button>
            <button
              type="button"
              disabled={loadingDetail}
              onClick={handleExportErg}
              title={pick(`导出绝对瓦数 .ERG 文件（按当前 FTP ${ftp}W）`, `Export .ERG (absolute watts at ${ftp}W FTP)`)}
              className="btn-surface h-8.5 px-2.5 text-xs font-medium rounded-[9px] disabled:opacity-50"
            >
              .ERG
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
              className={`flex-1 sm:flex-none h-8.5 px-4 text-xs font-medium rounded-[9px] disabled:opacity-50 transition-colors ${
                isAlreadyScheduled
                  ? 'bg-[#EEF6F0] text-[#15803D] hover:bg-[#E2EFE6]'
                  : 'btn-primary'
              }`}
            >
              {scheduling
                ? pick('同步中…', 'Syncing…')
                : isAlreadyScheduled
                  ? pick('✓ 当日已排入', '✓ Scheduled')
                  : pick('排入日历', 'Schedule')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
