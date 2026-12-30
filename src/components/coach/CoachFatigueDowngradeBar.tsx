import { useEffect, useMemo, useRef, useState } from 'react';
import { apiClient } from '../../services/apiClient';
import { analytics } from '../../services/analytics';
import { useI18n } from '../../i18n';
import { detectFatigueScheduleConflict } from '../../utils/fatigueDowngrade';
import type {
  ActivityRecord,
  CoachBrainState,
  FatigueDowngradeRecord,
  ScheduledWorkoutItem,
  StrengthActivityRecord,
  TrainingPlan,
} from '../../types';

export interface FatigueDowngradeUpdatePayload {
  activeFatigueDowngrade: FatigueDowngradeRecord | null;
  dismissedFatigueTriggerKeys?: string[];
  scheduledWorkouts?: ScheduledWorkoutItem[];
  coachBrain?: CoachBrainState;
}

interface CoachFatigueDowngradeBarProps {
  todayYmd: string;
  ftp: number;
  icuConnected: boolean;
  activities: ActivityRecord[];
  strengthActivities?: StrengthActivityRecord[];
  scheduledWorkouts?: ScheduledWorkoutItem[];
  activePlan?: TrainingPlan | null;
  dismissedFatigueTriggerKeys?: string[];
  activeFatigueDowngrade?: FatigueDowngradeRecord | null;
  onUpdated?: (payload: FatigueDowngradeUpdatePayload) => void;
  onCalendarChanged?: () => void;
  onError?: (msg: string | null) => void;
}

export function CoachFatigueDowngradeBar({
  todayYmd,
  ftp,
  icuConnected,
  activities,
  strengthActivities = [],
  scheduledWorkouts = [],
  activePlan = null,
  dismissedFatigueTriggerKeys = [],
  activeFatigueDowngrade = null,
  onUpdated,
  onCalendarChanged,
  onError,
}: CoachFatigueDowngradeBarProps) {
  const { locale, isEn, pick } = useI18n();
  const [applying, setApplying] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [dismissing, setDismissing] = useState(false);
  const [localDismissed, setLocalDismissed] = useState<string[]>([]);
  const [undoneReceipt, setUndoneReceipt] = useState<{
    triggerKey: string;
    title: string;
    icuSynced: boolean;
  } | null>(null);
  const viewedKeysRef = useRef<Set<string>>(new Set());

  const mergedDismissed = useMemo(() => {
    const out = new Set<string>(dismissedFatigueTriggerKeys);
    for (const k of localDismissed) out.add(k);
    if (undoneReceipt) out.add(undoneReceipt.triggerKey);
    return Array.from(out);
  }, [dismissedFatigueTriggerKeys, localDismissed, undoneReceipt]);

  const activeDowngrade =
    activeFatigueDowngrade && activeFatigueDowngrade.targetDate >= todayYmd
      ? activeFatigueDowngrade
      : null;

  const conflict = useMemo(() => {
    if (activeDowngrade) return null;
    return detectFatigueScheduleConflict({
      todayYmd,
      activities,
      strengthActivities,
      scheduledWorkouts,
      activePlan,
      ftp,
      dismissedTriggerKeys: mergedDismissed,
      locale,
    });
  }, [
    activeDowngrade,
    todayYmd,
    activities,
    strengthActivities,
    scheduledWorkouts,
    activePlan,
    ftp,
    mergedDismissed,
    locale,
  ]);

  useEffect(() => {
    if (!conflict) return;
    if (viewedKeysRef.current.has(conflict.triggerKey)) return;
    viewedKeysRef.current.add(conflict.triggerKey);
    analytics.track('coach_fatigue_downgrade_view', {
      triggerKind: conflict.triggerKind,
      originalCategory: conflict.targetCategory,
      targetOrigin: conflict.targetOrigin,
      targetDate: conflict.targetDate,
      isTomorrow: conflict.isTomorrow,
      icuConnected,
    });
  }, [conflict, icuConnected]);

  if (activeDowngrade) {
    const handleUndo = async () => {
      if (undoing) return;
      setUndoing(true);
      onError?.(null);
      try {
        const res = await apiClient.undoFatigueDowngrade({
          downgradeId: activeDowngrade.id,
          date: todayYmd,
        });
        analytics.track('coach_fatigue_downgrade_undo', {
          triggerKind: activeDowngrade.triggerKind,
          originalCategory: activeDowngrade.originalCategory,
          targetOrigin: activeDowngrade.targetOrigin,
          targetDate: activeDowngrade.targetDate,
          icuSynced: res.icuSynced,
        });
        setUndoneReceipt({
          triggerKey: activeDowngrade.triggerKey,
          title: res.restoredTitle || activeDowngrade.originalTitle,
          icuSynced: res.icuSynced,
        });
        onUpdated?.({
          activeFatigueDowngrade: null,
          scheduledWorkouts: res.scheduledWorkouts,
          coachBrain: res.coachBrain,
        });
        onCalendarChanged?.();
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : undefined;
        onError?.(msg || pick('撤销恢复原课失败，请重试', 'Could not restore original workout.'));
      } finally {
        setUndoing(false);
      }
    };

    const statusText = activeDowngrade.icuSynced
      ? isEn
        ? '✓ Replaced with 45m Z2 Recovery (synced to ICU)'
        : '✓ 已替换为 45m Z2 排酸（已同步 ICU）'
      : activeDowngrade.icuError
        ? isEn
          ? '✓ Replaced with 45m Z2 Recovery (ICU sync failed)'
          : '✓ 已替换为 45m Z2 排酸（ICU 同步失败）'
        : isEn
          ? '✓ Replaced with 45m Z2 Recovery'
          : '✓ 已替换为 45m Z2 排酸';

    return (
      <div className="rounded-xl bg-[#EEFDF3] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="font-medium text-[#15803D] leading-snug">{statusText}</span>
        <button
          type="button"
          disabled={undoing}
          onClick={() => void handleUndo()}
          className="text-[11.5px] font-medium text-[#15803D] hover:text-[#B42318] transition-colors shrink-0 disabled:opacity-50"
        >
          {undoing ? pick('撤销中…', 'Restoring…') : pick('撤销恢复原课', 'Undo & restore')}
        </button>
      </div>
    );
  }

  if (undoneReceipt && !conflict) {
    return (
      <div className="rounded-xl bg-[#F7F7F5] px-3.5 py-2 text-xs text-[#52525B]">
        {isEn
          ? `✓ Restored "${undoneReceipt.title}"${undoneReceipt.icuSynced ? ' (synced to ICU)' : ''}`
          : `✓ 已撤销，已恢复「${undoneReceipt.title}」${undoneReceipt.icuSynced ? '（已同步 ICU）' : ''}`}
      </div>
    );
  }

  if (!conflict) return null;

  const handleApply = async () => {
    if (applying) return;
    setApplying(true);
    onError?.(null);
    try {
      const res = await apiClient.applyFatigueDowngrade({
        targetDate: conflict.targetDate,
        triggerKey: conflict.triggerKey,
        date: todayYmd,
      });
      analytics.track('coach_fatigue_downgrade_apply', {
        triggerKind: conflict.triggerKind,
        originalCategory: conflict.targetCategory,
        icuSynced: res.icuSynced,
        targetOrigin: conflict.targetOrigin,
        targetDate: conflict.targetDate,
        isTomorrow: conflict.isTomorrow,
      });
      setUndoneReceipt(null);
      onUpdated?.({
        activeFatigueDowngrade: res.downgrade,
        scheduledWorkouts: res.scheduledWorkouts,
        coachBrain: res.coachBrain,
      });
      onCalendarChanged?.();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : undefined;
      onError?.(msg || pick('降阶排课失败，请重试', 'Could not downgrade workout.'));
    } finally {
      setApplying(false);
    }
  };

  const handleDismiss = async () => {
    if (dismissing) return;
    setDismissing(true);
    onError?.(null);
    setLocalDismissed((prev) =>
      prev.includes(conflict.triggerKey) ? prev : [...prev, conflict.triggerKey]
    );
    analytics.track('coach_fatigue_downgrade_dismiss', {
      triggerKind: conflict.triggerKind,
      originalCategory: conflict.targetCategory,
      targetOrigin: conflict.targetOrigin,
      targetDate: conflict.targetDate,
    });
    try {
      const res = await apiClient.dismissFatigueDowngrade({
        triggerKey: conflict.triggerKey,
      });
      onUpdated?.({
        activeFatigueDowngrade: null,
        dismissedFatigueTriggerKeys: res.dismissedFatigueTriggerKeys,
      });
    } catch (err: unknown) {
      setLocalDismissed((prev) => prev.filter((k) => k !== conflict.triggerKey));
      const msg = err instanceof Error ? err.message : undefined;
      onError?.(msg || pick('忽略操作失败，请重试', 'Could not dismiss suggestion.'));
    } finally {
      setDismissing(false);
    }
  };

  return (
    <div className="rounded-xl bg-[#FFF6F2] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5 text-xs">
      <div className="flex items-center gap-2 min-w-0">
        <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] shrink-0" />
        <span className="font-medium text-[#18181B] leading-snug">{conflict.message}</span>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          disabled={applying || dismissing}
          onClick={() => void handleApply()}
          className="btn-primary px-3 py-1.5 rounded-[9px] text-[11.5px] font-medium disabled:opacity-50"
        >
          {applying
            ? pick('降阶中…', 'Updating…')
            : conflict.isTomorrow
              ? pick('一键降阶明日为 45m Z2 排酸', 'Downgrade tomorrow to 45m Z2')
              : pick('一键降阶今日为 45m Z2 排酸', 'Downgrade today to 45m Z2')}
        </button>
        <button
          type="button"
          disabled={applying || dismissing}
          onClick={() => void handleDismiss()}
          className="px-2.5 py-1.5 rounded-[9px] text-[11.5px] font-medium text-[#71717A] hover:text-[#18181B] hover:bg-[#F3E9E4] transition-colors disabled:opacity-50"
        >
          {pick('保留原课', 'Keep workout')}
        </button>
      </div>
    </div>
  );
}
