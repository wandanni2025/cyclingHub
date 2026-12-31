import { useEffect, useState } from 'react';
import { apiClient } from '../services/apiClient';
import { analytics } from '../services/analytics';
import { offlineCache } from '../services/offlineCache';
import { useI18n } from '../i18n';
import type { ProgressCompareReport } from '../types';

const CJK_RE = /[\u4e00-\u9fa5]/;

function translatePeriodLabelEn(label: string, fallback: string): string {
  if (!label || !CJK_RE.test(label)) return label || fallback;
  const map: Record<string, string> = {
    本月: 'This Month',
    近1月: 'Last 30d',
    '近 1 月': 'Last 30d',
    '近30天': 'Last 30d',
    上月: 'Prev Month',
    前1月: 'Prev 30d',
    '近3月': 'Last 90d',
    '近 3 月': 'Last 90d',
    '近90天': 'Last 90d',
    上3月: 'Prev 90d',
    '上 3 月': 'Prev 90d',
    '前3月': 'Prev 90d',
    半年前: '6m Ago',
    '6个月前': '6m Ago',
    去年同期: 'Last Year',
  };
  return map[label.trim()] || fallback;
}

function fmtRidesEn(n: number): string {
  return `${n} ${n === 1 ? 'ride' : 'rides'}`;
}

function translateCpRowLabelEn(label: string): string {
  if (!CJK_RE.test(label)) return label;
  return label
    .replace(/(\d+)\s*秒/g, '$1s')
    .replace(/(\d+)\s*分钟/g, '$1m')
    .replace(/(\d+)\s*分/g, '$1m')
    .replace(/(\d+)\s*小时/g, '$1h')
    .replace(/冲刺/g, 'Sprint')
    .replace(/无氧/g, 'Anaerobic')
    .replace(/阈值/g, 'Threshold')
    .replace(/耐久/g, 'Durability')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildEnglishSummary(report: ProgressCompareReport, recentLbl: string, baseLbl: string): string {
  if (!CJK_RE.test(report.summary)) return report.summary;
  if (report.baselineInsufficient) {
    return `${recentLbl} logged ${fmtRidesEn(report.recentRides)} (${report.recentWeeklyHours}h/wk). ${baseLbl} does not have enough historical rides yet (${fmtRidesEn(report.baselineRides)}) for a reliable delta — sync the past year of data to unlock full progression trends.`;
  }
  const parts: string[] = [];
  if (report.eFtpDeltaWatts !== null && report.recentEFtp) {
    parts.push(
      report.eFtpDeltaWatts > 0
        ? `eFTP rose +${report.eFtpDeltaWatts}W to ${report.recentEFtp}W`
        : report.eFtpDeltaWatts < 0
          ? `eFTP shifted ${report.eFtpDeltaWatts}W to ${report.recentEFtp}W`
          : `eFTP held steady at ${report.recentEFtp}W`
    );
  }
  if (report.efDeltaPct !== null && report.recentEf !== null) {
    parts.push(
      `aerobic efficiency (EF) ${report.efDeltaPct >= 0 ? '+' : ''}${report.efDeltaPct}% (${report.recentEf.toFixed(2)})`
    );
  }
  if (report.recentAvgDecoupling !== null) {
    parts.push(`steady long-ride Pw:Hr decoupling ${report.recentAvgDecoupling}%`);
  }
  const volLine = `${recentLbl} averaged ${report.recentWeeklyHours}h/wk (${fmtRidesEn(report.recentRides)}) vs ${report.baselineWeeklyHours}h/wk (${fmtRidesEn(report.baselineRides)}) in ${baseLbl}.`;
  return parts.length > 0 ? `${parts.join(', ')}. ${volLine}` : volLine;
}

function buildEnglishHighlights(report: ProgressCompareReport): string[] {
  const hasCjk = report.highlights.some((h) => CJK_RE.test(h));
  if (!hasCjk) return report.highlights;
  const out: string[] = [];
  if (report.eFtpDeltaWatts !== null && report.eFtpDeltaWatts > 0) {
    out.push(`eFTP +${report.eFtpDeltaWatts}W`);
  }
  if (report.efDeltaPct !== null && report.efDeltaPct > 0) {
    out.push(`EF +${report.efDeltaPct}%`);
  }
  for (const row of report.cpRows) {
    if (row.isNewHigh && row.recentWatts !== null) {
      out.push(`${translateCpRowLabelEn(row.label)} PR (${row.recentWatts}W)`);
    }
  }
  if (
    report.recentAvgDecoupling !== null &&
    report.baselineAvgDecoupling !== null &&
    report.recentAvgDecoupling < report.baselineAvgDecoupling
  ) {
    out.push(`Decoupling improved (${report.baselineAvgDecoupling}% → ${report.recentAvgDecoupling}%)`);
  }
  return out.slice(0, 5);
}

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
  const { isEn, pick } = useI18n();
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
      <section className="bg-white rounded-[20px] p-6 text-xs text-[#A1A1AA] text-center">
        {pick('正在对比跨阶段能力变化…', 'Comparing progression across phases…')}
      </section>
    );
  }

  if (!report) return null;

  const recentFallback = preset === '1m_vs_prev1m' ? 'This Month' : 'Last 90d';
  const baselineFallback =
    preset === '1m_vs_prev1m' ? 'Prev Month' : preset === '3m_vs_prev3m' ? 'Prev 90d' : '6m Ago';
  const recentLabel = isEn ? translatePeriodLabelEn(report.recentLabel, recentFallback) : report.recentLabel;
  const baselineLabel = isEn ? translatePeriodLabelEn(report.baselineLabel, baselineFallback) : report.baselineLabel;
  const displaySummary = isEn ? buildEnglishSummary(report, recentLabel, baselineLabel) : report.summary;
  const displayHighlights = isEn ? buildEnglishHighlights(report) : report.highlights;

  const maxWatts = Math.max(
    250,
    ...report.cpRows.map((r) => Math.max(r.recentWatts || 0, r.baselineWatts || 0))
  );

  return (
    <section className="bg-white rounded-[20px] p-6 sm:p-8 space-y-6">
      <div className="flex items-start justify-between gap-4 flex-wrap border-b border-[#F2F2EE] pb-5">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-[#18181B]">
            {pick('跨阶段能力变化对比', 'Progression Comparison')}
          </h2>
          <p className="text-xs text-[#A1A1AA] mt-1 num-tabular break-words">
            {isEn
              ? `${recentLabel} (${report.recentRange}) vs ${baselineLabel} (${report.baselineRange})`
              : `${report.recentLabel}（${report.recentRange}）对比 ${report.baselineLabel}（${report.baselineRange}）`}
          </p>
        </div>

        <div
          role="group"
          aria-label={pick('选择跨阶段对比时间段', 'Select comparison window')}
          className="segmented-track w-full sm:w-auto grid grid-cols-3 sm:inline-flex items-center gap-0.5 rounded-[9px] p-[3px] text-[11px] sm:text-xs"
        >
          {(
            isEn
              ? ([
                  ['1m_vs_prev1m', '30d vs Prev'],
                  ['3m_vs_prev3m', '90d vs Prev'],
                  ['3m_vs_6m_ago', '90d vs 6m Ago'],
                ] as const)
              : ([
                  ['1m_vs_prev1m', '本月 vs 上月'],
                  ['3m_vs_prev3m', '近3月 vs 上3月'],
                  ['3m_vs_6m_ago', '近3月 vs 半年前'],
                ] as const)
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={preset === id}
              onClick={() => {
                analytics.track('progress_preset_switch', { preset: id });
                setPreset(id);
              }}
              className={`min-h-9 sm:min-h-7 px-2.5 sm:px-3 py-1.5 rounded-[7px] transition-all text-center leading-tight touch-manipulation select-none ${
                preset === id ? 'segmented-btn-active' : 'text-[#71717A] hover:text-[#18181B]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Verdict Summary */}
      <div className="p-4 rounded-2xl bg-[#F7F7F5] space-y-2">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <p className="text-[13px] text-[#3F3F46] leading-relaxed flex-1">{displaySummary}</p>
          {report.baselineInsufficient && hasConnectedSource && onSyncYearData && (
            <button
              type="button"
              disabled={syncingReal}
              onClick={() => {
                analytics.track('progress_sync_year_click', { preset });
                void onSyncYearData();
              }}
              className="btn-primary h-8 px-3.5 rounded-[9px] text-xs font-medium shrink-0 disabled:opacity-50"
            >
              {syncingReal
                ? pick('同步中…', 'Syncing…')
                : pick('同步近 1 年数据', 'Sync Past Year')}
            </button>
          )}
        </div>
        {displayHighlights.length > 0 && (
          <div className="flex items-center gap-3 flex-wrap pt-1 text-xs text-[#15803D]">
            {displayHighlights.map((h, i) => (
              <span key={i} className="inline-flex items-center gap-1.5">
                <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E]" />
                {h}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* 4 Key Progression Tiles — pure borderless tonal */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
        <div className="p-4 rounded-2xl bg-[#F7F7F5]">
          <div className="text-[11px] text-[#A1A1AA]">{pick('估算 eFTP', 'Est. eFTP')}</div>
          <div className="mt-2 flex items-baseline gap-1.5 num-tabular">
            <span className="text-xl font-bold text-[#18181B]">
              {report.recentEFtp ? `${report.recentEFtp}W` : '—'}
            </span>
            {report.eFtpDeltaWatts !== null && (
              <span
                className={`text-[11px] font-semibold ${
                  report.eFtpDeltaWatts > 0
                    ? 'text-[#15803D]'
                    : report.eFtpDeltaWatts < 0
                      ? 'text-[#D94E1F]'
                      : 'text-[#71717A]'
                }`}
              >
                {report.eFtpDeltaWatts > 0 ? `+${report.eFtpDeltaWatts}W` : `${report.eFtpDeltaWatts}W`}
              </span>
            )}
          </div>
          <div className="text-[11px] text-[#A1A1AA] mt-1.5 num-tabular">
            {report.baselineInsufficient
              ? pick('前期样本不足', 'Insufficient baseline')
              : isEn
                ? `Prev ${report.baselineEFtp ? `${report.baselineEFtp}W` : '—'}`
                : `前期 ${report.baselineEFtp ? `${report.baselineEFtp}W` : '暂无'}`}
          </div>
        </div>

        <div
          className="p-4 rounded-2xl bg-[#F7F7F5]"
          title={pick(
            '统计 ≥40m、≥60% FTP 且功率平稳（VI ≤ 1.20）骑行的有氧效率 EF = NP / 均心率，自动剔除 Z1 排酸骑与异常极值后取均值',
            'Mean Aerobic Efficiency (EF = NP / avg HR) across steady rides ≥40m, ≥60% FTP, VI ≤ 1.20, with Z1 recovery spins and outliers trimmed.'
          )}
        >
          <div className="flex items-center justify-between gap-1 text-[11px] text-[#A1A1AA]">
            <span>{pick('有氧效率 EF', 'Efficiency (EF)')}</span>
            <span>{pick('去异常均值', 'Trimmed mean')}</span>
          </div>
          <div className="mt-2 flex items-baseline gap-1.5 num-tabular">
            <span className="text-xl font-bold text-[#18181B]">
              {report.recentEf !== null ? report.recentEf.toFixed(2) : '—'}
            </span>
            {report.efDeltaPct !== null ? (
              <span
                className={`text-[11px] font-semibold ${
                  report.efDeltaPct > 0
                    ? 'text-[#15803D]'
                    : report.efDeltaPct < 0
                      ? 'text-[#D94E1F]'
                      : 'text-[#71717A]'
                }`}
              >
                {report.efDeltaPct > 0 ? `+${report.efDeltaPct}%` : `${report.efDeltaPct}%`}
              </span>
            ) : (
              report.recentEf !== null &&
              typeof report.recentEfCount === 'number' && (
                <span className="text-[11px] text-[#A1A1AA]">
                  {isEn ? fmtRidesEn(report.recentEfCount) : `${report.recentEfCount} 场`}
                </span>
              )
            )}
          </div>
          <div className="text-[11px] text-[#A1A1AA] mt-1.5 num-tabular">
            {report.baselineInsufficient
              ? pick('前期样本不足', 'Insufficient baseline')
              : report.baselineEf !== null
                ? isEn
                  ? `Prev ${report.baselineEf.toFixed(2)}${typeof report.baselineEfCount === 'number' ? ` (${report.baselineEfCount})` : ''}`
                  : `前期 ${report.baselineEf.toFixed(2)}${typeof report.baselineEfCount === 'number' ? `（${report.baselineEfCount}场）` : ''}`
                : isEn
                  ? `Low baseline (${fmtRidesEn(report.baselineEfCount ?? 0)})`
                  : `前期样本不足${typeof report.baselineEfCount === 'number' ? `（${report.baselineEfCount}场）` : ''}`}
          </div>
        </div>

        <div
          className="p-4 rounded-2xl bg-[#F7F7F5]"
          title={pick(
            '仅统计 ≥75m 且功率平稳（VI ≤ 1.12）长骑的后程解耦，自动剔除高爬升变速与异常极值后取均值',
            'Mean Pw:Hr decoupling on steady long rides (≥75m, VI ≤ 1.12), excluding stochastic climbs and outliers.'
          )}
        >
          <div className="flex items-center justify-between gap-1 text-[11px] text-[#A1A1AA]">
            <span>{pick('长骑后程解耦', 'Pw:Hr Decoupling')}</span>
            <span>{pick('去异常均值', 'Trimmed mean')}</span>
          </div>
          <div className="mt-2 flex items-baseline gap-1.5 num-tabular">
            <span className="text-xl font-bold text-[#18181B]">
              {report.recentAvgDecoupling !== null ? `${report.recentAvgDecoupling}%` : '—'}
            </span>
            {report.recentAvgDecoupling !== null && typeof report.recentDecouplingCount === 'number' ? (
              <span className="text-[11px] text-[#A1A1AA]">
                {isEn ? `${report.recentDecouplingCount} steady` : `${report.recentDecouplingCount} 场稳态`}
              </span>
            ) : (
              <span className="text-[11px] text-[#A1A1AA]">
                {isEn
                  ? `≥${report.decouplingMinSamples || 2} steady req.`
                  : `需 ≥${report.decouplingMinSamples || 2} 场稳态`}
              </span>
            )}
          </div>
          <div className="text-[11px] text-[#A1A1AA] mt-1.5 num-tabular">
            {report.baselineInsufficient
              ? pick('前期样本不足', 'Insufficient baseline')
              : report.baselineAvgDecoupling !== null
                ? isEn
                  ? `Prev ${report.baselineAvgDecoupling}%${typeof report.baselineDecouplingCount === 'number' ? ` (${report.baselineDecouplingCount})` : ''}`
                  : `前期 ${report.baselineAvgDecoupling}%${typeof report.baselineDecouplingCount === 'number' ? `（${report.baselineDecouplingCount}场）` : ''}`
                : isEn
                  ? `Low baseline (${report.baselineDecouplingCount ?? 0} steady)`
                  : `前期稳态样本不足${typeof report.baselineDecouplingCount === 'number' ? `（${report.baselineDecouplingCount}场）` : ''}`}
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-[#F7F7F5]">
          <div className="text-[11px] text-[#A1A1AA]">{pick('周均骑行时长', 'Weekly Volume')}</div>
          <div className="mt-2 flex items-baseline gap-1.5 num-tabular">
            <span className="text-xl font-bold text-[#18181B]">{report.recentWeeklyHours}h</span>
            <span className="text-[11px] text-[#A1A1AA]">
              {isEn ? fmtRidesEn(report.recentRides) : `${report.recentRides} 场`}
            </span>
          </div>
          <div className="text-[11px] text-[#A1A1AA] mt-1.5 num-tabular">
            {report.baselineInsufficient
              ? isEn
                ? `Prev ${fmtRidesEn(report.baselineRides)}`
                : `前期 ${report.baselineRides} 场`
              : isEn
                ? `Prev ${report.baselineWeeklyHours}h / wk`
                : `前期 ${report.baselineWeeklyHours}h / 周`}
          </div>
        </div>
      </div>

      {/* 5-Band Continuous CP Visual Bar Comparison — borderless hairline list */}
      <div className="space-y-3">
        <div className="flex items-center justify-between text-xs">
          <span className="font-semibold text-[#18181B]">
            {pick('连续窗 CP 峰值对照（15s → 60m）', 'Peak Power Curve Comparison (15s → 60m)')}
          </span>
          <div className="flex items-center gap-4 text-[11px] text-[#71717A]">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-[#D94E1F]" />
              {recentLabel}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-[#D2D3CE]" />
              {baselineLabel}
            </span>
          </div>
        </div>

        <div className="divide-y divide-[#F2F2EE]">
          {report.cpRows.map((row) => {
            const recPct = row.recentWatts ? Math.max(4, Math.round((row.recentWatts / maxWatts) * 100)) : 0;
            const basePct = row.baselineWatts ? Math.max(4, Math.round((row.baselineWatts / maxWatts) * 100)) : 0;
            return (
              <div key={row.key} className="py-3.5 grid grid-cols-12 items-center gap-3 text-xs">
                <div className="col-span-3 sm:col-span-2">
                  <div className="font-semibold text-[#18181B] flex items-center gap-1.5">
                    <span>{isEn ? translateCpRowLabelEn(row.label) : row.label}</span>
                    {row.isNewHigh && (
                      <span className="text-[10px] font-semibold text-[#15803D]">PR</span>
                    )}
                  </div>
                  {row.recentDate && (
                    <div className="text-[10px] text-[#A1A1AA] num-tabular mt-0.5">{row.recentDate}</div>
                  )}
                </div>

                <div className="col-span-5 sm:col-span-7 space-y-1.5">
                  <div className="h-1.5 bg-[#F2F2EE] rounded-full overflow-hidden">
                    <div
                      className="h-full bg-[#D94E1F] rounded-full transition-all"
                      style={{ width: `${recPct}%` }}
                    />
                  </div>
                  <div className="h-1 bg-[#F2F2EE] rounded-full overflow-hidden">
                    <div
                      className="h-full bg-[#C8C8C2] rounded-full transition-all"
                      style={{ width: `${basePct}%` }}
                    />
                  </div>
                </div>

                <div className="col-span-4 sm:col-span-3 text-right num-tabular">
                  <div className="font-semibold text-[#18181B]">
                    {row.recentWatts !== null ? `${row.recentWatts}W` : '—'}
                    {row.deltaWatts !== null && (
                      <span
                        className={`ml-1.5 text-[11px] font-medium ${
                          row.deltaWatts > 0
                            ? 'text-[#15803D]'
                            : row.deltaWatts < 0
                              ? 'text-[#D94E1F]'
                              : 'text-[#A1A1AA]'
                        }`}
                      >
                        {row.deltaWatts > 0 ? `+${row.deltaWatts}W` : `${row.deltaWatts}W`}
                      </span>
                    )}
                  </div>
                  <div className="text-[10px] text-[#A1A1AA]">
                    {isEn ? 'Prev' : '前期'} {row.baselineWatts !== null ? `${row.baselineWatts}W` : '—'}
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
