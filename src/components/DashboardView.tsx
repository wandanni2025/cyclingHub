import type { ActivityRecord, AppRoute, AthleteProfile } from '../types';
import { formatDuration } from '../types';

interface DashboardViewProps {
  profile: AthleteProfile;
  activities: ActivityRecord[];
  icuConnected: boolean;
  stravaConnected: boolean;
  writebackEnabled: boolean;
  llmStatus: string;
  onNavigate: (route: AppRoute) => void;
  onOpenPro: () => void;
}

const ORIGIN_BADGES: Record<ActivityRecord['originProvider'], { label: string; tone: string }> = {
  icu_garmin: { label: 'Garmin · ICU', tone: 'bg-blue-950/70 text-blue-300 border-blue-700/40' },
  icu_coros: { label: 'COROS · ICU', tone: 'bg-amber-950/70 text-amber-300 border-amber-700/40' },
  icu_wahoo: { label: 'Wahoo · ICU', tone: 'bg-sky-950/70 text-sky-300 border-sky-700/40' },
  icu_zwift: { label: 'Zwift · ICU', tone: 'bg-orange-950/70 text-orange-300 border-orange-700/40' },
  fit_upload: { label: '.FIT 原文件', tone: 'bg-emerald-950/70 text-emerald-300 border-emerald-700/40' },
  direct_api: { label: '官方直连', tone: 'bg-emerald-950/70 text-emerald-300 border-emerald-700/40' },
  strava: { label: 'Strava 仅本人可见', tone: 'bg-rose-950/70 text-rose-300 border-rose-700/40' },
  demo_seed: { label: '示例数据', tone: 'bg-gray-800 text-gray-300 border-gray-700' },
};

const STIMULUS_ZH: Record<ActivityRecord['stimulusClass'], string> = {
  recovery: '主动恢复',
  endurance: '有氧耐力',
  tempo_threshold: '阈值/节奏质量课',
  vo2_climb: 'VO2 / 爬坡质量课',
  race_stochastic: '比赛拉扯刺激',
  mixed_quality: '长距离混合质量课',
};

export function DashboardView({
  profile,
  activities,
  icuConnected,
  stravaConnected,
  writebackEnabled,
  llmStatus,
  onNavigate,
  onOpenPro,
}: DashboardViewProps) {
  const totalSec = activities.reduce((s, a) => s + a.movingSec, 0);
  const totalDist = activities.reduce((s, a) => s + a.distanceKm, 0);
  const totalElev = activities.reduce((s, a) => s + a.elevationM, 0);
  const totalKj = activities.reduce((s, a) => s + a.workKj, 0);
  const qualityCount = activities.filter((a) => a.countsAsQuality).length;
  const wKg = (profile.ftp / Math.max(40, profile.weightKg)).toFixed(2);
  const isPro = profile.membership === 'pro' || profile.membership === 'pro_race';

  return (
    <div className="space-y-6">
      {/* Hero Banner */}
      <section className="rounded-2xl border border-gray-800 bg-gradient-to-br from-gray-900 via-gray-900 to-cyan-950/30 p-6">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-2">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                国内已备案直连加速
              </span>
              <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
                {llmStatus}
              </span>
              {isPro ? (
                <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-500/20 text-amber-300 border border-amber-500/40">
                  PRO 会员已激活
                </span>
              ) : (
                <button
                  type="button"
                  onClick={onOpenPro}
                  className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-amber-500 text-gray-950 hover:bg-amber-400 transition-colors"
                >
                  免费版 · 升级 Pro 解锁雷达与备赛
                </button>
              )}
            </div>
            <h2 className="text-2xl font-bold text-white tracking-tight">
              欢迎回来，{profile.nickname} · 当前功体比 <span className="text-cyan-400">{wKg} W/kg</span>
            </h2>
            <p className="text-sm text-gray-400 max-w-2xl">
              基于连续时间窗 CP 曲线与室外真实做功块（Outdoor Work-Blocks）驱动：免费使用 1,396+ 功率课表与 Riduck 式 Strava 自动回写，Pro 解锁全国六边形对比与 AI 周期化备赛计划。
            </p>
          </div>

          <div className="flex items-center gap-2.5 flex-wrap shrink-0">
            <button
              type="button"
              onClick={() => onNavigate('radar')}
              className="px-4 py-2.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-gray-950 text-sm font-semibold transition-colors"
            >
              查看六边形全国排位
            </button>
            <button
              type="button"
              onClick={() => onNavigate('plan')}
              className="px-4 py-2.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border border-emerald-500/40 text-sm font-semibold transition-colors"
            >
              AI 制定比赛计划
            </button>
          </div>
        </div>

        {/* Metrics Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 mt-5">
          <div className="p-3.5 rounded-xl bg-gray-950/60 border border-gray-800">
            <div className="text-xs text-gray-500">近期骑行时长</div>
            <div className="text-xl font-bold text-white mt-1">{(totalSec / 3600).toFixed(1)}h</div>
            <div className="text-[11px] text-gray-500 mt-0.5">{activities.length} 场 · {qualityCount} 次质量刺激</div>
          </div>
          <div className="p-3.5 rounded-xl bg-gray-950/60 border border-gray-800">
            <div className="text-xs text-gray-500">累计距离 / 爬升</div>
            <div className="text-xl font-bold text-white mt-1">{Math.round(totalDist)} km</div>
            <div className="text-[11px] text-emerald-400 mt-0.5">↗ {totalElev.toLocaleString()} m</div>
          </div>
          <div className="p-3.5 rounded-xl bg-gray-950/60 border border-gray-800">
            <div className="text-xs text-gray-500">真实做功总量</div>
            <div className="text-xl font-bold text-white mt-1">{totalKj.toLocaleString()}</div>
            <div className="text-[11px] text-gray-500 mt-0.5">kJ（≈ kcal 能量）</div>
          </div>
          <div className="p-3.5 rounded-xl bg-gray-950/60 border border-gray-800">
            <div className="text-xs text-gray-500">Intervals.icu 枢纽</div>
            <div className={`text-sm font-semibold mt-1.5 ${icuConnected ? 'text-emerald-400' : 'text-amber-300'}`}>
              {icuConnected ? '✅ 已连接 (%FTP)' : '未连接 · 点击配置'}
            </div>
            <button
              type="button"
              onClick={() => onNavigate('connections')}
              className="text-[11px] text-cyan-400 hover:underline mt-0.5"
            >
              管理 Garmin / 高驰 / Zwift →
            </button>
          </div>
          <div className="p-3.5 rounded-xl bg-gray-950/60 border border-gray-800">
            <div className="text-xs text-gray-500">Riduck 式 Strava 回写</div>
            <div className={`text-sm font-semibold mt-1.5 ${writebackEnabled ? 'text-cyan-300' : 'text-gray-400'}`}>
              {stravaConnected ? (writebackEnabled ? '⚡ 自动回写已开' : '已暂停') : '免费可用 · 试玩预览'}
            </div>
            <button
              type="button"
              onClick={() => onNavigate('connections')}
              className="text-[11px] text-cyan-400 hover:underline mt-0.5"
            >
              配置回写模板 →
            </button>
          </div>
        </div>
      </section>

      {/* Four Pillar Quick Entry */}
      <section className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3.5">
        <button
          type="button"
          onClick={() => onNavigate('library')}
          className="text-left p-4 rounded-2xl bg-gray-900 border border-gray-800 hover:border-blue-500/50 transition-all group"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300">免费永久</span>
            <span className="text-gray-500 group-hover:text-blue-400 text-xs">进入 →</span>
          </div>
          <h3 className="font-bold text-white mt-2.5">1,396+ 功率课表库</h3>
          <p className="text-xs text-gray-400 mt-1 leading-relaxed">
            TrainerRoad / 石门山爬坡专项 / 自定义拖拽编课，原生 `%FTP` 一键下发 ICU 或导出 `.zwo`/`.fit`。
          </p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('connections')}
          className="text-left p-4 rounded-2xl bg-gray-900 border border-gray-800 hover:border-orange-500/50 transition-all group"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300">免费增长飞轮</span>
            <span className="text-gray-500 group-hover:text-orange-400 text-xs">进入 →</span>
          </div>
          <h3 className="font-bold text-white mt-2.5">多平台连接 & Riduck 回写</h3>
          <p className="text-xs text-gray-400 mt-1 leading-relaxed">
            支持 Strava 无损防覆盖回写、ICU 枢纽覆盖 Garmin/高驰/Zwift/Wahoo，以及国行 Garmin / 迈金 `.fit` 上传。
          </p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('radar')}
          className="text-left p-4 rounded-2xl bg-gray-900 border border-cyan-500/30 hover:border-cyan-400 transition-all group"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 font-semibold">PRO 核心 1</span>
            <span className="text-gray-500 group-hover:text-cyan-400 text-xs">进入 →</span>
          </div>
          <h3 className="font-bold text-white mt-2.5">六边形能力图 + 全国对比</h3>
          <p className="text-xs text-gray-400 mt-1 leading-relaxed">
            严格连续窗 CP 雷达、短板一键跳补强课表、全国分性别/体重/省市百分位，生成小红书/微信高颜值晒图卡。
          </p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('plan')}
          className="text-left p-4 rounded-2xl bg-gray-900 border border-emerald-500/30 hover:border-emerald-400 transition-all group"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 font-semibold">PRO 核心 2</span>
            <span className="text-gray-500 group-hover:text-emerald-400 text-xs">进入 →</span>
          </div>
          <h3 className="font-bold text-white mt-2.5">AI 制定比赛计划</h3>
          <p className="text-xs text-gray-400 mt-1 leading-relaxed">
            4 阶段周期编排、周末硬团练自动替换不叠加、≥3h 长骑按实做功 kJ 营养，确认后一键写入 ICU。
          </p>
        </button>
      </section>

      {/* Recent Activities with Outdoor Work-Blocks */}
      <section className="rounded-2xl border border-gray-800 bg-gray-900/70 p-5 space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div>
            <h3 className="text-base font-bold text-white">近期骑行与室外真实做功块（Outdoor Work-Blocks）</h3>
            <p className="text-xs text-gray-400 mt-0.5">
              不靠整场均瓦误判训练类型，直接拆解真实连续做功段与刺激归类
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('connections')}
            className="px-3 py-1.5 rounded-lg bg-gray-800 hover:bg-gray-700 border border-gray-700 text-xs text-cyan-300"
          >
            + 上传 .FIT 骑行记录
          </button>
        </div>

        <div className="space-y-3">
          {activities.map((act) => {
            const origin = ORIGIN_BADGES[act.originProvider] || ORIGIN_BADGES.demo_seed;
            return (
              <div
                key={act.id}
                className="p-4 rounded-xl bg-gray-950/60 border border-gray-800 hover:border-gray-700 transition-colors space-y-2.5"
              >
                <div className="flex items-start justify-between gap-3 flex-wrap">
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-semibold text-white">{act.name}</span>
                      <span className={`px-2 py-0.5 text-[10px] rounded border ${origin.tone}`}>
                        {origin.label}
                      </span>
                      <span
                        className={`px-2 py-0.5 text-[10px] rounded border ${
                          act.countsAsQuality
                            ? 'bg-amber-950/60 text-amber-300 border-amber-700/40'
                            : 'bg-gray-800 text-gray-400 border-gray-700'
                        }`}
                      >
                        {STIMULUS_ZH[act.stimulusClass]}
                      </span>
                    </div>
                    <div className="text-xs text-gray-400 mt-1 flex items-center gap-3 flex-wrap">
                      <span>{act.date}</span>
                      <span>{formatDuration(act.movingSec)}</span>
                      <span>{act.distanceKm} km</span>
                      <span>↗ {act.elevationM} m</span>
                      <span className="text-cyan-300 font-medium">NP {Math.round(act.npWatts)}W</span>
                      <span>IF {act.intensityFactor.toFixed(2)}</span>
                      <span>TSS {Math.round(act.tss)}</span>
                      <span>{act.workKj} kJ</span>
                    </div>
                  </div>
                  <div className="text-[11px] text-gray-500">
                    {act.writebackStatus === 'written' ? (
                      <span className="text-emerald-400">✓ Strava 已回写</span>
                    ) : (
                      <span>待回写 / 可预览</span>
                    )}
                  </div>
                </div>

                {act.workBlocks.length > 0 && (
                  <div className="flex items-center gap-1.5 flex-wrap pt-1 border-t border-gray-800/80">
                    <span className="text-[11px] text-gray-500 mr-1">识别做功块:</span>
                    {act.workBlocks.slice(0, 4).map((b, i) => (
                      <span
                        key={i}
                        className="px-2 py-0.5 rounded bg-gray-800/90 border border-gray-700/70 text-[11px] text-gray-200"
                      >
                        {b.kind} · {Math.round(b.durationSec / 60)}m@{Math.round(b.pctFtp ?? 0)}%
                        {b.elevationGainM ? ` (+${Math.round(b.elevationGainM)}m)` : ''}
                        {b.placement === 'late' ? ' · 后程' : ''}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
