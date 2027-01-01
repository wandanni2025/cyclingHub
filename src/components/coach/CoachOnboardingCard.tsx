import { useState } from 'react';
import { apiClient } from '../../services/apiClient';
import { analytics } from '../../services/analytics';
import { useI18n, localizeWorkoutName } from '../../i18n';
import type { FirstSyncTakeoverDiagnosis } from '../../utils/coachOnboardingPayoff';
import type {
  AthleteProfile,
  CoachBrainState,
  CoachOnboardingFocus,
  DailyNutritionDashboard,
  Workout,
} from '../../types';

export interface TakeoverConfirmState {
  focus: CoachOnboardingFocus;
  replyText: string;
  recommendedWorkout?: Workout | null;
  recommendedTargetDate?: string;
}

interface CoachOnboardingCardProps {
  diagnosis: FirstSyncTakeoverDiagnosis | null;
  takeoverConfirm: TakeoverConfirmState | null;
  onTakeoverConfirmChange: (next: TakeoverConfirmState | null) => void;
  profile: AthleteProfile;
  icuConnected: boolean;
  todayYmd: string;
  onBrainUpdated?: (brain: CoachBrainState) => void;
  onNutritionUpdated?: (dashboard: DailyNutritionDashboard) => void;
  onCalendarChanged?: () => void;
  onGoNutrition?: () => void;
  onGoPlan?: () => void;
  onError: (msg: string | null) => void;
}

export function CoachOnboardingCard({
  diagnosis,
  takeoverConfirm,
  onTakeoverConfirmChange,
  profile,
  icuConnected,
  todayYmd,
  onBrainUpdated,
  onNutritionUpdated,
  onCalendarChanged,
  onGoNutrition,
  onGoPlan,
  onError,
}: CoachOnboardingCardProps) {
  const { locale, isEn, pick } = useI18n();
  const [applyingTakeover, setApplyingTakeover] = useState<CoachOnboardingFocus | 'dismiss' | null>(
    null
  );
  const [schedulingId, setSchedulingId] = useState<string | null>(null);
  const [scheduledNotice, setScheduledNotice] = useState<string | null>(null);

  const handleOnboardingTakeover = async (focus: CoachOnboardingFocus | 'dismiss') => {
    if (applyingTakeover) return;
    setApplyingTakeover(focus);
    onError(null);
    try {
      const res = await apiClient.applyCoachOnboardingTakeover(focus);
      analytics.track('coach_onboarding_takeover', { focus });
      onBrainUpdated?.(res.coachBrain);
      if (res.nutritionGoal) {
        try {
          window.localStorage?.setItem(`chub_nutr_goal_${profile.id}`, res.nutritionGoal);
        } catch {
          // ignore storage quota errors
        }
      }
      if (res.nutritionDashboard) {
        onNutritionUpdated?.(res.nutritionDashboard);
      }
      if (focus !== 'dismiss' && res.replyText) {
        setScheduledNotice(null);
        onTakeoverConfirmChange({
          focus,
          replyText: res.replyText,
          recommendedWorkout: res.recommendedWorkout,
          recommendedTargetDate: res.recommendedTargetDate,
        });
      }
      onCalendarChanged?.();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : undefined;
      onError(message || pick('设置目标失败，请重试', 'Could not apply goal setup.'));
    } finally {
      setApplyingTakeover(null);
    }
  };

  const handleScheduleStarter = async (w: Workout, targetDate?: string) => {
    const dateYmd = targetDate || todayYmd;
    setSchedulingId(w.id);
    onError(null);
    try {
      const schedRes = await apiClient.scheduleCalendarItem({
        date: dateYmd,
        source: 'today_coach',
        workout: w,
        workoutId: w.id,
        title: w.name,
        notes: pick('来自首页私教初诊推荐', 'Suggested by Coach setup'),
      });
      const existingEventId = schedRes.existingEventId || schedRes.item?.icuSyncedWorkoutId || undefined;
      analytics.track('calendar_schedule_workout', {
        workoutId: w.id,
        date: dateYmd,
        surface: 'dashboard_onboarding_takeover',
        deduplicated: Boolean(schedRes.deduplicated),
      });
      if (icuConnected) {
        try {
          const { syncToIntervals } = await import('../../services/intervalsSync');
          await syncToIntervals(w, profile.ftp, dateYmd, true, existingEventId);
          setScheduledNotice(pick('已排入并同步 ICU ✓', 'Added & synced to ICU ✓'));
        } catch {
          setScheduledNotice(pick('已排入日历（ICU 同步失败）', 'Added (ICU sync failed)'));
        }
      } else {
        setScheduledNotice(
          schedRes.deduplicated
            ? pick(`✓ 当日已排入`, `✓ Already scheduled`)
            : isEn
              ? `Added to ${dateYmd.slice(5)} ✓`
              : `已排入 ${dateYmd.slice(5)} 日历 ✓`
        );
      }
      onCalendarChanged?.();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : undefined;
      onError(message || pick('排入日历失败', 'Failed to schedule workout.'));
    } finally {
      setSchedulingId(null);
    }
  };

  if (!takeoverConfirm && !diagnosis) return null;

  return (
    <div className="rounded-2xl bg-[#F7F7F5] px-4 py-3.5 space-y-2.5 border border-[#ECECE7]">
      {takeoverConfirm ? (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="inline-flex items-center gap-1.5 font-semibold text-[#15803D]">
              <span>✓</span>
              <span>{pick('已按你的目标配好训练与饮食', 'Training & nutrition configured')}</span>
            </span>
            <button
              type="button"
              onClick={() => onTakeoverConfirmChange(null)}
              className="text-[#A1A1AA] hover:text-[#18181B] text-xs leading-none"
            >
              ×
            </button>
          </div>
          <p className="text-xs sm:text-[13px] text-[#18181B] leading-relaxed">
            {takeoverConfirm.replyText}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {takeoverConfirm.recommendedWorkout && (
              <button
                type="button"
                disabled={schedulingId === takeoverConfirm.recommendedWorkout.id}
                onClick={() =>
                  handleScheduleStarter(
                    takeoverConfirm.recommendedWorkout!,
                    takeoverConfirm.recommendedTargetDate
                  )
                }
                className="btn-primary h-7.5 px-3 rounded-[9px] text-xs font-medium max-w-full truncate disabled:opacity-50"
              >
                {scheduledNotice
                  ? scheduledNotice
                  : schedulingId === takeoverConfirm.recommendedWorkout.id
                    ? pick('排课中…', 'Scheduling…')
                    : pick(
                        `排入明天日历：${localizeWorkoutName(takeoverConfirm.recommendedWorkout.name, locale)}`,
                        `Schedule tomorrow: ${localizeWorkoutName(takeoverConfirm.recommendedWorkout.name, locale)}`
                      )}
              </button>
            )}
            {takeoverConfirm.focus === 'watts_safe_fat_loss' && onGoNutrition && (
              <button
                type="button"
                onClick={onGoNutrition}
                className="btn-surface h-7.5 px-3 rounded-[9px] text-xs font-medium"
              >
                {pick('看今日碳/蛋/脂预算 →', 'View today’s macros →')}
              </button>
            )}
            {takeoverConfirm.focus === 'race_prep' && onGoPlan && (
              <button
                type="button"
                onClick={onGoPlan}
                className="btn-primary h-7.5 px-3 rounded-[9px] text-xs font-medium"
              >
                {pick('去定制赛事周期计划 →', 'Build Race Plan →')}
              </button>
            )}
          </div>
        </div>
      ) : diagnosis ? (
        <>
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="inline-flex items-center gap-1.5 font-semibold text-[#D94E1F]">
              <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F]" />
              <span>{isEn ? diagnosis.eyebrowEn : diagnosis.eyebrowZh}</span>
            </span>
            <button
              type="button"
              disabled={Boolean(applyingTakeover)}
              onClick={() => handleOnboardingTakeover('dismiss')}
              className="text-[11px] text-[#A1A1AA] hover:text-[#52525B]"
            >
              {pick('稍后自己设', 'Dismiss')}
            </button>
          </div>
          <p className="text-[13px] text-[#18181B] leading-relaxed">
            {isEn ? diagnosis.diagnosisEn : diagnosis.diagnosisZh}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {diagnosis.options.map((opt) => {
              const busy = applyingTakeover === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={Boolean(applyingTakeover)}
                  onClick={() => handleOnboardingTakeover(opt.id)}
                  className="inline-flex items-baseline gap-1.5 rounded-xl bg-white hover:bg-[#FCFCFA] px-3 py-2 border border-[#E5E4DF] hover:border-[#18181B]/40 transition-all disabled:opacity-55"
                >
                  <span className="text-xs font-semibold text-[#18181B]">
                    {busy ? pick('配置中…', 'Setting up…') : isEn ? opt.labelEn : opt.labelZh}
                  </span>
                  <span className="text-[11px] text-[#8A8A93]">
                    {isEn ? opt.subEn : opt.subZh}
                  </span>
                </button>
              );
            })}
          </div>
        </>
      ) : null}
    </div>
  );
}
