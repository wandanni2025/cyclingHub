import { useEffect, useMemo, useRef, useState } from 'react';
import { apiClient } from '../services/apiClient';
import { analytics } from '../services/analytics';
import { syncToIntervals } from '../services/intervalsSync';
import { useI18n, WEEKDAY_SHORT_I18N, localizeWorkoutName } from '../i18n';
import {
  buildCoachOpeningHook,
  type CoachOpeningChip,
} from '../utils/coachOpeningHook';
import type {
  ActivityRecord,
  AthleteProfile,
  CoachChatMessage,
  CoachChatQuota,
  CoachMemoryProfile,
  DailyNutritionDashboard,
  ScheduledWorkoutItem,
  TrainingPlan,
  Workout,
} from '../types';
import { formatDuration } from '../types';
import { WorkoutBarChart } from './WorkoutBarChart';

interface TodayCoachCardProps {
  profile: AthleteProfile;
  activities: ActivityRecord[];
  scheduledWorkouts?: ScheduledWorkoutItem[];
  activePlan?: TrainingPlan | null;
  nutritionToday?: DailyNutritionDashboard | null;
  coachMemory?: CoachMemoryProfile;
  icuConnected: boolean;
  stravaConnected?: boolean;
  todayYmd: string;
  onOpenPro?: (trigger?: string) => void;
  onSelectWorkout?: (w: Workout, defaultDate?: string) => void;
  onMemoryUpdated?: (mem: CoachMemoryProfile) => void;
  onNutritionUpdated?: (dashboard: DailyNutritionDashboard) => void;
  onGoConnect?: () => void;
  onGoCalendar?: () => void;
  onGoNutrition?: () => void;
  onCalendarChanged?: () => void;
}

const WEEKDAY_NUMS = [1, 2, 3, 4, 5, 6, 7] as const;

const MEAL_SAMPLES_ZH = [
  '练后喝了拿铁、2个鸡蛋吐司、1根香蕉',
  '中午吃了一碗牛肉面加卤蛋和冰美式',
  '150g鸡胸肉、1碗米饭、西兰花',
];

const MEAL_SAMPLES_EN = [
  'Post-ride: latte, 2 eggs on toast, banana',
  'Lunch: chicken rice bowl and an iced Americano',
  'Dinner: salmon, sweet potato, broccoli',
];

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

const QUICK_MEAL_HINT_RE =
  /(?:刚刚?|刚才|今天|早上|中午|晚上|早餐|午饭|晚餐|练后|骑完|加餐|breakfast|lunch|dinner|post[- ]?ride|snack)?\s*(?:吃了|喝了|ate|had|drank|:\s*)/i;

export function TodayCoachCard({
  profile,
  activities,
  scheduledWorkouts = [],
  activePlan = null,
  nutritionToday = null,
  coachMemory,
  icuConnected,
  stravaConnected = false,
  todayYmd,
  onOpenPro,
  onSelectWorkout,
  onMemoryUpdated,
  onNutritionUpdated,
  onGoConnect,
  onGoCalendar,
  onGoNutrition,
  onCalendarChanged,
}: TodayCoachCardProps) {
  const { locale, isEn, pick } = useI18n();
  const isPro = profile.membership === 'pro' || profile.membership === 'pro_race';

  const inputRef = useRef<HTMLInputElement>(null);
  const threadRef = useRef<HTMLDivElement>(null);
  const localMsgSeqRef = useRef(0);

  const [messages, setMessages] = useState<CoachChatMessage[]>([]);
  const [quota, setQuota] = useState<CoachChatQuota>({
    used: 0,
    limit: isPro ? 30 : 2,
    remaining: isPro ? 30 : 2,
    isPro,
    date: todayYmd,
  });
  const [inputText, setInputText] = useState('');
  const [mealInputMode, setMealInputMode] = useState(false);
  const [mealPlaceholder, setMealPlaceholder] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [undoingMealId, setUndoingMealId] = useState<string | null>(null);

  // Schedule workout from inline coach recommendation
  const [schedulingId, setSchedulingId] = useState<string | null>(null);
  const [scheduledNotice, setScheduledNotice] = useState<Record<string, string>>({});

  // Collapsible Coach Memory drawer
  const [showMemory, setShowMemory] = useState(false);
  const [memDraft, setMemDraft] = useState<CoachMemoryProfile>({
    ...DEFAULT_MEM,
    ...(coachMemory || {}),
  });
  const [savingMem, setSavingMem] = useState(false);
  const [memToast, setMemToast] = useState<string | null>(null);

  // 1. Zero-Cost Deterministic Proactive Opening Hook ($0 LLM cost, instant render)
  const openingHook = useMemo(
    () =>
      buildCoachOpeningHook({
        activities,
        scheduledWorkouts,
        activePlan,
        nutritionToday,
        profile,
        icuConnected,
        stravaConnected,
        todayYmd,
        locale,
      }),
    [
      activities,
      scheduledWorkouts,
      activePlan,
      nutritionToday,
      profile,
      icuConnected,
      stravaConnected,
      todayYmd,
      locale,
    ]
  );

  // Hydrate today's persisted chat messages & daily quota
  useEffect(() => {
    let cancelled = false;
    apiClient
      .getCoachChatStatus(todayYmd)
      .then((res) => {
        if (cancelled) return;
        setMessages((prev) => {
          const next = Array.isArray(res.messages) ? res.messages : [];
          // If the user upgraded to Pro mid-session, strip any local proGateCard notice
          return isPro ? next.filter((m) => !m.proGateCard) : next.length > 0 ? next : prev.filter((m) => m.proGateCard);
        });
        setQuota(res.quota);
      })
      .catch(() => {
        if (!cancelled) {
          setQuota({
            used: 0,
            limit: isPro ? 30 : 2,
            remaining: isPro ? 30 : 2,
            isPro,
            date: todayYmd,
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [profile.id, todayYmd, isPro]);

  // Keep only the chat container scrolled to the latest turn (never yank window scroll)
  useEffect(() => {
    const el = threadRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [messages.length, sending]);

  const appendProLockCard = (trigger: 'input' | 'chip' | 'server_gate', used = quota.used, limit = quota.limit) => {
    analytics.track('coach_chat_pro_lock', {
      used,
      limit,
      hookCase: openingHook.hookCase,
      trigger,
    });
    setMessages((prev) => {
      const alreadyHasLock = prev.length > 0 && prev[prev.length - 1].proGateCard;
      if (alreadyHasLock) return prev;
      localMsgSeqRef.current += 1;
      return [
        ...prev,
        {
          id: `cc_lock_${localMsgSeqRef.current}`,
          role: 'assistant',
          content: '',
          createdAt: new Date().toISOString(),
          proGateCard: true,
        },
      ];
    });
  };

  const sendMessage = async (
    rawText: string,
    opts?: { source?: 'chip' | 'input'; chipId?: string }
  ) => {
    const clean = rawText.trim();
    if (!clean || sending) return;
    const source = opts?.source || 'input';

    if (!isPro && quota.remaining <= 0) {
      appendProLockCard(source, quota.used, quota.limit);
      return;
    }

    setSending(true);
    setError(null);
    setMealInputMode(false);
    setMealPlaceholder(null);

    const detectedMealHint = QUICK_MEAL_HINT_RE.test(clean);
    localMsgSeqRef.current += 1;
    const optimisticUserMsg: CoachChatMessage = {
      id: `cc_tmp_${localMsgSeqRef.current}`,
      role: 'user',
      content: clean,
      createdAt: new Date().toISOString(),
    };
    setMessages((prev) => [...prev.filter((m) => !m.proGateCard), optimisticUserMsg]);
    if (source === 'input') setInputText('');

    try {
      const res = await apiClient.sendCoachChat({
        message: clean,
        date: todayYmd,
        source,
        chipId: opts?.chipId,
        localHour: new Date().getHours(),
      });

      analytics.track('coach_chat_send', {
        hookCase: openingHook.hookCase,
        isPro,
        charLen: clean.length,
        source,
        detectedMealHint,
        ok: true,
      });

      setMessages(res.messages);
      setQuota(res.quota);

      if (res.loggedMeal) {
        analytics.track('coach_chat_nutrition_autolog', {
          slot: res.loggedMeal.slot,
          totalKcal: res.loggedMeal.totalKcal,
          carbG: res.loggedMeal.carbG,
          proteinG: res.loggedMeal.proteinG,
          isPro,
          source: res.loggedMeal.source || 'ai',
          action: 'log',
        });
      }
      if (res.nutritionDashboard) {
        onNutritionUpdated?.(res.nutritionDashboard);
      }
      if (res.coachMemory) {
        setMemDraft({ ...DEFAULT_MEM, ...res.coachMemory });
        onMemoryUpdated?.(res.coachMemory);
      }
    } catch (err: unknown) {
      const e = err as { code?: string; status?: number; message?: string };
      if (e?.code === 'pro_required' || e?.status === 403) {
        setQuota((q) => ({ ...q, used: q.limit, remaining: 0 }));
        // Remove the optimistic user turn that wasn't billed and show the value-first Pro card
        setMessages((prev) => prev.filter((m) => m.id !== optimisticUserMsg.id));
        if (source === 'input') setInputText(clean);
        appendProLockCard('server_gate', quota.limit, quota.limit);
      } else {
        analytics.track('coach_chat_send', {
          hookCase: openingHook.hookCase,
          isPro,
          charLen: clean.length,
          source,
          detectedMealHint,
          ok: false,
        });
        setMessages((prev) => prev.filter((m) => m.id !== optimisticUserMsg.id));
        if (source === 'input') setInputText(clean);
        setError(
          e?.message ||
            pick('私教回复暂时开小差了，请稍后再试', 'Coach couldn’t respond right now. Please try again.')
        );
      }
    } finally {
      setSending(false);
    }
  };

  const handleChipClick = (chip: CoachOpeningChip) => {
    analytics.track('coach_chat_chip_click', {
      chipId: chip.id,
      hookCase: openingHook.hookCase,
      action: chip.action,
      isPro,
    });
    if (chip.action === 'navigate_connections') {
      onGoConnect?.();
      return;
    }
    if (chip.action === 'focus_meal') {
      if (!isPro && quota.remaining <= 0) {
        appendProLockCard('chip', quota.used, quota.limit);
        return;
      }
      setMealInputMode(true);
      setMealPlaceholder(chip.mealHint || null);
      setError(null);
      window.setTimeout(() => {
        inputRef.current?.focus();
      }, 20);
      return;
    }
    if (chip.prompt) {
      void sendMessage(chip.prompt, { source: 'chip', chipId: chip.id });
    }
  };

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!isPro && quota.remaining <= 0) {
      appendProLockCard('input', quota.used, quota.limit);
      return;
    }
    void sendMessage(inputText, { source: 'input' });
  };

  const handleUndoMeal = async (messageId: string, mealId: string, mealDate: string, slot: string, totalKcal: number) => {
    setUndoingMealId(mealId);
    setError(null);
    try {
      const res = await apiClient.undoCoachChatMeal({
        messageId,
        mealId,
        date: mealDate,
      });
      analytics.track('coach_chat_nutrition_autolog', {
        slot,
        totalKcal,
        isPro,
        action: 'undo',
      });
      setMessages(res.messages);
      setQuota(res.quota);
      if (res.nutritionDashboard) {
        onNutritionUpdated?.(res.nutritionDashboard);
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : undefined;
      setError(message || pick('撤销失败，请前往营养页删除', 'Could not undo — please delete in Nutrition.'));
    } finally {
      setUndoingMealId(null);
    }
  };

  const handleScheduleInline = async (w: Workout, targetDate?: string | null) => {
    const dateYmd = targetDate || todayYmd;
    setSchedulingId(w.id);
    setError(null);
    try {
      await apiClient.scheduleCalendarItem({
        date: dateYmd,
        source: 'today_coach',
        workout: w,
        workoutId: w.id,
        title: w.name,
        notes: pick('来自首页 AI 私教对话推荐', 'Suggested by Dashboard AI Coach'),
      });
      analytics.track('calendar_schedule_workout', {
        workoutId: w.id,
        date: dateYmd,
        surface: 'dashboard_coach_chat',
      });
      if (icuConnected) {
        try {
          await syncToIntervals(w, profile.ftp, dateYmd, true);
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
          [w.id]: isEn ? `Added to ${dateYmd.slice(5)} ✓` : `已排入 ${dateYmd.slice(5)} 日历 ✓`,
        }));
      }
      onCalendarChanged?.();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : undefined;
      setError(message || pick('排入日历失败', 'Failed to schedule workout.'));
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
          '已记住你的训练习惯，后续私教对话与 AI 备赛都会自动遵循',
          'Saved. Daily AI Coach replies and plans will follow these preferences automatically.'
        )
      );
      setTimeout(() => setMemToast(null), 3500);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : undefined;
      setError(message || pick('保存偏好失败', 'Failed to save preferences.'));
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

  const mealSamples = isEn ? MEAL_SAMPLES_EN : MEAL_SAMPLES_ZH;
  const freeQuotaExhausted = !isPro && quota.remaining <= 0;

  return (
    <section className="bg-white rounded-[20px] p-6 sm:p-7 space-y-4">
      {/* Header Row */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0 flex-wrap">
          <h2 className="text-base font-semibold text-[#18181B] tracking-tight">
            {pick('今日 AI 私教', 'Daily AI Coach')}
          </h2>
          {isPro ? (
            <span className="px-1.5 py-0.5 rounded-md bg-[#F4F4F0] text-[#52525B] text-[10px] font-semibold">
              PRO
            </span>
          ) : (
            <span
              className={`px-2 py-0.5 rounded-md text-[10.5px] font-medium num-tabular ${
                freeQuotaExhausted
                  ? 'bg-[#FFF4F0] text-[#D94E1F]'
                  : 'bg-[#F4F4F0] text-[#71717A]'
              }`}
            >
              {isEn
                ? `${quota.remaining}/${quota.limit} free today`
                : `今日免费 ${quota.remaining}/${quota.limit}`}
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

      {/* Zero-Cost Deterministic Proactive Opening Message */}
      <div className="rounded-2xl bg-[#F7F7F5] px-4 py-3.5 sm:px-5 sm:py-4 space-y-2.5">
        <div className="flex items-center justify-between gap-2 text-[11px] text-[#8A8A93]">
          <span className="inline-flex items-center gap-1.5 font-medium text-[#71717A]">
            <span
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                openingHook.hookCase === 'recent_ride'
                  ? 'bg-[#22C55E]'
                  : openingHook.hookCase === 'rest_day'
                    ? 'bg-[#D94E1F]'
                    : 'bg-[#A1A1AA]'
              }`}
            />
            <span className="num-tabular">{openingHook.eyebrow}</span>
          </span>
          {openingHook.hookCase === 'not_synced' && onGoConnect && (
            <button
              type="button"
              onClick={onGoConnect}
              className="text-[11px] font-medium text-[#D94E1F] hover:underline shrink-0"
            >
              {pick('去连接 →', 'Connect →')}
            </button>
          )}
        </div>
        <p className="text-[13.5px] sm:text-sm text-[#18181B] leading-relaxed">
          {openingHook.message}
        </p>
      </div>

      {/* 3 Context-Aware 1-Tap Quick Reply Chips */}
      <div className="flex flex-wrap items-center gap-2">
        {openingHook.chips.map((chip) => {
          const isMealActive = chip.action === 'focus_meal' && mealInputMode;
          return (
            <button
              key={chip.id}
              type="button"
              disabled={sending}
              onClick={() => handleChipClick(chip)}
              className={`px-3 py-1.5 rounded-[10px] text-xs leading-snug transition-colors disabled:opacity-50 ${
                isMealActive ? 'chip-selected' : 'chip-selectable'
              }`}
            >
              {chip.label}
            </button>
          );
        })}
      </div>

      {/* Lightweight Inline Chat Thread (only expands once a turn starts) */}
      {(messages.length > 0 || sending) && (
        <div
          ref={threadRef}
          role="log"
          aria-live="polite"
          aria-relevant="additions text"
          className="max-h-[380px] overflow-y-auto space-y-3 pt-1 pr-0.5"
        >
          {messages.map((msg) => {
            if (msg.proGateCard) {
              return (
                <div
                  key={msg.id}
                  className="rounded-2xl bg-[#FFF6F2] p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3.5"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="text-xs font-semibold text-[#D94E1F]">
                      {pick('今日 2 次免费 AI 私教对话已用完', 'Today’s 2 free AI coach turns used')}
                    </div>
                    <p className="text-[13px] text-[#52525B] leading-relaxed">
                      {pick(
                        '升级 Pro 解锁每日深度私教问答、不限次一句话营养自动记录、长期训练记忆与六边形全维诊断',
                        'Upgrade to Pro for unlimited daily coaching, 1-sentence meal auto-logging, long-term training memory & full 6-axis diagnostics.'
                      )}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onOpenPro?.('dashboard_coach_chat_lock')}
                    className="btn-primary h-9 px-4 rounded-[10px] text-xs font-medium shrink-0"
                  >
                    {pick('升级 Pro 解锁', 'Upgrade to Pro')}
                  </button>
                </div>
              );
            }

            if (msg.role === 'user') {
              return (
                <div key={msg.id} className="flex justify-end">
                  <div className="max-w-[85%] sm:max-w-[75%] rounded-2xl rounded-tr-md bg-[#EAEAE4] text-[#18181B] px-3.5 py-2.5 text-[13px] leading-relaxed">
                    {msg.content}
                  </div>
                </div>
              );
            }

            const meal = msg.loggedMeal;
            const recWorkout = msg.recommendedWorkout;
            return (
              <div key={msg.id} className="flex justify-start">
                <div className="max-w-[95%] sm:max-w-[88%] rounded-2xl rounded-tl-md bg-[#F7F7F5] text-[#18181B] px-4 py-3 space-y-2.5">
                  <p className="text-[13px] leading-relaxed text-[#27272A] whitespace-pre-line">
                    {msg.content}
                  </p>

                  {/* 1-Sentence Auto-Logged Meal Confirmation Badge */}
                  {meal && (
                    <div className="rounded-xl bg-white px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                      {meal.undone ? (
                        <span className="text-[#A1A1AA]">
                          {pick('已撤销该餐记录', 'Meal entry undone')}
                        </span>
                      ) : (
                        <>
                          <div className="flex items-center gap-2 min-w-0 flex-wrap num-tabular">
                            <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E] shrink-0" />
                            <span className="font-medium text-[#18181B]">
                              {isEn
                                ? `Logged · ~${meal.totalKcal} kcal · C ${meal.carbG}g · P ${meal.proteinG}g`
                                : `已自动记入今日营养 · ~${meal.totalKcal} kcal · 碳水 ${meal.carbG}g · 蛋白 ${meal.proteinG}g`}
                            </span>
                          </div>
                          <div className="flex items-center gap-3 shrink-0">
                            {onGoNutrition && (
                              <button
                                type="button"
                                onClick={onGoNutrition}
                                className="text-[#18181B] hover:text-[#D94E1F] font-medium transition-colors"
                              >
                                {pick('营养 →', 'Nutrition →')}
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={undoingMealId === meal.mealId}
                              onClick={() =>
                                handleUndoMeal(msg.id, meal.mealId, meal.date, meal.slot, meal.totalKcal)
                              }
                              className="text-[#71717A] hover:text-[#B42318] transition-colors disabled:opacity-50"
                            >
                              {undoingMealId === meal.mealId
                                ? pick('撤销中…', 'Undoing…')
                                : pick('撤销', 'Undo')}
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  )}

                  {/* Optional Inline Recommended Workout Card */}
                  {recWorkout && (
                    <div className="rounded-xl bg-white p-3.5 space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="text-[13px] font-semibold text-[#18181B] leading-snug">
                          {localizeWorkoutName(recWorkout.name, locale)}
                        </div>
                        <span className="text-[11px] text-[#71717A] num-tabular shrink-0">
                          {formatDuration(recWorkout.duration_seconds, locale)} ·{' '}
                          {Math.round(recWorkout.normalized_power_pct * 100)}%
                        </span>
                      </div>
                      <WorkoutBarChart workout={recWorkout} compact height={52} ftp={profile.ftp} />
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={schedulingId === recWorkout.id}
                          onClick={() => handleScheduleInline(recWorkout, msg.recommendedTargetDate)}
                          className="btn-surface flex-1 py-1.5 px-3 rounded-[9px] text-xs font-medium disabled:opacity-50"
                        >
                          {schedulingId === recWorkout.id
                            ? pick('排入中…', 'Scheduling…')
                            : scheduledNotice[recWorkout.id] ||
                              (msg.recommendedTargetDate && msg.recommendedTargetDate > todayYmd
                                ? pick('排入明日日历', 'Add to Tomorrow')
                                : pick('排入今日日历', 'Add to Today'))}
                        </button>
                        {scheduledNotice[recWorkout.id] && onGoCalendar ? (
                          <button
                            type="button"
                            onClick={onGoCalendar}
                            className="px-2.5 py-1.5 text-xs text-[#71717A] hover:text-[#18181B] shrink-0"
                          >
                            {pick('看日历 →', 'Calendar →')}
                          </button>
                        ) : onSelectWorkout ? (
                          <button
                            type="button"
                            onClick={() => onSelectWorkout(recWorkout, msg.recommendedTargetDate || todayYmd)}
                            className="px-2.5 py-1.5 text-xs text-[#71717A] hover:text-[#18181B] shrink-0"
                          >
                            {pick('查看', 'View')}
                          </button>
                        ) : null}
                      </div>
                    </div>
                  )}

                  {msg.memoryUpdated && (
                    <div className="text-[11px] text-[#15803D] font-medium">
                      {pick('✓ 已更新长期训练记忆', '✓ Saved to your training memory')}
                    </div>
                  )}
                </div>
              </div>
            );
          })}

          {sending && (
            <div className="flex justify-start">
              <div className="rounded-2xl rounded-tl-md bg-[#F7F7F5] px-4 py-2.5 text-xs text-[#71717A]">
                {pick('私教正在思考…', 'Coach is thinking…')}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Optional 1-Tap Meal Examples (shown only when user clicks the meal logging chip) */}
      {mealInputMode && !freeQuotaExhausted && (
        <div className="flex items-center gap-1.5 flex-wrap text-[11px] text-[#71717A]">
          <span>{pick('直接说吃的啥：', 'Quick examples:')}</span>
          {mealSamples.map((sample) => (
            <button
              key={sample}
              type="button"
              onClick={() => {
                setInputText(sample);
                inputRef.current?.focus();
              }}
              className="px-2.5 py-1 rounded-lg bg-[#F5F5F2] hover:bg-[#EAEAE4] text-[#52525B] transition-colors"
            >
              {sample}
            </button>
          ))}
        </div>
      )}

      {/* Clean Compact Inline Chat Input */}
      <form onSubmit={handleFormSubmit} className="flex items-center gap-2 text-xs">
        <input
          ref={inputRef}
          type="text"
          value={inputText}
          onChange={(e) => setInputText(e.target.value)}
          placeholder={
            freeQuotaExhausted
              ? pick('今日免费对话已用完，点击解锁无限次私教与记餐', 'Daily free turns used — unlock unlimited coaching & meal logging')
              : mealPlaceholder ||
                pick(
                  '聊聊今天状态，或直接说一句吃了啥自动记营养…',
                  'Ask your coach, or type a meal in one sentence to log it…'
                )
          }
          aria-label={pick('向今日 AI 私教提问或一句话记餐', 'Message Daily AI Coach or log a meal')}
          className="field min-w-0 flex-1 h-10 px-3.5 rounded-xl text-[13px]"
        />
        <button
          type="submit"
          disabled={sending || (!freeQuotaExhausted && !inputText.trim())}
          className="btn-primary h-10 px-4 rounded-xl text-xs font-medium disabled:opacity-45 shrink-0"
        >
          {sending
            ? pick('发送中…', 'Sending…')
            : freeQuotaExhausted
              ? pick('升级 Pro', 'Go Pro')
              : pick('发送', 'Send')}
        </button>
      </form>

      {error && (
        <div className="p-3 rounded-xl bg-[#FEF2F0] text-xs text-[#B42318]">
          {error}
        </div>
      )}
    </section>
  );
}
