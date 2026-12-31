import { useCallback, useEffect, useRef, useState } from 'react';
import { apiClient } from '../../services/apiClient';
import { analytics } from '../../services/analytics';
import { useI18n } from '../../i18n';
import { writeFuelPantry } from '../../utils/multiGelPlanner';
import type { CoachOpeningChip, CoachOpeningHook } from '../../utils/coachOpeningHook';
import type {
  CoachBrainState,
  CoachChatMessage,
  CoachChatQuota,
  CoachMemoryProfile,
  DailyNutritionDashboard,
  StrengthActivityRecord,
} from '../../types';

const QUICK_MEAL_HINT_RE =
  /(?:刚刚?|刚才|今天|早上|中午|晚上|早餐|午饭|晚餐|练后|骑完|加餐|breakfast|lunch|dinner|post[- ]?ride|snack)?\s*(?:吃了|喝了|ate|had|drank|:\s*)/i;

export interface UseCoachChatSessionParams {
  profileId: string;
  isPro: boolean;
  todayYmd: string;
  hookCase: CoachOpeningHook['hookCase'];
  onGoConnect?: () => void;
  onNutritionUpdated?: (dashboard: DailyNutritionDashboard) => void;
  onCalendarChanged?: () => void;
  onStrengthActivitiesUpdated?: (items: StrengthActivityRecord[]) => void;
  onBrainUpdated?: (brain: CoachBrainState) => void;
  onMemoryUpdated?: (mem: CoachMemoryProfile) => void;
}

export function useCoachChatSession({
  profileId,
  isPro,
  todayYmd,
  hookCase,
  onGoConnect,
  onNutritionUpdated,
  onCalendarChanged,
  onStrengthActivitiesUpdated,
  onBrainUpdated,
  onMemoryUpdated,
}: UseCoachChatSessionParams) {
  const { pick } = useI18n();
  const inputRef = useRef<HTMLInputElement>(null);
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

  // Hydrate today's persisted chat messages & daily quota
  useEffect(() => {
    let cancelled = false;
    apiClient
      .getCoachChatStatus(todayYmd)
      .then((res) => {
        if (cancelled) return;
        setMessages((prev) => {
          const next = Array.isArray(res.messages) ? res.messages : [];
          return isPro
            ? next.filter((m) => !m.proGateCard)
            : next.length > 0
              ? next
              : prev.filter((m) => m.proGateCard);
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
  }, [profileId, todayYmd, isPro]);

  const replaceSessionState = useCallback(
    (nextMessages: CoachChatMessage[], nextQuota: CoachChatQuota) => {
      setMessages(nextMessages);
      setQuota(nextQuota);
    },
    []
  );

  const appendProLockCard = useCallback(
    (trigger: 'input' | 'chip' | 'server_gate', used = quota.used, limit = quota.limit) => {
      analytics.track('coach_chat_pro_lock', {
        used,
        limit,
        hookCase,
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
    },
    [hookCase, quota.limit, quota.used]
  );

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
        hookCase,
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
        if (res.strengthActivities) {
          onStrengthActivitiesUpdated?.(res.strengthActivities);
        }
        onCalendarChanged?.();
      }
      if (res.loggedMicronutrients?.entries?.length) {
        analytics.track('coach_chat_micronutrient_autolog', {
          count: res.loggedMicronutrients.entries.length,
          keys: res.loggedMicronutrients.entries.map((e) => e.key),
          action: 'log',
        });
      }
      if (
        res.scheduledCalendar &&
        (res.scheduledCalendar.addedItems.length > 0 ||
          res.scheduledCalendar.clearedDates.length > 0)
      ) {
        analytics.track('coach_chat_calendar_autolog', {
          addedCount: res.scheduledCalendar.addedItems.length,
          clearedCount: res.scheduledCalendar.clearedDates.length,
          action: 'schedule',
        });
        onCalendarChanged?.();
      }
      if (Array.isArray(res.customFuelPantry)) {
        writeFuelPantry(res.customFuelPantry);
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
        setMessages((prev) => prev.filter((m) => m.id !== optimisticUserMsg.id));
        if (source === 'input') setInputText(clean);
        appendProLockCard('server_gate', quota.limit, quota.limit);
      } else {
        analytics.track('coach_chat_send', {
          hookCase,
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
            pick(
              '私教回复暂时开小差了，请稍后再试',
              'Coach couldn’t respond right now. Please try again.'
            )
        );
      }
    } finally {
      setSending(false);
    }
  };

  const handleChipClick = (chip: CoachOpeningChip) => {
    analytics.track('coach_chat_chip_click', {
      chipId: chip.id,
      hookCase,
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

  const selectMealSample = (sample: string) => {
    analytics.track('coach_chat_meal_sample_click');
    setInputText(sample);
    inputRef.current?.focus();
  };

  const sendPrompt = useCallback(
    (prompt: string, chipId: string) => {
      void sendMessage(prompt, { source: 'chip', chipId });
    },
    // sendMessage closes over current quota/messages/sending state per render
    [sendMessage]
  );

  return {
    inputRef,
    messages,
    quota,
    inputText,
    setInputText,
    mealInputMode,
    mealPlaceholder,
    sending,
    error,
    setError,
    hasActiveThread: messages.length > 0 || sending,
    freeQuotaExhausted: !isPro && quota.remaining <= 0,
    replaceSessionState,
    handleChipClick,
    handleFormSubmit,
    selectMealSample,
    sendPrompt,
  };
}
