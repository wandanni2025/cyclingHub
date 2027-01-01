import { useEffect, useId, useRef, useState } from 'react';
import type { WellnessSnapshot } from '../types';
import type { TrainingLoadMetrics } from '../utils/coachOpeningHook';
import { apiClient } from '../services/apiClient';
import { analytics } from '../services/analytics';
import { useI18n } from '../i18n';
import {
  safeCloseDialog,
  safeShowModal,
  useDialogCompatOutsideDismiss,
} from '../utils/dialogCompat';

interface WellnessStatusModalProps {
  open: boolean;
  todayYmd: string;
  wellnessRecent: WellnessSnapshot[];
  load: TrainingLoadMetrics;
  statusLabel: string;
  statusWarn?: boolean;
  icuConnected?: boolean;
  onClose: () => void;
  onWellnessUpdated?: (items: WellnessSnapshot[]) => void;
}

export function WellnessStatusModal({
  open,
  todayYmd,
  wellnessRecent,
  load,
  statusLabel,
  statusWarn = false,
  onClose,
  onWellnessUpdated,
}: WellnessStatusModalProps) {
  const { pick } = useI18n();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const sleepId = useId();
  const hrvId = useId();
  const rhrId = useId();

  useDialogCompatOutsideDismiss(dialogRef, open, onClose);

  const todaySnap = wellnessRecent.find((w) => w?.date === todayYmd);
  const [sleepStr, setSleepStr] = useState('');
  const [hrvStr, setHrvStr] = useState('');
  const [rhrStr, setRhrStr] = useState('');
  const [saving, setSaving] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open) {
      setSleepStr(
        typeof todaySnap?.sleepHours === 'number' && todaySnap.sleepHours > 0
          ? String(Math.round(todaySnap.sleepHours * 10) / 10)
          : ''
      );
      setHrvStr(
        typeof todaySnap?.hrv === 'number' && todaySnap.hrv > 0
          ? String(Math.round(todaySnap.hrv))
          : ''
      );
      setRhrStr(
        typeof todaySnap?.restingHr === 'number' && todaySnap.restingHr > 0
          ? String(Math.round(todaySnap.restingHr))
          : ''
      );
      setErrMsg(null);
      safeShowModal(el);
    } else {
      safeCloseDialog(el);
    }
  }, [open, todaySnap?.hrv, todaySnap?.restingHr, todaySnap?.sleepHours, todayYmd]);

  const recentRows = [...wellnessRecent]
    .filter(
      (w) =>
        w &&
        ((typeof w.sleepHours === 'number' && w.sleepHours > 0) ||
          (typeof w.hrv === 'number' && w.hrv > 0) ||
          (typeof w.restingHr === 'number' && w.restingHr > 0))
    )
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 7);

  const recentLoadRows =
    recentRows.length === 0
      ? [...wellnessRecent]
          .filter((w) => w && typeof w.ctl === 'number' && w.ctl > 0)
          .sort((a, b) => b.date.localeCompare(a.date))
          .slice(0, 5)
      : [];

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    const parseOpt = (raw: string, min: number, max: number, round10 = false) => {
      const s = raw.trim();
      if (!s) return null;
      const n = Number(s);
      if (!Number.isFinite(n) || n < min || n > max) return undefined;
      return round10 ? Math.round(n * 10) / 10 : Math.round(n);
    };
    const sleepVal = parseOpt(sleepStr, 0.5, 20, true);
    const hrvVal = parseOpt(hrvStr, 5, 300);
    const rhrVal = parseOpt(rhrStr, 25, 160);
    if (sleepVal === undefined || hrvVal === undefined || rhrVal === undefined) {
      setErrMsg(pick('请输入合理的睡眠、HRV 或静息心率数值', 'Please enter valid biometric numbers'));
      return;
    }

    setSaving(true);
    setErrMsg(null);
    try {
      const res = await apiClient.saveWellnessSnapshot({
        date: todayYmd,
        sleepHours: sleepVal,
        hrv: hrvVal,
        restingHr: rhrVal,
      });
      analytics.track('wellness_today_save', {
        hasSleep: sleepVal !== null,
        hasHrv: hrvVal !== null,
        hasRhr: rhrVal !== null,
      });
      if (Array.isArray(res.wellnessRecent)) {
        onWellnessUpdated?.(res.wellnessRecent);
      }
      onClose();
    } catch (err: unknown) {
      const msg = (err as { message?: string })?.message;
      setErrMsg(msg || pick('保存失败，请稍后重试', 'Failed to save'));
    } finally {
      setSaving(false);
    }
  };

  if (!open) return null;

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as any)}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose();
      }}
      className="m-auto w-[calc(100%-2rem)] max-w-md rounded-[22px] bg-white p-0 text-[#18181B] shadow-2xl backdrop:bg-black/35"
    >
      <div className="p-5 sm:p-6 space-y-5">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <h2 id={titleId} className="text-base font-semibold text-[#18181B]">
              {pick('今日状态', 'Body Status')}
            </h2>
            <span
              className={`px-2 py-0.5 rounded-md text-[11px] font-medium ${
                statusWarn
                  ? 'bg-[#FFF4F0] text-[#D94E1F]'
                  : 'bg-[#F4F4F0] text-[#52525B]'
              }`}
            >
              {statusLabel}
            </span>
            <span className="text-xs text-[#A1A1AA] num-tabular">{todayYmd.slice(5)}</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={pick('关闭', 'Close')}
            className="h-8 w-8 rounded-xl inline-flex items-center justify-center text-[#A1A1AA] hover:text-[#18181B] hover:bg-[#F5F5F2] transition-colors"
          >
            ✕
          </button>
        </div>

        {load.hasEnoughLoadHistory && (
          <div className="grid grid-cols-3 gap-2.5">
            <div className="rounded-xl bg-[#F7F7F5] px-3.5 py-2.5">
              <div className="text-[11px] text-[#8A8A93]">{pick('体能 CTL', 'Fitness CTL')}</div>
              <div className="mt-1 text-lg font-bold text-[#18181B] num-tabular leading-none">
                {load.ctl}
              </div>
            </div>
            <div className="rounded-xl bg-[#F7F7F5] px-3.5 py-2.5">
              <div className="text-[11px] text-[#8A8A93]">{pick('疲劳 ATL', 'Fatigue ATL')}</div>
              <div className="mt-1 text-lg font-bold text-[#18181B] num-tabular leading-none">
                {load.atl}
              </div>
            </div>
            <div className="rounded-xl bg-[#F7F7F5] px-3.5 py-2.5">
              <div className="text-[11px] text-[#8A8A93]">{pick('状态 TSB', 'Form TSB')}</div>
              <div
                className={`mt-1 text-lg font-bold num-tabular leading-none ${
                  statusWarn ? 'text-[#D94E1F]' : 'text-[#18181B]'
                }`}
              >
                {load.tsb >= 0 ? `+${load.tsb}` : load.tsb}
              </div>
            </div>
          </div>
        )}

        <form onSubmit={handleSave} className="space-y-3.5">
          <div className="grid grid-cols-3 gap-2.5">
            <div className="space-y-1.5">
              <label htmlFor={sleepId} className="block text-xs text-[#71717A]">
                {pick('睡眠 (h)', 'Sleep (h)')}
              </label>
              <input
                id={sleepId}
                type="text"
                inputMode="decimal"
                value={sleepStr}
                onChange={(e) => setSleepStr(e.target.value)}
                placeholder="7.5"
                className="field w-full h-10 px-3 rounded-xl text-[16px] sm:text-sm num-tabular"
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor={hrvId} className="block text-xs text-[#71717A]">
                HRV (ms)
              </label>
              <input
                id={hrvId}
                type="text"
                inputMode="numeric"
                value={hrvStr}
                onChange={(e) => setHrvStr(e.target.value)}
                placeholder="55"
                className="field w-full h-10 px-3 rounded-xl text-[16px] sm:text-sm num-tabular"
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor={rhrId} className="block text-xs text-[#71717A]">
                {pick('静息心率', 'Resting HR')}
              </label>
              <input
                id={rhrId}
                type="text"
                inputMode="numeric"
                value={rhrStr}
                onChange={(e) => setRhrStr(e.target.value)}
                placeholder="48"
                className="field w-full h-10 px-3 rounded-xl text-[16px] sm:text-sm num-tabular"
              />
            </div>
          </div>

          {errMsg && (
            <div className="rounded-xl bg-[#FEF2F0] px-3 py-2 text-xs text-[#B42318]">{errMsg}</div>
          )}

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="btn-surface h-9 px-4 rounded-xl text-xs font-medium"
            >
              {pick('取消', 'Cancel')}
            </button>
            <button
              type="submit"
              disabled={saving}
              className="btn-primary h-9 px-4 rounded-xl text-xs font-medium disabled:opacity-45"
            >
              {saving ? pick('保存中…', 'Saving…') : pick('保存', 'Save')}
            </button>
          </div>
        </form>

        {recentRows.length > 0 ? (
          <div className="space-y-1.5 pt-1 border-t border-[#EFEFED]">
            {recentRows.map((row) => {
              const parts: string[] = [];
              if (typeof row.sleepHours === 'number' && row.sleepHours > 0) {
                parts.push(
                  pick(
                    `睡 ${(Math.round(row.sleepHours * 10) / 10).toString()}h`,
                    `Sleep ${(Math.round(row.sleepHours * 10) / 10).toString()}h`
                  )
                );
              }
              if (typeof row.hrv === 'number' && row.hrv > 0) {
                parts.push(`HRV ${Math.round(row.hrv)}`);
              }
              if (typeof row.restingHr === 'number' && row.restingHr > 0) {
                parts.push(
                  pick(`静息 ${Math.round(row.restingHr)}`, `RHR ${Math.round(row.restingHr)}`)
                );
              }
              return (
                <div
                  key={row.date}
                  className="flex items-center justify-between text-xs py-1 num-tabular"
                >
                  <span className="text-[#8A8A93]">{row.date.slice(5)}</span>
                  <span className="text-[#27272A]">{parts.join(' · ')}</span>
                </div>
              );
            })}
          </div>
        ) : recentLoadRows.length >= 2 ? (
          <div className="space-y-1.5 pt-1 border-t border-[#EFEFED]">
            {recentLoadRows.map((row) => {
              const c = Math.round(row.ctl || 0);
              const a = Math.round(row.atl || 0);
              const t = Math.round((row.ctl || 0) - (row.atl || 0));
              return (
                <div
                  key={row.date}
                  className="flex items-center justify-between text-xs py-1 num-tabular"
                >
                  <span className="text-[#8A8A93]">{row.date.slice(5)}</span>
                  <span className="text-[#27272A]">
                    CTL {c} · ATL {a} · TSB {t >= 0 ? `+${t}` : t}
                  </span>
                </div>
              );
            })}
          </div>
        ) : null}
      </div>
    </dialog>
  );
}
