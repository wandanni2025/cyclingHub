import { useEffect, useMemo, useRef, useState } from 'react';
import { apiClient } from '../services/apiClient';
import { analytics } from '../services/analytics';
import { computeBlockCheckinProgress, type BlockSessionNode } from '../utils/blockCheckinProgress';
import { useI18n, WEEKDAY_SHORT_I18N } from '../i18n';
import {
  formatDuration,
  type ActivityRecord,
  type AthleteProfile,
  type CoachBrainState,
  type TrainingPlan,
} from '../types';

type FeelChoice = {
  key: 'easy' | 'good' | 'hard';
  apiFeel: 'fresh' | 'normal' | 'heavy';
  labelZh: string;
  labelEn: string;
};

const FEEL_CHOICES: FeelChoice[] = [
  { key: 'easy', apiFeel: 'fresh', labelZh: '轻松', labelEn: 'Easy' },
  { key: 'good', apiFeel: 'normal', labelZh: '适中', labelEn: 'Good' },
  { key: 'hard', apiFeel: 'heavy', labelZh: '吃力', labelEn: 'Hard' },
];

function getShortDayTypeLabel(dayType: BlockSessionNode['dayType'], isEn: boolean): string {
  if (isEn) {
    if (dayType === 'quality') return 'Key';
    if (dayType === 'long') return 'Long';
    return 'Easy';
  }
  if (dayType === 'quality') return '强度';
  if (dayType === 'long') return '长骑';
  return '有氧';
}

interface BlockCheckinStripProps {
  profile: AthleteProfile;
  activePlan: TrainingPlan | null;
  activities: ActivityRecord[];
  todayYmd: string;
  surface: 'dashboard' | 'calendar';
  onActivityUpdated?: (updated: ActivityRecord) => void;
  onBrainUpdated?: (brain: CoachBrainState) => void;
  onSelectActivity?: (activity: ActivityRecord) => void;
  onOpenCalendar?: (focusDate?: string) => void;
  onOpenPlan?: () => void;
  onUnapplyPlan?: () => void;
  unapplyingPlan?: boolean;
  onOpenPro: (trigger: string) => void;
}

export function BlockCheckinStrip({
  profile,
  activePlan,
  activities,
  todayYmd,
  surface,
  onActivityUpdated,
  onBrainUpdated,
  onSelectActivity,
  onOpenCalendar,
  onOpenPlan,
  onUnapplyPlan,
  unapplyingPlan = false,
  onOpenPro,
}: BlockCheckinStripProps) {
  const { locale, isEn, pick } = useI18n();
  const isPro = profile.membership === 'pro' || profile.membership === 'pro_race';

  const [submittingFeel, setSubmittingFeel] = useState<'easy' | 'good' | 'hard' | null>(null);
  const [justCheckedIn, setJustCheckedIn] = useState<{
    activityId: string;
    isYesterday: boolean;
    feelLabel: string;
  } | null>(null);
  const [optimisticActivityMap, setOptimisticActivityMap] = useState<Record<string, ActivityRecord>>({});
  const [lockedExpanded, setLockedExpanded] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const mergedActivities = useMemo(() => {
    const map = new Map<string, ActivityRecord>();
    for (const a of activities || []) {
      if (a?.id) map.set(a.id, optimisticActivityMap[a.id] || a);
    }
    return Array.from(map.values());
  }, [activities, optimisticActivityMap]);

  const progress = useMemo(() => {
    if (!activePlan || activePlan.appliedToCalendar !== true) return null;
    return computeBlockCheckinProgress({
      activePlan,
      activities: mergedActivities,
      ftp: profile.ftp,
      todayYmd,
      isPro,
    });
  }, [activePlan, mergedActivities, profile.ftp, todayYmd, isPro]);

  const trackedViewKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!progress) return;
    const key = `${progress.planId}_${surface}_${progress.currentWeekIndex}`;
    if (trackedViewKeyRef.current === key) return;
    trackedViewKeyRef.current = key;
    analytics.track('block_checkin_strip_view', {
      surface,
      goalMode: progress.goalMode,
      weekIndex: progress.currentWeekIndex,
      totalWeeks: progress.totalWeeks,
      checkedInInWeek: progress.checkedInInWeek,
      totalInWeek: progress.totalInWeek,
      checkedInTotal: progress.checkedInTotal,
      totalSessions: progress.totalSessions,
      hasPendingFeel: Boolean(progress.pendingFeelActivity),
    });
  }, [progress, surface]);

  if (!activePlan || activePlan.appliedToCalendar !== true || !progress) {
    return null;
  }

  const anchorLabel =
    progress.daysUntilAnchor === null
      ? null
      : progress.goalMode === 'improvement'
        ? progress.daysUntilAnchor > 0
          ? isEn
            ? `Retest in ${progress.daysUntilAnchor}d`
            : `距复测 ${progress.daysUntilAnchor} 天`
          : progress.daysUntilAnchor === 0
            ? pick('今日复测', 'Retest Today')
            : pick('周期已结束', 'Block Complete')
        : progress.goalMode === 'race'
          ? progress.daysUntilAnchor > 0
            ? isEn
              ? `Goal in ${progress.daysUntilAnchor}d`
              : `距目标日 ${progress.daysUntilAnchor} 天`
            : progress.daysUntilAnchor === 0
              ? pick('今日目标日', 'Goal Day')
              : pick('已收官', 'Finished')
          : progress.daysUntilAnchor >= 0
            ? isEn
              ? `${progress.daysUntilAnchor}d left`
              : `本周余 ${progress.daysUntilAnchor} 天`
            : pick('本周已结束', 'Week Ended');

  const handleSubmitFeel = async (choice: FeelChoice) => {
    const pending = progress.pendingFeelActivity;
    if (!pending || submittingFeel) return;
    setSubmittingFeel(choice.key);
    setErrorMsg(null);
    const prevAct = pending.activity;
    const optimisticAct: ActivityRecord = {
      ...prevAct,
      subjectiveFeel: choice.apiFeel,
    };
    setOptimisticActivityMap((prev) => ({ ...prev, [prevAct.id]: optimisticAct }));

    try {
      const res = await apiClient.checkinActivityFeel({
        activityId: prevAct.id,
        subjectiveFeel: choice.apiFeel,
      });
      setOptimisticActivityMap((prev) => ({ ...prev, [res.activity.id]: res.activity }));
      onActivityUpdated?.(res.activity);
      if (res.coachBrain) onBrainUpdated?.(res.coachBrain);

      const willMatchSession = progress.currentWeekSessions.some(
        (s) => s.matchedActivity?.id === prevAct.id && s.status === 'needs_feel'
      );
      const nextCompletedInWeek = progress.checkedInInWeek + (willMatchSession ? 1 : 0);

      analytics.track('block_checkin_3s_feel', {
        feel: choice.key,
        subjectiveFeel: choice.apiFeel,
        weekIndex: progress.currentWeekIndex,
        completedInWeek: nextCompletedInWeek,
        totalInWeek: progress.totalInWeek,
        goalMode: progress.goalMode,
        surface,
      });
      setJustCheckedIn({
        activityId: res.activity.id,
        isYesterday: pending.isYesterday,
        feelLabel: isEn ? choice.labelEn : choice.labelZh,
      });
    } catch (err: any) {
      setOptimisticActivityMap((prev) => {
        const next = { ...prev };
        delete next[prevAct.id];
        return next;
      });
      setErrorMsg(err?.message || pick('打卡保存失败，请重试', 'Could not save check-in. Please retry.'));
    } finally {
      setSubmittingFeel(null);
    }
  };

  const handleUnlockClick = () => {
    analytics.track('block_checkin_unlock_pro_click', {
      surface,
      goalMode: progress.goalMode,
      week1CheckedInCount: progress.week1CheckedInCount,
      week1RiddenCount: progress.week1RiddenCount,
      totalWeeks: progress.totalWeeks,
    });
    onOpenPro('block_checkin_unlock');
  };

  const pendingRide = progress.pendingFeelActivity;
  const showUnlockRow = progress.hasLockedWeeks && (progress.showUnlockProCta || lockedExpanded);
  const weekPct =
    progress.totalInWeek > 0
      ? Math.min(100, Math.round((progress.checkedInInWeek / progress.totalInWeek) * 100))
      : 0;
  const totalPct =
    progress.totalSessions > 0
      ? Math.min(100, Math.round((progress.checkedInTotal / progress.totalSessions) * 100))
      : 0;

  return (
    <section
      aria-label={pick('训练周期进度打卡', 'Block Check-in Progress')}
      className="bg-white rounded-[20px] px-4 py-4 sm:px-6 sm:py-5 space-y-3.5"
    >
      {/* Top Row: Plan Name · Week X / N + Anchor Pill + Actions */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2 min-w-0 flex-wrap">
          <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] shrink-0" />
          <h2 className="text-sm sm:text-[15px] font-semibold text-[#18181B] truncate max-w-[68vw] sm:max-w-none">
            {activePlan.input.raceName}
          </h2>
          <span className="text-xs text-[#71717A] num-tabular shrink-0">
            {isEn
              ? `Wk ${progress.currentWeekIndex} / ${progress.totalWeeks}`
              : `第 ${progress.currentWeekIndex} / ${progress.totalWeeks} 周`}
          </span>
        </div>

        <div className="flex items-center gap-2.5 shrink-0 flex-wrap">
          {anchorLabel && (
            <span className="px-2.5 py-1 rounded-full bg-[#F7F7F5] text-[11px] font-semibold text-[#18181B] num-tabular">
              {anchorLabel}
            </span>
          )}
          {surface === 'dashboard' && onOpenCalendar && (
            <button
              type="button"
              onClick={() => onOpenCalendar(todayYmd)}
              className="text-xs font-medium text-[#71717A] hover:text-[#18181B] transition-colors touch-manipulation"
            >
              {pick('日历 →', 'Calendar →')}
            </button>
          )}
          {surface === 'calendar' && onOpenPlan && (
            <button
              type="button"
              onClick={onOpenPlan}
              className="text-xs font-medium text-[#18181B] hover:text-[#D94E1F] transition-colors touch-manipulation"
            >
              {pick('调整方案', 'Edit Plan')}
            </button>
          )}
          {surface === 'calendar' && onUnapplyPlan && (
            <button
              type="button"
              disabled={unapplyingPlan}
              onClick={onUnapplyPlan}
              className="text-xs text-[#A1A1AA] hover:text-[#B42318] disabled:opacity-50 transition-colors touch-manipulation"
            >
              {unapplyingPlan ? pick('撤回中…', 'Removing…') : pick('撤回', 'Unapply')}
            </button>
          )}
        </div>
      </div>

      {/* Checkpoint Nodes + Right Tabular Progress Summary */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-0.5 -mx-0.5 px-0.5">
          {progress.currentWeekSessions.map((node) => {
            const wdLabel = isEn
              ? WEEKDAY_SHORT_I18N.en[node.weekday] || ''
              : WEEKDAY_SHORT_I18N.zh[node.weekday]?.replace('周', '周') || '';
            const isTodayNode = node.date === todayYmd;
            const nodeClasses =
              node.status === 'checked_in'
                ? 'bg-[#F0FDF4] border-[#BBF7D0] text-[#15803D]'
                : node.status === 'needs_feel'
                  ? 'bg-[#FFF5F0] border-[#F6C8B6] text-[#D94E1F]'
                  : node.status === 'locked'
                    ? 'bg-[#F7F7F5] border-[#EAEAE4] text-[#A1A1AA]'
                    : isTodayNode
                      ? 'bg-[#FAFAFA] border-[#18181B]/25 text-[#18181B]'
                      : 'bg-[#F7F7F5] border-transparent text-[#71717A]';

            return (
              <button
                key={node.date}
                type="button"
                onClick={() => {
                  if (node.status === 'locked') {
                    handleUnlockClick();
                  } else if (node.matchedActivity && onSelectActivity) {
                    onSelectActivity(node.matchedActivity);
                  } else if (onOpenCalendar) {
                    onOpenCalendar(node.date);
                  }
                }}
                title={`${node.date} · ${node.title}`}
                className={`min-h-[48px] min-w-[74px] sm:min-w-[82px] px-2.5 py-2 rounded-[12px] border flex items-center gap-2 shrink-0 text-left transition-colors touch-manipulation ${nodeClasses}`}
              >
                <span
                  aria-hidden="true"
                  className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 text-[11px] font-bold ${
                    node.status === 'checked_in'
                      ? 'bg-[#16A34A] text-white'
                      : node.status === 'needs_feel'
                        ? 'border-2 border-[#D94E1F] bg-white text-[#D94E1F]'
                        : node.status === 'locked'
                          ? 'bg-[#E5E5E0] text-[#71717A]'
                          : 'border border-[#D4D4D8] bg-white'
                  }`}
                >
                  {node.status === 'checked_in'
                    ? '✓'
                    : node.status === 'needs_feel'
                      ? '•'
                      : node.status === 'locked'
                        ? '×'
                        : ''}
                </span>
                <span className="min-w-0 leading-tight">
                  <span className="block text-[11px] font-semibold truncate">
                    {wdLabel}
                  </span>
                  <span className="block text-[10.5px] opacity-80 num-tabular truncate">
                    {node.status === 'locked'
                      ? 'PRO'
                      : `${getShortDayTypeLabel(node.dayType, isEn)} ${node.durationMin}m`}
                  </span>
                </span>
              </button>
            );
          })}

          {progress.hasLockedWeeks && progress.currentWeekIndex === 1 && (
            <button
              type="button"
              onClick={() => {
                setLockedExpanded(true);
                handleUnlockClick();
              }}
              className="min-h-[48px] px-3 py-2 rounded-[12px] border border-dashed border-[#D4D4D8] hover:border-[#D94E1F] bg-[#FAFAFA] text-[#71717A] hover:text-[#D94E1F] shrink-0 flex items-center gap-1.5 text-[11px] font-medium transition-colors touch-manipulation"
            >
              <svg
                width="12"
                height="12"
                viewBox="0 0 16 16"
                fill="none"
                aria-hidden="true"
                className="shrink-0"
              >
                <rect x="3" y="7" width="10" height="7" rx="1.5" stroke="currentColor" strokeWidth="1.4" />
                <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
              </svg>
              <span className="num-tabular whitespace-nowrap">
                {isEn
                  ? `Wks 2–${progress.totalWeeks}`
                  : `第 2–${progress.totalWeeks} 周`}
              </span>
            </button>
          )}
        </div>

        {/* Summary Counters + Subtle Progress Hairline */}
        <div className="flex flex-col lg:items-end gap-1.5 shrink-0 num-tabular">
          <div className="text-xs text-[#71717A] whitespace-nowrap">
            {isEn ? (
              <>
                Week{' '}
                <strong className="text-[#18181B] font-semibold">
                  {progress.checkedInInWeek} / {progress.totalInWeek}
                </strong>{' '}
                · Total{' '}
                <strong className="text-[#18181B] font-semibold">
                  {progress.checkedInTotal} / {progress.totalSessions}
                </strong>
              </>
            ) : (
              <>
                本周已打卡{' '}
                <strong className="text-[#18181B] font-semibold">
                  {progress.checkedInInWeek} / {progress.totalInWeek}
                </strong>{' '}
                节 · 总进度{' '}
                <strong className="text-[#18181B] font-semibold">
                  {progress.checkedInTotal} / {progress.totalSessions}
                </strong>
              </>
            )}
          </div>
          <div className="flex items-center gap-2 w-full lg:w-44">
            <div className="h-1.5 flex-1 rounded-full bg-[#F1F1ED] overflow-hidden">
              <div
                className="h-full rounded-full bg-[#16A34A] transition-all duration-300"
                style={{ width: `${weekPct}%` }}
              />
            </div>
            <div className="h-1.5 flex-1 rounded-full bg-[#F1F1ED] overflow-hidden">
              <div
                className="h-full rounded-full bg-[#D94E1F] transition-all duration-300"
                style={{ width: `${totalPct}%` }}
              />
            </div>
          </div>
        </div>
      </div>

      {/* Inline 3-Second Post-Ride Feel Check-In Row */}
      {pendingRide && (
        <div className="pt-3 border-t border-[#F2F2EE] flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="flex items-center gap-2 text-xs text-[#18181B] min-w-0 num-tabular">
            <span className="w-2 h-2 rounded-full bg-[#D94E1F] shrink-0" />
            <span className="font-semibold truncate">
              {pendingRide.isYesterday
                ? pick('昨日已骑', 'Yesterday')
                : pick('今日已骑', 'Ridden today')}{' '}
              {formatDuration(pendingRide.activity.movingSec || 0, locale)}
              {pendingRide.activity.npWatts > 0
                ? ` · ${Math.round(pendingRide.activity.npWatts)}W NP`
                : pendingRide.activity.avgHr
                  ? ` · ${Math.round(pendingRide.activity.avgHr)} bpm`
                  : pendingRide.activity.distanceKm > 0
                    ? ` · ${pendingRide.activity.distanceKm} km`
                    : ''}
            </span>
          </div>

          <div className="grid grid-cols-3 sm:flex items-center gap-2 shrink-0">
            {FEEL_CHOICES.map((choice) => {
              const isBusy = submittingFeel === choice.key;
              return (
                <button
                  key={choice.key}
                  type="button"
                  disabled={submittingFeel !== null}
                  onClick={() => void handleSubmitFeel(choice)}
                  className="min-h-[38px] sm:min-h-[36px] px-4 rounded-full bg-[#F7F7F5] hover:bg-[#FFF3EC] active:bg-[#FFE6DA] text-[#18181B] hover:text-[#D94E1F] text-xs font-semibold transition-colors disabled:opacity-50 touch-manipulation select-none"
                >
                  {isBusy ? '…' : isEn ? choice.labelEn : choice.labelZh}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Smooth Checked-In Confirmation State */}
      {!pendingRide && justCheckedIn && (
        <div className="pt-3 border-t border-[#F2F2EE] flex items-center justify-between gap-2 text-xs text-[#15803D]">
          <span className="font-semibold">
            {justCheckedIn.isYesterday
              ? isEn
                ? `✓ Yesterday's ride checked in · ${justCheckedIn.feelLabel}`
                : `✓ 昨日训练已打卡 · ${justCheckedIn.feelLabel}`
              : isEn
                ? `✓ Today's ride checked in · ${justCheckedIn.feelLabel}`
                : `✓ 今日训练已打卡 · ${justCheckedIn.feelLabel}`}
          </span>
        </div>
      )}

      {errorMsg && (
        <div className="text-xs text-[#B42318]">{errorMsg}</div>
      )}

      {/* Free -> Pro Unlock Row for Weeks 2-4 after Week 1 momentum or clicking locked weeks */}
      {showUnlockRow && (
        <div className="pt-3 border-t border-[#F2F2EE] flex items-center justify-between gap-3 flex-wrap">
          <span className="text-xs text-[#52525B] num-tabular">
            {isEn
              ? `Week 1: ${Math.max(progress.week1CheckedInCount, progress.week1RiddenCount)} done · Weeks 2–${progress.totalWeeks} locked`
              : `首周已完成 ${Math.max(progress.week1CheckedInCount, progress.week1RiddenCount)} 节 · 第 2–${progress.totalWeeks} 周与复测已就绪`}
          </span>
          <button
            type="button"
            onClick={handleUnlockClick}
            className="btn-primary min-h-[36px] px-4 rounded-[10px] text-xs font-semibold shrink-0 touch-manipulation"
          >
            {progress.totalWeeks === 4
              ? pick('解锁第 2–4 周进阶与复测 →', 'Unlock Wks 2–4 & Retest →')
              : isEn
                ? `Unlock Wks 2–${progress.totalWeeks} →`
                : `解锁第 2–${progress.totalWeeks} 周进阶 →`}
          </button>
        </div>
      )}
    </section>
  );
}
