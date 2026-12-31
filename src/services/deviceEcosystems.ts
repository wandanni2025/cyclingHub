import igpsportIcon from '../assets/brand/devices/igpsport.png';
import mageneIcon from '../assets/brand/devices/magene.png';
import garminIcon from '../assets/brand/devices/garmin.png';
import corosIcon from '../assets/brand/devices/coros.png';
import xingzheIcon from '../assets/brand/devices/xingzhe.png';
import brytonIcon from '../assets/brand/devices/bryton.png';
import wahooIcon from '../assets/brand/devices/wahoo.png';
import zwiftIcon from '../assets/brand/devices/zwift.png';
import intervalsIcon from '../assets/brand/devices/intervals.png';

export const INTERVALS_BRAND_ICON_SRC = intervalsIcon;

export type EcosystemId =
  | 'igpsport'
  | 'magene'
  | 'garmin_cn'
  | 'garmin_global'
  | 'coros'
  | 'xingzhe'
  | 'bryton'
  | 'wahoo'
  | 'zwift';

export interface EcosystemSpec {
  id: EcosystemId;
  name: string;
  shortBadge: string;
  iconSrc: string;
  regionBadge?: string;
  accentBg: string;
  accentColor: string;
  supportsZwo?: boolean;
  supportsIcuBridge?: boolean;
  supportsUsbFit?: boolean;
  inboundGuide: string;
  outboundGuide: string;
}

export const DEVICE_ECOSYSTEMS: EcosystemSpec[] = [
  {
    id: 'igpsport',
    name: 'iGPSPORT 迹驰',
    shortBadge: '速记卡 / 批量 .FIT',
    iconSrc: igpsportIcon,
    accentBg: 'bg-[#DC2626]/10',
    accentColor: '#DC2626',
    supportsUsbFit: true,
    inboundGuide:
      'iGPSPORT App 活动详情导出 .fit（可多选或打包 .zip 批量上传，自动校准 UTC+8 与去重）；国际版 iGPSPORT Ride App 支持直连 Intervals.icu。',
    outboundGuide:
      '官方 App 手机端暂不支持直接打开导入本地 .fit 课表。推荐使用「码表速记卡」一键复制步骤在 App 课程编辑器 30 秒建课；iGS630/iGS800/BSC300 亦可尝试导出 FIT V2 经 USB 拷入 Workouts/，或通过 TrainingPeaks 桥接。',
  },
  {
    id: 'magene',
    name: '迈金 / 顽鹿',
    shortBadge: 'OnelapFit 直连 ICU',
    iconSrc: mageneIcon,
    accentBg: 'bg-[#0066FF]/10',
    accentColor: '#0066FF',
    supportsZwo: true,
    supportsIcuBridge: true,
    inboundGuide:
      '新版 OnelapFit（顽鹿运动）App 已上线 Intervals.icu 官方双向绑定！未连 ICU 亦可导出 .fit / .zip 批量直传分析。',
    outboundGuide:
      '最优路径：在 OnelapFit 绑定 Intervals.icu，本平台推送的 Ride 课表可自动同步到 C506 / C506SE / C606 码表；顽鹿竞技骑行台可直接导入导出的 .ZWO 课表，户外无 ICU 时用速记卡。',
  },
  {
    id: 'garmin_cn',
    name: 'Garmin 国行',
    shortBadge: 'USB NewFiles',
    iconSrc: garminIcon,
    regionBadge: '国行',
    accentBg: 'bg-[#007CC3]/10',
    accentColor: '#007CC3',
    supportsUsbFit: true,
    inboundGuide:
      '登录 connect.garmin.cn 活动详情 → 导出原始文件 (.fit)，支持多选或打包 .zip 批量上传，无损解析 1Hz 功率流。',
    outboundGuide:
      '国行最强无云端路径：下载本页 FIT V2（默认 %FTP），数据线连接电脑直接拷入码表/手表的 Garmin/NewFiles 目录即可原生识别（Mac 新款表使用 MTP 协议，可用 OpenMTP 拷贝）。无电脑时用速记卡。',
  },
  {
    id: 'garmin_global',
    name: 'Garmin 国际',
    shortBadge: 'ICU 自动同步',
    iconSrc: garminIcon,
    regionBadge: '国际',
    accentBg: 'bg-[#007CC3]/10',
    accentColor: '#007CC3',
    supportsIcuBridge: true,
    supportsUsbFit: true,
    inboundGuide:
      '推荐在 Intervals.icu 绑定 Garmin Connect 国际区，自动拉取无损 1Hz 数据（绕开 Strava 空占位）；亦支持批量上传 .fit / .zip。',
    outboundGuide:
      '连接 Intervals.icu 后「排入日历」即自动同步至 Garmin Connect 日历与 Edge 码表；也可导出 .FIT 放入 Garmin/NewFiles。',
  },
  {
    id: 'coros',
    name: 'COROS 高驰',
    shortBadge: 'DURA / ICU 双向',
    iconSrc: corosIcon,
    accentBg: 'bg-[#D94E1F]/10',
    accentColor: '#D94E1F',
    supportsIcuBridge: true,
    inboundGuide:
      '高驰已支持与 Intervals.icu 官方双向直连；亦可从 Training Hub 网页导出历史 .fit 或 .zip 一次性批量上传。',
    outboundGuide:
      '推荐经 Intervals.icu 自动推送未来 7–14 天课表至 Training Hub 与 DURA 码表。（提示：Training Hub 网页「导入数据」仅支持历史骑行，不支持导入课表 .fit；未连 ICU 时请用速记卡。）',
  },
  {
    id: 'xingzhe',
    name: '行者 / 黑鸟',
    shortBadge: '批量 .FIT / 速记卡',
    iconSrc: xingzheIcon,
    accentBg: 'bg-[#0284C7]/10',
    accentColor: '#0284C7',
    inboundGuide:
      'App 骑行详情导出或通过行者小G / 辰系列 USB 拷出原始 .fit，支持多选 / .zip 批量上传，自动识别爬坡做功块。',
    outboundGuide:
      '行者生态以路书与轨迹为主，结构化功率间歇训练推荐使用「码表速记卡」配合码表功率页执行，或导出 .ZWO/.MRC 在骑行台软件跟练。',
  },
  {
    id: 'bryton',
    name: '百锐腾 Bryton',
    shortBadge: 'App / Dropbox .FIT',
    iconSrc: brytonIcon,
    accentBg: 'bg-[#0F766E]/10',
    accentColor: '#0F766E',
    inboundGuide:
      '从 Bryton Active App 导出 .fit，或将其同步至 Dropbox 文件夹后打包 .zip 一次性批量上传至 CyclingHub。',
    outboundGuide:
      'S500 / S800 不支持通过 USB 直接拷入 .fit 课表；推荐使用「码表速记卡」在 Bryton Active 快速建课下发，或经 TrainingPeaks 自动同步。',
  },
  {
    id: 'wahoo',
    name: 'Wahoo',
    shortBadge: 'ICU 云同步',
    iconSrc: wahooIcon,
    accentBg: 'bg-[#0090DA]/10',
    accentColor: '#0090DA',
    supportsIcuBridge: true,
    inboundGuide:
      '推荐通过 Intervals.icu 原生 Wahoo Cloud 自动拉取历史与新增 .fit；亦可从 ELEMNT App 分享导出 .fit 上传。',
    outboundGuide:
      '连接 Intervals.icu 后未来 7 天课表将通过 Wi-Fi 自动同步至 ELEMNT / BOLT / ROAM（Mac 接 Wahoo 为 MTP 协议，优先走云端同步）。',
  },
  {
    id: 'zwift',
    name: 'Zwift / 骑行台',
    shortBadge: '本地 .FIT / .ZWO',
    iconSrc: zwiftIcon,
    accentBg: 'bg-[#FC6719]/10',
    accentColor: '#FC6719',
    supportsZwo: true,
    supportsIcuBridge: true,
    inboundGuide:
      '① 电脑骑 Zwift：打开 Mac「访达 → 文稿 → Zwift → Activities」或 Windows「文档 → Zwift → Activities」，全选 .fit 或打包 .zip 拖入上传；② iPad / Apple TV：电脑登 strava.com → Settings → My Account → 底部 Get Started → Request Your Archive，收到 .zip 压缩包不用解压直接拖入（自动解析 .fit/.fit.gz）。',
    outboundGuide:
      '导出 .ZWO 放入 Documents/Zwift/Workouts/<你的数字ID>/ 目录，重启 Zwift 即可在 Custom Workouts 看到；亦可导出 .MRC / .ERG 用于 MyWhoosh、Rouvy 与各类智能骑行台。',
  },
];

const PREF_KEY = 'chub_preferred_device_v1';

export function readPreferredEcosystem(): EcosystemId {
  try {
    const saved = localStorage.getItem(PREF_KEY) as EcosystemId | null;
    if (saved && DEVICE_ECOSYSTEMS.some((e) => e.id === saved)) return saved;
  } catch {
    // ignore storage failures
  }
  return 'igpsport';
}

export function savePreferredEcosystem(id: EcosystemId) {
  try {
    localStorage.setItem(PREF_KEY, id);
  } catch {
    // ignore
  }
}

const ECOSYSTEM_EN_OVERRIDES: Record<
  EcosystemId,
  Pick<EcosystemSpec, 'name' | 'shortBadge' | 'regionBadge' | 'inboundGuide' | 'outboundGuide'>
> = {
  igpsport: {
    name: 'iGPSPORT',
    shortBadge: 'Cheat Card / Batch .FIT',
    inboundGuide:
      'Export .fit files from the iGPSPORT app (multi-select or bundle into .zip for batch upload with auto deduplication). The international iGPSPORT Ride app also supports direct Intervals.icu sync.',
    outboundGuide:
      'The mobile app does not yet open local .fit workouts directly. Use our Cheat Card to enter intervals in ~30 seconds, or copy FIT V2 via USB to Workouts/ on iGS630/iGS800/BSC300 (or bridge via TrainingPeaks).',
  },
  magene: {
    name: 'Magene / Onelap',
    shortBadge: 'OnelapFit ↔ ICU',
    inboundGuide:
      'OnelapFit supports official two-way Intervals.icu sync. You can also batch-upload .fit or .zip exports directly.',
    outboundGuide:
      'Best option: link OnelapFit to Intervals.icu so pushed Ride workouts auto-sync to C506 / C506SE / C606 head units. Use .ZWO exports directly in Onelap virtual cycling.',
  },
  garmin_cn: {
    name: 'Garmin China',
    shortBadge: 'USB NewFiles',
    regionBadge: 'CN',
    inboundGuide:
      'Log in to connect.garmin.cn → open an activity → Export Original (.fit). Multi-select or upload a .zip archive for lossless 1Hz power parsing.',
    outboundGuide:
      'Download FIT V2 (%FTP) and copy via USB into Garmin/NewFiles on your Edge or watch (use OpenMTP on macOS for MTP watches).',
  },
  garmin_global: {
    name: 'Garmin Global',
    shortBadge: 'ICU Auto-Sync',
    regionBadge: 'Global',
    inboundGuide:
      'Connect Garmin Connect inside Intervals.icu for automatic lossless 1Hz ride syncing (bypasses Strava placeholder stubs), or batch-upload .fit / .zip files.',
    outboundGuide:
      'Once linked to Intervals.icu, scheduled workouts sync automatically to your Garmin Connect calendar and Edge head unit. You can also export .FIT to Garmin/NewFiles.',
  },
  coros: {
    name: 'COROS',
    shortBadge: 'DURA / ICU Sync',
    inboundGuide:
      'COROS supports official two-way sync with Intervals.icu, or you can export historical .fit / .zip archives from Training Hub.',
    outboundGuide:
      'Push upcoming 7–14 days of structured workouts via Intervals.icu straight to Training Hub and DURA. (Note: Training Hub web import only accepts completed rides, not workout .fit files.)',
  },
  xingzhe: {
    name: 'Xingzhe / Blackbird',
    shortBadge: 'Batch .FIT / Cheat Card',
    inboundGuide:
      'Export raw .fit files from the app or via USB to upload in bulk (.fit or .zip) with automatic climb and effort detection.',
    outboundGuide:
      'Use our Cheat Card for outdoor interval execution or export .ZWO / .MRC for indoor smart trainer apps.',
  },
  bryton: {
    name: 'Bryton',
    shortBadge: 'App / Dropbox .FIT',
    inboundGuide:
      'Export .fit files from Bryton Active, or zip your Dropbox-synced ride folder for one-shot batch upload.',
    outboundGuide:
      'S500 / S800 do not support USB workout .fit copy directly. Use the Cheat Card in Bryton Active or sync through TrainingPeaks.',
  },
  wahoo: {
    name: 'Wahoo',
    shortBadge: 'ICU Cloud Sync',
    inboundGuide:
      'Connect Wahoo Cloud inside Intervals.icu for automatic .fit syncing, or share/export .fit directly from the ELEMNT app.',
    outboundGuide:
      'With Intervals.icu connected, the next 7 days of planned workouts sync over Wi-Fi straight to ELEMNT / BOLT / ROAM.',
  },
  zwift: {
    name: 'Zwift / Trainers',
    shortBadge: 'Local .FIT / .ZWO',
    inboundGuide:
      '① Desktop Zwift: open Documents/Zwift/Activities, select .fit files or zip the folder and drop here; ② iPad / Apple TV: on strava.com go to Settings → My Account → Get Started → Request Your Archive and drop the .zip straight here without unzipping (auto-unpacks .fit/.fit.gz).',
    outboundGuide:
      'Export .ZWO into Documents/Zwift/Workouts/<YourID>/, or download .MRC / .ERG for MyWhoosh, Rouvy, GoldenCheetah, and smart trainers.',
  },
};

export function getLocalizedEcosystem(spec: EcosystemSpec, locale: 'zh' | 'en'): EcosystemSpec {
  if (locale === 'zh') return spec;
  const ov = ECOSYSTEM_EN_OVERRIDES[spec.id];
  return ov ? { ...spec, ...ov } : spec;
}
