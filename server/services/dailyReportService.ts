/**
 * Unified Daily Report & Single-Ride Review Cache Service.
 *
 * Architectural goals:
 * - Single source of truth for generating & caching `activity.aiReview` shared across
 *   `ActivityDetailModal` (`/api/activities/ai-review`), `GET /api/reports/review?period=daily`,
 *   and post-ride background warmup (`onTodayNewRideSynced`).
 * - Hard Strava API compliance lock: `isStravaDerived === true` activities unconditionally
 *   route to `DETERMINISTIC_POWER_MODEL` with ZERO external LLM calls and ZERO writes into
 *   `coachBrain` where Strava metrics could leak into future LLM chats.
 * - Strict today-only trigger guard (`activity.date === todayYmd` in UTC+8) so historical
 *   backfills never spam banners or emails.
 */
import type { ActivityRecord } from '../../src/types.ts';
import { addDaysYmd } from '../engines/calendarEngine.ts';
import {
  buildDailyReviewPayload,
  canonicalDailyRideKey,
  computeDailyReportSig,
  computeDailyReportSigFromActivities,
  getCstDateAndHour,
} from '../engines/periodicReviewEngine.ts';
import {
  CURRENT_AI_REVIEW_VERSION,
  generateSingleRideAiReview,
} from '../coach/plugins/rideReviewAndBriefPlugin.ts';
import { buildAthleteDossier } from '../coach/brain/athleteDossier.ts';
import { commitGlobalMemoryOps, ensureCoachBrain } from '../coach/brain/memoryBus.ts';
import { buildRideReviewPluginMemoryOps } from '../coach/plugins/index.ts';
import {
  DETERMINISTIC_POWER_MODEL,
  filterLlmEligibleActivities,
  isStravaDerivedActivity,
} from './stravaCompliance.ts';
import {
  findUserById,
  getDefaultCoachMemory,
  getEmpiricalPool,
  getUserState,
  saveUserState,
  type UserTenantState,
} from './store.ts';
import {
  getEmailProviderStatus,
  isPlaceholderOrInvalidEmail,
  sendDailyReportEmail,
  signUnsubscribeToken,
} from './weeklyReportMailer.ts';
import { trackServerEvent } from './analytics.ts';

function hasChineseChars(text?: string | null): boolean {
  return Boolean(text && /[\u4e00-\u9fa5]/.test(text));
}

export function isDailyEmailEnabled(st: UserTenantState): boolean {
  if (typeof st.dailyReportEmailOptOut === 'boolean') {
    return !st.dailyReportEmailOptOut;
  }
  return !st.weeklyReportEmailOptOut;
}

/**
 * Returns the set of cross-source stable fingerprints (plus raw IDs for in-place enrichment)
 * for all activities occurring on `todayYmd`.
 */
export function getTodayRideKeySet(activities: ActivityRecord[], todayYmd?: string): Set<string> {
  const day = todayYmd || getCstDateAndHour().todayYmd;
  const set = new Set<string>();
  for (const a of activities || []) {
    if (!a || a.date !== day) continue;
    const key = canonicalDailyRideKey(a);
    if (key) set.add(key);
    if (a.id) set.add(a.id);
  }
  return set;
}

/** Backward-compatible alias returning stable daily ride keys. */
export const getTodayRideIdSet = getTodayRideKeySet;

function summarizeCalendarDayForState(st: UserTenantState, ymd: string): string | null {
  const parts: string[] = [];
  const appliedPlanForReview = st.activePlan?.appliedToCalendar === true ? st.activePlan : null;
  const schedItems = (st.scheduledWorkouts || []).filter(
    (s) => s && s.date === ymd && s.status !== 'skipped'
  );
  for (const item of schedItems.slice(0, 2)) {
    const min = item.workout?.duration_seconds
      ? `${Math.round(item.workout.duration_seconds / 60)}分钟`
      : '';
    const npPct = item.workout?.normalized_power_pct
      ? `目标约 ${Math.round(item.workout.normalized_power_pct * 100)}% FTP`
      : '';
    parts.push(`排课「${item.title}」${min || npPct ? `（${[min, npPct].filter(Boolean).join(' · ')}）` : ''}`);
  }
  if (parts.length === 0 && appliedPlanForReview) {
    const planDay = appliedPlanForReview.days.find((d) => d.date === ymd);
    if (planDay) {
      if (planDay.dayType === 'rest') {
        parts.push('备赛计划：休息日');
      } else {
        const min = planDay.workout?.duration_seconds
          ? `${Math.round(planDay.workout.duration_seconds / 60)}分钟`
          : '';
        parts.push(`备赛计划「${planDay.title}」${min ? `（${min}）` : ''}`);
      }
    }
  }
  const dayStrs = (st.strengthActivities || []).filter((s) => s && s.date === ymd);
  for (const s of dayStrs.slice(0, 1)) {
    parts.push(`同日力量「${s.name}」(${s.durationMin}m)`);
  }
  return parts.length > 0 ? parts.join('；') : null;
}

const rideReviewInFlight = new Map<
  string,
  Promise<{
    activity: ActivityRecord;
    review: string;
    cached: boolean;
    live: boolean;
    deterministicOnly: boolean;
    model: string;
  }>
>();

const dailyEmailInFlight = new Set<string>();

export function isCachedRideReviewValid(
  act: ActivityRecord,
  locale: 'zh' | 'en'
): boolean {
  const isStravaAct = isStravaDerivedActivity(act);
  const cachedReview = typeof act.aiReview === 'string' ? act.aiReview.trim() : '';
  if (!cachedReview) return false;
  const versionOk = (act.aiReviewVersion || 1) >= CURRENT_AI_REVIEW_VERSION;
  const localeOk = locale === 'en' ? !hasChineseChars(cachedReview) : hasChineseChars(cachedReview);
  const complianceOk = !isStravaAct || act.aiReviewModel === DETERMINISTIC_POWER_MODEL;
  return versionOk && localeOk && complianceOk;
}

export async function ensureSingleRideReviewForUser(params: {
  uid: string;
  activityId: string;
  locale: 'zh' | 'en';
  force?: boolean;
  enrichActivity?: (activityId: string) => Promise<{ activity: ActivityRecord }>;
  todayYmd?: string;
}): Promise<{
  activity: ActivityRecord;
  review: string;
  cached: boolean;
  live: boolean;
  deterministicOnly: boolean;
  model: string;
}> {
  const { uid, activityId, locale, force = false, enrichActivity } = params;
  const flightKey = `${uid}:${activityId}:${locale}`;
  if (!force) {
    const existing = rideReviewInFlight.get(flightKey);
    if (existing) return existing;
  }

  const run = async () => {
    if (enrichActivity) {
      try {
        await enrichActivity(activityId);
      } catch {
        // Best-effort detail enrichment; proceed with summary metrics if provider is unavailable
      }
    }

    const st0 = getUserState(uid);
    const idx0 = st0.activities.findIndex((a) => a.id === activityId);
    if (idx0 < 0) {
      throw new Error(locale === 'en' ? 'Activity not found' : '未找到该骑行活动');
    }

    const targetActivity = st0.activities[idx0];
    const isStravaAct = isStravaDerivedActivity(targetActivity);
    if (!force && isCachedRideReviewValid(targetActivity, locale)) {
      const model =
        targetActivity.aiReviewModel || (isStravaAct ? DETERMINISTIC_POWER_MODEL : 'cached');
      return {
        activity: targetActivity,
        review: targetActivity.aiReview as string,
        cached: true,
        live: !isStravaAct && model !== DETERMINISTIC_POWER_MODEL,
        deterministicOnly: isStravaAct,
        model,
      };
    }

    const todayYmd = params.todayYmd || getCstDateAndHour().todayYmd;
    const sevenDaysAgo = addDaysYmd(todayYmd, -7);
    const tssSourceActivities = isStravaAct
      ? st0.activities
      : filterLlmEligibleActivities(st0.activities);
    const recent7dTss = Math.round(
      tssSourceActivities
        .filter((a) => a.date >= sevenDaysAgo)
        .reduce((s, a) => s + (a.tss || 0), 0)
    );
    const rideDateYmd = (targetActivity.date || todayYmd).slice(0, 10);
    const nextDayYmd = addDaysYmd(rideDateYmd, 1);
    const sameDayCalendarSummary = summarizeCalendarDayForState(st0, rideDateYmd);
    const nextDayCalendarSummary = summarizeCalendarDayForState(st0, nextDayYmd);

    const resAi = await generateSingleRideAiReview({
      activity: targetActivity,
      ftp: st0.profile.ftp,
      weightKg: st0.profile.weightKg,
      gender: st0.profile.gender,
      recent7dTss,
      allActivities: st0.activities,
      wellnessRecent: st0.wellnessRecent,
      coachMemory: { ...getDefaultCoachMemory(), ...(st0.coachMemory || {}) },
      coachBrain: st0.coachBrain,
      customFuelPantry: st0.customFuelPantry,
      sameDayCalendarSummary,
      nextDayCalendarSummary,
      todayYmd,
      locale,
    });

    // Re-read fresh state before saving to prevent clobbering concurrent mutations
    const st = getUserState(uid);
    const idx = st.activities.findIndex((a) => a.id === activityId);
    if (idx < 0) {
      throw new Error(locale === 'en' ? 'Activity not found' : '未找到该骑行活动');
    }

    // Hard Strava compliance lock: never write pure Strava activity details into global coachBrain
    if (!isStravaAct) {
      const rrDossier = buildAthleteDossier({
        activities: filterLlmEligibleActivities(st.activities),
        wellnessRecent: st.wellnessRecent,
        strengthActivities: st.strengthActivities,
        ftp: st.profile.ftp,
        weightKg: st.profile.weightKg,
        todayYmd,
        coachMemory: st.coachMemory,
        coachBrain: st.coachBrain,
      });
      const rrOps = buildRideReviewPluginMemoryOps({
        activity: st.activities[idx],
        todayYmd,
        dossier: rrDossier,
      });
      if (rrOps.length > 0) {
        const committed = commitGlobalMemoryOps({
          brain: ensureCoachBrain(st.coachBrain, st.coachMemory),
          legacyMemory: st.coachMemory,
          ops: rrOps,
          todayYmd,
        });
        st.coachBrain = committed.brain;
      }
    }

    const updatedAct: ActivityRecord = {
      ...st.activities[idx],
      aiReview: resAi.text,
      aiReviewAt: new Date().toISOString(),
      aiReviewVersion: CURRENT_AI_REVIEW_VERSION,
      aiReviewModel: resAi.model,
    };
    st.activities[idx] = updatedAct;
    saveUserState(uid, st);

    return {
      activity: updatedAct,
      review: resAi.text,
      cached: false,
      live: resAi.live,
      deterministicOnly: Boolean(resAi.deterministicOnly),
      model: resAi.model,
    };
  };

  const promise = run();
  if (!force) {
    rideReviewInFlight.set(flightKey, promise);
  }
  try {
    return await promise;
  } finally {
    if (!force && rideReviewInFlight.get(flightKey) === promise) {
      rideReviewInFlight.delete(flightKey);
    }
  }
}

export async function ensureDailyRideReviewsCached(params: {
  uid: string;
  dateYmd: string;
  locale: 'zh' | 'en';
  enrichActivity?: (activityId: string) => Promise<{ activity: ActivityRecord }>;
  minDurationSec?: number;
  maxRides?: number;
  todayYmd?: string;
}): Promise<{ warmedCount: number; failedCount: number }> {
  const { uid, dateYmd, locale, enrichActivity, minDurationSec = 900, maxRides = 4 } = params;
  const st = getUserState(uid);
  const candidates = (st.activities || [])
    .filter((a) => a && a.date === dateYmd && (a.movingSec || 0) >= minDurationSec)
    .sort((a, b) => (b.tss || b.movingSec || 0) - (a.tss || a.movingSec || 0))
    .slice(0, maxRides)
    .filter((a) => !isCachedRideReviewValid(a, locale));

  if (candidates.length === 0) {
    return { warmedCount: 0, failedCount: 0 };
  }

  let warmedCount = 0;
  let failedCount = 0;
  for (const act of candidates) {
    try {
      await ensureSingleRideReviewForUser({
        uid,
        activityId: act.id,
        locale,
        enrichActivity,
        todayYmd: params.todayYmd,
      });
      warmedCount++;
    } catch {
      failedCount++;
    }
  }
  return { warmedCount, failedCount };
}

export async function processTodayNewRideSyncNow(params: {
  userId: string;
  prevTodayRideKeys?: Set<string>;
  prevTodayRideIds?: Set<string>;
  source: string;
  nowMs?: number;
  locale?: 'zh' | 'en';
  sendEmailFn?: typeof sendDailyReportEmail;
  ignoreEmailProviderCheck?: boolean;
}): Promise<{
  triggered: boolean;
  dailySig?: string;
  warmedCount: number;
  emailSent: boolean;
  skippedReason?: string;
}> {
  const { userId, source, nowMs, locale = 'zh' } = params;
  const prevKeys = params.prevTodayRideKeys ?? params.prevTodayRideIds ?? new Set<string>();
  const { todayYmd } = getCstDateAndHour(nowMs);
  const stBefore = getUserState(userId);
  const todayRides = (stBefore.activities || []).filter((a) => a && a.date === todayYmd);
  if (todayRides.length === 0) {
    return { triggered: false, warmedCount: 0, emailSent: false, skippedReason: 'no_today_rides' };
  }
  const hasNewTodayRide = todayRides.some((a) => {
    const key = canonicalDailyRideKey(a);
    if (key && prevKeys.has(key)) return false;
    if (a.id && prevKeys.has(a.id)) return false;
    if (
      typeof a.startEpochSec === 'number' &&
      Number.isFinite(a.startEpochSec) &&
      a.startEpochSec > 0 &&
      prevKeys.has(`start:${Math.round(a.startEpochSec / 300)}`)
    ) {
      return false;
    }
    return true;
  });
  if (!hasNewTodayRide) {
    return { triggered: false, warmedCount: 0, emailSent: false, skippedReason: 'no_new_today_ride' };
  }

  const dailySig = computeDailyReportSigFromActivities(todayYmd, todayRides);
  const legacySig = computeDailyReportSig(todayYmd, todayRides.map((a) => a.id));

  // Step 1: Warm up single-ride deep reviews (honoring Strava hard compliance lock)
  const warm = await ensureDailyRideReviewsCached({
    uid: userId,
    dateYmd: todayYmd,
    locale,
    todayYmd,
  });

  // Step 2: Optionally auto-send daily report email with idempotency + in-flight mutex
  const stFresh = getUserState(userId);
  const userRec = findUserById(userId);
  const targetEmail = userRec?.email || '';
  const providerConfigured = params.ignoreEmailProviderCheck || getEmailProviderStatus().configured;
  if (!providerConfigured) {
    return {
      triggered: true,
      dailySig,
      warmedCount: warm.warmedCount,
      emailSent: false,
      skippedReason: 'email_provider_unconfigured',
    };
  }
  if (!targetEmail || isPlaceholderOrInvalidEmail(targetEmail)) {
    return {
      triggered: true,
      dailySig,
      warmedCount: warm.warmedCount,
      emailSent: false,
      skippedReason: 'no_valid_email',
    };
  }
  if (!isDailyEmailEnabled(stFresh)) {
    return {
      triggered: true,
      dailySig,
      warmedCount: warm.warmedCount,
      emailSent: false,
      skippedReason: 'daily_email_disabled',
    };
  }
  if (
    stFresh.lastSentDailyReportSig === dailySig ||
    stFresh.lastSentDailyReportSig === legacySig
  ) {
    return {
      triggered: true,
      dailySig,
      warmedCount: warm.warmedCount,
      emailSent: false,
      skippedReason: 'already_sent_sig',
    };
  }

  const lockKey = `${userId}:${dailySig}`;
  if (dailyEmailInFlight.has(lockKey)) {
    return {
      triggered: true,
      dailySig,
      warmedCount: warm.warmedCount,
      emailSent: false,
      skippedReason: 'in_flight',
    };
  }

  dailyEmailInFlight.add(lockKey);
  try {
    const daily = buildDailyReviewPayload({
      nowMs,
      dateYmd: todayYmd,
      locale,
      profile: stFresh.profile,
      activities: stFresh.activities,
      strengthActivities: stFresh.strengthActivities || [],
      activePlan: stFresh.activePlan,
      scheduledWorkouts: stFresh.scheduledWorkouts || [],
      nutritionGoal: stFresh.nutritionGoal || 'maintain',
      customDeficitKcal: stFresh.customDeficitKcal ?? null,
      dynamicDeficitProtectQuality: stFresh.dynamicDeficitProtectQuality !== false,
      nutritionLogs: stFresh.nutritionLogs || {},
      empiricalPool: getEmpiricalPool(),
    });
    const baseUrl = (process.env.PUBLIC_APP_URL || 'https://hub.cycline.top').replace(/\/+$/, '');
    const unsubscribeUrl = `${baseUrl}/api/reports/weekly/unsubscribe?uid=${encodeURIComponent(userId)}&sig=${encodeURIComponent(signUnsubscribeToken(userId))}&scope=daily`;
    const sender = params.sendEmailFn || sendDailyReportEmail;
    const sent = await sender({
      to: targetEmail,
      nickname: stFresh.profile.nickname || '骑行者',
      report: daily,
      unsubscribeUrl,
      appBaseUrl: baseUrl,
    });
    const stDone = getUserState(userId);
    stDone.lastSentDailyReportSig = dailySig;
    saveUserState(userId, stDone);
    trackServerEvent('server_daily_report_email_sent', {
      userId,
      props: {
        date: todayYmd,
        ridesCount: daily.rides.length,
        source,
        provider: sent.provider,
      },
    });
    return {
      triggered: true,
      dailySig,
      warmedCount: warm.warmedCount,
      emailSent: true,
    };
  } catch (err: any) {
    const safeErr = String(err?.message || 'send_error')
      .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[redacted_email]')
      .slice(0, 120);
    console.error(`[CyclingHub Mailer] Failed daily report for uid=${userId}: ${safeErr}`);
    return {
      triggered: true,
      dailySig,
      warmedCount: warm.warmedCount,
      emailSent: false,
      skippedReason: 'send_error',
    };
  } finally {
    dailyEmailInFlight.delete(lockKey);
  }
}

/**
 * Non-blocking post-ride hook called after real activity ingestion.
 * Never slows down or throws into HTTP sync / webhook / FIT upload paths.
 */
export function onTodayNewRideSynced(
  userId: string,
  prevTodayRideKeys: Set<string>,
  source: string
): void {
  void Promise.resolve()
    .then(() => processTodayNewRideSyncNow({ userId, prevTodayRideKeys, source }))
    .catch(() => {});
}
