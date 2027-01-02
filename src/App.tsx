import { useState, useMemo, useEffect, useLayoutEffect, useCallback, useRef, Suspense } from 'react';
import type {
  ActivityRecord,
  AppRoute,
  AthleteProfile,
  CoachBrainState,
  CoachMemoryProfile,
  CustomFuelProduct,
  HexagonDimensionKey,
  PeriodicReviewPeriod,
  TrainingPlan,
  Workout,
} from './types';
import { lazyWithRetry } from './utils/lazyWithRetry';
import {
  checkForAppUpdate,
  consumePendingAppUpdateNavigation,
  dismissAppUpdateBanner,
  subscribeAppUpdateAvailable,
  triggerImmediateAppRefresh,
} from './utils/appVersionGuard';
import { dispatchExternalCoachPrompt } from './utils/coachExternalDispatch';
import { ErrorBoundary } from './components/ErrorBoundary';
import { useIntervalsOAuth } from './hooks/useIntervalsOAuth';
import { useFavorites } from './hooks/useFavorites';
import { useCustomWorkouts } from './hooks/useCustomWorkouts';
import { useFuelPantry } from './hooks/useFuelPantry';
import { usePullToRefresh, type PullToRefreshOutcome } from './hooks/usePullToRefresh';
import {
  loadWorkoutCatalogIndex,
  readCachedCatalogIndexOnly,
} from './services/workoutCatalog';
import { analytics } from './services/analytics';
import { applyRouteSeoMeta } from './utils/seoMeta';
import { offlineCache, sanitizeClientAppState } from './services/offlineCache';
import { apiClient, type AuthUserInfo, type ClientAppState, type ServerHealth } from './services/apiClient';
import { applyServerRegionHint, useI18n } from './i18n';
import { LocaleSwitcher } from './components/LocaleSwitcher';
import { DashboardView } from './components/DashboardView';
import type { PendingProCheckout } from './components/ProUpgradeDialog';
import { PoweredByStravaBadge } from './components/StravaBrand';
import type {
  BatchUploadDispatchOptions,
  BatchUploadDispatchResult,
} from './components/StravaStubNoticeCard';
import { runBatchFitUpload } from './utils/batchFitUpload';

const PENDING_PRO_STORAGE_KEY = 'cycling_hub_pending_pro_v1';

const OAuthCallback = lazyWithRetry(() =>
  import('./components/OAuthCallback').then((m) => ({ default: m.OAuthCallback }))
);
const PrivacyView = lazyWithRetry(() =>
  import('./components/PrivacyView').then((m) => ({ default: m.PrivacyView }))
);
const ProUpgradeDialog = lazyWithRetry(() =>
  import('./components/ProUpgradeDialog').then((m) => ({ default: m.ProUpgradeDialog }))
);
const WorkoutLibraryView = lazyWithRetry(() =>
  import('./components/WorkoutLibraryView').then((m) => ({ default: m.WorkoutLibraryView }))
);

const IcuStubRescueDialog = lazyWithRetry(() =>
  import('./components/StravaStubNoticeCard').then((m) => ({ default: m.IcuStubRescueDialog }))
);
import { PullToRefreshIndicator } from './components/PullToRefreshIndicator';

const WorkoutModal = lazyWithRetry(() =>
  import('./components/WorkoutModal').then((m) => ({ default: m.WorkoutModal }))
);
const AuthModal = lazyWithRetry(() =>
  import('./components/AuthModal').then((m) => ({ default: m.AuthModal }))
);

const CustomWorkoutForm = lazyWithRetry(() =>
  import('./components/CustomWorkoutForm').then((m) => ({ default: m.CustomWorkoutForm }))
);
const HexagonRadarView = lazyWithRetry(() =>
  import('./components/HexagonRadarView').then((m) => ({ default: m.HexagonRadarView }))
);
const CalendarHubView = lazyWithRetry(() =>
  import('./components/CalendarHubView').then((m) => ({ default: m.CalendarHubView }))
);
const ConnectionsView = lazyWithRetry(() =>
  import('./components/ConnectionsView').then((m) => ({ default: m.ConnectionsView }))
);
const NutritionView = lazyWithRetry(() =>
  import('./components/NutritionView').then((m) => ({ default: m.NutritionView }))
);
const GelPantryPlannerCard = lazyWithRetry(() =>
  import('./components/GelPantryPlannerCard').then((m) => ({ default: m.GelPantryPlannerCard }))
);
const ActivityDetailModal = lazyWithRetry(() =>
  import('./components/ActivityDetailModal').then((m) => ({ default: m.ActivityDetailModal }))
);
const FtpEstimatorModal = lazyWithRetry(() =>
  import('./components/FtpEstimatorModal').then((m) => ({ default: m.FtpEstimatorModal }))
);

const FALLBACK_FEATURED_WORKOUT: Workout = {
  id: 'builtin-sweetspot-3x12',
  name: '甜区巡航 3×12分钟',
  description: '高效提升有氧底盘与乳酸阈值的经典甜区组，适合周中 60 分钟高质量训练。',
  category: 'Sweet Spot',
  source: 'CyclingHub',
  sportType: 'Ride',
  tags: ['sweetspot', 'threshold'],
  author: 'CyclingHub',
  duration_seconds: 3600,
  normalized_power_pct: 0.84,
  blocks: [
    { type: 'Warmup', duration: 600, powerLow: 0.5, powerHigh: 0.75 },
    { type: 'SteadyState', duration: 720, power: 0.9 },
    { type: 'SteadyState', duration: 240, power: 0.55 },
    { type: 'SteadyState', duration: 720, power: 0.9 },
    { type: 'SteadyState', duration: 240, power: 0.55 },
    { type: 'SteadyState', duration: 720, power: 0.91 },
    { type: 'Cooldown', duration: 360, powerLow: 0.65, powerHigh: 0.45 },
  ],
  raw_zwo_file: '',
};

const ROUTE_TO_PATH: Record<AppRoute, string> = {
  dashboard: '/',
  library: '/library',
  radar: '/radar',
  calendar: '/calendar',
  plan: '/plan',
  nutrition: '/nutrition',
  connections: '/connections',
  privacy: '/privacy',
};

function pathToRoute(pathname: string): AppRoute {
  if (pathname.startsWith('/library')) return 'library';
  if (pathname.startsWith('/radar')) return 'radar';
  if (pathname.startsWith('/calendar')) return 'calendar';
  if (pathname.startsWith('/plan')) return 'plan';
  if (pathname.startsWith('/nutrition')) return 'nutrition';
  if (pathname.startsWith('/connections')) return 'connections';
  if (pathname.startsWith('/privacy')) return 'privacy';
  return 'dashboard';
}

const NAV_ITEMS: Array<{ route: AppRoute; labelZh: string; labelEn: string; shortZh: string; shortEn: string }> = [
  { route: 'dashboard', labelZh: '总览', labelEn: 'Dashboard', shortZh: '总览', shortEn: 'Home' },
  { route: 'library', labelZh: '课表库', labelEn: 'Workouts', shortZh: '课表', shortEn: 'Library' },
  { route: 'radar', labelZh: '能力雷达', labelEn: 'Power Profile', shortZh: '雷达', shortEn: 'Radar' },
  { route: 'calendar', labelZh: '日历', labelEn: 'Calendar', shortZh: '日历', shortEn: 'Plan' },
  { route: 'nutrition', labelZh: '营养', labelEn: 'Fueling', shortZh: '营养', shortEn: 'Fuel' },
  { route: 'connections', labelZh: '连接中心', labelEn: 'Connections', shortZh: '连接', shortEn: 'Sync' },
];

function NavTabIcon({ route, active }: { route: AppRoute; active: boolean }) {
  const stroke = active ? '#D94E1F' : 'currentColor';
  switch (route) {
    case 'dashboard':
      return (
        <svg viewBox="0 0 20 20" className="w-[18px] h-[18px]" fill="none" stroke={stroke} strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="2.75" y="2.75" width="6" height="6" rx="1.4" />
          <rect x="11.25" y="2.75" width="6" height="6" rx="1.4" />
          <rect x="2.75" y="11.25" width="6" height="6" rx="1.4" />
          <path d="M11.5 15.5l2-2.5 1.8 1.4 2.2-3" />
        </svg>
      );
    case 'library':
      return (
        <svg viewBox="0 0 20 20" className="w-[18px] h-[18px]" fill="none" stroke={stroke} strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3.5 15.5V11M7.8 15.5V7.5M12.2 15.5V4.5M16.5 15.5V9" />
        </svg>
      );
    case 'radar':
      return (
        <svg viewBox="0 0 20 20" className="w-[18px] h-[18px]" fill="none" stroke={stroke} strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <polygon points="10,2.4 16.6,6.2 16.6,13.8 10,17.6 3.4,13.8 3.4,6.2" />
          <circle cx="10" cy="10" r="1.4" fill={stroke} stroke="none" />
        </svg>
      );
    case 'calendar':
    case 'plan':
      return (
        <svg viewBox="0 0 20 20" className="w-[18px] h-[18px]" fill="none" stroke={stroke} strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="4" width="14" height="13" rx="2" />
          <path d="M3 8h14M7 2.5v3M13 2.5v3M7 12l2 2 4-4" />
        </svg>
      );
    case 'nutrition':
      return (
        <svg viewBox="0 0 20 20" className="w-[18px] h-[18px]" fill="none" stroke={stroke} strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M11.2 2.8L5.2 11h4.6l-1 6.2L14.8 9h-4.6l1-6.2Z" />
        </svg>
      );
    default:
      return (
        <svg viewBox="0 0 20 20" className="w-[18px] h-[18px]" fill="none" stroke={stroke} strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M8.2 11.8l3.6-3.6M6.4 13.6l-1.5 1.5a2.8 2.8 0 0 1-4-4l1.5-1.5" transform="translate(2 -1)" />
          <path d="M11.6 6.4l1.5-1.5a2.8 2.8 0 0 1 4 4l-1.5 1.5" transform="translate(-1 1)" />
        </svg>
      );
  }
}

function PageRouteSkeleton() {
  return (
    <div className="skeleton-surface space-y-5" aria-busy="true" inert aria-hidden="true">
      <div className="bg-white rounded-[20px] p-6 space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div className="skeleton-block h-6 w-44" />
          <div className="skeleton-block h-8 w-24 rounded-[10px]" />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-1">
          <div className="skeleton-block h-24 rounded-2xl" />
          <div className="skeleton-block h-24 rounded-2xl" />
          <div className="skeleton-block h-24 rounded-2xl" />
        </div>
      </div>
      <div className="bg-white rounded-[20px] p-6 space-y-3">
        <div className="skeleton-block h-5 w-36" />
        <div className="skeleton-block h-44 rounded-2xl" />
      </div>
    </div>
  );
}

function AuthGateCard({
  title,
  description,
  onLogin,
  onBrowseLibrary,
}: {
  title: string;
  description: string;
  onLogin: () => void;
  onBrowseLibrary: () => void;
}) {
  const { pick } = useI18n();
  return (
    <div className="max-w-md mx-auto my-8 bg-white rounded-[20px] p-6 sm:p-7 text-center space-y-3.5">
      <h2 className="font-editorial text-xl font-bold text-[#18181B]">{title}</h2>
      <p className="text-xs text-[#71717A] leading-relaxed">{description}</p>
      <div className="flex items-center justify-center gap-2.5 pt-1">
        <button
          type="button"
          onClick={onLogin}
          className="btn-primary px-5 py-2.5 rounded-xl text-xs font-semibold"
        >
          {pick('登录 / 注册', 'Sign In / Join')}
        </button>
        <button
          type="button"
          onClick={onBrowseLibrary}
          className="btn-surface px-4 py-2.5 rounded-xl text-xs font-medium"
        >
          {pick('浏览课表库', 'Browse Workouts')}
        </button>
      </div>
    </div>
  );
}

function App() {
  const { locale, isEn, pick } = useI18n();
  const oauth = useIntervalsOAuth({ passive: true });
  const { toggleFavorite, isFavorite, applyFavorites } = useFavorites();
  const { customWorkouts, addCustomWorkout, updateCustomWorkout, deleteCustomWorkout } = useCustomWorkouts();

  const initialShell = useMemo(() => offlineCache.readShellSync(), []);
  const [route, setRoute] = useState<AppRoute>(() => pathToRoute(window.location.pathname));
  const [authLoading, setAuthLoading] = useState(!initialShell);
  const [isOfflineMode, setIsOfflineMode] = useState(false);
  const [appUpdateVisible, setAppUpdateVisible] = useState(false);
  useEffect(() => subscribeAppUpdateAvailable(setAppUpdateVisible), []);
  const [authUser, setAuthUser] = useState<AuthUserInfo | null>(() => initialShell?.user || null);
  const [appState, setAppState] = useState<ClientAppState | null>(() => initialShell?.state || null);

  // Only populated & rendered when authenticated; guests see neutral 200W inside public workout cards
  const [ftpInput, setFtpInput] = useState(() => (initialShell?.state.profile ? String(initialShell.state.profile.ftp) : ''));
  const [weightInput, setWeightInput] = useState(() => (initialShell?.state.profile ? String(initialShell.state.profile.weightKg) : ''));
  const [genderInput, setGenderInput] = useState<'M' | 'F'>(() => initialShell?.state.profile?.gender || 'F');
  const [showMetricsEditor, setShowMetricsEditor] = useState(false);
  const [savingMetrics, setSavingMetrics] = useState(false);

  const [selectedWorkout, setSelectedWorkout] = useState<Workout | null>(null);
  const [selectedWorkoutDate, setSelectedWorkoutDate] = useState<string | undefined>(undefined);
  const [selectedActivity, setSelectedActivity] = useState<ActivityRecord | null>(null);
  const [jumpTagsRequest, setJumpTagsRequest] = useState<{ tags: string[]; nonce: number } | null>(
    null
  );
  const [showCustomForm, setShowCustomForm] = useState(false);
  const [copiedWorkout, setCopiedWorkout] = useState<Workout | null>(null);
  const [copiedFooterWechat, setCopiedFooterWechat] = useState(false);
  const [showProDialog, setShowProDialog] = useState(false);
  const [proDialogMounted, setProDialogMounted] = useState(false);
  const [proTrigger, setProTrigger] = useState<string>('unknown');
  const [showAuthModal, setShowAuthModal] = useState(
    () =>
      typeof window !== 'undefined' &&
      new URLSearchParams(window.location.search).get('auth_modal') === '1'
  );
  const [showUserMenu, setShowUserMenu] = useState(false);
  const [showFtpEstimator, setShowFtpEstimator] = useState(false);
  const [nutritionDate, setNutritionDate] = useState<string | undefined>(undefined);
  const [nutritionRefreshKey, setNutritionRefreshKey] = useState(0);
  const [gelMixTargetWorkout, setGelMixTargetWorkout] = useState<Workout | null>(null);
  const [gelPlannerFocusNonce, setGelPlannerFocusNonce] = useState(0);
  const [calendarRefreshKey, setCalendarRefreshKey] = useState(0);
  const [calendarFocusReq, setCalendarFocusReq] = useState<{ date: string; nonce: number } | null>(
    null
  );
  const [reviewRequest, setReviewRequest] = useState<{
    period?: PeriodicReviewPeriod;
    weekKey?: string;
    date?: string;
    monthKey?: string;
    year?: number;
    nonce: number;
  } | null>(() => {
    const sp = new URLSearchParams(window.location.search);
    if (window.location.pathname.startsWith('/calendar') && sp.get('tab') === 'review') {
      const p = sp.get('period');
      const period: PeriodicReviewPeriod =
        p === 'daily' || p === 'monthly' || p === 'weekly' || p === 'yearly' ? p : 'weekly';
      const yrRaw = sp.get('year');
      return {
        period,
        weekKey: sp.get('week') || undefined,
        date: sp.get('date') || undefined,
        monthKey: sp.get('month') || undefined,
        year: yrRaw && /^\d{4}$/.test(yrRaw) ? Number(yrRaw) : undefined,
        nonce: Date.now(),
      };
    }
    return null;
  });
  const [coachPreset, setCoachPreset] = useState<{
    limiter?: HexagonDimensionKey;
    durationWeeks?: number;
    autoGenerate?: boolean;
    nonce: number;
  } | null>(null);

  const [catalogWorkouts, setCatalogWorkouts] = useState<Workout[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [stateHydratedFromNetwork, setStateHydratedFromNetwork] = useState(false);
  const [homepageReady, setHomepageReady] = useState(false);
  const [health, setHealth] = useState<ServerHealth | null>(null);
  const [syncingReal, setSyncingReal] = useState(false);
  const [quickSyncFeedback, setQuickSyncFeedback] = useState<{
    tone: 'ok' | 'warn' | 'err';
    text: string;
    actionLabel?: string;
    surface: 'dashboard' | 'radar';
  } | null>(null);
  const [icuStubRescue, setIcuStubRescue] = useState<{
    skippedStravaStubs: number;
    validRides?: number;
    zwiftDirectSync?: boolean | null;
    garminDirectSync?: boolean | null;
    surface: 'dashboard' | 'radar' | 'connections';
  } | null>(null);
  const [fitUploadNonce, setFitUploadNonce] = useState(0);
  const connectionsFitUploaderRef = useRef<(() => void) | null>(null);
  const mainStageRef = useRef<HTMLElement>(null);
  const catalogLoadedRef = useRef(false);
  const lastStateFetchAtRef = useRef<number>(0);
  const isInitialRouteMountRef = useRef(true);
  const navBtnRefs = useRef<Partial<Record<AppRoute, HTMLButtonElement | null>>>({});
  const [navIndicator, setNavIndicator] = useState<{ x: number; w: number; ready: boolean }>({
    x: 0,
    w: 0,
    ready: false,
  });
  const activeTab: AppRoute = route === 'plan' ? 'calendar' : route;
  const [visitedTabs, setVisitedTabs] = useState<Set<AppRoute>>(() => new Set([activeTab]));

  const ensureCatalogLoaded = useCallback(() => {
    if (catalogLoadedRef.current) return;
    catalogLoadedRef.current = true;
    loadWorkoutCatalogIndex()
      .then((list) => setCatalogWorkouts(list))
      .catch(() => setCatalogWorkouts([]))
      .finally(() => setCatalogLoading(false));
  }, []);

  const preloadRouteResources = useCallback(
    (target: AppRoute) => {
      if (target === 'library') {
        ensureCatalogLoaded();
        void WorkoutLibraryView.preload();
      } else if (target === 'radar') {
        void HexagonRadarView.preload();
      } else if (target === 'calendar' || target === 'plan') {
        ensureCatalogLoaded();
        void CalendarHubView.preload();
      } else if (target === 'nutrition') {
        void NutritionView.preload();
        void GelPantryPlannerCard.preload();
      } else if (target === 'connections') {
        void ConnectionsView.preload();
      } else if (target === 'privacy') {
        void PrivacyView.preload();
      }
    },
    [ensureCatalogLoaded]
  );

  const isOAuthCallback =
    window.location.pathname === '/oauth/callback' ||
    window.location.pathname === '/oauth/strava/callback';

  const openAuthModal = useCallback((trigger: string) => {
    analytics.track('auth_modal_open', { trigger });
    void AuthModal.preload();
    setShowAuthModal(true);
  }, []);

  const openProDialog = useCallback(
    (trigger: string) => {
      const membership = appState?.profile?.membership || 'free';
      const defaultSku =
        membership === 'pro_race'
          ? /year|annual/i.test(trigger)
            ? 'pro_year'
            : 'pro_quarter'
          : membership === 'pro'
            ? 'pro_year'
            : 'pro_race';
      analytics.track('pro_dialog_open', {
        trigger,
        defaultSku,
        membership,
      });
      void ProUpgradeDialog.preload();
      setProDialogMounted(true);
      setProTrigger(trigger);
      setShowProDialog(true);
    },
    [appState?.profile?.membership]
  );

  const openFtpEstimator = useCallback((trigger: string) => {
    analytics.track('ftp_estimator_open', { trigger });
    setShowFtpEstimator(true);
  }, []);

  const openWorkout = useCallback((w: Workout, surface: string, defaultDate?: string) => {
    analytics.track('workout_open', {
      workoutId: w.id,
      category: w.category,
      source: w.source,
      durationSec: w.duration_seconds,
      surface,
    });
    void WorkoutModal.preload();
    setSelectedWorkoutDate(defaultDate);
    setSelectedWorkout(w);
  }, []);

  const openActivity = useCallback((a: ActivityRecord) => {
    analytics.track('activity_detail_open', {
      activityId: a.id,
      originProvider: a.originProvider,
      hasStreams: Boolean(a.streamPreview && a.streamPreview.length >= 10),
      countsAsQuality: a.countsAsQuality,
    });
    setSelectedActivity(a);
  }, []);

  const navigate = useCallback(
    (next: AppRoute, surface?: string) => {
      if (surface) {
        analytics.track('nav_click', { target: next, surface });
      }
      preloadRouteResources(next);
      setShowUserMenu(false);
      setShowMetricsEditor(false);
      if (next === 'plan' || (next === 'calendar' && surface !== 'weekly_report_banner')) {
        setReviewRequest(null);
      }
      if (next === route) return;

      const targetPath = ROUTE_TO_PATH[next];
      const isPlainTabSwitch =
        !surface ||
        surface === 'header_desktop' ||
        surface === 'bottom_mobile' ||
        surface === 'header_logo';
      if (isPlainTabSwitch && consumePendingAppUpdateNavigation(targetPath)) {
        return;
      }
      void checkForAppUpdate({ autoReloadIfIdle: false });

      const nextTab: AppRoute = next === 'plan' ? 'calendar' : next;
      setVisitedTabs((prev) => {
        if (prev.has(nextTab)) return prev;
        const copy = new Set(prev);
        copy.add(nextTab);
        return copy;
      });
      setRoute(next);
      if (window.location.pathname !== targetPath) {
        window.history.pushState({}, '', targetPath);
      }
    },
    [route, preloadRouteResources]
  );

  const triggerFitUpload = useCallback(
    (source: string) => {
      if (activeTab === 'connections' && connectionsFitUploaderRef.current) {
        connectionsFitUploaderRef.current();
      } else {
        navigate('connections', source);
        setFitUploadNonce(Date.now());
      }
    },
    [activeTab, navigate]
  );

  // Sync scroll-to-top, visitedTabs (including browser back/forward), and accessible focus BEFORE paint
  useLayoutEffect(() => {
    setVisitedTabs((prev) => {
      if (prev.has(activeTab)) return prev;
      const copy = new Set(prev);
      copy.add(activeTab);
      return copy;
    });
    if (isInitialRouteMountRef.current) {
      isInitialRouteMountRef.current = false;
      return;
    }
    window.scrollTo(0, 0);
    if (!document.activeElement || document.activeElement === document.body) {
      mainStageRef.current?.focus({ preventScroll: true });
    }
  }, [route, activeTab]);

  // Reset cached inactive tab trees cleanly whenever auth account identity changes
  const activeUserKey = authUser?.id || 'guest';
  const prevUserKeyRef = useRef(activeUserKey);
  useEffect(() => {
    if (prevUserKeyRef.current !== activeUserKey) {
      prevUserKeyRef.current = activeUserKey;
      setVisitedTabs(new Set([activeTab]));
    }
  }, [activeUserKey, activeTab]);

  // Measure active desktop nav button for 120fps compositor underline glide without ViewTransition flashes
  useLayoutEffect(() => {
    const updateIndicator = (enableTransition: boolean) => {
      const btn = navBtnRefs.current[activeTab];
      if (!btn || btn.offsetWidth === 0) {
        setNavIndicator((prev) => (prev.w === 0 ? prev : { x: 0, w: 0, ready: false }));
        return;
      }
      setNavIndicator((prev) => ({
        x: btn.offsetLeft,
        w: btn.offsetWidth,
        ready: enableTransition && prev.w > 0,
      }));
    };
    updateIndicator(true);
    const onResize = () => updateIndicator(false);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [activeTab, locale]);

  useEffect(() => {
    analytics.init();
    const onPop = () => {
      setRoute(pathToRoute(window.location.pathname));
      const sp = new URLSearchParams(window.location.search);
      if (window.location.pathname.startsWith('/calendar') && sp.get('tab') === 'review') {
        const p = sp.get('period');
        setReviewRequest({
          period: p === 'daily' || p === 'monthly' || p === 'weekly' ? p : 'weekly',
          weekKey: sp.get('week') || undefined,
          date: sp.get('date') || undefined,
          monthKey: sp.get('month') || undefined,
          nonce: Date.now(),
        });
      }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  useEffect(() => {
    if (isOAuthCallback) return;
    applyRouteSeoMeta(route, locale);
  }, [route, locale, isOAuthCallback]);

  useEffect(() => {
    if (isOAuthCallback) return;
    analytics.trackPageView(route, ROUTE_TO_PATH[route], {
      authenticated: Boolean(authUser && appState),
    });
    // Track on route change (avoid duplicate spam when authUser hydrates)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route, isOAuthCallback]);

  const applyAuthenticatedState = useCallback((user: AuthUserInfo | null, state: ClientAppState | null, persist = true) => {
    const cleanState = state ? sanitizeClientAppState(state) : null;
    setAuthUser(user && cleanState ? user : null);
    setAppState(cleanState);
    if (user && cleanState?.profile) {
      setFtpInput(String(cleanState.profile.ftp));
      setWeightInput(String(cleanState.profile.weightKg));
      setGenderInput(cleanState.profile.gender);
      if (persist) offlineCache.saveState(user, cleanState);
    } else {
      setFtpInput('');
      setWeightInput('');
    }
  }, []);

  const refreshBackendState = useCallback(() => {
    lastStateFetchAtRef.current = Date.now();
    return apiClient
      .getState()
      .then((env) => {
        setIsOfflineMode(false);
        if (env.authenticated && env.state && env.user) {
          applyAuthenticatedState(env.user, env.state, true);
        } else {
          offlineCache.clearAll();
          applyAuthenticatedState(null, null, false);
        }
        return true;
      })
      .catch(() => {
        // Network offline / server unreachable: preserve locally cached offline state if present
        if (offlineCache.readShellSync()) {
          setIsOfflineMode(true);
        } else {
          applyAuthenticatedState(null, null, false);
        }
        return false;
      })
      .finally(() => {
        setAuthLoading(false);
        setStateHydratedFromNetwork(true);
      });
  }, [applyAuthenticatedState]);

  const handleMobilePullRefresh = useCallback(async (): Promise<PullToRefreshOutcome> => {
    analytics.track('mobile_pull_to_refresh', { route: activeTab });
    const [hasUpdate, stateOk] = await Promise.all([
      checkForAppUpdate({ force: true, autoReloadIfIdle: false }).catch(() => false),
      refreshBackendState(),
      apiClient
        .getHealth()
        .then((h) => {
          setHealth(h);
          if (h.clientCountry) applyServerRegionHint(h.clientCountry);
        })
        .catch(() => {}),
    ]);

    if (hasUpdate) {
      const target = `${window.location.pathname}${window.location.search}`;
      if (consumePendingAppUpdateNavigation(target)) {
        return 'updating';
      }
    }

    if (!stateOk) return 'offline';

    setCalendarRefreshKey((k) => k + 1);
    setNutritionRefreshKey((k) => k + 1);
    if (activeTab === 'library' && catalogWorkouts.length === 0) {
      ensureCatalogLoaded();
    }
    return 'updated';
  }, [activeTab, refreshBackendState, catalogWorkouts.length, ensureCatalogLoaded]);

  const ptr = usePullToRefresh({
    enabled: !isOAuthCallback,
    onRefresh: handleMobilePullRefresh,
  });

  useEffect(() => {
    if (isOAuthCallback) return;
    let cancelled = false;
    let readyTimer: number | undefined;

    // 0-network local IndexedDB hydration for previously cached workouts & full activity history
    void readCachedCatalogIndexOnly().then((cachedList) => {
      if (!cancelled && cachedList && cachedList.length > 0) {
        setCatalogWorkouts((prev) => (prev.length > 0 ? prev : cachedList));
        setCatalogLoading(false);
      }
    });
    if (initialShell?.user?.id) {
      offlineCache.readFullState(initialShell.user.id).then((full) => {
        if (!cancelled && full && full.state.activities.length > (initialShell.state.activities.length || 0)) {
          setAppState((prev) =>
            prev && prev.activities.length <= initialShell.state.activities.length
              ? {
                  ...full.state,
                  coachChatToday: prev.coachChatToday ?? full.state.coachChatToday,
                  nutritionToday: prev.nutritionToday ?? full.state.nutritionToday,
                }
              : prev
          );
        }
      });
    }

    // Phase 1: Homepage critical data ONLY (/api/state), then chain secondary /api/health & mark homepageReady
    refreshBackendState().finally(() => {
      if (cancelled) return;
      apiClient
        .getHealth()
        .then((h) => {
          if (cancelled) return;
          setHealth(h);
          if (h.clientCountry) applyServerRegionHint(h.clientCountry);
        })
        .catch(() => {});
      readyTimer = window.setTimeout(() => {
        if (!cancelled) setHomepageReady(true);
      }, 900);
    });

    return () => {
      cancelled = true;
      if (readyTimer !== undefined) window.clearTimeout(readyTimer);
    };
  }, [isOAuthCallback]); // eslint-disable-line react-hooks/exhaustive-deps

  // Fetch workout catalog immediately ONLY for routes that directly render the 956-workout index
  useEffect(() => {
    if (isOAuthCallback) return;
    if (route === 'library' || route === 'calendar' || route === 'plan') {
      ensureCatalogLoaded();
    }
  }, [route, isOAuthCallback, ensureCatalogLoaded]);

  // Phase 2: Staggered lazy-loading strictly AFTER Homepage first screen has settled
  useEffect(() => {
    if (isOAuthCallback || !homepageReady) return;
    if ((navigator as any).connection?.saveData) return;

    const timers: number[] = [];
    const scheduleIdle = (delayMs: number, fn: () => void) => {
      const t = window.setTimeout(() => {
        const ric = (window as any).requestIdleCallback as
          | ((cb: () => void, opts?: { timeout: number }) => number)
          | undefined;
        if (ric) {
          ric(fn, { timeout: 2500 });
        } else {
          fn();
        }
      }, delayMs);
      timers.push(t);
    };

    scheduleIdle(300, () => ensureCatalogLoaded());
    scheduleIdle(900, () => void WorkoutLibraryView.preload());
    scheduleIdle(1400, () => void NutritionView.preload());
    scheduleIdle(2000, () => void CalendarHubView.preload());
    scheduleIdle(2600, () => void ConnectionsView.preload());
    scheduleIdle(3200, () => void HexagonRadarView.preload());

    return () => {
      for (const t of timers) window.clearTimeout(t);
    };
  }, [isOAuthCallback, homepageReady, ensureCatalogLoaded]);

  const workouts = useMemo(() => {
    return applyFavorites([...customWorkouts, ...catalogWorkouts]);
  }, [catalogWorkouts, customWorkouts, applyFavorites]);

  const isAuthenticated = Boolean(authUser && appState);
  const profile = appState?.profile || null;
  const activeFtp = profile?.ftp || 200;
  const isBackgroundSyncing = Boolean(appState?.syncStatus?.running);

  useEffect(() => {
    if (isOAuthCallback || !isAuthenticated || !isBackgroundSyncing) return;
    const timer = setInterval(() => {
      refreshBackendState();
    }, 2500);
    return () => clearInterval(timer);
  }, [isOAuthCallback, isAuthenticated, isBackgroundSyncing, refreshBackendState]);

  // Automatic silent incremental diff sync on app open & tab return (>=10m) — zero manual clicking required
  const hasAnyConnectedSource = Boolean(
    oauth.connected ||
      appState?.connections?.icu?.connected ||
      appState?.connections?.strava?.connected
  );
  useEffect(() => {
    if (
      isOAuthCallback ||
      !isAuthenticated ||
      !homepageReady ||
      !stateHydratedFromNetwork ||
      !hasAnyConnectedSource
    ) {
      return;
    }
    let cancelled = false;
    let lastAttemptMs = 0;
    const triggerSilentDiff = () => {
      const now = Date.now();
      if (cancelled || now - lastAttemptMs < 10 * 60_000) return;
      lastAttemptMs = now;
      apiClient
        .syncAutoDiff()
        .then((res) => {
          if (!cancelled && res.ran) {
            void refreshBackendState();
          }
        })
        .catch(() => {});
    };

    const initTimer = window.setTimeout(triggerSilentDiff, 700);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        triggerSilentDiff();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelled = true;
      window.clearTimeout(initTimer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [
    hasAnyConnectedSource,
    homepageReady,
    isAuthenticated,
    isOAuthCallback,
    refreshBackendState,
    stateHydratedFromNetwork,
  ]);

  const radarDataVersion = useMemo(() => {
    if (!appState) return 0;
    const acts = Array.isArray(appState.activities) ? appState.activities : [];
    const streamed = acts.filter(
      (a) => a && typeof a === 'object' && Object.keys(a.cpWindows || {}).length >= 3
    ).length;
    return acts.length * 10000 + streamed * 10 + (isBackgroundSyncing ? 1 : 0);
  }, [appState, isBackgroundSyncing]);

  const handleSaveMetrics = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAuthenticated) return;
    const ftpVal = parseInt(ftpInput, 10);
    const weightVal = parseFloat(weightInput);
    const patch: Partial<AthleteProfile> = { gender: genderInput };
    if (!isNaN(ftpVal) && ftpVal >= 50 && ftpVal <= 600) patch.ftp = ftpVal;
    if (!isNaN(weightVal) && weightVal >= 35 && weightVal <= 150) {
      patch.weightKg = Math.round(weightVal * 10) / 10;
    }
    setSavingMetrics(true);
    try {
      const r = await apiClient.updateProfile(patch);
      analytics.track('profile_metrics_save', {
        ftp: r.profile.ftp,
        weightKg: r.profile.weightKg,
        gender: r.profile.gender,
      });
      setAppState((prev) => (prev ? { ...prev, profile: r.profile } : prev));
      setFtpInput(String(r.profile.ftp));
      setWeightInput(String(r.profile.weightKg));
      setGenderInput(r.profile.gender);
      setShowMetricsEditor(false);
    } catch {
      // keep popover open on error
    } finally {
      setSavingMetrics(false);
    }
  };

  const handleLogout = async () => {
    analytics.track('auth_logout_click');
    setShowUserMenu(false);
    try {
      await apiClient.logout();
    } catch {
      // ignore
    }
    offlineCache.clearAll();
    setIsOfflineMode(false);
    applyAuthenticatedState(null, null, false);
    oauth.syncFromStorage();
  };

  const handleToggleFavoriteTracked = useCallback(
    (workoutId: string, surface: 'library_card' | 'workout_modal') => {
      const nextFavorited = !isFavorite(workoutId);
      analytics.track('workout_favorite_toggle', {
        workoutId,
        favorited: nextFavorited,
        surface,
      });
      toggleFavorite(workoutId);
    },
    [isFavorite, toggleFavorite]
  );

  const handleDeleteCustomTracked = useCallback(
    (workoutId: string) => {
      analytics.track('custom_workout_delete', { workoutId });
      deleteCustomWorkout(workoutId);
    },
    [deleteCustomWorkout]
  );

  const handleJumpToWorkoutsByTags = useCallback(
    (tags: string[]) => {
      setJumpTagsRequest({ tags, nonce: Date.now() });
      navigate('library');
    },
    [navigate]
  );

  const handleCopyAndEdit = useCallback((w: Workout) => {
    analytics.track('custom_workout_open', { mode: 'copy', sourceWorkoutId: w.id });
    setCopiedWorkout(w);
    setSelectedWorkout(null);
    setShowCustomForm(true);
  }, []);

  const handleCustomizeGelMix = useCallback(
    (w: Workout) => {
      setGelMixTargetWorkout(w);
      setGelPlannerFocusNonce((n) => n + 1);
      setSelectedWorkout(null);
      setSelectedWorkoutDate(undefined);
      navigate('nutrition', 'workout_modal_gel_mix');
    },
    [navigate]
  );

  const handleFuelPantrySynced = useCallback((items: CustomFuelProduct[]) => {
    setAppState((prev) => (prev ? { ...prev, customFuelPantry: items } : prev));
  }, []);

  const handleDailySupplementsSynced = useCallback(
    (items: import('./types').CustomDailySupplement[]) => {
      setAppState((prev) => (prev ? { ...prev, customDailySupplements: items } : prev));
    },
    []
  );

  const calendarFuelTargets = useMemo(() => {
    const now = new Date();
    const todayYmd = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
      now.getDate()
    ).padStart(2, '0')}`;
    const entries: Array<{ id: string; date: string; workout: Workout }> = [];
    const seen = new Set<string>();
    for (const s of appState?.scheduledWorkouts || []) {
      if (!s || !s.workout || s.status === 'skipped' || s.status === 'completed') continue;
      if (s.date < todayYmd) continue;
      const key = `${s.date}|${(s.workout.name || s.title || '').trim().toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push({ id: s.id, date: s.date, workout: s.workout });
    }
    if (appState?.activePlan?.appliedToCalendar === true) {
      for (const d of appState.activePlan.days || []) {
        if (!d || !d.workout || d.dayType === 'rest' || d.date < todayYmd) continue;
        const key = `${d.date}|${(d.workout.name || d.title || '').trim().toLowerCase()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        entries.push({ id: `plan_${d.date}_${d.workout.id}`, date: d.date, workout: d.workout });
      }
    }
    entries.sort((a, b) => a.date.localeCompare(b.date));
    return entries.slice(0, 6);
  }, [appState?.scheduledWorkouts, appState?.activePlan]);

  const handleProfileUpdated = useCallback((p: AthleteProfile) => {
    setAppState((prev) => (prev ? { ...prev, profile: p } : prev));
    setFtpInput(String(p.ftp));
    setWeightInput(String(p.weightKg));
    if (p.membership === 'pro' || p.membership === 'pro_race') {
      try {
        window.localStorage.removeItem(PENDING_PRO_STORAGE_KEY);
      } catch {
        // ignore
      }
      setPendingProCheckout(null);
    }
  }, []);

  const [pendingProCheckout, setPendingProCheckout] = useState<PendingProCheckout | null>(null);

  useEffect(() => {
    let cancelled = false;
    const syncPending = () => {
      if (profile && (profile.membership === 'pro' || profile.membership === 'pro_race')) {
        setPendingProCheckout(null);
        return;
      }
      let hasRaw = false;
      try {
        hasRaw = Boolean(window.localStorage.getItem(PENDING_PRO_STORAGE_KEY));
      } catch {
        hasRaw = false;
      }
      if (!hasRaw) {
        setPendingProCheckout(null);
        return;
      }
      void import('./components/ProUpgradeDialog').then((m) => {
        if (!cancelled) setPendingProCheckout(m.readPendingProCheckout());
      });
    };
    syncPending();
    window.addEventListener('focus', syncPending);
    document.addEventListener('visibilitychange', syncPending);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', syncPending);
      document.removeEventListener('visibilitychange', syncPending);
    };
  }, [profile, showProDialog]);

  const handlePlanUpdated = useCallback((plan: TrainingPlan) => {
    setAppState((prev) => (prev ? { ...prev, activePlan: plan } : prev));
  }, []);

  const handleMemoryUpdated = useCallback((coachMemory: CoachMemoryProfile) => {
    setAppState((prev) => (prev ? { ...prev, coachMemory } : prev));
  }, []);

  // Cross-device sync (e.g. desktop <-> mobile Safari / PWA): refresh /api/state when returning to foreground
  useEffect(() => {
    if (isOAuthCallback) return;
    const maybeRefreshOnForeground = () => {
      if (document.visibilityState && document.visibilityState !== 'visible') return;
      if (Date.now() - lastStateFetchAtRef.current < 8_000) return;
      void refreshBackendState();
    };
    const onPageShow = (e: PageTransitionEvent) => {
      if (e.persisted) {
        void refreshBackendState();
      }
    };
    document.addEventListener('visibilitychange', maybeRefreshOnForeground);
    window.addEventListener('focus', maybeRefreshOnForeground);
    window.addEventListener('pageshow', onPageShow);
    return () => {
      document.removeEventListener('visibilitychange', maybeRefreshOnForeground);
      window.removeEventListener('focus', maybeRefreshOnForeground);
      window.removeEventListener('pageshow', onPageShow);
    };
  }, [isOAuthCallback, refreshBackendState]);

  const handleBrainUpdated = useCallback((coachBrain: CoachBrainState) => {
    setAppState((prev) => (prev ? { ...prev, coachBrain } : prev));
  }, []);

  const handleCoachChatUpdated = useCallback(
    (coachChatToday: NonNullable<ClientAppState['coachChatToday']>) => {
      setAppState((prev) => {
        if (!prev) return prev;
        const next = { ...prev, coachChatToday };
        if (authUser) offlineCache.saveState(authUser, next);
        return next;
      });
    },
    [authUser]
  );

  const handleNutritionTodayUpdated = useCallback(
    (nutritionToday: NonNullable<ClientAppState['nutritionToday']>) => {
      setAppState((prev) => {
        if (!prev) return prev;
        const next = { ...prev, nutritionToday };
        if (authUser) offlineCache.saveState(authUser, next);
        return next;
      });
    },
    [authUser]
  );

  const { pantry: sharedFuelPantry } = useFuelPantry({
    authenticated: isAuthenticated,
    serverPantry: appState?.customFuelPantry,
    locale,
    onServerSynced: handleFuelPantrySynced,
    onBrainSynced: handleBrainUpdated,
  });
  const activeFuelPantryCount = useMemo(
    () => sharedFuelPantry.filter((p) => p.inStock).length,
    [sharedFuelPantry]
  );

  const handleActivityUpdated = useCallback((updated: ActivityRecord) => {
    setSelectedActivity((prev) => (prev && prev.id === updated.id ? updated : prev));
    setAppState((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        activities: prev.activities.map((a) => (a.id === updated.id ? updated : a)),
      };
    });
  }, []);

  const handleStrengthActivitiesUpdated = useCallback((strengthActivities: import('./types').StrengthActivityRecord[]) => {
    setAppState((prev) => (prev ? { ...prev, strengthActivities } : prev));
  }, []);

  const handleCrossSportActivitiesUpdated = useCallback((crossSportActivities: import('./types').CrossSportActivityRecord[]) => {
    setAppState((prev) => (prev ? { ...prev, crossSportActivities } : prev));
  }, []);

  const handleFatigueDowngradeUpdated = useCallback(
    (payload: import('./components/coach/CoachFatigueDowngradeBar').FatigueDowngradeUpdatePayload) => {
      setAppState((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          activeFatigueDowngrade: payload.activeFatigueDowngrade,
          ...(payload.dismissedFatigueTriggerKeys !== undefined
            ? { dismissedFatigueTriggerKeys: payload.dismissedFatigueTriggerKeys }
            : {}),
          ...(payload.scheduledWorkouts !== undefined
            ? { scheduledWorkouts: payload.scheduledWorkouts }
            : {}),
          ...(payload.coachBrain !== undefined ? { coachBrain: payload.coachBrain } : {}),
        };
      });
    },
    []
  );

  const featuredWorkout = useMemo(() => {
    return (
      catalogWorkouts.find(
        (w) =>
          (w.tags.includes('sweetspot') || w.tags.includes('threshold')) &&
          w.duration_seconds >= 3600 &&
          w.duration_seconds <= 5400
      ) ||
      catalogWorkouts[0] ||
      FALLBACK_FEATURED_WORKOUT
    );
  }, [catalogWorkouts]);

  const handleQuickSyncLocalDev = useCallback(async () => {
    if (!isAuthenticated) {
      openAuthModal('quick_sync_local');
      return;
    }
    const startedAt = Date.now();
    analytics.track('sync_trigger', { provider: 'local_dev', surface: 'dashboard' });
    setSyncingReal(true);
    try {
      await apiClient.syncLocalDevCredentials();
      analytics.track('sync_complete', {
        provider: 'local_dev',
        ok: true,
        durationMs: Date.now() - startedAt,
      });
      await refreshBackendState();
      oauth.syncFromStorage();
    } catch {
      analytics.track('sync_complete', {
        provider: 'local_dev',
        ok: false,
        durationMs: Date.now() - startedAt,
      });
    } finally {
      setSyncingReal(false);
    }
  }, [isAuthenticated, openAuthModal, refreshBackendState, oauth]);

  const handleInlineBatchUploadFiles = useCallback(
    async (
      files: File[],
      options?: BatchUploadDispatchOptions
    ): Promise<BatchUploadDispatchResult> => {
      const res = await runBatchFitUpload(files, {
        locale,
        surface: options?.surface ?? 'dashboard',
        mode: options?.mode ?? 'fit_zip',
        trackRescueInline: options?.trackRescueInline,
        onProgress: options?.onProgress,
      });
      if (res.added + res.updated > 0) {
        await refreshBackendState();
      }
      return {
        ok: res.ok,
        added: res.added,
        updated: res.updated,
        duplicates: res.duplicates,
        skipped: res.skipped,
        errors: res.errors,
        total: res.total,
        statusMessage: res.statusMessage,
      };
    },
    [locale, refreshBackendState]
  );

  const handleQuickSyncConnected = useCallback(async (surface: 'dashboard' | 'radar' = 'dashboard') => {
    if (!isAuthenticated || !appState) return;
    const startedAt = Date.now();
    analytics.track('sync_trigger', { provider: 'all', surface });
    setSyncingReal(true);
    setQuickSyncFeedback(null);
    try {
      const syncWindowDays = surface === 'radar' ? 365 : undefined;
      const jobs: Array<Promise<{ ok: true; sync: any } | { ok: false; error: string }>> = [];
      if (appState.connections.strava.connected) {
        jobs.push(
          apiClient
            .syncStravaActivities(syncWindowDays)
            .then((r) => ({ ok: true as const, sync: r.sync }))
            .catch((e: any) => ({ ok: false as const, error: e?.message || pick('Strava 同步失败', 'Strava sync failed') }))
        );
      }
      if (oauth.connected || appState.connections.icu.connected) {
        jobs.push(
          apiClient
            .syncIcuActivities(syncWindowDays)
            .then((r) => ({ ok: true as const, sync: r.sync }))
            .catch((e: any) => ({ ok: false as const, error: e?.message || pick('Intervals.icu 同步失败', 'Intervals.icu sync failed') }))
        );
      }
      const results = await Promise.all(jobs);
      const okSyncs = results.filter((r): r is { ok: true; sync: any } => r.ok).map((r) => r.sync);
      const errors = results.filter((r): r is { ok: false; error: string } => !r.ok).map((r) => r.error);
      const icuRes = okSyncs.find((s) => s?.provider === 'icu');
      const totalFetched = okSyncs.reduce((s, x) => s + (x?.fetched || 0), 0);
      const totalAdded = okSyncs.reduce((s, x) => s + (x?.added || 0), 0);
      const totalStreams = okSyncs.reduce((s, x) => s + (x?.streamFetched || 0), 0);
      const latestDates = okSyncs
        .map((s) => s?.latestDate)
        .filter((d): d is string => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d))
        .sort()
        .reverse();
      const latestDate = latestDates[0] || null;
      const staleDays = latestDate
        ? Math.max(0, Math.floor((Date.now() - Date.parse(`${latestDate}T00:00:00Z`)) / 86400_000))
        : 0;

      analytics.track('sync_complete', {
        provider: 'all',
        surface,
        ok: okSyncs.length > 0,
        fetched: totalFetched,
        skippedStravaStubs: icuRes?.skippedStravaStubs ?? 0,
        durationMs: Date.now() - startedAt,
      });
      await refreshBackendState();

      const icuSkipped = Number(icuRes?.skippedStravaStubs ?? 0);
      const icuTotalReal = Number(icuRes?.totalReal ?? 0);
      const icuFetched = Number(icuRes?.fetched ?? 0);
      const detectedZwift =
        icuRes?.zwiftDirectSync ?? appState.connections.icu.zwiftDirectSync ?? null;
      const detectedGarmin =
        icuRes?.garminDirectSync ?? appState.connections.icu.garminDirectSync ?? null;
      if (okSyncs.length === 0) {
        setQuickSyncFeedback({
          tone: 'err',
          surface,
          text: pick(
            `同步失败：${errors[0] || '请检查网络连接或重新授权数据源'}`,
            `Sync failed: ${errors[0] || 'Please check your connection or re-authorize your data source.'}`
          ),
          actionLabel: pick('检查连接', 'Check Connections'),
        });
      } else if (
        icuRes &&
        icuSkipped > 0 &&
        ((icuTotalReal === 0 && icuFetched === 0 && totalFetched === 0) ||
          (totalAdded === 0 && icuTotalReal <= 3 && icuSkipped >= 10))
      ) {
        setIcuStubRescue({
          skippedStravaStubs: icuSkipped,
          validRides: icuTotalReal,
          zwiftDirectSync: detectedZwift,
          garminDirectSync: detectedGarmin,
          surface,
        });
        setQuickSyncFeedback({
          tone: 'warn',
          surface,
          text:
            icuTotalReal > 0
              ? pick(
                  `已同步 ${icuTotalReal} 场 · 跳过 ${icuSkipped} 条 Strava 无功率占位记录`,
                  `${icuTotalReal} valid ride${icuTotalReal === 1 ? '' : 's'} · skipped ${icuSkipped} Strava stubs`
                )
              : pick(
                  `已跳过 ${icuSkipped} 条 Strava 无功率占位记录，当前有效骑行 0 场`,
                  `Skipped ${icuSkipped} Strava placeholder stubs without power (0 valid rides)`
                ),
          actionLabel: pick('去导入 .FIT / .ZIP', 'Import .FIT / .ZIP'),
        });
      } else if (totalAdded === 0 && totalStreams === 0 && totalFetched > 0 && latestDate && staleDays >= 14) {
        setQuickSyncFeedback({
          tone: 'warn',
          surface,
          text: pick(
            `已同步平台全部 ${totalFetched} 场记录（最新日期 ${latestDate}，距今 ${staleDays} 天无新数据）。若之后仍有骑行，说明你的 Intervals.icu 账户本身未收到码表或平台新记录，请先在 Intervals.icu 绑定码表直连，或直接批量上传 .FIT 补全。`,
            `Synced all ${totalFetched} available rides (latest: ${latestDate}, ${staleDays} days ago). If you have newer rides, check that your head unit / Zwift is linked in Intervals.icu, or batch-upload .FIT files.`
          ),
          actionLabel: pick('去导入 .FIT', 'Import .FIT'),
        });
      } else if (totalAdded === 0 && totalStreams === 0) {
        setQuickSyncFeedback({
          tone: 'ok',
          surface,
          text:
            totalFetched > 0
              ? pick(
                  `已是最新 · 已同步近 1 年 ${totalFetched} 场骑行${latestDate ? `（最新 ${latestDate}）` : ''}`,
                  `Up to date · ${totalFetched} rides synced from the past year${latestDate ? ` (latest ${latestDate})` : ''}`
                )
              : pick('同步完成 · 暂未检测到新的骑行记录', 'Sync complete · No new rides found'),
        });
      } else {
        const parts: string[] = [
          pick(`拉取 ${totalFetched} 场近 1 年骑行`, `Fetched ${totalFetched} rides`),
        ];
        if (totalAdded > 0) parts.push(pick(`新增 ${totalAdded} 场`, `${totalAdded} new`));
        if (totalStreams > 0) parts.push(pick(`解析 ${totalStreams} 场 1Hz 功率流`, `${totalStreams} 1Hz power streams parsed`));
        setQuickSyncFeedback({
          tone: 'ok',
          surface,
          text: pick(
            `同步完成 · ${parts.join('，')}${latestDate ? `（最新 ${latestDate}）` : ''}`,
            `Sync complete · ${parts.join(', ')}${latestDate ? ` (latest ${latestDate})` : ''}`
          ),
        });
      }
    } finally {
      setSyncingReal(false);
    }
  }, [isAuthenticated, appState, oauth.connected, refreshBackendState]);

  if (isOAuthCallback) {
    return (
      <Suspense fallback={<div className="min-h-screen bg-[#F7F7F5]" />}>
        <OAuthCallback />
      </Suspense>
    );
  }

  const isPro = Boolean(profile && (profile.membership === 'pro' || profile.membership === 'pro_race'));

  return (
    <div className="min-h-screen bg-[#F7F7F5] text-[#18181B] overflow-x-clip pb-16 md:pb-0">
      {/* Swiss Editorial Light Single-Row Sticky Top Bar */}
      <header className="site-header sticky top-0 z-40 bg-white border-b border-[#EFEFED]">
        <div className="max-w-7xl mx-auto px-3.5 sm:px-5 h-12 sm:h-14 flex items-center justify-between gap-2 sm:gap-4">
          <button
            type="button"
            onClick={() => navigate('dashboard', 'logo')}
            className="font-display text-base sm:text-lg font-bold tracking-tight text-[#111214] shrink-0"
          >
            CyclingHub
          </button>

          <nav className="relative hidden md:flex items-center gap-5 lg:gap-6 h-full" aria-label={pick('主导航', 'Main navigation')}>
            {NAV_ITEMS.map((item) => {
              const active = activeTab === item.route;
              return (
                <button
                  key={item.route}
                  ref={(el) => {
                    navBtnRefs.current[item.route] = el;
                  }}
                  type="button"
                  aria-current={active ? 'page' : undefined}
                  onPointerEnter={() => preloadRouteResources(item.route)}
                  onFocus={() => preloadRouteResources(item.route)}
                  onClick={() => navigate(item.route, 'header_desktop')}
                  className={`relative h-full px-1.5 text-[13px] transition-colors shrink-0 flex items-center ${
                    active ? 'text-[#111214] font-semibold' : 'text-[#5E626B] hover:text-[#111214]'
                  }`}
                >
                  {isEn ? item.labelEn : item.labelZh}
                </button>
              );
            })}
            <span
              aria-hidden="true"
              style={{
                width: `${navIndicator.w}px`,
                transform: `translateX(${navIndicator.x}px)`,
                opacity: navIndicator.w > 0 ? 1 : 0,
              }}
              className={`pointer-events-none absolute bottom-0 left-0 h-[2px] bg-[#D94E1F] rounded-full ${
                navIndicator.ready
                  ? 'transition-[transform,width] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none'
                  : ''
              }`}
            />
          </nav>

          {/* Right: Locale Switcher + Guest Login CTA OR Logged-in User Profile Pill + Account Menu */}
          <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0 min-w-0">
            <LocaleSwitcher />
            {authLoading ? (
              <div className="flex items-center gap-2">
                <div className="hidden sm:block w-28 h-7 rounded-full bg-[#EFECE6] animate-pulse" />
                <div className="w-20 h-7 rounded-full bg-[#EFECE6] animate-pulse" />
              </div>
            ) : isAuthenticated && profile ? (
              <>
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => {
                      setShowUserMenu(false);
                      setFtpInput(String(profile.ftp));
                      setWeightInput(String(profile.weightKg));
                      setGenderInput(profile.gender);
                      setShowMetricsEditor((v) => {
                        if (!v) analytics.track('profile_metrics_open', { ftp: profile.ftp, weightKg: profile.weightKg });
                        return !v;
                      });
                    }}
                    title={pick('点击修改 FTP、体重与性别', 'Edit FTP, weight & gender')}
                    className={`flex items-center gap-1 sm:gap-1.5 text-xs num-tabular rounded-lg px-2 sm:px-2.5 py-1.5 transition-colors ${
                      showMetricsEditor
                        ? 'bg-[#F2F2EE] text-[#18181B]'
                        : 'hover:bg-[#F4F4F0] text-[#71717A] hover:text-[#18181B]'
                    }`}
                  >
                    <span className="font-semibold text-[#18181B]">{profile.ftp}W</span>
                    <span className="hidden sm:inline text-[#D4D4D8]">·</span>
                    <span className="hidden sm:inline">{profile.weightKg}kg</span>
                  </button>

                  {showMetricsEditor && (
                    <form
                      onSubmit={handleSaveMetrics}
                      className="absolute right-0 mt-2 w-72 rounded-[20px] bg-white shadow-xl p-5 z-50 space-y-3.5 text-xs"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-[#18181B]">{pick('编辑体能参数', 'Athlete Metrics')}</span>
                        <span className="text-[11px] text-[#D94E1F] font-semibold num-tabular">
                          {(
                            (parseInt(ftpInput, 10) || profile.ftp) /
                            Math.max(35, parseFloat(weightInput) || profile.weightKg)
                          ).toFixed(2)}{' '}
                          W/kg
                        </span>
                      </div>

                      <div className="grid grid-cols-2 gap-2.5">
                        <label className="space-y-1">
                          <div className="flex items-center justify-between gap-1">
                            <span className="text-[11px] text-[#71717A]">{pick('FTP 功率 (W)', 'FTP (W)')}</span>
                            <button
                              type="button"
                              onClick={() => {
                                setShowMetricsEditor(false);
                                openFtpEstimator('header_metrics');
                              }}
                              className="text-[10px] font-medium text-[#D94E1F] hover:underline"
                            >
                              {pick('自动估算', 'Estimate')}
                            </button>
                          </div>
                          <input
                            type="number"
                            min={50}
                            max={600}
                            required
                            autoFocus
                            value={ftpInput}
                            onChange={(e) => setFtpInput(e.target.value)}
                            className="field w-full px-3 py-2 rounded-xl font-semibold num-tabular"
                          />
                        </label>
                        <label className="space-y-1">
                          <span className="block text-[11px] text-[#71717A]">{pick('体重 (kg)', 'Weight (kg)')}</span>
                          <input
                            type="number"
                            min={35}
                            max={150}
                            step="0.5"
                            required
                            value={weightInput}
                            onChange={(e) => setWeightInput(e.target.value)}
                            className="field w-full px-3 py-2 rounded-xl font-semibold num-tabular"
                          />
                        </label>
                      </div>

                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] text-[#71717A]">{pick('性别（用于营养与同组对比）', 'Gender (fueling & cohort)')}</span>
                        <div className="segmented-track inline-flex p-0.5 rounded-lg">
                          {(
                            [
                              ['F', pick('女', 'F')],
                              ['M', pick('男', 'M')],
                            ] as const
                          ).map(([val, label]) => (
                            <button
                              key={val}
                              type="button"
                              onClick={() => setGenderInput(val)}
                              className={`px-3 py-1 rounded-md text-xs transition-all ${
                                genderInput === val
                                  ? 'segmented-btn-active'
                                  : 'text-[#71717A] hover:text-[#18181B]'
                              }`}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 pt-1">
                        <button
                          type="submit"
                          disabled={savingMetrics}
                          className="btn-primary flex-1 py-2 rounded-[10px] font-medium disabled:opacity-50"
                        >
                          {savingMetrics ? pick('保存中…', 'Saving…') : pick('保存修改', 'Save')}
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowMetricsEditor(false)}
                          className="btn-surface px-3 py-2 rounded-[10px] text-[#71717A]"
                        >
                          {pick('取消', 'Cancel')}
                        </button>
                      </div>
                    </form>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => openProDialog('header_badge')}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors shrink-0 ${
                    isPro
                      ? 'text-[#71717A] hover:text-[#18181B] hover:bg-[#F4F4F0]'
                      : 'btn-primary'
                  }`}
                >
                  Pro
                </button>

                <div className="relative">
                  <button
                    type="button"
                    onClick={() => {
                      setShowMetricsEditor(false);
                      setShowUserMenu((v) => {
                        if (!v) analytics.track('user_menu_open');
                        return !v;
                      });
                    }}
                    className="flex items-center gap-2 px-1.5 sm:px-2 py-1 rounded-lg hover:bg-[#F4F4F0] text-xs font-medium text-[#18181B] transition-colors"
                  >
                    <span className="w-6 h-6 rounded-full bg-[#F1F1ED] text-[#18181B] text-[11px] font-semibold flex items-center justify-center shrink-0">
                      {(profile.nickname || (isEn ? 'R' : '骑')).slice(0, 1).toUpperCase()}
                    </span>
                    <span className="hidden sm:inline max-w-[84px] truncate">{profile.nickname}</span>
                  </button>

                  {showUserMenu && (
                    <div className="absolute right-0 mt-2 w-52 rounded-2xl bg-white shadow-xl p-1.5 z-50 text-xs">
                      <div className="px-3 py-2 border-b border-[#F2F2EE]">
                        <div className="font-semibold text-[#18181B] truncate">{profile.nickname}</div>
                        <div className="text-[11px] text-[#A1A1AA] num-tabular mt-0.5">
                          {authUser?.accountMasked}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setShowUserMenu(false);
                          navigate('connections', 'user_menu');
                        }}
                        className="w-full text-left px-3 py-2 rounded-lg hover:bg-[#F7F7F5] text-[#18181B]"
                      >
                        {pick('数据源与同步设置', 'Connections & Sync')}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setShowUserMenu(false);
                          openProDialog('user_menu');
                        }}
                        className="w-full text-left px-3 py-2 rounded-lg hover:bg-[#F7F7F5] text-[#18181B]"
                      >
                        {isPro ? pick('会员与订单管理', 'Membership & Orders') : pick('升级 Pro 会员', 'Upgrade to Pro')}
                      </button>
                      <button
                        type="button"
                        onClick={handleLogout}
                        className="w-full text-left px-3 py-2 rounded-lg hover:bg-[#FEF2F0] text-[#B42318]"
                      >
                        {pick('退出登录', 'Sign Out')}
                      </button>
                    </div>
                  )}
                </div>
              </>
            ) : (
              <button
                type="button"
                onClick={() => openAuthModal('header')}
                className="btn-primary px-3.5 py-1.5 rounded-full text-xs font-semibold"
              >
                {pick('登录', 'Sign In')}
              </button>
            )}
          </div>
        </div>
      </header>

      {isAuthenticated && !isPro && !showProDialog && pendingProCheckout && (
        <div className="bg-[#FFF8F5] border-b border-[#F3DFD6]">
          <div className="max-w-7xl mx-auto px-3.5 sm:px-5 py-1.5 flex items-center justify-between gap-2 text-xs">
            <span className="text-[#18181B] truncate">
              {isEn ? (
                <>
                  Just purchased <strong>{pendingProCheckout.name}</strong>?
                </>
              ) : (
                <>
                  刚在微信买完「<strong>{pendingProCheckout.name}</strong>」？
                </>
              )}
            </span>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  analytics.track('pro_pending_banner_click', {
                    sku: pendingProCheckout.sku,
                  });
                  openProDialog('pending_redeem_banner');
                }}
                className="text-[#D94E1F] font-semibold hover:underline"
              >
                {pick(
                  `粘贴 ${pendingProCheckout.codePrefix} 兑换码秒开 Pro →`,
                  `Paste ${pendingProCheckout.codePrefix} code to activate Pro →`
                )}
              </button>
              <button
                type="button"
                aria-label={pick('关闭待核销提示', 'Dismiss pending checkout banner')}
                onClick={() => {
                  analytics.track('pro_pending_banner_dismiss', {
                    sku: pendingProCheckout.sku,
                  });
                  try {
                    window.localStorage.removeItem(PENDING_PRO_STORAGE_KEY);
                  } catch {
                    // ignore
                  }
                  setPendingProCheckout(null);
                }}
                className="w-5 h-5 rounded flex items-center justify-center text-[#A1A1AA] hover:text-[#18181B]"
              >
                ✕
              </button>
            </div>
          </div>
        </div>
      )}

      {isAuthenticated && isOfflineMode && (
        <div className="bg-[#FAF9F6] border-b border-[#E5E4DF]">
          <div className="max-w-7xl mx-auto px-4 sm:px-5 py-1.5 flex items-center justify-between gap-3 text-[11px] text-[#5E626B]">
            <span>{pick('离线模式 · 展示本地缓存', 'Offline mode · Showing cached data')}</span>
            <button
              type="button"
              onClick={() => {
                analytics.track('offline_refresh_click');
                refreshBackendState();
              }}
              className="text-[#D94E1F] font-medium hover:underline shrink-0"
            >
              {pick('刷新', 'Refresh')}
            </button>
          </div>
        </div>
      )}

      {appUpdateVisible && (
        <div className="bg-[#FFF4F0] border-b border-[#F5DDD4]">
          <div className="max-w-7xl mx-auto px-4 sm:px-5 py-1.5 flex items-center justify-between gap-3 text-xs text-[#18181B]">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] shrink-0" />
              <span className="truncate font-medium">
                {pick('界面已更新新功能', 'New interface update available')}
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  analytics.track('app_update_banner_refresh_click');
                  triggerImmediateAppRefresh();
                }}
                className="h-6 px-2.5 rounded-md bg-[#D94E1F] hover:bg-[#C24118] text-white text-[11px] font-medium transition-colors"
              >
                {pick('立即刷新', 'Refresh')}
              </button>
              <button
                type="button"
                aria-label={pick('关闭', 'Dismiss')}
                onClick={() => {
                  analytics.track('app_update_banner_dismiss');
                  dismissAppUpdateBanner();
                }}
                className="w-6 h-6 rounded-md inline-flex items-center justify-center text-[#71717A] hover:text-[#18181B] transition-colors"
              >
                ×
              </button>
            </div>
          </div>
        </div>
      )}

      {isAuthenticated && isBackgroundSyncing && (
        <div className="bg-[#FAF9F6] border-b border-[#E5E4DF]">
          <div className="max-w-7xl mx-auto px-4 sm:px-5 py-1.5 flex items-center gap-2 text-[11px] text-[#111214]">
            <span className="inline-block w-3 h-3 border-2 border-[#D0CEC7] border-t-[#D94E1F] rounded-full animate-spin shrink-0" />
            <span className="truncate font-medium">
              {appState?.syncStatus?.message
                ? isEn && /[\u4e00-\u9fa5]/.test(appState.syncStatus.message)
                  ? 'Syncing rides and power streams in background…'
                  : appState.syncStatus.message
                : pick('后台同步骑行与功率流中…', 'Syncing rides and power streams in background…')}
            </span>
          </div>
        </div>
      )}

      <PullToRefreshIndicator
        phase={ptr.phase}
        pullDistance={ptr.pullDistance}
        progress={ptr.progress}
        isDragging={ptr.isDragging}
      />

      {/* Main Canvas (Modern Web Guidance faster-spa-view-transitions: keep visited tabs cached via content-visibility: hidden + inert) */}
      <main
        id="main-stage"
        ref={mainStageRef}
        tabIndex={-1}
        className="main-stage max-w-7xl mx-auto px-3 sm:px-5 py-4 sm:py-6"
      >
        <div key={activeUserKey}>
          {visitedTabs.has('dashboard') && (
            <div
              className={activeTab === 'dashboard' ? 'spa-view-active' : 'spa-view-inactive'}
              aria-hidden={activeTab !== 'dashboard' || undefined}
              inert={activeTab !== 'dashboard'}
            >
              <DashboardView
                authenticated={isAuthenticated}
                authLoading={authLoading}
                profile={profile}
                coachMemory={appState?.coachMemory}
                coachBrain={appState?.coachBrain}
                dismissedFatigueTriggerKeys={appState?.dismissedFatigueTriggerKeys || []}
                activeFatigueDowngrade={appState?.activeFatigueDowngrade || null}
                dismissedWeeklyReportWeeks={appState?.dismissedWeeklyReportWeeks || []}
                dismissedDailyReportSigs={appState?.dismissedDailyReportSigs || []}
                wellnessRecent={appState?.wellnessRecent}
                riderPersona={appState?.riderPersona || null}
                annualVolume={appState?.annualVolume || null}
                onWellnessUpdated={(nextWellness) => {
                  setAppState((prev) =>
                    prev ? { ...prev, wellnessRecent: nextWellness } : prev
                  );
                }}
                activities={appState?.activities || []}
                crossSportActivities={appState?.crossSportActivities || []}
                strengthActivities={appState?.strengthActivities || []}
                scheduledWorkouts={appState?.scheduledWorkouts || []}
                activePlan={appState?.activePlan || null}
                initialNutritionToday={appState?.nutritionToday || null}
                initialCoachChat={appState?.coachChatToday || null}
                nutritionGoal={appState?.nutritionGoal}
                customDeficitKcal={appState?.customDeficitKcal}
                dynamicDeficitProtectQuality={appState?.dynamicDeficitProtectQuality}
                stateHydratedFromNetwork={stateHydratedFromNetwork}
                homepageReady={homepageReady}
                catalogWorkouts={workouts}
                localDevAvailable={Boolean(health?.oauth.localDevCredentialsAvailable)}
                icuConnected={oauth.connected || Boolean(appState?.connections.icu.connected)}
                icuSkippedStravaStubs={appState?.connections.icu.skippedStravaStubs ?? 0}
                icuZwiftDirectSync={appState?.connections.icu.zwiftDirectSync ?? null}
                icuGarminDirectSync={appState?.connections.icu.garminDirectSync ?? null}
                stravaConnected={Boolean(appState?.connections.strava.connected)}
                onNavigate={(r) => navigate(r, 'dashboard_cta')}
                onOpenCalendarDate={(focusDate) => {
                  if (focusDate) {
                    setCalendarFocusReq({ date: focusDate, nonce: Date.now() });
                  }
                  setCalendarRefreshKey((k) => k + 1);
                  navigate('calendar', 'dashboard_coach_calendar');
                }}
                onOpenDailyReport={(dateYmd) => {
                  setReviewRequest({ period: 'daily', date: dateYmd, nonce: Date.now() });
                  preloadRouteResources('calendar');
                  setVisitedTabs((prev) => {
                    if (prev.has('calendar')) return prev;
                    const copy = new Set(prev);
                    copy.add('calendar');
                    return copy;
                  });
                  setRoute('calendar');
                  const nextUrl = `/calendar?tab=review&period=daily&date=${encodeURIComponent(dateYmd)}`;
                  window.history.pushState({}, '', nextUrl);
                }}
                onDismissedDailySigsUpdated={(sigs) => {
                  setAppState((prev) =>
                    prev ? { ...prev, dismissedDailyReportSigs: sigs } : prev
                  );
                }}
                onOpenWeeklyReport={(weekKey) => {
                  setReviewRequest({ period: 'weekly', weekKey, nonce: Date.now() });
                  preloadRouteResources('calendar');
                  setVisitedTabs((prev) => {
                    if (prev.has('calendar')) return prev;
                    const copy = new Set(prev);
                    copy.add('calendar');
                    return copy;
                  });
                  setRoute('calendar');
                  const nextUrl = `/calendar?tab=review&period=weekly&week=${encodeURIComponent(weekKey)}`;
                  window.history.pushState({}, '', nextUrl);
                }}
                onOpenYearlyReport={(year) => {
                  setReviewRequest({ period: 'yearly', year, nonce: Date.now() });
                  preloadRouteResources('calendar');
                  setVisitedTabs((prev) => {
                    if (prev.has('calendar')) return prev;
                    const copy = new Set(prev);
                    copy.add('calendar');
                    return copy;
                  });
                  setRoute('calendar');
                  const nextUrl = `/calendar?tab=review&period=yearly&year=${encodeURIComponent(String(year))}`;
                  window.history.pushState({}, '', nextUrl);
                }}
                onDismissedWeeksUpdated={(weeks) => {
                  setAppState((prev) =>
                    prev ? { ...prev, dismissedWeeklyReportWeeks: weeks } : prev
                  );
                }}
                onOpenAuth={() => openAuthModal('dashboard_hero')}
                onOpenPro={(trigger = 'dashboard_cta') => openProDialog(trigger)}
                onOpenFtpEstimator={() => openFtpEstimator('dashboard_card')}
                onMemoryUpdated={handleMemoryUpdated}
                onBrainUpdated={handleBrainUpdated}
                onSelectWorkout={(w, defaultDate) => openWorkout(w, 'dashboard', defaultDate)}
                onSelectActivity={openActivity}
                onActivityUpdated={handleActivityUpdated}
                onStrengthActivitiesUpdated={handleStrengthActivitiesUpdated}
                onCrossSportActivitiesUpdated={handleCrossSportActivitiesUpdated}
                onFatigueDowngradeUpdated={handleFatigueDowngradeUpdated}
                featuredWorkout={featuredWorkout}
                totalCatalogCount={catalogWorkouts.length || 956}
                onQuickSyncConnected={() => handleQuickSyncConnected('dashboard')}
                onQuickSyncLocalDev={handleQuickSyncLocalDev}
                onUploadFit={() => triggerFitUpload('dashboard_strava_stub')}
                onBatchUploadFiles={handleInlineBatchUploadFiles}
                onOpenStubRescue={() => {
                  const stubs = appState?.connections.icu.skippedStravaStubs ?? 0;
                  if (stubs > 0) {
                    setIcuStubRescue({
                      skippedStravaStubs: stubs,
                      validRides: appState?.activities?.length ?? 0,
                      zwiftDirectSync: appState?.connections.icu.zwiftDirectSync ?? null,
                      garminDirectSync: appState?.connections.icu.garminDirectSync ?? null,
                      surface: 'dashboard',
                    });
                  }
                }}
                onCalendarChanged={() => {
                  setCalendarRefreshKey((k) => k + 1);
                  refreshBackendState();
                }}
                onNutritionChanged={() => setNutritionRefreshKey((k) => k + 1)}
                onNutritionTodayUpdated={handleNutritionTodayUpdated}
                onProfileUpdated={handleProfileUpdated}
                onPlanUpdated={handlePlanUpdated}
                onOpenFuelCabinet={() => {
                  setGelPlannerFocusNonce((n) => n + 1);
                  navigate('nutrition', 'coach_fueling_card');
                }}
                onCoachChatUpdated={handleCoachChatUpdated}
                syncingReal={syncingReal || isBackgroundSyncing}
                syncFeedback={quickSyncFeedback?.surface === 'dashboard' ? quickSyncFeedback : null}
                onDismissSyncFeedback={() => setQuickSyncFeedback(null)}
              />
            </div>
          )}

          {visitedTabs.has('library') && (
            <div
              className={activeTab === 'library' ? 'spa-view-active' : 'spa-view-inactive'}
              aria-hidden={activeTab !== 'library' || undefined}
              inert={activeTab !== 'library'}
            >
              <Suspense fallback={<PageRouteSkeleton />}>
                <WorkoutLibraryView
                  active={activeTab === 'library'}
                  workouts={workouts}
                  catalogLoading={catalogLoading}
                  activeFtp={activeFtp}
                  weightKg={profile?.weightKg || 65}
                  sharedFuelPantry={sharedFuelPantry}
                  activeFuelPantryCount={activeFuelPantryCount}
                  isAuthenticated={isAuthenticated}
                  jumpTagsRequest={jumpTagsRequest}
                  isFavorite={isFavorite}
                  onToggleFavorite={(id) => handleToggleFavoriteTracked(id, 'library_card')}
                  onDeleteCustom={handleDeleteCustomTracked}
                  onSelectWorkout={(sel) => openWorkout(sel, 'library')}
                  onPreloadGelPantry={() => void GelPantryPlannerCard.preload()}
                  onOpenGelPantry={() => {
                    setGelPlannerFocusNonce((n) => n + 1);
                    navigate('nutrition', 'library_gel_pantry');
                  }}
                  onPreloadCustomForm={() => void CustomWorkoutForm.preload()}
                  onOpenCustomForm={() => {
                    analytics.track('custom_workout_open', { mode: 'new' });
                    setShowCustomForm(true);
                    setCopiedWorkout(null);
                  }}
                />
              </Suspense>
            </div>
          )}

          {visitedTabs.has('nutrition') && (
            <div
              className={activeTab === 'nutrition' ? 'spa-view-active' : 'spa-view-inactive'}
              aria-hidden={activeTab !== 'nutrition' || undefined}
              inert={activeTab !== 'nutrition'}
            >
              <Suspense fallback={<PageRouteSkeleton />}>
                {authLoading ? (
                  <PageRouteSkeleton />
                ) : isAuthenticated && profile ? (
                  <NutritionView
                    profile={profile}
                    coachBrain={appState?.coachBrain}
                    initialDate={nutritionDate}
                    initialGoal={appState?.nutritionGoal}
                    initialCustomDeficit={appState?.customDeficitKcal}
                    initialDynamicProtect={appState?.dynamicDeficitProtectQuality}
                    serverPantry={appState?.customFuelPantry}
                    serverDailySupplements={appState?.customDailySupplements}
                    initialTargetWorkout={gelMixTargetWorkout}
                    calendarWorkouts={calendarFuelTargets}
                    focusGelPlannerNonce={gelPlannerFocusNonce}
                    refreshKey={nutritionRefreshKey}
                    onClearTargetWorkout={() => setGelMixTargetWorkout(null)}
                    onOpenCalendar={() => navigate('calendar', 'nutrition_gel_calendar')}
                    onOpenLibrary={() => navigate('library', 'nutrition_gel_library')}
                    onPantrySynced={handleFuelPantrySynced}
                    onDailySupplementsSynced={handleDailySupplementsSynced}
                    onBrainUpdated={handleBrainUpdated}
                    onOpenPro={(trigger = 'nutrition') => openProDialog(trigger)}
                  />
                ) : (
                  <div className="space-y-6">
                    <GelPantryPlannerCard
                      authenticated={false}
                      ftp={activeFtp}
                      weightKg={profile?.weightKg || 65}
                      initialTargetWorkout={gelMixTargetWorkout}
                      calendarWorkouts={[]}
                      focusNonce={gelPlannerFocusNonce}
                      onClearTargetWorkout={() => setGelMixTargetWorkout(null)}
                      onOpenCalendar={() => navigate('calendar', 'nutrition_gel_calendar')}
                      onOpenLibrary={() => navigate('library', 'nutrition_gel_library')}
                      onRequireAuth={() => openAuthModal('nutrition_gel_log_meal')}
                    />
                    <AuthGateCard
                      title={pick('每日营养与热量', 'Daily Fueling & Macros')}
                      description={pick(
                        '按体重与当日骑行千焦计算热量余额，一句话快速记餐。',
                        'Calculate daily energy balance from body weight and ride kJ, and log meals in seconds.'
                      )}
                      onLogin={() => openAuthModal('auth_gate_nutrition')}
                      onBrowseLibrary={() => navigate('library', 'auth_gate')}
                    />
                  </div>
                )}
              </Suspense>
            </div>
          )}

          {visitedTabs.has('radar') && (
            <div
              className={activeTab === 'radar' ? 'spa-view-active' : 'spa-view-inactive'}
              aria-hidden={activeTab !== 'radar' || undefined}
              inert={activeTab !== 'radar'}
            >
              <Suspense fallback={<PageRouteSkeleton />}>
                {authLoading ? (
                  <PageRouteSkeleton />
                ) : isAuthenticated && profile ? (
                  <HexagonRadarView
                    profile={profile}
                    activityCount={radarDataVersion}
                    hasConnectedSource={
                      oauth.connected ||
                      Boolean(appState?.connections.icu.connected || appState?.connections.strava.connected)
                    }
                    syncingReal={syncingReal || isBackgroundSyncing}
                    onSyncYearData={() => handleQuickSyncConnected('radar')}
                    syncFeedback={quickSyncFeedback?.surface === 'radar' ? quickSyncFeedback : null}
                    onDismissSyncFeedback={() => setQuickSyncFeedback(null)}
                    onGoConnections={() => navigate('connections', 'radar_sync_feedback')}
                    onJumpToWorkoutsByTags={handleJumpToWorkoutsByTags}
                    onOpenAiCoach={(limiterKey) => {
                      setCoachPreset({
                        limiter: limiterKey,
                        durationWeeks: 4,
                        autoGenerate: true,
                        nonce: Date.now(),
                      });
                      navigate('plan', 'radar_ai_coach');
                    }}
                    onOpenPro={(trigger = 'radar') => openProDialog(trigger)}
                  />
                ) : (
                  <AuthGateCard
                    title={pick('六边形战力与成就卡', '6-Axis Power Profile')}
                    description={pick(
                      '同步骑行功率后自动生成 6 维车手画像与免费可分享战力卡。',
                      'Sync your rides to unlock your 6-axis rider profile, cohort comparisons, and shareable athlete card.'
                    )}
                    onLogin={() => openAuthModal('auth_gate_radar')}
                    onBrowseLibrary={() => navigate('library', 'auth_gate')}
                  />
                )}
              </Suspense>
            </div>
          )}

          {visitedTabs.has('calendar') && (
            <div
              className={activeTab === 'calendar' ? 'spa-view-active' : 'spa-view-inactive'}
              aria-hidden={activeTab !== 'calendar' || undefined}
              inert={activeTab !== 'calendar'}
            >
              <Suspense fallback={<PageRouteSkeleton />}>
                {authLoading ? (
                  <PageRouteSkeleton />
                ) : isAuthenticated && profile ? (
                  <CalendarHubView
                    profile={profile}
                    activePlan={appState?.activePlan || null}
                    allActivities={appState?.activities || []}
                    activitiesVersion={radarDataVersion}
                    calendarVersion={
                      calendarRefreshKey +
                      (appState?.scheduledWorkouts?.length || 0) * 17 +
                      (appState?.strengthActivities?.length || 0) * 31
                    }
                    focusRequest={calendarFocusReq}
                    icuConnected={oauth.connected || Boolean(appState?.connections.icu.connected)}
                    workouts={workouts}
                    scheduledWorkouts={appState?.scheduledWorkouts || []}
                    dismissedWeeklyReportWeeks={appState?.dismissedWeeklyReportWeeks || []}
                    onDismissedWeeksUpdated={(weeks) => {
                      setAppState((prev) =>
                        prev ? { ...prev, dismissedWeeklyReportWeeks: weeks } : prev
                      );
                    }}
                    dismissedDailyReportSigs={appState?.dismissedDailyReportSigs || []}
                    onDismissedDailySigsUpdated={(sigs) => {
                      setAppState((prev) =>
                        prev ? { ...prev, dismissedDailyReportSigs: sigs } : prev
                      );
                    }}
                    isFavorite={isFavorite}
                    initialSubtab={route === 'plan' ? 'studio' : reviewRequest ? 'review' : 'calendar'}
                    reviewRequest={reviewRequest}
                    coachPreset={coachPreset}
                    onStartLimiterBlock={(limiter) => {
                      setCoachPreset({
                        limiter,
                        durationWeeks: 4,
                        autoGenerate: Boolean(limiter),
                        nonce: Date.now(),
                      });
                    }}
                    onRequestAutoBuild4Wk={() => {
                      setCoachPreset({
                        durationWeeks: 4,
                        autoGenerate: true,
                        nonce: Date.now(),
                      });
                      navigate('plan', 'calendar_empty_4wk');
                    }}
                    onPlanUpdated={handlePlanUpdated}
                    onActivityUpdated={handleActivityUpdated}
                    onEditWorkoutInCustomForm={handleCopyAndEdit}
                    onSelectActivity={openActivity}
                    onSelectWorkout={(w, date) => openWorkout(w, 'calendar', date)}
                    onOpenNutritionDate={(dateYmd) => {
                      setNutritionDate(dateYmd);
                      navigate('nutrition', 'calendar_nutrition');
                    }}
                    onOpenPro={(trigger = 'calendar') => openProDialog(trigger)}
                    onGoConnect={() => navigate('connections', 'calendar_cta')}
                    onStateRefresh={refreshBackendState}
                  />
                ) : (
                  <AuthGateCard
                    title={pick('训练日历与专属私教', 'Training Calendar & Coach')}
                    description={pick(
                      '统一查看真实骑行、导入 ICU 日历、支持 GPX 路书地形分析与近 90 天短板个性化排课。',
                      'View completed rides, sync Intervals.icu calendars, analyze GPX course profiles, and build adaptive training blocks.'
                    )}
                    onLogin={() => openAuthModal('auth_gate_calendar')}
                    onBrowseLibrary={() => navigate('library', 'auth_gate')}
                  />
                )}
              </Suspense>
            </div>
          )}

          {visitedTabs.has('connections') && (
            <div
              className={activeTab === 'connections' ? 'spa-view-active' : 'spa-view-inactive'}
              aria-hidden={activeTab !== 'connections' || undefined}
              inert={activeTab !== 'connections'}
            >
              <Suspense fallback={<PageRouteSkeleton />}>
                {authLoading ? (
                  <PageRouteSkeleton />
                ) : isAuthenticated && appState ? (
                  <ConnectionsView
                    appState={appState}
                    localDevAvailable={Boolean(health?.oauth.localDevCredentialsAvailable)}
                    stravaClientId={health?.oauth.stravaClientId}
                    stravaAtCapacity={Boolean(health?.oauth.stravaAtCapacity)}
                    fitUploadNonce={fitUploadNonce}
                    onRegisterFitUploader={(fn) => {
                      connectionsFitUploaderRef.current = fn;
                    }}
                    onIcuStubRescue={(info) => setIcuStubRescue(info)}
                    icuOauth={oauth}
                    onStateRefresh={refreshBackendState}
                    onOpenPro={(trigger = 'connections') => openProDialog(trigger)}
                    onGoLibrary={() => navigate('library', 'connections_cta')}
                  />
                ) : (
                  <AuthGateCard
                    title={pick('平台连接与 .FIT 导入', 'Connections & .FIT Import')}
                    description={pick(
                      '连接 Intervals.icu / Strava 或直接上传码表 .FIT 文件。',
                      'Connect Intervals.icu or Strava, or upload raw .FIT / .ZIP files from your head unit.'
                    )}
                    onLogin={() => openAuthModal('auth_gate_connections')}
                    onBrowseLibrary={() => navigate('library', 'auth_gate')}
                  />
                )}
              </Suspense>
            </div>
          )}

          {route === 'privacy' && (
            <Suspense fallback={<PageRouteSkeleton />}>
              <PrivacyView onBack={() => navigate('dashboard', 'privacy_back')} />
            </Suspense>
          )}
        </div>
      </main>

      <footer className="max-w-7xl mx-auto px-5 py-5 mt-4 border-t border-[#E5E4DF] flex flex-row items-center justify-between gap-2 text-[11px] text-[#8C9099] flex-wrap">
        <div className="flex items-center gap-2.5 flex-wrap">
          <span className="font-display font-semibold text-[#5E626B]">CyclingHub</span>
          <span>·</span>
          <button
            type="button"
            onClick={() => navigate('privacy', 'footer')}
            className="hover:text-[#111214] underline underline-offset-2"
          >
            {pick('隐私与合规', 'Privacy, Terms & Refunds')}
          </button>
          <span>·</span>
          <button
            type="button"
            onClick={() => {
              navigator.clipboard?.writeText('dozetozu').catch(() => {});
              setCopiedFooterWechat(true);
              window.setTimeout(() => setCopiedFooterWechat(false), 2500);
            }}
            className="hover:text-[#111214] transition-colors"
          >
            {copiedFooterWechat
              ? pick('已复制 dozetozu', 'Copied dozetozu')
              : pick('微信：dozetozu', 'WeChat: dozetozu')}
          </button>
        </div>
        <div className="flex items-center gap-2.5">
          <PoweredByStravaBadge compact />
          <span>·</span>
          <span>Intervals.icu</span>
        </div>
      </footer>

      {/* Mobile Native-Style Fixed Bottom Tab Bar (Thumb-Friendly, Single-Row) */}
      <nav
        aria-label={pick('移动端底部导航', 'Mobile bottom navigation')}
        className="mobile-tabbar md:hidden fixed bottom-0 inset-x-0 z-40 bg-white/95 backdrop-blur-md border-t border-[#E5E4DF] pb-[env(safe-area-inset-bottom,0px)]"
      >
        <div className="grid grid-cols-6 h-13 px-1">
          {NAV_ITEMS.map((item) => {
            const active = route === item.route || (item.route === 'calendar' && route === 'plan');
            return (
              <button
                key={item.route}
                type="button"
                aria-current={active ? 'page' : undefined}
                onPointerEnter={() => preloadRouteResources(item.route)}
                onTouchStart={() => preloadRouteResources(item.route)}
                onClick={() => navigate(item.route, 'header_mobile')}
                className={`flex flex-col items-center justify-center gap-0.5 transition-colors touch-manipulation ${
                  active ? 'text-[#111214] font-semibold' : 'text-[#8C9099] active:text-[#111214]'
                }`}
              >
                <NavTabIcon route={item.route} active={active} />
                <span className="text-[10px] leading-none">{isEn ? item.shortEn : item.shortZh}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {selectedActivity && profile && (
        <ErrorBoundary variant="modal" onReset={() => setSelectedActivity(null)}>
          <Suspense
            fallback={
              <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#111214]/30 backdrop-blur-[2px]">
                <div className="px-5 py-3.5 rounded-2xl bg-white shadow-lg flex items-center gap-2.5 text-xs text-[#71717A]">
                  <span className="inline-block w-4 h-4 border-2 border-[#E5E4DF] border-t-[#111214] rounded-full animate-spin" />
                  <span>{pick('正在打开骑行分析…', 'Opening ride analysis…')}</span>
                </div>
              </div>
            }
          >
            <ActivityDetailModal
              activity={selectedActivity}
              allActivities={appState?.activities || []}
              profile={profile}
              stravaConnected={Boolean(appState?.connections.strava.connected)}
              onClose={() => setSelectedActivity(null)}
              onActivityUpdated={handleActivityUpdated}
              onBrainUpdated={handleBrainUpdated}
              onNutritionChanged={() => setNutritionRefreshKey((k) => k + 1)}
              onGoNutrition={() => navigate('nutrition')}
              onJumpWorkoutsByTags={handleJumpToWorkoutsByTags}
            />
          </Suspense>
        </ErrorBoundary>
      )}

      {selectedWorkout && (
        <ErrorBoundary
          variant="modal"
          onReset={() => {
            setSelectedWorkout(null);
            setSelectedWorkoutDate(undefined);
          }}
        >
          <Suspense fallback={null}>
            <WorkoutModal
              workout={selectedWorkout}
              ftp={activeFtp}
              weightKg={profile?.weightKg}
              defaultDate={selectedWorkoutDate}
              authenticated={isAuthenticated}
              icuConnected={isAuthenticated && (oauth.connected || Boolean(appState?.connections.icu.connected))}
              scheduledWorkouts={appState?.scheduledWorkouts || []}
              customFuelPantry={appState?.customFuelPantry}
              coachBrainUpdatedAt={appState?.coachBrain?.updatedAt}
              onClose={() => {
                setSelectedWorkout(null);
                setSelectedWorkoutDate(undefined);
              }}
              isFavorite={isFavorite(selectedWorkout.id)}
              onToggleFavorite={(id) => handleToggleFavoriteTracked(id, 'workout_modal')}
              onCopyAndEdit={handleCopyAndEdit}
              onAdaptWithCoach={(w, targetDate) => {
                if (!isAuthenticated) {
                  openAuthModal('workout_modal_adapt');
                  return;
                }
                setSelectedWorkout(null);
                setSelectedWorkoutDate(undefined);
                navigate('dashboard', 'workout_modal');
                const durMin = Math.max(15, Math.round((w.duration_seconds || 3600) / 60));
                const npPct = Math.round((w.normalized_power_pct || 0.7) * 100);
                const now = new Date();
                const todayLocal = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
                const isFutureTarget = Boolean(targetDate && targetDate > todayLocal);
                const prompt = isFutureTarget
                  ? isEn
                    ? `Review my scheduled "${w.name}" on ${targetDate} (${durMin}m, NP ${npPct}% FTP). Based on my current load trend and surrounding calendar days, should I keep it as-is on ${targetDate} or adapt its duration/intensity into an updated workout card for ${targetDate}?`
                    : `我计划在 ${targetDate} 骑「${w.name}」（原课 ${durMin} 分钟 · NP ${npPct}% FTP），请结合我当前的负荷恢复趋势与 ${targetDate} 前后的日历安排，评估 ${targetDate} 当天按原课练是否合适，或微调时长/强度并生成适合 ${targetDate} 的新课表卡片给我`
                  : isEn
                    ? `I picked "${w.name}"${targetDate ? ` (for ${targetDate})` : ''} (${durMin}m, NP ${npPct}% FTP). Based on my current readiness, recent load, and calendar, tell me if I should ride it today as-is or adapt its duration/intensity into a custom workout card for me.`
                    : `我看中了「${w.name}」${targetDate ? `（计划排在 ${targetDate}）` : ''}（原课 ${durMin} 分钟 · NP ${npPct}% FTP），请结合我当前的恢复状态、近期负荷和日历安排，评估今天直接练还是按我的状态微调时长/强度并生成新课表卡片给我`;
                dispatchExternalCoachPrompt({
                  prompt,
                  chipId: 'adapt_library_workout',
                });
              }}
              onGoConnect={() => (isAuthenticated ? navigate('connections', 'workout_modal') : openAuthModal('workout_modal'))}
              onGoCalendar={() => navigate('calendar', 'workout_modal')}
              onCustomizeGelMix={handleCustomizeGelMix}
              onRequireAuth={() => openAuthModal('workout_modal_schedule')}
              onScheduled={refreshBackendState}
            />
          </Suspense>
        </ErrorBoundary>
      )}

      {showCustomForm && (
        <ErrorBoundary
          variant="modal"
          onReset={() => {
            setShowCustomForm(false);
            setCopiedWorkout(null);
          }}
        >
          <Suspense
            fallback={
              <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#111214]/30 backdrop-blur-[2px]">
                <div className="px-5 py-3.5 rounded-2xl bg-white shadow-lg flex items-center gap-2.5 text-xs text-[#71717A]">
                  <span className="inline-block w-4 h-4 border-2 border-[#E5E4DF] border-t-[#111214] rounded-full animate-spin" />
                  <span>{pick('正在打开课程编辑器…', 'Opening workout builder…')}</span>
                </div>
              </div>
            }
          >
            <CustomWorkoutForm
              onSave={(workout, mode) => {
                analytics.track('custom_workout_save', {
                  blockCount: workout.blocks.length,
                  durationSec: workout.duration_seconds,
                  isCopy: mode === 'create' && Boolean(copiedWorkout),
                });
                if (mode === 'update') {
                  updateCustomWorkout(workout.id, workout);
                } else {
                  addCustomWorkout(workout);
                }
                if (workout.favoriteAt && !isFavorite(workout.id)) {
                  toggleFavorite(workout.id);
                }
                setShowCustomForm(false);
                setCopiedWorkout(null);
                navigate('library', 'custom_workout_save');
              }}
              onCancel={() => {
                setShowCustomForm(false);
                setCopiedWorkout(null);
              }}
              initialWorkout={copiedWorkout}
            />
          </Suspense>
        </ErrorBoundary>
      )}

      {showAuthModal && (
        <ErrorBoundary variant="modal" onReset={() => setShowAuthModal(false)}>
          <Suspense fallback={null}>
            <AuthModal
              open={showAuthModal}
              oauthConfig={health?.oauth}
              onClose={() => setShowAuthModal(false)}
              onAuthenticated={(user, state) => {
                applyAuthenticatedState(user, state);
                oauth.syncFromStorage();
              }}
            />
          </Suspense>
        </ErrorBoundary>
      )}

      {isAuthenticated && profile && (proDialogMounted || showProDialog) && (
        <ErrorBoundary variant="modal" onReset={() => setShowProDialog(false)}>
          <Suspense fallback={null}>
            <ProUpgradeDialog
              open={showProDialog}
              profile={profile}
              orders={appState?.orders}
              trigger={proTrigger}
              membershipConfig={health?.membership}
              onClose={() => setShowProDialog(false)}
              onProfileUpdated={handleProfileUpdated}
            />
          </Suspense>
        </ErrorBoundary>
      )}

      {showFtpEstimator && isAuthenticated && profile && (
        <ErrorBoundary variant="modal" onReset={() => setShowFtpEstimator(false)}>
          <Suspense
            fallback={
              <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#111214]/30 backdrop-blur-[2px]">
                <div className="px-5 py-3.5 rounded-2xl bg-white shadow-lg flex items-center gap-2.5 text-xs text-[#71717A]">
                  <span className="inline-block w-4 h-4 border-2 border-[#E5E4DF] border-t-[#111214] rounded-full animate-spin" />
                  <span>{pick('正在计算当前 FTP…', 'Estimating current FTP…')}</span>
                </div>
              </div>
            }
          >
            <FtpEstimatorModal
              open={showFtpEstimator}
              profile={profile}
              onClose={() => setShowFtpEstimator(false)}
              onProfileUpdated={handleProfileUpdated}
              onConnectIcu={() => oauth.connect(health?.oauth.icuClientId)}
              onGoConnections={() => navigate('connections')}
              onStartBlockPlan={() => {
                setCoachPreset({
                  durationWeeks: 4,
                  autoGenerate: true,
                  nonce: Date.now(),
                });
                navigate('plan', 'ftp_modal_4wk');
              }}
            />
          </Suspense>
        </ErrorBoundary>
      )}
      {icuStubRescue && (
        <ErrorBoundary variant="modal" onReset={() => setIcuStubRescue(null)}>
          <Suspense fallback={null}>
            <IcuStubRescueDialog
              open={Boolean(icuStubRescue)}
              skippedStravaStubs={icuStubRescue.skippedStravaStubs}
              validRides={icuStubRescue.validRides ?? appState?.activities?.length ?? 0}
              surface={icuStubRescue.surface}
              zwiftDirectSync={
                icuStubRescue.zwiftDirectSync ?? appState?.connections.icu.zwiftDirectSync ?? null
              }
              garminDirectSync={
                icuStubRescue.garminDirectSync ?? appState?.connections.icu.garminDirectSync ?? null
              }
              syncing={syncingReal}
              onResync={() =>
                handleQuickSyncConnected(icuStubRescue.surface === 'radar' ? 'radar' : 'dashboard')
              }
              onUploadFitZip={() => triggerFitUpload('icu_stub_rescue')}
              onBatchUploadFiles={handleInlineBatchUploadFiles}
              onClose={() => setIcuStubRescue(null)}
            />
          </Suspense>
        </ErrorBoundary>
      )}
    </div>
  );
}

export default App;
