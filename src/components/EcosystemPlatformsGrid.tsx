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

function BrandIcon({ id, color }: { id: EcosystemId; color: string }) {
  switch (id) {
    case 'garmin_global':
      return (
        <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none">
          <path d="M12 4.5L20 18.5H4L12 4.5Z" fill={color} />
        </svg>
      );
    case 'garmin_cn':
      return (
        <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none">
          <path d="M12 4.5L20 18.5H4L12 4.5Z" stroke={color} strokeWidth="2.1" strokeLinejoin="round" />
          <circle cx="12" cy="14" r="2" fill="#D94E1F" />
        </svg>
      );
    case 'coros':
      return (
        <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none">
          <circle cx="12" cy="12" r="7.5" stroke={color} strokeWidth="2.1" strokeDasharray="34 14" strokeLinecap="round" />
          <path d="M8.5 14.5L11.5 9.5L14 13L16 10.5" stroke={color} strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'zwift':
      return (
        <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none">
          <path d="M6 6.5H18L9.5 17.5H18" stroke={color} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'wahoo':
      return (
        <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none">
          <path d="M4.5 7.5L8 16.5L12 9.5L16 16.5L19.5 7.5" stroke={color} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'magene':
      return (
        <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none">
          <path d="M5 17V7L12 13L19 7V17" stroke={color} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'igpsport':
      return (
        <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none">
          <circle cx="12" cy="12" r="7" stroke={color} strokeWidth="2" />
          <path d="M12 5V8M12 16V19M5 12H8M16 12H19" stroke={color} strokeWidth="1.8" strokeLinecap="round" />
          <circle cx="12" cy="12" r="2.2" fill={color} />
        </svg>
      );
    case 'bryton':
      return (
        <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none">
          <path d="M7.5 6h5.2a3.3 3.3 0 0 1 0 6.6H7.5V6Zm0 6.6h6a3.4 3.4 0 0 1 0 6.8H7.5v-6.8Z" stroke={color} strokeWidth="2" strokeLinejoin="round" />
        </svg>
      );
    case 'xingzhe':
      return (
        <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none">
          <path d="M12 20C12 20 18 14.5 18 9.8C18 6.6 15.3 4 12 4C8.7 4 6 6.6 6 9.8C6 14.5 12 20 12 20Z" stroke={color} strokeWidth="2" />
          <circle cx="12" cy="9.8" r="2.2" fill={color} />
        </svg>
      );
  }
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

        <label className="px-4 py-2.5 rounded-xl bg-[#111214] hover:bg-[#2A2C30] text-white text-xs font-medium cursor-pointer shrink-0 text-center transition-colors">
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
                batchProgress.running ? 'bg-[#D94E1F]' : 'bg-[#111214]'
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

      {/* 9 Brand Chips (including Bryton) */}
      <div className="flex items-center gap-2 overflow-x-auto no-scrollbar sm:flex-wrap pb-0.5">
        {DEVICE_ECOSYSTEMS.map((item) => {
          const isSelected = selectedId === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                const next = isSelected ? null : item.id;
                setSelectedId(next);
                if (next) savePreferredEcosystem(next);
              }}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border text-xs shrink-0 transition-all ${
                isSelected
                  ? 'bg-[#111214] border-[#111214] text-white font-medium'
                  : 'bg-[#FAF9F6] border-[#E5E4DF] text-[#111214] hover:border-[#B8B6AE]'
              }`}
            >
              <span
                className={`w-5 h-5 rounded-md ${
                  isSelected ? 'bg-white/95' : item.accentBg
                } flex items-center justify-center shrink-0`}
              >
                <BrandIcon id={item.id} color={item.accentColor} />
              </span>
              <span>{item.name}</span>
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
                className="px-2.5 py-1 rounded-lg bg-white hover:bg-[#F1F0EB] border border-[#E5E4DF] text-[#111214] text-[11px] font-medium"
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
