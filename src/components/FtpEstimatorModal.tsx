import { useEffect, useMemo, useRef, useState } from 'react';
import { apiClient } from '../services/apiClient';
import { analytics } from '../services/analytics';
import type {
  AthleteProfile,
  FtpEstimateReport,
  FtpSyncResponse,
  FtpSyncTargetsStatus,
} from '../types';

interface FtpEstimatorModalProps {
  open: boolean;
  profile: AthleteProfile;
  onClose: () => void;
  onProfileUpdated: (profile: AthleteProfile) => void;
  onConnectIcu: () => void;
  onGoConnections: () => void;
}

const ZONE_ACCENT: Record<string, string> = {
  Z1: '#9CA3AF',
  Z2: '#3B82F6',
  Z3: '#22C55E',
  Z4: '#EAB308',
  Z5: '#EF4444',
  Z6: '#991B1B',
};

function computeZones(ftp: number) {
  const safe = Math.max(80, Math.round(ftp));
  return [
    { zone: 'Z1', label: '恢复', range: `< ${Math.round(safe * 0.55)}W` },
    { zone: 'Z2', label: '耐力', range: `${Math.round(safe * 0.56)}–${Math.round(safe * 0.75)}W` },
    { zone: 'Z3', label: '节奏', range: `${Math.round(safe * 0.76)}–${Math.round(safe * 0.9)}W` },
    { zone: 'Z4', label: '阈值', range: `${Math.round(safe * 0.91)}–${Math.round(safe * 1.05)}W` },
    { zone: 'Z5', label: 'VO2', range: `${Math.round(safe * 1.06)}–${Math.round(safe * 1.2)}W` },
    { zone: 'Z6', label: '无氧', range: `${Math.round(safe * 1.21)}–${Math.round(safe * 1.5)}W` },
  ];
}

export function FtpEstimatorModal({
  open,
  profile,
  onClose,
  onProfileUpdated,
  onConnectIcu,
  onGoConnections,
}: FtpEstimatorModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [lookbackDays, setLookbackDays] = useState<42 | 90>(42);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<FtpEstimateReport | null>(null);
  const [targets, setTargets] = useState<FtpSyncTargetsStatus | null>(null);

  const [targetFtpInput, setTargetFtpInput] = useState(String(profile.ftp));
  const [syncToIcu, setSyncToIcu] = useState(true);
  const [syncIndoorFtp, setSyncIndoorFtp] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [syncResult, setSyncResult] = useState<FtpSyncResponse | null>(null);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open && !el.open) {
      el.showModal();
    } else if (!open && el.open) {
      el.close();
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setSyncResult(null);
    apiClient
      .estimateFtp(lookbackDays)
      .then((res) => {
        if (cancelled) return;
        setReport(res.report);
        setTargets(res.syncTargets);
        const suggested = res.report.estimatedFtp ?? res.report.currentFtp;
        setTargetFtpInput(String(suggested));
        setSyncToIcu(Boolean(res.syncTargets.icu.connected && res.syncTargets.icu.hasWriteScope));
      })
      .catch((err: any) => {
        if (!cancelled) setError(err?.message || '估算 FTP 失败，请稍后重试');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, lookbackDays]);

  const parsedTargetFtp = useMemo(() => {
    const n = parseInt(targetFtpInput, 10);
    if (!Number.isFinite(n) || n < 80 || n > 600) return null;
    return n;
  }, [targetFtpInput]);

  const liveZones = useMemo(
    () => computeZones(parsedTargetFtp ?? report?.estimatedFtp ?? profile.ftp),
    [parsedTargetFtp, report?.estimatedFtp, profile.ftp]
  );

  const liveWKg = useMemo(() => {
    const val = parsedTargetFtp ?? report?.estimatedFtp ?? profile.ftp;
    return (val / Math.max(35, profile.weightKg)).toFixed(2);
  }, [parsedTargetFtp, report?.estimatedFtp, profile.ftp, profile.weightKg]);

  const handleSync = async () => {
    if (!parsedTargetFtp) {
      setError('请输入 80–600 W 之间的有效 FTP 数值');
      return;
    }
    setSyncing(true);
    setError(null);
    setSyncResult(null);
    try {
      const res = await apiClient.syncFtp({
        ftp: parsedTargetFtp,
        syncToIcu: Boolean(syncToIcu && targets?.icu.connected),
        syncIndoorFtp: Boolean(syncToIcu && syncIndoorFtp && targets?.icu.connected),
      });
      analytics.track('ftp_estimator_sync', {
        ftp: parsedTargetFtp,
        deltaWatts: report?.estimatedFtp != null ? parsedTargetFtp - (report.currentFtp || profile.ftp) : 0,
        lookbackDays,
        syncToIcu: Boolean(syncToIcu && targets?.icu.connected),
        syncIndoorFtp: Boolean(syncToIcu && syncIndoorFtp && targets?.icu.connected),
        icuSynced: res.icuSync.synced,
      });
      setSyncResult(res);
      onProfileUpdated(res.profile);
      // Refresh local report's currentFtp snapshot so numbers stay consistent immediately
      setReport((prev) =>
        prev
          ? {
              ...prev,
              currentFtp: res.profile.ftp,
              currentWKg: Math.round((res.profile.ftp / Math.max(35, res.profile.weightKg)) * 100) / 100,
              deltaWatts: prev.estimatedFtp !== null ? prev.estimatedFtp - res.profile.ftp : 0,
              deltaPct:
                prev.estimatedFtp !== null
                  ? Math.round(((prev.estimatedFtp - res.profile.ftp) / res.profile.ftp) * 1000) / 10
                  : 0,
            }
          : prev
      );
      if (res.icuSync.synced && res.icuSync.verifiedFtp) {
        setTargets((prev) =>
          prev
            ? {
                ...prev,
                icu: {
                  ...prev.icu,
                  remoteFtp: res.icuSync.verifiedFtp,
                  remoteIndoorFtp: res.icuSync.verifiedIndoorFtp ?? prev.icu.remoteIndoorFtp,
                },
              }
            : prev
        );
      }
    } catch (err: any) {
      setError(err?.message || '同步 FTP 失败');
    } finally {
      setSyncing(false);
    }
  };

  if (!open) return null;

  const icuConnected = Boolean(targets?.icu.connected);
  const icuHasWrite = Boolean(targets?.icu.hasWriteScope);

  return (
    <dialog
      ref={dialogRef}
      onCancel={(e) => {
        e.preventDefault();
        if (!syncing) onClose();
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current && !syncing) onClose();
      }}
      className="m-auto w-[calc(100%-24px)] max-w-2xl max-h-[90vh] overflow-y-auto rounded-[22px] bg-white border-0 p-0 text-[#18181B] shadow-2xl"
    >
      <div className="p-6 space-y-5">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-[#F2F2EE] pb-4">
          <div className="space-y-1">
            <h2 className="font-editorial text-xl sm:text-2xl font-bold text-[#18181B]">
              当前 FTP 科学估算
            </h2>
            <p className="text-xs text-[#A1A1AA]">
              基于连续时间窗 1Hz 功率流与 2 参数 CP 模型推算，绝不跨越停顿拼接
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <div
              role="group"
              aria-label="选择估算时间窗"
              className="segmented-track inline-flex items-center p-0.5 rounded-[10px] text-xs"
            >
              {([42, 90] as const).map((d) => (
                <button
                  key={d}
                  type="button"
                  aria-pressed={lookbackDays === d}
                  disabled={loading}
                  onClick={() => setLookbackDays(d)}
                  className={`min-h-8 px-3 py-1 rounded-[8px] transition-all touch-manipulation select-none ${
                    lookbackDays === d
                      ? 'segmented-btn-active'
                      : 'text-[#71717A] hover:text-[#18181B]'
                  }`}
                >
                  近 {d} 天
                </button>
              ))}
            </div>
            <button
              type="button"
              disabled={syncing}
              onClick={onClose}
              aria-label="关闭"
              className="w-8 h-8 rounded-lg text-[#A1A1AA] hover:text-[#18181B] hover:bg-[#F5F5F2] flex items-center justify-center text-lg touch-manipulation"
            >
              ×
            </button>
          </div>
        </div>

        {error && (
          <div className="p-3 rounded-xl bg-[#FEF2F0] text-xs text-[#B42318]">
            {error}
          </div>
        )}

        {loading && !report ? (
          <div className="py-12 flex flex-col items-center justify-center gap-3 text-xs text-[#A1A1AA]">
            <span className="inline-block w-6 h-6 border-2 border-[#E5E4DF] border-t-[#18181B] rounded-full animate-spin" />
            <span>正在扫描近 {lookbackDays} 天连续功率流…</span>
          </div>
        ) : report ? (
          <>
            {/* Hero Comparison Strip */}
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-stretch">
              <div className="sm:col-span-5 p-4 rounded-2xl bg-[#F7F7F5] flex flex-col justify-between">
                <div className="text-[11px] text-[#A1A1AA]">当前设定 FTP</div>
                <div className="mt-2 flex items-baseline gap-1.5">
                  <span className="text-3xl font-bold text-[#18181B] num-tabular">
                    {report.currentFtp}
                  </span>
                  <span className="text-xs text-[#71717A]">W</span>
                </div>
                <div className="text-[11px] text-[#71717A] mt-1 num-tabular">
                  {report.currentWKg.toFixed(2)} W/kg · 体重 {profile.weightKg}kg
                </div>
              </div>

              <div className="sm:col-span-7 p-4 rounded-2xl bg-[#F7F7F5] flex flex-col justify-between">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-[#D94E1F]">
                    估算当前 eFTP（近 {report.lookbackDays} 天）
                  </span>
                  <span className="text-[11px] text-[#71717A]">
                    {report.confidenceLabel}
                  </span>
                </div>

                {report.estimatedFtp !== null ? (
                  <>
                    <div className="mt-2 flex items-baseline gap-2.5 flex-wrap">
                      <span className="text-3xl font-bold text-[#18181B] num-tabular">
                        {report.estimatedFtp}
                        <span className="text-sm font-medium text-[#71717A] ml-1">W</span>
                      </span>
                      <span
                        className={`text-xs font-semibold num-tabular ${
                          report.deltaWatts > 0
                            ? 'text-[#15803D]'
                            : report.deltaWatts < 0
                            ? 'text-[#B42318]'
                            : 'text-[#71717A]'
                        }`}
                      >
                        {report.deltaWatts > 0 ? `+${report.deltaWatts}W` : `${report.deltaWatts}W`}
                        {report.deltaWatts !== 0 ? ` (${report.deltaPct > 0 ? '+' : ''}${report.deltaPct}%)` : ' 持平'}
                      </span>
                    </div>
                    <div className="text-[11px] text-[#71717A] mt-1 flex items-center gap-3 flex-wrap num-tabular">
                      <span>{report.estimatedWKg?.toFixed(2)} W/kg</span>
                      {report.wPrimeKj !== null && (
                        <span>无氧储备 W&apos; ≈ {report.wPrimeKj} kJ</span>
                      )}
                      <span className="text-[#A1A1AA]">
                        扫描 {report.ridesScanned} 场（{report.ridesWithStreams} 场含 1Hz 流）
                      </span>
                    </div>
                  </>
                ) : (
                  <div className="mt-2 text-sm text-[#71717A]">
                    近 {report.lookbackDays} 天暂无足够连续功率流
                  </div>
                )}
              </div>
            </div>

            {/* Coach Explanation */}
            <div className="p-4 rounded-2xl bg-[#F7F7F5] text-xs text-[#52525B] leading-relaxed">
              {report.explanation}
            </div>

            {/* Transparent Evidence Breakdown */}
            {report.candidates.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-[#18181B]">估算依据（真实连续时间窗溯源）</span>
                  <span className="text-[11px] text-[#A1A1AA] num-tabular">
                    {report.startDate} 至 {report.endDate}
                  </span>
                </div>
                <div className="divide-y divide-[#EFEFED] bg-[#F7F7F5] rounded-2xl overflow-hidden">
                  {report.candidates.map((c) => {
                    const isPrimary = c.id === report.primaryAnchorId;
                    return (
                      <div
                        key={c.id}
                        className="px-4 py-3 flex items-start justify-between gap-3 text-xs"
                      >
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-semibold text-[#18181B]">{c.method}</span>
                            {isPrimary && (
                              <span className="text-[11px] text-[#D94E1F] font-medium">
                                · 主锚点
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-[#71717A] leading-relaxed num-tabular">
                            <span>{c.activityDate}</span>
                            <span> · {c.activityName}</span>
                            {c.rideMeta ? <span className="text-[#A1A1AA]">（{c.rideMeta}）</span> : null}
                            {c.windowRange ? (
                              <span className="ml-1.5 inline-block px-1.5 py-0.5 rounded bg-white text-[10px] text-[#52525B]">
                                {c.windowRange}
                              </span>
                            ) : null}
                          </div>
                          {c.note ? (
                            <div className="text-[10px] text-[#A1A1AA] leading-relaxed">{c.note}</div>
                          ) : null}
                        </div>
                        <div className="text-right shrink-0 num-tabular pt-0.5">
                          <div className="font-bold text-[#18181B]">{c.estimatedFtp} W</div>
                          <div className="text-[10px] text-[#A1A1AA]">
                            {c.rawWatts}W {c.factorLabel}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
                {report.excludedSubmaximalNote ? (
                  <p className="text-[11px] text-[#A1A1AA] leading-relaxed px-0.5">
                    {report.excludedSubmaximalNote}
                  </p>
                ) : null}
              </div>
            )}

            {/* Target FTP Fine-Tune + Zones Preview + Sync Destinations */}
            <div className="p-5 rounded-2xl bg-[#F7F7F5] space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-semibold text-[#18181B]">确认要同步的目标 FTP</div>
                  <div className="text-[11px] text-[#A1A1AA] mt-0.5">
                    默认填入估算值，也可按你的真实体感微调后再同步
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() =>
                      setTargetFtpInput(String(Math.max(80, (parsedTargetFtp ?? profile.ftp) - 1)))
                    }
                    className="w-8 h-8 rounded-lg bg-white hover:bg-[#ECECE7] text-sm font-medium text-[#18181B] transition-colors"
                  >
                    −
                  </button>
                  <div className="relative">
                    <input
                      type="number"
                      min={80}
                      max={600}
                      value={targetFtpInput}
                      onChange={(e) => setTargetFtpInput(e.target.value)}
                      className="w-24 px-3 py-1.5 pr-7 rounded-xl bg-white text-center text-sm font-bold text-[#18181B] num-tabular focus:outline-none focus:ring-1 focus:ring-[#18181B]/25"
                    />
                    <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[11px] text-[#A1A1AA]">
                      W
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setTargetFtpInput(String(Math.min(600, (parsedTargetFtp ?? profile.ftp) + 1)))
                    }
                    className="w-8 h-8 rounded-lg bg-white hover:bg-[#ECECE7] text-sm font-medium text-[#18181B] transition-colors"
                  >
                    +
                  </button>
                  <span className="text-xs font-semibold text-[#D94E1F] num-tabular pl-1">
                    {liveWKg} W/kg
                  </span>
                </div>
              </div>

              {/* Compact New Power Zones Preview */}
              <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5">
                {liveZones.map((z) => (
                  <div
                    key={z.zone}
                    className="p-2 rounded-xl bg-white text-center"
                  >
                    <div className="flex items-center justify-center gap-1 text-[10px] text-[#71717A]">
                      <span
                        className="inline-block w-2 h-2 rounded-full"
                        style={{ backgroundColor: ZONE_ACCENT[z.zone] }}
                      />
                      <span className="font-semibold text-[#18181B]">{z.zone}</span>
                      <span>{z.label}</span>
                    </div>
                    <div className="text-[11px] font-semibold text-[#18181B] num-tabular mt-1">
                      {z.range}
                    </div>
                  </div>
                ))}
              </div>

              {/* Sync Destinations */}
              <div className="space-y-2 pt-3 border-t border-[#EFEFED] text-xs">
                <div className="text-[11px] font-medium text-[#71717A]">同步目标</div>

                <label className="flex items-start gap-2.5 p-3 rounded-xl bg-white">
                  <input type="checkbox" checked readOnly className="mt-0.5 accent-[#D94E1F]" />
                  <div className="flex-1">
                    <div className="font-medium text-[#18181B]">CyclingHub 全站</div>
                    <div className="text-[11px] text-[#A1A1AA]">
                      立即更新课表库目标瓦数、功率区间、营养消耗与 AI 备赛基准
                    </div>
                  </div>
                </label>

                {icuConnected ? (
                  <div className="p-3 rounded-xl bg-white space-y-2">
                    <label className="flex items-start gap-2.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={syncToIcu}
                        disabled={!icuHasWrite}
                        onChange={(e) => setSyncToIcu(e.target.checked)}
                        className="mt-0.5 accent-[#D94E1F]"
                      />
                      <div className="flex-1">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <span className="font-medium text-[#18181B]">
                            Intervals.icu 骑行 FTP（{targets?.icu.athleteName || '已连接'}）
                          </span>
                          {targets?.icu.remoteFtp ? (
                            <span className="text-[11px] text-[#A1A1AA] num-tabular">
                              远端当前 {targets.icu.remoteFtp}W
                              {targets.icu.remoteIndoorFtp
                                ? ` · 室内 ${targets.icu.remoteIndoorFtp}W`
                                : ''}
                            </span>
                          ) : null}
                        </div>
                        <div className="text-[11px] text-[#A1A1AA] mt-0.5">
                          同步后，推送至 Zwift / Garmin / 高驰 / Wahoo 的 %FTP 课表将自动按新 FTP 换算
                        </div>
                      </div>
                    </label>

                    {icuHasWrite && syncToIcu && (
                      <label className="flex items-center gap-2 pl-6 text-[11px] text-[#71717A] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={syncIndoorFtp}
                          onChange={(e) => setSyncIndoorFtp(e.target.checked)}
                          className="accent-[#D94E1F]"
                        />
                        <span>同时更新 Intervals.icu 室内骑行台 FTP（indoor_ftp）</span>
                      </label>
                    )}

                    {!icuHasWrite && (
                      <div className="ml-6 p-2.5 rounded-xl bg-[#FFF8F5] flex items-center justify-between gap-3 flex-wrap">
                        <span className="text-[11px] text-[#9A3412]">
                          当前 Intervals.icu OAuth 为只读授权，补充一次设置写入权限即可一键写回 FTP。
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            analytics.trackImmediate('auth_click_icu', { surface: 'ftp_modal' });
                            onConnectIcu();
                          }}
                          className="btn-primary px-3 py-1 rounded-lg text-[11px] font-medium shrink-0"
                        >
                          授权写入权限 →
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="p-3 rounded-xl bg-white flex items-center justify-between gap-3 flex-wrap">
                    <div className="text-[11px] text-[#71717A]">
                      连接 Intervals.icu 后支持一键同步 FTP 并联动码表与 Zwift。
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onGoConnections();
                      }}
                      className="text-[11px] font-medium text-[#D94E1F] hover:underline shrink-0"
                    >
                      前往连接 →
                    </button>
                  </div>
                )}

                {targets?.strava.note && (
                  <div className="text-[11px] text-[#A1A1AA] px-1 leading-relaxed">
                    {targets.strava.note}
                  </div>
                )}
              </div>
            </div>

            {/* Sync Result Feedback */}
            {syncResult && (
              <div
                className={`p-3.5 rounded-xl text-xs space-y-1.5 ${
                  syncResult.icuSync.attempted && !syncResult.icuSync.synced
                    ? 'bg-[#FFF8F5] text-[#9A3412]'
                    : 'bg-[#F0FDF4] text-[#15803D]'
                }`}
              >
                <div className="font-semibold">
                  CyclingHub FTP 已同步更新为 {syncResult.profile.ftp}W（
                  {(syncResult.profile.ftp / Math.max(35, syncResult.profile.weightKg)).toFixed(2)} W/kg）
                </div>
                {syncResult.icuSync.attempted && syncResult.icuSync.synced && (
                  <div>
                    Intervals.icu 骑行 FTP 已写回并回读确认：{syncResult.icuSync.verifiedFtp}W
                    {syncResult.icuSync.verifiedIndoorFtp
                      ? `（室内 FTP ${syncResult.icuSync.verifiedIndoorFtp}W）`
                      : ''}
                  </div>
                )}
                {syncResult.icuSync.attempted && !syncResult.icuSync.synced && (
                  <div className="flex items-center justify-between gap-3 flex-wrap">
                    <span>{syncResult.icuSync.error || 'Intervals.icu 写入未成功'}</span>
                    {syncResult.icuSync.needsReauth && (
                      <button
                        type="button"
                        onClick={onConnectIcu}
                        className="btn-primary px-3 py-1 rounded-lg text-[11px] font-medium"
                      >
                        重新授权 Intervals.icu
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Footer CTA */}
            <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-[#F2F2EE]">
              <button
                type="button"
                disabled={syncing}
                onClick={onClose}
                className="btn-surface px-4 py-2 rounded-[10px] text-xs font-medium"
              >
                关闭
              </button>
              <button
                type="button"
                disabled={syncing || !parsedTargetFtp}
                onClick={handleSync}
                className="btn-primary px-5 py-2 rounded-[10px] text-xs font-medium disabled:opacity-50"
              >
                {syncing
                  ? '正在同步…'
                  : syncToIcu && icuConnected && icuHasWrite
                  ? `一键同步 ${parsedTargetFtp ?? ''}W 至本站与 Intervals.icu`
                  : `一键同步 ${parsedTargetFtp ?? ''}W 至本站`}
              </button>
            </div>
          </>
        ) : null}
      </div>
    </dialog>
  );
}
