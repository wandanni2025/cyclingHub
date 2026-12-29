import { useEffect, useMemo, useState } from 'react';
import type { ActivityRecord, AppRoute, AthleteProfile, CoachMemoryProfile, DailyNutritionDashboard, Workout } from '../types';
import { formatDuration } from '../types';
import { apiClient } from '../services/apiClient';
import { analytics } from '../services/analytics';
import { sanitizeClientActivities } from '../services/offlineCache';
import { WorkoutBarChart } from './WorkoutBarChart';
import { TodayCoachCard } from './TodayCoachCard';
import { PoweredByStravaBadge, ViewOnStravaLink } from './StravaBrand';
import { StravaStubNoticeCard } from './StravaStubNoticeCard';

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
  icu_garmin: 'Garmin',
  icu_coros: 'COROS',
  icu_wahoo: 'Wahoo',
  icu_zwift: 'Zwift',
  fit_upload: '.FIT',
  direct_api: '直连',
  strava: 'Strava',
  demo_seed: '示例',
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
                个人骑行功率实验室
              </h1>
              <p className="text-sm text-[#71717A] leading-relaxed max-w-lg">
                {totalCatalogCount.toLocaleString()} 节结构化功率课表免费浏览与码表导出；连接 Intervals.icu / Strava 或导入 .fit 查看能力雷达、训练日历与 AI 教练定制计划。
              </p>
            </div>

            <div className="flex items-center gap-3 flex-wrap">
              <button
                type="button"
                onClick={onOpenAuth}
                className="btn-primary px-5 py-2.5 rounded-[10px] text-[13px] font-medium"
              >
                登录同步骑行数据
              </button>
              <button
                type="button"
                onClick={() => onNavigate('library')}
                className="btn-surface px-4 py-2.5 rounded-[10px] text-[13px] font-medium num-tabular"
              >
                浏览 {totalCatalogCount.toLocaleString()} 节课表 →
              </button>
            </div>
          </div>

          <div className="lg:col-span-5 flex flex-col">
            {featuredWorkout && (
              <div
                onClick={() => (onSelectWorkout ? onSelectWorkout(featuredWorkout) : onNavigate('library'))}
                className="bg-white rounded-[20px] p-6 flex-1 flex flex-col justify-between gap-5 cursor-pointer group"
              >
                <div className="space-y-3">
                  <div className="flex items-center justify-between text-xs text-[#A1A1AA]">
                    <span>精选课表</span>
                    <span className="text-[#71717A] num-tabular">
                      {formatDuration(featuredWorkout.duration_seconds)} · {Math.round(featuredWorkout.normalized_power_pct * 100)}% FTP
                    </span>
                  </div>
                  <h3 className="text-base font-semibold text-[#18181B] group-hover:text-[#D94E1F] transition-colors truncate">
                    {featuredWorkout.name}
                  </h3>
                  <WorkoutBarChart workout={featuredWorkout} compact height={76} ftp={200} />
                </div>

                <div className="flex items-center justify-between text-xs text-[#71717A]">
                  <span>点击查看分段功率与导出</span>
                  <span className="text-[#18181B] font-medium">详情 →</span>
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
    <div className="space-y-6">
      {/* Editorial Welcome Greeting */}
      <section className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 pt-0.5">
        <h1 className="font-editorial text-xl sm:text-2xl md:text-[28px] font-bold text-[#18181B] leading-snug">
          {profile.nickname}，欢迎来到骑行实验室
        </h1>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => onNavigate('radar')}
            className="btn-surface h-8 px-3.5 rounded-[10px] text-xs font-medium"
          >
            六边形能力图
          </button>
          <button
            type="button"
            onClick={() => onNavigate('calendar')}
            className="btn-surface h-8 px-3.5 rounded-[10px] text-xs font-medium"
          >
            训练日历与 AI 教练
          </button>
        </div>
      </section>

      {/* 4 Airy Borderless KPI Tiles */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-4 sm:gap-5">
        <button
          type="button"
          onClick={() => (onOpenFtpEstimator ? onOpenFtpEstimator() : undefined)}
          className="text-left bg-white hover:bg-[#FCFCFA] rounded-[20px] p-5 sm:p-6 flex flex-col justify-between transition-colors group"
        >
          <div className="flex items-center justify-between gap-1 w-full">
            <span className="text-xs text-[#A1A1AA]">功体比 · FTP</span>
            {onOpenFtpEstimator && (
              <span className="text-[11px] text-[#A1A1AA] group-hover:text-[#18181B] transition-colors">
                估算 ↗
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

        <div className="bg-white rounded-[20px] p-5 sm:p-6 flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1">
            <span className="text-xs text-[#A1A1AA]">训练量</span>
            <span className="text-[11px] text-[#A1A1AA] num-tabular">{safeActivities.length} 场</span>
          </div>
          <div className="mt-3 flex items-baseline gap-1">
            <span className="text-2xl sm:text-[28px] font-bold text-[#18181B] num-tabular leading-none">
              {(totalSec / 3600).toFixed(1)}
            </span>
            <span className="text-xs text-[#8A8A93]">h</span>
          </div>
          <div className="text-xs text-[#A1A1AA] mt-2 num-tabular truncate">
            {Math.round(totalDist)}km · ↗{totalElev.toLocaleString()}m
          </div>
        </div>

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
            <span className="text-xs text-[#A1A1AA]">今日热量</span>
            <span className="text-[11px] text-[#A1A1AA] group-hover:text-[#18181B] transition-colors">
              记餐 ↗
            </span>
          </div>
          {nutritionToday ? (
            <>
              <div className="mt-3 flex items-baseline gap-1 num-tabular">
                <span
                  className={`text-2xl sm:text-[28px] font-bold leading-none ${
                    nutritionToday.remaining.kcal < 0 ? 'text-[#D94E1F]' : 'text-[#18181B]'
                  }`}
                >
                  {nutritionToday.remaining.kcal >= 0
                    ? nutritionToday.remaining.kcal.toLocaleString()
                    : `+${Math.abs(nutritionToday.remaining.kcal).toLocaleString()}`}
                </span>
                <span className="text-xs text-[#8A8A93]">
                  {nutritionToday.remaining.kcal >= 0 ? '余' : '超'}
                </span>
              </div>
              <div className="text-xs text-[#A1A1AA] mt-2 num-tabular truncate">
                已吃 {nutritionToday.consumed.kcal} / {nutritionToday.budget.targetKcal} kcal
              </div>
            </>
          ) : (
            <>
              <div className="mt-3 text-xl font-bold text-[#18181B] num-tabular">— kcal</div>
              <div className="text-xs text-[#A1A1AA] mt-2">点击记录饮食</div>
            </>
          )}
        </button>

        <button
          type="button"
          onClick={() => onNavigate(hasSourceOrRides ? 'radar' : 'connections')}
          className="text-left bg-white hover:bg-[#FCFCFA] rounded-[20px] p-5 sm:p-6 flex flex-col justify-between transition-colors group"
        >
          <div className="flex items-center justify-between gap-1 w-full">
            <span className="text-xs text-[#A1A1AA]">{hasSourceOrRides ? '能力雷达' : '平台同步'}</span>
            <span className="text-[11px] text-[#A1A1AA] group-hover:text-[#18181B] transition-colors">
              {hasSourceOrRides ? '查看 ↗' : '连接 ↗'}
            </span>
          </div>
          {hasSourceOrRides ? (
            <>
              <div className="mt-3 text-2xl sm:text-[28px] font-bold text-[#18181B] num-tabular leading-none">
                {qualityCount}
                <span className="text-xs font-normal text-[#8A8A93] ml-1">次质量课</span>
              </div>
              <div className="text-xs text-[#A1A1AA] mt-2 num-tabular truncate">
                累计 {totalKj.toLocaleString()} kJ
              </div>
            </>
          ) : (
            <>
              <div className="mt-3 text-base font-semibold text-[#18181B]">未绑数据源</div>
              <div className="text-xs text-[#A1A1AA] mt-2 truncate">ICU / Strava / .FIT</div>
            </>
          )}
        </button>
      </section>

      {/* Today On-Demand AI Coach */}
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
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-8 bg-white rounded-[20px] p-6 sm:p-7">
          <div className="flex items-center justify-between gap-3 pb-4 border-b border-[#F2F2EE]">
            <div className="flex items-center gap-3 flex-wrap">
              <h2 className="text-base font-semibold text-[#18181B] tracking-tight">最近骑行</h2>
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
                  {syncingReal ? '同步中…' : '同步'}
                </button>
              )}
              <button
                type="button"
                onClick={() => onNavigate('connections')}
                className="h-8 px-2.5 text-xs text-[#71717A] hover:text-[#18181B] transition-colors"
              >
                + .FIT
              </button>
            </div>
          </div>

          {safeActivities.length === 0 ? (
            icuConnected && icuSkippedStravaStubs > 0 ? (
              <div className="pt-4">
                <StravaStubNoticeCard
                  skippedStravaStubs={icuSkippedStravaStubs}
                  surface="dashboard"
                  onGoConnections={() => onNavigate('connections')}
                />
              </div>
            ) : (
              <div className="py-12 text-center space-y-4">
                <div className="text-sm font-medium text-[#71717A]">尚未同步骑行记录</div>
                <div className="flex items-center justify-center gap-2.5 flex-wrap">
                  {localDevAvailable && onQuickSyncLocalDev && (
                    <button
                      type="button"
                      disabled={syncingReal}
                      onClick={onQuickSyncLocalDev}
                      className="btn-primary px-4 py-2 rounded-[10px] text-xs font-medium disabled:opacity-50"
                    >
                      {syncingReal ? '同步中…' : '一键同步真实数据'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onNavigate('connections')}
                    className="btn-surface px-4 py-2 rounded-[10px] text-xs font-medium"
                  >
                    连接数据源 / 导入 .FIT
                  </button>
                </div>
              </div>
            )
          ) : (
            <>
              <div className="divide-y divide-[#F2F2EE]">
                {visibleActivities.map((act) => (
                  <div
                    key={act.id}
                    onClick={() => onSelectActivity?.(act)}
                    className="py-4 px-2 -mx-2 rounded-xl cursor-pointer hover:bg-[#FAFAFA] transition-colors group flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center gap-2 min-w-0">
                        {act.countsAsQuality && (
                          <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] shrink-0" title="质量课" />
                        )}
                        <span className="text-sm font-semibold text-[#18181B] group-hover:text-[#D94E1F] transition-colors truncate">
                          {act.name}
                        </span>
                      </div>
                      <div className="text-xs text-[#71717A] flex items-center gap-x-2.5 gap-y-0.5 flex-wrap num-tabular">
                        <span className="text-[#A1A1AA]">{(act.date || '').slice(5)}</span>
                        <span>{formatDuration(act.movingSec || 0)}</span>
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
                        <span className="text-[#A1A1AA]">· {ORIGIN_LABEL[act.originProvider] || '骑行'}</span>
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
                ))}
              </div>
              {safeActivities.length > 8 && (
                <div className="pt-4 border-t border-[#F2F2EE] text-center">
                  <button
                    type="button"
                    onClick={() => setShowAllActivities((v) => !v)}
                    className="btn-surface px-4 py-1.5 rounded-[9px] text-xs font-medium num-tabular"
                  >
                    {showAllActivities ? '收起' : `查看全部 ${safeActivities.length} 场`}
                  </button>
                </div>
              )}
            </>
          )}
        </div>

        {/* Right: Featured Workout Card (Exact same Z1-Z7 chart as library) */}
        <div className="lg:col-span-4">
          {featuredWorkout && (
            <div className="bg-white rounded-[20px] p-6 space-y-4">
              <div className="flex items-center justify-between text-xs text-[#A1A1AA]">
                <span>推荐课表</span>
                <span className="text-[#71717A] num-tabular">
                  {formatDuration(featuredWorkout.duration_seconds)} · {Math.round(featuredWorkout.normalized_power_pct * 100)}% FTP
                </span>
              </div>
              <h3 className="text-base font-semibold text-[#18181B] truncate">
                {featuredWorkout.name}
              </h3>

              <button
                type="button"
                onClick={() => (onSelectWorkout ? onSelectWorkout(featuredWorkout) : onNavigate('library'))}
                className="block w-full text-left"
              >
                <WorkoutBarChart workout={featuredWorkout} compact height={76} ftp={profile.ftp} />
              </button>

              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => (onSelectWorkout ? onSelectWorkout(featuredWorkout) : onNavigate('library'))}
                  className="btn-surface flex-1 py-2 rounded-[10px] text-xs font-medium"
                >
                  查看 / 导出
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('library')}
                  className="px-3 py-2 text-xs text-[#71717A] hover:text-[#18181B] num-tabular"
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
