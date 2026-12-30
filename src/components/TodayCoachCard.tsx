import { useEffect, useMemo, useRef, useState } from 'react';
import { apiClient } from '../services/apiClient';
import { analytics } from '../services/analytics';
import { syncToIntervals } from '../services/intervalsSync';
import { useI18n, localizeWorkoutName } from '../i18n';
import {
  buildCoachOpeningHook,
  type CoachOpeningChip,
} from '../utils/coachOpeningHook';
import {
  buildFirstSyncTakeoverDiagnosis,
} from '../utils/coachOnboardingPayoff';
import {
  buildCustomFoodPayloadFromItem,
  normalizeFoodNameKey,
} from '../utils/customFoodFromMealItem';
import {
  buildPendingSupplementReminders,
  type SmartMicroReminderItem,
} from '../utils/supplementReminders';
import type {
  ActivityRecord,
  AthleteProfile,
  CoachBrainFact,
  CoachBrainState,
  CoachChatLoggedMeal,
  CoachChatMessage,
  CoachChatQuota,
  CoachMemoryProfile,
  CoachOnboardingFocus,
  DailyNutritionDashboard,
  FoodItemEstimate,
  MicronutrientKey,
  ScheduledWorkoutItem,
  TrainingPlan,
  WellnessSnapshot,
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
  wellnessRecent?: WellnessSnapshot[];
  coachMemory?: CoachMemoryProfile;
  coachBrain?: CoachBrainState;
  icuConnected: boolean;
  stravaConnected?: boolean;
  todayYmd: string;
  onOpenPro?: (trigger?: string) => void;
  onSelectWorkout?: (w: Workout, defaultDate?: string) => void;
  onMemoryUpdated?: (mem: CoachMemoryProfile) => void;
  onBrainUpdated?: (brain: CoachBrainState) => void;
  onActivityUpdated?: (updated: ActivityRecord) => void;
  onNutritionUpdated?: (dashboard: DailyNutritionDashboard) => void;
  onGoConnect?: () => void;
  onGoCalendar?: () => void;
  onGoNutrition?: () => void;
  onGoPlan?: () => void;
  onCalendarChanged?: () => void;
}

interface CoachImpressionNote {
  id: string;
  tagZh: string;
  tagEn: string;
  textZh: string;
  textEn: string;
  accent?: 'warn' | 'calibrated' | 'neutral';
  deleteTarget?: { kind: 'fact' | 'correction' | 'state'; keyOrId: string };
}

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

const FACT_CATEGORY_TAGS: Record<CoachBrainFact['category'], [string, string]> = {
  chrono_schedule: ['生物钟', 'Schedule'],
  health_injury: ['身体特征', 'Health'],
  diet_micronutrient: ['饮食补剂', 'Nutrition'],
  strength: ['力量协同', 'Strength'],
  gear_sensor: ['装备传感', 'Sensor'],
  preference: ['骑行习惯', 'Style'],
  goal: ['目标', 'Goal'],
};

const WEEKDAY_ZH = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'];
const WEEKDAY_EN = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const QUICK_MEAL_HINT_RE =
  /(?:刚刚?|刚才|今天|早上|中午|晚上|早餐|午饭|晚餐|练后|骑完|加餐|breakfast|lunch|dinner|post[- ]?ride|snack)?\s*(?:吃了|喝了|ate|had|drank|:\s*)/i;

export function TodayCoachCard({
  profile,
  activities,
  scheduledWorkouts = [],
  activePlan = null,
  nutritionToday = null,
  wellnessRecent,
  coachMemory,
  coachBrain,
  icuConnected,
  stravaConnected = false,
  todayYmd,
  onOpenPro,
  onSelectWorkout,
  onMemoryUpdated,
  onBrainUpdated,
  onActivityUpdated,
  onNutritionUpdated,
  onGoConnect,
  onGoCalendar,
  onGoNutrition,
  onGoPlan,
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
  const [undoingStrengthId, setUndoingStrengthId] = useState<string | null>(null);
  const [undoingMicroMsgId, setUndoingMicroMsgId] = useState<string | null>(null);
  const [expandedFoodSaveMealId, setExpandedFoodSaveMealId] = useState<string | null>(null);
  const [savingFoodKey, setSavingFoodKey] = useState<string | null>(null);
  const [savedFoodKeys, setSavedFoodKeys] = useState<Record<string, boolean>>({});
  const [checkingReminderKey, setCheckingReminderKey] = useState<MicronutrientKey | null>(null);
  const [reminderDoneToast, setReminderDoneToast] = useState<string | null>(null);
  const [reminderSnoozedToday, setReminderSnoozedToday] = useState<boolean>(() => {
    try {
      return window.localStorage?.getItem(`ch_micro_reminder_dismissed_${todayYmd}`) === '1';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    try {
      setReminderSnoozedToday(
        window.localStorage?.getItem(`ch_micro_reminder_dismissed_${todayYmd}`) === '1'
      );
    } catch {
      setReminderSnoozedToday(false);
    }
  }, [todayYmd]);

  const pendingMicroReminders = useMemo(
    () =>
      buildPendingSupplementReminders({
        coachBrain,
        nutritionToday,
        activities,
        todayYmd,
      }),
    [coachBrain, nutritionToday, activities, todayYmd]
  );

  const handleQuickMicroReminderTap = async (item: SmartMicroReminderItem) => {
    if (checkingReminderKey) return;
    setCheckingReminderKey(item.key);
    setError(null);
    try {
      const res = await apiClient.toggleNutritionMicronutrient({
        date: todayYmd,
        key: item.key,
        includePlanned: true,
      });
      analytics.track('nutrition_micronutrient_reminder_tap', {
        key: item.key,
        source: item.source,
        date: todayYmd,
      });
      onNutritionUpdated?.(res.dashboard);
      if (res.coachBrain) onBrainUpdated?.(res.coachBrain);
      setReminderDoneToast(
        isEn
          ? `Logged ${item.labelEn} (${item.defaultAmtEn})`
          : `已打卡 ${item.labelZh} ${item.defaultAmtZh}`
      );
      window.setTimeout(() => setReminderDoneToast(null), 2600);
    } catch (err: any) {
      setError(err?.message || pick('补剂打卡失败，请重试', 'Failed to log supplement'));
    } finally {
      setCheckingReminderKey(null);
    }
  };

  const handleSnoozeRemindersToday = () => {
    analytics.track('nutrition_micronutrient_reminder_snooze', {
      keys: pendingMicroReminders.map((r) => r.key),
      date: todayYmd,
    });
    setReminderSnoozedToday(true);
    try {
      window.localStorage?.setItem(`ch_micro_reminder_dismissed_${todayYmd}`, '1');
    } catch {
      // ignore storage errors
    }
  };

  const existingCustomFoodKeys = useMemo(() => {
    const set = new Set<string>();
    for (const f of nutritionToday?.customFoods || []) {
      const k = normalizeFoodNameKey(f.name);
      if (k) set.add(k);
    }
    for (const [k, v] of Object.entries(savedFoodKeys)) {
      if (v) set.add(k);
    }
    return set;
  }, [nutritionToday?.customFoods, savedFoodKeys]);

  const resolveLoggedMealItems = (meal: CoachChatLoggedMeal): FoodItemEstimate[] => {
    if (meal.items && meal.items.length > 0) return meal.items;
    const fromDash = nutritionToday?.meals?.find((m) => m.id === meal.mealId)?.items;
    if (fromDash && fromDash.length > 0) return fromDash;
    const fallbackName = String(meal.rawText || '').trim().slice(0, 24);
    if (!fallbackName) return [];
    return [
      {
        name: fallbackName,
        portion: isEn ? '1 serving' : '1份',
        kcal: meal.totalKcal,
        carbG: meal.carbG,
        proteinG: meal.proteinG,
        fatG: meal.fatG,
      },
    ];
  };

  const handleQuickSaveFoodItem = async (item: FoodItemEstimate, mealId: string) => {
    const payload = buildCustomFoodPayloadFromItem(item);
    const key = `${mealId}:${normalizeFoodNameKey(payload.name)}`;
    if (savingFoodKey) return;
    setSavingFoodKey(key);
    setError(null);
    try {
      const res = await apiClient.saveCustomFood(payload);
      analytics.track('nutrition_custom_food_quick_save', {
        surface: 'coach_chat',
        kcal: payload.kcal,
        unit: payload.unit,
      });
      setSavedFoodKeys((prev) => ({ ...prev, [normalizeFoodNameKey(payload.name)]: true }));
      if (nutritionToday) {
        onNutritionUpdated?.({ ...nutritionToday, customFoods: res.customFoods });
      }
    } catch (err: any) {
      setError(err?.message || pick('加入食物库失败', 'Failed to save to Food Library'));
    } finally {
      setSavingFoodKey(null);
    }
  };

  const handleQuickSaveAllMealItems = async (items: FoodItemEstimate[], mealId: string) => {
    const unsaved = items.filter(
      (it) => !existingCustomFoodKeys.has(normalizeFoodNameKey(buildCustomFoodPayloadFromItem(it).name))
    );
    if (unsaved.length === 0 || savingFoodKey) return;
    setSavingFoodKey(`${mealId}:__all__`);
    setError(null);
    try {
      let latestFoods = nutritionToday?.customFoods || [];
      const newlySaved: Record<string, boolean> = {};
      for (const it of unsaved) {
        const payload = buildCustomFoodPayloadFromItem(it);
        const res = await apiClient.saveCustomFood(payload);
        latestFoods = res.customFoods;
        newlySaved[normalizeFoodNameKey(payload.name)] = true;
      }
      analytics.track('nutrition_custom_food_quick_save', {
        surface: 'coach_chat',
        batchCount: unsaved.length,
      });
      setSavedFoodKeys((prev) => ({ ...prev, ...newlySaved }));
      if (nutritionToday) {
        onNutritionUpdated?.({ ...nutritionToday, customFoods: latestFoods });
      }
    } catch (err: any) {
      setError(err?.message || pick('加入食物库失败', 'Failed to save to Food Library'));
    } finally {
      setSavingFoodKey(null);
    }
  };

  // Schedule workout from inline coach recommendation
  const [schedulingId, setSchedulingId] = useState<string | null>(null);
  const [scheduledNotice, setScheduledNotice] = useState<Record<string, string>>({});

  // Collapsible Coach Impressions ("教练印象") sticky-note drawer (replaces legacy 7-dropdown prefs form)
  const [showImpressions, setShowImpressions] = useState(false);
  const [addingNote, setAddingNote] = useState(false);
  const [newNoteText, setNewNoteText] = useState('');
  const [savingNote, setSavingNote] = useState(false);
  const [savingFeel, setSavingFeel] = useState<'fresh' | 'normal' | 'heavy' | null>(null);
  const [feelEcho, setFeelEcho] = useState<{ activityId: string; text: string } | null>(null);
  const [deletingNoteId, setDeletingNoteId] = useState<string | null>(null);
  const [applyingTakeover, setApplyingTakeover] = useState<CoachOnboardingFocus | 'dismiss' | null>(null);
  const [takeoverConfirm, setTakeoverConfirm] = useState<{
    focus: CoachOnboardingFocus;
    replyText: string;
    recommendedWorkout?: Workout | null;
    recommendedTargetDate?: string;
  } | null>(null);

  const firstSyncDiagnosis = useMemo(
    () =>
      buildFirstSyncTakeoverDiagnosis({
        activities,
        profile,
        coachBrain,
        todayYmd,
      }),
    [activities, profile, coachBrain, todayYmd]
  );

  // 1. Zero-Cost Deterministic Proactive Opening Hook ($0 LLM cost, instant render)
  const openingHook = useMemo(
    () =>
      buildCoachOpeningHook({
        activities,
        scheduledWorkouts,
        activePlan,
        nutritionToday,
        wellnessRecent,
        coachBrain,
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
      wellnessRecent,
      coachBrain,
      profile,
      icuConnected,
      stravaConnected,
      todayYmd,
      locale,
    ]
  );

  // Build minimalist sticky-note items for the "教练印象" drawer
  const impressionNotes = useMemo<CoachImpressionNote[]>(() => {
    const list: CoachImpressionNote[] = [];
    if (coachBrain) {
      for (const st of Object.values(coachBrain.activeStates || {})) {
        list.push({
          id: `st_${st.stateKey}`,
          tagZh: st.severity === 'redline' ? '保护中' : '当前状态',
          tagEn: st.severity === 'redline' ? 'Protected' : 'Active',
          textZh: st.labelZh,
          textEn: st.labelEn,
          accent: st.severity === 'redline' ? 'warn' : 'neutral',
          deleteTarget: { kind: 'state', keyOrId: st.stateKey },
        });
      }
      for (const corr of (coachBrain.correctionLedger || []).filter((c) => c.active).slice(0, 4)) {
        list.push({
          id: `corr_${corr.id}`,
          tagZh: '已校准',
          tagEn: 'Calibrated',
          textZh: `${corr.verifiedTruth}（不再误判：${corr.retractedClaim}）`,
          textEn: `${corr.verifiedTruth} (retracted: ${corr.retractedClaim})`,
          accent: 'calibrated',
          deleteTarget: { kind: 'correction', keyOrId: corr.id },
        });
      }
      const sortedFacts = Object.values(coachBrain.facts || {}).sort((a, b) =>
        String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))
      );
      for (const fact of sortedFacts) {
        const [tagZh, tagEn] = FACT_CATEGORY_TAGS[fact.category] || ['记忆', 'Note'];
        list.push({
          id: `fact_${fact.key}`,
          tagZh,
          tagEn,
          textZh: fact.summaryZh,
          textEn: fact.summaryEn,
          accent: 'neutral',
          deleteTarget: { kind: 'fact', keyOrId: fact.key },
        });
      }
    } else if (coachMemory) {
      if (coachMemory.strengthDays?.length) {
        list.push({
          id: 'legacy_str',
          tagZh: '力量协同',
          tagEn: 'Strength',
          textZh: `常规力量日：${coachMemory.strengthDays.map((d) => WEEKDAY_ZH[d]).join('、')}`,
          textEn: `Strength days: ${coachMemory.strengthDays.map((d) => WEEKDAY_EN[d]).join(', ')}`,
          accent: 'neutral',
        });
      }
      if (coachMemory.cycleSensitive) {
        list.push({
          id: 'legacy_cycle',
          tagZh: '身体特征',
          tagEn: 'Health',
          textZh: '生理期/黄体期体感敏感（经前 HRV 下移按正常偏移处理）',
          textEn: 'Factor in menstrual / luteal phase HRV shifts',
          accent: 'neutral',
        });
      }
      if (coachMemory.customNotes?.trim()) {
        list.push({
          id: 'legacy_note',
          tagZh: '骑行习惯',
          tagEn: 'Style',
          textZh: coachMemory.customNotes.trim(),
          textEn: coachMemory.customNotes.trim(),
          accent: 'neutral',
        });
      }
    }
    if (openingHook.load.hasEnoughLoadHistory && openingHook.recovery.avgWeeklyHours90d > 0) {
      list.push({
        id: 'auto_base',
        tagZh: '近期体能',
        tagEn: 'Recent Base',
        textZh: `近 90 天周均 ${openingHook.recovery.avgWeeklyHours90d}h · 当前 CTL ${openingHook.load.ctl} · TSB ${openingHook.load.tsb >= 0 ? `+${openingHook.load.tsb}` : openingHook.load.tsb}`,
        textEn: `90d avg ${openingHook.recovery.avgWeeklyHours90d}h/wk · CTL ${openingHook.load.ctl} · TSB ${openingHook.load.tsb >= 0 ? `+${openingHook.load.tsb}` : openingHook.load.tsb}`,
        accent: 'neutral',
      });
    }
    return list.slice(0, 10);
  }, [coachBrain, coachMemory, openingHook.load, openingHook.recovery.avgWeeklyHours90d]);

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
      if (res.loggedStrength) {
        analytics.track('coach_chat_strength_autolog', {
          focus: res.loggedStrength.focus,
          durationMin: res.loggedStrength.durationMin,
          action: 'log',
        });
        onCalendarChanged?.();
      }
      if (res.loggedMicronutrients?.entries?.length) {
        analytics.track('coach_chat_micronutrient_autolog', {
          count: res.loggedMicronutrients.entries.length,
          keys: res.loggedMicronutrients.entries.map((e) => e.key),
          action: 'log',
        });
      }
      if (res.coachBrain) {
        onBrainUpdated?.(res.coachBrain);
      }
      if (res.coachMemory) {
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

  const handleUndoStrength = async (messageId: string, strengthId: string, strengthDate: string) => {
    setUndoingStrengthId(strengthId);
    setError(null);
    try {
      const res = await apiClient.undoCoachChatStrength({
        messageId,
        strengthId,
        date: strengthDate,
      });
      analytics.track('coach_chat_strength_autolog', { action: 'undo' });
      setMessages(res.messages);
      setQuota(res.quota);
      if (res.nutritionDashboard) {
        onNutritionUpdated?.(res.nutritionDashboard);
      }
      onCalendarChanged?.();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : undefined;
      setError(message || pick('撤销失败，请前往日历删除', 'Could not undo — please delete in Calendar.'));
    } finally {
      setUndoingStrengthId(null);
    }
  };

  const handleUndoMicronutrients = async (messageId: string, ids: string[], microDate: string) => {
    setUndoingMicroMsgId(messageId);
    setError(null);
    try {
      const res = await apiClient.undoCoachChatMicronutrients({
        messageId,
        ids,
        date: microDate,
      });
      analytics.track('coach_chat_micronutrient_autolog', { count: ids.length, action: 'undo' });
      setMessages(res.messages);
      setQuota(res.quota);
      if (res.nutritionDashboard) {
        onNutritionUpdated?.(res.nutritionDashboard);
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : undefined;
      setError(message || pick('撤销失败，请前往营养页取消打卡', 'Could not undo — please untick in Nutrition.'));
    } finally {
      setUndoingMicroMsgId(null);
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
        notes: pick('来自首页私教对话推荐', 'Suggested by Daily Coach'),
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

  const handleAddImpression = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newNoteText.trim();
    if (!clean || savingNote) return;
    setSavingNote(true);
    setError(null);
    try {
      const res = await apiClient.addCoachBrainItem(clean);
      analytics.track('coach_impression_add', { charLen: clean.length });
      onBrainUpdated?.(res.coachBrain);
      if (res.coachMemory) onMemoryUpdated?.(res.coachMemory);
      setNewNoteText('');
      setAddingNote(false);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : undefined;
      setError(message || pick('添加印象失败', 'Failed to save note.'));
    } finally {
      setSavingNote(false);
    }
  };

  const handleDeleteImpression = async (note: CoachImpressionNote) => {
    if (!note.deleteTarget || deletingNoteId) return;
    setDeletingNoteId(note.id);
    setError(null);
    try {
      const res = await apiClient.deleteCoachBrainItem(note.deleteTarget);
      analytics.track('coach_impression_delete', { kind: note.deleteTarget.kind });
      onBrainUpdated?.(res.coachBrain);
      if (res.coachMemory) onMemoryUpdated?.(res.coachMemory);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : undefined;
      setError(message || pick('删除记忆失败', 'Failed to remove note.'));
    } finally {
      setDeletingNoteId(null);
    }
  };

  const handleOnboardingTakeover = async (focus: CoachOnboardingFocus | 'dismiss') => {
    if (applyingTakeover) return;
    setApplyingTakeover(focus);
    setError(null);
    try {
      const res = await apiClient.applyCoachOnboardingTakeover(focus);
      analytics.track('coach_onboarding_takeover', { focus });
      onBrainUpdated?.(res.coachBrain);
      if (res.nutritionGoal) {
        try {
          window.localStorage?.setItem(`chub_nutr_goal_${profile.id}`, res.nutritionGoal);
        } catch {
          // ignore
        }
      }
      if (res.nutritionDashboard) {
        onNutritionUpdated?.(res.nutritionDashboard);
      }
      if (focus !== 'dismiss' && res.replyText) {
        setTakeoverConfirm({
          focus,
          replyText: res.replyText,
          recommendedWorkout: res.recommendedWorkout,
          recommendedTargetDate: res.recommendedTargetDate,
        });
      }
      onCalendarChanged?.();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : undefined;
      setError(message || pick('设置目标失败，请重试', 'Could not apply goal setup.'));
    } finally {
      setApplyingTakeover(null);
    }
  };

  const handleQuickFeelCheckin = async (
    activity: ActivityRecord,
    feel: 'fresh' | 'normal' | 'heavy'
  ) => {
    if (savingFeel) return;
    setSavingFeel(feel);
    setError(null);
    try {
      const res = await apiClient.checkinActivityFeel({
        activityId: activity.id,
        subjectiveFeel: feel,
      });
      analytics.track('activity_feel_checkin', {
        surface: 'dashboard_coach_card',
        subjectiveFeel: feel,
        rpe: res.activity.rpe ?? null,
      });
      onActivityUpdated?.(res.activity);
      if (res.coachBrain) onBrainUpdated?.(res.coachBrain);
      setFeelEcho({ activityId: activity.id, text: res.coachingEcho });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : undefined;
      setError(message || pick('记录腿感失败', 'Could not save leg feel.'));
    } finally {
      setSavingFeel(null);
    }
  };

  const mealSamples = isEn ? MEAL_SAMPLES_EN : MEAL_SAMPLES_ZH;
  const freeQuotaExhausted = !isPro && quota.remaining <= 0;
  const hasActiveThread = messages.length > 0 || sending;
  const showOnboardingCard = Boolean((firstSyncDiagnosis && !hasActiveThread) || takeoverConfirm);

  return (
    <section className="bg-white rounded-[20px] p-5 sm:p-6 space-y-3">
      {/* Header Row */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0 flex-wrap">
          <h2 className="text-base font-semibold text-[#18181B] tracking-tight">
            {pick('今日私教', 'Daily Coach')}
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
          {hasActiveThread &&
            nutritionToday?.weeklyPayoff &&
            nutritionToday.weeklyPayoff.activeRecordDays7d >= 1 && (
              <span
                title={
                  isEn
                    ? nutritionToday.weeklyPayoff.coachAffirmationEn
                    : nutritionToday.weeklyPayoff.coachAffirmationZh
                }
                className={`hidden sm:inline-flex px-2 py-0.5 rounded-md text-[10.5px] font-medium num-tabular ${
                  nutritionToday.weeklyPayoff.unlocked5d
                    ? 'bg-[#EEFDF3] text-[#15803D]'
                    : 'bg-[#F4F4F0] text-[#71717A]'
                }`}
              >
                {nutritionToday.weeklyPayoff.unlocked5d
                  ? pick('✓ 本周吃练已兑现', '✓ 5d Payoff')
                  : pick(
                      `吃练 ${nutritionToday.weeklyPayoff.activeRecordDays7d}/5 天`,
                      `${nutritionToday.weeklyPayoff.activeRecordDays7d}/5d logged`
                    )}
              </span>
            )}
        </div>

        <button
          type="button"
          onClick={() => {
            analytics.track('coach_impressions_toggle', {
              open: !showImpressions,
              noteCount: impressionNotes.length,
            });
            setShowImpressions((v) => !v);
          }}
          className="inline-flex items-center gap-1.5 text-xs text-[#71717A] hover:text-[#18181B] transition-colors shrink-0"
        >
          <span>{showImpressions ? pick('收起印象', 'Hide notes') : pick('教练印象', 'Coach Notes')}</span>
          {!showImpressions && impressionNotes.length > 0 && (
            <span className="px-1.5 py-0.5 rounded-md bg-[#F4F4F0] text-[#71717A] text-[10px] num-tabular">
              {impressionNotes.length}
            </span>
          )}
        </button>
      </div>

      {/* Collapsible Minimalist Coach Impressions ("教练印象") Drawer — Zero Forms! */}
      {showImpressions && (
        <div className="p-4 rounded-2xl bg-[#F7F7F5] space-y-2.5 text-xs">
          {impressionNotes.length > 0 ? (
            <div className="space-y-1.5">
              {impressionNotes.map((note) => (
                <div
                  key={note.id}
                  className="rounded-xl bg-white px-3 py-2 flex items-start justify-between gap-2.5"
                >
                  <div className="flex items-start gap-2 min-w-0">
                    <span
                      className={`px-1.5 py-0.5 rounded-md text-[10px] font-medium shrink-0 mt-0.5 ${
                        note.accent === 'warn'
                          ? 'bg-[#FFF4F0] text-[#D94E1F]'
                          : note.accent === 'calibrated'
                            ? 'bg-[#EEFDF3] text-[#15803D]'
                            : 'bg-[#F4F4F0] text-[#71717A]'
                      }`}
                    >
                      {isEn ? note.tagEn : note.tagZh}
                    </span>
                    <span className="text-[#27272A] leading-relaxed">
                      {isEn ? note.textEn : note.textZh}
                    </span>
                  </div>
                  {note.deleteTarget && (
                    <button
                      type="button"
                      disabled={deletingNoteId === note.id}
                      onClick={() => handleDeleteImpression(note)}
                      aria-label={pick('忘掉这条印象', 'Forget this note')}
                      className="text-[#A1A1AA] hover:text-[#B42318] transition-colors px-1 leading-none text-sm shrink-0 disabled:opacity-40"
                    >
                      ×
                    </button>
                  )}
                </div>
              ))}
            </div>
          ) : null}

          {addingNote ? (
            <form onSubmit={handleAddImpression} className="flex items-center gap-2">
              <input
                type="text"
                autoFocus
                value={newNoteText}
                onChange={(e) => setNewNoteText(e.target.value)}
                placeholder={pick(
                  '如：周三固定练腿 / 周中 19–21 点骑台子 / 右膝敏感',
                  'e.g. Lift Wednesdays / weekday rides end 9pm / sensitive right knee'
                )}
                className="flex-1 min-w-0 h-8.5 px-3 rounded-xl bg-white text-[#18181B] text-xs focus:outline-none focus:ring-1 focus:ring-[#18181B]/20"
              />
              <button
                type="submit"
                disabled={savingNote || !newNoteText.trim()}
                className="btn-primary h-8.5 px-3.5 rounded-xl text-xs font-medium shrink-0 disabled:opacity-45"
              >
                {savingNote ? pick('保存中…', 'Saving…') : pick('保存', 'Save')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setAddingNote(false);
                  setNewNoteText('');
                }}
                className="h-8.5 px-2 text-xs text-[#71717A] hover:text-[#18181B] shrink-0"
              >
                {pick('取消', 'Cancel')}
              </button>
            </form>
          ) : (
            <div className="pt-0.5">
              <button
                type="button"
                onClick={() => setAddingNote(true)}
                className="btn-surface h-8 px-3 rounded-xl text-xs font-medium text-[#52525B] hover:text-[#18181B]"
              >
                {pick('+ 印象', '+ Note')}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Single Top Context Slot: Either First-Sync Takeover OR Opening Message (auto-compacts once chatting!) */}
      {showOnboardingCard ? (
        <div className="rounded-2xl bg-[#F7F7F5] px-4 py-3.5 space-y-2.5 border border-[#ECECE7]">
          {takeoverConfirm ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="inline-flex items-center gap-1.5 font-semibold text-[#15803D]">
                  <span>✓</span>
                  <span>{pick('已按你的目标配好训练与饮食', 'Training & nutrition configured')}</span>
                </span>
                <button
                  type="button"
                  onClick={() => setTakeoverConfirm(null)}
                  className="text-[#A1A1AA] hover:text-[#18181B] text-xs leading-none"
                >
                  ×
                </button>
              </div>
              <p className="text-xs sm:text-[13px] text-[#18181B] leading-relaxed">{takeoverConfirm.replyText}</p>
              <div className="flex flex-wrap items-center gap-2">
                {takeoverConfirm.recommendedWorkout && (
                  <button
                    type="button"
                    disabled={schedulingId === takeoverConfirm.recommendedWorkout.id}
                    onClick={() =>
                      handleScheduleInline(
                        takeoverConfirm.recommendedWorkout!,
                        takeoverConfirm.recommendedTargetDate
                      )
                    }
                    className="btn-primary h-7.5 px-3 rounded-[9px] text-xs font-medium max-w-full truncate disabled:opacity-50"
                  >
                    {scheduledNotice[takeoverConfirm.recommendedWorkout.id]
                      ? scheduledNotice[takeoverConfirm.recommendedWorkout.id]
                      : schedulingId === takeoverConfirm.recommendedWorkout.id
                        ? pick('排课中…', 'Scheduling…')
                        : pick(
                            `排入明天日历：${localizeWorkoutName(takeoverConfirm.recommendedWorkout.name, locale)}`,
                            `Schedule tomorrow: ${localizeWorkoutName(takeoverConfirm.recommendedWorkout.name, locale)}`
                          )}
                  </button>
                )}
                {takeoverConfirm.focus === 'watts_safe_fat_loss' && onGoNutrition && (
                  <button
                    type="button"
                    onClick={onGoNutrition}
                    className="btn-surface h-7.5 px-3 rounded-[9px] text-xs font-medium"
                  >
                    {pick('看今日碳/蛋/脂预算 →', 'View today’s macros →')}
                  </button>
                )}
                {takeoverConfirm.focus === 'race_prep' && onGoPlan && (
                  <button
                    type="button"
                    onClick={onGoPlan}
                    className="btn-primary h-7.5 px-3 rounded-[9px] text-xs font-medium"
                  >
                    {pick('去定制赛事周期计划 →', 'Build Race Plan →')}
                  </button>
                )}
              </div>
            </div>
          ) : firstSyncDiagnosis ? (
            <>
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="inline-flex items-center gap-1.5 font-semibold text-[#D94E1F]">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F]" />
                  <span>{isEn ? firstSyncDiagnosis.eyebrowEn : firstSyncDiagnosis.eyebrowZh}</span>
                </span>
                <button
                  type="button"
                  disabled={Boolean(applyingTakeover)}
                  onClick={() => handleOnboardingTakeover('dismiss')}
                  className="text-[11px] text-[#A1A1AA] hover:text-[#52525B]"
                >
                  {pick('稍后自己设', 'Dismiss')}
                </button>
              </div>
              <p className="text-[13px] text-[#18181B] leading-relaxed">
                {isEn ? firstSyncDiagnosis.diagnosisEn : firstSyncDiagnosis.diagnosisZh}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                {firstSyncDiagnosis.options.map((opt) => {
                  const busy = applyingTakeover === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      disabled={Boolean(applyingTakeover)}
                      onClick={() => handleOnboardingTakeover(opt.id)}
                      className="inline-flex items-baseline gap-1.5 rounded-xl bg-white hover:bg-[#FCFCFA] px-3 py-2 border border-[#E5E4DF] hover:border-[#18181B]/40 transition-all disabled:opacity-55"
                    >
                      <span className="text-xs font-semibold text-[#18181B]">
                        {busy ? pick('配置中…', 'Setting up…') : isEn ? opt.labelEn : opt.labelZh}
                      </span>
                      <span className="text-[11px] text-[#8A8A93]">
                        {isEn ? opt.subEn : opt.subZh}
                      </span>
                    </button>
                  );
                })}
              </div>
            </>
          ) : null}
        </div>
      ) : hasActiveThread ? (
        /* Compact 1-Row Status + Leg-Feel Bar when Chat Thread is Expanded (prevents vertical bloat!) */
        <div className="rounded-xl bg-[#F7F7F5] px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="inline-flex items-center gap-1.5 text-[11px] text-[#71717A] num-tabular min-w-0 truncate">
            <span
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                openingHook.hookCase === 'recent_ride' ? 'bg-[#22C55E]' : 'bg-[#D94E1F]'
              }`}
            />
            <span className="truncate">
              {openingHook.eyebrow}
              {openingHook.latestRide ? ` · ${openingHook.latestRide.name}` : ''}
            </span>
          </span>
          {openingHook.hookCase === 'recent_ride' && openingHook.latestRide && (() => {
            const ride = openingHook.latestRide;
            const currentFeel: 'fresh' | 'normal' | 'heavy' | null =
              ride.subjectiveFeel ||
              (typeof ride.feel === 'number'
                ? ride.feel <= 2
                  ? 'fresh'
                  : ride.feel >= 4
                    ? 'heavy'
                    : 'normal'
                : null);
            return (
              <div className="inline-flex items-center gap-1 shrink-0">
                <span className="text-[11px] text-[#8A8A93] mr-0.5">{pick('腿感', 'Feel')}</span>
                {(
                  [
                    { id: 'fresh', zh: '轻松', en: 'Fresh' },
                    { id: 'normal', zh: '刚好', en: 'Solid' },
                    { id: 'heavy', zh: '偏沉', en: 'Heavy' },
                  ] as const
                ).map((opt) => {
                  const selected = currentFeel === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      disabled={Boolean(savingFeel)}
                      onClick={() => handleQuickFeelCheckin(ride, opt.id)}
                      className={`px-2 py-0.5 rounded-md text-[11px] font-medium transition-colors ${
                        selected
                          ? opt.id === 'heavy'
                            ? 'bg-[#D94E1F] text-white'
                            : 'bg-[#18181B] text-white'
                          : 'bg-white text-[#52525B] hover:text-[#18181B]'
                      }`}
                    >
                      {isEn ? opt.en : opt.zh}
                      {selected ? ' ✓' : ''}
                    </button>
                  );
                })}
              </div>
            );
          })()}
        </div>
      ) : (
        /* Full Proactive Opening Message (shown ONLY before chat thread starts) */
        <div className="rounded-2xl bg-[#F7F7F5] px-4 py-3.5 space-y-2">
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
          <p className="text-[13px] sm:text-sm text-[#18181B] leading-relaxed">
            {openingHook.message}
          </p>

          {/* 1-Second Post-Ride Subjective Leg Feel Check-In */}
          {openingHook.hookCase === 'recent_ride' && openingHook.latestRide && (() => {
            const ride = openingHook.latestRide;
            const currentFeel: 'fresh' | 'normal' | 'heavy' | null =
              ride.subjectiveFeel ||
              (typeof ride.feel === 'number'
                ? ride.feel <= 2
                  ? 'fresh'
                  : ride.feel >= 4
                    ? 'heavy'
                    : 'normal'
                : null);
            const FEEL_OPTIONS: Array<{
              id: 'fresh' | 'normal' | 'heavy';
              labelZh: string;
              labelEn: string;
            }> = [
              { id: 'fresh', labelZh: '轻松', labelEn: 'Fresh' },
              { id: 'normal', labelZh: '刚好', labelEn: 'Solid' },
              { id: 'heavy', labelZh: '偏沉', labelEn: 'Heavy' },
            ];
            return (
              <div className="pt-2 border-t border-[#ECECE7] space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] text-[#71717A]">
                    {currentFeel
                      ? pick(
                          `这场骑完腿感已记${ride.rpe ? ` · RPE ${ride.rpe}` : ''}：`,
                          `Logged feel${ride.rpe ? ` · RPE ${ride.rpe}` : ''}:`
                        )
                      : pick('顺手记一下今天骑完的腿感：', 'Quick post-ride leg feel:')}
                  </span>
                  <div className="flex items-center gap-1.5">
                    {FEEL_OPTIONS.map((opt) => {
                      const selected = currentFeel === opt.id;
                      const busy = savingFeel === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          disabled={Boolean(savingFeel)}
                          onClick={() => handleQuickFeelCheckin(ride, opt.id)}
                          className={`px-2.5 py-0.5 rounded-lg text-[11px] font-medium transition-colors disabled:opacity-50 ${
                            selected
                              ? opt.id === 'heavy'
                                ? 'bg-[#D94E1F] text-white'
                                : 'bg-[#18181B] text-white'
                              : 'bg-white text-[#52525B] hover:text-[#18181B]'
                          }`}
                        >
                          {busy ? '…' : `${isEn ? opt.labelEn : opt.labelZh}${selected ? ' ✓' : ''}`}
                        </button>
                      );
                    })}
                  </div>
                </div>
                {feelEcho && feelEcho.activityId === ride.id && (
                  <p className="text-[11px] text-[#15803D] leading-relaxed">{feelEcho.text}</p>
                )}
              </div>
            );
          })()}
        </div>
      )}

      {/* 3 Context-Aware 1-Tap Starter Chips (shown only before chat thread expands) */}
      {!hasActiveThread && !showOnboardingCard && (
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
      )}

      {/* Zero-Noise In-App Smart Supplement Micro-Reminder (hidden during active chat or onboarding to prevent bloat) */}
      {!hasActiveThread &&
        !showOnboardingCard &&
        ((!reminderSnoozedToday && pendingMicroReminders.length > 0) || reminderDoneToast) && (
        <div className="rounded-xl bg-[#F7F7F5] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#71717A] shrink-0">
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  reminderDoneToast && pendingMicroReminders.length === 0
                    ? 'bg-[#22C55E]'
                    : 'bg-[#D94E1F]'
                }`}
              />
              {pendingMicroReminders.length > 0
                ? pick('今日补剂提醒', 'Supplement Nudge')
                : pick('补剂已打卡', 'Supplement Logged')}
            </span>
            {!reminderSnoozedToday &&
              pendingMicroReminders.map((item) => {
                const busy = checkingReminderKey === item.key;
                return (
                  <button
                    key={item.key}
                    type="button"
                    disabled={Boolean(checkingReminderKey)}
                    onClick={() => void handleQuickMicroReminderTap(item)}
                    title={isEn ? item.reasonEn : item.reasonZh}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white hover:bg-[#EFEFEA] text-[#18181B] text-[11px] font-medium transition-colors num-tabular disabled:opacity-50"
                  >
                    <span className="text-[#D94E1F] font-semibold">{busy ? '…' : '+'}</span>
                    <span>{isEn ? item.labelEn : item.labelZh}</span>
                    <span className="text-[#8A8A93]">
                      {isEn ? item.defaultAmtEn : item.defaultAmtZh}
                    </span>
                  </button>
                );
              })}
            {reminderDoneToast && (
              <span className="text-[11px] font-medium text-[#15803D]">
                ✓ {reminderDoneToast}
              </span>
            )}
          </div>
          {!reminderSnoozedToday && pendingMicroReminders.length > 0 && (
            <button
              type="button"
              onClick={handleSnoozeRemindersToday}
              className="text-[11px] text-[#A1A1AA] hover:text-[#52525B] transition-colors shrink-0"
              title={pick('今天不再提示（可在营养页随时打卡或管理提醒）', 'Hide for today')}
            >
              {pick('今日忽略', 'Dismiss today')}
            </button>
          )}
        </div>
      )}

      {/* 7-Day Effort, Training Wins & Emotional Payoff Strip (shown only before chat thread expands; moves to header pill during chat) */}
      {!showOnboardingCard &&
        !hasActiveThread &&
        nutritionToday?.weeklyPayoff &&
        (nutritionToday.weeklyPayoff.activeRecordDays7d >= 1 ||
          nutritionToday.weeklyPayoff.rides7d >= 1) && (() => {
          const p = nutritionToday.weeklyPayoff;
          const affirm = isEn ? p.coachAffirmationEn : p.coachAffirmationZh;
          if (!affirm) return null;
          return (
            <div className="rounded-xl bg-[#F7F7F5] px-3.5 py-2.5 space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <div className="flex items-center gap-2 min-w-0 flex-wrap">
                  <span
                    className={`px-2 py-0.5 rounded-md font-semibold num-tabular shrink-0 ${
                      p.unlocked5d
                        ? 'bg-[#EEFDF3] text-[#15803D]'
                        : p.activeRecordDays7d === 0
                          ? 'bg-[#FFF6ED] text-[#C2410C]'
                          : 'bg-white text-[#52525B]'
                    }`}
                  >
                    {p.unlocked5d
                      ? pick('✓ 本周吃练兑现', '✓ Weekly Payoff')
                      : p.activeRecordDays7d === 0
                        ? pick('✦ 本周训练高光', '✦ Training Highlight')
                        : pick(`${p.activeRecordDays7d}/5 天吃练进度`, `${p.activeRecordDays7d}/5d streak`)}
                  </span>
                  <span className="text-[#52525B] font-medium num-tabular">
                    {isEn ? p.headlineEn : p.headlineZh}
                  </span>
                </div>
                {p.activeRecordDays7d > 0 && (
                  <div className="inline-flex items-center gap-1 shrink-0" aria-hidden="true">
                    {[1, 2, 3, 4, 5].map((step) => (
                      <span
                        key={step}
                        className={`w-1.5 h-1.5 rounded-full ${
                          step <= p.activeRecordDays7d
                            ? p.unlocked5d
                              ? 'bg-[#15803D]'
                              : 'bg-[#18181B]'
                            : 'bg-[#D4D4D8]'
                        }`}
                      />
                    ))}
                  </div>
                )}
              </div>
              <p className="text-xs text-[#3F3F46] leading-relaxed line-clamp-2">{affirm}</p>
            </div>
          );
        })()}

      {/* Lightweight Inline Chat Thread (capped at 220-240px so card never bloats Dashboard!) */}
      {(messages.length > 0 || sending) && (
        <div
          ref={threadRef}
          role="log"
          aria-live="polite"
          aria-relevant="additions text"
          className="max-h-[220px] sm:max-h-[240px] overflow-y-auto space-y-2.5 pt-0.5 pr-1"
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
                      {pick('今日 2 次免费私教对话已用完', 'Today’s 2 free coach turns used')}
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
            const strength = msg.loggedStrength;
            const micro = msg.loggedMicronutrients;
            const recWorkout = msg.recommendedWorkout;
            return (
              <div key={msg.id} className="flex justify-start">
                <div className="max-w-[95%] sm:max-w-[88%] rounded-2xl rounded-tl-md bg-[#F7F7F5] text-[#18181B] px-4 py-3 space-y-2.5">
                  <p className="text-[13px] leading-relaxed text-[#27272A] whitespace-pre-line">
                    {msg.content}
                  </p>

                  {/* 1-Sentence Auto-Logged Meal Confirmation Badge */}
                  {meal && (() => {
                    const mealItems = resolveLoggedMealItems(meal);
                    const unsavedItems = mealItems.filter(
                      (it) =>
                        !existingCustomFoodKeys.has(
                          normalizeFoodNameKey(buildCustomFoodPayloadFromItem(it).name)
                        )
                    );
                    const allSaved = mealItems.length > 0 && unsavedItems.length === 0;
                    const isSingleItem = mealItems.length === 1;
                    const isExpanded = expandedFoodSaveMealId === meal.mealId;
                    const isSavingSingle =
                      isSingleItem &&
                      savingFoodKey ===
                        `${meal.mealId}:${normalizeFoodNameKey(
                          buildCustomFoodPayloadFromItem(mealItems[0]).name
                        )}`;
                    return (
                      <div className="rounded-xl bg-white px-3 py-2 space-y-2 text-xs">
                        {meal.undone ? (
                          <span className="text-[#A1A1AA]">
                            {pick('已撤销该餐记录', 'Meal entry undone')}
                          </span>
                        ) : (
                          <>
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2 min-w-0 flex-wrap num-tabular">
                                <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E] shrink-0" />
                                <span className="font-medium text-[#18181B]">
                                  {isEn
                                    ? `Logged · ~${meal.totalKcal} kcal · C ${meal.carbG}g · P ${meal.proteinG}g`
                                    : `已自动记入今日营养 · ~${meal.totalKcal} kcal · 碳水 ${meal.carbG}g · 蛋白 ${meal.proteinG}g`}
                                </span>
                              </div>
                              <div className="flex items-center gap-3 shrink-0">
                                {mealItems.length > 0 &&
                                  (allSaved ? (
                                    <span className="text-[#15803D] font-medium">
                                      {pick('✓ 已存食物库', '✓ Saved')}
                                    </span>
                                  ) : (
                                    <button
                                      type="button"
                                      disabled={Boolean(savingFoodKey)}
                                      onClick={() => {
                                        if (isSingleItem) {
                                          void handleQuickSaveFoodItem(mealItems[0], meal.mealId);
                                        } else {
                                          setExpandedFoodSaveMealId(isExpanded ? null : meal.mealId);
                                        }
                                      }}
                                      className="text-[#D94E1F] hover:opacity-80 font-medium transition-opacity disabled:opacity-50"
                                      title={pick(
                                        '存入我的自定义食物库，下次输入自动精准匹配并可一键记餐',
                                        'Save to your Custom Food Library for exact future auto-matching'
                                      )}
                                    >
                                      {isSavingSingle
                                        ? pick('存入中…', 'Saving…')
                                        : isExpanded
                                          ? pick('收起', 'Hide')
                                          : pick('+ 存食物库', '+ Save Food')}
                                    </button>
                                  ))}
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
                            </div>

                            {!isSingleItem && isExpanded && (
                              <div className="pt-2 border-t border-[#F2F2EE] flex flex-wrap items-center gap-1.5">
                                {mealItems.map((it, idx) => {
                                  const payload = buildCustomFoodPayloadFromItem(it);
                                  const nameKey = normalizeFoodNameKey(payload.name);
                                  const alreadySaved = existingCustomFoodKeys.has(nameKey);
                                  const itemBusy =
                                    savingFoodKey === `${meal.mealId}:${nameKey}` ||
                                    savingFoodKey === `${meal.mealId}:__all__`;
                                  return alreadySaved ? (
                                    <span
                                      key={`${nameKey}_${idx}`}
                                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#EEFDF3] text-[#15803D] text-[11px] font-medium num-tabular"
                                    >
                                      <span>✓ {payload.name}</span>
                                      <span className="text-[#15803D]/75">/{payload.unit}</span>
                                    </span>
                                  ) : (
                                    <button
                                      key={`${nameKey}_${idx}`}
                                      type="button"
                                      disabled={Boolean(savingFoodKey)}
                                      onClick={() => void handleQuickSaveFoodItem(it, meal.mealId)}
                                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#F7F7F5] hover:bg-[#EFEFEA] text-[#18181B] text-[11px] transition-colors num-tabular disabled:opacity-50"
                                    >
                                      <span className="text-[#D94E1F] font-semibold">
                                        {itemBusy ? '…' : '+'}
                                      </span>
                                      <span className="font-medium">{payload.name}</span>
                                      <span className="text-[#71717A]">
                                        /{payload.unit} · {payload.kcal}kcal
                                      </span>
                                    </button>
                                  );
                                })}
                                {unsavedItems.length > 1 && (
                                  <button
                                    type="button"
                                    disabled={Boolean(savingFoodKey)}
                                    onClick={() =>
                                      void handleQuickSaveAllMealItems(mealItems, meal.mealId)
                                    }
                                    className="px-2.5 py-1 rounded-lg text-[11px] font-medium text-[#D94E1F] hover:bg-[#FFF6F2] transition-colors disabled:opacity-50"
                                  >
                                    {savingFoodKey === `${meal.mealId}:__all__`
                                      ? pick('存入中…', 'Saving…')
                                      : pick('全部存入', 'Save all')}
                                  </button>
                                )}
                              </div>
                            )}
                          </>
                        )}
                      </div>
                    );
                  })()}

                  {/* 1-Sentence Auto-Logged Strength Confirmation Badge */}
                  {strength && (
                    <div className="rounded-xl bg-white px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                      {strength.undone ? (
                        <span className="text-[#A1A1AA]">
                          {pick('已撤销该力量记录', 'Strength entry undone')}
                        </span>
                      ) : (
                        <>
                          <div className="flex items-center gap-2 min-w-0 flex-wrap num-tabular">
                            <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] shrink-0" />
                            <span className="font-medium text-[#18181B]">
                              {isEn
                                ? `Logged ${strength.date === todayYmd ? 'today' : strength.date.slice(5)} · ${strength.name} (${strength.durationMin}m) · +${strength.bonusProteinG}g P`
                                : `已记入${strength.date === todayYmd ? '今日' : strength.date.slice(5)}力量 · ${strength.name} ${strength.durationMin}m · 蛋白+${strength.bonusProteinG}g / 热量+${strength.bonusKcal} kcal`}
                            </span>
                          </div>
                          <div className="flex items-center gap-3 shrink-0">
                            {onGoCalendar && (
                              <button
                                type="button"
                                onClick={onGoCalendar}
                                className="text-[#18181B] hover:text-[#D94E1F] font-medium transition-colors"
                              >
                                {pick('日历 →', 'Calendar →')}
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={undoingStrengthId === strength.strengthId}
                              onClick={() =>
                                handleUndoStrength(msg.id, strength.strengthId, strength.date)
                              }
                              className="text-[#71717A] hover:text-[#B42318] transition-colors disabled:opacity-50"
                            >
                              {undoingStrengthId === strength.strengthId
                                ? pick('撤销中…', 'Undoing…')
                                : pick('撤销', 'Undo')}
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  )}

                  {/* 1-Sentence Auto-Logged Micronutrients / Supplements Confirmation Badge */}
                  {micro && micro.entries.length > 0 && (
                    <div className="rounded-xl bg-white px-3 py-2 space-y-1 text-xs">
                      {micro.undone ? (
                        <span className="text-[#A1A1AA]">
                          {pick('已撤销该补剂记录', 'Micronutrient log undone')}
                        </span>
                      ) : (
                        <>
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0 flex-wrap num-tabular">
                              <span className="w-1.5 h-1.5 rounded-full bg-[#18181B] shrink-0" />
                              <span className="font-medium text-[#18181B]">
                                {isEn ? 'Logged supplements · ' : '已记入今日微量元素 · '}
                                {micro.entries.map((e) => `${e.label} ${e.amountText}`).join(' · ')}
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
                                disabled={undoingMicroMsgId === msg.id}
                                onClick={() =>
                                  handleUndoMicronutrients(
                                    msg.id,
                                    micro.entries.map((e) => e.id),
                                    micro.date
                                  )
                                }
                                className="text-[#71717A] hover:text-[#B42318] transition-colors disabled:opacity-50"
                              >
                                {undoingMicroMsgId === msg.id
                                  ? pick('撤销中…', 'Undoing…')
                                  : pick('撤销', 'Undo')}
                              </button>
                            </div>
                          </div>
                          {micro.warningHint && (
                            <div className="text-[11px] text-[#C2410C] leading-snug pl-3.5">
                              {micro.warningHint}
                            </div>
                          )}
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
                      {msg.memorySavedSummaries && msg.memorySavedSummaries.length > 0
                        ? `${pick('✓ 已记住：', '✓ Remembered: ')}${msg.memorySavedSummaries.slice(0, 2).join(' · ')}`
                        : pick('✓ 已更新长期训练记忆', '✓ Saved to your training memory')}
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
                analytics.track('coach_chat_meal_sample_click');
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
                  '聊聊状态，或说一句吃了啥 / 练了力量 / 吃了肌酸电解质自动记录…',
                  'Ask your coach, or log a meal, strength, or supplement in one sentence…'
                )
          }
          aria-label={pick('向今日私教提问或一句话记餐', 'Message Daily Coach or log a meal')}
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
