import { type RefObject, useState } from 'react';

export type EcosystemId =
  | 'garmin_global'
  | 'garmin_cn'
  | 'coros'
  | 'zwift'
  | 'wahoo'
  | 'magene'
  | 'igpsport'
  | 'xingzhe';

interface EcosystemSpec {
  id: EcosystemId;
  name: string;
  accentBg: string;
  accentColor: string;
  supportsZwo?: boolean;
  fitGuide: string;
}

const ECOSYSTEMS: EcosystemSpec[] = [
  {
    id: 'garmin_global',
    name: 'Garmin 国际',
    accentBg: 'bg-[#007CC3]/10',
    accentColor: '#007CC3',
    fitGuide: 'connect.garmin.com 活动页 → 齿轮 → 导出原始文件 (.fit) 上传；课表导出 .fit 放入 Garmin/NewFiles。',
  },
  {
    id: 'garmin_cn',
    name: 'Garmin 国行',
    accentBg: 'bg-[#111214]/8',
    accentColor: '#111214',
    fitGuide: 'connect.garmin.cn 活动详情 → 导出原始文件 (.fit) 直接上传，无损解析 1Hz 功率流。',
  },
  {
    id: 'coros',
    name: 'COROS 高驰',
    accentBg: 'bg-[#D94E1F]/10',
    accentColor: '#D94E1F',
    fitGuide: '高驰 App 或 Training Hub 导出 .fit 原文件上传；也可绑定至 Intervals.icu 自动同步。',
  },
  {
    id: 'zwift',
    name: 'Zwift',
    accentBg: 'bg-[#FC6719]/10',
    accentColor: '#FC6719',
    supportsZwo: true,
    fitGuide: '上传文档目录 Zwift/Activities 下的 .fit 分析；课表库支持导出 .zwo 放入 Workouts 文件夹。',
  },
  {
    id: 'wahoo',
    name: 'Wahoo',
    accentBg: 'bg-[#0090DA]/10',
    accentColor: '#0090DA',
    fitGuide: 'Wahoo ELEMNT App 分享导出 .fit 原文件上传，或通过 Intervals.icu 自动同步。',
  },
  {
    id: 'magene',
    name: '迈金 / 顽鹿',
    accentBg: 'bg-[#111214]/8',
    accentColor: '#111214',
    supportsZwo: true,
    fitGuide: '顽鹿运动 / 顽鹿竞技导出 .fit 上传解析；课表库导出的 .zwo 可直接导入顽鹿骑行台。',
  },
  {
    id: 'igpsport',
    name: 'iGPSPORT',
    accentBg: 'bg-[#DC2626]/10',
    accentColor: '#DC2626',
    fitGuide: 'iGPSPORT App 活动详情导出 .fit 上传；课表库支持导出 .fit 同步至码表。',
  },
  {
    id: 'xingzhe',
    name: '行者 / 黑鸟',
    accentBg: 'bg-[#15803D]/10',
    accentColor: '#15803D',
    fitGuide: 'App 骑行详情页导出 .fit 原文件上传，自动解析连续窗峰值功率与室外做功块。',
  },
];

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
  onUploadFit: (file: File | undefined) => void;
  onGoLibrary?: () => void;
  fileInputRef?: RefObject<HTMLInputElement | null>;
}

export function EcosystemPlatformsGrid({
  uploadingFit,
  onUploadFit,
  onGoLibrary,
  fileInputRef,
}: EcosystemPlatformsGridProps) {
  const [selectedId, setSelectedId] = useState<EcosystemId | null>(null);
  const [dragging, setDragging] = useState(false);

  const selected = ECOSYSTEMS.find((e) => e.id === selectedId) || null;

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
        const file = e.dataTransfer.files?.[0];
        if (file) onUploadFit(file);
      }}
      className={`bg-white border rounded-2xl p-4 sm:p-5 transition-colors space-y-3.5 ${
        dragging ? 'border-[#D94E1F] bg-[#FFF9F7]' : 'border-[#E5E4DF]'
      }`}
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="text-sm sm:text-base font-bold text-[#111214] tracking-tight">.FIT 原文件直传</h3>
            <span className="px-2 py-0.5 rounded-md bg-[#F6F6F3] border border-[#E5E4DF] text-[10px] text-[#5E626B] num-tabular">
              1Hz 功率流解析
            </span>
          </div>
          <p className="text-xs text-[#8C9099] mt-0.5">
            支持任意码表与骑行台导出的 .fit 文件（点选下方品牌查看导出位置）
          </p>
        </div>

        <label className="px-4 py-2.5 rounded-xl bg-[#111214] hover:bg-[#2A2C30] text-white text-xs font-medium cursor-pointer shrink-0 text-center">
          {uploadingFit ? '正在解析功率流…' : '导入 .FIT 文件'}
          <input
            ref={fileInputRef}
            type="file"
            accept=".fit,.FIT"
            className="hidden"
            disabled={uploadingFit}
            onChange={(e) => {
              onUploadFit(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </label>
      </div>

      {/* Tactile Brand Chips — No misleading "未连接" badges */}
      <div className="flex items-center gap-2 overflow-x-auto no-scrollbar sm:flex-wrap pb-0.5">
        {ECOSYSTEMS.map((item) => {
          const isSelected = selectedId === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setSelectedId(isSelected ? null : item.id)}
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
        <div className="p-3.5 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs">
          <div className="text-[#5E626B] leading-relaxed">
            <strong className="text-[#111214] mr-1.5">{selected.name}：</strong>
            {selected.fitGuide}
          </div>
          {selected.supportsZwo && onGoLibrary && (
            <button
              type="button"
              onClick={onGoLibrary}
              className="px-3 py-1.5 rounded-lg bg-white hover:bg-[#F1F0EB] border border-[#E5E4DF] text-[#111214] text-xs font-medium shrink-0 self-start sm:self-center"
            >
              课表库导出 .ZWO →
            </button>
          )}
        </div>
      )}
    </section>
  );
}
