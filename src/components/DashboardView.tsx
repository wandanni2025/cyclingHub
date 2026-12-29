import { useEffect, useMemo, useState } from 'react';
import type { ActivityRecord, AppRoute, AthleteProfile, CoachMemoryProfile, DailyNutritionDashboard, Workout } from '../types';
import { formatDuration } from '../types';
import { apiClient } from '../services/apiClient';
import { analytics } from '../services/analytics';
import { sanitizeClientActivities } from '../services/offlineCache';
import { WorkoutBarChart } from './WorkoutBarChart';
import { TodayCoachCard } from './TodayCoachCard';
import { PoweredByStravaBadge, ViewOnStravaLink } from './StravaBrand';
import { StravaStubNoticeCard, StravaStubPartialNoticeBar, shouldShowPartialStravaStubNotice } from './StravaStubNoticeCard';

function getTodayYmdLocal(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

interface DashboardViewProps {
  authenticated: boolean;
  authLoading?: boolean;
  profile: AthleteProfile | null;
  coachMemory?: CoachMemoryProfile;
  activities: ActivityRecord[];
  localDevAvailable?: boolean;
  icuConnected: boolean;
  icuSkippedStravaStubs?: number;
  stravaConnected: boolean;
  featuredWorkout?: Workout;
  totalCatalogCount?: number;
  onNavigate: (route: AppRoute) => void;
  onOpenAuth: () => void;
  onOpenPro: () => void;
  onOpenFtpEstimator?: () => void;
  onMemoryUpdated?: (mem: CoachMemoryProfile) => void;
  onSelectWorkout?: (w: Workout) => void;
  onSelectActivity?: (a: ActivityRecord) => void;
  onQuickSyncConnected?: () => Promise<void>;
  onQuickSyncLocalDev?: () => Promise<void>;
  onCalendarChanged?: () => void;
  syncingReal?: boolean;
}

const ORIGIN_LABEL: Record<ActivityRecord['originProvider'], string> = {
  icu_garmin: 'Garmin · ICU',
  icu_coros: 'COROS · ICU',
  icu_wahoo: 'Wahoo · ICU',
  icu_zwift: 'Zwift · ICU',
  fit_upload: '.FIT 原文件',
  direct_api: '官方直连',
  strava: 'Strava',
  demo_seed: '示例数据',
};

const STIMULUS_ZH: Record<ActivityRecord['stimulusClass'], string> = {
  recovery: '主动恢复',
  endurance: '有氧耐力',
  tempo_threshold: '阈值质量课',
  vo2_climb: '爬坡 / VO2 质量课',
  race_stochastic: '比赛拉扯刺激',
  mixed_quality: '长距离混合质量课',
};

export function DashboardView({
  authenticated,
  authLoading = false,
  profile,
  coachMemory,
  activities,
  localDevAvailable = false,
  icuConnected,
  icuSkippedStravaStubs = 0,
  stravaConnected,
  featuredWorkout,
  totalCatalogCount = 956,
  onNavigate,
  onOpenAuth,
  onOpenPro: _onOpenPro,
  onOpenFtpEstimator,
  onMemoryUpdated,
  onSelectWorkout,
  onSelectActivity,
  onQuickSyncConnected,
  onQuickSyncLocalDev,
  onCalendarChanged,
  syncingReal = false,
}: DashboardViewProps) {
  const [showAllActivities, setShowAllActivities] = useState(false);
  const [nutritionToday, setNutritionToday] = useState<DailyNutritionDashboard | null>(null);
  const safeActivities = useMemo(() => sanitizeClientActivities(activities), [activities]);

  useEffect(() => {
    if (!authenticated || !profile) {
      setNutritionToday(null);
      return;
    }
    let cancelled = false;
    apiClient
      .getNutritionDay(getTodayYmdLocal(), 0, 0)
      .then((res) => {
        if (!cancelled) setNutritionToday(res.dashboard);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [authenticated, profile?.weightKg, profile?.ftp, profile?.gender, safeActivities.length]); // eslint-disable-line react-hooks/exhaustive-deps

  if (authLoading) {
    return (
      <div className="py-24 flex flex-col items-center justify-center gap-3 text-xs text-[#8C9099]">
        <span className="inline-block w-6 h-6 border-2 border-[#E5E4DF] border-t-[#111214] rounded-full animate-spin" />
        <span>正在加载…</span>
      </div>
    );
  }

  // ── Guest (Unauthenticated) Editorial Welcome View ──────
  if (!authenticated || !profile) {
    return (
      <div className="space-y-4">
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
          <div className="lg:col-span-7 bg-white border border-[#E5E4DF] rounded-2xl p-5 sm:p-8 flex flex-col justify-between gap-5">
            <div className="space-y-2.5">
              <div className="text-[11px] font-medium tracking-wider uppercase text-[#D94E1F]">
                CyclingHub × AI Coach
              </div>
              <h1 className="font-editorial text-2xl sm:text-4xl font-bold text-[#111214] leading-tight">
                个人骑行功率实验室
              </h1>
              <p className="text-xs sm:text-sm text-[#5E626B] leading-relaxed max-w-lg">
                {totalCatalogCount.toLocaleString()} 节结构化功率课表免费浏览与码表同步；连接 Intervals.icu / Strava 或导入 `.fit` 解锁六边形战力卡与周期备赛。
              </p>
            </div>

            <div className="flex items-center gap-2.5 flex-wrap">
              <button
                type="button"
                onClick={onOpenAuth}
                className="px-5 py-2.5 rounded-xl bg-[#111214] hover:bg-[#2A2C30] text-white text-xs font-medium transition-colors"
              >
                登录同步骑行数据
              </button>
              <button
                type="button"
                onClick={() => onNavigate('library')}
                className="px-4 py-2.5 rounded-xl bg-[#FAF9F6] hover:bg-[#F1F0EB] border border-[#E5E4DF] text-[#111214] text-xs font-medium transition-colors num-tabular"
              >
                浏览 {totalCatalogCount.toLocaleString()} 节课表 →
              </button>
            </div>

            <div className="flex items-center gap-2 flex-wrap pt-3 border-t border-[#F1F0EB] text-[11px] text-[#5E626B]">
              <span className="px-2.5 py-1 rounded-full bg-[#FAF9F6] border border-[#E5E4DF]">功率课表与码表同步 · 免费</span>
              <span className="px-2.5 py-1 rounded-full bg-[#FAF9F6] border border-[#E5E4DF]">六边形战力卡 · 免费晒图</span>
              <span className="px-2.5 py-1 rounded-full bg-[#FAF9F6] border border-[#E5E4DF]">AI 周期备赛与调课</span>
            </div>
          </div>

          <div className="lg:col-span-5 flex flex-col">
            {featuredWorkout && (
              <div
                onClick={() => (onSelectWorkout ? onSelectWorkout(featuredWorkout) : onNavigate('library'))}
                className="bg-white border border-[#E5E4DF] hover:border-[#BDBAB0] rounded-2xl p-5 flex-1 flex flex-col justify-between space-y-3 cursor-pointer transition-colors"
              >
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-medium text-[#8C9099]">精选课表预览</span>
                    <span className="text-[#111214] font-semibold num-tabular">
                      {formatDuration(featuredWorkout.duration_seconds)} · {Math.round(featuredWorkout.normalized_power_pct * 100)}% FTP
                    </span>
                  </div>
                  <h3 className="font-editorial text-lg font-semibold text-[#111214] truncate">{featuredWorkout.name}</h3>
                  <WorkoutBarChart workout={featuredWorkout} compact ftp={200} />
                </div>

                <div className="flex items-center justify-between pt-1 text-xs text-[#5E626B]">
                  <span>点击查看分段功率与导出</span>
                  <span className="text-[#111214] font-medium">详情 →</span>
                </div>
              </div>
            )}
          </div>
        </section>
      </div>
    );
  }

  // ── Authenticated Personal Dashboard ────────────────────
  const totalSec = safeActivities.reduce((s, a) => s + (a.movingSec || 0), 0);
  const totalDist = safeActivities.reduce((s, a) => s + (a.distanceKm || 0), 0);
  const totalElev = safeActivities.reduce((s, a) => s + (a.elevationM || 0), 0);
  const totalKj = safeActivities.reduce((s, a) => s + (a.workKj || 0), 0);
  const qualityCount = safeActivities.filter((a) => a.countsAsQuality).length;
  const wKg = ((Number(profile.ftp) || 200) / Math.max(40, Number(profile.weightKg) || 65)).toFixed(2);
  const visibleActivities = showAllActivities ? safeActivities : safeActivities.slice(0, 8);
  const hasSourceOrRides = safeActivities.length > 0 || icuConnected || stravaConnected;

  return (
    <div className="space-y-4">
      {/* 4 Interactive Bento KPI Tiles (Self-Explanatory, Zero Static Boilerplate) */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3.5">
        {/* Tile 1: W/kg & FTP Estimator */}
        <button
          type="button"
          onClick={() => (onOpenFtpEstimator ? onOpenFtpEstimator() : undefined)}
          className="text-left bg-white hover:bg-[#FAF9F6] border border-[#E5E4DF] hover:border-[#BDBAB0] rounded-2xl p-3.5 sm:p-4 flex flex-col justify-between transition-colors group"
        >
          <div className="flex items-center justify-between gap-1 w-full">
            <span className="text-[11px] text-[#8C9099]">功体比 · FTP</span>
            {onOpenFtpEstimator && (
              <span className="text-[10px] font-medium text-[#D94E1F] group-hover:translate-x-0.5 transition-transform">
                估算 ↗
              </span>
            )}
          </div>
          <div className="mt-2 flex items-baseline gap-1">
            <span className="text-2xl sm:text-3xl font-bold text-[#111214] num-tabular leading-none">{wKg}</span>
            <span className="text-[11px] text-[#5E626B] font-medium">W/kg</span>
          </div>
          <div className="text-[11px] text-[#8C9099] mt-1.5 num-tabular truncate">
            {profile.ftp}W · {profile.weightKg}kg
          </div>
        </button>

        {/* Tile 2: Annual Ride Volume */}
        <div className="bg-white border border-[#E5E4DF] rounded-2xl p-3.5 sm:p-4 flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1">
            <span className="text-[11px] text-[#8C9099]">训练量</span>
            <span className="text-[10px] text-[#5E626B] num-tabular">{safeActivities.length} 场</span>
          </div>
          <div className="mt-2 flex items-baseline gap-1">
            <span className="text-2xl sm:text-3xl font-bold text-[#111214] num-tabular leading-none">
              {(totalSec / 3600).toFixed(1)}
            </span>
            <span className="text-[11px] text-[#5E626B] font-medium">h</span>
          </div>
          <div className="text-[11px] text-[#8C9099] mt-1.5 num-tabular truncate">
            {Math.round(totalDist)}km · ↗{totalElev.toLocaleString()}m
          </div>
        </div>

        {/* Tile 3: Today Calorie Balance (1-tap to Nutrition logger) */}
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
          className="text-left bg-white hover:bg-[#FAF9F6] border border-[#E5E4DF] hover:border-[#BDBAB0] rounded-2xl p-3.5 sm:p-4 flex flex-col justify-between transition-colors group"
        >
          <div className="flex items-center justify-between gap-1 w-full">
            <span className="text-[11px] text-[#8C9099]">今日热量</span>
            <span className="text-[10px] font-medium text-[#D94E1F] group-hover:translate-x-0.5 transition-transform">
              记餐 ↗
            </span>
          </div>
          {nutritionToday ? (
            <>
              <div className="mt-2 flex items-baseline gap-1 num-tabular">
                <span
                  className={`text-2xl sm:text-3xl font-bold leading-none ${
                    nutritionToday.remaining.kcal < 0 ? 'text-[#D94E1F]' : 'text-[#111214]'
                  }`}
                >
                  {nutritionToday.remaining.kcal >= 0
                    ? nutritionToday.remaining.kcal.toLocaleString()
                    : `+${Math.abs(nutritionToday.remaining.kcal).toLocaleString()}`}
                </span>
                <span className="text-[11px] text-[#5E626B]">
                  {nutritionToday.remaining.kcal >= 0 ? '余' : '超'}
                </span>
              </div>
              <div className="mt-1.5 space-y-1 w-full">
                <div className="h-1 rounded-full bg-[#EFECE6] overflow-hidden">
                  <div
                    className={`h-full rounded-full ${
                      nutritionToday.remaining.kcal < 0 ? 'bg-[#D94E1F]' : 'bg-[#111214]'
                    }`}
                    style={{
                      width: `${Math.min(
                        100,
                        Math.round((nutritionToday.consumed.kcal / Math.max(1, nutritionToday.budget.targetKcal)) * 100)
                      )}%`,
                    }}
                  />
                </div>
                <div className="text-[10px] text-[#8C9099] num-tabular truncate">
                  已吃 {nutritionToday.consumed.kcal} / {nutritionToday.budget.targetKcal} kcal
                </div>
              </div>
            </>
          ) : (
            <>
              <div className="mt-2 text-lg font-bold text-[#111214] num-tabular">— kcal</div>
              <div className="text-[11px] text-[#8C9099] mt-1.5">点击记录饮食</div>
            </>
          )}
        </button>

        {/* Tile 4: Hexagon Combat Card Shortcut (or Connect Source when empty) */}
        <button
          type="button"
          onClick={() => onNavigate(hasSourceOrRides ? 'radar' : 'connections')}
          className="text-left bg-white hover:bg-[#FAF9F6] border border-[#E5E4DF] hover:border-[#BDBAB0] rounded-2xl p-3.5 sm:p-4 flex flex-col justify-between transition-colors group"
        >
          <div className="flex items-center justify-between gap-1 w-full">
            <span className="text-[11px] text-[#8C9099]">{hasSourceOrRides ? '六边形战力' : '平台同步'}</span>
            <span className="text-[10px] font-medium text-[#D94E1F] group-hover:translate-x-0.5 transition-transform">
              {hasSourceOrRides ? '晒卡 ↗' : '连接 ↗'}
            </span>
          </div>
          {hasSourceOrRides ? (
            <>
              <div className="mt-2 flex items-center gap-2">
                <svg viewBox="0 0 24 24" className="w-6 h-6 text-[#D94E1F] shrink-0" fill="rgba(217,78,31,0.14)" stroke="currentColor" strokeWidth="1.8">
                  <polygon points="12,2.5 20.2,7.2 20.2,16.8 12,21.5 3.8,16.8 3.8,7.2" />
                </svg>
                <span className="text-sm sm:text-base font-bold text-[#111214] truncate">6 维画像</span>
              </div>
              <div className="text-[11px] text-[#8C9099] mt-1.5 num-tabular truncate">
                {qualityCount} 次质量课 · {totalKj.toLocaleString()} kJ
              </div>
            </>
          ) : (
            <>
              <div className="mt-2 text-base font-bold text-[#111214]">未绑数据源</div>
              <div className="text-[11px] text-[#8C9099] mt-1.5 truncate">ICU / Strava / .FIT</div>
            </>
          )}
        </button>
      </section>

      {/* Today On-Demand AI Coach + Persistent Memory */}
      <TodayCoachCard
        profile={profile}
        coachMemory={coachMemory}
        icuConnected={icuConnected}
        onSelectWorkout={onSelectWorkout}
        onMemoryUpdated={onMemoryUpdated}
        onGoConnect={() => onNavigate('connections')}
        onGoCalendar={() => onNavigate('calendar')}
        onCalendarChanged={onCalendarChanged}
      />

      {/* Main 2-Column Editorial Split */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-8 bg-white border border-[#E5E4DF] rounded-2xl p-4 sm:p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#F1F0EB]">
              <div className="flex items-center gap-2.5 flex-wrap">
                <h2 className="font-editorial text-base sm:text-lg font-semibold text-[#111214]">最近骑行</h2>
                {(stravaConnected || safeActivities.some((a) => a.isStravaDerived || a.stravaActivityId)) && (
                  <PoweredByStravaBadge compact />
                )}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {(icuConnected || stravaConnected) && onQuickSyncConnected && (
                  <button
                    type="button"
                    disabled={syncingReal}
                    onClick={onQuickSyncConnected}
                    className="px-2.5 py-1.5 rounded-lg bg-[#111214] hover:bg-[#2A2C30] text-white text-xs font-medium disabled:opacity-50"
                  >
                    {syncingReal ? '同步中…' : '同步'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onNavigate('connections')}
                  className="px-2.5 py-1.5 rounded-lg bg-[#FAF9F6] hover:bg-[#F1F0EB] border border-[#E5E4DF] text-xs text-[#111214] font-medium"
                >
                  + .FIT
                </button>
              </div>
            </div>

            {safeActivities.length === 0 ? (
              icuConnected && icuSkippedStravaStubs > 0 ? (
                <div className="py-4">
                  <StravaStubNoticeCard
                    skippedStravaStubs={icuSkippedStravaStubs}
                    surface="dashboard"
                    onGoConnections={() => onNavigate('connections')}
                  />
                </div>
              ) : (
                <div className="py-10 px-4 text-center space-y-3">
                  <div className="font-editorial text-base font-semibold text-[#111214]">
                    尚未同步骑行记录
                  </div>
                  <div className="flex items-center justify-center gap-2 flex-wrap">
                    {localDevAvailable && onQuickSyncLocalDev && (
                      <button
                        type="button"
                        disabled={syncingReal}
                        onClick={onQuickSyncLocalDev}
                        className="px-4 py-2 rounded-xl bg-[#D94E1F] hover:bg-[#BF4117] text-white text-xs font-medium disabled:opacity-50"
                      >
                        {syncingReal ? '同步中…' : '一键同步真实数据'}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onNavigate('connections')}
                      className="px-4 py-2 rounded-xl bg-[#111214] hover:bg-[#2A2C30] text-white text-xs font-medium"
                    >
                      连接数据源 / 导入 .FIT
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
                  <div className="pt-3 pb-1">
                    <StravaStubPartialNoticeBar
                      userId={profile.id}
                      validRides={safeActivities.length}
                      skippedStravaStubs={icuSkippedStravaStubs}
                      surface="dashboard"
                      onUploadFit={() => onNavigate('connections')}
                    />
                  </div>
                )}
                <div className="divide-y divide-[#F1F0EB]">
                  {visibleActivities.map((act) => (
                    <div
                      key={act.id}
                      onClick={() => onSelectActivity?.(act)}
                      className="py-3 px-2 -mx-2 rounded-xl space-y-1.5 cursor-pointer hover:bg-[#FAF9F6] active:bg-[#F3F2ED] transition-colors group"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-sm font-semibold text-[#111214] group-hover:text-[#D94E1F] transition-colors truncate max-w-[240px] sm:max-w-md">
                              {act.name}
                            </span>
                            <span className="px-1.5 py-0.5 text-[10px] rounded bg-[#F6F6F3] border border-[#E5E4DF] text-[#5E626B]">
                              {ORIGIN_LABEL[act.originProvider] || '骑行记录'}
                            </span>
                            {act.countsAsQuality && (
                              <span className="px-1.5 py-0.5 text-[10px] rounded bg-[#D94E1F]/10 text-[#D94E1F] font-medium">
                                {STIMULUS_ZH[act.stimulusClass] || '质量课'}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] sm:text-xs text-[#5E626B] mt-1 flex items-center gap-x-2.5 gap-y-0.5 flex-wrap num-tabular">
                            <span className="text-[#8C9099]">{(act.date || '').slice(5)}</span>
                            <span>{formatDuration(act.movingSec || 0)}</span>
                            <span>{act.distanceKm ?? 0}km</span>
                            <span>↗{act.elevationM ?? 0}m</span>
                            {act.npWatts > 0 ? (
                              <>
                                <span className="text-[#111214] font-semibold">{Math.round(act.npWatts)}W NP</span>
                                <span>{Math.round(act.tss || 0)} TSS</span>
                              </>
                            ) : act.avgHr ? (
                              <span>{act.avgHr} bpm</span>
                            ) : null}
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0 pt-0.5">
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
                          <svg
                            viewBox="0 0 16 16"
                            className="w-4 h-4 text-[#B8B6AE] group-hover:text-[#111214] transition-colors"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.75"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true"
                          >
                            <path d="M6 3.5L10.5 8 6 12.5" />
                          </svg>
                        </div>
                      </div>

                      {Array.isArray(act.workBlocks) && act.workBlocks.length > 0 && (
                        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                          {act.workBlocks.slice(0, 3).map((b, i) => (
                            <span
                              key={i}
                              className="px-2 py-0.5 rounded-full bg-[#FAF9F6] border border-[#E5E4DF] text-[10px] text-[#5E626B] num-tabular shrink-0"
                            >
                              {b.kind} {Math.round((b.durationSec || 0) / 60)}m@{Math.round(b.pctFtp ?? 0)}%
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
                {safeActivities.length > 8 && (
                  <div className="pt-3 border-t border-[#F1F0EB] text-center">
                    <button
                      type="button"
                      onClick={() => setShowAllActivities((v) => !v)}
                      className="px-4 py-1.5 rounded-lg bg-[#FAF9F6] hover:bg-[#F1F0EB] border border-[#E5E4DF] text-xs text-[#5E626B] font-medium num-tabular"
                    >
                      {showAllActivities ? '收起' : `查看全部 ${safeActivities.length} 场`}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>

        {/* Right: Featured Visual Workout Card (Zero redundant promo banners) */}
        <div className="lg:col-span-4">
          {featuredWorkout && (
            <div className="bg-white border border-[#E5E4DF] rounded-2xl p-4 sm:p-5 space-y-3">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-medium text-[#8C9099]">推荐课表</span>
                <span className="text-[#5E626B] num-tabular">
                  {formatDuration(featuredWorkout.duration_seconds)} · {Math.round(featuredWorkout.normalized_power_pct * 100)}% FTP
                </span>
              </div>
              <h3 className="font-editorial text-base sm:text-lg font-semibold text-[#111214] truncate">
                {featuredWorkout.name}
              </h3>

              <WorkoutBarChart workout={featuredWorkout} compact ftp={profile.ftp} />

              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => (onSelectWorkout ? onSelectWorkout(featuredWorkout) : onNavigate('library'))}
                  className="flex-1 py-2 rounded-xl bg-[#111214] hover:bg-[#2A2C30] text-white text-xs font-medium transition-colors"
                >
                  课表详情 / 同步
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('library')}
                  className="px-3 py-2 rounded-xl bg-[#FAF9F6] hover:bg-[#F1F0EB] border border-[#E5E4DF] text-[#111214] text-xs font-medium num-tabular"
                >
                  {totalCatalogCount} 节 →
                </button>
              </div>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
