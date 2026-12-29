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
import { buildCheatCardSummary } from '../services/workoutExport';
import { WorkoutBarChart } from './WorkoutBarChart';
import { RacePlanView } from './RacePlanView';
import { ScheduleWorkoutDialog } from './ScheduleWorkoutDialog';
import { SyncToDeviceSheet } from './SyncToDeviceSheet';
import {
  formatDuration,
  type ActivityRecord,
  type AthleteProfile,
  type CalendarPlannedEntry,
  type CalendarRangePayload,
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
  icuConnected,
  onSync,
  onMoveDate,
  onDelete,
  onOpenPro,
  onOpenDetail,
}: {
  entry: CalendarPlannedEntry;
  ftp: number;
  icuConnected: boolean;
  onSync: (entry: CalendarPlannedEntry, tab: 'export' | 'cheat') => void;
  onMoveDate: (entry: CalendarPlannedEntry, nextDate: string) => void;
  onDelete: (entry: CalendarPlannedEntry) => void;
  onOpenPro: (trigger: string) => void;
  onOpenDetail?: (workout: Workout) => void;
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
      <div className="p-2.5 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] space-y-1.5">
        <div className="flex items-center justify-between gap-1 text-[10px] text-[#8C9099]">
          <span>{entry.sourceLabel}</span>
          <span className="px-1.5 py-0.5 rounded bg-[#D94E1F]/10 text-[#D94E1F] font-semibold">PRO</span>
        </div>
        <div className="text-xs font-semibold text-[#5E626B] line-clamp-1">{entry.title}</div>
        <button
          type="button"
          onClick={() => onOpenPro('calendar_plan_lock')}
          className="w-full py-1 rounded-lg bg-white hover:bg-[#F1F0EB] border border-[#E5E4DF] text-[11px] text-[#D94E1F] font-medium"
        >
          解锁全周期备赛
        </button>
      </div>
    );
  }

  if (entry.status === 'completed') {
    return (
      <div className="p-2 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] space-y-0.5 opacity-85">
        <div className="flex items-center justify-between gap-1 text-[11px]">
          <span className="text-[#5E626B] truncate">原计划：{entry.title}</span>
          <span className="text-[#067647] font-semibold shrink-0">✓</span>
        </div>
        <div className="text-[10px] text-[#8C9099] num-tabular">
          {formatDuration(entry.durationSec)} · ~{entry.estimatedTss} TSS
        </div>
      </div>
    );
  }

  const nextDay = addDays(entry.date, 1);

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`p-2.5 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] space-y-2 transition-shadow ${
        isDragging ? 'shadow-xl ring-1 ring-[#D94E1F]' : ''
      }`}
    >
      <div className="flex items-center justify-between gap-1">
        <span
          {...(canDrag ? { ...attributes, ...listeners } : {})}
          title={canDrag ? '拖动此标签可改期到其他日期' : undefined}
          className={`px-1.5 py-0.5 rounded text-[10px] truncate ${
            canDrag ? 'cursor-grab active:cursor-grabbing' : ''
          } ${
            entry.longRideRuleApplied
              ? 'bg-[#FFF7F4] text-[#D94E1F] border border-[#F5C2B3] font-medium'
              : 'bg-white text-[#5E626B] border border-[#E5E4DF]'
          }`}
        >
          {canDrag ? '⋮⋮ ' : ''}
          {entry.longRideRuleApplied ? '≥3h 长骑' : entry.sourceLabel}
        </span>
        <span className="text-[10px] text-[#5E626B] num-tabular font-semibold shrink-0">
          {entry.estimatedTss} TSS
        </span>
      </div>

      <button
        type="button"
        onClick={() => entry.workout && onOpenDetail?.(entry.workout)}
        className="text-left text-xs font-bold text-[#111214] hover:text-[#D94E1F] leading-snug line-clamp-2 w-full"
      >
        {entry.title}
      </button>

      {entry.workout && <WorkoutBarChart workout={entry.workout} compact ftp={ftp} />}

      <div className="text-[11px] text-[#5E626B] num-tabular flex items-center justify-between gap-1">
        <span>{formatDuration(entry.durationSec)}</span>
        {entry.workout && (
          <span>
            NP {Math.round(entry.workout.normalized_power_pct * 100)}% (
            {Math.round(entry.workout.normalized_power_pct * ftp)}W)
          </span>
        )}
      </div>

      {entry.workout && (
        <div className="pt-0.5 flex flex-col gap-1.5">
          <button
            type="button"
            onClick={() => onSync(entry, 'export')}
            className="w-full py-1.5 px-2 rounded-lg bg-[#111214] hover:bg-[#2A2C30] text-white text-[11px] font-medium transition-colors"
          >
            {icuConnected ? '同步码表 (ICU)' : '同步到码表'}
          </button>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => onSync(entry, 'cheat')}
              className="flex-1 py-1 px-1.5 rounded-lg bg-white hover:bg-[#F1F0EB] border border-[#E5E4DF] text-[11px] text-[#111214] font-medium"
            >
              速记卡
            </button>
            {entry.origin === 'scheduled' && (
              <>
                <button
                  type="button"
                  onClick={() => onMoveDate(entry, nextDay)}
                  title={`顺延至 ${nextDay.slice(5)}`}
                  className="py-1 px-1.5 rounded-lg bg-white hover:bg-[#F1F0EB] border border-[#E5E4DF] text-[11px] text-[#5E626B]"
                >
                  顺延
                </button>
                <button
                  type="button"
                  onClick={() => onDelete(entry)}
                  title="移出日历"
                  aria-label="移出日历"
                  className="py-1 px-1.5 rounded-lg bg-white hover:bg-[#FEF2F0] border border-[#E5E4DF] text-[11px] text-[#8C9099] hover:text-[#B42318]"
                >
                  ✕
                </button>
              </>
            )}
          </div>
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
      className={`rounded-2xl border p-3 flex flex-col justify-between gap-2.5 min-h-[260px] transition-colors ${
        isOver
          ? 'border-[#D94E1F] bg-[#FFF7F4] ring-2 ring-[#D94E1F]/30'
          : isToday
            ? 'border-[#D94E1F] ring-1 ring-[#D94E1F]/20 bg-white'
            : 'border-[#E5E4DF] bg-white'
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
  onPlanUpdated: (plan: TrainingPlan) => void;
  onEditWorkoutInCustomForm: (workout: Workout) => void;
  onSelectActivity: (activity: ActivityRecord) => void;
  onSelectWorkout: (workout: Workout) => void;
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
  const [calMode, setCalMode] = useState<'week' | 'month'>('week');
  const [anchorDate, setAnchorDate] = useState<string>(today);
  const [mobileDay, setMobileDay] = useState<string>(today);

  const [payload, setPayload] = useState<CalendarRangePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [applyingDynamic, setApplyingDynamic] = useState(false);

  // Schedule library picker state
  const [scheduleDate, setScheduleDate] = useState<string | null>(null);
  const [mutating, setMutating] = useState(false);

  // Unified SyncToDeviceSheet state
  const [syncSheetState, setSyncSheetState] = useState<{
    entry: CalendarPlannedEntry;
    tab: 'export' | 'cheat';
  } | null>(null);

  useEffect(() => {
    setSubtab(initialSubtab);
  }, [initialSubtab]);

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
  }, [subtab, loadCalendar, activitiesVersion, activePlan?.id, profile.ftp, profile.weightKg]);

  const weekDates = useMemo(() => {
    const mon = getMonday(anchorDate);
    return Array.from({ length: 7 }, (_, i) => addDays(mon, i));
  }, [anchorDate]);

  // Keep mobileDay inside visible week when switching weeks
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
      setToast({ tone: 'ok', text: `已将「${workout.name}」排入 ${dateYmd}` });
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
      setToast({ tone: 'ok', text: '已应用动态调课：周中质量课已替换为轻松有氧恢复' });
      await loadCalendar();
    } catch (err: any) {
      setToast({ tone: 'err', text: err?.message || '应用调课失败' });
    } finally {
      setApplyingDynamic(false);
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
    <div className="space-y-4">
      {/* Unified Header + Scheme A Segmented Switch (训练日历 | AI 备赛工坊) */}
      <section className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3 flex-wrap">
          <h1 className="font-editorial text-xl sm:text-2xl font-bold text-[#111214]">
            {subtab === 'calendar' ? '训练日历' : 'AI 周期化备赛'}
          </h1>
          <div
            role="tablist"
            aria-label="日历与备赛工坊切换"
            className="inline-flex p-0.5 rounded-xl bg-white border border-[#E5E4DF]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={subtab === 'calendar'}
              onClick={() => setSubtab('calendar')}
              className={`px-3 py-1.5 rounded-lg text-xs transition-colors ${
                subtab === 'calendar'
                  ? 'bg-[#111214] text-white font-semibold'
                  : 'text-[#5E626B] hover:text-[#111214] font-medium'
              }`}
            >
              训练日历
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={subtab === 'studio'}
              onClick={() => setSubtab('studio')}
              className={`px-3 py-1.5 rounded-lg text-xs transition-colors ${
                subtab === 'studio'
                  ? 'bg-[#111214] text-white font-semibold'
                  : 'text-[#5E626B] hover:text-[#111214] font-medium'
              }`}
            >
              AI 备赛工坊
            </button>
          </div>
        </div>

        {subtab === 'calendar' && (
          <div className="flex items-center gap-2 flex-wrap">
            <div className="inline-flex items-center bg-white border border-[#E5E4DF] rounded-xl overflow-hidden text-xs">
              <button
                type="button"
                onClick={() => shiftRange(-1)}
                aria-label="上一周期"
                className="px-2.5 py-1.5 hover:bg-[#FAF9F6] text-[#5E626B]"
              >
                ‹
              </button>
              <span className="px-2.5 py-1.5 font-semibold text-[#111214] num-tabular border-x border-[#F1F0EB]">
                {rangeInfo.label}
              </span>
              <button
                type="button"
                onClick={() => shiftRange(1)}
                aria-label="下一周期"
                className="px-2.5 py-1.5 hover:bg-[#FAF9F6] text-[#5E626B]"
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
              className="px-2.5 py-1.5 rounded-xl bg-white hover:bg-[#FAF9F6] border border-[#E5E4DF] text-xs text-[#5E626B] font-medium"
            >
              今天
            </button>

            <div className="hidden md:inline-flex p-0.5 rounded-xl bg-white border border-[#E5E4DF] text-xs">
              <button
                type="button"
                onClick={() => setCalMode('week')}
                className={`px-3 py-1 rounded-lg transition-colors ${
                  calMode === 'week' ? 'bg-[#111214] text-white font-semibold' : 'text-[#5E626B] hover:text-[#111214]'
                }`}
              >
                周历
              </button>
              <button
                type="button"
                onClick={() => setCalMode('month')}
                className={`px-3 py-1 rounded-lg transition-colors ${
                  calMode === 'month' ? 'bg-[#111214] text-white font-semibold' : 'text-[#5E626B] hover:text-[#111214]'
                }`}
              >
                月历
              </button>
            </div>

            <button
              type="button"
              onClick={() => setScheduleDate(mobileDay || today)}
              className="px-3.5 py-1.5 rounded-xl bg-[#D94E1F] hover:bg-[#BF4117] text-white text-xs font-medium transition-colors"
            >
              + 排入课表
            </button>
          </div>
        )}
      </section>

      {subtab === 'studio' ? (
        <RacePlanView
          profile={profile}
          activePlan={activePlan}
          icuConnected={icuConnected}
          onPlanUpdated={(plan) => {
            onPlanUpdated(plan);
            setSubtab('calendar');
          }}
          onEditWorkoutInCustomForm={onEditWorkoutInCustomForm}
          onOpenPro={onOpenPro}
          onGoConnect={onGoConnect}
        />
      ) : (
        <div className="space-y-4">
          {toast && (
            <div
              className={`px-3.5 py-2.5 rounded-xl text-xs border flex items-center justify-between gap-2 ${
                toast.tone === 'ok'
                  ? 'bg-white border-[#D0CEC7] text-[#111214]'
                  : 'bg-[#FEF2F0] border-[#F5C2B3] text-[#B42318]'
              }`}
            >
              <span>{toast.text}</span>
              <button
                type="button"
                onClick={() => setToast(null)}
                className="text-[#8C9099] hover:text-[#111214] px-1"
                aria-label="关闭提示"
              >
                ✕
              </button>
            </div>
          )}

          {/* Dynamic Adjustment Alert from Active Race Plan */}
          {activePlan?.dynamicAdjustmentAlert && (
            <div className="bg-white border border-[#D94E1F]/35 rounded-2xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs">
              <div className="flex items-start sm:items-center gap-2.5">
                <span className="w-2 h-2 rounded-full bg-[#D94E1F] mt-1 sm:mt-0 shrink-0" />
                <span className="text-[#5E626B] leading-relaxed">
                  <strong className="text-[#111214]">动态调课建议：</strong>
                  {activePlan.dynamicAdjustmentAlert.suggestedAction}
                </span>
              </div>
              <button
                type="button"
                disabled={applyingDynamic}
                onClick={handleApplyDynamicAdjustment}
                className="px-3 py-1.5 rounded-lg bg-[#111214] hover:bg-[#2A2C30] text-white font-medium shrink-0 disabled:opacity-50"
              >
                {applyingDynamic ? '应用中…' : '一键替换（不叠加）'}
              </button>
            </div>
          )}

          {/* Xert-Inspired Weekly Plan-vs-Actual Telemetry Bar */}
          {activeWeekSummary && (
            <section className="bg-white border border-[#E5E4DF] rounded-2xl p-3.5 sm:p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3.5">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 sm:gap-5 flex-1">
                <div>
                  <div className="text-[11px] text-[#8C9099]">周时长（实骑 / 计划）</div>
                  <div className="text-base sm:text-lg font-bold text-[#111214] num-tabular mt-0.5">
                    {(activeWeekSummary.actualSec / 3600).toFixed(1)}h{' '}
                    <span className="text-xs font-normal text-[#8C9099]">
                      / {(activeWeekSummary.plannedSec / 3600).toFixed(1)}h
                    </span>
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-[#8C9099]">周负荷 TSS</div>
                  <div className="text-base sm:text-lg font-bold text-[#111214] num-tabular mt-0.5">
                    {activeWeekSummary.actualTss}{' '}
                    <span className="text-xs font-normal text-[#8C9099]">/ {activeWeekSummary.plannedTss}</span>
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-[#8C9099]">累计做功 kJ</div>
                  <div className="text-base sm:text-lg font-bold text-[#111214] num-tabular mt-0.5">
                    {activeWeekSummary.actualKj.toLocaleString()}{' '}
                    <span className="text-xs font-normal text-[#8C9099]">
                      / {activeWeekSummary.plannedKj.toLocaleString()}
                    </span>
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-[#8C9099]">质量课 · 完成度</div>
                  <div className="text-base sm:text-lg font-bold text-[#111214] num-tabular mt-0.5">
                    {activeWeekSummary.actualQualityCount} / {Math.max(activeWeekSummary.plannedQualityCount, activeWeekSummary.actualQualityCount)}
                    <span className="text-[11px] font-medium text-[#067647] ml-1.5">
                      {activeWeekSummary.totalPlanCount > 0
                        ? `${activeWeekSummary.completedPlanCount}/${activeWeekSummary.totalPlanCount} 课`
                        : '自由周'}
                    </span>
                  </div>
                </div>
              </div>

              {/* 3-Band Strain Composition Bar */}
              <div className="lg:w-60 shrink-0 space-y-1.5 border-t lg:border-t-0 lg:border-l border-[#F1F0EB] pt-3 lg:pt-0 lg:pl-4">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-[#5E626B] font-medium">刺激构成（耐力 · 阈值 · 高强）</span>
                  {payload?.planName && (
                    <span className="text-[#D94E1F] font-medium truncate max-w-[96px]">{payload.planName}</span>
                  )}
                </div>
                <div className="h-2 rounded-full bg-[#F1F0EB] overflow-hidden flex gap-0.5">
                  <div
                    className="bg-[#3B82F6] h-full transition-all"
                    style={{ width: `${activeWeekSummary.strainSplit.lowPct}%` }}
                  />
                  <div
                    className="bg-[#FACC15] h-full transition-all"
                    style={{ width: `${activeWeekSummary.strainSplit.thresholdPct}%` }}
                  />
                  <div
                    className="bg-[#D94E1F] h-full transition-all"
                    style={{ width: `${activeWeekSummary.strainSplit.highPct}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-[11px] text-[#8C9099] num-tabular">
                  <span>耐力 {activeWeekSummary.strainSplit.lowPct}%</span>
                  <span>阈值 {activeWeekSummary.strainSplit.thresholdPct}%</span>
                  <span>高强 {activeWeekSummary.strainSplit.highPct}%</span>
                </div>
              </div>
            </section>
          )}

          {loading && !payload ? (
            <div className="py-16 text-center text-xs text-[#8C9099]">正在加载训练日历…</div>
          ) : (
            <>
              {/* ── MOBILE (< md): 7-Day Thumb Strip + Focused Single-Day Card ── */}
              <div className="md:hidden space-y-3">
                <div className="grid grid-cols-7 gap-1 bg-white border border-[#E5E4DF] rounded-2xl p-1.5">
                  {weekDates.map((ymd, idx) => {
                    const active = ymd === mobileDay;
                    const hasAct = (actsByDate.get(ymd) || []).length > 0;
                    const hasPlan = (plansByDate.get(ymd) || []).some((p) => p.status !== 'completed' && p.status !== 'skipped');
                    return (
                      <button
                        key={ymd}
                        type="button"
                        onClick={() => setMobileDay(ymd)}
                        className={`py-1.5 rounded-xl flex flex-col items-center gap-0.5 transition-colors ${
                          active ? 'bg-[#111214] text-white' : 'text-[#5E626B] active:bg-[#FAF9F6]'
                        }`}
                      >
                        <span className={`text-[10px] ${active ? 'text-white/75' : 'text-[#8C9099]'}`}>
                          {WEEKDAY_ZH[idx].replace('周', '')}
                        </span>
                        <span className="text-xs font-bold num-tabular">{ymd.slice(8)}</span>
                        <span className="flex items-center gap-0.5 h-1.5">
                          {hasAct && <span className="w-1.5 h-1.5 rounded-full bg-[#16A34A]" />}
                          {hasPlan && <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F]" />}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {/* Focused Day Actual Rides */}
                {mobileActs.map((act) => (
                  <button
                    key={act.id}
                    type="button"
                    onClick={() => onSelectActivity(act)}
                    className="w-full text-left bg-white border border-[#ABEFC6] rounded-2xl p-3.5 space-y-2"
                  >
                    <div className="flex items-center justify-between text-xs">
                      <span className="px-2 py-0.5 rounded-md bg-[#ECFDF3] text-[#067647] font-semibold">
                        已完成骑行 ✓
                      </span>
                      <span className="text-[11px] text-[#8C9099]">{ORIGIN_MINI[act.originProvider] || '.FIT'}</span>
                    </div>
                    <div className="font-bold text-sm text-[#111214]">{act.name}</div>
                    <div className="grid grid-cols-3 gap-2 pt-1 text-center bg-[#FAF9F6] rounded-xl p-2 num-tabular">
                      <div>
                        <div className="text-[10px] text-[#8C9099]">NP</div>
                        <div className="text-xs font-bold text-[#111214]">{Math.round(act.npWatts)}W</div>
                      </div>
                      <div>
                        <div className="text-[10px] text-[#8C9099]">TSS</div>
                        <div className="text-xs font-bold text-[#111214]">{Math.round(act.tss)}</div>
                      </div>
                      <div>
                        <div className="text-[10px] text-[#8C9099]">做功</div>
                        <div className="text-xs font-bold text-[#111214]">{Math.round(act.workKj)} kJ</div>
                      </div>
                    </div>
                  </button>
                ))}

                {/* Focused Day Planned Workouts */}
                {mobilePlans.map((entry) => {
                  const cheatOneLiner =
                    entry.workout && entry.workout.blocks?.length
                      ? buildCheatCardSummary(entry.workout, profile.ftp).oneLiner
                      : null;
                  return (
                    <div
                      key={entry.id}
                      className={`bg-white border rounded-2xl p-3.5 space-y-3 ${
                        mobileDay === today ? 'border-[#D94E1F]/50' : 'border-[#E5E4DF]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="px-2 py-0.5 rounded-md bg-[#FFF7F4] border border-[#F5C2B3] text-[#D94E1F] font-medium">
                          {entry.sourceLabel}
                        </span>
                        <span className="text-[#5E626B] num-tabular font-semibold">
                          {formatDuration(entry.durationSec)} · ~{entry.estimatedTss} TSS
                        </span>
                      </div>

                      {entry.lockedForFree ? (
                        <div className="space-y-2">
                          <h3 className="font-editorial text-base font-bold text-[#5E626B]">{entry.title}</h3>
                          <button
                            type="button"
                            onClick={() => onOpenPro('calendar_mobile_plan_lock')}
                            className="w-full py-2.5 rounded-xl bg-[#D94E1F] text-white text-xs font-semibold"
                          >
                            升级 Pro 解锁备赛第 {entry.weekIndex} 周
                          </button>
                        </div>
                      ) : (
                        <>
                          <div>
                            <button
                              type="button"
                              onClick={() => entry.workout && onSelectWorkout(entry.workout)}
                              className="text-left font-editorial text-base font-bold text-[#111214]"
                            >
                              {entry.title}
                            </button>
                            {entry.workout && (
                              <div className="text-xs text-[#5E626B] mt-0.5 num-tabular">
                                目标 NP {Math.round(entry.workout.normalized_power_pct * 100)}% (
                                {Math.round(entry.workout.normalized_power_pct * profile.ftp)}W) · 预计 {entry.estimatedKj} kJ
                              </div>
                            )}
                          </div>

                          {entry.workout && <WorkoutBarChart workout={entry.workout} compact ftp={profile.ftp} />}

                          {cheatOneLiner && (
                            <div className="p-2.5 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-xs text-[#5E626B] num-tabular leading-relaxed">
                              <strong className="text-[#111214]">速记：</strong>
                              {cheatOneLiner}
                            </div>
                          )}

                          {entry.workout && (
                            <div className="grid grid-cols-2 gap-2">
                              <button
                                type="button"
                                onClick={() => setSyncSheetState({ entry, tab: 'export' })}
                                className="py-2.5 rounded-xl bg-[#111214] text-white text-xs font-semibold"
                              >
                                {icuConnected ? '同步码表 (ICU)' : '同步到码表'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setSyncSheetState({ entry, tab: 'cheat' })}
                                className="py-2.5 rounded-xl bg-[#FAF9F6] border border-[#D0CEC7] text-[#111214] text-xs font-semibold"
                              >
                                大字速记卡
                              </button>
                            </div>
                          )}

                          {entry.origin === 'scheduled' && (
                            <div className="flex items-center justify-end gap-2 text-xs pt-1 border-t border-[#F1F0EB]">
                              <button
                                type="button"
                                onClick={() => handleMoveEntry(entry, addDays(entry.date, 1))}
                                className="px-2.5 py-1 rounded-lg bg-[#FAF9F6] border border-[#E5E4DF] text-[#5E626B]"
                              >
                                顺延明天
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteEntry(entry)}
                                className="px-2.5 py-1 rounded-lg bg-[#FEF2F0] border border-[#F5C2B3] text-[#B42318]"
                              >
                                移出日历
                              </button>
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  );
                })}

                {mobileActs.length === 0 && mobilePlans.length === 0 && (
                  <div className="bg-white border border-dashed border-[#D0CEC7] rounded-2xl p-6 text-center space-y-2.5">
                    <div className="text-sm font-semibold text-[#111214] num-tabular">{mobileDay} · 休息 / 自由日</div>
                    <div className="text-xs text-[#8C9099]">随时可从 956 节课表库挑一节排入今天</div>
                    <button
                      type="button"
                      onClick={() => setScheduleDate(mobileDay)}
                      className="px-4 py-2 rounded-xl bg-[#111214] text-white text-xs font-medium"
                    >
                      + 排入课表
                    </button>
                  </div>
                )}

                {mobileNut && (
                  <button
                    type="button"
                    onClick={() => onOpenNutritionDate(mobileDay)}
                    className="w-full text-left bg-white border border-[#E5E4DF] rounded-2xl p-3.5 flex items-center justify-between gap-2 text-xs"
                  >
                    <div>
                      <div className="font-semibold text-[#111214] num-tabular">
                        当日营养目标 · {mobileNut.kcal} kcal
                      </div>
                      <div className="text-[#5E626B] mt-0.5 num-tabular">
                        碳水 {mobileNut.carbLowG}–{mobileNut.carbHighG}g
                        {mobileNut.longRideRuleApplied ? ' · ≥3h 按实做功补碳' : ''}
                      </div>
                    </div>
                    <span className="text-[#D94E1F] font-medium shrink-0">记餐 →</span>
                  </button>
                )}
              </div>

              {/* ── DESKTOP (>= md): 7-Col Draggable Week Grid OR 8-Col Month Grid ── */}
              {calMode === 'week' ? (
                <DndContext sensors={sensors} onDragEnd={handleDragEnd}>
                  <div className="hidden md:grid md:grid-cols-2 xl:grid-cols-7 gap-3">
                    {weekDates.map((ymd, idx) => {
                      const isToday = ymd === today;
                      const dayActs = actsByDate.get(ymd) || [];
                      const dayPlans = plansByDate.get(ymd) || [];
                      const nut = payload?.nutritionByDate?.[ymd];

                      return (
                        <DroppableDayColumn key={ymd} ymd={ymd} weekdayLabel={WEEKDAY_ZH[idx]} isToday={isToday}>
                          <div className="space-y-2.5">
                            <div className="flex items-center justify-between gap-1 pb-2 border-b border-[#F1F0EB]">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span
                                  className={`text-xs font-semibold ${
                                    isToday ? 'text-[#D94E1F]' : 'text-[#111214]'
                                  }`}
                                >
                                  {WEEKDAY_ZH[idx]}
                                </span>
                                <span className="text-xs text-[#8C9099] num-tabular">{ymd.slice(5).replace('-', '/')}</span>
                                {isToday && (
                                  <span className="px-1.5 py-0.5 rounded bg-[#D94E1F] text-white text-[10px] font-semibold">
                                    今日
                                  </span>
                                )}
                              </div>
                              <button
                                type="button"
                                onClick={() => setScheduleDate(ymd)}
                                title={`向 ${ymd} 排入课表`}
                                aria-label={`向 ${ymd} 排入课表`}
                                className="w-6 h-6 rounded-md hover:bg-[#F1F0EB] text-[#8C9099] hover:text-[#111214] text-sm flex items-center justify-center shrink-0"
                              >
                                +
                              </button>
                            </div>

                            {dayActs.map((act) => (
                              <button
                                key={act.id}
                                type="button"
                                onClick={() => onSelectActivity(act)}
                                className="w-full text-left p-2.5 rounded-xl bg-[#ECFDF3]/75 hover:bg-[#ECFDF3] border border-[#ABEFC6] space-y-1 transition-colors"
                              >
                                <div className="flex items-center justify-between gap-1">
                                  <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-[#067647]">
                                    <span className="w-1.5 h-1.5 rounded-full bg-[#16A34A]" />
                                    已实骑
                                  </span>
                                  <span className="text-[10px] text-[#067647] num-tabular font-semibold">
                                    {Math.round(act.tss)} TSS
                                  </span>
                                </div>
                                <div className="text-xs font-semibold text-[#111214] leading-snug line-clamp-2">
                                  {act.name}
                                </div>
                                <div className="text-[11px] text-[#5E626B] num-tabular">
                                  {formatDuration(act.movingSec)} · {Math.round(act.npWatts)}W NP
                                </div>
                                <div className="flex items-center justify-between text-[10px] text-[#067647] pt-0.5">
                                  <span className="px-1.5 py-0.5 rounded bg-white/80 border border-[#ABEFC6]">
                                    {ORIGIN_MINI[act.originProvider] || '.FIT'}
                                  </span>
                                  <span className="num-tabular">{Math.round(act.workKj)} kJ</span>
                                </div>
                              </button>
                            ))}

                            {dayPlans.map((entry) => (
                              <DraggablePlannedCard
                                key={entry.id}
                                entry={entry}
                                ftp={profile.ftp}
                                icuConnected={icuConnected}
                                onSync={(e, tab) => setSyncSheetState({ entry: e, tab })}
                                onMoveDate={handleMoveEntry}
                                onDelete={handleDeleteEntry}
                                onOpenPro={onOpenPro}
                                onOpenDetail={onSelectWorkout}
                              />
                            ))}

                            {dayActs.length === 0 && dayPlans.length === 0 && (
                              <div className="py-6 text-center space-y-2 border border-dashed border-[#E5E4DF] rounded-xl bg-[#FAF9F6]/60">
                                <div className="text-[11px] text-[#8C9099]">休息 / 自由日</div>
                                <button
                                  type="button"
                                  onClick={() => setScheduleDate(ymd)}
                                  className="px-2.5 py-1 rounded-lg bg-white hover:bg-[#F1F0EB] border border-[#E5E4DF] text-[11px] text-[#111214] font-medium"
                                >
                                  + 排入课表
                                </button>
                              </div>
                            )}
                          </div>

                          {nut && (
                            <button
                              type="button"
                              onClick={() => onOpenNutritionDate(ymd)}
                              className="pt-2 border-t border-[#F1F0EB] text-left hover:opacity-80 transition-opacity space-y-0.5"
                            >
                              <div className="flex items-center justify-between text-[10px] num-tabular">
                                <span className="text-[#8C9099]">营养目标</span>
                                <span className="font-semibold text-[#111214]">{nut.kcal} kcal</span>
                              </div>
                              <div className="text-[10px] text-[#5E626B] num-tabular truncate">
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
                <div className="hidden md:block bg-white border border-[#E5E4DF] rounded-2xl overflow-x-auto">
                  <div className="min-w-[780px]">
                    <div className="grid grid-cols-8 border-b border-[#E5E4DF] bg-[#FAF9F6] text-xs font-medium text-[#5E626B]">
                      {WEEKDAY_ZH.map((w) => (
                        <div key={w} className="px-3 py-2">
                          {w}
                        </div>
                      ))}
                      <div className="px-3 py-2 text-[#111214] font-semibold bg-[#F1F0EB]/70">周汇总</div>
                    </div>

                    <div className="grid grid-cols-8 divide-x divide-y divide-[#F1F0EB]">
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
                              const nut = payload?.nutritionByDate?.[ymd];

                              return (
                                <div
                                  key={ymd}
                                  className={`min-h-[104px] p-2 space-y-1.5 ${
                                    isToday
                                      ? 'bg-[#FFF9F7] ring-1 ring-inset ring-[#D94E1F]/35'
                                      : inMonth
                                        ? 'bg-white'
                                        : 'bg-[#FAF9F6]/60'
                                  }`}
                                >
                                  <div className="flex items-center justify-between text-xs num-tabular">
                                    <span
                                      className={
                                        isToday
                                          ? 'px-1.5 py-0.5 rounded bg-[#D94E1F] text-white font-semibold text-[11px]'
                                          : inMonth
                                            ? 'text-[#111214] font-medium'
                                            : 'text-[#8C9099]'
                                      }
                                    >
                                      {ymd.endsWith('-01') ? ymd.slice(5).replace('-', '/') : Number(ymd.slice(8))}
                                    </span>
                                    <div className="flex items-center gap-1">
                                      {nut && <span className="text-[10px] text-[#8C9099]">{nut.kcal}</span>}
                                      <button
                                        type="button"
                                        onClick={() => setScheduleDate(ymd)}
                                        aria-label={`排入 ${ymd}`}
                                        className="w-5 h-5 rounded hover:bg-[#F1F0EB] text-[#8C9099] hover:text-[#111214] flex items-center justify-center text-xs"
                                      >
                                        +
                                      </button>
                                    </div>
                                  </div>

                                  <div className="space-y-1">
                                    {dayActs.slice(0, 2).map((act) => (
                                      <button
                                        key={act.id}
                                        type="button"
                                        onClick={() => onSelectActivity(act)}
                                        className="w-full text-left px-1.5 py-1 rounded bg-[#ECFDF3] border border-[#ABEFC6] text-[11px] text-[#067647] truncate font-medium"
                                      >
                                        ✓ {act.name}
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
                                              : p.workout && setSyncSheetState({ entry: p, tab: 'export' })
                                          }
                                          className="w-full text-left px-1.5 py-1 rounded bg-[#FFF7F4] border border-[#F5C2B3] hover:border-[#D94E1F] text-[11px] text-[#111214] truncate font-medium"
                                        >
                                          ▸ {p.title}
                                        </button>
                                      ))}
                                  </div>
                                </div>
                              );
                            })}

                            {/* 8th Column: Weekly Summary */}
                            <div
                              className={`min-h-[104px] p-2.5 flex flex-col justify-between ${
                                isCurWeek ? 'bg-[#FFF9F7]' : 'bg-[#FAF9F6]'
                              }`}
                            >
                              <div className="space-y-0.5 num-tabular">
                                <div
                                  className={`text-[11px] font-semibold ${
                                    isCurWeek ? 'text-[#D94E1F]' : 'text-[#111214]'
                                  }`}
                                >
                                  {isCurWeek ? '本周汇总' : `${row.weekStart.slice(5)} 周`}
                                </div>
                                <div className="text-xs font-bold text-[#111214]">
                                  {((wkSum?.actualSec || 0) / 3600).toFixed(1)} /{' '}
                                  {((wkSum?.plannedSec || 0) / 3600).toFixed(1)}h
                                </div>
                                <div className="text-[11px] text-[#5E626B]">
                                  {wkSum?.actualTss || 0} / {wkSum?.plannedTss || 0} TSS
                                </div>
                                <div className="text-[10px] text-[#8C9099]">
                                  {(wkSum?.actualKj || 0).toLocaleString()} kJ
                                </div>
                              </div>
                              <div className="h-1.5 rounded-full bg-[#E5E4DF] overflow-hidden mt-2">
                                <div
                                  className={`h-full ${isCurWeek ? 'bg-[#D94E1F]' : 'bg-[#111214]'}`}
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

              <div className="hidden md:flex items-center justify-between text-[11px] text-[#8C9099] px-1">
                <span>提示：桌面端可拖动独立排课卡片左上角 ⋮⋮ 改期到任意日期；点击营养目标可直达当日记餐。</span>
                <span>未连 ICU 亦可直接用 .FIT V2 / 码表速记卡</span>
              </div>
            </>
          )}
        </div>
      )}

      {/* Schedule from 956-Workout Library Picker */}
      <ScheduleWorkoutDialog
        open={scheduleDate !== null}
        targetDate={scheduleDate || today}
        ftp={profile.ftp}
        workouts={workouts}
        isFavorite={isFavorite}
        busy={mutating}
        onClose={() => setScheduleDate(null)}
        onPickWorkout={handleSchedulePick}
      />

      {/* Unified SyncToDeviceSheet + Cheat Card */}
      <SyncToDeviceSheet
        open={syncSheetState !== null}
        workout={syncSheetState?.entry.workout || null}
        ftp={profile.ftp}
        defaultDate={syncSheetState?.entry.date}
        initialTab={syncSheetState?.tab || 'export'}
        icuConnected={icuConnected}
        onClose={() => setSyncSheetState(null)}
        onGoConnect={onGoConnect}
        onIcuSynced={async (dateYmd, eventId) => {
          if (syncSheetState?.entry.origin === 'scheduled' && eventId) {
            await apiClient
              .updateCalendarItem(syncSheetState.entry.id, { icuSyncedWorkoutId: eventId })
              .catch(() => {});
          }
          setToast({ tone: 'ok', text: `已写入 ${dateYmd} Intervals.icu 日历` });
          void loadCalendar();
        }}
        onExported={(format) => {
          if (syncSheetState?.entry.origin === 'scheduled') {
            void apiClient.updateCalendarItem(syncSheetState.entry.id, { lastExportedFormat: format }).catch(() => {});
          }
        }}
      />
    </div>
  );
}
