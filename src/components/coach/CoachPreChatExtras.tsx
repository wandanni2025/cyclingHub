import { useEffect, useMemo, useState } from 'react';
import { apiClient } from '../../services/apiClient';
import { analytics } from '../../services/analytics';
import { useI18n } from '../../i18n';
import {
  buildPendingSupplementReminders,
  type SmartMicroReminderItem,
} from '../../utils/supplementReminders';
import type { CoachOpeningChip } from '../../utils/coachOpeningHook';
import type {
  ActivityRecord,
  CoachBrainState,
  DailyNutritionDashboard,
  MicronutrientKey,
} from '../../types';

interface CoachPreChatExtrasProps {
  chips: CoachOpeningChip[];
  inputFocusMode: 'none' | 'meal' | 'strength';
  dimChips?: boolean;
  sending: boolean;
  onChipClick: (chip: CoachOpeningChip) => void;
  coachBrain?: CoachBrainState;
  nutritionToday: DailyNutritionDashboard | null;
  activities: ActivityRecord[];
  todayYmd: string;
  onNutritionUpdated?: (dashboard: DailyNutritionDashboard) => void;
  onBrainUpdated?: (brain: CoachBrainState) => void;
  onError: (msg: string | null) => void;
}

export function CoachPreChatExtras({
  chips,
  inputFocusMode,
  dimChips = false,
  sending,
  onChipClick,
  coachBrain,
  nutritionToday,
  activities,
  todayYmd,
  onNutritionUpdated,
  onBrainUpdated,
  onError,
}: CoachPreChatExtrasProps) {
  const { isEn, pick } = useI18n();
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
    onError(null);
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
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : undefined;
      onError(message || pick('补剂打卡失败，请重试', 'Failed to log supplement'));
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

  const payoff = nutritionToday?.weeklyPayoff;
  const compactPayoffParts = useMemo(() => {
    if (!payoff || (payoff.activeRecordDays7d < 1 && payoff.rides7d < 1)) return [];
    const parts: Array<{ text: string; emphasize?: boolean }> = [];
    if (payoff.activeRecordDays7d > 0) {
      parts.push({
        text: isEn
          ? `${payoff.unlocked5d ? '✓ ' : ''}Last 7d · ${payoff.activeRecordDays7d}d logged`
          : `${payoff.unlocked5d ? '✓ ' : ''}近 7 天已记 ${payoff.activeRecordDays7d} 天`,
        emphasize: payoff.unlocked5d,
      });
    } else if (payoff.rides7d > 0) {
      parts.push({
        text: isEn
          ? `Last 7d · ${payoff.rides7d} ride${payoff.rides7d === 1 ? '' : 's'}`
          : `近 7 天骑行 ${payoff.rides7d} 场`,
      });
    }

    const rawHeadline = isEn ? payoff.headlineEn : payoff.headlineZh;
    const rawSegments = rawHeadline
      .split(' · ')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(1); // drop redundant first segment ("近 7 天已打卡 N 天" / "N/7d logged")

    for (const seg of rawSegments) {
      const cleaned = isEn
        ? seg.replace(/\s*\(~[^)]*pure fat\)/i, '').replace(/\s*banked$/i, '')
        : seg
            .replace(/^累计干净缺口\s*/, '缺口 ')
            .replace(/（≈\s*\d+g\s*纯脂）/, '')
            .replace(/^累计做功\s*/, '');
      const isHighlight = /新高|PR|PB|突破|效率/i.test(cleaned);
      parts.push({ text: cleaned, emphasize: isHighlight });
    }
    return parts;
  }, [payoff, isEn]);
  const showPayoff = compactPayoffParts.length > 0;

  return (
    <>
      {/* Context-Aware 1-Tap Starter Chips (max 5) */}
      <div
        className={`flex flex-wrap items-center gap-2 transition-opacity duration-150 ${
          dimChips ? 'opacity-35' : 'opacity-100'
        }`}
      >
        {chips.slice(0, 5).map((chip) => {
          const isActive =
            (chip.action === 'focus_meal' && inputFocusMode === 'meal') ||
            (chip.action === 'focus_strength' && inputFocusMode === 'strength');
          return (
            <button
              key={chip.id}
              type="button"
              disabled={sending}
              onClick={() => onChipClick(chip)}
              className={`px-3 py-1.5 rounded-[10px] text-xs leading-snug transition-colors disabled:opacity-50 ${
                isActive ? 'chip-selected' : 'chip-selectable'
              }`}
            >
              {chip.label}
            </button>
          );
        })}
      </div>

      {/* Zero-Noise In-App Smart Supplement Micro-Reminder */}
      {((!reminderSnoozedToday && pendingMicroReminders.length > 0) || reminderDoneToast) && (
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
              <span className="text-[11px] font-medium text-[#15803D]">✓ {reminderDoneToast}</span>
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

      {/* Quiet Single-Line 7-Day Telemetry (Zero-Noise Editorial Hairline) */}
      {showPayoff && payoff && (
        <div className="pt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-[#71717A] num-tabular">
          <span
            aria-hidden="true"
            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
              payoff.unlocked5d ? 'bg-[#16A34A]' : 'bg-[#D4D4D8]'
            }`}
          />
          {compactPayoffParts.map((part, idx) => (
            <span key={`${idx}_${part.text}`} className="inline-flex items-center gap-2">
              {idx > 0 && <span className="text-[#D4D4D8]">·</span>}
              <span
                className={
                  part.emphasize
                    ? payoff.unlocked5d && idx === 0
                      ? 'font-medium text-[#15803D]'
                      : 'font-medium text-[#18181B]'
                    : undefined
                }
              >
                {part.text}
              </span>
            </span>
          ))}
        </div>
      )}
    </>
  );
}
