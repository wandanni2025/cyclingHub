import { useCallback, useEffect, useRef, useState } from 'react';
import { apiClient } from '../../services/apiClient';
import { analytics } from '../../services/analytics';
import { useI18n } from '../../i18n';
import { getMicroReminderMeta } from '../../utils/supplementReminders';
import { WorkoutBarChart } from '../WorkoutBarChart';
import {
  CalendarScheduleReceiptCard,
  InlineWorkoutCard,
  MealReceiptCard,
  MicronutrientReceiptCard,
  StrengthReceiptCard,
} from './CoachReceiptCards';
import {
  formatDuration,
  type CoachChatMessage,
  type CoachChatQuota,
  type CoachReplyChoiceOption,
  type CoachReplyFeedbackReason,
  type CoachReplyStatusChip,
  type DailyNutritionDashboard,
  type Workout,
} from '../../types';

const STATUS_TONE_DOT: Record<NonNullable<CoachReplyStatusChip['tone']>, string> = {
  good: 'bg-[#16A34A]',
  caution: 'bg-[#D97706]',
  alert: 'bg-[#DC2626]',
  neutral: 'bg-[#A1A1AA]',
};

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
  nutritionToday: DailyNutritionDashboard | null;
  onOpenPro?: (trigger?: string) => void;
  onGoNutrition?: () => void;
  onGoCalendar?: (focusDate?: string) => void;
  onCalendarChanged?: () => void;
  onSelectWorkout?: (w: Workout, defaultDate?: string) => void;
  onSelectChoiceOption?: (option: CoachReplyChoiceOption, messageId: string) => void;
  onPrefillChoiceOption?: (option: CoachReplyChoiceOption, messageId: string) => void;
  onNutritionUpdated?: (dashboard: DailyNutritionDashboard) => void;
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
  nutritionToday,
  onOpenPro,
  onGoNutrition,
  onGoCalendar,
  onCalendarChanged,
  onSelectWorkout,
  onSelectChoiceOption,
  onPrefillChoiceOption,
  onNutritionUpdated,
  onSessionUpdated,
  onError,
}: CoachChatThreadProps) {
  const { locale, pick } = useI18n();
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
      className="max-h-[300px] sm:max-h-[280px] overflow-y-auto overscroll-contain space-y-2.5 pt-0.5 pr-1"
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
              {statusChips.length > 0 && (
                <div className="rounded-xl bg-white px-3 py-2 flex flex-wrap items-center gap-x-4 gap-y-1.5">
                  {statusChips.map((chip) => {
                    const dotCls = STATUS_TONE_DOT[chip.tone || 'neutral'] || STATUS_TONE_DOT.neutral;
                    return (
                      <div key={`${chip.label}:${chip.value}`} className="inline-flex items-center gap-1.5 min-w-0">
                        <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotCls}`} aria-hidden="true" />
                        <span className="text-[11px] text-[#71717A] shrink-0">{chip.label}</span>
                        <span className="text-[12px] font-semibold text-[#18181B] num-tabular">
                          {chip.value}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}

              <p className="text-[13px] leading-relaxed text-[#27272A] whitespace-pre-line">
                {String(msg.content || '')
                  .replace(/\\r\\n|\\n/g, '\n')
                  .replace(/\n{3,}/g, '\n\n')}
              </p>

              {choiceOptions.length >= 2 && (() => {
                const pendingOptId = !inferredChosenOptionId
                  ? pendingOptionByMsg[msg.id] || null
                  : null;
                const pendingOpt = pendingOptId
                  ? choiceOptions.find((o) => o.id === pendingOptId) || null
                  : null;
                const gridColsCls =
                  choiceOptions.length >= 3
                    ? 'grid grid-cols-1 sm:grid-cols-3 gap-2'
                    : 'grid grid-cols-1 sm:grid-cols-2 gap-2';
                return (
                  <div className="space-y-2">
                    <div className={gridColsCls}>
                      {choiceOptions.map((opt) => {
                        const isChosen = inferredChosenOptionId === opt.id;
                        const isPreviewSelected = !inferredChosenOptionId && pendingOptId === opt.id;
                        const isDisabled = sending || Boolean(inferredChosenOptionId) || !onSelectChoiceOption;
                        const toggleSelect = () => {
                          if (isDisabled) return;
                          setPendingOptionByMsg((prev) => ({
                            ...prev,
                            [msg.id]: prev[msg.id] === opt.id ? '' : opt.id,
                          }));
                        };
                        return (
                          <div
                            key={`${msg.id}_${opt.id}`}
                            role="button"
                            tabIndex={isDisabled ? -1 : 0}
                            aria-disabled={isDisabled}
                            aria-pressed={isChosen || isPreviewSelected}
                            onClick={toggleSelect}
                            onKeyDown={(e) => {
                              if (isDisabled) return;
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                toggleSelect();
                              }
                            }}
                            className={`group flex flex-col justify-between text-left rounded-xl p-3 transition-colors select-none ${
                              isChosen
                                ? 'bg-[#FFF4F0]'
                                : isPreviewSelected
                                  ? 'bg-[#FFF6F2] ring-1 ring-[#D94E1F]/35 cursor-pointer'
                                  : inferredChosenOptionId
                                    ? 'bg-white/70 opacity-55'
                                    : isDisabled
                                      ? 'bg-white'
                                      : 'bg-white hover:bg-[#FFF9F6] cursor-pointer'
                            }`}
                          >
                            <div className="space-y-1.5">
                              <div className="flex items-start justify-between gap-2">
                                <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                                  <span
                                    className={`inline-flex items-center justify-center w-5 h-5 rounded-md text-[11px] font-semibold shrink-0 transition-colors ${
                                      isChosen || isPreviewSelected
                                        ? 'bg-[#D94E1F] text-white'
                                        : opt.recommended
                                          ? 'bg-[#FFF4F0] text-[#D94E1F]'
                                          : 'bg-[#F4F4F0] text-[#52525B]'
                                    }`}
                                  >
                                    {opt.id}
                                  </span>
                                  {opt.recommended && !isChosen && (
                                    <span className="text-[10.5px] font-medium text-[#D94E1F]">
                                      {pick('推荐', 'Best')}
                                    </span>
                                  )}
                                </div>
                                {isChosen ? (
                                  <span className="text-[11px] font-medium text-[#D94E1F] shrink-0">
                                    {pick('✓ 已选', '✓ Chosen')}
                                  </span>
                                ) : !inferredChosenOptionId && onSelectChoiceOption ? (
                                  <span
                                    aria-hidden="true"
                                    className={`mt-0.5 w-4 h-4 rounded-full border shrink-0 flex items-center justify-center transition-colors ${
                                      isPreviewSelected
                                        ? 'border-[#D94E1F] bg-[#D94E1F]'
                                        : 'border-[#D4D4D8] group-hover:border-[#D94E1F]/60'
                                    }`}
                                  >
                                    {isPreviewSelected && (
                                      <span className="w-1.5 h-1.5 rounded-full bg-white" />
                                    )}
                                  </span>
                                ) : null}
                              </div>

                              <div className="text-[13px] font-semibold text-[#18181B] leading-snug">
                                {opt.title}
                              </div>

                              {opt.detail && (
                                <p className="text-[12px] leading-snug text-[#52525B]">
                                  {opt.detail}
                                </p>
                              )}
                            </div>

                            {opt.workout && (
                              <div
                                role={onSelectWorkout ? 'button' : undefined}
                                tabIndex={onSelectWorkout ? 0 : undefined}
                                onClick={(e) => {
                                  if (!onSelectWorkout) return;
                                  e.stopPropagation();
                                  onSelectWorkout(opt.workout!, opt.targetDate || todayYmd);
                                }}
                                onKeyDown={(e) => {
                                  if (!onSelectWorkout) return;
                                  if (e.key === 'Enter' || e.key === ' ') {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    onSelectWorkout(opt.workout!, opt.targetDate || todayYmd);
                                  }
                                }}
                                className={`mt-2.5 pt-2 border-t border-[#F2F2EE] space-y-1.5 rounded-lg -mx-1 px-1 pb-1 transition-colors ${
                                  onSelectWorkout ? 'cursor-pointer hover:bg-[#F7F7F5]' : ''
                                }`}
                              >
                                <div className="flex items-center justify-between gap-2 text-[11px]">
                                  <span className="text-[#71717A] num-tabular">
                                    {formatDuration(opt.workout.duration_seconds, locale)} ·{' '}
                                    {Math.round(opt.workout.normalized_power_pct * 100)}%
                                  </span>
                                  {onSelectWorkout && (
                                    <span className="text-[#52525B] hover:text-[#D94E1F] font-medium transition-colors">
                                      {pick('详情 →', 'Details →')}
                                    </span>
                                  )}
                                </div>
                                <WorkoutBarChart workout={opt.workout} compact height={40} ftp={ftp} />
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>

                    {pendingOpt && !inferredChosenOptionId && onSelectChoiceOption && (
                      <div className="flex items-center justify-end gap-2">
                        {onPrefillChoiceOption && (
                          <button
                            type="button"
                            disabled={sending}
                            onClick={() => {
                              setPendingOptionByMsg((prev) => ({ ...prev, [msg.id]: '' }));
                              onPrefillChoiceOption(pendingOpt, msg.id);
                            }}
                            className="h-8 px-2.5 rounded-lg bg-white hover:bg-[#EFEFEA] text-[12px] font-medium text-[#52525B] hover:text-[#18181B] transition-colors disabled:opacity-45"
                          >
                            {pick('填入微调', 'Edit first')}
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={sending}
                          onClick={() => {
                            if (sending) return;
                            setChosenOptionByMsg((prev) => ({ ...prev, [msg.id]: pendingOpt.id }));
                            setPendingOptionByMsg((prev) => ({ ...prev, [msg.id]: '' }));
                            onSelectChoiceOption(pendingOpt, msg.id);
                          }}
                          className="h-8 px-3.5 rounded-lg bg-[#D94E1F] hover:bg-[#C24118] text-[12px] font-medium text-white transition-colors disabled:opacity-45"
                        >
                          {pick(`确认方案 ${pendingOpt.id}`, `Confirm Option ${pendingOpt.id}`)}
                        </button>
                      </div>
                    )}
                  </div>
                );
              })()}

              {bailoutRule && (
                <div className="rounded-xl bg-white/85 px-3 py-2 flex items-start gap-2 text-[12px] leading-snug text-[#52525B]">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] mt-1.5 shrink-0" aria-hidden="true" />
                  <p className="min-w-0">
                    <span className="font-medium text-[#18181B]">
                      {pick('调整信号：', 'Adjust cue: ')}
                    </span>
                    {bailoutRule}
                  </p>
                </div>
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
