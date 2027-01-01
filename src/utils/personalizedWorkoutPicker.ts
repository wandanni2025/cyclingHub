/**
 * Dashboard Smart Workout Resolver:
 * 1. Calendar-First ("日历上已经有的展示已经安排的课程"):
 *    Prioritizes any workout already scheduled on the user's Training Calendar
 *    (manual library/custom schedule, ICU calendar import, Today Coach override, or applied AI Coach plan)
 *    across today and the upcoming 7 days — visible to BOTH Free & Pro users.
 * 2. Pro Personalized Prescription ("显示真实的个性化的安排课表 · 个性化课程需要 Pro"):
 *    - Free users without a scheduled calendar workout see a clean Pro unlock prompt (plus quick link to free library).
 *    - Pro users get a real physiological daily/next-day workout matched from the 956-workout catalog
 *      based on today's completed rides, 3-day/7-day acute TSS & quality count, hard-interval spacing,
 *      90-day volume rhythm, and their 6-dimension primary limiter.
 */
import type {
  ActivityRecord,
  AthleteProfile,
  CoachBrainState,
  CoachMemoryProfile,
  HexagonDimensionKey,
  ScheduledWorkoutItem,
  ScheduledWorkoutSource,
  StrengthActivityRecord,
  TrainingPlan,
  Workout,
} from '../types';
import { formatDuration } from '../types';
import { getCurrentLocale } from '../i18n';
import { enrichPersonalizedCandidatesWithNotes } from './coachWorkoutNotes';
import { findBestActivityMatchForWorkout } from './workoutCompletionMatch';
import {
  buildPersonalWeekHabitBlueprint,
  buildPureSteadyZ2Workout,
  didHaveQualityOnDate,
  evaluateDayIntensityEligibility,
  formatDurHuman,
  getIsoWeekday,
  isHighIntensityWorkout,
  isPureAerobicWorkout,
  resolveHabitTargetDurationMin,
} from './coachScheduleArbitrator';

const WEEKDAY_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const WEEKDAY_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const SOURCE_SHORT: Record<ScheduledWorkoutSource, string> = {
  library: '手动排课',
  custom: '自建课表',
  today_coach: '今日私教',
  plan_override: '动态调课',
  icu_import: 'ICU 日历',
};

const SOURCE_SHORT_EN: Record<ScheduledWorkoutSource, string> = {
  library: 'Scheduled',
  custom: 'Custom',
  today_coach: 'Today Coach',
  plan_override: 'Adjusted',
  icu_import: 'ICU Calendar',
};

const LIMITER_SPEC: Record<
  HexagonDimensionKey,
  { shortLabel: string; fullLabel: string; shortLabelEn: string; fullLabelEn: string; tags: string[]; minNp: number; maxNp: number }
> = {
  sprint: {
    shortLabel: '冲刺爆发',
    fullLabel: '冲刺爆发 (≤15s)',
    shortLabelEn: 'Sprint',
    fullLabelEn: 'Sprint Power (≤15s)',
    tags: ['sprint', 'anaerobic', 'interval'],
    minNp: 0.66,
    maxNp: 0.88,
  },
  anaerobic: {
    shortLabel: '无氧能力',
    fullLabel: '无氧能力 (30s–1m)',
    shortLabelEn: 'Anaerobic',
    fullLabelEn: 'Anaerobic Capacity (30s–1m)',
    tags: ['anaerobic', 'vo2max'],
    minNp: 0.76,
    maxNp: 0.95,
  },
  vo2max: {
    shortLabel: 'VO2max',
    fullLabel: '最大摄氧 (5m VO2max)',
    shortLabelEn: 'VO2max',
    fullLabelEn: '5m VO2max Power',
    tags: ['vo2max'],
    minNp: 0.80,
    maxNp: 0.96,
  },
  threshold: {
    shortLabel: '乳酸阈值',
    fullLabel: '乳酸阈值 (FTP)',
    shortLabelEn: 'Threshold',
    fullLabelEn: 'Threshold (FTP)',
    tags: ['threshold', 'sweetspot'],
    minNp: 0.79,
    maxNp: 0.92,
  },
  durability: {
    shortLabel: '有氧耐久',
    fullLabel: '有氧耐久 (抗衰减)',
    shortLabelEn: 'Durability',
    fullLabelEn: 'Aerobic Durability',
    tags: ['sweetspot', 'tempo', 'endurance'],
    minNp: 0.73,
    maxNp: 0.86,
  },
  climbing: {
    shortLabel: '爬坡能力',
    fullLabel: '爬坡功重比',
    shortLabelEn: 'Climbing',
    fullLabelEn: 'Climbing W/kg',
    tags: ['threshold', 'sweetspot', 'vo2max'],
    minNp: 0.79,
    maxNp: 0.93,
  },
};

export interface DashboardCalendarScheduledSlot {
  kind: 'scheduled';
  entryId: string;
  date: string;
  isToday: boolean;
  isTomorrow: boolean;
  weekdayLabel: string;
  sourceLabel: string;
  title: string;
  purpose?: string;
  status: 'planned' | 'completed';
  completedActivityId?: string | null;
  completedActivity?: ActivityRecord | null;
  todayCompletedNote?: string;
  workout: Workout;
}

export interface DashboardPersonalizedSlot {
  kind: 'personalized';
  date: string;
  isToday: boolean;
  isTomorrow: boolean;
  weekdayLabel: string;
  focusBadge: string;
  rationale: string;
  candidates: Workout[];
}

export interface DashboardProLockedSlot {
  kind: 'pro_locked';
  syncedRideCount: number;
}

export type DashboardWorkoutSlot =
  | DashboardCalendarScheduledSlot
  | DashboardPersonalizedSlot
  | DashboardProLockedSlot;

function parseYmdLocal(ymd: string): Date {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y || 2026, (m || 1) - 1, d || 1);
}

export function addDaysLocalYmd(ymd: string, delta: number): string {
  const dt = parseYmdLocal(ymd);
  dt.setDate(dt.getDate() + delta);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

function getWeekdayInfo(ymd: string, locale: 'zh' | 'en' = 'zh'): { isoWeekday: number; label: string } {
  const dow = parseYmdLocal(ymd).getDay();
  return {
    isoWeekday: dow === 0 ? 7 : dow,
    label: (locale === 'en' ? WEEKDAY_EN : WEEKDAY_ZH)[dow] || '',
  };
}

function hashDateSeed(ymd: string): number {
  let h = 2166136261;
  for (let i = 0; i < ymd.length; i++) {
    h ^= ymd.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

function findMatchedCompletedActivity(
  title: string | undefined,
  workout: Workout,
  dayRides: ActivityRecord[],
  ftp: number,
  completedActivityId?: string | null
): ActivityRecord | null {
  if (completedActivityId) {
    const byId = dayRides.find((a) => a.id === completedActivityId);
    if (byId) return byId;
  }
  return findBestActivityMatchForWorkout({
    title,
    workout,
    dayActivities: dayRides,
    ftp,
  });
}

function inferClientFallbackLimiter(
  rides90: ActivityRecord[],
  ftp: number
): HexagonDimensionKey {
  if (rides90.length === 0) return 'threshold';
  let best15 = 0;
  let best60 = 0;
  let best300 = 0;
  let best1200 = 0;
  for (const r of rides90) {
    best15 = Math.max(best15, r.cpWindows?.['15']?.watts || 0);
    best60 = Math.max(best60, r.cpWindows?.['60']?.watts || 0);
    best300 = Math.max(best300, r.cpWindows?.['300']?.watts || 0);
    best1200 = Math.max(best1200, r.cpWindows?.['1200']?.watts || 0);
  }
  const longCount = rides90.filter((r) => (r.movingSec || 0) >= 7200).length;
  const totalDist = rides90.reduce((s, r) => s + (r.distanceKm || 0), 0);
  const totalEle = rides90.reduce((s, r) => s + (r.elevationM || 0), 0);

  if (longCount === 0) return 'durability';
  if (best300 > 0 && best300 / ftp < 1.15) return 'vo2max';
  if (best1200 > 0 && best1200 * 0.95 < ftp * 0.96) return 'threshold';
  if (totalDist > 200 && (totalEle / totalDist) * 100 < 450) return 'climbing';
  if (best60 > 0 && best60 / ftp < 1.75) return 'anaerobic';
  if (best15 > 0 && best15 / ftp < 2.6) return 'sprint';
  return 'vo2max';
}

function rankCatalogWorkouts(
  catalog: Workout[],
  spec: {
    tags: string[];
    minNp: number;
    maxNp: number;
    targetDurSec: number;
    minDurSec: number;
    maxDurSec: number;
  },
  seedYmd: string,
  limit = 4
): Workout[] {
  if (catalog.length === 0) return [];
  const seed = hashDateSeed(seedYmd);
  const midNp = (spec.minNp + spec.maxNp) / 2;

  const scored: Array<{ w: Workout; score: number }> = [];
  for (let idx = 0; idx < catalog.length; idx++) {
    const w = catalog[idx];
    if (!w || w.duration_seconds < spec.minDurSec || w.duration_seconds > spec.maxDurSec) continue;
    const tagPool = new Set([...(w.tags || []).map((t) => t.toLowerCase()), (w.category || '').toLowerCase()]);
    const hits = spec.tags.filter((t) => tagPool.has(t.toLowerCase())).length;
    if (hits === 0) continue;

    const np = w.normalized_power_pct || 0.7;
    const inNpBand = np >= spec.minNp && np <= spec.maxNp;
    const npScore = inNpBand ? 36 - Math.abs(np - midNp) * 60 : -Math.abs(np - midNp) * 130;
    const durDiffMin = Math.abs(w.duration_seconds - spec.targetDurSec) / 60;
    // Small deterministic daily rotation jitter (0..7 pts) among equally fitting top workouts
    const dailyJitter = ((seed + idx * 31) % 73) / 10;
    const score = hits * 24 + npScore - durDiffMin * 0.65 + dailyJitter;
    scored.push({ w, score });
  }

  scored.sort((a, b) => b.score - a.score);
  const picked: Workout[] = [];
  const seenNames = new Set<string>();
  for (const item of scored) {
    const key = item.w.name.trim().toLowerCase();
    if (seenNames.has(key)) continue;
    seenNames.add(key);
    picked.push(item.w);
    if (picked.length >= limit) break;
  }

  if (picked.length > 0) return picked;

  // Fallback within the SAME intensity band (never leak high-intensity workouts onto recovery/Z2 days!)
  const bandSafe = catalog.filter((w) => {
    if (!w || w.duration_seconds < 1800 || w.duration_seconds > 10800) return false;
    const np = w.normalized_power_pct || 0.7;
    return np >= spec.minNp - 0.04 && np <= spec.maxNp + 0.03;
  });
  return bandSafe.slice(0, limit);
}

export function resolveDashboardWorkoutSlot(params: {
  todayYmd: string;
  isPro: boolean;
  profile: AthleteProfile;
  activities: ActivityRecord[];
  strengthActivities?: StrengthActivityRecord[];
  scheduledWorkouts?: ScheduledWorkoutItem[];
  activePlan?: TrainingPlan | null;
  coachMemory?: CoachMemoryProfile;
  coachBrain?: CoachBrainState | null;
  catalogWorkouts: Workout[];
  limiterKey?: HexagonDimensionKey | null;
  limiterLabel?: string | null;
  locale?: 'zh' | 'en';
}): DashboardWorkoutSlot {
  const {
    todayYmd,
    isPro,
    profile,
    activities = [],
    strengthActivities = [],
    scheduledWorkouts = [],
    activePlan = null,
    coachMemory,
    coachBrain = null,
    catalogWorkouts = [],
    limiterKey,
    limiterLabel,
    locale = getCurrentLocale(),
  } = params;
  const isEn = locale === 'en';

  const tomorrowYmd = addDaysLocalYmd(todayYmd, 1);
  const horizonEndYmd = addDaysLocalYmd(todayYmd, 7);

  const actsByDate = new Map<string, ActivityRecord[]>();
  for (const a of activities) {
    if (!a || typeof a.date !== 'string') continue;
    const list = actsByDate.get(a.date) || [];
    list.push(a);
    actsByDate.set(a.date, list);
  }

  // ── 1) Collect all scheduled workouts on Calendar in [today, today + 7d] ──
  interface CandidateCalEntry {
    id: string;
    date: string;
    sourceLabel: string;
    title: string;
    purpose?: string;
    status: 'planned' | 'completed';
    completedActivityId?: string | null;
    completedActivity?: ActivityRecord | null;
    workout: Workout;
    priority: number; // manual/override/icu > applied race plan on same day
  }

  const calEntries: CandidateCalEntry[] = [];
  const overriddenDates = new Set<string>();

  for (const item of scheduledWorkouts) {
    if (!item || !item.workout || item.status === 'skipped') continue;
    if (item.date < todayYmd || item.date > horizonEndYmd) continue;
    if (item.source === 'plan_override') overriddenDates.add(item.date);
    const dayRides = actsByDate.get(item.date) || [];
    const matchedAct = findMatchedCompletedActivity(
      item.title,
      item.workout,
      dayRides,
      profile.ftp,
      item.completedActivityId
    );
    const completed = item.status === 'completed' || Boolean(matchedAct);
    calEntries.push({
      id: item.id,
      date: item.date,
      sourceLabel: isEn
        ? SOURCE_SHORT_EN[item.source] || 'Scheduled'
        : SOURCE_SHORT[item.source] || '已排课表',
      title: item.title || item.workout.name,
      purpose: item.notes || item.workout.description?.slice(0, 90),
      status: completed ? 'completed' : 'planned',
      completedActivityId: item.completedActivityId || matchedAct?.id || null,
      completedActivity: matchedAct,
      workout: item.workout,
      priority: item.source === 'today_coach' || item.source === 'plan_override' ? 0 : 1,
    });
  }

  if (activePlan && activePlan.appliedToCalendar === true && Array.isArray(activePlan.days)) {
    for (const day of activePlan.days) {
      if (!day || !day.workout || day.dayType === 'rest') continue;
      if (day.date < todayYmd || day.date > horizonEndYmd) continue;
      if (overriddenDates.has(day.date)) continue;
      if (!isPro && day.weekIndex > 1) continue;
      const dayRides = actsByDate.get(day.date) || [];
      const matchedAct = findMatchedCompletedActivity(
        day.title,
        day.workout,
        dayRides,
        profile.ftp,
        day.replacedByActivityId
      );
      const completed = Boolean(day.replacedByActivityId) || Boolean(matchedAct);
      calEntries.push({
        id: `plan_${activePlan.id}_${day.date}`,
        date: day.date,
        sourceLabel: isEn ? `Coach Plan · Week ${day.weekIndex}` : `训练方案 · 第 ${day.weekIndex} 周`,
        title: day.title || day.workout.name,
        purpose: day.purpose,
        status: completed ? 'completed' : 'planned',
        completedActivityId: day.replacedByActivityId || matchedAct?.id || null,
        completedActivity: matchedAct,
        workout: day.workout,
        priority: 2,
      });
    }
  }

  calEntries.sort((a, b) => a.date.localeCompare(b.date) || a.priority - b.priority);

  const todayRides = actsByDate.get(todayYmd) || [];
  const todaySec = todayRides.reduce((s, a) => s + (a.movingSec || 0), 0);
  const todayTss = Math.round(todayRides.reduce((s, a) => s + (a.tss || 0), 0));
  const alreadyTrainedToday = todaySec >= 1800 || todayTss >= 25;

  const todayUncompleted = calEntries.find((e) => e.date === todayYmd && e.status === 'planned');
  const todayCompleted = calEntries.find((e) => e.date === todayYmd && e.status === 'completed');
  const upcomingUncompleted = calEntries.find((e) => e.date > todayYmd && e.status === 'planned');

  const toScheduledSlot = (
    chosen: CandidateCalEntry,
    todayCompletedNote?: string
  ): DashboardCalendarScheduledSlot => ({
    kind: 'scheduled',
    entryId: chosen.id,
    date: chosen.date,
    isToday: chosen.date === todayYmd,
    isTomorrow: chosen.date === tomorrowYmd,
    weekdayLabel: getWeekdayInfo(chosen.date, locale).label,
    sourceLabel: chosen.sourceLabel,
    title: chosen.title,
    purpose: chosen.purpose,
    status: chosen.status,
    completedActivityId: chosen.completedActivityId ?? null,
    completedActivity: chosen.completedActivity ?? null,
    todayCompletedNote,
    workout: chosen.workout,
  });

  if (todayUncompleted) {
    return toScheduledSlot(todayUncompleted);
  }
  if ((todayCompleted || alreadyTrainedToday) && upcomingUncompleted) {
    const doneNote = todayCompleted
      ? isEn
        ? `✓ Completed "${todayCompleted.title.slice(0, 22)}" today`
        : `✓ 今日「${todayCompleted.title.slice(0, 18)}」已完成`
      : isEn
        ? `✓ Logged ${formatDuration(todaySec, 'en')} of riding today`
        : `✓ 今日已完成 ${formatDuration(todaySec)} 骑行`;
    return toScheduledSlot(upcomingUncompleted, doneNote);
  }
  if (todayCompleted) {
    return toScheduledSlot(todayCompleted);
  }
  if (upcomingUncompleted) {
    return toScheduledSlot(upcomingUncompleted);
  }

  // ── 2) No Calendar Workout Scheduled -> Pro Gate vs Real Personalized Prescription ──
  if (!isPro) {
    return {
      kind: 'pro_locked',
      syncedRideCount: activities.length,
    };
  }

  // ── 2) Unified Coach Brain Arbitrator (Single Source of Truth with Daily Coach Chat) ──
  const blueprint = buildPersonalWeekHabitBlueprint({
    todayYmd,
    activities,
    strengthActivities,
    coachBrain,
    coachMemory,
  });

  const initialDate = alreadyTrainedToday ? tomorrowYmd : todayYmd;
  const initialWd = getIsoWeekday(initialDate);
  const initialElig = evaluateDayIntensityEligibility({
    targetDateYmd: initialDate,
    todayYmd,
    activities,
    scheduledWorkouts,
    activePlan,
    blueprint,
  });

  // When initialDate requires Full Rest (e.g. Yesterday Threshold + Today 3h Long Z2 -> Friday rest,
  // or explicit habitual rest weekday right after heavy block), advance prescription to the next
  // habitual active riding day (up to +2 days ahead) so Homepage Card & Coach Chat agree 100%!
  let targetDate = initialDate;
  let elig = initialElig;
  let restDeferredFromLabel: string | null = null;
  const initialSlot = blueprint.days[initialWd];
  const shouldDeferForFullRest =
    Boolean(initialSlot?.isExplicitRest) ||
    (blueprint.hasEnoughHistory &&
      (initialElig.recommendRest ||
        (Boolean(initialSlot?.isHabitualRest) && !initialElig.allowHighIntensity)));

  if (shouldDeferForFullRest) {
    for (const step of [1, 2]) {
      const candDate = addDaysLocalYmd(initialDate, step);
      const candWd = getIsoWeekday(candDate);
      if (blueprint.days[candWd]?.isHabitualRide) {
        const simRest = new Map<string, { min: number; tss: number; isQuality: boolean }>();
        simRest.set(initialDate, { min: 0, tss: 0, isQuality: false });
        if (step === 2) {
          simRest.set(addDaysLocalYmd(initialDate, 1), { min: 0, tss: 0, isQuality: false });
        }
        targetDate = candDate;
        elig = evaluateDayIntensityEligibility({
          targetDateYmd: candDate,
          todayYmd,
          activities,
          scheduledWorkouts,
          activePlan,
          blueprint,
          simulatedOverrides: simRest,
        });
        restDeferredFromLabel = getWeekdayInfo(initialDate, locale).label;
        break;
      }
    }
  }

  const isToday = targetDate === todayYmd;
  const isTomorrow = targetDate === tomorrowYmd;
  const { isoWeekday: targetWeekday, label: weekdayLabel } = getWeekdayInfo(targetDate, locale);
  const habitMin = resolveHabitTargetDurationMin(blueprint, targetDate);
  const habitDurSec = habitMin * 60;
  const targetDayWordZh = isToday ? '今日' : isTomorrow ? '明日' : `${weekdayLabel} (${targetDate.slice(5)})`;
  const targetDayWordEn = isToday ? 'today' : isTomorrow ? 'tomorrow' : `on ${weekdayLabel} (${targetDate.slice(5)})`;

  const minHardHours = coachMemory?.minHardIntervalHours || 48;
  const prev2Ymd = addDaysLocalYmd(targetDate, -2);
  const prev2HadHard =
    minHardHours >= 72 &&
    didHaveQualityOnDate({ dateYmd: prev2Ymd, activities, scheduledWorkouts, activePlan });

  const prev7StartYmd = addDaysLocalYmd(targetDate, -7);
  const prev7Rides = activities.filter((a) => a.date >= prev7StartYmd && a.date < targetDate);
  const prev7Tss = Math.round(prev7Rides.reduce((s, a) => s + (a.tss || 0), 0));
  let prev7QualityCount = 0;
  for (let d = 1; d <= 7; d++) {
    if (
      didHaveQualityOnDate({
        dateYmd: addDaysLocalYmd(targetDate, -d),
        activities,
        scheduledWorkouts,
        activePlan,
      })
    ) {
      prev7QualityCount++;
    }
  }

  const start90Ymd = addDaysLocalYmd(todayYmd, -89);
  const rides90 = activities.filter((a) => a.date >= start90Ymd && a.date <= todayYmd);
  const avgWeeklyHours90 = blueprint.typicalWeeklyHours;
  const isStrengthDay = Boolean(
    coachMemory?.strengthDays?.includes(targetWeekday) ||
      blueprint.days[targetWeekday]?.hasHabitualStrength
  );

  const effLimiterKey: HexagonDimensionKey =
    limiterKey || inferClientFallbackLimiter(rides90, profile.ftp);
  const limMeta = LIMITER_SPEC[effLimiterKey];
  const effLimiterName = isEn
    ? limiterLabel && !/[\u4e00-\u9fa5]/.test(limiterLabel)
      ? limiterLabel
      : limMeta.fullLabelEn
    : limiterLabel || limMeta.fullLabel;

  const restPrefixZh = restDeferredFromLabel
    ? `${initialDate === todayYmd ? '今日' : '明日'}${restDeferredFromLabel}按你的习惯与连续负荷留作全休恢复；`
    : '';
  const restPrefixEn = restDeferredFromLabel
    ? `Keeping ${initialDate === todayYmd ? 'today' : 'tomorrow'} (${restDeferredFromLabel}) as a full rest day after your recent block; `
    : '';

  // Case A: High-intensity blocked by unified Coach Arbitrator (48h/72h post-quality, multi-day block cap, or strength day)
  if (!elig.allowHighIntensity || prev2HadHard || isStrengthDay) {
    const recMin = !blueprint.hasEnoughHistory
      ? 50
      : isStrengthDay
        ? Math.min(60, habitMin)
        : elig.recommendRest
          ? 45
          : Math.max(45, Math.min(habitMin, 150));
    const recSec = recMin * 60;
    const purePool = catalogWorkouts.filter((w) => isPureAerobicWorkout(w));
    const catalogPicks = rankCatalogWorkouts(
      purePool,
      {
        tags: ['recovery', 'endurance'],
        minNp: 0.48,
        maxNp: 0.72,
        targetDurSec: recSec,
        minDurSec: Math.max(1800, Math.round(recSec * 0.75)),
        maxDurSec: Math.max(3600, Math.round(recSec * 1.25)),
      },
      targetDate
    );
    const exactHabitSynth = buildPureSteadyZ2Workout({
      durationMin: recMin,
      isPostQuality: true,
      locale,
    });
    const hasExactDurInCatalog = catalogPicks.some(
      (w) => Math.abs(w.duration_seconds - recSec) <= Math.max(600, recSec * 0.18)
    );
    const candidates = hasExactDurInCatalog
      ? [...catalogPicks, exactHabitSynth].slice(0, 4)
      : [exactHabitSynth, ...catalogPicks].slice(0, 4);

    let rationale: string;
    if (elig.reason === 'quality_plus_long_endurance_block') {
      rationale = isEn
        ? `${restPrefixEn}You just stacked a hard session and a ${formatDurHuman(elig.dMinus1.min, true)} endurance ride (${elig.sum3dTss} TSS in 3d) — give your legs a breather ${targetDayWordEn} with an easy ${formatDurHuman(recMin, true)} low Z1–Z2 spin.`
        : `${restPrefixZh}这两天连着顶了强度课又骑了 ${formatDurHuman(elig.dMinus1.min)} 长有氧（近 3 天 ${elig.sum3dTss} TSS），腿已经干了不少活，${targetDayWordZh}别再加码了，顺一节 ${formatDurHuman(recMin)} 轻松有氧把疲劳化开。`;
    } else if (elig.reason === 'prev_day_quality' || prev2HadHard) {
      rationale = isEn
        ? `${restPrefixEn}Coming off a hard session, give yourself a full ${minHardHours}h recovery buffer ${targetDayWordEn} with a comfortable ${formatDurHuman(recMin, true)} Z1–Z2 spin matching your usual rhythm.`
        : `${restPrefixZh}前一天刚上过强度，留够 ${minHardHours}h 恢复缓冲，${targetDayWordZh}顺着你平时的习惯骑 ${formatDurHuman(recMin)} 舒服的稳态有氧，让双腿缓一缓。`;
    } else if (isStrengthDay) {
      rationale = isEn
        ? `${restPrefixEn}Usual strength day (${elig.sum3dTss} TSS over 3d) — keep ${targetDayWordEn} to a light ${formatDurHuman(recMin, true)} high-cadence spin so your legs stay loose.`
        : `${restPrefixZh}${targetDayWordZh}是你平时练力量的日子（近 3 天 ${elig.sum3dTss} TSS），车上就轻松转 ${formatDurHuman(recMin)} 高踏频放松一下腿。`;
    } else {
      rationale = isEn
        ? `${restPrefixEn}You’ve banked ${elig.sum3dTss} TSS (${formatDurHuman(elig.sum3dMin, true)}) over the last 3 days — keep ${targetDayWordEn} in an easy Z1–Z2 rhythm to absorb the work.`
        : `${restPrefixZh}近 3 天已经骑了 ${elig.sum3dTss} TSS（共 ${formatDurHuman(elig.sum3dMin)}），${targetDayWordZh}放慢节奏骑节轻松有氧，把前两天的训练消化掉。`;
    }
    const focusBadge = isEn ? 'Active Recovery' : '主动恢复排酸';
    return {
      kind: 'personalized',
      date: targetDate,
      isToday,
      isTomorrow,
      weekdayLabel,
      focusBadge,
      rationale,
      candidates: enrichPersonalizedCandidatesWithNotes(candidates, {
        ftp: profile.ftp,
        focusBadge,
        isTomorrow,
        isStrengthDay,
        locale,
      }),
    };
  }

  // Case B: Weekly 2-quality cap reached OR target weekday is the rider's habitual primary Long Endurance anchor day
  const targetSlot = blueprint.days[targetWeekday];
  const isHabitLongAnchor =
    blueprint.hasEnoughHistory &&
    targetSlot?.role === 'long_endurance' &&
    blueprint.habitualActiveDays.length >= 3 &&
    prev7QualityCount >= 1;

  if (prev7QualityCount >= 2 || isHabitLongAnchor) {
    const purePool = catalogWorkouts.filter((w) => !isHighIntensityWorkout(w));
    const catalogPicks = rankCatalogWorkouts(
      purePool,
      {
        tags: ['endurance', 'tempo'],
        minNp: 0.62,
        maxNp: 0.76,
        targetDurSec: habitDurSec,
        minDurSec: Math.max(2400, Math.round(habitDurSec * 0.78)),
        maxDurSec: Math.max(4500, Math.round(habitDurSec * 1.25)),
      },
      targetDate
    );
    const exactLongZ2 = buildPureSteadyZ2Workout({
      durationMin: habitMin,
      isPostQuality: false,
      locale,
    });
    const hasExactDur = catalogPicks.some(
      (w) => Math.abs(w.duration_seconds - habitDurSec) <= Math.max(900, habitDurSec * 0.18)
    );
    const candidates = hasExactDur
      ? [...catalogPicks, exactLongZ2].slice(0, 4)
      : [exactLongZ2, ...catalogPicks].slice(0, 4);

    const rationale =
      prev7QualityCount >= 2
        ? isEn
          ? `${restPrefixEn}You’ve already knocked out ${prev7QualityCount} quality sessions in the last 7 days (${prev7Tss} TSS). Two hard days a week is plenty — settle into ${formatDurHuman(habitMin, true)} of steady Z2 endurance ${targetDayWordEn}.`
          : `${restPrefixZh}近 7 天已经高质量顶了 ${prev7QualityCount} 堂重点课（共 ${prev7Tss} TSS），一周两次强度足够了，${targetDayWordZh}按你平时的节奏舒舒服服骑 ${formatDurHuman(habitMin)} 稳态有氧。`
        : isEn
          ? `${restPrefixEn}Fitting right into your usual ${weekdayLabel} ${formatDurHuman(habitMin, true)} endurance slot, enjoy a steady Z2 cruise ${targetDayWordEn} to build deep aerobic durability.`
          : `${restPrefixZh}顺着你 ${weekdayLabel} 平时骑 ${formatDurHuman(habitMin)} 耐力的习惯，${targetDayWordZh}稳稳当当巡航一节纯有氧，慢慢把有氧底子越攒越厚。`;
    const focusBadge = isEn ? 'Steady Aerobic Base' : '稳态有氧底座';
    return {
      kind: 'personalized',
      date: targetDate,
      isToday,
      isTomorrow,
      weekdayLabel,
      focusBadge,
      rationale,
      candidates: enrichPersonalizedCandidatesWithNotes(candidates, {
        ftp: profile.ftp,
        focusBadge,
        isTomorrow,
        isStrengthDay,
        locale,
      }),
    };
  }

  // Case C: Fresh & eligible for Quality -> Target 90-day #1 Limiter matched to habitual weekday duration
  const qualityTargetMin = Math.max(45, Math.min(habitMin, 135));
  const targetDur = qualityTargetMin * 60;
  const candidates = rankCatalogWorkouts(
    catalogWorkouts,
    {
      tags: limMeta.tags,
      minNp: limMeta.minNp,
      maxNp: limMeta.maxNp,
      targetDurSec: targetDur,
      minDurSec: Math.max(2400, Math.round(targetDur * 0.78)),
      maxDurSec: Math.max(4200, Math.round(targetDur * 1.25)),
    },
    targetDate
  );

  const rationale =
    rides90.length > 0
      ? isEn
        ? `${restPrefixEn}Legs have had a good breather. With your ${avgWeeklyHours90}h/wk base (around ${formatDurHuman(qualityTargetMin, true)} on ${weekdayLabel}s), ${targetDayWordEn} is a great window to work on ${effLimiterName}.`
        : `${restPrefixZh}这两天缓过劲来了，按你近 90 天周均 ${avgWeeklyHours90}h 的底子（${weekdayLabel}平时骑 ${formatDurHuman(qualityTargetMin)} 左右），${targetDayWordZh}正好来专注攻一下「${effLimiterName}」。`
      : isEn
        ? `Tuned to your current ${profile.ftp}W FTP (${(profile.ftp / Math.max(40, profile.weightKg)).toFixed(2)} W/kg). Once you sync your rides, I’ll tailor sessions around your real 90-day habits and limiters.`
        : `先按你目前的 ${profile.ftp}W FTP（${(profile.ftp / Math.max(40, profile.weightKg)).toFixed(2)} W/kg）挑了一节好上手的核心课；等同步完骑行记录，我再按你平时的习惯和短板来排。`;

  const focusBadge =
    rides90.length > 0
      ? isEn
        ? `Target Limiter · ${limMeta.shortLabelEn}`
        : `短板补强 · ${limMeta.shortLabel}`
      : isEn
        ? 'Threshold Builder'
        : '核心阈值建构';
  return {
    kind: 'personalized',
    date: targetDate,
    isToday,
    isTomorrow,
    weekdayLabel,
    focusBadge,
    rationale,
    candidates: enrichPersonalizedCandidatesWithNotes(candidates, {
      ftp: profile.ftp,
      focusBadge,
      isTomorrow,
      isStrengthDay,
      locale,
    }),
  };
}
