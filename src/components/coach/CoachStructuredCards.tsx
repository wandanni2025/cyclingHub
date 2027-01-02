import { useMemo, useState } from 'react';
import { apiClient } from '../../services/apiClient';
import { analytics } from '../../services/analytics';
import { useI18n, localizeWorkoutName } from '../../i18n';
import { getFuelUnitLabel } from '../../utils/multiGelPlanner';
import { WorkoutBarChart } from '../WorkoutBarChart';
import {
  formatDuration,
  type AthleteProfile,
  type CoachChatFuelingCardData,
  type CoachChatMessage,
  type CoachChatPlanPreviewCardData,
  type CoachChatProfileUpdateReceipt,
  type CoachChatQuota,
  type CoachChatRideReviewCardData,
  type CoachChatWeekPlanCardData,
  type CoachReplyChoiceOption,
  type CoachReplyStatusChip,
  type DailyNutritionDashboard,
  type TrainingPlan,
  type Workout,
} from '../../types';

const STATUS_TONE_DOT: Record<NonNullable<CoachReplyStatusChip['tone']>, string> = {
  good: 'bg-[#16A34A]',
  caution: 'bg-[#D97706]',
  alert: 'bg-[#DC2626]',
  neutral: 'bg-[#A1A1AA]',
};

const WEEKDAY_MINI_ZH = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'];
const WEEKDAY_MINI_EN = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const QUALITY_CATEGORIES = new Set([
  'tempo',
  'sweetspot',
  'threshold',
  'vo2max',
  'anaerobic',
  'sprint',
  'quality',
  'long',
]);

export function CoachStatusChipsBar({ chips }: { chips: CoachReplyStatusChip[] }) {
  if (!chips || chips.length === 0) return null;
  return (
    <div className="rounded-xl bg-white px-3 py-2 flex flex-wrap items-center gap-x-4 gap-y-1.5">
      {chips.map((chip) => {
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
  );
}

export function CoachBailoutCue({ text }: { text: string }) {
  const { pick } = useI18n();
  if (!text) return null;
  return (
    <div className="rounded-xl bg-white/85 px-3 py-2 flex items-start gap-2 text-[12px] leading-snug text-[#52525B]">
      <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] mt-1.5 shrink-0" aria-hidden="true" />
      <p className="min-w-0">
        <span className="font-medium text-[#18181B]">{pick('调整信号：', 'Adjust cue: ')}</span>
        {text}
      </p>
    </div>
  );
}

interface CoachChoiceOptionsGridProps {
  messageKey: string;
  options: CoachReplyChoiceOption[];
  chosenOptionId: string | null;
  pendingOptionId: string | null;
  sending: boolean;
  todayYmd: string;
  ftp: number;
  onTogglePending: (optionId: string) => void;
  onConfirmOption?: (option: CoachReplyChoiceOption) => void;
  onPrefillOption?: (option: CoachReplyChoiceOption) => void;
  onSelectWorkout?: (w: Workout, defaultDate?: string) => void;
}

export function CoachChoiceOptionsGrid({
  messageKey,
  options,
  chosenOptionId,
  pendingOptionId,
  sending,
  todayYmd,
  ftp,
  onTogglePending,
  onConfirmOption,
  onPrefillOption,
  onSelectWorkout,
}: CoachChoiceOptionsGridProps) {
  const { locale, pick } = useI18n();
  if (!options || options.length < 2) return null;

  const pendingOpt =
    !chosenOptionId && pendingOptionId
      ? options.find((o) => o.id === pendingOptionId) || null
      : null;

  const gridColsCls =
    options.length >= 3
      ? 'grid grid-cols-1 sm:grid-cols-3 gap-2'
      : 'grid grid-cols-1 sm:grid-cols-2 gap-2';

  return (
    <div className="space-y-2">
      <div className={gridColsCls}>
        {options.map((opt) => {
          const isChosen = chosenOptionId === opt.id;
          const isPreviewSelected = !chosenOptionId && pendingOptionId === opt.id;
          const isDisabled = sending || Boolean(chosenOptionId) || !onConfirmOption;
          const isPlanPreset = opt.actionKind === 'plan_generate' && Boolean(opt.planPreset);
          return (
            <div
              key={`${messageKey}_${opt.id}`}
              role="button"
              tabIndex={isDisabled ? -1 : 0}
              aria-disabled={isDisabled}
              aria-pressed={isChosen || isPreviewSelected}
              onClick={() => {
                if (isDisabled) return;
                onTogglePending(opt.id);
              }}
              onKeyDown={(e) => {
                if (isDisabled) return;
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onTogglePending(opt.id);
                }
              }}
              className={`group flex flex-col justify-between text-left rounded-xl p-3 transition-colors select-none ${
                isChosen
                  ? 'bg-[#FFF4F0]'
                  : isPreviewSelected
                    ? 'bg-[#FFF6F2] ring-1 ring-[#D94E1F]/35 cursor-pointer'
                    : chosenOptionId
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
                    {isPlanPreset && opt.planPreset?.durationWeeks && (
                      <span className="px-1.5 py-0.5 rounded bg-[#F4F4F0] text-[10px] font-medium text-[#52525B] num-tabular">
                        {pick(`${opt.planPreset.durationWeeks}周`, `${opt.planPreset.durationWeeks}w`)}
                      </span>
                    )}
                  </div>
                  {isChosen ? (
                    <span className="text-[11px] font-medium text-[#D94E1F] shrink-0">
                      {pick('✓ 已选', '✓ Chosen')}
                    </span>
                  ) : !chosenOptionId && onConfirmOption ? (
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
                  <p className="text-[12px] leading-snug text-[#52525B]">{opt.detail}</p>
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

      {pendingOpt && !chosenOptionId && onConfirmOption && (
        <div className="flex items-center justify-end gap-2">
          {onPrefillOption && (
            <button
              type="button"
              disabled={sending}
              onClick={() => onPrefillOption(pendingOpt)}
              className="h-8 px-2.5 rounded-lg bg-white hover:bg-[#EFEFEA] text-[12px] font-medium text-[#52525B] hover:text-[#18181B] transition-colors disabled:opacity-45"
            >
              {pick('填入微调', 'Edit first')}
            </button>
          )}
          <button
            type="button"
            disabled={sending}
            onClick={() => onConfirmOption(pendingOpt)}
            className="h-8 px-3.5 rounded-lg bg-[#D94E1F] hover:bg-[#C24118] text-[12px] font-medium text-white transition-colors disabled:opacity-45"
          >
            {pick(`确认方案 ${pendingOpt.id}`, `Confirm Option ${pendingOpt.id}`)}
          </button>
        </div>
      )}
    </div>
  );
}

interface FuelingPlanCardProps {
  messageId?: string;
  todayYmd: string;
  plan: CoachChatFuelingCardData;
  lockedTimeline?: boolean;
  onUnlockPro?: () => void;
  onOpenCabinet?: () => void;
  onNutritionUpdated?: (dashboard: DailyNutritionDashboard) => void;
  onSessionUpdated?: (messages: CoachChatMessage[], quota: CoachChatQuota) => void;
  onError?: (msg: string | null) => void;
}

export function FuelingPlanCard({
  messageId,
  todayYmd,
  plan,
  lockedTimeline = false,
  onUnlockPro,
  onOpenCabinet,
  onNutritionUpdated,
  onSessionUpdated,
  onError,
}: FuelingPlanCardProps) {
  const { locale, isEn, pick } = useI18n();
  const [logging, setLogging] = useState(false);
  const [loggedDone, setLoggedDone] = useState(Boolean(plan.loggedToMeal));

  const handleLogMeal = async () => {
    if (logging || loggedDone || !plan.needsCarbs || plan.packItems.length === 0) return;
    setLogging(true);
    onError?.(null);
    try {
      const structuredItems = plan.packItems.map((it) => ({
        name: it.name,
        portion: `${it.count}${getFuelUnitLabel(it.kind, it.count, locale, it.name)}`,
        kcal: Math.round(it.carbG * 4),
        carbG: it.carbG,
        proteinG: 0,
        fatG: 0,
        source: 'custom' as const,
      }));
      const rawText = isEn
        ? `On-bike fuel (${plan.workoutName}): ${plan.packSummary}`
        : `车上补给（${plan.workoutName}）：${plan.packSummary}`;
      const noteParts: string[] = [];
      if (plan.sodiumMg > 0) {
        noteParts.push(isEn ? `Sodium ${plan.sodiumMg}mg` : `含钠 ${plan.sodiumMg}mg`);
      }
      if (plan.caffeineMg > 0) {
        noteParts.push(isEn ? `Caffeine ${plan.caffeineMg}mg` : `咖啡因 ${plan.caffeineMg}mg`);
      }
      const res = await apiClient.logNutritionMeal({
        date: todayYmd,
        slot: 'ride_fuel',
        rawText,
        structuredItems,
        aiNote:
          noteParts.length > 0
            ? isEn
              ? `Fueling card · ${noteParts.join(' · ')}`
              : `车上补给卡直记 · ${noteParts.join(' · ')}`
            : isEn
              ? 'Logged from Fueling Plan Card'
              : '车上补给卡直记',
      });
      setLoggedDone(true);
      onNutritionUpdated?.(res.dashboard);
      if (messageId && onSessionUpdated) {
        apiClient
          .markFuelingPlanLogged({ messageId, date: todayYmd })
          .then((s) => onSessionUpdated(s.messages, s.quota))
          .catch(() => {});
      }
      analytics.track('coach_fueling_card_log_meal', {
        totalCarbG: plan.totalCarbG,
        durationMin: plan.durationMin,
      });
    } catch (err: unknown) {
      onError?.(
        err instanceof Error ? err.message : pick('记入今日饮食失败', 'Failed to log fueling')
      );
    } finally {
      setLogging(false);
    }
  };

  return (
    <div className="rounded-xl bg-white overflow-hidden">
      <div className="px-3.5 py-2.5 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] shrink-0" />
            <span className="text-[12.5px] font-semibold text-[#18181B] truncate">
              {plan.workoutName}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1 shrink-0">
            {plan.appliedConstraints?.map((c) => (
              <span
                key={c}
                className="px-1.5 py-0.5 rounded bg-[#EEF6F0] text-[#15803D] text-[10px] font-medium"
              >
                {c}
              </span>
            ))}
            <span className="text-[11px] text-[#71717A] num-tabular">
              {plan.durationMin}m
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[11.5px] num-tabular">
          <span className="text-[#18181B] font-semibold">
            {plan.totalCarbG}g {pick('碳水', 'carbs')}
          </span>
          {plan.carbGPerHour > 0 && (
            <span className="text-[#52525B]">{plan.carbGPerHour} g/h</span>
          )}
          <span className="text-[#52525B]">
            {isEn ? `${plan.bottles} btl · ${plan.fluidMl}ml` : `${plan.bottles} 壶 · ${plan.fluidMl}ml`}
          </span>
          <span className="text-[#52525B]">
            {pick('钠', 'Na')} {plan.sodiumMg}mg
          </span>
          {plan.caffeineMg > 0 && (
            <span className="px-1.5 py-0.5 rounded bg-[#FEF2F0] text-[#D94E1F] text-[10.5px] font-medium">
              {plan.caffeineMg}mg {pick('咖啡因', 'caf')}
            </span>
          )}
        </div>
      </div>

      {plan.timeline.length > 0 && (() => {
        const shouldGateTail = Boolean(lockedTimeline && onUnlockPro && plan.timeline.length > 2);
        const visibleSteps = shouldGateTail ? plan.timeline.slice(0, 2) : plan.timeline;
        const hiddenSteps = shouldGateTail ? plan.timeline.slice(2) : [];
        return (
          <div className="px-3.5 py-1 border-t border-[#ECECE7]">
            <div className="divide-y divide-[#F2F2EE]">
              {visibleSteps.map((step, idx) => {
                const isCaf = Boolean(step.isCaffeine);
                return (
                  <div
                    key={`${step.minuteLabel}_${idx}`}
                    className="py-1.5 flex items-start sm:items-baseline justify-between gap-2.5 text-[11.5px] num-tabular"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-baseline sm:gap-2.5 min-w-0 flex-1">
                      <span
                        className={`sm:w-[4.5rem] shrink-0 font-semibold ${
                          isCaf ? 'text-[#D94E1F]' : 'text-[#52525B]'
                        }`}
                      >
                        {step.minuteLabel}
                      </span>
                      <span className="text-[#71717A] min-w-0 leading-snug">{step.phaseAnchor}</span>
                    </div>
                    <span
                      className={`font-medium text-right shrink-0 ${
                        isCaf ? 'text-[#D94E1F]' : 'text-[#18181B]'
                      }`}
                    >
                      {step.itemText}
                    </span>
                  </div>
                );
              })}
            </div>
            {hiddenSteps.length > 0 && (
              <div className="relative pt-1 pb-2 border-t border-[#F2F2EE]">
                <div className="divide-y divide-[#F2F2EE] blur-[3.5px] opacity-55 select-none pointer-events-none" aria-hidden="true">
                  {hiddenSteps.slice(0, 2).map((step, idx) => (
                    <div
                      key={`locked_${idx}`}
                      className="py-1.5 flex items-baseline justify-between gap-2.5 text-[11.5px] num-tabular"
                    >
                      <span className="font-semibold text-[#52525B]">{step.minuteLabel}</span>
                      <span className="text-[#71717A] truncate">{step.phaseAnchor}</span>
                      <span className="font-medium text-[#18181B]">{step.itemText}</span>
                    </div>
                  ))}
                </div>
                <div className="inset-x-0 bottom-1.5 flex justify-center pt-1">
                  <button
                    type="button"
                    onClick={onUnlockPro}
                    className="h-7.5 px-3.5 rounded-lg bg-[#D94E1F] hover:bg-[#C24118] text-white text-[11.5px] font-medium shadow-2xs transition-colors num-tabular"
                  >
                    {pick(
                      `解锁剩余 ${hiddenSteps.length} 个吃胶与控咖节点 · Pro`,
                      `Unlock ${hiddenSteps.length} timed gel & caffeine cues · Pro`
                    )}
                  </button>
                </div>
              </div>
            )}
          </div>
        );
      })()}

      <div className="px-3.5 py-2 border-t border-[#ECECE7] bg-[#FAFAF8] flex flex-wrap items-center justify-between gap-2">
        {onOpenCabinet ? (
          <button
            type="button"
            onClick={onOpenCabinet}
            className="text-[11.5px] font-medium text-[#52525B] hover:text-[#18181B] transition-colors"
          >
            {pick('调补剂柜', 'Edit Cabinet')}
          </button>
        ) : (
          <span className="text-[11px] text-[#71717A]">{plan.sourceLabel}</span>
        )}
        {plan.needsCarbs && plan.packItems.length > 0 && (
          <button
            type="button"
            disabled={logging || loggedDone}
            onClick={() => void handleLogMeal()}
            className={`h-7 px-2.5 rounded-lg text-[11.5px] font-medium transition-colors disabled:opacity-70 ${
              loggedDone
                ? 'bg-[#EEFDF3] text-[#15803D]'
                : 'bg-[#18181B] text-white hover:bg-[#D94E1F]'
            }`}
          >
            {logging
              ? pick('记录中…', 'Logging…')
              : loggedDone
                ? pick('✓ 已记入今日饮食', '✓ Logged to today')
                : pick('一键记入今日饮食', 'Log to Today')}
          </button>
        )}
      </div>
    </div>
  );
}

interface WeekPlanCardProps {
  weekPlan: CoachChatWeekPlanCardData;
  todayYmd?: string;
  icuConnected?: boolean;
  onSelectWorkout?: (w: Workout, defaultDate?: string) => void;
  onApplyPlan?: () => void;
  applyingPlan?: boolean;
  onSyncIcu?: () => void;
  syncingIcu?: boolean;
  icuSyncedDone?: boolean;
  onUndo?: () => void;
  undoing?: boolean;
  undone?: boolean;
}

export function WeekPlanCard({
  weekPlan,
  todayYmd,
  icuConnected,
  onSelectWorkout,
  onApplyPlan,
  applyingPlan,
  onSyncIcu,
  syncingIcu,
  icuSyncedDone,
  onUndo,
  undoing,
  undone,
}: WeekPlanCardProps) {
  const { locale, isEn, pick } = useI18n();
  const wdLabels = isEn ? WEEKDAY_MINI_EN : WEEKDAY_MINI_ZH;
  const totalHrs = Math.round((weekPlan.totalDurationMin / 60) * 10) / 10;

  return (
    <div className="rounded-xl bg-white p-3 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[12px] font-semibold text-[#18181B]">{weekPlan.weekLabel}</span>
        <span className="text-[11px] font-medium text-[#52525B] num-tabular">
          {pick(`周总 ${weekPlan.totalTss} TSS · ${totalHrs}h`, `${weekPlan.totalTss} TSS · ${totalHrs}h`)}
        </span>
      </div>

      {/* Mobile: clean horizontal scroll snap strip; Desktop: crisp 7-col grid */}
      <div className="flex sm:grid sm:grid-cols-7 gap-1.5 overflow-x-auto sm:overflow-visible snap-x no-scrollbar -mx-0.5 px-0.5 pb-0.5">
        {weekPlan.days.map((day) => {
          const isQuality = Boolean(day.category && QUALITY_CATEGORIES.has(day.category));
          const isToday = Boolean(todayYmd && day.date === todayYmd);
          const clickable = Boolean(!day.isRest && day.workout && onSelectWorkout);
          const shortTitle = day.isRest
            ? pick('休', 'Rest')
            : localizeWorkoutName(day.title, locale).split(' · ')[0];
          return (
            <button
              key={day.date}
              type="button"
              disabled={!clickable}
              onClick={() => {
                if (clickable && day.workout && onSelectWorkout) {
                  onSelectWorkout(day.workout, day.date);
                }
              }}
              className={`w-[86px] sm:w-auto shrink-0 snap-start rounded-lg p-2 text-left flex flex-col justify-between min-h-[68px] transition-colors ${
                day.isRest
                  ? 'bg-[#F7F7F5] text-[#A1A1AA]'
                  : isQuality
                    ? 'bg-[#FFF6F2] text-[#18181B] hover:bg-[#FFECE4]'
                    : 'bg-[#F7F7F5] text-[#18181B] hover:bg-[#EFEFEA]'
              } ${isToday ? 'ring-1 ring-[#18181B]/25' : ''} ${clickable ? 'cursor-pointer' : 'cursor-default'}`}
            >
              <div className="flex items-center justify-between gap-1 w-full">
                <span className="text-[10.5px] font-medium text-[#71717A] num-tabular">
                  {wdLabels[day.weekday]}
                </span>
                {!day.isRest && isQuality && (
                  <span className="w-1.5 h-1.5 rounded-full bg-[#D94E1F] shrink-0" />
                )}
              </div>
              <div className="text-[11px] font-semibold leading-tight line-clamp-2 mt-1">
                {shortTitle}
              </div>
              <div className="text-[10px] text-[#71717A] num-tabular mt-1">
                {day.isRest ? '—' : `${day.durationMin}m · ${day.tss}`}
              </div>
            </button>
          );
        })}
      </div>

      {!undone && (onApplyPlan || (icuConnected && onSyncIcu) || onUndo) && (
        <div className="flex items-center justify-end gap-3 pt-1 border-t border-[#F2F2EE] text-[11.5px]">
          {onApplyPlan && !weekPlan.applied && (
            <button
              type="button"
              disabled={applyingPlan}
              onClick={onApplyPlan}
              className="h-7 px-3 rounded-lg bg-[#D94E1F] hover:bg-[#C24118] text-white font-medium transition-colors disabled:opacity-50"
            >
              {applyingPlan ? pick('应用中…', 'Applying…') : pick('一键应用', 'Apply')}
            </button>
          )}
          {icuConnected && onSyncIcu && (
            icuSyncedDone ? (
              <span className="text-[#15803D] font-medium">{pick('✓ 已同步 ICU', '✓ Synced ICU')}</span>
            ) : (
              <button
                type="button"
                disabled={syncingIcu}
                onClick={onSyncIcu}
                className="font-medium text-[#52525B] hover:text-[#18181B] transition-colors disabled:opacity-50"
              >
                {syncingIcu ? pick('同步中…', 'Syncing…') : pick('同步 ICU', 'Sync ICU')}
              </button>
            )
          )}
          {onUndo && (
            <button
              type="button"
              disabled={undoing}
              onClick={onUndo}
              className="text-[#71717A] hover:text-[#B42318] transition-colors disabled:opacity-50"
            >
              {undoing ? pick('撤销中…', 'Undoing…') : pick('撤销', 'Undo')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

interface RideReviewCardProps {
  ride: CoachChatRideReviewCardData;
  onAskRecoveryMeal?: (prompt: string) => void;
}

export function RideReviewCard({ ride, onAskRecoveryMeal }: RideReviewCardProps) {
  const { locale, pick } = useI18n();
  const metrics = useMemo(
    () => [
      { label: pick('时长', 'Time'), value: formatDuration(ride.movingSec, locale) },
      { label: 'NP', value: `${ride.npWatts}W` },
      { label: 'IF', value: ride.intensityFactor.toFixed(2) },
      { label: 'TSS', value: `${ride.tss}` },
      ...(ride.decouplingPct !== null && ride.decouplingPct !== undefined
        ? [{ label: pick('解耦', 'Decouple'), value: `${ride.decouplingPct}%` }]
        : []),
      ...(ride.ef !== null && ride.ef !== undefined ? [{ label: 'EF', value: ride.ef.toFixed(2) }] : []),
    ],
    [ride, locale, pick]
  );

  const recoveryPrompt = pick(
    `结合我刚骑完的「${ride.name}」（${formatDuration(ride.movingSec, locale)}、消耗 ${ride.workKj} kJ、NP ${ride.npWatts}W、${ride.tss} TSS），帮我算一下这场骑后的恢复餐碳蛋比例怎么吃`,
    `Calculate my post-ride recovery meal carbs and protein for "${ride.name}" (${formatDuration(ride.movingSec, locale)}, ${ride.workKj} kJ, NP ${ride.npWatts}W, ${ride.tss} TSS).`
  );

  return (
    <div className="rounded-xl bg-white p-3 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="w-1.5 h-1.5 rounded-full bg-[#18181B] shrink-0" />
          <span className="text-[12.5px] font-semibold text-[#18181B] truncate">{ride.name}</span>
        </div>
        <span className="text-[11px] text-[#71717A] num-tabular shrink-0">{ride.date.slice(5)}</span>
      </div>

      <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 pt-1 border-t border-[#F2F2EE]">
        {metrics.map((m) => (
          <div key={m.label} className="min-w-0">
            <div className="text-[10px] text-[#71717A]">{m.label}</div>
            <div className="text-[12.5px] font-semibold text-[#18181B] num-tabular">{m.value}</div>
          </div>
        ))}
      </div>

      {onAskRecoveryMeal && (
        <div className="flex justify-end pt-1 border-t border-[#F2F2EE]">
          <button
            type="button"
            onClick={() => onAskRecoveryMeal(recoveryPrompt)}
            className="h-7 px-2.5 rounded-lg bg-[#F7F7F5] hover:bg-[#FFF4F0] text-[#18181B] hover:text-[#D94E1F] text-[11.5px] font-medium transition-colors"
          >
            {pick('算这场恢复餐', 'Recovery meal')}
          </button>
        </div>
      )}
    </div>
  );
}

interface ProfileUpdateReceiptCardProps {
  messageId: string;
  todayYmd: string;
  receipt: CoachChatProfileUpdateReceipt;
  onProfileUpdated?: (profile: AthleteProfile) => void;
  onNutritionUpdated?: (dashboard: DailyNutritionDashboard) => void;
  onSessionUpdated: (messages: CoachChatMessage[], quota: CoachChatQuota) => void;
  onError: (msg: string | null) => void;
}

export function ProfileUpdateReceiptCard({
  messageId,
  todayYmd,
  receipt,
  onProfileUpdated,
  onNutritionUpdated,
  onSessionUpdated,
  onError,
}: ProfileUpdateReceiptCardProps) {
  const { isEn, pick } = useI18n();
  const [undoing, setUndoing] = useState(false);

  const handleUndo = async () => {
    setUndoing(true);
    onError(null);
    try {
      const res = await apiClient.undoCoachChatProfile({ messageId, date: todayYmd });
      onSessionUpdated(res.messages, res.quota);
      if (res.profile) onProfileUpdated?.(res.profile);
      if (res.nutritionDashboard) onNutritionUpdated?.(res.nutritionDashboard);
      analytics.track('coach_chat_profile_update_undo');
    } catch (err: unknown) {
      onError(err instanceof Error ? err.message : pick('撤销失败', 'Failed to undo'));
    } finally {
      setUndoing(false);
    }
  };

  return (
    <div className="rounded-xl bg-white px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
      {receipt.undone ? (
        <span className="text-[#A1A1AA]">{pick('已撤销档案更新', 'Profile update undone')}</span>
      ) : (
        <>
          <div className="flex items-center gap-2 min-w-0 flex-wrap num-tabular">
            <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E] shrink-0" />
            <span className="font-medium text-[#18181B]">
              {receipt.changes
                .map((c) => `${isEn ? c.labelEn : c.labelZh} ${c.fromText} → ${c.toText}`)
                .join(' · ')}
            </span>
          </div>
          <button
            type="button"
            disabled={undoing}
            onClick={() => void handleUndo()}
            className="text-[#71717A] hover:text-[#B42318] transition-colors shrink-0 disabled:opacity-50"
          >
            {undoing ? pick('撤销中…', 'Undoing…') : pick('撤销', 'Undo')}
          </button>
        </>
      )}
    </div>
  );
}

interface PlanPreviewReceiptCardProps {
  preview: CoachChatPlanPreviewCardData;
  todayYmd: string;
  isPro?: boolean;
  onOpenPro?: (trigger?: string) => void;
  onSelectWorkout?: (w: Workout, defaultDate?: string) => void;
  onPlanUpdated?: (plan: TrainingPlan) => void;
  onGoPlan?: () => void;
  onGoCalendar?: (focusDate?: string) => void;
  onCalendarChanged?: () => void;
  onError?: (msg: string | null) => void;
}

export function PlanPreviewReceiptCard({
  preview,
  todayYmd,
  isPro = false,
  onOpenPro,
  onSelectWorkout,
  onPlanUpdated,
  onGoPlan,
  onGoCalendar,
  onCalendarChanged,
  onError,
}: PlanPreviewReceiptCardProps) {
  const { pick } = useI18n();
  const [applying, setApplying] = useState(false);
  const [applied, setApplied] = useState(Boolean(preview.applied));

  const handleApply = async () => {
    if (applying || applied) return;
    if (!isPro && preview.totalWeeks >= 2 && onOpenPro) {
      analytics.track('pro_gate_intercept', {
        surface: 'coach_chat_plan_preview',
        totalWeeks: preview.totalWeeks,
      });
      onOpenPro('plan_apply_4wk');
      return;
    }
    setApplying(true);
    onError?.(null);
    try {
      const res = await apiClient.applyPlanToCalendar(false);
      setApplied(true);
      onPlanUpdated?.(res.plan);
      onCalendarChanged?.();
      analytics.track('coach_chat_plan_preview_apply', {
        totalWeeks: res.plan.totalWeeks,
        goalMode: res.plan.input.goalMode,
      });
    } catch (err: unknown) {
      const e = err as { code?: string; status?: number; message?: string };
      if ((e?.code === 'pro_required' || e?.status === 403) && onOpenPro) {
        onOpenPro('plan_apply_4wk');
        return;
      }
      onError?.(
        err instanceof Error ? err.message : pick('应用计划失败', 'Failed to apply plan')
      );
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className="space-y-2">
      <div className="rounded-xl bg-white p-3 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-[13px] font-semibold text-[#18181B] leading-snug truncate">
              {preview.planName}
            </div>
            <div className="text-[11px] text-[#71717A] num-tabular mt-0.5">
              {pick(
                `${preview.totalWeeks} 周 · 约 ${preview.weeklyHours}h/周 · ${preview.startDate.slice(5)}–${preview.endDate.slice(5)}`,
                `${preview.totalWeeks}w · ~${preview.weeklyHours}h/wk · ${preview.startDate.slice(5)}–${preview.endDate.slice(5)}`
              )}
            </div>
          </div>
          <span
            className={`px-2 py-0.5 rounded-md text-[10.5px] font-medium shrink-0 ${
              applied ? 'bg-[#EEFDF3] text-[#15803D]' : 'bg-[#FFF4F0] text-[#D94E1F]'
            }`}
          >
            {applied ? pick('已应用日历', 'Active') : pick('草稿预览', 'Draft')}
          </span>
        </div>

        {preview.phases.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] text-[#52525B] num-tabular">
            {preview.phases.map((ph, idx) => (
              <span key={`${ph.phase}_${idx}`} className="px-2 py-0.5 rounded bg-[#F7F7F5]">
                {ph.label} · {ph.weeks}w
              </span>
            ))}
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-1 border-t border-[#F2F2EE]">
          {onGoPlan && (
            <button
              type="button"
              onClick={onGoPlan}
              className="h-7.5 px-2.5 rounded-lg bg-[#F7F7F5] hover:bg-[#EFEFEA] text-[11.5px] font-medium text-[#18181B] transition-colors"
            >
              {pick('预览完整课表', 'View Full Plan')}
            </button>
          )}
          {applied && onGoCalendar ? (
            <button
              type="button"
              onClick={() => onGoCalendar(preview.startDate)}
              className="h-7.5 px-3 rounded-lg bg-[#EEFDF3] text-[11.5px] font-medium text-[#15803D]"
            >
              {pick('去日历 →', 'Calendar →')}
            </button>
          ) : (
            <button
              type="button"
              disabled={applying}
              onClick={() => void handleApply()}
              className="h-7.5 px-3 rounded-lg bg-[#D94E1F] hover:bg-[#C24118] text-[11.5px] font-medium text-white transition-colors disabled:opacity-50"
            >
              {applying ? pick('应用中…', 'Applying…') : pick('应用到日历', 'Apply to Calendar')}
            </button>
          )}
        </div>
      </div>

      {preview.week1 && (
        <WeekPlanCard
          weekPlan={{ ...preview.week1, applied }}
          todayYmd={todayYmd}
          onSelectWorkout={onSelectWorkout}
        />
      )}
    </div>
  );
}
