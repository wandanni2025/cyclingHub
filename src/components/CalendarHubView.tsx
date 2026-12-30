import { useCallback, useEffect, useMemo, useState } from 'react';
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
import { syncToIntervals } from '../services/intervalsSync';
import { buildCheatCardSummary } from '../services/workoutExport';
import { WorkoutBarChart } from './WorkoutBarChart';
import { RacePlanView } from './RacePlanView';
import { ScheduleWorkoutDialog } from './ScheduleWorkoutDialog';
import {
  formatDuration,
  type ActivityRecord,
  type AthleteProfile,
  type CalendarPlannedEntry,
  type CalendarRangePayload,
  type HexagonDimensionKey,
  type TrainingPlan,
  type Workout,
} from '../types';

const WEEKDAY_ZH = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

const ORIGIN_MINI: Record<ActivityRecord['originProvider'], string> = {
  icu_garmin: 'Garmin',
  icu_coros: 'COROS',
  icu_wahoo: 'Wahoo',
  icu_zwift: 'Zwift',
  fit_upload: '.FIT',
  direct_api: '直连',
  strava: 'Strava',
  demo_seed: '示例',
};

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

function getMonthGridRange(anchorYmd: string): { from: string; to: string; monthLabel: string; monthNum: number } {
  const dt = parseYmd(anchorYmd);
  const firstOfMonth = new Date(dt.getFullYear(), dt.getMonth(), 1);
  const lastOfMonth = new Date(dt.getFullYear(), dt.getMonth() + 1, 0);
  const from = getMonday(formatYmd(firstOfMonth));
  const lastMon = getMonday(formatYmd(lastOfMonth));
  const to = addDays(lastMon, 6);
  return {
    from,
    to,
    monthLabel: `${dt.getFullYear()} 年 ${dt.getMonth() + 1} 月`,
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
  onOpenDetail,
  onCopyCheat,
  onMoveDate,
  onDelete,
  onOpenPro,
}: {
  entry: CalendarPlannedEntry;
  ftp: number;
  onOpenDetail: (workout: Workout, date: string) => void;
  onCopyCheat: (entry: CalendarPlannedEntry) => void;
  onMoveDate: (entry: CalendarPlannedEntry, nextDate: string) => void;
  onDelete: (entry: CalendarPlannedEntry) => void;
  onOpenPro: (trigger: string) => void;
}) {
  const canDrag = entry.origin === 'scheduled' && entry.status !== 'completed';
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: entry.id,
    disabled: !canDrag,
    data: { entry },
  });
  const style = transform ? { transform: CSS.Translate.toString(transform), zIndex: 30 } : undefined;

  if (entry.lockedForFree) {
    return (
      <div className="space-y-2 py-1">
        <div className="flex items-center justify-between gap-1 text-[11px] text-[#A1A1AA]">
          <span>{entry.sourceLabel}</span>
          <span className="text-[#D94E1F] font-medium">PRO</span>
        </div>
        <div className="text-[13px] font-medium text-[#71717A] line-clamp-2">{entry.title}</div>
        <button
          type="button"
          onClick={() => onOpenPro('calendar_plan_lock')}
          className="text-xs font-medium text-[#D94E1F] hover:underline"
        >
          解锁全周期备赛 →
        </button>
      </div>
    );
  }

  if (entry.status === 'completed') {
    return (
      <div className="pt-3.5 mt-3.5 border-t border-[#F2F2EE] text-[11px] text-[#A1A1AA] space-y-0.5 leading-relaxed">
        <div className="truncate">✓ 原计划已完成</div>
        <div className="truncate num-tabular">
          {entry.title} · ~{entry.estimatedTss} TSS
        </div>
      </div>
    );
  }

  const nextDay = addDays(entry.date, 1);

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
          title={canDrag ? '拖动此标签可改期到其他日期' : undefined}
          className={`truncate ${canDrag ? 'cursor-grab active:cursor-grabbing text-[#71717A]' : ''}`}
        >
          {canDrag ? '⋮⋮ ' : ''}
          {entry.longRideRuleApplied ? '≥3h 长骑' : entry.sourceLabel}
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
          aria-label={`查看 ${entry.title} 详情`}
        >
          <WorkoutBarChart workout={entry.workout} compact height={52} ftp={ftp} />
        </button>
      )}

      <div className="text-xs text-[#71717A] num-tabular">
        {formatDuration(entry.durationSec)}
        {entry.workout ? ` · NP ${Math.round(entry.workout.normalized_power_pct * 100)}%` : ''}
      </div>

      {entry.workout && (
        <div className="flex items-center gap-3.5 pt-0.5 text-xs">
          <button
            type="button"
            onClick={() => onOpenDetail(entry.workout!, entry.date)}
            className="font-medium text-[#18181B] hover:text-[#D94E1F] transition-colors"
          >
            同步码表
          </button>
          <button
            type="button"
            onClick={() => onCopyCheat(entry)}
            className="text-[#A1A1AA] hover:text-[#18181B] transition-colors"
          >
            速记
          </button>
          {entry.origin === 'scheduled' && (
            <span className="ml-auto inline-flex items-center gap-2 text-[#A1A1AA]">
              <button
                type="button"
                onClick={() => onMoveDate(entry, nextDay)}
                title={`顺延至 ${nextDay.slice(5)}`}
                className="hover:text-[#18181B] transition-colors"
              >
                →
              </button>
              <button
                type="button"
                onClick={() => onDelete(entry)}
                title="移出日历"
                aria-label="移出日历"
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
  activitiesVersion: number;
  icuConnected: boolean;
  workouts: Workout[];
  isFavorite: (id: string) => boolean;
  initialSubtab?: 'calendar' | 'studio';
  coachPreset?: {
    limiter: HexagonDimensionKey;
    durationWeeks?: number;
    nonce: number;
  } | null;
  onPlanUpdated: (plan: TrainingPlan) => void;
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
  activitiesVersion,
  icuConnected,
  workouts,
  isFavorite,
  initialSubtab = 'calendar',
  coachPreset = null,
  onPlanUpdated,
  onEditWorkoutInCustomForm,
  onSelectActivity,
  onSelectWorkout,
  onOpenNutritionDate,
  onOpenPro,
  onGoConnect,
  onStateRefresh,
}: CalendarHubViewProps) {
  const today = useMemo(() => getTodayLocalYmd(), []);
  const [subtab, setSubtab] = useState<'calendar' | 'studio'>(initialSubtab);
  const [visitedStudio, setVisitedStudio] = useState<boolean>(initialSubtab === 'studio');
  const [calMode, setCalMode] = useState<'week' | 'month'>('week');
  const [anchorDate, setAnchorDate] = useState<string>(today);
  const [mobileDay, setMobileDay] = useState<string>(today);

  const [payload, setPayload] = useState<CalendarRangePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [applyingDynamic, setApplyingDynamic] = useState(false);

  const [scheduleDate, setScheduleDate] = useState<string | null>(null);
  const [mutating, setMutating] = useState(false);
  const [importingIcu, setImportingIcu] = useState(false);
  const [unapplyingPlan, setUnapplyingPlan] = useState(false);

  useEffect(() => {
    setSubtab(initialSubtab);
    if (initialSubtab === 'studio') setVisitedStudio(true);
  }, [initialSubtab]);

  useEffect(() => {
    if (!coachPreset) return;
    setVisitedStudio(true);
    setSubtab('studio');
  }, [coachPreset?.nonce]);

  const switchSubtab = (next: 'calendar' | 'studio') => {
    if (next === 'studio') setVisitedStudio(true);
    setSubtab(next);
  };

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

  const rangeInfo = useMemo(() => {
    if (calMode === 'week') {
      const from = getMonday(anchorDate);
      const to = addDays(from, 6);
      return {
        from,
        to,
        label: `${from.slice(5).replace('-', '/')} – ${to.slice(5).replace('-', '/')}`,
        monthNum: parseYmd(anchorDate).getMonth() + 1,
      };
    }
    const m = getMonthGridRange(anchorDate);
    return { from: m.from, to: m.to, label: m.monthLabel, monthNum: m.monthNum };
  }, [calMode, anchorDate]);

  const loadCalendar = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiClient.getCalendarRange(rangeInfo.from, rangeInfo.to);
      setPayload(res.calendar);
    } catch (err: any) {
      setToast({ tone: 'err', text: err?.message || '日历加载失败，请重试' });
    } finally {
      setLoading(false);
    }
  }, [rangeInfo.from, rangeInfo.to]);

  useEffect(() => {
    if (subtab === 'calendar') {
      void loadCalendar();
    }
  }, [
    subtab,
    loadCalendar,
    activitiesVersion,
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

  const activeWeekSummary = useMemo(() => {
    if (!payload?.weekSummaries?.length) return null;
    const mon = getMonday(anchorDate);
    return payload.weekSummaries.find((w) => w.weekStart === mon) || payload.weekSummaries[0];
  }, [payload, anchorDate]);

  const shiftRange = (dir: -1 | 1) => {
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
      await apiClient.scheduleCalendarItem({
        date: dateYmd,
        source: workout.source === 'custom' ? 'custom' : 'library',
        workout,
        workoutId: workout.id,
        title: workout.name,
      });
      analytics.track('calendar_schedule_workout', { date: dateYmd, workoutId: workout.id });
      setScheduleDate(null);
      if (icuConnected) {
        try {
          await syncToIntervals(workout, profile.ftp, dateYmd, true);
          setToast({ tone: 'ok', text: `已将「${workout.name}」排入 ${dateYmd} 并同步至 Intervals.icu` });
        } catch (icuErr: any) {
          setToast({ tone: 'err', text: `已排入 ${dateYmd}，但同步 ICU 失败：${icuErr?.message || '请重试'}` });
        }
      } else {
        setToast({ tone: 'ok', text: `已将「${workout.name}」排入 ${dateYmd}` });
      }
      await loadCalendar();
      onStateRefresh();
    } catch (err: any) {
      setToast({ tone: 'err', text: err?.message || '排课失败' });
    } finally {
      setMutating(false);
    }
  };

  const handleMoveEntry = async (entry: CalendarPlannedEntry, nextDate: string) => {
    if (entry.origin !== 'scheduled' || entry.date === nextDate) return;
    setMutating(true);
    try {
      await apiClient.updateCalendarItem(entry.id, { date: nextDate });
      analytics.track('calendar_reschedule_workout', { from: entry.date, to: nextDate });
      setToast({ tone: 'ok', text: `已将「${entry.title}」改期至 ${nextDate.slice(5)}` });
      await loadCalendar();
      onStateRefresh();
    } catch (err: any) {
      setToast({ tone: 'err', text: err?.message || '改期失败' });
    } finally {
      setMutating(false);
    }
  };

  const handleDeleteEntry = async (entry: CalendarPlannedEntry) => {
    if (entry.origin !== 'scheduled') return;
    setMutating(true);
    try {
      await apiClient.deleteCalendarItem(entry.id);
      analytics.track('calendar_delete_workout', { date: entry.date });
      setToast({ tone: 'ok', text: `已移出「${entry.title}」` });
      await loadCalendar();
      onStateRefresh();
    } catch (err: any) {
      setToast({ tone: 'err', text: err?.message || '删除失败' });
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
      setToast({ tone: 'ok', text: `已复制「${entry.title}」速记步骤：${summary.oneLiner}` });
    } catch {
      setToast({ tone: 'ok', text: `速记：${summary.oneLiner}` });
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
      onPlanUpdated(res.plan);
      setToast({ tone: 'ok', text: '已应用动态调课：目标质量课已替换为轻松有氧恢复' });
      await loadCalendar();
    } catch (err: any) {
      setToast({ tone: 'err', text: err?.message || '应用调课失败' });
    } finally {
      setApplyingDynamic(false);
    }
  };

  const handleDismissDynamicAdjustment = async () => {
    setApplyingDynamic(true);
    try {
      const res = await apiClient.dismissPlanReplacement();
      onPlanUpdated(res.plan);
    } catch (err: any) {
      setToast({ tone: 'err', text: err?.message || '关闭建议失败' });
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
          text: '已连接 Intervals.icu 校验，当前至未来 6 周暂无待练计划课表',
        });
      } else {
        const parts: string[] = [];
        if (added > 0) parts.push(`新增 ${added} 节`);
        if (updated > 0) parts.push(`更新 ${updated} 节`);
        if (linked > 0) parts.push(`关联 ${linked} 节`);
        if (removed > 0) parts.push(`清理已删 ${removed} 节`);
        setToast({
          tone: 'ok',
          text: `已导入 Intervals.icu 日历（共 ${importedCount} 节计划课表${
            parts.length ? ` · ${parts.join(' / ')}` : ''
          }）`,
        });
      }
    } catch (err: any) {
      setToast({ tone: 'err', text: err?.message || '导入 Intervals.icu 日历失败，请重试' });
    } finally {
      setImportingIcu(false);
    }
  };

  const handleUnapplyPlanFromCalendar = async () => {
    setUnapplyingPlan(true);
    try {
      const res = await apiClient.unapplyPlanFromCalendar();
      analytics.track('plan_unapply_calendar', { surface: 'calendar_banner' });
      onPlanUpdated(res.plan);
      setToast({
        tone: 'ok',
        text: `已从训练日历撤回「${res.plan.input.raceName}」（方案仍保留在 AI 教练）`,
      });
      await loadCalendar();
      onStateRefresh();
    } catch (err: any) {
      setToast({ tone: 'err', text: err?.message || '撤回失败' });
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
  const mobileNut = payload?.nutritionByDate?.[mobileDay];

  return (
    <div className="space-y-5">
      {/* Fixed-Geometry Toolbar — invariant title width, gliding segmented pill switcher, locked 36px desktop row height (zero layout jump) */}
      <section className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-3 sm:min-h-9">
        <div className="flex items-center justify-between sm:justify-start gap-3 sm:gap-4 w-full sm:w-auto">
          <h1 className="font-editorial text-lg sm:text-2xl font-bold text-[#18181B] leading-none shrink-0">
            训练日历
          </h1>

          <div
            role="tablist"
            aria-label="日历与 AI 教练切换"
            className="segmented-track relative inline-grid grid-cols-2 p-[3px] rounded-[10px] h-10 sm:h-9 items-center text-xs select-none shrink-0"
          >
            <span
              aria-hidden="true"
              style={{
                transform: subtab === 'studio' ? 'translateX(100%)' : 'translateX(0)',
              }}
              className="pointer-events-none absolute top-[3px] bottom-[3px] left-[3px] w-[calc(50%-3px)] rounded-[8px] bg-white shadow-[0_1px_2px_rgba(0,0,0,0.06)] transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
            />
            <button
              type="button"
              role="tab"
              aria-selected={subtab === 'calendar'}
              onClick={() => switchSubtab('calendar')}
              className={`relative z-10 h-full px-3 sm:px-3.5 rounded-[8px] font-medium transition-colors flex items-center justify-center whitespace-nowrap touch-manipulation focus:outline-none focus-visible:ring-2 focus-visible:ring-[#D94E1F] ${
                subtab === 'calendar' ? 'text-[#18181B]' : 'text-[#71717A] hover:text-[#18181B]'
              }`}
            >
              周 / 月日历
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={subtab === 'studio'}
              onClick={() => switchSubtab('studio')}
              className={`relative z-10 h-full px-3 sm:px-3.5 rounded-[8px] font-medium transition-colors flex items-center justify-center gap-1.5 whitespace-nowrap touch-manipulation focus:outline-none focus-visible:ring-2 focus-visible:ring-[#D94E1F] ${
                subtab === 'studio' ? 'text-[#18181B]' : 'text-[#71717A] hover:text-[#18181B]'
              }`}
            >
              <span>AI 教练</span>
              {activePlan && !activePlan.appliedToCalendar && (
                <span
                  aria-label="有待应用的训练方案"
                  title="有待应用到训练日历的训练方案"
                  className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] shrink-0"
                />
              )}
            </button>
          </div>
        </div>

        {subtab === 'calendar' ? (
          <div className="flex items-center gap-2 flex-wrap">
            <div className="inline-flex items-center gap-2.5 px-3 h-9 rounded-[9px] bg-white text-[13px]">
              <button
                type="button"
                onClick={() => shiftRange(-1)}
                aria-label="上一周期"
                className="text-[#A1A1AA] hover:text-[#18181B] px-0.5"
              >
                ‹
              </button>
              <span className="font-medium text-[#18181B] num-tabular">{rangeInfo.label}</span>
              <button
                type="button"
                onClick={() => shiftRange(1)}
                aria-label="下一周期"
                className="text-[#A1A1AA] hover:text-[#18181B] px-0.5"
              >
                ›
              </button>
            </div>

            <button
              type="button"
              onClick={() => {
                setAnchorDate(today);
                setMobileDay(today);
              }}
              className="btn-surface h-9 px-3.5 rounded-[9px] text-xs font-medium"
            >
              今天
            </button>

            <div className="segmented-track hidden md:inline-flex p-[3px] rounded-[9px] h-9 items-center text-xs gap-0.5">
              <button
                type="button"
                onClick={() => setCalMode('week')}
                className={`px-3 h-full rounded-[7px] transition-all flex items-center ${
                  calMode === 'week' ? 'segmented-btn-active' : 'text-[#71717A] hover:text-[#18181B]'
                }`}
              >
                周
              </button>
              <button
                type="button"
                onClick={() => setCalMode('month')}
                className={`px-3 h-full rounded-[7px] transition-all flex items-center ${
                  calMode === 'month' ? 'segmented-btn-active' : 'text-[#71717A] hover:text-[#18181B]'
                }`}
              >
                月
              </button>
            </div>

            <button
              type="button"
              disabled={importingIcu}
              onClick={handleImportIcuCalendar}
              title={
                icuConnected
                  ? '从 Intervals.icu 拉取计划课表与目标赛事到训练日历'
                  : '连接 Intervals.icu 后可一键导入日历计划'
              }
              className="btn-surface h-9 px-3.5 rounded-[9px] text-xs font-medium disabled:opacity-50"
            >
              {importingIcu ? '同步 ICU 中…' : icuConnected ? '导入 ICU 日历' : '连接并导入 ICU'}
            </button>

            <button
              type="button"
              onClick={() => setScheduleDate(mobileDay || today)}
              className="btn-primary h-9 px-4 rounded-[9px] text-xs font-medium"
            >
              + 排入课表
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-2 sm:h-9">
            {profile.membership === 'free' && (
              <button
                type="button"
                onClick={() => onOpenPro('plan_header')}
                className="btn-surface h-9 px-3.5 rounded-[9px] text-xs font-medium shrink-0"
              >
                第 1 周免费 · <span className="text-[#D94E1F]">Pro 全周期</span>
              </button>
            )}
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
          </div>
        )}

        <div
          className={subtab === 'calendar' ? 'spa-view-active space-y-5' : 'spa-view-inactive'}
          aria-hidden={subtab !== 'calendar' || undefined}
          inert={subtab !== 'calendar'}
        >
          {toast && (
            <div
              className={`px-4 py-3 rounded-[14px] text-xs flex items-center justify-between gap-2 ${
                toast.tone === 'ok'
                  ? 'bg-white text-[#18181B]'
                  : 'bg-[#FEF2F0] text-[#B42318]'
              }`}
            >
              <span>{toast.text}</span>
              <button
                type="button"
                onClick={() => setToast(null)}
                className="text-[#A1A1AA] hover:text-[#18181B] px-1 shrink-0"
                aria-label="关闭提示"
              >
                ✕
              </button>
            </div>
          )}

          {/* Active or Draft AI Race Plan Status Strip */}
          {activePlan?.appliedToCalendar === true ? (
            <div className="bg-white rounded-[14px] px-4 sm:px-5 py-3 flex flex-wrap items-center justify-between gap-2.5 text-xs">
              <div className="flex items-center gap-2 min-w-0 flex-wrap">
                <span className="w-1.5 h-1.5 rounded-full bg-[#15803D] shrink-0" />
                <span className="text-[#71717A]">当前执行计划：</span>
                <strong className="text-[#18181B] font-semibold truncate">
                  {activePlan.input.raceName}
                </strong>
                <span className="text-[#A1A1AA] num-tabular">
                  {activePlan.totalWeeks === 1 || activePlan.input.goalMode === 'weekly_free'
                    ? `· 本周自由排课（至 ${activePlan.input.raceDate}）`
                    : `· 共 ${activePlan.totalWeeks} 周 · ${
                        activePlan.input.goalMode === 'improvement' ? '复测日' : '目标日'
                      } ${activePlan.input.raceDate}`}
                </span>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <button
                  type="button"
                  onClick={() => switchSubtab('studio')}
                  className="font-medium text-[#18181B] hover:text-[#D94E1F] transition-colors"
                >
                  调整方案
                </button>
                <button
                  type="button"
                  disabled={unapplyingPlan}
                  onClick={handleUnapplyPlanFromCalendar}
                  className="text-[#A1A1AA] hover:text-[#B42318] disabled:opacity-50 transition-colors"
                >
                  {unapplyingPlan ? '撤回中…' : '从日历撤回'}
                </button>
              </div>
            </div>
          ) : activePlan ? (
            <div className="bg-white rounded-[14px] px-4 sm:px-5 py-3 flex flex-wrap items-center justify-between gap-2.5 text-xs">
              <div className="flex items-center gap-2 min-w-0 flex-wrap">
                <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] shrink-0" />
                <span className="text-[#52525B]">
                  AI 教练有一份待应用方案「
                  <strong className="text-[#18181B] font-semibold">{activePlan.input.raceName}</strong>
                  」，审阅确认后才会排入你的训练日历
                </span>
              </div>
              <button
                type="button"
                onClick={() => setSubtab('studio')}
                className="font-semibold text-[#D94E1F] hover:underline shrink-0"
              >
                去预览并应用 →
              </button>
            </div>
          ) : null}

          {/* Whisper-quiet borderless white alert strip (only when plan is actively applied to calendar) */}
          {activePlan?.appliedToCalendar === true && activePlan?.dynamicAdjustmentAlert && (
            <div className="bg-white rounded-[14px] px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-[13px]">
              <div className="flex items-start sm:items-center gap-2.5">
                <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] mt-1.5 sm:mt-0 shrink-0" />
                <span className="text-[#52525B] leading-relaxed">
                  <strong className="text-[#18181B] font-semibold">动态调课建议：</strong>
                  {activePlan.dynamicAdjustmentAlert.suggestedAction}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={applyingDynamic}
                  onClick={handleDismissDynamicAdjustment}
                  className="h-8.5 px-2.5 rounded-[9px] text-xs font-medium text-[#71717A] hover:text-[#18181B] hover:bg-[#F5F5F2] transition-colors disabled:opacity-50"
                >
                  保留原课
                </button>
                <button
                  type="button"
                  disabled={applyingDynamic}
                  onClick={handleApplyDynamicAdjustment}
                  className="btn-surface h-8.5 px-3.5 rounded-[9px] text-xs font-medium shrink-0 disabled:opacity-50"
                >
                  {applyingDynamic ? '应用中…' : '一键替换'}
                </button>
              </div>
            </div>
          )}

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
                      <div className="text-[11px] text-[#A1A1AA]">周时长</div>
                      <div className="text-base font-bold text-[#18181B] mt-0.5">
                        {(activeWeekSummary.actualSec / 3600).toFixed(1)}h
                        <span className="text-xs font-normal text-[#A1A1AA] ml-1">
                          / {(activeWeekSummary.plannedSec / 3600).toFixed(1)}h
                        </span>
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#A1A1AA]">周负荷 TSS</div>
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
                    const hasPlan = (plansByDate.get(ymd) || []).some(
                      (p) => p.status !== 'completed' && p.status !== 'skipped'
                    );
                    return (
                      <button
                        key={ymd}
                        type="button"
                        onClick={() => setMobileDay(ymd)}
                        className={`py-2 rounded-xl flex flex-col items-center gap-0.5 transition-colors ${
                          active ? 'bg-[#F2F2EE] text-[#18181B]' : 'text-[#71717A]'
                        }`}
                      >
                        <span className={`text-[10px] ${ymd === today ? 'text-[#D94E1F] font-semibold' : 'text-[#A1A1AA]'}`}>
                          {WEEKDAY_ZH[idx].replace('周', '')}
                        </span>
                        <span className={`text-xs font-bold num-tabular ${ymd === today ? 'text-[#D94E1F]' : ''}`}>
                          {ymd.slice(8)}
                        </span>
                        <span className="flex items-center gap-0.5 h-1.5">
                          {hasAct && <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E]" />}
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
                        已实骑
                      </span>
                      <span className="text-[11px] text-[#A1A1AA]">{ORIGIN_MINI[act.originProvider] || '.FIT'}</span>
                    </div>
                    <div className="font-semibold text-sm text-[#18181B]">{act.name}</div>
                    <div className="text-xs text-[#71717A] num-tabular">
                      {formatDuration(act.movingSec)} · {Math.round(act.npWatts)}W NP · {Math.round(act.tss)} TSS · {Math.round(act.workKj)} kJ
                    </div>
                  </button>
                ))}

                {mobilePlans.map((entry) => (
                  <div key={entry.id} className="bg-white rounded-2xl p-4 space-y-3">
                    <div className="flex items-center justify-between gap-2 text-xs text-[#A1A1AA]">
                      <span>{entry.sourceLabel}</span>
                      <span className="num-tabular">{formatDuration(entry.durationSec)} · ~{entry.estimatedTss} TSS</span>
                    </div>

                    {entry.lockedForFree ? (
                      <div className="space-y-2.5">
                        <h3 className="text-sm font-semibold text-[#71717A]">{entry.title}</h3>
                        <button
                          type="button"
                          onClick={() => onOpenPro('calendar_mobile_plan_lock')}
                          className="btn-primary w-full py-2.5 rounded-xl text-xs font-medium"
                        >
                          升级 Pro 解锁备赛第 {entry.weekIndex} 周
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
                              目标 NP {Math.round(entry.workout.normalized_power_pct * 100)}% (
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

                        {entry.workout && (
                          <div className="flex items-center gap-2 pt-1">
                            <button
                              type="button"
                              onClick={() => onSelectWorkout(entry.workout!, entry.date)}
                              className="btn-surface flex-1 py-2 rounded-xl text-xs font-medium"
                            >
                              查看 / 导出
                            </button>
                            <button
                              type="button"
                              onClick={() => handleCopyCheat(entry)}
                              className="px-3 py-2 rounded-xl text-xs text-[#71717A]"
                            >
                              复制速记
                            </button>
                          </div>
                        )}

                        {entry.origin === 'scheduled' && (
                          <div className="flex items-center justify-end gap-4 text-xs pt-2 border-t border-[#F2F2EE] text-[#71717A]">
                            <button type="button" onClick={() => handleMoveEntry(entry, addDays(entry.date, 1))}>
                              顺延明天
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteEntry(entry)}
                              className="text-[#D94E1F]"
                            >
                              移出日历
                            </button>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                ))}

                {mobileActs.length === 0 && mobilePlans.length === 0 && (
                  <div className="bg-white rounded-2xl p-6 text-center space-y-2.5">
                    <div className="text-sm font-medium text-[#18181B] num-tabular">{mobileDay} · 休息日</div>
                    <button
                      type="button"
                      onClick={() => setScheduleDate(mobileDay)}
                      className="btn-surface px-4 py-2 rounded-xl text-xs font-medium"
                    >
                      + 排入课表
                    </button>
                  </div>
                )}

                {mobileNut && (
                  <button
                    type="button"
                    title={mobileNut.workSource}
                    onClick={() => onOpenNutritionDate(mobileDay)}
                    className="w-full text-left bg-white rounded-2xl p-4 flex items-center justify-between gap-2 text-xs"
                  >
                    <div>
                      <div className="font-semibold text-[#18181B] num-tabular">
                        营养目标 · {mobileNut.kcal} kcal
                      </div>
                      <div className="text-[#71717A] mt-0.5 num-tabular">
                        碳水 {mobileNut.carbLowG}–{mobileNut.carbHighG}g
                      </div>
                    </div>
                    <span className="text-[#71717A] shrink-0">去记餐 →</span>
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
                        <div className="text-[11px] text-[#A1A1AA]">周时长</div>
                        <div className="text-xl font-bold text-[#18181B] num-tabular mt-1">
                          {(activeWeekSummary.actualSec / 3600).toFixed(1)}h
                          <span className="text-[13px] font-normal text-[#A1A1AA] ml-1">
                            / {(activeWeekSummary.plannedSec / 3600).toFixed(1)}h
                          </span>
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-[#A1A1AA]">周负荷 TSS</div>
                        <div className="text-xl font-bold text-[#18181B] num-tabular mt-1">
                          {activeWeekSummary.actualTss}
                          <span className="text-[13px] font-normal text-[#A1A1AA] ml-1">
                            / {activeWeekSummary.plannedTss}
                          </span>
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-[#A1A1AA]">累计做功 kJ</div>
                        <div className="text-xl font-bold text-[#18181B] num-tabular mt-1">
                          {activeWeekSummary.actualKj.toLocaleString()}
                          <span className="text-[13px] font-normal text-[#A1A1AA] ml-1">
                            / {activeWeekSummary.plannedKj.toLocaleString()}
                          </span>
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-[#A1A1AA]">完成度</div>
                        <div className="text-xl font-bold text-[#18181B] num-tabular mt-1">
                          {activeWeekSummary.completedPlanCount}
                          <span className="text-[13px] font-normal text-[#A1A1AA] ml-1">
                            / {activeWeekSummary.totalPlanCount > 0 ? `${activeWeekSummary.totalPlanCount} 课` : '自由周'}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="w-full lg:w-60 shrink-0 space-y-2">
                      <div className="flex items-center justify-between text-[11px] text-[#71717A]">
                        <span>刺激构成</span>
                        {payload?.planName && (
                          <span className="text-[#18181B] font-medium truncate max-w-[120px]">{payload.planName}</span>
                        )}
                      </div>
                      <div className="h-1 rounded-full bg-[#F1F1ED] overflow-hidden flex gap-0.5">
                        <div
                          className="bg-[#D2D3CE] h-full transition-all"
                          style={{ width: `${activeWeekSummary.strainSplit.lowPct}%` }}
                        />
                        <div
                          className="bg-[#52555E] h-full transition-all"
                          style={{ width: `${activeWeekSummary.strainSplit.thresholdPct}%` }}
                        />
                        <div
                          className="bg-[#D94E1F] h-full transition-all"
                          style={{ width: `${activeWeekSummary.strainSplit.highPct}%` }}
                        />
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-[#A1A1AA] num-tabular">
                        <span>耐力 {activeWeekSummary.strainSplit.lowPct}%</span>
                        <span>阈值 {activeWeekSummary.strainSplit.thresholdPct}%</span>
                        <span>高强 {activeWeekSummary.strainSplit.highPct}%</span>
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
                          <DroppableDayColumn key={ymd} ymd={ymd} weekdayLabel={WEEKDAY_ZH[idx]} isToday={isToday}>
                            <div>
                              {/* Clean Day Header */}
                              <div className="flex items-baseline justify-between mb-5">
                                <div className="flex items-baseline gap-1.5">
                                  <span
                                    className={`text-xs font-medium ${
                                      isToday ? 'text-[#D94E1F] font-semibold' : 'text-[#8A8A93]'
                                    }`}
                                  >
                                    {WEEKDAY_ZH[idx]}
                                    {isToday ? ' · 今日' : ''}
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
                                  onClick={() => setScheduleDate(ymd)}
                                  title={`向 ${ymd} 排入课表`}
                                  aria-label={`向 ${ymd} 排入课表`}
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
                                        已实骑
                                      </span>
                                      <span className="text-[#A1A1AA] num-tabular">{Math.round(act.tss)} TSS</span>
                                    </div>
                                    <div className="text-[13.5px] font-semibold text-[#18181B] group-hover:text-[#D94E1F] leading-[1.45] line-clamp-2 transition-colors">
                                      {act.name}
                                    </div>
                                    <div className="text-xs text-[#71717A] num-tabular leading-relaxed">
                                      {formatDuration(act.movingSec)} · {Math.round(act.npWatts)}W NP · {Math.round(act.workKj)} kJ
                                    </div>
                                    <div className="text-[11px] text-[#A1A1AA]">
                                      {ORIGIN_MINI[act.originProvider] || '.FIT'}
                                    </div>
                                  </button>
                                ))}

                                {dayPlans.map((entry) => (
                                  <DraggablePlannedCard
                                    key={entry.id}
                                    entry={entry}
                                    ftp={profile.ftp}
                                    onOpenDetail={(w, d) => onSelectWorkout(w, d)}
                                    onCopyCheat={handleCopyCheat}
                                    onMoveDate={handleMoveEntry}
                                    onDelete={handleDeleteEntry}
                                    onOpenPro={onOpenPro}
                                  />
                                ))}

                                {dayActs.length === 0 && dayPlans.length === 0 && (
                                  <div className="py-10 text-center space-y-2">
                                    <div className="text-xs text-[#D4D4D8]">休息日</div>
                                    <button
                                      type="button"
                                      onClick={() => setScheduleDate(ymd)}
                                      className="text-[11px] text-[#A1A1AA] hover:text-[#18181B] transition-colors"
                                    >
                                      + 排入课表
                                    </button>
                                  </div>
                                )}
                              </div>
                            </div>

                            {nut && (
                              <button
                                type="button"
                                title={nut.workSource}
                                onClick={() => onOpenNutritionDate(ymd)}
                                className="mt-6 pt-3 border-t border-[#F5F5F2] text-left hover:opacity-75 transition-opacity space-y-0.5 text-[11px] text-[#A1A1AA] num-tabular"
                              >
                                <div>
                                  营养目标 <strong className="text-[#52525B] font-semibold">{nut.kcal.toLocaleString()} kcal</strong>
                                </div>
                                <div className="truncate">
                                  碳水 {nut.carbLowG}–{nut.carbHighG}g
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
                        {WEEKDAY_ZH.map((w) => (
                          <div key={w} className="px-4 py-2.5">
                            {w}
                          </div>
                        ))}
                        <div className="px-4 py-2.5 text-[#18181B] bg-[#FAFAFA]">周汇总</div>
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
                                        onClick={() => setScheduleDate(ymd)}
                                        aria-label={`排入 ${ymd}`}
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
                                      {dayPlans
                                        .filter((p) => p.status !== 'completed')
                                        .slice(0, 2)
                                        .map((p) => (
                                          <button
                                            key={p.id}
                                            type="button"
                                            onClick={() =>
                                              p.lockedForFree
                                                ? onOpenPro('calendar_month_lock')
                                                : p.workout && onSelectWorkout(p.workout, p.date)
                                            }
                                            className="w-full text-left px-2 py-1 rounded-md bg-[#F7F7F5] hover:bg-[#EFEFED] text-[11px] text-[#52525B] truncate"
                                          >
                                            {p.title}
                                          </button>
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
                                    {isCurWeek ? '本周汇总' : `${row.weekStart.slice(5)} 周`}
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
      <ScheduleWorkoutDialog
        open={scheduleDate !== null}
        targetDate={scheduleDate || today}
        workouts={workouts}
        ftp={profile.ftp}
        isFavorite={isFavorite}
        busy={mutating}
        onClose={() => setScheduleDate(null)}
        onPickWorkout={handleSchedulePick}
      />
    </div>
  );
}
