import { useCallback, useEffect, useRef, useState } from 'react';
import { apiClient } from '../../services/apiClient';
import { analytics } from '../../services/analytics';
import { offlineCache } from '../../services/offlineCache';
import { checkForAppUpdate, notifyServerAppEntry } from '../../utils/appVersionGuard';
import { useI18n } from '../../i18n';
import { writeFuelPantry } from '../../utils/fuelPantryStorage';
import type { CoachOpeningChip, CoachOpeningHook } from '../../utils/coachOpeningHook';
import type {
  AthleteProfile,
  CoachBrainState,
  CoachChatMessage,
  CoachChatQuota,
  CoachMemoryProfile,
  CoachReplyChoiceOption,
  CrossSportActivityRecord,
  DailyNutritionDashboard,
  StrengthActivityRecord,
  TrainingPlan,
} from '../../types';

const QUICK_MEAL_HINT_RE =
  /(?:刚刚?|刚才|今天|早上|中午|晚上|早餐|午饭|晚餐|练后|骑完|加餐|breakfast|lunch|dinner|post[- ]?ride|snack)?\s*(?:吃了|喝了|ate|had|drank|:\s*)/i;

export interface CoachChatTodaySnapshot {
  date: string;
  messages: CoachChatMessage[];
  quota: CoachChatQuota;
}

function buildChatSnapshotSignature(date: string, messages: CoachChatMessage[]): string {
  if (!messages.length) return `${date}:0`;
  return `${date}:${messages.length}:${messages
    .map(
      (m) =>
        `${m.id}_${m.coachReaction || ''}_${m.userReactionEchoed ? 1 : 0}_${
          m.userFeedback?.rating || ''
        }_${m.userFeedback?.reason || ''}_${
          m.loggedMeal?.undone ? 1 : 0
        }_${m.scheduledCalendar?.undone ? 1 : 0}_${m.loggedStrength?.undone ? 1 : 0}_${
          m.loggedCrossSport?.undone ? 1 : 0
        }_${
          m.loggedMicronutrients?.undone ? 1 : 0
        }_${m.savedCustomFood ? 1 : 0}`
    )
    .join('|')}`;
}

function isServerMessageId(id: string): boolean {
  return Boolean(id && !id.startsWith('cc_tmp_') && !id.startsWith('cc_lock_'));
}

export interface UseCoachChatSessionParams {
  profileId: string;
  isPro: boolean;
  todayYmd: string;
  hookCase: CoachOpeningHook['hookCase'];
  initialCoachChat?: CoachChatTodaySnapshot | null;
  stateHydratedFromNetwork?: boolean;
  onGoConnect?: () => void;
  onNutritionUpdated?: (dashboard: DailyNutritionDashboard) => void;
  onCoachChatUpdated?: (snapshot: CoachChatTodaySnapshot) => void;
  onCalendarChanged?: () => void;
  onStrengthActivitiesUpdated?: (items: StrengthActivityRecord[]) => void;
  onCrossSportActivitiesUpdated?: (items: CrossSportActivityRecord[]) => void;
  onBrainUpdated?: (brain: CoachBrainState) => void;
  onMemoryUpdated?: (mem: CoachMemoryProfile) => void;
  onProfileUpdated?: (profile: AthleteProfile) => void;
  onPlanUpdated?: (plan: TrainingPlan) => void;
}

export function useCoachChatSession({
  profileId,
  isPro,
  todayYmd,
  hookCase,
  initialCoachChat = null,
  stateHydratedFromNetwork = false,
  onGoConnect,
  onNutritionUpdated,
  onCoachChatUpdated,
  onCalendarChanged,
  onStrengthActivitiesUpdated,
  onCrossSportActivitiesUpdated,
  onBrainUpdated,
  onMemoryUpdated,
  onProfileUpdated,
  onPlanUpdated,
}: UseCoachChatSessionParams) {
  const { pick } = useI18n();
  const inputRef = useRef<HTMLInputElement>(null);
  const localMsgSeqRef = useRef(0);
  const sessionScopeRef = useRef(`${profileId}:${todayYmd}`);
  const sendingRef = useRef(false);

  const readSyncSnapshot = useCallback((): {
    messages: CoachChatMessage[];
    quota: CoachChatQuota;
  } | null => {
    if (initialCoachChat?.date === todayYmd && Array.isArray(initialCoachChat.messages)) {
      return {
        messages: isPro
          ? initialCoachChat.messages.filter((m) => !m.proGateCard)
          : initialCoachChat.messages,
        quota: initialCoachChat.quota,
      };
    }
    const cached = offlineCache.readCoachChatSync(profileId, todayYmd);
    if (cached && Array.isArray(cached.messages)) {
      return {
        messages: isPro ? cached.messages.filter((m) => !m.proGateCard) : cached.messages,
        quota: cached.quota || {
          used: 0,
          limit: isPro ? 30 : 2,
          remaining: isPro ? 30 : 2,
          isPro,
          date: todayYmd,
        },
      };
    }
    return null;
  }, [initialCoachChat, isPro, profileId, todayYmd]);

  const initialSnapshot = readSyncSnapshot();
  const lastAppliedInitialSigRef = useRef<string>(
    initialCoachChat?.date === todayYmd && Array.isArray(initialCoachChat.messages)
      ? buildChatSnapshotSignature(
          todayYmd,
          isPro
            ? initialCoachChat.messages.filter((m) => !m.proGateCard)
            : initialCoachChat.messages
        )
      : ''
  );

  const [messages, setMessages] = useState<CoachChatMessage[]>(
    () => initialSnapshot?.messages || []
  );
  const [quota, setQuota] = useState<CoachChatQuota>(
    () =>
      initialSnapshot?.quota || {
        used: 0,
        limit: isPro ? 30 : 2,
        remaining: isPro ? 30 : 2,
        isPro,
        date: todayYmd,
      }
  );
  const [inputText, setInputText] = useState('');
  const [inputFocusMode, setInputFocusMode] = useState<'none' | 'meal' | 'strength'>('none');
  const [inputPlaceholder, setInputPlaceholder] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Sync when /api/state delivers a genuinely NEW coachChatToday snapshot or when account/date rolls over.
  // CRITICAL: Do NOT depend on `sending`! Including `sending` caused `setSending(false)` in `finally`
  // to re-run this effect with a stale `initialCoachChat` prop and wipe out the just-completed chat turn!
  useEffect(() => {
    const scopeKey = `${profileId}:${todayYmd}`;
    const scopeChanged = sessionScopeRef.current !== scopeKey;
    sessionScopeRef.current = scopeKey;

    if (initialCoachChat?.date === todayYmd && Array.isArray(initialCoachChat.messages)) {
      const cleanNext = isPro
        ? initialCoachChat.messages.filter((m) => !m.proGateCard)
        : initialCoachChat.messages;
      const incomingSig = buildChatSnapshotSignature(todayYmd, cleanNext);

      if (!scopeChanged && incomingSig === lastAppliedInitialSigRef.current) {
        return;
      }
      if (sendingRef.current && !scopeChanged) {
        return;
      }

      setMessages((prev) => {
        if (!scopeChanged) {
          // Guard against an older in-flight GET /api/state response overwriting newer POST /api/coach/chat turns
          const prevServerIds = prev.filter((m) => isServerMessageId(m.id)).map((m) => m.id);
          if (
            prevServerIds.length > cleanNext.length &&
            cleanNext.every((m) => prevServerIds.includes(m.id))
          ) {
            return prev;
          }
        }
        lastAppliedInitialSigRef.current = incomingSig;
        offlineCache.saveCoachChat(profileId, todayYmd, cleanNext, initialCoachChat.quota);
        return !isPro && cleanNext.length === 0 ? prev.filter((m) => m.proGateCard) : cleanNext;
      });
      setQuota((prevQuota) =>
        !scopeChanged && prevQuota.date === todayYmd && prevQuota.used > initialCoachChat.quota.used
          ? prevQuota
          : initialCoachChat.quota
      );
      return;
    }

    if (scopeChanged) {
      lastAppliedInitialSigRef.current = '';
      setInputFocusMode('none');
      setInputPlaceholder(null);
      const cached = offlineCache.readCoachChatSync(profileId, todayYmd);
      if (cached) {
        setMessages(isPro ? cached.messages.filter((m) => !m.proGateCard) : cached.messages);
        if (cached.quota) setQuota(cached.quota);
      } else {
        setMessages([]);
        setQuota({
          used: 0,
          limit: isPro ? 30 : 2,
          remaining: isPro ? 30 : 2,
          isPro,
          date: todayYmd,
        });
      }
    }
  }, [profileId, todayYmd, isPro, initialCoachChat]);

  // Fallback fetch ONLY after /api/state has settled AND did not embed today's date (e.g. midnight rollover), with resilient retry
  useEffect(() => {
    if (!stateHydratedFromNetwork) {
      return;
    }
    if (initialCoachChat?.date === todayYmd && Array.isArray(initialCoachChat.messages)) {
      return;
    }
    let cancelled = false;
    let retryTimer: number | undefined;

    const loadWithRetry = (attempt: number) => {
      apiClient
        .getCoachChatStatus(todayYmd)
        .then((res) => {
          if (cancelled) return;
          const next = Array.isArray(res.messages) ? res.messages : [];
          const cleanNext = isPro ? next.filter((m) => !m.proGateCard) : next;
          setMessages((prev) =>
            !isPro && cleanNext.length === 0 ? prev.filter((m) => m.proGateCard) : cleanNext
          );
          setQuota(res.quota);
          offlineCache.saveCoachChat(profileId, todayYmd, cleanNext, res.quota);
          notifyServerAppEntry((res as { appEntry?: string | null }).appEntry);
        })
        .catch(() => {
          if (cancelled) return;
          if (attempt < 2) {
            retryTimer = window.setTimeout(
              () => loadWithRetry(attempt + 1),
              attempt === 0 ? 1500 : 3500
            );
          }
        });
    };

    loadWithRetry(0);
    return () => {
      cancelled = true;
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
    };
  }, [profileId, todayYmd, isPro, stateHydratedFromNetwork, initialCoachChat?.date]);

  const replaceSessionState = useCallback(
    (nextMessages: CoachChatMessage[], nextQuota: CoachChatQuota) => {
      const cleanNext = isPro ? nextMessages.filter((m) => !m.proGateCard) : nextMessages;
      lastAppliedInitialSigRef.current = buildChatSnapshotSignature(todayYmd, cleanNext);
      setMessages(cleanNext);
      setQuota(nextQuota);
      offlineCache.saveCoachChat(profileId, todayYmd, cleanNext, nextQuota);
      onCoachChatUpdated?.({ date: todayYmd, messages: cleanNext, quota: nextQuota });
    },
    [isPro, onCoachChatUpdated, profileId, todayYmd]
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

  const hasUserMessage = messages.some((m) => m.role === 'user');
  useEffect(() => {
    if (hasUserMessage && inputFocusMode !== 'none') {
      setInputFocusMode('none');
      setInputPlaceholder(null);
    }
  }, [hasUserMessage, inputFocusMode]);

  const sendMessage = async (
    rawText: string,
    opts?: { source?: 'chip' | 'input'; chipId?: string }
  ) => {
    const clean = rawText.trim();
    if (!clean || sending || sendingRef.current) return;
    const source = opts?.source || 'input';

    const isClientQuotaExempt = Boolean(
      opts?.chipId &&
        (opts.chipId.startsWith('choice_option_') ||
          opts.chipId === 'guide_boost_ftp' ||
          opts.chipId.startsWith('icebreaker_zero_data_'))
    );
    if (!isPro && quota.remaining <= 0 && !isClientQuotaExempt) {
      appendProLockCard(source, quota.used, quota.limit);
      return;
    }

    sendingRef.current = true;
    setSending(true);
    setError(null);
    setInputFocusMode('none');
    setInputPlaceholder(null);

    const detectedMealHint = QUICK_MEAL_HINT_RE.test(clean);
    const baselineServerIds = new Set(
      messages.filter((m) => isServerMessageId(m.id)).map((m) => m.id)
    );
    localMsgSeqRef.current += 1;
    const clientTurnId = `turn_${Date.now()}_${localMsgSeqRef.current}`;
    const optimisticUserMsg: CoachChatMessage = {
      id: `cc_tmp_${localMsgSeqRef.current}`,
      role: 'user',
      content: clean,
      createdAt: new Date().toISOString(),
    };
    setMessages((prev) => [...prev.filter((m) => !m.proGateCard), optimisticUserMsg]);
    if (source === 'input') setInputText('');

    const abortCtrl = new AbortController();
    let rescuedByFastPoll = false;
    const pollTimers: number[] = [];
    const clearPollTimers = () => {
      for (const t of pollTimers) window.clearTimeout(t);
      pollTimers.length = 0;
    };

    // Overseas cross-border anti-hang rescue: if server finished in ~2s & persisted to SQLite
    // while the cross-border POST response stream stalled, recover via lightweight GET /api/coach/chat
    const scheduleRescuePoll = (delayMs: number) => {
      const tid = window.setTimeout(() => {
        if (!sendingRef.current || rescuedByFastPoll) return;
        apiClient
          .getCoachChatStatus(todayYmd)
          .then((probe) => {
            if (!sendingRef.current || rescuedByFastPoll) return;
            const probeMsgs = Array.isArray(probe.messages) ? probe.messages : [];
            const newlyPersisted = probeMsgs.filter(
              (m) => isServerMessageId(m.id) && !baselineServerIds.has(m.id)
            );
            const hasMatchingUser = newlyPersisted.some(
              (m) => m.role === 'user' && m.content.trim() === clean
            );
            const latestReply =
              newlyPersisted.length >= 2 &&
              probeMsgs[probeMsgs.length - 1]?.role === 'assistant'
                ? probeMsgs[probeMsgs.length - 1]
                : null;
            if (!hasMatchingUser || !latestReply) return;

            rescuedByFastPoll = true;
            clearPollTimers();
            const cleanProbe = isPro
              ? probeMsgs.filter((m) => !m.proGateCard)
              : probeMsgs;
            lastAppliedInitialSigRef.current = buildChatSnapshotSignature(todayYmd, cleanProbe);
            setMessages(cleanProbe);
            setQuota(probe.quota);
            offlineCache.saveCoachChat(profileId, todayYmd, cleanProbe, probe.quota);
            onCoachChatUpdated?.({ date: todayYmd, messages: cleanProbe, quota: probe.quota });
            abortCtrl.abort();

            if (
              latestReply.loggedMeal ||
              latestReply.loggedStrength ||
              latestReply.loggedMicronutrients ||
              latestReply.savedCustomFood ||
              latestReply.scheduledCalendar
            ) {
              apiClient
                .getNutritionDay(todayYmd, 0, 0, true)
                .then((nr) => onNutritionUpdated?.(nr.dashboard))
                .catch(() => {});
            }
            if (probe.coachBrain) {
              onBrainUpdated?.(probe.coachBrain);
            }
            if (latestReply.scheduledCalendar || latestReply.loggedStrength) {
              onCalendarChanged?.();
            }
          })
          .catch(() => {});
      }, delayMs);
      pollTimers.push(tid);
    };
    scheduleRescuePoll(5500);
    scheduleRescuePoll(10500);
    scheduleRescuePoll(16500);

    try {
      const res = await apiClient.sendCoachChat(
        {
          message: clean,
          date: todayYmd,
          source,
          chipId: opts?.chipId,
          clientTurnId,
          localHour: new Date().getHours(),
        },
        { signal: abortCtrl.signal }
      );
      clearPollTimers();
      if (rescuedByFastPoll) return;

      analytics.track('coach_chat_send', {
        hookCase,
        isPro,
        charLen: clean.length,
        source,
        detectedMealHint,
        ok: true,
      });

      const cleanReturned = isPro
        ? (res.messages || []).filter((m) => !m.proGateCard)
        : res.messages || [];
      lastAppliedInitialSigRef.current = buildChatSnapshotSignature(todayYmd, cleanReturned);
      setMessages(cleanReturned);
      setQuota(res.quota);
      offlineCache.saveCoachChat(profileId, todayYmd, cleanReturned, res.quota);
      onCoachChatUpdated?.({ date: todayYmd, messages: cleanReturned, quota: res.quota });
      notifyServerAppEntry((res as { appEntry?: string | null }).appEntry);
      void checkForAppUpdate({ autoReloadIfIdle: false });

      if (res.loggedMeal) {
        analytics.track('coach_chat_nutrition_autolog', {
          slot: res.loggedMeal.slot,
          totalKcal: res.loggedMeal.totalKcal,
          carbG: res.loggedMeal.carbG,
          proteinG: res.loggedMeal.proteinG,
          isPro,
          source: res.loggedMeal.source || 'ai',
          action: res.loggedMeal.amended ? 'amend' : 'log',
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
      if (res.loggedCrossSport) {
        analytics.track('coach_chat_cross_sport_autolog', {
          sport: res.loggedCrossSport.sport,
          durationMin: res.loggedCrossSport.durationMin,
          tss: res.loggedCrossSport.tss,
          action: 'log',
        });
        if (res.crossSportActivities) {
          onCrossSportActivitiesUpdated?.(res.crossSportActivities);
        }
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
      } else if (Array.isArray(res.scheduledWorkouts)) {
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
      if (res.profile) {
        onProfileUpdated?.(res.profile);
      }
      if (res.activePlan) {
        onPlanUpdated?.(res.activePlan);
      }
    } catch (err: unknown) {
      clearPollTimers();
      if (rescuedByFastPoll) return;
      const e = err as { code?: string; status?: number; message?: string; name?: string };
      if (e?.name === 'AbortError') return;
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
      clearPollTimers();
      sendingRef.current = false;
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
    const mealPrefill = pick('我刚吃了 ', 'I just ate ');
    const strengthPrefill = pick('我今天做了力量训练，', 'I did strength training today, ');
    const isStarterPrefix = (val: string) => {
      const t = val.trim();
      return (
        !t ||
        t === mealPrefill.trim() ||
        t === strengthPrefill.trim()
      );
    };
    const focusInputAtEnd = (nextText?: string) => {
      window.setTimeout(() => {
        const el = inputRef.current;
        if (!el) return;
        el.focus();
        const len = (nextText ?? el.value).length;
        try {
          el.setSelectionRange(len, len);
        } catch {
          // ignore on unsupported input types
        }
      }, 20);
    };
    if (chip.action === 'focus_meal') {
      if (!isPro && quota.remaining <= 0) {
        appendProLockCard('chip', quota.used, quota.limit);
        return;
      }
      setInputFocusMode('meal');
      setInputPlaceholder(chip.mealHint || null);
      const nextVal = isStarterPrefix(inputText) ? mealPrefill : inputText;
      if (nextVal !== inputText) setInputText(nextVal);
      setError(null);
      focusInputAtEnd(nextVal);
      return;
    }
    if (chip.action === 'focus_strength') {
      if (!isPro && quota.remaining <= 0) {
        appendProLockCard('chip', quota.used, quota.limit);
        return;
      }
      setInputFocusMode('strength');
      setInputPlaceholder(chip.strengthHint || null);
      const nextVal = isStarterPrefix(inputText) ? strengthPrefill : inputText;
      if (nextVal !== inputText) setInputText(nextVal);
      setError(null);
      focusInputAtEnd(nextVal);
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

  const selectStrengthSample = (sample: string) => {
    analytics.track('coach_chat_strength_sample_click');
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

  const confirmChoiceOption = useCallback(
    async (option: CoachReplyChoiceOption, messageId: string) => {
      const hasFastPath =
        Boolean(option.workout && option.targetDate) ||
        Boolean(option.actionKind === 'plan_generate' && option.planPreset);
      if (!hasFastPath) {
        void sendMessage(option.sendText, { source: 'chip', chipId: `choice_option_${option.id}` });
        return;
      }
      if (sending || sendingRef.current) return;
      sendingRef.current = true;
      setSending(true);
      setError(null);
      try {
        const res = await apiClient.confirmCoachChatOption({
          messageId,
          optionId: option.id,
          date: todayYmd,
        });
        if (res.fallbackToChat || !res.ok || !res.messages || !res.quota) {
          sendingRef.current = false;
          setSending(false);
          void sendMessage(option.sendText, { source: 'chip', chipId: `choice_option_${option.id}` });
          return;
        }
        replaceSessionState(res.messages, res.quota);
        if (res.nutritionDashboard) onNutritionUpdated?.(res.nutritionDashboard);
        if (res.coachBrain) onBrainUpdated?.(res.coachBrain);
        if (res.scheduledCalendar) onCalendarChanged?.();
        if (res.activePlan) onPlanUpdated?.(res.activePlan);
        notifyServerAppEntry((res as { appEntry?: string | null }).appEntry);
        void checkForAppUpdate({ autoReloadIfIdle: false });
        analytics.track('coach_choice_option_fast_confirm', {
          optionId: option.id,
          fastPath: res.fastPath || 'unknown',
        });
      } catch (err: unknown) {
        setError(
          err instanceof Error
            ? err.message
            : pick('确认方案失败，请重试', 'Could not confirm option. Please try again.')
        );
      } finally {
        sendingRef.current = false;
        setSending(false);
      }
    },
    [
      onBrainUpdated,
      onCalendarChanged,
      onNutritionUpdated,
      onPlanUpdated,
      pick,
      replaceSessionState,
      sendMessage,
      sending,
      todayYmd,
    ]
  );

  return {
    inputRef,
    messages,
    quota,
    inputText,
    setInputText,
    inputFocusMode,
    mealInputMode: inputFocusMode === 'meal',
    strengthInputMode: inputFocusMode === 'strength',
    inputPlaceholder,
    sending,
    error,
    setError,
    hasUserMessage,
    hasActiveThread: messages.length > 0 || sending,
    freeQuotaExhausted: !isPro && quota.remaining <= 0,
    replaceSessionState,
    handleChipClick,
    handleFormSubmit,
    selectMealSample,
    selectStrengthSample,
    sendPrompt,
    confirmChoiceOption,
  };
}
