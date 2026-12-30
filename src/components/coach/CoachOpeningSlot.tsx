import { useState } from 'react';
import { apiClient } from '../../services/apiClient';
import { analytics } from '../../services/analytics';
import { useI18n } from '../../i18n';
import type { CoachOpeningHook } from '../../utils/coachOpeningHook';
import type { ActivityRecord, CoachBrainState } from '../../types';

type LegFeel = 'fresh' | 'normal' | 'heavy';

const FEEL_OPTIONS: ReadonlyArray<{ id: LegFeel; zh: string; en: string }> = [
  { id: 'fresh', zh: '轻松', en: 'Fresh' },
  { id: 'normal', zh: '刚好', en: 'Solid' },
  { id: 'heavy', zh: '偏沉', en: 'Heavy' },
];

function resolveCurrentFeel(ride: ActivityRecord): LegFeel | null {
  if (ride.subjectiveFeel) return ride.subjectiveFeel;
  if (typeof ride.feel === 'number') {
    return ride.feel <= 2 ? 'fresh' : ride.feel >= 4 ? 'heavy' : 'normal';
  }
  return null;
}

interface CoachOpeningSlotProps {
  openingHook: CoachOpeningHook;
  compact: boolean;
  onGoConnect?: () => void;
  onActivityUpdated?: (updated: ActivityRecord) => void;
  onBrainUpdated?: (brain: CoachBrainState) => void;
  onError: (msg: string | null) => void;
}

export function CoachOpeningSlot({
  openingHook,
  compact,
  onGoConnect,
  onActivityUpdated,
  onBrainUpdated,
  onError,
}: CoachOpeningSlotProps) {
  const { isEn, pick } = useI18n();
  const [savingFeel, setSavingFeel] = useState<LegFeel | null>(null);
  const [feelEcho, setFeelEcho] = useState<{ activityId: string; text: string } | null>(null);

  const handleQuickFeelCheckin = async (activity: ActivityRecord, feel: LegFeel) => {
    if (savingFeel) return;
    setSavingFeel(feel);
    onError(null);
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
      onError(message || pick('记录腿感失败', 'Could not save leg feel.'));
    } finally {
      setSavingFeel(null);
    }
  };

  const ride = openingHook.hookCase === 'recent_ride' ? openingHook.latestRide : null;
  const currentFeel = ride ? resolveCurrentFeel(ride) : null;

  if (compact) {
    return (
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

        {ride && (
          <div className="inline-flex items-center gap-1 shrink-0">
            <span className="text-[11px] text-[#8A8A93] mr-0.5">{pick('腿感', 'Feel')}</span>
            {FEEL_OPTIONS.map((opt) => {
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
        )}
      </div>
    );
  }

  return (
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

      {ride && (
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
                    {busy ? '…' : `${isEn ? opt.en : opt.zh}${selected ? ' ✓' : ''}`}
                  </button>
                );
              })}
            </div>
          </div>
          {feelEcho && feelEcho.activityId === ride.id && (
            <p className="text-[11px] text-[#15803D] leading-relaxed">{feelEcho.text}</p>
          )}
        </div>
      )}
    </div>
  );
}
