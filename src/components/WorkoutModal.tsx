import { useState, useMemo, useEffect } from 'react';
import { Workout, formatDuration, getIntensityLevel, expandBlocks } from '../types';
import { WorkoutBarChart, ZoneDistribution } from './WorkoutBarChart';
import { BlockList } from './BlockList';
import { syncToIntervals } from '../services/intervalsSync';
import { hydrateWorkoutDetail } from '../services/workoutCatalog';
import { downloadWorkoutFit, downloadWorkoutZwo } from '../services/workoutExport';
import { analytics } from '../services/analytics';
import { ConfirmDialog } from './ConfirmDialog';

function toLocalDateString(d: Date): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

interface WorkoutModalProps {
  workout: Workout;
  ftp: number;
  icuConnected?: boolean;
  onClose: () => void;
  isFavorite: boolean;
  onToggleFavorite: (id: string) => void;
  onCopyAndEdit?: (workout: Workout) => void;
  onGoConnect?: () => void;
}

export function WorkoutModal({
  workout,
  ftp,
  icuConnected = false,
  onClose,
  isFavorite,
  onToggleFavorite,
  onCopyAndEdit,
  onGoConnect,
}: WorkoutModalProps) {
  const [hydrated, setHydrated] = useState<Workout>(workout);
  const [loadingDetail, setLoadingDetail] = useState(workout.blocks.length === 0);
  const [syncing, setSyncing] = useState(false);
  const [syncDate, setSyncDate] = useState(toLocalDateString(new Date()));
  const [confirmDate, setConfirmDate] = useState<string | null>(null);
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error'; details?: string[] } | null>(null);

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

  const executeConfirmedSync = async () => {
    if (!confirmDate) return;
    setSyncing(true);
    setToast(null);
    try {
      const res = await syncToIntervals(hydrated, ftp, confirmDate, true);
      const v = res.verification;
      analytics.track('workout_icu_sync', {
        workoutId: hydrated.id,
        date: confirmDate,
        ok: true,
        allPctFtp: Boolean(v.allStepsUsePctFtp),
        surface: 'workout_modal',
      });
      setToast({
        message: `已按原生 %FTP 写入 Intervals.icu（${confirmDate}）`,
        type: 'success',
        details: [
          `回读校验：${v.allStepsUsePctFtp ? '%FTP 单位完整保留' : '单位待查'} · ${v.movingTimeMatches ? '时长一致' : '时长偏差'} · ${v.zoneTimesPopulated ? '功率图已解析' : '请在 ICU 刷新确认图形'}`,
          ...(v.warnings || []),
        ],
      });
      setConfirmDate(null);
    } catch (err: any) {
      analytics.track('workout_icu_sync', {
        workoutId: hydrated.id,
        date: confirmDate,
        ok: false,
        surface: 'workout_modal',
      });
      setToast({ message: `同步失败: ${err.message}`, type: 'error' });
      setConfirmDate(null);
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" onClick={onClose}>
      <div className="absolute inset-0 bg-[#111214]/40 backdrop-blur-[3px]" />

      <div
        className="relative w-full max-w-2xl max-h-[90vh] bg-white border border-[#E5E4DF] rounded-2xl shadow-2xl overflow-hidden flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-6 pt-5 pb-4 border-b border-[#E5E4DF]">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <h2 className="text-xl font-bold text-[#111214] truncate tracking-tight">{hydrated.name}</h2>
              <div className="flex items-center gap-3 mt-1.5 text-xs text-[#5E626B] flex-wrap num-tabular">
                <span>{formatDuration(hydrated.duration_seconds)}</span>
                <span className="capitalize">{intensity}</span>
                <span>
                  NP <strong className="text-[#111214]">{Math.round(hydrated.normalized_power_pct * 100)}%</strong> ({npWatts}W)
                </span>
                <span className="px-2 py-0.5 bg-[#F6F6F3] border border-[#E5E4DF] text-[#111214] text-[11px] rounded-md">
                  原生 %FTP 下发
                </span>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                onClick={() => onToggleFavorite(hydrated.id)}
                className={`w-8 h-8 flex items-center justify-center rounded-lg transition-colors ${
                  isFavorite
                    ? 'text-[#D94E1F] bg-[#FAF9F6]'
                    : 'text-[#8C9099] hover:text-[#111214] hover:bg-[#F6F6F3]'
                }`}
                title={isFavorite ? '取消收藏' : '收藏'}
              >
                ★
              </button>
              <button
                onClick={onClose}
                className="w-8 h-8 flex items-center justify-center rounded-lg hover:bg-[#F6F6F3] text-[#8C9099] hover:text-[#111214] transition-colors"
                aria-label="关闭"
              >
                ✕
              </button>
            </div>
          </div>

          {hydrated.description && (
            <p className="mt-3 text-sm text-[#5E626B] leading-relaxed">{hydrated.description}</p>
          )}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
          <div>
            <h4 className="text-xs font-semibold uppercase tracking-wider text-[#5E626B] mb-2">训练功率概览</h4>
            <WorkoutBarChart workout={hydrated} ftp={ftp} showDuration />
          </div>

          {loadingDetail ? (
            <div className="py-6 text-center text-sm text-[#8C9099]">正在加载完整功率段详情…</div>
          ) : (
            <>
              <ZoneDistribution workout={hydrated} ftp={ftp} />
              <BlockList workout={hydrated} ftp={ftp} />
            </>
          )}

          {toast && (
            <div
              className={`p-3.5 rounded-xl text-xs space-y-1 border ${
                toast.type === 'success'
                  ? 'bg-[#FAF9F6] text-[#111214] border-[#D0CEC7]'
                  : 'bg-[#FEF2F0] text-[#B42318] border-[#F5C2B3]'
              }`}
            >
              <div className="font-semibold">{toast.message}</div>
              {toast.details?.map((line, idx) => (
                <div key={idx} className="text-[11px] text-[#5E626B]">
                  {line}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-[#E5E4DF] bg-[#FAF9F6] flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={loadingDetail}
              onClick={() => {
                analytics.track('workout_zwo_download', {
                  workoutId: hydrated.id,
                  category: hydrated.category,
                  format: 'zwo',
                });
                downloadWorkoutZwo(hydrated);
              }}
              className="px-2.5 py-1.5 bg-white hover:bg-[#F1F0EB] border border-[#E5E4DF] text-[#111214] text-xs rounded-lg transition-colors"
              title="下载 Zwift 通用 .zwo 课表（%FTP）"
            >
              导出 .zwo
            </button>
            <button
              type="button"
              disabled={loadingDetail}
              onClick={() => {
                analytics.track('workout_zwo_download', {
                  workoutId: hydrated.id,
                  category: hydrated.category,
                  format: 'fit',
                });
                downloadWorkoutFit(hydrated, ftp);
              }}
              className="px-2.5 py-1.5 bg-white hover:bg-[#F1F0EB] border border-[#E5E4DF] text-[#111214] text-xs rounded-lg transition-colors"
              title="导出 Garmin 国行 / 高驰 / 迈金 / iGPSPORT 通用 .fit 课表"
            >
              导出 .fit
            </button>
            <span className="text-[11px] text-[#8C9099] ml-1 num-tabular">{expandedBlocks.length} 段</span>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {onCopyAndEdit && (
              <button
                type="button"
                disabled={loadingDetail}
                onClick={() => onCopyAndEdit(hydrated)}
                className="px-3 py-1.5 bg-white hover:bg-[#F1F0EB] border border-[#E5E4DF] text-[#111214] text-xs font-medium rounded-lg transition-colors"
              >
                复制并编辑
              </button>
            )}
            <input
              type="date"
              value={syncDate}
              onChange={(e) => setSyncDate(e.target.value)}
              className="px-2.5 py-1.5 bg-white border border-[#E5E4DF] text-[#111214] text-xs rounded-lg focus:outline-none focus:border-[#111214] num-tabular"
            />
            {icuConnected ? (
              <button
                type="button"
                disabled={loadingDetail || syncing}
                onClick={() => setConfirmDate(syncDate)}
                className="px-4 py-1.5 bg-[#111214] hover:bg-[#2A2C30] text-white text-xs font-medium rounded-lg transition-colors disabled:opacity-50"
              >
                写入码表 (%FTP)
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onGoConnect?.();
                }}
                className="px-4 py-1.5 bg-[#111214] hover:bg-[#2A2C30] text-white text-xs font-medium rounded-lg transition-colors"
              >
                连接 ICU 一键下发
              </button>
            )}
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={confirmDate !== null}
        title="确认写入 Intervals.icu 日历"
        confirmLabel="确认写入 (%FTP)"
        busy={syncing}
        onCancel={() => setConfirmDate(null)}
        onConfirm={executeConfirmedSync}
      >
        <p>
          将以下结构化课表以原生 <code className="px-1 py-0.5 bg-[#F1F0EB] rounded text-[#111214]">workout_doc (%ftp)</code> 写入 Intervals.icu（同步至 Zwift / Garmin / 高驰 / Wahoo 时自动匹配设备 FTP）。
        </p>
        <div className="p-3.5 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-xs space-y-1">
          <div>
            <span className="text-[#8C9099]">目标日期：</span>
            <strong className="text-[#111214] num-tabular">{confirmDate}</strong>
          </div>
          <div>
            <span className="text-[#8C9099]">课程名称：</span>
            <strong className="text-[#111214]">{hydrated.name}</strong>
          </div>
          <div>
            <span className="text-[#8C9099]">时长与强度：</span>
            <span className="text-[#111214] num-tabular">
              {formatDuration(hydrated.duration_seconds)} · NP {Math.round(hydrated.normalized_power_pct * 100)}% FTP
            </span>
          </div>
        </div>
      </ConfirmDialog>
    </div>
  );
}
