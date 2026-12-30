/**
 * Zero-cost deterministic proactive opening hook generator for the Dashboard AI Coach card.
 * Pure TypeScript — runs instantly on client mount ($0 LLM cost) and can be unit-tested in Node.
 */
import type {
  ActivityRecord,
  AthleteProfile,
  DailyNutritionDashboard,
  ScheduledWorkoutItem,
  TrainingPlan,
} from '../types.ts';
import { formatDuration } from '../types.ts';

export type CoachHookCase = 'recent_ride' | 'rest_day' | 'not_synced';

export interface CoachOpeningChip {
  id: string;
  label: string;
  action: 'send' | 'focus_meal' | 'navigate_connections';
  prompt?: string;
  mealHint?: string;
}

export interface TrainingLoadMetrics {
  ctl: number; // 42-day exponential moving average TSS
  atl: number; // 7-day exponential moving average TSS
  tsb: number; // Start-of-day Form (CTL_prev - ATL_prev)
  yesterdayTss: number;
  tss3d: number;
  tss7d: number;
  hasEnoughLoadHistory: boolean;
}

export interface CoachOpeningHook {
  hookCase: CoachHookCase;
  eyebrow: string;
  message: string;
  chips: [CoachOpeningChip, CoachOpeningChip, CoachOpeningChip];
  load: TrainingLoadMetrics;
  latestRide: ActivityRecord | null;
}

function parseYmdUtcMs(ymd: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(ymd || '');
  if (!m) return NaN;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function formatYmdUtcMs(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function diffDaysYmd(laterYmd: string, earlierYmd: string): number {
  const a = parseYmdUtcMs(laterYmd);
  const b = parseYmdUtcMs(earlierYmd);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 999;
  return Math.round((a - b) / 86_400_000);
}

function estimateActivityTss(a: ActivityRecord, ftp: number): number {
  if (typeof a.tss === 'number' && Number.isFinite(a.tss) && a.tss > 0) {
    return a.tss;
  }
  const safeFtp = Math.max(80, ftp || 200);
  if (a.movingSec > 0 && a.npWatts > 0) {
    const intensity = a.npWatts / safeFtp;
    return ((a.movingSec * a.npWatts * intensity) / (safeFtp * 3600)) * 100;
  }
  // Rough aerobic fallback for heart-rate-only or unpowered rides
  if (a.movingSec > 0) {
    return (a.movingSec / 3600) * 42;
  }
  return 0;
}

/**
 * Computes Banister-style CTL (42d), ATL (7d), and start-of-day TSB (Form) from ride history.
 */
export function computeTrainingLoadMetrics(
  activities: ActivityRecord[],
  todayYmd: string,
  ftp = 200
): TrainingLoadMetrics {
  const todayMs = parseYmdUtcMs(todayYmd);
  if (!Number.isFinite(todayMs) || !Array.isArray(activities) || activities.length === 0) {
    return {
      ctl: 0,
      atl: 0,
      tsb: 0,
      yesterdayTss: 0,
      tss3d: 0,
      tss7d: 0,
      hasEnoughLoadHistory: false,
    };
  }

  const dailyTss = new Map<string, number>();
  const activeDates = new Set<string>();
  for (const a of activities) {
    if (!a?.date) continue;
    const d = a.date.slice(0, 10);
    const tss = estimateActivityTss(a, ftp);
    dailyTss.set(d, (dailyTss.get(d) || 0) + tss);
    activeDates.add(d);
  }

  const lookbackDays = 90;
  const ctlK = 1 - Math.exp(-1 / 42);
  const atlK = 1 - Math.exp(-1 / 7);
  let ctl = 0;
  let atl = 0;
  let prevCtl = 0;
  let prevAtl = 0;

  for (let offset = lookbackDays; offset >= 0; offset--) {
    const dayStr = formatYmdUtcMs(todayMs - offset * 86_400_000);
    if (offset === 0) {
      prevCtl = ctl;
      prevAtl = atl;
    }
    const tss = dailyTss.get(dayStr) || 0;
    ctl += (tss - ctl) * ctlK;
    atl += (tss - atl) * atlK;
  }

  const yesterdayStr = formatYmdUtcMs(todayMs - 86_400_000);
  let tss3d = 0;
  let tss7d = 0;
  for (let offset = 0; offset < 7; offset++) {
    const dayStr = formatYmdUtcMs(todayMs - offset * 86_400_000);
    const v = dailyTss.get(dayStr) || 0;
    if (offset < 3) tss3d += v;
    tss7d += v;
  }

  return {
    ctl: Math.round(ctl),
    atl: Math.round(atl),
    tsb: Math.round(prevCtl - prevAtl),
    yesterdayTss: Math.round(dailyTss.get(yesterdayStr) || 0),
    tss3d: Math.round(tss3d),
    tss7d: Math.round(tss7d),
    hasEnoughLoadHistory: activeDates.size >= 5,
  };
}

function getLatestActivity(activities: ActivityRecord[]): ActivityRecord | null {
  if (!Array.isArray(activities) || activities.length === 0) return null;
  const sorted = [...activities].filter((a) => a && typeof a.date === 'string').sort((a, b) => {
    const dCmp = b.date.localeCompare(a.date);
    if (dCmp !== 0) return dCmp;
    return (b.startEpochSec || 0) - (a.startEpochSec || 0);
  });
  return sorted[0] || null;
}

function isWithin48Hours(act: ActivityRecord, todayYmd: string, nowMs: number): boolean {
  if (typeof act.startEpochSec === 'number' && Number.isFinite(act.startEpochSec) && act.startEpochSec > 0) {
    const ageHours = (nowMs / 1000 - act.startEpochSec) / 3600;
    if (ageHours >= -2 && ageHours <= 48) return true;
    if (ageHours > 48) return false;
  }
  const daysAgo = diffDaysYmd(todayYmd, act.date.slice(0, 10));
  return daysAgo >= 0 && daysAgo <= 1;
}

function buildRideHighlight(act: ActivityRecord, locale: 'zh' | 'en'): string {
  const isEn = locale === 'en';
  const dec =
    typeof act.decouplingPct === 'number' && Number.isFinite(act.decouplingPct)
      ? Math.round(act.decouplingPct * 10) / 10
      : null;
  const blockCount = Array.isArray(act.workBlocks) ? act.workBlocks.length : 0;
  const kj = Math.round(act.workKj || 0);

  if (dec !== null && dec >= 0 && dec <= 3.5 && act.movingSec >= 2400) {
    return isEn
      ? `HR drift stayed rock-solid at ${dec}%`
      : `心率漂移仅 ${dec}% 很稳`;
  }
  if (act.countsAsQuality && blockCount >= 2) {
    return isEn
      ? `nailed ${blockCount} quality work blocks`
      : `间歇完成度很高（${blockCount} 组做功块）`;
  }
  if (dec !== null && dec >= 8 && act.movingSec >= 2400) {
    return isEn
      ? `late HR drift hit ${dec}% — prioritize hydration & cooling`
      : `后程心率漂移 ${dec}%，记得补水电解质`;
  }
  if (kj >= 500) {
    return isEn
      ? `burned ~${kj} kcal — refuel carbs promptly`
      : `消耗约 ${kj} kcal 记得及时补碳`;
  }
  if (act.intensityFactor >= 0.85) {
    return isEn
      ? `solid intensity at IF ${act.intensityFactor.toFixed(2)}`
      : `强度很到位（IF ${act.intensityFactor.toFixed(2)}）`;
  }
  if (kj > 0) {
    return isEn
      ? `banked ${kj} kJ of aerobic work`
      : `累积 ${kj} kJ 有氧做功`;
  }
  if (act.distanceKm > 0) {
    return isEn
      ? `logged ${act.distanceKm} km in the bank`
      : `稳稳拿下 ${act.distanceKm} km`;
  }
  return isEn ? 'nice effort getting out there' : '打卡完成得很扎实';
}

function getTodayPlannedTitle(
  todayYmd: string,
  scheduledWorkouts?: ScheduledWorkoutItem[],
  activePlan?: TrainingPlan | null
): string | null {
  const sched = (scheduledWorkouts || []).find(
    (s) => s && s.date === todayYmd && s.status !== 'skipped'
  );
  if (sched?.title) return sched.title;
  if (activePlan?.appliedToCalendar === true) {
    const planDay = activePlan.days.find((d) => d.date === todayYmd && d.dayType !== 'rest');
    if (planDay?.title) return planDay.title;
  }
  return null;
}

export function buildCoachOpeningHook(params: {
  activities: ActivityRecord[];
  scheduledWorkouts?: ScheduledWorkoutItem[];
  activePlan?: TrainingPlan | null;
  nutritionToday?: DailyNutritionDashboard | null;
  profile: AthleteProfile;
  icuConnected: boolean;
  stravaConnected: boolean;
  todayYmd: string;
  locale: 'zh' | 'en';
  nowMs?: number;
}): CoachOpeningHook {
  const {
    activities,
    scheduledWorkouts,
    activePlan,
    nutritionToday,
    profile,
    icuConnected,
    stravaConnected,
    todayYmd,
    locale,
    nowMs = Date.now(),
  } = params;
  const isEn = locale === 'en';
  const safeActs = Array.isArray(activities) ? activities.filter((a) => a && typeof a.date === 'string') : [];
  const load = computeTrainingLoadMetrics(safeActs, todayYmd, profile.ftp);
  const latestRide = getLatestActivity(safeActs);
  const mealLoggedCount = nutritionToday?.meals?.length || 0;
  const targetKcal = nutritionToday?.budget?.targetKcal || 0;
  const remainingKcal = nutritionToday?.remaining?.kcal;
  const todayPlannedTitle = getTodayPlannedTitle(todayYmd, scheduledWorkouts, activePlan);

  // ── Case C: Not yet synced ──────────────────────────────
  if (safeActs.length === 0) {
    const mealHint = isEn
      ? 'e.g. Lunch: chicken rice bowl, latte, and a banana'
      : '例：中午吃了一碗牛肉面加卤蛋和冰美式';
    return {
      hookCase: 'not_synced',
      eyebrow:
        icuConnected || stravaConnected
          ? isEn
            ? 'Connected · Ready to sync'
            : '已绑账号 · 待拉取骑行'
          : isEn
            ? 'Daily AI Coach · Preview'
            : '每日私教 · 抢先体验',
      message: isEn
        ? `Sync Intervals.icu / Strava or drop a .FIT file and I'll analyze every ride, track fatigue, and suggest your next workout automatically. No rides synced yet? You can still tell me what you ate in one sentence to log calories & carbs right now.`
        : `连接 Intervals.icu / Strava 或上传 .FIT 后，我会在每次骑完自动复盘功率漂移、结合疲劳度安排明天课表。还没同步数据？也可以先发一句话告诉我今天吃了啥，立刻体验自动算热量与碳水～`,
      chips: [
        {
          id: 'connect_sources',
          label: isEn ? 'Connect ICU / Strava / .FIT' : '连 Intervals.icu / Strava / .FIT',
          action: 'navigate_connections',
        },
        {
          id: 'try_meal_log',
          label: isEn ? 'Try 1-line meal logging' : '先用一句话记餐（自动算碳水）',
          action: 'focus_meal',
          mealHint,
        },
        {
          id: 'how_to_start',
          label: isEn ? 'How to train before syncing?' : '没连数据前，今天怎么练？',
          action: 'send',
          prompt: isEn
            ? "I haven't synced rides yet. Suggest a balanced first workout around 60 minutes based on my FTP."
            : '我还没同步骑行数据，按我当前 FTP 推荐一节 60 分钟适合开练的课表',
        },
      ],
      load,
      latestRide: null,
    };
  }

  // ── Case A: Recent ride within 48h ──────────────────────
  if (latestRide && isWithin48Hours(latestRide, todayYmd, nowMs)) {
    const daysAgo = diffDaysYmd(todayYmd, latestRide.date.slice(0, 10));
    const title = (latestRide.name || (isEn ? 'Recent Ride' : '最近骑行')).slice(0, 28);
    const dur = formatDuration(latestRide.movingSec || 0, locale);
    const powerOrDist =
      latestRide.npWatts > 0
        ? `NP ${Math.round(latestRide.npWatts)}W`
        : `${latestRide.distanceKm || 0}km`;
    const highlight = buildRideHighlight(latestRide, locale);
    const mealHint = isEn
      ? 'e.g. Post-ride: latte, 2 eggs on toast, banana'
      : '例：练后喝了拿铁、2个水煮蛋、1根香蕉和一碗牛肉面';

    const zhTimePrefix = daysAgo <= 0 ? '看到你刚完成了' : '看到你昨天完成了';
    const enTimePrefix = daysAgo <= 0 ? 'Just saw you finished' : 'Following up on yesterday’s';
    const message = isEn
      ? `${enTimePrefix} [${title} · ${dur} · ${powerOrDist}] — ${highlight}. ${
          mealLoggedCount === 0
            ? 'How are the legs feeling? You can also drop what you ate post-ride in one sentence.'
            : 'How are the legs feeling? Ask for a breakdown or log your next meal anytime.'
        }`
      : `${zhTimePrefix}【${title} · ${dur} · ${powerOrDist}】，${highlight}。${
          mealLoggedCount === 0
            ? '今天腿感怎么样？也可以直接跟我说一句练后吃了啥～'
            : '今天腿感怎么样？想细拆哪段或继续记下一餐都可以～'
        }`;

    const eyebrowParts = [
      daysAgo <= 0 ? (isEn ? 'Today’s ride' : '刚完成') : isEn ? 'Yesterday’s ride' : '昨日骑行',
    ];
    if (latestRide.tss > 0) eyebrowParts.push(`${Math.round(latestRide.tss)} TSS`);
    if (load.hasEnoughLoadHistory) eyebrowParts.push(`TSB ${load.tsb >= 0 ? `+${load.tsb}` : load.tsb}`);

    return {
      hookCase: 'recent_ride',
      eyebrow: eyebrowParts.join(' · '),
      message,
      chips: [
        {
          id: 'review_ride',
          label: isEn ? 'Review this ride / any fade?' : '复盘这场表现 / 哪段掉功了',
          action: 'send',
          prompt: isEn
            ? `Review my latest ride "${title}" — did my power or HR fade, and what should I note for recovery?`
            : `复盘我最近这场「${title}」，看看整体表现、有没有掉功或心率漂移，以及恢复重点`,
        },
        {
          id: 'log_post_ride_meal',
          label: isEn ? 'Log post-ride meal in 1 line' : '一句话记练后饮食（自动算碳水）',
          action: 'focus_meal',
          mealHint,
        },
        {
          id: 'recommend_tomorrow',
          label: isEn ? "Suggest tomorrow's workout" : '按今天状态推荐明天课程',
          action: 'send',
          prompt: isEn
            ? 'Based on this recent ride and my current fatigue, what workout should I do tomorrow?'
            : '按我最近这场骑行和当前疲劳状态，推荐明天最合适的一节训练课',
        },
      ],
      load,
      latestRide,
    };
  }

  // ── Case B: Rest day / No ride within 48h ───────────────
  const daysSinceLast = latestRide ? Math.max(2, diffDaysYmd(todayYmd, latestRide.date.slice(0, 10))) : 0;
  const formTagZh = load.hasEnoughLoadHistory
    ? load.tsb <= -11
      ? `疲劳稍高（TSB ${load.tsb}），适合优先排酸恢复`
      : load.tsb >= 5
        ? `状态比较轻盈（TSB +${load.tsb}），随时可以上点质量刺激`
        : `负荷节奏平稳（TSB ${load.tsb >= 0 ? `+${load.tsb}` : load.tsb}）`
    : load.tss7d > 0
      ? `近 7 天累计 ${load.tss7d} TSS，恢复节奏挺稳`
      : `距上一场骑行已休息 ${daysSinceLast} 天`;

  const formTagEn = load.hasEnoughLoadHistory
    ? load.tsb <= -11
      ? `fatigue is elevated (TSB ${load.tsb}) — lean toward easy recovery`
      : load.tsb >= 5
        ? `legs look fresh (TSB +${load.tsb}) — good window for quality work`
        : `form is balanced (TSB ${load.tsb >= 0 ? `+${load.tsb}` : load.tsb})`
    : load.tss7d > 0
      ? `7-day load sits at ${load.tss7d} TSS`
      : `it's been ${daysSinceLast} days since your last ride`;

  const kcalClauseZh =
    targetKcal > 0
      ? mealLoggedCount > 0 && remainingKcal !== undefined
        ? `今日热量目标 ${targetKcal} kcal（${
            remainingKcal >= 0 ? `还剩 ${remainingKcal}` : `已超 ${Math.abs(remainingKcal)}`
          } kcal）`
        : `今日建议热量目标约 ${targetKcal} kcal`
      : '';
  const kcalClauseEn =
    targetKcal > 0
      ? mealLoggedCount > 0 && remainingKcal !== undefined
        ? `today's target is ${targetKcal} kcal (${
            remainingKcal >= 0 ? `${remainingKcal} left` : `${Math.abs(remainingKcal)} over`
          })`
        : `today's fueling target is ~${targetKcal} kcal`
      : '';

  const planClauseZh = todayPlannedTitle ? `，日历上今天排了「${todayPlannedTitle}」` : '';
  const planClauseEn = todayPlannedTitle ? `, with "${todayPlannedTitle}" on today's calendar` : '';

  const message = isEn
    ? `${
        load.yesterdayTss > 0 ? `Yesterday added ${load.yesterdayTss} TSS — ` : `Rest day check-in — `
      }${formTagEn}${planClauseEn}${kcalClauseEn ? `, and ${kcalClauseEn}` : ''}. Want to pick today's ride or log what you ate in one sentence?`
    : `${
        load.yesterdayTss > 0 ? `昨天累计 ${load.yesterdayTss} TSS，当前` : `今天暂无骑行记录，当前`
      }${formTagZh}${planClauseZh}${kcalClauseZh ? `，${kcalClauseZh}` : ''}。想选一节今天的课，还是直接说一句今天吃了啥？`;

  const eyebrowParts: string[] = [isEn ? 'Daily Check-In' : '今日状态'];
  if (load.hasEnoughLoadHistory) {
    eyebrowParts.push(`CTL ${load.ctl}`, `TSB ${load.tsb >= 0 ? `+${load.tsb}` : load.tsb}`);
  } else if (load.tss7d > 0) {
    eyebrowParts.push(isEn ? `7d ${load.tss7d} TSS` : `近7天 ${load.tss7d} TSS`);
  }

  const mealHint = isEn
    ? 'e.g. Lunch: salmon rice bowl, greens, and an Americano'
    : '例：中午吃了一碗牛肉面加卤蛋和冰美式';

  return {
    hookCase: 'rest_day',
    eyebrow: eyebrowParts.join(' · '),
    message,
    chips: [
      {
        id: 'recommend_recovery',
        label: isEn ? 'Pick an easy recovery ride' : '推荐一节轻松恢复课',
        action: 'send',
        prompt: isEn
          ? 'Recommend an easy 45–60 minute recovery or Z2 ride for today based on my current load.'
          : '结合我当前负荷，推荐一节 45–60 分钟轻松排酸或 Z2 恢复课',
      },
      {
        id: 'log_today_meal',
        label: isEn ? "Log meal & check calorie gap" : '记一下今天吃了啥，看热量缺口',
        action: 'focus_meal',
        mealHint,
      },
      {
        id: 'adjust_week_plan',
        label: isEn ? "Adjust this week's training" : '调整本周训练计划',
        action: 'send',
        prompt: isEn
          ? 'Look at my recent load and help me structure the rest of this week’s key rides and recovery days.'
          : '结合我最近训练负荷，帮我梳理本周接下来的强度课与恢复日安排',
      },
    ],
    load,
    latestRide,
  };
}
