import { useState } from 'react';
import type { ActivityRecord } from '../types';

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
  viaIcu: boolean;
  viaStrava: boolean;
  supportsZwo?: boolean;
  steps: string[];
  externalLink?: { label: string; href: string };
}

const ECOSYSTEMS: EcosystemSpec[] = [
  {
    id: 'garmin_global',
    name: 'Garmin 国际',
    subtitle: '活动同步 · 课表下发',
    accentBg: 'bg-[#007CC3]/10',
    accentColor: '#007CC3',
    viaIcu: true,
    viaStrava: true,
    steps: [
      '连接 Intervals.icu 或 Strava 后自动同步骑行活动与功率数据；',
      '在 Intervals.icu → Settings → Connections 勾选 Garmin 计划课表上传，课表自动出现在佳明码表训练日历；',
      '也可直接上传原始 .fit 文件无损解析 1Hz 功率流。',
    ],
    externalLink: { label: '去 Intervals.icu 勾选 Garmin ↗', href: 'https://intervals.icu/settings' },
  },
  {
    id: 'garmin_cn',
    name: 'Garmin 国行',
    subtitle: '.FIT 导入 · 课表导出',
    accentBg: 'bg-[#111214]/8',
    accentColor: '#111214',
    viaIcu: false,
    viaStrava: false,
    steps: [
      '国行服务器（connect.garmin.cn）独立运行，点击下方按钮即可直接拖入或上传导出的原始 .fit 文件，实时计算功率曲线与做功块；',
      '在课表库导出 .fit 课表后，USB 连接码表放入 Garmin/NewFiles 文件夹即可骑行。',
    ],
    externalLink: { label: '打开 Garmin Connect 国行 ↗', href: 'https://connect.garmin.cn/modern/activities' },
  },
  {
    id: 'coros',
    name: 'COROS 高驰',
    subtitle: '双向同步 · 码表课表',
    accentBg: 'bg-[#D94E1F]/10',
    accentColor: '#D94E1F',
    viaIcu: true,
    viaStrava: true,
    steps: [
      '连接 Intervals.icu 并在其 Connections 页面绑定 COROS 高驰，开启“上传计划训练”即可双向同步活动与结构化课表；',
      '也可直接从高驰 App 导出 .fit 上传解析。',
    ],
    externalLink: { label: '去 Intervals.icu 绑定高驰 ↗', href: 'https://intervals.icu/settings' },
  },
  {
    id: 'zwift',
    name: 'Zwift',
    subtitle: '骑行台同步 · %FTP 课表',
    accentBg: 'bg-[#FC6719]/10',
    accentColor: '#FC6719',
    viaIcu: true,
    viaStrava: true,
    supportsZwo: true,
    steps: [
      '骑完的活动经 Strava 或 Zwift 直连 Intervals.icu 自动同步全部 1Hz 功率流；',
      '在 Intervals.icu 勾选 Zwift 计划课表同步后，CyclingHub 推送的逐段 %FTP 课表会自动出现在 Zwift → Custom Workouts；也支持在课表库一键导出 .zwo。',
    ],
    externalLink: { label: '管理 Zwift 平台连接 ↗', href: 'https://www.zwift.com/settings/connections' },
  },
  {
    id: 'wahoo',
    name: 'Wahoo',
    subtitle: 'ELEMNT 双向同步',
    accentBg: 'bg-[#0090DA]/10',
    accentColor: '#0090DA',
    viaIcu: true,
    viaStrava: true,
    steps: [
      '连接 Intervals.icu 并授权 Wahoo，骑行记录自动回传，结构化课表直接同步至 BOLT / ROAM 码表；',
      '也支持直接上传 Wahoo .fit 文件。',
    ],
    externalLink: { label: '去 Intervals.icu 绑定 Wahoo ↗', href: 'https://intervals.icu/settings' },
  },
  {
    id: 'magene',
    name: '迈金 / 顽鹿',
    subtitle: '.FIT 解析 · .ZWO 课表',
    accentBg: 'bg-[#111214]/8',
    accentColor: '#111214',
    viaIcu: false,
    viaStrava: true,
    supportsZwo: true,
    steps: [
      '在顽鹿运动 / Onelap App 绑定 Strava 自动同步，或直接导出 .fit 拖入下方实时解析 1Hz 功率流；',
      '在课表库导出 .zwo 文件可直接导入顽鹿竞技骑行台执行。',
    ],
  },
  {
    id: 'igpsport',
    name: 'iGPSPORT',
    subtitle: '.FIT 导入 · 码表同步',
    accentBg: 'bg-[#DC2626]/10',
    accentColor: '#DC2626',
    viaIcu: false,
    viaStrava: true,
    steps: [
      '在 iGPSPORT App 关联 Strava 可自动同步活动，或直接导出 .fit 拖入下方解析功率曲线；',
      '课表库导出的 .fit 文件可直接同步至 iGS / BSC 系列码表。',
    ],
  },
  {
    id: 'xingzhe',
    name: '行者 / 黑鸟',
    subtitle: '.FIT 功率文件解析',
    accentBg: 'bg-[#15803D]/10',
    accentColor: '#15803D',
    viaIcu: false,
    viaStrava: false,
    steps: [
      '在行者或黑鸟单车 App 活动详情页导出原始 .fit 文件，点击下方按钮或直接拖拽上传即可完成功率曲线与室外做功块分析。',
    ],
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
  icuConnected: boolean;
  stravaConnected: boolean;
  activities: ActivityRecord[];
  uploadingFit: boolean;
  syncingIcu: boolean;
  onUploadFit: (file: File | undefined) => void;
  onConnectIcu: () => void;
  onSyncIcu: () => void;
  onConnectStrava: () => void;
  onGoLibrary?: () => void;
}

export function EcosystemPlatformsGrid({
  icuConnected,
  stravaConnected,
  activities,
  uploadingFit,
  syncingIcu,
  onUploadFit,
  onConnectIcu,
  onSyncIcu,
  onConnectStrava,
  onGoLibrary,
}: EcosystemPlatformsGridProps) {
  const [selectedId, setSelectedId] = useState<EcosystemId | null>(null);
  const [dragging, setDragging] = useState(false);

  const selected = ECOSYSTEMS.find((e) => e.id === selectedId) || null;

  const getStatus = (item: EcosystemSpec): { active: boolean; label: string } => {
    const hasZwiftRides = activities.some((a) => a.originProvider === 'icu_zwift' || /zwift/i.test(a.name));
    const hasWahooRides = activities.some((a) => a.originProvider === 'icu_wahoo');
    const hasGarminRides = activities.some((a) => a.originProvider === 'icu_garmin');
    const hasCorosRides = activities.some((a) => a.originProvider === 'icu_coros');
    const hasFitRides = activities.some((a) => a.originProvider === 'fit_upload');

    if (item.id === 'zwift' && (hasZwiftRides || icuConnected || stravaConnected)) {
      return { active: true, label: hasZwiftRides ? '已同步' : '已连通' };
    }
    if (item.id === 'wahoo' && (hasWahooRides || icuConnected)) {
      return { active: true, label: hasWahooRides ? '已同步' : '已连通' };
    }
    if (item.id === 'garmin_global' && (hasGarminRides || icuConnected || stravaConnected)) {
      return { active: true, label: hasGarminRides ? '已同步' : '已连通' };
    }
    if (item.id === 'coros' && (hasCorosRides || icuConnected || stravaConnected)) {
      return { active: true, label: hasCorosRides ? '已同步' : '已连通' };
    }
    if (item.viaStrava && stravaConnected) {
      return { active: true, label: '已连通' };
    }
    if (!item.viaIcu && !item.viaStrava && hasFitRides) {
      return { active: true, label: '已导入' };
    }
    return { active: false, label: item.viaIcu ? '去连接' : '导入 .FIT' };
  };

  return (
    <section className="space-y-3.5">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <h3 className="text-base font-bold text-[#111214] tracking-tight">码表与骑行台生态</h3>
        <span className="text-[11px] text-[#8C9099]">点击任意图标查看连接方式或直接导入 .FIT</span>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {ECOSYSTEMS.map((item) => {
          const st = getStatus(item);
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
                <span
                  className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-medium ${
                    st.active
                      ? 'bg-[#F0FDF4] text-[#15803D] border border-[#BBF7D0]'
                      : 'bg-[#F6F6F3] text-[#5E626B] border border-[#E5E4DF]'
                  }`}
                >
                  {st.active && <span className="w-1.5 h-1.5 rounded-full bg-[#16A34A]" />}
                  {st.label}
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

      {/* Interactive Device Setup & Instant .FIT Dropzone Panel */}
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
          className={`p-5 rounded-2xl bg-white border transition-colors space-y-4 ${
            dragging ? 'border-[#D94E1F] bg-[#FFF9F7]' : 'border-[#111214]/20'
          }`}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className={`w-10 h-10 rounded-xl ${selected.accentBg} flex items-center justify-center shrink-0`}>
                <BrandIcon id={selected.id} color={selected.accentColor} />
              </div>
              <div>
                <h4 className="text-sm font-bold text-[#111214]">{selected.name}</h4>
                <p className="text-[11px] text-[#8C9099]">{selected.subtitle}</p>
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

          <ul className="space-y-1.5 text-xs text-[#5E626B] list-disc pl-4 leading-relaxed">
            {selected.steps.map((s, idx) => (
              <li key={idx}>{s}</li>
            ))}
          </ul>

          <div className="flex items-center gap-2 flex-wrap pt-1">
            {selected.viaIcu && (
              icuConnected ? (
                <button
                  type="button"
                  disabled={syncingIcu}
                  onClick={onSyncIcu}
                  className="px-3.5 py-2 rounded-xl bg-[#111214] hover:bg-[#2A2C30] text-white text-xs font-medium disabled:opacity-50"
                >
                  {syncingIcu ? '正在同步…' : '立即经 Intervals.icu 同步'}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onConnectIcu}
                  className="px-3.5 py-2 rounded-xl bg-[#111214] hover:bg-[#2A2C30] text-white text-xs font-medium"
                >
                  连接 Intervals.icu 开启自动同步
                </button>
              )
            )}

            {selected.viaStrava && !stravaConnected && (
              <button
                type="button"
                onClick={onConnectStrava}
                className="px-3.5 py-2 rounded-xl bg-[#D94E1F] hover:bg-[#BF4117] text-white text-xs font-medium"
              >
                连接 Strava 同步
              </button>
            )}

            <label className="px-3.5 py-2 rounded-xl bg-[#FAF9F6] hover:bg-[#F1F0EB] border border-[#D0CEC7] text-[#111214] text-xs font-medium cursor-pointer">
              {uploadingFit ? '正在解析功率流…' : '上传 / 拖入 .FIT 原文件'}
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
                className="px-3.5 py-2 rounded-xl bg-[#FAF9F6] hover:bg-[#F1F0EB] border border-[#E5E4DF] text-[#5E626B] hover:text-[#111214] text-xs font-medium"
              >
                去课表库导出 .ZWO →
              </button>
            )}

            {selected.externalLink && (
              <a
                href={selected.externalLink.href}
                target="_blank"
                rel="noreferrer"
                className="px-3 py-2 text-xs text-[#D94E1F] hover:underline font-medium"
              >
                {selected.externalLink.label}
              </a>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
