import { useEffect, useMemo, useRef, useState } from 'react';
import { toPng } from 'html-to-image';
import {
  ZONE_COLORS,
  formatDuration,
  type Workout,
} from '../types';
import {
  buildCheatCardSummary,
  canUseNativeFileShare,
  downloadWorkoutErg,
  downloadWorkoutFit,
  downloadWorkoutMrc,
  downloadWorkoutZwo,
  inspectFitWorkoutPlan,
  sanitizeExportFilename,
  shareWorkoutFit,
  type FitExportOptions,
  type FitPowerMode,
} from '../services/workoutExport';
import {
  DEVICE_ECOSYSTEMS,
  readPreferredEcosystem,
  savePreferredEcosystem,
  type EcosystemId,
} from '../services/deviceEcosystems';
import { DeviceBrandIcon } from './EcosystemPlatformsGrid';
import { hydrateWorkoutDetail } from '../services/workoutCatalog';
import { syncToIntervals } from '../services/intervalsSync';
import { analytics } from '../services/analytics';
import { WorkoutBarChart } from './WorkoutBarChart';

function toLocalYmd(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export interface SyncToDeviceSheetProps {
  open: boolean;
  workout: Workout | null;
  ftp: number;
  defaultDate?: string;
  initialTab?: 'export' | 'cheat';
  icuConnected: boolean;
  onClose: () => void;
  onGoConnect?: () => void;
  onIcuSynced?: (dateYmd: string, eventId?: string) => void;
  onExported?: (format: 'fit' | 'zwo' | 'mrc' | 'erg') => void;
}

export function SyncToDeviceSheet({
  open,
  workout,
  ftp,
  defaultDate,
  initialTab = 'export',
  icuConnected,
  onClose,
  onGoConnect,
  onIcuSynced,
  onExported,
}: SyncToDeviceSheetProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cheatCardRef = useRef<HTMLDivElement>(null);

  const [hydrated, setHydrated] = useState<Workout | null>(workout);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [activeTab, setActiveTab] = useState<'export' | 'cheat'>(initialTab);

  // FIT V2 Options — Decision #2: Default %FTP adaptive with in-sheet switch to Absolute Watts
  const [powerMode, setPowerMode] = useState<FitPowerMode>('pct_ftp');
  const [foldRepeats, setFoldRepeats] = useState(true);
  const [splitRamps, setSplitRamps] = useState(true);
  const [asciiNameOnly, setAsciiNameOnly] = useState(false);
  const [selectedBrand, setSelectedBrand] = useState<EcosystemId>(() => readPreferredEcosystem());

  // ICU push confirm & status
  const [syncDate, setSyncDate] = useState(defaultDate || toLocalYmd());
  const [confirmingIcu, setConfirmingIcu] = useState(false);
  const [pushingIcu, setPushingIcu] = useState(false);

  // Feedback toast inside sheet
  const [notice, setNotice] = useState<{ tone: 'ok' | 'err'; text: string; sub?: string } | null>(null);
  const [exportingPng, setExportingPng] = useState(false);

  const supportsShare = useMemo(() => canUseNativeFileShare(), []);

  // Sync native <dialog> top-layer modal state
  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open && workout) {
      if (!dlg.open) {
        try {
          dlg.showModal();
        } catch {
          // fallback if already open
        }
      }
    } else if (dlg.open) {
      dlg.close();
    }
  }, [open, workout]);

  // Safari fallback light-dismiss when closedby="any" is unsupported (Modern Web Guidance)
  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    const onNativeClose = () => {
      onClose();
    };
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

  useEffect(() => {
    if (!open || !workout) return;
    setActiveTab(initialTab);
    setSyncDate(defaultDate || toLocalYmd());
    setConfirmingIcu(false);
    setNotice(null);
    setHydrated(workout);

    if (!workout.blocks || workout.blocks.length === 0) {
      let active = true;
      setLoadingDetail(true);
      hydrateWorkoutDetail(workout)
        .then((full) => {
          if (active) setHydrated(full);
        })
        .finally(() => {
          if (active) setLoadingDetail(false);
        });
      return () => {
        active = false;
      };
    }
    setLoadingDetail(false);
  }, [open, workout, defaultDate, initialTab]);

  const fitOpts: FitExportOptions = useMemo(
    () => ({ powerMode, foldRepeats, splitRamps, asciiNameOnly }),
    [powerMode, foldRepeats, splitRamps, asciiNameOnly]
  );

  const inspection = useMemo(() => {
    if (!hydrated || !hydrated.blocks?.length) return null;
    return inspectFitWorkoutPlan(hydrated, ftp, fitOpts);
  }, [hydrated, ftp, fitOpts]);

  const cheatCard = useMemo(() => {
    if (!hydrated || !hydrated.blocks?.length) return null;
    return buildCheatCardSummary(hydrated, ftp);
  }, [hydrated, ftp]);

  const brandSpec = useMemo(
    () => DEVICE_ECOSYSTEMS.find((b) => b.id === selectedBrand) || DEVICE_ECOSYSTEMS[0],
    [selectedBrand]
  );

  if (!open || !workout) {
    return <dialog ref={dialogRef} {...({ closedby: 'any' } as any)} className="hidden" />;
  }

  const targetWorkout = hydrated || workout;

  const handleSelectBrand = (id: EcosystemId) => {
    setSelectedBrand(id);
    savePreferredEcosystem(id);
  };

  const handleFitAction = async (preferShare: boolean) => {
    if (loadingDetail || !targetWorkout.blocks?.length) return;
    analytics.track('workout_zwo_download', {
      workoutId: targetWorkout.id,
      format: 'fit_v2',
      powerMode,
      foldRepeats,
      splitRamps,
      preferShare,
    });
    if (preferShare && supportsShare) {
      const mode = await shareWorkoutFit(targetWorkout, ftp, fitOpts, true);
      if (mode === 'share') {
        onExported?.('fit');
        setNotice({ tone: 'ok', text: '已唤起系统分享面板，可发送给微信文件传输助手或保存至手机「文件」。' });
      } else if (mode === 'download') {
        onExported?.('fit');
        setNotice({ tone: 'ok', text: `已下载 ${sanitizeExportFilename(targetWorkout.name)}.fit（${powerMode === 'pct_ftp' ? '%FTP 自适应' : `${ftp}W 绝对瓦数`}）` });
      }
    } else {
      downloadWorkoutFit(targetWorkout, ftp, fitOpts);
      onExported?.('fit');
      setNotice({
        tone: 'ok',
        text: `已下载 ${sanitizeExportFilename(targetWorkout.name)}.fit（${powerMode === 'pct_ftp' ? '%FTP 自适应' : `${ftp}W 绝对瓦数`}）`,
        sub: selectedBrand === 'garmin_cn' || selectedBrand === 'garmin_global' ? '连接电脑拷入 Garmin/NewFiles 目录即可原生识别。' : undefined,
      });
    }
  };

  const handleAltFormat = (fmt: 'zwo' | 'mrc' | 'erg') => {
    if (loadingDetail || !targetWorkout.blocks?.length) return;
    analytics.track('workout_zwo_download', { workoutId: targetWorkout.id, format: fmt });
    if (fmt === 'zwo') downloadWorkoutZwo(targetWorkout);
    else if (fmt === 'mrc') downloadWorkoutMrc(targetWorkout);
    else downloadWorkoutErg(targetWorkout, ftp);
    onExported?.(fmt);
    setNotice({
      tone: 'ok',
      text: `已下载 ${sanitizeExportFilename(targetWorkout.name)}.${fmt}`,
    });
  };

  const handlePushIcu = async () => {
    if (loadingDetail || pushingIcu) return;
    setPushingIcu(true);
    setNotice(null);
    try {
      const res = await syncToIntervals(targetWorkout, ftp, syncDate, true);
      const v = res.verification;
      analytics.track('workout_icu_sync', {
        workoutId: targetWorkout.id,
        date: syncDate,
        ok: true,
        allPctFtp: Boolean(v?.allStepsUsePctFtp),
        surface: 'sync_to_device_sheet',
      });
      setConfirmingIcu(false);
      onIcuSynced?.(syncDate, res.event?.id ? String(res.event.id) : undefined);
      setNotice({
        tone: 'ok',
        text: `已按原生 %FTP 写入 Intervals.icu（${syncDate}）`,
        sub: `${v?.allStepsUsePctFtp ? '%FTP 单位完整保留' : '已提交'} · ${v?.movingTimeMatches ? '时长一致' : '请在 ICU 核对时长'}`,
      });
    } catch (err: any) {
      analytics.track('workout_icu_sync', {
        workoutId: targetWorkout.id,
        date: syncDate,
        ok: false,
        surface: 'sync_to_device_sheet',
      });
      setNotice({ tone: 'err', text: `推送失败：${err?.message || '请检查网络连接'}` });
      setConfirmingIcu(false);
    } finally {
      setPushingIcu(false);
    }
  };

  const handleCopyCheatText = async () => {
    if (!cheatCard) return;
    try {
      await navigator.clipboard.writeText(cheatCard.plainText);
      analytics.track('workout_cheat_card_copy', { workoutId: targetWorkout.id });
      setNotice({ tone: 'ok', text: '已复制速记文本，可直接照录进 iGPSPORT / 顽鹿 / 百锐腾 App 课程编辑器。' });
    } catch {
      setNotice({ tone: 'err', text: '当前环境限制剪贴板写入，请长按下方文字复制或保存图卡 PNG。' });
    }
  };

  const handleExportCheatPng = async () => {
    if (!cheatCardRef.current || exportingPng) return;
    setExportingPng(true);
    try {
      const dataUrl = await toPng(cheatCardRef.current, {
        pixelRatio: 2,
        backgroundColor: '#FFFFFF',
      });
      const a = document.createElement('a');
      a.href = dataUrl;
      a.download = `${sanitizeExportFilename(targetWorkout.name)}_速记卡.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      analytics.track('workout_cheat_card_png', { workoutId: targetWorkout.id });
      setNotice({ tone: 'ok', text: '已导出高清速记图卡 PNG，可直接存手机相册或设锁屏随时查看。' });
    } catch {
      setNotice({ tone: 'err', text: '图卡导出失败，可改用一键复制纯文本或手机截屏。' });
    } finally {
      setExportingPng(false);
    }
  };

  const icuSection = (
    <div
      className={`p-3.5 rounded-xl border space-y-2.5 ${
        icuConnected
          ? 'bg-gradient-to-b from-[#FFF9F6] to-white border-[#F1C9B9] text-[#111214] shadow-[0_1px_4px_rgba(217,78,31,0.06)]'
          : 'bg-[#FAF9F6] border-[#E5E4DF] text-[#111214]'
      }`}
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div className="space-y-0.5 min-w-0">
          <div className="flex items-center gap-2 flex-wrap text-xs font-semibold">
            <img
              src="/brand/devices/intervals.png"
              alt="Intervals.icu"
              className="w-4 h-4 rounded-[4px] object-cover ring-1 ring-black/10 shrink-0"
            />
            <span>云端自动下发 · Intervals.icu（原生 %FTP）</span>
            <span
              className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                icuConnected
                  ? 'bg-[#ECFDF3] border border-[#ABEFC6] text-[#067647]'
                  : 'bg-white border border-[#E5E4DF] text-[#5E626B]'
              }`}
            >
              {icuConnected ? '已连接 · 推荐' : '未连接'}
            </span>
          </div>
          <p className="text-[11px] leading-relaxed text-[#5E626B]">
            同步至 Garmin 国际 / COROS DURA / Wahoo / 迈金 OnelapFit（C506·C606）/ Zwift 时自动匹配设备 FTP
          </p>
        </div>

        {icuConnected ? (
          <div className="flex items-center gap-1.5 shrink-0">
            <input
              type="date"
              value={syncDate}
              onChange={(e) => setSyncDate(e.target.value)}
              className="px-2 py-1.5 rounded-lg bg-white border border-[#D6D4CC] text-[#111214] text-xs num-tabular focus:outline-none focus:border-[#D94E1F]"
            />
            {!confirmingIcu ? (
              <button
                type="button"
                disabled={loadingDetail || pushingIcu}
                onClick={() => setConfirmingIcu(true)}
                className="btn-primary px-3.5 py-1.5 rounded-lg text-xs font-semibold shrink-0 disabled:opacity-50"
              >
                推送 ICU
              </button>
            ) : (
              <button
                type="button"
                disabled={pushingIcu}
                onClick={handlePushIcu}
                className="px-3.5 py-1.5 rounded-lg bg-[#16A34A] hover:bg-[#15803D] text-white text-xs font-semibold shrink-0 disabled:opacity-50 shadow-xs"
              >
                {pushingIcu ? '写入中…' : '确认写入 ✓'}
              </button>
            )}
          </div>
        ) : (
          <button
            type="button"
            onClick={() => {
              dialogRef.current?.close();
              onGoConnect?.();
            }}
            className="btn-surface px-3 py-1.5 rounded-lg text-xs font-medium shrink-0 self-start sm:self-center"
          >
            去绑定 ICU →
          </button>
        )}
      </div>

      {confirmingIcu && icuConnected && (
        <div className="px-3 py-2 rounded-lg bg-[#FFF4EF] border border-[#F1C9B9] flex items-center justify-between gap-2 text-[11px]">
          <span className="text-[#111214]">
            确认写入 <strong className="num-tabular text-[#BF3E13]">{syncDate}</strong> Intervals.icu 日历（不改动已有营养 NOTE）？
          </span>
          <button
            type="button"
            onClick={() => setConfirmingIcu(false)}
            className="text-[#5E626B] hover:text-[#111214] shrink-0"
          >
            取消
          </button>
        </div>
      )}
    </div>
  );

  const fitSection = (
    <div
      className={`p-4 rounded-xl bg-white border space-y-3 ${
        !icuConnected ? 'border-[#D94E1F]/50 ring-2 ring-[#D94E1F]/8' : 'border-[#E5E4DF]'
      }`}
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div>
          <div className="text-sm font-bold text-[#111214] tracking-tight">标准二进制 .FIT 课表导出（V2）</div>
          <p className="text-[11px] text-[#5E626B] mt-0.5">
            原生支持重复组折叠与踏频目标，兼容 Garmin 国行 USB NewFiles 与主流码表
          </p>
        </div>

        {/* Decision #2: Default %FTP adaptive with instant toggle to Absolute Watts */}
        <div className="segmented-track inline-flex p-0.5 rounded-lg text-xs shrink-0 self-start sm:self-center">
          <button
            type="button"
            onClick={() => setPowerMode('pct_ftp')}
            className={`px-2.5 py-1 rounded-md transition-all ${
              powerMode === 'pct_ftp' ? 'segmented-btn-active' : 'text-[#5E626B] hover:text-[#111214] font-medium'
            }`}
          >
            %FTP 自适应
          </button>
          <button
            type="button"
            onClick={() => setPowerMode('watts')}
            className={`px-2.5 py-1 rounded-md transition-all num-tabular ${
              powerMode === 'watts' ? 'segmented-btn-active' : 'text-[#5E626B] hover:text-[#111214] font-medium'
            }`}
          >
            绝对瓦数 ({ftp}W)
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-[#5E626B]">
        <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={foldRepeats}
            onChange={(e) => setFoldRepeats(e.target.checked)}
            className="w-3.5 h-3.5 rounded accent-[#D94E1F]"
          />
          <span>折叠重复组（防超 50 步上限）</span>
        </label>
        <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={splitRamps}
            onChange={(e) => setSplitRamps(e.target.checked)}
            className="w-3.5 h-3.5 rounded accent-[#D94E1F]"
          />
          <span>斜坡阶梯化（户外兼容）</span>
        </label>
        <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={asciiNameOnly}
            onChange={(e) => setAsciiNameOnly(e.target.checked)}
            className="w-3.5 h-3.5 rounded accent-[#D94E1F]"
          />
          <span>纯英文名（老固件防乱码）</span>
        </label>
      </div>

      {inspection && (
        <div className="px-3 py-2 rounded-lg bg-[#FAF9F6] border border-[#E5E4DF] text-[11px] text-[#5E626B] num-tabular flex items-center justify-between gap-2 flex-wrap">
          <span>
            {inspection.rawStepCount} 段 → <strong className="text-[#111214]">{inspection.encodedStepCount} 步</strong>
            {inspection.repeatGroupCount > 0 ? `（含 ${inspection.repeatGroupCount} 个循环组）` : ''}
            {inspection.hasCadence ? ' · 含踏频目标' : ''}
          </span>
          <span className="text-[#111214] font-medium">主段：{inspection.sampleLabel}</span>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 pt-0.5">
        {supportsShare ? (
          <>
            <button
              type="button"
              disabled={loadingDetail}
              onClick={() => handleFitAction(true)}
              className="btn-primary flex-1 sm:flex-none px-4 py-2 rounded-xl text-xs font-semibold disabled:opacity-50"
            >
              分享 / 发送 .FIT
            </button>
            <button
              type="button"
              disabled={loadingDetail}
              onClick={() => handleFitAction(false)}
              className="btn-surface px-3 py-2 rounded-xl text-xs font-semibold disabled:opacity-50"
            >
              直接下载 .FIT
            </button>
          </>
        ) : (
          <button
            type="button"
            disabled={loadingDetail}
            onClick={() => handleFitAction(false)}
            className="btn-primary flex-1 sm:flex-none px-4 py-2 rounded-xl text-xs font-semibold disabled:opacity-50"
          >
            下载 .FIT 课表
          </button>
        )}
        <button
          type="button"
          disabled={loadingDetail}
          onClick={() => handleAltFormat('zwo')}
          className="btn-surface px-3 py-2 rounded-xl text-xs font-medium disabled:opacity-50"
        >
          .ZWO
        </button>
        <button
          type="button"
          disabled={loadingDetail}
          onClick={() => handleAltFormat('mrc')}
          className="px-3 py-2 rounded-xl bg-[#FAF9F6] hover:bg-[#F1F0EB] border border-[#E5E4DF] text-xs text-[#111214] font-medium disabled:opacity-50"
        >
          .MRC
        </button>
        <button
          type="button"
          disabled={loadingDetail}
          onClick={() => handleAltFormat('erg')}
          className="px-3 py-2 rounded-xl bg-[#FAF9F6] hover:bg-[#F1F0EB] border border-[#E5E4DF] text-xs text-[#111214] font-medium disabled:opacity-50"
        >
          .ERG
        </button>
      </div>
    </div>
  );

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as any)}
      aria-labelledby="sync-sheet-title"
      className="m-auto w-[min(680px,calc(100vw-16px))] max-h-[90dvh] p-0 bg-transparent border-0 overflow-visible"
    >
      <div className="bg-white border border-[#E5E4DF] rounded-2xl shadow-2xl overflow-hidden max-h-[90dvh] flex flex-col">
        {/* Header */}
        <div className="px-4 sm:px-5 pt-4 pb-3 border-b border-[#E5E4DF] flex items-start justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 id="sync-sheet-title" className="font-editorial text-base sm:text-lg font-bold text-[#111214] truncate">
                {targetWorkout.name}
              </h2>
              <span className="px-2 py-0.5 rounded-md bg-[#FAF9F6] border border-[#E5E4DF] text-[11px] text-[#5E626B] num-tabular">
                {syncDate}
              </span>
            </div>
            <div className="text-xs text-[#5E626B] mt-0.5 num-tabular">
              {formatDuration(targetWorkout.duration_seconds)} · NP {Math.round(targetWorkout.normalized_power_pct * 100)}% (
              {Math.round(targetWorkout.normalized_power_pct * ftp)}W)
            </div>
          </div>
          <button
            type="button"
            onClick={() => dialogRef.current?.close()}
            aria-label="关闭同步窗口"
            className="w-8 h-8 rounded-lg hover:bg-[#F6F6F3] text-[#8C9099] hover:text-[#111214] flex items-center justify-center shrink-0"
          >
            ✕
          </button>
        </div>

        {/* Accessible 2-Tab Bar */}
        <div
          role="tablist"
          aria-label="同步方式切换"
          className="px-4 sm:px-5 pt-2.5 bg-[#FAF9F6] border-b border-[#E5E4DF] flex items-center gap-5 text-xs shrink-0"
        >
          <button
            type="button"
            role="tab"
            id="sync-tab-export"
            aria-selected={activeTab === 'export'}
            onClick={() => setActiveTab('export')}
            className={`pb-2.5 font-semibold border-b-2 transition-colors ${
              activeTab === 'export'
                ? 'border-[#D94E1F] text-[#111214]'
                : 'border-transparent text-[#5E626B] hover:text-[#111214]'
            }`}
          >
            同步 / 导出到码表
          </button>
          <button
            type="button"
            role="tab"
            id="sync-tab-cheat"
            aria-selected={activeTab === 'cheat'}
            onClick={() => setActiveTab('cheat')}
            className={`pb-2.5 font-semibold border-b-2 transition-colors ${
              activeTab === 'cheat'
                ? 'border-[#D94E1F] text-[#111214]'
                : 'border-transparent text-[#5E626B] hover:text-[#111214]'
            }`}
          >
            码表速记卡（告别手记）
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-3.5">
          {loadingDetail ? (
            <div className="py-12 text-center text-xs text-[#8C9099]">正在加载完整分段结构…</div>
          ) : activeTab === 'export' ? (
            <>
              {icuConnected ? (
                <>
                  {icuSection}
                  {fitSection}
                </>
              ) : (
                <>
                  {fitSection}
                  {icuSection}
                </>
              )}

              {/* Honest Brand-Specific Delivery Guide */}
              <div className="p-3.5 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#111214]">
                    投递方式 · <span className="text-[#5E626B] font-medium">{brandSpec.name}</span>
                  </span>
                  <span className="text-[11px] font-medium text-[#D94E1F]">{brandSpec.shortBadge}</span>
                </div>
                <div className="flex items-center gap-2 overflow-x-auto no-scrollbar sm:flex-wrap py-1.5 -my-1 px-1 -mx-1">
                  {DEVICE_ECOSYSTEMS.map((b) => {
                    const isSelected = selectedBrand === b.id;
                    return (
                      <button
                        key={b.id}
                        type="button"
                        title={b.name}
                        aria-label={b.name}
                        aria-pressed={isSelected}
                        onClick={() => handleSelectBrand(b.id)}
                        className={`w-10 h-10 rounded-xl inline-flex items-center justify-center shrink-0 transition-all duration-150 ${
                          isSelected
                            ? 'bg-white border border-[#D94E1F] ring-2 ring-[#D94E1F]/16 shadow-[0_2px_8px_rgba(217,78,31,0.14)] -translate-y-0.5'
                            : 'bg-white/80 border border-[#E5E4DF] hover:bg-white hover:border-[#C8C5BC] hover:-translate-y-0.5 hover:shadow-xs active:scale-95'
                        }`}
                      >
                        <DeviceBrandIcon src={b.iconSrc} alt={b.name} regionBadge={b.regionBadge} size="md" />
                      </button>
                    );
                  })}
                </div>
                <p className="text-xs text-[#5E626B] leading-relaxed">{brandSpec.outboundGuide}</p>
              </div>
            </>
          ) : cheatCard ? (
            <>
              {/* Exportable High-Contrast Cheat Card Snapshot */}
              <div
                ref={cheatCardRef}
                className="rounded-2xl border border-[#E5E4DF] bg-white p-4 space-y-3"
              >
                <div className="p-3.5 rounded-xl bg-gradient-to-br from-[#FAF9F6] to-[#FFF6F2] border border-[#EED7CE] space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-[11px] text-[#5E626B] num-tabular">
                    <span className="font-bold text-[#111214] truncate">{cheatCard.title}</span>
                    <span className="shrink-0">
                      FTP {cheatCard.ftp}W · {formatDuration(cheatCard.durationSec)} · ~{cheatCard.estimatedTss} TSS
                    </span>
                  </div>
                  <div className="text-xs sm:text-sm font-bold text-[#BF3E13] num-tabular leading-relaxed">
                    {cheatCard.oneLiner}
                  </div>
                </div>

                <WorkoutBarChart workout={targetWorkout} compact ftp={ftp} />

                <div className="space-y-2">
                  {cheatCard.segments.map((seg, idx) =>
                    seg.kind === 'single' ? (
                      <div
                        key={idx}
                        className="px-3 py-2 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] flex items-center justify-between gap-2"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span
                            className="w-1.5 h-6 rounded-full shrink-0"
                            style={{ backgroundColor: ZONE_COLORS[seg.row.zone] }}
                          />
                          <div className="min-w-0">
                            <div className="text-xs sm:text-sm font-bold text-[#111214] num-tabular truncate">
                              {formatDuration(seg.row.durationSec)} · {seg.row.label}
                            </div>
                            {seg.row.cadenceLabel && (
                              <div className="text-[11px] text-[#5E626B] num-tabular">{seg.row.cadenceLabel}</div>
                            )}
                          </div>
                        </div>
                        <div className="text-right num-tabular shrink-0">
                          <div className="text-xs sm:text-sm font-bold text-[#111214]">
                            {seg.row.isFreeRide
                              ? '自由骑'
                              : seg.row.isRamp
                                ? `${seg.row.wattsLow}→${seg.row.wattsHigh}W`
                                : `${seg.row.wattsLow}–${seg.row.wattsHigh}W`}
                          </div>
                          {!seg.row.isFreeRide && (
                            <div className="text-[11px] text-[#5E626B]">
                              {seg.row.isRamp ? `${seg.row.pctLow}→${seg.row.pctHigh}%` : `${seg.row.pctLow}% FTP`}
                            </div>
                          )}
                        </div>
                      </div>
                    ) : (
                      <div
                        key={idx}
                        className="rounded-xl border border-[#D94E1F]/35 bg-[#FFF9F7] overflow-hidden"
                      >
                        <div className="px-3 py-1.5 bg-[#FFF3EE] border-b border-[#F5C2B3] flex items-center justify-between text-xs">
                          <span className="font-bold text-[#D94E1F]">循环 × {seg.repeat} 组</span>
                          <span className="text-[#5E626B] num-tabular">共 {formatDuration(seg.totalDurationSec)}</span>
                        </div>
                        <div className="divide-y divide-[#F5C2B3]/40">
                          {seg.rows.map((r, ri) => (
                            <div key={ri} className="px-3 py-2 flex items-center justify-between gap-2">
                              <div className="flex items-center gap-2.5 min-w-0">
                                <span
                                  className="w-1.5 h-6 rounded-full shrink-0"
                                  style={{ backgroundColor: ZONE_COLORS[r.zone] }}
                                />
                                <div className="min-w-0">
                                  <div className="text-xs sm:text-sm font-bold text-[#111214] num-tabular truncate">
                                    {formatDuration(r.durationSec)} · {r.label}
                                  </div>
                                  {r.cadenceLabel && (
                                    <div className="text-[11px] text-[#5E626B] num-tabular">{r.cadenceLabel}</div>
                                  )}
                                </div>
                              </div>
                              <div className="text-right num-tabular shrink-0">
                                <div className="text-xs sm:text-sm font-bold text-[#111214]">
                                  {r.isFreeRide
                                    ? '自由骑'
                                    : r.isRamp
                                      ? `${r.wattsLow}→${r.wattsHigh}W`
                                      : `${r.wattsLow}–${r.wattsHigh}W`}
                                </div>
                                {!r.isFreeRide && (
                                  <div className="text-[11px] text-[#5E626B]">
                                    {r.isRamp ? `${r.pctLow}→${r.pctHigh}%` : `${r.pctLow}% FTP`}
                                  </div>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )
                  )}
                </div>

                <div className="pt-1 flex items-center justify-between text-[10px] text-[#8C9099]">
                  <span>CyclingHub · 个人骑行功率实验室</span>
                  <span className="num-tabular">hub.cycline.top</span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleCopyCheatText}
                  className="flex-1 py-2.5 px-4 rounded-xl bg-[#D94E1F] hover:bg-[#BF4117] text-white text-xs font-semibold transition-colors"
                >
                  一键复制纯文本（照录进码表 App）
                </button>
                <button
                  type="button"
                  disabled={exportingPng}
                  onClick={handleExportCheatPng}
                  className="py-2.5 px-4 rounded-xl bg-[#FAF9F6] hover:bg-[#F1F0EB] border border-[#D0CEC7] text-[#111214] text-xs font-semibold disabled:opacity-50"
                >
                  {exportingPng ? '生成图卡…' : '保存速记图卡 PNG'}
                </button>
              </div>
            </>
          ) : null}

          {notice && (
            <div
              className={`p-3 rounded-xl text-xs border space-y-0.5 ${
                notice.tone === 'ok'
                  ? 'bg-[#ECFDF3] border-[#ABEFC6] text-[#067647]'
                  : 'bg-[#FEF2F0] border-[#F5C2B3] text-[#B42318]'
              }`}
            >
              <div className="font-semibold">{notice.text}</div>
              {notice.sub && <div className="text-[11px] opacity-85">{notice.sub}</div>}
            </div>
          )}
        </div>
      </div>
    </dialog>
  );
}
