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
import { useFuelPantry } from '../hooks/useFuelPantry';
import { calculateOnBikeFueling } from '../utils/onBikeFueling';
import { buildLocalWorkoutFuelingPlan } from '../utils/workoutFuelingSchedule';
import { WorkoutBarChart, ZoneDistribution } from './WorkoutBarChart';
import { BlockList } from './BlockList';
import { syncToIntervals } from '../services/intervalsSync';
import { hydrateWorkoutDetail } from '../services/workoutCatalog';
import { apiClient } from '../services/apiClient';
import { analytics } from '../services/analytics';
import type { WorkoutFuelingPlan } from '../types';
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
  coachBrainUpdatedAt?: string;
  onClose: () => void;
  isFavorite: boolean;
  onToggleFavorite: (id: string) => void;
  onCopyAndEdit?: (workout: Workout) => void;
  onAdaptWithCoach?: (workout: Workout, targetDate: string) => void;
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
  coachBrainUpdatedAt,
  onClose,
  isFavorite,
  onToggleFavorite,
  onCopyAndEdit,
  onAdaptWithCoach,
  onGoCalendar,
  onCustomizeGelMix,
  onRequireAuth,
  onScheduled,
}: WorkoutModalProps) {
  const { locale, isEn, pick } = useI18n();
  const { pantry } = useFuelPantry({
    authenticated,
    serverPantry: customFuelPantry,
    locale,
  });
  const [hydrated, setHydrated] = useState<Workout>(workout);
  const [loadingDetail, setLoadingDetail] = useState(workout.blocks.length === 0);
  const [fuelingExpanded, setFuelingExpanded] = useState(false);
  const [remoteFuelingPlan, setRemoteFuelingPlan] = useState<{
    reqKey: string;
    plan: WorkoutFuelingPlan;
  } | null>(null);
  const [scheduling, setScheduling] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [undoingToast, setUndoingToast] = useState(false);
  const [syncDate, setSyncDate] = useState(defaultDate || toLocalDateString(new Date()));
  const [locallyScheduledDates, setLocallyScheduledDates] = useState<string[]>([]);
  const [locallySyncedIcuDates, setLocallySyncedIcuDates] = useState<string[]>([]);
  const [toast, setToast] = useState<{
    message: string;
    type: 'success' | 'error';
    showCalendarCta?: boolean;
    onUndo?: () => Promise<void>;
  } | null>(null);
  const trackedFuelingViewRef = useRef<string | null>(null);
  const trackedAiFuelingRef = useRef<string | null>(null);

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
        gelSpec: '25g',
        locale,
      }),
    [hydrated, ftp, weightKg, locale]
  );
  const activeStockItems = useMemo(() => pantry.filter((p) => p.inStock), [pantry]);
  const usingDefaultPantry = activeStockItems.length === 0;
  const localFuelingPlan = useMemo(
    () =>
      buildLocalWorkoutFuelingPlan({
        workout: hydrated,
        pantry: activeStockItems,
        usingDefaultPantry,
        ftp,
        weightKg,
        locale,
      }),
    [hydrated, activeStockItems, usingDefaultPantry, ftp, weightKg, locale]
  );
  const fuelingReqKey = useMemo(() => {
    const pantrySig = usingDefaultPantry
      ? 'DEFAULT'
      : activeStockItems
          .map((p) => `${p.id}:${p.name}:${p.kind}:${p.carbG}:${p.sodiumMg}:${p.caffeineMg}`)
          .sort()
          .join('|');
    return `${hydrated.id}|${hydrated.duration_seconds}|${Math.round(hydrated.normalized_power_pct * 100)}|${hydrated.blocks.length}|${Math.round(ftp / 25) * 25}|${Math.round(weightKg / 5) * 5}|${pantrySig}|${locale}|${coachBrainUpdatedAt || ''}`;
  }, [
    hydrated.id,
    hydrated.duration_seconds,
    hydrated.normalized_power_pct,
    hydrated.blocks.length,
    ftp,
    weightKg,
    usingDefaultPantry,
    activeStockItems,
    locale,
    coachBrainUpdatedAt,
  ]);
  useEffect(() => {
    setFuelingExpanded(false);
  }, [hydrated.id]);

  const hasRemoteFuelingForKey = Boolean(
    remoteFuelingPlan && remoteFuelingPlan.reqKey === fuelingReqKey
  );
  const fuelingPlan = hasRemoteFuelingForKey ? remoteFuelingPlan!.plan : localFuelingPlan;

  const handleToggleFuelingTimeline = () => {
    const nextExpanded = !fuelingExpanded;
    setFuelingExpanded(nextExpanded);
    analytics.track('workout_fueling_timeline_toggle', {
      expanded: nextExpanded,
      workoutId: hydrated.id,
      durationSec: hydrated.duration_seconds,
      totalCarbG: fuelingPlan.totalCarbG,
      usingDefaultPantry: fuelingPlan.usingDefaultPantry,
      hasCaffeine: fuelingPlan.caffeineMg > 0,
    });
  };

  useEffect(() => {
    if (loadingDetail || !fueling.needsCarbs) return;
    if (trackedFuelingViewRef.current === hydrated.id) return;
    trackedFuelingViewRef.current = hydrated.id;
    analytics.track('workout_fueling_prescription_view', {
      workoutId: hydrated.id,
      recommendedGels: fueling.recommendedGels,
      totalCarbG: localFuelingPlan.totalCarbG,
      bottles: localFuelingPlan.bottles,
      usingDefaultPantry,
    });
  }, [
    loadingDetail,
    fueling.needsCarbs,
    fueling.recommendedGels,
    localFuelingPlan.totalCarbG,
    localFuelingPlan.bottles,
    usingDefaultPantry,
    hydrated.id,
  ]);

  // Lazy-load cached/LLM structure-aware schedule only when the user expands timing details
  useEffect(() => {
    if (
      !fuelingExpanded ||
      hasRemoteFuelingForKey ||
      loadingDetail ||
      !fueling.needsCarbs ||
      hydrated.duration_seconds <= 0
    ) {
      return;
    }
    const controller = new AbortController();
    let active = true;
    const reqKeySnapshot = fuelingReqKey;
    apiClient
      .getWorkoutFuelingPlan(
        {
          workout: {
            id: hydrated.id,
            name: hydrated.name,
            category: hydrated.category,
            duration_seconds: hydrated.duration_seconds,
            normalized_power_pct: hydrated.normalized_power_pct,
            blocks: hydrated.blocks,
            chunk: hydrated.chunk,
          },
          ftp,
          weightKg,
          pantryItems: activeStockItems,
          usingDefaultPantry,
        },
        { signal: controller.signal }
      )
      .then((res) => {
        if (!active || !res?.plan) return;
        setRemoteFuelingPlan({ reqKey: reqKeySnapshot, plan: res.plan });
        if (trackedAiFuelingRef.current !== reqKeySnapshot) {
          trackedAiFuelingRef.current = reqKeySnapshot;
          analytics.track('workout_ai_fueling_plan_view', {
            workoutId: hydrated.id,
            cached: res.plan.cached,
            live: res.plan.live,
            usingDefaultPantry: res.plan.usingDefaultPantry,
            hasCaffeine: res.plan.caffeineMg > 0,
            itemCount: res.plan.packItems.length,
          });
        }
      })
      .catch(() => {
        // Keep instant 0ms deterministic multi-gel plan silently on network abort/error
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [
    fuelingExpanded,
    hasRemoteFuelingForKey,
    loadingDetail,
    fueling.needsCarbs,
    fuelingReqKey,
    hydrated.id,
    hydrated.name,
    hydrated.category,
    hydrated.duration_seconds,
    hydrated.normalized_power_pct,
    hydrated.blocks,
    hydrated.chunk,
    ftp,
    weightKg,
    activeStockItems,
    usingDefaultPantry,
  ]);

  const existingScheduledOnDate = useMemo(
    () => findScheduledWorkoutOnDate(scheduledWorkouts, syncDate, hydrated),
    [scheduledWorkouts, syncDate, hydrated]
  );
  const icuOriginEventId = useMemo(() => {
    const m = String(hydrated.id || '').match(/^icu_evt_(\d+)$/);
    if (!m) return undefined;
    // Reuse original Intervals.icu event ID only when updating on its original scheduled date (avoid overwriting if user copies to another date)
    if (defaultDate && syncDate !== defaultDate) return undefined;
    return m[1];
  }, [hydrated.id, defaultDate, syncDate]);
  const isAlreadyScheduled = Boolean(existingScheduledOnDate) || locallyScheduledDates.includes(syncDate);
  const isAlreadySyncedIcu =
    Boolean(existingScheduledOnDate?.icuSyncedWorkoutId) ||
    Boolean(icuOriginEventId && hydrated.source === 'icu_calendar') ||
    locallySyncedIcuDates.includes(syncDate);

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
        source:
          hydrated.source === 'custom'
            ? 'custom'
            : hydrated.source === 'icu_calendar'
              ? 'icu_import'
              : 'library',
        workout: hydrated,
        workoutId: hydrated.id,
        title: hydrated.name,
      });
      const existingEventId =
        schedRes.existingEventId ||
        schedRes.item?.icuSyncedWorkoutId ||
        existingScheduledOnDate?.icuSyncedWorkoutId ||
        icuOriginEventId ||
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
          setLocallySyncedIcuDates((prev) => (prev.includes(syncDate) ? prev : [...prev, syncDate]));
          onScheduled?.();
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

  const handleRemoveFromCalendar = async () => {
    if (!existingScheduledOnDate || removing) return;
    const targetItem = existingScheduledOnDate;
    setRemoving(true);
    setToast(null);
    try {
      const res = await apiClient.deleteCalendarItem(targetItem.id);
      const removed = res.removedItem || targetItem;
      const shouldRestoreIcu = Boolean(
        icuConnected && (res.icuDeleted || targetItem.icuSyncedWorkoutId || removed.icuSyncedWorkoutId)
      );
      setLocallyScheduledDates((prev) => prev.filter((d) => d !== syncDate));
      setLocallySyncedIcuDates((prev) => prev.filter((d) => d !== syncDate));
      analytics.track('calendar_delete_workout', {
        date: syncDate,
        surface: 'workout_modal',
        icuDeleted: Boolean(res.icuDeleted),
      });
      onScheduled?.();
      setToast({
        message: res.icuError
          ? pick(
              `已移出日历（${syncDate}），Intervals.icu 同步失败：${res.icuError}`,
              `Removed (${syncDate}), but Intervals.icu sync failed: ${res.icuError}`
            )
          : res.icuDeleted
            ? pick(
                `已移出日历（${syncDate}），并同步从 Intervals.icu 删除`,
                `Removed (${syncDate}) and deleted from Intervals.icu`
              )
            : pick(`已从训练日历移出（${syncDate}）`, `Removed from calendar (${syncDate})`),
        type: res.icuError ? 'error' : 'success',
        onUndo: async () => {
          const restored = await apiClient.scheduleCalendarItem({
            date: removed.date || syncDate,
            source: removed.source || 'library',
            workout: removed.workout || hydrated,
            workoutId: removed.workoutId || hydrated.id,
            title: removed.title || hydrated.name,
            notes: removed.notes,
            syncIcu: shouldRestoreIcu,
          });
          setLocallyScheduledDates((prev) => (prev.includes(syncDate) ? prev : [...prev, syncDate]));
          if (restored.icuSynced) {
            setLocallySyncedIcuDates((prev) => (prev.includes(syncDate) ? prev : [...prev, syncDate]));
          }
          analytics.track('calendar_delete_undo', {
            date: syncDate,
            surface: 'workout_modal',
            icuSynced: Boolean(restored.icuSynced),
          });
          onScheduled?.();
          setToast({
            message: restored.icuError
              ? pick(
                  `已恢复排课（${syncDate}），ICU 同步失败：${restored.icuError}`,
                  `Restored (${syncDate}), ICU sync failed: ${restored.icuError}`
                )
              : restored.icuSynced
                ? pick(
                    `已恢复排课（${syncDate}）并同步至 Intervals.icu`,
                    `Restored (${syncDate}) and synced to Intervals.icu`
                  )
                : pick(`已恢复排课（${syncDate}）`, `Restored on calendar (${syncDate})`),
            type: restored.icuError ? 'error' : 'success',
            showCalendarCta: true,
          });
        },
      });
    } catch (err: any) {
      setToast({
        message: pick(
          `移出失败：${err?.message || '请稍后重试'}`,
          `Failed to remove: ${err?.message || 'Please try again'}`
        ),
        type: 'error',
      });
    } finally {
      setRemoving(false);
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
            <div className="rounded-xl bg-[#F7F7F5] overflow-hidden text-xs">
              {fueling.needsCarbs ? (
                <>
                  <div className="px-3.5 sm:px-4 py-2.5 flex items-center justify-between gap-2.5 hover:bg-[#F1F1ED] transition-colors">
                    <button
                      type="button"
                      aria-expanded={fuelingExpanded}
                      onClick={handleToggleFuelingTimeline}
                      className="flex items-start gap-2 min-w-0 flex-1 text-left num-tabular"
                    >
                      <span className="w-1.5 h-1.5 rounded-full shrink-0 mt-[5px] bg-[#D94E1F]" />
                      <div className="min-w-0 leading-snug">
                        <span className="text-[#71717A]">{pick('车上补给 · ', 'On-bike · ')}</span>
                        <span className="font-semibold text-[#18181B]">
                          {fuelingPlan.packSummary}
                        </span>
                      </div>
                    </button>
                    <div className="flex items-center gap-2.5 shrink-0">
                      {!fuelingExpanded && onCustomizeGelMix && (
                        <button
                          type="button"
                          onClick={() => {
                            analytics.track('workout_to_nutrition_gel_click', {
                              workoutId: hydrated.id,
                              durationSec: hydrated.duration_seconds,
                              totalCarbG: fuelingPlan.totalCarbG,
                              hasCustomCabinet: !usingDefaultPantry,
                              usingDefaultPantry,
                              hasCaffeine: fuelingPlan.caffeineMg > 0,
                              surface: 'collapsed_bar',
                            });
                            onClose();
                            onCustomizeGelMix(hydrated);
                          }}
                          className={`text-[11px] whitespace-nowrap transition-opacity hover:opacity-80 ${
                            usingDefaultPantry
                              ? 'font-semibold text-[#D94E1F]'
                              : 'font-medium text-[#71717A] hover:text-[#18181B]'
                          }`}
                        >
                          {usingDefaultPantry
                            ? pick('换我的胶 →', 'My Gels →')
                            : pick('补剂柜 →', 'Cabinet →')}
                        </button>
                      )}
                      <button
                        type="button"
                        aria-expanded={fuelingExpanded}
                        onClick={handleToggleFuelingTimeline}
                        className="text-[11px] font-medium text-[#71717A] hover:text-[#18181B] whitespace-nowrap"
                      >
                        {fuelingExpanded ? pick('收起 ▴', 'Hide ▴') : pick('分时吃法 ▾', 'Timing ▾')}
                      </button>
                    </div>
                  </div>

                  {fuelingExpanded && (
                    <div className="px-3.5 sm:px-4 pb-3 pt-2 border-t border-[#ECECE7] space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[11px] font-medium text-[#71717A]">
                          {fuelingPlan.sourceLabel}
                        </span>
                        {(fuelingPlan.caffeineMg > 0 ||
                          Boolean(fuelingPlan.appliedConstraints?.length)) && (
                          <div className="flex flex-wrap items-center gap-1 shrink-0">
                            {fuelingPlan.appliedConstraints?.map((label) => (
                              <span
                                key={label}
                                className="px-1.5 py-0.5 rounded bg-[#EEF6F0] text-[#15803D] text-[10.5px] font-medium"
                              >
                                {label}
                              </span>
                            ))}
                            {fuelingPlan.caffeineMg > 0 && (
                              <span className="px-1.5 py-0.5 rounded bg-[#FEF2F0] text-[#D94E1F] text-[11px] font-medium num-tabular">
                                {fuelingPlan.caffeineMg}mg {pick('咖啡因', 'caf')}
                              </span>
                            )}
                          </div>
                        )}
                      </div>

                      {fuelingPlan.timeline.length > 0 && (
                        <div className="divide-y divide-[#ECECE7] border-t border-[#ECECE7]">
                          {fuelingPlan.timeline.map((step, idx) => {
                            const isCaf = Boolean(step.isCaffeine);
                            return (
                              <div
                                key={`${step.minuteLabel}_${idx}`}
                                className="py-1.5 flex items-start sm:items-baseline justify-between gap-2.5 text-[11.5px] sm:text-xs num-tabular"
                              >
                                <div className="flex flex-col sm:flex-row sm:items-baseline sm:gap-2.5 min-w-0 flex-1">
                                  <span
                                    className={`sm:w-[4.75rem] shrink-0 font-semibold ${
                                      isCaf ? 'text-[#D94E1F]' : 'text-[#52525B]'
                                    }`}
                                  >
                                    {step.minuteLabel}
                                  </span>
                                  <span className="text-[#71717A] min-w-0 leading-snug">
                                    {step.phaseAnchor}
                                  </span>
                                </div>
                                <span
                                  className={`font-medium text-right shrink-0 ${
                                    isCaf ? 'text-[#D94E1F]' : 'text-[#18181B]'
                                  }`}
                                >
                                  {step.itemText}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {fuelingPlan.rationale && (
                        <p className="text-[11px] text-[#52525B] leading-relaxed num-tabular">
                          {fuelingPlan.rationale}
                          {fuelingPlan.caffeineSafetyNote &&
                          !/19:00|晚间|无咖啡因|caffeine-free/i.test(fuelingPlan.rationale)
                            ? ` · ${fuelingPlan.caffeineSafetyNote}`
                            : ''}
                        </p>
                      )}

                      <div className="pt-2 border-t border-[#ECECE7] flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[11px] text-[#71717A] num-tabular">
                          {pick('钠', 'Na')} {fuelingPlan.sodiumMg}mg · {fuelingPlan.fluidMl}ml
                        </span>
                        {onCustomizeGelMix && (
                          <button
                            type="button"
                            onClick={() => {
                              analytics.track('workout_to_nutrition_gel_click', {
                                workoutId: hydrated.id,
                                durationSec: hydrated.duration_seconds,
                                totalCarbG: fuelingPlan.totalCarbG,
                                hasCustomCabinet: !usingDefaultPantry,
                                usingDefaultPantry,
                                hasCaffeine: fuelingPlan.caffeineMg > 0,
                                surface: 'expanded_footer',
                              });
                              onClose();
                              onCustomizeGelMix(hydrated);
                            }}
                            className={`text-[11px] transition-opacity hover:opacity-80 shrink-0 ${
                              usingDefaultPantry
                                ? 'font-semibold text-[#D94E1F]'
                                : 'font-medium text-[#18181B] hover:text-[#D94E1F]'
                            }`}
                          >
                            {usingDefaultPantry
                              ? pick('去补剂柜换成我的能量胶 →', 'Swap in My Gels in Cabinet →')
                              : pick('调整我的补剂柜 / 记入饮食 →', 'Edit Cabinet / Log Fuel →')}
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <div className="px-3.5 sm:px-4 py-2.5 flex items-center justify-between gap-2">
                  <div className="flex items-start gap-2 min-w-0 flex-1 num-tabular">
                    <span className="w-1.5 h-1.5 rounded-full shrink-0 mt-[5px] bg-[#71717A]" />
                    <div className="min-w-0 leading-snug">
                      <span className="text-[#71717A]">{pick('车上补给 · ', 'On-bike · ')}</span>
                      <span className="font-semibold text-[#18181B]">{fueling.modalSummary}</span>
                    </div>
                  </div>
                  {onCustomizeGelMix && (
                    <button
                      type="button"
                      onClick={() => {
                        analytics.track('workout_to_nutrition_gel_click', {
                          workoutId: hydrated.id,
                          durationSec: hydrated.duration_seconds,
                          totalCarbG: 0,
                          hasCustomCabinet: !usingDefaultPantry,
                          usingDefaultPantry,
                          hasCaffeine: false,
                        });
                        onClose();
                        onCustomizeGelMix(hydrated);
                      }}
                      className="text-[11px] font-medium text-[#71717A] hover:text-[#D94E1F] transition-colors shrink-0 whitespace-nowrap"
                    >
                      {pick('补剂柜 →', 'Cabinet →')}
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
        </div>

        {/* Sticky Toast pinned directly above footer so mobile & long-workout users ALWAYS see sync/export/undo confirmation */}
        {toast && (
          <div
            role="status"
            aria-live="polite"
            className={`px-5 sm:px-7 py-2.5 border-t border-[#F2F2EE] text-xs flex items-center justify-between gap-2 shrink-0 ${
              toast.type === 'success'
                ? 'bg-[#EEF6F0] text-[#15803D]'
                : 'bg-[#FEF2F0] text-[#B42318]'
            }`}
          >
            <span className="min-w-0 font-medium leading-snug">{toast.message}</span>
            <div className="flex items-center gap-2.5 shrink-0">
              {toast.onUndo && (
                <button
                  type="button"
                  disabled={undoingToast}
                  onClick={async () => {
                    if (!toast.onUndo || undoingToast) return;
                    const fn = toast.onUndo;
                    setUndoingToast(true);
                    try {
                      await fn();
                    } catch (err: any) {
                      setToast({
                        message: err?.message || pick('撤销失败，请重试', 'Failed to undo. Please retry.'),
                        type: 'error',
                      });
                    } finally {
                      setUndoingToast(false);
                    }
                  }}
                  className="px-2.5 py-1 rounded-lg bg-white hover:bg-[#EAEAE4] text-[#18181B] font-semibold transition-colors disabled:opacity-50"
                >
                  {undoingToast ? pick('撤销中…', 'Undoing…') : pick('撤销', 'Undo')}
                </button>
              )}
              {toast.showCalendarCta && onGoCalendar && (
                <button
                  type="button"
                  onClick={() => {
                    analytics.track('workout_modal_go_calendar', { workoutId: hydrated.id });
                    onClose();
                    onGoCalendar();
                  }}
                  className="text-xs font-semibold text-[#D94E1F] hover:underline shrink-0"
                >
                  {pick('看日历 →', 'View Calendar →')}
                </button>
              )}
            </div>
          </div>
        )}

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
            {onAdaptWithCoach && (
              <button
                type="button"
                disabled={loadingDetail}
                onClick={() => {
                  analytics.track('workout_adapt_with_coach_click', {
                    workoutId: hydrated.id,
                    durationSec: hydrated.duration_seconds,
                    category: hydrated.category,
                    syncDate,
                  });
                  onAdaptWithCoach(hydrated, syncDate);
                }}
                className="h-8.5 px-3 rounded-[9px] bg-[#FFF4F0] hover:bg-[#FFEAE2] text-[#D94E1F] text-xs font-medium transition-colors disabled:opacity-50"
              >
                {(() => {
                  const now = new Date();
                  const todayLocal = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
                  return syncDate && syncDate > todayLocal
                    ? pick('按排课日微调', 'Adapt with Coach')
                    : pick('按今日状态微调', 'Adapt with Coach');
                })()}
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
              disabled={loadingDetail || scheduling || removing}
              onClick={handleScheduleToCalendar}
              className={`flex-1 sm:flex-none h-8.5 px-4 text-xs font-medium rounded-[9px] disabled:opacity-50 transition-colors ${
                isAlreadyScheduled
                  ? 'bg-[#EEF6F0] text-[#15803D] hover:bg-[#E2EFE6]'
                  : 'btn-primary'
              }`}
            >
              {scheduling
                ? pick('同步中…', 'Syncing…')
                : isAlreadyScheduled && icuConnected && isAlreadySyncedIcu
                  ? pick('✓ 已同步 ICU', '✓ Synced ICU')
                  : isAlreadyScheduled
                    ? pick('✓ 当日已排入', '✓ Scheduled')
                    : pick('排入日历', 'Schedule')}
            </button>
            {existingScheduledOnDate && (
              <button
                type="button"
                disabled={loadingDetail || scheduling || removing}
                onClick={handleRemoveFromCalendar}
                className="h-8.5 px-3 text-xs font-medium rounded-[9px] bg-[#FEF2F0] text-[#B42318] hover:bg-[#FCE6E2] disabled:opacity-50 transition-colors shrink-0"
              >
                {removing ? pick('移出中…', 'Removing…') : pick('移出', 'Remove')}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
