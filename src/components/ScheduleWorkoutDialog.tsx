import { useEffect, useMemo, useRef, useState } from 'react';
import { formatDuration, type ScheduledWorkoutItem, type Workout } from '../types';
import { findScheduledWorkoutOnDate } from '../utils/scheduledWorkoutDedup';
import { useI18n, localizeWorkoutName } from '../i18n';
import { analytics } from '../services/analytics';
import { WorkoutBarChart } from './WorkoutBarChart';

interface ScheduleWorkoutDialogProps {
  open: boolean;
  targetDate: string;
  ftp: number;
  workouts: Workout[];
  scheduledWorkouts?: ScheduledWorkoutItem[];
  isFavorite: (id: string) => boolean;
  busy?: boolean;
  onClose: () => void;
  onPickWorkout: (workout: Workout, targetDate: string) => Promise<void> | void;
}

const CATEGORY_PILLS: Array<{ id: string; zh: string; en: string }> = [
  { id: 'all', zh: '全部', en: 'All' },
  { id: 'favorites', zh: '我的收藏', en: 'Favorites' },
  { id: 'custom', zh: '自建课表', en: 'Custom' },
  { id: 'recovery', zh: '恢复', en: 'Recovery' },
  { id: 'endurance', zh: '有氧 Z2', en: 'Endurance Z2' },
  { id: 'sweetspot', zh: '甜区', en: 'Sweet Spot' },
  { id: 'threshold', zh: '阈值', en: 'Threshold' },
  { id: 'vo2max', zh: 'VO2max', en: 'VO2max' },
];

export function ScheduleWorkoutDialog({
  open,
  targetDate,
  ftp,
  workouts,
  scheduledWorkouts = [],
  isFavorite,
  busy = false,
  onClose,
  onPickWorkout,
}: ScheduleWorkoutDialogProps) {
  const { locale, isEn, pick } = useI18n();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState('');
  const [cat, setCat] = useState('all');
  const [dateInput, setDateInput] = useState(targetDate);
  const [pickingId, setPickingId] = useState<string | null>(null);
  const lastTrackedQueryRef = useRef('');

  useEffect(() => {
    setDateInput(targetDate);
  }, [targetDate]);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open) {
      if (!dlg.open) {
        try {
          dlg.showModal();
        } catch {
          // ignore
        }
      }
    } else if (dlg.open) {
      dlg.close();
    }
  }, [open]);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    const onNativeClose = () => onClose();
    dlg.addEventListener('close', onNativeClose);

    const hasClosedBy = typeof HTMLDialogElement !== 'undefined' && 'closedBy' in HTMLDialogElement.prototype;
    const onBackdropClick = (e: MouseEvent) => {
      if (hasClosedBy || e.target !== dlg) return;
      const r = dlg.getBoundingClientRect();
      const inside = r.top <= e.clientY && e.clientY <= r.top + r.height && r.left <= e.clientX && e.clientX <= r.left + r.width;
      if (!inside) dlg.close();
    };
    dlg.addEventListener('click', onBackdropClick);
    return () => {
      dlg.removeEventListener('close', onNativeClose);
      dlg.removeEventListener('click', onBackdropClick);
    };
  }, [onClose]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return workouts
      .filter((w) => {
        if (cat === 'favorites' && !isFavorite(w.id)) return false;
        if (cat === 'custom' && w.source !== 'custom') return false;
        if (
          cat !== 'all' &&
          cat !== 'favorites' &&
          cat !== 'custom' &&
          w.category !== cat &&
          !(w.tags || []).some((t) => t.toLowerCase().includes(cat))
        ) {
          return false;
        }
        if (!q) return true;
        return (
          w.name.toLowerCase().includes(q) ||
          (w.description || '').toLowerCase().includes(q) ||
          (w.tags || []).some((t) => t.toLowerCase().includes(q))
        );
      })
      .slice(0, 36);
  }, [workouts, query, cat, isFavorite]);

  useEffect(() => {
    if (!open) return;
    const q = query.trim();
    if (!q || q === lastTrackedQueryRef.current) return;
    const t = window.setTimeout(() => {
      lastTrackedQueryRef.current = q;
      analytics.track('schedule_dialog_search', {
        query: q.slice(0, 36),
        queryLen: q.length,
        resultCount: filtered.length,
      });
    }, 550);
    return () => window.clearTimeout(t);
  }, [open, query, filtered.length]);

  if (!open) {
    return <dialog ref={dialogRef} {...({ closedby: 'any' } as any)} className="hidden" />;
  }

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as any)}
      aria-labelledby="sched-dialog-title"
      className="m-auto w-[min(740px,calc(100vw-16px))] max-h-[88dvh] p-0 bg-transparent border-0 overflow-visible"
    >
      <div className="bg-white rounded-[22px] shadow-2xl overflow-hidden max-h-[88dvh] flex flex-col">
        <div className="px-5 py-4 border-b border-[#F2F2EE] flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <h2 id="sched-dialog-title" className="font-editorial text-base sm:text-lg font-bold text-[#18181B]">
              {pick('排入训练课表', 'Schedule Workout')}
            </h2>
            <p className="text-[11px] text-[#A1A1AA] mt-0.5">
              {pick(
                `从 ${workouts.length} 节结构化课表 / 收藏 / 自建课表排入日历`,
                `Pick from ${workouts.length} structured, favorite, or custom workouts`
              )}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <input
              type="date"
              value={dateInput}
              onChange={(e) => {
                if (e.target.value) {
                  analytics.track('schedule_dialog_date_change', { date: e.target.value });
                }
                setDateInput(e.target.value);
              }}
              className="field px-2.5 py-1.5 rounded-lg text-xs num-tabular"
            />
            <button
              type="button"
              onClick={() => dialogRef.current?.close()}
              aria-label={pick('关闭排课窗口', 'Close schedule dialog')}
              className="w-8 h-8 rounded-lg hover:bg-[#F5F5F2] text-[#A1A1AA] hover:text-[#18181B] flex items-center justify-center"
            >
              ✕
            </button>
          </div>
        </div>

        <div className="px-5 py-3 border-b border-[#F2F2EE] space-y-2.5 shrink-0 bg-[#F7F7F5]">
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={pick(
              '搜索甜区、阈值、VO2max、爬坡、Z2、恢复…',
              'Search Sweet Spot, Threshold, VO2max, Climbing, Z2, Recovery…'
            )}
            className="w-full px-3.5 py-2 rounded-xl bg-white text-xs text-[#18181B] placeholder-[#A1A1AA] focus:outline-none focus:ring-1 focus:ring-[#18181B]/25"
          />
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5">
            {CATEGORY_PILLS.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => {
                  if (cat !== p.id) {
                    analytics.track('schedule_dialog_category_select', { category: p.id });
                  }
                  setCat(p.id);
                }}
                className={`px-2.5 py-1 rounded-full text-[11px] whitespace-nowrap shrink-0 ${
                  cat === p.id ? 'chip-selected' : 'chip-selectable'
                }`}
              >
                {isEn ? p.en : p.zh}
              </button>
            ))}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
          {filtered.length === 0 ? (
            <div className="sm:col-span-2 py-12 text-center text-xs text-[#A1A1AA]">
              {pick(
                '没有匹配的课表，试试切换分类或清空搜索词',
                'No matching workouts — try another category or clear your search'
              )}
            </div>
          ) : (
            filtered.map((w) => {
              const ifv = w.normalized_power_pct || 0.7;
              const estTss = Math.round((w.duration_seconds * ifv * ifv) / 36);
              const isPicking = pickingId === w.id;
              const alreadyScheduled = Boolean(findScheduledWorkoutOnDate(scheduledWorkouts, dateInput, w));
              return (
                <div
                  key={w.id}
                  className="p-3.5 rounded-2xl bg-[#F7F7F5] flex flex-col justify-between gap-2.5"
                >
                  <div className="space-y-1.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="text-xs font-semibold text-[#18181B] leading-snug line-clamp-1">
                        {localizeWorkoutName(w.name, locale)}
                      </div>
                      <span className="text-[11px] text-[#71717A] num-tabular shrink-0">
                        {formatDuration(w.duration_seconds, locale)}
                      </span>
                    </div>
                    <WorkoutBarChart workout={w} compact ftp={ftp} />
                    <div className="text-[11px] text-[#71717A] num-tabular flex items-center justify-between">
                      <span>
                        NP {Math.round(ifv * 100)}% ({Math.round(ifv * ftp)}W)
                      </span>
                      <span>{pick(`约 ${estTss} TSS`, `~${estTss} TSS`)}</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={busy || isPicking}
                    onClick={async () => {
                      analytics.track('schedule_dialog_pick', {
                        workoutId: w.id,
                        category: cat,
                        date: dateInput,
                      });
                      setPickingId(w.id);
                      try {
                        await onPickWorkout(w, dateInput);
                      } finally {
                        setPickingId(null);
                      }
                    }}
                    className={`w-full py-1.5 rounded-lg text-xs font-medium disabled:opacity-50 transition-colors ${
                      alreadyScheduled
                        ? 'bg-[#EEF6F0] text-[#15803D] hover:bg-[#E2EFE6]'
                        : 'btn-surface bg-white hover:bg-[#ECECE7]'
                    }`}
                  >
                    {isPicking
                      ? pick('排入中…', 'Scheduling…')
                      : alreadyScheduled
                        ? pick('✓ 当日已排入', '✓ Scheduled')
                        : pick(`排入 ${dateInput.slice(5)}`, `Schedule ${dateInput.slice(5)}`)}
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>
    </dialog>
  );
}
