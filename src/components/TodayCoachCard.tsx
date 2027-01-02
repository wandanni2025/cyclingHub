import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { analytics } from '../services/analytics';
import { useI18n } from '../i18n';
import { lazyWithRetry } from '../utils/lazyWithRetry';
import {
  buildCoachOpeningHook,
  type CoachOpeningChip,
  type PostRideHookMeta,
} from '../utils/coachOpeningHook';
import {
  readLastImpressedRideId,
  writeLastImpressedRideId,
} from '../utils/postRideImpression';
import { resolvePostRideNutritionGoal } from '../utils/postRideRecoveryFuel';
import { buildFirstSyncTakeoverDiagnosis } from '../utils/coachOnboardingPayoff';
import { buildCoachImpressionNotes } from '../utils/coachImpressionNotes';
import { subscribeExternalCoachPrompt } from '../utils/coachExternalDispatch';
import {
  useCoachChatSession,
  type CoachChatTodaySnapshot,
} from './coach/useCoachChatSession';
import { useVoiceInput } from './coach/useVoiceInput';
import type { TakeoverConfirmState } from './coach/CoachOnboardingCard';
import {
  CoachOpeningSlot,
  type ZeroDataQuickStartParams,
} from './coach/CoachOpeningSlot';
import { CoachPreChatExtras } from './coach/CoachPreChatExtras';
import { CoachChatThread } from './coach/CoachChatThread';
import {
  CoachFatigueDowngradeBar,
  type FatigueDowngradeUpdatePayload,
} from './coach/CoachFatigueDowngradeBar';

const CoachImpressionsDrawer = lazyWithRetry(() =>
  import('./coach/CoachImpressionsDrawer').then((m) => ({ default: m.CoachImpressionsDrawer }))
);
const CoachOnboardingCard = lazyWithRetry(() =>
  import('./coach/CoachOnboardingCard').then((m) => ({ default: m.CoachOnboardingCard }))
);

function formatElapsedMmSs(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(totalSeconds) ? totalSeconds : 0));
  return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, '0')}`;
}
import type {
  ActivityRecord,
  AthleteProfile,
  CoachBrainState,
  CoachChatMessage,
  CoachChatQuota,
  CoachMemoryProfile,
  CoachReplyChoiceOption,
  CrossSportActivityRecord,
  DailyNutritionDashboard,
  FatigueDowngradeRecord,
  ScheduledWorkoutItem,
  StrengthActivityRecord,
  TrainingPlan,
  WellnessSnapshot,
  Workout,
} from '../types';

export interface TodayCoachCardProps {
  profile: AthleteProfile;
  activities: ActivityRecord[];
  crossSportActivities?: CrossSportActivityRecord[];
  strengthActivities?: StrengthActivityRecord[];
  scheduledWorkouts?: ScheduledWorkoutItem[];
  activePlan?: TrainingPlan | null;
  nutritionToday?: DailyNutritionDashboard | null;
  initialCoachChat?: {
    date: string;
    messages: CoachChatMessage[];
    quota: CoachChatQuota;
  } | null;
  stateHydratedFromNetwork?: boolean;
  wellnessRecent?: WellnessSnapshot[];
  coachMemory?: CoachMemoryProfile;
  coachBrain?: CoachBrainState;
  dismissedFatigueTriggerKeys?: string[];
  activeFatigueDowngrade?: FatigueDowngradeRecord | null;
  icuConnected: boolean;
  stravaConnected?: boolean;
  todayYmd: string;
  onOpenPro?: (trigger?: string) => void;
  onSelectWorkout?: (w: Workout, defaultDate?: string) => void;
  onMemoryUpdated?: (mem: CoachMemoryProfile) => void;
  onBrainUpdated?: (brain: CoachBrainState) => void;
  onActivityUpdated?: (updated: ActivityRecord) => void;
  onStrengthActivitiesUpdated?: (items: StrengthActivityRecord[]) => void;
  onCrossSportActivitiesUpdated?: (items: CrossSportActivityRecord[]) => void;
  onFatigueDowngradeUpdated?: (payload: FatigueDowngradeUpdatePayload) => void;
  onNutritionUpdated?: (dashboard: DailyNutritionDashboard) => void;
  onCoachChatUpdated?: (snapshot: CoachChatTodaySnapshot) => void;
  onGoConnect?: () => void;
  onGoCalendar?: (focusDate?: string) => void;
  onGoNutrition?: () => void;
  onOpenFuelCabinet?: () => void;
  onGoPlan?: () => void;
  onCalendarChanged?: () => void;
  onProfileUpdated?: (profile: AthleteProfile) => void;
  onPlanUpdated?: (plan: TrainingPlan) => void;
}

type CoachSlotMode = 'onboarding' | 'active_chat' | 'pre_chat';

const MEAL_SAMPLES_ZH = [
  '牛肉面+卤蛋',
  '鸡胸肉饭+美式',
  '燕麦牛奶+2个鸡蛋',
];

const MEAL_SAMPLES_EN = [
  'Beef noodle + egg',
  'Chicken rice + Americano',
  'Oats, milk + 2 eggs',
];

const STRENGTH_SAMPLES_ZH = [
  '40分钟下肢力量，体感适中',
  '30分钟核心+上肢力量',
  '45分钟全身力量训练',
];

const STRENGTH_SAMPLES_EN = [
  '40m lower body, moderate effort',
  '30m core + upper body',
  '45m full-body strength',
];

/**
 * Dashboard Daily Coach Shell ("大脑外壳 + 插件槽位状态机").
 *
 * Strictly enforces a single mutually-exclusive context slot (`onboarding` | `pre_chat` | `active_chat`)
 * so sub-features never stack vertically or re-render unrelated cards.
 */
export function TodayCoachCard({
  profile,
  activities,
  crossSportActivities = [],
  strengthActivities = [],
  scheduledWorkouts = [],
  activePlan = null,
  nutritionToday = null,
  initialCoachChat = null,
  stateHydratedFromNetwork = false,
  wellnessRecent,
  coachMemory,
  coachBrain,
  dismissedFatigueTriggerKeys = [],
  activeFatigueDowngrade = null,
  icuConnected,
  stravaConnected = false,
  todayYmd,
  onOpenPro,
  onSelectWorkout,
  onMemoryUpdated,
  onBrainUpdated,
  onActivityUpdated,
  onStrengthActivitiesUpdated,
  onCrossSportActivitiesUpdated,
  onFatigueDowngradeUpdated,
  onNutritionUpdated,
  onCoachChatUpdated,
  onGoConnect,
  onGoCalendar,
  onGoNutrition,
  onOpenFuelCabinet,
  onGoPlan,
  onCalendarChanged,
  onProfileUpdated,
  onPlanUpdated,
}: TodayCoachCardProps) {
  const { locale, isEn, pick } = useI18n();
  const isPro = profile.membership === 'pro' || profile.membership === 'pro_race';

  const [showImpressions, setShowImpressions] = useState(false);
  const [guideTagsDismissed, setGuideTagsDismissed] = useState(false);
  const [triReleaseDismissed, setTriReleaseDismissed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('chub_release_tri_v1_dismissed') === '1';
    } catch {
      return false;
    }
  });
  const [takeoverConfirm, setTakeoverConfirm] = useState<TakeoverConfirmState | null>(null);
  const sectionRef = useRef<HTMLElement>(null);

  // Snapshot the persisted lastImpressedRideId once per userId on mount so the post-ride
  // greeting stays visible for the entire current page visit and only disappears on re-entry/reload.
  const [seenSnapshot, setSeenSnapshot] = useState<{ userId: string; rideId: string | null }>(
    () => ({
      userId: profile.id,
      rideId: readLastImpressedRideId(profile.id),
    })
  );
  useEffect(() => {
    setSeenSnapshot((prev) =>
      prev.userId === profile.id
        ? prev
        : { userId: profile.id, rideId: readLastImpressedRideId(profile.id) }
    );
  }, [profile.id]);
  const lastImpressedOnMount =
    seenSnapshot.userId === profile.id
      ? seenSnapshot.rideId
      : readLastImpressedRideId(profile.id);
  const impressedKeysRef = useRef<Set<string>>(new Set());

  const handlePostRideImpression = useCallback(
    (meta: PostRideHookMeta) => {
      const dedupeKey = `${profile.id}:${meta.rideId}`;
      if (impressedKeysRef.current.has(dedupeKey)) return;
      impressedKeysRef.current.add(dedupeKey);
      writeLastImpressedRideId(profile.id, meta.rideId);
      analytics.track('post_ride_hook_impression', {
        rideId: meta.rideId,
        daysSinceRide: meta.daysSinceRide,
        timeBucket: meta.timeBucket,
        ...(meta.ageHours !== null ? { ageHours: meta.ageHours } : {}),
      });
    },
    [profile.id]
  );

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

  const openingHook = useMemo(
    () =>
      buildCoachOpeningHook({
        activities,
        crossSportActivities,
        strengthActivities,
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
        lastImpressedRideId: lastImpressedOnMount,
      }),
    [
      activities,
      crossSportActivities,
      strengthActivities,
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
      lastImpressedOnMount,
    ]
  );

  const crossSport7dSummary = useMemo(() => {
    if (!Array.isArray(crossSportActivities) || crossSportActivities.length === 0) return null;
    const todayMs = Date.parse(`${todayYmd.slice(0, 10)}T00:00:00Z`);
    if (!Number.isFinite(todayMs)) return null;
    let tss = 0;
    let hasRun = false;
    let hasSwim = false;
    for (const c of crossSportActivities) {
      if (!c || !c.date) continue;
      if (c.sport === 'other_endurance' && Math.round(c.tss || 0) < 25) continue;
      const ms = Date.parse(`${c.date.slice(0, 10)}T00:00:00Z`);
      if (!Number.isFinite(ms)) continue;
      const age = Math.round((todayMs - ms) / 86_400_000);
      if (age >= 0 && age < 7) {
        tss += Math.round(c.tss || 0);
        if (c.sport === 'run') hasRun = true;
        if (c.sport === 'swim') hasSwim = true;
      }
    }
    if (tss <= 0) return null;
    const prefixZh = hasRun && hasSwim ? '游/跑' : hasRun ? '跑步' : hasSwim ? '游泳' : '跨项';
    const prefixEn = hasRun && hasSwim ? 'Swim/Run' : hasRun ? 'Run' : hasSwim ? 'Swim' : 'Cross';
    return { tss, prefixZh, prefixEn };
  }, [crossSportActivities, todayYmd]);

  const impressionNotes = useMemo(
    () =>
      buildCoachImpressionNotes({
        coachBrain,
        coachMemory,
        load: openingHook.load,
        avgWeeklyHours90d: openingHook.recovery.avgWeeklyHours90d,
      }),
    [coachBrain, coachMemory, openingHook.load, openingHook.recovery.avgWeeklyHours90d]
  );

  const session = useCoachChatSession({
    profileId: profile.id,
    isPro,
    todayYmd,
    hookCase: openingHook.hookCase,
    initialCoachChat,
    stateHydratedFromNetwork,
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
  });

  // Explicit 3-state slot machine — prevents multiple vertical cards from stacking simultaneously
  const slotMode: CoachSlotMode =
    takeoverConfirm || (firstSyncDiagnosis && !session.hasActiveThread)
      ? 'onboarding'
      : session.hasActiveThread
        ? 'active_chat'
        : 'pre_chat';

  const postRideSuppressedOnReentry =
    slotMode === 'pre_chat' &&
    openingHook.hookSource === 'daily_checkin' &&
    Boolean(openingHook.latestRide && lastImpressedOnMount === openingHook.latestRide.id);

  const handleChipClick = useCallback(
    (chip: CoachOpeningChip) => {
      if (openingHook.hookSource === 'post_ride' && openingHook.postRideMeta) {
        handlePostRideImpression(openingHook.postRideMeta);
      }
      session.handleChipClick(chip);
    },
    [openingHook.hookSource, openingHook.postRideMeta, handlePostRideImpression, session]
  );

  const handleAskRecoveryFuel = useCallback(
    (prompt: string) => {
      session.sendPrompt(prompt, 'post_ride_recovery_fuel_ask');
    },
    [session]
  );

  useEffect(() => {
    return subscribeExternalCoachPrompt(({ prompt, chipId }) => {
      setGuideTagsDismissed(true);
      sectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      session.sendPrompt(prompt, chipId);
    });
  }, [session]);

  const handleQuickStartZeroDataPlan = useCallback(
    (params: ZeroDataQuickStartParams) => {
      setGuideTagsDismissed(true);
      analytics.track('coach_zero_data_icebreaker_submit', {
        ftp: params.ftp,
        weeklyHours: params.weeklyHours,
        goal: params.goal,
        icuConnected,
      });
      const goalLabel =
        params.goal === 'endurance'
          ? pick('长距离耐力', 'long-distance endurance')
          : params.goal === 'fat_loss'
            ? pick('减脂保功率', 'lean fat-loss while protecting watts')
            : pick('提升 FTP', 'boosting FTP');
      const prompt = isEn
        ? `I don't have synced ride history yet — build my Week 1 training plan at ${params.ftp}W FTP, ~${params.weeklyHours}h/week, focused on ${goalLabel}.`
        : `我目前还没有导入历史骑行记录，请按 FTP ${params.ftp}W、每周约 ${params.weeklyHours} 小时、目标「${goalLabel}」先帮我排好首周课表`;
      session.sendPrompt(
        prompt,
        `icebreaker_zero_data_${params.ftp}_${params.weeklyHours}_${params.goal}`
      );
    },
    [icuConnected, isEn, pick, session]
  );

  const handleVoiceTranscript = useCallback(
    (transcript: string) => {
      session.setInputText((prev) => {
        const trimmedPrev = prev.trim();
        if (!trimmedPrev) return transcript;
        const needsSpace = /[A-Za-z0-9]$/.test(trimmedPrev) && /^[A-Za-z0-9]/.test(transcript);
        return `${trimmedPrev}${needsSpace ? ' ' : ''}${transcript}`;
      });
      window.setTimeout(() => {
        session.inputRef.current?.focus();
      }, 20);
    },
    [session]
  );

  const voice = useVoiceInput({
    onTranscript: handleVoiceTranscript,
    onError: session.setError,
  });

  const resolvedNutritionGoal = useMemo(
    () => resolvePostRideNutritionGoal(nutritionToday?.budget?.goal, profile.id),
    [nutritionToday?.budget?.goal, profile.id]
  );

  const handleFormSubmitWithGuideDismiss = useCallback(
    (e: React.FormEvent<HTMLFormElement>) => {
      if (session.inputText.trim()) {
        setGuideTagsDismissed(true);
      }
      session.handleFormSubmit(e);
    },
    [session]
  );

  const activeGuideTags = useMemo(
    () =>
      isEn
        ? [
            {
              id: 'guide_boost_ftp',
              label: 'Boost FTP',
              mode: 'send' as const,
              text: 'I want to boost my FTP — diagnose my 6-axis limiter, 90d power curve, and CTL/TSB, then give me A/B 4-week strategies.',
            },
            {
              id: 'guide_fueling',
              label: 'On-bike fueling',
              mode: 'send' as const,
              text: 'Using my supplement cabinet, calculate my exact gels, bottles, and timed fueling schedule for my next long ride.',
            },
            {
              id: 'guide_custom_workout',
              label: 'Custom workout',
              mode: 'prefill' as const,
              text: 'Build a 90m sweet-spot 3x15m workout and add it to my calendar',
            },
            {
              id: 'guide_log_meal',
              label: 'Log a meal',
              mode: 'focus_meal' as const,
              text: '',
            },
            {
              id: 'guide_log_strength',
              label: 'Log strength',
              mode: 'focus_strength' as const,
              text: '',
            },
          ]
        : [
            {
              id: 'guide_boost_ftp',
              label: '希望提升 FTP',
              mode: 'send' as const,
              text: '我希望提升 FTP，请结合 6 维短板、近 90 天功率分布和 CTL/TSB 先做诊断，再给我两套 4 周提瓦策略让我选',
            },
            {
              id: 'guide_fueling',
              label: '算车上补给',
              mode: 'send' as const,
              text: '按我补剂柜里的东西，帮我算一下接下来长骑怎么带胶、喝水和分时吃法',
            },
            {
              id: 'guide_custom_workout',
              label: '定制间歇课',
              mode: 'prefill' as const,
              text: '帮我编一节 90 分钟甜区 3×15 分钟的课并排进日历',
            },
            {
              id: 'guide_log_meal',
              label: '记刚吃的饭',
              mode: 'focus_meal' as const,
              text: '',
            },
            {
              id: 'guide_log_strength',
              label: '补记力量训练',
              mode: 'focus_strength' as const,
              text: '',
            },
          ],
    [isEn]
  );

  const handleSelectChoiceOption = useCallback(
    (option: CoachReplyChoiceOption, messageId: string) => {
      setGuideTagsDismissed(true);
      analytics.track('coach_choice_option_click', {
        optionId: option.id,
        recommended: Boolean(option.recommended),
        messageId,
      });
      void session.confirmChoiceOption(option, messageId);
    },
    [session]
  );

  const handlePrefillChoiceOption = useCallback(
    (option: CoachReplyChoiceOption, messageId: string) => {
      analytics.track('coach_choice_option_prefill', {
        optionId: option.id,
        messageId,
      });
      session.setInputText(option.sendText);
      window.setTimeout(() => {
        const el = session.inputRef.current;
        if (!el) return;
        el.focus();
        const len = option.sendText.length;
        try {
          el.setSelectionRange(len, len);
        } catch {
          // ignore
        }
      }, 20);
    },
    [session]
  );

  const handleGuideTagClick = useCallback(
    (tag: (typeof activeGuideTags)[number]) => {
      analytics.track('coach_guide_tag_click', { tagId: tag.id, slotMode });
      if (tag.mode === 'send') {
        setGuideTagsDismissed(true);
        session.sendPrompt(tag.text, tag.id);
        return;
      }
      if (tag.mode === 'prefill') {
        session.setInputText(tag.text);
        window.setTimeout(() => session.inputRef.current?.focus(), 20);
        return;
      }
      if (tag.mode === 'focus_meal') {
        session.handleChipClick({
          id: tag.id,
          label: tag.label,
          action: 'focus_meal',
        });
        return;
      }
      session.handleChipClick({
        id: tag.id,
        label: tag.label,
        action: 'focus_strength',
      });
    },
    [session, slotMode]
  );

  const preChatFtpChip: CoachOpeningChip = useMemo(
    () => ({
      id: 'guide_boost_ftp',
      label: pick('希望提升 FTP', 'Boost FTP'),
      action: 'send',
      prompt: pick(
        '我希望提升 FTP，请结合 6 维短板、近 90 天功率分布和 CTL/TSB 先做诊断，再给我两套 4 周提瓦策略让我选',
        'I want to boost my FTP — diagnose my 6-axis limiter, 90d power curve, and CTL/TSB, then give me A/B 4-week strategies.'
      ),
    }),
    [pick]
  );

  const preChatChips = useMemo(() => {
    const base = openingHook.chips || [];
    if (guideTagsDismissed || base.some((c) => c.id === 'guide_boost_ftp')) return base;
    return [preChatFtpChip, ...base];
  }, [openingHook.chips, guideTagsDismissed, preChatFtpChip]);

  const showActiveGuideTags =
    slotMode === 'active_chat' &&
    !guideTagsDismissed &&
    !session.sending &&
    !session.freeQuotaExhausted;

  const mealSamples = isEn ? MEAL_SAMPLES_EN : MEAL_SAMPLES_ZH;
  const strengthSamples = isEn ? STRENGTH_SAMPLES_EN : STRENGTH_SAMPLES_ZH;
  const showQuickSamples =
    !session.sending &&
    !session.freeQuotaExhausted &&
    (slotMode === 'pre_chat' ? !session.hasUserMessage : !guideTagsDismissed) &&
    (session.mealInputMode || session.strengthInputMode);

  return (
    <section ref={sectionRef} className="bg-white rounded-[20px] p-5 sm:p-6 space-y-3">
      {/* Header Row */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0 flex-wrap">
          <h2 className="text-base font-semibold text-[#18181B] tracking-tight">
            {pick('今日私教', 'Daily Coach')}
          </h2>
          <span className="px-1.5 py-0.5 rounded-md bg-[#FFF4F0] text-[#D94E1F] text-[10px] font-semibold tracking-wide">
            NEW
          </span>
          {isPro ? (
            <span className="px-1.5 py-0.5 rounded-md bg-[#F4F4F0] text-[#52525B] text-[10px] font-semibold">
              PRO
            </span>
          ) : (
            <span
              className={`px-2 py-0.5 rounded-md text-[10.5px] font-medium num-tabular ${
                session.freeQuotaExhausted
                  ? 'bg-[#FFF4F0] text-[#D94E1F]'
                  : 'bg-[#F4F4F0] text-[#71717A]'
              }`}
            >
              {isEn
                ? `${session.quota.remaining}/${session.quota.limit} free today`
                : `今日免费 ${session.quota.remaining}/${session.quota.limit}`}
            </span>
          )}
          {postRideSuppressedOnReentry && openingHook.load.hasEnoughLoadHistory && (
            <span className="text-[11px] text-[#8A8A93] num-tabular">
              CTL {openingHook.load.ctl} · TSB{' '}
              {openingHook.load.tsb >= 0 ? `+${openingHook.load.tsb}` : openingHook.load.tsb}
            </span>
          )}
          {crossSport7dSummary && (
            <span className="px-2 py-0.5 rounded-md bg-[#F4F4F0] text-[#52525B] text-[10.5px] font-medium num-tabular">
              {isEn
                ? `${crossSport7dSummary.prefixEn} 7d +${crossSport7dSummary.tss} TSS`
                : `${crossSport7dSummary.prefixZh} 7d +${crossSport7dSummary.tss} TSS`}
            </span>
          )}
          {slotMode === 'active_chat' &&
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
                  ? pick('✓ 本周已记 5 天', '✓ 5d Logged')
                  : pick(
                      `本周记录 ${nutritionToday.weeklyPayoff.activeRecordDays7d}/5 天`,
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
          <span>
            {showImpressions ? pick('收起印象', 'Hide notes') : pick('教练印象', 'Coach Notes')}
          </span>
          {!showImpressions && impressionNotes.length > 0 && (
            <span className="px-1.5 py-0.5 rounded-md bg-[#F4F4F0] text-[#71717A] text-[10px] num-tabular">
              {impressionNotes.length}
            </span>
          )}
        </button>
      </div>

      {/* Post-Honeymoon Coach Memory Asset Bar for Free Users */}
      {!isPro &&
        slotMode === 'active_chat' &&
        session.quota.honeymoonRemaining === 0 &&
        impressionNotes.length > 0 &&
        !session.freeQuotaExhausted && (
          <div className="rounded-xl bg-[#F7F7F5] px-3 py-2 flex items-center justify-between gap-2 text-xs">
            <span className="text-[#52525B] num-tabular truncate">
              {pick(
                `已积累 ${impressionNotes.length} 条专属生理指纹与作息记忆`,
                `${impressionNotes.length} personal physiology & schedule notes saved`
              )}
            </span>
            {onOpenPro && (
              <button
                type="button"
                onClick={() => onOpenPro('coach_memory_lock')}
                className="text-[#D94E1F] hover:opacity-80 font-medium shrink-0 transition-opacity"
              >
                {pick('升级 Pro 持续生效 →', 'Keep active with Pro →')}
              </button>
            )}
          </div>
        )}
      {showImpressions && (
        <Suspense fallback={null}>
          <CoachImpressionsDrawer
            notes={impressionNotes}
            onBrainUpdated={onBrainUpdated}
            onMemoryUpdated={onMemoryUpdated}
            onError={session.setError}
          />
        </Suspense>
      )}

      {/* Site-Wide Dismissible Release Note (identical for all users) */}
      {!triReleaseDismissed && (
        <div className="rounded-xl bg-[#F7F7F5] px-3 py-2 flex items-center justify-between gap-2.5 text-xs text-[#3F3F46]">
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] shrink-0" />
            <span className="leading-snug">
              {pick(
                '版本更新：现已支持同步 Intervals.icu 铁三跑步与游泳负荷，自动计入疲劳恢复与每日热量预算',
                'Release update: Intervals.icu run & swim loads now sync automatically into recovery & daily nutrition'
              )}
            </span>
          </div>
          <button
            type="button"
            aria-label={pick('关闭更新提示', 'Dismiss update')}
            onClick={() => {
              setTriReleaseDismissed(true);
              try {
                window.localStorage.setItem('chub_release_tri_v1_dismissed', '1');
              } catch {
                // ignore storage quota errors
              }
            }}
            className="text-[#A1A1AA] hover:text-[#18181B] px-1 text-sm leading-none transition-colors shrink-0"
          >
            ×
          </button>
        </div>
      )}

      {/* Fatigue -> Schedule Conflict Guard (1-tap 45m Z2 downgrade + ICU sync + Undo) */}
      {slotMode !== 'onboarding' && (
        <CoachFatigueDowngradeBar
          todayYmd={todayYmd}
          ftp={profile.ftp}
          icuConnected={icuConnected}
          activities={activities}
          strengthActivities={strengthActivities}
          scheduledWorkouts={scheduledWorkouts}
          activePlan={activePlan}
          dismissedFatigueTriggerKeys={dismissedFatigueTriggerKeys}
          activeFatigueDowngrade={activeFatigueDowngrade}
          onUpdated={onFatigueDowngradeUpdated}
          onCalendarChanged={onCalendarChanged}
          onError={session.setError}
        />
      )}

      {/* Mutually-Exclusive Primary Context Slot */}
      {slotMode === 'onboarding' ? (
        <Suspense fallback={<div className="min-h-[120px] rounded-2xl bg-[#F8F8F6]" />}>
          <CoachOnboardingCard
            diagnosis={firstSyncDiagnosis}
            takeoverConfirm={takeoverConfirm}
            onTakeoverConfirmChange={setTakeoverConfirm}
            profile={profile}
            icuConnected={icuConnected}
            todayYmd={todayYmd}
            onBrainUpdated={onBrainUpdated}
            onNutritionUpdated={onNutritionUpdated}
            onCalendarChanged={onCalendarChanged}
            onGoNutrition={onGoNutrition}
            onGoPlan={onGoPlan}
            onError={session.setError}
          />
        </Suspense>
      ) : postRideSuppressedOnReentry ? null : (
        <CoachOpeningSlot
          openingHook={openingHook}
          compact={slotMode === 'active_chat'}
          weightKg={profile.weightKg}
          ftp={profile.ftp}
          nutritionGoal={resolvedNutritionGoal}
          scheduledWorkouts={scheduledWorkouts}
          activePlan={activePlan}
          todayYmd={todayYmd}
          isPro={isPro}
          sending={session.sending}
          onGoConnect={onGoConnect}
          onActivityUpdated={onActivityUpdated}
          onBrainUpdated={onBrainUpdated}
          onPostRideImpression={handlePostRideImpression}
          onAskRecoveryFuel={handleAskRecoveryFuel}
          onQuickStartZeroDataPlan={handleQuickStartZeroDataPlan}
          onError={session.setError}
        />
      )}

      {/* Pre-Chat Only Extras (Starter Chips + Supplement Nudge + 7-Day Payoff) */}
      {slotMode === 'pre_chat' && (
        <CoachPreChatExtras
          chips={preChatChips}
          inputFocusMode={session.inputFocusMode}
          dimChips={session.inputFocusMode === 'none' && session.inputText.trim().length > 0}
          sending={session.sending}
          onChipClick={(chip) => {
            if (chip.id === 'guide_boost_ftp') setGuideTagsDismissed(true);
            handleChipClick(chip);
          }}
          coachBrain={coachBrain}
          nutritionToday={nutritionToday}
          activities={activities}
          todayYmd={todayYmd}
          onNutritionUpdated={onNutritionUpdated}
          onBrainUpdated={onBrainUpdated}
          onError={session.setError}
        />
      )}

      {/* Active Chat Thread */}
      {session.hasActiveThread && (
        <CoachChatThread
          messages={session.messages}
          quota={session.quota}
          sending={session.sending}
          isPro={isPro}
          todayYmd={todayYmd}
          ftp={profile.ftp}
          weightKg={profile.weightKg}
          icuConnected={icuConnected}
          impressionCount={impressionNotes.length}
          nutritionToday={nutritionToday}
          onOpenPro={onOpenPro}
          onGoNutrition={onGoNutrition}
          onOpenFuelCabinet={onOpenFuelCabinet || onGoNutrition}
          onGoCalendar={onGoCalendar}
          onGoPlan={onGoPlan}
          onCalendarChanged={onCalendarChanged}
          onPlanUpdated={onPlanUpdated}
          onProfileUpdated={onProfileUpdated}
          onSelectWorkout={onSelectWorkout}
          onSelectChoiceOption={handleSelectChoiceOption}
          onPrefillChoiceOption={handlePrefillChoiceOption}
          onAskRecoveryMeal={handleAskRecoveryFuel}
          onNutritionUpdated={onNutritionUpdated}
          onCrossSportActivitiesUpdated={onCrossSportActivitiesUpdated}
          onSessionUpdated={session.replaceSessionState}
          onError={session.setError}
        />
      )}

      {/* Guided Usage Tags (vanish immediately after sending a message) */}
      {showActiveGuideTags && !showQuickSamples && (
        <div
          className={`flex items-center gap-1.5 flex-wrap transition-opacity duration-150 ${
            session.inputText.trim().length > 0 ? 'opacity-40' : 'opacity-100'
          }`}
        >
          {activeGuideTags.map((tag) => (
            <button
              key={tag.id}
              type="button"
              disabled={session.sending}
              onClick={() => handleGuideTagClick(tag)}
              className="px-2.5 py-1 rounded-[10px] text-[11px] leading-snug chip-selectable transition-colors disabled:opacity-50"
            >
              {tag.label}
            </button>
          ))}
        </div>
      )}

      {/* Optional 1-Tap Quick Examples (vanish immediately on send) */}
      {showQuickSamples && (
        <div className="flex items-center gap-1.5 flex-wrap text-[11px] text-[#71717A]">
          {(session.strengthInputMode ? strengthSamples : mealSamples).map((sample) => (
            <button
              key={sample}
              type="button"
              onClick={() => {
                setGuideTagsDismissed(true);
                if (session.strengthInputMode) {
                  session.selectStrengthSample(sample);
                } else {
                  session.selectMealSample(sample);
                }
              }}
              className="px-2.5 py-1 rounded-lg bg-[#F5F5F2] hover:bg-[#EAEAE4] text-[#52525B] transition-colors"
            >
              {sample}
            </button>
          ))}
        </div>
      )}

      {/* Inline Chat Input + Voice Input */}
      <form onSubmit={handleFormSubmitWithGuideDismiss} className="flex items-center gap-1.5 sm:gap-2 min-w-0 w-full text-xs">
        {voice.state === 'recording' ? (
          <>
            <div className="min-w-0 flex-1 h-10 px-3.5 rounded-xl bg-[#FFF4F0] flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="w-2 h-2 rounded-full bg-[#D94E1F] animate-pulse shrink-0" />
                <div className="flex items-center gap-0.5 h-4 shrink-0" aria-hidden="true">
                  {[0.55, 1, 0.78, 0.45].map((weight, idx) => {
                    const heightPct = Math.round(
                      24 + Math.min(1, voice.audioLevel * weight * 1.45) * 76
                    );
                    return (
                      <span
                        key={idx}
                        className="w-[3px] rounded-full bg-[#D94E1F] transition-[height] duration-75"
                        style={{ height: `${heightPct}%` }}
                      />
                    );
                  })}
                </div>
                <span className="text-[13px] font-medium text-[#18181B] num-tabular">
                  {formatElapsedMmSs(voice.elapsedSec)}
                </span>
                <span className="text-xs text-[#71717A] truncate">
                  {pick('正在聆听…', 'Listening…')}
                </span>
              </div>
              <button
                type="button"
                onClick={voice.cancel}
                className="text-xs text-[#71717A] hover:text-[#18181B] transition-colors shrink-0"
              >
                {pick('取消', 'Cancel')}
              </button>
            </div>
            <button
              type="button"
              onClick={voice.stopAndTranscribe}
              className="btn-primary h-10 px-4 rounded-xl text-xs font-medium shrink-0"
            >
              {pick('完成', 'Done')}
            </button>
          </>
        ) : voice.state === 'transcribing' ? (
          <>
            <div className="min-w-0 flex-1 h-10 px-3.5 rounded-xl bg-[#F5F5F2] flex items-center gap-2 text-[13px] text-[#71717A]">
              <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] animate-pulse shrink-0" />
              <span>{pick('语音识别中…', 'Transcribing…')}</span>
            </div>
            <button
              type="button"
              disabled
              className="btn-primary h-10 px-4 rounded-xl text-xs font-medium opacity-45 shrink-0"
            >
              {pick('发送', 'Send')}
            </button>
          </>
        ) : (
          <>
            <input
              ref={session.inputRef}
              type="text"
              enterKeyHint="send"
              value={session.inputText}
              onChange={(e) => session.setInputText(e.target.value)}
              placeholder={
                session.freeQuotaExhausted
                  ? pick(
                      '今日免费对话已用完，点击解锁无限次私教与记餐',
                      'Daily free turns used — unlock unlimited coaching & meal logging'
                    )
                  : session.inputPlaceholder ||
                    pick(
                      '说说状态、饮食、力量或补剂…',
                      'Chat, or log a meal / lift / supp…'
                    )
              }
              aria-label={pick(
                '向今日私教提问、记餐或记力量',
                'Message Daily Coach, log a meal or strength'
              )}
              className="field min-w-0 flex-1 h-10 px-3 sm:px-3.5 rounded-xl text-[16px] sm:text-[13px] leading-normal"
            />
            {voice.supported && !session.freeQuotaExhausted && (
              <button
                type="button"
                disabled={session.sending}
                onClick={() => void voice.start()}
                aria-label={pick('语音输入', 'Voice input')}
                title={pick('语音输入', 'Voice input')}
                className="btn-surface h-10 w-10 rounded-xl inline-flex items-center justify-center text-[#52525B] hover:text-[#18181B] disabled:opacity-45 shrink-0"
              >
                <svg
                  className="w-4 h-4"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <rect x="9" y="2" width="6" height="12" rx="3" />
                  <path d="M5 10a7 7 0 0 0 14 0" />
                  <line x1="12" y1="17" x2="12" y2="22" />
                  <line x1="8.5" y1="22" x2="15.5" y2="22" />
                </svg>
              </button>
            )}
            <button
              type="submit"
              disabled={session.sending || (!session.freeQuotaExhausted && !session.inputText.trim())}
              className="btn-primary h-10 px-3.5 sm:px-4 rounded-xl text-xs font-medium disabled:opacity-45 shrink-0"
            >
              {session.sending
                ? pick('发送中…', 'Sending…')
                : session.freeQuotaExhausted
                  ? pick('升级 Pro', 'Go Pro')
                  : pick('发送', 'Send')}
            </button>
          </>
        )}
      </form>

      {session.error && (
        <div className="p-3 rounded-xl bg-[#FEF2F0] text-xs text-[#B42318]">{session.error}</div>
      )}
    </section>
  );
}
