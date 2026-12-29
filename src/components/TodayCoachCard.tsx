import { useState } from 'react';
import { apiClient } from '../services/apiClient';
import { analytics } from '../services/analytics';
import type {
  AthleteProfile,
  CoachMemoryProfile,
  TodayCoachRecommendation,
  Workout,
} from '../types';
import { formatDuration } from '../types';
import { WorkoutBarChart } from './WorkoutBarChart';
import { SyncToDeviceSheet } from './SyncToDeviceSheet';

interface TodayCoachCardProps {
  profile: AthleteProfile;
  coachMemory?: CoachMemoryProfile;
  icuConnected: boolean;
  onSelectWorkout?: (w: Workout) => void;
  onMemoryUpdated?: (mem: CoachMemoryProfile) => void;
  onGoConnect?: () => void;
  onGoCalendar?: () => void;
  onCalendarChanged?: () => void;
}

const QUICK_STATUS_CHIPS = [
  '睡不好 / HRV 低',
  '腿酸未恢复',
  '生理期 / 状态差',
  '今天只有 60 分钟',
  '想去户外爬坡 / 团练',
  '状态在线想加点刺激',
  '可拆一天两骑',
] as const;

const WEEKDAYS = [
  [1, '周一'],
  [2, '周二'],
  [3, '周三'],
  [4, '周四'],
  [5, '周五'],
  [6, '周六'],
  [7, '周日'],
] as const;

const DEFAULT_MEM: CoachMemoryProfile = {
  workSchedule: 'standard',
  outdoorStyle: 'feel_outdoor_structured_indoor',
  taperPreference: 'keep_sharpness',
  minHardIntervalHours: 48,
  strengthDays: [],
  allowTwoRidesPerDay: false,
  cycleSensitive: false,
  customNotes: '',
};

export function TodayCoachCard({
  profile,
  coachMemory,
  icuConnected,
  onSelectWorkout,
  onMemoryUpdated,
  onGoConnect,
  onGoCalendar,
  onCalendarChanged,
}: TodayCoachCardProps) {
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [availableMin, setAvailableMin] = useState<string>('');
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rec, setRec] = useState<TodayCoachRecommendation | null>(null);

  // Schedule to native calendar & SyncToDeviceSheet state
  const [schedulingId, setSchedulingId] = useState<string | null>(null);
  const [scheduledNotice, setScheduledNotice] = useState<Record<string, string>>({});
  const [syncWorkout, setSyncWorkout] = useState<{ workout: Workout; tab: 'export' | 'cheat' } | null>(null);

  // Persistent Coach Memory drawer
  const [showMemory, setShowMemory] = useState(false);
  const [memDraft, setMemDraft] = useState<CoachMemoryProfile>({
    ...DEFAULT_MEM,
    ...(coachMemory || {}),
  });
  const [savingMem, setSavingMem] = useState(false);
  const [memToast, setMemToast] = useState<string | null>(null);

  const toggleTag = (tag: string) => {
    setSelectedTags((prev) => (prev.includes(tag) ? prev.filter((x) => x !== tag) : [...prev, tag]));
  };

  const handleAsk = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setAsking(true);
    setError(null);
    try {
      const parsedMin = parseInt(availableMin, 10);
      const cleanNote = note.trim();
      analytics.track('today_coach_ask', {
        tagCount: selectedTags.length,
        tags: selectedTags,
        hasNote: Boolean(cleanNote),
        hasAvailableMin: Number.isFinite(parsedMin) && parsedMin >= 25,
      });
      const res = await apiClient.askTodayCoach({
        quickTags: selectedTags,
        note: cleanNote,
        availableMin: Number.isFinite(parsedMin) && parsedMin >= 25 ? parsedMin : null,
      });
      setRec(res.recommendation);
    } catch (err: any) {
      setError(err?.message || '今日私教分析失败，请稍后重试');
    } finally {
      setAsking(false);
    }
  };

  const handleScheduleToday = async (w: Workout) => {
    setSchedulingId(w.id);
    setError(null);
    try {
      const todayYmd = rec?.date || new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
      await apiClient.scheduleCalendarItem({
        date: todayYmd,
        source: 'today_coach',
        workout: w,
        workoutId: w.id,
        title: w.name,
        notes: rec?.verdictTitle,
      });
      analytics.track('calendar_schedule_workout', { workoutId: w.id, date: todayYmd, surface: 'today_coach' });
      setScheduledNotice((prev) => ({ ...prev, [w.id]: `已排入 ${todayYmd.slice(5)} 日历 ✓` }));
      onCalendarChanged?.();
    } catch (err: any) {
      setError(err?.message || '排入今日日历失败');
    } finally {
      setSchedulingId(null);
    }
  };

  const handleSaveMemory = async () => {
    setSavingMem(true);
    setMemToast(null);
    try {
      const res = await apiClient.updateCoachMemory(memDraft);
      analytics.track('coach_memory_save', {
        workSchedule: res.coachMemory.workSchedule,
        outdoorStyle: res.coachMemory.outdoorStyle,
        taperPreference: res.coachMemory.taperPreference,
        minHardIntervalHours: res.coachMemory.minHardIntervalHours,
        strengthDayCount: res.coachMemory.strengthDays.length,
        allowTwoRidesPerDay: res.coachMemory.allowTwoRidesPerDay,
        cycleSensitive: res.coachMemory.cycleSensitive,
      });
      setMemDraft(res.coachMemory);
      onMemoryUpdated?.(res.coachMemory);
      setMemToast('已记住你的训练习惯，后续今日调课与 AI 备赛都会自动遵循');
      setTimeout(() => setMemToast(null), 3500);
    } catch (err: any) {
      setError(err?.message || '保存偏好失败');
    } finally {
      setSavingMem(false);
    }
  };

  const toggleStrengthDay = (d: number) => {
    setMemDraft((prev) => ({
      ...prev,
      strengthDays: prev.strengthDays.includes(d)
        ? prev.strengthDays.filter((x) => x !== d)
        : [...prev.strengthDays, d].sort((a, b) => a - b),
    }));
  };

  const badgeTone = (level: TodayCoachRecommendation['readinessLevel']) => {
    if (level === 'recover') return 'bg-[#EFF6FF] text-[#1D4ED8] border-[#BFDBFE]';
    if (level === 'go') return 'bg-[#ECFDF3] text-[#067647] border-[#ABEFC6]';
    if (level === 'outdoor_flex') return 'bg-[#FFF7ED] text-[#C2410C] border-[#FED7AA]';
    return 'bg-[#FAF9F6] text-[#111214] border-[#D0CEC7]';
  };

  return (
    <section className="bg-white border border-[#E5E4DF] rounded-2xl p-4 sm:p-5 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-editorial text-base sm:text-lg font-semibold text-[#111214]">
          今日私教调课
        </h2>

        <button
          type="button"
          onClick={() => {
            setMemDraft({ ...DEFAULT_MEM, ...(coachMemory || {}) });
            setShowMemory((v) => !v);
          }}
          className={`px-2.5 py-1 rounded-lg border text-[11px] font-medium transition-colors shrink-0 ${
            showMemory
              ? 'bg-[#111214] border-[#111214] text-white'
              : 'bg-[#FAF9F6] hover:bg-[#F1F0EB] border-[#E5E4DF] text-[#5E626B]'
          }`}
        >
          {showMemory ? '收起偏好' : '训练偏好'}
        </button>
      </div>

      {/* Collapsible Coach Memory Drawer */}
      {showMemory && (
        <div className="p-3.5 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] space-y-3 text-xs">
          {memToast && <div className="text-[#067647] font-medium">{memToast}</div>}

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <label className="space-y-1">
              <span className="block text-[11px] text-[#5E626B]">工作与周末作息</span>
              <select
                value={memDraft.workSchedule}
                onChange={(e) =>
                  setMemDraft((p) => ({
                    ...p,
                    workSchedule: e.target.value as CoachMemoryProfile['workSchedule'],
                  }))
                }
                className="w-full px-3 py-2 rounded-lg bg-white border border-[#E5E4DF] text-[#111214]"
              >
                <option value="standard">标准双休</option>
                <option value="big_small_week">大小周（周末骑行日不固定）</option>
                <option value="flexible">弹性排班 / 自由安排</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="block text-[11px] text-[#5E626B]">户外 vs 室内风格</span>
              <select
                value={memDraft.outdoorStyle}
                onChange={(e) =>
                  setMemDraft((p) => ({
                    ...p,
                    outdoorStyle: e.target.value as CoachMemoryProfile['outdoorStyle'],
                  }))
                }
                className="w-full px-3 py-2 rounded-lg bg-white border border-[#E5E4DF] text-[#111214]"
              >
                <option value="feel_outdoor_structured_indoor">户外按体感，强度课放室内台子</option>
                <option value="structured_everywhere">室内外均按结构化功率执行</option>
                <option value="mostly_indoor">以室内骑行台训练为主</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="block text-[11px] text-[#5E626B]">赛前减量偏好</span>
              <select
                value={memDraft.taperPreference}
                onChange={(e) =>
                  setMemDraft((p) => ({
                    ...p,
                    taperPreference: e.target.value as CoachMemoryProfile['taperPreference'],
                  }))
                }
                className="w-full px-3 py-2 rounded-lg bg-white border border-[#E5E4DF] text-[#111214]"
              >
                <option value="keep_sharpness">保留适度短刺激，避免过度减量腿软</option>
                <option value="standard_taper">标准充分减量，追求赛前满血</option>
              </select>
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-4 pt-1">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-[11px] text-[#5E626B]">常规力量日：</span>
              {WEEKDAYS.map(([num, label]) => (
                <button
                  key={num}
                  type="button"
                  onClick={() => toggleStrengthDay(num)}
                  className={`px-2 py-1 rounded-md border text-[11px] ${
                    memDraft.strengthDays.includes(num)
                      ? 'bg-[#111214] border-[#111214] text-white'
                      : 'bg-white border-[#E5E4DF] text-[#5E626B]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <label className="inline-flex items-center gap-1.5 text-[11px] text-[#5E626B]">
              <span>强度间隔</span>
              <select
                value={memDraft.minHardIntervalHours}
                onChange={(e) =>
                  setMemDraft((p) => ({ ...p, minHardIntervalHours: Number(e.target.value) }))
                }
                className="px-2 py-1 rounded-md bg-white border border-[#E5E4DF] text-[#111214] num-tabular"
              >
                <option value={24}>24h</option>
                <option value={48}>48h（推荐）</option>
                <option value={72}>72h</option>
              </select>
            </label>

            <label className="inline-flex items-center gap-1.5 text-[11px] text-[#5E626B] cursor-pointer">
              <input
                type="checkbox"
                checked={memDraft.allowTwoRidesPerDay}
                onChange={(e) =>
                  setMemDraft((p) => ({ ...p, allowTwoRidesPerDay: e.target.checked }))
                }
                className="accent-[#111214]"
              />
              <span>支持一天两骑拆时长</span>
            </label>

            <label className="inline-flex items-center gap-1.5 text-[11px] text-[#5E626B] cursor-pointer">
              <input
                type="checkbox"
                checked={memDraft.cycleSensitive}
                onChange={(e) =>
                  setMemDraft((p) => ({ ...p, cycleSensitive: e.target.checked }))
                }
                className="accent-[#111214]"
              />
              <span>关注生理期 / 黄体期体感</span>
            </label>
          </div>

          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="text"
              value={memDraft.customNotes}
              onChange={(e) => setMemDraft((p) => ({ ...p, customNotes: e.target.value }))}
              placeholder="补充你的专属习惯（如：热身保留 15m ramp、通常晚上训练、周末看天气选室内或爬坡）"
              className="flex-1 px-3 py-2 rounded-lg bg-white border border-[#E5E4DF] text-[#111214] focus:outline-none focus:border-[#111214]"
            />
            <button
              type="button"
              disabled={savingMem}
              onClick={handleSaveMemory}
              className="px-4 py-2 rounded-lg bg-[#111214] hover:bg-[#2A2C30] text-white font-medium shrink-0 disabled:opacity-50"
            >
              {savingMem ? '保存中…' : '保存记忆'}
            </button>
          </div>
        </div>
      )}

      {/* Quick Status Chips (Single horizontal swipe row on mobile) */}
      <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar -mx-1 px-1">
        {QUICK_STATUS_CHIPS.map((chip) => {
          const active = selectedTags.includes(chip);
          return (
            <button
              key={chip}
              type="button"
              onClick={() => toggleTag(chip)}
              className={`px-2.5 py-1 rounded-full text-[11px] border transition-colors shrink-0 ${
                active
                  ? 'bg-[#111214] border-[#111214] text-white font-medium'
                  : 'bg-[#FAF9F6] hover:bg-[#F1F0EB] border-[#E5E4DF] text-[#5E626B]'
              }`}
            >
              {chip}
            </button>
          );
        })}
      </div>

      {/* Single-Row Input Bar */}
      <form onSubmit={handleAsk} className="flex items-center gap-1.5 sm:gap-2 text-xs">
        <input
          type="text"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="今日体感或时间安排（选填）…"
          className="min-w-0 flex-1 px-3 py-2 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-[#111214] placeholder-[#8C9099] focus:outline-none focus:bg-white focus:border-[#111214]"
        />
        <div className="relative shrink-0">
          <input
            type="number"
            min={25}
            max={240}
            value={availableMin}
            onChange={(e) => setAvailableMin(e.target.value)}
            placeholder="60"
            aria-label="可骑时长（分钟）"
            className="w-14 sm:w-16 px-2 py-2 pr-5 rounded-xl bg-[#FAF9F6] border border-[#E5E4DF] text-[#111214] num-tabular focus:outline-none focus:bg-white focus:border-[#111214]"
          />
          <span className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[10px] text-[#8C9099]">分</span>
        </div>
        <button
          type="submit"
          disabled={asking}
          className="px-3.5 py-2 rounded-xl bg-[#D94E1F] hover:bg-[#BF4117] text-white font-medium transition-colors disabled:opacity-50 shrink-0"
        >
          {asking ? '生成中…' : '调课'}
        </button>
      </form>

      {error && (
        <div className="p-3 rounded-xl bg-[#FEF2F0] border border-[#F5C2B3] text-xs text-[#B42318]">
          {error}
        </div>
      )}

      {/* AI Today Recommendation Output */}
      {rec && (
        <div className="p-4 rounded-2xl bg-[#FAF9F6] border border-[#E5E4DF] space-y-4">
          <div className="flex items-start justify-between gap-3 flex-wrap">
            <div className="space-y-1">
              <div className="flex items-center gap-2 flex-wrap">
                <span
                  className={`px-2 py-0.5 rounded-md border text-[11px] font-semibold ${badgeTone(
                    rec.readinessLevel
                  )}`}
                >
                  {rec.readinessLabel}
                </span>
                <span className="text-[11px] text-[#8C9099] num-tabular">
                  {rec.date}
                  {rec.plannedTitle ? ` · 原计划：${rec.plannedTitle}` : ''}
                </span>
              </div>
              <h3 className="font-editorial text-base sm:text-lg font-bold text-[#111214]">
                {rec.verdictTitle}
              </h3>
            </div>

            <div className="flex items-center gap-2 shrink-0 text-[11px]">
              <div className="px-2.5 py-1.5 rounded-xl bg-white border border-[#E5E4DF] num-tabular">
                <span className="text-[#8C9099]">课程难度 </span>
                <span className="font-bold text-[#111214]">{rec.difficultyScore} / 10</span>
              </div>
            </div>
          </div>

          <div className="space-y-2 text-xs text-[#3C3F46] leading-relaxed">
            <p>{rec.coachRationale}</p>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[#5E626B]">
              <span>
                <strong className="text-[#111214]">预期腿感：</strong>
                {rec.expectedLegFeel}
              </span>
              {rec.outdoorTip && (
                <span>
                  <strong className="text-[#D94E1F]">户外执行提示：</strong>
                  {rec.outdoorTip}
                </span>
              )}
            </div>
          </div>

          {rec.recommendedWorkouts.length > 0 && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
              {rec.recommendedWorkouts.map((w) => (
                <div
                  key={w.id}
                  className="bg-white border border-[#E5E4DF] rounded-xl p-3.5 flex flex-col justify-between gap-2.5"
                >
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="font-semibold text-xs text-[#111214] leading-snug">{w.name}</div>
                      <span className="text-[11px] text-[#5E626B] num-tabular shrink-0">
                        {formatDuration(w.duration_seconds)} · {Math.round(w.normalized_power_pct * 100)}%
                      </span>
                    </div>
                    <WorkoutBarChart workout={w} compact ftp={profile.ftp} />
                  </div>

                  <div className="flex items-center gap-1.5 pt-1 flex-wrap">
                    <button
                      type="button"
                      disabled={schedulingId === w.id}
                      onClick={() => handleScheduleToday(w)}
                      className="flex-1 py-1.5 px-2.5 rounded-lg bg-[#D94E1F] hover:bg-[#BF4117] text-white text-[11px] font-medium disabled:opacity-50"
                    >
                      {schedulingId === w.id
                        ? '排入中…'
                        : scheduledNotice[w.id] || '排入今日日历'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setSyncWorkout({ workout: w, tab: 'export' })}
                      className="px-2.5 py-1.5 rounded-lg bg-[#111214] hover:bg-[#2A2C30] text-white text-[11px] font-medium"
                    >
                      同步码表
                    </button>
                    {scheduledNotice[w.id] && onGoCalendar ? (
                      <button
                        type="button"
                        onClick={onGoCalendar}
                        className="px-2.5 py-1.5 rounded-lg bg-[#FAF9F6] hover:bg-[#F1F0EB] border border-[#E5E4DF] text-[11px] text-[#D94E1F] font-medium"
                      >
                        看日历 →
                      </button>
                    ) : onSelectWorkout ? (
                      <button
                        type="button"
                        onClick={() => onSelectWorkout(w)}
                        className="px-2.5 py-1.5 rounded-lg bg-[#FAF9F6] hover:bg-[#F1F0EB] border border-[#E5E4DF] text-[11px] text-[#111214]"
                      >
                        详情
                      </button>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <SyncToDeviceSheet
        open={syncWorkout !== null}
        workout={syncWorkout?.workout || null}
        ftp={profile.ftp}
        defaultDate={rec?.date}
        initialTab={syncWorkout?.tab || 'export'}
        icuConnected={icuConnected}
        onClose={() => setSyncWorkout(null)}
        onGoConnect={onGoConnect}
      />
    </section>
  );
}
