import { useEffect, useMemo, useRef, useState } from 'react';
import { apiClient } from '../../services/apiClient';
import { analytics } from '../../services/analytics';
import { useI18n } from '../../i18n';
import type { CoachOpeningHook, PostRideHookMeta } from '../../utils/coachOpeningHook';
import {
  calculatePostRideRecoveryFuel,
  type PostRideRecoveryFuelPrescription,
} from '../../utils/postRideRecoveryFuel';
import type {
  ActivityRecord,
  CoachBrainState,
  NutritionGoal,
  ScheduledWorkoutItem,
  TrainingPlan,
} from '../../types';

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

export interface ZeroDataQuickStartParams {
  ftp: number;
  weeklyHours: number;
  goal: 'ftp' | 'endurance' | 'fat_loss';
}

interface CoachOpeningSlotProps {
  openingHook: CoachOpeningHook;
  compact: boolean;
  weightKg: number;
  ftp: number;
  nutritionGoal: NutritionGoal;
  scheduledWorkouts?: ScheduledWorkoutItem[];
  activePlan?: TrainingPlan | null;
  todayYmd: string;
  isPro: boolean;
  sending?: boolean;
  onGoConnect?: () => void;
  onActivityUpdated?: (updated: ActivityRecord) => void;
  onBrainUpdated?: (brain: CoachBrainState) => void;
  onPostRideImpression?: (meta: PostRideHookMeta) => void;
  onAskRecoveryFuel?: (prompt: string) => void;
  onQuickStartZeroDataPlan?: (params: ZeroDataQuickStartParams) => void;
  onError: (msg: string | null) => void;
}

export function CoachOpeningSlot({
  openingHook,
  compact,
  weightKg,
  ftp,
  nutritionGoal,
  scheduledWorkouts,
  activePlan,
  todayYmd,
  isPro,
  sending = false,
  onGoConnect,
  onActivityUpdated,
  onBrainUpdated,
  onPostRideImpression,
  onAskRecoveryFuel,
  onQuickStartZeroDataPlan,
  onError,
}: CoachOpeningSlotProps) {
  const { locale, isEn, pick } = useI18n();
  const cardRef = useRef<HTMLDivElement>(null);
  const fuelViewedIdsRef = useRef<Set<string>>(new Set());
  const [savingFeel, setSavingFeel] = useState<LegFeel | null>(null);
  const [optimisticRatedId, setOptimisticRatedId] = useState<string | null>(null);
  const [feelEcho, setFeelEcho] = useState<{ activityId: string; text: string } | null>(null);
  const [askedFuelIds, setAskedFuelIds] = useState<Record<string, boolean>>({});
  const safeDefaultFtp = Math.max(100, Math.min(450, Math.round(ftp || 200)));
  const [quickFtp, setQuickFtp] = useState<number>(safeDefaultFtp);
  const [quickHours, setQuickHours] = useState<number>(7.5);
  const [quickGoal, setQuickGoal] = useState<ZeroDataQuickStartParams['goal']>(
    nutritionGoal === 'fat_loss' ? 'fat_loss' : 'ftp'
  );

  useEffect(() => {
    setQuickFtp(Math.max(100, Math.min(450, Math.round(ftp || 200))));
  }, [ftp]);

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

  const ride = openingHook.hookCase === 'recent_ride' ? openingHook.latestRide : null;
  const currentFeel = ride ? resolveCurrentFeel(ride) : null;
  const isAlreadyRated = Boolean(currentFeel) || Boolean(ride && optimisticRatedId === ride.id);
  const activeEcho = ride && feelEcho?.activityId === ride.id ? feelEcho.text : null;

  const recoveryFuel = useMemo<PostRideRecoveryFuelPrescription | null>(() => {
    if (!ride || !activeEcho) return null;
    return calculatePostRideRecoveryFuel({
      ride,
      weightKg,
      ftp,
      goal: nutritionGoal,
      scheduledWorkouts,
      activePlan,
      todayYmd,
      daysSinceRide: openingHook.postRideMeta?.daysSinceRide ?? 0,
      locale,
    });
  }, [
    ride,
    activeEcho,
    weightKg,
    ftp,
    nutritionGoal,
    scheduledWorkouts,
    activePlan,
    todayYmd,
    openingHook.postRideMeta?.daysSinceRide,
    locale,
  ]);

  useEffect(() => {
    if (!recoveryFuel) return;
    if (fuelViewedIdsRef.current.has(recoveryFuel.activityId)) return;
    fuelViewedIdsRef.current.add(recoveryFuel.activityId);
    analytics.track('post_ride_recovery_fuel_view', {
      workKj: recoveryFuel.workKj,
      goal: recoveryFuel.goal,
      hasTomorrowQuality: recoveryFuel.hasTomorrowQuality,
      carbG: recoveryFuel.carbG,
      proteinG: recoveryFuel.proteinG,
    });
  }, [recoveryFuel]);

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
      // Only auto-dismiss when no recovery meal prescription can be computed (e.g. 0s activity).
      const hasRx = Boolean(
        calculatePostRideRecoveryFuel({
          ride: res.activity,
          weightKg,
          ftp,
          goal: nutritionGoal,
          scheduledWorkouts,
          activePlan,
          todayYmd,
          daysSinceRide: openingHook.postRideMeta?.daysSinceRide ?? 0,
          locale,
        })
      );
      if (!hasRx) {
        window.setTimeout(() => {
          setFeelEcho((prev) => (prev?.activityId === activity.id ? null : prev));
        }, 2400);
      }
    } catch (err: unknown) {
      setOptimisticRatedId(null);
      const message = err instanceof Error ? err.message : undefined;
      onError(message || pick('记录体感失败', 'Could not save post-ride feel.'));
    } finally {
      setSavingFeel(null);
    }
  };

  const handleAskRecoveryFuel = (rx: PostRideRecoveryFuelPrescription) => {
    analytics.track('post_ride_recovery_fuel_ask_click', {
      workKj: rx.workKj,
      goal: rx.goal,
      isPro,
    });
    setAskedFuelIds((prev) => ({ ...prev, [rx.activityId]: true }));
    onAskRecoveryFuel?.(rx.askPrompt);
  };

  const hasAskedFuel = Boolean(recoveryFuel && askedFuelIds[recoveryFuel.activityId]);

  const renderRecoveryFuelBlock = (rx: PostRideRecoveryFuelPrescription, hideAsk: boolean) => (
    <div className="mt-2 pt-2 border-t border-[#D3EFE0] space-y-1.5">
      <p className="text-[12px] font-medium text-[#18181B] leading-relaxed num-tabular">
        {rx.prescriptionLine}
      </p>
      {rx.fatLossProtectNote && (
        <p className="text-[11.5px] font-medium text-[#9A3412] leading-relaxed num-tabular">
          {rx.fatLossProtectNote}
        </p>
      )}
      {!hideAsk && onAskRecoveryFuel && (
        <div className="pt-0.5">
          <button
            type="button"
            onClick={() => handleAskRecoveryFuel(rx)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white hover:bg-[#FFF6F2] text-[11.5px] font-medium text-[#18181B] hover:text-[#D94E1F] transition-colors"
          >
            <span>{rx.askButtonLabel}</span>
            <span aria-hidden="true">→</span>
          </button>
        </div>
      )}
    </div>
  );

  if (compact) {
    // Once rated (or when there is no unrated recent ride), auto-dismiss the bar unless showing echo/fuel receipt.
    if (activeEcho) {
      return (
        <div className="rounded-xl bg-[#EEFDF3] px-3.5 py-2.5 text-[11.5px] leading-snug">
          <div className="font-medium text-[#15803D]">✓ {activeEcho}</div>
          {recoveryFuel && renderRecoveryFuelBlock(recoveryFuel, hasAskedFuel)}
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

      {openingHook.hookCase === 'not_synced' && onQuickStartZeroDataPlan && (
        <div className="rounded-xl bg-white p-3.5 space-y-2.5">
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="w-12 text-[11px] font-medium text-[#71717A] shrink-0">FTP</span>
            {Array.from(new Set([safeDefaultFtp, 150, 200, 250, 290]))
              .slice(0, 4)
              .map((w) => {
                const active = quickFtp === w;
                return (
                  <button
                    key={w}
                    type="button"
                    disabled={sending}
                    onClick={() => setQuickFtp(w)}
                    className={`px-2.5 py-1 rounded-lg text-[11.5px] font-medium num-tabular transition-colors ${
                      active
                        ? 'bg-[#FFF4F0] text-[#D94E1F]'
                        : 'bg-[#F7F7F5] text-[#52525B] hover:text-[#18181B]'
                    }`}
                  >
                    {w}W
                  </button>
                );
              })}
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="w-12 text-[11px] font-medium text-[#71717A] shrink-0">
              {pick('周时长', 'Hours')}
            </span>
            {[
              { value: 5, label: '4–6h' },
              { value: 7.5, label: '7–9h' },
              { value: 10.5, label: '10h+' },
            ].map((h) => {
              const active = quickHours === h.value;
              return (
                <button
                  key={h.value}
                  type="button"
                  disabled={sending}
                  onClick={() => setQuickHours(h.value)}
                  className={`px-2.5 py-1 rounded-lg text-[11.5px] font-medium num-tabular transition-colors ${
                    active
                      ? 'bg-[#FFF4F0] text-[#D94E1F]'
                      : 'bg-[#F7F7F5] text-[#52525B] hover:text-[#18181B]'
                  }`}
                >
                  {h.label}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="w-12 text-[11px] font-medium text-[#71717A] shrink-0">
                {pick('目标', 'Goal')}
              </span>
              {(
                [
                  { id: 'ftp' as const, zh: '提升 FTP', en: 'Boost FTP' },
                  { id: 'endurance' as const, zh: '长距离耐力', en: 'Endurance' },
                  { id: 'fat_loss' as const, zh: '减脂保功率', en: 'Lean Watts' },
                ] as const
              ).map((g) => {
                const active = quickGoal === g.id;
                return (
                  <button
                    key={g.id}
                    type="button"
                    disabled={sending}
                    onClick={() => setQuickGoal(g.id)}
                    className={`px-2.5 py-1 rounded-lg text-[11.5px] font-medium transition-colors ${
                      active
                        ? 'bg-[#FFF4F0] text-[#D94E1F]'
                        : 'bg-[#F7F7F5] text-[#52525B] hover:text-[#18181B]'
                    }`}
                  >
                    {isEn ? g.en : g.zh}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              disabled={sending}
              onClick={() =>
                onQuickStartZeroDataPlan({
                  ftp: quickFtp,
                  weeklyHours: quickHours,
                  goal: quickGoal,
                })
              }
              className="btn-primary h-8 px-3.5 rounded-[9px] text-xs font-medium shrink-0 disabled:opacity-45"
            >
              {sending
                ? pick('生成中…', 'Building…')
                : pick('生成首周课表', 'Build Week 1 Plan')}
            </button>
          </div>
        </div>
      )}

      {ride && (!isAlreadyRated || activeEcho) && (
        <div className="pt-2 border-t border-[#ECECE7]">
          {activeEcho ? (
            <div className="rounded-xl bg-[#EEFDF3] px-3.5 py-2.5">
              <p className="text-[11.5px] font-medium text-[#15803D] leading-relaxed">
                ✓ {activeEcho}
              </p>
              {recoveryFuel && renderRecoveryFuelBlock(recoveryFuel, hasAskedFuel)}
            </div>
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
