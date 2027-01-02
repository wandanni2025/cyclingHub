import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ActivityRecord,
  AppRoute,
  AthleteProfile,
  CoachBrainState,
  CoachChatMessage,
  CoachChatQuota,
  CoachMemoryProfile,
  CrossSportActivityRecord,
  DailyNutritionDashboard,
  DailyReportBannerInfo,
  FatigueDowngradeRecord,
  HexagonDimensionKey,
  NutritionGoal,
  RiderPersonaPreview,
  ScheduledWorkoutItem,
  StrengthActivityRecord,
  TrainingPlan,
  WeeklyReportBannerInfo,
  WellnessSnapshot,
  Workout,
} from '../types';
import { formatDuration } from '../types';
import { apiClient } from '../services/apiClient';
import { analytics } from '../services/analytics';
import { offlineCache, sanitizeClientActivities } from '../services/offlineCache';
import { lazyWithRetry } from '../utils/lazyWithRetry';
import { resolveDashboardWorkoutSlot } from '../utils/personalizedWorkoutPicker';
import { useFuelingSpec } from '../hooks/useFuelingSpec';
import { calculateOnBikeFueling } from '../utils/onBikeFueling';
import { WorkoutBarChart } from './WorkoutBarChart';
import { BlockCheckinStrip } from './BlockCheckinStrip';
import { TodayCoachCard } from './TodayCoachCard';
import type { FatigueDowngradeUpdatePayload } from './coach/CoachFatigueDowngradeBar';
import { detectRideExecutionWins } from '../utils/rideWinsEngine';
import { PoweredByStravaBadge, ViewOnStravaLink } from './StravaBrand';
import {
  getDimensionLabel,
  localizeWorkoutName,
  translateRiderType,
  useI18n,
  type Locale,
} from '../i18n';
import { computeRecoveryCapacityProfile, diffDaysYmd } from '../utils/coachOpeningHook';
import {
  shouldShowPartialStravaStubNotice,
  type BatchUploadDispatchOptions,
  type BatchUploadDispatchResult,
} from './StravaStubNoticeCard';

const StravaStubNoticeCard = lazyWithRetry(() =>
  import('./StravaStubNoticeCard').then((m) => ({ default: m.StravaStubNoticeCard }))
);
const StravaStubPartialNoticeBar = lazyWithRetry(() =>
  import('./StravaStubNoticeCard').then((m) => ({ default: m.StravaStubPartialNoticeBar }))
);
const WellnessStatusModal = lazyWithRetry(() =>
  import('./WellnessStatusModal').then((m) => ({ default: m.WellnessStatusModal }))
);
const AnnualShareModal = lazyWithRetry(() =>
  import('./AnnualShareModal').then((m) => ({ default: m.AnnualShareModal }))
);

function getTodayYmdLocal(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

interface DashboardViewProps {
  authenticated: boolean;
  authLoading?: boolean;
  profile: AthleteProfile | null;
  coachMemory?: CoachMemoryProfile;
  coachBrain?: CoachBrainState;
  dismissedFatigueTriggerKeys?: string[];
  activeFatigueDowngrade?: FatigueDowngradeRecord | null;
  dismissedWeeklyReportWeeks?: string[];
  dismissedDailyReportSigs?: string[];
  wellnessRecent?: WellnessSnapshot[];
  riderPersona?: RiderPersonaPreview | null;
  annualVolume?: { count: number; hours: number; distKm: number; elevM: number } | null;
  onWellnessUpdated?: (items: WellnessSnapshot[]) => void;
  activities: ActivityRecord[];
  crossSportActivities?: CrossSportActivityRecord[];
  strengthActivities?: StrengthActivityRecord[];
  scheduledWorkouts?: ScheduledWorkoutItem[];
  activePlan?: TrainingPlan | null;
  initialNutritionToday?: DailyNutritionDashboard | null;
  initialCoachChat?: {
    date: string;
    messages: CoachChatMessage[];
    quota: CoachChatQuota;
  } | null;
  nutritionGoal?: NutritionGoal;
  customDeficitKcal?: number | null;
  dynamicDeficitProtectQuality?: boolean;
  stateHydratedFromNetwork?: boolean;
  homepageReady?: boolean;
  catalogWorkouts?: Workout[];
  localDevAvailable?: boolean;
  icuConnected: boolean;
  icuSkippedStravaStubs?: number;
  icuZwiftDirectSync?: boolean | null;
  icuGarminDirectSync?: boolean | null;
  stravaConnected: boolean;
  featuredWorkout?: Workout;
  totalCatalogCount?: number;
  onNavigate: (route: AppRoute) => void;
  onOpenCalendarDate?: (focusDate?: string) => void;
  onOpenDailyReport?: (dateYmd: string) => void;
  onDismissedDailySigsUpdated?: (sigs: string[]) => void;
  onOpenWeeklyReport?: (weekKey: string) => void;
  onOpenYearlyReport?: (year: number) => void;
  onDismissedWeeksUpdated?: (weeks: string[]) => void;
  onOpenAuth: () => void;
  onOpenPro: (trigger?: string) => void;
  onOpenFtpEstimator?: () => void;
  onMemoryUpdated?: (mem: CoachMemoryProfile) => void;
  onBrainUpdated?: (brain: CoachBrainState) => void;
  onSelectWorkout?: (w: Workout, defaultDate?: string) => void;
  onSelectActivity?: (a: ActivityRecord) => void;
  onActivityUpdated?: (updated: ActivityRecord) => void;
  onStrengthActivitiesUpdated?: (items: StrengthActivityRecord[]) => void;
  onCrossSportActivitiesUpdated?: (items: CrossSportActivityRecord[]) => void;
  onFatigueDowngradeUpdated?: (payload: FatigueDowngradeUpdatePayload) => void;
  onQuickSyncConnected?: () => Promise<void>;
  onQuickSyncLocalDev?: () => Promise<void>;
  onUploadFit?: () => void;
  onBatchUploadFiles?: (
    files: File[],
    options?: BatchUploadDispatchOptions
  ) => Promise<BatchUploadDispatchResult>;
  onOpenStubRescue?: () => void;
  onCalendarChanged?: () => void;
  onNutritionChanged?: () => void;
  onNutritionTodayUpdated?: (dashboard: DailyNutritionDashboard) => void;
  onProfileUpdated?: (profile: AthleteProfile) => void;
  onPlanUpdated?: (plan: TrainingPlan) => void;
  onOpenFuelCabinet?: () => void;
  onCoachChatUpdated?: (snapshot: {
    date: string;
    messages: CoachChatMessage[];
    quota: CoachChatQuota;
  }) => void;
  syncingReal?: boolean;
  syncFeedback?: { tone: 'ok' | 'warn' | 'err'; text: string; actionLabel?: string } | null;
  onDismissSyncFeedback?: () => void;
}

function getOriginLabel(provider: ActivityRecord['originProvider'], locale: Locale): string {
  const map: Record<ActivityRecord['originProvider'], { zh: string; en: string }> = {
    icu_garmin: { zh: 'Garmin', en: 'Garmin' },
    icu_coros: { zh: 'COROS', en: 'COROS' },
    icu_wahoo: { zh: 'Wahoo', en: 'Wahoo' },
    icu_zwift: { zh: 'Zwift', en: 'Zwift' },
    fit_upload: { zh: '.FIT', en: '.FIT' },
    direct_api: { zh: '直连', en: 'Direct' },
    strava: { zh: 'Strava', en: 'Strava' },
    demo_seed: { zh: '示例', en: 'Sample' },
  };
  return map[provider]?.[locale] || (locale === 'en' ? 'Ride' : '骑行');
}

function translateSlotWeekdayEn(label: string): string {
  const map: Record<string, string> = {
    周一: 'Mon',
    周二: 'Tue',
    周三: 'Wed',
    周四: 'Thu',
    周五: 'Fri',
    周六: 'Sat',
    周日: 'Sun',
  };
  return map[label] || label;
}

function translateSlotSourceEn(label: string): string {
  const exact: Record<string, string> = {
    手动排课: 'Scheduled',
    自建课表: 'Custom',
    今日私教: 'Today Coach',
    动态调课: 'Adjusted',
    'ICU 日历': 'ICU Calendar',
    已排课表: 'Scheduled',
  };
  if (exact[label]) return exact[label];
  const wk = label.match(/(?:AI\s*)?(?:教练|私教|训练方案)\s*·\s*第\s*(\d+)\s*周/);
  if (wk) return `Coach Plan · Wk ${wk[1]}`;
  return label;
}

function translateSlotFocusEn(badge: string): string {
  const exact: Record<string, string> = {
    主动恢复排酸: 'Active Recovery',
    稳态有氧底座: 'Steady Aerobic Base',
    核心阈值建构: 'Core Threshold Build',
  };
  if (exact[badge]) return exact[badge];
  const lim = badge.replace(/^短板补强\s*·\s*/, '');
  const limMap: Record<string, string> = {
    冲刺爆发: 'Sprint',
    无氧能力: 'Anaerobic',
    VO2max: 'VO2max',
    乳酸阈值: 'Threshold',
    有氧耐久: 'Durability',
    爬坡能力: 'Climbing',
  };
  return limMap[lim] ? `Limiter Focus · ${limMap[lim]}` : badge;
}

function translateSlotCompletedNoteEn(note: string): string {
  const m1 = note.match(/^✓\s*今日「(.+)」已完成$/);
  if (m1) return `✓ Completed today: "${m1[1]}"`;
  const m2 = note.match(/^✓\s*今日已完成\s*(.+)\s*骑行$/);
  if (m2) return `✓ Completed ${m2[1]} ride today`;
  return note;
}

function translateSlotRationaleEn(text: string): string {
  if (!/[\u4e00-\u9fa5]/.test(text)) return text;
  let m = text.match(/今日已完成\s*([^\s（]+)（(\d+)\s*TSS），近\s*4\s*天累计\s*(\d+)\s*TSS/);
  if (m) {
    return `You logged ${m[1]} (${m[2]} TSS) today, bringing your 4-day load to ${m[3]} TSS. Tomorrow calls for an easy 45–60m Z1–Z2 spin to absorb the work without piling on fatigue.`;
  }
  m = text.match(/常规力量日（近\s*3\s*天已累积\s*(\d+)\s*TSS）/);
  if (m) {
    return `Scheduled strength day (${m[1]} TSS over the last 3 days). Keep it to 40–50m of easy high-cadence active recovery.`;
  }
  m = text.match(/近\s*3\s*天累计负荷达\s*(\d+)\s*TSS，按\s*(\d+)h/);
  if (m) {
    return `Acute 3-day load is ${m[1]} TSS. Respecting your ${m[2]}h hard-session spacing rule, prioritize easy aerobic recovery today to consolidate fitness.`;
  }
  m = text.match(/近\s*7\s*天已完成\s*(\d+)\s*次质量刺激（累计\s*(\d+)\s*TSS）/);
  if (m) {
    const dayWord = text.includes('明日') ? 'tomorrow' : 'today';
    return `${m[1]} quality sessions completed in the last 7 days (${m[2]} TSS). Staying within the 2-hard-days/week guardrails — steady Z2 endurance ${dayWord} builds your aerobic base.`;
  }
  m = text.match(/周末长有氧节奏与近\s*3\s*天\s*(\d+)\s*TSS/);
  if (m) {
    const dayWord = text.includes('明日') ? 'tomorrow' : 'today';
    return `Matching your weekend endurance rhythm (${m[1]} TSS over 3 days), steady Z2/tempo ${dayWord} boosts fat oxidation and durability.`;
  }
  m = text.match(/近\s*90\s*天周均\s*([\d.]+)h\s*底盘与第一短板「([^」]+)」/);
  if (m) {
    const limEnMap: Record<string, string> = {
      '冲刺爆发 (≤15s)': 'Sprint (≤15s)',
      '无氧能力 (30s–1m)': 'Anaerobic (30s–1m)',
      '最大摄氧 (5m VO2max)': '5m VO2max',
      '乳酸阈值 (FTP)': 'Threshold (FTP)',
      '有氧耐久 (抗衰减)': 'Durability',
      爬坡功重比: 'Climbing W/kg',
    };
    const limEn = limEnMap[m[2]] || m[2];
    const dayWord = text.includes('明日') ? 'tomorrow' : 'today';
    return `Based on your ${m[1]}h/wk 90-day base and #1 limiter (${limEn}), ${dayWord} is a great window for a targeted quality session.`;
  }
  m = text.match(/FTP\s*(\d+)W（([\d.]+)\s*W\/kg）/);
  if (m) {
    return `Matched to your current FTP ${m[1]}W (${m[2]} W/kg). Sync ride history to unlock dynamic 90-day limiter prescriptions.`;
  }
  return text;
}

export function DashboardView({
  authenticated,
  authLoading = false,
  profile,
  coachMemory,
  coachBrain,
  dismissedFatigueTriggerKeys = [],
  activeFatigueDowngrade = null,
  dismissedWeeklyReportWeeks = [],
  dismissedDailyReportSigs = [],
  wellnessRecent,
  riderPersona = null,
  annualVolume = null,
  onWellnessUpdated,
  activities,
  crossSportActivities = [],
  strengthActivities = [],
  scheduledWorkouts = [],
  activePlan = null,
  initialNutritionToday = null,
  initialCoachChat = null,
  nutritionGoal = 'maintain',
  customDeficitKcal = null,
  dynamicDeficitProtectQuality = true,
  stateHydratedFromNetwork = false,
  homepageReady = false,
  catalogWorkouts = [],
  localDevAvailable = false,
  icuConnected,
  icuSkippedStravaStubs = 0,
  icuZwiftDirectSync = null,
  icuGarminDirectSync = null,
  stravaConnected,
  featuredWorkout,
  totalCatalogCount = 956,
  onNavigate,
  onOpenCalendarDate,
  onOpenDailyReport,
  onDismissedDailySigsUpdated,
  onOpenWeeklyReport,
  onOpenYearlyReport,
  onDismissedWeeksUpdated,
  onOpenAuth,
  onOpenPro,
  onOpenFtpEstimator,
  onMemoryUpdated,
  onBrainUpdated,
  onSelectWorkout,
  onSelectActivity,
  onActivityUpdated,
  onStrengthActivitiesUpdated,
  onCrossSportActivitiesUpdated,
  onFatigueDowngradeUpdated,
  onQuickSyncConnected,
  onQuickSyncLocalDev,
  onUploadFit,
  onBatchUploadFiles,
  onOpenStubRescue,
  onCalendarChanged,
  onNutritionChanged,
  onNutritionTodayUpdated,
  onProfileUpdated,
  onPlanUpdated,
  onOpenFuelCabinet,
  onCoachChatUpdated,
  syncingReal = false,
  syncFeedback = null,
  onDismissSyncFeedback,
}: DashboardViewProps) {
  const { locale, isEn, pick } = useI18n();
  const [gelSpec] = useFuelingSpec();
  const todayYmd = getTodayYmdLocal();
  const [showAllActivities, setShowAllActivities] = useState(false);
  const [showWellnessModal, setShowWellnessModal] = useState(false);
  const [showAnnualShareModal, setShowAnnualShareModal] = useState(false);
  const [nutritionToday, setNutritionToday] = useState<DailyNutritionDashboard | null>(() => {
    if (!authenticated || !profile) return null;
    if (initialNutritionToday?.date === todayYmd && initialNutritionToday.budget) {
      return initialNutritionToday;
    }
    return offlineCache.readNutritionSync(profile.id, todayYmd, true)?.dashboard || null;
  });
  const [weeklyBanner, setWeeklyBanner] = useState<WeeklyReportBannerInfo | null>(null);
  const [dailyBanner, setDailyBanner] = useState<DailyReportBannerInfo | null>(null);
  const [localDismissedDailySigs, setLocalDismissedDailySigs] = useState<string[]>(() => {
    if (!profile) return [];
    try {
      const saved = JSON.parse(
        localStorage.getItem(`chub_dismissed_daily_reports_v1_${profile.id}`) || '[]'
      );
      return Array.isArray(saved) ? saved.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  });
  const [localDismissedWeeks, setLocalDismissedWeeks] = useState<string[]>(() => {
    if (!profile) return [];
    try {
      const saved = JSON.parse(
        localStorage.getItem(`chub_dismissed_weekly_reports_v1_${profile.id}`) || '[]'
      );
      return Array.isArray(saved) ? saved.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  });
  const [candidateIdx, setCandidateIdx] = useState(0);
  const [schedulingPersonalized, setSchedulingPersonalized] = useState(false);
  const [scheduleToast, setScheduleToast] = useState<string | null>(null);
  const safeActivities = useMemo(() => sanitizeClientActivities(activities), [activities]);
  const latestActivityId = safeActivities[0]?.id || '';
  const latestStrengthId = strengthActivities[0]?.id || '';

  const cachedRadarLimiter = useMemo(() => {
    if (!profile) return null;
    const cached = offlineCache.readRadarSync(profile.id, {
      gender: profile.gender,
      weightBand: 'ALL',
      ageGroup: 'ALL',
      province: '全国',
    });
    return cached?.report?.limiter
      ? { key: cached.report.limiter.key, label: cached.report.limiter.label }
      : null;
  }, [profile]);

  const [limiterInfo, setLimiterInfo] = useState<{
    key: HexagonDimensionKey;
    label: string;
  } | null>(cachedRadarLimiter);

  useEffect(() => {
    if (cachedRadarLimiter && !limiterInfo) {
      setLimiterInfo(cachedRadarLimiter);
    }
  }, [cachedRadarLimiter, limiterInfo]);

  const isPro = Boolean(
    profile && (profile.membership === 'pro' || profile.membership === 'pro_race')
  );

  // Phase 2 lazy fetch: only run after Homepage first screen settles, and skip if cachedRadarLimiter already exists
  useEffect(() => {
    if (!homepageReady || !authenticated || !profile || !isPro || cachedRadarLimiter) return;
    let cancelled = false;
    apiClient
      .getTrainingAudit30d()
      .then((res) => {
        if (!cancelled && res.audit.abilityProfile?.limiter) {
          setLimiterInfo({
            key: res.audit.abilityProfile.limiter.key,
            label: res.audit.abilityProfile.limiter.label,
          });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [homepageReady, authenticated, isPro, profile?.id, profile?.ftp, profile?.weightKg, latestActivityId, cachedRadarLimiter]);

  useEffect(() => {
    if (!authenticated || !profile) {
      setWeeklyBanner(null);
      setDailyBanner(null);
      return;
    }
    try {
      const lsKey = `chub_dismissed_weekly_reports_v1_${profile.id}`;
      const saved = JSON.parse(localStorage.getItem(lsKey) || '[]');
      if (Array.isArray(saved)) {
        setLocalDismissedWeeks(saved.filter((x): x is string => typeof x === 'string'));
      }
      const dKey = `chub_dismissed_daily_reports_v1_${profile.id}`;
      const dSaved = JSON.parse(localStorage.getItem(dKey) || '[]');
      if (Array.isArray(dSaved)) {
        setLocalDismissedDailySigs(dSaved.filter((x): x is string => typeof x === 'string'));
      }
    } catch {
      // ignore storage errors
    }
    if (!homepageReady) return;
    let cancelled = false;
    apiClient
      .getWeeklyReportBanner()
      .then((res) => {
        if (!cancelled) {
          setWeeklyBanner(res.banner);
          setDailyBanner(res.dailyBanner || null);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [homepageReady, authenticated, profile?.id, latestActivityId, latestStrengthId, safeActivities.length]);

  const showDailyBanner = useMemo(() => {
    if (!dailyBanner || !dailyBanner.shouldShow) return false;
    if (dismissedDailyReportSigs.includes(dailyBanner.dailySig)) return false;
    if (localDismissedDailySigs.includes(dailyBanner.dailySig)) return false;
    return true;
  }, [dailyBanner, dismissedDailyReportSigs, localDismissedDailySigs]);

  useEffect(() => {
    if (!showDailyBanner || !dailyBanner) return;
    analytics.track('daily_report_banner_impression', {
      date: dailyBanner.date,
      ridesCount: dailyBanner.ridesCount,
      totalTss: dailyBanner.totalTss,
    });
  }, [showDailyBanner, dailyBanner?.dailySig]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleDailyBannerAction = (action: 'open' | 'close') => {
    if (!dailyBanner || !profile) return;
    const sig = dailyBanner.dailySig;
    const nextLocal = Array.from(new Set([...localDismissedDailySigs, sig])).slice(-40);
    setLocalDismissedDailySigs(nextLocal);
    try {
      localStorage.setItem(
        `chub_dismissed_daily_reports_v1_${profile.id}`,
        JSON.stringify(nextLocal)
      );
    } catch {
      // ignore
    }
    const merged = Array.from(new Set([...dismissedDailyReportSigs, ...nextLocal])).slice(-40);
    onDismissedDailySigsUpdated?.(merged);
    analytics.track('daily_report_banner_action', {
      action,
      date: dailyBanner.date,
      ridesCount: dailyBanner.ridesCount,
    });
    void apiClient
      .dismissDailyReport(sig, action)
      .then((res) => {
        if (Array.isArray(res.dismissedDailyReportSigs)) {
          onDismissedDailySigsUpdated?.(res.dismissedDailyReportSigs);
        }
      })
      .catch(() => {});
    if (action === 'open') {
      onOpenDailyReport?.(dailyBanner.date);
    }
  };

  const showWeeklyBanner = useMemo(() => {
    if (!weeklyBanner || !weeklyBanner.shouldShow) return false;
    if (dismissedWeeklyReportWeeks.includes(weeklyBanner.weekKey)) return false;
    if (localDismissedWeeks.includes(weeklyBanner.weekKey)) return false;
    return true;
  }, [weeklyBanner, dismissedWeeklyReportWeeks, localDismissedWeeks]);

  useEffect(() => {
    if (!showWeeklyBanner || !weeklyBanner) return;
    analytics.track('weekly_report_banner_impression', {
      weekKey: weeklyBanner.weekKey,
      ridesCount: weeklyBanner.ridesCount,
      totalTss: weeklyBanner.totalTss,
    });
  }, [showWeeklyBanner, weeklyBanner?.weekKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleWeeklyBannerAction = (action: 'open' | 'close') => {
    if (!weeklyBanner || !profile) return;
    const wk = weeklyBanner.weekKey;
    const nextLocal = Array.from(new Set([...localDismissedWeeks, wk]));
    setLocalDismissedWeeks(nextLocal);
    try {
      localStorage.setItem(
        `chub_dismissed_weekly_reports_v1_${profile.id}`,
        JSON.stringify(nextLocal.slice(-104))
      );
    } catch {
      // ignore
    }
    const merged = Array.from(new Set([...dismissedWeeklyReportWeeks, ...nextLocal]));
    onDismissedWeeksUpdated?.(merged);
    analytics.track('weekly_report_banner_action', { action, weekKey: wk });
    void apiClient
      .dismissWeeklyReport(wk, action)
      .then((res) => {
        if (Array.isArray(res.dismissedWeeklyReportWeeks)) {
          onDismissedWeeksUpdated?.(res.dismissedWeeklyReportWeeks);
        }
      })
      .catch(() => {});
    if (action === 'open') {
      onOpenWeeklyReport?.(wk);
    }
  };

  // Hydrate nutritionToday synchronously from /api/state or offlineCache; only call /api/nutrition/day on midnight rollover or post-mount metric changes
  const nutritionParamSigRef = useRef<string | null>(null);
  const lastAppliedNutritionSigRef = useRef<string>('');
  useEffect(() => {
    if (!authenticated || !profile) {
      setNutritionToday(null);
      nutritionParamSigRef.current = null;
      lastAppliedNutritionSigRef.current = '';
      return;
    }
    if (initialNutritionToday?.date === todayYmd && initialNutritionToday.budget) {
      const incomingNutSig = `${initialNutritionToday.date}:${initialNutritionToday.consumed?.kcal ?? 0}:${(initialNutritionToday.meals || []).map((m) => m.id).join(',')}:${initialNutritionToday.budget.targetKcal}`;
      if (incomingNutSig !== lastAppliedNutritionSigRef.current) {
        lastAppliedNutritionSigRef.current = incomingNutSig;
        setNutritionToday(initialNutritionToday);
        offlineCache.saveNutrition(profile.id, todayYmd, true, initialNutritionToday);
      }
    } else {
      const cached = offlineCache.readNutritionSync(profile.id, todayYmd, true)?.dashboard || null;
      if (cached) {
        setNutritionToday((prev) => (prev?.date === todayYmd ? prev : cached));
      }
    }

    if (!stateHydratedFromNetwork) {
      return;
    }

    const nextSig = `${profile.id}:${todayYmd}:${profile.weightKg}:${profile.ftp}:${profile.gender}:${latestActivityId}`;
    const prevSig = nutritionParamSigRef.current;
    nutritionParamSigRef.current = nextSig;

    const alreadyFreshFromState =
      initialNutritionToday?.date === todayYmd && Boolean(initialNutritionToday.budget);
    if ((prevSig === null || prevSig === nextSig) && alreadyFreshFromState) {
      return;
    }

    let cancelled = false;
    apiClient
      .getNutritionDay(todayYmd, 0, 0, true)
      .then((res) => {
        if (!cancelled) {
          setNutritionToday(res.dashboard);
          offlineCache.saveNutrition(profile.id, todayYmd, true, res.dashboard);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [authenticated, stateHydratedFromNetwork, profile?.id, profile?.weightKg, profile?.ftp, profile?.gender, latestActivityId, todayYmd, initialNutritionToday]);

  // Zero-jump deterministic client kcal preview when localStorage has no entry for today yet (e.g. 00:01 AM rollover)
  const fallbackKcalPreview = useMemo(() => {
    if (!authenticated || !profile) return null;
    const weight = Math.max(38, Number(profile.weightKg) || 65);
    const ftpVal = Math.max(80, Number(profile.ftp) || 200);
    const bmrNeat = Math.round(weight * (profile.gender === 'M' ? 31 : 29));
    const todayRides = safeActivities.filter((a) => a.date === todayYmd);
    let rideKj = todayRides.reduce((sum, a) => sum + (a.workKj || 0), 0);
    let isQualityDay = todayRides.some((a) => a.countsAsQuality || a.movingSec >= 5400);
    if (todayRides.length === 0) {
      const appliedPlan = activePlan?.appliedToCalendar === true ? activePlan : null;
      const planDay = appliedPlan?.days.find((d) => d.date === todayYmd) || null;
      const schedToday = (scheduledWorkouts || []).filter(
        (s) => s && s.date === todayYmd && s.status !== 'skipped'
      );
      if (planDay && planDay.dayType !== 'rest' && (planDay.nutrition?.trainingKj || 0) > 0) {
        rideKj = Math.round(planDay.nutrition.trainingKj || 0);
        isQualityDay = planDay.dayType === 'quality' || planDay.dayType === 'long';
      } else if (schedToday.length > 0) {
        for (const item of schedToday) {
          const durSec = item.workout?.duration_seconds || 3600;
          const npPct = item.workout?.normalized_power_pct || 0.7;
          rideKj += Math.round((ftpVal * npPct * durSec) / 1000);
          if (npPct >= 0.8 || durSec >= 5400) isQualityDay = true;
        }
      }
    }
    const rideKcal = Math.round(rideKj * 1.05);
    let delta =
      nutritionGoal === 'fat_loss'
        ? customDeficitKcal ?? -350
        : nutritionGoal === 'performance'
          ? customDeficitKcal ?? 150
          : 0;
    if (nutritionGoal === 'fat_loss' && dynamicDeficitProtectQuality !== false && isQualityDay && delta < -150) {
      delta = -150;
    }
    const targetKcal = Math.max(1200, bmrNeat + rideKcal + delta);
    return {
      targetKcal,
      consumedKcal: 0,
      remainingKcal: targetKcal,
    };
  }, [
    authenticated,
    profile,
    safeActivities,
    todayYmd,
    activePlan,
    scheduledWorkouts,
    nutritionGoal,
    customDeficitKcal,
    dynamicDeficitProtectQuality,
  ]);

  const workoutSlot = useMemo(() => {
    if (!authenticated || !profile) return null;
    return resolveDashboardWorkoutSlot({
      todayYmd,
      isPro,
      profile,
      activities: safeActivities,
      strengthActivities,
      scheduledWorkouts,
      activePlan,
      coachMemory,
      coachBrain,
      catalogWorkouts: catalogWorkouts.length > 0 ? catalogWorkouts : featuredWorkout ? [featuredWorkout] : [],
      limiterKey: limiterInfo?.key || null,
      limiterLabel: limiterInfo?.label || null,
    });
  }, [
    authenticated,
    profile,
    todayYmd,
    isPro,
    safeActivities,
    strengthActivities,
    scheduledWorkouts,
    activePlan,
    coachMemory,
    coachBrain,
    catalogWorkouts,
    featuredWorkout,
    limiterInfo,
  ]);

  const handleSchedulePersonalized = async (workout: Workout, dateYmd: string, rationale: string) => {
    if (!profile) return;
    setSchedulingPersonalized(true);
    setScheduleToast(null);
    try {
      const schedRes = await apiClient.scheduleCalendarItem({
        date: dateYmd,
        source: 'today_coach',
        workout,
        workoutId: workout.id,
        title: workout.name,
        notes: rationale.slice(0, 200),
      });
      const existingEventId = schedRes.existingEventId || schedRes.item?.icuSyncedWorkoutId || undefined;
      analytics.track('calendar_schedule_workout', {
        workoutId: workout.id,
        date: dateYmd,
        surface: 'dashboard_personalized_card',
        deduplicated: Boolean(schedRes.deduplicated),
      });
      if (icuConnected) {
        try {
          const { syncToIntervals } = await import('../services/intervalsSync');
          await syncToIntervals(workout, profile.ftp, dateYmd, true, existingEventId);
          setScheduleToast(
            schedRes.deduplicated
              ? pick(`当日已排入，已更新 ICU ✓`, `Updated ${dateYmd.slice(5)} on ICU ✓`)
              : isEn
                ? `Scheduled for ${dateYmd.slice(5)} & synced to ICU ✓`
                : `已排入 ${dateYmd.slice(5)} 日历并同步 ICU ✓`
          );
        } catch {
          setScheduleToast(
            isEn ? `Scheduled for ${dateYmd.slice(5)}` : `已排入 ${dateYmd.slice(5)} 日历`
          );
        }
      } else {
        setScheduleToast(
          schedRes.deduplicated
            ? pick('✓ 当日已排入', '✓ Already scheduled')
            : isEn
              ? `Scheduled for ${dateYmd.slice(5)} ✓`
              : `已排入 ${dateYmd.slice(5)} 日历 ✓`
        );
      }
      onCalendarChanged?.();
    } catch (err: any) {
      setScheduleToast(err?.message || pick('排入日历失败', 'Failed to schedule workout.'));
    } finally {
      setSchedulingPersonalized(false);
    }
  };

  if (authLoading) {
    return (
      <div className="skeleton-surface space-y-6" aria-busy="true" inert aria-hidden="true">
        <div className="skeleton-block h-8 w-64" />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 sm:gap-5">
          {Array.from({ length: 4 }, (_, idx) => (
            <div key={idx} className="bg-white rounded-[20px] p-5 sm:p-6 space-y-3">
              <div className="skeleton-block h-3.5 w-16" />
              <div className="skeleton-block h-7 w-24" />
              <div className="skeleton-block h-3 w-20" />
            </div>
          ))}
        </div>
        <div className="bg-white rounded-[20px] p-6 space-y-4">
          <div className="skeleton-block h-5 w-32" />
          <div className="skeleton-block h-10 w-full rounded-xl" />
        </div>
      </div>
    );
  }

  // ── Guest Welcome View ──────────────────────────────────
  if (!authenticated || !profile) {
    return (
      <div className="space-y-6">
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
          <div className="lg:col-span-7 bg-white rounded-[20px] p-7 sm:p-10 flex flex-col justify-between gap-7">
            <div className="space-y-3">
              <h1 className="font-editorial text-2xl sm:text-4xl font-bold text-[#18181B] leading-tight">
                {pick('个人骑行功率实验室', 'Personal Power Lab')}
              </h1>
              <p className="text-sm text-[#71717A] leading-relaxed max-w-lg">
                {isEn
                  ? `${totalCatalogCount.toLocaleString()} structured power workouts free to browse and export to your head unit. Connect Intervals.icu / Strava or drop .FIT files for your 6-dimension Power Radar, training calendar, and personalized training plans.`
                  : `${totalCatalogCount.toLocaleString()} 节结构化功率课表免费浏览与码表导出；连接 Intervals.icu / Strava 或导入 .fit 查看能力雷达、训练日历与私教定制计划。`}
              </p>
            </div>

            <div className="flex items-center gap-3 flex-wrap">
              <button
                type="button"
                onClick={onOpenAuth}
                className="btn-primary px-5 py-2.5 rounded-[10px] text-[13px] font-medium"
              >
                {pick('登录同步骑行数据', 'Sign in & Sync Rides')}
              </button>
              <button
                type="button"
                onClick={() => onNavigate('library')}
                className="btn-surface px-4 py-2.5 rounded-[10px] text-[13px] font-medium num-tabular"
              >
                {isEn
                  ? `Browse ${totalCatalogCount.toLocaleString()} Workouts →`
                  : `浏览 ${totalCatalogCount.toLocaleString()} 节课表 →`}
              </button>
            </div>
          </div>

          <div className="lg:col-span-5 flex flex-col">
            {featuredWorkout && (
              <div
                onClick={() => {
                  analytics.track('dashboard_featured_workout_click', { workoutId: featuredWorkout.id });
                  if (onSelectWorkout) onSelectWorkout(featuredWorkout);
                  else onNavigate('library');
                }}
                className="bg-white rounded-[20px] p-6 flex-1 flex flex-col justify-between gap-5 cursor-pointer group"
              >
                <div className="space-y-3">
                  <div className="flex items-center justify-between text-xs text-[#A1A1AA]">
                    <span>{pick('精选课表', 'Featured Workout')}</span>
                    <span className="text-[#71717A] num-tabular">
                      {formatDuration(featuredWorkout.duration_seconds, locale)} · {Math.round(featuredWorkout.normalized_power_pct * 100)}% FTP
                    </span>
                  </div>
                  <h3 className="text-base font-semibold text-[#18181B] group-hover:text-[#D94E1F] transition-colors truncate">
                    {localizeWorkoutName(featuredWorkout.name, locale)}
                  </h3>
                  <WorkoutBarChart workout={featuredWorkout} compact height={76} ftp={200} />
                </div>

                <div className="flex items-center justify-end text-xs">
                  <span className="text-[#18181B] font-medium">{pick('详情 →', 'Details →')}</span>
                </div>
              </div>
            )}
          </div>
        </section>
      </div>
    );
  }

  // ── Authenticated Personal Dashboard ────────────────────
  const annualActivities = safeActivities.filter(
    (a) => a && a.date && diffDaysYmd(todayYmd, a.date) >= 0 && diffDaysYmd(todayYmd, a.date) < 365
  );
  const computedAnnualHours =
    Math.round((annualActivities.reduce((s, a) => s + (a.movingSec || 0), 0) / 3600) * 10) / 10;
  const computedAnnualDist = Math.round(
    annualActivities.reduce((s, a) => s + (a.distanceKm || 0), 0)
  );
  const computedAnnualElev = Math.round(
    annualActivities.reduce((s, a) => s + (a.elevationM || 0), 0)
  );
  // Prefer full server 365d summary when localStorage shell only holds 40 recent activities before network hydration
  const useServerAnnual = Boolean(
    annualVolume && annualVolume.count > annualActivities.length
  );
  const displayAnnualHours = (
    useServerAnnual ? annualVolume!.hours : computedAnnualHours
  ).toFixed(1);
  const displayAnnualDist = useServerAnnual ? annualVolume!.distKm : computedAnnualDist;
  const displayAnnualElev = useServerAnnual ? annualVolume!.elevM : computedAnnualElev;
  const hasAnnualVolume = (useServerAnnual ? annualVolume!.count : annualActivities.length) > 0;
  const curYearNum = Number(todayYmd.slice(0, 4)) || 2026;
  const curMonthNum = Number(todayYmd.slice(5, 7)) || 1;
  const curYearRideCount = safeActivities.filter((a) => a?.date?.startsWith(`${curYearNum}-`)).length;
  const prevYearHasRides =
    safeActivities.some((a) => a?.date?.startsWith(`${curYearNum - 1}-`)) ||
    (annualVolume ? annualVolume.count > curYearRideCount : false);
  const defaultAnnualReportYear =
    (curMonthNum === 1 && (prevYearHasRides || curYearRideCount === 0)) ||
    (curYearRideCount === 0 && prevYearHasRides)
      ? curYearNum - 1
      : curYearNum;

  const wKg = ((Number(profile.ftp) || 200) / Math.max(40, Number(profile.weightKg) || 65)).toFixed(2);
  const visibleActivities = showAllActivities ? safeActivities : safeActivities.slice(0, 8);
  const hasSourceOrRides = safeActivities.length > 0 || icuConnected || stravaConnected;

  const wellnessList = Array.isArray(wellnessRecent) ? wellnessRecent : [];
  const recoveryCap = computeRecoveryCapacityProfile(
    safeActivities,
    todayYmd,
    profile.ftp,
    wellnessList
  );
  const loadMetrics = recoveryCap.load;
  const latestBiometricSnap = [...wellnessList]
    .filter(
      (w) =>
        w &&
        w.date &&
        diffDaysYmd(todayYmd, w.date) >= 0 &&
        diffDaysYmd(todayYmd, w.date) <= 2 &&
        ((typeof w.hrv === 'number' && w.hrv > 0) ||
          (typeof w.sleepHours === 'number' && w.sleepHours > 0) ||
          (typeof w.restingHr === 'number' && w.restingHr > 0))
    )
    .sort((a, b) => b.date.localeCompare(a.date))[0];

  const hrv7dVals = wellnessList
    .filter((w) => w && typeof w.hrv === 'number' && w.hrv > 0 && diffDaysYmd(todayYmd, w.date) <= 10)
    .map((w) => w.hrv as number);
  const avgHrv7d =
    hrv7dVals.length >= 3 ? hrv7dVals.reduce((s, v) => s + v, 0) / hrv7dVals.length : null;
  const rhr7dVals = wellnessList
    .filter(
      (w) =>
        w &&
        typeof w.restingHr === 'number' &&
        w.restingHr > 0 &&
        diffDaysYmd(todayYmd, w.date) <= 10
    )
    .map((w) => w.restingHr as number);
  const avgRhr7d =
    rhr7dVals.length >= 3 ? rhr7dVals.reduce((s, v) => s + v, 0) / rhr7dVals.length : null;

  const hrvSuppressed = Boolean(
    latestBiometricSnap?.hrv && avgHrv7d && latestBiometricSnap.hrv < avgHrv7d * 0.84
  );
  const rhrElevated = Boolean(
    latestBiometricSnap?.restingHr && avgRhr7d && latestBiometricSnap.restingHr >= avgRhr7d + 6
  );
  const sleepShort = Boolean(
    typeof latestBiometricSnap?.sleepHours === 'number' &&
      latestBiometricSnap.sleepHours > 0 &&
      latestBiometricSnap.sleepHours < 5.8
  );

  const hadHardRideWithin36h = safeActivities.some(
    (a) =>
      a &&
      a.date &&
      diffDaysYmd(todayYmd, a.date) >= 0 &&
      diffDaysYmd(todayYmd, a.date) <= 1 &&
      (a.countsAsQuality || (a.intensityFactor || 0) >= 0.84 || (a.tss || 0) >= 110)
  );
  const needsRecovery =
    recoveryCap.readinessZone === 'high_fatigue' || hrvSuppressed || rhrElevated || sleepShort;
  const canPushIntensity =
    !needsRecovery &&
    !hadHardRideWithin36h &&
    (recoveryCap.readinessZone === 'fresh' ||
      (recoveryCap.readinessZone === 'neutral' && loadMetrics.tsb >= -6)) &&
    (!latestBiometricSnap?.sleepHours || latestBiometricSnap.sleepHours >= 6.5);

  const hasStatusSignal = Boolean(latestBiometricSnap || loadMetrics.hasEnoughLoadHistory);
  // Concrete cycling readiness action instead of vague "状态正常"
  const statusHeadline = !hasStatusSignal
    ? '—'
    : needsRecovery
      ? pick('建议休整', 'Rest / Easy')
      : canPushIntensity
        ? pick('可上强度', 'Interval Ready')
        : pick('适合有氧', 'Aerobic Z2');

  // Primary hero metric when biometrics exist (HRV -> Sleep -> RHR), remaining biometrics go in subline
  let heroBiometricVal: string | null = null;
  let heroBiometricUnit: string | null = null;
  const subBiometricParts: string[] = [];
  if (typeof latestBiometricSnap?.hrv === 'number' && latestBiometricSnap.hrv > 0) {
    heroBiometricVal = `HRV ${Math.round(latestBiometricSnap.hrv)}`;
    heroBiometricUnit = 'ms';
  }
  if (typeof latestBiometricSnap?.sleepHours === 'number' && latestBiometricSnap.sleepHours > 0) {
    const sh = Math.round(latestBiometricSnap.sleepHours * 10) / 10;
    if (!heroBiometricVal) {
      heroBiometricVal = `${sh}`;
      heroBiometricUnit = pick('h 睡眠', 'h sleep');
    } else {
      subBiometricParts.push(pick(`睡 ${sh}h`, `Sleep ${sh}h`));
    }
  }
  if (typeof latestBiometricSnap?.restingHr === 'number' && latestBiometricSnap.restingHr > 0) {
    const rhr = Math.round(latestBiometricSnap.restingHr);
    if (!heroBiometricVal) {
      heroBiometricVal = `${rhr}`;
      heroBiometricUnit = pick('bpm 静息', 'bpm RHR');
    } else {
      subBiometricParts.push(pick(`静息 ${rhr}`, `RHR ${rhr}`));
    }
  }
  const hasAnyBiometric = Boolean(heroBiometricVal);
  if (hasAnyBiometric && subBiometricParts.length === 0 && loadMetrics.hasEnoughLoadHistory) {
    subBiometricParts.push(
      `CTL ${loadMetrics.ctl} · TSB ${loadMetrics.tsb >= 0 ? `+${loadMetrics.tsb}` : loadMetrics.tsb}`
    );
  }
  const showWellnessLoadSubline =
    loadMetrics.hasEnoughLoadHistory && safeActivities.length < 5 && loadMetrics.tss3d === 0;

  const cachedRadarReport = !riderPersona
    ? offlineCache.readRadarSync(profile.id, {
        gender: profile.gender || 'ALL',
        weightBand: 'ALL',
        ageGroup: 'ALL',
        province: '全国',
      })?.report || null
    : null;
  const effectivePersona: RiderPersonaPreview | null =
    riderPersona ||
    (cachedRadarReport
      ? {
          riderType: cachedRadarReport.riderType,
          riderTypeEn: cachedRadarReport.riderTypeEn,
          overallPercentile: cachedRadarReport.overallPercentile,
          overallScore: cachedRadarReport.overallScore,
          strengthKey: cachedRadarReport.strength.key,
          limiterKey: cachedRadarReport.limiter.key,
        }
      : null);

  return (
    <div className="space-y-6">
      {/* Editorial Welcome Greeting + Clear 12-Month Volume & 1-Tap Share Card */}
      <section className="pt-0.5">
        <h1 className="font-editorial text-xl sm:text-2xl md:text-[28px] font-bold text-[#18181B] leading-snug">
          {isEn
            ? `Welcome back to CyclingHub, ${profile.nickname}`
            : `${profile.nickname}，欢迎来到骑行实验室`}
        </h1>
        {hasAnnualVolume && (
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[#8A8A93] num-tabular">
            <span>
              {isEn
                ? `Past year · Time ${displayAnnualHours}h · Distance ${displayAnnualDist.toLocaleString()} km · Elevation ${displayAnnualElev.toLocaleString()}m`
                : `近一年 · 运动时长 ${displayAnnualHours}h · 距离 ${displayAnnualDist.toLocaleString()} km · 爬升 ${displayAnnualElev.toLocaleString()}m`}
            </span>
            {onOpenYearlyReport && (
              <button
                type="button"
                onClick={() => {
                  analytics.track('periodic_review_entry_open', {
                    period: 'yearly',
                    year: defaultAnnualReportYear,
                    source: 'dashboard_hero',
                  });
                  onOpenYearlyReport(defaultAnnualReportYear);
                }}
                className="inline-flex items-center gap-0.5 text-[#D94E1F] hover:text-[#C24116] font-medium transition-colors"
              >
                {pick(`${defaultAnnualReportYear} 年度战报 ↗`, `${defaultAnnualReportYear} Review ↗`)}
              </button>
            )}
          </div>
        )}
      </section>

      {/* Post-Ride Today Daily Report Instant-Dismiss Push Banner (Prioritized above Weekly) */}
      {showDailyBanner && dailyBanner && (
        <section
          aria-label={isEn ? 'Today daily training report' : '今日训练日报已生成'}
          className="bg-white rounded-[18px] px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3.5 border border-[#ECECE8]"
        >
          <div className="flex items-center gap-3 min-w-0">
            <span className="w-2 h-2 rounded-full bg-[#D94E1F] shrink-0" aria-hidden="true" />
            <div className="min-w-0 flex flex-col sm:flex-row sm:items-baseline gap-1 sm:gap-3">
              <span className="text-sm font-semibold text-[#18181B] shrink-0">
                {dailyBanner.ridesCount >= 2
                  ? pick(`今日双练/多场日报已生成`, `${dailyBanner.ridesCount}-Ride Daily Report Ready`)
                  : pick('今日训练日报已生成', 'Daily Report Ready')}
              </span>
              <span className="text-xs sm:text-[13px] text-[#52525B] num-tabular truncate">
                {[
                  dailyBanner.ridesCount > 0
                    ? pick(`${dailyBanner.ridesCount} 场`, `${dailyBanner.ridesCount} ride${dailyBanner.ridesCount === 1 ? '' : 's'}`)
                    : null,
                  dailyBanner.durationSec >= 3600
                    ? `${(dailyBanner.durationSec / 3600).toFixed(1)}h`
                    : `${Math.round(dailyBanner.durationSec / 60)}m`,
                  dailyBanner.topWinBadgeZh || dailyBanner.topWinBadgeEn
                    ? isEn
                      ? `★ ${dailyBanner.topWinBadgeEn}`
                      : `★ ${dailyBanner.topWinBadgeZh}`
                    : dailyBanner.maxNpWatts
                      ? `NP ${dailyBanner.maxNpWatts}W`
                      : null,
                  dailyBanner.totalTss > 0 ? `${dailyBanner.totalTss} TSS` : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => handleDailyBannerAction('open')}
              className="btn-primary h-8 px-3.5 rounded-[10px] text-xs font-semibold whitespace-nowrap"
            >
              {pick('查看日报 →', 'View Daily →')}
            </button>
            <button
              type="button"
              onClick={() => handleDailyBannerAction('close')}
              aria-label={pick('关闭今日日报推送', 'Dismiss daily report')}
              className="h-8 w-8 rounded-[10px] flex items-center justify-center text-[#A1A1AA] hover:text-[#18181B] hover:bg-[#F7F7F5] transition-colors text-sm"
            >
              ✕
            </button>
          </div>
        </section>
      )}

      {/* Weekly Report Instant-Dismiss Push Banner */}
      {showWeeklyBanner && weeklyBanner && (
        <section
          aria-label={isEn ? weeklyBanner.labelEn : weeklyBanner.labelZh}
          className="bg-white rounded-[18px] px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3.5 border border-[#ECECE8]"
        >
          <div className="flex items-center gap-3 min-w-0">
            <span className="w-2 h-2 rounded-full bg-[#D94E1F] shrink-0" aria-hidden="true" />
            <div className="min-w-0 flex flex-col sm:flex-row sm:items-baseline gap-1 sm:gap-3">
              <span className="text-sm font-semibold text-[#18181B] num-tabular shrink-0">
                {isEn ? weeklyBanner.labelEn : weeklyBanner.labelZh}
              </span>
              <span className="text-xs sm:text-[13px] text-[#52525B] num-tabular truncate">
                {[
                  weeklyBanner.ridesCount > 0
                    ? isEn
                      ? `${weeklyBanner.ridesCount} ride${weeklyBanner.ridesCount === 1 ? '' : 's'}`
                      : `${weeklyBanner.ridesCount} 场骑行`
                    : weeklyBanner.strengthCount > 0
                      ? isEn
                        ? `${weeklyBanner.strengthCount} strength`
                        : `${weeklyBanner.strengthCount} 次力量`
                      : null,
                  weeklyBanner.durationSec > 0 ? `${(weeklyBanner.durationSec / 3600).toFixed(1)}h` : null,
                  weeklyBanner.totalTss > 0 ? `${weeklyBanner.totalTss} TSS` : null,
                  weeklyBanner.totalPlannedCount > 0
                    ? isEn
                      ? `Plan ${weeklyBanner.completedPlannedCount}/${weeklyBanner.totalPlannedCount}`
                      : `课表达成 ${weeklyBanner.completedPlannedCount}/${weeklyBanner.totalPlannedCount}`
                    : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => handleWeeklyBannerAction('open')}
              className="btn-primary h-8 px-3.5 rounded-[10px] text-xs font-semibold whitespace-nowrap"
            >
              {pick('查看周报 →', 'View Report →')}
            </button>
            <button
              type="button"
              onClick={() => handleWeeklyBannerAction('close')}
              aria-label={pick('关闭周报推送', 'Dismiss weekly report')}
              className="h-8 w-8 rounded-[10px] flex items-center justify-center text-[#A1A1AA] hover:text-[#18181B] hover:bg-[#F7F7F5] transition-colors text-sm"
            >
              ✕
            </button>
          </div>
        </section>
      )}

      {/* 4 Airy Borderless KPI Tiles */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-4 sm:gap-5">
        <button
          type="button"
          onClick={() => (onOpenFtpEstimator ? onOpenFtpEstimator() : undefined)}
          className="text-left bg-white hover:bg-[#FCFCFA] rounded-[20px] p-5 sm:p-6 flex flex-col justify-between transition-colors group"
        >
          <div className="flex items-center justify-between gap-1 w-full">
            <span className="text-xs text-[#A1A1AA]">{pick('功体比 · FTP', 'W/kg · FTP')}</span>
            {onOpenFtpEstimator && (
              <span className="text-[11px] text-[#A1A1AA] group-hover:text-[#18181B] transition-colors">
                {pick('估算 ↗', 'eFTP ↗')}
              </span>
            )}
          </div>
          <div className="mt-3 flex items-baseline gap-1">
            <span className="text-2xl sm:text-[28px] font-bold text-[#18181B] num-tabular leading-none">{wKg}</span>
            <span className="text-xs text-[#8A8A93]">W/kg</span>
          </div>
          <div className="text-xs text-[#A1A1AA] mt-2 num-tabular truncate">
            {profile.ftp}W · {profile.weightKg}kg
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            analytics.track('dashboard_kpi_click', {
              card: 'body_status',
              hasBiometrics: hasAnyBiometric,
              hasLoad: loadMetrics.hasEnoughLoadHistory,
            });
            setShowWellnessModal(true);
          }}
          className="text-left bg-white hover:bg-[#FCFCFA] rounded-[20px] p-5 sm:p-6 flex flex-col justify-between transition-colors group"
        >
          <div className="flex items-center justify-between gap-1 w-full">
            <span className="text-xs text-[#A1A1AA]">{pick('今日状态', 'Body Status')}</span>
            <span className="text-[11px] text-[#A1A1AA] group-hover:text-[#18181B] transition-colors">
              {hasAnyBiometric || loadMetrics.hasEnoughLoadHistory
                ? pick('详情 ↗', 'Details ↗')
                : pick('记录 ↗', 'Log ↗')}
            </span>
          </div>
          {hasAnyBiometric ? (
            <div className="mt-3 flex items-baseline gap-1.5 min-w-0 flex-wrap">
              <span className="text-2xl sm:text-[26px] font-bold text-[#18181B] num-tabular leading-none">
                {heroBiometricVal}
              </span>
              {heroBiometricUnit && (
                <span className="text-xs text-[#8A8A93]">{heroBiometricUnit}</span>
              )}
              <span
                className={`px-1.5 py-0.5 rounded-md text-[10.5px] font-medium ${
                  needsRecovery
                    ? 'bg-[#FFF4F0] text-[#D94E1F]'
                    : 'bg-[#F4F4F0] text-[#52525B]'
                }`}
              >
                {statusHeadline}
              </span>
            </div>
          ) : (
            <div className="mt-3 flex items-baseline gap-1.5 min-w-0">
              <span
                className={`text-xl sm:text-[23px] font-bold leading-tight truncate ${
                  needsRecovery && hasStatusSignal ? 'text-[#D94E1F]' : 'text-[#18181B]'
                }`}
              >
                {statusHeadline}
              </span>
              {loadMetrics.hasEnoughLoadHistory && (
                <span className="text-xs text-[#8A8A93] num-tabular shrink-0">
                  TSB {loadMetrics.tsb >= 0 ? `+${loadMetrics.tsb}` : loadMetrics.tsb}
                </span>
              )}
            </div>
          )}
          <div className="text-xs text-[#A1A1AA] mt-2 num-tabular truncate">
            {hasAnyBiometric
              ? subBiometricParts.join(' · ')
              : loadMetrics.hasEnoughLoadHistory
                ? showWellnessLoadSubline
                  ? `CTL ${loadMetrics.ctl} · ATL ${loadMetrics.atl}`
                  : isEn
                    ? `CTL ${loadMetrics.ctl} · 3d ${loadMetrics.tss3d} TSS`
                    : `CTL ${loadMetrics.ctl} · 近3日 ${loadMetrics.tss3d} TSS`
                : pick('HRV · 睡眠 · 静息心率', 'HRV · Sleep · Resting HR')}
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            if (nutritionToday) {
              analytics.track('dashboard_nutrition_card_click', {
                targetKcal: nutritionToday.budget.targetKcal,
                consumedKcal: nutritionToday.consumed.kcal,
                remainingKcal: nutritionToday.remaining.kcal,
                goal: nutritionToday.budget.goal,
              });
            }
            onNavigate('nutrition');
          }}
          className="text-left bg-white hover:bg-[#FCFCFA] rounded-[20px] p-5 sm:p-6 flex flex-col justify-between transition-colors group"
        >
          <div className="flex items-center justify-between gap-1 w-full">
            <span className="text-xs text-[#A1A1AA]">{pick('今日热量', 'Calories Today')}</span>
            <span className="text-[11px] text-[#A1A1AA] group-hover:text-[#18181B] transition-colors">
              {pick('记餐 ↗', 'Log ↗')}
            </span>
          </div>
          {(() => {
            const targetKcal = nutritionToday?.budget.targetKcal ?? fallbackKcalPreview?.targetKcal;
            const consumedKcal = nutritionToday?.consumed.kcal ?? fallbackKcalPreview?.consumedKcal ?? 0;
            const remainingKcal = nutritionToday?.remaining.kcal ?? fallbackKcalPreview?.remainingKcal;
            if (targetKcal === undefined || remainingKcal === undefined) {
              return (
                <>
                  <div className="mt-3 text-xl font-bold text-[#18181B] num-tabular">— kcal</div>
                  <div className="text-xs text-[#A1A1AA] mt-2">
                    {pick('点击记录饮食', 'Tap to log meals')}
                  </div>
                </>
              );
            }
            return (
              <>
                <div className="mt-3 flex items-baseline gap-1 num-tabular">
                  <span
                    className={`text-2xl sm:text-[28px] font-bold leading-none ${
                      remainingKcal < 0 ? 'text-[#D94E1F]' : 'text-[#18181B]'
                    }`}
                  >
                    {remainingKcal >= 0
                      ? remainingKcal.toLocaleString()
                      : `+${Math.abs(remainingKcal).toLocaleString()}`}
                  </span>
                  <span className="text-xs text-[#8A8A93]">
                    {remainingKcal >= 0 ? pick('余', 'left') : pick('超', 'over')}
                  </span>
                </div>
                <div className="text-xs text-[#A1A1AA] mt-2 num-tabular truncate">
                  {isEn
                    ? `${consumedKcal} / ${targetKcal} kcal`
                    : `已吃 ${consumedKcal} / ${targetKcal} kcal`}
                  {nutritionToday &&
                  nutritionToday.dayActivities.length === 0 &&
                  nutritionToday.plannedRideEstimate &&
                  !nutritionToday.plannedRideEstimate.included
                    ? pick(' · 待骑未计入', ' · Ride pending')
                    : ''}
                </div>
              </>
            );
          })()}
        </button>

        <button
          type="button"
          onClick={() => {
            analytics.track('dashboard_kpi_click', { card: hasSourceOrRides ? 'radar' : 'sync_connect' });
            onNavigate(hasSourceOrRides ? 'radar' : 'connections');
          }}
          className="text-left bg-white hover:bg-[#FCFCFA] rounded-[20px] p-5 sm:p-6 flex flex-col justify-between transition-colors group"
        >
          <div className="flex items-center justify-between gap-1 w-full">
            <span className="text-xs text-[#A1A1AA]">
              {hasSourceOrRides
                ? pick('能力雷达', 'Power Radar')
                : pick('平台同步', 'Data Sync')}
            </span>
            <span className="text-[11px] text-[#A1A1AA] group-hover:text-[#18181B] transition-colors">
              {hasSourceOrRides ? pick('查看 ↗', 'View ↗') : pick('连接 ↗', 'Connect ↗')}
            </span>
          </div>
          {hasSourceOrRides ? (
            effectivePersona && safeActivities.length > 0 ? (
              <>
                <div className="mt-3 text-lg sm:text-[22px] font-bold text-[#18181B] leading-tight truncate">
                  {translateRiderType(
                    effectivePersona.riderType,
                    effectivePersona.riderTypeEn,
                    locale
                  )}
                </div>
                <div className="text-xs text-[#A1A1AA] mt-2 num-tabular truncate">
                  {(() => {
                    const strengthShort = getDimensionLabel(
                      effectivePersona.strengthKey,
                      locale,
                      true
                    );
                    const limiterShort = getDimensionLabel(
                      effectivePersona.limiterKey,
                      locale,
                      true
                    );
                    const pctVal =
                      Math.round(Number(effectivePersona.overallPercentile || 0) * 10) / 10;
                    if (isEn) {
                      const topPct = Math.max(
                        1,
                        Math.min(99, Math.round((100 - pctVal) * 10) / 10)
                      );
                      return isPro
                        ? `Top ${topPct}% · ${strengthShort} / ${limiterShort}`
                        : `Top ${topPct}% · Best: ${strengthShort}`;
                    }
                    return isPro
                      ? `超越 ${pctVal}% · 强项${strengthShort} · 短板${limiterShort}`
                      : `超越 ${pctVal}% · 强项${strengthShort}`;
                  })()}
                </div>
              </>
            ) : (
              <>
                <div className="mt-3 text-base font-semibold text-[#18181B]">
                  {pick('六维车手画像', 'Rider Archetype')}
                </div>
                <div className="text-xs text-[#A1A1AA] mt-2 truncate">
                  {pick('冲刺 · 无氧 · 摄氧 · 阈值 · 耐力 · 爬坡', 'Sprint · VO2 · Threshold · Climb')}
                </div>
              </>
            )
          ) : (
            <>
              <div className="mt-3 text-base font-semibold text-[#18181B]">
                {pick('未绑数据源', 'No Source')}
              </div>
              <div className="text-xs text-[#A1A1AA] mt-2 truncate">ICU / Strava / .FIT</div>
            </>
          )}
        </button>
      </section>

      {/* 4-Week / Active Plan Check-In Progress Strip (inline 3s post-ride check-in) */}
      <BlockCheckinStrip
        profile={profile}
        activePlan={activePlan}
        activities={safeActivities}
        todayYmd={getTodayYmdLocal()}
        surface="dashboard"
        onActivityUpdated={onActivityUpdated}
        onBrainUpdated={onBrainUpdated}
        onSelectActivity={onSelectActivity}
        onOpenCalendar={(focusDate) =>
          onOpenCalendarDate ? onOpenCalendarDate(focusDate) : onNavigate('calendar')
        }
        onOpenPlan={() => onNavigate('plan')}
        onOpenPro={(trigger) => onOpenPro(trigger)}
      />

      {/* Proactive Daily AI Coach Conversation + 1-Sentence Nutrition Auto-Logger */}
      <TodayCoachCard
        profile={profile}
        activities={safeActivities}
        crossSportActivities={crossSportActivities}
        strengthActivities={strengthActivities}
        scheduledWorkouts={scheduledWorkouts}
        activePlan={activePlan}
        nutritionToday={nutritionToday}
        initialCoachChat={initialCoachChat}
        stateHydratedFromNetwork={stateHydratedFromNetwork}
        wellnessRecent={wellnessRecent}
        coachMemory={coachMemory}
        coachBrain={coachBrain}
        dismissedFatigueTriggerKeys={dismissedFatigueTriggerKeys}
        activeFatigueDowngrade={activeFatigueDowngrade}
        icuConnected={icuConnected}
        stravaConnected={stravaConnected}
        todayYmd={todayYmd}
        onOpenPro={onOpenPro}
        onSelectWorkout={onSelectWorkout}
        onMemoryUpdated={onMemoryUpdated}
        onBrainUpdated={onBrainUpdated}
        onActivityUpdated={onActivityUpdated}
        onStrengthActivitiesUpdated={onStrengthActivitiesUpdated}
        onCrossSportActivitiesUpdated={onCrossSportActivitiesUpdated}
        onFatigueDowngradeUpdated={onFatigueDowngradeUpdated}
        onNutritionUpdated={(dash) => {
          const dashSig = `${dash.date || todayYmd}:${dash.consumed?.kcal ?? 0}:${(dash.meals || []).map((m) => m.id).join(',')}:${dash.budget?.targetKcal ?? 0}`;
          lastAppliedNutritionSigRef.current = dashSig;
          setNutritionToday(dash);
          offlineCache.saveNutrition(profile.id, dash.date || todayYmd, true, dash);
          onNutritionTodayUpdated?.(dash);
          onNutritionChanged?.();
        }}
        onCoachChatUpdated={onCoachChatUpdated}
        onGoConnect={() => onNavigate('connections')}
        onGoCalendar={(focusDate) =>
          onOpenCalendarDate ? onOpenCalendarDate(focusDate) : onNavigate('calendar')
        }
        onGoNutrition={() => onNavigate('nutrition')}
        onOpenFuelCabinet={onOpenFuelCabinet || (() => onNavigate('nutrition'))}
        onGoPlan={() => onNavigate('plan')}
        onCalendarChanged={onCalendarChanged}
        onProfileUpdated={onProfileUpdated}
        onPlanUpdated={onPlanUpdated}
      />

      {/* Main 2-Column Editorial Split */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-8 bg-white rounded-[20px] p-6 sm:p-7">
          <div className="flex items-center justify-between gap-3 pb-4 border-b border-[#F2F2EE]">
            <div className="flex items-center gap-3 flex-wrap">
              <h2 className="text-base font-semibold text-[#18181B] tracking-tight">
                {pick('最近骑行', 'Recent Rides')}
              </h2>
              {(stravaConnected || safeActivities.some((a) => a.isStravaDerived || a.stravaActivityId)) && (
                <PoweredByStravaBadge compact />
              )}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {(icuConnected || stravaConnected) && onQuickSyncConnected && (
                <button
                  type="button"
                  disabled={syncingReal}
                  onClick={onQuickSyncConnected}
                  className="btn-surface h-8 px-3.5 rounded-[9px] text-xs font-medium disabled:opacity-50"
                >
                  {syncingReal ? pick('同步中…', 'Syncing…') : pick('同步', 'Sync')}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  analytics.track('dashboard_import_fit_click');
                  onNavigate('connections');
                }}
                className="h-8 px-2.5 text-xs text-[#71717A] hover:text-[#18181B] transition-colors"
              >
                + .FIT
              </button>
            </div>
          </div>

          {syncFeedback && (
            <div
              className={`mt-3.5 px-3.5 py-2.5 rounded-[12px] text-xs leading-relaxed flex items-start justify-between gap-2.5 ${
                syncFeedback.tone === 'err'
                  ? 'bg-[#FEF2F2] text-[#991B1B]'
                  : syncFeedback.tone === 'warn'
                    ? 'bg-[#FAF6F2] text-[#52525B]'
                    : 'bg-[#F7F7F5] text-[#52525B]'
              }`}
            >
              <div className="flex items-start gap-2 min-w-0">
                <span
                  className={`w-1.5 h-1.5 rounded-full mt-1.5 shrink-0 ${
                    syncFeedback.tone === 'err'
                      ? 'bg-[#DC2626]'
                      : syncFeedback.tone === 'warn'
                        ? 'bg-[#D94E1F]'
                        : 'bg-[#16A34A]'
                  }`}
                />
                <span>
                  {syncFeedback.text}
                  {syncFeedback.actionLabel && (
                    <button
                      type="button"
                      onClick={() => onNavigate('connections')}
                      className="ml-1.5 font-semibold text-[#D94E1F] hover:underline"
                    >
                      {syncFeedback.actionLabel} →
                    </button>
                  )}
                </span>
              </div>
              {onDismissSyncFeedback && (
                <button
                  type="button"
                  onClick={onDismissSyncFeedback}
                  aria-label={pick('关闭同步提示', 'Dismiss sync notice')}
                  className="text-[#A1A1AA] hover:text-[#52525B] shrink-0 px-1"
                >
                  ×
                </button>
              )}
            </div>
          )}

          {safeActivities.length === 0 ? (
            icuConnected && icuSkippedStravaStubs > 0 ? (
              <div className="pt-4">
                <Suspense fallback={null}>
                  <StravaStubNoticeCard
                    skippedStravaStubs={icuSkippedStravaStubs}
                    surface="dashboard"
                    embedded
                    zwiftDirectSync={icuZwiftDirectSync}
                    garminDirectSync={icuGarminDirectSync}
                    syncing={syncingReal}
                    onResync={onQuickSyncConnected}
                    onTriggerUpload={onUploadFit}
                    onBatchUploadFiles={onBatchUploadFiles}
                    onGoConnections={() => onNavigate('connections')}
                  />
                </Suspense>
              </div>
            ) : (
              <div className="py-12 text-center space-y-4">
                <div className="text-sm font-medium text-[#71717A]">
                  {pick('尚未同步骑行记录', 'No rides synced yet')}
                </div>
                <div className="flex items-center justify-center gap-2.5 flex-wrap">
                  {localDevAvailable && onQuickSyncLocalDev && (
                    <button
                      type="button"
                      disabled={syncingReal}
                      onClick={onQuickSyncLocalDev}
                      className="btn-primary px-4 py-2 rounded-[10px] text-xs font-medium disabled:opacity-50"
                    >
                      {syncingReal
                        ? pick('同步中…', 'Syncing…')
                        : pick('一键同步真实数据', 'Quick Sync Data')}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onNavigate('connections')}
                    className="btn-surface px-4 py-2 rounded-[10px] text-xs font-medium"
                  >
                    {pick('连接数据源 / 导入 .FIT', 'Connect Source / Import .FIT')}
                  </button>
                </div>
              </div>
            )
          ) : (
            <>
              {shouldShowPartialStravaStubNotice({
                icuConnected,
                stravaConnected,
                validRides: safeActivities.length,
                skippedStravaStubs: icuSkippedStravaStubs,
              }) && (
                <div className="pt-3">
                  <Suspense fallback={null}>
                    <StravaStubPartialNoticeBar
                      userId={profile.id}
                      validRides={safeActivities.length}
                      skippedStravaStubs={icuSkippedStravaStubs}
                      surface="dashboard"
                      onOpenRescue={onOpenStubRescue}
                      onUploadFit={() => (onUploadFit ? onUploadFit() : onNavigate('connections'))}
                    />
                  </Suspense>
                </div>
              )}
              <div className="divide-y divide-[#F2F2EE]">
                {visibleActivities.map((act) => {
                  const rideWins = detectRideExecutionWins(act, safeActivities, profile.ftp).wins.slice(0, 1);
                  return (
                  <div
                    key={act.id}
                    onClick={() => onSelectActivity?.(act)}
                    className="py-4 px-2 -mx-2 rounded-xl cursor-pointer hover:bg-[#FAFAFA] transition-colors group flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center gap-2 min-w-0 flex-wrap">
                        {act.countsAsQuality && (
                          <span
                            className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] shrink-0"
                            title={pick('质量课', 'Quality session')}
                          />
                        )}
                        <span className="text-sm font-semibold text-[#18181B] group-hover:text-[#D94E1F] transition-colors truncate max-w-full">
                          {act.name}
                        </span>
                        {rideWins.map((w) => (
                          <span
                            key={w.id}
                            title={isEn ? w.praiseEn : w.praiseZh}
                            className={`px-2 py-0.5 rounded-md text-[10.5px] font-medium num-tabular shrink-0 ${
                              w.tone === 'gold'
                                ? 'bg-[#FFF6ED] text-[#C2410C]'
                                : 'bg-[#EEFDF3] text-[#15803D]'
                            }`}
                          >
                            {w.tone === 'gold' ? '★ ' : '✦ '}
                            {isEn ? w.badgeEn : w.badgeZh}
                          </span>
                        ))}
                      </div>
                      <div className="text-xs text-[#71717A] flex items-center gap-x-2.5 gap-y-0.5 flex-wrap num-tabular">
                        <span className="text-[#A1A1AA]">{(act.date || '').slice(5)}</span>
                        <span>{formatDuration(act.movingSec || 0, locale)}</span>
                        <span>{act.distanceKm ?? 0}km</span>
                        <span>↗{act.elevationM ?? 0}m</span>
                        {act.npWatts > 0 ? (
                          <>
                            <span className="text-[#18181B] font-medium">{Math.round(act.npWatts)}W NP</span>
                            <span>{Math.round(act.tss || 0)} TSS</span>
                          </>
                        ) : act.avgHr ? (
                          <span>{act.avgHr} bpm</span>
                        ) : null}
                        <span className="text-[#A1A1AA]">· {getOriginLabel(act.originProvider, locale)}</span>
                      </div>
                    </div>

                    <div className="flex items-center gap-3 shrink-0">
                      {act.stravaActivityId && (
                        <span
                          onClickCapture={() =>
                            analytics.trackImmediate('view_on_strava_click', {
                              activityId: act.id,
                              surface: 'dashboard',
                            })
                          }
                        >
                          <ViewOnStravaLink activityId={act.stravaActivityId} stopPropagation />
                        </span>
                      )}
                      <span className="text-[#D4D4D8] group-hover:text-[#18181B] transition-colors text-sm">›</span>
                    </div>
                  </div>
                  );
                })}
              </div>
              {safeActivities.length > 8 && (
                <div className="pt-4 border-t border-[#F2F2EE] text-center">
                  <button
                    type="button"
                    onClick={() => {
                      analytics.track('dashboard_activities_expand', {
                        expanded: !showAllActivities,
                        totalRides: safeActivities.length,
                      });
                      setShowAllActivities((v) => !v);
                    }}
                    className="btn-surface px-4 py-1.5 rounded-[9px] text-xs font-medium num-tabular"
                  >
                    {showAllActivities
                      ? pick('收起', 'Show less')
                      : isEn
                        ? `View all ${safeActivities.length} rides`
                        : `查看全部 ${safeActivities.length} 场`}
                  </button>
                </div>
              )}
            </>
          )}
        </div>

        {/* Right: Calendar-Scheduled Workout First, else Pro Personalized Prescription (Pro-Gated for Free) */}
        <div className="lg:col-span-4">
          {workoutSlot?.kind === 'scheduled' ? (() => {
            const slotFueling = calculateOnBikeFueling({
              workout: workoutSlot.workout,
              ftp: profile.ftp,
              weightKg: profile.weightKg,
              gelSpec,
              locale,
            });
            return (
            <div className="bg-white rounded-[20px] p-6 space-y-3.5">
              {workoutSlot.todayCompletedNote && (
                <div className="text-[11px] font-medium text-[#15803D]">
                  {isEn
                    ? translateSlotCompletedNoteEn(workoutSlot.todayCompletedNote)
                    : workoutSlot.todayCompletedNote}
                </div>
              )}

              <div className="flex items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="font-semibold text-[#18181B]">
                    {workoutSlot.isToday
                      ? pick('今日已排课表', 'Scheduled Today')
                      : workoutSlot.isTomorrow
                        ? pick('明日已排课表', 'Scheduled Tomorrow')
                        : isEn
                          ? `Scheduled · ${workoutSlot.date.slice(5)} ${translateSlotWeekdayEn(workoutSlot.weekdayLabel)}`
                          : `已排课表 · ${workoutSlot.date.slice(5)} ${workoutSlot.weekdayLabel}`}
                  </span>
                  {workoutSlot.status === 'completed' ? (
                    workoutSlot.completedActivity && onSelectActivity ? (
                      <button
                        type="button"
                        onClick={() => onSelectActivity(workoutSlot.completedActivity!)}
                        className="px-2 py-0.5 rounded-md bg-[#EEFDF3] text-[#15803D] hover:bg-[#DCFCE7] text-[10.5px] font-medium num-tabular truncate transition-colors"
                      >
                        {pick('✓ 已完成', '✓ Completed')} ·{' '}
                        {formatDuration(workoutSlot.completedActivity.movingSec || 0, locale)}
                        {workoutSlot.completedActivity.tss > 0
                          ? ` · ${Math.round(workoutSlot.completedActivity.tss)} TSS`
                          : ''}
                      </button>
                    ) : (
                      <span className="px-2 py-0.5 rounded-md bg-[#EEFDF3] text-[#15803D] text-[10.5px] font-medium num-tabular truncate">
                        {pick('✓ 已完成', '✓ Completed')}
                        {workoutSlot.completedActivity
                          ? ` · ${formatDuration(workoutSlot.completedActivity.movingSec || 0, locale)}${
                              workoutSlot.completedActivity.tss > 0
                                ? ` · ${Math.round(workoutSlot.completedActivity.tss)} TSS`
                                : ''
                            }`
                          : ''}
                      </span>
                    )
                  ) : (
                    <span className="px-1.5 py-0.5 rounded bg-[#F4F4F0] text-[#52525B] text-[10.5px] truncate">
                      {isEn
                        ? translateSlotSourceEn(workoutSlot.sourceLabel)
                        : workoutSlot.sourceLabel}
                    </span>
                  )}
                </div>
                <span className="text-[#71717A] num-tabular shrink-0">
                  {formatDuration(workoutSlot.workout.duration_seconds, locale)} ·{' '}
                  {Math.round(workoutSlot.workout.normalized_power_pct * 100)}% FTP
                </span>
              </div>

              <h3 className="text-base font-semibold text-[#18181B] leading-snug line-clamp-2">
                {workoutSlot.title}
              </h3>

              {workoutSlot.purpose && (
                <p className="text-xs text-[#71717A] leading-relaxed line-clamp-2">
                  {workoutSlot.purpose}
                </p>
              )}

              <button
                type="button"
                onClick={() =>
                  onSelectWorkout
                    ? onSelectWorkout(workoutSlot.workout, workoutSlot.date)
                    : onNavigate('calendar')
                }
                className="block w-full text-left"
              >
                <WorkoutBarChart workout={workoutSlot.workout} compact height={76} ftp={profile.ftp} />
              </button>

              {slotFueling.showOnCard && (
                <div className="inline-flex items-center gap-1.5 rounded-lg bg-[#F7F7F5] px-2.5 py-1 text-[11.5px] font-medium text-[#52525B] num-tabular">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] shrink-0" />
                  <span>{slotFueling.cardLabel}</span>
                </div>
              )}

              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() =>
                    onSelectWorkout
                      ? onSelectWorkout(workoutSlot.workout, workoutSlot.date)
                      : onNavigate('calendar')
                  }
                  className="btn-surface flex-1 py-2 rounded-[10px] text-xs font-medium"
                >
                  {pick('查看 / 同步码表', 'View / Send to Device')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    analytics.track('dashboard_slot_go_calendar', { date: workoutSlot.date });
                    onNavigate('calendar');
                  }}
                  className="px-3 py-2 text-xs text-[#71717A] hover:text-[#18181B] shrink-0"
                >
                  {pick('打开日历 →', 'Calendar →')}
                </button>
              </div>
            </div>
            );
          })() : workoutSlot?.kind === 'personalized' && workoutSlot.candidates.length > 0 ? (
            (() => {
              const activeWorkout =
                workoutSlot.candidates[candidateIdx % workoutSlot.candidates.length];
              const slotFueling = calculateOnBikeFueling({
                workout: activeWorkout,
                ftp: profile.ftp,
                weightKg: profile.weightKg,
                gelSpec,
                locale,
              });
              return (
                <div className="bg-white rounded-[20px] p-6 space-y-3.5">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                      <span className="font-semibold text-[#18181B]">
                        {workoutSlot.isToday
                          ? pick('今日个性化课表', 'Today’s Pick')
                          : workoutSlot.isTomorrow
                            ? pick('明日个性化课表', 'Tomorrow’s Pick')
                            : isEn
                              ? `${translateSlotWeekdayEn(workoutSlot.weekdayLabel)} (${workoutSlot.date.slice(5)}) Pick`
                              : `${workoutSlot.weekdayLabel} (${workoutSlot.date.slice(5)}) 课表`}
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-[#FFF4F0] text-[#D94E1F] text-[10.5px] font-medium truncate">
                        {isEn
                          ? translateSlotFocusEn(workoutSlot.focusBadge)
                          : workoutSlot.focusBadge}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span className="text-[#71717A] num-tabular">
                        {formatDuration(activeWorkout.duration_seconds, locale)} ·{' '}
                        {Math.round(activeWorkout.normalized_power_pct * 100)}% FTP
                      </span>
                      {workoutSlot.candidates.length > 1 && (
                        <button
                          type="button"
                          onClick={() => {
                            const nextIdx = (candidateIdx + 1) % workoutSlot.candidates.length;
                            analytics.track('dashboard_workout_swap', {
                              nextIdx,
                              workoutId: workoutSlot.candidates[nextIdx]?.id,
                              focusBadge: workoutSlot.focusBadge,
                            });
                            setCandidateIdx((i) => i + 1);
                          }}
                          title={pick('切换备选个性化课表', 'Next recommended workout')}
                          aria-label={pick('切换备选个性化课表', 'Next recommended workout')}
                          className="w-6 h-6 rounded-md hover:bg-[#F4F4F0] text-[#71717A] hover:text-[#18181B] flex items-center justify-center"
                        >
                          ↻
                        </button>
                      )}
                    </div>
                  </div>

                  <h3 className="text-base font-semibold text-[#18181B] leading-snug line-clamp-2">
                    {localizeWorkoutName(activeWorkout.name, locale)}
                  </h3>

                  <p className="text-xs text-[#71717A] leading-relaxed">
                    {isEn
                      ? translateSlotRationaleEn(workoutSlot.rationale)
                      : workoutSlot.rationale}
                  </p>

                  <button
                    type="button"
                    onClick={() =>
                      onSelectWorkout
                        ? onSelectWorkout(activeWorkout, workoutSlot.date)
                        : onNavigate('library')
                    }
                    className="block w-full text-left"
                  >
                    <WorkoutBarChart workout={activeWorkout} compact height={76} ftp={profile.ftp} />
                  </button>

                  {slotFueling.showOnCard && (
                    <div className="inline-flex items-center gap-1.5 rounded-lg bg-[#F7F7F5] px-2.5 py-1 text-[11.5px] font-medium text-[#52525B] num-tabular">
                      <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] shrink-0" />
                      <span>{slotFueling.cardLabel}</span>
                    </div>
                  )}

                  {scheduleToast && (
                    <div className="text-[11px] font-medium text-[#15803D]">{scheduleToast}</div>
                  )}

                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      disabled={schedulingPersonalized}
                      onClick={() =>
                        handleSchedulePersonalized(
                          activeWorkout,
                          workoutSlot.date,
                          workoutSlot.rationale
                        )
                      }
                      className="btn-primary flex-1 py-2 rounded-[10px] text-xs font-medium disabled:opacity-50"
                    >
                      {schedulingPersonalized
                        ? pick('排课中…', 'Scheduling…')
                        : workoutSlot.isToday
                          ? pick('排入今日日历', 'Add to Today')
                          : workoutSlot.isTomorrow
                            ? pick('排入明日日历', 'Add to Tomorrow')
                            : isEn
                              ? `Add to ${translateSlotWeekdayEn(workoutSlot.weekdayLabel)} (${workoutSlot.date.slice(5)})`
                              : `排入${workoutSlot.weekdayLabel} (${workoutSlot.date.slice(5)})`}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onSelectWorkout
                          ? onSelectWorkout(activeWorkout, workoutSlot.date)
                          : onNavigate('library')
                      }
                      className="btn-surface px-3.5 py-2 rounded-[10px] text-xs font-medium shrink-0"
                    >
                      {pick('查看 / 导出', 'View / Export')}
                    </button>
                  </div>
                </div>
              );
            })()
          ) : workoutSlot?.kind === 'pro_locked' ? (
            <div className="bg-white rounded-[20px] p-6 space-y-3.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-[#18181B]">
                  {pick('个性化每日课表', 'Daily Adaptive Workout')}
                </span>
                <span className="px-2 py-0.5 rounded-md bg-[#FFF4F0] text-[#D94E1F] text-[10.5px] font-semibold">
                  PRO
                </span>
              </div>

              <h3 className="text-base font-semibold text-[#18181B] leading-snug">
                {pick('按近期疲劳与 90 天短板智能排课', 'Matched to Acute Fatigue & 90d Limiters')}
              </h3>

              <p className="text-xs text-[#71717A] leading-relaxed">
                {workoutSlot.syncedRideCount > 0
                  ? isEn
                    ? `${workoutSlot.syncedRideCount} rides synced. Upgrade to Pro for daily workouts tailored to your 7-day recovery and 90-day 6-dimension limiter. Workouts scheduled on your calendar or imported from ICU always appear here.`
                    : `已读取你 ${workoutSlot.syncedRideCount} 场骑行记录；升级 Pro 后每日自动结合近 7 天恢复度与 90 天六维短板推荐最合适的训练课。若你已在日历排课或导入 ICU 日历，此处会直接展示已安排课程。`
                  : pick(
                      '升级 Pro 解锁基于近 90 天训练量、恢复状态与六维短板的每日个性化推课；你也可以从免费课表库自选排入日历，已排课程会直接在此展示。',
                      'Upgrade to Pro for daily workout picks built from your 90-day load, recovery, and 6-dimension limiters — or schedule any free library workout onto your calendar to see it here.'
                    )}
              </p>

              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => onOpenPro('dashboard_personalized_workout')}
                  className="btn-primary flex-1 py-2 rounded-[10px] text-xs font-medium"
                >
                  {pick('Pro 解锁个性化课表', 'Unlock Daily Picks (Pro)')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    analytics.track('dashboard_slot_go_library');
                    onNavigate('library');
                  }}
                  className="btn-surface px-3.5 py-2 rounded-[10px] text-xs font-medium num-tabular shrink-0"
                >
                  {isEn ? `Library (${totalCatalogCount}) →` : `课表库 (${totalCatalogCount}) →`}
                </button>
              </div>
            </div>
          ) : null}
        </div>
      </section>

      {showWellnessModal && (
        <Suspense fallback={null}>
          <WellnessStatusModal
            open={showWellnessModal}
            todayYmd={todayYmd}
            wellnessRecent={wellnessList}
            load={loadMetrics}
            statusLabel={statusHeadline === '—' ? pick('待记录', 'Pending') : statusHeadline}
            statusWarn={needsRecovery && hasStatusSignal}
            onClose={() => setShowWellnessModal(false)}
            onWellnessUpdated={onWellnessUpdated}
          />
        </Suspense>
      )}

      {showAnnualShareModal && (
        <Suspense fallback={null}>
          <AnnualShareModal
            open={showAnnualShareModal}
            todayYmd={todayYmd}
            profile={profile}
            annualActivities={annualActivities.length > 0 ? annualActivities : safeActivities}
            annualVolume={annualVolume}
            riderPersona={effectivePersona}
            onClose={() => setShowAnnualShareModal(false)}
          />
        </Suspense>
      )}
    </div>
  );
}
