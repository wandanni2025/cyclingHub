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
  { type: 'climb', label: '国内爬坡赛', name: '经典长爬坡赛', distanceKm: 42, elevationM: 1350 },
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
        text: `已生成 ${res.plan.totalWeeks} 周周期化备赛计划（教练模型：${res.plan.aiModelUsed || '规则引擎'}）`,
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
      setToast({ type: 'ok', text: '已应用动态调课：周中质量课已替换为轻松有氧恢复（不叠加疲劳）' });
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
          text: `已推送原生 %FTP 课表至 ICU (${pendingPushDay.day.date}) · ${res.verification?.allStepsUsePctFtp ? '%FTP 回读通过' : '已提交'}`,
        });
      } else if (pendingPushDay.kind === 'note') {
        const res = await apiClient.syncNoteToIcu(pendingPushDay.day.nutrition, true);
        setToast({
          type: 'ok',
          text: `已写入独立营养 NOTE (${pendingPushDay.day.date}) · ${res.workoutsUnchanged ? '当日 WORKOUT 零修改' : '请核对日历'}`,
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
      {/* Race Setup Card */}
      <section className="bg-white border border-[#E5E4DF] rounded-2xl p-6 space-y-5">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div>
            <h1 className="font-editorial text-2xl font-bold text-[#111214]">AI 周期化比赛计划</h1>
            <p className="text-xs text-[#8C9099] mt-1">
              Capacity → Specificity → Simulation → Taper · 联动 1,396 课表库、动态调课与每日 kJ 营养
            </p>
          </div>
          {!isPro && (
            <button
              type="button"
              onClick={onOpenPro}
              className="px-3.5 py-1.5 rounded-lg bg-[#FAF9F6] hover:bg-[#F1F0EB] border border-[#E5E4DF] text-xs text-[#111214] font-medium"
            >
              免费试算第 1 周 · <span className="text-[#D94E1F]">Pro 解锁全周期</span>
            </button>
          )}
        </div>

        {/* Quiet Preset Chips */}
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-xs text-[#8C9099]">赛事模板</span>
          {RACE_PRESETS.map((p) => (
            <button
              key={p.type}
              type="button"
              onClick={() => applyPreset(p)}
              className={`px-3 py-1 rounded-full text-xs border transition-colors ${
                raceType === p.type
                  ? 'bg-[#111214] border-[#111214] text-white font-medium'
                  : 'bg-white border-[#E5E4DF] text-[#5E626B] hover:border-[#BDBAB0]'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>

        {/* Form Row */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 text-xs">
          <div className="lg:col-span-2">
            <label className="block text-[#8C9099] mb-1">目标赛事 / 路线</label>
            <input
              type="text"
              value={raceName}
              onChange={(e) => setRaceName(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-[#111214] focus:outline-none focus:border-[#111214]"
            />
          </div>
          <div>
            <label className="block text-[#8C9099] mb-1">比赛日期</label>
            <input
              type="date"
              value={raceDate}
              onChange={(e) => setRaceDate(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-[#111214] focus:outline-none focus:border-[#111214] num-tabular"
            />
          </div>
          <div>
            <label className="block text-[#8C9099] mb-1">距离 (km) / 爬升 (m)</label>
            <div className="flex gap-1.5">
              <input
                type="number"
                value={distanceKm}
                onChange={(e) => setDistanceKm(Number(e.target.value))}
                className="w-1/2 px-2.5 py-2 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-[#111214] num-tabular focus:outline-none focus:border-[#111214]"
              />
              <input
                type="number"
                value={elevationM}
                onChange={(e) => setElevationM(Number(e.target.value))}
                className="w-1/2 px-2.5 py-2 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-[#111214] num-tabular focus:outline-none focus:border-[#111214]"
              />
            </div>
          </div>
          <div>
            <label className="block text-[#8C9099] mb-1">每周训练时长 (h)</label>
            <input
              type="number"
              min={3}
              max={25}
              step={0.5}
              value={weeklyHours}
              onChange={(e) => setWeeklyHours(Number(e.target.value))}
              className="w-full px-3 py-2 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-[#111214] num-tabular focus:outline-none focus:border-[#111214]"
            />
          </div>
        </div>

        {/* Availability + Strength + Generate Button */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pt-4 border-t border-[#F1F0EB] text-xs">
          <div className="flex items-center gap-4 flex-wrap">
            <div className="flex items-center gap-1 flex-wrap">
              <span className="text-[#8C9099] mr-1">骑行日</span>
              {WEEKDAY_LABELS.map(([num, label]) => (
                <button
                  key={num}
                  type="button"
                  onClick={() => toggleDay(availableDays, setAvailableDays, num)}
                  className={`px-2 py-1 rounded-md border transition-colors ${
                    availableDays.includes(num)
                      ? 'bg-[#111214] border-[#111214] text-white'
                      : 'bg-white border-[#E5E4DF] text-[#8C9099]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1 flex-wrap">
              <span className="text-[#8C9099] mr-1">力量日</span>
              {WEEKDAY_LABELS.map(([num, label]) => (
                <button
                  key={num}
                  type="button"
                  onClick={() => toggleDay(strengthDays, setStrengthDays, num)}
                  className={`px-2 py-1 rounded-md border transition-colors ${
                    strengthDays.includes(num)
                      ? 'bg-[#5E626B] border-[#5E626B] text-white'
                      : 'bg-white border-[#E5E4DF] text-[#8C9099]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <label className="inline-flex items-center gap-2 text-[#5E626B] cursor-pointer">
              <input
                type="checkbox"
                checked={weekendHardRide}
                onChange={(e) => setWeekendHardRide(e.target.checked)}
                className="accent-[#111214]"
              />
              周末硬团练替换周中质量课（不叠加）
            </label>
          </div>

          <button
            type="button"
            disabled={generating}
            onClick={handleGenerate}
            className="px-5 py-2.5 rounded-xl bg-[#D94E1F] hover:bg-[#BF4117] text-white font-medium text-xs transition-colors disabled:opacity-50 shrink-0"
          >
            {generating ? '正在编排周期 + 生成教练总评…' : '生成 AI 备赛计划'}
          </button>
        </div>

        {toast && (
          <div
            className={`p-3 rounded-xl text-xs border ${
              toast.type === 'ok'
                ? 'bg-[#FAF9F6] border-[#D0CEC7] text-[#111214]'
                : 'bg-[#FEF2F0] border-[#F5C2B3] text-[#B42318]'
            }`}
          >
            {toast.text}
          </div>
        )}
      </section>

      {/* Active Plan Display */}
      {activePlan && (
        <div className="space-y-5">
          {/* Dynamic Re-plan Notice */}
          {activePlan.dynamicAdjustmentAlert && (
            <div className="p-4 rounded-2xl bg-white border border-[#D94E1F]/40 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-xs font-semibold text-[#D94E1F]">
                  <span className="w-2 h-2 rounded-full bg-[#D94E1F]" />
                  动态调课建议（基于近期室外做功块）
                </div>
                <p className="text-xs text-[#5E626B] leading-relaxed">
                  {activePlan.dynamicAdjustmentAlert.suggestedAction}
                </p>
              </div>
              <button
                type="button"
                onClick={handleApplyReplacement}
                className="px-4 py-2 rounded-xl bg-[#111214] hover:bg-[#2A2C30] text-white text-xs font-medium shrink-0"
              >
                应用替换（不叠加）
              </button>
            </div>
          )}

          {/* Clean 4-Phase Horizontal Timeline */}
          <div className="bg-white border border-[#E5E4DF] rounded-2xl p-5 space-y-4">
            <div className="flex items-baseline justify-between flex-wrap gap-2">
              <h2 className="font-editorial text-xl font-bold text-[#111214]">
                {activePlan.input.raceName} · {activePlan.input.distanceKm} km / ↗{activePlan.input.elevationM} m
              </h2>
              <span className="text-xs text-[#8C9099] num-tabular">
                共 {activePlan.totalWeeks} 周 · 比赛日 {activePlan.input.raceDate}
              </span>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 pt-1">
              {activePlan.phases.map((p, idx) => (
                <div key={p.phase} className="space-y-1.5">
                  <div className="flex items-center gap-2">
                    <span
                      className={`w-2 h-2 rounded-full ${
                        idx === 0 ? 'bg-[#D94E1F]' : 'bg-[#D0CEC7]'
                      }`}
                    />
                    <div className="h-[1px] flex-1 bg-[#E5E4DF]" />
                  </div>
                  <div className="text-xs font-semibold text-[#111214]">
                    0{idx + 1} {p.label} <span className="text-[#8C9099] font-normal num-tabular">({p.weeks}周)</span>
                  </div>
                  <p className="text-[11px] text-[#5E626B] leading-snug">{p.focus}</p>
                </div>
              ))}
            </div>
          </div>

          {/* StepFun Editorial Coach Brief */}
          <div className="bg-white border border-[#E5E4DF] border-l-2 border-l-[#D94E1F] rounded-2xl p-5 space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[#111214]">AI 教练备赛策略</h3>
              <span className="text-[11px] text-[#8C9099]">
                StepFun · {activePlan.aiModelUsed || 'step-3.7-flash'}
              </span>
            </div>
            <p className="text-xs text-[#5E626B] leading-relaxed whitespace-pre-line">
              {activePlan.aiCoachBrief}
            </p>
          </div>

          {/* Week Tabs */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
            {weeks.map(([weekNum, wDays]) => {
              const phase = wDays[0]?.phase;
              const locked = !isPro && weekNum > 1;
              return (
                <button
                  key={weekNum}
                  type="button"
                  onClick={() => setSelectedWeek(weekNum)}
                  className={`px-3.5 py-1.5 rounded-full text-xs border shrink-0 transition-colors num-tabular ${
                    selectedWeek === weekNum
                      ? 'bg-[#111214] border-[#111214] text-white font-medium'
                      : 'bg-white border-[#E5E4DF] text-[#5E626B] hover:border-[#BDBAB0]'
                  }`}
                >
                  第 {weekNum} 周 · {phase} {locked ? '· PRO' : ''}
                </button>
              );
            })}
          </div>

          {/* Daily Cards with Colorful WorkoutBarChart */}
          {weekLocked ? (
            <div className="bg-white border border-[#E5E4DF] rounded-2xl p-10 text-center space-y-3">
              <h3 className="text-base font-bold text-[#111214]">
                升级 Pro 解锁第 {selectedWeek}–{activePlan.totalWeeks} 周完整计划
              </h3>
              <p className="text-xs text-[#5E626B] max-w-md mx-auto leading-relaxed">
                免费试算开放第 1 周完整结构化课表与营养计算；升级 Pro（单场 ¥9.9 / 年卡 ¥68）解锁全周期、动态调课与一键推送码表。
              </p>
              <button
                type="button"
                onClick={onOpenPro}
                className="px-5 py-2.5 rounded-xl bg-[#D94E1F] hover:bg-[#BF4117] text-white font-medium text-xs"
              >
                立即解锁全周期备赛计划
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {currentWeekDays.map((day) => (
                <div
                  key={day.date}
                  className="bg-white border border-[#E5E4DF] rounded-2xl p-5 flex flex-col justify-between space-y-3.5"
                >
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs text-[#8C9099] num-tabular">
                        {day.date} · {WEEKDAY_LABELS[day.weekday - 1]?.[1]}
                      </span>
                      <div className="flex items-center gap-2">
                        {day.workout && (
                          <span className="text-xs text-[#5E626B] num-tabular">
                            {formatDuration(day.workout.duration_seconds)} · NP {Math.round(day.workout.normalized_power_pct * 100)}%
                          </span>
                        )}
                        <span
                          className={`px-2 py-0.5 text-[10px] rounded-md border ${
                            day.dayType === 'quality' || day.dayType === 'long'
                              ? 'bg-[#D94E1F]/10 text-[#D94E1F] border-[#D94E1F]/25 font-medium'
                              : 'bg-[#FAF9F6] text-[#5E626B] border-[#E5E4DF]'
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
                    </div>

                    <h4 className="text-sm font-bold text-[#111214] tracking-tight">{day.title}</h4>
                    <p className="text-xs text-[#5E626B] leading-relaxed">{day.purpose}</p>

                    {/* Preserve colorful Z1-Z7 WorkoutBarChart */}
                    {day.workout && (
                      <div className="pt-1">
                        <WorkoutBarChart workout={day.workout} compact ftp={profile.ftp} />
                      </div>
                    )}

                    {/* Quiet Nutrition Line */}
                    <div className="p-3 rounded-xl bg-[#FAF9F6] border border-[#EFECE6] text-[11px] space-y-1">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <span className="font-semibold text-[#111214] num-tabular">{day.nutrition.icuNoteTitle}</span>
                        {day.nutrition.longRideRuleApplied && (
                          <span className="text-[10px] text-[#D94E1F] font-medium">≥3h 按实做功计算</span>
                        )}
                      </div>
                      <div className="text-[#5E626B] num-tabular">
                        碳水 {day.nutrition.carbLowG}–{day.nutrition.carbHighG}g ({day.nutrition.carbLowGPerKg}–{day.nutrition.carbHighGPerKg} g/kg) · 蛋白 {day.nutrition.proteinLowG}–{day.nutrition.proteinHighG}g · 脂肪 {day.nutrition.fatLowG}–{day.nutrition.fatHighG}g
                      </div>
                      {day.nutrition.fuellingSummary && (
                        <div className="text-[#8C9099] leading-relaxed">{day.nutrition.fuellingSummary}</div>
                      )}
                    </div>
                  </div>

                  {/* Action Footer */}
                  <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#F1F0EB] flex-wrap text-xs">
                    {day.workout && (
                      <button
                        type="button"
                        onClick={() => onEditWorkoutInCustomForm(day.workout!)}
                        className="px-3 py-1.5 rounded-lg bg-white hover:bg-[#FAF9F6] border border-[#E5E4DF] text-[#5E626B] hover:text-[#111214]"
                      >
                        微调课表
                      </button>
                    )}
                    {icuConnected ? (
                      <>
                        {day.workout && (
                          <button
                            type="button"
                            onClick={() => setPendingPushDay({ day, kind: 'workout' })}
                            className="px-3 py-1.5 rounded-lg bg-[#111214] hover:bg-[#2A2C30] text-white font-medium"
                          >
                            写入 ICU (%FTP)
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setPendingPushDay({ day, kind: 'note' })}
                          className="px-3 py-1.5 rounded-lg bg-white hover:bg-[#FAF9F6] border border-[#E5E4DF] text-[#111214]"
                        >
                          写入营养 NOTE
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={onGoConnect}
                        className="px-3 py-1.5 rounded-lg bg-[#111214] hover:bg-[#2A2C30] text-white font-medium"
                      >
                        连接 ICU 一键下发
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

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
            <p className="text-[#111214]">
              日期：<strong className="num-tabular">{pendingPushDay.day.date}</strong> · 课程：<strong>{pendingPushDay.day.title}</strong>
            </p>
            <p>
              使用原生 <code className="px-1 py-0.5 rounded bg-[#F1F0EB] text-[#111214]">workout_doc (%ftp)</code> 写入 Intervals.icu，自动下发至 Zwift / Garmin / COROS / Wahoo，并在写后聚焦回读校验。
            </p>
          </div>
        ) : pendingPushDay?.kind === 'note' ? (
          <div className="space-y-2 text-xs">
            <p className="font-semibold text-[#111214]">{pendingPushDay.day.nutrition.icuNoteTitle}</p>
            <pre className="p-3 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-[11px] text-[#5E626B] whitespace-pre-wrap font-sans">
              {pendingPushDay.day.nutrition.icuNoteBody}
            </pre>
            <p>仅写入独立 NOTE，绝不触碰当日 WORKOUT。</p>
          </div>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}
