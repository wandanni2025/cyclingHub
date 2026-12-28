import { useState, useMemo, useEffect, useCallback, lazy, Suspense } from 'react';
import type { AppRoute, AthleteProfile, TrainingPlan, Workout } from './types';
import { useFTP } from './hooks/useFTP';
import { useFilters } from './hooks/useFilters';
import { useIntervalsOAuth } from './hooks/useIntervalsOAuth';
import { useFavorites } from './hooks/useFavorites';
import { useCustomWorkouts } from './hooks/useCustomWorkouts';
import { loadWorkoutCatalogIndex } from './services/workoutCatalog';
import { apiClient, type ClientAppState, type ServerHealth } from './services/apiClient';
import { WorkoutCard } from './components/WorkoutCard';
import { WorkoutModal } from './components/WorkoutModal';
import { FilterBar } from './components/FilterBar';
import { OAuthCallback } from './components/OAuthCallback';
import { DashboardView } from './components/DashboardView';
import { ProUpgradeDialog } from './components/ProUpgradeDialog';

const CustomWorkoutForm = lazy(() =>
  import('./components/CustomWorkoutForm').then((m) => ({ default: m.CustomWorkoutForm }))
);
const HexagonRadarView = lazy(() =>
  import('./components/HexagonRadarView').then((m) => ({ default: m.HexagonRadarView }))
);
const RacePlanView = lazy(() =>
  import('./components/RacePlanView').then((m) => ({ default: m.RacePlanView }))
);
const ConnectionsView = lazy(() =>
  import('./components/ConnectionsView').then((m) => ({ default: m.ConnectionsView }))
);

const ROUTE_TO_PATH: Record<AppRoute, string> = {
  dashboard: '/',
  library: '/library',
  radar: '/radar',
  plan: '/plan',
  connections: '/connections',
};

function pathToRoute(pathname: string): AppRoute {
  if (pathname.startsWith('/library')) return 'library';
  if (pathname.startsWith('/radar')) return 'radar';
  if (pathname.startsWith('/plan')) return 'plan';
  if (pathname.startsWith('/connections')) return 'connections';
  return 'dashboard';
}

const NAV_ITEMS: Array<{ route: AppRoute; label: string }> = [
  { route: 'dashboard', label: '总览' },
  { route: 'library', label: '课表库' },
  { route: 'radar', label: '能力雷达' },
  { route: 'plan', label: 'AI 备赛' },
  { route: 'connections', label: '连接中心' },
];

function App() {
  const { ftp, setFtp } = useFTP();
  const oauth = useIntervalsOAuth();
  const { toggleFavorite, isFavorite, applyFavorites } = useFavorites();
  const { customWorkouts, addCustomWorkout, deleteCustomWorkout } = useCustomWorkouts();

  const [route, setRoute] = useState<AppRoute>(() => pathToRoute(window.location.pathname));
  const [ftpInput, setFtpInput] = useState(String(ftp));
  const [weightInput, setWeightInput] = useState('54');
  const [selectedWorkout, setSelectedWorkout] = useState<Workout | null>(null);
  const [search, setSearch] = useState('');
  const [showCustomForm, setShowCustomForm] = useState(false);
  const [copiedWorkout, setCopiedWorkout] = useState<Workout | null>(null);
  const [showProDialog, setShowProDialog] = useState(false);
  const [fontStyle, setFontStyle] = useState<'editorial' | 'sans'>(() => {
    const saved = localStorage.getItem('chub_font_style');
    return saved === 'sans' ? 'sans' : 'editorial';
  });

  useEffect(() => {
    document.documentElement.setAttribute('data-font-style', fontStyle);
    localStorage.setItem('chub_font_style', fontStyle);
  }, [fontStyle]);

  const [catalogWorkouts, setCatalogWorkouts] = useState<Workout[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [appState, setAppState] = useState<ClientAppState | null>(null);
  const [health, setHealth] = useState<ServerHealth | null>(null);
  const [syncingReal, setSyncingReal] = useState(false);

  const isOAuthCallback =
    window.location.pathname === '/oauth/callback' ||
    window.location.pathname === '/oauth/strava/callback';

  const navigate = useCallback((next: AppRoute) => {
    setRoute(next);
    const targetPath = ROUTE_TO_PATH[next];
    if (window.location.pathname !== targetPath) {
      window.history.pushState({}, '', targetPath);
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  useEffect(() => {
    const onPop = () => setRoute(pathToRoute(window.location.pathname));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const refreshBackendState = useCallback(() => {
    apiClient
      .getState()
      .then((s) => {
        setAppState(s);
        setWeightInput(String(s.profile.weightKg));
        if (s.profile.ftp) {
          setFtp(s.profile.ftp);
          setFtpInput(String(s.profile.ftp));
        }
      })
      .catch(() => {});
  }, [setFtp]);

  useEffect(() => {
    if (isOAuthCallback) return;
    oauth.syncFromStorage();
    refreshBackendState();
    apiClient.getHealth().then(setHealth).catch(() => {});

    loadWorkoutCatalogIndex()
      .then((list) => setCatalogWorkouts(list))
      .catch(() => {
        setCatalogWorkouts([]);
      })
      .finally(() => setCatalogLoading(false));
  }, [isOAuthCallback]); // eslint-disable-line react-hooks/exhaustive-deps

  const workouts = useMemo(() => {
    return applyFavorites([...customWorkouts, ...catalogWorkouts]);
  }, [catalogWorkouts, customWorkouts, applyFavorites]);

  const searchedWorkouts = useMemo(() => {
    if (!search.trim()) return workouts;
    const q = search.toLowerCase();
    return workouts.filter(
      (w) =>
        w.name.toLowerCase().includes(q) ||
        w.description?.toLowerCase().includes(q) ||
        w.category.toLowerCase().includes(q) ||
        w.tags.some((t) => t.toLowerCase().includes(q))
    );
  }, [workouts, search]);

  const {
    filtered,
    counts,
    selectedDurations,
    selectedIntensities,
    selectedTags,
    intensityRange,
    sortMode,
    showFavoritesOnly,
    allTagKeys,
    toggleDuration,
    toggleIntensity,
    toggleTag,
    setIntensityMin,
    setIntensityMax,
    setSortMode,
    setShowFavoritesOnly,
    TAG_DISPLAY_LABELS,
  } = useFilters(searchedWorkouts);

  useEffect(() => {
    setFtpInput(String(ftp));
  }, [ftp]);

  const handleFtpSubmit = () => {
    const val = parseInt(ftpInput, 10);
    if (!isNaN(val) && val >= 50 && val <= 600) {
      setFtp(val);
      apiClient
        .updateProfile({ ftp: val })
        .then((r) => setAppState((prev) => (prev ? { ...prev, profile: r.profile } : prev)))
        .catch(() => {});
    }
  };

  const handleWeightSubmit = () => {
    const val = parseFloat(weightInput);
    if (!isNaN(val) && val >= 35 && val <= 150) {
      apiClient
        .updateProfile({ weightKg: val })
        .then((r) => setAppState((prev) => (prev ? { ...prev, profile: r.profile } : prev)))
        .catch(() => {});
    }
  };

  const handleJumpToWorkoutsByTags = useCallback(
    (tags: string[]) => {
      for (const existing of Array.from(selectedTags)) {
        toggleTag(existing);
      }
      for (const t of tags.slice(0, 2)) {
        toggleTag(t);
      }
      navigate('library');
    },
    [selectedTags, toggleTag, navigate]
  );

  const handleCopyAndEdit = useCallback((w: Workout) => {
    setCopiedWorkout(w);
    setSelectedWorkout(null);
    setShowCustomForm(true);
  }, []);

  const handleProfileUpdated = useCallback((p: AthleteProfile) => {
    setAppState((prev) => (prev ? { ...prev, profile: p } : prev));
  }, []);

  const handlePlanUpdated = useCallback((plan: TrainingPlan) => {
    setAppState((prev) => (prev ? { ...prev, activePlan: plan } : prev));
  }, []);

  if (isOAuthCallback) {
    return <OAuthCallback />;
  }

  const profile: AthleteProfile = appState?.profile || {
    id: 'guest',
    nickname: '骑行者',
    gender: 'F',
    ageGroup: '30-39',
    weightKg: parseFloat(weightInput) || 54,
    province: '浙江',
    ftp,
    membership: 'free',
  };

  const featuredWorkout = useMemo(() => {
    return (
      catalogWorkouts.find(
        (w) =>
          (w.tags.includes('sweetspot') || w.tags.includes('threshold')) &&
          w.duration_seconds >= 3600 &&
          w.duration_seconds <= 5400
      ) || catalogWorkouts[0]
    );
  }, [catalogWorkouts]);

  const handleQuickSyncLocalDev = useCallback(async () => {
    setSyncingReal(true);
    try {
      await apiClient.syncLocalDevCredentials();
      refreshBackendState();
    } finally {
      setSyncingReal(false);
    }
  }, [refreshBackendState]);

  const isPro = profile.membership === 'pro' || profile.membership === 'pro_race';

  return (
    <div className="min-h-screen bg-[#F6F6F3] text-[#111214]">
      {/* Swiss Editorial Light Sticky Top Bar */}
      <header className="sticky top-0 z-40 bg-white/95 backdrop-blur-md border-b border-[#E5E4DF]">
        <div className="max-w-7xl mx-auto px-5 h-14 flex items-center justify-between gap-4">
          {/* Left Wordmark */}
          <button
            type="button"
            onClick={() => navigate('dashboard')}
            className="font-display text-lg font-bold tracking-tight text-[#111214] shrink-0"
          >
            CyclingHub
          </button>

          {/* Center Clean Text Tabs with thin terracotta underline */}
          <nav className="flex items-center gap-1 sm:gap-6 h-full overflow-x-auto" aria-label="主导航">
            {NAV_ITEMS.map((item) => {
              const active = route === item.route;
              return (
                <button
                  key={item.route}
                  type="button"
                  onClick={() => navigate(item.route)}
                  className={`relative h-full px-1.5 text-[13px] transition-colors shrink-0 flex items-center ${
                    active ? 'text-[#111214] font-semibold' : 'text-[#5E626B] hover:text-[#111214]'
                  }`}
                >
                  {item.label}
                  {active && (
                    <span className="absolute bottom-0 left-0 right-0 h-[2px] bg-[#D94E1F] rounded-full" />
                  )}
                </button>
              );
            })}
          </nav>

          {/* Right: Crisp Tabular FTP/Weight + Minimal Black Pro Pill */}
          <div className="flex items-center gap-3 shrink-0">
            <div className="hidden sm:flex items-center text-xs text-[#5E626B] gap-1 num-tabular bg-[#FAF9F6] border border-[#E5E4DF] rounded-full px-3 py-1">
              <input
                type="number"
                value={ftpInput}
                onChange={(e) => setFtpInput(e.target.value)}
                onBlur={handleFtpSubmit}
                onKeyDown={(e) => e.key === 'Enter' && handleFtpSubmit()}
                aria-label="FTP 瓦数"
                className="w-9 bg-transparent text-[#111214] font-semibold text-right focus:outline-none"
              />
              <span>W</span>
              <span className="text-[#D0CEC7] mx-1">·</span>
              <input
                type="number"
                step="0.5"
                value={weightInput}
                onChange={(e) => setWeightInput(e.target.value)}
                onBlur={handleWeightSubmit}
                onKeyDown={(e) => e.key === 'Enter' && handleWeightSubmit()}
                aria-label="体重公斤"
                className="w-8 bg-transparent text-[#111214] font-semibold text-right focus:outline-none"
              />
              <span>kg</span>
            </div>

            <button
              type="button"
              onClick={() => setFontStyle((prev) => (prev === 'editorial' ? 'sans' : 'editorial'))}
              title={fontStyle === 'editorial' ? '当前：思源宋体标题 + MiSans 正文（点击切纯 MiSans 无衬线）' : '当前：全站 MiSans 无衬线（点击切思源宋体杂志风）'}
              className="px-2.5 py-1 rounded-full text-[11px] bg-[#FAF9F6] hover:bg-[#EFECE6] border border-[#E5E4DF] text-[#5E626B] hover:text-[#111214] transition-colors"
            >
              {fontStyle === 'editorial' ? '宋体·杂志' : 'MiSans·黑体'}
            </button>

            <button
              type="button"
              onClick={() => setShowProDialog(true)}
              className={`px-3.5 py-1.5 rounded-full text-xs font-medium transition-colors ${
                isPro
                  ? 'bg-[#F6F6F3] text-[#111214] border border-[#D0CEC7] hover:bg-[#ECEAE3]'
                  : 'bg-[#111214] hover:bg-[#2A2C30] text-white'
              }`}
            >
              {isPro ? 'Pro ✓' : 'Pro'}
            </button>
          </div>
        </div>
      </header>

      {/* Main Canvas */}
      <main className="max-w-7xl mx-auto px-5 py-7">
        {route === 'dashboard' && (
          <DashboardView
            profile={profile}
            activities={appState?.activities || []}
            isDemoData={Boolean(appState?.isDemoData)}
            localDevAvailable={Boolean(health?.oauth.localDevCredentialsAvailable)}
            icuConnected={oauth.connected || Boolean(appState?.connections.icu.connected)}
            stravaConnected={Boolean(appState?.connections.strava.connected)}
            writebackEnabled={Boolean(appState?.stravaWritebackSettings.enabled)}
            onNavigate={navigate}
            onOpenPro={() => setShowProDialog(true)}
            onSelectWorkout={setSelectedWorkout}
            featuredWorkout={featuredWorkout}
            totalCatalogCount={catalogWorkouts.length}
            onQuickSyncLocalDev={handleQuickSyncLocalDev}
            syncingReal={syncingReal}
          />
        )}

        {route === 'library' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div className="flex-1 min-w-[240px] max-w-md">
                <input
                  type="text"
                  placeholder="搜索 1,390+ 课表名称、阈值、甜区、VO2max…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="w-full px-4 py-2 bg-white border border-[#E5E4DF] rounded-xl text-sm text-[#111214] placeholder-[#8C9099] focus:outline-none focus:border-[#111214]"
                />
              </div>
              <button
                type="button"
                onClick={() => {
                  setShowCustomForm(true);
                  setCopiedWorkout(null);
                }}
                className="px-4 py-2 bg-[#111214] hover:bg-[#2A2C30] text-white text-xs font-medium rounded-xl transition-colors"
              >
                + 自定义课程
              </button>
            </div>

            <FilterBar
              selectedDurations={selectedDurations}
              selectedIntensities={selectedIntensities}
              selectedTags={selectedTags}
              intensityRange={intensityRange}
              sortMode={sortMode}
              showFavoritesOnly={showFavoritesOnly}
              allTagKeys={allTagKeys}
              tagDisplayLabels={TAG_DISPLAY_LABELS}
              counts={counts}
              totalFiltered={filtered.length}
              totalAll={searchedWorkouts.length}
              onToggleDuration={toggleDuration}
              onToggleIntensity={toggleIntensity}
              onToggleTag={toggleTag}
              onSetIntensityMin={setIntensityMin}
              onSetIntensityMax={setIntensityMax}
              onSetSortMode={setSortMode}
              onSetShowFavoritesOnly={setShowFavoritesOnly}
            />

            {catalogLoading && workouts.length === 0 ? (
              <div className="text-center py-16 text-[#8C9099] text-sm">正在加载课表索引…</div>
            ) : filtered.length === 0 ? (
              <div className="text-center py-20 text-[#8C9099] text-sm">没有匹配的训练课程，请调整筛选条件</div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3.5">
                {filtered.map((w, idx) => (
                  <div key={w.id} className={idx >= 12 ? 'workout-card-deferred' : undefined}>
                    <WorkoutCard
                      workout={w}
                      ftp={ftp}
                      onSelect={setSelectedWorkout}
                      isFavorite={isFavorite(w.id)}
                      onToggleFavorite={toggleFavorite}
                      isCustom={w.source === 'custom'}
                      onDeleteCustom={deleteCustomWorkout}
                    />
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        <Suspense fallback={<div className="py-16 text-center text-sm text-[#8C9099]">正在加载模块…</div>}>
          {route === 'radar' && (
            <HexagonRadarView
              profile={profile}
              onJumpToWorkoutsByTags={handleJumpToWorkoutsByTags}
              onOpenPro={() => setShowProDialog(true)}
            />
          )}

          {route === 'plan' && (
            <RacePlanView
              profile={profile}
              activePlan={appState?.activePlan || null}
              icuConnected={oauth.connected || Boolean(appState?.connections.icu.connected)}
              onPlanUpdated={handlePlanUpdated}
              onEditWorkoutInCustomForm={handleCopyAndEdit}
              onOpenPro={() => setShowProDialog(true)}
              onGoConnect={() => navigate('connections')}
            />
          )}

          {route === 'connections' && appState && (
            <ConnectionsView
              appState={appState}
              localDevAvailable={Boolean(health?.oauth.localDevCredentialsAvailable)}
              icuOauth={oauth}
              onStateRefresh={refreshBackendState}
              onOpenPro={() => setShowProDialog(true)}
            />
          )}
        </Suspense>
      </main>

      {selectedWorkout && (
        <WorkoutModal
          workout={selectedWorkout}
          ftp={ftp}
          icuConnected={oauth.connected || Boolean(appState?.connections.icu.connected)}
          onClose={() => setSelectedWorkout(null)}
          isFavorite={isFavorite(selectedWorkout.id)}
          onToggleFavorite={toggleFavorite}
          onCopyAndEdit={handleCopyAndEdit}
          onGoConnect={() => navigate('connections')}
        />
      )}

      {showCustomForm && (
        <Suspense fallback={null}>
          <CustomWorkoutForm
            onSave={(workout) => {
              addCustomWorkout(workout);
              if (workout.favoriteAt && !isFavorite(workout.id)) {
                toggleFavorite(workout.id);
              }
              setShowCustomForm(false);
              setCopiedWorkout(null);
              navigate('library');
            }}
            onCancel={() => {
              setShowCustomForm(false);
              setCopiedWorkout(null);
            }}
            initialWorkout={copiedWorkout}
          />
        </Suspense>
      )}

      <ProUpgradeDialog
        open={showProDialog}
        profile={profile}
        onClose={() => setShowProDialog(false)}
        onProfileUpdated={handleProfileUpdated}
      />
    </div>
  );
}

export default App;
