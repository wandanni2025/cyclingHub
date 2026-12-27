import { useState, useMemo, useEffect, useCallback } from 'react';
import { Workout } from './types';
import { useFTP } from './hooks/useFTP';
import { useFilters } from './hooks/useFilters';
import { useIntervalsOAuth } from './hooks/useIntervalsOAuth';
import { useFavorites } from './hooks/useFavorites';
import { useCustomWorkouts } from './hooks/useCustomWorkouts';
import { WorkoutCard } from './components/WorkoutCard';
import { WorkoutModal } from './components/WorkoutModal';
import { FilterBar } from './components/FilterBar';
import { CustomWorkoutForm } from './components/CustomWorkoutForm';
import { OAuthCallback } from './components/OAuthCallback';
import { IntervalsConnect } from './components/IntervalsConnect';
import workoutsData from './data/workouts.json';
import { shimenMountainWorkouts } from './data/shimenMountainWorkouts';

function App() {
  const { ftp, setFtp } = useFTP();
  const oauth = useIntervalsOAuth();
  const { toggleFavorite, isFavorite, applyFavorites } = useFavorites();
  const { customWorkouts, addCustomWorkout, deleteCustomWorkout } = useCustomWorkouts();
  const [ftpInput, setFtpInput] = useState(String(ftp));
  const [selectedWorkout, setSelectedWorkout] = useState<Workout | null>(null);
  const [search, setSearch] = useState('');
  const [showCustomForm, setShowCustomForm] = useState(false);
  const [copiedWorkout, setCopiedWorkout] = useState<Workout | null>(null);

  // Check if we're on the OAuth callback route
  const isOAuthCallback = window.location.pathname === '/oauth/callback';

  // 当从 OAuth 回调页返回主页时，同步 localStorage 中的 token/athlete 状态
  // 因为 OAuthCallback 组件中的 useIntervalsOAuth 实例写入了 localStorage，
  // 但 App 中的实例的 React state 不会自动更新
  useEffect(() => {
    if (!isOAuthCallback) {
      oauth.syncFromStorage();
    }
  }, [isOAuthCallback]);

  const baseWorkouts = [...shimenMountainWorkouts, ...(workoutsData as Workout[])];

  // Merge system + custom workouts, then apply favorites
  const workouts = useMemo(() => {
    const merged = [...customWorkouts, ...baseWorkouts];
    return applyFavorites(merged);
  }, [baseWorkouts, customWorkouts, applyFavorites]);

  // Apply search filter first, then useFilters
  const searchedWorkouts = useMemo(() => {
    if (!search.trim()) return workouts;
    const q = search.toLowerCase();
    return workouts.filter(
      w =>
        w.name.toLowerCase().includes(q) ||
        w.description?.toLowerCase().includes(q) ||
        w.category.toLowerCase().includes(q) ||
        w.tags.some(t => t.toLowerCase().includes(q))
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

  // Sync ftp input
  useEffect(() => {
    setFtpInput(String(ftp));
  }, [ftp]);

  const handleFtpSubmit = () => {
    const val = parseInt(ftpInput, 10);
    if (!isNaN(val) && val >= 50 && val <= 600) {
      setFtp(val);
    }
  };

  const handleCardClick = useCallback((w: Workout) => {
    setSelectedWorkout(w);
  }, []);

  const handleCopyAndEdit = useCallback((w: Workout) => {
    setCopiedWorkout(w);
    setSelectedWorkout(null);
    setShowCustomForm(true);
  }, []);

  return (
    <div className="min-h-screen bg-gray-950 text-gray-100">
      {/* OAuth Callback Route */}
      {isOAuthCallback && <OAuthCallback />}

      {!isOAuthCallback && (
      <>
      {/* Header */}
      <header className="sticky top-0 z-40 bg-gray-950/90 backdrop-blur-md border-b border-gray-800">
        <div className="max-w-7xl mx-auto px-4 py-4">
          <div className="flex items-center justify-between gap-4 flex-wrap">
            {/* Logo */}
            <div className="flex items-center gap-3 shrink-0">
  
              <div>
                <h1 className="text-lg font-bold text-white leading-tight">Cycling Workout Hub</h1>
              </div>
            </div>

            {/* Search */}
            <div className="flex-1 max-w-md">
              <input
                type="text"
                placeholder="搜索训练名称、描述..."
                value={search}
                onChange={e => setSearch(e.target.value)}
                className="w-full px-4 py-2 bg-gray-800/60 border border-gray-700 rounded-lg text-sm text-white placeholder-gray-500 focus:outline-none focus:border-blue-500 transition-colors"
              />
            </div>

            {/* Custom Workout Button */}
            <button
              onClick={() => { setShowCustomForm(true); setCopiedWorkout(null); }}
              className="shrink-0 px-3 py-2 bg-blue-600 hover:bg-blue-500 text-white text-sm font-medium rounded-lg transition-colors flex items-center gap-1.5"
            >
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-4 h-4">
                <path d="M10.75 4.75a.75.75 0 00-1.5 0v4.5h-4.5a.75.75 0 000 1.5h4.5v4.5a.75.75 0 001.5 0v-4.5h4.5a.75.75 0 000-1.5h-4.5v-4.5z" />
              </svg>
              自定义课程
            </button>

            {/* FTP */}
            <div className="flex items-center gap-2 shrink-0">
              <label className="text-xs text-gray-500">FTP</label>
              <div className="flex items-center bg-gray-800/60 border border-gray-700 rounded-lg overflow-hidden">
                <input
                  type="number"
                  value={ftpInput}
                  onChange={e => setFtpInput(e.target.value)}
                  onBlur={handleFtpSubmit}
                  onKeyDown={e => e.key === 'Enter' && handleFtpSubmit()}
                  className="w-20 px-3 py-1.5 bg-transparent text-sm text-white text-right focus:outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                />
                <span className="pr-3 text-xs text-gray-500">W</span>
              </div>
            </div>

            {/* Intervals.icu Connection */}
            <IntervalsConnect oauth={oauth} onFtpFetched={setFtp} />
          </div>
        </div>
      </header>

      {/* Filters */}
      <div className="max-w-7xl mx-auto px-4 pt-4 pb-2">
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
      </div>

      {/* Grid */}
      <main className="max-w-7xl mx-auto px-4 py-4">
        {filtered.length === 0 ? (
          <div className="text-center py-20 text-gray-600">
            <p className="text-4xl mb-3">🔍</p>
            <p>没有匹配的训练课程</p>
            <p className="text-sm mt-1">尝试调整过滤条件</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
            {filtered.map((w, idx) => (
              <WorkoutCard
                key={`${w.id}_${idx}`}
                workout={w}
                ftp={ftp}
                onSelect={handleCardClick}
                isFavorite={isFavorite(w.id)}
                onToggleFavorite={toggleFavorite}
                isCustom={w.source === 'custom'}
                onDeleteCustom={deleteCustomWorkout}
              />
            ))}
          </div>
        )}
      </main>

      {/* Modal */}
      {selectedWorkout && (
        <WorkoutModal
          workout={selectedWorkout}
          ftp={ftp}
          onClose={() => setSelectedWorkout(null)}
          isFavorite={isFavorite(selectedWorkout.id)}
          onToggleFavorite={toggleFavorite}
          onCopyAndEdit={handleCopyAndEdit}
        />
      )}

      {/* Custom Workout Form */}
      {showCustomForm && (
        <CustomWorkoutForm
          onSave={(workout) => {
            addCustomWorkout(workout);
            // Ensure the favorite is also registered in useFavorites
            if (workout.favoriteAt && !isFavorite(workout.id)) {
              toggleFavorite(workout.id);
            }
            setShowCustomForm(false);
            setCopiedWorkout(null);
          }}
          onCancel={() => { setShowCustomForm(false); setCopiedWorkout(null); }}
          initialWorkout={copiedWorkout}
        />
      )}
      </>
      )}
    </div>
  );
}

export default App;
