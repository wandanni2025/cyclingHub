import { useState } from 'react';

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
  subtitle: string;
  accentBg: string;
  accentColor: string;
  directStatus: string;
  supportsZwo?: boolean;
  note: string;
  fitGuide: string;
}

const ECOSYSTEMS: EcosystemSpec[] = [
  {
    id: 'garmin_global',
    name: 'Garmin 国际',
    subtitle: '官方直连申请中 · 支持 .FIT',
    accentBg: 'bg-[#007CC3]/10',
    accentColor: '#007CC3',
    directStatus: '未连接',
    note: 'Garmin Connect 官方直连（Developer Program）接入审核中；审核通过后支持独立 OAuth 一键授权。',
    fitGuide: '当前可直接从 connect.garmin.com 导出原始 .fit 文件拖入下方解析，或导出 .fit 课表放入码表 Garmin/NewFiles。',
  },
  {
    id: 'garmin_cn',
    name: 'Garmin 国行',
    subtitle: '支持 .FIT 原文件解析',
    accentBg: 'bg-[#111214]/8',
    accentColor: '#111214',
    directStatus: '未连接',
    note: 'Garmin 中国区（connect.garmin.cn）暂未开放第三方直连 OAuth 接口。',
    fitGuide: '在 connect.garmin.cn 活动页点击「导出原始文件 (.fit)」直接拖入下方即可无损分析 1Hz 功率流。',
  },
  {
    id: 'coros',
    name: 'COROS 高驰',
    subtitle: '官方直连申请中 · 支持 .FIT',
    accentBg: 'bg-[#D94E1F]/10',
    accentColor: '#D94E1F',
    directStatus: '未连接',
    note: 'COROS Partner API 独立直连正在申请中；开通后可在本页直接 OAuth 授权高驰账号。',
    fitGuide: '当前可从高驰 App / Training Hub 导出 .fit 文件直接上传解析。',
  },
  {
    id: 'zwift',
    name: 'Zwift',
    subtitle: '支持 .FIT 导入 · .ZWO 导出',
    accentBg: 'bg-[#FC6719]/10',
    accentColor: '#FC6719',
    directStatus: '未连接',
    note: 'Zwift 暂未对外开放个人第三方直连 API。',
    supportsZwo: true,
    fitGuide: '可上传本地 Zwift/Activities 下的 .fit 原文件分析；课表库支持一键导出 .zwo 放入 Zwift Custom Workouts 骑行。',
  },
  {
    id: 'wahoo',
    name: 'Wahoo',
    subtitle: 'Cloud API 接入中 · 支持 .FIT',
    accentBg: 'bg-[#0090DA]/10',
    accentColor: '#0090DA',
    directStatus: '未连接',
    note: 'Wahoo Cloud API 独立 OAuth 直连正在接入中；开通后可直接同步 ELEMNT BOLT / ROAM 活动与课表。',
    fitGuide: '当前可从 Wahoo ELEMNT App 导出 .fit 文件直接拖入下方解析。',
  },
  {
    id: 'magene',
    name: '迈金 / 顽鹿',
    subtitle: '支持 .FIT 解析 · .ZWO 课表',
    accentBg: 'bg-[#111214]/8',
    accentColor: '#111214',
    directStatus: '未连接',
    note: '迈金 / 顽鹿开放平台独立直连接入筹备中。',
    supportsZwo: true,
    fitGuide: '在顽鹿运动 App 导出 .fit 拖入下方即可分析；课表库导出的 .zwo 文件可直接导入顽鹿骑行台。',
  },
  {
    id: 'igpsport',
    name: 'iGPSPORT',
    subtitle: '支持 .FIT 导入与导出',
    accentBg: 'bg-[#DC2626]/10',
    accentColor: '#DC2626',
    directStatus: '未连接',
    note: 'iGPSPORT 开放平台独立直连接入筹备中。',
    fitGuide: '在 iGPSPORT App 导出原始 .fit 拖入下方解析功率曲线；课表库支持导出 .fit 同步至码表。',
  },
  {
    id: 'xingzhe',
    name: '行者 / 黑鸟',
    subtitle: '支持 .FIT 功率文件解析',
    accentBg: 'bg-[#15803D]/10',
    accentColor: '#15803D',
    directStatus: '未连接',
    note: '行者 / 黑鸟单车独立直连接入筹备中。',
    fitGuide: '在 App 活动详情页导出原始 .fit 文件，直接点击下方按钮或拖入上传即可完成功率曲线与做功块分析。',
  },
];

function BrandIcon({ id, color }: { id: EcosystemId; color: string }) {
  switch (id) {
    case 'garmin_global':
      return (
        <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none">
          <path d="M12 4.5L20 18.5H4L12 4.5Z" fill={color} />
        </svg>
      );
    case 'garmin_cn':
      return (
        <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none">
          <path d="M12 4.5L20 18.5H4L12 4.5Z" stroke={color} strokeWidth="2.1" strokeLinejoin="round" />
          <circle cx="12" cy="14" r="2" fill="#D94E1F" />
        </svg>
      );
    case 'coros':
      return (
        <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none">
          <circle cx="12" cy="12" r="7.5" stroke={color} strokeWidth="2.1" strokeDasharray="34 14" strokeLinecap="round" />
          <path d="M8.5 14.5L11.5 9.5L14 13L16 10.5" stroke={color} strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'zwift':
      return (
        <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none">
          <path d="M6 6.5H18L9.5 17.5H18" stroke={color} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'wahoo':
      return (
        <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none">
          <path d="M4.5 7.5L8 16.5L12 9.5L16 16.5L19.5 7.5" stroke={color} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'magene':
      return (
        <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none">
          <path d="M5 17V7L12 13L19 7V17" stroke={color} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'igpsport':
      return (
        <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none">
          <circle cx="12" cy="12" r="7" stroke={color} strokeWidth="2" />
          <path d="M12 5V8M12 16V19M5 12H8M16 12H19" stroke={color} strokeWidth="1.8" strokeLinecap="round" />
          <circle cx="12" cy="12" r="2.2" fill={color} />
        </svg>
      );
    case 'xingzhe':
      return (
        <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none">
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
}

export function EcosystemPlatformsGrid({
  uploadingFit,
  onUploadFit,
  onGoLibrary,
}: EcosystemPlatformsGridProps) {
  const [selectedId, setSelectedId] = useState<EcosystemId | null>(null);
  const [dragging, setDragging] = useState(false);

  const selected = ECOSYSTEMS.find((e) => e.id === selectedId) || null;

  return (
    <section className="space-y-3.5">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <h3 className="text-base font-bold text-[#111214] tracking-tight">更多码表与骑行台</h3>
        <span className="text-[11px] text-[#8C9099]">各平台独立连接状态 · 未开通直连前均支持导入 .FIT 原文件</span>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {ECOSYSTEMS.map((item) => {
          const isSelected = selectedId === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setSelectedId(isSelected ? null : item.id)}
              className={`group text-left p-4 rounded-2xl bg-white border transition-all flex flex-col gap-3 ${
                isSelected
                  ? 'border-[#111214] ring-1 ring-[#111214]'
                  : 'border-[#E5E4DF] hover:border-[#B8B6AE]'
              }`}
            >
              <div className="flex items-center justify-between gap-2 w-full">
                <div
                  className={`w-10 h-10 rounded-xl ${item.accentBg} flex items-center justify-center shrink-0`}
                >
                  <BrandIcon id={item.id} color={item.accentColor} />
                </div>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-[#F6F6F3] text-[#8C9099] border border-[#E5E4DF]">
                  {item.directStatus}
                </span>
              </div>

              <div>
                <div className="text-sm font-semibold text-[#111214] leading-snug">{item.name}</div>
                <div className="text-[11px] text-[#8C9099] mt-0.5 truncate">{item.subtitle}</div>
              </div>
            </button>
          );
        })}
      </div>

      {selected && (
        <div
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
          className={`p-5 rounded-2xl bg-white border transition-colors space-y-3.5 ${
            dragging ? 'border-[#D94E1F] bg-[#FFF9F7]' : 'border-[#111214]/20'
          }`}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className={`w-10 h-10 rounded-xl ${selected.accentBg} flex items-center justify-center shrink-0`}>
                <BrandIcon id={selected.id} color={selected.accentColor} />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h4 className="text-sm font-bold text-[#111214]">{selected.name}</h4>
                  <span className="px-2 py-0.5 rounded-full text-[10px] bg-[#F6F6F3] text-[#8C9099] border border-[#E5E4DF]">
                    未连接
                  </span>
                </div>
                <p className="text-[11px] text-[#8C9099] mt-0.5">{selected.note}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setSelectedId(null)}
              aria-label="收起"
              className="w-7 h-7 rounded-lg text-[#8C9099] hover:text-[#111214] hover:bg-[#F6F6F3] flex items-center justify-center text-sm"
            >
              ×
            </button>
          </div>

          <p className="text-xs text-[#5E626B] leading-relaxed">{selected.fitGuide}</p>

          <div className="flex items-center gap-2 flex-wrap pt-1">
            <label className="px-4 py-2 rounded-xl bg-[#111214] hover:bg-[#2A2C30] text-white text-xs font-medium cursor-pointer">
              {uploadingFit ? '正在解析功率流…' : '选择 / 拖入 .FIT 原文件'}
              <input
                type="file"
                accept=".fit,.FIT"
                className="hidden"
                disabled={uploadingFit}
                onChange={(e) => onUploadFit(e.target.files?.[0])}
              />
            </label>

            {selected.supportsZwo && onGoLibrary && (
              <button
                type="button"
                onClick={onGoLibrary}
                className="px-3.5 py-2 rounded-xl bg-[#FAF9F6] hover:bg-[#F1F0EB] border border-[#E5E4DF] text-[#111214] text-xs font-medium"
              >
                去课表库导出 .ZWO →
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
