import { useState } from 'react';
import type { ActivityRecord, AppRoute, AthleteProfile, Workout } from '../types';
import { formatDuration } from '../types';
import { WorkoutBarChart } from './WorkoutBarChart';

interface DashboardViewProps {
  profile: AthleteProfile;
  activities: ActivityRecord[];
  isDemoData?: boolean;
  localDevAvailable?: boolean;
  icuConnected: boolean;
  stravaConnected: boolean;
  writebackEnabled: boolean;
  featuredWorkout?: Workout;
  totalCatalogCount?: number;
  onNavigate: (route: AppRoute) => void;
  onOpenPro: () => void;
  onSelectWorkout?: (w: Workout) => void;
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
  strava: 'Strava（仅本人）',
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
  profile,
  activities,
  isDemoData = false,
  localDevAvailable = false,
  icuConnected,
  stravaConnected,
  writebackEnabled,
  featuredWorkout,
  totalCatalogCount = 1392,
  onNavigate,
  onOpenPro,
  onSelectWorkout,
  onQuickSyncLocalDev,
  syncingReal = false,
}: DashboardViewProps) {
  const [showAllActivities, setShowAllActivities] = useState(false);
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
      {/* Demo Data Notice -> One-Click Real Data Sync */}
      {isDemoData && (
        <div className="p-4 rounded-2xl bg-white border border-[#D94E1F]/35 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="text-xs text-[#5E626B]">
            <strong className="text-[#111214]">当前展示的是示例骑行数据</strong> · 连接 Intervals.icu / Strava 或上传 `.fit` 文件即可自动替换为你的真实功率曲线与活动记录。
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {localDevAvailable && onQuickSyncLocalDev && (
              <button
                type="button"
                disabled={syncingReal}
                onClick={onQuickSyncLocalDev}
                className="px-3.5 py-1.5 rounded-lg bg-[#D94E1F] hover:bg-[#BF4117] text-white text-xs font-medium disabled:opacity-50"
              >
                {syncingReal ? '正在拉取真实数据…' : '一键同步我的真实数据'}
              </button>
            )}
            <button
              type="button"
              onClick={() => onNavigate('connections')}
              className="px-3.5 py-1.5 rounded-lg bg-[#111214] hover:bg-[#2A2C30] text-white text-xs font-medium"
            >
              前往连接中心
            </button>
          </div>
        </div>
      )}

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
        <div className="bg-white border border-[#E5E4DF] rounded-2xl p-5">
          <div className="text-xs text-[#8C9099]">当前功体比</div>
          <div className="mt-2 flex items-baseline gap-1.5">
            <span className="text-3xl font-bold text-[#111214] num-tabular">{wKg}</span>
            <span className="text-xs text-[#5E626B] font-medium">W/kg</span>
          </div>
          <div className="text-[11px] text-[#8C9099] mt-1.5 num-tabular">
            FTP {profile.ftp}W · 体重 {profile.weightKg}kg
          </div>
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
          <div className="text-xs text-[#8C9099]">平台同步</div>
          <div className="mt-2 space-y-1 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-[#5E626B]">Intervals.icu</span>
              <span className={icuConnected ? 'text-[#111214] font-semibold' : 'text-[#8C9099]'}>
                {icuConnected ? '已连接' : '未连接'}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[#5E626B]">Strava 简介同步</span>
              <span className={stravaConnected && writebackEnabled ? 'text-[#D94E1F] font-semibold' : 'text-[#8C9099]'}>
                {stravaConnected ? (writebackEnabled ? '已启用' : '已暂停') : '未连接'}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('connections')}
            className="text-left text-[11px] text-[#D94E1F] hover:underline mt-2 font-medium"
          >
            管理平台连接 →
          </button>
        </div>
      </section>

      {/* Main 2-Column Editorial Split: Left Recent Rides / Right Featured Colorful Workout */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left: Recent Rides & Outdoor Work-Blocks */}
        <div className="lg:col-span-8 bg-white border border-[#E5E4DF] rounded-2xl p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2 pb-4 border-b border-[#F1F0EB]">
              <h2 className="font-editorial text-lg font-semibold text-[#111214]">最近活动</h2>
              <button
                type="button"
                onClick={() => onNavigate('connections')}
                className="px-3 py-1.5 rounded-lg bg-[#FAF9F6] hover:bg-[#F1F0EB] border border-[#E5E4DF] text-xs text-[#111214] font-medium shrink-0"
              >
                + 上传 .FIT
              </button>
            </div>

            <div className="divide-y divide-[#F1F0EB]">
              {visibleActivities.map((act) => (
                <div key={act.id} className="py-4 space-y-2.5">
                  <div className="flex items-start justify-between gap-3 flex-wrap">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-semibold text-[#111214]">{act.name}</span>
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
                    {stravaConnected && (
                      act.writebackStatus === 'written' ? (
                        <span className="text-[11px] text-[#5E626B]">已同步到 Strava</span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onNavigate('connections')}
                          className="text-[11px] text-[#D94E1F] hover:underline font-medium"
                        >
                          未同步到 Strava →
                        </button>
                      )
                    )}
                  </div>

                  {act.workBlocks.length > 0 && (
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {act.workBlocks.slice(0, 4).map((b, i) => (
                        <span
                          key={i}
                          className="px-2.5 py-0.5 rounded-full bg-[#FAF9F6] border border-[#E5E4DF] text-[11px] text-[#5E626B] num-tabular"
                        >
                          {b.kind} · {Math.round(b.durationSec / 60)}m@{Math.round(b.pctFtp ?? 0)}%
                          {b.elevationGainM ? ` +${Math.round(b.elevationGainM)}m` : ''}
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

              {/* Colorful Z1-Z7 WorkoutBarChart */}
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
                  <div className="text-[11px] text-[#5E626B] mt-0.5">6 维连续窗雷达 · 短板匹配课表 · 晒图导出</div>
                </div>
                <span className="text-xs text-[#D94E1F] font-semibold shrink-0">PRO →</span>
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
                  解锁 Pro 会员（单场 ¥9.9 / 年卡 ¥68）
                </button>
              )}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
