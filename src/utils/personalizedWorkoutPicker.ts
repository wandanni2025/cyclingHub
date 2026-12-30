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
  CoachMemoryProfile,
  HexagonDimensionKey,
  ScheduledWorkoutItem,
  ScheduledWorkoutSource,
  TrainingPlan,
  Workout,
} from '../types';
import { formatDuration } from '../types';
import { getCurrentLocale } from '../i18n';
import { enrichPersonalizedCandidatesWithNotes } from './coachWorkoutNotes';
import { findBestActivityMatchForWorkout } from './workoutCompletionMatch';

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

function medianDurationSec(rides: ActivityRecord[], fallbackSec: number, minSec: number, maxSec: number): number {
  const vals = rides
    .map((r) => Math.round(r.movingSec || 0))
    .filter((s) => s >= 1500)
    .sort((a, b) => a - b);
  if (vals.length === 0) return fallbackSec;
  const mid = vals[Math.floor(vals.length / 2)];
  return Math.max(minSec, Math.min(maxSec, Math.round(mid / 300) * 300));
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

  // Broad fallback if strict duration window had 0 tag hits
  return catalog
    .filter((w) => w.duration_seconds >= 1800 && w.duration_seconds <= 7200)
    .slice(0, limit);
}

export function resolveDashboardWorkoutSlot(params: {
  todayYmd: string;
  isPro: boolean;
  profile: AthleteProfile;
  activities: ActivityRecord[];
  scheduledWorkouts?: ScheduledWorkoutItem[];
  activePlan?: TrainingPlan | null;
  coachMemory?: CoachMemoryProfile;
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
    scheduledWorkouts = [],
    activePlan = null,
    coachMemory,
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

  const targetDate = alreadyTrainedToday ? tomorrowYmd : todayYmd;
  const isTomorrow = targetDate === tomorrowYmd;
  const { isoWeekday: targetWeekday, label: weekdayLabel } = getWeekdayInfo(targetDate, locale);

  const prev1Ymd = addDaysLocalYmd(targetDate, -1);
  const prev3StartYmd = addDaysLocalYmd(targetDate, -3);
  const prev4StartYmd = addDaysLocalYmd(targetDate, -4);
  const prev7StartYmd = addDaysLocalYmd(targetDate, -7);
  const start90Ymd = addDaysLocalYmd(todayYmd, -89);

  const prev1Rides = actsByDate.get(prev1Ymd) || [];
  const prev1Tss = Math.round(prev1Rides.reduce((s, a) => s + (a.tss || 0), 0));
  const prev1Sec = prev1Rides.reduce((s, a) => s + (a.movingSec || 0), 0);
  const prev1HadHard = prev1Rides.some((a) => a.countsAsQuality) || prev1Tss >= 110 || prev1Sec >= 8400;

  const minHardHours = coachMemory?.minHardIntervalHours || 48;
  const prev2Ymd = addDaysLocalYmd(targetDate, -2);
  const prev2HadHard =
    minHardHours >= 72 &&
    (actsByDate.get(prev2Ymd) || []).some((a) => a.countsAsQuality || (a.tss || 0) >= 120);

  const prev3Rides = activities.filter((a) => a.date >= prev3StartYmd && a.date < targetDate);
  const prev3Tss = Math.round(prev3Rides.reduce((s, a) => s + (a.tss || 0), 0));
  const prev4Rides = activities.filter((a) => a.date >= prev4StartYmd && a.date < targetDate);
  const prev4Tss = Math.round(prev4Rides.reduce((s, a) => s + (a.tss || 0), 0));
  const prev4Quality = prev4Rides.filter((a) => a.countsAsQuality).length;

  const prev7Rides = activities.filter((a) => a.date >= prev7StartYmd && a.date < targetDate);
  const prev7Tss = Math.round(prev7Rides.reduce((s, a) => s + (a.tss || 0), 0));
  const prev7QualityCount = prev7Rides.filter((a) => a.countsAsQuality).length;

  const rides90 = activities.filter((a) => a.date >= start90Ymd && a.date <= todayYmd);
  const avgWeeklyHours90 =
    Math.round(((rides90.reduce((s, a) => s + (a.movingSec || 0), 0) / 3600) / (90 / 7)) * 10) / 10;

  const weekdayRides90 = rides90.filter((r) => {
    const wd = getWeekdayInfo(r.date).isoWeekday;
    return wd >= 1 && wd <= 5;
  });
  const weekendRides90 = rides90.filter((r) => {
    const wd = getWeekdayInfo(r.date).isoWeekday;
    return wd === 6 || wd === 7;
  });

  const typicalWeekdaySec = medianDurationSec(weekdayRides90, 3600, 2700, 5400);
  const typicalWeekendSec = medianDurationSec(weekendRides90, 5400, 4500, 10800);
  const isTargetWeekend = targetWeekday === 6 || targetWeekday === 7;
  const isStrengthDay = Boolean(coachMemory?.strengthDays?.includes(targetWeekday));

  const effLimiterKey: HexagonDimensionKey =
    limiterKey || inferClientFallbackLimiter(rides90, profile.ftp);
  const limMeta = LIMITER_SPEC[effLimiterKey];
  const effLimiterName = isEn
    ? limiterLabel && !/[\u4e00-\u9fa5]/.test(limiterLabel)
      ? limiterLabel
      : limMeta.fullLabelEn
    : limiterLabel || limMeta.fullLabel;

  // Case A: Recovery / Active Flush needed
  if (prev1HadHard || prev2HadHard || prev3Tss >= 230 || isStrengthDay) {
    const candidates = rankCatalogWorkouts(
      catalogWorkouts,
      {
        tags: ['recovery', 'endurance'],
        minNp: 0.45,
        maxNp: 0.65,
        targetDurSec: 3000,
        minDurSec: 1800,
        maxDurSec: 4200,
      },
      targetDate
    );
    let rationale: string;
    if (isTomorrow) {
      rationale = isEn
        ? `You already rode ${formatDuration(todaySec, 'en')} (${todayTss} TSS) today, with ${prev4Tss} TSS over the past 4 days${
            prev4Quality > 0 ? ` (including ${prev4Quality} quality session${prev4Quality > 1 ? 's' : ''})` : ''
          }. Spin an easy 45–60m Z1–Z2 recovery ride tomorrow to absorb the load.`
        : `今日已完成 ${formatDuration(todaySec)}（${todayTss} TSS），近 4 天累计 ${prev4Tss} TSS${
            prev4Quality > 0 ? `（含 ${prev4Quality} 次质量长骑）` : ''
          }；明日宜安排 45–60m Z1–Z2 轻松恢复排酸，消化负荷不叠加疲劳。`;
    } else if (isStrengthDay) {
      rationale = isEn
        ? `Today is set as a strength day (${prev3Tss} TSS over the past 3 days). Stick to a light 40–50m high-cadence active recovery spin.`
        : `今日为你设定的常规力量日（近 3 天已累积 ${prev3Tss} TSS），建议仅做 40–50m 高踏频低功率主动恢复。`;
    } else {
      rationale = isEn
        ? `Your 3-day load is ${prev3Tss} TSS. Respecting your ${minHardHours}h hard-day spacing, prioritize an easy aerobic flush today.`
        : `近 3 天累计负荷达 ${prev3Tss} TSS，按 ${minHardHours}h 强度恢复间隔原则，今日优先轻松有氧排酸促超量恢复。`;
    }
    const focusBadge = isEn ? 'Active Recovery' : '主动恢复排酸';
    return {
      kind: 'personalized',
      date: targetDate,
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

  // Case B: Weekly 2-quality cap reached or steady weekend aerobic endurance block
  if (prev7QualityCount >= 2 || (isTargetWeekend && prev3Tss >= 135)) {
    const targetDur = isTargetWeekend ? typicalWeekendSec : typicalWeekdaySec;
    const candidates = rankCatalogWorkouts(
      catalogWorkouts,
      {
        tags: ['endurance', 'tempo'],
        minNp: 0.62,
        maxNp: 0.76,
        targetDurSec: targetDur,
        minDurSec: Math.max(2400, Math.round(targetDur * 0.7)),
        maxDurSec: Math.max(5400, Math.round(targetDur * 1.35)),
      },
      targetDate
    );
    const rationale =
      prev7QualityCount >= 2
        ? isEn
          ? `You've hit ${prev7QualityCount} quality sessions in the last 7 days (${prev7Tss} TSS). Keeping to the 2-hard-days/week cap, go with steady Z2 endurance ${
              isTomorrow ? 'tomorrow' : 'today'
            } to consolidate aerobic base.`
          : `近 7 天已完成 ${prev7QualityCount} 次质量刺激（累计 ${prev7Tss} TSS），守住“每周最多 2 次高强度”红线，${
              isTomorrow ? '明日' : '今日'
            }安排稳态 Z2 有氧夯实耐力底座。`
        : isEn
          ? `Based on your weekend endurance rhythm and ${prev3Tss} TSS over the last 3 days, a steady aerobic ride ${
              isTomorrow ? 'tomorrow' : 'today'
            } will boost durability and fat oxidation.`
          : `结合你周末长有氧节奏与近 3 天 ${prev3Tss} TSS 负荷，${
              isTomorrow ? '明日' : '今日'
            }建议稳态耐力巡航提升脂肪氧化与抗衰减。`;
    const focusBadge = isEn ? 'Steady Aerobic Base' : '稳态有氧底座';
    return {
      kind: 'personalized',
      date: targetDate,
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

  // Case C: Fresh legs -> Target 90-day #1 Limiter (or FTP/SweetSpot baseline when 0 synced rides)
  const targetDur = isTargetWeekend ? Math.min(7200, typicalWeekendSec) : typicalWeekdaySec;
  const candidates = rankCatalogWorkouts(
    catalogWorkouts,
    {
      tags: limMeta.tags,
      minNp: limMeta.minNp,
      maxNp: limMeta.maxNp,
      targetDurSec: targetDur,
      minDurSec: Math.max(2400, Math.round(targetDur * 0.72)),
      maxDurSec: Math.max(4800, Math.round(targetDur * 1.35)),
    },
    targetDate
  );

  const rationale =
    rides90.length > 0
      ? isEn
        ? `${isTomorrow ? `Today's load was light (${todayTss} TSS). ` : 'Well-rested over the past 48h. '}Pairing your ${avgWeeklyHours90}h/wk 90-day baseline with your #1 limiter (${effLimiterName}), ${
            isTomorrow ? 'tomorrow' : 'today'
          } is a great window for targeted intensity.`
        : `${isTomorrow ? `今日骑行负荷温和（${todayTss} TSS），` : '近 48h 恢复充分，'}结合你近 90 天周均 ${avgWeeklyHours90}h 底盘与第一短板「${effLimiterName}」，${
            isTomorrow ? '明日' : '今日'
          }适合安排一节定向突破课。`
      : isEn
        ? `Matched to your current FTP of ${profile.ftp}W (${(profile.ftp / Math.max(40, profile.weightKg)).toFixed(2)} W/kg). Sync your rides to tailor workouts to your 90-day power profile.`
        : `按你当前 FTP ${profile.ftp}W（${(profile.ftp / Math.max(40, profile.weightKg)).toFixed(2)} W/kg）匹配的今日核心课表；同步骑行数据后将自动结合近 90 天短板动态排课。`;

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
