/**
 * Shared Pure Matcher & Builder for Coach C's Pending Coaching Loops ("挂念回访账本 & 调课 A/B 商量").
 * Used by both frontend 0ms homepage opening hook (`coachOpeningHook.ts`) and backend CoachBrain.
 */
import type {
  ActivityRecord,
  CoachBrainState,
  CoachChatScheduledCalendar,
  CoachPendingLoop,
} from '../types.ts';

function addDaysYmd(ymd: string, delta: number): string {
  const ms = Date.parse(`${ymd.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(ms)) return ymd.slice(0, 10);
  return new Date(ms + delta * 86_400_000).toISOString().slice(0, 10);
}

function diffDaysYmd(newerYmd: string, olderYmd: string): number {
  const t1 = Date.parse(`${olderYmd.slice(0, 10)}T00:00:00Z`);
  const t2 = Date.parse(`${newerYmd.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(t1) || !Number.isFinite(t2)) return 999;
  return Math.round((t2 - t1) / 86_400_000);
}

/**
 * Detects an open-ended single-day adjustment consultation where a real human coach
 * presents Plan A vs Plan B with physiological evidence BEFORE mutating the calendar
 * (e.g. "今天课程需要调整", "今天状态不太好课程怎么调"), vs an explicit direct command
 * ("把今天课取消", "改成3小时", "安排下周计划", "最多只有35分钟").
 */
export function isConsultativeSingleDayAdjustQuery(params: {
  userMessage: string;
  hasTodayPlannedWorkout: boolean;
}): boolean {
  const msg = String(params.userMessage || '').trim();
  if (!msg || !params.hasTodayPlannedWorkout) return false;

  // Exclude multi-day planning, explicit target actions, or explicit minute/hour overrides
  if (
    /(?:下(?:一)?周|本周接下来|这周接下来|整周|全周|取消|删掉|移除|清空|全休|改休息|顺延|挪到|移到|\d+\s*(?:小时|h|分钟|min)|schedule\s+next\s+week|cancel|delete|move\s+to)/i.test(
      msg
    )
  ) {
    return false;
  }

  return /(?:今天|今日|今晚).{0,10}(?:的)?(?:课|课程|训练|排课).{0,8}(?:需要调整|要调整|怎么调|咋调|要不要调|如何调整|帮我调一下)|(?:需要调整|调整一下).{0,6}(?:今天|今日|今晚).{0,6}(?:的)?(?:课|课程|训练)|today'?s\s+(?:workout|ride|session)\s+needs\s+(?:an?\s+)?adjust/i.test(
    msg
  );
}

export function buildConsultativeAbProposalLoop(params: {
  todayYmd: string;
  todayPlannedTitle: string;
  isFatiguedOrRedline: boolean;
  hasUpcomingBigWeekendOrQuality: boolean;
}): CoachPendingLoop {
  const { todayYmd, todayPlannedTitle, isFatiguedOrRedline, hasUpcomingBigWeekendOrQuality } = params;
  const protectNoteZh = hasUpcomingBigWeekendOrQuality ? '（保护接下来重点大课满血执行）' : '（给 HRV 与静息心率留出回弹窗口）';
  const protectNoteEn = hasUpcomingBigWeekendOrQuality ? '(protect upcoming key session)' : '(let HRV & RHR rebound)';

  if (isFatiguedOrRedline) {
    return {
      id: `loop_ab_${todayYmd}`,
      createdAtDate: todayYmd,
      targetDate: todayYmd,
      expiresAtDate: todayYmd,
      kind: 'ab_proposal',
      workoutTitle: todayPlannedTitle,
      summaryZh: `针对今日原定「${todayPlannedTitle}」提供 A(完全休息) / B(50分钟极轻恢复骑) 商量选项`,
      summaryEn: `Offered Plan A (full rest) vs Plan B (50m very easy recovery spin) for today's "${todayPlannedTitle}"`,
      optionA: {
        labelZh: `方案 A（推荐）：今天改为完全休息${protectNoteZh}`,
        labelEn: `Plan A (Recommended): Full rest today ${protectNoteEn}`,
        ops: [{ action: 'clear', date: todayYmd }],
      },
      optionB: {
        labelZh: '方案 B（想活动腿）：改为 50 分钟极轻 Z1 恢复骑（56% FTP，18:00 前完成绝不晚骑）',
        labelEn: 'Plan B (Light spin): Swap to 50m very easy Z1 recovery spin (56% FTP, finish before 18:00)',
        ops: [
          {
            action: 'schedule',
            date: todayYmd,
            focus: 'recovery',
            durationMin: 50,
            title: '极轻恢复骑 50分钟',
            note: '心率压低轻踩排酸，不叠负荷',
          },
        ],
      },
    };
  }

  return {
    id: `loop_ab_${todayYmd}`,
    createdAtDate: todayYmd,
    targetDate: todayYmd,
    expiresAtDate: todayYmd,
    kind: 'ab_proposal',
    workoutTitle: todayPlannedTitle,
    summaryZh: `针对今日原定「${todayPlannedTitle}」提供 A(50分钟轻松恢复骑) / B(今天全休) 商量选项`,
    summaryEn: `Offered Plan A (50m easy recovery spin) vs Plan B (full rest) for today's "${todayPlannedTitle}"`,
    optionA: {
      labelZh: '方案 A（推荐）：降档为 50 分钟轻松 Z1/低 Z2 排酸骑（去掉高强度段）',
      labelEn: 'Plan A (Recommended): Downgrade to 50m easy Z1/low-Z2 recovery spin',
      ops: [
        {
          action: 'schedule',
          date: todayYmd,
          focus: 'recovery',
          durationMin: 50,
          title: '轻松排酸恢复骑 50分钟',
          note: '降档保腿感，不给神经叠压力',
        },
      ],
    },
    optionB: {
      labelZh: `方案 B：今天直接改为完全休息${protectNoteZh}`,
      labelEn: `Plan B: Take full rest today ${protectNoteEn}`,
      ops: [{ action: 'clear', date: todayYmd }],
    },
  };
}

export function resolvePendingAbChoice(params: {
  brain?: CoachBrainState | null;
  userMessage: string;
  todayYmd: string;
}): {
  loop: CoachPendingLoop;
  choice: 'A' | 'B';
  chosen: NonNullable<CoachPendingLoop['optionA']>;
} | null {
  const { brain, userMessage, todayYmd } = params;
  const loops = brain?.pendingLoops;
  if (!Array.isArray(loops) || loops.length === 0) return null;
  const activeAb = [...loops]
    .reverse()
    .find((l) => l && l.kind === 'ab_proposal' && !l.resolvedAt && l.expiresAtDate >= todayYmd);
  if (!activeAb || !activeAb.optionA || !activeAb.optionB) return null;

  const msg = String(userMessage || '').trim();
  if (!msg || msg.length > 28) return null;

  let choice: 'A' | 'B' | null = null;
  if (/^(?:选|就选|用|按|走|要|听你的选?)?\s*(?:方案\s*)?[Aa1一](?:方案|吧|好|好了|可以|就行|即可)?[!！。.\s]*$/u.test(msg)) {
    choice = 'A';
  } else if (/^(?:选|就选|用|按|走|要)?\s*(?:方案\s*)?[Bb2二](?:方案|吧|好|好了|可以|就行|即可)?[!！。.\s]*$/u.test(msg)) {
    choice = 'B';
  }
  if (!choice) return null;

  return {
    loop: activeAb,
    choice,
    chosen: choice === 'A' ? activeAb.optionA : activeAb.optionB,
  };
}

export function buildAgreedWorkoutLoopFromReceipt(
  receipt: CoachChatScheduledCalendar,
  todayYmd: string
): CoachPendingLoop | null {
  if (!receipt || receipt.undone || !Array.isArray(receipt.addedItems) || receipt.addedItems.length === 0) {
    return null;
  }
  const upcoming = receipt.addedItems.filter((x) => x.date >= todayYmd && diffDaysYmd(x.date, todayYmd) <= 5);
  const keyPick =
    upcoming.find(
      (x) =>
        x.category === 'threshold' ||
        x.category === 'sweetspot' ||
        x.category === 'vo2max' ||
        x.durationMin >= 150
    ) ||
    upcoming[0] ||
    receipt.addedItems[0];
  if (!keyPick) return null;

  return {
    id: `loop_workout_${keyPick.date}`,
    createdAtDate: todayYmd,
    targetDate: keyPick.date,
    expiresAtDate: addDaysYmd(keyPick.date, 2),
    kind: 'agreed_workout',
    workoutTitle: keyPick.title,
    summaryZh: `与车手敲定 ${keyPick.date.slice(5)}「${keyPick.title}」（${keyPick.durationMin}分钟）`,
    summaryEn: `Agreed on ${keyPick.date.slice(5)} "${keyPick.title}" (${keyPick.durationMin}m)`,
  };
}

/**
 * Finds an unresolved agreed workout loop whose target date ride has just been completed & synced!
 * Powers both the homepage proactive continuity greeting and in-chat follow-through celebration.
 */
export function findCompletedAgreedWorkoutLoop(params: {
  brain?: CoachBrainState | null;
  activities: ActivityRecord[];
  todayYmd: string;
}): { loop: CoachPendingLoop; matchedRide: ActivityRecord } | null {
  const loops = params.brain?.pendingLoops;
  if (!Array.isArray(loops) || loops.length === 0) return null;
  const acts = params.activities || [];
  if (acts.length === 0) return null;

  const candidates = [...loops]
    .filter(
      (l) =>
        l &&
        l.kind === 'agreed_workout' &&
        !l.resolvedAt &&
        !l.followedUpRideId &&
        l.targetDate <= params.todayYmd &&
        diffDaysYmd(params.todayYmd, l.targetDate) <= 2
    )
    .sort((a, b) => b.targetDate.localeCompare(a.targetDate));

  for (const loop of candidates) {
    const dayRides = acts
      .filter((a) => a && typeof a.date === 'string' && a.date.slice(0, 10) === loop.targetDate && a.movingSec >= 1200)
      .sort((a, b) => (b.tss || 0) - (a.tss || 0));
    if (dayRides.length > 0) {
      return { loop, matchedRide: dayRides[0] };
    }
  }
  return null;
}
