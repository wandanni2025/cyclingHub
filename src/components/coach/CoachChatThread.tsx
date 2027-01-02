import { useCallback, useEffect, useRef, useState } from 'react';
import { apiClient } from '../../services/apiClient';
import { analytics } from '../../services/analytics';
import { useI18n } from '../../i18n';
import { getMicroReminderMeta } from '../../utils/supplementReminders';
import {
  CalendarScheduleReceiptCard,
  CrossSportReceiptCard,
  InlineWorkoutCard,
  MealReceiptCard,
  MicronutrientReceiptCard,
  StrengthReceiptCard,
} from './CoachReceiptCards';
import {
  CoachBailoutCue,
  CoachChoiceOptionsGrid,
  CoachStatusChipsBar,
  FuelingPlanCard,
  PlanPreviewReceiptCard,
  ProfileUpdateReceiptCard,
  RideReviewCard,
  WeekPlanCard,
} from './CoachStructuredCards';
import type {
  AthleteProfile,
  CoachChatMessage,
  CoachChatQuota,
  CoachReplyChoiceOption,
  CoachReplyFeedbackReason,
  CrossSportActivityRecord,
  DailyNutritionDashboard,
  TrainingPlan,
  Workout,
} from '../../types';

const DOWN_FEEDBACK_REASONS: ReadonlyArray<{
  key: CoachReplyFeedbackReason;
  labelZh: string;
  labelEn: string;
}> = [
  { key: 'data_wrong', labelZh: '数据有误', labelEn: 'Wrong data' },
  { key: 'too_conservative_or_hard', labelZh: '太保守或太狠', labelEn: 'Too easy or hard' },
  { key: 'schedule_mismatch', labelZh: '排课不合适', labelEn: 'Bad schedule' },
];

interface CoachChatThreadProps {
  messages: CoachChatMessage[];
  quota: CoachChatQuota;
  sending: boolean;
  isPro: boolean;
  todayYmd: string;
  ftp: number;
  weightKg?: number;
  icuConnected: boolean;
  impressionCount?: number;
  nutritionToday: DailyNutritionDashboard | null;
  onOpenPro?: (trigger?: string) => void;
  onGoNutrition?: () => void;
  onOpenFuelCabinet?: () => void;
  onGoCalendar?: (focusDate?: string) => void;
  onGoPlan?: () => void;
  onCalendarChanged?: () => void;
  onPlanUpdated?: (plan: TrainingPlan) => void;
  onProfileUpdated?: (profile: AthleteProfile) => void;
  onSelectWorkout?: (w: Workout, defaultDate?: string) => void;
  onSelectChoiceOption?: (option: CoachReplyChoiceOption, messageId: string) => void;
  onPrefillChoiceOption?: (option: CoachReplyChoiceOption, messageId: string) => void;
  onAskRecoveryMeal?: (prompt: string) => void;
  onNutritionUpdated?: (dashboard: DailyNutritionDashboard) => void;
  onCrossSportActivitiesUpdated?: (items: CrossSportActivityRecord[]) => void;
  onSessionUpdated: (messages: CoachChatMessage[], quota: CoachChatQuota) => void;
  onError: (msg: string | null) => void;
}

export function CoachChatThread({
  messages,
  quota,
  sending,
  isPro,
  todayYmd,
  ftp,
  weightKg = 65,
  icuConnected,
  impressionCount = 0,
  nutritionToday,
  onOpenPro,
  onGoNutrition,
  onOpenFuelCabinet,
  onGoCalendar,
  onGoPlan,
  onCalendarChanged,
  onPlanUpdated,
  onProfileUpdated,
  onSelectWorkout,
  onSelectChoiceOption,
  onPrefillChoiceOption,
  onAskRecoveryMeal,
  onNutritionUpdated,
  onCrossSportActivitiesUpdated,
  onSessionUpdated,
  onError,
}: CoachChatThreadProps) {
  const { isEn, pick } = useI18n();
  const threadRef = useRef<HTMLDivElement>(null);
  const [openDownReasonMsgId, setOpenDownReasonMsgId] = useState<string | null>(null);
  const [pendingOptionByMsg, setPendingOptionByMsg] = useState<Record<string, string>>({});
  const [chosenOptionByMsg, setChosenOptionByMsg] = useState<Record<string, string>>({});

  const handleSubmitReplyFeedback = useCallback(
    (messageId: string, rating: 'up' | 'down', reason?: CoachReplyFeedbackReason) => {
      const target = messages.find((m) => m.id === messageId && m.role === 'assistant');
      if (!target) return;
      const nextFeedback = {
        rating,
        ...(rating === 'down' && reason ? { reason } : {}),
        at: new Date().toISOString(),
      };
      const optimisticMessages = messages.map((m) =>
        m.id === messageId ? { ...m, userFeedback: nextFeedback } : m
      );
      onSessionUpdated(optimisticMessages, quota);
      setOpenDownReasonMsgId(null);
      analytics.track('coach_reply_feedback', {
        rating,
        ...(rating === 'down' && reason ? { reason } : {}),
        intent: target.intent || null,
      });
      apiClient
        .submitCoachChatFeedback({
          messageId,
          rating,
          ...(rating === 'down' && reason ? { reason } : {}),
          dateYmd: todayYmd,
        })
        .then((res) => {
          onSessionUpdated(res.messages, res.quota);
        })
        .catch(() => {});
    },
    [messages, onSessionUpdated, quota, todayYmd]
  );

  const handleToggleReactionEcho = useCallback(
    (messageId: string) => {
      const target = messages.find((m) => m.id === messageId);
      if (!target || !target.coachReaction) return;
      const nextEchoed = !target.userReactionEchoed;
      const optimisticMessages = messages.map((m) =>
        m.id === messageId ? { ...m, userReactionEchoed: nextEchoed } : m
      );
      onSessionUpdated(optimisticMessages, quota);
      analytics.track('coach_chat_reaction_echo', {
        emoji: target.coachReaction,
        echoed: nextEchoed,
      });
      apiClient
        .toggleCoachChatReactionEcho({ messageId, date: todayYmd })
        .then((res) => {
          onSessionUpdated(res.messages, res.quota);
        })
        .catch(() => {});
    },
    [messages, onSessionUpdated, quota, todayYmd]
  );

  const lastMessageId = messages.length > 0 ? messages[messages.length - 1].id : '';

  // Keep only the chat container scrolled to the latest turn (never yank window scroll),
  // using both immediate scroll + post-layout animation frame so mobile Safari never stops above cards.
  useEffect(() => {
    const el = threadRef.current;
    if (!el) return;
    const scrollToBottom = () => {
      if (threadRef.current) {
        threadRef.current.scrollTop = threadRef.current.scrollHeight;
      }
    };
    scrollToBottom();
    const rafId = window.requestAnimationFrame(scrollToBottom);
    const settleTimer = window.setTimeout(scrollToBottom, 60);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(settleTimer);
    };
  }, [messages.length, lastMessageId, sending]);

  return (
    <div
      ref={threadRef}
      role="log"
      aria-live="polite"
      aria-relevant="additions text"
      className="max-h-[420px] sm:max-h-[380px] overflow-y-auto overscroll-contain space-y-2.5 pt-0.5 pr-1"
    >
      {messages.map((msg, idx) => {
        const isLatestMessage = idx === messages.length - 1;
        if (msg.proGateCard) {
          return (
            <div
              key={msg.id}
              className="rounded-2xl bg-[#FFF6F2] p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3.5"
            >
              <div className="space-y-1 min-w-0">
                <div className="text-xs font-semibold text-[#D94E1F] num-tabular">
                  {isEn
                    ? `Today’s ${quota.limit || 1} free coach ${quota.limit === 1 ? 'turn' : 'turns'} used`
                    : `今日 ${quota.limit || 1} 次免费私教对话已用完`}
                </div>
                <p className="text-[13px] text-[#52525B] leading-relaxed num-tabular">
                  {impressionCount > 0
                    ? pick(
                        `已为你沉淀 ${impressionCount} 条专属生理指纹与作息记忆 · 升级 Pro 持续记住你的习惯，并解锁每日无限调课、整周排课同步与完整吃胶时间轴`,
                        `${impressionCount} personal physiology & schedule notes saved · Upgrade to Pro to keep your coach memory active and unlock unlimited daily coaching & calendar sync.`
                      )
                    : pick(
                        '升级 Pro 解锁每日无限私教调课、整周/4 周课表一键推码表、完整吃胶时间轴与专属长期记忆（7 天体验卡可全额抵扣年卡）',
                        'Upgrade to Pro for unlimited daily coaching, 1-click multi-week calendar sync, full fueling timelines & long-term memory (7-Day Pass is 100% credited toward Annual).'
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
          const reaction = msg.coachReaction;
          const echoed = Boolean(msg.userReactionEchoed);
          return (
            <div key={msg.id} className="flex flex-col items-end">
              <div className="max-w-[85%] sm:max-w-[75%] rounded-2xl rounded-tr-md bg-[#EAEAE4] text-[#18181B] px-3.5 py-2.5 text-[13px] leading-relaxed">
                {msg.content}
              </div>
              {reaction && (
                <button
                  type="button"
                  onClick={() => handleToggleReactionEcho(msg.id)}
                  aria-pressed={echoed}
                  title={pick('点击 +1', 'Tap to +1')}
                  className={`mt-1 mr-1 inline-flex items-center gap-1 rounded-full px-1.5 py-[3px] text-[11px] leading-none transition-colors select-none active:scale-95 ${
                    echoed
                      ? 'bg-[#EAEAE4] text-[#18181B]'
                      : 'bg-[#F4F4F0] text-[#71717A] hover:bg-[#EAEAE4]'
                  }`}
                >
                  <span className="text-[11px] leading-none">{reaction}</span>
                  {echoed && (
                    <span className="text-[10px] font-medium text-[#52525B] num-tabular">2</span>
                  )}
                </button>
              )}
            </div>
          );
        }

        const structuredCard = msg.structuredCard;
        const statusChips = structuredCard?.statusChips || [];
        const choiceOptions = structuredCard?.options || [];
        const bailoutRule = structuredCard?.bailoutRule || null;
        const nextUserMessage = messages
          .slice(idx + 1)
          .find((m) => m.role === 'user');
        const inferredChosenOptionId =
          chosenOptionByMsg[msg.id] ||
          (nextUserMessage && choiceOptions.length >= 2
            ? choiceOptions.find(
                (opt) =>
                  nextUserMessage.content.trim() === opt.sendText.trim() ||
                  nextUserMessage.content.trim().startsWith(`我选方案${opt.id}`) ||
                  nextUserMessage.content.trim().startsWith(`I pick Option ${opt.id}`)
              )?.id || null
            : null);

        return (
          <div key={msg.id} className="flex justify-start">
            <div className="max-w-[95%] sm:max-w-[88%] rounded-2xl rounded-tl-md bg-[#F7F7F5] text-[#18181B] px-4 py-3 space-y-2.5">
              {statusChips.length > 0 && <CoachStatusChipsBar chips={statusChips} />}

              <p className="text-[13px] leading-relaxed text-[#27272A] whitespace-pre-line">
                {String(msg.content || '')
                  .replace(/\\r\\n|\\n/g, '\n')
                  .replace(/\n{3,}/g, '\n\n')}
              </p>

              {(msg.fuelingPlan || structuredCard?.fuelingPlan) && (() => {
                const priorFuelingCount = messages
                  .slice(0, idx)
                  .filter((m) => m.role === 'assistant' && Boolean(m.fuelingPlan || m.structuredCard?.fuelingPlan))
                  .length;
                const lockFuelingTail = Boolean(
                  !isPro &&
                    onOpenPro &&
                    (quota.honeymoonRemaining === 0 || priorFuelingCount >= 1)
                );
                return (
                  <FuelingPlanCard
                    messageId={msg.id}
                    todayYmd={todayYmd}
                    plan={(msg.fuelingPlan || structuredCard?.fuelingPlan)!}
                    lockedTimeline={lockFuelingTail}
                    onUnlockPro={onOpenPro ? () => onOpenPro('fueling_timeline_lock') : undefined}
                    onOpenCabinet={onOpenFuelCabinet || onGoNutrition}
                    onNutritionUpdated={onNutritionUpdated}
                    onSessionUpdated={onSessionUpdated}
                    onError={onError}
                  />
                );
              })()}

              {(msg.rideReview || structuredCard?.rideReview) && (
                <RideReviewCard
                  ride={(msg.rideReview || structuredCard?.rideReview)!}
                  onAskRecoveryMeal={onAskRecoveryMeal}
                />
              )}

              {choiceOptions.length >= 2 && (
                <CoachChoiceOptionsGrid
                  messageKey={msg.id}
                  options={choiceOptions}
                  chosenOptionId={inferredChosenOptionId}
                  pendingOptionId={!inferredChosenOptionId ? pendingOptionByMsg[msg.id] || null : null}
                  sending={sending}
                  todayYmd={todayYmd}
                  ftp={ftp}
                  onTogglePending={(optId) => {
                    setPendingOptionByMsg((prev) => ({
                      ...prev,
                      [msg.id]: prev[msg.id] === optId ? '' : optId,
                    }));
                  }}
                  onConfirmOption={
                    onSelectChoiceOption
                      ? (opt) => {
                          if (sending) return;
                          setChosenOptionByMsg((prev) => ({ ...prev, [msg.id]: opt.id }));
                          setPendingOptionByMsg((prev) => ({ ...prev, [msg.id]: '' }));
                          onSelectChoiceOption(opt, msg.id);
                        }
                      : undefined
                  }
                  onPrefillOption={
                    onPrefillChoiceOption
                      ? (opt) => {
                          setPendingOptionByMsg((prev) => ({ ...prev, [msg.id]: '' }));
                          onPrefillChoiceOption(opt, msg.id);
                        }
                      : undefined
                  }
                  onSelectWorkout={onSelectWorkout}
                />
              )}

              {bailoutRule && <CoachBailoutCue text={bailoutRule} />}

              {msg.profileUpdated && msg.profileUpdated.changes.length > 0 && (
                <ProfileUpdateReceiptCard
                  messageId={msg.id}
                  todayYmd={todayYmd}
                  receipt={msg.profileUpdated}
                  onProfileUpdated={onProfileUpdated}
                  onNutritionUpdated={onNutritionUpdated}
                  onSessionUpdated={onSessionUpdated}
                  onError={onError}
                />
              )}

              {msg.generatedPlanPreview && (
                <PlanPreviewReceiptCard
                  preview={msg.generatedPlanPreview}
                  todayYmd={todayYmd}
                  isPro={isPro}
                  onOpenPro={onOpenPro}
                  onSelectWorkout={onSelectWorkout}
                  onPlanUpdated={onPlanUpdated}
                  onGoPlan={onGoPlan}
                  onGoCalendar={onGoCalendar}
                  onCalendarChanged={onCalendarChanged}
                  onError={onError}
                />
              )}

              {msg.loggedMeal && (
                <MealReceiptCard
                  messageId={msg.id}
                  meal={msg.loggedMeal}
                  savedCustomFood={msg.savedCustomFood}
                  linkedMicronutrients={
                    msg.loggedMicronutrients && !msg.loggedMicronutrients.undone
                      ? msg.loggedMicronutrients.entries.map((e) => ({
                          key: e.key,
                          amountText: e.amountText,
                        }))
                      : undefined
                  }
                  isPro={isPro}
                  nutritionToday={nutritionToday}
                  onGoNutrition={onGoNutrition}
                  onNutritionUpdated={onNutritionUpdated}
                  onSessionUpdated={onSessionUpdated}
                  onError={onError}
                />
              )}

              {msg.loggedStrength && (
                <StrengthReceiptCard
                  messageId={msg.id}
                  strength={msg.loggedStrength}
                  todayYmd={todayYmd}
                  onGoCalendar={onGoCalendar}
                  onCalendarChanged={onCalendarChanged}
                  onNutritionUpdated={onNutritionUpdated}
                  onSessionUpdated={onSessionUpdated}
                  onError={onError}
                />
              )}

              {msg.loggedCrossSport && (
                <CrossSportReceiptCard
                  messageId={msg.id}
                  crossSport={msg.loggedCrossSport}
                  todayYmd={todayYmd}
                  onGoNutrition={onGoNutrition}
                  onNutritionUpdated={onNutritionUpdated}
                  onCrossSportActivitiesUpdated={onCrossSportActivitiesUpdated}
                  onSessionUpdated={onSessionUpdated}
                  onError={onError}
                />
              )}

              {msg.loggedMicronutrients && msg.loggedMicronutrients.entries.length > 0 && (
                <MicronutrientReceiptCard
                  messageId={msg.id}
                  micro={msg.loggedMicronutrients}
                  onGoNutrition={onGoNutrition}
                  onNutritionUpdated={onNutritionUpdated}
                  onSessionUpdated={onSessionUpdated}
                  onError={onError}
                />
              )}

              {!msg.loggedMeal && msg.savedCustomFood && (
                <div className="rounded-xl bg-white px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="text-[#15803D] font-medium">
                    {pick(
                      `✓ 已存食物库套餐「${msg.savedCustomFood.name}」${
                        msg.savedCustomFood.linkedMicronutrients?.length
                          ? ` · 绑${msg.savedCustomFood.linkedMicronutrients
                              .map((m) => getMicroReminderMeta(m.key).labelZh)
                              .join('/')}`
                          : ''
                      }`,
                      `✓ Saved "${msg.savedCustomFood.name}" to Food Library${
                        msg.savedCustomFood.linkedMicronutrients?.length
                          ? ` · +${msg.savedCustomFood.linkedMicronutrients
                              .map((m) => getMicroReminderMeta(m.key).labelEn)
                              .join('/')}`
                          : ''
                      }`
                    )}
                  </span>
                  {onGoNutrition && (
                    <button
                      type="button"
                      onClick={onGoNutrition}
                      className="text-[#18181B] hover:text-[#D94E1F] font-medium transition-colors"
                    >
                      {pick('营养 →', 'Nutrition →')}
                    </button>
                  )}
                </div>
              )}

              {msg.scheduledCalendar &&
                (msg.scheduledCalendar.addedItems.length > 0 ||
                  msg.scheduledCalendar.clearedDates.length > 0) && (
                  <CalendarScheduleReceiptCard
                    messageId={msg.id}
                    scheduled={msg.scheduledCalendar}
                    weekPlan={msg.weekPlan || structuredCard?.weekPlan}
                    todayYmd={todayYmd}
                    ftp={ftp}
                    icuConnected={icuConnected}
                    onGoCalendar={onGoCalendar}
                    onCalendarChanged={onCalendarChanged}
                    onSelectWorkout={onSelectWorkout}
                    onNutritionUpdated={onNutritionUpdated}
                    onSessionUpdated={onSessionUpdated}
                    onError={onError}
                  />
                )}

              {!msg.scheduledCalendar &&
                !msg.generatedPlanPreview &&
                (msg.weekPlan || structuredCard?.weekPlan) && (
                  <WeekPlanCard
                    weekPlan={(msg.weekPlan || structuredCard?.weekPlan)!}
                    todayYmd={todayYmd}
                    onSelectWorkout={onSelectWorkout}
                    onApplyPlan={
                      !isPro && onOpenPro
                        ? () => {
                            analytics.track('pro_gate_intercept', {
                              surface: 'coach_chat_week_plan',
                            });
                            onOpenPro('week_plan_apply');
                          }
                        : undefined
                    }
                  />
                )}

              {msg.recommendedWorkout && !choiceOptions.some((opt) => Boolean(opt.workout)) && (
                <InlineWorkoutCard
                  workout={msg.recommendedWorkout}
                  targetDate={msg.recommendedTargetDate}
                  todayYmd={todayYmd}
                  ftp={ftp}
                  weightKg={weightKg}
                  icuConnected={icuConnected}
                  defaultCollapsed={!isLatestMessage}
                  onGoCalendar={onGoCalendar}
                  onCalendarChanged={onCalendarChanged}
                  onSelectWorkout={onSelectWorkout}
                  onError={onError}
                />
              )}

              {msg.memoryUpdated && (
                <div className="text-[11px] text-[#15803D] font-medium">
                  {msg.memorySavedSummaries && msg.memorySavedSummaries.length > 0
                    ? `${
                        msg.memorySavedSummaries.some((s) => /自动解除|until\s+\d/i.test(s))
                          ? pick('✓ 已记入临时状态：', '✓ Temporary status: ')
                          : pick('✓ 已记入教练印象：', '✓ Saved to Coach Notes: ')
                      }${msg.memorySavedSummaries.slice(0, 2).join(' · ')}`
                    : pick('✓ 已记入教练印象', '✓ Saved to Coach Notes')}
                </div>
              )}

              {!msg.id.startsWith('cc_tmp_') && (
                <div className="pt-0.5 space-y-1.5">
                  <div className="flex items-center justify-end gap-1">
                    <button
                      type="button"
                      onClick={() => handleSubmitReplyFeedback(msg.id, 'up')}
                      aria-label={pick('赞同回复', 'Thumbs up')}
                      aria-pressed={msg.userFeedback?.rating === 'up'}
                      className={`inline-flex items-center justify-center w-6 h-6 rounded-md transition-colors ${
                        msg.userFeedback?.rating === 'up'
                          ? 'bg-[#EEFDF3] text-[#15803D]'
                          : 'text-[#A1A1AA] hover:text-[#52525B] hover:bg-[#EFEFEA]'
                      }`}
                    >
                      <svg
                        className="w-3.5 h-3.5"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.9"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M7 10v12" />
                        <path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setOpenDownReasonMsgId((cur) => (cur === msg.id ? null : msg.id))
                      }
                      aria-label={pick('反馈问题', 'Thumbs down')}
                      aria-pressed={msg.userFeedback?.rating === 'down'}
                      aria-expanded={openDownReasonMsgId === msg.id}
                      className={`inline-flex items-center justify-center w-6 h-6 rounded-md transition-colors ${
                        msg.userFeedback?.rating === 'down' || openDownReasonMsgId === msg.id
                          ? 'bg-[#FFF4F0] text-[#D94E1F]'
                          : 'text-[#A1A1AA] hover:text-[#52525B] hover:bg-[#EFEFEA]'
                      }`}
                    >
                      <svg
                        className="w-3.5 h-3.5"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.9"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M17 14V2" />
                        <path d="M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22a3.13 3.13 0 0 1-3-3.88Z" />
                      </svg>
                    </button>
                  </div>

                  {openDownReasonMsgId === msg.id && (
                    <div
                      role="group"
                      aria-label={pick('反馈分类', 'Feedback category')}
                      className="flex items-center justify-end gap-1.5 flex-wrap"
                    >
                      {DOWN_FEEDBACK_REASONS.map((item) => {
                        const selected =
                          msg.userFeedback?.rating === 'down' &&
                          msg.userFeedback?.reason === item.key;
                        return (
                          <button
                            key={item.key}
                            type="button"
                            onClick={() => handleSubmitReplyFeedback(msg.id, 'down', item.key)}
                            className={`px-2.5 py-1 rounded-full text-[11px] font-medium transition-colors ${
                              selected
                                ? 'bg-[#D94E1F] text-white'
                                : 'bg-white text-[#52525B] hover:bg-[#FFF4F0] hover:text-[#D94E1F]'
                            }`}
                          >
                            {pick(item.labelZh, item.labelEn)}
                          </button>
                        );
                      })}
                    </div>
                  )}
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
  );
}
