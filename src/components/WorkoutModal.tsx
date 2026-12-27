import { useState, useMemo, useEffect } from 'react';
import { Workout, formatDuration, getIntensityLevel, expandBlocks } from '../types';
import { WorkoutBarChart, ZoneDistribution } from './WorkoutBarChart';
import { BlockList } from './BlockList';
import { syncToIntervals } from '../services/intervalsSync';
import { hydrateWorkoutDetail } from '../services/workoutCatalog';
import { downloadWorkoutFit, downloadWorkoutZwo } from '../services/workoutExport';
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
  const intensityLabel =
    intensity === 'easy' ? (
      <>
        <span className="inline-block w-2 h-2 rounded-full bg-green-500 mr-1" />Easy
      </>
    ) : intensity === 'medium' ? (
      <>
        <span className="inline-block w-2 h-2 rounded-full bg-yellow-500 mr-1" />Medium
      </>
    ) : (
      <>
        <span className="inline-block w-2 h-2 rounded-full bg-red-500 mr-1" />Hard
      </>
    );
  const npWatts = Math.round(hydrated.normalized_power_pct * ftp);

  const executeConfirmedSync = async () => {
    if (!confirmDate) return;
    setSyncing(true);
    setToast(null);
    try {
      const res = await syncToIntervals(hydrated, ftp, confirmDate, true);
      const v = res.verification;
      setToast({
        message: `已按原生 %FTP 写入 Intervals.icu（${confirmDate}）`,
        type: 'success',
        details: [
          `回读校验：${v.allStepsUsePctFtp ? '✅ %FTP 单位完整保留' : '⚠️ 单位待查'} · ${v.movingTimeMatches ? '✅ 时长一致' : '⚠️ 时长偏差'} · ${v.zoneTimesPopulated ? '✅ 功率图已解析' : 'ℹ️ 请在 ICU 刷新确认图形'}`,
          ...(v.warnings || []),
        ],
      });
      setConfirmDate(null);
    } catch (err: any) {
      setToast({ message: `同步失败: ${err.message}`, type: 'error' });
      setConfirmDate(null);
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" onClick={onClose}>
      <div className="absolute inset-0 bg-black/75 backdrop-blur-sm" />

      <div
        className="relative w-full max-w-2xl max-h-[90vh] bg-gray-900 border border-gray-700 rounded-2xl shadow-2xl overflow-hidden flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-6 pt-5 pb-4 border-b border-gray-800">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <h2 className="text-xl font-bold text-white truncate">{hydrated.name}</h2>
              <div className="flex items-center gap-3 mt-1 text-sm text-gray-400 flex-wrap">
                <span>{formatDuration(hydrated.duration_seconds)}</span>
                <span>{intensityLabel}</span>
                <span>
                  NP {Math.round(hydrated.normalized_power_pct * 100)}% ({npWatts}W)
                </span>
                <span className="px-1.5 py-0.5 bg-emerald-950/60 border border-emerald-700/40 text-emerald-300 text-[11px] rounded">
                  原生 %FTP 下发
                </span>
              </div>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              <button
                onClick={() => onToggleFavorite(hydrated.id)}
                className={`w-8 h-8 flex items-center justify-center rounded-lg transition-colors ${
                  isFavorite
                    ? 'text-yellow-400 hover:text-yellow-300 hover:bg-gray-800'
                    : 'text-gray-400 hover:text-yellow-400 hover:bg-gray-800'
                }`}
                title={isFavorite ? '取消收藏' : '收藏'}
              >
                ★
              </button>
              <button
                onClick={onClose}
                className="w-8 h-8 flex items-center justify-center rounded-lg hover:bg-gray-800 text-gray-400 hover:text-white transition-colors"
                aria-label="关闭"
              >
                ✕
              </button>
            </div>
          </div>

          {hydrated.description && (
            <p className="mt-3 text-sm text-gray-400 leading-relaxed">{hydrated.description}</p>
          )}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-6 py-4 space-y-5">
          <div>
            <h4 className="text-sm font-semibold text-gray-300 mb-2">训练概览</h4>
            <WorkoutBarChart workout={hydrated} ftp={ftp} showDuration />
          </div>

          {loadingDetail ? (
            <div className="py-6 text-center text-sm text-gray-400">正在按需加载完整功率段详情...</div>
          ) : (
            <>
              <ZoneDistribution workout={hydrated} ftp={ftp} />
              <BlockList workout={hydrated} ftp={ftp} />
            </>
          )}

          {toast && (
            <div
              className={`p-3 rounded-xl text-xs space-y-1 ${
                toast.type === 'success'
                  ? 'bg-emerald-950/70 text-emerald-200 border border-emerald-700/50'
                  : 'bg-red-950/70 text-red-200 border border-red-700/50'
              }`}
            >
              <div className="font-medium">{toast.message}</div>
              {toast.details?.map((line, idx) => (
                <div key={idx} className="text-[11px] opacity-85">
                  {line}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-gray-800 flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={loadingDetail}
              onClick={() => downloadWorkoutZwo(hydrated)}
              className="px-2.5 py-1.5 bg-gray-800 hover:bg-gray-700 border border-gray-700 text-gray-200 text-xs rounded-lg transition-colors"
              title="下载 Zwift 通用 .zwo 课表（%FTP）"
            >
              导出 .zwo
            </button>
            <button
              type="button"
              disabled={loadingDetail}
              onClick={() => downloadWorkoutFit(hydrated, ftp)}
              className="px-2.5 py-1.5 bg-gray-800 hover:bg-gray-700 border border-gray-700 text-gray-200 text-xs rounded-lg transition-colors"
              title="导出 Garmin 国行 / 高驰 / 迈金 / iGPSPORT 通用 .fit 课表"
            >
              导出 .fit
            </button>
            <span className="text-[11px] text-gray-500 ml-1">
              {expandedBlocks.length} 段
            </span>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {onCopyAndEdit && (
              <button
                type="button"
                disabled={loadingDetail}
                onClick={() => onCopyAndEdit(hydrated)}
                className="px-3 py-1.5 bg-purple-600/80 hover:bg-purple-500 text-white text-xs font-medium rounded-lg transition-colors"
              >
                复制并编辑
              </button>
            )}
            <input
              type="date"
              value={syncDate}
              onChange={(e) => setSyncDate(e.target.value)}
              className="px-2 py-1.5 bg-gray-800 border border-gray-700 text-white text-xs rounded-lg focus:outline-none focus:border-cyan-500"
            />
            {icuConnected ? (
              <button
                type="button"
                disabled={loadingDetail || syncing}
                onClick={() => setConfirmDate(syncDate)}
                className="px-3.5 py-1.5 bg-emerald-500 hover:bg-emerald-400 text-gray-950 text-xs font-semibold rounded-lg transition-colors disabled:opacity-50"
              >
                推送至 ICU / 码表
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onGoConnect?.();
                }}
                className="px-3.5 py-1.5 bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-medium rounded-lg transition-colors"
              >
                连接 ICU 一键下发
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Pre-write confirmation dialog (strictly follows cycling-coach-icu guardrail) */}
      <ConfirmDialog
        open={confirmDate !== null}
        title="确认写入 Intervals.icu 日历"
        confirmLabel="确认写入 (%FTP)"
        busy={syncing}
        onCancel={() => setConfirmDate(null)}
        onConfirm={executeConfirmedSync}
      >
        <p className="text-gray-300">
          将以下结构化课表以原生 <code className="text-emerald-300">workout_doc (%ftp)</code> 写入你的 Intervals.icu 日历（同步至 Zwift / Garmin / 高驰 / Wahoo 时自动匹配设备 FTP，绝不使用绝对瓦数 `.erg`）：
        </p>
        <div className="p-3 rounded-xl bg-gray-800/70 border border-gray-700 text-xs space-y-1">
          <div>
            <span className="text-gray-400">目标日期：</span>
            <strong className="text-white">{confirmDate}</strong>
          </div>
          <div>
            <span className="text-gray-400">课程名称：</span>
            <strong className="text-white">{hydrated.name}</strong>
          </div>
          <div>
            <span className="text-gray-400">时长与强度：</span>
            <span className="text-cyan-300">
              {formatDuration(hydrated.duration_seconds)} · NP {Math.round(hydrated.normalized_power_pct * 100)}% FTP
            </span>
          </div>
        </div>
        <p className="text-xs text-gray-400">写入后系统将自动回读该日期日历，验证 `%ftp` 单位、时长及 `zoneTimes` 解析状态。</p>
      </ConfirmDialog>
    </div>
  );
}
