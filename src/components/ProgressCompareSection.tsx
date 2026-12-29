import { useEffect, useState } from 'react';
import { apiClient } from '../services/apiClient';
import { analytics } from '../services/analytics';
import { offlineCache } from '../services/offlineCache';
import type { ProgressCompareReport } from '../types';

export function ProgressCompareSection({
  userId = '',
  refreshKey = 0,
  hasConnectedSource = false,
  syncingReal = false,
  onSyncYearData,
}: {
  userId?: string;
  refreshKey?: number;
  hasConnectedSource?: boolean;
  syncingReal?: boolean;
  onSyncYearData?: () => Promise<void>;
}) {
  const [preset, setPreset] = useState<'1m_vs_prev1m' | '3m_vs_prev3m' | '3m_vs_6m_ago'>('1m_vs_prev1m');
  const [report, setReport] = useState<ProgressCompareReport | null>(
    () => (userId ? offlineCache.readProgressSync(userId, '1m_vs_prev1m')?.report || null : null)
  );
  const [loading, setLoading] = useState(!report);

  useEffect(() => {
    let cancelled = false;
    const cached = userId ? offlineCache.readProgressSync(userId, preset) : null;
    if (cached?.report) {
      setReport(cached.report);
      setLoading(false);
    } else {
      setLoading(true);
    }
    apiClient
      .getProgressCompare(preset)
      .then((res) => {
        if (!cancelled) {
          setReport(res.report);
          if (userId) offlineCache.saveProgress(userId, preset, res.report);
        }
      })
      .catch(() => {
        // Offline: preserve cached report
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [userId, preset, refreshKey]);

  if (loading && !report) {
    return (
      <section className="bg-white border border-[#E5E4DF] rounded-2xl p-6 text-xs text-[#8C9099] text-center">
        正在对比跨阶段连续窗 CP 与有氧效率…
      </section>
    );
  }

  if (!report) return null;

  const maxWatts = Math.max(
    250,
    ...report.cpRows.map((r) => Math.max(r.recentWatts || 0, r.baselineWatts || 0))
  );

  return (
    <section className="bg-white border border-[#E5E4DF] rounded-2xl p-4 sm:p-6 space-y-5">
      <div className="flex items-start justify-between gap-3 flex-wrap border-b border-[#F1F0EB] pb-4">
        <div className="min-w-0">
          <div className="text-[11px] font-medium tracking-wider uppercase text-[#D94E1F]">
            Progress Timeline · 进步证据
          </div>
          <h2 className="font-editorial text-xl font-bold text-[#111214] mt-0.5">
            跨阶段能力变化对比
          </h2>
          <p className="text-xs text-[#8C9099] mt-0.5 num-tabular break-words">
            {report.recentLabel}（{report.recentRange}）对比 {report.baselineLabel}（{report.baselineRange}）
          </p>
        </div>

        <div
          role="group"
          aria-label="选择跨阶段对比时间段"
          className="w-full sm:w-auto grid grid-cols-3 sm:inline-flex items-center gap-1 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] p-1 text-[11px] sm:text-xs"
        >
          {(
            [
              ['1m_vs_prev1m', '本月 vs 上月'],
              ['3m_vs_prev3m', '近3月 vs 上3月'],
              ['3m_vs_6m_ago', '近3月 vs 半年前'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={preset === id}
              onClick={() => {
                analytics.track('progress_preset_switch', { preset: id });
                setPreset(id);
              }}
              className={`min-h-10 sm:min-h-8 px-2 sm:px-3 py-2 sm:py-1.5 rounded-lg transition-colors text-center leading-tight touch-manipulation select-none ${
                preset === id
                  ? 'bg-[#111214] text-white font-medium shadow-2xs'
                  : 'text-[#5E626B] hover:text-[#111214]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Verdict Summary + Highlights (or Sync CTA if baseline window isn't synced yet) */}
      <div
        className={`p-4 rounded-xl border space-y-2 ${
          report.baselineInsufficient
            ? 'bg-[#FFF9F7] border-[#F5C2B3]'
            : 'bg-[#FAF9F6] border-[#E5E4DF]'
        }`}
      >
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <p className="text-xs text-[#111214] leading-relaxed font-medium flex-1">{report.summary}</p>
          {report.baselineInsufficient && hasConnectedSource && onSyncYearData && (
            <button
              type="button"
              disabled={syncingReal}
              onClick={onSyncYearData}
              className="px-3.5 py-1.5 rounded-lg bg-[#D94E1F] hover:bg-[#BF4117] text-white text-xs font-medium shrink-0 disabled:opacity-50"
            >
              {syncingReal ? '正在同步近 1 年数据…' : '立即同步近 1 年数据'}
            </button>
          )}
        </div>
        {report.highlights.length > 0 && (
          <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
            {report.highlights.map((h, i) => (
              <span
                key={i}
                className="px-2.5 py-0.5 rounded-full bg-[#ECFDF3] border border-[#ABEFC6] text-[#067647] text-[11px] font-medium"
              >
                {h}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* 4 Key Progression Tiles */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
        <div className="p-3.5 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF]">
          <div className="text-[11px] text-[#8C9099]">估算 eFTP 变化</div>
          <div className="mt-1.5 flex items-baseline gap-1.5 num-tabular">
            <span className="text-xl font-bold text-[#111214]">
              {report.recentEFtp ? `${report.recentEFtp}W` : '—'}
            </span>
            {report.eFtpDeltaWatts !== null && (
              <span
                className={`text-[11px] font-semibold ${
                  report.eFtpDeltaWatts > 0
                    ? 'text-[#067647]'
                    : report.eFtpDeltaWatts < 0
                    ? 'text-[#B42318]'
                    : 'text-[#5E626B]'
                }`}
              >
                {report.eFtpDeltaWatts > 0 ? `+${report.eFtpDeltaWatts}W` : `${report.eFtpDeltaWatts}W`}
              </span>
            )}
          </div>
          <div className="text-[10px] text-[#8C9099] mt-1 num-tabular">
            {report.baselineInsufficient
              ? '前期样本不足（待同步近 1 年）'
              : `前期基线：${report.baselineEFtp ? `${report.baselineEFtp}W` : '暂无'}`}
          </div>
        </div>

        <div className="p-3.5 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF]">
          <div className="text-[11px] text-[#8C9099]">有氧效率 EF (NP/心率)</div>
          <div className="mt-1.5 flex items-baseline gap-1.5 num-tabular">
            <span className="text-xl font-bold text-[#111214]">
              {report.recentEf !== null ? report.recentEf.toFixed(2) : '—'}
            </span>
            {report.efDeltaPct !== null && (
              <span
                className={`text-[11px] font-semibold ${
                  report.efDeltaPct > 0
                    ? 'text-[#067647]'
                    : report.efDeltaPct < 0
                    ? 'text-[#B42318]'
                    : 'text-[#5E626B]'
                }`}
              >
                {report.efDeltaPct > 0 ? `+${report.efDeltaPct}%` : `${report.efDeltaPct}%`}
              </span>
            )}
          </div>
          <div className="text-[10px] text-[#8C9099] mt-1 num-tabular">
            {report.baselineInsufficient
              ? '前期样本不足'
              : `前期基线：${report.baselineEf !== null ? report.baselineEf.toFixed(2) : '暂无心率功率'}`}
          </div>
        </div>

        <div className="p-3.5 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF]">
          <div className="text-[11px] text-[#8C9099]">长骑后程解耦 (越低越稳)</div>
          <div className="mt-1.5 flex items-baseline gap-1.5 num-tabular">
            <span className="text-xl font-bold text-[#111214]">
              {report.recentAvgDecoupling !== null ? `${report.recentAvgDecoupling}%` : '—'}
            </span>
          </div>
          <div className="text-[10px] text-[#8C9099] mt-1 num-tabular">
            {report.baselineInsufficient
              ? '前期样本不足'
              : `前期基线：${report.baselineAvgDecoupling !== null ? `${report.baselineAvgDecoupling}%` : '暂无'}`}
          </div>
        </div>

        <div className="p-3.5 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF]">
          <div className="text-[11px] text-[#8C9099]">周均骑行时长</div>
          <div className="mt-1.5 flex items-baseline gap-1.5 num-tabular">
            <span className="text-xl font-bold text-[#111214]">{report.recentWeeklyHours}h</span>
            <span className="text-[10px] text-[#8C9099]">({report.recentRides} 场)</span>
          </div>
          <div className="text-[10px] text-[#8C9099] mt-1 num-tabular">
            {report.baselineInsufficient
              ? `前期仅同步到 ${report.baselineRides} 场`
              : `前期基线：${report.baselineWeeklyHours}h / 周（${report.baselineRides} 场）`}
          </div>
        </div>
      </div>

      {/* 5-Band Continuous CP Visual Bar Comparison */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between text-xs">
          <span className="font-semibold text-[#111214]">连续时间窗 CP 峰值对照（15s → 60m）</span>
          <div className="flex items-center gap-3 text-[11px] text-[#5E626B]">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-[#D94E1F]" />
              {report.recentLabel}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-[#D0CEC7]" />
              {report.baselineLabel}
            </span>
          </div>
        </div>

        <div className="divide-y divide-[#F1F0EB] border border-[#E5E4DF] rounded-xl overflow-hidden">
          {report.cpRows.map((row) => {
            const recPct = row.recentWatts ? Math.max(4, Math.round((row.recentWatts / maxWatts) * 100)) : 0;
            const basePct = row.baselineWatts ? Math.max(4, Math.round((row.baselineWatts / maxWatts) * 100)) : 0;
            return (
              <div key={row.key} className="px-4 py-3 grid grid-cols-12 items-center gap-3 text-xs">
                <div className="col-span-3 sm:col-span-2">
                  <div className="font-semibold text-[#111214] flex items-center gap-1.5">
                    <span>{row.label}</span>
                    {row.isNewHigh && (
                      <span className="px-1.5 py-0.2 rounded bg-[#ECFDF3] text-[#067647] text-[9px] font-bold">
                        PR
                      </span>
                    )}
                  </div>
                  {row.recentDate && (
                    <div className="text-[10px] text-[#8C9099] num-tabular mt-0.5">{row.recentDate}</div>
                  )}
                </div>

                <div className="col-span-5 sm:col-span-7 space-y-1.5">
                  <div className="flex items-center gap-2">
                    <div className="flex-1 h-2 bg-[#F6F6F3] rounded-full overflow-hidden">
                      <div
                        className="h-full bg-[#D94E1F] rounded-full transition-all"
                        style={{ width: `${recPct}%` }}
                      />
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="flex-1 h-1.5 bg-[#F6F6F3] rounded-full overflow-hidden">
                      <div
                        className="h-full bg-[#C8C6BE] rounded-full transition-all"
                        style={{ width: `${basePct}%` }}
                      />
                    </div>
                  </div>
                </div>

                <div className="col-span-4 sm:col-span-3 text-right num-tabular">
                  <div className="font-bold text-[#111214]">
                    {row.recentWatts !== null ? `${row.recentWatts}W` : '—'}
                    {row.deltaWatts !== null && (
                      <span
                        className={`ml-1.5 text-[11px] font-semibold ${
                          row.deltaWatts > 0
                            ? 'text-[#067647]'
                            : row.deltaWatts < 0
                            ? 'text-[#B42318]'
                            : 'text-[#8C9099]'
                        }`}
                      >
                        {row.deltaWatts > 0 ? `+${row.deltaWatts}W` : `${row.deltaWatts}W`}
                      </span>
                    )}
                  </div>
                  <div className="text-[10px] text-[#8C9099]">
                    前期 {row.baselineWatts !== null ? `${row.baselineWatts}W` : '—'}
                    {row.recentWKg !== null ? ` · ${row.recentWKg} W/kg` : ''}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
