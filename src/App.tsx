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
import { shimenMountainWorkouts } from './data/shimenMountainWorkouts';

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

const NAV_ITEMS: Array<{ route: AppRoute; label: string; badge?: string }> = [
  { route: 'dashboard', label: '总览' },
  { route: 'library', label: '课表库' },
  { route: 'radar', label: '能力雷达', badge: 'PRO' },
  { route: 'plan', label: 'AI 备赛', badge: 'PRO' },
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

  // Lazy-loaded slim workout catalog (first-load JS reduced from 3.4MB to ~300KB!)
  const [catalogWorkouts, setCatalogWorkouts] = useState<Workout[]>(shimenMountainWorkouts);
  const [catalogLoading, setCatalogLoading] = useState(true);

  // BFF App State + Domestic StepFun LLM Health
  const [appState, setAppState] = useState<ClientAppState | null>(null);
  const [health, setHealth] = useState<ServerHealth | null>(null);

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
      .catch(() => {
        // BFF offline fallback keeps free workout library fully functional
      });
  }, [setFtp]);

  useEffect(() => {
    if (isOAuthCallback) return;
    oauth.syncFromStorage();
    refreshBackendState();
    apiClient.getHealth().then(setHealth).catch(() => {});

    loadWorkoutCatalogIndex()
      .then((list) => setCatalogWorkouts(list))
      .catch(() => {
        setCatalogWorkouts(shimenMountainWorkouts);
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
      apiClient.updateProfile({ ftp: val }).then((r) => {
        setAppState((prev) => (prev ? { ...prev, profile: r.profile } : prev));
      }).catch(() => {});
    }
  };

  const handleWeightSubmit = () => {
    const val = parseFloat(weightInput);
    if (!isNaN(val) && val >= 35 && val <= 150) {
      apiClient.updateProfile({ weightKg: val }).then((r) => {
        setAppState((prev) => (prev ? { ...prev, profile: r.profile } : prev));
      }).catch(() => {});
    }
  };

  const handleJumpToWorkoutsByTags = useCallback(
    (tags: string[]) => {
      // Clear currently active tags then activate target limiter tags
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

  const isPro = profile.membership === 'pro' || profile.membership === 'pro_race';
  const llmStatus = health?.llm.configured
    ? `国产模型 ${health.llm.provider} · ${health.llm.model}`
    : '规则引擎（配置 StepFun Key 启用大模型解读）';

  return (
    <div className="min-h-screen bg-gray-950 text-gray-100">
      {/* Unified Sticky Top Bar */}
      <header className="sticky top-0 z-40 bg-gray-950/92 backdrop-blur-md border-b border-gray-800">
        <div className="max-w-7xl mx-auto px-4 py-3">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            {/* Brand + Nav */}
            <div className="flex items-center gap-5 flex-wrap">
              <button
                type="button"
                onClick={() => navigate('dashboard')}
                className="flex items-center gap-2 text-left shrink-0"
              >
                <span className="w-8 h-8 rounded-xl bg-gradient-to-br from-cyan-400 to-emerald-500 text-gray-950 font-black text-sm flex items-center justify-center">
                  CH
                </span>
                <div>
                  <div className="text-sm font-extrabold text-white leading-tight">
                    CyclingHub <span className="text-cyan-400">× AI Coach</span>
                  </div>
                  <div className="text-[10px] text-gray-500 leading-tight">国内骑友功率课表与 AI 私教</div>
                </div>
              </button>

              <nav className="flex items-center gap-1" aria-label="主导航">
                {NAV_ITEMS.map((item) => {
                  const active = route === item.route;
                  return (
                    <button
                      key={item.route}
                      type="button"
                      onClick={() => navigate(item.route)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors flex items-center gap-1.5 ${
                        active
                          ? 'bg-gray-800 text-white border border-gray-700'
                          : 'text-gray-400 hover:text-white hover:bg-gray-900'
                      }`}
                    >
                      <span>{item.label}</span>
                      {item.badge && (
                        <span
                          className={`px-1 py-0.2 rounded text-[9px] font-bold ${
                            isPro
                              ? 'bg-emerald-500/20 text-emerald-300'
                              : 'bg-amber-500/20 text-amber-300'
                          }`}
                        >
                          {item.badge}
                        </span>
                      )}
                    </button>
                  );
                })}
              </nav>
            </div>

            {/* Right Controls: FTP + Weight + Pro Badge */}
            <div className="flex items-center gap-2.5 flex-wrap">
              <div className="flex items-center bg-gray-900 border border-gray-800 rounded-lg px-2 py-1 text-xs gap-1.5">
                <span className="text-gray-500">FTP</span>
                <input
                  type="number"
                  value={ftpInput}
                  onChange={(e) => setFtpInput(e.target.value)}
                  onBlur={handleFtpSubmit}
                  onKeyDown={(e) => e.key === 'Enter' && handleFtpSubmit()}
                  aria-label="FTP 瓦数"
                  className="w-12 bg-transparent text-white text-right font-mono focus:outline-none"
                />
                <span className="text-gray-500">W</span>
                <span className="text-gray-700">|</span>
                <input
                  type="number"
                  step="0.5"
                  value={weightInput}
                  onChange={(e) => setWeightInput(e.target.value)}
                  onBlur={handleWeightSubmit}
                  onKeyDown={(e) => e.key === 'Enter' && handleWeightSubmit()}
                  aria-label="体重公斤"
                  className="w-10 bg-transparent text-white text-right font-mono focus:outline-none"
                />
                <span className="text-gray-500">kg</span>
              </div>

              <button
                type="button"
                onClick={() => setShowProDialog(true)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                  isPro
                    ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/40 hover:bg-emerald-500/25'
                    : 'bg-amber-500 hover:bg-amber-400 text-gray-950'
                }`}
              >
                {isPro ? 'PRO 会员 ✓' : '升级 Pro'}
              </button>
            </div>
          </div>
        </div>
      </header>

      {/* Main Content Area */}
      <main className="max-w-7xl mx-auto px-4 py-5">
        {route === 'dashboard' && (
          <DashboardView
            profile={profile}
            activities={appState?.activities || []}
            icuConnected={oauth.connected || Boolean(appState?.connections.icu.connected)}
            stravaConnected={Boolean(appState?.connections.strava.connected)}
            writebackEnabled={Boolean(appState?.stravaWritebackSettings.enabled)}
            llmStatus={llmStatus}
            onNavigate={navigate}
            onOpenPro={() => setShowProDialog(true)}
          />
        )}

        {route === 'library' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div className="flex-1 min-w-[240px] max-w-md">
                <input
                  type="text"
                  placeholder="搜索 1,396+ 训练名称、石门山、阈值、VO2max..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="w-full px-4 py-2 bg-gray-900 border border-gray-700 rounded-xl text-sm text-white placeholder-gray-500 focus:outline-none focus:border-cyan-500"
                />
              </div>
              <button
                type="button"
                onClick={() => {
                  setShowCustomForm(true);
                  setCopiedWorkout(null);
                }}
                className="px-3.5 py-2 bg-cyan-500 hover:bg-cyan-400 text-gray-950 text-xs font-bold rounded-xl transition-colors"
              >
                + 自定义拖拽课程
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

            {catalogLoading && workouts.length <= 4 ? (
              <div className="text-center py-16 text-gray-400 text-sm">正在极速加载课表索引...</div>
            ) : filtered.length === 0 ? (
              <div className="text-center py-20 text-gray-500">
                <p className="text-3xl mb-2">🔍</p>
                <p>没有匹配的训练课程，请调整筛选条件</p>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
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

        <Suspense fallback={<div className="py-16 text-center text-sm text-gray-400">正在加载模块...</div>}>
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
              icuOauth={oauth}
              onStateRefresh={refreshBackendState}
              onOpenPro={() => setShowProDialog(true)}
            />
          )}
        </Suspense>
      </main>

      {/* Workout Detail Modal */}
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

      {/* Custom Workout Editor (preserves repeat groups for native ICU workout_doc) */}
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

      {/* Pro Upgrade & Domestic Payment Modal */}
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
