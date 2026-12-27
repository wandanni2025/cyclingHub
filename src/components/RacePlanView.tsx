import { useMemo, useState } from 'react';
import { apiClient } from '../services/apiClient';
import { WorkoutBarChart } from './WorkoutBarChart';
import { ConfirmDialog } from './ConfirmDialog';
import type {
  AthleteProfile,
  PlanDayItem,
  RacePlanInput,
  RaceType,
  TrainingPlan,
  Workout,
} from '../types';
import { formatDuration } from '../types';

interface RacePlanViewProps {
  profile: AthleteProfile;
  activePlan: TrainingPlan | null;
  icuConnected: boolean;
  onPlanUpdated: (plan: TrainingPlan) => void;
  onEditWorkoutInCustomForm: (workout: Workout) => void;
  onOpenPro: () => void;
  onGoConnect: () => void;
}

const RACE_PRESETS: Array<{
  type: RaceType;
  label: string;
  name: string;
  distanceKm: number;
  elevationM: number;
}> = [
  { type: 'shimen_pr', label: '石门山刷 PR', name: '石门山爬坡 PR 挑战', distanceKm: 24.7, elevationM: 1143 },
  { type: 'climb', label: '国内爬坡赛', name: '妙峰山 / 经典长爬坡赛', distanceKm: 42, elevationM: 1350 },
  { type: 'gran_fondo', label: '格兰芬多', name: '格兰芬多大众耐力赛', distanceKm: 120, elevationM: 1650 },
  { type: 'lake_endurance', label: '环湖耐力赛', name: '千岛湖环湖耐力挑战', distanceKm: 138, elevationM: 980 },
  { type: 'criterium', label: '城市绕圈赛', name: '城市绕圈拉扯赛', distanceKm: 48, elevationM: 220 },
];

const WEEKDAY_LABELS = [
  [1, '周一'],
  [2, '周二'],
  [3, '周三'],
  [4, '周四'],
  [5, '周五'],
  [6, '周六'],
  [7, '周日'],
] as const;

function defaultFutureDate(daysAhead: number): string {
  const d = new Date(Date.now() + daysAhead * 86400000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function RacePlanView({
  profile,
  activePlan,
  icuConnected,
  onPlanUpdated,
  onEditWorkoutInCustomForm,
  onOpenPro,
  onGoConnect,
}: RacePlanViewProps) {
  const [raceType, setRaceType] = useState<RaceType>(activePlan?.input.raceType || 'shimen_pr');
  const [raceName, setRaceName] = useState(activePlan?.input.raceName || '石门山爬坡 PR 挑战');
  const [raceDate, setRaceDate] = useState(activePlan?.input.raceDate || defaultFutureDate(56));
  const [distanceKm, setDistanceKm] = useState(activePlan?.input.distanceKm || 24.7);
  const [elevationM, setElevationM] = useState(activePlan?.input.elevationM || 1143);
  const [weeklyHours, setWeeklyHours] = useState(activePlan?.input.weeklyHours || 9.5);
  const [availableDays, setAvailableDays] = useState<number[]>(activePlan?.input.availableDays || [2, 4, 6, 7]);
  const [strengthDays, setStrengthDays] = useState<number[]>(activePlan?.input.strengthDays || [3]);
  const [weekendHardRide, setWeekendHardRide] = useState(activePlan?.input.weekendHardRide ?? true);

  const [generating, setGenerating] = useState(false);
  const [selectedWeek, setSelectedWeek] = useState(1);
  const [pendingPushDay, setPendingPushDay] = useState<{ day: PlanDayItem; kind: 'workout' | 'note' } | null>(null);
  const [pushing, setPushing] = useState(false);
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const isPro = profile.membership === 'pro' || profile.membership === 'pro_race';

  const applyPreset = (p: (typeof RACE_PRESETS)[number]) => {
    setRaceType(p.type);
    setRaceName(p.name);
    setDistanceKm(p.distanceKm);
    setElevationM(p.elevationM);
  };

  const toggleDay = (list: number[], setter: (v: number[]) => void, day: number) => {
    setter(list.includes(day) ? list.filter((d) => d !== day) : [...list, day].sort((a, b) => a - b));
  };

  const handleGenerate = async () => {
    setGenerating(true);
    setToast(null);
    try {
      const input: RacePlanInput = {
        raceName,
        raceDate,
        raceType,
        distanceKm: Number(distanceKm) || 50,
        elevationM: Number(elevationM) || 500,
        weeklyHours: Number(weeklyHours) || 8,
        availableDays: availableDays.length >= 2 ? availableDays : [2, 4, 6, 7],
        strengthDays,
        weekendHardRide,
        weightKg: profile.weightKg,
        ftp: profile.ftp,
      };
      const res = await apiClient.generatePlan(input, true);
      onPlanUpdated(res.plan);
      setSelectedWeek(1);
      setToast({
        type: 'ok',
        text: `✅ 已生成 ${res.plan.totalWeeks} 周周期化备赛计划（教练总评模型：${res.plan.aiModelUsed || '规则引擎'}）`,
      });
    } catch (e: any) {
      setToast({ type: 'err', text: e.message });
    } finally {
      setGenerating(false);
    }
  };

  const handleApplyReplacement = async () => {
    try {
      const res = await apiClient.applyPlanReplacement();
      onPlanUpdated(res.plan);
      setToast({ type: 'ok', text: '✅ 已应用动态调课：周中质量课已替换为轻松有氧恢复（不叠加疲劳）' });
    } catch (e: any) {
      setToast({ type: 'err', text: e.message });
    }
  };

  const confirmPushToIcu = async () => {
    if (!pendingPushDay) return;
    setPushing(true);
    setToast(null);
    try {
      if (pendingPushDay.kind === 'workout' && pendingPushDay.day.workout) {
        const res = await apiClient.syncWorkoutToIcu(pendingPushDay.day.workout, pendingPushDay.day.date, true);
        setToast({
          type: 'ok',
          text: `✅ 已推送原生 %FTP 课表至 ICU (${pendingPushDay.day.date})：${res.verification?.allStepsUsePctFtp ? '%FTP 回读通过' : '已提交'}`,
        });
      } else if (pendingPushDay.kind === 'note') {
        const res = await apiClient.syncNoteToIcu(pendingPushDay.day.nutrition, true);
        setToast({
          type: 'ok',
          text: `✅ 已写入独立营养 NOTE (${pendingPushDay.day.date}) · ${res.workoutsUnchanged ? '确认当日 WORKOUT 零修改' : '请核对日历'}`,
        });
      }
      setPendingPushDay(null);
    } catch (e: any) {
      setToast({ type: 'err', text: e.message });
      setPendingPushDay(null);
    } finally {
      setPushing(false);
    }
  };

  const weeks = useMemo(() => {
    if (!activePlan) return [];
    const map = new Map<number, PlanDayItem[]>();
    for (const d of activePlan.days) {
      if (!map.has(d.weekIndex)) map.set(d.weekIndex, []);
      map.get(d.weekIndex)!.push(d);
    }
    return Array.from(map.entries()).sort((a, b) => a[0] - b[0]);
  }, [activePlan]);

  const currentWeekDays = weeks.find(([w]) => w === selectedWeek)?.[1] || [];
  const weekLocked = !isPro && selectedWeek > 1;

  return (
    <div className="space-y-6">
      {/* Race Setup Wizard */}
      <section className="rounded-2xl border border-gray-800 bg-gray-900/80 p-5 space-y-4">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div>
            <div className="flex items-center gap-2">
              <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-amber-500/20 text-amber-300 border border-amber-500/40">
                PRO 核心功能 2
              </span>
              <span className="text-xs text-gray-400">
                Capacity → Specificity → Simulation → Taper · 联动 1,396 课表库 + 每日 kJ 营养
              </span>
            </div>
            <h2 className="text-xl font-bold text-white mt-1.5">AI 周期化比赛备赛计划</h2>
          </div>
          {!isPro && (
            <button
              type="button"
              onClick={onOpenPro}
              className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-gray-950 font-semibold text-xs"
            >
              免费试算第 1 周 · Pro 解锁全周期 + 批量推码表
            </button>
          )}
        </div>

        {/* Domestic Presets */}
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-xs text-gray-500">国内常见赛事模板：</span>
          {RACE_PRESETS.map((p) => (
            <button
              key={p.type}
              type="button"
              onClick={() => applyPreset(p)}
              className={`px-3 py-1 rounded-full text-xs border transition-colors ${
                raceType === p.type
                  ? 'bg-emerald-500/20 border-emerald-400 text-emerald-200'
                  : 'bg-gray-800 border-gray-700 text-gray-400 hover:border-gray-500'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>

        {/* Form Fields */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 text-xs">
          <div className="lg:col-span-2">
            <label className="block text-gray-400 mb-1">目标赛事 / 挑战名称</label>
            <input
              type="text"
              value={raceName}
              onChange={(e) => setRaceName(e.target.value)}
              className="w-full px-3 py-2 rounded-lg bg-gray-800 border border-gray-700 text-white"
            />
          </div>
          <div>
            <label className="block text-gray-400 mb-1">比赛日期</label>
            <input
              type="date"
              value={raceDate}
              onChange={(e) => setRaceDate(e.target.value)}
              className="w-full px-3 py-2 rounded-lg bg-gray-800 border border-gray-700 text-white"
            />
          </div>
          <div>
            <label className="block text-gray-400 mb-1">距离 (km) / 爬升 (m)</label>
            <div className="flex gap-1.5">
              <input
                type="number"
                value={distanceKm}
                onChange={(e) => setDistanceKm(Number(e.target.value))}
                className="w-1/2 px-2.5 py-2 rounded-lg bg-gray-800 border border-gray-700 text-white"
              />
              <input
                type="number"
                value={elevationM}
                onChange={(e) => setElevationM(Number(e.target.value))}
                className="w-1/2 px-2.5 py-2 rounded-lg bg-gray-800 border border-gray-700 text-white"
              />
            </div>
          </div>
          <div>
            <label className="block text-gray-400 mb-1">每周可用训练时长 (h)</label>
            <input
              type="number"
              min={3}
              max={25}
              step={0.5}
              value={weeklyHours}
              onChange={(e) => setWeeklyHours(Number(e.target.value))}
              className="w-full px-3 py-2 rounded-lg bg-gray-800 border border-gray-700 text-white"
            />
          </div>
        </div>

        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pt-2 border-t border-gray-800 text-xs">
          <div className="flex items-center gap-4 flex-wrap">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-gray-400">可骑行日：</span>
              {WEEKDAY_LABELS.map(([num, label]) => (
                <button
                  key={num}
                  type="button"
                  onClick={() => toggleDay(availableDays, setAvailableDays, num)}
                  className={`px-2 py-1 rounded border ${
                    availableDays.includes(num)
                      ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200'
                      : 'bg-gray-800 border-gray-700 text-gray-500'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-gray-400">力量日：</span>
              {WEEKDAY_LABELS.map(([num, label]) => (
                <button
                  key={num}
                  type="button"
                  onClick={() => toggleDay(strengthDays, setStrengthDays, num)}
                  className={`px-2 py-1 rounded border ${
                    strengthDays.includes(num)
                      ? 'bg-purple-500/20 border-purple-400 text-purple-200'
                      : 'bg-gray-800 border-gray-700 text-gray-500'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <label className="inline-flex items-center gap-2 text-gray-300 cursor-pointer">
              <input
                type="checkbox"
                checked={weekendHardRide}
                onChange={(e) => setWeekendHardRide(e.target.checked)}
                className="rounded border-gray-600 bg-gray-800 text-emerald-500"
              />
              周末常有硬团练 / 拉扯（自动替换周中质量课，不叠加）
            </label>
          </div>

          <button
            type="button"
            disabled={generating}
            onClick={handleGenerate}
            className="px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-gray-950 font-bold text-sm transition-colors disabled:opacity-50 shrink-0"
          >
            {generating ? 'AI 周期编排 + StepFun 生成总评中...' : '生成 AI 备赛计划'}
          </button>
        </div>

        {toast && (
          <div
            className={`p-3 rounded-xl text-xs ${
              toast.type === 'ok'
                ? 'bg-emerald-950/60 border border-emerald-700/50 text-emerald-200'
                : 'bg-red-950/60 border border-red-700/50 text-red-200'
            }`}
          >
            {toast.text}
          </div>
        )}
      </section>

      {/* Generated Plan Output */}
      {activePlan && (
        <div className="space-y-5">
          {/* Dynamic Adjustment Alert from Outdoor Work-Blocks */}
          {activePlan.dynamicAdjustmentAlert && (
            <div className="p-4 rounded-2xl bg-amber-950/35 border border-amber-500/50 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1">
                <div className="text-xs font-bold text-amber-300">
                  ⚡ 动态调课提醒（基于室外真实做功块 · 替换不叠加原则）
                </div>
                <p className="text-xs text-amber-100/90 leading-relaxed">
                  {activePlan.dynamicAdjustmentAlert.suggestedAction}
                </p>
              </div>
              <button
                type="button"
                onClick={handleApplyReplacement}
                className="px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-gray-950 text-xs font-bold shrink-0"
              >
                一键应用替换
              </button>
            </div>
          )}

          {/* 4-Phase Timeline + StepFun Coach Brief */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-5 rounded-2xl border border-gray-800 bg-gray-900/80 p-4 space-y-3">
              <h3 className="text-sm font-bold text-white">
                周期划分（共 {activePlan.totalWeeks} 周 → {activePlan.input.raceDate}）
              </h3>
              <div className="space-y-2">
                {activePlan.phases.map((p) => (
                  <div key={p.phase} className="p-2.5 rounded-xl bg-gray-950/70 border border-gray-800">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-cyan-300">
                        {p.phase} · {p.label}
                      </span>
                      <span className="text-gray-400">{p.weeks} 周</span>
                    </div>
                    <p className="text-[11px] text-gray-400 mt-1">{p.focus}</p>
                  </div>
                ))}
              </div>
            </div>

            <div className="lg:col-span-7 rounded-2xl border border-cyan-500/30 bg-cyan-950/15 p-4 space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-white">🤖 阶跃星辰 StepFun AI 教练备赛总评</h3>
                <span className="px-2 py-0.5 rounded text-[10px] bg-cyan-500/20 text-cyan-300">
                  {activePlan.aiModelUsed || 'step-3.7-flash'}
                </span>
              </div>
              <p className="text-xs text-gray-200 leading-relaxed whitespace-pre-line">
                {activePlan.aiCoachBrief}
              </p>
            </div>
          </div>

          {/* Week Switcher */}
          <div className="flex items-center gap-2 overflow-x-auto pb-1">
            {weeks.map(([weekNum, wDays]) => {
              const phase = wDays[0]?.phase;
              const locked = !isPro && weekNum > 1;
              return (
                <button
                  key={weekNum}
                  type="button"
                  onClick={() => setSelectedWeek(weekNum)}
                  className={`px-3 py-1.5 rounded-xl text-xs border shrink-0 transition-colors ${
                    selectedWeek === weekNum
                      ? 'bg-emerald-500/20 border-emerald-400 text-emerald-200 font-semibold'
                      : 'bg-gray-900 border-gray-800 text-gray-400 hover:border-gray-600'
                  }`}
                >
                  第 {weekNum} 周 ({phase}) {locked ? '🔒' : ''}
                </button>
              );
            })}
          </div>

          {/* Week Calendar Cards */}
          {weekLocked ? (
            <div className="rounded-2xl border border-amber-500/40 bg-gray-900/90 p-10 text-center space-y-3">
              <div className="text-2xl">🔒</div>
              <h3 className="text-lg font-bold text-white">升级 Pro 解锁第 {selectedWeek}–{activePlan.totalWeeks} 周完整周期计划</h3>
              <p className="text-xs text-gray-400 max-w-md mx-auto">
                免费试算已开放第 1 周完整结构化课表与营养规划；升级 Pro（或 ¥39 单场备赛包）即可解锁全周期、动态调课与一键批量同步至 Intervals.icu / Garmin / 高驰 / Zwift / Wahoo。
              </p>
              <button
                type="button"
                onClick={onOpenPro}
                className="px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-gray-950 font-bold text-sm"
              >
                立即解锁全周期备赛计划
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {currentWeekDays.map((day) => (
                <div
                  key={day.date}
                  className="rounded-2xl border border-gray-800 bg-gray-900/80 p-4 flex flex-col justify-between space-y-3"
                >
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-mono text-gray-400">
                          {day.date} · {WEEKDAY_LABELS[day.weekday - 1]?.[1]}
                        </span>
                        <span
                          className={`px-2 py-0.5 text-[10px] rounded border ${
                            day.dayType === 'quality'
                              ? 'bg-red-950/60 text-red-300 border-red-700/40'
                              : day.dayType === 'long'
                                ? 'bg-amber-950/60 text-amber-300 border-amber-700/40'
                                : day.dayType === 'easy'
                                  ? 'bg-blue-950/60 text-blue-300 border-blue-700/40'
                                  : 'bg-gray-800 text-gray-400 border-gray-700'
                          }`}
                        >
                          {day.dayType === 'quality'
                            ? '质量课'
                            : day.dayType === 'long'
                              ? '≥3h 长骑'
                              : day.dayType === 'easy'
                                ? '有氧/恢复'
                                : '休息/力量'}
                        </span>
                      </div>
                      {day.workout && (
                        <span className="text-xs text-cyan-300 font-medium">
                          {formatDuration(day.workout.duration_seconds)} · NP {Math.round(day.workout.normalized_power_pct * 100)}%
                        </span>
                      )}
                    </div>

                    <h4 className="text-sm font-bold text-white">{day.title}</h4>
                    <p className="text-xs text-gray-400 leading-relaxed">{day.purpose}</p>

                    {day.workout && (
                      <div className="pt-1">
                        <WorkoutBarChart workout={day.workout} compact ftp={profile.ftp} />
                      </div>
                    )}

                    {/* Daily Nutrition Card */}
                    <div className="p-3 rounded-xl bg-gray-950/70 border border-gray-800 text-[11px] space-y-1">
                      <div className="flex items-center justify-between flex-wrap gap-1">
                        <span className="font-semibold text-emerald-300">{day.nutrition.icuNoteTitle}</span>
                        {day.nutrition.longRideRuleApplied && (
                          <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[10px]">
                            ≥3h 长骑实算规则生效
                          </span>
                        )}
                      </div>
                      <div className="text-gray-400">
                        碳水 {day.nutrition.carbLowG}–{day.nutrition.carbHighG}g ({day.nutrition.carbLowGPerKg}–{day.nutrition.carbHighGPerKg} g/kg) · 蛋白 {day.nutrition.proteinLowG}–{day.nutrition.proteinHighG}g · 脂肪 {day.nutrition.fatLowG}–{day.nutrition.fatHighG}g
                      </div>
                      {day.nutrition.fuellingSummary && (
                        <div className="text-gray-500">{day.nutrition.fuellingSummary}</div>
                      )}
                    </div>
                  </div>

                  {/* Action Row */}
                  <div className="flex items-center justify-end gap-2 pt-2 border-t border-gray-800/80 flex-wrap">
                    {day.workout && (
                      <button
                        type="button"
                        onClick={() => onEditWorkoutInCustomForm(day.workout!)}
                        className="px-2.5 py-1.5 rounded-lg bg-purple-600/25 hover:bg-purple-600/40 border border-purple-500/40 text-purple-200 text-xs"
                      >
                        用编辑器微调
                      </button>
                    )}
                    {icuConnected ? (
                      <>
                        {day.workout && (
                          <button
                            type="button"
                            onClick={() => setPendingPushDay({ day, kind: 'workout' })}
                            className="px-2.5 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-gray-950 font-semibold text-xs"
                          >
                            写入 ICU 课表 (%FTP)
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setPendingPushDay({ day, kind: 'note' })}
                          className="px-2.5 py-1.5 rounded-lg bg-gray-800 hover:bg-gray-700 border border-gray-700 text-emerald-300 text-xs"
                        >
                          写入营养 NOTE
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={onGoConnect}
                        className="px-2.5 py-1.5 rounded-lg bg-cyan-600/30 hover:bg-cyan-600/50 border border-cyan-500/40 text-cyan-200 text-xs"
                      >
                        连接 ICU 即可一键下发
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Confirmation Dialog for ICU WORKOUT or NOTE write */}
      <ConfirmDialog
        open={pendingPushDay !== null}
        title={pendingPushDay?.kind === 'note' ? '确认写入独立营养 NOTE' : '确认写入原生 %FTP 课表至 ICU'}
        confirmLabel="确认写入"
        busy={pushing}
        onCancel={() => setPendingPushDay(null)}
        onConfirm={confirmPushToIcu}
      >
        {pendingPushDay?.kind === 'workout' ? (
          <div className="space-y-2 text-xs">
            <p>
              日期：<strong>{pendingPushDay.day.date}</strong> · 课程：<strong>{pendingPushDay.day.title}</strong>
            </p>
            <p className="text-gray-400">
              将使用原生 <code className="text-emerald-300">workout_doc (%ftp)</code> 写入 Intervals.icu，自动同步至 Zwift / Garmin / COROS / Wahoo，并在写后执行聚焦回读校验。
            </p>
          </div>
        ) : pendingPushDay?.kind === 'note' ? (
          <div className="space-y-2 text-xs">
            <p className="font-semibold text-emerald-300">{pendingPushDay.day.nutrition.icuNoteTitle}</p>
            <pre className="p-3 rounded-lg bg-gray-950 border border-gray-800 text-[11px] text-gray-300 whitespace-pre-wrap">
              {pendingPushDay.day.nutrition.icuNoteBody}
            </pre>
            <p className="text-gray-400">
              仅写入 <code>category: NOTE</code>，并在写后自动校验当日 <code>WORKOUT</code> 零修改。
            </p>
          </div>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}
