/**
 * Plugin: Daily Coach <-> Training Calendar Bidirectional Bridge (`server/coach/calendarOps.ts`).
 *
 * Capabilities:
 * 1. `formatUpcoming14dCalendarForPrompt`: Gives the Daily Coach exact `YYYY-MM-DD (周X)` visibility
 *    across the rest of this week + all 7 days of next week (`scheduledWorkouts`, applied `activePlan`,
 *    and `strengthActivities`).
 * 2. `sanitizeLlmCalendarOps`: Validates LLM-emitted single-day or multi-day `calendarOps` (`schedule` / `clear`).
 * 3. `buildFallbackCalendarOpsIfNeeded`: Deterministic safety net when `!live` or when the rider explicitly
 *    asks to arrange/schedule next week / this week / a specific day and the LLM omitted `calendarOps`.
 * 4. `executeCoachCalendarOps`: Resolves real `%FTP` structured workouts (catalog + tailored duration builder),
 *    enforces 48h high-intensity spacing & Coach Brain time/fatigue guardrails, snapshots replaced items
 *    for 1-click Undo, and persists directly into `st.scheduledWorkouts`.
 */
import type {
  ActivityRecord,
  CoachBrainState,
  CoachChatScheduledCalendar,
  CoachChatScheduledCalendarEntry,
  CoachMemoryProfile,
  ScheduledWorkoutItem,
  StrengthActivityRecord,
  TrainingPlan,
  Workout,
} from '../../src/types.ts';
import { buildTailoredDurationWorkout } from '../engines/racePlanEngine.ts';

export type CalendarOpFocus =
  | 'recovery'
  | 'endurance'
  | 'tempo'
  | 'sweetspot'
  | 'threshold'
  | 'vo2max'
  | 'anaerobic'
  | 'sprint';

export interface LlmCalendarOp {
  action: 'schedule' | 'clear';
  date: string;
  focus?: CalendarOpFocus;
  durationMin?: number;
  title?: string;
  note?: string;
}

const VALID_FOCUSES = new Set<CalendarOpFocus>([
  'recovery',
  'endurance',
  'tempo',
  'sweetspot',
  'threshold',
  'vo2max',
  'anaerobic',
  'sprint',
]);

const HARD_FOCUSES = new Set<CalendarOpFocus>([
  'threshold',
  'vo2max',
  'anaerobic',
  'sprint',
]);

const WEEKDAY_ZH_SUN0 = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const WEEKDAY_EN_SUN0 = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function shiftYmdUtc(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.slice(0, 10).split('-').map(Number);
  const dt = new Date(Date.UTC(y || 2026, (m || 1) - 1, (d || 1) + deltaDays));
  return dt.toISOString().slice(0, 10);
}

/** ISO weekday: 1 = Monday .. 7 = Sunday */
export function getIsoWeekday(ymd: string): number {
  const [y, m, d] = ymd.slice(0, 10).split('-').map(Number);
  const sun0 = new Date(Date.UTC(y || 2026, (m || 1) - 1, d || 1)).getUTCDay();
  return sun0 === 0 ? 7 : sun0;
}

export function getMondayOfWeek(ymd: string): string {
  const iso = getIsoWeekday(ymd);
  return shiftYmdUtc(ymd, -(iso - 1));
}

function diffDaysUtc(laterYmd: string, earlierYmd: string): number {
  const [y1, m1, d1] = laterYmd.slice(0, 10).split('-').map(Number);
  const [y2, m2, d2] = earlierYmd.slice(0, 10).split('-').map(Number);
  return Math.round(
    (Date.UTC(y1 || 2026, (m1 || 1) - 1, d1 || 1) -
      Date.UTC(y2 || 2026, (m2 || 1) - 1, d2 || 1)) /
      86_400_000
  );
}

function normalizeFocus(raw: unknown): CalendarOpFocus {
  const s = String(raw || '').trim().toLowerCase().replace(/[\s_-]+/g, '');
  if (VALID_FOCUSES.has(s as CalendarOpFocus)) return s as CalendarOpFocus;
  if (s === 'z1' || s === 'easy' || s === 'active_recovery') return 'recovery';
  if (s === 'z2' || s === 'aerobic' || s === 'long' || s === 'base') return 'endurance';
  if (s === 'z3') return 'tempo';
  if (s === 'ss' || s === 'sst' || s === 'sweet_spot') return 'sweetspot';
  if (s === 'ftp' || s === 'z4' || s === 'overunder') return 'threshold';
  if (s === 'vo2' || s === 'z5') return 'vo2max';
  if (s === 'z6') return 'anaerobic';
  if (s === 'z7') return 'sprint';
  return 'endurance';
}

/**
 * Formats remaining days of THIS week + all 7 days of NEXT week (Mon–Sun) with exact
 * `YYYY-MM-DD (周X)` labels and existing planned workouts so the LLM never miscalculates dates.
 */
export function formatUpcoming14dCalendarForPrompt(params: {
  todayYmd: string;
  scheduledWorkouts?: ScheduledWorkoutItem[];
  activePlan?: TrainingPlan | null;
  strengthActivities?: StrengthActivityRecord[];
  locale?: 'zh' | 'en';
}): string {
  const {
    todayYmd,
    scheduledWorkouts = [],
    activePlan = null,
    strengthActivities = [],
    locale = 'zh',
  } = params;
  const isEn = locale === 'en';
  const thisMon = getMondayOfWeek(todayYmd);
  const nextMon = shiftYmdUtc(thisMon, 7);
  const nextSun = shiftYmdUtc(nextMon, 6);
  const tomorrowYmd = shiftYmdUtc(todayYmd, 1);

  const schedByDate = new Map<string, ScheduledWorkoutItem[]>();
  const overriddenDates = new Set<string>();
  for (const item of scheduledWorkouts) {
    if (!item || item.status === 'skipped' || item.date < todayYmd || item.date > nextSun) continue;
    if (item.source === 'plan_override') overriddenDates.add(item.date);
    const arr = schedByDate.get(item.date) || [];
    arr.push(item);
    schedByDate.set(item.date, arr);
  }

  const planByDate = new Map<string, { title: string; min: number; ifPct: number }>();
  if (activePlan?.appliedToCalendar === true && Array.isArray(activePlan.days)) {
    for (const d of activePlan.days) {
      if (!d || d.date < todayYmd || d.date > nextSun) continue;
      if (d.dayType === 'rest' || !d.workout || overriddenDates.has(d.date)) continue;
      planByDate.set(d.date, {
        title: d.title || d.workout.name,
        min: Math.round((d.workout.duration_seconds || 0) / 60),
        ifPct: Math.round((d.workout.normalized_power_pct || 0.65) * 100),
      });
    }
  }

  const strengthByDate = new Map<string, StrengthActivityRecord[]>();
  for (const s of strengthActivities) {
    if (!s || s.date < todayYmd || s.date > nextSun) continue;
    const arr = strengthByDate.get(s.date) || [];
    arr.push(s);
    strengthByDate.set(s.date, arr);
  }

  const lines: string[] = [];
  let cur = todayYmd;
  while (cur <= nextSun) {
    const [y, m, d] = cur.split('-').map(Number);
    const sun0 = new Date(Date.UTC(y || 2026, (m || 1) - 1, d || 1)).getUTCDay();
    const isNextWeek = cur >= nextMon;
    const wdLabel = isEn ? WEEKDAY_EN_SUN0[sun0] : WEEKDAY_ZH_SUN0[sun0];
    const relTag =
      cur === todayYmd
        ? isEn
          ? 'Today'
          : '今天/本周'
        : cur === tomorrowYmd
          ? isEn
            ? 'Tomorrow'
            : `明天/${isNextWeek ? '下周' : '本周'}`
          : isNextWeek
            ? isEn
              ? `Next ${wdLabel}`
              : `下${wdLabel}`
            : isEn
              ? `This ${wdLabel}`
              : `本${wdLabel}`;

    const dayScheds = schedByDate.get(cur) || [];
    const dayPlan = planByDate.get(cur);
    const dayStrs = strengthByDate.get(cur) || [];
    const parts: string[] = [];

    for (const s of dayScheds) {
      const min = Math.round((s.workout?.duration_seconds || 3600) / 60);
      const ifPct = Math.round((s.workout?.normalized_power_pct || 0.65) * 100);
      parts.push(`"${s.title || s.workout?.name}" (${min}m, IF ${ifPct}%)`);
    }
    if (dayScheds.length === 0 && dayPlan) {
      parts.push(`"${dayPlan.title}" (${dayPlan.min}m, IF ${dayPlan.ifPct}%)`);
    }
    for (const st of dayStrs) {
      parts.push(isEn ? `Strength: ${st.name} (${st.durationMin}m)` : `力量: ${st.name} (${st.durationMin}m)`);
    }

    const summary = parts.length > 0 ? parts.join(' + ') : isEn ? 'Open / Rest' : '空 / 休息';
    lines.push(`- ${cur} (${wdLabel}, ${relTag}): ${summary}`);
    cur = shiftYmdUtc(cur, 1);
  }

  return isEn
    ? `Upcoming Training Calendar (use these exact YYYY-MM-DD dates for calendarOps):\n${lines.join('\n')}`
    : `未来训练日历（输出 calendarOps 排课/调课时必须严格使用下列准确 YYYY-MM-DD 日期）：\n${lines.join('\n')}`;
}

export function sanitizeLlmCalendarOps(raw: unknown, todayYmd: string): LlmCalendarOp[] {
  if (!Array.isArray(raw)) return [];
  const maxYmd = shiftYmdUtc(todayYmd, 21);
  const byDate = new Map<string, LlmCalendarOp>();

  for (const item of raw.slice(0, 14)) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const date = String(obj.date || '').trim().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    if (date < todayYmd || date > maxYmd) continue;

    const rawAct = String(obj.action || 'schedule').trim().toLowerCase();
    const action: 'schedule' | 'clear' =
      rawAct === 'clear' || rawAct === 'remove' || rawAct === 'delete' || rawAct === 'rest'
        ? 'clear'
        : 'schedule';

    if (action === 'clear') {
      byDate.set(date, { action: 'clear', date });
      continue;
    }

    const focus = normalizeFocus(obj.focus || obj.category);
    const defaultMin = focus === 'endurance' ? 90 : focus === 'recovery' ? 45 : 60;
    const rawMin = Number(obj.durationMin);
    const durationMin = Number.isFinite(rawMin)
      ? Math.max(25, Math.min(300, Math.round(rawMin / 5) * 5))
      : defaultMin;
    const title = String(obj.title || '').trim().slice(0, 44) || undefined;
    const note = String(obj.note || '').trim().slice(0, 90) || undefined;

    byDate.set(date, {
      action: 'schedule',
      date,
      focus,
      durationMin,
      ...(title ? { title } : {}),
      ...(note ? { note } : {}),
    });
  }

  return Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Detects when the rider explicitly asked the coach to arrange/schedule/update workouts on their calendar
 * (e.g. "我希望你按照我最近忽略的地方安排下周的课", "帮我排一下这周的课", "把周四排一节阈值课", "把明天的课取消"),
 * AND builds deterministic `calendarOps` if the LLM was offline or forgot to populate `calendarOps`.
 */
export function buildFallbackCalendarOpsIfNeeded(params: {
  userMessage: string;
  existingOps: LlmCalendarOp[];
  todayYmd: string;
  activities: ActivityRecord[];
  coachBrain?: CoachBrainState | null;
  coachMemory?: CoachMemoryProfile | null;
  locale?: 'zh' | 'en';
}): LlmCalendarOp[] {
  if (params.existingOps.length > 0) return params.existingOps;
  const msg = params.userMessage.trim();
  if (!msg) return [];
  const isEn = params.locale === 'en';

  const asksNextWeek =
    /(?:安排|排一下|排个|规划|制定|设计|生成|排入|排好).{0,16}下(?:一)?周.{0,10}(?:课|训练|计划|骑行|日历)|下(?:一)?周.{0,12}(?:怎么排|帮我排|安排.{0,8}课|排课)|(?:plan|schedule|arrange|build).{0,20}next week/i.test(
      msg
    );
  const asksThisWeek =
    !asksNextWeek &&
    /(?:安排|排一下|排个|规划|制定|调整|重排|帮我排).{0,14}(?:这周|本周|这一周|接下来几天).{0,10}(?:课|训练|计划|骑行|日历)|(?:plan|schedule|arrange).{0,20}(?:this week|my week)/i.test(
      msg
    );

  // Clear single day intent (e.g., "把明天的课取消", "明天改成休息")
  const asksClearTomorrow =
    /(?:把)?明天.{0,8}(?:的课|排课|训练)?.{0,6}(?:取消|删掉|移除|清空|改成休息|不骑了)|cancel tomorrow'?s (?:ride|workout)/i.test(
      msg
    );
  if (asksClearTomorrow) {
    return [{ action: 'clear', date: shiftYmdUtc(params.todayYmd, 1) }];
  }

  if (!asksNextWeek && !asksThisWeek) {
    // Check explicit single-day schedule request (e.g. "帮我把明天排一节60分钟阈值课" / "排一节轻松骑到明天日历")
    const singleDayM = msg.match(
      /(?:帮我|给我|在|把)?(今天|明天|后天|下?周[一二三四五六日天]).{0,10}(?:安排|排一节|加一节|排个|换一节|改成).{0,12}(轻松|恢复|排酸|有氧|耐力|甜区|阈值|间歇|冲刺|vo2)/i
    );
    if (singleDayM) {
      const dayWord = singleDayM[1];
      const kindWord = singleDayM[2].toLowerCase();
      let targetDate = params.todayYmd;
      if (dayWord === '明天') targetDate = shiftYmdUtc(params.todayYmd, 1);
      else if (dayWord === '后天') targetDate = shiftYmdUtc(params.todayYmd, 2);
      else {
        const wdMap: Record<string, number> = {
          一: 1,
          二: 2,
          三: 3,
          四: 4,
          五: 5,
          六: 6,
          日: 7,
          天: 7,
        };
        const ch = dayWord.slice(-1);
        const targetIso = wdMap[ch] || 2;
        const thisMon = getMondayOfWeek(params.todayYmd);
        const baseMon = dayWord.startsWith('下') ? shiftYmdUtc(thisMon, 7) : thisMon;
        targetDate = shiftYmdUtc(baseMon, targetIso - 1);
        if (targetDate < params.todayYmd) targetDate = shiftYmdUtc(targetDate, 7);
      }
      const focus: CalendarOpFocus = /轻松|恢复|排酸/.test(kindWord)
        ? 'recovery'
        : /有氧|耐力/.test(kindWord)
          ? 'endurance'
          : /甜区/.test(kindWord)
            ? 'sweetspot'
            : /vo2|冲刺/.test(kindWord)
              ? 'vo2max'
              : 'threshold';
      const minM = msg.match(/(\d{2,3})\s*(?:分钟|min|m\b)/i);
      const durationMin = minM
        ? Math.max(30, Math.min(240, Number(minM[1])))
        : focus === 'recovery'
          ? 45
          : 60;
      return [{ action: 'schedule', date: targetDate, focus, durationMin }];
    }
    return [];
  }

  // Synthesize a personalized weekly schedule aligned with 90-day limiter & volume!
  const recent90 = (params.activities || []).filter((a) => {
    if (!a?.date) return false;
    const age = diffDaysUtc(params.todayYmd, a.date.slice(0, 10));
    return age >= 0 && age <= 90;
  });
  const totalSec = recent90.reduce((s, a) => s + Math.max(0, a.movingSec || 0), 0);
  const oldest = recent90.reduce(
    (m, a) => ((a.date || '9999') < m ? a.date : m),
    params.todayYmd
  );
  const spanDays =
    recent90.length > 0
      ? Math.min(90, Math.max(14, diffDaysUtc(params.todayYmd, oldest.slice(0, 10)) + 1))
      : 28;
  const avgWkHours = totalSec > 0 ? totalSec / 3600 / (spanDays / 7) : 6;

  let z4PlusSec = 0;
  let zonedSec = 0;
  for (const a of recent90) {
    if (a.zoneSeconds) {
      const tot = Object.values(a.zoneSeconds).reduce((s, v) => s + (Number(v) || 0), 0);
      if (tot >= 300) {
        zonedSec += tot;
        z4PlusSec +=
          (Number(a.zoneSeconds.Z4) || 0) +
          (Number(a.zoneSeconds.Z5) || 0) +
          (Number(a.zoneSeconds.Z6) || 0) +
          (Number(a.zoneSeconds.Z7) || 0);
      }
    }
  }
  const qualityPct = zonedSec >= 3600 ? Math.round((z4PlusSec / zonedSec) * 100) : 8;
  const needsMoreZ2 = qualityPct >= 26 || /有氧|耐力|z2/i.test(msg);
  const needsVo2 = /vo2|最大摄氧|冲刺|爬坡爆发/i.test(msg);

  const q1Focus: CalendarOpFocus = needsMoreZ2
    ? 'sweetspot'
    : needsVo2
      ? 'vo2max'
      : 'threshold';
  const q2Focus: CalendarOpFocus = needsMoreZ2
    ? 'endurance'
    : needsVo2
      ? 'threshold'
      : 'sweetspot';

  const weekdayDur = avgWkHours >= 10 ? 75 : avgWkHours >= 6 ? 60 : 50;
  const easyDur = avgWkHours >= 10 ? 75 : 60;
  const satDur = avgWkHours >= 11 ? 90 : 75;
  const sunLongDur = avgWkHours >= 12 ? 180 : avgWkHours >= 8 ? 150 : avgWkHours >= 5 ? 120 : 90;

  const strengthDays = new Set<number>(params.coachMemory?.strengthDays || []);
  const thisMon = getMondayOfWeek(params.todayYmd);
  const weekMon = asksNextWeek ? shiftYmdUtc(thisMon, 7) : thisMon;

  // Standard polarized/pyramidal 5-ride structure (Mon & Fri rest; >=48h between Tue Q1 & Thu/Fri Q2)
  const q2IsoDay = strengthDays.has(3) ? 5 : 4; // If Wed is leg-strength day, push Q2 to Fri (48h after Wed lifting!)
  const planTemplate: Array<{
    isoDay: number;
    focus: CalendarOpFocus;
    durationMin: number;
    titleZh: string;
    titleEn: string;
    noteZh: string;
    noteEn: string;
  }> = [
    {
      isoDay: 2, // Tue
      focus: q1Focus,
      durationMin: weekdayDur,
      titleZh:
        q1Focus === 'threshold'
          ? '持续阈值推进课'
          : q1Focus === 'vo2max'
            ? '最大摄氧量间歇课'
            : '甜区稳态巡航课',
      titleEn:
        q1Focus === 'threshold'
          ? 'Sustained Threshold Build'
          : q1Focus === 'vo2max'
            ? 'VO2max Intervals'
            : 'Sweet Spot Cruise',
      noteZh: '周中第一堂重点质量课，补齐近期薄弱区间',
      noteEn: 'Key quality session #1 targeting your neglected zone',
    },
    {
      isoDay: 3, // Wed
      focus: 'endurance',
      durationMin: easyDur,
      titleZh: '低强度有氧恢复骑',
      titleEn: 'Easy Z2 Aerobic Spin',
      noteZh: '严格压在低强度有氧区促进恢复，不攒额外疲劳',
      noteEn: 'Keep effort strictly easy Z2 to absorb yesterday’s load',
    },
    {
      isoDay: q2IsoDay, // Thu (or Fri if Wed strength)
      focus: q2Focus,
      durationMin: weekdayDur,
      titleZh:
        q2Focus === 'threshold'
          ? '阈值耐力巩固课'
          : q2Focus === 'sweetspot'
            ? '甜区阈值衔接课'
            : '稳态有氧耐力课',
      titleEn:
        q2Focus === 'threshold'
          ? 'Threshold Consolidation'
          : q2Focus === 'sweetspot'
            ? 'Sweet Spot & Threshold'
            : 'Steady Aerobic Base',
      noteZh: '与上一堂重点课留足 48 小时恢复窗口',
      noteEn: 'Spaced >=48h from Tuesday’s quality work',
    },
    ...(avgWkHours >= 7.5 && q2IsoDay === 4
      ? [
          {
            isoDay: 6, // Sat
            focus: 'endurance' as CalendarOpFocus,
            durationMin: satDur,
            titleZh: '周末前哨平稳有氧',
            titleEn: 'Saturday Steady Endurance',
            noteZh: '平稳踩踏唤醒状态，为周日长骑留足体能',
            noteEn: 'Smooth aerobic volume keeping legs fresh for Sunday',
          },
        ]
      : []),
    {
      isoDay: 7, // Sun
      focus: 'endurance',
      durationMin: sunLongDur,
      titleZh: '周日长距离有氧耐力',
      titleEn: 'Sunday Long Endurance Ride',
      noteZh: '保留周日有氧长骑底盘，全程注意每小时补碳',
      noteEn: 'Anchor weekend endurance ride — fuel 60–80g carbs/hr',
    },
  ];

  return planTemplate
    .map((slot) => {
      const date = shiftYmdUtc(weekMon, slot.isoDay - 1);
      return {
        action: 'schedule' as const,
        date,
        focus: slot.focus,
        durationMin: slot.durationMin,
        title: isEn ? slot.titleEn : slot.titleZh,
        note: isEn ? slot.noteEn : slot.noteZh,
      };
    })
    .filter((op) => op.date >= params.todayYmd);
}

function resolveCatalogOrSynthesizedWorkout(params: {
  op: LlmCalendarOp;
  catalog: Workout[];
  hydrateWorkout: (w: Workout) => Workout;
  usedIds: Set<string>;
  weekIdx: number;
}): Workout {
  const { op, catalog, hydrateWorkout, usedIds, weekIdx } = params;
  const focus = op.focus || 'endurance';
  const targetSec = Math.max(25, op.durationMin || 60) * 60;

  // Target NP% range by focus
  const npBounds: Record<CalendarOpFocus, [number, number]> = {
    recovery: [0.45, 0.62],
    endurance: [0.61, 0.74],
    tempo: [0.73, 0.82],
    sweetspot: [0.8, 0.89],
    threshold: [0.84, 0.96],
    vo2max: [0.86, 1.02],
    anaerobic: [0.84, 1.05],
    sprint: [0.75, 0.98],
  };
  const [minNp, maxNp] = npBounds[focus];

  // For long rides (>= 105m) or when rider/coach gave a tailored title, build an exact-duration native workout
  // if catalog doesn't have a close duration match within +-10 minutes.
  const candidates = catalog.filter((w) => {
    if (usedIds.has(w.id)) return false;
    const durDiff = Math.abs((w.duration_seconds || 0) - targetSec);
    if (durDiff > 600) return false;
    const catMatch =
      w.category === focus || (Array.isArray(w.tags) && w.tags.includes(focus));
    const npMatch = w.normalized_power_pct >= minNp && w.normalized_power_pct <= maxNp;
    return catMatch && npMatch;
  });

  if (candidates.length > 0 && targetSec < 6300) {
    candidates.sort(
      (a, b) =>
        Math.abs(a.duration_seconds - targetSec) - Math.abs(b.duration_seconds - targetSec)
    );
    const chosen = hydrateWorkout(candidates[0]);
    usedIds.add(chosen.id);
    if (op.title) {
      return {
        ...chosen,
        name: op.title,
        ...(op.note ? { description: op.note } : {}),
      };
    }
    return chosen;
  }

  // Synthesize exact-duration structured %FTP workout
  const mappedFocus =
    focus === 'anaerobic' || focus === 'sprint' ? 'vo2max' : focus;
  const built = buildTailoredDurationWorkout({
    durationMin: Math.round(targetSec / 60),
    focus: mappedFocus,
    label: op.title,
    weekIndex: weekIdx,
  });
  usedIds.add(built.id);
  if (op.note) {
    built.description = op.note;
  }
  return built;
}

export function executeCoachCalendarOps(params: {
  ops: LlmCalendarOp[];
  todayYmd: string;
  scheduledWorkouts: ScheduledWorkoutItem[];
  activePlan?: TrainingPlan | null;
  catalog: Workout[];
  hydrateWorkout: (w: Workout) => Workout;
  effectiveMaxDurationMin?: number | null;
  blockHighIntensityToday?: boolean;
}): {
  nextScheduledWorkouts: ScheduledWorkoutItem[];
  receipt: CoachChatScheduledCalendar | null;
} {
  const {
    ops,
    todayYmd,
    scheduledWorkouts,
    activePlan,
    catalog,
    hydrateWorkout,
    effectiveMaxDurationMin,
    blockHighIntensityToday,
  } = params;
  if (!ops || ops.length === 0) {
    return { nextScheduledWorkouts: scheduledWorkouts, receipt: null };
  }

  // Enforce physical guardrails across sorted ops:
  // 1) Today duration cap / acute high-intensity block
  // 2) >=48h spacing between high-intensity quality days (no consecutive hard days)
  let lastHardDate: string | null = null;
  const safeOps: LlmCalendarOp[] = ops.map((rawOp, idx) => {
    if (rawOp.action === 'clear') return rawOp;
    let focus: CalendarOpFocus = rawOp.focus || 'endurance';
    let durationMin = rawOp.durationMin || 60;
    let title = rawOp.title;

    if (rawOp.date === todayYmd) {
      if (effectiveMaxDurationMin && durationMin > effectiveMaxDurationMin) {
        durationMin = Math.max(25, effectiveMaxDurationMin);
      }
      if (blockHighIntensityToday && (HARD_FOCUSES.has(focus) || focus === 'sweetspot')) {
        focus = 'recovery';
        title = undefined;
      }
    }

    const isHard = HARD_FOCUSES.has(focus);
    if (isHard && lastHardDate && diffDaysUtc(rawOp.date, lastHardDate) <= 1) {
      // Auto-convert consecutive hard day to steady Z2 aerobic recovery
      focus = 'endurance';
      title = undefined;
    } else if (isHard) {
      lastHardDate = rawOp.date;
    }

    return {
      ...rawOp,
      focus,
      durationMin,
      title,
      _idx: idx,
    };
  });

  const touchedDates = new Set(safeOps.map((o) => o.date));
  const previousItems = (scheduledWorkouts || []).filter(
    (item) => item && touchedDates.has(item.date)
  );
  const untouchedItems = (scheduledWorkouts || []).filter(
    (item) => item && !touchedDates.has(item.date)
  );

  const appliedPlanDates = new Set<string>(
    activePlan?.appliedToCalendar === true && Array.isArray(activePlan.days)
      ? activePlan.days
          .filter((d) => d && d.dayType !== 'rest' && Boolean(d.workout))
          .map((d) => d.date)
      : []
  );

  const nowIso = new Date().toISOString();
  const usedIds = new Set<string>();
  const addedItems: CoachChatScheduledCalendarEntry[] = [];
  const clearedDates: string[] = [];
  const createdRecords: ScheduledWorkoutItem[] = [];

  safeOps.forEach((op, idx) => {
    if (op.action === 'clear') {
      clearedDates.push(op.date);
      return;
    }
    const workout = resolveCatalogOrSynthesizedWorkout({
      op,
      catalog,
      hydrateWorkout,
      usedIds,
      weekIdx: (idx % 3) + 1,
    });
    const source = appliedPlanDates.has(op.date) ? 'plan_override' : 'today_coach';
    const itemId = `sched_chat_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`;
    const title = String(op.title || workout.name || '结构化训练').slice(0, 80);
    const created: ScheduledWorkoutItem = {
      id: itemId,
      date: op.date,
      source,
      workoutId: workout.id,
      workout,
      title,
      notes: op.note || '由今日私教排入训练日历',
      status: 'planned',
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    createdRecords.push(created);
    addedItems.push({
      itemId,
      date: op.date,
      title,
      durationMin: Math.round((workout.duration_seconds || 3600) / 60),
      category: workout.category,
      npPct: Math.round((workout.normalized_power_pct || 0.65) * 100),
      workout,
    });
  });

  if (addedItems.length === 0 && clearedDates.length === 0) {
    return { nextScheduledWorkouts: scheduledWorkouts, receipt: null };
  }

  const nextScheduledWorkouts = [...untouchedItems, ...createdRecords].sort((a, b) =>
    a.date.localeCompare(b.date)
  );

  return {
    nextScheduledWorkouts,
    receipt: {
      addedItems,
      clearedDates,
      previousItems,
    },
  };
}
