import { type RefObject, useMemo, useState } from 'react';
import { useI18n } from '../i18n';
import { analytics } from '../services/analytics';
import {
  DEVICE_ECOSYSTEMS,
  getLocalizedEcosystem,
  readPreferredEcosystem,
  savePreferredEcosystem,
  type EcosystemId,
} from '../services/deviceEcosystems';
import { supportsDirectoryPicker } from '../utils/zipExtract';

export type { EcosystemId };

export interface BatchFitItemOutcome {
  name: string;
  status: 'added' | 'updated' | 'duplicate' | 'skipped' | 'error';
  detail: string;
}

export interface BatchFitProgress {
  running: boolean;
  total: number;
  done: number;
  added: number;
  updated: number;
  duplicates: number;
  skipped: number;
  noPowerCount: number;
  errors: number;
  zipExtractedInfo?: string;
  items: BatchFitItemOutcome[];
}

interface EcosystemPlatformsGridProps {
  uploadingFit: boolean;
  batchProgress?: BatchFitProgress | null;
  onUploadFiles: (files: FileList | File[]) => void;
  onUploadZwiftFolder?: (files: FileList | File[]) => void;
  onGoLibrary?: () => void;
  onOpenStravaZipGuide?: () => void;
  icuConnected?: boolean;
  icuZwiftDirectSync?: boolean | null;
  hasZwiftDirectRides?: boolean;
  zwiftOrVirtualCount?: number;
  syncingIcu?: boolean;
  onSyncIcu?: () => void;
  fileInputRef?: RefObject<HTMLInputElement | null>;
}

export function EcosystemPlatformsGrid({
  uploadingFit,
  batchProgress,
  onUploadFiles,
  onUploadZwiftFolder,
  onGoLibrary,
  onOpenStravaZipGuide,
  icuConnected = false,
  icuZwiftDirectSync = null,
  hasZwiftDirectRides = false,
  zwiftOrVirtualCount = 0,
  syncingIcu = false,
  onSyncIcu,
  fileInputRef,
}: EcosystemPlatformsGridProps) {
  const { locale, isEn, pick } = useI18n();
  const [selectedId, setSelectedId] = useState<EcosystemId | null>(() => readPreferredEcosystem());
  const [dragging, setDragging] = useState(false);
  const [showBatchDetails, setShowBatchDetails] = useState(false);
  const canPickFolder = useMemo(() => supportsDirectoryPicker(), []);

  const selectedRaw = DEVICE_ECOSYSTEMS.find((e) => e.id === selectedId) || null;
  const selected = selectedRaw ? getLocalizedEcosystem(selectedRaw, locale) : null;
  const zwiftBoundOnIcu = icuZwiftDirectSync === true || hasZwiftDirectRides;
  const pct =
    batchProgress && batchProgress.total > 0
      ? Math.min(100, Math.round((batchProgress.done / batchProgress.total) * 100))
      : 0;

  return (
    <section
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
          onUploadFiles(e.dataTransfer.files);
        }
      }}
      className={`rounded-[20px] p-5 sm:p-8 transition-colors ${
        dragging ? 'bg-[#FFF9F6] ring-1 ring-[#D94E1F]/40' : 'bg-white'
      }`}
    >
      {/* Header Row — clean title, quiet subtitle, single flat matte CTA */}
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
        <div>
          <h3 className="text-[15px] sm:text-base font-semibold text-[#18181B] tracking-tight">
            {pick('.FIT / .ZIP 批量原文件直传', 'Batch .FIT / .ZIP File Upload')}
          </h3>
          {canPickFolder && onUploadZwiftFolder && (
            <div className="hidden sm:flex items-center gap-1.5 mt-1.5 text-[11px] text-[#8A8A93]">
              <span>{pick('Zwift 目录：', 'Zwift folder:')}</span>
              <code className="font-mono text-[#52525B] bg-[#F7F7F5] px-1.5 py-0.5 rounded">
                {pick('文稿/Zwift/Activities', 'Documents/Zwift/Activities')}
              </code>
              {!isEn && (
                <code className="font-mono text-[#8A8A93]">Documents/Zwift/Activities</code>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          {onOpenStravaZipGuide && (
            <button
              type="button"
              onClick={onOpenStravaZipGuide}
              className="btn-surface h-9 px-3.5 rounded-[10px] text-xs font-medium shrink-0"
            >
              {pick('Strava 导出 .ZIP 图解', 'Strava .ZIP Guide')}
            </button>
          )}
          {canPickFolder && onUploadZwiftFolder && (
            <label
              title={pick('文稿/Zwift/Activities · Documents/Zwift/Activities', 'Documents/Zwift/Activities')}
              className={`hidden sm:inline-flex btn-surface h-9 px-3.5 rounded-[10px] text-xs font-medium shrink-0 items-center justify-center ${
                uploadingFit ? 'opacity-50 pointer-events-none' : 'cursor-pointer'
              }`}
            >
              <span>{pick('选 Zwift 目录导入', 'Import Zwift Folder')}</span>
              <input
                type="file"
                multiple
                {...({ webkitdirectory: '', directory: '' } as any)}
                className="hidden"
                disabled={uploadingFit}
                onChange={(e) => {
                  if (e.target.files && e.target.files.length > 0) {
                    onUploadZwiftFolder(e.target.files);
                  }
                  e.target.value = '';
                }}
              />
            </label>
          )}
          <label className="btn-primary h-9 px-4.5 rounded-[10px] text-[13px] font-medium cursor-pointer shrink-0 inline-flex items-center justify-center">
            {uploadingFit
              ? batchProgress && batchProgress.total > 1
                ? pick(`批量解析中 (${batchProgress.done}/${batchProgress.total})…`, `Parsing (${batchProgress.done}/${batchProgress.total})…`)
                : pick('正在解析记录…', 'Parsing rides…')
              : pick('导入 .FIT / .ZIP', 'Import .FIT / .ZIP')}
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept=".fit,.FIT,.gz,.GZ,.zip,.ZIP"
              className="hidden"
              disabled={uploadingFit}
              onChange={(e) => {
                if (e.target.files && e.target.files.length > 0) {
                  onUploadFiles(e.target.files);
                }
                e.target.value = '';
              }}
            />
          </label>
        </div>
      </div>

      {/* Live Batch Import Progress & Deduplication Summary */}
      {batchProgress && batchProgress.total > 0 && (
        <div className="mt-5 p-4 rounded-2xl bg-[#F7F7F5] space-y-2.5 text-xs">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <span
                className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                  batchProgress.running ? 'bg-[#D94E1F] animate-pulse' : 'bg-[#22C55E]'
                }`}
              />
              <span className="font-semibold text-[#18181B]">
                {batchProgress.running
                  ? pick(
                      `正在并发解析历史记录（${batchProgress.done} / ${batchProgress.total}）…`,
                      `Parsing ride files (${batchProgress.done} / ${batchProgress.total})…`
                    )
                  : pick(
                      `批量导入完成（共处理 ${batchProgress.total} 个 .FIT）`,
                      `Batch import complete (${batchProgress.total} .FIT files)`
                    )}
              </span>
            </div>
            <span className="text-[11px] text-[#71717A] num-tabular">
              {pick('新增', 'Added')} <strong className="text-[#18181B]">{batchProgress.added}</strong>
              {batchProgress.updated > 0 ? (
                <>
                  {' '}· {pick('更新', 'Updated')} <strong className="text-[#18181B]">{batchProgress.updated}</strong>
                </>
              ) : null}
              {' '}· {pick('去重跳过', 'Dupes skipped')} <strong className="text-[#18181B]">{batchProgress.duplicates}</strong>
              {batchProgress.skipped > 0 ? (
                <>
                  {' '}· {pick('过滤碎片/非骑行', 'Filtered')} <strong className="text-[#71717A]">{batchProgress.skipped}</strong>
                </>
              ) : null}
              {batchProgress.errors > 0 ? (
                <>
                  {' '}· {pick('损坏', 'Errors')} <strong className="text-[#D94E1F]">{batchProgress.errors}</strong>
                </>
              ) : null}
            </span>
          </div>

          <div className="h-1 rounded-full bg-[#E7E7E2] overflow-hidden">
            <div
              className={`h-full transition-all duration-200 ${
                batchProgress.running ? 'bg-[#D94E1F]' : 'bg-[#22C55E]'
              }`}
              style={{ width: `${Math.max(4, pct)}%` }}
            />
          </div>

          {batchProgress.zipExtractedInfo && (
            <div className="text-[11px] text-[#71717A]">{batchProgress.zipExtractedInfo}</div>
          )}

          {batchProgress.items.length > 0 && (
            <div>
              <button
                type="button"
                onClick={() => {
                  analytics.track('fit_batch_details_toggle', {
                    open: !showBatchDetails,
                    fileCount: batchProgress.items.length,
                  });
                  setShowBatchDetails((v) => !v);
                }}
                className="text-[11px] text-[#71717A] hover:text-[#18181B] underline underline-offset-2"
              >
                {showBatchDetails
                  ? pick('收起文件明细', 'Hide file details')
                  : pick(`查看 ${batchProgress.items.length} 条文件处理明细`, `Show details for ${batchProgress.items.length} files`)}
              </button>
              {showBatchDetails && (
                <div className="mt-2.5 max-h-44 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                  {batchProgress.items.map((it, idx) => (
                    <div
                      key={`${it.name}_${idx}`}
                      className="px-3 py-1.5 rounded-lg bg-white flex items-center justify-between gap-2 text-[11px]"
                    >
                      <span className="truncate text-[#18181B]">{it.name}</span>
                      <span
                        className={`shrink-0 font-medium ${
                          it.status === 'added' || it.status === 'updated'
                            ? 'text-[#15803D]'
                            : it.status === 'duplicate' || it.status === 'skipped'
                              ? 'text-[#71717A]'
                              : 'text-[#D94E1F]'
                        }`}
                      >
                        {it.detail}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Spacious Naked Brand Icon Dock — ZERO boxes around icons, generous breathing room */}
      <div className="mt-6 sm:mt-7 pb-5 sm:pb-6 border-b border-[#F2F2EE] flex items-start gap-5 sm:gap-7 overflow-x-auto no-scrollbar sm:flex-wrap pt-1">
        {DEVICE_ECOSYSTEMS.map((rawItem) => {
          const item = getLocalizedEcosystem(rawItem, locale);
          const isSelected = selectedId === item.id;
          return (
            <button
              key={item.id}
              type="button"
              title={item.name}
              aria-label={item.name}
              aria-pressed={isSelected}
              onClick={() => {
                const next = isSelected ? null : item.id;
                analytics.track('device_ecosystem_select', {
                  ecosystemId: next || 'none',
                  previousId: selectedId || 'none',
                });
                setSelectedId(next);
                if (next) savePreferredEcosystem(next);
              }}
              className="group flex flex-col items-center gap-2 shrink-0 focus:outline-none"
            >
              <img
                src={item.iconSrc}
                alt={item.name}
                width={38}
                height={38}
                decoding="sync"
                draggable={false}
                className={`w-9 h-9 sm:w-[38px] sm:h-[38px] rounded-[10px] object-cover transition-all duration-150 ${
                  isSelected
                    ? 'opacity-100 -translate-y-0.5'
                    : 'opacity-55 group-hover:opacity-90 group-hover:-translate-y-0.5'
                }`}
              />
              {item.regionBadge && (
                <span
                  className={`text-[10px] leading-none transition-colors ${
                    isSelected ? 'text-[#18181B] font-semibold' : 'text-[#A1A1AA]'
                  }`}
                >
                  {item.regionBadge}
                </span>
              )}
              <span
                aria-hidden="true"
                className={`w-3.5 h-[2px] rounded-full transition-opacity ${
                  isSelected ? 'bg-[#18181B] opacity-100' : 'opacity-0'
                }`}
              />
            </button>
          );
        })}
      </div>

      {/* Borderless 2-Column Sync Guide directly on the pure white sheet */}
      {selected && (
        <div className="pt-5 sm:pt-6 grid grid-cols-1 md:grid-cols-2 gap-6 sm:gap-12 text-[13px]">
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <h4 className="font-semibold text-[#18181B]">
                {isEn ? `Ride Import · ${selected.name}` : `历史骑行导入 · ${selected.name}`}
              </h4>
              {selected.id === 'zwift' && zwiftOrVirtualCount > 0 && (
                <span className="inline-flex items-center gap-1.5 text-[11px] text-[#71717A] num-tabular">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E]" />
                  {pick(`已导入 ${zwiftOrVirtualCount} 场虚拟/Zwift 骑行`, `${zwiftOrVirtualCount} virtual/Zwift rides imported`)}
                </span>
              )}
            </div>

            {selected.id === 'zwift' && (
              <div
                className={`rounded-2xl px-4 py-3.5 space-y-2.5 text-xs ${
                  zwiftBoundOnIcu
                    ? 'bg-[#F0FDF4] ring-1 ring-[#BBF7D0]'
                    : 'bg-[#FFF8F5] ring-1 ring-[#F3DFD6]'
                }`}
              >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2">
                    <span
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                        zwiftBoundOnIcu ? 'bg-[#22C55E]' : 'bg-[#D94E1F]'
                      }`}
                    />
                    <span className="font-semibold text-[#18181B]">
                      {zwiftBoundOnIcu
                        ? pick('已在 Intervals.icu 绑定 Zwift 自动同步', 'Zwift Auto-Sync Bound on Intervals.icu')
                        : pick('推荐绑定 · 在 Intervals.icu 授权 Zwift 自动同步', 'Recommended · Link Zwift on Intervals.icu')}
                    </span>
                  </div>
                  <span
                    className={`text-[10.5px] font-medium px-2 py-0.5 rounded-full ${
                      zwiftBoundOnIcu
                        ? 'bg-white/80 text-[#15803D]'
                        : 'bg-[#D94E1F]/10 text-[#D94E1F]'
                    }`}
                  >
                    {zwiftBoundOnIcu
                      ? pick('直连已开启', 'Direct Sync On')
                      : pick('今后骑完自动同步', 'Auto-Sync Future Rides')}
                  </span>
                </div>
                <p className="text-[#52525B] leading-relaxed">
                  {zwiftBoundOnIcu ? (
                    pick(
                      '今后在 Zwift 骑完会自动经由 Intervals.icu 同步，无需手动上传；历史数据如缺漏，可用下方 ① 本地文件夹或 ② Strava .ZIP 一次补齐。',
                      'New Zwift rides sync automatically through Intervals.icu with zero manual steps. To backfill older history, use method ① (local folder) or ② (Strava .ZIP) below.'
                    )
                  ) : isEn ? (
                    <>
                      Open <strong className="text-[#18181B]">Intervals.icu → Settings → Zwift</strong>, click{' '}
                      <strong className="text-[#18181B]">Connect</strong>, and enable{' '}
                      <strong className="text-[#18181B]">Download activities</strong> &amp;{' '}
                      <strong className="text-[#18181B]">Upload planned workouts</strong> so all future rides &amp; workouts sync automatically.{' '}
                      <span className="text-[#71717A]">
                        (Note: clicking "Download Old Data" for Zwift on ICU often errors — import past rides via ① or ② below.)
                      </span>
                    </>
                  ) : (
                    <>
                      打开 <strong className="text-[#18181B]">Intervals.icu → Settings → Zwift</strong> 点{' '}
                      <strong className="text-[#18181B]">Connect</strong> 授权，勾选{' '}
                      <strong className="text-[#18181B]">Download activities</strong> 与{' '}
                      <strong className="text-[#18181B]">Upload planned workouts</strong>，今后骑完自动同步、课表自动进 Zwift。{' '}
                      <span className="text-[#71717A]">
                        （注：ICU 点 Zwift 下载历史常报错，历史请走下方 ① 或 ②）
                      </span>
                    </>
                  )}
                </p>
                {zwiftBoundOnIcu && canPickFolder && onUploadZwiftFolder && (
                  <div className="flex items-center gap-2 flex-wrap pt-0.5">
                    <label
                      className={`hidden sm:inline-flex btn-primary h-8 px-3.5 rounded-[9px] text-xs font-medium items-center justify-center ${
                        uploadingFit ? 'opacity-50 pointer-events-none' : 'cursor-pointer'
                      }`}
                    >
                      <span>{pick('选 Zwift 目录导入', 'Import Zwift Folder')}</span>
                      <input
                        type="file"
                        multiple
                        {...({ webkitdirectory: '', directory: '' } as any)}
                        className="hidden"
                        disabled={uploadingFit}
                        onChange={(e) => {
                          if (e.target.files && e.target.files.length > 0) {
                            onUploadZwiftFolder(e.target.files);
                          }
                          e.target.value = '';
                        }}
                      />
                    </label>
                  </div>
                )}
                {!zwiftBoundOnIcu && (
                  <div className="flex items-center gap-2 flex-wrap pt-0.5">
                    <a
                      href="https://intervals.icu/settings"
                      target="_blank"
                      rel="noreferrer"
                      onClick={() => analytics.track('icu_zwift_guide_click', { action: 'zwift_dock_bind_cta' })}
                      className="btn-primary h-8 px-3.5 rounded-[9px] text-xs font-medium inline-flex items-center gap-1"
                    >
                      {pick('前往 Intervals.icu 绑定 Zwift ↗', 'Bind Zwift on Intervals.icu ↗')}
                    </a>
                    {icuConnected && onSyncIcu && (
                      <button
                        type="button"
                        disabled={syncingIcu}
                        onClick={() => {
                          analytics.track('icu_zwift_guide_click', { action: 'zwift_dock_resync_icu' });
                          onSyncIcu();
                        }}
                        className="btn-surface bg-white h-8 px-3 rounded-[9px] text-xs font-medium disabled:opacity-50"
                      >
                        {syncingIcu ? pick('同步中…', 'Syncing…') : pick('已绑定，立即同步', 'Bound, Sync Now')}
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            <p className="text-[#71717A] leading-[1.7]">{selected.inboundGuide}</p>
            {selected.id === 'zwift' && onOpenStravaZipGuide && (
              <button
                type="button"
                onClick={onOpenStravaZipGuide}
                className="text-xs font-medium text-[#D94E1F] hover:underline"
              >
                {pick('看图学：Strava 一键导出 Zwift & 全部历史 (.ZIP) →', 'Visual Guide: Export Zwift & All History from Strava (.ZIP) →')}
              </button>
            )}
          </div>
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h4 className="font-semibold text-[#18181B]">
                {pick('结构化课表下发', 'Structured Workout Export')}
              </h4>
              <span className="text-[11px] font-medium text-[#A1A1AA]">{selected.shortBadge}</span>
            </div>
            <p className="text-[#71717A] leading-[1.7]">{selected.outboundGuide}</p>
            {selected.supportsZwo && onGoLibrary && (
              <button
                type="button"
                onClick={() => {
                  analytics.track('device_guide_go_library', { ecosystemId: selected.id });
                  onGoLibrary();
                }}
                className="pt-1 text-xs font-medium text-[#18181B] hover:text-[#D94E1F] transition-colors"
              >
                {pick('前往课表库导出 .ZWO / .FIT →', 'Open Workout Library to export .ZWO / .FIT →')}
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
