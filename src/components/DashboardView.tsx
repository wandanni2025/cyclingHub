import { useEffect, useState } from 'react';
import type { ActivityRecord, AppRoute, AthleteProfile, CoachMemoryProfile, DailyNutritionDashboard, Workout } from '../types';
import { formatDuration } from '../types';
import { apiClient } from '../services/apiClient';
import { analytics } from '../services/analytics';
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
  onOpenPro,
  onOpenFtpEstimator,
  onMemoryUpdated,
  onSelectWorkout,
  onSelectActivity,
  onQuickSyncConnected,
  onQuickSyncLocalDev,
  syncingReal = false,
}: DashboardViewProps) {
  const [showAllActivities, setShowAllActivities] = useState(false);
  const [nutritionToday, setNutritionToday] = useState<DailyNutritionDashboard | null>(null);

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
  }, [authenticated, profile?.weightKg, profile?.ftp, profile?.gender, activities.length]); // eslint-disable-line react-hooks/exhaustive-deps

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
      <div className="space-y-6">
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
          <div className="lg:col-span-8 bg-white border border-[#E5E4DF] rounded-2xl p-7 sm:p-9 flex flex-col justify-between gap-6">
            <div className="space-y-3">
              <div className="text-[11px] font-medium tracking-wider uppercase text-[#D94E1F]">
                CyclingHub × AI Coach
              </div>
              <h1 className="font-editorial text-3xl sm:text-4xl font-bold text-[#111214] leading-tight">
                你的个人骑行功率实验室
              </h1>
              <p className="text-sm text-[#5E626B] leading-relaxed max-w-xl">
                面向国内骑友的功率课表与 AI 骑行教练平台。免费浏览与编辑全部 {totalCatalogCount.toLocaleString()} 节功率课表；登录后连接 Intervals.icu / Strava 或上传原始 `.fit`，生成专属六边形全国对比与周期备赛计划。
              </p>
            </div>

            <div className="flex items-center gap-3 flex-wrap">
              <button
                type="button"
                onClick={onOpenAuth}
                className="px-5 py-2.5 rounded-xl bg-[#111214] hover:bg-[#2A2C30] text-white text-xs font-medium transition-colors"
              >
                登录 / 注册，同步我的骑行数据
              </button>
              <button
                type="button"
                onClick={() => onNavigate('library')}
                className="px-5 py-2.5 rounded-xl bg-[#FAF9F6] hover:bg-[#F1F0EB] border border-[#E5E4DF] text-[#111214] text-xs font-medium transition-colors"
              >
                免登录先逛 {totalCatalogCount.toLocaleString()} 节功率课表 →
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-4 border-t border-[#F1F0EB] text-xs">
              <div className="p-3.5 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF]">
                <div className="font-semibold text-[#111214]">免费 · 全量功率课表与同步</div>
                <p className="text-[11px] text-[#5E626B] mt-1 leading-relaxed">
                  {totalCatalogCount.toLocaleString()} 节彩色功率课表、自定义拖拽编辑、多平台同步与 Riduck 风格 Strava 简介。
                </p>
              </div>
              <div className="p-3.5 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF]">
                <div className="font-semibold text-[#111214]">Pro · 六边形全国对比</div>
                <p className="text-[11px] text-[#5E626B] mt-1 leading-relaxed">
                  连续时间窗 6 维能力画像、全国分性别/量级/省市百分位排行与短板补强课表直达。
                </p>
              </div>
              <div className="p-3.5 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF]">
                <div className="font-semibold text-[#111214]">Pro · AI 周期备赛计划</div>
                <p className="text-[11px] text-[#5E626B] mt-1 leading-relaxed">
                  按目标赛事自动分期排课、动态替换高强度团练、每日 kJ 营养并一键下发码表。
                </p>
              </div>
            </div>
          </div>

          <div className="lg:col-span-4 flex flex-col gap-4">
            {featuredWorkout && (
              <div className="bg-white border border-[#E5E4DF] rounded-2xl p-5 flex-1 flex flex-col justify-between space-y-3.5">
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-medium text-[#8C9099] uppercase tracking-wider">精选公开课表</span>
                    <span className="text-[11px] text-[#5E626B] num-tabular">
                      {formatDuration(featuredWorkout.duration_seconds)} · {Math.round(featuredWorkout.normalized_power_pct * 100)}% FTP
                    </span>
                  </div>
                  <div>
                    <h3 className="font-editorial text-lg font-semibold text-[#111214]">{featuredWorkout.name}</h3>
                    {featuredWorkout.description && (
                      <p className="text-xs text-[#5E626B] mt-1 leading-relaxed line-clamp-2">
                        {featuredWorkout.description}
                      </p>
                    )}
                  </div>
                  <div className="pt-1">
                    <WorkoutBarChart workout={featuredWorkout} compact ftp={200} />
                  </div>
                </div>

                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => (onSelectWorkout ? onSelectWorkout(featuredWorkout) : onNavigate('library'))}
                    className="flex-1 py-2 rounded-xl bg-[#111214] hover:bg-[#2A2C30] text-white text-xs font-medium transition-colors"
                  >
                    查看课程结构
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigate('library')}
                    className="px-3 py-2 rounded-xl bg-[#FAF9F6] hover:bg-[#F1F0EB] border border-[#E5E4DF] text-[#111214] text-xs font-medium num-tabular"
                  >
                    全部课表
                  </button>
                </div>
              </div>
            )}
          </div>
        </section>
      </div>
    );
  }

  // ── Authenticated Personal Dashboard ────────────────────
  const totalSec = activities.reduce((s, a) => s + a.movingSec, 0);
  const totalDist = activities.reduce((s, a) => s + a.distanceKm, 0);
  const totalElev = activities.reduce((s, a) => s + a.elevationM, 0);
  const totalKj = activities.reduce((s, a) => s + a.workKj, 0);
  const qualityCount = activities.filter((a) => a.countsAsQuality).length;
  const wKg = (profile.ftp / Math.max(40, profile.weightKg)).toFixed(2);
  const isPro = profile.membership === 'pro' || profile.membership === 'pro_race';
  const visibleActivities = showAllActivities ? activities : activities.slice(0, 8);

  return (
    <div className="space-y-6">
      {/* Editorial Greeting + Primary CTA */}
      <section className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-2">
        <div>
          <h1 className="font-editorial text-2xl sm:text-3xl font-bold text-[#111214]">
            {profile.nickname}，欢迎回到训练实验室
          </h1>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          <button
            type="button"
            onClick={() => onNavigate('radar')}
            className="px-4 py-2 rounded-xl bg-white hover:bg-[#FAF9F6] border border-[#E5E4DF] text-[#111214] text-xs font-medium transition-colors"
          >
            六边形全国对比
          </button>
          <button
            type="button"
            onClick={() => onNavigate('plan')}
            className="px-4 py-2 rounded-xl bg-[#111214] hover:bg-[#2A2C30] text-white text-xs font-medium transition-colors"
          >
            AI 制定比赛计划
          </button>
        </div>
      </section>

      {/* 4 Clean Swiss Metric Tiles */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-[#E5E4DF] rounded-2xl p-5 flex flex-col justify-between">
          <div>
            <div className="text-xs text-[#8C9099]">当前功体比</div>
            <div className="mt-2 flex items-baseline gap-1.5">
              <span className="text-3xl font-bold text-[#111214] num-tabular">{wKg}</span>
              <span className="text-xs text-[#5E626B] font-medium">W/kg</span>
            </div>
            <div className="text-[11px] text-[#8C9099] mt-1.5 num-tabular">
              FTP {profile.ftp}W · 体重 {profile.weightKg}kg
            </div>
          </div>
          {onOpenFtpEstimator && (
            <button
              type="button"
              onClick={onOpenFtpEstimator}
              className="text-left text-[11px] text-[#D94E1F] hover:underline mt-2 font-medium"
            >
              估算当前 FTP / 同步 →
            </button>
          )}
        </div>

        <div className="bg-white border border-[#E5E4DF] rounded-2xl p-5">
          <div className="text-xs text-[#8C9099]">近期训练时长</div>
          <div className="mt-2 flex items-baseline gap-1.5">
            <span className="text-3xl font-bold text-[#111214] num-tabular">
              {(totalSec / 3600).toFixed(1)}
            </span>
            <span className="text-xs text-[#5E626B] font-medium">h</span>
          </div>
          <div className="text-[11px] text-[#8C9099] mt-1.5 num-tabular">
            {activities.length} 场骑行 · {qualityCount} 次质量刺激
          </div>
        </div>

        <div className="bg-white border border-[#E5E4DF] rounded-2xl p-5">
          <div className="text-xs text-[#8C9099]">累计真实做功</div>
          <div className="mt-2 flex items-baseline gap-1.5">
            <span className="text-3xl font-bold text-[#111214] num-tabular">
              {totalKj.toLocaleString()}
            </span>
            <span className="text-xs text-[#5E626B] font-medium">kJ</span>
          </div>
          <div className="text-[11px] text-[#8C9099] mt-1.5 num-tabular">
            {Math.round(totalDist)} km · 爬升 {totalElev.toLocaleString()} m
          </div>
        </div>

        <div className="bg-white border border-[#E5E4DF] rounded-2xl p-5 flex flex-col justify-between">
          <div className="text-xs text-[#8C9099]">平台连接</div>
          <div className="mt-2 space-y-1 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-[#5E626B]">Intervals.icu</span>
              <span className={icuConnected ? 'text-[#111214] font-semibold' : 'text-[#8C9099]'}>
                {icuConnected ? '已连接' : '未连接'}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[#5E626B]">Strava</span>
              <span className={stravaConnected ? 'text-[#111214] font-semibold' : 'text-[#8C9099]'}>
                {stravaConnected ? '已连接' : '未连接'}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('connections')}
            className="text-left text-[11px] text-[#D94E1F] hover:underline mt-2 font-medium"
          >
            管理连接与设置 →
          </button>
        </div>
      </section>

      {/* Lightweight Today Calorie Balance Shortcut Card (drives Nutrition adoption) */}
      {nutritionToday && (
        <button
          type="button"
          onClick={() => {
            analytics.track('dashboard_nutrition_card_click', {
              targetKcal: nutritionToday.budget.targetKcal,
              consumedKcal: nutritionToday.consumed.kcal,
              remainingKcal: nutritionToday.remaining.kcal,
              goal: nutritionToday.budget.goal,
            });
            onNavigate('nutrition');
          }}
          className="w-full text-left bg-white hover:bg-[#FAF9F6] border border-[#E5E4DF] hover:border-[#BDBAB0] rounded-2xl px-5 py-3.5 transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-3 group"
        >
          <div className="flex-1 min-w-0 space-y-2">
            <div className="flex items-center gap-2.5 flex-wrap">
              <span className="text-xs font-semibold text-[#111214]">今日热量余额</span>
              <span className="px-2 py-0.5 rounded-md bg-[#F6F6F3] border border-[#E5E4DF] text-[10px] text-[#5E626B]">
                {nutritionToday.budget.goalLabel} · {nutritionToday.budget.dayTypeLabel}
              </span>
              <span className="text-[11px] text-[#8C9099] num-tabular">
                目标 {nutritionToday.budget.targetKcal.toLocaleString()} kcal · 已摄入 {nutritionToday.consumed.kcal.toLocaleString()} kcal
              </span>
            </div>
            <div className="h-1.5 rounded-full bg-[#EFECE6] overflow-hidden max-w-md">
              <div
                className={`h-full rounded-full transition-all ${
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
          </div>

          <div className="flex items-center justify-between sm:justify-end gap-4 shrink-0">
            <div className="flex items-baseline gap-1.5 num-tabular">
              <span
                className={`text-xl font-bold leading-none ${
                  nutritionToday.remaining.kcal < 0 ? 'text-[#D94E1F]' : 'text-[#111214]'
                }`}
              >
                {nutritionToday.remaining.kcal >= 0
                  ? nutritionToday.remaining.kcal.toLocaleString()
                  : `+${Math.abs(nutritionToday.remaining.kcal).toLocaleString()}`}
              </span>
              <span className="text-[11px] text-[#5E626B]">
                {nutritionToday.remaining.kcal >= 0 ? 'kcal 剩余' : 'kcal 超出'}
              </span>
            </div>
            <span className="px-3 py-1.5 rounded-lg bg-[#FAF9F6] group-hover:bg-[#111214] border border-[#E5E4DF] group-hover:border-[#111214] text-xs font-medium text-[#111214] group-hover:text-white transition-colors">
              {nutritionToday.consumed.kcal > 0 ? '去记录 →' : '记一顿 →'}
            </span>
          </div>
        </button>
      )}

      {/* Today On-Demand AI Coach + Persistent Memory */}
      <TodayCoachCard
        profile={profile}
        coachMemory={coachMemory}
        icuConnected={icuConnected}
        onSelectWorkout={onSelectWorkout}
        onMemoryUpdated={onMemoryUpdated}
        onGoConnect={() => onNavigate('connections')}
      />

      {/* Main 2-Column Editorial Split */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-8 bg-white border border-[#E5E4DF] rounded-2xl p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2 pb-4 border-b border-[#F1F0EB]">
              <div className="flex items-center gap-3 flex-wrap">
                <h2 className="font-editorial text-lg font-semibold text-[#111214]">最近活动</h2>
                {(stravaConnected || activities.some((a) => a.isStravaDerived || a.stravaActivityId)) && (
                  <PoweredByStravaBadge compact />
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {(icuConnected || stravaConnected) && onQuickSyncConnected && (
                  <button
                    type="button"
                    disabled={syncingReal}
                    onClick={onQuickSyncConnected}
                    className="px-3 py-1.5 rounded-lg bg-[#111214] hover:bg-[#2A2C30] text-white text-xs font-medium disabled:opacity-50"
                  >
                    {syncingReal ? '同步中…' : '同步最新'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onNavigate('connections')}
                  className="px-3 py-1.5 rounded-lg bg-[#FAF9F6] hover:bg-[#F1F0EB] border border-[#E5E4DF] text-xs text-[#111214] font-medium"
                >
                  + 上传 .FIT
                </button>
              </div>
            </div>

            {activities.length === 0 ? (
              icuConnected && icuSkippedStravaStubs > 0 ? (
                <div className="py-5">
                  <StravaStubNoticeCard
                    skippedStravaStubs={icuSkippedStravaStubs}
                    surface="dashboard"
                    onGoConnections={() => onNavigate('connections')}
                  />
                </div>
              ) : (
                <div className="py-12 px-4 text-center space-y-3">
                  <div className="font-editorial text-lg font-semibold text-[#111214]">
                    还没有同步任何骑行记录
                  </div>
                  <p className="text-xs text-[#5E626B] max-w-md mx-auto leading-relaxed">
                    连接 Intervals.icu（支持 Garmin / 高驰 / Wahoo / Zwift）、Strava，或直接上传原始 `.fit` 文件，系统将自动计算连续时间窗功率曲线与室外做功块。
                  </p>
                  <div className="flex items-center justify-center gap-2.5 pt-2 flex-wrap">
                    {localDevAvailable && onQuickSyncLocalDev && (
                      <button
                        type="button"
                        disabled={syncingReal}
                        onClick={onQuickSyncLocalDev}
                        className="px-4 py-2 rounded-xl bg-[#D94E1F] hover:bg-[#BF4117] text-white text-xs font-medium disabled:opacity-50"
                      >
                        {syncingReal ? '正在同步 90 天真实数据…' : '一键同步我的真实数据'}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onNavigate('connections')}
                      className="px-4 py-2 rounded-xl bg-[#111214] hover:bg-[#2A2C30] text-white text-xs font-medium"
                    >
                      前往连接中心
                    </button>
                  </div>
                </div>
              )
            ) : (
              <>
                {shouldShowPartialStravaStubNotice({
                  icuConnected,
                  stravaConnected,
                  validRides: activities.length,
                  skippedStravaStubs: icuSkippedStravaStubs,
                }) && (
                  <div className="pt-3.5 pb-1">
                    <StravaStubPartialNoticeBar
                      userId={profile.id}
                      validRides={activities.length}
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
                      className="py-4 px-2 -mx-2 rounded-xl space-y-2.5 cursor-pointer hover:bg-[#FAF9F6] transition-colors group"
                    >
                      <div className="flex items-start justify-between gap-3 flex-wrap">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-sm font-semibold text-[#111214] group-hover:text-[#D94E1F] transition-colors">
                              {act.name}
                            </span>
                            <span className="px-2 py-0.5 text-[10px] rounded-md bg-[#F6F6F3] border border-[#E5E4DF] text-[#5E626B]">
                              {ORIGIN_LABEL[act.originProvider]}
                            </span>
                            {act.countsAsQuality && (
                              <span className="px-2 py-0.5 text-[10px] rounded-md bg-[#D94E1F]/10 text-[#D94E1F] font-medium">
                                {STIMULUS_ZH[act.stimulusClass]}
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-[#5E626B] mt-1.5 flex items-center gap-3 flex-wrap num-tabular">
                            <span className="text-[#8C9099]">{act.date}</span>
                            <span>{formatDuration(act.movingSec)}</span>
                            <span>{act.distanceKm} km</span>
                            <span>↗ {act.elevationM} m</span>
                            {act.npWatts > 0 ? (
                              <>
                                <span className="text-[#111214] font-semibold">NP {Math.round(act.npWatts)}W</span>
                                <span>IF {act.intensityFactor.toFixed(2)}</span>
                                <span>TSS {Math.round(act.tss)}</span>
                                <span>{act.workKj} kJ</span>
                              </>
                            ) : (
                              <>
                                {act.avgHr ? <span>均心率 {act.avgHr} bpm</span> : null}
                                <span className="text-[#8C9099]">无功率数据</span>
                              </>
                            )}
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
                          <span className="px-2.5 py-1 rounded-lg bg-white border border-[#E5E4DF] group-hover:border-[#111214] text-[11px] text-[#5E626B] group-hover:text-[#111214] font-medium transition-colors">
                            分析 →
                          </span>
                        </div>
                      </div>

                      {act.workBlocks.length > 0 && (
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {act.workBlocks.slice(0, 4).map((b, i) => (
                            <span
                              key={i}
                              className="px-2.5 py-0.5 rounded-full bg-white border border-[#E5E4DF] text-[11px] text-[#5E626B] num-tabular"
                            >
                              {b.kind} · {Math.round(b.durationSec / 60)}m@{Math.round(b.pctFtp ?? 0)}%
                              {b.elevationGainM && b.elevationGainM >= 15 ? ` +${Math.round(b.elevationGainM)}m` : ''}
                              {b.placement === 'late' ? ' · 后程' : ''}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
                {activities.length > 8 && (
                  <div className="pt-3 border-t border-[#F1F0EB] text-center">
                    <button
                      type="button"
                      onClick={() => setShowAllActivities((v) => !v)}
                      className="px-4 py-1.5 rounded-lg bg-[#FAF9F6] hover:bg-[#F1F0EB] border border-[#E5E4DF] text-xs text-[#5E626B] font-medium"
                    >
                      {showAllActivities ? '收起列表' : `展开其余 ${activities.length - 8} 场活动（共 ${activities.length} 场）`}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>

        {/* Right: Featured Colorful Workout + Quiet Feature Entry */}
        <div className="lg:col-span-4 space-y-4">
          {featuredWorkout && (
            <div className="bg-white border border-[#E5E4DF] rounded-2xl p-5 space-y-3.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-[#8C9099] uppercase tracking-wider">推荐训练课</span>
                <span className="text-[11px] text-[#5E626B] num-tabular">
                  {formatDuration(featuredWorkout.duration_seconds)} · {Math.round(featuredWorkout.normalized_power_pct * 100)}% FTP
                </span>
              </div>
              <div>
                <h3 className="font-editorial text-lg font-semibold text-[#111214]">{featuredWorkout.name}</h3>
                {featuredWorkout.description && (
                  <p className="text-xs text-[#5E626B] mt-1 leading-relaxed line-clamp-2">
                    {featuredWorkout.description}
                  </p>
                )}
              </div>

              <div className="pt-1">
                <WorkoutBarChart workout={featuredWorkout} compact ftp={profile.ftp} />
              </div>

              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => (onSelectWorkout ? onSelectWorkout(featuredWorkout) : onNavigate('library'))}
                  className="flex-1 py-2 rounded-xl bg-[#111214] hover:bg-[#2A2C30] text-white text-xs font-medium transition-colors"
                >
                  查看详情 / 写入码表
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('library')}
                  className="px-3 py-2 rounded-xl bg-[#FAF9F6] hover:bg-[#F1F0EB] border border-[#E5E4DF] text-[#111214] text-xs font-medium num-tabular"
                >
                  {totalCatalogCount.toLocaleString()} 节库
                </button>
              </div>
            </div>
          )}

          <div className="bg-white border border-[#E5E4DF] rounded-2xl p-5 space-y-3">
            <div className="text-xs font-semibold text-[#111214]">免费 vs Pro 核心功能导览</div>
            <div className="space-y-2.5 text-xs">
              <button
                type="button"
                onClick={() => onNavigate('radar')}
                className="w-full text-left p-3 rounded-xl bg-[#FAF9F6] hover:bg-[#F1F0EB] border border-[#E5E4DF] transition-colors flex items-center justify-between gap-2"
              >
                <div>
                  <div className="font-semibold text-[#111214]">六边形能力图与全国对比</div>
                  <div className="text-[11px] text-[#5E626B] mt-0.5">基础战力卡免费晒图 · Pro 解锁 6 维细分分位</div>
                </div>
                <span className="text-xs text-[#D94E1F] font-semibold shrink-0">晒图 →</span>
              </button>

              <button
                type="button"
                onClick={() => onNavigate('plan')}
                className="w-full text-left p-3 rounded-xl bg-[#FAF9F6] hover:bg-[#F1F0EB] border border-[#E5E4DF] transition-colors flex items-center justify-between gap-2"
              >
                <div>
                  <div className="font-semibold text-[#111214]">AI 制定周期备赛计划</div>
                  <div className="text-[11px] text-[#5E626B] mt-0.5">4 阶段排课 · 动态替换团练 · 每日 kJ 营养</div>
                </div>
                <span className="text-xs text-[#D94E1F] font-semibold shrink-0">PRO →</span>
              </button>

              {!isPro && (
                <button
                  type="button"
                  onClick={onOpenPro}
                  className="w-full py-2.5 rounded-xl bg-[#D94E1F] hover:bg-[#BF4117] text-white text-xs font-medium transition-colors"
                >
                  解锁 Pro 会员（单次备赛 ¥9.9 / 年卡 ¥99）
                </button>
              )}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
