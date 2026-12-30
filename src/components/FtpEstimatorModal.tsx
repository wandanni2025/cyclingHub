import { useEffect, useMemo, useRef, useState } from 'react';
import { apiClient } from '../services/apiClient';
import { analytics } from '../services/analytics';
import { useI18n, type Locale } from '../i18n';
import type {
  AthleteProfile,
  FtpEstimateCandidate,
  FtpEstimateReport,
  FtpSyncResponse,
  FtpSyncTargetsStatus,
} from '../types';
import { getZoneLabel } from '../types';

interface FtpEstimatorModalProps {
  open: boolean;
  profile: AthleteProfile;
  onClose: () => void;
  onProfileUpdated: (profile: AthleteProfile) => void;
  onConnectIcu: () => void;
  onGoConnections: () => void;
  onStartBlockPlan?: () => void;
}

const ZONE_ACCENT: Record<string, string> = {
  Z1: '#9CA3AF',
  Z2: '#3B82F6',
  Z3: '#22C55E',
  Z4: '#EAB308',
  Z5: '#EF4444',
  Z6: '#991B1B',
};

function computeZones(ftp: number, locale: Locale) {
  const safe = Math.max(80, Math.round(ftp));
  return [
    { zone: 'Z1', label: getZoneLabel('Z1', locale), range: `< ${Math.round(safe * 0.55)}W` },
    { zone: 'Z2', label: getZoneLabel('Z2', locale), range: `${Math.round(safe * 0.56)}–${Math.round(safe * 0.75)}W` },
    { zone: 'Z3', label: getZoneLabel('Z3', locale), range: `${Math.round(safe * 0.76)}–${Math.round(safe * 0.9)}W` },
    { zone: 'Z4', label: getZoneLabel('Z4', locale), range: `${Math.round(safe * 0.91)}–${Math.round(safe * 1.05)}W` },
    { zone: 'Z5', label: locale === 'en' ? 'VO2' : 'VO2', range: `${Math.round(safe * 1.06)}–${Math.round(safe * 1.2)}W` },
    { zone: 'Z6', label: getZoneLabel('Z6', locale), range: `${Math.round(safe * 1.21)}–${Math.round(safe * 1.5)}W` },
  ];
}

const CJK_RE = /[\u4e00-\u9fa5]/;

function formatConfidenceLabel(report: FtpEstimateReport, locale: Locale): string {
  if (locale === 'zh') return report.confidenceLabel;
  if (report.confidenceLabel && !CJK_RE.test(report.confidenceLabel)) return report.confidenceLabel;
  const map: Record<FtpEstimateReport['confidence'], string> = {
    high: 'High confidence',
    medium: 'Medium confidence',
    low: 'Low confidence',
    insufficient: 'Insufficient data',
  };
  return map[report.confidence] || 'Estimated';
}

function formatFtpExplanationEn(report: FtpEstimateReport): string {
  if (!CJK_RE.test(report.explanation)) return report.explanation;
  if (report.estimatedFtp === null) {
    return `Not enough continuous 1Hz power efforts were found in the last ${report.lookbackDays} days (${report.ridesScanned} rides scanned, ${report.ridesWithStreams} with streams). Try switching to 90 days or logging a steady 12–20 min climb/TT effort.`;
  }
  const diff = report.deltaWatts;
  const dir =
    diff > 3
      ? `is ${diff}W (+${report.deltaPct}%) above your current setting`
      : diff < -3
        ? `is ${Math.abs(diff)}W (${report.deltaPct}%) below your current setting`
        : 'aligns closely with your current setting';
  const wPrime = report.wPrimeKj !== null ? ` W′ is estimated around ${report.wPrimeKj} kJ.` : '';
  const action =
    report.suggestedAction === 'upgrade'
      ? ' Consider raising your FTP so your power zones and interval targets reflect current fitness.'
      : report.suggestedAction === 'adjust_down'
        ? ' Consider adjusting down slightly if recent threshold sessions felt unsustainable, or test fresh.'
        : ' Keeping your current FTP is reasonable.';
  return `Across ${report.ridesScanned} rides (${report.ridesWithStreams} with 1Hz power streams) over the last ${report.lookbackDays} days, your estimated eFTP (${report.estimatedFtp}W) ${dir} (${report.currentFtp}W).${wPrime}${action}`;
}

function translateFtpTextEn(text: string): string {
  if (!CJK_RE.test(text)) return text;
  return text
    .replace(/2\s*参数\s*CP\s*模型/g, '2-Param CP Model')
    .replace(/(\d+)\s*分钟/g, '$1m')
    .replace(/(\d+)\s*秒/g, '$1s')
    .replace(/连续\s*/g, 'Continuous ')
    .replace(/最大平均功率/g, 'Peak Avg')
    .replace(/峰值功率/g, 'Peak Power')
    .replace(/峰值/g, 'Peak')
    .replace(/阈值/g, 'Threshold')
    .replace(/甜区/g, 'Sweet Spot')
    .replace(/爬坡/g, 'Climb')
    .replace(/平路/g, 'Flat')
    .replace(/有氧/g, 'Aerobic')
    .replace(/比赛/g, 'Race')
    .replace(/模型拟合/g, 'Model Fit')
    .replace(/拟合/g, 'Fit')
    .replace(/换算/g, 'Scaled')
    .replace(/折算/g, 'Scaled')
    .replace(/估算/g, 'Est.')
    .replace(/参考/g, 'Ref.')
    .replace(/兜底/g, 'Fallback')
    .replace(/前段/g, 'Early')
    .replace(/中段/g, 'Mid')
    .replace(/后段/g, 'Late')
    .replace(/时间窗/g, 'window')
    .replace(/均功/g, 'avg')
    .replace(/爬升/g, 'gain')
    .replace(/时长/g, 'dur')
    .replace(/心率/g, 'HR')
    .replace(/踏频/g, 'cadence')
    .replace(/权重/g, 'weight')
    .replace(/，/g, ', ')
    .replace(/。/g, '. ')
    .replace(/（/g, ' (')
    .replace(/）/g, ')')
    .replace(/·/g, '·')
    .trim();
}

function formatCandidateMethod(c: FtpEstimateCandidate, locale: Locale): string {
  if (locale === 'zh') return c.method;
  const translated = translateFtpTextEn(c.method);
  if (CJK_RE.test(translated)) {
    const dur = c.durationLabel && !CJK_RE.test(c.durationLabel) ? c.durationLabel : translateFtpTextEn(c.durationLabel);
    return c.tier === 'model' ? '2-Param CP Model' : `${dur || 'Best'} Effort Peak`;
  }
  return translated;
}

export function FtpEstimatorModal({
  open,
  profile,
  onClose,
  onProfileUpdated,
  onConnectIcu,
  onGoConnections,
  onStartBlockPlan,
}: FtpEstimatorModalProps) {
  const { locale, isEn, pick } = useI18n();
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
        if (!cancelled) setError(err?.message || pick('估算 FTP 失败，请稍后重试', 'Failed to estimate FTP. Please try again.'));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, lookbackDays]); // eslint-disable-line react-hooks/exhaustive-deps

  const parsedTargetFtp = useMemo(() => {
    const n = parseInt(targetFtpInput, 10);
    if (!Number.isFinite(n) || n < 80 || n > 600) return null;
    return n;
  }, [targetFtpInput]);

  const liveZones = useMemo(
    () => computeZones(parsedTargetFtp ?? report?.estimatedFtp ?? profile.ftp, locale),
    [parsedTargetFtp, report?.estimatedFtp, profile.ftp, locale]
  );

  const liveWKg = useMemo(() => {
    const val = parsedTargetFtp ?? report?.estimatedFtp ?? profile.ftp;
    return (val / Math.max(35, profile.weightKg)).toFixed(2);
  }, [parsedTargetFtp, report?.estimatedFtp, profile.ftp, profile.weightKg]);

  const handleSync = async () => {
    if (!parsedTargetFtp) {
      setError(pick('请输入 80–600 W 之间的有效 FTP 数值', 'Please enter a valid FTP between 80 and 600 W.'));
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
      setError(err?.message || pick('同步 FTP 失败', 'Failed to sync FTP.'));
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
              {pick('当前 FTP 科学估算', 'eFTP Estimator')}
            </h2>
            <p className="text-xs text-[#A1A1AA]">
              {pick(
                '基于连续时间窗 1Hz 功率流与 2 参数 CP 模型推算，绝不跨越停顿拼接',
                'Derived from continuous 1Hz power streams and a 2-parameter CP model — never stitched across pauses.'
              )}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <div
              role="group"
              aria-label={pick('选择估算时间窗', 'Select lookback window')}
              className="segmented-track inline-flex items-center p-0.5 rounded-[10px] text-xs"
            >
              {([42, 90] as const).map((d) => (
                <button
                  key={d}
                  type="button"
                  aria-pressed={lookbackDays === d}
                  disabled={loading}
                  onClick={() => {
                    if (lookbackDays !== d) {
                      analytics.track('ftp_estimator_window_switch', { days: d });
                      setLookbackDays(d);
                    }
                  }}
                  className={`min-h-8 px-3 py-1 rounded-[8px] transition-all touch-manipulation select-none ${
                    lookbackDays === d
                      ? 'segmented-btn-active'
                      : 'text-[#71717A] hover:text-[#18181B]'
                  }`}
                >
                  {isEn ? `${d}d` : `近 ${d} 天`}
                </button>
              ))}
            </div>
            <button
              type="button"
              disabled={syncing}
              onClick={onClose}
              aria-label={pick('关闭', 'Close')}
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
            <span>
              {isEn
                ? `Scanning continuous power streams from the last ${lookbackDays} days…`
                : `正在扫描近 ${lookbackDays} 天连续功率流…`}
            </span>
          </div>
        ) : report ? (
          <>
            {/* Hero Comparison Strip */}
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-stretch">
              <div className="sm:col-span-5 p-4 rounded-2xl bg-[#F7F7F5] flex flex-col justify-between">
                <div className="text-[11px] text-[#A1A1AA]">{pick('当前设定 FTP', 'Current FTP')}</div>
                <div className="mt-2 flex items-baseline gap-1.5">
                  <span className="text-3xl font-bold text-[#18181B] num-tabular">
                    {report.currentFtp}
                  </span>
                  <span className="text-xs text-[#71717A]">W</span>
                </div>
                <div className="text-[11px] text-[#71717A] mt-1 num-tabular">
                  {report.currentWKg.toFixed(2)} W/kg · {pick(`体重 ${profile.weightKg}kg`, `${profile.weightKg} kg`)}
                </div>
              </div>

              <div className="sm:col-span-7 p-4 rounded-2xl bg-[#F7F7F5] flex flex-col justify-between">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-[#D94E1F]">
                    {isEn
                      ? `Estimated eFTP (Last ${report.lookbackDays}d)`
                      : `估算当前 eFTP（近 ${report.lookbackDays} 天）`}
                  </span>
                  <span className="text-[11px] text-[#71717A]">
                    {formatConfidenceLabel(report, locale)}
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
                        {report.deltaWatts !== 0
                          ? ` (${report.deltaPct > 0 ? '+' : ''}${report.deltaPct}%)`
                          : pick(' 持平', ' unchanged')}
                      </span>
                    </div>
                    <div className="text-[11px] text-[#71717A] mt-1 flex items-center gap-3 flex-wrap num-tabular">
                      <span>{report.estimatedWKg?.toFixed(2)} W/kg</span>
                      {report.wPrimeKj !== null && (
                        <span>
                          {isEn
                            ? `W′ ≈ ${report.wPrimeKj} kJ`
                            : `无氧储备 W' ≈ ${report.wPrimeKj} kJ`}
                        </span>
                      )}
                      <span className="text-[#A1A1AA]">
                        {isEn
                          ? `${report.ridesScanned} rides (${report.ridesWithStreams} w/ 1Hz streams)`
                          : `扫描 ${report.ridesScanned} 场（${report.ridesWithStreams} 场含 1Hz 流）`}
                      </span>
                    </div>
                  </>
                ) : (
                  <div className="mt-2 text-sm text-[#71717A]">
                    {isEn
                      ? `Not enough continuous power streams in the last ${report.lookbackDays} days`
                      : `近 ${report.lookbackDays} 天暂无足够连续功率流`}
                  </div>
                )}
              </div>
            </div>

            {/* Coach Explanation */}
            <div className="p-4 rounded-2xl bg-[#F7F7F5] text-xs text-[#52525B] leading-relaxed">
              {isEn ? formatFtpExplanationEn(report) : report.explanation}
            </div>

            {/* Transparent Evidence Breakdown */}
            {report.candidates.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-[#18181B]">
                    {pick('估算依据（真实连续时间窗溯源）', 'Evidence (Continuous Efforts)')}
                  </span>
                  <span className="text-[11px] text-[#A1A1AA] num-tabular">
                    {isEn
                      ? `${report.startDate} to ${report.endDate}`
                      : `${report.startDate} 至 ${report.endDate}`}
                  </span>
                </div>
                <div className="divide-y divide-[#EFEFED] bg-[#F7F7F5] rounded-2xl overflow-hidden">
                  {report.candidates.map((c) => {
                    const isPrimary = c.id === report.primaryAnchorId;
                    const displayRideMeta = c.rideMeta
                      ? isEn
                        ? translateFtpTextEn(c.rideMeta)
                        : c.rideMeta
                      : '';
                    const displayNote = c.note
                      ? isEn && CJK_RE.test(c.note)
                        ? ''
                        : c.note
                      : '';
                    const displayFactor = isEn ? translateFtpTextEn(c.factorLabel) : c.factorLabel;
                    return (
                      <div
                        key={c.id}
                        className="px-4 py-3 flex items-start justify-between gap-3 text-xs"
                      >
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-semibold text-[#18181B]">
                              {formatCandidateMethod(c, locale)}
                            </span>
                            {isPrimary && (
                              <span className="text-[11px] text-[#D94E1F] font-medium">
                                {pick('· 主锚点', '· Primary Anchor')}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-[#71717A] leading-relaxed num-tabular">
                            <span>{c.activityDate}</span>
                            <span> · {c.activityName}</span>
                            {displayRideMeta && (!isEn || !CJK_RE.test(displayRideMeta)) ? (
                              <span className="text-[#A1A1AA]">
                                {isEn ? ` (${displayRideMeta})` : `（${displayRideMeta}）`}
                              </span>
                            ) : null}
                            {c.windowRange ? (
                              <span className="ml-1.5 inline-block px-1.5 py-0.5 rounded bg-white text-[10px] text-[#52525B]">
                                {c.windowRange}
                              </span>
                            ) : null}
                          </div>
                          {displayNote ? (
                            <div className="text-[10px] text-[#A1A1AA] leading-relaxed">{displayNote}</div>
                          ) : null}
                        </div>
                        <div className="text-right shrink-0 num-tabular pt-0.5">
                          <div className="font-bold text-[#18181B]">{c.estimatedFtp} W</div>
                          <div className="text-[10px] text-[#A1A1AA]">
                            {c.rawWatts}W {isEn && CJK_RE.test(displayFactor) ? '' : displayFactor}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
                {report.excludedSubmaximalNote ? (
                  <p className="text-[11px] text-[#A1A1AA] leading-relaxed px-0.5">
                    {isEn && CJK_RE.test(report.excludedSubmaximalNote)
                      ? 'Submaximal efforts that did not show near-maximal pacing were automatically excluded.'
                      : report.excludedSubmaximalNote}
                  </p>
                ) : null}
              </div>
            )}

            {/* Target FTP Fine-Tune + Zones Preview + Sync Destinations */}
            <div className="p-5 rounded-2xl bg-[#F7F7F5] space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="text-xs font-semibold text-[#18181B]">
                  {pick('确认要同步的目标 FTP', 'Confirm target FTP to sync')}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      const next = Math.max(80, (parsedTargetFtp ?? profile.ftp) - 1);
                      analytics.track('ftp_estimator_finetune', { dir: 'down', ftp: next });
                      setTargetFtpInput(String(next));
                    }}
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
                    onClick={() => {
                      const next = Math.min(600, (parsedTargetFtp ?? profile.ftp) + 1);
                      analytics.track('ftp_estimator_finetune', { dir: 'up', ftp: next });
                      setTargetFtpInput(String(next));
                    }}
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
                <div className="text-[11px] font-medium text-[#71717A]">
                  {pick('同步目标', 'Sync Destinations')}
                </div>

                <label className="flex items-start gap-2.5 p-3 rounded-xl bg-white">
                  <input type="checkbox" checked readOnly className="mt-0.5 accent-[#D94E1F]" />
                  <div className="flex-1">
                    <div className="font-medium text-[#18181B]">
                      {pick('CyclingHub 全站', 'CyclingHub (All Views)')}
                    </div>
                    <div className="text-[11px] text-[#A1A1AA]">
                      {pick(
                        '立即更新课表库目标瓦数、功率区间、营养消耗与训练计划基准',
                        'Updates workout wattage targets, Coggan zones, nutrition kJ, and training plan baseline.'
                      )}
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
                        onChange={(e) => {
                          analytics.track('ftp_estimator_target_toggle', {
                            field: 'syncToIcu',
                            checked: e.target.checked,
                          });
                          setSyncToIcu(e.target.checked);
                        }}
                        className="mt-0.5 accent-[#D94E1F]"
                      />
                      <div className="flex-1">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <span className="font-medium text-[#18181B]">
                            {isEn
                              ? `Intervals.icu Cycling FTP (${targets?.icu.athleteName || 'Connected'})`
                              : `Intervals.icu 骑行 FTP（${targets?.icu.athleteName || '已连接'}）`}
                          </span>
                          {targets?.icu.remoteFtp ? (
                            <span className="text-[11px] text-[#A1A1AA] num-tabular">
                              {isEn
                                ? `Remote ${targets.icu.remoteFtp}W${targets.icu.remoteIndoorFtp ? ` · Indoor ${targets.icu.remoteIndoorFtp}W` : ''}`
                                : `远端当前 ${targets.icu.remoteFtp}W${targets.icu.remoteIndoorFtp ? ` · 室内 ${targets.icu.remoteIndoorFtp}W` : ''}`}
                            </span>
                          ) : null}
                        </div>
                        <div className="text-[11px] text-[#A1A1AA] mt-0.5">
                          {pick(
                            '同步后，推送至 Zwift / Garmin / 高驰 / Wahoo 的 %FTP 课表将自动按新 FTP 换算',
                            '%FTP workouts pushed to Zwift / Garmin / COROS / Wahoo will automatically scale to the new FTP.'
                          )}
                        </div>
                      </div>
                    </label>

                    {icuHasWrite && syncToIcu && (
                      <label className="flex items-center gap-2 pl-6 text-[11px] text-[#71717A] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={syncIndoorFtp}
                          onChange={(e) => {
                            analytics.track('ftp_estimator_target_toggle', {
                              field: 'syncIndoorFtp',
                              checked: e.target.checked,
                            });
                            setSyncIndoorFtp(e.target.checked);
                          }}
                          className="accent-[#D94E1F]"
                        />
                        <span>
                          {pick(
                            '同时更新 Intervals.icu 室内骑行台 FTP（indoor_ftp）',
                            'Also update Intervals.icu indoor trainer FTP (indoor_ftp)'
                          )}
                        </span>
                      </label>
                    )}

                    {!icuHasWrite && (
                      <div className="ml-6 p-2.5 rounded-xl bg-[#FFF8F5] flex items-center justify-between gap-3 flex-wrap">
                        <span className="text-[11px] text-[#9A3412]">
                          {pick(
                            '当前 Intervals.icu OAuth 为只读授权，补充一次设置写入权限即可一键写回 FTP。',
                            'Your Intervals.icu connection is currently read-only. Re-authorize once with settings write scope to push FTP.'
                          )}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            analytics.trackImmediate('auth_click_icu', { surface: 'ftp_modal' });
                            onConnectIcu();
                          }}
                          className="btn-primary px-3 py-1 rounded-lg text-[11px] font-medium shrink-0"
                        >
                          {pick('授权写入权限 →', 'Grant write scope →')}
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="p-3 rounded-xl bg-white flex items-center justify-between gap-3 flex-wrap">
                    <div className="text-[11px] text-[#71717A]">
                      {pick(
                        '连接 Intervals.icu 后支持一键同步 FTP 并联动码表与 Zwift。',
                        'Connect Intervals.icu to push FTP straight to your head unit and Zwift.'
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        analytics.track('ftp_estimator_go_connect');
                        onClose();
                        onGoConnections();
                      }}
                      className="text-[11px] font-medium text-[#D94E1F] hover:underline shrink-0"
                    >
                      {pick('前往连接 →', 'Connect →')}
                    </button>
                  </div>
                )}

                {targets?.strava.note && (
                  <div className="text-[11px] text-[#A1A1AA] px-1 leading-relaxed">
                    {isEn && CJK_RE.test(targets.strava.note)
                      ? 'Strava does not currently support updating athlete FTP via public API — update it directly in Strava settings if needed.'
                      : targets.strava.note}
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
                  {isEn
                    ? `CyclingHub FTP updated to ${syncResult.profile.ftp}W (${(syncResult.profile.ftp / Math.max(35, syncResult.profile.weightKg)).toFixed(2)} W/kg)`
                    : `CyclingHub FTP 已同步更新为 ${syncResult.profile.ftp}W（${(syncResult.profile.ftp / Math.max(35, syncResult.profile.weightKg)).toFixed(2)} W/kg）`}
                </div>
                {syncResult.icuSync.attempted && syncResult.icuSync.synced && (
                  <div>
                    {isEn
                      ? `Intervals.icu cycling FTP pushed & verified: ${syncResult.icuSync.verifiedFtp}W${syncResult.icuSync.verifiedIndoorFtp ? ` (indoor ${syncResult.icuSync.verifiedIndoorFtp}W)` : ''}`
                      : `Intervals.icu 骑行 FTP 已写回并回读确认：${syncResult.icuSync.verifiedFtp}W${syncResult.icuSync.verifiedIndoorFtp ? `（室内 FTP ${syncResult.icuSync.verifiedIndoorFtp}W）` : ''}`}
                  </div>
                )}
                {syncResult.icuSync.attempted && !syncResult.icuSync.synced && (
                  <div className="flex items-center justify-between gap-3 flex-wrap">
                    <span>
                      {syncResult.icuSync.error || pick('Intervals.icu 写入未成功', 'Intervals.icu write did not succeed')}
                    </span>
                    {syncResult.icuSync.needsReauth && (
                      <button
                        type="button"
                        onClick={onConnectIcu}
                        className="btn-primary px-3 py-1 rounded-lg text-[11px] font-medium"
                      >
                        {pick('重新授权 Intervals.icu', 'Re-authorize Intervals.icu')}
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Footer CTA */}
            <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-[#F2F2EE] flex-wrap">
              <button
                type="button"
                disabled={syncing}
                onClick={onClose}
                className="btn-surface px-4 py-2 rounded-[10px] text-xs font-medium"
              >
                {pick('关闭', 'Close')}
              </button>
              {syncResult && onStartBlockPlan ? (
                <button
                  type="button"
                  onClick={() => {
                    analytics.track('block_plan_entry_click', {
                      surface: 'ftp_modal',
                      ftp: syncResult.profile.ftp,
                    });
                    onClose();
                    onStartBlockPlan();
                  }}
                  className="btn-primary px-5 py-2 rounded-[10px] text-xs font-semibold touch-manipulation"
                >
                  {pick('基于新 FTP 开启 4 周提瓦 →', 'Start 4-Wk Build with New FTP →')}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={syncing || !parsedTargetFtp}
                  onClick={handleSync}
                  className="btn-primary px-5 py-2 rounded-[10px] text-xs font-medium disabled:opacity-50"
                >
                  {syncing
                    ? pick('正在同步…', 'Syncing…')
                    : syncToIcu && icuConnected && icuHasWrite
                      ? isEn
                        ? `Sync ${parsedTargetFtp ?? ''}W to Hub & Intervals.icu`
                        : `一键同步 ${parsedTargetFtp ?? ''}W 至本站与 Intervals.icu`
                      : isEn
                        ? `Sync ${parsedTargetFtp ?? ''}W to CyclingHub`
                        : `一键同步 ${parsedTargetFtp ?? ''}W 至本站`}
                </button>
              )}
            </div>
          </>
        ) : null}
      </div>
    </dialog>
  );
}
