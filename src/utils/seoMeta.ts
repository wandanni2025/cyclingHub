import type { AppRoute } from '../types';

type SeoLocale = 'zh' | 'en';

const SITE_ORIGIN = 'https://hub.cycline.top';

interface RouteSeoSpec {
  path: string;
  zh: { title: string; description: string };
  en: { title: string; description: string };
}

const ROUTE_SEO_MAP: Record<AppRoute, RouteSeoSpec> = {
  dashboard: {
    path: '/',
    zh: {
      title: 'CyclingHub｜功率课表与骑行私教实验室',
      description:
        '专为公路车手打造的功率训练与骑行私教平台：955 节结构化功率课表、每日 AI 私教、FTP 估算、六维能力雷达、车上补给配胶与周期复盘战报，支持 Intervals.icu、佳明/行者 .FIT 与 Strava。',
    },
    en: {
      title: 'CyclingHub | Power Workouts & AI Cycling Coach',
      description:
        'Structured cycling power workouts, daily AI coaching, 6D power profile radar, on-bike fueling calculator, and periodic training reports synced with Intervals.icu, .FIT files, and Strava.',
    },
  },
  library: {
    path: '/library',
    zh: {
      title: '功率课表库（955 节 ZWO/ERG）｜CyclingHub',
      description:
        '按甜区、阈值、VO2max、无氧冲刺、有氧耐力与时长精准筛选 955 节结构化骑行功率课表，支持 ZWO/ERG/MRC 导出、一键同步 Intervals.icu 与智能车上补胶方案。',
    },
    en: {
      title: 'Power Workout Library (955 ZWO/ERG Sessions) | CyclingHub',
      description:
        'Filter 955 structured cycling workouts by zone, duration, and intensity. Export ZWO/ERG files, push directly to Intervals.icu, and get tailored on-bike fueling plans.',
    },
  },
  radar: {
    path: '/radar',
    zh: {
      title: '六维功率能力雷达与 FTP 估算｜CyclingHub',
      description:
        '基于真实功率曲线自动评估冲刺、无氧、VO2max、阈值、持久力与爬坡 6 大能量系统，识别车手类型并定位当前最值得突破的提瓦短板。',
    },
    en: {
      title: '6D Power Profile Radar & FTP Analysis | CyclingHub',
      description:
        'Analyze sprint, anaerobic, VO2max, threshold, durability, and climbing power from your real rides to identify your rider phenotype and highest-ROI limiter.',
    },
  },
  calendar: {
    path: '/calendar',
    zh: {
      title: '训练日历与周期复盘战报｜CyclingHub',
      description:
        '统一管理骑行实测、已排功率课表与力量训练，一键生成日报、周报、月报与年度骑行复盘战报海报。',
    },
    en: {
      title: 'Training Calendar & Periodic Review Reports | CyclingHub',
      description:
        'Track completed rides, scheduled workouts, and strength sessions alongside editorial daily, weekly, monthly, and annual cycling review posters.',
    },
  },
  nutrition: {
    path: '/nutrition',
    zh: {
      title: '骑行营养、补剂柜与车上补胶规划｜CyclingHub',
      description:
        '结合当日训练消耗动态计算碳水/蛋白/热量目标，管理个人能量胶与日常补剂柜，按课表强度自动生成分时段车上补胶清单。',
    },
    en: {
      title: 'Cycling Nutrition, Supplement Cabinet & On-Bike Fueling | CyclingHub',
      description:
        'Dynamic daily macro targets tied to training load, personal gel & supplement cabinet management, and interval-timed on-bike fueling plans.',
    },
  },
  plan: {
    path: '/plan',
    zh: {
      title: '4 周提瓦周期与备赛课表规划｜CyclingHub',
      description:
        '围绕目标赛事 GPX 路线或个人短板生成周期化功率训练计划，兼顾周负荷梯度、恢复窗口与个人骑行习惯。',
    },
    en: {
      title: '4-Week Power Block & Race Plan Studio | CyclingHub',
      description:
        'Build periodized 4-week power blocks or GPX race preparation plans calibrated to your fitness, fatigue window, and weekly riding schedule.',
    },
  },
  connections: {
    path: '/connections',
    zh: {
      title: '数据同步连接（Intervals.icu / .FIT / Strava）｜CyclingHub',
      description:
        '连接 Intervals.icu、Strava 或直接上传 Garmin/Wahoo/Coros/行者/迈金 .FIT 文件，自动拉取秒级功率流并同步训练日历。',
    },
    en: {
      title: 'Data Connections (Intervals.icu, .FIT & Strava) | CyclingHub',
      description:
        'Connect Intervals.icu or Strava, or upload .FIT ride files from Garmin, Wahoo, Coros, and Zwift for full 1Hz power analysis and calendar sync.',
    },
  },
  privacy: {
    path: '/privacy',
    zh: {
      title: '隐私政策与数据安全说明｜CyclingHub',
      description:
        '了解 CyclingHub 的用户数据隔离、加密存储、一键解绑删除机制以及 Strava API 合规隐私政策。',
    },
    en: {
      title: 'Privacy Policy & Data Protection | CyclingHub',
      description:
        'Read how CyclingHub handles athlete data isolation, encrypted storage, instant deauthorization, and Strava API zero-AI compliance.',
    },
  },
};

function upsertMeta(attr: 'name' | 'property', key: string, content: string): void {
  if (typeof document === 'undefined') return;
  let el = document.head.querySelector(`meta[${attr}="${key}"]`) as HTMLMetaElement | null;
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attr, key);
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

function upsertCanonical(href: string): void {
  if (typeof document === 'undefined') return;
  let el = document.head.querySelector('link[rel="canonical"]') as HTMLLinkElement | null;
  if (!el) {
    el = document.createElement('link');
    el.setAttribute('rel', 'canonical');
    document.head.appendChild(el);
  }
  el.setAttribute('href', href);
}

export function applyRouteSeoMeta(route: AppRoute, locale: SeoLocale): void {
  if (typeof document === 'undefined') return;
  const spec = ROUTE_SEO_MAP[route] || ROUTE_SEO_MAP.dashboard;
  const copy = locale === 'en' ? spec.en : spec.zh;
  const canonicalUrl = `${SITE_ORIGIN}${spec.path}`;

  document.documentElement.lang = locale === 'en' ? 'en' : 'zh-CN';
  document.title = copy.title;
  upsertMeta('name', 'description', copy.description);
  upsertMeta('property', 'og:locale', locale === 'en' ? 'en_US' : 'zh_CN');
  upsertMeta('property', 'og:title', copy.title);
  upsertMeta('property', 'og:description', copy.description);
  upsertMeta('property', 'og:url', canonicalUrl);
  upsertMeta('name', 'twitter:title', copy.title);
  upsertMeta('name', 'twitter:description', copy.description);
  upsertCanonical(canonicalUrl);
}
