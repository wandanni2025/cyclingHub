import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import {
  DndContext,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import { CSS } from '@dnd-kit/utilities';
import { apiClient } from '../services/apiClient';
import { analytics } from '../services/analytics';
import { offlineCache } from '../services/offlineCache';
import { syncToIntervals } from '../services/intervalsSync';
import { lazyWithRetry } from '../utils/lazyWithRetry';
import { buildCheatCardSummary } from '../services/workoutExport';
import { WorkoutBarChart } from './WorkoutBarChart';
import { useFuelingSpec } from '../hooks/useFuelingSpec';
import { calculateOnBikeFueling, type FuelingGelSpec } from '../utils/onBikeFueling';
import { BlockCheckinStrip } from './BlockCheckinStrip';
import { ConfirmDialog } from './ConfirmDialog';
import { ScheduleWorkoutDialog } from './ScheduleWorkoutDialog';
import { StrengthLogDialog } from './StrengthLogDialog';

const RacePlanView = lazyWithRetry(() =>
  import('./RacePlanView').then((m) => ({ default: m.RacePlanView }))
);
const PeriodicReviewPanel = lazyWithRetry(() =>
  import('./PeriodicReviewPanel').then((m) => ({ default: m.PeriodicReviewPanel }))
);
import { useI18n, WEEKDAY_SHORT_I18N } from '../i18n';
import {
  ZONE_COLORS,
  formatDuration,
  type ActivityRecord,
  type AthleteProfile,
  type CalendarPlannedEntry,
  type CalendarRangePayload,
  type HexagonDimensionKey,
  type PeriodicReviewPeriod,
  type ScheduledWorkoutItem,
  type StrengthActivityRecord,
  type TrainingPlan,
  type Workout,
} from '../types';

function getOriginLabel(origin: ActivityRecord['originProvider'], isEn: boolean): string {
  const map: Record<ActivityRecord['originProvider'], string> = {
    icu_garmin: 'Garmin',
    icu_coros: 'COROS',
    icu_wahoo: 'Wahoo',
    icu_zwift: 'Zwift',
    fit_upload: '.FIT',
    direct_api: isEn ? 'Direct' : '直连',
    strava: 'Strava',
    demo_seed: isEn ? 'Sample' : '示例',
  };
  return map[origin] || '.FIT';
}

function formatCalendarSourceLabel(entry: CalendarPlannedEntry, isEn: boolean): string {
  const raw = (entry.sourceLabel || '').replace(/^AI\s+/, '');
  if (!isEn || !/[\u4e00-\u9fa5]/.test(raw)) return raw;
  const exact: Record<string, string> = {
    课表库排课: 'Library Workout',
    自建课表: 'Custom Workout',
    今日私教调课: 'Coach Swap',
    调课替换: 'Rescheduled',
    'ICU 日历': 'Intervals.icu',
    手动排课: 'Manual',
    本周排课: 'Weekly Plan',
  };
  if (exact[raw]) return exact[raw];
  const limiterMatch = raw.match(/^短板提升 · 第 (\d+) 周$/);
  if (limiterMatch) return `Limiter Block · Wk ${limiterMatch[1]}`;
  const raceMatch = raw.match(/^备赛 · 第 (\d+) 周$/);
  if (raceMatch) return `Race Plan · Wk ${raceMatch[1]}`;
  if (entry.origin === 'race_plan') {
    return entry.weekIndex ? `Coach Plan · Wk ${entry.weekIndex}` : 'Coach Plan';
  }
  return 'Scheduled';
}

function formatWorkSourceLabel(raw: string | undefined, isEn: boolean): string {
  if (!raw) return '';
  if (!isEn || !/[\u4e00-\u9fa5]/.test(raw)) return raw;
  const exact: Record<string, string> = {
    当日休息恢复日: 'Rest / Recovery Day',
    完全休息日: 'Full Rest Day',
    '休息/力量日（无骑行）': 'Rest / Strength (No Ride)',
    按首周安排休息: 'Scheduled Rest (Wk 1)',
    '今日骑行已完成（不再叠加排课）': 'Ride Completed Today',
    赛前减量休息日: 'Taper Rest Day',
    '赛前完全休息 & 补碳日': 'Pre-Race Rest & Carb Loading',
    '赛前完全休息 & 充碳补库日': 'Pre-Race Rest & Carb Loading',
    复测前完全休息日: 'Pre-Test Rest Day',
    复测前恢复与补碳日: 'Pre-Test Recovery & Carbs',
    手动补充骑行消耗: 'Manual ride est.',
  };
  if (exact[raw]) return exact[raw];
  return raw
    .replace(/当日休息恢复日/g, 'Rest / Recovery Day')
    .replace(/手动补充骑行消耗/g, 'Manual ride est.')
    .replace(/实测骑行「([^」]+)」/g, 'Ride "$1"')
    .replace(/当日\s*(\d+)\s*场实测骑行合计/g, '$1 completed rides total')
    .replace(/计划课表「([^」]+)」/g, 'Planned "$1"')
    .replace(/已排课表「([^」]+)」/g, 'Scheduled "$1"')
    .replace(/能力复测日约/g, 'Retest est.')
    .replace(/比赛日预估/g, 'Race est.')
    .replace(/赛前开腿激活/g, 'Pre-race openers')
    .replace(/赛前轻踩排酸/g, 'Easy taper spin')
    .replace(/计划约/g, 'Planned est.');
}

function formatShortEnDate(ymd: string): string {
  return parseYmd(ymd).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function getTodayLocalYmd(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function parseYmd(ymd: string): Date {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y || 2026, (m || 1) - 1, d || 1);
}

function formatYmd(dt: Date): string {
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

function addDays(ymd: string, delta: number): string {
  const dt = parseYmd(ymd);
  dt.setDate(dt.getDate() + delta);
  return formatYmd(dt);
}

function getMonday(ymd: string): string {
  const dt = parseYmd(ymd);
  const dow = dt.getDay();
  const diff = dow === 0 ? -6 : 1 - dow;
  dt.setDate(dt.getDate() + diff);
  return formatYmd(dt);
}

function getMonthGridRange(
  anchorYmd: string,
  isEn: boolean
): { from: string; to: string; monthLabel: string; monthNum: number } {
  const dt = parseYmd(anchorYmd);
  const firstOfMonth = new Date(dt.getFullYear(), dt.getMonth(), 1);
  const lastOfMonth = new Date(dt.getFullYear(), dt.getMonth() + 1, 0);
  const from = getMonday(formatYmd(firstOfMonth));
  const lastMon = getMonday(formatYmd(lastOfMonth));
  const to = addDays(lastMon, 6);
  return {
    from,
    to,
    monthLabel: isEn
      ? dt.toLocaleDateString('en-US', { year: 'numeric', month: 'long' })
      : `${dt.getFullYear()} 年 ${dt.getMonth() + 1} 月`,
    monthNum: dt.getMonth() + 1,
  };
}

function listDates(from: string, to: string): string[] {
  const out: string[] = [];
  let cur = from;
  for (let i = 0; i < 49 && cur <= to; i++) {
    out.push(cur);
    cur = addDays(cur, 1);
  }
  return out;
}

function DraggablePlannedCard({
  entry,
  ftp,
  weightKg,
  gelSpec,
  matchedActivity,
  undoingReplacement,
  onOpenDetail,
  onOpenActivity,
  onUndoReplacement,
  onCopyCheat,
  onMoveDate,
  onDelete,
  onOpenPro,
}: {
  entry: CalendarPlannedEntry;
  ftp: number;
  weightKg: number;
  gelSpec: FuelingGelSpec;
  matchedActivity?: ActivityRecord | null;
  undoingReplacement?: boolean;
  onOpenDetail: (workout: Workout, date: string) => void;
  onOpenActivity: (activity: ActivityRecord) => void;
  onUndoReplacement?: () => void;
  onCopyCheat: (entry: CalendarPlannedEntry) => void;
  onMoveDate: (entry: CalendarPlannedEntry, nextDate: string) => void;
  onDelete: (entry: CalendarPlannedEntry) => void;
  onOpenPro: (trigger: string) => void;
}) {
  const { locale, isEn, pick } = useI18n();
  const canDrag = entry.origin === 'scheduled' && entry.status !== 'completed';
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: entry.id,
    disabled: !canDrag,
    data: { entry },
  });
  const style = transform ? { transform: CSS.Translate.toString(transform), zIndex: 30 } : undefined;
  const sourceLabel = formatCalendarSourceLabel(entry, isEn);

  if (entry.lockedForFree) {
    return (
      <div className="space-y-2 py-1">
        <div className="flex items-center justify-between gap-1 text-[11px] text-[#A1A1AA]">
          <span>{sourceLabel}</span>
          <span className="text-[#D94E1F] font-medium">PRO</span>
        </div>
        <div className="text-[13px] font-medium text-[#71717A] line-clamp-2">{entry.title}</div>
        <button
          type="button"
          onClick={() => onOpenPro('calendar_plan_lock')}
          className="text-xs font-medium text-[#D94E1F] hover:underline"
        >
          {pick('解锁全周期备赛 →', 'Unlock Full Plan →')}
        </button>
      </div>
    );
  }

  if (entry.status === 'completed') {
    const doneBadge = matchedActivity
      ? `${pick('✓ 已完成', '✓ Completed')} · ${formatDuration(matchedActivity.movingSec || 0, locale)}${
          matchedActivity.tss > 0 ? ` · ${Math.round(matchedActivity.tss)} TSS` : ''
        }`
      : `${pick('✓ 已完成', '✓ Completed')} · ${formatDuration(entry.durationSec, locale)} · ~${entry.estimatedTss} TSS`;
    return (
      <div className="pt-3.5 mt-3.5 border-t border-[#F2F2EE] space-y-1">
        {matchedActivity ? (
          <button
            type="button"
            onClick={() => onOpenActivity(matchedActivity)}
            className="inline-flex max-w-full items-center rounded-md bg-[#EEFDF3] hover:bg-[#DCFCE7] px-2 py-0.5 text-[10.5px] font-medium text-[#15803D] num-tabular truncate transition-colors"
          >
            {doneBadge}
          </button>
        ) : (
          <div className="inline-flex max-w-full items-center rounded-md bg-[#EEFDF3] px-2 py-0.5 text-[10.5px] font-medium text-[#15803D] num-tabular truncate">
            {doneBadge}
          </div>
        )}
        <div className="text-[11px] text-[#71717A] truncate">{entry.title}</div>
      </div>
    );
  }

  const nextDay = addDays(entry.date, 1);
  const fueling = entry.workout
    ? calculateOnBikeFueling({
        workout: entry.workout,
        ftp,
        weightKg,
        gelSpec,
        locale,
      })
    : null;

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`space-y-3 transition-opacity ${
        isDragging ? 'bg-white rounded-xl p-3 shadow-lg opacity-95' : ''
      }`}
    >
      <div className="flex items-center justify-between gap-1 text-[11px] text-[#A1A1AA]">
        <span
          {...(canDrag ? { ...attributes, ...listeners } : {})}
          title={
            canDrag
              ? pick('拖动此标签可改期到其他日期', 'Drag this handle to reschedule')
              : undefined
          }
          className={`truncate ${canDrag ? 'cursor-grab active:cursor-grabbing text-[#71717A]' : ''}`}
        >
          {canDrag ? '⋮⋮ ' : ''}
          {entry.longRideRuleApplied ? pick('≥3h 长骑', '≥3h Long Ride') : sourceLabel}
        </span>
        <span className="num-tabular shrink-0">{entry.estimatedTss} TSS</span>
      </div>

      <button
        type="button"
        onClick={() => entry.workout && onOpenDetail(entry.workout, entry.date)}
        className="text-left text-[13.5px] font-semibold text-[#18181B] hover:text-[#D94E1F] leading-[1.45] line-clamp-2 min-h-[38px] w-full transition-colors"
      >
        {entry.title}
      </button>

      {entry.workout && (
        <button
          type="button"
          onClick={() => onOpenDetail(entry.workout!, entry.date)}
          className="block w-full text-left focus:outline-none"
          aria-label={pick(`查看 ${entry.title} 详情`, `View details for ${entry.title}`)}
        >
          <WorkoutBarChart workout={entry.workout} compact height={52} ftp={ftp} />
        </button>
      )}

      <div className="text-xs text-[#71717A] num-tabular">
        {formatDuration(entry.durationSec, locale)}
        {entry.workout ? ` · NP ${Math.round(entry.workout.normalized_power_pct * 100)}%` : ''}
      </div>

      {fueling?.showOnCard && (
        <div
          className="inline-flex items-center gap-1.5 rounded-md bg-[#F7F7F5] px-2 py-0.5 text-[10.5px] font-medium text-[#52525B] num-tabular max-w-full"
          title={fueling.cardLabel}
        >
          <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] shrink-0" />
          <span className="truncate">{fueling.compactLabel}</span>
        </div>
      )}

      {entry.canUndoReplacement && onUndoReplacement && (
        <button
          type="button"
          disabled={undoingReplacement}
          onClick={onUndoReplacement}
          className="text-[11px] font-medium text-[#D94E1F] hover:underline disabled:opacity-50"
        >
          {undoingReplacement ? pick('恢复中…', 'Restoring…') : pick('恢复原课表', 'Restore Original')}
        </button>
      )}

      {entry.workout && (
        <div className="flex items-center gap-3.5 pt-0.5 text-xs">
          <button
            type="button"
            onClick={() => onOpenDetail(entry.workout!, entry.date)}
            className="font-medium text-[#18181B] hover:text-[#D94E1F] transition-colors"
          >
            {pick('同步码表', 'Sync')}
          </button>
          <button
            type="button"
            onClick={() => onCopyCheat(entry)}
            className="text-[#A1A1AA] hover:text-[#18181B] transition-colors"
          >
            {pick('速记', 'Steps')}
          </button>
          {(entry.origin === 'scheduled' || (entry.origin === 'race_plan' && !entry.lockedForFree)) && (
            <span className="ml-auto inline-flex items-center gap-2 text-[#A1A1AA]">
              {entry.origin === 'scheduled' && (
                <button
                  type="button"
                  onClick={() => onMoveDate(entry, nextDay)}
                  title={pick(`顺延至 ${nextDay.slice(5)}`, `Move to ${formatShortEnDate(nextDay)}`)}
                  aria-label={pick(`顺延至 ${nextDay.slice(5)}`, `Move to ${formatShortEnDate(nextDay)}`)}
                  className="hover:text-[#18181B] transition-colors"
                >
                  →
                </button>
              )}
              <button
                type="button"
                onClick={() => onDelete(entry)}
                title={pick('移出日历', 'Remove from calendar')}
                aria-label={pick('移出日历', 'Remove from calendar')}
                className="hover:text-[#D94E1F] transition-colors"
              >
                ✕
              </button>
            </span>
          )}
        </div>
      )}
    </div>
  );
}

function DroppableDayColumn({
  ymd,
  weekdayLabel,
  isToday,
  children,
}: {
  ymd: string;
  weekdayLabel: string;
  isToday: boolean;
  children: React.ReactNode;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: ymd });
  return (
    <div
      ref={setNodeRef}
      data-day={ymd}
      aria-label={`${weekdayLabel} ${ymd}`}
      className={`px-4 py-5 border-r border-b xl:border-b-0 border-[#F2F2EE] last:border-r-0 flex flex-col justify-between min-h-[348px] transition-colors ${
        isOver ? 'bg-[#FFF7F4]' : isToday ? 'bg-[#FCFCFA]' : 'bg-white'
      }`}
    >
      {children}
    </div>
  );
}

interface CalendarHubViewProps {
  profile: AthleteProfile;
  activePlan: TrainingPlan | null;
  allActivities?: ActivityRecord[];
  activitiesVersion: number;
  calendarVersion?: number;
  focusRequest?: { date: string; nonce: number } | null;
  icuConnected: boolean;
  workouts: Workout[];
  scheduledWorkouts?: ScheduledWorkoutItem[];
  dismissedWeeklyReportWeeks?: string[];
  onDismissedWeeksUpdated?: (weeks: string[]) => void;
  dismissedDailyReportSigs?: string[];
  onDismissedDailySigsUpdated?: (sigs: string[]) => void;
  isFavorite: (id: string) => boolean;
  initialSubtab?: 'calendar' | 'studio' | 'review';
  reviewRequest?: {
    period?: PeriodicReviewPeriod;
    weekKey?: string;
    date?: string;
    monthKey?: string;
    year?: number;
    nonce: number;
  } | null;
  coachPreset?: {
    limiter?: HexagonDimensionKey;
    durationWeeks?: number;
    autoGenerate?: boolean;
    nonce: number;
  } | null;
  onStartLimiterBlock?: (limiter?: HexagonDimensionKey) => void;
  onRequestAutoBuild4Wk?: () => void;
  onPlanUpdated: (plan: TrainingPlan) => void;
  onActivityUpdated?: (updated: ActivityRecord) => void;
  onEditWorkoutInCustomForm: (workout: Workout) => void;
  onSelectActivity: (activity: ActivityRecord) => void;
  onSelectWorkout: (workout: Workout, defaultDate?: string) => void;
  onOpenNutritionDate: (dateYmd: string) => void;
  onOpenPro: (trigger?: string) => void;
  onGoConnect: () => void;
  onStateRefresh: () => void;
}

export function CalendarHubView({
  profile,
  activePlan,
  allActivities = [],
  activitiesVersion,
  calendarVersion = 0,
  focusRequest = null,
  icuConnected,
  workouts,
  scheduledWorkouts = [],
  dismissedWeeklyReportWeeks = [],
  onDismissedWeeksUpdated,
  dismissedDailyReportSigs = [],
  onDismissedDailySigsUpdated,
  isFavorite,
  initialSubtab = 'calendar',
  reviewRequest = null,
  coachPreset = null,
  onStartLimiterBlock,
  onRequestAutoBuild4Wk,
  onPlanUpdated,
  onActivityUpdated,
  onEditWorkoutInCustomForm,
  onSelectActivity,
  onSelectWorkout,
  onOpenNutritionDate,
  onOpenPro,
  onGoConnect,
  onStateRefresh,
}: CalendarHubViewProps) {
  const { locale, isEn, pick } = useI18n();
  const [gelSpec] = useFuelingSpec();
  const weekdays = useMemo(
    () => [1, 2, 3, 4, 5, 6, 7].map((d) => WEEKDAY_SHORT_I18N[locale][d]),
    [locale]
  );
  const today = useMemo(() => getTodayLocalYmd(), []);
  const [subtab, setSubtab] = useState<'calendar' | 'studio' | 'review'>(initialSubtab);
  const [visitedStudio, setVisitedStudio] = useState<boolean>(initialSubtab === 'studio');
  const [visitedReview, setVisitedReview] = useState<boolean>(initialSubtab === 'review');
  const [calMode, setCalMode] = useState<'week' | 'month'>('week');
  const [anchorDate, setAnchorDate] = useState<string>(today);
  const [mobileDay, setMobileDay] = useState<string>(today);

  const initialWeekRange = useMemo(() => {
    const from = getMonday(today);
    return { from, to: addDays(from, 6) };
  }, [today]);
  const [payload, setPayload] = useState<CalendarRangePayload | null>(
    () => offlineCache.readCalendarSync(profile.id, initialWeekRange.from, initialWeekRange.to)?.calendar || null
  );
  const [loading, setLoading] = useState<boolean>(
    () => !offlineCache.readCalendarSync(profile.id, initialWeekRange.from, initialWeekRange.to)
  );
  const [toast, setToast] = useState<{
    tone: 'ok' | 'err';
    text: string;
    undoLabel?: string;
    onUndo?: () => Promise<void>;
  } | null>(null);
  const [undoingToast, setUndoingToast] = useState(false);
  const [applyingDynamic, setApplyingDynamic] = useState(false);

  const [scheduleDate, setScheduleDate] = useState<string | null>(null);
  const [strengthDate, setStrengthDate] = useState<string | null>(null);
  const [savingStrength, setSavingStrength] = useState(false);
  const [mutating, setMutating] = useState(false);
  const [importingIcu, setImportingIcu] = useState(false);
  const [unapplyingPlan, setUnapplyingPlan] = useState(false);
  const [confirmClearPlannedOpen, setConfirmClearPlannedOpen] = useState(false);
  const [clearPlannedSyncIcu, setClearPlannedSyncIcu] = useState(true);
  const [clearingPlanned, setClearingPlanned] = useState(false);

  useEffect(() => {
    if (!toast || undoingToast) return;
    const delayMs = toast.onUndo ? 8500 : toast.tone === 'ok' ? 5000 : 8000;
    const timer = window.setTimeout(() => {
      setToast((prev) => (prev === toast ? null : prev));
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [toast, undoingToast]);

  useEffect(() => {
    setSubtab(initialSubtab);
    if (initialSubtab === 'studio') setVisitedStudio(true);
    if (initialSubtab === 'review') setVisitedReview(true);
  }, [initialSubtab]);

  useEffect(() => {
    if (!coachPreset) return;
    setVisitedStudio(true);
    setSubtab('studio');
  }, [coachPreset?.nonce]);

  useEffect(() => {
    if (!reviewRequest) return;
    setVisitedReview(true);
    setSubtab('review');
  }, [reviewRequest?.nonce]);

  useEffect(() => {
    if (!focusRequest?.date || !/^\d{4}-\d{2}-\d{2}$/.test(focusRequest.date)) return;
    setSubtab('calendar');
    setAnchorDate(focusRequest.date);
    setMobileDay(focusRequest.date);
  }, [focusRequest?.nonce, focusRequest?.date]);

  const switchSubtab = (next: 'calendar' | 'studio' | 'review') => {
    if (subtab !== next) {
      analytics.track('calendar_subtab_switch', { subtab: next });
    }
    if (next === 'studio') setVisitedStudio(true);
    if (next === 'review') setVisitedReview(true);
    setSubtab(next);
  };

  const openScheduleDialog = (dateYmd: string, surface: string) => {
    analytics.track('schedule_dialog_open', { date: dateYmd, surface });
    setScheduleDate(dateYmd);
  };

  const openStrengthDialog = (dateYmd: string, surface: string) => {
    analytics.track('strength_dialog_open', { date: dateYmd, surface });
    setStrengthDate(dateYmd);
  };

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

  const rangeInfo = useMemo(() => {
    if (calMode === 'week') {
      const from = getMonday(anchorDate);
      const to = addDays(from, 6);
      return {
        from,
        to,
        label: isEn
          ? `${formatShortEnDate(from)} – ${formatShortEnDate(to)}`
          : `${from.slice(5).replace('-', '/')} – ${to.slice(5).replace('-', '/')}`,
        monthNum: parseYmd(anchorDate).getMonth() + 1,
      };
    }
    const m = getMonthGridRange(anchorDate, isEn);
    return { from: m.from, to: m.to, label: m.monthLabel, monthNum: m.monthNum };
  }, [calMode, anchorDate, isEn]);

  const loadCalendar = useCallback(async () => {
    const cached = offlineCache.readCalendarSync(profile.id, rangeInfo.from, rangeInfo.to)?.calendar || null;
    if (cached) {
      setPayload((prev) =>
        prev && prev.from === rangeInfo.from && prev.to === rangeInfo.to ? prev : cached
      );
      setLoading(false);
    } else {
      setLoading(true);
    }
    try {
      const res = await apiClient.getCalendarRange(rangeInfo.from, rangeInfo.to);
      setPayload(res.calendar);
      offlineCache.saveCalendar(profile.id, rangeInfo.from, rangeInfo.to, res.calendar);
    } catch (err: any) {
      if (!cached) {
        setToast({
          tone: 'err',
          text: err?.message || pick('日历加载失败，请重试', 'Failed to load calendar. Please try again.'),
        });
      }
    } finally {
      setLoading(false);
    }
  }, [profile.id, rangeInfo.from, rangeInfo.to, pick]);

  useEffect(() => {
    if (subtab === 'calendar') {
      void loadCalendar();
    }
  }, [
    subtab,
    loadCalendar,
    activitiesVersion,
    calendarVersion,
    activePlan?.id,
    activePlan?.appliedToCalendar,
    profile.ftp,
    profile.weightKg,
  ]);

  const weekDates = useMemo(() => {
    const mon = getMonday(anchorDate);
    return Array.from({ length: 7 }, (_, i) => addDays(mon, i));
  }, [anchorDate]);

  useEffect(() => {
    if (!weekDates.includes(mobileDay)) {
      setMobileDay(weekDates.includes(today) ? today : weekDates[0]);
    }
  }, [weekDates, mobileDay, today]);

  const actsById = useMemo(() => {
    const map = new Map<string, ActivityRecord>();
    for (const a of payload?.activities || []) {
      if (a && a.id) map.set(a.id, a);
    }
    return map;
  }, [payload]);

  const actsByDate = useMemo(() => {
    const map = new Map<string, ActivityRecord[]>();
    for (const a of payload?.activities || []) {
      const arr = map.get(a.date) || [];
      arr.push(a);
      map.set(a.date, arr);
    }
    return map;
  }, [payload]);

  const plansByDate = useMemo(() => {
    const map = new Map<string, CalendarPlannedEntry[]>();
    for (const p of payload?.plannedEntries || []) {
      const arr = map.get(p.date) || [];
      arr.push(p);
      map.set(p.date, arr);
    }
    return map;
  }, [payload]);

  const strengthByDate = useMemo(() => {
    const map = new Map<string, StrengthActivityRecord[]>();
    for (const s of payload?.strengthActivities || []) {
      const arr = map.get(s.date) || [];
      arr.push(s);
      map.set(s.date, arr);
    }
    return map;
  }, [payload]);

  const handleSaveStrength = async (input: {
    date: string;
    focus: StrengthActivityRecord['focus'];
    durationMin: number;
    feel: 'easy' | 'normal' | 'sore';
  }) => {
    setSavingStrength(true);
    try {
      const res = await apiClient.logCalendarStrength(input);
      analytics.track('calendar_strength_log', {
        date: input.date,
        focus: input.focus,
        durationMin: input.durationMin,
        feel: input.feel,
      });
      setStrengthDate(null);
      setToast({
        tone: 'ok',
        text: isEn
          ? `Logged ${res.strength.name} (${res.strength.durationMin}m) on ${res.strength.date} · +${res.bonusProteinG}g protein`
          : `已记录 ${res.strength.date.slice(5)}「${res.strength.name}」${res.strength.durationMin}m · 当天蛋白 +${res.bonusProteinG}g / 热量 +${res.bonusKcal} kcal`,
      });
      await loadCalendar();
      onStateRefresh();
    } catch (err: any) {
      setToast({
        tone: 'err',
        text: err?.message || pick('记录力量训练失败', 'Failed to log strength session'),
      });
    } finally {
      setSavingStrength(false);
    }
  };

  const handleDeleteStrength = async (rec: StrengthActivityRecord) => {
    try {
      await apiClient.deleteCalendarStrength(rec.id);
      analytics.track('calendar_strength_delete', { date: rec.date, focus: rec.focus });
      setToast({
        tone: 'ok',
        text: isEn ? `Removed "${rec.name}"` : `已删除「${rec.name}」`,
      });
      await loadCalendar();
      onStateRefresh();
    } catch (err: any) {
      setToast({
        tone: 'err',
        text: err?.message || pick('删除失败', 'Failed to delete'),
      });
    }
  };

  const activeWeekSummary = useMemo(() => {
    if (!payload?.weekSummaries?.length) return null;
    const mon = getMonday(anchorDate);
    return payload.weekSummaries.find((w) => w.weekStart === mon) || payload.weekSummaries[0];
  }, [payload, anchorDate]);

  const shiftRange = (dir: -1 | 1) => {
    analytics.track('calendar_period_nav', { action: dir < 0 ? 'prev' : 'next', mode: calMode });
    if (calMode === 'week') {
      setAnchorDate((prev) => addDays(prev, dir * 7));
    } else {
      setAnchorDate((prev) => {
        const dt = parseYmd(prev);
        dt.setDate(1);
        dt.setMonth(dt.getMonth() + dir);
        return formatYmd(dt);
      });
    }
  };

  const handleSchedulePick = async (workout: Workout, dateYmd: string) => {
    setMutating(true);
    try {
      const schedRes = await apiClient.scheduleCalendarItem({
        date: dateYmd,
        source: workout.source === 'custom' ? 'custom' : 'library',
        workout,
        workoutId: workout.id,
        title: workout.name,
      });
      const existingEventId = schedRes.existingEventId || schedRes.item?.icuSyncedWorkoutId || undefined;
      analytics.track('calendar_schedule_workout', {
        date: dateYmd,
        workoutId: workout.id,
        deduplicated: Boolean(schedRes.deduplicated),
      });
      setScheduleDate(null);
      if (icuConnected) {
        try {
          await syncToIntervals(workout, profile.ftp, dateYmd, true, existingEventId);
          setToast({
            tone: 'ok',
            text: schedRes.deduplicated
              ? pick(
                  `当日已排入「${workout.name}」，已同步更新 Intervals.icu`,
                  `"${workout.name}" already scheduled on ${dateYmd} — updated Intervals.icu`
                )
              : pick(
                  `已将「${workout.name}」排入 ${dateYmd} 并同步至 Intervals.icu`,
                  `Scheduled "${workout.name}" on ${dateYmd} and synced to Intervals.icu`
                ),
          });
        } catch (icuErr: any) {
          setToast({
            tone: 'err',
            text: pick(
              `已排入 ${dateYmd}，但同步 ICU 失败：${icuErr?.message || '请重试'}`,
              `Scheduled on ${dateYmd}, but Intervals.icu sync failed: ${icuErr?.message || 'Please retry'}`
            ),
          });
        }
      } else {
        setToast({
          tone: 'ok',
          text: schedRes.deduplicated
            ? pick(
                `当日已排入「${workout.name}」（${dateYmd}）`,
                `"${workout.name}" already scheduled on ${dateYmd}`
              )
            : pick(
                `已将「${workout.name}」排入 ${dateYmd}`,
                `Scheduled "${workout.name}" on ${dateYmd}`
              ),
        });
      }
      await loadCalendar();
      onStateRefresh();
    } catch (err: any) {
      setToast({ tone: 'err', text: err?.message || pick('排课失败', 'Failed to schedule workout') });
    } finally {
      setMutating(false);
    }
  };

  const handleMoveEntry = async (entry: CalendarPlannedEntry, nextDate: string) => {
    if (entry.origin !== 'scheduled' || entry.date === nextDate) return;
    const prevDate = entry.date;
    setMutating(true);
    try {
      const res = await apiClient.updateCalendarItem(entry.id, { date: nextDate });
      analytics.track('calendar_reschedule_workout', {
        from: prevDate,
        to: nextDate,
        icuSynced: Boolean(res.icuSynced),
      });
      setToast({
        tone: res.icuError ? 'err' : 'ok',
        text: res.icuError
          ? pick(
              `已将「${entry.title}」改期至 ${nextDate.slice(5)}（ICU 同步失败：${res.icuError}）`,
              `Rescheduled "${entry.title}" to ${formatShortEnDate(nextDate)} (ICU sync failed: ${res.icuError})`
            )
          : res.icuSynced
            ? pick(
                `已将「${entry.title}」改期至 ${nextDate.slice(5)}，并同步更新 Intervals.icu`,
                `Rescheduled "${entry.title}" to ${formatShortEnDate(nextDate)} and updated Intervals.icu`
              )
            : pick(
                `已将「${entry.title}」改期至 ${nextDate.slice(5)}`,
                `Rescheduled "${entry.title}" to ${formatShortEnDate(nextDate)}`
              ),
        undoLabel: pick('撤销', 'Undo'),
        onUndo: async () => {
          const undoRes = await apiClient.updateCalendarItem(res.item.id, { date: prevDate });
          analytics.track('calendar_reschedule_undo', { from: nextDate, to: prevDate });
          await loadCalendar();
          onStateRefresh();
          setToast({
            tone: 'ok',
            text: undoRes.icuSynced
              ? pick(
                  `已撤回改期，恢复至 ${prevDate.slice(5)} 并同步 Intervals.icu`,
                  `Reverted to ${formatShortEnDate(prevDate)} and synced Intervals.icu`
                )
              : pick(
                  `已撤回改期，恢复至 ${prevDate.slice(5)}`,
                  `Reverted to ${formatShortEnDate(prevDate)}`
                ),
          });
        },
      });
      await loadCalendar();
      onStateRefresh();
    } catch (err: any) {
      setToast({ tone: 'err', text: err?.message || pick('改期失败', 'Failed to reschedule workout') });
    } finally {
      setMutating(false);
    }
  };

  const handleDeleteEntry = async (entry: CalendarPlannedEntry) => {
    if (entry.origin !== 'scheduled' && entry.origin !== 'race_plan') return;
    setMutating(true);
    try {
      if (entry.origin === 'race_plan') {
        const res = await apiClient.applyPlanDayAction({ date: entry.date, action: 'set_rest' });
        const snap = res.previousDaySnapshot || null;
        analytics.track('calendar_delete_workout', {
          date: entry.date,
          origin: 'race_plan',
          icuDeleted: Boolean(res.icuDeleted),
        });
        onPlanUpdated(res.plan);
        setToast({
          tone: res.icuWarning ? 'err' : 'ok',
          text: res.icuWarning
            ? pick(
                `已移出「${entry.title}」（Intervals.icu 同步失败：${res.icuWarning}）`,
                `Removed "${entry.title}" (Intervals.icu sync failed: ${res.icuWarning})`
              )
            : res.icuDeleted
              ? pick(
                  `已移出「${entry.title}」，并同步从 Intervals.icu 删除`,
                  `Removed "${entry.title}" and deleted from Intervals.icu`
                )
              : pick(`已移出「${entry.title}」`, `Removed "${entry.title}"`),
          ...(snap
            ? {
                undoLabel: pick('撤销', 'Undo'),
                onUndo: async () => {
                  const restored = await apiClient.restorePlanDay({
                    date: entry.date,
                    snapshot: snap,
                  });
                  analytics.track('calendar_delete_undo', {
                    date: entry.date,
                    origin: 'race_plan',
                    icuSynced: Boolean(restored.icuSynced),
                  });
                  onPlanUpdated(restored.plan);
                  await loadCalendar();
                  onStateRefresh();
                  setToast({
                    tone: restored.icuWarning ? 'err' : 'ok',
                    text: restored.icuWarning
                      ? pick(
                          `已恢复「${restored.restoredTitle}」（ICU 同步失败：${restored.icuWarning}）`,
                          `Restored "${restored.restoredTitle}" (ICU sync failed: ${restored.icuWarning})`
                        )
                      : restored.icuSynced
                        ? pick(
                            `已恢复「${restored.restoredTitle}」并同步至 Intervals.icu`,
                            `Restored "${restored.restoredTitle}" and synced to Intervals.icu`
                          )
                        : pick(`已恢复「${restored.restoredTitle}」`, `Restored "${restored.restoredTitle}"`),
                  });
                },
              }
            : {}),
        });
        await loadCalendar();
        onStateRefresh();
        return;
      }

      const res = await apiClient.deleteCalendarItem(entry.id);
      const removed = res.removedItem;
      const shouldRestoreIcu = Boolean(
        icuConnected && (res.icuDeleted || entry.icuSyncedWorkoutId || removed?.icuSyncedWorkoutId)
      );
      analytics.track('calendar_delete_workout', {
        date: entry.date,
        origin: 'scheduled',
        icuDeleted: Boolean(res.icuDeleted),
      });
      setToast({
        tone: res.icuError ? 'err' : 'ok',
        text: res.icuError
          ? pick(
              `已移出「${entry.title}」（Intervals.icu 同步失败：${res.icuError}）`,
              `Removed "${entry.title}" (Intervals.icu sync failed: ${res.icuError})`
            )
          : res.icuDeleted
            ? pick(
                `已移出「${entry.title}」，并同步从 Intervals.icu 删除`,
                `Removed "${entry.title}" and deleted from Intervals.icu`
              )
            : pick(`已移出「${entry.title}」`, `Removed "${entry.title}"`),
        ...(removed?.workout || entry.workout
          ? {
              undoLabel: pick('撤销', 'Undo'),
              onUndo: async () => {
                const targetWorkout = removed?.workout || entry.workout!;
                const restored = await apiClient.scheduleCalendarItem({
                  date: removed?.date || entry.date,
                  source: removed?.source || 'library',
                  workout: targetWorkout,
                  workoutId: removed?.workoutId || targetWorkout.id,
                  title: removed?.title || entry.title,
                  notes: removed?.notes || entry.notes,
                  syncIcu: shouldRestoreIcu,
                });
                analytics.track('calendar_delete_undo', {
                  date: removed?.date || entry.date,
                  origin: 'scheduled',
                  icuSynced: Boolean(restored.icuSynced),
                });
                await loadCalendar();
                onStateRefresh();
                setToast({
                  tone: restored.icuError ? 'err' : 'ok',
                  text: restored.icuError
                    ? pick(
                        `已恢复「${entry.title}」（ICU 同步失败：${restored.icuError}）`,
                        `Restored "${entry.title}" (ICU sync failed: ${restored.icuError})`
                      )
                    : restored.icuSynced
                      ? pick(
                          `已恢复「${entry.title}」并同步至 Intervals.icu`,
                          `Restored "${entry.title}" and synced to Intervals.icu`
                        )
                      : pick(`已恢复「${entry.title}」`, `Restored "${entry.title}"`),
                });
              },
            }
          : {}),
      });
      await loadCalendar();
      onStateRefresh();
    } catch (err: any) {
      setToast({ tone: 'err', text: err?.message || pick('删除失败', 'Failed to remove workout') });
    } finally {
      setMutating(false);
    }
  };

  const handleCopyCheat = async (entry: CalendarPlannedEntry) => {
    if (!entry.workout) return;
    const summary = buildCheatCardSummary(entry.workout, profile.ftp);
    try {
      await navigator.clipboard.writeText(summary.plainText);
      analytics.track('workout_cheat_copy', { workoutId: entry.workout.id, surface: 'calendar' });
      setToast({
        tone: 'ok',
        text: pick(
          `已复制「${entry.title}」速记步骤：${summary.oneLiner}`,
          `Copied steps for "${entry.title}": ${summary.oneLiner}`
        ),
      });
    } catch {
      setToast({
        tone: 'ok',
        text: pick(`速记：${summary.oneLiner}`, `Steps: ${summary.oneLiner}`),
      });
    }
  };

  const handleDragEnd = (e: DragEndEvent) => {
    const targetYmd = e.over?.id ? String(e.over.id) : null;
    const entry = e.active.data.current?.entry as CalendarPlannedEntry | undefined;
    if (entry && targetYmd && /^\d{4}-\d{2}-\d{2}$/.test(targetYmd) && targetYmd !== entry.date) {
      void handleMoveEntry(entry, targetYmd);
    }
  };

  const handleApplyDynamicAdjustment = async () => {
    setApplyingDynamic(true);
    try {
      const res = await apiClient.applyPlanReplacement();
      analytics.track('calendar_dynamic_adjustment', { action: 'apply', icuSynced: Boolean(res.icuSynced) });
      onPlanUpdated(res.plan);
      setToast({
        tone: 'ok',
        text: pick(
          `已应用动态调课：目标质量课已替换为轻松有氧恢复${res.icuSynced ? '（已同步 Intervals.icu）' : ''}`,
          `Adaptive adjustment applied: swapped to easy aerobic recovery${res.icuSynced ? ' (synced to Intervals.icu)' : ''}`
        ),
      });
      await loadCalendar();
    } catch (err: any) {
      setToast({ tone: 'err', text: err?.message || pick('应用调课失败', 'Failed to apply adjustment') });
    } finally {
      setApplyingDynamic(false);
    }
  };

  const handleUndoDynamicReplacement = async () => {
    setApplyingDynamic(true);
    try {
      const res = await apiClient.undoPlanReplacement();
      analytics.track('calendar_dynamic_adjustment', { action: 'undo', icuSynced: Boolean(res.icuSynced) });
      onPlanUpdated(res.plan);
      setToast({
        tone: 'ok',
        text: pick(
          `已恢复原课表「${res.restoredTitle}」${res.icuSynced ? '（已同步 Intervals.icu）' : ''}`,
          `Restored original workout "${res.restoredTitle}"${res.icuSynced ? ' (synced to Intervals.icu)' : ''}`
        ),
      });
      await loadCalendar();
    } catch (err: any) {
      setToast({ tone: 'err', text: err?.message || pick('恢复原课表失败', 'Failed to restore original workout') });
    } finally {
      setApplyingDynamic(false);
    }
  };

  const undoableReplacementTarget = useMemo(() => {
    if (!activePlan?.days) return null;
    if (activePlan.lastAppliedReplacement?.targetDate) {
      return activePlan.lastAppliedReplacement;
    }
    const dayWithSnap = activePlan.days.find((d) => Boolean(d.preReplacementSnapshot));
    if (!dayWithSnap?.preReplacementSnapshot) return null;
    return {
      targetDate: dayWithSnap.date,
      originalTitle: dayWithSnap.preReplacementSnapshot.title,
      replacedTitle: dayWithSnap.title,
    };
  }, [activePlan]);

  const handleDismissDynamicAdjustment = async () => {
    setApplyingDynamic(true);
    try {
      const res = await apiClient.dismissPlanReplacement();
      analytics.track('calendar_dynamic_adjustment', { action: 'dismiss' });
      onPlanUpdated(res.plan);
    } catch (err: any) {
      setToast({ tone: 'err', text: err?.message || pick('关闭建议失败', 'Failed to dismiss suggestion') });
    } finally {
      setApplyingDynamic(false);
    }
  };

  const handleImportIcuCalendar = async () => {
    if (!icuConnected) {
      analytics.track('calendar_import_icu_connect_cta');
      onGoConnect();
      return;
    }
    setImportingIcu(true);
    setToast(null);
    try {
      const res = await apiClient.importIcuCalendar(rangeInfo.from, rangeInfo.to);
      analytics.track('calendar_import_icu', {
        importedCount: res.sync.importedCount,
        added: res.sync.added,
        updated: res.sync.updated,
        removed: res.sync.removed,
      });
      await loadCalendar();
      onStateRefresh();
      const { importedCount, added, updated, linked, removed } = res.sync;
      if (importedCount === 0 && removed === 0) {
        setToast({
          tone: 'ok',
          text: pick(
            '已连接 Intervals.icu 校验，当前至未来 6 周暂无待练计划课表',
            'Checked Intervals.icu — no planned workouts found for the next 6 weeks'
          ),
        });
      } else {
        const parts: string[] = [];
        if (added > 0) parts.push(pick(`新增 ${added} 节`, `${added} added`));
        if (updated > 0) parts.push(pick(`更新 ${updated} 节`, `${updated} updated`));
        if (linked > 0) parts.push(pick(`关联 ${linked} 节`, `${linked} linked`));
        if (removed > 0) parts.push(pick(`清理已删 ${removed} 节`, `${removed} removed`));
        setToast({
          tone: 'ok',
          text: pick(
            `已导入 Intervals.icu 日历（共 ${importedCount} 节计划课表${
              parts.length ? ` · ${parts.join(' / ')}` : ''
            }）`,
            `Imported Intervals.icu calendar (${importedCount} planned workout${
              importedCount === 1 ? '' : 's'
            }${parts.length ? ` · ${parts.join(' / ')}` : ''})`
          ),
        });
      }
    } catch (err: any) {
      setToast({
        tone: 'err',
        text:
          err?.message ||
          pick('导入 Intervals.icu 日历失败，请重试', 'Failed to import Intervals.icu calendar. Please retry.'),
      });
    } finally {
      setImportingIcu(false);
    }
  };

  const futurePlannedCount = useMemo(() => {
    if (typeof payload?.futurePlannedCount === 'number') return payload.futurePlannedCount;
    return (payload?.plannedEntries || []).filter(
      (p) => p.origin === 'scheduled' && p.status === 'planned' && p.date >= today
    ).length;
  }, [payload, today]);

  const futurePlannedIcuCount = useMemo(() => {
    if (typeof payload?.futurePlannedIcuCount === 'number') return payload.futurePlannedIcuCount;
    return (payload?.plannedEntries || []).filter(
      (p) =>
        p.origin === 'scheduled' &&
        p.status === 'planned' &&
        p.date >= today &&
        Boolean(p.icuSyncedWorkoutId)
    ).length;
  }, [payload, today]);

  const handleConfirmClearFuturePlanned = async () => {
    if (clearingPlanned) return;
    const syncIcu = Boolean(icuConnected && futurePlannedIcuCount > 0 && clearPlannedSyncIcu);
    setClearingPlanned(true);
    try {
      const res = await apiClient.clearFuturePlannedCalendar({ from: today, syncIcu });
      setConfirmClearPlannedOpen(false);
      analytics.track('calendar_clear_future_planned', {
        removedCount: res.removedCount,
        icuDeletedCount: res.icuDeletedCount || 0,
        syncIcu,
      });
      await loadCalendar();
      onStateRefresh();
      const removedItems = res.removedItems || [];
      setToast({
        tone: res.icuError ? 'err' : 'ok',
        text: res.icuError
          ? pick(
              `已清空 ${res.removedCount} 节待骑排课（ICU 同步失败：${res.icuError}）`,
              `Cleared ${res.removedCount} planned rides (ICU sync failed: ${res.icuError})`
            )
          : res.icuDeletedCount && res.icuDeletedCount > 0
            ? pick(
                `已清空 ${res.removedCount} 节待骑排课，并同步清理 ICU ${res.icuDeletedCount} 节`,
                `Cleared ${res.removedCount} planned rides and removed ${res.icuDeletedCount} from ICU`
              )
            : pick(
                `已清空 ${res.removedCount} 节待骑排课`,
                `Cleared ${res.removedCount} planned rides`
              ),
        ...(removedItems.length > 0
          ? {
              undoLabel: pick('撤销', 'Undo'),
              onUndo: async () => {
                await apiClient.restoreCalendarPlanned({
                  items: removedItems,
                  syncIcu,
                });
                analytics.track('calendar_clear_future_planned_undo', {
                  restoredCount: removedItems.length,
                  syncIcu,
                });
                await loadCalendar();
                onStateRefresh();
                setToast({
                  tone: 'ok',
                  text: pick(
                    `已恢复 ${removedItems.length} 节待骑排课`,
                    `Restored ${removedItems.length} planned rides`
                  ),
                });
              },
            }
          : {}),
      });
    } catch (err: any) {
      setToast({
        tone: 'err',
        text: err?.message || pick('清空待骑排课失败', 'Failed to clear planned rides'),
      });
    } finally {
      setClearingPlanned(false);
    }
  };

  const handleUnapplyPlanFromCalendar = async () => {
    setUnapplyingPlan(true);
    try {
      const res = await apiClient.unapplyPlanFromCalendar();
      const icuRemovedCount = res.icuRemovedCount || 0;
      analytics.track('plan_unapply_calendar', { surface: 'calendar_banner', icuRemovedCount });
      onPlanUpdated(res.plan);
      setToast({
        tone: 'ok',
        text:
          icuRemovedCount > 0
            ? pick(
                `已从训练日历撤回「${res.plan.input.raceName}」（已同步清理 Intervals.icu 待练课表 ${icuRemovedCount} 节）`,
                `Removed "${res.plan.input.raceName}" from calendar (removed ${icuRemovedCount} planned workout${icuRemovedCount === 1 ? '' : 's'} from Intervals.icu)`
              )
            : pick(
                `已从训练日历撤回「${res.plan.input.raceName}」`,
                `Removed "${res.plan.input.raceName}" from calendar`
              ),
      });
      await loadCalendar();
      onStateRefresh();
    } catch (err: any) {
      setToast({
        tone: 'err',
        text: err?.message || pick('撤回失败', 'Failed to remove plan from calendar'),
      });
    } finally {
      setUnapplyingPlan(false);
    }
  };

  const monthRows = useMemo(() => {
    if (calMode !== 'month') return [];
    const allDates = listDates(rangeInfo.from, rangeInfo.to);
    const rows: Array<{ weekStart: string; dates: string[] }> = [];
    for (let i = 0; i < allDates.length; i += 7) {
      const slice = allDates.slice(i, i + 7);
      if (slice.length === 7) rows.push({ weekStart: slice[0], dates: slice });
    }
    return rows;
  }, [calMode, rangeInfo.from, rangeInfo.to]);

  const mobileActs = actsByDate.get(mobileDay) || [];
  const mobilePlans = plansByDate.get(mobileDay) || [];
  const mobileStrengths = strengthByDate.get(mobileDay) || [];
  const mobileNut = payload?.nutritionByDate?.[mobileDay];

  return (
    <div className="space-y-5">
      {/* Fixed-Geometry Toolbar — Row 1 keeps title & subtab switcher invariant; Row 2 separates calendar navigation & actions with zero overlap */}
      <section className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3 flex-wrap min-h-9">
          <div className="flex items-center justify-between sm:justify-start gap-3 sm:gap-4 w-full sm:w-auto shrink-0">
            <h1 className="font-editorial text-lg sm:text-2xl font-bold text-[#18181B] leading-none shrink-0">
              {pick('训练日历', 'Calendar')}
            </h1>

            <div
              role="tablist"
              aria-label={pick('日历、4 周提瓦与周期复盘切换', 'Switch between Calendar, 4-Wk Build / Plan, and Reviews')}
              className="segmented-track relative inline-grid grid-cols-3 p-[3px] rounded-[10px] h-10 sm:h-9 items-center text-[11.5px] sm:text-xs select-none shrink-0"
            >
              <span
                aria-hidden="true"
                style={{
                  transform:
                    subtab === 'studio'
                      ? 'translateX(100%)'
                      : subtab === 'review'
                        ? 'translateX(200%)'
                        : 'translateX(0)',
                }}
                className="pointer-events-none absolute top-[3px] bottom-[3px] left-[3px] w-[calc((100%-6px)/3)] rounded-[8px] bg-white shadow-[0_1px_2px_rgba(0,0,0,0.06)] transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
              />
              <button
                type="button"
                role="tab"
                aria-selected={subtab === 'calendar'}
                onClick={() => switchSubtab('calendar')}
                className={`relative z-10 h-full px-2.5 sm:px-3.5 rounded-[8px] font-medium transition-colors flex items-center justify-center whitespace-nowrap touch-manipulation focus:outline-none focus-visible:ring-2 focus-visible:ring-[#D94E1F] ${
                  subtab === 'calendar' ? 'text-[#18181B]' : 'text-[#71717A] hover:text-[#18181B]'
                }`}
              >
                {pick('周 / 月日历', 'Week / Month')}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={subtab === 'studio'}
                onClick={() => switchSubtab('studio')}
                className={`relative z-10 h-full px-2.5 sm:px-3.5 rounded-[8px] font-medium transition-colors flex items-center justify-center gap-1.5 whitespace-nowrap touch-manipulation focus:outline-none focus-visible:ring-2 focus-visible:ring-[#D94E1F] ${
                  subtab === 'studio' ? 'text-[#18181B]' : 'text-[#71717A] hover:text-[#18181B]'
                }`}
              >
                <span>{pick('4 周提瓦 / 备赛', '4-Wk Build / Plan')}</span>
                {activePlan && !activePlan.appliedToCalendar && (
                  <span
                    aria-label={pick('有待应用的训练方案', 'Draft plan ready to apply')}
                    title={pick(
                      '有待应用到训练日历的训练方案',
                      'A draft training plan is ready to apply to your calendar'
                    )}
                    className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] shrink-0"
                  />
                )}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={subtab === 'review'}
                onClick={() => switchSubtab('review')}
                className={`relative z-10 h-full px-2.5 sm:px-3.5 rounded-[8px] font-medium transition-colors flex items-center justify-center whitespace-nowrap touch-manipulation focus:outline-none focus-visible:ring-2 focus-visible:ring-[#D94E1F] ${
                  subtab === 'review' ? 'text-[#18181B]' : 'text-[#71717A] hover:text-[#18181B]'
                }`}
              >
                {pick('周期复盘', 'Reviews')}
              </button>
            </div>
          </div>

          {subtab === 'studio' && profile.membership === 'free' && (
            <div className="flex items-center gap-2 sm:h-9">
              <button
                type="button"
                onClick={() => onOpenPro('plan_header')}
                className="btn-surface h-9 px-3.5 rounded-[9px] text-xs font-medium shrink-0"
              >
                {pick('第 1 周免费', 'Week 1 Free')} ·{' '}
                <span className="text-[#D94E1F]">{pick('Pro 全周期', 'Pro Full Plan')}</span>
              </button>
            </div>
          )}
        </div>

        {subtab === 'calendar' && (
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 flex-wrap">
              <div className="inline-flex items-center gap-2.5 px-3 h-9 rounded-[9px] bg-white text-[13px] shrink-0">
                <button
                  type="button"
                  onClick={() => shiftRange(-1)}
                  aria-label={pick('上一周期', 'Previous period')}
                  className="text-[#A1A1AA] hover:text-[#18181B] px-0.5"
                >
                  ‹
                </button>
                <span className="font-medium text-[#18181B] num-tabular whitespace-nowrap">{rangeInfo.label}</span>
                <button
                  type="button"
                  onClick={() => shiftRange(1)}
                  aria-label={pick('下一周期', 'Next period')}
                  className="text-[#A1A1AA] hover:text-[#18181B] px-0.5"
                >
                  ›
                </button>
              </div>

              <button
                type="button"
                onClick={() => {
                  analytics.track('calendar_period_nav', { action: 'today', mode: calMode });
                  setAnchorDate(today);
                  setMobileDay(today);
                }}
                className="btn-surface h-9 px-3.5 rounded-[9px] text-xs font-medium whitespace-nowrap shrink-0"
              >
                {pick('今天', 'Today')}
              </button>

              <div className="segmented-track hidden md:inline-flex p-[3px] rounded-[9px] h-9 items-center text-xs gap-0.5 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    if (calMode !== 'week') analytics.track('calendar_mode_switch', { mode: 'week' });
                    setCalMode('week');
                  }}
                  className={`px-3 h-full rounded-[7px] transition-all flex items-center ${
                    calMode === 'week' ? 'segmented-btn-active' : 'text-[#71717A] hover:text-[#18181B]'
                  }`}
                >
                  {pick('周', 'Week')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (calMode !== 'month') analytics.track('calendar_mode_switch', { mode: 'month' });
                    setCalMode('month');
                  }}
                  className={`px-3 h-full rounded-[7px] transition-all flex items-center ${
                    calMode === 'month' ? 'segmented-btn-active' : 'text-[#71717A] hover:text-[#18181B]'
                  }`}
                >
                  {pick('月', 'Month')}
                </button>
              </div>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                disabled={importingIcu}
                onClick={handleImportIcuCalendar}
                title={
                  icuConnected
                    ? pick(
                        '从 Intervals.icu 拉取计划课表与目标赛事到训练日历',
                        'Pull planned workouts and target events from Intervals.icu'
                      )
                    : pick(
                        '连接 Intervals.icu 后可一键导入日历计划',
                        'Connect Intervals.icu to import your calendar plan'
                      )
                }
                className="btn-surface h-9 px-3.5 rounded-[9px] text-xs font-medium whitespace-nowrap disabled:opacity-50"
              >
                {importingIcu
                  ? pick('同步 ICU 中…', 'Syncing ICU…')
                  : icuConnected
                    ? pick('导入 ICU 日历', 'Import ICU Calendar')
                    : pick('连接并导入 ICU', 'Connect & Import ICU')}
              </button>

              {futurePlannedCount >= 2 && (
                <button
                  type="button"
                  disabled={clearingPlanned}
                  onClick={() => {
                    setClearPlannedSyncIcu(true);
                    setConfirmClearPlannedOpen(true);
                  }}
                  className="btn-surface h-9 px-3 rounded-[9px] text-xs font-medium text-[#71717A] hover:text-[#D94E1F] whitespace-nowrap disabled:opacity-50"
                >
                  {pick('清空待骑', 'Clear Planned')}
                </button>
              )}

              <button
                type="button"
                onClick={() => openStrengthDialog(mobileDay || today, 'toolbar')}
                className="btn-surface h-9 px-3.5 rounded-[9px] text-xs font-medium whitespace-nowrap"
              >
                {pick('+ 记力量', '+ Strength')}
              </button>

              <button
                type="button"
                onClick={() => openScheduleDialog(mobileDay || today, 'toolbar')}
                className="btn-primary h-9 px-4 rounded-[9px] text-xs font-medium whitespace-nowrap"
              >
                {pick('+ 排入课表', '+ Schedule')}
              </button>
            </div>
          </div>
        )}
      </section>

      <div>
        {(visitedStudio || subtab === 'studio') && (
          <div
            className={subtab === 'studio' ? 'spa-view-active' : 'spa-view-inactive'}
            aria-hidden={subtab !== 'studio' || undefined}
            inert={subtab !== 'studio'}
          >
            <Suspense fallback={<div className="min-h-[280px] rounded-[20px] bg-white p-6" />}>
              <RacePlanView
                embedded
                profile={profile}
                activePlan={activePlan}
                icuConnected={icuConnected}
                coachPreset={coachPreset}
                onPlanUpdated={(plan) => {
                  onPlanUpdated(plan);
                  onStateRefresh();
                }}
                onGoCalendar={(appliedToastText) => {
                  switchSubtab('calendar');
                  if (appliedToastText) {
                    setToast({ tone: 'ok', text: appliedToastText });
                  }
                  void loadCalendar();
                  onStateRefresh();
                }}
                onEditWorkoutInCustomForm={onEditWorkoutInCustomForm}
                onSelectWorkout={onSelectWorkout}
                onOpenPro={onOpenPro}
                onGoConnect={onGoConnect}
              />
            </Suspense>
          </div>
        )}

        {(visitedReview || subtab === 'review') && (
          <div
            className={subtab === 'review' ? 'spa-view-active' : 'spa-view-inactive'}
            aria-hidden={subtab !== 'review' || undefined}
            inert={subtab !== 'review'}
          >
            <Suspense fallback={<div className="min-h-[240px] rounded-[20px] bg-white p-6" />}>
              <PeriodicReviewPanel
                profile={profile}
                isActive={subtab === 'review'}
                initialPeriod={reviewRequest?.period || 'weekly'}
                initialWeekKey={reviewRequest?.weekKey}
                initialDate={reviewRequest?.date}
                initialMonthKey={reviewRequest?.monthKey}
                initialYear={reviewRequest?.year}
                requestNonce={reviewRequest?.nonce || 0}
                refreshKey={activitiesVersion + calendarVersion}
                dismissedWeeklyReportWeeks={dismissedWeeklyReportWeeks}
                onDismissedWeeksUpdated={onDismissedWeeksUpdated}
                dismissedDailyReportSigs={dismissedDailyReportSigs}
                onDismissedDailySigsUpdated={onDismissedDailySigsUpdated}
                onSelectActivityId={(activityId) => {
                  const act =
                    allActivities.find((a) => a.id === activityId) ||
                    actsById.get(activityId);
                  if (act) onSelectActivity(act);
                }}
                onOpenCalendarWeek={(weekStart) => {
                  setAnchorDate(weekStart);
                  setMobileDay(weekStart);
                  setCalMode('week');
                  switchSubtab('calendar');
                }}
                onStart4WkBlock={(limiter) => {
                  if (onStartLimiterBlock) {
                    onStartLimiterBlock(limiter);
                  } else {
                    switchSubtab('studio');
                  }
                }}
                onEmailBound={onStateRefresh}
              />
            </Suspense>
          </div>
        )}

        <div
          className={subtab === 'calendar' ? 'spa-view-active space-y-5' : 'spa-view-inactive'}
          aria-hidden={subtab !== 'calendar' || undefined}
          inert={subtab !== 'calendar'}
        >
          {toast && (
            <div
              role="status"
              aria-live="polite"
              className={`sticky top-3 sm:top-16 z-30 px-4 py-3 rounded-[14px] text-xs flex items-center justify-between gap-3 shadow-[0_8px_24px_rgba(24,24,27,0.08)] ring-1 ring-black/[0.06] ${
                toast.tone === 'ok'
                  ? 'bg-white text-[#18181B]'
                  : 'bg-[#FEF2F0] text-[#B42318]'
              }`}
            >
              <span className="min-w-0 leading-relaxed">{toast.text}</span>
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
                          tone: 'err',
                          text: err?.message || pick('撤销失败，请重试', 'Failed to undo. Please retry.'),
                        });
                      } finally {
                        setUndoingToast(false);
                      }
                    }}
                    className="px-2.5 py-1 rounded-lg bg-[#F4F4F0] hover:bg-[#EAEAE4] text-[#18181B] font-semibold transition-colors disabled:opacity-50"
                  >
                    {undoingToast ? pick('撤销中…', 'Undoing…') : toast.undoLabel || pick('撤销', 'Undo')}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setToast(null)}
                  className="text-[#A1A1AA] hover:text-[#18181B] px-1 shrink-0"
                  aria-label={pick('关闭提示', 'Dismiss notice')}
                >
                  ✕
                </button>
              </div>
            </div>
          )}

          {/* Active Check-In Progress Card, Draft Plan Strip, or Empty 4-Wk Build Entry */}
          {activePlan?.appliedToCalendar === true ? (
            <BlockCheckinStrip
              profile={profile}
              activePlan={activePlan}
              activities={allActivities.length > 0 ? allActivities : payload?.activities || []}
              todayYmd={today}
              surface="calendar"
              onActivityUpdated={(updated) => {
                onActivityUpdated?.(updated);
                void loadCalendar();
              }}
              onSelectActivity={onSelectActivity}
              onOpenCalendar={(focusDate) => {
                if (focusDate) {
                  setAnchorDate(focusDate);
                  setMobileDay(focusDate);
                }
              }}
              onOpenPlan={() => switchSubtab('studio')}
              onUnapplyPlan={handleUnapplyPlanFromCalendar}
              unapplyingPlan={unapplyingPlan}
              onOpenPro={(trigger) => onOpenPro(trigger)}
            />
          ) : activePlan ? (
            <div className="bg-white rounded-[14px] px-4 sm:px-5 py-3 flex flex-wrap items-center justify-between gap-2.5 text-xs">
              <div className="flex items-center gap-2 min-w-0 flex-wrap">
                <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] shrink-0" />
                <span className="text-[#52525B]">
                  {isEn ? (
                    <>
                      Draft plan ready:{' '}
                      <strong className="text-[#18181B] font-semibold">
                        &ldquo;{activePlan.input.raceName}&rdquo;
                      </strong>
                    </>
                  ) : (
                    <>
                      待应用方案：
                      <strong className="text-[#18181B] font-semibold">
                        {activePlan.input.raceName}
                      </strong>
                    </>
                  )}
                </span>
              </div>
              <button
                type="button"
                onClick={() => switchSubtab('studio')}
                className="font-semibold text-[#D94E1F] hover:underline shrink-0"
              >
                {pick('去预览并应用 →', 'Review & Apply →')}
              </button>
            </div>
          ) : (
            <div className="bg-white rounded-[14px] px-4 sm:px-5 py-3 flex flex-wrap items-center justify-between gap-2.5 text-xs">
              <div className="flex items-center gap-2 min-w-0 flex-wrap num-tabular">
                <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] shrink-0" />
                <span className="font-semibold text-[#18181B]">
                  {pick('4 周短板提瓦周期', '4-Wk Limiter Build')}
                </span>
                <span className="text-[#71717A]">
                  FTP {profile.ftp}W · {pick('Day 28 复测', 'Day 28 retest')}
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  analytics.track('block_plan_entry_click', {
                    surface: 'calendar_empty',
                    ftp: profile.ftp,
                  });
                  if (onRequestAutoBuild4Wk) {
                    onRequestAutoBuild4Wk();
                  } else {
                    switchSubtab('studio');
                  }
                }}
                className="btn-primary h-8.5 px-3.5 rounded-[9px] text-xs font-semibold shrink-0 touch-manipulation"
              >
                {pick('一键排 4 周提瓦课表 →', 'Auto-Build 4-Wk Plan →')}
              </button>
            </div>
          )}

          {/* Whisper-quiet borderless white alert strip (only when plan is actively applied to calendar) */}
          {activePlan?.appliedToCalendar === true && activePlan?.dynamicAdjustmentAlert ? (
            <div className="bg-white rounded-[14px] px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-[13px]">
              <div className="flex items-start sm:items-center gap-2.5">
                <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] mt-1.5 sm:mt-0 shrink-0" />
                <span className="text-[#52525B] leading-relaxed">
                  <strong className="text-[#18181B] font-semibold">
                    {pick('动态调课建议：', 'Adaptive Adjustment: ')}
                  </strong>
                  {isEn && /[\u4e00-\u9fa5]/.test(activePlan.dynamicAdjustmentAlert.suggestedAction)
                    ? `High recent load detected. Consider swapping the quality session on ${activePlan.dynamicAdjustmentAlert.targetReplaceDate} to an easy recovery ride.`
                    : activePlan.dynamicAdjustmentAlert.suggestedAction}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={applyingDynamic}
                  onClick={handleDismissDynamicAdjustment}
                  className="h-8.5 px-2.5 rounded-[9px] text-xs font-medium text-[#71717A] hover:text-[#18181B] hover:bg-[#F5F5F2] transition-colors disabled:opacity-50"
                >
                  {pick('保留原课', 'Keep Original')}
                </button>
                <button
                  type="button"
                  disabled={applyingDynamic}
                  onClick={handleApplyDynamicAdjustment}
                  className="btn-surface h-8.5 px-3.5 rounded-[9px] text-xs font-medium shrink-0 disabled:opacity-50"
                >
                  {applyingDynamic ? pick('应用中…', 'Applying…') : pick('一键替换', 'Swap to Recovery')}
                </button>
              </div>
            </div>
          ) : undoableReplacementTarget ? (
            <div className="bg-white rounded-[14px] px-5 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2 min-w-0">
                <span className="w-1.5 h-1.5 rounded-full bg-[#15803D] shrink-0" />
                <span className="text-[#52525B] truncate num-tabular">
                  {pick(
                    `已调课 ${undoableReplacementTarget.targetDate.slice(5)}：${undoableReplacementTarget.replacedTitle}`,
                    `Adjusted ${undoableReplacementTarget.targetDate.slice(5)}: ${undoableReplacementTarget.replacedTitle}`
                  )}
                </span>
              </div>
              <button
                type="button"
                disabled={applyingDynamic}
                onClick={handleUndoDynamicReplacement}
                className="btn-surface h-8 px-3 rounded-[9px] text-xs font-medium text-[#18181B] hover:text-[#D94E1F] shrink-0 disabled:opacity-50"
              >
                {applyingDynamic ? pick('恢复中…', 'Restoring…') : pick('恢复原课表', 'Restore Original')}
              </button>
            </div>
          ) : null}

          {loading && !payload ? (
            <div className="skeleton-surface bg-white rounded-[20px] p-5 sm:p-6 space-y-4" aria-busy="true" inert aria-hidden="true">
              <div className="grid grid-cols-7 gap-2">
                {Array.from({ length: 7 }, (_, idx) => (
                  <div key={idx} className="skeleton-block h-20 sm:h-28 rounded-2xl" />
                ))}
              </div>
              <div className="hidden md:grid grid-cols-7 gap-2">
                {Array.from({ length: 7 }, (_, idx) => (
                  <div key={idx} className="skeleton-block h-28 rounded-2xl" />
                ))}
              </div>
            </div>
          ) : (
            <>
              {/* ── MOBILE (< md): Clean Borderless 7-Day Strip + Single Day View ── */}
              <div className="md:hidden space-y-4">
                {activeWeekSummary && (
                  <div className="bg-white rounded-2xl p-4 grid grid-cols-2 gap-3 num-tabular">
                    <div>
                      <div className="text-[11px] text-[#A1A1AA]">{pick('周时长', 'Weekly Time')}</div>
                      <div className="text-base font-bold text-[#18181B] mt-0.5">
                        {(activeWeekSummary.actualSec / 3600).toFixed(1)}h
                        <span className="text-xs font-normal text-[#A1A1AA] ml-1">
                          / {(activeWeekSummary.plannedSec / 3600).toFixed(1)}h
                        </span>
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#A1A1AA]">{pick('周负荷 TSS', 'Weekly TSS')}</div>
                      <div className="text-base font-bold text-[#18181B] mt-0.5">
                        {activeWeekSummary.actualTss}
                        <span className="text-xs font-normal text-[#A1A1AA] ml-1">
                          / {activeWeekSummary.plannedTss}
                        </span>
                      </div>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-7 gap-1 bg-white rounded-2xl p-2">
                  {weekDates.map((ymd, idx) => {
                    const active = ymd === mobileDay;
                    const hasAct = (actsByDate.get(ymd) || []).length > 0;
                    const hasStr = (strengthByDate.get(ymd) || []).length > 0;
                    const hasPlan = (plansByDate.get(ymd) || []).some(
                      (p) => p.status !== 'completed' && p.status !== 'skipped'
                    );
                    return (
                      <button
                        key={ymd}
                        type="button"
                        onClick={() => {
                          analytics.track('calendar_mobile_day_select', { date: ymd });
                          setMobileDay(ymd);
                        }}
                        className={`py-2 rounded-xl flex flex-col items-center gap-0.5 transition-colors ${
                          active ? 'bg-[#F2F2EE] text-[#18181B]' : 'text-[#71717A]'
                        }`}
                      >
                        <span className={`text-[10px] ${ymd === today ? 'text-[#D94E1F] font-semibold' : 'text-[#A1A1AA]'}`}>
                          {isEn ? weekdays[idx] : weekdays[idx].replace('周', '')}
                        </span>
                        <span className={`text-xs font-bold num-tabular ${ymd === today ? 'text-[#D94E1F]' : ''}`}>
                          {ymd.slice(8)}
                        </span>
                        <span className="flex items-center gap-0.5 h-1.5">
                          {hasAct && <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E]" />}
                          {hasStr && <span className="w-1.5 h-1.5 rounded-full bg-[#52525B]" />}
                          {hasPlan && <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F]" />}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {mobileActs.map((act) => (
                  <button
                    key={act.id}
                    type="button"
                    onClick={() => onSelectActivity(act)}
                    className="w-full text-left bg-white rounded-2xl p-4 space-y-2.5"
                  >
                    <div className="flex items-center justify-between text-xs">
                      <span className="inline-flex items-center gap-1.5 text-[#18181B] font-semibold">
                        <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E]" />
                        {pick('已实骑', 'Completed')}
                      </span>
                      <span className="text-[11px] text-[#A1A1AA]">{getOriginLabel(act.originProvider, isEn)}</span>
                    </div>
                    <div className="font-semibold text-sm text-[#18181B]">{act.name}</div>
                    <div className="text-xs text-[#71717A] num-tabular">
                      {formatDuration(act.movingSec, locale)} · {Math.round(act.npWatts)}W NP · {Math.round(act.tss)} TSS · {Math.round(act.workKj)} kJ
                    </div>
                  </button>
                ))}

                {mobilePlans.map((entry) => {
                  const matchedAct = entry.completedActivityId
                    ? actsById.get(entry.completedActivityId) || null
                    : null;
                  if (entry.status === 'completed') {
                    const doneText = matchedAct
                      ? `${pick('✓ 已完成', '✓ Completed')} · ${formatDuration(matchedAct.movingSec || 0, locale)}${
                          matchedAct.tss > 0 ? ` · ${Math.round(matchedAct.tss)} TSS` : ''
                        }`
                      : `${pick('✓ 已完成', '✓ Completed')} · ${formatDuration(entry.durationSec, locale)} · ~${entry.estimatedTss} TSS`;
                    return (
                      <div key={entry.id} className="bg-white rounded-2xl p-4 flex items-center justify-between gap-2">
                        <div className="min-w-0 space-y-1">
                          {matchedAct ? (
                            <button
                              type="button"
                              onClick={() => onSelectActivity(matchedAct)}
                              className="inline-flex items-center rounded-md bg-[#EEFDF3] hover:bg-[#DCFCE7] px-2 py-0.5 text-[11px] font-medium text-[#15803D] num-tabular"
                            >
                              {doneText}
                            </button>
                          ) : (
                            <span className="inline-flex items-center rounded-md bg-[#EEFDF3] px-2 py-0.5 text-[11px] font-medium text-[#15803D] num-tabular">
                              {doneText}
                            </span>
                          )}
                          <div className="text-sm font-medium text-[#18181B] truncate">{entry.title}</div>
                        </div>
                      </div>
                    );
                  }
                  return (
                  <div key={entry.id} className="bg-white rounded-2xl p-4 space-y-3">
                    <div className="flex items-center justify-between gap-2 text-xs text-[#A1A1AA]">
                      <span>{formatCalendarSourceLabel(entry, isEn)}</span>
                      <span className="num-tabular">{formatDuration(entry.durationSec, locale)} · ~{entry.estimatedTss} TSS</span>
                    </div>

                    {entry.lockedForFree ? (
                      <div className="space-y-2.5">
                        <h3 className="text-sm font-semibold text-[#71717A]">{entry.title}</h3>
                        <button
                          type="button"
                          onClick={() => onOpenPro('calendar_mobile_plan_lock')}
                          className="btn-primary w-full py-2.5 rounded-xl text-xs font-medium"
                        >
                          {pick(
                            `升级 Pro 解锁备赛第 ${entry.weekIndex} 周`,
                            `Upgrade to Pro to unlock Week ${entry.weekIndex}`
                          )}
                        </button>
                      </div>
                    ) : (
                      <>
                        <div>
                          <button
                            type="button"
                            onClick={() => entry.workout && onSelectWorkout(entry.workout, entry.date)}
                            className="text-left text-base font-semibold text-[#18181B]"
                          >
                            {entry.title}
                          </button>
                          {entry.workout && (
                            <div className="text-xs text-[#71717A] mt-0.5 num-tabular">
                              {pick('目标 NP', 'Target NP')} {Math.round(entry.workout.normalized_power_pct * 100)}% (
                              {Math.round(entry.workout.normalized_power_pct * profile.ftp)}W)
                            </div>
                          )}
                        </div>

                        {entry.workout && (
                          <button
                            type="button"
                            onClick={() => onSelectWorkout(entry.workout!, entry.date)}
                            className="block w-full"
                          >
                            <WorkoutBarChart workout={entry.workout} compact height={64} ftp={profile.ftp} />
                          </button>
                        )}

                        {entry.workout && (() => {
                          const mFueling = calculateOnBikeFueling({
                            workout: entry.workout,
                            ftp: profile.ftp,
                            weightKg: profile.weightKg,
                            gelSpec,
                            locale,
                          });
                          return mFueling.showOnCard ? (
                            <div className="inline-flex items-center gap-1.5 rounded-lg bg-[#F7F7F5] px-2.5 py-1 text-[11.5px] font-medium text-[#52525B] num-tabular">
                              <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] shrink-0" />
                              <span>{mFueling.cardLabel}</span>
                            </div>
                          ) : null;
                        })()}

                        {entry.workout && (
                          <div className="flex items-center gap-2 pt-1">
                            <button
                              type="button"
                              onClick={() => onSelectWorkout(entry.workout!, entry.date)}
                              className="btn-surface flex-1 py-2 rounded-xl text-xs font-medium"
                            >
                              {pick('查看 / 导出', 'View / Export')}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleCopyCheat(entry)}
                              className="px-3 py-2 rounded-xl text-xs text-[#71717A]"
                            >
                              {pick('复制速记', 'Copy Steps')}
                            </button>
                          </div>
                        )}

                        {(entry.origin === 'scheduled' ||
                          (entry.origin === 'race_plan' && !entry.lockedForFree)) && (
                          <div className="flex items-center justify-end gap-4 text-xs pt-2 border-t border-[#F2F2EE] text-[#71717A]">
                            {entry.origin === 'scheduled' && (
                              <button type="button" onClick={() => handleMoveEntry(entry, addDays(entry.date, 1))}>
                                {pick('顺延明天', 'Move to Tomorrow')}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => handleDeleteEntry(entry)}
                              className="text-[#D94E1F]"
                            >
                              {pick('移出日历', 'Remove')}
                            </button>
                          </div>
                        )}
                        {entry.canUndoReplacement && (
                          <button
                            type="button"
                            disabled={applyingDynamic}
                            onClick={handleUndoDynamicReplacement}
                            className="text-xs font-medium text-[#D94E1F] hover:underline disabled:opacity-50"
                          >
                            {applyingDynamic ? pick('恢复中…', 'Restoring…') : pick('恢复原课表', 'Restore Original')}
                          </button>
                        )}
                      </>
                    )}
                  </div>
                  );
                })}

                {mobileStrengths.map((str) => (
                  <div
                    key={str.id}
                    className="bg-white rounded-2xl p-4 flex items-center justify-between gap-3"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#52525B]">
                        <span className="w-1.5 h-1.5 rounded-full bg-[#52525B]" />
                        <span>{pick('力量训练', 'Strength')}</span>
                        <span className="text-[#A1A1AA] font-normal num-tabular">· {str.durationMin}m</span>
                      </div>
                      <div className="text-sm font-semibold text-[#18181B] truncate">{str.name}</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDeleteStrength(str)}
                      className="text-xs text-[#A1A1AA] hover:text-[#B42318] shrink-0"
                    >
                      {pick('删除', 'Remove')}
                    </button>
                  </div>
                ))}

                {mobileActs.length === 0 && mobilePlans.length === 0 && mobileStrengths.length === 0 && (
                  <div className="bg-white rounded-2xl p-6 text-center space-y-2.5">
                    <div className="text-sm font-medium text-[#18181B] num-tabular">
                      {mobileDay} · {pick('休息日', 'Rest Day')}
                    </div>
                    <div className="flex items-center justify-center gap-2">
                      <button
                        type="button"
                        onClick={() => openScheduleDialog(mobileDay, 'mobile_rest')}
                        className="btn-surface px-4 py-2 rounded-xl text-xs font-medium"
                      >
                        {pick('+ 排入课表', '+ Schedule Workout')}
                      </button>
                      <button
                        type="button"
                        onClick={() => openStrengthDialog(mobileDay, 'mobile_rest')}
                        className="btn-surface px-4 py-2 rounded-xl text-xs font-medium"
                      >
                        {pick('+ 记力量', '+ Strength')}
                      </button>
                    </div>
                  </div>
                )}

                {mobileNut && (
                  <button
                    type="button"
                    title={formatWorkSourceLabel(mobileNut.workSource, isEn)}
                    onClick={() => {
                      analytics.track('calendar_nutrition_day_click', { date: mobileDay, surface: 'mobile' });
                      onOpenNutritionDate(mobileDay);
                    }}
                    className="w-full text-left bg-white rounded-2xl p-4 flex items-center justify-between gap-2 text-xs"
                  >
                    <div>
                      <div className="font-semibold text-[#18181B] num-tabular">
                        {pick('营养目标', 'Nutrition Target')} · {mobileNut.kcal} kcal
                      </div>
                      <div className="text-[#71717A] mt-0.5 num-tabular">
                        {pick('碳水', 'Carbs')} {mobileNut.carbLowG}–{mobileNut.carbHighG}g
                      </div>
                    </div>
                    <span className="text-[#71717A] shrink-0">{pick('去记餐 →', 'Log meal →')}</span>
                  </button>
                )}
              </div>

              {/* ── DESKTOP (md+): Unified Architectural Pure-White Calendar Sheet ── */}
              <section className="hidden md:block bg-white rounded-[20px] overflow-hidden">
                {/* Telemetry Strip integrated at top of sheet */}
                {activeWeekSummary && (
                  <div className="px-7 py-5.5 border-b border-[#EFEFED] flex flex-col lg:flex-row lg:items-center justify-between gap-6">
                    <div className="flex items-center gap-10 lg:gap-14 flex-wrap">
                      <div>
                        <div className="text-[11px] text-[#A1A1AA]">{pick('周时长', 'Weekly Time')}</div>
                        <div className="text-xl font-bold text-[#18181B] num-tabular mt-1">
                          {(activeWeekSummary.actualSec / 3600).toFixed(1)}h
                          <span className="text-[13px] font-normal text-[#A1A1AA] ml-1">
                            / {(activeWeekSummary.plannedSec / 3600).toFixed(1)}h
                          </span>
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-[#A1A1AA]">{pick('周负荷 TSS', 'Weekly TSS')}</div>
                        <div className="text-xl font-bold text-[#18181B] num-tabular mt-1">
                          {activeWeekSummary.actualTss}
                          <span className="text-[13px] font-normal text-[#A1A1AA] ml-1">
                            / {activeWeekSummary.plannedTss}
                          </span>
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-[#A1A1AA]">{pick('累计做功 kJ', 'Total Work (kJ)')}</div>
                        <div className="text-xl font-bold text-[#18181B] num-tabular mt-1">
                          {activeWeekSummary.actualKj.toLocaleString()}
                          <span className="text-[13px] font-normal text-[#A1A1AA] ml-1">
                            / {activeWeekSummary.plannedKj.toLocaleString()}
                          </span>
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-[#A1A1AA]">{pick('完成度', 'Compliance')}</div>
                        <div className="text-xl font-bold text-[#18181B] num-tabular mt-1">
                          {activeWeekSummary.completedPlanCount}
                          <span className="text-[13px] font-normal text-[#A1A1AA] ml-1">
                            / {activeWeekSummary.totalPlanCount > 0
                              ? pick(`${activeWeekSummary.totalPlanCount} 课`, `${activeWeekSummary.totalPlanCount} sessions`)
                              : pick('自由周', 'open wk')}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="w-full lg:w-64 shrink-0 space-y-2">
                      <div className="flex items-center justify-between text-[11px] text-[#71717A]">
                        <span>{pick('刺激构成', 'Strain Split')}</span>
                        {payload?.planName && (
                          <span className="text-[#18181B] font-medium truncate max-w-[130px]">{payload.planName}</span>
                        )}
                      </div>
                      <div className="h-1.5 rounded-full bg-[#F1F1ED] overflow-hidden flex gap-0.5">
                        <div
                          className="h-full transition-all"
                          style={{ width: `${activeWeekSummary.strainSplit.lowPct}%`, backgroundColor: ZONE_COLORS.Z2 }}
                        />
                        <div
                          className="h-full transition-all"
                          style={{ width: `${activeWeekSummary.strainSplit.thresholdPct}%`, backgroundColor: ZONE_COLORS.Z4 }}
                        />
                        <div
                          className="h-full transition-all"
                          style={{ width: `${activeWeekSummary.strainSplit.highPct}%`, backgroundColor: ZONE_COLORS.Z5 }}
                        />
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-[#71717A] num-tabular">
                        <span className="inline-flex items-center gap-1">
                          <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: ZONE_COLORS.Z2 }} />
                          {pick('耐力', 'Base')} {activeWeekSummary.strainSplit.lowPct}%
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: ZONE_COLORS.Z4 }} />
                          {pick('阈值', 'Threshold')} {activeWeekSummary.strainSplit.thresholdPct}%
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: ZONE_COLORS.Z5 }} />
                          {pick('高强', 'High')} {activeWeekSummary.strainSplit.highPct}%
                        </span>
                      </div>
                    </div>
                  </div>
                )}

                {calMode === 'week' ? (
                  <DndContext sensors={sensors} onDragEnd={handleDragEnd}>
                    <div className="grid md:grid-cols-2 xl:grid-cols-7">
                      {weekDates.map((ymd, idx) => {
                        const isToday = ymd === today;
                        const dayActs = actsByDate.get(ymd) || [];
                        const dayPlans = plansByDate.get(ymd) || [];
                        const nut = payload?.nutritionByDate?.[ymd];

                        return (
                          <DroppableDayColumn key={ymd} ymd={ymd} weekdayLabel={weekdays[idx]} isToday={isToday}>
                            <div>
                              {/* Clean Day Header */}
                              <div className="flex items-baseline justify-between mb-5">
                                <div className="flex items-baseline gap-1.5">
                                  <span
                                    className={`text-xs font-medium ${
                                      isToday ? 'text-[#D94E1F] font-semibold' : 'text-[#8A8A93]'
                                    }`}
                                  >
                                    {weekdays[idx]}
                                    {isToday ? pick(' · 今日', ' · Today') : ''}
                                  </span>
                                  <span
                                    className={`text-[15px] font-semibold num-tabular ${
                                      isToday ? 'text-[#D94E1F]' : 'text-[#18181B]'
                                    }`}
                                  >
                                    {ymd.slice(8)}
                                  </span>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => openScheduleDialog(ymd, 'week_col_plus')}
                                  title={pick(`向 ${ymd} 排入课表`, `Schedule workout on ${ymd}`)}
                                  aria-label={pick(`向 ${ymd} 排入课表`, `Schedule workout on ${ymd}`)}
                                  className="text-[#D4D4D8] hover:text-[#18181B] text-base leading-none px-1 transition-colors"
                                >
                                  +
                                </button>
                              </div>

                              {/* Completed Rides — pure calm typography + 6px sage dot */}
                              <div className="space-y-4">
                                {dayActs.map((act) => (
                                  <button
                                    key={act.id}
                                    type="button"
                                    onClick={() => onSelectActivity(act)}
                                    className="w-full text-left space-y-2 group"
                                  >
                                    <div className="flex items-center justify-between text-[11px]">
                                      <span className="inline-flex items-center gap-1.5 font-semibold text-[#18181B]">
                                        <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E]" />
                                        {pick('已实骑', 'Completed')}
                                      </span>
                                      <span className="text-[#A1A1AA] num-tabular">{Math.round(act.tss)} TSS</span>
                                    </div>
                                    <div className="text-[13.5px] font-semibold text-[#18181B] group-hover:text-[#D94E1F] leading-[1.45] line-clamp-2 transition-colors">
                                      {act.name}
                                    </div>
                                    <div className="text-xs text-[#71717A] num-tabular leading-relaxed">
                                      {formatDuration(act.movingSec, locale)} · {Math.round(act.npWatts)}W NP · {Math.round(act.workKj)} kJ
                                    </div>
                                    <div className="text-[11px] text-[#A1A1AA]">
                                      {getOriginLabel(act.originProvider, isEn)}
                                    </div>
                                  </button>
                                ))}

                                {dayPlans.map((entry) => (
                                  <DraggablePlannedCard
                                    key={entry.id}
                                    entry={entry}
                                    ftp={profile.ftp}
                                    weightKg={profile.weightKg}
                                    gelSpec={gelSpec}
                                    matchedActivity={
                                      entry.completedActivityId
                                        ? actsById.get(entry.completedActivityId) || null
                                        : null
                                    }
                                    undoingReplacement={applyingDynamic}
                                    onOpenDetail={(w, d) => onSelectWorkout(w, d)}
                                    onOpenActivity={onSelectActivity}
                                    onUndoReplacement={handleUndoDynamicReplacement}
                                    onCopyCheat={handleCopyCheat}
                                    onMoveDate={handleMoveEntry}
                                    onDelete={handleDeleteEntry}
                                    onOpenPro={onOpenPro}
                                  />
                                ))}

                                {(strengthByDate.get(ymd) || []).map((str) => (
                                  <div
                                    key={str.id}
                                    className="rounded-xl bg-[#F7F7F5] px-2.5 py-2 space-y-1 group"
                                  >
                                    <div className="flex items-center justify-between gap-1 text-[10.5px]">
                                      <span className="inline-flex items-center gap-1.5 font-semibold text-[#52525B]">
                                        <span className="w-1.5 h-1.5 rounded-full bg-[#52525B]" />
                                        {pick('力量', 'Strength')}
                                      </span>
                                      <div className="flex items-center gap-1.5">
                                        <span className="text-[#A1A1AA] num-tabular">{str.durationMin}m</span>
                                        <button
                                          type="button"
                                          onClick={() => handleDeleteStrength(str)}
                                          title={pick('删除力量记录', 'Remove strength log')}
                                          aria-label={pick('删除力量记录', 'Remove strength log')}
                                          className="text-[#A1A1AA] hover:text-[#B42318] opacity-60 group-hover:opacity-100 leading-none"
                                        >
                                          ×
                                        </button>
                                      </div>
                                    </div>
                                    <div className="text-[12px] font-medium text-[#18181B] leading-snug line-clamp-2">
                                      {str.name}
                                    </div>
                                  </div>
                                ))}

                                {dayActs.length === 0 && dayPlans.length === 0 && (strengthByDate.get(ymd) || []).length === 0 && (
                                  <div className="py-10 text-center space-y-2">
                                    <div className="text-xs text-[#D4D4D8]">{pick('休息日', 'Rest Day')}</div>
                                    <div className="flex flex-col items-center gap-1.5">
                                      <button
                                        type="button"
                                        onClick={() => openScheduleDialog(ymd, 'week_rest')}
                                        className="text-[11px] text-[#A1A1AA] hover:text-[#18181B] transition-colors"
                                      >
                                        {pick('+ 排入课表', '+ Schedule')}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => openStrengthDialog(ymd, 'week_rest')}
                                        className="text-[11px] text-[#A1A1AA] hover:text-[#18181B] transition-colors"
                                      >
                                        {pick('+ 记力量', '+ Strength')}
                                      </button>
                                    </div>
                                  </div>
                                )}
                              </div>
                            </div>

                            {nut && (
                              <button
                                type="button"
                                title={formatWorkSourceLabel(nut.workSource, isEn)}
                                onClick={() => {
                                  analytics.track('calendar_nutrition_day_click', { date: ymd, surface: 'desktop' });
                                  onOpenNutritionDate(ymd);
                                }}
                                className="mt-6 pt-3 border-t border-[#F5F5F2] text-left hover:opacity-75 transition-opacity space-y-0.5 text-[11px] text-[#A1A1AA] num-tabular"
                              >
                                <div>
                                  {pick('营养目标', 'Target')}{' '}
                                  <strong className="text-[#52525B] font-semibold">
                                    {nut.kcal.toLocaleString()} kcal
                                  </strong>
                                </div>
                                <div className="truncate">
                                  {pick('碳水', 'Carbs')} {nut.carbLowG}–{nut.carbHighG}g
                                </div>
                              </button>
                            )}
                          </DroppableDayColumn>
                        );
                      })}
                    </div>
                  </DndContext>
                ) : (
                  <div className="overflow-x-auto">
                    <div className="min-w-[780px]">
                      <div className="grid grid-cols-8 border-b border-[#EFEFED] text-xs font-medium text-[#8A8A93]">
                        {weekdays.map((w) => (
                          <div key={w} className="px-4 py-2.5">
                            {w}
                          </div>
                        ))}
                        <div className="px-4 py-2.5 text-[#18181B] bg-[#FAFAFA]">
                          {pick('周汇总', 'Weekly')}
                        </div>
                      </div>

                      <div className="grid grid-cols-8 divide-x divide-y divide-[#F2F2EE]">
                        {monthRows.map((row) => {
                          const wkSum = payload?.weekSummaries?.find((w) => w.weekStart === row.weekStart);
                          const compPct =
                            wkSum && wkSum.plannedTss > 0
                              ? Math.min(100, Math.round((wkSum.actualTss / wkSum.plannedTss) * 100))
                              : wkSum && wkSum.actualTss > 0
                                ? 100
                                : 0;
                          const isCurWeek = row.dates.includes(today);

                          return (
                            <div key={row.weekStart} className="contents">
                              {row.dates.map((ymd) => {
                                const isToday = ymd === today;
                                const inMonth = Number(ymd.slice(5, 7)) === rangeInfo.monthNum;
                                const dayActs = actsByDate.get(ymd) || [];
                                const dayPlans = plansByDate.get(ymd) || [];

                                return (
                                  <div
                                    key={ymd}
                                    className={`min-h-[108px] p-3 space-y-2 ${
                                      isToday ? 'bg-[#FCFCFA]' : inMonth ? 'bg-white' : 'bg-[#FAFAFA]/70'
                                    }`}
                                  >
                                    <div className="flex items-center justify-between text-xs num-tabular">
                                      <span
                                        className={
                                          isToday
                                            ? 'text-[#D94E1F] font-bold'
                                            : inMonth
                                              ? 'text-[#18181B] font-medium'
                                              : 'text-[#D4D4D8]'
                                        }
                                      >
                                        {ymd.endsWith('-01') ? ymd.slice(5).replace('-', '/') : Number(ymd.slice(8))}
                                      </span>
                                      <button
                                        type="button"
                                        onClick={() => openScheduleDialog(ymd, 'month_cell_plus')}
                                        aria-label={pick(`排入 ${ymd}`, `Schedule on ${ymd}`)}
                                        className="text-[#D4D4D8] hover:text-[#18181B] text-sm leading-none"
                                      >
                                        +
                                      </button>
                                    </div>

                                    <div className="space-y-1.5">
                                      {dayActs.slice(0, 2).map((act) => (
                                        <button
                                          key={act.id}
                                          type="button"
                                          onClick={() => onSelectActivity(act)}
                                          className="w-full text-left text-[11px] text-[#18181B] hover:text-[#D94E1F] truncate font-medium flex items-center gap-1.5"
                                        >
                                          <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E] shrink-0" />
                                          <span className="truncate">{act.name}</span>
                                        </button>
                                      ))}
                                      {(strengthByDate.get(ymd) || []).slice(0, 1).map((str) => (
                                        <div
                                          key={str.id}
                                          className="w-full text-left px-2 py-0.5 rounded-md bg-[#F2F2EE] text-[10.5px] text-[#52525B] truncate flex items-center gap-1"
                                        >
                                          <span className="w-1.5 h-1.5 rounded-full bg-[#52525B] shrink-0" />
                                          <span className="truncate">{str.name}</span>
                                        </div>
                                      ))}
                                      {dayPlans
                                        .filter((p) => p.status !== 'completed')
                                        .slice(0, 2)
                                        .map((p) => (
                                          <div
                                            key={p.id}
                                            className="w-full px-2 py-1 rounded-md bg-[#F7F7F5] hover:bg-[#EFEFED] text-[11px] text-[#52525B] flex items-center justify-between gap-1 group"
                                          >
                                            <button
                                              type="button"
                                              onClick={() =>
                                                p.lockedForFree
                                                  ? onOpenPro('calendar_month_lock')
                                                  : p.workout && onSelectWorkout(p.workout, p.date)
                                              }
                                              className="min-w-0 flex-1 text-left truncate"
                                            >
                                              {p.title}
                                            </button>
                                            {!p.lockedForFree && (
                                              <button
                                                type="button"
                                                onClick={(e) => {
                                                  e.stopPropagation();
                                                  void handleDeleteEntry(p);
                                                }}
                                                title={pick('移出日历', 'Remove from calendar')}
                                                aria-label={pick('移出日历', 'Remove from calendar')}
                                                className="text-[#A1A1AA] hover:text-[#D94E1F] opacity-0 group-hover:opacity-100 focus:opacity-100 leading-none shrink-0 transition-opacity"
                                              >
                                                ×
                                              </button>
                                            )}
                                          </div>
                                        ))}
                                    </div>
                                  </div>
                                );
                              })}

                              <div className="min-h-[108px] p-3 bg-[#FAFAFA] flex flex-col justify-between">
                                <div className="space-y-0.5 num-tabular">
                                  <div
                                    className={`text-[11px] font-semibold ${
                                      isCurWeek ? 'text-[#D94E1F]' : 'text-[#71717A]'
                                    }`}
                                  >
                                    {isCurWeek
                                      ? pick('本周汇总', 'This Week')
                                      : pick(`${row.weekStart.slice(5)} 周`, `Wk ${row.weekStart.slice(5)}`)}
                                  </div>
                                  <div className="text-xs font-bold text-[#18181B]">
                                    {((wkSum?.actualSec || 0) / 3600).toFixed(1)} /{' '}
                                    {((wkSum?.plannedSec || 0) / 3600).toFixed(1)}h
                                  </div>
                                  <div className="text-[11px] text-[#71717A]">
                                    {wkSum?.actualTss || 0} / {wkSum?.plannedTss || 0} TSS
                                  </div>
                                </div>
                                <div className="h-1 rounded-full bg-[#E7E7E2] overflow-hidden mt-2">
                                  <div
                                    className={`h-full ${isCurWeek ? 'bg-[#D94E1F]' : 'bg-[#52555E]'}`}
                                    style={{ width: `${compPct}%` }}
                                  />
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      </div>

      {/* Schedule from 956-Workout Library Picker */}
      <ConfirmDialog
        open={confirmClearPlannedOpen}
        title={pick('清空待骑排课', 'Clear Planned Rides')}
        confirmLabel={pick('确认清空', 'Clear All')}
        busy={clearingPlanned}
        onConfirm={() => void handleConfirmClearFuturePlanned()}
        onCancel={() => {
          if (!clearingPlanned) setConfirmClearPlannedOpen(false);
        }}
      >
        <p className="text-[#18181B] num-tabular">
          {isEn
            ? `Remove ${futurePlannedCount} upcoming planned workouts starting today (${today})?`
            : `确认清空从今天（${today}）起未来的 ${futurePlannedCount} 节待骑排课？`}
        </p>
        {icuConnected && futurePlannedIcuCount > 0 && (
          <label className="flex items-center gap-2 text-xs text-[#52525B] cursor-pointer select-none pt-1">
            <input
              type="checkbox"
              checked={clearPlannedSyncIcu}
              onChange={(e) => setClearPlannedSyncIcu(e.target.checked)}
              className="rounded border-[#D4D4D8] text-[#D94E1F] focus:ring-[#D94E1F]"
            />
            <span>
              {isEn
                ? `Also delete ${futurePlannedIcuCount} synced event(s) from Intervals.icu`
                : `同步清理 Intervals.icu 对应的 ${futurePlannedIcuCount} 节待骑课表`}
            </span>
          </label>
        )}
      </ConfirmDialog>

      <ScheduleWorkoutDialog
        open={scheduleDate !== null}
        targetDate={scheduleDate || today}
        workouts={workouts}
        scheduledWorkouts={scheduledWorkouts}
        ftp={profile.ftp}
        isFavorite={isFavorite}
        busy={mutating}
        onClose={() => setScheduleDate(null)}
        onPickWorkout={handleSchedulePick}
      />

      {/* Minimalist 2-Step Strength Session Logger */}
      <StrengthLogDialog
        open={strengthDate !== null}
        initialDate={strengthDate || today}
        weightKg={profile.weightKg}
        raceDate={payload?.raceDate}
        busy={savingStrength}
        onClose={() => setStrengthDate(null)}
        onSubmit={handleSaveStrength}
      />
    </div>
  );
}
