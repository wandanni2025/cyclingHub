import { useState } from 'react';
import { apiClient } from '../services/apiClient';
import { analytics } from '../services/analytics';
import { syncToIntervals } from '../services/intervalsSync';
import { useI18n, WEEKDAY_SHORT_I18N, localizeWorkoutName } from '../i18n';
import type {
  AthleteProfile,
  CoachMemoryProfile,
  TodayCoachRecommendation,
  Workout,
} from '../types';
import { formatDuration } from '../types';
import { WorkoutBarChart } from './WorkoutBarChart';

interface TodayCoachCardProps {
  profile: AthleteProfile;
  coachMemory?: CoachMemoryProfile;
  icuConnected: boolean;
  onOpenPro?: (trigger?: string) => void;
  onSelectWorkout?: (w: Workout, defaultDate?: string) => void;
  onMemoryUpdated?: (mem: CoachMemoryProfile) => void;
  onGoConnect?: () => void;
  onGoCalendar?: () => void;
  onCalendarChanged?: () => void;
}

const QUICK_STATUS_CHIPS: ReadonlyArray<{ id: string; zh: string; en: string }> = [
  { id: '睡不好 / HRV 低', zh: '睡不好 / HRV 低', en: 'Poor sleep / Low HRV' },
  { id: '腿酸未恢复', zh: '腿酸未恢复', en: 'Heavy / sore legs' },
  { id: '生理期 / 状态差', zh: '生理期 / 状态差', en: 'Low energy / Cycle' },
  { id: '今天只有 60 分钟', zh: '今天只有 60 分钟', en: 'Only 60m today' },
  { id: '想去户外爬坡 / 团练', zh: '想去户外爬坡 / 团练', en: 'Outdoor climb / Group ride' },
  { id: '状态在线想加点刺激', zh: '状态在线想加点刺激', en: 'Feeling sharp — push harder' },
  { id: '可拆一天两骑', zh: '可拆一天两骑', en: 'Can split into two-a-day' },
];

const WEEKDAY_NUMS = [1, 2, 3, 4, 5, 6, 7] as const;

const READINESS_FALLBACK_EN: Record<TodayCoachRecommendation['readinessLevel'], string> = {
  go: 'Ready to Push',
  adjust: 'Adjust Load',
  recover: 'Recover Today',
  outdoor_flex: 'Outdoor Flex',
};

const CJK_RE = /[\u4e00-\u9fa5]/;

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
  onOpenPro,
  onSelectWorkout,
  onMemoryUpdated,
  onGoCalendar,
  onCalendarChanged,
}: TodayCoachCardProps) {
  const { locale, isEn, pick } = useI18n();
  const isPro = profile.membership === 'pro' || profile.membership === 'pro_race';
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [availableMin, setAvailableMin] = useState<string>('');
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rec, setRec] = useState<TodayCoachRecommendation | null>(null);

  // Schedule to native calendar state
  const [schedulingId, setSchedulingId] = useState<string | null>(null);
  const [scheduledNotice, setScheduledNotice] = useState<Record<string, string>>({});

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
    if (!isPro) {
      analytics.track('today_coach_pro_gate');
      onOpenPro?.('today_coach');
      return;
    }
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
      setError(
        err?.message || pick('今日私教分析失败，请稍后重试', 'Failed to generate today’s adjustment. Please try again.')
      );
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
      if (icuConnected) {
        try {
          await syncToIntervals(w, profile.ftp, todayYmd, true);
          setScheduledNotice((prev) => ({
            ...prev,
            [w.id]: pick('已排入并同步 ICU ✓', 'Added & synced to ICU ✓'),
          }));
        } catch {
          setScheduledNotice((prev) => ({
            ...prev,
            [w.id]: pick('已排入日历（ICU 同步失败）', 'Added (ICU sync failed)'),
          }));
        }
      } else {
        setScheduledNotice((prev) => ({
          ...prev,
          [w.id]: isEn ? `Added to ${todayYmd.slice(5)} ✓` : `已排入 ${todayYmd.slice(5)} 日历 ✓`,
        }));
      }
      onCalendarChanged?.();
    } catch (err: any) {
      setError(err?.message || pick('排入今日日历失败', 'Failed to schedule workout for today.'));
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
      setMemToast(
        pick(
          '已记住你的训练习惯，后续今日调课与 AI 备赛都会自动遵循',
          'Preferences saved. Daily adjustments and AI Coach plans will follow them automatically.'
        )
      );
      setTimeout(() => setMemToast(null), 3500);
    } catch (err: any) {
      setError(err?.message || pick('保存偏好失败', 'Failed to save preferences.'));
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

  return (
    <section className="bg-white rounded-[20px] p-6 sm:p-7 space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-base font-semibold text-[#18181B] tracking-tight">
            {pick('今日私教调课', 'Today’s Coach Check-In')}
          </h2>
          {!isPro && (
            <span className="px-1.5 py-0.5 rounded-md bg-[#FFF4F0] text-[#D94E1F] text-[10px] font-semibold">
              PRO
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={() => {
            setMemDraft({ ...DEFAULT_MEM, ...(coachMemory || {}) });
            setShowMemory((v) => !v);
          }}
          className="text-xs text-[#71717A] hover:text-[#18181B] transition-colors shrink-0"
        >
          {showMemory ? pick('收起偏好', 'Hide prefs') : pick('训练偏好', 'Preferences')}
        </button>
      </div>

      {/* Collapsible Coach Memory Drawer */}
      {showMemory && (
        <div className="p-4 rounded-2xl bg-[#F7F7F5] space-y-3.5 text-xs">
          {memToast && <div className="text-[#15803D] font-medium">{memToast}</div>}

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <label className="space-y-1.5">
              <span className="block text-[11px] text-[#71717A]">
                {pick('工作与周末作息', 'Weekly Schedule')}
              </span>
              <select
                value={memDraft.workSchedule}
                onChange={(e) =>
                  setMemDraft((p) => ({
                    ...p,
                    workSchedule: e.target.value as CoachMemoryProfile['workSchedule'],
                  }))
                }
                className="w-full pl-3 pr-8.5 py-2 rounded-lg bg-white text-[#18181B]"
              >
                <option value="standard">{pick('标准双休', 'Standard weekends')}</option>
                <option value="big_small_week">
                  {pick('大小周（周末骑行日不固定）', 'Alternating weekends (variable Sat/Sun)')}
                </option>
                <option value="flexible">{pick('弹性排班 / 自由安排', 'Flexible / shift work')}</option>
              </select>
            </label>

            <label className="space-y-1.5">
              <span className="block text-[11px] text-[#71717A]">
                {pick('户外 vs 室内风格', 'Outdoor vs Indoor Style')}
              </span>
              <select
                value={memDraft.outdoorStyle}
                onChange={(e) =>
                  setMemDraft((p) => ({
                    ...p,
                    outdoorStyle: e.target.value as CoachMemoryProfile['outdoorStyle'],
                  }))
                }
                className="w-full pl-3 pr-8.5 py-2 rounded-lg bg-white text-[#18181B]"
              >
                <option value="feel_outdoor_structured_indoor">
                  {pick('户外按体感，强度课放室内台子', 'Ride outdoor by feel, key intervals indoors')}
                </option>
                <option value="structured_everywhere">
                  {pick('室内外均按结构化功率执行', 'Structured power targets everywhere')}
                </option>
                <option value="mostly_indoor">
                  {pick('以室内骑行台训练为主', 'Mostly indoor trainer')}
                </option>
              </select>
            </label>

            <label className="space-y-1.5">
              <span className="block text-[11px] text-[#71717A]">
                {pick('赛前减量偏好', 'Taper Preference')}
              </span>
              <select
                value={memDraft.taperPreference}
                onChange={(e) =>
                  setMemDraft((p) => ({
                    ...p,
                    taperPreference: e.target.value as CoachMemoryProfile['taperPreference'],
                  }))
                }
                className="w-full pl-3 pr-8.5 py-2 rounded-lg bg-white text-[#18181B]"
              >
                <option value="keep_sharpness">
                  {pick('保留适度短刺激，避免过度减量腿软', 'Keep sharp openers (avoid flat legs)')}
                </option>
                <option value="standard_taper">
                  {pick('标准充分减量，追求赛前满血', 'Full standard taper for peak freshness')}
                </option>
              </select>
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-4 pt-1">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-[11px] text-[#71717A]">{pick('常规力量日：', 'Strength days:')}</span>
              {WEEKDAY_NUMS.map((num) => (
                <button
                  key={num}
                  type="button"
                  onClick={() => toggleStrengthDay(num)}
                  className={`px-2 py-1 rounded-md text-[11px] ${
                    memDraft.strengthDays.includes(num) ? 'chip-selected' : 'chip-selectable'
                  }`}
                >
                  {WEEKDAY_SHORT_I18N[locale][num]}
                </button>
              ))}
            </div>

            <label className="inline-flex items-center gap-1.5 text-[11px] text-[#71717A]">
              <span>{pick('强度间隔', 'Min hard-day gap')}</span>
              <select
                value={memDraft.minHardIntervalHours}
                onChange={(e) =>
                  setMemDraft((p) => ({ ...p, minHardIntervalHours: Number(e.target.value) }))
                }
                className="pl-2.5 pr-7.5 py-1 rounded-md bg-white text-[#18181B] num-tabular"
              >
                <option value={24}>24h</option>
                <option value={48}>{pick('48h（推荐）', '48h (recommended)')}</option>
                <option value={72}>72h</option>
              </select>
            </label>

            <label className="inline-flex items-center gap-1.5 text-[11px] text-[#71717A] cursor-pointer">
              <input
                type="checkbox"
                checked={memDraft.allowTwoRidesPerDay}
                onChange={(e) =>
                  setMemDraft((p) => ({ ...p, allowTwoRidesPerDay: e.target.checked }))
                }
                className="w-3.5 h-3.5 rounded accent-[#D94E1F]"
              />
              <span>{pick('支持一天两骑拆时长', 'Allow two-a-day splits')}</span>
            </label>

            <label className="inline-flex items-center gap-1.5 text-[11px] text-[#71717A] cursor-pointer">
              <input
                type="checkbox"
                checked={memDraft.cycleSensitive}
                onChange={(e) =>
                  setMemDraft((p) => ({ ...p, cycleSensitive: e.target.checked }))
                }
                className="w-3.5 h-3.5 rounded accent-[#D94E1F]"
              />
              <span>{pick('关注生理期 / 黄体期体感', 'Factor in menstrual / luteal phase')}</span>
            </label>
          </div>

          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="text"
              value={memDraft.customNotes}
              onChange={(e) => setMemDraft((p) => ({ ...p, customNotes: e.target.value }))}
              placeholder={pick(
                '补充你的专属习惯（如：热身保留 15m、通常晚上训练）',
                'Personal notes (e.g. 15m warmup, evening sessions)'
              )}
              className="flex-1 px-3 py-2 rounded-lg bg-white text-[#18181B] focus:outline-none focus:ring-1 focus:ring-[#18181B]/25"
            />
            <button
              type="button"
              disabled={savingMem}
              onClick={handleSaveMemory}
              className="btn-primary px-4 py-2 rounded-lg font-medium shrink-0 disabled:opacity-50"
            >
              {savingMem ? pick('保存中…', 'Saving…') : pick('保存', 'Save')}
            </button>
          </div>
        </div>
      )}

      {/* Quick Status Chips */}
      <div className="flex items-center gap-2 overflow-x-auto no-scrollbar">
        {QUICK_STATUS_CHIPS.map((chip) => {
          const active = selectedTags.includes(chip.id);
          return (
            <button
              key={chip.id}
              type="button"
              onClick={() => toggleTag(chip.id)}
              className={`px-3 py-1.5 rounded-lg text-xs shrink-0 ${
                active ? 'chip-selected' : 'chip-selectable'
              }`}
            >
              {isEn ? chip.en : chip.zh}
            </button>
          );
        })}
      </div>

      {/* Single-Row Flat Input Bar */}
      <form onSubmit={handleAsk} className="flex items-center gap-2 text-xs">
        <input
          type="text"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder={pick('今日体感或时间安排（选填）…', 'How are your legs or schedule today? (optional)…')}
          className="field min-w-0 flex-1 h-9 px-3.5 rounded-[10px]"
        />
        <div className="relative shrink-0">
          <input
            type="number"
            min={25}
            max={240}
            value={availableMin}
            onChange={(e) => setAvailableMin(e.target.value)}
            placeholder="60"
            aria-label={pick('可骑时长（分钟）', 'Available ride time (minutes)')}
            className="field w-16 h-9 px-2.5 pr-6 rounded-[10px] num-tabular"
          />
          <span className="absolute right-2 top-1/2 -translate-y-1/2 text-[11px] text-[#A1A1AA]">
            {pick('分', 'm')}
          </span>
        </div>
        <button
          type="submit"
          disabled={asking}
          className="btn-primary h-9 px-4 rounded-[10px] font-medium disabled:opacity-50 shrink-0"
        >
          {asking ? pick('生成中…', 'Thinking…') : isPro ? pick('调课', 'Adjust') : pick('Pro 调课', 'Pro Adjust')}
        </button>
      </form>

      {error && (
        <div className="p-3 rounded-xl bg-[#FEF2F0] text-xs text-[#B42318]">
          {error}
        </div>
      )}

      {/* AI Today Recommendation Output */}
      {rec && (
        <div className="p-5 rounded-2xl bg-[#F7F7F5] space-y-4">
          <div className="flex items-start justify-between gap-3 flex-wrap">
            <div className="space-y-1">
              <div className="flex items-center gap-2 flex-wrap text-xs text-[#71717A]">
                <span className="font-semibold text-[#18181B]">
                  {isEn && CJK_RE.test(rec.readinessLabel)
                    ? READINESS_FALLBACK_EN[rec.readinessLevel] || rec.readinessLabel
                    : rec.readinessLabel}
                </span>
                <span>·</span>
                <span className="num-tabular">
                  {rec.date}
                  {rec.plannedTitle
                    ? isEn
                      ? ` · Planned: ${rec.plannedTitle}`
                      : ` · 原计划 ${rec.plannedTitle}`
                    : ''}
                </span>
              </div>
              <h3 className="text-base font-semibold text-[#18181B]">
                {rec.verdictTitle}
              </h3>
            </div>

            <div className="text-xs text-[#71717A] num-tabular shrink-0">
              {pick('难度 ', 'Difficulty ')}
              <strong className="text-[#18181B]">{rec.difficultyScore} / 10</strong>
            </div>
          </div>

          <div className="space-y-2 text-[13px] text-[#52525B] leading-relaxed">
            <p>{rec.coachRationale}</p>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-[#71717A]">
              <span>
                {pick('预期腿感：', 'Expected leg feel: ')}
                {rec.expectedLegFeel}
              </span>
              {rec.outdoorTip && (
                <span>
                  {pick('户外提示：', 'Outdoor tip: ')}
                  {rec.outdoorTip}
                </span>
              )}
            </div>
          </div>

          {rec.recommendedWorkouts.length > 0 && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
              {rec.recommendedWorkouts.map((w) => (
                <div
                  key={w.id}
                  className="bg-white rounded-2xl p-4 flex flex-col justify-between gap-3"
                >
                  <div className="space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="font-semibold text-[13px] text-[#18181B] leading-snug">
                        {localizeWorkoutName(w.name, locale)}
                      </div>
                      <span className="text-[11px] text-[#71717A] num-tabular shrink-0">
                        {formatDuration(w.duration_seconds, locale)} · {Math.round(w.normalized_power_pct * 100)}%
                      </span>
                    </div>
                    <WorkoutBarChart workout={w} compact height={64} ftp={profile.ftp} />
                  </div>

                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      disabled={schedulingId === w.id}
                      onClick={() => handleScheduleToday(w)}
                      className="btn-primary flex-1 py-2 px-3 rounded-[9px] text-xs font-medium disabled:opacity-50"
                    >
                      {schedulingId === w.id
                        ? pick('排入中…', 'Scheduling…')
                        : scheduledNotice[w.id] || pick('排入今日日历', 'Add to Today')}
                    </button>
                    {scheduledNotice[w.id] && onGoCalendar ? (
                      <button
                        type="button"
                        onClick={onGoCalendar}
                        className="btn-surface px-3 py-2 rounded-[9px] text-xs font-medium"
                      >
                        {pick('看日历 →', 'Calendar →')}
                      </button>
                    ) : onSelectWorkout ? (
                      <button
                        type="button"
                        onClick={() => onSelectWorkout(w)}
                        className="btn-surface px-3 py-2 rounded-[9px] text-xs font-medium"
                      >
                        {pick('查看 / 导出', 'View / Export')}
                      </button>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
