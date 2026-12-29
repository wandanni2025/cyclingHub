import { useEffect, useMemo, useRef, useState } from 'react';
import { formatDuration, type Workout } from '../types';
import { WorkoutBarChart } from './WorkoutBarChart';

interface ScheduleWorkoutDialogProps {
  open: boolean;
  targetDate: string;
  ftp: number;
  workouts: Workout[];
  isFavorite: (id: string) => boolean;
  busy?: boolean;
  onClose: () => void;
  onPickWorkout: (workout: Workout, targetDate: string) => Promise<void> | void;
}

const CATEGORY_PILLS: Array<{ id: string; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'favorites', label: '我的收藏' },
  { id: 'custom', label: '自建课表' },
  { id: 'recovery', label: '恢复' },
  { id: 'endurance', label: '有氧 Z2' },
  { id: 'sweetspot', label: '甜区' },
  { id: 'threshold', label: '阈值' },
  { id: 'vo2max', label: 'VO2max' },
];

export function ScheduleWorkoutDialog({
  open,
  targetDate,
  ftp,
  workouts,
  isFavorite,
  busy = false,
  onClose,
  onPickWorkout,
}: ScheduleWorkoutDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState('');
  const [cat, setCat] = useState('all');
  const [dateInput, setDateInput] = useState(targetDate);
  const [pickingId, setPickingId] = useState<string | null>(null);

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
      <div className="bg-white border border-[#E5E4DF] rounded-2xl shadow-2xl overflow-hidden max-h-[88dvh] flex flex-col">
        <div className="px-4 sm:px-5 py-3.5 border-b border-[#E5E4DF] flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <h2 id="sched-dialog-title" className="font-editorial text-base sm:text-lg font-bold text-[#111214]">
              排入训练课表
            </h2>
            <p className="text-[11px] text-[#8C9099] mt-0.5">
              从 {workouts.length} 节结构化课表 / 收藏 / 自建课表一键排入 CyclingHub 原生日历
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <input
              type="date"
              value={dateInput}
              onChange={(e) => setDateInput(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg bg-[#FAF9F6] border border-[#E5E4DF] text-xs text-[#111214] num-tabular focus:outline-none focus:border-[#111214]"
            />
            <button
              type="button"
              onClick={() => dialogRef.current?.close()}
              aria-label="关闭排课窗口"
              className="w-8 h-8 rounded-lg hover:bg-[#F6F6F3] text-[#8C9099] hover:text-[#111214] flex items-center justify-center"
            >
              ✕
            </button>
          </div>
        </div>

        <div className="px-4 sm:px-5 py-3 border-b border-[#F1F0EB] space-y-2.5 shrink-0 bg-[#FAF9F6]">
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索甜区、阈值、VO2max、爬坡、Z2、恢复…"
            className="w-full px-3.5 py-2 rounded-xl bg-white border border-[#E5E4DF] text-xs text-[#111214] placeholder-[#8C9099] focus:outline-none focus:border-[#111214]"
          />
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
            {CATEGORY_PILLS.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setCat(p.id)}
                className={`px-2.5 py-1 rounded-full text-[11px] border whitespace-nowrap shrink-0 transition-colors ${
                  cat === p.id
                    ? 'bg-[#111214] border-[#111214] text-white font-medium'
                    : 'bg-white border-[#E5E4DF] text-[#5E626B] hover:border-[#BDBAB0]'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
          {filtered.length === 0 ? (
            <div className="sm:col-span-2 py-12 text-center text-xs text-[#8C9099]">
              没有匹配的课表，试试切换分类或清空搜索词
            </div>
          ) : (
            filtered.map((w) => {
              const ifv = w.normalized_power_pct || 0.7;
              const estTss = Math.round((w.duration_seconds * ifv * ifv) / 36);
              const isPicking = pickingId === w.id;
              return (
                <div
                  key={w.id}
                  className="p-3 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] flex flex-col justify-between gap-2.5"
                >
                  <div className="space-y-1.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="text-xs font-bold text-[#111214] leading-snug line-clamp-1">{w.name}</div>
                      <span className="text-[11px] text-[#5E626B] num-tabular shrink-0">
                        {formatDuration(w.duration_seconds)}
                      </span>
                    </div>
                    <WorkoutBarChart workout={w} compact ftp={ftp} />
                    <div className="text-[11px] text-[#5E626B] num-tabular flex items-center justify-between">
                      <span>
                        NP {Math.round(ifv * 100)}% ({Math.round(ifv * ftp)}W)
                      </span>
                      <span>约 {estTss} TSS</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={busy || isPicking}
                    onClick={async () => {
                      setPickingId(w.id);
                      try {
                        await onPickWorkout(w, dateInput);
                      } finally {
                        setPickingId(null);
                      }
                    }}
                    className="w-full py-1.5 rounded-lg bg-[#111214] hover:bg-[#2A2C30] text-white text-xs font-medium disabled:opacity-50"
                  >
                    {isPicking ? '排入中…' : `排入 ${dateInput.slice(5)}`}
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
