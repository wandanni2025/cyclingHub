import { useEffect, useRef, useState } from 'react';
import { apiClient } from '../../services/apiClient';
import { analytics } from '../../services/analytics';
import { useI18n } from '../../i18n';
import type { CoachOpeningHook, PostRideHookMeta } from '../../utils/coachOpeningHook';
import type { ActivityRecord, CoachBrainState } from '../../types';

type LegFeel = 'fresh' | 'normal' | 'heavy';

const FEEL_OPTIONS: ReadonlyArray<{ id: LegFeel; zh: string; en: string }> = [
  { id: 'fresh', zh: '轻松', en: 'Fresh' },
  { id: 'normal', zh: '刚好', en: 'Solid' },
  { id: 'heavy', zh: '偏累', en: 'Heavy' },
];

function resolveCurrentFeel(ride: ActivityRecord): LegFeel | null {
  if (ride.subjectiveFeel) return ride.subjectiveFeel;
  if (typeof ride.feel === 'number' && ride.feel > 0) {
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
  onPostRideImpression?: (meta: PostRideHookMeta) => void;
  onError: (msg: string | null) => void;
}

export function CoachOpeningSlot({
  openingHook,
  compact,
  onGoConnect,
  onActivityUpdated,
  onBrainUpdated,
  onPostRideImpression,
  onError,
}: CoachOpeningSlotProps) {
  const { isEn, pick } = useI18n();
  const cardRef = useRef<HTMLDivElement>(null);
  const [savingFeel, setSavingFeel] = useState<LegFeel | null>(null);
  const [optimisticRatedId, setOptimisticRatedId] = useState<string | null>(null);
  const [feelEcho, setFeelEcho] = useState<{ activityId: string; text: string } | null>(null);

  const postRideMeta =
    !compact && openingHook.hookCase === 'recent_ride' ? openingHook.postRideMeta ?? null : null;

  useEffect(() => {
    if (!postRideMeta || !onPostRideImpression) return;
    const node = cardRef.current;
    if (!node) return;

    let timer: number | null = null;
    let isIntersecting = typeof IntersectionObserver === 'undefined';

    const clearTimer = () => {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
    };

    const syncVisibilityTimer = () => {
      const tabVisible =
        typeof document === 'undefined' || document.visibilityState === 'visible';
      if (isIntersecting && tabVisible) {
        if (timer === null) {
          timer = window.setTimeout(() => {
            timer = null;
            onPostRideImpression(postRideMeta);
          }, 1000);
        }
      } else {
        clearTimer();
      }
    };

    let observer: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(
        (entries) => {
          const entry = entries[0];
          isIntersecting = Boolean(entry && entry.isIntersecting && entry.intersectionRatio >= 0.25);
          syncVisibilityTimer();
        },
        { threshold: [0, 0.25, 0.5] }
      );
      observer.observe(node);
    } else {
      syncVisibilityTimer();
    }

    document.addEventListener('visibilitychange', syncVisibilityTimer);

    return () => {
      clearTimer();
      observer?.disconnect();
      document.removeEventListener('visibilitychange', syncVisibilityTimer);
    };
  }, [postRideMeta, onPostRideImpression]);

  const handleQuickFeelCheckin = async (activity: ActivityRecord, feel: LegFeel) => {
    if (savingFeel) return;
    if (openingHook.postRideMeta) {
      onPostRideImpression?.(openingHook.postRideMeta);
    }
    setSavingFeel(feel);
    setOptimisticRatedId(activity.id);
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
      window.setTimeout(() => {
        setFeelEcho((prev) => (prev?.activityId === activity.id ? null : prev));
      }, 2400);
    } catch (err: unknown) {
      setOptimisticRatedId(null);
      const message = err instanceof Error ? err.message : undefined;
      onError(message || pick('记录体感失败', 'Could not save post-ride feel.'));
    } finally {
      setSavingFeel(null);
    }
  };

  const ride = openingHook.hookCase === 'recent_ride' ? openingHook.latestRide : null;
  const currentFeel = ride ? resolveCurrentFeel(ride) : null;
  const isAlreadyRated = Boolean(currentFeel) || Boolean(ride && optimisticRatedId === ride.id);
  const activeEcho = ride && feelEcho?.activityId === ride.id ? feelEcho.text : null;

  if (compact) {
    // Once rated (or when there is no unrated recent ride), auto-dismiss the bar completely!
    if (activeEcho) {
      return (
        <div className="rounded-xl bg-[#EEFDF3] px-3.5 py-2 text-[11.5px] font-medium text-[#15803D] leading-snug">
          ✓ {activeEcho}
        </div>
      );
    }
    if (!ride || isAlreadyRated) {
      return null;
    }

    return (
      <div className="rounded-xl bg-[#F7F7F5] px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="inline-flex items-center gap-1.5 text-[11px] text-[#71717A] num-tabular min-w-0 truncate">
          <span className="w-1.5 h-1.5 rounded-full shrink-0 bg-[#22C55E]" />
          <span className="truncate">
            {openingHook.eyebrow}
            {` · ${ride.name}`}
          </span>
        </span>

        <div className="inline-flex items-center gap-1 shrink-0">
          <span className="text-[11px] text-[#8A8A93] mr-0.5">
            {pick('骑完感觉', 'Feel')}
          </span>
          {FEEL_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              disabled={Boolean(savingFeel)}
              onClick={() => handleQuickFeelCheckin(ride, opt.id)}
              className="px-2 py-0.5 rounded-md text-[11px] font-medium bg-white text-[#52525B] hover:text-[#18181B] transition-colors disabled:opacity-50"
            >
              {savingFeel === opt.id ? '…' : isEn ? opt.en : opt.zh}
            </button>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div ref={cardRef} className="rounded-2xl bg-[#F7F7F5] px-4 py-3.5 space-y-2">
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

      {ride && (!isAlreadyRated || activeEcho) && (
        <div className="pt-2 border-t border-[#ECECE7]">
          {activeEcho ? (
            <p className="text-[11.5px] font-medium text-[#15803D] leading-relaxed">
              ✓ {activeEcho}
            </p>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] text-[#71717A]">
                {openingHook.postRideMeta && openingHook.postRideMeta.daysSinceRide >= 2
                  ? pick('那场骑完感觉：', 'How did that ride feel?')
                  : openingHook.postRideMeta && openingHook.postRideMeta.daysSinceRide === 1
                    ? pick('昨天这场感觉：', 'How did yesterday feel?')
                    : pick('这场骑完感觉：', 'How did this ride feel?')}
              </span>
              <div className="flex items-center gap-1.5">
                {FEEL_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={Boolean(savingFeel)}
                    onClick={() => handleQuickFeelCheckin(ride, opt.id)}
                    className="px-2.5 py-0.5 rounded-lg text-[11px] font-medium bg-white text-[#52525B] hover:text-[#18181B] transition-colors disabled:opacity-50"
                  >
                    {savingFeel === opt.id ? '…' : isEn ? opt.en : opt.zh}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
