import { type RefObject, useState } from 'react';
import {
  DEVICE_ECOSYSTEMS,
  readPreferredEcosystem,
  savePreferredEcosystem,
  type EcosystemId,
} from '../services/deviceEcosystems';

export type { EcosystemId };

export interface BatchFitItemOutcome {
  name: string;
  status: 'added' | 'updated' | 'duplicate' | 'error';
  detail: string;
}

export interface BatchFitProgress {
  running: boolean;
  total: number;
  done: number;
  added: number;
  updated: number;
  duplicates: number;
  errors: number;
  zipExtractedInfo?: string;
  items: BatchFitItemOutcome[];
}

export function DeviceBrandIcon({
  src,
  alt,
  regionBadge,
  size = 'md',
}: {
  src: string;
  alt: string;
  regionBadge?: string;
  size?: 'sm' | 'md' | 'lg';
}) {
  const dim =
    size === 'sm'
      ? 'w-6 h-6 rounded-[6px]'
      : size === 'lg'
        ? 'w-8 h-8 rounded-[8px]'
        : 'w-7 h-7 rounded-[7px]';
  return (
    <span className="relative inline-flex items-center justify-center shrink-0">
      <img
        src={src}
        alt={alt}
        loading="lazy"
        decoding="async"
        className={`${dim} object-cover ring-1 ring-black/10 shadow-[0_1px_3px_rgba(17,18,20,0.10)]`}
      />
      {regionBadge && (
        <span className="absolute -bottom-1 -right-1.5 px-1 py-[0.5px] rounded-[4px] bg-white border border-[#D6D4CC] text-[8px] font-bold leading-tight text-[#111214] shadow-2xs whitespace-nowrap">
          {regionBadge}
        </span>
      )}
    </span>
  );
}

interface EcosystemPlatformsGridProps {
  uploadingFit: boolean;
  batchProgress?: BatchFitProgress | null;
  onUploadFiles: (files: FileList | File[]) => void;
  onGoLibrary?: () => void;
  fileInputRef?: RefObject<HTMLInputElement | null>;
}

export function EcosystemPlatformsGrid({
  uploadingFit,
  batchProgress,
  onUploadFiles,
  onGoLibrary,
  fileInputRef,
}: EcosystemPlatformsGridProps) {
  const [selectedId, setSelectedId] = useState<EcosystemId | null>(() => readPreferredEcosystem());
  const [dragging, setDragging] = useState(false);
  const [showBatchDetails, setShowBatchDetails] = useState(false);

  const selected = DEVICE_ECOSYSTEMS.find((e) => e.id === selectedId) || null;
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
      className={`bg-white border rounded-2xl p-4 sm:p-5 transition-colors space-y-3.5 ${
        dragging ? 'border-[#D94E1F] bg-[#FFF9F7]' : 'border-[#E5E4DF]'
      }`}
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <h3 className="text-sm sm:text-base font-bold text-[#111214] tracking-tight">
              .FIT / .ZIP 批量原文件直传
            </h3>
            <span className="px-2 py-0.5 rounded-md bg-[#F6F6F3] border border-[#E5E4DF] text-[10px] text-[#5E626B] num-tabular">
              1Hz 功率流 · UTC+8 校准 · 自动去重
            </span>
          </div>
          <p className="text-xs text-[#8C9099] mt-0.5">
            支持多选 .fit 或拖入整个 .zip 历史压缩包一次性补全（点选下方 9 大品牌查看同步路径）
          </p>
        </div>

        <label className="btn-primary inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer shrink-0">
          <svg viewBox="0 0 16 16" className="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
            <path d="M8 10.5V3m0 0L5.2 5.8M8 3l2.8 2.8M2.5 10.5v1.8A1.2 1.2 0 0 0 3.7 13.5h8.6a1.2 1.2 0 0 0 1.2-1.2v-1.8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          {uploadingFit
            ? batchProgress && batchProgress.total > 1
              ? `批量解析中 (${batchProgress.done}/${batchProgress.total})…`
              : '正在解析功率流…'
            : '多选 .FIT / 导入 .ZIP'}
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".fit,.FIT,.zip,.ZIP"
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

      {/* Live Batch Import Progress & Deduplication Summary */}
      {batchProgress && batchProgress.total > 0 && (
        <div className="p-3.5 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] space-y-2.5 text-xs">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  batchProgress.running ? 'bg-[#D94E1F] animate-pulse' : 'bg-[#16A34A]'
                }`}
              />
              <span className="font-semibold text-[#111214]">
                {batchProgress.running
                  ? `正在并发解析历史记录（${batchProgress.done} / ${batchProgress.total}）…`
                  : `批量导入完成（共处理 ${batchProgress.total} 个 .FIT）`}
              </span>
            </div>
            <span className="text-[11px] text-[#5E626B] num-tabular">
              新增 <strong className="text-[#067647]">{batchProgress.added}</strong>
              {batchProgress.updated > 0 ? (
                <>
                  {' '}· 更新 <strong className="text-[#111214]">{batchProgress.updated}</strong>
                </>
              ) : null}
              {' '}· 去重跳过 <strong className="text-[#111214]">{batchProgress.duplicates}</strong>
              {batchProgress.errors > 0 ? (
                <>
                  {' '}· 跳过/失败 <strong className="text-[#D94E1F]">{batchProgress.errors}</strong>
                </>
              ) : null}
            </span>
          </div>

          <div className="h-1.5 rounded-full bg-[#E5E4DF] overflow-hidden">
            <div
              className={`h-full transition-all duration-200 ${
                batchProgress.running ? 'bg-[#D94E1F]' : 'bg-[#16A34A]'
              }`}
              style={{ width: `${Math.max(4, pct)}%` }}
            />
          </div>

          {batchProgress.zipExtractedInfo && (
            <div className="text-[11px] text-[#5E626B]">{batchProgress.zipExtractedInfo}</div>
          )}

          {batchProgress.items.length > 0 && (
            <div>
              <button
                type="button"
                onClick={() => setShowBatchDetails((v) => !v)}
                className="text-[11px] font-medium text-[#5E626B] hover:text-[#111214] underline underline-offset-2"
              >
                {showBatchDetails ? '收起文件明细' : `查看 ${batchProgress.items.length} 条文件处理明细`}
              </button>
              {showBatchDetails && (
                <div className="mt-2 max-h-44 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                  {batchProgress.items.map((it, idx) => (
                    <div
                      key={`${it.name}_${idx}`}
                      className="px-2.5 py-1.5 rounded-lg bg-white border border-[#E5E4DF] flex items-center justify-between gap-2 text-[11px]"
                    >
                      <span className="truncate text-[#111214]">{it.name}</span>
                      <span
                        className={`px-1.5 py-0.5 rounded shrink-0 font-medium ${
                          it.status === 'added' || it.status === 'updated'
                            ? 'bg-[#ECFDF3] text-[#067647]'
                            : it.status === 'duplicate'
                              ? 'bg-[#F1F0EB] text-[#5E626B]'
                              : 'bg-[#FEF2F0] text-[#B42318]'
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

      {/* 9 Authentic Brand Icon Tiles (Strava-style minimal icon dock) */}
      <div className="flex items-center gap-2.5 overflow-x-auto no-scrollbar sm:flex-wrap py-1.5 -my-1 px-1 -mx-1">
        {DEVICE_ECOSYSTEMS.map((item) => {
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
                setSelectedId(next);
                if (next) savePreferredEcosystem(next);
              }}
              className={`group relative w-11 h-11 rounded-2xl inline-flex items-center justify-center shrink-0 transition-all duration-150 ${
                isSelected
                  ? 'bg-white border border-[#D94E1F] ring-2 ring-[#D94E1F]/16 shadow-[0_3px_10px_rgba(217,78,31,0.14)] -translate-y-0.5'
                  : 'bg-[#FAF9F6] border border-[#E5E4DF] hover:bg-white hover:border-[#C8C5BC] hover:-translate-y-0.5 hover:shadow-[0_2px_6px_rgba(17,18,20,0.07)] active:scale-95'
              }`}
            >
              <DeviceBrandIcon src={item.iconSrc} alt={item.name} regionBadge={item.regionBadge} size="lg" />
            </button>
          );
        })}
      </div>

      {selected && (
        <div className="p-3.5 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
          <div className="space-y-1">
            <div className="font-semibold text-[#111214]">① 历史骑行导入（{selected.name}）</div>
            <p className="text-[#5E626B] leading-relaxed">{selected.inboundGuide}</p>
          </div>
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-[#111214]">② 结构化课表下发</span>
              <span className="text-[11px] font-medium text-[#D94E1F]">{selected.shortBadge}</span>
            </div>
            <p className="text-[#5E626B] leading-relaxed">{selected.outboundGuide}</p>
            {selected.supportsZwo && onGoLibrary && (
              <button
                type="button"
                onClick={onGoLibrary}
                className="btn-surface px-2.5 py-1 rounded-lg text-[11px] font-medium"
              >
                前往课表库导出 .ZWO / .FIT →
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
