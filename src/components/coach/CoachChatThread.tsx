import { useCallback, useEffect, useRef } from 'react';
import { apiClient } from '../../services/apiClient';
import { analytics } from '../../services/analytics';
import { useI18n } from '../../i18n';
import { getMicroReminderMeta } from '../../utils/supplementReminders';
import {
  CalendarScheduleReceiptCard,
  InlineWorkoutCard,
  MealReceiptCard,
  MicronutrientReceiptCard,
  StrengthReceiptCard,
} from './CoachReceiptCards';
import type {
  CoachChatMessage,
  CoachChatQuota,
  DailyNutritionDashboard,
  Workout,
} from '../../types';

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
  onNutritionUpdated,
  onSessionUpdated,
  onError,
}: CoachChatThreadProps) {
  const { pick } = useI18n();
  const threadRef = useRef<HTMLDivElement>(null);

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

        return (
          <div key={msg.id} className="flex justify-start">
            <div className="max-w-[95%] sm:max-w-[88%] rounded-2xl rounded-tl-md bg-[#F7F7F5] text-[#18181B] px-4 py-3 space-y-2.5">
              <p className="text-[13px] leading-relaxed text-[#27272A] whitespace-pre-line">
                {String(msg.content || '')
                  .replace(/\\r\\n|\\n/g, '\n')
                  .replace(/\n{3,}/g, '\n\n')}
              </p>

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

              {msg.recommendedWorkout && (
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
